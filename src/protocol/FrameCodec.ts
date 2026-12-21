import { MAX_FRAME_BYTES, connectionControlSchema, transportFrameSchema, type ConnectionControl, type TransportFrame } from './WorkspaceProtocol.js';

export function encodeFrame(frame: TransportFrame | ConnectionControl): string {
  const text = JSON.stringify(frame);
  if (new TextEncoder().encode(text).length > MAX_FRAME_BYTES) throw new Error('Frame too large.');
  return text;
}
export function decodeFrame(text: string, controls: true): TransportFrame | ConnectionControl;
export function decodeFrame(text: string, controls?: false): TransportFrame;
export function decodeFrame(text: string, controls = false): TransportFrame | ConnectionControl {
  if (typeof text !== 'string' || new TextEncoder().encode(text).length > MAX_FRAME_BYTES) throw new Error('Invalid frame.');
  const value: unknown = JSON.parse(text);
  if (controls) {
    const control = connectionControlSchema.safeParse(value);
    if (control.success) return control.data;
  }
  return transportFrameSchema.parse(value);
}
