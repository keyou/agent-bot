import path from "node:path";
import type { Logger } from "pino";
import type { AgentConfig } from "../config/schema.js";
import type {
  AcpInitializeResult,
  AcpPermissionRequestParams,
  AcpPromptResult,
  AcpSessionNewResult,
  AcpSessionUpdateParams,
  JsonValue,
} from "./acpTypes.js";
import { AcpProcessManager, type ManagedAcpProcess } from "./AcpProcessManager.js";
import { AcpRequestError, AcpRequestTimeoutError } from "./AcpJsonRpcConnection.js";

export interface RuntimeSession {
  localSessionId: string;
  agentName: string;
  cwd: string;
  acpSessionId: string;
  managed: ManagedAcpProcess;
  running: boolean;
  onDisconnect?: () => void;
  configOptions?: JsonValue;
  availableCommands?: JsonValue;
  onUpdate: (session: RuntimeSession, update: Record<string, JsonValue>) => void;
  onPermissionRequest: (session: RuntimeSession, params: AcpPermissionRequestParams) => Promise<JsonValue>;
}

export interface CreateRuntimeSessionInput {
  localSessionId: string;
  remoteSessionId?: string;
  forkFrom?: string;
  additionalDirectories?: string[];
  onDisconnect?: () => void;
  agentName: string;
  cwd: string;
  onUpdate: (session: RuntimeSession, update: Record<string, JsonValue>) => void;
  onPermissionRequest: (
    session: RuntimeSession,
    params: AcpPermissionRequestParams,
  ) => Promise<JsonValue>;
}

export class AcpSessionManager {
  private readonly sessions = new Map<string, RuntimeSession>();
  private readonly sessionsByAcpId = new Map<string, RuntimeSession>();
  private processStart?: Promise<ManagedAcpProcess>;
  private processVersion?: string;
  private handshake?: AcpInitializeResult;

  get features() {
    const capabilities = this.handshake?.agentCapabilities;
    const session = capabilities?.sessionCapabilities;
    const prompt = capabilities?.promptCapabilities;
    return {
      fork: isObject(session) && isObject(session.fork),
      resume: isObject(session) && isObject(session.resume),
      load: capabilities?.loadSession === true,
      directories: isObject(session) && isObject(session.additionalDirectories),
      image: isObject(prompt) && prompt.image === true,
    };
  }

  constructor(
    private readonly agentName: string,
    private readonly agent: AgentConfig,
    private readonly processManager: AcpProcessManager,
    private readonly logger: Logger,
  ) {}

  get(localSessionId: string): RuntimeSession | undefined {
    return this.sessions.get(localSessionId);
  }

  getProcessInfo(): { pid?: number; version?: string } {
    const pid = this.processManager.get(this.agentName)?.child.pid;
    if (!pid) return {};
    return {
      pid,
      ...(this.processVersion ? { version: this.processVersion } : {}),
    };
  }

  async prepareFork(remoteSessionId: string): Promise<void> {
    const managed = await this.process();
    const source = this.sessionsByAcpId.get(remoteSessionId);
    const capabilities = this.handshake?.agentCapabilities?.sessionCapabilities;
    if (!source || !this.features.fork || (!this.features.resume && !this.features.load)
      || !isObject(capabilities) || !isObject(capabilities.list)) return;
    // Some idle agents stop reading stdin. Probe before the non-idempotent fork, never retry it.
    const idle = () => this.sessions.size === 1 && this.sessionsByAcpId.get(remoteSessionId) === source
      && source.managed === managed && !source.running && managed.connection.idleMs >= 10_000;
    if (!idle()) return;
    try {
      await managed.connection.request("session/list", { cwd: source.cwd }, 2_500);
    } catch (error) {
      if (error instanceof AcpRequestError) return; // Any response confirms the connection is live.
      if (!(error instanceof AcpRequestTimeoutError) || !idle()) throw error;
      this.logger.warn({ agent: this.agentName }, "Reconnecting idle ACP agent before fork.");
      this.processManager.stop(this.agentName, true);
      await this.process();
    }
  }

