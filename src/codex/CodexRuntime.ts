import { existsSync, statSync } from "node:fs";
import { z } from "zod";
import { skillReferenceSchema, validateSkills, type RuntimeSkills } from "../runtime/skills.js";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Logger } from "pino";
import { AppServerQuota } from "./SubscriptionQuota.js";
import { predictionCatalog, sampleTraeDraft, type DraftUsageObserver } from "./DraftPrediction.js";
import { modelContextMetadata, modelWithContext } from "../runtime/ModelContext.js";
import type {
  AgentRuntime,
  AgentProcessInfo,
  ApprovalDecision,
  ApprovalRequest,
  CreateRuntimeSessionInput,
  ConversationTurn,
  ForkRuntimeSessionInput,
  RevertRuntimeSessionInput,
  ModelOption,
  ModelListResult,
  ModelProviderOption,
  ModelQueueStatus,
  PermissionMode,
  RemoteHistoryPage,
  RemoteSessionActivity,
  RemoteSessionMetrics,
  RemoteSessionPage,
  RemoteSessionSummary,
  RemoteTurnPage,
  RemoteTurnDetails,
  ResumeRuntimeSessionInput,
  RuntimeGoal,
  RuntimeGoalUpdate,
  RuntimeEvent,
  RuntimeExecutionSettings,
  RuntimePrompt,
  RuntimeReleaseResult,
  RuntimeSession,
  RuntimeSessionMetadata,
  RuntimeSettingsReplacement,
} from "../runtime/types.js";
import { appendGeneratedImageMarkdown } from "../utils/generatedImageMarkdown.js";
import { normalizeTaskTitle } from "../utils/taskTitle.js";
import { isResponseContinuationError } from "../runtime/responseErrors.js";
import { TurnNotSubmittedError } from "../runtime/submissionErrors.js";
import { AppServerRequestError } from "./AppServerConnection.js";
import { workspaceSandboxFromConfig, workspaceSandboxFromResponse, type TurnSandboxPolicy, type WorkspaceSandboxPolicy } from "./AppServerPermissions.js";
import { formatCodexError, mapCodexNotification, type MappedCodexNotification } from "./CodexEventMapper.js";
import { ModelOutputRate } from "./ModelOutputRate.js";
import { SubagentTracker } from "./SubagentTracker.js";
import { CodexLocalActivityDetector } from "./CodexLocalActivityDetector.js";
import { hasCompletedTraePlanEntry } from "./TraePlanEntry.js";
import { TraeTaskPlan } from "./TraeTaskPlan.js";
import { readTaskNotifications } from "./TraeTaskNotification.js";
import { TASK_NOTIFICATION_ACTIVITY_PREFIX } from "../runtime/types.js";
import { detectProjectlessWorkspace } from "./ProjectlessWorkspace.js";
import { threadWriterLockPath } from "./ThreadWriterProcess.js";
import { assertProviderSettingsApplied, PROVIDER_SWITCH_BUSY, PROVIDER_SWITCH_EMPTY, ProviderSwitchError, providerSwitchFailure } from "./ProviderSwitch.js";
import { fetchProviderModels, type ProviderModelConfig } from "./ProviderModels.js";
import { CodexProviderProxy, type ProviderRoute } from "./CodexProviderProxy.js";
import { agentMessageRepairs } from "./AgentMessageHistory.js";
import { hasProviderSummary, indexedRolloutStorageBytes, rolloutHistoryStorageBytes } from "./RolloutStorage.js";

const WINDOWS_SCREENSHOT_DEVELOPER_INSTRUCTIONS = [
  "When capturing any screenshot on Windows, use one fresh process and make it Per-Monitor DPI Aware V2 before loading System.Windows.Forms, System.Drawing, or UI Automation, and before calling any screen, window, or bounds API.",
  "Call user32!SetProcessDpiAwarenessContext((IntPtr)-4) in that same process and verify that it succeeded or that the process is already PMv2 before continuing.",
  "For a full monitor or desktop, query the physical monitor or virtual-desktop bounds only after PMv2 is active.",
  "For a specific window, obtain its HWND after PMv2 is active and use DwmGetWindowAttribute with DWMWA_EXTENDED_FRAME_BOUNDS (9) for the physical visible window bounds; use GetWindowRect only as a fallback after PMv2 is active.",
  "Never crop a window with DPI-virtualized coordinates from an unaware process or with UI Automation BoundingRectangle coordinates.",
  "Call Graphics.CopyFromScreen with those physical coordinates and validate that the saved bitmap dimensions exactly equal the selected physical capture bounds.",
].join(" ");

const SESSION_REQUEST_TIMEOUT_MS = 60_000;
const CONTROL_REQUEST_TIMEOUT_MS = 10_000;
const USER_STOP_CONTEXT = [
  "<turn_aborted>",
  "用户已主动取消刚才这一轮的任务。除非用户明确要求继续，否则不要恢复或继续执行该轮未完成的工作。",
  "请以用户接下来的消息为准。此前的操作可能已部分执行，不要假设本地改动已撤销。",
  "</turn_aborted>",
].join("\n");
const MODEL_CATALOG_TTL_MS = 30_000;
const SYNC_REQUEST_TIMEOUT_MS = 5_000;
const FORK_SOURCE_TURN_PAGE_SIZE = 20;
const FORK_SOURCE_REQUEST_TIMEOUT_MS = 15_000;
const USER_RESUMABLE_THREAD_SOURCE_KINDS = ["cli", "vscode", "exec", "appServer"] as const;
const WORKSPACE_THREAD_SOURCE_KINDS = [...USER_RESUMABLE_THREAD_SOURCE_KINDS, "subAgent", "subAgentReview",
  "subAgentCompact", "subAgentThreadSpawn", "subAgentOther", "unknown"];
const BUILT_IN_CODEX_PROVIDER_ID = "openai";
const BUILT_IN_TRAEX_PROVIDER_ID = "trae";
// A timed-out fork keeps running in App Server and can create an orphan thread.
// Wait for its response; connection closure still rejects the request.
const FORK_REQUEST_TIMEOUT_MS = 0;

export interface AppServerClient {
  request<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T>;
  notify(method: string, params?: unknown): void;
  registerRequestHandler(
    method: string,
    handler: (params: unknown, id: string | number, method: string) => Promise<unknown>,
  ): void;
  onNotification(listener: (method: string, params: unknown) => void): () => void;
}

export interface AppServerClientProvider {
  getClient(): Promise<AppServerClient>;
  getAgentFamily?(): "codex" | "traex" | undefined;
  getProcessInfo?(): AgentProcessInfo;
  getCodexHome?(): string;
  getEnvironmentVariable?(name: string): string | undefined;
  onDisconnect?(listener: (error: Error) => void): () => void;
  release?(): Promise<void>;
  close(): void;
}

interface CodexSession extends RuntimeSession {
  runtimeWorkspaceRoots?: string[];
  activeTurnStartedAt?: number;
  outputRate: ModelOutputRate;
  modelQueue?: ModelQueueStatus;
  providerQueues?: Map<symbol, ModelQueueStatus>;
  terminalTurnIds: Set<string>;
  ignoredTurnIds: Set<string>;
  deferredTurnStart?: Extract<MappedCodexNotification, { kind: "turn_started" }>;
  startingTurn?: boolean;
  modeChangeRequestIds: Set<string>;
  planContinuationTurnId?: string;
  userStopTurnId?: string;
  traeTaskPlan?: TraeTaskPlan;
  responseFailureTurnId?: string;
  finalText: string;
  generatedImagePaths: string[];
  messagePhases: Map<string, "commentary" | "final_answer">;
  unphasedMessages: Map<string, string>;
  unphasedFinalMessageId?: string;
  needsResume: boolean;
  workspaceSandboxPolicy?: WorkspaceSandboxPolicy;
  settingsRecoveryError?: string;
  rolloutPath?: string;
  historyMode?: "legacy" | "paginated";
  turnCount?: number;
  knownTurnIds: Set<string>;
}

interface PendingApproval {
  sessionId: string;
  turnId: string;
  resolve: (value: { decision: ApprovalDecision }) => void;
}

interface PendingModeChange {
  sessionId: string;
  turnId: string;
  requestId: string;
  targetMode: "plan" | "default";
  sourceToolCallId?: string;
  responding: boolean;
  decision?: ApprovalDecision;
  automatic?: boolean;
  continued?: boolean;
  terminalEvent?: Extract<RuntimeEvent, { type: "turn_completed" }>;
}

export class CodexRuntime implements AgentRuntime {
  readonly kind = "codex" as const;
  private readonly sessions = new Map<string, CodexSession>();
  private readonly providerProxy = new CodexProviderProxy();
  private readonly providerRoutes = new Map<string, ProviderRoute>();
  private readonly subagents = new Map<string, SubagentTracker>();
  private readonly backgroundThreads = new Map<string, AbortController>();
  private readonly listeners = new Set<(event: RuntimeEvent) => void>();
  private readonly approvals = new Map<string, PendingApproval>();
  private readonly modeChanges = new Map<string, PendingModeChange>();
  private attachedClient?: AppServerClient;
  private modelCatalog?: { client: AppServerClient; expiresAt: number; result: Promise<ModelOption[]> };
  private readonly quota = new AppServerQuota();
  private released = false;
  private unsubscribe?: () => void;
  private readonly unsubscribeDisconnect?: () => void;
  private readonly sessionSyncs = new Map<string, Promise<RuntimeSession>>();
  private readonly sessionOperations = new Map<string, Promise<unknown>>();
  private readonly localActivityDetector?: CodexLocalActivityDetector;
  private readonly codexHome?: string;
  private releaseInFlight?: Promise<RuntimeReleaseResult>;

  constructor(
    private readonly provider: AppServerClientProvider,
    private readonly logger: Logger,
  ) {
    this.codexHome = provider.getAgentFamily?.() === "traex" ? undefined : provider.getCodexHome?.();
    if (this.codexHome) this.localActivityDetector = new CodexLocalActivityDetector(this.codexHome);
    this.unsubscribeDisconnect = provider.onDisconnect?.((error) => this.handleDisconnect(error));
  }

  getSession(localSessionId: string): RuntimeSession | undefined {
    return this.sessions.get(localSessionId);
  }

  forgetSession(localSessionId: string): void {
    this.commitRoute(localSessionId, undefined);
    this.subagents.get(localSessionId)?.dispose();
    this.subagents.delete(localSessionId);
    this.sessions.delete(localSessionId);
  }

  getProcessInfo(): AgentProcessInfo {
    return this.provider.getProcessInfo?.() ?? {};
  }

  getThreadWriterLockPath(remoteSessionId: string): string | undefined {
    return this.codexHome ? threadWriterLockPath(this.codexHome, remoteSessionId) : undefined;
  }

  invalidateWriterCheck(remoteSessionId: string): void {
    this.localActivityDetector?.invalidateWriterCheck(remoteSessionId);
  }

  getAgentFamily() {
    return this.provider.getAgentFamily?.();
  }

  ownsThreadWriter(localSessionId: string, remoteSessionId: string) {
    const session = this.sessions.get(localSessionId);
    return Boolean(session && session.remoteSessionId === remoteSessionId && !session.needsResume && this.attachedClient);
  }

  async releaseThreadWriter(localSessionId: string, remoteSessionId: string): Promise<void> {
    await this.runSessionOperation(localSessionId, async () => {
      const session = this.sessions.get(localSessionId);
      const client = this.attachedClient;
      if (this.getAgentFamily() !== "codex" || !client || !session || session.ephemeral
        || !this.ownsThreadWriter(localSessionId, remoteSessionId)) {
        throw new Error("Agent Bot 未持有此 Codex 会话，请刷新后重试。");
      }
      if (session.activeTurnId || this.subagents.get(localSessionId)?.waiting) throw new Error("请等待任务空闲后再释放会话。");
      let requested = false;
      try {
        await this.detachThread(client, session, "release", () => { requested = true; });
      } finally {
        // Even a timed-out unsubscribe can complete later. Never reuse that writer for a new turn.
        if (requested && this.sessions.get(localSessionId) === session) {
          this.forgetSession(localSessionId);
          this.invalidateWriterCheck(remoteSessionId);
        }
      }
    });
  }

  async createSession(input: CreateRuntimeSessionInput): Promise<RuntimeSession> {
    return this.runSessionOperation(input.localSessionId, () => this.createSessionNow(input));
  }

  // Internal work shares this Agent's process, but never enters the user session/event stream.
  async openReadOnlyThread(input: {
    cwd: string;
    model?: string;
    modelProvider?: string;
    developerInstructions: string;
  }, options?: { textOnly: true; effort?: string; signal: AbortSignal }) {
    const client = await this.client();
    const config: Record<string, unknown> = { web_search: "disabled" };
    const prediction = options?.textOnly;
    const traePrediction = prediction && this.getAgentFamily() === "traex";
    if (prediction) {
      const features = { shell_tool: false, unified_exec: false, apps: false, plugins: false, hooks: false,
        multi_agent: false, computer_use: false, image_generation: false, code_mode: false };
      config.features = features;
      if (!traePrediction) {
        if (this.getAgentFamily() !== "codex" || !input.model) throw new Error("Unsupported prediction agent");
        const servers = (await this.readConfig()).mcp_servers;
        if (isRecord(servers)) config.mcp_servers = Object.fromEntries(Object.keys(servers).map(name => [name, { enabled: false }]));
        options.signal.throwIfAborted();
        config.model_catalog_json = await predictionCatalog(input.cwd, input.model);
        Object.assign(features, { view_image:false, code_mode_only:false, deferred_executor:false, request_permissions_tool:false,
          send_message_to_user_async:false, sleep_tool:false, current_time_reminder:false, token_budget:false, goals:false });
        config.tools = { view_image:false, update_plan:{enabled:false}, experimental_request_user_input:{enabled:false} };
        config.agents = {enabled:false};
        config.skills = {enabled:false};
      }
      options.signal.throwIfAborted();
    }
    const response = await client.request<ThreadResponse>("thread/start", {
      ...input,
      ...(prediction ? { environments:[], selectedCapabilityRoots:[], dynamicTools:[],
        baseInstructions:"Only suggest or complete the user's next message. Never perform actions or invoke tools." } : {}),
      ephemeral: true,
      sandbox: "read-only",
      approvalPolicy: "never",
      config,
    }, SESSION_REQUEST_TIMEOUT_MS);
    const { thread } = response;
    const threadId = thread.id;
    if (!threadId || this.attachedClient !== client || this.backgroundThreads.has(threadId)
      || [...this.sessions.values()].some(session => session.remoteSessionId === threadId)) {
      throw new Error("Invalid background thread.");
    }
    try {
      options?.signal.throwIfAborted();
      if (thread.ephemeral !== true) throw new Error("App Server did not confirm an ephemeral thread.");
      if (options?.textOnly) assertProviderSettingsApplied(response, input);
    } catch (error) {
      await this.unsubscribeThread(client, threadId);
      throw error;
    }
    const controller = new AbortController();
    const { signal } = controller;
    this.backgroundThreads.set(threadId, controller);
    return {
      signal,
      ...(traePrediction ? {
        sample: (prompt: string, images: readonly string[], reader: AbortSignal, usage?: DraftUsageObserver) =>
          sampleTraeDraft(client, threadId, input.developerInstructions, options.effort, prompt, images, reader, signal, usage),
      } : {}),
      onNotification: (listener: (method: string, data: unknown) => void) =>
        client.onNotification((method, data) => {
          if (!signal.aborted && isRecord(data) && data.threadId === threadId) listener(method, data);
        }),
      start: async (prompt: string, imageUrls: readonly string[] = []) => {
        signal.throwIfAborted();
        if (traePrediction) throw new Error("Draft prediction requires tool-free sampling");
        const { turn } = await client.request<{ turn: { id: string } }>("turn/start", {
          threadId,
          ...(prediction ? {environments:[]} : {}),
          cwd: input.cwd,
          approvalPolicy: "never",
          sandboxPolicy: { type: "readOnly", networkAccess: false },
          ...(options?.effort ? { effort: options.effort } : {}),
          input: [{ type: "text", text: prompt, text_elements: [] }, ...imageUrls.map(url => ({ type: "image", url }))],
        }, SESSION_REQUEST_TIMEOUT_MS);
        return turn.id;
      },
      interrupt: async (turnId: string) => {
        signal.throwIfAborted();
        await client.request("turn/interrupt", { threadId, turnId }, CONTROL_REQUEST_TIMEOUT_MS);
      },
      close: async () => {
        if (signal.aborted) return;
        this.backgroundThreads.delete(threadId);
        controller.abort();
        await this.unsubscribeThread(client, threadId);
      },
    };
  }

  private commitRoute(sessionId: string, route: ProviderRoute | undefined): void {
    const previous = this.providerRoutes.get(sessionId);
    if (previous === route) return;
    previous?.dispose();
    if (!route) { this.providerRoutes.delete(sessionId); return; }
    this.providerRoutes.set(sessionId, route);
    route.onRequest = () => {
      const session = this.sessions.get(sessionId);
      if (!session) return;
      let turnId = session.activeTurnId;
      const key = Symbol();
      return update => {
        turnId ??= session.activeTurnId;
        if (!turnId || turnId !== session.activeTurnId || this.sessions.get(sessionId) !== session
          || this.providerRoutes.get(sessionId) !== route) return;
        // Concurrent requests (including subagents) can share the same route.
        // Keep showing the oldest waiter until its own response starts.
        const queues = session.providerQueues ??= new Map<symbol, ModelQueueStatus>();
        if (typeof update === "string") {
          if (!queues.delete(key)) return;
        } else {
          queues.set(key, { state: "waiting", ...update });
        }
        const waiting = queues.values().next().value;
        this.updateModelQueue(session, turnId, waiting ?? { state: "ready" },
          !waiting && update === "disconnected" ? "bridge/disconnected" : !waiting ? "bridge/output" : "bridge/queue");
      };
    };
  }

