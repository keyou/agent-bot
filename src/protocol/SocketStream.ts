import type { MultiplexStream } from './MultiplexPeer.js';
import { encodeSocketMessage, SocketMessageDecoder } from './SocketMessages.js';

export function packMessage(message: Buffer): Buffer { return Buffer.from(encodeSocketMessage(message)); }
export async function* readMessages(stream: MultiplexStream): AsyncGenerator<Buffer> {
  const decoder = new SocketMessageDecoder();
  for await (const chunk of stream.input) for (const message of decoder.push(chunk as Buffer)) yield Buffer.from(message);
  decoder.finish();
}
