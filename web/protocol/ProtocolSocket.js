import { SocketMessageDecoder, encodeSocketMessage } from '../../src/protocol/SocketMessages.js';
const emit = (target,event) => {target.dispatchEvent(event); target['on'+event.type]?.(event);};

/** Terminal messages keep explicit framing and never replay across a disconnect. */
export class ProtocolSocket extends EventTarget {
  constructor(connection, path) {
    super(); this.readyState = 0; this.url = path;
    queueMicrotask(() => this.connect(connection,path));
  }
  async connect(connection,path) {
    if (this.readyState !== 0) return;
    try {
      const stream = this.stream = connection.open({kind:'socket',path,headers:{}});
      const timer = setTimeout(() => stream.cancel(),10_000);
      let head; try {head = await stream.headers;} finally {clearTimeout(timer);}
      if (head.status !== 200) throw new Error('Terminal connection rejected.');
      this.readyState = 1; emit(this,new Event('open'));
      const reader = stream.body.getReader(); const decoder = new SocketMessageDecoder();
      try {
        while (this.readyState === 1) {
          const {done,value} = await reader.read(); if (done) break;
          for (const message of decoder.push(value)) emit(this,new MessageEvent('message',{data:new TextDecoder('utf-8',{fatal:true}).decode(message)}));
        }
        decoder.finish();
      } finally {reader.releaseLock();}
    } catch {if (this.readyState !== 3) emit(this,new Event('error'));}
    this.close(1006,'Connection ended');
  }
  send(value) {
    if (this.readyState !== 1) throw new DOMException('Terminal is not connected.','InvalidStateError');
    const data = new TextEncoder().encode(String(value));
    const framed = encodeSocketMessage(data);
    void this.stream.write(framed).catch(() => this.close(1006,'Connection interrupted'));
  }
  close(code = 1000, reason = '') {
    if (this.readyState === 3) return; this.readyState = 3; this.stream?.cancel();
    emit(this,new CloseEvent('close',{code,reason,wasClean:code===1000}));
  }
}
