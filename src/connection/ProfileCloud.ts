import { randomBytes, createHash } from "node:crypto";
import { createServer } from "node:http";
import { listenLoopback } from "../utils/loopback.js";
import { z } from "zod";
import type { SessionSnapshot, Vault } from "./ProfileVault.js";
import { desktopSecret, desktopTokens, desktopAuthorization } from "../protocol/DesktopContract.js";

const secret = () => randomBytes(32).toString("base64url");
export const digest = (s: string) => createHash("sha256").update(s).digest("base64url");
export function serviceOrigin(value: string, development = false) {
  const url = new URL(value);
  if (
    url.href !== url.origin + "/" ||
    (url.protocol !== "https:" && !(development && url.protocol === "http:" && url.hostname === "127.0.0.1"))
  )
    throw new Error("请使用可信的 HTTPS 服务地址");
  return url.origin;
}
export class ServiceError extends Error {
  constructor(readonly status: number) {
    super(
      status === 401
        ? "登录已过期，请重新登录"
        : status === 404
          ? "该服务不支持桌面登录，请更新云端服务"
          : "服务请求失败 (" + status + ")",
    );
  }
}

export async function authorize(
  origin: string,
  open: (url: string) => Promise<void>,
  signal: AbortSignal,
  requestId?: string,
) {
  const state = secret(),
    code_verifier = secret();
  const server = createServer();
  let finish!: (code: string) => void;
  const pending = new Promise<string>((resolve) => {
    finish = resolve;
  });
  try {
    const host = "127.0.0.1:" + (await listenLoopback(server));
    const redirect_uri = "http://" + host + "/desktop/callback";
    let used = false;
    server.on("request", (request, response) => {
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("Content-Type", "text/plain;charset=utf-8");
      response.setHeader("Referrer-Policy", "no-referrer");
      response.setHeader("Connection", "close");
      let url: URL;
      try {
        url = new URL(request.url ?? "", redirect_uri);
      } catch {
        response.writeHead(400).end();
        return;
      }
      const params = url.searchParams,
        code = params.get("code");
      if (
        used ||
        signal.aborted ||
        request.method !== "GET" ||
        request.headers.host !== host ||
        url.origin + url.pathname !== redirect_uri ||
        params.get("state") !== state ||
        params.size !== 2 ||
        (!desktopSecret.safeParse(code).success && params.get("error") !== "access_denied")
      ) {
        response.writeHead(400).end("无效或过期的登录请求");
        return;
      }
      used = true;
      response.end(code ? "已收到授权，请回到 AgentBot 查看登录结果。" : "已取消授权。", () => finish(code ?? ""));
    });
    const query = desktopAuthorization.parse({
      client_id: "agentbot-desktop",
      redirect_uri,
      state,
      code_challenge_method: "S256",
      code_challenge: digest(code_verifier),
      ...(requestId && { device_request: requestId }),
    });
    signal.throwIfAborted();
    await open(origin + "/desktop/authorize?" + new URLSearchParams(query));
    const code = await Promise.race([
      pending,
      new Promise<never>((_, reject) => {
        signal.throwIfAborted();
        signal.addEventListener("abort", () => reject(new Error("登录已取消或超时")), { once: true });
      }),
    ]);
    if (!code) throw new Error("已取消授权");
    return {
      grant_type: "authorization_code",
      client_id: query.client_id,
      code,
      redirect_uri,
      code_verifier,
      device_request: requestId,
    };
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

const session = z.object({
  authenticated: z.literal(true),
  accountId: z.string().min(1),
  account: z.object({ name: z.string(), avatar: z.string().max(1400000).optional() }).passthrough(),
  workspaceCapabilities: z.array(z.string()),
  expiresAt: z.number(),
});
export const directory = z.object({
  accountId: z.string(),
  devices: z.array(
    z.object({
      id: z.string().regex(/^[a-f0-9-]{36}$/),
      profileId: z
        .string()
        .min(1)
        .max(200)
        .refine((id) => !/[\\/\u0000-\u001f]/.test(id) && ![".", ".."].includes(id)),
      profileNumber: z.string(),
      deviceNumber: z.string(),
      online: z.boolean(),
      name: z.string(),
      revokedAt: z.number().nullable(),
    }),
  ),
});
export type Device = z.infer<typeof directory>["devices"][number];
export class Cloud {
  private current?: SessionSnapshot;
  private renewal?: Promise<string>;
  private generation = 0;
  private loginAbort?: AbortController;
  private exchanging?: AbortController;
  account?: z.infer<typeof session>;
  constructor(
    readonly origin: string,
    private vault: Vault,
    private invalidated: () => void,
  ) {
    this.current = vault.read();
  }
  private unchanged(previous?: SessionSnapshot) {
    const latest = this.vault.read();
    return (
      previous?.family === latest?.family && previous?.credentials.refresh_token === latest?.credentials.refresh_token
    );
  }
  reload() {
    if (this.loginAbort || this.renewal) return;
    const previous = this.current;
    this.current = this.vault.read();
    if (previous?.family === this.current?.family) return;
    this.generation++;
    this.account = undefined;
    if (previous) this.invalidated();
  }
  get signedIn() {
    return !!this.current;
  }
  private async request(path: string, token?: string, body?: object) {
    const response = await fetch(this.origin + path, {
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      method: body ? "POST" : "GET",
      headers: {
        ...(body && { "content-type": "application/json" }),
        ...(token && { authorization: "Bearer " + token }),
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new ServiceError(response.status);
    return response.json();
  }
  private async exchange(body: object, generation: number) {
    const previous = this.current;
    if (!this.unchanged(previous)) throw new ServiceError(409);
    const result = desktopTokens.parse(await this.request("/desktop/token", undefined, body));
    if (generation !== this.generation || !this.unchanged(previous)) {
      await this.request("/desktop/revoke", result.access_token, {}).catch(() => undefined);
      throw new Error("登录已取消");
    }
    this.current = { family: previous?.family ?? secret(), credentials: result };
    this.vault.write(this.current);
    return result.access_token;
  }
  cancelWaitingLogin() {
    if (this.loginAbort !== this.exchanging) this.cancelLogin();
  }
  cancelLogin() {
    this.loginAbort?.abort();
    this.loginAbort = undefined;
  }
  async login(open: (url: string) => Promise<void>, requestId?: string) {
    if (this.signedIn || this.loginAbort) throw new Error("已登录或正在等待浏览器授权");
    const cancel = (this.loginAbort = new AbortController()),
      generation = ++this.generation;
    try {
      const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(600_000)]);
      const grant = await authorize(this.origin, open, signal, requestId);
      signal.throwIfAborted();
      this.exchanging = cancel;
      await this.vault.exclusive(() => this.exchange(grant, generation));
      if (cancel.signal.aborted) {
        await this.logout();
        throw new Error("已取消");
      }
      await this.status();
    } finally {
      if (this.exchanging === cancel) this.exchanging = undefined;
      if (this.loginAbort === cancel) this.loginAbort = undefined;
    }
  }
  private credentials() {
    if (!this.current) throw new ServiceError(401);
    const latest = this.vault.read();
    if (latest?.family !== this.current.family) {
      this.invalidate();
      throw new ServiceError(401);
    }
    this.current = latest;
    return latest.credentials;
  }
  async bearer() {
    const tokens = this.credentials();
    if (tokens.expires_at > Date.now() + 60_000) return tokens.access_token;
    return (this.renewal ??= this.vault
      .exclusive(async () => {
        const latest = this.credentials();
        if (latest.expires_at > Date.now() + 60_000) return latest.access_token;
        return this.exchange({ grant_type: "refresh_token", refresh_token: latest.refresh_token }, this.generation);
      })
      .catch((error) => {
        if (error.status === 401 && this.current) this.clear();
        throw error;
      })
      .finally(() => {
        this.renewal = undefined;
      }));
  }
  private async get(path: string) {
    const generation = this.generation,
      token = await this.bearer();
    try {
      const data = await this.request(path, token);
      if (generation !== this.generation) throw new ServiceError(401);
      return data;
    } catch (error) {
      if (error instanceof ServiceError && error.status === 401 && this.current?.credentials.access_token === token)
        this.clear();
      throw error;
    }
  }
  async status() {
    const info = session.parse(await this.get("/desktop/session"));
    if (this.account && this.account.accountId !== info.accountId) {
      this.clear();
      throw new ServiceError(401);
    }
    this.account = info;
    return info;
  }
  async devices() {
    const info = this.account ?? (await this.status());
    const data = directory.parse(await this.get("/api/devices"));
    if (info.accountId !== data.accountId) throw new Error("设备所属账号不匹配");
    return data.devices.filter((d) => !d.revokedAt);
  }
  private invalidate() {
    this.generation++;
    this.current = this.account = undefined;
    this.invalidated();
  }
  private clear() {
    if (this.current && this.unchanged(this.current)) this.vault.write();
    this.invalidate();
  }
  async logout() {
    this.cancelLogin();
    try {
      if (this.signedIn) await this.request("/desktop/revoke", await this.bearer(), {});
    } finally {
      this.clear();
    }
  }
}
