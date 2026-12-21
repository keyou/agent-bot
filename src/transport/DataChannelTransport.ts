import { EventEmitter } from "node:events";
import type { RTCDataChannel, RTCPeerConnection } from "werift";
import { MAX_FRAME_BYTES } from "../protocol/WorkspaceProtocol.js";
import type { FrameTransport } from "./FrameTransport.js";

/** DTLS/SCTP and WebSocket share framing; neither decides application authority. */
export class DataChannelTransport extends EventEmitter implements FrameTransport {
  constructor(private readonly channel: RTCDataChannel, private readonly connection: RTCPeerConnection) {
    super();
    channel.onMessage.subscribe(data => {
      const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data);
      if (bytes.length > MAX_FRAME_BYTES) { this.close(); return; }
      this.emit("message", bytes);
    });
    channel.stateChange.subscribe(state => { if (state === "closed") this.emit("close"); });
    channel.error.subscribe(() => this.close());
  }
  get readyState(): number { return this.channel.readyState === "open" ? 1 : 3; }
  get bufferedAmount(): number { return this.channel.bufferedAmount; }
  send(data: string, callback: (error?: Error) => void): void {
    try {
      if (this.readyState !== 1) throw new Error("Data channel is closed.");
      this.channel.send(data); callback();
    } catch (error) { callback(error instanceof Error ? error : new Error(String(error))); }
  }
  close(): void { void this.connection.close().catch(() => undefined); }
}
