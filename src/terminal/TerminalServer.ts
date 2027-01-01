import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { remoteWorkspacePrincipal } from "../connection/RemoteRequestRegistry.js";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import type { LocalFileViewerServer, MountedViewerService } from "../local-files/LocalFileViewerServer.js";
import { directWorkspaceOrigin } from "../local-files/WorkspaceOrigin.js";
import { readWorkspaceAsset, WORKSPACE_LOGO, WORKSPACE_LOGO_NAME } from "../local-files/WorkspacePage.js";
import { resolveWorkspacePath, WorkspaceError } from "../local-files/WorkspaceFiles.js";
import path from "node:path";
import type { Logger } from "pino";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import type { CardAction } from "../feishu/types.js";
import { spawnTerminal, type TerminalProcess, type TerminalSpawner } from "./TerminalProcess.js";
import { terminalPage, TERMINAL_CSS, TERMINAL_SCRIPT } from "./TerminalPage.js";
import { TerminalLinks } from "./TerminalLinks.js";
import type { TerminalCommandState } from "./TerminalCommandTracker.js";

const AUTH_TTL = 5 * 60_000;
const IDLE_TTL = 30 * 60_000;
const DISCONNECT_TTL = 30 * 60_000;
const FOREGROUND_TTL = 90_000;
const COMMAND_START_GRACE = 1_000;
const MAX_TTL = 8 * 60 * 60_000;
const KEY = z.string().regex(/^[a-f0-9]{64}$/u);
const credentials = z.object({ requestId: z.string().regex(/^[a-f0-9]{32}$/u), browserKey: KEY });
const frame = z.discriminatedUnion("type", [
  credentials.extend({ type: z.literal("auth") }),
  z.object({ type: z.literal("input"), data: z.string().max(32_768) }),
  z.object({ type: z.literal("resize"), cols: z.number().int().min(2).max(500), rows: z.number().int().min(2).max(200) }),
  z.object({ type: z.literal("visibility"), foreground: z.boolean() }),
]);

export interface TerminalAuthorization {
  requestId: string; approvalToken: string; cwd: string; expiresAt: number;
}
export interface TerminalCardView extends TerminalAuthorization {
  contextKey: string; commandCardMessageId: string; shellStarted: boolean;
  terminalId: string; reopenToken: string; reopenUrl: string; recovery: boolean; state: "approved" | "running" | "closed";
  connected: boolean; message?: string;
}
export interface ActiveTerminal {
  terminalId: string; token: string; cwd: string;
  state: "starting" | "running" | "closing"; connected: boolean;
  active: boolean; foreground: boolean; command: TerminalCommandState;
}
export interface TerminalWorkspaceAccess {
  readonly owner: string;
  readonly expires: number;
  readonly signal: AbortSignal;
}
export interface TerminalServerOptions {
  stateDirectory: string;
  workspaceAccess?(request: IncomingMessage, origin: string): TerminalWorkspaceAccess | undefined;
  ownerId(): string | undefined;
  isOwner?(subject: string): boolean;
  canStart?(): boolean;
  canAcceptInput?(): boolean;
  readJob(jobId: string): Promise<{ cwd: string; contextKey: string; cardMessageId?: string }>;
  requestApproval(authorization: TerminalCardView): Promise<string | undefined>;
  updateCard?(messageId: string, view: TerminalCardView): Promise<void>;
  logger: Pick<Logger, "info" | "warn">;
  spawn?: TerminalSpawner;
  now?: () => number;
}
interface TerminalSession extends TerminalAuthorization {
  workspace?: TerminalWorkspaceAccess;
  onWorkspaceRevoked?: () => void;
  reopenToken: string;
  contextKey: string; commandCardMessageId: string;
  ownerId: string; keyHash: Buffer; createdAt: number; lastActivity: number;
  activeAccessId: string;
  state: "approved" | "running" | "closed";
  message?: string; cardId?: string; pty?: TerminalProcess; socket?: WebSocket;
  starting?: Promise<void>; output: string;
  attached?: boolean;
  disconnectedAt?: number;
  disconnectTimer?: NodeJS.Timeout;
  foregroundUntil?: number;
  lastSubmission?: number;
  approvalObserved?: boolean;
}
interface TerminalRecovery extends TerminalAuthorization {
  targetId: string; ownerId: string; keyHash: Buffer; cardId?: string;
  state: "approved" | "closed"; message?: string;
}

