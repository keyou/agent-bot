import fs from "node:fs";
import path from "node:path";
import https from "node:https";
import type { IncomingMessage, ServerResponse } from "node:http";
import { randomUUID, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { parse, stringify } from "yaml";
import { z } from "zod";
import { LanCertificates, renewalWindow, validateCertificate, type LanKeyProvider } from "./LanCertificates.js";
import {
  lanOptions,
  lanCommand,
  privateAddress,
  encodeInvitation,
  lanAuthorityPin,
  type LanOptions,
} from "../protocol/Lan.js";
import { LanPairings, writePrivate } from "./LanPairings.js";
import { forward, type LanHost } from "./LanForward.js";
import { pairingPage } from "./PairingPage.js";

const pair = z
  .object({
    secret: z.string().length(16),
    name: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .regex(/^[^\p{C}]+$/u),
  })
  .strict();
const claim = z.object({ id: z.uuid(), claim: z.string().length(43) }).strict();
const refresh = z.object({ refresh: z.string().length(43) }).strict();
function reply(res: ServerResponse, status: number, value: object = {}) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(value));
}
async function json(req: IncomingMessage) {
  if (req.headers["content-type"]?.split(";")[0] !== "application/json") throw Error("Expected JSON");
  let total = 0;
  const bytes: Buffer[] = [];
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 4096) throw Error("Request too large");
    bytes.push(chunk);
  }
  return JSON.parse(Buffer.concat(bytes).toString());
}
export class LanService {
  private readonly certificates: LanCertificates;
  private renewal?: NodeJS.Timeout;
  private readonly dir: string;
  private readonly settings: string;
  private active?: {
    server: https.Server;
    pairs: LanPairings;
    origin: string;
    hostId: string;
    ca?: X509Certificate;
    cert: X509Certificate;
    browser: boolean;
    options: LanOptions;
  };
  private readonly rate = new Map<string, { until: number; count: number }>();
  private queue = Promise.resolve();
  constructor(
    home: string,
    private host: LanHost,
    private unsafeDirect = false,
    private readonly options: { keys?: LanKeyProvider; onError?: (error: unknown) => void } = {},
  ) {
    this.certificates = new LanCertificates(home, host.profileId, options.keys);
    this.dir = path.join(home, "data", "lan");
    this.settings = path.join(home, "lan.yaml");
  }
  async restore() {
    if (!fs.existsSync(this.settings)) return;
    const data = parse(fs.readFileSync(this.settings, "utf8"));
    if (data?.enabled === true) await this.enable(lanOptions.parse(data.listener));
  }
  private persist(listener?: LanOptions) {
    const file = this.settings + "." + randomUUID();
    fs.writeFileSync(file, stringify({ enabled: !!listener, listener }), { flag: "wx", mode: 0o600 });
    fs.renameSync(file, this.settings);
  }
  private async enable(settings: LanOptions) {
    if (this.active) throw Error("请先关闭已有的局域网入口");
    if (this.unsafeDirect) throw Error("已有非回环 HTTP 免登录入口，请先在网络设置中收回直连权限");
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const identityFile = path.join(this.dir, "host.json");
    if (!fs.existsSync(identityFile)) writePrivate(identityFile, { hostId: randomUUID() });
    const { hostId } = z.object({ hostId: z.uuid() }).parse(JSON.parse(fs.readFileSync(identityFile, "utf8")));
    const credentials = await this.certificates.issue(hostId, settings);
    const cert = validateCertificate(credentials, settings);
    const pairs = new LanPairings(path.join(this.dir, "clients.json"), this.host.profileId);
    const server = https.createServer({
      cert: credentials.cert,
      key: credentials.private,
      minVersion: "TLSv1.2",
      requestTimeout: 300000,
      headersTimeout: 15000,
    });
    server.maxConnections = 128;
    server.on("request", (req, res) => {
      void this.handle(req, res).catch(() => {
        if (!res.headersSent) reply(res, 400);
        else res.destroy();
      });
    });
    server.on("upgrade", (req, socket, head) => {
      try {
        const current = this.active,
          identity = this.authenticate(req, true);
        if (!current || current.server !== server || !identity) return socket.destroy();
        forward(this.host, current.origin, identity, req, socket, head);
      } catch {
        socket.destroy();
      }
    });
    server.listen(settings.port, settings.host);
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") {
      server.close();
      throw Error("无法监听局域网端口");
    }
    const origin = new URL("https://" + (settings.hostname || settings.host) + ":" + address.port).origin;
    this.active = {
      server,
      pairs,
      origin,
      hostId,
      ca: credentials.ca,
      cert,
      browser: !!settings.cert,
      options: { ...settings, port: address.port },
    };
    if (credentials.ca) this.scheduleRenewal(server);
  }
  private scheduleRenewal(server: https.Server) {
    // Stay below the platform timeout limit, and re-check after clock changes and sleep.
    this.renewal = setTimeout(() => {
      this.renew(server)
        .catch((error) => {
          if (this.options.onError) this.options.onError(error);
          else process.emitWarning("无法自动续签局域网证书，请检查系统凭据库");
        })
        .finally(() => {
          if (this.active?.server === server) this.scheduleRenewal(server);
        });
    }, 3600000);
    this.renewal.unref();
  }
  private async renew(server: https.Server) {
    const active = this.active;
    if (
      !active?.ca ||
      active.server !== server ||
      Date.parse(active.cert.validTo) > Date.now() + renewalWindow ||
      active.cert.validTo === active.ca.validTo
    )
      return;
    const next = await this.certificates.issue(active.hostId, active.options);
    if (this.active !== active) return;
    if (!next.ca || lanAuthorityPin(next.ca) !== lanAuthorityPin(active.ca)) throw Error("局域网 CA 已更换");
    const cert = validateCertificate(next, active.options);
    server.setSecureContext({ key: next.private, cert: next.cert, minVersion: "TLSv1.2" });
    active.cert = cert;
  }
  private valid(req: IncomingMessage) {
    const addr = req.socket.remoteAddress;
    return (
      !!addr &&
      privateAddress(addr) &&
      this.active &&
      req.headers.host === new URL(this.active.origin).host &&
      !req.headers["x-agentbot-relay-authorization"] &&
      req.headers["sec-fetch-site"] !== "cross-site" &&
      req.url?.startsWith("/") &&
      !req.url.startsWith("//") &&
      !req.url.includes("\\")
    );
  }
  private authenticate(req: IncomingMessage, upgrade = false) {
    const listener = this.active;
    if (!listener || !this.valid(req)) return;
    const auth = req.headers.authorization;
    if (auth) {
      if (req.headers.cookie || req.headers.origin || req.headers["sec-fetch-site"] || !/^Bearer [\w-]{43}$/.test(auth))
        return;
      return listener.pairs.authenticate(auth.slice(7), false);
    }
    if (
      !listener.browser ||
      ((upgrade || req.method === "POST" || req.headers.origin) && req.headers.origin !== listener.origin)
    )
      return;
    const cookie = req.headers.cookie?.match(/(?:^|;\s*)__Host-agentbot-lan=([\w-]{43})(?:;|$)/)?.[1];
    if (cookie) return listener.pairs.authenticate(cookie, true);
  }
  private async handle(req: IncomingMessage, res: ServerResponse) {
    const listener = this.active;
    if (!listener || !this.valid(req)) return reply(res, 403);
    const { pairs, origin, hostId, browser } = listener;
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader("x-content-type-options", "nosniff");
    if (req.url === "/pair" && req.method === "GET" && browser) {
      res
        .writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "content-security-policy":
            "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        })
        .end(pairingPage);
      return;
    }
    if (req.url?.startsWith("/lan/") && req.method === "POST") {
      const web = !!req.headers.origin || !!req.headers["sec-fetch-site"];
      if ((web && (!browser || req.headers.origin !== origin)) || req.headers.authorization) return reply(res, 403);
      const peer = req.socket.remoteAddress!;
      if (req.url === "/lan/pair") {
        for (const [ip, r] of this.rate) if (r.until <= Date.now()) this.rate.delete(ip);
        if (this.rate.size >= 512 && !this.rate.has(peer)) return reply(res, 429);
        const r = this.rate.get(peer) ?? { until: Date.now() + 60000, count: 0 };
        this.rate.set(peer, r);
        if (++r.count > 10) return reply(res, 429);
        const input = pair.parse(await json(req));
        const result = pairs.pair(input.secret, input.name, web);
        return result ? reply(res, 200, result) : reply(res, 403);
      }
      if (req.url === "/lan/claim") {
        const input = claim.parse(await json(req));
        const result = pairs.claim(input.id, input.claim, web);
        if (!result) return reply(res, 403);
        if (result.pending) return reply(res, 202, result);
        if (web) {
          res.setHeader(
            "set-cookie",
            "__Host-agentbot-lan=" + result.access + "; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=28800",
          );
          return reply(res, 200, { pending: false });
        }
        return reply(res, 200, { ...result, hostId, profileId: this.host.profileId });
      }
      if (req.url === "/lan/refresh" && !web) {
        const result = pairs.renew(refresh.parse(await json(req)).refresh);
        return result ? reply(res, 200, { ...result, hostId, profileId: this.host.profileId }) : reply(res, 401);
      }
      return reply(res, 404);
    }
    const session = this.authenticate(req);
    if (!session) {
      if (browser && req.method === "GET" && req.headers["sec-fetch-mode"] === "navigate") {
        res.writeHead(303, { location: "/pair" }).end();
        return;
      }
      return reply(res, 401);
    }
    if (req.url === "/lan/identity") return reply(res, 200, { hostId, profileId: this.host.profileId });
    forward(this.host, origin, session, req, res);
  }
  control(input: unknown) {
    const result = this.queue.then(() => this.apply(input));
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
  private async apply(input: unknown) {
    const command = lanCommand.parse(input);
    if (command.op === "disable") {
      this.persist();
      await this.close();
      return { enabled: false };
    }
    if (command.op === "enable") {
      await this.enable(command.options);
      try {
        this.persist(this.active!.options);
      } catch (error) {
        await this.close();
        throw error;
      }
    }
    const active = this.active;
    if (!active) {
      if (command.op === "status") return { enabled: false };
      throw Error("请先启用局域网配对");
    }
    const { pairs, origin, hostId, cert, browser } = active;
    if (command.op === "approve") pairs.approve(command.id);
    if (command.op === "revoke") pairs.revoke(command.id);
    const fingerprint = active.ca ? lanAuthorityPin(active.ca) : cert.fingerprint256;
    const info = {
      enabled: true,
      origin,
      hostId,
      profileId: this.host.profileId,
      fingerprint,
      browser,
    };
    if (command.op === "invite") {
      const invite = pairs.invite();
      const link = encodeInvitation({
        version: 2,
        origin,
        hostId,
        profileId: this.host.profileId,
        fingerprint,
        ...invite,
        cert: active.ca?.raw.toString("base64url"),
      });
      return {
        ...info,
        link,
        expires: invite.expires,
        browserLink: browser ? origin + "/pair#" + invite.secret : undefined,
      };
    }
    return { ...info, ...pairs.status() };
  }
  async close() {
    const listener = this.active;
    if (!listener) return;
    clearTimeout(this.renewal);
    this.active = undefined;
    listener.pairs.close();
    this.rate.clear();
    const closed = new Promise<void>((resolve) => listener.server.close(() => resolve()));
    listener.server.closeAllConnections();
    await closed;
  }
}
