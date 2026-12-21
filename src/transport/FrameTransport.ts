export type FrameData = Buffer | ArrayBuffer | Buffer[];
export const FRAME_TRANSPORT_OPEN = 1;

/** Structural carrier contract implemented by WebSocket and RTC adapters. */
export interface FrameTransport {
  readonly readyState: number;
  readonly bufferedAmount: number;
  on(event: 'message', listener: (data: FrameData) => void): unknown;
  on(event: 'close' | 'error', listener: () => void): unknown;
  send(data: string, callback: (error?: Error) => void): void;
  close(code?: number, reason?: string): void;
}
