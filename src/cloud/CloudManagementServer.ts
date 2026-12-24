import http, { type IncomingMessage, type ServerResponse } from "node:http";
import fs from "node:fs";
import { importSPKI } from "jose";
import { z } from "zod";
import type { CloudStore } from "./CloudStore.js";
import type { DeviceRelayHub } from "./DeviceRelayHub.js";
import { HttpError, json, readJson, RateLimiter } from "./HttpSecurity.js";
import { ManagementVerifier } from "./ManagementProof.js";
import { registrationPolicySchema } from "./AccountRegistry.js";
import { EmailProviderPolicy, emailSchema } from "./EmailIdentity.js";

export const managementSettingsSchema = z.object({ port: z.number().int().min(1).max(65535).default(8790), publicKey: z.string().min(1), allowRestart: z.boolean().default(false) }).strict();
export type ManagementSettings = z.infer<typeof managementSettingsSchema>;
export class CloudManagementServer {
  private server?: http.Server;
  private readonly startedAt = Date.now();
  private readonly limits = new RateLimiter();
  constructor(private readonly settings: ManagementSettings, private readonly store: CloudStore, private readonly relay: DeviceRelayHub, private readonly origin: string, private readonly restart?: () => void) {}
  async start(): Promise<void> {
    const verifier = new ManagementVerifier(await importSPKI(fs.readFileSync(this.settings.publicKey, "utf8"), "ES256"));
    this.server = http.createServer((request, response) => {
      void this.handle(request, response, verifier).catch(error => {
        if (!response.headersSent) json(response, error instanceof HttpError ? error.status : error instanceof z.ZodError ? 400 : 500, { error: error instanceof HttpError ? error.message : "Management request failed." });
        else response.destroy();
      });
    });
    this.server.requestTimeout = 15_000; this.server.headersTimeout = 5000; this.server.maxHeadersCount = 32;
    await new Promise<void>((resolve, reject) => { this.server!.once("error", reject); this.server!.listen(this.settings.port, "127.0.0.1", resolve); });
  }
  async close(): Promise<void> { if (this.server) await new Promise<void>(resolve => this.server!.close(() => resolve())); }
  private async handle(request: IncomingMessage, response: ServerResponse, verifier: ManagementVerifier): Promise<void> {
    this.limits.consume("management", 600);
    if (request.headers.origin || request.headers.host !== "127.0.0.1:" + this.settings.port || !request.url?.startsWith("/") || request.url.startsWith("//")) throw new HttpError(403, "Private service only.");
    const method = request.method ?? "", target = request.url, url = new URL(target, "http://127.0.0.1");
    if (!["GET", "POST"].includes(method)) throw new HttpError(405, "Method not allowed.");
    const body = method === "POST" ? await readJson(request, 8192) : undefined;
    const actor = await verifier.verify(String(request.headers.authorization ?? "").replace(/^Bearer /u, ""), method, target, body === undefined ? "" : JSON.stringify(body));
    if (method === "GET" && url.pathname === "/status") {
      json(response, 200, { status: "ready", startedAt: this.startedAt, uptimeSeconds: Math.floor((Date.now() - this.startedAt) / 1000), ...this.relay.metrics(), policy: this.store.accounts.policy(), canRestart: this.settings.allowRestart && !!this.restart, origin: this.origin }); return;
    }
    const image = /^\/wishes\/([a-f0-9-]{36})\/([0-2])$/u.exec(url.pathname);
    if (method === "GET" && image) {
      const jpeg = this.store.wishes.image(image[1]!, Number(image[2]), true);
      json(response, 200, { jpeg: jpeg.toString("base64") }); return;
    }
    if (method === "GET" && url.pathname === "/wishes") {
      json(response, 200, this.store.wishes.adminList(url.searchParams)); return;
    }
    const wish = /^\/wishes\/([a-f0-9-]{36})$/u.exec(url.pathname);
    if (method === "POST" && wish) {
      json(response, 200, this.store.wishes.moderate(wish[1]!, body, actor)); return;
    }
    const listing = /^\/(users|devices|invitations|audit)$/u.exec(url.pathname);
    if (method === "GET" && listing) {
      const offset = z.coerce.number().int().min(0).max(10_000_000).parse(url.searchParams.get("offset") ?? 0), search = z.string().max(200).parse(url.searchParams.get("search") ?? "");
      const result = this.store.accounts.list(listing[1] as "users" | "devices" | "invitations" | "audit", offset, search);
      if (listing[1] === "devices") result.items = result.items.map(item => ({ ...item as object, online: this.relay.online((item as { id: string }).id) }));
      json(response, 200, result); return;
    }
    if (method !== "POST") throw new HttpError(404, "Unknown management operation.");
    if (url.pathname === "/policy") {
      const policy = registrationPolicySchema.parse(body); this.store.accounts.setPolicy(policy, actor);
      if (policy.maintenance) this.relay.disconnectAll();
      json(response, 200, policy); return;
    }
    if (url.pathname === "/invitations") {
      z.object({}).strict().parse(body);
      const invitation = this.store.accounts.invitation(null, actor);
      json(response, 200, { ...invitation, url: this.origin + "/?invite=" + invitation.code }); return;
    }
    const invitationLink = /^\/invitations\/([a-f0-9-]{36})\/link$/u.exec(url.pathname);
    if (invitationLink) {
      z.object({}).strict().parse(body);
      const invitation = this.store.accounts.invitationLink(invitationLink[1]!, actor);
      json(response, 200, { ...invitation, url: this.origin + "/?invite=" + invitation.code }); return;
    }
    const revokeInvite = /^\/invitations\/([a-f0-9-]{36})\/revoke$/u.exec(url.pathname);
    if (revokeInvite) { this.store.accounts.revokeInvitation(revokeInvite[1]!, actor); json(response, 200, { revoked: true }); return; }
    const user = /^\/users\/([a-f0-9-]{36})\/(status|sessions|email)$/u.exec(url.pathname);
    if (user) {
      const id = user[1]!; if (!this.store.accountById(id)) throw new HttpError(404, "账号不存在。");
      if (user[2] === "status") {
        const { disabled } = z.object({ disabled: z.boolean() }).strict().parse(body);
        this.store.accounts.setDisabled(id, disabled, actor);
        if (disabled) this.relay.revokeAccountSessions(id);
      } else if (user[2] === "sessions") { this.store.accounts.revokeSessions(id, actor); this.relay.revokeAccountSessions(id); }
      else { const { email } = z.object({ email: emailSchema }).strict().parse(body); await new EmailProviderPolicy().validate(email); this.store.accounts.assignLegacyEmail(id, email, actor); }
      json(response, 200, { updated: true }); return;
    }
    const device = /^\/devices\/([a-f0-9-]{36})\/revoke$/u.exec(url.pathname);
    if (device) {
      const record = this.store.device(device[1]!);
      if (!record || !this.store.revokeDevice(record.id, record.accountId)) throw new HttpError(404, "设备不存在或已撤销。");
      this.relay.revokeDevice(record.id); this.store.accounts.audit("admin.device.revoked", record.accountId, record.id, actor);
      json(response, 200, { revoked: true }); return;
    }
    if (url.pathname === "/restart" && this.settings.allowRestart && this.restart) {
      if (this.relay.metrics().activeStreams > 0) throw new HttpError(409, "仍有活动请求，请稍后重试或先进入维护模式。");
      this.store.accounts.audit("admin.service.restart", null, null, actor);
      response.once("finish", () => { const timer = setTimeout(() => this.restart?.(), 100); timer.unref(); });
      json(response, 202, { restarting: true }); return;
    }
    throw new HttpError(404, "Unknown management operation.");
  }
}
