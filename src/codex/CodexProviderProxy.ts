import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import * as zlib from "node:zlib";
import { providerHeaders, providerUrl, type ProviderModelConfig } from "./ProviderModels.js";
import { BridgeMessages, providerEvents, providerJson, providerRequest, type ProviderQueueListener } from "./ProviderResponses.js";
import { repairAgentMessage, type AgentMessageRepairs } from "./AgentMessageHistory.js";
import { CompactionError, ProviderCompaction } from "./ProviderCompaction.js";

const MAX_BODY = 64 * 1024 * 1024;
const UPSTREAM_IDLE_MS = 5 * 60_000;

export interface ProviderRoute {
  provider: string;
  baseUrl: string;
  onRequest?: () => ProviderQueueListener | undefined;
  dispose(): void;
}

interface RouteState {
  route: ProviderRoute;
  lifetime: AbortController;
}

type Destination =
  | { kind: "bridge"; url: URL; headers: Headers; scope: string; live: BridgeMessages;
      repairs?: AgentMessageRepairs; remoteCompaction: boolean }
  | { kind: "openai"; account: "chatgpt" | "apiKey"; repairs: AgentMessageRepairs };

type Target = RouteState & Destination;

async function collect(stream: AsyncIterable<Uint8Array>) {
  let length = 0;
  const parts: Uint8Array[] = [];
  for await (const part of stream) {
    length += part.byteLength;
    if (length > MAX_BODY) throw new Error("Oversized response");
    parts.push(part);
  }
  return Buffer.concat(parts, length);
}

async function readRequest(req: IncomingMessage) {
  const bytes = await collect(req);
  const limits = { maxOutputLength: MAX_BODY };
  switch (req.headers["content-encoding"]) {
    case undefined: case "identity": return bytes;
    case "gzip": return promisify(zlib.gunzip)(bytes, limits);
    case "br": return promisify(zlib.brotliDecompress)(bytes, limits);
    case "deflate": return promisify(zlib.inflate)(bytes, limits);
    case "zstd": return promisify(zlib.zstdDecompress)(bytes, limits);
    default: throw new Error("Unknown content encoding");
  }
}

function reject(res: ServerResponse, status: number, message: string): void {
  if (res.destroyed) return;
  if (res.headersSent) { res.destroy(); return; }
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: { message } }));
}

export class CodexProviderProxy {
  readonly summaries: ProviderCompaction;
  private readonly targets = new Map<string, Target>();
  private readonly server = createServer((req, res) => {
    void this.forward(req, res).catch(error => reject(res, 502,
      error instanceof CompactionError ? error.message : "Provider 请求失败，请检查服务和网络。"));
  });
  private listening?: Promise<number>;

