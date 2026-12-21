import { packMessage, readMessages } from '../protocol/SocketStream.js';
import http from "node:http";
import { once } from "node:events";
import { WebSocket } from "ws";
import type { MultiplexStream } from "../protocol/MultiplexPeer.js";
import { workspaceRequestLimits } from "../protocol/WorkspaceAttachments.js";
import { REMOTE_REQUEST_HEADER, RemoteRequestRegistry, type RemoteWorkspacePrincipal } from "./RemoteRequestRegistry.js";

const inboundHeaders = new Set(["content-type", "content-length", "x-workspace-csrf", "x-workspace-protocol", "range", "if-none-match", "accept", "last-event-id"]);
export class LocalWorkspaceBridge {
  private readonly sessions = new Map<string, { principal: RemoteWorkspacePrincipal; abort: AbortController; timer: NodeJS.Timeout }>();
  private readonly revoked = new Map<string, number>();
  constructor(private readonly target: URL, private readonly basePath: string, private readonly registry: RemoteRequestRegistry,
    private readonly scope: { origin: string; accountId: string; profileId: string; prefix?: string }) {
    if (target.protocol !== "http:" || !["127.0.0.1", "[::1]", "localhost"].includes(target.hostname)) throw new Error("The Workspace bridge must target its own loopback listener.");
  }
  async dispatch(stream: MultiplexStream): Promise<void> {
    const metadata = stream.metadata;
    if (this.revoked.has(metadata.sessionId)) throw new Error("Remote session was revoked.");
    if (metadata.accountId !== this.scope.accountId || metadata.profileId !== this.scope.profileId || metadata.expiresAt <= Date.now()) throw new Error("Remote scope is not authorized.");
    if (!metadata.path.startsWith("/") || metadata.path.startsWith("//") || metadata.path.includes("\\") || metadata.path.includes("#")) throw new Error("Invalid Workspace resource.");
    const resource = new URL(this.basePath + metadata.path, this.target);
    if (resource.origin !== this.target.origin || !resource.pathname.startsWith(this.basePath + "/")) throw new Error("Invalid Workspace origin.");
    const route = resource.pathname.slice(this.basePath.length);
    if (!/^\/(?:workspace|terminal|preview|turn-preview|view|raw|assets)(?:\/|$)/u.test(route)) throw new Error("Resource is outside the Workspace API.");
    let session = this.sessions.get(metadata.sessionId);
    if (session) session.principal.expiresAt = Math.max(session.principal.expiresAt, metadata.expiresAt);
    if (!session) {
      if (this.sessions.size >= 128) throw new Error("Too many remote sessions.");
      const abort = new AbortController();
      const principal = { ...this.scope, sessionId: metadata.sessionId, expiresAt: metadata.expiresAt, signal: abort.signal };
      const timer = setTimeout(() => this.expireSession(metadata.sessionId), Math.min(0x7fffffff, metadata.expiresAt - Date.now())); timer.unref();
      session = { principal, abort, timer }; this.sessions.set(metadata.sessionId, session);
    }
    const token = this.registry.issue({ ...session.principal, expiresAt: metadata.expiresAt });
    const headers: Record<string, string> = { [REMOTE_REQUEST_HEADER]: token, origin: this.scope.origin, "sec-fetch-site": "same-origin" };
    for (const [name, value] of Object.entries(metadata.headers)) if (inboundHeaders.has(name.toLowerCase())) headers[name.toLowerCase()] = value;
    try {
      if (metadata.kind === "socket") { await this.socket(stream, resource, headers); return; }
      const { maxBytes } = workspaceRequestLimits(metadata.method, metadata.path);
      const request = http.request(resource, { method: metadata.method, headers, signal: stream.signal });
      request.on("error", () => stream.cancel());
      const responsePromise = once(request, "response", { signal: stream.signal });
      const upload = (async () => {
        let total = 0;
        for await (const chunk of stream.input) {
          total += (chunk as Buffer).length;
          if (total > maxBytes) throw new Error("Request body is too large.");
          if (!request.write(chunk)) await once(request, "drain", { signal: stream.signal });
        }
        request.end();
      })();
      void upload.catch(() => { request.destroy(); stream.cancel(); });
      const [response] = await responsePromise as [http.IncomingMessage];
      const responseHeaders: Record<string, string | string[]> = {};
      for (const [name, value] of Object.entries(response.headers)) if (value !== undefined && name !== "set-cookie") responseHeaders[name] = value;
      await stream.sendHeaders({ status: response.statusCode ?? 502, headers: responseHeaders });
      for await (const chunk of response) await stream.write(Buffer.from(chunk as Uint8Array));
      await upload; await stream.end();
    } finally { this.registry.revoke(token); }
  }
  private async socket(stream: MultiplexStream, resource: URL, headers: Record<string, string>): Promise<void> {
    if (!resource.pathname.endsWith("/terminal/socket")) throw new Error("Unknown socket resource.");
    resource.protocol = "ws:";
    const ws = new WebSocket(resource, { headers, maxPayload: 64 * 1024, perMessageDeflate: false, handshakeTimeout: 10_000 });
    const cancel = () => ws.close(); stream.signal.addEventListener("abort", cancel, { once: true });
    ws.on("error", () => stream.cancel());
    ws.on("close", () => stream.cancel());
    try {
      await once(ws, "open", { signal: stream.signal });
      await stream.sendHeaders({ status: 200, headers: {} });
      ws.on("message", (bytes, binary) => {
        if (binary || !Buffer.isBuffer(bytes)) { stream.cancel(); return; }
        void stream.write(packMessage(bytes)).catch(() => stream.cancel());
      });
      for await (const message of readMessages(stream)) await new Promise<void>((resolve, reject) => ws.send(message, { binary: false }, error => error ? reject(error) : resolve()));
    } finally { stream.signal.removeEventListener("abort", cancel); ws.close(); }
  }
  private expireSession(id: string): void {
    const session = this.sessions.get(id);
    if (!session) return;
    const remaining = session.principal.expiresAt - Date.now();
    if (remaining <= 0) { session.abort.abort(); this.sessions.delete(id); return; }
    session.timer = setTimeout(() => this.expireSession(id), Math.min(0x7fffffff, remaining)); session.timer.unref();
  }
  revokeSession(id: string, expiresAt: number): void {
    for (const [key, expires] of this.revoked) if (expires <= Date.now()) this.revoked.delete(key);
    if (this.revoked.size >= 4096 && !this.revoked.has(id)) throw new Error("Too many revoked remote sessions.");
    this.revoked.set(id, expiresAt);
    const session = this.sessions.get(id);
    if (session) { clearTimeout(session.timer); session.abort.abort(); this.sessions.delete(id); }
  }
  close(): void {
    for (const session of this.sessions.values()) { clearTimeout(session.timer); session.abort.abort(); }
    this.sessions.clear(); this.revoked.clear();
  }
}