  async create(input: CreateRuntimeSessionInput): Promise<RuntimeSession> {
    if (input.agentName !== this.agentName) throw new Error(`Unexpected agent: ${input.agentName}`);

    const cwd = path.resolve(input.cwd);
    const managed = await this.process();
    const connection = managed.connection;

    const id = input.forkFrom ?? input.remoteSessionId;
    const features = this.features;
    if (input.forkFrom !== undefined) {
      if (!features.fork) throw new Error("当前 ACP Agent 不支持创建分支。");
      if (!id || input.remoteSessionId) throw new Error("ACP 分支来源无效。");
      if (this.sessionsByAcpId.get(id)?.running) throw new Error("请等待当前轮次完成后再创建分支。");
    } else if (id && !features.resume && !features.load) {
      throw new Error("此 Agent 不支持恢复原会话。历史记录已保留，请新建任务。");
    }
    const method = input.forkFrom ? "session/fork"
      : id ? (features.resume ? "session/resume" : "session/load") : "session/new";
    const params = {
      cwd, mcpServers: [], ...(id ? { sessionId: id } : {}),
      ...(features.directories && input.additionalDirectories?.length ? { additionalDirectories: input.additionalDirectories } : {}),
    };
    const open = () => connection.request<Partial<AcpSessionNewResult>>(method, params, 60_000);
    let result;
    try {
      result = await open();
    } catch (error) {
      if (!(error instanceof AcpRequestError) || error.code !== -32000) throw error;
      // An advertised auth method does not imply that login is required. Never start an unsolicited OAuth flow.
      const methods = this.handshake?.authMethods ?? [];
      if (methods.length !== 1 || methods[0]?.type === "terminal") {
        throw new Error(`${this.agent.title} 尚未登录，请先在终端运行 ${this.agent.command} 完成登录，再重试。`, { cause: error });
      }
      await connection.request("authenticate", { methodId: methods[0]!.id }, 60_000);
      result = await open();
    }
    const sessionId = result?.sessionId ?? input.remoteSessionId;
    if (typeof sessionId !== "string" || !sessionId.trim() || sessionId === input.forkFrom
      || (input.remoteSessionId && sessionId !== input.remoteSessionId)) throw new Error("ACP 返回的会话 ID 无效。");
    if (this.sessionsByAcpId.has(sessionId)) throw new Error("此 ACP 会话已由其他任务使用。");

    const runtime: RuntimeSession = {
      localSessionId: input.localSessionId,
      agentName: input.agentName,
      cwd,
      acpSessionId: sessionId,
      managed,
      running: false,
      configOptions: result?.configOptions,
      onDisconnect: input.onDisconnect,
      onUpdate: input.onUpdate,
      onPermissionRequest: input.onPermissionRequest,
    };

    this.sessions.set(input.localSessionId, runtime);
    this.sessionsByAcpId.set(runtime.acpSessionId, runtime);
    return runtime;
  }

  async prompt(localSessionId: string, text: string, images: JsonValue[] = []): Promise<AcpPromptResult> {
    const session = this.requireSession(localSessionId);
    if (session.running) {
      throw new Error(`Session is already running: ${localSessionId}`);
    }

    session.running = true;
    try {
      return await session.managed.connection.request<AcpPromptResult>("session/prompt", {
        sessionId: session.acpSessionId,
        prompt: [...(text ? [{ type: "text", text }] : []), ...images],
      });
    } finally {
      session.running = false;
    }
  }

  cancel(localSessionId: string): void {
    const session = this.requireSession(localSessionId);
    session.managed.connection.notify("session/cancel", {
      sessionId: session.acpSessionId,
    });
  }

  async close(localSessionId: string): Promise<void> {
    const session = this.requireSession(localSessionId);
    try {
      const capabilities = this.handshake?.agentCapabilities?.sessionCapabilities;
      if (isObject(capabilities) && isObject(capabilities.close)) {
        await session.managed.connection.request("session/close", { sessionId: session.acpSessionId }, 1500);
      }
    } catch (error) {
      this.logger.debug({ error, localSessionId }, "Ignoring session/close failure.");
    }

    this.sessions.delete(localSessionId);
    this.sessionsByAcpId.delete(session.acpSessionId);
  }

