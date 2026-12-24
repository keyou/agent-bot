import { decodeFrame, encodeFrame } from '../../src/protocol/FrameCodec.js';
import { MAX_CONNECTION_STREAMS, STREAM_CHUNK_BYTES, STREAM_WINDOW_BYTES } from '../../src/protocol/WorkspaceProtocol.js';
import { workspaceRequestLimits } from '../../src/protocol/WorkspaceAttachments.js';
import { TransportError } from '../transport/TransportError.js';

const encode = bytes => btoa(Array.from(bytes, value => String.fromCharCode(value)).join(''));
const decode = text => Uint8Array.from(atob(text), value => value.charCodeAt(0));
// Match the host connection lease and keep browser timers below their 32-bit limit.
const expiryTimer = (expiresAt, expire) => setTimeout(() => expire(new TransportError(expiresAt <= Date.now() ? 'expired' : 'closed')),
  Math.min(8 * 60 * 60_000, Math.max(1, expiresAt - Date.now())));

class ChannelStream {
  constructor(connection, metadata) {
    this.connection = connection; this.id = crypto.randomUUID(); this.metadata = metadata;
    this.credit = STREAM_WINDOW_BYTES; this.receiveCredit = STREAM_WINDOW_BYTES; this.queue = []; this.sendQueue = Promise.resolve(); this.queued = 0;
    this.headers = new Promise((resolve, reject) => { this.resolveHeaders = resolve; this.rejectHeaders = reject; });
    this.headers.catch(() => {});
    this.body = new ReadableStream({start: controller => { this.controller = controller; },
      pull: () => { this.pulling = true; this.flush(); }, cancel: () => this.cancel()}, {highWaterMark:0});
    this.expiry = expiryTimer(metadata.expiresAt, error => this.cancel(true,error));
  }
  flush() {
    if (this.closed || !this.pulling) return;
    const chunk = this.queue.shift();
    if (chunk) {
      this.pulling = false; this.controller.enqueue(chunk); this.receiveCredit += chunk.length;
      if (!this.receivedEnd) this.connection.send({type:'credit',id:this.id,bytes:chunk.length});
    } else if (this.receivedEnd) { this.controller.close(); this.finish(); }
  }
  receive(frame) {
    if (this.closed) return;
    if (frame.type === 'headers') {
      if (this.head) throw new Error('Duplicate response headers.');
      this.head = frame.value; this.resolveHeaders(frame.value);
    } else if (frame.type === 'data') {
      const bytes = decode(frame.data);
      if (this.receivedEnd || !bytes.length || bytes.length > STREAM_CHUNK_BYTES || bytes.length > this.receiveCredit) throw new Error('Invalid stream data.');
      this.receiveCredit -= bytes.length; this.queue.push(bytes); this.flush();
    } else if (frame.type === 'credit') {
      if (this.credit + frame.bytes > STREAM_WINDOW_BYTES) throw new Error('Invalid stream credit.');
      this.credit += frame.bytes; this.wake?.(); this.wake = undefined;
      this.onCredit?.(frame.bytes);
    } else if (frame.type === 'end') {
      if (this.receivedEnd || !this.head) throw new Error('Invalid stream end.');
      this.receivedEnd = true; this.flush(); this.finish();
    } else if (frame.type === 'cancel') this.cancel(false);
    else throw new Error('Unexpected stream frame.');
  }
  write(bytes) {
    if (this.closed || this.sentEnd) return Promise.reject(this.failure || new TransportError('closed'));
    this.queued += bytes.length;
    if (this.queued > 2 * STREAM_WINDOW_BYTES) { const error = new TransportError('backpressure'); this.cancel(true,error); return Promise.reject(error); }
    const operation = this.sendQueue.then(async () => {
      for (let offset = 0; offset < bytes.length;) {
        while (!this.credit && !this.closed) await new Promise(resolve => {this.wake = resolve;});
        if (this.closed) throw this.failure || new TransportError('closed');
        const count = Math.min(this.credit, STREAM_CHUNK_BYTES, bytes.length - offset); this.credit -= count;
        this.connection.send({type:'data',id:this.id,data:encode(bytes.subarray(offset,offset+count))}); offset += count;
      }
    }).finally(() => {this.queued -= bytes.length;});
    this.sendQueue = operation.catch(error => this.cancel(true,error)); return operation;
  }
  async end() {
    if (this.closed || this.sentEnd) return; this.sentEnd = true;
    await this.sendQueue; if (this.closed) return;
    this.connection.send({type:'end',id:this.id}); this.finish();
  }
  finish() {
    if (this.sentEnd && this.receivedEnd) {clearTimeout(this.expiry); this.cleanup?.(); this.connection.streams.delete(this.id);}
  }
  cancel(notify = true, error = new TransportError('cancelled')) {
    if (this.closed) return; this.closed = true; clearTimeout(this.expiry); this.cleanup?.(); this.wake?.();
    this.failure = error; this.rejectHeaders(error);
    this.controller.error(error); this.queue.length = 0; this.connection.streams.delete(this.id);
    if (notify) {try {this.connection.send({type:'cancel',id:this.id});} catch {}}
  }
}