  private async createRoute(localSessionId: string, provider: string | undefined, existing?: CodexThreadSnapshot,
    historyId = existing?.id): Promise<ProviderRoute | undefined> {
    if (this.getAgentFamily() !== "codex" || !provider) return;
    // A pre-existing native third-party thread cannot be rebound to openai.
    if (existing && existing.modelProvider !== BUILT_IN_CODEX_PROVIDER_ID) return;
    const repairs = this.codexHome && historyId ? await agentMessageRepairs(this.codexHome, historyId) : undefined;
    if (provider === BUILT_IN_CODEX_PROVIDER_ID) {
      if (!repairs || !this.codexHome || !historyId) return;
      const localSummary = existsSync(this.providerProxy.summaries.keyFile) && await hasProviderSummary(this.codexHome, historyId);
      if (!repairs.size && !localSummary) return;
      // Only use the built-in endpoints. Never silently replace a custom OpenAI deployment.
      const config = await this.readConfig();
      const native = isRecord(config.model_providers) ? config.model_providers.openai : undefined;
      const custom = config.openai_base_url || isRecord(native) || this.provider.getEnvironmentVariable?.("OPENAI_BASE_URL");
      if (custom) {
        if (localSummary) throw new Error("当前线程包含本地压缩摘要，暂不支持切换到自定义 OpenAI 地址。");
        return;
      }
      const { account } = await (await this.client()).request<{ account?: { type: string } | null }>(
        "account/read", { refreshToken: false }, CONTROL_REQUEST_TIMEOUT_MS);
      if (account?.type !== "chatgpt" && account?.type !== "apiKey") {
        if (localSummary) throw new Error("当前线程包含本地压缩摘要，请先登录 OpenAI 再恢复。");
        return;
      }
      return this.providerProxy.repairOpenAI(account.type, repairs);
    }
    const { model_providers: providers } = await this.readConfig();
    const config = isRecord(providers) && Object.hasOwn(providers, provider) ? providers[provider] : undefined;
    if (!isRecord(config)) throw new Error("未找到目标 Provider 的配置：" + provider);
    // Leave provider-specific login flows to Codex when starting a native thread.
    if (!existing && (config.requires_openai_auth || config.auth || config.gateway_oauth || !config.base_url)) return;
    return this.providerProxy.create(provider, config, name => this.provider.getEnvironmentVariable?.(name) ?? process.env[name],
      { localSessionId, repairs });
  }

  private async requestThread(
    client: AppServerClient, method: "thread/start" | "thread/resume" | "thread/fork",
    params: Record<string, unknown>, route?: ProviderRoute,
  ): Promise<ThreadResponse> {
    const request = route ? {
      ...params, modelProvider: BUILT_IN_CODEX_PROVIDER_ID,
      config: { ...(isRecord(params.config) ? params.config : {}), openai_base_url: route.baseUrl },
    } : params;
    const response = await client.request<ThreadResponse>(method, request,
      method === "thread/fork" ? FORK_REQUEST_TIMEOUT_MS : SESSION_REQUEST_TIMEOUT_MS);
    if (!route) return response;
    assertProviderSettingsApplied(response, { modelProvider: BUILT_IN_CODEX_PROVIDER_ID, model: stringValue(params.model) });
    return { ...response, modelProvider: route.provider };
  }

  private async openSessionThread(
    client: AppServerClient, method: "thread/start" | "thread/resume" | "thread/fork",
    input: CreateRuntimeSessionInput, params: Record<string, unknown>,
  ): Promise<ThreadResponse> {
    const id = input.localSessionId;
    const previous = this.providerRoutes.get(id);
    let route: ProviderRoute | undefined;
    if (method === "thread/resume" && previous && previous.provider === input.modelProvider
      && this.sessions.get(id)?.remoteSessionId === params.threadId) {
      route = previous;
    } else if (method === "thread/resume" && this.getAgentFamily() === "codex"
      && input.modelProvider && input.modelProvider !== BUILT_IN_CODEX_PROVIDER_ID) {
      const { thread } = await client.request<ThreadReadResponse>("thread/read",
        { threadId: params.threadId, includeTurns: false }, SYNC_REQUEST_TIMEOUT_MS);
      if (thread.id !== params.threadId) throw new Error("App Server 返回了不同的任务 ID，未恢复会话。");
      // Rejoining a loaded thread can silently ignore config overrides.
      if (thread.modelProvider === BUILT_IN_CODEX_PROVIDER_ID && thread.status?.type !== "notLoaded") {
        throw new Error("原线程仍处于加载状态，无法确认 Provider 路由，请重新选择 Provider。");
      }
      route = await this.createRoute(id, input.modelProvider, thread);
    } else if (!input.ephemeral) {
      route = await this.createRoute(id, input.modelProvider, undefined, stringValue(params.threadId));
    }
    try {
      const response = await this.requestThread(client, method, params, route);
      if (method === "thread/resume" && response.thread.id !== params.threadId) {
        throw new Error("App Server 返回了不同的任务 ID，未恢复会话。");
      }
      if (route && this.attachedClient !== client) throw new Error("App Server 连接已变化，请重试。");
      this.commitRoute(id, route);
      return response;
    } catch (error) {
      if (route !== previous) route?.dispose();
      throw error;
    }
  }

  private async createSessionNow(input: CreateRuntimeSessionInput): Promise<RuntimeSession> {
    const client = await this.client();
    const response = await this.openSessionThread(client, "thread/start", input, {
      cwd: input.cwd,
      ...(input.ephemeral ? { ephemeral: true } : {}),
      model: input.model,
      ...(input.modelProvider ? { modelProvider: input.modelProvider } : {}),
      threadSource: "user",
      ...threadLifecycleParams(input),
      ...permissionParams(input.permissionMode),
    });
    if (input.ephemeral && response.thread.ephemeral !== true) {
      await this.unsubscribeThread(client, response.thread.id);
      throw new Error("当前 App Server 未确认临时对话，未发送消息。");
    }
    const requestedTitle = normalizeTaskTitle(input.title);
    if (requestedTitle && !input.ephemeral) {
      await client.request("thread/name/set", {
        threadId: response.thread.id,
        name: requestedTitle,
      }, SESSION_REQUEST_TIMEOUT_MS);
    }
    const reasoningEffort = await this.resolveReasoningEffort(input, response);
    const session = this.makeSession(input, response, reasoningEffort);
    if (requestedTitle) session.title = requestedTitle;
    this.sessions.set(input.localSessionId, session);
    return session;
  }

  async resumeSession(input: ResumeRuntimeSessionInput): Promise<RuntimeSession> {
    return this.runSessionOperation(input.localSessionId, () => this.resumeSessionNow(input));
  }

  async prepareSessionForSettings(input: ResumeRuntimeSessionInput): Promise<RuntimeSession> {
    return this.runSessionOperation(input.localSessionId, async () => {
      const existing = this.sessions.get(input.localSessionId);
      if (existing) return existing;
      const session = this.makeSession(input, {
        thread: { id: input.remoteSessionId, name: input.title },
        modelProvider: input.modelProvider, model: input.model,
      }, input.reasoningEffort);
      session.needsResume = true;
      this.sessions.set(input.localSessionId, session);
      return session;
    });
  }

  private async resumeSessionNow(input: ResumeRuntimeSessionInput): Promise<RuntimeSession> {
    const current = this.sessions.get(input.localSessionId);
    if (current && this.subagents.get(input.localSessionId)?.waiting) {
      if (current.remoteSessionId === input.remoteSessionId) return current;
      throw new Error("正在等待子代理结束，无法替换会话。");
    }
    const client = await this.client();
    const response = await this.openSessionThread(client, "thread/resume", input, {
      threadId: input.remoteSessionId,
      excludeTurns: true,
      cwd: input.cwd,
      model: input.model,
      ...(input.modelProvider ? { modelProvider: input.modelProvider } : {}),
      ...threadLifecycleParams(input),
      ...permissionParams(input.permissionMode),
    });
    const reasoningEffort = await this.resolveReasoningEffort(input, response);
    const session = this.makeSession(input, response, reasoningEffort);
    try {
      assertProviderSettingsApplied(response, { modelProvider: input.modelProvider });
    } catch (error) {
      // Keep the attachment available for an explicit settings repair, but never send to the wrong Provider.
      session.settingsRecoveryError = providerSwitchFailure(error);
      session.needsResume = true;
    }
    this.sessions.set(input.localSessionId, session);
    return session;
  }

  async revertSession(input: RevertRuntimeSessionInput): Promise<RuntimeSession | undefined> {
    return this.runSessionOperation(input.localSessionId, async () => {
      const session = this.requireSession(input.localSessionId);
      if (session.remoteSessionId !== input.remoteSessionId) throw new Error("会话已变化，请刷新后重试。");
      if (session.ephemeral) throw new Error("临时对话不支持 Reset。");
      if (session.activeTurnId || this.subagents.get(input.localSessionId)?.waiting) {
        throw new Error("当前任务仍在执行，无法 Reset。");
      }
      const client = await this.client();
      await this.ensureSessionResumed(session, client);
      if (session.historyMode !== "paginated") return undefined;

      // App Server excludes beforeTurnId. Find the first successor in the live thread,
      // including turns outside the local snapshot cache or on a different page.
      const threadId = session.remoteSessionId;
      const { turnIds, more } = await this.readRemoteTurnIds(client, threadId, input.lastTurnId ?? undefined);
      const newestFirst = [...turnIds];
      const boundary = input.lastTurnId === null ? newestFirst.length : newestFirst.indexOf(input.lastTurnId);
      if (newestFirst[0] !== input.expectedHeadTurnId || boundary < 0) {
        throw new Error("App Server 对话历史已变化，请刷新后再 Reset。");
      }
      const beforeTurnId = newestFirst[boundary - 1];
      if (input.editingTurnId && beforeTurnId !== input.editingTurnId) {
        throw new Error("待编辑消息之前的对话历史不完整，请刷新后重新编辑。");
      }
      if (boundary === 0) return session;
      try {
        const result = await client.request<ThreadReadResponse>("thread/revert", { threadId, beforeTurnId }, SESSION_REQUEST_TIMEOUT_MS);
        if (result.thread?.id !== threadId) throw new Error("App Server 回退结果与当前任务不匹配，请刷新后检查。");
        session.rolloutPath = stringValue(result.thread.path)?.trim() || session.rolloutPath;
      } catch (error) {
        // Never fork on a timeout or an ambiguous failure: the revert may already have succeeded.
        if (error instanceof AppServerRequestError && error.method === "thread/revert"
          && (error.code === -32601 || /unknown variant .thread\/revert./i.test(error.serverMessage))) return undefined;
        throw error;
      }
      session.knownTurnIds = new Set(newestFirst.slice(boundary));
      session.turnCount = more ? undefined : session.knownTurnIds.size;
      session.planContinuationTurnId = undefined;
      session.traeTaskPlan = undefined;
      session.responseFailureTurnId = undefined;
      session.finalText = "";
      session.generatedImagePaths = [];
      return session;
    });
  }

  async forkSession(input: ForkRuntimeSessionInput): Promise<RuntimeSession> {
    return this.runSessionOperation(input.localSessionId, () => this.forkSessionNow(input));
  }

  private async forkSessionNow(input: ForkRuntimeSessionInput): Promise<RuntimeSession> {
    const client = await this.client();
    const forkParams = {
      threadId: input.remoteSessionId,
      lastTurnId: input.lastTurnId,
      cwd: input.cwd,
      model: input.model,
      ...(input.modelProvider ? { modelProvider: input.modelProvider } : {}),
      threadSource: "user",
      ...threadLifecycleParams(input),
      ...permissionParams(input.permissionMode),
    };
    const response = await this.openSessionThread(client, "thread/fork", input, {
      ...forkParams,
      excludeTurns: true,
    });
    const requestedTitle = normalizeTaskTitle(input.title);
    if (requestedTitle) {
      await client.request("thread/name/set", {
        threadId: response.thread.id,
        name: requestedTitle,
      }, SESSION_REQUEST_TIMEOUT_MS);
    }
    const reasoningEffort = await this.resolveReasoningEffort(input, response);
    const session = this.makeSession(input, response, reasoningEffort);
    if (requestedTitle) session.title = requestedTitle;
    this.sessions.set(input.localSessionId, session);
    return session;
  }

  async startTurn(sessionId: string, prompt: RuntimePrompt): Promise<string> {
    return this.runSessionOperation(sessionId, () => {
      this.requireSession(sessionId).responseFailureTurnId = undefined;
      return this.startTurnNow(sessionId, prompt);
    });
  }

  get recoverResponseContinuation(): AgentRuntime["recoverResponseContinuation"] {
    return this.provider.getAgentFamily?.() === "codex"
      ? (sessionId, failedTurnId, signal) => this.recoverResponseContinuationNow(sessionId, failedTurnId, signal)
      : undefined;
  }

  private async recoverResponseContinuationNow(sessionId: string, failedTurnId: string, signal?: AbortSignal): Promise<string> {
    return this.runSessionOperation(sessionId, async () => {
      signal?.throwIfAborted();
      const session = this.requireSession(sessionId);
      if (session.responseFailureTurnId !== failedTurnId || session.activeTurnId || session.needsResume) {
        throw new Error("模型续接恢复已失效，请发送消息继续。");
      }
      // Consume before starting: a timeout must not create a second continuation.
      session.responseFailureTurnId = undefined;
      const client = await this.client();
      const metadata = await client.request<ThreadReadResponse>("thread/read", {
        threadId: session.remoteSessionId, includeTurns: false,
      }, SYNC_REQUEST_TIMEOUT_MS);
      const latest = await this.readLatestThreadTurns(client, session.remoteSessionId, "summary");
      signal?.throwIfAborted();
      if (session.activeTurnId || session.needsResume || metadata.thread.id !== session.remoteSessionId || metadata.thread.status?.type === "active"
        || latest.at(-1)?.id !== failedTurnId || latest.at(-1)?.status !== "failed") {
        throw new Error("任务已发生变化，未自动恢复模型续接。请检查当前任务后继续。");
      }
      const turnId = await this.startTurnNow(sessionId, "", true);
      if (signal?.aborted && session.activeTurnId === turnId) await this.cancelTurn(sessionId, turnId);
      signal?.throwIfAborted();
      return turnId;
    });
  }

  private async startTurnNow(sessionId: string, prompt: RuntimePrompt, responseContinuation = false): Promise<string> {
    const session = this.requireSession(sessionId);
    if (this.subagents.get(sessionId)?.waiting) throw new TurnNotSubmittedError("正在等待子代理结束。");
    await validateSkills(this, session.cwd, typeof prompt === "string" ? undefined : prompt.skills);
    let { client, sandboxPolicy } = await (async () => {
      try {
        const client = await this.client();
        await this.ensureSessionResumed(session, client);
        return { client, sandboxPolicy: await this.turnSandboxPolicy(session, client) };
      } catch (error) {
        throw new TurnNotSubmittedError(error);
      }
    })();
    const start = async () => {
      session.startingTurn = true;
      try {
        return await client.request<{ turn: { id: string } }>("turn/start", {
          threadId: session.remoteSessionId,
          input: responseContinuation ? [] : codexUserInput(prompt),
          cwd: session.cwd,
          ...workspaceRootParams(session),
          model: session.model,
          effort: session.reasoningEffort,
          ...(this.provider.getAgentFamily?.() === "traex" || session.modelBackendVariant
            ? { modelBackendVariant: session.modelBackendVariant ?? null } : {}),
          ...(typeof prompt !== "string" && prompt.collaborationMode ? {
            collaborationMode: {
              mode: prompt.collaborationMode,
              settings: { model: session.model, reasoning_effort: session.reasoningEffort ?? null, developer_instructions: null },
            },
          } : {}),
          summary: "auto",
          approvalPolicy: session.permissionMode === "auto" ? "never" : "on-request",
          sandboxPolicy,
        }, SESSION_REQUEST_TIMEOUT_MS);
      } finally { session.startingTurn = false; }
    };
    let response: { turn: { id: string } };
    try {
      response = await start();
    } catch (error) {
      if (session.ephemeral || responseContinuation || !isInvalidWorkingDirectoryError(error)) throw error;
      this.logger.warn(
        { error, sessionId: session.localSessionId, cwd: session.cwd },
        "App Server rejected the task working directory; refreshing the current thread before retrying.",
      );
      await this.resumeAppServerSession(session, client);
      session.needsResume = false;
      sandboxPolicy = await this.turnSandboxPolicy(session, client);
      response = await start();
    }
    if (session.activeTurnId !== response.turn.id) {
      this.adoptTurn(session, response.turn.id, Date.now());
    }
    return response.turn.id;
  }

  async readSessionMetadata(remoteSessionId: string): Promise<RuntimeSessionMetadata> {
    const response = await (await this.client()).request<ThreadReadResponse>(
      "thread/read",
      { threadId: remoteSessionId, includeTurns: false },
      5_000,
    );
    return {
      title: normalizeTaskTitle(response.thread.name) ?? normalizeTaskTitle(response.thread.preview),
    };
  }

  async listRemoteSessions(input: {
    searchTerm?: string;
    cursor?: string;
    limit?: number;
    catalogue?: boolean;
    archived?: boolean;
  } = {}): Promise<RemoteSessionPage> {
    const client = await this.client();
    const response = await this.requestThreadList(client, input);
    // Enumerating all pages must not also read the turns of every thread.
    if (input.catalogue) return {
      sessions: response.data.map(thread => ({ ...remoteSessionSummary(thread), rolloutPath: thread.path ?? undefined, model: thread.model ?? undefined,
        reasoningEffort: thread.reasoningEffort ?? undefined })),
      nextCursor: response.nextCursor ?? undefined,
    };
    const sessions = await Promise.all(response.data.map(async (thread) => {
      const listed = remoteSessionSummary(thread);
      if (listed.status === "active" || listed.lastTurnStatus === "inProgress") return listed;
      try {
        const turns = await this.readLatestThreadTurns(client, thread.id, "summary");
        return mergeRemoteSessionSummary(listed, remoteSessionSummary({ ...thread, turns }));
      } catch {
        return listed;
      }
    }));
    const activeThreads = await this.localActivityDetector?.activeThreads(
      sessions.filter((session) => session.status === "not_loaded").map((session) => session.id),
    );
    return {
      sessions: activeThreads
        ? sessions.map((session) => markLocallyDetectedActive(session, activeThreads))
        : sessions,
      nextCursor: response.nextCursor ?? undefined,
    };
  }

