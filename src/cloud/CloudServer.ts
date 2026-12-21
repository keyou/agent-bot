import http, { type IncomingMessage, type ServerResponse } from "node:http";
import https from "node:https";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import { z } from "zod";
import { CloudStore } from "./CloudStore.js";
import { OidcLogin, type OidcSettings } from "./OidcLogin.js";
import { HttpError, csrfToken, json, readJson, RateLimiter, requireCsrf, requireSecureUrl, requireSameOrigin } from "./HttpSecurity.js";
import { NativeLoginService } from "./NativeLoginService.js";
import { BrowserSessions } from "./BrowserSessions.js";
import { PasswordAccounts, accountsSettingsSchema, type AccountsSettings } from "./PasswordAccounts.js";
import { DeviceRelayHub } from "./DeviceRelayHub.js";
import { WORKSPACE_PROTOCOL_VERSION } from "../protocol/WorkspaceProtocol.js";
import { WORKSPACE_UPLOAD_TIMEOUT_MS } from "../protocol/WorkspaceAttachments.js";
import { iceServers, iceConfigurationSchema, type IceConfiguration } from "./IceConfiguration.js";
import { rtcDescriptionSchema } from "../protocol/WebRtcProtocol.js";
import { CloudManagementServer, type ManagementSettings } from "./CloudManagementServer.js";
import { displayNameSchema } from "./EmailIdentity.js";
import { normalizeAvatar } from "./AvatarImage.js";
import { workspaceManifest } from "../local-files/WorkspaceManifest.js";
import { RecoveryAdmission, recoverySettingsSchema, type RecoverySettings } from './RecoveryAdmission.js';
import { IpAllowList } from '../utils/IpAllowList.js';
import { clientAddress } from './ClientAddress.js';

export interface CloudServerOptions {
  origin: string; host: string; port: number; sqlitePath: string; oidc?: OidcSettings; accounts?: AccountsSettings;
  development?: boolean; tls?: { cert: string; key: string };
  frontendDirectory?: string;
  webrtc?: IceConfiguration;
  management?: ManagementSettings;
  trustedProxies?: string[];
  recovery?: RecoverySettings;
  onRestart?(): void;
  onError?(error: unknown): void;
}

