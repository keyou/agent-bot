import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { once } from "node:events";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import type { JWK } from "jose";
import { CloudStore, opaqueToken, tokenHash, type CloudSession } from "./CloudStore.js";
import { HttpError } from "./HttpSecurity.js";
import { verifyDeviceProof } from "./DeviceProof.js";
import { CLOUD_CHALLENGE_HEADER, clientNonceSchema } from "../protocol/CloudIdentity.js";
import { MultiplexPeer, type MultiplexStream } from "../protocol/MultiplexPeer.js";
import { packMessage, readMessages } from "../protocol/SocketStream.js";
import { MAX_FRAME_BYTES, WORKSPACE_PROTOCOL_VERSION, WORKSPACE_CAPABILITIES, type StreamMetadata } from "../protocol/WorkspaceProtocol.js";
import { RTC_SETUP_TIMEOUT_MS, type RtcOffer } from "../protocol/WebRtcProtocol.js";
import { workspaceRequestLimits } from "../protocol/WorkspaceAttachments.js";

const authSchema = z.object({ type: z.literal("authenticate"), protocol: z.literal(WORKSPACE_PROTOCOL_VERSION), deviceId: z.uuid(), proof: z.string().max(4096) }).strict();
const forwardedHeaders = new Set(["content-type", "content-length", "x-workspace-csrf", "x-workspace-protocol", "range", "if-none-match", "accept", "last-event-id"]);
const responseHeaders = new Set(["content-type", "content-length", "content-range", "accept-ranges", "etag", "cache-control", "content-disposition", "content-security-policy", "retry-after", "x-agentbot-workspace-revision", "x-agentbot-workspace-instance"]);

