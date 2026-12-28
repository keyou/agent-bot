import { randomUUID } from "node:crypto";
import { PassThrough } from "node:stream";
import { FRAME_TRANSPORT_OPEN, type FrameTransport, type FrameData } from '../transport/FrameTransport.js';
import { decodeFrame, encodeFrame } from './FrameCodec.js';
import { MAX_CONNECTION_STREAMS, STREAM_CHUNK_BYTES, STREAM_WINDOW_BYTES,
  type StreamMetadata, type StreamHeaders, type TransportFrame, type ConnectionControl } from "./WorkspaceProtocol.js";

export class MultiplexStream {
  readonly input = new PassThrough({ highWaterMark: STREAM_CHUNK_BYTES });
  readonly signal: AbortSignal;
  readonly headers: Promise<StreamHeaders>;
  private readonly abort = new AbortController();
  private credit = STREAM_WINDOW_BYTES;
  private receivedCredit = STREAM_WINDOW_BYTES;
  private wake?: () => void;
  private sentEnd = false;
  private receivedEnd = false;
  private receivedHeaders = false;
  private sentHeaders = false;
  private queuedBytes = 0;
  private queue: Promise<void> = Promise.resolve();
  private readonly timer: NodeJS.Timeout;
  private resolveHeaders!: (value: StreamHeaders) => void;
  private rejectHeaders!: (error: Error) => void;

  constructor(readonly id: string, readonly metadata: StreamMetadata, private readonly peer: MultiplexPeer) {
    this.signal = this.abort.signal;
    this.headers = new Promise((resolve, reject) => { this.resolveHeaders = resolve; this.rejectHeaders = reject; });
    void this.headers.catch(() => undefined);
    this.input.on("error", () => undefined);
    this.timer = setTimeout(() => this.cancel(), Math.min(Math.max(1, metadata.expiresAt - Date.now()), 8 * 60 * 60_000));
    this.timer.unref();
  }
  async sendHeaders(value: StreamHeaders): Promise<void> {
    if (this.sentHeaders || this.signal.aborted) throw new Error("Stream headers were already sent or the stream closed.");
    this.sentHeaders = true;
    await this.peer.send({ type: "headers", id: this.id, value });
  }
  write(value: Uint8Array): Promise<void> {
    if (this.sentEnd || this.signal.aborted) return Promise.reject(new Error("Stream closed."));
    this.queuedBytes += value.byteLength;
    if (this.queuedBytes > 2 * STREAM_WINDOW_BYTES) { this.cancel(); return Promise.reject(new Error("Stream backpressure exceeded.")); }
    const bytes = Buffer.from(value);
    const operation = this.queue.then(async () => {
      for (let offset = 0; offset < bytes.length;) {
        while (this.credit === 0 && !this.signal.aborted) await new Promise<void>(resolve => { this.wake = resolve; });
        if (this.signal.aborted) throw new Error("Stream closed.");
        const count = Math.min(STREAM_CHUNK_BYTES, this.credit, bytes.length - offset);
        this.credit -= count;
        await this.peer.send({ type: "data", id: this.id, data: bytes.subarray(offset, offset + count).toString("base64") });
        offset += count;
      }
    }).finally(() => { this.queuedBytes -= bytes.length; });
    this.queue = operation.catch(() => { this.cancel(); });
    return operation;
  }
  async end(): Promise<void> {
    if (this.sentEnd || this.signal.aborted) return;
    this.sentEnd = true;
    await this.queue;
    if (!this.signal.aborted) await this.peer.send({ type: "end", id: this.id });
    this.finish();
  }
  cancel(notify = true): void {
    if (this.signal.aborted) return;
    this.abort.abort(); this.wake?.(); clearTimeout(this.timer);
    this.rejectHeaders(new Error("Connection closed before response headers."));
    this.input.destroy(new Error("Stream cancelled."));
    this.peer.remove(this.id);
    if (notify) void this.peer.send({ type: "cancel", id: this.id }).catch(() => undefined);
  }
  receive(frame: Exclude<TransportFrame, { type: "open" }>): void {
    if (this.signal.aborted) return;
    if (frame.type === "cancel") { this.cancel(false); return; }
    if (frame.type === "credit") {
      if (this.credit + frame.bytes > STREAM_WINDOW_BYTES) throw new Error("Invalid stream credit.");
      this.credit += frame.bytes; this.wake?.(); this.wake = undefined;
    } else if (frame.type === "headers") {
      if (this.receivedHeaders) throw new Error("Duplicate response headers.");
      this.receivedHeaders = true; this.resolveHeaders(frame.value);
    } else if (frame.type === "end") {
      if (this.receivedEnd) throw new Error("Duplicate stream end.");
      this.receivedEnd = true; this.input.end(); this.finish();
    } else {
      const bytes = Buffer.from(frame.data, "base64");
      if (this.receivedEnd || bytes.length === 0 || bytes.length > STREAM_CHUNK_BYTES || bytes.length > this.receivedCredit) throw new Error("Invalid stream data.");
      this.receivedCredit -= bytes.length;
      this.input.write(bytes, error => {
        if (error || this.signal.aborted || this.receivedEnd) return;
        this.receivedCredit += bytes.length;
        void this.peer.send({ type: "credit", id: this.id, bytes: bytes.length }).catch(() => this.cancel(false));
      });
    }
  }
  private finish(): void {
    if (!this.sentEnd || !this.receivedEnd) return;
    clearTimeout(this.timer); this.peer.remove(this.id);
    if (!this.receivedHeaders) this.rejectHeaders(new Error("Stream ended without response headers."));
  }
}