/** Bounded request streams over an injected ordered message carrier. */
export class MultiplexConnection {
  constructor(transport, scope, onClose) {
    this.transport = transport; this.scope = scope; this.onClose = onClose; this.streams = new Map();
    this.expiry = expiryTimer(scope.expiresAt,error => this.close(error));
    this.unmessage = transport.onMessage(message => {
      try {
        const frame = decodeFrame(message);
        if (frame.type === 'open') throw new Error('The host cannot initiate browser operations.');
        this.streams.get(frame.id)?.receive(frame);
      } catch (cause) { this.close(new TransportError('protocol',{cause})); }
    });
    this.unclose = transport.onClose(error => this.close(error));
  }
  get available() { return !this.closed && this.transport.available && this.scope.expiresAt > Date.now(); }
  send(frame) {
    if (!this.available) throw new TransportError('unavailable');
    this.transport.send(encodeFrame(frame));
  }
  open(metadata) {
    if (!this.available || this.streams.size >= MAX_CONNECTION_STREAMS) throw new TransportError(this.available ? 'backpressure' : 'unavailable');
    const stream = new ChannelStream(this, {...metadata,...this.scope}); this.streams.set(stream.id,stream);
    try {this.send({type:'open',id:stream.id,metadata:stream.metadata});} catch (error) {stream.cancel(false,error); throw error;}
    return stream;
  }
  async fetch(path, options = {}) {
    const request = new Request(new URL(path, location.origin), options);
    request.signal.throwIfAborted();
    const stream = this.open({kind:'http',method:request.method,path,headers:Object.fromEntries(request.headers)});
    if (options.onUploadProgress) {
      // Count bytes consumed by the host, not bytes buffered in the data channel.
      let received = 0;
      stream.onCredit = bytes => options.onUploadProgress(received += bytes);
    }
    const cancel = () => stream.cancel(true,request.signal.reason); request.signal.addEventListener('abort',cancel,{once:true});
    const { timeoutMs } = workspaceRequestLimits(request.method,path);
    const headTimeout = setTimeout(() => stream.cancel(true,new TransportError('timeout')),timeoutMs);
    stream.cleanup = () => {clearTimeout(headTimeout); request.signal.removeEventListener('abort',cancel);};
    const upload = (async () => {
      if (request.body) {
        const reader = request.body.getReader();
        try {
          while (true) {
            const {done,value} = await reader.read(); if (done) break;
            for (let offset = 0; offset < value.length; offset += STREAM_CHUNK_BYTES) {
              await stream.write(value.subarray(offset, offset + STREAM_CHUNK_BYTES));
            }
          }
        }
        finally {reader.releaseLock();}
      }
      await stream.end();
    })();
    upload.catch(error => stream.cancel(true,error));
    try {
      const head = await stream.headers;
      clearTimeout(headTimeout);
      // The host stops granting credit once it sees the end of the request.
      // A successful response confirms any final bytes still in the window.
      if (stream.sentEnd && head.status >= 200 && head.status < 300 && stream.credit < STREAM_WINDOW_BYTES)
        stream.onCredit?.(STREAM_WINDOW_BYTES-stream.credit);
      stream.onCredit = undefined;
      const body = request.method === 'HEAD' || [204,205,304].includes(head.status) ? null : stream.body;
      if (!body) void stream.body.cancel();
      return new Response(body,{status:head.status,headers:head.headers});
    } catch (error) {stream.cancel(true,error); throw error;}
  }
  close(error = new TransportError('closed')) {
    if (this.closed) return; this.closed = true; clearTimeout(this.expiry);
    this.unmessage(); this.unclose();
    for (const stream of this.streams.values()) stream.cancel(false,error);
    this.streams.clear(); this.transport.close(error); this.onClose?.(error);
  }
}