  private async requestThreadList(
    client: AppServerClient,
    input: { searchTerm?: string; cursor?: string; limit?: number; catalogue?: boolean; archived?: boolean },
  ): Promise<ThreadListResponse> {
    const request = (allSources: boolean) => client.request<ThreadListResponse>(
      "thread/list",
      {
        cursor: input.cursor,
        limit: input.limit ?? 20,
        sortKey: this.provider.getAgentFamily?.() === "traex" ? "updated_at" : "recency_at",
        sortDirection: "desc",
        // Omitting this filter only lists the App Server's current Provider.
        modelProviders: [],
        sourceKinds: allSources ? WORKSPACE_THREAD_SOURCE_KINDS : USER_RESUMABLE_THREAD_SOURCE_KINDS,
        ...(allSources ? { includeAttachedThreads: true } : {}),
        archived: input.archived ?? false,
        searchTerm: input.searchTerm,
      },
      CONTROL_REQUEST_TIMEOUT_MS,
    );
    if (!input.catalogue) return request(false);
    try { return await request(true); }
    catch (error) {
      // Compatible servers can expose a smaller ThreadSourceKind enum.
      if (!(error instanceof AppServerRequestError) || !/unknown (?:variant|field)|sourceKinds|includeAttachedThreads/i.test(error.serverMessage)) throw error;
      return request(false);
    }
  }

  async readRemoteSession(
    remoteSessionId: string,
    view: "metadata" | "latest" | "latest-full" = "latest",
  ): Promise<RemoteSessionSummary> {
    const client = await this.client();
    const response = await client.request<ThreadReadResponse>(
      "thread/read", { threadId: remoteSessionId, includeTurns: false }, SYNC_REQUEST_TIMEOUT_MS,
    );
    const turns = view === "metadata" ? []
      : await this.readLatestThreadTurns(client, remoteSessionId, view === "latest-full" ? "full" : "summary");
    return this.decorateRemoteSession(remoteSessionId, remoteSessionSummary({ ...response.thread, turns }));
  }

  async readRemoteLatestUserPrompt(remoteSessionId: string): Promise<string | undefined> {
    const page = await this.readTurnPage(await this.client(), remoteSessionId, { limit: 4, itemsView: "summary" });
    return extractLastUserPrompt(page.data.reverse());
  }

  getSessionStorageBytes(localSessionId: string, remoteSessionId?: string): number | undefined {
    const session = this.sessions.get(localSessionId);
    if (session && (!remoteSessionId || session.remoteSessionId === remoteSessionId)) {
      const bytes = rolloutHistoryStorageBytes(session.rolloutPath, session.remoteSessionId);
      if (bytes !== undefined) return bytes;
    }
    if (remoteSessionId && this.codexHome && this.provider.getAgentFamily?.() === "codex") {
      return indexedRolloutStorageBytes(this.codexHome, remoteSessionId);
    }
    return undefined;
  }

  async readRemoteSessionMetrics(remoteSessionId: string): Promise<RemoteSessionMetrics> {
    const client = await this.client();
    const metadata = await client.request<ThreadReadResponse>(
      "thread/read", { threadId: remoteSessionId, includeTurns: false }, SYNC_REQUEST_TIMEOUT_MS,
    );
    const { turnIds } = await this.readRemoteTurnIds(client, remoteSessionId);
    const rolloutPath = stringValue(metadata.thread.path)?.trim() || undefined;
    const loaded = [...this.sessions.values()].filter((session) => session.remoteSessionId === remoteSessionId);
    for (const session of loaded) {
      session.rolloutPath = rolloutPath ?? session.rolloutPath;
      const knownTurnIds = new Set(turnIds);
      if (session.activeTurnId && !knownTurnIds.has(session.activeTurnId)) knownTurnIds.add(session.activeTurnId);
      session.knownTurnIds = knownTurnIds;
      session.turnCount = knownTurnIds.size;
    }
    const effectivePath = rolloutPath ?? loaded[0]?.rolloutPath;
    return {
      turnCount: loaded[0]?.turnCount ?? turnIds.size,
      storageBytes: rolloutHistoryStorageBytes(effectivePath, remoteSessionId),
    };
  }