export class TerminalServer {
  private mount?: MountedViewerService;
  private readonly sockets = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024, perMessageDeflate: false });
  private readonly sessions = new Map<string, TerminalSession>();
  private readonly recoveries = new Map<string, TerminalRecovery>();
  private cardUpdates = Promise.resolve();
  private readonly requests: number[] = [];
  private readonly localAccess = new AbortController();
  private timer?: NodeJS.Timeout;
  private links?: TerminalLinks;
  private closed = false;
  private lastUpgradeWarning = -Infinity;
  private readonly now: () => number;
  private allowsDirectAccess: (request: IncomingMessage) => boolean = () => false;

  constructor(private readonly options: TerminalServerOptions) { this.now = options.now ?? Date.now; }

  async start(viewer: LocalFileViewerServer): Promise<string> {
    if (this.closed) throw new Error("Terminal server is closed.");
    if (this.mount) return this.mount.publicBaseUrl;
    this.allowsDirectAccess = request => viewer.allowsDirectAccess(request);
    fs.mkdirSync(this.options.stateDirectory, { recursive: true });
    const secretPath = path.join(this.options.stateDirectory, "secret");
    if (!fs.existsSync(secretPath)) fs.writeFileSync(secretPath, randomBytes(32), { flag: "wx", mode: 0o600 });
    const secret = fs.readFileSync(secretPath);
    if (secret.length !== 32) throw new Error("Invalid terminal link secret.");
    this.links = new TerminalLinks(path.join(this.options.stateDirectory, "open-links"), secret);
    this.mount = viewer.mountService("terminal", {
      handleRequest: (req, res) => {
        void this.handleRequest(req, res).catch((error: unknown) => {
          this.options.logger.warn({ error: error instanceof Error ? error.message : String(error) }, "Terminal HTTP request failed.");
          if (res.headersSent) res.destroy();
          else this.json(res, error instanceof WorkspaceError ? error.status : 400, { error: error instanceof Error ? error.message : "Terminal request failed." });
        });
      },
      handleUpgrade: (req, socket, head) => this.handleUpgrade(req, socket, head),
      close: () => this.close(),
    });
    this.timer = setInterval(() => this.sweep(), 30_000); this.timer.unref();
    return this.mount.publicBaseUrl;
  }

  private handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const origin = this.requestOrigin(req);
    if (this.closed || !origin || req.headers.origin !== origin || req.url !== `${this.basePath}/socket` || this.sockets.clients.size >= 20) {
      if (this.now() - this.lastUpgradeWarning >= 10_000) {
        this.lastUpgradeWarning = this.now();
        const base = this.mount && new URL(this.mount.publicBaseUrl);
        this.options.logger.warn({ stage: "upgrade", hostMatches: req.headers.host === base?.host,
          originMatches: req.headers.origin === base?.origin }, "Terminal WebSocket upgrade rejected.");
      }
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"); return;
    }
    this.sockets.handleUpgrade(req, socket, head, (ws) => this.connect(ws, req, origin));
  }

  createUrl(jobId: string): string | undefined {
    if (this.closed || !this.mount || !this.links || !this.options.ownerId() || !/^[a-f0-9-]{36}$/u.test(jobId)) return undefined;
    try { return `${this.mount.publicBaseUrl}/${this.links.create(jobId)}`; }
    catch (error) {
      this.options.logger.warn({ code: (error as NodeJS.ErrnoException).code }, "Failed to create terminal short link.");
      return undefined;
    }
  }

  createWorkspaceUrl(cwd: string, instance: string, request: IncomingMessage): string {
    if (this.closed || !this.mount || !this.links) throw new WorkspaceError("网页终端服务未启用。", 503);
    const origin = this.requestOrigin(request);
    if (!origin) throw new WorkspaceError("终端请求来源不受信任。", 403);
    const access = this.workspaceAccess(request, origin);
    if (!access) throw new WorkspaceError("请先登录工作台，再打开终端。", 401);
    this.validateWorkspaceDirectory(cwd);
    return origin + this.basePath + "/" + this.links.createWorkspace(cwd, access.owner, instance);
  }

  private validateWorkspaceDirectory(cwd: string): void {
    resolveWorkspacePath(cwd);
    if (!fs.statSync(cwd).isDirectory()) throw new Error("终端项目目录不存在。");
  }

  get activeCount(): number {
    return [...this.sessions.values()].filter((s) => s.pty || s.starting).length;
  }

  private commandState(session: TerminalSession): TerminalCommandState {
    if (session.state === "running") {
      try { return session.pty?.commandState?.() ?? { status: "unknown" }; }
      catch { /* A process may exit during inspection. */ }
    }
    return { status: "unknown" };
  }

  listActiveTerminals(): ActiveTerminal[] {
    return [...this.sessions.values()].filter((s) => s.pty || s.starting).map((s) => {
      const foreground = s.socket?.readyState === WebSocket.OPEN && (s.foregroundUntil ?? 0) > this.now();
      const command = this.commandState(s);
      return {
        terminalId: s.requestId, token: s.reopenToken, cwd: s.cwd,
        state: s.state === "closed" ? "closing" : s.pty ? "running" : "starting",
        connected: s.socket?.readyState === WebSocket.OPEN,
        active: s.state !== "closed" && (foreground || command.status === "running" || this.now() - s.lastActivity < 30_000),
        foreground, command,
      };
    });
  }

  listRestartBlockers(): ActiveTerminal[] {
    const now = this.now();
    return this.listActiveTerminals().filter(({ terminalId, state, command }) => {
      // A submitted line can reach the PTY before the Shell reports the command.
      const lastSubmission = this.sessions.get(terminalId)?.lastSubmission ?? -Infinity;
      return state !== "running" || command.status !== "idle" || now - lastSubmission < COMMAND_START_GRACE;
    });
  }

  async stopActiveTerminal(terminalId: string, userId: string): Promise<boolean> {
    const ownerId = this.options.ownerId();
    if (!ownerId || !(this.options.isOwner?.(userId) ?? userId === ownerId)) throw new Error("仅 AgentBot 所有者可结束终端。");
    const session = this.sessions.get(terminalId);
    if (!session || session.state === "closed" || (!session.pty && !session.starting)) return false;
    if (session.ownerId !== ownerId) throw new Error("终端所有者已变更，请刷新状态。");
    this.endSession(session, "所有者已从安全重启卡片结束终端");
    await this.cardUpdates;
    return true;
  }

  async resolveApproval(action: CardAction): Promise<string> {
    this.sweep();
    const id = String(action.value.requestId ?? "");
    const recovery = this.recoveries.get(id);
    const authorization = recovery ?? this.sessions.get(id);
    if (!authorization || !action.userId || !(this.options.isOwner?.(action.userId) ?? action.userId === this.options.ownerId()) || authorization.ownerId !== this.options.ownerId()
      || !authorization.cardId || action.messageId !== authorization.cardId
      || !equalText(authorization.approvalToken, String(action.value.token ?? ""))) throw new Error("终端授权无效或已过期。");
    const session = this.sessions.get(recovery?.targetId ?? id);
    if (!session) throw new Error("终端已结束或服务已重启，请从命令卡片创建新终端。");
    if (action.value.decision === "refresh") {
      this.publishCards(session); await this.cardUpdates; return "已刷新终端管理卡。";
    }
    if (action.value.decision === "close") {
      if (recovery && recovery.state !== "approved") this.closeRecovery(recovery, "恢复连接请求已取消");
      else this.disposeSession(session, "所有者已在飞书关闭终端");
      this.publishCards(session); await this.cardUpdates;
      return recovery?.state === "closed" && session.state !== "closed" ? "恢复连接请求已取消，原终端不受影响。" : "终端已关闭。";
    }
    throw new Error("请在工作台中连接终端；此卡片仅用于管理终端。");
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true; this.localAccess.abort(); clearInterval(this.timer);
    this.mount?.unmount();
    for (const s of this.sessions.values()) this.disposeSession(s, "AgentBot 正在关闭，终端已结束");
    for (const ws of this.sockets.clients) ws.terminate();
    await Promise.all([...this.sessions.values()].map((s) => s.starting?.catch(() => undefined)));
    await this.cardUpdates;
    this.sockets.close();
    this.mount = undefined;
  }

  private get basePath(): string { return this.mount?.basePath ?? ""; }
  private reopenUrl(session: TerminalSession): string {
    return `${this.mount!.publicBaseUrl}/${session.reopenToken}`;
  }
  private canReopen(session: TerminalSession): boolean {
    return session.state === "approved" || (session.state === "running" && Boolean(session.pty));
  }
  private markDisconnected(session: TerminalSession): void {
    if (session.state !== "running" || session.socket || session.disconnectedAt !== undefined) return;
    this.leaveForeground(session);
    session.disconnectedAt = this.now();
    const expire = () => {
      if (session.state !== "running" || session.socket || session.disconnectedAt === undefined) return;
      const remaining = DISCONNECT_TTL - (this.now() - session.disconnectedAt);
      if (remaining <= 0) this.disposeSession(session, "网页已断开 30 分钟，Shell 已自动关闭");
      else { session.disconnectTimer = setTimeout(expire, remaining); session.disconnectTimer.unref(); }
    };
    session.disconnectTimer = setTimeout(expire, DISCONNECT_TTL); session.disconnectTimer.unref();
  }
  private clearDisconnectTimer(session: TerminalSession): void {
    clearTimeout(session.disconnectTimer); session.disconnectTimer = undefined; session.disconnectedAt = undefined;
  }
  private leaveForeground(session: TerminalSession): void {
    if (session.foregroundUntil !== undefined) {
      session.lastActivity = Math.max(session.lastActivity, Math.min(this.now(), session.foregroundUntil));
      session.foregroundUntil = undefined;
    }
  }
  private resumeId(launch: string): string | undefined {
    if (!launch.startsWith(`${this.basePath}/`)) return undefined;
    const token = /^[/]([A-Za-z0-9_-]{8})$/u.exec(launch.slice(this.basePath.length));
    return token ? [...this.sessions.values()].find((session) => !this.links?.resolveWorkspace(token[1]!) && session.reopenToken === token[1])?.requestId : undefined;
  }
  private cardView(session: TerminalSession, recovery?: TerminalRecovery): TerminalCardView {
    const auth = recovery ?? session;
    const state = recovery?.state === "closed" ? "closed" : session.state;
    return { requestId: auth.requestId, approvalToken: auth.approvalToken, cwd: session.cwd,
      contextKey: session.contextKey, commandCardMessageId: session.commandCardMessageId, shellStarted: Boolean(session.pty),
      expiresAt: auth.expiresAt, terminalId: session.requestId, reopenToken: session.reopenToken, reopenUrl: this.reopenUrl(session), recovery: Boolean(recovery), state,
      connected: session.socket?.readyState === WebSocket.OPEN, message: recovery?.message ?? session.message };
  }
  private async publishManagementCard(session: TerminalSession, recovery?: TerminalRecovery): Promise<string | undefined> {
    try { return await this.options.requestApproval(this.cardView(session, recovery)); }
    catch (error) { this.options.logger.warn({ error, requestId: session.requestId }, "Failed to publish optional terminal management card."); }
  }
  private publishCards(session: TerminalSession): void {
    if (!this.options.updateCard || !this.mount) return;
    for (const auth of [session, ...[...this.recoveries.values()].filter((r) => r.targetId === session.requestId)]) {
      const cardId = auth.cardId; if (!cardId) continue;
      const view = this.cardView(session, "targetId" in auth ? auth : undefined);
      this.cardUpdates = this.cardUpdates.then(() => this.options.updateCard!(cardId, view)).catch(() => {
        this.options.logger.warn({ requestId: auth.requestId }, "Failed to update terminal management card.");
      });
    }
  }
  private closeRecovery(recovery: TerminalRecovery, message: string): void {
    recovery.state = "closed"; recovery.message = message;
  }
  private requestOrigin(req: IncomingMessage): string | undefined {
    if (!this.mount) return;
    return remoteWorkspacePrincipal(req)?.origin ?? (this.allowsDirectAccess(req) ? directWorkspaceOrigin(req) : undefined);
  }
  private workspaceAccess(req: IncomingMessage, origin: string): TerminalWorkspaceAccess | undefined {
    const access = this.options.workspaceAccess?.(req, origin) ?? (!this.options.workspaceAccess && this.allowsDirectAccess(req)
      ? { owner: this.options.ownerId(), expires: Infinity, signal: this.localAccess.signal } : undefined);
    if (!access || !access.owner || access.signal.aborted || access.expires <= this.now() || access.owner !== this.options.ownerId()) return;
    return { ...access, owner: access.owner };
  }
  private launchJob(launch: string): string | undefined {
    if (!launch.startsWith(`${this.basePath}/`)) return undefined;
    const token = /^[/]([A-Za-z0-9_-]{8})$/u.exec(launch.slice(this.basePath.length));
    return token ? this.links?.resolve(token[1]!) : undefined;
  }
  private launchWorkspace(launch: string) {
    if (!launch.startsWith(this.basePath + "/")) return undefined;
    const token = /^[/]([A-Za-z0-9_-]{8})$/u.exec(launch.slice(this.basePath.length));
    return token ? this.links?.resolveWorkspace(token[1]!) : undefined;
  }
  private access(value: unknown, request: IncomingMessage, origin: string): { authorization: TerminalSession | TerminalRecovery; session: TerminalSession } {
    const parsed = credentials.parse(value);
    this.sweep();
    const recovery = this.recoveries.get(parsed.requestId);
    const authorization = recovery ?? this.sessions.get(parsed.requestId);
    const session = this.sessions.get(recovery?.targetId ?? parsed.requestId);
    if (!authorization || !session || !timingSafeEqual(authorization.keyHash, hash(parsed.browserKey))
      || (!recovery && session.activeAccessId !== parsed.requestId)) throw new Error("终端凭证无效或已由其他网页恢复，请从原会话的终端管理卡重新打开。");
    if (session.workspace && this.workspaceAccess(request, origin)?.signal !== session.workspace.signal) {
      throw new WorkspaceError("工作台会话已失效，请重新登录工作台。", 401);
    }
    return { authorization, session };
  }
  private authenticated(value: unknown, request: IncomingMessage, origin: string): TerminalSession {
    const { authorization, session } = this.access(value, request, origin);
    if (authorization.state === "closed" || session.activeAccessId !== authorization.requestId) {
      throw new Error("终端尚未授权、已结束或已由其他网页恢复。");
    }
    return session;
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const origin = this.requestOrigin(req);
    if (!origin) { this.json(res, 403, { error: "Invalid Host." }); return; }
    const url = new URL(req.url ?? "/", origin);
    if (url.search || !url.pathname.startsWith(`${this.basePath}/`)) { this.json(res, 404, { error: "Not found." }); return; }
    const route = url.pathname.slice(this.basePath.length);
    this.sweep();
    if (!this.workspaceAccess(req, origin)) { this.json(res, 401, { error: "Workspace authorization required." }); return; }
    if (req.method === "GET" || req.method === "HEAD") {
      let body: string | Buffer | undefined; let type = "text/javascript; charset=utf-8";
      if (route === "/assets/terminal.js") body = TERMINAL_SCRIPT;
      else if (route === "/assets/terminal.css") { body = TERMINAL_CSS; type = "text/css"; }
      else if (route === "/assets/" + WORKSPACE_LOGO_NAME) { body = WORKSPACE_LOGO; type = "image/svg+xml"; }
      else if (route === "/assets/xterm.js" || route === "/assets/fit.js") body = readWorkspaceAsset(route.slice(1)).toString("utf8");
      else if (route === "/assets/xterm.css") {
        body = readWorkspaceAsset("assets/xterm.css").toString("utf8"); type = "text/css";
      } else {
        const resumeId = this.resumeId(url.pathname);
        const workspace = this.launchWorkspace(url.pathname);
        if (workspace && this.workspaceAccess(req, origin)?.owner !== workspace.ownerId) {
          this.json(res, 401, { error: "请先登录工作台，再打开终端。" }); return;
        }
        if (this.launchJob(url.pathname) || resumeId || workspace) {
          const session = resumeId ? this.sessions.get(resumeId) : undefined;
          const prefix = remoteWorkspacePrincipal(req)?.prefix;
          body = terminalPage(this.basePath, Boolean(resumeId), session?.state === "running" && Boolean(session.pty),
            Boolean(workspace),
            prefix ? { prefix, launchPath: url.pathname } : undefined);
          type = "text/html; charset=utf-8";
        }
      }
      this.headers(res, origin); res.statusCode = body === undefined ? 404 : 200; res.setHeader("Content-Type", type);
      res.end(req.method === "HEAD" ? undefined : body ?? "Not found."); return;
    }
    if (req.method !== "POST" || req.headers.origin !== origin || req.headers["content-type"] !== "application/json") {
      this.json(res, 403, { error: "Origin or request method rejected." }); return;
    }
    const data = await readJson(req);
    if (route === "/api/request") {
      const result = z.object({ launch: z.string().max(300), browserKey: KEY }).safeParse(data);
      if (!result.success) { this.json(res, 400, { error: "终端连接参数无效。" }); return; }
      const parsed = result.data;
      const now = this.now();
      const resumeId = this.resumeId(parsed.launch);
      const jobId = this.launchJob(parsed.launch);
      const workspace = this.launchWorkspace(parsed.launch);
      const workspaceAccess = this.workspaceAccess(req, origin);
      if (!workspaceAccess) throw new WorkspaceError("Workspace authorization required.", 401);
      const ownerId = this.options.ownerId();
      if (workspace && workspaceAccess?.owner !== workspace.ownerId) throw new WorkspaceError("请先登录工作台，再打开终端。", 401);
      const existing = resumeId ? this.sessions.get(resumeId) : undefined;
      if (resumeId && (!existing || !this.canReopen(existing) || existing.ownerId !== ownerId)) {
        throw new Error("原终端尚未授权、已结束或服务已重启；请从原命令卡片创建新终端。");
      }
      // A live Shell's recovery link grants reattachment, never a new Shell.
      const resumeRunning = existing?.state === "running" && Boolean(existing.pty) && existing.ownerId === ownerId;
      if ((!jobId && !resumeId && !workspace) || !ownerId) throw new Error("终端链接无效，或本机 Profile 尚未就绪。");
      if (workspace) this.validateWorkspaceDirectory(workspace.cwd);
      if (!existing || existing.state === "approved") this.assertCanStart();
      while (this.requests[0] !== undefined && this.requests[0] < now - 3600_000) this.requests.shift();
      if (this.requests.length >= 20 || (!workspace && !resumeRunning && this.requests.length > 0 && now - this.requests.at(-1)! < 10_000)
        || (!existing && [...this.sessions.values()].filter((s) => s.state !== "closed").length >= 3)) {
        this.json(res, 429, { error: "终端请求过于频繁或已达 3 个会话上限，请稍后重试。" }); return;
      }
      this.requests.push(now);
      if (existing) {
        const recovery: TerminalRecovery = { requestId: randomBytes(16).toString("hex"), targetId: existing.requestId, ownerId,
          keyHash: hash(parsed.browserKey), approvalToken: randomBytes(32).toString("hex"),
          cwd: existing.cwd, expiresAt: now + AUTH_TTL, state: "approved" };
        this.recoveries.set(recovery.requestId, recovery);
        try {
          if (existing.cardId) recovery.cardId = await this.publishManagementCard(existing, recovery);
          if (!this.canReopen(existing) || existing.ownerId !== this.options.ownerId() || existing.workspace?.signal !== workspaceAccess.signal) {
            throw new Error("终端已结束或连接设置已变化，请重新连接。");
          }
          if (existing.state === "approved") { this.assertCanStart(); existing.expiresAt = this.now() + AUTH_TTL; }
        } catch (error) { this.closeRecovery(recovery, "恢复连接未完成，原终端不受影响"); this.publishCards(existing); throw error; }
        for (const other of this.recoveries.values()) {
          if (other !== recovery && other.targetId === existing.requestId && other.state !== "closed") this.closeRecovery(other, "已由另一网页恢复连接");
        }
        existing.activeAccessId = recovery.requestId;
        existing.socket?.close(1000, "Reconnected from another page"); existing.socket = undefined;
        this.markDisconnected(existing);
        this.publishCards(existing);
        this.json(res, 200, { requestId: recovery.requestId }); return;
      }
      const job = workspace ? { cwd: workspace.cwd, contextKey: "open_id:" + ownerId, cardMessageId: "" } : await this.options.readJob(jobId!);
      this.assertCanStart();
      if (!job.contextKey?.trim()) throw new Error("原始会话信息尚未就绪。");
      const requestId = randomBytes(16).toString("hex");
      const session: TerminalSession = { requestId, reopenToken: workspace?.token ?? this.links!.createRecovery(), activeAccessId: requestId, ownerId, cwd: job.cwd, workspace: workspaceAccess, keyHash: hash(parsed.browserKey),
        contextKey: job.contextKey, commandCardMessageId: job.cardMessageId ?? "",
        approvalToken: randomBytes(32).toString("hex"),
        createdAt: now, lastActivity: now, expiresAt: now + AUTH_TTL, state: "approved", output: "" };
      this.sessions.set(requestId, session);
      if (workspaceAccess) {
        session.onWorkspaceRevoked = () => this.disposeSession(session, "工作台会话已失效，终端已关闭。");
        workspaceAccess.signal.addEventListener("abort", session.onWorkspaceRevoked, { once: true });
      }
      if (!workspace && job.cardMessageId) session.cardId = await this.publishManagementCard(session);
      this.json(res, 200, { requestId }); return;
    }
    if (route !== "/api/status" && route !== "/api/close") { this.json(res, 404, { error: "Not found." }); return; }
    const { authorization, session } = this.access(data, req, origin);
    if ("targetId" in authorization && authorization.state !== "approved") {
      if (route === "/api/close") { this.closeRecovery(authorization, "恢复连接请求已取消"); this.publishCards(session); }
      this.json(res, 200, { state: authorization.state, message: authorization.message }); return;
    }
    if (route === "/api/status" && session.state === "approved" && !session.approvalObserved) {
      session.approvalObserved = true;
      this.options.logger.info({ requestId: session.requestId }, "Terminal approval observed by browser.");
    }
    if (route === "/api/close") {
      if (session.workspace) this.endSession(session, "终端已关闭");
      else this.disposeSession(session, "终端已关闭");
    }
    const commandStatus = route === "/api/status" && session.workspace && session.state === "running"
      ? this.commandState(session).status : undefined;
    this.json(res, 200, { state: session.state, message: session.message, commandStatus });
  }

  private connect(ws: WebSocket, request: IncomingMessage, origin: string): void {
    let session: TerminalSession | undefined; let authenticating = false; let accessId: string | undefined;
    const timeout = setTimeout(() => {
      this.options.logger.warn({ stage: "auth_timeout" }, "Terminal WebSocket authentication timed out.");
      this.send(ws, { type: "error", stage: "auth", message: "终端连接鉴权超时，请重新连接。" });
      ws.close(1008, "Authentication required");
    }, 5000); timeout.unref();
    ws.on("error", () => ws.terminate());
    ws.on("close", () => {
      clearTimeout(timeout);
      if (session?.socket === ws) { session.socket = undefined; this.markDisconnected(session); this.publishCards(session); }
    });
    ws.on("message", (data, binary) => {
      let stage = "protocol";
      let requestId: string | undefined;
      void (async () => {
        if (binary) throw new Error("Binary input rejected.");
        let parsed: unknown;
        try { parsed = JSON.parse(data.toString()) as unknown; } catch { throw new Error("Invalid terminal JSON frame."); }
        const value = frame.parse(parsed);
        if (!session) {
          stage = "auth";
          if (authenticating || value.type !== "auth") throw new Error("Authentication required.");
          authenticating = true; const target = this.authenticated(value, request, origin);
          if (target.state !== "approved" && target.state !== "running") throw new Error("终端尚未授权或已结束。");
          requestId = target.requestId;
          clearTimeout(timeout);
          this.options.logger.info({ requestId }, "Terminal WebSocket authenticated.");
          stage = "spawn";
          await this.ensureProcess(target);
          if (ws.readyState !== WebSocket.OPEN) return;
          if (target.activeAccessId !== value.requestId) throw new Error("终端已由其他网页恢复。");
          if (target.workspace && this.workspaceAccess(request, origin)?.signal !== target.workspace.signal) this.disposeSession(target, "工作台会话已失效，终端已关闭。");
          if (target.state !== "running") throw new Error(target.message ?? "终端已结束。");
          target.socket?.close(1000, "Reconnected from another page");
          session = target; session.socket = ws; accessId = value.requestId; clearTimeout(timeout);
          this.clearDisconnectTimer(session);
          session.lastActivity = this.now();
          session.foregroundUntil = undefined;
          // Only the first attachment may answer buffered Shell startup queries.
          this.send(ws, { type: "ready", cwd: session.cwd, output: session.output, replay: session.attached === true });
          session.attached = true;
          this.publishCards(session);
          return;
        }
        if (session.workspace && this.workspaceAccess(request, origin)?.signal !== session.workspace.signal) this.disposeSession(session, "工作台会话已失效，终端已关闭。");
        if (session.state !== "running" || session.socket !== ws || session.activeAccessId !== accessId) throw new Error("Terminal is closed.");
        if (value.type === "input") {
          if (this.options.canAcceptInput?.() === false) throw new Error("AgentBot 正在重启或关闭，暂时无法输入命令");
          session.lastActivity = this.now();
          if (/[\r\n]/u.test(value.data)) session.lastSubmission = session.lastActivity;
          session.pty?.write(value.data);
        }
        else if (value.type === "resize") session.pty?.resize(value.cols, value.rows);
        else if (value.type === "visibility") {
          if (value.foreground) session.foregroundUntil = this.now() + FOREGROUND_TTL;
          else this.leaveForeground(session);
        }
        else throw new Error("Already authenticated.");
      })().catch((error: unknown) => {
        clearTimeout(timeout);
        this.options.logger.warn({ requestId, stage }, "Terminal WebSocket request failed.");
        this.send(ws, { type: "error", stage, message: error instanceof Error ? error.message : "Terminal error" });
        ws.close(1008, "Terminal request rejected");
      });
    });
  }

  private async ensureProcess(session: TerminalSession): Promise<void> {
    if (session.pty) return;
    if (session.starting) return session.starting;
    this.assertCanStart();
    if (session.workspace) this.validateWorkspaceDirectory(session.cwd);
    const starting = (async () => {
      const pty = await (this.options.spawn ?? spawnTerminal)(session.cwd, 100, 30);
      session.pty = pty;
      pty.onExit(({ exitCode }) => { session.pty = undefined; this.disposeSession(session, `Shell 已退出（${exitCode}）`); });
      if (this.closed || this.options.canStart?.() === false || session.state === "closed"
        || session.ownerId !== this.options.ownerId() || this.now() >= session.expiresAt
        || session.workspace?.signal.aborted || this.now() >= (session.workspace?.expires ?? Infinity)) {
        this.disposeSession(session, "服务正在重启或授权已失效", true); pty.kill(); return;
      }
      session.state = "running"; session.lastActivity = this.now();
      this.markDisconnected(session);
      pty.onData((data) => {
        if (session.state !== "running") return;
        session.lastActivity = this.now();
        session.output = (session.output + data).slice(-256 * 1024);
        if (session.socket) this.send(session.socket, { type: "data", data });
      });
      this.options.logger.info({ requestId: session.requestId }, "Interactive terminal started.");
    })();
    session.starting = starting;
    try { await starting; } catch (error) { this.disposeSession(session, "终端启动失败"); throw error; }
    finally { session.starting = undefined; }
  }
  private assertCanStart(): void {
    if (this.closed || this.options.canStart?.() === false) throw new Error("AgentBot 正在重启或关闭，暂时无法打开终端");
  }

  private sweep(): void {
    const now = this.now();
    for (const recovery of this.recoveries.values()) {
      const target = this.sessions.get(recovery.targetId);
      if (!target || (recovery.state === "closed" && now >= recovery.expiresAt + AUTH_TTL)) this.recoveries.delete(recovery.requestId);
    }
    for (const s of this.sessions.values()) {
      if (s.ownerId !== this.options.ownerId()
        || now - s.createdAt >= MAX_TTL || s.workspace?.signal.aborted || now >= (s.workspace?.expires ?? Infinity)
        || (s.state !== "running" && s.state !== "closed" && now >= s.expiresAt)) {
        this.disposeSession(s, "终端已超时或授权已失效，请重新连接");
      }
      if (s.state === "running" && s.disconnectedAt !== undefined && now - s.disconnectedAt >= DISCONNECT_TTL) {
        this.disposeSession(s, "网页已断开 30 分钟，Shell 已自动关闭");
      }
      if (s.state === "running" && now - Math.max(s.lastActivity, s.foregroundUntil ?? 0) >= IDLE_TTL) {
        this.disposeSession(s, "连续 30 分钟无输入或输出，Shell 已自动关闭");
      }
      if (s.state === "closed" && !s.pty && !s.starting && now - s.lastActivity >= AUTH_TTL) this.sessions.delete(s.requestId);
    }
  }
  private endSession(session: TerminalSession, message: string): void {
    if (session.state === "closed") return;
    // Keep the PTY as a restart blocker until its exit callback runs.
    session.pty?.kill();
    this.disposeSession(session, message, true);
  }

  private disposeSession(s: TerminalSession, message: string, waitForExit = false): void {
    if (s.state === "closed") return;
    this.clearDisconnectTimer(s);
    if (s.onWorkspaceRevoked) s.workspace?.signal.removeEventListener("abort", s.onWorkspaceRevoked);
    s.state = "closed"; s.message = message; s.lastActivity = this.now();
    const pty = s.pty; if (!waitForExit) s.pty = undefined;
    if (s.socket) {
      this.send(s.socket, { type: "exit", message, clear: s.workspace?.signal.aborted || undefined });
      s.socket.close(); s.socket = undefined;
    }
    try { if (!waitForExit) pty?.kill(); } catch (error) { this.options.logger.warn({ error, requestId: s.requestId }, "Failed to close terminal process."); }
    s.output = "";
    for (const recovery of this.recoveries.values()) {
      if (recovery.targetId === s.requestId) this.closeRecovery(recovery, message);
    }
    this.publishCards(s);
  }
  private send(ws: WebSocket, value: unknown): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (ws.bufferedAmount > 1024 * 1024) { ws.close(1013, "Slow consumer"); return; }
    ws.send(JSON.stringify(value));
  }
  private headers(res: ServerResponse, origin = this.mount?.publicOrigin): void {
    res.setHeader("Cache-Control", "no-store"); res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff"); res.setHeader("X-Frame-Options", "SAMEORIGIN");
    const socketOrigin = origin?.replace(/^http/u, "ws") ?? "";
    res.setHeader("Content-Security-Policy", `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; connect-src 'self' ${socketOrigin}; font-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'`);
  }
  private json(res: ServerResponse, status: number, value: unknown): void {
    this.headers(res); res.statusCode = status; res.setHeader("Content-Type", "application/json; charset=utf-8"); res.end(JSON.stringify(value));
  }
}

function hash(value: string): Buffer { return createHash("sha256").update(value).digest(); }
function equalText(a: string, b: string): boolean { return timingSafeEqual(hash(a), hash(b)); }
async function readJson(req: IncomingMessage): Promise<unknown> {
  let body = "";
  for await (const chunk of req) {
    body += String(chunk); if (Buffer.byteLength(body) > 8192) throw new Error("Request too large.");
  }
  try { return JSON.parse(body) as unknown; }
  catch { throw new Error("Invalid JSON request."); }
}
