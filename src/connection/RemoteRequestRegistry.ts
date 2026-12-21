import type { IncomingMessage } from "node:http";
import { randomBytes } from "node:crypto";
import { ipAddress } from "../local-files/WorkspaceOrigin.js";

export const REMOTE_REQUEST_HEADER = "x-agentbot-relay-authorization";
export interface RemoteWorkspacePrincipal {
  accountId: string; profileId: string; sessionId: string; origin: string; expiresAt: number; signal: AbortSignal;
  prefix?: string;
}
const authenticated = new WeakMap<IncomingMessage, RemoteWorkspacePrincipal>();
export function remoteWorkspacePrincipal(request: IncomingMessage): RemoteWorkspacePrincipal | undefined {
  const principal = authenticated.get(request);
  return principal && principal.expiresAt > Date.now() && !principal.signal.aborted ? principal : undefined;
}

/** In-process bridge authority. Tokens are single-use and are never sent to the relay or browser. */
export class RemoteRequestRegistry {
  private readonly pending = new Map<string, { principal: RemoteWorkspacePrincipal; expires: number }>();
  issue(principal: RemoteWorkspacePrincipal): string {
    const now = Date.now();
    for (const [id, entry] of this.pending) if (entry.expires <= now) this.pending.delete(id);
    if (this.pending.size >= 128 || principal.expiresAt <= now || principal.signal.aborted) throw new Error("Remote request is unavailable.");
    const token = randomBytes(32).toString("base64url");
    this.pending.set(token, { principal, expires: now + 5000 });
    return token;
  }
  revoke(token: string): void { this.pending.delete(token); }
  accept(request: IncomingMessage): boolean {
    const value = request.headers[REMOTE_REQUEST_HEADER];
    if (value === undefined) return true;
    if (typeof value !== "string") return false;
    const peer = ipAddress(request.socket.remoteAddress);
    const entry = this.pending.get(value); this.pending.delete(value);
    if (!peer || (peer !== "::1" && !peer.startsWith("127.")) || !entry || entry.expires <= Date.now()
      || entry.principal.expiresAt <= Date.now() || entry.principal.signal.aborted) return false;
    authenticated.set(request, entry.principal);
    return true;
  }
}
