import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { WorkspaceClient } from '../../web/client/WorkspaceClient.js';
import { WORKSPACE_REQUIRED_CAPABILITIES } from '../../src/protocol/WorkspaceContract.js';
import { TransportError } from '../../web/transport/TransportError.js';

const streams = [];
beforeEach(() => {
  vi.stubGlobal('window',{location:new URL('https://workspace.example/')});
  vi.stubGlobal('location',new URL('https://workspace.example/'));
});
afterEach(() => {streams.splice(0).forEach(stream=>stream.close()); vi.unstubAllGlobals();});
function source() {
  let controller; const cancelled=vi.fn();
  const body=new ReadableStream({start(value){controller=value;},cancel:cancelled});
  return {response:new Response(body,{headers:{'content-type':'text/event-stream'}}),cancelled,
    send(value){controller.enqueue(new TextEncoder().encode(value));}};
}
function protocolResponse(path) {
  if (path.endsWith('/protocol')) return Response.json({version:1,capabilities:WORKSPACE_REQUIRED_CAPABILITIES,basePath:'',resourceOrigin:'https://workspace.example'});
  if (path.endsWith('/session')) return Response.json({csrf:'grant'});
}
function fixture() {
  const client=new WorkspaceClient({mode:'cloud',prefix:'/api/devices/test/profiles/test'}), relay=source();
  const relayFetch=vi.fn(async()=>relay.response);
  client.transport.direct.started=true;
  client.transport.fallback.fetch=async (path,options)=>protocolResponse(path) || relayFetch(path,options);
  const stream=client.events('/workspace/events',{status:true}); streams.push(stream);
  return {client,relay,stream,relayFetch};
}
function direct(client,fetcher) {
  const requests=vi.fn(fetcher);
  const connection={available:true,requests,fetch:async(path,options)=>protocolResponse(path) || requests(path,options),
    close:vi.fn(function(){this.available=false;})};
  client.transport.direct.channel=connection; client.connection.update({rtc:'connected'}); return connection;
}
const online = async (client,path) => vi.waitFor(()=>expect(client.connection.value.events).toEqual({state:'online',path}));

test('an open relay stream migrates automatically with its cursor, without duplicate delivery or an error',async()=>{
  const {client,relay,stream,relayFetch}=fixture(), received=[], errors=vi.fn();
  stream.addEventListener('message',event=>received.push([event.lastEventId,event.data]));
  stream.addEventListener('error',errors);
  await online(client,'relay'); relay.send('id: 7\ndata: before\n\n');
  await vi.waitFor(()=>expect(received).toEqual([['7','before']]));
  relay.send('id: 99\ndata: incomplete');
  const peer=source(), connection=direct(client,async()=>peer.response);
  await online(client,'webrtc');
  expect(relay.cancelled).toHaveBeenCalledOnce();
  expect(connection.requests.mock.calls[0][1].headers.get('last-event-id')).toBe('7');
  expect(relayFetch.mock.calls[0][1].signal.aborted).toBe(true);
  peer.send('id: 8\ndata: after\n\n');
  await vi.waitFor(()=>expect(received).toEqual([['7','before'],['8','after']]));
  for(let n=0;n<3;n++)client.connection.update({path:{kind:'p2p'}});
  expect(connection.requests).toHaveBeenCalledOnce(); expect(errors).not.toHaveBeenCalled();
  expect(client.connection.value.lastFailure).toBeUndefined();
  stream.close(); expect(client.connection.listeners.size).toBe(0);
});

test('late relay headers cannot replace the selected path or emit stale events after migration',async()=>{
  const {client,stream,relayFetch}=fixture(); let complete;
  relayFetch.mockImplementation(()=>new Promise(resolve=>{complete=resolve;}));
  const received=[],errors=vi.fn();stream.onmessage=event=>received.push(event.data); stream.onerror=errors;
  await vi.waitFor(()=>expect(complete).toBeTypeOf('function'));
  const peer=source();direct(client,async()=>peer.response);await online(client,'webrtc');
  const late=source();late.send('data: stale\n\n');complete(late.response);
  await vi.waitFor(()=>expect(late.cancelled).toHaveBeenCalledOnce());
  peer.send('data: current\n\n');await vi.waitFor(()=>expect(received).toEqual(['current']));
  expect(stream.transport).toBe('webrtc');expect(errors).not.toHaveBeenCalled();
});

test('a failed migration falls back once and a new channel later upgrades the stream',async()=>{
  const {client,relay,relayFetch}=fixture();await online(client,'relay');
  const fallback=source();relayFetch.mockResolvedValue(fallback.response);
  const failed=direct(client,async()=>{throw new TransportError('closed');});
  await vi.waitFor(()=>expect(relayFetch).toHaveBeenCalledTimes(2));await online(client,'relay');
  expect(failed.requests).toHaveBeenCalledOnce();expect(failed.close).toHaveBeenCalledOnce();
  expect(relay.cancelled).toHaveBeenCalledOnce();
  for(let n=0;n<3;n++)client.connection.update({path:{kind:'p2p'}});
  expect(relayFetch).toHaveBeenCalledTimes(2);
  const peer=source(), next=direct(client,async()=>peer.response);await online(client,'webrtc');
  expect(fallback.cancelled).toHaveBeenCalledOnce();expect(next.requests).toHaveBeenCalledOnce();
});

test.each([401,403])('a %s during migration closes the stream without falling back or reopening',async status=>{
  const {client,stream,relayFetch}=fixture();await online(client,'relay');
  direct(client,async()=>Response.json({error:'denied'},{status}));
  await vi.waitFor(()=>expect(stream.readyState).toBe(2));
  expect(relayFetch).toHaveBeenCalledOnce();expect(client.connection.listeners.size).toBe(0);
  const next=direct(client,async()=>source().response);
  expect(next.requests).not.toHaveBeenCalled();expect(client.connection.value.events.state).toBe('closed');
});

test('closing during migration aborts the pending read and prevents later channel updates from reopening it',async()=>{
  const {client,stream,relayFetch}=fixture();await online(client,'relay');let signal;
  direct(client,async(_url,options)=>{signal=options.signal;return new Promise(()=>{});});
  await vi.waitFor(()=>expect(signal).toBeDefined());stream.close();
  expect(signal.aborted).toBe(true);expect(client.connection.listeners.size).toBe(0);
  const next=direct(client,async()=>source().response);expect(next.requests).not.toHaveBeenCalled();
  expect(client.connection.value.events.state).toBe('closed');
});