  private async readRemoteTurnIds(
    client: AppServerClient,
    remoteSessionId: string,
    throughTurnId?: string,
  ): Promise<{ turnIds: Set<string>; more: boolean }> {
    const turnIds = new Set<string>();
    const seenCursors = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await this.readTurnPage(client, remoteSessionId, {
        cursor,
        limit: 100,
        itemsView: "summary",
      }, CONTROL_REQUEST_TIMEOUT_MS);
      for (const turn of page.data) turnIds.add(turn.id);
      const nextCursor = page.nextCursor ?? undefined;
      if (!nextCursor) break;
      if (throughTurnId && turnIds.has(throughTurnId)) return { turnIds, more: true };
      if (nextCursor === cursor || seenCursors.has(nextCursor)) {
        throw new Error("App Server repeated a Turn history cursor while counting task Turns.");
      }
      seenCursors.add(nextCursor);
      cursor = nextCursor;
    } while (cursor);
    return { turnIds, more: false };
  }

  async readSubagentProgress(remoteSessionId: string) {
    // The dispatch tool completes before its child. A thread can be unloaded in
    // this App Server while the parent in another process is still running it.
    const [last] = await this.readLatestThreadTurns(await this.client(), remoteSessionId, "summary");
    if (!last) return;
    const statuses = { inProgress: "running", completed: "completed", failed: "failed", interrupted: "cancelled" } as const;
    return { status: statuses[last.status], completedAt: last.completedAt == null ? undefined : last.completedAt * 1000 };
  }

  async readRemoteHistoryPage(remoteSessionId: string, input: { cursor?: string; limit: number }): Promise<RemoteHistoryPage> {
    const page = await this.readTurnPage(await this.client(), remoteSessionId, { ...input, itemsView: "full" }, CONTROL_REQUEST_TIMEOUT_MS);
    return {
      turns: page.data.map(turn => ({ ...remoteTurnDetails(remoteSessionId, turn), inProgress: turn.status === "inProgress" })),
      nextCursor: page.nextCursor ?? undefined,
    };
  }

  async listRemoteTurnSummaries(
    remoteSessionId: string,
    input: { cursor?: string; limit: number },
  ): Promise<RemoteTurnPage> {
    const response = await this.readTurnPage(await this.client(), remoteSessionId, {
      cursor: input.cursor,
      limit: Math.max(1, Math.min(100, Math.trunc(input.limit))),
      itemsView: "summary",
    });
    return {
      turns: remoteSessionSummary({ id: remoteSessionId, turns: response.data }).completedTurns ?? [],
      nextCursor: response.nextCursor ?? undefined,
    };
  }

  async readRemoteTurn(remoteSessionId: string, turnId: string): Promise<RemoteTurnDetails> {
    const client = await this.client();
    const seenCursors = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await this.readTurnPage(client, remoteSessionId, {
        cursor, limit: 50, itemsView: "summary",
      }, CONTROL_REQUEST_TIMEOUT_MS);
      const index = page.data.findIndex((turn) => turn.id === turnId);
      if (index >= 0) {
        // Cursors are opaque; ask for the prefix to obtain the target's boundary.
        if (index > 0) {
          const prefix = await this.readTurnPage(client, remoteSessionId, {
            cursor, limit: index, itemsView: "summary",
          }, CONTROL_REQUEST_TIMEOUT_MS);
          if (!prefix.nextCursor || prefix.data.at(-1)?.id !== page.data[index - 1]?.id) {
            throw new Error("轮次历史发生变化，请重新打开重试。");
          }
          cursor = prefix.nextCursor;
        }
        const full = await this.readTurnPage(client, remoteSessionId, {
          cursor, limit: 1, itemsView: "full",
        }, CONTROL_REQUEST_TIMEOUT_MS);
        const turn = full.data[0];
        if (!turn || turn.id !== turnId) throw new Error("轮次历史发生变化，请重新打开重试。");
        if (turn.itemsView === "summary" || !Array.isArray(turn.items)) {
          throw new Error("Agent 未返回完整的轮次执行记录。");
        }
        if (turn.status === "inProgress") throw new Error("该历史轮次仍在执行，请稍后重试。");
        return { ...remoteTurnDetails(remoteSessionId, turn), olderCursor: full.nextCursor ?? undefined };
      }
      const nextCursor = page.nextCursor ?? undefined;
      if (!nextCursor) break;
      if (nextCursor === cursor || seenCursors.has(nextCursor)) {
        throw new Error("App Server repeated a Turn history cursor.");
      }
      seenCursors.add(nextCursor);
      cursor = nextCursor;
    } while (cursor);
    throw new Error(`Agent 历史中未找到 Turn：${turnId}`);
  }

  async *readConversation(remoteSessionId: string, throughTurnId?: string): AsyncIterable<ConversationTurn> {
    const client = await this.client();
    const seenCursors = new Set<string>();
    let cursor: string | undefined;
    const boundary = throughTurnId
      ?? (await this.listRecentThreadTurnsThroughCompleted(client, remoteSessionId))
        .find((turn) => turn.status === "completed")?.id;
    if (!boundary) return;
    do {
      const page = await this.readTurnPage(client, remoteSessionId, {
        cursor, limit: 50, itemsView: "summary", sortDirection: "asc",
      }, CONTROL_REQUEST_TIMEOUT_MS);
      for (const turn of page.data) {
        if (turn.status === "inProgress" || (turn.id === boundary && turn.status !== "completed")) {
          throw new Error("上下文历史发生变化，请重试。");
        }
        if (turn.status !== "completed") continue;
        const messages: ConversationTurn["messages"] = [];
        for (const item of turn.items ?? []) {
          if (item.type === "userMessage") {
            const text = (item.content ?? []).filter((block) => block.type === "text")
              .map((block) => block.text ?? "").join("\n");
            if (text.trim()) messages.push({ role: "user", text });
          } else if (item.type === "agentMessage" && item.phase !== "commentary" && item.text?.trim()) {
            messages.push({ role: "assistant", text: item.text });
          }
        }
        yield { turnId: turn.id, messages };
        if (turn.id === boundary) return;
      }
      const nextCursor = page.nextCursor ?? undefined;
      if (nextCursor && (nextCursor === cursor || seenCursors.has(nextCursor))) {
        throw new Error("App Server repeated a conversation history cursor.");
      }
      if (nextCursor) seenCursors.add(nextCursor);
      cursor = nextCursor;
    } while (cursor);
    throw new Error("找不到上下文截止轮次，未创建克隆任务。");
  }

  async readRemoteForkSource(remoteSessionId: string): Promise<RemoteSessionSummary> {
    const client = await this.client();
    const metadata = await client.request<ThreadReadResponse>(
      "thread/read",
      { threadId: remoteSessionId, includeTurns: false },
      FORK_SOURCE_REQUEST_TIMEOUT_MS,
    );
    const turns = await this.listRecentThreadTurnsThroughCompleted(client, remoteSessionId);
    return this.decorateRemoteSession(remoteSessionId, remoteSessionSummary({
      ...metadata.thread,
      turns,
    }));
  }

  private async decorateRemoteSession(
    remoteSessionId: string,
    summary: RemoteSessionSummary,
  ): Promise<RemoteSessionSummary> {
    const activeThreads = summary.status === "not_loaded"
      ? await this.localActivityDetector?.activeThreads([remoteSessionId]) : undefined;
    const activeSummary = activeThreads ? markLocallyDetectedActive(summary, activeThreads) : summary;
    const settings = await this.localActivityDetector?.threadSettings([remoteSessionId]);
    return {
      ...activeSummary,
      ...settings?.get(remoteSessionId),
    };
  }

  private async listRecentThreadTurnsThroughCompleted(
    client: AppServerClient,
    remoteSessionId: string,
  ): Promise<CodexTurnSnapshot[]> {
    const turns: CodexTurnSnapshot[] = [];
    const seenCursors = new Set<string>();
    let cursor: string | undefined;
    do {
      const response = await this.readTurnPage(client, remoteSessionId, {
        cursor, limit: FORK_SOURCE_TURN_PAGE_SIZE, itemsView: "summary",
      }, FORK_SOURCE_REQUEST_TIMEOUT_MS);
      turns.push(...response.data);
      const completedIndex = turns.findIndex((turn) => turn.status === "completed");
      if (completedIndex >= 0) {
        turns.splice(completedIndex + 1);
        break;
      }
      const nextCursor = response.nextCursor ?? undefined;
      if (!nextCursor) break;
      if (seenCursors.has(nextCursor)) {
        this.logger.warn(
          { remoteSessionId, cursor: nextCursor },
          "App Server repeated a Fork source Turn cursor; stopping pagination.",
        );
        break;
      }
      seenCursors.add(nextCursor);
      cursor = nextCursor;
    } while (cursor);
    return turns.reverse();
  }

  private async readLatestThreadTurns(
    client: AppServerClient,
    remoteSessionId: string,
    itemsView: "summary" | "full",
  ): Promise<CodexTurnSnapshot[]> {
    const response = await this.readTurnPage(client, remoteSessionId, { limit: 1, itemsView });
    return response.data;
  }

  private async readTurnPage(
    client: AppServerClient,
    remoteSessionId: string,
    input: { cursor?: string; limit: number; itemsView: "summary" | "full"; sortDirection?: "asc" | "desc" },
    timeoutMs = SYNC_REQUEST_TIMEOUT_MS,
  ): Promise<ThreadTurnsListResponse> {
    try {
      return await client.request<ThreadTurnsListResponse>("thread/turns/list", {
        threadId: remoteSessionId,
        ...(input.cursor ? { cursor: input.cursor } : {}),
        limit: input.limit, sortDirection: input.sortDirection ?? "desc", itemsView: input.itemsView,
      }, timeoutMs);
    } catch (error) {
      if (error instanceof AppServerRequestError && error.method === "thread/turns/list"
        && /not materialized yet; thread\/turns\/list is unavailable before first user message/i.test(error.serverMessage)) {
        return { data: [], nextCursor: null };
      }
      throw error;
    }
  }

  async inspectRemoteSessionActivity(remoteSessionId: string): Promise<RemoteSessionActivity> {
    const response = await (await this.client()).request<ThreadReadResponse>(
      "thread/read", { threadId: remoteSessionId, includeTurns: false }, SYNC_REQUEST_TIMEOUT_MS,
    );
    const status = remoteThreadStatus(response.thread.status?.type);
    const activeThreads = status === "not_loaded"
      ? await this.localActivityDetector?.activeThreads([remoteSessionId]) : undefined;
    const runtimeSession = [...this.sessions.values()]
      .find((session) => session.remoteSessionId === remoteSessionId);
    const detectedTurnId = activeThreads?.get(remoteSessionId);
    // A turn started in this process is evidence; a restored activeTurnId alone is not.
    const observedTurnId = runtimeSession?.activeTurnStartedAt !== undefined ? runtimeSession.activeTurnId : undefined;
    const active = status === "active" || Boolean(activeThreads?.has(remoteSessionId))
      || Boolean(observedTurnId);
    const activeTurnId = detectedTurnId ?? observedTurnId;
    const rollout = response.thread.path;
    const writerLockPath = this.getAgentFamily() === "traex" && response.thread.id === remoteSessionId
      && rollout && path.isAbsolute(rollout) && path.basename(rollout).endsWith(remoteSessionId + ".jsonl")
      ? rollout + ".lock" : undefined;
    return {
      active,
      ...(active && activeTurnId ? { activeTurnId } : {}),
      ...(writerLockPath ? { writerLockPath } : {}),
    };
  }

  async synchronizeSession(sessionId: string): Promise<RuntimeSession> {
    const existing = this.sessionSyncs.get(sessionId);
    if (existing) return existing;
    const synchronization = this.runSessionOperation(sessionId, () => this.synchronizeSessionNow(sessionId));
    this.sessionSyncs.set(sessionId, synchronization);
    try {
      return await synchronization;
    } finally {
      if (this.sessionSyncs.get(sessionId) === synchronization) this.sessionSyncs.delete(sessionId);
    }
  }

  async steerTurn(sessionId: string, turnId: string, prompt: RuntimePrompt): Promise<void> {
    const session = this.requireActiveTurn(sessionId, turnId);
    if (this.subagents.get(sessionId)?.waiting) throw new TurnNotSubmittedError("正在等待子代理结束。");
    await validateSkills(this, session.cwd, typeof prompt === "string" ? undefined : prompt.skills);
    const client = await this.client();
    if (session.userStopTurnId === turnId) throw new TurnNotSubmittedError("正在停止当前轮次，请在停止后发送新消息。");
    await client.request("turn/steer", {
      threadId: session.remoteSessionId,
      expectedTurnId: turnId,
      input: codexUserInput(prompt),
    }, CONTROL_REQUEST_TIMEOUT_MS);
  }

  async cancelTurn(sessionId: string, turnId: string, reason?: "user"): Promise<void> {
    const session = this.requireActiveTurn(sessionId, turnId);
    await this.interruptRemoteTurn(session.remoteSessionId, turnId, { sessionId, userStop: reason === "user" });
  }

  async interruptRemoteTurn(remoteSessionId: string, turnId: string, options?: { sessionId: string; userStop: boolean }): Promise<void> {
    const sessionId = options?.sessionId;
    for (const session of this.sessions.values()) {
      if (session.remoteSessionId === remoteSessionId && session.activeTurnId === turnId
        && this.subagents.get(session.localSessionId)?.waiting) {
        this.supersedeTurn(session, turnId);
        return;
      }
      if (session.remoteSessionId !== remoteSessionId) continue;
      session.planContinuationTurnId = undefined;
      if (options?.userStop && session.localSessionId === sessionId && session.activeTurnId === turnId) {
        session.userStopTurnId = turnId;
      }
    }
    for (const pending of this.modeChanges.values()) {
      if (pending.turnId === turnId) pending.decision = "cancel";
    }
    await (await this.client()).request(
      "turn/interrupt",
      { threadId: remoteSessionId, turnId },
      CONTROL_REQUEST_TIMEOUT_MS,
    );
    this.logger.info(
      { ...(sessionId ? { sessionId } : {}), threadId: remoteSessionId, turnId },
      "App Server accepted the turn interrupt request.",
    );
  }

  async closeSession(sessionId: string): Promise<void> {
    await this.runSessionOperation(sessionId, async () => {
      const session = this.requireSession(sessionId);
      if (session.ephemeral) {
        if (session.activeTurnId) throw new Error("临时任务正在执行，无法归档。");
        const result = await (await this.client()).request<{ status: string }>(
          "thread/unsubscribe", { threadId: session.remoteSessionId }, CONTROL_REQUEST_TIMEOUT_MS,
        );
        if (!["unsubscribed", "notLoaded", "notSubscribed"].includes(result.status)) {
          throw new Error(`App Server 返回了未知的取消订阅状态：${result.status}`);
        }
        this.sessions.delete(sessionId);
        return;
      }
      await this.archiveRemoteSession(session.remoteSessionId);
    });
  }

  async archiveRemoteSession(remoteSessionId: string, options: { allowUnmaterialized?: boolean } = {}): Promise<void> {
    const client = await this.client();
    try {
      await client.request("thread/archive", { threadId: remoteSessionId }, CONTROL_REQUEST_TIMEOUT_MS);
    } catch (error) {
      if (!options.allowUnmaterialized || !(error instanceof AppServerRequestError)
        || error.method !== "thread/archive" || error.code !== -32600
        || error.serverMessage !== `no rollout found for thread id ${remoteSessionId}`
        || !await this.isUnmaterializedThread(client, remoteSessionId)) throw error;
      // Codex has nothing to move to its archive before the first user message.
      const result = await client.request<{ status: string }>(
        "thread/unsubscribe", { threadId: remoteSessionId }, CONTROL_REQUEST_TIMEOUT_MS,
      );
      if (!["unsubscribed", "notLoaded", "notSubscribed"].includes(result.status)) {
        throw new Error(`Cannot release empty App Server task: ${result.status}`);
      }
      this.logger.info({ remoteSessionId }, "Released an empty App Server task without a materialized rollout.");
    }
    for (const [localSessionId, session] of this.sessions) {
      if (session.remoteSessionId === remoteSessionId) this.forgetSession(localSessionId);
    }
  }

  private async isUnmaterializedThread(client: AppServerClient, remoteSessionId: string): Promise<boolean> {
    const { thread } = await client.request<ThreadReadResponse>(
      "thread/read", { threadId: remoteSessionId, includeTurns: false }, CONTROL_REQUEST_TIMEOUT_MS,
    );
    if (thread.id !== remoteSessionId || thread.preview !== "" || thread.forkedFromId !== null
      || !["idle", "notLoaded"].includes(thread.status?.type ?? "") || !thread.path
      || (thread.turns?.length ?? 0) > 0) return false;
    for (const session of this.sessions.values()) {
      if (session.remoteSessionId === remoteSessionId && (session.activeTurnId
        || session.knownTurnIds.size > 0 || (session.turnCount ?? 0) > 0)) return false;
    }
    const active = await this.localActivityDetector?.activeThreads([remoteSessionId]);
    if (active?.has(remoteSessionId)) return false;
    try {
      statSync(thread.path);
      return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
      throw error;
    }
  }

  async setTitle(sessionId: string, title: string): Promise<void> {
    return this.runSessionOperation(sessionId, () => this.setTitleNow(sessionId, title));
  }

  private async setTitleNow(sessionId: string, title: string): Promise<void> {
    const session = this.requireSession(sessionId);
    const normalizedTitle = normalizeTaskTitle(title);
    if (!normalizedTitle) throw new Error("任务标题不能为空。");
    if (session.ephemeral) {
      session.title = normalizedTitle;
      return;
    }
    await (await this.client()).request(
      "thread/name/set",
      { threadId: session.remoteSessionId, name: normalizedTitle },
      CONTROL_REQUEST_TIMEOUT_MS,
    );
    session.title = normalizedTitle;
  }

  async getGoal(sessionId: string): Promise<RuntimeGoal | undefined> {
    return this.runSessionOperation(sessionId, () => this.getGoalNow(sessionId));
  }

  private async getGoalNow(sessionId: string): Promise<RuntimeGoal | undefined> {
    const session = this.requireSession(sessionId);
    const client = await this.client();
    await this.ensureSessionResumed(session, client);
    const response = await client.request<{ goal?: RuntimeGoal | null }>(
      "thread/goal/get",
      { threadId: session.remoteSessionId },
      CONTROL_REQUEST_TIMEOUT_MS,
    );
    return response.goal ?? undefined;
  }

  async setGoal(sessionId: string, update: RuntimeGoalUpdate): Promise<RuntimeGoal> {
    return this.runSessionOperation(sessionId, () => this.setGoalNow(sessionId, update));
  }

  private async setGoalNow(sessionId: string, update: RuntimeGoalUpdate): Promise<RuntimeGoal> {
    const session = this.requireSession(sessionId);
    const client = await this.client();
    await this.ensureSessionResumed(session, client);
    const response = await client.request<{ goal: RuntimeGoal }>(
      "thread/goal/set",
      { threadId: session.remoteSessionId, ...update },
      CONTROL_REQUEST_TIMEOUT_MS,
    );
    return response.goal;
  }

  async clearGoal(sessionId: string): Promise<boolean> {
    return this.runSessionOperation(sessionId, () => this.clearGoalNow(sessionId));
  }

  private async clearGoalNow(sessionId: string): Promise<boolean> {
    const session = this.requireSession(sessionId);
    const client = await this.client();
    await this.ensureSessionResumed(session, client);
    const response = await client.request<{ cleared: boolean }>(
      "thread/goal/clear",
      { threadId: session.remoteSessionId },
      CONTROL_REQUEST_TIMEOUT_MS,
    );
    return response.cleared;
  }

  async setModel(sessionId: string, model: string, modelBackendVariant?: string): Promise<void> {
    await this.runSessionOperation(sessionId, async () => {
      const session = this.requireSession(sessionId);
      session.model = model;
      session.modelBackendVariant = modelBackendVariant;
      session.responseFailureTurnId = undefined;
    });
  }

  async setReasoningEffort(sessionId: string, effort: string): Promise<void> {
    await this.runSessionOperation(sessionId, async () => {
      const session = this.requireSession(sessionId);
      session.reasoningEffort = effort;
      session.responseFailureTurnId = undefined;
    });
  }

  async setPermissionMode(sessionId: string, mode: PermissionMode): Promise<void> {
    await this.runSessionOperation(sessionId, async () => {
      const session = this.requireSession(sessionId);
      session.permissionMode = mode;
      session.responseFailureTurnId = undefined;
    });
  }

  async setExecutionSettings(
    sessionId: string,
    settings: RuntimeExecutionSettings,
    persist?: (session: RuntimeSession, replacement?: RuntimeSettingsReplacement) => Promise<void>,
  ): Promise<RuntimeSession> {
    return this.runSessionOperation(sessionId, async () => {
      try {
        this.requireSession(sessionId).responseFailureTurnId = undefined;
        return await this.setExecutionSettingsNow(sessionId, settings, persist);
      } catch (error) {
        if (error instanceof ProviderSwitchError) throw error;
        // Errors outside the mutation block are preflight failures; no settings were changed.
        const session = this.sessions.get(sessionId);
        throw new ProviderSwitchError(providerSwitchFailure(error), Boolean(session && !session.needsResume && !session.settingsRecoveryError), { cause: error });
      }
    });
  }

  private async setExecutionSettingsNow(
    sessionId: string,
    settings: RuntimeExecutionSettings,
    persist?: (session: RuntimeSession, replacement?: RuntimeSettingsReplacement) => Promise<void>,
  ): Promise<RuntimeSession> {
    const session = this.requireSession(sessionId);
    if (session.activeTurnId) throw new Error(PROVIDER_SWITCH_BUSY);
    if (session.ephemeral) throw new Error("临时任务不支持切换 Provider，请在新建时选择。");
    let client = await this.client();
    const metadata = await client.request<ThreadReadResponse>("thread/read", {
      threadId: session.remoteSessionId, includeTurns: false,
    }, SYNC_REQUEST_TIMEOUT_MS);
    if (metadata.thread.id !== session.remoteSessionId) throw new Error("App Server 返回了不同的任务 ID，未切换 Provider。");
    const localActive = await this.localActivityDetector?.activeThreads([session.remoteSessionId]);
    if (metadata.thread.status?.type === "active" || localActive?.has(session.remoteSessionId) || session.activeTurnId) {
      throw new Error(PROVIDER_SWITCH_BUSY);
    }
    if (await this.isEmptySettingsSession(client, session, metadata.thread)) {
      return this.replaceEmptySettingsSession(client, session, settings, persist);
    }
    const previous = { ...session };
    const restoreProvider = previous.modelProvider?.trim()
      || (metadata.thread.id === previous.remoteSessionId ? metadata.thread.modelProvider?.trim() : undefined);
    const route = await this.createRoute(sessionId, settings.modelProvider, metadata.thread);
    let detached = false;
    let resumeRequested = false;
    try {
      const params = {
        cwd: session.cwd, modelProvider: settings.modelProvider, model: settings.model,
        ...threadLifecycleParams({ ...session, modelBackendVariant: settings.modelBackendVariant }), ...permissionParams(settings.permissionMode),
      };
      await this.detachThread(client, session, "settings", () => { detached = true; });
      resumeRequested = true;
      const response = await this.requestThread(client, "thread/resume", {
        ...params, threadId: session.remoteSessionId, excludeTurns: true,
      }, route);
      assertProviderSettingsApplied(response, settings);
      if (response.thread.id !== session.remoteSessionId) {
        throw new Error("App Server 返回了不同的任务 ID，未保存设置。");
      }
      const candidate = { ...session, ...settings, modelBackendVariant: settings.modelBackendVariant,
        workspaceSandboxPolicy: workspaceSandboxFromResponse(response.sandbox),
        needsResume: false, settingsRecoveryError: undefined };
      await persist?.(candidate);
      if (this.attachedClient === client) this.commitRoute(sessionId, route);
      else route?.dispose();
      Object.assign(session, settings, { modelBackendVariant: settings.modelBackendVariant });
      session.workspaceSandboxPolicy = candidate.workspaceSandboxPolicy;
      session.needsResume = this.attachedClient !== client;
      session.settingsRecoveryError = undefined;
    } catch (error) {
      route?.dispose();
      let recovery = "原任务设置未更改。";
      if (detached) {
        try {
          if (!restoreProvider) throw new Error("无法确认切换前的 Provider，不能验证原设置已恢复。");
          client = await this.client();
          if (resumeRequested) await this.detachThread(client, previous, "settings");
          const restored = await this.openSessionThread(client, "thread/resume", { ...previous, modelProvider: restoreProvider }, {
            threadId: previous.remoteSessionId, excludeTurns: true, cwd: previous.cwd,
            modelProvider: restoreProvider, model: previous.model,
            ...threadLifecycleParams(previous), ...permissionParams(previous.permissionMode),
          });
          assertProviderSettingsApplied(restored, {
            modelProvider: restoreProvider, model: previous.model,
          });
          if (restored.thread.id !== previous.remoteSessionId) throw new Error("恢复时返回了不同的任务 ID。");
          session.needsResume = false;
          session.workspaceSandboxPolicy = workspaceSandboxFromResponse(restored.sandbox);
          session.settingsRecoveryError = undefined;
        } catch (restoreError) {
          this.logger.warn({ error: restoreError, sessionId }, "Failed to restore Provider after a rejected settings change.");
          recovery = "原设置仍保留，但远端恢复失败；请重新切换 Provider，确认成功后再发送消息。";
          session.settingsRecoveryError = recovery;
          session.needsResume = true;
        }
      }
      throw new ProviderSwitchError(
        `Provider 切换失败：${providerSwitchFailure(error)} ${recovery}`,
        !session.needsResume && !session.settingsRecoveryError, { cause: error },
      );
    }
    return session;
  }

  private async isEmptySettingsSession(client: AppServerClient, session: CodexSession, thread: CodexThreadSnapshot): Promise<boolean> {
    if (thread.id !== session.remoteSessionId || thread.preview !== "" || thread.forkedFromId
      || (session.turnCount === undefined && thread.forkedFromId !== null)
      || session.activeTurnId || (session.turnCount ?? 0) > 0 || session.knownTurnIds.size > 0
      || session.terminalTurnIds.size > 0 || (thread.turns?.length ?? 0) > 0) return false;
    try {
      if ((await this.readLatestThreadTurns(client, session.remoteSessionId, "summary")).length > 0) return false;
    } catch (error) {
      if (!(error instanceof AppServerRequestError) || error.method !== "thread/turns/list"
        || !/missing source rollout|no rollout found|not materialized yet/iu.test(error.serverMessage)) throw error;
    }
    if (!["idle", "notLoaded"].includes(thread.status?.type ?? "")) throw new Error(PROVIDER_SWITCH_EMPTY);
    const { goal } = await client.request<{ goal: RuntimeGoal | null }>("thread/goal/get", {
      threadId: session.remoteSessionId,
    }, CONTROL_REQUEST_TIMEOUT_MS);
    if (goal !== null) throw new Error(PROVIDER_SWITCH_EMPTY);
    return true;
  }

  private async replaceEmptySettingsSession(
    client: AppServerClient, session: CodexSession, settings: RuntimeExecutionSettings,
    persist?: (session: RuntimeSession, replacement?: RuntimeSettingsReplacement) => Promise<void>,
  ): Promise<RuntimeSession> {
    const oldId = session.remoteSessionId;
    const route = await this.createRoute(session.localSessionId, settings.modelProvider);
    let replacementId: string | undefined;
    try {
      // Keep the original attachment until target verification and persistence both succeed.
      const response = await this.requestThread(client, "thread/start", {
        cwd: session.cwd, modelProvider: settings.modelProvider, model: settings.model, threadSource: "user",
        ...threadLifecycleParams({ ...session, modelBackendVariant: settings.modelBackendVariant }), ...permissionParams(settings.permissionMode),
      }, route);
      if (!response.thread.id || response.thread.id === oldId) throw new Error("App Server 未创建独立的空任务，未保存设置。");
      replacementId = response.thread.id;
      assertProviderSettingsApplied(response, settings);
      if (session.title) await client.request("thread/name/set", { threadId: replacementId, name: session.title }, CONTROL_REQUEST_TIMEOUT_MS);
      const { thread } = await client.request<ThreadReadResponse>("thread/read", { threadId: oldId, includeTurns: false }, SYNC_REQUEST_TIMEOUT_MS);
      const active = await this.localActivityDetector?.activeThreads([oldId]);
      if (active?.has(oldId) || !await this.isEmptySettingsSession(client, session, thread)) throw new Error(PROVIDER_SWITCH_BUSY);
      if (this.attachedClient !== client) throw new Error("App Server 连接已变化，请重试 Provider 切换。");
      const candidate = this.makeSession({
        localSessionId: session.localSessionId, agentName: session.agentName, cwd: session.cwd, title: session.title, ...settings,
        ...workspaceRootParams(session),
      }, response, settings.reasoningEffort);
      candidate.title = session.title;
      await persist?.(candidate, { emptyRemoteSessionId: oldId });
      if (this.attachedClient === client) this.commitRoute(session.localSessionId, route);
      else route?.dispose();
      Object.assign(session, candidate, {
        needsResume: this.attachedClient !== client, settingsRecoveryError: undefined, remoteSummary: undefined,
      });
    } catch (error) {
      route?.dispose();
      if (replacementId) await this.unsubscribeThread(client, replacementId);
      throw new ProviderSwitchError(`Provider 切换失败：${providerSwitchFailure(error)} 原会话和设置已保留。`,
        !session.needsResume && !session.settingsRecoveryError, { cause: error });
    }
    if (![...this.sessions.values()].some(other => other.remoteSessionId === oldId)) {
      await this.unsubscribeThread(client, oldId);
    }
    return session;
  }

  private async unsubscribeThread(client: AppServerClient, threadId: string): Promise<void> {
    try {
      await client.request("thread/unsubscribe", { threadId }, CONTROL_REQUEST_TIMEOUT_MS);
    } catch (error) {
      this.logger.warn({ error, threadId }, "Could not unsubscribe from an App Server thread.");
    }
  }

  private async detachThread(client: AppServerClient, session: CodexSession, purpose: "settings" | "release", onDetach?: () => void): Promise<void> {
    const busy = purpose === "release" ? "请等待任务空闲后再释放会话。" : PROVIDER_SWITCH_BUSY;
    const current = await client.request<ThreadReadResponse>("thread/read", {
      threadId: session.remoteSessionId, includeTurns: false,
    }, SYNC_REQUEST_TIMEOUT_MS);
    if (purpose === "release" && (this.attachedClient !== client || current.thread.id !== session.remoteSessionId
      || !this.ownsThreadWriter(session.localSessionId, session.remoteSessionId))) throw new Error("会话已变化，请刷新后重试。");
    if (session.activeTurnId || current.thread.status?.type === "active"
      || (purpose === "release" && current.thread.status?.type !== "idle" && current.thread.status?.type !== "notLoaded")) throw new Error(busy);
    // A timeout does not cancel the remote unsubscribe, so recovery is required once it is sent.
    onDetach?.();
    const result = await client.request<{ status: string }>("thread/unsubscribe", {
      threadId: session.remoteSessionId,
    }, CONTROL_REQUEST_TIMEOUT_MS);
    if (!["unsubscribed", "notLoaded", "notSubscribed"].includes(result.status)) {
      throw new Error(`App Server 返回了未知的取消订阅状态：${result.status}`);
    }
    if (this.provider.getAgentFamily?.() === "codex") {
      const deadline = Date.now() + CONTROL_REQUEST_TIMEOUT_MS;
      while (Date.now() < deadline) {
        if (this.attachedClient !== client) throw new Error("App Server 连接已变化，请重试。");
        const { thread } = await client.request<ThreadReadResponse>("thread/read", {
          threadId: session.remoteSessionId, includeTurns: false,
        }, Math.min(SYNC_REQUEST_TIMEOUT_MS, Math.max(1, deadline - Date.now())));
        if (thread.id !== session.remoteSessionId) throw new Error("App Server 返回了不同的任务 ID，无法确认卸载结果。");
        if (thread.status?.type === "notLoaded") return;
        if (thread.status?.type === "active" || session.activeTurnId) throw new Error(busy);
        await delay(100);
      }
      throw new Error("等待任务卸载超时；任务可能仍有订阅或正在关闭，请稍后重试。");
    }
  }

  async respondToApproval(
    sessionId: string,
    requestId: string,
    decision: ApprovalDecision,
  ): Promise<void> {
    return this.resolveApproval(sessionId, requestId, decision);
  }

  private async resolveApproval(
    sessionId: string,
    requestId: string,
    decision: ApprovalDecision,
    automatic = false,
  ): Promise<void> {
    const modeChange = this.modeChanges.get(requestId);
    if (modeChange) {
      if (modeChange.sessionId !== sessionId
        || this.sessions.get(sessionId)?.activeTurnId !== modeChange.turnId) {
        throw new Error("Approval request is no longer pending.");
      }
      if (decision !== "accept" && decision !== "decline" && decision !== "cancel") {
        throw new Error("Invalid mode change decision.");
      }
      if (modeChange.responding) throw new Error("Approval response is already in progress.");
      modeChange.responding = true;
      modeChange.decision = decision;
      modeChange.automatic = automatic;
      try {
        const client = await this.client();
        if (this.modeChanges.get(requestId) !== modeChange) throw new Error("Approval request is no longer pending.");
        try {
          await client.request("mode/change/respond", {
            threadId: this.requireSession(sessionId).remoteSessionId,
            requestId: modeChange.requestId,
            decision: decision === "accept" ? "approved" : decision === "decline" ? "rejected" : "cancelled",
          }, CONTROL_REQUEST_TIMEOUT_MS);
        } catch (error) {
          if (!await this.reconcileCompletedPlanEntry(requestId, modeChange, error)) throw error;
        }
        if (this.modeChanges.get(requestId) === modeChange) {
          this.confirmPlanContinuation(modeChange, decision);
          this.modeChanges.delete(requestId);
          this.emit({ type: "approval_resolved", sessionId, turnId: modeChange.turnId, requestId, decision,
            ...(automatic ? { automatic: true } : {}) });
        }
      } finally {
        modeChange.responding = false;
        if (modeChange.terminalEvent) this.emit(modeChange.terminalEvent);
      }
      return;
    }
    const pending = this.approvals.get(requestId);
    if (!pending || pending.sessionId !== sessionId) throw new Error("Approval request is no longer pending.");
    this.approvals.delete(requestId);
    pending.resolve({ decision });
    this.emit({ type: "approval_resolved", sessionId, turnId: pending.turnId, requestId, decision });
  }

  private async reconcileCompletedPlanEntry(
    requestId: string, pending: PendingModeChange, error: unknown,
  ): Promise<boolean> {
    const session = this.sessions.get(pending.sessionId);
    if (!pending.automatic || pending.decision !== "accept" || pending.targetMode !== "plan"
      || this.provider.getAgentFamily?.() !== "traex" || !session?.rolloutPath
      || !(error instanceof AppServerRequestError) || error.method !== "mode/change/respond" || error.code !== -32600
      || error.serverMessage !== `failed to respond to mode change request: No pending mode change found for request_id: ${pending.requestId}`) {
      return false;
    }
    const toolCallId = pending.sourceToolCallId ?? pending.requestId;
    for (const waitMs of [0, 100, 200]) {
      if (waitMs) await delay(waitMs);
      if (this.modeChanges.get(requestId) !== pending || this.sessions.get(pending.sessionId) !== session
        || session.activeTurnId !== pending.turnId) return false;
      try {
        if (!await hasCompletedTraePlanEntry(session.rolloutPath, pending.turnId, toolCallId)) continue;
        if (this.modeChanges.get(requestId) !== pending || this.sessions.get(pending.sessionId) !== session
          || session.activeTurnId !== pending.turnId) return false;
        this.logger.info({ sessionId: pending.sessionId, turnId: pending.turnId, requestId, toolCallId },
          "Verified that TraeX already completed the automatic plan-mode entry.");
        return true;
      } catch (verificationError) {
        this.logger.debug({ error: verificationError, sessionId: pending.sessionId, requestId },
          "Could not verify TraeX plan-mode entry from the rollout tail.");
      }
    }
    return false;
  }

  async listSkills(cwd: string, forceReload = false): Promise<RuntimeSkills> {
    const response = await (await this.client()).request("skills/list", { cwds: [cwd], forceReload }, CONTROL_REQUEST_TIMEOUT_MS);
    const skill = skillReferenceSchema.extend({
      description: z.string().default(""), shortDescription: z.string().optional(), scope: z.string(), enabled: z.boolean(),
      interface: z.object({ shortDescription: z.string().optional() }).nullish(),
    }).strip();
    const result = z.object({ data: z.array(z.object({
      cwd: z.string(), skills: z.array(skill), errors: z.array(z.object({ path: z.string(), message: z.string() })).default([]),
    })) }).parse(response);
    const normalized = (value: string) => process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value);
    const entry = result.data.find(item => normalized(item.cwd) === normalized(cwd));
    if (!entry) throw new Error("Agent 未返回当前项目的技能列表。");
    return { skills: entry.skills.map(item => ({ name: item.name, path: item.path, scope: item.scope, enabled: item.enabled,
      description: item.interface?.shortDescription ?? item.shortDescription ?? item.description })), errors: entry.errors };
  }

  async listModels(modelProvider?: string, fallbackModel?: string): Promise<ModelOption[]> {
    return (await this.listModelsWithStatus(modelProvider, fallbackModel)).models;
  }

  async listModelsWithStatus(modelProvider?: string, fallbackModel?: string): Promise<ModelListResult> {
    const requestedProvider = modelProvider?.trim();
    const agentFamily = this.provider.getAgentFamily?.();
    if (!requestedProvider
      || (requestedProvider === BUILT_IN_CODEX_PROVIDER_ID && agentFamily !== "traex")
      || (requestedProvider === BUILT_IN_TRAEX_PROVIDER_ID && agentFamily === "traex")) {
      return { models: await this.listCatalogModels() };
    }
    const config = await this.readConfig();
    const configuredProviders = isRecord(config.model_providers) ? config.model_providers : {};
    const providerConfig = configuredProviders[requestedProvider];
    let catalog: ModelOption[] = [];
    try {
      catalog = await this.listCatalogModels();
    } catch (error) {
      this.logger.warn({ error, modelProvider: requestedProvider },
        "Failed to read the App Server model catalog while discovering Provider models.");
    }
    const configuredDefaultModel = stringValue(config.model_provider)?.trim() === requestedProvider
      ? stringValue(config.model)?.trim()
      : undefined;
    try {
      const models = await fetchProviderModels({
        providerId: requestedProvider,
        config: (isRecord(providerConfig) ? providerConfig : {}) as ProviderModelConfig,
        catalog,
        configuredDefaultModel,
        environmentValue: (name) => this.provider.getEnvironmentVariable?.(name) ?? process.env[name],
      });
      return { models };
    } catch (error) {
      const fallback = fallbackProviderModel(catalog, fallbackModel, configuredDefaultModel);
      if (!fallback) throw error;
      this.logger.warn({ error, modelProvider: requestedProvider, fallbackModel: fallback.id },
        "Provider model discovery failed; using the current or configured model as a fallback.");
      return {
        models: [fallback],
        warning: `${error instanceof Error ? error.message : "Provider 模型列表读取失败。"} 暂时仅显示当前或已配置模型，服务可用性未确认。`,
      };
    }
  }

  private async listCatalogModels(): Promise<ModelOption[]> {
    const client = await this.client();
    if (this.provider.getAgentFamily?.() !== "traex") return this.fetchCatalogModels(client);
    const cached = this.modelCatalog;
    if (cached?.client === client && Date.now() < cached.expiresAt) return cached.result;
    const entry = { client, expiresAt: Infinity, result: this.fetchCatalogModels(client) };
    this.modelCatalog = entry;
    try {
      const models = await entry.result;
      entry.expiresAt = Date.now() + MODEL_CATALOG_TTL_MS;
      return models;
    } catch (error) {
      if (this.modelCatalog === entry) this.modelCatalog = undefined;
      throw error;
    }
  }

  private async fetchCatalogModels(client: AppServerClient): Promise<ModelOption[]> {
    const response = await client.request<{
      data: Array<{
        id: string;
        displayName?: string;
        inputModalities?: string[];
        isDefault?: boolean;
        supportedReasoningEfforts?: Array<{ reasoningEffort: string; description?: string }>;
        defaultReasoningEffort?: string;
        businessMetadata?: unknown;
      }>;
    }>(
      "model/list",
      this.provider.getAgentFamily?.() === "traex" ? { forceRefresh: true } : {},
    );
    return response.data.filter((model) => model.id).map((model) => ({
      id: model.id,
      displayName: model.displayName,
      ...(Array.isArray(model.inputModalities) ? { inputModalities: model.inputModalities } : {}),
      isDefault: model.isDefault,
      supportedReasoningEfforts: (model.supportedReasoningEfforts ?? []).map((option) => ({
        value: option.reasoningEffort,
        description: option.description,
      })),
      defaultReasoningEffort: model.defaultReasoningEffort,
      ...modelContextMetadata(model.businessMetadata),
    }));
  }

  async readSubscriptionQuota(localSessionId?: string, provider?: string) {
    if (this.released || this.releaseInFlight) return;
    if (!this.attachedClient && this.provider.getAgentFamily?.() !== "codex") return;
    const client = this.attachedClient ?? await this.client();
    const session = localSessionId ? this.sessions.get(localSessionId) : undefined;
    if (session?.modelProvider && provider && session.modelProvider !== provider) return;
    const threadId = session && !session.needsResume ? session.remoteSessionId : undefined;
    return this.quota.read(client, threadId, provider ?? session?.modelProvider);
  }

  async listModelProviders(): Promise<ModelProviderOption[]> {
    const config = await this.readConfig();
    const defaultProvider = stringValue(config.model_provider)?.trim();
    const configuredProviders = isRecord(config.model_providers) ? config.model_providers : {};
    const providers = new Map<string, ModelProviderOption>();
    for (const [id, value] of Object.entries(configuredProviders)) {
      if (!id.trim()) continue;
      const displayName = isRecord(value) ? stringValue(value.name)?.trim() : undefined;
      providers.set(id, {
        id,
        ...(displayName ? { displayName } : {}),
        ...(id === defaultProvider ? { isDefault: true } : {}),
      });
    }
    if (this.provider.getAgentFamily?.() === "codex" && !providers.has(BUILT_IN_CODEX_PROVIDER_ID)) {
      providers.set(BUILT_IN_CODEX_PROVIDER_ID, {
        id: BUILT_IN_CODEX_PROVIDER_ID,
        displayName: "OpenAI",
        ...(!defaultProvider ? { isDefault: true } : {}),
      });
    }
    if (defaultProvider && !providers.has(defaultProvider)) {
      providers.set(defaultProvider, { id: defaultProvider, isDefault: true });
    }
    return [...providers.values()].sort((left, right) =>
      Number(Boolean(right.isDefault)) - Number(Boolean(left.isDefault)) || left.id.localeCompare(right.id),
    );
  }

  private async readConfig(): Promise<Record<string, unknown>> {
    const response = await (await this.client()).request<{ config?: Record<string, unknown> }>(
      "config/read",
      {},
      CONTROL_REQUEST_TIMEOUT_MS,
    );
    return response.config ?? {};
  }

  onEvent(listener: (event: RuntimeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async release(options: { force?: boolean } = {}): Promise<RuntimeReleaseResult> {
    if (this.releaseInFlight) return this.releaseInFlight;
    const activeSessionIds = [...this.sessions.values()]
      .filter((session) => Boolean(session.activeTurnId) || this.sessionOperations.has(session.localSessionId))
      .map((session) => session.localSessionId);
    if ((activeSessionIds.length > 0 || this.backgroundThreads.size > 0) && options.force !== true) {
      return { status: "busy", activeSessionIds };
    }

    const operation = (async (): Promise<RuntimeReleaseResult> => {
      this.handleDisconnect(new Error("App Server released by user."), true);
      if (this.provider.release) await this.provider.release();
      else this.provider.close();
      return { status: "released" };
    })();
    this.releaseInFlight = operation;
    try {
      return await operation;
    } finally {
      if (this.releaseInFlight === operation) this.releaseInFlight = undefined;
    }
  }

  close(): void {
    this.providerProxy.close();
    this.providerRoutes.clear();
    for (const tracker of this.subagents.values()) tracker.dispose();
    this.subagents.clear();
    this.endBackgroundThreads();
    this.unsubscribe?.();
    this.unsubscribeDisconnect?.();
    for (const pending of this.approvals.values()) pending.resolve({ decision: "cancel" });
    this.approvals.clear();
    this.modeChanges.clear();
    this.sessionSyncs.clear();
    this.sessions.clear();
    this.provider.close();
  }

  private async client(): Promise<AppServerClient> {
    if (this.releaseInFlight) await this.releaseInFlight;
    const client = await this.provider.getClient();
    if (client !== this.attachedClient) this.attachClient(client);
    return client;
  }

  private attachClient(client: AppServerClient): void {
    this.unsubscribe?.();
    this.modelCatalog = undefined;
    this.quota.clear();
    this.released = false;
    this.attachedClient = client;
    this.unsubscribe = client.onNotification((method, params) => this.handleNotification(method, params));
    for (const method of [
      "item/commandExecution/requestApproval",
      "item/fileChange/requestApproval",
      "item/permissions/requestApproval",
    ]) {
      client.registerRequestHandler(method, (params, id) => this.handleApproval(params, id));
    }
  }

  private handleNotification(method: string, params: unknown): void {
    if (isRecord(params) && typeof params.threadId === "string" && this.backgroundThreads.has(params.threadId)) {
      if (method === "thread/closed") {
        this.backgroundThreads.get(params.threadId)?.abort();
        this.backgroundThreads.delete(params.threadId);
      }
      return;
    }
    if (method === "account/updated" || method === "account/rateLimits/updated") {
      this.quota.clear();
      return;
    }
    if (method === "thread/name/updated" && isRecord(params)) {
      const threadId = stringValue(params.threadId);
      const title = normalizeTaskTitle(stringValue(params.threadName));
      if (!threadId || !title) return;
      const session = [...this.sessions.values()].find((candidate) => candidate.remoteSessionId === threadId);
      if (!session) return;
      session.title = title;
      this.emit({ type: "session_metadata_updated", sessionId: session.localSessionId, title });
      return;
    }
    if (method === "thread/closed" && isRecord(params)) {
      for (const session of this.sessions.values()) {
        if (session.ephemeral && session.remoteSessionId === params.threadId) this.endTemporarySession(session);
      }
      return;
    }
    if (method === "thread/status/changed" && isRecord(params)) {
      const threadId = stringValue(params.threadId);
      const status = isRecord(params.status) ? stringValue(params.status.type) : undefined;
      const session = [...this.sessions.values()].find((candidate) => candidate.remoteSessionId === threadId);
      if (session?.activeTurnId && status && status !== "active") {
        void this.synchronizeSession(session.localSessionId).catch((error: unknown) => {
          this.logger.warn({ error, sessionId: session.localSessionId, status }, "Failed to reconcile App Server thread status.");
        });
      }
      return;
    }
    if ((method === "item/started" || method === "item/completed") && isRecord(params) && isRecord(params.item)) {
      const session = [...this.sessions.values()].find(candidate => candidate.remoteSessionId === params.threadId);
      const deferred = session?.deferredTurnStart;
      if (session && !session.startingTurn && session.terminalTurnIds.size && this.provider.getAgentFamily?.() === "traex"
        && typeof params.turnId === "string" && session.activeTurnId !== params.turnId && params.item.type === "taskNotification") {
        this.ignoreBackgroundTurn(session, params.turnId);
        return;
      }
      if (session && deferred && deferred.turnId === params.turnId && params.item.type === "userMessage") {
        this.adoptTurn(session, deferred.turnId, deferred.startedAt ?? Date.now());
      }
    }
    const mapped = mapCodexNotification(method, params);
    if (!mapped) return;
    if ((mapped.kind === "turn_started" || mapped.kind === "terminal") && this.subagents.size) {
      const turn = isRecord(params) && isRecord(params.turn) ? params.turn : undefined;
      for (const tracker of this.subagents.values()) {
        tracker.childTurn(mapped.threadId, {
          id: mapped.turnId, status: mapped.kind === "turn_started" ? "inProgress"
            : mapped.status === "cancelled" ? "interrupted" : mapped.status,
          startedAt: typeof turn?.startedAt === "number" ? turn.startedAt : undefined,
          completedAt: typeof turn?.completedAt === "number" ? turn.completedAt : undefined,
        });
      }
    }
    const session = [...this.sessions.values()].find((candidate) => candidate.remoteSessionId === mapped.threadId);
    if (!session || session.ignoredTurnIds.has(mapped.turnId)) return;
    if (session.deferredTurnStart?.turnId === mapped.turnId && mapped.kind !== "turn_started") {
      if (mapped.kind === "terminal" && isRecord(params) && isRecord(params.turn) && isTaskNotificationTurn(params.turn.items)) {
        this.ignoreBackgroundTurn(session, mapped.turnId);
        return;
      }
      // Telemetry is not evidence of a new user turn. TraeX can send it before taskNotification.
      if (mapped.kind === "model_queue" || mapped.kind === "token_usage" || mapped.kind === "context_compaction"
        || mapped.kind === "runtime_error" || mapped.kind === "plan") return;
      this.adoptTurn(session, mapped.turnId, session.deferredTurnStart.startedAt ?? Date.now());
    }
    if (session.terminalTurnIds.has(mapped.turnId)) {
      this.logger.debug(
        { sessionId: session.localSessionId, turnId: mapped.turnId, method },
        "Ignoring a replayed terminal App Server turn event.",
      );
      return;
    }
    if (mapped.kind === "turn_started") {
      if (session.activeTurnId === mapped.turnId) {
        session.activeTurnStartedAt ??= mapped.startedAt;
        return;
      }
      if (
        session.activeTurnId
        && session.activeTurnStartedAt !== undefined
        && mapped.startedAt !== undefined
        && mapped.startedAt < session.activeTurnStartedAt
      ) {
        this.logger.debug(
          {
            sessionId: session.localSessionId,
            activeTurnId: session.activeTurnId,
            activeTurnStartedAt: session.activeTurnStartedAt,
            notificationTurnId: mapped.turnId,
            notificationStartedAt: mapped.startedAt,
          },
          "Ignoring a replayed historical App Server turn start.",
        );
        return;
      }
      // TraeX may start a notification-only turn after the requested work has ended.
      // Wait for its first item before publishing a new turn; turn/start replies adopt normal requests directly.
      if (!session.activeTurnId && !session.startingTurn && session.terminalTurnIds.size && this.provider.getAgentFamily?.() === "traex") {
        session.deferredTurnStart = mapped;
        if (isRecord(params) && isRecord(params.turn)) {
          if (isTaskNotificationTurn(params.turn.items)) this.ignoreBackgroundTurn(session, mapped.turnId);
          else if (Array.isArray(params.turn.items) && params.turn.items.some(item => isRecord(item) && item.type === "userMessage")) {
            this.adoptTurn(session, mapped.turnId, mapped.startedAt ?? Date.now());
          }
        }
        return;
      }
      if (session.activeTurnId) this.supersedeTurn(session, session.activeTurnId);
      this.adoptTurn(session, mapped.turnId, mapped.startedAt ?? Date.now());
      return;
    }
    if (mapped.kind === "model_queue" && session.activeTurnId !== mapped.turnId) return;
    if (!session.activeTurnId || session.activeTurnId !== mapped.turnId) {
      this.logger.debug(
        { sessionId: session.localSessionId, activeTurnId: session.activeTurnId, notificationTurnId: mapped.turnId, method },
        "Ignoring out-of-order App Server notification and scheduling reconciliation.",
      );
      void this.synchronizeSession(session.localSessionId).catch((error: unknown) => {
        this.logger.warn({ error, sessionId: session.localSessionId }, "Failed to reconcile out-of-order App Server notification.");
      });
      return;
    }
    const sessionId = session.localSessionId;
    if (mapped.kind === "subagent_activity" || (mapped.kind === "tool" && mapped.collaboration)) {
      this.observeCollaboration(session, mapped, Date.now());
      return;
    }
    if (this.subagents.get(sessionId)?.waiting) return;
    if (mapped.kind === "model_queue") {
      this.updateModelQueue(session, mapped.turnId, mapped.queue);
    } else if (mapped.kind === "mode_change_requested") {
      const requestId = `mode:${mapped.threadId}:${mapped.requestId}`;
      if (session.modeChangeRequestIds.has(requestId)) return;
      session.modeChangeRequestIds.add(requestId);
      const pending: PendingModeChange = {
        sessionId, turnId: mapped.turnId, requestId: mapped.requestId,
        targetMode: mapped.targetMode, responding: false,
        sourceToolCallId: mapped.sourceToolCallId ?? undefined,
      };
      this.modeChanges.set(requestId, pending);
      const automatic = session.permissionMode === "auto" && this.provider.getAgentFamily?.() === "traex";
      const request: ApprovalRequest = {
        id: requestId,
        kind: "mode_change",
        ...(automatic ? { automatic: true } : {}),
        title: mapped.targetMode === "default" ? "确认方案并开始执行" : "确认进入规划模式",
        reason: [mapped.reason, ...(mapped.allowedPrompts ?? []).map((entry) => `- ${entry.tool}: ${entry.prompt}`)]
          .filter(Boolean).join("\n"),
        options: [
          { id: "accept", label: mapped.targetMode === "default" ? "Approve Plan" : "Enter Plan Mode" },
          { id: "decline", label: "Reject" },
          { id: "cancel", label: "Cancel Request" },
        ],
      };
      this.emit({ type: "approval_requested", sessionId, turnId: mapped.turnId, request });
      if (automatic) {
        void this.resolveApproval(sessionId, requestId, "accept", true).catch((error: unknown) => {
          if (this.modeChanges.get(requestId) !== pending || session.activeTurnId !== mapped.turnId) return;
          this.logger.warn({ error, sessionId, requestId, turnId: mapped.turnId, targetMode: mapped.targetMode,
            sourceToolCallId: pending.sourceToolCallId }, "Failed to automatically approve the TraeX mode change.");
          this.emit({ type: "approval_requested", sessionId, turnId: mapped.turnId,
            request: { ...request, automatic: false, reason: ["自动同意失败，请手动确认。", request.reason].filter(Boolean).join("\n\n") } });
        });
      }
    } else if (mapped.kind === "mode_change_resolved") {
      const requestId = `mode:${mapped.threadId}:${mapped.requestId}`;
      const pending = this.modeChanges.get(requestId);
      if (!pending || pending.sessionId !== sessionId || pending.turnId !== mapped.turnId
        || pending.targetMode !== mapped.targetMode) return;
      this.confirmPlanContinuation(pending, mapped.decision === "approved" ? "accept" : "decline");
      this.modeChanges.delete(requestId);
      this.emit({
        type: "approval_resolved", sessionId, turnId: mapped.turnId, requestId,
        decision: mapped.decision === "approved" ? "accept" : mapped.decision === "rejected" ? "decline" : "cancel",
        ...(pending.automatic && mapped.decision === "approved" ? { automatic: true } : {}),
      });
    } else if (mapped.kind === "token_usage") {
      this.emit({
        type: "token_usage_updated",
        sessionId,
        turnId: mapped.turnId,
        lastTokens: mapped.lastTokens,
        cumulativeTokens: mapped.cumulativeTokens,
        lastTotalTokens: mapped.lastTotalTokens,
        cumulativeTotalTokens: mapped.cumulativeTotalTokens,
        lastCachedTokens: mapped.lastCachedTokens,
        cumulativeCachedTokens: mapped.cumulativeCachedTokens,
        outputTokensPerSecond: session.outputRate.sample(mapped.lastOutputTokens, mapped.cumulativeOutputTokens),
        contextTokens: mapped.contextTokens,
      });
    } else if (mapped.kind === "context_compaction") {
      this.emit({
        type: "context_compaction",
        sessionId,
        turnId: mapped.turnId,
        phase: mapped.phase,
        compactionId: mapped.compactionId,
        timestampMs: mapped.timestampMs,
        turnCount: session.turnCount,
        storageBytes: this.getSessionStorageBytes(sessionId, session.remoteSessionId),
      });
    } else if (mapped.kind === "agent_message_phase") {
      session.messagePhases.set(mapped.itemId, mapped.phase);
      if (mapped.phase === "final_answer") this.promoteUnphasedMessage(session, mapped.turnId, mapped.itemId);
      else if (session.unphasedFinalMessageId === mapped.itemId) session.unphasedFinalMessageId = undefined;
    } else if (mapped.kind === "agent_delta") {
      this.clearPlanContinuation(session, mapped.turnId);
      const phase = session.messagePhases.get(mapped.itemId);
      if (phase !== "final_answer") {
        // Providers may omit phase. Keep their text in sequence until a tool or completion disambiguates it.
        if (phase === undefined) {
          session.unphasedMessages.set(mapped.itemId, (session.unphasedMessages.get(mapped.itemId) ?? "") + mapped.text);
          session.unphasedFinalMessageId = mapped.itemId;
        }
        this.emit({
          type: "progress",
          sessionId,
          turnId: mapped.turnId,
          activityId: `commentary:${mapped.itemId}`,
          text: mapped.text,
          append: true,
        });
      } else {
        session.finalText += mapped.text;
        this.emit({ type: "agent_text_delta", sessionId, turnId: mapped.turnId, text: mapped.text });
      }
    } else if (mapped.kind === "runtime_error") {
      this.logger.warn({ sessionId, turnId: mapped.turnId, willRetry: mapped.willRetry, error: mapped.message },
        "App Server reported a turn error.");
      // Only turn/completed terminates the turn; native retries keep the same progress card.
      this.emit({
        type: "progress",
        sessionId,
        turnId: mapped.turnId,
        activityId: `commentary:runtime-error:${mapped.turnId}`,
        text: `${mapped.willRetry ? "运行请求出错，Agent 正在重试" : "运行请求失败，等待 Agent 返回最终状态"}：${mapped.message}`,
        append: false,
        severity: "warning",
      });
    } else if (mapped.kind === "reasoning_delta") {
      this.emit({ type: "reasoning_delta", sessionId, turnId: mapped.turnId,
        itemId: mapped.itemId, contentIndex: mapped.contentIndex, text: mapped.text });
    } else if (mapped.kind === "reasoning_completed") {
      this.emit({ type: "reasoning_completed", sessionId, turnId: mapped.turnId,
        itemId: mapped.itemId, summary: mapped.summary, content: mapped.content });
    } else if (mapped.kind === "progress") {
      this.emit({
        type: "progress",
        sessionId,
        turnId: mapped.turnId,
        activityId: mapped.activityId,
        ...(mapped.reasoning ? { reasoning: mapped.reasoning } : {}),
        text: mapped.text,
        append: mapped.append,
      });
    } else if (mapped.kind === "plan") {
      let steps = mapped.steps;
      if (mapped.source === "taskV2" && this.provider.getAgentFamily?.() === "traex") {
        session.traeTaskPlan ??= new TraeTaskPlan(
          session.remoteSessionId, this.provider.getEnvironmentVariable?.("TRAE_HOME"),
        );
        steps = session.traeTaskPlan.forTurn(mapped.turnId, session.activeTurnStartedAt, steps);
      }
      this.emit({ type: "plan_updated", sessionId, turnId: mapped.turnId, steps });
    } else if (mapped.kind === "tool") {
      // A backend that resumes tool execution itself needs no client handoff.
      if (mapped.phase === "started") this.clearPlanContinuation(session, mapped.turnId);
      if (mapped.phase === "started") session.unphasedFinalMessageId = undefined;
      if (
        mapped.phase === "updated"
        && mapped.tool.kind === "image_generation"
        && mapped.tool.status === "completed"
        && mapped.tool.imagePath
      ) {
        session.generatedImagePaths = uniqueStrings([...session.generatedImagePaths, mapped.tool.imagePath]);
      }
      this.emit({
        type: mapped.phase === "started" ? "tool_started" : "tool_updated",
        sessionId,
        turnId: mapped.turnId,
        tool: mapped.tool,
      });
    } else if (mapped.kind === "tool_output_delta") {
      this.emit({
        type: "tool_output_delta",
        sessionId,
        turnId: mapped.turnId,
        toolId: mapped.toolId,
        delta: mapped.delta,
      });
    } else if (mapped.kind === "terminal") {
      if (mapped.status === "completed" && isRecord(params) && isRecord(params.turn)) {
        this.replayCollaborations(session, mapped.turnId, params.turn.items, session.activeTurnStartedAt);
      }
      for (const activity of mapped.taskNotifications ?? []) {
        this.emit({ type: "progress", sessionId, turnId: mapped.turnId, ...activity, append: false });
      }
      if (mapped.status === "completed" && !session.finalText && session.unphasedFinalMessageId) {
        this.promoteUnphasedMessage(session, mapped.turnId, session.unphasedFinalMessageId);
      }
      session.unphasedMessages.clear();
      session.unphasedFinalMessageId = undefined;
      session.messagePhases.clear();
      session.responseFailureTurnId = mapped.status === "failed" && mapped.error
        && this.provider.getAgentFamily?.() === "codex" && isResponseContinuationError(mapped.error)
        ? mapped.turnId : undefined;
      if (mapped.status !== "completed") this.clearActiveTurn(session, mapped.turnId, mapped.status === "cancelled");
      if (mapped.status === "cancelled") {
        this.emit({ type: "turn_cancelled", sessionId, turnId: mapped.turnId });
      } else if (mapped.status === "failed") {
        this.emit({ type: "turn_failed", sessionId, turnId: mapped.turnId, message: mapped.error ?? "App Server turn failed." });
      } else {
        const finalResponse = appendModelSwitchGuidance(
          appendGeneratedImageMarkdown(session.finalText || mapped.taskNotificationFinalResponse || "", session.generatedImagePaths),
          session.model,
        );
        this.completeAfterSubagents(session, mapped.turnId, finalResponse, mapped.durationMs);
      }
      session.generatedImagePaths = [];
    }
  }

  private observeCollaboration(session: CodexSession, mapped: Extract<MappedCodexNotification, { kind: "tool" | "subagent_activity" }>, since: number): void {
    const { localSessionId: sessionId } = session;
    const { turnId } = mapped;
    let tracker = this.subagents.get(sessionId);
    if (!tracker) {
      tracker = new SubagentTracker(turnId, text => this.emit({
        type: "progress", activityId: "subagents:" + turnId, text, sessionId, turnId, append: false,
      }), async id => {
        const client = this.attachedClient;
        if (client) return (await this.readLatestThreadTurns(client, id, "summary"))[0];
      });
      this.subagents.set(sessionId, tracker);
    }
    if (mapped.kind === "subagent_activity") {
      tracker.activity(mapped.agentThreadId, mapped.activity, since, mapped.eventId);
    } else if (mapped.collaboration && tracker.observe(mapped.tool, mapped.collaboration, since)) {
      if (mapped.phase === "started") {
        this.clearPlanContinuation(session, turnId);
        session.unphasedFinalMessageId = undefined;
      }
      this.emit({ type: mapped.phase === "started" ? "tool_started" : "tool_updated", sessionId, turnId, tool: mapped.tool });
    }
  }

  private replayCollaborations(session: CodexSession, turnId: string, items: unknown, startedAt?: number): void {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (item?.type !== "collabAgentToolCall" && item?.type !== "subAgentActivity") continue;
      const mapped = mapCodexNotification("item/completed", { threadId: session.remoteSessionId, turnId, item });
      if (mapped?.kind === "tool" || mapped?.kind === "subagent_activity") {
        this.observeCollaboration(session, mapped, startedAt ?? Date.now());
      }
    }
  }

  private clearActiveTurn(session: CodexSession, turnId: string, interrupted = false): void {
    session.activeTurnId = undefined;
    session.activeTurnStartedAt = undefined;
    session.terminalTurnIds.add(turnId);
    if (session.userStopTurnId !== turnId) return;
    session.userStopTurnId = undefined;
    if (!interrupted) return;

    // Reserve the thread before publishing cancellation: listeners may immediately start queued work.
    const { localSessionId, remoteSessionId } = session;
    const client = this.attachedClient;
    void this.runSessionOperation(localSessionId, async () => {
      if (!client || client !== this.attachedClient || this.sessions.get(localSessionId) !== session
        || session.remoteSessionId !== remoteSessionId || session.activeTurnId || session.needsResume) return;
      await client.request("thread/inject_items", {
        threadId: remoteSessionId,
        items: [{ type: "message", role: "developer", content: [{ type: "input_text", text: USER_STOP_CONTEXT }] }],
      }, SYNC_REQUEST_TIMEOUT_MS);
    }).catch((error: unknown) => {
      this.logger.warn({ error, localSessionId, remoteSessionId, turnId }, "Failed to record user cancellation in App Server history.");
    });
  }

  private completeAfterSubagents(session: CodexSession, turnId: string, finalResponse: string, durationMs?: number): void {
    const sessionId = session.localSessionId;
    const tracker = this.subagents.get(sessionId);
    const endedAt = Date.now();
    const finish = (outcome: "completed" | "failed" | "unknown", extraMs = 0) => {
      if (this.sessions.get(sessionId) !== session || session.activeTurnId !== turnId) return;
      this.clearActiveTurn(session, turnId);
      if (outcome === "unknown") {
        this.emit({ type: "turn_status_unknown", sessionId, turnId, message: "无法确认子代理的执行结果，请检查子代理状态。" });
      } else if (outcome === "failed") {
        this.emit({ type: "turn_failed", sessionId, turnId, message: "子代理执行失败或已中断。" });
      } else {
        this.emit({ type: "turn_completed", sessionId, turnId, finalResponse,
          durationMs: durationMs === undefined ? undefined : durationMs + extraMs });
      }
    };
    if (!tracker?.wait(outcome => finish(outcome, Math.max(0, Date.now() - endedAt)))) finish("completed");
  }

  private handleApproval(params: unknown, id: string | number): Promise<{ decision: ApprovalDecision }> {
    if (!isRecord(params)) return Promise.resolve({ decision: "decline" });
    const threadId = stringValue(params.threadId);
    const turnId = stringValue(params.turnId);
    const session = [...this.sessions.values()].find((candidate) => candidate.remoteSessionId === threadId);
    if (!session || !turnId) return Promise.resolve({ decision: "decline" });
    if (session.permissionMode === "auto") return Promise.resolve({ decision: "accept" });
    const requestId = String(id);
    const response = new Promise<{ decision: ApprovalDecision }>((resolve) => {
      this.approvals.set(requestId, { sessionId: session.localSessionId, turnId, resolve });
    });
    this.emit({
      type: "approval_requested",
      sessionId: session.localSessionId,
      turnId,
      request: {
        id: requestId,
        title: stringValue(params.command) ?? "Agent approval request",
        command: stringValue(params.command),
        reason: stringValue(params.reason),
        options: [
          { id: "accept", label: "允许一次" },
          { id: "acceptForSession", label: "本会话允许" },
          { id: "decline", label: "拒绝" },
          { id: "cancel", label: "取消任务" },
        ],
      },
    });
    return response;
  }

  private promoteUnphasedMessage(session: CodexSession, turnId: string, itemId: string): void {
    const text = session.unphasedMessages.get(itemId);
    if (text === undefined) return;
    session.unphasedMessages.delete(itemId);
    if (session.unphasedFinalMessageId === itemId) session.unphasedFinalMessageId = undefined;
    session.finalText += text;
    this.emit({
      type: "agent_text_delta", sessionId: session.localSessionId, turnId, text,
      replacesActivityId: `commentary:${itemId}`,
    });
  }

  private async resolveReasoningEffort(
    input: CreateRuntimeSessionInput,
    response: ThreadResponse,
  ): Promise<string | undefined> {
    if (input.reasoningEffort) return input.reasoningEffort;
    if (response.reasoningEffort) return response.reasoningEffort;
    const model = input.model ?? response.model;
    const models = await this.listModels(input.modelProvider ?? response.modelProvider, model);
    const selected = models.find((item) => item.id === model) ?? models.find((item) => item.isDefault);
    return selected ? modelWithContext(selected, input.modelBackendVariant).defaultReasoningEffort : undefined;
  }

  private async ensureSessionResumed(session: CodexSession, client: AppServerClient): Promise<void> {
    if (session.settingsRecoveryError) throw new Error(session.settingsRecoveryError);
    if (!session.needsResume) return;
    if (session.ephemeral) throw new Error("临时对话已结束，请新建任务。");
    await this.resumeAppServerSession(session, client);
    session.needsResume = false;
  }

  private async resumeAppServerSession(session: CodexSession, client: AppServerClient): Promise<void> {
    const response = await this.openSessionThread(client, "thread/resume", session, {
      threadId: session.remoteSessionId,
      excludeTurns: true,
      cwd: session.cwd,
      model: session.model,
      ...(session.modelProvider ? { modelProvider: session.modelProvider } : {}),
      ...threadLifecycleParams(session),
      ...permissionParams(session.permissionMode),
    });
    assertProviderSettingsApplied(response, { modelProvider: session.modelProvider });
    session.workspaceSandboxPolicy = workspaceSandboxFromResponse(response.sandbox);
    session.historyMode = response.thread.historyMode;
    session.rolloutPath = stringValue(response.thread.path)?.trim() || session.rolloutPath;
  }

  private async turnSandboxPolicy(session: CodexSession, client: AppServerClient): Promise<TurnSandboxPolicy> {
    if (session.permissionMode === "auto") return { type: "dangerFullAccess" };
    if (!session.workspaceSandboxPolicy) {
      // Resolve project-specific options once, without resuming or scanning history.
      const response = await client.request<{ config?: unknown }>("config/read", {
        cwd: session.cwd, includeLayers: false,
      }, CONTROL_REQUEST_TIMEOUT_MS);
      session.workspaceSandboxPolicy = workspaceSandboxFromConfig(response.config);
    }
    const policy = session.workspaceSandboxPolicy;
    if (!session.runtimeWorkspaceRoots?.length) return policy;
    return { ...policy, writableRoots: [...new Set([...policy.writableRoots, ...session.runtimeWorkspaceRoots.slice(1)])] };
  }

  private async synchronizeSessionNow(sessionId: string): Promise<RuntimeSession> {
    const session = this.requireSession(sessionId);
    // Ephemeral threads have no rollout to reconcile. Their live notifications are authoritative.
    if (session.ephemeral || this.subagents.get(sessionId)?.waiting) return session;
    const client = await this.client();
    const response = await client.request<ThreadReadResponse>(
      "thread/read",
      { threadId: session.remoteSessionId, includeTurns: false },
      SYNC_REQUEST_TIMEOUT_MS,
    );
    const turns = await this.readLatestThreadTurns(client, session.remoteSessionId, "full");
    const thread = { ...response.thread, turns };
    this.reconcileThreadSnapshot(session, thread);
    return { ...session, remoteSummary: await this.decorateRemoteSession(session.remoteSessionId, remoteSessionSummary(thread)) };
  }

  private reconcileThreadSnapshot(session: CodexSession, thread: ThreadReadResponse["thread"]): void {
    if (this.subagents.get(session.localSessionId)?.waiting) return;
    session.rolloutPath = stringValue(thread.path)?.trim() || session.rolloutPath;
    const turns = (Array.isArray(thread.turns) ? thread.turns : []).filter(turn => {
      if (!session.startingTurn && (session.terminalTurnIds.size || session.activeTurnId)
        && this.provider.getAgentFamily?.() === "traex" && turn.id !== session.activeTurnId && isTaskNotificationTurn(turn.items)) {
        this.ignoreBackgroundTurn(session, turn.id);
      }
      return !session.ignoredTurnIds.has(turn.id);
    });
    const latest = turns.at(-1);
    const latestInProgress = [...turns].reverse().find((turn) => turn.status === "inProgress");
    const activeTurnId = session.activeTurnId;

    if (!activeTurnId) {
      const next = latestInProgress && thread.status?.type === "active" ? latestInProgress
        : latest?.id === session.deferredTurnStart?.turnId ? latest : undefined;
      if (next) {
        if (!session.startingTurn && session.terminalTurnIds.size && this.provider.getAgentFamily?.() === "traex") {
          if (isTaskNotificationTurn(next.items)) {
            this.ignoreBackgroundTurn(session, next.id);
            return;
          }
          if (next.status === "inProgress" && (!next.items?.length || next.items.every(item => item.type === "contextCompaction"))) {
            session.deferredTurnStart = { kind: "turn_started", threadId: session.remoteSessionId,
              turnId: next.id, startedAt: turnStartedAt(next) };
            return;
          }
        }
        this.adoptTurn(session, next.id, turnStartedAt(next), false);
        if (next.status !== "inProgress") this.finishSnapshotTurn(session, next);
      }
      return;
    }

    if (latestInProgress?.id === activeTurnId) {
      session.activeTurnStartedAt ??= remoteTurnStartedAt(latestInProgress);
      if (thread.status?.type === "active") return;
      this.supersedeTurn(session, activeTurnId);
      return;
    }
    if (latestInProgress) {
      this.supersedeTurn(session, activeTurnId);
      if (thread.status?.type === "active") {
        this.adoptTurn(session, latestInProgress.id, turnStartedAt(latestInProgress), false);
      }
      return;
    }

    if (!latest) {
      if (thread.status?.type !== "active") {
        session.activeTurnId = undefined;
        session.activeTurnStartedAt = undefined;
        session.messagePhases.clear();
        this.emit({
          type: "turn_status_unknown",
          sessionId: session.localSessionId,
          turnId: activeTurnId,
          message: "The App Server no longer reports this execution in the thread history.",
        });
      }
      return;
    }

    if (latest.id !== activeTurnId) {
      this.supersedeTurn(session, activeTurnId);
      this.adoptTurn(session, latest.id, turnStartedAt(latest), false);
    }
    this.finishSnapshotTurn(session, latest);
  }

  private ignoreBackgroundTurn(session: CodexSession, turnId: string): void {
    session.ignoredTurnIds.add(turnId);
    if (session.deferredTurnStart?.turnId === turnId) session.deferredTurnStart = undefined;
    this.logger.debug({ sessionId: session.localSessionId, turnId }, "Ignoring a background notification turn after task completion.");
  }

  private adoptTurn(session: CodexSession, turnId: string, startedAt: number, observedStart = true): void {
    session.deferredTurnStart = undefined;
    session.ignoredTurnIds.delete(turnId);
    if (!session.knownTurnIds.has(turnId)) {
      session.knownTurnIds.add(turnId);
      if (session.turnCount !== undefined) session.turnCount += 1;
    }
    session.activeTurnId = turnId;
    session.outputRate = new ModelOutputRate(observedStart ? performance.now() : undefined);
    session.modelQueue = undefined;
    session.providerQueues = undefined;
    session.responseFailureTurnId = undefined;
    session.activeTurnStartedAt = startedAt;
    session.planContinuationTurnId = undefined;
    session.modeChangeRequestIds.clear();
    session.unphasedMessages.clear();
    session.unphasedFinalMessageId = undefined;
    session.finalText = "";
    session.generatedImagePaths = [];
    session.messagePhases.clear();
    this.emit({ type: "turn_started", sessionId: session.localSessionId, turnId, startedAt });
  }

  private supersedeTurn(session: CodexSession, turnId: string): void {
    if (this.subagents.get(session.localSessionId)?.waiting) {
      this.emit({ type: "progress", sessionId: session.localSessionId, turnId, activityId: "subagents:" + turnId,
        text: "已停止等待，子代理可能仍在执行。", append: false });
    }
    if (session.activeTurnId === turnId) {
      session.activeTurnId = undefined;
      session.activeTurnStartedAt = undefined;
    }
    session.terminalTurnIds.add(turnId);
    session.messagePhases.clear();
    this.emit({ type: "turn_cancelled", sessionId: session.localSessionId, turnId });
  }

  private finishSnapshotTurn(session: CodexSession, turn: CodexTurnSnapshot): void {
    if (session.activeTurnId !== turn.id) return;
    if (turn.status === "completed") {
      this.replayCollaborations(session, turn.id, turn.items, remoteTurnStartedAt(turn) ?? session.activeTurnStartedAt);
    }
    for (const activity of readTaskNotifications(turn.items)) {
      this.emit({ type: "progress", sessionId: session.localSessionId, turnId: turn.id, ...activity, append: false });
    }
    if (turn.status === "completed") {
      for (const item of finalResponseMessages(turn)) {
        if (item.id) this.promoteUnphasedMessage(session, turn.id, item.id);
      }
    }
    session.unphasedMessages.clear();
    session.unphasedFinalMessageId = undefined;
    if (turn.status !== "completed") this.clearActiveTurn(session, turn.id, turn.status === "interrupted");
    session.messagePhases.clear();
    const failure = formatCodexError(turn.error);
    session.responseFailureTurnId = turn.status === "failed" && failure
      && this.provider.getAgentFamily?.() === "codex" && isResponseContinuationError(failure) ? turn.id : undefined;
    if (turn.status === "interrupted") {
      this.emit({ type: "turn_cancelled", sessionId: session.localSessionId, turnId: turn.id });
      return;
    }
    if (turn.status === "failed") {
      this.emit({
        type: "turn_failed",
        sessionId: session.localSessionId,
        turnId: turn.id,
        message: failure ?? "App Server turn failed.",
      });
      return;
    }
    const generatedImagePaths = uniqueStrings([
      ...session.generatedImagePaths,
      ...extractGeneratedImagePaths(turn),
    ]);
    const finalResponse = appendModelSwitchGuidance(
      appendGeneratedImageMarkdown(
        extractFinalResponse(turn) || session.finalText,
        generatedImagePaths,
      ),
      session.model,
    );
    session.finalText = finalResponse;
    session.generatedImagePaths = [];
    this.completeAfterSubagents(session, turn.id, finalResponse, turn.durationMs ?? undefined);
  }

  private makeSession(
    input: CreateRuntimeSessionInput | ResumeRuntimeSessionInput | ForkRuntimeSessionInput,
    response: ThreadResponse,
    reasoningEffort?: string,
  ): CodexSession {
    return {
      localSessionId: input.localSessionId,
      remoteSessionId: response.thread.id,
      ...(input.ephemeral ? { ephemeral: true } : {}),
      runtimeKind: "codex",
      agentName: input.agentName,
      cwd: input.cwd,
      ...workspaceRootParams(input),
      title: normalizeTaskTitle(response.thread.name)
        ?? input.title
        ?? normalizeTaskTitle(response.thread.preview)
        ?? input.fallbackTitle,
      modelProvider: input.modelProvider ?? response.modelProvider,
      model: input.model ?? response.model,
      modelBackendVariant: Object.hasOwn(input, "modelBackendVariant")
        ? input.modelBackendVariant : response.modelBackendVariant ?? undefined,
      reasoningEffort,
      permissionMode: input.permissionMode,
      activeTurnId: "activeTurnId" in input ? input.activeTurnId : undefined,
      activeTurnStartedAt: undefined,
      outputRate: new ModelOutputRate(),
      terminalTurnIds: new Set(
        "lastTurnStatus" in input
        && input.lastTurnId
        && input.lastTurnStatus
        && input.lastTurnStatus !== "running"
          ? [input.lastTurnId]
          : [],
      ),
      ignoredTurnIds: new Set(),
      modeChangeRequestIds: new Set(),
      finalText: "",
      generatedImagePaths: [],
      messagePhases: new Map(),
      unphasedMessages: new Map(),
      needsResume: false,
      workspaceSandboxPolicy: workspaceSandboxFromResponse(response.sandbox),
      rolloutPath: stringValue(response.thread.path)?.trim() || undefined,
      historyMode: response.thread.historyMode,
      turnCount: "remoteSessionId" in input ? undefined : 0,
      knownTurnIds: new Set("lastTurnId" in input && input.lastTurnId ? [input.lastTurnId] : []),
    };
  }

  private requireSession(sessionId: string): CodexSession {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error(`Unknown App Server session: ${sessionId}`);
    return session;
  }

  private async runSessionOperation<T>(sessionId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.sessionOperations.get(sessionId);
    const current = (previous ?? Promise.resolve()).catch(() => undefined).then(operation);
    this.sessionOperations.set(sessionId, current);
    try {
      return await current;
    } finally {
      if (this.sessionOperations.get(sessionId) === current) this.sessionOperations.delete(sessionId);
    }
  }

  private requireActiveTurn(sessionId: string, turnId: string): CodexSession {
    const session = this.requireSession(sessionId);
    if (session.activeTurnId !== turnId) throw new Error(`App Server turn is no longer active: ${turnId}`);
    return session;
  }

  private clearPlanContinuation(session: CodexSession, turnId: string): void {
    session.planContinuationTurnId = undefined;
    for (const pending of this.modeChanges.values()) {
      if (pending.sessionId === session.localSessionId && pending.turnId === turnId && pending.responding) {
        pending.continued = true;
      }
    }
  }

  private confirmPlanContinuation(pending: PendingModeChange, decision: ApprovalDecision): void {
    const session = this.sessions.get(pending.sessionId);
    // Do not start work approved in a different client.
    if (session && pending.responding && !pending.continued && pending.decision === "accept" && decision === "accept"
      && pending.targetMode === "default") session.planContinuationTurnId = pending.turnId;
  }

  private updateModelQueue(
    session: CodexSession, turnId: string, queue: ModelQueueStatus,
    source: RuntimeEvent["type"] | "queue/status" | "bridge/queue" | "bridge/output" | "bridge/disconnected" = "queue/status",
  ): void {
    const previous = session.modelQueue;
    const changed = previous?.state !== queue.state || previous?.position !== queue.position
      || previous?.operation !== queue.operation;
    if (!changed && previous?.message === queue.message) return;
    session.modelQueue = queue;
    if (changed) this.logger.info({
      sessionId: session.localSessionId, turnId, state: queue.state, source,
      position: queue.position, operation: queue.operation,
    }, "App Server model queue status changed.");
    const reason = source === "queue/status" || source === "bridge/queue" ? undefined
      : source === "turn_status_unknown" || source === "bridge/disconnected" ? "disconnected"
      : source === "turn_completed" || source === "turn_cancelled" || source === "turn_failed" ? "turn_ended" : "output";
    this.emit({ type: "model_queue_updated", sessionId: session.localSessionId, turnId, queue, timestampMs: Date.now(), reason });
  }

  private emit(event: RuntimeEvent): void {
    const session = this.sessions.get(event.sessionId);
    if (event.type !== "session_metadata_updated" && session?.activeTurnId === event.turnId) {
      session.outputRate.observe(event);
    }
    if (event.type === "turn_completed" || event.type === "turn_cancelled" || event.type === "turn_failed"
        || event.type === "turn_status_unknown") {
      session?.providerQueues?.clear();
      const tracker = this.subagents.get(event.sessionId);
      if (tracker?.turnId === event.turnId) {
        tracker.dispose();
        this.subagents.delete(event.sessionId);
      }
    }
    if (session?.modelQueue && !session.providerQueues?.size && session.modelQueue.state !== "ready" && (
      event.type === "agent_text_delta" && event.text.trim().length > 0
      || event.type === "progress" && event.severity !== "warning"
        && !event.activityId?.startsWith(TASK_NOTIFICATION_ACTIVITY_PREFIX) && event.text.trim().length > 0
      || event.type === "reasoning_delta" && event.text.trim().length > 0
      || event.type === "tool_started"
      || event.type === "token_usage_updated"
      || event.type === "approval_requested"
      || event.type === "turn_completed" || event.type === "turn_cancelled" || event.type === "turn_failed"
      || event.type === "turn_status_unknown"
      || event.type === "context_compaction" && event.phase === "completed"
    )) {
      this.updateModelQueue(session, event.turnId, { state: "ready", operation: session.modelQueue.operation }, event.type);
    }
    if (event.type === "turn_completed" || event.type === "turn_cancelled" || event.type === "turn_failed") {
      for (const [requestId, pending] of this.modeChanges) {
        if (pending.sessionId !== event.sessionId || pending.turnId !== event.turnId) continue;
        if (event.type === "turn_completed" && pending.responding && pending.decision === "accept"
          && pending.targetMode === "default") {
          // The terminal notification may beat the approval RPC response.
          pending.terminalEvent = event;
          return;
        }
        this.modeChanges.delete(requestId);
      }
      const session = this.sessions.get(event.sessionId);
      if (session?.planContinuationTurnId === event.turnId) {
        session.planContinuationTurnId = undefined;
        if (event.type === "turn_completed") event = { ...event, approvedPlan: true };
      }
    }
    for (const listener of this.listeners) listener(event);
  }

  private endTemporarySession(session: CodexSession, released = false): void {
    this.sessions.delete(session.localSessionId);
    session.needsResume = true;
    const turnId = session.activeTurnId;
    if (!turnId) return;
    session.activeTurnId = undefined;
    this.emit({
      type: released ? "turn_cancelled" : "turn_failed",
      sessionId: session.localSessionId, turnId,
      message: "App Server 临时对话已结束，无法恢复本轮。请新建任务。",
    });
  }

  private endBackgroundThreads(): void {
    for (const controller of this.backgroundThreads.values()) controller.abort();
    this.backgroundThreads.clear();
  }

  private handleDisconnect(error: Error, intentionalRelease = false): void {
    for (const route of this.providerRoutes.values()) route.dispose();
    this.providerRoutes.clear();
    this.modelCatalog = undefined;
    this.endBackgroundThreads();
    if (intentionalRelease) this.released = true;
    this.quota.clear();
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.attachedClient = undefined;
    this.modeChanges.clear();
    for (const session of this.sessions.values()) {
      if (session.ephemeral) {
        this.endTemporarySession(session, intentionalRelease);
        continue;
      }
      session.needsResume = true;
      session.deferredTurnStart = undefined;
      session.planContinuationTurnId = undefined;
      session.responseFailureTurnId = undefined;
      const turnId = session.activeTurnId;
      if (!turnId) continue;
      session.activeTurnId = undefined;
      session.activeTurnStartedAt = undefined;
      session.generatedImagePaths = [];
      this.emit({
        type: intentionalRelease ? "turn_cancelled" : "turn_status_unknown",
        sessionId: session.localSessionId,
        turnId,
        message: intentionalRelease
          ? "Task interrupted because Agent Bot released the App Server."
          : `App Server disconnected: ${error.message}`,
      });
    }
    for (const [requestId, pending] of this.approvals) {
      this.approvals.delete(requestId);
      pending.resolve({ decision: "cancel" });
    }
  }
}

