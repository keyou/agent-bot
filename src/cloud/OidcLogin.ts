import * as oidc from "openid-client";
import type { IncomingMessage, ServerResponse } from "node:http";
import { CloudStore, opaqueToken } from "./CloudStore.js";
import { cookieValue, HttpError, json, requireSecureUrl } from "./HttpSecurity.js";
import { BrowserSessions } from "./BrowserSessions.js";
import { EmailProviderPolicy } from "./EmailIdentity.js";
import { tokenHash } from "./CloudTokens.js";

export interface OidcSettings { issuer: string; clientId: string; clientSecret?: string }
export class OidcLogin {
  private readonly sessions: BrowserSessions;
  private constructor(private readonly store: CloudStore, readonly origin: string,
    private readonly configuration: oidc.Configuration, secure: boolean) { this.sessions = new BrowserSessions(store, secure); }
  static async create(store: CloudStore, origin: string, settings: OidcSettings, development = false): Promise<OidcLogin> {
    const publicUrl = requireSecureUrl(origin, development);
    if (publicUrl.pathname !== "/") throw new Error("Cloud origin must not include a path.");
    const issuer = requireSecureUrl(settings.issuer, development);
    const configuration = await oidc.discovery(issuer, settings.clientId, settings.clientSecret, undefined,
      development && issuer.protocol === "http:" ? { execute: [oidc.allowInsecureRequests] } : undefined);
    return new OidcLogin(store, publicUrl.origin, configuration, publicUrl.protocol === "https:");
  }
  get sessionCookie(): string { return this.sessions.sessionCookie; }
  private get loginCookie(): string { return this.sessions.loginCookie; }
  sessionToken(request: IncomingMessage): string { return cookieValue(request, this.sessionCookie); }
  private cookie(name: string, token: string, maxAge: number): string {
    return this.sessions.cookie(name, token, maxAge);
  }
  async begin(response: ServerResponse, invitation?: string, link?: { accountId: string; token: string }): Promise<void> {
    if (invitation && !/^[A-Za-z0-9_-]{43}$/u.test(invitation)) throw new HttpError(400, "Invalid invitation.");
    const state = oidc.randomState(), nonce = oidc.randomNonce(), verifier = oidc.randomPKCECodeVerifier(), binding = opaqueToken();
    const challenge = await oidc.calculatePKCECodeChallenge(verifier);
    this.store.beginLogin({ state, nonce, verifier, binding, expiresAt: Date.now() + 5 * 60_000, invitationHash: invitation ? tokenHash(invitation) : undefined, linkAccountId: link?.accountId, linkSessionHash: link ? tokenHash(link.token) : undefined });
    const target = oidc.buildAuthorizationUrl(this.configuration, { redirect_uri: this.origin + "/auth/callback",
      scope: "openid profile email", state, nonce, code_challenge: challenge, code_challenge_method: "S256", ...(link ? { prompt: "select_account" } : {}) });
    if (link) { response.setHeader("Set-Cookie", this.cookie(this.loginCookie, binding, 300)); json(response, 200, { url: target.href }); return; }
    response.writeHead(302, { Location: target.href, "Set-Cookie": this.cookie(this.loginCookie, binding, 300), "Cache-Control": "no-store" });
    response.end();
  }
  async callback(request: IncomingMessage, response: ServerResponse, url: URL,
    onRevoke?: (token: string, expiresAt: number, accountId: string) => Promise<void>): Promise<void> {
    const state = url.searchParams.get("state");
    if (!state || state.length > 256) throw new HttpError(400, "Invalid login state.");
    const transaction = this.store.consumeLogin(state, cookieValue(request, this.loginCookie));
    if (!transaction) throw new HttpError(400, "Login expired or was already used.");
    const tokens = await oidc.authorizationCodeGrant(this.configuration, url, { expectedState: state,
      expectedNonce: transaction.nonce, pkceCodeVerifier: transaction.verifier, idTokenExpected: true });
    const claims = tokens.claims();
    if (!claims?.sub) throw new HttpError(401, "The identity provider did not supply a subject.");
    if (transaction.linkAccountId) {
      const token = this.sessionToken(request), session = this.store.session(token);
      if (!session || session.accountId !== transaction.linkAccountId || tokenHash(token) !== transaction.linkSessionHash) throw new HttpError(401, "关联账号时登录状态已改变，请重新操作。");
      let email: string | undefined;
      if (typeof claims.email === "string") {
        if (claims.email_verified !== true) throw new HttpError(403, "身份服务必须提供已验证的邮箱。");
        email = await new EmailProviderPolicy().validate(claims.email);
      }
      if (this.store.session(token)?.accountId !== transaction.linkAccountId) throw new HttpError(401, "登录已过期，请重新登录。");
      this.store.accounts.linkIdentity(transaction.linkAccountId, { provider: "oidc", issuer: claims.iss, subject: claims.sub, email, emailVerified: claims.email_verified === true });
      response.writeHead(303, { Location: "/", "Cache-Control": "no-store", "Set-Cookie": this.cookie(this.loginCookie, "", 0) });
      response.end(); return;
    }
    let account = this.store.accounts.byIdentity("oidc", claims.iss, claims.sub);
    if (!account) {
      let email: string | undefined;
      if (typeof claims.email === "string") {
        if (claims.email_verified !== true) throw new HttpError(403, "身份服务必须提供已验证的邮箱。");
        email = await new EmailProviderPolicy().validate(claims.email);
      }
      account = this.store.accounts.provision({ provider: "oidc", issuer: claims.iss, subject: claims.sub, email, emailVerified: claims.email_verified === true, name: typeof claims.name === "string" ? claims.name : undefined }, transaction.invitationHash ?? undefined);
    }
    if (!this.store.accounts.active(account.id)) throw new HttpError(403, "账号已被停用。");
    await this.sessions.signIn(request, response, account.id, onRevoke);
    response.writeHead(303, { Location: "/", "Cache-Control": "no-store" });
    response.end();
  }
  logout(request: IncomingMessage, response: ServerResponse): void {
    this.sessions.logout(request, response);
  }
}
