import type { IncomingMessage, ServerResponse } from "node:http";
import { isIP } from "node:net";
import { CloudStore, type LoginDetails } from "./CloudStore.js";
import { clientAddress } from "./ClientAddress.js";
import type { IpAllowList } from "../utils/IpAllowList.js";
import { cookieValue, HttpError } from "./HttpSecurity.js";
export type RevokeBrowserSession = (token: string, expiresAt: number, accountId: string) => Promise<void>;

// Labels are display hints only. Neither user agents nor IP addresses identify a session.
function clientLabel(ua: string): string {
  const browser = /Edg(e|A|iOS)?\//i.test(ua) ? "Edge" : /OPR\//i.test(ua) ? "Opera"
    : /Firefox\/|FxiOS\//i.test(ua) ? "Firefox" : /Chrome\/|CriOS\//i.test(ua) ? "Chrome"
    : /Safari\//i.test(ua) ? "Safari" : "其他浏览器";
  const os = /iPhone|iPod/i.test(ua) ? "iPhone" : /iPad/i.test(ua) ? "iPad"
    : /Android/i.test(ua) ? "Android" : /Windows/i.test(ua) ? "Windows"
    : /Macintosh|Mac OS X/i.test(ua) ? "macOS" : /CrOS/i.test(ua) ? "ChromeOS" : /Linux/i.test(ua) ? "Linux" : "";
  return os ? browser + " · " + os : browser;
}

function maskedIp(address: string): string | null {
  if (isIP(address) === 4) return address.split(".").slice(0, 2).join(".") + ".*.*";
  if (isIP(address) !== 6) return null;
  const prefix = new URL("http://[" + address + "]").hostname.slice(1, -1).split(":");
  return (prefix[0] || "0") + ":" + (prefix[1] || "0") + ":*";
}

export class BrowserSessions {
  constructor(private readonly store: CloudStore, private readonly secure: boolean, private readonly proxies: IpAllowList) {}
  get sessionCookie(): string { return this.secure ? "__Host-agentbot-session" : "agentbot-dev-session"; }
  get loginCookie(): string { return this.secure ? "__Host-agentbot-login" : "agentbot-dev-login"; }
  token(request: IncomingMessage): string { return cookieValue(request, this.sessionCookie); }
  cookie(name: string, token: string, maxAge: number): string {
    return name + "=" + token + "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" + maxAge + (this.secure ? "; Secure" : "");
  }
  async signIn(request: IncomingMessage, response: ServerResponse, accountId: string, method: LoginDetails["method"], revoke?: RevokeBrowserSession, validate?: () => void): Promise<void> {
    const previous = this.token(request), session = this.store.session(previous);
    this.store.revokeSession(previous);
    if (session) await revoke?.(previous, session.expiresAt, session.accountId);
    validate?.();
    const created = this.store.createSession(accountId, Date.now(), {
      client: clientLabel(request.headers["user-agent"] ?? ""), maskedIp: maskedIp(clientAddress(request, this.proxies)),
      method, host: request.headers.host!.toLowerCase(),
    });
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