  shutdown(): void {
    this.sessions.clear();
    this.sessionsByAcpId.clear();
    this.processStart = undefined;
    this.processVersion = undefined;
    this.handshake = undefined;
    this.processManager.stopAll();
  }

  async setConfigOption(localSessionId: string, configId: string, value: string): Promise<JsonValue> {
    const session = this.requireSession(localSessionId);
    const result = await session.managed.connection.request<JsonValue>("session/set_config_option", {
      sessionId: session.acpSessionId,
      configId,
      value,
    }, 30_000);

    if (isObject(result) && "configOptions" in result) {
      session.configOptions = result.configOptions;
    }

    return result;
  }

  private requireSession(localSessionId: string): RuntimeSession {
    const session = this.sessions.get(localSessionId);
    if (!session) {
      throw new Error(`Unknown runtime session: ${localSessionId}`);
    }
    return session;
  }

  private async process(): Promise<ManagedAcpProcess> {
    if (this.processStart) return this.processStart;
    const existing = this.processManager.get(this.agentName);
    if (existing) return existing;
    const start = this.startProcess();
    this.processStart = start;
    try {
      return await start;
    } finally {
      if (this.processStart === start) this.processStart = undefined;
    }
  }

  private async startProcess(): Promise<ManagedAcpProcess> {
    this.processVersion = undefined;
    const managed = this.processManager.start(this.agentName, this.agentName, this.agent);
    try {
      const connection = managed.connection;
      connection.on("close", () => {
        for (const [key, session] of this.sessions) {
          if (session.managed !== managed) continue;
          this.sessions.delete(key);
          this.sessionsByAcpId.delete(session.acpSessionId);
          session.onDisconnect?.();
        }
        this.handshake = undefined;
      });
      connection.registerHandler("session/request_permission", async (params) => {
        const permission = params as unknown as AcpPermissionRequestParams;
        const target = this.sessionsByAcpId.get(permission.sessionId);
        if (!target) throw new Error(`Unknown ACP session requesting permission: ${permission.sessionId}`);
        return target.onPermissionRequest(target, permission);
      });
      connection.on("notification", (method, params) => {
        if (method !== "session/update") return;
        const updateParams = params as unknown as AcpSessionUpdateParams;
        if (!updateParams || !isObject(updateParams.update)) return;
        const target = this.sessionsByAcpId.get(updateParams.sessionId);
        if (!target) {
          this.logger.debug({ sessionId: updateParams.sessionId }, "Ignoring update for unknown ACP session.");
          return;
        }
        this.applySessionUpdate(target, updateParams.update);
        target.onUpdate(target, updateParams.update);
      });
      const initializeResult = await connection.request<AcpInitializeResult>("initialize", {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: {
          name: "agent-bot",
          title: "Agent Bot",
          version: "0.1.0",
        },
      }, 30_000);
      if (initializeResult.protocolVersion !== undefined && initializeResult.protocolVersion !== 1) {
        throw new Error(`不支持的 ACP 协议版本：${initializeResult.protocolVersion}`);
      }
      this.handshake = initializeResult;
      const version = initializeResult.agentInfo?.version?.trim();
      if (version) this.processVersion = version;
      return managed;
    } catch (error) {
      this.processManager.stop(this.agentName);
      throw error;
    }
  }

  private applySessionUpdate(session: RuntimeSession, update: Record<string, JsonValue>): void {
    const updateType = update.sessionUpdate;
    if (updateType === "config_option_update" && "configOptions" in update) {
      session.configOptions = update.configOptions;
    }

    if (updateType === "available_commands_update" && "availableCommands" in update) {
      session.availableCommands = update.availableCommands;
    }
  }
}

function isObject(value: JsonValue | undefined): value is Record<string, JsonValue> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