export class MultiplexPeer {
  private readonly streams = new Map<string, MultiplexStream>();
  private readonly revocations = new Map<string, {resolve(): void; reject(error: Error): void; timer: NodeJS.Timeout}>();
  private closed = false;
  constructor(private readonly socket: FrameTransport, private readonly onOpen: (stream: MultiplexStream) => Promise<void>,
    private readonly onRevoke?: (sessionId: string, expiresAt: number) => void,
    private readonly onDeviceName?: (name: string) => void) {
    socket.on("message", data => this.receive(data));
    socket.on("close", () => this.close());
    socket.on("error", () => this.close());
  }
  get activeStreams(): number { return this.streams.size; }
  open(metadata: StreamMetadata): MultiplexStream {
    if (this.closed || this.streams.size >= MAX_CONNECTION_STREAMS) throw new Error("Connection is unavailable or busy.");
    const stream = new MultiplexStream(randomUUID(), metadata, this);
    this.streams.set(stream.id, stream);
    void this.send({ type: "open", id: stream.id, metadata }).catch(() => stream.cancel(false));
    return stream;
  }
  async revokeSession(sessionId: string, expiresAt: number): Promise<void> {
    if (this.revocations.size >= 128) { this.close(); return; }
    const id = randomUUID();
    const acknowledged = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => this.close(), 5000); timer.unref();
      this.revocations.set(id, {resolve, reject, timer});
    });
    void this.send({type: "revoke-session", id, sessionId, expiresAt}).catch(() => this.close());
    await acknowledged;
  }
  send(frame: TransportFrame | ConnectionControl): Promise<void> {
    if (this.closed || this.socket.readyState !== FRAME_TRANSPORT_OPEN) return Promise.reject(new Error("Connection closed."));
    if (this.socket.bufferedAmount > 8 * 1024 * 1024) { this.close(); return Promise.reject(new Error("Connection backpressure exceeded.")); }
    return new Promise((resolve, reject) => this.socket.send(encodeFrame(frame), error => error ? reject(error) : resolve()));
  }
  remove(id: string): void { this.streams.delete(id); }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.revocations.values()) { clearTimeout(pending.timer); pending.reject(new Error("Revocation connection closed.")); }
    this.revocations.clear();
    for (const stream of this.streams.values()) stream.cancel(false);
    this.streams.clear();
    this.socket.close(1000, "Connection ended");
  }
  private receive(data: FrameData): void {
    try {
      const bytes = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data);
      const frame = decodeFrame(bytes.toString('utf8'),true);
      if (frame.type === "device-name") {
        if (!this.onDeviceName) throw new Error("Peer cannot rename devices.");
        this.onDeviceName(frame.name);
        return;
      }
      if (frame.type === 'revoke-session' || frame.type === 'revocation-ack') {
        if (frame.type === "revoke-session") {
          if (!this.onRevoke) throw new Error("Peer cannot revoke sessions.");
          this.onRevoke(frame.sessionId, frame.expiresAt);
          for (const stream of this.streams.values()) if (stream.metadata.sessionId === frame.sessionId) stream.cancel();
          void this.send({type: "revocation-ack", id: frame.id}).catch(() => this.close());
        } else {
          const pending = this.revocations.get(frame.id);
          if (!pending) throw new Error("Unexpected revocation acknowledgement.");
          clearTimeout(pending.timer); this.revocations.delete(frame.id); pending.resolve();
        }
        return;
      }
      if (frame.type !== "open") { this.streams.get(frame.id)?.receive(frame); return; }
      if (this.streams.has(frame.id) || this.streams.size >= MAX_CONNECTION_STREAMS || frame.metadata.expiresAt <= Date.now()) throw new Error("Invalid stream open.");
      const stream = new MultiplexStream(frame.id, frame.metadata, this);
      this.streams.set(frame.id, stream);
      void this.onOpen(stream).catch(() => stream.cancel());
    } catch {
      this.socket.close(1008, "Invalid protocol frame"); this.close();
    }
  }
}
