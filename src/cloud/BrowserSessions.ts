import type { IncomingMessage, ServerResponse } from "node:http";
import { CloudStore } from "./CloudStore.js";
import { cookieValue, HttpError } from "./HttpSecurity.js";
export type RevokeBrowserSession = (token: string, expiresAt: number, accountId: string) => Promise<void>;

export class BrowserSessions {
  constructor(private readonly store: CloudStore, private readonly secure: boolean) {}
  get sessionCookie(): string { return this.secure ? "__Host-agentbot-session" : "agentbot-dev-session"; }
  get loginCookie(): string { return this.secure ? "__Host-agentbot-login" : "agentbot-dev-login"; }
  token(request: IncomingMessage): string { return cookieValue(request, this.sessionCookie); }
  cookie(name: string, token: string, maxAge: number): string {
    return name + "=" + token + "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" + maxAge + (this.secure ? "; Secure" : "");
  }
  async signIn(request: IncomingMessage, response: ServerResponse, accountId: string, revoke?: RevokeBrowserSession, validate?: () => void): Promise<void> {
    const previous = this.token(request), session = this.store.session(previous);
    this.store.revokeSession(previous);
    if (session) await revoke?.(previous, session.expiresAt, session.accountId);
    validate?.();
    const created = this.store.createSession(accountId);
    response.setHeader("Set-Cookie", [this.cookie(this.sessionCookie, created.token, Math.floor((created.expiresAt - Date.now()) / 1000)), this.cookie(this.loginCookie, "", 0)]);
  }
  logout(request: IncomingMessage, response: ServerResponse): void {
    this.store.revokeSession(this.token(request));
    response.setHeader("Set-Cookie", this.cookie(this.sessionCookie, "", 0));
  }
  refresh(request: IncomingMessage, response: ServerResponse): { expiresAt: number } {
    const token = this.token(request), now = Date.now(), session = this.store.refreshSession(token, now);
    if (!session) throw new HttpError(401, "Please sign in.");
    response.setHeader("Set-Cookie", this.cookie(this.sessionCookie, token, Math.floor((session.expiresAt - now) / 1000)));
    return { expiresAt: session.expiresAt };
  }
}
