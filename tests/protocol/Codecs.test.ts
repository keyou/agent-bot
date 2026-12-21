import { expect, test } from 'vitest';
import { EventStreamDecoder } from '../../src/protocol/EventStreamDecoder.js';
import { encodeSocketMessage, SocketMessageDecoder, MAX_SOCKET_MESSAGE_BYTES } from '../../src/protocol/SocketMessages.js';
import { decodeFrame, encodeFrame } from '../../src/protocol/FrameCodec.js';
import { MAX_FRAME_BYTES } from '../../src/protocol/WorkspaceProtocol.js';

test('SSE handles UTF-8 and every CR/LF boundary while preserving cursor and retry hints', () => {
  const bytes = new TextEncoder().encode(':comment\rid: 12\r\nretry: 5000\nevent: tail\rdata: 你好\r\ndata: world\n\rdata: next\n\n');
  for (let split=0;split<=bytes.length;split++) {
    const decoder = new EventStreamDecoder();
    const events = [...decoder.push(bytes.subarray(0,split)),...decoder.push(bytes.subarray(split))];
    expect(events).toEqual([{type:'tail',data:'你好\nworld',lastEventId:'12'},{type:'message',data:'next',lastEventId:'12'}]);
    expect(decoder.retry).toBe(5000);
  }
});
test('SSE resets an empty cursor, rejects NUL IDs and does not dispatch incomplete events', () => {
  const decoder = new EventStreamDecoder('old');
  const events = [...decoder.push(new TextEncoder().encode('id:\nid: bad\0id\nretry: -1\nevent:\ndata: value\n\ndata: unfinished'))];
  expect(events).toEqual([{type:'message',data:'value',lastEventId:''}]); expect(decoder.retry).toBe(0);
});
test('SSE bounds an unfinished event across many individually small chunks', () => {
  const decoder = new EventStreamDecoder(); const chunk = new TextEncoder().encode('data: '+'x'.repeat(1024*1024)+'\n');
  expect(() => { for (let i=0;i<17;i++) [...decoder.push(chunk)]; }).toThrow('limit');
});
test('socket framing handles fragmented headers, coalesced messages and empty payloads', () => {
  const payloads = ['你好','', 'terminal\u001b[0m'].map(value => new TextEncoder().encode(value));
  const bytes = Buffer.concat(payloads.map(value => encodeSocketMessage(value)));
  for (let split=0;split<=bytes.length;split++) {
    const decoder = new SocketMessageDecoder();
    const messages = [...decoder.push(bytes.subarray(0,split)),...decoder.push(bytes.subarray(split))];
    expect(messages.map(value => new TextDecoder().decode(value))).toEqual(['你好','','terminal\u001b[0m']); decoder.finish();
  }
});
test('socket framing rejects an oversized length before its payload and rejects truncation', () => {
  const bytes = new Uint8Array(4); new DataView(bytes.buffer).setUint32(0,MAX_SOCKET_MESSAGE_BYTES+1);
  expect(() => [...new SocketMessageDecoder().push(bytes)]).toThrow('too large');
  expect(() => encodeSocketMessage(new Uint8Array(MAX_SOCKET_MESSAGE_BYTES+1))).toThrow('too large');
  const decoder = new SocketMessageDecoder(); [...decoder.push(new Uint8Array([0,0,0,2,65]))];
  expect(() => decoder.finish()).toThrow('Truncated');
});
test('the shared frame codec validates controls and enforces UTF-8 byte limits', () => {
  const frame = {type:'end' as const,id:'01234567-89ab-4def-8123-456789abcdef'};
  expect(decodeFrame(encodeFrame(frame))).toEqual(frame);
  const control = {type:'revocation-ack' as const,id:frame.id};
  expect(decodeFrame(encodeFrame(control),true)).toEqual(control);
  expect(() => decodeFrame(encodeFrame(control))).toThrow();
  expect(() => decodeFrame(JSON.stringify({...frame,unexpected:true}))).toThrow();
  expect(() => decodeFrame(' '.repeat(MAX_FRAME_BYTES+1))).toThrow('frame');
  expect(() => encodeFrame({type:'data',id:frame.id,data:'好'.repeat(MAX_FRAME_BYTES/2)})).toThrow('large');
});
