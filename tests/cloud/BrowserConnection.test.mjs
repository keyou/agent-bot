import { DataChannelTransport } from '../../web/transport/DataChannelTransport.js';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { WorkspaceClient } from '../../web/client/WorkspaceClient.js';
import { MultiplexConnection } from '../../web/protocol/MultiplexConnection.js';
import { ConnectionState, connectionDetails, requestBars, selectedRtcPath } from '../../web/transport/ConnectionState.js';
import { TransportError } from '../../web/transport/TransportError.js';

const connections = [];
beforeEach(() => {
  vi.stubGlobal('window',{location:new URL('https://workspace.example/')});
  vi.stubGlobal('location',new URL('https://workspace.example/'));
});
afterEach(() => { connections.splice(0).forEach(value => value.close()); vi.useRealTimers(); vi.unstubAllGlobals(); });
function client(fetcher) {
  const value = new WorkspaceClient({mode:'cloud',prefix:'/api/devices/test/profiles/test'});
  value.transport.direct.channel = {available:true,fetch:vi.fn(fetcher),close:vi.fn(function () {this.available=false;})};
  value.transport.fallback.fetch = vi.fn(async () => Response.json({entries:[]}));
  return value;
}
test('cloud page URLs preserve task, chat and layout while API URLs stay device-scoped',() => {
  const prefix='/api/devices/16bb7679-480f-4131-b45a-a2870a3cf03b/profiles/profile%3Atest';
  const c=new WorkspaceClient({mode:'cloud',prefix});
  const old=prefix+'/workspace?task=task-a&chat=%7B%22offset%22%3A2308%7D#workspace=%7B%22v%22%3A1%7D';
  const page=c.pageUrl(old);
  expect(page.pathname).toBe('/workspace');
  expect(page.searchParams.get('device')).toBe('16bb7679-480f-4131-b45a-a2870a3cf03b');
  expect(page.searchParams.get('profile')).toBe('profile:test');
  expect(page.searchParams.get('task')).toBe('task-a');
  expect(page.searchParams.get('chat')).toBe('{"offset":2308}');
  expect(page.hash).toBe('#workspace=%7B%22v%22%3A1%7D');
  expect(c.url('/workspace/task').pathname).toBe(prefix+'/workspace/task');
  expect(c.pageUrl(prefix+'/workspace?api=files').pathname).toBe(prefix+'/workspace');
  expect(new WorkspaceClient().pageUrl('/local/workspace?task=a').pathname).toBe('/local/workspace');
});
test.each([
  ['https://workspace.example/','http://host.example:1423/'],
  ['http://workspace.example/','http://host.example:1423/'],
  ['https://workspace.example:9443/','http://host.example:1423/'],
])('host resources use the complete cloud origin %s',(origin,host) => {
  vi.stubGlobal('window',{location:new URL(origin)});
  const prefix='/api/devices/16bb7679-480f-4131-b45a-a2870a3cf03b/profiles/profile%3Atest';
  const c=new WorkspaceClient({mode:'cloud',prefix});
  c.trustResource(new URL(host).origin); c.transport.endpoint.hostBasePath='/host';
  const preview=c.resource(new URL('/host/turn-preview/signed-token?turn=earlier#answer',host));
  expect(preview).toBe(new URL(prefix+'/turn-preview/signed-token?turn=earlier#answer',origin).href);
});
test('rendered cloud links keep page routes and explicit device selection',() => {
  const prefix='/api/devices/16bb7679-480f-4131-b45a-a2870a3cf03b/profiles/profile%3Atest';
  const c=new WorkspaceClient({mode:'cloud',prefix});
  const page=new URL(c.resource('https://workspace.example/workspace'));
  expect(page.pathname).toBe('/workspace');
  expect(page.searchParams.get('device')).toBe('16bb7679-480f-4131-b45a-a2870a3cf03b');
  expect(page.searchParams.get('profile')).toBe('profile:test');
  const other='https://workspace.example/workspace?device=other&profile=other&task=old#chat';
  expect(c.resource(other)).toBe(other);
  expect(c.resource('https://workspace.example/#workspace')).toBe('https://workspace.example/#workspace');
  expect(new URL(c.resource(prefix+'/workspace?task=old')).pathname).toBe('/workspace');
  expect(c.resource('/workspace/image?id=file')).toBe('https://workspace.example'+prefix+'/workspace/image?id=file');
  expect(c.url('/workspace').pathname).toBe(prefix+'/workspace');
});
test('request signal uses four latency bands and distinguishes missing readings', () => {
  expect([undefined, 0, 99, 100, 299, 300, 800, 801, 1781].map(requestBars)).toEqual([0, 4, 4, 3, 3, 2, 2, 1, 1]);
});
test('the latest request includes reading the body and ignores failed reads and open streams',async () => {
  vi.useFakeTimers();
  const c = client(async () => Response.json({serverMs:126}));
  await c.readJson('/workspace/focus',{},() => vi.advanceTimersByTime(1781));
  const sample = c.connection.value.lastRequest;
  expect(sample).toEqual({ms:1781,serverMs:126,at:Date.now()});
  expect(connectionDetails(c.connection.value).split('\n')[0]).toBe('请求延迟：1781 ms');
  await c.fetch('/workspace/events');
  c.transport.direct.channel.fetch.mockResolvedValueOnce(Response.json({}, {status:503}));
  await c.readJson('/workspace/task');
  expect(c.connection.value.lastRequest).toBe(sample);
  await c.readJson('/workspace/session',{},() => vi.advanceTimersByTime(45));
  expect(c.connection.value.lastRequest.ms).toBe(45);
});
test('tooltip pairs the latest successful request rate with its latency and keeps RTT on the RTC route', async () => {
  vi.useFakeTimers();
  const c = client(async () => Response.json({serverMs:5},{headers:{'Content-Length':'922'}}));
  await c.readJson('/workspace/task',{},() => vi.advanceTimersByTime(30));
  c.connection.update({rtc:'connected',events:{state:'online',path:'webrtc'},path:{kind:'p2p',rtt:1},
    compatibility:{state:'compatible',version:1,hostVersion:'0.1.29-alpha.8'},
    lastHeartbeatAt:new Date(2026,11,25,10,51,22).getTime(),lastConnectedAt:new Date(2026,11,25,10,37,48).getTime()});
  expect(connectionDetails(c.connection.value).split('\n')).toEqual([
    '请求延迟：30 ms · 30 KB/s',
    '通信链路：WebRTC · P2P 直连 · DTLS 加密 · 1ms',
    '通信协议：v1 · 兼容 · 0.1.29-alpha.8',
    '最近心跳：10:51:22',
    '最近建连：10:37:48',
  ]);
  c.connection.update({path:{kind:'p2p'}});
  await c.readJson('/workspace/task');
  expect(connectionDetails(c.connection.value).split('\n').slice(0,2)).toEqual([
    '请求延迟：0 ms','通信链路：WebRTC · P2P 直连 · DTLS 加密',
  ]);
});
test('a disconnected read falls back once while preserving its scope and caller signal',async () => {
  const c = client(async () => {throw new TransportError('closed');}), signal = new AbortController().signal;
  const result = await c.readJson('/workspace/stashes',{signal});
  expect(result.data).toEqual({entries:[]});
  expect(c.transport.direct.channel.fetch.mock.calls[0][0]).toBe('/workspace/stashes');
  expect(c.transport.fallback.fetch).toHaveBeenCalledExactlyOnceWith('/workspace/stashes',{signal});
  expect(c.connection.value.fallbacks).toBe(1); expect(c.transport.direct.channel.close).toHaveBeenCalledOnce();
});
test('a JSON read interrupted after headers is retried from the start through the relay',async () => {
  const c = client(async () => new Response(new ReadableStream({start(controller) {
    controller.enqueue(new TextEncoder().encode('{"entries":'));
    queueMicrotask(() => controller.error(new TransportError('closed')));
  }})));
  expect((await c.readJson('/workspace/stashes')).data).toEqual({entries:[]});
  expect(c.transport.fallback.fetch).toHaveBeenCalledOnce();
});
test('a read timeout reserves time for relay recovery even if the channel never settles',async () => {
  vi.useFakeTimers();
  const c = client(async () => new Promise(() => {}));
  const result = c.readJson('/workspace/stashes');
  await vi.advanceTimersByTimeAsync(5000);
  expect((await result).data.entries).toEqual([]);
  expect(c.connection.value.lastFailure.code).toBe('timeout');
  expect(c.transport.fallback.fetch).toHaveBeenCalledOnce();
});
test('an unavailable relay does not cause an unbounded replay loop',async () => {
  const c = client(async () => {throw new TransportError('closed');});
  c.transport.fallback.fetch.mockRejectedValue(new TypeError('Failed to fetch'));
  await expect(c.readJson('/workspace/stashes')).rejects.toThrow('Failed to fetch');
  expect(c.transport.fallback.fetch).toHaveBeenCalledOnce();
});
test.each(['POST','PUT','DELETE'])('a %s interrupted in flight is never replayed',async method => {
  const c = client(async () => {throw new TransportError('closed');});
  await expect(c.readJson('/operation',{method,body:'{}'})).rejects.toMatchObject({code:'closed'});
  expect(c.transport.fallback.fetch).not.toHaveBeenCalled(); expect(c.transport.direct.channel.fetch).toHaveBeenCalledOnce();
});
test('explicit cancellation preserves its reason and does not retry or close the connection',async () => {
  const c = client(async () => new Promise(() => {})), abort = new AbortController();
  const result = c.fetch('/workspace/stashes',{signal:abort.signal});
  const error = new DOMException('user cancelled','AbortError'); abort.abort(error);
  await expect(result).rejects.toBe(error);
  expect(c.transport.fallback.fetch).not.toHaveBeenCalled(); expect(c.transport.direct.channel.close).not.toHaveBeenCalled();
});
test('HTTP authorization failures and invalid JSON do not trigger transport replay',async () => {
  const c = client(async () => Response.json({error:'expired'},{status:401}));
  expect((await c.readJson('/session')).response.status).toBe(401);
  c.transport.direct.channel.fetch.mockResolvedValue(new Response('{broken'));
  await expect(c.readJson('/task')).rejects.toBeInstanceOf(SyntaxError);
  expect(c.transport.fallback.fetch).not.toHaveBeenCalled();
});
test('a streaming fetch preserves caller cancellation after response headers',async () => {
  let sentSignal; const c = client(async (path,options) => {sentSignal=options.signal;return new Response('data');});
  const abort = new AbortController(); await c.fetch('/events',{signal:abort.signal});
  abort.abort(); expect(sentSignal.aborted).toBe(true);
});
function channel(lifetime = 60_000) {
  const peer = Object.assign(new EventTarget(),{connectionState:'connected',iceConnectionState:'connected',close:vi.fn()});
  const channel = Object.assign(new EventTarget(),{readyState:'open',bufferedAmount:0,send:vi.fn()});
  const closed = vi.fn(), connection = new MultiplexConnection(new DataChannelTransport(peer,channel),{expiresAt:Date.now()+lifetime},closed);
  connections.push(connection); return {peer,channel,closed,connection};
}
test('thirty-day sessions keep channel streams alive and reconnect at the host lease boundary', async () => {
  vi.useFakeTimers();
  const f = channel(30 * 86400_000), stream = f.connection.open({kind:'http',method:'GET',path:'/events',headers:{}});
  await vi.advanceTimersByTimeAsync(8 * 3600_000 - 1);
  expect(f.connection.available).toBe(true); expect(stream.closed).toBeFalsy();
  await vi.advanceTimersByTimeAsync(1);
  expect(f.connection.available).toBe(false);
  expect(f.closed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({code:'closed',retryable:true}));
  expect(stream.failure.code).toBe('closed');
});
test('HTTP uploads report bytes and preserve scoped POST headers, response status and cancellation',async () => {
  const uploads = [], progress = vi.fn();
  vi.stubGlobal('XMLHttpRequest',class {
    upload = {};
    headers = new Headers();
    open(method,url) { this.method = method; this.responseURL = url; }
    setRequestHeader(name,value) { this.headers.set(name,value); }
    getAllResponseHeaders() { return 'Retry-After: 4\r\nContent-Type: application/json\r\n'; }
    send(body) { this.body = body; uploads.push(this); }
    abort() { this.onabort(); }
  });
  const c = new WorkspaceClient({mode:'cloud',prefix:'/api/devices/test/profiles/test'});
  c.authorize('account');
  const options = {method:'POST',body:'{"files":[]}',headers:{'x-workspace-csrf':'workspace'},onUploadProgress:progress};
  const result = c.readJson('/workspace/operation',options);
  const xhr = uploads[0];
  expect(xhr.responseURL).toBe('https://workspace.example/api/devices/test/profiles/test/workspace/operation');
  expect(xhr.method).toBe('POST');
  expect(xhr.headers.get('x-agentbot-csrf')).toBe('account');
  expect(xhr.headers.get('x-workspace-csrf')).toBe('workspace');
  expect(xhr.body).toBe(options.body);
  xhr.upload.onprogress({loaded:7});
  expect(progress).toHaveBeenCalledExactlyOnceWith(7);
  xhr.status = 429; xhr.response = new TextEncoder().encode('{"error":"busy"}').buffer; xhr.onload();
  const {response,data} = await result;
  expect(response.status).toBe(429);
  expect(response.headers.get('retry-after')).toBe('4');
  expect(data).toEqual({error:'busy'});
  const controller = new AbortController();
  const cancelled = c.readJson('/workspace/operation',{...options,signal:controller.signal});
  controller.abort(new DOMException('timeout','TimeoutError'));
  await expect(cancelled).rejects.toBe(controller.signal.reason);
  expect(uploads).toHaveLength(2);
  c.close();
});
test('direct file progress counts host credits and confirms the final bytes on success',async () => {
  const {connection} = channel(), progress = vi.fn();
  const result = connection.fetch('/workspace/operation',{method:'POST',body:'12345678',onUploadProgress:progress});
  const stream = [...connection.streams.values()][0];
  await vi.waitFor(() => expect(stream.sentEnd).toBe(true));
  expect(progress).not.toHaveBeenCalled();
  stream.receive({type:'credit',bytes:3});
  stream.receive({type:'credit',bytes:4});
  expect(progress.mock.calls).toEqual([[3],[7]]);
  stream.receive({type:'headers',value:{status:200,headers:{}}});
  stream.receive({type:'end'});
  expect((await result).ok).toBe(true);
  expect(progress.mock.calls).toEqual([[3],[7],[8]]);
});
test('a Workspace upload can exceed one minute without extending the timeout for ordinary reads',async () => {
  vi.useFakeTimers();
  const f = channel(600_000);
  const upload = f.connection.fetch('/workspace/operation?retry=1',{method:'POST',body:'{}'});
  const read = f.connection.fetch('/workspace/task');
  const readTimeout = expect(read).rejects.toMatchObject({code:'timeout'});
  await vi.advanceTimersByTimeAsync(60_000);
  await readTimeout;
  expect(f.connection.streams.size).toBe(1);
  const uploadTimeout = expect(upload).rejects.toMatchObject({code:'timeout'});
  await vi.advanceTimersByTimeAsync(240_000);
  await uploadTimeout;
  expect(f.connection.streams.size).toBe(0);
});
test('an expired connection scope can reauthorize a renewed browser login', async () => {
  vi.useFakeTimers();
  const f = channel();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(f.closed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({code:'expired',retryable:true}));
  const c = client(async () => {throw new TransportError('expired');});
  expect((await c.readJson('/workspace/stashes')).data).toEqual({entries:[]});
  expect(c.transport.fallback.fetch).toHaveBeenCalledOnce();
});
test('request abort retains its original reason without closing unrelated channel streams',async () => {
  const f = channel(), abort = new AbortController();
  const result = f.connection.fetch('/stashes',{signal:abort.signal});
  const reason = new DOMException('deadline','TimeoutError'); abort.abort(reason);
  await expect(result).rejects.toBe(reason);
  expect(f.connection.available).toBe(true); expect(f.connection.streams.size).toBe(0);
});
test('ICE disconnection immediately retires a stale channel and reports a typed failure',async () => {
  const f = channel(), request = f.connection.fetch('/stashes');
  f.peer.iceConnectionState='disconnected'; f.peer.dispatchEvent(new Event('iceconnectionstatechange'));
  await expect(request).rejects.toMatchObject({code:'closed'});
  expect(f.connection.available).toBe(false); expect(f.closed).toHaveBeenCalledOnce();
});
test('protocol rejection is distinguished from network closure',async () => {
  const f = channel(), request = f.connection.fetch('/stashes');
  f.channel.dispatchEvent(new MessageEvent('message',{data:'invalid json'}));
  await expect(request).rejects.toMatchObject({code:'protocol'});
});
function stats({remote='host',selected=true} = {}) {
  return new Map([['transport',{type:'transport',selectedCandidatePairId:selected?'chosen':undefined}],
    ['unselected',{type:'candidate-pair',state:'succeeded',localCandidateId:'a',remoteCandidateId:'b'}],
    ['chosen',{type:'candidate-pair',state:'succeeded',localCandidateId:'a',remoteCandidateId:'b',currentRoundTripTime:0.048}],
    ['a',{candidateType:'host',protocol:'udp',address:'private-address'}],
    ['b',{candidateType:remote,protocol:'udp',relayProtocol:remote==='relay'?'tcp':undefined,credential:'never-display'}]]);
}
test('only the selected ICE pair determines the path and no candidate credentials are retained',() => {
  expect(selectedRtcPath(stats())).toMatchObject({kind:'p2p',rtt:48});
  expect(selectedRtcPath(stats({remote:'relay'}))).toMatchObject({kind:'turn',relayProtocol:'tcp'});
  expect(selectedRtcPath(stats({selected:false}))).toBeUndefined();
  expect(JSON.stringify(selectedRtcPath(stats()))).not.toMatch(/private-address|credential/);
});
test('connection details keep request and event paths distinct and preserve a bounded last error',() => {
  const state = new ConnectionState('cloud');
  state.update({rtc:'connected',events:{state:'online',path:'relay'},path:selectedRtcPath(stats({remote:'relay'}))});
  state.failure(new TransportError('timeout'),'读取请求');
  expect(connectionDetails(state.value)).toContain('数据链路：WebRTC · TURN 中继 · DTLS 加密 · 48ms');
  expect(connectionDetails(state.value)).toContain('消息链路：已连接 · 云端转发');
  expect(connectionDetails(state.value)).toContain('云端转发 · HTTPS / WSS · TLS 加密');
  expect(connectionDetails(state.value)).not.toMatch(/通信链路：|ICE 路径：|WebRTC：已连接|传输协议：|UDP|TCP|请求路径：|实时更新：/);
  state.update({path:undefined});
  expect(connectionDetails(state.value)).toContain('正在确认路径');
  expect(connectionDetails(state.value)).not.toContain('P2P 直连');
  state.update({events:{state:'online',path:'webrtc'},path:selectedRtcPath(stats())});
  expect(connectionDetails(state.value)).toContain('通信链路：WebRTC · P2P 直连 · DTLS 加密 · 48ms');
  expect(connectionDetails(state.value)).not.toMatch(/数据链路：|消息链路：|UDP|TCP/);
  state.update({events:{state:'reconnecting',path:'webrtc'}});
  expect(connectionDetails(state.value)).toContain('消息链路：正在重连');
  expect(connectionDetails(state.value)).toContain('数据链路：WebRTC');
  expect(connectionDetails(state.value)).not.toContain('通信链路：');
});
test('plain HTTP connections are not labeled as encrypted and negotiation state stays visible',()=>{
  vi.stubGlobal('location',new URL('http://localhost/'));
  const state=new ConnectionState('cloud');state.update({rtc:'negotiating',stage:'交换协商信息',events:{state:'online',path:'relay'}});
  expect(connectionDetails(state.value)).toContain('HTTP / WebSocket · 未加密');
  expect(connectionDetails(state.value)).toContain('通信链路：云端转发 · HTTP / WebSocket · 未加密');
  expect(connectionDetails(state.value)).toContain('WebRTC：正在协商 · 交换协商信息');
  expect(connectionDetails(state.value)).not.toContain('TLS 加密');
  state.update({mode:'local',events:{state:'online',path:'local'}});
  expect(connectionDetails(state.value)).toBe('通信链路：本机直连 · HTTP / WebSocket · 未加密');
});