export class CloudServer {
  readonly store: CloudStore;
  readonly relay: DeviceRelayHub;
  private server?: http.Server;
  private login?: OidcLogin;
  private management?: CloudManagementServer;
  private readonly sessions: BrowserSessions;
  private readonly nativeLogin: NativeLoginService;
  private readonly accounts: PasswordAccounts;
  private timer?: NodeJS.Timeout;
  private readonly limits = new RateLimiter();
  private readonly origin: string;
  private readonly ice: IceConfiguration;
  private readonly trustedProxies: IpAllowList;
  private readonly handshakes: RecoveryAdmission;
  private readonly requests: RecoveryAdmission;
  constructor(private readonly options: CloudServerOptions) {
    this.origin = requireSecureUrl(options.origin, options.development).origin;
    this.trustedProxies = new IpAllowList(options.trustedProxies ?? []);
    const recovery = recoverySettingsSchema.parse(options.recovery);
    this.handshakes = new RecoveryAdmission(recovery.handshakesPerSecond, recovery.handshakeBurst, recovery.maxConcurrentHandshakes);
    this.requests = new RecoveryAdmission(recovery.requestsPerSecond, recovery.requestBurst);
    this.ice = iceConfigurationSchema.parse(options.webrtc ?? {});
    if (this.ice.turn && !this.ice.turn.secret) throw new Error("TURN shared secret is required.");
    if (this.ice.policy === "relay" && !this.ice.turn) throw new Error("Relay-only WebRTC requires TURN configuration.");
    if (!options.tls && !["127.0.0.1", "::1", "localhost"].includes(options.host)) throw new Error("Plain HTTP listeners must bind to loopback behind a TLS proxy.");
    this.store = new CloudStore(options.sqlitePath);
    this.relay = new DeviceRelayHub(this.store, this.origin);
    this.sessions = new BrowserSessions(this.store, this.origin.startsWith("https:"));
    this.nativeLogin = new NativeLoginService(this.store, this.origin, id => this.relay.revokeDevice(id));
    this.accounts = new PasswordAccounts(this.store, accountsSettingsSchema.parse(options.accounts ?? { registration: "open" }));
  }
  async start(): Promise<{ port: number; origin: string }> {
    if (this.options.oidc) this.login = await OidcLogin.create(this.store, this.origin, this.options.oidc, this.options.development);
    if (!this.login && !this.accounts.settings.enabled) throw new Error("Configure OIDC or enable password accounts.");
    const handler = (request: IncomingMessage, response: ServerResponse) => {
      response.setHeader("Referrer-Policy", "no-referrer");
      response.setHeader("X-Content-Type-Options", "nosniff");
      response.setHeader("X-Frame-Options", "SAMEORIGIN");
      if (this.origin.startsWith("https:")) response.setHeader("Strict-Transport-Security", "max-age=31536000");
      void this.handle(request, response).catch(error => {
        if (response.destroyed) return;
        if (response.headersSent) { response.destroy(); return; }
        if (!(error instanceof HttpError) && !(error instanceof z.ZodError)) this.options.onError?.(error);
        if (error instanceof HttpError && [429,503].includes(error.status)) response.setHeader('Retry-After', Math.ceil((error.retryAfterMs ?? 1000) / 1000));
        json(response, error instanceof HttpError ? error.status : error instanceof z.ZodError ? 400 : 500,
          { error: error instanceof HttpError ? error.message : "The request could not be completed." });
      });
    };
    this.server = this.options.tls ? https.createServer({ cert: fs.readFileSync(this.options.tls.cert), key: fs.readFileSync(this.options.tls.key), minVersion: "TLSv1.2" }, handler) : http.createServer(handler);
    this.server.requestTimeout = WORKSPACE_UPLOAD_TIMEOUT_MS; this.server.headersTimeout = 15_000; this.server.maxHeadersCount = 64;
    this.server.on("upgrade", (request, socket, head) => {
      try {
        this.requireHost(request);
        if (request.url === "/device/connect") {
          this.limit(request, "connect", 30);
          const release = this.handshakes.acquire();
          try { this.relay.upgrade(request, socket, head, release); }
          catch (error) { release(); throw error; }
          return;
        }
        requireSameOrigin(request, this.origin);
        const url = new URL(request.url ?? "/", this.origin);
        const remote = /^\/api\/devices\/([a-f0-9-]{36})\/profiles\/([^/]+)(\/.*)$/u.exec(url.pathname);
        const token = this.sessions.token(request), session = this.store.session(token);
        if (!remote || !session) { socket.destroy(); return; }
        this.limit(request, "terminal-connect", 60);
        const release = this.handshakes.acquire();
        void this.relay.forwardSocket(request, socket, head, remote[1]!, decodeURIComponent(remote[2]!), remote[3]! + url.search,
          session, token).catch(() => socket.destroy()).finally(release);
      } catch (error) {
        if (error instanceof HttpError && [429,503].includes(error.status)) {
          socket.end('HTTP/1.1 '+error.status+' Service Unavailable\r\nConnection: close\r\nRetry-After: '+Math.ceil((error.retryAfterMs ?? 1000)/1000)+'\r\nContent-Length: 0\r\n\r\n');
        } else socket.destroy();
      }
    });
    await new Promise<void>((resolve, reject) => { this.server!.once("error", reject); this.server!.listen(this.options.port, this.options.host, resolve); });
    if (this.options.management) {
      this.management = new CloudManagementServer(this.options.management, this.store, this.relay, this.origin, this.options.onRestart);
      await this.management.start();
    }
    this.timer = setInterval(() => this.prune(), 60_000); this.timer.unref();
    return { port: (this.server.address() as AddressInfo).port, origin: this.origin };
  }
  async close(): Promise<void> {
    clearInterval(this.timer); this.relay.close();
    await this.management?.close();
    if (this.server) await new Promise<void>(resolve => this.server!.close(() => resolve()));
    this.store.close();
  }
  private requireHost(request: IncomingMessage): void {
    if (request.headers.host !== new URL(this.origin).host) throw new HttpError(403, "Invalid service host.");
  }
  private limit(request: IncomingMessage, action: string, perAddress: number): void {
    this.limits.consume(action + ":global", perAddress * 100);
    this.limits.consume(action + ":" + clientAddress(request, this.trustedProxies), perAddress);
  }
  private prune(): void {
    this.store.prune();
    this.nativeLogin.prune();
  }
  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    // Only an authenticated relay can take over the ordinary request body's deadline.
    const deadline = setTimeout(() => { if (!request.complete) request.destroy(); }, 60_000);
    deadline.unref();
    request.once("close", () => clearTimeout(deadline));
    this.requireHost(request);
    const url = new URL(request.url ?? "/", this.origin), route = url.pathname;
    if (url.origin !== this.origin || !request.url?.startsWith("/") || request.url.startsWith("//")) throw new HttpError(400, "Invalid request target.");
    if (request.method === "GET" && route === "/healthz") { json(response, 200, { status: "ready", protocol: WORKSPACE_PROTOCOL_VERSION }); return; }
    if (this.store.accounts.policy().maintenance && (route.startsWith("/api/") || route.startsWith("/auth/"))) throw new HttpError(503, "服务正在维护，请稍后再试。");
    if (route === "/auth/options" && request.method === "GET") {
      const policy = this.store.accounts.policy();
      json(response, 200, { oidc: !!this.login, password: this.accounts.settings.enabled, registration: this.accounts.settings.enabled && policy.registration === "open", invitations: policy.invitations }); return;
    }
    if (route === "/auth/login" && request.method === "GET") {
      if (!this.login) throw new HttpError(404, "OIDC login is not configured.");
      this.limit(request, "login", 20); await this.login.begin(response, url.searchParams.get("invite") ?? undefined); return;
    }
    if (route === "/auth/callback" && request.method === "GET") {
      if (!this.login) throw new HttpError(404, "OIDC login is not configured.");
      this.limit(request, "callback", 30);
      await this.login.callback(request, response, url, (token, expiresAt, accountId) => this.relay.revokeSession(token, expiresAt, accountId)); return;
    }
    const token = this.sessions.token(request), session = this.store.session(token);
    if (route === "/auth/session" && request.method === "GET") { this.requests.acquire()(); json(response, 200, session ? { authenticated: true, accountId: session.accountId, account: this.store.accountById(session.accountId), csrf: csrfToken(token), expiresAt: session.expiresAt } : { authenticated: false }); return; }
    if (route === "/auth/session/activity") {
      if (request.method !== "POST") throw new HttpError(405, "Method not allowed.");
      if (!session) throw new HttpError(401, "Please sign in.");
      requireCsrf(request, this.origin, token); this.requests.acquire()();
      z.object({}).strict().parse(await readJson(request, 128));
      json(response, 200, this.sessions.refresh(request, response)); return;
    }
    const passwordRoute = /^\/auth\/accounts\/(register|login|recover)$/u.exec(route);
    if (passwordRoute) {
      if (request.method !== "POST") throw new HttpError(405, "Method not allowed.");
      requireSameOrigin(request, this.origin); this.limit(request, "password-account", 20);
      const result = await this.accounts.authenticate(passwordRoute[1]!, await readJson(request, passwordRoute[1] === "register" ? 1500_000 : 4096));
      if (result.recovered) this.relay.revokeAccountSessions(result.accountId);
      await this.sessions.signIn(request, response, result.accountId, (value, expiry, account) => this.relay.revokeSession(value, expiry, account), result.validate);
      json(response, 200, { authenticated: true, recoveryCode: result.recoveryCode }); return;
    }
    const deviceLogin = /^\/auth\/device\/(challenge|start|poll|cancel|exchange|complete|revoke|status)$/u.exec(route);
    if (deviceLogin) {
      if (request.method !== "POST" || request.headers.origin) throw new HttpError(403, "Use the native AgentBot login client.");
      this.limit(request, deviceLogin[1] === "poll" ? "device-login-poll" : "device-login", deviceLogin[1] === "poll" ? 600 : 60);
      const release = this.handshakes.acquire();
      try { json(response, 200, await this.nativeLogin.client(deviceLogin[1]!, await readJson(request))); }
      finally { release(); }
      return;
    }
    if (route.startsWith("/api/pairing")) throw new HttpError(410, "Pairing was replaced by agentbot login. Update the client and start login again.");
    if (route.startsWith("/api/") || route === "/auth/logout") {
      if (!session) throw new HttpError(401, "Please sign in.");
      if (request.method !== "GET" && request.method !== "HEAD") requireCsrf(request, this.origin, token);
      if (route === "/auth/logout" && request.method === "POST") {
        this.sessions.logout(request, response);
        await this.relay.revokeSession(token, session.expiresAt, session.accountId);
        json(response, 200, { status: "signed_out" }); return;
      }
      if (route === "/api/devices" && request.method === "GET") {
        json(response, 200, { devices: this.store.devices(session.accountId).map(device => ({ ...device, online: this.relay.online(device.id) })) }); return;
      }
      if (route === "/api/account/link-oidc" && request.method === "POST") {
        if (!this.login) throw new HttpError(404, "未配置外部身份服务。");
        this.limit(request, "link-identity", 10);
        z.object({}).strict().parse(await readJson(request, 1024));
        if (!this.store.session(token)) throw new HttpError(401, "Session expired.");
        await this.login.begin(response, undefined, { accountId: session.accountId, token }); return;
      }
      if (route === "/api/account/primary-email" && request.method === "POST") {
        const { email } = z.object({ email: z.string().max(254) }).strict().parse(await readJson(request));
        if (!this.store.session(token)) throw new HttpError(401, "Session expired.");
        this.store.accounts.setPrimaryEmail(session.accountId, email);
        json(response, 200, { account: this.store.accountById(session.accountId) }); return;
      }
      if (route === "/api/invitations" && request.method === "POST") {
        this.limits.consume("invitation:" + session.accountId, 10, 60 * 60_000);
        const invitation = this.store.accounts.invitation(session.accountId);
        json(response, 200, { ...invitation, url: this.origin + "/?invite=" + invitation.code }); return;
      }
      if (route === "/api/invitations/registrations" && request.method === "GET") {
        const offset = z.coerce.number().int().min(0).max(1_000_000).parse(url.searchParams.get("offset") ?? 0);
        json(response, 200, this.store.accounts.invitedUsers(session.accountId, offset)); return;
      }
      if (route === "/api/profile" && request.method === "POST") {
        this.limits.consume("profile:" + session.accountId, 10);
        const data = z.object({ name: displayNameSchema, avatar: z.string().max(1400_000).nullable().optional() }).strict().parse(await readJson(request, 1500_000));
        const avatar = typeof data.avatar === "string" ? await normalizeAvatar(data.avatar) : data.avatar;
        if (!this.store.session(token)) throw new HttpError(401, "Session expired.");
        this.store.accounts.updateProfile(session.accountId, data.name, avatar);
        json(response, 200, { account: this.store.accountById(session.accountId) }); return;
      }
      if (route === "/api/profile/avatar" && request.method === "GET") {
        const avatar = this.store.accounts.avatar(session.accountId);
        if (!avatar) throw new HttpError(404, "No avatar.");
        response.writeHead(200, { "Content-Type": "image/webp", "Cache-Control": "private, no-store", "Content-Security-Policy": "default-src 'none'" }); response.end(avatar); return;
      }
      if (route === "/api/device-login" && request.method === "GET") {
        this.limit(request, "device-login-review", 20);
        json(response, 200, this.nativeLogin.review(url.searchParams.get("request") ?? "")); return;
      }
      if (route === "/api/device-login/authorize" && request.method === "POST") {
        this.limit(request, "device-login-approval", 10);
        json(response, 200, this.nativeLogin.authorize(await readJson(request), session.accountId, token)); return;
      }
      const revoke = /^\/api\/devices\/([a-f0-9-]{36})\/revoke$/u.exec(route);
      if (revoke && request.method === "POST") {
        if (!this.store.revokeDevice(revoke[1]!, session.accountId)) throw new HttpError(404, "Device is unavailable.");
        this.relay.revokeDevice(revoke[1]!); json(response, 200, { status: "revoked" }); return;
      }
      const remote = /^\/api\/devices\/([a-f0-9-]{36})\/profiles\/([^/]+)(\/.*)$/u.exec(route);
      if (remote) {
        this.requests.acquire()();
        if (request.headers["sec-fetch-site"] === "cross-site") throw new HttpError(403, "Untrusted request origin.");
        if (remote[3] === "/connection") {
          this.relay.authorize(remote[1]!, decodeURIComponent(remote[2]!), session);
          if (!this.ice.enabled) throw new HttpError(404, "Direct transport is disabled.");
          if (request.method === "GET") {
            json(response,200,{iceServers:iceServers(this.ice, session.expiresAt),policy:this.ice.policy}); return;
          }
          if (request.method !== "POST") throw new HttpError(405, "Method not allowed.");
          this.limits.consume("rtc:" + session.accountId, 12);
          const description = rtcDescriptionSchema.parse(await readJson(request, 64 * 1024));
          if (description.type !== "offer") throw new HttpError(400, "Expected offer.");
          const release = this.handshakes.acquire();
          let answer;
          try { answer = await this.relay.signal(remote[1]!, decodeURIComponent(remote[2]!), session, token,
            {description,iceServers:iceServers(this.ice, session.expiresAt),policy:this.ice.policy}); }
          finally { release(); }
          if (!this.store.session(token)) throw new HttpError(401, "Session expired.");
          json(response,200,answer); return;
        }
        clearTimeout(deadline);
        await this.relay.forward(request, response, remote[1]!, decodeURIComponent(remote[2]!), remote[3]! + url.search, session, token); return;
      }
      throw new HttpError(404, "Unknown operation.");
    }
    if (request.method !== "GET" && request.method !== "HEAD") throw new HttpError(405, "Method not allowed.");
    if (route === "/manifest.webmanifest") {
      const manifest = Buffer.from(JSON.stringify(workspaceManifest("/", "/")));
      response.writeHead(200, { "Content-Type": "application/manifest+json; charset=utf-8", "Cache-Control": "no-cache", "Content-Length": manifest.length });
      response.end(request.method === "HEAD" ? undefined : manifest); return;
    }
    const packaged = new URL("../web/", import.meta.url);
    const directory = this.options.frontendDirectory ?? fileURLToPath(fs.existsSync(new URL("cloud.html", packaged)) ? packaged : new URL("../../dist/web/", import.meta.url));
    const name = route === "/" ? "cloud.html" : route === "/workspace" ? "workspace.html" : /^\/assets\/[\w.-]+$/u.test(route) ? route.slice(1) : undefined;
    if (!name || name.endsWith(".map")) throw new HttpError(404, "Not found.");
    let bytes: Buffer;
    try { bytes = fs.readFileSync(path.join(directory, name)); } catch { throw new HttpError(404, "Not found."); }
    const mime: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".woff2": "font/woff2" };
    response.writeHead(200, { "Content-Type": mime[path.extname(name)] ?? "application/octet-stream", "Cache-Control": "no-cache",
      "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; worker-src 'self' blob:; frame-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'" });
    response.end(request.method === "HEAD" ? undefined : bytes);
  }
}
