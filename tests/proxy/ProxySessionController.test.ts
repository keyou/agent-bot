import { browserFetch } from "../local-files/BrowserDocument.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { saveAdditionalProjects } from "../../src/proxy/TaskMetadata.js";
import type { Logger } from "pino";
import { CodexVersionError } from "../../src/codex/CodexVersion.js";
import { ProviderSwitchError } from "../../src/codex/ProviderSwitch.js";
import { afterEach, describe, expect, test, vi } from "vitest";
import type {
  ThreadWriterProcess,
  ThreadWriterProcessController,
} from "../../src/codex/ThreadWriterProcess.js";
import type { AgentExecutionDefaults, AppConfig } from "../../src/config/schema.js";
import { SettingsStore } from "../../src/config/SettingsStore.js";
import * as agentExecutionDefaultsStore from "../../src/config/AgentExecutionDefaultsStore.js";
import { generateGroupAvatarPng, resolveGroupAvatarProjectName } from "../../src/feishu/GroupAvatarGenerator.js";
import { LocalFileViewerServer } from "../../src/local-files/LocalFileViewerServer.js";
import { FeishuTurnPresenter } from "../../src/feishu/FeishuTurnPresenter.js";
import { FeishuMessageClient } from "../../src/feishu/FeishuMessageClient.js";
import { renderMergedForwardPrompt, renderReferencedMessage } from "../../src/feishu/MergedForwardMessage.js";
import type { CardAction, FeishuOutbound, IncomingMessage } from "../../src/feishu/types.js";
import type { TurnPresenter } from "../../src/presentation/OutboundRouter.js";
import type { TurnViewState } from "../../src/presentation/turnViewTypes.js";
import { OutboundRouter, workspaceOutboundRoute } from "../../src/presentation/OutboundRouter.js";
import { createTurnViewState, reduceTurnEvent } from "../../src/presentation/TurnStateReducer.js";
import { TurnNotSubmittedError } from "../../src/runtime/submissionErrors.js";
import { ProxySessionController } from "../../src/proxy/ProxySessionController.js";
import { AgentRuntimeRegistry } from "../../src/runtime/AgentRuntimeRegistry.js";
import { basicCapabilities } from "../../src/runtime/AgentCapabilities.js";
import type { AgentRuntime, RemoteSessionSummary, RemoteTurnPage, RuntimeEvent, RuntimeGoal, RuntimeSession } from "../../src/runtime/types.js";
import type {
  ShellCommandJobManagerLike,
  ShellCommandJobSnapshot,
} from "../../src/shell/ShellCommandJobManager.js";
import { StateStore } from "../../src/state/StateStore.js";
import type { ScheduledJob } from "../../src/scheduling/types.js";
import type {
  ShellCommandOptions,
  ShellCommandResult,
} from "../../src/utils/executeShellCommand.js";

vi.mock("../../src/feishu/GroupAvatarGenerator.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/feishu/GroupAvatarGenerator.js")>();
  return {
    ...actual,
    generateGroupAvatarPng: vi.fn(() => Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])),
  };
});

const tempDirs: string[] = [];
const cleanups: Array<() => void> = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0)) cleanup();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function message(text: string): IncomingMessage {
  return { messageId: `m-${text}`, contextKey: "chat_id:c1", text };
}

function threadWriterOwner(): ThreadWriterProcess {
  return {
    writerPid: 53704,
    writerProcessName: "codex.exe",
    writerStartedAt: "2026-09-05T10:00:00.000Z",
    applicationPid: 81552,
    applicationProcessName: "ChatGPT.exe",
    applicationStartedAt: "2026-09-05T09:00:00.000Z",
    displayName: "Codex Desktop",
    canClose: true,
  };
}

class FakeShellCommandJobManager implements ShellCommandJobManagerLike {
  private sequence = 0;
  private readonly jobs = new Map<string, ShellCommandJobSnapshot>();
  private readonly presented = new Set<string>();
  readonly requestCancellation = vi.fn(async (jobId: string) => {
    const job = this.requireJob(jobId);
    if (!["starting", "running", "cancelling"].includes(job.status)) return false;
    this.jobs.set(jobId, { ...job, status: "cancelled", completedAt: Date.now(), updatedAt: Date.now() });
    return true;
  });

  constructor(private readonly executor: (
    command: string,
    cwd: string,
    options?: ShellCommandOptions,
  ) => Promise<ShellCommandResult>) {}

  async createJob(input: {
    contextKey: string;
    sourceMessageId?: string;
    command: string;
    cwd: string;
  }): Promise<ShellCommandJobSnapshot> {
    const id = `00000000-0000-4000-8000-${String(++this.sequence).padStart(12, "0")}`;
    const createdAt = Date.now();
    const job: ShellCommandJobSnapshot = {
      version: 1,
      id,
      ...input,
      createdAt,
      startedAt: createdAt,
      updatedAt: createdAt,
      status: "starting",
      output: "",
      outputTruncated: false,
    };
    this.jobs.set(id, job);
    return job;
  }

  async bindCard(jobId: string, cardMessageId: string): Promise<ShellCommandJobSnapshot> {
    const job = { ...this.requireJob(jobId), cardMessageId };
    this.jobs.set(jobId, job);
    return job;
  }

  async findJobByCardMessageId(cardMessageId: string): Promise<ShellCommandJobSnapshot | undefined> {
    const job = [...this.jobs.values()].find((candidate) => candidate.cardMessageId === cardMessageId);
    return job ? { ...job } : undefined;
  }

  async startJob(jobId: string): Promise<void> {
    const job = this.requireJob(jobId);
    this.jobs.set(jobId, { ...job, status: "running", updatedAt: Date.now() });
    void this.executor(job.command, job.cwd, {
      onOutput: (output) => {
        const current = this.requireJob(jobId);
        this.jobs.set(jobId, {
          ...current,
          output: `${output.stdout}${output.stderr}`,
          outputTruncated: output.outputTruncated,
          updatedAt: Date.now(),
        });
      },
    }).then((result) => {
      const current = this.requireJob(jobId);
      if (current.status === "cancelled") return;
      const now = Date.now();
      this.jobs.set(jobId, {
        ...current,
        output: `${result.stdout}${result.stderr}`,
        outputTruncated: result.outputTruncated,
        status: result.timedOut ? "failed" : result.exitCode === 0 ? "completed" : "failed",
        exitCode: result.exitCode,
        updatedAt: now,
        completedAt: now,
      });
    }).catch((error: unknown) => void this.failJob(jobId, String(error)));
  }

  async failJob(jobId: string, error: string): Promise<void> {
    const job = this.requireJob(jobId);
    const now = Date.now();
    this.jobs.set(jobId, { ...job, status: "failed", error, updatedAt: now, completedAt: now });
  }

  async readJob(jobId: string): Promise<ShellCommandJobSnapshot> {
    return { ...this.requireJob(jobId) };
  }

  async listRecoverableJobs(): Promise<ShellCommandJobSnapshot[]> {
    return [...this.jobs.values()]
      .filter((job) => ["starting", "running", "cancelling"].includes(job.status) || !this.presented.has(job.id))
      .map((job) => ({ ...job }));
  }

  async markPresented(jobId: string): Promise<void> {
    this.presented.add(jobId);
  }

  seedJob(job: ShellCommandJobSnapshot): void {
    this.jobs.set(job.id, { ...job });
  }

  private requireJob(jobId: string): ShellCommandJobSnapshot {
    const job = this.jobs.get(jobId);
    if (!job) throw new Error(`Missing fake shell command job: ${jobId}`);
    return job;
  }
}

function sessionOverflowActions(
  card: unknown,
  store?: StateStore,
  messageId = "card",
): Array<Record<string, unknown>> {
  const actions: Array<Record<string, unknown>> = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (!value || typeof value !== "object") return;
    const record = value as Record<string, unknown>;
    if (record.tag === "overflow" && Array.isArray(record.options)) {
      for (const option of record.options) {
        if (!option || typeof option !== "object") continue;
        const encoded = (option as Record<string, unknown>).value;
        if (typeof encoded !== "string") continue;
        try {
          const parsed = JSON.parse(encoded) as unknown;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            const value = parsed as Record<string, unknown>;
            const token = typeof value.t === "string" ? value.t : undefined;
            const resolved = token && store ? store.getCardActionBinding(messageId, token) : undefined;
            actions.push(resolved ?? value);
          }
        } catch {
          // Ignore unrelated overflow options.
        }
      }
    }
    if (record.type === "callback" && record.value && typeof record.value === "object" && !Array.isArray(record.value)) {
      const value = record.value as Record<string, unknown>;
      const token = typeof value.t === "string" ? value.t : undefined;
      const resolved = token && store ? store.getCardActionBinding(messageId, token) : undefined;
      actions.push(resolved ?? value);
    }
    Object.values(record).forEach(visit);
  };
  visit(card);
  return actions;
}

function sessionActionToken(card: unknown, label: string): string | undefined {
  let token: string | undefined;
  const visit = (value: unknown): void => {
    if (token) return;
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (!value || typeof value !== "object") return;
    const record = value as Record<string, unknown>;
    if (record.tag === "button" && (record.text as { content?: string } | undefined)?.content === label) {
      const behavior = (record.behaviors as Array<{ type: string; value?: { t?: string } }> | undefined)
        ?.find((item) => item.type === "callback");
      if (behavior?.value?.t) {
        token = behavior.value.t;
        return;
      }
    }
    if (record.tag === "overflow" && Array.isArray(record.options)) {
      for (const option of record.options) {
        if (!option || typeof option !== "object") continue;
        const candidate = option as Record<string, unknown>;
        const text = candidate.text as Record<string, unknown> | undefined;
        if (text?.content !== label || typeof candidate.value !== "string") continue;
        const parsed = JSON.parse(candidate.value) as Record<string, unknown>;
        if (typeof parsed.t === "string") {
          token = parsed.t;
          return;
        }
      }
    }
    Object.values(record).forEach(visit);
  };
  visit(card);
  return token;
}

function groupMessage(chatId: string, text: string): IncomingMessage {
  return {
    messageId: `m-${chatId}-${text}`,
    contextKey: `chat_id:${chatId}`,
    chatId,
    chatType: "group",
    text,
  };
}

function threadMessage(
  chatId: string,
  chatType: "p2p" | "group",
  threadId: string,
  rootMessageId: string,
  text: string,
): IncomingMessage {
  return {
    messageId: `m-${threadId}-${text}`,
    contextKey: `chat_id:${chatId}:thread_id:${threadId}`,
    chatId,
    chatType,
    replyInThread: true,
    threadContext: true,
    threadId,
    rootMessageId,
    parentMessageId: rootMessageId,
    text,
  };
}

function fixture(
  extraRuntimes: Record<string, AgentRuntime> = {},
  threadWriterProcesses: ThreadWriterProcessController = {
    inspect: vi.fn(async () => []),
    close: vi.fn(async () => undefined),
  },
  referenceInstructionWindowMs = 0,
  nativeAgentName = "codex",
) {
  const sessions = new Map<string, RuntimeSession>();
  const remoteSessions: RemoteSessionSummary[] = [];
  let nextRemoteSessionNumber = 1;
  const goals = new Map<string, RuntimeGoal>();
  const listeners = new Set<(event: RuntimeEvent) => void>();
  const runtime: AgentRuntime = {
    kind: "codex",
    getThreadWriterLockPath: vi.fn((remoteSessionId) => path.join("C:\\codex-home", `${remoteSessionId}.lock`)),
    createSession: vi.fn(async (input) => {
      const session: RuntimeSession = {
        ...input,
        remoteSessionId: `thr_${nextRemoteSessionNumber++}`,
        runtimeKind: "codex",
        modelProvider: input.modelProvider ?? "openai",
        model: input.model ?? "gpt-test",
        reasoningEffort: input.reasoningEffort ?? "high",
      };
      sessions.set(input.localSessionId, session);
      const existingRemote = remoteSessions.find((candidate) => candidate.id === session.remoteSessionId);
      if (!existingRemote) {
        remoteSessions.push({
          id: session.remoteSessionId,
          title: input.title,
          cwd: input.cwd,
          source: "agent-bot",
          status: "idle",
        });
      }
      return session;
    }),
    resumeSession: vi.fn(async (input) => {
      const session: RuntimeSession = {
        ...input,
        runtimeKind: "codex",
        modelProvider: input.modelProvider ?? "openai",
        model: input.model ?? "gpt-test",
        reasoningEffort: input.reasoningEffort ?? "high",
      };
      sessions.set(input.localSessionId, session);
      return session;
    }),
    forkSession: vi.fn(async (input) => {
      const remoteSessionId = `${input.remoteSessionId}_fork`;
      const session: RuntimeSession = {
        ...input,
        remoteSessionId,
        runtimeKind: "codex",
        modelProvider: input.modelProvider ?? "openai",
        model: input.model ?? "gpt-test",
        reasoningEffort: input.reasoningEffort ?? "high",
      };
      sessions.set(input.localSessionId, session);
      remoteSessions.push({
        id: remoteSessionId,
        title: input.title,
        cwd: input.cwd,
        source: "agent-bot",
        status: "idle",
        lastTurnId: input.lastTurnId,
        lastTurnStatus: "completed",
      });
      return session;
    }),
    getSession: vi.fn((id) => sessions.get(id)),
    forgetSession: vi.fn((id) => { sessions.delete(id); }),
    readSessionMetadata: vi.fn(async () => ({})),
    listRemoteSessions: vi.fn(async ({
      searchTerm,
      cursor,
      limit = 20,
    }: { searchTerm?: string; cursor?: string; limit?: number } = {}) => {
      const matches = remoteSessions.filter((session) => !searchTerm || session.title?.includes(searchTerm));
      const offset = cursor ? Number.parseInt(cursor, 10) : 0;
      const nextOffset = offset + limit;
      return {
        sessions: matches.slice(offset, nextOffset),
        nextCursor: matches.length > nextOffset ? String(nextOffset) : undefined,
      };
    }),
    readRemoteSession: vi.fn(async (id: string) => {
      const session = remoteSessions.find((candidate) => candidate.id === id);
      if (!session) throw new Error(`Unknown remote session: ${id}`);
      return session;
    }),
    readRemoteSessionMetrics: vi.fn(async (id: string) => {
      const session = remoteSessions.find((candidate) => candidate.id === id);
      if (!session) throw new Error(`Unknown remote session: ${id}`);
      return {
        turnCount: session.completedTurns?.length ?? (session.lastTurnId ? 1 : 0),
        storageBytes: 700 * 1_024 * 1_024,
      };
    }),
    readRemoteForkSource: vi.fn(async (id: string) => {
      const session = remoteSessions.find((candidate) => candidate.id === id);
      if (!session) throw new Error(`Unknown remote session: ${id}`);
      return session;
    }),
    listRemoteTurnSummaries: vi.fn(async (id, { cursor, limit }) => {
      const session = remoteSessions.find((candidate) => candidate.id === id);
      if (!session) throw new Error(`Unknown remote session: ${id}`);
      const turns = (session.completedTurns ?? []).slice().reverse();
      const offset = Number(cursor ?? 0);
      return {
        turns: turns.slice(offset, offset + limit),
        nextCursor: offset + limit < turns.length ? String(offset + limit) : undefined,
      };
    }),
    inspectRemoteSessionActivity: vi.fn(async (id: string) => {
      const session = remoteSessions.find((candidate) => candidate.id === id);
      if (!session) throw new Error(`Unknown remote session: ${id}`);
      const active = session.status === "active" || session.lastTurnStatus === "inProgress";
      return {
        active,
        ...(active && session.lastTurnId ? { activeTurnId: session.lastTurnId } : {}),
      };
    }),
    synchronizeSession: vi.fn(async (id) => sessions.get(id)!),
    startTurn: vi.fn(async (sessionId) => {
      const session = sessions.get(sessionId)!;
      const remote = remoteSessions.find((candidate) => candidate.id === session.remoteSessionId);
      // A new turn in a branch must not reuse the ID of the completed source turn.
      const turnId = remote?.id.endsWith("_fork") && remote.lastTurnId === "turn_1" ? "turn_branch" : "turn_1";
      session.activeTurnId = turnId;
      if (remote) {
        remote.status = "active";
        remote.lastTurnId = turnId;
        remote.lastTurnStatus = "inProgress";
      }
      for (const listener of listeners) listener({ type: "turn_started", sessionId, turnId, startedAt: 1 });
      return turnId;
    }),
    steerTurn: vi.fn(async () => undefined),
    cancelTurn: vi.fn(async () => undefined),
    interruptRemoteTurn: vi.fn(async () => undefined),
    archiveRemoteSession: vi.fn(async (remoteSessionId) => {
      const index = remoteSessions.findIndex((candidate) => candidate.id === remoteSessionId);
      if (index >= 0) remoteSessions.splice(index, 1);
      for (const [localSessionId, session] of sessions) {
        if (session.remoteSessionId === remoteSessionId) sessions.delete(localSessionId);
      }
    }),
    closeSession: vi.fn(async () => undefined),
    setTitle: vi.fn(async (sessionId, title) => {
      sessions.get(sessionId)!.title = title;
    }),
    getGoal: vi.fn(async (sessionId) => goals.get(sessionId)),
    setGoal: vi.fn(async (sessionId, update) => {
      const current = goals.get(sessionId);
      const goal: RuntimeGoal = {
        threadId: sessions.get(sessionId)!.remoteSessionId,
        objective: update.objective ?? current?.objective ?? "",
        status: update.status ?? current?.status ?? "active",
        tokenBudget: update.tokenBudget ?? current?.tokenBudget ?? null,
        tokensUsed: current?.tokensUsed ?? 0,
        timeUsedSeconds: current?.timeUsedSeconds ?? 0,
        createdAt: current?.createdAt ?? 1_776_272_400,
        updatedAt: 1_776_272_460,
      };
      goals.set(sessionId, goal);
      return goal;
    }),
    clearGoal: vi.fn(async (sessionId) => goals.delete(sessionId)),
    setModel: vi.fn(async (sessionId, model, modelBackendVariant) => {
      sessions.get(sessionId)!.model = model;
      sessions.get(sessionId)!.modelBackendVariant = modelBackendVariant;
    }),
    setReasoningEffort: vi.fn(async (sessionId, effort) => {
      sessions.get(sessionId)!.reasoningEffort = effort;
    }),
    setPermissionMode: vi.fn(async () => undefined),
    setExecutionSettings: vi.fn(async (sessionId, settings, persist) => {
      const session = sessions.get(sessionId)!;
      const candidate = { ...session, ...settings };
      await persist?.(candidate);
      Object.assign(session, candidate);
      return session;
    }),
    respondToApproval: vi.fn(async () => undefined),
    listModels: vi.fn(async () => [
      {
        id: "gpt-test",
        displayName: "GPT Test",
        isDefault: true,
        supportedReasoningEfforts: [
          { value: "low", description: "Fast" },
          { value: "high", description: "Deep" },
        ],
        defaultReasoningEffort: "low",
      },
      {
        id: "gpt-next",
        displayName: "GPT Next",
        supportedReasoningEfforts: [
          { value: "medium", description: "Balanced" },
          { value: "xhigh", description: "Deep" },
        ],
        defaultReasoningEffort: "medium",
      },
    ]),
    listModelProviders: vi.fn(async () => [
      { id: "openai", displayName: "OpenAI", isDefault: true },
      { id: "azure", displayName: "Azure OpenAI" },
    ]),
    release: vi.fn(async ({ force = false }: { force?: boolean } = {}) => {
      const activeSessionIds = [...sessions.values()]
        .filter((session) => Boolean(session.activeTurnId))
        .map((session) => session.localSessionId);
      if (activeSessionIds.length > 0 && !force) return { status: "busy" as const, activeSessionIds };
      for (const session of sessions.values()) session.activeTurnId = undefined;
      return { status: "released" as const };
    }),
    onEvent: vi.fn((listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
    close: vi.fn(),
  };
  const acp = { ...runtime, kind: "acp" as const } as AgentRuntime;
  const outbound: FeishuOutbound = {
    createGroup: vi.fn(async (input) => ({ chatId: "oc_new_group", name: input.name })),
    renameGroup: vi.fn(async () => undefined),
    hasGroupWelcome: vi.fn(async () => false),
    deleteGroup: vi.fn(async () => undefined),
    addReaction: vi.fn(async () => undefined),
    deleteReaction: vi.fn(async () => undefined),
    downloadImage: vi.fn(async (_messageId, imageKey) => path.join(process.cwd(), `${imageKey}.png`)),
    downloadFile: vi.fn(async (_messageId, _fileKey, fileName) => path.join(process.cwd(), fileName)),
    readMergedForward: vi.fn(async () => ({
      text: "resolved merged-forward transcript",
      messageCount: 2,
      truncated: false,
      images: [],
      files: [],
    })),
    readRecentMessages: vi.fn(async () => []),
    readReferencedMessage: vi.fn(async () => ({
      text: "[消息类型：文本]\nquoted message",
      messageType: "text",
      images: [],
      files: [],
    })),
    sendText: vi.fn(async () => "text"),
    sendFile: vi.fn(async () => "file"),
    sendMarkdown: vi.fn(async () => "markdown"),
    sendInteractiveCard: vi.fn(async () => "card"),
    replyText: vi.fn(async () => "thread_text"),
    replyFile: vi.fn(async () => "thread_file"),
    replyMarkdown: vi.fn(async () => "thread_markdown"),
    replyInteractiveCard: vi.fn(async () => "thread_card"),
    updateInteractiveCard: vi.fn(async () => undefined),
  };
  const presenter: TurnPresenter = {
    registerSession: vi.fn(),
    updateSessionModel: vi.fn(),
    updateSessionTitle: vi.fn(),
    unregisterSession: vi.fn(),
    startPendingTurn: vi.fn(async () => undefined),
    failPendingTurn: vi.fn(async () => false),
    interruptTurnForRecovery: vi.fn(async () => undefined),
    appendSteerMessage: vi.fn(async () => undefined),
    onEvent: vi.fn(async () => undefined),
    showDetails: vi.fn(async () => undefined),
    getTurnPreviewUrl: vi.fn(() => undefined),
    showActivityPage: vi.fn(async () => undefined),
    resumeDelivery: vi.fn(async () => undefined),
    flushAll: vi.fn(async () => undefined),
  };
  const outboundRouter = new OutboundRouter([workspaceOutboundRoute(presenter), { matches: () => true, outbound, presenter }]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-controller-"));
  tempDirs.push(dir);
  const store = new StateStore(path.join(dir, "state.sqlite"));
  const config = {
    feishu: {
      groupNameFormat: {
        project: "[{agent}] [{project}] {taskname}",
        projectless: "[{agent}] {taskname}",
        dateFormat: "MM-dd",
      },
    },
    agents: {
      [nativeAgentName]: { kind: "app-server", title: nativeAgentName === "codex" ? "Codex" : "TraeX", command: nativeAgentName, args: [], env: {} },
      acp: { kind: "acp", title: "ACP", command: "acp", args: [], env: {} },
      ...Object.fromEntries(Object.keys(extraRuntimes).map((agentName) => [
        agentName,
        {
          kind: extraRuntimes[agentName]!.kind === "codex" ? "app-server" : "acp",
          title: agentName,
          command: agentName,
          args: [],
          env: {},
        },
      ])),
    },
    defaults: { agent: nativeAgentName, cwd: process.cwd() },
    storage: { sqlitePath: path.join(dir, "state.sqlite") },
  } as unknown as AppConfig;
  const logger = { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } as unknown as Logger;
  const restart = vi.fn(async () => undefined);
  const canStartScheduledTasks = vi.fn(() => true);
  const cancelSafeRestart = vi.fn(async () => true);
  const forceSafeRestart = vi.fn(async () => true);
  const terminalUrl = vi.fn((id: string) => `https://terminal.example/open/${id}/signature`);
  const workspaceUrl = vi.fn((_directory?: string, task?: string) => "https://viewer.example/workspace" + (task ? "?task=" + task : ""));
  const authorizeTerminal = vi.fn(async () => "已授权终端");
  const stopSafeRestartTerminal = vi.fn(async (_action: CardAction) => "已请求结束对应终端");
  const cancelAutomaticUpdate = vi.fn(async () => undefined);
  const startAutomaticUpdateNow = vi.fn();
  const showUpdates = vi.fn(async () => undefined);
  const selectUpdate = vi.fn(async () => undefined);
  const rememberFeishuUserOpenId = vi.fn(async () => undefined);
  const persistAgentExecutionDefaults = vi.spyOn(agentExecutionDefaultsStore, "writeAgentExecutionDefaults");
  const shellCommandExecutor = vi.fn(async () => ({
    stdout: "README.md\nsrc\ntests\n",
    stderr: "",
    exitCode: 0,
    timedOut: false,
    outputTruncated: false,
  }));
  const windowsDriveLister = vi.fn(async () => [
    { root: "C:\\", label: "Windows", driveType: "Fixed" },
    { root: "D:\\", driveType: "Fixed" },
  ]);
  const shellCommandJobs = new FakeShellCommandJobManager(shellCommandExecutor);
  const settingsFile = path.join(dir, "config.yaml");
  fs.writeFileSync(settingsFile, JSON.stringify(config));
  const globalSettings = new SettingsStore(settingsFile, config);
  const controller = new ProxySessionController(
    config,
    store,
    new AgentRuntimeRegistry({ acp, [nativeAgentName]: runtime, ...extraRuntimes }),
    outboundRouter,
    logger,
    {
      restart,
      settings: globalSettings,
      canStartScheduledTasks,
      supervised: true,
      cancelSafeRestart,
      forceSafeRestart,
      terminalUrl,
      workspaceUrl,
      authorizeTerminal,
      stopSafeRestartTerminal,
      cancelAutomaticUpdate,
      startAutomaticUpdateNow,
      showUpdates,
      selectUpdate,
      rememberFeishuUserOpenId,
    },
    shellCommandExecutor,
    windowsDriveLister,
    shellCommandJobs,
    threadWriterProcesses,
    referenceInstructionWindowMs,
  );
  cleanups.push(() => {
    controller.close();
    store.close();
  });
  return {
    controller,
    globalSettings,
    settingsFile,
    runtime,
    sessions,
    goals,
    remoteSessions,
    outbound,
    outboundRouter,
    presenter,
    store,
    logger,
    listeners,
    restart,
    cancelSafeRestart,
    forceSafeRestart,
    terminalUrl,
    workspaceUrl,
    authorizeTerminal,
    stopSafeRestartTerminal,
    cancelAutomaticUpdate,
    startAutomaticUpdateNow,
    showUpdates,
    selectUpdate,
    rememberFeishuUserOpenId,
    persistAgentExecutionDefaults,
    shellCommandExecutor,
    shellCommandJobs,
    windowsDriveLister,
    threadWriterProcesses,
    config,
    canStartScheduledTasks,
  };
}

describe("global settings panel", () => {
  test("opens in an unbound topic without creating, resuming or changing a task", async () => {
    const f = fixture();
    f.config.feishu.userOpenId = "ou_owner";
    const incoming = { ...threadMessage("c1", "group", "settings-topic", "root", "/settings"), userId: "ou_owner" };
    await f.controller.onMessage(incoming);
    expect(f.outbound.replyInteractiveCard).toHaveBeenCalledWith(incoming.contextKey,
      { messageId: incoming.messageId, replyInThread: true }, expect.objectContaining({ schema: "2.0" }));
    const card = JSON.stringify(vi.mocked(f.outbound.replyInteractiveCard!).mock.calls.at(-1));
    expect(card).toContain("**常用**");
    expect(card).toContain("默认 Agent");
    expect(card).not.toContain("思考卡片布局");
    expect(card).not.toContain("日志级别");
    expect(f.store.listSessions(incoming.contextKey)).toEqual([]);
    expect(f.runtime.startTurn).not.toHaveBeenCalled();
    expect(f.runtime.createSession).not.toHaveBeenCalled();
    expect(f.restart).not.toHaveBeenCalled();
  });

  test.each([undefined, "ou_other"])("denies non-owner %s even when normal conversations are public", async (userId) => {
    const f = fixture();
    f.config.feishu.userOpenId = "ou_owner";
    f.config.feishu.respondToOwnerOnly = false;
    const original = fs.readFileSync(f.settingsFile, "utf8");
    await f.controller.onMessage({ ...message("/settings"), userId });
    const view = f.globalSettings.read();
    for (const action of ["bot_settings_show", "bot_settings_agent", "bot_settings_change", "bot_settings_restart"]) {
      await f.controller.onCardAction({ actionId: `denied-${action}`, contextKey: "chat_id:c1", messageId: "card", userId,
        value: { action, section: "general", field: "updates", revision: view.fieldRevisions.updates, checked: false } });
    }
    expect(fs.readFileSync(f.settingsFile, "utf8")).toBe(original);
    expect(f.outbound.sendInteractiveCard).not.toHaveBeenCalled();
    expect(f.outbound.updateInteractiveCard).not.toHaveBeenCalled();
    expect(f.restart).not.toHaveBeenCalled();
    expect(f.runtime.startTurn).not.toHaveBeenCalled();
  });

  test("saves Agent defaults separately from a running task, then safely restarts only on request", async () => {
    const f = fixture();
    f.config.feishu.userOpenId = "ou_owner";
    await f.controller.onMessage({ ...message("keep working"), userId: "ou_owner" });
    const task = f.store.listSessions("chat_id:c1")[0]!;
    const beforeTask = structuredClone(f.store.getSession(task.localSessionId));
    const beforeConfig = structuredClone(f.config);
    const view = f.globalSettings.read("agents", "codex");
    await f.controller.onCardAction({ actionId: "save-defaults", contextKey: "chat_id:c1", userId: "ou_owner", messageId: "settings-card",
      value: { action: "bot_settings_change", section: "agents", agentName: "codex", field: "model", revision: view.fieldRevisions.model,
        option: "gpt-next" } });
    expect(f.globalSettings.read("agents", "codex").values.model).toBe("gpt-next");
    expect(f.store.getSession(task.localSessionId)).toEqual(beforeTask);
    expect(f.config).toEqual(beforeConfig);
    expect(f.runtime.startTurn).toHaveBeenCalledTimes(1);
    expect(f.runtime.setModel).not.toHaveBeenCalled();
    expect(f.restart).not.toHaveBeenCalled();
    expect(JSON.stringify(vi.mocked(f.outbound.updateInteractiveCard).mock.calls.at(-1))).toContain("待安全重启生效");
    const contextKey = "chat_id:c1:thread_id:t1";
    await f.controller.onCardAction({ actionId: "settings-restart", contextKey: "chat_id:c1", userId: "ou_owner", messageId: "settings-card",
      value: { action: "bot_settings_restart", contextKey } });
    expect(f.restart).toHaveBeenCalledWith(contextKey, false, { messageId: "settings-card", replyInThread: true });
  });

  test("switches Agent and section in the existing card and reports stale submission", async () => {
    const f = fixture();
    f.config.feishu.userOpenId = "ou_owner";
    const common = { contextKey: "chat_id:c1", userId: "ou_owner", messageId: "settings-card" };
    await f.controller.onCardAction({ ...common, actionId: "agent-select", value: { action: "bot_settings_agent", section: "agents", option: "acp" } });
    expect(JSON.stringify(vi.mocked(f.outbound.updateInteractiveCard).mock.calls.at(-1))).toContain('"agentName":"acp"');
    await f.controller.onCardAction({ ...common, actionId: "section-select", value: { action: "bot_settings_show", section: "general" } });
    expect(JSON.stringify(vi.mocked(f.outbound.updateInteractiveCard).mock.calls.at(-1))).toContain("默认 Agent");
    const view = f.globalSettings.read();
    f.globalSettings.saveField("general", undefined, "updates", view.fieldRevisions.updates, false);
    await f.controller.onCardAction({ ...common, actionId: "stale", value: { action: "bot_settings_change", section: "general", field: "updates", revision: view.fieldRevisions.updates, checked: true } });
    expect(f.globalSettings.read().values.updates).toBe(false);
    expect(JSON.stringify(vi.mocked(f.outbound.updateInteractiveCard).mock.calls.at(-1))).toContain("此配置项已变化");
    expect(f.outbound.sendInteractiveCard).not.toHaveBeenCalled();
  });

  test.each([undefined, "configured-provider"])("discovers models for the Agent Provider %s without loading a task", async (provider) => {
    const f = fixture();
    f.config.feishu.userOpenId = "ou_owner";
    const saved = JSON.parse(fs.readFileSync(f.settingsFile, "utf8"));
    saved.agents.codex.defaults = { modelProvider: provider, model: "gpt-test" };
    fs.writeFileSync(f.settingsFile, JSON.stringify(saved));
    const original = fs.readFileSync(f.settingsFile, "utf8");
    await f.controller.onCardAction({ actionId: "agent-dropdowns", contextKey: "chat_id:c1", userId: "ou_owner", messageId: "settings-card",
      value: { action: "bot_settings_show", section: "agents", agentName: "codex" } });
    expect(f.runtime.listModels).toHaveBeenCalledExactlyOnceWith(provider ?? "openai", "gpt-test");
    expect(f.runtime.listModelProviders).toHaveBeenCalledOnce();
    const card = JSON.stringify(vi.mocked(f.outbound.updateInteractiveCard).mock.calls.at(-1));
    expect(card).toContain('"value":"gpt-next"');
    expect(card).toContain('"value":"xhigh"');
    expect(card).toContain("GPT Next (gpt-next)");
    expect(card).not.toContain('"name":"modelProvider"');
    expect(card).not.toContain('"tag":"input"');
    expect(fs.readFileSync(f.settingsFile, "utf8")).toBe(original);
    expect(f.runtime.createSession).not.toHaveBeenCalled();
    expect(f.runtime.resumeSession).not.toHaveBeenCalled();
    expect(f.runtime.forkSession).not.toHaveBeenCalled();
    expect(f.runtime.startTurn).not.toHaveBeenCalled();
    expect(f.runtime.setModel).not.toHaveBeenCalled();
    expect(f.restart).not.toHaveBeenCalled();
  });

  test.each(["error", "empty", "warning"])("retains defaults and permits permission edits with a %s model catalog", async (mode) => {
    const f = fixture();
    f.config.feishu.userOpenId = "ou_owner";
    const saved = JSON.parse(fs.readFileSync(f.settingsFile, "utf8"));
    saved.agents.codex.defaults = { modelProvider: "custom", model: "Unavailable-ID", reasoningEffort: "custom-effort", permissionMode: "auto" };
    fs.writeFileSync(f.settingsFile, JSON.stringify(saved));
    f.runtime.listModelsWithStatus = vi.fn(async () => {
      if (mode === "error") throw new Error("private-provider-secret");
      return { models: [], ...(mode === "warning" ? { warning: "private-provider-secret" } : {}) };
    });
    const view = f.globalSettings.read("agents", "codex");
    await f.controller.onCardAction({ actionId: "save-permissions", contextKey: "chat_id:c1", userId: "ou_owner", messageId: "settings-card",
      value: { action: "bot_settings_change", section: "agents", agentName: "codex", field: "permissionMode", revision: view.fieldRevisions.permissionMode,
        option: "confirm" } });
    expect(f.globalSettings.read("agents", "codex")).toMatchObject({ modelProvider: "custom",
      values: { model: "Unavailable-ID", reasoningEffort: "custom-effort", permissionMode: "confirm" } });
    const card = JSON.stringify(vi.mocked(f.outbound.updateInteractiveCard).mock.calls.at(-1));
    expect(card).toContain("模型列表");
    expect(card).toContain('"initial_option":"Unavailable-ID"');
    expect(card).toContain('"initial_option":"custom-effort"');
    expect(card).not.toContain("private-provider-secret");
    expect(f.runtime.setPermissionMode).not.toHaveBeenCalled();
    expect(f.runtime.createSession).not.toHaveBeenCalled();
  });

  test("rejects incompatible selections without saving any field", async () => {
    const f = fixture();
    f.config.feishu.userOpenId = "ou_owner";
    let view = f.globalSettings.read("agents", "codex");
    f.globalSettings.saveField("agents", "codex", "model", view.fieldRevisions.model, "gpt-next", { models: await f.runtime.listModels() });
    view = f.globalSettings.read("agents", "codex");
    const original = fs.readFileSync(f.settingsFile, "utf8");
    await f.controller.onCardAction({ actionId: "invalid-defaults", contextKey: "chat_id:c1", userId: "ou_owner", messageId: "settings-card",
      value: { action: "bot_settings_change", section: "agents", agentName: "codex", field: "reasoningEffort", revision: view.fieldRevisions.reasoningEffort,
        option: "low" } });
    expect(fs.readFileSync(f.settingsFile, "utf8")).toBe(original);
    expect(JSON.stringify(vi.mocked(f.outbound.updateInteractiveCard).mock.calls.at(-1))).toContain("不支持此思考强度");
    expect(f.outbound.sendText).not.toHaveBeenCalled();
  });

  test("rejects configuration changes made during asynchronous model discovery", async () => {
    const f = fixture();
    f.config.feishu.userOpenId = "ou_owner";
    const view = f.globalSettings.read("agents", "codex");
    vi.mocked(f.runtime.listModels).mockImplementationOnce(async () => {
      fs.appendFileSync(f.settingsFile, "\n# newer settings");
      return [{ id: "gpt-next", supportedReasoningEfforts: [] }];
    });
    await f.controller.onCardAction({ actionId: "raced-defaults", contextKey: "chat_id:c1", userId: "ou_owner", messageId: "settings-card",
      value: { action: "bot_settings_change", section: "agents", agentName: "codex", field: "model", revision: view.fieldRevisions.model,
        option: "gpt-next" } });
    expect(f.globalSettings.read("agents", "codex").values.model).toBe(view.values.model);
    expect(JSON.stringify(vi.mocked(f.outbound.sendText).mock.calls)).toContain("配置已变化");
    expect(f.outbound.updateInteractiveCard).not.toHaveBeenCalled();
  });

  test("autosaves consecutive controls from the same card without reverting other fields", async () => {
    const f = fixture();
    f.config.feishu.userOpenId = "ou_owner";
    const view = f.globalSettings.read();
    const base = { contextKey: "chat_id:c1", messageId: "settings-card", userId: "ou_owner" };
    await Promise.all(["updates", "ownerOnly"].map((field) => f.controller.onCardAction({ ...base, actionId: `change-${field}`,
      value: { action: "bot_settings_change", section: "general", field, revision: view.fieldRevisions[field], checked: false } })));
    expect(f.globalSettings.read().values).toMatchObject({ updates: false, ownerOnly: false });
    expect(f.outbound.updateInteractiveCard).toHaveBeenCalledTimes(2);
    expect(f.outbound.sendText).not.toHaveBeenCalled();
    expect(f.restart).not.toHaveBeenCalled();
    expect(f.runtime.createSession).not.toHaveBeenCalled();
  });

  test("autosaves native text and number callbacks and leaves invalid input unsaved", async () => {
    const f = fixture();
    f.config.feishu.userOpenId = "ou_owner";
    const base = { contextKey: "chat_id:c1", messageId: "settings-card", userId: "ou_owner" };
    for (const [section, field, inputValue] of [["naming", "project", "{project} {taskname}"], ["services", "port", "1423"]]) {
      const view = f.globalSettings.read(section);
      await f.controller.onCardAction({ ...base, actionId: `input-${field}`,
        value: { action: "bot_settings_change", section, field, inputValue, revision: view.fieldRevisions[field!] } });
      expect(f.globalSettings.read(section).values[field!]).toBe(field === "port" ? 1423 : inputValue);
    }
    const view = f.globalSettings.read("services");
    await f.controller.onCardAction({ ...base, actionId: "invalid-port",
      value: { action: "bot_settings_change", section: "services", field: "port", inputValue: "bad", revision: view.fieldRevisions.port } });
    expect(f.globalSettings.read("services").values.port).toBe(1423);
    expect(JSON.stringify(vi.mocked(f.outbound.updateInteractiveCard).mock.calls.at(-1))).toContain("未保存");
    expect(f.restart).not.toHaveBeenCalled();
  });

  test("opens single-Agent Provider/model defaults and autosaves Provider selection without creating work", async () => {
    const f = fixture();
    f.config.feishu.userOpenId = "ou_owner";
    const saved = JSON.parse(fs.readFileSync(f.settingsFile, "utf8"));
    delete saved.agents.acp;
    fs.writeFileSync(f.settingsFile, JSON.stringify(saved));
    await f.controller.onMessage({ ...message("/settings"), userId: "ou_owner" });
    const card = JSON.stringify(vi.mocked(f.outbound.sendInteractiveCard).mock.calls.at(-1));
    expect(card).toContain("默认 Provider");
    expect(card).toContain("默认模型");
    expect(card).not.toContain("默认 Agent");
    expect(card).toContain('"value":"azure"');
    const view = f.globalSettings.read();
    await f.controller.onCardAction({ actionId: "default-provider", contextKey: "chat_id:c1", messageId: "settings-card", userId: "ou_owner",
      value: { action: "bot_settings_change", section: "general", field: "modelProvider", revision: view.fieldRevisions.modelProvider, option: "azure" } });
    expect(f.runtime.listModels).toHaveBeenLastCalledWith("azure", undefined);
    expect(f.globalSettings.read().values).toMatchObject({ modelProvider: "azure", model: "gpt-test" });
    expect(f.runtime.setExecutionSettings).not.toHaveBeenCalled();
    expect(f.runtime.createSession).not.toHaveBeenCalled();
    expect(f.runtime.startTurn).not.toHaveBeenCalled();
    expect(f.restart).not.toHaveBeenCalled();
  });
});

describe("runtime event state consistency", () => {
  test.each(["turn_completed", "turn_cancelled", "turn_failed"] as const)(
    "keeps the current task head when an older %s event arrives", async (type) => {
      const f = fixture();
      await f.controller.onMessage(message("first instruction"));
      const task = f.store.listSessions("chat_id:c1")[0]!;
      const sessionId = task.localSessionId;
      f.store.updateRuntimeSession(sessionId, { lastTurnId: "newer-turn", lastTurnStatus: "running" });
      f.sessions.get(sessionId)!.activeTurnId = "newer-turn";
      const event: RuntimeEvent = type === "turn_completed"
        ? { type, sessionId, turnId: "turn_1", finalResponse: "old result" }
        : type === "turn_failed" ? { type, sessionId, turnId: "turn_1", message: "old failure" }
          : { type, sessionId, turnId: "turn_1" };
      for (const listener of f.listeners) listener(event);
      await vi.waitFor(() => expect(f.presenter.onEvent).toHaveBeenCalledWith(event));
      expect(f.store.getSession(sessionId)).toMatchObject({
        status: "running", lastTurnId: "newer-turn", lastTurnStatus: "running",
      });
      expect(f.runtime.startTurn).toHaveBeenCalledTimes(1);
    },
  );

  test("ignores an old turn start and cannot revive a completed current turn", async () => {
    const f = fixture();
    await f.controller.onMessage(message("first instruction"));
    const sessionId = f.store.listSessions("chat_id:c1")[0]!.localSessionId;
    f.store.updateRuntimeSession(sessionId, { lastTurnId: "newer-turn", lastTurnStatus: "completed" });
    f.store.updateSession(sessionId, { status: "ready" });
    f.sessions.get(sessionId)!.activeTurnId = undefined;
    vi.mocked(f.presenter.onEvent).mockClear();
    for (const turnId of ["turn_1", "newer-turn"]) {
      for (const listener of f.listeners) listener({ type: "turn_started", sessionId, turnId, startedAt: 1 });
    }
    await Promise.resolve();
    expect(f.presenter.onEvent).not.toHaveBeenCalled();
    expect(f.store.getSession(sessionId)).toMatchObject({
      status: "ready", lastTurnId: "newer-turn", lastTurnStatus: "completed",
    });
  });

  test("keeps unknown execution distinct from failure until an authoritative result arrives", async () => {
    const f = fixture();
    await f.controller.onMessage(message("verify my work"));
    const sessionId = f.store.listSessions("chat_id:c1")[0]!.localSessionId;
    f.sessions.get(sessionId)!.activeTurnId = undefined;
    Object.assign(f.remoteSessions[0]!, { status: "not_loaded", lastTurnId: "older-turn", lastTurnStatus: "completed" });
    const unknown = { type: "turn_status_unknown", sessionId, turnId: "turn_1", message: "connection lost" } as const;
    for (const listener of f.listeners) listener(unknown);
    await vi.waitFor(() => expect(f.presenter.onEvent).toHaveBeenCalledWith(unknown));
    expect(f.store.getSession(sessionId)).toMatchObject({ status: "ready", lastTurnId: "turn_1", lastTurnStatus: "unknown" });
    expect(f.runtime.startTurn).toHaveBeenCalledTimes(1);
    await f.controller.onMessage(message("/status"));
    expect(JSON.stringify(vi.mocked(f.outbound.sendInteractiveCard).mock.calls.at(-1)?.[1])).toContain("待核实");
    await f.controller.onMessage(message("/sessions"));
    expect(JSON.stringify(vi.mocked(f.outbound.sendInteractiveCard).mock.calls.at(-1)?.[1])).toContain("待核实");
    const completed = { type: "turn_completed", sessionId, turnId: "turn_1", finalResponse: "verified result" } as const;
    for (const listener of f.listeners) listener(completed);
    await vi.waitFor(() => expect(f.presenter.onEvent).toHaveBeenCalledWith(completed));
    expect(f.store.getSession(sessionId)).toMatchObject({ status: "ready", lastTurnId: "turn_1", lastTurnStatus: "completed" });
  });
});

describe("scheduled prompt integration", () => {
  async function scheduledFixture() {
    const f = fixture();
    f.config.feishu.userOpenId = "ou_owner";
    await f.controller.onMessage(message("/new Scheduled target"));
    const id = f.store.getOrCreateUserContext("chat_id:c1", "codex").currentSessionId!;
    const job = await f.controller.controlSchedule({ operation: "add", input: {
      name: "检查", prompt: "scheduled prompt", cron: "0 9 * * *", timeZone: "Asia/Singapore",
    } }, id) as ScheduledJob;
    return { ...f, id, job };
  }

  test("a newly enabled scheduled prompt starts exactly once through the normal queue", async () => {
    const f = await scheduledFixture();
    vi.mocked(f.outbound.sendText).mockClear();
    expect(f.job.status).toBe("enabled");
    const run = f.store.schedules.dispatch(f.job, Date.now(), Date.now(), { manual: true })!;
    await f.controller.drainScheduledPrompts(f.id);
    await f.controller.drainScheduledPrompts(f.id);
    expect(f.runtime.startTurn).toHaveBeenCalledExactlyOnceWith(f.id, "scheduled prompt");
    expect(f.outbound.sendText).toHaveBeenCalledExactlyOnceWith(f.job.contextKey, "scheduled prompt");
    expect(f.outbound.sendText).toHaveBeenCalledBefore(vi.mocked(f.presenter.startPendingTurn!));
    expect(f.presenter.startPendingTurn).toHaveBeenCalledBefore(vi.mocked(f.runtime.startTurn));
    expect(f.runtime.steerTurn).not.toHaveBeenCalled();
    expect(f.store.schedules.getRun(run.id)).toMatchObject({ status: "running", turnId: "turn_1" });
    expect(f.store.getTurnAttempt(run.id)).toMatchObject({ turnId: "turn_1", status: "running" });
    expect(f.store.getOrCreateUserContext(f.job.contextKey, "codex").currentSessionId).toBe(f.id);
    expect(f.runtime.forkSession).not.toHaveBeenCalled();
  });

  test("manually sends a queued scheduled occurrence without moving the next scheduled time", async () => {
    const f = await scheduledFixture();
    const run = f.store.schedules.dispatch(f.job,Date.now(),Date.now(),{manual:true})!;
    const queued = f.store.getQueuedPrompt(f.id,run.id)!;
    await f.controller.controlSendWorkspaceQueuedPrompt(queued,{requestId:"send-schedule-now",onSubmitting() {},onPosted() {}});
    await f.controller.drainScheduledPrompts(f.id);
    expect(f.runtime.startTurn).toHaveBeenCalledExactlyOnceWith(f.id,"scheduled prompt");
    expect(f.store.hasQueuedPrompt(run.id)).toBe(false);
    expect(f.store.schedules.getRun(run.id)).toMatchObject({status:"cancelled",detail:"本次排队消息已改为手动发送。"});
    expect(f.store.schedules.get(f.job.id)).toMatchObject({status:"enabled",nextRunAt:f.job.nextRunAt});
  });

  test("enables a Workspace plan silently and delivers it to its original task after switching tasks", async () => {
    const f = fixture();
    f.config.feishu.userOpenId = "ou_owner";
    await f.controller.onMessage(groupMessage("c1", "/new Workspace schedule target"));
    const context = "chat_id:c1";
    const task = f.store.getOrCreateUserContext(context,"codex").currentSessionId!;
    const at = new Date(Date.now()+60_000).toISOString();
    vi.mocked(f.outbound.sendText).mockClear();
    vi.mocked(f.outbound.sendInteractiveCard).mockClear();
    const plan = f.controller.controlCreateWorkspaceSchedule(task,{prompt:"Workspace prompt",at},"46554736-25bc-4bf1-a240-09ff84ca260f");
    expect(plan).toMatchObject({status:"enabled",nextRunAt:Date.parse(at),localSessionId:task,contextKey:context});
    expect(f.outbound.sendText).not.toHaveBeenCalled();
    expect(f.outbound.sendInteractiveCard).not.toHaveBeenCalled();
    await f.controller.onMessage(groupMessage("c1", "/new Different current task"));
    expect(f.store.getOrCreateUserContext(context,"codex").currentSessionId).not.toBe(task);
    const due = Date.parse(at);
    const run = f.store.schedules.dispatch(plan,due,due)!;
    await f.controller.drainScheduledPrompts(task);
    expect(f.runtime.startTurn).toHaveBeenCalledExactlyOnceWith(task,"Workspace prompt");
    expect(f.store.schedules.getRun(run.id)?.status).toBe("running");
    expect(f.outbound.sendText).toHaveBeenCalledWith(context,"Workspace prompt");
  });

  test("the thinking card and model wait until the scheduled prompt has been posted", async () => {
    const f = await scheduledFixture();
    let release!: () => void;
    vi.mocked(f.outbound.sendText).mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => { release = resolve; }); return "prompt-message";
    });
    f.store.schedules.dispatch(f.job, Date.now(), Date.now(), { manual: true });
    const starting = f.controller.drainScheduledPrompts(f.id);
    await vi.waitFor(() => expect(release).toBeDefined());
    expect(f.presenter.startPendingTurn).not.toHaveBeenCalled();
    expect(f.runtime.startTurn).not.toHaveBeenCalled();
    release(); await starting;
    expect(f.presenter.startPendingTurn).toHaveBeenCalledTimes(1);
    expect(f.runtime.startTurn).toHaveBeenCalledTimes(1);
  });

  test.each([true, false])("starts a Workspace schedule with attachments when Feishu group binding is %s", async (bound) => {
    const f = await scheduledFixture();
    if (bound) f.store.recordChatContext("chat_id:c1", "group");
    const root = fs.mkdtempSync(path.join(os.tmpdir(),"agentbot-scheduled-attachments-"));
    tempDirs.push(root);
    const image = path.join(root,"capture.png"), file = path.join(root,"annotation.md");
    fs.writeFileSync(image,Buffer.from([137,80,78,71,13,10,26,10]));
    fs.writeFileSync(file,"# 批注");
    const send = f.outbound.sendPromptImages = vi.fn(async () => "image-message");
    const job = f.controller.controlCreateWorkspaceSchedule(f.id,{prompt:"Review the marked line",at:new Date(Date.now()+60_000).toISOString()},
      "86187120-8877-4ae3-a72a-a0b7dc9ee198",{fingerprint:"fixture",attachments:{images:[image],files:[{fileName:"annotation.md",filePath:file}]}});
    const run = f.store.schedules.dispatch(job,Date.now(),Date.now(),{manual:true})!;
    await f.controller.drainScheduledPrompts(f.id);
    if (bound) expect(send).toHaveBeenCalledWith(job.contextKey,expect.stringContaining("annotation.md"),[image],undefined,undefined);
    else expect(send).not.toHaveBeenCalled();
    expect(send.mock.calls.flat()).not.toContain(file);
    expect(f.runtime.startTurn).toHaveBeenCalledOnce();
    expect(f.runtime.startTurn).toHaveBeenCalledWith(f.id,{text:expect.stringContaining(file),localImagePaths:[image]});
    expect(f.store.schedules.getRun(run.id)?.status).toBe("running");
    expect(f.store.getTurnAttempt(run.id)?.localImagePaths).toEqual([image]);
  });

  test("a scheduled Workspace prompt runs with its original image even when it is too large for Feishu", async () => {
    const f = await scheduledFixture();
    f.store.recordChatContext("chat_id:c1", "group");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-large-prompt-"));
    tempDirs.push(root);
    const image = path.join(root, "large.png");
    fs.writeFileSync(image, "");
    fs.truncateSync(image, 50 * 1024 * 1024);
    const job = f.controller.controlCreateWorkspaceSchedule(f.id, {prompt:"Review", cron:"0 10 * * *", timeZone:"Asia/Singapore"},
      "86187120-8877-4ae3-a72a-a0b7dc9ee198", {fingerprint:"image", attachments:{images:[image], files:[]}});
    const run = f.store.schedules.dispatch(job, Date.now(), Date.now(), {manual:true})!;
    const client = new FeishuMessageClient(f.config, f.logger);
    f.config.feishu.appId = "test";
    f.config.feishu.appSecret = "secret";
    f.outbound.sendPromptImages = client.sendPromptImages.bind(client);
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("Unexpected Feishu request"))
      .mockResolvedValueOnce(Response.json({code:0, tenant_access_token:"token", expire:7200}))
      .mockResolvedValueOnce(Response.json({code:0, data:{message_id:"om_notice"}}));
    try {
      await f.controller.drainScheduledPrompts(f.id);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(String(fetchMock.mock.calls[1]![1]!.body)).toContain("未上传到飞书");
      expect(f.runtime.startTurn).toHaveBeenCalledExactlyOnceWith(f.id, {text:"Review", localImagePaths:[image]});
      expect(f.store.schedules.getRun(run.id)?.status).toBe("running");
      expect(f.store.schedules.get(job.id)?.status).toBe("enabled");
    } finally { fetchMock.mockRestore(); }
  });

  test("a failed scheduled prompt delivery pauses the plan without creating a card or submitting work", async () => {
    const f = await scheduledFixture();
    vi.mocked(f.outbound.sendText).mockRejectedValueOnce(new Error("prompt delivery failed"));
    const run = f.store.schedules.dispatch(f.job, Date.now(), Date.now(), { manual: true })!;
    await f.controller.drainScheduledPrompts(f.id);
    expect(f.presenter.startPendingTurn).not.toHaveBeenCalled();
    expect(f.runtime.startTurn).not.toHaveBeenCalled();
    expect(f.store.schedules.getRun(run.id)).toMatchObject({ status: "failed", detail: expect.stringContaining("Prompt") });
    expect(f.store.getTurnAttempt(run.id)?.status).toBe("failed");
    expect(f.store.schedules.get(f.job.id)?.status).toBe("paused");
  });

  test("busy targets queue a separate prompt without steering or replacing the task", async () => {
    const f = await scheduledFixture();
    await f.controller.onMessage(message("ordinary work"));
    await f.controller.controlSchedule({ operation: "run", id: f.job.id });
    expect(f.store.countQueuedPrompts(f.id)).toBe(1);
    expect(f.runtime.startTurn).toHaveBeenCalledTimes(1);
    expect(f.runtime.steerTurn).not.toHaveBeenCalled();
    expect(f.outbound.sendText).not.toHaveBeenCalledWith(f.job.contextKey, "scheduled prompt");
    f.sessions.get(f.id)!.activeTurnId = undefined;
    Object.assign(f.remoteSessions[0]!, { status: "idle", lastTurnStatus: "completed" });
    await f.controller.drainScheduledPrompts(f.id);
    expect(f.outbound.sendText).toHaveBeenCalledWith(f.job.contextKey, "scheduled prompt");
    expect(f.runtime.startTurn).toHaveBeenCalledTimes(2);
  });

  test("pause while the thinking card is being prepared prevents model submission", async () => {
    const f = await scheduledFixture();
    let release!: () => void;
    vi.mocked(f.presenter.startPendingTurn).mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => { release = resolve; }); return "pending";
    });
    const run = f.store.schedules.dispatch(f.job, Date.now(), Date.now(), { manual: true })!;
    const starting = f.controller.drainScheduledPrompts(f.id);
    await vi.waitFor(() => expect(release).toBeDefined());
    await f.controller.controlSchedule({ operation: "pause", id: f.job.id });
    release(); await starting;
    expect(f.runtime.startTurn).not.toHaveBeenCalled();
    expect(f.store.schedules.getRun(run.id)?.status).toBe("cancelled");
  });

  test("expiry during card preparation is checked again immediately before submission", async () => {
    const f = await scheduledFixture();
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    let release!: () => void;
    vi.mocked(f.presenter.startPendingTurn).mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => { release = resolve; }); return "pending";
    });
    const run = f.store.schedules.dispatch(f.job, now, now, { manual: true })!;
    const starting = f.controller.drainScheduledPrompts(f.id);
    await vi.waitFor(() => expect(release).toBeDefined());
    clock.mockReturnValue(now + 61 * 60_000);
    release(); await starting;
    expect(f.runtime.startTurn).not.toHaveBeenCalled();
    expect(f.store.schedules.getRun(run.id)?.status).toBe("expired");
  });

  test("restart handoff blocks scheduled dispatch without dropping its queue entry", async () => {
    const f = await scheduledFixture();
    f.store.schedules.dispatch(f.job, Date.now(), Date.now(), { manual: true });
    f.canStartScheduledTasks.mockReturnValue(false);
    await f.controller.drainScheduledPrompts(f.id);
    expect(f.runtime.startTurn).not.toHaveBeenCalled();
    expect(f.store.countQueuedPrompts(f.id)).toBe(1);
    f.canStartScheduledTasks.mockReturnValue(true);
    await f.controller.drainScheduledPrompts(f.id);
    expect(f.runtime.startTurn).toHaveBeenCalledTimes(1);
  });

  test("restart handoff during schedule preparation leaves the run queued", async () => {
    const f = await scheduledFixture();
    const now = Date.now();
    const run = f.store.schedules.dispatch(f.job, now, now, { manual: true })!;
    let resumeCheck: (() => void) | undefined;
    vi.mocked(f.runtime.inspectRemoteSessionActivity!).mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => { resumeCheck = resolve; });
      return { active: false };
    });
    const draining = f.controller.drainScheduledPrompts(f.id);
    try {
      await vi.waitFor(() => expect(resumeCheck).toBeDefined());
      f.controller.pauseInboundMessages();
    } finally {
      resumeCheck?.();
      await draining;
    }
    expect(f.store.hasQueuedPrompt(run.id)).toBe(true);
    expect(f.store.schedules.getRun(run.id)?.status).toBe("queued");
    expect(f.runtime.startTurn).not.toHaveBeenCalled();

    f.controller.resumeInboundMessages();
    await f.controller.drainScheduledPrompts(f.id);
    expect(f.runtime.startTurn).toHaveBeenCalledTimes(1);
  });

  test("ambiguous submission failures do not automatically replay and remain blocked for verification", async () => {
    const f = await scheduledFixture();
    vi.mocked(f.runtime.startTurn).mockRejectedValue(new Error("stream disconnected before completion"));
    const run = f.store.schedules.dispatch(f.job, Date.now(), Date.now(), { manual: true })!;
    await f.controller.drainScheduledPrompts(f.id);
    expect(f.runtime.startTurn).toHaveBeenCalledTimes(1);
    expect(f.store.schedules.getRun(run.id)?.status).toBe("unknown");
    await f.controller.recoverInterruptedTasks();
    expect(f.runtime.startTurn).toHaveBeenCalledTimes(1);
    expect(vi.mocked(f.outbound.sendText).mock.calls.filter(([, text]) => text === "scheduled prompt")).toHaveLength(1);
  });

  test("startup recovery never replays an unconfirmed scheduled submission", async () => {
    const f = await scheduledFixture();
    const run = f.store.schedules.dispatch(f.job, Date.now(), Date.now(), { manual: true })!;
    f.store.takeNextQueuedPrompt(f.id);
    await f.controller.recoverInterruptedTasks();
    expect(f.runtime.startTurn).not.toHaveBeenCalled();
    expect(f.outbound.sendText).not.toHaveBeenCalledWith(f.job.contextKey, "scheduled prompt");
    expect(f.store.schedules.getRun(run.id)?.status).toBe("unknown");
  });

  test("cancelled preparation remains cancelled after restart rather than becoming an unknown run", async () => {
    const f = await scheduledFixture();
    const run = f.store.schedules.dispatch(f.job, Date.now(), Date.now(), { manual: true })!;
    f.store.takeNextQueuedPrompt(f.id);
    await f.controller.controlSchedule({ operation: "pause", id: f.job.id });
    await f.controller.recoverInterruptedTasks();
    expect(f.store.schedules.getRun(run.id)?.status).toBe("cancelled");
    expect(f.runtime.startTurn).not.toHaveBeenCalled();
  });

  test("a known started turn is retained when the start response is lost", async () => {
    const f = await scheduledFixture();
    const original = vi.mocked(f.runtime.startTurn).getMockImplementation()!;
    vi.mocked(f.runtime.startTurn).mockImplementationOnce(async (...args) => {
      await original(...args); throw new Error("stream disconnected before completion");
    });
    const run = f.store.schedules.dispatch(f.job, Date.now(), Date.now(), { manual: true })!;
    await f.controller.drainScheduledPrompts(f.id);
    expect(f.runtime.startTurn).toHaveBeenCalledTimes(1);
    expect(f.store.schedules.getRun(run.id)).toMatchObject({ status: "running", turnId: "turn_1" });
    expect(f.store.getTurnAttempt(run.id)?.status).toBe("running");
  });

  test("a failed thinking-card delivery pauses future occurrences without submitting a model request", async () => {
    const f = await scheduledFixture();
    vi.mocked(f.presenter.startPendingTurn).mockRejectedValueOnce(new Error("chat unavailable"));
    const run = f.store.schedules.dispatch(f.job, Date.now(), Date.now(), { manual: true })!;
    await f.controller.drainScheduledPrompts(f.id);
    expect(f.runtime.startTurn).not.toHaveBeenCalled();
    expect(f.store.schedules.getRun(run.id)?.status).toBe("failed");
    expect(f.store.schedules.get(f.job.id)?.status).toBe("paused");
  });

  test("only the owner can submit a new Feishu schedule and repeat clicks do not create duplicates", async () => {
    const f = await scheduledFixture();
    const value = { action: "schedule_submit", sessionId: f.id, requestId: "new-form",
      formValue: { name: "Other", prompt: "other", at: new Date(Date.now() + 60_000).toISOString(),
        timeZone: "Asia/Singapore", maxDelayMinutes: "60", catchUpMinutes: "0" } };
    const action = { contextKey: f.job.contextKey, messageId: "new-plan-card", value };
    await f.controller.onCardAction({ ...action, actionId: "forbidden", userId: "ou_other" });
    expect(f.store.schedules.list(f.job.contextKey)).toHaveLength(1);
    await f.controller.onCardAction({ ...action, actionId: "first-submit", userId: "ou_owner" });
    await f.controller.onCardAction({ ...action, actionId: "repeat-submit", userId: "ou_owner" });
    const plans = f.store.schedules.list(f.job.contextKey);
    expect(plans).toHaveLength(2);
    expect(plans[0]).toMatchObject({ status: "enabled", nextRunAt: Date.parse(value.formValue.at), spec: { prompt: "other" } });
    expect(f.runtime.startTurn).not.toHaveBeenCalled();
  });

  test("deleted plans retain readable run history but cannot execute again", async () => {
    const f = await scheduledFixture();
    f.store.schedules.dispatch(f.job, Date.now(), Date.now(), { manual: true });
    await f.controller.controlSchedule({ operation: "delete", id: f.job.id });
    expect(await f.controller.controlSchedule({ operation: "show", id: f.job.id })).toMatchObject({ status: "deleted" });
    expect(await f.controller.controlSchedule({ operation: "history", id: f.job.id })).toEqual([expect.objectContaining({ status: "cancelled" })]);
    await expect(f.controller.controlSchedule({ operation: "run", id: f.job.id })).rejects.toThrow("已删除");
    expect(f.runtime.startTurn).not.toHaveBeenCalled();
  });

  test("editing by slash command applies immediately and sends one updated details card", async () => {
    const f = await scheduledFixture();
    vi.mocked(f.outbound.sendInteractiveCard).mockClear();
    await f.controller.onMessage({ ...message(`/schedule edit ${f.job.id} --cron "0 10 * * *" --prompt updated`), userId: "ou_owner" });
    expect(f.outbound.sendInteractiveCard).toHaveBeenCalledTimes(1);
    expect(f.store.schedules.get(f.job.id)).toMatchObject({ status: "enabled", spec: { prompt: "updated" } });
  });

  test("schedule navigation updates the same card while separating history from plan editing", async () => {
    const f = await scheduledFixture();
    const action = { contextKey: f.job.contextKey, messageId: "schedule-card", userId: "ou_owner" };
    await f.controller.onCardAction({ ...action, actionId: "open-history", value: {
      action: "schedule_history", scheduleId: f.job.id,
    } });
    expect(f.outbound.updateInteractiveCard).toHaveBeenLastCalledWith("schedule-card", expect.any(Object));
    const history = JSON.stringify(vi.mocked(f.outbound.updateInteractiveCard!).mock.calls.at(-1)?.[1]);
    expect(history).toContain("暂无执行记录");
    expect(history).not.toContain('"action":"schedule_edit"');
    await f.controller.onCardAction({ ...action, actionId: "open-plan", value: {
      action: "schedule_show", scheduleId: f.job.id,
    } });
    expect(f.outbound.updateInteractiveCard).toHaveBeenLastCalledWith("schedule-card", expect.any(Object));
    const detail = JSON.stringify(vi.mocked(f.outbound.updateInteractiveCard!).mock.calls.at(-1)?.[1]);
    expect(detail).toContain('"action":"schedule_edit"');
    expect(detail).toContain("scheduled prompt");
    expect(f.runtime.startTurn).not.toHaveBeenCalled();
  });

  test("approved-plan continuation remains part of one scheduled run", async () => {
    const f = await scheduledFixture();
    const run = f.store.schedules.dispatch(f.job, Date.now(), Date.now(), { manual: true })!;
    await f.controller.drainScheduledPrompts(f.id);
    f.sessions.get(f.id)!.activeTurnId = undefined;
    Object.assign(f.remoteSessions[0]!, { status: "idle", lastTurnStatus: "completed" });
    vi.mocked(f.runtime.startTurn).mockImplementationOnce(async (sessionId) => {
      f.sessions.get(sessionId)!.activeTurnId = "implementation";
      Object.assign(f.remoteSessions[0]!, { status: "active", lastTurnId: "implementation", lastTurnStatus: "inProgress" });
      for (const listener of f.listeners) listener({ type: "turn_started", sessionId, turnId: "implementation", startedAt: Date.now() });
      return "implementation";
    });
    for (const listener of f.listeners) listener({ type: "turn_completed", sessionId: f.id, turnId: "turn_1", finalResponse: "", approvedPlan: true });
    await vi.waitFor(() => expect(f.store.schedules.getRun(run.id)).toMatchObject({ status: "running", turnId: "implementation" }));
    expect(f.store.schedules.runs(f.job.id)).toHaveLength(1);
    expect(f.store.getTurnAttempt(run.id)).toMatchObject({ status: "running", turnId: "implementation" });
    expect(f.store.provenance.forTurn("implementation", f.id)).toMatchObject({
      trigger: "plan_handoff", instructionId: run.id, parentSourceTurnId: "turn_1", scheduledFor: run.scheduledFor,
    });
    expect(vi.mocked(f.outbound.sendText).mock.calls.filter(([, text]) => text === "scheduled prompt")).toHaveLength(1);
  });

  test("a scheduled request stopped before submission can return to its queue without duplicate attempts", async () => {
    const f = await scheduledFixture();
    const run = f.store.schedules.dispatch(f.job, Date.now(), Date.now(), { manual: true })!;
    let release!: () => void;
    vi.mocked(f.presenter.startPendingTurn).mockReturnValueOnce(new Promise<string>((resolve) => { release = () => resolve("pending_schedule"); }));
    const draining = f.controller.drainScheduledPrompts(f.id);
    await vi.waitFor(() => expect(f.presenter.startPendingTurn).toHaveBeenCalled());
    await f.controller.controlStopTask(f.id);
    release();
    await draining;
    expect(f.store.schedules.getRun(run.id)?.status).toBe("queued");
    expect(f.runtime.startTurn).not.toHaveBeenCalled();
    await f.controller.drainScheduledPrompts(f.id);
    expect(f.runtime.startTurn).toHaveBeenCalledTimes(1);
    expect(f.store.getTurnAttempt(run.id)).toMatchObject({ status: "running", executionGeneration: 1 });
  });

  test("an ambiguous scheduled plan handoff stays unverified instead of being relabeled failed", async () => {
    const f = await scheduledFixture();
    const run = f.store.schedules.dispatch(f.job, Date.now(), Date.now(), { manual: true })!;
    await f.controller.drainScheduledPrompts(f.id);
    f.sessions.get(f.id)!.activeTurnId = undefined;
    Object.assign(f.remoteSessions[0]!, { status: "idle", lastTurnStatus: "completed" });
    vi.mocked(f.presenter.startPendingTurn).mockResolvedValue("pending_handoff");
    vi.mocked(f.runtime.startTurn).mockRejectedValueOnce(new Error("turn/start response lost"));
    for (const listener of f.listeners) listener({ type: "turn_completed", sessionId: f.id, turnId: "turn_1", finalResponse: "", approvedPlan: true });
    await vi.waitFor(() => expect(f.store.schedules.getRun(run.id)?.status).toBe("unknown"));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(f.store.getTurnAttempt(run.id)?.status).toBe("unknown");
    expect(f.store.getSession(f.id)?.lastTurnStatus).toBe("unknown");
  });

  test("form submission keeps the chosen target even if the current task changed", async () => {
    const f = await scheduledFixture();
    await f.controller.onMessage({ ...message("/new Replacement current"), messageId: "replacement-task" });
    await f.controller.onCardAction({ actionId: "schedule-form", contextKey: f.job.contextKey, messageId: "form-card", userId: "ou_owner",
      value: { action: "schedule_submit", sessionId: f.id, formValue: {
        name: "表单计划", prompt: "form prompt", cron: "0 10 * * *", at: "", timeZone: "Asia/Singapore",
        maxDelayMinutes: "10", catchUpMinutes: "0",
      } } });
    const job = f.store.schedules.list(f.job.contextKey)[0]!;
    expect(job).toMatchObject({ localSessionId: f.id, status: "enabled", nextRunAt: expect.any(Number), spec: { name: "表单计划", prompt: "form prompt" } });
    expect(f.runtime.startTurn).not.toHaveBeenCalled();
  });

  test("topic schedules retain their original anchor after the current task changes", async () => {
    const f = fixture(); f.config.feishu.userOpenId = "ou_owner";
    const topic = threadMessage("c1", "group", "topic1", "root", "/new Topic target");
    await f.controller.onMessage(topic);
    const id = f.store.getOrCreateUserContext(topic.contextKey, "codex").currentSessionId!;
    await f.controller.onMessage({ ...topic, messageId: "schedule-topic", userId: "ou_owner",
      text: '/schedule add --cron "0 9 * * *" --prompt "topic check"' });
    const job = f.store.schedules.list(topic.contextKey)[0]!;
    expect(job.status).toBe("enabled");
    await f.controller.onMessage({ ...topic, messageId: "new-current", text: "/new Other topic task" });
    const run = f.store.schedules.dispatch(job, Date.now(), Date.now(), { manual: true })!;
    await f.controller.drainScheduledPrompts(id);
    expect(f.outbound.replyText).toHaveBeenCalledWith(topic.contextKey,
      { messageId: "schedule-topic", replyInThread: true }, "topic check");
    expect(f.outbound.replyText).toHaveBeenCalledBefore(vi.mocked(f.presenter.startPendingTurn!));
    expect(f.presenter.startPendingTurn).toHaveBeenLastCalledWith(id, topic.contextKey, expect.any(String),
      { messageId: "schedule-topic", replyInThread: true }, expect.stringContaining("topic check"));
    expect(f.store.schedules.getRun(run.id)?.status).toBe("running");
    expect(f.store.getOrCreateUserContext(topic.contextKey, "codex").currentSessionId).not.toBe(id);
  });
});

describe("delayed inbound message diagnostics", () => {
  test.each([
    { deliveryDelayMs: 59_999, dispatchDelayMs: 0, warnings: 0 },
    { deliveryDelayMs: 60_000, dispatchDelayMs: 0, warnings: 1 },
    { deliveryDelayMs: 65 * 60_000, dispatchDelayMs: 0, warnings: 1 },
    { deliveryDelayMs: 0, dispatchDelayMs: 60_000, warnings: 1 },
    { deliveryDelayMs: 30_000, dispatchDelayMs: 30_000, warnings: 1 },
  ])("logs $warnings warning for $deliveryDelayMs ms before callback and $dispatchDelayMs ms dispatch", async ({
    deliveryDelayMs, dispatchDelayMs, warnings,
  }) => {
    const { controller, runtime, store, logger } = fixture();
    const acceptedAt = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(acceptedAt);
    const incoming: IncomingMessage = {
      ...message("private instruction"),
      messageId: "m-delay",
      eventId: "evt-delay",
      receivedAt: acceptedAt - dispatchDelayMs,
      createdAt: acceptedAt - dispatchDelayMs - deliveryDelayMs,
    };
    const audit = vi.spyOn(store, "audit");

    await controller.onMessage(incoming);
    await controller.onMessage(incoming);

    expect(runtime.startTurn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledTimes(warnings);
    if (warnings) {
      expect(logger.warn).toHaveBeenCalledWith({
        messageId: "m-delay",
        eventId: "evt-delay",
        contextKey: incoming.contextKey,
        messageCreatedAt: incoming.createdAt,
        receivedAt: incoming.receivedAt,
        acceptedAt,
        deliveryDelayMs,
        dispatchDelayMs,
      }, "Accepted a delayed Feishu message.");
      expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain(incoming.text);
    }
    const incomingAudits = audit.mock.calls.filter(([, type]) => type === "incoming_message");
    expect(incomingAudits).toEqual([[incoming.contextKey, "incoming_message", {
      messageId: incoming.messageId,
      eventId: incoming.eventId,
      messageCreatedAt: incoming.createdAt,
      receivedAt: incoming.receivedAt,
      text: incoming.text,
    }]]);
  });

  test("does not warn for missing timestamps or future message clocks", async () => {
    const { controller, logger } = fixture();
    await controller.onMessage(message("no timestamp"));
    await controller.onMessage({ ...message("future clock"), createdAt: Date.now() + 120_000, receivedAt: Date.now() });
    expect(logger.warn).not.toHaveBeenCalled();
  });

  test("does not warn for old messages rejected by the mention filter", async () => {
    const { controller, store, runtime, logger } = fixture();
    store.recordChatContext("chat_id:c1", "group");
    store.setChatRequiresMention("chat_id:c1", true);
    await controller.onMessage({
      ...message("unmentioned"), chatType: "group", createdAt: Date.now() - 120_000, receivedAt: Date.now(),
    });
    expect(logger.warn).not.toHaveBeenCalled();
    expect(runtime.startTurn).not.toHaveBeenCalled();
  });
});

function recoveryFixture(status: "active" | "not_loaded" = "active", recoveryContextKey = "chat_id:c1", agentName = "codex") {
  const value = fixture({}, undefined, 0, agentName);
  const { store, remoteSessions } = value;
  const id = "00000000-0000-4000-8000-000000000001";
  store.getOrCreateUserContext("chat_id:c1", "codex");
  store.createSession({ localSessionId: "crashed", contextKey: "chat_id:c1", agentName, cwd: process.cwd(), status: "running" });
  store.updateRuntimeSession("crashed", { runtimeKind: "codex", remoteSessionId: id, lastTurnId: "old-turn", lastTurnStatus: "running" });
  store.setCurrentSession("chat_id:c1", "crashed");
  store.saveTurnSnapshot("old-turn", "crashed", {
    ...createTurnViewState("crashed", "old-turn", Date.now()), status: "running", prompt: "finish work",
  }, "chat_id:c1");
  store.createTurnAttempt({ attemptId: "recover", localSessionId: "crashed", contextKey: recoveryContextKey, promptText: "finish work", turnId: "old-turn", status: "running" });
  remoteSessions.push({ id, cwd: process.cwd(), source: "agent-bot", status, lastTurnId: "old-turn", lastTurnStatus: status === "active" ? "inProgress" : "interrupted" });
  return { ...value, remoteId: id };
}

describe("execution contract integration", () => {
  function integrationFixture() {
    const f = fixture();
    const actual = new FeishuTurnPresenter(f.outbound, f.store, undefined, { criticalGapMs: 0 });
    vi.mocked(f.presenter.registerSession).mockImplementation(actual.registerSession.bind(actual));
    vi.mocked(f.presenter.updateSessionModel).mockImplementation(actual.updateSessionModel.bind(actual));
    vi.mocked(f.presenter.startPendingTurn).mockImplementation(actual.startPendingTurn.bind(actual));
    vi.mocked(f.presenter.failPendingTurn).mockImplementation(actual.failPendingTurn.bind(actual));
    vi.mocked(f.presenter.onEvent).mockImplementation(actual.onEvent.bind(actual));
    return { ...f, actual };
  }

  test("a saved answer releases Workspace immediately while safe restart still waits for Feishu", async () => {
    const f = integrationFixture();
    let release!: (message: string) => void;
    const delivery = new Promise<string>(resolve => { release = resolve; });
    vi.mocked(f.outbound.sendMarkdown).mockReturnValueOnce(delivery);
    await f.controller.onMessage(message("slow delivery"));
    const id = f.store.getUserContext("chat_id:c1")!.currentSessionId!;
    f.sessions.get(id)!.activeTurnId = undefined;
    for (const listener of f.listeners) listener({ type: "turn_completed", sessionId: id, turnId: "turn_1", finalResponse: "done" });
    try {
      expect(f.store.getSession(id)).toMatchObject({ status: "ready", lastTurnStatus: "completed" });
      expect(f.store.getTurnSnapshot("turn_1")).toMatchObject({ status: "completed", finalResponse: "done" });
      await vi.waitFor(() => expect(f.outbound.sendMarkdown).toHaveBeenCalledOnce());
      expect(f.store.getServerActivityState()).toMatchObject({ runningSessions: 0, pendingFinalDeliveries: 1 });
      f.store.updateRuntimeSession(id, { lastTurnId: "turn_2", lastTurnStatus: "completed" });
      expect(f.store.getServerActivityState().pendingFinalDeliveries).toBe(1);
      expect(f.store.listSafeRestartBlockingTasks().map(task => task.id)).toEqual([id]);
    } finally {
      release("answer");
    }
    await vi.waitFor(() => expect(f.store.getServerActivityState().pendingFinalDeliveries).toBe(0));
    expect(f.store.listSafeRestartBlockingTasks()).toEqual([]);
    expect(f.store.getTurnDelivery("turn_1")?.finalDelivered).toBe(true);
    expect(f.store.getSession(id)?.lastTurnId).toBe("turn_2");
  });

  test("disconnect and late completion agree across task, card, Preview and delivery ledger", async () => {
    const f = integrationFixture();
    f.runtime.getSessionStorageBytes = vi.fn(() => 4096);
    await f.controller.onMessage(message("one instruction"));
    const id = f.store.getUserContext("chat_id:c1")!.currentSessionId!;
    const cardId = f.store.getTurnDelivery("turn_1")!.progressMessageId;
    f.runtime.getSession(id)!.activeTurnId = undefined;
    for (const listener of f.listeners) listener({ type: "turn_status_unknown", sessionId: id, turnId: "turn_1", message: "connection lost" });
    await vi.waitFor(() => expect(f.store.getTurnSnapshot("turn_1")).toMatchObject({ status: "unknown" }));
    expect(f.store.getSession(id)?.lastTurnStatus).toBe("unknown");
    expect(f.store.previews.load("turn_1")?.status).toBe("unknown");
    expect(f.store.getTurnDelivery("turn_1")?.finalDelivered).not.toBe(true);
    expect(f.outbound.sendMarkdown).not.toHaveBeenCalled();
    for (const listener of f.listeners) listener({ type: "turn_started", sessionId: id, turnId: "turn_1", startedAt: 1 });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(f.store.getSession(id)?.lastTurnStatus).toBe("unknown");
    expect(f.store.previews.load("turn_1")?.status).toBe("unknown");
    const completed = { type: "turn_completed" as const, sessionId: id, turnId: "turn_1", finalResponse: "verified result" };
    for (const listener of f.listeners) listener(completed);
    await vi.waitFor(() => expect(f.store.getTurnDelivery("turn_1")?.finalDelivered).toBe(true));
    await vi.waitFor(() => {
      const remote = f.store.getSession(id)!.remoteSessionId!;
      expect(f.store.getTaskMetadata(id, "task-metrics", remote))
        .toBe(JSON.stringify({ head: "turn_1", turnCount: 1, storageBytes: 4096 }));
    });
    for (const listener of f.listeners) {
      listener(completed);
      listener({ type: "turn_started", sessionId: id, turnId: "turn_1", startedAt: 1 });
      listener({ type: "turn_failed", sessionId: id, turnId: "turn_1", message: "late old failure" });
    }
    await f.actual.flushAll();
    expect(f.store.getSession(id)?.lastTurnStatus).toBe("completed");
    expect(f.store.getTurnSnapshot("turn_1")).toMatchObject({ status: "completed", finalResponse: "verified result" });
    expect(f.store.previews.load("turn_1")).toMatchObject({ status: "completed", finalResponse: "verified result" });
    expect(f.store.getTurnDelivery("turn_1")?.progressMessageId).toBe(cardId);
    expect(f.outbound.sendInteractiveCard).toHaveBeenCalledTimes(1);
    expect(f.outbound.sendMarkdown).toHaveBeenCalledTimes(1);
    expect(f.store.provenance.forTurn("turn_1", id)?.instructionId).toBe("m-one instruction");
  });

  test("an older completion cannot replace the newer task head or its Preview", async () => {
    const f = integrationFixture();
    await f.controller.onMessage(message("old work"));
    const id = f.store.getUserContext("chat_id:c1")!.currentSessionId!;
    f.runtime.getSession(id)!.activeTurnId = undefined;
    for (const listener of f.listeners) listener({ type: "turn_status_unknown", sessionId: id, turnId: "turn_1", message: "lost connection" });
    await vi.waitFor(() => expect(f.store.getTurnSnapshot("turn_1")).toMatchObject({ status: "unknown" }));
    Object.assign(f.remoteSessions[0]!, { status: "idle", lastTurnStatus: "failed" });
    vi.mocked(f.runtime.startTurn).mockImplementationOnce(async () => {
      f.runtime.getSession(id)!.activeTurnId = "turn_2";
      for (const listener of f.listeners) listener({ type: "turn_started", sessionId: id, turnId: "turn_2", startedAt: Date.now() });
      return "turn_2";
    });
    await f.controller.onMessage(message("new explicit work"));
    for (const listener of f.listeners) listener({ type: "turn_completed", sessionId: id, turnId: "turn_1", finalResponse: "old result" });
    await vi.waitFor(() => expect(f.store.getTurnDelivery("turn_1")?.finalDelivered).toBe(true));
    expect(f.store.getSession(id)).toMatchObject({ lastTurnId: "turn_2", lastTurnStatus: "running" });
    expect(f.store.previews.load("turn_2")?.status).toBe("running");
    f.runtime.getSession(id)!.activeTurnId = undefined;
    for (const listener of f.listeners) listener({ type: "turn_completed", sessionId: id, turnId: "turn_2", finalResponse: "new result" });
    await vi.waitFor(() => expect(f.store.getTurnDelivery("turn_2")?.finalDelivered).toBe(true));
    expect(f.outbound.sendMarkdown).toHaveBeenCalledTimes(2);
  });

  test("Stop during card preparation leaves a cancelled Preview and no provenance submission", async () => {
    const f = integrationFixture();
    await f.controller.onMessage(message("/new --dir ."));
    const id = f.store.getUserContext("chat_id:c1")!.currentSessionId!;
    let release!: () => void;
    let pendingId: string | undefined;
    vi.mocked(f.presenter.startPendingTurn).mockImplementationOnce(async (...args) => {
      pendingId = await f.actual.startPendingTurn(...args);
      await new Promise<void>((resolve) => { release = resolve; });
      return pendingId;
    });
    const sending = f.controller.onMessage(message("stop before dispatch"));
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    await f.controller.controlStopTask(id);
    release();
    await sending;
    await f.actual.flushAll();
    expect(f.runtime.startTurn).not.toHaveBeenCalled();
    expect(f.store.getTurnSnapshot(pendingId!)).toMatchObject({ status: "cancelled" });
    expect(f.store.provenance.forTurn(pendingId!, id)).toBeUndefined();
    await f.controller.recoverInterruptedTasks();
    expect(f.runtime.startTurn).not.toHaveBeenCalled();
    expect(f.store.listIncompleteTurnAttempts()).toEqual([]);
  });
});

describe("crash recovery", () => {
  function interruptOnSync(f: ReturnType<typeof recoveryFixture>) {
    vi.mocked(f.runtime.synchronizeSession).mockImplementation(async (id) => {
      const session = f.sessions.get(id)!;
      session.activeTurnId = undefined;
      for (const listener of f.listeners) listener({ type: "turn_cancelled", sessionId: id, turnId: "old-turn" });
      return session;
    });
  }

  test.each(["restart", "cancel"] as const)("restart pause continues the exact interrupted turn before its queue on %s", async action => {
    vi.useFakeTimers();
    const f = recoveryFixture("not_loaded");
    try {
      f.store.enqueuePrompt({ promptId: "later", localSessionId: "crashed", contextKey: "chat_id:c1", text: "later work" });
      await f.controller.pauseTaskForRestart("crashed", "old-turn");
      expect(f.runtime.interruptRemoteTurn).toHaveBeenCalledExactlyOnceWith(f.remoteId, "old-turn");
      expect(f.store.listRestartPauses()).toEqual([{localSessionId: "crashed", attemptId: "recover"}]);
      expect(f.store.getServerActivityState().runningSessions).toBe(0);
      expect(f.store.listSafeRestartBlockingTasks()).toEqual([]);
      f.store.markTurnAttemptTerminal("old-turn", "cancelled");
      f.store.updateSession("crashed", { status: "ready" });
      vi.setSystemTime(Date.now() + 45 * 60_000);
      if (action === "restart") await f.controller.recoverInterruptedTasks();
      else await f.controller.resumeRestartPauses();
      await vi.advanceTimersByTimeAsync(0);
      expect(f.store.listRestartPauses()).toEqual([]);
      expect(f.runtime.startTurn).toHaveBeenCalledExactlyOnceWith("crashed", expect.stringContaining("继续"));
      expect(f.store.countQueuedPrompts("crashed")).toBe(1);
      expect(f.store.getSession("crashed")?.remoteSessionId).toBe(f.remoteId);
    } finally { f.controller.close(); vi.useRealTimers(); }
  });

  test("restart pause survives reopening the database and continues only once on a replacement controller", async () => {
    const f = recoveryFixture("not_loaded");
    await f.controller.pauseAllForRestart();
    f.store.markTurnAttemptTerminal("old-turn", "cancelled");
    f.store.updateSession("crashed", {status:"ready"});
    f.controller.close();
    f.store.close();
    const reopened = new StateStore(f.config.storage.sqlitePath);
    const replacement = new ProxySessionController(f.config, reopened, new AgentRuntimeRegistry({codex:f.runtime}),
      f.outboundRouter, f.logger, undefined, undefined, undefined, undefined, undefined, 0);
    try {
      expect(reopened.isPausedForRestart("crashed")).toBe(true);
      await replacement.recoverInterruptedTasks();
      await replacement.recoverInterruptedTasks();
      expect(reopened.isPausedForRestart("crashed")).toBe(false);
      expect(f.runtime.startTurn).toHaveBeenCalledExactlyOnceWith("crashed", expect.stringContaining("继续"));
      expect(reopened.provenance.forTurn("turn_1","crashed")?.parentSourceTurnId).toBe("old-turn");
    } finally { replacement.close(); reopened.close(); }
  });

  test("restart pause includes a turn whose submission was already in flight", async () => {
    const f = fixture();
    const original = vi.mocked(f.runtime.startTurn).getMockImplementation()!;
    let release!: () => void;
    const submission = new Promise<void>(resolve => { release = resolve; });
    vi.mocked(f.runtime.startTurn).mockImplementationOnce(async (...args) => {
      await submission;
      return original(...args);
    });
    vi.mocked(f.runtime.cancelTurn).mockImplementationOnce(async id => {
      f.runtime.getSession(id)!.activeTurnId = undefined;
    });
    try {
      const sending = f.controller.onMessage(message("already accepted"));
      await vi.waitFor(() => expect(f.runtime.startTurn).toHaveBeenCalledOnce());
      f.controller.pauseInboundMessages();
      const pausing = f.controller.pauseAllForRestart();
      release();
      await Promise.all([sending, pausing]);
      const id = f.store.getUserContext("chat_id:c1")!.currentSessionId!;
      expect(f.runtime.cancelTurn).toHaveBeenCalledExactlyOnceWith(id, "turn_1");
      expect(f.store.isPausedForRestart(id)).toBe(true);
    } finally { release(); f.controller.close(); }
  });

  test("restart pause waits for the running turn to end even after interrupt acknowledgement", async () => {
    const f = fixture();
    try {
      await f.controller.onMessage(message("work in progress"));
      const id = f.store.getUserContext("chat_id:c1")!.currentSessionId!;
      const session = f.runtime.getSession(id)!;
      const turnId = session.activeTurnId!;
      f.store.enqueuePrompt({ promptId: "later", localSessionId: id, contextKey: "chat_id:c1", text: "later work" });
      const done = vi.fn();
      const all = f.controller.pauseAllForRestart().then(done);
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(f.runtime.cancelTurn).toHaveBeenCalledExactlyOnceWith(id, turnId);
      expect(done).not.toHaveBeenCalled();
      session.activeTurnId = undefined;
      const remote = f.remoteSessions.find(item => item.id === session.remoteSessionId)!;
      remote.status = "idle";
      remote.lastTurnStatus = "interrupted";
      for (const listener of f.listeners) listener({type:"turn_cancelled",sessionId:id,turnId});
      await all;
      expect(done).toHaveBeenCalledTimes(1);
      expect(f.store.countQueuedPrompts(id)).toBe(1);
      expect(f.runtime.startTurn).toHaveBeenCalledTimes(1);
      await f.controller.resumeRestartPauses();
      expect(f.runtime.startTurn).toHaveBeenCalledWith(id, expect.stringContaining("继续"));
      expect(f.store.countQueuedPrompts(id)).toBe(1);
    } finally { f.controller.close(); }
  });

  test("restart pause waits for every interrupt, preserves queues and respects an explicit stop", async () => {
    const f = recoveryFixture("not_loaded");
    try {
      f.store.createSession({ localSessionId: "second", contextKey: "chat_id:c1", agentName: "codex", cwd: process.cwd(), status: "ready" });
      f.store.enqueuePrompt({ promptId: "later", localSessionId: "second", contextKey: "chat_id:c1", text: "later work" });
      let finish!: () => void;
      vi.mocked(f.runtime.interruptRemoteTurn!).mockImplementation(() => new Promise<void>(resolve => {finish = resolve;}));
      const one = f.controller.pauseTaskForRestart("crashed", "old-turn");
      const done = vi.fn();
      const all = f.controller.pauseAllForRestart().then(done);
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(done).not.toHaveBeenCalled();
      expect(f.store.listRestartPauses()).toHaveLength(2);
      finish();
      await Promise.all([one, all]);
      expect(f.runtime.interruptRemoteTurn).toHaveBeenCalledTimes(1);
      expect(f.store.countQueuedPrompts("second")).toBe(1);
      f.store.requestSessionExecutionStop("crashed");
      expect(f.store.isPausedForRestart("crashed")).toBe(false);
      expect(f.store.isPausedForRestart("second")).toBe(true);
    } finally { f.controller.close(); }
  });

  test("restart pause rejects stale targets and keeps a failed interrupt blocking restart", async () => {
    const f = recoveryFixture();
    try {
      await expect(f.controller.pauseTaskForRestart("crashed", "other")).rejects.toThrow("状态已变化");
      expect(f.runtime.interruptRemoteTurn).not.toHaveBeenCalled();
      vi.mocked(f.runtime.interruptRemoteTurn!).mockRejectedValue(new Error("unavailable"));
      await expect(f.controller.pauseAllForRestart()).rejects.toThrow("unavailable");
      expect(f.store.sessionBlocksSafeRestart("crashed")).toBe(true);
      expect(f.store.listRestartPauses()).toEqual([]);
    } finally { f.controller.close(); }
  });

  test.each([false, true])("restores an update-checkpointed task beyond twenty minutes (terminal=%s)", async (terminal) => {
    vi.useFakeTimers();
    const interruptedAt = Date.now();
    const f = recoveryFixture("not_loaded");
    try {
      if (terminal) {
        f.store.markTurnAttemptTerminal("old-turn", "cancelled");
        f.store.updateSession("crashed", { status: "ready" });
      }
      interruptOnSync(f);
      vi.setSystemTime(interruptedAt + 45 * 60_000);
      await f.controller.recoverInterruptedTasks(["recover"]);
      await vi.advanceTimersByTimeAsync(0);
      expect(f.runtime.startTurn).toHaveBeenCalledExactlyOnceWith("crashed", expect.stringContaining("继续"));
      expect(f.runtime.startTurn).not.toHaveBeenCalledWith("crashed", "finish work");
      expect(f.runtime.forkSession).not.toHaveBeenCalled();
    } finally { f.controller.close(); vi.useRealTimers(); }
  });

  test("an update checkpoint never overrides a persisted user Stop", async () => {
    vi.useFakeTimers();
    const f = recoveryFixture("not_loaded");
    try {
      f.store.requestSessionExecutionStop("crashed");
      interruptOnSync(f);
      vi.setSystemTime(Date.now() + 45 * 60_000);
      await f.controller.recoverInterruptedTasks(["recover"]);
      await vi.advanceTimersByTimeAsync(0);
      expect(f.runtime.startTurn).not.toHaveBeenCalled();
      expect(f.store.getTurnAttempt("recovery_continuation:crashed:old-turn")).toBeUndefined();
    } finally { f.controller.close(); vi.useRealTimers(); }
  });

  test("an update checkpoint does not revive unrelated stale work", async () => {
    vi.useFakeTimers();
    const f = recoveryFixture("not_loaded");
    try {
      interruptOnSync(f);
      vi.setSystemTime(Date.now() + 45 * 60_000);
      await f.controller.recoverInterruptedTasks(["another-attempt"]);
      await vi.advanceTimersByTimeAsync(0);
      expect(f.runtime.startTurn).not.toHaveBeenCalled();
    } finally { f.controller.close(); vi.useRealTimers(); }
  });

  test.each([
    { minutes: 15, terminal: false, stopped: false, expected: 1 },
    { minutes: 20, terminal: false, stopped: false, expected: 1 },
    { minutes: 20.01, terminal: false, stopped: false, expected: 0 },
    { minutes: 15, terminal: true, stopped: false, expected: 1 },
    { minutes: 20, terminal: true, stopped: false, expected: 1 },
    { minutes: 20.01, terminal: true, stopped: false, expected: 0 },
    { minutes: 15, terminal: true, stopped: true, expected: 0 },
    { minutes: 20, terminal: true, stopped: true, expected: 0 },
  ])("recovers $minutes-minute interrupted work (terminal=$terminal, userStop=$stopped) only when eligible", async ({ minutes, terminal, stopped, expected }) => {
    vi.useFakeTimers();
    const interruptedAt = Date.now();
    const f = recoveryFixture("not_loaded");
    try {
      if (stopped) f.store.requestSessionExecutionStop("crashed");
      if (terminal) {
        f.store.markTurnAttemptTerminal("old-turn", "cancelled");
        f.store.updateSession("crashed", { status: "ready" });
        f.store.updateRuntimeSession("crashed", { lastTurnStatus: "cancelled" });
        f.store.saveTurnSnapshot("old-turn", "crashed", {
          ...createTurnViewState("crashed", "old-turn", interruptedAt), status: "cancelled", prompt: "finish work",
        }, "chat_id:c1");
      }
      interruptOnSync(f);
      vi.setSystemTime(interruptedAt + minutes * 60_000);
      await f.controller.recoverInterruptedTasks();
      await vi.advanceTimersByTimeAsync(0);
      expect(f.runtime.startTurn).toHaveBeenCalledTimes(expected);
      if (expected) expect(f.store.provenance.forTurn("turn_1", "crashed")?.trigger).toBe("recovery_continuation");
      if (stopped) {
        expect(f.store.getTurnAttempt("recovery_continuation:crashed:old-turn")).toBeUndefined();
        expect(f.runtime.resumeSession).not.toHaveBeenCalled();
      }
    } finally { f.controller.close(); vi.useRealTimers(); }
  });

  test.each(["codex", "traex"])("automatically continues a verified interrupted %s turn on the same task without replaying its prompt", async (agentName) => {
    const f = recoveryFixture("not_loaded", "chat_id:c1", agentName);
    try {
      // The task started in one conversation and later moved to a Feishu group.
      for (const [id,context,startedAt] of [["earlier","chat_id:c1",1000],["recent","chat_id:group",2000]] as const) {
        f.store.saveTurnSnapshot(id,"crashed",{...createTurnViewState("crashed",id,startedAt),status:"completed"},context);
      }
      f.store.saveTurnParent("recent","crashed","earlier");
      f.store.saveTurnParent("old-turn","crashed","recent");
      vi.mocked(f.runtime.synchronizeSession).mockImplementation(async (id) => {
        const session = f.sessions.get(id)!;
        session.activeTurnId = undefined;
        for (const listener of f.listeners) listener({ type: "turn_cancelled", sessionId: id, turnId: "old-turn" });
        return session;
      });
      await f.controller.recoverInterruptedTasks();
      await vi.waitFor(() => expect(f.runtime.startTurn).toHaveBeenCalledTimes(1));
      expect(f.runtime.startTurn).toHaveBeenCalledWith("crashed", expect.stringContaining("继续"));
      expect(f.runtime.startTurn).not.toHaveBeenCalledWith("crashed", "finish work");
      expect(f.runtime.forkSession).not.toHaveBeenCalled();
      expect(f.store.getSession("crashed")?.remoteSessionId).toBe(f.remoteId);
      expect(f.store.provenance.forTurn("turn_1", "crashed")).toMatchObject({
        trigger: "recovery_continuation", parentSourceTurnId: "old-turn",
      });
      expect(f.store.getTurnParent("turn_1","crashed")).toBe("old-turn");
      for (const listener of f.listeners) listener({ type: "turn_cancelled", sessionId: "crashed", turnId: "old-turn" });
      await f.controller.recoverInterruptedTasks();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(f.runtime.startTurn).toHaveBeenCalledTimes(1);
    } finally { f.controller.close(); }
  });

  test.each(["legacy-intent", "failed-after-stop"] as const)("never recovers user Stop from %s", async (scenario) => {
    const f = recoveryFixture("not_loaded");
    try {
      interruptOnSync(f);
      if (scenario === "legacy-intent") f.store.updateTurnAttempt("recover", { status: "cancelling" });
      else {
        f.store.requestSessionExecutionStop("crashed");
        f.store.markTurnAttemptTerminal("old-turn", "failed");
      }
      await f.controller.recoverInterruptedTasks();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(f.store.executionGeneration("crashed")).toBe(1);
      expect(f.runtime.startTurn).not.toHaveBeenCalled();
      expect(f.store.getTurnAttempt("recovery_continuation:crashed:old-turn")).toBeUndefined();
    } finally { f.controller.close(); }
  });

  test("a failed recovery check does not refresh the interrupted task's twenty-minute deadline", async () => {
    vi.useFakeTimers();
    const interruptedAt = Date.now();
    const f = recoveryFixture("not_loaded");
    try {
      f.store.markTurnAttemptTerminal("old-turn", "cancelled");
      f.store.updateSession("crashed", { status: "ready" });
      f.store.updateRuntimeSession("crashed", { lastTurnStatus: "cancelled" });
      f.store.saveTurnSnapshot("old-turn", "crashed", {
        ...createTurnViewState("crashed", "old-turn", interruptedAt), status: "cancelled",
      }, "chat_id:c1");
      vi.setSystemTime(interruptedAt + 15 * 60_000);
      vi.mocked(f.runtime.readRemoteSession!).mockRejectedValue(new Error("temporarily unavailable"));
      await f.controller.recoverInterruptedTasks();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(f.store.getTurnAttempt("recover")).toMatchObject({
        status: "recovering", updatedAt: new Date(interruptedAt).toISOString(),
      });
      expect(f.runtime.startTurn).not.toHaveBeenCalled();
    } finally { f.controller.close(); vi.useRealTimers(); }
  });

  test.each(["stale", "newer-instruction"] as const)("legacy card backfill cannot revive %s cancelled work", async (scenario) => {
    vi.useFakeTimers();
    const interruptedAt = Date.now();
    const f = recoveryFixture("not_loaded");
    try {
      f.store.markTurnAttemptTerminal("old-turn", "cancelled");
      vi.setSystemTime(interruptedAt + (scenario === "stale" ? 21 : 5) * 60_000);
      f.store.updateRuntimeSession("crashed", { title: "metadata refreshed" });
      if (scenario === "newer-instruction") {
        f.store.createTurnAttempt({ attemptId: "newer", localSessionId: "crashed", contextKey: "chat_id:c1", promptText: "new explicit work" });
        f.store.updateTurnAttempt("newer", { status: "failed" });
      }
      interruptOnSync(f);
      await f.controller.recoverInterruptedTasks();
      await vi.advanceTimersByTimeAsync(0);
      expect(f.runtime.startTurn).not.toHaveBeenCalled();
      expect(f.store.getTurnAttempt("recovery_continuation:crashed:old-turn")).toBeUndefined();
    } finally { f.controller.close(); vi.useRealTimers(); }
  });

  test.each(["stop", "newer-attempt", "queue", "pending-provider", "changed-model", "reset-head"] as const)(
    "does not automatically continue interrupted work superseded by %s", async (change) => {
      const f = recoveryFixture("not_loaded");
      try {
        interruptOnSync(f);
        if (change === "stop") f.store.requestSessionExecutionStop("crashed");
        if (change === "newer-attempt") {
          f.store.createTurnAttempt({ attemptId: "newer", localSessionId: "crashed", contextKey: "chat_id:c1", promptText: "new work" });
          f.store.updateTurnAttempt("newer", { status: "failed" });
        }
        if (change === "queue") f.store.enqueuePrompt({ promptId: "queued-new", localSessionId: "crashed", contextKey: "chat_id:c1", text: "new queued work" });
        if (change === "pending-provider") f.store.savePendingProviderSettings({
          localSessionId: "crashed", contextKey: "chat_id:c1", settings: {
            modelProvider: "other", model: "new-model", reasoningEffort: "high", permissionMode: "auto",
          },
        });
        if (change === "changed-model") {
          f.store.provenance.recordSubmission({ attemptId: "recover", localSessionId: "crashed", trigger: "user", settings: {
            agentName: "codex", model: "old-model", cwd: process.cwd(), permissionMode: "auto",
          } });
          f.store.provenance.bindLatestTurn("recover", "old-turn");
          f.store.updateRuntimeSession("crashed", { model: "new-model" });
        }
        if (change === "reset-head") f.store.updateRuntimeSession("crashed", { lastTurnId: "reset-turn" });
        await f.controller.recoverInterruptedTasks();
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(vi.mocked(f.runtime.startTurn).mock.calls.some((call) => String(call[1]).includes("上一轮因"))).toBe(false);
        expect(f.store.getTurnAttempt(`recovery_continuation:crashed:old-turn`)).toBeUndefined();
      } finally { f.controller.close(); }
    },
  );

  test.each(["stop", "new-message", "remote-new-turn", "model", "shutdown"] as const)(
    "rechecks %s after creating the continuation card but before submitting", async (change) => {
      const f = recoveryFixture("not_loaded");
      try {
        interruptOnSync(f);
        const userStarts: Promise<void>[] = [];
        vi.mocked(f.presenter.startPendingTurn).mockImplementationOnce(async () => {
          if (change === "stop") f.store.requestSessionExecutionStop("crashed");
          if (change === "new-message") userStarts.push(f.controller.onMessage(message("new explicit instruction")));
          if (change === "remote-new-turn") Object.assign(f.remoteSessions[0]!, { lastTurnId: "external", lastTurnStatus: "completed" });
          if (change === "model") f.store.updateRuntimeSession("crashed", { model: "changed" });
          if (change === "shutdown") {
            f.store.enqueuePrompt({ promptId: "after-shutdown", localSessionId: "crashed", contextKey: "chat_id:c1", text: "must stay queued" });
            f.controller.close();
          }
          return "pending-recovery";
        });
        await f.controller.recoverInterruptedTasks();
        await vi.waitFor(() => expect(f.store.getTurnAttempt(`recovery_continuation:crashed:old-turn`)?.status).toBe("cancelled"));
        await Promise.all(userStarts);
        expect(vi.mocked(f.runtime.startTurn).mock.calls.some((call) => String(call[1]).includes("上一轮因"))).toBe(false);
        if (change === "new-message") expect(f.runtime.startTurn).toHaveBeenCalledWith("crashed", "new explicit instruction");
        if (change === "shutdown") {
          expect(f.runtime.startTurn).not.toHaveBeenCalled();
          expect(f.store.countQueuedPrompts("crashed")).toBe(1);
        }
      } finally { f.controller.close(); }
    },
  );

  test("recovers a persisted unsubmitted continuation after a second crash without replaying the original prompt", async () => {
    const f = recoveryFixture("not_loaded");
    try {
      const continuation = f.store.claimRecoveryContinuation("recover", "继续完成尚未完成的任务，不要重复已完成操作。")!;
      f.store.updateRuntimeSession("crashed", { lastTurnStatus: "cancelled" });
      await f.controller.recoverInterruptedTasks();
      await vi.waitFor(() => expect(f.runtime.startTurn).toHaveBeenCalledExactlyOnceWith("crashed", continuation.promptText));
      expect(f.store.provenance.forTurn("turn_1", "crashed")).toMatchObject({
        trigger: "recovery_continuation", parentSourceTurnId: "old-turn",
      });
    } finally { f.controller.close(); }
  });

  test("does not resubmit a continuation whose submission result is unknown", async () => {
    const f = recoveryFixture("not_loaded");
    try {
      const continuation = f.store.claimRecoveryContinuation("recover", "continue remaining work")!;
      f.store.beginTurnAttemptSubmission(continuation.attemptId);
      await f.controller.recoverInterruptedTasks();
      expect(f.store.getTurnAttempt(continuation.attemptId)?.status).toBe("unknown");
      expect(f.runtime.startTurn).not.toHaveBeenCalled();
    } finally { f.controller.close(); }
  });

  test("does not loop or replay a continuation after an ambiguous start failure", async () => {
    const f = recoveryFixture("not_loaded");
    try {
      interruptOnSync(f);
      vi.mocked(f.runtime.startTurn).mockRejectedValue(new Error("connection lost after submission"));
      await f.controller.recoverInterruptedTasks();
      await vi.waitFor(() => expect(f.store.getTurnAttempt(`recovery_continuation:crashed:old-turn`)?.status).toBe("unknown"));
      for (const listener of f.listeners) listener({ type: "turn_cancelled", sessionId: "crashed", turnId: "old-turn" });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(f.runtime.startTurn).toHaveBeenCalledTimes(1);
      expect(f.store.hasUnknownTurnAttemptForSession("crashed")).toBe(true);
    } finally { f.controller.close(); }
  });

  test("still reconciles a completed attempt when a crash left its card and session running", async () => {
    const f = recoveryFixture("not_loaded");
    try {
      f.store.markTurnAttemptTerminal("old-turn", "completed");
      f.remoteSessions[0]!.lastTurnStatus = "completed";
      vi.mocked(f.runtime.synchronizeSession).mockImplementation(async (id) => {
        const session = f.sessions.get(id)!;
        session.activeTurnId = undefined;
        for (const listener of f.listeners) listener({ type: "turn_completed", sessionId: id, turnId: "old-turn", finalResponse: "Done" });
        return session;
      });
      await f.controller.recoverInterruptedTasks();
      await vi.waitFor(() => expect(f.store.getSession("crashed")?.status).toBe("ready"));
      expect(f.store.getSession("crashed")?.lastTurnStatus).toBe("completed");
      expect(f.runtime.startTurn).not.toHaveBeenCalled();
      expect(f.presenter.onEvent).toHaveBeenCalledWith(expect.objectContaining({ type: "turn_completed", finalResponse: "Done" }));
    } finally { f.controller.close(); }
  });

  test.each(["completed", "failed", "interrupted"] as const)("reports a verified %s recovery result without replaying the submitted request", async (status) => {
    vi.useFakeTimers();
    const contextKey = "chat_id:c1:thread_id:recovery-topic";
    const f = recoveryFixture("not_loaded", contextKey);
    try {
      f.store.updateTurnAttempt("recover", { replyMessageId: "root-recovery" });
      f.outbound.replyText = vi.fn(async () => "recovery-notice");
      f.remoteSessions[0]!.lastTurnStatus = status;
      const terminal = status === "completed"
        ? { type: "turn_completed" as const, sessionId: "crashed", turnId: "old-turn", finalResponse: "Done" }
        : status === "failed"
          ? { type: "turn_failed" as const, sessionId: "crashed", turnId: "old-turn", message: "build failed" }
          : { type: "turn_cancelled" as const, sessionId: "crashed", turnId: "old-turn" };
      vi.mocked(f.runtime.synchronizeSession).mockImplementation(async (id) => {
        const session = f.sessions.get(id)!;
        session.activeTurnId = undefined;
        for (const listener of f.listeners) listener(terminal);
        return session;
      });
      await f.controller.recoverInterruptedTasks();
      await vi.advanceTimersByTimeAsync(0);
      const calls = vi.mocked(f.outbound.replyText).mock.calls;
      expect(calls[0]).toEqual([contextKey, { messageId: "root-recovery", replyInThread: true }, expect.stringContaining("正在核对")]);
      const expected = status === "completed" ? "原轮次已完成" : status === "failed" ? "原轮次已失败" : "原轮次已中断";
      expect(calls.filter((call) => call[2].includes(expected))).toHaveLength(1);
      expect(calls.at(-1)?.[2]).toContain("未重新执行");
      expect(calls.at(-1)?.slice(0, 2)).toEqual([contextKey, { messageId: "root-recovery", replyInThread: true }]);
      if (status === "interrupted") {
        expect(calls.at(-1)?.[2]).toContain("继续");
        expect(f.presenter.onEvent).toHaveBeenCalledWith(expect.objectContaining({
          type: "turn_cancelled", message: expect.stringContaining("原轮次已中断"),
        }));
      }
      for (const listener of f.listeners) listener(terminal);
      await f.controller.recoverInterruptedTasks();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(calls.filter((call) => call[2].includes(expected))).toHaveLength(1);
      expect(f.runtime.startTurn).toHaveBeenCalledTimes(status === "interrupted" ? 1 : 0);
      expect(f.runtime.forkSession).not.toHaveBeenCalled();
      expect(f.store.getTurnAttempt("recover")?.status).toBe(status === "interrupted" ? "cancelled" : status);
    } finally { f.controller.close(); vi.useRealTimers(); }
  });

  test("reports successful reattachment once after verification, including a retried check", async () => {
    vi.useFakeTimers();
    const f = recoveryFixture();
    try {
      vi.mocked(f.runtime.resumeSession).mockRejectedValueOnce(new Error("temporarily unavailable"));
      await f.controller.recoverInterruptedTasks();
      expect(JSON.stringify(vi.mocked(f.outbound.sendText).mock.calls)).not.toContain("已重新连接原轮次");
      await vi.advanceTimersByTimeAsync(5_000);
      const notices = vi.mocked(f.outbound.sendText).mock.calls.filter((call) => call[1].includes("已重新连接原轮次"));
      expect(notices).toHaveLength(1);
      expect(notices[0]?.[1]).toContain("未重新执行");
      await vi.advanceTimersByTimeAsync(15_000);
      expect(vi.mocked(f.outbound.sendText).mock.calls.filter((call) => call[1].includes("已重新连接原轮次"))).toHaveLength(1);
      expect(f.runtime.startTurn).not.toHaveBeenCalled();
    } finally { f.controller.close(); vi.useRealTimers(); }
  });

  test("reports recovery of a proven unsubmitted request without adding a second submission", async () => {
    vi.useFakeTimers();
    const f = recoveryFixture("not_loaded");
    try {
      f.store.updateTurnAttempt("recover", { turnId: null, submissionState: "not_submitted", status: "accepted" });
      Object.assign(f.remoteSessions[0]!, { lastTurnId: undefined, lastTurnStatus: undefined, status: "idle" });
      await f.controller.recoverInterruptedTasks();
      await vi.advanceTimersByTimeAsync(0);
      expect(f.runtime.startTurn).toHaveBeenCalledExactlyOnceWith("crashed", "finish work");
      expect(vi.mocked(f.outbound.sendText).mock.calls.filter((call) => call[1].includes("确认尚未提交"))).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(f.runtime.startTurn).toHaveBeenCalledTimes(1);
    } finally { f.controller.close(); vi.useRealTimers(); }
  });

  test("continues only once even when its recovery notification fails", async () => {
    vi.useFakeTimers();
    const f = recoveryFixture("not_loaded");
    try {
      f.remoteSessions[0]!.lastTurnStatus = "interrupted";
      vi.mocked(f.outbound.sendText).mockImplementation(async (_context, text) => {
        if (text.includes("原轮次已中断")) throw new Error("Feishu unavailable");
        return "notice";
      });
      vi.mocked(f.runtime.synchronizeSession).mockImplementation(async (id) => {
        const session = f.sessions.get(id)!;
        session.activeTurnId = undefined;
        for (const listener of f.listeners) listener({ type: "turn_cancelled", sessionId: id, turnId: "old-turn" });
        return session;
      });
      await f.controller.recoverInterruptedTasks();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(f.store.getTurnAttempt("recover")?.status).toBe("cancelled");
      expect(f.store.getSession("crashed")?.status).toBe("running");
      expect(f.runtime.synchronizeSession).toHaveBeenCalledTimes(1);
      expect(f.runtime.startTurn).toHaveBeenCalledTimes(1);
      expect(f.logger.warn).toHaveBeenCalledWith(expect.objectContaining({ result: "continuing" }), "Failed to send the task recovery result.");
    } finally { f.controller.close(); vi.useRealTimers(); }
  });

  test("does not invite continuation when Stop supersedes a recovery check", async () => {
    vi.useFakeTimers();
    const f = recoveryFixture("not_loaded");
    try {
      vi.mocked(f.runtime.synchronizeSession).mockImplementation(async (id) => {
        const session = f.sessions.get(id)!;
        session.activeTurnId = undefined;
        f.store.requestSessionExecutionStop(id);
        for (const listener of f.listeners) listener({ type: "turn_cancelled", sessionId: id, turnId: "old-turn" });
        return session;
      });
      await f.controller.recoverInterruptedTasks();
      await vi.advanceTimersByTimeAsync(0);
      expect(f.store.getTurnAttempt("recover")?.status).toBe("cancelled");
      expect(f.presenter.onEvent).toHaveBeenCalledWith({ type: "turn_cancelled", sessionId: "crashed", turnId: "old-turn" });
      expect(JSON.stringify(vi.mocked(f.outbound.sendText).mock.calls)).not.toContain("请发送“继续”");
      expect(f.runtime.startTurn).not.toHaveBeenCalled();
    } finally { f.controller.close(); vi.useRealTimers(); }
  });

  test("ends recovery and shows the writer conflict without claiming a new running card or closing processes", async () => {
    vi.useFakeTimers();
    const f = recoveryFixture();
    try {
      vi.mocked(f.runtime.resumeSession).mockRejectedValue(new Error(`thread ${f.remoteId} already has an active writer`));
      await f.controller.recoverInterruptedTasks();
      expect(f.store.getTurnAttempt("recover")?.status).toBe("unknown");
      expect(f.store.getSession("crashed")).toMatchObject({ status: "ready", lastTurnStatus: "unknown" });
      expect(f.presenter.startPendingTurn).not.toHaveBeenCalled();
      expect(f.presenter.onEvent).toHaveBeenCalledWith(expect.objectContaining({ type: "turn_status_unknown", turnId: "old-turn" }));
      expect(JSON.stringify(vi.mocked(f.outbound.sendInteractiveCard).mock.calls)).toContain("任务被占用");
      await vi.advanceTimersByTimeAsync(11 * 60_000);
      expect(f.runtime.resumeSession).toHaveBeenCalledTimes(1);
      expect(f.threadWriterProcesses.close).not.toHaveBeenCalled();
      expect(f.runtime.cancelTurn).not.toHaveBeenCalled();
      expect(f.runtime.archiveRemoteSession).not.toHaveBeenCalled();
    } finally { f.controller.close(); vi.useRealTimers(); }
  });

  test("does not replay the prompt on unknown remote state and bounds recovery failures", async () => {
    vi.useFakeTimers();
    const f = recoveryFixture();
    try {
      vi.mocked(f.runtime.readRemoteSession!).mockRejectedValue(new Error("connection unavailable"));
      await f.controller.recoverInterruptedTasks();
      expect(f.store.getTurnAttempt("recover")?.status).toBe("recovering");
      expect(f.runtime.startTurn).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(61_000);
      expect(f.store.getTurnAttempt("recover")?.status).toBe("unknown");
      expect(f.store.getSession("crashed")?.status).toBe("ready");
      expect(f.runtime.resumeSession).not.toHaveBeenCalled();
      const reads = vi.mocked(f.runtime.readRemoteSession!).mock.calls.length;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(f.runtime.readRemoteSession).toHaveBeenCalledTimes(reads);
      expect(JSON.stringify(vi.mocked(f.outbound.sendText).mock.calls)).toContain("停止自动重试");
      // Once the Agent is available again, a new prompt can start normally.
      f.remoteSessions[0]!.status = "idle";
      f.remoteSessions[0]!.lastTurnStatus = "interrupted";
      await f.controller.onMessage(message("continue after repair"));
      expect(f.runtime.startTurn).toHaveBeenCalledWith("crashed", "continue after repair");
    } finally { f.controller.close(); vi.useRealTimers(); }
  });

  test("retries a transient resume failure before creating exactly one new card", async () => {
    vi.useFakeTimers();
    const f = recoveryFixture();
    try {
      vi.mocked(f.runtime.resumeSession).mockRejectedValueOnce(new Error("temporary failure"));
      await f.controller.recoverInterruptedTasks();
      expect(f.presenter.startPendingTurn).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(f.runtime.resumeSession).toHaveBeenCalledTimes(2);
      expect(f.presenter.startPendingTurn).toHaveBeenCalledTimes(1);
      expect(f.store.getTurnAttempt("recover")?.status).toBe("running");
      await vi.advanceTimersByTimeAsync(11 * 60_000);
      expect(f.store.getTurnAttempt("recover")?.status).toBe("running");
      expect(f.runtime.cancelTurn).not.toHaveBeenCalled();
    } finally { f.controller.close(); vi.useRealTimers(); }
  });

  test("retains the live writer while its execution result is unverified", async () => {
    vi.useFakeTimers();
    const f = recoveryFixture();
    try {
      vi.mocked(f.runtime.synchronizeSession).mockRejectedValue(new Error("connection lost"));
      await f.controller.recoverInterruptedTasks();
      await vi.advanceTimersByTimeAsync(61_000);
      expect(f.store.getTurnAttempt("recover")?.status).toBe("unknown");
      expect(f.store.getSession("crashed")?.status).toBe("running");
      expect(f.runtime.forgetSession).not.toHaveBeenCalled();
      expect(f.runtime.getSession("crashed")?.activeTurnId).toBeTruthy();
      expect(f.presenter.startPendingTurn).toHaveBeenCalledTimes(1);
      expect(f.runtime.cancelTurn).not.toHaveBeenCalled();
      expect(f.runtime.release).not.toHaveBeenCalled();
    } finally { f.controller.close(); vi.useRealTimers(); }
  });

  test("keeps a confirmed live task blocking safe restart during a later monitoring outage", async () => {
    vi.useFakeTimers();
    const f = recoveryFixture();
    try {
      await f.controller.recoverInterruptedTasks();
      vi.mocked(f.runtime.synchronizeSession).mockRejectedValue(new Error("temporarily offline"));
      await vi.advanceTimersByTimeAsync(11 * 60_000);
      expect(f.store.getTurnAttempt("recover")?.status).toBe("running");
      expect(f.store.getServerActivityState().runningSessions).toBe(1);
      expect(f.presenter.startPendingTurn).toHaveBeenCalledTimes(1);
      expect(f.runtime.forgetSession).not.toHaveBeenCalled();
      expect(f.runtime.cancelTurn).not.toHaveBeenCalled();
    } finally { f.controller.close(); vi.useRealTimers(); }
  });

  test("completes stopped recovery even when its notification cannot be delivered", async () => {
    vi.useFakeTimers();
    const f = recoveryFixture();
    try {
      vi.mocked(f.runtime.resumeSession).mockRejectedValue(new Error(`thread ${f.remoteId} already has an active writer`));
      vi.mocked(f.outbound.sendText).mockRejectedValue(new Error("Feishu offline"));
      await f.controller.recoverInterruptedTasks();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(f.store.getTurnAttempt("recover")?.status).toBe("unknown");
      expect(f.store.getSession("crashed")?.status).toBe("ready");
      expect(f.runtime.resumeSession).toHaveBeenCalledTimes(1);
    } finally { f.controller.close(); vi.useRealTimers(); }
  });

  test("reconciles a finished recovered turn without another prompt or duplicate final event", async () => {
    vi.useFakeTimers();
    const f = recoveryFixture("not_loaded");
    try {
      f.remoteSessions[0]!.lastTurnStatus = "completed";
      vi.mocked(f.runtime.synchronizeSession).mockImplementation(async (id) => {
        const session = f.sessions.get(id)!;
        session.activeTurnId = undefined;
        for (const listener of f.listeners) listener({ type: "turn_completed", sessionId: id, turnId: "old-turn", finalResponse: "Done" });
        return session;
      });
      await f.controller.recoverInterruptedTasks();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(f.runtime.synchronizeSession).toHaveBeenCalledTimes(1);
      expect(f.runtime.startTurn).not.toHaveBeenCalled();
      expect(f.store.getTurnAttempt("recover")?.status).toBe("completed");
      expect(f.store.getSession("crashed")?.status).toBe("ready");
    } finally { f.controller.close(); vi.useRealTimers(); }
  });

  test("bounds waiting for a different external turn without taking it over", async () => {
    vi.useFakeTimers();
    const f = recoveryFixture();
    try {
      f.remoteSessions[0]!.lastTurnId = "external-turn";
      await f.controller.recoverInterruptedTasks();
      await vi.advanceTimersByTimeAsync(61_000);
      expect(f.store.getTurnAttempt("recover")?.status).toBe("unknown");
      expect(f.runtime.resumeSession).not.toHaveBeenCalled();
      expect(f.runtime.startTurn).not.toHaveBeenCalled();
      expect(f.runtime.interruptRemoteTurn).not.toHaveBeenCalled();
    } finally { f.controller.close(); vi.useRealTimers(); }
  });

  test("does not clear a newer turn when an older recovery expires", async () => {
    vi.useFakeTimers();
    const f = recoveryFixture();
    try {
      vi.mocked(f.runtime.readRemoteSession!).mockRejectedValue(new Error("offline"));
      await f.controller.recoverInterruptedTasks();
      f.store.updateRuntimeSession("crashed", { lastTurnId: "new-turn", lastTurnStatus: "running" });
      f.sessions.set("crashed", { localSessionId: "crashed", remoteSessionId: f.remoteId, runtimeKind: "codex", agentName: "codex", cwd: process.cwd(), permissionMode: "auto", activeTurnId: "new-turn" });
      await vi.advanceTimersByTimeAsync(61_000);
      expect(f.store.getTurnAttempt("recover")?.status).toBe("unknown");
      expect(f.store.getSession("crashed")).toMatchObject({ status: "running", lastTurnId: "new-turn", lastTurnStatus: "running" });
      expect(f.runtime.forgetSession).not.toHaveBeenCalled();
    } finally { f.controller.close(); vi.useRealTimers(); }
  });
});

describe("ProxySessionController", () => {
  test("persists context choices, validates reasoning per variant and clears Max when switching models", async () => {
    const { controller, runtime, store } = fixture();
    const models = await runtime.listModels();
    models[0]!.contextOptions = [
      { id: "standard", modelBackendVariant: "test__std", contextWindow: 256000,
        supportedReasoningEfforts: [{ value: "low" }], defaultReasoningEffort: "low" },
      { id: "max", modelBackendVariant: "test__max", contextWindow: 1000000,
        supportedReasoningEfforts: [{ value: "high" }], defaultReasoningEffort: "high" },
    ];
    vi.mocked(runtime.listModels).mockResolvedValue(models);
    await controller.onMessage(message("/new Context"));
    const id = store.getUserContext("chat_id:c1")!.currentSessionId!;
    const max = await controller.controlTaskSettings(id, "context", "test__max", { quiet: true });
    expect(max.session).toMatchObject({ modelBackendVariant: "test__max", reasoningEffort: "high" });
    expect(max.reasoningOptions).toEqual([{ value: "high" }]);
    await expect(controller.controlTaskSettings(id, "thinking", "low", { quiet: true })).rejects.toThrow("不支持");
    await expect(controller.controlTaskSettings(id, "context", "other__max", { quiet: true })).rejects.toThrow("不支持");
    const standard = await controller.controlTaskSettings(id, "context", "test__std", { quiet: true });
    expect(standard.session).toMatchObject({ modelBackendVariant: "test__std", reasoningEffort: "low" });
    await controller.controlTaskSettings(id, "model", "gpt-next", { quiet: true });
    expect(store.getSession(id)?.modelBackendVariant).toBeUndefined();
    expect(runtime.getSession(id)?.modelBackendVariant).toBeUndefined();
    await controller.controlTaskSettings(id, "model", "gpt-test", { quiet: true });
    expect(store.getSession(id)).toMatchObject({ modelBackendVariant: "test__std", reasoningEffort: "low" });
  });
  test("opens update choices without a task and routes explicit selections within their topic", async () => {
    const { controller, showUpdates, selectUpdate, runtime, store } = fixture();
    const incoming = { ...threadMessage("c1", "group", "topic-update", "root", "/update"), userId: "ou_owner" };
    await controller.onMessage(incoming);
    expect(showUpdates).toHaveBeenCalledWith(incoming.contextKey, "ou_owner");
    expect(store.getUserContext(incoming.contextKey)?.currentSessionId).toBeUndefined();
    expect(runtime.createSession).not.toHaveBeenCalled();
    const action = { actionId: "choose-update", contextKey: incoming.contextKey, userId: "ou_owner", messageId: "update-card", value: { action: "agentbot_update_select", token: "saved-token" } };
    await controller.onCardAction(action);
    expect(selectUpdate).toHaveBeenCalledWith(action, { messageId: "update-card", replyInThread: true });
    expect(runtime.resumeSession).not.toHaveBeenCalled();
  });

  test.each([undefined, "codex"])("clone selects the conversation default or explicit Agent (%s) without touching active work", async (agentName) => {
    const { controller, runtime, sessions, store, config } = fixture();
    await controller.onMessage(message("source work"));
    const sourceId = store.getUserContext("chat_id:c1")!.currentSessionId!;
    const source = store.getSession(sourceId)!;
    store.setDefaultAgent("chat_id:c1", "acp");
    config.agents.acp!.defaults = { modelProvider: "target", model: "target-model", reasoningEffort: "low" };
    config.agents.codex!.defaults = { modelProvider: "saved", model: "saved-model", reasoningEffort: "medium" };
    store.updateRuntimeSession(sourceId, { permissionMode: "confirm" });
    runtime.readConversation = vi.fn(async function* () {
      yield { turnId: "completed", messages: [{ role: "user" as const, text: "old prompt" }, { role: "assistant" as const, text: "old answer" }] };
    });
    const localHistory = vi.spyOn(store, "readConversation");
    vi.mocked(runtime.startTurn).mockImplementationOnce(async (id, prompt) => {
      expect(store.getUserContext("chat_id:c1")!.currentSessionId).toBe(sourceId);
      expect(id).not.toBe(sourceId);
      expect(prompt).toContain("等待我的新任务");
      return "import_turn";
    });

    const result = await controller.controlCloneTask(sourceId, "migrated", agentName);

    const targetAgent = agentName ?? "acp";
    expect(result.task).toMatchObject({ agentName: targetAgent, permissionMode: "confirm", title: "migrated", status: "running" });
    expect(runtime.createSession).toHaveBeenLastCalledWith(expect.objectContaining({
      agentName: targetAgent, ...config.agents[targetAgent]!.defaults, permissionMode: "confirm",
    }));
    expect(store.getUserContext("chat_id:c1")).toMatchObject({ currentSessionId: result.task.localSessionId, previousSessionId: sourceId, defaultAgent: "acp" });
    expect(runtime.readConversation).toHaveBeenCalledWith(source.remoteSessionId, undefined);
    expect(localHistory).not.toHaveBeenCalled();
    expect(fs.readFileSync(result.contextFile, "utf8")).toContain("old answer");
    expect(store.findIncompleteTurnAttemptForSession(result.task.localSessionId)?.promptText).toContain(JSON.stringify(result.contextFile));
    expect(sessions.get(sourceId)!.activeTurnId).toBe("turn_1");
    expect(runtime.cancelTurn).not.toHaveBeenCalled();
    expect(runtime.steerTurn).not.toHaveBeenCalled();
    expect(runtime.forkSession).not.toHaveBeenCalled();
    if (targetAgent === "codex") expect(result.task.cwd).not.toBe(source.cwd);
  });

  test("Workspace Agent switching imports the Clone conversation with explicit settings independently of the source", async () => {
    const { controller, runtime, sessions, store, config, outbound } = fixture();
    config.agents.target = { ...config.agents.codex!, defaults: { modelProvider: "saved", model: "saved-model", reasoningEffort: "low" } };
    const lookup = AgentRuntimeRegistry.prototype.forAgent;
    using registry = vi.spyOn(AgentRuntimeRegistry.prototype, "forAgent").mockImplementation(function (this: AgentRuntimeRegistry, name) {
      return lookup.call(this, name === "target" ? "codex" : name);
    });
    store.getOrCreateUserContext("chat_id:c1", "codex");
    store.setBoundProjectCwd("chat_id:c1", process.cwd());
    await controller.onMessage(message("source work"));
    const sourceId = store.getUserContext("chat_id:c1")!.currentSessionId!;
    const source = store.getSession(sourceId)!;
    store.updateRuntimeSession(sourceId, { permissionMode: "confirm" });
    runtime.readConversation = vi.fn(async function* () {
      yield { turnId: "completed", messages: [{ role: "user" as const, text: "old prompt" }, { role: "assistant" as const, text: "old answer" }] };
    });
    const settings = { modelProvider: "cloud", model: "cloud-model", reasoningEffort: "high" };

    const task = await controller.controlCloneWorkspaceTask(sourceId, "workspace-target", "ou_owner", "target", settings);

    expect(task).toMatchObject({ contextKey: "workspace:workspace-target", agentName: "target", cwd: process.cwd(), permissionMode: "confirm", ...settings });
    expect(runtime.createSession).toHaveBeenLastCalledWith(expect.objectContaining({
      agentName: "target", cwd: process.cwd(), permissionMode: "confirm", ...settings,
    }));
    expect(runtime.readConversation).toHaveBeenCalledExactlyOnceWith(source.remoteSessionId, undefined);
    const exported = path.join(path.dirname(config.storage.sqlitePath), "context-transfers");
    expect(fs.readFileSync(path.join(exported, fs.readdirSync(exported)[0]!), "utf8")).toContain("old answer");
    expect(runtime.startTurn).toHaveBeenLastCalledWith(task.localSessionId, expect.stringContaining("历史上下文"));
    expect(store.getUserContext("chat_id:c1")?.currentSessionId).toBe(sourceId);
    expect(sessions.get(sourceId)?.activeTurnId).toBe("turn_1");
    expect(runtime.cancelTurn).not.toHaveBeenCalled();
    expect(runtime.forkSession).not.toHaveBeenCalled();
    expect(outbound.createGroup).not.toHaveBeenCalled();
  });

  test("clonegroup exports local ACP dialogue and inherits project directory without switching the source", async () => {
    const { controller, runtime, store, outbound } = fixture();
    store.getOrCreateUserContext("chat_id:c1", "codex");
    store.createSession({ localSessionId: "acp-source", contextKey: "chat_id:c1", agentName: "acp", cwd: process.cwd(), status: "running" });
    store.setCurrentSession("chat_id:c1", "acp-source");
    store.saveTurnSnapshot("completed", "acp-source", { status: "completed", prompt: "local prompt", finalResponse: "local answer", completedAt: 1 });
    store.saveTurnSnapshot("active", "acp-source", { status: "running", prompt: "not included", startedAt: 2 });

    await controller.onMessage({ ...message("/clonegroup Migration --agent codex"), userId: "ou_user" });

    const clonedId = store.getUserContext("chat_id:oc_new_group")!.currentSessionId!;
    expect(store.getSession(clonedId)).toMatchObject({ agentName: "codex", cwd: process.cwd(), title: "Migration" });
    expect(store.getUserContext("chat_id:c1")!.currentSessionId).toBe("acp-source");
    expect(outbound.createGroup).toHaveBeenCalledOnce();
    expect(runtime.startTurn).toHaveBeenCalledOnce();
    expect(runtime.startTurn).toHaveBeenCalledWith(clonedId, expect.stringContaining("历史上下文"));
    expect(runtime.cancelTurn).not.toHaveBeenCalled();
    expect(runtime.forkSession).not.toHaveBeenCalled();
  });

  test("clone follows empty native Fork ancestry without resuming intermediate tasks", async () => {
    const { controller, runtime, store, remoteSessions } = fixture();
    store.getOrCreateUserContext("chat_id:c1", "codex");
    for (const id of ["source", "fork", "nested"]) {
      store.createSession({ localSessionId: id, contextKey: "chat_id:c1", agentName: "codex", cwd: process.cwd(), status: "ready" });
      store.updateRuntimeSession(id, { remoteSessionId: id });
      remoteSessions.push({ id, cwd: process.cwd(), source: "agent-bot", status: "idle" });
    }
    for (const [id, parent] of [["fork", "source"], ["nested", "fork"]]) {
      store.audit("chat_id:c1", "session_forked", { forkedLocalSessionId: id, sourceLocalSessionId: parent, sourceRemoteSessionId: parent, sourceTurnId: "anchor" });
    }
    store.setCurrentSession("chat_id:c1", "nested");
    runtime.readConversation = vi.fn(async function* () {
      yield { turnId: "anchor", messages: [{ role: "user" as const, text: "inherited prompt" }] };
    });

    const result = await controller.controlCloneTask("nested");

    expect(runtime.readConversation).toHaveBeenCalledExactlyOnceWith("source", "anchor");
    expect(fs.readFileSync(result.contextFile, "utf8")).toContain("inherited prompt");
    expect(runtime.resumeSession).not.toHaveBeenCalled();
    expect(runtime.forkSession).not.toHaveBeenCalled();
  });

  test.each(["empty", "export", "create", "import"])("clone keeps the source selected on %s failure", async (failure) => {
    const { controller, runtime, store, config, outbound } = fixture();
    await controller.onMessage(message("source"));
    const sourceId = store.getUserContext("chat_id:c1")!.currentSessionId!;
    runtime.readConversation = vi.fn(async function* () {
      if (failure === "empty") return;
      yield { turnId: "completed", messages: [{ role: "user" as const, text: "history" }] };
      if (failure === "export") throw new Error("history unavailable");
    });
    vi.mocked(runtime.createSession).mockClear();
    if (failure === "create") vi.mocked(runtime.createSession).mockRejectedValueOnce(new Error("create unavailable"));
    if (failure === "import") vi.mocked(runtime.startTurn).mockRejectedValueOnce(new Error("import unavailable"));

    await expect(controller.controlCloneTask(sourceId)).rejects.toThrow();

    expect(store.getUserContext("chat_id:c1")!.currentSessionId).toBe(sourceId);
    expect(outbound.createGroup).not.toHaveBeenCalled();
    expect(runtime.cancelTurn).not.toHaveBeenCalled();
    const files = fs.readdirSync(path.join(path.dirname(config.storage.sqlitePath), "context-transfers"));
    expect(files).toHaveLength(failure === "empty" || failure === "export" ? 0 : 1);
    if (failure === "empty" || failure === "export") expect(runtime.createSession).not.toHaveBeenCalled();
  });

  test("clonegroup validates history and Agent before creating a group and reports a later task failure", async () => {
    const { controller, runtime, store, outbound } = fixture();
    await controller.onMessage(message("source"));
    const sourceId = store.getUserContext("chat_id:c1")!.currentSessionId!;
    const history = vi.fn(async function* () {
      yield { turnId: "completed", messages: [{ role: "user" as const, text: "history" }] };
    });
    runtime.readConversation = history;
    await expect(controller.controlCloneTask(sourceId, undefined, "missing", true, "ou_user")).rejects.toThrow("未知 agent");
    await expect(controller.controlCloneTask(sourceId, undefined, undefined, true)).rejects.toThrow("open_id");
    expect(history).not.toHaveBeenCalled();
    history.mockImplementationOnce(async function* () {});
    await expect(controller.controlCloneTask(sourceId, undefined, undefined, true, "ou_user")).rejects.toThrow("没有可导出");
    expect(outbound.createGroup).not.toHaveBeenCalled();
    vi.mocked(runtime.createSession).mockRejectedValueOnce(new Error("creation failed"));
    await expect(controller.controlCloneTask(sourceId, undefined, undefined, true, "ou_user")).rejects.toThrow("creation failed");
    expect(outbound.sendText).toHaveBeenCalledWith("chat_id:oc_new_group", expect.stringContaining("群已创建，但克隆任务创建失败"));
    expect(store.getUserContext("chat_id:c1")!.currentSessionId).toBe(sourceId);
  });

  test.each(["clone", "clonegroup"])("%s in an unbound topic uses the original Turn and keeps replies in the topic", async (command) => {
    const { controller, runtime, store, listeners, outbound, presenter } = fixture();
    await controller.onMessage({ ...message("source"), messageId: "clone-root", chatId: "c1", chatType: "p2p" });
    const sourceId = store.getUserContext("chat_id:c1")!.currentSessionId!;
    for (const listener of listeners) listener({ type: "turn_completed", sessionId: sourceId, turnId: "turn_1", finalResponse: "done" });
    await vi.waitFor(() => expect(store.findTurnAnchorByMessageId("clone-root")?.turnId).toBe("turn_1"));
    runtime.readConversation = vi.fn(async function* () {
      yield { turnId: "turn_1", messages: [{ role: "assistant" as const, text: "done" }] };
    });
    vi.mocked(runtime.startTurn).mockResolvedValueOnce("import_turn");
    vi.mocked(outbound.sendText).mockClear();
    const incoming = { ...threadMessage("c1", "p2p", "clone-topic", "clone-root", `/${command}`), userId: "ou_user" };

    await controller.onMessage(incoming);

    expect(runtime.readConversation).toHaveBeenCalledWith("thr_1", "turn_1");
    expect(runtime.forkSession).not.toHaveBeenCalled();
    expect(store.getUserContext("chat_id:c1")!.currentSessionId).toBe(sourceId);
    expect(outbound.sendText).not.toHaveBeenCalled();
    expect(outbound.replyText).toHaveBeenCalled();
    const topicTask = store.getUserContext(incoming.contextKey)?.currentSessionId;
    if (command === "clonegroup") expect(topicTask).toBeUndefined();
    else expect(presenter.startPendingTurn).toHaveBeenLastCalledWith(topicTask, incoming.contextKey,
      expect.any(String), expect.objectContaining({ replyInThread: true }), "读取历史上下文（1 轮对话）");
  });

  test("reconciles the original interrupted turn without replaying its prompt", async () => {
    const { controller, runtime, remoteSessions, outbound, presenter, store } = fixture();
    const contextKey = "chat_id:c1:thread_id:t1";
    const recentAt = new Date(Date.now() - 6 * 60 * 1_000).toISOString();
    remoteSessions.push({
      id: "thr_recovery",
      cwd: process.cwd(),
      source: "agent-bot",
      status: "not_loaded",
      lastTurnId: "turn_interrupted",
      lastTurnStatus: "interrupted",
    });
    store.getOrCreateUserContext(contextKey, "codex");
    store.createSession({
      localSessionId: "session_recovery",
      contextKey,
      agentName: "codex",
      cwd: process.cwd(),
      status: "running",
    });
    store.updateRuntimeSession("session_recovery", {
      runtimeKind: "codex",
      remoteSessionId: "thr_recovery",
      lastTurnId: "turn_interrupted",
      lastTurnStatus: "running",
      title: "Interrupted work",
    });
    store.saveTurnSnapshot("turn_interrupted", "session_recovery", {
      sessionId: "session_recovery",
      turnId: "turn_interrupted",
      status: "running",
      startedAt: 1,
      prompt: "finish the original task",
      replyTarget: { messageId: "om_original", replyInThread: true },
      assistantText: "",
      plan: [],
      activities: [],
      completedTools: [],
      failedTools: [],
      fileSummary: [],
    }, contextKey);
    store.createTurnAttempt({
      attemptId: "attempt_recovery",
      localSessionId: "session_recovery",
      contextKey,
      promptText: "finish the original task",
      messageId: "om_user",
      replyMessageId: "om_original",
      turnId: "turn_interrupted",
      status: "running",
      createdAt: recentAt,
      updatedAt: recentAt,
    });

    await controller.recoverInterruptedTasks();

    expect(outbound.replyText).toHaveBeenCalledWith(
      contextKey,
      { messageId: "om_original", replyInThread: true },
      "检测到重启前存在未完成任务，正在核对远端执行状态并尝试恢复。",
    );
    expect(presenter.startPendingTurn).not.toHaveBeenCalled();
    expect(runtime.startTurn).not.toHaveBeenCalled();
    expect(runtime.synchronizeSession).toHaveBeenCalledWith("session_recovery");
    expect(store.getTurnAttempt("attempt_recovery")?.turnId).toBe("turn_interrupted");
  });

  test("keeps a recovered turn in the attached group when the task was created in a private chat", async () => {
    const { controller, runtime, remoteSessions, outbound, outboundRouter, presenter, store } = fixture();
    const privateContextKey = "chat_id:private";
    const groupContextKey = "chat_id:group";
    remoteSessions.push({
      id: "thr_shared_recovery",
      cwd: process.cwd(),
      source: "agent-bot",
      status: "not_loaded",
      lastTurnId: "turn_shared_interrupted",
      lastTurnStatus: "interrupted",
    });
    store.getOrCreateUserContext(privateContextKey, "codex");
    store.getOrCreateUserContext(groupContextKey, "codex");
    store.createSession({
      localSessionId: "session_shared_recovery",
      contextKey: privateContextKey,
      agentName: "codex",
      cwd: process.cwd(),
      status: "running",
    });
    store.attachSessionToContext(groupContextKey, "session_shared_recovery");
    store.setCurrentSession(groupContextKey, "session_shared_recovery");
    store.updateRuntimeSession("session_shared_recovery", {
      runtimeKind: "codex",
      remoteSessionId: "thr_shared_recovery",
      lastTurnId: "turn_shared_interrupted",
      lastTurnStatus: "running",
      title: "Shared interrupted work",
    });
    store.saveTurnSnapshot("turn_shared_interrupted", "session_shared_recovery", {
      sessionId: "session_shared_recovery",
      turnId: "turn_shared_interrupted",
      status: "running",
      startedAt: 1,
      prompt: "finish the shared task",
      assistantText: "",
      plan: [],
      activities: [],
      completedTools: [],
      failedTools: [],
      fileSummary: [],
    }, groupContextKey);
    store.createTurnAttempt({
      attemptId: "attempt_shared_recovery",
      localSessionId: "session_shared_recovery",
      contextKey: groupContextKey,
      promptText: "finish the shared task",
      turnId: "turn_shared_interrupted",
      status: "running",
    });

    await controller.recoverInterruptedTasks();

    expect(outbound.sendText).toHaveBeenCalledWith(
      groupContextKey,
      "检测到重启前存在未完成任务，正在核对远端执行状态并尝试恢复。",
    );
    expect(presenter.startPendingTurn).not.toHaveBeenCalled();
    expect(runtime.startTurn).not.toHaveBeenCalled();
    expect(outboundRouter.getSessionContextKey("session_shared_recovery")).toBe(groupContextKey);
    expect(store.getSession("session_shared_recovery")?.contextKey).toBe(privateContextKey);
  });

  test("expires an interrupted turn inactive for more than twenty minutes without recovering it", async () => {
    const { controller, runtime, outbound, presenter, store } = fixture();
    const staleAt = new Date(Date.now() - 21 * 60 * 1_000).toISOString();
    store.getOrCreateUserContext("chat_id:c1", "codex");
    store.createSession({
      localSessionId: "session_stale_recovery",
      contextKey: "chat_id:c1",
      agentName: "codex",
      cwd: process.cwd(),
      status: "running",
    });
    store.updateRuntimeSession("session_stale_recovery", {
      runtimeKind: "codex",
      remoteSessionId: "thr_stale_recovery",
      lastTurnId: "turn_stale_recovery",
      lastTurnStatus: "running",
      title: "Old interrupted work",
    });
    store.createTurnAttempt({
      attemptId: "attempt_stale_recovery",
      localSessionId: "session_stale_recovery",
      contextKey: "chat_id:c1",
      promptText: "do not revive old work",
      turnId: "turn_stale_recovery",
      status: "running",
      createdAt: staleAt,
      updatedAt: staleAt,
    });

    await controller.recoverInterruptedTasks();

    expect(runtime.startTurn).not.toHaveBeenCalled();
    expect(outbound.sendText).not.toHaveBeenCalled();
    expect(outbound.replyText).not.toHaveBeenCalled();
    expect(presenter.onEvent).toHaveBeenCalledWith(expect.objectContaining({
      type: "turn_status_unknown", turnId: "turn_stale_recovery",
    }));
    expect(store.getTurnAttempt("attempt_stale_recovery")?.status).toBe("unknown");
    expect(store.getSession("session_stale_recovery")).toMatchObject({
      status: "ready",
      lastTurnStatus: "unknown",
    });
  });

  test("does not claim an unverified persisted cancellation succeeded or recover the task", async () => {
    const { controller, runtime, presenter, store } = fixture();
    store.getOrCreateUserContext("chat_id:c1", "codex");
    store.createSession({
      localSessionId: "session_user_cancelled",
      contextKey: "chat_id:c1",
      agentName: "codex",
      cwd: process.cwd(),
      status: "running",
    });
    store.updateRuntimeSession("session_user_cancelled", {
      runtimeKind: "codex",
      remoteSessionId: "thr_user_cancelled",
      lastTurnId: "turn_user_cancelled",
      lastTurnStatus: "running",
    });
    store.createTurnAttempt({
      attemptId: "attempt_user_cancelled",
      localSessionId: "session_user_cancelled",
      contextKey: "chat_id:c1",
      promptText: "do not resume this",
      turnId: "turn_user_cancelled",
      status: "running",
    });
    store.requestTurnAttemptCancellation("turn_user_cancelled");

    await controller.recoverInterruptedTasks();

    expect(runtime.startTurn).not.toHaveBeenCalled();
    expect(presenter.onEvent).toHaveBeenCalledWith(expect.objectContaining({
      type: "turn_status_unknown",
      sessionId: "session_user_cancelled",
      turnId: "turn_user_cancelled",
    }));
    expect(store.getTurnAttempt("attempt_user_cancelled")?.status).toBe("unknown");
    expect(store.getSession("session_user_cancelled")).toMatchObject({
      status: "ready",
      lastTurnStatus: "unknown",
    });
  });

  test("Stop during pending-card preparation prevents submission and survives recovery", async () => {
    const f = fixture();
    await f.controller.onMessage(message("/new --dir ."));
    const id = f.store.getUserContext("chat_id:c1")!.currentSessionId!;
    let release!: () => void;
    const barrier = new Promise<string>((resolve) => { release = () => resolve("pending_stop"); });
    vi.mocked(f.presenter.startPendingTurn).mockReturnValueOnce(barrier);
    const sending = f.controller.onMessage(message("must not be dispatched"));
    await vi.waitFor(() => expect(f.presenter.startPendingTurn).toHaveBeenCalled());
    await f.controller.controlStopTask(id);
    release();
    await sending;
    expect(f.runtime.startTurn).not.toHaveBeenCalled();
    expect(f.store.executionGeneration(id)).toBe(1);
    await f.controller.recoverInterruptedTasks();
    expect(f.runtime.startTurn).not.toHaveBeenCalled();
    await f.controller.onMessage(message("new explicit instruction"));
    expect(f.runtime.startTurn).toHaveBeenCalledTimes(1);
  });

  test("Stop during a queued prompt card preserves the independent queued request", async () => {
    const f = fixture();
    await f.controller.onMessage(message("/new --dir ."));
    const id = f.store.getUserContext("chat_id:c1")!.currentSessionId!;
    f.store.enqueuePrompt({ promptId: "queued", localSessionId: id, contextKey: "chat_id:c1", text: "independent" });
    let release!: () => void;
    vi.mocked(f.presenter.startPendingTurn).mockReturnValueOnce(new Promise<string>((resolve) => { release = () => resolve("pending_queue"); }));
    const draining = f.controller.drainScheduledPrompts(id);
    await vi.waitFor(() => expect(f.presenter.startPendingTurn).toHaveBeenCalled());
    await f.controller.controlStopTask(id);
    release();
    await draining;
    expect(f.runtime.startTurn).not.toHaveBeenCalled();
    expect(f.store.listQueuedPrompts(id)).toMatchObject([{ promptId: "queued", text: "independent" }]);
  });

  test("a Workspace stop only interrupts the displayed turn and preserves queued work", async () => {
    const f = fixture();
    await f.controller.onMessage(message("active work"));
    const id = f.store.getUserContext("chat_id:c1")!.currentSessionId!;
    const activeTurn = f.runtime.getSession(id)!.activeTurnId!;
    const remote = f.store.getSession(id)!.remoteSessionId!;
    f.store.enqueuePrompt({ promptId: "workspace-queue", localSessionId: id, contextKey: "chat_id:c1", text: "later" });

    await expect(f.controller.controlStopTask(id, "already-finished")).resolves.toBe("stale");
    expect(f.runtime.interruptRemoteTurn).not.toHaveBeenCalled();
    expect(f.store.executionGeneration(id)).toBe(0);
    await expect(f.controller.controlStopTask(id, activeTurn)).resolves.toBe("accepted");
    expect(f.runtime.interruptRemoteTurn).toHaveBeenCalledExactlyOnceWith(remote, activeTurn, { sessionId: id, userStop: true });
    expect(f.store.listQueuedPrompts(id)).toMatchObject([{ promptId: "workspace-queue" }]);
    expect(f.store.listCancellationRequestedTurnAttempts()).toMatchObject([{ turnId: activeTurn }]);
  });

  test("an interrupt failure preserves Stop across restart without replay", async () => {
    const f = fixture();
    await f.controller.onMessage(message("work"));
    const id = f.store.getUserContext("chat_id:c1")!.currentSessionId!;
    vi.mocked(f.runtime.interruptRemoteTurn!).mockRejectedValue(new Error("interrupt response lost"));
    await expect(f.controller.controlStopTask(id)).rejects.toThrow("interrupt response lost");
    expect(f.store.listCancellationRequestedTurnAttempts()).toHaveLength(1);
    await f.controller.recoverInterruptedTasks();
    expect(f.runtime.startTurn).toHaveBeenCalledTimes(1);
    expect(f.store.executionGeneration(id)).toBe(1);
    expect(f.store.hasUnknownTurnAttemptForSession(id)).toBe(true);
  });

  test("a live persisted cancellation is not backfilled as a fresh recoverable attempt", async () => {
    const f = fixture();
    await f.controller.onMessage(message("original cancellable work"));
    const id = f.store.getUserContext("chat_id:c1")!.currentSessionId!;
    await f.controller.controlStopTask(id);
    await f.controller.recoverInterruptedTasks();
    expect(f.store.listIncompleteTurnAttempts()).toEqual([]);
    expect(f.store.listCancellationRequestedTurnAttempts()).toHaveLength(1);
    expect(f.runtime.startTurn).toHaveBeenCalledTimes(1);
  });

  test("a delayed Stop acknowledgement never interrupts a newer explicit instruction", async () => {
    const f = fixture();
    await f.controller.onMessage(message("/new --dir ."));
    const id = f.store.getUserContext("chat_id:c1")!.currentSessionId!;
    let release!: () => void;
    vi.mocked(f.outbound.sendText).mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => { release = resolve; });
      return "ack";
    });
    const stopping = f.controller.controlStopTask(id);
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    await f.controller.onMessage(message("new explicit instruction after Stop"));
    release();
    await stopping;
    expect(f.runtime.interruptRemoteTurn).not.toHaveBeenCalled();
    expect(f.runtime.cancelTurn).not.toHaveBeenCalled();
    expect(f.store.findIncompleteTurnAttemptForSession(id)).toMatchObject({ status: "running", executionGeneration: 1 });
  });

  test("a turn acknowledged after Stop receives an interrupt instead of escaping cancellation", async () => {
    const f = fixture();
    await f.controller.onMessage(message("/new --dir ."));
    const id = f.store.getUserContext("chat_id:c1")!.currentSessionId!;
    let release!: () => void;
    vi.mocked(f.runtime.startTurn).mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => { release = resolve; });
      f.runtime.getSession(id)!.activeTurnId = "late_ack";
      return "late_ack";
    });
    const sending = f.controller.onMessage(message("delayed start"));
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    await f.controller.controlStopTask(id);
    release();
    await sending;
    expect(f.runtime.startTurn).toHaveBeenCalledTimes(1);
    expect(f.runtime.cancelTurn).toHaveBeenCalledWith(id, "late_ack", "user");
    expect(f.store.listCancellationRequestedTurnAttempts()).toMatchObject([{ turnId: "late_ack" }]);
  });

  test("reconciles a remotely completed turn after restart without starting it again", async () => {
    const { controller, runtime, sessions, remoteSessions, presenter, store, listeners } = fixture();
    remoteSessions.push({
      id: "thr_completed_offline",
      cwd: process.cwd(),
      source: "agent-bot",
      status: "idle",
      lastTurnId: "turn_completed_offline",
      lastTurnStatus: "completed",
      finalResponse: "completed while Agent Bot was restarting",
    });
    store.getOrCreateUserContext("chat_id:c1", "codex");
    store.createSession({
      localSessionId: "session_completed_offline",
      contextKey: "chat_id:c1",
      agentName: "codex",
      cwd: process.cwd(),
      status: "running",
    });
    store.updateRuntimeSession("session_completed_offline", {
      runtimeKind: "codex",
      remoteSessionId: "thr_completed_offline",
      lastTurnId: "turn_completed_offline",
      lastTurnStatus: "running",
    });
    store.createTurnAttempt({
      attemptId: "attempt_completed_offline",
      localSessionId: "session_completed_offline",
      contextKey: "chat_id:c1",
      promptText: "do not repeat this",
      turnId: "turn_completed_offline",
      status: "running",
    });
    (runtime.synchronizeSession as ReturnType<typeof vi.fn>).mockImplementationOnce(async (sessionId: string) => {
      const session = sessions.get(sessionId)!;
      session.activeTurnId = undefined;
      for (const listener of listeners) {
        listener({
          type: "turn_completed",
          sessionId,
          turnId: "turn_completed_offline",
          finalResponse: "completed while Agent Bot was restarting",
        });
      }
      return session;
    });

    await controller.recoverInterruptedTasks();
    await vi.waitFor(() => {
      expect(store.getTurnAttempt("attempt_completed_offline")?.status).toBe("completed");
    });

    expect(runtime.startTurn).not.toHaveBeenCalled();
    expect(presenter.onEvent).toHaveBeenCalledWith(expect.objectContaining({
      type: "turn_completed",
      turnId: "turn_completed_offline",
    }));
  });

  test("reattaches a remotely active turn to a new thinking card without duplicating execution", async () => {
    const { controller, runtime, remoteSessions, presenter, store } = fixture();
    remoteSessions.push({
      id: "thr_still_active",
      cwd: process.cwd(),
      source: "agent-bot",
      status: "active",
      lastTurnId: "turn_still_active",
      lastTurnStatus: "inProgress",
    });
    store.getOrCreateUserContext("chat_id:c1", "codex");
    store.createSession({
      localSessionId: "session_still_active",
      contextKey: "chat_id:c1",
      agentName: "codex",
      cwd: process.cwd(),
      status: "running",
    });
    store.updateRuntimeSession("session_still_active", {
      runtimeKind: "codex",
      remoteSessionId: "thr_still_active",
      lastTurnId: "turn_still_active",
      lastTurnStatus: "running",
      title: "Still active",
    });
    store.saveTurnSnapshot("turn_still_active", "session_still_active", {
      sessionId: "session_still_active",
      turnId: "turn_still_active",
      status: "running",
      startedAt: 1,
      prompt: "keep monitoring",
      assistantText: "",
      plan: [],
      activities: [],
      completedTools: [],
      failedTools: [],
      fileSummary: [],
    }, "chat_id:c1");
    store.createTurnAttempt({
      attemptId: "attempt_still_active",
      localSessionId: "session_still_active",
      contextKey: "chat_id:c1",
      promptText: "keep monitoring",
      turnId: "turn_still_active",
      status: "running",
    });

    await controller.recoverInterruptedTasks();

    expect(runtime.startTurn).not.toHaveBeenCalled();
    expect(presenter.interruptTurnForRecovery).toHaveBeenCalledWith(
      "session_still_active",
      "chat_id:c1",
      "turn_still_active",
      expect.stringContaining("进度已转移"),
    );
    expect(presenter.startPendingTurn).toHaveBeenCalledWith(
      "session_still_active",
      "chat_id:c1",
      "Still active",
      undefined,
      "恢复重启前的任务：keep monitoring",
    );
    expect(presenter.onEvent).toHaveBeenCalledWith(expect.objectContaining({
      type: "turn_started",
      turnId: "turn_still_active",
    }));
  });

  test("backfills and recovers a pending card created before the turn id was persisted", async () => {
    const { controller, runtime, remoteSessions, presenter, store } = fixture();
    remoteSessions.push({
      id: "thr_pending_window",
      cwd: process.cwd(),
      source: "agent-bot",
      status: "idle",
    });
    store.getOrCreateUserContext("chat_id:c1", "codex");
    store.createSession({
      localSessionId: "session_pending_window",
      contextKey: "chat_id:c1",
      agentName: "codex",
      cwd: process.cwd(),
      status: "ready",
    });
    store.updateRuntimeSession("session_pending_window", {
      runtimeKind: "codex",
      remoteSessionId: "thr_pending_window",
      title: "Pending window",
    });
    store.saveTurnSnapshot("pending_before_crash", "session_pending_window", {
      sessionId: "session_pending_window",
      turnId: "pending_before_crash",
      status: "starting",
      startedAt: Date.now(),
      prompt: "start after reconnect",
      assistantText: "",
      plan: [],
      activities: [],
      completedTools: [],
      failedTools: [],
      fileSummary: [],
    }, "chat_id:c1");

    await controller.recoverInterruptedTasks();

    expect(presenter.onEvent).toHaveBeenCalledWith(expect.objectContaining({
      type: "turn_status_unknown", turnId: "pending_before_crash",
    }));
    expect(runtime.startTurn).not.toHaveBeenCalled();
    expect(store.hasUnknownTurnAttemptForSession("session_pending_window")).toBe(true);
  });

  test("reattaches a live approved-plan continuation to its existing card after restart", async () => {
    const { controller, runtime, remoteSessions, presenter, store } = fixture();
    remoteSessions.push({ id: "thread", cwd: process.cwd(), source: "agent-bot", status: "active",
      lastTurnId: "implementation", lastTurnStatus: "inProgress" });
    store.getOrCreateUserContext("chat_id:c1", "codex");
    store.createSession({ localSessionId: "session", contextKey: "chat_id:c1", agentName: "codex",
      cwd: process.cwd(), status: "running" });
    store.updateRuntimeSession("session", { runtimeKind: "codex", remoteSessionId: "thread",
      lastTurnId: "implementation", lastTurnStatus: "running" });
    store.saveTurnSnapshot("implementation", "session", {
      sessionId: "session", turnId: "implementation", status: "running", startedAt: 1,
      continuedFromTurnId: "plan", previewTurnId: "plan", segmentStartedAt: 2,
      prompt: "original request", assistantText: "", plan: [], activities: [], completedTools: [], failedTools: [], fileSummary: [],
    }, "chat_id:c1");
    store.saveTurnDelivery("implementation", { progressMessageId: "original-card" });
    store.createTurnAttempt({ attemptId: "attempt", localSessionId: "session", contextKey: "chat_id:c1",
      promptText: "implement approved plan", turnId: "implementation", status: "running" });
    await controller.recoverInterruptedTasks();
    expect(runtime.startTurn).not.toHaveBeenCalled();
    expect(presenter.startPendingTurn).not.toHaveBeenCalled();
    expect(presenter.interruptTurnForRecovery).not.toHaveBeenCalled();
    expect(presenter.onEvent).toHaveBeenCalledWith({ type: "turn_started", sessionId: "session", turnId: "implementation", startedAt: 1 });
    expect(store.getTurnDelivery("implementation")?.progressMessageId).toBe("original-card");
  });

  describe("Responses continuation failures", () => {
    const error = JSON.stringify({ type: "error", status: 400, error: {
      message: "Persisted response cannot be replayed.", type: "invalid_request_error",
      code: "unsupported_persisted_item_context", param: "previous_response_id",
    } });

    test("recovers once without replaying user input, keeps reactions pending, and ignores duplicate failures", async () => {
      const f = fixture();
      vi.mocked(f.outbound.addReaction!).mockResolvedValue("reaction");
      f.runtime.recoverResponseContinuation = vi.fn(async (sessionId) => {
        f.sessions.get(sessionId)!.activeTurnId = "continued";
        for (const listener of f.listeners) listener({ type: "turn_started", sessionId, turnId: "continued", startedAt: Date.now() });
        return "continued";
      });
      await f.controller.onMessage({ ...message("finish release"), images: [{ imageKey: "input" }] });
      const session = f.store.listSessions("chat_id:c1")[0]!;
      const attemptId = f.store.findIncompleteTurnAttemptForSession(session.localSessionId)!.attemptId;
      f.sessions.get(session.localSessionId)!.activeTurnId = undefined;
      const failed = { type: "turn_failed" as const, sessionId: session.localSessionId, turnId: "turn_1", message: error };
      for (const listener of f.listeners) { listener(failed); listener(failed); }
      await vi.waitFor(() => expect(f.store.getTurnAttempt(attemptId)).toMatchObject({ turnId: "continued", retryCount: 1, status: "running" }));
      expect(f.store.provenance.forTurn("continued", session.localSessionId)).toMatchObject({
        instructionId: "m-finish release", trigger: "response_continuation", parentSourceTurnId: "turn_1",
      });
      expect(f.runtime.startTurn).toHaveBeenCalledTimes(1);
      expect(f.runtime.recoverResponseContinuation).toHaveBeenCalledExactlyOnceWith(session.localSessionId, "turn_1", expect.any(AbortSignal));
      expect(f.presenter.startPendingTurn).toHaveBeenLastCalledWith(session.localSessionId, "chat_id:c1", expect.any(String),
        undefined, "恢复模型续接：finish release");
      expect(f.store.getMessageReaction("m-finish release")).toMatchObject({ turnId: "continued", status: "pending", emojiType: "OnIt" });
      f.sessions.get(session.localSessionId)!.activeTurnId = undefined;
      for (const listener of f.listeners) listener({ ...failed, turnId: "continued" });
      await vi.waitFor(() => expect(f.store.getTurnAttempt(attemptId)?.status).toBe("failed"));
      expect(f.runtime.recoverResponseContinuation).toHaveBeenCalledTimes(1);
      expect(f.runtime.startTurn).toHaveBeenCalledTimes(1);
    });

    test.each([false, true])("does not retry an ambiguous continuation start or replay the prompt (disconnect event: %s)", async (disconnect) => {
      const f = fixture();
      vi.mocked(f.presenter.startPendingTurn).mockResolvedValue("pending_continuation");
      f.runtime.recoverResponseContinuation = vi.fn(async (sessionId) => {
        if (disconnect) {
          for (const listener of f.listeners) listener({ type: "turn_started", sessionId, turnId: "continued", startedAt: Date.now() });
          for (const listener of f.listeners) listener({ type: "turn_status_unknown", sessionId, turnId: "continued", message: "App Server disconnected: connection closed." });
        }
        throw new Error("App Server request timed out: turn/start");
      });
      await f.controller.onMessage(message("do not replay this"));
      const session = f.store.listSessions("chat_id:c1")[0]!;
      f.sessions.get(session.localSessionId)!.activeTurnId = undefined;
      for (const listener of f.listeners) listener({ type: "turn_failed", sessionId: session.localSessionId, turnId: "turn_1", message: error });
      await vi.waitFor(() => expect(f.store.getSession(session.localSessionId)?.lastTurnStatus).toBe("unknown"));
      expect(f.runtime.recoverResponseContinuation).toHaveBeenCalledTimes(1);
      expect(f.runtime.startTurn).toHaveBeenCalledTimes(1);
      expect(f.presenter.onEvent).toHaveBeenCalledWith(expect.objectContaining({ type: "turn_status_unknown" }));
    });

    test("allows Stop to cancel recovery before a new turn is submitted", async () => {
      const f = fixture();
      f.runtime.recoverResponseContinuation = vi.fn(async () => "unexpected");
      await f.controller.onMessage(message("stop before recovery"));
      const session = f.store.listSessions("chat_id:c1")[0]!;
      const attemptId = f.store.findIncompleteTurnAttemptForSession(session.localSessionId)!.attemptId;
      f.sessions.get(session.localSessionId)!.activeTurnId = undefined;
      const remote = f.remoteSessions.find((r) => r.id === session.remoteSessionId)!;
      remote.status = "idle";
      remote.lastTurnStatus = "failed";
      let release!: () => void;
      const barrier = new Promise<void>((resolve) => { release = resolve; });
      vi.mocked(f.presenter.onEvent).mockImplementationOnce(async () => { await barrier; });
      for (const listener of f.listeners) listener({ type: "turn_failed", sessionId: session.localSessionId, turnId: "turn_1", message: error });
      await vi.waitFor(() => expect(f.store.getTurnAttempt(attemptId)?.retryCount).toBe(1));
      await f.controller.onMessage(message("/stop"));
      release();
      await vi.waitFor(() => expect(f.store.getTurnAttempt(attemptId)?.status).toBe("cancelled"));
      expect(f.runtime.recoverResponseContinuation).not.toHaveBeenCalled();
      expect(f.runtime.startTurn).toHaveBeenCalledTimes(1);
    });

    test.each(["unsupported-runtime", "cancelling", "pending-provider"])("does not recover with %s", async (scenario) => {
      const f = fixture();
      if (scenario !== "unsupported-runtime") f.runtime.recoverResponseContinuation = vi.fn(async () => "unexpected");
      await f.controller.onMessage(message("keep task ownership"));
      const session = f.store.listSessions("chat_id:c1")[0]!;
      if (scenario === "cancelling") f.store.requestTurnAttemptCancellation("turn_1");
      if (scenario === "pending-provider") f.store.savePendingProviderSettings({ localSessionId: session.localSessionId,
        contextKey: "chat_id:c1", settings: { modelProvider: "other", model: "gpt-test", reasoningEffort: "high", permissionMode: "auto" } });
      f.sessions.get(session.localSessionId)!.activeTurnId = undefined;
      for (const listener of f.listeners) listener({ type: "turn_failed", sessionId: session.localSessionId, turnId: "turn_1", message: error });
      await vi.waitFor(() => expect(f.store.getSession(session.localSessionId)?.lastTurnStatus).toBe("failed"));
      if (f.runtime.recoverResponseContinuation) expect(f.runtime.recoverResponseContinuation).not.toHaveBeenCalled();
      expect(f.runtime.startTurn).toHaveBeenCalledTimes(1);
    });
  });

  test("does not replay a submitted prompt after transient model failure", async () => {
    const f = fixture();
    await f.controller.onMessage(message("finish despite provider overload"));
    const session = f.store.listSessions("chat_id:c1")[0]!;
    const attempt = f.store.findIncompleteTurnAttemptForSession(session.localSessionId)!;
    f.sessions.get(session.localSessionId)!.activeTurnId = undefined;
    for (const listener of f.listeners) listener({ type: "turn_failed", sessionId: session.localSessionId,
      turnId: "turn_1", message: "503 Service Unavailable: model provider overloaded" });
    await vi.waitFor(() => expect(f.store.getTurnAttempt(attempt.attemptId)).toMatchObject({
      turnId: "turn_1", retryCount: 0, status: "failed", submissionState: "submitted",
    }));
    expect(f.runtime.startTurn).toHaveBeenCalledTimes(1);
  });

  test("ambiguous submission survives restart without replay and keeps queued prompts", async () => {
    const f = fixture();
    vi.mocked(f.runtime.startTurn).mockRejectedValueOnce(new Error("turn/start response lost"));
    vi.mocked(f.presenter.startPendingTurn).mockResolvedValue("pending_lost");
    await f.controller.onMessage(message("perform irreversible work once"));
    const session = f.store.listSessions("chat_id:c1")[0]!;
    expect(f.store.hasUnknownTurnAttemptForSession(session.localSessionId)).toBe(true);
    f.store.enqueuePrompt({ promptId: "later", localSessionId: session.localSessionId,
      contextKey: "chat_id:c1", text: "separate queued request" });
    await f.controller.recoverInterruptedTasks();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(f.runtime.startTurn).toHaveBeenCalledTimes(1);
    expect(f.store.countQueuedPrompts(session.localSessionId)).toBe(1);
    expect(f.presenter.onEvent).toHaveBeenCalledWith(expect.objectContaining({ type: "turn_status_unknown" }));
  });

  test("ambiguous steering is not resubmitted or silently queued", async () => {
    const f = fixture();
    await f.controller.onMessage(message("original"));
    vi.mocked(f.runtime.steerTurn).mockRejectedValueOnce(new Error("response lost"));
    await f.controller.onMessage(message("addition"));
    const session = f.store.listSessions("chat_id:c1")[0]!;
    expect(f.runtime.startTurn).toHaveBeenCalledTimes(1);
    expect(f.runtime.steerTurn).toHaveBeenCalledTimes(1);
    expect(f.store.countQueuedPrompts(session.localSessionId)).toBe(0);
    expect(f.outbound.sendText).toHaveBeenCalledWith("chat_id:c1", expect.stringContaining("提交结果待核实"));
  });

  test.each([false, true])("queues user instructions separately from an active notification turn (topic: %s)", async (topic) => {
    const f = fixture();
    const contextKey = topic ? "chat_id:c1:thread_id:topic" : "chat_id:c1";
    const incoming = (messageId: string, text: string): IncomingMessage => ({
      messageId, contextKey, text, ...(topic ? { replyInThread: true } : {}),
    });
    await f.controller.onMessage(incoming("om_original", "original work"));
    const sessionId = f.store.getUserContext(contextKey)!.currentSessionId!;
    const original = reduceTurnEvent(createTurnViewState(sessionId, "turn_1", 1, undefined, undefined, undefined, "original work"),
      { type: "turn_completed", sessionId, turnId: "turn_1", finalResponse: "Original answer" });
    f.store.saveTurnSnapshot("turn_1", sessionId, original, contextKey);
    f.store.markTurnAttemptTerminal("turn_1", "completed");
    const identity = { sessionId, turnId: "background" };
    const notification = reduceTurnEvent(reduceTurnEvent(createTurnViewState(sessionId, identity.turnId, 2),
      { ...identity, type: "turn_started", startedAt: 2 }),
      { ...identity, type: "progress", activityId: "commentary:task-notification:note", text: "后台任务已完成" });
    f.store.saveTurnSnapshot(identity.turnId, sessionId, notification, contextKey);
    f.store.updateRuntimeSession(sessionId, { lastTurnId: identity.turnId, lastTurnStatus: "running" });
    f.sessions.get(sessionId)!.activeTurnId = identity.turnId;
    const remote = f.remoteSessions.find((entry) => entry.id === f.sessions.get(sessionId)!.remoteSessionId)!;
    Object.assign(remote, { status: "active", lastTurnId: identity.turnId, lastTurnStatus: "inProgress" });
    await f.controller.onMessage(incoming("om_user", "恢复暂存文件"));
    await f.controller.onMessage({ ...incoming("om_image", "参考图片"), images: [{ imageKey: "img_context" }] });
    expect(f.runtime.steerTurn).not.toHaveBeenCalled();
    expect(f.runtime.cancelTurn).not.toHaveBeenCalled();
    expect(f.runtime.startTurn).toHaveBeenCalledOnce();
    expect(f.presenter.appendSteerMessage).not.toHaveBeenCalled();
    expect(f.store.getTurnSnapshot("turn_1")).toEqual(original);
    expect(f.store.getTurnSnapshot(identity.turnId)).toEqual(notification);
    expect(f.store.listQueuedPrompts(sessionId)).toMatchObject([
      { contextKey, messageId: "om_user", text: "恢复暂存文件", ...(topic ? { replyMessageId: "om_user" } : {}) },
      { contextKey, messageId: "om_image", text: "参考图片", localImagePaths: [path.join(process.cwd(), "img_context.png")] },
    ]);
    const queueCard = topic ? vi.mocked(f.outbound.replyInteractiveCard!).mock.calls.at(-1)?.[2]
      : vi.mocked(f.outbound.sendInteractiveCard).mock.calls.at(-1)?.[1];
    expect(JSON.stringify(queueCard)).toContain("恢复暂存文件");
    f.sessions.get(sessionId)!.activeTurnId = undefined;
    Object.assign(remote, { status: "idle", lastTurnStatus: "completed" });
    for (const listener of f.listeners) listener({ ...identity, type: "turn_completed", finalResponse: "Notification follow-up" });
    await vi.waitFor(() => expect(f.runtime.startTurn).toHaveBeenCalledTimes(2));
    expect(f.runtime.startTurn).toHaveBeenLastCalledWith(sessionId, "恢复暂存文件");
    expect(f.presenter.startPendingTurn).toHaveBeenLastCalledWith(sessionId, contextKey, expect.any(String),
      topic ? { messageId: "om_user", replyInThread: true } : undefined, "恢复暂存文件");
    expect(f.store.countQueuedPrompts(sessionId)).toBe(1);
    expect(f.runtime.steerTurn).not.toHaveBeenCalled();
  });

  test("keeps steering the main turn when it contains an in-turn task notification", async () => {
    const f = fixture();
    await f.controller.onMessage(message("original work"));
    const sessionId = f.store.getUserContext("chat_id:c1")!.currentSessionId!;
    const state = reduceTurnEvent(createTurnViewState(sessionId, "turn_1", 1, undefined, undefined, undefined, "original work"),
      { type: "progress", sessionId, turnId: "turn_1", activityId: "commentary:task-notification:note", text: "后台任务已完成" });
    f.store.saveTurnSnapshot("turn_1", sessionId, state, "chat_id:c1");
    await f.controller.onMessage(message("additional instruction"));
    expect(f.runtime.steerTurn).toHaveBeenCalledExactlyOnceWith(sessionId, "turn_1", "additional instruction");
    expect(f.presenter.appendSteerMessage).toHaveBeenCalledWith(sessionId, "turn_1", "additional instruction", "m-additional instruction");
    expect(f.store.countQueuedPrompts(sessionId)).toBe(0);
  });

  test("does not retry steering into a notification turn found during reconciliation", async () => {
    const f = fixture();
    await f.controller.onMessage(message("original work"));
    const sessionId = f.store.getUserContext("chat_id:c1")!.currentSessionId!;
    const notification = reduceTurnEvent(createTurnViewState(sessionId, "background", 2),
      { type: "progress", sessionId, turnId: "background", activityId: "commentary:task-notification:note", text: "后台任务已完成" });
    vi.mocked(f.runtime.steerTurn).mockImplementationOnce(async () => {
      f.sessions.get(sessionId)!.activeTurnId = "background";
      f.store.saveTurnSnapshot("background", sessionId, notification, "chat_id:c1");
      throw new TurnNotSubmittedError(new Error("Original turn has ended"));
    });
    await f.controller.onMessage(message("additional instruction"));
    expect(f.runtime.steerTurn).toHaveBeenCalledExactlyOnceWith(sessionId, "turn_1", "additional instruction");
    expect(f.presenter.appendSteerMessage).not.toHaveBeenCalled();
    expect(f.store.listQueuedPrompts(sessionId)).toMatchObject([{ text: "additional instruction" }]);
  });

  test("retries only proven pre-dispatch connection failures", async () => {
    const { controller, runtime, store } = fixture();
    const startTurn = runtime.startTurn as ReturnType<typeof vi.fn>;
    startTurn
      .mockRejectedValueOnce(new TurnNotSubmittedError(new Error("App Server connection closed.")))
      .mockRejectedValueOnce(new TurnNotSubmittedError(new Error("App Server connection closed.")))
      .mockRejectedValueOnce(new TurnNotSubmittedError(new Error("App Server connection closed.")));

    await controller.onMessage(message("survive App Server startup crashes"));

    expect(startTurn).toHaveBeenCalledTimes(4);
    const session = store.listSessions("chat_id:c1")[0]!;
    expect(store.findIncompleteTurnAttemptForSession(session.localSessionId)).toMatchObject({
      retryCount: 3,
      status: "running",
      turnId: "turn_1",
    });
    const records = store.provenance.listForAttempt(store.findIncompleteTurnAttemptForSession(session.localSessionId)!.attemptId);
    expect(records.map((entry) => entry.trigger)).toEqual(["user", "retry", "retry", "retry"]);
    expect(new Set(records.map((entry) => entry.instructionId)).size).toBe(1);
  });

  test("keeps a disconnected submitted turn unverified without replay", async () => {
    const { controller, runtime, sessions, store, listeners } = fixture();
    await controller.onMessage(message("continue after an App Server crash"));
    const session = store.listSessions("chat_id:c1")[0]!;
    sessions.get(session.localSessionId)!.activeTurnId = undefined;

    for (const listener of listeners) {
      listener({
        type: "turn_status_unknown",
        sessionId: session.localSessionId,
        turnId: "turn_1",
        message: "App Server disconnected: App Server exited (code=3221226505, signal=null).",
      });
    }

    await vi.waitFor(() => expect(store.getSession(session.localSessionId)?.lastTurnStatus).toBe("unknown"));
    expect(store.hasUnknownTurnAttemptForSession(session.localSessionId)).toBe(true);
    expect(runtime.startTurn).toHaveBeenCalledTimes(1);
  });

  test.each([
    "Stream disconnected: Failed to authenticate with model provider",
    "Model provider error: unauthenticated",
    "Model provider error: HTTP 401",
    "Model provider error: HTTP 403",
  ])("does not retry authentication failures at turn start or completion: %s", async (error) => {
    const f = fixture();
    vi.mocked(f.runtime.startTurn).mockRejectedValueOnce(new Error(error));
    await f.controller.onMessage(message("authentication start failure"));
    expect(f.runtime.startTurn).toHaveBeenCalledOnce();
    vi.mocked(f.runtime.startTurn).mockClear();
    await f.controller.onMessage(message("authentication completion failure"));
    const id = f.store.getUserContext("chat_id:c1")!.currentSessionId!;
    const attempt = f.store.findIncompleteTurnAttemptForSession(id)!;
    f.runtime.getSession(id)!.activeTurnId = undefined;
    for (const listener of f.listeners) listener({ type: "turn_failed", sessionId: id, turnId: "turn_1", message: error });
    await vi.waitFor(() => expect(f.store.getSession(id)?.lastTurnStatus).toBe("failed"));
    expect(f.store.getTurnAttempt(attempt.attemptId)?.retryCount).toBe(0);
    expect(f.runtime.startTurn).toHaveBeenCalledOnce();
  });

  test("does not retry a permanent LLM request failure", async () => {
    const { controller, runtime, sessions, store, listeners } = fixture();

    await controller.onMessage(message("request beyond the context window"));
    const session = store.listSessions("chat_id:c1")[0]!;
    sessions.get(session.localSessionId)!.activeTurnId = undefined;
    for (const listener of listeners) {
      listener({
        type: "turn_failed",
        sessionId: session.localSessionId,
        turnId: "turn_1",
        message: "Maximum context length exceeded for this model",
      });
    }

    await vi.waitFor(() => expect(store.getSession(session.localSessionId)).toMatchObject({
      status: "failed",
      lastTurnStatus: "failed",
    }));
    expect(runtime.startTurn).toHaveBeenCalledTimes(1);
  });

  test("uses a completed snapshot as the next turn parent after stale crash state", async () => {
    const { controller, store, listeners } = fixture();

    await controller.onMessage(message("before crash"));
    const task = store.listSessions("chat_id:c1")[0]!;
    store.saveTurnSnapshot("turn_1", task.localSessionId, {
      turnId: "turn_1",
      status: "completed",
      startedAt: 1_000,
      completedAt: 2_000,
    }, "chat_id:c1");
    store.updateRuntimeSession(task.localSessionId, {
      lastTurnId: "turn_1",
      lastTurnStatus: "running",
    });
    const saveTurnParent = vi.spyOn(store, "saveTurnParent");

    for (const listener of listeners) {
      listener({
        type: "turn_started",
        sessionId: task.localSessionId,
        turnId: "turn_2",
        startedAt: 3_000,
      });
    }

    await vi.waitFor(() => expect(saveTurnParent).toHaveBeenCalledWith(
      "turn_2",
      task.localSessionId,
      "turn_1",
    ));
  });

  test("records an Open ID from private chat after acknowledging the message", async () => {
    const { controller, outbound, rememberFeishuUserOpenId } = fixture();

    await controller.onMessage({
      messageId: "m-private-owner",
      contextKey: "chat_id:p2p-owner",
      chatId: "p2p-owner",
      chatType: "p2p",
      userId: "ou_owner",
      text: "/help",
    });
    await controller.onMessage({
      messageId: "m-group-member",
      contextKey: "chat_id:group",
      chatId: "group",
      chatType: "group",
      userId: "ou_group_member",
      text: "/help",
    });
    await controller.onMessage({
      messageId: "m-private-union",
      contextKey: "chat_id:p2p-union",
      chatId: "p2p-union",
      chatType: "p2p",
      userId: "on_union_id",
      text: "/help",
    });

    expect(rememberFeishuUserOpenId).toHaveBeenCalledOnce();
    expect(rememberFeishuUserOpenId).toHaveBeenCalledWith("ou_owner");
    expect(vi.mocked(outbound.addReaction!).mock.invocationCallOrder[0]).toBeLessThan(
      rememberFeishuUserOpenId.mock.invocationCallOrder[0]!,
    );
  });

  test.each(["cancel", "now"] as const)("routes automatic update %s once without creating an Agent turn", async (operation) => {
    const { controller, cancelAutomaticUpdate, startAutomaticUpdateNow, config, runtime } = fixture();
    const handler = operation === "now" ? startAutomaticUpdateNow : cancelAutomaticUpdate;
    config.feishu.userOpenId = "ou_owner";
    config.feishu.respondToOwnerOnly = true;
    const action = {
      actionId: "cancel-auto-update", contextKey: "chat_id:private", messageId: "om_update", userId: "ou_owner",
      value: { action: `agentbot_update_${operation}`, version: "0.1.23", token: "update-token" },
    };
    await controller.onCardAction({ ...action, actionId: "not-owner", userId: "ou_other" });
    expect(handler).not.toHaveBeenCalled();
    await controller.onCardAction(action);
    await controller.onCardAction(action);
    expect(handler).toHaveBeenCalledExactlyOnceWith(action);
    expect(runtime.startTurn).not.toHaveBeenCalled();
  });

  test("forces a safe restart once through the existing owner check", async () => {
    const { controller, forceSafeRestart, restart, cancelSafeRestart, runtime, config } = fixture();
    config.feishu.userOpenId = "ou_owner";
    config.feishu.respondToOwnerOnly = true;
    const action = {
      actionId: "force-safe-restart", contextKey: "chat_id:c1", messageId: "om_restart", userId: "ou_owner",
      value: { action: "safe_restart_force", scheduleId: "7" },
    };
    await controller.onCardAction({ ...action, actionId: "force-not-owner", userId: "ou_other" });
    expect(forceSafeRestart).not.toHaveBeenCalled();
    await controller.onCardAction(action);
    await controller.onCardAction(action);
    expect(forceSafeRestart).toHaveBeenCalledExactlyOnceWith(7);
    expect(restart).not.toHaveBeenCalled();
    expect(cancelSafeRestart).not.toHaveBeenCalled();
    expect(runtime.startTurn).not.toHaveBeenCalled();
  });

  test("reports a stale forced restart without starting a new plan", async () => {
    const { controller, forceSafeRestart, restart, outbound } = fixture();
    forceSafeRestart.mockResolvedValueOnce(false);
    await controller.onCardAction({
      actionId: "force-stale", contextKey: "chat_id:c1", messageId: "om_restart_old",
      value: { action: "safe_restart_force", scheduleId: "3" },
    });
    expect(forceSafeRestart).toHaveBeenCalledExactlyOnceWith(3);
    expect(restart).not.toHaveBeenCalled();
    expect(outbound.sendText).toHaveBeenCalledWith("chat_id:c1", "该安全重启计划已失效，请查看最新状态卡片。");
  });

  test.each([undefined, "", "0", "-1", "1.5", "bad", "9007199254740992"])(
    "rejects an invalid forced restart schedule %s", async (scheduleId) => {
      const { controller, forceSafeRestart, outbound } = fixture();
      await controller.onCardAction({
        actionId: "force-invalid", contextKey: "chat_id:c1", messageId: "om_restart",
        value: { action: "safe_restart_force", scheduleId },
      });
      expect(forceSafeRestart).not.toHaveBeenCalled();
      expect(outbound.sendText).toHaveBeenCalledWith("chat_id:c1", "安全重启卡片无效，请使用最新的状态卡片。");
    },
  );

  test("stops only the selected restart blocker across conversations without replacing the restart card", async () => {
    const { controller, runtime, store, outbound, forceSafeRestart, cancelSafeRestart } = fixture();
    await controller.onMessage(message("start local task"));
    const currentId = store.getUserContext("chat_id:c1")!.currentSessionId!;
    await controller.onMessage({ messageId: "m-blocker", contextKey: "chat_id:other", text: "start another task" });
    const blockerId = store.getUserContext("chat_id:other")!.currentSessionId!;
    const blocker = store.getSession(blockerId)!;
    vi.mocked(outbound.updateInteractiveCard).mockClear();
    const action = {
      actionId: "stop-restart-blocker", contextKey: "chat_id:c1", messageId: "om_restart",
      value: { action: "session_stop", sessionId: blockerId, cardView: "safe_restart" },
    };

    await controller.onCardAction(action);
    await controller.onCardAction(action);

    expect(runtime.interruptRemoteTurn).toHaveBeenCalledExactlyOnceWith(blocker.remoteSessionId, "turn_1", { sessionId: blockerId, userStop: true });
    expect(store.getUserContext("chat_id:c1")!.currentSessionId).toBe(currentId);
    expect(store.getUserContext("chat_id:other")!.currentSessionId).toBe(blockerId);
    expect(outbound.updateInteractiveCard).not.toHaveBeenCalled();
    expect(runtime.listRemoteSessions).not.toHaveBeenCalled();
    expect(forceSafeRestart).not.toHaveBeenCalled();
    expect(cancelSafeRestart).not.toHaveBeenCalled();
  });

  test("cancels a safe restart from its card action once", async () => {
    const { controller, cancelSafeRestart, outbound } = fixture();
    const action = {
      actionId: "cancel-safe-restart",
      contextKey: "chat_id:c1",
      messageId: "om_restart",
      value: {
        action: "safe_restart_cancel",
        scheduleId: "7",
      },
    };

    await controller.onCardAction(action);
    await controller.onCardAction(action);

    expect(cancelSafeRestart).toHaveBeenCalledOnce();
    expect(cancelSafeRestart).toHaveBeenCalledWith(7);
    expect(outbound.sendText).not.toHaveBeenCalled();
  });

  test("routes restart terminal closure once without stopping a task or forcing restart", async () => {
    const { controller, stopSafeRestartTerminal, runtime, forceSafeRestart, cancelSafeRestart, config, outbound } = fixture();
    config.feishu.userOpenId = "ou_owner";
    config.feishu.respondToOwnerOnly = true;
    const action = { actionId: "stop-terminal", contextKey: "chat_id:c1", messageId: "om_restart", userId: "ou_owner",
      value: { action: "safe_restart_terminal_stop", scheduleId: "1", terminalId: "a".repeat(32) } };
    await controller.onCardAction({ ...action, actionId: "stop-terminal-other", userId: "ou_other" }); expect(stopSafeRestartTerminal).not.toHaveBeenCalled();
    await controller.onCardAction(action); await controller.onCardAction(action);
    expect(stopSafeRestartTerminal).toHaveBeenCalledExactlyOnceWith(action);
    expect(outbound.sendText).toHaveBeenCalledWith("chat_id:c1", "已请求结束对应终端");
    expect(runtime.interruptRemoteTurn).not.toHaveBeenCalled(); expect(forceSafeRestart).not.toHaveBeenCalled(); expect(cancelSafeRestart).not.toHaveBeenCalled();
  });

  test("reports a stale safe restart card without affecting another schedule", async () => {
    const { controller, cancelSafeRestart, outbound } = fixture();
    cancelSafeRestart.mockResolvedValueOnce(false);

    await controller.onCardAction({
      actionId: "cancel-stale-safe-restart",
      contextKey: "chat_id:c1",
      messageId: "om_restart_old",
      value: {
        action: "safe_restart_cancel",
        scheduleId: "3",
      },
    });

    expect(cancelSafeRestart).toHaveBeenCalledWith(3);
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:c1",
      "该安全重启计划已失效，请查看最新状态卡片。",
    );
  });

  test("resets the current task in place and keeps historical card origins usable", async () => {
    const { controller, runtime, sessions, remoteSessions, outbound, store } = fixture();
    await controller.onMessage(message("build reset history"));
    const task = store.listSessions("chat_id:c1")[0]!;
    const sourceRemoteSessionId = task.remoteSessionId!;
    const sourceRemote = remoteSessions.find((remote) => remote.id === sourceRemoteSessionId)!;
    sessions.get(task.localSessionId)!.activeTurnId = undefined;
    sourceRemote.status = "idle";
    sourceRemote.lastTurnId = "turn_2";
    sourceRemote.lastTurnStatus = "completed";
    store.updateSession(task.localSessionId, { status: "ready" });
    store.updateRuntimeSession(task.localSessionId, { lastTurnId: "turn_2", lastTurnStatus: "completed" });
    store.saveTurnSnapshot("turn_1", task.localSessionId, {
      sessionId: task.localSessionId,
      turnId: "turn_1",
      prompt: "Review the reset implementation",
      status: "completed",
      startedAt: 1,
      completedAt: 1_000,
      assistantText: "",
      plan: [],
      activities: [],
      completedTools: [],
      failedTools: [],
      fileSummary: [],
    }, "chat_id:c1");
    store.saveTurnSnapshot("turn_2", task.localSessionId, {
      sessionId: task.localSessionId,
      turnId: "turn_2",
      status: "completed",
      startedAt: 2,
      assistantText: "",
      plan: [],
      activities: [],
      completedTools: [],
      failedTools: [],
      fileSummary: [],
    }, "chat_id:c1");
    store.saveTurnRuntimeOrigin("turn_1", task.localSessionId, task.agentName, sourceRemoteSessionId);
    store.saveTurnRuntimeOrigin("turn_2", task.localSessionId, task.agentName, sourceRemoteSessionId);

    await controller.onCardAction({
      actionId: "reset-to-turn-1",
      contextKey: "chat_id:c1",
      messageId: "om_turn_1",
      value: { action: "turn_reset", sessionId: task.localSessionId, turnId: "turn_1" },
    });

    expect(runtime.forkSession).toHaveBeenLastCalledWith(expect.objectContaining({
      localSessionId: task.localSessionId,
      remoteSessionId: sourceRemoteSessionId,
      lastTurnId: "turn_1",
      title: task.title,
    }));
    expect(store.getUserContext("chat_id:c1")?.currentSessionId).toBe(task.localSessionId);
    expect(store.getSession(task.localSessionId)).toMatchObject({
      remoteSessionId: `${sourceRemoteSessionId}_fork`,
      lastTurnId: "turn_1",
      lastTurnStatus: "completed",
      status: "ready",
    });
    expect(outbound.sendText).toHaveBeenLastCalledWith("chat_id:c1", expect.any(String));
    const resetNotice = String(vi.mocked(outbound.sendText).mock.calls.at(-1)?.[1]);
    expect(resetNotice).toContain("已将当前任务重置到：\nReview the reset implementation\n");
    expect(resetNotice).toContain("完成时间：");
    expect(resetNotice).toContain("\nTurn ID：turn_1\n");
    expect(resetNotice).toContain("后续对话将从该轮完成后的状态继续；本地文件没有回退。");

    await controller.onCardAction({
      actionId: "reset-back-to-old-turn-2",
      contextKey: "chat_id:c1",
      messageId: "om_turn_2",
      value: { action: "turn_reset", sessionId: task.localSessionId, turnId: "turn_2" },
    });
    expect(runtime.forkSession).toHaveBeenLastCalledWith(expect.objectContaining({
      localSessionId: task.localSessionId,
      remoteSessionId: sourceRemoteSessionId,
      lastTurnId: "turn_2",
    }));
  });

  test("queues messages received while Reset is replacing the current App Server task", async () => {
    const { controller, runtime, sessions, remoteSessions, outbound, store, listeners } = fixture();
    await controller.onMessage(message("build reset history"));
    const task = store.listSessions("chat_id:c1")[0]!;
    const sourceRemoteSessionId = task.remoteSessionId!;
    const sourceRemote = remoteSessions.find((remote) => remote.id === sourceRemoteSessionId)!;
    sessions.get(task.localSessionId)!.activeTurnId = undefined;
    sourceRemote.status = "idle";
    sourceRemote.lastTurnId = "turn_latest";
    sourceRemote.lastTurnStatus = "completed";
    store.updateSession(task.localSessionId, { status: "ready" });
    store.updateRuntimeSession(task.localSessionId, {
      lastTurnId: "turn_latest",
      lastTurnStatus: "completed",
    });
    store.saveTurnSnapshot("turn_target", task.localSessionId, {
      sessionId: task.localSessionId,
      turnId: "turn_target",
      prompt: "Reset target",
      status: "completed",
      startedAt: 1,
      completedAt: 2,
    }, "chat_id:c1");
    store.saveTurnRuntimeOrigin("turn_target", task.localSessionId, task.agentName, sourceRemoteSessionId);

    const forkSession = vi.mocked(runtime.forkSession!);
    const originalForkSession = forkSession.getMockImplementation()!;
    let releaseReset!: () => void;
    const resetGate = new Promise<void>((resolve) => {
      releaseReset = resolve;
    });
    let resetStarted!: () => void;
    const resetStartedPromise = new Promise<void>((resolve) => {
      resetStarted = resolve;
    });
    forkSession.mockImplementationOnce(async (input) => {
      resetStarted();
      await resetGate;
      return originalForkSession(input);
    });

    const startTurn = vi.mocked(runtime.startTurn);
    startTurn.mockClear();
    vi.mocked(outbound.downloadImage!).mockClear();
    let startedRemoteSessionId: string | undefined;
    startTurn.mockImplementationOnce(async (sessionId) => {
      startedRemoteSessionId = sessions.get(sessionId)?.remoteSessionId;
      const turnId = "turn_after_reset";
      for (const listener of listeners) listener({ type: "turn_started", sessionId, turnId, startedAt: 3 });
      return turnId;
    });

    const resetAction = controller.onCardAction({
      actionId: "reset-before-new-message",
      contextKey: "chat_id:c1",
      messageId: "om_turn_target",
      value: { action: "turn_reset", sessionId: task.localSessionId, turnId: "turn_target" },
    });
    await resetStartedPromise;
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:c1",
      "Reset 正在进行，请稍后。期间发送的消息会自动排队。",
    );

    const queuedMessage = controller.onMessage({
      messageId: "message-during-reset",
      contextKey: "chat_id:c1",
      text: "continue after Reset",
      images: [{ imageKey: "image-during-reset" }],
    });
    await vi.waitFor(() => expect(outbound.addReaction).toHaveBeenCalledWith(
      "message-during-reset",
      expect.any(String),
    ));
    expect(outbound.downloadImage).not.toHaveBeenCalled();
    expect(startTurn).not.toHaveBeenCalled();

    releaseReset();
    await Promise.all([resetAction, queuedMessage]);

    expect(startTurn).toHaveBeenCalledOnce();
    expect(outbound.downloadImage).toHaveBeenCalledWith(
      "message-during-reset",
      "image-during-reset",
    );
    expect(startedRemoteSessionId).toBe(`${sourceRemoteSessionId}_fork`);
    expect(store.getTurnRuntimeOrigin("turn_after_reset")?.remoteSessionId)
      .toBe(`${sourceRemoteSessionId}_fork`);
  });

  describe("Turn detail commands", () => {
    function historyFixture() {
      const result = fixture();
      const { store, remoteSessions } = result;
      store.getOrCreateUserContext("chat_id:c1", "codex");
      store.createSession({ localSessionId: "details", contextKey: "chat_id:c1", agentName: "codex", cwd: process.cwd(), status: "ready" });
      store.updateRuntimeSession("details", { runtimeKind: "codex", remoteSessionId: "remote_details", lastTurnId: "detail_40", lastTurnStatus: "completed" });
      store.setCurrentSession("chat_id:c1", "details");
      remoteSessions.push({
        id: "remote_details", cwd: process.cwd(), source: "appServer", status: "idle",
        completedTurns: Array.from({ length: 40 }, (_, index) => ({
          id: `detail_${index + 1}`, prompt: `Prompt ${index + 1}`, startedAt: index * 10, completedAt: index * 10 + 1,
        })),
      });
      const save = (turnId: string, status: TurnViewState["status"] = "completed", sessionId = "details") => {
        const snapshot: TurnViewState = {
          sessionId, turnId, status, prompt: `Saved ${turnId}`, startedAt: 1_000,
          assistantText: "Saved answer", plan: [], activities: [], completedTools: [], failedTools: [], fileSummary: [],
        };
        store.saveTurnSnapshot(turnId, sessionId, snapshot, "chat_id:c1");
      };
      return { ...result, save };
    }

    test.each(["completed", "failed", "cancelled", "tool_running"] as const)(
      "reads a saved %s Turn by ID without remote reads or task mutations", async (status) => {
        const { controller, runtime, store, presenter, save } = historyFixture();
        save("saved_turn", status);
        const before = store.getSession("details");
        await controller.onMessage(message("/turn saved_turn"));
        expect(presenter.showDetails).toHaveBeenCalledExactlyOnceWith("chat_id:c1", "saved_turn");
        expect(runtime.listRemoteTurnSummaries).not.toHaveBeenCalled();
        expect(runtime.readRemoteSession).not.toHaveBeenCalled();
        expect(runtime.resumeSession).not.toHaveBeenCalled();
        expect(runtime.startTurn).not.toHaveBeenCalled();
        expect(runtime.cancelTurn).not.toHaveBeenCalled();
        expect(runtime.forkSession).not.toHaveBeenCalled();
        expect(store.getSession("details")).toEqual(before);
        expect(store.getUserContext("chat_id:c1")?.currentSessionId).toBe("details");
      },
    );

    test.each([true, false])("hydrates imported history from its original runtime and caches it (legacy: %s)", async (legacy) => {
      const { controller, runtime, store, presenter } = historyFixture();
      const summary = {
        sessionId: "details", turnId: "inherited", status: "completed", startedAt: 1,
        assistantText: "", activities: [], plan: [], completedTools: [], failedTools: [], fileSummary: [],
        ...(legacy ? {} : { historyDetail: "summary" }),
      };
      store.saveTurnSnapshot("inherited", "details", summary, "chat_id:c1");
      store.saveTurnRuntimeOrigin("inherited", "details", "codex", "original-thread");
      const read = runtime.readRemoteTurn = vi.fn(async () => ({ turnId: "inherited", status: "completed" as const,
        startedAt: 10, completedAt: 20, finalResponse: "Historical answer", items: [] }));
      const before = store.getSession("details");
      await controller.onMessage(message("/turn inherited"));
      expect(presenter.showDetails).toHaveBeenCalledWith("chat_id:c1", "inherited");
      expect(store.getTurnSnapshot("inherited")).toMatchObject({ historyDetail: "full", finalResponse: "Historical answer" });
      await controller.loadTurnDetails("inherited");
      expect(read).toHaveBeenCalledExactlyOnceWith("original-thread", "inherited");
      expect(store.getSession("details")).toEqual(before);
      expect(runtime.startTurn).not.toHaveBeenCalled();
      expect(runtime.resumeSession).not.toHaveBeenCalled();
      expect(runtime.forkSession).not.toHaveBeenCalled();
    });

    test("coalesces concurrent detail reads, retries failures, and never overwrites newer snapshots", async () => {
      const { controller, runtime, store } = historyFixture();
      const summary = { sessionId: "details", turnId: "inherited", status: "completed", startedAt: 1,
        historyDetail: "summary", assistantText: "", activities: [], plan: [], completedTools: [], failedTools: [], fileSummary: [] };
      store.saveTurnSnapshot("inherited", "details", summary);
      store.saveTurnRuntimeOrigin("inherited", "details", "codex", "original-thread");
      const details = { turnId: "inherited", status: "completed" as const, finalResponse: "Answer", items: [] };
      let resolve!: (value: typeof details) => void;
      const read = runtime.readRemoteTurn = vi.fn(() => new Promise<typeof details>((done) => { resolve = done; }));
      const first = controller.loadTurnDetails("inherited");
      const second = controller.loadTurnDetails("inherited");
      expect(read).toHaveBeenCalledOnce();
      resolve(details);
      expect(await first).toEqual(await second);
      store.saveTurnSnapshot("inherited", "details", summary);
      read.mockRejectedValueOnce(new Error("RPC timed out"));
      expect(await controller.loadTurnDetails("inherited")).toMatchObject({ status: "completed", historyDetailError: "RPC timed out" });
      const retry = controller.loadTurnDetails("inherited");
      const live = { ...summary, historyDetail: "full", status: "running", assistantText: "New live text" };
      store.saveTurnSnapshot("inherited", "details", live);
      resolve(details);
      expect(await retry).toEqual(live);
      expect(store.getTurnSnapshot("inherited")).toEqual(live);
    });

    test("clears detail errors after recovery and preserves real empty snapshots", async () => {
      const { controller, runtime, store } = historyFixture();
      const summary = { sessionId: "details", turnId: "inherited", status: "completed", startedAt: 1,
        historyDetail: "summary", assistantText: "", activities: [], plan: [], completedTools: [], failedTools: [], fileSummary: [] };
      store.saveTurnSnapshot("inherited", "details", summary);
      expect(await controller.loadTurnDetails("inherited")).toMatchObject({ historyDetailError: expect.stringContaining("原始 Agent") });
      store.saveTurnRuntimeOrigin("inherited", "details", "codex", "original-thread");
      expect(await controller.loadTurnDetails("inherited")).toMatchObject({ historyDetailError: expect.stringContaining("不支持") });
      const read = runtime.readRemoteTurn = vi.fn(async () => ({ turnId: "inherited", status: "completed" as const, finalResponse: "Recovered", items: [] }));
      expect(await controller.loadTurnDetails("inherited")).toMatchObject({ finalResponse: "Recovered", historyDetailError: undefined });
      const saved = { ...summary, historyDetail: undefined, fullToolOutputs: {}, toolStatuses: {} };
      store.saveTurnSnapshot("inherited", "details", saved);
      expect(await controller.loadTurnDetails("inherited")).toEqual(JSON.parse(JSON.stringify(saved)));
      expect(read).toHaveBeenCalledOnce();
    });

    test.each([true, false])("shows the running Turn first, with saved snapshot = %s", async (saved) => {
      const { controller, runtime, store, presenter, outbound, save } = historyFixture();
      store.updateRuntimeSession("details", { lastTurnId: "live_turn", lastTurnStatus: "running" });
      if (saved) save("live_turn", "tool_running");
      await controller.onMessage(message("/turn 1"));
      expect(runtime.listRemoteTurnSummaries).not.toHaveBeenCalled();
      if (saved) expect(presenter.showDetails).toHaveBeenCalledWith("chat_id:c1", "live_turn");
      else {
        const card = JSON.stringify(vi.mocked(outbound.sendInteractiveCard).mock.calls.at(-1)?.[1]);
        expect(card).toContain("live_turn");
        expect(card).toContain("任务执行详情");
        expect(store.getTurnSnapshot("live_turn")).toBeUndefined();
      }
      await controller.onMessage(message("/turn 2"));
      expect(presenter.showDetails).toHaveBeenLastCalledWith("chat_id:c1", "detail_40");
      expect(runtime.listRemoteTurnSummaries).toHaveBeenCalledExactlyOnceWith("remote_details", { cursor: undefined, limit: 1 });
      expect(runtime.cancelTurn).not.toHaveBeenCalled();
      expect(runtime.forkSession).not.toHaveBeenCalled();
    });

    test("matches list numbering across pages and loads only up to the requested index", async () => {
      const { controller, runtime, presenter, store } = historyFixture();
      await controller.onMessage(message("/turn"));
      await controller.onMessage(message("/turn 12"));
      expect(presenter.showDetails).toHaveBeenLastCalledWith("chat_id:c1", "detail_29");
      expect(vi.mocked(runtime.listRemoteTurnSummaries!).mock.calls).toEqual([
        ["remote_details", { cursor: undefined, limit: 10 }],
        ["remote_details", { cursor: "10", limit: 2 }],
      ]);
      expect(store.getTurnSnapshot("detail_28")).toBeUndefined();
      expect(runtime.readRemoteSession).not.toHaveBeenCalled();
    });

    test("stops summary pagination as soon as a previously uncached Turn ID is found", async () => {
      const { controller, runtime, presenter, store } = historyFixture();
      await controller.onMessage(message("/turn detail_29"));
      expect(presenter.showDetails).toHaveBeenLastCalledWith("chat_id:c1", "detail_29");
      expect(vi.mocked(runtime.listRemoteTurnSummaries!).mock.calls).toEqual([
        ["remote_details", { cursor: undefined, limit: 10 }],
        ["remote_details", { cursor: "10", limit: 10 }],
      ]);
      expect(store.getTurnSnapshot("detail_20")).toBeUndefined();
      expect(runtime.readRemoteSession).not.toHaveBeenCalled();
    });

    test.each([false, true])("looks up inherited Turns within the Fork anchor, cached source snapshot = %s", async (cached) => {
      const { controller, store, runtime, presenter, outbound, save } = historyFixture();
      store.createSession({ localSessionId: "source", contextKey: "chat_id:source", agentName: "codex", cwd: process.cwd(), status: "ready" });
      if (cached) save("detail_24", "completed", "source");
      store.updateRuntimeSession("details", { remoteSessionId: "remote_branch", lastTurnId: "detail_35", lastTurnStatus: "completed" });
      store.audit("chat_id:c1", "session_forked", {
        forkedLocalSessionId: "details", sourceLocalSessionId: "source",
        sourceRemoteSessionId: "remote_details", sourceTurnId: "detail_35",
      });
      await controller.onMessage(message("/turn detail_24"));
      expect(presenter.showDetails).toHaveBeenCalledWith("chat_id:c1", "detail_24");
      expect(runtime.listRemoteTurnSummaries).toHaveBeenCalledTimes(2);
      expect(store.getTurnSnapshot("detail_36")).toBeUndefined();
      expect(store.getTurnSnapshot("detail_20")).toBeUndefined();
      await controller.onMessage(message("/turn detail_40"));
      expect(outbound.sendText).toHaveBeenLastCalledWith("chat_id:c1", expect.stringContaining("未找到当前任务"));
      expect(presenter.showDetails).toHaveBeenCalledOnce();
      expect(runtime.readRemoteSession).not.toHaveBeenCalled();
      expect(runtime.forkSession).not.toHaveBeenCalled();
    });

    test.each(["41", "missing_turn"])("reports a missing reference: %s", async (reference) => {
      const { controller, presenter, outbound } = historyFixture();
      await controller.onMessage(message(`/turn ${reference}`));
      expect(presenter.showDetails).not.toHaveBeenCalled();
      expect(outbound.sendText).toHaveBeenLastCalledWith("chat_id:c1", expect.stringContaining("未找到"));
    });

    test("keeps failed history reads retryable without a full-history fallback", async () => {
      const { controller, runtime, presenter, outbound } = historyFixture();
      vi.mocked(runtime.listRemoteTurnSummaries!).mockRejectedValueOnce(new Error("temporarily unavailable"));
      await controller.onMessage(message("/turn detail_40"));
      expect(presenter.showDetails).not.toHaveBeenCalled();
      expect(outbound.sendText).toHaveBeenLastCalledWith("chat_id:c1", expect.stringContaining("请稍后重试"));
      expect(runtime.listRemoteTurnSummaries).toHaveBeenCalledOnce();
      await controller.onMessage({ ...message("/turn detail_40"), messageId: "retry-detail" });
      expect(presenter.showDetails).toHaveBeenCalledWith("chat_id:c1", "detail_40");
      expect(runtime.readRemoteSession).not.toHaveBeenCalled();
    });

    test("rejects other tasks' Turns and an unbound topic instead of showing the parent task", async () => {
      const { controller, store, presenter, outbound, runtime, save } = historyFixture();
      store.createSession({ localSessionId: "other", contextKey: "chat_id:other", agentName: "codex", cwd: process.cwd(), status: "ready" });
      save("other_turn", "completed", "other");
      await controller.onMessage(message("/turn other_turn"));
      expect(outbound.sendText).toHaveBeenLastCalledWith("chat_id:c1", expect.stringContaining("不属于当前任务"));
      await controller.onMessage(threadMessage("c1", "group", "unbound", "root", "/turn 1"));
      expect(presenter.showDetails).not.toHaveBeenCalled();
      expect(runtime.listRemoteTurnSummaries).not.toHaveBeenCalled();
      expect(runtime.startTurn).not.toHaveBeenCalled();
    });
  });

  test("shows ten completed turns per Turns card page and keeps later turns after Reset", async () => {
    const { controller, runtime, sessions, remoteSessions, outbound, store } = fixture();
    await controller.onMessage(message("build reset card history"));
    const task = store.listSessions("chat_id:c1")[0]!;
    sessions.get(task.localSessionId)!.activeTurnId = undefined;
    const remote = remoteSessions.find((candidate) => candidate.id === task.remoteSessionId)!;
    remote.status = "idle";
    remote.lastTurnId = "history_turn_12";
    remote.lastTurnStatus = "completed";
    store.updateSession(task.localSessionId, { status: "ready" });
    store.updateRuntimeSession(task.localSessionId, {
      lastTurnId: "history_turn_12",
      lastTurnStatus: "completed",
    });
    for (let index = 1; index <= 12; index += 1) {
      store.saveTurnSnapshot(`history_turn_${index}`, task.localSessionId, {
        sessionId: task.localSessionId,
        turnId: `history_turn_${index}`,
        prompt: `Prompt ${index}`,
        status: "completed",
        startedAt: index * 1_000,
        completedAt: index * 1_000,
        assistantText: "",
        plan: [],
        activities: [],
        completedTools: [],
        failedTools: [],
        fileSummary: [],
      }, "chat_id:c1");
    }

    await controller.onMessage(message("/turns"));
    const firstCard = vi.mocked(outbound.sendInteractiveCard).mock.calls.at(-1)?.[1];
    const firstSerialized = JSON.stringify(firstCard);
    expect(firstSerialized.match(/"action":"turn_reset"/g)).toHaveLength(9);
    expect(firstSerialized).toContain("✅ 当前");
    expect(firstSerialized).toContain("Prompt 12");
    expect(firstSerialized).toContain("Prompt 3");
    expect(firstSerialized).toContain("<font color='green'>●</font>");
    expect(firstSerialized).toContain("<font color='green'>1</font>");
    expect(firstSerialized).toContain("<font color='blue'>●</font>");
    expect(firstSerialized).toContain("<font color='blue'>2</font>");
    expect(firstSerialized).not.toContain("**1. Prompt 12**");
    expect(firstSerialized).not.toContain("Prompt 2");
    expect(firstSerialized).toContain('"action":"turn_reset_page"');
    expect(firstSerialized).toContain("<font color='blue'>Next</font>");
    expect(firstSerialized).not.toContain("<font color='blue'>Previous</font>");

    await controller.onCardAction({
      actionId: "reset-history-page-2",
      contextKey: "chat_id:c1",
      messageId: "om_reset_history",
      value: {
        action: "turn_reset_page",
        sessionId: task.localSessionId,
        contextKey: "chat_id:c1",
        page: "1",
      },
    });
    expect(outbound.updateInteractiveCard).toHaveBeenLastCalledWith(
      "om_reset_history",
      expect.any(Object),
    );
    const secondCard = vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)?.[1];
    const secondSerialized = JSON.stringify(secondCard);
    expect(secondSerialized.match(/"action":"turn_reset"/g)).toHaveLength(2);
    expect(secondSerialized).toContain("Prompt 2");
    expect(secondSerialized).toContain("Prompt 1");
    expect(secondSerialized).toContain("<font color='blue'>Previous</font>");
    expect(secondSerialized).not.toContain("<font color='blue'>Next</font>");

    vi.mocked(outbound.updateInteractiveCard).mockClear();
    const forkSession = vi.mocked(runtime.forkSession!);
    const originalForkSession = forkSession.getMockImplementation()!;
    let releaseResetCard!: () => void;
    const resetCardGate = new Promise<void>((resolve) => {
      releaseResetCard = resolve;
    });
    let resetCardStarted!: () => void;
    const resetCardStartedPromise = new Promise<void>((resolve) => {
      resetCardStarted = resolve;
    });
    vi.mocked(outbound.updateInteractiveCard).mockImplementationOnce(async () => {
      resetCardStarted();
      await resetCardGate;
    });
    let releaseReset!: () => void;
    const resetGate = new Promise<void>((resolve) => {
      releaseReset = resolve;
    });
    forkSession.mockImplementationOnce(async (input) => {
      await resetGate;
      return originalForkSession(input);
    });

    const resetAction = controller.onCardAction({
      actionId: "reset-history-to-turn-1",
      contextKey: "chat_id:c1",
      messageId: "om_reset_history",
      value: {
        action: "turn_reset",
        cardView: "reset_history",
        sessionId: task.localSessionId,
        turnId: "history_turn_1",
        contextKey: "chat_id:c1",
        page: "1",
      },
    });
    await resetCardStartedPromise;
    const resetStartNoticeCall = vi.mocked(outbound.sendText).mock.calls.findIndex((call) =>
      call[1] === "Reset 正在进行，请稍后。期间发送的消息会自动排队。");
    expect(resetStartNoticeCall).toBeGreaterThanOrEqual(0);
    expect(vi.mocked(outbound.sendText).mock.invocationCallOrder[resetStartNoticeCall])
      .toBeLessThan(vi.mocked(outbound.updateInteractiveCard).mock.invocationCallOrder[0]!);

    const interactiveCardCount = vi.mocked(outbound.sendInteractiveCard).mock.calls.length;
    const queuedHelp = controller.onMessage({
      messageId: "help-during-history-reset",
      contextKey: "chat_id:c1",
      text: "/help",
    });
    await vi.waitFor(() => expect(outbound.addReaction).toHaveBeenCalledWith(
      "help-during-history-reset",
      expect.any(String),
    ));
    expect(outbound.sendInteractiveCard).toHaveBeenCalledTimes(interactiveCardCount);

    await vi.waitFor(() => expect(outbound.updateInteractiveCard).toHaveBeenCalledTimes(1));
    const resettingCard = vi.mocked(outbound.updateInteractiveCard).mock.calls[0]?.[1];
    const resettingSerialized = JSON.stringify(resettingCard);
    expect(resettingSerialized).toContain("⏳ 正在 Reset");
    expect(resettingSerialized).toContain("正在 Reset 到所选轮次，请稍候…");
    expect(resettingSerialized).not.toContain('"action":"turn_reset"');
    expect(resettingSerialized).toContain('"action":"turn_reset_page"');

    releaseResetCard();
    await vi.waitFor(() => expect(forkSession).toHaveBeenCalledWith(expect.objectContaining({
      lastTurnId: "history_turn_1",
    })));
    expect(outbound.sendInteractiveCard).toHaveBeenCalledTimes(interactiveCardCount);
    releaseReset();
    await Promise.all([resetAction, queuedHelp]);
    expect(vi.mocked(outbound.sendInteractiveCard).mock.calls.slice(interactiveCardCount)).toMatchObject([
      ["chat_id:c1", { header: { title: { content: "Agent Bot 使用帮助 · 1/2" } } }],
      ["chat_id:c1", { header: { title: { content: "Agent Bot 使用帮助 · 2/2" } } }],
    ]);
    expect(runtime.forkSession).toHaveBeenLastCalledWith(expect.objectContaining({
      localSessionId: task.localSessionId,
      lastTurnId: "history_turn_1",
    }));
    expect(outbound.updateInteractiveCard).toHaveBeenCalledTimes(2);
    const resetCard = vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)?.[1];
    const resetSerialized = JSON.stringify(resetCard);
    expect(resetSerialized).toContain("✅ 当前");
    expect(resetSerialized).toContain("Prompt 2");
    expect(resetSerialized.match(/"action":"turn_reset"/g)).toHaveLength(1);
    expect(resetSerialized).not.toContain('"turnId":"history_turn_1","contextKey"');

    vi.mocked(outbound.updateInteractiveCard).mockClear();
    forkSession.mockRejectedValueOnce(new Error("reset failed"));
    await controller.onCardAction({
      actionId: "reset-history-failure",
      contextKey: "chat_id:c1",
      messageId: "om_reset_history",
      value: {
        action: "turn_reset",
        cardView: "reset_history",
        sessionId: task.localSessionId,
        turnId: "history_turn_2",
        contextKey: "chat_id:c1",
        page: "1",
      },
    });
    expect(outbound.updateInteractiveCard).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(vi.mocked(outbound.updateInteractiveCard).mock.calls[0]?.[1]))
      .toContain("⏳ 正在 Reset");
    const restoredCard = JSON.stringify(vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)?.[1]);
    expect(restoredCard).not.toContain("⏳ 正在 Reset");
    expect(restoredCard).not.toContain("正在 Reset 到所选轮次，请稍候…");
    expect(restoredCard).toContain('"action":"turn_reset"');
    expect(restoredCard).toContain('"turnId":"history_turn_2"');
  });

  test("hydrates missing completed Turns from App Server before rendering the Turns card", async () => {
    const { controller, runtime, remoteSessions, outbound, store } = fixture();
    store.getOrCreateUserContext("chat_id:c1", "codex");
    store.createSession({
      localSessionId: "partial_turn_history",
      contextKey: "chat_id:c1",
      agentName: "codex",
      cwd: "D:\\work\\partial-history",
      status: "ready",
    });
    store.updateRuntimeSession("partial_turn_history", {
      runtimeKind: "codex",
      remoteSessionId: "remote_partial_history",
      lastTurnId: "remote_turn_3",
      lastTurnStatus: "completed",
    });
    store.setCurrentSession("chat_id:c1", "partial_turn_history");
    store.saveTurnSnapshot("remote_turn_3", "partial_turn_history", {
      sessionId: "partial_turn_history",
      turnId: "remote_turn_3",
      prompt: "Locally preserved latest Prompt",
      status: "completed",
      startedAt: 3_000,
      completedAt: 3_100,
      assistantText: "Rich local response",
      plan: [],
      activities: [],
      completedTools: [],
      failedTools: [],
      fileSummary: [],
    }, "chat_id:c1");
    remoteSessions.push({
      id: "remote_partial_history",
      title: "Partially indexed task",
      cwd: "D:\\work\\partial-history",
      source: "appServer",
      status: "idle",
      lastTurnId: "remote_turn_3",
      lastTurnStatus: "completed",
      completedTurns: [
        { id: "remote_turn_1", prompt: "Missing first Prompt", startedAt: 1_000, completedAt: 1_100 },
        { id: "remote_turn_2", prompt: "Missing second Prompt", startedAt: 2_000, completedAt: 2_100 },
        { id: "remote_turn_3", prompt: "Remote replacement Prompt", startedAt: 3_000, completedAt: 3_100 },
      ],
    });

    await controller.onMessage(message("/turns"));

    expect(runtime.listRemoteTurnSummaries).toHaveBeenCalledWith("remote_partial_history", { cursor: undefined, limit: 10 });
    expect(runtime.readRemoteSession).not.toHaveBeenCalled();
    const card = vi.mocked(outbound.sendInteractiveCard).mock.calls.at(-1)?.[1];
    const serialized = JSON.stringify(card);
    expect(serialized).toContain("Missing first Prompt");
    expect(serialized).toContain("Missing second Prompt");
    expect(serialized).toContain("Locally preserved latest Prompt");
    expect(serialized).not.toContain("Remote replacement Prompt");
    expect(store.listTaskTurnGraph("partial_turn_history").map((turn) => turn.turnId)).toEqual([
      "remote_turn_3",
      "remote_turn_2",
      "remote_turn_1",
    ]);
  });

  test("reuses the status reconciliation result instead of reading the remote task twice", async () => {
    const { controller, runtime, outbound, store } = fixture();
    await controller.onMessage(message("/new Status reuse"));
    const id = store.getUserContext("chat_id:c1")!.currentSessionId!;
    store.updateSession(id, { status: "running" });
    vi.mocked(runtime.synchronizeSession).mockImplementation(async () => ({
      ...runtime.getSession(id)!, remoteSummary: {
        id: runtime.getSession(id)!.remoteSessionId, cwd: process.cwd(), source: "appServer", status: "idle",
        lastTurnId: "finished", lastTurnStatus: "completed", finalResponse: "Recovered final result",
      },
    }));
    vi.mocked(runtime.readRemoteSession!).mockClear();
    await controller.onMessage({ ...message("/status"), messageId: "status-reuse" });
    expect(runtime.synchronizeSession).toHaveBeenCalledOnce();
    expect(runtime.readRemoteSession).not.toHaveBeenCalled();
    expect(JSON.stringify(vi.mocked(outbound.sendInteractiveCard).mock.calls.at(-1)?.[1])).toContain("Recovered final result");
    controller.close();
  });

  test("shows an unsupported Codex version instead of silently displaying cached status", async () => {
    const { controller, runtime, outbound } = fixture();
    await controller.onMessage(message("/new Version check"));
    vi.mocked(runtime.readRemoteSession!).mockRejectedValue(new CodexVersionError("Codex >= 0.162.1; run codex update"));
    await controller.onMessage({ ...message("/status"), messageId: "old-codex-status" });
    expect(outbound.sendText).toHaveBeenCalledWith("chat_id:c1", expect.stringContaining("codex update"));
    controller.close();
  });

  test("paginates ordinary task history and reads only current-page prompts locally", async () => {
    const { controller, runtime, remoteSessions, outbound, store } = fixture();
    store.getOrCreateUserContext("chat_id:c1", "codex");
    store.createSession({ localSessionId: "large_plain", contextKey: "chat_id:c1", agentName: "codex", cwd: process.cwd(), status: "ready" });
    store.updateRuntimeSession("large_plain", { runtimeKind: "codex", remoteSessionId: "plain_remote", lastTurnId: "plain_40", lastTurnStatus: "completed" });
    store.setCurrentSession("chat_id:c1", "large_plain");
    remoteSessions.push({
      id: "plain_remote", cwd: process.cwd(), source: "appServer", status: "idle",
      completedTurns: Array.from({ length: 40 }, (_, i) => ({
        id: `plain_${i + 1}`, prompt: `Plain prompt ${i + 1}`, startedAt: i * 10, completedAt: i * 10 + 1,
      })),
    });
    const summaries = vi.spyOn(store, "getTurnPromptSummary");
    const fullGraph = vi.spyOn(store, "listTaskTurnGraph");
    await controller.onMessage(message("/turns"));
    expect(runtime.readRemoteSession).not.toHaveBeenCalled();
    expect(runtime.listRemoteTurnSummaries).toHaveBeenCalledExactlyOnceWith("plain_remote", { cursor: undefined, limit: 10 });
    expect(summaries).toHaveBeenCalledTimes(10);
    expect(fullGraph).not.toHaveBeenCalled();
    expect(store.getTurnSnapshot("plain_30")).toBeUndefined();
    summaries.mockClear();
    await controller.onCardAction({
      actionId: "plain-page-2", contextKey: "chat_id:c1", messageId: "plain-card",
      value: { action: "turn_reset_page", sessionId: "large_plain", contextKey: "chat_id:c1", page: "1" },
    });
    expect(runtime.listRemoteTurnSummaries).toHaveBeenLastCalledWith("plain_remote", { cursor: "10", limit: 10 });
    expect(summaries).toHaveBeenCalledTimes(10);
    expect(summaries.mock.calls.map(([id]) => id)).toEqual(Array.from({ length: 10 }, (_, i) => `plain_${30 - i}`));
    expect(JSON.stringify(vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)?.[1])).toContain("Plain prompt 30");
    await controller.onMessage({ ...message("/turns"), messageId: "plain-again" });
    expect(runtime.listRemoteTurnSummaries).toHaveBeenCalledTimes(2);
    expect(store.getTurnSnapshot("plain_20")).toBeUndefined();
    controller.close();
  });


  test("shows the currently running turn at the top of the Turns card without Reset", async () => {
    const { controller, outbound, store } = fixture();
    await controller.onMessage(message("complete the parent turn"));
    const task = store.listSessions("chat_id:c1")[0]!;
    const parentTurnId = task.lastTurnId!;
    store.saveTurnSnapshot(parentTurnId, task.localSessionId, {
      sessionId: task.localSessionId,
      turnId: parentTurnId,
      prompt: "complete the parent turn",
      status: "completed",
      startedAt: Date.now() - 1_000,
      completedAt: Date.now() - 500,
      assistantText: "done",
      plan: [],
      activities: [],
      completedTools: [],
      failedTools: [],
      fileSummary: [],
    }, "chat_id:c1");
    const runningTurnId = "turn_running";
    store.saveTurnParent(runningTurnId, task.localSessionId, parentTurnId);
    store.saveTurnSnapshot(runningTurnId, task.localSessionId, {
      sessionId: task.localSessionId,
      turnId: runningTurnId,
      prompt: "keep working on the active turn",
      status: "tool_running",
      startedAt: Date.now(),
      assistantText: "",
      plan: [],
      activities: [],
      completedTools: [],
      failedTools: [],
      fileSummary: [],
    }, "chat_id:c1");
    store.updateSession(task.localSessionId, { status: "running" });
    store.updateRuntimeSession(task.localSessionId, {
      lastTurnId: runningTurnId,
      lastTurnStatus: "running",
    });

    await controller.onMessage(message("/turns"));
    const card = vi.mocked(outbound.sendInteractiveCard).mock.calls.at(-1)?.[1];
    const serialized = JSON.stringify(card);

    expect(serialized).toContain("keep working on the active turn");
    expect(serialized).toContain("⏳ 运行中");
    expect(serialized).toContain("1 个已完成，1 个运行中");
    expect(serialized.match(/"action":"turn_reset"/g)).toHaveLength(1);
    expect(serialized.indexOf(runningTurnId)).toBeLessThan(serialized.indexOf(parentTurnId));
  });

  test("creates, displays, edits, pauses, resumes, and clears a Codex goal", async () => {
    const { controller, runtime, outbound, store, listeners, presenter } = fixture();

    await controller.onMessage(message("/goal 完成迁移并通过全部测试"));

    const currentId = store.getOrCreateUserContext("chat_id:c1", "codex").currentSessionId!;
    expect(runtime.setGoal).toHaveBeenCalledWith(currentId, {
      objective: "完成迁移并通过全部测试",
      status: "active",
    });
    expect(runtime.startTurn).not.toHaveBeenCalled();
    let card = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    expect(JSON.stringify(card)).toContain("Goal 已启动");
    expect(JSON.stringify(card)).toContain("完成迁移并通过全部测试");
    expect(store.getGoalCardDelivery(currentId, "chat_id:c1")).toMatchObject({ messageId: "card" });

    await controller.onMessage(message("/goal"));
    card = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    expect(JSON.stringify(card)).toContain("当前 Goal");
    expect(JSON.stringify(card)).toContain("执行中");

    await controller.onMessage(message("/goal pause"));
    expect(runtime.setGoal).toHaveBeenLastCalledWith(currentId, { status: "paused" });
    await controller.onMessage(message("/goal resume"));
    expect(runtime.setGoal).toHaveBeenLastCalledWith(currentId, { status: "active" });
    await controller.onMessage(message("/goal edit 完成迁移、文档和回归测试"));
    expect(runtime.setGoal).toHaveBeenLastCalledWith(currentId, expect.objectContaining({
      objective: "完成迁移、文档和回归测试",
      status: "active",
    }));

    await controller.onMessage(message("/status"));
    card = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    expect(JSON.stringify(card)).toContain("完成迁移、文档和回归测试");

    for (const listener of listeners) {
      listener({ type: "turn_started", sessionId: currentId, turnId: "goal_turn_1", startedAt: 42 });
    }
    await vi.waitFor(() => expect(presenter.onEvent).toHaveBeenCalledWith({
      type: "turn_started",
      sessionId: currentId,
      turnId: "goal_turn_1",
      startedAt: 42,
    }));
    expect(store.getSession(currentId)).toMatchObject({ status: "running", lastTurnId: "goal_turn_1" });

    await controller.onMessage(message("/goal clear"));
    expect(runtime.clearGoal).toHaveBeenCalledWith(currentId);
    card = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    expect(JSON.stringify(card)).toContain("Goal 已清除");
    expect(outbound.sendInteractiveCard).toHaveBeenCalledTimes(2);
  });

  test("refreshes the persisted Goal card when the App Server completes the Goal", async () => {
    const { controller, runtime, outbound, store, goals, listeners } = fixture();
    await controller.onMessage(message("/goal 完成自动化迁移"));
    const currentId = store.getOrCreateUserContext("chat_id:c1", "codex").currentSessionId!;
    const current = goals.get(currentId)!;
    goals.set(currentId, {
      ...current,
      status: "complete",
      tokensUsed: 12_345,
      timeUsedSeconds: 78,
      updatedAt: 1_776_272_520,
    });
    (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mockClear();

    for (const listener of listeners) {
      listener({
        type: "turn_completed",
        sessionId: currentId,
        turnId: "goal_turn_final",
        finalResponse: "Goal complete",
      });
    }

    await vi.waitFor(() => expect(outbound.updateInteractiveCard).toHaveBeenCalledWith(
      "card",
      expect.objectContaining({
        header: expect.objectContaining({
          title: expect.objectContaining({ content: "Agent Goal · 已完成" }),
        }),
      }),
    ));
    const card = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    expect(JSON.stringify(card)).toContain("**状态**：已完成");
    expect(JSON.stringify(card)).toContain("12.3K tokens / 01:18");
    expect(runtime.getGoal).toHaveBeenCalledWith(currentId);
  });

  test("pauses an active goal before stopping its Codex turn", async () => {
    const { controller, runtime, store, remoteSessions } = fixture();
    await controller.onMessage(message("/goal 持续优化测试覆盖率"));
    const currentId = store.getOrCreateUserContext("chat_id:c1", "codex").currentSessionId!;
    const session = runtime.getSession(currentId)!;
    session.activeTurnId = "goal_turn_active";
    Object.assign(remoteSessions.find((remote) => remote.id === "thr_1")!, {
      status: "active",
      lastTurnId: "goal_turn_active",
      lastTurnStatus: "inProgress",
    });

    await controller.onMessage(message("/stop"));

    expect(runtime.setGoal).toHaveBeenLastCalledWith(currentId, { status: "paused" });
    expect(runtime.interruptRemoteTurn).toHaveBeenCalledWith("thr_1", "goal_turn_active", { sessionId: currentId, userStop: true });
  });

  test("rejects oversized goals before creating a task", async () => {
    const { controller, runtime, store, outbound } = fixture();
    await controller.onMessage(message(`/goal ${"长".repeat(4_001)}`));

    expect(runtime.createSession).not.toHaveBeenCalled();
    expect(store.listSessions("chat_id:c1")).toHaveLength(0);
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:c1",
      expect.stringContaining("最多 4000 个字符"),
    );
  });

  test("executes bang commands in the current task directory and returns their output", async () => {
    const { controller, outbound, shellCommandExecutor } = fixture();
    const cwd = path.resolve("test-workspaces", "work space", "shell-project");
    await controller.onMessage(message(`/new --dir "${cwd}"`));

    await controller.onMessage(message("! ls"));

    expect(shellCommandExecutor).toHaveBeenCalledWith(
      "ls",
      cwd,
      expect.objectContaining({ onOutput: expect.any(Function) }),
    );
    expect(outbound.sendInteractiveCard).toHaveBeenCalledWith(
      "chat_id:c1",
      expect.objectContaining({
        header: expect.objectContaining({
          title: expect.objectContaining({ content: "正在执行命令" }),
        }),
      }),
    );
    await vi.waitFor(() => {
      const latest = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
      expect(latest).toMatchObject({ header: { title: { content: "命令执行完成" } } });
    }, { timeout: 3_500 });
    const card = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    expect(card).toMatchObject({ header: { title: { content: "命令执行完成" } } });
    const serialized = JSON.stringify(card);
    expect(serialized).toContain("$  ls\\nREADME.md\\nsrc\\ntests");
    expect(serialized).toContain(cwd.replaceAll("\\", "\\\\"));
    expect(serialized).toContain("退出码 0");
  });

  test("updates a bang-command card while the command is still running", async () => {
    const { controller, outbound, shellCommandExecutor } = fixture();
    let finishCommand!: () => void;
    const commandPending = new Promise<void>((resolve) => { finishCommand = resolve; });
    (shellCommandExecutor as ReturnType<typeof vi.fn>).mockImplementationOnce(async (
      _command: string,
      _cwd: string,
      options?: { onOutput?: (snapshot: { stdout: string; stderr: string; outputTruncated: boolean }) => void },
    ) => {
      options?.onOutput?.({ stdout: "first chunk\n", stderr: "", outputTruncated: false });
      await commandPending;
      return {
        stdout: "first chunk\nlast chunk\n",
        stderr: "",
        exitCode: 0,
        timedOut: false,
        outputTruncated: false,
      };
    });

    const processing = controller.onMessage(message("! stream-output"));
    await vi.waitFor(() => {
      const updates = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls;
      expect(updates.some((call) => JSON.stringify(call[1]).includes("first chunk"))).toBe(true);
    }, { timeout: 3_500 });

    const runningCard = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls
      .map((call) => call[1])
      .find((card) => JSON.stringify(card).includes("first chunk"));
    expect(runningCard).toMatchObject({ header: { title: { content: "正在执行命令" } } });

    finishCommand();
    await processing;
    await vi.waitFor(() => {
      const latest = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
      expect(latest).toMatchObject({ header: { title: { content: "命令执行完成" } } });
    }, { timeout: 3_500 });
    const finalCard = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    expect(finalCard).toMatchObject({ header: { title: { content: "命令执行完成" } } });
    expect(JSON.stringify(finalCard)).toContain("last chunk");
  });

  test("keeps the original bang-command reaction pending until the command reaches a terminal state", async () => {
    const { controller, outbound, shellCommandExecutor } = fixture();
    vi.mocked(outbound.addReaction!).mockResolvedValueOnce("reaction_on_it").mockResolvedValueOnce("reaction_done");
    let finishCommand!: () => void;
    (shellCommandExecutor as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => { finishCommand = resolve; });
      return {
        stdout: "finished\n",
        stderr: "",
        exitCode: 0,
        timedOut: false,
        outputTruncated: false,
      };
    });

    await controller.onMessage(message("! long-reaction"));

    expect(outbound.addReaction).toHaveBeenCalledWith("m-! long-reaction", "OnIt");
    expect(outbound.addReaction).not.toHaveBeenCalledWith("m-! long-reaction", "DONE");

    finishCommand();
    await vi.waitFor(() => {
      expect(outbound.addReaction).toHaveBeenCalledWith("m-! long-reaction", "DONE");
    }, { timeout: 3_500 });
  });

  test("uses the configured default directory for bang commands without a current task", async () => {
    const { controller, shellCommandExecutor } = fixture();

    await controller.onMessage(message("！ Get-ChildItem"));

    expect(shellCommandExecutor).toHaveBeenCalledWith(
      "Get-ChildItem",
      process.cwd(),
      expect.objectContaining({ onOutput: expect.any(Function) }),
    );
  });

  test("uses the source task directory for bang commands in an unbound anchored topic", async () => {
    const { controller, runtime, store, listeners, shellCommandExecutor } = fixture();
    const cwd = path.resolve("test-workspaces", "topic-shell-project");
    await controller.onMessage(message(`/new --dir "${cwd}"`));
    await controller.onMessage({
      messageId: "om_topic_shell_source",
      contextKey: "chat_id:c1",
      chatId: "c1",
      chatType: "p2p",
      text: "prepare the source task",
    });
    const sourceSessionId = store.getUserContext("chat_id:c1")?.currentSessionId;
    for (const listener of listeners) {
      listener({
        type: "turn_completed",
        sessionId: sourceSessionId!,
        turnId: "turn_1",
        finalResponse: "source complete",
      });
    }

    const topicContextKey = "chat_id:c1:thread_id:omt_topic_shell";
    await controller.onMessage(threadMessage(
      "c1",
      "p2p",
      "omt_topic_shell",
      "om_topic_shell_source",
      "! git status",
    ));

    expect(runtime.forkSession).not.toHaveBeenCalled();
    expect(store.getUserContext(topicContextKey)?.currentSessionId).toBeUndefined();
    expect(shellCommandExecutor).toHaveBeenCalledWith(
      "git status",
      cwd,
      expect.objectContaining({ onOutput: expect.any(Function) }),
    );
  });

  test("uses the source command directory for bang commands replying to a command card", async () => {
    const { controller, shellCommandExecutor } = fixture();
    const cwd = path.resolve("test-workspaces", "topic-shell-command-project");
    await controller.onMessage(message(`/new --dir "${cwd}"`));
    await controller.onMessage(message("! git stash"));

    await controller.onMessage(threadMessage(
      "c1",
      "p2p",
      "omt_topic_shell_command",
      "card",
      "! git status",
    ));

    expect(shellCommandExecutor).toHaveBeenLastCalledWith(
      "git status",
      cwd,
      expect.objectContaining({ onOutput: expect.any(Function) }),
    );
  });

  test("browses the current task directory and navigates into a child directory in place", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-dir-browser-"));
    tempDirs.push(root);
    const child = path.join(root, "child");
    fs.mkdirSync(child);
    fs.writeFileSync(path.join(root, "root.txt"), "root");
    fs.writeFileSync(path.join(root, "logo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00]));
    fs.writeFileSync(path.join(root, "agentbot.exe"), Buffer.from([0x4d, 0x5a, 0x00, 0x01]));
    fs.writeFileSync(path.join(child, "nested.txt"), "nested");
    const { controller, outbound } = fixture();
    await controller.onMessage(message(`/new --dir "${root}"`));

    await controller.onMessage(message("/dir"));

    const card = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    const serialized = JSON.stringify(card);
    expect(card).toMatchObject({ header: { title: { content: "文件浏览" } } });
    expect(serialized).toContain("child");
    expect(serialized).toContain("root.txt");
    expect(serialized).toContain("🖼️ logo.png");
    expect(serialized).toContain("📦 agentbot.exe");
    expect(serialized).toContain('"action":"directory_send_file"');
    expect(serialized).toContain("NewFolder");
    expect(serialized).toContain("NewTask");
    expect(serialized).toContain("NewGroupTask");
    expect(serialized.match(/"action":"directory_new_folder_prompt"/g)).toHaveLength(1);
    expect(serialized.match(/"action":"directory_new"/g)).toHaveLength(1);
    expect(serialized.match(/"action":"directory_new_group"/g)).toHaveLength(1);

    await controller.onCardAction({
      actionId: "directory-open-child",
      contextKey: "chat_id:c1",
      messageId: "om_directory",
      value: {
        action: "directory_open",
        directory: child,
        contextKey: "chat_id:c1",
      },
    });

    const updated = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    const updatedSerialized = JSON.stringify(updated);
    expect(outbound.updateInteractiveCard).toHaveBeenLastCalledWith("om_directory", expect.any(Object));
    expect(updatedSerialized).toContain("nested.txt");
    expect(updatedSerialized).not.toContain("root.txt");
    expect(updatedSerialized).toContain("📁 ..");
    expect(updatedSerialized).not.toContain("Parent");
  });

  test("creates a named child directory and enters it without changing the task directory", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-dir-new-folder-"));
    tempDirs.push(root);
    fs.writeFileSync(path.join(root, "parent-only.txt"), "parent");
    const { controller, outbound, store } = fixture();
    await controller.onMessage(message(`/new --dir "${root}"`));
    const sessionId = store.getUserContext("chat_id:c1")?.currentSessionId;
    store.claimInboundEvent("directory_new_folder_create", "card_action");

    await controller.onCardAction({
      actionId: "directory-new-folder-prompt",
      contextKey: "chat_id:c1",
      messageId: "om_directory",
      value: {
        action: "directory_new_folder_prompt",
        directory: root,
        contextKey: "chat_id:c1",
        page: "0",
      },
    });

    const promptCard = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    expect(promptCard).toMatchObject({ header: { title: { content: "新建目录" } } });
    expect(JSON.stringify(promptCard)).toContain('"name":"folderName"');

    await controller.onCardAction({
      actionId: "directory-new-folder-submit",
      contextKey: "chat_id:c1",
      messageId: "om_directory",
      value: {
        action: "directory_new_folder_submit",
        directory: root,
        contextKey: "chat_id:c1",
        page: "0",
        formValue: { folderName: "new-child" },
      },
    });

    const newDirectory = path.join(root, "new-child");
    expect(fs.statSync(newDirectory).isDirectory()).toBe(true);
    const browserCard = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    expect(browserCard).toMatchObject({ header: { title: { content: "文件浏览" } } });
    expect(outbound.updateInteractiveCard).toHaveBeenLastCalledWith("om_directory", browserCard);
    expect(JSON.stringify(browserCard)).toContain("第 1/1 页");
    expect(JSON.stringify(browserCard)).not.toContain("parent-only.txt");
    expect(sessionOverflowActions(browserCard)).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: "directory_open", directory: root }),
      expect.objectContaining({ action: "directory_new_folder_prompt", directory: newDirectory, page: "0" }),
      expect.objectContaining({ action: "directory_new", directory: newDirectory }),
      expect.objectContaining({ action: "directory_new_group", directory: newDirectory }),
    ]));
    expect(store.getUserContext("chat_id:c1")?.currentSessionId).toBe(sessionId);
    expect(store.getSession(sessionId!)?.cwd).toBe(root);
    expect(outbound.sendText).toHaveBeenLastCalledWith(
      "chat_id:c1",
      `已创建目录：${newDirectory}`,
    );
  });

  test("creates successive folders in a topic and ignores a redelivered submission", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-dir-topic-folder-"));
    tempDirs.push(root);
    const { controller, outbound, store, runtime } = fixture();
    const contextKey = "chat_id:c1:thread_id:omt_directory";
    let directory = root;
    for (const [index, folderName] of ["first", "second"].entries()) {
      const action: CardAction = {
        actionId: `directory-topic-submit-${index}`,
        contextKey: "chat_id:c1",
        messageId: "om_directory_topic",
        value: {
          action: "directory_new_folder_submit",
          contextKey,
          directory,
          page: "2",
          formValue: { folderName },
        },
      };
      await controller.onCardAction(action);
      const textCalls = (outbound.replyText as ReturnType<typeof vi.fn>).mock.calls.length;
      await controller.onCardAction(action);
      expect(outbound.replyText).toHaveBeenCalledTimes(textCalls);
      directory = path.join(directory, folderName);
      expect(fs.statSync(directory).isDirectory()).toBe(true);
      const card = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
      expect(sessionOverflowActions(card)).toContainEqual(expect.objectContaining({
        action: "directory_new_folder_prompt", directory, page: "0", contextKey,
      }));
    }
    expect(outbound.replyText).toHaveBeenLastCalledWith(
      contextKey,
      { messageId: "om_directory_topic", replyInThread: true },
      `已创建目录：${directory}`,
    );
    expect(runtime.createSession).not.toHaveBeenCalled();
    expect(store.getUserContext(contextKey)?.currentSessionId).toBeUndefined();
  });

  test("keeps the new-folder form when the name already exists or the card has no message ID", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-dir-existing-folder-"));
    tempDirs.push(root);
    fs.mkdirSync(path.join(root, "existing"));
    const { controller, outbound } = fixture();
    const value = {
      action: "directory_new_folder_submit",
      directory: root,
      contextKey: "chat_id:c1",
      page: "0",
      formValue: { folderName: "existing" },
    };
    await controller.onCardAction({
      actionId: "directory-existing-submit",
      contextKey: "chat_id:c1",
      messageId: "om_directory",
      value,
    });
    expect(outbound.sendText).toHaveBeenLastCalledWith("chat_id:c1", expect.stringContaining("目录已存在"));
    await controller.onCardAction({
      actionId: "directory-missing-card-submit",
      contextKey: "chat_id:c1",
      value: { ...value, formValue: { folderName: "not-created" } },
    });
    expect(fs.existsSync(path.join(root, "not-created"))).toBe(false);
    expect(outbound.updateInteractiveCard).not.toHaveBeenCalled();
  });

  test("rejects path traversal in a new-folder card submission", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-dir-invalid-folder-"));
    tempDirs.push(root);
    const escapedName = `escape-${path.basename(root)}`;
    const { controller, outbound } = fixture();

    await controller.onCardAction({
      actionId: "directory-new-folder-invalid",
      contextKey: "chat_id:c1",
      messageId: "om_directory",
      value: {
        action: "directory_new_folder_submit",
        directory: root,
        contextKey: "chat_id:c1",
        page: "0",
        formValue: { folderName: `../${escapedName}` },
      },
    });

    expect(fs.existsSync(path.join(root, "..", escapedName))).toBe(false);
    expect(outbound.sendText).toHaveBeenLastCalledWith(
      "chat_id:c1",
      expect.stringContaining("目录名不能包含路径分隔符"),
    );
  });

  test("sends a selected file to the chat or topic containing the browser card", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-dir-send-file-"));
    tempDirs.push(root);
    const filePath = path.join(root, "report.txt");
    fs.writeFileSync(filePath, "report");
    const { controller, outbound } = fixture();

    await controller.onCardAction({
      actionId: "directory-send-file-chat",
      contextKey: "chat_id:c1",
      messageId: "om_directory",
      value: {
        action: "directory_send_file",
        filePath,
        contextKey: "chat_id:c1",
      },
    });

    expect(outbound.sendFile).toHaveBeenLastCalledWith("chat_id:c1", filePath);

    const topicContextKey = "chat_id:c1:thread_id:omt_directory";
    await controller.onCardAction({
      actionId: "directory-send-file-topic",
      contextKey: topicContextKey,
      messageId: "om_topic_directory",
      value: {
        action: "directory_send_file",
        filePath,
        contextKey: topicContextKey,
      },
    });

    expect(outbound.replyFile).toHaveBeenLastCalledWith(
      topicContextKey,
      { messageId: "om_topic_directory", replyInThread: true },
      filePath,
    );
  });

  test("resolves a relative dir path from the current task directory", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-dir-relative-"));
    tempDirs.push(root);
    const child = path.join(root, "child");
    fs.mkdirSync(child);
    fs.writeFileSync(path.join(child, "inside.txt"), "inside");
    const { controller, outbound } = fixture();
    await controller.onMessage(message(`/new --dir "${root}"`));

    await controller.onMessage(message("/dir child"));

    const card = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    expect(JSON.stringify(card)).toContain("inside.txt");
  });

  test("sends relative, absolute, and home-relative files from the current task", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-file-command-"));
    const reports = path.join(root, "reports");
    fs.mkdirSync(reports);
    const relativeFile = path.join(reports, "daily report.txt");
    fs.writeFileSync(relativeFile, "relative");
    tempDirs.push(root);

    const externalRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-file-absolute-"));
    const absoluteFile = path.join(externalRoot, "absolute.txt");
    fs.writeFileSync(absoluteFile, "absolute");
    tempDirs.push(externalRoot);

    const homeRoot = fs.mkdtempSync(path.join(os.homedir(), ".agent-bot-file-command-"));
    const homeFile = path.join(homeRoot, "home.txt");
    fs.writeFileSync(homeFile, "home");
    tempDirs.push(homeRoot);

    const { controller, outbound } = fixture();
    await controller.onMessage(message(`/new --dir "${root}"`));

    await controller.onMessage(message('/file "reports/daily report.txt"'));
    expect(outbound.sendFile).toHaveBeenLastCalledWith("chat_id:c1", relativeFile);

    await controller.onMessage(message(`/file "${absoluteFile}"`));
    expect(outbound.sendFile).toHaveBeenLastCalledWith("chat_id:c1", absoluteFile);

    await controller.onMessage(message(`/file ~/${path.basename(homeRoot)}/home.txt`));
    expect(outbound.sendFile).toHaveBeenLastCalledWith("chat_id:c1", homeFile);
  });

  test("rejects file commands without a current task or a sendable file", async () => {
    const { controller, outbound } = fixture();

    await controller.onMessage(message("/file report.txt"));
    expect(outbound.sendText).toHaveBeenLastCalledWith(
      "chat_id:c1",
      expect.stringContaining("当前没有任务"),
    );
    expect(outbound.sendFile).not.toHaveBeenCalled();

    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-file-command-errors-"));
    tempDirs.push(root);
    await controller.onMessage(message(`/new --dir "${root}"`));
    await controller.onMessage(message("/file missing.txt"));
    expect(outbound.sendText).toHaveBeenLastCalledWith(
      "chat_id:c1",
      expect.stringContaining("文件不存在或无法访问"),
    );

    await controller.onMessage(message("/file ."));
    expect(outbound.sendText).toHaveBeenLastCalledWith(
      "chat_id:c1",
      expect.stringContaining("这不是普通文件"),
    );
  });

  test("renders the Windows drive selector as a virtual directory", async () => {
    const { controller, outbound, windowsDriveLister } = fixture();

    await controller.onCardAction({
      actionId: "directory-open-windows-drives",
      contextKey: "chat_id:c1",
      messageId: "om_directory",
      value: {
        action: "directory_open",
        directory: "agentbot://windows-drives",
        contextKey: "chat_id:c1",
      },
    });

    expect(windowsDriveLister).toHaveBeenCalledOnce();
    const card = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    const serialized = JSON.stringify(card);
    expect(serialized).toContain("**当前目录**：`此电脑`");
    expect(serialized).toContain("💽 Windows (C:)");
    expect(serialized).toContain("💽 本地磁盘 (D:)");
    expect(serialized).not.toContain("📁 ..");
    expect(serialized).not.toContain('"action":"directory_new"');
    expect(serialized).not.toContain('"action":"directory_new_group"');
  });

  test.skipIf(process.platform !== "win32")("opens the Windows drive selector from a drive root", async () => {
    const { controller, outbound } = fixture();
    const driveRoot = path.parse(process.cwd()).root;

    await controller.onMessage(message(`/dir "${driveRoot}"`));

    const card = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    const serialized = JSON.stringify(card);
    expect(serialized).toContain("📁 ..");
    expect(serialized).toContain('"directory":"agentbot://windows-drives"');
  });

  test("creates a task or group in a directory selected from the browser", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-dir-create-"));
    tempDirs.push(root);
    const child = path.join(root, "project");
    fs.mkdirSync(child);
    const { controller, runtime, outbound, store } = fixture();

    await controller.onCardAction({
      actionId: "directory-create-task",
      contextKey: "chat_id:c1",
      messageId: "om_directory",
      value: {
        action: "directory_new",
        directory: child,
        contextKey: "chat_id:c1",
      },
    });

    const createdSessionId = store.getUserContext("chat_id:c1")?.currentSessionId;
    expect(runtime.createSession).toHaveBeenLastCalledWith(expect.objectContaining({
      localSessionId: createdSessionId,
      agentName: "codex",
      cwd: child,
    }));

    await controller.onCardAction({
      actionId: "directory-create-group",
      contextKey: "chat_id:c1",
      userId: "ou_current_user",
      messageId: "om_directory",
      value: {
        action: "directory_new_group",
        directory: child,
        contextKey: "chat_id:c1",
      },
    });

    expect(outbound.createGroup).toHaveBeenLastCalledWith(expect.objectContaining({
      name: expect.stringContaining("[project]"),
      userOpenId: "ou_current_user",
    }));
    const groupSessionId = store.getUserContext("chat_id:oc_new_group")?.currentSessionId;
    expect(store.getSession(groupSessionId!)).toMatchObject({ cwd: child });
  });

  test("paginates large directories and rejects missing paths", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-dir-page-"));
    tempDirs.push(root);
    for (let index = 0; index < 17; index += 1) {
      fs.writeFileSync(path.join(root, `file-${String(index).padStart(2, "0")}.txt`), String(index));
    }
    const { controller, outbound } = fixture();
    await controller.onMessage(message(`/dir "${root}"`));
    const firstCard = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    expect(JSON.stringify(firstCard)).toContain("📁 ..");
    expect(JSON.stringify(firstCard)).toContain("file-14.txt");
    expect(JSON.stringify(firstCard)).not.toContain("file-15.txt");

    await controller.onCardAction({
      actionId: "directory-page-2",
      contextKey: "chat_id:c1",
      messageId: "om_directory",
      value: {
        action: "directory_page",
        directory: root,
        page: "1",
        contextKey: "chat_id:c1",
      },
    });
    const secondCard = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    expect(JSON.stringify(secondCard)).toContain("📁 ..");
    expect(JSON.stringify(secondCard)).toContain("file-15.txt");
    expect(JSON.stringify(secondCard)).toContain("file-16.txt");
    expect(JSON.stringify(secondCard)).not.toContain("file-14.txt");

    await controller.onMessage(message(`/dir "${path.join(root, "missing")}"`));
    expect(outbound.sendText).toHaveBeenLastCalledWith(
      "chat_id:c1",
      expect.stringContaining("目录不存在或无法访问"),
    );
  });

  test("plain text creates the default Codex session and starts a turn", async () => {
    const { controller, runtime, store, presenter, outbound } = fixture();
    await controller.onMessage(message("inspect this repo"));

    expect(outbound.addReaction).toHaveBeenCalledWith("m-inspect this repo", "OnIt");
    expect(runtime.createSession).toHaveBeenCalledOnce();
    expect(presenter.startPendingTurn).toHaveBeenCalledWith(
      expect.any(String),
      "chat_id:c1",
      "inspect this repo",
      undefined,
      "inspect this repo",
    );
    expect((presenter.startPendingTurn as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0]).toBeLessThan(
      (runtime.createSession as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0]!,
    );
    expect((outbound.addReaction as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0]).toBeLessThan(
      (runtime.createSession as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0]!,
    );
    expect(runtime.startTurn).toHaveBeenCalledWith(expect.any(String), "inspect this repo");
    expect(presenter.registerSession).toHaveBeenCalledWith(
      expect.any(String),
      "chat_id:c1",
      "inspect this repo",
      expect.any(String),
      "Codex",
    );
    expect(store.listSessions("chat_id:c1")[0]).toMatchObject({ runtimeKind: "codex", remoteSessionId: "thr_1" });
  });

  test("ignores non-owner Feishu messages before adding a reaction", async () => {
    const { controller, config, outbound, runtime, store } = fixture();
    config.feishu = {
      respondToOwnerOnly: true,
      userOpenId: "ou_owner",
    } as AppConfig["feishu"];

    await controller.onMessage({
      ...message("ignore this"),
      chatType: "p2p",
      userId: "ou_other",
    });

    expect(outbound.addReaction).not.toHaveBeenCalled();
    expect(runtime.createSession).not.toHaveBeenCalled();
    expect(store.listSessions("chat_id:c1")).toEqual([]);
  });

  test("waits for the received reaction before chat persistence, image download, and command execution", async () => {
    const { controller, runtime, outbound, store } = fixture();
    let releaseReaction!: (reactionId: string) => void;
    const reactionVisible = new Promise<string>((resolve) => { releaseReaction = resolve; });
    (outbound.addReaction as ReturnType<typeof vi.fn>).mockReturnValueOnce(reactionVisible);
    const recordChatContext = vi.spyOn(store, "recordChatContext");
    const incoming = {
      ...groupMessage("reaction_barrier", "/sessions"),
      images: [{ imageKey: "img_barrier" }],
    };

    const processing = controller.onMessage(incoming);
    await vi.waitFor(() => expect(outbound.addReaction).toHaveBeenCalledWith(
      incoming.messageId,
      "OnIt",
    ));

    expect(recordChatContext).not.toHaveBeenCalled();
    expect(outbound.downloadImage).not.toHaveBeenCalled();
    expect(runtime.listRemoteSessions).not.toHaveBeenCalled();

    releaseReaction("reaction_visible");
    await processing;

    expect(recordChatContext).toHaveBeenCalledWith("chat_id:reaction_barrier", "group");
    expect(outbound.downloadImage).toHaveBeenCalledWith(incoming.messageId, "img_barrier");
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:reaction_barrier",
      "正在读取任务列表，请稍后。",
    );
    const noticeCall = vi.mocked(outbound.sendText).mock.calls.findIndex((call) =>
      call[0] === "chat_id:reaction_barrier" && call[1] === "正在读取任务列表，请稍后。");
    expect(vi.mocked(outbound.sendText).mock.invocationCallOrder[noticeCall])
      .toBeLessThan(vi.mocked(runtime.listRemoteSessions!).mock.invocationCallOrder[0]!);
    expect(runtime.listRemoteSessions).toHaveBeenCalled();
  });

  test("keeps a received message durable and blocks restart while its acknowledgement is pending", async () => {
    const { controller, runtime, outbound, store } = fixture();
    let release!: (value: string) => void;
    vi.mocked(outbound.addReaction!).mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    const incoming = { ...message("inspect image"), images: [{ imageKey: "pending_image" }] };
    const processing = controller.onMessage(incoming);
    expect(controller.pendingInboundMessages).toBe(1);
    expect(store.inboundMessages.listPending()).toMatchObject([{ message: incoming, status: "received" }]);
    expect(runtime.startTurn).not.toHaveBeenCalled();
    release("reaction");
    await processing;
    expect(controller.pendingInboundMessages).toBe(0);
    expect(store.inboundMessages.listPending()).toEqual([]);
    expect(runtime.startTurn).toHaveBeenCalledOnce();
  });

  test("blocks restart until an accepted image has finished downloading", async () => {
    const { controller, runtime, outbound } = fixture();
    let release!: (value: string) => void;
    vi.mocked(outbound.downloadImage!).mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    const processing = controller.onMessage({ ...message("inspect image"), images: [{ imageKey: "slow_image" }] });
    await vi.waitFor(() => expect(outbound.downloadImage).toHaveBeenCalled());
    expect(controller.pendingInboundMessages).toBe(1);
    expect(runtime.startTurn).not.toHaveBeenCalled();
    release(path.join(process.cwd(), "slow_image.png"));
    await processing;
    expect(controller.pendingInboundMessages).toBe(0);
  });

  test("restores a late message after the shutdown handoff without losing images or routing", async () => {
    const { controller, runtime, outbound, outboundRouter, store, config, logger } = fixture();
    controller.pauseInboundMessages();
    const incoming = { ...groupMessage("late_inbound", "inspect image"), images: [{ imageKey: "handoff_image" }] };
    await controller.onMessage(incoming);
    expect(outbound.addReaction).not.toHaveBeenCalled();
    expect(runtime.startTurn).not.toHaveBeenCalled();
    expect(store.inboundMessages.listPending()).toMatchObject([{ message: incoming, status: "received" }]);
    controller.close();
    store.close();
    const reopened = new StateStore(config.storage.sqlitePath);
    const replacement = new ProxySessionController(
      config, reopened, new AgentRuntimeRegistry({ codex: runtime }), outboundRouter, logger,
      undefined, undefined, undefined, undefined, undefined, 0,
    );
    try {
      await replacement.recoverInterruptedTasks();
      expect(runtime.startTurn).toHaveBeenCalledOnce();
      expect(vi.mocked(runtime.startTurn).mock.calls[0]?.[1]).toEqual({
        text: "inspect image", localImagePaths: [path.join(process.cwd(), "handoff_image.png")],
      });
      const task = reopened.listSessions(incoming.contextKey)[0]!;
      expect(reopened.findTurnAnchorByMessageId(incoming.messageId)?.localSessionId).toBe(task.localSessionId);
      await replacement.onMessage(incoming);
      expect(runtime.startTurn).toHaveBeenCalledOnce();
      expect(reopened.inboundMessages.listPending()).toEqual([]);
    } finally { replacement.close(); reopened.close(); }
  });

  test.each(["image", "file", "resume", "create", "paired reply"])(
    "recovers an acknowledged inbound message interrupted during %s preparation exactly once", async (phase) => {
      const { controller, runtime, outbound, outboundRouter, store, sessions, config, logger } = fixture();
      const source = phase === "paired reply" ? { ...message(""), images: [{ imageKey: "first" }, { imageKey: "second" }] } : undefined;
      const incoming = {
        ...message("check both screenshots"),
        ...(source ? { parentMessageId: source.messageId } : { images: [{ imageKey: "first" }, { imageKey: "second" }] }),
        files: [{ fileKey: "log", fileName: "issue.log" }],
      };
      if (phase !== "create") await controller.onMessage(message("/new"));
      sessions.clear();
      vi.mocked(outbound.addReaction!).mockClear().mockResolvedValue("received");
      let release!: () => void;
      const barrier = new Promise<void>((resolve) => { release = resolve; });
      if (phase === "image" || phase === "paired reply") {
        vi.mocked(outbound.downloadImage!).mockResolvedValueOnce("first.png")
          .mockImplementationOnce(async () => { await barrier; return "second.png"; });
      } else if (phase === "file") {
        vi.mocked(outbound.downloadFile!).mockImplementationOnce(async () => { await barrier; return "issue.log"; });
      } else if (phase === "resume") {
        vi.mocked(runtime.resumeSession).mockImplementationOnce(async (input) => {
          await barrier;
          return { ...input, runtimeKind: "codex" };
        });
      } else {
        vi.mocked(runtime.createSession).mockImplementationOnce(async (input) => {
          await barrier;
          return { ...input, remoteSessionId: "thr_created", runtimeKind: "codex" };
        });
      }
      const processing = Promise.all([source && controller.onMessage(source), controller.onMessage(incoming)]);
      if (phase === "image" || phase === "paired reply") await vi.waitFor(() => expect(outbound.downloadImage).toHaveBeenCalledTimes(2));
      if (phase === "file") await vi.waitFor(() => expect(outbound.downloadFile).toHaveBeenCalled());
      if (phase === "resume") await vi.waitFor(() => expect(runtime.resumeSession).toHaveBeenCalled());
      if (phase === "create") await vi.waitFor(() => expect(runtime.createSession).toHaveBeenCalled());
      const sessionId = store.getUserContext(incoming.contextKey)!.currentSessionId!;
      controller.close();
      release();
      await processing;
      expect(runtime.startTurn).not.toHaveBeenCalled();
      expect(store.inboundMessages.listPending()).toMatchObject([{
        message: incoming, status: "received", localSessionId: sessionId, ...(source ? { source } : {}),
      }]);
      store.close();
      sessions.clear();
      const reopened = new StateStore(config.storage.sqlitePath);
      const replacement = new ProxySessionController(
        config, reopened, new AgentRuntimeRegistry({ codex: runtime }), outboundRouter, logger,
        undefined, undefined, undefined, undefined, undefined, 0,
      );
      try {
        await replacement.recoverInterruptedTasks();
        await replacement.onMessage(incoming);
        expect(runtime.startTurn).toHaveBeenCalledExactlyOnceWith(sessionId, {
          text: expect.stringContaining(path.join(process.cwd(), "issue.log")),
          localImagePaths: ["first", "second"].map(key => path.join(process.cwd(), key + ".png")),
        });
        expect(runtime.steerTurn).not.toHaveBeenCalled();
        expect(outbound.sendText).not.toHaveBeenCalledWith(incoming.contextKey, expect.stringContaining("重启前存在未完成任务"));
        expect(reopened.findIncompleteTurnAttemptForSession(sessionId)).toMatchObject({ status: "running", turnId: "turn_1" });
        expect(outbound.addReaction).toHaveBeenCalledTimes(source ? 2 : 1);
        expect(outbound.addReaction).toHaveBeenCalledWith(incoming.messageId, "OnIt");
        if (source) expect(reopened.findTurnAnchorByMessageId(source.messageId)?.turnId).toBe("turn_1");
        expect(outbound.readReferencedMessage).not.toHaveBeenCalled();
        expect(reopened.getMessageReaction(incoming.messageId)).toMatchObject({ reactionId: "received", turnId: "turn_1" });
        expect(reopened.inboundMessages.listPending()).toEqual([]);
      } finally { replacement.close(); reopened.close(); }
    },
  );

  test("marks an inbound steer non-replayable before calling the runtime", async () => {
    const { controller, runtime, store } = fixture();
    await controller.onMessage(message("running"));
    const incoming = message("additional input");
    let pending: string | undefined;
    vi.mocked(runtime.steerTurn).mockImplementationOnce(async () => {
      pending = store.inboundMessages.listPending().find(row => row.message.messageId === incoming.messageId)?.status;
      throw new Error("connection lost");
    });
    await controller.onMessage(incoming);
    expect(pending).toBe("dispatching");
    expect(runtime.steerTurn).toHaveBeenCalledOnce();
    expect(runtime.startTurn).toHaveBeenCalledOnce();
  });

  test("retains an acknowledgement interrupted by close for the replacement controller", async () => {
    const { controller, runtime, outbound, store } = fixture();
    let release!: (value: string) => void;
    vi.mocked(outbound.addReaction!).mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    const incoming = message("arrived just before shutdown");
    const processing = controller.onMessage(incoming);
    controller.close();
    release("remote_reaction");
    await processing;
    expect(runtime.startTurn).not.toHaveBeenCalled();
    expect(controller.pendingInboundMessages).toBe(0);
    expect(store.inboundMessages.listPending()).toMatchObject([{ message: incoming, status: "received" }]);
  });

  test.each(["dispatching", "stale", "delayed", "command", "! echo", "！echo", "superseded", "stop", "binding"])(
    "does not replay an unsafe interrupted inbound message: %s", async (kind) => {
      const { controller, runtime, outbound, store, restart } = fixture();
      await controller.onMessage(message("/new"));
      const sessionId = store.getUserContext("chat_id:c1")!.currentSessionId!;
      const incoming = {
        messageId: "pending_original", contextKey: "chat_id:c1",
        text: kind === "command" ? "/restart" : kind.endsWith("echo") ? kind : "old work",
        ...(kind === "delayed" ? { createdAt: Date.now() - 21 * 60_000 } : {}),
      };
      store.inboundMessages.claim(incoming, sessionId, store.executionGeneration(sessionId));
      if (kind === "dispatching") store.inboundMessages.beginDispatch(incoming.messageId);
      if (kind === "stale") vi.spyOn(Date, "now").mockReturnValue(Date.now() + 21 * 60_000);
      if (kind === "stop") store.requestSessionExecutionStop(sessionId);
      if (kind === "binding") await controller.onMessage(message("/new fresh binding"));
      if (kind === "superseded") {
        store.inboundMessages.claim({ ...incoming, messageId: "newer", text: "new work" }, sessionId);
        store.inboundMessages.finish("newer");
      }
      await controller.recoverInterruptedTasks();
      expect(runtime.startTurn).not.toHaveBeenCalled();
      expect(restart).not.toHaveBeenCalled();
      expect(outbound.sendText).toHaveBeenCalledWith("chat_id:c1", expect.stringContaining("未自动重发"));
      expect(store.inboundMessages.listPending()).toEqual([]);
    },
  );

  test("leaves an already handed-off message to the existing turn or queue recovery", async () => {
    const { controller, runtime, store } = fixture();
    const incoming = message("already submitted");
    store.inboundMessages.claim(incoming);
    store.inboundMessages.beginDispatch(incoming.messageId);
    store.bindMessageToTurn(incoming.messageId, "existing_task", "existing_turn");
    await controller.recoverInterruptedTasks();
    expect(runtime.startTurn).not.toHaveBeenCalled();
    expect(store.inboundMessages.listPending()).toEqual([]);
  });

  test.each(["acknowledgement", "download", "resume", "stop"])("rechecks recovery boundaries after waiting for %s", async (kind) => {
    const { controller, runtime, outbound, store, sessions } = fixture();
    await controller.onMessage(message("/new"));
    const sessionId = store.getUserContext("chat_id:c1")!.currentSessionId!;
    const incoming = { ...message("old pending image"), images: [{ imageKey: "old_image" }] };
    store.inboundMessages.claim(incoming, sessionId, store.executionGeneration(sessionId));
    let release!: (value: string) => void;
    const barrier = new Promise<string>((resolve) => { release = resolve; });
    if (kind === "resume") {
      sessions.clear();
      vi.mocked(runtime.resumeSession).mockImplementationOnce(async input => {
        await barrier;
        return { ...input, runtimeKind: "codex" };
      });
    } else if (kind === "download") vi.mocked(outbound.downloadImage!).mockReturnValueOnce(barrier);
    else vi.mocked(outbound.addReaction!).mockReturnValueOnce(barrier);
    const recovery = controller.recoverInterruptedTasks();
    if (kind === "resume") await vi.waitFor(() => expect(runtime.resumeSession).toHaveBeenCalled());
    else if (kind === "download") await vi.waitFor(() => expect(outbound.downloadImage).toHaveBeenCalled());
    else await vi.waitFor(() => expect(outbound.addReaction).toHaveBeenCalledWith(incoming.messageId, "OnIt"));
    if (kind === "stop") store.requestSessionExecutionStop(sessionId);
    else {
      store.inboundMessages.claim({ ...message("newer instruction"), messageId: "newer_message" }, sessionId);
      store.inboundMessages.finish("newer_message");
    }
    release(kind === "download" ? path.join(process.cwd(), "old_image.png") : "reaction");
    await recovery;
    expect(runtime.startTurn).not.toHaveBeenCalled();
    expect(outbound.sendText).toHaveBeenCalledWith("chat_id:c1", expect.stringContaining("未自动重发"));
    expect(store.inboundMessages.listPending()).toEqual([]);
  });

  test("honors a provably unprocessed Stop before startup task recovery", async () => {
    const { controller, runtime, store } = fixture();
    await controller.onMessage(message("/new"));
    const sessionId = store.getUserContext("chat_id:c1")!.currentSessionId!;
    store.inboundMessages.claim({ ...message("/stop"), messageId: "pending_stop" }, sessionId, 0);
    await controller.recoverInterruptedTasks();
    expect(store.executionGeneration(sessionId)).toBe(1);
    expect(runtime.startTurn).not.toHaveBeenCalled();
    expect(store.inboundMessages.listPending()).toEqual([]);
  });

  test("counts card handling and rejects new card actions once the handoff is committed", async () => {
    const { controller, outbound, store } = fixture();
    controller.pauseInboundMessages();
    let release!: () => void;
    vi.mocked(outbound.sendText).mockReturnValueOnce(new Promise((resolve) => { release = () => resolve(undefined); }));
    const processing = controller.onCardAction({ actionId: "late_card", contextKey: "chat_id:c1", value: { action: "new" } });
    expect(controller.pendingInboundMessages).toBe(1);
    expect(outbound.sendText).toHaveBeenCalledWith("chat_id:c1", expect.stringContaining("正在重启"));
    release();
    await processing;
    expect(controller.pendingInboundMessages).toBe(0);
    expect(store.claimInboundEvent("late_card", "card_action")).toBe(true);
  });

  test("acknowledges and submits a merged-forward message with the default instruction", async () => {
    const { controller, runtime, outbound, presenter } = fixture();
    let releaseReaction!: () => void;
    const reactionVisible = new Promise<string>((resolve) => {
      releaseReaction = () => resolve("reaction_visible");
    });
    vi.mocked(outbound.addReaction!).mockReturnValueOnce(reactionVisible);

    const processing = controller.onMessage({
      messageId: "om_merged",
      contextKey: "chat_id:c1",
      chatType: "p2p",
      userId: "ou_owner",
      text: "",
      mergedForwardMessageId: "om_merged",
    });

    await vi.waitFor(() => expect(outbound.addReaction).toHaveBeenCalledWith("om_merged", "OnIt"));
    expect(outbound.readMergedForward).not.toHaveBeenCalled();

    releaseReaction();
    await processing;

    expect(outbound.readMergedForward).toHaveBeenCalledWith("om_merged");
    expect((outbound.addReaction as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0]).toBeLessThan(
      (outbound.readMergedForward as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0]!,
    );
    expect(runtime.startTurn).toHaveBeenCalledWith(
      expect.any(String),
      "请参考以下内容回复用户\n\n参考聊天记录：\nresolved merged-forward transcript",
    );
    expect(presenter.startPendingTurn).toHaveBeenCalledWith(
      expect.any(String),
      "chat_id:c1",
      "请参考以下内容回复用户",
      undefined,
      "请参考以下内容回复用户",
    );
  });

  test("combines a merged-forward message and its attached instruction into one Agent turn", async () => {
    const { controller, runtime, outbound, presenter, store } = fixture({}, undefined, 1_500);
    vi.mocked(outbound.addReaction!).mockImplementation(async (messageId) => `reaction-${messageId}`);

    const mergedProcessing = controller.onMessage({
      messageId: "om_merged_with_instruction",
      contextKey: "chat_id:c1",
      chatId: "c1",
      chatType: "p2p",
      userId: "ou_owner",
      text: "",
      mergedForwardMessageId: "om_merged_with_instruction",
    });
    await vi.waitFor(() => expect(outbound.readMergedForward).toHaveBeenCalledWith("om_merged_with_instruction"));

    const instructionProcessing = controller.onMessage({
      messageId: "om_merged_instruction",
      contextKey: "chat_id:c1",
      chatId: "c1",
      chatType: "p2p",
      userId: "ou_owner",
      parentMessageId: "om_merged_with_instruction",
      text: "<p>查一下这个问题</p>",
    });
    await Promise.all([mergedProcessing, instructionProcessing]);

    expect(runtime.createSession).toHaveBeenCalledOnce();
    expect(runtime.startTurn).toHaveBeenCalledOnce();
    expect(runtime.startTurn).toHaveBeenCalledWith(
      expect.any(String),
      "查一下这个问题\n\n参考聊天记录：\nresolved merged-forward transcript",
    );
    expect(presenter.startPendingTurn).toHaveBeenCalledWith(
      expect.any(String),
      "chat_id:c1",
      "查一下这个问题",
      undefined,
      "查一下这个问题",
    );
    expect(store.listSessions("chat_id:c1")[0]).toMatchObject({ title: "查一下这个问题" });
    expect(store.getMessageReaction("om_merged_with_instruction")).toMatchObject({
      turnId: "turn_1",
      status: "pending",
    });
    expect(store.getMessageReaction("om_merged_instruction")).toMatchObject({
      turnId: "turn_1",
      status: "pending",
    });
  });

  test("downloads merged-forward child images and submits them to the Agent in transcript order", async () => {
    const { controller, runtime, outbound } = fixture();
    vi.mocked(outbound.readMergedForward!).mockResolvedValueOnce({
      text: "[消息 1 · 成员 1]\n[图片 1]\n\n[消息 2 · 成员 2]\n说明[图片 2]",
      messageCount: 2,
      truncated: false,
      images: [
        { messageId: "om_merged_images", imageKey: "img_direct" },
        { messageId: "om_merged_images", imageKey: "img_post" },
      ],
      files: [],
    });

    await controller.onMessage({
      messageId: "om_merged_images",
      contextKey: "chat_id:c1",
      chatType: "p2p",
      userId: "ou_owner",
      text: "",
      mergedForwardMessageId: "om_merged_images",
    });

    expect(outbound.downloadImage).toHaveBeenNthCalledWith(1, "om_merged_images", "img_direct");
    expect(outbound.downloadImage).toHaveBeenNthCalledWith(2, "om_merged_images", "img_post");
    expect(runtime.startTurn).toHaveBeenCalledWith(
      expect.any(String),
      {
        text: "请参考以下内容回复用户\n\n参考聊天记录：\n[消息 1 · 成员 1]\n[图片 1]\n\n[消息 2 · 成员 2]\n说明[图片 2]",
        localImagePaths: [
          path.join(process.cwd(), "img_direct.png"),
          path.join(process.cwd(), "img_post.png"),
        ],
      },
    );
  });

  test("downloads merged-forward files and appends their local paths to the Agent prompt", async () => {
    const { controller, runtime, outbound } = fixture();
    vi.mocked(outbound.readMergedForward!).mockResolvedValueOnce({
      text: "[消息 1 · 成员 1]\n[文件 1：error.log]",
      messageCount: 1,
      truncated: false,
      images: [],
      files: [{ messageId: "om_merged_file", fileKey: "file_error", fileName: "error.log" }],
    });

    await controller.onMessage({
      messageId: "om_merged_file",
      contextKey: "chat_id:c1",
      chatType: "p2p",
      userId: "ou_owner",
      text: "",
      mergedForwardMessageId: "om_merged_file",
    });

    expect(outbound.downloadFile).toHaveBeenCalledWith("om_merged_file", "file_error", "error.log");
    expect(runtime.startTurn).toHaveBeenCalledWith(
      expect.any(String),
      `请参考以下内容回复用户\n\n参考聊天记录：\n[消息 1 · 成员 1]\n[文件 1：error.log]\n\n参考文件（已下载到本地）：\n[文件 1：error.log] ${path.join(process.cwd(), "error.log")}`,
    );
  });

  test.each([false, true])("keeps the instruction primary with merged-forward images and files (pending source: %s)", async (pendingSource) => {
    const { controller, runtime, outbound, presenter } = fixture({}, undefined, 1_500);
    const items = [
      { message_id: "om_bundle", msg_type: "merge_forward" },
      {
        message_id: "om_child_image", upper_message_id: "om_bundle", msg_type: "image",
        body: { content: JSON.stringify({ image_key: "img_background" }) },
      },
      {
        message_id: "om_child_file", upper_message_id: "om_bundle", msg_type: "file",
        body: { content: JSON.stringify({ file_key: "file_background", file_name: "research.md" }) },
      },
    ];
    vi.mocked(outbound.readMergedForward!).mockResolvedValueOnce(renderMergedForwardPrompt("om_bundle", items));
    vi.mocked(outbound.readReferencedMessage!).mockResolvedValueOnce(renderReferencedMessage("om_bundle", items));
    const source = pendingSource ? controller.onMessage({
      messageId: "om_bundle", contextKey: "chat_id:c1", text: "", mergedForwardMessageId: "om_bundle",
    }) : undefined;
    if (source) await vi.waitFor(() => expect(outbound.readMergedForward).toHaveBeenCalledWith("om_bundle"));
    const instruction = "熟悉一下当前项目以及这个任务的背景";
    await controller.onMessage({
      messageId: "om_instruction", contextKey: "chat_id:c1", parentMessageId: "om_bundle", text: instruction,
    });
    await source;

    expect(outbound.downloadImage).toHaveBeenCalledExactlyOnceWith("om_bundle", "img_background");
    expect(outbound.downloadFile).toHaveBeenCalledExactlyOnceWith("om_bundle", "file_background", "research.md");
    expect(runtime.startTurn).toHaveBeenCalledExactlyOnceWith(expect.any(String), {
      text: expect.stringMatching(new RegExp(`^${instruction}`)),
      localImagePaths: [path.join(process.cwd(), "img_background.png")],
    });
    const prompt = vi.mocked(runtime.startTurn).mock.calls[0]?.[1];
    expect(prompt).toMatchObject({ text: expect.stringContaining("[图片 1]") });
    expect(prompt).toMatchObject({ text: expect.stringContaining(`[文件 1：research.md] ${path.join(process.cwd(), "research.md")}`) });
    expect(presenter.startPendingTurn).toHaveBeenLastCalledWith(
      expect.any(String), "chat_id:c1", instruction, undefined, instruction, [path.join(process.cwd(), "img_background.png")],
    );
    expect(vi.mocked(presenter.startPendingTurn).mock.calls.every((call) => call[2] === instruction)).toBe(true);
  });

  test("reports a merged-forward read failure without starting an Agent turn", async () => {
    const { controller, runtime, outbound, store } = fixture();
    vi.mocked(outbound.addReaction!)
      .mockResolvedValueOnce("reaction_pending")
      .mockResolvedValueOnce("reaction_failed");
    vi.mocked(outbound.readMergedForward!).mockRejectedValueOnce(new Error("permission denied"));

    await controller.onMessage({
      messageId: "om_merged_failed",
      contextKey: "chat_id:c1",
      chatId: "c1",
      chatType: "p2p",
      userId: "ou_owner",
      text: "",
      mergedForwardMessageId: "om_merged_failed",
    });

    expect(runtime.createSession).not.toHaveBeenCalled();
    expect(runtime.startTurn).not.toHaveBeenCalled();
    expect(outbound.addReaction).toHaveBeenNthCalledWith(2, "om_merged_failed", "ERROR");
    expect(outbound.deleteReaction).toHaveBeenCalledWith("om_merged_failed", "reaction_pending");
    expect(store.getChatContext("chat_id:c1")).toMatchObject({ chatType: "p2p" });
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:c1",
      expect.stringContaining("无法读取合并转发消息：permission denied"),
    );
  });

  test("waits for the received reaction before shell execution", async () => {
    const { controller, outbound, shellCommandExecutor } = fixture();
    let releaseReaction!: (reactionId: string) => void;
    const reactionVisible = new Promise<string>((resolve) => { releaseReaction = resolve; });
    (outbound.addReaction as ReturnType<typeof vi.fn>).mockReturnValueOnce(reactionVisible);

    const processing = controller.onMessage(message("! Get-ChildItem"));
    await vi.waitFor(() => expect(outbound.addReaction).toHaveBeenCalledOnce());

    expect(shellCommandExecutor).not.toHaveBeenCalled();

    releaseReaction("reaction_visible");
    await processing;

    expect(shellCommandExecutor).toHaveBeenCalledWith(
      "Get-ChildItem",
      process.cwd(),
      expect.objectContaining({ onOutput: expect.any(Function) }),
    );
  });

  test("adds an independent terminal link without replaying the original command", async () => {
    const f = fixture();
    await f.controller.onMessage(message("! echo once"));
    await vi.waitFor(() => expect(f.shellCommandExecutor).toHaveBeenCalledOnce());
    const cards = JSON.stringify(vi.mocked(f.outbound.sendInteractiveCard).mock.calls);
    expect(cards).toContain("https://terminal.example/open/");
    await f.controller.onCardAction({ actionId: "terminal-action", contextKey: "chat_id:c1", userId: "ou_owner", messageId: "approval",
      value: { action: "terminal_authorize", requestId: "request", token: "token", decision: "allow" } });
    expect(f.authorizeTerminal).toHaveBeenCalledOnce();
    expect(f.shellCommandExecutor).toHaveBeenCalledOnce();
  });

  test.each(["close", "refresh"])("routes source terminal management %s without starting a command", async (decision) => {
    const f = fixture();
    const action = { actionId: `terminal-${decision}`, contextKey: "open_id:ou_owner", userId: "ou_owner", messageId: "management-card",
      value: { action: "terminal_authorize", requestId: "request", token: "token", decision } };
    await f.controller.onCardAction(action);
    expect(f.authorizeTerminal).toHaveBeenCalledWith(action);
    expect(f.shellCommandExecutor).not.toHaveBeenCalled();
  });

  test.each(["allow", "close", "refresh"])("terminal %s callback and its reply stay in the original topic", async (decision) => {
    const f = fixture();
    const contextKey = "chat_id:c1:thread_id:original-topic";
    const action = { actionId: "terminal-topic-" + decision, contextKey: "chat_id:c1", userId: "ou_owner", messageId: "management-card",
      value: { action: "terminal_authorize", contextKey, requestId: "request", token: "token", decision } };
    await f.controller.onCardAction(action);
    expect(f.authorizeTerminal).toHaveBeenCalledWith({ ...action, contextKey });
    expect(f.outbound.replyText).toHaveBeenCalledWith(contextKey,
      { messageId: "management-card", replyInThread: true }, "已授权终端");
    expect(f.outbound.sendText).not.toHaveBeenCalled();
    expect(f.shellCommandExecutor).not.toHaveBeenCalled();
  });

  test("starts another bang command without waiting for the previous command", async () => {
    const { controller, outbound, shellCommandExecutor } = fixture();
    let finishFirstCommand!: () => void;
    const firstCommand = new Promise<void>((resolve) => { finishFirstCommand = resolve; });
    (shellCommandExecutor as ReturnType<typeof vi.fn>)
      .mockImplementationOnce(async () => {
        await firstCommand;
        return {
          stdout: "first complete",
          stderr: "",
          exitCode: 0,
          timedOut: false,
          outputTruncated: false,
        };
      });

    const first = controller.onMessage(message("! first-slow-command"));
    await vi.waitFor(() => expect(shellCommandExecutor).toHaveBeenCalledTimes(1));

    const second = controller.onMessage(message("! second-queued-command"));
    await vi.waitFor(() => expect(outbound.addReaction).toHaveBeenCalledTimes(2));

    expect(outbound.addReaction).toHaveBeenNthCalledWith(
      2,
      "m-! second-queued-command",
      "OnIt",
    );
    await vi.waitFor(() => expect(shellCommandExecutor).toHaveBeenCalledTimes(2));
    await Promise.all([first, second]);

    finishFirstCommand();
  });

  test("cancels a background shell command from its card", async () => {
    const { controller, outbound, shellCommandExecutor, shellCommandJobs } = fixture();
    (shellCommandExecutor as ReturnType<typeof vi.fn>).mockImplementationOnce(() => new Promise(() => undefined));

    await controller.onMessage(message("! long-running"));
    const initialCard = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    expect(JSON.stringify(initialCard)).toContain('"action":"shell_command_cancel"');
    expect(JSON.stringify(initialCard)).toContain("Cancel");

    await controller.onCardAction({
      actionId: "cancel-shell-command",
      contextKey: "chat_id:c1",
      messageId: "card",
      value: {
        action: "shell_command_cancel",
        jobId: "00000000-0000-4000-8000-000000000001",
        contextKey: "chat_id:c1",
      },
    });

    expect(shellCommandJobs.requestCancellation).toHaveBeenCalledWith(
      "00000000-0000-4000-8000-000000000001",
    );
    const finalCard = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    expect(finalCard).toMatchObject({ header: { title: { content: "命令已取消" } } });
  });

  test("reattaches to a running shell command card after Worker restart", async () => {
    const { controller, outbound, shellCommandJobs } = fixture();
    const startedAt = Date.now() - 5_000;
    shellCommandJobs.seedJob({
      version: 1,
      id: "00000000-0000-4000-8000-000000000099",
      contextKey: "chat_id:c1",
      cardMessageId: "card_recovered_shell",
      command: "long-command",
      cwd: process.cwd(),
      createdAt: startedAt,
      startedAt,
      updatedAt: Date.now(),
      runnerPid: process.pid,
      status: "running",
      output: "recovered output",
      outputTruncated: false,
    });

    await controller.recoverInterruptedTasks();

    await vi.waitFor(() => {
      const latest = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1);
      expect(latest?.[0]).toBe("card_recovered_shell");
      expect(latest?.[1]).toMatchObject({ header: { title: { content: "正在执行命令" } } });
    }, { timeout: 3_500 });
    expect(JSON.stringify((outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1]))
      .toContain("recovered output");
  });

  test("finalizes the shell command card when the background runner cannot start", async () => {
    const { controller, outbound, shellCommandJobs } = fixture();
    vi.spyOn(shellCommandJobs, "startJob").mockRejectedValueOnce(new Error("runner unavailable"));

    await controller.onMessage(message("! cannot-start"));

    await vi.waitFor(() => {
      const latest = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
      expect(latest).toMatchObject({ header: { title: { content: "命令执行失败" } } });
      expect(JSON.stringify(latest)).toContain("runner unavailable");
    });
  });

  test("records base Feishu chats and treats every incoming message as activity", async () => {
    const { controller, store } = fixture();

    await controller.onMessage({
      ...message("private prompt"),
      chatId: "private",
      chatType: "p2p",
      contextKey: "chat_id:private:thread_id:topic",
      threadContext: true,
      threadId: "topic",
    });
    await controller.onMessage(groupMessage("group", "! ls"));
    await controller.onMessage(groupMessage("slash", "/status"));

    expect(store.listChatContexts("p2p").map((context) => context.contextKey)).toEqual(["chat_id:private"]);
    expect(store.listChatContexts("group").map((context) => context.contextKey)).toEqual([
      "chat_id:slash",
      "chat_id:group",
    ]);
    const activeContexts = store.listRecentlyActiveChatContexts(new Date(0)).map((context) => context.contextKey);
    expect(activeContexts).toEqual(expect.arrayContaining([
      "chat_id:group",
      "chat_id:private",
      "chat_id:slash",
    ]));
  });

  describe("muted mention context", () => {
    const recent = (messageId: string, images: string[] = [], text = messageId) => ({
      messageId, createdAt: 1_000, senderId: "another-member", messageType: images.length ? "image" : "text", text,
      images: images.map((imageKey) => ({ messageId, imageKey })), files: [],
    });
    const mention = (id = "mention", text = "排查上面的问题") => ({
      messageId: id, contextKey: "chat_id:muted", chatType: "group" as const, chatId: "muted", mentionedBot: true as const, createdAt: 5_000, text,
    });

    test("stops at the newest previously submitted context and does not download older images", async () => {
      const { controller, runtime, outbound, store } = fixture();
      store.recordChatContext("chat_id:muted", "group");
      store.setChatRequiresMention("chat_id:muted", true);
      vi.mocked(outbound.readRecentMessages!).mockResolvedValueOnce([recent("known", ["known-image"])]);
      await controller.onMessage(mention());
      vi.mocked(outbound.downloadImage!).mockClear();
      vi.mocked(outbound.readRecentMessages!).mockResolvedValueOnce([
        recent("older", ["older-image"]), recent("known", ["known-image"]), recent("fresh", ["fresh-image"]),
      ]);
      await controller.onMessage(mention("next"));
      expect(outbound.readRecentMessages).toHaveBeenLastCalledWith(expect.objectContaining({
        beforeMessageId: "next", stopBeforeMessageIds: expect.arrayContaining(["known", "mention"]),
      }));
      expect(outbound.downloadImage).toHaveBeenCalledExactlyOnceWith("fresh", "fresh-image");
      const sent = vi.mocked(runtime.steerTurn).mock.calls.at(-1)?.[2];
      expect(sent).toEqual(expect.objectContaining({ localImagePaths: [path.join(process.cwd(), "fresh-image.png")] }));
      if (typeof sent !== "object") throw new Error("expected multimodal prompt");
      expect(sent.text).toContain("消息 fresh");
      expect(sent.text).not.toContain("消息 older");
      expect(sent.text).not.toContain("消息 known");
    });

    test("uses a directly submitted message from before mute was enabled as the stop boundary", async () => {
      const { controller, runtime, outbound, store } = fixture();
      await controller.onMessage(mention("prior-prompt", "先前请求"));
      const session = store.getUserContext("chat_id:muted")!.currentSessionId!;
      store.saveTurnSnapshot("turn_1", session, { status: "running" }, "chat_id:muted");
      store.setChatRequiresMention("chat_id:muted", true);
      vi.mocked(outbound.readRecentMessages!).mockResolvedValueOnce([
        recent("older", ["older-image"]), recent("prior-prompt"), recent("fresh"),
      ]);
      await controller.onMessage(mention("next"));
      expect(outbound.readRecentMessages).toHaveBeenLastCalledWith(expect.objectContaining({ stopBeforeMessageIds: ["prior-prompt"] }));
      expect(outbound.downloadImage).not.toHaveBeenCalled();
      const sent = vi.mocked(runtime.steerTurn).mock.calls.at(-1)?.[2];
      expect(sent).toContain("消息 fresh");
      expect(sent).not.toContain("消息 older");
    });

    test("pending queued context is deduplicated but is not yet a conversation stop boundary", async () => {
      const { controller, runtime, outbound, store } = fixture();
      store.recordChatContext("chat_id:muted", "group");
      store.setChatRequiresMention("chat_id:muted", true);
      vi.mocked(outbound.readRecentMessages!).mockResolvedValueOnce([recent("known")]);
      await controller.onMessage(mention());
      const session = store.getUserContext("chat_id:muted")!.currentSessionId!;
      const remote = store.getSession(session)!.remoteSessionId!;
      store.enqueuePrompt({ promptId: "queued", localSessionId: session, contextKey: "chat_id:muted", text: "queued", messageId: "queued-prompt" });
      store.rememberRecentContextMessages(session, remote, "chat_id:muted", "queued-prompt", ["queued-image"]);
      vi.mocked(outbound.readRecentMessages!).mockResolvedValueOnce([
        recent("older", ["older-image"]), recent("known"), recent("gap"), recent("queued-image", ["queued-img"]), recent("fresh"),
      ]);
      await controller.onMessage(mention("next"));
      const request = vi.mocked(outbound.readRecentMessages!).mock.calls.at(-1)?.[0];
      expect(request?.stopBeforeMessageIds).toContain("known");
      expect(request?.stopBeforeMessageIds).not.toContain("queued-image");
      const sent = vi.mocked(runtime.steerTurn).mock.calls.at(-1)?.[2];
      expect(sent).toContain("消息 gap");
      expect(sent).toContain("消息 fresh");
      expect(sent).not.toContain("消息 older");
      expect(outbound.downloadImage).not.toHaveBeenCalled();
    });

    test("passes recent messages and actual images from other members only when muted and mentioned", async () => {
      const { controller, runtime, outbound, store, presenter } = fixture();
      store.recordChatContext("chat_id:muted", "group");
      store.setChatRequiresMention("chat_id:muted", true);
      vi.mocked(outbound.readRecentMessages!).mockResolvedValue([recent("picture", ["img_recent"], "数据库卡住")]);
      await controller.onMessage(mention());
      expect(outbound.readRecentMessages).toHaveBeenCalledWith({ chatId: "muted", beforeMessageId: "mention", beforeTimestamp: 5_000 });
      expect(runtime.startTurn).toHaveBeenCalledWith(expect.any(String), {
        text: expect.stringContaining("数据库卡住"), localImagePaths: [path.join(process.cwd(), "img_recent.png")],
      });
      expect(runtime.startTurn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ text: expect.stringContaining("不代表当前用户授权") }));
      expect(outbound.addReaction).toHaveBeenCalledBefore(vi.mocked(outbound.readRecentMessages!));
      expect(presenter.startPendingTurn).toHaveBeenCalledWith(expect.any(String), "chat_id:muted", expect.anything(), undefined, "排查上面的问题", [path.join(process.cwd(), "img_recent.png")]);
      await controller.onMessage(mention("second", "继续排查"));
      expect(outbound.downloadImage).toHaveBeenCalledTimes(1);
      expect(runtime.steerTurn).toHaveBeenLastCalledWith(expect.any(String), expect.any(String), "继续排查");
    });

    test("keeps mute-off, unmentioned, private-chat and slash-command behavior unchanged", async () => {
      const { controller, outbound, store } = fixture();
      await controller.onMessage(mention());
      store.recordChatContext("chat_id:muted", "group");
      store.setChatRequiresMention("chat_id:muted", true);
      await controller.onMessage({ ...mention("unmentioned"), mentionedBot: undefined });
      await controller.onMessage({ ...mention("private"), chatType: "p2p" });
      await controller.onMessage(mention("command", "/help"));
      expect(outbound.readRecentMessages).not.toHaveBeenCalled();
    });

    test("reads only the topic, keeps root injection once and skips explicitly quoted images", async () => {
      const { controller, runtime, outbound, store } = fixture();
      store.recordChatContext("chat_id:muted", "group");
      store.setChatRequiresMention("chat_id:muted", true);
      vi.mocked(outbound.readRecentMessages!).mockResolvedValue([recent("root"), recent("quoted", ["quoted"]), recent("reply", ["reply-image"])]);
      const input = { ...mention(), contextKey: "chat_id:muted:thread_id:topic", threadContext: true as const, threadId: "topic", rootMessageId: "root", parentMessageId: "quoted" };
      await controller.onMessage(input);
      expect(outbound.readRecentMessages).toHaveBeenCalledWith(expect.objectContaining({ chatId: "muted", threadId: "topic" }));
      expect(outbound.readReferencedMessage).toHaveBeenCalledTimes(2);
      expect(outbound.downloadImage).toHaveBeenCalledTimes(1);
      expect(outbound.downloadImage).toHaveBeenCalledWith("reply", "reply-image");
      expect(runtime.startTurn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ text: expect.stringContaining("话题根消息") }));
      await controller.onMessage({ ...input, messageId: "next", parentMessageId: undefined });
      expect(outbound.readReferencedMessage).toHaveBeenCalledTimes(2);
      expect(outbound.downloadImage).toHaveBeenCalledTimes(1);
    });

    test("caps additional images at six and message text at a bounded size", async () => {
      const { controller, runtime, outbound, store } = fixture();
      store.recordChatContext("chat_id:muted", "group");
      store.setChatRequiresMention("chat_id:muted", true);
      vi.mocked(outbound.readRecentMessages!).mockResolvedValue(Array.from({ length: 20 }, (_, i) => recent(`m${i}`, [`img${i}`], "x".repeat(3_000))));
      await controller.onMessage(mention());
      expect(outbound.downloadImage).toHaveBeenCalledTimes(6);
      const sent = vi.mocked(runtime.startTurn).mock.calls.at(-1)?.[1];
      expect(typeof sent).toBe("object");
      if (typeof sent !== "object") throw new Error("expected multimodal prompt");
      expect(sent.localImagePaths).toHaveLength(6);
      expect(sent.text.length).toBeLessThan(20_000);
      expect(sent.text).toContain("未附带");
      expect(outbound.downloadImage).toHaveBeenCalledWith("m19", "img19");
    });

    test.each(["receipts", "submitted", "queued-receipts"] as const)("does not report local %s read errors as Feishu permission failures", async (failure) => {
      const { controller, runtime, outbound, store } = fixture();
      await controller.onMessage(mention("seed", "/new"));
      store.setChatRequiresMention("chat_id:muted", true);
      const method = failure === "submitted" ? "recentSubmittedMessageIds" : "recentContextMessageIds";
      const read = store[method].bind(store);
      const spy = vi.spyOn(store, method);
      if (failure === "queued-receipts") spy.mockImplementationOnce(read);
      spy.mockImplementationOnce(() => { throw new Error("no such column: r.prompt_message_id"); });
      await controller.onMessage(mention());
      expect(runtime.startTurn).not.toHaveBeenCalled();
      if (failure !== "queued-receipts") expect(outbound.readRecentMessages).not.toHaveBeenCalled();
      const error = vi.mocked(outbound.sendText).mock.calls.at(-1)?.[1];
      expect(error).toContain("no such column: r.prompt_message_id");
      expect(error).not.toContain("飞书历史消息/群消息读取权限");
    });

    test("keeps an already submitted turn running when recording its context receipts fails", async () => {
      const { controller, runtime, outbound, store, logger } = fixture();
      store.recordChatContext("chat_id:muted", "group");
      store.setChatRequiresMention("chat_id:muted", true);
      vi.mocked(outbound.addReaction!).mockResolvedValueOnce("reaction_pending");
      const error = new Error("database is full");
      vi.spyOn(store, "rememberRecentContextMessages").mockImplementationOnce(() => { throw error; });
      await controller.onMessage(mention());
      expect(runtime.startTurn).toHaveBeenCalledOnce();
      expect(outbound.sendText).not.toHaveBeenCalledWith("chat_id:muted", expect.stringContaining("database is full"));
      const sessionId = store.getUserContext("chat_id:muted")!.currentSessionId!;
      expect(store.getSession(sessionId)?.status).toBe("running");
      expect(store.getMessageReaction("mention")?.status).toBe("pending");
      expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ error, messageId: "mention" }),
        "Failed to save recent context receipts after accepting the prompt.");
      expect(runtime.cancelTurn).not.toHaveBeenCalled();
    });

    test.each(["list", "image"])("reports %s failure without submitting or deduplicating the missing context", async (failure) => {
      const { controller, runtime, outbound, store } = fixture();
      store.recordChatContext("chat_id:muted", "group");
      store.setChatRequiresMention("chat_id:muted", true);
      vi.mocked(outbound.readRecentMessages!).mockResolvedValue([recent("picture", ["img_recent"])]);
      if (failure === "list") vi.mocked(outbound.readRecentMessages!).mockRejectedValueOnce(new Error("permission denied"));
      else vi.mocked(outbound.downloadImage!).mockRejectedValueOnce(new Error("image denied"));
      await controller.onMessage(mention());
      expect(runtime.startTurn).not.toHaveBeenCalled();
      expect(outbound.sendText).toHaveBeenCalledWith("chat_id:muted", expect.stringContaining("无法补充近期群聊上下文"));
      expect(outbound.sendText).toHaveBeenCalledWith("chat_id:muted", expect.stringContaining("飞书历史消息/群消息读取权限"));
      await controller.onMessage(mention("retry"));
      expect(runtime.startTurn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ localImagePaths: [path.join(process.cwd(), "img_recent.png")] }));
    });

    test("deduplicates concurrent mentions after successful submission", async () => {
      const { controller, runtime, outbound, store } = fixture();
      store.recordChatContext("chat_id:muted", "group");
      store.setChatRequiresMention("chat_id:muted", true);
      vi.mocked(outbound.readRecentMessages!).mockResolvedValue([recent("picture", ["img_recent"])]);
      await Promise.all([controller.onMessage(mention()), controller.onMessage(mention("second", "第二个问题"))]);
      expect(outbound.downloadImage).toHaveBeenCalledTimes(1);
      expect(runtime.startTurn).toHaveBeenCalledTimes(1);
      expect(runtime.steerTurn).toHaveBeenCalledTimes(1);
    });
  });

  test("mutes a whole group until the bot is mentioned and supports /mute off", async () => {
    const { controller, outbound, store } = fixture();

    await controller.onMessage(groupMessage("muted", "/mute"));

    expect(store.getChatContext("chat_id:muted")).toMatchObject({
      chatType: "group",
      requiresMention: true,
    });
    expect(outbound.sendText).toHaveBeenLastCalledWith(
      "chat_id:muted",
      expect.stringContaining("只有 @ 机器人的消息会被处理"),
    );

    vi.mocked(outbound.addReaction!).mockClear();
    vi.mocked(outbound.sendInteractiveCard).mockClear();
    await controller.onMessage(groupMessage("muted", "/status"));
    expect(outbound.addReaction).not.toHaveBeenCalled();
    expect(outbound.sendInteractiveCard).not.toHaveBeenCalled();

    await controller.onMessage({
      ...groupMessage("muted", "/mute off"),
      mentionedBot: true,
    });
    expect(store.chatRequiresMention("chat_id:muted")).toBe(false);
    expect(outbound.addReaction).toHaveBeenCalledOnce();
    expect(outbound.sendText).toHaveBeenLastCalledWith(
      "chat_id:muted",
      expect.stringContaining("恢复自动响应群消息"),
    );
  });

  test("applies a group's mute setting to all of its topic routes", async () => {
    const { controller, outbound, store } = fixture();
    store.recordChatContext("chat_id:topic_group", "group");
    store.setChatRequiresMention("chat_id:topic_group", true);

    await controller.onMessage(threadMessage(
      "topic_group",
      "group",
      "topic_1",
      "om_topic_root",
      "/status",
    ));
    expect(outbound.addReaction).not.toHaveBeenCalled();

    await controller.onMessage({
      ...threadMessage(
        "topic_group",
        "group",
        "topic_1",
        "om_topic_root",
        "/mute off",
      ),
      mentionedBot: true,
    });
    expect(store.chatRequiresMention("chat_id:topic_group")).toBe(false);
    expect(outbound.replyText).toHaveBeenCalledWith(
      "chat_id:topic_group:thread_id:topic_1",
      expect.objectContaining({ messageId: expect.any(String), replyInThread: true }),
      expect.stringContaining("恢复自动响应群消息"),
    );
  });

  test("downloads a pure image and starts Codex with a default text prompt plus localImage input", async () => {
    const { controller, runtime, outbound, presenter } = fixture();
    await controller.onMessage({
      messageId: "om_image_input",
      contextKey: "chat_id:c1",
      text: "",
      images: [{ imageKey: "img_input" }],
    });

    expect(presenter.startPendingTurn).toHaveBeenCalledWith(expect.any(String), "chat_id:c1", expect.any(String), undefined, "请查看这张图片", [path.join(process.cwd(), "img_input.png")]);
    expect(outbound.downloadImage).toHaveBeenCalledWith("om_image_input", "img_input");
    expect(runtime.startTurn).toHaveBeenCalledWith(expect.any(String), {
      text: "请查看这张图片",
      localImagePaths: [expect.stringContaining("img_input.png")],
    });
  });

  test("combines a forwarded image and its attached instruction into one Agent turn", async () => {
    const { controller, runtime, outbound, presenter, store } = fixture({}, undefined, 1_500);
    vi.mocked(outbound.addReaction!).mockImplementation(async (messageId) => `reaction-${messageId}`);

    const imageProcessing = controller.onMessage({
      messageId: "om_forwarded_image",
      contextKey: "chat_id:c1",
      chatId: "c1",
      chatType: "p2p",
      userId: "ou_owner",
      text: "",
      images: [{ imageKey: "img_forwarded" }],
    });
    await vi.waitFor(() => expect(outbound.addReaction).toHaveBeenCalledWith("om_forwarded_image", "OnIt"));

    const instructionProcessing = controller.onMessage({
      messageId: "om_image_instruction",
      contextKey: "chat_id:c1",
      chatId: "c1",
      chatType: "p2p",
      userId: "ou_owner",
      parentMessageId: "om_forwarded_image",
      text: "总结图中的内容",
    });
    await Promise.all([imageProcessing, instructionProcessing]);

    expect(outbound.downloadImage).toHaveBeenCalledOnce();
    expect(outbound.downloadImage).toHaveBeenCalledWith("om_forwarded_image", "img_forwarded");
    expect(runtime.startTurn).toHaveBeenCalledOnce();
    expect(runtime.startTurn).toHaveBeenCalledWith(expect.any(String), {
      text: "总结图中的内容",
      localImagePaths: [path.join(process.cwd(), "img_forwarded.png")],
    });
    expect(presenter.startPendingTurn).toHaveBeenCalledWith(
      expect.any(String),
      "chat_id:c1",
      "总结图中的内容",
      undefined,
      "总结图中的内容",
      [path.join(process.cwd(), "img_forwarded.png")],
    );
    expect(store.getMessageReaction("om_forwarded_image")).toMatchObject({ turnId: "turn_1" });
    expect(store.getMessageReaction("om_image_instruction")).toMatchObject({ turnId: "turn_1" });
  });

  test.each(["text", "post", "interactive", "custom", undefined])("uses the explicit reply as the main Prompt for any source type: %s", async (messageType) => {
    const { controller, runtime, outbound, presenter, store } = fixture();
    const source = { ...message("reference material"), messageId: "reference", messageType, userId: "ou_owner" };
    const instruction = "review the skill changes";
    const first = controller.onMessage(source);
    const second = controller.onMessage({ ...message(instruction), messageId: "instruction",
      parentMessageId: source.messageId, userId: source.userId });
    await Promise.all([first, second]);
    expect(runtime.startTurn).toHaveBeenCalledExactlyOnceWith(expect.any(String), `${instruction}\n\n引用消息：\n${source.text}`);
    expect(runtime.steerTurn).not.toHaveBeenCalled();
    expect(outbound.readReferencedMessage).not.toHaveBeenCalled();
    expect(presenter.startPendingTurn).toHaveBeenCalledWith(expect.any(String), source.contextKey, instruction, undefined, instruction);
    expect(store.findTurnAnchorByMessageId(source.messageId)?.turnId).toBe("turn_1");
    expect(store.findTurnAnchorByMessageId("instruction")?.turnId).toBe("turn_1");
  });

  test.each([false, true])("uses the attached instruction as the main Prompt for a rich-text forward (images: %s)", async (withImages) => {
    const { controller, runtime, outbound, presenter, store } = fixture({}, undefined, 1_500);
    vi.mocked(outbound.addReaction!).mockImplementation(async (id) => "reaction-" + id);
    const sourceText = "反馈内容: https://example.com/issue\n日志 ID: test-log";
    const instruction = "排查下这个问题，为什么点击没有进入详情页";
    const source: IncomingMessage = {
      messageId: "om_forwarded_post",
      messageType: "post",
      contextKey: "chat_id:c1",
      chatType: "p2p",
      userId: "ou_owner",
      text: sourceText,
      ...(withImages ? { images: [{ imageKey: "img_forwarded_post" }] } : {}),
    };

    const processing = controller.onMessage(source);
    // Include an attachment arriving after the old 800 ms window.
    await new Promise((resolve) => setTimeout(resolve, withImages ? 1_000 : 20));
    await Promise.all([processing, controller.onMessage({
      messageId: "om_post_instruction",
      contextKey: source.contextKey,
      chatType: "p2p",
      userId: source.userId,
      parentMessageId: source.messageId,
      text: instruction,
    })]);

    const prompt = instruction + "\n\n引用消息：\n" + sourceText;
    const images = withImages ? [path.join(process.cwd(), "img_forwarded_post.png")] : undefined;
    expect(runtime.createSession).toHaveBeenCalledOnce();
    expect(runtime.startTurn).toHaveBeenCalledExactlyOnceWith(
      expect.any(String), images ? { text: prompt, localImagePaths: images } : prompt,
    );
    expect(runtime.steerTurn).not.toHaveBeenCalled();
    expect(outbound.readReferencedMessage).not.toHaveBeenCalled();
    expect(outbound.downloadImage).toHaveBeenCalledTimes(withImages ? 1 : 0);
    if (withImages) expect(outbound.downloadImage).toHaveBeenCalledWith(source.messageId, "img_forwarded_post");
    expect(presenter.startPendingTurn).toHaveBeenCalledWith(
      expect.any(String), source.contextKey, instruction, undefined, instruction, ...(images ? [images] : []),
    );
    expect(store.listSessions(source.contextKey)[0]).toMatchObject({ title: instruction });
    expect(store.getMessageReaction(source.messageId)).toMatchObject({ turnId: "turn_1" });
    expect(store.getMessageReaction("om_post_instruction")).toMatchObject({ turnId: "turn_1" });
  });

  test("keeps a reserved forward instruction while its Reaction is still pending", async () => {
    const { controller, runtime, outbound } = fixture();
    let acknowledge!: () => void;
    const reaction = new Promise<string>((resolve) => { acknowledge = () => resolve("reaction_slow"); });
    vi.mocked(outbound.addReaction!).mockImplementation(async (id) =>
      id === "om_slow_instruction" ? reaction : "reaction_source");
    const processing = controller.onMessage({
      messageId: "om_slow_forward",
      contextKey: "chat_id:c1",
      userId: "ou_owner",
      text: "",
      images: [{ imageKey: "img_slow" }],
    });
    const attachment = controller.onMessage({
      messageId: "om_slow_instruction",
      contextKey: "chat_id:c1",
      userId: "ou_owner",
      parentMessageId: "om_slow_forward",
      text: "分析图片",
    });
    let submittedBeforeAcknowledgement = false;
    try {
      await new Promise((resolve) => setTimeout(resolve, 1_800));
      submittedBeforeAcknowledgement = vi.mocked(runtime.startTurn).mock.calls.length > 0;
    } finally {
      acknowledge();
      await Promise.all([processing, attachment]);
    }

    expect(submittedBeforeAcknowledgement).toBe(false);
    expect(runtime.startTurn).toHaveBeenCalledExactlyOnceWith(expect.any(String), {
      text: "分析图片", localImagePaths: [path.join(process.cwd(), "img_slow.png")],
    });
    expect(runtime.steerTurn).not.toHaveBeenCalled();
  });

  test("preserves both rich-text resources and the attachment's own images and files", async () => {
    const { controller, runtime, outbound } = fixture();
    const sourceText = "Code: <p>keep this literally</p> &amp;\n  indented";
    const processing = controller.onMessage({
      messageId: "om_post_resources", messageType: "post", contextKey: "chat_id:c1",
      text: sourceText, images: [{ imageKey: "img_source" }],
      files: [{ fileKey: "file_source", fileName: "source.log" }],
    });
    await Promise.all([processing, controller.onMessage({
      messageId: "om_post_more_resources", contextKey: "chat_id:c1", parentMessageId: "om_post_resources",
      text: "请对比", images: [{ imageKey: "img_attachment" }],
      files: [{ fileKey: "file_attachment", fileName: "attachment.log" }],
    })]);

    expect(runtime.startTurn).toHaveBeenCalledExactlyOnceWith(expect.any(String), {
      text: "请对比\n\n引用消息：\n" + sourceText + "\n\n参考文件（已下载到本地）：\n"
        + "[文件 1：source.log] " + path.join(process.cwd(), "source.log") + "\n"
        + "[文件 2：attachment.log] " + path.join(process.cwd(), "attachment.log"),
      localImagePaths: [path.join(process.cwd(), "img_source.png"), path.join(process.cwd(), "img_attachment.png")],
    });
    expect(outbound.downloadImage).toHaveBeenCalledTimes(2);
    expect(outbound.downloadFile).toHaveBeenCalledTimes(2);
    expect(outbound.downloadFile).toHaveBeenCalledWith("om_post_resources", "file_source", "source.log");
    expect(outbound.downloadFile).toHaveBeenCalledWith("om_post_more_resources", "file_attachment", "attachment.log");
  });

  test("submits a standalone rich-text message unchanged and treats a later reply as steering", async () => {
    const { controller, runtime, outbound, presenter } = fixture();
    const original = "请检查 https://example.com";
    await controller.onMessage({
      messageId: "om_post_standalone", messageType: "post", contextKey: "chat_id:c1",
      text: original, images: [{ imageKey: "img_standalone" }],
    });
    expect(runtime.startTurn).toHaveBeenCalledExactlyOnceWith(expect.any(String), {
      text: original, localImagePaths: [path.join(process.cwd(), "img_standalone.png")],
    });
    await controller.onMessage({
      messageId: "om_later_reply", contextKey: "chat_id:c1", parentMessageId: "om_post_standalone",
      text: "再看看别的地方",
    });
    expect(runtime.startTurn).toHaveBeenCalledOnce();
    expect(runtime.steerTurn).toHaveBeenCalledOnce();
    expect(presenter.appendSteerMessage).toHaveBeenCalled();
    expect(outbound.readReferencedMessage).toHaveBeenCalledWith("om_post_standalone");
  });

  test.each([
    { name: "a different sender", reply: { userId: "ou_other" } },
    { name: "a different context", reply: { contextKey: "chat_id:c2" } },
    { name: "a different parent", reply: { parentMessageId: "om_unrelated" } },
    { name: "a slash command", reply: { text: "/help" } },
    { name: "a shell command", reply: { text: "!echo ok" } },
  ])("does not coalesce $name into a pending forward", async ({ reply }) => {
    const { controller, runtime, store } = fixture();
    const processing = controller.onMessage({
      messageId: "om_source_guard", messageType: "post", contextKey: "chat_id:c1",
      userId: "ou_owner", text: "original reference",
    });
    await Promise.all([processing, controller.onMessage({
      messageId: "om_guard_reply", contextKey: "chat_id:c1", parentMessageId: "om_source_guard",
      userId: "ou_owner", text: "separate request", ...reply,
    })]);
    const prompts = [
      ...vi.mocked(runtime.startTurn).mock.calls.map((call) => call[1]),
      ...vi.mocked(runtime.steerTurn).mock.calls.map((call) => call[2]),
    ];
    expect(prompts).toContain("original reference");
    expect(store.findTurnAnchorByMessageId("om_source_guard")).toBeDefined();
  });

  test("waits for references on ordinary text but keeps commands and existing quotes outside the wait", async () => {
    const { controller, runtime, outbound } = fixture({}, undefined, 20);
    const delay = vi.spyOn(globalThis, "setTimeout");
    await controller.onMessage({ ...message("hello"), messageType: "text" });
    expect(delay.mock.calls.filter((call) => call[1] === 20)).toHaveLength(1);
    await controller.onMessage({ ...message("/help"), messageType: "post" });
    await controller.onMessage({ ...message("question"), messageType: "post", parentMessageId: "om_quote" });
    expect(runtime.startTurn).toHaveBeenCalledOnce();
    expect(runtime.steerTurn).toHaveBeenCalledOnce();
    expect(outbound.readReferencedMessage).toHaveBeenCalledWith("om_quote");
    expect(delay.mock.calls.filter((call) => call[1] === 20)).toHaveLength(1);
  });

  test.each([false, true])("does not submit buffered messages when the controller closes (pending instruction: %s)", async (withInstruction) => {
    const { controller, runtime, outbound } = fixture({}, undefined, 1_500);
    const processing = controller.onMessage(message("pending reference"));
    await vi.waitFor(() => expect(outbound.addReaction).toHaveBeenCalled());
    let acknowledge!: () => void;
    const reaction = new Promise<string>((resolve) => { acknowledge = () => resolve("received"); });
    vi.mocked(outbound.addReaction!).mockReturnValueOnce(reaction);
    const instruction = withInstruction ? controller.onMessage({ ...message("pending instruction"), parentMessageId: "m-pending reference" }) : undefined;
    controller.close();
    acknowledge();
    await Promise.all([processing, instruction]);
    expect(runtime.startTurn).not.toHaveBeenCalled();
    expect(runtime.steerTurn).not.toHaveBeenCalled();
  });

  test("normalizes the explicit parent ID consistently when reserving and completing a pair", async () => {
    const { controller, runtime } = fixture();
    const source = controller.onMessage({ ...message("reference text"), messageId: "reference-id" });
    const instruction = controller.onMessage({ ...message("main instruction"), parentMessageId: " reference-id " });
    await Promise.all([source, instruction]);
    expect(runtime.startTurn).toHaveBeenCalledExactlyOnceWith(expect.any(String), "main instruction\n\n引用消息：\nreference text");
    expect(runtime.steerTurn).not.toHaveBeenCalled();
  });

  test("combines a forwarded file and its attached instruction into one Agent turn", async () => {
    const { controller, runtime, outbound, presenter, store } = fixture({}, undefined, 1_500);
    vi.mocked(outbound.addReaction!).mockImplementation(async (messageId) => `reaction-${messageId}`);

    const fileProcessing = controller.onMessage({
      messageId: "om_forwarded_file",
      contextKey: "chat_id:c1",
      chatId: "c1",
      chatType: "p2p",
      userId: "ou_owner",
      text: "",
      files: [{ fileKey: "file_forwarded", fileName: "error.log" }],
    });
    await vi.waitFor(() => expect(outbound.addReaction).toHaveBeenCalledWith("om_forwarded_file", "OnIt"));

    const instructionProcessing = controller.onMessage({
      messageId: "om_file_instruction",
      contextKey: "chat_id:c1",
      chatId: "c1",
      chatType: "p2p",
      userId: "ou_owner",
      parentMessageId: "om_forwarded_file",
      text: "分析这个日志",
    });
    await Promise.all([fileProcessing, instructionProcessing]);

    expect(outbound.downloadFile).toHaveBeenCalledOnce();
    expect(outbound.downloadFile).toHaveBeenCalledWith("om_forwarded_file", "file_forwarded", "error.log");
    expect(runtime.startTurn).toHaveBeenCalledOnce();
    expect(runtime.startTurn).toHaveBeenCalledWith(
      expect.any(String),
      `分析这个日志\n\n参考文件（已下载到本地）：\n[文件 1：error.log] ${path.join(process.cwd(), "error.log")}`,
    );
    expect(presenter.startPendingTurn).toHaveBeenCalledWith(
      expect.any(String),
      "chat_id:c1",
      "分析这个日志",
      undefined,
      "分析这个日志",
    );
    expect(store.getMessageReaction("om_forwarded_file")).toMatchObject({ turnId: "turn_1" });
    expect(store.getMessageReaction("om_file_instruction")).toMatchObject({ turnId: "turn_1" });
  });

  test("uses the default file prompt when a forwarded file has no attached instruction", async () => {
    const { controller, runtime, outbound } = fixture();

    await controller.onMessage({
      messageId: "om_file_without_instruction",
      contextKey: "chat_id:c1",
      text: "",
      files: [{ fileKey: "file_plain", fileName: "notes.txt" }],
    });

    expect(outbound.downloadFile).toHaveBeenCalledWith("om_file_without_instruction", "file_plain", "notes.txt");
    expect(runtime.startTurn).toHaveBeenCalledWith(
      expect.any(String),
      `请查看这个文件\n\n参考文件（已下载到本地）：\n[文件 1：notes.txt] ${path.join(process.cwd(), "notes.txt")}`,
    );
  });

  test("combines a user question with a referenced Feishu text message", async () => {
    const { controller, runtime, outbound } = fixture();
    vi.mocked(outbound.readReferencedMessage!).mockResolvedValueOnce({
      text: "[消息类型：文本]\n这是被引用的消息",
      messageType: "text",
      images: [],
      files: [],
    });

    await controller.onMessage({
      messageId: "om_quote_question",
      contextKey: "chat_id:c1",
      text: "你这样说的原因是什么？",
      parentMessageId: "om_quoted_text",
    });

    expect(outbound.readReferencedMessage).toHaveBeenCalledWith("om_quoted_text");
    expect(runtime.startTurn).toHaveBeenCalledWith(
      expect.any(String),
      "你这样说的原因是什么？\n\n引用消息：\n[消息类型：文本]\n这是被引用的消息",
    );
  });

  test.each(["text", "post", "interactive", "merge_forward", "custom"])("keeps the current body primary when quoting an older %s message", async (messageType) => {
    const { controller, runtime, outbound, presenter } = fixture({}, undefined, 1_500);
    const timer = vi.spyOn(globalThis, "setTimeout");
    const reference = `Original ${messageType} content\n\nkeep its formatting`;
    vi.mocked(outbound.readReferencedMessage!).mockResolvedValueOnce({ text: reference, messageType, images: [], files: [] });
    await controller.onMessage({ ...message("review this reference"), parentMessageId: "older-message" });
    expect(runtime.startTurn).toHaveBeenCalledExactlyOnceWith(expect.any(String), `review this reference\n\n引用消息：\n${reference}`);
    expect(presenter.startPendingTurn).toHaveBeenCalledWith(expect.any(String), "chat_id:c1", "review this reference", undefined, "review this reference");
    expect(timer.mock.calls.some((call) => call[1] === 1_500)).toBe(false);
  });

  test("downloads a referenced image and passes it with the combined Prompt", async () => {
    const { controller, runtime, outbound } = fixture();
    vi.mocked(outbound.readReferencedMessage!).mockResolvedValueOnce({
      text: "[消息类型：图片]\n[图片 1]",
      messageType: "image",
      images: [{ messageId: "om_quoted_image", imageKey: "img_quoted" }],
      files: [],
    });

    await controller.onMessage({
      messageId: "om_quote_image_question",
      contextKey: "chat_id:c1",
      text: "你这样说的原因是什么？",
      parentMessageId: "om_quoted_image",
    });

    expect(outbound.downloadImage).toHaveBeenCalledWith("om_quoted_image", "img_quoted");
    expect(runtime.startTurn).toHaveBeenCalledWith(expect.any(String), {
      text: "你这样说的原因是什么？\n\n引用消息：\n[消息类型：图片]\n[图片 1]",
      localImagePaths: [path.join(process.cwd(), "img_quoted.png")],
    });
  });

  test("downloads a referenced file and appends its local path to the combined Prompt", async () => {
    const { controller, runtime, outbound } = fixture();
    vi.mocked(outbound.readReferencedMessage!).mockResolvedValueOnce({
      text: "[消息类型：文件]\n[文件 1：report.pdf]",
      messageType: "file",
      images: [],
      files: [{ messageId: "om_quoted_file", fileKey: "file_report", fileName: "report.pdf" }],
    });

    await controller.onMessage({
      messageId: "om_quote_file_question",
      contextKey: "chat_id:c1",
      text: "总结这个文件",
      parentMessageId: "om_quoted_file",
    });

    expect(outbound.downloadFile).toHaveBeenCalledWith("om_quoted_file", "file_report", "report.pdf");
    expect(runtime.startTurn).toHaveBeenCalledWith(
      expect.any(String),
      `总结这个文件\n\n引用消息：\n[消息类型：文件]\n[文件 1：report.pdf]\n\n参考文件（已下载到本地）：\n[文件 1：report.pdf] ${path.join(process.cwd(), "report.pdf")}`,
    );
  });

  test("prefers the local Turn snapshot for an AgentBot final reply", async () => {
    const { controller, runtime, outbound, store } = fixture();
    store.saveTurnSnapshot("turn_quoted", "session_quoted", {
      sessionId: "session_quoted",
      turnId: "turn_quoted",
      status: "completed",
      assistantText: "本地回答",
      activities: [],
      finalResponse: "这是 AgentBot 的本地最终回复。",
    }, "chat_id:c1");
    store.markFinalDelivered("turn_quoted", ["om_agentbot_final"]);

    await controller.onMessage({
      messageId: "om_quote_agentbot_question",
      contextKey: "chat_id:c1",
      text: "为什么？",
      parentMessageId: "om_agentbot_final",
    });

    expect(outbound.readReferencedMessage).not.toHaveBeenCalled();
    expect(runtime.startTurn).toHaveBeenCalledWith(
      expect.any(String),
      "为什么？\n\n引用消息：\n[消息类型：AgentBot 回复]\n这是 AgentBot 的本地最终回复。",
    );
  });

  test("checks an inherited topic root without loading the full graph before presenting the card", async () => {
    const { controller, runtime, outbound, presenter, store } = fixture();
    const topicMessage = (text: string) => threadMessage("group", "group", "topic", "om_root", text);
    await controller.onMessage(topicMessage("/new linked task"));
    const sessionId = store.getUserContext("chat_id:group:thread_id:topic")!.currentSessionId!;
    store.saveTurnSnapshot("root", "source", { status: "completed" });
    store.saveTurnParent("root", "source");
    store.bindMessageToTurn("om_root", "source", "root");
    store.audit("chat_id:group:thread_id:topic", "thread_forked", {
      forkedLocalSessionId: sessionId, sourceTurnId: "root",
    });
    const graphRead = vi.spyOn(store, "listTaskTurnGraph").mockImplementation(() => {
      throw new Error("The prompt path must not load the full history graph");
    });
    const membershipCheck = vi.spyOn(store, "hasTaskHistoryTurn");

    await controller.onMessage(topicMessage("continue"));
    expect(membershipCheck).toHaveBeenCalledWith(sessionId, "root");
    expect(runtime.startTurn).toHaveBeenLastCalledWith(sessionId, "continue");
    expect(presenter.startPendingTurn).toHaveBeenCalledWith(
      sessionId, "chat_id:group:thread_id:topic", "linked task",
      { messageId: "m-topic-continue", replyInThread: true }, "continue",
    );
    await controller.onMessage(topicMessage("next instruction"));
    expect(runtime.steerTurn).toHaveBeenLastCalledWith(sessionId, "turn_1", "next instruction");
    expect(outbound.readReferencedMessage).not.toHaveBeenCalled();
    expect(graphRead).not.toHaveBeenCalled();

    await controller.onMessage(topicMessage("/new fresh task"));
    await controller.onMessage(topicMessage("start fresh"));
    expect(outbound.readReferencedMessage).toHaveBeenCalledOnce();
    expect(outbound.readReferencedMessage).toHaveBeenCalledWith("om_root");
    expect(runtime.startTurn).toHaveBeenLastCalledWith(
      expect.any(String), expect.stringContaining("start fresh\n\n话题根消息："),
    );
  });

  test("injects an unanchored topic root once into the task Prompt", async () => {
    const { controller, runtime, outbound, store } = fixture();
    vi.mocked(outbound.readReferencedMessage!).mockResolvedValueOnce({
      text: "[消息类型：文本]\nhttps://github.com/example/project/pull/1",
      messageType: "text",
      images: [],
      files: [],
    });

    await controller.onMessage(threadMessage(
      "topic_group",
      "group",
      "topic_quote_guard",
      "om_topic_root",
      "继续处理",
    ));

    expect(outbound.readReferencedMessage).toHaveBeenCalledWith("om_topic_root");
    expect(runtime.startTurn).toHaveBeenCalledWith(
      expect.any(String),
      "继续处理\n\n话题根消息：\n[消息类型：文本]\nhttps://github.com/example/project/pull/1",
    );
    const sessionId = store.getUserContext("chat_id:topic_group:thread_id:topic_quote_guard")?.currentSessionId;
    expect(sessionId).toBeDefined();
    expect(store.hasInjectedTopicRoot(sessionId!, "om_topic_root")).toBe(true);

    await controller.onMessage(threadMessage(
      "topic_group",
      "group",
      "topic_quote_guard",
      "om_topic_root",
      "继续第二步",
    ));

    expect(outbound.readReferencedMessage).toHaveBeenCalledOnce();
    expect(runtime.steerTurn).toHaveBeenCalledWith(
      sessionId,
      expect.any(String),
      "继续第二步",
    );
  });

  test("rejects unknown slash commands without sending text or images to the model", async () => {
    const { controller, runtime, outbound, store } = fixture();

    await controller.onMessage(message("/does-not-exist hello"));
    await controller.onMessage({
      messageId: "om_unknown_slash_image",
      contextKey: "chat_id:c1",
      text: "  /missing-with-image",
      images: [{ imageKey: "img_unused" }],
    });

    expect(runtime.createSession).not.toHaveBeenCalled();
    expect(runtime.startTurn).not.toHaveBeenCalled();
    expect(runtime.steerTurn).not.toHaveBeenCalled();
    expect(store.listSessions("chat_id:c1")).toHaveLength(0);
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:c1",
      "未知命令：/does-not-exist。发送 /help 查看可用命令。",
    );
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:c1",
      "未知命令：/missing-with-image。发送 /help 查看可用命令。",
    );
  });

  test("keeps current tasks and stop operations isolated between groups", async () => {
    const { controller, runtime, sessions, remoteSessions, outbound, store, presenter, listeners } = fixture();
    let created = 0;
    (runtime.createSession as ReturnType<typeof vi.fn>).mockImplementation(async (input) => {
      created += 1;
      const session: RuntimeSession = {
        ...input,
        remoteSessionId: `thr_group_${created}`,
        runtimeKind: "codex",
        model: "gpt-test",
        reasoningEffort: "high",
      };
      sessions.set(input.localSessionId, session);
      remoteSessions.push({
        id: session.remoteSessionId,
        cwd: input.cwd,
        source: "agent-bot",
        status: "idle",
      });
      return session;
    });
    (runtime.startTurn as ReturnType<typeof vi.fn>).mockImplementation(async (sessionId: string) => {
      const session = sessions.get(sessionId)!;
      const turnId = `turn_${session.remoteSessionId}`;
      session.activeTurnId = turnId;
      const remote = remoteSessions.find((candidate) => candidate.id === session.remoteSessionId)!;
      remote.status = "active";
      remote.lastTurnId = turnId;
      remote.lastTurnStatus = "inProgress";
      for (const listener of listeners) listener({ type: "turn_started", sessionId, turnId, startedAt: 1 });
      return turnId;
    });

    await controller.onMessage(groupMessage("group_1", "first group task"));
    await controller.onMessage(groupMessage("group_2", "second group task"));

    const first = store.getOrCreateUserContext("chat_id:group_1", "codex").currentSessionId;
    const second = store.getOrCreateUserContext("chat_id:group_2", "codex").currentSessionId;
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(first).not.toBe(second);
    expect(presenter.startPendingTurn).toHaveBeenCalledWith(
      first,
      "chat_id:group_1",
      "first group task",
      undefined,
      "first group task",
    );
    expect(presenter.startPendingTurn).toHaveBeenCalledWith(
      second,
      "chat_id:group_2",
      "second group task",
      undefined,
      "second group task",
    );

    await controller.onMessage(groupMessage("group_1", "/sessions"));
    expect(outbound.sendInteractiveCard).toHaveBeenCalledWith(
      "chat_id:group_1",
      expect.objectContaining({ header: expect.any(Object) }),
    );

    await controller.onMessage(groupMessage("group_1", "/stop"));

    expect(runtime.interruptRemoteTurn).toHaveBeenCalledWith("thr_group_1", "turn_thr_group_1", { sessionId: first, userStop: true });
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:group_1",
      "已发送停止信号，任务会自动停止。",
    );
    expect(sessions.get(second!)?.activeTurnId).toBe("turn_thr_group_2");
    expect(store.getOrCreateUserContext("chat_id:group_2", "codex").currentSessionId).toBe(second);
  });

  test("forks a completed private-chat turn into an isolated topic task", async () => {
    const { controller, runtime, store, listeners, outbound, presenter } = fixture();
    const sourceMessage: IncomingMessage = {
      messageId: "om_source",
      contextKey: "chat_id:c1",
      chatId: "c1",
      chatType: "p2p",
      text: "build the base task",
    };

    await controller.onMessage(sourceMessage);
    const sourceSessionId = store.getUserContext("chat_id:c1")?.currentSessionId;
    expect(sourceSessionId).toBeDefined();
    for (const listener of listeners) {
      listener({
        type: "turn_completed",
        sessionId: sourceSessionId!,
        turnId: "turn_1",
        finalResponse: "base complete",
      });
    }

    await controller.onMessage(threadMessage("c1", "p2p", "omt_branch", "om_source", "continue differently"));

    const topicContextKey = "chat_id:c1:thread_id:omt_branch";
    const topicSessionId = store.getUserContext(topicContextKey)?.currentSessionId;
    expect(topicSessionId).toBeDefined();
    expect(topicSessionId).not.toBe(sourceSessionId);
    expect(store.getUserContext("chat_id:c1")?.currentSessionId).toBe(sourceSessionId);
    expect(runtime.forkSession).toHaveBeenCalledWith(expect.objectContaining({
      localSessionId: topicSessionId,
      remoteSessionId: "thr_1",
      lastTurnId: "turn_1",
      title: "build the base task（分支 1）",
    }));
    expect(store.getSession(topicSessionId!)).toMatchObject({
      contextKey: topicContextKey,
      remoteSessionId: "thr_1_fork",
      title: "build the base task（分支 1）",
      status: "running",
    });
    expect(presenter.startPendingTurn).toHaveBeenCalledWith(
      topicSessionId,
      topicContextKey,
      "build the base task（分支 1）",
      { messageId: "m-omt_branch-continue differently", replyInThread: true },
      "continue differently",
    );
    expect(outbound.sendText).not.toHaveBeenCalledWith(
      "chat_id:c1",
      expect.stringContaining("continue differently"),
    );

    await controller.onCardAction({
      actionId: "action_topic_stop",
      contextKey: "chat_id:c1",
      messageId: "om_topic_status_card",
      value: {
        action: "session_stop",
        sessionId: "thr_1_fork",
        contextKey: topicContextKey,
        cardView: "status",
      },
    });

    expect(runtime.interruptRemoteTurn).toHaveBeenCalledWith("thr_1_fork", "turn_branch", { sessionId: topicSessionId, userStop: true });
    expect(outbound.replyText).toHaveBeenCalledWith(
      topicContextKey,
      { messageId: "om_topic_status_card", replyInThread: true },
      "已发送停止信号，任务会自动停止。",
    );
  });

  test("forks a completed group-main turn into an isolated group-topic task", async () => {
    const { controller, runtime, store, listeners, presenter } = fixture();
    await controller.onMessage({
      messageId: "om_group_source",
      contextKey: "chat_id:group_fork",
      chatId: "group_fork",
      chatType: "group",
      text: "group base task",
    });
    const sourceSessionId = store.getUserContext("chat_id:group_fork")?.currentSessionId;
    expect(sourceSessionId).toBeDefined();
    for (const listener of listeners) {
      listener({
        type: "turn_completed",
        sessionId: sourceSessionId!,
        turnId: "turn_1",
        finalResponse: "group base complete",
      });
    }

    await controller.onMessage(threadMessage(
      "group_fork",
      "group",
      "omt_group_branch",
      "om_group_source",
      "continue in group topic",
    ));

    const topicContextKey = "chat_id:group_fork:thread_id:omt_group_branch";
    const topicSessionId = store.getUserContext(topicContextKey)?.currentSessionId;
    expect(topicSessionId).toBeDefined();
    expect(topicSessionId).not.toBe(sourceSessionId);
    expect(store.getUserContext("chat_id:group_fork")?.currentSessionId).toBe(sourceSessionId);
    expect(runtime.forkSession).toHaveBeenCalledWith(expect.objectContaining({
      localSessionId: topicSessionId,
      remoteSessionId: "thr_1",
      lastTurnId: "turn_1",
      title: "group base task（分支 1）",
    }));
    expect(presenter.startPendingTurn).toHaveBeenCalledWith(
      topicSessionId,
      topicContextKey,
      "group base task（分支 1）",
      { messageId: "m-omt_group_branch-continue in group topic", replyInThread: true },
      "continue in group topic",
    );
  });

  test("keeps an anchored topic unbound for commands and forks on its first Prompt", async () => {
    const { controller, runtime, store, listeners, outbound } = fixture();
    await controller.onMessage({
      messageId: "om_lazy_topic_source",
      contextKey: "chat_id:c1",
      chatId: "c1",
      chatType: "p2p",
      text: "build lazy topic source",
    });
    const sourceSessionId = store.getUserContext("chat_id:c1")?.currentSessionId;
    for (const listener of listeners) {
      listener({
        type: "turn_completed",
        sessionId: sourceSessionId!,
        turnId: "turn_1",
        finalResponse: "source complete",
      });
    }

    const threadId = "omt_lazy_topic";
    const topicContextKey = `chat_id:c1:thread_id:${threadId}`;
    const statusMessage = threadMessage("c1", "p2p", threadId, "om_lazy_topic_source", "/status");
    await controller.onMessage(statusMessage);

    expect(runtime.forkSession).not.toHaveBeenCalled();
    expect(store.getUserContext(topicContextKey)?.currentSessionId).toBeUndefined();
    const statusCard = (outbound.replyInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[2];
    expect(JSON.stringify(statusCard)).toContain("当前话题尚未绑定任务");

    const modelMessage = threadMessage("c1", "p2p", threadId, "om_lazy_topic_source", "/model");
    await controller.onMessage(modelMessage);

    expect(runtime.forkSession).not.toHaveBeenCalled();
    expect(store.getUserContext(topicContextKey)?.currentSessionId).toBeUndefined();
    expect(outbound.replyText).toHaveBeenCalledWith(
      topicContextKey,
      { messageId: modelMessage.messageId, replyInThread: true },
      expect.stringContaining("当前话题尚未绑定任务"),
    );

    await controller.onMessage(threadMessage(
      "c1",
      "p2p",
      threadId,
      "om_lazy_topic_source",
      "continue from the source turn",
    ));

    expect(runtime.forkSession).toHaveBeenCalledOnce();
    expect(runtime.forkSession).toHaveBeenCalledWith(expect.objectContaining({
      remoteSessionId: "thr_1",
      lastTurnId: "turn_1",
    }));
    expect(store.getUserContext(topicContextKey)?.currentSessionId).toBeDefined();
    expect(outbound.readReferencedMessage).not.toHaveBeenCalled();
    expect(runtime.startTurn).toHaveBeenLastCalledWith(
      expect.any(String),
      "continue from the source turn",
    );
  });

  test("creates a fresh topic task with new and injects a root absent from that task", async () => {
    const { controller, runtime, store, listeners, outbound } = fixture();
    await controller.onMessage({
      messageId: "om_new_topic_source",
      contextKey: "chat_id:c1",
      chatId: "c1",
      chatType: "p2p",
      text: "build new topic source",
    });
    const sourceSessionId = store.getUserContext("chat_id:c1")?.currentSessionId;
    for (const listener of listeners) {
      listener({
        type: "turn_completed",
        sessionId: sourceSessionId!,
        turnId: "turn_1",
        finalResponse: "source complete",
      });
    }
    (runtime.createSession as ReturnType<typeof vi.fn>).mockClear();

    const topicContextKey = "chat_id:c1:thread_id:omt_new_topic";
    await controller.onMessage(threadMessage(
      "c1",
      "p2p",
      "omt_new_topic",
      "om_new_topic_source",
      "/new fresh topic task",
    ));

    expect(runtime.forkSession).not.toHaveBeenCalled();
    expect(runtime.createSession).toHaveBeenCalledOnce();
    expect(runtime.createSession).toHaveBeenCalledWith(expect.objectContaining({ title: "fresh topic task" }));
    const topicSessionId = store.getUserContext(topicContextKey)?.currentSessionId;
    expect(topicSessionId).toBeDefined();
    expect(topicSessionId).not.toBe(sourceSessionId);
    expect(store.getSession(topicSessionId!)?.title).toBe("fresh topic task");

    vi.mocked(outbound.readReferencedMessage!).mockResolvedValueOnce({
      text: "[消息类型：文本]\nsource context",
      messageType: "text",
      images: [],
      files: [],
    });
    await controller.onMessage(threadMessage(
      "c1",
      "p2p",
      "omt_new_topic",
      "om_new_topic_source",
      "work independently",
    ));

    expect(outbound.readReferencedMessage).toHaveBeenCalledWith("om_new_topic_source");
    expect(runtime.startTurn).toHaveBeenLastCalledWith(
      topicSessionId,
      "work independently\n\n话题根消息：\n[消息类型：文本]\nsource context",
    );
  });

  test("shows an empty status instead of requiring a fork anchor in a new standalone topic", async () => {
    const { controller, runtime, outbound, store } = fixture();
    const messageId = "om_standalone_topic_status";
    const contextKey = "chat_id:standalone_topic_group:thread_id:omt_standalone_status";

    await controller.onMessage({
      messageId,
      contextKey,
      chatId: "standalone_topic_group",
      chatType: "group",
      replyInThread: true,
      threadContext: true,
      threadId: "omt_standalone_status",
      rootMessageId: messageId,
      text: "/status",
    });

    expect(runtime.forkSession).not.toHaveBeenCalled();
    expect(runtime.createSession).not.toHaveBeenCalled();
    expect(store.getUserContext(contextKey)?.currentSessionId).toBeUndefined();
    expect(outbound.replyInteractiveCard).toHaveBeenCalledWith(
      contextKey,
      { messageId, replyInThread: true },
      expect.objectContaining({ header: expect.any(Object) }),
    );
    expect(outbound.sendText).not.toHaveBeenCalledWith(
      contextKey,
      expect.stringContaining("无法确定这个话题对应的 App Server 轮次"),
    );
  });

  test("treats a topic reply to an unbound message as standalone", async () => {
    const { controller, runtime, outbound, store } = fixture();
    const messageId = "om_standalone_reply_status";
    const contextKey = "chat_id:standalone_topic_group:thread_id:omt_standalone_reply";

    await controller.onMessage({
      messageId,
      contextKey,
      chatId: "standalone_topic_group",
      chatType: "group",
      replyInThread: true,
      threadContext: true,
      threadId: "omt_standalone_reply",
      rootMessageId: "om_unbound_root_message",
      parentMessageId: "om_unbound_bot_reply",
      text: "/status",
    });

    expect(runtime.forkSession).not.toHaveBeenCalled();
    expect(runtime.createSession).not.toHaveBeenCalled();
    expect(store.getUserContext(contextKey)?.currentSessionId).toBeUndefined();
    expect(outbound.replyInteractiveCard).toHaveBeenCalledWith(
      contextKey,
      { messageId, replyInThread: true },
      expect.objectContaining({ header: expect.any(Object) }),
    );
    expect(outbound.sendText).not.toHaveBeenCalledWith(
      contextKey,
      expect.stringContaining("无法确定这个话题对应的 App Server 轮次"),
    );
  });

  test("creates a fresh task for the first Prompt in a new standalone topic", async () => {
    const { controller, runtime, store } = fixture();
    const messageId = "om_standalone_topic_prompt";
    const contextKey = "chat_id:standalone_topic_group:thread_id:omt_standalone_prompt";

    await controller.onMessage({
      messageId,
      contextKey,
      chatId: "standalone_topic_group",
      chatType: "group",
      replyInThread: true,
      threadContext: true,
      threadId: "omt_standalone_prompt",
      rootMessageId: messageId,
      text: "start a fresh topic task",
    });

    expect(runtime.forkSession).not.toHaveBeenCalled();
    expect(runtime.createSession).toHaveBeenCalledWith(expect.objectContaining({
      title: "start a fresh topic task",
    }));
    expect(runtime.startTurn).toHaveBeenCalledWith(expect.any(String), "start a fresh topic task");
    const sessionId = store.getUserContext(contextKey)?.currentSessionId;
    expect(sessionId).toBeDefined();
    expect(store.getSession(sessionId!)?.contextKey).toBe(contextKey);
  });

  test("does not fork a private-chat topic while its anchor turn is still running", async () => {
    const { controller, runtime, outbound } = fixture();
    await controller.onMessage({
      messageId: "om_running_source",
      contextKey: "chat_id:c1",
      chatId: "c1",
      chatType: "p2p",
      text: "long task",
    });

    await controller.onMessage(threadMessage("c1", "p2p", "omt_running", "om_running_source", "branch now"));

    expect(runtime.forkSession).not.toHaveBeenCalled();
    expect(outbound.replyText).toHaveBeenCalledWith(
      "chat_id:c1:thread_id:omt_running",
      { messageId: "m-omt_running-branch now", replyInThread: true },
      expect.stringContaining("轮次仍在执行"),
    );
  });

  test("forkgroup in an unbound topic forks the original turn without creating a topic task", async () => {
    const { controller, runtime, store, listeners } = fixture();
    await controller.onMessage({
      messageId: "om_forkgroup_source",
      contextKey: "chat_id:c1",
      chatId: "c1",
      chatType: "p2p",
      text: "build forkgroup source",
    });
    const sourceSessionId = store.getUserContext("chat_id:c1")?.currentSessionId;
    for (const listener of listeners) {
      listener({
        type: "turn_completed",
        sessionId: sourceSessionId!,
        turnId: "turn_1",
        finalResponse: "source complete",
      });
    }
    await vi.waitFor(() => {
      expect(store.findTurnAnchorByMessageId("om_forkgroup_source")?.turnId).toBe("turn_1");
    });
    (runtime.forkSession as ReturnType<typeof vi.fn>).mockClear();
    vi.mocked(runtime.readRemoteSession!).mockClear();
    vi.mocked(runtime.readRemoteSession!).mockRejectedValue(new Error("Full history must not block Fork"));
    const importHistory = vi.spyOn(store, "importCompletedTurnHistory");

    await controller.onMessage({
      ...threadMessage(
        "c1",
        "p2p",
        "omt_forkgroup_unbound",
        "om_forkgroup_source",
        "/forkgroup",
      ),
      userId: "ou_current_user",
    });

    expect(runtime.forkSession).toHaveBeenCalledOnce();
    expect(runtime.forkSession).toHaveBeenCalledWith(expect.objectContaining({
      remoteSessionId: "thr_1",
      lastTurnId: "turn_1",
    }));
    expect(store.getUserContext("chat_id:c1:thread_id:omt_forkgroup_unbound")?.currentSessionId)
      .toBeUndefined();
    expect(store.getUserContext("chat_id:oc_new_group")?.currentSessionId).toBeDefined();
    expect(runtime.readRemoteSession).not.toHaveBeenCalled();
    expect(importHistory).not.toHaveBeenCalled();
  });

  test("forkgroup in a bound topic with no completed topic turn falls back to the original turn", async () => {
    const { controller, runtime, sessions, store, listeners } = fixture();
    await controller.onMessage({
      messageId: "om_bound_forkgroup_source",
      contextKey: "chat_id:c1",
      chatId: "c1",
      chatType: "p2p",
      text: "build bound forkgroup source",
    });
    const sourceSessionId = store.getUserContext("chat_id:c1")?.currentSessionId;
    for (const listener of listeners) {
      listener({
        type: "turn_completed",
        sessionId: sourceSessionId!,
        turnId: "turn_1",
        finalResponse: "source complete",
      });
    }
    await vi.waitFor(() => {
      expect(store.findTurnAnchorByMessageId("om_bound_forkgroup_source")?.turnId).toBe("turn_1");
    });

    const topicContextKey = "chat_id:c1:thread_id:omt_forkgroup_bound";
    await controller.onMessage(threadMessage(
      "c1",
      "p2p",
      "omt_forkgroup_bound",
      "om_bound_forkgroup_source",
      "start the topic task",
    ));
    const topicSessionId = store.getUserContext(topicContextKey)?.currentSessionId;
    expect(topicSessionId).toBeDefined();
    store.saveTurnSnapshot("turn_topic_running", topicSessionId!, {
      sessionId: topicSessionId,
      turnId: "turn_topic_running",
      status: "running",
      startedAt: 10,
    }, topicContextKey);
    store.updateSession(topicSessionId!, { status: "running" });
    store.updateRuntimeSession(topicSessionId!, {
      lastTurnId: "turn_topic_running",
      lastTurnStatus: "running",
    });
    sessions.get(topicSessionId!)!.activeTurnId = "turn_topic_running";
    (runtime.forkSession as ReturnType<typeof vi.fn>).mockClear();

    await controller.onMessage({
      ...threadMessage("c1", "p2p", "omt_forkgroup_bound", "om_bound_forkgroup_source", "/forkgroup"),
      userId: "ou_current_user",
    });

    expect(runtime.forkSession).toHaveBeenCalledOnce();
    expect(runtime.forkSession).toHaveBeenCalledWith(expect.objectContaining({
      remoteSessionId: "thr_1",
      lastTurnId: "turn_1",
    }));
    expect(store.getUserContext(topicContextKey)?.currentSessionId).toBe(topicSessionId);
  });

  test("forkgroup in a bound topic forks its latest completed turn while a later turn is running", async () => {
    const { controller, runtime, sessions, store, listeners } = fixture();
    await controller.onMessage({
      messageId: "om_progressed_forkgroup_source",
      contextKey: "chat_id:c1",
      chatId: "c1",
      chatType: "p2p",
      text: "build progressed forkgroup source",
    });
    const sourceSessionId = store.getUserContext("chat_id:c1")?.currentSessionId;
    for (const listener of listeners) {
      listener({
        type: "turn_completed",
        sessionId: sourceSessionId!,
        turnId: "turn_1",
        finalResponse: "source complete",
      });
    }
    await vi.waitFor(() => {
      expect(store.findTurnAnchorByMessageId("om_progressed_forkgroup_source")?.turnId).toBe("turn_1");
    });

    const topicContextKey = "chat_id:c1:thread_id:omt_forkgroup_progressed";
    await controller.onMessage(threadMessage(
      "c1",
      "p2p",
      "omt_forkgroup_progressed",
      "om_progressed_forkgroup_source",
      "start the progressed topic task",
    ));
    const topicSessionId = store.getUserContext(topicContextKey)?.currentSessionId;
    const topicSession = store.getSession(topicSessionId!);
    expect(topicSession?.remoteSessionId).toBe("thr_1_fork");
    store.saveTurnSnapshot("turn_topic_completed", topicSessionId!, {
      sessionId: topicSessionId,
      turnId: "turn_topic_completed",
      status: "completed",
      startedAt: 20,
      completedAt: 30,
    }, topicContextKey);
    store.saveTurnSnapshot("turn_topic_running", topicSessionId!, {
      sessionId: topicSessionId,
      turnId: "turn_topic_running",
      status: "running",
      startedAt: 40,
    }, topicContextKey);
    store.updateSession(topicSessionId!, { status: "running" });
    store.updateRuntimeSession(topicSessionId!, {
      lastTurnId: "turn_topic_running",
      lastTurnStatus: "running",
    });
    sessions.get(topicSessionId!)!.activeTurnId = "turn_topic_running";
    (runtime.forkSession as ReturnType<typeof vi.fn>).mockClear();

    await controller.onMessage({
      ...threadMessage(
        "c1",
        "p2p",
        "omt_forkgroup_progressed",
        "om_progressed_forkgroup_source",
        "/forkgroup",
      ),
      userId: "ou_current_user",
    });

    expect(runtime.forkSession).toHaveBeenCalledOnce();
    expect(runtime.forkSession).toHaveBeenCalledWith(expect.objectContaining({
      remoteSessionId: "thr_1_fork",
      lastTurnId: "turn_topic_completed",
    }));
    expect(store.getUserContext(topicContextKey)?.currentSessionId).toBe(topicSessionId);
  });

  test("forks the current completed Codex task and switches to the new branch", async () => {
    const { controller, runtime, sessions, remoteSessions, store, listeners, outbound, presenter } = fixture();
    await controller.onMessage(message("build the source task"));
    const sourceSessionId = store.getUserContext("chat_id:c1")?.currentSessionId;
    expect(sourceSessionId).toBeDefined();
    for (const listener of listeners) {
      listener({
        type: "turn_completed",
        sessionId: sourceSessionId!,
        turnId: "turn_1",
        finalResponse: "source complete",
      });
    }
    store.saveTurnSnapshot("turn_1", sourceSessionId!, {
      sessionId: sourceSessionId!,
      turnId: "turn_1",
      status: "completed",
      prompt: "build the source task",
      startedAt: 1,
      completedAt: 2,
    }, "chat_id:c1");
    store.saveTurnRuntimeOrigin("turn_1", sourceSessionId!, "codex", "thr_1");
    const sourceRuntimeSession = sessions.get(sourceSessionId!);
    if (sourceRuntimeSession) sourceRuntimeSession.activeTurnId = undefined;
    const sourceRemote = remoteSessions.find((session) => session.id === "thr_1")!;
    sourceRemote.status = "idle";
    sourceRemote.lastTurnId = "turn_1";
    sourceRemote.lastTurnStatus = "completed";

    await controller.onMessage(message("/fork"));

    const context = store.getUserContext("chat_id:c1");
    const forkedSessionId = context?.currentSessionId;
    expect(forkedSessionId).toBeDefined();
    expect(forkedSessionId).not.toBe(sourceSessionId);
    expect(context?.previousSessionId).toBe(sourceSessionId);
    expect(runtime.forkSession).toHaveBeenCalledWith(expect.objectContaining({
      localSessionId: forkedSessionId,
      remoteSessionId: "thr_1",
      lastTurnId: "turn_1",
      title: "build the source task（分支 1）",
      cwd: store.getSession(sourceSessionId!)?.cwd,
    }));
    expect(store.getSession(forkedSessionId!)).toMatchObject({
      contextKey: "chat_id:c1",
      remoteSessionId: "thr_1_fork",
      title: "build the source task（分支 1）",
      status: "ready",
      lastTurnId: "turn_1",
      lastTurnStatus: "completed",
    });
    expect(presenter.registerSession).toHaveBeenLastCalledWith(
      forkedSessionId,
      "chat_id:c1",
      "build the source task（分支 1）",
      store.getSession(sourceSessionId!)?.cwd,
      "Codex",
    );
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:c1",
      "已从当前任务创建分支并切换到新任务：build the source task（分支 1）（thr_1_fork）",
    );
    expect((await controller.controlListTaskTurns(forkedSessionId!)).turns).toEqual([
      expect.objectContaining({ turnId: "turn_1", prompt: "build the source task", current: true }),
    ]);

    store.getOrCreateUserContext("chat_id:switched", "codex");
    store.attachSessionToContext("chat_id:switched", forkedSessionId!);
    store.setCurrentSession("chat_id:switched", forkedSessionId!);
    await controller.onMessage({
      messageId: "fork-turns-after-switch",
      contextKey: "chat_id:switched",
      text: "/turns",
    });
    const turnsCard = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    expect(JSON.stringify(turnsCard)).toContain("build the source task");

    store.updateRuntimeSession(forkedSessionId!, {
      lastTurnId: "turn_failed",
      lastTurnStatus: "failed",
    });
    const reset = await controller.controlResetTaskToTurn(forkedSessionId!, "turn_1");
    expect(runtime.forkSession).toHaveBeenLastCalledWith(expect.objectContaining({
      localSessionId: forkedSessionId,
      remoteSessionId: "thr_1",
      lastTurnId: "turn_1",
    }));
    expect(reset).toMatchObject({ lastTurnId: "turn_1", lastTurnStatus: "completed" });
  });

  test("forks the current task's latest completed turn into a new Feishu group", async () => {
    const { controller, runtime, sessions, remoteSessions, store, listeners, outbound, presenter } = fixture();
    await controller.onMessage(message("build the source task"));
    const sourceSessionId = store.getUserContext("chat_id:c1")?.currentSessionId;
    expect(sourceSessionId).toBeDefined();
    for (const listener of listeners) {
      listener({
        type: "turn_completed",
        sessionId: sourceSessionId!,
        turnId: "turn_1",
        finalResponse: "source complete",
      });
    }
    const sourceRuntimeSession = sessions.get(sourceSessionId!);
    if (sourceRuntimeSession) sourceRuntimeSession.activeTurnId = undefined;
    const sourceRemote = remoteSessions.find((session) => session.id === "thr_1")!;
    sourceRemote.status = "idle";
    sourceRemote.lastTurnId = "turn_1";
    sourceRemote.lastTurnStatus = "completed";
    store.updateRuntimeSession(sourceSessionId!, {
      model: "gpt-next",
      reasoningEffort: "xhigh",
      permissionMode: "confirm",
    });

    await controller.onMessage({
      messageId: "fork-group",
      contextKey: "chat_id:c1",
      chatId: "c1",
      chatType: "p2p",
      userId: "ou_current_user",
      text: "/forkgroup 并行修复",
    });

    expect(outbound.createGroup).toHaveBeenCalledWith({
      name: "[codex] 并行修复",
      userOpenId: "ou_current_user",
      avatarPng: expect.any(Uint8Array),
    });
    const groupSessionId = store.getUserContext("chat_id:oc_new_group")?.currentSessionId;
    expect(groupSessionId).toBeDefined();
    expect(store.getUserContext("chat_id:c1")?.currentSessionId).toBe(sourceSessionId);
    expect(runtime.forkSession).toHaveBeenCalledWith(expect.objectContaining({
      localSessionId: groupSessionId,
      remoteSessionId: "thr_1",
      lastTurnId: "turn_1",
      title: "并行修复",
      cwd: store.getSession(sourceSessionId!)?.cwd,
      model: "gpt-next",
      reasoningEffort: "xhigh",
      permissionMode: "confirm",
    }));
    expect(store.getSession(groupSessionId!)).toMatchObject({
      contextKey: "chat_id:oc_new_group",
      remoteSessionId: "thr_1_fork",
      title: "并行修复",
      status: "ready",
      lastTurnId: "turn_1",
      lastTurnStatus: "completed",
    });
    expect(presenter.registerSession).toHaveBeenLastCalledWith(
      groupSessionId,
      "chat_id:oc_new_group",
      "并行修复",
      store.getSession(sourceSessionId!)?.cwd,
      "Codex",
    );
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:oc_new_group",
      expect.stringMatching(
        /^已从当前任务最新轮次创建分支。\n当前任务：并行修复（thr_1_fork）\n当前 Project 目录：.+\n当前 Provider：openai\n当前模型：gpt-next\n思考强度：xhigh\n权限类型：执行前确认$/,
      ),
    );
    expect((outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls)
      .not.toContainEqual(["chat_id:oc_new_group", expect.anything()]);
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:c1",
      expect.stringMatching(/^已将当前任务 Fork 到飞书群：.+；新群当前任务为 并行修复（thr_1_fork）。$/),
    );

  });

  test("forkgroup uses the locally persisted completed Turn without reading a running task's full history", async () => {
    const { controller, runtime, sessions, remoteSessions, store, outbound } = fixture();
    await controller.onMessage(message("completed source work"));
    const sourceSessionId = store.getUserContext("chat_id:c1")?.currentSessionId;
    expect(sourceSessionId).toBeDefined();
    store.saveTurnSnapshot("turn_1", sourceSessionId!, {
      sessionId: sourceSessionId!,
      turnId: "turn_1",
      prompt: "completed source work",
      status: "completed",
      startedAt: 1,
      completedAt: 10,
    }, "chat_id:c1");

    sessions.get(sourceSessionId!)!.activeTurnId = "turn_running";
    Object.assign(remoteSessions.find((session) => session.id === "thr_1")!, {
      status: "active",
      lastTurnId: "turn_running",
      lastTurnStatus: "inProgress",
    });
    store.saveTurnSnapshot("turn_running", sourceSessionId!, {
      sessionId: sourceSessionId!,
      turnId: "turn_running",
      status: "running",
      startedAt: 20,
    }, "chat_id:c1");
    store.updateSession(sourceSessionId!, { status: "running" });
    store.updateRuntimeSession(sourceSessionId!, {
      lastTurnId: "turn_running",
      lastTurnStatus: "running",
    });
    vi.mocked(runtime.readRemoteSession!).mockRejectedValue(
      new Error("App Server request timed out: thread/read"),
    );
    const graphRead = vi.spyOn(store, "listTaskTurnGraph").mockImplementation(() => {
      throw new Error("Fork must not load the complete local graph");
    });
    const importHistory = vi.spyOn(store, "importCompletedTurnHistory");

    await controller.onMessage({
      messageId: "fork-running-group-with-local-history",
      contextKey: "chat_id:c1",
      chatId: "c1",
      chatType: "p2p",
      userId: "ou_current_user",
      text: "/forkgroup fix build",
    });

    expect(runtime.readRemoteSession).not.toHaveBeenCalled();
    expect(runtime.readRemoteForkSource).not.toHaveBeenCalled();
    expect(graphRead).not.toHaveBeenCalled();
    expect(importHistory).not.toHaveBeenCalled();
    expect(runtime.cancelTurn).not.toHaveBeenCalled();
    expect(runtime.forkSession).toHaveBeenCalledWith(expect.objectContaining({
      remoteSessionId: "thr_1",
      lastTurnId: "turn_1",
      title: "fix build",
    }));
    expect(outbound.createGroup).toHaveBeenCalledOnce();
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:oc_new_group",
      expect.stringContaining("已从当前任务最近已完成轮次创建分支。"),
    );
  });

  test("shows every inherited remote Turn in the new group's Turn card without local source snapshots", async () => {
    const { controller, runtime, remoteSessions, store, outbound } = fixture();
    const sourceSessionId = "source-without-turn-snapshot";
    const sourceRemoteSessionId = "thr_external";
    const sourceTurnId = "turn_external_3";
    store.getOrCreateUserContext("chat_id:c1", "codex");
    store.createSession({
      localSessionId: sourceSessionId,
      contextKey: "chat_id:c1",
      agentName: "codex",
      cwd: process.cwd(),
      status: "ready",
    });
    store.updateRuntimeSession(sourceSessionId, {
      runtimeKind: "codex",
      remoteSessionId: sourceRemoteSessionId,
      title: "External source task",
      lastTurnId: sourceTurnId,
      lastTurnStatus: "completed",
    });
    store.setCurrentSession("chat_id:c1", sourceSessionId);
    remoteSessions.push({
      id: sourceRemoteSessionId,
      title: "External source task",
      preview: "Inspect the external task",
      cwd: process.cwd(),
      source: "codex-desktop",
      status: "idle",
      updatedAt: 1_777_000_000,
      lastTurnId: sourceTurnId,
      lastCompletedTurnId: sourceTurnId,
      lastTurnStatus: "completed",
      lastUserPrompt: "Inspect the external task",
      completedTurns: [
        { id: "turn_external_1", prompt: "Collect the evidence", startedAt: 1_000, completedAt: 2_000 },
        { id: "turn_external_2", prompt: "Compare the results", startedAt: 3_000, completedAt: 4_000 },
        { id: sourceTurnId, prompt: "Inspect the external task", startedAt: 5_000, completedAt: 6_000 },
      ],
    });
    expect(store.getTurnSnapshot(sourceTurnId)).toBeUndefined();

    await controller.onMessage({
      messageId: "fork-external-group",
      contextKey: "chat_id:c1",
      chatId: "c1",
      chatType: "p2p",
      userId: "ou_current_user",
      text: "/forkgroup External branch",
    });
    expect(runtime.readRemoteSession).not.toHaveBeenCalled();
    expect(runtime.readRemoteForkSource).not.toHaveBeenCalled();
    expect(store.getTurnSnapshot(sourceTurnId)).toBeUndefined();
    const forkedSessionId = store.getUserContext("chat_id:oc_new_group")?.currentSessionId;
    expect(store.getForkHistorySource(forkedSessionId!)).toMatchObject({
      sourceLocalSessionId: sourceSessionId,
      sourceRemoteSessionId,
      sourceTurnId,
      sourceTurnHistoryCount: undefined,
    });
    remoteSessions.find((session) => session.id === sourceRemoteSessionId)!.completedTurns!.push({
      id: "turn_external_after_fork", prompt: "Not inherited", startedAt: 7_000, completedAt: 8_000,
    });
    await controller.onMessage({
      messageId: "fork-external-group-turns",
      contextKey: "chat_id:oc_new_group",
      chatId: "oc_new_group",
      chatType: "group",
      text: "/turns",
    });

    const turnsCard = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    const serialized = JSON.stringify(turnsCard);
    expect(serialized).toContain("Inspect the external task");
    expect(serialized).toContain("Compare the results");
    expect(serialized).toContain("Collect the evidence");
    expect(serialized).not.toContain("Not inherited");
    expect(serialized).not.toContain("当前任务还没有成功完成的 turn");
    expect(runtime.readRemoteSession).not.toHaveBeenCalled();
    expect(runtime.listRemoteTurnSummaries).toHaveBeenCalledExactlyOnceWith(sourceRemoteSessionId, {
      cursor: undefined, limit: 10,
    });
    expect(store.listTaskTurnGraph(forkedSessionId!).map((turn) => turn.turnId)).toEqual([
      "turn_external_3",
      "turn_external_2",
      "turn_external_1",
    ]);
    const turns = await controller.controlListTaskTurns(forkedSessionId!);
    expect(turns.turns.map((turn) => turn.turnId)).toEqual([
      "turn_external_3", "turn_external_2", "turn_external_1",
    ]);
    expect(runtime.listRemoteTurnSummaries).toHaveBeenCalledTimes(1);
  });

  test.each([undefined, 0, 1])("hydrates legacy Fork history with an unverified import count of %s", async (sourceTurnHistoryCount) => {
    const { controller, runtime, remoteSessions, store, outbound } = fixture();
    store.createSession({
      localSessionId: "legacy_source",
      contextKey: "chat_id:legacy_source",
      agentName: "codex",
      cwd: process.cwd(),
      status: "ready",
    });
    store.updateRuntimeSession("legacy_source", {
      runtimeKind: "codex",
      remoteSessionId: "thread_legacy_source",
      lastTurnId: "legacy_turn_3",
      lastTurnStatus: "completed",
    });
    store.getOrCreateUserContext("chat_id:legacy_fork", "codex");
    store.createSession({
      localSessionId: "legacy_fork",
      contextKey: "chat_id:legacy_fork",
      agentName: "codex",
      cwd: process.cwd(),
      status: "ready",
    });
    store.updateRuntimeSession("legacy_fork", {
      runtimeKind: "codex",
      remoteSessionId: "thread_legacy_fork",
      lastTurnId: "legacy_turn_3",
      lastTurnStatus: "completed",
    });
    store.setCurrentSession("chat_id:legacy_fork", "legacy_fork");
    store.audit("chat_id:legacy_fork", "session_forked", {
      sourceLocalSessionId: "legacy_source",
      sourceRemoteSessionId: "thread_legacy_source",
      sourceTurnId: "legacy_turn_3",
      sourceTurnHistoryCount,
      forkedLocalSessionId: "legacy_fork",
      forkedRemoteSessionId: "thread_legacy_fork",
    });
    remoteSessions.push({
      id: "thread_legacy_source",
      cwd: process.cwd(),
      source: "codex-desktop",
      status: "idle",
      lastTurnId: "legacy_turn_3",
      lastCompletedTurnId: "legacy_turn_3",
      lastTurnStatus: "completed",
      completedTurns: [
        { id: "legacy_turn_1", prompt: "Legacy first", startedAt: 1_000, completedAt: 2_000 },
        { id: "legacy_turn_2", prompt: "Legacy second", startedAt: 3_000, completedAt: 4_000 },
        { id: "legacy_turn_3", prompt: "Legacy third", startedAt: 5_000, completedAt: 6_000 },
      ],
    });

    await controller.onMessage({
      messageId: "legacy-fork-turns",
      contextKey: "chat_id:legacy_fork",
      chatId: "legacy_fork",
      chatType: "group",
      text: "/turns",
    });

    expect(runtime.listRemoteTurnSummaries).toHaveBeenCalledWith("thread_legacy_source", { cursor: undefined, limit: 10 });
    expect(store.hasImportedForkTurnHistory("legacy_fork")).toBe(true);
    expect(store.listTaskTurnGraph("legacy_fork").map((turn) => turn.turnId)).toEqual([
      "legacy_turn_3",
      "legacy_turn_2",
      "legacy_turn_1",
    ]);
    const card = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    const serialized = JSON.stringify(card);
    expect(serialized).toContain("Legacy first");
    expect(serialized).toContain("Legacy second");
    expect(serialized).toContain("Legacy third");

    vi.mocked(runtime.listRemoteTurnSummaries!).mockClear();
    await controller.onMessage({
      messageId: "legacy-fork-turns-again",
      contextKey: "chat_id:legacy_fork",
      chatId: "legacy_fork",
      chatType: "group",
      text: "/turns",
    });
    expect(runtime.readRemoteSession).not.toHaveBeenCalled();
    expect(runtime.listRemoteTurnSummaries).not.toHaveBeenCalled();
  });

  test("defers history through consecutive empty Forks and reuses the original source when opening Turns", async () => {
    const { controller, runtime, remoteSessions, store, outbound } = fixture();
    remoteSessions.push({
      id: "desktop_root", title: "Desktop root", cwd: process.cwd(), source: "codex-desktop",
      status: "idle", lastTurnId: "root_2", lastTurnStatus: "completed",
      completedTurns: [
        { id: "root_1", prompt: "First root turn", startedAt: 1, completedAt: 2 },
        { id: "root_2", prompt: "Second root turn", startedAt: 3, completedAt: 4 },
      ],
    });
    await controller.onMessage(message("/fork desktop_root"));
    const first = store.getUserContext("chat_id:c1")!.currentSessionId!;
    expect(store.getTurnSnapshot("root_2")).toBeUndefined();
    // The next Fork can use provenance even when the intermediate task's first turn failed.
    store.updateRuntimeSession(first, { lastTurnId: "failed_first_turn", lastTurnStatus: "failed" });
    const graphRead = vi.spyOn(store, "listTaskTurnGraph");
    const importHistory = vi.spyOn(store, "importCompletedTurnHistory");
    await controller.onMessage({
      ...message("/forkgroup Nested branch"), chatId: "c1", chatType: "p2p", userId: "ou_current_user",
    });
    const second = store.getUserContext("chat_id:oc_new_group")!.currentSessionId!;
    expect(runtime.forkSession).toHaveBeenLastCalledWith(expect.objectContaining({
      remoteSessionId: "desktop_root_fork", lastTurnId: "root_2",
    }));
    expect(runtime.readRemoteForkSource).toHaveBeenCalledExactlyOnceWith("desktop_root");
    expect(runtime.readRemoteSession).not.toHaveBeenCalled();
    expect(graphRead).not.toHaveBeenCalled();
    expect(importHistory).not.toHaveBeenCalled();
    expect(store.getForkHistorySource(second)?.sourceLocalSessionId).toBe(first);

    await controller.onMessage(groupMessage("oc_new_group", "/turns"));
    expect(runtime.listRemoteTurnSummaries).toHaveBeenCalledExactlyOnceWith("desktop_root", { cursor: undefined, limit: 10 });
    expect(store.hasImportedForkTurnHistory(first)).toBe(true);
    expect(store.hasImportedForkTurnHistory(second)).toBe(true);
    expect(store.listTaskTurnGraph(second).map((turn) => turn.turnId)).toEqual(["root_2", "root_1"]);
    const card = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    expect(JSON.stringify(card)).toContain("First root turn");
    expect(JSON.stringify(card)).toContain("Second root turn");
    await controller.onMessage({ ...groupMessage("oc_new_group", "/turns"), messageId: "nested-turns-again" });
    expect(runtime.readRemoteSession).not.toHaveBeenCalled();
    expect(runtime.listRemoteTurnSummaries).toHaveBeenCalledTimes(1);
  });

  test.each(["failure", "missing-anchor"])("retries deferred history after %s without marking a partial import complete", async (failure) => {
    const { controller, runtime, remoteSessions, store, outbound } = fixture();
    remoteSessions.push({
      id: "retry_source", title: "Retry source", cwd: process.cwd(), source: "codex-desktop",
      status: "idle", lastTurnId: "retry_2", lastTurnStatus: "completed",
      completedTurns: [
        { id: "retry_1", prompt: "Retry first turn", startedAt: 1, completedAt: 2 },
        { id: "retry_2", prompt: "Retry second turn", startedAt: 3, completedAt: 4 },
      ],
    });
    await controller.onMessage(message("/fork retry_source"));
    const forkedId = store.getUserContext("chat_id:c1")!.currentSessionId!;
    store.saveTurnSnapshot("retry_2", forkedId, {
      sessionId: forkedId, turnId: "retry_2", status: "completed",
      prompt: "Retry second turn", startedAt: 3, completedAt: 4,
    }, "chat_id:c1");
    const readRemote = vi.mocked(runtime.listRemoteTurnSummaries!);
    if (failure === "failure") readRemote.mockRejectedValueOnce(new Error("Connection closed"));
    else readRemote.mockResolvedValueOnce({
      turns: [
        { id: "retry_1", prompt: "Retry first turn", startedAt: 1, completedAt: 2 },
      ],
    });
    await controller.onMessage(message("/turns"));
    expect(store.hasImportedForkTurnHistory(forkedId)).toBe(false);
    expect(store.getTurnSnapshot("retry_1")).toBeUndefined();
    const card = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    expect(JSON.stringify(card)).toContain("Retry second turn");

    const turns = await controller.controlListTaskTurns(forkedId);
    expect(turns.turns.map((turn) => turn.turnId)).toEqual(["retry_2", "retry_1"]);
    expect(store.hasImportedForkTurnHistory(forkedId)).toBe(true);
    expect(readRemote.mock.calls.filter(([id]) => id === "retry_source")).toHaveLength(2);
  });

  test("coalesces concurrent on-demand history reads", async () => {
    const { controller, runtime, remoteSessions, store } = fixture();
    const remote: RemoteSessionSummary = {
      id: "concurrent_source", title: "Concurrent source", cwd: process.cwd(), source: "codex-desktop",
      status: "idle", lastTurnId: "concurrent_1", lastTurnStatus: "completed",
      completedTurns: [{ id: "concurrent_1", prompt: "Concurrent first turn", startedAt: 1, completedAt: 2 }],
    };
    remoteSessions.push(remote);
    await controller.onMessage(message("/fork concurrent_source"));
    const forkedId = store.getUserContext("chat_id:c1")!.currentSessionId!;
    let resolveRead!: (value: RemoteTurnPage) => void;
    vi.mocked(runtime.listRemoteTurnSummaries!).mockReturnValueOnce(new Promise((resolve) => { resolveRead = resolve; }));
    const first = controller.controlListTaskTurns(forkedId);
    const second = controller.controlListTaskTurns(forkedId);
    expect(runtime.listRemoteTurnSummaries).toHaveBeenCalledOnce();
    resolveRead({ turns: remote.completedTurns! });
    expect((await first).turns).toEqual((await second).turns);
    expect(runtime.listRemoteTurnSummaries).toHaveBeenCalledOnce();
  });

  test.each([false, true])("loads only the requested Fork page with sparse local source history: %s", async (sparseLocalSource) => {
    const { controller, runtime, remoteSessions, store, outbound } = fixture();
    remoteSessions.push({
      id: "large_source", title: "Large source", cwd: process.cwd(), source: "codex-desktop",
      status: "idle", lastTurnId: "large_40", lastTurnStatus: "completed",
      completedTurns: Array.from({ length: 40 }, (_, index) => ({
        id: `large_${index + 1}`, prompt: `Large prompt ${index + 1}`,
        startedAt: index * 10, completedAt: index * 10 + 1,
      })),
    });
    if (sparseLocalSource) {
      store.createSession({
        localSessionId: "sparse_source", contextKey: "chat_id:c1", agentName: "codex", cwd: process.cwd(), status: "ready",
      });
      store.updateRuntimeSession("sparse_source", {
        runtimeKind: "codex", remoteSessionId: "large_source", lastTurnId: "large_40", lastTurnStatus: "completed",
      });
      for (const index of [1, 40]) {
        store.saveTurnSnapshot(`large_${index}`, "sparse_source", {
          sessionId: "sparse_source", turnId: `large_${index}`, status: "completed",
          prompt: `Large prompt ${index}`, startedAt: (index - 1) * 10, completedAt: (index - 1) * 10 + 1,
        }, "chat_id:c1");
      }
      store.saveTurnParent("large_40", "sparse_source", "large_1");
    }
    await controller.onMessage(message("/fork large_source"));
    const forkedId = store.getUserContext("chat_id:c1")!.currentSessionId!;
    expect(runtime.listRemoteTurnSummaries).not.toHaveBeenCalled();
    await controller.onMessage(message("/turns"));
    expect(runtime.readRemoteSession).not.toHaveBeenCalled();
    expect(runtime.listRemoteTurnSummaries).toHaveBeenCalledExactlyOnceWith("large_source", {
      cursor: undefined, limit: 10,
    });
    expect(store.listTaskTurnGraph(forkedId).slice(0, 10).map((turn) => turn.turnId)).toEqual(
      Array.from({ length: 10 }, (_, index) => `large_${40 - index}`),
    );
    expect(store.getTurnSnapshot("large_30")).toBeUndefined();
    expect(store.hasImportedForkTurnHistory(forkedId)).toBe(false);
    const firstCard = vi.mocked(outbound.sendInteractiveCard).mock.calls.at(-1)?.[1];
    expect(JSON.stringify(firstCard)).toContain("Large prompt 40");
    expect(JSON.stringify(firstCard)).toContain("Large prompt 31");
    expect(JSON.stringify(firstCard)).toContain("<font color='blue'>Next</font>");
    await controller.onMessage({ ...message("/turns"), messageId: "large-turns-again" });
    expect(runtime.listRemoteTurnSummaries).toHaveBeenCalledTimes(1);

    await controller.onCardAction({
      actionId: "load-fork-page-2", contextKey: "chat_id:c1", messageId: "om_fork_turns",
      value: { action: "turn_reset_page", sessionId: forkedId, contextKey: "chat_id:c1", page: "1" },
    });
    expect(runtime.listRemoteTurnSummaries).toHaveBeenLastCalledWith("large_source", { cursor: "10", limit: 10 });
    expect(store.listTaskTurnGraph(forkedId).slice(0, 20).map((turn) => turn.turnId)).toEqual(
      Array.from({ length: 20 }, (_, index) => `large_${40 - index}`),
    );
    expect(store.getTurnSnapshot("large_20")).toBeUndefined();
    const secondCard = vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)?.[1];
    expect(JSON.stringify(secondCard)).toContain("Large prompt 30");
    expect(JSON.stringify(secondCard)).toContain("Large prompt 21");
    expect(store.getTurnParent("large_31", sparseLocalSource ? "sparse_source" : forkedId)).toBe("large_30");

    await controller.onMessage({ ...message("/turns"), messageId: "large-return-first-page" });
    expect(runtime.listRemoteTurnSummaries).toHaveBeenCalledTimes(2);
    await controller.onCardAction({
      actionId: "load-fork-last-page", contextKey: "chat_id:c1", messageId: "om_fork_turns",
      value: { action: "turn_reset_page", sessionId: forkedId, contextKey: "chat_id:c1", page: "3" },
    });
    expect(runtime.listRemoteTurnSummaries).toHaveBeenCalledTimes(4);
    expect(store.hasImportedForkTurnHistory(forkedId)).toBe(true);
    const lastCard = vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)?.[1];
    expect(JSON.stringify(lastCard)).toContain("Large prompt 10");
    expect(JSON.stringify(lastCard)).not.toContain("<font color='blue'>Next</font>");
  });

  test("does not fetch remote history when the local source already satisfies the requested page", async () => {
    const { controller, runtime, store } = fixture();
    await controller.onMessage(message("/new Cached source"));
    const sourceId = store.getUserContext("chat_id:c1")!.currentSessionId!;
    for (let index = 1; index <= 12; index += 1) {
      store.saveTurnSnapshot(`cached_${index}`, sourceId, {
        sessionId: sourceId, turnId: `cached_${index}`, status: "completed", prompt: `Cached ${index}`,
        startedAt: index, completedAt: index,
      }, "chat_id:c1");
    }
    store.updateRuntimeSession(sourceId, { lastTurnId: "cached_12", lastTurnStatus: "completed" });
    await controller.onMessage(message("/fork"));
    await controller.onMessage(message("/turns"));
    expect(runtime.readRemoteSession).not.toHaveBeenCalled();
    expect(runtime.listRemoteTurnSummaries).not.toHaveBeenCalled();
  });

  test("never falls back to full history when summary pagination is unavailable", async () => {
    const { controller, runtime, remoteSessions, store } = fixture();
    remoteSessions.push({
      id: "old_server", cwd: process.cwd(), source: "app-server", status: "idle",
      lastTurnId: "old_turn", lastTurnStatus: "completed",
    });
    await controller.onMessage(message("/fork old_server"));
    vi.mocked(runtime.listRemoteTurnSummaries!).mockRejectedValue(new Error("Unknown method thread/turns/list"));
    await controller.onMessage(message("/turns"));
    expect(runtime.readRemoteSession).not.toHaveBeenCalled();
    expect(store.hasImportedForkTurnHistory(store.getUserContext("chat_id:c1")!.currentSessionId!)).toBe(false);
  });

  test("loads missing Desktop continuations from the branch without reloading its completed source history", async () => {
    const { controller, runtime, remoteSessions, store, outbound } = fixture();
    const inherited = [
      { id: "before_fork", prompt: "Original work", startedAt: 1, completedAt: 2 },
    ];
    remoteSessions.push({
      id: "desktop_continue_source", cwd: process.cwd(), source: "codex-desktop", status: "idle",
      lastTurnId: "before_fork", lastTurnStatus: "completed", completedTurns: inherited,
    });
    await controller.onMessage(message("/fork desktop_continue_source"));
    const forkedId = store.getUserContext("chat_id:c1")!.currentSessionId!;
    await controller.onMessage(message("/turns"));
    expect(store.hasImportedForkTurnHistory(forkedId)).toBe(true);
    const child = remoteSessions.find((session) => session.id === "desktop_continue_source_fork")!;
    child.completedTurns = [...inherited, ...Array.from({ length: 15 }, (_, index) => ({
      id: `desktop_${index + 1}`, prompt: `Desktop work ${index + 1}`,
      startedAt: 10 + index * 2, completedAt: 11 + index * 2,
    }))];
    store.updateRuntimeSession(forkedId, { lastTurnId: "desktop_15", lastTurnStatus: "completed" });
    vi.mocked(runtime.listRemoteTurnSummaries!).mockClear();

    await controller.onMessage({ ...message("/turns"), messageId: "turns-after-desktop-work" });
    expect(runtime.listRemoteTurnSummaries).toHaveBeenCalledExactlyOnceWith(child.id, { cursor: undefined, limit: 10 });
    expect(store.getTurnSnapshot("desktop_6")).toBeDefined();
    expect(store.getTurnSnapshot("desktop_5")).toBeUndefined();
    const card = vi.mocked(outbound.sendInteractiveCard).mock.calls.at(-1)?.[1];
    expect(JSON.stringify(card)).toContain("Desktop work 15");
    await controller.onCardAction({
      actionId: "desktop-next", contextKey: "chat_id:c1", messageId: "om_desktop_turns",
      value: { action: "turn_reset_page", sessionId: forkedId, contextKey: "chat_id:c1", page: "1" },
    });
    expect(runtime.listRemoteTurnSummaries).toHaveBeenLastCalledWith(child.id, { cursor: "10", limit: 10 });
    expect(store.getTurnSnapshot("desktop_1")).toBeDefined();
    expect(runtime.readRemoteSession).not.toHaveBeenCalled();
  });

  test("uses the same generated branch title for forkgroup as fork", async () => {
    const { controller, runtime, sessions, remoteSessions, store, listeners, outbound } = fixture();
    await controller.onMessage(message("build the source task"));
    const sourceSessionId = store.getUserContext("chat_id:c1")?.currentSessionId;
    expect(sourceSessionId).toBeDefined();
    for (const listener of listeners) {
      listener({
        type: "turn_completed",
        sessionId: sourceSessionId!,
        turnId: "turn_1",
        finalResponse: "source complete",
      });
    }
    const sourceRuntimeSession = sessions.get(sourceSessionId!);
    if (sourceRuntimeSession) sourceRuntimeSession.activeTurnId = undefined;
    const sourceRemote = remoteSessions.find((session) => session.id === "thr_1")!;
    sourceRemote.status = "idle";
    sourceRemote.lastTurnId = "turn_1";
    sourceRemote.lastTurnStatus = "completed";

    await controller.onMessage({
      messageId: "fork-group-default-title",
      contextKey: "chat_id:c1",
      chatId: "c1",
      chatType: "p2p",
      userId: "ou_current_user",
      text: "/forkgroup",
    });

    expect(outbound.createGroup).toHaveBeenCalledWith({
      name: "[codex] build the source task（分支 1）",
      userOpenId: "ou_current_user",
      avatarPng: expect.any(Uint8Array),
    });
    expect(runtime.forkSession).toHaveBeenCalledWith(expect.objectContaining({
      title: "build the source task（分支 1）",
    }));
  });

  test("truncates a long generated forkgroup name without changing the fork task title", async () => {
    const { controller, runtime, sessions, remoteSessions, store, listeners, outbound } = fixture();
    const longSourceTitle = "修复一个特别长的源任务标题用于验证 forkgroup 群名不会超过飞书限制".repeat(2);
    await controller.onMessage(message(longSourceTitle));
    const sourceSessionId = store.getUserContext("chat_id:c1")?.currentSessionId;
    expect(sourceSessionId).toBeDefined();
    for (const listener of listeners) {
      listener({
        type: "turn_completed",
        sessionId: sourceSessionId!,
        turnId: "turn_1",
        finalResponse: "source complete",
      });
    }
    const sourceRuntimeSession = sessions.get(sourceSessionId!);
    if (sourceRuntimeSession) sourceRuntimeSession.activeTurnId = undefined;
    const sourceRemote = remoteSessions.find((session) => session.id === "thr_1")!;
    sourceRemote.status = "idle";
    sourceRemote.lastTurnId = "turn_1";
    sourceRemote.lastTurnStatus = "completed";

    await controller.onMessage({
      messageId: "fork-group-long-name",
      contextKey: "chat_id:c1",
      chatId: "c1",
      chatType: "p2p",
      userId: "ou_current_user",
      text: "/forkgroup",
    });

    const groupInput = (outbound.createGroup as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0];
    expect(Array.from(groupInput.name)).toHaveLength(60);
    expect(groupInput.name).not.toMatch(/ \(\d{2}-\d{2}\)$/);
    expect(groupInput.name).toContain("...");
    expect(runtime.forkSession).toHaveBeenCalledWith(expect.objectContaining({
      title: `${longSourceTitle}（分支 1）`,
    }));
  });

  test("does not create a group when the current task has no completed turn to fork", async () => {
    const { controller, runtime, outbound } = fixture();
    await controller.onMessage(message("long-running source"));

    await controller.onMessage({
      messageId: "fork-group-too-early",
      contextKey: "chat_id:c1",
      chatId: "c1",
      chatType: "p2p",
      userId: "ou_current_user",
      text: "/forkgroup",
    });

    expect(outbound.createGroup).not.toHaveBeenCalled();
    expect(runtime.forkSession).not.toHaveBeenCalled();
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:c1",
      expect.stringContaining("还没有已完成轮次"),
    );
  });

  test("forks an external Codex task by task ID without switching to it first", async () => {
    const { controller, runtime, remoteSessions, store, outbound } = fixture();
    remoteSessions.push({
      id: "external_fork_source",
      title: "External fork source",
      cwd: "D:\\work\\external-source",
      source: "cli",
      status: "idle",
      lastTurnId: "turn_external_done",
      lastTurnStatus: "completed",
    });

    await controller.onMessage(message("/fork external_fork_source"));

    const forkedSessionId = store.getUserContext("chat_id:c1")?.currentSessionId;
    expect(runtime.readRemoteForkSource).toHaveBeenCalledWith("external_fork_source");
    expect(runtime.readRemoteSession).not.toHaveBeenCalled();
    expect(runtime.forkSession).toHaveBeenCalledWith(expect.objectContaining({
      localSessionId: forkedSessionId,
      remoteSessionId: "external_fork_source",
      lastTurnId: "turn_external_done",
      title: "External fork source（分支 1）",
      cwd: "D:\\work\\external-source",
    }));
    expect(store.getSession(forkedSessionId!)).toMatchObject({
      remoteSessionId: "external_fork_source_fork",
      title: "External fork source（分支 1）",
      status: "ready",
    });
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:c1",
      "已从指定任务创建分支并切换到新任务：External fork source（分支 1）（external_fork_source_fork）",
    );
  });

  test("reports an unmaterialized external task as having no completed Turn to fork", async () => {
    const { controller, runtime, remoteSessions, outbound } = fixture();
    remoteSessions.push({
      id: "empty_external_task",
      title: "Empty external task",
      cwd: "D:\\work\\empty-external",
      source: "app-server",
      status: "not_loaded",
      completedTurns: [],
    });

    await controller.onMessage(message("/fork empty_external_task"));

    expect(runtime.forkSession).not.toHaveBeenCalled();
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:c1",
      "指定任务还没有可供 fork 的轮次。请先完成至少一轮对话。",
    );
  });

  test("resolves a fork source by its latest sessions-list sequence number", async () => {
    const { controller, runtime, remoteSessions, store } = fixture();
    remoteSessions.push(
      {
        id: "fork_list_first",
        title: "First fork candidate",
        cwd: "D:\\work\\first",
        source: "cli",
        status: "idle",
        lastTurnId: "turn_first",
        lastTurnStatus: "completed",
      },
      {
        id: "fork_list_second",
        title: "Second fork candidate",
        cwd: "D:\\work\\second",
        source: "desktop",
        status: "idle",
        lastTurnId: "turn_second",
        lastTurnStatus: "completed",
      },
    );
    await controller.onMessage(message("/sessions"));

    await controller.onMessage(message("/fork 2"));

    const forkedSessionId = store.getUserContext("chat_id:c1")?.currentSessionId;
    expect(runtime.forkSession).toHaveBeenCalledWith(expect.objectContaining({
      localSessionId: forkedSessionId,
      remoteSessionId: "fork_list_second",
      lastTurnId: "turn_second",
      title: "Second fork candidate（分支 1）",
      cwd: "D:\\work\\second",
    }));
  });

  test("refuses to fork a running task that has no completed turn yet", async () => {
    const { controller, runtime, outbound } = fixture();
    await controller.onMessage(message("long-running source"));

    await controller.onMessage(message("/fork"));

    expect(runtime.forkSession).not.toHaveBeenCalled();
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:c1",
      expect.stringContaining("还没有已完成轮次"),
    );
  });

  test.each([
    ["new", "codex"], ["newgroup", "codex"], ["new", "acp"], ["newgroup", "acp"],
  ])("/%s --agent %s selects the Agent without changing the conversation default", async (command, agentName) => {
    const { controller, runtime, store, config, outbound } = fixture();
    await controller.onMessage(message(`/new Source --dir "${process.cwd()}"`));
    const sourceId = store.getUserContext("chat_id:c1")!.currentSessionId!;
    const sourceSettings = { modelProvider: "source-provider", model: "source-model", reasoningEffort: "high", permissionMode: "confirm" as const };
    const targetSettings = { modelProvider: "target-provider", model: "target-model", reasoningEffort: "low", permissionMode: "auto" as const };
    store.updateRuntimeSession(sourceId, sourceSettings);
    config.agents[agentName!]!.defaults = targetSettings;
    const defaultAgent = agentName === "codex" ? "acp" : "codex";
    store.setDefaultAgent("chat_id:c1", defaultAgent);

    await controller.onMessage({ ...message(`/${command} Explicit task --agent ${agentName}`), userId: "ou_user" });

    const targetContext = command === "new" ? "chat_id:c1" : "chat_id:oc_new_group";
    const targetId = store.getUserContext(targetContext)!.currentSessionId!;
    expect(targetId).not.toBe(sourceId);
    expect(runtime.createSession).toHaveBeenLastCalledWith(expect.objectContaining({
      localSessionId: targetId, agentName, title: "Explicit task", cwd: process.cwd(),
      ...(agentName === "codex" ? sourceSettings : targetSettings),
    }));
    expect(store.getSession(targetId)?.agentName).toBe(agentName);
    expect(store.getUserContext("chat_id:c1")!.defaultAgent).toBe(defaultAgent);
    expect(runtime.startTurn).not.toHaveBeenCalled();
    expect(runtime.cancelTurn).not.toHaveBeenCalled();
    if (command === "newgroup") {
      expect(store.getUserContext("chat_id:c1")!.currentSessionId).toBe(sourceId);
      expect(store.getUserContext(targetContext)!.defaultAgent).toBe(agentName);
      expect(outbound.createGroup).toHaveBeenCalledWith(expect.objectContaining({ name: expect.stringContaining(`[${agentName}]`) }));
    } else {
      expect(outbound.createGroup).not.toHaveBeenCalled();
    }
  });

  test.each(["new", "newgroup"])("/%s --nodir validates the selected Agent rather than the default", async (command) => {
    const { controller, runtime, store, outbound } = fixture();
    store.getOrCreateUserContext("chat_id:c1", "acp");
    await controller.onMessage({ ...message(`/${command} Projectless --nodir --agent codex`), userId: "ou_user" });
    const contextKey = command === "new" ? "chat_id:c1" : "chat_id:oc_new_group";
    const taskId = store.getUserContext(contextKey)!.currentSessionId!;
    expect(store.getSession(taskId)?.agentName).toBe("codex");
    expect(runtime.createSession).toHaveBeenCalledOnce();
    store.setDefaultAgent("chat_id:c1", "codex");
    vi.mocked(runtime.createSession).mockClear();
    vi.mocked(outbound.createGroup!).mockClear();

    await controller.onMessage({ ...message(`/${command} Invalid --agent acp --nodir`), userId: "ou_user" });

    expect(runtime.createSession).not.toHaveBeenCalled();
    expect(outbound.createGroup).not.toHaveBeenCalled();
    expect(store.getUserContext(contextKey)!.currentSessionId).toBe(taskId);
    expect(outbound.sendText).toHaveBeenCalledWith("chat_id:c1", `/${command} --nodir 仅支持 App Server Agent。`);
  });

  test.each(["new", "newgroup"])("/%s rejects an unknown Agent before creating a task or group", async (command) => {
    const { controller, runtime, store, outbound } = fixture();
    await controller.onMessage(message("/new Source"));
    const sourceId = store.getUserContext("chat_id:c1")!.currentSessionId;
    vi.mocked(runtime.createSession).mockClear();

    await controller.onMessage({ ...message(`/${command} Invalid --agent unknown`), userId: "ou_user" });

    expect(runtime.createSession).not.toHaveBeenCalled();
    expect(outbound.createGroup).not.toHaveBeenCalled();
    expect(store.getUserContext("chat_id:c1")!.currentSessionId).toBe(sourceId);
    expect(outbound.sendText).toHaveBeenCalledWith("chat_id:c1", "未知 agent：unknown");
  });

  test("new always uses the current default agent and accepts cwd through --dir", async () => {
    const { controller, runtime, store } = fixture();
    const cwd = path.resolve("test-workspaces", "work space", "repo");
    await controller.onMessage(message("/agent acp"));
    await controller.onMessage(message(`/new --dir "${cwd}"`));

    expect(runtime.createSession).toHaveBeenCalledWith(expect.objectContaining({
      agentName: "acp",
      cwd,
    }));
    expect(store.listSessions("chat_id:c1").at(-1)).toMatchObject({
      agentName: "acp",
      cwd,
    });
  });

  test("rejects --nodir when the current default agent is not App Server", async () => {
    const { controller, runtime, outbound } = fixture();
    await controller.onMessage(message("/agent acp"));

    await controller.onMessage(message("/new --nodir"));

    expect(runtime.createSession).not.toHaveBeenCalled();
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:c1",
      "/new --nodir 仅支持 App Server Agent。",
    );
  });

  test("expands the user home shorthand for new task directories", async () => {
    const { controller, runtime, store } = fixture();
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-new-home-"));
    const selectedProject = path.join(home, "work", "demo");
    fs.mkdirSync(selectedProject, { recursive: true });
    tempDirs.push(home);
    vi.spyOn(os, "homedir").mockReturnValue(home);

    await controller.onMessage(message("/new Home project --dir ~/work/demo"));

    expect(runtime.createSession).toHaveBeenLastCalledWith(expect.objectContaining({
      cwd: selectedProject,
      title: "Home project",
    }));
    expect(store.listSessions("chat_id:c1").at(-1)).toMatchObject({
      cwd: selectedProject,
      title: "Home project",
    });
  });

  test("creates a task with an explicit title and synchronizes it with the runtime", async () => {
    const { controller, runtime, store, presenter, outbound } = fixture();
    const cwd = path.resolve("test-workspaces", "work");

    await controller.onMessage(message(`/new 修复会话列表时间 --dir "${cwd}"`));

    expect(runtime.createSession).toHaveBeenCalledWith(expect.objectContaining({
      title: "修复会话列表时间",
      cwd,
    }));
    const session = store.listSessions("chat_id:c1")[0]!;
    expect(session.title).toBe("修复会话列表时间");
    expect(presenter.registerSession).toHaveBeenCalledWith(
      session.localSessionId,
      "chat_id:c1",
      "修复会话列表时间",
      cwd,
      "Codex",
    );
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:c1",
      expect.stringContaining("修复会话列表时间"),
    );
  });

  test("creates a Feishu group with a bound task without sending a sessions card", async () => {
    const { controller, runtime, store, outbound, presenter } = fixture();
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-newgroup-home-"));
    tempDirs.push(home);
    vi.spyOn(os, "homedir").mockReturnValue(home);

    await controller.onMessage({
      messageId: "new-group",
      contextKey: "chat_id:c1",
      chatId: "c1",
      chatType: "p2p",
      userId: "ou_current_user",
      text: "/newgroup 广州天气",
    });

    expect(outbound.createGroup).toHaveBeenCalledWith({
      name: "[codex] 广州天气",
      userOpenId: "ou_current_user",
      avatarPng: expect.any(Uint8Array),
    });
    const groupContext = store.getUserContext("chat_id:oc_new_group");
    const groupSessions = store.listSessions("chat_id:oc_new_group");
    expect(groupSessions).toHaveLength(1);
    expect(groupContext).toMatchObject({
      defaultAgent: "codex",
      currentSessionId: groupSessions[0]!.localSessionId,
    });
    expect(runtime.createSession).toHaveBeenCalledWith(expect.objectContaining({
      localSessionId: groupSessions[0]!.localSessionId,
      title: "广州天气",
      model: undefined,
      reasoningEffort: undefined,
      permissionMode: "auto",
    }));
    expect(presenter.registerSession).toHaveBeenCalledWith(
      groupSessions[0]!.localSessionId,
      "chat_id:oc_new_group",
      "广州天气",
      expect.any(String),
      "Codex",
    );
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:oc_new_group",
      "群和新任务已创建。\n当前任务：广州天气（thr_1）\n当前 Project 目录：未绑定（Projectless）\n当前 Provider：openai\n当前模型：gpt-test\n思考强度：high\n权限类型：自动执行",
    );
    expect(outbound.sendInteractiveCard).not.toHaveBeenCalled();
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:c1",
      expect.stringMatching(
        /^已创建飞书群：\[codex\] 广州天气，并创建新任务 广州天气（thr_1）。$/,
      ),
    );
    expect(store.getUserContext("chat_id:c1")?.currentSessionId).toBeUndefined();
  });

  test("binds a new group task to the source project and reuses it for the first prompt", async () => {
    const { controller, runtime, store, outbound } = fixture();
    const project = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-source-project-"));
    tempDirs.push(project);
    await controller.onMessage(message(`/new --dir "${project}"`));

    await controller.onMessage({
      messageId: "new-project-group",
      contextKey: "chat_id:c1",
      chatId: "c1",
      chatType: "p2p",
      userId: "ou_current_user",
      text: "/newgroup Project room",
    });

    const groupContext = store.getUserContext("chat_id:oc_new_group");
    expect(groupContext).toMatchObject({
      currentSessionId: expect.any(String),
      boundProjectCwd: project,
    });
    expect((outbound.createGroup as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0]?.avatarPng)
      .toEqual(generateGroupAvatarPng(resolveGroupAvatarProjectName(project, "Project room"), project));
    expect(runtime.createSession).toHaveBeenLastCalledWith(expect.objectContaining({
      cwd: project,
      title: "Project room",
      model: "gpt-test",
      reasoningEffort: "high",
      permissionMode: "auto",
    }));
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:oc_new_group",
      `群和新任务已创建。\n当前任务：Project room（thr_2）\n当前 Project 目录：${project}\n当前 Provider：openai\n当前模型：gpt-test\n思考强度：high\n权限类型：自动执行`,
    );

    const createCount = (runtime.createSession as ReturnType<typeof vi.fn>).mock.calls.length;
    await controller.onMessage(groupMessage("oc_new_group", "inspect this project"));

    expect(runtime.createSession).toHaveBeenCalledTimes(createCount);
    expect(runtime.startTurn).toHaveBeenCalledWith(
      groupContext!.currentSessionId,
      "inspect this project",
    );
  });

  test("lets newgroup select a project directory and expands the user home shorthand", async () => {
    const { controller, runtime, store, outbound } = fixture();
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-newgroup-home-"));
    const sourceProject = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-source-project-"));
    const selectedProject = path.join(home, "work", "demo");
    fs.mkdirSync(selectedProject, { recursive: true });
    tempDirs.push(home, sourceProject);
    vi.spyOn(os, "homedir").mockReturnValue(home);
    await controller.onMessage(message(`/new --dir "${sourceProject}"`));

    await controller.onMessage({
      messageId: "new-group-explicit-home-project",
      contextKey: "chat_id:c1",
      chatId: "c1",
      chatType: "p2p",
      userId: "ou_current_user",
      text: "/newgroup Home project --dir ~/work/demo",
    });

    expect(store.getUserContext("chat_id:oc_new_group")).toMatchObject({
      boundProjectCwd: selectedProject,
      currentSessionId: expect.any(String),
    });
    expect(runtime.createSession).toHaveBeenLastCalledWith(expect.objectContaining({
      cwd: selectedProject,
      title: "Home project",
      model: "gpt-test",
      reasoningEffort: "high",
      permissionMode: "auto",
    }));
    expect(outbound.createGroup).toHaveBeenLastCalledWith({
      name: `[codex] [work${path.sep}demo] Home project`,
      userOpenId: "ou_current_user",
      avatarPng: expect.any(Uint8Array),
    });
  });

  test("lets newgroup force a Projectless task without inheriting the source project", async () => {
    const { controller, runtime, store, outbound } = fixture();
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-newgroup-home-"));
    const sourceProject = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-source-project-"));
    tempDirs.push(home, sourceProject);
    vi.spyOn(os, "homedir").mockReturnValue(home);
    await controller.onMessage(message(`/new Source --dir "${sourceProject}"`));

    await controller.onMessage({
      messageId: "new-projectless-group",
      contextKey: "chat_id:c1",
      chatId: "c1",
      chatType: "p2p",
      userId: "ou_current_user",
      text: "/newgroup Projectless room --nodir",
    });

    const groupContext = store.getUserContext("chat_id:oc_new_group");
    const groupSession = store.getSession(groupContext!.currentSessionId!)!;
    expect(groupContext?.boundProjectCwd).toBeUndefined();
    expect(groupSession.cwd.startsWith(path.join(home, "Documents", "Codex"))).toBe(true);
    expect(runtime.createSession).toHaveBeenLastCalledWith(expect.objectContaining({
      cwd: groupSession.cwd,
      title: "Projectless room",
      model: "gpt-test",
      reasoningEffort: "high",
      permissionMode: "auto",
    }));
    expect(outbound.createGroup).toHaveBeenLastCalledWith({
      name: "[codex] Projectless room",
      userOpenId: "ou_current_user",
      avatarPng: expect.any(Uint8Array),
    });
  });

  test("rejects newgroup --nodir when the current default agent is not App Server", async () => {
    const { controller, runtime, outbound } = fixture();
    await controller.onMessage(message("/agent acp"));

    await controller.onMessage({
      messageId: "new-projectless-acp-group",
      contextKey: "chat_id:c1",
      chatId: "c1",
      chatType: "p2p",
      userId: "ou_current_user",
      text: "/newgroup --nodir",
    });

    expect(outbound.createGroup).not.toHaveBeenCalled();
    expect(runtime.createSession).not.toHaveBeenCalled();
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:c1",
      "/newgroup --nodir 仅支持 App Server Agent。",
    );
  });

  test("inherits Provider, model, reasoning effort, and permission mode from the source task", async () => {
    const { controller, runtime, store } = fixture();
    const project = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-source-project-"));
    tempDirs.push(project);
    await controller.onMessage(message(`/new --dir "${project}"`));
    const sourceSessionId = store.getUserContext("chat_id:c1")!.currentSessionId!;
    const source = store.getSession(sourceSessionId)!;
    store.updateRuntimeSession(source.localSessionId, {
      modelProvider: "azure",
      model: "gpt-next",
      reasoningEffort: "xhigh",
      permissionMode: "confirm",
    });

    await controller.onMessage({
      messageId: "new-inherited-settings-group",
      contextKey: "chat_id:c1",
      chatId: "c1",
      chatType: "p2p",
      userId: "ou_current_user",
      text: "/newgroup Inherited settings",
    });

    expect(runtime.createSession).toHaveBeenLastCalledWith(expect.objectContaining({
      cwd: project,
      title: "Inherited settings",
      modelProvider: "azure",
      model: "gpt-next",
      reasoningEffort: "xhigh",
      permissionMode: "confirm",
    }));
    const groupSessionId = store.getUserContext("chat_id:oc_new_group")!.currentSessionId!;
    expect(store.getSession(groupSessionId)).toMatchObject({
      cwd: project,
      title: "Inherited settings",
      modelProvider: "azure",
      model: "gpt-next",
      reasoningEffort: "xhigh",
      permissionMode: "confirm",
    });
  });

  test("inherits the complete execution settings group for /new", async () => {
    const { controller, runtime, store } = fixture();
    await controller.onMessage(message("/new Source"));
    const sourceSessionId = store.getUserContext("chat_id:c1")!.currentSessionId!;
    store.updateRuntimeSession(sourceSessionId, {
      modelProvider: "azure",
      model: "gpt-next",
      reasoningEffort: "xhigh",
      permissionMode: "confirm",
    });

    await controller.onMessage(message("/new Inherited"));

    expect(runtime.createSession).toHaveBeenLastCalledWith(expect.objectContaining({
      title: "Inherited",
      modelProvider: "azure",
      model: "gpt-next",
      reasoningEffort: "xhigh",
      permissionMode: "confirm",
    }));
  });

  test("lets an explicit directory override a new group's bound project", async () => {
    const { controller, runtime } = fixture();
    const sourceProject = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-source-project-"));
    const explicitProject = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-explicit-project-"));
    tempDirs.push(sourceProject, explicitProject);
    await controller.onMessage(message(`/new --dir "${sourceProject}"`));
    await controller.onMessage({
      messageId: "new-project-group-override",
      contextKey: "chat_id:c1",
      chatId: "c1",
      chatType: "p2p",
      userId: "ou_current_user",
      text: "/newgroup Override room",
    });

    await controller.onMessage(groupMessage("oc_new_group", `/new --dir "${explicitProject}"`));

    expect(runtime.createSession).toHaveBeenLastCalledWith(expect.objectContaining({
      cwd: explicitProject,
    }));
  });

  test("uses the local mm-dd date when newgroup omits the title", async () => {
    const { controller, runtime, outbound } = fixture();
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-newgroup-home-"));
    tempDirs.push(home);
    vi.spyOn(os, "homedir").mockReturnValue(home);

    await controller.onMessage({
      messageId: "new-group-default-title",
      contextKey: "chat_id:c1",
      chatId: "c1",
      chatType: "p2p",
      userId: "ou_current_user",
      text: "/newgroup",
    });

    const groupInput = (outbound.createGroup as ReturnType<typeof vi.fn>).mock.calls[0]?.[0];
    expect(groupInput.name).toMatch(
      /^\[codex\] 新任务 \(\d{2}-\d{2}\)$/,
    );
    const taskTitle = groupInput.name.replace(/^\[codex\] /, "");
    expect(runtime.createSession).toHaveBeenCalledWith(expect.objectContaining({
      title: taskTitle,
      model: undefined,
      reasoningEffort: undefined,
      permissionMode: "auto",
    }));
  });

  test("uses the configured Projectless group name format", async () => {
    const { controller, outbound, config } = fixture();
    config.feishu.groupNameFormat = {
      project: "P-{agent}-{project}-{taskname}",
      projectless: "{os}-{agent}-{taskname}-{date:yyyy}",
      dateFormat: "MM-dd",
    };

    await controller.onMessage({
      messageId: "custom-projectless-group-name",
      contextKey: "chat_id:c1",
      chatId: "c1",
      chatType: "p2p",
      userId: "ou_current_user",
      text: "/newgroup Custom room --nodir",
    });

    expect((outbound.createGroup as ReturnType<typeof vi.fn>).mock.calls[0]?.[0]?.name)
      .toBe(`${process.platform === "win32" ? "win" : process.platform === "darwin" ? "mac" : "linux"}-codex-Custom room-${new Date().getFullYear()}`);
  });

  test("reports a new task creation failure inside the already-created group", async () => {
    const { controller, runtime, outbound } = fixture();
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-newgroup-home-"));
    tempDirs.push(home);
    vi.spyOn(os, "homedir").mockReturnValue(home);
    (runtime.createSession as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("thread/start failed"));

    await controller.onMessage({
      messageId: "new-group-task-failure",
      contextKey: "chat_id:c1",
      chatId: "c1",
      chatType: "p2p",
      userId: "ou_current_user",
      text: "/newgroup Broken task",
    });

    expect(outbound.createGroup).toHaveBeenCalledOnce();
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:oc_new_group",
      "群已创建，但新任务创建失败：thread/start failed",
    );
    expect(outbound.sendText).toHaveBeenCalledWith("chat_id:c1", "thread/start failed");
  });

  test("uses a tilde for a project directory inside the user home directory", async () => {
    const { controller, outbound } = fixture();
    await controller.onMessage(message(`/new --dir "${os.homedir()}"`));

    await controller.onMessage({
      messageId: "new-home-project-group",
      contextKey: "chat_id:c1",
      chatId: "c1",
      chatType: "p2p",
      userId: "ou_current_user",
      text: "/newgroup Home project",
    });

    expect(outbound.createGroup).toHaveBeenCalledWith({
      name: "[codex] [~] Home project",
      userOpenId: "ou_current_user",
      avatarPng: expect.any(Uint8Array),
    });
  });

  test("keeps readable trailing directories in the generated group name", async () => {
    const { controller, outbound } = fixture();
    const project = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-long-project-")),
      "dev",
      "agent-bot",
    );
    fs.mkdirSync(project, { recursive: true });
    tempDirs.push(path.dirname(path.dirname(project)));
    await controller.onMessage(message(`/new --dir "${project}"`));

    await controller.onMessage({
      messageId: "new-long-project-group",
      contextKey: "chat_id:c1",
      chatId: "c1",
      chatType: "p2p",
      userId: "ou_current_user",
      text: "/newgroup",
    });

    const groupInput = (outbound.createGroup as ReturnType<typeof vi.fn>).mock.calls[0]?.[0];
    expect(groupInput.name).toMatch(/^\[codex\] \[[^\]]+\] 新任务 \(\d{2}-\d{2}\)$/);
    const projectDisplay = /^\[codex\] \[([^\]]+)\]/.exec(groupInput.name)?.[1];
    expect(projectDisplay).toBe(`dev${path.sep}agent-bot`);
  });

  test("falls back to the leaf directory when the trailing pair is too long for a group name", async () => {
    const { controller, outbound } = fixture();
    const project = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-long-project-")),
      "a-very-long-middle-directory-name",
      "project-tail",
    );
    fs.mkdirSync(project, { recursive: true });
    tempDirs.push(path.dirname(path.dirname(project)));
    await controller.onMessage(message(`/new --dir "${project}"`));

    await controller.onMessage({
      messageId: "new-long-leaf-project-group",
      contextKey: "chat_id:c1",
      chatId: "c1",
      chatType: "p2p",
      userId: "ou_current_user",
      text: "/newgroup",
    });

    const groupInput = (outbound.createGroup as ReturnType<typeof vi.fn>).mock.calls[0]?.[0];
    const projectDisplay = /^\[codex\] \[([^\]]+)\]/.exec(groupInput.name)?.[1];
    expect(projectDisplay).toBe("project-tail");
  });

  test("truncates the tail when the leaf directory is too long for a group name", async () => {
    const { controller, outbound } = fixture();
    const project = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-long-project-")),
      "dev",
      "a-very-long-project-tail",
    );
    fs.mkdirSync(project, { recursive: true });
    tempDirs.push(path.dirname(path.dirname(project)));
    await controller.onMessage(message(`/new --dir "${project}"`));

    await controller.onMessage({
      messageId: "new-overlong-leaf-project-group",
      contextKey: "chat_id:c1",
      chatId: "c1",
      chatType: "p2p",
      userId: "ou_current_user",
      text: "/newgroup",
    });

    const groupInput = (outbound.createGroup as ReturnType<typeof vi.fn>).mock.calls[0]?.[0];
    const projectDisplay = /^\[codex\] \[([^\]]+)\]/.exec(groupInput.name)?.[1];
    expect(projectDisplay).toBe("a-very-long-...");
    expect(Array.from(projectDisplay ?? "")).toHaveLength(15);
  });

  test("rejects newgroup when the message does not contain a Feishu open_id", async () => {
    const { controller, runtime, outbound } = fixture();

    await controller.onMessage(message("/newgroup 广州天气"));

    expect(outbound.createGroup).not.toHaveBeenCalled();
    expect(runtime.createSession).not.toHaveBeenCalled();
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:c1",
      expect.stringContaining("具有 open_id 的飞书用户"),
    );
  });

  test("opens the unified Agent tab without a current task and switches the default in place", async () => {
    const { controller, outbound, store } = fixture();

    await controller.onMessage({ messageId: "list-agents", contextKey: "chat_id:c1", text: "/agent" });

    expect(outbound.sendInteractiveCard).toHaveBeenCalledWith("chat_id:c1", expect.any(Object));
    let card = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    let serialized = JSON.stringify(card);
    expect(serialized).toContain("运行设置");
    expect(serialized).toContain('"tag":"markdown","content":"Agent"');
    expect(serialized).toContain('"tag":"markdown","content":"`codex`"');
    expect(serialized).toContain('"tag":"markdown","content":"`acp`"');
    expect(serialized).not.toContain("`codex` · Codex");
    expect(serialized).not.toContain("`acp` · ACP");
    expect(serialized).toContain("> 只影响新建任务，不切换当前任务。");
    expect(serialized).toContain('"action":"settings_agent_select"');
    expect(serialized).not.toContain('"tab":"model"');
    expect(serialized).not.toContain('"sessionId"');

    await controller.onCardAction({
      actionId: "select-agent-acp",
      contextKey: "chat_id:c1",
      messageId: "om_agent",
      value: {
        action: "settings_agent_select",
        contextKey: "chat_id:c1",
        agent: "acp",
      },
    });

    expect(store.getUserContext("chat_id:c1")?.defaultAgent).toBe("acp");
    expect(outbound.updateInteractiveCard).toHaveBeenCalledWith("om_agent", expect.any(Object));
    card = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    serialized = JSON.stringify(card);
    expect(serialized).toContain("默认 Agent 已切换为 `acp`，从下一次新建任务生效");
    expect(serialized).toContain("**默认 Agent**：`acp`");
    expect(serialized).toContain("✅ 当前");
  });

  test("creates a Desktop-compatible projectless workspace when a new Codex task omits cwd", async () => {
    const { controller, runtime } = fixture();
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-projectless-home-"));
    tempDirs.push(home);
    vi.spyOn(os, "homedir").mockReturnValue(home);

    await controller.onMessage(message("/new"));

    const input = (runtime.createSession as ReturnType<typeof vi.fn>).mock.calls[0]?.[0];
    const projectlessRoot = path.join(home, "Documents", "Codex");
    const relativeCwd = path.relative(projectlessRoot, input.cwd);
    expect(relativeCwd).toMatch(/^\d{4}-\d{2}-\d{2}[\\/]new-chat$/);
    expect(input.cwd).not.toBe(projectlessRoot);
    expect(fs.statSync(input.cwd).isDirectory()).toBe(true);
    expect(fs.statSync(path.join(input.cwd, "work")).isDirectory()).toBe(true);
    expect(fs.statSync(path.join(input.cwd, "outputs")).isDirectory()).toBe(true);
  });

  test("inherits the current project directory when new omits cwd", async () => {
    const { controller, runtime } = fixture();
    const project = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-project-"));
    tempDirs.push(project);

    await controller.onMessage(message(`/new --dir "${project}"`));
    await controller.onMessage({ messageId: "new-in-project", contextKey: "chat_id:c1", text: "/new" });

    expect((runtime.createSession as ReturnType<typeof vi.fn>).mock.calls[1]?.[0]).toMatchObject({
      cwd: project,
    });
  });

  test("forces a fresh projectless workspace with /new --nodir from a project task", async () => {
    const { controller, runtime } = fixture();
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-projectless-home-"));
    const project = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-project-"));
    tempDirs.push(home, project);
    vi.spyOn(os, "homedir").mockReturnValue(home);

    await controller.onMessage(message(`/new --dir "${project}"`));
    await controller.onMessage({
      messageId: "new-forced-projectless",
      contextKey: "chat_id:c1",
      text: "/new Detached task --nodir",
    });

    const input = (runtime.createSession as ReturnType<typeof vi.fn>).mock.calls[1]?.[0];
    const projectlessRoot = path.join(home, "Documents", "Codex");
    expect(path.relative(projectlessRoot, input.cwd)).toMatch(
      /^\d{4}-\d{2}-\d{2}[\\/]detached-task$/,
    );
    expect(input.cwd).not.toBe(project);
    expect(fs.statSync(path.join(input.cwd, "work")).isDirectory()).toBe(true);
    expect(fs.statSync(path.join(input.cwd, "outputs")).isDirectory()).toBe(true);
  });

  test("creates a fresh projectless workspace when new is sent from a projectless task", async () => {
    const { controller, runtime } = fixture();
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-projectless-home-"));
    tempDirs.push(home);
    vi.spyOn(os, "homedir").mockReturnValue(home);

    await controller.onMessage(message("/new"));
    await controller.onMessage({ messageId: "new-projectless-again", contextKey: "chat_id:c1", text: "/new" });

    const firstCwd = (runtime.createSession as ReturnType<typeof vi.fn>).mock.calls[0]?.[0].cwd;
    const secondCwd = (runtime.createSession as ReturnType<typeof vi.fn>).mock.calls[1]?.[0].cwd;
    const projectlessRoot = path.join(home, "Documents", "Codex");
    expect(path.relative(projectlessRoot, firstCwd)).toMatch(/^\d{4}-\d{2}-\d{2}[\\/]new-chat$/);
    expect(path.relative(projectlessRoot, secondCwd)).toMatch(/^\d{4}-\d{2}-\d{2}[\\/]new-chat-2$/);
    expect(secondCwd).not.toBe(firstCwd);
  });

  test("keeps the first ordinary prompt as the task title fallback", async () => {
    const { controller, store } = fixture();

    await controller.onMessage(message("  inspect\n this repo  "));
    await controller.onMessage(message("also update docs"));

    expect(store.listSessions("chat_id:c1")[0]?.title).toBe("inspect this repo");
  });

  test("persists runtime title metadata and refreshes the turn presenter", async () => {
    const { controller, store, presenter, listeners } = fixture();
    await controller.onMessage(message("/new"));
    const sessionId = store.listSessions("chat_id:c1")[0]!.localSessionId;

    for (const listener of listeners) {
      listener({ type: "session_metadata_updated", sessionId, title: "Generated title" });
    }

    await vi.waitFor(() => expect(store.getSession(sessionId)?.title).toBe("Generated title"));
    expect(presenter.onEvent).not.toHaveBeenCalled();
    expect(presenter.updateSessionTitle).toHaveBeenCalledWith(sessionId, "Generated title");
  });

  test("renames the current task and refreshes its presentation", async () => {
    const { controller, runtime, store, presenter, outbound } = fixture();
    await controller.onMessage(message("/new"));
    const sessionId = store.listSessions("chat_id:c1")[0]!.localSessionId;

    await controller.onMessage(message("/title 修复会话列表时间"));

    expect(runtime.setTitle).toHaveBeenCalledWith(sessionId, "修复会话列表时间");
    expect(store.getSession(sessionId)?.title).toBe("修复会话列表时间");
    expect(presenter.updateSessionTitle).toHaveBeenCalledWith(sessionId, "修复会话列表时间");
    expect(outbound.sendText).toHaveBeenCalledWith("chat_id:c1", "已将当前任务标题修改为：修复会话列表时间");
  });

  test.each([
    ["No project · codex · custom title", "custom title"],
    ["custom title", "custom title"],
    ["完全自定义的群名 🧪", "完全自定义的群名 🧪"],
    ["No project · different-agent · custom title", "No project · different-agent · custom title"],
  ])("renames a task with a custom group format from %s", async (afterName, expectedTitle) => {
    const { controller, runtime, store, config } = fixture();
    config.feishu.groupNameFormat = {
      project: "Project {project} · {agent} · {taskname}",
      projectless: "No project · {agent} · {taskname}",
      dateFormat: "MM-dd",
    };
    await controller.onMessage(groupMessage("rename_custom_group", "old title"));
    const sessionId = store.getUserContext("chat_id:rename_custom_group")!.currentSessionId!;

    await controller.onChatUpdated({
      chatId: "rename_custom_group",
      beforeName: "No project · codex · old title",
      afterName,
    });

    expect(runtime.setTitle).toHaveBeenCalledWith(sessionId, expectedTitle);
    expect(store.getSession(sessionId)?.title).toBe(expectedTitle);
  });

  test("renames the group-bound current task when the Feishu group name changes", async () => {
    const { controller, runtime, store, presenter, outbound } = fixture();
    await controller.onMessage(groupMessage("rename_group", "old title"));
    const sessionId = store.getUserContext("chat_id:rename_group")!.currentSessionId!;
    const sentMessageCount = (outbound.sendText as ReturnType<typeof vi.fn>).mock.calls.length;

    await controller.onChatUpdated({
      chatId: "rename_group",
      beforeName: "[codex] [dev\\agent-bot] old title",
      afterName: "[Codex] [dev\\agent-bot] abc",
    });

    expect(runtime.setTitle).toHaveBeenCalledWith(sessionId, "abc");
    expect(store.getSession(sessionId)?.title).toBe("abc");
    expect(presenter.updateSessionTitle).toHaveBeenCalledWith(sessionId, "abc");
    expect(outbound.sendText).toHaveBeenCalledTimes(sentMessageCount);
  });

  test("keeps supporting group names without a project prefix when renaming a task", async () => {
    const { controller, runtime, store } = fixture();
    await controller.onMessage(groupMessage("rename_legacy_group", "old title"));
    const sessionId = store.getUserContext("chat_id:rename_legacy_group")!.currentSessionId!;

    await controller.onChatUpdated({
      chatId: "rename_legacy_group",
      beforeName: "[codex] old title",
      afterName: "[Codex] legacy title",
    });

    expect(runtime.setTitle).toHaveBeenCalledWith(sessionId, "legacy title");
    expect(store.getSession(sessionId)?.title).toBe("legacy title");
  });

  test.each([
    ["新的任务名", "新的任务名"],
    ["  新的   任务名  ", "新的 任务名"],
    ["[项目] 新的任务名", "[项目] 新的任务名"],
    ["[acp] 新的任务名", "[acp] 新的任务名"],
    ["[codex]", "[codex]"],
    ["[codex] [项目]", "[codex] [项目]"],
    ["[其他] [项目]", "[其他] [项目]"],
    ["[Codex] 保留前缀", "保留前缀"],
    ["[Codex] [项目] 保留前缀", "保留前缀"],
  ])("renames a task from group name %s without requiring a format", async (afterName, expectedTitle) => {
    const { controller, runtime, store, presenter, outbound } = fixture();
    await controller.onMessage(groupMessage("rename_freeform", "current title"));
    const sessionId = store.getUserContext("chat_id:rename_freeform")!.currentSessionId!;
    const sentMessageCount = vi.mocked(outbound.sendText).mock.calls.length;

    await controller.onChatUpdated({
      chatId: "rename_freeform",
      beforeName: "[codex] [项目] current title",
      afterName,
    });

    expect(runtime.setTitle).toHaveBeenCalledWith(sessionId, expectedTitle);
    expect(store.getSession(sessionId)?.title).toBe(expectedTitle);
    expect(store.getSession(sessionId)?.agentName).toBe("codex");
    expect(presenter.updateSessionTitle).toHaveBeenCalledWith(sessionId, expectedTitle);
    expect(outbound.sendText).toHaveBeenCalledTimes(sentMessageCount);
  });

  test.each([false, true])("renames a project-bound task after removing its group name prefixes (custom format: %s)", async (customFormat) => {
    const { controller, runtime, store, config } = fixture();
    if (customFormat) config.feishu.groupNameFormat = {
      project: "{agent} · {project} · {taskname}",
      projectless: "{agent} · {taskname}",
      dateFormat: "MM-dd",
    };
    await controller.onMessage(groupMessage("rename_project", `/new old title --dir "${process.cwd()}"`));
    const sessionId = store.getUserContext("chat_id:rename_project")!.currentSessionId!;

    await controller.onChatUpdated({ chatId: "rename_project", afterName: "无前缀新标题" });

    expect(runtime.setTitle).toHaveBeenCalledWith(sessionId, "无前缀新标题");
    expect(store.getSession(sessionId)?.title).toBe("无前缀新标题");
    expect(store.getSession(sessionId)?.cwd).toBe(process.cwd());
  });

  test("ignores group renames with no bound task, a closed task, an empty title or an unchanged title", async () => {
    const { controller, runtime, store } = fixture();
    await controller.onMessage(groupMessage("rename_guard", "current title"));
    const sessionId = store.getUserContext("chat_id:rename_guard")!.currentSessionId!;

    await controller.onChatUpdated({
      chatId: "rename_guard",
      beforeName: "[codex] current title",
      afterName: "   ",
    });
    await controller.onChatUpdated({
      chatId: "empty_group",
      beforeName: "[codex] old",
      afterName: "no task",
    });
    await controller.onChatUpdated({
      chatId: "rename_guard",
      beforeName: "[codex] anything",
      afterName: "current title",
    });
    await controller.onChatUpdated({ chatId: "rename_guard", afterName: "[codex] current title" });
    store.createSession({ localSessionId: "closed-rename", contextKey: "chat_id:rename_guard", agentName: "codex", cwd: process.cwd(), status: "closed" });
    store.setCurrentSession("chat_id:rename_guard", "closed-rename");
    await controller.onChatUpdated({ chatId: "rename_guard", afterName: "closed task name" });

    expect(runtime.setTitle).not.toHaveBeenCalled();
    expect(store.getSession(sessionId)?.title).toBe("current title");
  });

  test("group renames without prefixes affect only the current group task, not topics or history", async () => {
    const { controller, runtime, store } = fixture();
    await controller.onMessage(groupMessage("rename_scope", "/new old task"));
    const oldId = store.getUserContext("chat_id:rename_scope")!.currentSessionId!;
    await controller.onMessage(groupMessage("rename_scope", "/new current task"));
    const currentId = store.getUserContext("chat_id:rename_scope")!.currentSessionId!;
    await controller.onMessage(threadMessage("rename_scope", "group", "topic", "root", "/new topic task"));
    const topicId = store.getUserContext("chat_id:rename_scope:thread_id:topic")!.currentSessionId!;

    await controller.onChatUpdated({ chatId: "rename_scope", afterName: "新群名" });

    expect(runtime.setTitle).toHaveBeenCalledExactlyOnceWith(currentId, "新群名");
    expect(store.getChatContext("chat_id:rename_scope")?.name).toBe("新群名");
    expect(controller.controlWorkspaceFeishuContext(store.getSession(topicId)!)).toBe("chat_id:rename_scope:thread_id:topic");
    expect(store.getSession(currentId)?.title).toBe("新群名");
    expect(store.getSession(oldId)?.title).toBe("old task");
    expect(store.getSession(topicId)?.title).toBe("topic task");
  });

  test("rejects title changes when there is no current task", async () => {
    const { controller, runtime, outbound } = fixture();

    await controller.onMessage(message("/title 尚不存在的任务"));

    expect(runtime.setTitle).not.toHaveBeenCalled();
    expect(outbound.sendText).toHaveBeenCalledWith("chat_id:c1", expect.stringContaining("当前没有任务"));
  });

  test("ignores a duplicate inbound message id", async () => {
    const { controller, runtime, outbound } = fixture();
    const duplicate = { messageId: "same-event", contextKey: "chat_id:c1", text: "inspect" };
    await controller.onMessage(duplicate);
    await controller.onMessage(duplicate);
    expect(runtime.startTurn).toHaveBeenCalledOnce();
    expect(outbound.addReaction).toHaveBeenCalledOnce();
  });

  test("continues processing when the received-message reaction fails", async () => {
    const { controller, runtime, outbound } = fixture();
    (outbound.addReaction as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("missing reaction scope"));

    await controller.onMessage(message("continue despite reaction failure"));

    expect(runtime.startTurn).toHaveBeenCalledOnce();
  });

  test("replaces every received reaction with DONE when the bound turn completes", async () => {
    const { controller, sessions, store, outbound, listeners } = fixture();
    let reactionSequence = 0;
    (outbound.addReaction as ReturnType<typeof vi.fn>).mockImplementation(async () => `reaction_${++reactionSequence}`);

    await controller.onMessage(message("build it"));
    await controller.onMessage(message("also update docs"));
    const session = store.listSessions("chat_id:c1")[0]!;
    expect(store.getMessageReaction("m-build it")).toMatchObject({ turnId: "turn_1", status: "pending" });
    expect(store.getMessageReaction("m-also update docs")).toMatchObject({ turnId: "turn_1", status: "pending" });

    sessions.get(session.localSessionId)!.activeTurnId = undefined;
    for (const listener of listeners) {
      listener({ type: "turn_completed", sessionId: session.localSessionId, turnId: "turn_1", finalResponse: "done" });
    }

    await vi.waitFor(() => expect(store.getMessageReaction("m-build it")?.status).toBe("completed"));
    expect(store.getMessageReaction("m-also update docs")).toMatchObject({ emojiType: "DONE", status: "completed" });
    expect(outbound.addReaction).toHaveBeenCalledWith("m-build it", "DONE");
    expect(outbound.addReaction).toHaveBeenCalledWith("m-also update docs", "DONE");
    expect(outbound.deleteReaction).toHaveBeenCalledWith("m-build it", "reaction_1");
    expect(outbound.deleteReaction).toHaveBeenCalledWith("m-also update docs", "reaction_2");
  });

  test("a queued turn starts while the previous terminal presentation is pending", async () => {
    const { controller, sessions, remoteSessions, store, listeners, presenter, runtime, outbound } = fixture();
    vi.mocked(outbound.addReaction!).mockResolvedValue("reaction");
    let release!: () => void;
    const delivery = new Promise<void>(resolve => { release = resolve; });
    vi.mocked(presenter.onEvent).mockImplementation(async event => {
      if (event.type === "turn_completed") await delivery;
    });
    await controller.onMessage(message("first"));
    const id = store.getUserContext("chat_id:c1")!.currentSessionId!;
    await controller.onMessage(message("/queue second"));
    sessions.get(id)!.activeTurnId = undefined;
    Object.assign(remoteSessions[0]!, { status: "idle", lastTurnStatus: "completed" });
    vi.mocked(runtime.startTurn).mockImplementationOnce(async () => {
      sessions.get(id)!.activeTurnId = "turn_2";
      for (const listener of listeners) listener({ type: "turn_started", sessionId: id, turnId: "turn_2", startedAt: 2 });
      return "turn_2";
    });
    for (const listener of listeners) listener({ type: "turn_completed", sessionId: id, turnId: "turn_1", finalResponse: "done" });
    try {
      await vi.waitFor(() => expect(store.getSession(id)?.lastTurnId).toBe("turn_2"));
      expect(store.getMessageReaction("m-first")?.status).toBe("pending");
    } finally {
      release();
    }
    await vi.waitFor(() => expect(store.getMessageReaction("m-first")?.status).toBe("completed"));
    expect(store.getSession(id)).toMatchObject({ status: "running", lastTurnId: "turn_2", lastTurnStatus: "running" });
    expect(runtime.startTurn).toHaveBeenCalledTimes(2);
  });

  test("keeps the received reaction pending when terminal presentation fails", async () => {
    const { controller, sessions, store, listeners, presenter, outbound } = fixture();
    (outbound.addReaction as ReturnType<typeof vi.fn>).mockResolvedValueOnce("reaction_on_it");
    (presenter.onEvent as ReturnType<typeof vi.fn>).mockImplementation(async (event: RuntimeEvent) => {
      if (event.type === "turn_completed") throw new Error("terminal presentation failed");
    });

    await controller.onMessage(message("build it safely"));
    const session = store.listSessions("chat_id:c1")[0]!;
    sessions.get(session.localSessionId)!.activeTurnId = undefined;
    for (const listener of listeners) {
      listener({ type: "turn_completed", sessionId: session.localSessionId, turnId: "turn_1", finalResponse: "done" });
    }

    await vi.waitFor(() => expect(store.getSession(session.localSessionId)?.status).toBe("ready"));
    expect(store.getMessageReaction("m-build it safely")).toMatchObject({
      emojiType: "OnIt",
      status: "pending",
    });
    expect(outbound.addReaction).not.toHaveBeenCalledWith("m-build it safely", "DONE");
  });

  test("uses CrossMark for the original prompt when its turn is cancelled", async () => {
    const { controller, sessions, store, outbound, listeners } = fixture();
    (outbound.addReaction as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce("reaction_on_it")
      .mockResolvedValueOnce("reaction_cancelled");

    await controller.onMessage(message("long task"));
    const session = store.listSessions("chat_id:c1")[0]!;
    sessions.get(session.localSessionId)!.activeTurnId = undefined;
    for (const listener of listeners) {
      listener({ type: "turn_cancelled", sessionId: session.localSessionId, turnId: "turn_1" });
    }

    await vi.waitFor(() => expect(store.getMessageReaction("m-long task")?.status).toBe("cancelled"));
    expect(outbound.addReaction).toHaveBeenLastCalledWith("m-long task", "CrossMark");
    expect(outbound.deleteReaction).toHaveBeenCalledWith("m-long task", "reaction_on_it");
  });

  test("does not revive a cancelled turn from a delayed start notification", async () => {
    const { controller, store, outbound, listeners, presenter, sessions } = fixture();
    (outbound.addReaction as ReturnType<typeof vi.fn>).mockResolvedValue("reaction_on_it");
    let releaseCancelledPresentation!: () => void;
    const cancelledPresentation = new Promise<void>((resolve) => { releaseCancelledPresentation = resolve; });
    (presenter.onEvent as ReturnType<typeof vi.fn>).mockImplementation(async (event: RuntimeEvent) => {
      if (event.type === "turn_cancelled") await cancelledPresentation;
    });

    await controller.onMessage(message("keep running"));
    const session = store.listSessions("chat_id:c1")[0]!;
    sessions.get(session.localSessionId)!.activeTurnId = undefined;
    for (const listener of listeners) {
      listener({ type: "turn_cancelled", sessionId: session.localSessionId, turnId: "turn_1" });
    }
    await vi.waitFor(() => expect(presenter.onEvent).toHaveBeenCalledWith(expect.objectContaining({
      type: "turn_cancelled",
      turnId: "turn_1",
    })));
    for (const listener of listeners) {
      listener({
        type: "turn_started",
        sessionId: session.localSessionId,
        turnId: "turn_1",
        startedAt: Date.now(),
      });
    }
    releaseCancelledPresentation();

    await vi.waitFor(() => expect(store.getMessageReaction("m-keep running")?.status).toBe("cancelled"));
    expect(store.getSession(session.localSessionId)?.lastTurnStatus).toBe("cancelled");
    expect(outbound.addReaction).toHaveBeenCalledWith("m-keep running", "CrossMark");
  });

  test.each([false, true])("retains appended image paths for Preview after steering (reconciled: %s)", async (reconciled) => {
    const { controller, runtime, presenter, store } = fixture();
    await controller.onMessage(message("keep working"));
    const sessionId = store.getUserContext("chat_id:c1")!.currentSessionId!;
    if (reconciled) {
      vi.mocked(runtime.steerTurn).mockRejectedValueOnce(new TurnNotSubmittedError(new Error("Stale turn")));
      vi.mocked(runtime.synchronizeSession).mockImplementation(async () => {
        const session = runtime.getSession(sessionId)!;
        session.activeTurnId = "turn_reconciled";
        return session;
      });
    }
    await controller.onMessage({ messageId: "om_steer_image", contextKey: "chat_id:c1", text: "See the screenshot", images: [{ imageKey: "img_steer" }] });
    const turnId = reconciled ? "turn_reconciled" : "turn_1";
    const paths = [path.join(process.cwd(), "img_steer.png")];
    expect(runtime.steerTurn).toHaveBeenLastCalledWith(sessionId, turnId, { text: "See the screenshot", localImagePaths: paths });
    expect(presenter.appendSteerMessage).toHaveBeenCalledWith(sessionId, turnId, "See the screenshot", "om_steer_image", paths);
  });

  test("plain text steers an active turn, inserts it into the thinking card, and stop bypasses prompt completion", async () => {
    const { controller, runtime, outbound, presenter, store } = fixture();
    await controller.onMessage(message("build it"));
    const sessionId = store.getUserContext("chat_id:c1")!.currentSessionId!;
    const attemptId = store.findIncompleteTurnAttemptForSession(sessionId)!.attemptId;
    await controller.onMessage(message("also update docs"));
    await controller.onMessage(message("/stop"));

    expect(runtime.steerTurn).toHaveBeenCalledWith(expect.any(String), "turn_1", "also update docs");
    expect(presenter.appendSteerMessage).toHaveBeenCalledWith(
      sessionId,
      "turn_1",
      "also update docs",
      "m-also update docs",
    );
    expect(runtime.interruptRemoteTurn).toHaveBeenCalledWith("thr_1", "turn_1", { sessionId, userStop: true });
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:c1",
      "已发送停止信号，任务会自动停止。",
    );
    expect(store.getTurnAttempt(attemptId)?.status).toBe("cancelling");
  });

  test("retains durable cancellation intent when a user interrupt request fails", async () => {
    const { controller, runtime, store } = fixture();
    await controller.onMessage(message("keep working if stop fails"));
    const sessionId = store.getUserContext("chat_id:c1")!.currentSessionId!;
    const attemptId = store.findIncompleteTurnAttemptForSession(sessionId)!.attemptId;
    (runtime.interruptRemoteTurn as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error("App Server control request failed"),
    );

    await controller.onMessage(message("/stop"));

    expect(store.getTurnAttempt(attemptId)?.status).toBe("cancelling");
  });

  test("reads a missing local turn from the current Codex task before interrupting", async () => {
    const { controller, runtime, sessions, store, outbound } = fixture();
    await controller.onMessage(message("build it"));
    const sessionId = store.getOrCreateUserContext("chat_id:c1", "codex").currentSessionId!;
    sessions.get(sessionId)!.activeTurnId = undefined;

    await controller.onMessage({ messageId: "stop-synchronized", contextKey: "chat_id:c1", text: "/stop" });

    expect(runtime.interruptRemoteTurn).toHaveBeenCalledWith("thr_1", "turn_1");
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:c1",
      "已发送停止信号，任务会自动停止。",
    );
  });

  test("interrupts the active turn of the current task even when another client started it", async () => {
    const { controller, runtime, sessions, remoteSessions, store, outbound } = fixture();
    await controller.onMessage(message("build it"));
    const sessionId = store.getOrCreateUserContext("chat_id:c1", "codex").currentSessionId!;
    sessions.get(sessionId)!.activeTurnId = undefined;
    Object.assign(remoteSessions.find((remote) => remote.id === "thr_1")!, {
      status: "active",
      lastTurnId: "turn_from_another_client",
      lastTurnStatus: "inProgress",
    });

    await controller.onMessage({ messageId: "stop-different-turn", contextKey: "chat_id:c1", text: "/stop" });

    expect(runtime.interruptRemoteTurn).toHaveBeenCalledWith("thr_1", "turn_from_another_client");
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:c1",
      "已发送停止信号，任务会自动停止。",
    );
  });

  test("interrupts the current externally created task without loading it locally", async () => {
    const { controller, runtime, remoteSessions, store, outbound } = fixture();
    remoteSessions.push({
      id: "external_current",
      title: "External task",
      cwd: "D:\\work\\external",
      source: "cli",
      status: "idle",
      lastTurnId: "turn_old",
      lastTurnStatus: "completed",
    });
    await controller.onMessage(message("/switch external_current"));
    const currentSessionId = store.getOrCreateUserContext("chat_id:c1", "codex").currentSessionId!;
    expect(runtime.getSession(currentSessionId)).toBeUndefined();
    Object.assign(remoteSessions.find((remote) => remote.id === "external_current")!, {
      status: "active",
      lastTurnId: "turn_external_active",
      lastTurnStatus: "inProgress",
    });

    await controller.onMessage({ messageId: "stop-external-current", contextKey: "chat_id:c1", text: "/stop" });

    expect(runtime.interruptRemoteTurn).toHaveBeenCalledWith("external_current", "turn_external_active");
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:c1",
      "已发送停止信号，任务会自动停止。",
    );
  });

  test("read-only commands bypass a blocked prompt queue", async () => {
    const { controller, runtime, outbound } = fixture();
    await controller.onMessage(message("build it"));
    let releaseSteer!: () => void;
    (runtime.steerTurn as ReturnType<typeof vi.fn>).mockImplementationOnce(
      () => new Promise<void>((resolve) => { releaseSteer = resolve; }),
    );

    const blockedPrompt = controller.onMessage(message("also update docs"));
    await vi.waitFor(() => expect(runtime.steerTurn).toHaveBeenCalled());
    await controller.onMessage(message("/help"));

    expect(outbound.sendInteractiveCard).toHaveBeenCalledWith(
      "chat_id:c1",
      expect.objectContaining({ header: expect.objectContaining({ title: expect.objectContaining({ content: "Agent Bot 使用帮助 · 1/2" }) }) }),
    );
    releaseSteer();
    await blockedPrompt;
  });

  test("/queue can enqueue while a normal steer request is blocked", async () => {
    const { controller, runtime, outbound, presenter, store } = fixture();
    await controller.onMessage(message("build it"));
    const sessionId = store.getUserContext("chat_id:c1")!.currentSessionId!;
    let releaseSteer!: () => void;
    (runtime.steerTurn as ReturnType<typeof vi.fn>).mockImplementationOnce(
      () => new Promise<void>((resolve) => { releaseSteer = resolve; }),
    );

    const blockedPrompt = controller.onMessage(message("also update docs"));
    await vi.waitFor(() => expect(runtime.steerTurn).toHaveBeenCalled());
    await controller.onMessage(message("/queue run tests afterwards"));

    expect(store.listQueuedPrompts(sessionId).map((prompt) => prompt.text)).toEqual([
      "run tests afterwards",
    ]);
    expect(presenter.appendSteerMessage).not.toHaveBeenCalledWith(
      sessionId,
      expect.any(String),
      "run tests afterwards",
      expect.any(String),
    );
    expect(outbound.sendInteractiveCard).toHaveBeenCalledWith(
      "chat_id:c1",
      expect.objectContaining({ header: expect.objectContaining({ title: expect.objectContaining({ content: "排队 Prompt · 1" }) }) }),
    );
    releaseSteer();
    await blockedPrompt;
  });

  test("safe restart bypasses a blocked prompt queue", async () => {
    const { controller, runtime, restart } = fixture();
    await controller.onMessage(message("build it"));
    let releaseSteer!: () => void;
    (runtime.steerTurn as ReturnType<typeof vi.fn>).mockImplementationOnce(
      () => new Promise<void>((resolve) => { releaseSteer = resolve; }),
    );

    const blockedPrompt = controller.onMessage(message("also update docs"));
    await vi.waitFor(() => expect(runtime.steerTurn).toHaveBeenCalled());
    await controller.onMessage(message("/restart"));

    expect(restart).toHaveBeenCalledWith("chat_id:c1", false, undefined);
    releaseSteer();
    await blockedPrompt;
  });

  test("passes --force to the restart lifecycle", async () => {
    const { controller, restart } = fixture();

    await controller.onMessage(message("/restart --force"));

    expect(restart).toHaveBeenCalledWith("chat_id:c1", true, undefined);
  });

  test("requires a card click before releasing an idle App Server", async () => {
    const { controller, runtime, outbound } = fixture();
    await controller.onMessage(message("/new"));
    vi.mocked(runtime.release!).mockClear();
    vi.mocked(outbound.sendInteractiveCard).mockClear();
    vi.mocked(outbound.updateInteractiveCard).mockClear();
    vi.useFakeTimers();

    try {
      await controller.onMessage(message("/release"));

      expect(runtime.release).not.toHaveBeenCalled();
      const confirmationCard = vi.mocked(outbound.sendInteractiveCard).mock.calls.at(-1)?.[1];
      expect(confirmationCard).toMatchObject({
        header: { template: "orange", title: { content: "确认释放" } },
      });
      expect(JSON.stringify(confirmationCard)).toContain("**状态**：可以释放");
      expect(JSON.stringify(confirmationCard)).toContain('"content":"Release"');
      expect(JSON.stringify(confirmationCard)).toContain("Cancel");

      await vi.advanceTimersByTimeAsync(60_000);
      expect(runtime.release).not.toHaveBeenCalled();

      await controller.onCardAction({
        actionId: "confirm-idle-release",
        contextKey: "chat_id:c1",
        messageId: "card",
        value: {
          action: "app_server_release_now",
          contextKey: "chat_id:c1",
          scheduleId: 1,
          agentName: "codex",
        },
      });

      expect(runtime.release).toHaveBeenCalledWith({ force: true });
      const finalCard = vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)?.[1];
      expect(finalCard).toMatchObject({
        header: { template: "green", title: { content: "任务已释放" } },
      });
      expect(JSON.stringify(finalCard)).toContain("Retry");
    } finally {
      vi.useRealTimers();
    }
  });

  test("cancels a pending idle App Server release from its card", async () => {
    const { controller, runtime, outbound } = fixture();
    await controller.onMessage(message("/new"));
    vi.mocked(runtime.release!).mockClear();
    vi.mocked(outbound.updateInteractiveCard).mockClear();
    vi.useFakeTimers();

    try {
      await controller.onMessage(message("/release"));
      await controller.onCardAction({
        actionId: "cancel-release",
        contextKey: "chat_id:c1",
        messageId: "card",
        value: {
          action: "app_server_release_cancel",
          contextKey: "chat_id:c1",
          scheduleId: 1,
          agentName: "codex",
        },
      });

      const cancelledCard = vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)?.[1];
      expect(cancelledCard).toMatchObject({
        header: { template: "grey", title: { content: "已取消释放" } },
      });
      expect(JSON.stringify(cancelledCard)).toContain("Agent Bot 将继续保持当前任务连接");
      await vi.advanceTimersByTimeAsync(6_000);
      expect(runtime.release).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  test("releases an idle App Server without reporting interrupted work after confirmation", async () => {
    const { controller, runtime, outbound } = fixture();
    await controller.onMessage(message("/new"));
    vi.mocked(runtime.release!).mockClear();
    vi.mocked(outbound.updateInteractiveCard).mockClear();
    vi.useFakeTimers();

    try {
      await controller.onMessage(message("/release"));
      await controller.onCardAction({
        actionId: "release-idle-now",
        contextKey: "chat_id:c1",
        messageId: "card",
        value: {
          action: "app_server_release_now",
          contextKey: "chat_id:c1",
          scheduleId: 1,
          agentName: "codex",
        },
      });

      expect(runtime.release).toHaveBeenCalledWith({ force: true });
      const releasedCard = vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)?.[1];
      expect(releasedCard).toMatchObject({
        header: { template: "green", title: { content: "任务已释放" } },
      });
      expect(JSON.stringify(releasedCard)).not.toContain("执行中的任务已中断");
    } finally {
      vi.useRealTimers();
    }
  });

  test("lets cancellation win while the card is updating to the releasing state", async () => {
    const { controller, runtime, outbound } = fixture();
    await controller.onMessage(message("/new"));
    vi.mocked(runtime.release!).mockClear();
    let markReleasingUpdate!: () => void;
    let finishReleasingUpdate!: () => void;
    const releasingUpdateStarted = new Promise<void>((resolve) => { markReleasingUpdate = resolve; });
    const releasingUpdateGate = new Promise<void>((resolve) => { finishReleasingUpdate = resolve; });
    vi.mocked(outbound.updateInteractiveCard).mockImplementation(async (_messageId, card) => {
      const title = (card.header as { title?: { content?: string } } | undefined)?.title?.content;
      if (title === "正在释放") {
        markReleasingUpdate();
        await releasingUpdateGate;
      }
    });
    await controller.onMessage(message("/release"));
    const release = controller.onCardAction({
      actionId: "release-during-update",
      contextKey: "chat_id:c1",
      messageId: "card",
      value: {
        action: "app_server_release_now",
        contextKey: "chat_id:c1",
        scheduleId: 1,
        agentName: "codex",
      },
    });
    await releasingUpdateStarted;

    const cancellation = controller.onCardAction({
      actionId: "cancel-release-during-update",
      contextKey: "chat_id:c1",
      messageId: "card",
      value: {
        action: "app_server_release_cancel",
        contextKey: "chat_id:c1",
        scheduleId: 1,
        agentName: "codex",
      },
    });
    finishReleasingUpdate();
    await Promise.all([release, cancellation]);

    expect(runtime.release).not.toHaveBeenCalled();
    const cancelledCard = vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)?.[1];
    expect(cancelledCard).toMatchObject({
      header: { template: "grey", title: { content: "已取消释放" } },
    });
  });

  test("keeps waiting for confirmation after App Server tasks finish", async () => {
    const { controller, runtime, outbound, sessions, listeners, store } = fixture();
    await controller.onMessage(message("build it"));
    const sessionId = store.getUserContext("chat_id:c1")!.currentSessionId!;
    vi.mocked(runtime.release!).mockClear();
    vi.mocked(outbound.sendInteractiveCard).mockClear();

    await controller.onMessage(message("/release"));

    expect(runtime.release).not.toHaveBeenCalled();
    const waitingCard = vi.mocked(outbound.sendInteractiveCard).mock.calls.at(-1)?.[1];
    expect(waitingCard).toMatchObject({
      header: { template: "orange", title: { content: "等待释放" } },
    });
    expect(JSON.stringify(waitingCard)).toContain("1. `build it`");
    expect(JSON.stringify(waitingCard)).toContain("Release Now");

    store.updateRuntimeSession(sessionId, { title: "renamed active task" });
    await vi.waitFor(() => {
      const cards = vi.mocked(outbound.updateInteractiveCard).mock.calls.map((call) => JSON.stringify(call[1]));
      expect(cards.some((card) => card.includes("1. `renamed active task`"))).toBe(true);
    }, { timeout: 2_000 });

    sessions.get(sessionId)!.activeTurnId = undefined;
    for (const listener of listeners) {
      listener({ type: "turn_completed", sessionId, turnId: "turn_1", finalResponse: "done" });
    }

    await vi.waitFor(() => {
      const readyCard = vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)?.[1];
      expect(readyCard).toMatchObject({
        header: { template: "orange", title: { content: "确认释放" } },
      });
      expect(JSON.stringify(readyCard)).toContain('"content":"Release"');
    }, { timeout: 2_000 });
    expect(runtime.release).not.toHaveBeenCalled();
  });

  test("releases App Server tasks immediately from the waiting card and clears queued Prompts", async () => {
    const { controller, runtime, outbound, store } = fixture();
    await controller.onMessage(message("build it"));
    const sessionId = store.getUserContext("chat_id:c1")!.currentSessionId!;
    store.enqueuePrompt({
      promptId: "queued-before-release",
      localSessionId: sessionId,
      contextKey: "chat_id:c1",
      text: "run later",
      messageId: "om-queued-before-release",
    });
    vi.mocked(runtime.release!).mockClear();

    await controller.onMessage(message("/release"));
    await controller.onCardAction({
      actionId: "release-now",
      contextKey: "chat_id:c1",
      messageId: "card",
      value: {
        action: "app_server_release_now",
        contextKey: "chat_id:c1",
        scheduleId: 1,
        agentName: "codex",
      },
    });

    expect(runtime.release).toHaveBeenCalledWith({ force: true });
    expect(store.countQueuedPrompts(sessionId)).toBe(0);
    const finalCard = vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)?.[1];
    expect(finalCard).toMatchObject({
      header: { template: "green", title: { content: "任务已释放" } },
    });
    expect(JSON.stringify(finalCard)).toContain("执行中的任务已中断");
  });

  test("passes the requesting topic message to the restart lifecycle", async () => {
    const { controller, restart, store } = fixture();
    const contextKey = "chat_id:c1:thread_id:topic_restart";
    store.getOrCreateUserContext(contextKey, "codex");
    store.createSession({
      localSessionId: "session_restart_topic",
      contextKey,
      agentName: "codex",
      cwd: process.cwd(),
      status: "ready",
    });
    store.setCurrentSession(contextKey, "session_restart_topic");

    await controller.onMessage(threadMessage(
      "c1",
      "group",
      "topic_restart",
      "om_topic_root",
      "/restart",
    ));

    expect(restart).toHaveBeenCalledWith(contextKey, false, {
      messageId: "m-topic_restart-/restart",
      replyInThread: true,
    });
  });

  test("lazily resumes a persisted session before starting the next turn", async () => {
    const { controller, runtime, store, remoteSessions } = fixture();
    remoteSessions.push({
      id: "thr_saved",
      cwd: process.cwd(),
      source: "agent-bot",
      status: "idle",
      lastTurnId: "turn_saved",
      lastTurnStatus: "completed",
    });
    store.getOrCreateUserContext("chat_id:c1", "codex");
    store.createSession({ localSessionId: "saved", contextKey: "chat_id:c1", agentName: "codex", cwd: process.cwd(), status: "ready" });
    store.updateRuntimeSession("saved", {
      runtimeKind: "codex",
      remoteSessionId: "thr_saved",
      lastTurnId: "turn_saved",
      lastTurnStatus: "completed",
      reasoningEffort: "high",
      permissionMode: "auto",
    });
    store.setCurrentSession("chat_id:c1", "saved");

    await controller.onMessage(message("continue"));
    expect(runtime.resumeSession).toHaveBeenCalledWith(expect.objectContaining({
      localSessionId: "saved",
      remoteSessionId: "thr_saved",
      reasoningEffort: "high",
      activeTurnId: undefined,
    }));
    expect(runtime.startTurn).toHaveBeenCalledWith("saved", "continue");
  });

  test("restores and reconciles a persisted running turn before handling a new prompt", async () => {
    const { controller, runtime, store, remoteSessions, outbound } = fixture();
    remoteSessions.push({
      id: "thr_running",
      cwd: process.cwd(),
      source: "agent-bot",
      status: "active",
      lastTurnId: "turn_saved",
      lastTurnStatus: "inProgress",
    });
    store.getOrCreateUserContext("chat_id:c1", "codex");
    store.createSession({
      localSessionId: "running",
      contextKey: "chat_id:c1",
      agentName: "codex",
      cwd: process.cwd(),
      status: "running",
    });
    store.updateRuntimeSession("running", {
      runtimeKind: "codex",
      remoteSessionId: "thr_running",
      lastTurnId: "turn_saved",
      lastTurnStatus: "running",
      permissionMode: "auto",
    });
    store.setCurrentSession("chat_id:c1", "running");

    await controller.onMessage(message("latest progress"));

    expect(runtime.resumeSession).toHaveBeenCalledWith(expect.objectContaining({
      localSessionId: "running",
      remoteSessionId: "thr_running",
      activeTurnId: "turn_saved",
    }));
    expect((outbound.sendText as ReturnType<typeof vi.fn>).mock.calls).toEqual([]);
    expect(runtime.steerTurn).toHaveBeenCalledWith("running", "turn_saved", "latest progress");
  });

  test("continues a restarted task when restoring the previous final answer fails", async () => {
    const { controller, runtime, store, remoteSessions, presenter } = fixture();
    remoteSessions.push({
      id: "thr_restored",
      cwd: process.cwd(),
      source: "agent-bot",
      status: "idle",
      lastTurnId: "turn_previous",
      lastTurnStatus: "completed",
    });
    store.getOrCreateUserContext("chat_id:c1", "codex");
    store.createSession({
      localSessionId: "restored",
      contextKey: "chat_id:c1",
      agentName: "codex",
      cwd: process.cwd(),
      status: "ready",
    });
    store.updateRuntimeSession("restored", {
      runtimeKind: "codex",
      remoteSessionId: "thr_restored",
      lastTurnId: "turn_previous",
      lastTurnStatus: "completed",
      permissionMode: "auto",
    });
    store.setCurrentSession("chat_id:c1", "restored");
    (presenter.resumeDelivery as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error("invalid persisted image card"),
    );

    await controller.onMessage(message("continue after restart"));

    expect(presenter.resumeDelivery).toHaveBeenCalledWith("restored", "chat_id:c1", "turn_previous");
    expect(runtime.resumeSession).toHaveBeenCalledWith(expect.objectContaining({
      localSessionId: "restored",
      remoteSessionId: "thr_restored",
    }));
    expect(runtime.startTurn).toHaveBeenCalledWith("restored", "continue after restart");
  });

  test("starts the first turn of a new Codex thread before it is materialized", async () => {
    const { controller, runtime } = fixture();
    await controller.onMessage(message("/new"));
    (runtime.inspectRemoteSessionActivity as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error(
        "thread/read failed: thread thr_1 is not materialized yet; includeTurns is unavailable before first user message",
      ),
    );

    await controller.onMessage(message("hello from the first turn"));

    expect(runtime.startTurn).toHaveBeenCalledWith(expect.any(String), "hello from the first turn");
    expect(runtime.synchronizeSession).not.toHaveBeenCalled();
  });

  test("starts a prompt on a completed large task without reading or synchronizing its full history", async () => {
    const { controller, runtime, sessions, remoteSessions, store } = fixture();
    await controller.onMessage(message("first prompt"));
    const sessionId = store.getUserContext("chat_id:c1")!.currentSessionId!;
    sessions.get(sessionId)!.activeTurnId = undefined;
    Object.assign(remoteSessions[0]!, {
      status: "idle",
      lastTurnId: "turn_1",
      lastTurnStatus: "completed",
    });
    store.updateSession(sessionId, { status: "ready" });
    store.updateRuntimeSession(sessionId, {
      lastTurnId: "turn_1",
      lastTurnStatus: "completed",
    });
    (runtime.readRemoteSession as ReturnType<typeof vi.fn>).mockClear();
    (runtime.inspectRemoteSessionActivity as ReturnType<typeof vi.fn>).mockClear();
    (runtime.synchronizeSession as ReturnType<typeof vi.fn>).mockClear();
    (runtime.startTurn as ReturnType<typeof vi.fn>).mockClear();

    await controller.onMessage(message("continue without loading 300 MB of history"));

    expect(runtime.inspectRemoteSessionActivity).toHaveBeenCalledWith("thr_1");
    expect(runtime.readRemoteSession).not.toHaveBeenCalled();
    expect(runtime.synchronizeSession).not.toHaveBeenCalled();
    expect(runtime.startTurn).toHaveBeenCalledWith(
      sessionId,
      "continue without loading 300 MB of history",
    );
  });

  test("does not replace an empty Codex thread when its rollout cannot be resumed", async () => {
    const { controller, runtime, store, remoteSessions } = fixture();
    remoteSessions.push({
      id: "thr_without_rollout",
      cwd: process.cwd(),
      source: "agent-bot",
      status: "not_loaded",
    });
    (runtime.resumeSession as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error("thread/resume failed: no rollout found for thread id thr_without_rollout"),
    );
    (runtime.readRemoteSession as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error("thread/read failed: thread not loaded: thr_without_rollout"),
    );
    store.getOrCreateUserContext("chat_id:c1", "codex");
    store.createSession({
      localSessionId: "empty",
      contextKey: "chat_id:c1",
      agentName: "codex",
      cwd: process.cwd(),
      status: "ready",
    });
    store.updateRuntimeSession("empty", {
      runtimeKind: "codex",
      remoteSessionId: "thr_without_rollout",
      model: "gpt-test",
      reasoningEffort: "high",
      permissionMode: "auto",
    });
    store.setCurrentSession("chat_id:c1", "empty");

    await controller.onMessage(message("run a local command"));

    expect(runtime.resumeSession).toHaveBeenCalledOnce();
    expect(runtime.createSession).not.toHaveBeenCalled();
    expect(runtime.startTurn).not.toHaveBeenCalled();
    expect(store.getSession("empty")?.remoteSessionId).toBe("thr_without_rollout");
  });

  test.each([
    ["missing rollout with no cached last turn", "thread/resume failed: no rollout found for thread id inherited", false],
    ["configuration failure", "thread/resume failed: failed to load configuration", false],
    ["provider failure", "thread/resume failed: model provider unknown is not configured", false],
    ["missing inherited lineage", "thread/resume failed: invalid paginated history lineage: missing source rollout", false],
    ["known fork with no cached last turn", "thread/resume failed: no rollout found for thread id inherited", true],
  ])("does not recreate a task after %s", async (_name, error, fork) => {
    const { controller, runtime, store, remoteSessions } = fixture();
    store.getOrCreateUserContext("chat_id:c1", "codex");
    store.createSession({ localSessionId: "saved", contextKey: "chat_id:c1", agentName: "codex", cwd: process.cwd(), status: "ready" });
    store.updateRuntimeSession("saved", { runtimeKind: "codex", remoteSessionId: "inherited", modelProvider: "openai", model: "gpt-test" });
    remoteSessions.push({ id: "inherited", cwd: process.cwd(), status: "idle", source: "agent-bot" });
    if (fork) store.audit("chat_id:c1", "session_forked", {
      forkedLocalSessionId: "saved", sourceRemoteSessionId: "parent", sourceTurnId: "parent-turn",
    });
    vi.mocked(runtime.resumeSession).mockRejectedValueOnce(new Error(String(error)));
    await expect(controller.controlTaskSettings("saved", "provider", "azure")).rejects.toThrow(String(error));
    expect(runtime.createSession).not.toHaveBeenCalled();
    expect(store.getSession("saved")?.remoteSessionId).toBe("inherited");
  });

  test("Workspace releases an idle Codex writer, preserves the task and reloads only on the next message", async () => {
    const { controller, runtime, sessions, store, outbound } = fixture();
    await controller.onMessage(message("/new"));
    const id = store.getUserContext("chat_id:c1")!.currentSessionId!;
    const saved = store.getSession(id)!;
    const thread = saved.remoteSessionId!;
    runtime.getAgentFamily = () => "codex";
    runtime.ownsThreadWriter = (local, remote) => sessions.get(local)?.remoteSessionId === remote;
    runtime.releaseThreadWriter = vi.fn(async local => { sessions.delete(local); });
    vi.mocked(outbound.sendText).mockClear();
    await expect(controller.controlReleaseWorkspaceChatWriter(id, "stale")).rejects.toThrow("已变化");
    await controller.controlReleaseWorkspaceChatWriter(id, thread);
    expect(runtime.releaseThreadWriter).toHaveBeenCalledExactlyOnceWith(id, thread);
    expect(store.getSession(id)).toEqual(saved);
    expect(store.getUserContext("chat_id:c1")!.currentSessionId).toBe(id);
    expect(outbound.sendText).not.toHaveBeenCalled();
    await controller.controlGetTaskStatus(id);
    await controller.controlWorkspaceChatAccess(saved);
    await controller.onMessage(message("/status"));
    expect(runtime.resumeSession).not.toHaveBeenCalled();
    await controller.onMessage(message("continue"));
    expect(runtime.resumeSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ localSessionId: id, remoteSessionId: thread }));
    expect(runtime.startTurn).toHaveBeenCalledOnce();
  });

  test("Workspace refuses to release a busy, queued or non-Codex writer", async () => {
    const { controller, runtime, store } = fixture();
    await controller.onMessage(message("/new"));
    const id = store.getUserContext("chat_id:c1")!.currentSessionId!;
    const release = () => controller.controlReleaseWorkspaceChatWriter(id, store.getSession(id)!.remoteSessionId!);
    runtime.releaseThreadWriter = vi.fn();
    runtime.ownsThreadWriter = () => true;
    runtime.getAgentFamily = () => "traex";
    await expect(release()).rejects.toThrow("已变化");
    runtime.getAgentFamily = () => "codex";
    store.updateSession(id, { status: "running" });
    await expect(release()).rejects.toThrow("空闲");
    store.updateSession(id, { status: "ready" });
    store.enqueuePrompt({ promptId: "later", localSessionId: id, contextKey: "chat_id:c1", text: "later" });
    await expect(release()).rejects.toThrow("排队");
    expect(runtime.releaseThreadWriter).not.toHaveBeenCalled();
  });

  test.each(["codex", "traex"] as const)("Workspace closes only the verified %s writer and immediately claims the original thread", async family => {
    const owner = threadWriterOwner();
    const inspect = vi.fn(async () => [owner]);
    const close = vi.fn(async () => { inspect.mockResolvedValue([]); });
    const { controller, runtime, outbound, store } = fixture({}, { inspect, close });
    runtime.getAgentFamily = () => family;
    runtime.ownsThreadWriter = (local, remote) => runtime.getSession(local)?.remoteSessionId === remote;
    runtime.invalidateWriterCheck = vi.fn();
    const task = { localSessionId:"app_external", contextKey:"", agentName:"codex", remoteSessionId:"external",
      cwd:process.cwd(), status:"ready" as const, createdAt:"", updatedAt:"" };
    runtime.inspectRemoteSessionActivity = async () => ({
      active: !close.mock.calls.length, ...(family === "traex" ? {writerLockPath:"rollout.jsonl.lock"} : {}),
    });
    const access = await controller.controlWorkspaceChatAccess(task);
    expect(access).toEqual({ occupied:true, writers:[{ name:"codex.exe", pid:owner.writerPid }], writerRevision:expect.stringMatching(/^[a-f0-9]{64}$/u) });
    if (family === "traex") expect(inspect).toHaveBeenCalledWith("rollout.jsonl.lock");
    const revision = access.writerRevision!;
    inspect.mockResolvedValueOnce([{ ...owner, writerStartedAt:"new-start" }]);
    await expect(controller.controlEndWorkspaceChatWriter(task,revision)).rejects.toThrow("已变化");
    inspect.mockResolvedValueOnce([owner, { ...owner, writerPid:999 }]);
    await expect(controller.controlEndWorkspaceChatWriter(task,revision)).rejects.toThrow("已变化");
    inspect.mockResolvedValueOnce([{ ...owner,canClose:false }]);
    await expect(controller.controlEndWorkspaceChatWriter(task,revision)).rejects.toThrow("已变化");
    inspect.mockResolvedValueOnce([{ ...owner,writerStartedAt:undefined }]);
    expect(await controller.controlWorkspaceChatAccess(task)).toEqual({occupied:true,writers:access.writers});
    inspect.mockRejectedValueOnce(new Error("access denied"));
    expect(await controller.controlWorkspaceChatAccess(task)).toEqual({occupied:true});
    await expect(controller.controlEndWorkspaceChatWriter({...task,localSessionId:"app_another"},revision)).rejects.toThrow("已变化");
    runtime.getProcessInfo = () => ({ pid:owner.writerPid });
    await expect(controller.controlEndWorkspaceChatWriter(task,revision)).rejects.toThrow("已变化");
    runtime.getProcessInfo = () => ({});
    expect(close).not.toHaveBeenCalled();
    expect(runtime.resumeSession).not.toHaveBeenCalled();
    inspect.mockClear();
    expect(await controller.controlEndWorkspaceChatWriter(task,revision)).toEqual({occupied:false});
    expect(inspect).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledExactlyOnceWith(owner,false,"writer");
    expect(runtime.resumeSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      localSessionId:task.localSessionId,remoteSessionId:task.remoteSessionId,cwd:task.cwd,
    }));
    expect(close).toHaveBeenCalledBefore(vi.mocked(runtime.resumeSession));
    expect(runtime.startTurn).not.toHaveBeenCalled();
    expect(runtime.createSession).not.toHaveBeenCalled();
    expect(store.getSession(task.localSessionId)?.remoteSessionId).toBe(task.remoteSessionId);
    expect(runtime.invalidateWriterCheck).toHaveBeenCalledExactlyOnceWith(task.remoteSessionId);
    expect(runtime.cancelTurn).not.toHaveBeenCalled();
    expect(outbound.sendText).not.toHaveBeenCalled();
  });

  test("Workspace retries a slow writer release without closing twice or starting a turn", async () => {
    const owner = threadWriterOwner(), close = vi.fn(async () => undefined);
    const { controller, runtime, store } = fixture({}, { inspect:async () => [owner], close });
    runtime.getAgentFamily = () => "codex";
    const remoteSessionId = "01a05543-1cfd-75b1-9eba-1ce331ab4230";
    const task = controller.controlAttachWorkspaceChat({localSessionId:"app_external",remoteSessionId,contextKey:"",agentName:"codex",
      cwd:process.cwd(),status:"ready",createdAt:"",updatedAt:"",model:"gpt-test",modelProvider:"azure",reasoningEffort:"high"});
    runtime.ownsThreadWriter = (local, remote) => runtime.getSession(local)?.remoteSessionId === remote;
    runtime.inspectRemoteSessionActivity = async () => ({ active:true });
    vi.mocked(runtime.resumeSession).mockRejectedValueOnce(new Error(`thread/resume failed: thread ${remoteSessionId} already has an active writer`));
    const { writerRevision } = await controller.controlWorkspaceChatAccess(task);
    expect(await controller.controlEndWorkspaceChatWriter(task,writerRevision!)).toEqual({occupied:false});
    expect(close).toHaveBeenCalledTimes(1);
    expect(runtime.resumeSession).toHaveBeenCalledTimes(2);
    expect(runtime.resumeSession).toHaveBeenLastCalledWith(expect.objectContaining({remoteSessionId,modelProvider:"azure",reasoningEffort:"high"}));
    expect(runtime.startTurn).not.toHaveBeenCalled();
    expect(store.getSession(task.localSessionId)?.lastTurnId).toBeUndefined();
  });

  test("Workspace reports a new writer after Desktop restarts and never terminates the replacement", async () => {
    const owner = threadWriterOwner(), replacement = {...owner, writerPid:owner.writerPid+1, writerStartedAt:"later"};
    const inspect = vi.fn(async () => [owner]);
    const close = vi.fn(async () => { inspect.mockResolvedValue([replacement]); });
    const { controller, runtime, store } = fixture({}, { inspect, close });
    runtime.getAgentFamily = () => "codex";
    runtime.ownsThreadWriter = () => false;
    runtime.inspectRemoteSessionActivity = async () => ({active:true});
    const task = {localSessionId:"app_test",contextKey:"",agentName:"codex",remoteSessionId:"01a05543-1cfd-75b1-9eba-1ce331ab4230",
      cwd:process.cwd(),status:"ready" as const,createdAt:"",updatedAt:""};
    const {writerRevision} = await controller.controlWorkspaceChatAccess(task);
    vi.mocked(runtime.resumeSession).mockRejectedValueOnce(new Error(`thread ${task.remoteSessionId} already has an active writer`));
    const access = await controller.controlEndWorkspaceChatWriter(task,writerRevision!);
    expect(access).toMatchObject({occupied:true,writers:[{pid:replacement.writerPid}]});
    expect(access.writerRevision).not.toBe(writerRevision);
    expect(close).toHaveBeenCalledExactlyOnceWith(owner,false,"writer");
    expect(store.getSession(task.localSessionId)).toBeUndefined();
    expect(runtime.startTurn).not.toHaveBeenCalled();
    await expect(controller.controlEndWorkspaceChatWriter(task,access.writerRevision!)).rejects.toThrow("未能确认 Agent Bot 已接手");
    expect(store.getSession(task.localSessionId)).toBeUndefined();
  });

  test.each(["codex", "traex"] as const)("Workspace checks %s writer ownership and forks only through the latest completed turn", async family => {
    const owner = threadWriterOwner(), writers = { inspect:vi.fn(async () => [owner]), close:vi.fn() };
    const {controller, store, runtime, remoteSessions, outbound} = fixture({}, writers);
    runtime.getAgentFamily = () => family;
    const task = {localSessionId:"app_desktop", contextKey:"", agentName:"codex", remoteSessionId:"desktop",
      cwd:process.cwd(), status:"ready" as const, createdAt:"", updatedAt:"", reasoningEffort:"high"};
    const remote: RemoteSessionSummary = {id:"desktop", source:"vscode", cwd:task.cwd, status:"idle",
      lastTurnId:"active", lastCompletedTurnId:"complete", lastTurnStatus:"completed"};
    remoteSessions.push(remote);
    if (family === "traex") runtime.inspectRemoteSessionActivity = async () => ({active:remote.status === "active",writerLockPath:"rollout-desktop.jsonl.lock"});
    expect((await controller.controlWorkspaceChatAccess(task)).occupied).toBe(true);
    if (family === "traex") expect(writers.inspect).toHaveBeenCalledWith("rollout-desktop.jsonl.lock");
    runtime.getProcessInfo = () => ({pid:owner.writerPid});
    expect((await controller.controlWorkspaceChatAccess(task)).occupied).toBe(false);
    owner.launcherPids = [9092, 74536];
    runtime.getProcessInfo = () => ({pid:74536});
    expect((await controller.controlWorkspaceChatAccess(task)).occupied).toBe(false);
    writers.inspect.mockResolvedValueOnce([owner, { ...owner, writerPid: 77, launcherPids: [85] }]);
    expect((await controller.controlWorkspaceChatAccess(task)).occupied).toBe(true);
    remote.status = "active"; remote.lastTurnStatus = "inProgress";
    expect((await controller.controlWorkspaceChatAccess(task)).occupied).toBe(true);
    const branch = await controller.controlForkWorkspaceChat(task);
    expect(runtime.forkSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({remoteSessionId:"desktop",lastTurnId:"complete",reasoningEffort:"high"}));
    expect(branch.contextKey).toBe("workspace:"+branch.localSessionId);
    expect(store.getSession(task.localSessionId)).toBeUndefined();
    expect(runtime.resumeSession).not.toHaveBeenCalled();
    expect(runtime.cancelTurn).not.toHaveBeenCalled();
    expect(writers.close).not.toHaveBeenCalled();
    expect(outbound.sendText).not.toHaveBeenCalled();
  });

  test.each(["codex", "traex"] as const)("Workspace resumes the same %s thread and handles a late writer conflict", async family => {
    const {controller, runtime, remoteSessions, outbound, store, listeners} = fixture();
    runtime.getAgentFamily = () => family;
    const id = "01a05543-1cfd-75b1-9eba-1ce331ab4230";
    remoteSessions.push({id,source:"vscode",cwd:process.cwd(),status:"idle"});
    const record = controller.controlAttachWorkspaceChat({localSessionId:"app_external",remoteSessionId:id,contextKey:"",agentName:"codex",
      cwd:process.cwd(),status:"ready",createdAt:"",updatedAt:"",model:"gpt-test",modelProvider:"azure",reasoningEffort:"high"});
    store.saveTurnSnapshot("interrupted", "other-task", {turnId:"interrupted", status:"cancelled", startedAt:1000});
    store.saveTurnRuntimeOrigin("interrupted", "other-task", "codex", id);
    store.updateRuntimeSession(record.localSessionId, {lastTurnId:"interrupted", lastTurnStatus:"cancelled"});
    const send = () => controller.controlSendTaskPrompt(record.localSessionId,"Continue",{requestId:"continue",onSubmitting(){},onPosted(){}});
    vi.mocked(runtime.resumeSession).mockRejectedValueOnce(new Error(`thread/resume failed: thread ${id} already has an active writer`));
    await expect(send()).rejects.toMatchObject({name:"ThreadOccupiedError"});
    expect(runtime.startTurn).not.toHaveBeenCalled();
    await send();
    // App Server normally emits turn_started before returning the new turn ID.
    store.updateRuntimeSession(record.localSessionId, {lastTurnId:"interrupted", lastTurnStatus:"cancelled"});
    for (const listener of listeners) listener({type:"turn_started",sessionId:record.localSessionId,turnId:"turn_1",startedAt:2000});
    await vi.waitFor(() => expect(store.getTurnParent("turn_1", record.localSessionId)).toBe("interrupted"));
    expect(runtime.resumeSession).toHaveBeenLastCalledWith(expect.objectContaining({remoteSessionId:id,modelProvider:"azure",model:"gpt-test"}));
    expect(runtime.startTurn).toHaveBeenCalledExactlyOnceWith(record.localSessionId,"Continue");
    expect(runtime.createSession).not.toHaveBeenCalled();
    expect(outbound.sendText).not.toHaveBeenCalled();
  });

  test("replaces a resume failure with a dedicated thread-writer conflict card", async () => {
    const owner = threadWriterOwner();
    const threadId = "01a05543-1cfd-75b1-9eba-1ce331ab4230";
    const threadWriterProcesses: ThreadWriterProcessController = {
      inspect: vi.fn(async () => [owner]),
      inspectApplicationThreadIds: vi.fn(async () => [threadId, "other-idle-thread"]),
      close: vi.fn(async () => undefined),
    };
    const { controller, runtime, remoteSessions, presenter, outbound, store } = fixture({}, threadWriterProcesses);
    remoteSessions.push({
      id: threadId,
      title: "Desktop task",
      cwd: process.cwd(),
      source: "vscode",
      status: "idle",
    });
    remoteSessions.push({
      id: "other-idle-thread",
      cwd: process.cwd(),
      source: "vscode",
      status: "idle",
    });
    store.getOrCreateUserContext("chat_id:c1", "codex");
    store.createSession({
      localSessionId: "occupied",
      contextKey: "chat_id:c1",
      agentName: "codex",
      cwd: process.cwd(),
      status: "ready",
    });
    store.updateRuntimeSession("occupied", {
      runtimeKind: "codex",
      remoteSessionId: threadId,
      title: "Desktop task",
      model: "gpt-test",
      reasoningEffort: "high",
      permissionMode: "auto",
    });
    store.setCurrentSession("chat_id:c1", "occupied");
    (runtime.resumeSession as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error(`thread/resume failed: thread ${threadId} already has an active writer`),
    );
    (presenter.failPendingTurn as ReturnType<typeof vi.fn>).mockResolvedValueOnce(true);

    await controller.onMessage(message("continue occupied task"));

    expect(threadWriterProcesses.inspect).toHaveBeenCalledOnce();
    expect(presenter.failPendingTurn).toHaveBeenCalledWith(
      "occupied",
      "任务被占用。",
      expect.objectContaining({
        header: expect.objectContaining({
          template: "orange",
          title: { tag: "plain_text", content: "任务被占用" },
        }),
      }),
    );
    const card = (presenter.failPendingTurn as ReturnType<typeof vi.fn>).mock.calls[0]?.[2];
    const serialized = JSON.stringify(card);
    expect(serialized).toContain("ChatGPT.exe (81552)");
    expect(serialized).not.toContain("Codex Desktop");
    expect(serialized).toContain("无执行中任务，可安全关闭");
    expect(serialized).toContain("thread_writer_fork");
    expect(serialized).toContain("Fork");
    expect(serialized).toContain("Close 81552");
    expect(outbound.sendText).not.toHaveBeenCalled();
    expect(outbound.sendInteractiveCard).not.toHaveBeenCalled();
    expect(threadWriterProcesses.inspectApplicationThreadIds).toHaveBeenCalledWith(
      path.join("C:\\codex-home", `${threadId}.lock`),
      owner,
    );
    expect(runtime.inspectRemoteSessionActivity).toHaveBeenCalledWith(threadId);
    expect(runtime.inspectRemoteSessionActivity).toHaveBeenCalledWith("other-idle-thread");
  });

  test("revalidates and closes the exact thread-writer process from the conflict card", async () => {
    const owner = threadWriterOwner();
    const threadWriterProcesses: ThreadWriterProcessController = {
      inspect: vi.fn()
        .mockResolvedValueOnce([owner])
        .mockResolvedValueOnce([]),
      close: vi.fn(async () => undefined),
    };
    const { controller, outbound, store } = fixture({}, threadWriterProcesses);
    const threadId = "01a05543-1cfd-75b1-9eba-1ce331ab4230";
    store.getOrCreateUserContext("chat_id:c1", "codex");
    store.createSession({
      localSessionId: "occupied",
      contextKey: "chat_id:c1",
      agentName: "codex",
      cwd: process.cwd(),
      status: "ready",
    });
    store.updateRuntimeSession("occupied", {
      runtimeKind: "codex",
      remoteSessionId: threadId,
      title: "Desktop task",
    });

    await controller.onCardAction({
      actionId: "close-writer",
      contextKey: "chat_id:c1",
      messageId: "om_conflict",
      value: {
        action: "thread_writer_close",
        contextKey: "chat_id:c1",
        sessionId: "occupied",
        threadId,
        writerPid: owner.writerPid,
        writerStartedAt: owner.writerStartedAt,
        applicationPid: owner.applicationPid,
        applicationStartedAt: owner.applicationStartedAt,
        force: false,
      },
    });

    expect(threadWriterProcesses.close).toHaveBeenCalledWith(owner, false);
    expect(outbound.updateInteractiveCard).toHaveBeenCalledWith(
      "om_conflict",
      expect.objectContaining({
        header: expect.objectContaining({
          template: "green",
          title: { tag: "plain_text", content: "任务占用已解除" },
        }),
      }),
    );
  });

  test("forks the occupied task from the conflict card without resuming it", async () => {
    const { controller, runtime, remoteSessions, outbound, store } = fixture();
    const threadId = "01a05543-1cfd-75b1-9eba-1ce331ab4230";
    remoteSessions.push({
      id: threadId,
      title: "Occupied task",
      cwd: process.cwd(),
      source: "vscode",
      status: "idle",
      lastTurnId: "turn_completed",
      lastTurnStatus: "completed",
      lastCompletedTurnId: "turn_completed",
      completedTurns: [{
        id: "turn_completed",
        prompt: "completed work",
        startedAt: 100,
        completedAt: 200,
      }],
    });
    store.getOrCreateUserContext("chat_id:c1", "codex");
    store.createSession({
      localSessionId: "occupied",
      contextKey: "chat_id:c1",
      agentName: "codex",
      cwd: process.cwd(),
      status: "ready",
    });
    store.updateRuntimeSession("occupied", {
      runtimeKind: "codex",
      remoteSessionId: threadId,
      title: "Occupied task",
      lastTurnId: "turn_completed",
      lastTurnStatus: "completed",
    });
    store.setCurrentSession("chat_id:c1", "occupied");

    await controller.onCardAction({
      actionId: "fork-writer",
      contextKey: "chat_id:c1",
      messageId: "om_conflict",
      value: {
        action: "thread_writer_fork",
        contextKey: "chat_id:c1",
        sessionId: "occupied",
        threadId,
      },
    });

    expect(runtime.resumeSession).not.toHaveBeenCalled();
    expect(runtime.forkSession).toHaveBeenCalledWith(expect.objectContaining({
      remoteSessionId: threadId,
      lastTurnId: "turn_completed",
    }));
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:c1",
      expect.stringContaining("已从指定任务创建分支并切换到新任务"),
    );
  });

  test("opens a selected task's Turns from the sessions action token without switching or resuming it", async () => {
    const { controller, runtime, outbound, store, presenter } = fixture();
    store.createSession({ localSessionId: "current", contextKey: "chat_id:c1", agentName: "codex", cwd: process.cwd(), status: "ready" });
    store.getOrCreateUserContext("chat_id:c1", "codex");
    store.setCurrentSession("chat_id:c1", "current");
    store.createSession({ localSessionId: "other", contextKey: "chat_id:other", agentName: "codex", cwd: process.cwd(), status: "ready" });
    store.updateRuntimeSession("other", { runtimeKind: "codex", remoteSessionId: "other_remote", title: "Selected history" });
    for (let index = 1; index <= 12; index += 1) {
      store.saveTurnSnapshot(`selected_${index}`, "other", {
        sessionId: "other", turnId: `selected_${index}`, prompt: `Selected prompt ${index}`,
        status: "completed", startedAt: index * 1000, completedAt: index * 1000,
        assistantText: "", plan: [], activities: [], completedTools: [], failedTools: [], fileSummary: [],
      }, "chat_id:other");
    }
    vi.mocked(runtime.listRemoteSessions!).mockResolvedValue({ sessions: [{
      id: "other_remote", title: "Selected history", cwd: process.cwd(), source: "agent-bot", status: "idle",
    }] });
    await controller.onMessage(message("/sessions Selected"));
    const list = vi.mocked(outbound.sendInteractiveCard).mock.calls.at(-1)![1];
    const token = sessionActionToken(list, "Turns");
    expect(token).toBeDefined();
    vi.mocked(runtime.listRemoteTurnSummaries!).mockImplementation(async () => {
      expect(outbound.sendText).toHaveBeenCalledWith("chat_id:c1", "正在读取历史轮次，请稍后。");
      return { turns: [] };
    });
    await controller.onCardAction({ actionId: "selected-turns", contextKey: "chat_id:c1", messageId: "card", value: { t: token! } });
    const history = vi.mocked(outbound.sendInteractiveCard).mock.calls.at(-1)![1];
    expect(JSON.stringify(history)).toContain("Selected history");
    expect(JSON.stringify(history)).toContain("Selected prompt 12");
    expect(JSON.stringify(history)).not.toContain('"action":"turn_reset"');
    expect(JSON.stringify(history)).toContain("仅查看此任务");
    const next = sessionOverflowActions(history).find((action) => action.action === "session_turns_page");
    expect(next).toMatchObject({ sessionId: "agent-runtime:codex:other_remote", page: "1" });
    await controller.onCardAction({ actionId: "selected-page", contextKey: "chat_id:c1", messageId: "history", value: next! });
    expect(outbound.updateInteractiveCard).toHaveBeenCalledWith("history", expect.any(Object));
    const page = JSON.stringify(vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)![1]);
    expect(page).toContain("Selected prompt 1");
    expect(page).not.toContain("Selected prompt 12");
    expect(store.getUserContext("chat_id:c1")?.currentSessionId).toBe("current");
    expect(store.getSessionForContext("other", "chat_id:c1")).toBeUndefined();
    expect(presenter.registerSession).not.toHaveBeenCalled();
    expect(runtime.resumeSession).not.toHaveBeenCalled();
    expect(runtime.createSession).not.toHaveBeenCalled();
  });

  test("keeps Reset available when opening Turns for the current task", async () => {
    const { controller, runtime, outbound, store, remoteSessions } = fixture();
    store.createSession({ localSessionId: "current", contextKey: "chat_id:c1", agentName: "codex", cwd: process.cwd(), status: "ready" });
    store.updateRuntimeSession("current", { runtimeKind: "codex", remoteSessionId: "current_remote", lastTurnId: "current_2", lastTurnStatus: "completed" });
    store.getOrCreateUserContext("chat_id:c1", "codex");
    store.setCurrentSession("chat_id:c1", "current");
    remoteSessions.push({ id: "current_remote", cwd: process.cwd(), source: "agent-bot", status: "idle", completedTurns: [
      { id: "current_1", prompt: "Earlier prompt", completedAt: 1000 },
      { id: "current_2", prompt: "Latest prompt", completedAt: 2000 },
    ] });
    await controller.onCardAction({ actionId: "current-turns", contextKey: "chat_id:c1", value: { action: "session_turns", sessionId: "agent-runtime:codex:current_remote" } });
    const card = vi.mocked(outbound.sendInteractiveCard).mock.calls.at(-1)![1];
    expect(JSON.stringify(card)).toContain("Earlier prompt");
    expect(JSON.stringify(card)).toContain('"action":"turn_reset","cardView":"reset_history","sessionId":"current","turnId":"current_1"');
    expect(runtime.resumeSession).not.toHaveBeenCalled();
  });

  test("browses an unbound external task's Turns with cursor pagination without importing or binding it", async () => {
    const { controller, runtime, outbound, store, remoteSessions } = fixture();
    remoteSessions.push({ id: "external_history", title: "External history", cwd: process.cwd(), source: "vscode", status: "idle", completedTurns: Array.from({ length: 23 }, (_, i) => ({
      id: `external_${i + 1}`, prompt: `External prompt ${i + 1}`, completedAt: (i + 1) * 1000,
    })) });
    await controller.onCardAction({ actionId: "external-turns", contextKey: "chat_id:c1", value: { action: "session_turns", sessionId: "agent-runtime:codex:external_history" } });
    let card = vi.mocked(outbound.sendInteractiveCard).mock.calls.at(-1)![1];
    expect(JSON.stringify(card)).toContain("External prompt 23");
    expect(JSON.stringify(card)).not.toContain("External prompt 13");
    expect(JSON.stringify(card)).not.toContain('"action":"turn_reset"');
    expect(runtime.listRemoteTurnSummaries).toHaveBeenCalledExactlyOnceWith("external_history", { cursor: undefined, limit: 10 });
    let next = sessionOverflowActions(card).find((action) => action.page === "1")!;
    expect(next).toMatchObject({ sessionId: "agent-runtime:codex:external_history", cursor: "10" });
    await controller.onCardAction({ actionId: "external-next", contextKey: "chat_id:c1", messageId: "history", value: next });
    card = vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)![1];
    expect(JSON.stringify(card)).toContain("External prompt 13");
    expect(runtime.listRemoteTurnSummaries).toHaveBeenCalledTimes(2);
    next = sessionOverflowActions(card).find((action) => action.page === "2")!;
    await controller.onCardAction({ actionId: "external-last", contextKey: "chat_id:c1", messageId: "history", value: next });
    card = vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)![1];
    expect(JSON.stringify(card)).toContain("External prompt 1");
    const previous = sessionOverflowActions(card).find((action) => action.page === "1")!;
    await controller.onCardAction({ actionId: "external-previous", contextKey: "chat_id:c1", messageId: "history", value: previous });
    expect(JSON.stringify(vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)![1])).toContain("External prompt 13");
    expect(store.getUserContext("chat_id:c1")?.currentSessionId).toBeUndefined();
    expect(store.findSessionByRemoteSessionId("external_history")).toBeUndefined();
    expect(runtime.resumeSession).not.toHaveBeenCalled();
    expect(runtime.createSession).not.toHaveBeenCalled();
  });

  test("shows a running external Turn and handles empty or unavailable histories", async () => {
    const { controller, runtime, outbound, remoteSessions } = fixture();
    remoteSessions.push({ id: "active_history", cwd: process.cwd(), source: "vscode", status: "active", lastTurnId: "active_turn", lastTurnStatus: "inProgress", lastUserPrompt: "In progress" });
    await controller.onCardAction({ actionId: "running-turns", contextKey: "chat_id:c1", value: { action: "session_turns", sessionId: "agent-runtime:codex:active_history" } });
    let card = JSON.stringify(vi.mocked(outbound.sendInteractiveCard).mock.calls.at(-1)![1]);
    expect(card).toContain("In progress");
    expect(card).toContain("运行中");
    expect(card).not.toContain('"action":"turn_reset"');
    expect(runtime.listRemoteTurnSummaries).toHaveBeenCalledWith("active_history", { cursor: undefined, limit: 9 });
    remoteSessions[0]!.lastTurnStatus = undefined;
    await controller.onCardAction({ actionId: "empty-turns", contextKey: "chat_id:c1", value: { action: "session_turns", sessionId: "agent-runtime:codex:active_history" } });
    card = JSON.stringify(vi.mocked(outbound.sendInteractiveCard).mock.calls.at(-1)![1]);
    expect(card).toContain("此任务还没有可显示的 turn");
    vi.mocked(runtime.listRemoteTurnSummaries!).mockRejectedValue(new Error("History unavailable"));
    await controller.onCardAction({ actionId: "failed-turns", contextKey: "chat_id:c1", value: { action: "session_turns", sessionId: "agent-runtime:codex:active_history" } });
    expect(outbound.sendText).toHaveBeenCalledWith("chat_id:c1", expect.stringContaining("History unavailable"));
    expect(runtime.resumeSession).not.toHaveBeenCalled();
  });

  test("routes Turns to the owning Agent and keeps topic browsing unbound", async () => {
    const traexRuntime = {
      kind: "codex",
      readRemoteSession: vi.fn(async () => ({ id: "shared_history", title: "TraeX history", cwd: process.cwd(), source: "traex", status: "idle" })),
      listRemoteTurnSummaries: vi.fn(async () => ({ turns: [{ id: "traex_turn", prompt: "TraeX prompt" }] })),
      onEvent: vi.fn(() => () => undefined),
      close: vi.fn(),
    } as unknown as AgentRuntime;
    const { controller, runtime, outbound, remoteSessions, store } = fixture({ traex: traexRuntime });
    remoteSessions.push({ id: "shared_history", cwd: process.cwd(), source: "codex", status: "idle" });
    const contextKey = "chat_id:c1:thread_id:topic1";
    await controller.onCardAction({ actionId: "topic-turns", contextKey, messageId: "topic-card", value: { action: "session_turns", sessionId: "agent-runtime:traex:shared_history", contextKey } });
    const card = JSON.stringify(vi.mocked(outbound.replyInteractiveCard!).mock.calls.at(-1)?.[2]);
    expect(card).toContain("TraeX prompt");
    expect(outbound.replyText).toHaveBeenCalledWith(contextKey, { messageId: "topic-card", replyInThread: true }, "正在读取历史轮次，请稍后。");
    expect(runtime.readRemoteSession).not.toHaveBeenCalled();
    expect(runtime.listRemoteTurnSummaries).not.toHaveBeenCalled();
    expect(store.getUserContext(contextKey)?.currentSessionId).toBeUndefined();
    expect(store.findSessionByRemoteSessionId("shared_history")).toBeUndefined();
  });

  test("does not fall back to the current task for invalid Turns actions", async () => {
    const { controller, runtime, outbound, store } = fixture();
    await controller.onCardAction({ actionId: "missing-turns", contextKey: "chat_id:c1", value: { action: "session_turns" } });
    expect(outbound.sendText).toHaveBeenCalledWith("chat_id:c1", expect.stringContaining("任务轮次卡片无效"));
    store.createSession({ localSessionId: "closed", contextKey: "chat_id:c1", agentName: "codex", cwd: process.cwd(), status: "closed" });
    await controller.onCardAction({ actionId: "closed-turns", contextKey: "chat_id:c1", value: { action: "session_turns", sessionId: "closed" } });
    expect(outbound.sendText).toHaveBeenCalledWith("chat_id:c1", expect.stringContaining("找不到任务"));
    expect(outbound.sendInteractiveCard).not.toHaveBeenCalled();
    expect(runtime.listRemoteTurnSummaries).not.toHaveBeenCalled();
  });

  test("lists all Codex tasks through one unified view", async () => {
    const { controller, remoteSessions, outbound, store } = fixture();
    store.createSession({
      localSessionId: "legacy_acp",
      contextKey: "chat_id:c1",
      agentName: "acp",
      cwd: "D:\\work\\acp",
      status: "running",
    });
    store.updateRuntimeSession("legacy_acp", {
      runtimeKind: "acp",
      remoteSessionId: "remote_acp",
      title: "Legacy ACP task",
    });
    remoteSessions.push({
      id: "external_1",
      title: "Desktop investigation",
      cwd: "D:\\work\\desktop",
      source: "vscode",
      status: "not_loaded",
      updatedAt: 946_684_800,
      recencyAt: 1_893_456_000,
      lastTurnId: "turn_external",
      lastTurnStatus: "completed",
      lastUserPrompt: "Inspect the latest desktop state",
    });

    await controller.onMessage(message("/sessions Desktop"));

    expect(outbound.sendInteractiveCard).toHaveBeenCalledOnce();
    const card = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls[0]?.[1];
    const serialized = JSON.stringify(card);
    expect(serialized).toContain("Desktop investigation");
    expect(serialized).toContain("Inspect the latest desktop state");
    expect(serialized).not.toContain("external_1");
    expect(serialized).toContain("2030");
    expect(serialized).not.toContain("2000");
    expect(serialized).not.toContain("最后更新：");
    expect(serialized).toContain('"tag":"overflow"');
    expect(serialized).toContain('"content":"Switch"');
    expect(sessionOverflowActions(card, store)).toEqual(expect.arrayContaining([
      expect.objectContaining({
        action: "session_switch",
        sessionId: "agent-runtime:codex:external_1",
        searchTerm: "Desktop",
        page: "0",
      }),
      expect.objectContaining({ action: "session_fork", sessionId: "agent-runtime:codex:external_1" }),
      expect.objectContaining({ action: "session_fork_group", sessionId: "agent-runtime:codex:external_1" }),
      expect.objectContaining({ action: "session_switch_group", sessionId: "agent-runtime:codex:external_1" }),
      expect.objectContaining({ action: "session_status", sessionId: "agent-runtime:codex:external_1" }),
      expect.objectContaining({ action: "session_turns", sessionId: "agent-runtime:codex:external_1" }),
    ]));
    expect(serialized).toContain('"tag":"plain_text","content":"New"');
    expect(serialized).toContain('"tag":"plain_text","content":"NewGroup"');
    expect(sessionOverflowActions(card, store)).toEqual(expect.arrayContaining([
      expect.objectContaining({
        action: "session_new",
        sessionId: "agent-runtime:codex:external_1",
        searchTerm: "Desktop",
        page: "0",
      }),
      expect.objectContaining({
        action: "session_new_group",
        sessionId: "agent-runtime:codex:external_1",
        searchTerm: "Desktop",
        page: "0",
      }),
    ]));
    expect(serialized).not.toContain("Legacy ACP task");
    expect(serialized).not.toContain("remote_acp");
    expect(serialized).toContain("> 项目菜单：**New** 新建任务，**NewGroup** 新建群。");
    expect(serialized).not.toContain("/switch [序号或任务 ID]");
    expect(serialized).not.toContain("已接入");
    expect(serialized).not.toContain("其他 Codex 任务");
    expect(serialized).not.toContain("未加载");
    expect(serialized).not.toContain("Agent / 任务 ID");
    expect(serialized).not.toContain("**目录**");
  });

  test("follows App Server cursors to list unbound Codex tasks from later remote pages", async () => {
    const { controller, runtime, outbound, store } = fixture();
    const remoteTasks = Array.from({ length: 12 }, (_, index): RemoteSessionSummary => ({
      id: `unbound_${index + 1}`,
      title: `Unbound task ${index + 1}`,
      cwd: "D:\\work\\unbound",
      source: "appServer",
      status: "idle",
      updatedAt: 100 - index,
    }));
    vi.mocked(runtime.listRemoteSessions!).mockImplementation(async ({ cursor, limit = 20 } = {}) => {
      const offset = cursor ? Number.parseInt(cursor, 10) : 0;
      const pageSize = Math.min(limit, 4);
      const nextOffset = offset + pageSize;
      return {
        sessions: remoteTasks.slice(offset, nextOffset),
        nextCursor: remoteTasks.length > nextOffset ? String(nextOffset) : undefined,
      };
    });

    await controller.onMessage(message("/sessions"));

    const firstCard = vi.mocked(outbound.sendInteractiveCard).mock.calls[0]?.[1];
    expect(JSON.stringify(firstCard)).toContain("10. Unbound task 10 · codex");
    expect(runtime.listRemoteSessions).toHaveBeenCalledWith({ searchTerm: undefined, cursor: "8", limit: 2 });
    expect(sessionOverflowActions(firstCard, store)).toContainEqual(expect.objectContaining({
      action: "session_page",
      page: "1",
    }));

    await controller.onCardAction({
      actionId: "sessions-next-unbound-page",
      contextKey: "chat_id:c1",
      messageId: "om_sessions",
      value: { action: "session_page", page: "1" },
    });

    const secondCard = vi.mocked(outbound.updateInteractiveCard).mock.calls[0]?.[1];
    const secondPage = JSON.stringify(secondCard);
    expect(secondPage).toContain("11. Unbound task 11 · codex");
    expect(secondPage).toContain("12. Unbound task 12 · codex");
    expect(sessionOverflowActions(secondCard, store, "om_sessions")).toContainEqual(expect.objectContaining({
      action: "session_switch",
      sessionId: "agent-runtime:codex:unbound_11",
    }));
  });

  test("shows the latest persisted user Prompt for an Agent Bot task", async () => {
    const { controller, remoteSessions, outbound, store } = fixture();
    const latestPrompt = "这是一条包含表情🙂且长度明显超过五十个字符的最新用户请求，请只显示前五十个字符，并确保后续的这部分内容不会出现在任务卡片中";
    store.createSession({
      localSessionId: "local_prompt_task",
      contextKey: "chat_id:c1",
      agentName: "codex",
      cwd: "D:\\work\\prompt-task",
      status: "ready",
    });
    store.updateRuntimeSession("local_prompt_task", {
      runtimeKind: "codex",
      remoteSessionId: "remote_prompt_task",
      title: "Prompt task",
    });
    store.saveTurnSnapshot("turn_prompt_task", "local_prompt_task", {
      turnId: "turn_prompt_task",
      status: "completed",
      prompt: "Initial request",
      activities: [
        { kind: "user", id: "user_follow_up", text: latestPrompt },
      ],
    });
    remoteSessions.push({
      id: "remote_prompt_task",
      title: "Prompt task",
      cwd: "D:\\work\\prompt-task",
      source: "agent-bot",
      status: "idle",
      updatedAt: 1_893_456_000,
    });

    await controller.onMessage(message("/sessions"));

    const card = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls[0]?.[1];
    const serialized = JSON.stringify(card);
    expect(serialized).toContain("最新 Prompt");
    expect(serialized).toContain(`${Array.from(latestPrompt).slice(0, 50).join("")}...`);
    expect(serialized).not.toContain(latestPrompt);
    expect(serialized).not.toContain("最后一个用户 Prompt");
    expect(serialized).not.toContain("Initial request");
    expect(serialized).not.toContain("remote_prompt_task");
    expect(serialized).not.toContain("Agent / 任务 ID");
    expect(serialized).not.toContain("**目录**");
  });

  test("shows the persisted Prompt for a task bound to another Feishu conversation", async () => {
    const { controller, remoteSessions, outbound, store } = fixture();
    store.createSession({
      localSessionId: "cross_context_prompt_task",
      contextKey: "chat_id:other_group",
      agentName: "codex",
      cwd: "D:\\work\\cross-context",
      status: "running",
    });
    store.updateRuntimeSession("cross_context_prompt_task", {
      runtimeKind: "codex",
      remoteSessionId: "remote_cross_context_prompt",
      title: "Cross-context Prompt task",
      lastTurnId: "turn_cross_context_prompt",
      lastTurnStatus: "running",
    });
    store.saveTurnSnapshot("turn_cross_context_prompt", "cross_context_prompt_task", {
      turnId: "turn_cross_context_prompt",
      status: "running",
      startedAt: 1_893_456_000_000,
      prompt: "Run the Amazon case until it matches CNGC",
    }, "chat_id:other_group");
    remoteSessions.push({
      id: "remote_cross_context_prompt",
      title: "Cross-context Prompt task",
      cwd: "D:\\work\\cross-context",
      source: "agent-bot",
      status: "active",
      lastTurnId: "turn_cross_context_prompt",
      lastTurnStatus: "inProgress",
      updatedAt: 1_893_456_000,
    });

    await controller.onMessage(message("/sessions"));

    const card = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls[0]?.[1];
    const serialized = JSON.stringify(card);
    expect(serialized).toContain("最新 Prompt");
    expect(serialized).toContain("Run the Amazon case until it matches CNGC");
    expect(serialized).toContain("<font color='grey'>最近更新：");
    expect(serialized).not.toContain("暂无用户 Prompt");
  });

  test("resolves compact sessions-card actions from persisted message bindings", async () => {
    const { controller, remoteSessions, outbound, store } = fixture();
    remoteSessions.push({
      id: "compact_switch",
      title: "Compact switch target",
      cwd: "D:\\work\\compact-switch",
      source: "vscode",
      status: "idle",
    });

    await controller.onMessage(message("/sessions"));
    const card = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls[0]?.[1];
    const token = sessionActionToken(card, "Switch");
    expect(token).toBeDefined();
    expect(JSON.stringify(card)).not.toContain("session_switch");

    await controller.onCardAction({
      actionId: "compact-session-switch",
      contextKey: "chat_id:c1",
      messageId: "card",
      value: { t: token! },
    });

    const currentSessionId = store.getOrCreateUserContext("chat_id:c1", "codex").currentSessionId;
    expect(store.getSession(currentSessionId!)?.remoteSessionId).toBe("compact_switch");
    expect(outbound.updateInteractiveCard).toHaveBeenCalledWith("card", expect.any(Object));
  });

  test("groups compact session rows by project directory", async () => {
    const { controller, remoteSessions, outbound, store } = fixture();
    vi.spyOn(os, "homedir").mockReturnValue("/home/runner");
    remoteSessions.push(
      {
        id: "same_new",
        title: "Newer task",
        cwd: "D:\\work\\same",
        source: "vscode",
        status: "idle",
        updatedAt: 300,
      },
      {
        id: "same_old",
        title: "Older task",
        cwd: "D:\\work\\same",
        source: "vscode",
        status: "idle",
        updatedAt: 200,
      },
      {
        id: "other",
        title: "Other project task",
        cwd: "D:\\work\\other",
        source: "vscode",
        status: "idle",
        updatedAt: 250,
      },
    );

    await controller.onMessage(message("/sessions"));

    const card = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls[0]?.[1] as {
      body: { elements: Array<Record<string, unknown>> };
    };
    const projectRows = card.body.elements.filter((item) => item.tag === "column_set"
      && JSON.stringify(item).includes("📁"));
    const panels = card.body.elements.filter((item) => item.tag === "collapsible_panel");
    expect(projectRows).toHaveLength(2);
    expect(JSON.stringify(projectRows[0])).toContain("📁 D:&#92;work&#92;same");
    expect(sessionOverflowActions(projectRows[0], store)).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: "session_new", sessionId: "agent-runtime:codex:same_new" }),
      expect.objectContaining({ action: "session_new_group", sessionId: "agent-runtime:codex:same_new" }),
    ]));
    expect(JSON.stringify(projectRows[1])).toContain("📁 D:&#92;work&#92;other");
    expect(panels.map((item) => JSON.stringify(item.header))).toEqual([
      expect.stringContaining("1. Newer task · codex"),
      expect.stringContaining("2. Older task · codex"),
      expect.stringContaining("3. Other project task · codex"),
    ]);
  });

  test("paginates by global activity before rendering project groups", async () => {
    const { controller, remoteSessions, runtime, outbound } = fixture();
    remoteSessions.push(
      {
        id: "active_project_task",
        title: "Active project task",
        cwd: "D:\\work\\active-project",
        source: "vscode",
        status: "active",
        lastTurnStatus: "inProgress",
        updatedAt: 1_000,
      },
      {
        id: "old_same_project_task",
        title: "Old task from active project",
        cwd: "D:\\work\\active-project",
        source: "vscode",
        status: "idle",
        updatedAt: 1,
      },
      ...Array.from({ length: 9 }, (_, index): RemoteSessionSummary => ({
        id: `recent_other_project_${index + 1}`,
        title: `Recent task ${index + 1}`,
        cwd: `D:\\work\\recent-project-${index + 1}`,
        source: "vscode",
        status: "idle",
        updatedAt: 900 - index,
      })),
    );
    (runtime.listRemoteSessions as ReturnType<typeof vi.fn>).mockImplementation(async () => ({
      sessions: [...remoteSessions],
    }));

    await controller.onMessage(message("/sessions"));

    const firstCard = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls[0]?.[1];
    const firstPage = JSON.stringify(firstCard);
    expect(firstPage).toContain("Active project task");
    expect(firstPage).toContain("Recent task 9");
    expect(firstPage).not.toContain("Old task from active project");

    await controller.onCardAction({
      actionId: "global-activity-next-page",
      contextKey: "chat_id:c1",
      messageId: "om_global_sessions",
      value: { action: "session_page", page: "1" },
    });
    const secondCard = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls[0]?.[1];
    expect(JSON.stringify(secondCard)).toContain("Old task from active project");
  });

  test("keeps same-id Codex tasks isolated by Agent and routes card actions to their owning runtime", async () => {
    const traexRemote: RemoteSessionSummary = {
      id: "shared_task",
      title: "TraeX task",
      cwd: "D:\\work\\traex",
      source: "traex",
      status: "idle",
    };
    const traexRead = vi.fn(async () => traexRemote);
    const traexRuntime = {
      kind: "codex",
      listRemoteSessions: vi.fn(async () => ({ sessions: [traexRemote] })),
      readRemoteSession: traexRead,
      onEvent: vi.fn(() => () => undefined),
      close: vi.fn(),
    } as unknown as AgentRuntime;
    const { controller, remoteSessions, outbound, store, runtime } = fixture({ traex: traexRuntime });
    remoteSessions.push({
      id: "shared_task",
      title: "Codex task",
      cwd: "D:\\work\\codex",
      source: "codex",
      status: "idle",
    });

    await controller.onMessage(message("/sessions"));

    const card = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls[0]?.[1];
    const serialized = JSON.stringify(card);
    expect(sessionOverflowActions(card, store)).toEqual(expect.arrayContaining([
      expect.objectContaining({ sessionId: "agent-runtime:codex:shared_task" }),
      expect.objectContaining({ sessionId: "agent-runtime:traex:shared_task" }),
    ]));
    expect(serialized).toContain("Codex task");
    expect(serialized).toContain("TraeX task");

    await controller.onCardAction({
      actionId: "switch-shared-traex-task",
      contextKey: "chat_id:c1",
      value: { action: "session_switch", sessionId: "agent-runtime:traex:shared_task" },
    });

    expect(traexRead).toHaveBeenCalledWith("shared_task", "latest");
    expect(runtime.readRemoteSession).not.toHaveBeenCalled();
    const currentId = store.getOrCreateUserContext("chat_id:c1", "codex").currentSessionId;
    expect(store.getSession(currentId!)?.agentName).toBe("traex");
  });

  test("marks active external Codex sessions and sorts them first", async () => {
    const { controller, remoteSessions, outbound, store } = fixture();
    remoteSessions.push(
      { id: "idle_1", title: "Idle task", cwd: "D:\\work", source: "cli", status: "idle" },
      {
        id: "active_1",
        title: "Running task",
        cwd: "D:\\work",
        source: "vscode",
        status: "active",
        lastTurnStatus: "inProgress",
      },
    );

    await controller.onMessage(message("/sessions"));

    const card = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls[0]?.[1];
    const serialized = JSON.stringify(card);
    expect(serialized).toContain("任务（1 个活跃）");
    expect(serialized).toContain("1. 🟢 Running task · codex");
    expect(serialized).not.toContain("外部执行中");
    expect(serialized).toContain('"content":"Stop"');
    expect(sessionOverflowActions(card, store)).toContainEqual(expect.objectContaining({
      action: "session_stop",
      sessionId: "agent-runtime:codex:active_1",
      page: "0",
    }));
    expect(serialized.indexOf("Running task")).toBeLessThan(serialized.indexOf("Idle task"));
  });

  test("keeps Stop after sending an interrupt and offers Switch only when the task is idle", async () => {
    const { controller, remoteSessions, runtime, outbound, store } = fixture();
    remoteSessions.push({
      id: "active_external",
      title: "External build",
      cwd: "D:\\work\\external",
      source: "vscode",
      status: "active",
      lastTurnId: "turn_external",
      lastTurnStatus: "inProgress",
    });
    await controller.onMessage(message("/sessions"));
    const card = vi.mocked(outbound.sendInteractiveCard).mock.calls[0]?.[1];
    const token = sessionActionToken(card, "Stop");
    expect(token).toBeDefined();
    expect(runtime.interruptRemoteTurn).not.toHaveBeenCalled();
    const action = {
      actionId: "stop-card-active",
      contextKey: "chat_id:c1",
      messageId: "card",
      value: { t: token! },
    };

    await controller.onCardAction(action);
    await controller.onCardAction(action);

    expect(runtime.interruptRemoteTurn).toHaveBeenCalledOnce();
    expect(runtime.interruptRemoteTurn).toHaveBeenCalledWith("active_external", "turn_external");
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:c1",
      "已发送停止信号，任务会自动停止。",
    );
    expect(outbound.updateInteractiveCard).toHaveBeenCalledOnce();
    const updatedCard = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls[0]?.[1];
    expect(sessionOverflowActions(updatedCard, store)).toContainEqual(expect.objectContaining({
      action: "session_stop",
      sessionId: "agent-runtime:codex:active_external",
      page: "0",
    }));
    expect(sessionOverflowActions(updatedCard, store)).not.toContainEqual(expect.objectContaining({
      action: "session_switch",
      sessionId: "agent-runtime:codex:active_external",
    }));
    expect(store.getOrCreateUserContext("chat_id:c1", "codex").currentSessionId).toBeUndefined();
    expect(runtime.resumeSession).not.toHaveBeenCalled();

    Object.assign(remoteSessions[0]!, { status: "idle", lastTurnStatus: "interrupted" });
    await controller.onCardAction({
      actionId: "refresh-stopped-session",
      contextKey: "chat_id:c1",
      messageId: "card",
      value: { action: "session_page", page: "0" },
    });
    const stoppedCard = vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)?.[1];
    expect(sessionOverflowActions(stoppedCard, store)).toContainEqual(expect.objectContaining({
      action: "session_switch",
      sessionId: "agent-runtime:codex:active_external",
    }));
    expect(sessionOverflowActions(stoppedCard, store)).not.toContainEqual(expect.objectContaining({
      action: "session_stop",
      sessionId: "agent-runtime:codex:active_external",
    }));
  });

  test.each([true, false])("offers Stop for an Agent Bot task (current: %s) without changing its binding", async (current) => {
    const { controller, runtime, outbound, store } = fixture();
    await controller.onMessage(message("Run the build"));
    const activeId = store.getOrCreateUserContext("chat_id:c1", "codex").currentSessionId!;
    if (!current) await controller.onMessage(message("/new"));
    const currentId = store.getOrCreateUserContext("chat_id:c1", "codex").currentSessionId;
    vi.mocked(outbound.sendInteractiveCard).mockClear();

    await controller.onMessage(message("/sessions"));
    const card = vi.mocked(outbound.sendInteractiveCard).mock.calls[0]?.[1];
    const actions = sessionOverflowActions(card, store);
    expect(actions).toContainEqual(expect.objectContaining({
      action: "session_stop", sessionId: "agent-runtime:codex:thr_1",
    }));
    expect(actions).not.toContainEqual(expect.objectContaining({
      action: "session_archive", sessionId: "agent-runtime:codex:thr_1",
    }));
    expect(actions.some((action) => action.action === "session_switch"
      && action.sessionId === "agent-runtime:codex:thr_1")).toBe(!current);
    expect(actions).not.toContainEqual(expect.objectContaining({
      action: "session_stop", sessionId: "agent-runtime:codex:thr_2",
    }));
    expect(runtime.interruptRemoteTurn).not.toHaveBeenCalled();
    const token = sessionActionToken(card, "Stop");
    expect(token).toBeDefined();

    await controller.onCardAction({
      actionId: "stop-owned-task", contextKey: "chat_id:c1", messageId: "card", value: { t: token! },
    });
    expect(runtime.interruptRemoteTurn).toHaveBeenCalledExactlyOnceWith("thr_1", "turn_1", { sessionId: activeId, userStop: true });
    expect(store.getOrCreateUserContext("chat_id:c1", "codex").currentSessionId).toBe(currentId);
    expect(store.getSession(activeId)?.status).toBe("running");
    expect(runtime.closeSession).not.toHaveBeenCalled();
    expect(outbound.sendText).toHaveBeenCalledWith("chat_id:c1", "已发送停止信号，任务会自动停止。");
  });

  test("offers Stop for local running tasks missing from the remote list without reading history", async () => {
    const { controller, runtime, outbound, store } = fixture();
    await controller.onMessage(message("Run the build"));
    vi.mocked(runtime.listRemoteSessions!).mockResolvedValue({ sessions: [] });
    vi.mocked(runtime.readRemoteSession!).mockClear();
    vi.mocked(outbound.sendInteractiveCard).mockClear();

    await controller.onMessage(message("/sessions"));
    const card = vi.mocked(outbound.sendInteractiveCard).mock.calls[0]?.[1];
    expect(sessionOverflowActions(card, store)).toContainEqual(expect.objectContaining({
      action: "session_stop", sessionId: "agent-runtime:codex:thr_1",
    }));
    expect(runtime.readRemoteSession).not.toHaveBeenCalled();
    expect(runtime.interruptRemoteTurn).not.toHaveBeenCalled();
  });

  test("stops a task in another conversation from its list button without changing either binding", async () => {
    const { controller, runtime, store, outbound } = fixture();
    await controller.onMessage(message("/new"));
    const currentId = store.getUserContext("chat_id:c1")!.currentSessionId;
    await controller.onMessage({ messageId: "other-running", contextKey: "chat_id:other", text: "Run another task" });
    const otherId = store.getUserContext("chat_id:other")!.currentSessionId!;
    const other = store.getSession(otherId)!;
    vi.mocked(outbound.sendInteractiveCard).mockClear();
    await controller.onMessage(message("/sessions"));
    const card = vi.mocked(outbound.sendInteractiveCard).mock.calls[0]?.[1];
    const token = sessionActionToken(card, "Stop");
    expect(token).toBeDefined();

    await controller.onCardAction({
      actionId: "stop-other-conversation", contextKey: "chat_id:c1", messageId: "card", value: { t: token! },
    });
    expect(runtime.interruptRemoteTurn).toHaveBeenCalledExactlyOnceWith(other.remoteSessionId, "turn_1", { sessionId: otherId, userStop: true });
    expect(store.getUserContext("chat_id:c1")!.currentSessionId).toBe(currentId);
    expect(store.getUserContext("chat_id:other")!.currentSessionId).toBe(otherId);
    expect(outbound.sendText).toHaveBeenCalledWith("chat_id:c1", "已发送停止信号，任务会自动停止。");
    expect(runtime.closeSession).not.toHaveBeenCalled();
  });

  test("routes a paged Stop token to the owning Agent and preserves the search and page", async () => {
    const traexRemote: RemoteSessionSummary = {
      id: "shared_task", title: "Target 99", cwd: "D:/work", source: "traex", status: "active",
      lastTurnId: "traex_turn", lastTurnStatus: "inProgress",
    };
    const interrupt = vi.fn(async () => undefined);
    const traexRuntime = {
      kind: "codex",
      listRemoteSessions: vi.fn(async () => ({ sessions: [traexRemote] })),
      readRemoteSession: vi.fn(async () => traexRemote),
      interruptRemoteTurn: interrupt,
      onEvent: vi.fn(() => () => undefined),
      close: vi.fn(),
    } as unknown as AgentRuntime;
    const { controller, runtime, remoteSessions, outbound, store } = fixture({ traex: traexRuntime });
    for (let index = 0; index < 10; index++) remoteSessions.push({
      id: index === 0 ? "shared_task" : "codex_" + index,
      title: "Target " + index, cwd: "D:/work", source: "vscode", status: "active",
      lastTurnId: "codex_turn_" + index, lastTurnStatus: "inProgress",
    });
    await controller.onMessage(message("/sessions Target"));
    await controller.onCardAction({
      actionId: "target-next-page", contextKey: "chat_id:c1", messageId: "card",
      value: { action: "session_page", page: "1", searchTerm: "Target" },
    });
    const card = vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)?.[1];
    const token = sessionActionToken(card, "Stop");
    expect(token).toBeDefined();
    expect(store.getCardActionBinding("card", token!)).toMatchObject({
      action: "session_stop", sessionId: "agent-runtime:traex:shared_task", page: "1", searchTerm: "Target",
    });
    expect(interrupt).not.toHaveBeenCalled();

    await controller.onCardAction({
      actionId: "stop-traex-from-list", contextKey: "chat_id:c1", messageId: "card", value: { t: token! },
    });
    expect(interrupt).toHaveBeenCalledExactlyOnceWith("shared_task", "traex_turn");
    expect(runtime.interruptRemoteTurn).not.toHaveBeenCalled();
    const refreshed = vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)?.[1];
    expect(JSON.stringify(refreshed)).toContain("第 2 页");
    expect(sessionOverflowActions(refreshed, store)).toContainEqual(expect.objectContaining({
      action: "session_stop", sessionId: "agent-runtime:traex:shared_task", page: "1", searchTerm: "Target",
    }));
    expect(store.getOrCreateUserContext("chat_id:c1", "codex").currentSessionId).toBeUndefined();
  });

  test("does not interrupt a task that finished after its Stop card was rendered", async () => {
    const { controller, runtime, remoteSessions, outbound } = fixture();
    const remote: RemoteSessionSummary = {
      id: "finished_task", title: "Finished task", cwd: "D:/work", source: "vscode", status: "active",
      lastTurnId: "finished_turn", lastTurnStatus: "inProgress",
    };
    remoteSessions.push(remote);
    await controller.onMessage(message("/sessions"));
    const card = vi.mocked(outbound.sendInteractiveCard).mock.calls[0]?.[1];
    const token = sessionActionToken(card, "Stop");
    expect(token).toBeDefined();
    Object.assign(remote, { status: "idle", lastTurnStatus: "completed" });

    await controller.onCardAction({
      actionId: "stop-already-finished", contextKey: "chat_id:c1", messageId: "card", value: { t: token! },
    });
    expect(runtime.interruptRemoteTurn).not.toHaveBeenCalled();
    expect(outbound.sendText).toHaveBeenCalledWith("chat_id:c1", "当前没有正在执行的任务。");
    expect(outbound.sendText).not.toHaveBeenCalledWith("chat_id:c1", "已发送停止信号，任务会自动停止。");
  });

  test("reports Stop failures without pretending the task stopped", async () => {
    const { controller, runtime, remoteSessions, outbound } = fixture();
    remoteSessions.push({
      id: "failing_task", title: "Running task", cwd: "D:/work", source: "vscode", status: "active",
      lastTurnId: "failing_turn", lastTurnStatus: "inProgress",
    });
    vi.mocked(runtime.interruptRemoteTurn!).mockRejectedValue(new Error("Interrupt unavailable"));
    await controller.onMessage(message("/sessions"));
    const card = vi.mocked(outbound.sendInteractiveCard).mock.calls[0]?.[1];
    const token = sessionActionToken(card, "Stop");
    expect(token).toBeDefined();

    await controller.onCardAction({
      actionId: "stop-failed", contextKey: "chat_id:c1", messageId: "card", value: { t: token! },
    });
    expect(runtime.interruptRemoteTurn).toHaveBeenCalledExactlyOnceWith("failing_task", "failing_turn");
    expect(outbound.sendText).toHaveBeenCalledWith("chat_id:c1", expect.stringContaining("Interrupt unavailable"));
    expect(outbound.sendText).not.toHaveBeenCalledWith("chat_id:c1", "已发送停止信号，任务会自动停止。");
    expect(outbound.updateInteractiveCard).not.toHaveBeenCalled();
  });

  test("archives an idle task from the sessions card and clears the current binding", async () => {
    const { controller, remoteSessions, runtime, outbound, store } = fixture();
    store.getOrCreateUserContext("chat_id:c1", "codex");
    store.createSession({
      localSessionId: "archive_local",
      contextKey: "chat_id:c1",
      agentName: "codex",
      cwd: "D:\\work\\archive",
      status: "ready",
    });
    store.updateRuntimeSession("archive_local", {
      runtimeKind: "codex",
      remoteSessionId: "archive_remote",
      title: "Archive me",
    });
    store.setCurrentSession("chat_id:c1", "archive_local");
    remoteSessions.push({
      id: "archive_remote",
      title: "Archive me",
      cwd: "D:\\work\\archive",
      source: "agent-bot",
      status: "idle",
    });

    await controller.onMessage(message("/sessions"));
    const initialCard = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls[0]?.[1];
    expect(sessionOverflowActions(initialCard, store)).toContainEqual(expect.objectContaining({
      action: "session_archive",
      sessionId: "agent-runtime:codex:archive_remote",
    }));

    await controller.onCardAction({
      actionId: "archive-card-task",
      contextKey: "chat_id:c1",
      messageId: "om_sessions",
      value: {
        action: "session_archive",
        sessionId: "agent-runtime:codex:archive_remote",
        page: "0",
        contextKey: "chat_id:c1",
      },
    });

    expect(runtime.archiveRemoteSession).toHaveBeenCalledWith("archive_remote", { allowUnmaterialized: true });
    expect(store.getSession("archive_local")?.status).toBe("closed");
    expect(store.getUserContext("chat_id:c1")?.currentSessionId).toBeUndefined();
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:c1",
      "已归档任务：Archive me\n当前会话已没有绑定任务，直接发送消息即可创建新任务。",
    );
    const updatedCard = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls[0]?.[1];
    expect(JSON.stringify(updatedCard)).not.toContain("Archive me");
  });

  test("archives the current task with the archive command", async () => {
    const { controller, remoteSessions, runtime, outbound, store } = fixture();
    store.getOrCreateUserContext("chat_id:c1", "codex");
    store.createSession({
      localSessionId: "archive_command_local",
      contextKey: "chat_id:c1",
      agentName: "codex",
      cwd: "D:\\work\\archive-command",
      status: "ready",
    });
    store.updateRuntimeSession("archive_command_local", {
      runtimeKind: "codex",
      remoteSessionId: "archive_command_remote",
      title: "Archive command",
    });
    store.setCurrentSession("chat_id:c1", "archive_command_local");
    remoteSessions.push({
      id: "archive_command_remote",
      title: "Archive command",
      cwd: "D:\\work\\archive-command",
      source: "agent-bot",
      status: "idle",
    });

    await controller.onMessage(message("/archive"));

    expect(runtime.archiveRemoteSession).toHaveBeenCalledWith("archive_command_remote", { allowUnmaterialized: true });
    expect(store.getSession("archive_command_local")?.status).toBe("closed");
    expect(store.getUserContext("chat_id:c1")?.currentSessionId).toBeUndefined();
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:c1",
      "已归档任务：Archive command\n当前会话已没有绑定任务，直接发送消息即可创建新任务。",
    );
  });

  test("confirms, archives, and dissolves the current group with dismiss", async () => {
    const { controller, remoteSessions, runtime, outbound, store } = fixture();
    const contextKey = "chat_id:oc_dismiss";
    store.recordChatContext(contextKey, "group");
    store.getOrCreateUserContext(contextKey, "codex");
    store.createSession({
      localSessionId: "dismiss_local",
      contextKey,
      agentName: "codex",
      cwd: "D:\\work\\dismiss",
      status: "ready",
    });
    store.updateRuntimeSession("dismiss_local", {
      runtimeKind: "codex",
      remoteSessionId: "dismiss_remote",
      title: "Dismiss task",
    });
    store.setCurrentSession(contextKey, "dismiss_local");
    remoteSessions.push({
      id: "dismiss_remote",
      title: "Dismiss task",
      cwd: "D:\\work\\dismiss",
      source: "agent-bot",
      status: "idle",
    });

    await controller.onMessage({
      ...groupMessage("oc_dismiss", "/dismiss"),
      userId: "ou_owner",
    });

    const card = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    expect(card).toMatchObject({ config: { width_mode: "compact" } });
    expect(JSON.stringify(card)).toContain("group_dismiss_confirm");
    expect(runtime.archiveRemoteSession).not.toHaveBeenCalled();
    expect(outbound.deleteGroup).not.toHaveBeenCalled();

    await controller.onCardAction({
      actionId: "dismiss-confirm",
      contextKey,
      userId: "ou_owner",
      messageId: "om_dismiss_card",
      value: {
        action: "group_dismiss_confirm",
        contextKey,
        sessionId: "dismiss_local",
        requestedBy: "ou_owner",
      },
    });

    expect(runtime.archiveRemoteSession).toHaveBeenCalledWith("dismiss_remote", { allowUnmaterialized: true });
    expect(outbound.deleteGroup).toHaveBeenCalledWith("oc_dismiss");
    expect(store.getSession("dismiss_local")?.status).toBe("closed");
    expect(store.getChatContext(contextKey)).toBeUndefined();
    expect(store.getUserContext(contextKey)).toBeUndefined();
  });

  test("dismisses a new projectless group without requiring a source rollout", async () => {
    const { controller, runtime, outbound, store } = fixture();
    await controller.onMessage({ ...message("/newgroup doubaocli --nodir"), userId: "ou_owner" });
    const contextKey = "chat_id:oc_new_group";
    const localSessionId = store.getUserContext(contextKey)!.currentSessionId!;
    const task = store.getSession(localSessionId)!;
    vi.mocked(runtime.readRemoteSession!).mockImplementation(async (id, view) => {
      if (view !== "metadata") throw new Error("thread/turns/list failed: missing source rollout");
      return { id, title: "doubaocli", cwd: task.cwd, source: "appServer", status: "idle" };
    });
    await controller.onMessage({ ...groupMessage("oc_new_group", "/dis"), userId: "ou_owner" });
    expect(outbound.deleteGroup).not.toHaveBeenCalled();
    await controller.onCardAction({
      actionId: "dismiss-empty-confirm", contextKey, userId: "ou_owner", messageId: "empty-confirm-card",
      value: { action: "group_dismiss_confirm", contextKey, sessionId: localSessionId, requestedBy: "ou_owner" },
    });
    expect(runtime.readRemoteSession).toHaveBeenCalledWith(task.remoteSessionId, "metadata");
    expect(runtime.archiveRemoteSession).toHaveBeenCalledWith(task.remoteSessionId, { allowUnmaterialized: true });
    expect(outbound.deleteGroup).toHaveBeenCalledExactlyOnceWith("oc_new_group");
    expect(store.getSession(localSessionId)?.status).toBe("closed");
    expect(store.getChatContext(contextKey)).toBeUndefined();
    expect(runtime.startTurn).not.toHaveBeenCalled();
  });

  test("archives the selected Workspace task once and rejects concurrent sends and queues without posting to Feishu", async () => {
    const { controller, runtime, store, outbound } = fixture();
    await controller.onMessage(message("/new Archive from Workspace"));
    const id = store.getUserContext("chat_id:c1")!.currentSessionId!;
    const archive = vi.mocked(runtime.archiveRemoteSession!);
    let release!: () => void;
    archive.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
    vi.mocked(outbound.sendText).mockClear();
    const first = controller.controlArchiveTask(id, "workspace");
    const second = controller.controlArchiveTask(id, "workspace");
    await vi.waitFor(() => expect(archive).toHaveBeenCalledOnce());
    try {
      await expect(controller.controlQueueTaskPrompt(id, "Do not enqueue")).rejects.toThrow("正在归档");
      await expect(controller.controlSendTaskPrompt(id, "Do not send")).rejects.toThrow("正在归档");
      expect(store.getSession(id)?.status).toBe("ready");
      expect(store.countQueuedPrompts(id)).toBe(0);
    } finally { release(); }
    expect(await second).toEqual(await first);
    expect(store.getSession(id)?.status).toBe("closed");
    expect(store.getUserContext("chat_id:c1")?.currentSessionId).toBeUndefined();
    expect(archive).toHaveBeenCalledOnce();
    expect(outbound.sendText).not.toHaveBeenCalled();
  });

  test("archives a Workspace task without starting a thread for it", async () => {
    const { controller, runtime, store } = fixture();
    const task = controller.controlCreateWorkspaceTask("sess_archive_empty", "owner", "Empty task", "codex", process.cwd());
    await expect(controller.controlArchiveTask(task.localSessionId, "workspace")).resolves.toMatchObject({ title: "Empty task" });
    expect(store.getSession(task.localSessionId)?.status).toBe("closed");
    expect(runtime.createSession).not.toHaveBeenCalled();
    expect(runtime.archiveRemoteSession).not.toHaveBeenCalled();
  });

  test.each(["history", "failed attempt", "fork"])("does not treat a task with %s as unmaterialized when archiving", async (evidence) => {
    const { controller, runtime, store } = fixture();
    await controller.onMessage(message("/new retained"));
    const id = store.getUserContext("chat_id:c1")!.currentSessionId!;
    const remoteId = store.getSession(id)!.remoteSessionId;
    if (evidence === "history") store.updateRuntimeSession(id, { lastTurnId: "previous", lastTurnStatus: "completed" });
    if (evidence === "failed attempt") {
      store.createTurnAttempt({ attemptId: "failed", localSessionId: id, contextKey: "chat_id:c1", promptText: "previous prompt" });
      store.updateTurnAttempt("failed", { status: "failed" });
    }
    if (evidence === "fork") store.audit("chat_id:c1", "session_forked", {
      forkedLocalSessionId: id, sourceTurnId: "parent-turn", sourceRemoteSessionId: "parent",
    });
    await controller.controlArchiveTask(id);
    expect(runtime.archiveRemoteSession).toHaveBeenCalledWith(remoteId, { allowUnmaterialized: false });
  });

  test.each(["active", "queued", "read failure", "archive failure"])("does not dissolve a group after %s", async (failure) => {
    const { controller, runtime, outbound, store, remoteSessions } = fixture();
    await controller.onMessage({ ...message("/newgroup guarded"), userId: "ou_owner" });
    const key = "chat_id:oc_new_group";
    const id = store.getUserContext(key)!.currentSessionId!;
    const remoteId = store.getSession(id)!.remoteSessionId;
    if (failure === "active") remoteSessions.find((item) => item.id === remoteId)!.status = "active";
    if (failure === "queued") store.enqueuePrompt({ promptId: "queued", localSessionId: id, contextKey: key, text: "wait" });
    if (failure === "read failure") vi.mocked(runtime.readRemoteSession!).mockRejectedValue(new Error("read failed"));
    if (failure === "archive failure") vi.mocked(runtime.archiveRemoteSession!).mockRejectedValue(new Error("archive failed"));
    await expect(controller.controlDismissTask(id)).rejects.toThrow();
    expect(outbound.deleteGroup).not.toHaveBeenCalled();
    expect(store.getSession(id)?.status).not.toBe("closed");
    expect(store.getUserContext(key)?.currentSessionId).toBe(id);
  });

  test("retries only group deletion when an empty task is already archived", async () => {
    const { controller, runtime, outbound, store } = fixture();
    await controller.onMessage({ ...message("/newgroup retry-dismiss"), userId: "ou_owner" });
    const key = "chat_id:oc_new_group";
    const id = store.getUserContext(key)!.currentSessionId!;
    vi.mocked(outbound.deleteGroup!).mockRejectedValueOnce(new Error("Lark unavailable"));
    await expect(controller.controlDismissTask(id)).rejects.toThrow("当前任务已归档，但解散群失败");
    expect(store.getSession(id)?.status).toBe("closed");
    expect(store.getChatContext(key)).toBeDefined();
    await controller.controlDismissTask(id);
    expect(runtime.archiveRemoteSession).toHaveBeenCalledOnce();
    expect(outbound.deleteGroup).toHaveBeenCalledTimes(2);
    expect(store.getChatContext(key)).toBeUndefined();
  });

  test("keeps the group when dismiss confirmation is cancelled", async () => {
    const { controller, outbound, store } = fixture();
    const contextKey = "chat_id:oc_keep";
    store.recordChatContext(contextKey, "group");

    await controller.onCardAction({
      actionId: "dismiss-keep",
      contextKey,
      userId: "ou_owner",
      messageId: "om_dismiss_card",
      value: {
        action: "group_dismiss_keep",
        contextKey,
        sessionId: "session_unused",
        requestedBy: "ou_owner",
      },
    });

    expect(outbound.deleteGroup).not.toHaveBeenCalled();
    expect(outbound.updateInteractiveCard).toHaveBeenCalledWith(
      "om_dismiss_card",
      expect.objectContaining({ config: expect.objectContaining({ width_mode: "compact" }) }),
    );
    expect(store.getChatContext(contextKey)).toBeDefined();
  });

  test("forks a completed task from the sessions card and refreshes the current task", async () => {
    const { controller, remoteSessions, runtime, outbound, store } = fixture();
    remoteSessions.push({
      id: "card_fork_source",
      title: "Card fork source",
      cwd: "D:\\work\\card-fork-source",
      source: "desktop",
      status: "idle",
      lastTurnId: "turn_card_fork_source",
      lastTurnStatus: "completed",
    });
    await controller.onMessage(message("/sessions"));

    await controller.onCardAction({
      actionId: "fork-card-task",
      contextKey: "chat_id:c1",
      messageId: "om_sessions",
      value: {
        action: "session_fork",
        sessionId: "card_fork_source",
        page: "0",
        contextKey: "chat_id:c1",
      },
    });

    const forkedSessionId = store.getUserContext("chat_id:c1")?.currentSessionId;
    expect(runtime.forkSession).toHaveBeenCalledWith(expect.objectContaining({
      localSessionId: forkedSessionId,
      remoteSessionId: "card_fork_source",
      lastTurnId: "turn_card_fork_source",
      title: "Card fork source（分支 1）",
    }));
    expect(store.getSession(forkedSessionId!)).toMatchObject({
      remoteSessionId: "card_fork_source_fork",
      title: "Card fork source（分支 1）",
    });
    expect(outbound.updateInteractiveCard).toHaveBeenCalledWith("om_sessions", expect.any(Object));
    const updatedCard = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls[0]?.[1];
    expect(JSON.stringify(updatedCard)).toContain("Card fork source（分支 1）");
  });

  test("creates and switches to a new task in the selected sessions-card project", async () => {
    const { controller, remoteSessions, runtime, outbound, store } = fixture();
    const cwd = path.resolve("test-workspaces", "card-new-source");
    remoteSessions.push({
      id: "card_new_source",
      title: "Card new source",
      cwd,
      source: "desktop",
      status: "active",
      model: "gpt-5.6-sol",
      reasoningEffort: "xhigh",
      permissionMode: "confirm",
      lastTurnId: "turn_card_new_source",
      lastTurnStatus: "inProgress",
    });
    await controller.onMessage(message("/sessions"));

    await controller.onCardAction({
      actionId: "new-card-task",
      contextKey: "chat_id:c1",
      messageId: "om_sessions",
      value: {
        action: "session_new",
        sessionId: "card_new_source",
        page: "0",
        contextKey: "chat_id:c1",
      },
    });

    const createdSessionId = store.getUserContext("chat_id:c1")?.currentSessionId;
    expect(runtime.createSession).toHaveBeenCalledWith(expect.objectContaining({
      localSessionId: createdSessionId,
      agentName: "codex",
      cwd,
      title: undefined,
      model: "gpt-5.6-sol",
      reasoningEffort: "xhigh",
      permissionMode: "confirm",
    }));
    expect(store.getSession(createdSessionId!)).toMatchObject({
      remoteSessionId: "thr_1",
      cwd,
      model: "gpt-5.6-sol",
      reasoningEffort: "xhigh",
      permissionMode: "confirm",
      status: "ready",
    });
    expect(runtime.interruptRemoteTurn).not.toHaveBeenCalled();
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:c1",
      expect.stringContaining("已创建 Codex 任务"),
    );
    expect(outbound.updateInteractiveCard).toHaveBeenCalledWith("om_sessions", expect.any(Object));
  });

  test("SwitchGroup binds an existing local task, preserves its settings and source, and follows token actions", async () => {
    const { controller, runtime, remoteSessions, outbound, store, presenter } = fixture();
    const cwd = path.resolve("test-workspaces", "shared-project");
    store.getOrCreateUserContext("chat_id:c1", "codex");
    store.createSession({ localSessionId: "shared", contextKey: "chat_id:c1", agentName: "codex", cwd, status: "ready" });
    store.updateRuntimeSession("shared", { runtimeKind: "codex", remoteSessionId: "shared_remote", title: "Keep task title", modelProvider: "custom", model: "gpt-test", reasoningEffort: "high", permissionMode: "confirm", lastTurnId: "shared_turn", lastTurnStatus: "completed" });
    store.setCurrentSession("chat_id:c1", "shared");
    remoteSessions.push({ id: "shared_remote", cwd, title: "Keep task title", source: "agent-bot", status: "idle" });
    await controller.onMessage(message("/sessions Keep"));
    const card = vi.mocked(outbound.sendInteractiveCard).mock.calls.at(-1)![1];
    const token = sessionActionToken(card, "SwitchGroup");
    expect(token).toBeDefined();
    await controller.onCardAction({ actionId: "switch-group-token", contextKey: "chat_id:c1", userId: "ou_user", messageId: "card", value: { t: token! } });
    expect(store.getUserContext("chat_id:oc_new_group")).toMatchObject({ currentSessionId: "shared", boundProjectCwd: cwd, defaultAgent: "codex" });
    expect(store.getUserContext("chat_id:c1")?.currentSessionId).toBe("shared");
    expect(store.listAllSessions()).toHaveLength(1);
    expect(store.getSession("shared")).toMatchObject({ contextKey: "chat_id:c1", title: "Keep task title", modelProvider: "custom", reasoningEffort: "high", permissionMode: "confirm", lastTurnId: "shared_turn" });
    expect(outbound.createGroup).toHaveBeenCalledWith(expect.objectContaining({ name: expect.stringContaining("Keep task title"), userOpenId: "ou_user" }));
    expect(outbound.sendText).toHaveBeenCalledWith("chat_id:oc_new_group", expect.stringContaining("当前模型：gpt-test\n思考强度：high\n权限类型：执行前确认"));
    expect(vi.mocked(outbound.sendText).mock.invocationCallOrder.find((order, i) => vi.mocked(outbound.sendText).mock.calls[i]?.[1] === "正在创建群聊并绑定所选任务，请稍后。")).toBeLessThan(vi.mocked(runtime.inspectRemoteSessionActivity!).mock.invocationCallOrder[0]!);
    expect(outbound.updateInteractiveCard).toHaveBeenCalledWith("card", expect.any(Object));
    expect(runtime.createSession).not.toHaveBeenCalled();
    expect(runtime.forkSession).not.toHaveBeenCalled();
    expect(runtime.resumeSession).not.toHaveBeenCalled();
    expect(runtime.setTitle).not.toHaveBeenCalled();
    expect(presenter.registerSession).toHaveBeenCalledWith("shared", "chat_id:oc_new_group", "Keep task title", cwd, "Codex");
  });

  test("does not offer or execute SwitchGroup for a task bound to the bot's private chat", async () => {
    const { controller, outbound, store } = fixture();
    const context = "chat_id:oc_private";
    await controller.onMessage({ ...message("/new Private task"), contextKey: context, chatId: "oc_private", chatType: "p2p", userId: "ou_owner" });
    const task = store.getUserContext(context)!.currentSessionId!;
    await controller.onMessage({ ...message("/sessions Private"), contextKey: context });
    const card = vi.mocked(outbound.sendInteractiveCard).mock.calls.at(-1)![1];
    expect(sessionActionToken(card, "SwitchGroup")).toBeUndefined();
    await controller.onCardAction({ actionId: "stale-private-switch-group", contextKey: context, userId: "ou_owner",
      value: { action: "session_switch_group", sessionId: task } });
    expect(outbound.createGroup).not.toHaveBeenCalled();
    expect(outbound.sendText).toHaveBeenCalledWith(context, "此任务已关联机器人私聊，无需创建群聊。");
    expect(store.getUserContext(context)?.currentSessionId).toBe(task);
  });

  test("SwitchGroup imports only a local binding for an external task and continues the same remote thread", async () => {
    const { controller, runtime, remoteSessions, outbound, store } = fixture();
    remoteSessions.push({ id: "external_switch_group", title: "External task", cwd: process.cwd(), source: "desktop", status: "idle", modelProvider: "custom", model: "gpt-custom", reasoningEffort: "xhigh", permissionMode: "confirm", lastTurnId: "last_external", lastTurnStatus: "completed" });
    await controller.onCardAction({ actionId: "external-switch-group", contextKey: "chat_id:c1", userId: "ou_user", value: { action: "session_switch_group", sessionId: "agent-runtime:codex:external_switch_group" } });
    const id = store.getUserContext("chat_id:oc_new_group")!.currentSessionId!;
    expect(store.getSession(id)).toMatchObject({ remoteSessionId: "external_switch_group", title: "External task", modelProvider: "custom", model: "gpt-custom", reasoningEffort: "xhigh", permissionMode: "confirm", lastTurnId: "last_external", lastTurnStatus: "completed" });
    expect(store.getUserContext("chat_id:c1")?.currentSessionId).toBeUndefined();
    expect(runtime.createSession).not.toHaveBeenCalled();
    expect(runtime.resumeSession).not.toHaveBeenCalled();
    expect(runtime.forkSession).not.toHaveBeenCalled();
    await controller.onMessage(groupMessage("oc_new_group", "Continue existing work"));
    expect(runtime.resumeSession).toHaveBeenCalledWith(expect.objectContaining({ localSessionId: id, remoteSessionId: "external_switch_group", modelProvider: "custom", model: "gpt-custom", reasoningEffort: "xhigh", permissionMode: "confirm" }));
    expect(runtime.startTurn).toHaveBeenCalledWith(id, "Continue existing work");
  });

  test("SwitchGroup does not redirect a running task and messages in the new group queue instead of steer", async () => {
    const { controller, runtime, store, outboundRouter, presenter } = fixture();
    await controller.onMessage(message("running original work"));
    const id = store.getUserContext("chat_id:c1")!.currentSessionId!;
    store.saveTurnSnapshot("turn_1", id, { sessionId: id, turnId: "turn_1", status: "running", startedAt: 1, plan: [], activities: [], completedTools: [], failedTools: [], fileSummary: [] }, "chat_id:c1");
    vi.mocked(presenter.registerSession).mockClear();
    await controller.onCardAction({ actionId: "running-switch-group", contextKey: "chat_id:c1", userId: "ou_user", value: { action: "session_switch_group", sessionId: "agent-runtime:codex:thr_1" } });
    expect(store.getUserContext("chat_id:oc_new_group")?.currentSessionId).toBe(id);
    expect(outboundRouter.getSessionContextKey(id)).toBe("chat_id:c1");
    expect(presenter.registerSession).not.toHaveBeenCalled();
    expect(runtime.cancelTurn).not.toHaveBeenCalled();
    await controller.onMessage(groupMessage("oc_new_group", "New group followup"));
    expect(runtime.startTurn).toHaveBeenCalledOnce();
    expect(runtime.steerTurn).not.toHaveBeenCalled();
    expect(store.listQueuedPrompts(id)).toEqual(expect.arrayContaining([expect.objectContaining({ text: "New group followup", contextKey: "chat_id:oc_new_group" })]));
  });

  test("SwitchGroup rejects external execution and invalid targets before creating a group", async () => {
    const { controller, runtime, remoteSessions, outbound, store } = fixture();
    remoteSessions.push({ id: "external_busy", title: "Busy", cwd: process.cwd(), source: "desktop", status: "active", lastTurnId: "busy_turn", lastTurnStatus: "inProgress" });
    for (const [actionId, sessionId, userId] of [["busy", "external_busy", "ou_user"], ["missing", "", "ou_user"], ["no-user", "external_busy", undefined]]) {
      await controller.onCardAction({ actionId: actionId!, contextKey: "chat_id:c1", userId, value: { action: "session_switch_group", sessionId } });
    }
    store.createSession({ localSessionId: "closed", contextKey: "chat_id:c1", agentName: "codex", cwd: process.cwd(), status: "closed" });
    await controller.onCardAction({ actionId: "closed", contextKey: "chat_id:c1", userId: "ou_user", value: { action: "session_switch_group", sessionId: "closed" } });
    expect(outbound.createGroup).not.toHaveBeenCalled();
    expect(runtime.interruptRemoteTurn).not.toHaveBeenCalled();
    expect(outbound.sendText).toHaveBeenCalledWith("chat_id:c1", expect.stringContaining("正在外部 Agent 中执行"));
  });

  test("SwitchGroup reports a post-creation binding failure without switching the source", async () => {
    const { controller, runtime, remoteSessions, outbound, store } = fixture();
    remoteSessions.push({ id: "race", title: "Race", cwd: process.cwd(), source: "desktop", status: "idle" });
    vi.mocked(outbound.createGroup!).mockImplementationOnce(async (input) => {
      remoteSessions[0]!.status = "active";
      remoteSessions[0]!.lastTurnStatus = "inProgress";
      return { chatId: "oc_new_group", name: input.name };
    });
    await controller.onCardAction({ actionId: "race", contextKey: "chat_id:c1", userId: "ou_user", value: { action: "session_switch_group", sessionId: "race" } });
    expect(outbound.createGroup).toHaveBeenCalledOnce();
    expect(store.getUserContext("chat_id:oc_new_group")?.currentSessionId).toBeUndefined();
    expect(store.listAllSessions()).toHaveLength(0);
    expect(outbound.sendText).toHaveBeenCalledWith("chat_id:oc_new_group", expect.stringContaining("群已创建，但绑定任务失败"));
    expect(outbound.sendText).toHaveBeenCalledWith("chat_id:c1", expect.stringContaining("已创建，但绑定任务失败"));
    expect(runtime.createSession).not.toHaveBeenCalled();
    expect(runtime.resumeSession).not.toHaveBeenCalled();
  });

  test("SwitchGroup deduplicates concurrent group creation and permits a retry after creation fails", async () => {
    const { controller, remoteSessions, outbound, store } = fixture();
    remoteSessions.push({ id: "dedup", title: "Dedup", cwd: process.cwd(), source: "desktop", status: "idle" });
    let reject!: (error: Error) => void;
    vi.mocked(outbound.createGroup!).mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
    const action = { contextKey: "chat_id:c1", userId: "ou_user", value: { action: "session_switch_group", sessionId: "dedup" } };
    const first = controller.onCardAction({ ...action, actionId: "first" });
    await vi.waitFor(() => expect(outbound.createGroup).toHaveBeenCalledOnce());
    await controller.onCardAction({ ...action, actionId: "second" });
    expect(outbound.createGroup).toHaveBeenCalledOnce();
    expect(outbound.sendText).toHaveBeenCalledWith("chat_id:c1", expect.stringContaining("请勿重复点击"));
    reject(new Error("create failed"));
    await first;
    expect(store.listAllSessions()).toHaveLength(0);
    await controller.onCardAction({ ...action, actionId: "retry" });
    expect(outbound.createGroup).toHaveBeenCalledTimes(2);
    expect(store.getUserContext("chat_id:oc_new_group")?.currentSessionId).toBeDefined();
  });

  test("SwitchGroup respects the owning Agent and creates a projectless group from a topic", async () => {
    const cwd = path.join(os.homedir(), "Documents", "Codex", "2026-09-22", "new-chat");
    const remote = { id: "shared_id", title: "TraeX task", cwd, source: "traex", status: "idle" as const, model: "traex-model" };
    const traex = {
      kind: "codex", readRemoteSession: vi.fn(async () => remote), getSession: vi.fn(),
      onEvent: vi.fn(() => () => undefined), close: vi.fn(),
    } as unknown as AgentRuntime;
    const { controller, runtime, remoteSessions, outbound, store } = fixture({ traex });
    remoteSessions.push({ id: "shared_id", title: "Unrelated Codex task", cwd: process.cwd(), source: "desktop", status: "idle" });
    const contextKey = "chat_id:c1:thread_id:topic";
    await controller.onCardAction({ actionId: "topic-switch-group", contextKey: "chat_id:c1", userId: "ou_user", messageId: "topic-card", value: { action: "session_switch_group", sessionId: "agent-runtime:traex:shared_id", contextKey } });
    expect(traex.readRemoteSession).toHaveBeenCalledTimes(2);
    expect(runtime.readRemoteSession).not.toHaveBeenCalled();
    const group = store.getUserContext("chat_id:oc_new_group")!;
    expect(group).toMatchObject({ defaultAgent: "traex" });
    expect(group.boundProjectCwd).toBeUndefined();
    expect(store.getSession(group.currentSessionId!)).toMatchObject({ agentName: "traex", remoteSessionId: "shared_id", cwd, title: "TraeX task", model: "traex-model" });
    expect(store.getUserContext(contextKey)?.currentSessionId).toBeUndefined();
    expect(outbound.createGroup).toHaveBeenCalledWith(expect.objectContaining({ name: "[traex] TraeX task" }));
    expect(outbound.sendText).toHaveBeenCalledWith("chat_id:oc_new_group", expect.stringContaining("未绑定（Projectless）"));
    expect(outbound.replyText).toHaveBeenCalledWith(contextKey, { messageId: "topic-card", replyInThread: true }, expect.stringContaining("已创建飞书群"));
  });

  test("SwitchGroup reuses a canonical task attached during the group-creation request", async () => {
    const { controller, runtime, remoteSessions, outbound, store } = fixture();
    remoteSessions.push({ id: "appeared", title: "Same task", cwd: process.cwd(), source: "desktop", status: "idle" });
    vi.mocked(outbound.createGroup!).mockImplementationOnce(async (input) => {
      store.createSession({ localSessionId: "canonical", contextKey: "chat_id:other", agentName: "codex", cwd: process.cwd(), status: "ready" });
      store.updateRuntimeSession("canonical", { runtimeKind: "codex", remoteSessionId: "appeared", title: "Same task" });
      return { chatId: "oc_new_group", name: input.name };
    });
    await controller.onCardAction({ actionId: "appeared", contextKey: "chat_id:c1", userId: "ou_user", value: { action: "session_switch_group", sessionId: "appeared" } });
    expect(store.getUserContext("chat_id:oc_new_group")?.currentSessionId).toBe("canonical");
    expect(store.listAllSessions()).toHaveLength(1);
    expect(runtime.createSession).not.toHaveBeenCalled();
  });

  test("creates a new group and task in the selected sessions-card project", async () => {
    const { controller, remoteSessions, runtime, outbound, store } = fixture();
    const cwd = path.resolve("test-workspaces", "card-new-group-source");
    remoteSessions.push({
      id: "card_new_group_source",
      title: "Card new group source",
      cwd,
      source: "desktop",
      status: "idle",
      model: "gpt-5.6-sol",
      reasoningEffort: "xhigh",
      permissionMode: "confirm",
      lastTurnId: "turn_card_new_group_source",
      lastTurnStatus: "completed",
    });
    await controller.onMessage(message("/sessions"));

    await controller.onCardAction({
      actionId: "new-group-card-task",
      contextKey: "chat_id:c1",
      userId: "ou_current_user",
      messageId: "om_sessions",
      value: {
        action: "session_new_group",
        sessionId: "card_new_group_source",
        page: "0",
        contextKey: "chat_id:c1",
      },
    });

    const groupInput = (outbound.createGroup as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0];
    expect(groupInput).toEqual(expect.objectContaining({
      name: expect.stringMatching(/^\[codex\] \[[^\]]+\] 新任务 \(\d{2}-\d{2}\)$/u),
      userOpenId: "ou_current_user",
      avatarPng: expect.any(Uint8Array),
    }));
    const taskTitle = groupInput?.name.replace(/^\[codex\] \[[^\]]+\] /u, "");
    expect(taskTitle).toMatch(/^新任务 \(\d{2}-\d{2}\)$/u);
    const groupSessionId = store.getUserContext("chat_id:oc_new_group")?.currentSessionId;
    expect(runtime.createSession).toHaveBeenCalledWith(expect.objectContaining({
      localSessionId: groupSessionId,
      agentName: "codex",
      cwd,
      title: taskTitle,
      model: "gpt-5.6-sol",
      reasoningEffort: "xhigh",
      permissionMode: "confirm",
    }));
    expect(store.getSession(groupSessionId!)).toMatchObject({
      contextKey: "chat_id:oc_new_group",
      cwd,
      title: taskTitle,
      model: "gpt-5.6-sol",
      reasoningEffort: "xhigh",
      permissionMode: "confirm",
      status: "ready",
    });
    expect(store.getUserContext("chat_id:c1")?.currentSessionId).toBeUndefined();
    expect(outbound.updateInteractiveCard).toHaveBeenCalledWith("om_sessions", expect.any(Object));
  });

  test("forks a selected sessions-card task into a new group", async () => {
    const { controller, remoteSessions, runtime, outbound, store } = fixture();
    const cwd = path.resolve("test-workspaces", "card-fork-group-source");
    remoteSessions.push({
      id: "card_fork_group_source",
      title: "Card fork group source",
      cwd,
      source: "desktop",
      status: "idle",
      lastTurnId: "turn_card_fork_group_source",
      lastTurnStatus: "completed",
    });
    await controller.onMessage(message("/sessions"));

    await controller.onCardAction({
      actionId: "fork-group-card-task",
      contextKey: "chat_id:c1",
      userId: "ou_current_user",
      messageId: "om_sessions",
      value: {
        action: "session_fork_group",
        sessionId: "card_fork_group_source",
        page: "0",
        contextKey: "chat_id:c1",
      },
    });

    expect(outbound.createGroup).toHaveBeenCalledWith(expect.objectContaining({
      name: expect.stringContaining("Card fork group source（分支 1）"),
      userOpenId: "ou_current_user",
      avatarPng: expect.any(Uint8Array),
    }));
    const groupSessionId = store.getUserContext("chat_id:oc_new_group")?.currentSessionId;
    expect(runtime.forkSession).toHaveBeenCalledWith(expect.objectContaining({
      localSessionId: groupSessionId,
      remoteSessionId: "card_fork_group_source",
      lastTurnId: "turn_card_fork_group_source",
      cwd,
      title: "Card fork group source（分支 1）",
    }));
    expect(store.getSession(groupSessionId!)).toMatchObject({
      contextKey: "chat_id:oc_new_group",
      remoteSessionId: "card_fork_group_source_fork",
      lastTurnId: "turn_card_fork_group_source",
      lastTurnStatus: "completed",
      status: "ready",
    });
    expect(store.getUserContext("chat_id:c1")?.currentSessionId).toBeUndefined();
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:c1",
      expect.stringContaining("已将指定任务 Fork 到飞书群"),
    );
    expect(outbound.updateInteractiveCard).toHaveBeenCalledWith("om_sessions", expect.any(Object));
  });

  test("inherits locally tracked execution settings when the remote task omits them", async () => {
    const { controller, remoteSessions, runtime, outbound, store } = fixture();
    const cwd = path.resolve("test-workspaces", "locally-tracked-source");
    store.createSession({
      localSessionId: "local_card_new_source",
      contextKey: "chat_id:source",
      agentName: "codex",
      cwd,
      status: "ready",
    });
    store.updateRuntimeSession("local_card_new_source", {
      runtimeKind: "codex",
      remoteSessionId: "locally_tracked_source",
      model: "gpt-5.6-sol",
      reasoningEffort: "high",
      permissionMode: "auto",
    });
    remoteSessions.push({
      id: "locally_tracked_source",
      cwd,
      source: "agent-bot",
      status: "idle",
    });

    await controller.onCardAction({
      actionId: "new-locally-tracked-card-task",
      contextKey: "chat_id:c1",
      messageId: "om_sessions",
      value: {
        action: "session_new",
        sessionId: "locally_tracked_source",
        page: "0",
        contextKey: "chat_id:c1",
      },
    });

    expect(runtime.createSession).toHaveBeenCalledWith(expect.objectContaining({
      cwd,
      model: "gpt-5.6-sol",
      reasoningEffort: "high",
      permissionMode: "auto",
    }));
    expect(outbound.updateInteractiveCard).toHaveBeenCalledWith("om_sessions", expect.any(Object));
  });

  test("forks an active task from its latest completed turn through the sessions card", async () => {
    const { controller, remoteSessions, runtime, outbound, store } = fixture();
    remoteSessions.push({
      id: "active_card_fork_source",
      title: "Active card fork source",
      cwd: "D:\\work\\active-card-fork-source",
      source: "desktop",
      status: "active",
      lastTurnId: "turn_still_running",
      lastCompletedTurnId: "turn_latest_completed",
      lastTurnStatus: "inProgress",
    });
    await controller.onMessage(message("/sessions"));

    await controller.onCardAction({
      actionId: "fork-active-card-task",
      contextKey: "chat_id:c1",
      messageId: "om_sessions",
      value: {
        action: "session_fork",
        sessionId: "active_card_fork_source",
        page: "0",
        contextKey: "chat_id:c1",
      },
    });

    const forkedSessionId = store.getUserContext("chat_id:c1")?.currentSessionId;
    expect(runtime.forkSession).toHaveBeenCalledWith(expect.objectContaining({
      localSessionId: forkedSessionId,
      remoteSessionId: "active_card_fork_source",
      lastTurnId: "turn_latest_completed",
      title: "Active card fork source（分支 1）",
    }));
    expect(store.getSession(forkedSessionId!)).toMatchObject({
      remoteSessionId: "active_card_fork_source_fork",
      status: "ready",
      lastTurnId: "turn_latest_completed",
      lastTurnStatus: "completed",
    });
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:c1",
      expect.stringContaining("已从指定任务最近已完成轮次创建分支"),
    );
    expect(outbound.updateInteractiveCard).toHaveBeenCalledWith("om_sessions", expect.any(Object));
  });

  test("pages through ten tasks at a time in the same sessions card", async () => {
    const { controller, remoteSessions, runtime, outbound, store } = fixture();
    for (let index = 1; index <= 22; index += 1) {
      remoteSessions.push({
        id: `task_${index}`,
        title: `Task ${index}`,
        cwd: "D:\\work\\shared",
        source: "vscode",
        status: "idle",
        updatedAt: 100 - index,
      });
    }

    await controller.onMessage(message("/sessions"));

    const initialCard = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls[0]?.[1];
    const initial = JSON.stringify(initialCard);
    const initialPanels = (initialCard as { body: { elements: Array<Record<string, unknown>> } })
      .body.elements.filter((item) => item.tag === "collapsible_panel");
    expect(initialPanels).toHaveLength(10);
    expect(JSON.stringify(initialPanels[0]?.header)).toContain("1. Task 1 · codex");
    expect(JSON.stringify(initialPanels.at(-1)?.header)).toContain("10. Task 10 · codex");
    expect(initial).toContain("<font color='blue'>Next</font>");
    expect(sessionOverflowActions(initialCard, store)).toContainEqual(expect.objectContaining({
      action: "session_page",
      page: "1",
    }));
    expect(initial).not.toContain("<font color='blue'>Previous</font>");
    expect(initial).toContain("> 项目菜单：**New** 新建任务，**NewGroup** 新建群。");
    expect(initial).toContain("> 任务详情：**Switch** 切换，运行中任务可用 **Stop** 发送停止信号，**Fork** / **ForkGroup** 创建分支，**Status** 查看状态，**Archive** 归档。");
    expect(initial.indexOf("<font color='blue'>Next</font>")).toBeLessThan(
      initial.indexOf("> 项目菜单：**New** 新建任务"),
    );

    await controller.onCardAction({
      actionId: "sessions-next-page",
      contextKey: "chat_id:c1",
      messageId: "om_sessions",
      value: { action: "session_page", page: "1" },
    });

    expect(runtime.listRemoteSessions).toHaveBeenLastCalledWith({ searchTerm: undefined, limit: 20 });
    const secondPageCard = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls[0]?.[1];
    const secondPage = JSON.stringify(secondPageCard);
    const secondPagePanels = (secondPageCard as { body: { elements: Array<Record<string, unknown>> } })
      .body.elements.filter((item) => item.tag === "collapsible_panel");
    const secondPageProjectRow = (secondPageCard as { body: { elements: Array<Record<string, unknown>> } })
      .body.elements.find((item) => JSON.stringify(item).includes("📁"));
    expect(secondPagePanels.map((item) => JSON.stringify(item.header))).toEqual([
      expect.stringContaining("11. Task 11 · codex"),
      expect.stringContaining("12. Task 12 · codex"),
      expect.stringContaining("13. Task 13 · codex"),
      expect.stringContaining("14. Task 14 · codex"),
      expect.stringContaining("15. Task 15 · codex"),
      expect.stringContaining("16. Task 16 · codex"),
      expect.stringContaining("17. Task 17 · codex"),
      expect.stringContaining("18. Task 18 · codex"),
      expect.stringContaining("19. Task 19 · codex"),
      expect.stringContaining("20. Task 20 · codex"),
    ]);
    expect(sessionOverflowActions(secondPageProjectRow, store, "om_sessions")).toContainEqual(expect.objectContaining({
      action: "session_new",
      sessionId: "agent-runtime:codex:task_1",
    }));
    expect(secondPage).toContain("<font color='blue'>Previous</font>");
    expect(secondPage).toContain("<font color='blue'>Next</font>");

    await controller.onCardAction({
      actionId: "sessions-previous-page",
      contextKey: "chat_id:c1",
      messageId: "om_sessions",
      value: { action: "session_page", page: "0" },
    });
    const firstPageAgain = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls[1]?.[1];
    const firstPageAgainPanels = (firstPageAgain as { body: { elements: Array<Record<string, unknown>> } })
      .body.elements.filter((item) => item.tag === "collapsible_panel");
    expect(firstPageAgainPanels.map((item) => JSON.stringify(item.header))).toHaveLength(10);
    expect(JSON.stringify(firstPageAgainPanels.at(-1)?.header)).toContain("10. Task 10 · codex");
  });

  test("stops an external task even when another context has a local route for it", async () => {
    const { controller, remoteSessions, runtime, store } = fixture();
    store.createSession({
      localSessionId: "other_context_route",
      contextKey: "chat_id:c2",
      agentName: "codex",
      cwd: "D:\\work\\external",
      status: "ready",
    });
    store.updateRuntimeSession("other_context_route", {
      runtimeKind: "codex",
      remoteSessionId: "shared_external",
    });
    remoteSessions.push({
      id: "shared_external",
      title: "External build",
      cwd: "D:\\work\\external",
      source: "vscode",
      status: "active",
      lastTurnId: "turn_shared",
      lastTurnStatus: "inProgress",
    });

    await controller.onCardAction({
      actionId: "stop-card-cross-context",
      contextKey: "chat_id:c1",
      messageId: "om_sessions",
      value: { action: "session_stop", sessionId: "shared_external" },
    });

    expect(runtime.interruptRemoteTurn).toHaveBeenCalledWith("shared_external", "turn_shared");
  });

  test("uses the remote terminal state instead of a stale local running state", async () => {
    const { controller, remoteSessions, outbound, store } = fixture();
    store.createSession({
      localSessionId: "stale_running",
      contextKey: "chat_id:c1",
      agentName: "codex",
      cwd: "D:\\work\\stale",
      status: "running",
    });
    store.updateRuntimeSession("stale_running", {
      runtimeKind: "codex",
      remoteSessionId: "remote_completed",
      lastTurnId: "turn_completed",
      lastTurnStatus: "running",
    });
    remoteSessions.push({
      id: "remote_completed",
      title: "Completed elsewhere",
      cwd: "D:\\work\\stale",
      source: "vscode",
      status: "not_loaded",
      lastTurnId: "turn_completed",
      lastTurnStatus: "completed",
      lastUserPrompt: "Verify the completed task",
    });

    await controller.onMessage(message("/sessions"));

    const card = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls[0]?.[1];
    const serialized = JSON.stringify(card);
    expect(serialized).toContain("Verify the completed task");
    expect(serialized).not.toContain("remote_completed");
    expect(serialized).not.toContain("未加载");
    expect(serialized).not.toContain("个活跃");
  });

  test("always lists the current task before other active tasks", async () => {
    const { controller, remoteSessions, outbound, store } = fixture();
    await controller.onMessage(message("/new"));
    remoteSessions.push({
      id: "active_external",
      title: "Running elsewhere",
      cwd: "D:\\work",
      source: "vscode",
      status: "active",
      lastTurnStatus: "inProgress",
      updatedAt: Date.now() + 1_000,
    });

    await controller.onMessage(message("/sessions"));

    const card = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls[0]?.[1];
    const serialized = JSON.stringify(card);
    const actions = sessionOverflowActions(card, store);
    expect(serialized.indexOf("新任务")).toBeLessThan(serialized.indexOf("Running elsewhere"));
    expect(actions).not.toContainEqual(expect.objectContaining({ action: "session_switch", sessionId: "agent-runtime:codex:thr_1" }));
    expect(actions).not.toContainEqual(expect.objectContaining({ action: "session_stop", sessionId: "agent-runtime:codex:thr_1" }));
    expect(actions).toContainEqual(expect.objectContaining({ action: "session_fork", sessionId: "agent-runtime:codex:thr_1" }));
    expect(actions).toContainEqual(expect.objectContaining({ action: "session_status", sessionId: "agent-runtime:codex:thr_1" }));
    expect(actions).toContainEqual(expect.objectContaining({ action: "session_status", sessionId: "agent-runtime:codex:active_external" }));
  });

  test("switches by the one-based order from the last sessions list", async () => {
    const { controller, remoteSessions, outbound, store } = fixture();
    await controller.onMessage(message("/new"));
    remoteSessions.push({
      id: "external_second",
      title: "Second task",
      cwd: "D:\\work\\second",
      source: "vscode",
      status: "idle",
      updatedAt: Date.now(),
    });

    await controller.onMessage(message("/sessions"));
    const card = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls[0]?.[1];
    const serialized = JSON.stringify(card);
    expect(serialized).toContain("1. ✅ 未命名任务 · codex");
    expect(serialized).toContain("2. Second task · codex");
    await controller.onMessage(message("/switch 2"));

    const context = store.getOrCreateUserContext("chat_id:c1", "codex");
    expect(context.currentSessionId).toBeDefined();
    const currentId = context.currentSessionId;
    expect(store.getSession(currentId!)?.remoteSessionId).toBe("external_second");
  });

  test("switches from a sessions card callback and refreshes the current marker", async () => {
    const { controller, remoteSessions, outbound, store } = fixture();
    remoteSessions.push({
      id: "external_card_switch",
      title: "Card target",
      cwd: "D:\\work\\card-target",
      source: "vscode",
      status: "idle",
    });

    await controller.onCardAction({
      actionId: "switch-card-task",
      contextKey: "chat_id:c1",
      messageId: "om_sessions",
      value: { action: "session_switch", sessionId: "external_card_switch" },
    });

    expect(outbound.sendText).toHaveBeenCalledWith("chat_id:c1", expect.stringContaining("已切换到任务"));
    const context = store.getOrCreateUserContext("chat_id:c1", "codex");
    expect(context.currentSessionId).toBeDefined();
    const currentId = context.currentSessionId;
    expect(store.getSession(currentId!)?.remoteSessionId).toBe("external_card_switch");
    expect(outbound.updateInteractiveCard).toHaveBeenCalledWith("om_sessions", expect.any(Object));
    const updatedCard = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls[0]?.[1];
    expect(JSON.stringify(updatedCard)).toContain("✅");
  });

  test("shows task status from a sessions card without switching tasks", async () => {
    const { controller, remoteSessions, outbound, store } = fixture();
    remoteSessions.push({
      id: "status_target",
      title: "Status target",
      cwd: "D:\\work\\status-target",
      source: "vscode",
      status: "idle",
      lastTurnId: "turn_status",
      lastTurnStatus: "completed",
      finalResponse: "Status result",
    });

    await controller.onCardAction({
      actionId: "sessions-task-status",
      contextKey: "chat_id:c1",
      messageId: "om_sessions",
      value: { action: "session_status", sessionId: "status_target" },
    });

    expect(store.getOrCreateUserContext("chat_id:c1", "codex").currentSessionId).toBeUndefined();
    expect(outbound.sendInteractiveCard).toHaveBeenCalledOnce();
    const card = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls[0]?.[1];
    const serialized = JSON.stringify(card);
    expect(serialized).toContain("Agent 状态：Status target");
    expect(serialized).toContain("status_target");
    expect(serialized).toContain("已执行轮次 / 磁盘占用");
    expect(serialized).toContain("1 轮 / 700 MB");
    expect(serialized).toContain("Status result");
    expect(serialized).toContain('"element_id":"status_execution_details"');
    expect(serialized).toContain('"expanded":false');
    expect(serialized.indexOf("最终结果")).toBeLessThan(serialized.indexOf('"element_id":"status_execution_details"'));
    expect(serialized).toContain("<font color='blue'>Refresh</font>");
    expect(serialized).toContain('"action":"session_status_refresh","sessionId":"agent-runtime:codex:status_target","cardView":"status"');
    expect(serialized).toContain("<font color='blue'>Switch</font>");
    expect(serialized).toContain('"action":"session_switch","sessionId":"agent-runtime:codex:status_target","cardView":"status"');
  });

  test("refreshes a status card in place with the latest task state", async () => {
    const { controller, remoteSessions, outbound } = fixture();
    remoteSessions.push({
      id: "refresh_status_target",
      title: "Refresh status target",
      cwd: "D:\\work\\refresh-status",
      source: "vscode",
      status: "idle",
      lastTurnId: "turn_before_refresh",
      lastTurnStatus: "completed",
      finalResponse: "Result before refresh",
    });

    await controller.onCardAction({
      actionId: "show-refreshable-status",
      contextKey: "chat_id:c1",
      messageId: "om_sessions",
      value: { action: "session_status", sessionId: "refresh_status_target" },
    });
    Object.assign(remoteSessions[0]!, {
      status: "active",
      lastTurnId: "turn_after_refresh",
      lastTurnStatus: "inProgress",
      lastActivity: "Running after refresh",
      finalResponse: undefined,
    });

    await controller.onCardAction({
      actionId: "refresh-task-status",
      contextKey: "chat_id:c1",
      messageId: "om_status",
      value: {
        action: "session_status_refresh",
        sessionId: "refresh_status_target",
        cardView: "status",
        contextKey: "chat_id:c1",
      },
    });

    expect(outbound.sendInteractiveCard).toHaveBeenCalledOnce();
    expect(outbound.updateInteractiveCard).toHaveBeenCalledWith("om_status", expect.any(Object));
    const refreshedCard = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    const serialized = JSON.stringify(refreshedCard);
    expect(serialized).toContain("turn_after_refresh");
    expect(serialized).toContain("Running after refresh");
    expect(serialized).toContain('"action":"session_status_refresh","sessionId":"agent-runtime:codex:refresh_status_target"');
    expect(serialized).toContain('"action":"session_stop","sessionId":"agent-runtime:codex:refresh_status_target"');
    expect(serialized).not.toContain("Result before refresh");
  });

  test("stops an active external task from its status card and changes the action to Switch", async () => {
    const { controller, remoteSessions, runtime, outbound } = fixture();
    remoteSessions.push({
      id: "active_status_target",
      title: "Active status target",
      cwd: "D:\\work\\active-status",
      source: "vscode",
      status: "active",
      lastTurnId: "turn_active_status",
      lastTurnStatus: "inProgress",
    });

    await controller.onCardAction({
      actionId: "show-active-task-status",
      contextKey: "chat_id:c1",
      messageId: "om_sessions",
      value: { action: "session_status", sessionId: "active_status_target" },
    });
    const statusCard = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls[0]?.[1];
    expect(JSON.stringify(statusCard)).toContain(
      '"action":"session_stop","sessionId":"agent-runtime:codex:active_status_target","cardView":"status"',
    );

    await controller.onCardAction({
      actionId: "stop-from-task-status",
      contextKey: "chat_id:c1",
      messageId: "om_status",
      value: { action: "session_stop", sessionId: "active_status_target", cardView: "status" },
    });

    expect(runtime.interruptRemoteTurn).toHaveBeenCalledWith("active_status_target", "turn_active_status");
    expect(outbound.updateInteractiveCard).toHaveBeenCalledWith("om_status", expect.any(Object));
    const updatedCard = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    const serialized = JSON.stringify(updatedCard);
    expect(serialized).toContain("<font color='blue'>Switch</font>");
    expect(serialized).toContain(
      '"action":"session_switch","sessionId":"agent-runtime:codex:active_status_target","cardView":"status"',
    );
    expect(serialized).not.toContain(
      '"action":"session_stop","sessionId":"agent-runtime:codex:active_status_target","cardView":"status"',
    );
  });

  test("shows plan confirmation in task status without ending the active task", async () => {
    const { controller, outbound, store, runtime } = fixture();
    await controller.onMessage(message("prepare a plan"));
    const task = store.listSessions("chat_id:c1")[0]!;
    store.saveTurnSnapshot("turn_1", task.localSessionId, {
      sessionId: task.localSessionId, turnId: "turn_1", status: "waiting_for_approval", startedAt: 1_000,
      assistantText: "", plan: [], activities: [], completedTools: [], failedTools: [], fileSummary: [],
      approval: { id: "mode:thr_1:r1", kind: "mode_change", title: "确认方案并开始执行", options: [] },
    });
    await controller.onMessage(message("/status"));
    const card = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    expect(JSON.stringify(card)).toContain("**状态 / 最近结果**：等待确认 / 等待确认");
    expect(JSON.stringify(card)).toContain("任务正在等待确认，尚无最终结果。");
    expect(JSON.stringify(card)).not.toContain("任务仍在执行，尚无最终结果。");
    expect(store.getSession(task.localSessionId)?.status).toBe("running");
    expect(runtime.getSession(task.localSessionId)?.activeTurnId).toBe("turn_1");
  });

  test.each(["accept", "decline", "cancel"])("routes plan %s callbacks without stopping the task", async (decision) => {
    const { controller, runtime, store } = fixture();
    await controller.onMessage(message("prepare a plan"));
    const task = store.listSessions("chat_id:c1")[0]!;
    const pending = createTurnViewState(task.localSessionId, "turn_1", Date.now());
    pending.status = "waiting_for_approval";
    pending.approval = { id: "mode:thr_1:r1", kind: "mode_change", title: "确认方案",
      options: [{ id: "accept", label: "执行" }, { id: "decline", label: "修改" }, { id: "cancel", label: "取消" }] };
    store.saveTurnSnapshot("turn_1", task.localSessionId, pending);
    await controller.onCardAction({
      actionId: `plan-${decision}`, contextKey: "chat_id:c1",
      value: { action: "approval", sessionId: task.localSessionId, turnId: "turn_1", requestId: "mode:thr_1:r1", decision },
    });
    expect(runtime.respondToApproval).toHaveBeenCalledWith(task.localSessionId, "mode:thr_1:r1", decision);
    expect(runtime.cancelTurn).not.toHaveBeenCalled();
  });

  test.each(["running", "completed"] as const)("links the %s Turn from the status card", async (status) => {
    const { controller, outbound, presenter, runtime, remoteSessions, store } = fixture();
    await controller.onMessage(message("preview this task"));
    const id = store.getUserContext("chat_id:c1")!.currentSessionId!;
    if (status === "completed") {
      runtime.getSession(id)!.activeTurnId = undefined;
      Object.assign(remoteSessions[0]!, { status: "idle", lastTurnStatus: "completed" });
      store.updateSession(id, { status: "ready" });
      store.updateRuntimeSession(id, { lastTurnStatus: "completed" });
    }
    const url = "https://viewer.example/prefix/turn-preview/signed?turn=turn_1";
    vi.mocked(presenter.getTurnPreviewUrl!).mockReturnValue(url);
    await controller.onMessage(message("/status"));
    expect(presenter.getTurnPreviewUrl).toHaveBeenLastCalledWith("turn_1");
    const card = JSON.stringify(vi.mocked(outbound.sendInteractiveCard).mock.calls.at(-1)?.[1]);
    expect(card).toContain("<font color='blue'>Preview</font>");
    expect(card).toContain(JSON.stringify({ type: "open_url", default_url: url }));
    expect(card.indexOf(">Refresh</font>")).toBeLessThan(card.indexOf(">Preview</font>"));
    if (status === "running") expect(card.indexOf(">Stop</font>")).toBeLessThan(card.indexOf(">Preview</font>"));
  });

  test("continues an approved plan in the original conversation before queued prompts", async () => {
    const { controller, runtime, store, sessions, remoteSessions, listeners, presenter, outbound } = fixture();
    vi.mocked(outbound.addReaction!).mockResolvedValue("reaction_on_it");
    await controller.onMessage(message("implement the pagination"));
    const task = store.listSessions("chat_id:c1")[0]!;
    const attempt = store.findIncompleteTurnAttemptForSession(task.localSessionId)!;
    store.updateTurnAttempt(attempt.attemptId, { replyMessageId: "topic-root" });
    const emit = (event: RuntimeEvent) => { for (const listener of listeners) listener(event); };
    let finishCard!: () => void;
    vi.mocked(presenter.onEvent).mockImplementationOnce(() => new Promise<void>((resolve) => { finishCard = resolve; }));
    sessions.get(task.localSessionId)!.activeTurnId = undefined;
    Object.assign(remoteSessions[0]!, { status: "idle", lastTurnStatus: "completed" });
    const event = { type: "turn_completed", sessionId: task.localSessionId, turnId: "turn_1", finalResponse: "", approvedPlan: true } as const;
    emit(event);
    emit(event);
    expect(store.getServerActivityState().runningSessions).toBe(1);
    await controller.onMessage(message("also test the last page"));
    expect(store.countQueuedPrompts(task.localSessionId)).toBe(1);
    expect(runtime.startTurn).toHaveBeenCalledTimes(1);
    expect(runtime.steerTurn).not.toHaveBeenCalled();
    expect(store.getMessageReaction("m-implement the pagination")?.status).toBe("pending");
    vi.mocked(runtime.startTurn).mockImplementationOnce(async (sessionId) => {
      sessions.get(sessionId)!.activeTurnId = "turn_implementation";
      Object.assign(remoteSessions[0]!, { status: "active", lastTurnId: "turn_implementation", lastTurnStatus: "inProgress" });
      emit({ type: "turn_started", sessionId, turnId: "turn_implementation", startedAt: Date.now() });
      return "turn_implementation";
    });
    finishCard();
    await vi.waitFor(() => expect(store.getMessageReaction("m-implement the pagination")).toMatchObject({
      status: "pending", turnId: "turn_implementation",
    }));
    expect(runtime.startTurn).toHaveBeenCalledTimes(2);
    expect(runtime.startTurn).toHaveBeenLastCalledWith(task.localSessionId, {
      text: expect.stringContaining("The proposed plan has been approved"), collaborationMode: "default",
    });
    expect(vi.mocked(runtime.startTurn).mock.calls.at(-1)?.[1]).toMatchObject({
      text: expect.stringContaining("user explicitly requested discussion or planning only"),
    });
    expect(presenter.startPendingTurn).toHaveBeenLastCalledWith(
      task.localSessionId, "chat_id:c1", expect.any(String),
      { messageId: "topic-root", replyInThread: true }, "方案已确认，继续执行",
    );
    expect(store.getTurnAttempt(attempt.attemptId)?.status).toBe("completed");
    expect(store.findIncompleteTurnAttemptForSession(task.localSessionId)).toMatchObject({
      turnId: "turn_implementation", contextKey: "chat_id:c1", replyMessageId: "topic-root",
    });
    expect(store.countQueuedPrompts(task.localSessionId)).toBe(1);
    sessions.get(task.localSessionId)!.activeTurnId = undefined;
    Object.assign(remoteSessions[0]!, { status: "idle", lastTurnStatus: "completed" });
    emit({ type: "turn_completed", sessionId: task.localSessionId, turnId: "turn_implementation", finalResponse: "Done" });
    await vi.waitFor(() => expect(runtime.startTurn).toHaveBeenCalledTimes(3));
    expect(runtime.startTurn).toHaveBeenLastCalledWith(task.localSessionId, "also test the last page");
  });

  test.each(["stopped", "reset", "closed", "backend-continued", "start-failed"])(
    "handles approved plan handoff when %s", async (scenario) => {
      const { controller, runtime, store, sessions, remoteSessions, listeners, presenter, outbound } = fixture();
      vi.mocked(outbound.addReaction!).mockResolvedValue("reaction_on_it");
      await controller.onMessage(message("implement the plan"));
      const task = store.listSessions("chat_id:c1")[0]!;
      sessions.get(task.localSessionId)!.activeTurnId = undefined;
      Object.assign(remoteSessions[0]!, { status: "idle", lastTurnStatus: "completed" });
      let finishCard!: () => void;
      vi.mocked(presenter.onEvent).mockImplementationOnce(() => new Promise<void>((resolve) => { finishCard = resolve; }));
      for (const listener of listeners) listener({
        type: "turn_completed", sessionId: task.localSessionId, turnId: "turn_1", finalResponse: "", approvedPlan: true,
      });
      if (scenario === "stopped") await controller.onMessage(message("/stop"));
      if (scenario === "reset") {
        // A reset to different history changes the same local task's remote thread.
        store.updateRuntimeSession(task.localSessionId, { remoteSessionId: "reset-thread" });
      }
      if (scenario === "closed") store.updateSession(task.localSessionId, { status: "closed" });
      if (scenario === "backend-continued") {
        sessions.get(task.localSessionId)!.activeTurnId = "backend-turn";
        for (const listener of listeners) listener({
          type: "turn_started", sessionId: task.localSessionId, turnId: "backend-turn", startedAt: Date.now(),
        });
      }
      if (scenario === "start-failed") vi.mocked(runtime.startTurn).mockRejectedValueOnce(new Error("invalid model configuration"));
      finishCard();
      if (scenario === "backend-continued") {
        await vi.waitFor(() => expect(store.getMessageReaction("m-implement the plan")?.turnId).toBe("backend-turn"));
      } else {
        await vi.waitFor(() => expect(store.getMessageReaction("m-implement the plan")?.status).not.toBe("pending"));
      }
      expect(runtime.startTurn).toHaveBeenCalledTimes(scenario === "start-failed" ? 2 : 1);
      if (scenario === "start-failed") {
        expect(outbound.sendText).toHaveBeenCalledWith("chat_id:c1", expect.stringContaining("后续执行启动失败"));
      }
    },
  );

  test("does not start implementation if Stop arrives while sending its pending card", async () => {
    const { controller, runtime, store, sessions, remoteSessions, listeners, presenter } = fixture();
    await controller.onMessage(message("implement the plan"));
    const task = store.listSessions("chat_id:c1")[0]!;
    sessions.get(task.localSessionId)!.activeTurnId = undefined;
    Object.assign(remoteSessions[0]!, { status: "idle", lastTurnStatus: "completed" });
    let finishCard: (() => void) | undefined;
    vi.mocked(presenter.startPendingTurn).mockImplementationOnce(() => new Promise<string>((resolve) => {
      finishCard = () => resolve("pending_stopped_plan");
    }));
    for (const listener of listeners) listener({
      type: "turn_completed", sessionId: task.localSessionId, turnId: "turn_1", finalResponse: "", approvedPlan: true,
    });
    await vi.waitFor(() => expect(finishCard).toBeDefined());
    await controller.onMessage(message("/stop"));
    finishCard!();
    await vi.waitFor(() => expect(presenter.onEvent).toHaveBeenCalledWith(expect.objectContaining({
      type: "turn_cancelled", turnId: "pending_stopped_plan",
    })));
    expect(runtime.startTurn).toHaveBeenCalledTimes(1);
  });

  test("uses the active Turn rather than a stale last Turn and refreshes Preview in place", async () => {
    const { controller, outbound, presenter, runtime, remoteSessions, store } = fixture();
    await controller.onMessage(message("keep working"));
    const id = store.getUserContext("chat_id:c1")!.currentSessionId!;
    const runtimeSession = runtime.getSession(id)!;
    store.updateRuntimeSession(id, { lastTurnId: "stale_turn" });
    runtimeSession.activeTurnId = "active_turn";
    Object.assign(remoteSessions[0]!, { status: "idle", lastTurnId: "stale_turn", lastTurnStatus: "completed" });
    vi.mocked(presenter.getTurnPreviewUrl!).mockImplementation((turnId) => `https://viewer.example/${turnId}`);
    await controller.onMessage(message("/status"));
    expect(presenter.getTurnPreviewUrl).toHaveBeenLastCalledWith("active_turn");
    runtimeSession.activeTurnId = "next_turn";
    await controller.onCardAction({ actionId: "refresh-preview", contextKey: "chat_id:c1", messageId: "om_status",
      value: { action: "session_status_refresh", sessionId: "agent-runtime:codex:thr_1", cardView: "status" } });
    expect(presenter.getTurnPreviewUrl).toHaveBeenLastCalledWith("next_turn");
    expect(outbound.updateInteractiveCard).toHaveBeenLastCalledWith("om_status", expect.any(Object));
    const card = JSON.stringify(vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)?.[1]);
    expect(card).toContain("https://viewer.example/next_turn");
    expect(card).not.toContain("https://viewer.example/active_turn");
  });

  test("omits Preview for a fresh task or unavailable preview service", async () => {
    const { controller, outbound, presenter } = fixture();
    await controller.onMessage(message("/new"));
    await controller.onMessage(message("/status"));
    expect(presenter.getTurnPreviewUrl).not.toHaveBeenCalled();
    expect(JSON.stringify(vi.mocked(outbound.sendInteractiveCard).mock.calls.at(-1)?.[1])).not.toContain(">Preview</font>");
    await controller.onMessage(message("start working"));
    await controller.onMessage({ ...message("/status"), messageId: "status-unavailable-preview" });
    expect(presenter.getTurnPreviewUrl).toHaveBeenCalledWith("turn_1");
    expect(JSON.stringify(vi.mocked(outbound.sendInteractiveCard).mock.calls.at(-1)?.[1])).not.toContain(">Preview</font>");
  });

  test("uses the specified remote task's Preview without switching the current task", async () => {
    const { controller, outbound, presenter, remoteSessions, store } = fixture();
    await controller.onMessage(message("current work"));
    const currentId = store.getUserContext("chat_id:c1")!.currentSessionId;
    remoteSessions.push({ id: "external_preview", cwd: process.cwd(), title: "External", source: "vscode", status: "idle", lastTurnId: "external_turn", lastTurnStatus: "completed" });
    vi.mocked(presenter.getTurnPreviewUrl!).mockImplementation((id) => id === "external_turn" ? "https://viewer.example/external_turn" : undefined);
    await controller.onMessage(message("/status external_preview"));
    expect(presenter.getTurnPreviewUrl).toHaveBeenLastCalledWith("external_turn");
    const card = JSON.stringify(vi.mocked(outbound.sendInteractiveCard).mock.calls.at(-1)?.[1]);
    expect(card).toContain("https://viewer.example/external_turn");
    expect(card).toContain(">Switch</font>");
    expect(store.getUserContext("chat_id:c1")!.currentSessionId).toBe(currentId);
  });

  test.each(["unbound", "stored"] as const)("opens %s external history from status with the real Preview URL and no local snapshot", async (kind) => {
    const { controller, outbound, presenter, runtime, remoteSessions, store } = fixture();
    await controller.onMessage(message("current work"));
    const currentId = store.getUserContext("chat_id:c1")!.currentSessionId;
    const remote: RemoteSessionSummary = { id: "external_without_snapshot", cwd: process.cwd(), title: "External task", source: "vscode",
      status: "not_loaded", model: "gpt-test", lastTurnId: "external_preview_turn", lastTurnStatus: "completed", finalResponse: "summary answer" };
    remoteSessions.push(remote);
    if (kind === "stored") {
      store.createSession({ localSessionId: "stored_external", contextKey: "chat_id:other", agentName: "codex", cwd: remote.cwd, status: "ready" });
      store.updateRuntimeSession("stored_external", { runtimeKind: "codex", remoteSessionId: remote.id, lastTurnId: remote.lastTurnId, lastTurnStatus: "completed" });
    }
    const originalSessions = store.listAllSessions();
    const image = path.join(remote.cwd, "external.png");
    const command = "echo " + "x".repeat(8000);
    const output = "Full output " + "y".repeat(10000);
    const read = runtime.readRemoteTurn = vi.fn(async () => ({
      turnId: remote.lastTurnId!, status: "completed" as const, startedAt: 10, completedAt: 20, finalResponse: "Full external answer",
      items: [
        { kind: "message" as const, id: "u1", role: "user" as const, text: "External prompt", localImagePaths: [image] },
        { kind: "tool" as const, tool: { id: "cmd", title: "Command", kind: "command", status: "completed" as const, command, output } },
      ],
    }));
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-external-preview-"));
    tempDirs.push(directory);
    const server = new LocalFileViewerServer({ host: "127.0.0.1", port: 0, stateDirectory: directory,
      getTurnSnapshot: (id) => store.getTurnSnapshot(id), previewJournal: store.previews,
      loadTurnSnapshot: (id) => controller.loadTurnDetails(id),
    });
    await server.start();
    const actual = new FeishuTurnPresenter(outbound, store, undefined, { turnPreviewUrl: (id) => server.createTurnPreviewUrl(id) });
    vi.mocked(presenter.getTurnPreviewUrl!).mockImplementation((id) => actual.getTurnPreviewUrl(id));
    vi.mocked(runtime.resumeSession).mockClear();
    vi.mocked(runtime.startTurn).mockClear();
    vi.mocked(runtime.createSession).mockClear();
    try {
      expect(actual.getTurnPreviewUrl(remote.lastTurnId!)).toBeUndefined();
      await controller.onMessage(message(`/status ${remote.id}`));
      const card = JSON.stringify(vi.mocked(outbound.sendInteractiveCard).mock.calls.at(-1)?.[1]);
      const url = actual.getTurnPreviewUrl(remote.lastTurnId!)!;
      expect(url).toContain("turn-preview/");
      expect(card).toContain(JSON.stringify({ type: "open_url", default_url: url }));
      expect(card).toContain(">Switch</font>");
      expect(read).not.toHaveBeenCalled();
      expect(store.getTurnSnapshot(remote.lastTurnId!)).toBeUndefined();
      expect(store.previews.has(remote.lastTurnId!)).toBe(false);
      expect(store.getTurnRuntimeOrigin(remote.lastTurnId!)).toMatchObject({ agentName: "codex", remoteSessionId: remote.id });
      const response = await fetch(url);
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain("External prompt");
      expect(html).toContain("Full external answer");
      expect(read).toHaveBeenCalledExactlyOnceWith(remote.id, remote.lastTurnId);
      const detail = new URL(url); detail.searchParams.set("detail", "tool:cmd");
      const body = await (await browserFetch(detail)).json() as { content: string };
      expect(body.content).toContain(output);
      expect(body.content).toContain(command);
      expect(store.previews.load(remote.lastTurnId!)?.promptImagePaths).toEqual([image]);
      // Task metadata is current, not authoritative execution settings for a historical Turn.
      expect(store.previews.load(remote.lastTurnId!)?.model).toBeUndefined();
      await fetch(url);
      expect(read).toHaveBeenCalledOnce();
      expect(store.getTurnSnapshot(remote.lastTurnId!)).toBeUndefined();
      expect(store.listUndeliveredCompletedTurns()).toEqual([]);
      expect(store.getServerActivityState().pendingFinalDeliveries).toBe(0);
      expect(store.listAllSessions()).toEqual(originalSessions);
      expect(store.getUserContext("chat_id:c1")!.currentSessionId).toBe(currentId);
      expect(runtime.resumeSession).not.toHaveBeenCalled();
      expect(runtime.startTurn).not.toHaveBeenCalled();
      expect(runtime.createSession).not.toHaveBeenCalled();
    } finally { await server.close(); }
  });

  test("coalesces external Preview reads, retries errors and ignores unknown IDs", async () => {
    const { controller, store, runtime } = fixture();
    const read = runtime.readRemoteTurn = vi.fn();
    expect(await controller.loadTurnDetails("unknown")).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
    store.saveTurnRuntimeOrigin("external", "agent-runtime:codex:thread", "codex", "thread");
    read.mockRejectedValueOnce(new Error("read failed"));
    await expect(controller.loadTurnDetails("external")).rejects.toThrow("read failed");
    expect(store.previews.has("external")).toBe(false);
    expect(store.getTurnSnapshot("external")).toBeUndefined();
    let complete!: (value: Awaited<ReturnType<NonNullable<AgentRuntime["readRemoteTurn"]>>>) => void;
    read.mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }));
    const first = controller.loadTurnDetails("external");
    const second = controller.loadTurnDetails("external");
    complete({ turnId: "external", status: "failed", error: "Agent failure", finalResponse: "", items: [] });
    expect(await first).toMatchObject({ turnId: "external", status: "failed", error: "Agent failure" });
    expect(await second).toEqual(await first);
    expect(read).toHaveBeenCalledTimes(2);
    expect(store.previews.has("external")).toBe(true);
    expect(store.listAllSessions()).toEqual([]);
    expect(store.listUndeliveredCompletedTurns()).toEqual([]);
  });

  test("rejects a mismatched external Turn without caching it", async () => {
    const { controller, store, runtime } = fixture();
    store.saveTurnRuntimeOrigin("external", "agent-runtime:codex:thread", "codex", "thread");
    runtime.readRemoteTurn = vi.fn(async () => ({ turnId: "other", status: "completed" as const, finalResponse: "wrong turn", items: [] }));
    await expect(controller.loadTurnDetails("external")).rejects.toThrow("轮次与请求不一致");
    expect(store.previews.has("external")).toBe(false);
    expect(store.previews.has("other")).toBe(false);
    expect(store.listAllSessions()).toEqual([]);
    expect(store.listUndeliveredCompletedTurns()).toEqual([]);
  });

  test("retains full external Turn details when task metadata cannot be read", async () => {
    const { controller, store, runtime } = fixture();
    store.saveTurnRuntimeOrigin("external", "agent-runtime:codex:thread", "codex", "thread");
    runtime.readRemoteTurn = vi.fn(async () => ({ turnId: "external", status: "completed" as const, finalResponse: "full answer", items: [] }));
    vi.mocked(runtime.readRemoteSession!).mockRejectedValue(new Error("metadata unavailable"));
    expect(await controller.loadTurnDetails("external")).toMatchObject({ turnId: "external", status: "completed", finalResponse: "full answer" });
    expect(store.previews.load("external")?.finalResponse).toBe("full answer");
    expect(store.getTurnSnapshot("external")).toBeUndefined();
    expect(store.listUndeliveredCompletedTurns()).toEqual([]);
  });

  test("does not replace a live snapshot that arrives during an external Preview read", async () => {
    const { controller, store, runtime } = fixture();
    store.saveTurnRuntimeOrigin("external", "s1", "codex", "thread");
    const live = { ...createTurnViewState("s1", "external", 10), prompt: "Live task" };
    runtime.readRemoteTurn = vi.fn(async () => {
      store.saveTurnSnapshot("external", "s1", live);
      return { turnId: "external", status: "completed" as const, finalResponse: "stale answer", items: [] };
    });
    expect(await controller.loadTurnDetails("external")).toEqual(JSON.parse(JSON.stringify(live)));
    expect(store.previews.has("external")).toBe(false);
    expect(store.getTurnSnapshot("external")).toEqual(JSON.parse(JSON.stringify(live)));
  });

  test("shows Stop on the current running task status card", async () => {
    const { controller, outbound } = fixture();
    await controller.onMessage(message("keep running"));
    await controller.onMessage(message("/status"));

    const statusCard = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    const serialized = JSON.stringify(statusCard);
    expect(serialized).toContain("<font color='red'>Stop</font>");
    expect(serialized).toContain('"action":"session_status_refresh","sessionId":"agent-runtime:codex:thr_1","cardView":"status"');
    expect(serialized).toContain('"element_id":"status_execution_details"');
    expect(serialized).toContain('"expanded":false');
    expect(serialized.indexOf("最终结果")).toBeLessThan(serialized.indexOf('"element_id":"status_execution_details"'));
    expect(serialized).toContain(
      '"action":"session_stop","sessionId":"agent-runtime:codex:thr_1","cardView":"status"',
    );
    expect(serialized).not.toContain('"action":"session_switch","sessionId":"agent-runtime:codex:thr_1","cardView":"status"');
  });

  test("switches back to a bot-owned task while its turn is still running", async () => {
    const { controller, remoteSessions, runtime, outbound, store } = fixture();
    await controller.onMessage(message("keep running"));
    const runningTask = store.listSessions("chat_id:c1")[0]!;

    store.createSession({
      localSessionId: "local_idle",
      contextKey: "chat_id:c1",
      agentName: "codex",
      cwd: "D:\\work\\idle",
      status: "ready",
    });
    store.updateRuntimeSession("local_idle", {
      runtimeKind: "codex",
      remoteSessionId: "remote_idle",
      title: "Idle target",
    });
    remoteSessions.push({
      id: "remote_idle",
      title: "Idle target",
      cwd: "D:\\work\\idle",
      source: "vscode",
      status: "idle",
    });

    await controller.onMessage(message("/switch remote_idle"));
    await controller.onMessage(message("/sessions"));

    const card = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    const actions = sessionOverflowActions(card, store);
    expect(actions).toContainEqual(expect.objectContaining({
      action: "session_switch",
      sessionId: "agent-runtime:codex:thr_1",
      page: "0",
    }));
    expect(actions).toContainEqual(expect.objectContaining({
      action: "session_stop",
      sessionId: "agent-runtime:codex:thr_1",
    }));

    await controller.onCardAction({
      actionId: "switch-back-running-bot-task",
      contextKey: "chat_id:c1",
      messageId: "om_sessions",
      value: { action: "session_switch", sessionId: "thr_1", page: "0" },
    });

    expect(store.getOrCreateUserContext("chat_id:c1", "codex").currentSessionId).toBe(runningTask.localSessionId);
    expect(runtime.interruptRemoteTurn).not.toHaveBeenCalled();
  });

  test("does not switch back when the active turn was triggered outside agent-bot", async () => {
    const { controller, remoteSessions, outbound, store } = fixture();
    remoteSessions.push(
      {
        id: "external_origin",
        title: "External origin",
        cwd: "D:\\work\\external-origin",
        source: "vscode",
        status: "idle",
      },
      {
        id: "idle_target",
        title: "Idle target",
        cwd: "D:\\work\\idle-target",
        source: "vscode",
        status: "idle",
      },
    );

    await controller.onMessage({
      messageId: "switch-back-external-turn",
      contextKey: "chat_id:c1",
      text: "/switch external_origin",
    });
    const external = remoteSessions.find((session) => session.id === "external_origin")!;
    external.status = "active";
    external.lastTurnId = "external_turn";
    external.lastTurnStatus = "inProgress";
    await controller.onMessage(message("/switch idle_target"));
    const idleTask = store.findSessionByRemoteSessionId("idle_target")!;
    await controller.onMessage(message("/sessions"));

    const card = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    const actions = sessionOverflowActions(card, store);
    expect(actions).toContainEqual(expect.objectContaining({
      action: "session_stop",
      sessionId: "agent-runtime:codex:external_origin",
      page: "0",
    }));
    expect(actions).not.toContainEqual(expect.objectContaining({
      action: "session_switch",
      sessionId: "agent-runtime:codex:external_origin",
    }));

    await controller.onMessage(message("/switch external_origin"));

    expect(store.getOrCreateUserContext("chat_id:c1", "codex").currentSessionId).toBe(idleTask.localSessionId);
    expect(outbound.sendText).toHaveBeenCalledWith("chat_id:c1", expect.stringContaining("不会接管或追加消息"));
  });

  test("rejects a switch position that is outside the last sessions list", async () => {
    const { controller, outbound } = fixture();

    await controller.onMessage(message("/sessions"));
    await controller.onMessage(message("/switch 1"));

    expect(outbound.sendText).toHaveBeenCalledWith("chat_id:c1", expect.stringContaining("任务序号超出范围"));
  });

  test("switches to the previous task without an argument and supports toggling back", async () => {
    const { controller, remoteSessions, store } = fixture();
    store.getOrCreateUserContext("chat_id:c1", "codex");
    for (const [localSessionId, remoteSessionId] of [["local_1", "remote_1"], ["local_2", "remote_2"]] as const) {
      store.createSession({
        localSessionId,
        contextKey: "chat_id:c1",
        agentName: "codex",
        cwd: `D:\\work\\${localSessionId}`,
        status: "ready",
      });
      store.updateRuntimeSession(localSessionId, { runtimeKind: "codex", remoteSessionId, title: localSessionId });
      remoteSessions.push({ id: remoteSessionId, title: localSessionId, cwd: `D:\\work\\${localSessionId}`, source: "vscode", status: "idle" });
    }
    store.setCurrentSession("chat_id:c1", "local_1");
    store.setCurrentSession("chat_id:c1", "local_2");

    await controller.onMessage(message("/switch"));
    expect(store.getOrCreateUserContext("chat_id:c1", "codex")).toMatchObject({
      currentSessionId: "local_1",
      previousSessionId: "local_2",
    });

    await controller.onMessage({ messageId: "switch-back", contextKey: "chat_id:c1", text: "/switch" });
    expect(store.getOrCreateUserContext("chat_id:c1", "codex")).toMatchObject({
      currentSessionId: "local_2",
      previousSessionId: "local_1",
    });
  });

  test("explains when switch has no previous task", async () => {
    const { controller, outbound } = fixture();

    await controller.onMessage(message("/switch"));

    expect(outbound.sendText).toHaveBeenCalledWith("chat_id:c1", expect.stringContaining("没有可切换的上一个任务"));
  });

  test("switches to an idle Codex task without resuming it", async () => {
    const { controller, runtime, remoteSessions, store } = fixture();
    remoteSessions.push({
      id: "external_1",
      title: "Desktop task",
      cwd: "D:\\work\\desktop",
      source: "vscode",
      status: "not_loaded",
      lastTurnId: "turn_external",
      lastTurnStatus: "completed",
    });

    await controller.onMessage(message("/switch external_1"));

    const current = store.getOrCreateUserContext("chat_id:c1", "codex").currentSessionId;
    expect(current).toBeTruthy();
    expect(store.getSession(current!)).toMatchObject({
      remoteSessionId: "external_1",
      cwd: "D:\\work\\desktop",
      lastTurnId: "turn_external",
      lastTurnStatus: "completed",
    });
    expect(runtime.resumeSession).not.toHaveBeenCalled();
  });

  test("links another chat context to the same canonical Codex task", async () => {
    const { controller, runtime, remoteSessions, store, outbound } = fixture();
    store.getOrCreateUserContext("chat_id:other", "codex");
    store.createSession({
      localSessionId: "other_local",
      contextKey: "chat_id:other",
      agentName: "codex",
      cwd: "D:\\work\\shared",
      status: "ready",
    });
    store.updateRuntimeSession("other_local", {
      runtimeKind: "codex",
      remoteSessionId: "shared_remote",
      title: "Shared Codex task",
      lastTurnId: "turn_shared",
      lastTurnStatus: "completed",
    });
    remoteSessions.push({
      id: "shared_remote",
      title: "Shared Codex task",
      cwd: "D:\\work\\shared",
      source: "agent-bot",
      status: "idle",
      lastTurnId: "turn_shared",
      lastTurnStatus: "completed",
    });

    await controller.onMessage(groupMessage("group_switch", "/switch shared_remote"));

    const current = store.getUserContext("chat_id:group_switch")?.currentSessionId;
    expect(current).toBeDefined();
    expect(current).toBe("other_local");
    expect(store.getSessionForContext(current!, "chat_id:group_switch")).toMatchObject({
      contextKey: "chat_id:group_switch",
      remoteSessionId: "shared_remote",
      status: "ready",
    });
    expect(store.listAllSessions().filter((session) => session.remoteSessionId === "shared_remote"))
      .toHaveLength(1);
    expect(store.findSessionByRemoteSessionId("shared_remote", "chat_id:other")?.localSessionId)
      .toBe("other_local");
    expect(store.findSessionByRemoteSessionId("shared_remote", "chat_id:group_switch")?.localSessionId)
      .toBe(current);
    expect(runtime.resumeSession).not.toHaveBeenCalled();
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:group_switch",
      expect.stringContaining("已切换到任务：Shared Codex task"),
    );

    await controller.onMessage(groupMessage("group_switch", "/fork"));

    const forked = store.getUserContext("chat_id:group_switch")?.currentSessionId;
    expect(forked).toBeDefined();
    expect(forked).not.toBe("other_local");
    expect(runtime.forkSession).toHaveBeenCalledWith(expect.objectContaining({
      remoteSessionId: "shared_remote",
      lastTurnId: "turn_shared",
      localSessionId: forked,
    }));
    expect(store.getSession(forked!)).toMatchObject({
      remoteSessionId: "shared_remote_fork",
      contextKey: "chat_id:group_switch",
    });
    expect(store.listAllSessions().filter((session) => session.remoteSessionId === "shared_remote"))
      .toHaveLength(1);
  });

  test("queues a prompt from another chat instead of steering its active turn", async () => {
    const { controller, runtime, store } = fixture();
    await controller.onMessage(message("first chat turn"));

    const task = store.listSessions("chat_id:c1")[0]!;
    store.saveTurnSnapshot("turn_1", task.localSessionId, {
      sessionId: task.localSessionId,
      turnId: "turn_1",
      status: "running",
      startedAt: 1,
      plan: [],
      activities: [],
      completedTools: [],
      failedTools: [],
      fileSummary: [],
    }, "chat_id:c1");

    await controller.onMessage(groupMessage("second", "/switch thr_1"));
    await controller.onMessage(groupMessage("second", "second chat turn"));

    expect(store.getUserContext("chat_id:second")?.currentSessionId).toBe(task.localSessionId);
    expect(runtime.startTurn).toHaveBeenCalledOnce();
    expect(runtime.steerTurn).not.toHaveBeenCalled();
  });

  test.each(["/queue", "/nosteer", "/ns"])("retains all images from %s through persistence and queued execution", async (command) => {
    const { controller, runtime, sessions, remoteSessions, outbound, presenter, store, listeners, config } = fixture();
    await controller.onMessage(message("active turn"));
    const sessionId = store.getUserContext("chat_id:c1")!.currentSessionId!;
    const imagePaths = ["queued_first", "queued_second"].map((key) => path.join(process.cwd(), `${key}.png`));
    await controller.onMessage({
      messageId: "queued-images",
      contextKey: "chat_id:c1",
      text: `${command} inspect both images`,
      images: [{ imageKey: "queued_first" }, { imageKey: "queued_second" }],
    });

    expect(outbound.downloadImage).toHaveBeenCalledTimes(2);
    expect(runtime.steerTurn).not.toHaveBeenCalled();
    expect(runtime.startTurn).toHaveBeenCalledOnce();
    expect(store.listQueuedPrompts(sessionId)).toMatchObject([{
      text: "inspect both images",
      localImagePaths: imagePaths,
      messageId: "queued-images",
    }]);
    const queuedCard = vi.mocked(outbound.sendInteractiveCard!).mock.calls.at(-1)?.[1];
    expect(JSON.stringify(queuedCard)).toContain("1. inspect both images [图片]");
    const reopened = new StateStore(config.storage.sqlitePath);
    try {
      expect(reopened.listQueuedPrompts(sessionId)[0]?.localImagePaths).toEqual(imagePaths);
    } finally {
      reopened.close();
    }

    sessions.get(sessionId)!.activeTurnId = undefined;
    Object.assign(remoteSessions.find((remote) => remote.id === "thr_1")!, { status: "idle", lastTurnStatus: "completed" });
    for (const listener of listeners) {
      listener({ type: "turn_completed", sessionId, turnId: "turn_1", finalResponse: "done" });
    }
    await vi.waitFor(() => expect(runtime.startTurn).toHaveBeenCalledTimes(2));
    expect(vi.mocked(runtime.startTurn).mock.calls[1]?.[1]).toEqual({ text: "inspect both images", localImagePaths: imagePaths });
    expect(presenter.startPendingTurn).toHaveBeenLastCalledWith(
      sessionId, "chat_id:c1", expect.any(String), undefined, "inspect both images", imagePaths,
    );
    expect(store.countQueuedPrompts(sessionId)).toBe(0);
  });

  test.each(["/queue", "/nosteer"])("passes an image from %s to an idle task without steering", async (command) => {
    const { controller, runtime, store } = fixture();
    await controller.onMessage(message("/new"));
    const sessionId = store.getUserContext("chat_id:c1")!.currentSessionId!;
    await controller.onMessage({
      messageId: "idle-queued-image",
      contextKey: "chat_id:c1",
      text: `${command} inspect image`,
      images: [{ imageKey: "queued_idle" }],
    });
    expect(runtime.startTurn).toHaveBeenCalledExactlyOnceWith(sessionId, {
      text: "inspect image", localImagePaths: [path.join(process.cwd(), "queued_idle.png")],
    });
    expect(runtime.steerTurn).not.toHaveBeenCalled();
    expect(store.countQueuedPrompts(sessionId)).toBe(0);
  });

  test("does not queue text-only work when a queued image download fails", async () => {
    const { controller, runtime, outbound, store } = fixture();
    await controller.onMessage(message("active turn"));
    const sessionId = store.getUserContext("chat_id:c1")!.currentSessionId!;
    vi.mocked(outbound.downloadImage!).mockRejectedValueOnce(new Error("image download failed"));
    await controller.onMessage({
      messageId: "failed-queued-image",
      contextKey: "chat_id:c1",
      text: "/queue inspect image",
      images: [{ imageKey: "queued_missing" }],
    });
    expect(store.countQueuedPrompts(sessionId)).toBe(0);
    expect(runtime.startTurn).toHaveBeenCalledOnce();
    expect(runtime.steerTurn).not.toHaveBeenCalled();
    expect(outbound.sendText).toHaveBeenCalledWith("chat_id:c1", expect.stringContaining("image download failed"));
  });

  test("queues multiple /queue and /nosteer prompts, cancels one, and starts the rest in FIFO order", async () => {
    const { controller, runtime, sessions, remoteSessions, outbound, store, listeners } = fixture();
    await controller.onMessage(message("active turn"));
    const sessionId = store.getUserContext("chat_id:c1")!.currentSessionId!;

    await controller.onMessage({ messageId: "nosteer-1", contextKey: "chat_id:c1", text: "/queue run tests" });
    await controller.onMessage({ messageId: "nosteer-2", contextKey: "chat_id:c1", text: "/queue update docs" });
    await controller.onMessage({ messageId: "nosteer-3", contextKey: "chat_id:c1", text: "/nosteer report result" });

    expect(runtime.steerTurn).not.toHaveBeenCalled();
    expect(runtime.startTurn).toHaveBeenCalledOnce();
    expect(store.listQueuedPrompts(sessionId).map((prompt) => prompt.text)).toEqual([
      "run tests",
      "update docs",
      "report result",
    ]);
    expect(outbound.sendInteractiveCard).toHaveBeenCalledTimes(3);
    expect(outbound.updateInteractiveCard).toHaveBeenCalledTimes(2);
    for (const call of (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls) {
      expect(JSON.stringify(call[1])).toContain("排队 Prompt · 已停止");
      expect(JSON.stringify(call[1])).not.toContain("queued_prompt_cancel");
    }
    let card = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    expect(JSON.stringify(card)).toContain("排队 Prompt · 3");
    expect(JSON.stringify(card)).not.toContain("[图片]");
    expect(JSON.stringify(card).match(/Cancel/g)).toHaveLength(3);

    const cancelled = store.listQueuedPrompts(sessionId)[1]!;
    await controller.onCardAction({
      actionId: "cancel-nosteer-2",
      contextKey: "chat_id:c1",
      messageId: "card",
      value: {
        action: "queued_prompt_cancel",
        promptId: cancelled.promptId,
        sessionId,
        contextKey: "chat_id:c1",
      },
    });
    expect(store.listQueuedPrompts(sessionId).map((prompt) => prompt.text)).toEqual([
      "run tests",
      "report result",
    ]);
    card = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    expect(JSON.stringify(card)).toContain("排队 Prompt · 2");
    expect(JSON.stringify(card)).not.toContain("update docs");

    sessions.get(sessionId)!.activeTurnId = undefined;
    Object.assign(remoteSessions.find((remote) => remote.id === "thr_1")!, {
      status: "idle",
      lastTurnStatus: "completed",
    });
    for (const listener of listeners) {
      listener({ type: "turn_completed", sessionId, turnId: "turn_1", finalResponse: "done" });
    }
    await vi.waitFor(() => expect(runtime.startTurn).toHaveBeenCalledTimes(2));
    expect((runtime.startTurn as ReturnType<typeof vi.fn>).mock.calls[1]?.[1]).toBe("run tests");
    expect(store.listQueuedPrompts(sessionId).map((prompt) => prompt.text)).toEqual(["report result"]);

    sessions.get(sessionId)!.activeTurnId = undefined;
    Object.assign(remoteSessions.find((remote) => remote.id === "thr_1")!, {
      status: "idle",
      lastTurnStatus: "completed",
    });
    for (const listener of listeners) {
      listener({ type: "turn_completed", sessionId, turnId: "turn_1", finalResponse: "done again" });
    }
    await vi.waitFor(() => expect(runtime.startTurn).toHaveBeenCalledTimes(3));
    expect((runtime.startTurn as ReturnType<typeof vi.fn>).mock.calls[2]?.[1]).toBe("report result");
    expect(store.countQueuedPrompts(sessionId)).toBe(0);
  });

  test("refreshes the existing task queue card when Workspace and the CLI enqueue prompts", async () => {
    const { controller, runtime, outbound, store } = fixture();
    await controller.onMessage(groupMessage("c1", "active turn"));
    const sessionId = store.getUserContext("chat_id:c1")!.currentSessionId!;
    await controller.onMessage({ messageId: "existing-queue", contextKey: "chat_id:c1", text: "/queue first prompt" });

    const workspace = await controller.controlQueueTaskPrompt(sessionId, "from Workspace", undefined, "workspace-request");
    const cli = await controller.controlQueueTaskPrompt(sessionId, "from local CLI");
    expect(workspace).toEqual({ promptId: "workspace:workspace-request", queued: 2 });
    expect(cli.queued).toBe(3);
    expect(store.listQueuedPrompts(sessionId).map(prompt => prompt.text)).toEqual(["first prompt", "from Workspace", "from local CLI"]);
    expect(outbound.sendInteractiveCard).toHaveBeenCalledOnce();
    const latestCard = () => JSON.stringify(vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)?.[1]);
    expect(latestCard()).toContain("排队 Prompt · 3");
    expect(latestCard()).toContain("2. from Workspace");
    expect(latestCard()).toContain("3. from local CLI");

    expect(await controller.controlCancelWorkspaceQueue(sessionId, workspace.promptId, "cancel-workspace-request")).toBe(true);
    expect(latestCard()).toContain("排队 Prompt · 2");
    expect(latestCard()).not.toContain("from Workspace");
    expect(latestCard()).toContain("2. from local CLI");
    expect(runtime.startTurn).toHaveBeenCalledOnce();
    expect(runtime.steerTurn).not.toHaveBeenCalled();
  });

  test("retries a queued prompt when its idle preflight check fails", async () => {
    vi.useFakeTimers();
    const { controller, runtime, sessions, remoteSessions, store } = fixture();
    try {
      await controller.onMessage(message("active turn"));
      const sessionId = store.getUserContext("chat_id:c1")!.currentSessionId!;
      sessions.get(sessionId)!.activeTurnId = undefined;
      Object.assign(remoteSessions.find((remote) => remote.id === "thr_1")!, {
        status: "idle",
        lastTurnStatus: "completed",
      });
      (runtime.inspectRemoteSessionActivity as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
        new Error("App Server request timed out: thread/read"),
      );

      await controller.controlQueueTaskPrompt(sessionId, "retry after preflight timeout");

      expect(runtime.startTurn).toHaveBeenCalledOnce();
      expect(store.listQueuedPrompts(sessionId).map((prompt) => prompt.text)).toEqual([
        "retry after preflight timeout",
      ]);

      await vi.advanceTimersByTimeAsync(5_000);

      expect(runtime.startTurn).toHaveBeenCalledTimes(2);
      expect((runtime.startTurn as ReturnType<typeof vi.fn>).mock.calls[1]?.[1])
        .toBe("retry after preflight timeout");
      expect(store.countQueuedPrompts(sessionId)).toBe(0);
    } finally {
      controller.close();
      vi.useRealTimers();
    }
  });

  test("refuses to switch or resume a task that is running in another Codex client", async () => {
    const { controller, runtime, remoteSessions, store, outbound } = fixture();
    const external: RemoteSessionSummary = {
      id: "external_active",
      title: "Running elsewhere",
      cwd: "D:\\work\\desktop",
      source: "vscode",
      status: "active",
      lastTurnId: "turn_external",
      lastTurnStatus: "inProgress",
    };
    remoteSessions.push(external);

    await controller.onMessage(message("/switch external_active"));

    expect(store.findSessionByRemoteSessionId("external_active")).toBeUndefined();
    expect(runtime.resumeSession).not.toHaveBeenCalled();
    expect(outbound.sendText).toHaveBeenCalledWith("chat_id:c1", expect.stringContaining("正在外部 Agent 中执行"));

    external.status = "idle";
    external.lastTurnStatus = "completed";
    await controller.onMessage({ messageId: "switch-after-idle", contextKey: "chat_id:c1", text: "/switch external_active" });
    external.status = "active";
    external.lastTurnId = "turn_new_external";
    external.lastTurnStatus = "inProgress";
    await controller.onMessage(message("continue from feishu"));

    expect(runtime.resumeSession).not.toHaveBeenCalled();
    expect(outbound.sendText).toHaveBeenCalledWith("chat_id:c1", expect.stringContaining("不会接管或追加消息"));
  });

  test("handles model, permissions, details, and approval actions", async () => {
    const { controller, runtime, presenter, store } = fixture();
    await controller.onMessage(message("start"));
    const sessionId = (runtime.startTurn as ReturnType<typeof vi.fn>).mock.calls[0][0] as string;
    store.saveTurnSnapshot("turn_1", sessionId, createTurnViewState(sessionId, "turn_1", Date.now()), "chat_id:c1");
    await controller.onCardAction({
      actionId: "model-setting",
      contextKey: "chat_id:c1",
      messageId: "om_settings",
      value: { action: "settings_model_select", sessionId, contextKey: "chat_id:c1", model: "gpt-test" },
    });
    await controller.onCardAction({
      actionId: "permission-setting",
      contextKey: "chat_id:c1",
      messageId: "om_settings",
      value: { action: "settings_permission_select", sessionId, contextKey: "chat_id:c1", permissionMode: "confirm" },
    });
    await controller.onCardAction({ actionId: "a1", contextKey: "chat_id:c1", value: { action: "turn_details", turnId: "turn_1" } });
    const pending = createTurnViewState(sessionId, "turn_1", Date.now());
    pending.status = "waiting_for_approval";
    pending.approval = { id: "req_1", title: "确认执行", options: [{ id: "accept", label: "允许" }] };
    store.saveTurnSnapshot("turn_1", sessionId, pending);
    await controller.onCardAction({
      actionId: "a2",
      contextKey: "chat_id:c1",
      value: { action: "approval", sessionId, requestId: "req_1", decision: "accept" },
    });

    expect(runtime.setModel).toHaveBeenCalledWith(sessionId, "gpt-test", undefined);
    expect(runtime.setPermissionMode).toHaveBeenCalledWith(sessionId, "confirm");
    expect(presenter.showDetails).toHaveBeenCalledWith("chat_id:c1", "turn_1");
    expect(runtime.respondToApproval).toHaveBeenCalledWith(sessionId, "req_1", "accept");
  });

  test("switches the thinking card to an in-place activity history page", async () => {
    const { controller, presenter, store } = fixture();
    store.saveTurnSnapshot("turn_history", "s1", {
      sessionId: "s1",
      turnId: "turn_history",
      status: "completed",
      startedAt: 1,
      assistantText: "",
      plan: [],
      activities: [{ kind: "assistant", id: "commentary:1", text: "saved assistant text" }],
      completedTools: [],
      failedTools: [],
      fileSummary: [],
    });

    await controller.onCardAction({
      actionId: "activity-history-page",
      contextKey: "chat_id:c1",
      messageId: "om_thinking_card",
      value: { action: "activity_history", turnId: "turn_history", page: "0" },
    });

    expect(presenter.showActivityPage).toHaveBeenCalledWith(
      "chat_id:c1",
      "turn_history",
      0,
      "om_thinking_card",
    );

    await controller.onCardAction({
      actionId: "activity-history-latest",
      contextKey: "chat_id:c1",
      messageId: "om_thinking_card",
      value: { action: "activity_history", turnId: "turn_history", page: "latest" },
    });
    expect(presenter.showActivityPage).toHaveBeenLastCalledWith(
      "chat_id:c1",
      "turn_history",
      "latest",
      "om_thinking_card",
    );
  });

  test("stops the task identified by a thinking-card callback", async () => {
    const { controller, runtime, outbound } = fixture();
    await controller.onMessage(message("start stoppable task"));
    const sessionId = (runtime.startTurn as ReturnType<typeof vi.fn>).mock.calls[0][0] as string;

    await controller.onCardAction({
      actionId: "stop-thinking-card-task",
      contextKey: "chat_id:c1",
      messageId: "om_thinking_card",
      value: { action: "turn_cancel", sessionId, turnId: "turn_1" },
    });

    expect(runtime.interruptRemoteTurn).toHaveBeenCalledWith("thr_1", "turn_1", { sessionId, userStop: true });
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:c1",
      "已发送停止信号，任务会自动停止。",
    );
  });

  test("supports local CLI task stop and title controls", async () => {
    const { controller, runtime, store } = fixture();
    await controller.onMessage(message("start task for CLI"));
    const localSessionId = (runtime.startTurn as ReturnType<typeof vi.fn>).mock.calls[0][0] as string;

    await expect(controller.controlSetTaskTitle(localSessionId, "CLI title")).resolves.toEqual({ title: "CLI title" });
    expect(runtime.setTitle).toHaveBeenCalledWith(localSessionId, "CLI title");
    expect(store.getSession(localSessionId)?.title).toBe("CLI title");

    await expect(controller.controlStopTask(localSessionId)).resolves.toContain("CLI title");
    expect(runtime.interruptRemoteTurn).toHaveBeenCalledWith("thr_1", "turn_1", { sessionId: localSessionId, userStop: true });

    store.archiveSession(localSessionId);
    await expect(controller.controlSetTaskTitle(localSessionId, "Archived title")).rejects.toThrow("Task not found");
    await expect(controller.controlSetTaskTitle(localSessionId, "Archived title", "workspace")).resolves.toEqual({ title: "Archived title" });
    expect(store.getSession(localSessionId)).toMatchObject({ title: "Archived title", status: "closed" });
    expect(runtime.setTitle).toHaveBeenCalledTimes(1);
  });

  test("sends a CLI prompt to the task's existing response context without switching that context", async () => {
    const { controller, runtime, sessions, remoteSessions, outbound, presenter, store } = fixture();
    await controller.onMessage(groupMessage("origin", "start task for targeted CLI prompt"));
    const localSessionId = (runtime.startTurn as ReturnType<typeof vi.fn>).mock.calls[0][0] as string;
    const runtimeSession = sessions.get(localSessionId)!;
    runtimeSession.activeTurnId = undefined;
    const remote = remoteSessions.find((candidate) => candidate.id === runtimeSession.remoteSessionId)!;
    remote.status = "idle";
    remote.lastTurnStatus = "completed";
    store.updateSession(localSessionId, { status: "ready" });
    store.saveTurnSnapshot("turn_latest", localSessionId, {}, "chat_id:latest");
    store.updateRuntimeSession(localSessionId, {
      lastTurnId: "turn_latest",
      lastTurnStatus: "completed",
    });
    store.attachSessionToContext("chat_id:latest", localSessionId);
    store.getOrCreateUserContext("chat_id:latest", "codex");
    store.createSession({
      localSessionId: "other_current_task",
      contextKey: "chat_id:latest",
      agentName: "codex",
      cwd: process.cwd(),
      status: "ready",
    });
    store.setCurrentSession("chat_id:latest", "other_current_task");

    await expect(controller.controlSendTaskPrompt(localSessionId, "continue from CLI"))
      .resolves.toContain("Prompt was posted to the original chat");

    expect(outbound.sendText).toHaveBeenLastCalledWith("chat_id:latest", "continue from CLI");
    expect(runtime.startTurn).toHaveBeenLastCalledWith(localSessionId, "continue from CLI");
    expect((outbound.sendText as ReturnType<typeof vi.fn>).mock.invocationCallOrder.at(-1))
      .toBeLessThan((runtime.startTurn as ReturnType<typeof vi.fn>).mock.invocationCallOrder.at(-1)!);
    expect(presenter.registerSession).toHaveBeenLastCalledWith(
      localSessionId,
      "chat_id:latest",
      "start task for targeted CLI prompt",
      expect.any(String),
      "Codex",
    );
    expect(presenter.startPendingTurn).toHaveBeenLastCalledWith(
      localSessionId,
      "chat_id:latest",
      "start task for targeted CLI prompt",
      undefined,
      "continue from CLI",
    );
    expect(store.getUserContext("chat_id:latest")?.currentSessionId).toBe("other_current_task");
  });

  test("uses the live task route when an active turn context has not been persisted yet", async () => {
    const { controller, runtime, sessions, remoteSessions, outbound, outboundRouter, presenter, store } = fixture();
    await controller.onMessage(groupMessage("origin", "start task before route race"));
    const localSessionId = (runtime.startTurn as ReturnType<typeof vi.fn>).mock.calls[0][0] as string;
    const runtimeSession = sessions.get(localSessionId)!;
    runtimeSession.activeTurnId = "turn_racing";
    const remote = remoteSessions.find((candidate) => candidate.id === runtimeSession.remoteSessionId)!;
    remote.status = "active";
    remote.lastTurnId = "turn_racing";
    remote.lastTurnStatus = "inProgress";
    store.updateRuntimeSession(localSessionId, {
      lastTurnId: "turn_racing",
      lastTurnStatus: "running",
    });
    store.attachSessionToContext("chat_id:latest", localSessionId);
    outboundRouter.registerSession(localSessionId, "chat_id:latest", "start task before route race", process.cwd());

    await controller.controlSendTaskPrompt(localSessionId, "steer from CLI");

    expect(outbound.sendText).toHaveBeenLastCalledWith("chat_id:latest", "steer from CLI");
    expect(runtime.steerTurn).toHaveBeenCalledWith(localSessionId, "turn_racing", "steer from CLI");
    expect((outbound.sendText as ReturnType<typeof vi.fn>).mock.invocationCallOrder.at(-1))
      .toBeLessThan((runtime.steerTurn as ReturnType<typeof vi.fn>).mock.invocationCallOrder.at(-1)!);
    expect(presenter.registerSession).toHaveBeenLastCalledWith(
      localSessionId,
      "chat_id:latest",
      "start task before route race",
      expect.any(String),
      "Codex",
    );
  });

  test("posts a CLI prompt inside the task's existing thread and anchors the new turn to that post", async () => {
    const { controller, runtime, sessions, remoteSessions, outbound, presenter, store } = fixture();
    await controller.onMessage(groupMessage("origin", "start task before threaded CLI prompt"));
    const localSessionId = store.getUserContext("chat_id:origin")!.currentSessionId!;
    sessions.get(localSessionId)!.activeTurnId = undefined;
    Object.assign(remoteSessions[0]!, { status: "idle", lastTurnStatus: "completed" });
    store.updateSession(localSessionId, { status: "ready" });
    const threadContextKey = "chat_id:group:thread_id:omt_thread";
    store.saveTurnSnapshot("turn_thread", localSessionId, {
      sessionId: localSessionId,
      turnId: "turn_thread",
      status: "completed",
      replyTarget: { messageId: "om_previous", replyInThread: true },
    }, threadContextKey);
    store.updateRuntimeSession(localSessionId, {
      lastTurnId: "turn_thread",
      lastTurnStatus: "completed",
    });
    store.attachSessionToContext(threadContextKey, localSessionId);
    (outbound.replyText as ReturnType<typeof vi.fn>).mockResolvedValueOnce("om_cli_prompt");

    await controller.controlSendTaskPrompt(localSessionId, "continue in this thread");

    expect(outbound.replyText).toHaveBeenCalledWith(
      threadContextKey,
      { messageId: "om_previous", replyInThread: true },
      "continue in this thread",
    );
    expect(runtime.startTurn).toHaveBeenLastCalledWith(localSessionId, "continue in this thread");
    expect(presenter.startPendingTurn).toHaveBeenLastCalledWith(
      localSessionId,
      threadContextKey,
      "start task before threaded CLI prompt",
      { messageId: "om_cli_prompt", replyInThread: true },
      "continue in this thread",
    );
  });

  test("steers with a Workspace image before waiting for its Feishu copy", async () => {
    const { controller, runtime, sessions, outbound, store, presenter } = fixture();
    await controller.onMessage(groupMessage("origin", "start task before Workspace images"));
    const task = store.getUserContext("chat_id:origin")!.currentSessionId!;
    const turn = sessions.get(task)!.activeTurnId!;
    const files = [path.resolve("workspace-image.png")];
    const hooks = { requestId:"test", expectedTurnId:turn, localImagePaths:files, onSubmitting:vi.fn(), onPosted:vi.fn() };
    let deliver!: (id: string) => void;
    outbound.sendPromptImages = vi.fn(() => new Promise<string>(resolve => {deliver = resolve;}));
    await controller.controlSendTaskPrompt(task, "", hooks);
    expect(outbound.sendPromptImages).toHaveBeenCalledWith("chat_id:origin", "", files, undefined, undefined, expect.stringMatching(/^[a-f0-9]{32}$/u));
    expect(runtime.steerTurn).toHaveBeenLastCalledWith(task, turn, { text:"", localImagePaths:files });
    expect(hooks.onSubmitting).toHaveBeenCalledOnce();
    expect(hooks.onPosted).not.toHaveBeenCalled();
    deliver("om_workspace_image");
    await vi.waitFor(() => expect(hooks.onPosted).toHaveBeenCalledOnce());
    expect(presenter.appendSteerMessage).toHaveBeenCalledWith(task, turn, "", "workspace:test", files);
    const queued = await controller.controlQueueTaskPrompt(task, "", files, "queued-image");
    expect(queued.promptId).toBe("workspace:queued-image");
    expect(store.listQueuedPrompts(task)).toMatchObject([{ promptId: queued.promptId, text:"", localImagePaths:files }]);
  });

  test("counts Feishu sends, Workspace steers, and queued user messages once at their original send time", async () => {
    const { controller, sessions, store } = fixture();
    const context = "chat_id:origin";
    const now = Date.now();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(now);
      const first = groupMessage("origin", "Start task");
      await controller.onMessage(first);
      const task = store.getUserContext(context)!.currentSessionId!;
      const turn = sessions.get(task)!.activeTurnId!;
      const start = new Date(now - 1).toISOString();
      const activity = () => store.listTaskMessageActivity(start, new Date().toISOString())
        .filter(row => row.localSessionId === task).map(row => row.sentAt).sort();
      const times = (...offsets: number[]) => offsets.map(offset => new Date(now + offset).toISOString());
      expect(activity()).toEqual(times(0));
      await controller.onMessage(first);

      vi.setSystemTime(now + 1000);
      store.beginWorkspaceRequest("recent-steer", task, "steer");
      await controller.controlSendTaskPrompt(task, "Steer from Workspace", {
        requestId: "recent-steer", expectedTurnId: turn, onSubmitting() {}, onPosted() {},
      });
      expect(activity()).toEqual(times(0, 1000));

      vi.setSystemTime(now + 2000);
      store.beginWorkspaceRequest("recent-queue", task, "queue");
      const { promptId } = await controller.controlQueueTaskPrompt(task, "Queue from Workspace", undefined, "recent-queue");
      expect(activity()).toEqual(times(0, 1000, 2000));
      vi.setSystemTime(now + 3000);
      await controller.controlSendWorkspaceQueuedPrompt(store.getQueuedPrompt(task, promptId)!, {
        requestId: "send-now", onSubmitting() {}, onPosted() {},
      });
      expect(activity()).toEqual(times(0, 1000, 2000));

      vi.setSystemTime(now + 4000);
      await controller.onMessage({ ...first, messageId: "om_queue_activity", text: "/queue Prompt from Feishu" });
      expect(activity()).toEqual(times(0, 1000, 2000, 4000));
      vi.setSystemTime(now + 5000);
      const queued = store.listQueuedPrompts(task).find(prompt => prompt.messageId === "om_queue_activity")!;
      expect(queued).toBeDefined();
      await controller.controlSendWorkspaceQueuedPrompt(queued, { requestId: "send-queue-now", onSubmitting() {}, onPosted() {} });
      expect(activity()).toEqual(times(0, 1000, 2000, 4000));
    } finally { vi.useRealTimers(); }
  });

  test.each([false, true])("immediately retries a restored queued prompt when edited is %s", async (edited) => {
    const { controller, runtime, sessions, store, presenter, outbound } = fixture();
    await controller.onMessage(groupMessage("origin", "start the original turn"));
    const task = store.getUserContext("chat_id:origin")!.currentSessionId!;
    const turn = sessions.get(task)!.activeTurnId!;
    const common = {localSessionId:task,contextKey:"chat_id:origin"};
    store.enqueuePrompt({...common,promptId:"waiting",text:"Leave in queue"});
    const files = [path.resolve("queued-image.png")];
    const original = store.enqueuePrompt({...common,promptId:"workspace:chosen",text:"Keep saved model payload",displayPrompt:"Send this",localImagePaths:files});
    outbound.sendPromptImages = vi.fn(async () => "om_queued_image");
    const hooks = {requestId:"send-now",onSubmitting:vi.fn(),onPosted:vi.fn()};
    vi.mocked(runtime.steerTurn).mockRejectedValueOnce(new TurnNotSubmittedError("Busy"));
    await expect(controller.controlSendWorkspaceQueuedPrompt(original,hooks)).rejects.toThrow("Busy");
    await vi.waitFor(() => expect(hooks.onPosted).toHaveBeenCalledOnce());
    expect(store.listQueuedPrompts(task).map(item => item.promptId)).toEqual(["waiting","workspace:chosen"]);
    expect(store.listQueuedPromptDispatches(task)).toEqual([]);
    if (edited) await controller.controlEditWorkspaceQueue(original, { text: "Edited payload", displayPrompt: "Send this edit" });
    const prompt = store.getQueuedPrompt(task, original.promptId)!;
    hooks.onSubmitting.mockImplementation(() => {
      expect(store.listQueuedPromptDispatches(task)).toEqual([prompt]);
    });
    const retryHooks = { ...hooks, requestId: "retry-send-now", onPosted: vi.fn() };
    await controller.controlSendWorkspaceQueuedPrompt(prompt,retryHooks);
    await vi.waitFor(() => expect(retryHooks.onPosted).toHaveBeenCalledOnce());
    expect(outbound.sendPromptImages).toHaveBeenCalledTimes(edited ? 2 : 1);
    expect(outbound.sendPromptImages).toHaveBeenLastCalledWith("chat_id:origin", prompt.displayPrompt, files, undefined, undefined, expect.stringMatching(/^[a-f0-9]{32}$/u));
    expect(runtime.steerTurn).toHaveBeenLastCalledWith(task,turn,{text:prompt.text,localImagePaths:files});
    expect(presenter.appendSteerMessage).toHaveBeenCalledWith(task,turn,prompt.displayPrompt,"workspace:chosen",files);
    expect(store.listQueuedPrompts(task).map(item => item.promptId)).toEqual(["waiting"]);
    expect(store.listQueuedPromptDispatches(task)).toEqual([]);
    await expect(controller.controlSendWorkspaceQueuedPrompt(prompt,hooks)).rejects.toThrow("离开队列");
    expect(runtime.steerTurn).toHaveBeenCalledTimes(2);
  });

  test("starts the chosen queued prompt first when the Workspace task is idle", async () => {
    const { controller, runtime, store } = fixture();
    const task = controller.controlCreateWorkspaceTask("sess_priority_send","owner","Priority send","codex",process.cwd());
    const common = {localSessionId:task.localSessionId,contextKey:task.contextKey};
    store.enqueuePrompt({...common,promptId:"first",text:"Stay in queue"});
    const prompt = store.enqueuePrompt({...common,promptId:"second",text:"Begin this now"});
    await controller.controlSendWorkspaceQueuedPrompt(prompt,{requestId:"send-now",onSubmitting() {},onPosted() {}});
    expect(runtime.startTurn).toHaveBeenCalledExactlyOnceWith(task.localSessionId,"Begin this now");
    expect(runtime.steerTurn).not.toHaveBeenCalled();
    expect(store.listQueuedPrompts(task.localSessionId).map(item => item.promptId)).toEqual(["first"]);
  });

  test("does not post or retarget a Workspace steer for a turn that has ended", async () => {
    const { controller, runtime, sessions, outbound, store } = fixture();
    await controller.onMessage(groupMessage("origin", "start the original turn"));
    const task = store.getUserContext("chat_id:origin")!.currentSessionId!;
    const session = sessions.get(task)!;
    const expectedTurnId = session.activeTurnId!;
    const hooks = { requestId:"late-steer", expectedTurnId, onSubmitting:vi.fn(), onPosted:vi.fn() };
    session.activeTurnId = undefined;
    await expect(controller.controlSendTaskPrompt(task, "late instruction", hooks)).rejects.toThrow("原轮次已结束");
    expect(hooks.onPosted).not.toHaveBeenCalled();
    expect(outbound.sendText).not.toHaveBeenCalledWith("chat_id:origin","late instruction");
    expect(runtime.steerTurn).not.toHaveBeenCalled();
    expect(runtime.startTurn).toHaveBeenCalledOnce();
    expect(store.listQueuedPrompts(task)).toEqual([]);
  });

  test("does not start or steer a CLI prompt when posting it to the task route fails", async () => {
    const { controller, runtime, outbound, store } = fixture();
    await controller.onMessage(groupMessage("origin", "start task before failed CLI post"));
    const localSessionId = store.getUserContext("chat_id:origin")!.currentSessionId!;
    (outbound.sendText as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("Feishu unavailable"));

    await expect(controller.controlSendTaskPrompt(localSessionId, "must be visible first"))
      .rejects.toThrow("Feishu unavailable");

    expect(runtime.startTurn).toHaveBeenCalledOnce();
    expect(runtime.steerTurn).not.toHaveBeenCalled();
  });

  test("creates a new group and inherited task from an explicit CLI source task", async () => {
    const { controller, runtime, outbound, store } = fixture();
    const sourceProject = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-cli-source-project-"));
    tempDirs.push(sourceProject);
    await controller.onMessage(groupMessage(
      "origin",
      `/new Source --dir "${sourceProject}"`,
    ));
    const sourceSessionId = store.getUserContext("chat_id:origin")!.currentSessionId!;
    const source = store.getSession(sourceSessionId)!;

    const created = await controller.controlCreateTaskGroup(
      sourceSessionId,
      "CLI review room",
      "ou_cli_user",
    );

    expect(outbound.createGroup).toHaveBeenCalledWith({
      name: expect.stringContaining("CLI review room"),
      userOpenId: "ou_cli_user",
      avatarPng: expect.any(Uint8Array),
    });
    expect(created).toMatchObject({
      sourceLocalSessionId: sourceSessionId,
      group: {
        chatId: "oc_new_group",
        contextKey: "chat_id:oc_new_group",
        name: expect.stringContaining("CLI review room"),
      },
      task: {
        contextKey: "chat_id:oc_new_group",
        agentName: source.agentName,
        cwd: sourceProject,
        modelProvider: source.modelProvider,
        model: source.model,
        reasoningEffort: source.reasoningEffort,
        permissionMode: source.permissionMode,
        title: "CLI review room",
      },
    });
    expect(store.getUserContext("chat_id:origin")?.currentSessionId).toBe(sourceSessionId);
    expect(store.getUserContext("chat_id:oc_new_group")?.currentSessionId)
      .toBe(created.task.localSessionId);
    expect(runtime.createSession).toHaveBeenCalledTimes(2);
  });

  test("lets CLI newgroup override the project directory and expand home shorthand", async () => {
    const { controller, runtime, outbound, store } = fixture();
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-cli-newgroup-home-"));
    const sourceProject = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-cli-source-project-"));
    const selectedProject = path.join(home, "work", "demo");
    fs.mkdirSync(selectedProject, { recursive: true });
    tempDirs.push(home, sourceProject);
    vi.spyOn(os, "homedir").mockReturnValue(home);
    await controller.onMessage(groupMessage(
      "origin",
      `/new Source --dir "${sourceProject}"`,
    ));
    const sourceSessionId = store.getUserContext("chat_id:origin")!.currentSessionId!;

    const created = await controller.controlCreateTaskGroup(
      sourceSessionId,
      "CLI home project",
      "ou_cli_user",
      "~/work/demo",
    );

    expect(created.task.cwd).toBe(selectedProject);
    expect(store.getUserContext("chat_id:oc_new_group")?.boundProjectCwd).toBe(selectedProject);
    expect(runtime.createSession).toHaveBeenLastCalledWith(expect.objectContaining({
      cwd: selectedProject,
      title: "CLI home project",
    }));
    expect(outbound.createGroup).toHaveBeenLastCalledWith({
      name: `[codex] [work${path.sep}demo] CLI home project`,
      userOpenId: "ou_cli_user",
      avatarPng: expect.any(Uint8Array),
    });
  });

  test("lets CLI newgroup force a Projectless task instead of inheriting the project", async () => {
    const { controller, runtime, outbound, store } = fixture();
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-cli-newgroup-home-"));
    const sourceProject = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-cli-source-project-"));
    tempDirs.push(home, sourceProject);
    vi.spyOn(os, "homedir").mockReturnValue(home);
    await controller.onMessage(groupMessage(
      "origin",
      `/new Source --dir "${sourceProject}"`,
    ));
    const sourceSessionId = store.getUserContext("chat_id:origin")!.currentSessionId!;

    const created = await controller.controlCreateTaskGroup(
      sourceSessionId,
      "CLI Projectless room",
      "ou_cli_user",
      undefined,
      true,
    );

    expect(created.task.cwd.startsWith(path.join(home, "Documents", "Codex"))).toBe(true);
    expect(store.getUserContext("chat_id:oc_new_group")?.boundProjectCwd).toBeUndefined();
    expect(runtime.createSession).toHaveBeenLastCalledWith(expect.objectContaining({
      cwd: created.task.cwd,
      title: "CLI Projectless room",
    }));
    expect(outbound.createGroup).toHaveBeenLastCalledWith({
      name: "[codex] CLI Projectless room",
      userOpenId: "ou_cli_user",
      avatarPng: expect.any(Uint8Array),
    });
  });

  test("creates a CLI newgroup with an explicitly selected Agent and its runtime defaults", async () => {
    const { controller, runtime, outbound, store } = fixture();
    await controller.onMessage(groupMessage("origin", "start source task for another Agent"));
    const sourceSessionId = store.getUserContext("chat_id:origin")!.currentSessionId!;
    store.updateRuntimeSession(sourceSessionId, {
      modelProvider: "azure",
      model: "gpt-next",
      reasoningEffort: "xhigh",
      permissionMode: "confirm",
    });

    const created = await controller.controlCreateTaskGroup(
      sourceSessionId,
      "ACP review room",
      "ou_cli_user",
      undefined,
      false,
      "acp",
    );

    expect(outbound.createGroup).toHaveBeenCalledWith({
      name: "[acp] ACP review room",
      userOpenId: "ou_cli_user",
      avatarPng: expect.any(Uint8Array),
    });
    expect(created.task).toMatchObject({
      contextKey: "chat_id:oc_new_group",
      agentName: "acp",
      modelProvider: "openai",
      model: "gpt-test",
      reasoningEffort: "high",
      permissionMode: "auto",
      title: "ACP review room",
    });
    const createInput = (runtime.createSession as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0];
    expect(createInput).toMatchObject({
      agentName: "acp",
      title: "ACP review room",
    });
    expect(createInput.modelProvider).toBeUndefined();
    expect(createInput.model).toBeUndefined();
    expect(createInput.reasoningEffort).toBeUndefined();
    expect(createInput.permissionMode).toBe("auto");
    expect(store.getUserContext("chat_id:origin")?.currentSessionId).toBe(sourceSessionId);
  });

  test("forks an explicit CLI source task into a group without switching the source context", async () => {
    const { controller, runtime, sessions, remoteSessions, outbound, store, listeners } = fixture();
    await controller.onMessage(groupMessage("origin", "start source task for CLI forkgroup"));
    const sourceSessionId = store.getUserContext("chat_id:origin")!.currentSessionId!;
    for (const listener of listeners) {
      listener({
        type: "turn_completed",
        sessionId: sourceSessionId,
        turnId: "turn_1",
        finalResponse: "source complete",
      });
    }
    sessions.get(sourceSessionId)!.activeTurnId = undefined;
    const remote = remoteSessions.find((session) => session.id === "thr_1")!;
    remote.status = "idle";
    remote.lastTurnId = "turn_1";
    remote.lastTurnStatus = "completed";

    const created = await controller.controlForkTaskGroup(
      sourceSessionId,
      "CLI parallel fix",
      "ou_cli_user",
    );

    expect(runtime.forkSession).toHaveBeenCalledWith(expect.objectContaining({
      remoteSessionId: "thr_1",
      lastTurnId: "turn_1",
      title: "CLI parallel fix",
    }));
    expect(outbound.createGroup).toHaveBeenCalledWith({
      name: expect.stringContaining("CLI parallel fix"),
      userOpenId: "ou_cli_user",
      avatarPng: expect.any(Uint8Array),
    });
    expect(created).toMatchObject({
      sourceLocalSessionId: sourceSessionId,
      sourceTurnId: "turn_1",
      group: { chatId: "oc_new_group", contextKey: "chat_id:oc_new_group" },
      task: { contextKey: "chat_id:oc_new_group", title: "CLI parallel fix" },
    });
    expect(store.getUserContext("chat_id:origin")?.currentSessionId).toBe(sourceSessionId);
    expect(store.getUserContext("chat_id:oc_new_group")?.currentSessionId)
      .toBe(created.task.localSessionId);
  });

  test("binds a single Feishu group to an existing Workspace task without starting an Agent session", async () => {
    const { config, controller, runtime, store, outbound } = fixture();
    config.feishu.userOpenId = "ou_owner"; store.identity.bindFeishuOwner("ou_owner");
    const task = controller.controlCreateWorkspaceTask("sess_link_group", "ou_owner", "Link this task", "codex", process.cwd());
    const creation = controller.controlCreateWorkspaceTaskGroup(task.localSessionId, "ou_owner");
    await expect(controller.controlCreateWorkspaceTaskGroup(task.localSessionId, "ou_owner")).rejects.toThrow("正在为此任务创建群聊");
    await creation;
    await controller.controlCreateWorkspaceTaskGroup(task.localSessionId, "ou_owner");
    expect(outbound.createGroup).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      userOpenId: "ou_owner", name: expect.stringContaining("Link this task"), idempotencyKey: expect.stringMatching(/^[a-f0-9]{32}$/u),
    }));
    expect(store.getUserContext("chat_id:oc_new_group")?.currentSessionId).toBe(task.localSessionId);
    expect(controller.controlWorkspaceFeishuContext(task)).toBe("chat_id:oc_new_group");
    expect(store.getSession(task.localSessionId)?.contextKey).toBe(task.contextKey);
    expect(runtime.createSession).not.toHaveBeenCalled();
  });

  test("renames the linked Agent Bot group from Workspace without echoing a truncated name back into the task", async () => {
    const { config, controller, runtime, store, outbound } = fixture();
    config.feishu.userOpenId = "ou_owner"; store.identity.bindFeishuOwner("ou_owner");
    config.feishu.appId = "cli_bot";
    config.feishu.groupNameFormat.project = "{agent} | {project} | {taskname}";
    const task = controller.controlCreateWorkspaceTask("sess_rename", "ou_owner", "Original", "codex", process.cwd());
    await controller.controlCreateWorkspaceTaskGroup(task.localSessionId, "ou_owner");
    const context = "chat_id:oc_new_group";
    const initial = store.getChatContext(context)!;
    expect(initial.createdByAppId).toBe("cli_bot");
    const title = "Long title ".repeat(9).trim();
    vi.mocked(outbound.renameGroup!).mockImplementationOnce(async (chatId, name) => {
      await controller.onChatUpdated({ chatId, beforeName: initial.name, afterName: name });
    });
    await controller.controlSetTaskTitle(task.localSessionId, title, "workspace");
    await new Promise<void>(resolve => setImmediate(resolve));
    const name = store.getChatContext(context)!.name!;
    expect(name).toHaveLength(60);
    expect(name.startsWith(initial.name!.replace("Original", "Long title"))).toBe(true);
    expect(name.endsWith("...")).toBe(true);
    expect(outbound.renameGroup).toHaveBeenCalledExactlyOnceWith("oc_new_group", name);
    expect(outbound.hasGroupWelcome).not.toHaveBeenCalled();
    expect(runtime.setTitle).toHaveBeenCalledExactlyOnceWith(task.localSessionId, title);
    expect(store.getSession(task.localSessionId)?.title).toBe(title);
    await controller.controlSetTaskTitle(task.localSessionId, "CLI title");
    await controller.onChatUpdated({ chatId: "oc_new_group", afterName: "Manual title" });
    expect(store.getSession(task.localSessionId)?.title).toBe("Manual title");
    expect(outbound.renameGroup).toHaveBeenCalledTimes(1);
  });

  test("Workspace skips manual groups, other apps, private chats, topics and non-current tasks", async () => {
    const { config, controller, store, outbound } = fixture();
    config.feishu.userOpenId = "ou_owner"; store.identity.bindFeishuOwner("ou_owner");
    config.feishu.appId = "cli_bot";
    await controller.onMessage(groupMessage("oc_manual", "/new Task"));
    const task = store.getUserContext("chat_id:oc_manual")!.currentSessionId!;
    store.recordChatContext("chat_id:oc_manual", "group", "[codex] Task");
    for (const key of ["oc_other", "oc_p2p", "oc_topic:thread_id:topic", "oc_switched"]) {
      const context = "chat_id:" + key;
      store.getOrCreateUserContext(context, "codex");
      store.setCurrentSession(context, task);
      store.recordChatContext(context.split(":thread_id:")[0]!, key === "oc_p2p" ? "p2p" : "group",
        "[codex] Task", key === "oc_other" ? "cli_other" : "cli_bot");
    }
    store.setCurrentSession("chat_id:oc_switched", undefined);
    await controller.controlSetTaskTitle(task, "Changed", "workspace");
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(outbound.hasGroupWelcome).not.toHaveBeenCalled();
    expect(outbound.renameGroup).not.toHaveBeenCalled();
    expect(store.getChatContext("chat_id:oc_manual")?.name).toBe("[codex] Task");
  });

  test.each(["workspace_task_group_created", "session_switch_group", "welcome", "unknown", "switched"])(
    "verifies old groups and rechecks the current task before renaming (%s)", async (evidence) => {
      const { config, controller, store, outbound } = fixture();
    config.feishu.userOpenId = "ou_owner"; store.identity.bindFeishuOwner("ou_owner");
      config.feishu.appId = "cli_bot";
      const key = "chat_id:oc_legacy";
      await controller.onMessage(groupMessage("oc_legacy", "/new Original"));
      const task = store.getUserContext(key)!.currentSessionId!;
      const original = store.getChatContext.bind(store);
      const lookup = vi.spyOn(store, "getChatContext").mockImplementation(context => {
        const chat = original(context);
        return chat?.contextKey === key && !chat.createdByAppId ? { ...chat, createdByAppId: undefined } : chat;
      });
      if (evidence === "welcome" || evidence === "switched") {
        vi.mocked(outbound.hasGroupWelcome!).mockImplementationOnce(async () => {
          if (evidence === "switched") store.setCurrentSession(key, undefined);
          return true;
        });
      } else if (evidence !== "unknown") {
        store.audit("workspace:task", evidence, { groupContextKey: key });
      }
      await controller.controlSetTaskTitle(task, "Updated", "workspace");
      await new Promise<void>(resolve => setImmediate(resolve));
      lookup.mockRestore();
      if (evidence === "unknown" || evidence === "switched") {
        expect(outbound.renameGroup).not.toHaveBeenCalled();
        expect(store.getChatContext(key)?.createdByAppId).toBe("");
        return;
      }
      expect(outbound.renameGroup).toHaveBeenCalledExactlyOnceWith("oc_legacy", expect.stringContaining("Updated"));
      expect(store.getChatContext(key)?.createdByAppId).toBe("cli_bot");
      await controller.controlSetTaskTitle(task, "Again", "workspace");
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(outbound.hasGroupWelcome).toHaveBeenCalledTimes(evidence === "welcome" ? 1 : 0);
    },
  );

  test("Workspace saves the task title without waiting for a failing Feishu rename", async () => {
    const { config, controller, runtime, store, outbound, logger } = fixture();
    config.feishu.userOpenId = "ou_owner"; store.identity.bindFeishuOwner("ou_owner");
    config.feishu.appId = "cli_bot";
    const task = controller.controlCreateWorkspaceTask("sess_group_failure", "ou_owner", "Original", "codex");
    await controller.controlCreateWorkspaceTaskGroup(task.localSessionId, "ou_owner");
    vi.mocked(runtime.setTitle!).mockRejectedValueOnce(new Error("Task unavailable"));
    await expect(controller.controlSetTaskTitle(task.localSessionId, "First", "workspace")).rejects.toThrow("Task unavailable");
    expect(outbound.renameGroup).not.toHaveBeenCalled();
    let fail!: (error: Error) => void;
    vi.mocked(outbound.renameGroup!).mockImplementationOnce(() => new Promise<void>((_, reject) => { fail = reject; }));
    const saved = vi.fn();
    const rename = controller.controlSetTaskTitle(task.localSessionId, "Second", "workspace").then(saved);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(outbound.renameGroup).toHaveBeenCalledExactlyOnceWith("oc_new_group", "[codex] Second");
    expect(saved).toHaveBeenCalledExactlyOnceWith({ title: "Second" });
    const error = new Error("Feishu timed out");
    fail(error);
    await rename;
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ error, localSessionId: task.localSessionId }), expect.stringContaining("Feishu"));
    expect(store.getSession(task.localSessionId)?.title).toBe("Second");
    expect(store.getChatContext("chat_id:oc_new_group")?.name).toBe("[codex] Original");
    await controller.controlSetTaskTitle(task.localSessionId, "Third", "workspace");
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(outbound.renameGroup).toHaveBeenLastCalledWith("oc_new_group", "[codex] Third");
    expect(store.getChatContext("chat_id:oc_new_group")?.name).toBe("[codex] Third");
    await controller.onChatUpdated({ chatId: "oc_new_group", afterName: "[codex] Second" });
    expect(store.getSession(task.localSessionId)?.title).toBe("Third");
  });

  test("a group lookup failure cannot turn a saved Workspace rename into an error", async () => {
    const { config, controller, store, logger } = fixture();
    config.feishu.userOpenId = "ou_owner"; store.identity.bindFeishuOwner("ou_owner");
    const task = controller.controlCreateWorkspaceTask("sess_lookup_failure", "ou_owner", "Original", "codex");
    const failure = new Error("Group lookup failed");
    vi.spyOn(store, "listSessionContextKeys").mockImplementationOnce(() => { throw failure; });
    await expect(controller.controlSetTaskTitle(task.localSessionId, "Saved", "workspace")).resolves.toEqual({ title: "Saved" });
    expect(store.getSession(task.localSessionId)?.title).toBe("Saved");
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ error: failure }), expect.stringContaining("Feishu"));
  });

  test("loads a linked Workspace task from Feishu without retargeting its previous final answer", async () => {
    const { config, controller, runtime, store, presenter, remoteSessions } = fixture();
    config.feishu.userOpenId = "ou_owner"; store.identity.bindFeishuOwner("ou_owner");
    const task = controller.controlCreateWorkspaceTask("sess_link_history", "ou_owner", "Link history", "codex", process.cwd());
    const previous = "workspace-turn";
    store.updateRuntimeSession(task.localSessionId, {
      remoteSessionId: "thr_link_history", lastTurnId: previous, lastTurnStatus: "completed",
    });
    store.saveTurnSnapshot(previous, task.localSessionId, {
      ...createTurnViewState(task.localSessionId, previous, Date.now()),
      status: "completed", finalResponse: "Workspace-only answer",
    }, task.contextKey);
    remoteSessions.push({
      id: "thr_link_history", cwd: task.cwd, source: "agent-bot", status: "idle", lastTurnId: previous, lastTurnStatus: "completed",
    });
    await controller.controlCreateWorkspaceTaskGroup(task.localSessionId, "ou_owner");
    await controller.onMessage(groupMessage("oc_new_group", "New Feishu turn"));

    expect(presenter.resumeDelivery).toHaveBeenCalledExactlyOnceWith(task.localSessionId, task.contextKey, previous);
    expect(presenter.startPendingTurn).toHaveBeenLastCalledWith(
      task.localSessionId, "chat_id:oc_new_group", "Link history", undefined, "New Feishu turn",
    );
    expect(runtime.startTurn).toHaveBeenCalledExactlyOnceWith(task.localSessionId, "New Feishu turn");
  });

  test.each(["automatic", "manual"])("keeps a pre-link queued Prompt local on %s dispatch", async (dispatch) => {
    const { config, controller, runtime, outbound, store, sessions, remoteSessions, presenter } = fixture();
    config.feishu.userOpenId = "ou_owner"; store.identity.bindFeishuOwner("ou_owner");
    const task = controller.controlCreateWorkspaceTask("sess_link_queue", "ou_owner", "Link queue", "codex", process.cwd());
    await controller.controlSendTaskPrompt(task.localSessionId, "Active Workspace turn", {
      requestId: "first-local", onSubmitting() {}, onPosted() {},
    });
    store.saveTurnSnapshot("turn_1", task.localSessionId,
      createTurnViewState(task.localSessionId, "turn_1", Date.now()), task.contextKey);
    const { promptId } = await controller.controlQueueTaskPrompt(task.localSessionId, "Private queued Prompt", undefined, "local-queue");
    const pending = store.listQueuedPrompts(task.localSessionId).find((prompt) => prompt.promptId === promptId)!;
    await controller.controlCreateWorkspaceTaskGroup(task.localSessionId, "ou_owner");
    await controller.onMessage(groupMessage("oc_new_group", "/queue New group Prompt"));
    const card = JSON.stringify(vi.mocked(outbound.sendInteractiveCard).mock.lastCall?.[1]);
    expect(card).toContain("New group Prompt");
    expect(card).not.toContain("Private queued Prompt");

    sessions.get(task.localSessionId)!.activeTurnId = undefined;
    Object.assign(remoteSessions[0]!, { status: "idle", lastTurnStatus: "completed" });
    if (dispatch === "manual") {
      await controller.controlSendWorkspaceQueuedPrompt(pending, { requestId: "send-now", onSubmitting() {}, onPosted() {} });
    } else {
      await controller.drainScheduledPrompts(task.localSessionId);
    }
    expect(runtime.startTurn).toHaveBeenLastCalledWith(task.localSessionId, "Private queued Prompt");
    expect(vi.mocked(presenter.startPendingTurn).mock.lastCall?.slice(0, 2)).toEqual([task.localSessionId, task.contextKey]);
    expect(vi.mocked(outbound.sendText).mock.calls.flat()).not.toContain("Private queued Prompt");
    expect(store.listQueuedPrompts(task.localSessionId).map((prompt) => prompt.text)).toEqual(["New group Prompt"]);
  });

  test("uses the selected Workspace Agent for subscription quota without creating a task", async () => {
    const { config, controller, runtime, store } = fixture();
    config.feishu.userOpenId = "ou_owner"; store.identity.bindFeishuOwner("ou_owner");
    const read = vi.fn(async () => ({ buckets: [{ windows: [{ remaining: 80 }] }] }));
    Object.assign(runtime, { readSubscriptionQuota: read });
    expect(await controller.controlWorkspaceQuota("codex", "task", "azure")).toEqual({ buckets: [{ windows: [{ remaining: 80 }] }] });
    expect(read).toHaveBeenCalledWith("task", "azure");
    expect(await controller.controlWorkspaceQuota("acp")).toBeUndefined();
    expect(await controller.controlWorkspaceQuota("unknown")).toBeUndefined();
    expect(read).toHaveBeenCalledOnce();
    expect(runtime.createSession).not.toHaveBeenCalled();
    expect(runtime.resumeSession).not.toHaveBeenCalled();
  });

  test("keeps temporary Workspace turns in memory while sharing an App Server with ordinary tasks", async () => {
    const f = fixture();
    const memory = new StateStore(":memory:");
    const presenter = new FeishuTurnPresenter(f.outbound, memory, undefined, { criticalGapMs: 0 });
    const router = new OutboundRouter([workspaceOutboundRoute(presenter)]);
    const controller = new ProxySessionController(f.config, memory, new AgentRuntimeRegistry({ codex: f.runtime }), router, f.logger);
    const sessionId = "sess_tmp_private";
    try {
      expect(() => f.controller.controlCreateWorkspaceTask(sessionId, "owner", undefined, "codex", process.cwd())).toThrow();
      controller.controlCreateWorkspaceTask(sessionId, "owner", undefined, "codex", process.cwd());
      expect(f.runtime.createSession).not.toHaveBeenCalled();
      await controller.controlSendTaskPrompt(sessionId, "Temporary prompt", {
        requestId: "request-private", onSubmitting() {}, onPosted() {},
      });
      expect(f.runtime.createSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ephemeral: true }));
      expect(memory.getServerActivityState().runningSessions).toBe(1);
      expect(f.store.getServerActivityState().runningSessions).toBe(0);
      const turnId = "turn_1";
      f.sessions.get(sessionId)!.activeTurnId = undefined;
      for (const listener of f.listeners) listener({ type: "turn_completed", sessionId, turnId, finalResponse: "Temporary answer" });
      await vi.waitFor(() => expect(memory.getTurnSnapshot(turnId)).toMatchObject({
        prompt: "Temporary prompt", finalResponse: "Temporary answer",
      }));
      expect(memory.previews.load(turnId)?.finalResponse).toBe("Temporary answer");
      expect(f.store.getSession(sessionId)).toBeUndefined();
      expect(f.store.getTurnSnapshot(turnId)).toBeUndefined();
      expect(f.store.previews.has(turnId)).toBe(false);
      expect(f.outbound.sendText).not.toHaveBeenCalled();
      f.sessions.delete(sessionId);
      expect(controller.controlTemporaryTaskEnded(memory.getSession(sessionId)!)).toBe(true);
      await expect(controller.controlSendTaskPrompt(sessionId, "After disconnect")).rejects.toThrow("临时对话已结束");
      expect(f.runtime.resumeSession).not.toHaveBeenCalled();
    } finally {
      controller.close();
      await router.flushAll();
      memory.close();
    }
    const afterRestart = new StateStore(":memory:");
    try {
      expect(afterRestart.listAllSessions()).toEqual([]);
      expect(afterRestart.previews.has("turn_1")).toBe(false);
    } finally { afterRestart.close(); }
  });

  test("Workspace routes ACP settings, stop and local archive without touching App Server or Feishu", async () => {
    const { runtime } = fixture();
    const acp: AgentRuntime = {
      ...runtime, kind: "acp", interruptRemoteTurn: undefined, listModelProviders: undefined, listModels: async () => [],
    };
    const { controller, store, outbound } = fixture({ antigravity: acp });
    expect(controller.controlWorkspaceAgents().agents).toContainEqual(expect.objectContaining({
      name: "antigravity", capabilities: expect.objectContaining({ workspace: true, steer: false, fork: false }),
    }));
    expect(await controller.controlWorkspaceDraftSettings("antigravity")).toMatchObject({ models: [], useAgentDefault: true });
    const task = controller.controlCreateWorkspaceTask("sess_ag", "owner", "Test", "antigravity", process.cwd());
    expect(task.runtimeKind).toBe("acp");
    const session: RuntimeSession = {
      localSessionId: "sess_ag", remoteSessionId: "original", runtimeKind: "acp", agentName: task.agentName,
      cwd: task.cwd, permissionMode: "confirm", activeTurnId: "active",
    };
    store.updateRuntimeSession("sess_ag", { remoteSessionId: "original" });
    vi.mocked(acp.getSession).mockReturnValue(session);
    expect(await controller.controlStopTask("sess_ag", "old")).toBe("stale");
    expect(acp.cancelTurn).not.toHaveBeenCalled();
    expect(await controller.controlStopTask("sess_ag", "active")).toBe("accepted");
    expect(acp.cancelTurn).toHaveBeenCalledWith("sess_ag", "active");
    session.activeTurnId = undefined;
    await controller.controlArchiveTask("sess_ag", "workspace");
    expect(store.getSession("sess_ag")?.status).toBe("closed");
    expect(acp.closeSession).toHaveBeenCalledWith("sess_ag");
    expect(runtime.archiveRemoteSession).not.toHaveBeenCalled();
    expect(outbound.sendText).not.toHaveBeenCalled();
  });

  test("forks only an idle ACP head and rechecks support after restart without touching the source", async () => {
    const { runtime } = fixture();
    let advertised = true;
    const acp: AgentRuntime = {
      ...runtime, kind: "acp", getProcessInfo: () => ({}),
      capabilities: () => ({ ...basicCapabilities, fork: advertised, forkLatestOnly: true }),
      prepareFork: vi.fn(async () => undefined),
      forkSession: vi.fn(async input => ({ ...input, runtimeKind: "acp" as const, remoteSessionId: "child-" + input.localSessionId })),
    };
    const { store, controller, outbound } = fixture({ opencode: acp });
    const id = "sess_acp_project";
    controller.controlCreateWorkspaceTask(id, "owner", "Main", "opencode", process.cwd());
    store.updateRuntimeSession(id, { remoteSessionId: "source", lastTurnId: "latest", lastTurnStatus: "completed",
      permissionMode: "confirm", model: "bridge/model", reasoningEffort: "high" });
    for (const [i, turnId] of ["old", "latest"].entries()) {
      store.saveTurnSnapshot(turnId, id, { sessionId: id, turnId, status: "completed", prompt: turnId, startedAt: i + 1, completedAt: i + 2 });
    }
    const source = store.getSession(id)!;
    await expect(controller.controlForkWorkspaceTask(id, "old")).rejects.toThrow("最后一轮");
    store.updateSession(id, { status: "running" });
    await expect(controller.controlForkWorkspaceChat(source)).rejects.toThrow("等待当前轮次");
    store.updateSession(id, { status: "ready" });
    expect(acp.forkSession).not.toHaveBeenCalled();
    expect(acp.cancelTurn).not.toHaveBeenCalled();
    vi.mocked(acp.forkSession!).mockRejectedValueOnce(new Error("fork failed"));
    await expect(controller.controlForkWorkspaceTask(id, "latest")).rejects.toThrow("fork failed");
    expect(store.listAllSessions().map(session => session.localSessionId)).toEqual([id]);
    vi.mocked(acp.forkSession!).mockClear();
    const branch = await controller.controlForkWorkspaceTask(id, "latest");
    expect(branch).toMatchObject({ runtimeKind: "acp", remoteSessionId: "child-" + branch.localSessionId,
      lastTurnId: "latest", model: "bridge/model", reasoningEffort: "high", permissionMode: "confirm", cwd: source.cwd });
    expect(store.getForkHistorySource(branch.localSessionId)).toMatchObject({ sourceLocalSessionId: id, sourceTurnId: "latest" });
    expect(store.getSession(id)?.remoteSessionId).toBe("source");
    expect(outbound.sendText).not.toHaveBeenCalled();
    advertised = false;
    expect(controller.controlWorkspaceCapabilities(branch)?.fork).toBe(true);
    await expect(controller.controlForkWorkspaceChat(branch)).rejects.toThrow("不支持创建分支");
    expect(acp.forkSession).toHaveBeenCalledTimes(1);
    advertised = true;
    store.saveTurnRuntimeOrigin("latest", id, "opencode", "source");
    await controller.controlForkWorkspaceTask(branch.localSessionId, "latest");
    expect(acp.forkSession).toHaveBeenLastCalledWith(expect.objectContaining({ remoteSessionId: branch.remoteSessionId }));
    await controller.controlForkTask(id);
    expect(acp.forkSession).toHaveBeenLastCalledWith(expect.objectContaining({ remoteSessionId: "source", lastTurnId: "latest" }));
    expect(acp.readRemoteForkSource).not.toHaveBeenCalled();
  });

  test("reserves a Workspace task without starting the runtime until its first Prompt", async () => {
    const { config, controller, runtime, outbound, store } = fixture();
    config.feishu.userOpenId = "ou_owner"; store.identity.bindFeishuOwner("ou_owner");
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-workspace-draft-"));
    tempDirs.push(directory);
    expect(await controller.controlWorkspaceDraftSettings("codex", "azure")).toMatchObject({ provider: "azure", model: "gpt-test" });
    expect(runtime.listModels).toHaveBeenLastCalledWith("azure", undefined);
    const task = controller.controlCreateWorkspaceTask("sess_workspace", "owner", "Workspace task", "codex", directory, "gpt-test", "high", "azure", "confirm");
    const execution = { cwd: directory, modelProvider: "azure", model: "gpt-test", reasoningEffort: "high", permissionMode: "confirm" };
    expect(task).toMatchObject({ ...execution, contextKey: "workspace:sess_workspace" });
    expect(runtime.createSession).not.toHaveBeenCalled();
    const filePath = path.join(directory, "example.bin");
    fs.writeFileSync(filePath, Buffer.from([0x00, 0xff]));
    await controller.controlSendTaskPrompt(task.localSessionId, "Read this", {
      requestId: "request-workspace", files: [{ fileName: "example.bin", filePath }], onSubmitting() {}, onPosted() {},
    });
    expect(runtime.createSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ...execution, title: "Workspace task" }));
    expect(runtime.startTurn).toHaveBeenCalledWith(task.localSessionId, expect.stringContaining(filePath));
    expect(outbound.sendText).not.toHaveBeenCalled();
  });

  test("starts a multi-project Workspace task with its explicit roots in selection order", async () => {
    const { config, controller, runtime, store } = fixture();
    config.feishu.userOpenId = "ou_owner"; store.identity.bindFeishuOwner("ou_owner");
    const cwd = process.cwd(), additional = [path.join(cwd, "tests"), path.join(cwd, "src")];
    const task = controller.controlCreateWorkspaceTask("sess_projects", "owner", "Projects", "codex", cwd);
    saveAdditionalProjects(store, task.localSessionId, additional);
    await controller.controlSendTaskPrompt(task.localSessionId, "Inspect both", {
      requestId: "multi-project", onSubmitting() {}, onPosted() {},
    });
    expect(runtime.createSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      cwd, runtimeWorkspaceRoots: [cwd, ...additional],
    }));
  });

  test("uses a date for empty Workspace tasks, then the first prompt until App Server supplies a name", async () => {
    const { config, controller, runtime, store, listeners, outbound } = fixture();
    config.feishu.userOpenId = "ou_owner"; store.identity.bindFeishuOwner("ou_owner");
    config.feishu.groupNameFormat.dateFormat = "yyyy/MM/dd";
    await controller.onMessage({
      messageId: "group-for-title", contextKey: "chat_id:c1", chatId: "c1",
      chatType: "p2p", userId: "ou_current_user", text: "/newgroup --nodir",
    });
    const groupName = vi.mocked(outbound.createGroup!).mock.calls[0]![0].name;
    expect(groupName).toMatch(/^\[codex\] 新任务 \(\d{4}\/\d{2}\/\d{2}\)$/u);
    const fromFeishu = groupName.replace(/^\[codex\] /u, "");

    const task = controller.controlCreateWorkspaceTask("sess_auto_title", "owner", undefined, "codex", process.cwd());
    expect(task.title).toBe(fromFeishu);
    await controller.controlSendTaskPrompt(task.localSessionId, "Review the startup flow", {
      requestId: "auto-title", onSubmitting() {}, onPosted() {},
    });
    expect(runtime.createSession).toHaveBeenLastCalledWith(expect.objectContaining({
      localSessionId: task.localSessionId, title: undefined, fallbackTitle: fromFeishu,
    }));
    expect(store.getSession(task.localSessionId)?.title).toBe("Review the startup flow");
    expect(runtime.getSession(task.localSessionId)?.title).toBe("Review the startup flow");
    expect(runtime.setTitle).not.toHaveBeenCalled();
    expect(store.getTaskMetadata(task.localSessionId, "workspace-create", "fallback-title")).toBeUndefined();

    for (const listener of listeners) {
      listener({ type: "session_metadata_updated", sessionId: task.localSessionId, title: "Startup flow review" });
    }
    await vi.waitFor(() => expect(store.getSession(task.localSessionId)?.title).toBe("Startup flow review"));
  });

  test("validates and carries Workspace skills through a first turn, steer and queue", async () => {
    const { config, controller, store, runtime, sessions } = fixture();
    config.feishu.userOpenId = "ou_owner"; store.identity.bindFeishuOwner("ou_owner");
    const cwd = process.cwd(), task = "sess_skills", skills = [{name:"review",path:path.join(cwd,"SKILL.md")}];
    runtime.listSkills = vi.fn(async () => ({skills:skills.map(skill => ({...skill,enabled:true,scope:"repo",description:"Review"})),errors:[]}));
    controller.controlCreateWorkspaceTask(task,"owner","Skills","codex",cwd);
    const save = (request: string) => store.setTaskMetadata(task,"workspace-prompt",request,JSON.stringify({text:"",skills}));
    save("first");
    await controller.controlSendTaskPrompt(task,"",{requestId:"first",onSubmitting(){},onPosted(){}});
    expect(runtime.startTurn).toHaveBeenLastCalledWith(task,{text:"",localImagePaths:undefined,skills});
    const turn = sessions.get(task)!.activeTurnId!;
    save("steer");
    await controller.controlSendTaskPrompt(task,"More",{requestId:"steer",expectedTurnId:turn,onSubmitting(){},onPosted(){}});
    expect(runtime.steerTurn).toHaveBeenLastCalledWith(task,turn,{text:"More",localImagePaths:undefined,skills});
    save("queued");
    const queued = await controller.controlQueueTaskPrompt(task,"",undefined,"queued");
    expect(store.getQueuedPrompt(task,queued.promptId)?.text).toBe("");
    await controller.controlSendWorkspaceQueuedPrompt(store.getQueuedPrompt(task,queued.promptId)!,{requestId:"now",onSubmitting(){},onPosted(){}});
    expect(runtime.steerTurn).toHaveBeenLastCalledWith(task,turn,{text:"",localImagePaths:undefined,skills});
    vi.mocked(runtime.listSkills).mockResolvedValue({skills:[],errors:[]});
    save("missing");
    await expect(controller.controlSendTaskPrompt(task,"No",{requestId:"missing",onSubmitting(){},onPosted(){}})).rejects.toThrow("不可用");
    expect(runtime.listSkills).toHaveBeenCalledWith(cwd,true);
  });

  test("protects a manual Workspace title even when it matches the previous date placeholder", async () => {
    const { controller, store, listeners, config, runtime } = fixture();
    config.feishu.userOpenId = "ou_owner"; store.identity.bindFeishuOwner("ou_owner");
    const id = "sess_manual_title";
    const task = controller.controlCreateWorkspaceTask(id, "owner", undefined, "codex", process.cwd());
    await controller.controlSetTaskTitle(id, task.title!, "workspace");
    await controller.controlSendTaskPrompt(id, "Not my title", {
      requestId: "manual-title", onSubmitting() {}, onPosted() {},
    });
    for (const listener of listeners) listener({ type: "session_metadata_updated", sessionId: id, title: "Late name" });
    expect(store.getSession(id)?.title).toBe(task.title);
    expect(runtime.getSession(id)?.title).toBe(task.title);
  });

  test("uses the image instruction for an image-only first turn without injecting it into the prompt", async () => {
    const { config, controller, store, runtime } = fixture();
    config.feishu.userOpenId = "ou_owner"; store.identity.bindFeishuOwner("ou_owner");
    const task = controller.controlCreateWorkspaceTask("sess_image_title", "owner", undefined, "codex", process.cwd());
    await controller.controlSendTaskPrompt(task.localSessionId, "", {
      requestId: "image-title", localImagePaths: ["screenshot.png"], onSubmitting() {}, onPosted() {},
    });
    expect(task.title).toMatch(/^新任务 \(\d{2}-\d{2}\)$/u);
    expect(store.getSession(task.localSessionId)?.title).toBe("请查看这张图片");
    expect(runtime.startTurn).toHaveBeenCalledWith(task.localSessionId, { text: "", localImagePaths: ["screenshot.png"] });
  });

  test("sends locations for whole lines and carries excerpts for partial selections", async () => {
    const { config, controller, runtime, store } = fixture();
    config.feishu.userOpenId = "ou_owner"; store.identity.bindFeishuOwner("ou_owner");
    const task = controller.controlCreateWorkspaceTask("sess_inline_quotes", "owner", "Inline quotes", "codex", process.cwd());
    await controller.controlSendTaskPrompt(task.localSessionId, "", {
      requestId: "request-quotes", onSubmitting() {}, onPosted() {},
      quotes: [
        { kind: "reference", source: { label: "聊天 · Agent 回答", turn: "previous-turn" }, quote: "Read the earlier result." },
        { kind: "annotation", source: { path: "src/main.ts", line: "7–8", wholeLines: true }, quote: "return value;\n// explanation", note: "Explain the return value." },
        { kind: "reference", source: { path: "src/main.ts", originalLine: "16–17", originalPath: "src/old.ts", wholeLines: true }, quote: "old implementation" },
        { kind: "reference", source: { path: "src/main.ts", line: "9" }, quote: "partial()" },
      ],
    });
    expect(runtime.startTurn).toHaveBeenCalledExactlyOnceWith(task.localSessionId,
      "请阅读所附批注，并处理其中提出的要求。\n\n引用来源：\n    聊天 · Agent 回答\n    轮次：previous-turn\n原文：\n    Read the earlier result."
      + "\n\n批注来源：\n    src/main.ts · 第 7–8 行\n用户批注：\n    Explain the return value."
      + "\n\n引用来源：\n    src/main.ts · 变更前第 16–17 行 · 变更前的文件：src/old.ts"
      + "\n\n引用来源：\n    src/main.ts · 第 9 行\n原文：\n    partial()");
  });

  test("starts a Workspace turn even if its Feishu copy fails", async () => {
    const { config, controller, runtime, outbound, store } = fixture();
    config.feishu.userOpenId = "ou_owner"; store.identity.bindFeishuOwner("ou_owner");
    const task = controller.controlCreateWorkspaceTask("sess_local_first", "owner", "Local first", "codex", process.cwd());
    store.recordChatContext("chat_id:origin", "group");
    store.attachSessionToContext("chat_id:origin", task.localSessionId);
    vi.mocked(outbound.sendText).mockRejectedValueOnce(new Error("Feishu unavailable"));
    const hooks = {requestId:"request-workspace",onSubmitting:vi.fn(),onPosted:vi.fn()};
    await expect(controller.controlSendTaskPrompt(task.localSessionId,"Check locally",hooks))
      .resolves.toContain("submitted to the task");
    expect(runtime.startTurn).toHaveBeenCalledWith(task.localSessionId,"Check locally");
    expect(hooks.onSubmitting).toHaveBeenCalledOnce();
    expect(hooks.onPosted).not.toHaveBeenCalled();
    expect(store.getSession(task.localSessionId)?.lastTurnStatus).toBe("running");
    await vi.waitFor(() => expect(controller.pendingInboundMessages).toBe(0));
  });

  test("reuses an existing private-chat binding for Workspace delivery without creating a group", async () => {
    const { config, controller, runtime, outbound, presenter, store } = fixture();
    config.feishu.userOpenId = "ou_owner"; store.identity.bindFeishuOwner("ou_owner");
    const context = "chat_id:oc_private";
    await controller.onMessage({ ...message("/new Private task"), contextKey: context, chatId: "oc_private", chatType: "p2p", userId: "ou_owner" });
    const task = store.getUserContext(context)!.currentSessionId!;
    expect(controller.controlWorkspaceFeishuContext(store.getSession(task)!)).toBe(context);
    await controller.controlCreateWorkspaceTaskGroup(task, "ou_owner");
    expect(outbound.createGroup).not.toHaveBeenCalled();
    vi.mocked(outbound.sendText).mockClear();
    const hooks = { requestId: "private-workspace-prompt", onSubmitting: vi.fn(), onPosted: vi.fn() };
    await controller.controlSendTaskPrompt(task, "Continue from Workspace", hooks);
    expect(runtime.startTurn).toHaveBeenCalledWith(task, "Continue from Workspace");
    expect(presenter.startPendingTurn).toHaveBeenLastCalledWith(
      task, context, expect.anything(), undefined, "Continue from Workspace", undefined, hooks.requestId, true,
    );
    expect(outbound.sendText).toHaveBeenCalledExactlyOnceWith(context, "Continue from Workspace", expect.any(String));
    await vi.waitFor(() => expect(hooks.onPosted).toHaveBeenCalledOnce());
    expect(store.listSessionContextKeys(task)).toEqual([context]);
    expect(store.getUserContext(context)?.currentSessionId).toBe(task);
  });

  test.each(["Feishu", "Agent"])("can finish the Workspace Prompt delivery to %s first", async (first) => {
    const { config, controller, runtime, outbound, store } = fixture();
    config.feishu.userOpenId = "ou_owner"; store.identity.bindFeishuOwner("ou_owner");
    const task = controller.controlCreateWorkspaceTask("sess_parallel_send", "owner", "Parallel delivery", "codex", process.cwd());
    const group = "chat_id:workspace-group";
    store.recordChatContext(group, "group");
    store.attachSessionToContext(group, task.localSessionId);
    const requestId = "request-parallel";
    const hooks = { requestId, onSubmitting: vi.fn(), onPosted: vi.fn(() => store.markWorkspaceRequestPosted(requestId)) };
    store.beginWorkspaceRequest(requestId, task.localSessionId, "prompt fingerprint");
    let finishModel!: () => void;
    let finishCopy!: (messageId: string) => void;
    const model = new Promise<void>((resolve) => { finishModel = resolve; });
    const copy = new Promise<string>((resolve) => { finishCopy = resolve; });
    const startTurn = vi.mocked(runtime.startTurn).getMockImplementation()!;
    vi.mocked(runtime.startTurn).mockImplementationOnce(async (...args) => {
      await model;
      return startTurn(...args);
    });
    vi.mocked(outbound.sendText).mockReturnValueOnce(copy);
    const send = controller.controlSendTaskPrompt(task.localSessionId, "Submit independently", hooks);
    try {
      await vi.waitFor(() => {
        expect(runtime.startTurn).toHaveBeenCalledOnce();
        expect(outbound.sendText).toHaveBeenCalledWith(group, "Submit independently", expect.stringMatching(/^[a-f0-9]{32}$/u));
      });
      if (first === "Feishu") {
        finishCopy("om_workspace_prompt");
        await vi.waitFor(() => expect(hooks.onPosted).toHaveBeenCalledOnce());
        expect(store.workspaceRequest(hooks.requestId)?.posted).toBe(1);
      } else {
        finishModel();
        await expect(send).resolves.toContain("submitted to the task");
        expect(hooks.onPosted).not.toHaveBeenCalled();
      }
    } finally {
      finishModel();
      finishCopy("om_workspace_prompt");
      await send;
      await vi.waitFor(() => expect(hooks.onPosted).toHaveBeenCalledOnce());
    }
  });

  test("supports targeted CLI new, queue, fork, and switch controls", async () => {
    const { config, controller, runtime, sessions, remoteSessions, store, listeners } = fixture();
    config.feishu.userOpenId = "ou_owner"; store.identity.bindFeishuOwner("ou_owner");
    const project = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-cli-task-project-"));
    tempDirs.push(project);
    await controller.onMessage(groupMessage("origin", `/new Source --dir "${project}"`));
    const sourceSessionId = store.getUserContext("chat_id:origin")!.currentSessionId!;

    const created = await controller.controlCreateTask(sourceSessionId, "CLI child");
    expect(created).toMatchObject({ contextKey: "chat_id:origin", cwd: project, title: "CLI child" });
    expect(store.getUserContext("chat_id:origin")?.currentSessionId).toBe(created.localSessionId);

    const queued = await controller.controlQueueTaskPrompt(created.localSessionId, "run after this turn");
    expect(queued.queued).toBeGreaterThanOrEqual(0);
    expect(runtime.startTurn).toHaveBeenCalledWith(created.localSessionId, "run after this turn");

    for (const listener of listeners) {
      listener({
        type: "turn_completed",
        sessionId: created.localSessionId,
        turnId: "turn_1",
        finalResponse: "done",
      });
    }
    sessions.get(created.localSessionId)!.activeTurnId = undefined;
    const remote = remoteSessions.find((candidate) => candidate.id === created.remoteSessionId)!;
    Object.assign(remote, { status: "idle", lastTurnId: "turn_1", lastTurnStatus: "completed" });

    const forked = await controller.controlForkTask(created.localSessionId);
    expect(forked.sourceTurnId).toBe("turn_1");
    expect(forked.task.localSessionId).not.toBe(created.localSessionId);
    expect(store.getUserContext("chat_id:origin")?.currentSessionId).toBe(forked.task.localSessionId);

    await controller.controlSwitchTask(forked.task.localSessionId, created.localSessionId);
    expect(store.getUserContext("chat_id:origin")?.currentSessionId).toBe(created.localSessionId);
  });

  test("forks a Workspace task at the selected historical turn without switching the Feishu conversation", async () => {
    const { config, controller, runtime, outbound, store } = fixture();
    config.feishu.userOpenId = "ou_owner"; store.identity.bindFeishuOwner("ou_owner");
    const sourceGroup = "chat_id:oc_origin";
    await controller.onMessage(groupMessage("oc_origin", "/new Source"));
    const source = store.getSession(store.getUserContext(sourceGroup)!.currentSessionId!)!;
    store.saveTurnSnapshot("older", source.localSessionId, {
      sessionId: source.localSessionId, turnId: "older", status: "completed", prompt: "earlier work", startedAt: 100, completedAt: 150,
    }, sourceGroup);
    store.saveTurnRuntimeOrigin("older", source.localSessionId, source.agentName, "original-thread");
    store.updateRuntimeSession(source.localSessionId, { lastTurnId: "running-turn", lastTurnStatus: "running", model: "gpt-test" });
    store.updateSession(source.localSessionId, { status: "running" });
    vi.mocked(outbound.sendText).mockClear();
    const branch = await controller.controlForkWorkspaceTask(source.localSessionId, "older");
    expect(runtime.forkSession).toHaveBeenCalledWith(expect.objectContaining({
      remoteSessionId: "original-thread", lastTurnId: "older", localSessionId: branch.localSessionId, model: "gpt-test",
    }));
    expect(branch.localSessionId).not.toBe(source.localSessionId);
    expect(store.getUserContext(sourceGroup)?.currentSessionId).toBe(source.localSessionId);
    expect(store.getSession(source.localSessionId)?.lastTurnId).toBe("running-turn");
    expect(store.getForkHistorySource(branch.localSessionId)?.sourceTurnId).toBe("older");
    const branchContext = `workspace:${branch.localSessionId}`;
    expect(store.listSessionContextKeys(branch.localSessionId)).toEqual([branchContext]);
    expect(controller.controlWorkspaceFeishuContext(branch, sourceGroup)).toBeUndefined();
    expect(outbound.createGroup).not.toHaveBeenCalled();
    await controller.controlSendTaskPrompt(branch.localSessionId, "Continue on the branch", {
      requestId: "fork-prompt", onSubmitting() {}, onPosted() {},
    });
    expect(runtime.startTurn).toHaveBeenCalledWith(branch.localSessionId, "Continue on the branch");
    expect(outbound.sendText).not.toHaveBeenCalled();

    await controller.controlCreateWorkspaceTaskGroup(branch.localSessionId, "ou_owner");
    expect(outbound.createGroup).toHaveBeenCalledTimes(1);
    expect(controller.controlWorkspaceFeishuContext(branch, sourceGroup)).toBe("chat_id:oc_new_group");
    expect(store.getUserContext("chat_id:oc_new_group")?.currentSessionId).toBe(branch.localSessionId);
    expect(store.getUserContext(sourceGroup)?.currentSessionId).toBe(source.localSessionId);
  });

  test("uses the selected Agent defaults when a new task does not inherit execution settings", async () => {
    const { controller, runtime, config, store } = fixture();
    await controller.onMessage(groupMessage("origin", "/new Source"));
    const sourceSessionId = store.getUserContext("chat_id:origin")!.currentSessionId!;
    config.agents.acp!.defaults = {
      modelProvider: "acp-provider",
      model: "acp-model",
      reasoningEffort: "medium",
      permissionMode: "confirm",
    };

    const created = await controller.controlCreateTask(
      sourceSessionId,
      "ACP defaults",
      undefined,
      false,
      "acp",
    );

    expect(created.agentName).toBe("acp");
    expect(runtime.createSession).toHaveBeenLastCalledWith(expect.objectContaining({
      agentName: "acp",
      modelProvider: "acp-provider",
      model: "acp-model",
      reasoningEffort: "medium",
      permissionMode: "confirm",
    }));
  });

  test("task file uses the sole bound Feishu recipient after a Workspace turn and requires a receipt", async () => {
    const { controller, store, outbound } = fixture();
    const id = "private";
    store.createSession({ localSessionId: id, contextKey: "open_id:owner", agentName: "codex", cwd: process.cwd(), status: "ready" });
    store.attachSessionToContext("workspace:private", id);
    store.saveTurnSnapshot("last", id, { sessionId: id, turnId: "last", status: "completed", startedAt: 1 }, "workspace:private");
    store.updateRuntimeSession(id, { lastTurnId: "last", lastTurnStatus: "completed" });
    const send = () => controller.controlSendTaskFile(id, "README.md");
    await expect(send()).resolves.toBe("file");
    expect(outbound.sendFile).toHaveBeenCalledWith("open_id:owner", path.resolve("README.md"));
    vi.mocked(outbound.sendFile!).mockResolvedValueOnce(undefined);
    await expect(send()).rejects.toThrow("消息 ID");
    expect(outbound.sendFile).toHaveBeenCalledTimes(2);
  });

  test("task file refuses missing or ambiguous Workspace recipients and never falls back from a topic to its group", async () => {
    const { controller, store, outbound } = fixture();
    const id = "local";
    store.createSession({ localSessionId: id, contextKey: "workspace:local", agentName: "codex", cwd: process.cwd(), status: "ready" });
    const send = () => controller.controlSendTaskFile(id, "README.md");
    await expect(send()).rejects.toThrow("绑定");
    store.attachSessionToContext("chat_id:group:thread_id:topic", id);
    await expect(send()).rejects.toThrow("话题");
    store.attachSessionToContext("open_id:owner", id);
    await expect(send()).rejects.toThrow("绑定");
    expect(outbound.sendFile).not.toHaveBeenCalled();
    expect(outbound.replyFile).not.toHaveBeenCalled();
  });

  test("task file replies to the original Feishu topic when its anchor is available", async () => {
    const { controller, store, outbound } = fixture();
    const contextKey = "chat_id:group:thread_id:topic";
    const replyTarget = { messageId: "om_source", replyInThread: true as const };
    store.createSession({ localSessionId: "topic", contextKey, agentName: "codex", cwd: process.cwd(), status: "ready" });
    store.saveTurnSnapshot("last", "topic", {
      sessionId: "topic", turnId: "last", status: "completed", startedAt: 1, replyTarget,
    }, contextKey);
    store.updateRuntimeSession("topic", { lastTurnId: "last", lastTurnStatus: "completed" });
    await expect(controller.controlSendTaskFile("topic", "README.md")).resolves.toBe("thread_file");
    expect(outbound.replyFile).toHaveBeenCalledWith(contextKey, replyTarget, path.resolve("README.md"));
    expect(outbound.sendFile).not.toHaveBeenCalled();
  });

  test("supports targeted CLI Agent, execution setting, Goal, mute, shell, and directory controls", async () => {
    const { controller, runtime, outbound, shellCommandExecutor, store } = fixture();
    const project = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-cli-controls-"));
    fs.mkdirSync(path.join(project, "src"));
    fs.writeFileSync(path.join(project, "logo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00]));
    fs.writeFileSync(path.join(project, "readable.bin"), "plain text despite its extension\n");
    fs.writeFileSync(path.join(project, "binary.txt"), Buffer.from([0x00, 0x01, 0x02, 0x03]));
    tempDirs.push(project);
    await controller.onMessage(groupMessage("origin", `/new Source --dir "${project}"`));
    const sessionId = store.getUserContext("chat_id:origin")!.currentSessionId!;

    expect(controller.controlTaskAgent(sessionId, "acp")).toMatchObject({ current: "acp" });
    expect(controller.controlTaskAgent(sessionId).agents.map((agent) => agent.name)).toEqual(["codex", "acp"]);

    const model = await controller.controlTaskSettings(sessionId, "model", "gpt-next");
    expect(model.session).toMatchObject({ model: "gpt-next", reasoningEffort: "medium" });
    const permissions = await controller.controlTaskSettings(sessionId, "permissions", "confirm");
    expect(permissions.session.permissionMode).toBe("confirm");
    const provider = await controller.controlTaskSettings(sessionId, "provider", "azure");
    expect(provider.session.modelProvider).toBe("azure");
    expect(runtime.setExecutionSettings).toHaveBeenCalled();

    const goal = await controller.controlTaskGoal(sessionId, "set", "finish the migration");
    expect(goal.goal).toMatchObject({ objective: "finish the migration", status: "active" });
    await expect(controller.controlTaskGoal(sessionId, "pause")).resolves.toMatchObject({
      goal: { status: "paused" },
    });

    expect(controller.controlTaskMute(sessionId, true)).toMatchObject({ enabled: true });
    expect(store.getChatContext("chat_id:origin")?.requiresMention).toBe(true);

    const shell = await controller.controlRunTaskShell(sessionId, "git status");
    expect(shell).toMatchObject({ cwd: project, command: "git status", exitCode: 0 });
    expect(shellCommandExecutor).toHaveBeenCalledWith("git status", project);

    const directory = await controller.controlListTaskDirectory(sessionId);
    expect(directory.directory).toBe(project);
    expect(directory.entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "src", kind: "directory" }),
      expect.objectContaining({ name: "logo.png", kind: "image" }),
      expect.objectContaining({ name: "readable.bin", kind: "file" }),
      expect.objectContaining({ name: "binary.txt", kind: "binary" }),
    ]));
    await expect(controller.controlSendTaskFile(sessionId, "logo.png")).resolves.toBe("file");
    expect(outbound.sendFile).toHaveBeenCalledWith("chat_id:origin", path.join(project, "logo.png"));

    const nextTask = await controller.controlCreateTask(sessionId, "Uses default Agent");
    expect(nextTask.agentName).toBe("acp");
  });

  test("Reset reverts only the current thread and does not fork on a failed revert", async () => {
    const { controller, runtime, store } = fixture();
    await controller.onMessage(groupMessage("origin", "/new Resettable"));
    const sessionId = store.getUserContext("chat_id:origin")!.currentSessionId!;
    const original = runtime.getSession(sessionId)!;
    for (const [i, turnId] of ["keep", "head"].entries()) {
      store.saveTurnSnapshot(turnId, sessionId, { sessionId, turnId, status: "completed", startedAt: i + 1 }, "chat_id:origin");
    }
    store.saveTurnRuntimeOrigin("keep", sessionId, original.agentName, "parent");
    store.saveTurnParent("head", sessionId, "keep");
    store.updateRuntimeSession(sessionId, { lastTurnId: "head", lastTurnStatus: "completed" });
    const revert = runtime.revertSession = vi.fn(async () => original).mockRejectedValueOnce(new Error("timeout"));
    const reset = () => controller.controlResetTaskToTurn(sessionId, "keep", { quiet: true });
    await expect(reset()).rejects.toThrow("timeout");
    expect(store.getSession(sessionId)?.lastTurnId).toBe("head");
    await expect(reset()).resolves.toMatchObject({ lastTurnId: "keep", remoteSessionId: original.remoteSessionId });
    expect(revert).toHaveBeenLastCalledWith({
      localSessionId: sessionId, remoteSessionId: original.remoteSessionId, expectedHeadTurnId: "head", lastTurnId: "keep",
    });
    expect(runtime.forkSession).not.toHaveBeenCalled();
    expect(store.workspaceRemovedTurns(sessionId, "keep")).toMatchObject([{ anchor: "keep", ids: ["head"], reverted: true }]);
    expect(store.findLatestCompletedTurnId(sessionId)).toBe("keep");
    expect(store.listReplacedResetThreads()).toEqual([]);
  });

  test("lists and resets completed turns through targeted CLI controls", async () => {
    const { controller, runtime, outbound, store } = fixture();
    await controller.onMessage(groupMessage("origin", "/new Resettable"));
    const sessionId = store.getUserContext("chat_id:origin")!.currentSessionId!;
    store.saveTurnSnapshot("turn_old", sessionId, {
      sessionId,
      turnId: "turn_old",
      status: "completed",
      prompt: "old state",
      startedAt: 100,
      completedAt: 200,
    }, "chat_id:origin");
    store.saveTurnSnapshot("turn_new", sessionId, {
      sessionId,
      turnId: "turn_new",
      status: "completed",
      prompt: "new state",
      startedAt: 300,
      completedAt: 400,
    }, "chat_id:origin");
    store.updateRuntimeSession(sessionId, { lastTurnId: "turn_new", lastTurnStatus: "completed" });

    const turns = await controller.controlListTaskTurns(sessionId);
    expect(turns.turns).toHaveLength(2);
    expect(turns.turns.find((turn) => turn.turnId === "turn_new")?.current).toBe(true);

    const reset = await controller.controlResetTaskToTurn(sessionId, "turn_old");
    expect(runtime.forkSession).toHaveBeenCalledWith(expect.objectContaining({
      localSessionId: sessionId,
      lastTurnId: "turn_old",
    }));
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:origin",
      "Reset 正在进行，请稍后。期间发送的消息会自动排队。",
    );
    expect(reset).toMatchObject({ lastTurnId: "turn_old", lastTurnStatus: "completed" });
  });

  test("resets to a completed shared Workspace turn before a cancelled import without accepting unrelated turns", async () => {
    const { controller, runtime, store } = fixture();
    await controller.onMessage(groupMessage("origin", "/new Imported"));
    const sessionId = store.getUserContext("chat_id:origin")!.currentSessionId!;
    const task = store.getSession(sessionId)!;
    store.createSession({ localSessionId: "other", contextKey: "workspace:other", agentName: task.agentName, status: "ready", cwd: task.cwd });
    const turns = ["earlier", "target", "cancelled", "unrelated"].map((turnId, index) => ({
      turnId, updatedAt: new Date(100 + index).toISOString(),
      snapshot: { turnId, sessionId: "other", startedAt: 100 + index, status: turnId === "cancelled" ? "cancelled" : "completed" },
    }));
    store.importCompletedTurnHistory({ localSessionId: "other", contextKey: "workspace:other", agentName: task.agentName,
      remoteSessionId: "original-thread", turns });
    store.importCompletedTurnHistory({ localSessionId: sessionId, contextKey: task.contextKey, agentName: task.agentName,
      remoteSessionId: task.remoteSessionId!, workspacePage: {}, turns: turns.slice(0, 3) });
    store.saveTurnSnapshot("latest", sessionId, { turnId: "latest", sessionId, status: "failed", startedAt: 200 }, task.contextKey);
    store.saveTurnParent("latest", sessionId, "cancelled");
    store.updateRuntimeSession(sessionId, { lastTurnId: "latest", lastTurnStatus: "failed" });
    expect(store.workspaceTurnPage(sessionId, "latest").ids).toEqual(["latest", "cancelled", "target", "earlier"]);

    const reset = (turn: string) => controller.controlResetTaskToTurn(sessionId, turn, { quiet: true });
    await expect(reset("cancelled")).rejects.toThrow("已成功完成");
    await expect(reset("unrelated")).rejects.toThrow("不属于当前任务");
    expect(runtime.forkSession).not.toHaveBeenCalled();
    await expect(reset("target")).resolves.toMatchObject({ localSessionId: sessionId, lastTurnId: "target", lastTurnStatus: "completed" });
    expect(runtime.forkSession).toHaveBeenCalledWith(expect.objectContaining({
      localSessionId: sessionId, remoteSessionId: "original-thread", lastTurnId: "target",
    }));
    expect(store.workspaceTurnPage(sessionId, "target").ids).toEqual(["target", "earlier"]);
    expect(store.workspaceRemovedTurns(sessionId, "target")).toMatchObject([
      { anchor: "target", ids: ["cancelled", "latest"] },
    ]);
  });

  test.each(["active", "earlier"])("edits the %s Workspace prompt only after the running turn ends, ahead of queued work", async target => {
    const { controller, runtime, store, sessions, listeners, remoteSessions } = fixture();
    await controller.onMessage(message("Original"));
    const sessionId = store.getUserContext("chat_id:c1")!.currentSessionId!;
    const session = sessions.get(sessionId)!;
    const head = session.activeTurnId!;
    for (const [index, id] of ["earlier", head].entries()) {
      store.saveTurnSnapshot(id, sessionId, { sessionId, turnId:id, status:id === head ? "running" : "completed",
        prompt:id, startedAt:100 + index }, "chat_id:c1");
    }
    store.saveTurnParent(head, sessionId, "earlier", true);
    const turn = target === "active" ? head : target;
    const hooks = { requestId:"active-edit", edit:{turn,head}, onSubmitting:vi.fn(), onPosted:vi.fn() };
    runtime.revertSession = vi.fn(async () => session);
    await expect(controller.controlSendTaskPrompt(sessionId, "Stale", {...hooks,edit:{turn,head:"old"}}))
      .rejects.toBeInstanceOf(TurnNotSubmittedError);
    expect(runtime.interruptRemoteTurn).not.toHaveBeenCalled();
    store.enqueuePrompt({promptId:"queued",localSessionId:sessionId,contextKey:"chat_id:c1",text:"Later"});
    vi.mocked(runtime.startTurn).mockImplementationOnce(async () => {
      session.activeTurnId = "replacement";
      return "replacement";
    });
    const resending = controller.controlSendTaskPrompt(sessionId, "Edited", hooks);
    await vi.waitFor(() => expect(runtime.interruptRemoteTurn).toHaveBeenCalledExactlyOnceWith(session.remoteSessionId, head, { sessionId, userStop: false }));
    expect(runtime.revertSession).not.toHaveBeenCalled();
    expect(runtime.startTurn).toHaveBeenCalledTimes(1);
    session.activeTurnId = undefined;
    const remote = remoteSessions.find(row => row.id === session.remoteSessionId)!;
    remote.status = "idle";
    remote.lastTurnStatus = "interrupted";
    for (const listener of listeners) listener({type:"turn_cancelled",sessionId,turnId:head});
    await resending;
    const anchor = target === "active" ? "earlier" : null;
    expect(runtime.revertSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      lastTurnId:anchor, expectedHeadTurnId:head, editingTurnId:turn,
    }));
    expect(runtime.startTurn).toHaveBeenCalledTimes(2);
    expect(runtime.startTurn).toHaveBeenLastCalledWith(sessionId, "Edited");
    expect(runtime.steerTurn).not.toHaveBeenCalled();
    expect(store.getTurnParent("replacement", sessionId)).toBe(anchor ?? undefined);
    expect(store.listQueuedPrompts(sessionId)).toMatchObject([{promptId:"queued"}]);
  });

  test.each(["interrupt fails", "remote stays active", "another stop arrives"])(
    "does not reset or resend an edited Workspace prompt when %s", async scenario => {
    const { controller, runtime, store, listeners } = fixture();
    await controller.onMessage(message("Original"));
    const id = store.getUserContext("chat_id:c1")!.currentSessionId!;
    const head = runtime.getSession(id)!.activeTurnId!;
    store.saveTurnSnapshot(head, id, { sessionId:id, turnId:head, status:"running", prompt:"Original", startedAt:100 }, "chat_id:c1");
    vi.mocked(runtime.interruptRemoteTurn!).mockImplementation(async () => {
      if (scenario === "interrupt fails") throw new Error("interrupt failed");
      if (scenario === "another stop arrives") store.requestSessionExecutionStop(id);
      runtime.getSession(id)!.activeTurnId = undefined;
      for (const listener of listeners) listener({ type:"turn_cancelled", sessionId:id, turnId:head });
    });
    await expect(controller.controlSendTaskPrompt(id, "Edited", {
      requestId: "active-edit", edit: { turn:head, head }, onSubmitting: vi.fn(), onPosted: vi.fn(),
    })).rejects.toThrow(scenario === "interrupt fails" ? "interrupt failed"
      : scenario === "another stop arrives" ? "任务状态已变化" : "外部 Agent");
    expect(runtime.interruptRemoteTurn).toHaveBeenCalledTimes(1);
    expect(runtime.createSession).toHaveBeenCalledTimes(1);
    expect(runtime.forkSession).not.toHaveBeenCalled();
    expect(runtime.startTurn).toHaveBeenCalledTimes(1);
  });

  test.each([[false, false], [true, false], [false, true], [true, true]])(
    "edits a historical Workspace prompt with first turn=%s, native revert=%s", async (first, native) => {
    const { controller, runtime, store } = fixture();
    await controller.onMessage(groupMessage("origin", "/new Editable"));
    const sessionId = store.getUserContext("chat_id:origin")!.currentSessionId!;
    const original = store.getSession(sessionId)!;
    const revert = vi.fn(async () => runtime.getSession(sessionId)!);
    if (native) runtime.revertSession = revert;
    for (const [index, id] of ["turn_a", "turn_b", "turn_c"].entries()) {
      store.saveTurnSnapshot(id, sessionId, { sessionId, turnId: id, status: "completed", prompt: id, startedAt: 100 + index }, original.contextKey);
    }
    store.updateRuntimeSession(sessionId, { lastTurnId: "turn_c", lastTurnStatus: "completed" });
    const hooks = { requestId: "workspace-edit-request", edit: { turn: first ? "turn_a" : "turn_b", head: "turn_c" },
      onSubmitting: vi.fn(), onPosted: vi.fn() };
    await expect(controller.controlSendTaskPrompt(sessionId, "Stale edit", { ...hooks, edit: { ...hooks.edit, head: "turn_b" } }))
      .rejects.toBeInstanceOf(TurnNotSubmittedError);
    expect(store.getSession(sessionId)?.remoteSessionId).toBe(original.remoteSessionId);
    expect(runtime.startTurn).not.toHaveBeenCalled();
    const start = vi.mocked(runtime.startTurn);
    start.mockRejectedValueOnce(new TurnNotSubmittedError("Request did not reach the model"));
    await expect(controller.controlSendTaskPrompt(sessionId, "Edited", hooks)).rejects.toThrow();
    const reset = store.getSession(sessionId)!;
    expect(store.workspaceTurnHead(reset)).toBe(first ? undefined : "turn_a");
    expect(store.workspaceRemovedTurns(sessionId, store.workspaceTurnHead(reset))[0]?.ids).toEqual(first
      ? ["turn_a", "turn_b", "turn_c"] : ["turn_b", "turn_c"]);
    expect(store.getUserContext("chat_id:origin")?.currentSessionId).toBe(sessionId);
    if (native) {
      expect(revert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        remoteSessionId: original.remoteSessionId, editingTurnId: hooks.edit.turn, lastTurnId: first ? null : "turn_a",
      }));
      expect(reset.remoteSessionId).toBe(original.remoteSessionId);
      expect(store.findLatestCompletedTurnId(sessionId)).toBe(first ? undefined : "turn_a");
    } else if (first) {
      expect(runtime.createSession).toHaveBeenCalledTimes(2);
      expect(runtime.forkSession).not.toHaveBeenCalled();
    } else expect(runtime.forkSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ localSessionId: sessionId, lastTurnId: "turn_a" }));

    await controller.controlSendTaskPrompt(sessionId, "Edited", hooks);
    expect(revert).toHaveBeenCalledTimes(native ? 1 : 0);
    expect(runtime.forkSession).toHaveBeenCalledTimes(first || native ? 0 : 1);
    expect(runtime.createSession).toHaveBeenCalledTimes(first && !native ? 2 : 1);
    expect(runtime.startTurn).toHaveBeenLastCalledWith(sessionId, "Edited");
    expect(runtime.steerTurn).not.toHaveBeenCalled();
    expect(store.getTurnParent("turn_1", sessionId)).toBe(first ? undefined : "turn_a");
  });

  test.each(["/model", "/mode", "/MODE"])("opens the unified settings card on the Model tab via %s", async (command) => {
    const { controller, runtime, outbound, store } = fixture();
    await controller.onMessage(message("/new"));

    await controller.onMessage(message(command));

    expect(runtime.listModels).toHaveBeenCalled();
    expect(outbound.sendInteractiveCard).toHaveBeenCalled();
    const card = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    const serialized = JSON.stringify(card);
    const sessionId = store.getUserContext("chat_id:c1")!.currentSessionId!;
    expect(serialized).toContain("运行设置");
    expect(serialized).toContain('"tag":"markdown","content":"Model"');
    expect(serialized).toContain('"tab":"agent"');
    expect(serialized).toContain('"tab":"provider"');
    expect(serialized).toContain('"tab":"thinking"');
    expect(serialized).toContain('"tab":"permission"');
    expect(serialized).toContain("思考强度");
    expect(serialized).toContain("gpt-test");
    expect(serialized).toContain("gpt-next");
    expect(serialized).not.toContain("GPT Test");
    expect(serialized).not.toContain("GPT Next");
    expect(serialized).toContain("✅ 当前");
    expect(serialized).toContain("<font color='blue'>Switch</font>");
    expect(serialized).toContain('"tag":"interactive_container"');
    expect(serialized).not.toContain('"tag":"button"');
    expect(serialized).toContain('"action":"settings_model_select"');
    expect(serialized).toContain(`"sessionId":"${sessionId}"`);
    expect(serialized).toContain('"model":"gpt-next"');
    const bodyElements = (card as { body?: { elements?: Array<Record<string, unknown>> } })?.body?.elements ?? [];
    const tabRow = bodyElements[1]!;
    expect(tabRow).toMatchObject({ tag: "column_set", flex_mode: "none", horizontal_spacing: "2px" });
    const tabColumns = tabRow.columns as Array<{ width: string; elements: Array<Record<string, unknown>> }>;
    expect(tabColumns).toHaveLength(9);
    expect(tabColumns.every((column) => column.width === "auto")).toBe(true);
    expect(tabColumns.filter((_, index) => index % 2 === 1)
      .map((column) => column.elements[0]?.content)).toEqual(["·", "·", "·", "·"]);
    const tabButtons = tabColumns.filter((_, index) => index % 2 === 0)
      .map((column) => column.elements[0]!);
    expect(tabButtons).toHaveLength(5);
    expect(tabButtons.filter((_, index) => index !== 2)
      .every((button) => JSON.stringify(button).includes("<font color='blue'>"))).toBe(true);
    expect(tabButtons[2]).toEqual({
      tag: "markdown",
      content: "Model",
      text_align: "center",
      text_size: "notation",
    });
    expect(tabButtons[2]).not.toHaveProperty("behaviors");
    expect(tabButtons[0]).toMatchObject({
      tag: "interactive_container",
      has_border: false,
      behaviors: expect.any(Array),
    });
    const modelRows = bodyElements
      .filter((element) => element.tag === "column_set" && element.horizontal_spacing === "8px");
    expect(modelRows).toHaveLength(2);
    for (const row of modelRows) {
      expect(row).toMatchObject({ flex_mode: "none" });
      const columns = row.columns as Array<Record<string, unknown>>;
      expect(columns).toHaveLength(2);
      expect(columns[0]).toMatchObject({ width: "weighted" });
      expect(columns[1]).toMatchObject({ width: "auto" });
    }
  });

  test("hides the Agent tab when only one agent is configured", async () => {
    const { controller, outbound, config } = fixture();
    delete config.agents.acp;

    await controller.onMessage(message("/agent"));

    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:c1",
      "当前 Agent：codex\n当前没有其他 Agent 可以切换。",
    );
    expect(outbound.sendInteractiveCard).not.toHaveBeenCalled();
    await controller.onMessage(message("/new"));

    await controller.onMessage(message("/model"));

    const card = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    const serialized = JSON.stringify(card);
    expect(serialized).not.toContain('"tab":"agent"');
    expect(serialized).not.toContain("<font color='blue'>Agent</font>");
    expect(serialized).toContain('"tab":"provider"');
    expect(serialized).toContain('"tag":"markdown","content":"Model"');
  });

  test.each([
    { command: "/provider", provider: "openai", listed: true },
    { command: "/provi", provider: "trae", listed: true },
    { command: "/provider", provider: "openai", listed: false },
    { command: "/provi", provider: "trae", listed: false },
  ])("opens $command settings with only $provider (listed: $listed)", async ({ command, provider, listed }) => {
    const { controller, runtime, outbound, config } = fixture();
    config.agents.codex!.defaults = { modelProvider: provider };
    vi.mocked(runtime.listModelProviders!).mockResolvedValue(listed ? [{ id: provider, isDefault: true }] : []);
    await controller.onMessage(message("/new"));
    vi.mocked(outbound.sendInteractiveCard).mockClear();
    vi.mocked(runtime.listModelProviders!).mockClear();

    await controller.onMessage(message(command));

    expect(outbound.sendInteractiveCard).toHaveBeenCalledOnce();
    const card = vi.mocked(outbound.sendInteractiveCard).mock.calls[0]?.[1];
    const serialized = JSON.stringify(card);
    expect(serialized).toContain("运行设置");
    expect(serialized).toContain('"tag":"markdown","content":"Provider"');
    expect(serialized).toContain(`\`${provider}\``);
    expect(serialized).toContain("✅ 当前");
    for (const tab of ["model", "thinking", "permission"]) {
      expect(serialized).toContain(`"tab":"${tab}"`);
    }
    expect(outbound.sendText).not.toHaveBeenCalledWith(
      "chat_id:c1",
      expect.stringContaining("当前没有其他 Provider 可以切换"),
    );
    expect(runtime.listModelProviders).toHaveBeenCalledOnce();
    expect(runtime.setExecutionSettings).not.toHaveBeenCalled();
  });

  test("keeps the settings card available when the runtime cannot switch Providers", async () => {
    const { controller, outbound } = fixture();
    await controller.onMessage(message("/new --agent acp"));
    vi.mocked(outbound.sendInteractiveCard).mockClear();

    await controller.onMessage(message("/provider"));

    expect(outbound.sendInteractiveCard).toHaveBeenCalledOnce();
    const serialized = JSON.stringify(vi.mocked(outbound.sendInteractiveCard).mock.calls[0]?.[1]);
    expect(serialized).toContain("运行设置");
    expect(serialized).toContain("当前运行时不支持 Provider 切换");
    expect(serialized).toContain('"tab":"model"');
    expect(serialized).toContain('"tab":"thinking"');
    expect(serialized).toContain('"tab":"permission"');
  });

  test("includes the current Provider in CLI settings when the runtime omits it", async () => {
    const { controller, runtime, store } = fixture();
    await controller.onMessage(message("/new"));
    const sessionId = store.getUserContext("chat_id:c1")!.currentSessionId!;
    vi.mocked(runtime.listModelProviders!).mockResolvedValueOnce([
      { id: "ai_coding", displayName: "AI Coding" },
    ]);

    const result = await controller.controlTaskSettings(sessionId);

    expect(result.providers).toEqual([
      { id: "openai" },
      { id: "ai_coding", displayName: "AI Coding" },
    ]);
  });

  test.each(["cli", "card"])("persists a verified empty-thread replacement through %s and routes the first Prompt to it", async (entry) => {
    const { controller, runtime, store, presenter, remoteSessions, persistAgentExecutionDefaults } = fixture();
    await controller.onMessage(message("/new"));
    const id = store.getUserContext("chat_id:c1")!.currentSessionId!;
    const original = runtime.getSession(id)!;
    vi.mocked(runtime.setExecutionSettings!).mockImplementationOnce(async (_id, settings, persist) => {
      const candidate = { ...original, ...settings, remoteSessionId: "replacement" };
      await persist?.(candidate, { emptyRemoteSessionId: original.remoteSessionId });
      remoteSessions.push({ id: candidate.remoteSessionId, cwd: candidate.cwd, source: "agent-bot", status: "idle" });
      Object.assign(original, candidate);
      return original;
    });
    if (entry === "cli") await controller.controlTaskSettings(id, "provider", "azure");
    else await controller.onCardAction({ actionId: "switch-empty", contextKey: "chat_id:c1", messageId: "om_provider",
      value: { action: "settings_provider_select", sessionId: id, contextKey: "chat_id:c1", provider: "azure" } });
    expect(store.getSession(id)).toMatchObject({ localSessionId: id, remoteSessionId: "replacement", modelProvider: "azure" });
    expect(store.getUserContext("chat_id:c1")?.currentSessionId).toBe(id);
    expect(persistAgentExecutionDefaults).not.toHaveBeenCalled();
    expect(presenter.updateSessionModel).toHaveBeenCalledWith(id, original.model, "azure", original.reasoningEffort);
    await controller.onMessage(message("first message after switching"));
    expect(runtime.startTurn).toHaveBeenLastCalledWith(id, "first message after switching");
    expect(runtime.getSession(id)?.remoteSessionId).toBe("replacement");
  });

  test.each(["last turn", "attempt", "fork", "wrong source"])("rejects empty-thread replacement with local evidence: %s", async (evidence) => {
    const { controller, runtime, store, persistAgentExecutionDefaults } = fixture();
    await controller.onMessage(message("/new"));
    const id = store.getUserContext("chat_id:c1")!.currentSessionId!;
    const original = runtime.getSession(id)!;
    if (evidence === "last turn") store.updateRuntimeSession(id, { lastTurnId: "old-turn", lastTurnStatus: "failed" });
    if (evidence === "attempt") store.createTurnAttempt({ attemptId: "past-attempt", localSessionId: id, contextKey: "chat_id:c1", promptText: "prior prompt" });
    if (evidence === "fork") store.audit("chat_id:c1", "session_forked", { forkedLocalSessionId: id, sourceTurnId: "source-turn" });
    vi.mocked(runtime.setExecutionSettings!).mockImplementationOnce(async (_id, settings, persist) => {
      const candidate = { ...original, ...settings, remoteSessionId: "replacement" };
      await persist?.(candidate, { emptyRemoteSessionId: evidence === "wrong source" ? "wrong" : original.remoteSessionId });
      return candidate;
    });
    await expect(controller.controlTaskSettings(id, "provider", "azure")).rejects.toThrow("任务 ID");
    expect(store.getSession(id)?.remoteSessionId).toBe(original.remoteSessionId);
    expect(persistAgentExecutionDefaults).not.toHaveBeenCalled();
  });

  test("keeps the old empty-task binding when task persistence fails", async () => {
    const { controller, runtime, store, config } = fixture();
    await controller.onMessage(message("/new"));
    const id = store.getUserContext("chat_id:c1")!.currentSessionId!;
    const original = runtime.getSession(id)!;
    vi.mocked(runtime.setExecutionSettings!).mockImplementationOnce(async (_id, settings, persist) => {
      const candidate = { ...original, ...settings, remoteSessionId: "replacement" };
      vi.spyOn(store, "updateRuntimeSession").mockImplementationOnce(() => { throw new Error("database unavailable"); });
      await persist?.(candidate, { emptyRemoteSessionId: original.remoteSessionId });
      Object.assign(original, candidate);
      return original;
    });
    await expect(controller.controlTaskSettings(id, "provider", "azure")).rejects.toThrow("unavailable");
    expect(store.getSession(id)).toMatchObject({ remoteSessionId: "thr_1", modelProvider: "openai" });
    expect(original.remoteSessionId).toBe("thr_1");
    expect(config.agents.codex?.defaults?.modelProvider).not.toBe("azure");
  });

  test.each(["cli", "card"])("rejects a replacement thread ID when switching Provider through %s", async (entry) => {
    const { controller, runtime, outbound, store, config, persistAgentExecutionDefaults } = fixture();
    await controller.onMessage(message("/new"));
    const id = store.getUserContext("chat_id:c1")!.currentSessionId!;
    const original = runtime.getSession(id)!;
    vi.mocked(outbound.sendText).mockClear();
    vi.mocked(runtime.setExecutionSettings!).mockImplementationOnce(async (_id, settings, persist) => {
      const candidate = { ...original, ...settings, remoteSessionId: "replacement" };
      await persist?.(candidate);
      Object.assign(original, candidate);
      return original;
    });
    if (entry === "cli") await expect(controller.controlTaskSettings(id, "provider", "azure")).rejects.toThrow("任务 ID");
    else await controller.onCardAction({ actionId: "switch", contextKey: "chat_id:c1", messageId: "om_provider",
      value: { action: "settings_provider_select", sessionId: id, contextKey: "chat_id:c1", provider: "azure" } });
    const noticeCall = vi.mocked(outbound.sendText).mock.calls.findIndex((call) =>
      call[1] === "正在切换到 Provider azure，请稍后。");
    expect(noticeCall).toBeGreaterThanOrEqual(0);
    expect(vi.mocked(outbound.sendText).mock.invocationCallOrder[noticeCall])
      .toBeLessThan(vi.mocked(runtime.setExecutionSettings!).mock.invocationCallOrder[0]!);
    expect(store.getSession(id)).toMatchObject({ remoteSessionId: "thr_1", modelProvider: "openai" });
    expect(runtime.getSession(id)?.remoteSessionId).toBe("thr_1");
    expect(config.agents.codex?.defaults?.modelProvider).not.toBe("azure");
    expect(persistAgentExecutionDefaults).not.toHaveBeenCalled();
    expect(runtime.forkSession).not.toHaveBeenCalled();
    expect(JSON.stringify(vi.mocked(outbound.updateInteractiveCard).mock.calls)).not.toContain("Provider 已切换");
  });

  test.each([
    {
      caseName: "the Provider default",
      providerModels: [
        { id: "azure-first", supportedReasoningEfforts: [{ value: "medium" }], defaultReasoningEffort: "medium" },
        { id: "azure-default", isDefault: true, supportedReasoningEfforts: [{ value: "high" }], defaultReasoningEffort: "high" },
      ],
      expectedModel: "azure-default",
      expectedEffort: "high",
    },
    {
      caseName: "the first Provider model when no default exists",
      providerModels: [
        { id: "azure-first", supportedReasoningEfforts: [], defaultReasoningEffort: undefined },
        { id: "azure-second", supportedReasoningEfforts: [{ value: "low" }], defaultReasoningEffort: "low" },
      ],
      expectedModel: "azure-first",
      expectedEffort: "high",
    },
  ])("falls back to $caseName while switching Provider", async ({
    providerModels, expectedModel, expectedEffort,
  }) => {
    const { controller, runtime, store } = fixture();
    await controller.onMessage(message("/new"));
    const id = store.getUserContext("chat_id:c1")!.currentSessionId!;
    const globalModels = await runtime.listModels();
    vi.mocked(runtime.listModels).mockImplementation(async (provider) => (
      provider === "azure" ? providerModels : globalModels
    ));

    const result = await controller.controlTaskSettings(id, "provider", "azure");

    expect(runtime.setExecutionSettings).toHaveBeenLastCalledWith(id, {
      modelProvider: "azure",
      model: expectedModel,
      reasoningEffort: expectedEffort,
      permissionMode: "auto",
    }, expect.any(Function));
    expect(result.session).toMatchObject({
      modelProvider: "azure",
      model: expectedModel,
      reasoningEffort: expectedEffort,
    });
    expect(result.models.map((model) => model.id)).toEqual(providerModels.map((model) => model.id));
  });

  test("pages models in place and keeps selection, Provider changes and discovery warnings consistent", async () => {
    const { controller, runtime, outbound, store } = fixture();
    await controller.onMessage(message("/new"));
    const id = store.getUserContext("chat_id:c1")!.currentSessionId!;
    const models = Array.from({ length: 45 }, (_, index) => ({ id: index === 21 ? "gpt-test" : `model-${index}`, supportedReasoningEfforts: [] }));
    vi.mocked(runtime.listModels).mockResolvedValue(models);
    runtime.listModelsWithStatus = vi.fn(async () => ({ models, warning: "Discovery warning" }));
    await controller.onMessage(message("/model"));
    const initial = vi.mocked(outbound.sendInteractiveCard).mock.calls.at(-1)![1];
    expect(JSON.stringify(initial)).toContain("第 2/3 页");
    const original = { ...runtime.getSession(id)! };
    vi.mocked(outbound.sendInteractiveCard).mockClear();
    const previous = sessionOverflowActions(initial).find((action) => action.page === "0")!;
    expect(previous).toMatchObject({ action: "settings_tab_open", sessionId: id, provider: "openai", tab: "model" });
    await controller.onCardAction({ actionId: "models-previous", contextKey: "chat_id:c1", messageId: "model-card", value: previous });
    const first = vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)![1];
    expect(JSON.stringify(first)).toContain("第 1/3 页");
    expect(JSON.stringify(first)).toContain("Discovery warning");
    expect(sessionOverflowActions(first).filter((action) => action.action === "settings_model_select")).toHaveLength(20);
    const next = sessionOverflowActions(first).find((action) => action.page === "1")!;
    await controller.onCardAction({ actionId: "models-next", contextKey: "chat_id:c1", messageId: "model-card", value: next });
    const second = vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)![1];
    expect(JSON.stringify(second)).toContain("第 2/3 页");
    expect(runtime.getSession(id)).toEqual(original);
    expect(runtime.setModel).not.toHaveBeenCalled();
    expect(runtime.setExecutionSettings).not.toHaveBeenCalled();
    expect(runtime.startTurn).not.toHaveBeenCalled();
    const selection = sessionOverflowActions(second).find((action) => action.action === "settings_model_select" && action.model === "model-25")!;
    await controller.onCardAction({ actionId: "models-select", contextKey: "chat_id:c1", messageId: "model-card", value: selection });
    expect(runtime.setModel).toHaveBeenLastCalledWith(id, "model-25", undefined);
    const selected = vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)![1];
    expect(JSON.stringify(selected)).toContain("第 2/3 页");
    expect(sessionOverflowActions(selected).some((action) => action.action === "settings_model_select" && action.model === "model-25")).toBe(false);
    runtime.getSession(id)!.modelProvider = "azure";
    runtime.getSession(id)!.model = "model-0";
    await controller.onCardAction({ actionId: "models-stale-provider", contextKey: "chat_id:c1", messageId: "model-card", value: next });
    expect(JSON.stringify(vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)![1])).toContain("第 1/3 页");
    expect(runtime.listModelsWithStatus).toHaveBeenLastCalledWith("azure", "model-0");
    runtime.listModelsWithStatus = vi.fn(async () => ({ models: models.slice(0, 3), warning: "Discovery failed: timeout" }));
    await controller.onCardAction({ actionId: "models-shrunk", contextKey: "chat_id:c1", messageId: "model-card", value: { ...next, provider: "azure", page: "99" } });
    const shrunk = vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)![1];
    expect(JSON.stringify(shrunk)).toContain("Discovery failed: timeout");
    expect(JSON.stringify(shrunk)).not.toContain("下一页");
    expect(outbound.sendInteractiveCard).not.toHaveBeenCalled();
    expect(vi.mocked(outbound.updateInteractiveCard).mock.calls.every(([messageId]) => messageId === "model-card")).toBe(true);
  });

  test("pages the Provider model wizard without applying settings", async () => {
    const { controller, runtime, outbound, store } = fixture();
    await controller.onMessage(message("/new"));
    const id = store.getUserContext("chat_id:c1")!.currentSessionId!;
    const models = Array.from({ length: 33 }, (_, index) => ({ id: `azure-${index}`, supportedReasoningEfforts: [] }));
    vi.mocked(runtime.listModels).mockResolvedValue(models);
    await controller.onCardAction({ actionId: "wizard-open", contextKey: "chat_id:c1", messageId: "wizard-card",
      value: { action: "provider_model_open", sessionId: id, provider: "azure", permissionMode: "confirm" } });
    const first = vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)![1];
    const next = sessionOverflowActions(first).find((action) => action.page === "1")!;
    expect(next).toMatchObject({ action: "provider_model_open", provider: "azure", permissionMode: "confirm" });
    await controller.onCardAction({ actionId: "wizard-next", contextKey: "chat_id:c1", messageId: "wizard-card", value: next });
    const last = vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)![1];
    expect(JSON.stringify(last)).toContain("第 2/2 页");
    const choices = sessionOverflowActions(last).filter((action) => action.action === "provider_model_select");
    expect(choices).toHaveLength(13);
    expect(choices[0]).toMatchObject({ provider: "azure", model: "azure-20", permissionMode: "confirm" });
    expect(runtime.setExecutionSettings).not.toHaveBeenCalled();
    expect(runtime.setModel).not.toHaveBeenCalled();
    expect(runtime.getSession(id)?.modelProvider).toBe("openai");
    expect(runtime.listModels).toHaveBeenLastCalledWith("azure", "gpt-test");
  });

  test.each(["-1", "1.5", "bad", "", "Infinity", "9007199254740992"])("rejects invalid model page %s without updating settings", async (page) => {
    const { controller, runtime, outbound, store } = fixture();
    await controller.onMessage(message("/new"));
    const id = store.getUserContext("chat_id:c1")!.currentSessionId!;
    vi.mocked(runtime.listModels).mockClear();
    await controller.onCardAction({ actionId: "invalid-page", contextKey: "chat_id:c1", messageId: "model-card",
      value: { action: "settings_tab_open", tab: "model", sessionId: id, page } });
    expect(outbound.sendText).toHaveBeenLastCalledWith("chat_id:c1", expect.stringContaining("模型卡片页码无效"));
    expect(outbound.updateInteractiveCard).not.toHaveBeenCalled();
    expect(runtime.listModels).not.toHaveBeenCalled();
    expect(runtime.setModel).not.toHaveBeenCalled();
  });

  test("keeps the previous model when the selected Provider supports it and renders that Provider's models", async () => {
    const { controller, runtime, outbound, store } = fixture();
    await controller.onMessage(message("/new"));
    const id = store.getUserContext("chat_id:c1")!.currentSessionId!;
    const globalModels = await runtime.listModels();
    const providerModels = [
      { id: "azure-only", supportedReasoningEfforts: [{ value: "medium" }], defaultReasoningEffort: "medium" },
      { id: "gpt-test", supportedReasoningEfforts: [{ value: "high" }], defaultReasoningEffort: "high" },
    ];
    vi.mocked(runtime.listModels).mockImplementation(async (provider) => (
      provider === "azure" ? providerModels : globalModels
    ));

    await controller.onCardAction({
      actionId: "provider-azure",
      contextKey: "chat_id:c1",
      messageId: "om_provider_models",
      value: {
        action: "settings_provider_select",
        sessionId: id,
        contextKey: "chat_id:c1",
        provider: "azure",
      },
    });
    await controller.onCardAction({
      actionId: "open-model-tab",
      contextKey: "chat_id:c1",
      messageId: "om_provider_models",
      value: {
        action: "settings_tab_open",
        sessionId: id,
        contextKey: "chat_id:c1",
        tab: "model",
      },
    });

    expect(runtime.setExecutionSettings).toHaveBeenLastCalledWith(id, expect.objectContaining({
      modelProvider: "azure",
      model: "gpt-test",
      reasoningEffort: "high",
    }), expect.any(Function));
    const card = vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)?.[1];
    const serialized = JSON.stringify(card);
    expect(serialized).toContain("azure-only");
    expect(serialized).toContain("gpt-test");
    expect(serialized).not.toContain("gpt-next");
    expect(runtime.listModels).toHaveBeenCalledWith("azure", "gpt-test");
  });

  test.each(["cli", "card"])("rejects old Provider responses through %s without saving or reporting success", async (entry) => {
    const { controller, runtime, outbound, store, config, persistAgentExecutionDefaults } = fixture();
    await controller.onMessage(message("/new"));
    const id = store.getUserContext("chat_id:c1")!.currentSessionId!;
    const original = store.getSession(id)!;
    const defaults = config.agents.codex?.defaults;
    vi.mocked(runtime.setExecutionSettings!).mockImplementationOnce(async (_id, _settings, persist) => {
      const unchanged = runtime.getSession(id)!;
      await persist?.(unchanged);
      return unchanged;
    });
    vi.mocked(outbound.sendText).mockClear();
    if (entry === "cli") await expect(controller.controlTaskSettings(id, "provider", "azure")).rejects.toThrow("Provider 未生效");
    else {
      await controller.onCardAction({ actionId: "switch", contextKey: "chat_id:c1", messageId: "om_provider",
        value: { action: "settings_provider_select", sessionId: id, contextKey: "chat_id:c1", provider: "azure" } });
      expect(JSON.stringify(vi.mocked(outbound.sendText).mock.calls)).toContain("Provider 未生效");
      expect(JSON.stringify(vi.mocked(outbound.updateInteractiveCard).mock.calls)).not.toContain("Provider 已切换");
    }
    expect(store.getSession(id)).toEqual(original);
    expect(config.agents.codex?.defaults).toEqual(defaults);
    expect(persistAgentExecutionDefaults).not.toHaveBeenCalled();
  });

  test("can change task settings without writing a read-only Agent config", async () => {
    const { controller, runtime, store, config, presenter, persistAgentExecutionDefaults } = fixture();
    await controller.onMessage(message("/new"));
    const id = store.getUserContext("chat_id:c1")!.currentSessionId!;
    const original = store.getSession(id)!;
    const defaults = config.agents.codex?.defaults;
    vi.mocked(presenter.updateSessionModel).mockClear();
    persistAgentExecutionDefaults.mockImplementation(() => { throw new Error("config is read-only"); });
    await controller.controlTaskSettings(id, "provider", "azure");
    expect(store.getSession(id)).toMatchObject({ remoteSessionId: original.remoteSessionId, modelProvider: "azure" });
    expect(runtime.getSession(id)?.modelProvider).toBe("azure");
    expect(config.agents.codex?.defaults).toEqual(defaults);
    expect(persistAgentExecutionDefaults).not.toHaveBeenCalled();
    expect(presenter.updateSessionModel).toHaveBeenCalledWith(id, original.model, "azure", original.reasoningEffort);
  });

  test.each(["model-card", "model-cli", "provider-card", "provider-cli"])(
    "persists the execution model, Provider and reasoning effort after %s changes",
    async (entry) => {
      const { controller, runtime, store, presenter, outbound } = fixture();
      const actualPresenter = new FeishuTurnPresenter(outbound, store, undefined, { criticalGapMs: 0 });
      vi.mocked(presenter.registerSession).mockImplementation(actualPresenter.registerSession.bind(actualPresenter));
      vi.mocked(presenter.updateSessionModel).mockImplementation(actualPresenter.updateSessionModel.bind(actualPresenter));
      vi.mocked(presenter.startPendingTurn).mockImplementation(actualPresenter.startPendingTurn.bind(actualPresenter));
      vi.mocked(presenter.onEvent).mockImplementation(actualPresenter.onEvent.bind(actualPresenter));
      await controller.onMessage(message("/new"));
      const id = store.getUserContext("chat_id:c1")!.currentSessionId!;
      expect(runtime.getSession(id)?.model).toBe("gpt-test");
      vi.mocked(presenter.updateSessionModel).mockClear();
      const listModels = vi.mocked(runtime.listModels).getMockImplementation()!;
      vi.mocked(runtime.listModels).mockImplementation(async (provider, model) => {
        const models = await listModels(provider, model);
        return provider === "azure" ? models.filter((candidate) => candidate.id === "gpt-next") : models;
      });
      if (entry.endsWith("-cli")) {
        await controller.controlTaskSettings(id, entry.startsWith("model") ? "model" : "provider", entry.startsWith("model") ? "gpt-next" : "azure");
      } else {
        await controller.onMessage(message(entry.startsWith("model") ? "/model" : "/provider"));
        await controller.onCardAction({
          actionId: entry, contextKey: "chat_id:c1", messageId: "settings",
          value: entry.startsWith("model")
            ? { action: "settings_model_select", sessionId: id, model: "gpt-next" }
            : { action: "settings_provider_select", sessionId: id, provider: "azure" },
        });
      }
      const modelProvider = entry.startsWith("provider") ? "azure" : runtime.getSession(id)?.modelProvider;
      expect(presenter.updateSessionModel).toHaveBeenLastCalledWith(id, "gpt-next", modelProvider, "medium");
      await controller.onMessage(message("run with the selected model"));
      await vi.waitFor(() => expect(store.getTurnSnapshot("turn_1")).toMatchObject({ model: "gpt-next", modelProvider, reasoningEffort: "medium" }));
      expect(runtime.getSession(id)?.model).toBe("gpt-next");
      await actualPresenter.onEvent({ type: "turn_completed", sessionId: id, turnId: "turn_1", finalResponse: "done" });
      expect(store.getTurnSnapshot("turn_1")).toMatchObject({ model: "gpt-next", modelProvider, reasoningEffort: "medium", status: "completed" });
    },
  );

  test("refreshes a loaded task's model before preparing its next turn", async () => {
    const { controller, runtime, store, presenter } = fixture();
    await controller.onMessage(message("/new"));
    const id = store.getUserContext("chat_id:c1")!.currentSessionId!;
    runtime.getSession(id)!.model = "gpt-next";
    runtime.getSession(id)!.modelProvider = "azure";
    runtime.getSession(id)!.reasoningEffort = "xhigh";
    vi.mocked(presenter.updateSessionModel).mockClear();
    vi.mocked(presenter.startPendingTurn).mockClear();
    await controller.onMessage(message("use current runtime settings"));
    expect(presenter.updateSessionModel).toHaveBeenLastCalledWith(id, "gpt-next", "azure", "xhigh");
    expect(vi.mocked(presenter.updateSessionModel).mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(presenter.startPendingTurn).mock.invocationCallOrder[0]!);
  });

  test("shows discovery failures when switching Provider and clears warnings on recovery", async () => {
    const { controller, runtime, outbound, store } = fixture();
    await controller.onMessage(message("/new"));
    const sessionId = store.getUserContext("chat_id:c1")!.currentSessionId!;
    const warning = "无法连接 Provider azure 的模型列表，服务可用性未确认。";
    runtime.listModelsWithStatus = vi.fn(async () => ({ models: await runtime.listModels(), warning }));
    await controller.onCardAction({
      actionId: "switch-with-warning", contextKey: "chat_id:c1", messageId: "settings",
      value: { action: "settings_provider_select", sessionId, provider: "azure" },
    });
    const card = vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)?.[1];
    expect(card).toMatchObject({ header: { template: "orange" } });
    expect(JSON.stringify(card)).toContain(warning);
    expect(JSON.stringify(card)).toContain("Provider 已切换");
    expect(store.getSession(sessionId)?.modelProvider).toBe("azure");
    await controller.onMessage(message("/model"));
    expect(JSON.stringify(vi.mocked(outbound.sendInteractiveCard).mock.calls.at(-1)?.[1])).toContain(warning);
    runtime.listModelsWithStatus = vi.fn(async () => ({ models: await runtime.listModels() }));
    await controller.onMessage({ ...message("/model"), messageId: "models-recovered" });
    const recovered = vi.mocked(outbound.sendInteractiveCard).mock.calls.at(-1)?.[1];
    expect(recovered).toMatchObject({ header: { template: "blue" } });
    expect(JSON.stringify(recovered)).not.toContain(warning);
  });

  test("switches Provider, Model, Thinking, and Permission through one tabbed card", async () => {
    const { controller, runtime, outbound, store, config, persistAgentExecutionDefaults } = fixture();
    await controller.onMessage(message("/new"));
    const sessionId = store.getUserContext("chat_id:c1")!.currentSessionId!;

    await controller.onMessage(message("/provider"));
    let card = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    let serialized = JSON.stringify(card);
    expect(serialized).toContain('"tag":"markdown","content":"Provider"');
    expect(serialized).toContain('"action":"settings_provider_select"');
    expect(serialized).toContain("azure");

    await controller.onCardAction({
      actionId: "provider-azure",
      contextKey: "chat_id:c1",
      messageId: "om_provider",
      value: {
        action: "settings_provider_select",
        sessionId,
        contextKey: "chat_id:c1",
        provider: "azure",
      },
    });
    card = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    serialized = JSON.stringify(card);
    expect(runtime.setExecutionSettings).toHaveBeenLastCalledWith(sessionId, {
      modelProvider: "azure",
      model: "gpt-test",
      reasoningEffort: "high",
      permissionMode: "auto",
    }, expect.any(Function));
    expect(serialized).toContain("Provider 已切换为 `azure`");

    await controller.onCardAction({
      actionId: "open-model-tab",
      contextKey: "chat_id:c1",
      messageId: "om_provider",
      value: {
        action: "settings_tab_open",
        sessionId,
        contextKey: "chat_id:c1",
        tab: "model",
      },
    });
    card = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    serialized = JSON.stringify(card);
    expect(serialized).toContain('"tag":"markdown","content":"Model"');
    expect(serialized).toContain('"action":"settings_model_select"');

    await controller.onCardAction({
      actionId: "model-next",
      contextKey: "chat_id:c1",
      messageId: "om_provider",
      value: {
        action: "settings_model_select",
        sessionId,
        contextKey: "chat_id:c1",
        model: "gpt-next",
      },
    });
    expect(runtime.setModel).toHaveBeenLastCalledWith(sessionId, "gpt-next", undefined);
    expect(runtime.setReasoningEffort).toHaveBeenLastCalledWith(sessionId, "medium");

    await controller.onCardAction({
      actionId: "open-thinking-tab",
      contextKey: "chat_id:c1",
      messageId: "om_provider",
      value: {
        action: "settings_tab_open",
        sessionId,
        contextKey: "chat_id:c1",
        tab: "thinking",
      },
    });
    card = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    serialized = JSON.stringify(card);
    expect(serialized).toContain('"tag":"markdown","content":"Thinking"');
    expect(serialized).toContain('"action":"settings_thinking_select"');

    await controller.onCardAction({
      actionId: "thinking-xhigh",
      contextKey: "chat_id:c1",
      messageId: "om_provider",
      value: {
        action: "settings_thinking_select",
        sessionId,
        contextKey: "chat_id:c1",
        model: "gpt-next",
        effort: "xhigh",
      },
    });
    expect(runtime.setReasoningEffort).toHaveBeenLastCalledWith(sessionId, "xhigh");

    await controller.onCardAction({
      actionId: "open-permission-tab",
      contextKey: "chat_id:c1",
      messageId: "om_provider",
      value: {
        action: "settings_tab_open",
        sessionId,
        contextKey: "chat_id:c1",
        tab: "permission",
      },
    });
    card = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    serialized = JSON.stringify(card);
    expect(serialized).toContain('"tag":"markdown","content":"Permission"');
    expect(serialized).toContain('"action":"settings_permission_select"');

    await controller.onCardAction({
      actionId: "permission-confirm",
      contextKey: "chat_id:c1",
      messageId: "om_provider",
      value: {
        action: "settings_permission_select",
        sessionId,
        contextKey: "chat_id:c1",
        permissionMode: "confirm",
      },
    });
    expect(runtime.setPermissionMode).toHaveBeenLastCalledWith(sessionId, "confirm");
    expect(store.getSession(sessionId)).toMatchObject({
      modelProvider: "azure",
      model: "gpt-next",
      reasoningEffort: "xhigh",
      permissionMode: "confirm",
    });
    expect(persistAgentExecutionDefaults).not.toHaveBeenCalled();
    expect(config.agents.codex!.defaults).toBeUndefined();
    card = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    expect(JSON.stringify(card)).toContain("已切换为执行前确认模式");
  });

  test("switches the model from the unified card and keeps the Model tab active", async () => {
    const { controller, runtime, outbound, store } = fixture();
    await controller.onMessage(message("/new"));
    const sessionId = store.getUserContext("chat_id:c1")!.currentSessionId!;

    await controller.onCardAction({
      actionId: "select-model-next",
      contextKey: "chat_id:c1",
      messageId: "om_model",
      value: {
        action: "settings_model_select",
        sessionId,
        contextKey: "chat_id:c1",
        model: "gpt-next",
      },
    });

    expect(runtime.setModel).toHaveBeenCalledWith(sessionId, "gpt-next", undefined);
    expect(runtime.setReasoningEffort).toHaveBeenCalledWith(sessionId, "medium");
    expect(store.getSession(sessionId)).toMatchObject({
      model: "gpt-next",
      reasoningEffort: "medium",
    });
    expect(outbound.updateInteractiveCard).toHaveBeenCalledWith("om_model", expect.any(Object));
    const updated = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    const serialized = JSON.stringify(updated);
    expect(serialized).toContain("运行设置");
    expect(serialized).toContain('"tag":"markdown","content":"Model"');
    expect(serialized).toContain("模型已切换为 `gpt-next`");
    expect(serialized).toContain("gpt-next");
    expect(serialized).toContain("medium");
    expect(serialized).toContain("✅ 当前");
    expect(serialized).toContain("<font color='blue'>Switch</font>");
    expect(serialized).toContain('"action":"settings_tab_open"');
    expect(serialized).toContain('"action":"settings_model_select"');
    expect(serialized).not.toContain('"action":"settings_thinking_select"');
    const bodyElements = (updated as { body?: { elements?: Array<Record<string, unknown>> } })?.body?.elements ?? [];
    expect(bodyElements[1]).toMatchObject({ tag: "column_set", flex_mode: "none" });
  });

  test("switches reasoning from the Thinking tab and updates it in place", async () => {
    const { controller, runtime, outbound, store } = fixture();
    await controller.onMessage(message("/new"));
    const sessionId = store.getUserContext("chat_id:c1")!.currentSessionId!;
    await controller.onCardAction({
      actionId: "select-model-next-first",
      contextKey: "chat_id:c1",
      messageId: "om_model",
      value: {
        action: "settings_model_select",
        sessionId,
        contextKey: "chat_id:c1",
        model: "gpt-next",
      },
    });
    (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mockClear();

    await controller.onCardAction({
      actionId: "select-reasoning-xhigh",
      contextKey: "chat_id:c1",
      messageId: "om_model",
      value: {
        action: "settings_thinking_select",
        sessionId,
        contextKey: "chat_id:c1",
        model: "gpt-next",
        effort: "xhigh",
      },
    });

    expect(runtime.setReasoningEffort).toHaveBeenLastCalledWith(sessionId, "xhigh");
    expect(store.getSession(sessionId)).toMatchObject({ reasoningEffort: "xhigh" });
    expect(outbound.updateInteractiveCard).toHaveBeenCalledWith("om_model", expect.any(Object));
    const updated = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    const serialized = JSON.stringify(updated);
    expect(serialized).toContain("思考强度已切换为 `xhigh`");
    expect(serialized).toContain("只影响当前任务");
    expect(serialized).toContain('"tag":"markdown","content":"Thinking"');
    expect(serialized).toContain("✅ 当前");
    expect(serialized).toContain('"effort":"medium"');
  });

  test("switches tabs in place without changing execution settings", async () => {
    const { controller, outbound, store } = fixture();
    await controller.onMessage(message("/new"));
    const sessionId = store.getUserContext("chat_id:c1")!.currentSessionId!;

    await controller.onCardAction({
      actionId: "return-to-models",
      contextKey: "chat_id:c1",
      messageId: "om_model",
      value: {
        action: "settings_tab_open",
        sessionId,
        contextKey: "chat_id:c1",
        tab: "model",
      },
    });

    expect(outbound.updateInteractiveCard).toHaveBeenCalledWith("om_model", expect.any(Object));
    const updated = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    const serialized = JSON.stringify(updated);
    expect(serialized).toContain('"tag":"markdown","content":"Model"');
    expect(serialized).toContain('"action":"settings_model_select"');
    expect(serialized).not.toContain('"action":"settings_thinking_select"');
  });

  test("opens the unified settings card on Thinking and changes effort through its callback", async () => {
    const { controller, runtime, outbound, store } = fixture();
    await controller.onMessage(message("/new"));
    const sessionId = store.getUserContext("chat_id:c1")!.currentSessionId!;

    await controller.onMessage(message("/thinking"));
    expect(outbound.sendInteractiveCard).toHaveBeenCalled();
    const card = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    const serialized = JSON.stringify(card);
    expect(serialized).toContain('"tag":"markdown","content":"Thinking"');
    expect(serialized).toContain("high");
    expect(serialized).toContain("low");
    expect(serialized).not.toContain("Fast");
    expect(serialized).not.toContain("Deep");
    expect(serialized).toContain('"action":"settings_thinking_select"');

    await controller.onCardAction({
      actionId: "thinking-low",
      contextKey: "chat_id:c1",
      messageId: "om_settings",
      value: {
        action: "settings_thinking_select",
        sessionId,
        contextKey: "chat_id:c1",
        model: "gpt-test",
        effort: "low",
      },
    });
    expect(runtime.setReasoningEffort).toHaveBeenCalledWith(sessionId, "low");
    expect(store.listSessions("chat_id:c1")[0]).toMatchObject({ reasoningEffort: "low" });
  });

  test("opens the unified settings card on the Permission tab", async () => {
    const { controller, outbound } = fixture();
    await controller.onMessage(message("/new"));

    await controller.onMessage(message("/permissions"));

    const card = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    const serialized = JSON.stringify(card);
    expect(serialized).toContain('"tag":"markdown","content":"Permission"');
    expect(serialized).toContain('"action":"settings_permission_select"');
    expect(serialized).toContain("执行前确认");
  });

  test("rejects unsupported reasoning efforts without changing state", async () => {
    const { controller, runtime, outbound, store } = fixture();
    await controller.onMessage(message("/new"));

    const sessionId = store.getUserContext("chat_id:c1")!.currentSessionId!;
    await controller.onCardAction({
      actionId: "thinking-extreme",
      contextKey: "chat_id:c1",
      messageId: "om_settings",
      value: {
        action: "settings_thinking_select",
        sessionId,
        contextKey: "chat_id:c1",
        model: "gpt-test",
        effort: "extreme",
      },
    });

    expect(runtime.setReasoningEffort).not.toHaveBeenCalled();
    expect(store.listSessions("chat_id:c1")[0]).toMatchObject({ reasoningEffort: "high" });
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:c1",
      expect.stringContaining("支持的强度：low、high"),
    );
  });

  test("retains compatible effort and falls back for an incompatible model", async () => {
    const { controller, runtime, outbound, store } = fixture();
    await controller.onMessage(message("/new"));
    const sessionId = store.getUserContext("chat_id:c1")!.currentSessionId!;

    await controller.onCardAction({
      actionId: "model-current",
      contextKey: "chat_id:c1",
      messageId: "om_settings",
      value: {
        action: "settings_model_select",
        sessionId,
        contextKey: "chat_id:c1",
        model: "gpt-test",
      },
    });
    expect(runtime.setReasoningEffort).not.toHaveBeenCalled();

    await controller.onCardAction({
      actionId: "model-next",
      contextKey: "chat_id:c1",
      messageId: "om_settings",
      value: {
        action: "settings_model_select",
        sessionId,
        contextKey: "chat_id:c1",
        model: "gpt-next",
      },
    });
    expect(runtime.setModel).toHaveBeenCalledWith(expect.any(String), "gpt-next", undefined);
    expect(runtime.setReasoningEffort).toHaveBeenCalledWith(expect.any(String), "medium");
    expect(store.listSessions("chat_id:c1")[0]).toMatchObject({
      model: "gpt-next",
      reasoningEffort: "medium",
    });
    const card = (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    expect(JSON.stringify(card)).toContain("思考强度已自动调整为 medium");
  });

  test("rejects an unknown model without changing runtime state", async () => {
    const { controller, runtime, outbound, store } = fixture();
    await controller.onMessage(message("/new"));
    const sessionId = store.getUserContext("chat_id:c1")!.currentSessionId!;

    await controller.onCardAction({
      actionId: "model-missing",
      contextKey: "chat_id:c1",
      messageId: "om_settings",
      value: {
        action: "settings_model_select",
        sessionId,
        contextKey: "chat_id:c1",
        model: "missing-model",
      },
    });

    expect(runtime.setModel).not.toHaveBeenCalled();
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:c1",
      expect.stringContaining("未知模型：missing-model"),
    );
  });

  test("shows a rich status summary for the current task", async () => {
    const { controller, outbound, remoteSessions, store } = fixture();
    await controller.onMessage(message("inspect this repo"));
    Object.assign(remoteSessions[0]!, {
      createdAt: 1_776_272_400,
      updatedAt: 1_776_272_460,
      recencyAt: 1_785_000_000,
    });
    const cardsBeforeStatus = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.length;

    await controller.onMessage(message("/status"));

    const task = store.listSessions("chat_id:c1")[0]!;
    const live = await controller.controlGetTaskStatus(task.localSessionId);
    expect(live.session.createdAt).toBe(new Date(1_776_272_400_000).toISOString());
    expect(live.session.updatedAt).toBe(new Date(1_785_000_000_000).toISOString());
    expect(outbound.sendInteractiveCard).toHaveBeenCalledTimes(cardsBeforeStatus + 1);
    const card = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    const serialized = JSON.stringify(card);
    expect(card).toMatchObject({ header: { title: { content: "Agent 状态" } } });
    expect(serialized).toContain("当前任务");
    expect(serialized).toContain("**标题**：`inspect this repo`");
    expect(serialized).toContain("**工作目录**：");
    expect(serialized).toContain("**Provider / 模型 / 思考强度**：`openai` / `gpt-test` / `high`");
    expect(serialized).toContain("**状态 / 最近结果**：执行中 / 执行中");
    expect(serialized).toContain("**权限 / 任务范围**：自动执行 / 未指定项目");
    expect(serialized).toContain("**Agent**：`Codex`");
    expect(serialized).not.toContain("Agent / 运行时");
    expect(serialized).toContain("**App Server 任务 ID**：`thr_1`");
    expect(serialized).toContain("**创建时间 / 最近活动**：");
    expect(serialized).not.toContain("**创建 / 更新**：");
    expect(serialized).toContain("Agent Bot");
    expect(serialized).toContain("**默认 Agent / 保活**：`codex` / 已启用");
    expect(serialized).not.toContain("任务统计");
    expect(serialized).not.toContain("###");
  });

  test("shows the remote active turn for the current externally executing task", async () => {
    const { controller, outbound, remoteSessions, store } = fixture();
    remoteSessions.push({
      id: "external_current_status",
      title: "External current task",
      cwd: "D:\\work\\external-status",
      source: "cli",
      status: "idle",
      lastTurnId: "turn_old",
      lastTurnStatus: "completed",
    });
    await controller.onMessage(message("/switch external_current_status"));
    const current = store.listSessions("chat_id:c1").find(
      (session) => session.remoteSessionId === "external_current_status",
    )!;
    store.saveTurnSnapshot("turn_old", current.localSessionId, {
      sessionId: current.localSessionId,
      turnId: "turn_old",
      status: "completed",
      startedAt: 1,
      plan: [],
      activities: [{
        kind: "tool",
        id: "stale_tool",
        tool: { id: "stale_tool", title: "stale local tool", kind: "command", status: "completed" },
      }],
      completedTools: [],
      failedTools: [],
      fileSummary: [],
      finalResponse: "stale local result",
    });
    Object.assign(remoteSessions.find((remote) => remote.id === "external_current_status")!, {
      status: "active",
      lastTurnId: "turn_external_active",
      lastTurnStatus: "inProgress",
      lastActivity: "Running external integration tests",
      finalResponse: undefined,
    });

    await controller.onMessage(message("/status"));

    const card = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    const serialized = JSON.stringify(card);
    expect(serialized).toContain("**状态 / 最近结果**：外部执行中 / 执行中");
    expect(serialized).toContain("**当前执行 / 排队消息**：`turn_external_active` / 0 条");
    expect(serialized).toContain("**回合 ID**：turn_external_active");
    expect(serialized).toContain("Running external integration tests");
    expect(serialized).toContain("任务仍在执行，尚无最终结果");
    expect(serialized).not.toContain("turn_old");
    expect(serialized).not.toContain("stale local tool");
    expect(serialized).not.toContain("stale local result");
  });

  test("shows the latest externally completed turn instead of a stale local snapshot", async () => {
    const { controller, outbound, remoteSessions, store } = fixture();
    remoteSessions.push({
      id: "external_completed_status",
      title: "External completed task",
      cwd: "D:\\work\\external-completed",
      source: "cli",
      status: "idle",
      lastTurnId: "turn_local_old",
      lastTurnStatus: "completed",
    });
    await controller.onMessage(message("/switch external_completed_status"));
    const current = store.listSessions("chat_id:c1").find(
      (session) => session.remoteSessionId === "external_completed_status",
    )!;
    store.updateRuntimeSession(current.localSessionId, {
      lastTurnId: "turn_local_old",
      lastTurnStatus: "completed",
    });
    store.saveTurnSnapshot("turn_local_old", current.localSessionId, {
      sessionId: current.localSessionId,
      turnId: "turn_local_old",
      status: "completed",
      startedAt: 1,
      plan: [],
      activities: [{ kind: "reasoning", id: "old_reasoning", text: "stale local step" }],
      completedTools: [],
      failedTools: [],
      fileSummary: [],
      finalResponse: "stale local result",
    });
    Object.assign(remoteSessions.find((remote) => remote.id === "external_completed_status")!, {
      status: "idle",
      lastTurnId: "turn_external_latest",
      lastTurnStatus: "completed",
      lastActivity: "Latest external step",
      finalResponse: "latest external result",
      lastTurnToolCount: 7,
      lastTurnCompletedToolCount: 7,
      lastTurnFailedToolCount: 0,
      lastTurnRunningToolCount: 0,
      updatedAt: 1_785_000_000,
    });

    const live = await controller.controlGetTaskStatus(current.localSessionId);
    expect(live.session).toMatchObject({
      lastTurnId: "turn_external_latest",
      lastTurnStatus: "completed",
      status: "ready",
    });
    expect(live.snapshot).toBeUndefined();
    expect(live.remote?.finalResponse).toBe("latest external result");

    await controller.onMessage(message("/status"));

    const card = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    const serialized = JSON.stringify(card);
    expect(serialized).toContain("**回合 ID**：turn_external_latest");
    expect(serialized).toContain("Latest external step");
    expect(serialized).toContain("**工具执行**：完成 7，失败 0");
    expect(serialized).toContain("latest external result");
    expect(serialized).not.toContain("turn_local_old");
    expect(serialized).not.toContain("stale local step");
    expect(serialized).not.toContain("stale local result");
  });

  test("shows execution step and final result for a specified local task without switching", async () => {
    const { controller, outbound, store, sessions, remoteSessions } = fixture();
    await controller.onMessage(message("inspect this repo"));
    const task = store.listSessions("chat_id:c1")[0]!;
    sessions.get(task.localSessionId)!.activeTurnId = undefined;
    store.updateSession(task.localSessionId, { status: "ready" });
    store.updateRuntimeSession(task.localSessionId, { lastTurnId: "turn_1", lastTurnStatus: "completed" });
    Object.assign(remoteSessions.find((remote) => remote.id === task.remoteSessionId)!, {
      status: "idle",
      lastTurnId: "turn_1",
      lastTurnStatus: "completed",
      lastTurnToolCount: 37,
      lastTurnCompletedToolCount: 35,
      lastTurnFailedToolCount: 2,
      lastTurnRunningToolCount: 0,
    });
    store.saveTurnSnapshot("turn_1", task.localSessionId, {
      sessionId: task.localSessionId,
      turnId: "turn_1",
      taskTitle: "inspect this repo",
      status: "completed",
      startedAt: 1_000,
      completedAt: 3_500,
      durationMs: 2_500,
      assistantText: "",
      plan: [],
      activities: [
        { kind: "tool", id: "tool_1", tool: { id: "tool_1", title: "npm test", kind: "command", status: "completed" } },
        { kind: "reasoning", id: "reasoning_1", text: "整理测试结果" },
      ],
      completedTools: [{ id: "tool_1", title: "npm test", kind: "command", status: "completed" }],
      failedTools: [],
      fileSummary: [],
      finalResponse: "全部检查完成，测试通过。",
    });

    await controller.onMessage(message(`/status ${task.localSessionId}`));

    const card = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    const serialized = JSON.stringify(card);
    expect(card).toMatchObject({ header: { title: { content: "Agent 状态：inspect this repo" } } });
    expect(serialized).toContain("指定任务");
    expect(serialized).toContain("执行详情");
    expect(serialized).toContain("**当前 / 最后步骤**：整理测试结果");
    expect(serialized).toContain("**工具执行**：完成 35，失败 2");
    expect(serialized).toContain("**耗时**：2.5s");
    expect(serialized).toContain("最终结果");
    expect(serialized).toContain("全部检查完成，测试通过。");
    expect(store.getOrCreateUserContext("chat_id:c1", "codex").currentSessionId).toBe(task.localSessionId);
  });

  test.each(["local", "external"] as const)("preserves %s task image Markdown for shared outbound processing without taking over", async (kind) => {
    const { controller, outbound, remoteSessions, runtime, store, sessions } = fixture();
    let target = "external_images";
    if (kind === "local") {
      await controller.onMessage(message("/new image status"));
      const local = store.listSessions("chat_id:c1")[0]!;
      target = local.remoteSessionId!;
      sessions.get(local.localSessionId)!.activeTurnId = undefined;
    }
    const remote: RemoteSessionSummary = {
      id: target, title: "Screenshot task", cwd: "D:\\work\\desktop", source: "vscode", status: "idle",
      lastTurnId: "image_turn", lastTurnStatus: "completed", finalResponse: "![截图](C:/outputs/result.jpg)",
      lastActivity: "![步骤截图](C:/outputs/step.jpg)",
    };
    const index = remoteSessions.findIndex((item) => item.id === target);
    if (index < 0) remoteSessions.push(remote); else remoteSessions[index] = remote;
    vi.mocked(runtime.resumeSession).mockClear();
    await controller.onMessage(message(`/status ${target}`));
    const card = vi.mocked(outbound.sendInteractiveCard).mock.calls.at(-1)?.[1] as { body: { elements: Array<Record<string, unknown>> } };
    expect(card.body.elements).toContainEqual(expect.objectContaining({
      tag: "markdown", content: expect.stringContaining("![截图](C:/outputs/result.jpg)"),
    }));
    expect(card.body.elements.find((element) => element.element_id === "status_execution_details")).toMatchObject({
      elements: [expect.objectContaining({ tag: "markdown", content: expect.stringContaining("![步骤截图](C:/outputs/step.jpg)") })],
    });
    expect(JSON.stringify(card)).not.toContain("__acp_local_markdown_images");
    expect(runtime.startTurn).not.toHaveBeenCalled();
    expect(runtime.resumeSession).not.toHaveBeenCalled();
    if (kind === "external") expect(store.findSessionByRemoteSessionId(target)).toBeUndefined();
  });

  test("reads detailed status for any Codex task without switching to it", async () => {
    const { controller, outbound, remoteSessions, runtime, store } = fixture();
    remoteSessions.push({
      id: "external_status",
      title: "Desktop build",
      cwd: "D:\\work\\desktop",
      source: "vscode",
      status: "active",
      createdAt: 1_776_272_400,
      updatedAt: 1_776_272_460,
      recencyAt: 1_785_000_000,
      lastTurnId: "turn_external",
      lastTurnStatus: "inProgress",
      lastActivity: "Running the integration tests",
    });

    await controller.onMessage(message("/status external_status"));

    const card = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    const serialized = JSON.stringify(card);
    expect(serialized).toContain("🟢 外部执行中");
    expect(serialized).toContain("Running the integration tests");
    expect(serialized).toContain("**状态 / 当前任务**：🟢 外部执行中 / 未切换");
    expect(serialized).toContain("**创建时间 / 最近活动**：");
    expect(serialized).not.toContain("时间未知");
    expect(serialized).not.toContain("**来源**");
    expect(serialized).toContain("任务仍在执行，尚无最终结果");
    expect(runtime.resumeSession).not.toHaveBeenCalled();
    expect(store.findSessionByRemoteSessionId("external_status")).toBeUndefined();
  });

  test("reads task status by the one-based order from the last sessions list", async () => {
    const { controller, outbound, remoteSessions, store } = fixture();
    await controller.onMessage(message("/new"));
    const currentSessionId = store.getOrCreateUserContext("chat_id:c1", "codex").currentSessionId;
    remoteSessions.push({
      id: "status_second",
      title: "Second status task",
      cwd: "D:\\work\\status-second",
      source: "vscode",
      status: "idle",
      lastTurnId: "turn_status_second",
      lastTurnStatus: "completed",
      lastActivity: "Finished the second task",
      finalResponse: "Second task result",
      updatedAt: Date.now(),
    });

    await controller.onMessage(message("/sessions"));
    await controller.onMessage(message("/status 2"));

    const card = (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1];
    const serialized = JSON.stringify(card);
    expect(card).toMatchObject({ header: { title: { content: "Agent 状态：Second status task" } } });
    expect(serialized).toContain("Second task result");
    expect(store.getOrCreateUserContext("chat_id:c1", "codex").currentSessionId).toBe(currentSessionId);
  });

  test("opens the current local task in Workspace and uses home in an unbound topic", async () => {
    const { controller, outbound, runtime, store, workspaceUrl } = fixture();
    const contextKey = "chat_id:c1";
    store.getOrCreateUserContext(contextKey, "codex");
    store.createSession({ localSessionId: "workspace-project", contextKey, agentName: "codex", cwd: process.cwd(), status: "ready" });
    store.updateRuntimeSession("workspace-project", { remoteSessionId: "remote-thread" });
    store.setCurrentSession(contextKey, "workspace-project");

    await controller.onMessage(message("/workspace"));
    const topic = threadMessage("c1", "p2p", "workspace-topic", "root", "/workspace");
    await controller.onMessage(topic);

    expect(workspaceUrl.mock.calls).toEqual([[process.cwd(), "workspace-project"], [undefined, undefined]]);
    const [projectContext, projectCard] = vi.mocked(outbound.sendInteractiveCard).mock.calls[0]!;
    const [topicContext, replyTarget, homeCard] = vi.mocked(outbound.replyInteractiveCard!).mock.calls[0]!;
    expect(projectContext).toBe(contextKey);
    expect(topicContext).toBe(topic.contextKey);
    expect(replyTarget).toMatchObject({ messageId: topic.messageId, replyInThread: true });
    expect(JSON.stringify(projectCard)).toContain('"default_url":"https://viewer.example/workspace?task=workspace-project"');
    expect(JSON.stringify(homeCard)).toContain('"default_url":"https://viewer.example/workspace"');
    expect(runtime.createSession).not.toHaveBeenCalled();
    expect(runtime.startTurn).not.toHaveBeenCalled();
  });

  test("sends both help cards in order to the same topic without running commands", async () => {
    const { controller, outbound, runtime } = fixture();
    const contextKey = `chat_id:oc_${"a".repeat(32)}:thread_id:omt_${"b".repeat(32)}`;
    await controller.onMessage({ ...message("/help"), contextKey });
    expect(vi.mocked(outbound.sendInteractiveCard).mock.calls).toMatchObject([
      [contextKey, { header: { title: { content: "Agent Bot 使用帮助 · 1/2" } } }],
      [contextKey, { header: { title: { content: "Agent Bot 使用帮助 · 2/2" } } }],
    ]);
    expect(outbound.updateInteractiveCard).not.toHaveBeenCalled();
    expect(outbound.sendText).not.toHaveBeenCalled();
    expect(runtime.createSession).not.toHaveBeenCalled();
    expect(runtime.startTurn).not.toHaveBeenCalled();
  });

  test("only falls back to text for missing sections when the second help card fails", async () => {
    const { controller, outbound } = fixture();
    vi.mocked(outbound.sendInteractiveCard).mockResolvedValueOnce("om_first").mockRejectedValueOnce(new Error("card rejected"));
    await controller.onMessage(message("/help"));
    expect(outbound.sendInteractiveCard).toHaveBeenCalledTimes(2);
    expect(outbound.sendText).toHaveBeenCalledOnce();
    const text = vi.mocked(outbound.sendText).mock.calls[0]![1];
    expect(text).toContain("/schedule");
    expect(text).not.toContain("/sessions");
    expect(text).not.toContain("/file");
  });

  test("falls back to plain text when the help card cannot be sent", async () => {
    const { controller, outbound, logger } = fixture();
    const cardError = Object.assign(new Error("card rejected"), { code: 200621 });
    (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mockRejectedValueOnce(cardError);

    await controller.onMessage(message("/help"));

    expect(outbound.sendText).toHaveBeenCalledOnce();
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:c1",
      expect.stringContaining("Agent Bot 使用帮助\n"),
    );
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:c1",
      expect.stringContaining("/file <文件路径>"),
    );
    const fallback = vi.mocked(outbound.sendText).mock.calls[0]![1];
    expect(fallback).toContain("新建 /new　任务列表 /sessions　工作台 /workspace");
    expect(fallback).not.toContain("--agent");
    expect(fallback.length).toBeLessThan(600);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ error: cardError, command: "help", phase: "help_card_send" }),
      "Failed to send the help card; falling back to plain text.",
    );
  });

  test("records a secondary failure when neither help response can be delivered", async () => {
    const { controller, outbound, logger } = fixture();
    (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("card rejected"));
    (outbound.sendText as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("message delivery failed"));

    await controller.onMessage(message("/help"));

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        error: expect.objectContaining({ message: "message delivery failed" }),
        originalError: expect.objectContaining({
          name: "AggregateError",
          message: "帮助卡片和纯文本帮助均发送失败。",
        }),
        command: "help",
        phase: "error_response_send",
      }),
      "Failed to deliver the request failure to the user.",
    );
  });

  test("executes only registered default commands from help-card callbacks", async () => {
    const { controller, outbound, shellCommandExecutor } = fixture();

    await controller.onCardAction({
      actionId: "help-sessions",
      contextKey: "chat_id:c1",
      messageId: "om_help",
      value: {
        action: "help_command",
        command: "/sessions",
        contextKey: "chat_id:c1",
      },
    });

    expect(outbound.sendInteractiveCard).toHaveBeenCalledWith(
      "chat_id:c1",
      expect.objectContaining({
        header: expect.objectContaining({
          title: expect.objectContaining({ content: "任务列表" }),
        }),
      }),
    );

    await controller.onCardAction({
      actionId: "help-required-shell",
      contextKey: "chat_id:c1",
      messageId: "om_help",
      value: {
        action: "help_command",
        command: "!",
        contextKey: "chat_id:c1",
      },
    });

    expect(shellCommandExecutor).not.toHaveBeenCalled();
    expect(outbound.sendText).toHaveBeenCalledWith(
      "chat_id:c1",
      "帮助卡片中的命令无效，请发送 /help 获取最新卡片。",
    );

    await controller.onCardAction({
      actionId: "help-required-file",
      contextKey: "chat_id:c1",
      messageId: "om_help",
      value: {
        action: "help_command",
        command: "/file",
        contextKey: "chat_id:c1",
      },
    });

    expect(outbound.sendText).toHaveBeenLastCalledWith(
      "chat_id:c1",
      "帮助卡片中的命令无效，请发送 /help 获取最新卡片。",
    );
  });
});

describe("task setting isolation", () => {
  const changes = [
    { setting: "provider", value: "azure", action: { action: "settings_provider_select", provider: "azure" }, expected: { modelProvider: "azure" } },
    { setting: "model", value: "gpt-next", action: { action: "settings_model_select", model: "gpt-next" }, expected: { model: "gpt-next", reasoningEffort: "medium" } },
    { setting: "thinking", value: "low", action: { action: "settings_thinking_select", model: "gpt-test", effort: "low" }, expected: { reasoningEffort: "low" } },
    { setting: "permissions", value: "confirm", action: { action: "settings_permission_select", permissionMode: "confirm" }, expected: { permissionMode: "confirm" } },
  ] as const;

  describe.each(["absent", "partial", "complete"] as const)("with %s Agent defaults", (defaultsKind) => {
    test.each(changes.flatMap((change) => ["cli", "card"].map((entry) => ({ ...change, entry }))))(
      "$entry $setting changes only the selected task, not unrelated tasks or config",
      async ({ setting, value, action, expected, entry }) => {
        const f = fixture();
        const defaults: AgentExecutionDefaults | undefined = defaultsKind === "absent" ? undefined : defaultsKind === "partial"
          ? { model: "gpt-test" }
          : { modelProvider: "openai", model: "gpt-test", reasoningEffort: "high", permissionMode: "auto" as const };
        if (defaults) f.config.agents.codex!.defaults = Object.freeze(defaults);
        const originalConfig = structuredClone(f.config);
        await f.controller.onMessage({ ...message("/new Existing unrelated"), contextKey: "chat_id:other" });
        const otherId = f.store.getUserContext("chat_id:other")!.currentSessionId!;
        const otherRecord = f.store.getSession(otherId);
        const otherRuntime = { ...f.runtime.getSession(otherId)! };
        await f.controller.onMessage(message("/new Selected"));
        const id = f.store.getUserContext("chat_id:c1")!.currentSessionId!;
        f.store.updateRuntimeSession(id, { lastTurnId: "history", lastTurnStatus: "completed" });
        f.store.saveTurnSnapshot("history", id, { sessionId: id, turnId: "history", status: "completed", prompt: "Keep this history", startedAt: 1, completedAt: 2 }, "chat_id:c1");
        const original = f.store.getSession(id)!;
        const history = f.store.getTurnSnapshot("history");
        const binding = f.store.getUserContext("chat_id:c1");
        vi.mocked(f.runtime.createSession).mockClear();
        vi.mocked(f.outbound.sendText).mockClear();
        if (entry === "cli") await f.controller.controlTaskSettings(id, setting, value);
        else await f.controller.onCardAction({ actionId: "select-setting", contextKey: "chat_id:c1", messageId: "settings-card", value: { ...action, sessionId: id } });

        const identity = { localSessionId: id, remoteSessionId: original.remoteSessionId, lastTurnId: "history", lastTurnStatus: "completed" };
        expect(f.store.getSession(id)).toMatchObject({ ...identity, ...expected });
        expect(f.runtime.getSession(id)).toMatchObject(expected);
        expect(f.store.getTurnSnapshot("history")).toEqual(history);
        expect(f.store.getUserContext("chat_id:c1")).toEqual(binding);
        expect(f.runtime.createSession).not.toHaveBeenCalled();
        expect(f.runtime.forkSession).not.toHaveBeenCalled();
        expect(f.runtime.startTurn).not.toHaveBeenCalled();
        expect(f.runtime.cancelTurn).not.toHaveBeenCalled();
        expect(f.store.getSession(otherId)).toEqual(otherRecord);
        expect(f.runtime.getSession(otherId)).toEqual(otherRuntime);
        expect(f.persistAgentExecutionDefaults).not.toHaveBeenCalled();
        expect(f.config).toEqual(originalConfig);
        expect(f.config.agents.codex!.defaults).toBe(defaults);
        const notices = JSON.stringify(entry === "cli" ? vi.mocked(f.outbound.sendText).mock.calls : vi.mocked(f.outbound.updateInteractiveCard).mock.calls);
        expect(notices).toContain("只影响当前任务");
        expect(notices).not.toContain("Agent 的默认设置");

        f.sessions.delete(id);
        await f.controller.controlTaskSettings(id);
        expect(f.runtime.getSession(id)).toMatchObject({ ...identity, ...expected });
        await f.controller.onMessage({ ...message("/new Fresh unrelated"), contextKey: "chat_id:fresh" });
        expect(f.runtime.createSession).toHaveBeenLastCalledWith(expect.objectContaining({
          modelProvider: defaults?.modelProvider, model: defaults?.model, reasoningEffort: defaults?.reasoningEffort, permissionMode: defaults?.permissionMode ?? "auto",
        }));
        const freshId = f.store.getUserContext("chat_id:fresh")!.currentSessionId!;
        expect(f.store.getSession(freshId)).toMatchObject({ modelProvider: "openai", model: "gpt-test", reasoningEffort: "high", permissionMode: "auto" });
      },
    );
  });
  test.each(["new", "newgroup", "fork", "forkgroup"])("/%s still inherits changed task settings instead of configured defaults", async (command) => {
    const f = fixture();
    const defaults = { modelProvider: "openai", model: "gpt-test", reasoningEffort: "high", permissionMode: "auto" as const };
    f.config.agents.codex!.defaults = { ...defaults };
    await f.controller.onMessage(message(`/new --dir "${path.dirname(f.config.storage.sqlitePath)}"`));
    await f.controller.onMessage(message("source work"));
    const id = f.store.getUserContext("chat_id:c1")!.currentSessionId!;
    f.runtime.getSession(id)!.activeTurnId = undefined;
    Object.assign(f.remoteSessions[0]!, { status: "idle", lastTurnId: "turn_1", lastTurnStatus: "completed" });
    for (const listener of f.listeners) listener({ type: "turn_completed", sessionId: id, turnId: "turn_1", finalResponse: "source done" });
    await vi.waitFor(() => expect(f.store.getSession(id)?.lastTurnStatus).toBe("completed"));
    const history = f.store.getTurnSnapshot("turn_1");
    await f.controller.controlTaskSettings(id, "provider", "azure");
    await f.controller.controlTaskSettings(id, "model", "gpt-next");
    await f.controller.controlTaskSettings(id, "thinking", "xhigh");
    await f.controller.controlTaskSettings(id, "permissions", "confirm");
    const settings = { modelProvider: "azure", model: "gpt-next", reasoningEffort: "xhigh", permissionMode: "confirm" };
    expect(f.runtime.createSession).toHaveBeenCalledOnce();
    expect(f.runtime.forkSession).not.toHaveBeenCalled();
    const source = f.store.getSession(id)!;
    await f.controller.onMessage({ ...message(command === "fork" ? "/fork" : `/${command} Inherited`), userId: "ou_user" });
    const inheritedContext = command.endsWith("group") ? "chat_id:oc_new_group" : "chat_id:c1";
    const inheritedId = f.store.getUserContext(inheritedContext)!.currentSessionId!;
    expect(inheritedId).not.toBe(id);
    expect(f.store.getSession(inheritedId)).toMatchObject(settings);
    expect(command.startsWith("fork") ? f.runtime.forkSession : f.runtime.createSession).toHaveBeenLastCalledWith(expect.objectContaining({
      ...settings, cwd: source.cwd,
      ...(command.startsWith("fork") ? { remoteSessionId: source.remoteSessionId, lastTurnId: "turn_1" } : {}),
    }));
    expect(f.store.getSession(id)).toMatchObject({ remoteSessionId: source.remoteSessionId, lastTurnId: "turn_1", ...settings });
    expect(f.store.getTurnSnapshot("turn_1")).toEqual(history);
    expect(f.config.agents.codex!.defaults).toEqual(defaults);
    expect(f.persistAgentExecutionDefaults).not.toHaveBeenCalled();
    expect(f.runtime.cancelTurn).not.toHaveBeenCalled();
  });
});

describe("deferred Provider settings", () => {
  test("accepts a single Workspace selection without applying intermediate Provider defaults", async () => {
    const f = fixture();
    await f.controller.onMessage(message("/new"));
    const id = f.store.getUserContext("chat_id:c1")!.currentSessionId!;
    const selection = { model: "gpt-next", thinking: "xhigh" };
    await expect(f.controller.controlTaskSettings(id, "provider", "azure",
      { quiet: true, selection: { ...selection, context: "bad" } })).rejects.toThrow("上下文");
    expect(f.runtime.setExecutionSettings).not.toHaveBeenCalled();
    await f.controller.controlTaskSettings(id, "provider", "azure", { quiet: true, selection });
    expect(f.runtime.setExecutionSettings).toHaveBeenCalledExactlyOnceWith(id, {
      modelProvider: "azure", model: "gpt-next", reasoningEffort: "xhigh", permissionMode: "auto",
    }, expect.any(Function));
  });

  async function runningFixture() {
    const f = fixture();
    await f.controller.onMessage(message("work"));
    const id = f.store.getUserContext("chat_id:c1")!.currentSessionId!;
    const originalModels = await f.runtime.listModels();
    vi.mocked(f.runtime.listModels).mockImplementation(async (provider) => provider === "azure"
      ? originalModels.filter((model) => model.id === "gpt-next") : originalModels);
    let actionSequence = 0;
    const action = (value: Record<string, string>, contextKey = "chat_id:c1") => f.controller.onCardAction({
      actionId: `select-${++actionSequence}`, contextKey, messageId: "settings-card",
      value: { ...value, sessionId: id, contextKey },
    });
    const finish = (type: "turn_completed" | "turn_cancelled" | "turn_failed" = "turn_completed") => {
      f.runtime.getSession(id)!.activeTurnId = undefined;
      Object.assign(f.remoteSessions[0]!, { status: "idle", lastTurnStatus: "completed" });
      for (const listener of f.listeners) {
        if (type === "turn_failed") listener({ type, sessionId: id, turnId: "turn_1", message: "nonretryable" });
        else listener({ type, sessionId: id, turnId: "turn_1", finalResponse: "done" });
      }
    };
    return { ...f, id, action, finish };
  }

  test.each(["turn_completed", "turn_cancelled", "turn_failed"] as const)("stages settings without touching live state and applies after %s", async (terminal) => {
    const f = await runningFixture();
    const defaults = f.config.agents.codex?.defaults;
    await f.action({ action: "settings_provider_select", provider: "azure" });
    expect(f.runtime.setExecutionSettings).not.toHaveBeenCalled();
    expect(f.store.getSession(f.id)).toMatchObject({ modelProvider: "openai", model: "gpt-test" });
    expect(f.config.agents.codex?.defaults).toEqual(defaults);
    expect(f.store.getPendingProviderSettings(f.id)?.settings).toMatchObject({ modelProvider: "azure", model: "gpt-next" });
    const card = JSON.stringify(vi.mocked(f.outbound.updateInteractiveCard).mock.calls.at(-1)?.[1]);
    expect(card).toContain("待生效");
    expect(card).toContain("gpt-next");
    expect(card).not.toContain("Provider 已切换");
    f.finish(terminal);
    await vi.waitFor(() => expect(f.runtime.setExecutionSettings).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(f.store.getPendingProviderSettings(f.id)).toBeUndefined());
    expect(f.store.getSession(f.id)).toMatchObject({ modelProvider: "azure", model: "gpt-next" });
    expect(f.config.agents.codex?.defaults).toEqual(defaults);
    expect(f.persistAgentExecutionDefaults).not.toHaveBeenCalled();
    expect(f.runtime.cancelTurn).not.toHaveBeenCalled();
  });

  test("model tab follows the draft Provider, edits stay pending, and queued turns use the latest settings", async () => {
    const f = await runningFixture();
    const defaults = { modelProvider: "openai", model: "gpt-test", reasoningEffort: "high", permissionMode: "auto" as const };
    f.config.agents.codex!.defaults = { ...defaults };
    const models = await f.runtime.listModels();
    vi.mocked(f.runtime.listModels).mockResolvedValue(models);
    await f.action({ action: "settings_provider_select", provider: "azure" });
    await f.action({ action: "settings_tab_open", tab: "model" });
    expect(f.runtime.listModels).toHaveBeenLastCalledWith("azure", "gpt-test");
    await f.action({ action: "settings_model_select", provider: "azure", model: "gpt-next" });
    await f.action({ action: "settings_thinking_select", provider: "azure", model: "gpt-next", effort: "xhigh" });
    await f.action({ action: "settings_permission_select", permissionMode: "confirm" });
    expect(f.runtime.setModel).not.toHaveBeenCalled();
    expect(f.runtime.setReasoningEffort).not.toHaveBeenCalled();
    expect(f.runtime.setPermissionMode).not.toHaveBeenCalled();
    f.store.enqueuePrompt({ promptId: "next", localSessionId: f.id, contextKey: "chat_id:c1", text: "next" });
    vi.mocked(f.runtime.startTurn).mockImplementationOnce(async () => {
      expect(f.runtime.getSession(f.id)).toMatchObject({ modelProvider: "azure", model: "gpt-next", reasoningEffort: "xhigh", permissionMode: "confirm" });
      return "turn_2";
    });
    f.finish();
    await vi.waitFor(() => expect(f.runtime.startTurn).toHaveBeenCalledTimes(2));
    expect(f.runtime.setExecutionSettings).toHaveBeenCalledOnce();
    expect(f.store.countQueuedPrompts(f.id)).toBe(0);
    expect(f.config.agents.codex!.defaults).toEqual(defaults);
    expect(f.persistAgentExecutionDefaults).not.toHaveBeenCalled();
  });

  test("CLI reports actual and pending settings separately and the last Provider selection wins", async () => {
    const f = await runningFixture();
    const result = await f.controller.controlTaskSettings(f.id, "provider", "azure");
    expect(result.session.modelProvider).toBe("openai");
    expect(result.pendingProvider?.settings.model).toBe("gpt-next");
    expect(result.models.map((model) => model.id)).toEqual(["gpt-next"]);
    await f.controller.controlTaskSettings(f.id, "provider", "openai");
    await f.controller.controlTaskSettings(f.id, "model", "gpt-test");
    await f.action({ action: "settings_model_select", provider: "azure", model: "gpt-next" });
    expect(JSON.stringify(vi.mocked(f.outbound.sendText).mock.calls)).toContain("Provider 已发生变化");
    expect(f.store.getPendingProviderSettings(f.id)?.settings).toMatchObject({ modelProvider: "openai", model: "gpt-test" });
    f.finish();
    await vi.waitFor(() => expect(f.store.getPendingProviderSettings(f.id)).toBeUndefined());
    expect(f.store.getSession(f.id)).toMatchObject({ modelProvider: "openai", model: "gpt-test" });
  });

  test.each([true, false])("failed deferred switches return the card and task to the original settings (queue=%s)", async (queued) => {
    const f = await runningFixture();
    const original = { modelProvider: "openai", model: "gpt-test", reasoningEffort: "high", permissionMode: "auto" };
    const defaults = f.config.agents.codex?.defaults;
    await f.action({ action: "settings_provider_select", provider: "azure" });
    await f.action({ action: "settings_permission_select", permissionMode: "confirm" });
    if (queued) {
      f.store.enqueuePrompt({ promptId: "next", localSessionId: f.id, contextKey: "chat_id:c1", text: "next" });
      vi.mocked(f.runtime.startTurn).mockImplementationOnce(async () => {
        expect(f.runtime.getSession(f.id)).toMatchObject(original);
        return "next-turn";
      });
    }
    vi.mocked(f.runtime.setExecutionSettings!).mockRejectedValueOnce(new ProviderSwitchError("Provider unavailable", true));
    f.finish();
    await vi.waitFor(() => expect(f.store.getPendingProviderSettings(f.id)).toBeUndefined());
    expect(f.store.getSession(f.id)).toMatchObject(original);
    expect(f.runtime.getSession(f.id)).toMatchObject(original);
    expect(f.config.agents.codex?.defaults).toEqual(defaults);
    expect(f.persistAgentExecutionDefaults).not.toHaveBeenCalled();
    const card = JSON.stringify(vi.mocked(f.outbound.updateInteractiveCard).mock.calls.at(-1)?.[1]);
    expect(card).toContain("已回退到 Provider openai、模型 gpt-test");
    expect(card).toContain("**Provider / 模型**：`openai` / `gpt-test`");
    expect(card).not.toContain("待生效");
    expect(card).not.toContain("Provider 已切换");
    expect(card).toContain("orange");
    await vi.waitFor(() => expect(f.runtime.startTurn).toHaveBeenCalledTimes(queued ? 2 : 1));
    expect(f.store.countQueuedPrompts(f.id)).toBe(0);
    expect(f.runtime.setExecutionSettings).toHaveBeenCalledOnce();
    expect((await f.controller.controlTaskSettings(f.id)).pendingProvider).toBeUndefined();
    if (!queued) {
      await f.controller.onMessage(message("continue with the original settings"));
      expect(f.runtime.startTurn).toHaveBeenCalledTimes(2);
      expect(f.runtime.getSession(f.id)).toMatchObject(original);
      expect(f.runtime.setExecutionSettings).toHaveBeenCalledOnce();
    }
  });

  test("a failed rollback notification does not retry the rejected Provider or block the queue", async () => {
    const f = await runningFixture();
    await f.action({ action: "settings_provider_select", provider: "azure" });
    f.store.enqueuePrompt({ promptId: "next", localSessionId: f.id, contextKey: "chat_id:c1", text: "next" });
    vi.mocked(f.runtime.setExecutionSettings!).mockRejectedValueOnce(new ProviderSwitchError("unavailable", true));
    vi.mocked(f.outbound.updateInteractiveCard).mockRejectedValueOnce(new Error("card unavailable"));
    vi.mocked(f.outbound.replyText!).mockRejectedValueOnce(new Error("notification unavailable"));
    f.finish();
    await vi.waitFor(() => expect(f.runtime.startTurn).toHaveBeenCalledTimes(2));
    expect(f.runtime.setExecutionSettings).toHaveBeenCalledOnce();
    expect(f.store.getPendingProviderSettings(f.id)).toBeUndefined();
    expect(f.store.getSession(f.id)).toMatchObject({ modelProvider: "openai", model: "gpt-test" });
  });

  test.each(["failed", "unknown", "mismatched"])("unverified rollback (%s) preserves the queue and can be retried", async (outcome) => {
    const f = await runningFixture();
    await f.action({ action: "settings_provider_select", provider: "azure" });
    f.store.enqueuePrompt({ promptId: "next", localSessionId: f.id, contextKey: "chat_id:c1", text: "next" });
    vi.mocked(f.runtime.setExecutionSettings!).mockImplementationOnce(async () => {
      if (outcome === "mismatched") f.runtime.getSession(f.id)!.model = "wrong-model";
      throw outcome === "unknown" ? new Error("Provider unavailable")
        : new ProviderSwitchError("Provider unavailable", outcome === "mismatched");
    });
    f.finish();
    await vi.waitFor(() => expect(f.store.getPendingProviderSettings(f.id)?.error).toBe("Provider unavailable"));
    expect(f.store.getSession(f.id)?.modelProvider).toBe("openai");
    expect(f.runtime.startTurn).toHaveBeenCalledOnce();
    expect(f.store.countQueuedPrompts(f.id)).toBe(1);
    const failedCard = JSON.stringify(vi.mocked(f.outbound.updateInteractiveCard).mock.calls.at(-1)?.[1]);
    expect(failedCard).toContain("切换失败");
    const retryAction = sessionOverflowActions(vi.mocked(f.outbound.updateInteractiveCard).mock.calls.at(-1)?.[1])
      .find((a) => a.action === "settings_provider_select" && a.provider === "azure");
    expect(retryAction).toBeDefined();
    await f.action({ action: "settings_provider_select", provider: "azure" });
    await vi.waitFor(() => expect(f.runtime.startTurn).toHaveBeenCalledTimes(2));
    expect(f.store.getPendingProviderSettings(f.id)).toBeUndefined();
    expect(f.runtime.setExecutionSettings).toHaveBeenCalledTimes(2);
  });

  test("an in-flight model discovery is serialized with the terminal switch", async () => {
    const f = await runningFixture();
    await f.action({ action: "settings_provider_select", provider: "azure" });
    const models = await f.runtime.listModels();
    let resolveModels!: (value: typeof models) => void;
    vi.mocked(f.runtime.listModels).mockImplementationOnce(() => new Promise((resolve) => { resolveModels = resolve; }));
    const change = f.action({ action: "settings_model_select", provider: "azure", model: "gpt-test" });
    await vi.waitFor(() => expect(resolveModels).toBeTypeOf("function"));
    f.finish();
    resolveModels(models);
    await change;
    await vi.waitFor(() => expect(f.store.getPendingProviderSettings(f.id)).toBeUndefined());
    expect(f.runtime.setExecutionSettings).toHaveBeenCalledOnce();
    expect(f.store.getSession(f.id)?.model).toBe("gpt-test");
  });

  test("an immediate unverified switch failure blocks queued turns until an explicit retry", async () => {
    const f = fixture();
    await f.controller.onMessage(message("/new"));
    const id = f.store.getUserContext("chat_id:c1")!.currentSessionId!;
    f.store.enqueuePrompt({ promptId: "waiting", localSessionId: id, contextKey: "chat_id:c1", text: "waiting" });
    vi.mocked(f.runtime.setExecutionSettings!).mockRejectedValueOnce(new ProviderSwitchError("rollback failed", false));
    await expect(f.controller.controlTaskSettings(id, "provider", "azure")).rejects.toThrow("rollback failed");
    expect(f.store.getPendingProviderSettings(id)).toMatchObject({ error: "rollback failed", settings: { modelProvider: "azure" } });
    await f.controller.onMessage(message("do not run with unverified settings"));
    expect(f.runtime.startTurn).not.toHaveBeenCalled();
    expect(f.store.countQueuedPrompts(id)).toBe(1);
    await f.controller.controlTaskSettings(id, "provider", "azure");
    await vi.waitFor(() => expect(f.runtime.startTurn).toHaveBeenCalledOnce());
    expect(f.store.getPendingProviderSettings(id)).toBeUndefined();
    expect(f.runtime.startTurn).toHaveBeenCalledWith(id, "waiting");
    expect(f.store.getSession(id)?.remoteSessionId).toBe("thr_1");
  });

  test("an immediate verified rollback reports failure without blocking the original settings", async () => {
    const f = fixture();
    await f.controller.onMessage(message("/new"));
    const id = f.store.getUserContext("chat_id:c1")!.currentSessionId!;
    vi.mocked(f.runtime.setExecutionSettings!).mockRejectedValueOnce(new ProviderSwitchError("restored", true));
    await expect(f.controller.controlTaskSettings(id, "provider", "azure")).rejects.toThrow("restored");
    expect(f.store.getPendingProviderSettings(id)).toBeUndefined();
    await f.controller.onMessage(message("continue using original settings"));
    expect(f.runtime.startTurn).toHaveBeenCalledOnce();
    expect(f.runtime.getSession(id)?.modelProvider).toBe("openai");
  });

  test.each(["slash", "cli"])("%s settings reads cannot publish a stale pending selection after completion", async (entry) => {
    const f = await runningFixture();
    await f.action({ action: "settings_provider_select", provider: "azure" });
    const models = await f.runtime.listModels("azure");
    let resolveModels!: (value: typeof models) => void;
    vi.mocked(f.runtime.listModels).mockImplementationOnce(() => new Promise((resolve) => { resolveModels = resolve; }));
    const reading = entry === "slash" ? f.controller.onMessage(message("/provider")) : f.controller.controlTaskSettings(f.id);
    await vi.waitFor(() => expect(resolveModels).toBeTypeOf("function"));
    f.finish();
    await vi.waitFor(() => expect(f.store.getSession(f.id)?.lastTurnStatus).toBe("completed"));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(f.runtime.setExecutionSettings).not.toHaveBeenCalled();
    resolveModels(models);
    await reading;
    await vi.waitFor(() => expect(f.store.getPendingProviderSettings(f.id)).toBeUndefined());
    expect(f.runtime.setExecutionSettings).toHaveBeenCalledOnce();
  });

  test("a failure applies pending settings without replay; the next explicit message uses them", async () => {
    const f = await runningFixture();
    await f.action({ action: "settings_provider_select", provider: "azure" });
    f.runtime.getSession(f.id)!.activeTurnId = undefined;
    Object.assign(f.remoteSessions[0]!, { status: "idle", lastTurnStatus: "failed" });
    vi.mocked(f.runtime.startTurn).mockImplementationOnce(async () => {
      expect(f.runtime.getSession(f.id)?.modelProvider).toBe("azure");
      return "retry-turn";
    });
    for (const listener of f.listeners) listener({ type: "turn_failed", sessionId: f.id, turnId: "turn_1", message: "stream disconnected before completion" });
    await vi.waitFor(() => expect(f.runtime.setExecutionSettings).toHaveBeenCalledOnce());
    expect(f.runtime.startTurn).toHaveBeenCalledTimes(1);
    await f.controller.onMessage(message("continue explicitly"));
    expect(f.runtime.startTurn).toHaveBeenCalledTimes(2);
    expect(f.store.provenance.forTurn("retry-turn", f.id)?.settings.modelProvider).toBe("azure");
    expect(f.runtime.setExecutionSettings).toHaveBeenCalledOnce();
  });

  test("settings selected in another bound conversation stay with that task and update the selecting card", async () => {
    const f = await runningFixture();
    f.store.getOrCreateUserContext("chat_id:other", "codex");
    f.store.setCurrentSession("chat_id:other", f.id);
    await f.action({ action: "settings_provider_select", provider: "azure" }, "chat_id:other");
    expect(f.store.getPendingProviderSettings(f.id)?.contextKey).toBe("chat_id:other");
    f.finish();
    await vi.waitFor(() => expect(f.store.getPendingProviderSettings(f.id)).toBeUndefined());
    const result = vi.mocked(f.outbound.updateInteractiveCard).mock.calls.at(-1);
    expect(result?.[0]).toBe("settings-card");
    expect(JSON.stringify(result?.[1])).toContain("Provider 已切换");
    expect(JSON.stringify(result?.[1])).toContain("chat_id:other");
  });

  test("new turns apply a persisted draft before submitting the prompt", async () => {
    const f = fixture();
    await f.controller.onMessage(message("/new"));
    const id = f.store.getUserContext("chat_id:c1")!.currentSessionId!;
    f.store.savePendingProviderSettings({ localSessionId: id, contextKey: "chat_id:c1", settings: {
      modelProvider: "azure", model: "gpt-next", reasoningEffort: "medium", permissionMode: "auto",
    } });
    vi.mocked(f.runtime.startTurn).mockImplementationOnce(async () => {
      expect(f.runtime.getSession(id)?.modelProvider).toBe("azure");
      return "fresh-turn";
    });
    await f.controller.onMessage(message("continue"));
    expect(f.runtime.setExecutionSettings).toHaveBeenCalledOnce();
    expect(f.runtime.startTurn).toHaveBeenCalledOnce();
    expect(f.store.getPendingProviderSettings(id)).toBeUndefined();
  });

  test("startup applies persisted idle settings even without queued prompts", async () => {
    const f = fixture();
    await f.controller.onMessage(message("/new"));
    const id = f.store.getUserContext("chat_id:c1")!.currentSessionId!;
    f.store.savePendingProviderSettings({ localSessionId: id, contextKey: "chat_id:c1", settings: {
      modelProvider: "azure", model: "gpt-next", reasoningEffort: "medium", permissionMode: "auto",
    } });
    await f.controller.recoverInterruptedTasks();
    expect(f.store.getSession(id)?.modelProvider).toBe("azure");
    expect(f.store.getPendingProviderSettings(id)).toBeUndefined();
    expect(f.runtime.startTurn).not.toHaveBeenCalled();
  });

  test.each(["cli", "card", "startup", "prompt", "model", "thinking", "permissions"] as const)("cold %s settings do not resume an unusable old Provider", async (entry) => {
    const f = fixture();
    await f.controller.onMessage(message("/new"));
    const id = f.store.getUserContext("chat_id:c1")!.currentSessionId!;
    const original = f.store.getSession(id)!;
    f.sessions.delete(id);
    vi.mocked(f.runtime.resumeSession).mockRejectedValue(new Error("old Provider is unavailable"));
    const prepare = vi.fn(async (input: Parameters<AgentRuntime["resumeSession"]>[0]) => {
      const session: RuntimeSession = { ...input, runtimeKind: "codex" };
      f.sessions.set(id, session);
      return session;
    });
    f.runtime.prepareSessionForSettings = prepare;
    if (entry === "startup" || entry === "prompt") {
      f.store.savePendingProviderSettings({ localSessionId: id, contextKey: "chat_id:c1", settings: {
        modelProvider: "azure", model: "gpt-next", reasoningEffort: "medium", permissionMode: "auto",
      } });
      if (entry === "startup") await f.controller.recoverInterruptedTasks();
      else await f.controller.onMessage(message("apply the pending Provider before starting"));
    } else if (entry === "card") {
      await f.controller.onMessage(message("/provider"));
      expect(f.store.getSession(id)).toEqual(original);
      await f.controller.onCardAction({ actionId: "cold-switch", contextKey: "chat_id:c1", messageId: "cold-card",
        value: { action: "settings_provider_select", sessionId: id, provider: "azure" } });
    } else {
      const setting = entry === "cli" ? "provider" : entry;
      const value = { provider: "azure", model: "gpt-next", thinking: "low", permissions: "confirm" }[setting];
      await f.controller.controlTaskSettings(id, setting, value);
    }
    expect(prepare).toHaveBeenCalledOnce();
    expect(prepare).toHaveBeenCalledWith(expect.objectContaining({ remoteSessionId: original.remoteSessionId, modelProvider: "openai" }));
    expect(f.runtime.resumeSession).not.toHaveBeenCalled();
    expect(f.runtime.createSession).toHaveBeenCalledOnce();
    expect(f.runtime.forkSession).not.toHaveBeenCalled();
    expect(f.runtime.startTurn).toHaveBeenCalledTimes(entry === "prompt" ? 1 : 0);
    expect(f.store.getSession(id)?.remoteSessionId).toBe(original.remoteSessionId);
    if (entry !== "prompt") expect(f.store.getSession(id)?.lastTurnId).toBe(original.lastTurnId);
    if (["cli", "card", "startup", "prompt"].includes(entry)) expect(f.store.getSession(id)?.modelProvider).toBe("azure");
    expect(f.store.getPendingProviderSettings(id)).toBeUndefined();
  });

  test("settings hydration can recover after an overlapping ordinary load fails", async () => {
    const f = fixture();
    await f.controller.onMessage(message("/new"));
    const id = f.store.getUserContext("chat_id:c1")!.currentSessionId!;
    f.sessions.delete(id);
    let rejectResume!: (error: Error) => void;
    vi.mocked(f.runtime.resumeSession).mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectResume = reject; }));
    const prompt = f.controller.onMessage(message("old Provider load"));
    await vi.waitFor(() => expect(rejectResume).toBeTypeOf("function"));
    const prepare = vi.fn(async (input: Parameters<AgentRuntime["resumeSession"]>[0]) => {
      const session: RuntimeSession = { ...input, runtimeKind: "codex" };
      f.sessions.set(id, session);
      return session;
    });
    f.runtime.prepareSessionForSettings = prepare;
    const settings = f.controller.controlTaskSettings(id, "provider", "azure");
    rejectResume(new Error("old Provider is unavailable"));
    await prompt;
    await settings;
    expect(prepare).toHaveBeenCalledOnce();
    expect(f.runtime.resumeSession).toHaveBeenCalledOnce();
    expect(f.runtime.startTurn).not.toHaveBeenCalled();
    expect(f.store.getSession(id)).toMatchObject({ remoteSessionId: "thr_1", modelProvider: "azure" });
  });

  test("a settings-only snapshot does not bypass verified resume on the next prompt", async () => {
    const f = fixture();
    await f.controller.onMessage(message("/new"));
    const id = f.store.getUserContext("chat_id:c1")!.currentSessionId!;
    f.sessions.delete(id);
    f.runtime.prepareSessionForSettings = vi.fn(async (input) => {
      const session: RuntimeSession = { ...input, runtimeKind: "codex" };
      f.sessions.set(id, session);
      return session;
    });
    await f.controller.controlTaskSettings(id);
    expect(f.runtime.resumeSession).not.toHaveBeenCalled();
    vi.mocked(f.runtime.resumeSession).mockRejectedValueOnce(new Error("Provider verification failed"));
    await f.controller.onMessage(message("must verify before executing"));
    expect(f.runtime.resumeSession).toHaveBeenCalledOnce();
    expect(f.runtime.startTurn).not.toHaveBeenCalled();
    expect(f.runtime.steerTurn).not.toHaveBeenCalled();
    expect(f.store.getSession(id)?.remoteSessionId).toBe("thr_1");
  });

  test("ordinary hydration cannot overwrite a concurrent Provider switch after its ownership check", async () => {
    const f = fixture();
    await f.controller.onMessage(message("/new"));
    const id = f.store.getUserContext("chat_id:c1")!.currentSessionId!;
    f.sessions.delete(id);
    f.runtime.prepareSessionForSettings = vi.fn(async (input) => {
      const session: RuntimeSession = { ...input, runtimeKind: "codex" };
      f.sessions.set(id, session);
      return session;
    });
    await f.controller.controlTaskSettings(id);
    let releaseOwnership!: () => void;
    vi.mocked(f.runtime.inspectRemoteSessionActivity!).mockImplementationOnce(() => new Promise((resolve) => {
      releaseOwnership = () => resolve({ active: false });
    }));
    const prompt = f.controller.onMessage(message("continue after settings verification"));
    await vi.waitFor(() => expect(releaseOwnership).toBeTypeOf("function"));
    const change = f.controller.controlTaskSettings(id, "provider", "azure");
    await vi.waitFor(() => expect(JSON.stringify(vi.mocked(f.outbound.sendText).mock.calls)).toContain("正在切换到 Provider azure"));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(f.runtime.setExecutionSettings).not.toHaveBeenCalled();
    releaseOwnership();
    await change;
    await prompt;
    expect(f.runtime.resumeSession).toHaveBeenCalledOnce();
    expect(vi.mocked(f.runtime.resumeSession).mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(f.runtime.setExecutionSettings!).mock.invocationCallOrder[0]!);
    expect(f.runtime.startTurn).toHaveBeenCalledOnce();
    expect(f.store.getSession(id)).toMatchObject({ remoteSessionId: "thr_1", modelProvider: "azure" });
    expect(f.runtime.getSession(id)).toMatchObject({ remoteSessionId: "thr_1", modelProvider: "azure" });
    expect(f.config.agents.codex?.defaults).toBeUndefined();
    expect(f.store.getPendingProviderSettings(id)).toBeUndefined();
    expect(f.runtime.createSession).toHaveBeenCalledOnce();
    expect(f.runtime.forkSession).not.toHaveBeenCalled();
  });

  test.each(["provider", "model", "thinking", "permissions"] as const)("ordinary hydration queued behind a %s change uses the newly saved task settings", async (setting) => {
    const f = fixture();
    await f.controller.onMessage(message("/new"));
    const id = f.store.getUserContext("chat_id:c1")!.currentSessionId!;
    f.sessions.delete(id);
    f.runtime.prepareSessionForSettings = vi.fn(async (input) => {
      const session: RuntimeSession = { ...input, runtimeKind: "codex" };
      f.sessions.set(id, session);
      return session;
    });
    await f.controller.controlTaskSettings(id);
    let releaseSettings!: () => void;
    const waitForSettings = () => new Promise<void>((resolve) => { releaseSettings = resolve; });
    if (setting === "provider") {
      const apply = f.runtime.setExecutionSettings!;
      vi.mocked(apply).mockImplementationOnce(async (...args) => {
        await waitForSettings();
        return apply(...args);
      });
    } else if (setting === "model") {
      vi.mocked(f.runtime.setModel).mockImplementationOnce(async (id, model) => {
        await waitForSettings();
        f.runtime.getSession(id)!.model = model;
      });
    } else if (setting === "thinking") {
      vi.mocked(f.runtime.setReasoningEffort).mockImplementationOnce(async (id, effort) => {
        await waitForSettings();
        f.runtime.getSession(id)!.reasoningEffort = effort;
      });
    } else {
      vi.mocked(f.runtime.setPermissionMode).mockImplementationOnce(waitForSettings);
    }
    const value = { provider: "azure", model: "gpt-next", thinking: "low", permissions: "confirm" }[setting];
    const change = f.controller.controlTaskSettings(id, setting, value);
    await vi.waitFor(() => expect(releaseSettings).toBeTypeOf("function"));
    const prompt = f.controller.onMessage(message("wait for settings persistence"));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(f.runtime.resumeSession).not.toHaveBeenCalled();
    expect(f.runtime.startTurn).not.toHaveBeenCalled();
    releaseSettings();
    await change;
    await prompt;
    const expected = {
      provider: { modelProvider: "azure" }, model: { model: "gpt-next", reasoningEffort: "medium" },
      thinking: { reasoningEffort: "low" }, permissions: { permissionMode: "confirm" },
    }[setting];
    expect(f.store.getSession(id)).toMatchObject({ remoteSessionId: "thr_1", ...expected });
    expect(f.runtime.getSession(id)).toMatchObject({ remoteSessionId: "thr_1", ...expected });
    expect(f.config.agents.codex?.defaults).toBeUndefined();
    expect(f.persistAgentExecutionDefaults).not.toHaveBeenCalled();
    if (setting === "provider") expect(f.runtime.resumeSession).not.toHaveBeenCalled();
    else expect(f.runtime.resumeSession).toHaveBeenCalledWith(expect.objectContaining(expected));
    expect(f.runtime.startTurn).toHaveBeenCalledOnce();
    expect(f.runtime.createSession).toHaveBeenCalledOnce();
    expect(f.runtime.forkSession).not.toHaveBeenCalled();
  });

  test.each(["idle", "external", "unknown-active"])("startup reconciles a prepared persisted active turn when remote is %s", async (activity) => {
    const f = fixture();
    await f.controller.onMessage(message("/new"));
    const id = f.store.getUserContext("chat_id:c1")!.currentSessionId!;
    f.store.updateSession(id, { status: "running" });
    f.store.updateRuntimeSession(id, { lastTurnId: "stale-turn", lastTurnStatus: "running" });
    f.sessions.delete(id);
    f.runtime.prepareSessionForSettings = vi.fn(async (input) => {
      const session: RuntimeSession = { ...input, runtimeKind: "codex" };
      f.sessions.set(id, session);
      return session;
    });
    vi.mocked(f.runtime.inspectRemoteSessionActivity!).mockResolvedValue(activity === "idle"
      ? { active: false } : { active: true, activeTurnId: activity === "external" ? "external-turn" : undefined });
    vi.mocked(f.runtime.synchronizeSession).mockImplementation(async () => {
      const session = f.sessions.get(id)!;
      session.activeTurnId = undefined;
      return session;
    });
    await f.controller.controlTaskSettings(id);
    f.store.saveTurnSnapshot("stale-turn", id, {
      ...createTurnViewState(id, "stale-turn", Date.now()), status: "completed",
    }, "chat_id:c1");
    f.store.savePendingProviderSettings({ localSessionId: id, contextKey: "chat_id:c1", settings: {
      modelProvider: "azure", model: "gpt-next", reasoningEffort: "medium", permissionMode: "auto",
    } });
    await f.controller.recoverInterruptedTasks();
    expect(f.runtime.resumeSession).not.toHaveBeenCalled();
    expect(f.runtime.inspectRemoteSessionActivity).toHaveBeenCalled();
    if (activity === "idle") {
      expect(f.runtime.synchronizeSession).toHaveBeenCalledOnce();
      expect(f.store.getPendingProviderSettings(id)).toBeUndefined();
      expect(f.store.getSession(id)?.modelProvider).toBe("azure");
    } else {
      expect(f.runtime.synchronizeSession).not.toHaveBeenCalled();
      expect(f.runtime.setExecutionSettings).not.toHaveBeenCalled();
      expect(f.store.getPendingProviderSettings(id)?.error).toContain("外部 Agent");
    }
    expect(f.runtime.cancelTurn).not.toHaveBeenCalled();
    expect(f.runtime.steerTurn).not.toHaveBeenCalled();
    expect(f.runtime.startTurn).not.toHaveBeenCalled();
    expect(f.store.getSession(id)?.remoteSessionId).toBe("thr_1");
  });

  test("a failed Provider transaction neither blocks another task's settings nor changes Agent defaults", async () => {
    const f = fixture();
    const defaults = { model: "gpt-test", reasoningEffort: "high" };
    f.config.agents.codex!.defaults = defaults;
    await f.controller.onMessage(message("/new"));
    const firstId = f.store.getUserContext("chat_id:c1")!.currentSessionId!;
    await f.controller.onMessage({ ...message("/new"), messageId: "second-task" });
    const secondId = f.store.getUserContext("chat_id:c1")!.currentSessionId!;
    expect(secondId).not.toBe(firstId);
    let releaseSettings!: () => void;
    vi.mocked(f.runtime.setExecutionSettings!).mockImplementationOnce(async (id, settings, persist) => {
      await new Promise<void>((resolve) => { releaseSettings = resolve; });
      const candidate = { ...f.runtime.getSession(id)!, ...settings };
      await persist?.(candidate);
      return candidate;
    });
    const update = f.store.updateRuntimeSession.bind(f.store);
    vi.spyOn(f.store, "updateRuntimeSession").mockImplementation((id, patch) => {
      if (id === firstId && patch.modelProvider === "azure") throw new Error("state commit failed");
      return update(id, patch);
    });
    const first = expect(f.controller.controlTaskSettings(firstId, "provider", "azure")).rejects.toThrow("state commit failed");
    await vi.waitFor(() => expect(releaseSettings).toBeTypeOf("function"));
    await f.controller.controlTaskSettings(secondId, "model", "gpt-next");
    expect(f.store.getSession(secondId)?.model).toBe("gpt-next");
    releaseSettings();
    await first;
    expect(f.persistAgentExecutionDefaults).not.toHaveBeenCalled();
    expect(f.config.agents.codex?.defaults).toEqual(defaults);
    expect(f.store.getSession(firstId)?.modelProvider).toBe("openai");
    expect(f.store.getSession(secondId)?.model).toBe("gpt-next");
  });
});
