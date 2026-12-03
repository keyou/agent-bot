import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { statSync } from "node:fs";
import type { Duplex } from "node:stream";
import path from "node:path";
import MarkdownIt from "markdown-it";
import { z } from "zod";
import { detectProjectlessWorkspace } from "../codex/ProjectlessWorkspace.js";
import { DEFAULT_TERMINAL_PASSWORD, terminalPasswordSchema } from "../config/schema.js";
import type { Logger } from "pino";
import type { ProxySessionController } from "../proxy/ProxySessionController.js";
import { displayRuntimeError } from "../runtime/responseErrors.js";
import type { SessionRecord, StateStore } from "../state/StateStore.js";
import type { TurnViewState } from "../presentation/turnViewTypes.js";
import { turnReasoningItems } from "../presentation/turnReasoning.js";
import { reasoningGroupTitle, workspaceTimeline, type WorkspaceActivity, type WorkspaceReasoning } from "./WorkspaceTimeline.js";
import type { LocalFileViewerServer, LocalFileViewerService } from "./LocalFileViewerServer.js";
import { isFileUrl, rewriteMarkdownFileLinks } from "./MarkdownFileLinks.js";
import { highlightPreviewCode } from "./PreviewSyntaxHighlight.js";
import { resolveWorkspacePath, WorkspaceError } from "./WorkspaceFiles.js";
import { directWorkspaceOrigin } from "./WorkspaceOrigin.js";
import type { TerminalWorkspaceAccess } from "../terminal/TerminalServer.js";

const TTL = 8 * 60 * 60_000;
const MAX_HISTORY = 20;
const HISTORY_BYTES = 512 * 1024;
const MAX_EXECUTION_CHARS = 32_000;
const MAX_DETAIL_JOURNAL_BYTES = 4 * 1024 * 1024;
const id = z.string().min(1).max(200).regex(/^[^\x00-\x1f\x7f]+$/u);
const key = z.uuid();
const imageEntry = z.string().min(1).max(4096).regex(/^[^\x00-\x1f\x7f]+$/u);
const imageQuery = z.object({ task: id.optional(), entry: imageEntry, proof: z.string().regex(/^[A-Za-z0-9_-]{43}$/u) });
const selection = z.object({ page: key, task: id.optional(), generation: z.int().nonnegative(), anchor: id.optional() }).strict();
const instruction = z.discriminatedUnion("action", [
  z.object({ action: z.enum(["send", "queue"]), task: id, request: key, text: z.string().trim().min(1).max(24_000) }).strict(),
  z.object({ action: z.literal("stop"), task: id, request: key, turn: id }).strict(),
]);
const markdown = new MarkdownIt({ html: false, breaks: true, linkify: true, highlight: highlightPreviewCode });
markdown.renderer.rules.table_open = (tokens, index, options, _env, renderer) =>
  '<div class="markdown-table-scroll" role="region" aria-label="Markdown 表格" tabindex="0">' + renderer.renderToken(tokens, index, options);
markdown.renderer.rules.table_close = () => '</table></div>\n';
const validLink = markdown.validateLink.bind(markdown);
markdown.validateLink = (value) => isFileUrl(value) || /^\/?[a-z]:[\\/]/iu.test(value) || validLink(value);
const token = () => randomBytes(32).toString("base64url");
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

interface Credentials { owner: string; secret?: string }
type WorkspaceAccess =
  | { mode: "password"; credentials: Credentials & { secret: string }; hint?: never }
  | { mode: "automatic"; credentials: Credentials; hint?: never }
  | { mode: "disabled"; credentials?: never; hint: string };
interface Grant extends TerminalWorkspaceAccess { secret?: string; origin: string; csrf: string; abort: AbortController }
interface Stream {
  grant: Grant; response: ServerResponse; version: number; generation: number;
  task?: string; tail?: string; catalogue: number; heartbeat: number;
}
interface WorkspaceSessionOptions {
  store: StateStore;
  inboundImageDirectory: string;
  owner(): string | undefined;
  password(): string | undefined;
  controller: Pick<ProxySessionController, "controlSendTaskPrompt" | "controlQueueTaskPrompt" | "controlStopTask">;
  canSubmit(): boolean;
  isAppServer?(agentName: string): boolean;
  logger: Pick<Logger, "warn">;
}
class RequestError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export class WorkspaceSessions implements LocalFileViewerService {
  private base!: URL;
  private readonly grants = new Map<string, Grant>();
  private readonly streams = new Map<string, Stream>();
  private readonly running = new Set<string>();
  private readonly imageSecret = randomBytes(32);
  private readonly failures: { address: string; at: number }[] = [];
  private readonly rendered = new Map<string, { html: string; truncated: boolean }>();
  private catalogue = 0;
  private catalogueHash = "";
  private nextCatalogue = 0;
  private timer?: NodeJS.Timeout;
  private nextPrune = 0;
  private get cookieName(): string { return "agentbot_workspace_" + hash(`services:${this.base.href}`).slice(0, 16); }

