import fs from 'node:fs';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { WorkspaceClient } from '../../web/client/WorkspaceClient.js';
import { EventSubscription } from '../../web/protocol/EventSubscription.js';
import { WORKSPACE_REQUIRED_CAPABILITIES } from '../../src/protocol/WorkspaceContract.js';

const clients = [];
beforeEach(() => {
  vi.stubGlobal('window',{location:new URL('http://workspace.example/')});
  vi.stubGlobal('location',new URL('http://workspace.example/'));
  vi.stubGlobal('EventSource',class { constructor() { throw new Error('No native event source may bypass the protocol layer.'); } });
});
afterEach(() => { for (const client of clients.splice(0)) client.close(); vi.unstubAllGlobals(); vi.useRealTimers(); vi.restoreAllMocks(); });
const descriptor = {version:1,capabilities:[...WORKSPACE_REQUIRED_CAPABILITIES],basePath:'',resourceOrigin:'http://host.example',host:{version:'1',instance:'first'}};

function fixture(path) {
  const client = new WorkspaceClient({mode:path === 'local' ? 'local' : 'cloud',prefix:path === 'local' ? '' : '/api/devices/test/profiles/test'});
  clients.push(client);
  let controller, session = 'csrf-first', version = descriptor, eventStatus = 200;
  const requests = [], cancellations = [];
  const fetcher = vi.fn(async (input,options={}) => {
    const url = new URL(input,window.location.href); requests.push({path:url.pathname,options});
    if (url.pathname.endsWith('/protocol')) return Response.json(version);
    if (url.pathname.endsWith('/session')) return Response.json({csrf:session});
    if (url.pathname.endsWith('/events')) {
      if (eventStatus !== 200) return new Response('unavailable',{status:eventStatus});
      return new Response(new ReadableStream({start(value) {controller=value;},cancel(reason) {cancellations.push(reason);}}),{headers:{'content-type':'text/event-stream'}});
    }
    return Response.json({ok:true});
  });
  vi.stubGlobal('fetch',fetcher);
  if (path !== 'local') client.transport.direct.started = true;
  if (path === 'rtc') client.transport.direct.channel = {available:true,fetch:fetcher,close() {this.available=false;}};
  return {client,fetcher,requests,cancellations,get source() {return controller;},set session(value) {session=value;},set descriptor(value) {version=value;},set eventStatus(value) {eventStatus=value;}};
}

test.each(['local','relay','rtc'])('%s uses the same subscription, cursor recovery and fresh host session', async path => {
  const f = fixture(path), received = [];
  const stream = f.client.events('/workspace/events',{status:true});
  expect(stream).toBeInstanceOf(EventSubscription);
  stream.addEventListener('tail',event => received.push([event.lastEventId,stream.session.csrf]));
  await vi.waitFor(() => expect(stream.readyState).toBe(1));
  f.source.enqueue(new TextEncoder().encode('id: 7\nevent: tail\ndata: {}\n\n'));
  await vi.waitFor(() => expect(received).toEqual([['7','csrf-first']]));
  f.session = 'csrf-restarted'; f.descriptor = {...descriptor,host:{version:'2',instance:'second'}};
  stream.reconnect({manual:true});
  await vi.waitFor(() => expect(f.requests.filter(item => item.path.endsWith('/events'))).toHaveLength(2));
  expect(f.requests.at(-1).options.headers.get('last-event-id')).toBe('7');
  f.source.enqueue(new TextEncoder().encode('id: 8\nevent: tail\ndata: {}\n\n'));
  await vi.waitFor(() => expect(received.at(-1)).toEqual(['8','csrf-restarted']));
  expect(f.client.protocol.host.instance).toBe('second');
  stream.close(); await vi.waitFor(() => expect(f.cancellations).toHaveLength(2));
});
test.each(['local','relay','rtc'])('%s stops permanent authentication failures and never retries manually', async path => {
  const f = fixture(path); f.eventStatus=401;
  const stream = f.client.events('/workspace/events',{status:true});
  await vi.waitFor(() => expect(stream.readyState).toBe(2));
  expect(stream.failure).toMatchObject({status:401,retryable:false});
  const count = f.fetcher.mock.calls.length; stream.reconnect({manual:true});
  expect(f.fetcher).toHaveBeenCalledTimes(count);
});
test('route migration retains the cursor, cancels the old reader and ignores statistics-only updates', async () => {
  const f = fixture('relay'), stream = f.client.events('/workspace/events',{status:true});
  await vi.waitFor(() => expect(stream.readyState).toBe(1));
  f.source.enqueue(new TextEncoder().encode('id: 42\ndata: ready\n\n'));
  await vi.waitFor(() => expect(stream.lastEventId).toBe('42'));
  f.client.transport.direct.channel={available:true,fetch:f.fetcher,close() {this.available=false;}};
  f.client.connection.update({rtc:'connected'});
  await vi.waitFor(() => expect(f.requests.filter(item => item.path.endsWith('/events'))).toHaveLength(2));
  expect(f.requests.at(-1).options.headers.get('last-event-id')).toBe('42');
  expect(f.cancellations).toHaveLength(1);
  for (let i=0;i<10;i++) f.client.connection.update({path:{rtt:i}});
  expect(f.requests.filter(item => item.path.endsWith('/events'))).toHaveLength(2);
});
test('a terminal socket retains its authorized path when switching from WebSocket to RTC', () => {
  const f = fixture('rtc'); f.client.transport.direct.socket = vi.fn();
  f.client.socket('ws://workspace.example/api/devices/test/profiles/test/terminal/socket?launch=one');
  expect(f.client.transport.direct.socket).toHaveBeenCalledWith('/terminal/socket?launch=one');
  expect(() => f.client.socket('ws://untrusted.example/terminal/socket')).toThrow('untrusted');
});

test('a standalone signed viewer subscribes without requiring the task Workspace service', async () => {
  const f = fixture('local');
  const stream = f.client.events('/preview/signed-file/events');
  await vi.waitFor(() => expect(stream.readyState).toBe(1));
  expect(f.requests.map(request => request.path)).toEqual(['/preview/signed-file/events']);
});
test('application sources cannot depend on carrier implementations or branch on transport mode', () => {
  for (const file of ['assets/workspace.js','assets/workspace-sessions.js','web/WorkspaceAccountMenu.js','web/terminal-controller.js','web/turn-preview.js','web/viewer.js']) {
    const source = fs.readFileSync(new URL('../../'+file,import.meta.url),'utf8');
    expect(source,file).not.toContain('EventSource');
    expect(source,file).not.toMatch(/workspaceClient\.(?:mode|direct|rtcUnavailable|relayFetch)|new (?:EventSource|WebSocket|RTCPeerConnection)\(/u);
  }
  const protocol = fs.readFileSync(new URL('../../web/protocol/WorkspaceProtocol.js',import.meta.url),'utf8');
  expect(protocol).not.toMatch(/mode\s*===|RTCPeerConnection|new WebSocket|\bfetch\(this\.url/u);
  for (const file of fs.readdirSync(new URL('../../web/transport/',import.meta.url)).filter(name => name.endsWith('.js'))) {
    expect(fs.readFileSync(new URL('../../web/transport/'+file,import.meta.url),'utf8')).not.toMatch(/from ['"][^'"]*(?:client\/|assets\/)/u);
  }
});
