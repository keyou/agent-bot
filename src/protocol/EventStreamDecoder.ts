export interface ServerEvent { type: string; data: string; lastEventId: string }

/** SSE syntax only: no network, timers, credentials or UI dependencies. */
export class EventStreamDecoder {
  private readonly decoder = new TextDecoder();
  private text = '';
  private data: string[] = [];
  private type = 'message';
  private size = 0;
  private skipLf = false;
  retry = 0;
  constructor(public lastEventId = '') {}
  *push(bytes: Uint8Array): Generator<ServerEvent> {
    this.text += this.decoder.decode(bytes,{stream:true});
    let offset = 0;
    for (let index = 0; index < this.text.length; index++) {
      const char = this.text[index];
      if (this.skipLf) { this.skipLf = false; if (char === '\n') { offset = index+1; continue; } }
      if (char !== '\r' && char !== '\n') continue;
      const line = this.text.slice(offset,index); offset = index+1; this.skipLf = char === '\r';
      this.size += line.length;
      if (this.size > 16*1024*1024) throw new Error('Event exceeds the stream limit.');
      if (!line) {
        if (this.data.length) yield {type:this.type || 'message',data:this.data.join('\n'),lastEventId:this.lastEventId};
        this.data = []; this.type = 'message'; this.size = 0; continue;
      }
      if (line.startsWith(':')) continue;
      const colon = line.indexOf(':'), field = colon < 0 ? line : line.slice(0,colon);
      const value = colon < 0 ? '' : line.slice(colon+1).replace(/^ /u,'');
      if (field === 'event') this.type = value;
      else if (field === 'data') this.data.push(value);
      else if (field === 'id' && !value.includes('\0')) this.lastEventId = value;
      else if (field === 'retry' && /^\d+$/u.test(value)) this.retry = Math.max(1000,Math.min(30_000,Number(value)));
    }
    this.text = this.text.slice(offset);
    if (this.size+this.text.length > 16*1024*1024) throw new Error('Event exceeds the stream limit.');
  }
}
