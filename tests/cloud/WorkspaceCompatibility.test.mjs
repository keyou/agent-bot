import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { WorkspaceClient } from '../../web/client/WorkspaceClient.js';
import { retryWorkspaceConnection } from '../../web/client/WorkspaceRecovery.js';
import { connectionError } from '../../web/protocol/ProtocolError.js';
import { WORKSPACE_REQUIRED_CAPABILITIES } from '../../src/protocol/WorkspaceContract.js';
import { connectRtc } from '../../web/transport/RtcTransport.js';

beforeEach(() => {
  vi.stubGlobal('window',{location:new URL('https://workspace.example/')});
  vi.stubGlobal('location',new URL('https://workspace.example/'));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const descriptor = overrides => ({version:1,capabilities:[...WORKSPACE_REQUIRED_CAPABILITIES],basePath:'/local',resourceOrigin:'http://127.0.0.1:1423',...overrides});
function client(value) {
  const client = new WorkspaceClient({mode:'cloud',prefix:'/api/devices/test/profiles/test'});
  client.transport.direct.started = true;
  client.transport.fallback.fetch = vi.fn(async()=>Response.json(value));
  return client;
}
test.each([
  [true,true,''],
  [true,false,'请升级设备上的 AgentBot'],
  [false,true,'请升级云端服务'],
  [false,false,'请升级云端服务和设备上的 AgentBot'],
])('optional capabilities: cloud %s and device %s can still use tasks',async (cloud,device,issue)=>{
  const c=client(descriptor({capabilities:[...WORKSPACE_REQUIRED_CAPABILITIES,...(device ? ['input-prediction'] : [])]}));
  c.authorize('token',cloud ? ['input-prediction'] : undefined);
  await c.negotiate();
  expect(c.capabilityIssue('input-prediction')).toBe(issue);
  expect(c.capabilityIssue('draft-suggestion')).not.toBe('');
  expect((await c.fetch('/workspace/tasks')).ok).toBe(true);
  c.close();
});
test('optional capabilities are rechecked when either endpoint changes',async()=>{
  const capability='input-prediction';
  const c=client(descriptor({capabilities:[...WORKSPACE_REQUIRED_CAPABILITIES,capability]}));
  c.authorize('token',[capability]);
  await c.negotiate();
  const notify=vi.fn(), stop=c.watchCapability(capability,notify);
  c.setServerCapabilities([]);
  c.setServerCapabilities([capability]);
  c.transport.fallback.fetch.mockImplementation(async()=>Response.json(descriptor()));
  await c.negotiate();
  await c.negotiate();
  expect(notify.mock.calls).toEqual([['请升级云端服务'],[''],['请升级设备上的 AgentBot']]);
  stop(); c.close();
});
test.each(['0.1.0','9.0.0'])('package release %s stays compatible when its API and required capabilities match',async version=>{
  const c=client(descriptor({host:{version,instance:'restart-a'},capabilities:[...WORKSPACE_REQUIRED_CAPABILITIES,'future-feature'],futureField:true}));
  await c.negotiate();
  expect(c.connection.value.compatibility).toMatchObject({state:'compatible',version:1,hostVersion:version});
  await c.fetch('/workspace/tasks');
  expect(c.transport.fallback.fetch.mock.calls[1][1].headers.get('x-workspace-protocol')).toBe('1');
});
test.each([descriptor({version:2}),descriptor({capabilities:['tasks']}),{version:1,capabilities:42}])('incompatible hosts block requests instead of silently downgrading',async value=>{
  const c=client(value);
  await expect(c.negotiate()).rejects.toMatchObject({code:'incompatible',retryable:false});
  await expect(c.fetch('/workspace/operation',{method:'POST',body:'{}'})).rejects.toMatchObject({code:'incompatible'});
  expect(c.transport.fallback.fetch).toHaveBeenCalledOnce();
});
test('a restarted host is revalidated and its new CSRF is supplied before stream synchronization',async()=>{
  const c=client(descriptor()), tokens=[];
  await c.negotiate();
  c.transport.fallback.fetch.mockImplementation(async path=>{
    if(String(path).endsWith('/protocol'))return Response.json(descriptor({host:{version:'0.2.0',instance:'restart-b'}}));
    if(String(path).endsWith('/session'))return Response.json({csrf:'new-host-csrf'});
    return new Response(new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode('event: sync\ndata: {}\n\n'.replaceAll('\\n','\n')));}}),{headers:{'content-type':'text/event-stream'}});
  });
  const stream=c.events('/workspace/events',{status:true});
  stream.addEventListener('sync',()=>tokens.push(stream.session.csrf));
  try { await vi.waitFor(()=>expect(tokens).toEqual(['new-host-csrf'])); expect(c.protocol.host.instance).toBe('restart-b'); }
  finally { stream.close(); }
});
test('a protocol change during reconnection closes the stream and prevents an event request',async()=>{
  const c=client(descriptor()); await c.negotiate();
  c.transport.fallback.fetch.mockResolvedValue(Response.json(descriptor({version:2})));
  const stream=c.events('/workspace/events',{status:true});
  await vi.waitFor(()=>expect(stream.readyState).toBe(2));
  expect(stream.failure.code).toBe('incompatible'); expect(c.transport.fallback.fetch).toHaveBeenCalledTimes(2);
});
test('HTTP 426 blocks writes without replay',async()=>{
  const c=client(descriptor()); await c.negotiate();
  c.transport.fallback.fetch.mockResolvedValue(Response.json({error:'upgrade'},{status:426}));
  await expect(c.fetch('/workspace/operation',{method:'POST'})).rejects.toMatchObject({code:'incompatible'});
  expect(c.transport.fallback.fetch).toHaveBeenCalledTimes(2);
});
test('an HTML proxy error remains retryable instead of being mistaken for an invalid protocol',async()=>{
  const c=client(descriptor());
  c.transport.fallback.fetch.mockResolvedValue(new Response('<h1>Bad Gateway</h1>',{status:502}));
  await expect(c.negotiate()).rejects.toMatchObject({status:502,retryable:true});
  expect(c.session.error).toBeUndefined();
});
test('initial offline navigation retries and succeeds without user input',async()=>{
  vi.useFakeTimers(); vi.spyOn(Math,'random').mockReturnValue(0); const connect=vi.fn().mockRejectedValueOnce(connectionError(503)).mockRejectedValueOnce(new TypeError('network')).mockResolvedValue('ready');
  const pending=retryWorkspaceConnection(connect);
  await vi.advanceTimersByTimeAsync(6000); expect(await pending).toBe('ready'); expect(connect).toHaveBeenCalledTimes(3);
});
test.each([401,403,404,426])('HTTP %s does not enter a reconnect loop',async status=>{
  const connect=vi.fn(async()=>{throw connectionError(status);});
  await expect(retryWorkspaceConnection(connect)).rejects.toMatchObject({status}); expect(connect).toHaveBeenCalledOnce();
});
test.each([401,403])('HTTP %s during RTC revalidation stops background negotiation',async status=>{
  vi.stubGlobal('RTCPeerConnection',class {});
  const c=client(descriptor()); await c.negotiate();
  c.transport.fallback.fetch.mockResolvedValue(Response.json({error:'denied'},{status}));
  await connectRtc(c.transport.direct);
  expect(c.transport.direct.blocked).toBe(true); expect(c.connection.value.rtc).toBe('unavailable');
});