  constructor(keyFile?: string) {
    this.summaries = new ProviderCompaction(keyFile);
    this.server.on("upgrade", (_req, socket) => {
      socket.end("HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    });
  }

  async create(provider: string, config: ProviderModelConfig, env: (name: string) => string | undefined,
    options: { localSessionId?: string; repairs?: AgentMessageRepairs } = {}): Promise<ProviderRoute> {
    if (typeof config.base_url !== "string" || !config.base_url.trim()
      || (config.wire_api && config.wire_api !== "responses")) {
      throw new Error("请先配置目标 Provider 的 Responses 接口地址。");
    }
    if (config.requires_openai_auth || config.auth || config.gateway_oauth) {
      throw new Error("目标 Provider 使用的认证方式不支持代理切换，未转发 OpenAI 凭据。");
    }
    const url = providerUrl(config.base_url, config.query_params, provider, "responses");
    if (url.username || url.password) throw new Error("Provider 地址不能包含登录凭据。");
    const headers = providerHeaders(config, env);
    if (config.env_key && !headers.has("authorization")) throw new Error("目标 Provider 的认证环境变量未设置。");
    const scope = JSON.stringify([provider, url.origin, url.pathname, options.localSessionId ?? randomUUID()]);
    const capabilities = config.capabilities;
    const remoteCompaction = !!capabilities && typeof capabilities === "object" && "remote_compaction" in capabilities
      && capabilities.remote_compaction === "v2";
    return this.register(provider, { kind: "bridge", url, headers, scope, repairs: options.repairs,
      live: new BridgeMessages(), remoteCompaction });
  }

  repairOpenAI(account: "chatgpt" | "apiKey", repairs: AgentMessageRepairs): Promise<ProviderRoute> {
    return this.register("openai", { kind: "openai", account, repairs });
  }

  private async register(provider: string, destination: Destination): Promise<ProviderRoute> {
    const port = await this.listen();
    const base = "/r/" + randomBytes(24).toString("hex") + "/v1";
    const key = base + "/responses";
    const lifetime = new AbortController();
    const route: ProviderRoute = {
      provider, baseUrl: "http://127.0.0.1:" + port + base,
      dispose: () => { this.targets.delete(key); this.targets.delete(key + "/compact"); lifetime.abort(); },
    };
    const target = { ...destination, route, lifetime };
    this.targets.set(key, target);
    if (target.kind === "openai") this.targets.set(key + "/compact", target);
    return route;
  }

  close(): void {
    for (const target of this.targets.values()) target.lifetime.abort();
    this.targets.clear();
    this.server.close();
    this.server.closeAllConnections();
    this.listening = undefined;
  }

  private listen(): Promise<number> {
    return this.listening ??= new Promise<number>((resolve, rejectListen) => {
      const fail = (error: Error) => { this.listening = undefined; rejectListen(error); };
      this.server.once("error", fail);
      this.server.listen(0, "127.0.0.1", () => {
        this.server.off("error", fail);
        this.server.unref();
        const address = this.server.address();
        if (!address || typeof address === "string") return fail(new Error("无法启动 Provider 代理。"));
        resolve(address.port);
      });
    });
  }

  private async forward(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const target = this.targets.get(req.url?.split("?")[0] ?? "");
    if (!target || req.method !== "POST" || req.headers.origin) return reject(res, 404, "Unknown route");
    if (target.kind === "openai") return this.forwardOpenAI(req, res, target);
    const notify = target.route.onRequest?.();
    let request: ReturnType<typeof providerRequest>;
    try {
      request = providerRequest(await readRequest(req), target.scope, { headers: req.headers, repairs: target.repairs,
        live: target.live, summaries: this.summaries, remoteCompaction: target.remoteCompaction });
    } catch (error) {
      if (error instanceof CompactionError) throw error;
      return reject(res, 400, "无法解析 Provider 请求，或请求超过 64 MiB。");
    }
    // Do not copy Codex's Authorization, cookies, account IDs or tracing headers.
    const headers = new Headers(target.headers);
    headers.set("content-type", "application/json");
    headers.set("accept", "text/event-stream, application/json");
    const { body, conversationId } = request;
    headers.set("session_id", conversationId);
    // TraeX Bridge reads the structured metadata, not the standalone session_id header.
    headers.set("x-codex-turn-metadata", JSON.stringify({ session_id: conversationId }));
    const controller = new AbortController();
    const abort = () => controller.abort();
    res.once("close", abort);
    const timer = setTimeout(abort, UPSTREAM_IDLE_MS).unref();
    const signal = AbortSignal.any([controller.signal, target.lifetime.signal]);
    try {
      const upstream = await fetch(target.url, { method: "POST", body, headers, signal, redirect: "error" });
      if (!upstream.ok || !upstream.body) {
        await upstream.body?.cancel();
        return reject(res, upstream.ok ? 502 : upstream.status, "Provider 请求失败 (HTTP " + upstream.status + ")。");
      }
      const stream = upstream.body;
      if (upstream.headers.get("content-type")?.includes("text/event-stream")) {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
        await pipeline(providerEvents(stream, notify, target.live, request.compact), async function* (source) {
          for await (const event of source) { timer.refresh(); yield event; }
        }, res, { signal });
      } else {
        const json = providerJson(await collect(stream), target.live, request.compact);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(json);
      }
    } finally {
      clearTimeout(timer);
      abort();
      notify?.("disconnected");
    }
  }

  private async forwardOpenAI(req: IncomingMessage, res: ServerResponse, target: Target & { kind: "openai" }): Promise<void> {
    // Never resolve a destination from the request, provider configuration or a redirect.
    const base = target.account === "chatgpt" ? "https://chatgpt.com/backend-api/codex" : "https://api.openai.com/v1";
    const endpoint = req.url?.split("?")[0]?.endsWith("/compact") ? "/responses/compact" : "/responses";
    const headers = new Headers({ "content-type": "application/json" });
    for (const [name, value] of Object.entries(req.headers)) {
      if (typeof value === "string" && /^(?:authorization$|accept$|user-agent$|originator$|session_id$|version$|openai-|chatgpt-|x-codex-|x-client-request-id$)/u.test(name)) {
        headers.set(name, value);
      }
    }
    let bytes: Buffer;
    let request: { input?: unknown };
    try {
      bytes = await readRequest(req);
      request = JSON.parse(bytes.toString("utf8"));
    } catch {
      return reject(res, 400, "Invalid Responses request");
    }
    if (!Array.isArray(request?.input)) return reject(res, 400, "Invalid Responses input");
    let changed = this.summaries.restore(request.input);
    for (const item of request.input) {
      if (item && typeof item === "object" && repairAgentMessage(item, target.repairs)) changed = true;
    }
    const controller = new AbortController();
    const abort = () => controller.abort();
    res.once("close", abort);
    const timer = setTimeout(abort, UPSTREAM_IDLE_MS).unref();
    const signal = AbortSignal.any([controller.signal, target.lifetime.signal]);
    try {
      const upstream = await fetch(base + endpoint, {
        method: "POST", headers, body: changed ? JSON.stringify(request) : new Uint8Array(bytes), signal, redirect: "error",
      });
      for (const [name, value] of upstream.headers) {
        if (/^(?:content-type$|retry-after$|www-authenticate$|openai-|x-)/u.test(name)) res.setHeader(name, value);
      }
      res.writeHead(upstream.status, { "cache-control": "no-store" });
      if (!upstream.body) { res.end(); return; }
      await pipeline(upstream.body, async function* (source) {
        for await (const chunk of source) { timer.refresh(); yield chunk; }
      }, res, { signal });
    } finally {
      clearTimeout(timer);
      abort();
    }
  }
}
