export const MAX_SOCKET_MESSAGE_BYTES = 64 * 1024;

export function encodeSocketMessage(message: Uint8Array): Uint8Array {
  if (message.length > MAX_SOCKET_MESSAGE_BYTES) throw new Error('Socket message too large.');
  const frame = new Uint8Array(message.length+4);
  new DataView(frame.buffer).setUint32(0,message.length); frame.set(message,4); return frame;
}

/** Incremental length-prefixed messages, shared by browser and host. */
export class SocketMessageDecoder {
  private pending: Uint8Array = new Uint8Array(4);
  private used = 0;
  *push(chunk: Uint8Array): Generator<Uint8Array> {
    // Consume incrementally so a coalesced input cannot allocate an unbounded pending frame.
    let offset = 0;
    while (offset < chunk.length) {
      const count = Math.min(this.pending.length-this.used,chunk.length-offset);
      this.pending.set(chunk.subarray(offset,offset+count),this.used); this.used += count; offset += count;
      if (this.used < 4) continue;
      const length = new DataView(this.pending.buffer).getUint32(0);
      if (length > MAX_SOCKET_MESSAGE_BYTES) throw new Error('Socket message too large.');
      if (this.used === length+4) {
        const message = this.pending.subarray(4); this.pending = new Uint8Array(4); this.used = 0; yield message;
      } else if (this.pending.length < length+4) {
        const next = new Uint8Array(length+4); next.set(this.pending); this.pending = next;
      }
    }
  }
  finish(): void { if (this.used) throw new Error('Truncated socket message.'); }
}
