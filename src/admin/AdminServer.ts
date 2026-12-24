import http, { type IncomingMessage, type ServerResponse } from "node:http";
import https from "node:https";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { importPKCS8 } from "jose";
import { z } from "zod";
import { AdminStore } from "./AdminStore.js";
import { validateAdminConfiguration, type AdminConfiguration } from "./AdminConfiguration.js";
import { CloudManagementClient } from "./CloudManagementClient.js";
import { HttpError, cookieValue, csrfToken, json, readJson, RateLimiter, requireSameOrigin, requireCsrf } from "../cloud/HttpSecurity.js";
import { emailSchema } from "../cloud/EmailIdentity.js";
import { tokenHash } from "../cloud/CloudTokens.js";
const loginSchema = z.object({ email: emailSchema, password: z.string().min(15).max(128), code: z.string().regex(/^(?:[0-9]{6}|[A-Za-z0-9_-]{43})$/u) }).strict();
export class AdminServer {
  readonly store: AdminStore;
  private server?: http.Server;
  private cloud?: CloudManagementClient;
  private timer?: NodeJS.Timeout;
  private readonly limits = new RateLimiter();
  private readonly origin: string;
  private readonly cookieName: string;
  constructor(private readonly config: AdminConfiguration) {
    validateAdminConfiguration(config); this.origin = new URL(config.origin).origin;
    this.cookieName = this.origin.startsWith("https:") ? "__Host-agentbot-admin-session" : "agentbot-admin-dev-session";
    this.store = new AdminStore(config.sqlitePath, Buffer.from(fs.readFileSync(config.encryptionKey, "utf8").trim(), "base64url"));
  }
  async start(): Promise<void> {
    this.cloud = new CloudManagementClient(this.config.managementUrl, await importPKCS8(fs.readFileSync(this.config.signingKey, "utf8"), "ES256"));
    const handler = (request: IncomingMessage, response: ServerResponse) => {
      response.setHeader("X-Content-Type-Options", "nosniff"); response.setHeader("Referrer-Policy", "no-referrer"); response.setHeader("X-Frame-Options", "DENY");
      if (this.origin.startsWith("https:")) response.setHeader("Strict-Transport-Security", "max-age=31536000");
      void this.handle(request, response).catch(error => {
        if (response.headersSent) { response.destroy(); return; }
        json(response, error instanceof HttpError ? error.status : error instanceof z.ZodError ? 400 : 500, { error: error instanceof HttpError ? error.message : error instanceof z.ZodError ? "请求参数不正确。" : "管理请求未能完成。" });
      });
    };
    this.server = this.config.tls ? https.createServer({ cert: fs.readFileSync(this.config.tls.cert), key: fs.readFileSync(this.config.tls.key), minVersion: "TLSv1.2" }, handler) : http.createServer(handler);
    this.server.requestTimeout = 20_000; this.server.headersTimeout = 10_000; this.server.maxHeadersCount = 32;
    await new Promise<void>((resolve, reject) => { this.server!.once("error", reject); this.server!.listen(this.config.port, this.config.host, resolve); });
    this.timer = setInterval(() => this.store.prune(), 60_000); this.timer.unref();
  }
  async close(): Promise<void> { clearInterval(this.timer); if (this.server) await new Promise<void>(resolve => this.server!.close(() => resolve())); this.store.close(); }
  private cookie(token: string, age: number): string { return this.cookieName + "=" + token + "; Path=/; HttpOnly; SameSite=Strict; Max-Age=" + age + (this.origin.startsWith("https:") ? "; Secure" : ""); }
  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.headers.host !== new URL(this.origin).host || !request.url?.startsWith("/") || request.url.startsWith("//")) throw new HttpError(403, "Invalid admin host.");
    const url = new URL(request.url, this.origin), route = url.pathname, method = request.method;
    if (url.origin !== this.origin) throw new HttpError(400, "Invalid request target.");
    if (route === "/healthz" && method === "GET") { json(response, 200, { status: "ready", service: "admin" }); return; }
    const token = cookieValue(request, this.cookieName), session = this.store.session(token);
    if (route === "/api/session" && method === "GET") { json(response, 200, session ? { authenticated: true, email: session.email, csrf: csrfToken(token), expiresAt: session.expiresAt } : { authenticated: false }); return; }
    if (route === "/api/login" && method === "POST") {
      requireSameOrigin(request, this.origin); this.limits.consume("login:global", 30); this.limits.consume("login:" + request.socket.remoteAddress, 10, 15 * 60_000);
      const data = loginSchema.parse(await readJson(request, 2048)); this.limits.consume("login:account:" + tokenHash(data.email), 10, 15 * 60_000);
      const id = await this.store.authenticate(data.email, data.password, data.code);
      this.store.revokeSession(token); const created = this.store.createSession(id);
      response.setHeader("Set-Cookie", this.cookie(created.token, 3600)); json(response, 200, { authenticated: true }); return;
    }
    if (route.startsWith("/api/")) {
      if (!session) throw new HttpError(401, "请登录管理员账号。");
      if (method !== "GET") requireCsrf(request, this.origin, token);
      if (route === "/api/logout" && method === "POST") { this.store.revokeSession(token); this.store.audit("logout", session.adminId); response.setHeader("Set-Cookie", this.cookie("", 0)); json(response, 200, { signedOut: true }); return; }
      const target = route.slice("/api/manage".length) + url.search;
      const wishImage = /^\/api\/manage\/wishes\/[a-f0-9-]{36}\/[0-2]$/u.test(route);
      const read = wishImage || /^\/api\/manage\/(status|users|devices|invitations|audit|wishes)$/u.test(route);
      const write = /^\/api\/manage\/(policy|restart|wishes\/[a-f0-9-]{36}|invitations|users\/[a-f0-9-]{36}\/(status|sessions|email)|devices\/[a-f0-9-]{36}\/revoke|invitations\/[a-f0-9-]{36}\/(revoke|link))$/u.test(route);
      if (!(method === "GET" && read) && !(method === "POST" && write)) throw new HttpError(404, "Unknown admin operation.");
      if (method === "POST" && Date.now() - session.authenticatedAt > 15 * 60_000) throw new HttpError(428, "敏感操作需要重新登录并验证动态码。");
      this.limits.consume("requests:" + session.adminId, 120);
      const result = await this.cloud!.request(session.adminId, method!, target, method === "POST" ? await readJson(request, 8192) : undefined);
      if (wishImage && result.status === 200) {
        const data = z.object({ jpeg: z.string() }).parse(result.value);
        response.writeHead(200, { "Content-Type": "image/jpeg", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
          "Cross-Origin-Resource-Policy": "same-origin" });
        response.end(Buffer.from(data.jpeg, "base64")); return;
      }
      json(response, result.status, result.value); return;
    }
    if (method !== "GET" && method !== "HEAD") throw new HttpError(405, "Method not allowed.");
    const name = route === "/" ? "admin.html" : /^\/assets\/(?:admin\.(?:js|css)|agent-bot\.(?:ico|png)|kaka\.svg|app-icon-32\.png)$/u.test(route) ? route.slice(1) : undefined;
    if (!name) throw new HttpError(404, "Not found.");
    const packaged = new URL("../web/", import.meta.url), directory = fileURLToPath(fs.existsSync(new URL("admin.html", packaged)) ? packaged : new URL("../../dist/web/", import.meta.url));
    let bytes; try { bytes = fs.readFileSync(path.join(directory, name)); } catch { throw new HttpError(404, "Not found."); }
    const mime: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".ico": "image/x-icon", ".png": "image/png", ".svg": "image/svg+xml" };
    response.writeHead(200, { "Content-Type": mime[path.extname(name)]!, "Cache-Control": "no-store", "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'" }); response.end(method === "HEAD" ? undefined : bytes);
  }
}