interface ThreadResponse {
  thread: { id: string; name?: string | null; preview?: string; path?: string | null; ephemeral?: boolean; historyMode?: "legacy" | "paginated" };
  modelProvider?: string;
  model?: string;
  modelBackendVariant?: string | null;
  reasoningEffort?: string | null;
  sandbox?: unknown;
}

interface ThreadReadResponse {
  thread: CodexThreadSnapshot;
}

interface ThreadListResponse {
  data: CodexThreadSnapshot[];
  nextCursor?: string | null;
}

interface ThreadTurnsListResponse {
  data: CodexTurnSnapshot[];
  nextCursor?: string | null;
}

interface CodexThreadSnapshot {
  id: string;
  agentNickname?: string | null;
  model?: string | null;
  modelBackendVariant?: string | null;
  reasoningEffort?: string | null;
  name?: string | null;
  preview?: string;
  cwd?: string;
  modelProvider?: string;
  source?: unknown;
  createdAt?: number;
  updatedAt?: number;
  recencyAt?: number | null;
  status?: { type?: string };
  forkedFromId?: string | null;
  path?: string | null;
  turns?: CodexTurnSnapshot[];
}

interface CodexTurnSnapshot {
  id: string;
  itemsView?: "summary" | "full";
  completedAt?: number | null;
  status: "completed" | "interrupted" | "failed" | "inProgress";
  items?: Array<{
    id?: string;
    type?: string;
    text?: string;
    content?: Array<{
      type?: string;
      text?: string;
    }>;
    phase?: string | null;
    status?: string;
    savedPath?: string;
  }>;
  error?: { message?: string; additionalDetails?: string | null } | null;
  startedAt?: number | null;
  durationMs?: number | null;
}

