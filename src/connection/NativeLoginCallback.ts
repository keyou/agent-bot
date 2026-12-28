import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { randomBytes } from "node:crypto";
import { cookieValue, secureEqual, requireSameOrigin, HttpError } from "../protocol/HttpSecurity.js";
import { isBrowserPortAllowed } from "../utils/browserPort.js";
import type { DeviceLoginResult } from "./DeviceEnrollment.js";

export interface LoginIdentity { id: string; name: string; userNumber?: string }
export interface LoginConfirmation { account: LoginIdentity; complete(): Promise<DeviceLoginResult> }
const escape = (value: string): string => value.replace(/[&<>"']/gu, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

export class NativeLoginCallback {
  private readonly server = http.createServer((request, response) => {
    void this.handle(request, response).catch(error => {
      if (!response.headersSent) this.page(response, error instanceof HttpError ? error.status : 500, "无法完成登录", error instanceof HttpError ? error.message : "请返回命令行重新发起登录。");
      else response.destroy();
      if (!(error instanceof HttpError)) this.reject(error);
    });
  });
  private redirect = "";
  private busy = false;
  private confirmation?: LoginConfirmation;
  private readonly secret = randomBytes(32).toString("base64url");
  private readonly csrf = randomBytes(32).toString("base64url");
  private resolve!: (result: DeviceLoginResult) => void;
  private reject!: (error: unknown) => void;
  readonly result = new Promise<DeviceLoginResult>((resolve, reject) => { this.resolve = resolve; this.reject = reject; });
  constructor(private readonly options: { origin: string; state: string; name: string; exchange(code: string): Promise<LoginConfirmation> }) {
    void this.result.catch(() => undefined);
    this.server.requestTimeout = 15_000; this.server.headersTimeout = 10_000; this.server.maxHeadersCount = 32;
  }
  async start(): Promise<string> {
    for (;;) {
      await new Promise<void>((resolve, reject) => {
        this.server.once("error", reject); this.server.listen(0, "127.0.0.1", () => { this.server.removeListener("error", reject); resolve(); });
      });
      const port = (this.server.address() as AddressInfo).port;
      if (isBrowserPortAllowed(port)) { this.redirect = "http://127.0.0.1:" + port + "/callback"; return this.redirect; }
      await this.close();
    }
  }
  cancel(reason: unknown): void { this.reject(reason); }
  async close(): Promise<void> {
    if (this.server.listening) await new Promise<void>(resolve => {
      const timer = setTimeout(() => this.server.closeAllConnections(), 1000); timer.unref();
      this.server.close(() => { clearTimeout(timer); resolve(); });
    });
  }
  private get cookieName(): string { return "agentbot-native-" + new URL(this.redirect).port; }
  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const local = new URL(this.redirect);
    if (request.headers.host !== local.host || request.headers["x-forwarded-for"] || request.headers.forwarded
      || !["127.0.0.1", "::ffff:127.0.0.1"].includes(request.socket.remoteAddress ?? "")) throw new HttpError(403, "Invalid callback host.");
    if (!request.url?.startsWith("/") || request.url.startsWith("//")) throw new HttpError(400, "Invalid target.");
    const url = new URL(request.url, local);
    if (request.method === "GET" && url.pathname === "/callback") {
      for (const key of ["state", "iss"]) if (url.searchParams.getAll(key).length !== 1) throw new HttpError(400, "Invalid callback.");
      if (!secureEqual(url.searchParams.get("state")!, this.options.state) || url.searchParams.get("iss") !== this.options.origin) throw new HttpError(400, "Login state mismatch.");
      if (this.busy || this.confirmation) throw new HttpError(409, "Callback already received.");
      if (url.searchParams.get("error") === "access_denied") {
        this.page(response, 200, "已取消登录", "设备没有关联到账号。可以关闭此页面。");
        this.reject(new Error("Device login was declined.")); return;
      }
      const code = url.searchParams.get("code");
      if (url.searchParams.getAll("code").length !== 1 || !code || !/^[A-Za-z0-9_-]{43}$/u.test(code)) throw new HttpError(400, "Invalid authorization code.");
      this.busy = true;
      this.confirmation = await this.options.exchange(code); this.busy = false;
      // Lax permits cloud-to-loopback navigation; the confirmation POST still requires Origin and CSRF.
      response.writeHead(303, { Location: "/confirm", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
        "Set-Cookie": this.cookieName + "=" + this.secret + "; Path=/; HttpOnly; SameSite=Lax; Max-Age=600" });
      response.end(); return;
    }
    if (!this.confirmation || !secureEqual(cookieValue(request, this.cookieName), this.secret)) throw new HttpError(403, "Callback session required.");
    if (request.method === "GET" && url.pathname === "/confirm") {
      const account = this.confirmation.account;
      this.page(response, 200, "确认本机登录账号", "请确认这是你要关联的账号。确认后，该账号可以远程访问本机的工作空间。",
        `<dl><dt>账号</dt><dd>${escape(account.name)}</dd><dt>账号标识</dt><dd>${escape(account.userNumber ?? account.id)}</dd><dt>服务器</dt><dd>${escape(this.options.origin)}</dd><dt>设备</dt><dd>${escape(this.options.name)}</dd></dl>
        <form method="post" action="/confirm"><input type="hidden" name="csrf" value="${this.csrf}"><button name="decision" value="allow">确认并完成登录</button> <button class="secondary" name="decision" value="deny">取消</button></form>`); return;
    }
    if (request.method !== "POST" || url.pathname !== "/confirm") throw new HttpError(404, "Not found.");
    requireSameOrigin(request, local.origin);
    if (this.busy) throw new HttpError(409, "Login is completing.");
    if (request.headers["content-type"]?.split(";")[0] !== "application/x-www-form-urlencoded") throw new HttpError(415, "Expected form.");
    let body = ""; for await (const chunk of request) { body += String(chunk); if (body.length > 2048) throw new HttpError(413, "Form too large."); }
    const form = new URLSearchParams(body);
    if (form.getAll("csrf").length !== 1 || !secureEqual(form.get("csrf") ?? "", this.csrf)) throw new HttpError(403, "Invalid form.");
    if (form.get("decision") === "deny") {
      this.page(response, 200, "已取消登录", "设备没有关联到账号。"); this.reject(new Error("Device login was cancelled locally.")); return;
    }
    if (form.get("decision") !== "allow") throw new HttpError(400, "Invalid decision.");
    this.busy = true; const result = await this.confirmation.complete();
    response.once("finish", () => this.resolve(result));
    this.page(response, 200, "本机登录成功", "设备已关联到你的账号。Agent Bot 服务上线后，即可从网页打开本机 Workspace。",
      `<a href="${escape(this.options.origin)}">返回我的设备</a>`);
  }
  private page(response: ServerResponse, status: number, title: string, message: string, body = ""): void {
    response.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
      "Referrer-Policy": "same-origin", "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" });
    response.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)} · AgentBot</title>
      <style>body{font:16px/1.7 system-ui,sans-serif;background:#f4f6fa;color:#243047;margin:0;padding:24px}main{max-width:580px;margin:8vh auto;background:white;padding:28px;border:1px solid #dce2ed;border-radius:16px}h1{font-size:25px}dd{margin:0;overflow-wrap:anywhere}dt{color:#687589;margin-top:12px}button,a{font:inherit;display:inline-block;padding:10px 16px;border:0;border-radius:8px;background:#315ad1;color:white;text-decoration:none;margin-top:20px;cursor:pointer}.secondary{background:#e7ebf2;color:#243047}</style>
      <main><h1>${escape(title)}</h1><p>${escape(message)}</p>${body}</main></html>`);
  }
}