  constructor(private readonly viewer: LocalFileViewerServer, private readonly options: WorkspaceSessionOptions) {}
  get preparingActions(): number { return this.running.size; }
  start(): string {
    this.base = new URL(this.viewer.mountService("workspace-app", this).publicBaseUrl);
    this.timer = setInterval(() => this.poll(), 800);
    this.timer.unref();
    return this.base.pathname;
  }
  async close(): Promise<void> {
    clearInterval(this.timer);
    for (const stream of this.streams.values()) stream.response.end();
    this.streams.clear();
    for (const id of this.grants.keys()) this.revoke(id);
    this.rendered.clear();
  }
  terminalAccess(request: IncomingMessage, origin: string): TerminalWorkspaceAccess | undefined {
    const site = request.headers["sec-fetch-site"];
    if (!this.base || (site && site !== "same-origin" && site !== "none") || (request.headers.origin && request.headers.origin !== origin)) return;
    return this.grant(request, origin);
  }
  handleUpgrade(_request: IncomingMessage, socket: Duplex): void { socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n"); }
  handleRequest(request: IncomingMessage, response: ServerResponse): void {
    void this.serve(request, response).catch((error: unknown) => {
      if (response.destroyed || response.writableEnded) return;
      if (response.headersSent) { response.destroy(); return; }
      if (!(error instanceof RequestError)) this.options.logger.warn({ error }, "Workspace request failed.");
      this.json(response, error instanceof RequestError ? error.status : 500,
        { error: error instanceof RequestError ? error.message : "工作台暂时无法处理请求，请重试。" });
    });
  }

  private async serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", this.base.origin);
    const route = url.pathname.slice(this.base.pathname.length);
    const origin = request.headers.host === this.base.host ? this.base.origin : directWorkspaceOrigin(request);
    if ((request.method === "GET" || request.method === "HEAD") && route === "") {
      this.viewer.serveWorkspaceAppPage(response, new URL(this.base.pathname, origin ?? this.base.origin), request.method === "HEAD"); return;
    }
    if (!origin || request.headers["sec-fetch-site"] === "cross-site") {
      throw new RequestError(403, "工作台请求来源不受信任。");
    }
    if (request.method === "POST" && (request.headers.origin !== origin
      || request.headers["content-type"]?.split(";")[0] !== "application/json")) throw new RequestError(403, "工作台请求来源或格式无效。");
    const imageRequest = route === "/image" && (request.method === "GET" || request.method === "HEAD");
    if (request.method !== "GET" && request.method !== "POST" && !imageRequest) throw new RequestError(405, "工作台请求方法无效。");
    const grant = this.grant(request, origin);
    if (route === "/session" && request.method === "GET") {
      const access = this.access();
      this.json(response, 200, { available: access.mode !== "disabled", auth: access.mode, hint: access.hint, csrf: grant?.csrf }); return;
    }
    if (route === "/login" && request.method === "POST") {
      const body = await this.body(request);
      const access = this.access();
      if (access.mode === "disabled") throw new RequestError(503, access.hint);
      const at = Date.now();
      if (access.mode === "password") {
        const { password } = parse(z.object({ password: z.string().min(1).max(256) }).strict(), body);
        this.checkPassword(request, password, access.credentials.secret, at);
      } else {
        parse(z.object({}).strict(), body);
        const existing = this.grant(request, origin);
        if (existing) { this.json(response, 200, { csrf: existing.csrf, auth: access.mode }); return; }
      }
      this.pruneGrants();
      const session = token(), csrf = token();
      // Forget the oldest idle grant first so public, passwordless visitors cannot fill the session map for eight hours.
      if (this.grants.size >= 64) {
        const connected = new Set([...this.streams.values()].map((stream) => stream.grant));
        const idle = [...this.grants].find(([, entry]) => !connected.has(entry));
        if (!idle) throw new RequestError(429, "已达到工作台会话上限，请稍后再试。");
        this.revoke(idle[0]);
      }
      const abort = new AbortController();
      this.grants.set(session, { ...access.credentials, origin, csrf, expires: at + TTL, abort, signal: abort.signal });
      response.setHeader("Set-Cookie", this.cookie(session, TTL / 1000, origin));
      this.json(response, 200, { csrf, auth: access.mode }); return;
    }
    if (!grant) throw new RequestError(401, "请登录工作台后继续。");
    if (imageRequest) { this.serveImage(request, response, url.searchParams); return; }
    if (request.method === "POST" && request.headers["x-workspace-csrf"] !== grant.csrf) throw new RequestError(403, "工作台会话已变更，请刷新页面。");
    if (route === "/logout" && request.method === "POST") {
      this.revoke(this.sessionId(request));
      this.pruneGrants();
      response.setHeader("Set-Cookie", this.cookie("", 0, origin)); this.json(response, 200, {}); return;
    }
    if (route === "/events" && request.method === "GET") {
      this.connect(grant, parse(key, url.searchParams.get("page")), response); return;
    }
    if (route === "/tasks" && request.method === "GET") {
      this.json(response, 200, this.list(url.searchParams)); return;
    }
    if (route === "/task" && request.method === "GET") {
      const task = this.task(parse(id, url.searchParams.get("task")));
      const before = parse(id.optional(), url.searchParams.get("before") ?? undefined);
      const anchor = parse(id.optional(), url.searchParams.get("anchor") ?? undefined);
      this.json(response, 200, this.history(task, origin, before, anchor)); return;
    }
    if (route === "/focus" && request.method === "POST") {
      const input = parse(selection, await this.body(request));
      const stream = this.streams.get(input.page);
      if (!stream || stream.grant !== grant) throw new RequestError(409, "实时连接尚未就绪。");
      if (input.generation < stream.generation) throw new RequestError(409, "所选任务已变更。");
      const task = input.task ? this.task(input.task) : undefined;
      stream.task = task?.localSessionId; stream.generation = input.generation; stream.tail = undefined;
      this.json(response, 200, { ...(task && this.history(task, origin, undefined, input.anchor)), version: stream.version, generation: stream.generation }); return;
    }
    if ((route === "/detail" || route === "/tool" || route === "/reasoning") && request.method === "GET") {
      const task = this.task(parse(id, url.searchParams.get("task")));
      const turn = parse(id, url.searchParams.get("turn"));
      const head = this.head(task);
      if (turn !== head && this.options.store.workspaceTurnPage(task.localSessionId, head, turn, 1).beforeMissing) {
        throw new RequestError(404, "当前对话分支中没有该轮次。");
      }
      const state = this.options.store.getTurnSnapshot(turn) as TurnViewState | undefined;
      if (!state) throw new RequestError(404, "执行记录已不可用。");
      if (route === "/tool") {
        const toolId = parse(id, url.searchParams.get("tool"));
        const activity = state.activities?.find((item) => item.kind === "tool" && item.id === toolId);
        if (activity?.kind !== "tool") throw new RequestError(404, "该工具的执行记录已不可用。");
        const tool = activity.tool;
        const full = this.loadExecution(state, `tool:${toolId}`);
        const detail = full?.activities.find((item) => item.kind === "tool" && item.id === toolId);
        const command = (detail?.kind === "tool" ? detail.tool.command : tool.command) || "";
        const output = full?.fullToolOutputs?.[toolId] || (detail?.kind === "tool" ? detail.tool.output : tool.output) || "";
        const error = full?.fullToolErrors?.[toolId] || (detail?.kind === "tool" ? detail.tool.error : tool.error) || "";
        this.json(response, 200, { command: command.slice(0, MAX_EXECUTION_CHARS), output: output.slice(0, MAX_EXECUTION_CHARS),
          error: error.slice(0, MAX_EXECUTION_CHARS), truncated: Math.max(command.length, output.length, error.length) > MAX_EXECUTION_CHARS
            || Boolean(state.previewJournal && !full) });
        return;
      }
      if (route === "/reasoning") {
        const reasoningId = parse(id, url.searchParams.get("item"));
        const saved = turnReasoningItems(state).find((item) => item.itemId === reasoningId);
        if (!saved) throw new RequestError(404, "该思考记录已不可用。");
        const full = this.loadExecution(state, `reasoning:${reasoningId}`);
        const item = (full && turnReasoningItems(full).find((item) => item.itemId === reasoningId)) ?? saved;
        let text = [...item.summary, ...item.content].filter((part) => part?.trim()).join("\n\n").trim();
        const firstLine = text.split(/\r?\n/u, 1)[0]!;
        const title = reasoningGroupTitle(saved.summary.find((part) => part?.trim()) ?? null);
        if (firstLine.length <= 140 && !/[\[<`]/u.test(firstLine) && reasoningGroupTitle(firstLine) === title) text = text.slice(firstLine.length).trimStart();
        this.json(response, 200, { rich: text ? this.render(task, text.slice(0, MAX_EXECUTION_CHARS)) : undefined,
          truncated: text.length > MAX_EXECUTION_CHARS || Boolean(state.previewJournal && !full) });
        return;
      }
      this.json(response, 200, {
        plan: (state.plan ?? []).slice(0, 30),
        changes: (state.fileSummary ?? []).slice(0, 30).map((file) => ({
          name: file.path, entry: this.fileEntry(task, path.resolve(task.cwd, file.path)),
        })),
        compact: Boolean(state.previewJournal || state.activitiesTruncated || state.historyDetail === "summary"),
      }); return;
    }
    if (route === "/operation" && request.method === "GET") {
      const requestId = parse(key, url.searchParams.get("request"));
      const record = this.options.store.workspaceRequest(requestId);
      if (!record) throw new RequestError(404, "未找到这次提交的记录。");
      this.task(record.localSessionId);
      this.json(response, 200, this.operation(requestId, record)); return;
    }
    if (route === "/operation" && request.method === "POST") {
      const input = parse(instruction, await this.body(request));
      this.json(response, 200, await this.submit(input)); return;
    }
    throw new RequestError(404, "工作台接口不存在。");
  }

  private eligible(task: SessionRecord): boolean {
    return task.runtimeKind === "codex" || (task.runtimeKind === undefined && this.options.isAppServer?.(task.agentName) === true);
  }
  private task(key: string): SessionRecord {
    const task = this.options.store.getSession(key);
    if (!task || !this.eligible(task)) throw new RequestError(404, "任务不存在或不是 App Server 任务。");
    return task;
  }
  private project(task: SessionRecord) {
    const root = detectProjectlessWorkspace(task.cwd) ? undefined : path.resolve(task.cwd);
    return { id: root ? (process.platform === "win32" ? root.toLowerCase() : root) : "", name: root ? path.basename(root) || root : "无项目", root };
  }
  private describe(task: SessionRecord, fileOrigin?: string) {
    const project = this.project(task);
    return { id: task.localSessionId, title: task.title?.slice(0, 200) || "未命名任务", agent: task.agentName,
      provider: task.modelProvider, model: task.model, project, updatedAt: task.updatedAt,
      status: task.status === "closed" ? "closed" : task.status === "running" || task.status === "starting"
        ? (task.lastTurnStatus === "waiting_for_approval" ? task.lastTurnStatus : task.status)
        : task.lastTurnStatus ?? task.status,
      ...(fileOrigin ? { workspace: project.root && this.viewer.createWorkspaceUrl(project.root, fileOrigin),
        queued: this.options.store.countQueuedPrompts(task.localSessionId) } : {}),
    };
  }
  private list(params: URLSearchParams) {
    const search = (params.get("q") ?? "").slice(0, 160).trim().toLowerCase();
    const all = this.options.store.listAllSessions().filter((task) => this.eligible(task)
      && (params.get("archived") === "1" ? task.status === "closed" : task.status !== "closed"));
    const groups = new Map<string, ReturnType<WorkspaceSessions["project"]> & { count: number }>();
    for (const task of all) {
      const project = this.project(task);
      if (search && !`${task.title ?? "未命名任务"}\n${project.name}\n${project.root ?? ""}\n${task.agentName}`.toLowerCase().includes(search)) continue;
      const current = groups.get(project.id);
      if (current) current.count++;
      else groups.set(project.id, { ...project, count: 1 });
    }
    const project = params.get("project");
    const cursor = params.get("after");
    if (project !== null) {
      const matches = all.filter((task) => this.project(task).id === project && (!search
        || `${task.title ?? "未命名任务"}\n${this.project(task).name}\n${task.cwd}\n${task.agentName}`.toLowerCase().includes(search)));
      const index = cursor ? matches.findIndex((task) => task.localSessionId === cursor) + 1 : 0;
      return { items: matches.slice(index, index + 20).map((task) => this.describe(task)), more: matches.length > index + 20 };
    }
    const values = [...groups.values()];
    const index = cursor === null ? 0 : values.findIndex((group) => group.id === cursor) + 1;
    return { groups: values.slice(index, index + 30), more: values.length > index + 30 };
  }
  private head(task: SessionRecord): string | undefined {
    return this.options.store.workspaceTurnHead(task);
  }
  private history(task: SessionRecord, origin: string, before?: string, anchor?: string) {
    const head = this.head(task);
    const around = anchor && anchor !== head ? this.options.store.workspaceTurnPage(task.localSessionId, head, anchor, 1) : undefined;
    const page = this.options.store.workspaceTurnPage(task.localSessionId, around && !around.beforeMissing ? anchor : head, before, MAX_HISTORY);
    if (page.beforeMissing) throw new RequestError(409, "对话分支已有变更，请重新加载历史。");
    const turns: NonNullable<ReturnType<WorkspaceSessions["turn"]>>[] = [];
    let bytes = 0;
    for (const turnId of page.ids) {
      const turn = this.turn(task, turnId);
      if (!turn) continue;
      const cost = Buffer.byteLength(JSON.stringify(turn));
      if (turns.length && bytes + cost > HISTORY_BYTES) break;
      turns.push(turn); bytes += cost;
    }
    return { task: this.describe(task, origin), head, headStatus: head ? this.options.store.getTurnPromptSummary(head)?.status : undefined,
      turns: turns.reverse(), more: page.more || turns.length < page.ids.length, anchored: Boolean(around && !around.beforeMissing) };
  }
  private turn(task: SessionRecord, turnId: string) {
    const row = this.options.store.workspaceTurnText(turnId);
    if (!row) return undefined;
    const activities = JSON.parse(row.activities) as WorkspaceActivity[];
    const reasoning = JSON.parse(row.reasoning) as WorkspaceReasoning[];
    const answer = row.answer || row.live;
    return { id: turnId, status: row.status, startedAt: row.startedAt, prompt: row.prompt?.slice(0, 24_000),
      promptImages: this.attachments(task, row.promptImages ? JSON.parse(row.promptImages) : undefined),
      answer: answer ? this.render(task, answer) : undefined,
      timeline: workspaceTimeline(activities, reasoning, answer).map((item) => {
        if (item.kind === "execution") return item;
        const images = item.kind === "user" ? this.attachments(task, item.images) : undefined;
        const rich = item.text && (item.kind === "assistant" || item.kind === "reasoning") ? this.render(task, item.text, true) : undefined;
        return { id: item.id, kind: item.kind, text: rich ? undefined : item.text, images, rich };
      }),
      hasDetails: Boolean(row.hasDetails), compact: Boolean(row.compact),
      error: row.error || row.notice ? displayRuntimeError(row.error || row.notice!) : undefined, summary: row.detail === "summary",
      delivered: row.status === "completed" && row.answer ? Boolean(this.options.store.getTurnDelivery(turnId)?.finalDelivered) : undefined,
    };
  }
  private loadExecution(state: TurnViewState, key: string): TurnViewState | undefined {
    const journal = this.options.store.previews, journalId = state.previewTurnId ?? state.turnId;
    const bytes = statSync(journal.file(journalId), { throwIfNoEntry: false })?.size ?? 0;
    // Large journals remain available in Turn Preview; chat requests stay bounded.
    return bytes && bytes <= MAX_DETAIL_JOURNAL_BYTES ? journal.load(journalId, key) : undefined;
  }
  private fileEntry(task: SessionRecord, file: string): string | undefined {
    const { root } = this.project(task);
    if (!root) return;
    const relative = path.relative(root, file);
    if (!relative || path.isAbsolute(relative) || relative === ".." || relative.startsWith(`..${path.sep}`)) return;
    const entry = relative.split(path.sep).join("/");
    try { resolveWorkspacePath(root, entry, true); return entry; } catch { return; }
  }
  private imageRoot(task?: SessionRecord): string {
    return task ? path.resolve(task.cwd) : this.options.inboundImageDirectory;
  }
  private imageProof(root: string, entry: string, task?: SessionRecord): string {
    return createHmac("sha256", this.imageSecret).update(JSON.stringify([root, entry, task?.localSessionId])).digest("base64url");
  }
  private imageUrl(file: string, task?: SessionRecord): URL | undefined {
    const root = this.imageRoot(task);
    if (!path.isAbsolute(file)) return;
    const entry = path.relative(root, file).split(path.sep).join("/");
    if (entry === ".." || entry.startsWith("../") || path.isAbsolute(entry) || !imageEntry.safeParse(entry).success) return;
    const url = new URL(this.base); url.pathname += "/image";
    url.searchParams.set("entry", entry);
    if (task) url.searchParams.set("task", task.localSessionId);
    url.searchParams.set("proof", this.imageProof(root, entry, task));
    return url;
  }
  private attachments(task: SessionRecord, paths: unknown): (string | null)[] | undefined {
    if (!Array.isArray(paths) || !paths.length) return;
    const files = new Set(paths.filter((file): file is string => typeof file === "string" && !!file));
    return [...files].slice(0, 20).map((file) => {
      const url = this.imageUrl(file) ?? this.imageUrl(file, task);
      return url ? url.pathname + url.search : null;
    });
  }
  private serveImage(request: IncomingMessage, response: ServerResponse, params: URLSearchParams): void {
    const { task: taskId, entry, proof } = parse(imageQuery, Object.fromEntries(params));
    const task = taskId ? this.task(taskId) : undefined;
    const root = this.imageRoot(task);
    if (!timingSafeEqual(Buffer.from(proof), Buffer.from(this.imageProof(root, entry, task)))) {
      throw new RequestError(403, "聊天图片链接无效。");
    }
    this.headers(response);
    try { this.viewer.serveWorkspaceChatImage(request, response, root, entry); }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (error instanceof WorkspaceError || code === "ENOENT" || code === "ENOTDIR" || code === "EACCES" || code === "EPERM") {
        throw new RequestError(error instanceof WorkspaceError ? error.status : code === "EACCES" || code === "EPERM" ? 403 : 404, "聊天图片无法读取。");
      }
      throw error;
    }
  }
  private render(task: SessionRecord, text: string, short = false) {
    const cacheKey = hash(`${task.localSessionId}\0${task.cwd}\0${short}\0${text}`), cached = this.rendered.get(cacheKey);
    if (cached) return cached;
    const truncated = text.length > 48_000;
    const env = {}, tokens = markdown.parse(text.slice(0, 48_000), env);
    const imagePrefix = this.base.origin + this.base.pathname + "/image?";
    const visit = (items: typeof tokens): void => {
      for (const item of items) {
        if (item.type === "link_open") {
          item.attrSet("rel", "noreferrer noopener"); item.attrSet("target", "_blank");
          const href = item.attrGet("href");
          if (typeof href === "string" && href.startsWith(this.base.origin + this.base.pathname + "/?file=")) {
            const url = new URL(href); const entry = url.searchParams.get("file");
            if (entry) item.attrSet("data-chat-file", entry);
            item.attrSet("href", url.hash || "#");
          }
        } else if (item.type === "image") {
          const src = item.attrGet("src");
          if (typeof src === "string" && src.startsWith(imagePrefix)) item.attrSet("src", src.slice(this.base.origin.length));
          else if (typeof src !== "string" || !/^data:image\/(?:gif|png|jpeg|webp);base64,/iu.test(src)) {
            item.type = "text"; item.content = item.content ? `[图片不可用：${item.content}]` : "[图片不可用]";
            continue;
          }
          item.attrSet("loading", "lazy"); item.attrSet("decoding", "async");
        }
        if (item.children) visit(item.children);
      }
    };
    rewriteMarkdownFileLinks(tokens, path.join(task.cwd, "reply.md"), (file) => {
      const entry = this.fileEntry(task, file);
      if (!entry) return;
      const url = new URL(this.base); url.pathname += "/"; url.searchParams.set("file", entry); return url;
    }, (file) => this.imageUrl(file, task));
    visit(tokens);
    const html = markdown.renderer.render(tokens, markdown.options, env);
    const result = html.length <= (short ? 12_000 : 220_000)
      ? { html, truncated }
      : { html: `<p>${markdown.utils.escapeHtml(text.slice(0, short ? 4_000 : 24_000))}</p>`, truncated: true };
    if (this.rendered.size >= 48) this.rendered.delete(this.rendered.keys().next().value!);
    this.rendered.set(cacheKey, result); return result;
  }

  private connect(grant: Grant, page: string, response: ServerResponse): void {
    const current = this.streams.get(page);
    if (current && current.grant !== grant) throw new RequestError(409, "请重新打开工作台页面。");
    if (!current && this.streams.size >= 32) throw new RequestError(429, "实时连接已达到上限。");
    current?.response.end();
    this.headers(response);
    response.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    response.setHeader("X-Accel-Buffering", "no");
    response.flushHeaders();
    const stream: Stream = { grant, response, version: 0, generation: 0, catalogue: this.catalogue, heartbeat: Date.now() };
    this.streams.set(page, stream);
    response.once("close", () => { if (this.streams.get(page) === stream) this.streams.delete(page); });
    // Reconnects always reconcile with an authoritative snapshot; no per-token replay is needed.
    this.event(stream, "sync", {});
  }
  private poll(): void {
    if (!this.streams.size && !this.grants.size) return;
    try {
      const at = Date.now();
      if (at >= this.nextPrune) { this.nextPrune = at + 5_000; this.pruneGrants(); }
      if (!this.streams.size) return;
      if (at >= this.nextCatalogue) {
        this.nextCatalogue = at + 2_000;
        const next = hash(JSON.stringify(this.options.store.listAllSessions().filter((task) => this.eligible(task)).map((task) => this.describe(task))));
        if (this.catalogueHash !== next) { this.catalogueHash = next; this.catalogue++; }
      }
      const tails = new Map<string, unknown>();
      for (const stream of this.streams.values()) {
        if (stream.catalogue !== this.catalogue) {
          stream.catalogue = this.catalogue; this.event(stream, "tasks", {});
        }
        if (stream.task) {
          if (!tails.has(stream.task)) {
            const task = this.options.store.getSession(stream.task), head = task && this.eligible(task) ? this.head(task) : undefined;
            tails.set(stream.task, task && this.eligible(task) ? { task: this.describe(task), queued: this.options.store.countQueuedPrompts(task.localSessionId),
              turn: head ? this.turn(task, head) : null } : null);
          }
          const next = JSON.stringify(tails.get(stream.task));
          if (next !== stream.tail) {
            stream.tail = next;
            this.event(stream, "tail", { taskId: stream.task, generation: stream.generation, value: tails.get(stream.task) });
          }
        }
        if (at - stream.heartbeat > 15_000) {
          stream.heartbeat = at;
          this.event(stream, "heartbeat", {});
        }
      }
    } catch (error) { this.options.logger.warn({ error }, "Failed to refresh Workspace events."); }
  }
  private event(stream: Stream, kind: string, payload: object): void {
    if (stream.response.writableEnded) return;
    const packet = `id: ${++stream.version}\nevent: ${kind}\ndata: ${JSON.stringify(payload)}\n\n`;
    if (stream.response.writableLength > 256 * 1024) { stream.response.destroy(); return; }
    stream.response.write(packet);
  }
  private async submit(input: z.infer<typeof instruction>) {
    const task = this.task(input.task);
    const store = this.options.store;
    const fingerprint = hash(JSON.stringify(input));
    const previous = store.workspaceRequest(input.request);
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw new RequestError(409, "该请求标识已用于另一项操作。");
      return this.operation(input.request, previous);
    }
    if (task.status === "closed") throw new RequestError(409, "任务已归档，不能发送或停止。");
    if (!this.options.canSubmit()) throw new RequestError(503, "服务正在启动或重启，未提交此操作。");
    if (this.running.size >= 16) throw new RequestError(429, "当前请求较多，未提交此操作。");
    store.beginWorkspaceRequest(input.request, task.localSessionId, fingerprint);
    this.running.add(input.request);
    let ambiguous = input.action !== "send";
    try {
      if (input.action === "stop") {
        const result = await this.options.controller.controlStopTask(task.localSessionId, input.turn);
        store.updateWorkspaceRequest(input.request, result === "stale" ? "stale" : "accepted");
      } else if (input.action === "queue") {
        await this.options.controller.controlQueueTaskPrompt(task.localSessionId, input.text);
        store.updateWorkspaceRequest(input.request, "accepted");
      } else {
        await this.options.controller.controlSendTaskPrompt(task.localSessionId, input.text, {
          requestId: input.request,
          onPosting: () => { ambiguous = true; },
          onPosted: () => { store.updateWorkspaceRequest(input.request, "pending", true); },
        });
        store.updateWorkspaceRequest(input.request, "accepted");
      }
    } catch (error) {
      const message = displayRuntimeError(error instanceof Error ? error.message.slice(0, 1200) : "操作未完成。");
      store.updateWorkspaceRequest(input.request, ambiguous ? "unknown" : "failed", false, message);
    } finally { this.running.delete(input.request); }
    return this.operation(input.request, store.workspaceRequest(input.request)!);
  }
  private operation(request: string, record: NonNullable<ReturnType<StateStore["workspaceRequest"]>>) {
    return { status: record.status === "pending" && !this.running.has(request) ? "unknown" : record.status,
      posted: Boolean(record.posted), message: record.message ?? undefined };
  }
  private access(): WorkspaceAccess {
    const password = this.options.password(), owner = this.options.owner();
    if (!owner) return { mode: "disabled", hint: "尚未配置飞书所有者。" };
    if (password === undefined || password === DEFAULT_TERMINAL_PASSWORD) return { mode: "automatic", credentials: { owner } };
    if (!terminalPasswordSchema.safeParse(password).success) {
      return { mode: "disabled", hint: "工作台 / 终端密码配置无效，请在飞书 /settings → 高级中修改后安全重启。" };
    }
    return { mode: "password", credentials: { owner, secret: hash(password) } };
  }
  private checkPassword(request: IncomingMessage, password: string, secret: string, at: number): void {
    const address = request.socket.remoteAddress ?? "";
    while (this.failures.length && at - this.failures[0]!.at > 60_000) this.failures.shift();
    if (this.failures.length >= 60 || this.failures.filter((failure) => failure.address === address).length >= 6) {
      throw new RequestError(429, "尝试次数过多，请稍后再试。");
    }
    if (!timingSafeEqual(Buffer.from(hash(password)), Buffer.from(secret))) {
      this.failures.push({ address, at }); throw new RequestError(401, "工作台密码不正确。");
    }
  }
  private valid(grant: Grant | undefined): grant is Grant {
    if (!grant || grant.expires <= Date.now()) return false;
    const credentials = this.access().credentials;
    return credentials?.owner === grant.owner && credentials.secret === grant.secret;
  }
  private revoke(id: string): void {
    const grant = this.grants.get(id);
    this.grants.delete(id);
    grant?.abort.abort();
  }
  private pruneGrants(): void {
    for (const [id, grant] of this.grants) if (!this.valid(grant)) this.revoke(id);
    for (const stream of this.streams.values()) if (stream.grant.signal.aborted) {
      this.event(stream, "expired", {}); stream.response.end();
    }
  }
  private sessionId(request: IncomingMessage): string {
    return request.headers.cookie?.split(/;\s*/u).find((part) => part.startsWith(`${this.cookieName}=`))?.slice(this.cookieName.length + 1) ?? "";
  }
  private grant(request: IncomingMessage, origin: string): Grant | undefined {
    const grant = this.grants.get(this.sessionId(request));
    return this.valid(grant) && grant.origin === origin ? grant : undefined;
  }
  private cookie(value: string, age: number, origin: string): string {
    const servicePath = new URL(".", this.base).pathname;
    return `${this.cookieName}=${value}; Path=${servicePath}; HttpOnly; SameSite=Strict; Max-Age=${age}${origin.startsWith("https:") ? "; Secure" : ""}`;
  }
  private async body(request: IncomingMessage): Promise<unknown> {
    if (Number(request.headers["content-length"]) > 150_000) throw new RequestError(413, "请求内容过大。");
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
      const buffer = Buffer.from(chunk as Uint8Array); bytes += buffer.length;
      if (bytes > 150_000) { request.resume(); throw new RequestError(413, "请求内容过大。"); }
      chunks.push(buffer);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
    catch { throw new RequestError(400, "请求内容不是有效的 JSON。"); }
  }
  private headers(response: ServerResponse): void {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  }
  private json(response: ServerResponse, status: number, body: unknown): void {
    this.headers(response); response.statusCode = status;
    response.setHeader("Content-Type", "application/json; charset=utf-8"); response.end(JSON.stringify(body));
  }
}
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new RequestError(400, "工作台参数无效，请检查输入。");
  return parsed.data;
}