function permissionParams(mode: PermissionMode): { approvalPolicy: "never" | "on-request"; sandbox: string } {
  return mode === "auto"
    ? { approvalPolicy: "never", sandbox: "danger-full-access" }
    : { approvalPolicy: "on-request", sandbox: "workspace-write" };
}

const MODEL_SWITCH_GUIDANCE = "请发送 `/model` 切换到其他模型后重试。";

function appendModelSwitchGuidance(response: string, model?: string): string {
  if (!hasKnownCodeModeFailure(response) || response.includes(MODEL_SWITCH_GUIDANCE)) return response;
  const modelLabel = model?.trim() ? ` \`${model.trim()}\`` : "";
  const guidance = `> 当前模型${modelLabel} 的本地工具执行通道异常。${MODEL_SWITCH_GUIDANCE}`;
  return response.trimEnd() ? `${response.trimEnd()}\n\n${guidance}` : guidance;
}

function hasKnownCodeModeFailure(response: string): boolean {
  return /code-mode host closed its stdout/i.test(response)
    || /exec expects an object containing raw JavaScript in [`'"]?input[`'"]?/i.test(response);
}

function workspaceRootParams({ runtimeWorkspaceRoots }: Pick<CreateRuntimeSessionInput, "runtimeWorkspaceRoots">) {
  return runtimeWorkspaceRoots?.length ? { runtimeWorkspaceRoots } : {};
}

function threadLifecycleParams(input: Pick<CreateRuntimeSessionInput, "cwd" | "runtimeWorkspaceRoots" | "modelBackendVariant">) {
  const config = input.modelBackendVariant ? { config: { model_backend_variant: input.modelBackendVariant } } : {};
  const projectless = detectProjectlessWorkspace(input.cwd);
  const developerInstructions = WINDOWS_SCREENSHOT_DEVELOPER_INSTRUCTIONS + "\n\n"
    + "When delegating work to subagents, wait for every dispatched task, including retries and follow-up inputs, "
    + "to finish before giving a final answer. A submission receipt or wait timeout is not a result. "
    + "Check the outcome and report failures accurately.";
  if (!projectless) return { ...config, ...workspaceRootParams(input), developerInstructions };
  const projectlessInstructions = [
    "### Projectless Chat",
    "This projectless thread starts in a generated directory under the user's Documents/Codex folder.",
    "Prefer answering inline in chat unless using local files would make the result more useful.",
    `Use work/ for intermediate files, scratch analysis, scripts, drafts, and temporary assets. Use ${projectless.outputDirectory} only for user-facing deliverables that should appear as outputs.`,
    `When referring to saved deliverables in the final response, link only files from ${projectless.outputDirectory}.`,
    "Do not write directly in the home directory unless the user explicitly asks.",
  ].join("\n");
  return {
    ...config,
    ...workspaceRootParams(input),
    developerInstructions: `${developerInstructions}\n\n${projectlessInstructions}`,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function isTaskNotificationTurn(items: unknown): boolean {
  return Array.isArray(items) && items.some(item => isRecord(item) && item.type === "taskNotification")
    && !items.some(item => isRecord(item) && item.type === "userMessage");
}

function fallbackProviderModel(
  catalog: ModelOption[],
  requestedModel?: string,
  configuredDefaultModel?: string,
): ModelOption | undefined {
  const id = requestedModel?.trim()
    || configuredDefaultModel?.trim()
    || catalog.find((model) => model.isDefault)?.id
    || catalog[0]?.id;
  if (!id) return undefined;
  const catalogModel = catalog.find((model) => model.id === id);
  return {
    displayName: catalogModel?.displayName,
    supportedReasoningEfforts: catalogModel?.supportedReasoningEfforts ?? [],
    defaultReasoningEffort: catalogModel?.defaultReasoningEffort,
    id,
    isDefault: true,
  };
}

function turnStartedAt(turn: CodexTurnSnapshot): number {
  return typeof turn.startedAt === "number" ? turn.startedAt * 1_000 : Date.now();
}

function remoteTurnDetails(remoteSessionId: string, turn: CodexTurnSnapshot): RemoteTurnDetails {
  const items: RemoteTurnDetails["items"] = [];
  const finalMessages = new Set(finalResponseMessages(turn));
  for (const [index, item] of (turn.items ?? []).entries()) {
    const id = item.id ?? `history:${index}`;
    if (item.type === "userMessage") {
      const content: unknown[] = item.content ?? [];
      const text = content.flatMap((block) => isRecord(block) && block.type === "text" && typeof block.text === "string" ? [block.text] : []).join("\n");
      const localImagePaths = content.flatMap((block) => isRecord(block) && block.type === "localImage" && typeof block.path === "string" ? [block.path] : []);
      items.push({ kind: "message", id, role: "user", text, ...(localImagePaths.length ? { localImagePaths } : {}) });
      continue;
    }
    if (item.type === "agentMessage") {
      if (!finalMessages.has(item) && item.text) items.push({ kind: "message", id, role: "assistant", text: item.text });
      continue;
    }
    const mapped = mapCodexNotification("item/completed", { threadId: remoteSessionId, turnId: turn.id, item });
    if (mapped?.kind === "tool") items.push({ kind: "tool", tool: mapped.tool });
    else if (mapped?.kind === "reasoning_completed") {
      items.push({ kind: "reasoning", id: mapped.itemId, summary: mapped.summary, content: mapped.content });
    } else if (mapped?.kind === "progress") {
      const activityId = mapped.activityId.startsWith(TASK_NOTIFICATION_ACTIVITY_PREFIX)
        ? mapped.activityId.slice("commentary:".length) : id;
      items.push({ kind: "message", id: activityId, role: "assistant", text: mapped.text });
    } else if (mapped?.kind === "plan") items.push({ kind: "plan", steps: mapped.steps });
  }
  return {
    turnId: turn.id,
    status: turn.status === "failed" ? "failed" : turn.status === "interrupted" ? "cancelled" : "completed",
    startedAt: typeof turn.startedAt === "number" ? turn.startedAt * 1_000 : undefined,
    completedAt: typeof turn.completedAt === "number" ? turn.completedAt * 1_000 : undefined,
    durationMs: turn.durationMs ?? undefined,
    finalResponse: appendGeneratedImageMarkdown(extractFinalResponse(turn), extractGeneratedImagePaths(turn)),
    error: formatCodexError(turn.error),
    items,
  };
}

function extractFinalResponse(turn: CodexTurnSnapshot): string {
  return finalResponseMessages(turn).map((item) => item.text!.trim()).join("\n\n");
}

function finalResponseMessages(turn: CodexTurnSnapshot) {
  const messages = (turn.items ?? []).filter(
    (item) => item.type === "agentMessage" && typeof item.text === "string" && item.text.trim(),
  );
  const finalMessages = messages.filter((item) => item.phase === "final_answer");
  return finalMessages.length ? finalMessages : messages.filter((item) => item.phase !== "commentary").slice(-1);
}

function extractGeneratedImagePaths(turn: CodexTurnSnapshot): string[] {
  return uniqueStrings((turn.items ?? []).flatMap((item) => {
    const savedPath = stringValue(item.savedPath)?.trim();
    return item.type === "imageGeneration" && item.status !== "failed" && savedPath ? [savedPath] : [];
  }));
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

function isInvalidWorkingDirectoryError(error: unknown): boolean {
  return error instanceof AppServerRequestError
    && error.method === "turn/start"
    && /invalid cwd/i.test(`${error.serverMessage} ${error.data === undefined ? "" : JSON.stringify(error.data)}`);
}

function threadSpawn(thread: CodexThreadSnapshot): RemoteSessionSummary["subagent"] {
  const source = thread.source;
  if (!isRecord(source)) return;
  const agent = source.subAgent ?? source.subagent;
  if (!isRecord(agent)) return;
  const spawn = agent.thread_spawn ?? agent.threadSpawn;
  if (!isRecord(spawn)) return;
  const parentThreadId = stringValue(spawn.parent_thread_id ?? spawn.parentThreadId)?.trim();
  if (!parentThreadId || parentThreadId === thread.id) return;
  const nickname = thread.agentNickname?.trim() || stringValue(spawn.agent_nickname ?? spawn.agentNickname)?.trim()
    || stringValue(spawn.agent_path ?? spawn.agentPath)?.split("/").at(-1);
  return { parentThreadId, nickname };
}

function remoteSessionSummary(thread: CodexThreadSnapshot): RemoteSessionSummary {
  const lastTurn = thread.turns?.at(-1);
  const lastCompletedTurn = [...(thread.turns ?? [])]
    .reverse()
    .find((turn) => turn.status === "completed");
  const toolCounts = lastTurn ? summarizeTurnTools(lastTurn) : undefined;
  const status = remoteThreadStatus(thread.status?.type);
  // A persisted inProgress turn can outlive the CLI/Desktop app-server process
  // that owned it. Only the owning app-server's active thread status (or the
  // rollout activity detector applied below) is evidence that it is still live.
  const lastTurnStatus = lastTurn?.status === "inProgress" && status !== "active"
    ? "interrupted"
    : lastTurn?.status;
  const lastText = [...(lastTurn?.items ?? [])]
    .reverse()
    .find((item) => typeof item.text === "string" && item.text.trim())?.text?.trim();
  const completedTurns = (thread.turns ?? []).flatMap((turn) => {
    if (turn.status !== "completed") return [];
    const startedAt = remoteTurnStartedAt(turn);
    return [{
      id: turn.id,
      prompt: extractTurnUserPrompt(turn),
      startedAt,
      completedAt: startedAt === undefined
        ? undefined
        : startedAt + Math.max(0, turn.durationMs ?? 0),
    }];
  });
  return {
    id: thread.id,
    title: normalizeTaskTitle(thread.name) ?? normalizeTaskTitle(thread.preview),
    preview: normalizeTaskTitle(thread.preview),
    cwd: thread.cwd ?? "",
    source: codexSourceLabel(thread.source),
    subagent: threadSpawn(thread),
    status,
    modelProvider: thread.modelProvider,
    model: thread.model ?? undefined,
    modelBackendVariant: thread.modelBackendVariant ?? undefined,
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
    recencyAt: thread.recencyAt ?? undefined,
    lastTurnId: lastTurn?.id,
    lastCompletedTurnId: lastCompletedTurn?.id,
    lastTurnStatus,
    lastUserPrompt: extractLastUserPrompt(thread.turns),
    lastActivity: lastText,
    finalResponse: lastTurn && lastTurn.status !== "inProgress"
      ? appendGeneratedImageMarkdown(extractFinalResponse(lastTurn), extractGeneratedImagePaths(lastTurn)) || undefined
      : undefined,
    lastError: formatCodexError(lastTurn?.error),
    lastTurnToolCount: toolCounts?.total,
    lastTurnCompletedToolCount: toolCounts?.completed,
    lastTurnFailedToolCount: toolCounts?.failed,
    lastTurnRunningToolCount: toolCounts?.running,
    completedTurns,
  };
}

function extractLastUserPrompt(turns: CodexTurnSnapshot[] | undefined): string | undefined {
  for (const turn of [...(turns ?? [])].reverse()) {
    const prompt = extractTurnUserPrompt(turn);
    if (prompt) return prompt;
  }
  return undefined;
}

function extractTurnUserPrompt(turn: CodexTurnSnapshot): string | undefined {
  for (const item of [...(turn.items ?? [])].reverse()) {
    if (item.type !== "userMessage") continue;
    const text = item.content
      ?.filter((content) => content.type === "text" && typeof content.text === "string")
      .map((content) => content.text!.trim())
      .filter(Boolean)
      .join("\n\n")
      || item.text?.trim();
    if (text) return text;
  }
  return undefined;
}

function remoteTurnStartedAt(turn: CodexTurnSnapshot): number | undefined {
  return remoteTimestampMs(turn.startedAt ?? undefined);
}

function remoteTimestampMs(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value)) return undefined;
  return value >= 10_000_000_000 ? value : value * 1_000;
}

function summarizeTurnTools(turn: CodexTurnSnapshot): {
  total: number;
  completed: number;
  failed: number;
  running: number;
} {
  const tools = (turn.items ?? []).filter((item) => isToolItemType(item.type));
  let completed = 0;
  let failed = 0;
  let running = 0;
  for (const tool of tools) {
    if (tool.status === "failed" || tool.status === "declined") failed += 1;
    else if (tool.status === "inProgress" || tool.status === "running") running += 1;
    else completed += 1;
  }
  return { total: tools.length, completed, failed, running };
}

function isToolItemType(type: string | undefined): boolean {
  return type === "commandExecution"
    || type === "fileChange"
    || type === "mcpToolCall"
    || type === "dynamicToolCall"
    || type === "webSearch"
    || type === "imageView"
    || type === "imageGeneration";
}

function mergeRemoteSessionSummary(
  listed: RemoteSessionSummary,
  inspected: RemoteSessionSummary,
): RemoteSessionSummary {
  return {
    ...listed,
    ...inspected,
    title: inspected.title ?? listed.title,
    preview: inspected.preview ?? listed.preview,
    cwd: inspected.cwd || listed.cwd,
    source: inspected.source === "unknown" ? listed.source : inspected.source,
    createdAt: inspected.createdAt ?? listed.createdAt,
    updatedAt: inspected.updatedAt ?? listed.updatedAt,
    recencyAt: inspected.recencyAt ?? listed.recencyAt,
    lastUserPrompt: inspected.lastUserPrompt ?? listed.lastUserPrompt,
    lastActivity: inspected.lastActivity ?? listed.lastActivity,
    finalResponse: inspected.finalResponse ?? listed.finalResponse,
    lastError: inspected.lastError ?? listed.lastError,
  };
}

function markLocallyDetectedActive(
  summary: RemoteSessionSummary,
  activeThreads: Map<string, string | undefined>,
): RemoteSessionSummary {
  if (!activeThreads.has(summary.id)) return summary;
  const detectedTurnId = activeThreads.get(summary.id);
  if ((summary.status === "active" || summary.lastTurnStatus === "inProgress")
    && (!detectedTurnId || summary.lastTurnId === detectedTurnId)) return summary;
  return {
    ...summary,
    status: "active",
    lastTurnId: detectedTurnId ?? summary.lastTurnId,
    lastTurnStatus: "inProgress",
    lastActivity: undefined,
    finalResponse: undefined,
  };
}

function codexUserInput(prompt: RuntimePrompt): Array<Record<string, unknown>> {
  const normalized = typeof prompt === "string" ? { text: prompt, localImagePaths: [] } : {
    text: prompt.text,
    localImagePaths: prompt.localImagePaths ?? [],
  };
  return [
    ...(normalized.text.trim() ? [{ type: "text", text: normalized.text, text_elements: [] }] : []),
    ...normalized.localImagePaths.map((imagePath) => ({ type: "localImage", path: imagePath })),
    ...(typeof prompt === "string" ? [] : prompt.skills ?? []).map(skill => ({ type: "skill", name: skill.name, path: skill.path })),
  ];
}

function remoteThreadStatus(value: string | undefined): RemoteSessionSummary["status"] {
  if (value === "active") return "active";
  if (value === "idle") return "idle";
  if (value === "systemError") return "error";
  return "not_loaded";
}

function codexSourceLabel(source: unknown): string {
  if (typeof source === "string") return source;
  if (isRecord(source)) {
    if (typeof source.custom === "string") return source.custom;
    if (source.subAgent !== undefined || source.subagent !== undefined) return "subAgent";
  }
  return "unknown";
}