export class DeviceRelayHub {
  private readonly sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES, perMessageDeflate: false });
  private readonly browserSockets = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024, perMessageDeflate: false });
  private readonly devices = new Map<string, { peer: MultiplexPeer; socket: WebSocket; accountId: string; name?: string }>();
  private readonly streams = new Set<MultiplexStream>();
  private readonly heartbeat: NodeJS.Timeout;
  constructor(private readonly store: CloudStore, private readonly sign: ReturnType<CloudStore["serverSigner"]>) {
    const alive = new WeakSet<WebSocket>();
    this.sockets.on("connection", socket => { alive.add(socket); socket.on("pong", () => alive.add(socket)); });
    this.heartbeat = setInterval(() => {
      for (const socket of this.sockets.clients) {
        if (!alive.has(socket)) { socket.terminate(); continue; }
        alive.delete(socket); socket.ping();
      }
    }, 10_000); this.heartbeat.unref();
  }
  online(id: string): boolean { return this.devices.has(id); }
  liveNameFields(id: string) {
    // A socket can be online before the Profile has sent its first name.
    const name = this.devices.get(id)?.name;
    return name ? { name, nameSynced: true } : {};
  }
  metrics(): { onlineDevices: number; activeStreams: number; browserSockets: number } { return { onlineDevices: this.devices.size, activeStreams: this.streams.size, browserSockets: this.browserSockets.clients.size }; }
  disconnectAll(): void { for (const id of this.devices.keys()) this.revokeDevice(id); }
  upgrade(request: IncomingMessage, socket: Duplex, head: Buffer, origin: string, release = () => {}): void {
    const done = release; let released = false;
    release = () => { if (!released) { released = true; socket.removeListener('close', release); done(); } };
    socket.once('close', release);
    if (request.headers.origin) { release(); socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"); return; }
    if (this.sockets.clients.size >= 1024) { release(); socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nRetry-After: 3\r\n\r\n"); return; }
    const clientNonce = clientNonceSchema.parse(request.headers[CLOUD_CHALLENGE_HEADER]);
    this.sockets.handleUpgrade(request, socket, head, ws => {
      this.sockets.emit("connection", ws, request);
      const nonce = opaqueToken(); let verifying = false;
      const timer = setTimeout(() => ws.close(1008, "Authentication timeout"), 10_000); timer.unref();
      ws.once("close", () => { clearTimeout(timer); release(); });
      const server = this.sign({ audience: origin + "/device/connect", clientNonce, nonce });
      ws.send(JSON.stringify({ type: "challenge", nonce, protocol: WORKSPACE_PROTOCOL_VERSION, server }));
      const authenticate = async (bytes: Buffer) => {
        if (verifying) { ws.close(1008, "Duplicate authentication"); return; }
        verifying = true;
        try {
          const auth = authSchema.parse(JSON.parse(bytes.toString("utf8")));
          const device = this.store.device(auth.deviceId);
          if (!device || device.revokedAt !== null || !this.store.accounts.active(device.accountId) || this.store.accounts.policy().maintenance) throw new Error("Unknown device.");
          await verifyDeviceProof(auth.proof, JSON.parse(device.publicKey) as JWK, { audience: origin + "/device/connect", subject: device.id, nonce });
          if (ws.readyState !== WebSocket.OPEN || this.store.device(device.id)?.revokedAt !== null || !this.store.accounts.active(device.accountId) || this.store.accounts.policy().maintenance) throw new Error("Device no longer authorized.");
          ws.removeListener("message", listener); clearTimeout(timer);
          this.devices.get(device.id)?.peer.close();
          const peer = new MultiplexPeer(ws, async () => { throw new Error("Devices cannot initiate cloud operations."); }, undefined, name => {
            const current = this.devices.get(device.id);
            if (current?.socket === ws) current.name = name;
          });
          this.devices.set(device.id, { peer, socket: ws, accountId: device.accountId });
          ws.once("close", () => { if (this.devices.get(device.id)?.socket === ws) this.devices.delete(device.id); });
          ws.send(JSON.stringify({ type: "ready", protocol: WORKSPACE_PROTOCOL_VERSION, capabilities: WORKSPACE_CAPABILITIES }));
        } catch { ws.close(1008, "Device authentication rejected"); }
        finally { release(); }
      };
      const listener = (bytes: Buffer) => { void authenticate(bytes); };
      ws.on("message", listener); ws.on("error", () => ws.close());
    });
  }
  authorize(deviceId: string, profileId: string, session: CloudSession): void {
    if (!this.store.accounts.active(session.accountId) || this.store.accounts.policy().maintenance) throw new HttpError(403, "Remote access is unavailable.");
    const device = this.store.device(deviceId);
    if (!device || device.accountId !== session.accountId || device.profileId !== profileId || device.revokedAt !== null) throw new HttpError(404, "Device is not available.");
  }
  private open(deviceId: string, profileId: string, session: CloudSession, sessionToken: string, metadata: Omit<StreamMetadata, "profileId" | "accountId" | "sessionId" | "expiresAt">): MultiplexStream {
    this.authorize(deviceId, profileId, session);
    const peer = this.devices.get(deviceId)?.peer;
    if (!peer) throw new HttpError(503, "Device is offline.");
    const stream = peer.open({ ...metadata, accountId: session.accountId, profileId, sessionId: tokenHash(sessionToken), expiresAt: session.expiresAt } as StreamMetadata);
    this.streams.add(stream);
    stream.signal.addEventListener("abort", () => this.streams.delete(stream), { once: true });
    return stream;
  }
  async signal(deviceId: string, profileId: string, session: CloudSession, token: string, offer: RtcOffer): Promise<unknown> {
    const stream = this.open(deviceId, profileId, session, token, {kind:"http", method:"POST", path:"/connection/offer", headers:{}} as StreamMetadata);
    const timer = setTimeout(() => stream.cancel(), RTC_SETUP_TIMEOUT_MS); timer.unref();
    try {
      await stream.write(Buffer.from(JSON.stringify(offer))); await stream.end();
      if ((await stream.headers).status !== 200) throw new HttpError(502, "Direct connection unavailable.");
      const chunks: Buffer[] = []; let size = 0;
      for await (const chunk of stream.input) {
        size += (chunk as Buffer).length; if (size > 64 * 1024) throw new Error("Signaling response too large.");
        chunks.push(chunk as Buffer);
      }
      return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } finally { clearTimeout(timer); this.streams.delete(stream); stream.cancel(); }
  }
  async forward(request: IncomingMessage, response: ServerResponse, deviceId: string, profileId: string, resource: string, session: CloudSession, sessionToken: string): Promise<void> {
    if (!["GET", "HEAD", "POST"].includes(request.method ?? "")) throw new HttpError(405, "Method not allowed.");
    const { maxBytes, timeoutMs } = workspaceRequestLimits(request.method!, resource);
    if (Number(request.headers["content-length"]) > maxBytes) throw new HttpError(413, "Request too large.");
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(request.headers)) if (forwardedHeaders.has(name) && typeof value === "string") headers[name] = value;
    const stream = this.open(deviceId, profileId, session, sessionToken, { kind: "http", method: request.method as "GET" | "HEAD" | "POST", path: resource, headers } as StreamMetadata);
    const cancel = () => stream.cancel();
    response.once("close", cancel);
    const headersTimeout = setTimeout(cancel, timeoutMs); headersTimeout.unref();
    const upload = (async () => {
      let bytes = 0;
      for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        bytes += (chunk as Uint8Array).byteLength;
        if (bytes > maxBytes) { request.resume(); throw new HttpError(413, "Request too large."); }
        await stream.write(chunk as Uint8Array);
      }
      await stream.end();
    })();
    try {
      const head = await Promise.race([stream.headers, upload.then(() => stream.headers)]);
      clearTimeout(headersTimeout);
      for (const [name, value] of Object.entries(head.headers)) if (responseHeaders.has(name.toLowerCase())) response.setHeader(name, value);
      response.setHeader("Cache-Control", "no-store");
      response.statusCode = head.status;
      response.flushHeaders();
      for await (const bytes of stream.input) {
        if (!response.write(bytes)) await once(response, "drain", { signal: stream.signal });
      }
      await upload;
      response.end();
    } finally {
      clearTimeout(headersTimeout); response.removeListener("close", cancel);
      this.streams.delete(stream); stream.cancel();
    }
  }
  async forwardSocket(request: IncomingMessage, socket: Duplex, head: Buffer, deviceId: string, profileId: string,
    resource: string, session: CloudSession, sessionToken: string): Promise<void> {
    if (this.browserSockets.clients.size >= 1024) throw new HttpError(503, "Too many connections.");
    const stream = this.open(deviceId, profileId, session, sessionToken, { kind: "socket", path: resource, headers: {} });
    const cancel = () => stream.cancel(); socket.once("close", cancel);
    const timer = setTimeout(cancel, 10_000); timer.unref();
    try {
      const response = await stream.headers;
      if (response.status !== 200 || socket.destroyed) throw new HttpError(502, "Terminal connection rejected.");
      clearTimeout(timer); socket.removeListener("close", cancel);
      this.browserSockets.handleUpgrade(request, socket, head, ws => {
        this.browserSockets.emit("connection", ws, request);
        ws.on("error", cancel); ws.on("close", cancel);
        const closed = () => ws.close(1000, "Connection ended");
        stream.signal.addEventListener("abort", closed, { once: true });
        ws.on("message", (bytes, binary) => {
          if (binary || !Buffer.isBuffer(bytes)) { cancel(); return; }
          void stream.write(packMessage(bytes)).catch(cancel);
        });
        void (async () => {
          for await (const message of readMessages(stream)) await new Promise<void>((resolve, reject) => {
            ws.send(message, { binary: false }, error => error ? reject(error) : resolve());
          });
        })().catch(cancel).finally(() => {
          stream.signal.removeEventListener("abort", closed); this.streams.delete(stream); stream.cancel(); ws.close();
        });
      });
    } catch (error) { stream.cancel(); this.streams.delete(stream); throw error; }
    finally { clearTimeout(timer); socket.removeListener("close", cancel); }
  }
  revokeDevice(id: string): void { this.devices.get(id)?.peer.close(); this.devices.delete(id); }
  revokeAccountSessions(accountId: string): void {
    for (const [id, device] of this.devices) if (device.accountId === accountId) this.revokeDevice(id);
  }
  async revokeSession(sessionToken: string, expiresAt: number, accountId: string): Promise<void> {
    return this.revokeSessionByHash(tokenHash(sessionToken), expiresAt, accountId);
  }
  async revokeSessionByHash(id: string, expiresAt: number, accountId: string): Promise<void> {
    for (const stream of this.streams) if (stream.metadata.sessionId === id) stream.cancel();
    await Promise.all([...this.devices.values()].filter(device => device.accountId === accountId).map(async ({peer}) => {
      try { await peer.revokeSession(id, expiresAt); } catch { peer.close(); }
    }));
  }
  close(): void {
    clearInterval(this.heartbeat);
    for (const { peer } of this.devices.values()) peer.close();
    for (const socket of this.sockets.clients) socket.terminate();
    for (const socket of this.browserSockets.clients) socket.terminate();
    this.browserSockets.close();
    this.devices.clear(); this.sockets.close();
  }
}
