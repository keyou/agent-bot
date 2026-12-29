import { agentCapabilities } from "../runtime/AgentCapabilities.js";
import { modelContextOption, modelWithContext } from "../runtime/ModelContext.js";
import { createHash } from "node:crypto";
import { promises as fs, type Dirent } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ApprovalService } from "../application/ApprovalService.js";
import type { Logger } from "pino";
import { createProjectlessWorkspace, detectProjectlessWorkspace } from "../codex/ProjectlessWorkspace.js";
import { inheritTaskProjects, saveAdditionalProjects, taskWorkspaceRoots } from "./TaskMetadata.js";
import { CodexVersionError } from "../codex/CodexVersion.js";
import { assertProviderSettingsApplied, ProviderSwitchError } from "../codex/ProviderSwitch.js";
import {
  SystemThreadWriterProcessController,
  type ThreadWriterProcess,
  type ThreadWriterProcessController,
} from "../codex/ThreadWriterProcess.js";
import { resolveUserPath } from "../config/paths.js";
import {
  DEFAULT_GROUP_NAME_FORMAT,
  type AgentExecutionDefaults,
  type AppConfig,
} from "../config/schema.js";
import { HELP_CARDS, HELP_DEFAULT_COMMANDS, renderPlainHelp } from "../commands/CommandHelp.js";
import { CommandRouter } from "../commands/CommandRouter.js";
import type { Command } from "../commands/commandTypes.js";
import { baseChatContextKey, isThreadContextKey } from "../feishu/contextKey.js";
import type {
  CardAction,
  ChatUpdatedEvent,
  IncomingMessage,
  MessageReplyTarget,
  ReferencedMessageContent,
  RecentContextMessage,
} from "../feishu/types.js";
import {
  type AppServerReleaseCardView,
  CardRenderer,
  type CardSection,
  type DirectoryBrowserCardEntry,
  type ExecutionSettingsTab,
  type ResetHistoryCardEntry,
  type SessionTaskCardEntry,
  type SessionTaskCardGroup,
  type ShellCommandCardView,
  type TaskListCardAction,
  type ThreadWriterConflictCardView,
} from "../feishu/CardRenderer.js";
import { CardUpdateScheduler } from "../feishu/CardUpdateScheduler.js";
import { generateGroupAvatarPng, resolveGroupAvatarProjectName } from "../feishu/GroupAvatarGenerator.js";
import {
  formatGroupNameDate,
  formatNewGroupName,
  parseTaskNameFromGroupName,
} from "../feishu/GroupNameFormatter.js";
import { normalizeFeishuPostText } from "../feishu/InboundText.js";
import { RECENT_CONTEXT_LIMIT, RECENT_CONTEXT_IMAGE_LIMIT, RECENT_CONTEXT_TEXT_LIMIT, recentContextPrompt } from "../feishu/RecentMessageContext.js";
import { allowsFeishuUser } from "../feishu/ownerAccess.js";
import type { ScheduleCommand, ScheduledJob, ScheduleInput } from "../scheduling/types.js";
import { scheduleCommandSchema, scheduleDisplayPrompt } from "../scheduling/types.js";
import { appendPromptQuotes, promptQuoteInstruction, type PromptQuote } from "../utils/promptQuotes.js";
import { appendDownloadedFiles, defaultResourcePromptFromCounts, queuedPromptContent } from "../utils/promptAttachments.js";
import type { SettingsCatalog, SettingsSnapshot, SettingsStore } from "../config/SettingsStore.js";
import { renderSettingsCard } from "../feishu/SettingsCard.js";
import { renderSchedule, renderScheduleList, renderScheduleForm } from "../scheduling/ScheduleCards.js";
import { classifyFileContent } from "../local-files/LocalFileViewerServer.js";
import { errorLogValue } from "../logging/errorLogValue.js";
import type { OutboundRouter } from "../presentation/OutboundRouter.js";
import type { TurnActivity, TurnViewState } from "../presentation/turnViewTypes.js";
import { createTurnViewState, hydrateTurnViewState } from "../presentation/TurnStateReducer.js";
import { isTerminalTurnStatus } from "../presentation/turnStatus.js";
import { buildTurnGraphRows } from "../presentation/turnGraph.js";
import { splitMarkdown } from "../presentation/splitMarkdown.js";
import { isTemporaryWorkspaceTask, isWorkspaceContextKey, workspaceContextKey } from "../presentation/WorkspaceContext.js";
import type { AgentRuntimeRegistry } from "../runtime/AgentRuntimeRegistry.js";
import { displayRuntimeError, isResponseContinuationError } from "../runtime/responseErrors.js";
import { ThreadOccupiedError, TurnNotSubmittedError, TurnStoppedBeforeSubmissionError } from "../runtime/submissionErrors.js";
import { supportsWorkspaceChat } from "../runtime/types.js";
import { skillReferencesSchema, validateSkills, type SkillReference } from "../runtime/skills.js";
import type {
  AgentRuntime,
  CreateRuntimeSessionInput,
  ApprovalDecision,
  ConversationTurn,
  ModelOption,
  ModelListResult,
  PermissionMode,
  RemoteCompletedTurnSummary,
  RemoteSessionActivity,
  RemoteSessionMetrics,
  RemoteSessionPage,
  RemoteSessionSummary,
  RuntimeGoal,
  RuntimeEvent,
  RuntimeExecutionSettings,
  RuntimePrompt,
  RuntimeSession,
  RuntimeSettingsReplacement,
} from "../runtime/types.js";
import {
  isActiveShellCommandJob,
  ShellCommandJobManager,
  type ShellCommandJobManagerLike,
  type ShellCommandJobSnapshot,
} from "../shell/ShellCommandJobManager.js";
import {
  StateStore,
  type CardActionBinding,
  type ForkHistorySourceRecord,
  type MessageReactionRecord,
  type MessageReactionStatus,
  type QueuedPromptRecord,
  type PendingProviderSettings,
  type SessionRecord,
  type TurnAttemptRecord,
  type TurnAnchorRecord,
  type TurnRuntimeOriginRecord,
} from "../state/StateStore.js";
import { SessionOperationQueue } from "./SessionOperationQueue.js";
import type { PendingInboundMessage } from "../state/InboundMessageStore.js";
import type { ExecutionTrigger } from "../state/ExecutionProvenanceStore.js";
import { createId } from "../utils/id.js";
import { formatStorageSize } from "../utils/formatStorageSize.js";
import { truncateMiddle, truncateText } from "../utils/markdown.js";
import { firstPromptTitle, normalizeTaskTitle } from "../utils/taskTitle.js";
import { conversationImportPrompt, exportConversation } from "./ConversationExport.js";
import {
  executeShellCommand,
  type ShellCommandOptions,
  type ShellCommandResult,
} from "../utils/executeShellCommand.js";

interface LoadedSession {
  record: SessionRecord;
  runtime: AgentRuntime;
  session: RuntimeSession;
}

interface StartTurnOptions {
  trigger?: ExecutionTrigger;
  instructionId?: string;
  parentSourceTurnId?: string;
  executionGeneration?: number;
  scheduleRunId?: string;
  attemptId?: string;
  messageId?: string;
  displayPrompt?: string;
  workspaceRequestId?: string;
  onWorkspaceClaim?: () => void;
  onWorkspaceSubmitting?: () => void;
  preserveAttemptOnFailure?: boolean;
  approvedPlanTurnId?: string;
  responseContinuationTurnId?: string;
  recoveryContinuationTurnId?: string;
}

interface WorkspaceChatAccess {
  occupied: boolean;
  writers?: { name: string; pid: number }[];
  writerRevision?: string;
}

interface WorkspacePromptSubmission {
  requestId: string;
  edit?: { turn: string; head: string };
  expectedTurnId?: string;
  localImagePaths?: string[];
  files?: Array<{ fileName: string; filePath: string }>;
  quotes?: PromptQuote[];
  queuedPrompt?: QueuedPromptRecord;
  onClaim?: () => void;
  onSubmitting(): void;
  onPosted(): void;
}

interface PendingMessageReference {
  contextKey: string;
  userId?: string;
  attachmentMessageId?: string;
  attachmentPromise: Promise<IncomingMessage | undefined>;
  resolveAttachment: (message: IncomingMessage | undefined) => void;
}

interface MessageReferenceReservation {
  sourceMessageId: string;
  pending: PendingMessageReference;
}

interface PreparedTopicRootPrompt {
  text: string;
  localImagePaths?: string[];
  displayPrompt: string;
  injectedRootMessageId?: string;
}

interface ShellCommandJobMonitor {
  scheduler: CardUpdateScheduler<ShellCommandCardView>;
  timer: NodeJS.Timeout;
  refreshing: boolean;
}

interface AppServerReleaseCardTarget {
  contextKey: string;
  messageId: string;
}

interface AppServerReleaseSchedule {
  id: number;
  agentName: string;
  runtime: AgentRuntime;
  status: AppServerReleaseCardView["status"];
  blockingTaskCount: number;
  blockingTaskTitles: string[];
  targets: Map<string, AppServerReleaseCardTarget>;
  forced: boolean;
  releaseStarted?: boolean;
  error?: string;
  timer?: NodeJS.Timeout;
  inFlight?: Promise<void>;
}

interface RequestFailureDetails {
  requestId?: string;
  messageId?: string;
  actionId?: string;
  command?: string;
  phase?: string;
}

class PresentedRequestError extends Error {
  constructor(public readonly originalError: unknown) {
    super(originalError instanceof Error ? originalError.message : String(originalError), { cause: originalError });
    this.name = "PresentedRequestError";
  }
}

class InboundRecoverySupersededError extends Error {}

const MESSAGE_RECEIVED_REACTION = "OnIt";
const MESSAGE_COMPLETED_REACTION = "DONE";
const MESSAGE_FAILED_REACTION = "ERROR";
const MESSAGE_CANCELLED_REACTION = "CrossMark";
const INBOUND_MESSAGE_DELAY_WARNING_MS = 60_000;
const SESSION_PAGE_SIZE = 10;
const SESSION_PROMPT_PREVIEW_LENGTH = 50;
const DIRECTORY_PAGE_SIZE = 15;
const RESET_HISTORY_PAGE_SIZE = 10;
const REMOTE_TURN_HISTORY_REFRESH_INTERVAL_MS = 30_000;
const MAX_LLM_TURN_RETRIES = 3;
const QUEUED_PROMPT_RETRY_DELAY_MS = 5_000;
const RECOVERY_ACTIVITY_WINDOW_MS = 20 * 60 * 1_000;
const RECOVERY_RETRY_WINDOW_MS = 60_000;
const RECOVERY_HEARTBEAT_INTERVAL_MS = 60 * 1_000;
const RECOVERY_CONTINUATION_PROMPT = "上一轮因主机或 Agent Bot 重启而中断。请在当前会话和工作目录中继续完成尚未完成的任务，遵守已有用户要求。先核实已有执行结果，保留已完成的工作，不要重复已完成的操作；不要重新执行整条原始指令。";
const RECOVERY_RESULTS = {
  reattached: "已重新连接原轮次，正在继续监控执行；未重新执行原指令。",
  submitted: "已恢复此前确认尚未提交的请求，并提交执行。",
  completed: "重启恢复检查完成：原轮次已完成，未重新执行原指令。",
  failed: "重启恢复检查完成：原轮次已失败，未重新执行原指令。请查看执行详情后发送消息继续。",
  cancelled: "重启恢复检查完成：请求已提交，但原轮次已中断。为避免重复执行，未重新执行原指令，也未自动创建续跑轮次；请发送“继续”续跑。",
  continuing: "原轮次已中断，正在原任务中自动继续；未重新执行原指令。",
  unknown: "重启恢复检查未完成：原执行结果待核实，未重新执行原指令。请核实执行记录。",
} as const;
const SHELL_COMMAND_JOB_POLL_INTERVAL_MS = 1_000;
const SHELL_COMMAND_JOB_RELAUNCH_DELAY_MS = 5_000;
const APP_SERVER_RELEASE_POLL_INTERVAL_MS = 500;
const REFERENCE_INSTRUCTION_WINDOW_MS = 1_500;
const DEFAULT_MERGED_FORWARD_INSTRUCTION = "请参考以下内容回复用户";
const DEFAULT_REFERENCED_MESSAGE_INSTRUCTION = "请参考引用消息回复用户";
const TURN_STOP_REQUESTED_MESSAGE = "已发送停止信号，任务会自动停止。";
const TURN_RESET_STARTED_MESSAGE = "Reset 正在进行，请稍后。期间发送的消息会自动排队。";
const CREATE_TASK_STARTED_MESSAGE = "正在创建任务，请稍后。";
const CREATE_GROUP_STARTED_MESSAGE = "正在创建群聊和任务，请稍后。";
const FORK_TASK_STARTED_MESSAGE = "正在创建分支任务，请稍后。";
const FORK_GROUP_STARTED_MESSAGE = "正在创建分支群聊，请稍后。";
const LIST_SESSIONS_STARTED_MESSAGE = "正在读取任务列表，请稍后。";
const LIST_TURNS_STARTED_MESSAGE = "正在读取历史轮次，请稍后。";
const SWITCH_TASK_STARTED_MESSAGE = "正在切换任务，请稍后。";
const SWITCH_GROUP_STARTED_MESSAGE = "正在创建群聊并绑定所选任务，请稍后。";
const STATUS_STARTED_MESSAGE = "正在读取任务状态，请稍后。";
const GOAL_STARTED_MESSAGE = "正在处理 Goal，请稍后。";
const ARCHIVE_TASK_STARTED_MESSAGE = "正在归档任务，请稍后。";
const DISMISS_GROUP_STARTED_MESSAGE = "正在归档任务并解散群聊，请稍后。";
const SEND_FILE_STARTED_MESSAGE = "正在发送文件，请稍后。";
const CHANGE_TITLE_STARTED_MESSAGE = "正在修改任务标题，请稍后。";
const STOP_TASK_STARTED_MESSAGE = "正在停止任务，请稍后。";
const CLOSE_WRITER_STARTED_MESSAGE = "正在检查并关闭占用进程，请稍后。";
const REMOTE_SESSION_REFERENCE_PREFIX = "agent-runtime:";
const WINDOWS_DRIVES_DIRECTORY = "agentbot://windows-drives";
const IMAGE_FILE_EXTENSIONS = new Set([
  ".avif", ".bmp", ".gif", ".heic", ".heif", ".ico", ".jpeg", ".jpg", ".png", ".svg", ".tif", ".tiff", ".webp",
]);

interface AgentRemoteSession {
  agentName: string;
  runtime: AgentRuntime;
  remote: RemoteSessionSummary;
}

interface AgentRemoteSessionSummary {
  agentName: string;
  session: RemoteSessionSummary;
}

interface SessionsCardOptions {
  updateMessageId?: string;
  page?: number;
}

interface DirectoryBrowserOptions {
  updateMessageId?: string;
  page?: number;
}

interface StatusCardOptions {
  updateMessageId?: string;
  forceSwitchTaskId?: string;
}

interface ResetHistoryCardOptions {
  sessionReference?: string;
  cursor?: string;
  expectedSessionId?: string;
  updateMessageId?: string;
  page?: number;
}

interface ModelCardOptions {
  selection?: { model: string; context?: string; thinking?: string };
  modelPage?: number;
  expectedProvider?: string;
  sessionId?: string;
  updateMessageId?: string;
  quiet?: boolean;
}

interface ThinkingCardOptions extends ModelCardOptions {
  expectedModel?: string;
}

interface ExecutionSettingsCardOptions extends ModelCardOptions {
  notice?: string;
  warning?: string;
}

type SessionExecutionSettings = AgentExecutionDefaults & { modelBackendVariant?: string };

interface ProjectSessionReference {
  source?: SessionRecord;
  agentName: string;
  remoteSessionId: string;
  cwd: string;
  executionSettings: SessionExecutionSettings;
}

interface ForkSessionPlan {
  source?: SessionRecord;
  sourceLabel: string;
  runtime: AgentRuntime;
  agentName: string;
  remoteSessionId: string;
  lastTurnId: string;
  cwd: string;
  forkTitle: string;
  modelProvider?: string;
  model?: string;
  modelBackendVariant?: string;
  reasoningEffort?: string;
  permissionMode: PermissionMode;
  lastTurnStatus?: SessionRecord["lastTurnStatus"];
  sourceTurnPrompt?: string;
  sourceTurnStartedAt?: number;
  sourceTurnCompletedAt?: number;
  sourceWasRunning: boolean;
  forkedFromHistoricalTurn: boolean;
}

interface ForkSessionResult {
  record: SessionRecord;
  session: RuntimeSession;
}

interface ForkHistoryCursor {
  cursor?: string;
  anchorFound: boolean;
  tailTurnId?: string;
  loadedCount?: number;
  complete: boolean;
}

interface ForkGroupSessionPlan {
  plan: ForkSessionPlan;
  sourceDescription: string;
}

interface ResolvedThreadForkAnchor {
  anchor: TurnAnchorRecord;
  source: SessionRecord;
  snapshot?: TurnViewState;
}

interface CreatedFeishuGroupContext {
  chatId: string;
  contextKey: string;
  name: string;
}

interface CreatedFeishuTaskGroup {
  group: CreatedFeishuGroupContext;
  task: SessionRecord;
}

export interface ControlTaskGroupResult {
  sourceLocalSessionId: string;
  sourceTurnId?: string;
  group: CreatedFeishuGroupContext;
  task: SessionRecord;
}

export interface ControlTaskCloneResult {
  sourceLocalSessionId: string;
  contextFile: string;
  turnCount: number;
  task: SessionRecord;
  group?: CreatedFeishuGroupContext;
}

export interface ControlTaskReleaseResult {
  agentName: string;
  status: "waiting" | "released";
  blockingTaskCount: number;
}

export interface ProxyLifecycle {
  settings?: SettingsStore;
  canStartScheduledTasks?(): boolean;
  terminalUrl?(jobId: string): string | undefined;
  workspaceUrl?(projectCwd?: string, sessionId?: string): string | undefined;
  authorizeTerminal?(action: CardAction): Promise<string>;
  stopSafeRestartTerminal?(action: CardAction): Promise<string>;
  supervised?: boolean;
  restart(contextKey: string, force: boolean, replyTarget?: MessageReplyTarget): Promise<void>;
  cancelSafeRestart?(scheduleId: number): Promise<boolean>;
  forceSafeRestart?(scheduleId: number): Promise<boolean>;
  cancelAutomaticUpdate?(action: CardAction): Promise<void>;
  startAutomaticUpdateNow?(action: CardAction): void;
  showUpdates?(contextKey: string, userId?: string): Promise<void>;
  selectUpdate?(action: CardAction, replyTarget?: MessageReplyTarget): Promise<void>;
  rememberFeishuUserOpenId?(userOpenId: string): Promise<void> | void;
}

export type ShellCommandExecutor = (
  command: string,
  cwd: string,
  options?: ShellCommandOptions,
) => Promise<ShellCommandResult>;
export interface WindowsDriveInfo {
  root: string;
  label?: string;
  driveType?: string;
}

export type WindowsDriveLister = () => Promise<WindowsDriveInfo[]>;

export class ProxySessionController {
  private readonly router = new CommandRouter();
  private readonly cardRenderer = new CardRenderer();
  private readonly messageQueues = new Map<string, Promise<void>>();
  private readonly groupRenames = new SessionOperationQueue();
  private readonly groupRenameEchoes = new Set<string>();
  private readonly workspacePromptDeliveries = new Map<string, Promise<boolean>>();
  private readonly switchGroupOperations = new Set<string>();
  private readonly sessionLoads = new Map<string, Promise<LoadedSession>>();
  private readonly settingsOnlySessions = new Set<string>();
  private readonly queuedPromptStarts = new Map<string, Promise<void>>();
  private readonly queuedPromptCards = new Map<string, Map<string, string>>();
  private readonly queuedPromptCardWrites = new Map<string, Promise<void>>();
  private readonly settingsOperations = new SessionOperationQueue();
  private readonly archivingWorkspaceTasks = new Set<string>();
  private readonly releasingWorkspaceTasks = new Set<string>();
  private readonly globalSettingsOperations = new SessionOperationQueue();
  // Loads may run inside settingsOperations; never acquire that queue while hydrating.
  private readonly sessionHydrationOperations = new SessionOperationQueue();
  private readonly sessionResets = new Map<string, Promise<void>>();
  private readonly resetHistoryOperations = new Map<string, string>();
  private readonly remoteTurnHistoryRefreshes = new Map<string, number>();
  private readonly turnHistoryHydrations = new Map<string, Promise<boolean>>();
  private readonly turnDetailHydrations = new Map<string, Promise<TurnViewState | undefined>>();
  private readonly forkHistoryCursors = new Map<string, ForkHistoryCursor>();
  private readonly lastSessionListings = new Map<string, string[]>();
  private readonly threadInitializations = new Map<string, Promise<void>>();
  private readonly llmRetryingSessions = new Set<string>();
  private readonly responseContinuations = new Map<string, { turnId: string; abort: AbortController }>();
  private readonly planHandoffs = new Map<string, string>();
  private readonly retriedFailureTurnIds = new Set<string>();
  private readonly queuedPromptRetryTimers = new Map<string, NodeJS.Timeout>();
  private readonly recoveryRetryTimers = new Map<string, NodeJS.Timeout>();
  private readonly recoveryRetryStartedAt = new Map<string, number>();
  private readonly recoveredLiveAttempts = new Set<string>();
  private readonly recoveryResultNotices = new Set<string>();
  private readonly recoverySupersededSessions = new Set<string>();
  private readonly restartPausing = new Map<string, Promise<void>>();
  private readonly restartResumeTurns = new Set<string>();
  private readonly startingTurns = new Set<string>();
  private recoveryClosed = false;
  private readonly pendingMessageReferences = new Map<string, PendingMessageReference>();
  private readonly relatedReactionMessageIds = new Map<string, string[]>();
  private readonly shellCommandJobMonitors = new Map<string, ShellCommandJobMonitor>();
  private readonly appServerReleaseSchedules = new Map<string, AppServerReleaseSchedule>();
  private nextAppServerReleaseScheduleId = 1;
  private readonly unsubscribe: Array<() => void> = [];
  private readonly recoveryActivityHeartbeat: NodeJS.Timeout;
  private startupRecovery?: Promise<void>;
  private queuedPromptsRestored = false;
  private inboundPaused = false;
  private readonly inboundInFlight = new Map<string, { receiptId?: string; recovery?: PendingInboundMessage }>();
  private inboundActionsInFlight = 0;
  private readonly approvals: ApprovalService;

  constructor(
    private readonly config: AppConfig,
    private readonly store: StateStore,
    private readonly runtimes: AgentRuntimeRegistry,
    private readonly outbound: OutboundRouter,
    private readonly logger: Logger,
    private readonly lifecycle?: ProxyLifecycle,
    private readonly shellCommandExecutor: ShellCommandExecutor = executeShellCommand,
    private readonly windowsDriveLister: WindowsDriveLister = listWindowsDriveRoots,
    private readonly shellCommandJobs: ShellCommandJobManagerLike = new ShellCommandJobManager(
      path.join(path.dirname(config.storage.sqlitePath), "command-jobs"),
    ),
    private readonly threadWriterProcesses: ThreadWriterProcessController = new SystemThreadWriterProcessController(),
    private readonly referenceInstructionWindowMs = REFERENCE_INSTRUCTION_WINDOW_MS,
  ) {
    this.store.identity.bindFeishuOwner(config.feishu.userOpenId);
    this.approvals = new ApprovalService(sessionId => {
      const task = this.store.getSession(sessionId), turnId = task?.lastTurnId;
      const state = turnId ? this.store.getTurnSnapshot(turnId) as TurnViewState | undefined : undefined;
      return state?.approval && state.status === "waiting_for_approval" ? { turnId: state.turnId, request: state.approval } : undefined;
    }, async (sessionId, requestId, decision) => {
      const task = this.store.getSession(sessionId);
      if (!task || task.status === "closed") throw new Error("任务已结束。");
      const loaded = await this.loadSession(task);
      await loaded.runtime.respondToApproval(sessionId, requestId, decision);
    }, this.store.approvals);
    for (const [, runtime] of this.runtimes.entries()) {
      this.unsubscribe.push(
        runtime.onEvent((event) => {
          // Both Workspace stores subscribe to the same App Server. Only the owning controller may record an event.
          if (isTemporaryWorkspaceTask(event.sessionId) !== Boolean(this.store.inMemory)) return;
          void this.handleRuntimeEvent(event).catch((error: unknown) => {
            this.logger.warn({ error, event: this.store.inMemory ? event.type : event }, "Failed to present runtime event.");
          });
        }),
      );
    }
    this.restorePersistedSessionRoutes();
    void this.restorePersistedMessageReactions().catch((error: unknown) => {
      this.logger.warn({ error }, "Failed to restore persisted message reaction statuses.");
    });
    this.recoveryActivityHeartbeat = setInterval(
      () => this.persistActiveTurnHeartbeats(),
      RECOVERY_HEARTBEAT_INTERVAL_MS,
    );
    this.recoveryActivityHeartbeat.unref?.();
  }

  async onMessage(message: IncomingMessage): Promise<void> {
    if (!message.contextKey.startsWith("console:") && !allowsFeishuUser(this.config, message.userId)) {
      this.logger.debug(
        { messageId: message.messageId },
        "Ignored a Feishu message from a non-owner before acknowledgement.",
      );
      return;
    }
    if (
      message.chatType === "group"
      && this.store.chatRequiresMention(baseChatContextKey(message.contextKey))
      && message.mentionedBot !== true
    ) {
      this.logger.debug(
        { messageId: message.messageId, contextKey: message.contextKey },
        "Ignored an unmentioned message from a muted Lark group.",
      );
      return;
    }
    const currentId = this.store.getUserContext(message.contextKey)?.currentSessionId;
    if (!this.store.inboundMessages.claim(message, currentId, currentId ? this.store.executionGeneration(currentId) : 0)) return;
    if (!this.acceptingInboundMessages) return;
    await this.processAcceptedMessage(message);
  }

  get acceptingInboundMessages(): boolean {
    return !this.inboundPaused && !this.recoveryClosed;
  }

  get pendingInboundMessages(): number {
    return this.inboundInFlight.size + this.inboundActionsInFlight;
  }

  pauseInboundMessages(): void {
    this.inboundPaused = true;
  }

  resumeInboundMessages(): void {
    this.inboundPaused = false;
  }

  private async processAcceptedMessage(message: IncomingMessage, recovery?: PendingInboundMessage): Promise<void> {
    const processing = { receiptId: message.messageId, recovery };
    this.inboundInFlight.set(message.messageId, processing);
    try {
      await this.handleAcceptedMessage(message, recovery);
    } finally {
      this.inboundInFlight.delete(message.messageId);
      if (!this.recoveryClosed && processing.receiptId) this.store.inboundMessages.finish(processing.receiptId);
    }
  }

  private async handleAcceptedMessage(message: IncomingMessage, recovery?: PendingInboundMessage): Promise<void> {
    let forwardedImages: Array<{ messageId: string; imageKey: string }> = [];
    let forwardedFiles: Array<{ messageId: string; fileKey: string; fileName: string }> = [];
    let coalescedForwardAttachment = false;
    if (!message.text.trim().startsWith("/")) {
      const currentId = this.store.getUserContext(message.contextKey)?.currentSessionId;
      if (currentId && !this.store.isPausedForRestart(currentId)) this.recoverySupersededSessions.add(currentId);
    }
    const acceptedAt = Date.now();
    const receivedAt = message.receivedAt ?? acceptedAt;
    const deliveryDelayMs = message.createdAt === undefined
      ? 0 : Math.max(0, receivedAt - message.createdAt);
    const dispatchDelayMs = Math.max(0, acceptedAt - receivedAt);
    if (deliveryDelayMs + dispatchDelayMs >= INBOUND_MESSAGE_DELAY_WARNING_MS) {
      this.logger.warn(
        {
          messageId: message.messageId,
          eventId: message.eventId,
          contextKey: message.contextKey,
          messageCreatedAt: message.createdAt,
          receivedAt,
          acceptedAt,
          deliveryDelayMs,
          dispatchDelayMs,
        },
        "Accepted a delayed Feishu message.",
      );
    }
    const attachmentReservation = !recovery && this.reserveReferenceInstruction(message);
    const pendingReference = !recovery && !attachmentReservation && isReferenceSource(message)
      ? this.registerPendingReference(message)
      : undefined;
    try {
      const previous = recovery && this.store.getMessageReaction(message.messageId);
      const acknowledged = previous?.status === "pending" && previous.emojiType === MESSAGE_RECEIVED_REACTION;
      const reactionId = acknowledged ? undefined : await this.outbound.addReaction(
        message.contextKey,
        message.messageId,
        MESSAGE_RECEIVED_REACTION,
      );
      if (this.recoveryClosed) return;
      if (reactionId) {
        this.store.saveMessageReaction(message.messageId, message.contextKey, reactionId, MESSAGE_RECEIVED_REACTION);
      }
    } catch (error) {
      this.logger.warn(
        { error, messageId: message.messageId, contextKey: message.contextKey },
        "Failed to acknowledge the incoming Feishu message with a reaction.",
      );
    }
    await this.waitForCurrentSessionReset(message.contextKey);
    if (this.recoveryClosed) return;
    if (recovery && !this.canRecoverInbound(recovery)) {
      await this.reportUnprocessedMessage(message, "已有后续指令或任务状态发生变化");
      return;
    }
    if (attachmentReservation && this.completeReferenceInstruction(message, attachmentReservation)) {
      this.store.audit(message.contextKey, "referenced_message_coalesced", {
        messageId: message.messageId,
        parentMessageId: message.parentMessageId,
      });
      return;
    }
    if (message.chatType === "p2p" && message.userId?.startsWith("ou_")) {
      try {
        await this.lifecycle?.rememberFeishuUserOpenId?.(message.userId);
      } catch (error) {
        this.logger.warn(
          { error, messageId: message.messageId },
          "Failed to persist the first private-chat Lark user Open ID.",
        );
      }
    }
    if (message.chatId && message.chatType) {
      const chatContextKey = baseChatContextKey(message.contextKey);
      this.store.recordChatContext(chatContextKey, message.chatType);
      this.store.markChatActive(chatContextKey);
    }
    const savedInstruction = recovery?.source ? message : undefined;
    if (recovery?.source) message = recovery.source;
    if ((pendingReference || savedInstruction) && !message.mergedForwardMessageId) {
      const sourceMessage = message;
      const attachment = savedInstruction ?? (pendingReference
        ? await this.waitForReferenceInstruction(message.messageId, pendingReference) : undefined);
      if (this.recoveryClosed) return;
      if (attachment) {
        coalescedForwardAttachment = true;
        const sourceText = sourceMessage.text.trim();
        const instruction = normalizeFeishuPostText(attachment.displayText ?? attachment.text)
          || (sourceText ? DEFAULT_REFERENCED_MESSAGE_INSTRUCTION : defaultResourcePrompt(sourceMessage));
        forwardedImages = (sourceMessage.images ?? []).map((image) => ({
          messageId: sourceMessage.messageId,
          imageKey: image.imageKey,
        }));
        forwardedFiles = (sourceMessage.files ?? []).map((file) => ({
          messageId: sourceMessage.messageId,
          fileKey: file.fileKey,
          fileName: file.fileName,
        }));
        message = {
          ...attachment,
          text: sourceText ? referencedMessagePrompt(instruction, sourceText) : instruction,
          displayText: instruction,
        };
        this.relatedReactionMessageIds.set(message.messageId, [sourceMessage.messageId]);
      }
    }
    if (message.mergedForwardMessageId) {
      const mergedForwardMessage = message;
      const mergedForwardResult = this.outbound.readMergedForward(
        message.contextKey,
        message.mergedForwardMessageId,
      ).then(
        (content) => ({ content } as const),
        (error: unknown) => ({ error } as const),
      );
      const attachment = pendingReference
        ? await this.waitForReferenceInstruction(
            message.messageId,
            pendingReference,
          )
        : savedInstruction;
      if (attachment) {
        coalescedForwardAttachment = true;
        const instruction = normalizeFeishuPostText(attachment.displayText ?? attachment.text)
          || ((attachment.images?.length ?? 0) > 0 ? "请查看附带的内容。" : "请结合参考聊天记录处理。");
        message = {
          ...attachment,
          text: instruction,
          displayText: instruction,
        };
        this.relatedReactionMessageIds.set(message.messageId, [mergedForwardMessage.messageId]);
      }
      const result = await mergedForwardResult;
      if (this.recoveryClosed) return;
      if ("error" in result) {
        const replyTarget = message.replyInThread
          ? { messageId: message.messageId, replyInThread: true as const }
          : undefined;
        await this.finalizeStandaloneMessageReaction(message.messageId, "failed");
        const detail = result.error instanceof Error ? result.error.message : String(result.error);
        await this.outbound.withReplyTarget(
          message.contextKey,
          replyTarget,
          () => this.sendError(message.contextKey, new Error(`无法读取合并转发消息：${detail}`), {
            requestId: message.messageId,
            messageId: message.messageId,
            phase: "merged_forward_read",
          }),
        );
        return;
      }
      const instruction = message.displayText ?? DEFAULT_MERGED_FORWARD_INSTRUCTION;
      forwardedImages = result.content.images;
      forwardedFiles = result.content.files;
      message = {
        ...message,
        displayText: instruction,
        text: mergedForwardPrompt(instruction, result.content.text),
      };
    }
    const referencedMessageId = coalescedForwardAttachment ? undefined : quotedMessageId(message);
    if (referencedMessageId) {
      try {
        const referenced = await this.resolveReferencedMessage(message.contextKey, referencedMessageId);
        if (this.recoveryClosed) return;
        const instruction = normalizeFeishuPostText(message.displayText ?? message.text)
          || DEFAULT_REFERENCED_MESSAGE_INSTRUCTION;
        forwardedImages = [...referenced.images, ...forwardedImages];
        forwardedFiles = [...referenced.files, ...forwardedFiles];
        message = {
          ...message,
          displayText: instruction,
          text: referencedMessagePrompt(instruction, referenced.text),
        };
      } catch (error) {
        if (this.recoveryClosed) return;
        const replyTarget = message.replyInThread
          ? { messageId: message.messageId, replyInThread: true as const }
          : undefined;
        await this.finalizeStandaloneMessageReaction(message.messageId, "failed");
        const detail = error instanceof Error ? error.message : String(error);
        await this.outbound.withReplyTarget(
          message.contextKey,
          replyTarget,
          () => this.sendError(message.contextKey, new Error(`无法读取引用消息：${detail}`), {
            requestId: message.messageId,
            messageId: message.messageId,
            phase: "referenced_message_read",
          }),
        );
        return;
      }
    }
    const replyTarget = message.replyInThread
      ? { messageId: message.messageId, replyInThread: true as const }
      : undefined;
    const imageReferences = deduplicateImageReferences([
      ...forwardedImages,
      ...(message.images ?? []).map((image) => ({ messageId: message.messageId, imageKey: image.imageKey })),
    ]);
    const fileReferences = deduplicateFileReferences([
      ...forwardedFiles,
      ...(message.files ?? []).map((file) => ({
        messageId: message.messageId,
        fileKey: file.fileKey,
        fileName: file.fileName,
      })),
    ]);
    const imageCount = imageReferences.length;
    const fileCount = fileReferences.length;
    this.store.audit(message.contextKey, "incoming_message", {
      messageId: message.messageId,
      eventId: message.eventId,
      messageCreatedAt: message.createdAt,
      receivedAt: message.receivedAt,
      text: message.text,
      ...(imageCount > 0 ? { imageCount } : {}),
      ...(fileCount > 0 ? { fileCount } : {}),
    });
    let localImagePaths: string[] | undefined;
    if (imageCount > 0) {
      try {
        localImagePaths = await Promise.all(imageReferences.map((image) =>
          this.outbound.downloadImage(message.contextKey, image.messageId, image.imageKey)));
        if (this.recoveryClosed) return;
      } catch (error) {
        if (this.recoveryClosed) return;
        await this.finalizeStandaloneMessageReaction(message.messageId, "failed");
        await this.outbound.withReplyTarget(
          message.contextKey,
          replyTarget,
          () => this.sendError(message.contextKey, error, {
            requestId: message.messageId,
            messageId: message.messageId,
            phase: "image_download",
          }),
        );
        return;
      }
    }
    if (fileCount > 0) {
      try {
        const downloadedFiles = await Promise.all(fileReferences.map(async (file) => ({
          fileName: file.fileName,
          filePath: await this.outbound.downloadFile(
            message.contextKey,
            file.messageId,
            file.fileKey,
            file.fileName,
          ),
        })));
        if (this.recoveryClosed) return;
        const instruction = message.text.trim() || defaultResourcePromptFromCounts(imageCount, fileCount);
        message = {
          ...message,
          displayText: message.displayText ?? instruction,
          text: appendDownloadedFiles(instruction, downloadedFiles),
        };
      } catch (error) {
        if (this.recoveryClosed) return;
        await this.finalizeStandaloneMessageReaction(message.messageId, "failed");
        await this.outbound.withReplyTarget(
          message.contextKey,
          replyTarget,
          () => this.sendError(message.contextKey, error, {
            requestId: message.messageId,
            messageId: message.messageId,
            phase: "file_download",
          }),
        );
        return;
      }
    }
    let command: Command;
    try {
      const resourceCount = imageCount + fileCount;
      command = resourceCount > 0 && !message.text.trimStart().startsWith("/")
        ? { type: "prompt", text: message.text.trim() || defaultResourcePromptFromCounts(imageCount, fileCount) }
        : this.router.parse(message.text);
    } catch (error) {
      await this.finalizeStandaloneMessageReaction(message.messageId, "failed");
      await this.outbound.withReplyTarget(
        message.contextKey,
        replyTarget,
        () => this.sendError(message.contextKey, error, {
          requestId: message.messageId,
          messageId: message.messageId,
          phase: "command_parse",
        }),
      );
      return;
    }
    if (command.type !== "prompt") {
      this.store.inboundMessages.beginDispatch(message.messageId);
      this.logger.info(
        {
          requestId: message.messageId,
          messageId: message.messageId,
          contextKey: message.contextKey,
          command: command.type,
        },
        "Processing Agent Bot command.",
      );
    }
    // Operational and read-only commands bypass the prompt queue, but still wait for a Reset binding change.
    if (isQueueIndependentCommand(command)) {
      await this.outbound.withReplyTarget(message.contextKey, replyTarget, async () => {
        try {
          await this.waitForCurrentSessionReset(message.contextKey);
          if (this.recoveryClosed) return;
          if (recovery && !this.canRecoverInbound(recovery)) {
            await this.reportUnprocessedMessage(message, "已有后续指令或任务状态发生变化");
            return;
          }
          if (command.type === "prompt") await this.ensureThreadFork(message);
          await this.execute(
            message.contextKey,
            command,
            message.messageId,
            replyTarget,
            localImagePaths,
            message.userId,
            message,
          );
          if (!commandDefersReactionFinalization(command)) {
            await this.finalizeStandaloneMessageReaction(message.messageId, "completed");
          }
        } catch (error) {
          await this.finalizeStandaloneMessageReaction(message.messageId, "failed");
          await this.sendError(message.contextKey, error, {
            requestId: message.messageId,
            messageId: message.messageId,
            command: command.type,
            phase: "command_execute",
          });
        }
      });
      return;
    }

    const previous = this.messageQueues.get(message.contextKey) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(async () => {
      await this.waitForCurrentSessionReset(message.contextKey);
      return this.outbound.withReplyTarget(message.contextKey, replyTarget, async () => {
        try {
          if (this.recoveryClosed) return;
          if (recovery && !this.canRecoverInbound(recovery)) {
            await this.reportUnprocessedMessage(message, "已有后续指令或任务状态发生变化");
            return;
          }
          let executableCommand = command;
          let executableImagePaths = localImagePaths;
          let executableMessage = message;
          let injectedRootMessageId: string | undefined;
          let recentContextIds: string[] = [];
          if (command.type === "prompt") {
            await this.ensureThreadFork(message);
            const prepared = await this.prepareTopicRootPrompt(message, command.text, localImagePaths);
            const recent = await this.prepareMutedGroupContext(message, prepared.text, prepared.localImagePaths);
            executableCommand = { ...command, text: recent.text };
            executableImagePaths = recent.localImagePaths;
            recentContextIds = recent.messageIds;
            executableMessage = { ...message, displayText: prepared.displayPrompt };
            injectedRootMessageId = prepared.injectedRootMessageId;
          }
          if (this.recoveryClosed) return;
          this.assertInboundRecoveryCurrent(message.messageId);
          await this.execute(
            message.contextKey,
            executableCommand,
            message.messageId,
            replyTarget,
            executableImagePaths,
            message.userId,
            executableMessage,
          );
          if (command.type === "prompt" && message.chatType === "group" && message.mentionedBot
            && this.store.chatRequiresMention(baseChatContextKey(message.contextKey))) {
            const current = this.currentSession(message.contextKey);
            if (current) {
              try {
                this.store.rememberRecentContextMessages(current.localSessionId, current.remoteSessionId ?? "", message.contextKey, message.messageId,
                  [...recentContextIds, message.messageId, ...[referencedMessageId, injectedRootMessageId].filter((id): id is string => Boolean(id))]);
              } catch (error) {
                this.logger.warn({ error, localSessionId: current.localSessionId, messageId: message.messageId },
                  "Failed to save recent context receipts after accepting the prompt.");
              }
            }
          }
          if (injectedRootMessageId) {
            const current = this.currentSession(message.contextKey);
            if (current) {
              this.store.audit(message.contextKey, "topic_root_injected", {
                localSessionId: current.localSessionId,
                rootMessageId: injectedRootMessageId,
                promptMessageId: message.messageId,
              });
            }
          }
          if (!commandDefersReactionFinalization(command)) {
            await this.finalizeStandaloneMessageReaction(message.messageId, "completed");
          }
        } catch (error) {
          if (this.recoveryClosed) return;
          if (error instanceof InboundRecoverySupersededError) {
            await this.reportUnprocessedMessage(message, "已有后续指令或任务状态发生变化");
            return;
          }
          await this.finalizeStandaloneMessageReaction(message.messageId, "failed");
          await this.sendError(message.contextKey, error, {
            requestId: message.messageId,
            messageId: message.messageId,
            command: command.type,
            phase: "command_execute",
          });
        }
      });
    });
    this.messageQueues.set(message.contextKey, next);
    await next;
    if (this.messageQueues.get(message.contextKey) === next) this.messageQueues.delete(message.contextKey);
  }

  async onCardAction(action: CardAction): Promise<void> {
    this.inboundActionsInFlight += 1;
    try {
      await this.handleCardAction(action);
    } finally {
      this.inboundActionsInFlight -= 1;
    }
  }

  private async handleCardAction(action: CardAction): Promise<void> {
    if (!allowsFeishuUser(this.config, action.userId)) {
      this.logger.debug(
        { actionId: action.actionId },
        "Ignored a Feishu card action from a non-owner.",
      );
      return;
    }
    if (this.inboundPaused || this.recoveryClosed) {
      await this.outbound.sendText(action.contextKey, "Agent Bot 正在重启，请恢复在线后重新操作。");
      return;
    }
    if (!this.store.claimInboundEvent(action.actionId, "card_action")) return;
    let resolvedAction: CardAction;
    try {
      resolvedAction = this.resolveCardActionBinding(action);
    } catch (error) {
      await this.sendError(action.contextKey, error, {
        requestId: action.actionId,
        actionId: action.actionId,
        phase: "card_action_resolve",
      });
      return;
    }
    const contextKey = this.cardActionContextKey(resolvedAction);
    const scopedAction = contextKey === resolvedAction.contextKey
      ? resolvedAction
      : { ...resolvedAction, contextKey };
    if (["settings_provider_select", "settings_model_select", "settings_thinking_select", "settings_permission_select",
      "model_select", "turn_cancel", "session_stop", "turn_reset"].includes(String(scopedAction.value.action ?? ""))) {
      const sessionId = String(scopedAction.value.sessionId ?? "")
        || this.store.getUserContext(contextKey)?.currentSessionId;
      if (sessionId && this.store.getSessionForContext(sessionId, contextKey)) this.recoverySupersededSessions.add(sessionId);
    }
    const replyTarget = isThreadContextKey(contextKey) && action.messageId
      ? { messageId: action.messageId, replyInThread: true as const }
      : undefined;

    await this.outbound.withReplyTarget(contextKey, replyTarget, async () => {
      try {
        const kind = String(scopedAction.value.action ?? "");
        if (kind.startsWith("bot_settings_")) {
          await this.handleSettingsAction(scopedAction, replyTarget);
        } else if (kind.startsWith("schedule_")) {
          await this.handleScheduleAction(scopedAction, replyTarget);
        } else if (kind === "terminal_authorize") {
          if (!this.lifecycle?.authorizeTerminal) throw new Error("网页终端未启用。");
          await this.outbound.sendText(contextKey, await this.lifecycle.authorizeTerminal(scopedAction));
        } else if (kind === "safe_restart_terminal_stop") {
          if (!this.lifecycle?.stopSafeRestartTerminal) throw new Error("网页终端未启用。");
          await this.outbound.sendText(contextKey, await this.lifecycle.stopSafeRestartTerminal(scopedAction));
        } else if (kind === "agentbot_update_cancel") {
          if (!this.lifecycle?.cancelAutomaticUpdate) throw new Error("自动更新功能未启用。");
          await this.lifecycle.cancelAutomaticUpdate(scopedAction);
        } else if (kind === "agentbot_update_now") {
          if (!this.lifecycle?.startAutomaticUpdateNow) throw new Error("自动更新功能未启用。");
          this.lifecycle.startAutomaticUpdateNow(scopedAction);
        } else if (kind === "agentbot_update_select") {
          if (!this.lifecycle?.selectUpdate) throw new Error("当前运行方式不支持在线更新。");
          await this.lifecycle.selectUpdate(scopedAction, replyTarget);
        } else if (kind === "help_command") {
          await this.executeHelpCommandAction(scopedAction, contextKey, replyTarget);
        } else if (kind === "turn_details") {
          const turnId = String(scopedAction.value.turnId ?? "");
          await this.loadTurnDetails(turnId);
          await this.outbound.showDetails(contextKey, turnId);
        } else if (kind === "activity_history") {
          const requestedPage = String(scopedAction.value.page ?? "0");
          const numericPage = Number(requestedPage);
          await this.outbound.showActivityPage(
            contextKey,
            String(scopedAction.value.turnId ?? ""),
            requestedPage === "latest" ? "latest" : Number.isFinite(numericPage) ? numericPage : 0,
            requiredCardMessageId(scopedAction.messageId),
          );
        } else if (kind === "turn_cancel") {
          const sessionId = String(scopedAction.value.sessionId ?? "");
          await this.cancelSession(this.requireSession(contextKey, sessionId));
        } else if (kind === "shell_command_cancel") {
          await this.cancelShellCommandJob(
            contextKey,
            String(scopedAction.value.jobId ?? ""),
          );
        } else if (kind === "thread_writer_close") {
          await this.closeThreadWriter(scopedAction, contextKey);
        } else if (kind === "thread_writer_fork") {
          const sessionId = String(scopedAction.value.sessionId ?? "");
          const threadId = String(scopedAction.value.threadId ?? "");
          const record = this.requireSession(contextKey, sessionId);
          if (!threadId || record.remoteSessionId !== threadId) {
            throw new Error("任务占用卡片已经失效，请重新发送消息获取最新状态。");
          }
          await this.forkSessionReference(contextKey, sessionId);
        } else if (kind === "app_server_release_now") {
          await this.releaseAppServerNow(scopedAction);
        } else if (kind === "app_server_release_cancel") {
          await this.cancelAppServerRelease(scopedAction);
        } else if (kind === "turn_reset") {
          const sessionId = String(scopedAction.value.sessionId ?? "");
          const turnId = String(scopedAction.value.turnId ?? "");
          if (scopedAction.value.cardView === "reset_history") {
            await this.resetFromHistoryCard(
              contextKey,
              sessionId,
              turnId,
              requiredCardMessageId(scopedAction.messageId),
              resetHistoryPageValue(scopedAction.value.page),
            );
          } else {
            await this.resetCurrentSessionToTurn(contextKey, sessionId, turnId);
          }
        } else if (kind === "turn_reset_page") {
          await this.openResetHistory(contextKey, {
            expectedSessionId: String(scopedAction.value.sessionId ?? ""),
            updateMessageId: requiredCardMessageId(scopedAction.messageId),
            page: resetHistoryPageValue(scopedAction.value.page),
          });
        } else if (kind === "queued_prompt_cancel") {
          await this.cancelQueuedPrompt(scopedAction);
        } else if (kind === "safe_restart_force") {
          const scheduleId = Number(scopedAction.value.scheduleId);
          if (!Number.isSafeInteger(scheduleId) || scheduleId <= 0) {
            throw new Error("安全重启卡片无效，请使用最新的状态卡片。");
          }
          if (!this.lifecycle?.forceSafeRestart) {
            throw new Error("当前运行方式不支持立即重启。");
          }
          const restarted = await this.lifecycle.forceSafeRestart(scheduleId);
          if (!restarted) {
            await this.outbound.sendText(contextKey, "该安全重启计划已失效，请查看最新状态卡片。");
          }
        } else if (kind === "safe_restart_cancel") {
          const scheduleId = Number(scopedAction.value.scheduleId);
          if (!Number.isSafeInteger(scheduleId) || scheduleId <= 0) {
            throw new Error("安全重启卡片无效，请使用最新的状态卡片。");
          }
          if (!this.lifecycle?.cancelSafeRestart) {
            throw new Error("当前运行方式不支持取消安全重启。");
          }
          const cancelled = await this.lifecycle.cancelSafeRestart(scheduleId);
          if (!cancelled) {
            await this.outbound.sendText(contextKey, "该安全重启计划已失效，请查看最新状态卡片。");
          }
        } else if (kind === "directory_open" || kind === "directory_page") {
          await this.openDirectoryBrowser(
            contextKey,
            directoryActionPath(scopedAction.value.directory),
            {
              updateMessageId: requiredCardMessageId(scopedAction.messageId),
              page: kind === "directory_page" ? directoryPageValue(scopedAction.value.page) : 0,
            },
          );
        } else if (kind === "directory_send_file") {
          const filePath = directoryFileActionPath(scopedAction.value.filePath);
          await this.assertSendableFile(filePath);
          await this.outbound.sendText(contextKey, SEND_FILE_STARTED_MESSAGE);
          await this.outbound.sendFile(contextKey, filePath);
        } else if (kind === "directory_new_folder_prompt") {
          const directory = directoryActionPath(scopedAction.value.directory);
          await this.assertBrowsableDirectory(directory);
          await this.outbound.updateInteractiveCard(
            contextKey,
            requiredCardMessageId(scopedAction.messageId),
            this.cardRenderer.renderDirectoryNewFolderCard({
              directory,
              displayDirectory: abbreviateHomeDirectory(directory),
              contextKey,
              page: directoryPageValue(scopedAction.value.page),
            }),
          );
        } else if (kind === "directory_new_folder_submit") {
          await this.createDirectoryFromCard(contextKey, scopedAction);
        } else if (kind === "directory_new_folder_cancel") {
          await this.openDirectoryBrowser(
            contextKey,
            directoryActionPath(scopedAction.value.directory),
            {
              updateMessageId: requiredCardMessageId(scopedAction.messageId),
              page: directoryPageValue(scopedAction.value.page),
            },
          );
        } else if (kind === "directory_new" || kind === "directory_new_group") {
          const directory = directoryActionPath(scopedAction.value.directory);
          await this.assertBrowsableDirectory(directory);
          await this.execute(
            contextKey,
            kind === "directory_new"
              ? { type: "new", cwd: directory }
              : { type: "newgroup", cwd: directory },
            undefined,
            replyTarget,
            undefined,
            scopedAction.userId,
          );
        } else if (kind === "session_page") {
          await this.refreshSessionsCardFromAction(scopedAction);
        } else if (kind === "session_switch") {
          const sessionId = String(scopedAction.value.sessionId ?? "");
          await this.switchSession(contextKey, sessionId);
          if (scopedAction.value.cardView === "status") await this.refreshStatusCardFromAction(scopedAction);
          else await this.refreshSessionsCardFromAction(scopedAction, { page: 0 });
        } else if (kind === "session_fork") {
          const sessionId = String(scopedAction.value.sessionId ?? "");
          await this.forkSessionReference(contextKey, sessionId);
          await this.refreshSessionsCardFromAction(scopedAction, { page: 0 });
        } else if (kind === "session_switch_group") {
          await this.switchSessionReferenceToFeishuGroup(contextKey, String(scopedAction.value.sessionId ?? ""), scopedAction.userId);
          await this.refreshSessionsCardFromAction(scopedAction);
        } else if (kind === "session_fork_group") {
          const sessionId = String(scopedAction.value.sessionId ?? "");
          await this.forkSessionReferenceToFeishuGroup(contextKey, sessionId, scopedAction.userId);
          await this.refreshSessionsCardFromAction(scopedAction);
        } else if (kind === "session_new") {
          const sessionId = String(scopedAction.value.sessionId ?? "");
          await this.outbound.sendText(contextKey, CREATE_TASK_STARTED_MESSAGE);
          await this.createProjectSessionFromReference(contextKey, sessionId);
          await this.refreshSessionsCardFromAction(scopedAction, { page: 0 });
        } else if (kind === "session_new_group") {
          const sessionId = String(scopedAction.value.sessionId ?? "");
          await this.outbound.sendText(contextKey, CREATE_GROUP_STARTED_MESSAGE);
          await this.createFeishuGroupFromReference(contextKey, sessionId, scopedAction.userId);
          await this.refreshSessionsCardFromAction(scopedAction);
        } else if (kind === "session_archive") {
          const sessionId = String(scopedAction.value.sessionId ?? "");
          await this.archiveSessionReference(contextKey, sessionId, {
            announce: true,
            source: "sessions_card",
          });
          await this.refreshSessionsCardFromAction(scopedAction);
        } else if (kind === "group_dismiss_keep") {
          this.assertDismissGroupRequester(scopedAction);
          await this.outbound.updateInteractiveCard(
            contextKey,
            requiredCardMessageId(scopedAction.messageId),
            this.cardRenderer.renderDismissGroupKept(),
          );
        } else if (kind === "group_dismiss_confirm") {
          this.assertDismissGroupRequester(scopedAction);
          await this.outbound.sendText(contextKey, DISMISS_GROUP_STARTED_MESSAGE);
          await this.dismissGroupAndArchiveTask(
            contextKey,
            String(scopedAction.value.sessionId ?? ""),
            "command",
          );
        } else if (kind === "session_stop") {
          const sessionId = String(scopedAction.value.sessionId ?? "");
          await this.stopSessionReference(contextKey, sessionId);
          if (scopedAction.value.cardView === "status") await this.refreshStatusCardFromAction(scopedAction, sessionId);
          else if (scopedAction.value.cardView !== "safe_restart") {
            await this.refreshSessionsCardFromAction(scopedAction);
          }
        } else if (kind === "session_turns" || kind === "session_turns_page") {
          const sessionReference = String(scopedAction.value.sessionId ?? "").trim();
          if (!sessionReference) throw new Error("任务轮次卡片无效，请重新发送 /sessions。");
          if (kind === "session_turns") await this.outbound.sendText(contextKey, LIST_TURNS_STARTED_MESSAGE);
          await this.openResetHistory(contextKey, {
            sessionReference,
            ...(kind === "session_turns_page" ? {
              updateMessageId: requiredCardMessageId(scopedAction.messageId),
              page: resetHistoryPageValue(scopedAction.value.page),
              cursor: typeof scopedAction.value.cursor === "string" ? scopedAction.value.cursor : undefined,
            } : {}),
          });
        } else if (kind === "session_status") {
          await this.outbound.sendText(contextKey, STATUS_STARTED_MESSAGE);
          await this.status(contextKey, String(scopedAction.value.sessionId ?? ""));
        } else if (kind === "session_status_refresh") {
          await this.refreshStatusCardFromAction(scopedAction);
        } else if (kind === "settings_tab_open") {
          const sessionId = String(scopedAction.value.sessionId ?? "");
          await this.openExecutionSettings(
            contextKey, executionSettingsTabValue(scopedAction.value.tab), {
              sessionId, updateMessageId: scopedAction.messageId,
              modelPage: modelCardPageValue(scopedAction.value.page),
              expectedProvider: typeof scopedAction.value.provider === "string" ? scopedAction.value.provider : undefined,
            },
          );
        } else if (kind === "settings_agent_select") {
          await this.setDefaultAgent(contextKey, String(scopedAction.value.agent ?? ""), {
            sessionId: String(scopedAction.value.sessionId ?? ""),
            updateMessageId: scopedAction.messageId,
          });
        } else if (kind === "settings_provider_select") {
          await this.selectProvider(contextKey, String(scopedAction.value.provider ?? ""), {
            sessionId: String(scopedAction.value.sessionId ?? ""),
            updateMessageId: scopedAction.messageId,
          });
        } else if (kind === "settings_model_select") {
          await this.model(contextKey, String(scopedAction.value.model ?? ""), {
            expectedProvider: String(scopedAction.value.provider ?? ""),
            sessionId: String(scopedAction.value.sessionId ?? ""),
            updateMessageId: scopedAction.messageId,
          });
        } else if (kind === "settings_thinking_select") {
          await this.thinking(contextKey, String(scopedAction.value.effort ?? ""), {
            expectedProvider: String(scopedAction.value.provider ?? ""),
            sessionId: String(scopedAction.value.sessionId ?? ""),
            updateMessageId: scopedAction.messageId,
            expectedModel: String(scopedAction.value.model ?? ""),
          });
        } else if (kind === "settings_permission_select") {
          await this.permissions(contextKey, permissionModeValue(scopedAction.value.permissionMode), {
            sessionId: String(scopedAction.value.sessionId ?? ""),
            updateMessageId: scopedAction.messageId,
          });
        } else if (kind === "model_select") {
          const sessionId = String(scopedAction.value.sessionId ?? "");
          const model = String(scopedAction.value.model ?? "");
          await this.model(contextKey, model, {
            sessionId,
            updateMessageId: scopedAction.messageId,
          });
        } else if (kind === "model_open") {
          const sessionId = String(scopedAction.value.sessionId ?? "");
          await this.model(contextKey, undefined, {
            sessionId,
            updateMessageId: scopedAction.messageId,
            modelPage: modelCardPageValue(scopedAction.value.page),
          });
        } else if (kind === "reasoning_select") {
          const sessionId = String(scopedAction.value.sessionId ?? "");
          const model = String(scopedAction.value.model ?? "");
          const effort = String(scopedAction.value.effort ?? "");
          await this.thinking(contextKey, effort, {
            sessionId,
            updateMessageId: scopedAction.messageId,
            expectedModel: model,
          });
        } else if (kind === "provider_open") {
          await this.openExecutionSettings(contextKey, "provider", {
            sessionId: String(scopedAction.value.sessionId ?? ""),
            updateMessageId: scopedAction.messageId,
          });
        } else if (kind === "provider_select" || kind === "provider_model_open") {
          await this.openProviderModelSelector(
            contextKey,
            String(scopedAction.value.provider ?? ""),
            permissionModeValue(scopedAction.value.permissionMode),
            String(scopedAction.value.sessionId ?? ""),
            requiredCardMessageId(scopedAction.messageId),
            modelCardPageValue(scopedAction.value.page),
          );
        } else if (kind === "provider_model_select" || kind === "provider_reasoning_open") {
          await this.openProviderReasoningSelector(
            contextKey,
            String(scopedAction.value.provider ?? ""),
            String(scopedAction.value.model ?? ""),
            permissionModeValue(scopedAction.value.permissionMode),
            String(scopedAction.value.sessionId ?? ""),
            requiredCardMessageId(scopedAction.messageId),
          );
        } else if (kind === "provider_reasoning_select") {
          await this.openProviderPermissionSelector(
            contextKey,
            String(scopedAction.value.provider ?? ""),
            String(scopedAction.value.model ?? ""),
            String(scopedAction.value.effort ?? ""),
            permissionModeValue(scopedAction.value.permissionMode),
            String(scopedAction.value.sessionId ?? ""),
            requiredCardMessageId(scopedAction.messageId),
          );
        } else if (kind === "provider_permission_select") {
          await this.applyProviderSettings(
            contextKey,
            {
              provider: String(scopedAction.value.provider ?? ""),
              model: String(scopedAction.value.model ?? ""),
              effort: String(scopedAction.value.effort ?? ""),
              mode: permissionModeValue(scopedAction.value.permissionMode),
            },
            {
              sessionId: String(scopedAction.value.sessionId ?? ""),
              updateMessageId: scopedAction.messageId,
            },
          );
        } else if (kind === "approval") {
          await this.resolveApproval(scopedAction);
        }
      } catch (error) {
        await this.sendError(contextKey, error, {
          requestId: scopedAction.actionId,
          actionId: scopedAction.actionId,
          command: String(scopedAction.value.action ?? "unknown"),
          phase: "card_action_execute",
        });
      }
    });
  }

  async onChatUpdated(event: ChatUpdatedEvent): Promise<void> {
    const contextKey = `chat_id:${event.chatId}`;
    if (this.groupRenameEchoes.delete(`${contextKey}\n${event.afterName}`)) return;
    const previous = this.messageQueues.get(contextKey) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(() => {
      if (this.isFeishuGroupContext(contextKey)) this.store.recordChatContext(contextKey, "group", event.afterName);
      return this.syncTaskTitleFromGroupName(contextKey, event);
    });
    this.messageQueues.set(contextKey, next);
    try {
      await next;
    } finally {
      if (this.messageQueues.get(contextKey) === next) this.messageQueues.delete(contextKey);
    }
  }

  close(): void {
    this.recoveryClosed = true;
    for (const unsubscribe of this.unsubscribe) unsubscribe();
    this.unsubscribe.length = 0;
    this.lastSessionListings.clear();
    this.queuedPromptCards.clear();
    this.queuedPromptCardWrites.clear();
    this.sessionResets.clear();
    this.planHandoffs.clear();
    this.resetHistoryOperations.clear();
    this.remoteTurnHistoryRefreshes.clear();
    this.forkHistoryCursors.clear();
    this.turnHistoryHydrations.clear();
    for (const pending of this.pendingMessageReferences.values()) pending.resolveAttachment(undefined);
    this.pendingMessageReferences.clear();
    this.relatedReactionMessageIds.clear();
    for (const timer of this.queuedPromptRetryTimers.values()) clearTimeout(timer);
    this.queuedPromptRetryTimers.clear();
    for (const timer of this.recoveryRetryTimers.values()) clearTimeout(timer);
    this.recoveryRetryTimers.clear();
    this.recoveryRetryStartedAt.clear();
    this.recoveredLiveAttempts.clear();
    this.recoveryResultNotices.clear();
    this.recoverySupersededSessions.clear();
    for (const schedule of this.appServerReleaseSchedules.values()) {
      if (schedule.timer) clearTimeout(schedule.timer);
    }
    this.appServerReleaseSchedules.clear();
    for (const [jobId] of this.shellCommandJobMonitors) this.stopShellCommandJobMonitor(jobId);
    clearInterval(this.recoveryActivityHeartbeat);
  }

  async pauseTaskForRestart(id: string, turnId: string | null): Promise<void> {
    const record = this.store.getSession(id);
    if (!record || (record.lastTurnId ?? null) !== turnId) throw new Error("任务状态已变化，请重试。");
    const pending = this.restartPausing.get(id);
    if (pending) return pending;
    if (this.store.isPausedForRestart(id)) return;
    if (this.startingTurns.has(id)) throw new Error("任务正在提交，请稍后重试。");
    const runtime = this.runtimes.forAgent(record.agentName);
    const active = runtime.getSession(id)?.activeTurnId;
    if (active && active !== turnId) throw new Error("任务已开始新一轮，请重试。");
    if (!active && record.status !== "running") {
      this.store.setRestartPause(id);
      return;
    }
    const attempt = turnId && this.store.findIncompleteTurnAttemptByTurnId(turnId);
    if (!turnId || !attempt || attempt.localSessionId !== id || !isIncompleteTurnAttemptStatus(attempt.status)
      || attempt.executionGeneration !== this.store.executionGeneration(id) || !this.store.isLatestTurnAttempt(attempt.attemptId)
      || (!active && !(record.remoteSessionId && runtime.interruptRemoteTurn && runtime.readRemoteSession))) {
      throw new Error("无法确认正在执行的轮次，请稍后重试。");
    }
    // Persist the exact source before interrupting. A normal stop invalidates its generation.
    this.store.setRestartPause(id, attempt.attemptId);
    this.recoverySupersededSessions.delete(id);
    const pause = this.interruptForRestart(runtime, record, turnId);
    this.restartPausing.set(id, pause);
    try {
      await pause;
    } catch (error) {
      this.store.clearRestartPause(id);
      throw error;
    } finally {
      this.restartPausing.delete(id);
    }
  }

  private async interruptForRestart(runtime: AgentRuntime, record: SessionRecord, turnId: string): Promise<void> {
    const id = record.localSessionId;
    const attached = runtime.getSession(id)?.activeTurnId === turnId;
    if (attached) await runtime.cancelTurn(id, turnId);
    else await runtime.interruptRemoteTurn!(record.remoteSessionId!, turnId);

    // The interrupt RPC only acknowledges receipt. Wait for the turn to actually leave execution.
    const deadline = Date.now() + 10_000;
    do {
      if (attached) {
        if (!runtime.getSession(id)?.activeTurnId) return;
      } else {
        const remote = await runtime.readRemoteSession!(record.remoteSessionId!);
        if (remote?.lastTurnId === turnId && !isRemoteSessionActive(remote)
          && ["interrupted", "completed", "failed"].includes(remote.lastTurnStatus ?? "")) return;
      }
      await delay(attached ? 50 : 250);
    } while (Date.now() < deadline && !this.recoveryClosed);
    throw new Error("未能确认任务已暂停，请稍后重试。");
  }

  async pauseAllForRestart(): Promise<void> {
    // Dispatch is closed by the caller. Let accepted submissions acquire their turn IDs first.
    const deadline = Date.now() + 10_000;
    while (this.startingTurns.size > 0) {
      if (Date.now() >= deadline) throw new Error("任务仍在提交，无法确认暂停。");
      await delay(50);
    }
    const results = await Promise.allSettled([
      ...this.restartPausing.values(),
      ...this.store.listSafeRestartBlockingTasks().map(({ id, turnId }) => this.pauseTaskForRestart(id, turnId)),
    ]);
    for (const result of results) if (result.status === "rejected") throw result.reason;
  }

  async controlStopTask(localSessionId: string, expectedTurnId?: string, reason: "user" | "edit" = "user"): Promise<string> {
    const record = this.store.getSession(localSessionId);
    if (!record || record.status === "closed") throw new Error(`Task not found: ${localSessionId}`);
    if (expectedTurnId) {
      const runtime = this.runtimes.forAgent(record.agentName);
      if (runtime.getSession(localSessionId)?.activeTurnId !== expectedTurnId) return "stale";
      if (!runtime.interruptRemoteTurn) {
        this.store.requestSessionExecutionStop(localSessionId);
        await runtime.cancelTurn(localSessionId, expectedTurnId);
        return "accepted";
      }
      if (!record.remoteSessionId) return "stale";
      // The App Server interrupt targets this exact turn, not whichever turn is current later.
      this.store.requestSessionExecutionStop(localSessionId);
      this.responseContinuations.get(localSessionId)?.abort.abort();
      this.responseContinuations.delete(localSessionId);
      this.planHandoffs.delete(localSessionId);
      await runtime.interruptRemoteTurn(record.remoteSessionId, expectedTurnId, { sessionId: localSessionId, userStop: reason === "user" });
      this.store.audit(record.contextKey, "turn_interrupt_sent", { localSessionId, turnId: expectedTurnId, source: "workspace" });
      return "accepted";
    }
    await this.cancelSession(record);
    return `Task stop requested: ${record.title ?? record.remoteSessionId ?? record.localSessionId}`;
  }

  async controlReleaseTask(localSessionId: string): Promise<ControlTaskReleaseResult> {
    const record = this.requireControlSession(localSessionId);
    const contextKey = this.controlSessionContextKey(record);
    const result = await this.outbound.withReplyTarget(
      contextKey,
      this.controlSessionReplyTarget(record),
      () => this.requestAppServerRelease(contextKey, record),
    );
    if (result.status === "failed") throw new Error(result.error ?? "Failed to release App Server tasks.");
    return {
      agentName: result.agentName,
      status: result.status,
      blockingTaskCount: result.blockingTaskCount,
    };
  }

  async controlArchiveTask(localSessionId: string, source: "cli" | "workspace" = "cli"): Promise<{
    localSessionId: string;
    remoteSessionId: string;
    title: string;
  }> {
    if (source === "cli") {
      const record = this.requireControlSession(localSessionId);
      return this.archiveSessionReference(this.controlSessionContextKey(record), localSessionId, { announce: false, source });
    }
    return this.settingsOperations.run(localSessionId, async () => {
      const record = this.store.getSession(localSessionId);
      if (record?.status === "closed") {
        return { localSessionId, remoteSessionId: record.remoteSessionId ?? "", title: record.title ?? localSessionId };
      }
      const task = this.requireControlSession(localSessionId);
      if (task.status === "starting" || this.sessionLoads.has(localSessionId) || this.sessionResets.has(localSessionId)
        || this.llmRetryingSessions.has(localSessionId) || this.responseContinuations.has(localSessionId) || this.planHandoffs.has(localSessionId)
        || this.store.hasUnknownTurnAttemptForSession(localSessionId) || this.store.hasCancellationRequestedForSession(localSessionId)) {
        throw new Error("任务仍在处理，请等待任务空闲后再归档。");
      }
      this.archivingWorkspaceTasks.add(localSessionId);
      try {
        return await this.archiveSessionReference(this.controlSessionContextKey(task), localSessionId, { announce: false, source });
      } finally { this.archivingWorkspaceTasks.delete(localSessionId); }
    });
  }

  async controlDismissTask(localSessionId: string): Promise<{
    localSessionId: string;
    remoteSessionId: string;
    title: string;
    chatId: string;
  }> {
    const record = this.store.getSession(localSessionId);
    if (!record) throw new Error(`Task not found: ${localSessionId}`);
    return this.dismissGroupAndArchiveTask(
      this.controlSessionContextKey(record),
      localSessionId,
      "cli",
    );
  }

  async controlGetTaskStatus(localSessionId: string): Promise<{
    session: SessionRecord;
    snapshot?: TurnViewState;
    remote?: RemoteSessionSummary;
  }> {
    const record = this.store.getSession(localSessionId);
    if (!record) throw new Error(`Task not found: ${localSessionId}`);
    let remote: RemoteSessionSummary | undefined;
    if (record.remoteSessionId) {
      const runtime = this.runtimes.forAgent(record.agentName);
      if (runtime.readRemoteSession) {
        try {
          remote = await runtime.readRemoteSession(record.remoteSessionId, "latest-full");
        } catch (error) {
          if (error instanceof CodexVersionError) throw error;
          this.logger.warn({ error, sessionId: record.localSessionId }, "Failed to inspect App Server task status for CLI.");
        }
      }
    }
    const session = mergeRemoteTaskStatus(record, remote);
    const snapshot = session.lastTurnId
      ? turnViewSnapshot(this.store.getTurnSnapshot(session.lastTurnId))
      : undefined;
    return { session, snapshot, remote };
  }

  async controlSetTaskTitle(localSessionId: string, title: string, source: "cli" | "workspace" = "cli"): Promise<{ title: string }> {
    const normalizedTitle = normalizeTaskTitle(title);
    if (!normalizedTitle) throw new Error("The task title cannot be empty.");
    const record = this.store.getSession(localSessionId);
    if (!record || (record.status === "closed" && source === "cli")) throw new Error(`Task not found: ${localSessionId}`);
    if (record.status !== "closed") {
      const loaded = await this.loadSession(record);
      if (loaded.runtime.setTitle) await loaded.runtime.setTitle(record.localSessionId, normalizedTitle);
      else loaded.session.title = normalizedTitle;
    }
    this.saveManualTaskTitle(record.localSessionId, normalizedTitle);
    this.store.audit(record.contextKey, "session_title_changed", {
      localSessionId: record.localSessionId,
      title: normalizedTitle,
      source,
    });
    if (source === "workspace" && record.status !== "closed") {
      void this.syncWorkspaceGroupNames(localSessionId, normalizedTitle).catch((error: unknown) => {
        this.logger.warn({ error, localSessionId }, "Failed to sync the Workspace task title to Feishu.");
      });
    }
    return { title: normalizedTitle };
  }

  async controlSendTaskPrompt(localSessionId: string, text: string, workspace?: WorkspacePromptSubmission): Promise<string> {
    const images = workspace?.localImagePaths;
    const files = workspace?.files;
    const quotes = workspace?.quotes;
    const queued = workspace?.queuedPrompt;
    const skills = this.workspacePromptSkills(localSessionId, workspace?.requestId);
    await this.controlValidateWorkspaceSkills(localSessionId, skills);
    const promptText = queued ? queued.displayPrompt ?? queued.text
      : text.trim() || promptQuoteInstruction(quotes) || (files?.length ? defaultResourcePromptFromCounts(images?.length ?? 0, files.length) : "");
    const modelPrompt = queued?.text ?? appendPromptQuotes(promptText, quotes);
    const echoedPrompt = files?.length ? `${promptText}\n\n附件：${files.map((file) => file.fileName).join("、")}` : promptText;
    if (!modelPrompt.trim() && !images?.length && !skills?.length) throw new Error("The Prompt cannot be empty.");
    const submissionText = !queued && files?.length ? appendDownloadedFiles(modelPrompt, files) : modelPrompt;
    const record = this.store.getSession(localSessionId);
    if (!record || record.status === "closed") throw new Error(`Task not found: ${localSessionId}`);
    this.assertTaskAcceptsWork(localSessionId);
    const runtime = this.runtimes.forAgent(record.agentName);
    const activeTurnId = runtime.getSession(localSessionId)?.activeTurnId;
    const expectedTurnId = workspace?.expectedTurnId;
    assertWorkspaceSteerTurn(expectedTurnId, activeTurnId);
    const routedContextKey = this.outbound.getSessionContextKey(localSessionId);
    const activeContextKey = activeTurnId ? this.store.getTurnContextKey(activeTurnId) : undefined;
    const previousContextKey = queued?.contextKey ?? (activeTurnId ? activeContextKey ?? routedContextKey : undefined)
      ?? (record.lastTurnId ? this.store.getTurnContextKey(record.lastTurnId) : undefined)
      ?? routedContextKey
      ?? record.contextKey;
    const workspaceRouting = Boolean(workspace) || isWorkspaceContextKey(record.contextKey);
    const queuedContextKey = queued && !this.store.schedules.getRun(queued.promptId) ? queued.contextKey : undefined;
    const responseContextKey = queuedContextKey ?? (expectedTurnId ? activeContextKey : undefined)
      ?? (workspaceRouting ? this.workspaceSessionContextKey(record, previousContextKey) : previousContextKey);
    const lastSnapshot = record.lastTurnId
      ? turnViewSnapshot(this.store.getTurnSnapshot(record.lastTurnId))
      : undefined;
    const activeSnapshot = activeTurnId
      ? turnViewSnapshot(this.store.getTurnSnapshot(activeTurnId))
      : undefined;
    const routedReplyTarget = this.outbound.getSessionReplyTarget(localSessionId);
    const queuedTarget = queued?.replyMessageId ? { messageId: queued.replyMessageId, replyInThread: true as const } : undefined;
    let existingReplyTarget = queued ? queuedTarget
      : activeSnapshot?.replyTarget
      ?? (activeTurnId ? routedReplyTarget : undefined)
      ?? lastSnapshot?.replyTarget
      ?? routedReplyTarget;
    const threaded = isThreadContextKey(responseContextKey);
    if (workspaceRouting) {
      existingReplyTarget = threaded ? (queued?.contextKey === responseContextKey ? queuedTarget : undefined)
        ?? (activeContextKey === responseContextKey ? activeSnapshot?.replyTarget : undefined)
        ?? this.controlSessionReplyTarget(record, responseContextKey) : undefined;
    }
    if (threaded && !existingReplyTarget && !workspace) {
      throw new Error("Could not resolve the target task's thread reply location. The Prompt was not sent.");
    }
    const scopedRecord = this.store.getSessionForContext(localSessionId, responseContextKey)
      ?? { ...record, contextKey: responseContextKey };
    const post = (idempotencyKey?: string) => this.outbound.withReplyTarget(
      responseContextKey,
      existingReplyTarget,
      () => images?.length
        ? this.outbound.sendPromptImages(responseContextKey, echoedPrompt, images, undefined, idempotencyKey)
        : this.outbound.sendText(responseContextKey, echoedPrompt, idempotencyKey),
    );
    let deliveryStarted = false;
    const deliver = () => {
      if (!workspace || isWorkspaceContextKey(responseContextKey) || queued?.messageId || deliveryStarted) return;
      deliveryStarted = true;
      const promptId = queued?.promptId ?? `workspace:${workspace.requestId}`;
      const deliveryKey = createHash("sha256")
        .update(JSON.stringify(["workspace-prompt", localSessionId, promptId, submissionText, images]))
        .digest("hex").slice(0, 32);
      this.deliverWorkspacePrompt(
        post, localSessionId, deliveryKey, workspace,
        !threaded || Boolean(existingReplyTarget),
      );
    };
    // The Workspace request and its attachments are already saved. A queued send must claim its row first.
    if (!queued && !workspace?.edit) deliver();
    const dispatch = workspace && queued ? {
      ...workspace,
      onSubmitting: () => { workspace.onSubmitting(); deliver(); },
    } : workspace;
    const previous = this.messageQueues.get(responseContextKey) ?? Promise.resolve();
    const send = async () => {
      if (queued) {
        const current = this.store.getQueuedPrompt(localSessionId, queued.promptId);
        if (!current || current.text !== queued.text || current.displayPrompt !== queued.displayPrompt) {
          throw new TurnNotSubmittedError("排队消息已被修改或离开队列。");
        }
      }
      this.outbound.registerSession(
        scopedRecord.localSessionId,
        responseContextKey,
        scopedRecord.title,
        scopedRecord.cwd,
        this.agentLabel(scopedRecord.agentName),
        scopedRecord.model,
        scopedRecord.modelProvider,
        scopedRecord.reasoningEffort,
      );
      if (workspace && this.store.getSession(localSessionId)?.status === "closed") throw new Error("任务已归档。");
      assertWorkspaceSteerTurn(expectedTurnId, runtime.getSession(localSessionId)?.activeTurnId);
      const promptMessageId = workspace || isWorkspaceContextKey(responseContextKey) ? undefined : await post();
      const turnReplyTarget = threaded
        ? promptMessageId
          ? { messageId: promptMessageId, replyInThread: true as const }
          : existingReplyTarget
        : undefined;
      const displayPrompt = queued?.displayPrompt ?? (files?.length || quotes?.length ? promptText : undefined);
      let enqueued: QueuedPromptRecord | void = undefined;
      if (workspace?.edit) {
        await this.rerunWorkspacePrompt(scopedRecord, workspace, workspace.edit, submissionText, displayPrompt, turnReplyTarget);
        deliver();
      } else {
        enqueued = await this.promptSession(scopedRecord, responseContextKey, submissionText,
          queued?.messageId, turnReplyTarget, images, displayPrompt, dispatch);
      }
      const queueEntry = queued ?? enqueued;
      this.store.audit(responseContextKey, "task_prompt_sent", {
        localSessionId,
        source: workspace ? "workspace" : "cli",
        requestId: workspace?.requestId,
        promptId: queueEntry?.promptId,
        messageId: queueEntry?.messageId,
        queuedAt: queueEntry?.createdAt,
      });
    };
    const next = previous.catch(() => undefined).then(() => queued ? this.serializeQueuedPromptStart(localSessionId, send) : send());
    this.messageQueues.set(responseContextKey, next);
    try {
      await next;
    } catch (error) {
      if (workspace && error instanceof TurnNotSubmittedError && record.remoteSessionId
        && activeWriterThreadId(error) === record.remoteSessionId) throw new ThreadOccupiedError();
      throw error;
    } finally {
      if (this.messageQueues.get(responseContextKey) === next) this.messageQueues.delete(responseContextKey);
    }
    const target = this.store.getSession(localSessionId)?.title ?? record.remoteSessionId ?? record.localSessionId;
    return workspace || isWorkspaceContextKey(responseContextKey) ? `The Prompt was submitted to the task: ${target}`
      : `The Prompt was posted to the original chat and submitted to the task: ${target}`;
  }

  async controlSendWorkspaceQueuedPrompt(prompt: QueuedPromptRecord, submission: Pick<WorkspacePromptSubmission, "requestId" | "onSubmitting" | "onPosted">): Promise<void> {
    const scheduled = this.store.schedules.getRun(prompt.promptId);
    const requestId = prompt.promptId.startsWith("workspace:") ? prompt.promptId.slice("workspace:".length)
      : scheduled ? scheduled.id.slice("schedule_run_".length) : submission.requestId;
    let claimed = false, submitting = false;
    let finishDispatch: (() => void) | undefined;
    try {
      await this.controlSendTaskPrompt(prompt.localSessionId, prompt.displayPrompt ?? prompt.text, {
        ...submission, requestId, queuedPrompt: prompt, localImagePaths: prompt.localImagePaths,
        onClaim: () => {
          if (claimed) return;
          if (scheduled) this.assertScheduleTarget(this.store.schedules.require(scheduled.jobId));
          if (!this.store.claimQueuedPromptForImmediateSend(prompt)) throw new TurnNotSubmittedError("排队消息已被修改或离开队列。");
          claimed = true;
          finishDispatch = this.store.trackQueuedPromptDispatch(prompt);
        },
        onSubmitting: () => {
          submitting = true;
          submission.onSubmitting();
        },
      });
      if (scheduled) this.store.schedules.finish(scheduled.id, "cancelled", "本次排队消息已改为手动发送。");
    } catch (error) {
      const known = error instanceof TurnNotSubmittedError ? error
        : error instanceof Error && error.cause instanceof TurnNotSubmittedError ? new TurnNotSubmittedError(error.message) : undefined;
      if (claimed && (!submitting || known)) this.store.restoreQueuedPromptAfterImmediateSend(prompt);
      else if (claimed && scheduled) this.store.schedules.finish(scheduled.id, "unknown", "手动发送的提交结果待核实。");
      throw known ?? error;
    } finally {
      finishDispatch?.();
      if (claimed) void this.refreshPromptQueueCards(prompt.localSessionId, true).catch(error => {
        this.logger.warn({ error, promptId: prompt.promptId }, "Failed to refresh the prompt queue after an immediate send.");
      });
    }
  }

  private deliverWorkspacePrompt(
    post: (idempotencyKey: string) => Promise<string | undefined>, sessionId: string, key: string,
    request: { requestId: string; onPosted(): void }, routed: boolean,
  ): void {
    const details = { sessionId, requestId: request.requestId };
    if (!routed) {
      this.logger.warn(details, "No Feishu thread reply target for the saved Workspace Prompt.");
      return;
    }
    let delivery = this.workspacePromptDeliveries.get(key);
    if (!delivery) {
      this.inboundActionsInFlight += 1;
      delivery = Promise.resolve().then(async () => {
        if (this.store.getTaskMetadata(sessionId, "workspace-prompt-delivery", key) === "posted") return true;
        await post(key);
        this.store.setTaskMetadata(sessionId, "workspace-prompt-delivery", key, "posted");
        return true;
      }).catch((error: unknown) => {
        this.logger.warn({ ...details, error }, "Failed to deliver a Workspace Prompt to Feishu.");
        return false;
      }).finally(() => {
        this.inboundActionsInFlight -= 1;
        this.workspacePromptDeliveries.delete(key);
      });
      this.workspacePromptDeliveries.set(key, delivery);
    }
    void delivery.then((posted) => { if (posted) request.onPosted(); }).catch((error: unknown) => {
      this.logger.warn({ ...details, error }, "Failed to record a Workspace Prompt delivery.");
    });
  }

  async controlCreateTaskGroup(
    localSessionId: string,
    requestedTitle: string | undefined,
    userOpenId: string | undefined,
    requestedProjectCwd?: string,
    forceProjectless = false,
    requestedAgentName?: string,
  ): Promise<ControlTaskGroupResult> {
    const source = this.store.getSession(localSessionId);
    if (!source || source.status === "closed") throw new Error(`Task not found: ${localSessionId}`);
    const agentName = requestedAgentName?.trim() || source.agentName;
    const agent = this.ensureAgent(agentName);
    if (forceProjectless && agent.kind !== "app-server") {
      throw new Error("task newgroup --nodir is only available for App Server agents.");
    }
    const sourceContextKey = this.outbound.getSessionContextKey(localSessionId) ?? source.contextKey;
    const replyTarget = this.outbound.getSessionReplyTarget(localSessionId);
    const boundProjectCwd = forceProjectless
      ? undefined
      : requestedProjectCwd === undefined
        ? detectProjectlessWorkspace(source.cwd) ? undefined : source.cwd
        : resolveUserPath(requestedProjectCwd);
    const created = await this.outbound.withReplyTarget(sourceContextKey, replyTarget, () =>
      this.createFeishuGroupWithTask(
        sourceContextKey,
        agentName,
        requestedTitle,
        userOpenId,
        boundProjectCwd,
        source.agentName === agentName
          ? {
              modelProvider: source.modelProvider,
              model: source.model,
              modelBackendVariant: source.modelBackendVariant,
              reasoningEffort: source.reasoningEffort,
              permissionMode: source.permissionMode,
            }
          : {},
      ));
    return {
      sourceLocalSessionId: source.localSessionId,
      group: created.group,
      task: created.task,
    };
  }

  async controlCloneTask(
    localSessionId: string,
    requestedTitle?: string,
    requestedAgentName?: string,
    newGroup = false,
    userOpenId?: string,
  ): Promise<ControlTaskCloneResult> {
    const source = this.requireControlSession(localSessionId);
    const contextKey = this.controlSessionContextKey(source);
    const replyTarget = this.controlSessionReplyTarget(source);
    return this.outbound.withReplyTarget(contextKey, replyTarget, () => this.cloneSession(
      contextKey, { ...source, contextKey }, requestedTitle, requestedAgentName,
      newGroup, userOpenId, replyTarget,
    ));
  }

  async controlCloneWorkspaceTask(sourceId: string, localSessionId: string, owner: string, agentName: string,
    settings: Pick<SessionExecutionSettings, "modelProvider" | "model" | "reasoningEffort" | "modelBackendVariant">): Promise<SessionRecord> {
    const source = this.requireControlSession(sourceId);
    const exported = await this.exportCloneConversation(source);
    const cwd = detectProjectlessWorkspace(source.cwd) ? undefined : source.cwd;
    const task = this.controlCreateWorkspaceTask(localSessionId, owner, this.cloneTitle(source), agentName, cwd,
      settings.model, settings.reasoningEffort, settings.modelProvider, source.permissionMode ?? "auto", undefined, settings.modelBackendVariant);
    await this.startCloneImport(source, task, task.contextKey, exported);
    this.store.setCurrentSession(task.contextKey, task.localSessionId);
    return this.store.getSession(localSessionId) ?? task;
  }

  async controlForkTaskGroup(
    localSessionId: string,
    requestedTitle: string | undefined,
    userOpenId: string | undefined,
  ): Promise<ControlTaskGroupResult> {
    const source = this.store.getSession(localSessionId);
    if (!source || source.status === "closed") throw new Error(`Task not found: ${localSessionId}`);
    const sourceContextKey = this.outbound.getSessionContextKey(localSessionId) ?? source.contextKey;
    const replyTarget = this.outbound.getSessionReplyTarget(localSessionId);
    const plan = await this.prepareForkSession(sourceContextKey, localSessionId, requestedTitle);
    const prepared: ForkGroupSessionPlan = {
      plan,
      sourceDescription: plan.forkedFromHistoricalTurn
        ? "当前任务最近已完成轮次"
        : "当前任务最新轮次",
    };
    const forked = await this.outbound.withReplyTarget(sourceContextKey, replyTarget, () =>
      this.forkPreparedSessionToFeishuGroup(
        sourceContextKey,
        prepared,
        userOpenId ?? "",
        "当前任务",
      ));
    return {
      sourceLocalSessionId: source.localSessionId,
      sourceTurnId: plan.lastTurnId,
      group: forked.group,
      task: forked.task,
    };
  }

  async controlCreateTask(
    localSessionId: string,
    requestedTitle?: string,
    requestedProjectCwd?: string,
    forceProjectless = false,
    requestedAgentName?: string,
  ): Promise<SessionRecord> {
    const source = this.requireControlSession(localSessionId);
    const contextKey = this.controlSessionContextKey(source);
    const context = this.store.getOrCreateUserContext(contextKey, this.config.defaults.agent!);
    const agentName = requestedAgentName?.trim() || context.defaultAgent;
    const agent = this.ensureAgent(agentName);
    if (forceProjectless && agent.kind !== "app-server") {
      throw new Error("task new --nodir is only available for App Server agents.");
    }
    const replyTarget = this.controlSessionReplyTarget(source);
    const cwd = forceProjectless
      ? undefined
      : requestedProjectCwd === undefined
        ? detectProjectlessWorkspace(source.cwd)
          ? agent.kind === "app-server" ? undefined : createProjectlessWorkspace().cwd
          : source.cwd
        : resolveUserPath(requestedProjectCwd, source.cwd);
    const settings: SessionExecutionSettings = source.agentName === agentName
      ? {
          modelProvider: source.modelProvider,
          model: source.model,
          modelBackendVariant: source.modelBackendVariant,
          reasoningEffort: source.reasoningEffort,
          permissionMode: source.permissionMode,
        }
      : {};
    return this.outbound.withReplyTarget(contextKey, replyTarget, () =>
      this.createSession(
        contextKey,
        agentName,
        cwd,
        true,
        false,
        undefined,
        undefined,
        requestedTitle,
        settings,
      ));
  }

  controlWorkspaceCapabilities(task: SessionRecord) {
    if (!Object.hasOwn(this.config.agents, task.agentName)) return;
    const runtime = this.runtimes.forAgent(task.agentName);
    if (task.runtimeKind && task.runtimeKind !== runtime.kind) return;
    const capabilities = agentCapabilities(runtime, task.localSessionId);
    // Keep the affordance after a restart without launching an agent to render history.
    // Actual requests always re-negotiate before creating a branch.
    if (capabilities.forkLatestOnly && !capabilities.fork && task.remoteSessionId && !runtime.getProcessInfo?.().pid
      && this.store.getTaskMetadata(task.localSessionId, "capabilities", "fork") === task.remoteSessionId) {
      return { ...capabilities, fork: true };
    }
    return capabilities;
  }

  controlWorkspaceAgents() {
    const agents = Object.entries(this.config.agents).flatMap(([name, agent]) => {
      const capabilities = agentCapabilities(this.runtimes.forAgent(name));
      return capabilities.workspace ? [{ name, title: agent.title, capabilities }] : [];
    });
    return { agents, defaultAgent: agents.find(({ name }) => name === this.config.defaults.agent)?.name ?? agents[0]?.name };
  }

  async controlWorkspaceSkills(agentName: string, cwd?: string, forceReload = false) {
    this.ensureAgent(agentName);
    const runtime = this.runtimes.forAgent(agentName);
    if (!agentCapabilities(runtime).skills || !runtime.listSkills) throw new Error("当前 Agent 不支持技能选择。");
    const result = await runtime.listSkills(cwd ?? os.homedir(), forceReload);
    return cwd ? result : { ...result, skills: result.skills.filter(skill => skill.scope !== "repo") };
  }

  async controlValidateWorkspaceSkills(localSessionId: string, skills?: SkillReference[]) {
    const task = this.requireControlSession(localSessionId);
    await validateSkills(this.runtimes.forAgent(task.agentName), task.cwd, skills);
  }

  private workspacePromptSkills(localSessionId: string, request?: string): SkillReference[] | undefined {
    if (!request) return;
    const saved = this.store.getTaskMetadata(localSessionId, "workspace-prompt", request);
    if (!saved) {
      const run = this.store.schedules.getRun('schedule_run_' + request);
      return run ? this.store.schedules.get(run.jobId)?.attachments?.skills : undefined;
    }
    const skills = skillReferencesSchema.optional().parse((JSON.parse(saved) as { skills?: unknown }).skills);
    return skills?.length ? skills : undefined;
  }

  async controlWorkspaceQuota(agentName: string, localSessionId?: string, provider?: string) {
    const agent = this.config.agents[agentName];
    if (agent?.kind !== "app-server") return;
    const runtime = this.runtimes.forAgent(agentName);
    return runtime.readSubscriptionQuota?.(localSessionId, provider ?? agent.defaults?.modelProvider);
  }

  async controlWorkspaceDraftSettings(agentName: string, requestedProvider?: string) {
    const agent = this.ensureAgent(agentName);
    const { model, modelProvider, reasoningEffort } = agent.defaults ?? {};
    const runtime = this.runtimes.forAgent(agentName);
    const capabilities = agentCapabilities(runtime);
    if (!capabilities.workspace) throw new Error("当前 Agent 不支持 Workspace。");
    const providers = [...(await runtime.listModelProviders?.() ?? [])];
    if (modelProvider && !providers.some((item) => item.id === modelProvider)) providers.unshift({ id: modelProvider });
    const defaultProvider = modelProvider ?? providers.find((item) => item.isDefault)?.id
      ?? (providers.length === 1 ? providers[0]?.id : undefined);
    const provider = providers.some((item) => item.id === requestedProvider) ? requestedProvider : defaultProvider;
    const useDefaults = provider === defaultProvider;
    const result = await this.modelOptions(runtime, provider, useDefaults ? model : undefined).catch((error: unknown): ModelListResult => {
      this.logger.warn({ error, agentName, provider }, "Failed to read Workspace draft models.");
      return { models: [], warning: "暂时无法读取这个 Provider 的模型。" };
    });
    return { ...result, providers, provider,
      ...(capabilities.modelSelection || result.models.length ? {} : { useAgentDefault: true }),
      model: useDefaults ? model ?? result.models.find((item) => item.isDefault)?.id : selectProviderModel(result.models)?.id,
      thinking: useDefaults ? reasoningEffort : undefined, permissions: agent.defaults?.permissionMode ?? "auto" };
  }

  controlCreateWorkspaceTask(localSessionId: string, _owner: string, title: string | undefined, agentName: string, cwd?: string,
    model?: string, reasoningEffort?: string, provider?: string, permissionMode?: PermissionMode, directoryPrompt?: string, modelBackendVariant?: string): SessionRecord {
    if (isTemporaryWorkspaceTask(localSessionId) !== Boolean(this.store.inMemory)) throw new Error("任务存储类型不匹配。");
    const agent = this.ensureAgent(agentName);
    const capabilities = agentCapabilities(this.runtimes.forAgent(agentName));
    if (!capabilities.workspace) throw new Error("当前 Agent 不支持 Workspace。");
    if (this.store.inMemory && !capabilities.temporary) throw new Error("当前 Agent 不支持临时任务。");
    const defaults = { ...agent.defaults, permissionMode: permissionMode ?? agent.defaults?.permissionMode };
    const settings = model
      ? { ...defaults, modelProvider: provider ?? defaults.modelProvider, model, reasoningEffort }
      : mergeExecutionSettings(defaults, { modelProvider: provider, reasoningEffort });
    const initialTitle = normalizeTaskTitle(title);
    const contextKey = workspaceContextKey(localSessionId);
    const root = cwd ?? createProjectlessWorkspace(this.store.inMemory ? { directoryName: "temporary" }
      : { prompt: initialTitle ?? normalizeTaskTitle(directoryPrompt) }).cwd;
    this.store.createSession({ localSessionId, contextKey, agentName, cwd: root, status: "ready" });
    const taskTitle = initialTitle ?? this.defaultNewTaskTitle();
    this.store.updateRuntimeSession(localSessionId, { ...settings, modelBackendVariant, title: taskTitle, runtimeKind: this.runtimes.forAgent(agentName).kind });
    // Workspace creates the local task before the first prompt. Keep a placeholder out of thread/name/set.
    if (initialTitle) this.store.setTaskMetadata(localSessionId, "task-title", "manual", initialTitle);
    else this.store.setTaskMetadata(localSessionId, "workspace-create", "fallback-title", taskTitle);
    return this.store.getSession(localSessionId)!;
  }

  controlTemporaryTaskEnded(record: SessionRecord): boolean {
    return Boolean(record.remoteSessionId && !this.runtimes.forAgent(record.agentName).getSession(record.localSessionId));
  }

  async controlCreateWorkspaceTaskGroup(localSessionId: string, owner: string): Promise<void> {
    if (!this.store.identity.isOwner(owner) || !this.config.feishu.userOpenId) throw new Error("请先配置飞书所有者绑定。");
    owner = this.config.feishu.userOpenId;
    const task = this.requireControlSession(localSessionId);
    if (this.controlWorkspaceFeishuContext(task)) return;
    if (!agentCapabilities(this.runtimes.forAgent(task.agentName)).workspace) throw new Error("当前 Agent 不支持 Workspace。");
    const contextKey = workspaceContextKey(localSessionId);
    const operationKey = agentRemoteKey(task.agentName, task.remoteSessionId ?? localSessionId);
    if (this.switchGroupOperations.has(operationKey) || this.switchGroupOperations.has(contextKey)) throw new Error("正在为此任务创建群聊，请稍候。");
    this.switchGroupOperations.add(operationKey);
    this.switchGroupOperations.add(contextKey);
    try {
      const runtime = this.runtimes.forAgent(task.agentName);
      await this.assertSessionTurnOwnership(task, runtime);
      const current = this.requireControlSession(localSessionId);
      if (this.controlWorkspaceFeishuContext(current)) return;
      const project = detectProjectlessWorkspace(current.cwd) ? undefined : current.cwd;
      const idempotencyKey = createHash("sha256").update(JSON.stringify(["workspace-feishu-group", owner, localSessionId]))
        .digest("hex").slice(0, 32);
      const group = await this.createFeishuGroupContext(contextKey, current.agentName, current.title ?? "新任务", owner, project, "Workspace", idempotencyKey);
      const latest = this.requireControlSession(localSessionId);
      this.store.setCurrentSession(group.contextKey, localSessionId);
      // Keep any in-flight turn's delivery route until it finishes.
      if (latest.status !== "running" && latest.status !== "starting" && !runtime.getSession(localSessionId)?.activeTurnId) {
        this.outbound.registerSession(localSessionId, group.contextKey, latest.title, latest.cwd, this.agentLabel(latest.agentName),
          latest.model, latest.modelProvider, latest.reasoningEffort);
      }
      this.store.audit(contextKey, "workspace_task_group_created", { localSessionId, groupContextKey: group.contextKey });
    } finally {
      this.switchGroupOperations.delete(operationKey);
      this.switchGroupOperations.delete(contextKey);
    }
  }

  async controlForkTask(localSessionId: string): Promise<{
    sourceLocalSessionId: string;
    sourceTurnId: string;
    task: SessionRecord;
  }> {
    const source = this.requireControlSession(localSessionId);
    const contextKey = this.controlSessionContextKey(source);
    const replyTarget = this.controlSessionReplyTarget(source);
    const plan = await this.prepareForkSession(contextKey, source.localSessionId);
    const forked = await this.outbound.withReplyTarget(contextKey, replyTarget, async () => {
      const result = await this.forkSessionIntoContext(contextKey, plan);
      await this.outbound.sendText(
        contextKey,
        `已从指定任务${plan.forkedFromHistoricalTurn ? "最近已完成轮次" : ""}创建分支并切换到新任务：${
          result.session.title
            ? `${result.session.title}（${result.session.remoteSessionId}）`
            : result.session.remoteSessionId
        }`,
      );
      return result;
    });
    return {
      sourceLocalSessionId: source.localSessionId,
      sourceTurnId: plan.lastTurnId,
      task: this.store.getSession(forked.record.localSessionId) ?? forked.record,
    };
  }

  async controlForkWorkspaceTask(localSessionId: string, turnId: string): Promise<SessionRecord> {
    const source = this.requireControlSession(localSessionId);
    const plan = await this.prepareForkSessionFromTurn(source, turnId, undefined, "当前任务");
    const origin = agentCapabilities(plan.runtime, localSessionId).forkLatestOnly ? undefined : this.store.getTurnRuntimeOrigin(turnId);
    if (origin?.agentName === source.agentName) plan.remoteSessionId = origin.remoteSessionId;
    return (await this.forkSessionIntoContext(undefined, plan)).record;
  }

  controlAttachWorkspaceChat(task: SessionRecord): SessionRecord {
    const { localSessionId, agentName, remoteSessionId, cwd } = task;
    if (!remoteSessionId || !cwd || task.status === "closed" || this.store.inMemory
      || !supportsWorkspaceChat(this.runtimes.forAgent(agentName))) throw new Error("无法继续这个外部会话。");
    if (this.store.getSession(localSessionId) || this.store.findSessionByRemoteSessionId(remoteSessionId, undefined, agentName))
      throw new Error("此会话已关联本地任务，请刷新后打开。");
    const agent = this.ensureAgent(agentName);
    this.store.createSession({ localSessionId, contextKey: workspaceContextKey(localSessionId), agentName, cwd, status: "ready" });
    this.store.updateRuntimeSession(localSessionId, {
      runtimeKind: "codex", remoteSessionId, title: task.title, modelProvider: task.modelProvider,
      model: task.model, reasoningEffort: task.reasoningEffort, permissionMode: task.permissionMode ?? agent.defaults?.permissionMode ?? "auto",
    });
    return this.store.getSession(localSessionId)!;
  }

  async controlWorkspaceChatAccess(task: SessionRecord): Promise<WorkspaceChatAccess> {
    return (await this.inspectWorkspaceChat(task)).access;
  }

  private async inspectWorkspaceChat(task: SessionRecord): Promise<{
    access: WorkspaceChatAccess; owner?: ThreadWriterProcess; lock?: string;
  }> {
    const runtime = this.runtimes.forAgent(task.agentName);
    if (!task.remoteSessionId || !supportsWorkspaceChat(runtime)
      || runtime.ownsThreadWriter?.(task.localSessionId, task.remoteSessionId)) return { access: { occupied: false } };
    let lock: string | undefined;
    let occupied = false;
    try {
      lock = (await this.assertSessionTurnOwnership(task, runtime))?.writerLockPath;
    } catch (error) {
      if (!(error instanceof ThreadOccupiedError)) throw error;
      occupied = true;
      lock = error.writerLockPath;
    }
    // Desktop can keep an idle thread open. Only a live, different writer counts.
    lock ??= runtime.getThreadWriterLockPath?.(task.remoteSessionId);
    if (!lock) return { access: { occupied } };
    let owners: ThreadWriterProcess[];
    try {
      owners = await this.threadWriterProcesses.inspect(lock);
    } catch (error) {
      this.logger.warn({ error, task: task.localSessionId }, "Could not inspect the Workspace thread writer.");
      return { access: { occupied } }; // thread/resume still enforces the writer lock.
    }
    const pid = runtime.getProcessInfo?.().pid;
    const external = owners.filter(owner => owner.writerPid !== pid && (!pid || !owner.launcherPids?.includes(pid)));
    if (!external.length) return { access: { occupied } };
    const access: WorkspaceChatAccess = {
      occupied: true,
      writers: external.map(owner => ({ name: path.basename(owner.writerProcessName), pid: owner.writerPid })),
    };
    const owner = owners.length === 1 ? external[0] : undefined;
    if (!owner?.canClose || !owner.writerStartedAt || owner.writerPid <= 4 || task.status === "closed"
      || runtime.ownsThreadWriter?.(task.localSessionId, task.remoteSessionId)) return { access };
    const protectedPids = [process.pid, process.ppid, ...this.runtimes.entries().map(([, agent]) => agent.getProcessInfo?.().pid)];
    if (protectedPids.some(id => id && (id === owner.writerPid || owner.launcherPids?.includes(id)))) return { access };
    access.writerRevision = createHash("sha256").update(JSON.stringify([
      task.localSessionId, task.agentName, task.remoteSessionId, lock, owner.writerPid, owner.writerStartedAt, owner.writerProcessName,
    ])).digest("hex");
    return { access, owner, lock };
  }

  async controlEndWorkspaceChatWriter(task: SessionRecord, revision: string): Promise<WorkspaceChatAccess> {
    return this.sessionHydrationOperations.run(task.localSessionId, () => this.takeOverWorkspaceChat(task, revision));
  }

  async controlReleaseWorkspaceChatWriter(localSessionId: string, remoteSessionId: string): Promise<void> {
    await this.settingsOperations.run(localSessionId, () => this.sessionHydrationOperations.run(localSessionId, async () => {
      this.assertTaskAcceptsWork(localSessionId);
      const task = this.requireControlSession(localSessionId);
      const runtime = this.runtimes.forAgent(task.agentName);
      if (this.store.inMemory || task.remoteSessionId !== remoteSessionId || runtime.getAgentFamily?.() !== "codex"
        || !runtime.releaseThreadWriter || !runtime.ownsThreadWriter?.(localSessionId, remoteSessionId)) {
        throw new Error("会话已变化或不由 Agent Bot 持有，请刷新后重试。");
      }
      if (task.status === "running" || task.status === "starting" || runtime.getSession(localSessionId)?.activeTurnId
        || this.sessionLoads.has(localSessionId) || this.sessionResets.has(localSessionId)
        || this.queuedPromptStarts.has(localSessionId) || this.store.countQueuedPrompts(localSessionId)
        || this.store.findIncompleteTurnAttemptForSession(localSessionId)
        || this.llmRetryingSessions.has(localSessionId) || this.responseContinuations.has(localSessionId) || this.planHandoffs.has(localSessionId)
        || this.store.hasUnknownTurnAttemptForSession(localSessionId) || this.store.hasCancellationRequestedForSession(localSessionId)) {
        throw new Error("任务正在处理或有消息排队，请等待任务空闲后再释放会话。");
      }
      this.releasingWorkspaceTasks.add(localSessionId);
      try {
        await runtime.releaseThreadWriter(localSessionId, remoteSessionId);
        this.settingsOnlySessions.delete(localSessionId);
        this.store.audit(task.contextKey, "workspace_thread_released", { localSessionId, remoteSessionId });
      } finally { this.releasingWorkspaceTasks.delete(localSessionId); }
    }));
  }

  private async takeOverWorkspaceChat(task: SessionRecord, revision: string): Promise<WorkspaceChatAccess> {
    const { localSessionId, remoteSessionId, agentName } = task;
    const runtime = this.runtimes.forAgent(agentName);
    if (!remoteSessionId || !runtime.ownsThreadWriter || this.store.inMemory) throw new Error("无法确认此会话的写入权。");
    this.assertTaskAcceptsWork(localSessionId);
    // Re-inspect the server-derived lock. The browser never chooses a PID or a path.
    const { access, owner, lock } = await this.inspectWorkspaceChat(task);
    if (runtime.ownsThreadWriter(localSessionId, remoteSessionId)) return { occupied: false };
    const current = this.store.getSession(localSessionId);
    if (!owner || !lock || revision !== access.writerRevision || runtime.getSession(localSessionId)?.activeTurnId
      || (current ? current.remoteSessionId !== remoteSessionId || current.agentName !== agentName || current.status === "closed"
        : !task.cwd || this.store.findSessionByRemoteSessionId(remoteSessionId, undefined, agentName))) {
      throw new Error("占用进程或会话已变化，请重试后确认。");
    }
    const input = { ...this.runtimeSessionInput(current ?? task), remoteSessionId,
      lastTurnId: current?.lastTurnId, lastTurnStatus: current?.lastTurnStatus };
    try {
      await this.threadWriterProcesses.close(owner, false, "writer");
    } catch (error) {
      this.logger.warn({ error, task: task.localSessionId, pid: owner.writerPid }, "Could not end the Workspace thread writer.");
      throw new Error("未能确认占用进程已结束，请重试检查。");
    }
    runtime.invalidateWriterCheck?.(remoteSessionId);
    // Resume immediately: another OS inspection gives Desktop time to reopen the
    // thread. Only retry a still-held lock (SIGTERM can take time), never close twice.
    const deadline = Date.now() + 5_000;
    let session: RuntimeSession;
    for (;;) {
      this.assertTaskAcceptsWork(localSessionId);
      try {
        session = await runtime.resumeSession(input);
        break;
      } catch (error) {
        if (!(error instanceof ThreadOccupiedError) && activeWriterThreadId(error) !== remoteSessionId) {
          this.logger.warn({ error, task: localSessionId }, "Failed to take over the Workspace thread.");
          throw new Error("未能接手原会话，请重试检查。", { cause: error });
        }
        const result = await this.controlWorkspaceChatAccess(task);
        if (result.occupied && result.writerRevision !== revision) return result;
        if (Date.now() >= deadline) throw new Error("原会话仍被占用，请退出其他应用后重试。");
        await delay(100);
      }
    }
    if (session.remoteSessionId !== remoteSessionId || !runtime.ownsThreadWriter(localSessionId, remoteSessionId)) {
      throw new Error("未能确认 Agent Bot 已接手原会话，请重试检查。");
    }
    this.assertTaskAcceptsWork(localSessionId);
    const record = this.store.getSession(localSessionId) ?? this.controlAttachWorkspaceChat(task);
    if (record.remoteSessionId !== remoteSessionId || record.agentName !== agentName) throw new Error("会话已变化，请刷新后重试。");
    this.settingsOnlySessions.delete(localSessionId);
    this.persistRuntimeSession(record, session, "ready");
    this.outbound.registerSession(localSessionId, this.controlSessionContextKey(record), session.title, record.cwd,
      this.agentLabel(agentName), session.model, session.modelProvider, session.reasoningEffort);
    return { occupied: false };
  }

  async controlForkWorkspaceChat(task: SessionRecord): Promise<SessionRecord> {
    const runtime = this.runtimes.forAgent(task.agentName);
    if (agentCapabilities(runtime, task.localSessionId).forkLatestOnly) {
      const source = this.requireControlSession(task.localSessionId);
      const head = this.store.workspaceTurnHead(source);
      if (!head) throw new Error("请先完成至少一轮对话。");
      return this.controlForkWorkspaceTask(source.localSessionId, head);
    }
    if (!task.remoteSessionId || task.status === "closed" || !supportsWorkspaceChat(runtime)
      || !runtime.forkSession || !runtime.readRemoteForkSource) throw new Error("当前会话不支持创建分支。");
    // The other client may have completed more turns than our local history knows about.
    const remote = await runtime.readRemoteForkSource(task.remoteSessionId);
    if (remote.id !== task.remoteSessionId) throw new Error("会话已变化，请刷新后重试。");
    const source = this.store.getSession(task.localSessionId);
    if (source && (source.remoteSessionId !== remote.id || source.status === "closed")) throw new Error("会话已变化，请刷新后重试。");
    const plan = this.forkPlan("当前任务", runtime, task.agentName, remote.id, source, remote);
    plan.modelProvider ??= task.modelProvider;
    plan.model ??= task.model;
    plan.reasoningEffort = remote.reasoningEffort ?? task.reasoningEffort;
    plan.permissionMode = task.permissionMode ?? remote.permissionMode ?? this.ensureAgent(task.agentName).defaults?.permissionMode ?? "auto";
    return (await this.forkSessionIntoContext(undefined, plan)).record;
  }

  async controlSwitchTask(
    localSessionId: string,
    targetLocalSessionId?: string,
    previous = false,
  ): Promise<SessionRecord> {
    const anchor = this.requireControlSession(localSessionId);
    const contextKey = this.controlSessionContextKey(anchor);
    const replyTarget = this.controlSessionReplyTarget(anchor);
    const target = previous ? undefined : targetLocalSessionId ?? anchor.localSessionId;
    await this.outbound.withReplyTarget(contextKey, replyTarget, () => this.switchSession(contextKey, target));
    return this.requireCurrentSession(contextKey);
  }

  async drainScheduledPrompts(localSessionId: string): Promise<void> {
    if (this.lifecycle?.canStartScheduledTasks?.() === false) return;
    await this.scheduleNextQueuedPrompt(localSessionId);
  }

  async notifySchedule(job: ScheduledJob, text: string, images?: string[]): Promise<void> {
    const task = job.creationFingerprint ? this.store.getSession(job.localSessionId) : undefined;
    const contextKey = task ? this.workspaceSessionContextKey(task, job.contextKey) : job.contextKey;
    if (isWorkspaceContextKey(contextKey)) return;
    const target = contextKey === job.contextKey && job.replyMessageId ? { messageId: job.replyMessageId, replyInThread: true as const }
      : task ? this.controlSessionReplyTarget(task, contextKey) : undefined;
    if (task && isThreadContextKey(contextKey) && !target) throw new Error("缺少话题回复位置。");
    await this.outbound.withReplyTarget(contextKey, target, async () => {
      const parts = splitMarkdown(text);
      if (images?.length) {
        const last = parts.pop() ?? "";
        for (const part of parts) await this.outbound.sendText(contextKey, part);
        await this.outbound.sendPromptImages(contextKey, last, images);
      } else {
        for (const part of parts) await this.outbound.sendText(contextKey, part);
      }
    });
  }

  async controlSchedule(command: ScheduleCommand, localSessionId?: string): Promise<unknown> {
    command = scheduleCommandSchema.parse(command);
    if (command.operation === "list") return this.store.schedules.list(undefined, 100);
    if (command.operation === "add") {
      if (!localSessionId || !command.input) throw new Error("需要目标任务和计划参数。");
      const session = this.requireControlSession(localSessionId);
      const contextKey = this.controlSessionContextKey(session);
      const target = this.controlSessionReplyTarget(session);
      const job = this.createSchedule(command.input, session.localSessionId, contextKey, target?.messageId);
      await this.outbound.withReplyTarget(contextKey, target, () => this.showSchedule(job));
      return job;
    }
    const saved = this.store.schedules.get(command.id ?? "");
    if (saved && command.operation === "show") return saved;
    if (saved && command.operation === "history") return this.store.schedules.runs(saved.id);
    const job = this.store.schedules.require(command.id ?? "");
    if (command.operation === "show") return job;
    if (command.operation === "history") return this.store.schedules.runs(job.id);
    if (command.operation === "edit") {
      if (!command.input) throw new Error("需要计划参数。");
      const updated = this.editSchedule(job, command.input);
      const target = job.replyMessageId ? { messageId: job.replyMessageId, replyInThread: true as const } : undefined;
      await this.outbound.withReplyTarget(job.contextKey, target, () => this.showSchedule(updated));
      return updated;
    }
    if (command.operation === "run" || command.operation === "resume" || command.operation === "pause" || command.operation === "delete") {
      return this.controlWorkspaceScheduleAction(job, command.operation);
    }
    throw new Error("无效的定时任务操作。");
  }

  private requireSettingsOwner(userId?: string): SettingsStore {
    if (!this.config.feishu.userOpenId || userId !== this.config.feishu.userOpenId) {
      throw new Error("只有 Agent Bot 所有者可以管理全局配置。");
    }
    if (!this.lifecycle?.settings) throw new Error("当前运行方式不支持配置面板。");
    return this.lifecycle.settings;
  }

  private async handleSettingsAction(action: CardAction, replyTarget?: MessageReplyTarget): Promise<void> {
    const settings = this.requireSettingsOwner(action.userId);
    return this.globalSettingsOperations.run("profile", () => this.handleSettingsActionNow(settings, action, replyTarget));
  }

  private async settingsCatalog(snapshot: SettingsSnapshot, selectedProvider?: string): Promise<SettingsCatalog | undefined> {
    if (!snapshot.agentName) return undefined;
    let providers: SettingsCatalog["providers"];
    try {
      const runtime = this.runtimes.forAgent(snapshot.agentName);
      providers = await runtime.listModelProviders?.() ?? [];
      const requested = selectedProvider ?? snapshot.modelProvider;
      const provider = requested || providers.find((entry) => entry.isDefault)?.id;
      const result = await this.modelOptions(runtime, provider,
        selectedProvider === undefined || selectedProvider === (snapshot.modelProvider ?? "") ? snapshot.model : undefined);
      return { models: result.models, providers,
        ...(result.warning || result.models.length === 0
          ? { warning: "模型列表暂不可完整获取；保留当前配置，也可选择使用 Agent 默认。" } : {}) };
    } catch {
      return { models: [], providers, warning: "无法获取模型列表；保留当前配置，也可选择使用 Agent 默认。" };
    }
  }

  private async handleSettingsActionNow(settings: SettingsStore, action: CardAction, replyTarget?: MessageReplyTarget): Promise<void> {
    const kind = action.value.action;
    if (kind === "bot_settings_restart") {
      await this.lifecycle!.restart(action.contextKey, false, replyTarget);
      return;
    }
    if (!["bot_settings_show", "bot_settings_agent", "bot_settings_change"].includes(String(kind))) throw new Error("无效的配置操作。");
    const messageId = requiredCardMessageId(action.messageId);
    const agentValue = kind === "bot_settings_agent" ? action.value.option : action.value.agentName;
    const agentName = typeof agentValue === "string" ? agentValue : undefined;
    const current = settings.read(action.value.section, agentName);
    const selectedProvider = kind === "bot_settings_change" && action.value.field === "modelProvider" && typeof action.value.option === "string"
      ? (action.value.option === "__agent_default__" ? "" : action.value.option) : undefined;
    const catalog = await this.settingsCatalog(current, selectedProvider);
    if (settings.read(current.section, current.agentName).revision !== current.revision)
      throw new Error("配置已变化，请刷新面板后重新编辑。");
    let snapshot = settings.read(current.section, current.agentName, catalog);
    let notice: string | undefined;
    if (kind === "bot_settings_change") {
      const field = snapshot.fields.find((entry) => entry.name === action.value.field);
      const value = field?.kind === "boolean" ? action.value.checked
        : field?.kind === "select" ? action.value.option : action.value.inputValue;
      try {
        snapshot = settings.saveField(snapshot.section, snapshot.agentName, action.value.field, action.value.revision, value, catalog);
        if (["modelProvider", "model"].includes(String(action.value.field))
          && current.agentName && settings.read("agents", current.agentName).values.reasoningEffort === ""
          && current.reasoningEffort) notice = "已自动保存，思考强度已恢复 Agent 默认；安全重启后生效。";
      } catch (error) {
        snapshot = settings.read(current.section, current.agentName, await this.settingsCatalog(current));
        notice = `未保存：${error instanceof Error ? error.message : "配置保存失败，请重试。"}`;
      }
    }
    await this.outbound.updateInteractiveCard(action.contextKey, messageId, renderSettingsCard(snapshot, action.contextKey, notice));
  }

  controlCreateWorkspaceSchedule(localSessionId: string, input: ScheduleInput, request: string,
    upload?: { attachments?: ScheduledJob["attachments"]; fingerprint: string }): ScheduledJob {
    const task = this.requireControlSession(localSessionId);
    const contextKey = this.workspaceSessionContextKey(task);
    return this.createSchedule(input, localSessionId, contextKey, this.controlSessionReplyTarget(task, contextKey)?.messageId, request, upload);
  }

  controlEditWorkspaceSchedule(job: ScheduledJob, input: ScheduleInput): ScheduledJob {
    return this.editSchedule(job, input);
  }

  private editSchedule(job: ScheduledJob, input: ScheduleInput): ScheduledJob {
    this.assertScheduleTarget(job);
    return this.store.schedules.edit(job.id, job.revision, input);
  }

  async controlWorkspaceScheduleAction(job: ScheduledJob, action: "pause" | "resume" | "delete" | "run") {
    if (action === "resume" || action === "run") this.assertScheduleTarget(job);
    if (action !== "run") return this.store.schedules.change(job.id, job.revision, action);
    const run = this.store.schedules.dispatch(job, Date.now(), Date.now(), { manual: true });
    await this.drainScheduledPrompts(job.localSessionId);
    return run;
  }

  private createSchedule(input: ScheduleInput, localSessionId: string, contextKey: string, replyMessageId?: string, creationRequest?: string,
    upload?: { attachments?: ScheduledJob["attachments"]; fingerprint: string }): ScheduledJob {
    if (this.requireSession(contextKey, localSessionId).status === "closed") throw new Error("目标任务已关闭，不能创建计划。");
    if (isThreadContextKey(contextKey) && !replyMessageId) throw new Error("缺少话题回复位置，请在原话题中创建计划。");
    if (!this.outbound.canRoute(contextKey)) throw new Error("任务的原始会话不可用，无法创建定时计划。");
    return this.store.schedules.create(input, { localSessionId, contextKey, replyMessageId, ownerId: this.store.identity.profile.id }, undefined, creationRequest, upload);
  }

  private assertScheduleTarget(job: ScheduledJob): void {
    if (!this.store.identity.isOwner(job.ownerId)) throw new Error("计划所有者已变化，请重新创建计划。");
    const session = this.store.getSession(job.localSessionId);
    if (!session || session.status === "closed") throw new Error("目标任务已关闭，不能执行该计划。");
    if (this.isWorkspaceTaskArchiving(job.localSessionId)) throw new Error("任务正在归档，请稍后重试。");
    if (!this.outbound.canRoute(job.contextKey)) throw new Error("计划的原始会话不可用。");
  }

  private async showSchedule(job: ScheduledJob, messageId?: string, history = false): Promise<void> {
    const title = this.store.getSession(job.localSessionId)?.title ?? job.localSessionId;
    const card = renderSchedule(job, title, this.store.schedules.runs(job.id, history ? 10 : 1), history);
    if (messageId) await this.outbound.updateInteractiveCard(job.contextKey, messageId, card);
    else await this.outbound.sendInteractiveCard(job.contextKey, card);
  }

  private async showScheduleList(contextKey: string, page = 0, messageId?: string): Promise<void> {
    if (!Number.isSafeInteger(page) || page < 0 || page > 10_000) throw new Error("无效的计划页码。");
    const card = renderScheduleList(this.store.schedules.list(contextKey, 11, page * 10), contextKey, page);
    if (messageId) await this.outbound.updateInteractiveCard(contextKey, messageId, card);
    else await this.outbound.sendInteractiveCard(contextKey, card);
  }

  private async handleScheduleAction(action: CardAction, replyTarget?: MessageReplyTarget): Promise<void> {
    if (!this.config.feishu.userOpenId || action.userId !== this.config.feishu.userOpenId) throw new Error("只有 Agent Bot 所有者可以管理定时任务。");
    const operation = String(action.value.action).slice("schedule_".length);
    const messageId = requiredCardMessageId(action.messageId);
    if (operation === "list") return this.showScheduleList(action.contextKey, Number(action.value.page ?? 0), messageId);
    if (operation === "new") {
      const session = this.requireCurrentSession(action.contextKey);
      return this.outbound.updateInteractiveCard(action.contextKey, messageId, renderScheduleForm(action.contextKey, undefined, session.localSessionId));
    }
    const id = String(action.value.scheduleId ?? "");
    const job = id ? (["show", "history"].includes(operation) ? this.store.schedules.get(id) : this.store.schedules.require(id)) : undefined;
    if (job && (job.contextKey !== action.contextKey || !this.store.identity.isOwner(job.ownerId))) throw new Error("此会话无权操作该计划。");
    if (operation === "show" || operation === "history") {
      if (!job) throw new Error("计划不存在。");
      return this.showSchedule(job, messageId, operation === "history");
    }
    if (job && job.revision !== Number(action.value.revision)) throw new Error("计划卡片已过期，请刷新。");
    if (operation === "resolve" && job) {
      const run = this.store.schedules.getRun(String(action.value.runId ?? ""));
      if (!run || run.jobId !== job.id || run.status !== "unknown") throw new Error("本次运行状态已变化，请刷新。");
      const session = this.store.getSession(job.localSessionId);
      if (session && run.turnId && this.runtimes.forAgent(session.agentName).getSession(session.localSessionId)?.activeTurnId === run.turnId) {
        throw new Error("本次运行仍活跃，请先停止或等待完成。");
      }
      this.store.schedules.finish(run.id, "cancelled", "用户已核实本次运行结束，解除调度阻塞。");
      return this.showSchedule(job, messageId, true);
    }
    if (operation === "edit") {
      if (!job) throw new Error("计划不存在。");
      return this.outbound.updateInteractiveCard(action.contextKey, messageId, renderScheduleForm(action.contextKey, job));
    }
    if (operation === "submit") {
      const form = action.value.formValue as Record<string, unknown> | undefined;
      if (!form || typeof form !== "object") throw new Error("缺少计划表单。");
      const string = (key: string) => typeof form[key] === "string" ? form[key] as string : "";
      const input: ScheduleInput = { name: string("name"), prompt: string("prompt"), timeZone: string("timeZone"),
        maxDelayMinutes: Number(string("maxDelayMinutes")), catchUpMinutes: Number(string("catchUpMinutes")),
        ...(string("startsAt").trim() ? { startsAt: string("startsAt") } : {}),
        ...(string("endsAt").trim() ? { endsAt: string("endsAt") } : {}),
        ...(string("cron").trim() ? { cron: string("cron") } : {}), ...(string("at").trim() ? { at: string("at") } : {}) };
      if (job?.spec.prompt && job.spec.prompt.length > 1000 && !input.prompt.trim()) input.prompt = job.spec.prompt;
      const request = createHash("sha256").update(JSON.stringify(["schedule-form", action.contextKey, messageId, action.value.requestId]))
        .digest("hex").slice(0, 32);
      const updated = job ? this.editSchedule(job, input)
        : this.createSchedule(input, String(action.value.sessionId ?? ""), action.contextKey, replyTarget?.messageId, request);
      return this.showSchedule(updated, messageId);
    }
    if (!job) throw new Error("计划不存在。");
    if (operation === "run") {
      await this.controlSchedule({ operation: "run", id: job.id });
      return this.showSchedule(this.store.schedules.require(job.id), messageId, true);
    }
    if (operation !== "pause" && operation !== "resume" && operation !== "delete") throw new Error("无效的定时任务操作。");
    if (operation === "resume") this.assertScheduleTarget(job);
    const updated = this.store.schedules.change(job.id, job.revision, operation);
    await this.showSchedule(updated, messageId);
  }

  async controlQueueTaskPrompt(localSessionId: string, text: string, localImagePaths?: string[], workspaceRequestId?: string,
    files?: Array<{ fileName: string; filePath: string }>, quotes?: PromptQuote[]): Promise<{ promptId: string; queued: number }> {
    const promptText = text.trim() || promptQuoteInstruction(quotes) || (files?.length ? defaultResourcePromptFromCounts(localImagePaths?.length ?? 0, files.length) : "");
    const modelPrompt = appendPromptQuotes(promptText, quotes);
    const skills = this.workspacePromptSkills(localSessionId, workspaceRequestId);
    await this.controlValidateWorkspaceSkills(localSessionId, skills);
    if (!promptText && !localImagePaths?.length && !skills?.length) throw new Error("The queued Prompt cannot be empty.");
    const record = this.requireControlSession(localSessionId);
    const contextKey = workspaceRequestId ? this.workspaceSessionContextKey(record) : this.controlSessionContextKey(record);
    const replyTarget = this.controlSessionReplyTarget(record, workspaceRequestId ? contextKey : undefined);
    const queued = this.persistQueuedPrompt(record.localSessionId, contextKey, files?.length ? appendDownloadedFiles(modelPrompt, files) : modelPrompt, {
      replyTarget, localImagePaths, promptId: workspaceRequestId ? `workspace:${workspaceRequestId}` : undefined,
      displayPrompt: files?.length || quotes?.length ? promptText : undefined,
    });
    this.store.audit(contextKey, "queued_prompt_added", {
      promptId: queued.promptId,
      localSessionId: record.localSessionId,
      source: workspaceRequestId ? "workspace" : "cli",
      requestId: workspaceRequestId,
      queuedAt: queued.createdAt,
    });
    const queuedCount = this.store.countQueuedPrompts(record.localSessionId);
    await this.scheduleNextQueuedPrompt(record.localSessionId);
    if (this.store.hasQueuedPrompt(queued.promptId)) await this.refreshPromptQueueCards(record.localSessionId, Boolean(workspaceRequestId));
    return { promptId: queued.promptId, queued: queuedCount };
  }

  async controlCancelWorkspaceQueue(localSessionId: string, promptId: string, request: string): Promise<boolean> {
    const task = this.requireControlSession(localSessionId);
    const { cancelled, prompt } = this.store.cancelWorkspaceQueuedPrompt(promptId, localSessionId, request);
    if (prompt) await this.finishQueuedPromptCancellation(prompt, this.workspaceSessionContextKey(task), true).catch(error => {
      this.logger.warn({ error, localSessionId, promptId }, "Failed to refresh a cancelled Workspace prompt.");
    });
    return cancelled;
  }

  async controlEditWorkspaceQueue(prompt: QueuedPromptRecord, content: Pick<QueuedPromptRecord, "text" | "displayPrompt">): Promise<boolean> {
    this.requireControlSession(prompt.localSessionId);
    if (!this.store.updateQueuedPrompt(prompt, content)) return false;
    this.store.audit(prompt.contextKey, "queued_prompt_edited", {
      promptId: prompt.promptId, localSessionId: prompt.localSessionId, source: "workspace",
    });
    await this.refreshPromptQueueCards(prompt.localSessionId, true);
    return true;
  }

  controlTaskAgent(localSessionId: string, agentName?: string): {
    current: string;
    agents: Array<{ name: string; title: string }>;
  } {
    const record = this.requireControlSession(localSessionId);
    const contextKey = this.controlSessionContextKey(record);
    const context = this.store.getOrCreateUserContext(contextKey, this.config.defaults.agent!);
    if (agentName) {
      this.ensureAgent(agentName);
      this.store.setDefaultAgent(contextKey, agentName);
    }
    return {
      current: agentName ?? context.defaultAgent,
      agents: Object.entries(this.config.agents).map(([name, agent]) => ({ name, title: agent.title })),
    };
  }

  async controlTaskSettings(
    localSessionId: string,
    setting?: "provider" | "model" | "thinking" | "context" | "permissions",
    value?: string,
    options: Pick<ModelCardOptions, "quiet" | "selection"> = {},
  ): Promise<{
    session: SessionRecord;
    providers: Awaited<ReturnType<NonNullable<AgentRuntime["listModelProviders"]>>>;
    models: Awaited<ReturnType<AgentRuntime["listModels"]>>;
    reasoningOptions: Awaited<ReturnType<AgentRuntime["listModels"]>>[number]["supportedReasoningEfforts"];
    permissionModes: PermissionMode[];
    pendingProvider?: PendingProviderSettings;
  }> {
    const record = this.requireControlSession(localSessionId);
    if (setting && !value?.trim()) throw new Error(`task ${setting} requires a value.`);
    const nextValue = value?.trim();
    if (setting && nextValue) {
      const contextKey = this.controlSessionContextKey(record);
      await this.outbound.withReplyTarget(contextKey, this.controlSessionReplyTarget(record), async () => {
        const target = { sessionId: record.localSessionId, ...options };
        if (setting === "provider") await this.selectProvider(contextKey, nextValue, target);
        else if (setting === "model") await this.model(contextKey, nextValue, target);
        else if (setting === "thinking") await this.thinking(contextKey, nextValue, target);
        else if (setting === "context") await this.setModelContext(record.localSessionId, nextValue);
        else {
          if (nextValue !== "auto" && nextValue !== "confirm") throw new Error("task permissions accepts auto or confirm.");
          await this.permissions(contextKey, nextValue, target);
        }
      });
    }
    return this.settingsOperations.run(localSessionId, async () => {
      const loaded = await this.loadSession(this.store.getSession(localSessionId) ?? record, true);
      const session = this.store.getSession(record.localSessionId) ?? record;
      const pending = this.store.getPendingProviderSettings(record.localSessionId);
      const selected = pending?.settings ?? session;
      const models = await this.sessionModels(loaded, selected.modelProvider, selected.model);
      const currentModel = models.find((candidate) => candidate.id === selected.model)
        ?? models.find((candidate) => candidate.isDefault);
      const providers = loaded.runtime.listModelProviders
        ? await this.modelProviderOptions(loaded)
        : [];
      return {
        session,
        pendingProvider: pending,
        providers,
        models,
        reasoningOptions: currentModel ? modelWithContext(currentModel, selected.modelBackendVariant).supportedReasoningEfforts : [],
        permissionModes: ["auto", "confirm"],
      };
    });
  }

  private async setModelContext(localSessionId: string, variant: string): Promise<void> {
    await this.settingsOperations.run(localSessionId, async () => {
      const record = this.requireControlSession(localSessionId);
      const loaded = await this.loadSession(record, true);
      const pending = this.store.getPendingProviderSettings(localSessionId);
      const selected = pending?.settings ?? loaded.session;
      const models = await this.sessionModels(loaded, selected.modelProvider, selected.model);
      const model = models.find(item => item.id === selected.model) ?? models.find(item => item.isDefault);
      if (!model || !modelContextOption(model, variant)) throw new Error("当前模型不支持选中的上下文大小，请重新选择模型。");
      const contextual = modelWithContext(model, variant);
      const effort = contextual.supportedReasoningEfforts.some(item => item.value === selected.reasoningEffort)
        ? selected.reasoningEffort : contextual.defaultReasoningEffort ?? contextual.supportedReasoningEfforts[0]?.value;
      if (pending) {
        await this.savePendingProviderSelection(loaded, { ...pending.settings, modelBackendVariant: variant,
          reasoningEffort: effort ?? pending.settings.reasoningEffort }, this.controlSessionContextKey(record), { quiet: true }, "model");
        return;
      }
      await this.sessionHydrationOperations.run(localSessionId, async () => {
        await loaded.runtime.setModel(localSessionId, model.id, variant);
        if (effort && effort !== selected.reasoningEffort) await loaded.runtime.setReasoningEffort(localSessionId, effort);
        this.store.updateRuntimeSession(localSessionId, { model: model.id, modelBackendVariant: variant, reasoningEffort: effort });
        this.outbound.updateSessionModel(localSessionId, model.id, selected.modelProvider, effort);
      });
    });
  }

  async controlTaskGoal(
    localSessionId: string,
    action: "show" | "set" | "edit" | "pause" | "resume" | "clear",
    objective?: string,
  ): Promise<{ goal?: RuntimeGoal; cleared?: boolean }> {
    const record = this.requireControlSession(localSessionId);
    const loaded = await this.loadSession(record);
    if (loaded.runtime.kind !== "codex" || !loaded.runtime.getGoal || !loaded.runtime.setGoal || !loaded.runtime.clearGoal) {
      throw new Error("The current Agent does not support Goal mode.");
    }
    if (action === "show") return { goal: await loaded.runtime.getGoal(record.localSessionId) };
    if (action === "clear") return { cleared: await loaded.runtime.clearGoal(record.localSessionId) };
    const current = await loaded.runtime.getGoal(record.localSessionId);
    if (action === "pause" || action === "resume") {
      if (!current) throw new Error("The task has no Goal.");
      return { goal: await loaded.runtime.setGoal(record.localSessionId, { status: action === "pause" ? "paused" : "active" }) };
    }
    const nextObjective = objective?.trim();
    if (!nextObjective) throw new Error(`task goal ${action} requires an objective.`);
    validateGoalObjective(nextObjective);
    if (action === "set" && current && current.status !== "complete") {
      throw new Error("The task already has an unfinished Goal. Use task goal <task> edit <objective>, or clear it first.");
    }
    if (action === "edit" && !current) throw new Error("The task has no Goal to edit.");
    return {
      goal: await loaded.runtime.setGoal(record.localSessionId, {
        objective: nextObjective,
        status: action === "edit" ? current!.status : "active",
        ...(action === "edit" ? { tokenBudget: current!.tokenBudget } : {}),
      }),
    };
  }

  async controlListTaskTurns(localSessionId: string): Promise<{
    session: SessionRecord;
    turns: Array<{
      sequence: number;
      turnId: string;
      parentTurnId?: string;
      prompt?: string;
      startedAt?: number;
      completedAt?: number;
      current: boolean;
    }>;
  }> {
    const session = this.requireControlSession(localSessionId);
    if (!session.remoteSessionId || !this.isCodexSession(session)) {
      throw new Error("The task is not an App Server task that can be reset.");
    }
    await this.hydrateTaskTurnHistory(session);
    const rows = this.store.listTaskTurnGraphIndex(session.localSessionId);
    const graph = buildTurnGraphRows(rows.map((turn) => ({ turnId: turn.turnId, parentTurnId: turn.parentTurnId })));
    return {
      session,
      turns: rows.flatMap((turn, index) => {
        const snapshot = this.store.getTurnPromptSummary(turn.turnId);
        if (!snapshot) return [];
        return [{
          sequence: graph[index]!.sequence,
          turnId: turn.turnId,
          parentTurnId: turn.parentTurnId,
          prompt: snapshot.prompt ?? snapshot.taskTitle,
          startedAt: snapshot.startedAt,
          completedAt: snapshot.completedAt,
          current: session.lastTurnId === turn.turnId && session.lastTurnStatus === "completed",
        }];
      }),
    };
  }

  async controlResetTaskToTurn(localSessionId: string, turnId: string, options?: { quiet?: boolean }): Promise<SessionRecord> {
    const record = this.requireControlSession(localSessionId);
    const contextKey = this.controlSessionContextKey(record);
    await this.runSessionReset(record.localSessionId, async () => {
      if (!options?.quiet) await this.outbound.sendText(contextKey, TURN_RESET_STARTED_MESSAGE);
      await this.performSessionReset(contextKey, record, turnId, false);
    });
    return this.store.getSession(record.localSessionId) ?? record;
  }

  private async rerunWorkspacePrompt(record: SessionRecord, submission: WorkspacePromptSubmission,
    { turn, head }: NonNullable<WorkspacePromptSubmission["edit"]>, text: string,
    displayPrompt: string | undefined, replyTarget?: MessageReplyTarget): Promise<void> {
    const sessionId = record.localSessionId;
    await this.runSessionReset(sessionId, () => this.settingsOperations.run(sessionId, async () => {
      const current = this.requireControlSession(sessionId), store = this.store;
      const priorReset = store.workspacePromptEditReset(sessionId, submission.requestId);
      const currentHead = store.workspaceTurnHead(current);
      if (priorReset ? priorReset.remote !== current.remoteSessionId || (priorReset.anchor ?? undefined) !== currentHead : head !== currentHead) {
        throw new TurnNotSubmittedError("任务的对话已变化，请刷新后重新编辑。");
      }
      const running = current.status === "running" || current.lastTurnStatus === "running" || current.lastTurnStatus === "waiting_for_approval";
      if (current.status === "closed" || current.status === "starting" || (priorReset && running)
        || store.hasUnknownTurnAttemptForSession(sessionId) || store.hasCancellationRequestedForSession(sessionId)
        || store.getPendingProviderSettings(sessionId) || this.responseContinuations.has(sessionId)
        || this.planHandoffs.has(sessionId) || this.llmRetryingSessions.has(sessionId)) {
        throw new TurnNotSubmittedError("请等任务停止执行、完成运行设置变更后再重发。");
      }
      // The targeted stop advances the generation once. A later Stop must still cancel the replacement.
      const generation = store.executionGeneration(sessionId) + (running ? 1 : 0);
      let anchor = priorReset?.anchor ?? undefined;
      if (!priorReset) {
        const previous = store.workspaceTurnPage(sessionId, currentHead, turn, 1);
        if (previous.beforeMissing) throw new TurnNotSubmittedError("当前对话分支中没有该消息。");
        anchor = previous.ids[0];
        await this.performSessionReset(record.contextKey, current, anchor ?? null, false, {
          requestId: submission.requestId, turn, interrupt: running ? { head, generation } : undefined,
        });
      }
      const latest = this.requireControlSession(sessionId);
      const loaded = await this.loadSession({ ...latest, contextKey: record.contextKey });
      if ((await this.assertSessionTurnOwnership(latest, loaded.runtime))?.active || loaded.session.activeTurnId) {
        throw new TurnNotSubmittedError("任务仍在执行，未重发消息。");
      }
      this.recoverySupersededSessions.add(sessionId);
      const replacement = await this.startTurnNow(loaded, text, replyTarget, submission.localImagePaths, {
        displayPrompt, executionGeneration: generation, workspaceRequestId: submission.requestId,
        onWorkspaceSubmitting: submission.onSubmitting,
      });
      store.saveTurnParent(replacement, sessionId, anchor ?? null, true);
    }), false);
  }

  controlTaskMute(localSessionId: string, enabled?: boolean): { contextKey: string; enabled: boolean } {
    const record = this.requireControlSession(localSessionId);
    const contextKey = baseChatContextKey(this.controlSessionContextKey(record));
    const chat = this.store.getChatContext(contextKey);
    if (chat?.chatType !== "group") throw new Error("task mute is only available for group chats.");
    const next = enabled ?? Boolean(chat.requiresMention);
    if (enabled !== undefined) this.store.setChatRequiresMention(contextKey, enabled);
    return { contextKey, enabled: next };
  }

  async controlRunTaskShell(localSessionId: string, command: string): Promise<ShellCommandResult & {
    cwd: string;
    command: string;
  }> {
    const record = this.requireControlSession(localSessionId);
    const normalized = command.trim();
    if (!normalized) throw new Error("task shell requires a command.");
    return { ...await this.shellCommandExecutor(normalized, record.cwd), cwd: record.cwd, command: normalized };
  }

  async controlListTaskDirectory(
    localSessionId: string,
    requestedDirectory?: string,
    requestedPage = 0,
  ): Promise<{
    directory: string;
    parentDirectory?: string;
    page: number;
    totalPages: number;
    totalEntries: number;
    entries: Array<{
      name: string;
      path: string;
      kind: "directory" | "image" | "binary" | "file" | "drive";
    }>;
  }> {
    const record = this.requireControlSession(localSessionId);
    if (requestedDirectory === WINDOWS_DRIVES_DIRECTORY) {
      const drives = await this.windowsDriveLister();
      const totalPages = Math.max(1, Math.ceil(drives.length / DIRECTORY_PAGE_SIZE));
      const page = Math.min(Math.max(0, Math.trunc(requestedPage)), totalPages - 1);
      return {
        directory: WINDOWS_DRIVES_DIRECTORY,
        page,
        totalPages,
        totalEntries: drives.length,
        entries: drives.slice(page * DIRECTORY_PAGE_SIZE, (page + 1) * DIRECTORY_PAGE_SIZE).map((drive) => ({
          name: windowsDriveDisplayName(drive),
          path: drive.root,
          kind: "drive" as const,
        })),
      };
    }
    const directory = requestedDirectory === undefined
      ? path.resolve(record.cwd)
      : resolveUserPath(requestedDirectory, record.cwd);
    await this.assertBrowsableDirectory(directory);
    const entries = (await fs.readdir(directory, { withFileTypes: true }))
      .map((entry) => ({
        dirent: entry,
        name: entry.name,
        path: path.join(directory, entry.name),
        kind: entry.isDirectory() ? "directory" as const : "file" as const,
      }))
      .sort((left, right) => Number(right.kind === "directory") - Number(left.kind === "directory")
        || left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: "base" }));
    const totalPages = Math.max(1, Math.ceil(entries.length / DIRECTORY_PAGE_SIZE));
    const page = Math.min(Math.max(0, Math.trunc(requestedPage)), totalPages - 1);
    const parentDirectory = isWindowsDriveRoot(directory) ? WINDOWS_DRIVES_DIRECTORY : path.dirname(directory);
    return {
      directory,
      ...(parentDirectory !== directory ? { parentDirectory } : {}),
      page,
      totalPages,
      totalEntries: entries.length,
      entries: entries
        .slice(page * DIRECTORY_PAGE_SIZE, (page + 1) * DIRECTORY_PAGE_SIZE)
        .map((entry) => ({
          name: entry.name,
          path: entry.path,
          kind: entry.kind === "directory"
            ? "directory" as const
            : directoryBrowserEntryKind(entry.dirent, entry.path),
        })),
    };
  }

  async controlSendTaskFile(localSessionId: string, requestedFilePath: string): Promise<string> {
    const record = this.requireControlSession(localSessionId);
    const filePath = resolveUserPath(requestedFilePath, record.cwd);
    await this.assertSendableFile(filePath);
    const routed = this.controlSessionContextKey(record);
    const bindings = this.store.listSessionContextKeys(localSessionId)
      .filter(key => key.startsWith("chat_id:") || key.startsWith("open_id:"));
    // Workspace turns have no file transport. Never guess between multiple recipients.
    const contextKey = isWorkspaceContextKey(routed) && bindings.length === 1 ? bindings[0] : routed;
    if (!contextKey || !bindings.includes(contextKey)) {
      throw new Error("无法确定任务绑定的飞书会话，请用 --task 指定已绑定的任务。");
    }
    const replyTarget = this.controlSessionReplyTarget(record, contextKey);
    if (isThreadContextKey(contextKey) && !replyTarget) {
      throw new Error("无法定位目标飞书话题，文件未发送。");
    }
    const messageId = await this.outbound.withReplyTarget(contextKey, replyTarget, () => this.outbound.sendFile(contextKey, filePath));
    if (!messageId?.trim()) throw new Error("未收到飞书文件消息 ID，请先核实会话记录再重试。");
    return messageId;
  }

  private cardActionContextKey(action: CardAction): string {
    const explicit = typeof action.value.contextKey === "string" ? action.value.contextKey : undefined;
    if (explicit && baseChatContextKey(explicit) === baseChatContextKey(action.contextKey)) return explicit;

    const sessionReference = typeof action.value.sessionId === "string" ? action.value.sessionId : undefined;
    const session = sessionReference
      ? this.store.getSession(sessionReference) ?? this.findStoredSessionByReference(sessionReference)
      : undefined;
    if (session && baseChatContextKey(session.contextKey) === baseChatContextKey(action.contextKey)) {
      return session.contextKey;
    }

    const turnId = typeof action.value.turnId === "string" ? action.value.turnId : undefined;
    const snapshot = turnId ? turnViewSnapshot(this.store.getTurnSnapshot(turnId)) : undefined;
    const turnSession = snapshot ? this.store.getSession(snapshot.sessionId) : undefined;
    return turnSession && baseChatContextKey(turnSession.contextKey) === baseChatContextKey(action.contextKey)
      ? turnSession.contextKey
      : action.contextKey;
  }

  private resolveCardActionBinding(action: CardAction): CardAction {
    if (typeof action.value.action === "string") return action;
    const token = typeof action.value.t === "string" ? action.value.t : undefined;
    if (!token) return action;
    if (!action.messageId) throw new Error("任务列表卡片缺少消息 ID，请重新发送 /sessions。");
    const value = this.store.getCardActionBinding(action.messageId, token);
    if (!value) throw new Error("任务列表卡片已失效，请重新发送 /sessions。");
    return { ...action, value };
  }

  private async execute(
    contextKey: string,
    command: Command,
    messageId?: string,
    replyTarget?: MessageReplyTarget,
    localImagePaths?: string[],
    userId?: string,
    incomingMessage?: IncomingMessage,
  ): Promise<void> {
    const context = this.store.getOrCreateUserContext(contextKey, this.config.defaults.agent!);
    if (!this.currentSession(contextKey) && isThreadContextKey(contextKey) && commandRequiresCurrentSession(command)) {
      throw new Error(unboundThreadTaskMessage());
    }
    switch (command.type) {
      case "settings": {
        const settings = this.requireSettingsOwner(userId);
        await this.globalSettingsOperations.run("profile", async () => {
          const current = settings.read();
          const catalog = await this.settingsCatalog(current);
          if (settings.read().revision !== current.revision) throw new Error("配置已变化，请重新打开设置。");
          await this.outbound.sendInteractiveCard(contextKey, renderSettingsCard(settings.read("general", undefined, catalog), contextKey));
        });
        return;
      }
      case "schedule": {
        if (!this.config.feishu.userOpenId || userId !== this.config.feishu.userOpenId) throw new Error("只有 Agent Bot 所有者可以管理定时任务。");
        if (command.command.operation === "list") {
          await this.showScheduleList(contextKey);
          return;
        }
        if (command.command.operation === "add") {
          const session = this.requireCurrentSession(contextKey);
          const job = this.createSchedule(command.command.input!, session.localSessionId, contextKey, replyTarget?.messageId);
          await this.showSchedule(job);
          return;
        }
        const job = ["show", "history"].includes(command.command.operation)
          ? this.store.schedules.get(command.command.id ?? "") : this.store.schedules.require(command.command.id ?? "");
        if (!job) throw new Error("计划不存在。");
        if (job.contextKey !== contextKey || !this.store.identity.isOwner(job.ownerId)) throw new Error("此会话无权操作该计划。");
        await this.controlSchedule(command.command);
        if (command.command.operation === "edit") return;
        await this.showSchedule(this.store.schedules.get(job.id)!, undefined, command.command.operation === "history");
        return;
      }
      case "shell":
        await this.runShellCommand(contextKey, command.command, messageId, incomingMessage);
        return;
      case "dir":
        await this.openDirectoryBrowser(contextKey, command.directory);
        return;
      case "file":
        await this.sendCurrentTaskFile(contextKey, command.filePath);
        return;
      case "workspace": {
        const session = this.currentSession(contextKey);
        const url = this.lifecycle?.workspaceUrl?.(session?.cwd ?? context.boundProjectCwd, session?.localSessionId);
        if (!url) throw new Error("当前没有可分享的工作台地址。请在运行 AgentBot 的电脑上执行 agentbot login，完成设备授权后再发送 /workspace。");
        await this.outbound.sendInteractiveCard(contextKey, this.cardRenderer.renderWorkspaceEntry(url));
        return;
      }
      case "new": {
        const agentName = command.agentName ?? context.defaultAgent;
        const agent = this.ensureAgent(agentName);
        if (command.projectless && agent.kind !== "app-server") {
          throw new Error("/new --nodir 仅支持 App Server Agent。");
        }
        await this.outbound.sendText(contextKey, CREATE_TASK_STARTED_MESSAGE);
        await this.createSession(
          contextKey,
          agentName,
          command.projectless
            ? undefined
            : command.cwd === undefined
              ? this.inheritedNewTaskCwd(contextKey)
              : resolveUserPath(command.cwd),
          true,
          false,
          undefined,
          undefined,
          command.title,
          this.inheritedExecutionSettings(contextKey, agentName),
        );
        return;
      }
      case "newgroup": {
        const agentName = command.agentName ?? context.defaultAgent;
        const agent = this.ensureAgent(agentName);
        if (command.projectless && agent.kind !== "app-server") {
          throw new Error("/newgroup --nodir 仅支持 App Server Agent。");
        }
        if (!userId?.startsWith("ou_")) {
          throw new Error("/newgroup 只能由具有 open_id 的飞书用户消息触发。");
        }
        await this.outbound.sendText(contextKey, CREATE_GROUP_STARTED_MESSAGE);
        await this.createFeishuGroup(
          contextKey,
          agentName,
          command.title,
          userId,
          command.cwd === undefined ? undefined : resolveUserPath(command.cwd),
          command.projectless === true,
        );
        return;
      }
      case "clone":
      case "clonegroup": {
        let source = this.currentSession(contextKey);
        let throughTurnId: string | undefined;
        if (incomingMessage?.threadContext && (!source
          || !this.store.findLatestCompletedTurnId(source.localSessionId, contextKey))) {
          const resolved = this.resolveThreadForkAnchor(incomingMessage, false);
          source = resolved.source;
          throughTurnId = resolved.anchor.turnId;
        }
        await this.cloneSession(
          contextKey, source ?? this.requireCurrentSession(contextKey), command.title,
          command.agentName, command.type === "clonegroup", userId, replyTarget, throughTurnId,
        );
        return;
      }
      case "forkgroup":
        await this.forkCurrentSessionToFeishuGroup(contextKey, command.title, userId, incomingMessage);
        return;
      case "fork":
        await this.forkSessionReference(contextKey, command.sessionId);
        return;
      case "title":
        await this.setTitle(contextKey, command.title);
        return;
      case "prompt":
        await this.prompt(
          contextKey,
          command.text,
          messageId,
          replyTarget,
          localImagePaths,
          incomingMessage?.displayText,
        );
        return;
      case "nosteer":
        await this.enqueueNoSteerPrompt(contextKey, command.text, messageId, replyTarget, localImagePaths);
        return;
      case "sessions":
        await this.outbound.sendText(contextKey, LIST_SESSIONS_STARTED_MESSAGE);
        await this.listSessions(contextKey, command.searchTerm);
        return;
      case "switch":
        await this.switchSession(contextKey, command.sessionId);
        return;
      case "agent":
        if (command.agent) await this.setDefaultAgent(contextKey, command.agent);
        else await this.openAgentSettings(contextKey);
        return;
      case "archive": {
        const sessionId = command.sessionId ?? context.currentSessionId;
        if (!sessionId) throw new Error("当前会话没有可归档的任务。请使用 /sessions 查找任务。");
        await this.archiveSessionReference(contextKey, sessionId, {
          announce: true,
          source: "command",
        });
        return;
      }
      case "dismiss":
        await this.openDismissGroupCard(contextKey, userId);
        return;
      case "status":
        await this.outbound.sendText(contextKey, STATUS_STARTED_MESSAGE);
        await this.status(contextKey, command.sessionId);
        return;
      case "goal":
        await this.outbound.sendText(contextKey, GOAL_STARTED_MESSAGE);
        await this.goal(contextKey, command);
        return;
      case "restart":
        if (!this.lifecycle) throw new Error("当前运行方式不支持自动重启。");
        await this.lifecycle.restart(contextKey, command.force === true, replyTarget);
        return;
      case "update":
        if (!this.lifecycle?.showUpdates) throw new Error("当前运行方式不支持检查更新。");
        await this.lifecycle.showUpdates(contextKey, userId);
        return;
      case "release":
        await this.requestAppServerRelease(contextKey);
        return;
      case "mute":
        await this.setGroupMute(contextKey, command.enabled);
        return;
      case "turns":
        if (command.turnReference) {
          await this.outbound.sendText(contextKey, "正在读取轮次运行信息，请稍后。");
          await this.openTurnDetails(contextKey, command.turnReference);
        } else {
          await this.outbound.sendText(contextKey, LIST_TURNS_STARTED_MESSAGE);
          await this.openResetHistory(contextKey);
        }
        return;
      case "model":
        await this.openExecutionSettings(contextKey, "model");
        return;
      case "provider":
        await this.openExecutionSettings(contextKey, "provider");
        return;
      case "thinking":
        await this.openExecutionSettings(contextKey, "thinking");
        return;
      case "permissions":
        await this.openExecutionSettings(contextKey, "permission");
        return;
      case "help":
        await this.help(contextKey);
        return;
      case "stop":
        await this.cancel(contextKey);
        return;
    }
  }

  private turnDeliveryContextKey(localSessionId: string, turnId: string): string | undefined {
    return this.store.getTurnContextKey(turnId)
      ?? this.store.findLatestTurnAttemptByTurnId(turnId)?.contextKey
      ?? this.store.getSession(localSessionId)?.contextKey;
  }

  private restorePersistedSessionRoutes(): void {
    for (const context of this.store.listUserContexts()) {
      if (!context.currentSessionId) continue;
      const session = this.store.getSessionForContext(context.currentSessionId, context.contextKey);
      if (!session || session.status === "closed") continue;
      const turnContextKey = session.lastTurnId
        ? this.turnDeliveryContextKey(session.localSessionId, session.lastTurnId) ?? context.contextKey
        : context.contextKey;
      if (!this.outbound.canRoute(turnContextKey)) continue;
      this.outbound.registerSession(
        session.localSessionId,
        turnContextKey,
        session.title,
        session.cwd,
        this.agentLabel(session.agentName),
        session.model,
        session.modelProvider,
        session.reasoningEffort,
      );
      if (!session.lastTurnId) continue;
      void this.resumeTurnDelivery(session.localSessionId, turnContextKey, session.lastTurnId).catch((error: unknown) => {
        this.logger.warn({ error, sessionId: session.localSessionId }, "Failed to restore persisted turn delivery.");
      });
    }
    for (const turn of this.store.listUndeliveredCompletedTurns()) {
      const contextKey = turn.contextKey ?? this.turnDeliveryContextKey(turn.localSessionId, turn.turnId);
      if (!contextKey || !this.outbound.canRoute(contextKey)) continue;
      void this.resumeTurnDelivery(turn.localSessionId, contextKey, turn.turnId).catch((error: unknown) => {
        this.logger.warn(
          { error, sessionId: turn.localSessionId, turnId: turn.turnId },
          "Failed to resume an undelivered completed turn.",
        );
      });
    }
  }

  private restorePersistedQueuedPrompts(): void {
    if (this.queuedPromptsRestored) return;
    this.queuedPromptsRestored = true;
    for (const sessionId of this.store.listQueuedPromptSessionIds()) {
      const firstPrompt = this.store.listQueuedPrompts(sessionId)[0];
      if (firstPrompt && !this.outbound.canRoute(firstPrompt.contextKey)) continue;
      void this.scheduleNextQueuedPrompt(sessionId).catch((error: unknown) => {
        this.logger.warn({ error, sessionId }, "Failed to resume a persisted prompt queue.");
      });
    }
  }

  async recoverInterruptedTasks(updateRecoveryAttemptIds: readonly string[] = []): Promise<void> {
    if (this.startupRecovery) return this.startupRecovery;
    const recovery = this.runStartupRecovery(new Set(updateRecoveryAttemptIds));
    this.startupRecovery = recovery;
    return recovery;
  }

  private takeRestartPauses() {
    const pauses = this.store.listRestartPauses();
    for (const { localSessionId, attemptId } of pauses) {
      const attempt = attemptId && this.store.getTurnAttempt(attemptId);
      if (attempt && attempt.turnId && attempt.localSessionId === localSessionId) {
        this.restartResumeTurns.add(attempt.turnId);
      }
      this.store.clearRestartPause(localSessionId);
    }
    return pauses;
  }

  async resumeRestartPauses(): Promise<void> {
    await Promise.allSettled(this.restartPausing.values());
    for (const { localSessionId, attemptId } of this.takeRestartPauses()) {
      if (attemptId) {
        const attempt = this.store.getTurnAttempt(attemptId);
        const session = this.store.getSession(localSessionId);
        if (attempt && session && this.canContinueAfterRestart(attempt, session)) {
          this.store.prepareInterruptedTurnAttemptRecovery(attemptId, new Date(0).toISOString());
          const current = this.store.getTurnAttempt(attemptId);
          if (current && isIncompleteTurnAttemptStatus(current.status)) await this.recoverStartupAttempt(current);
        }
      }
      await this.scheduleNextQueuedPrompt(localSessionId);
    }
  }

  private async runStartupRecovery(updateRecoveryAttempts: Set<string>): Promise<void> {
    for (const pause of this.takeRestartPauses()) if (pause.attemptId) updateRecoveryAttempts.add(pause.attemptId);
    const resumedMessages = await this.recoverUnprocessedMessages();
    await this.finishPersistedCancellationRequests();
    await this.recoverShellCommandJobs();
    const recoveryCutoff = Date.now() - RECOVERY_ACTIVITY_WINDOW_MS;
    const cutoff = new Date(recoveryCutoff).toISOString();
    for (const attemptId of updateRecoveryAttempts) {
      const attempt = this.store.getTurnAttempt(attemptId);
      const session = attempt && this.store.getSession(attempt.localSessionId);
      if (attempt && session && this.canContinueAfterRestart(attempt, session)) {
        this.store.prepareInterruptedTurnAttemptRecovery(attemptId, new Date(0).toISOString());
      }
    }
    for (const attempt of this.store.listRecentlyInterruptedTurnAttempts(cutoff)) {
      const session = this.store.getSession(attempt.localSessionId);
      if (session && this.canContinueAfterRestart(attempt, session)) {
        this.store.prepareInterruptedTurnAttemptRecovery(attempt.attemptId, cutoff);
      }
    }
    this.backfillTurnAttemptsForUpgrade();
    // These turns were just started by this worker, not interrupted by the previous one.
    const attempts = this.store.listIncompleteTurnAttempts()
      .filter(attempt => !attempt.messageId || !resumedMessages.has(attempt.messageId));
    const recentAttempts = attempts.filter((attempt) => updateRecoveryAttempts.has(attempt.attemptId) || isRecoveryAttemptRecent(attempt, recoveryCutoff));
    if (recentAttempts.length > 0) {
      this.logger.warn(
        { attemptIds: recentAttempts.map((attempt) => attempt.attemptId) },
        "Recovering unfinished Agent Bot tasks after startup.",
      );
    }
    for (const attempt of attempts) {
      if (!updateRecoveryAttempts.has(attempt.attemptId) && !isRecoveryAttemptRecent(attempt, recoveryCutoff)) {
        await this.expireStaleTurnAttempt(attempt);
        continue;
      }
      await this.recoverStartupAttempt(attempt);
    }
    if (this.recoveryClosed) return;
    for (const pending of this.store.listPendingProviderSettings()) {
      await this.applyPendingProviderWhenIdle(pending.localSessionId);
    }
    this.restorePersistedQueuedPrompts();
  }

  private async recoverStartupAttempt(attempt: TurnAttemptRecord): Promise<void> {
    if (!this.outbound.canRoute(attempt.contextKey)) return;
    this.recoveryRetryStartedAt.set(attempt.attemptId, Date.now());
    try {
      await this.recoverTurnAttempt(attempt);
    } catch (error) {
      await this.handleRecoveryError(attempt.attemptId, error);
    } finally {
      if (!this.recoveryRetryTimers.has(attempt.attemptId)) this.recoveryRetryStartedAt.delete(attempt.attemptId);
    }
  }

  private inboundSuperseded({ message, localSessionId, executionGeneration }: PendingInboundMessage): boolean {
    const current = this.store.getUserContext(message.contextKey)?.currentSessionId;
    return current !== localSessionId
      || Boolean(current && this.store.executionGeneration(current) !== executionGeneration)
      || this.store.inboundMessages.hasNewerMessage(message.messageId, message.contextKey, localSessionId);
  }

  private canRecoverInbound(pending: PendingInboundMessage): boolean {
    const messageAt = Math.min(Date.parse(pending.createdAt), pending.message.createdAt ?? Infinity);
    return messageAt >= Date.now() - RECOVERY_ACTIVITY_WINDOW_MS && !this.inboundSuperseded(pending);
  }

  private assertInboundRecoveryCurrent(messageId?: string): void {
    const pending = messageId && this.inboundInFlight.get(messageId)?.recovery;
    if (pending && !this.canRecoverInbound(pending)) throw new InboundRecoverySupersededError();
  }

  private bindInitialInboundSession(messageId: string, localSessionId: string, generation: number): void {
    if (!this.store.inboundMessages.bindInitialSession(messageId, localSessionId, generation)) return;
    const pending = this.inboundInFlight.get(messageId)?.recovery;
    if (pending) {
      pending.localSessionId = localSessionId;
      pending.executionGeneration = generation;
    }
  }

  private async recoverUnprocessedMessages(): Promise<Set<string>> {
    const resumed = new Set<string>();
    for (const pending of this.store.inboundMessages.listPending()) {
      if (this.recoveryClosed || this.inboundPaused) break;
      const message = pending.message;
      if (this.inboundInFlight.has(message.messageId) || !this.outbound.canRoute(message.contextKey)) continue;
      if (!this.store.inboundMessages.isPending(message.messageId)) continue;
      if (this.store.inboundMessages.hasDurableWork(message.messageId)) {
        this.store.inboundMessages.finish(message.messageId);
        continue;
      }
      const superseded = this.inboundSuperseded(pending);
      const messageAt = Math.min(Date.parse(pending.createdAt), message.createdAt ?? Infinity);
      const recent = messageAt >= Date.now() - RECOVERY_ACTIVITY_WINDOW_MS;
      const allowed = message.contextKey.startsWith("console:") || allowsFeishuUser(this.config, message.userId);
      const muted = message.chatType === "group" && this.store.chatRequiresMention(baseChatContextKey(message.contextKey))
        && message.mentionedBot !== true;
      if (!allowed || muted) {
        this.store.inboundMessages.finish(message.messageId);
        continue;
      }
      if (pending.source) this.relatedReactionMessageIds.set(message.messageId, [pending.source.messageId]);
      const isStop = /^\/stop\s*$/iu.test(message.text.trim());
      if (pending.status === "received" && recent && !superseded && (!isCommandMessage(message) || isStop)) {
        this.logger.warn({ messageId: message.messageId, contextKey: message.contextKey }, "Recovering a received but unprocessed message.");
        resumed.add(message.messageId);
        await this.processAcceptedMessage(message, pending).catch((error: unknown) => {
          this.logger.warn({ error, messageId: message.messageId }, "Failed to recover an unprocessed message.");
        });
        continue;
      }
      if (isStop && pending.localSessionId && recent && !superseded) this.recoverySupersededSessions.add(pending.localSessionId);
      const reason = superseded ? "已有后续指令或任务绑定发生变化" : !recent ? "已超过 20 分钟" : "处理结果无法确认";
      await this.reportUnprocessedMessage(message, reason).then(() => {
        this.store.inboundMessages.finish(message.messageId);
      }).catch((error: unknown) => {
        this.logger.warn({ error, messageId: message.messageId }, "Failed to notify about an interrupted inbound message.");
      });
    }
    return resumed;
  }

  private async reportUnprocessedMessage(message: IncomingMessage, reason: string): Promise<void> {
    const replyTarget = message.replyInThread ? { messageId: message.messageId, replyInThread: true as const } : undefined;
    await this.finalizeStandaloneMessageReaction(message.messageId, "failed");
    await this.outbound.withReplyTarget(message.contextKey, replyTarget, () => this.outbound.sendText(
      message.contextKey, `重启前有一条消息未确认提交（${reason}），未自动重发。需要继续时请重新发送该消息。`,
    ));
  }

  private async finishPersistedCancellationRequests(): Promise<void> {
    for (const attempt of this.store.listCancellationRequestedTurnAttempts()) {
      if (attempt.executionGeneration === this.store.executionGeneration(attempt.localSessionId)) {
        this.store.requestSessionExecutionStop(attempt.localSessionId);
      }
      const session = this.store.getSession(attempt.localSessionId);
      if (!attempt.turnId) {
        if (attempt.submissionState !== "not_submitted") {
          await this.markAttemptUnknown(attempt, "停止意图已保存，但提交结果未知；未自动重发。请核实远端执行状态。");
          continue;
        }
        this.store.updateTurnAttempt(attempt.attemptId, { status: "cancelled" });
        if (session?.status === "starting" || session?.status === "running") {
          this.store.updateSession(session.localSessionId, { status: "ready" });
        }
        continue;
      }
      if (session) {
        this.outbound.registerSession(
          session.localSessionId,
          attempt.contextKey,
          session.title,
          session.cwd,
          this.agentLabel(session.agentName),
          session.model,
          session.modelProvider,
          session.reasoningEffort,
        );
      }
      try {
        if (!session?.remoteSessionId) throw new Error("Missing remote session for cancellation verification.");
        const runtime = this.runtimes.forAgent(session.agentName);
        const remote = await runtime.readRemoteSession?.(session.remoteSessionId);
        if (!remote || remote.lastTurnId !== attempt.turnId) throw new Error("Original turn status is unverified.");
        if (isRemoteSessionActive(remote)) {
          if (!runtime.interruptRemoteTurn) throw new Error("Remote interruption is unavailable.");
          await runtime.interruptRemoteTurn(session.remoteSessionId, attempt.turnId);
          await this.loadSession(session);
        } else if (["completed", "failed", "interrupted"].includes(remote.lastTurnStatus ?? "")) {
          await this.loadSession(session);
          await runtime.synchronizeSession(session.localSessionId);
        } else throw new Error("Original turn termination is unverified.");
      } catch (error) {
        await this.markAttemptUnknown(attempt, "停止意图已保存，但尚不能确认原轮次已结束。未自动续跑，请核实执行记录。");
        this.logger.warn(
          { error, attemptId: attempt.attemptId, turnId: attempt.turnId },
          "Failed to finish a persisted user-requested turn cancellation.",
        );
      }
    }
  }

  private backfillTurnAttemptsForUpgrade(): void {
    for (const session of this.store.listAllSessions()) {
      if (session.status !== "starting" && session.status !== "running" && session.status !== "ready") continue;
      if (this.store.findIncompleteTurnAttemptForSession(session.localSessionId)) continue;
      if (this.store.hasUnknownTurnAttemptForSession(session.localSessionId)) continue;
      if (this.store.hasCancellationRequestedForSession(session.localSessionId)) continue;
      const lastTurn = session.lastTurnId
        ? {
            turnId: session.lastTurnId,
            localSessionId: session.localSessionId,
            contextKey: this.store.getTurnContextKey(session.lastTurnId),
            snapshot: this.store.getTurnSnapshot(session.lastTurnId),
            updatedAt: session.updatedAt,
          }
        : undefined;
      const lastTurnSnapshot = turnViewSnapshot(lastTurn?.snapshot);
      const latestPersisted = this.store.findLatestTurnSnapshotForSession(session.localSessionId);
      const latestPersistedSnapshot = turnViewSnapshot(latestPersisted?.snapshot);
      const latest = lastTurnSnapshot && !isTerminalTurnViewStatus(lastTurnSnapshot.status)
        ? lastTurn
        : latestPersistedSnapshot && !isTerminalTurnViewStatus(latestPersistedSnapshot.status)
          ? latestPersisted
          : session.status === "ready"
            ? undefined
            : lastTurn;
      if (!latest && session.status === "ready") continue;
      const snapshot = turnViewSnapshot(latest?.snapshot);
      if (snapshot?.status === "unknown") continue;
      if (snapshot && isTerminalTurnViewStatus(snapshot.status)) {
        this.store.updateSession(session.localSessionId, {
          status: snapshot.status === "failed" ? "failed" : "ready",
        });
        continue;
      }
      const persistedTurnId = latest?.turnId;
      const pendingTurnId = persistedTurnId?.startsWith("pending_") ? persistedTurnId : undefined;
      const turnId = pendingTurnId ? undefined : persistedTurnId ?? session.lastTurnId;
      if (turnId && this.store.hasStoppedTurnAttemptForTurn(turnId)) {
        this.store.updateSession(session.localSessionId, { status: "ready" });
        continue;
      }
      const previousAttempt = turnId ? this.store.findLatestTurnAttemptByTurnId(turnId) : undefined;
      if (previousAttempt && !this.store.isLatestTurnAttempt(previousAttempt.attemptId)) continue;
      if (persistedTurnId && this.store.schedules.ownsTurn(persistedTurnId)) continue;
      if (turnId && this.store.schedules.ownsTurn(turnId)) continue;
      const replyTarget = snapshot?.replyTarget?.replyInThread ? snapshot.replyTarget : undefined;
      this.store.createTurnAttempt({
        attemptId: createId("attempt"),
        localSessionId: session.localSessionId,
        contextKey: latest?.contextKey ?? session.contextKey,
        promptText: snapshot?.prompt?.trim() || "继续完成重启前尚未完成的任务。",
        messageId: turnId ? this.store.findMessageIdForTurn(turnId) : undefined,
        replyMessageId: replyTarget?.messageId,
        pendingTurnId,
        turnId,
        status: turnId ? "running" : "accepted",
        submissionState: turnId ? "submitted" : "submission_unknown",
        createdAt: previousAttempt?.createdAt ?? latest?.updatedAt ?? session.updatedAt,
        updatedAt: previousAttempt?.updatedAt ?? latest?.updatedAt ?? session.updatedAt,
        executionGeneration: previousAttempt?.executionGeneration,
      });
    }
  }

  private async expireStaleTurnAttempt(
    attempt: TurnAttemptRecord,
    message = "执行中断已超过 20 分钟，未自动恢复。",
  ): Promise<void> {
    if (attempt.submissionState !== "not_submitted") {
      await this.markAttemptUnknown(attempt, `${message} 原执行结果待核实，未自动重发。`);
      return;
    }
    clearTimeout(this.recoveryRetryTimers.get(attempt.attemptId));
    this.recoveryRetryTimers.delete(attempt.attemptId);
    this.recoveryRetryStartedAt.delete(attempt.attemptId);
    this.recoveredLiveAttempts.delete(attempt.attemptId);
    let session = this.store.getSession(attempt.localSessionId);
    this.store.updateTurnAttempt(attempt.attemptId, { status: "interrupted" });
    const oldCardTurnId = attempt.pendingTurnId ?? attempt.turnId;
    if (session && oldCardTurnId && this.outbound.canRoute(attempt.contextKey)) {
      await this.outbound.interruptTurnForRecovery(
        session.localSessionId,
        attempt.contextKey,
        oldCardTurnId,
        message,
      ).catch((error: unknown) => {
        this.logger.warn(
          { error, attemptId: attempt.attemptId, turnId: oldCardTurnId },
          "Failed to close an expired interrupted thinking card.",
        );
      });
    }
    session = this.store.getSession(attempt.localSessionId);
    if (!session || session.status === "closed") return;
    const runtime = this.runtimes.forAgent(session.agentName);
    const activeTurnId = runtime.getSession(session.localSessionId)?.activeTurnId;
    const sameTurn = session.lastTurnId === attempt.turnId
      || session.lastTurnId === attempt.recoveredFromTurnId
      || !session.lastTurnId;
    if (sameTurn && session.lastTurnStatus !== "completed" && session.lastTurnStatus !== "failed"
      && (!activeTurnId || activeTurnId === attempt.turnId)) {
      // Forget monitoring, not the remote task. Never cancel an unknown writer.
      if (activeTurnId) runtime.forgetSession?.(session.localSessionId);
      this.store.updateRuntimeSession(session.localSessionId, { lastTurnStatus: "cancelled" });
      if (session.status === "starting" || session.status === "running") {
        this.store.updateSession(session.localSessionId, { status: "ready" });
      }
    }
    if (attempt.turnId && this.outbound.canRoute(attempt.contextKey)) {
      await this.finalizeTurnMessageReactions(attempt.turnId, "cancelled").catch((error: unknown) => {
        this.logger.warn(
          { error, attemptId: attempt.attemptId, turnId: attempt.turnId },
          "Failed to finalize the message reaction for an expired interrupted turn.",
        );
      });
    }
  }

  private async handleRecoveryError(attemptId: string, error: unknown, activeTurnId?: string): Promise<void> {
    if (this.recoveryClosed) return;
    const attempt = this.store.getTurnAttempt(attemptId);
    if (!attempt || !isIncompleteTurnAttemptStatus(attempt.status)) return;
    this.logger.warn({ error, attemptId, sessionId: attempt.localSessionId }, "Task recovery failed.");
    const session = this.store.getSession(attempt.localSessionId);
    const writerConflict = session?.remoteSessionId === activeWriterThreadId(error) && Boolean(session?.remoteSessionId);
    const startedAt = this.recoveryRetryStartedAt.get(attemptId) ?? Date.now();
    this.recoveryRetryStartedAt.set(attemptId, startedAt);
    const localActiveTurnId = session ? this.runtimes.forAgent(session.agentName).getSession(session.localSessionId)?.activeTurnId : undefined;
    const monitoredTurnId = activeTurnId ?? (localActiveTurnId === attempt.turnId ? localActiveTurnId : undefined);
    // Once a live turn was confirmed, a monitoring outage must not make safe restart
    // consider it idle. Keep reconciling without cancelling or replaying the prompt.
    if (monitoredTurnId && this.recoveredLiveAttempts.has(attemptId) && !writerConflict) {
      this.scheduleRecoveryRetry(attemptId, monitoredTurnId);
      return;
    }
    if (writerConflict || error instanceof CodexVersionError || Date.now() - startedAt >= RECOVERY_RETRY_WINDOW_MS) {
      const message = writerConflict
        ? "自动恢复未完成：任务仍被另一个 App Server 占用。已停止自动重试，请确认占用进程后释放任务再继续。"
        : `自动恢复未完成，已停止自动重试。请检查 Agent 状态后重新发送消息。\n${error instanceof Error ? error.message : String(error)}`;
      await this.expireStaleTurnAttempt(attempt, message);
      try {
        const replyTarget = attempt.replyMessageId
          ? { messageId: attempt.replyMessageId, replyInThread: true as const } : undefined;
        await this.outbound.withReplyTarget(attempt.contextKey, replyTarget, async () => {
          await this.notifyRecoveryResult(attempt, "unknown", message);
          if (writerConflict && session) await this.presentThreadWriterConflict(session, attempt.contextKey, error, false);
        });
      } catch (notificationError) {
        this.logger.warn({ error: notificationError, attemptId }, "Failed to notify about stopped task recovery.");
      }
      return;
    }
    this.store.markTurnAttemptRecovering(attemptId);
    this.scheduleRecoveryRetry(attemptId, monitoredTurnId);
  }

  private persistActiveTurnHeartbeats(): void {
    for (const attempt of this.store.listIncompleteTurnAttempts()) {
      if (!attempt.turnId) continue;
      const session = this.store.getSession(attempt.localSessionId);
      if (!session) continue;
      const activeTurnId = this.runtimes.forAgent(session.agentName).getSession(session.localSessionId)?.activeTurnId;
      if (activeTurnId === attempt.turnId) this.store.touchTurnAttempt(attempt.turnId);
    }
  }

  private async recoverTurnAttempt(attempt: TurnAttemptRecord, announce = true): Promise<void> {
    if (this.recoveryClosed || this.store.isPausedForRestart(attempt.localSessionId)) return;
    if (attempt.executionGeneration !== this.store.executionGeneration(attempt.localSessionId)) {
      if (attempt.submissionState === "not_submitted") this.store.updateTurnAttempt(attempt.attemptId, { status: "cancelled" });
      else await this.markAttemptUnknown(attempt, "停止意图已保存，原执行结果待核实，未自动续跑。");
      return;
    }
    const session = this.store.getSession(attempt.localSessionId);
    if (!session || session.status === "closed") {
      this.store.updateTurnAttempt(attempt.attemptId, { status: "interrupted" });
      return;
    }
    const scheduledRun = this.store.schedules.getRun(attempt.attemptId);
    if (scheduledRun?.status === "unknown"
      || (scheduledRun && !attempt.turnId && ["cancelled", "expired", "failed", "skipped", "completed"].includes(scheduledRun.status))) {
      this.store.updateTurnAttempt(attempt.attemptId, { status: scheduledRun.status === "cancelled" ? "cancelled" : "interrupted" });
      return;
    }
    const contextKey = attempt.contextKey || session.contextKey;
    const replyTarget = attempt.replyMessageId
      ? { messageId: attempt.replyMessageId, replyInThread: true as const }
      : undefined;
    this.outbound.registerSession(
      session.localSessionId,
      contextKey,
      session.title,
      session.cwd,
      this.agentLabel(session.agentName),
      session.model,
      session.modelProvider,
      session.reasoningEffort,
    );
    if (announce) {
      await this.outbound.withReplyTarget(contextKey, replyTarget, () =>
        this.outbound.sendText(contextKey, "检测到重启前存在未完成任务，正在核对远端执行状态并尝试恢复。"),
      ).catch((error: unknown) => {
        this.logger.warn(
          { error, attemptId: attempt.attemptId, contextKey },
          "Failed to send the task recovery notification.",
        );
        return undefined;
      });
    }

    const runtime = this.runtimes.forAgent(session.agentName);
    const sourceTurnId = attempt.turnId;
    if (this.store.schedules.getRun(attempt.attemptId) && (!sourceTurnId || runtime.kind === "acp")) {
      await this.markScheduledAttemptUnknown(attempt, "重启后无法确认本次运行状态，未自动重发。请核实执行记录。");
      return;
    }
    if (runtime.kind === "acp") {
      await this.continueInterruptedAttempt(attempt, session, sourceTurnId, replyTarget);
      return;
    }

    let remote: RemoteSessionSummary | undefined;
    if (session.remoteSessionId && runtime.readRemoteSession) {
      try {
        remote = await runtime.readRemoteSession(session.remoteSessionId);
      } catch (error) {
        // A failed activity check is not proof of interruption. Do not replay a prompt blindly.
        if (sourceTurnId || !isUnmaterializedCodexThreadError(error)) throw error;
      }
    }
    const remoteTurnBelongsToAttempt = remoteTurnMatchesAttempt(remote, attempt);
    if (isPendingRecoveryContinuation(attempt)) {
      await this.submitRecoveryContinuation(attempt, session);
      return;
    }
    if (remote && remoteTurnBelongsToAttempt && remote.lastTurnStatus === "completed") {
      await this.reconcileRecoveredRemoteTurn(attempt, session, remote.lastTurnId);
      return;
    }
    if (remote && remoteTurnBelongsToAttempt && (remote.lastTurnStatus === "failed" || remote.lastTurnStatus === "interrupted")) {
      if (remote.lastTurnStatus === "interrupted" && sourceTurnId && this.restartResumeTurns.has(sourceTurnId)
        && !isRemoteSessionActive(remote) && this.canContinueAfterRestart(attempt, session)) {
        const continuation = this.store.claimRecoveryContinuation(attempt.attemptId, RECOVERY_CONTINUATION_PROMPT, true);
        if (continuation) {
          await this.submitRecoveryContinuation(continuation, session);
          return;
        }
      }
      await this.reconcileRecoveredRemoteTurn(attempt, session, remote.lastTurnId);
      return;
    }
    if (remote && remoteTurnBelongsToAttempt && isRemoteSessionActive(remote) && remote.lastTurnId) {
      await this.reattachActiveRecoveredTurn(attempt, session, remote.lastTurnId, replyTarget);
      return;
    }
    if (remote && isRemoteSessionActive(remote) && !remoteTurnBelongsToAttempt) {
      this.store.markTurnAttemptRecovering(attempt.attemptId);
      if (announce) {
        await this.outbound.withReplyTarget(contextKey, replyTarget, () =>
          this.outbound.sendText(contextKey, "任务中检测到另一轮仍在执行；本次恢复将在它结束后重试。"),
        );
      }
      this.scheduleRecoveryRetry(attempt.attemptId);
      return;
    }
    if (this.store.schedules.getRun(attempt.attemptId)) {
      await this.markScheduledAttemptUnknown(attempt, "原轮次状态待核实，未自动重发。请核实执行记录。");
      return;
    }
    await this.continueInterruptedAttempt(attempt, session, sourceTurnId, replyTarget);
  }

  private async markScheduledAttemptUnknown(attempt: TurnAttemptRecord, detail: string): Promise<void> {
    await this.markAttemptUnknown(attempt, detail);
    this.store.schedules.finish(attempt.attemptId, "unknown", detail);
    const run = this.store.schedules.getRun(attempt.attemptId)!;
    const job = this.store.schedules.get(run.jobId);
    if (job) await this.notifySchedule(job, `定时任务「${job.spec.name}」：${detail}`);
  }

  private canContinueAfterRestart(attempt: TurnAttemptRecord, source: SessionRecord): boolean {
    const current = this.store.getSession(source.localSessionId);
    if (!current) return false;
    const sourceTurnId = isPendingRecoveryContinuation(attempt) ? attempt.recoveredFromTurnId : attempt.turnId;
    const priorSettings = sourceTurnId ? this.store.provenance.forTurn(sourceTurnId, source.localSessionId)?.settings : undefined;
    return !this.recoveryClosed && Boolean(current.remoteSessionId) && current.status !== "closed"
      && current.remoteSessionId === source.remoteSessionId && current.lastTurnId === sourceTurnId
      && current.agentName === source.agentName && this.runtimes.forAgent(current.agentName).kind === "codex"
      && attempt.executionGeneration === this.store.executionGeneration(source.localSessionId)
      && !this.sessionResets.has(source.localSessionId) && !this.recoverySupersededSessions.has(source.localSessionId)
      && !this.store.getPendingProviderSettings(source.localSessionId)
      && !this.store.schedules.getRun(attempt.attemptId) && this.store.isLatestTurnAttempt(attempt.attemptId)
      && !this.store.hasUnknownTurnAttemptForSession(source.localSessionId)
      && !this.store.hasCancellationRequestedForSession(source.localSessionId)
      && !this.store.isPausedForRestart(source.localSessionId)
      && ((sourceTurnId && this.restartResumeTurns.has(sourceTurnId)) || this.store.countQueuedPrompts(source.localSessionId) === 0)
      && [source, ...(priorSettings ? [priorSettings] : [])].every((settings) =>
        (["cwd", "agentName", "modelProvider", "model", "reasoningEffort", "permissionMode"] as const)
          .every((key) => settings[key] === undefined || settings[key] === current[key]));
  }

  private async assertRecoveryContinuation(loaded: LoadedSession, attemptId: string): Promise<void> {
    const attempt = this.store.getTurnAttempt(attemptId);
    if (!attempt || !isPendingRecoveryContinuation(attempt) || !this.canContinueAfterRestart(attempt, loaded.record)) {
      throw new TurnStoppedBeforeSubmissionError();
    }
    const remote = await loaded.runtime.readRemoteSession?.(loaded.record.remoteSessionId!);
    if (!remote || remote.lastTurnId !== attempt.recoveredFromTurnId || remote.lastTurnStatus !== "interrupted"
      || isRemoteSessionActive(remote) || !this.canContinueAfterRestart(attempt, loaded.record)) {
      throw new TurnStoppedBeforeSubmissionError();
    }
  }

  private async submitRecoveryContinuation(attempt: TurnAttemptRecord, source: SessionRecord): Promise<void> {
    try {
      await this.settingsOperations.run(source.localSessionId, async () => {
        if (!this.canContinueAfterRestart(attempt, source)) throw new TurnStoppedBeforeSubmissionError();
        const current = this.store.getSession(source.localSessionId)!;
        const loaded = await this.loadSession({ ...current, contextKey: attempt.contextKey });
        await this.assertRecoveryContinuation(loaded, attempt.attemptId);
        await this.notifyRecoveryResult(attempt, "continuing");
        const turnId = await this.startTurnNow(loaded, attempt.promptText,
          attempt.replyMessageId ? { messageId: attempt.replyMessageId, replyInThread: true } : undefined,
          undefined, {
            attemptId: attempt.attemptId, executionGeneration: attempt.executionGeneration,
            trigger: "recovery_continuation", parentSourceTurnId: attempt.recoveredFromTurnId,
            recoveryContinuationTurnId: attempt.recoveredFromTurnId,
            messageId: attempt.messageId, displayPrompt: "重启后自动继续未完成的任务",
          });
        this.store.rebindPendingTurnMessages(source.localSessionId, attempt.recoveredFromTurnId!, turnId);
      });
    } catch (error) {
      const current = this.store.getTurnAttempt(attempt.attemptId);
      if (current?.submissionState === "not_submitted") {
        this.store.updateTurnAttempt(attempt.attemptId, { status: error instanceof TurnStoppedBeforeSubmissionError ? "cancelled" : "failed" });
        await this.notifyRecoveryResult(attempt, "cancelled", error instanceof TurnStoppedBeforeSubmissionError
          ? "任务、指令或运行设置已变化，已取消本次自动续跑。"
          : "重启后的自动续跑未能启动，请检查 Agent 状态后发送消息继续。");
      }
      if (!(error instanceof TurnStoppedBeforeSubmissionError)) {
        this.logger.warn({ error, attemptId: attempt.attemptId }, "Failed to continue an interrupted task after restart.");
      }
    } finally {
      const latest = this.store.getSession(source.localSessionId);
      const active = this.runtimes.forAgent(source.agentName).getSession(source.localSessionId)?.activeTurnId;
      if (latest && latest.lastTurnId === attempt.recoveredFromTurnId && latest.status !== "closed" && !active) {
        this.store.updateSession(source.localSessionId, { status: "ready" });
      }
      if (!this.recoveryClosed) await this.scheduleNextQueuedPrompt(source.localSessionId);
    }
  }

  private async notifyRecoveryResult(
    attempt: TurnAttemptRecord,
    result: keyof typeof RECOVERY_RESULTS,
    message: string = RECOVERY_RESULTS[result],
  ): Promise<void> {
    if (this.recoveryClosed || attempt.executionGeneration !== this.store.executionGeneration(attempt.localSessionId)) return;
    const key = `${attempt.attemptId}:${result}`;
    if (this.recoveryResultNotices.has(key)) return;
    this.recoveryResultNotices.add(key);
    const replyTarget = attempt.replyMessageId
      ? { messageId: attempt.replyMessageId, replyInThread: true as const } : undefined;
    try {
      await this.outbound.withReplyTarget(attempt.contextKey, replyTarget, () =>
        this.outbound.sendText(attempt.contextKey, message),
      );
    } catch (error) {
      this.logger.warn({ error, attemptId: attempt.attemptId, result }, "Failed to send the task recovery result.");
    }
  }

  private async markAttemptUnknown(attempt: TurnAttemptRecord, message: string): Promise<void> {
    const recovering = this.recoveryRetryStartedAt.has(attempt.attemptId);
    clearTimeout(this.recoveryRetryTimers.get(attempt.attemptId));
    this.recoveryRetryTimers.delete(attempt.attemptId);
    this.recoveryRetryStartedAt.delete(attempt.attemptId);
    this.recoveredLiveAttempts.delete(attempt.attemptId);
    const session = this.store.getSession(attempt.localSessionId);
    const turnId = attempt.turnId ?? attempt.pendingTurnId;
    this.store.updateTurnAttempt(attempt.attemptId, { status: "unknown" });
    if (this.store.schedules.getRun(attempt.attemptId)) this.store.schedules.finish(attempt.attemptId, "unknown", message);
    if (!session || session.status === "closed") return;
    this.outbound.registerSession(session.localSessionId, attempt.contextKey, session.title, session.cwd,
      this.agentLabel(session.agentName), session.model, session.modelProvider, session.reasoningEffort);
    const active = this.runtimes.forAgent(session.agentName).getSession(session.localSessionId)?.activeTurnId;
    if (!session.lastTurnId || session.lastTurnId === turnId || session.lastTurnId === attempt.recoveredFromTurnId
      || (!attempt.turnId && !active)) {
      this.store.updateRuntimeSession(session.localSessionId, { lastTurnId: turnId, lastTurnStatus: "unknown" });
      if (!active) this.store.updateSession(session.localSessionId, { status: "ready" });
    }
    if (turnId) await this.outbound.onEvent({ type: "turn_status_unknown", sessionId: session.localSessionId, turnId, message });
    else if (!recovering || this.store.schedules.getRun(attempt.attemptId)) await this.outbound.sendText(attempt.contextKey, message);
    if (recovering && !this.store.schedules.getRun(attempt.attemptId)) {
      await this.notifyRecoveryResult(attempt, "unknown", message);
    }
  }

  private async reconcileRecoveredRemoteTurn(
    attempt: TurnAttemptRecord,
    session: SessionRecord,
    remoteTurnId: string | undefined,
  ): Promise<void> {
    if (remoteTurnId && !attempt.turnId) {
      this.store.updateTurnAttempt(attempt.attemptId, { turnId: remoteTurnId, status: "running" });
      this.store.updateRuntimeSession(session.localSessionId, {
        lastTurnId: remoteTurnId,
        lastTurnStatus: "running",
      });
    }
    const current = this.store.getSession(session.localSessionId) ?? session;
    const loaded = await this.loadSession({
      ...current,
      contextKey: attempt.contextKey,
      status: "running",
      lastTurnStatus: "running",
    });
    const synchronized = await loaded.runtime.synchronizeSession(session.localSessionId);
    if (synchronized.activeTurnId) this.scheduleRecoveryRetry(attempt.attemptId, synchronized.activeTurnId);
  }

  private scheduleRecoveryRetry(attemptId: string, activeTurnId?: string): void {
    if (this.recoveryClosed || this.recoveryRetryTimers.has(attemptId)) return;
    if (!this.recoveryRetryStartedAt.has(attemptId)) this.recoveryRetryStartedAt.set(attemptId, Date.now());
    const timer = setTimeout(() => {
      this.recoveryRetryTimers.delete(attemptId);
      const attempt = this.store.getTurnAttempt(attemptId);
      if (!attempt || !isIncompleteTurnAttemptStatus(attempt.status)) {
        this.recoveryRetryStartedAt.delete(attemptId);
        this.recoveredLiveAttempts.delete(attemptId);
        return;
      }
      const retry = async (): Promise<void> => {
        if (!activeTurnId && Date.now() - this.recoveryRetryStartedAt.get(attemptId)! >= RECOVERY_RETRY_WINDOW_MS) {
          throw new Error("等待恢复超过 1 分钟，尚未确认执行已恢复。");
        }
        let recoveryAttempt = attempt;
        if (activeTurnId) {
          const session = this.store.getSession(attempt.localSessionId);
          if (session) {
            const runtime = this.runtimes.forAgent(session.agentName);
            const synchronized = await runtime.synchronizeSession(session.localSessionId);
            if (synchronized.activeTurnId === activeTurnId) {
              this.recoveredLiveAttempts.add(attemptId);
              this.recoveryRetryStartedAt.delete(attemptId);
              this.scheduleRecoveryRetry(attemptId, activeTurnId);
              return;
            }
            const current = this.store.getTurnAttempt(attemptId);
            if (!current || !isIncompleteTurnAttemptStatus(current.status)) return;
            recoveryAttempt = current;
          }
        }
        await this.recoverTurnAttempt(recoveryAttempt, false);
        if (!this.recoveryRetryTimers.has(attemptId)) this.recoveryRetryStartedAt.delete(attemptId);
      };
      void retry().catch((error: unknown) => {
        return this.handleRecoveryError(attemptId, error, activeTurnId);
      }).catch((error: unknown) => {
        this.logger.error({ error, attemptId }, "Failed to finalize task recovery.");
      });
    }, 5_000);
    timer.unref?.();
    this.recoveryRetryTimers.set(attemptId, timer);
  }

  private async reattachActiveRecoveredTurn(
    attempt: TurnAttemptRecord,
    session: SessionRecord,
    turnId: string,
    replyTarget?: MessageReplyTarget,
  ): Promise<void> {
    // Confirm resume before replacing the old card or announcing a running turn.
    const current = this.store.getSession(session.localSessionId) ?? session;
    const loaded = await this.loadSession({
      ...current, contextKey: attempt.contextKey, status: "running", lastTurnId: turnId, lastTurnStatus: "running",
    });
    const pendingAttempt = this.store.getTurnAttempt(attempt.attemptId);
    if (!pendingAttempt || !isIncompleteTurnAttemptStatus(pendingAttempt.status)) return;
    const continued = turnViewSnapshot(this.store.getTurnSnapshot(turnId));
    if (continued?.continuedFromTurnId && this.store.getTurnDelivery(turnId)?.progressMessageId) {
      this.store.updateTurnAttempt(attempt.attemptId, { pendingTurnId: null, turnId, status: "running" });
      await this.outbound.onEvent({ type: "turn_started", sessionId: session.localSessionId,
        turnId, startedAt: continued.startedAt });
      const synchronized = await loaded.runtime.synchronizeSession(session.localSessionId);
      this.recoveryRetryStartedAt.delete(attempt.attemptId);
      if (synchronized.activeTurnId === turnId) {
        this.recoveredLiveAttempts.add(attempt.attemptId);
        await this.notifyRecoveryResult(attempt, "reattached");
      }
      return;
    }
    const oldCardTurnId = attempt.pendingTurnId ?? attempt.turnId;
    if (oldCardTurnId) {
      await this.outbound.interruptTurnForRecovery(
        session.localSessionId,
        attempt.contextKey,
        oldCardTurnId,
        "Agent Bot 已重启，执行仍在继续；进度已转移到新的思考卡片。",
      );
    }
    const pendingTurnId = await this.outbound.startPendingTurn(
      session.localSessionId,
      attempt.contextKey,
      session.title,
      replyTarget,
      recoveryCardPrompt(attempt.promptText),
    );
    this.store.updateTurnAttempt(attempt.attemptId, {
      pendingTurnId: pendingTurnId ?? null,
      turnId,
      status: "running",
    });
    await this.outbound.onEvent({
      type: "turn_started",
      sessionId: session.localSessionId,
      turnId,
      startedAt: Date.now(),
    });
    this.store.updateTurnAttempt(attempt.attemptId, { pendingTurnId: null });
    const synchronized = await loaded.runtime.synchronizeSession(session.localSessionId);
    this.recoveryRetryStartedAt.delete(attempt.attemptId);
    if (synchronized.activeTurnId) {
      this.recoveredLiveAttempts.add(attempt.attemptId);
      this.scheduleRecoveryRetry(attempt.attemptId, synchronized.activeTurnId);
      if (synchronized.activeTurnId === turnId) await this.notifyRecoveryResult(attempt, "reattached");
    }
  }

  private async continueInterruptedAttempt(
    attempt: TurnAttemptRecord,
    session: SessionRecord,
    sourceTurnId: string | undefined,
    replyTarget?: MessageReplyTarget,
  ): Promise<void> {
    if (attempt.submissionState !== "not_submitted" || sourceTurnId) {
      await this.markAttemptUnknown(attempt, "原执行结果待核实，未自动重发。请检查执行记录后发送消息继续。");
      return;
    }
    const oldCardTurnId = attempt.pendingTurnId ?? sourceTurnId;
    if (oldCardTurnId) {
      await this.outbound.interruptTurnForRecovery(
        session.localSessionId,
        attempt.contextKey,
        oldCardTurnId,
        "Agent Bot 重启中断了这次执行，正在新的思考卡片中继续。",
      ).catch((error: unknown) => {
        this.logger.warn(
          { error, attemptId: attempt.attemptId, turnId: oldCardTurnId },
          "Failed to close the interrupted thinking card before recovery.",
        );
      });
    }
    if (!this.store.prepareTurnAttemptRecovery(attempt.attemptId, oldCardTurnId)) return;
    this.store.updateSession(session.localSessionId, { status: "ready" });
    if (sourceTurnId) {
      this.store.updateRuntimeSession(session.localSessionId, {
        lastTurnId: sourceTurnId,
        lastTurnStatus: "cancelled",
      });
    }
    const current = this.store.getSession(session.localSessionId) ?? session;
    const loaded = await this.loadSession({ ...current, contextKey: attempt.contextKey },
      Boolean(this.store.getPendingProviderSettings(current.localSessionId)));
    const recoveryText = attempt.promptText;
    const turnId = await this.startTurn(
      loaded,
      recoveryText,
      replyTarget,
      attempt.localImagePaths,
      {
        attemptId: attempt.attemptId,
        executionGeneration: attempt.executionGeneration,
        trigger: "recovery",
        messageId: attempt.messageId,
        displayPrompt: recoveryCardPrompt(attempt.promptText),
        preserveAttemptOnFailure: true,
      },
    );
    if (attempt.messageId) await this.bindMessageReactionToTurn(attempt.messageId, session.localSessionId, turnId);
    await this.notifyRecoveryResult(attempt, "submitted");
  }

  private async restorePersistedMessageReactions(): Promise<void> {
    const pending = this.store.listPendingMessageReactions();
    const terminalTurns = new Map<string, "completed" | "failed" | "cancelled">();
    for (const reaction of pending) {
      if (!reaction.turnId || !reaction.localSessionId) continue;
      const continuation = this.store.findIncompleteTurnAttemptForSession(reaction.localSessionId);
      if (continuation && isPendingRecoveryContinuation(continuation) && continuation.recoveredFromTurnId === reaction.turnId) continue;
      const session = this.store.getSession(reaction.localSessionId);
      if (session?.lastTurnId !== reaction.turnId) continue;
      if (session.lastTurnStatus === "completed" || session.lastTurnStatus === "failed" || session.lastTurnStatus === "cancelled") {
        terminalTurns.set(reaction.turnId, session.lastTurnStatus);
      }
    }
    for (const [turnId, status] of terminalTurns) {
      await this.finalizeTurnMessageReactions(turnId, status);
    }
  }

  private async prompt(
    contextKey: string,
    text: string,
    messageId?: string,
    replyTarget?: MessageReplyTarget,
    localImagePaths?: string[],
    displayPrompt?: string,
  ): Promise<void> {
    if (!text.trim()) throw new Error("请输入要交给 Agent 的内容。");
    let record = this.currentSession(contextKey);
    if (!record) {
      const context = this.store.getOrCreateUserContext(contextKey, this.config.defaults.agent!);
      record = await this.createSession(
        contextKey,
        context.defaultAgent,
        this.inheritedNewTaskCwd(contextKey),
        false,
        { messageId },
        displayPrompt ?? text,
        replyTarget,
      );
    }
    if (this.recoveryClosed) return;
    this.assertInboundRecoveryCurrent(messageId);
    await this.promptSession(record, contextKey, text, messageId, replyTarget, localImagePaths, displayPrompt);
  }

  private async promptSession(
    record: SessionRecord,
    contextKey: string,
    text: string,
    messageId?: string,
    replyTarget?: MessageReplyTarget,
    localImagePaths?: string[],
    displayPrompt?: string,
    workspace?: Pick<WorkspacePromptSubmission, "requestId" | "expectedTurnId" | "onClaim" | "onSubmitting" | "queuedPrompt">,
  ): Promise<QueuedPromptRecord | void> {
    this.assertTaskAcceptsWork(record.localSessionId);
    this.recoverySupersededSessions.add(record.localSessionId);
    const executionGeneration = this.store.executionGeneration(record.localSessionId);
    const workspaceRequestId = workspace?.requestId;
    const skills = this.workspacePromptSkills(record.localSessionId, workspaceRequestId);
    const workspaceMessageId = workspaceRequestId ? `workspace:${workspaceRequestId}` : undefined;
    const startOptions = { messageId, displayPrompt, executionGeneration, workspaceRequestId,
      onWorkspaceClaim: workspace?.onClaim, onWorkspaceSubmitting: workspace?.onSubmitting };
    if (this.llmRetryingSessions.has(record.localSessionId) || this.planHandoffs.has(record.localSessionId)) {
      if (workspace?.queuedPrompt) throw new TurnNotSubmittedError("当前任务正在重试或切换，请稍后再发送。");
      const queued = this.persistQueuedPrompt(record.localSessionId, contextKey, text, {
        localImagePaths,
        messageId,
        replyTarget,
        displayPrompt,
        promptId: workspaceMessageId,
      });
      this.store.audit(contextKey, "queued_prompt_added_during_llm_retry", {
        promptId: queued.promptId,
        localSessionId: record.localSessionId,
      });
      await this.presentPromptQueueCard(record.localSessionId, contextKey);
      return queued;
    }
    const configuredRuntime = this.runtimes.forAgent(record.agentName);
    if (workspace && record.localSessionId.startsWith("app_") && (await this.controlWorkspaceChatAccess(record)).occupied) {
      throw new ThreadOccupiedError();
    }
    if (!configuredRuntime.getSession(record.localSessionId)) {
      this.outbound.registerSession(
        record.localSessionId,
        contextKey,
        record.title,
        record.cwd,
        this.agentLabel(record.agentName),
        record.model,
        record.modelProvider,
        record.reasoningEffort,
      );
      await this.outbound.startPendingTurn(
        record.localSessionId,
        contextKey,
        record.title,
        replyTarget,
        displayPrompt ?? text,
        localImagePaths,
        workspaceRequestId,
        Boolean(workspace),
      );
    }
    let loaded: LoadedSession;
    try {
      loaded = await this.loadSession(record, Boolean(this.store.getPendingProviderSettings(record.localSessionId)));
      if (this.recoveryClosed) return;
    } catch (error) {
      if (workspace && record.remoteSessionId && activeWriterThreadId(error) === record.remoteSessionId) {
        await this.outbound.failPendingTurn(record.localSessionId, "会话已在其他应用中打开。");
        throw new ThreadOccupiedError();
      }
      if (await this.presentThreadWriterConflict(record, contextKey, error, true)) {
        throw new PresentedRequestError(error);
      }
      await this.outbound.failPendingTurn(record.localSessionId, error instanceof Error ? error.message : String(error));
      throw error;
    }
    let remoteActivity: RemoteSessionActivity | undefined;
    try {
      remoteActivity = await this.assertSessionTurnOwnership(loaded.record, loaded.runtime);
    } catch (error) {
      await this.outbound.failPendingTurn(record.localSessionId, error instanceof Error ? error.message : String(error));
      throw error;
    }
    if (needsFullSessionSynchronization(loaded.record, loaded.session, remoteActivity)) {
      try {
        loaded.session = await loaded.runtime.synchronizeSession(record.localSessionId);
      } catch (error) {
        this.logger.warn({ error, sessionId: record.localSessionId }, "Failed to synchronize session before prompt.");
      }
    }
    if (this.recoveryClosed) return;
    this.assertInboundRecoveryCurrent(messageId);
    this.assertExecutionGeneration(record.localSessionId, executionGeneration);
    const activeTurnId = loaded.session.activeTurnId;
    assertWorkspaceSteerTurn(workspace?.expectedTurnId, activeTurnId);
    this.store.acknowledgeUnknownTurnAttempts(record.localSessionId);
    if (activeTurnId) {
      const activeContextKey = this.store.getTurnContextKey(activeTurnId);
      const notificationTurn = Boolean(turnViewSnapshot(this.store.getTurnSnapshot(activeTurnId))?.taskNotificationCard);
      if ((activeContextKey && activeContextKey !== contextKey) || notificationTurn
        || !agentCapabilities(loaded.runtime, record.localSessionId).steer) {
        if (workspace?.queuedPrompt) throw new TurnNotSubmittedError("当前轮次无法接收这条消息，可在会话空闲后再发送。");
        const queued = this.persistQueuedPrompt(record.localSessionId, contextKey, text, {
          localImagePaths,
          messageId,
          replyTarget,
          displayPrompt,
          promptId: workspaceMessageId,
        });
        if (notificationTurn) await this.presentPromptQueueCard(record.localSessionId, contextKey);
        return queued;
      }
      // Steers have no durable attempt. From here a crash can leave the remote result unknown.
      if (messageId) this.store.inboundMessages.beginDispatch(messageId);
      try {
        workspace?.onClaim?.();
        workspace?.onSubmitting();
        await loaded.runtime.steerTurn(record.localSessionId, activeTurnId, runtimePrompt(text, localImagePaths, skills));
        await this.presentSteerMessage(record.localSessionId, activeTurnId, displayPrompt ?? text, workspaceMessageId ?? messageId, localImagePaths);
        if (messageId) await this.bindMessageReactionToTurn(messageId, record.localSessionId, activeTurnId);
        return;
      } catch (error) {
        if (!(error instanceof TurnNotSubmittedError)) {
          throw new Error("追加消息的提交结果待核实，未自动重发或入队。请检查执行记录后继续。", { cause: error });
        }
        if (workspace?.expectedTurnId || workspace?.queuedPrompt) throw error;
        this.logger.debug({ error, sessionId: record.localSessionId, activeTurnId }, "Steering failed; reconciling the App Server thread.");
        let current = loaded.runtime.getSession(record.localSessionId);
        try {
          current = await loaded.runtime.synchronizeSession(record.localSessionId);
        } catch (syncError) {
          this.logger.warn({ error: syncError, sessionId: record.localSessionId }, "Failed to synchronize after steering failure.");
        }
        if (!current?.activeTurnId) {
          const turnId = await this.startTurn(loaded, text, replyTarget, localImagePaths, startOptions);
          if (messageId) await this.bindMessageReactionToTurn(messageId, record.localSessionId, turnId);
          return;
        }
        const notificationTurn = Boolean(turnViewSnapshot(this.store.getTurnSnapshot(current.activeTurnId))?.taskNotificationCard);
        if (current.activeTurnId !== activeTurnId && !notificationTurn) {
          try {
            this.assertExecutionGeneration(record.localSessionId, executionGeneration);
            workspace?.onSubmitting();
            await loaded.runtime.steerTurn(
              record.localSessionId,
              current.activeTurnId,
              runtimePrompt(text, localImagePaths, skills),
            );
            await this.presentSteerMessage(
              record.localSessionId,
              current.activeTurnId,
              displayPrompt ?? text,
              workspaceMessageId ?? messageId,
              localImagePaths,
            );
            if (messageId) await this.bindMessageReactionToTurn(messageId, record.localSessionId, current.activeTurnId);
            return;
          } catch (retryError) {
            if (!(retryError instanceof TurnNotSubmittedError)) {
              throw new Error("追加消息的提交结果待核实，未自动重发或入队。", { cause: retryError });
            }
            this.logger.warn(
              { error: retryError, sessionId: record.localSessionId, activeTurnId: current.activeTurnId },
              "Failed to steer the reconciled App Server turn; queueing prompt.",
            );
          }
        }
        const queued = this.persistQueuedPrompt(record.localSessionId, contextKey, text, {
          localImagePaths,
          messageId,
          replyTarget,
          displayPrompt,
          promptId: workspaceMessageId,
        });
        if (notificationTurn) await this.presentPromptQueueCard(record.localSessionId, contextKey);
        return queued;
      }
    }
    const turnId = await this.startTurn(loaded, text, replyTarget, localImagePaths, startOptions);
    if (messageId) await this.bindMessageReactionToTurn(messageId, record.localSessionId, turnId);
  }

  private async presentSteerMessage(
    localSessionId: string,
    turnId: string,
    text: string,
    messageId?: string,
    localImagePaths?: string[],
  ): Promise<void> {
    this.store.touchTurnAttempt(turnId);
    try {
      await this.outbound.appendSteerMessage(localSessionId, turnId, text, messageId, localImagePaths);
    } catch (error) {
      this.logger.warn(
        { error, sessionId: localSessionId, turnId, messageId },
        "Failed to insert a steer message into the thinking card.",
      );
    }
  }

  private async enqueueNoSteerPrompt(
    contextKey: string,
    text: string,
    messageId?: string,
    replyTarget?: MessageReplyTarget,
    localImagePaths?: string[],
  ): Promise<void> {
    const record = this.requireCurrentSession(contextKey);
    const queued = this.persistQueuedPrompt(record.localSessionId, contextKey, text, { messageId, replyTarget, localImagePaths });
    this.store.audit(contextKey, "queued_prompt_added", {
      promptId: queued.promptId,
      localSessionId: record.localSessionId,
    });
    await this.presentPromptQueueCard(record.localSessionId, contextKey);
    await this.scheduleNextQueuedPrompt(record.localSessionId);
  }

  private persistQueuedPrompt(
    localSessionId: string,
    contextKey: string,
    text: string,
    options: {
      localImagePaths?: string[];
      messageId?: string;
      replyTarget?: MessageReplyTarget;
      displayPrompt?: string;
      promptId?: string;
    } = {},
  ): QueuedPromptRecord {
    this.assertTaskAcceptsWork(localSessionId);
    const queued = this.store.enqueuePrompt({
      promptId: options.promptId ?? createId("prompt"),
      localSessionId,
      contextKey,
      text,
      localImagePaths: options.localImagePaths,
      messageId: options.messageId,
      replyMessageId: options.replyTarget?.messageId,
      displayPrompt: options.displayPrompt,
    });
    if (options.messageId) this.store.inboundMessages.beginDispatch(options.messageId);
    if (options.messageId) this.store.audit(contextKey, "inbound_prompt_queued", {
      localSessionId, promptId: queued.promptId, messageId: options.messageId, queuedAt: queued.createdAt,
    });
    return queued;
  }

  private async cancelQueuedPrompt(action: CardAction): Promise<void> {
    const promptId = String(action.value.promptId ?? "");
    const sessionId = String(action.value.sessionId ?? "");
    if (!promptId || !sessionId) throw new Error("无效的排队 Prompt 取消请求。");
    this.requireSession(action.contextKey, sessionId);
    if (action.messageId) this.rememberPromptQueueCard(sessionId, action.contextKey, action.messageId);
    const cancelled = this.store.cancelQueuedPrompt(promptId, sessionId);
    if (cancelled) await this.finishQueuedPromptCancellation(cancelled, action.contextKey);
    else await this.refreshPromptQueueCards(sessionId);
  }

  private async finishQueuedPromptCancellation(prompt: QueuedPromptRecord, contextKey: string, feishuOnly = false): Promise<void> {
    if (prompt.messageId) await this.finalizeStandaloneMessageReaction(prompt.messageId, "cancelled");
    this.store.audit(contextKey, "queued_prompt_cancelled", { promptId: prompt.promptId, localSessionId: prompt.localSessionId });
    await this.refreshPromptQueueCards(prompt.localSessionId, feishuOnly);
  }

  private async presentPromptQueueCard(localSessionId: string, contextKey: string): Promise<void> {
    if (isWorkspaceContextKey(contextKey)) return;
    await this.serializePromptQueueCardWrite(localSessionId, async () => {
      const cards = this.queuedPromptCards.get(localSessionId);
      const existing = cards?.get(contextKey);
      if (existing) {
        try {
          await this.outbound.updateInteractiveCard(
            contextKey,
            existing,
            this.renderPromptQueueCard(localSessionId, contextKey, "superseded"),
          );
        } catch (error) {
          this.logger.warn(
            { error, localSessionId, contextKey, messageId: existing },
            "Failed to stop the previous prompt queue card; sending a replacement.",
          );
        }
        cards?.delete(contextKey);
        if (cards?.size === 0) this.queuedPromptCards.delete(localSessionId);
      }
      const messageId = await this.outbound.sendInteractiveCard(
        contextKey,
        this.renderPromptQueueCard(localSessionId, contextKey),
      );
      if (messageId) this.rememberPromptQueueCard(localSessionId, contextKey, messageId);
    });
  }

  private async refreshPromptQueueCards(localSessionId: string, feishuOnly = false): Promise<void> {
    await this.serializePromptQueueCardWrite(localSessionId, async () => {
      const cards = this.queuedPromptCards.get(localSessionId);
      if (!cards) return;
      await Promise.all([...cards].map(async ([contextKey, messageId]) => {
        if (feishuOnly && !this.store.getChatContext(baseChatContextKey(contextKey))) return;
        try {
          await this.outbound.updateInteractiveCard(
            contextKey,
            messageId,
            this.renderPromptQueueCard(localSessionId, contextKey),
          );
        } catch (error) {
          this.logger.warn({ error, localSessionId, contextKey, messageId }, "Failed to refresh prompt queue card.");
        }
      }));
    });
  }

  private renderPromptQueueCard(
    localSessionId: string,
    contextKey: string,
    phase: "active" | "superseded" = "active",
  ): Record<string, unknown> {
    return this.cardRenderer.renderPromptQueue({
      sessionId: localSessionId,
      contextKey,
      phase,
      prompts: this.store.listQueuedPrompts(localSessionId)
        .filter((prompt) => !isWorkspaceContextKey(prompt.contextKey))
        .map((prompt) => ({
          id: prompt.promptId,
          text: prompt.displayPrompt ?? prompt.text,
          hasImages: Boolean(prompt.localImagePaths?.length),
        })),
    });
  }

  private rememberPromptQueueCard(localSessionId: string, contextKey: string, messageId: string): void {
    const cards = this.queuedPromptCards.get(localSessionId) ?? new Map<string, string>();
    cards.set(contextKey, messageId);
    this.queuedPromptCards.set(localSessionId, cards);
  }

  private serializePromptQueueCardWrite(localSessionId: string, write: () => Promise<void>): Promise<void> {
    const previous = this.queuedPromptCardWrites.get(localSessionId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(write);
    this.queuedPromptCardWrites.set(localSessionId, next);
    return next.finally(() => {
      if (this.queuedPromptCardWrites.get(localSessionId) === next) this.queuedPromptCardWrites.delete(localSessionId);
    });
  }

  private async ensureThreadFork(message: IncomingMessage): Promise<void> {
    if (!message.threadContext || !message.threadId || !message.chatId) return;
    const current = this.store.getUserContext(message.contextKey)?.currentSessionId;
    if (current && this.store.getSession(current)) return;
    const hasPersistedSourceTurn = threadForkAnchorMessageIds(message)
      .some((messageId) => this.store.findTurnAnchorByMessageId(messageId) !== undefined);
    if (!hasPersistedSourceTurn) return;

    const existing = this.threadInitializations.get(message.contextKey);
    if (existing) return existing;
    const initialization = this.forkThreadSession(message);
    this.threadInitializations.set(message.contextKey, initialization);
    try {
      await initialization;
    } finally {
      if (this.threadInitializations.get(message.contextKey) === initialization) {
        this.threadInitializations.delete(message.contextKey);
      }
    }
  }

  private async prepareMutedGroupContext(
    message: IncomingMessage,
    text: string,
    localImagePaths?: string[],
  ): Promise<{ text: string; localImagePaths?: string[]; messageIds: string[] }> {
    if (message.chatType !== "group" || !message.chatId || message.mentionedBot !== true
      || !this.store.chatRequiresMention(baseChatContextKey(message.contextKey))) {
      return { text, localImagePaths, messageIds: [] };
    }
    if (message.threadContext && !message.threadId) throw new Error("无法识别当前话题，已停止补充上下文以避免读取其他话题。");
    const current = this.currentSession(message.contextKey);
    const stopIds = current ? new Set([
      ...this.store.recentContextMessageIds(current.localSessionId, current.remoteSessionId ?? "", message.contextKey, false),
      ...this.store.recentSubmittedMessageIds(current.localSessionId, current.remoteSessionId ?? "", message.contextKey),
    ]) : new Set<string>();
    const seen = current ? this.store.recentContextMessageIds(current.localSessionId, current.remoteSessionId ?? "", message.contextKey) : new Set<string>();
    try {
      const messages = await this.outbound.readRecentMessages(message.contextKey, {
        chatId: message.chatId,
        ...(message.threadId ? { threadId: message.threadId } : {}),
        beforeMessageId: message.messageId,
        beforeTimestamp: message.createdAt,
        ...(stopIds.size ? { stopBeforeMessageIds: [...stopIds] } : {}),
      });
      seen.add(message.messageId);
      if (message.parentMessageId) seen.add(message.parentMessageId);
      if (message.threadContext && message.rootMessageId) seen.add(message.rootMessageId);
      const selected: RecentContextMessage[] = [];
      const imagePaths = [...(localImagePaths ?? [])];
      const imageKeys = new Set<string>();
      let remaining = RECENT_CONTEXT_TEXT_LIMIT;
      let imageCount = 0;
      for (const item of messages.slice(-RECENT_CONTEXT_LIMIT).reverse()) {
        if (stopIds.has(item.messageId) || remaining <= 0) break;
        if (seen.has(item.messageId)) continue;
        seen.add(item.messageId);
        const limit = Math.min(2_000, remaining);
        let body = item.text.length > limit ? `${item.text.slice(0, limit)}\n[消息文本已截断]` : item.text;
        remaining -= Math.min(item.text.length, limit);
        for (const [index, image] of item.images.entries()) {
          if (imageKeys.has(image.imageKey)) continue;
          imageKeys.add(image.imageKey);
          if (imageCount >= RECENT_CONTEXT_IMAGE_LIMIT) {
            body += `\n[图片 ${index + 1} 未附带：已达到近期图片上限]`;
            continue;
          }
          const imagePath = await this.outbound.downloadImage(message.contextKey, image.messageId, image.imageKey);
          imagePaths.push(imagePath);
          imageCount++;
          body += `\n[图片 ${index + 1} 已附带：${imagePath}]`;
        }
        selected.unshift({ ...item, text: body });
      }
      return {
        text: recentContextPrompt(text, selected),
        ...(imagePaths.length ? { localImagePaths: [...new Set(imagePaths)] } : {}),
        messageIds: selected.map((item) => item.messageId),
      };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`无法补充近期群聊上下文（包括图片）：${detail}。请检查飞书历史消息/群消息读取权限及机器人是否在群内，或附图重试。`);
    }
  }

  private async prepareTopicRootPrompt(
    message: IncomingMessage,
    text: string,
    localImagePaths?: string[],
  ): Promise<PreparedTopicRootPrompt> {
    const displayPrompt = message.displayText ?? text;
    const rootMessageId = topicRootMessageId(message);
    if (!rootMessageId) return { text, localImagePaths, displayPrompt };

    const current = this.currentSession(message.contextKey);
    if (current && (
      this.store.hasInjectedTopicRoot(current.localSessionId, rootMessageId)
      || this.taskHistoryContainsMessage(current, rootMessageId)
    )) {
      return { text, localImagePaths, displayPrompt };
    }

    try {
      const root = await this.resolveReferencedMessage(message.contextKey, rootMessageId);
      const rootImagePaths = await Promise.all(root.images.map((image) =>
        this.outbound.downloadImage(message.contextKey, image.messageId, image.imageKey)));
      let promptText = topicRootMessagePrompt(text, root.text);
      if (root.files.length > 0) {
        const downloadedFiles = await Promise.all(root.files.map(async (file) => ({
          fileName: file.fileName,
          filePath: await this.outbound.downloadFile(
            message.contextKey,
            file.messageId,
            file.fileKey,
            file.fileName,
          ),
        })));
        promptText = appendDownloadedFiles(promptText, downloadedFiles);
      }
      const combinedImagePaths = [...new Set([...(localImagePaths ?? []), ...rootImagePaths])];
      return {
        text: promptText,
        ...(combinedImagePaths.length > 0 ? { localImagePaths: combinedImagePaths } : {}),
        displayPrompt,
        injectedRootMessageId: rootMessageId,
      };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`无法读取话题根消息：${detail}`);
    }
  }

  private taskHistoryContainsMessage(record: SessionRecord, messageId: string): boolean {
    const anchor = this.store.findTurnAnchorByMessageId(messageId);
    if (!anchor) return false;
    if (record.lastTurnId === anchor.turnId) return true;
    return this.store.hasTaskHistoryTurn(record.localSessionId, anchor.turnId);
  }

  private async forkThreadSession(message: IncomingMessage): Promise<void> {
    const { anchor, source } = this.resolveThreadForkAnchor(message);
    this.ensureAgent(source.agentName);
    const plan = await this.prepareForkSessionFromTurn(source, anchor.turnId, undefined, "话题来源任务");
    const context = this.store.getOrCreateUserContext(message.contextKey, source.agentName);
    if (context.currentSessionId && this.store.getSession(context.currentSessionId)) return;
    const { record } = await this.forkSessionIntoContext(message.contextKey, plan, message);
    this.bindInitialInboundSession(message.messageId, record.localSessionId, this.store.executionGeneration(record.localSessionId));
  }

  private resolveThreadForkAnchor(message: IncomingMessage, includeSnapshot = true): ResolvedThreadForkAnchor {
    if (!message.threadContext || !message.threadId || !message.chatId) {
      throw new Error("当前消息不属于可识别的飞书话题。");
    }
    const anchor = threadForkAnchorMessageIds(message)
      .map((messageId) => this.store.findTurnAnchorByMessageId(messageId))
      .find((candidate) => candidate !== undefined);
    if (!anchor) {
      throw new Error("无法确定这个话题对应的轮次，因此没有创建分支任务。请从该轮的用户消息、思考卡片或最终回答创建话题。");
    }

    const source = anchor.contextKey
      ? this.store.getSessionForContext(anchor.localSessionId, anchor.contextKey)
      : this.store.getSession(anchor.localSessionId);
    if (!source?.remoteSessionId) {
      throw new Error("这个话题的来源没有可供创建分支的会话。");
    }
    if (baseChatContextKey(anchor.contextKey ?? source.contextKey) !== `chat_id:${message.chatId}`) {
      throw new Error("话题来源任务不属于当前会话，已拒绝创建分支。");
    }

    const snapshot = includeSnapshot ? turnViewSnapshot(this.store.getTurnSnapshot(anchor.turnId)) : undefined;
    const status = includeSnapshot ? snapshot?.status : this.store.getTurnPromptSummary(anchor.turnId)?.status;
    if (isTurnStillRunning(status)
      || (source.lastTurnId === anchor.turnId && source.lastTurnStatus === "running")) {
      throw new Error("话题对应的轮次仍在执行，暂时不能从这一轮 fork。请等待该轮完成后再在话题中发送消息。");
    }

    return { anchor, source, snapshot };
  }

  private async forkSessionReference(contextKey: string, reference?: string): Promise<void> {
    await this.outbound.sendText(contextKey, FORK_TASK_STARTED_MESSAGE);
    const plan = await this.prepareForkSession(contextKey, reference);
    const forked = await this.forkSessionIntoContext(contextKey, plan);
    const forkSourceLabel = plan.forkedFromHistoricalTurn
      ? `${plan.sourceLabel}最近已完成轮次`
      : plan.sourceLabel;
    await this.outbound.sendText(
      contextKey,
      `已从${forkSourceLabel}创建分支并切换到新任务：${
        forked.session.title
          ? `${forked.session.title}（${forked.session.remoteSessionId}）`
          : forked.session.remoteSessionId
      }`,
    );
  }

  private async prepareForkSession(
    contextKey: string,
    reference?: string,
    requestedTitle?: string,
  ): Promise<ForkSessionPlan> {
    const sourceLabel = reference === undefined ? "当前任务" : "指定任务";
    const taskId = reference === undefined ? undefined : this.resolveSessionReference(contextKey, reference);
    let source: SessionRecord | undefined;
    if (taskId === undefined) {
      source = this.requireCurrentSession(contextKey);
    } else {
      const direct = this.store.getSession(taskId);
      if (direct?.status === "closed") {
        throw new Error(`找不到任务：${taskId}`);
      }
      const global = direct ?? this.findStoredSessionByReference(taskId);
      source = global ? { ...global, contextKey } : undefined;
    }

    if (source && !source.remoteSessionId) {
      throw new Error(`${sourceLabel}还没有可供创建分支的会话。`);
    }

    let runtime: AgentRuntime;
    let agentName: string;
    let remote: RemoteSessionSummary | undefined;
    if (source) {
      agentName = source.agentName;
      runtime = this.runtimes.forAgent(agentName);
      if (agentCapabilities(runtime, source.localSessionId).forkLatestOnly) {
        const head = this.store.workspaceTurnHead(source);
        if (!head) throw new Error("请先完成至少一轮对话。");
        return this.prepareForkSessionFromTurn(source, head, requestedTitle, sourceLabel);
      }
    } else {
      if (!taskId) throw new Error("缺少要 fork 的 App Server 任务 ID。");
      const resolved = await this.resolveRemoteCodexSession(taskId, { forFork: true });
      agentName = resolved.agentName;
      runtime = resolved.runtime;
      remote = resolved.remote;
    }
    if (!agentCapabilities(runtime, source?.localSessionId).fork || !runtime.forkSession
      || (source?.runtimeKind && source.runtimeKind !== runtime.kind)) {
      throw new Error("当前 Agent 不支持创建分支。");
    }

    const remoteSessionId = source?.remoteSessionId ?? remote?.id ?? taskId;
    if (!remoteSessionId) throw new Error("当前任务尚未创建 App Server 任务 ID，暂时不能 fork。");
    if (!runtime.readRemoteSession && !source) {
      throw new Error("当前 App Server Agent 不支持读取指定任务。");
    }
    const persistedCompletedTurnId = source
      ? this.store.findLatestCompletedTurnId(source.localSessionId)
      : undefined;
    const sourceLastSnapshot = turnViewSnapshot(
      source?.lastTurnId ? this.store.getTurnSnapshot(source.lastTurnId) : undefined,
    );
    const localCompletedTurnId = persistedCompletedTurnId
      ?? (source?.lastTurnId
          && (source.lastTurnStatus === "completed" || sourceLastSnapshot?.status === "completed")
        ? source.lastTurnId
        : undefined)
      ?? (source ? this.store.getForkHistorySource(source.localSessionId)?.sourceTurnId : undefined);
    if (!remote && !localCompletedTurnId) {
      remote = runtime.readRemoteForkSource
        ? await runtime.readRemoteForkSource(remoteSessionId)
        : await runtime.readRemoteSession?.(remoteSessionId);
    }
    return this.forkPlan(sourceLabel, runtime, agentName, remoteSessionId, source, remote, localCompletedTurnId, requestedTitle);
  }

  private forkPlan(sourceLabel: string, runtime: AgentRuntime, agentName: string, remoteSessionId: string,
    source?: SessionRecord, remote?: RemoteSessionSummary, localCompletedTurnId?: string, requestedTitle?: string): ForkSessionPlan {
    const latestTurnId = remote?.lastTurnId ?? source?.lastTurnId ?? localCompletedTurnId;
    const latestSnapshot = turnViewSnapshot(latestTurnId ? this.store.getTurnSnapshot(latestTurnId) : undefined);
    const isRunning = remote
      ? isRemoteSessionActive(remote)
      : Boolean(
        (source && runtime.getSession(source.localSessionId)?.activeTurnId)
        || source?.lastTurnStatus === "running"
        || isTurnStillRunning(latestSnapshot?.status),
      );
    const lastTurnId = remote?.lastCompletedTurnId
      ?? (remote?.lastTurnStatus === "completed" ? remote.lastTurnId : undefined)
      ?? localCompletedTurnId;
    if (!lastTurnId) {
      if (isRunning) {
        throw new Error(`${sourceLabel}正在执行，且还没有已完成轮次可供 fork。请等待当前轮次完成后重试。`);
      }
      throw new Error(`${sourceLabel}还没有可供 fork 的轮次。请先完成至少一轮对话。`);
    }
    const snapshot = turnViewSnapshot(this.store.getTurnSnapshot(lastTurnId));
    const forkedFromHistoricalTurn = lastTurnId !== latestTurnId;
    const completedTurn = remote?.completedTurns?.find((turn) => turn.id === lastTurnId);

    const cwd = remote?.cwd || source?.cwd;
    if (!cwd) throw new Error("指定的 App Server 任务没有可用的工作目录，暂时不能 fork。");
    const sourceTitle = remote?.title ?? source?.title ?? remote?.preview;
    const forkTitle = normalizeTaskTitle(requestedTitle) ?? this.store.nextForkTitle(sourceTitle);
    const modelProvider = logicalProvider(source?.modelProvider, remote?.modelProvider);
    const model = remote?.model ?? source?.model;
    const modelBackendVariant = remote?.modelBackendVariant ?? source?.modelBackendVariant;
    const reasoningEffort = source?.reasoningEffort;
    const permissionMode = source?.permissionMode ?? "auto";
    const sourceTurnPrompt = truncateText(
      latestUserPromptFromTurnView(snapshot)
        ?? completedTurn?.prompt
        ?? (lastTurnId === latestTurnId ? remote?.lastUserPrompt : undefined)
        ?? remote?.preview
        ?? source?.title
        ?? remote?.title
        ?? "Fork 来源轮次",
      1_000,
    );
    const sourceTurnCompletedAt = snapshot?.completedAt
      ?? snapshot?.startedAt
      ?? completedTurn?.completedAt
      ?? completedTurn?.startedAt
      ?? (lastTurnId === latestTurnId
        ? latestRemoteTimestamp(remote?.recencyAt, remote?.updatedAt)
        : undefined)
      ?? parseIsoTimestamp(source?.updatedAt);

    return {
      source,
      sourceLabel,
      runtime,
      agentName,
      remoteSessionId,
      lastTurnId,
      cwd,
      forkTitle,
      modelProvider,
      model,
      modelBackendVariant,
      reasoningEffort,
      permissionMode,
      lastTurnStatus: "completed",
      sourceTurnPrompt,
      sourceTurnStartedAt: snapshot?.startedAt ?? sourceTurnCompletedAt,
      sourceTurnCompletedAt,
      sourceWasRunning: isRunning,
      forkedFromHistoricalTurn,
    };
  }

  private async prepareForkGroupSession(
    contextKey: string,
    requestedTitle: string | undefined,
    incomingMessage: IncomingMessage | undefined,
  ): Promise<ForkGroupSessionPlan> {
    if (!incomingMessage?.threadContext) {
      const plan = await this.prepareForkSession(contextKey, undefined, requestedTitle);
      return {
        plan,
        sourceDescription: plan.forkedFromHistoricalTurn
          ? "当前任务最近已完成轮次"
          : "当前任务最新轮次",
      };
    }

    const resolved = this.resolveThreadForkAnchor(incomingMessage);
    const topicSession = this.currentSession(contextKey);
    const topicTurnId = topicSession
      ? this.store.findLatestCompletedTurnId(topicSession.localSessionId, contextKey)
      : undefined;
    if (topicSession && topicTurnId) {
      return {
        plan: await this.prepareForkSessionFromTurn(
          topicSession,
          topicTurnId,
          requestedTitle,
          "当前话题任务",
        ),
        sourceDescription: "当前话题任务最近已完成轮次",
      };
    }

    return {
      plan: await this.prepareForkSessionFromTurn(
        resolved.source,
        resolved.anchor.turnId,
        requestedTitle,
        "话题原始轮次",
      ),
      sourceDescription: "话题原始轮次",
    };
  }

  private async requireForkRuntime(source: SessionRecord, turnId: string): Promise<AgentRuntime> {
    const runtime = this.runtimes.forAgent(source.agentName);
    if (!runtime.forkSession || (source.runtimeKind && source.runtimeKind !== runtime.kind)) {
      throw new Error("当前 Agent 不支持创建分支。");
    }
    if (runtime.prepareFork && source.remoteSessionId) {
      if (agentCapabilities(runtime, source.localSessionId).forkLatestOnly) this.checkLatestForkPoint(runtime, source, turnId);
      await runtime.prepareFork(source.remoteSessionId);
    }
    const capabilities = agentCapabilities(runtime, source.localSessionId);
    if (!capabilities.fork) throw new Error("当前 Agent 不支持创建分支。");
    return runtime;
  }

  private checkLatestForkPoint(runtime: AgentRuntime, source: SessionRecord, turnId: string): void {
    const current = this.store.getSession(source.localSessionId);
    if (!current || current.status === "closed" || current.remoteSessionId !== source.remoteSessionId) {
      throw new Error("来源会话已变化，请刷新后重试。");
    }
    if (current.status === "running" || current.status === "starting" || runtime.getSession(source.localSessionId)?.activeTurnId) {
      throw new Error("请等待当前轮次完成后再创建分支。");
    }
    if (this.store.workspaceTurnHead(current) !== turnId || this.store.getTurnPromptSummary(turnId)?.status !== "completed") {
      throw new Error("当前 Agent 只能在最后一轮成功完成后，从该轮创建分支。");
    }
  }

  private async prepareForkSessionFromTurn(
    source: SessionRecord,
    lastTurnId: string,
    requestedTitle: string | undefined,
    sourceLabel: string,
  ): Promise<ForkSessionPlan> {
    if (!source.remoteSessionId) throw new Error(`${sourceLabel}还没有可供创建分支的会话。`);
    const runtime = await this.requireForkRuntime(source, lastTurnId);

    const snapshot = turnViewSnapshot(this.store.getTurnSnapshot(lastTurnId));
    if (isTurnStillRunning(snapshot?.status)) {
      throw new Error(`${sourceLabel}仍在执行，App Server 暂时不能从这一轮 fork。`);
    }
    const sourceWasRunning = Boolean(
      runtime.getSession(source.localSessionId)?.activeTurnId
      || source.lastTurnStatus === "running"
      || source.status === "running",
    );
    const forkTitle = normalizeTaskTitle(requestedTitle) ?? this.store.nextForkTitle(source.title);
    const sourceTurnCompletedAt = snapshot?.completedAt
      ?? snapshot?.startedAt
      ?? parseIsoTimestamp(source.updatedAt);

    return {
      source,
      sourceLabel,
      runtime,
      agentName: source.agentName,
      remoteSessionId: source.remoteSessionId,
      lastTurnId,
      cwd: source.cwd,
      forkTitle,
      modelProvider: source.modelProvider,
      model: source.model,
      modelBackendVariant: source.modelBackendVariant,
      reasoningEffort: source.reasoningEffort,
      permissionMode: source.permissionMode ?? "auto",
      lastTurnStatus: forkedTurnStatus(snapshot?.status)
        ?? (source.lastTurnId === lastTurnId ? source.lastTurnStatus : undefined)
        ?? "completed",
      sourceTurnPrompt: truncateText(
        latestUserPromptFromTurnView(snapshot) ?? source.title ?? "Fork 来源轮次",
        1_000,
      ),
      sourceTurnStartedAt: snapshot?.startedAt ?? sourceTurnCompletedAt,
      sourceTurnCompletedAt,
      sourceWasRunning,
      forkedFromHistoricalTurn: sourceWasRunning && source.lastTurnId !== lastTurnId,
    };
  }

  private async forkSessionIntoContext(
    destinationContextKey: string | undefined,
    plan: ForkSessionPlan,
    thread?: IncomingMessage,
  ): Promise<ForkSessionResult> {
    if (plan.source && agentCapabilities(plan.runtime, plan.source.localSessionId).forkLatestOnly) {
      this.checkLatestForkPoint(plan.runtime, plan.source, plan.lastTurnId);
    }
    const localSessionId = createId("sess");
    const contextKey = destinationContextKey ?? workspaceContextKey(localSessionId);
    // Do not publish a local task until the agent confirms a distinct branch.
    const roots = plan.source?.cwd === plan.cwd ? taskWorkspaceRoots(this.store, plan.source) : {};
    const forked = await plan.runtime.forkSession!({
      localSessionId,
      remoteSessionId: plan.remoteSessionId,
      lastTurnId: plan.lastTurnId,
      agentName: plan.agentName,
      cwd: plan.cwd,
      ...roots,
      title: plan.forkTitle,
      modelProvider: plan.modelProvider,
      model: plan.model,
      modelBackendVariant: plan.modelBackendVariant,
      reasoningEffort: plan.reasoningEffort,
      permissionMode: plan.permissionMode,
    });
    const record = this.store.createSession({
      localSessionId,
      contextKey,
      agentName: plan.agentName,
      cwd: plan.cwd,
      status: "starting",
    });

    try {
      if (roots.runtimeWorkspaceRoots) saveAdditionalProjects(this.store, localSessionId, roots.runtimeWorkspaceRoots.slice(1));
      this.persistRuntimeSession(record, forked, "ready");
      this.store.updateRuntimeSession(localSessionId, {
        lastTurnId: plan.lastTurnId,
        lastTurnStatus: plan.lastTurnStatus,
      });
      this.outbound.registerSession(
        localSessionId,
        contextKey,
        forked.title ?? plan.forkTitle,
        plan.cwd,
        this.agentLabel(plan.agentName),
        forked.model ?? plan.model,
        forked.modelProvider ?? plan.modelProvider,
        forked.reasoningEffort ?? plan.reasoningEffort,
      );
      this.store.audit(contextKey, thread ? "thread_forked" : "session_forked", {
        threadId: thread?.threadId,
        sourceMessageId: thread?.rootMessageId ?? thread?.parentMessageId,
        sourceLocalSessionId: plan.source?.localSessionId,
        sourceRemoteSessionId: plan.remoteSessionId,
        sourceTurnId: plan.lastTurnId,
        sourceTurnPrompt: plan.sourceTurnPrompt,
        sourceTurnStartedAt: plan.sourceTurnStartedAt,
        sourceTurnCompletedAt: plan.sourceTurnCompletedAt,
        sourceWasRunning: plan.sourceWasRunning,
        forkedLocalSessionId: localSessionId,
        forkedRemoteSessionId: forked.remoteSessionId,
      });
      if (destinationContextKey) this.store.setCurrentSession(destinationContextKey, localSessionId);
      return {
        record: this.store.getSession(localSessionId) ?? record,
        session: forked,
      };
    } catch (error) {
      this.store.updateSession(localSessionId, { status: "failed" });
      throw error;
    }
  }

  private persistCompletedTurnHistory(input: {
    localSessionId: string;
    contextKey: string;
    agentName: string;
    remoteSessionId: string;
    completedTurns: RemoteCompletedTurnSummary[];
    fallbackStart: number;
    replaceParents?: boolean;
  }): number {
    try {
      this.store.importCompletedTurnHistory({
        localSessionId: input.localSessionId,
        contextKey: input.contextKey,
        agentName: input.agentName,
        remoteSessionId: input.remoteSessionId,
        replaceParents: input.replaceParents,
        turns: input.completedTurns.map((turn, index) => {
          const startedAt = turn.startedAt ?? input.fallbackStart + index;
          const completedAt = turn.completedAt ?? startedAt;
          return {
            turnId: turn.id,
            snapshot: {
              sessionId: input.localSessionId,
              turnId: turn.id,
              prompt: turn.prompt ?? "未记录对话内容",
              historyDetail: "summary",
              status: "completed",
              startedAt,
              completedAt,
              assistantText: "",
              plan: [],
              activities: [],
              completedTools: [],
              failedTools: [],
              fileSummary: [],
            } satisfies TurnViewState,
            updatedAt: new Date(completedAt).toISOString(),
          };
        }),
      });
      return input.completedTurns.length;
    } catch (error) {
      this.logger.warn(
        { error, remoteSessionId: input.remoteSessionId },
        "Failed to persist inherited Turn history after Fork; keeping the Fork anchor fallback.",
      );
      return 0;
    }
  }

  private async hydrateTaskTurnHistory(
    current: SessionRecord,
    requiredCount = RESET_HISTORY_PAGE_SIZE,
    targetTurnId?: string,
  ): Promise<boolean> {
    const existing = this.turnHistoryHydrations.get(current.localSessionId);
    if (existing) await existing;
    const hydration = (async () => {
      if (this.store.getForkHistorySource(current.localSessionId)) {
        return this.hydrateForkTurnHistory(current.contextKey, current, requiredCount, new Set(), targetTurnId);
      }
      return this.hydrateRemoteTurnHistory(current.contextKey, current, requiredCount, targetTurnId);
    })();
    this.turnHistoryHydrations.set(current.localSessionId, hydration);
    try {
      return await hydration;
    } finally {
      if (this.turnHistoryHydrations.get(current.localSessionId) === hydration) {
        this.turnHistoryHydrations.delete(current.localSessionId);
      }
    }
  }

  private async hydrateForkTurnHistory(
    contextKey: string,
    current: SessionRecord,
    requiredCount: number,
    visited = new Set<string>(),
    targetTurnId?: string,
  ): Promise<boolean> {
    if (visited.has(current.localSessionId)) return false;
    visited.add(current.localSessionId);
    let source = this.store.getForkHistorySource(current.localSessionId);
    if (!source) return false;
    const completedHead = current.lastTurnStatus === "completed"
      ? current.lastTurnId
      : this.store.findLatestCompletedTurnId(current.localSessionId);
    if (completedHead && completedHead !== source.sourceTurnId && current.remoteSessionId) {
      // Once the branch has its own completed work, its remote history is the
      // authority for missing local turns, including work continued in Desktop.
      source = {
        sourceLocalSessionId: current.localSessionId,
        sourceRemoteSessionId: current.remoteSessionId,
        sourceTurnId: completedHead,
        createdAt: current.createdAt,
      };
    }
    if (this.store.hasImportedForkTurnHistory(current.localSessionId, source.sourceRemoteSessionId, source.sourceTurnId)) return false;
    const localTurns = this.store.listTaskTurnGraphIndex(current.localSessionId);
    const availableCount = localTurns.length;
    const key = JSON.stringify([current.agentName, source.sourceRemoteSessionId, source.sourceTurnId]);
    let state = this.forkHistoryCursors.get(key) ?? { anchorFound: false, complete: false };
    const localAnchorIndex = localTurns.findIndex((turn) => turn.turnId === source.sourceTurnId);
    const ownTurnCount = source.sourceLocalSessionId === current.localSessionId
      ? Math.max(0, localAnchorIndex)
      : localAnchorIndex >= 0 ? localAnchorIndex : availableCount;
    const neededInheritedCount = Math.max(0, requiredCount - ownTurnCount);
    if (!targetTurnId && localAnchorIndex >= 0 && availableCount >= requiredCount
      && (!state.anchorFound || (state.loadedCount ?? 0) >= neededInheritedCount)) return !state.complete;
    const sourceSession = source.sourceLocalSessionId
      ? this.store.getSession(source.sourceLocalSessionId)
      : undefined;
    // A branch with no new turns can reuse its ancestor's history, even before
    // the Agent materializes that intermediate branch.
    if (sourceSession && sourceSession.localSessionId !== current.localSessionId
      && this.store.getForkHistorySource(sourceSession.localSessionId)?.sourceTurnId === source.sourceTurnId) {
      const hasMore = await this.hydrateForkTurnHistory(
        sourceSession.contextKey, sourceSession,
        this.store.listTaskTurnGraphIndex(sourceSession.localSessionId).length + requiredCount - availableCount,
        visited,
        targetTurnId,
      );
      if (!hasMore && this.store.hasImportedForkTurnHistory(sourceSession.localSessionId)) {
        this.store.audit(contextKey, "fork_turn_history_imported", {
          forkedLocalSessionId: current.localSessionId,
          sourceRemoteSessionId: source.sourceRemoteSessionId,
          sourceTurnId: source.sourceTurnId,
          reusedLocalSessionId: sourceSession.localSessionId,
        });
      }
      return hasMore;
    }
    if (!source.sourceRemoteSessionId) return false;
    const runtime = this.runtimes.forAgent(current.agentName);
    if (runtime.kind !== "codex" || !runtime.listRemoteTurnSummaries) return false;
    const seenCursors = new Set<string>();
    try {
      while (!state.complete && (targetTurnId
        ? !this.store.hasTaskHistoryTurn(current.localSessionId, targetTurnId)
        : (state.loadedCount ?? 0) < neededInheritedCount)) {
        const remaining = targetTurnId ? RESET_HISTORY_PAGE_SIZE : neededInheritedCount - (state.loadedCount ?? 0);
        const page = await runtime.listRemoteTurnSummaries(source.sourceRemoteSessionId, {
          cursor: state.cursor, limit: Math.min(RESET_HISTORY_PAGE_SIZE, remaining),
        });
        if (page.nextCursor && (page.nextCursor === state.cursor || seenCursors.has(page.nextCursor))) {
          throw new Error("App Server repeated a Turn history cursor.");
        }
        const anchorIndex = state.anchorFound ? 0 : page.turns.findIndex((turn) => turn.id === source.sourceTurnId);
        const inheritedTurns = anchorIndex >= 0 ? page.turns.slice(anchorIndex) : [];
        const anchorFound = state.anchorFound || anchorIndex >= 0;
        if (!anchorFound && !page.nextCursor) {
          this.forkHistoryCursors.delete(key);
          throw new Error("The Fork source Turn was not found in the available history.");
        }
        if (inheritedTurns.length > 0) {
          const ownerId = sourceSession?.localSessionId ?? current.localSessionId;
          const imported = this.persistCompletedTurnHistory({
            localSessionId: ownerId,
            contextKey: sourceSession?.contextKey ?? contextKey,
            agentName: current.agentName,
            remoteSessionId: source.sourceRemoteSessionId,
            completedTurns: inheritedTurns.slice().reverse(),
            // Adjacent remote summaries repair gaps in locally inferred ancestry.
            replaceParents: true,
            fallbackStart: (source.sourceTurnStartedAt ?? source.sourceTurnCompletedAt
              ?? parseIsoTimestamp(source.createdAt) ?? 0) - (state.loadedCount ?? 0) - inheritedTurns.length,
          });
          if (imported === 0) throw new Error("Failed to persist the requested Turn history page.");
          if (state.tailTurnId) {
            this.store.saveTurnParent(state.tailTurnId, ownerId, inheritedTurns[0]!.id, true);
          }
        }
        state = {
          cursor: page.nextCursor,
          anchorFound,
          tailTurnId: inheritedTurns.at(-1)?.id ?? state.tailTurnId,
          loadedCount: (state.loadedCount ?? 0) + inheritedTurns.length,
          complete: !page.nextCursor,
        };
        this.forkHistoryCursors.set(key, state);
        if (page.nextCursor) seenCursors.add(page.nextCursor);
      }
      if (state.complete) {
        this.store.audit(contextKey, "fork_turn_history_imported", {
          forkedLocalSessionId: current.localSessionId,
          sourceRemoteSessionId: source.sourceRemoteSessionId,
          sourceTurnId: source.sourceTurnId,
        });
      }
      return !state.complete;
    } catch (error) {
      if (error instanceof CodexVersionError) throw error;
      this.logger.warn(
        { error, localSessionId: current.localSessionId, sourceRemoteSessionId: source.sourceRemoteSessionId },
        "Failed to load the requested Fork Turn history page; rendering the locally available history.",
      );
    }
    return true;
  }

  private async hydrateRemoteTurnHistory(
    contextKey: string,
    current: SessionRecord,
    requiredCount: number,
    targetTurnId?: string,
  ): Promise<boolean> {
    if (!current.remoteSessionId) return false;
    const key = JSON.stringify([current.agentName, current.remoteSessionId, "turn-card"]);
    const refreshedAt = this.remoteTurnHistoryRefreshes.get(current.localSessionId);
    let state = this.forkHistoryCursors.get(key);
    if (refreshedAt === undefined || Date.now() - refreshedAt >= REMOTE_TURN_HISTORY_REFRESH_INTERVAL_MS) state = undefined;
    state ??= { anchorFound: true, complete: false };
    const runtime = this.runtimes.forAgent(current.agentName);
    if (runtime.kind !== "codex" || !runtime.listRemoteTurnSummaries) return false;
    const seen = new Set<string>();
    try {
      while (!state.complete && (targetTurnId
        ? !this.store.hasTaskHistoryTurn(current.localSessionId, targetTurnId)
        : (state.loadedCount ?? 0) < requiredCount)) {
        const page = await runtime.listRemoteTurnSummaries(current.remoteSessionId, {
          cursor: state.cursor,
          limit: targetTurnId ? RESET_HISTORY_PAGE_SIZE : Math.min(RESET_HISTORY_PAGE_SIZE, requiredCount - (state.loadedCount ?? 0)),
        });
        if (page.nextCursor && (page.nextCursor === state.cursor || seen.has(page.nextCursor))) {
          throw new Error("App Server repeated a Turn history cursor.");
        }
        if (page.turns.length) {
          const imported = this.persistCompletedTurnHistory({
            localSessionId: current.localSessionId, contextKey, agentName: current.agentName,
            remoteSessionId: current.remoteSessionId,
            completedTurns: page.turns.slice().reverse(), replaceParents: true,
            fallbackStart: (parseIsoTimestamp(current.createdAt) ?? 0) - (state.loadedCount ?? 0) - page.turns.length,
          });
          if (!imported) throw new Error("Failed to persist the requested Turn history page.");
          if (state.tailTurnId) this.store.saveTurnParent(state.tailTurnId, current.localSessionId, page.turns[0]!.id, true);
        }
        state = {
          anchorFound: true, cursor: page.nextCursor, complete: !page.nextCursor,
          loadedCount: (state.loadedCount ?? 0) + page.turns.length,
          tailTurnId: page.turns.at(-1)?.id ?? state.tailTurnId,
        };
        this.forkHistoryCursors.set(key, state);
        this.remoteTurnHistoryRefreshes.set(current.localSessionId, Date.now());
        if (page.nextCursor) seen.add(page.nextCursor);
      }
      return !state.complete;
    } catch (error) {
      if (error instanceof CodexVersionError) throw error;
      this.logger.warn(
        { error, localSessionId: current.localSessionId, remoteSessionId: current.remoteSessionId },
        "Failed to hydrate App Server Turn history; rendering the locally available history.",
      );
    }
    return true;
  }

  private async createProjectSessionFromReference(contextKey: string, reference: string): Promise<void> {
    const resolved = await this.resolveProjectSessionReference(contextKey, reference);
    const created = await this.createSession(
      contextKey,
      resolved.agentName,
      resolved.cwd,
      true,
      false,
      undefined,
      undefined,
      undefined,
      resolved.executionSettings,
    );
    this.store.audit(contextKey, "project_session_created", {
      sourceLocalSessionId: resolved.source?.localSessionId,
      sourceRemoteSessionId: resolved.remoteSessionId,
      createdLocalSessionId: created.localSessionId,
      createdRemoteSessionId: created.remoteSessionId,
      cwd: resolved.cwd,
      ...resolved.executionSettings,
    });
  }

  private async resolveProjectSessionReference(
    contextKey: string,
    reference: string,
  ): Promise<ProjectSessionReference> {
    const taskId = this.resolveSessionReference(contextKey, reference);
    const direct = this.store.getSession(taskId);
    if (direct?.status === "closed") {
      throw new Error(`找不到任务：${taskId}`);
    }
    const source = direct ?? this.findStoredSessionByReference(taskId);
    if (source && !this.isCodexSession(source)) {
      throw new Error("指定任务不是 App Server 任务，暂时不能按项目创建新任务。");
    }

    let agentName: string;
    let runtime: AgentRuntime;
    let remote: RemoteSessionSummary | undefined;
    if (source) {
      agentName = source.agentName;
      runtime = this.runtimes.forAgent(agentName);
    } else {
      const resolved = await this.resolveRemoteCodexSession(taskId, { view: "metadata" });
      agentName = resolved.agentName;
      runtime = resolved.runtime;
      remote = resolved.remote;
    }

    const remoteSessionId = source?.remoteSessionId ?? remote?.id ?? taskId;
    if (!remote && runtime.readRemoteSession && remoteSessionId) {
      try {
        remote = await runtime.readRemoteSession(remoteSessionId, "metadata");
      } catch (error) {
        if (!source || error instanceof CodexVersionError) throw error;
        this.logger.warn(
          { error, contextKey, taskId: remoteSessionId },
          "Failed to refresh the source task before creating a project task; using the local project path.",
        );
      }
    }

    const cwd = remote?.cwd || source?.cwd;
    if (!cwd) {
      throw new Error("指定的 App Server 任务没有可用的工作目录，暂时不能按项目创建新任务。");
    }
    const executionSettings: SessionExecutionSettings = {
      modelProvider: logicalProvider(source?.modelProvider, remote?.modelProvider),
      model: remote?.model ?? source?.model,
      modelBackendVariant: remote?.modelBackendVariant ?? source?.modelBackendVariant,
      reasoningEffort: remote?.reasoningEffort ?? source?.reasoningEffort,
      permissionMode: remote?.permissionMode ?? source?.permissionMode ?? "auto",
    };
    return {
      source,
      agentName,
      remoteSessionId,
      cwd,
      executionSettings,
    };
  }

  private async startTurn(
    loaded: LoadedSession, text: string, replyTarget?: MessageReplyTarget,
    localImagePaths?: string[], options: StartTurnOptions = {},
  ): Promise<string> {
    options = { ...options, executionGeneration: options.executionGeneration
      ?? (options.attemptId ? this.store.getTurnAttempt(options.attemptId)?.executionGeneration : undefined)
      ?? this.store.executionGeneration(loaded.record.localSessionId) };
    return this.settingsOperations.run(loaded.record.localSessionId, async () => {
      if (options.responseContinuationTurnId) {
        const current = this.store.getSession(loaded.record.localSessionId);
        if (!current || current.status === "closed" || current.lastTurnId !== options.responseContinuationTurnId
          || this.sessionResets.has(current.localSessionId)
          || this.responseContinuations.get(current.localSessionId)?.turnId !== options.responseContinuationTurnId
          || this.store.getPendingProviderSettings(current.localSessionId)) {
          throw new Error("任务或运行设置已变化，未自动恢复模型续接。请发送消息继续。");
        }
        return this.startTurnNow(loaded, text, replyTarget, localImagePaths, options);
      }
      try {
        await this.applyPendingProviderSettings(loaded);
      } catch (error) {
        await this.outbound.failPendingTurn(loaded.record.localSessionId, runtimeErrorMessage(error));
        throw error;
      }
      if (this.store.getPendingProviderSettings(loaded.record.localSessionId)) {
        throw new Error("Provider 切换尚未完成，请稍后重试。");
      }
      loaded.session = loaded.runtime.getSession(loaded.record.localSessionId) ?? loaded.session;
      return this.startTurnNow(loaded, text, replyTarget, localImagePaths, options);
    });
  }

  private async startTurnNow(
    loaded: LoadedSession,
    text: string,
    replyTarget?: MessageReplyTarget,
    localImagePaths?: string[],
    options: StartTurnOptions = {},
  ): Promise<string> {
    const executionGeneration = options.executionGeneration
      ?? (options.attemptId ? this.store.getTurnAttempt(options.attemptId)?.executionGeneration : undefined)
      ?? this.store.executionGeneration(loaded.record.localSessionId);
    if (!this.acceptingInboundMessages) throw new TurnNotSubmittedError("服务正在重启，请稍后重试。");
    this.assertInboundRecoveryCurrent(options.messageId);
    this.assertExecutionGeneration(loaded.record.localSessionId, executionGeneration);
    this.assertTaskAcceptsWork(loaded.record.localSessionId);
    const attemptId = options.attemptId ?? createId("attempt");
    const savedSkills = this.store.getTaskMetadata(loaded.record.localSessionId, "turn-skills", attemptId);
    const skills = savedSkills ? skillReferencesSchema.parse(JSON.parse(savedSkills))
      : this.workspacePromptSkills(loaded.record.localSessionId, options.workspaceRequestId);
    const id = loaded.record.localSessionId;
    const placeholder = this.store.getTaskMetadata(id, "workspace-create", "fallback-title");
    let title = this.store.getSession(id)?.title;
    if (!title || title === placeholder) {
      const promptTitle = firstPromptTitle(options.displayPrompt ?? text, localImagePaths?.length)
        ?? normalizeTaskTitle(skills?.map(skill => skill.name).join(" "));
      if (promptTitle) {
        title = promptTitle;
        loaded.session.title = title;
        this.store.updateRuntimeSession(id, { title });
        if (placeholder) this.store.removeTaskMetadata(id, "workspace-create", "fallback-title");
      }
    }
    if (title) this.outbound.updateSessionTitle(id, title);
    if (skills?.length && !savedSkills) this.store.setTaskMetadata(loaded.record.localSessionId, "turn-skills", attemptId, JSON.stringify(skills));
    if (options.attemptId) {
      this.store.updateTurnAttempt(attemptId, {
        executionGeneration,
        messageId: options.messageId ?? undefined,
        replyMessageId: replyTarget?.messageId ?? undefined,
        status: "recovering",
      });
    } else {
      this.store.createTurnAttempt({
        attemptId,
        localSessionId: loaded.record.localSessionId,
        contextKey: loaded.record.contextKey,
        promptText: text,
        localImagePaths,
        messageId: options.messageId,
        replyMessageId: replyTarget?.messageId,
        executionGeneration,
      }, options.onWorkspaceClaim);
      if (options.messageId) this.store.inboundMessages.beginDispatch(options.messageId);
    }
    let turnId: string;
    let runtimeText = text;
    let cardPrompt = options.displayPrompt ?? text;
    let retriedStart = false;
    const recordSubmission = (): void => {
      const runtimeSession = loaded.runtime.getSession(loaded.record.localSessionId) ?? loaded.session;
      const run = options.scheduleRunId ? this.store.schedules.getRun(options.scheduleRunId) : undefined;
      this.store.provenance.recordSubmission({
        attemptId, localSessionId: loaded.record.localSessionId,
        instructionId: options.instructionId ?? options.messageId,
        trigger: retriedStart ? "retry" : options.trigger ?? (options.scheduleRunId ? "schedule" : "user"),
        parentSourceTurnId: options.parentSourceTurnId,
        scheduledFor: run?.scheduledFor,
        settings: runtimeSession,
      });
    };
    this.startingTurns.add(loaded.record.localSessionId);
    try {
      while (true) {
        let pendingTurnId: string | undefined;
        try {
          const session = loaded.runtime.getSession(loaded.record.localSessionId) ?? loaded.session;
          this.outbound.updateSessionModel(loaded.record.localSessionId, session.model, session.modelProvider, session.reasoningEffort);
          pendingTurnId = await this.outbound.startPendingTurn(
            loaded.record.localSessionId,
            loaded.record.contextKey,
            title,
            replyTarget,
            cardPrompt,
            localImagePaths,
            options.workspaceRequestId,
            Boolean(options.onWorkspaceSubmitting),
          );
        } catch (error) {
          if (options.scheduleRunId) {
            const run = this.store.schedules.getRun(options.scheduleRunId)!;
            const job = this.store.schedules.get(run.jobId);
            if (job?.status === "enabled") {
              const paused = this.store.schedules.change(job.id, job.revision, "pause");
              this.store.schedules.update({ ...paused, notice: "原会话的思考卡片创建失败，计划已暂停。请修复后恢复。" });
            }
            this.store.schedules.finish(run.id, "failed", "无法创建原会话的思考卡片，未提交模型。");
          }
          this.store.updateTurnAttempt(attemptId, {
            status: options.preserveAttemptOnFailure ? "recovering" : "failed",
          });
          throw error;
        }
        this.store.updateTurnAttempt(attemptId, { pendingTurnId: pendingTurnId ?? null });

        try {
          this.assertExecutionGeneration(loaded.record.localSessionId, executionGeneration);
          if (options.recoveryContinuationTurnId) await this.assertRecoveryContinuation(loaded, attemptId);
          if (options.approvedPlanTurnId && (this.planHandoffs.get(loaded.record.localSessionId) !== options.approvedPlanTurnId
            || this.sessionResets.has(loaded.record.localSessionId))) {
            throw new Error("方案执行已取消。");
          }
          if (options.responseContinuationTurnId) {
            const recovery = this.responseContinuations.get(loaded.record.localSessionId);
            if (recovery?.turnId !== options.responseContinuationTurnId
              || this.sessionResets.has(loaded.record.localSessionId) || !loaded.runtime.recoverResponseContinuation) {
              throw new Error("模型续接恢复已取消。");
            }
            this.store.beginTurnAttemptSubmission(attemptId, recordSubmission);
            turnId = await loaded.runtime.recoverResponseContinuation(loaded.record.localSessionId, options.responseContinuationTurnId, recovery.abort.signal);
          } else {
            if (options.scheduleRunId) {
              const run = this.store.schedules.getRun(options.scheduleRunId);
              if ((!options.approvedPlanTurnId && !this.store.schedules.canSubmit(options.scheduleRunId))
                || this.lifecycle?.canStartScheduledTasks?.() === false) throw new Error("定时任务已取消、过期或服务已暂停派发。");
              this.assertScheduleTarget(this.store.schedules.require(run!.jobId));
              this.store.schedules.saveRun({ ...run!, status: "submitting" });
            }
            this.store.beginTurnAttemptSubmission(attemptId, recordSubmission);
            options.onWorkspaceSubmitting?.();
            turnId = await loaded.runtime.startTurn(
              loaded.record.localSessionId,
              options.approvedPlanTurnId
                ? { text: runtimeText, collaborationMode: "default" }
                : runtimePrompt(runtimeText, localImagePaths, skills),
            );
          }
          break;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          let attempt = this.store.getTurnAttempt(attemptId);
          if (error instanceof TurnStoppedBeforeSubmissionError) {
            this.store.updateTurnAttempt(attemptId, { status: "cancelled" });
            if (pendingTurnId) await this.outbound.onEvent({ type: "turn_cancelled", sessionId: loaded.record.localSessionId, turnId: pendingTurnId });
            throw error;
          }
          if (attempt?.status === "unknown") throw error;
          if (attempt?.turnId && attempt.turnId !== options.approvedPlanTurnId) {
            turnId = attempt.turnId;
            if (isIncompleteTurnAttemptStatus(attempt.status)) this.store.updateTurnAttempt(attemptId, { status: "running" });
            break;
          }
          if (error instanceof TurnNotSubmittedError && attempt && !attempt.turnId) {
            this.store.updateTurnAttempt(attemptId, { submissionState: "not_submitted" });
            attempt = this.store.getTurnAttempt(attemptId);
          }
          if (attempt?.status === "cancelling") {
            if (attempt.submissionState === "not_submitted") this.store.updateTurnAttempt(attemptId, { status: "cancelled" });
            else await this.markAttemptUnknown(attempt, "停止意图已保存，但请求结果未知。未自动重发，请核实执行记录。");
            throw error;
          }
          if (attempt?.submissionState === "submission_unknown") {
            await this.markAttemptUnknown(attempt, "请求已发出，但无法确认执行结果；未自动重发。请核实后发送消息继续。");
            throw error;
          }
          const retryAttempt = attempt
            && error instanceof TurnNotSubmittedError
            && !options.scheduleRunId
            && !options.responseContinuationTurnId
            && isRetryableLlmTurnFailure(message)
            && attempt.retryCount < MAX_LLM_TURN_RETRIES
            ? this.store.prepareUnstartedTurnAttemptRetry(attemptId)
            : undefined;
          if (!retryAttempt) {
            const exhausted = attempt
              && isRetryableLlmTurnFailure(message)
              && attempt.retryCount >= MAX_LLM_TURN_RETRIES;
            const finalMessage = exhausted
              ? `${message}\n\n已自动重试 ${MAX_LLM_TURN_RETRIES} 次，仍未成功。`
              : message;
            this.store.updateTurnAttempt(attemptId, {
              status: options.preserveAttemptOnFailure ? "recovering" : "failed",
            });
            await this.outbound.failPendingTurn(loaded.record.localSessionId, finalMessage);
            if (finalMessage === message) throw error;
            throw new Error(finalMessage, { cause: error });
          }

          retriedStart = true;
          this.llmRetryingSessions.add(loaded.record.localSessionId);
          this.store.audit(loaded.record.contextKey, "llm_turn_start_retry_started", {
            attemptId,
            retryNumber: retryAttempt.retryCount,
            maxRetries: MAX_LLM_TURN_RETRIES,
            error: message,
          });
          await this.outbound.failPendingTurn(
            loaded.record.localSessionId,
            `${message}\n\n检测到临时模型服务错误，正在自动重试（${retryAttempt.retryCount}/${MAX_LLM_TURN_RETRIES}）。`,
          ).catch((presentationError: unknown) => {
            this.logger.warn(
              { error: presentationError, sessionId: loaded.record.localSessionId },
              "Failed to finalize the pending thinking card before an LLM start retry.",
            );
          });
          runtimeText = retryAttempt.promptText;
          cardPrompt = llmRetryCardPrompt(options.displayPrompt ?? retryAttempt.promptText, retryAttempt.retryCount);
        }
      }
    } finally {
      this.startingTurns.delete(loaded.record.localSessionId);
      if (retriedStart) this.llmRetryingSessions.delete(loaded.record.localSessionId);
    }
    const attempt = this.store.getTurnAttempt(attemptId);
    this.store.provenance.bindLatestTurn(attemptId, turnId);
    if (this.store.executionGeneration(loaded.record.localSessionId) !== executionGeneration) {
      this.store.updateTurnAttempt(attemptId, { turnId, submissionState: "submitted", status: "cancelling" });
      try {
        await loaded.runtime.cancelTurn(loaded.record.localSessionId, turnId, "user");
      } catch (error) {
        await this.markAttemptUnknown(this.store.getTurnAttempt(attemptId)!, "停止请求已保存，但无法确认刚启动轮次已停止。请核实执行记录。");
        throw error;
      }
      return turnId;
    }
    this.store.updateTurnAttempt(attemptId, {
      pendingTurnId: null,
      turnId,
      submissionState: "submitted",
      ...(attempt && isIncompleteTurnAttemptStatus(attempt.status) ? { status: "running" as const } : {}),
    });
    const latest = this.store.getSession(loaded.record.localSessionId);
    const alreadyTerminal = latest?.lastTurnId === turnId
      && ["completed", "cancelled", "failed", "unknown"].includes(latest.lastTurnStatus ?? "");
    if (!alreadyTerminal) {
      this.store.updateSession(loaded.record.localSessionId, { status: "running" });
      this.store.updateRuntimeSession(loaded.record.localSessionId, { lastTurnId: turnId, lastTurnStatus: "running" });
    }
    if (options.scheduleRunId) {
      const run = this.store.schedules.getRun(options.scheduleRunId)!;
      const completedAttempt = this.store.getTurnAttempt(attemptId);
      const status = completedAttempt?.status;
      this.store.schedules.saveRun({ ...run, turnId,
        status: status === "completed" || status === "failed" || status === "cancelled" ? status : "running" });
    }
    return turnId;
  }

  private assertExecutionGeneration(sessionId: string, generation: number): void {
    if (this.store.executionGeneration(sessionId) !== generation) throw new TurnStoppedBeforeSubmissionError();
  }

  private async createSession(
    contextKey: string,
    agentName: string,
    cwd: string | undefined,
    announce: boolean,
    prepareTurn: false | { messageId?: string },
    prompt?: string,
    replyTarget?: MessageReplyTarget,
    requestedTitle?: string,
    executionSettings: SessionExecutionSettings = {},
    activate = true,
  ): Promise<SessionRecord> {
    const agent = this.ensureAgent(agentName);
    const resolvedExecutionSettings = mergeExecutionSettings(agent.defaults ?? {}, executionSettings);
    const localSessionId = createId("sess");
    const initialTitle = normalizeTaskTitle(requestedTitle ?? prompt ?? "");
    const sessionCwd = cwd === undefined && agent.kind === "app-server"
      ? createProjectlessWorkspace({ prompt: initialTitle }).cwd
      : path.resolve(cwd ?? this.config.defaults.cwd);
    const record = this.store.createSession({ localSessionId, contextKey, agentName, cwd: sessionCwd, status: "starting" });
    const executionGeneration = this.store.executionGeneration(localSessionId);
    if (initialTitle || resolvedExecutionSettings.modelProvider || resolvedExecutionSettings.model
      || resolvedExecutionSettings.reasoningEffort || resolvedExecutionSettings.permissionMode) {
      this.store.updateRuntimeSession(localSessionId, {
        title: initialTitle,
        modelProvider: resolvedExecutionSettings.modelProvider,
        model: resolvedExecutionSettings.model,
        modelBackendVariant: resolvedExecutionSettings.modelBackendVariant,
        reasoningEffort: resolvedExecutionSettings.reasoningEffort,
        permissionMode: resolvedExecutionSettings.permissionMode,
      });
    }
    if (activate) this.store.setCurrentSession(contextKey, localSessionId);
    if (prepareTurn && prepareTurn.messageId) {
      this.bindInitialInboundSession(prepareTurn.messageId, localSessionId, executionGeneration);
    }
    this.outbound.registerSession(
      localSessionId,
      contextKey,
      initialTitle,
      sessionCwd,
      this.agentLabel(agentName),
      resolvedExecutionSettings.model,
      resolvedExecutionSettings.modelProvider,
      resolvedExecutionSettings.reasoningEffort,
    );
    const runtime = this.runtimes.forAgent(agentName);
    try {
      if (prepareTurn) {
        await this.outbound.startPendingTurn(localSessionId, contextKey, initialTitle, replyTarget, prompt);
        if (this.recoveryClosed) return record;
      }
      const session = await runtime.createSession({
        localSessionId,
        agentName,
        cwd: sessionCwd,
        title: initialTitle,
        modelProvider: resolvedExecutionSettings.modelProvider,
        model: resolvedExecutionSettings.model,
        modelBackendVariant: resolvedExecutionSettings.modelBackendVariant,
        reasoningEffort: resolvedExecutionSettings.reasoningEffort,
        permissionMode: resolvedExecutionSettings.permissionMode ?? "auto",
      });
      if (prepareTurn && this.recoveryClosed) return record;
      this.persistRuntimeSession(record, session, session.activeTurnId ? "running" : "ready");
      this.outbound.updateSessionModel(localSessionId, session.model, session.modelProvider, session.reasoningEffort);
      const saved = this.store.getSession(localSessionId) ?? record;
      if (prepareTurn) this.assertExecutionGeneration(localSessionId, executionGeneration);
      if (announce) {
        const task = initialTitle ? `${initialTitle}（${session.remoteSessionId}）` : session.remoteSessionId;
        await this.outbound.sendText(contextKey, `已创建 ${agent.title} 任务：${task}`);
      }
      return saved;
    } catch (error) {
      this.store.updateSession(localSessionId, { status: "failed" });
      if (prepareTurn) {
        await this.outbound.failPendingTurn(localSessionId, error instanceof Error ? error.message : String(error));
      }
      throw error;
    }
  }

  private async createFeishuGroup(
    sourceContextKey: string,
    agentName: string,
    requestedTitle: string | undefined,
    userId: string | undefined,
    requestedProjectCwd?: string,
    forceProjectless = false,
  ): Promise<void> {
    const source = this.currentSession(sourceContextKey);
    const boundProjectCwd = forceProjectless
      ? undefined
      : requestedProjectCwd ?? this.currentProjectCwd(sourceContextKey);
    const executionSettings: SessionExecutionSettings = source?.agentName === agentName
      ? {
          modelProvider: source.modelProvider,
          model: source.model,
          modelBackendVariant: source.modelBackendVariant,
          reasoningEffort: source.reasoningEffort,
          permissionMode: source.permissionMode,
        }
      : {};
    await this.createFeishuGroupWithTask(
      sourceContextKey,
      agentName,
      requestedTitle,
      userId,
      boundProjectCwd,
      executionSettings,
    );
  }

  private async createFeishuGroupFromReference(
    sourceContextKey: string,
    reference: string,
    userId: string | undefined,
  ): Promise<void> {
    const resolved = await this.resolveProjectSessionReference(sourceContextKey, reference);
    const boundProjectCwd = detectProjectlessWorkspace(resolved.cwd) ? undefined : resolved.cwd;
    await this.createFeishuGroupWithTask(
      sourceContextKey,
      resolved.agentName,
      undefined,
      userId,
      boundProjectCwd,
      resolved.executionSettings,
    );
  }

  private async switchSessionReferenceToFeishuGroup(
    sourceContextKey: string,
    reference: string,
    userId: string | undefined,
  ): Promise<void> {
    if (!userId?.startsWith("ou_")) throw new Error("SwitchGroup 只能由具有 open_id 的飞书用户触发。");
    if (!reference.trim()) throw new Error("任务无效，请重新发送 /sessions。");
    const taskId = this.resolveSessionReference(sourceContextKey, reference);
    let task = this.store.getSession(taskId) ?? this.findStoredSessionByReference(taskId);
    if (task?.status === "closed") throw new Error(`找不到任务：${taskId}`);
    if (task && this.hasFeishuPrivateChatBinding(task.localSessionId)) {
      await this.outbound.sendText(sourceContextKey, "此任务已关联机器人私聊，无需创建群聊。");
      return;
    }
    if (task && (!this.isCodexSession(task) || !task.remoteSessionId)) {
      throw new Error("指定任务不是可切换的 App Server 任务。");
    }
    await this.outbound.sendText(sourceContextKey, SWITCH_GROUP_STARTED_MESSAGE);
    let remote: RemoteSessionSummary | undefined;
    let agentName: string;
    let runtime: AgentRuntime;
    if (task) {
      agentName = task.agentName;
      runtime = this.runtimes.forAgent(agentName);
      await this.assertSessionTurnOwnership(task, runtime);
    } else {
      const resolved = await this.resolveRemoteCodexSession(taskId);
      ({ agentName, runtime, remote } = resolved);
      if (isRemoteSessionActive(remote)) {
        throw new Error("这个任务正在外部 Agent 中执行，请等待完成后再使用 SwitchGroup。");
      }
    }
    const remoteSessionId = task?.remoteSessionId ?? remote!.id;
    const operationKey = agentRemoteKey(agentName, remoteSessionId);
    if (this.switchGroupOperations.has(operationKey) || (task && this.switchGroupOperations.has(workspaceContextKey(task.localSessionId)))) {
      throw new Error("正在为此任务创建群聊，请勿重复点击。");
    }
    const cwd = task?.cwd ?? remote!.cwd;
    if (!cwd) throw new Error("指定任务没有可用的工作目录，暂时无法创建群聊。");
    const title = task?.title ?? remote?.title ?? remote?.preview ?? remoteSessionId;
    const boundProjectCwd = detectProjectlessWorkspace(cwd) ? undefined : cwd;
    this.switchGroupOperations.add(operationKey);
    try {
      const group = await this.createFeishuGroupContext(sourceContextKey, agentName, title, userId, boundProjectCwd, "SwitchGroup");
      try {
        const latest = task ? undefined : await runtime.readRemoteSession!(remoteSessionId);
        if (latest && isRemoteSessionActive(latest)) throw new Error("所选任务已在外部 Agent 中开始执行，请等待完成后切换。");
        // Group creation may take time; reuse any canonical task linked in the meantime.
        task = this.store.findSessionByRemoteSessionId(remoteSessionId, undefined, agentName) ?? task;
        if (task) {
          task = this.store.getSession(task.localSessionId);
          if (!task || task.status === "closed") throw new Error("所选任务已归档，请重新选择任务。");
          await this.assertSessionTurnOwnership(task, runtime);
          task = this.store.getSession(task.localSessionId);
          if (!task || task.status === "closed" || task.remoteSessionId !== remoteSessionId) {
            throw new Error("所选任务已变化，请重新选择任务。");
          }
          this.store.attachSessionToContext(group.contextKey, task.localSessionId);
        } else {
          if (!latest) throw new Error("无法读取所选任务，请重试。");
          const localSessionId = createId("sess");
          this.store.createSession({ localSessionId, contextKey: group.contextKey, agentName, cwd, status: "ready" });
          this.store.updateRuntimeSession(localSessionId, {
            runtimeKind: "codex",
            remoteSessionId,
            title: latest.title ?? latest.preview ?? title,
            modelProvider: latest.modelProvider ?? remote?.modelProvider,
            model: latest.model ?? remote?.model,
            reasoningEffort: latest.reasoningEffort ?? remote?.reasoningEffort,
            permissionMode: latest.permissionMode ?? remote?.permissionMode ?? "auto",
            lastTurnId: latest.lastTurnId ?? remote?.lastTurnId,
            lastTurnStatus: mapRemoteTurnStatus(latest.lastTurnStatus ?? remote?.lastTurnStatus),
          });
          task = this.store.getSession(localSessionId)!;
        }
        this.store.setCurrentSession(group.contextKey, task.localSessionId);
        // A live Turn keeps its original delivery route. The new group's next Turn
        // establishes its own route through startPendingTurn.
        if (task.status !== "running" && !runtime.getSession(task.localSessionId)?.activeTurnId) {
          this.outbound.registerSession(task.localSessionId, group.contextKey, task.title, task.cwd, this.agentLabel(agentName), task.model, task.modelProvider, task.reasoningEffort);
        }
        this.store.audit(sourceContextKey, "session_switch_group", {
          localSessionId: task.localSessionId, remoteSessionId, groupContextKey: group.contextKey,
        });
      } catch (error) {
        await this.outbound.sendText(group.contextKey,
          `群已创建，但绑定任务失败：${runtimeErrorMessage(error)}。可使用 /sessions 重新选择任务。`)
          .catch((noticeError: unknown) => this.logger.warn({ error: noticeError, contextKey: group.contextKey }, "Failed to report SwitchGroup binding failure."));
        throw new Error(`群 ${group.name} 已创建，但绑定任务失败：${runtimeErrorMessage(error)}`);
      }
      await this.outbound.sendText(group.contextKey, [
        "已切换到已有任务，历史与原会话共享。",
        `当前任务：${task.title ?? title}（${remoteSessionId}）`,
        `当前 Project 目录：${boundProjectCwd ?? "未绑定（Projectless）"}`,
        `当前 Provider：${task.modelProvider ?? "Agent 默认"}`,
        `当前模型：${task.model ?? "默认"}`,
        `思考强度：${task.reasoningEffort ?? "自动"}`,
        `权限类型：${task.permissionMode === "confirm" ? "执行前确认" : "自动执行"}`,
      ].join("\n"));
      await this.outbound.sendText(sourceContextKey, `已创建飞书群：${group.name}，并切换到任务 ${task.title ?? remoteSessionId}。原会话不变。`);
    } finally {
      this.switchGroupOperations.delete(operationKey);
    }
  }

  private defaultNewTaskTitle(): string {
    const format = this.config.feishu?.groupNameFormat?.dateFormat ?? DEFAULT_GROUP_NAME_FORMAT.dateFormat;
    return `新任务 (${formatGroupNameDate(new Date(), format)})`;
  }

  private async createFeishuGroupWithTask(
    sourceContextKey: string,
    agentName: string,
    requestedTitle: string | undefined,
    userId: string | undefined,
    boundProjectCwd: string | undefined,
    executionSettings: SessionExecutionSettings,
  ): Promise<CreatedFeishuTaskGroup> {
    const taskTitle = normalizeTaskTitle(requestedTitle) ?? this.defaultNewTaskTitle();
    const group = await this.createFeishuGroupContext(
      sourceContextKey,
      agentName,
      taskTitle,
      userId,
      boundProjectCwd,
      "/newgroup",
    );

    let task: SessionRecord;
    try {
      task = await this.createSession(
        group.contextKey,
        agentName,
        boundProjectCwd,
        false,
        false,
        undefined,
        undefined,
        taskTitle,
        executionSettings,
      );
    } catch (error) {
      await this.outbound.sendText(
        group.contextKey,
        `群已创建，但新任务创建失败：${error instanceof Error ? error.message : String(error)}`,
      );
      throw error;
    }

    const taskDescription = task.title
      ? `${task.title}（${task.remoteSessionId}）`
      : task.remoteSessionId ?? task.localSessionId;
    await this.outbound.sendText(
      group.contextKey,
      [
        "群和新任务已创建。",
        `当前任务：${taskDescription}`,
        `当前 Project 目录：${boundProjectCwd ?? "未绑定（Projectless）"}`,
        `当前 Provider：${task.modelProvider ?? "Agent 默认"}`,
        `当前模型：${task.model ?? "默认"}`,
        `思考强度：${task.reasoningEffort ?? "自动"}`,
        `权限类型：${task.permissionMode === "confirm" ? "执行前确认" : "自动执行"}`,
      ].join("\n"),
    );
    await this.outbound.sendText(
      sourceContextKey,
      `已创建飞书群：${group.name}，并创建新任务 ${taskDescription}。`,
    );
    return { group, task };
  }

  private async cloneSession(
    sourceContextKey: string,
    source: SessionRecord,
    requestedTitle: string | undefined,
    requestedAgentName: string | undefined,
    newGroup: boolean,
    userId?: string,
    replyTarget?: MessageReplyTarget,
    throughTurnId?: string,
  ): Promise<ControlTaskCloneResult> {
    const context = this.store.getOrCreateUserContext(sourceContextKey, this.config.defaults.agent!);
    const agentName = requestedAgentName?.trim() || context.defaultAgent;
    this.ensureAgent(agentName);
    if (newGroup && !userId?.startsWith("ou_")) {
      throw new Error("/clonegroup 只能由具有 open_id 的飞书用户触发。");
    }
    await this.outbound.sendText(sourceContextKey, `正在导出对话并创建 ${this.agentLabel(agentName)} 克隆任务，请稍后。`);
    const exported = await this.exportCloneConversation(source, throughTurnId);
    const title = this.cloneTitle(source, requestedTitle);
    const cwd = detectProjectlessWorkspace(source.cwd) ? undefined : source.cwd;
    const group = newGroup ? await this.createFeishuGroupContext(
      sourceContextKey, agentName, title, userId, cwd, "/clonegroup",
    ) : undefined;
    const contextKey = group?.contextKey ?? sourceContextKey;
    let task: SessionRecord;
    try {
      task = await this.createSession(
        contextKey, agentName, cwd, false, false, undefined, undefined, title,
        { permissionMode: source.permissionMode ?? "auto" }, false,
      );
    } catch (error) {
      await this.outbound.sendText(contextKey,
        `${group ? "群已创建，但" : ""}克隆任务创建失败；上下文文件已保留：${exported.filePath}`);
      throw error;
    }
    try {
      await this.startCloneImport(source, task, contextKey, exported, group ? undefined : replyTarget);
    } catch (error) {
      await this.outbound.sendText(contextKey,
        `克隆任务已创建，但上下文读取启动失败。任务 ID：${task.localSessionId}；上下文文件：${exported.filePath}`);
      throw error;
    }
    this.store.setCurrentSession(contextKey, task.localSessionId);
    await this.outbound.sendText(sourceContextKey, group
      ? `已创建克隆群：${group.name}，正在读取 ${exported.turnCount} 轮历史对话。`
      : `已切换到 ${this.agentLabel(agentName)} 克隆任务：${title}，正在读取 ${exported.turnCount} 轮历史对话。`);
    return {
      sourceLocalSessionId: source.localSessionId,
      contextFile: exported.filePath,
      turnCount: exported.turnCount,
      task: this.store.getSession(task.localSessionId) ?? task,
      ...(group ? { group } : {}),
    };
  }

  private cloneTitle(source: SessionRecord, title?: string): string {
    return normalizeTaskTitle(title) ?? `${source.title ?? "任务"}（克隆）`;
  }

  private exportCloneConversation(source: SessionRecord, throughTurnId?: string) {
    return exportConversation(path.join(path.dirname(this.config.storage.sqlitePath), "context-transfers"),
      this.readCloneConversation(source, throughTurnId));
  }

  private async startCloneImport(source: SessionRecord, task: SessionRecord, contextKey: string,
    exported: Awaited<ReturnType<typeof exportConversation>>, replyTarget?: MessageReplyTarget): Promise<void> {
    inheritTaskProjects(this.store, source, task);
    this.store.audit(contextKey, "session_cloned", {
      sourceLocalSessionId: source.localSessionId, clonedLocalSessionId: task.localSessionId,
      contextFile: exported.filePath, turnCount: exported.turnCount,
    });
    await this.startTurn(await this.loadSession(task), conversationImportPrompt(exported.filePath), replyTarget, undefined,
      { displayPrompt: `读取历史上下文（${exported.turnCount} 轮对话）` });
  }

  private async *readCloneConversation(source: SessionRecord, throughTurnId?: string): AsyncIterable<ConversationTurn> {
    const runtime = this.runtimes.forAgent(source.agentName);
    if (!source.remoteSessionId || !runtime.readConversation) {
      yield* this.store.readConversation(source.localSessionId, throughTurnId);
      return;
    }
    let localSessionId: string | undefined = source.localSessionId;
    let remoteSessionId = source.remoteSessionId;
    const visited = new Set<string>();
    while (!visited.has(remoteSessionId)) {
      visited.add(remoteSessionId);
      const fork: ForkHistorySourceRecord | undefined = localSessionId
        ? this.store.getForkHistorySource(localSessionId) : undefined;
      if (fork && runtime.readRemoteForkSource) {
        const remote = await runtime.readRemoteForkSource(remoteSessionId);
        const completed = remote.lastCompletedTurnId
          ?? (remote.lastTurnStatus === "completed" ? remote.lastTurnId : undefined);
        if (!completed) {
          if (!fork.sourceRemoteSessionId) throw new Error("找不到分支的原始任务，无法导出继承的上下文。");
          throughTurnId ??= fork.sourceTurnId;
          localSessionId = fork.sourceLocalSessionId;
          remoteSessionId = fork.sourceRemoteSessionId;
          continue;
        }
      }
      yield* runtime.readConversation(remoteSessionId, throughTurnId);
      return;
    }
    throw new Error("分支来源包含循环，无法导出上下文。");
  }

  private async forkCurrentSessionToFeishuGroup(
    sourceContextKey: string,
    requestedTitle: string | undefined,
    userId: string | undefined,
    incomingMessage: IncomingMessage | undefined,
  ): Promise<void> {
    if (!userId?.startsWith("ou_")) {
      throw new Error("/forkgroup 只能由具有 open_id 的飞书用户消息触发。");
    }
    await this.outbound.sendText(sourceContextKey, FORK_GROUP_STARTED_MESSAGE);
    const prepared = await this.prepareForkGroupSession(sourceContextKey, requestedTitle, incomingMessage);
    await this.forkPreparedSessionToFeishuGroup(
      sourceContextKey,
      prepared,
      userId,
      incomingMessage?.threadContext ? prepared.sourceDescription : "当前任务",
    );
  }

  private async forkSessionReferenceToFeishuGroup(
    sourceContextKey: string,
    reference: string,
    userId: string | undefined,
  ): Promise<void> {
    if (!userId?.startsWith("ou_")) {
      throw new Error("ForkGroup 只能由具有 open_id 的飞书用户触发。");
    }
    await this.outbound.sendText(sourceContextKey, FORK_GROUP_STARTED_MESSAGE);
    const plan = await this.prepareForkSession(sourceContextKey, reference);
    await this.forkPreparedSessionToFeishuGroup(
      sourceContextKey,
      {
        plan,
        sourceDescription: plan.forkedFromHistoricalTurn
          ? "指定任务最近已完成轮次"
          : "指定任务最新轮次",
      },
      userId,
      "指定任务",
    );
  }

  private async forkPreparedSessionToFeishuGroup(
    sourceContextKey: string,
    prepared: ForkGroupSessionPlan,
    userId: string,
    sourceSummary: string,
  ): Promise<CreatedFeishuTaskGroup> {
    const { plan } = prepared;
    const boundProjectCwd = detectProjectlessWorkspace(plan.cwd) ? undefined : plan.cwd;
    const group = await this.createFeishuGroupContext(
      sourceContextKey,
      plan.agentName,
      plan.forkTitle,
      userId,
      boundProjectCwd,
      "/forkgroup",
    );

    let forked: ForkSessionResult;
    try {
      forked = await this.forkSessionIntoContext(group.contextKey, plan);
    } catch (error) {
      await this.outbound.sendText(
        group.contextKey,
        `群已创建，但 Fork 任务失败：${error instanceof Error ? error.message : String(error)}`,
      );
      throw error;
    }

    const taskDescription = forked.session.title
      ? `${forked.session.title}（${forked.session.remoteSessionId}）`
      : forked.session.remoteSessionId;
    await this.outbound.sendText(
      group.contextKey,
      [
        `已从${prepared.sourceDescription}创建分支。`,
        `当前任务：${taskDescription}`,
        `当前 Project 目录：${boundProjectCwd ?? "未绑定（Projectless）"}`,
        `当前 Provider：${forked.session.modelProvider ?? "Agent 默认"}`,
        `当前模型：${forked.session.model ?? "默认"}`,
        `思考强度：${forked.session.reasoningEffort ?? "自动"}`,
        `权限类型：${forked.session.permissionMode === "confirm" ? "执行前确认" : "自动执行"}`,
      ].join("\n"),
    );
    await this.outbound.sendText(
      sourceContextKey,
      `已将${sourceSummary} Fork 到飞书群：${group.name}；新群当前任务为 ${taskDescription}。`,
    );
    return { group, task: forked.record };
  }

  private async createFeishuGroupContext(
    sourceContextKey: string,
    agentName: string,
    taskTitle: string,
    userId: string | undefined,
    boundProjectCwd: string | undefined,
    commandName: "/newgroup" | "/forkgroup" | "/clonegroup" | "SwitchGroup" | "Workspace",
    idempotencyKey?: string,
  ): Promise<CreatedFeishuGroupContext> {
    if (!userId?.startsWith("ou_")) {
      throw new Error(`${commandName} 只能由具有 open_id 的飞书用户消息触发。`);
    }
    const groupName = formatNewGroupName({
      agentName,
      projectCwd: boundProjectCwd,
      taskName: taskTitle,
      date: new Date(),
      format: this.config.feishu?.groupNameFormat,
    });
    const group = await this.outbound.createGroup(isWorkspaceContextKey(sourceContextKey) ? `open_id:${userId}` : sourceContextKey, {
      name: groupName,
      userOpenId: userId,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      avatarPng: generateGroupAvatarPng(
        resolveGroupAvatarProjectName(boundProjectCwd, taskTitle),
        boundProjectCwd,
      ),
    });
    const groupContextKey = `chat_id:${group.chatId}`;
    this.store.recordChatContext(groupContextKey, "group", group.name, this.config.feishu.appId);
    this.store.getOrCreateUserContext(groupContextKey, agentName);
    if (boundProjectCwd) this.store.setBoundProjectCwd(groupContextKey, boundProjectCwd);
    return { chatId: group.chatId, contextKey: groupContextKey, name: group.name };
  }

  private runtimeSessionInput(record: SessionRecord): CreateRuntimeSessionInput {
    const fallbackTitle = this.store.getTaskMetadata(record.localSessionId, "workspace-create", "fallback-title");
    return {
      localSessionId: record.localSessionId,
      agentName: record.agentName,
      cwd: record.cwd,
      ...taskWorkspaceRoots(this.store, record),
      ...(fallbackTitle && record.title === fallbackTitle ? { title: undefined, fallbackTitle } : { title: record.title }),
      modelProvider: record.modelProvider,
      model: record.model,
      modelBackendVariant: record.modelBackendVariant,
      reasoningEffort: record.reasoningEffort,
      permissionMode: record.permissionMode ?? "auto",
    };
  }

  private async loadSession(record: SessionRecord, forSettings = false): Promise<LoadedSession> {
    this.assertTaskAcceptsWork(record.localSessionId);
    const agent = this.ensureAgent(record.agentName);
    const runtime = this.runtimes.forAgent(record.agentName);
    const existing = runtime.getSession(record.localSessionId);
    if (existing && (forSettings || !this.settingsOnlySessions.has(record.localSessionId))) {
      return { record, runtime, session: existing };
    }
    const pending = this.sessionLoads.get(record.localSessionId);
    if (pending) {
      try {
        const loaded = await pending;
        if (!forSettings && this.settingsOnlySessions.has(record.localSessionId)) {
          if (this.sessionLoads.get(record.localSessionId) === pending) this.sessionLoads.delete(record.localSessionId);
          return this.loadSession(this.store.getSession(record.localSessionId) ?? record);
        }
        return { ...loaded, record: { ...loaded.record, contextKey: record.contextKey } };
      } catch (error) {
        if (!forSettings || !runtime.prepareSessionForSettings) throw error;
        if (this.sessionLoads.get(record.localSessionId) === pending) this.sessionLoads.delete(record.localSessionId);
        return this.loadSession(record, forSettings);
      }
    }

    this.outbound.registerSession(
      record.localSessionId,
      record.contextKey,
      record.title,
      record.cwd,
      this.agentLabel(record.agentName),
      record.model,
      record.modelProvider,
      record.reasoningEffort,
    );
    const loading = this.sessionHydrationOperations.run(record.localSessionId, async (): Promise<LoadedSession> => {
      this.assertTaskAcceptsWork(record.localSessionId);
      const latest = this.store.getSession(record.localSessionId);
      if (latest) record = {
        ...record, modelProvider: latest.modelProvider, model: latest.model, modelBackendVariant: latest.modelBackendVariant,
        reasoningEffort: latest.reasoningEffort, permissionMode: latest.permissionMode,
      };
      const current = runtime.getSession(record.localSessionId);
      if (current && (forSettings || !this.settingsOnlySessions.has(record.localSessionId))) {
        return { record, runtime, session: current };
      }
      const previousTurnId = record.lastTurnId;
      const previousTurnContext = previousTurnId && this.turnDeliveryContextKey(record.localSessionId, previousTurnId);
      if (previousTurnId && previousTurnContext && this.outbound.canRoute(previousTurnContext)) {
        void this.resumeTurnDelivery(record.localSessionId, previousTurnContext, previousTurnId).catch((error: unknown) => {
          this.logger.warn(
            { error, sessionId: record.localSessionId, turnId: previousTurnId },
            "Failed to restore persisted turn delivery while loading session.",
          );
        });
      }
      const prepare = forSettings && record.remoteSessionId && runtime.prepareSessionForSettings;
      const settings = this.runtimeSessionInput(record);
      if (record.remoteSessionId && !prepare) await this.assertSessionTurnOwnership(record, runtime);
      let session: RuntimeSession;
      if (record.remoteSessionId) {
        if (this.store.inMemory) throw new Error("临时对话已结束，请新建任务。");
        const input = {
          ...settings,
          remoteSessionId: record.remoteSessionId,
          activeTurnId: agent.kind === "app-server" && record.status === "running" && record.lastTurnStatus === "running"
            ? record.lastTurnId
            : undefined,
          lastTurnId: record.lastTurnId,
          lastTurnStatus: record.lastTurnStatus,
        };
        if (prepare) this.settingsOnlySessions.add(record.localSessionId);
        session = prepare ? await prepare.call(runtime, input) : await runtime.resumeSession(input);
        if (session.remoteSessionId !== record.remoteSessionId) {
          throw new Error("加载设置返回了不同的任务 ID，不允许替换任务或更改历史。");
        }
      } else {
        session = await runtime.createSession({
          ...settings,
          ...(this.store.inMemory ? { ephemeral: true } : {}),
        });
      }
      if (!prepare) {
        this.settingsOnlySessions.delete(record.localSessionId);
        this.persistRuntimeSession(record, session, session.activeTurnId ? "running" : "ready");
      }
      const saved = this.store.getSession(record.localSessionId) ?? record;
      return {
        record: { ...saved, contextKey: record.contextKey },
        runtime,
        session,
      };
    });
    this.sessionLoads.set(record.localSessionId, loading);
    try {
      return await loading;
    } finally {
      if (this.sessionLoads.get(record.localSessionId) === loading) this.sessionLoads.delete(record.localSessionId);
    }
  }

  private persistRuntimeSession(record: SessionRecord, session: RuntimeSession, status: "ready" | "running"): void {
    const manualTitle = this.store.getTaskMetadata(record.localSessionId, "task-title", "manual");
    if (manualTitle) session.title = manualTitle;
    this.store.updateRuntimeSession(record.localSessionId, {
      runtimeKind: session.runtimeKind,
      remoteSessionId: session.remoteSessionId,
      title: session.title,
      modelProvider: session.modelProvider,
      model: session.model,
      modelBackendVariant: session.modelBackendVariant ?? null,
      reasoningEffort: session.reasoningEffort,
      permissionMode: session.permissionMode,
    });
    this.store.updateSession(record.localSessionId, {
      acpSessionId: session.runtimeKind === "acp" ? session.remoteSessionId : undefined,
      status,
    });
    if (session.runtimeKind === "acp") {
      const capabilities = agentCapabilities(this.runtimes.forAgent(session.agentName), record.localSessionId);
      if (capabilities.fork && session.remoteSessionId) {
        this.store.setTaskMetadata(record.localSessionId, "capabilities", "fork", session.remoteSessionId);
      } else this.store.removeTaskMetadata(record.localSessionId, "capabilities", "fork");
    }
  }

  private resumeTurnDelivery(sessionId: string, contextKey: string, turnId: string): Promise<void> {
    if (this.store.isDeliveringTurn(turnId)) return Promise.resolve();
    return this.store.trackFinalDelivery(turnId, this.outbound.resumeDelivery(sessionId, contextKey, turnId));
  }

  private async handleRuntimeEvent(event: RuntimeEvent): Promise<void> {
    if (event.type === "turn_started" || event.type === "turn_completed" || event.type === "turn_cancelled"
      || event.type === "turn_failed" || event.type === "turn_status_unknown") {
      const current = this.store.getSession(event.sessionId);
      if (event.type === "turn_started" && current?.status === "closed") return;
      const saved = turnViewSnapshot(this.store.getTurnSnapshot(event.turnId));
      const knownStatus = saved?.status ?? (current?.lastTurnId === event.turnId ? current.lastTurnStatus : undefined);
      if (knownStatus === "unknown" && event.type === "turn_started") return;
      const terminalStatus = event.type === "turn_completed" ? "completed"
        : event.type === "turn_cancelled" ? "cancelled" : event.type === "turn_failed" ? "failed" : undefined;
      if (knownStatus && ["completed", "cancelled", "failed"].includes(knownStatus)
        && (event.type === "turn_started" || event.type === "turn_status_unknown"
          || (terminalStatus && terminalStatus !== knownStatus && terminalStatus !== "completed"))) return;
      if (event.type === "turn_started" && current?.lastTurnId && current.lastTurnId !== event.turnId
        && (saved || this.store.getTurnRuntimeOrigin(event.turnId))) return;
    }
    const recoveringAttempt = event.type === "turn_completed" || event.type === "turn_cancelled" || event.type === "turn_failed"
      ? this.store.findIncompleteTurnAttemptByTurnId(event.turnId) : undefined;
    const recoveryResultAttempt = recoveringAttempt && this.recoveryRetryStartedAt.has(recoveringAttempt.attemptId)
      && recoveringAttempt.status !== "cancelling"
      && recoveringAttempt.executionGeneration === this.store.executionGeneration(event.sessionId)
      ? recoveringAttempt : undefined;
    const recoverySource = recoveryResultAttempt ? this.store.getSession(event.sessionId) : undefined;
    const recoveryContinuation = event.type === "turn_cancelled" && recoveryResultAttempt && recoverySource
      && this.canContinueAfterRestart(recoveryResultAttempt, recoverySource)
      ? this.store.claimRecoveryContinuation(recoveryResultAttempt.attemptId, RECOVERY_CONTINUATION_PROMPT, this.restartResumeTurns.has(event.turnId)) : undefined;
    if (event.type === "turn_cancelled" && this.store.isPausedForRestart(event.sessionId)) {
      event = { ...event, message: "任务已暂停，等待重启。" };
    } else if (event.type === "turn_cancelled" && recoveryResultAttempt) {
      event = { ...event, message: recoveryContinuation ? RECOVERY_RESULTS.continuing : RECOVERY_RESULTS.cancelled };
    }
    if ("turnId" in event) {
      const recoveryAttempt = this.recoveryRetryStartedAt.size > 0
        ? this.store.findIncompleteTurnAttemptByTurnId(event.turnId) : undefined;
      if (recoveryAttempt && this.recoveryRetryStartedAt.has(recoveryAttempt.attemptId)) {
        this.recoveredLiveAttempts.add(recoveryAttempt.attemptId);
      }
      this.store.touchTurnAttempt(event.turnId);
      const source = this.store.getSession(event.sessionId);
      if (source?.remoteSessionId && this.isCodexSession(source)) {
        this.store.saveTurnRuntimeOrigin(
          event.turnId,
          source.localSessionId,
          source.agentName,
          source.remoteSessionId,
        );
      }
      if (event.type === "turn_started") {
        const attempt = this.store.bindTurnAttempt(event.sessionId, event.turnId);
        if (attempt) this.store.provenance.bindLatestTurn(attempt.attemptId, event.turnId);
        const scheduledRun = attempt ? this.store.schedules.getRun(attempt.attemptId) : undefined;
        if (scheduledRun) this.store.schedules.saveRun({ ...scheduledRun, status: "running", turnId: event.turnId });
        if (attempt?.recoveredFromTurnId && attempt.recoveredFromTurnId !== event.turnId) {
          this.store.rebindPendingTurnMessages(event.sessionId, attempt.recoveredFromTurnId, event.turnId);
        }
        this.store.saveTurnParent(
          event.turnId,
          event.sessionId,
          this.parentTurnId(source, event.turnId),
        );
      }
    }
    if (event.type === "turn_completed" && event.approvedPlan) {
      if (this.planHandoffs.get(event.sessionId) === event.turnId) return;
      const attempt = this.store.findIncompleteTurnAttemptByTurnId(event.turnId);
      if (attempt) {
        await this.continueApprovedPlan(event, attempt);
        return;
      }
    }
    const failedAttempt = event.type === "turn_failed"
      ? this.store.findIncompleteTurnAttemptByTurnId(event.turnId)
      : undefined;
    if (event.type === "turn_failed") {
      if (this.retriedFailureTurnIds.has(event.turnId)) return;
      const source = this.store.getSession(event.sessionId);
      const responseContinuation = failedAttempt?.retryCount === 0 && failedAttempt.status !== "cancelling"
        && source && source.status !== "closed" && source.lastTurnId === event.turnId
        && !this.sessionResets.has(event.sessionId) && !this.store.getPendingProviderSettings(event.sessionId)
        && Boolean(this.runtimes.forAgent(source.agentName).recoverResponseContinuation)
        && isResponseContinuationError(event.message);
      if (failedAttempt && responseContinuation) {
        const retryAttempt = this.store.prepareTurnAttemptRetry(failedAttempt.attemptId, event.turnId, true);
        if (retryAttempt) {
          this.retriedFailureTurnIds.add(event.turnId);
          this.responseContinuations.set(event.sessionId, { turnId: event.turnId, abort: new AbortController() });
          await this.recoverFailedResponse(event, retryAttempt);
          return;
        }
      }
    }
    if (event.type === "session_metadata_updated") {
      const manualTitle = this.store.getTaskMetadata(event.sessionId, "task-title", "manual");
      if (manualTitle && manualTitle !== event.title) {
        const task = this.store.getSession(event.sessionId);
        const session = task && this.runtimes.forAgent(task.agentName).getSession(event.sessionId);
        if (session) session.title = manualTitle;
        return;
      }
      this.store.removeTaskMetadata(event.sessionId, "workspace-create", "fallback-title");
      this.store.updateRuntimeSession(event.sessionId, { title: event.title });
      this.outbound.updateSessionTitle(event.sessionId, event.title);
      return;
    }
    if (event.type === "turn_started") {
      this.store.updateSession(event.sessionId, { status: "running" });
      this.store.updateRuntimeSession(event.sessionId, { lastTurnId: event.turnId, lastTurnStatus: "running" });
    } else if (event.type === "turn_completed" || event.type === "turn_cancelled" || event.type === "turn_failed") {
      const attempt = this.store.findIncompleteTurnAttemptByTurnId(event.turnId) ?? recoveryResultAttempt;
      if (attempt) {
        clearTimeout(this.recoveryRetryTimers.get(attempt.attemptId));
        this.recoveryRetryTimers.delete(attempt.attemptId);
        this.recoveryRetryStartedAt.delete(attempt.attemptId);
        this.recoveredLiveAttempts.delete(attempt.attemptId);
      }
      this.store.markTurnAttemptTerminal(
        event.turnId,
        event.type === "turn_completed" ? "completed" : event.type === "turn_cancelled" ? "cancelled" : "failed",
      );
      const current = this.store.getSession(event.sessionId);
      if (!current?.lastTurnId || current.lastTurnId === event.turnId) {
        this.store.updateRuntimeSession(event.sessionId, {
          lastTurnId: event.turnId,
          lastTurnStatus: event.type === "turn_completed" ? "completed" : event.type === "turn_cancelled" ? "cancelled" : "failed",
        });
      }
    } else if (event.type === "turn_status_unknown") {
      const pending = this.store.findIncompleteTurnAttemptForSession(event.sessionId);
      const attempt = this.store.findIncompleteTurnAttemptByTurnId(event.turnId);
      if (attempt) this.store.updateTurnAttempt(attempt.attemptId, { status: "unknown" });
      const current = this.store.getSession(event.sessionId);
      if (!current?.lastTurnId || current.lastTurnId === event.turnId || pending?.pendingTurnId === event.turnId) {
        this.store.updateRuntimeSession(event.sessionId, { lastTurnId: event.turnId, lastTurnStatus: "unknown" });
        const active = current && this.runtimes.forAgent(current.agentName).getSession(event.sessionId)?.activeTurnId;
        if (current?.status !== "closed" && !active) this.store.updateSession(event.sessionId, { status: "ready" });
      }
    }

    const enrichedEvent: RuntimeEvent = event.type === "context_compaction"
      ? {
          ...event,
          turnCount: event.turnCount ?? this.store.countTaskTurns(event.sessionId),
        }
      : event.type === "turn_completed" && event.approvedPlan ? { ...event, approvedPlan: false } : event;
    const presentationEvent = event.type === "turn_failed"
      && isRetryableLlmTurnFailure(event.message)
      && (failedAttempt?.retryCount ?? 0) >= MAX_LLM_TURN_RETRIES
      ? {
          ...enrichedEvent,
          message: `${event.message}\n\n已自动重试 ${MAX_LLM_TURN_RETRIES} 次，仍未成功。`,
        }
      : enrichedEvent;
    // TurnStateService persists the terminal snapshot synchronously before awaiting delivery.
    const delivery = this.outbound.onEvent(presentationEvent);
    if (event.type !== "turn_completed" && event.type !== "turn_cancelled" && event.type !== "turn_failed") return delivery;
    if (recoveryContinuation && recoverySource) {
      try { await delivery; }
      finally { await this.submitRecoveryContinuation(recoveryContinuation, recoverySource); }
      return;
    }

    const { sessionId, turnId } = event;
    const status = event.type === "turn_completed" ? "completed" : event.type === "turn_failed" ? "failed" : "cancelled";
    const latest = this.store.getSession(sessionId);
    const current = latest?.lastTurnId === turnId && latest.lastTurnStatus === status;
    const finishDelivery = async () => {
      try {
        if (status === "completed") await this.store.trackFinalDelivery(turnId, delivery);
        else await delivery;
      } finally {
        if (recoveryResultAttempt) await this.notifyRecoveryResult(recoveryResultAttempt, status);
        await this.refreshGoalCards(sessionId);
      }
      // The next prompt may already be running. Reactions belong to the delivered turn.
      if (current) await this.finalizeTurnMessageReactions(turnId, status);
    };
    if (!current || latest.status === "closed") return finishDelivery();
    await Promise.all([finishDelivery(), this.finishTurnExecution(latest, turnId, status)]);
  }

  private async finishTurnExecution(task: SessionRecord, turnId: string, status: "completed" | "failed" | "cancelled"): Promise<void> {
    const sessionId = task.localSessionId;
    const runtime = this.runtimes.forAgent(task.agentName);
    if (runtime.getSession(sessionId)?.activeTurnId) return;
    this.store.updateSession(sessionId, { status: status === "failed" ? "failed" : "ready" });
    if (this.isCodexSession(task)) {
      try {
        const bytes = runtime.getSessionStorageBytes?.(sessionId, task.remoteSessionId);
        this.store.refreshTaskMetrics(task, turnId, bytes);
      } catch (error) {
        this.logger.warn({ error, sessionId }, "Failed to save task metrics.");
      }
    }
    await this.applyPendingProviderWhenIdle(sessionId);
    await this.scheduleNextQueuedPrompt(sessionId);
  }

  private async continueApprovedPlan(
    event: Extract<RuntimeEvent, { type: "turn_completed" }>,
    attempt: TurnAttemptRecord,
  ): Promise<void> {
    const { sessionId, turnId } = event;
    const source = this.store.getSession(sessionId);
    if (!source || source.status === "closed" || source.lastTurnId !== turnId) return;
    this.planHandoffs.set(sessionId, turnId);
    const scheduledRun = this.store.schedules.getRun(attempt.attemptId);
    this.store.markTurnAttemptTerminal(turnId, "completed");
    if (scheduledRun) {
      this.store.schedules.saveRun({ ...scheduledRun, status: "running" });
      this.store.updateTurnAttempt(attempt.attemptId, {
        status: "recovering", turnId: null, submissionState: "not_submitted", recoveredFromTurnId: turnId,
      });
    }
    this.store.updateRuntimeSession(sessionId, { lastTurnId: turnId, lastTurnStatus: "completed" });
    let continued = false;
    let failed = false;
    try {
      try {
        await this.outbound.onEvent(event);
      } catch (error) {
        this.logger.warn({ error, sessionId, turnId }, "Failed to finalize the approved plan card.");
      }
      await this.settingsOperations.run(sessionId, async () => {
        const current = this.store.getSessionForContext(sessionId, attempt.contextKey);
        if (this.planHandoffs.get(sessionId) !== turnId || this.sessionResets.has(sessionId)
          || !current || current.status === "closed" || current.remoteSessionId !== source.remoteSessionId) return;
        const loaded = await this.loadSession(current);
        await this.assertSessionTurnOwnership(current, loaded.runtime);
        if (this.planHandoffs.get(sessionId) !== turnId || this.sessionResets.has(sessionId)) return;
        // Another client may already have started the implementation.
        let nextTurnId = loaded.session.activeTurnId;
        if (!nextTurnId) {
          if (current.lastTurnId !== turnId) return;
          await this.applyPendingProviderSettings(loaded);
          if (this.store.getPendingProviderSettings(sessionId)) throw new Error("Provider 切换尚未完成。");
          if (this.planHandoffs.get(sessionId) !== turnId || this.sessionResets.has(sessionId)) return;
          nextTurnId = await this.startTurnNow(
            loaded,
            "The proposed plan has been approved. Continue in the current task and workspace without asking for plan approval again; preserve the existing conversation and completed work. Implement the plan unless the user explicitly requested discussion or planning only, or prohibited implementation; those constraints still apply.",
            attempt.replyMessageId ? { messageId: attempt.replyMessageId, replyInThread: true } : undefined,
            undefined,
            { messageId: attempt.messageId, displayPrompt: "方案已确认，继续执行", approvedPlanTurnId: turnId,
              executionGeneration: attempt.executionGeneration,
              trigger: "plan_handoff", parentSourceTurnId: turnId,
              ...(scheduledRun ? { attemptId: attempt.attemptId, scheduleRunId: attempt.attemptId } : {}) },
          );
        }
        continued = true;
        this.store.rebindPendingTurnMessages(sessionId, turnId, nextTurnId);
        const latest = this.store.getSession(sessionId);
        if (latest?.lastTurnId === nextTurnId && (latest.lastTurnStatus === "completed"
          || latest.lastTurnStatus === "failed" || latest.lastTurnStatus === "cancelled")) {
          await this.finalizeTurnMessageReactions(nextTurnId, latest.lastTurnStatus);
        }
        this.store.audit(attempt.contextKey, "approved_plan_continued", { sessionId, turnId, nextTurnId });
      });
    } catch (error) {
      failed = !(error instanceof TurnStoppedBeforeSubmissionError);
      if (failed) {
        this.logger.error({ error, sessionId, turnId }, "Failed to continue an approved plan.");
        await this.outbound.sendText(attempt.contextKey,
          "方案已确认，但后续执行启动失败：" + runtimeErrorMessage(error) + "。请发送消息继续。");
      }
    } finally {
      if (this.planHandoffs.get(sessionId) === turnId) this.planHandoffs.delete(sessionId);
      if (!continued) {
        if (scheduledRun && this.store.getTurnAttempt(attempt.attemptId)?.status !== "unknown") {
          this.store.updateTurnAttempt(attempt.attemptId, { status: failed ? "failed" : "cancelled" });
          this.store.schedules.finish(attempt.attemptId, failed ? "failed" : "cancelled");
        }
        try {
          await this.outbound.onEvent(failed
            ? { type: "turn_failed", sessionId, turnId, message: "方案已确认，但后续执行未能启动。" }
            : { type: "turn_cancelled", sessionId, turnId });
        } catch (error) {
          this.logger.warn({ error, sessionId, turnId }, "Failed to finish the plan handoff card.");
        }
        await this.finalizeTurnMessageReactions(turnId, failed ? "failed" : "cancelled");
      }
      const latest = this.store.getSession(sessionId);
      if (latest?.lastTurnId === turnId && latest.status !== "closed") {
        this.store.updateSession(sessionId, { status: failed ? "failed" : "ready" });
      }
      await this.scheduleNextQueuedPrompt(sessionId);
    }
  }

  private async recoverFailedResponse(
    event: Extract<RuntimeEvent, { type: "turn_failed" }>,
    attempt: TurnAttemptRecord,
  ): Promise<void> {
    const retryNumber = attempt.retryCount;
    const session = this.store.getSession(event.sessionId);
    if (!session || session.status === "closed") {
      this.store.updateTurnAttempt(attempt.attemptId, { status: "failed" });
      return;
    }

    this.llmRetryingSessions.add(session.localSessionId);
    this.store.updateRuntimeSession(session.localSessionId, {
      lastTurnId: event.turnId,
      lastTurnStatus: "failed",
    });
    this.store.audit(attempt.contextKey, "llm_turn_retry_started", {
      attemptId: attempt.attemptId,
      failedTurnId: event.turnId,
      retryNumber,
      maxRetries: 1,
      responseContinuation: true,
      error: event.message,
    });

    try {
      await this.outbound.onEvent({
        ...event,
        message: `${event.message}\n\n模型续接状态失效，正在恢复连接并继续（1/1）。`,
      });
    } catch (error) {
      this.logger.warn(
        { error, sessionId: session.localSessionId, turnId: event.turnId },
        "Failed to finalize the failed thinking card before an LLM retry.",
      );
    }

    const replyTarget = attempt.replyMessageId
      ? { messageId: attempt.replyMessageId, replyInThread: true as const }
      : undefined;
    try {
      const current = this.store.getSession(session.localSessionId) ?? session;
      const loaded = await this.loadSession(current, Boolean(this.store.getPendingProviderSettings(current.localSessionId)));
      const retryTurnId = await this.startTurn(
        loaded,
        "",
        replyTarget,
        undefined,
        {
          attemptId: attempt.attemptId,
          executionGeneration: attempt.executionGeneration,
          trigger: "response_continuation", parentSourceTurnId: event.turnId,
          messageId: attempt.messageId,
          displayPrompt: `恢复模型续接：${attempt.promptText}`,
          preserveAttemptOnFailure: true,
          responseContinuationTurnId: event.turnId,
        },
      );
      this.store.rebindPendingTurnMessages(session.localSessionId, event.turnId, retryTurnId);
    } catch (error) {
      const aborted = !this.responseContinuations.has(session.localSessionId);
      if (this.store.getTurnAttempt(attempt.attemptId)?.status === "unknown") return;
      this.store.updateTurnAttempt(attempt.attemptId, { status: aborted ? "cancelled" : "failed" });
      const latest = this.store.getSession(session.localSessionId);
      if (latest?.lastTurnId === event.turnId && latest.status !== "closed") {
        this.store.updateSession(session.localSessionId, { status: aborted ? "ready" : "failed" });
      }
      await this.finalizeTurnMessageReactions(event.turnId, aborted ? "cancelled" : "failed").catch((reactionError: unknown) => {
        this.logger.warn(
          { error: reactionError, sessionId: session.localSessionId, turnId: event.turnId },
          "Failed to finalize reactions after an LLM retry could not start.",
        );
      });
      this.logger.error(
        { error, sessionId: session.localSessionId, retryNumber },
        "Failed to start an automatic LLM turn retry.",
      );
      if (!aborted) {
        await this.outbound.sendText(attempt.contextKey,
          `模型续接恢复未能启动：${displayRuntimeError(runtimeErrorMessage(error))}。请发送消息继续。`);
      }
      await this.scheduleNextQueuedPrompt(session.localSessionId);
    } finally {
      this.llmRetryingSessions.delete(session.localSessionId);
      if (this.responseContinuations.get(session.localSessionId)?.turnId === event.turnId) {
        this.responseContinuations.delete(session.localSessionId);
      }
    }
  }

  private scheduleNextQueuedPrompt(sessionId: string): Promise<void> {
    const retryTimer = this.queuedPromptRetryTimers.get(sessionId);
    if (retryTimer) {
      clearTimeout(retryTimer);
      this.queuedPromptRetryTimers.delete(sessionId);
    }
    return this.serializeQueuedPromptStart(sessionId, () => this.startNextQueuedPromptIfIdle(sessionId));
  }

  private serializeQueuedPromptStart(sessionId: string, start: () => Promise<void>): Promise<void> {
    const previous = this.queuedPromptStarts.get(sessionId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(start);
    this.queuedPromptStarts.set(sessionId, next);
    return next.finally(() => {
      if (this.queuedPromptStarts.get(sessionId) === next) this.queuedPromptStarts.delete(sessionId);
    });
  }

  private scheduleQueuedPromptRetry(sessionId: string): void {
    if (this.store.getPendingProviderSettings(sessionId)?.error) return;
    if (this.queuedPromptRetryTimers.has(sessionId)) return;
    if (this.store.countQueuedPrompts(sessionId) === 0) return;
    const timer = setTimeout(() => {
      this.queuedPromptRetryTimers.delete(sessionId);
      void this.scheduleNextQueuedPrompt(sessionId).catch((error: unknown) => {
        this.logger.warn(
          { error, errorMessage: runtimeErrorMessage(error), sessionId },
          "Failed to retry queued prompt start.",
        );
        this.scheduleQueuedPromptRetry(sessionId);
      });
    }, QUEUED_PROMPT_RETRY_DELAY_MS);
    timer.unref?.();
    this.queuedPromptRetryTimers.set(sessionId, timer);
  }

  private async startNextQueuedPromptIfIdle(sessionId: string): Promise<void> {
    return this.settingsOperations.run(sessionId, () => this.startNextQueuedPromptIfIdleNow(sessionId));
  }

  private async startNextQueuedPromptIfIdleNow(sessionId: string): Promise<void> {
    const canClaimPrompt = (): boolean => {
      if (!this.acceptingInboundMessages || this.store.isPausedForRestart(sessionId)) return false;
      if (this.restartResumeTurns.size) {
        const pending = this.store.findIncompleteTurnAttemptForSession(sessionId);
        const turnId = pending?.turnId ?? pending?.recoveredFromTurnId;
        if (turnId && this.restartResumeTurns.has(turnId)) return false;
      }
      if (this.lifecycle?.canStartScheduledTasks?.() !== false) return true;
      const head = this.store.peekQueuedPrompt(sessionId);
      return !head || !this.store.schedules.getRun(head.promptId);
    };
    if (!canClaimPrompt()) return;
    const executionGeneration = this.store.executionGeneration(sessionId);
    if (this.planHandoffs.has(sessionId) || this.sessionResets.has(sessionId)) return;
    if (this.store.hasUnknownTurnAttemptForSession(sessionId)) return;
    if (this.store.hasCancellationRequestedForSession(sessionId)) return;
    if (this.store.countQueuedPrompts(sessionId) === 0) return;
    const baseRecord = this.store.getSession(sessionId);
    if (!baseRecord || baseRecord.status === "closed") return;
    let prompt: QueuedPromptRecord | undefined;
    let finishDispatch: (() => void) | undefined;
    let dispatchContextKey = baseRecord.contextKey;
    try {
      let loaded = await this.loadSession(baseRecord, Boolean(this.store.getPendingProviderSettings(sessionId)));
      const remoteActivity = await this.assertSessionTurnOwnership(loaded.record, loaded.runtime);
      if (needsFullSessionSynchronization(loaded.record, loaded.session, remoteActivity)) {
        loaded = { ...loaded, session: await loaded.runtime.synchronizeSession(sessionId) };
      }
      if (loaded.session.activeTurnId) return;

      await this.applyPendingProviderSettings(loaded);
      if (this.store.getPendingProviderSettings(sessionId) || !canClaimPrompt()) return;
      this.assertExecutionGeneration(sessionId, executionGeneration);
      prompt = this.store.takeNextQueuedPrompt(sessionId);
      if (!prompt) return;
      dispatchContextKey = prompt.contextKey;
      finishDispatch = this.store.trackQueuedPromptDispatch(prompt);
      const scheduledRun = this.store.schedules.getRun(prompt.promptId);
      const job = scheduledRun && this.store.schedules.require(scheduledRun.jobId);
      let workspaceRequestId = prompt.promptId.startsWith("workspace:") ? prompt.promptId.slice("workspace:".length) : undefined;
      const workspaceRouting = Boolean(workspaceRequestId || job?.creationFingerprint) || isWorkspaceContextKey(prompt.contextKey);
      if (workspaceRouting && scheduledRun) dispatchContextKey = this.workspaceSessionContextKey(baseRecord, prompt.contextKey);
      const record = this.store.getSessionForContext(sessionId, dispatchContextKey) ?? baseRecord;
      const replyTarget = dispatchContextKey === prompt.contextKey && prompt.replyMessageId
        ? { messageId: prompt.replyMessageId, replyInThread: true as const }
        : workspaceRouting ? this.controlSessionReplyTarget(baseRecord, dispatchContextKey) : undefined;
      loaded = { ...loaded, record };
      await this.refreshPromptQueueCards(sessionId, workspaceRouting);
      if (scheduledRun && job) {
        if (!this.store.schedules.canSubmit(scheduledRun.id)
          || this.lifecycle?.canStartScheduledTasks?.() === false) throw new Error("定时任务已取消、过期或服务已暂停派发。");
        if (job.attachments?.files.length || job.attachments?.quotes?.length || job.attachments?.skills?.length) workspaceRequestId = scheduledRun.id.slice("schedule_run_".length);
        this.assertScheduleTarget(job);
        let missingAttachment = false;
        try {
          const attachmentPaths = [...(job.attachments?.images ?? []), ...(job.attachments?.files.map(file => file.filePath) ?? [])];
          const available = await Promise.all(attachmentPaths.map(async file => (await fs.stat(file).catch(() => undefined))?.isFile()));
          missingAttachment = available.some(value => !value);
          if (missingAttachment) throw new Error("定时任务的附件已不可用。");
          await this.notifySchedule(job, scheduleDisplayPrompt(job, queuedPromptContent(prompt, job.attachments?.quotes).text), prompt.localImagePaths);
        } catch (error) {
          const reason = missingAttachment ? "定时任务的附件已不可用" : "原会话的 Prompt 发送失败";
          const currentJob = this.store.schedules.get(job.id);
          if (currentJob?.status === "enabled") {
            const paused = this.store.schedules.change(job.id, currentJob.revision, "pause");
            this.store.schedules.update({ ...paused, notice: `${reason}，计划已暂停。请修复后恢复。` });
          }
          this.store.schedules.finish(scheduledRun.id, "failed", missingAttachment ? `${reason}，未提交模型。` : "无法向原会话发送 Prompt，未提交模型。");
          this.store.updateTurnAttempt(scheduledRun.id, { status: "failed" });
          throw error;
        }
      }
      const turnId = await this.startTurnNow(
        loaded,
        prompt.text,
        replyTarget,
        prompt.localImagePaths,
        { messageId: prompt.messageId, displayPrompt: prompt.displayPrompt, executionGeneration,
          trigger: scheduledRun ? "schedule" : "queue", instructionId: prompt.promptId,
          workspaceRequestId,
          ...(scheduledRun ? { attemptId: prompt.promptId, scheduleRunId: prompt.promptId } : {}) },
      );
      if (prompt.messageId) await this.bindMessageReactionToTurn(prompt.messageId, sessionId, turnId);
    } catch (error) {
      if (error instanceof TurnStoppedBeforeSubmissionError) {
        if (prompt) {
          this.store.enqueuePrompt(prompt);
          const run = this.store.schedules.getRun(prompt.promptId);
          if (run) {
            this.store.schedules.saveRun({ ...run, status: "queued" });
            this.store.updateTurnAttempt(run.id, { status: "accepted", executionGeneration: this.store.executionGeneration(sessionId) });
          }
          await this.refreshPromptQueueCards(sessionId);
        }
        return;
      }
      if (prompt) {
        const run = this.store.schedules.getRun(prompt.promptId);
        if (run && ["dispatching", "submitting"].includes(run.status)) {
          this.store.schedules.finish(run.id, run.status === "submitting" ? "unknown" : "failed", runtimeErrorMessage(error));
        }
      }
      this.logger.warn(
        {
          error,
          errorMessage: runtimeErrorMessage(error),
          phase: prompt ? "start" : "preflight",
          sessionId,
        },
        "Failed to start queued prompt.",
      );
      if (!prompt) {
        this.scheduleQueuedPromptRetry(sessionId);
        return;
      }
      if (prompt.messageId) await this.finalizeStandaloneMessageReaction(prompt.messageId, "failed");
      await this.sendError(dispatchContextKey, error);
      if (this.store.countQueuedPrompts(sessionId) > 0) {
        queueMicrotask(() => void this.scheduleNextQueuedPrompt(sessionId));
      }
    } finally {
      finishDispatch?.();
    }
  }

  private parentTurnId(source: SessionRecord | undefined, turnId: string): string | undefined {
    const provenance = source && this.store.provenance.forTurn(turnId, source.localSessionId);
    if (provenance?.trigger === "recovery_continuation" && provenance.parentSourceTurnId !== turnId) {
      return provenance.parentSourceTurnId;
    }
    if (!source?.lastTurnId || source.lastTurnId === turnId) return undefined;
    if (source.lastTurnStatus === "completed") return source.lastTurnId;
    const snapshot = turnViewSnapshot(this.store.getTurnSnapshot(source.lastTurnId));
    if (snapshot?.status === "cancelled" || snapshot?.status === "failed") {
      if (this.store.hasWorkspaceImportedTurn(source.localSessionId, source.lastTurnId)) return source.lastTurnId;
      if (source.localSessionId.startsWith("app_")) {
        const origin = this.store.getTurnRuntimeOrigin(source.lastTurnId);
        if (origin?.agentName === source.agentName && origin.remoteSessionId === source.remoteSessionId) return source.lastTurnId;
      }
    }
    return snapshot?.status === "completed"
      ? source.lastTurnId
      : this.store.findLatestCompletedTurnId(source.localSessionId, source.contextKey);
  }

  private async finalizeStandaloneMessageReaction(
    messageId: string,
    status: "completed" | "failed" | "cancelled",
  ): Promise<void> {
    for (const relatedMessageId of this.takeRelatedReactionMessageIds(messageId)) {
      const reaction = this.store.claimMessageReaction(relatedMessageId);
      if (reaction) await this.replaceMessageReaction(reaction, status);
    }
  }

  private async bindMessageReactionToTurn(messageId: string, sessionId: string, turnId: string): Promise<void> {
    for (const relatedMessageId of this.takeRelatedReactionMessageIds(messageId)) {
      this.store.bindMessageToTurn(relatedMessageId, sessionId, turnId);
      this.store.bindMessageReaction(relatedMessageId, sessionId, turnId);
    }
    const session = this.store.getSession(sessionId);
    if (session?.lastTurnId !== turnId) return;
    if (session.lastTurnStatus === "completed" || session.lastTurnStatus === "failed" || session.lastTurnStatus === "cancelled") {
      await this.finalizeTurnMessageReactions(turnId, session.lastTurnStatus);
    }
  }

  private registerPendingReference(message: IncomingMessage): PendingMessageReference {
    let resolveAttachment!: (message: IncomingMessage | undefined) => void;
    const attachmentPromise = new Promise<IncomingMessage | undefined>((resolve) => {
      resolveAttachment = resolve;
    });
    const pending = {
      contextKey: message.contextKey,
      userId: message.userId,
      attachmentPromise,
      resolveAttachment,
    };
    this.pendingMessageReferences.set(message.messageId, pending);
    return pending;
  }

  private reserveReferenceInstruction(message: IncomingMessage): MessageReferenceReservation | undefined {
    const parentMessageId = quotedMessageId(message);
    if (!parentMessageId || isCommandMessage(message)) return undefined;
    const pending = this.pendingMessageReferences.get(parentMessageId);
    if (!pending || pending.contextKey !== message.contextKey
      || pending.userId !== message.userId || pending.attachmentMessageId) return undefined;
    pending.attachmentMessageId = message.messageId;
    return { sourceMessageId: parentMessageId, pending };
  }

  private completeReferenceInstruction(
    message: IncomingMessage,
    reservation: MessageReferenceReservation,
  ): boolean {
    const parentMessageId = quotedMessageId(message);
    if (!parentMessageId || reservation.sourceMessageId !== parentMessageId) return false;
    if (this.pendingMessageReferences.get(parentMessageId) !== reservation.pending) return false;
    if (reservation.pending.attachmentMessageId !== message.messageId) return false;
    const source = this.inboundInFlight.get(parentMessageId);
    const instruction = this.inboundInFlight.get(message.messageId);
    if (!source || !instruction) return false;
    // The source handler continues the work, but only the newer instruction may be recovered.
    this.store.inboundMessages.coalesce(parentMessageId, message.messageId);
    source.receiptId = message.messageId;
    instruction.receiptId = undefined;
    reservation.pending.resolveAttachment(message);
    return true;
  }

  private async waitForReferenceInstruction(
    messageId: string,
    pending: PendingMessageReference,
  ): Promise<IncomingMessage | undefined> {
    const expire = (): void => {
      // Arrival reserves the pair before acknowledgement. A slow Reaction must not split it.
      if (pending.attachmentMessageId) return;
      if (this.pendingMessageReferences.get(messageId) === pending) this.pendingMessageReferences.delete(messageId);
      pending.resolveAttachment(undefined);
    };
    const timer = this.referenceInstructionWindowMs > 0 ? setTimeout(expire, this.referenceInstructionWindowMs) : undefined;
    if (timer) timer.unref?.();
    else expire();
    try {
      return await pending.attachmentPromise;
    } finally {
      if (timer) clearTimeout(timer);
      if (this.pendingMessageReferences.get(messageId) === pending) {
        this.pendingMessageReferences.delete(messageId);
      }
    }
  }

  private async resolveReferencedMessage(
    contextKey: string,
    messageId: string,
  ): Promise<ReferencedMessageContent> {
    const local = this.store.findAgentBotTurnMessageById(messageId);
    if (local) {
      const snapshot = turnViewSnapshot(this.store.getTurnSnapshot(local.turnId));
      const text = snapshot ? renderLocalTurnReference(snapshot, local.messageKind) : undefined;
      if (text) {
        return {
          text,
          messageType: local.messageKind === "final" ? "agent_bot_reply" : "agent_bot_progress",
          images: [],
          files: [],
        };
      }
    }
    return this.outbound.readReferencedMessage(contextKey, messageId);
  }

  private takeRelatedReactionMessageIds(messageId: string): string[] {
    const related = this.relatedReactionMessageIds.get(messageId) ?? [];
    this.relatedReactionMessageIds.delete(messageId);
    return [...new Set([messageId, ...related])];
  }

  private async finalizeTurnMessageReactions(
    turnId: string,
    status: "completed" | "failed" | "cancelled",
  ): Promise<void> {
    for (const reaction of this.store.claimMessageReactionsForTurn(turnId)) {
      await this.replaceMessageReaction(reaction, status);
    }
  }

  private async replaceMessageReaction(
    reaction: MessageReactionRecord,
    status: Exclude<MessageReactionStatus, "pending" | "updating">,
  ): Promise<void> {
    const emojiType = status === "completed"
      ? MESSAGE_COMPLETED_REACTION
      : status === "cancelled"
        ? MESSAGE_CANCELLED_REACTION
        : MESSAGE_FAILED_REACTION;
    try {
      const replacementId = await this.outbound.addReaction(reaction.contextKey, reaction.messageId, emojiType);
      if (!replacementId) throw new Error("Feishu did not return the replacement reaction ID.");
      try {
        await this.outbound.deleteReaction(reaction.contextKey, reaction.messageId, reaction.reactionId);
      } catch (error) {
        this.logger.warn(
          { error, messageId: reaction.messageId, reactionId: reaction.reactionId },
          "Added the terminal reaction but failed to remove the previous reaction.",
        );
      }
      this.store.finishMessageReaction(reaction.messageId, replacementId, emojiType, status);
    } catch (error) {
      this.store.releaseMessageReaction(reaction.messageId);
      this.logger.warn(
        { error, messageId: reaction.messageId, status },
        "Failed to update the Feishu message reaction for a completed task state.",
      );
    }
  }

  private async cancel(contextKey: string): Promise<void> {
    const record = this.requireCurrentSession(contextKey);
    await this.cancelSession(record);
  }

  private async cancelSession(record: SessionRecord): Promise<void> {
    this.store.requestSessionExecutionStop(record.localSessionId);
    const stopGeneration = this.store.executionGeneration(record.localSessionId);
    this.responseContinuations.get(record.localSessionId)?.abort.abort();
    this.responseContinuations.delete(record.localSessionId);
    this.planHandoffs.delete(record.localSessionId);
    await this.outbound.sendText(record.contextKey, STOP_TASK_STARTED_MESSAGE).catch((error: unknown) => {
      this.logger.warn({ error, sessionId: record.localSessionId }, "Failed to deliver the stop acknowledgement; still sending interrupt.");
    });
    const runtime = this.runtimes.forAgent(record.agentName);
    if (runtime.kind === "codex" && record.remoteSessionId && runtime.interruptRemoteTurn) {
      if (runtime.getGoal && runtime.setGoal) {
        try {
          if (!runtime.getSession(record.localSessionId)) await this.loadSession(record);
          const goal = await runtime.getGoal(record.localSessionId);
          if (goal?.status === "active") await runtime.setGoal(record.localSessionId, { status: "paused" });
        } catch (error) {
          if (error instanceof CodexVersionError) throw error;
          this.logger.warn(
            { error, sessionId: record.localSessionId },
            "Failed to pause the active Agent goal before interrupting its turn.",
          );
        }
      }
      let turnId = runtime.getSession(record.localSessionId)?.activeTurnId;
      if (runtime.readRemoteSession) {
        try {
          const remote = await runtime.readRemoteSession(record.remoteSessionId);
          turnId = remote.status === "active" || remote.lastTurnStatus === "inProgress"
            ? remote.lastTurnId
            : undefined;
        } catch (error) {
          if (error instanceof CodexVersionError) throw error;
          this.logger.warn(
            { error, sessionId: record.localSessionId, remoteSessionId: record.remoteSessionId },
            "Failed to inspect the current App Server turn before interrupting; using the locally tracked turn.",
          );
        }
      }
      if (!turnId) {
        this.finishUnsubmittedStops(record.localSessionId);
        await this.outbound.sendText(record.contextKey, "当前没有正在执行的任务。");
        return;
      }
      const latestAttempt = this.store.findIncompleteTurnAttemptByTurnId(turnId);
      if (latestAttempt && latestAttempt.executionGeneration >= stopGeneration) return;
      this.store.requestTurnAttemptCancellation(turnId);
      if (runtime.getSession(record.localSessionId)?.activeTurnId === turnId) {
        await runtime.interruptRemoteTurn(record.remoteSessionId, turnId, { sessionId: record.localSessionId, userStop: true });
      } else {
        await runtime.interruptRemoteTurn(record.remoteSessionId, turnId);
      }
      this.store.audit(record.contextKey, "turn_interrupt_sent", {
        localSessionId: record.localSessionId,
        remoteSessionId: record.remoteSessionId,
        turnId,
      });
      await this.outbound.sendText(record.contextKey, TURN_STOP_REQUESTED_MESSAGE);
      return;
    }

    const loaded = await this.loadSession(record);
    const turnId = loaded.session.activeTurnId;
    if (!turnId) {
      this.finishUnsubmittedStops(record.localSessionId);
      await this.outbound.sendText(record.contextKey, "当前没有正在执行的任务。");
      return;
    }
    const latestAttempt = this.store.findIncompleteTurnAttemptByTurnId(turnId);
    if (latestAttempt && latestAttempt.executionGeneration >= stopGeneration) return;
    this.store.requestTurnAttemptCancellation(turnId);
    try {
      await loaded.runtime.cancelTurn(record.localSessionId, turnId);
    } catch (error) {
      // Keep the durable stop intent even when the interrupt response is lost.
      throw error;
    }
  }

  private finishUnsubmittedStops(sessionId: string): void {
    for (const attempt of this.store.listCancellationRequestedTurnAttempts()) {
      if (attempt.localSessionId === sessionId && attempt.submissionState === "not_submitted") {
        this.store.updateTurnAttempt(attempt.attemptId, { status: "cancelled" });
      }
    }
  }

  private async resetCurrentSessionToTurn(
    contextKey: string,
    sessionId: string,
    turnId: string,
  ): Promise<void> {
    if (!sessionId || !turnId) throw new Error("无效的 Reset 请求。请使用最新的思考卡片重试。");
    await this.runSessionReset(sessionId, async () => {
      await this.outbound.sendText(contextKey, TURN_RESET_STARTED_MESSAGE);
      await this.performCurrentSessionReset(contextKey, sessionId, turnId);
    });
  }

  private async runSessionReset(sessionId: string, operation: () => Promise<void>, cancelContinuation = true): Promise<void> {
    if (cancelContinuation) {
      this.responseContinuations.get(sessionId)?.abort.abort();
      this.responseContinuations.delete(sessionId);
      this.planHandoffs.delete(sessionId);
    }
    const previous = this.sessionResets.get(sessionId) ?? Promise.resolve();
    const reset = previous.catch(() => undefined).then(operation);
    this.sessionResets.set(sessionId, reset);
    try {
      await reset;
    } finally {
      if (this.sessionResets.get(sessionId) === reset) this.sessionResets.delete(sessionId);
    }
  }

  private async waitForCurrentSessionReset(contextKey: string): Promise<void> {
    const sessionId = this.currentSession(contextKey)?.localSessionId;
    if (!sessionId) return;

    let reset = this.sessionResets.get(sessionId);
    while (reset) {
      await reset.catch(() => undefined);
      const next = this.sessionResets.get(sessionId);
      if (!next || next === reset) return;
      reset = next;
    }
  }

  private async resetFromHistoryCard(
    contextKey: string,
    sessionId: string,
    turnId: string,
    updateMessageId: string,
    page: number,
  ): Promise<void> {
    if (!sessionId || !turnId) throw new Error("无效的 Reset 请求。请使用最新的历史轮次卡片重试。");
    const existingTurnId = this.resetHistoryOperations.get(sessionId);
    if (existingTurnId) {
      await this.openResetHistory(contextKey, { expectedSessionId: sessionId, updateMessageId, page });
      throw new Error("当前已有 Reset 正在执行，请稍候。");
    }

    this.resetHistoryOperations.set(sessionId, turnId);
    try {
      await this.runSessionReset(sessionId, async () => {
        await this.outbound.sendText(contextKey, TURN_RESET_STARTED_MESSAGE);
        await this.openResetHistory(contextKey, { expectedSessionId: sessionId, updateMessageId, page });
        await this.performCurrentSessionReset(contextKey, sessionId, turnId);
      });
    } catch (error) {
      if (this.resetHistoryOperations.get(sessionId) === turnId) {
        this.resetHistoryOperations.delete(sessionId);
      }
      try {
        await this.openResetHistory(contextKey, { expectedSessionId: sessionId, updateMessageId, page });
      } catch (refreshError) {
        this.logger.warn(
          { error: refreshError, contextKey, sessionId, turnId, updateMessageId },
          "Failed to restore the Turns card after Reset failed.",
        );
      }
      throw error;
    }

    if (this.resetHistoryOperations.get(sessionId) === turnId) {
      this.resetHistoryOperations.delete(sessionId);
    }
    await this.openResetHistory(contextKey, { expectedSessionId: sessionId, updateMessageId, page });
  }

  private async performCurrentSessionReset(
    contextKey: string,
    sessionId: string,
    turnId: string,
  ): Promise<void> {
    const current = this.requireCurrentSession(contextKey);
    if (current.localSessionId !== sessionId) {
      throw new Error("这张思考卡片不属于当前任务。请先切换回对应任务，再点击 Reset。");
    }
    await this.performSessionReset(contextKey, current, turnId, true);
  }

  private async stopForPromptEdit(current: SessionRecord, runtime: AgentRuntime,
    { head, generation }: { head: string; generation: number }): Promise<SessionRecord> {
    const id = current.localSessionId;
    if (current.lastTurnId !== head || runtime.getSession(id)?.remoteSessionId !== current.remoteSessionId
      || await this.controlStopTask(id, head, "edit") !== "accepted") {
      throw new TurnNotSubmittedError("当前轮次已变化，未停止任务。请刷新后重新编辑。");
    }
    // An interrupt acknowledgement is not a terminal event. Keep the reset lock until both sides agree.
    const deadline = Date.now() + 10_000;
    do {
      const latest = this.requireControlSession(id);
      const active = runtime.getSession(id)?.activeTurnId;
      if (latest.lastTurnId !== head || latest.remoteSessionId !== current.remoteSessionId
        || (active && active !== head) || this.store.executionGeneration(id) !== generation) {
        throw new TurnNotSubmittedError("任务状态已变化，未重置或重发。");
      }
      if (latest.lastTurnStatus === "unknown") break;
      if (!active && latest.status !== "running" && isTerminalTurnStatus(latest.lastTurnStatus ?? "")
        && !this.store.hasCancellationRequestedForSession(id) && this.store.workspaceTurnHead(latest) === head) return latest;
      await delay(50);
    } while (Date.now() < deadline && !this.recoveryClosed);
    throw new TurnNotSubmittedError("无法确认当前轮次已停止，未重置或重发。请刷新后重试。");
  }

  private async performSessionReset(
    contextKey: string,
    current: SessionRecord,
    turnId: string | null,
    announce: boolean,
    edit?: { requestId: string; turn: string; interrupt?: { head: string; generation: number } },
  ): Promise<void> {
    const workspaceEditRequest = edit?.requestId;
    if (!current.remoteSessionId || !this.isCodexSession(current)) {
      throw new Error("当前任务不是可 Reset 的 App Server 任务。");
    }

    const snapshot = turnId ? this.store.getTurnPromptSummary(turnId) : undefined;
    if (turnId && (!snapshot?.status || (workspaceEditRequest ? !isTerminalTurnStatus(snapshot.status) : snapshot.status !== "completed"))) {
      throw new Error(workspaceEditRequest ? "上一轮尚未结束，无法从该轮之后重发。" : "只能将当前任务 Reset 到已成功完成的轮次。");
    }
    // Shared turns imported by Workspace can precede a cancelled turn in the completed-only graph.
    if (turnId && !workspaceEditRequest && !this.store.hasTaskHistoryTurn(current.localSessionId, turnId)) {
      throw new Error("该轮次不属于当前任务的历史，无法 Reset。");
    }
    if (turnId && current.lastTurnId === turnId && current.lastTurnStatus === "completed") {
      if (announce) await this.outbound.sendText(contextKey, "当前任务已经处于本轮完成后的对话状态，无需 Reset。");
      return;
    }

    const runtime = this.runtimes.forAgent(current.agentName);
    if (runtime.kind !== "codex" || (!runtime.revertSession && !runtime.forkSession)) {
      throw new Error("当前 App Server Agent 不支持 Reset。");
    }
    const origin = turnId ? this.store.getTurnRuntimeOrigin(turnId) : undefined;
    if (origin && origin.agentName !== current.agentName) {
      throw new Error("这张思考卡片与当前任务不匹配，已拒绝 Reset。");
    }
    const previousRemoteSessionId = current.remoteSessionId;
    if (edit?.interrupt) current = await this.stopForPromptEdit(current, runtime, edit.interrupt);
    const loaded = await this.loadSession(current);
    const activity = await this.assertSessionTurnOwnership(current, runtime);
    const active = activity?.active
      ?? Boolean(loaded.session.activeTurnId || current.status === "running" || current.lastTurnStatus === "running");
    if (active) {
      throw new Error("当前任务仍在执行。请等待任务完成或先停止任务，再点击 Reset。");
    }

    const sourceRemoteSessionId = origin?.remoteSessionId ?? previousRemoteSessionId;
    const execution = {
      localSessionId: current.localSessionId,
      agentName: current.agentName,
      cwd: current.cwd,
      ...taskWorkspaceRoots(this.store, current),
      title: current.title,
      modelProvider: current.modelProvider,
      model: current.model,
      modelBackendVariant: current.modelBackendVariant,
      reasoningEffort: current.reasoningEffort,
      permissionMode: current.permissionMode ?? "auto" as const,
    };
    let reset: RuntimeSession | undefined;
    if (runtime.revertSession) {
      const expectedHeadTurnId = current.lastTurnId ?? this.store.workspaceTurnHead(current);
      if (!expectedHeadTurnId) throw new Error("无法确认当前对话的最后一轮，请刷新后再 Reset。");
      // An inherited turn can belong to a different task. Never revert its source thread.
      reset = await runtime.revertSession({
        localSessionId: current.localSessionId, remoteSessionId: previousRemoteSessionId, lastTurnId: turnId, expectedHeadTurnId,
        editingTurnId: edit?.turn,
      });
    }
    if (!reset) {
      if (!runtime.forkSession) throw new Error("当前 App Server Agent 不支持 Reset。");
      reset = turnId ? await runtime.forkSession({ ...execution, remoteSessionId: sourceRemoteSessionId, lastTurnId: turnId })
        : await runtime.createSession(execution);
    }
    this.store.recordSessionReset(current.localSessionId, contextKey, reset, {
      previousRemoteSessionId, sourceRemoteSessionId, resetTurnId: turnId, resetTurnStatus: snapshot?.status, workspaceEditRequest,
    });
    this.remoteTurnHistoryRefreshes.delete(current.localSessionId);
    this.settingsOnlySessions.delete(current.localSessionId);
    this.outbound.registerSession(
      current.localSessionId,
      contextKey,
      reset.title ?? current.title,
      current.cwd,
      this.agentLabel(current.agentName),
      reset.model ?? current.model,
      reset.modelProvider ?? current.modelProvider,
      reset.reasoningEffort ?? current.reasoningEffort,
    );
    if (announce && snapshot) {
      const targetSummary = truncateText(
        (snapshot.prompt ?? snapshot.taskTitle ?? "未记录对话内容").replace(/\s+/g, " ").trim(),
        100,
      ) || "未记录对话内容";
      const targetTime = snapshot.completedAt ?? snapshot.startedAt;
      await this.outbound.sendText(
        contextKey,
        [
          "已将当前任务重置到：",
          targetSummary,
          `完成时间：${targetTime === undefined ? "未知" : formatResetTurnTime(targetTime)}`,
          `Turn ID：${turnId}`,
          "后续对话将从该轮完成后的状态继续；本地文件没有回退。",
        ].join("\n"),
      );
    }
  }

  private async resolveApproval(action: CardAction): Promise<void> {
    const sessionId = String(action.value.sessionId ?? "");
    const requestId = String(action.value.requestId ?? "");
    const decision = String(action.value.decision ?? "") as ApprovalDecision;
    if (!(["accept", "acceptForSession", "decline", "cancel"] as string[]).includes(decision)) {
      throw new Error("无效的确认选项。");
    }
    const task = this.requireSession(action.contextKey, sessionId);
    await this.controlResolveApproval(sessionId, String(action.value.turnId ?? task.lastTurnId ?? ""), requestId, decision);
  }

  controlResolveApproval(sessionId: string, turnId: string, requestId: string, decision: ApprovalDecision): Promise<void> {
    return this.approvals.resolve(sessionId, turnId, requestId, decision);
  }

  private async openExecutionSettings(
    contextKey: string,
    activeTab: ExecutionSettingsTab,
    options: ExecutionSettingsCardOptions = {},
  ): Promise<void> {
    const record = options.sessionId
      ? this.requireSession(contextKey, options.sessionId)
      : this.currentSession(contextKey);
    if (!record) return this.openExecutionSettingsNow(contextKey, activeTab, options);
    return this.settingsOperations.run(record.localSessionId, () => this.openExecutionSettingsNow(
      contextKey, activeTab, { ...options, sessionId: record.localSessionId },
    ));
  }

  private async openExecutionSettingsNow(
    contextKey: string,
    activeTab: ExecutionSettingsTab,
    options: ExecutionSettingsCardOptions = {},
  ): Promise<void> {
    const context = this.store.getOrCreateUserContext(contextKey, this.config.defaults.agent!);
    const record = options.sessionId
      ? this.requireSession(contextKey, options.sessionId)
      : this.currentSession(contextKey);
    if (!record && activeTab !== "agent") this.requireCurrentSession(contextKey);
    const agents = Object.entries(this.config.agents).map(([name, agent]) => ({
      name,
      title: agent.title,
    }));

    let runtimeSettings: Omit<Parameters<CardRenderer["renderExecutionSettings"]>[0],
      "sessionId" | "contextKey" | "activeTab" | "currentAgent" | "taskAgent" | "agents" | "runtimeSettingsAvailable" | "notice"> = {
        currentPermissionMode: "auto",
        providers: [],
        providerSupported: false,
        models: [],
        reasoningOptions: [],
      };
    if (record) {
      const loaded = await this.loadSession(record, true);
      const pending = this.store.getPendingProviderSettings(record.localSessionId);
      const selected = pending?.settings ?? loaded.session;
      if (pending && options.updateMessageId) {
        this.store.savePendingProviderSettings({
          ...pending, contextKey, messageId: options.updateMessageId, replyMessageId: options.updateMessageId, activeTab,
        });
      }
      const providerSupported = loaded.runtime.kind === "codex" && Boolean(loaded.runtime.listModelProviders);
      const providers = providerSupported ? await this.modelProviderOptions(loaded) : [];
      const currentProvider = selected.modelProvider ?? providers.find((provider) => provider.isDefault)?.id;
      const { models, warning } = await this.modelOptions(loaded.runtime, currentProvider, selected.model, loaded.record.localSessionId);
      const currentModel = models.find((model) => model.id === selected.model)
        ?? models.find((model) => model.isDefault)
        ?? models[0];
      const currentEffort = currentModel?.supportedReasoningEfforts.some(
        (option) => option.value === selected.reasoningEffort,
      )
        ? selected.reasoningEffort
        : currentModel?.defaultReasoningEffort ?? selected.reasoningEffort;
      runtimeSettings = {
        pendingNotice: pending ? this.pendingProviderNotice(pending) : undefined,
        pendingFailed: Boolean(pending?.error),
        currentProvider,
        currentModel: pending?.settings.model ?? currentModel?.id ?? selected.model,
        currentEffort,
        currentPermissionMode: selected.permissionMode,
        providers,
        providerSupported,
        models,
        warning,
        reasoningOptions: currentModel ? modelWithContext(currentModel, selected.modelBackendVariant).supportedReasoningEfforts : [],
      };
    }
    const card = this.cardRenderer.renderExecutionSettings({
      ...(record ? { sessionId: record.localSessionId, taskAgent: record.agentName } : {}),
      contextKey,
      activeTab,
      currentAgent: context.defaultAgent,
      agents,
      runtimeSettingsAvailable: Boolean(record),
      ...runtimeSettings,
      modelPage: options.expectedProvider !== undefined && options.expectedProvider !== (runtimeSettings.currentProvider ?? "")
        ? undefined : options.modelPage,
      notice: options.notice,
      warning: [runtimeSettings.warning, options.warning].filter(Boolean).join("\n") || undefined,
    });
    if (options.updateMessageId) {
      await this.outbound.updateInteractiveCard(contextKey, options.updateMessageId, card);
    } else {
      await this.outbound.sendInteractiveCard(contextKey, card);
    }
  }

  private async openAgentSettings(contextKey: string): Promise<void> {
    const current = this.store.getOrCreateUserContext(contextKey, this.config.defaults.agent!).defaultAgent;
    if (Object.keys(this.config.agents).length <= 1) {
      await this.outbound.sendText(contextKey, `当前 Agent：${current}\n当前没有其他 Agent 可以切换。`);
      return;
    }
    await this.openExecutionSettings(contextKey, "agent");
  }

  private async selectProvider(contextKey: string, modelProvider: string, options: ModelCardOptions = {}): Promise<void> {
    const record = options.sessionId ? this.requireSession(contextKey, options.sessionId) : this.requireCurrentSession(contextKey);
    return this.settingsOperations.run(record.localSessionId, () => this.selectProviderNow(contextKey, modelProvider, { ...options, sessionId: record.localSessionId }));
  }

  private async selectProviderNow(
    contextKey: string,
    modelProvider: string,
    options: ModelCardOptions = {},
  ): Promise<void> {
    const record = options.sessionId
      ? this.requireSession(contextKey, options.sessionId)
      : this.requireCurrentSession(contextKey);
    const loaded = await this.loadSession(record, true);
    const selected = this.store.getPendingProviderSettings(record.localSessionId)?.settings ?? loaded.session;
    await this.assertModelProvider(loaded, modelProvider);
    const models = await this.sessionModels(loaded, modelProvider, selected.model);
    const choice = options.selection;
    const model = choice ? models.find(item => item.id === choice.model) : selectProviderModel(models, selected.model);
    if (!model) throw new Error("当前运行时没有可用于 Provider 切换的模型。");
    const effort = choice?.thinking ?? selectProviderReasoningEffort(modelWithContext(model, choice?.context), selected.reasoningEffort);
    await this.applyProviderSettingsNow(contextKey, {
      provider: modelProvider,
      model: model.id,
      effort,
      mode: selected.permissionMode,
    }, options);
  }

  private async openProviderSelector(
    contextKey: string,
    options: ExecutionSettingsCardOptions = {},
  ): Promise<void> {
    await this.openExecutionSettings(contextKey, "provider", options);
  }

  private async openProviderModelSelector(
    contextKey: string,
    modelProvider: string,
    permissionMode: PermissionMode,
    sessionId: string,
    updateMessageId: string,
    modelPage?: number,
  ): Promise<void> {
    const loaded = await this.loadSession(this.requireSession(contextKey, sessionId), true);
    await this.assertModelProvider(loaded, modelProvider);
    const { models, warning } = await this.modelOptions(loaded.runtime, modelProvider, loaded.session.model, loaded.record.localSessionId);
    const card = this.cardRenderer.renderModelSelector({
      sessionId,
      contextKey,
      currentModel: selectProviderModel(models, loaded.session.model)?.id,
      modelPage,
      reasoningEffort: loaded.session.reasoningEffort,
      models,
      warning,
      modelProvider,
      permissionMode,
      unifiedSettings: true,
    });
    await this.outbound.updateInteractiveCard(contextKey, updateMessageId, card);
  }

  private async openProviderReasoningSelector(
    contextKey: string,
    modelProvider: string,
    model: string,
    permissionMode: PermissionMode,
    sessionId: string,
    updateMessageId: string,
  ): Promise<void> {
    const loaded = await this.loadSession(this.requireSession(contextKey, sessionId), true);
    await this.assertModelProvider(loaded, modelProvider);
    const { models, warning } = await this.modelOptions(loaded.runtime, modelProvider, model, loaded.record.localSessionId);
    const selected = models.find((candidate) => candidate.id === model);
    if (!selected) throw new Error(`未知模型：${model}`);
    const options = selected.supportedReasoningEfforts.length > 0
      ? selected.supportedReasoningEfforts
      : [{ value: selectProviderReasoningEffort(selected, loaded.session.reasoningEffort) }];
    const currentEffort = options.some(
      (option) => option.value === loaded.session.reasoningEffort,
    )
      ? loaded.session.reasoningEffort
      : selected.defaultReasoningEffort ?? options[0]?.value;
    const card = this.cardRenderer.renderReasoningSelector({
      sessionId,
      contextKey,
      modelProvider,
      model,
      currentEffort,
      options,
      warning,
      permissionMode,
      unifiedSettings: true,
    });
    await this.outbound.updateInteractiveCard(contextKey, updateMessageId, card);
  }

  private async openProviderPermissionSelector(
    contextKey: string,
    modelProvider: string,
    model: string,
    effort: string,
    permissionMode: PermissionMode,
    sessionId: string,
    updateMessageId: string,
  ): Promise<void> {
    const loaded = await this.loadSession(this.requireSession(contextKey, sessionId), true);
    await this.assertProviderModelSettings(loaded, modelProvider, model, effort);
    await this.outbound.updateInteractiveCard(
      contextKey,
      updateMessageId,
      this.cardRenderer.renderPermissionSelector({
        sessionId,
        contextKey,
        modelProvider,
        model,
        reasoningEffort: effort,
        currentMode: permissionMode,
      }),
    );
  }

  private async applyProviderSettings(contextKey: string, settings: { provider: string; model: string; effort: string; mode: PermissionMode }, options: ModelCardOptions = {}, announceStart = true): Promise<void> {
    const record = options.sessionId ? this.requireSession(contextKey, options.sessionId) : this.requireCurrentSession(contextKey);
    return this.settingsOperations.run(record.localSessionId, () => this.applyProviderSettingsNow(contextKey, settings, { ...options, sessionId: record.localSessionId }, announceStart));
  }

  private async applyProviderSettingsNow(
    contextKey: string,
    settings: { provider: string; model: string; effort: string; mode: PermissionMode },
    options: ModelCardOptions = {},
    announceStart = true,
  ): Promise<void> {
    const record = options.sessionId
      ? this.requireSession(contextKey, options.sessionId)
      : this.requireCurrentSession(contextKey);
    const loaded = await this.loadSession(record, true);
    const variant = options.selection?.context;
    const warning = await this.assertProviderModelSettings(loaded, settings.provider, settings.model, settings.effort, variant);
    const next: RuntimeExecutionSettings = {
      modelProvider: settings.provider, model: settings.model,
      ...(variant ? { modelBackendVariant: variant } : {}),
      reasoningEffort: settings.effort, permissionMode: settings.mode,
    };
    await this.reconcilePreparedSettingsSession(loaded);
    if (loaded.session.activeTurnId || this.store.getPendingProviderSettings(record.localSessionId)) {
      await this.savePendingProviderSelection(loaded, next, contextKey, options, "provider");
      return;
    }
    if (announceStart && !options.quiet) await this.outbound.sendText(contextKey, `正在切换到 Provider ${settings.provider}，请稍后。`);
    const previous = { ...loaded.session };
    let session: RuntimeSession;
    try {
      session = await this.changeProviderSettings(loaded, next);
    } catch (error) {
      if (!this.providerSettingsRestored(loaded, previous, error)) {
        this.store.savePendingProviderSettings({
          localSessionId: record.localSessionId, contextKey, settings: next, activeTab: "provider",
          messageId: options.updateMessageId,
          replyMessageId: options.updateMessageId ?? this.controlSessionReplyTarget(record)?.messageId,
          error: runtimeErrorMessage(error),
        });
        if (options.updateMessageId) {
          await this.openExecutionSettingsNow(contextKey, "provider", options).catch((presentationError: unknown) => {
            this.logger.warn({ error: presentationError, sessionId: record.localSessionId }, "Failed to refresh rejected Provider selection.");
          });
        }
      }
      throw error;
    }
    const notice = [
      `Provider 已切换为 ${cardCode(session.modelProvider ?? settings.provider)}`,
      `模型 ${cardCode(session.model ?? settings.model)}`,
      `思考强度 ${cardCode(session.reasoningEffort ?? settings.effort)}`,
      `权限 ${cardCode(session.permissionMode)}`,
      "只影响当前任务，从下一次请求生效。",
    ].join("，");
    if (options.updateMessageId) {
      await this.openExecutionSettingsNow(contextKey, "provider", {
        sessionId: loaded.record.localSessionId,
        updateMessageId: options.updateMessageId,
        notice,
      });
    } else if (!options.quiet) {
      await this.outbound.sendText(contextKey, [notice.replaceAll("`", ""), warning].filter(Boolean).join("\n"));
    }
  }

  private async changeProviderSettings(loaded: LoadedSession, settings: RuntimeExecutionSettings): Promise<RuntimeSession> {
    return this.sessionHydrationOperations.run(loaded.record.localSessionId, () => this.changeProviderSettingsNow(loaded, settings));
  }

  private async changeProviderSettingsNow(loaded: LoadedSession, settings: RuntimeExecutionSettings): Promise<RuntimeSession> {
    if (!loaded.runtime.setExecutionSettings) throw new Error("当前运行时不支持 Provider 设置。");
    loaded.session = loaded.runtime.getSession(loaded.record.localSessionId) ?? loaded.session;
    const remoteSessionId = loaded.session.remoteSessionId;
    const persist = async (candidate: RuntimeSession, replacement?: RuntimeSettingsReplacement): Promise<void> => {
      if (candidate.remoteSessionId !== remoteSessionId) {
        const saved = this.store.getSession(loaded.record.localSessionId);
        if (replacement?.emptyRemoteSessionId !== remoteSessionId || !saved || saved.remoteSessionId !== remoteSessionId
          || saved.status === "closed" || saved.status === "running" || saved.lastTurnId || loaded.session.activeTurnId || candidate.activeTurnId
          || candidate.localSessionId !== saved.localSessionId || !candidate.remoteSessionId
          || candidate.agentName !== saved.agentName || candidate.cwd !== saved.cwd || candidate.runtimeKind !== loaded.session.runtimeKind
          || this.store.hasTurnAttemptsForSession(saved.localSessionId) || this.store.getForkHistorySource(saved.localSessionId)) {
          throw new Error("设置切换返回了不同的任务 ID，未保存设置；仅允许已验证的空会话更换底层任务。");
        }
      }
      assertProviderSettingsApplied(candidate, settings);
      this.store.updateRuntimeSession(loaded.record.localSessionId, {
        remoteSessionId: candidate.remoteSessionId,
        modelProvider: candidate.modelProvider,
        model: candidate.model,
        modelBackendVariant: candidate.modelBackendVariant ?? null,
        reasoningEffort: candidate.reasoningEffort,
        permissionMode: candidate.permissionMode,
      });
    };
    const session = await loaded.runtime.setExecutionSettings(loaded.record.localSessionId, settings, persist);
    loaded.record = this.store.getSession(loaded.record.localSessionId) ?? loaded.record;
    this.settingsOnlySessions.delete(loaded.record.localSessionId);
    this.outbound.updateSessionModel(loaded.record.localSessionId, session.model, session.modelProvider, session.reasoningEffort);
    return session;
  }

  private async reconcilePreparedSettingsSession(loaded: LoadedSession): Promise<void> {
    if (!this.settingsOnlySessions.has(loaded.record.localSessionId) || !loaded.session.activeTurnId) return;
    const activity = await this.assertSessionTurnOwnership(loaded.record, loaded.runtime);
    if (activity && !activity.active) {
      loaded.session = await loaded.runtime.synchronizeSession(loaded.record.localSessionId);
    }
  }

  private providerSettingsRestored(loaded: LoadedSession, previous: RuntimeSession, error: unknown): boolean {
    const restored = loaded.runtime.getSession(loaded.record.localSessionId);
    const saved = this.store.getSession(loaded.record.localSessionId);
    const keys = ["remoteSessionId", "modelProvider", "model", "modelBackendVariant", "reasoningEffort", "permissionMode"] as const;
    return error instanceof ProviderSwitchError && error.previousSettingsRestored
      && Boolean(restored && saved && keys.every((key) => restored[key] === previous[key] && saved[key] === previous[key]));
  }

  private pendingProviderNotice(pending: PendingProviderSettings): string {
    const target = `Provider ${cardCode(pending.settings.modelProvider)}，模型 ${cardCode(pending.settings.model)}`;
    return pending.error
      ? `切换失败：${pending.error}。目标为 ${target}；后续轮次已暂停，请重新选择 Provider 或模型重试。`
      : `待生效：当前轮次不变，结束后切换到 ${target}。可继续选择模型，以最后选择为准。`;
  }

  private async savePendingProviderSelection(
    loaded: LoadedSession, settings: RuntimeExecutionSettings, contextKey: string,
    options: ModelCardOptions, activeTab: ExecutionSettingsTab,
  ): Promise<void> {
    const previous = this.store.getPendingProviderSettings(loaded.record.localSessionId);
    const pending: PendingProviderSettings = {
      localSessionId: loaded.record.localSessionId, contextKey, settings, activeTab,
      messageId: options.updateMessageId ?? previous?.messageId,
      replyMessageId: options.updateMessageId ?? previous?.replyMessageId
        ?? this.controlSessionReplyTarget(loaded.record)?.messageId,
    };
    this.store.savePendingProviderSettings(pending);
    await this.reconcilePreparedSettingsSession(loaded);
    if (!loaded.session.activeTurnId) {
      await this.applyPendingProviderSettings(loaded);
      void this.scheduleNextQueuedPrompt(loaded.record.localSessionId).catch((error: unknown) => {
        this.logger.warn({ error }, "Failed to resume queue after Provider selection.");
      });
      return;
    }
    if (options.updateMessageId) {
      await this.openExecutionSettingsNow(contextKey, activeTab, options);
    } else if (!options.quiet) {
      await this.outbound.sendText(contextKey, this.pendingProviderNotice(pending).replaceAll("`", ""));
    }
  }

  // Caller holds settingsOperations; only a verified rollback can unblock the next turn.
  private async applyPendingProviderSettings(loaded: LoadedSession): Promise<void> {
    const pending = this.store.getPendingProviderSettings(loaded.record.localSessionId);
    if (!pending) return;
    await this.reconcilePreparedSettingsSession(loaded);
    if (loaded.runtime.getSession(loaded.record.localSessionId)?.activeTurnId) return;
    if (pending.error) throw new Error(this.pendingProviderNotice(pending));
    const previous = { ...(loaded.runtime.getSession(loaded.record.localSessionId) ?? loaded.session) };
    let notice: string;
    let failure: unknown;
    let rolledBack = false;
    try {
      loaded.session = await this.changeProviderSettings(loaded, pending.settings);
      this.store.deletePendingProviderSettings(pending.localSessionId);
      notice = `Provider 已切换为 ${cardCode(pending.settings.modelProvider)}，模型 ${cardCode(pending.settings.model)}，从下一轮生效。`;
    } catch (error) {
      const restored = loaded.runtime.getSession(pending.localSessionId);
      rolledBack = this.providerSettingsRestored(loaded, previous, error);
      if (rolledBack) {
        loaded.session = restored!;
        this.store.deletePendingProviderSettings(pending.localSessionId);
        this.outbound.updateSessionModel(pending.localSessionId, previous.model, previous.modelProvider, previous.reasoningEffort);
        notice = `切换到 Provider ${cardCode(pending.settings.modelProvider)}、模型 ${cardCode(pending.settings.model)} 失败：${runtimeErrorMessage(error)} 已回退到 Provider ${cardCode(previous.modelProvider ?? "Agent 默认")}、模型 ${cardCode(previous.model ?? "默认")}，后续轮次继续使用原设置。`;
      } else {
        failure = error;
        const failed = { ...pending, error: runtimeErrorMessage(error) };
        this.store.savePendingProviderSettings(failed);
        notice = this.pendingProviderNotice(failed);
      }
    }
    try {
      await this.outbound.withReplyTarget(pending.contextKey, pending.replyMessageId
        ? { messageId: pending.replyMessageId, replyInThread: true } : undefined, async () => {
        if (pending.messageId) {
          try {
            await this.openExecutionSettingsNow(pending.contextKey, pending.activeTab ?? "provider", {
              sessionId: pending.localSessionId, updateMessageId: pending.messageId,
              notice: failure || rolledBack ? undefined : notice,
              warning: rolledBack ? notice.replaceAll("`", "") : undefined,
            });
            return;
          } catch (error) {
            this.logger.warn({ error, sessionId: pending.localSessionId }, "Failed to refresh Provider settings card.");
          }
        }
        await this.outbound.sendText(pending.contextKey, notice.replaceAll("`", ""));
      });
    } catch (error) {
      this.logger.warn({ error, sessionId: pending.localSessionId }, "Failed to notify Provider settings result.");
    }
    if (failure) throw failure;
  }

  private async applyPendingProviderWhenIdle(sessionId: string): Promise<void> {
    await this.settingsOperations.run(sessionId, async () => {
      if (this.recoveryClosed) return;
      const pending = this.store.getPendingProviderSettings(sessionId);
      if (!pending || pending.error) return;
      const record = this.store.getSession(sessionId);
      if (!record || record.status === "closed") {
        this.store.deletePendingProviderSettings(sessionId);
        return;
      }
      try {
        const loaded = await this.loadSession(record, true);
        await this.applyPendingProviderSettings(loaded);
      } catch (error) {
        this.logger.warn({ error, sessionId }, "Deferred Provider switch could not be applied.");
        if (!this.store.getPendingProviderSettings(sessionId)?.error) {
          const failed = { ...pending, error: runtimeErrorMessage(error) };
          this.store.savePendingProviderSettings(failed);
          await this.outbound.withReplyTarget(pending.contextKey, pending.replyMessageId
            ? { messageId: pending.replyMessageId, replyInThread: true } : undefined,
          () => this.outbound.sendText(pending.contextKey, this.pendingProviderNotice(failed).replaceAll("`", "")))
            .catch((notificationError: unknown) => {
              this.logger.warn({ error: notificationError, sessionId }, "Failed to notify Provider recovery failure.");
            });
        }
      }
    });
  }

  private async assertProviderModelSettings(
    loaded: LoadedSession,
    modelProvider: string,
    model: string,
    effort: string,
    variant?: string,
  ): Promise<string | undefined> {
    await this.assertModelProvider(loaded, modelProvider);
    const { models, warning } = await this.modelOptions(loaded.runtime, modelProvider, model, loaded.record.localSessionId);
    const found = models.find((candidate) => candidate.id === model);
    if (!found) throw new Error(`未知模型：${model}`);
    if (variant && !modelContextOption(found, variant)) throw new Error("当前模型不支持选中的上下文大小。");
    const selected = modelWithContext(found, variant);
    if (selected.supportedReasoningEfforts.length > 0
      && !selected.supportedReasoningEfforts.some((option) => option.value === effort)) {
      const supported = selected.supportedReasoningEfforts.map((option) => option.value).join("、") || "无";
      throw new Error(`模型 ${model} 不支持思考强度 ${effort}。支持的强度：${supported}`);
    }
    return warning;
  }

  private async sessionModels(loaded: LoadedSession, provider?: string, model?: string) {
    return loaded.runtime.listSessionModels?.(loaded.record.localSessionId) ?? loaded.runtime.listModels(provider, model);
  }

  private async modelOptions(runtime: AgentRuntime, provider?: string, fallbackModel?: string, localSessionId?: string): Promise<ModelListResult> {
    if (localSessionId && runtime.listSessionModels) return { models: runtime.listSessionModels(localSessionId) };
    return runtime.listModelsWithStatus
      ? runtime.listModelsWithStatus(provider, fallbackModel)
      : { models: await runtime.listModels(provider, fallbackModel) };
  }

  private async assertModelProvider(loaded: LoadedSession, modelProvider: string): Promise<void> {
    const providers = await this.modelProviderOptions(loaded);
    if (!providers.some((provider) => provider.id === modelProvider)) {
      throw new Error(`未知 Provider：${modelProvider}`);
    }
  }

  private async modelProviderOptions(loaded: LoadedSession) {
    if (loaded.runtime.kind !== "codex" || !loaded.runtime.listModelProviders) {
      throw new Error("当前任务不支持 Provider 设置。");
    }
    const providers = await loaded.runtime.listModelProviders();
    const current = loaded.session.modelProvider?.trim();
    if (current && !providers.some((provider) => provider.id === current)) {
      providers.unshift({ id: current });
    }
    return providers;
  }

  private async model(contextKey: string, model?: string, options: ModelCardOptions = {}): Promise<void> {
    const record = options.sessionId ? this.requireSession(contextKey, options.sessionId) : this.requireCurrentSession(contextKey);
    return this.settingsOperations.run(record.localSessionId, () => this.modelNow(contextKey, model, { ...options, sessionId: record.localSessionId }));
  }

  private async modelNow(contextKey: string, model?: string, options: ModelCardOptions = {}): Promise<void> {
    if (!model) {
      await this.openExecutionSettingsNow(contextKey, "model", options);
      return;
    }
    const record = options.sessionId
      ? this.requireSession(contextKey, options.sessionId)
      : this.requireCurrentSession(contextKey);
    const loaded = await this.loadSession(record, true);
    const pending = this.store.getPendingProviderSettings(record.localSessionId);
    const selectedSettings = pending?.settings ?? loaded.session;
    if (options.expectedProvider && options.expectedProvider !== selectedSettings.modelProvider) {
      throw new Error("Provider 已发生变化，请重新打开运行设置后选择。");
    }
    const models = await this.sessionModels(loaded, selectedSettings.modelProvider, selectedSettings.model);
    const catalogModel = models.find((item) => item.id === model);
    if (!catalogModel) throw new Error(`未知模型：${model}`);
    const variant = modelContextOption(catalogModel, options.selection?.context)?.modelBackendVariant;
    if (options.selection?.context && !variant) throw new Error("当前模型不支持选中的上下文大小。");
    const selected = modelWithContext(catalogModel, variant);
    const currentEffort = selectedSettings.reasoningEffort;
    const compatible = currentEffort
      ? selected.supportedReasoningEfforts.length === 0
        || selected.supportedReasoningEfforts.some((option) => option.value === currentEffort)
      : false;
    const nextEffort = options.selection?.thinking ?? (compatible ? currentEffort : selected.defaultReasoningEffort);
    if (options.selection?.thinking && selected.supportedReasoningEfforts.length
      && !selected.supportedReasoningEfforts.some(option => option.value === nextEffort)) {
      throw new Error("当前模型不支持选中的思考强度。");
    }

    if (pending) {
      await this.savePendingProviderSelection(loaded, { ...pending.settings, model, modelBackendVariant: variant, reasoningEffort: selectProviderReasoningEffort(selected, nextEffort) }, contextKey, options, "model");
      return;
    }
    await this.sessionHydrationOperations.run(loaded.record.localSessionId, async () => {
      await loaded.runtime.setModel(loaded.record.localSessionId, model, variant);
      if (nextEffort && nextEffort !== currentEffort) {
        await loaded.runtime.setReasoningEffort(loaded.record.localSessionId, nextEffort);
      }
      const reasoningEffort = loaded.runtime.listSessionModels ? loaded.session.reasoningEffort : nextEffort;
      this.store.updateRuntimeSession(loaded.record.localSessionId, { model, modelBackendVariant: variant ?? null, reasoningEffort });
      this.outbound.updateSessionModel(loaded.record.localSessionId, model, loaded.session.modelProvider, reasoningEffort);
    });
    const effortMessage = nextEffort && nextEffort !== currentEffort
      ? `，思考强度已自动调整为 ${nextEffort}`
      : "";
    if (options.updateMessageId) {
      await this.openExecutionSettingsNow(contextKey, "model", {
        sessionId: loaded.record.localSessionId,
        updateMessageId: options.updateMessageId,
        notice: `模型已切换为 ${cardCode(model)}${effortMessage}，只影响当前任务，从下一次请求生效。`,
      });
      return;
    }
    if (options.quiet) return;
    await this.outbound.sendText(
      contextKey,
      `模型已切换为 ${model}${effortMessage}，只影响当前任务，从下一次请求生效。`,
    );
  }

  private async goal(contextKey: string, command: Extract<Command, { type: "goal" }>): Promise<void> {
    const objective = command.action === "set" || command.action === "edit" ? command.objective : undefined;
    if (objective !== undefined) validateGoalObjective(objective);
    let record = this.currentSession(contextKey);
    if (!record) {
      if (command.action !== "set") {
        throw new Error("当前没有任务。请使用 /goal <目标> 创建 Goal，或先发送消息创建任务。");
      }
      const context = this.store.getOrCreateUserContext(contextKey, this.config.defaults.agent!);
      const agent = this.ensureAgent(context.defaultAgent);
      if (agent.kind !== "app-server") throw new Error("Goal 模式仅支持 App Server 任务。");
      record = await this.createSession(
        contextKey,
        context.defaultAgent,
        this.inheritedNewTaskCwd(contextKey),
        false,
        false,
        objective,
      );
    }

    const loaded = await this.loadSession(record);
    if (loaded.runtime.kind !== "codex" || !loaded.runtime.getGoal || !loaded.runtime.setGoal || !loaded.runtime.clearGoal) {
      throw new Error("当前 Agent 不支持 Goal 模式。");
    }

    if (command.action === "show") {
      await this.sendGoalCard(contextKey, await loaded.runtime.getGoal(record.localSessionId));
      return;
    }
    if (command.action === "clear") {
      const cleared = await loaded.runtime.clearGoal(record.localSessionId);
      if (!cleared) {
        await this.outbound.sendText(contextKey, "当前任务没有 Goal。");
        return;
      }
      await this.sendGoalCard(contextKey, undefined, "Goal 已清除；当前正在执行的轮次不会被中断。", record);
      return;
    }

    const current = await loaded.runtime.getGoal(record.localSessionId);
    if (command.action === "pause" || command.action === "resume") {
      if (!current) throw new Error("当前任务没有 Goal。使用 /goal <目标> 创建一个 Goal。");
      const status = command.action === "pause" ? "paused" : "active";
      const goal = await loaded.runtime.setGoal(record.localSessionId, { status });
      await this.sendGoalCard(
        contextKey,
        goal,
        command.action === "pause"
          ? "Goal 已暂停；当前轮次可以完成，但不会继续自动执行。"
          : "Goal 已恢复，Agent 会继续自动执行。",
        record,
      );
      return;
    }

    if (objective === undefined) throw new Error("无效的 Goal 命令。");
    if (command.action === "set" && current && current.status !== "complete") {
      throw new Error("当前已有未完成的 Goal。使用 /goal edit <新目标> 修改，或先使用 /goal clear 清除。");
    }
    if (command.action === "edit" && !current) {
      throw new Error("当前任务没有可修改的 Goal。使用 /goal <目标> 创建一个 Goal。");
    }
    const goal = await loaded.runtime.setGoal(record.localSessionId, {
      objective,
      status: command.action === "edit" ? current!.status : "active",
      ...(command.action === "edit" ? { tokenBudget: current!.tokenBudget } : {}),
    });
    await this.sendGoalCard(
      contextKey,
      goal,
      command.action === "edit" ? "Goal 已更新。" : "Goal 已启动，Agent 会持续执行直到完成、暂停或遇到阻塞。",
      record,
    );
  }

  private async sendGoalCard(
    contextKey: string,
    goal: RuntimeGoal | undefined,
    notice?: string,
    record = this.currentSession(contextKey),
  ): Promise<void> {
    const card = this.renderGoalCard(goal, notice, record);
    if (!record) {
      await this.outbound.sendInteractiveCard(contextKey, card);
      return;
    }
    const existing = this.store.getGoalCardDelivery(record.localSessionId, contextKey);
    if (existing) {
      await this.outbound.updateInteractiveCard(contextKey, existing.messageId, card);
      return;
    }
    const messageId = await this.outbound.sendInteractiveCard(contextKey, card);
    if (messageId) this.store.saveGoalCardDelivery(record.localSessionId, contextKey, messageId);
  }

  private renderGoalCard(
    goal: RuntimeGoal | undefined,
    notice?: string,
    record?: SessionRecord,
  ): Record<string, unknown> {
    const sections: CardSection[] = [];
    if (notice) sections.push({ lines: [cardText(notice)] });
    sections.push(goal
      ? { title: "当前 Goal", lines: goalDetailLines(goal) }
      : { title: "当前 Goal", lines: ["未设置。使用 **/goal &#60;目标&#62;** 创建一个长任务。"] });
    if (record) {
      sections.push({
        title: "任务",
        lines: [
          `**标题**：${cardText(record.title ?? "未命名任务")}`,
          `**App Server 任务 ID**：${cardText(record.remoteSessionId ?? "尚未创建")}`,
        ],
      });
    }
    sections.push({
      title: "命令",
      lines: [
        "**/goal**　查看　　**/goal pause**　暂停　　**/goal resume**　恢复",
        "**/goal edit &#60;新目标&#62;**　修改　　**/goal clear**　清除",
      ],
    });
    const title = goal ? `Agent Goal · ${goalStatusLabel(goal.status)}` : "Agent Goal";
    return this.cardRenderer.renderSectionsCard(title, sections);
  }

  private canInspectGoal(record: SessionRecord, runtime: AgentRuntime): boolean {
    // A passive status/card refresh must not resume a thread handed to another Codex client.
    return runtime.getAgentFamily?.() !== "codex" || !record.remoteSessionId
      || runtime.ownsThreadWriter?.(record.localSessionId, record.remoteSessionId) !== false;
  }

  private async refreshGoalCards(localSessionId: string): Promise<void> {
    const deliveries = this.store.listGoalCardDeliveries(localSessionId);
    if (deliveries.length === 0) return;
    const record = this.store.getSession(localSessionId);
    if (!record) return;
    const runtime = this.runtimes.forAgent(record.agentName);
    if (runtime.kind !== "codex" || !runtime.getGoal || !this.canInspectGoal(record, runtime)) return;

    try {
      const loaded = runtime.getSession(localSessionId) ?? (await this.loadSession(record)).session;
      const goal = await runtime.getGoal(loaded.localSessionId);
      const card = this.renderGoalCard(goal, undefined, record);
      await Promise.all(deliveries.map(async (delivery) => {
        try {
          await this.outbound.updateInteractiveCard(delivery.contextKey, delivery.messageId, card);
        } catch (error) {
          this.logger.warn(
            { error, localSessionId, contextKey: delivery.contextKey, messageId: delivery.messageId },
            "Failed to refresh an Agent Goal card.",
          );
        }
      }));
    } catch (error) {
      this.logger.warn({ error, localSessionId }, "Failed to read the latest Agent Goal status.");
    }
  }

  private async runShellCommand(
    contextKey: string,
    command: string,
    sourceMessageId?: string,
    incomingMessage?: IncomingMessage,
  ): Promise<void> {
    const cwd = await this.shellCommandCwd(contextKey, incomingMessage);
    const created = await this.shellCommandJobs.createJob({ contextKey, sourceMessageId, command, cwd });
    let cardMessageId: string | undefined;
    const initialState: ShellCommandCardView = {
      terminalUrl: this.lifecycle?.terminalUrl?.(created.id),
      jobId: created.id,
      contextKey,
      command,
      cwd,
      output: "",
      outputTruncated: false,
      status: "running",
      elapsedMs: 0,
    };
    try {
      cardMessageId = await this.outbound.sendInteractiveCard(
        contextKey,
        this.cardRenderer.renderShellCommandCard(initialState),
      );
      if (!cardMessageId) throw new Error("Failed to create the shell command card.");
      const bound = await this.shellCommandJobs.bindCard(created.id, cardMessageId);
      await this.shellCommandJobs.startJob(created.id);
      this.monitorShellCommandJob(bound, initialState);
    } catch (error) {
      await this.shellCommandJobs.failJob(created.id, runtimeErrorMessage(error)).catch(() => undefined);
      if (cardMessageId) {
        try {
          const failed = await this.shellCommandJobs.readJob(created.id);
          await this.outbound.updateInteractiveCard(
            contextKey,
            cardMessageId,
            this.cardRenderer.renderShellCommandCard({ ...shellCommandJobCardView(failed), terminalUrl: this.lifecycle?.terminalUrl?.(failed.id) }),
          );
          await this.shellCommandJobs.markPresented(created.id);
        } catch (cardError) {
          this.logger.warn(
            { error: cardError, jobId: created.id, contextKey, messageId: cardMessageId },
            "Failed to finalize a shell command card after the runner failed to start.",
          );
        }
      } else {
        await this.shellCommandJobs.markPresented(created.id).catch(() => undefined);
      }
      throw error;
    }
  }

  private async shellCommandCwd(contextKey: string, incomingMessage?: IncomingMessage): Promise<string> {
    const current = this.currentSession(contextKey);
    if (current) return current.cwd;

    if (incomingMessage?.threadContext) {
      const anchorMessageIds = threadForkAnchorMessageIds(incomingMessage);
      const anchor = anchorMessageIds
        .map((messageId) => this.store.findTurnAnchorByMessageId(messageId))
        .find((candidate) => candidate !== undefined);
      const source = anchor?.contextKey
        ? this.store.getSessionForContext(anchor.localSessionId, anchor.contextKey)
        : anchor
          ? this.store.getSession(anchor.localSessionId)
          : undefined;
      const sourceContextKey = anchor?.contextKey ?? source?.contextKey;
      if (source && sourceContextKey && baseChatContextKey(sourceContextKey) === baseChatContextKey(contextKey)) {
        return source.cwd;
      }

      for (const messageId of anchorMessageIds) {
        const commandJob = await this.shellCommandJobs.findJobByCardMessageId(messageId);
        if (commandJob && baseChatContextKey(commandJob.contextKey) === baseChatContextKey(contextKey)) {
          return commandJob.cwd;
        }
      }

      const baseContextKey = baseChatContextKey(contextKey);
      const baseSession = this.currentSession(baseContextKey);
      if (baseSession) return baseSession.cwd;
      const boundProjectCwd = this.store.getUserContext(baseContextKey)?.boundProjectCwd;
      if (boundProjectCwd) return boundProjectCwd;
    }

    return this.config.defaults.cwd;
  }

  private monitorShellCommandJob(
    job: ShellCommandJobSnapshot,
    seededState?: ShellCommandCardView,
  ): void {
    if (!job.cardMessageId || this.shellCommandJobMonitors.has(job.id)) return;
    const scheduler = new CardUpdateScheduler<ShellCommandCardView>({
      render: (state) => this.cardRenderer.renderShellCommandCard({ ...state, terminalUrl: this.lifecycle?.terminalUrl?.(job.id) }),
      write: (card) => this.outbound.updateInteractiveCard(job.contextKey, job.cardMessageId!, card),
      onError: (error) => this.logger.warn(
        { error, jobId: job.id, contextKey: job.contextKey, messageId: job.cardMessageId },
        "Failed to update a background shell command card.",
      ),
    });
    if (seededState) scheduler.seed(seededState);
    const monitor: ShellCommandJobMonitor = {
      scheduler,
      refreshing: false,
      timer: setInterval(() => {
        void this.refreshShellCommandJob(job.id);
      }, SHELL_COMMAND_JOB_POLL_INTERVAL_MS),
    };
    monitor.timer.unref?.();
    this.shellCommandJobMonitors.set(job.id, monitor);
    void this.refreshShellCommandJob(job.id, seededState === undefined);
  }

  private async refreshShellCommandJob(jobId: string, critical = false): Promise<void> {
    const monitor = this.shellCommandJobMonitors.get(jobId);
    if (!monitor || monitor.refreshing) return;
    monitor.refreshing = true;
    try {
      const job = await this.shellCommandJobs.readJob(jobId);
      const view = shellCommandJobCardView(job);
      if (isActiveShellCommandJob(job.status)) {
        monitor.scheduler.update(view, critical ? "critical" : "normal");
        return;
      }
      await monitor.scheduler.flush(view);
      if (job.sourceMessageId) {
        await this.finalizeStandaloneMessageReaction(
          job.sourceMessageId,
          job.status === "completed" ? "completed" : job.status === "cancelled" ? "cancelled" : "failed",
        );
      }
      await this.shellCommandJobs.markPresented(jobId);
      this.stopShellCommandJobMonitor(jobId);
    } catch (error) {
      this.logger.warn({ error, jobId }, "Failed to refresh a background shell command job.");
    } finally {
      const current = this.shellCommandJobMonitors.get(jobId);
      if (current) current.refreshing = false;
    }
  }

  private stopShellCommandJobMonitor(jobId: string): void {
    const monitor = this.shellCommandJobMonitors.get(jobId);
    if (!monitor) return;
    clearInterval(monitor.timer);
    monitor.scheduler.dispose();
    this.shellCommandJobMonitors.delete(jobId);
  }

  private async cancelShellCommandJob(contextKey: string, jobId: string): Promise<void> {
    if (!jobId) throw new Error("命令任务无效，请使用最新的命令卡片。");
    const job = await this.shellCommandJobs.readJob(jobId);
    if (job.contextKey !== contextKey) throw new Error("该命令不属于当前会话。");
    const requested = await this.shellCommandJobs.requestCancellation(jobId);
    if (!requested) {
      await this.outbound.sendText(contextKey, "该命令已经结束。");
      return;
    }
    if (!this.shellCommandJobMonitors.has(jobId)) this.monitorShellCommandJob(job);
    await this.refreshShellCommandJob(jobId, true);
  }

  private async recoverShellCommandJobs(): Promise<void> {
    const jobs = await this.shellCommandJobs.listRecoverableJobs();
    if (jobs.length > 0) {
      this.logger.warn(
        { jobIds: jobs.map((job) => job.id) },
        "Recovering background shell command jobs after startup.",
      );
    }
    for (const job of jobs) {
      if (!job.cardMessageId || !this.outbound.canRoute(job.contextKey)) continue;
      if (
        job.status === "starting"
        && job.runnerPid === undefined
        && Date.now() - job.updatedAt >= SHELL_COMMAND_JOB_RELAUNCH_DELAY_MS
      ) {
        try {
          await this.shellCommandJobs.startJob(job.id);
        } catch (error) {
          await this.shellCommandJobs.failJob(job.id, runtimeErrorMessage(error)).catch(() => undefined);
        }
      }
      const refreshed = await this.shellCommandJobs.readJob(job.id);
      this.monitorShellCommandJob(refreshed);
    }
  }

  private saveManualTaskTitle(id: string, title: string): void {
    this.store.removeTaskMetadata(id, "workspace-create", "fallback-title");
    this.store.setTaskMetadata(id, "task-title", "manual", title);
    this.store.updateRuntimeSession(id, { title });
    this.outbound.updateSessionTitle(id, title);
  }

  private async setTitle(contextKey: string, title: string): Promise<void> {
    const normalizedTitle = normalizeTaskTitle(title);
    if (!normalizedTitle) throw new Error("任务标题不能为空。");
    const current = this.requireCurrentSession(contextKey);
    await this.outbound.sendText(contextKey, CHANGE_TITLE_STARTED_MESSAGE);
    const loaded = await this.loadSession(current);
    if (loaded.runtime.setTitle) await loaded.runtime.setTitle(loaded.record.localSessionId, normalizedTitle);
    else loaded.session.title = normalizedTitle;
    this.saveManualTaskTitle(loaded.record.localSessionId, normalizedTitle);
    await this.outbound.sendText(contextKey, `已将当前任务标题修改为：${normalizedTitle}`);
  }

  private async syncWorkspaceGroupNames(localSessionId: string, title: string): Promise<void> {
    const groups = this.store.listSessionContextKeys(localSessionId).filter(key =>
      key.startsWith("chat_id:") && !isThreadContextKey(key) && this.isFeishuGroupContext(key)
      && this.store.getUserContext(key)?.currentSessionId === localSessionId);
    await Promise.all(groups.map(contextKey =>
      this.groupRenames.run(contextKey, () => this.syncGroupNameFromWorkspace(contextKey, localSessionId, title))));
  }

  private async syncGroupNameFromWorkspace(contextKey: string, localSessionId: string, title: string): Promise<void> {
    if (this.recoveryClosed) return;
    const appId = this.config.feishu?.appId;
    const chat = this.store.getChatContext(contextKey);
    if (!appId || chat?.chatType !== "group") return;
    const chatId = contextKey.slice("chat_id:".length);
    if (chat.createdByAppId === undefined) {
      if (!this.store.hasGroupCreationAudit(contextKey) && !await this.outbound.hasGroupWelcome(contextKey, chatId)) return;
    } else if (chat.createdByAppId !== appId) return;

    // A group may switch tasks while a legacy creation notice is being checked.
    if (this.recoveryClosed || this.store.getUserContext(contextKey)?.currentSessionId !== localSessionId) return;
    const task = this.store.getSessionForContext(localSessionId, contextKey);
    if (!task || task.status === "closed" || task.title !== title) return;
    const name = formatNewGroupName({
      agentName: task.agentName,
      projectCwd: detectProjectlessWorkspace(task.cwd) ? undefined : task.cwd,
      taskName: title,
      date: new Date(chat.createdAt),
      format: this.config.feishu.groupNameFormat,
    });
    if (chat.name !== name) {
      // A timed-out PUT may still trigger an echo of the shortened group name.
      const echo = `${contextKey}\n${name}`;
      this.groupRenameEchoes.add(echo);
      setTimeout(() => this.groupRenameEchoes.delete(echo), 60_000).unref();
      await this.outbound.renameGroup(contextKey, chatId, name);
    }
    if (!this.recoveryClosed && this.store.getChatContext(contextKey)?.chatType === "group") {
      this.store.recordChatContext(contextKey, "group", name, appId);
    }
  }

  private async syncTaskTitleFromGroupName(
    contextKey: string,
    event: ChatUpdatedEvent,
  ): Promise<void> {
    const context = this.store.getUserContext(contextKey);
    if (!context?.currentSessionId) return;
    const record = this.store.getSessionForContext(context.currentSessionId, contextKey);
    if (!record || record.status === "closed") return;
    const nameFormat = this.config.feishu?.groupNameFormat ?? DEFAULT_GROUP_NAME_FORMAT;
    const projectCwd = detectProjectlessWorkspace(record.cwd) ? undefined : record.cwd;
    const templateTitle = parseTaskNameFromGroupName({
      agentName: record.agentName,
      groupName: event.afterName,
      projectCwd,
      format: nameFormat,
    });
    const legacy = parseAgentGroupName(event.afterName);
    const legacyTitle = legacy && record.agentName.toLowerCase() === legacy.agentName.toLowerCase()
      ? legacy.title
      : undefined;
    const defaultFormat = isDefaultGroupNameFormat(nameFormat);
    let parsedTitle = defaultFormat
      ? legacyTitle ?? templateTitle
      : templateTitle ?? legacyTitle;
    if (defaultFormat && isLegacyGroupPrefixOnly(event.afterName)) parsedTitle = undefined;
    const title = normalizeTaskTitle(parsedTitle) ?? normalizeTaskTitle(event.afterName);
    if (!title || title === record.title) return;

    const loaded = await this.loadSession(record);
    if (loaded.runtime.setTitle) await loaded.runtime.setTitle(record.localSessionId, title);
    else loaded.session.title = title;
    this.saveManualTaskTitle(record.localSessionId, title);
    this.store.audit(contextKey, "session_title_changed", {
      localSessionId: record.localSessionId,
      title,
      source: "group_name",
      beforeName: event.beforeName,
      afterName: event.afterName,
    });
  }

  private async thinking(contextKey: string, effort?: string, options: ThinkingCardOptions = {}): Promise<void> {
    const record = options.sessionId ? this.requireSession(contextKey, options.sessionId) : this.requireCurrentSession(contextKey);
    return this.settingsOperations.run(record.localSessionId, () => this.thinkingNow(contextKey, effort, { ...options, sessionId: record.localSessionId }));
  }

  private async thinkingNow(contextKey: string, effort?: string, options: ThinkingCardOptions = {}): Promise<void> {
    if (!effort) {
      await this.openExecutionSettingsNow(contextKey, "thinking", options);
      return;
    }
    const record = options.sessionId
      ? this.requireSession(contextKey, options.sessionId)
      : this.requireCurrentSession(contextKey);
    const loaded = await this.loadSession(record, true);
    const pending = this.store.getPendingProviderSettings(record.localSessionId);
    const selectedSettings = pending?.settings ?? loaded.session;
    if (options.expectedProvider && options.expectedProvider !== selectedSettings.modelProvider) {
      throw new Error("Provider 已发生变化，请重新打开运行设置后选择。");
    }
    const models = await this.sessionModels(loaded, selectedSettings.modelProvider, selectedSettings.model);
    const currentModel = models.find((item) => item.id === selectedSettings.model)
      ?? models.find((item) => item.isDefault);
    if (!currentModel) throw new Error("当前运行时没有可配置思考强度的模型。");
    if (options.expectedModel && currentModel.id !== options.expectedModel) {
      throw new Error("模型已发生变化，请重新打开 /model。");
    }
    const supported = modelWithContext(currentModel, selectedSettings.modelBackendVariant).supportedReasoningEfforts;

    if (!supported.some((option) => option.value === effort)) {
      const options = supported.map((option) => option.value).join("、") || "无";
      throw new Error(`不支持的思考强度：${effort}。支持的强度：${options}`);
    }
    if (pending) {
      await this.savePendingProviderSelection(loaded, { ...pending.settings, reasoningEffort: effort }, contextKey, options, "thinking");
      return;
    }
    await this.sessionHydrationOperations.run(loaded.record.localSessionId, async () => {
      await loaded.runtime.setReasoningEffort(loaded.record.localSessionId, effort);
      this.store.updateRuntimeSession(loaded.record.localSessionId, { reasoningEffort: effort });
    });
    if (options.updateMessageId) {
      await this.openExecutionSettingsNow(contextKey, "thinking", {
        sessionId: loaded.record.localSessionId,
        updateMessageId: options.updateMessageId,
        notice: `思考强度已切换为 ${cardCode(effort)}，只影响当前任务，从下一次请求生效。`,
      });
      return;
    }
    if (options.quiet) return;
    await this.outbound.sendText(
      contextKey,
      `思考强度已切换为 ${effort}，只影响当前任务，从下一次请求生效。`,
    );
  }

  private async permissions(contextKey: string, mode?: PermissionMode, options: ModelCardOptions = {}): Promise<void> {
    const record = options.sessionId ? this.requireSession(contextKey, options.sessionId) : this.requireCurrentSession(contextKey);
    return this.settingsOperations.run(record.localSessionId, () => this.permissionsNow(contextKey, mode, { ...options, sessionId: record.localSessionId }));
  }

  private async permissionsNow(
    contextKey: string,
    mode?: PermissionMode,
    options: ModelCardOptions = {},
  ): Promise<void> {
    if (!mode) {
      await this.openExecutionSettingsNow(contextKey, "permission", options);
      return;
    }
    const record = options.sessionId
      ? this.requireSession(contextKey, options.sessionId)
      : this.requireCurrentSession(contextKey);
    const loaded = await this.loadSession(record, true);
    const pending = this.store.getPendingProviderSettings(record.localSessionId);
    if (pending) {
      await this.savePendingProviderSelection(loaded, { ...pending.settings, permissionMode: mode }, contextKey, options, "permission");
      return;
    }
    await this.sessionHydrationOperations.run(record.localSessionId, async () => {
      await loaded.runtime.setPermissionMode(record.localSessionId, mode);
      loaded.session = loaded.runtime.getSession(record.localSessionId) ?? loaded.session;
      loaded.session.permissionMode = mode;
      this.store.updateRuntimeSession(record.localSessionId, { permissionMode: mode });
    });
    if (options.updateMessageId) {
      await this.openExecutionSettingsNow(contextKey, "permission", {
        sessionId: loaded.record.localSessionId,
        updateMessageId: options.updateMessageId,
        notice: mode === "auto"
          ? "已切换为自动执行模式，只影响当前任务，从下一次请求生效。"
          : "已切换为执行前确认模式，只影响当前任务，从下一次请求生效。",
      });
      return;
    }
    await this.outbound.sendText(
      contextKey,
      mode === "auto"
        ? "已切换为自动执行模式，只影响当前任务，从下一次请求生效。"
        : "已切换为执行前确认模式，只影响当前任务，从下一次请求生效。",
    );
  }

  private taskTurnIds(current: SessionRecord): string[] {
    const ids = this.store.listTaskTurnGraphIndex(current.localSessionId).map((turn) => turn.turnId);
    if (current.lastTurnStatus === "running" && current.lastTurnId && !ids.includes(current.lastTurnId)) {
      ids.unshift(current.lastTurnId);
    }
    return ids;
  }

  private runningTurnSnapshot(current: SessionRecord, turnId: string): TurnViewState {
    const snapshot = turnViewSnapshot(this.store.getTurnSnapshot(turnId));
    if (snapshot) return snapshot;
    const attempt = this.store.findIncompleteTurnAttemptByTurnId(turnId);
    const startedAt = Date.parse(attempt?.createdAt ?? "");
    return {
      sessionId: current.localSessionId,
      turnId,
      taskTitle: current.title,
      prompt: attempt?.promptText ?? current.title,
      status: "running",
      startedAt: Number.isFinite(startedAt) ? startedAt : Date.now(),
      assistantText: "", plan: [], activities: [], completedTools: [], failedTools: [], fileSummary: [],
    };
  }

  async loadTurnDetails(turnId: string): Promise<TurnViewState | undefined> {
    const existing = this.turnDetailHydrations.get(turnId);
    if (existing) return existing;
    const snapshot = turnViewSnapshot(this.store.getTurnSnapshot(turnId));
    const previewTurnId = snapshot?.previewTurnId ?? turnId;
    if ((!snapshot || snapshot.previewJournal) && this.store.previews.has(previewTurnId)) return this.store.previews.load(previewTurnId);
    if (snapshot && !needsHistoricalDetails(snapshot)) return snapshot;
    const origin = !snapshot ? this.store.getTurnRuntimeOrigin(turnId) : undefined;
    if (!snapshot && (!origin || !this.runtimes.forAgent(origin.agentName).readRemoteTurn)) return undefined;
    const hydration = snapshot ? this.hydrateTurnDetails(snapshot) : this.loadUnrecordedTurnPreview(origin!);
    this.turnDetailHydrations.set(turnId, hydration);
    try {
      return await hydration;
    } finally {
      if (this.turnDetailHydrations.get(turnId) === hydration) this.turnDetailHydrations.delete(turnId);
    }
  }

  private async loadUnrecordedTurnPreview(origin: TurnRuntimeOriginRecord): Promise<TurnViewState> {
    const runtime = this.runtimes.forAgent(origin.agentName);
    if (!runtime.readRemoteTurn) throw new Error("此 Agent 不支持读取历史执行详情。");
    const details = await runtime.readRemoteTurn(origin.remoteSessionId, origin.turnId);
    if (details.turnId !== origin.turnId) throw new Error("Agent 返回的轮次与请求不一致，请重试。");
    let remote: RemoteSessionSummary | undefined;
    try {
      remote = await runtime.readRemoteSession?.(origin.remoteSessionId, "metadata");
    } catch (error) {
      this.logger.warn({ error, turnId: origin.turnId }, "Failed to read Preview task metadata; retaining full Turn details.");
    }
    // An Agent Bot turn may have arrived while the read-only request was in flight.
    const latest = turnViewSnapshot(this.store.getTurnSnapshot(origin.turnId));
    if (latest) return latest.previewJournal ? this.store.previews.load(latest.previewTurnId ?? origin.turnId) ?? latest : latest;
    const state = hydrateTurnViewState(createTurnViewState(
      origin.localSessionId, origin.turnId, details.startedAt ?? 0,
      remote?.title, undefined, remote?.cwd, undefined, this.agentLabel(origin.agentName),
    ), details);
    // Viewing external work must not create a task, a chat binding or a pending final reply.
    this.store.previews.seed(state);
    this.store.previews.release(state.turnId);
    return state;
  }

  private async hydrateTurnDetails(snapshot: TurnViewState): Promise<TurnViewState | undefined> {
    let updated: TurnViewState;
    try {
      const origin = this.store.getTurnRuntimeOrigin(snapshot.turnId);
      if (!origin) throw new Error("未保存本轮的原始 Agent 会话信息，无法读取历史执行详情。");
      const runtime = this.runtimes.forAgent(origin.agentName);
      if (!runtime.readRemoteTurn) throw new Error("此 Agent 不支持读取历史执行详情。");
      const details = await runtime.readRemoteTurn(origin.remoteSessionId, snapshot.turnId);
      if (details.turnId !== snapshot.turnId) throw new Error("Agent 返回的轮次与请求不一致，请重试。");
      const session = this.store.getSession(snapshot.sessionId);
      updated = hydrateTurnViewState({
        ...snapshot,
        projectCwd: snapshot.projectCwd ?? session?.cwd,
        agentLabel: snapshot.agentLabel ?? this.agentLabel(origin.agentName),
      }, details);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn({ error, turnId: snapshot.turnId }, "Failed to load historical Turn details.");
      updated = { ...snapshot, historyDetail: "summary", historyDetailError: message };
    }
    const latest = turnViewSnapshot(this.store.getTurnSnapshot(snapshot.turnId));
    if (!latest || !needsHistoricalDetails(latest)) return latest;
    if (updated.historyDetail === "full") {
      this.store.previews.seed(updated);
      this.store.previews.flush(updated.turnId, true);
      updated = { ...updated, previewJournal: true };
    }
    this.store.saveTurnSnapshot(snapshot.turnId, snapshot.sessionId, updated);
    return updated;
  }

  private async openTurnDetails(contextKey: string, reference: string): Promise<void> {
    const current = this.requireCurrentSession(contextKey);
    let turnId: string | undefined;
    if (/^\d+$/.test(reference)) {
      const index = Number(reference);
      const runningCount = current.lastTurnStatus === "running" && current.lastTurnId ? 1 : 0;
      const hasMore = index > runningCount && this.isCodexSession(current)
        ? await this.hydrateTaskTurnHistory(current, index - runningCount)
        : false;
      turnId = this.taskTurnIds(current)[index - 1];
      if (!turnId) {
        throw new Error(hasMore
          ? "轮次历史暂未加载完成，请稍后重试。"
          : `未找到序号为 ${reference} 的轮次。请发送 /turn 查看当前轮次序号。`);
      }
    } else {
      const snapshot = turnViewSnapshot(this.store.getTurnSnapshot(reference));
      if (snapshot && (snapshot.sessionId === current.localSessionId
        || this.store.hasTaskHistoryTurn(current.localSessionId, reference))) {
        turnId = reference;
      } else if (current.lastTurnStatus === "running" && current.lastTurnId === reference) {
        turnId = reference;
      } else if (this.isCodexSession(current) && (!snapshot || this.store.getForkHistorySource(current.localSessionId))) {
        const hasMore = await this.hydrateTaskTurnHistory(current, 0, reference);
        if (this.store.hasTaskHistoryTurn(current.localSessionId, reference)) turnId = reference;
        else if (hasMore) throw new Error("轮次历史暂未加载完成，请稍后重试。");
      }
      if (!turnId && snapshot) throw new Error("这个 Turn 不属于当前任务的历史。请先切换到对应任务。");
      if (!turnId) throw new Error(`未找到当前任务的 Turn：${reference}`);
    }

    if (current.lastTurnStatus === "running" && current.lastTurnId === turnId
      && !this.store.getTurnPromptSummary(turnId)) {
      await this.outbound.sendInteractiveCard(contextKey, this.cardRenderer.renderTurnDetails(
        this.runningTurnSnapshot(current, turnId),
        undefined, this.store.provenance.forTurn(turnId, current.localSessionId),
      ));
      return;
    }
    await this.loadTurnDetails(turnId);
    await this.outbound.showDetails(contextKey, turnId);
  }

  private async openResetHistory(
    contextKey: string,
    options: ResetHistoryCardOptions = {},
  ): Promise<void> {
    const taskId = options.sessionReference
      ? this.resolveSessionReference(contextKey, options.sessionReference)
      : undefined;
    const current = taskId
      ? this.store.getSession(taskId) ?? this.findStoredSessionByReference(taskId)
      : this.requireCurrentSession(contextKey);
    if (!current && taskId) {
      await this.openRemoteTurnHistory(contextKey, taskId, options);
      return;
    }
    if (!current || current.status === "closed") throw new Error(`找不到任务：${taskId}`);
    const readOnly = this.currentSession(contextKey)?.localSessionId !== current.localSessionId;
    if (options.expectedSessionId && current.localSessionId !== options.expectedSessionId) {
      throw new Error("这张历史轮次卡片不属于当前任务。请先切换回对应任务，再重新发送 /turns。");
    }
    if (!current.remoteSessionId || !this.isCodexSession(current)) {
      throw new Error("当前任务不是可 Reset 的 App Server 任务。");
    }
    const requestedPage = Math.max(0, Math.trunc(options.page ?? 0));
    const hasMoreHistory = await this.hydrateTaskTurnHistory(current, (requestedPage + 1) * RESET_HISTORY_PAGE_SIZE);
    const completedTurns = this.store.listTaskTurnGraphIndex(current.localSessionId);
    const completedTurnIds = new Set(completedTurns.map((turn) => turn.turnId));
    const runningTurnId = current.lastTurnStatus === "running" && current.lastTurnId
      && !completedTurnIds.has(current.lastTurnId)
      ? current.lastTurnId
      : undefined;
    const runningAttempt = runningTurnId
      ? this.store.findIncompleteTurnAttemptByTurnId(runningTurnId)
      : undefined;
    const runningSnapshot: TurnViewState | undefined = runningTurnId
      ? this.runningTurnSnapshot(current, runningTurnId)
      : undefined;
    const runningTurn = runningTurnId && runningSnapshot
      ? {
          turnId: runningTurnId,
          parentTurnId: this.store.getTurnParent(runningTurnId, current.localSessionId),
          snapshot: runningSnapshot,
          updatedAt: runningAttempt?.updatedAt ?? new Date(runningSnapshot.startedAt).toISOString(),
        }
      : undefined;
    const allTurns = runningTurn ? [runningTurn, ...completedTurns] : completedTurns;
    const graphRows = buildTurnGraphRows(allTurns.map((turn) => ({
      turnId: turn.turnId,
      parentTurnId: turn.parentTurnId,
    })));
    const total = allTurns.length;
    const totalPages = Math.max(1, Math.ceil(total / RESET_HISTORY_PAGE_SIZE)) + (hasMoreHistory ? 1 : 0);
    const page = Math.max(0, Math.min(Math.trunc(options.page ?? 0), totalPages - 1));
    const offset = page * RESET_HISTORY_PAGE_SIZE;
    const turns = allTurns.slice(offset, offset + RESET_HISTORY_PAGE_SIZE);
    const resettingTurnId = this.resetHistoryOperations.get(current.localSessionId);
    const reverted = new Set(this.store.workspaceRemovedTurns(current.localSessionId, this.store.workspaceTurnHead(current))
      .flatMap(group => group.reverted ? group.ids : []));
    const entries: ResetHistoryCardEntry[] = turns.flatMap((turn, index) => {
      const snapshot = turn.turnId === runningTurnId ? runningSnapshot : this.store.getTurnPromptSummary(turn.turnId);
      if (!snapshot) return [];
      const graph = graphRows[offset + index]!;
      const summary = truncateText(
        (snapshot.prompt ?? snapshot.taskTitle ?? "未记录对话内容").replace(/\s+/g, " ").trim(),
        100,
      );
      const isCurrent = current.lastTurnId === turn.turnId && current.lastTurnStatus === "completed";
      const isRunning = runningTurnId === turn.turnId;
      const isResetting = resettingTurnId === turn.turnId;
      return [{
        sequence: graph.sequence,
        graphNodeLine: graph.nodeLine,
        graphConnectorLine: graph.connectorLine,
        lines: [cardText(summary || "未记录对话内容")],
        timestamp: formatResetTurnTime(snapshot.completedAt ?? snapshot.startedAt),
        current: isCurrent,
        running: isRunning,
        resetting: isResetting,
        actions: readOnly || isCurrent || isRunning || resettingTurnId || reverted.has(turn.turnId) ? undefined : [{
          text: "Reset",
          value: {
            action: "turn_reset",
            cardView: "reset_history",
            sessionId: current.localSessionId,
            turnId: turn.turnId,
            contextKey,
            page: String(page),
          },
        }],
      }];
    });
    const pageActions: TaskListCardAction[] = [
      ...(page > 0 ? [{
        text: "Previous",
        value: {
          action: options.sessionReference ? "session_turns_page" : "turn_reset_page",
          sessionId: options.sessionReference ?? current.localSessionId,
          contextKey,
          page: String(page - 1),
        },
      }] : []),
      ...(page < totalPages - 1 ? [{
        text: "Next",
        value: {
          action: options.sessionReference ? "session_turns_page" : "turn_reset_page",
          sessionId: options.sessionReference ?? current.localSessionId,
          contextKey,
          page: String(page + 1),
        },
      }] : []),
    ];
    const card = this.cardRenderer.renderResetHistoryCard({
      ...(options.sessionReference ? { taskTitle: current.title ?? current.remoteSessionId, readOnly } : {}),
      entries,
      footerLines: [
        hasMoreHistory
          ? `第 ${page + 1} 页 · 已加载 ${total} 个 turn`
          : runningTurn
          ? `第 ${page + 1}/${totalPages} 页 · 共 ${total} 个 turn（${completedTurns.length} 个已完成，1 个运行中）`
          : `第 ${page + 1}/${totalPages} 页 · 共 ${total} 个已完成 turn`,
        ...(resettingTurnId ? ["正在 Reset 到所选轮次，请稍候…"] : []),
      ],
      pageActions,
    });
    if (options.updateMessageId) {
      await this.outbound.updateInteractiveCard(contextKey, options.updateMessageId, card);
    } else {
      await this.outbound.sendInteractiveCard(contextKey, card);
    }
  }

  private async openRemoteTurnHistory(
    contextKey: string,
    reference: string,
    options: ResetHistoryCardOptions,
  ): Promise<void> {
    const { runtime, remote } = await this.resolveRemoteCodexSession(reference);
    if (!runtime.listRemoteTurnSummaries) throw new Error("当前 Agent 不支持读取历史轮次。");
    const page = Math.max(0, Math.trunc(options.page ?? 0));
    const running = remote.lastTurnStatus === "inProgress" && remote.lastTurnId;
    let cursor = options.cursor;
    // Next carries its cursor; only backwards navigation needs to locate a page again.
    if (!cursor && page > 0) {
      const seen = new Set<string>();
      for (let index = 0; index < page; index += 1) {
        const previous = await runtime.listRemoteTurnSummaries(remote.id, {
          cursor,
          limit: RESET_HISTORY_PAGE_SIZE - (index === 0 && running ? 1 : 0),
        });
        if (!previous.nextCursor || seen.has(previous.nextCursor)) {
          throw new Error("任务轮次已变化，请从 /sessions 重新打开 Turns。");
        }
        cursor = previous.nextCursor;
        seen.add(cursor);
      }
    }
    const result = await runtime.listRemoteTurnSummaries(remote.id, {
      cursor,
      limit: RESET_HISTORY_PAGE_SIZE - (page === 0 && running ? 1 : 0),
    });
    if (result.nextCursor && result.nextCursor === cursor) {
      throw new Error("历史轮次分页游标无效，请稍后重试。");
    }
    const turns = [
      ...(page === 0 && running ? [{ id: running, prompt: remote.lastUserPrompt }] : []),
      ...result.turns,
    ];
    const entries: ResetHistoryCardEntry[] = turns.map((turn, index) => ({
      sequence: page * RESET_HISTORY_PAGE_SIZE + index + 1,
      graphNodeLine: "●",
      graphConnectorLine: index < turns.length - 1 ? "│" : undefined,
      lines: [cardText(truncateText((turn.prompt ?? "未记录对话内容").replace(/\s+/g, " ").trim(), 100))],
      timestamp: formatResetTurnTime(turn.completedAt ?? turn.startedAt),
      current: remote.lastTurnStatus === "completed" && remote.lastTurnId === turn.id,
      running: running === turn.id,
    }));
    const pageAction = (text: string, targetPage: number, targetCursor?: string): TaskListCardAction => ({
      text,
      value: {
        action: "session_turns_page",
        sessionId: reference,
        contextKey,
        page: String(targetPage),
        ...(targetCursor ? { cursor: targetCursor } : {}),
      },
    });
    const card = this.cardRenderer.renderResetHistoryCard({
      taskTitle: remote.title ?? remote.preview ?? remote.id,
      readOnly: true,
      entries,
      footerLines: [`第 ${page + 1} 页 · 本页 ${entries.length} 个 turn`],
      pageActions: [
        ...(page > 0 ? [pageAction("Previous", page - 1)] : []),
        ...(result.nextCursor ? [pageAction("Next", page + 1, result.nextCursor)] : []),
      ],
    });
    if (options.updateMessageId) {
      await this.outbound.updateInteractiveCard(contextKey, options.updateMessageId, card);
    } else {
      await this.outbound.sendInteractiveCard(contextKey, card);
    }
  }

  private async openDirectoryBrowser(
    contextKey: string,
    requestedDirectory?: string,
    options: DirectoryBrowserOptions = {},
  ): Promise<void> {
    if (requestedDirectory === WINDOWS_DRIVES_DIRECTORY) {
      await this.openWindowsDriveBrowser(contextKey, options);
      return;
    }
    const baseDirectory = this.currentSession(contextKey)?.cwd
      ?? this.store.getUserContext(contextKey)?.boundProjectCwd
      ?? this.config.defaults.cwd;
    const directory = requestedDirectory === undefined
      ? path.resolve(baseDirectory)
      : resolveUserPath(requestedDirectory, baseDirectory);
    await this.assertBrowsableDirectory(directory);

    let directoryEntries: Dirent[];
    try {
      directoryEntries = await fs.readdir(directory, { withFileTypes: true });
    } catch (error) {
      throw new Error(`无法读取目录 ${directory}：${runtimeErrorMessage(error)}`);
    }
    const entries = directoryEntries
      .map((entry) => ({
        dirent: entry,
        name: entry.name,
        path: path.join(directory, entry.name),
        kind: entry.isDirectory() ? "directory" as const : "file" as const,
      }))
      .sort((left, right) => Number(right.kind === "directory") - Number(left.kind === "directory")
        || left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: "base" }));
    const parentDirectory = isWindowsDriveRoot(directory)
      ? WINDOWS_DRIVES_DIRECTORY
      : path.dirname(directory);
    const parentEntries: DirectoryBrowserCardEntry[] = parentDirectory === directory ? [] : [{
      name: "..",
      kind: "directory",
      openAction: {
        text: "..",
        value: {
          action: "directory_open",
          directory: parentDirectory,
          contextKey,
        },
      },
    }];
    const pageSize = DIRECTORY_PAGE_SIZE;
    const requestedPage = Math.max(0, Math.trunc(options.page ?? 0));
    const totalPages = Math.max(1, Math.ceil(entries.length / pageSize));
    const page = Math.min(requestedPage, totalPages - 1);
    const offset = page * pageSize;
    const visibleEntries: DirectoryBrowserCardEntry[] = [
      ...parentEntries,
      ...entries
      .slice(offset, offset + pageSize)
      .map((entry): DirectoryBrowserCardEntry => {
        if (entry.kind === "directory") {
          return {
            name: entry.name,
            kind: entry.kind,
            openAction: {
              text: entry.name,
              value: {
                action: "directory_open",
                directory: entry.path,
                contextKey,
              },
            },
          };
        }
        return {
            name: entry.name,
            kind: directoryBrowserEntryKind(entry.dirent, entry.path),
            openAction: {
              text: entry.name,
              value: {
                action: "directory_send_file",
                filePath: entry.path,
                contextKey,
              },
            },
          };
      }),
    ];
    const navigationActions = directoryPaginationActions(directory, page, totalPages, contextKey);
    const directoryCount = entries.filter((entry) => entry.kind === "directory").length;
    const card = this.cardRenderer.renderDirectoryBrowserCard({
      directory: abbreviateHomeDirectory(directory),
      entries: visibleEntries,
      currentActions: directoryCreationActions(directory, contextKey, page),
      navigationActions,
      footerLines: [
        `第 ${page + 1}/${totalPages} 页 · ${directoryCount} 个目录 · ${entries.length - directoryCount} 个文件`,
        "",
        "> 点击目录名称进入，点击文件名称发送到当前会话；卡片顶部可新建目录、任务或群聊。",
      ],
    });
    if (options.updateMessageId) {
      await this.outbound.updateInteractiveCard(contextKey, options.updateMessageId, card);
    } else {
      await this.outbound.sendInteractiveCard(contextKey, card);
    }
  }

  private async openWindowsDriveBrowser(
    contextKey: string,
    options: DirectoryBrowserOptions,
  ): Promise<void> {
    const drives = await this.windowsDriveLister();
    const requestedPage = Math.max(0, Math.trunc(options.page ?? 0));
    const totalPages = Math.max(1, Math.ceil(drives.length / DIRECTORY_PAGE_SIZE));
    const page = Math.min(requestedPage, totalPages - 1);
    const offset = page * DIRECTORY_PAGE_SIZE;
    const entries: DirectoryBrowserCardEntry[] = drives
      .slice(offset, offset + DIRECTORY_PAGE_SIZE)
      .map((drive) => ({
        name: windowsDriveDisplayName(drive),
        kind: "drive",
        openAction: {
          text: windowsDriveDisplayName(drive),
          value: {
            action: "directory_open",
            directory: drive.root,
            contextKey,
          },
        },
      }));
    const card = this.cardRenderer.renderDirectoryBrowserCard({
      directory: "此电脑",
      entries,
      currentActions: [],
      navigationActions: directoryPaginationActions(
        WINDOWS_DRIVES_DIRECTORY,
        page,
        totalPages,
        contextKey,
      ),
      footerLines: [
        `第 ${page + 1}/${totalPages} 页 · ${drives.length} 个磁盘`,
        "",
        "> 点击磁盘名称进入。",
      ],
    });
    if (options.updateMessageId) {
      await this.outbound.updateInteractiveCard(contextKey, options.updateMessageId, card);
    } else {
      await this.outbound.sendInteractiveCard(contextKey, card);
    }
  }

  private async assertBrowsableDirectory(directory: string): Promise<void> {
    let stats;
    try {
      stats = await fs.stat(directory);
    } catch (error) {
      throw new Error(`目录不存在或无法访问：${directory}（${runtimeErrorMessage(error)}）`);
    }
    if (!stats.isDirectory()) throw new Error(`这不是目录：${directory}`);
  }

  private async createDirectoryFromCard(contextKey: string, action: CardAction): Promise<void> {
    const updateMessageId = requiredCardMessageId(action.messageId);
    const directory = directoryActionPath(action.value.directory);
    await this.assertBrowsableDirectory(directory);
    const folderName = directoryFolderName(cardFormValue(action.value, "folderName"));
    const newDirectory = path.join(directory, folderName);
    try {
      await fs.mkdir(newDirectory);
    } catch (error) {
      const code = typeof error === "object" && error !== null && "code" in error
        ? String(error.code)
        : undefined;
      if (code === "EEXIST") throw new Error(`目录已存在：${newDirectory}`);
      throw new Error(`无法创建目录 ${newDirectory}：${runtimeErrorMessage(error)}`);
    }
    await this.openDirectoryBrowser(contextKey, newDirectory, {
      updateMessageId,
      page: 0,
    });
    await this.outbound.sendText(contextKey, `已创建目录：${newDirectory}`);
  }

  private async assertSendableFile(filePath: string): Promise<void> {
    let stats;
    try {
      stats = await fs.stat(filePath);
    } catch (error) {
      throw new Error(`文件不存在或无法访问：${filePath}（${runtimeErrorMessage(error)}）`);
    }
    if (!stats.isFile()) throw new Error(`这不是普通文件：${filePath}`);
  }

  private async sendCurrentTaskFile(contextKey: string, requestedFilePath: string): Promise<void> {
    const record = this.requireCurrentSession(contextKey);
    const filePath = resolveUserPath(requestedFilePath, record.cwd);
    await this.assertSendableFile(filePath);
    await this.outbound.sendText(contextKey, SEND_FILE_STARTED_MESSAGE);
    await this.outbound.sendFile(contextKey, filePath);
  }

  private async listSessions(
    contextKey: string,
    searchTerm?: string,
    options: SessionsCardOptions = {},
  ): Promise<void> {
    const context = this.store.getOrCreateUserContext(contextKey, this.config.defaults.agent!);
    const normalizedSearch = searchTerm?.trim().toLowerCase();
    const requestedPage = Math.max(0, Math.trunc(options.page ?? 0));
    const fetchLimit = (requestedPage + 1) * SESSION_PAGE_SIZE;
    const localSessions = this.store.listSessions(contextKey).filter((session) =>
      session.status !== "closed" && this.isCodexSession(session),
    );
    const remoteSessions: AgentRemoteSessionSummary[] = [];
    const replaced = new Set(this.store.listReplacedResetThreads().map(row => agentRemoteKey(row.agentName, row.remoteSessionId)));
    const remoteErrors: string[] = [];
    let remoteHasMore = false;
    await Promise.all(this.runtimes.entries("codex").map(async ([agentName, runtime]) => {
      if (!runtime.listRemoteSessions) return;
      try {
        const result = await this.listRemoteSessionsThroughCursor(runtime, searchTerm, fetchLimit);
        for (const session of result.sessions) {
          if (!replaced.has(agentRemoteKey(agentName, session.id))) remoteSessions.push({ agentName, session });
        }
        remoteHasMore ||= Boolean(result.nextCursor);
      } catch (error) {
        this.logger.warn({ error, contextKey, agentName }, "Failed to list App Server sessions for an Agent.");
        remoteErrors.push(`${agentName}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }));
    const remoteHint = remoteErrors.length > 0
      ? `部分 Agent 的任务读取失败：${remoteErrors.join("；")}`
      : undefined;
    const latestLocalUserPrompts = new Map<string, string>();
    for (const session of localSessions) {
      const persisted = this.store.findLatestTurnSnapshotForSession(session.localSessionId);
      const prompt = latestUserPromptFromTurnView(turnViewSnapshot(persisted?.snapshot));
      if (prompt) latestLocalUserPrompts.set(session.localSessionId, prompt);
    }
    const latestRemoteUserPrompts = new Map<string, string>();
    for (const { agentName, session: remote } of remoteSessions) {
      const local = this.store.findSessionByRemoteSessionId(remote.id, undefined, agentName);
      if (!local) continue;
      const persisted = this.store.findLatestTurnSnapshotForSession(local.localSessionId);
      const prompt = latestUserPromptFromTurnView(turnViewSnapshot(persisted?.snapshot));
      if (prompt) latestRemoteUserPrompts.set(agentRemoteKey(agentName, remote.id), prompt);
    }

    const globallyOrderedEntries = orderTaskListByRecency(
      mergeTaskList(
        localSessions,
        remoteSessions,
        context.currentSessionId,
        latestLocalUserPrompts,
        latestRemoteUserPrompts,
      )
        .filter((entry) => !normalizedSearch
        || [entry.id, entry.title, entry.cwd, entry.agentName]
          .some((value) => value.toLowerCase().includes(normalizedSearch))),
    );
    const entries = groupTaskListPagesByProject(globallyOrderedEntries, SESSION_PAGE_SIZE);
    const activeCount = entries.filter((entry) => entry.active).length;
    const lastKnownPage = Math.max(0, Math.ceil(entries.length / SESSION_PAGE_SIZE) - 1);
    const page = remoteHasMore ? requestedPage : Math.min(requestedPage, lastKnownPage);
    const offset = page * SESSION_PAGE_SIZE;
    const visibleEntries = entries.slice(offset, offset + SESSION_PAGE_SIZE);
    const projectActionSources = new Map<string, UnifiedTaskListEntry>();
    for (const entry of entries) {
      const project = taskProjectInfo(entry);
      if (!projectActionSources.has(project.key)) projectActionSources.set(project.key, entry);
    }
    const hasPrevious = page > 0;
    const hasNext = remoteHasMore || entries.length > offset + SESSION_PAGE_SIZE;
    this.lastSessionListings.set(contextKey, entries.map((entry) => entry.reference));
    const cardActionBindings = new Map<string, CardActionBinding>();
    const bindCardAction = (action: TaskListCardAction): TaskListCardAction =>
      bindSessionCardAction(action, cardActionBindings);
    const cardEntries = visibleEntries.map((entry, index): {
      project: TaskProjectInfo;
      projectActions: TaskListCardAction[];
      cardEntry: SessionTaskCardEntry;
    } => {
      const project = taskProjectInfo(entry);
      const projectActionSource = projectActionSources.get(project.key) ?? entry;
      const marker = entry.current ? "✅ " : entry.active ? "🟢 " : "";
      const stopAction = entry.active ? bindCardAction({
        text: "Stop",
        type: "danger",
        value: {
          action: "session_stop",
          sessionId: entry.reference,
          ...(searchTerm ? { searchTerm } : {}),
          page: String(page),
          contextKey,
        },
      }) : undefined;
      const actions: TaskListCardAction[] = [];
      if (!entry.current && entry.status !== "外部执行中") actions.push(bindCardAction({
        text: "Switch",
        value: {
          action: "session_switch",
          sessionId: entry.reference,
          ...(searchTerm ? { searchTerm } : {}),
          page: String(page),
          contextKey,
        },
      }));
      if (!entry.localSessionId || !this.hasFeishuPrivateChatBinding(entry.localSessionId)) actions.push(bindCardAction({
        text: "SwitchGroup",
        value: {
          action: "session_switch_group",
          sessionId: entry.reference,
          ...(searchTerm ? { searchTerm } : {}),
          page: String(page),
          contextKey,
        },
      }));
      const projectActions: TaskListCardAction[] = [bindCardAction({
        text: "New",
        value: {
          action: "session_new",
          sessionId: projectActionSource.reference,
          ...(searchTerm ? { searchTerm } : {}),
          page: String(page),
          contextKey,
        },
      }), bindCardAction({
        text: "NewGroup",
        value: {
          action: "session_new_group",
          sessionId: projectActionSource.reference,
          ...(searchTerm ? { searchTerm } : {}),
          page: String(page),
          contextKey,
        },
      })];
      actions.push(bindCardAction({
        text: "Fork",
        value: {
          action: "session_fork",
          sessionId: entry.reference,
          ...(searchTerm ? { searchTerm } : {}),
          page: String(page),
          contextKey,
        },
      }));
      actions.push(bindCardAction({
        text: "ForkGroup",
        value: {
          action: "session_fork_group",
          sessionId: entry.reference,
          ...(searchTerm ? { searchTerm } : {}),
          page: String(page),
          contextKey,
        },
      }));
      actions.push(bindCardAction({
        text: "Status",
        value: {
          action: "session_status",
          sessionId: entry.reference,
          contextKey,
        },
      }));
      actions.push(bindCardAction({
        text: "Turns",
        value: {
          action: "session_turns",
          sessionId: entry.reference,
          contextKey,
        },
      }));
      if (!entry.active) actions.push(bindCardAction({
        text: "Archive",
        value: {
          action: "session_archive",
          sessionId: entry.reference,
          ...(searchTerm ? { searchTerm } : {}),
          page: String(page),
          contextKey,
        },
      }));
      const title = truncateText(entry.title.replace(/\s+/gu, " ").trim() || "未命名任务", 56);
      const lastUserPrompt = sessionPromptPreview(entry.lastUserPrompt);
      return {
        project,
        projectActions,
        cardEntry: {
          reference: entry.reference,
          summary: `${offset + index + 1}. ${marker}${title} · ${entry.agentName}${entry.status === "待核实" ? " · 待核实" : ""}`,
          detailLines: [
            `**最新 Prompt**：${cardText(lastUserPrompt)}`,
            `<font color='grey'>最近更新：${cardText(entry.updatedLabel)}</font>`,
          ],
          stopAction,
          actions,
          current: entry.current,
        },
      };
    });
    const cardGroups: SessionTaskCardGroup[] = [];
    let currentProjectKey: string | undefined;
    for (const item of cardEntries) {
      const currentGroup = cardGroups.at(-1);
      if (currentGroup && currentProjectKey === item.project.key) {
        currentGroup.entries.push(item.cardEntry);
      } else {
        currentProjectKey = item.project.key;
        cardGroups.push({
          title: item.project.title,
          entries: [item.cardEntry],
          actions: item.projectActions,
        });
      }
    }
    const card = this.cardRenderer.renderSessionTaskListCard(
      searchTerm ? `任务列表：${searchTerm}` : "任务列表",
      activeCount > 0 ? `任务（${activeCount} 个活跃）` : "任务",
      cardGroups,
      [
        ...(remoteHint ? [remoteHint] : []),
        `第 ${page + 1} 页 · 每页 ${SESSION_PAGE_SIZE} 个任务${hasNext ? "" : ` · 当前共 ${entries.length} 个任务`}`,
        "",
        "> 项目菜单：**New** 新建任务，**NewGroup** 新建群。",
        "> 任务详情：**Switch** 切换，运行中任务可用 **Stop** 发送停止信号，**Fork** / **ForkGroup** 创建分支，**Status** 查看状态，**Archive** 归档。",
      ],
      [
        ...(hasPrevious ? [bindCardAction({
          text: "Previous",
          value: {
            action: "session_page",
            ...(searchTerm ? { searchTerm } : {}),
            page: String(page - 1),
            contextKey,
          },
        })] : []),
        ...(hasNext ? [bindCardAction({
          text: "Next",
          value: {
            action: "session_page",
            ...(searchTerm ? { searchTerm } : {}),
            page: String(page + 1),
            contextKey,
          },
        })] : []),
      ],
    );
    const bindings = [...cardActionBindings.values()];
    if (options.updateMessageId) {
      this.store.upsertCardActionBindings(options.updateMessageId, bindings);
      await this.outbound.updateInteractiveCard(contextKey, options.updateMessageId, card);
      this.store.retainCardActionBindings(options.updateMessageId, bindings.map((binding) => binding.token));
    } else {
      const messageId = await this.outbound.sendInteractiveCard(contextKey, card);
      if (messageId) {
        this.store.upsertCardActionBindings(messageId, bindings);
        this.store.retainCardActionBindings(messageId, bindings.map((binding) => binding.token));
      }
    }
  }

  private async listRemoteSessionsThroughCursor(
    runtime: AgentRuntime,
    searchTerm: string | undefined,
    limit: number,
  ): Promise<RemoteSessionPage> {
    const sessions: RemoteSessionSummary[] = [];
    const seenSessionIds = new Set<string>();
    const seenCursors = new Set<string>();
    let cursor: string | undefined;

    while (sessions.length < limit) {
      const page = await runtime.listRemoteSessions!({
        searchTerm,
        ...(cursor ? { cursor } : {}),
        limit: limit - sessions.length,
      });
      for (const session of page.sessions) {
        if (seenSessionIds.has(session.id)) continue;
        seenSessionIds.add(session.id);
        sessions.push(session);
      }

      const nextCursor = page.nextCursor?.trim() || undefined;
      if (!nextCursor) return { sessions };
      if (sessions.length >= limit) return { sessions, nextCursor };
      if (seenCursors.has(nextCursor)) {
        this.logger.warn({ cursor: nextCursor }, "App Server repeated a thread/list cursor; stopping pagination.");
        return { sessions };
      }
      seenCursors.add(nextCursor);
      cursor = nextCursor;
    }

    return { sessions };
  }

  private async refreshSessionsCardFromAction(
    action: CardAction,
    options: { page?: number } = {},
  ): Promise<void> {
    if (!action.messageId) return;
    const searchTerm = typeof action.value.searchTerm === "string" && action.value.searchTerm.trim()
      ? action.value.searchTerm
      : undefined;
    await this.listSessions(action.contextKey, searchTerm, {
      updateMessageId: action.messageId,
      page: options.page ?? parseSessionPage(action.value.page),
    });
  }

  private async refreshStatusCardFromAction(action: CardAction, forceSwitchTaskId?: string): Promise<void> {
    if (!action.messageId) return;
    const sessionId = typeof action.value.sessionId === "string" && action.value.sessionId.trim()
      ? action.value.sessionId
      : undefined;
    await this.status(action.contextKey, sessionId, {
      updateMessageId: action.messageId,
      forceSwitchTaskId,
    });
  }

  private findStoredSessionByReference(reference: string, contextKey?: string): SessionRecord | undefined {
    const scoped = parseRemoteSessionReference(reference);
    return scoped
      ? this.store.findSessionByRemoteSessionId(scoped.remoteSessionId, contextKey, scoped.agentName)
      : this.store.findSessionByRemoteSessionId(reference, contextKey);
  }

  private async resolveRemoteCodexSession(
    reference: string,
    options: { forFork?: boolean; view?: "metadata" | "latest" | "latest-full" } = {},
  ): Promise<AgentRemoteSession> {
    const scoped = parseRemoteSessionReference(reference);
    const candidates = scoped
      ? [[scoped.agentName, this.runtimes.forAgent(scoped.agentName)] as const]
      : this.runtimes.entries("codex");
    if (candidates.length === 0) throw new Error("未配置 App Server Agent。");

    const reads = await Promise.allSettled(candidates.map(async ([agentName, runtime]) => {
      if (runtime.kind !== "codex" || !runtime.readRemoteSession) {
        throw new Error(`Agent ${agentName} 不支持读取远端任务。`);
      }
      const remoteSessionId = scoped?.remoteSessionId ?? reference;
      return {
        agentName,
        runtime,
        remote: options.forFork && runtime.readRemoteForkSource
          ? await runtime.readRemoteForkSource(remoteSessionId)
          : await runtime.readRemoteSession(remoteSessionId, options.view ?? "latest"),
      } satisfies AgentRemoteSession;
    }));
    const matches = reads
      .filter((result): result is PromiseFulfilledResult<AgentRemoteSession> => result.status === "fulfilled")
      .map((result) => result.value);
    if (matches.length === 1) return matches[0]!;
    if (matches.length > 1) {
      throw new Error(`多个 Agent 中存在相同任务 ID：${reference}。请先使用 /sessions，再通过序号选择任务。`);
    }
    const details = reads
      .map((result, index) => result.status === "rejected"
        ? `${candidates[index]?.[0] ?? "unknown"}: ${runtimeErrorMessage(result.reason)}`
        : undefined)
      .filter((detail): detail is string => Boolean(detail))
      .join("；");
    throw new Error(`找不到 App Server 任务：${scoped?.remoteSessionId ?? reference}${details ? `（${details}）` : ""}`);
  }

  private async switchSession(contextKey: string, reference?: string): Promise<void> {
    this.store.getOrCreateUserContext(contextKey, this.config.defaults.agent!);
    const taskId = this.resolveSessionReference(contextKey, reference);
    const direct = this.store.getSession(taskId);
    if (direct?.status === "closed") {
      throw new Error(`找不到任务：${taskId}`);
    }
    await this.outbound.sendText(contextKey, SWITCH_TASK_STARTED_MESSAGE);
    const existing = direct ?? this.findStoredSessionByReference(taskId);
    if (existing) {
      const runtime = this.runtimes.forAgent(existing.agentName);
      await this.assertSessionTurnOwnership(existing, runtime);
      this.store.attachSessionToContext(contextKey, existing.localSessionId);
      this.store.setCurrentSession(contextKey, existing.localSessionId);
      this.outbound.registerSession(
        existing.localSessionId,
        contextKey,
        existing.title,
        existing.cwd,
        this.agentLabel(existing.agentName),
        existing.model,
        existing.modelProvider,
        existing.reasoningEffort,
      );
      await this.outbound.sendText(contextKey, `已切换到任务：${existing.title ?? existing.remoteSessionId ?? taskId}`);
      return;
    }

    const { agentName, remote } = await this.resolveRemoteCodexSession(taskId);
    if (remote.status === "active" || remote.lastTurnStatus === "inProgress") {
      throw new Error(`这个任务正在外部 Agent 中执行，当前不会切换。可使用 /status ${taskId} 查看进度。`);
    }
    if (!remote.cwd) throw new Error("这个 App Server 任务没有可用的工作目录，暂时无法切换。");
    const localSessionId = createId("sess");
    this.store.createSession({
      localSessionId,
      contextKey,
      agentName,
      cwd: remote.cwd,
      status: "ready",
    });
    this.store.updateRuntimeSession(localSessionId, {
      runtimeKind: "codex",
      remoteSessionId: remote.id,
      title: remote.title ?? remote.preview,
      permissionMode: "auto",
      lastTurnId: remote.lastTurnId,
      lastTurnStatus: mapRemoteTurnStatus(remote.lastTurnStatus),
    });
    this.store.setCurrentSession(contextKey, localSessionId);
    this.outbound.registerSession(
      localSessionId,
      contextKey,
      remote.title ?? remote.preview,
      remote.cwd,
      this.agentLabel(agentName),
      remote.model,
      remote.modelProvider,
      remote.reasoningEffort,
    );
    await this.outbound.sendText(
      contextKey,
      `已切换到任务：${remote.title ?? remote.preview ?? remote.id}。历史消息不会重新发送。`,
    );
  }

  private async stopSessionReference(contextKey: string, taskId: string): Promise<void> {
    const direct = this.store.getSession(taskId);
    if (direct) {
      if (direct.status === "closed") throw new Error(`找不到任务：${taskId}`);
      await this.cancelSession({ ...direct, contextKey });
      return;
    }

    const existing = this.findStoredSessionByReference(taskId);
    if (existing) {
      await this.cancelSession({ ...existing, contextKey });
      return;
    }

    const { runtime, remote } = await this.resolveRemoteCodexSession(taskId);
    if (!runtime.readRemoteSession || !runtime.interruptRemoteTurn) {
      throw new Error("当前 App Server Agent 不支持停止外部任务。");
    }
    const turnId = remote.status === "active" || remote.lastTurnStatus === "inProgress"
      ? remote.lastTurnId
      : undefined;
    if (!turnId) {
      await this.outbound.sendText(contextKey, "当前没有正在执行的任务。");
      return;
    }
    await runtime.interruptRemoteTurn(remote.id, turnId);
    this.store.audit(contextKey, "turn_interrupt_sent", {
      remoteSessionId: remote.id,
      turnId,
      source: "sessions_card",
    });
    await this.outbound.sendText(contextKey, TURN_STOP_REQUESTED_MESSAGE);
  }

  private async archiveSessionReference(
    contextKey: string,
    reference: string,
    options: { announce: boolean; source: "cli" | "command" | "dismiss" | "sessions_card" | "workspace" },
  ): Promise<{ localSessionId: string; remoteSessionId: string; title: string }> {
    const taskId = this.resolveSessionReference(contextKey, reference);
    const direct = this.store.getSession(taskId);
    if (direct?.status === "closed") throw new Error(`任务已经归档：${direct.title ?? taskId}`);
    const local = direct ?? this.findStoredSessionByReference(taskId);
    const workspace = options.source === "workspace";
    if (local && !workspace && this.isWorkspaceTaskArchiving(local.localSessionId)) throw new Error("任务正在归档，请稍后重试。");
    const localArchive = workspace && local && !this.isCodexSession(local)
      && agentCapabilities(this.runtimes.forAgent(local.agentName)).workspace;
    if (local && !localArchive && (!this.isCodexSession(local) || !local.remoteSessionId && !workspace)) {
      throw new Error("当前 Agent 不支持归档任务。");
    }
    if (local && (
      local.status === "running"
      || Boolean(this.runtimes.forAgent(local.agentName).getSession(local.localSessionId)?.activeTurnId)
    )) {
      throw new Error("任务正在执行，无法归档。请先停止任务或等待本轮完成。");
    }
    if (local && (this.store.countQueuedPrompts(local.localSessionId) > 0
      || workspace && this.store.listQueuedPromptDispatches(local.localSessionId).length > 0)) {
      throw new Error("任务仍有排队消息，无法归档。请先处理或取消排队消息。");
    }

    if (options.source !== "dismiss" && !workspace) {
      await this.outbound.sendText(contextKey, ARCHIVE_TASK_STARTED_MESSAGE);
    }

    const wasCurrent = Boolean(local && this.store.getUserContext(contextKey)?.currentSessionId === local.localSessionId);
    let title = local?.title, agentName: string, remoteSessionId: string;
    if (workspace && local && (!local.remoteSessionId || this.store.inMemory || localArchive)) {
      agentName = local.agentName; remoteSessionId = local.remoteSessionId ?? "";
      const runtime = this.runtimes.forAgent(agentName);
      if ((this.store.inMemory || localArchive) && runtime.getSession(local.localSessionId)) await runtime.closeSession(local.localSessionId);
    } else {
      const remoteReference = local ? remoteSessionReference(local.agentName, local.remoteSessionId!) : taskId;
      const { runtime, remote, agentName: remoteAgentName } = await this.resolveRemoteCodexSession(remoteReference, { view: "metadata" });
      if (isRemoteSessionActive(remote)) {
        throw new Error("任务正在执行，无法归档。请先停止任务或等待本轮完成。");
      }
      if (!runtime.archiveRemoteSession) throw new Error(`Agent ${remoteAgentName} 不支持归档任务。`);
      const allowUnmaterialized = Boolean(local && !local.lastTurnId && !local.lastTurnStatus
        && !this.store.hasTurnAttemptsForSession(local.localSessionId)
        && !this.store.getForkHistorySource(local.localSessionId)
        && this.store.listTaskTurnGraphIndex(local.localSessionId).length === 0);
      await runtime.archiveRemoteSession(remote.id, { allowUnmaterialized });
      title ??= remote.title ?? remote.preview;
      agentName = remoteAgentName; remoteSessionId = remote.id;
    }
    title ??= remoteSessionId || taskId;
    if (local) {
      this.store.archiveSession(local.localSessionId);
      this.outbound.unregisterSession(local.localSessionId);
    }
    this.store.audit(contextKey, "session_archived", {
      ...(local ? { localSessionId: local.localSessionId } : {}),
      ...(remoteSessionId ? { remoteSessionId } : {}),
      agentName,
      source: options.source,
    });
    if (options.announce) {
      await this.outbound.sendText(
        contextKey,
        wasCurrent
          ? `已归档任务：${title}\n当前会话已没有绑定任务，直接发送消息即可创建新任务。`
          : `已归档任务：${title}`,
      );
    }
    return {
      localSessionId: local?.localSessionId ?? "",
      remoteSessionId,
      title,
    };
  }

  private async openDismissGroupCard(contextKey: string, userId?: string): Promise<void> {
    const groupContextKey = this.dismissibleGroupContextKey(contextKey);
    if (!userId) throw new Error("无法识别当前用户，不能发起解散群操作。");
    const session = this.requireCurrentSession(groupContextKey);
    await this.outbound.sendInteractiveCard(groupContextKey, this.cardRenderer.renderDismissGroupConfirmation({
      contextKey: groupContextKey,
      sessionId: session.localSessionId,
      taskTitle: session.title ?? session.remoteSessionId ?? session.localSessionId,
      requestedBy: userId,
    }));
  }

  private assertDismissGroupRequester(action: CardAction): void {
    const requestedBy = String(action.value.requestedBy ?? "");
    if (!requestedBy || !action.userId || action.userId !== requestedBy) {
      throw new Error("只有发起解散操作的用户可以点击这张卡片。");
    }
  }

  private async dismissGroupAndArchiveTask(
    contextKey: string,
    localSessionId: string,
    source: "cli" | "command",
  ): Promise<{ localSessionId: string; remoteSessionId: string; title: string; chatId: string }> {
    const groupContextKey = this.dismissibleGroupContextKey(contextKey);
    const session = this.store.getSessionForContext(localSessionId, groupContextKey);
    if (!session) throw new Error("解散群卡片已失效，请重新发送 /dismiss。");

    const currentSessionId = this.store.getUserContext(groupContextKey)?.currentSessionId;
    if (session.status !== "closed" && currentSessionId !== localSessionId) {
      throw new Error("当前任务已经切换，解散群卡片已失效，请重新发送 /dismiss。");
    }
    this.assertNoOtherActiveGroupTasks(groupContextKey, localSessionId);

    const archived = session.status === "closed"
      ? {
          localSessionId: session.localSessionId,
          remoteSessionId: session.remoteSessionId ?? session.acpSessionId ?? "",
          title: session.title ?? session.remoteSessionId ?? session.localSessionId,
        }
      : await this.archiveSessionReference(groupContextKey, localSessionId, {
          announce: false,
          source: "dismiss",
        });
    const chatId = groupContextKey.slice("chat_id:".length);
    try {
      await this.outbound.deleteGroup(groupContextKey, chatId);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`当前任务已归档，但解散群失败：${message}`);
    }

    const detachedSessionIds = this.store.removeChatContext(groupContextKey);
    for (const detachedSessionId of detachedSessionIds) {
      const linked = this.store.getSession(detachedSessionId);
      const routedContextKey = this.outbound.getSessionContextKey(detachedSessionId) ?? linked?.contextKey;
      if (routedContextKey && baseChatContextKey(routedContextKey) === groupContextKey) {
        this.outbound.unregisterSession(detachedSessionId);
      }
    }
    this.store.audit(groupContextKey, "group_dismissed", {
      chatId,
      localSessionId,
      remoteSessionId: archived.remoteSessionId,
      source,
    });
    return { ...archived, chatId };
  }

  private assertNoOtherActiveGroupTasks(contextKey: string, dismissedSessionId: string): void {
    const active = this.store.listSessionsForChat(contextKey).find((session) => (
      session.localSessionId !== dismissedSessionId
      && session.status !== "closed"
      && (
        session.status === "running"
        || Boolean(this.runtimes.forAgent(session.agentName).getSession(session.localSessionId)?.activeTurnId)
        || this.store.countQueuedPrompts(session.localSessionId) > 0
      )
    ));
    if (active) {
      throw new Error(`群内任务仍在执行或有排队消息，暂时不能解散：${active.title ?? active.localSessionId}`);
    }
  }

  private dismissibleGroupContextKey(contextKey: string): string {
    if (isThreadContextKey(contextKey)) {
      throw new Error("/dismiss 不能在话题中使用，请回到群聊正文后重试。");
    }
    const groupContextKey = baseChatContextKey(contextKey);
    if (!groupContextKey.startsWith("chat_id:") || this.store.getChatContext(groupContextKey)?.chatType !== "group") {
      throw new Error("/dismiss 仅适用于普通群聊。");
    }
    return groupContextKey;
  }

  private resolveSessionReference(contextKey: string, reference?: string): string {
    if (reference === undefined) {
      const previous = this.store.getOrCreateUserContext(contextKey, this.config.defaults.agent!).previousSessionId;
      if (!previous) throw new Error("没有可切换的上一个任务。请先使用 /new 创建任务，或使用 /switch <序号或任务 ID> 切换任务。");
      return previous;
    }
    if (!/^\d+$/.test(reference)) return reference;
    const position = Number(reference);
    const listing = this.lastSessionListings.get(contextKey);
    if (!listing) throw new Error("请先发送 /sessions 获取任务列表，再使用任务序号。");
    if (!Number.isSafeInteger(position) || position < 1 || position > listing.length) {
      throw new Error(`任务序号超出范围：${reference}。当前列表共有 ${listing.length} 项，请重新发送 /sessions。`);
    }
    return listing[position - 1]!;
  }

  private async assertSessionTurnOwnership(
    record: SessionRecord,
    runtime: AgentRuntime,
  ): Promise<RemoteSessionActivity | undefined> {
    if (this.store.inMemory || runtime.kind !== "codex" || !record.remoteSessionId || !runtime.readRemoteSession) return;
    if (runtime.inspectRemoteSessionActivity) {
      let activity: RemoteSessionActivity;
      try {
        activity = await runtime.inspectRemoteSessionActivity(record.remoteSessionId);
      } catch (error) {
        if (!record.lastTurnId && isUnmaterializedCodexThreadError(error)) return { active: false };
        throw error;
      }
      const localActiveTurnId = runtime.getSession(record.localSessionId)?.activeTurnId;
      const runtimeOwnsActiveTurn = Boolean(localActiveTurnId)
        && (!this.settingsOnlySessions.has(record.localSessionId) || Boolean(activity.activeTurnId))
        && (!activity.activeTurnId || activity.activeTurnId === localActiveTurnId);
      const persistedTurnMatches = record.status === "running"
        && record.lastTurnStatus === "running"
        && Boolean(record.lastTurnId)
        && activity.activeTurnId === record.lastTurnId;
      const botOwnsActiveTurn = runtimeOwnsActiveTurn || persistedTurnMatches;
      if (activity.active && !botOwnsActiveTurn) {
        throw new ThreadOccupiedError(activity.writerLockPath);
      }
      return activity;
    }
    let remote: RemoteSessionSummary;
    try {
      remote = await runtime.readRemoteSession(record.remoteSessionId);
    } catch (error) {
      // App Server does not materialize a new thread until its first user message.
      // Such a thread has no turn to take over, so allow turn/start to create it.
      if (!record.lastTurnId && isUnmaterializedCodexThreadError(error)) return;
      throw error;
    }
    const botOwnsActiveTurn = isBotOwnedActiveTurn(record, remote);
    if ((remote.status === "active" || remote.lastTurnStatus === "inProgress") && !botOwnsActiveTurn) {
      throw new ThreadOccupiedError();
    }
    return undefined;
  }

  private async setDefaultAgent(
    contextKey: string,
    agentName: string,
    options: ExecutionSettingsCardOptions = {},
  ): Promise<void> {
    this.ensureAgent(agentName);
    this.store.getOrCreateUserContext(contextKey, this.config.defaults.agent!);
    this.store.setDefaultAgent(contextKey, agentName);
    if (Object.keys(this.config.agents).length <= 1) {
      await this.outbound.sendText(contextKey, `当前 Agent：${agentName}\n当前没有其他 Agent 可以切换。`);
      return;
    }
    await this.openExecutionSettings(contextKey, "agent", {
      ...options,
      notice: `默认 Agent 已切换为 ${cardCode(agentName)}，从下一次新建任务生效。`,
    });
  }

  private async status(
    contextKey: string,
    sessionId?: string,
    options: StatusCardOptions = {},
  ): Promise<void> {
    const context = this.store.getOrCreateUserContext(contextKey, this.config.defaults.agent!);
    const targetSessionId = sessionId === undefined ? undefined : this.resolveSessionReference(contextKey, sessionId);
    let current: SessionRecord | undefined;
    if (targetSessionId) {
      const direct = this.store.getSession(targetSessionId);
      current = direct
        ? { ...direct, contextKey }
        : this.findStoredSessionByReference(targetSessionId, contextKey);
      if (!current) {
        await this.statusForCodexTask(contextKey, targetSessionId, options);
        return;
      }
    } else {
      current = context.currentSessionId ? this.store.getSession(context.currentSessionId) : undefined;
    }

    let remote: RemoteSessionSummary | undefined;
    let metrics: RemoteSessionMetrics | undefined;
    if (current?.status === "running") {
      const runtime = this.runtimes.forAgent(current.agentName);
      if (runtime.getSession(current.localSessionId)) {
        try {
          remote = (await runtime.synchronizeSession(current.localSessionId)).remoteSummary;
          current = this.store.getSession(current.localSessionId) ?? current;
        } catch (error) {
          if (error instanceof CodexVersionError) throw error;
          this.logger.warn({ error, sessionId: current.localSessionId }, "Failed to synchronize task status.");
        }
      }
    }
    const localCurrent = current;
    let goal: RuntimeGoal | undefined;
    if (current?.remoteSessionId) {
      const runtime = this.runtimes.forAgent(current.agentName);
      if (!remote && runtime.readRemoteSession) {
        try {
          remote = await runtime.readRemoteSession(current.remoteSessionId, "latest-full");
        } catch (error) {
          if (error instanceof CodexVersionError) throw error;
          this.logger.warn({ error, sessionId: current.localSessionId }, "Failed to inspect App Server task status.");
        }
      }
      if (runtime.kind === "codex" && runtime.getGoal && this.canInspectGoal(current, runtime)) {
        try {
          const loaded = runtime.getSession(current.localSessionId) ?? (await this.loadSession(current)).session;
          goal = await runtime.getGoal(loaded.localSessionId);
        } catch (error) {
          this.logger.warn({ error, sessionId: current.localSessionId }, "Failed to inspect Agent goal status.");
        }
      }
      if (runtime.readRemoteSessionMetrics) {
        try {
          metrics = await runtime.readRemoteSessionMetrics(current.remoteSessionId);
        } catch (error) {
          this.logger.warn({ error, sessionId: current.localSessionId }, "Failed to inspect App Server task metrics.");
        }
      }
    }

    if (current) current = mergeRemoteTaskStatus(current, remote);

    const taskLines: string[] = [];
    let snapshot: TurnViewState | undefined;
    let activeTurnId: string | undefined;
    let queued = 0;
    if (!current) {
      taskLines.push(isThreadContextKey(contextKey)
        ? unboundThreadTaskMessage()
        : "无。直接发送消息即可创建一个未指定项目的 Agent 任务。");
    } else {
      const agent = this.ensureAgent(current.agentName);
      const runtimeSession = this.runtimes.forAgent(current.agentName).getSession(current.localSessionId);
      activeTurnId = runtimeSession?.activeTurnId;
      const remoteActive = isRemoteSessionActive(remote);
      activeTurnId = remoteActive ? remote?.lastTurnId ?? activeTurnId : activeTurnId;
      queued = this.store.countQueuedPrompts(current.localSessionId);
      snapshot = turnViewSnapshot(current.lastTurnId ? this.store.getTurnSnapshot(current.lastTurnId) : undefined);
      const waitingForApproval = snapshot?.turnId === current.lastTurnId && snapshot?.status === "waiting_for_approval";
      const statusLabel = current.lastTurnStatus === "unknown" ? "待核实" : waitingForApproval ? "等待确认"
        : remoteActive && remote && localCurrent && !isBotOwnedActiveTurn(localCurrent, remote)
          ? "外部执行中"
          : sessionStatusLabel(current.status, activeTurnId);
      const resultLabel = current.lastTurnStatus === "unknown" ? "待核实" : waitingForApproval ? "等待确认" : remoteActive
        ? "执行中"
        : remoteTurnStatusLabel(remote?.lastTurnStatus ?? current.lastTurnStatus);
      taskLines.push(
        `**标题**：${cardCode(current.title ?? "未命名任务")}`,
        `**工作目录**：${cardCode(current.cwd)}`,
        `**Provider / 模型 / 思考强度**：${cardCode(current.modelProvider ?? "Agent 默认")} / ${cardCode(current.model ?? "默认")} / ${cardCode(current.reasoningEffort ?? "自动")}`,
        `**状态 / 最近结果**：${statusLabel} / ${resultLabel}`,
        `**Agent**：${cardCode(agent.title)}`,
        `**权限 / 任务范围**：${current.permissionMode === "confirm" ? "执行前确认" : "自动执行"} / ${detectProjectlessWorkspace(current.cwd) ? "未指定项目" : "指定项目"}`,
        `**App Server 任务 ID**：${cardCode(current.remoteSessionId ?? "尚未创建")}`,
        statusTaskMetricsLine(metrics?.turnCount ?? this.store.countTaskTurns(current.localSessionId), metrics?.storageBytes),
        `**当前执行 / 排队消息**：${activeTurnId ? cardCode(activeTurnId) : "无"} / ${queued} 条`,
        `**创建时间 / 最近活动**：${formatStatusTime(current.createdAt)} / ${formatStatusTime(current.updatedAt)}`,
      );
    }

    const sections: CardSection[] = [
      { title: targetSessionId ? "指定任务" : "当前任务", lines: taskLines },
      ...(current ? [{
        title: "Goal",
        lines: goal ? goalDetailLines(goal) : ["未设置。"],
      }] : []),
      ...(current ? [{
        title: "最终结果",
        lines: finalResultLines(snapshot, remote),
      }] : []),
      ...(current ? [{
        title: "执行详情",
        lines: executionDetailLines(localCurrent ?? current, snapshot, remote, activeTurnId, queued),
        collapsible: true,
        elementId: "status_execution_details",
      }] : []),
      {
        title: "Agent Bot",
        lines: [
          `**默认 Agent / 保活**：${cardCode(context.defaultAgent)} / ${this.lifecycle?.supervised ? "已启用" : "未启用"}`,
          "**交互方式**：普通消息继续当前任务；/new 创建新任务；/help 查看命令。",
        ],
      },
    ];
    const title = targetSessionId && current
      ? `Agent 状态：${truncateText((current.title ?? current.remoteSessionId ?? current.localSessionId).replace(/\s+/g, " "), 40)}`
      : "Agent 状态";
    const taskId = current?.remoteSessionId
      ? remoteSessionReference(current.agentName, current.remoteSessionId)
      : current?.localSessionId;
    const isCurrent = Boolean(current && current.localSessionId === context.currentSessionId);
    const remoteActive = isRemoteSessionActive(remote);
    const botOwnsActiveTurn = Boolean(localCurrent && remote && isBotOwnedActiveTurn(localCurrent, remote));
    const active = Boolean(activeTurnId || current?.status === "running" || remoteActive);
    const forceSwitch = Boolean(taskId && (
      options.forceSwitchTaskId === taskId
      || options.forceSwitchTaskId === current?.remoteSessionId
    ));
    const taskActions: TaskListCardAction[] = !taskId ? []
      : remoteActive && !botOwnsActiveTurn && !forceSwitch
        ? [statusCardAction("Stop", "danger", "session_stop", taskId, contextKey)]
        : isCurrent && active && !forceSwitch
          ? [statusCardAction("Stop", "danger", "session_stop", taskId, contextKey)]
          : !isCurrent
            ? [statusCardAction("Switch", "default", "session_switch", taskId, contextKey)]
            : [];
    const actions: TaskListCardAction[] = [
      statusRefreshAction(taskId, contextKey),
      ...taskActions,
      ...this.statusPreviewActions(contextKey, activeTurnId ?? current?.lastTurnId, current?.remoteSessionId ? {
        agentName: current.agentName, remoteSessionId: current.remoteSessionId, localSessionId: current.localSessionId,
      } : undefined),
    ];
    const card = this.cardRenderer.renderSectionsCard(title, sections, actions);
    if (options.updateMessageId) await this.outbound.updateInteractiveCard(contextKey, options.updateMessageId, card);
    else await this.outbound.sendInteractiveCard(contextKey, card);
  }

  private statusPreviewActions(
    contextKey: string,
    turnId?: string,
    source?: { agentName: string; remoteSessionId: string; localSessionId?: string },
  ): TaskListCardAction[] {
    if (!turnId || turnId.startsWith("pending_")) return [];
    if (source && this.runtimes.forAgent(source.agentName).readRemoteTurn) {
      this.store.saveTurnRuntimeOrigin(turnId,
        source.localSessionId ?? remoteSessionReference(source.agentName, source.remoteSessionId),
        source.agentName, source.remoteSessionId);
    }
    const url = this.outbound.getTurnPreviewUrl(contextKey, turnId);
    return url ? [{ text: "Preview", value: {}, url }] : [];
  }

  private async statusForCodexTask(
    contextKey: string,
    reference: string,
    options: StatusCardOptions = {},
  ): Promise<void> {
    const { agentName, remote } = await this.resolveRemoteCodexSession(reference, { view: "latest-full" });
    const runtime = this.runtimes.forAgent(agentName);
    let metrics: RemoteSessionMetrics | undefined;
    if (runtime.readRemoteSessionMetrics) {
      try {
        metrics = await runtime.readRemoteSessionMetrics(remote.id);
      } catch (error) {
        this.logger.warn({ error, remoteSessionId: remote.id }, "Failed to inspect App Server task metrics.");
      }
    }
    const actionReference = remoteSessionReference(agentName, remote.id);
    const sections: CardSection[] = [
      {
        title: "指定任务",
        lines: [
          `**标题**：${cardCode(remote.title ?? remote.preview ?? "未命名任务")}`,
          `**工作目录**：${cardCode(remote.cwd || "目录未知")}`,
          `**状态 / 当前任务**：${remoteSessionDetailStatus(remote)} / 未切换`,
          `**Agent**：${cardCode(agentName)}`,
          `**App Server 任务 ID**：${cardCode(remote.id)}`,
          statusTaskMetricsLine(metrics?.turnCount, metrics?.storageBytes),
          `**最近回合**：${cardCode(remote.lastTurnId ?? "无")}　${remoteTurnStatusLabel(remote.lastTurnStatus)}`,
          `**创建时间 / 最近活动**：${formatRemoteTime(remote.createdAt)} / ${formatRemoteTime(latestRemoteTimestamp(remote.recencyAt, remote.updatedAt))}`,
        ],
      },
      { title: "最终结果", lines: finalResultLines(undefined, remote) },
      {
        title: "执行详情",
        lines: [
          `**当前 / 最后步骤**：${statusExcerpt(remote.lastActivity ?? remoteStatusStep(remote), 500)}`,
          isRemoteSessionActive(remote)
            ? "外部 Agent 正在执行；Agent Bot 只读取状态，不会接管。"
            : `发送 **/switch ${cardText(remote.id)}** 切换到此任务。`,
        ],
        collapsible: true,
        elementId: "status_execution_details",
      },
    ];
    const title = `Agent 状态：${truncateText((remote.title ?? remote.preview ?? remote.id).replace(/\s+/g, " "), 40)}`;
    const showStop = isRemoteSessionActive(remote)
      && options.forceSwitchTaskId !== actionReference
      && options.forceSwitchTaskId !== remote.id;
    const actions = [
      statusRefreshAction(actionReference, contextKey),
      statusCardAction(
        showStop ? "Stop" : "Switch",
        showStop ? "danger" : "default",
        showStop ? "session_stop" : "session_switch",
        actionReference,
        contextKey,
      ),
      ...this.statusPreviewActions(contextKey, remote.lastTurnId, { agentName, remoteSessionId: remote.id }),
    ];
    const card = this.cardRenderer.renderSectionsCard(title, sections, actions);
    if (options.updateMessageId) await this.outbound.updateInteractiveCard(contextKey, options.updateMessageId, card);
    else await this.outbound.sendInteractiveCard(contextKey, card);
  }

  private async executeHelpCommandAction(
    action: CardAction,
    contextKey: string,
    replyTarget?: MessageReplyTarget,
  ): Promise<void> {
    const commandText = typeof action.value.command === "string"
      ? action.value.command.trim()
      : "";
    if (!HELP_DEFAULT_COMMANDS.has(commandText)) {
      throw new Error("帮助卡片中的命令无效，请发送 /help 获取最新卡片。");
    }
    const command = this.router.parse(commandText);
    await this.execute(
      contextKey,
      command,
      undefined,
      replyTarget,
      undefined,
      action.userId,
    );
  }

  private async help(contextKey: string): Promise<void> {
    let sent = 0;
    try {
      for (const card of HELP_CARDS) {
        await this.outbound.sendInteractiveCard(contextKey, this.cardRenderer.renderHelpCard(contextKey, card));
        sent++;
      }
    } catch (cardError) {
      this.logger.warn(
        { error: cardError, contextKey, command: "help", phase: "help_card_send" },
        "Failed to send the help card; falling back to plain text.",
      );
      try {
        await this.outbound.sendText(contextKey, renderPlainHelp(sent));
      } catch (textError) {
        throw new AggregateError(
          [cardError, textError],
          "帮助卡片和纯文本帮助均发送失败。",
        );
      }
    }
  }

  private async setGroupMute(contextKey: string, enabled: boolean): Promise<void> {
    const chatContextKey = baseChatContextKey(contextKey);
    const chat = this.store.getChatContext(chatContextKey);
    if (chat?.chatType !== "group") {
      throw new Error("/mute 仅适用于群聊。");
    }
    this.store.setChatRequiresMention(chatContextKey, enabled);
    await this.outbound.sendText(
      contextKey,
      enabled
        ? "已开启当前群的静音模式。之后只有 @ 机器人的消息会被处理；普通提问会补充当前群/话题近期文字和图片（最多 20 条、6 张图片）。发送 @机器人 /mute off 可恢复自动响应并关闭自动补充。"
        : "已关闭当前群的静音模式。机器人将恢复自动响应群消息。",
    );
  }

  private requireControlSession(localSessionId: string): SessionRecord {
    const record = this.store.getSession(localSessionId);
    if (!record || record.status === "closed") throw new Error(`Task not found: ${localSessionId}`);
    return record;
  }

  isWorkspaceTaskArchiving(localSessionId: string): boolean {
    return this.archivingWorkspaceTasks.has(localSessionId);
  }

  private assertTaskAcceptsWork(localSessionId: string): void {
    if (this.releasingWorkspaceTasks.has(localSessionId)) throw new TurnNotSubmittedError("会话正在释放，请稍后重试。");
    if (this.store.isPausedForRestart(localSessionId)) throw new TurnNotSubmittedError("任务已暂停，等待重启后继续。");
    if (this.isWorkspaceTaskArchiving(localSessionId)) throw new TurnNotSubmittedError("任务正在归档，请稍后重试。");
    if (this.store.getSession(localSessionId)?.status === "closed") throw new TurnNotSubmittedError("任务已归档。");
  }

  private controlSessionContextKey(record: SessionRecord): string {
    return this.outbound.getSessionContextKey(record.localSessionId)
      ?? (!isWorkspaceContextKey(record.contextKey) && record.lastTurnId ? this.store.getTurnContextKey(record.lastTurnId) : undefined)
      ?? record.contextKey;
  }

  controlWorkspaceFeishuContext(record: SessionRecord, preferred?: string): string | undefined {
    const bindings = this.store.listSessionContextKeys(record.localSessionId);
    const candidates = [preferred, this.controlSessionContextKey(record), record.contextKey, ...bindings]
      .filter((key): key is string => Boolean(key && bindings.includes(key)));
    return candidates.find(key => this.isFeishuGroupContext(key))
      ?? candidates.find(key => this.isFeishuPrivateChatContext(key));
  }

  private workspaceSessionContextKey(record: SessionRecord, preferred?: string): string {
    const feishu = this.controlWorkspaceFeishuContext(record, preferred);
    if (feishu) return feishu;
    const contextKey = workspaceContextKey(record.localSessionId);
    if (!this.store.getSessionForContext(record.localSessionId, contextKey)) this.store.attachSessionToContext(contextKey, record.localSessionId);
    return contextKey;
  }

  private isFeishuGroupContext(contextKey: string): boolean {
    return this.store.getChatContext(baseChatContextKey(contextKey))?.chatType === "group";
  }

  private hasFeishuPrivateChatBinding(localSessionId: string): boolean {
    return this.store.listSessionContextKeys(localSessionId).some(key => this.isFeishuPrivateChatContext(key));
  }

  private isFeishuPrivateChatContext(contextKey: string): boolean {
    return contextKey.startsWith("chat_id:") && this.store.getChatContext(contextKey)?.chatType === "p2p";
  }

  private controlSessionReplyTarget(record: SessionRecord, contextKey?: string): MessageReplyTarget | undefined {
    if (contextKey && !isThreadContextKey(contextKey)) return undefined;
    const routed = !contextKey || this.outbound.getSessionContextKey(record.localSessionId) === contextKey
      ? this.outbound.getSessionReplyTarget(record.localSessionId) : undefined;
    if (routed) return routed;
    const snapshot = record.lastTurnId && (!contextKey || this.store.getTurnContextKey(record.lastTurnId) === contextKey)
      ? turnViewSnapshot(this.store.getTurnSnapshot(record.lastTurnId))
      : undefined;
    const messageId = contextKey ? this.store.findLatestMessageIdForSession(record.localSessionId, contextKey) : undefined;
    return snapshot?.replyTarget ?? (messageId ? { messageId, replyInThread: true } : undefined);
  }

  private ensureAgent(agentName: string) {
    const agent = this.config.agents[agentName];
    if (!agent) throw new Error(`未知 agent：${agentName}`);
    return agent;
  }

  private agentLabel(agentName: string): string {
    return this.ensureAgent(agentName).title;
  }

  private isCodexSession(session: SessionRecord): boolean {
    if (session.runtimeKind) return session.runtimeKind === "codex";
    return this.config.agents[session.agentName]?.kind === "app-server";
  }

  private currentSession(contextKey: string): SessionRecord | undefined {
    const context = this.store.getOrCreateUserContext(contextKey, this.config.defaults.agent!);
    return context.currentSessionId
      ? this.store.getSessionForContext(context.currentSessionId, contextKey)
      : undefined;
  }

  private inheritedNewTaskCwd(contextKey: string): string | undefined {
    const current = this.currentSession(contextKey);
    if (!current) return this.store.getUserContext(contextKey)?.boundProjectCwd;
    return detectProjectlessWorkspace(current.cwd)
      ? createProjectlessWorkspace().cwd
      : current.cwd;
  }

  private inheritedExecutionSettings(contextKey: string, agentName: string): SessionExecutionSettings {
    const current = this.currentSession(contextKey);
    if (!current || current.agentName !== agentName) return {};
    return {
      modelProvider: current.modelProvider,
      model: current.model,
      modelBackendVariant: current.modelBackendVariant,
      reasoningEffort: current.reasoningEffort,
      permissionMode: current.permissionMode,
    };
  }

  private currentProjectCwd(contextKey: string): string | undefined {
    const current = this.currentSession(contextKey);
    return current && !detectProjectlessWorkspace(current.cwd) ? current.cwd : undefined;
  }

  private requireCurrentSession(contextKey: string): SessionRecord {
    const record = this.currentSession(contextKey);
    if (!record) {
      throw new Error(isThreadContextKey(contextKey)
        ? unboundThreadTaskMessage()
        : "当前没有任务，直接发送一条消息即可自动创建。");
    }
    return record;
  }

  private requireSession(contextKey: string, sessionId: string): SessionRecord {
    const record = this.store.getSessionForContext(sessionId, contextKey);
    if (!record) throw new Error(`找不到任务：${sessionId}`);
    return record;
  }

  private async requestAppServerRelease(
    contextKey: string,
    requestedRecord?: SessionRecord,
  ): Promise<{
    agentName: string;
    status: "waiting" | "released" | "failed";
    blockingTaskCount: number;
    error?: string;
  }> {
    const record = requestedRecord ?? this.requireCurrentSession(contextKey);
    const runtime = this.runtimes.forAgent(record.agentName);
    if (!this.isCodexSession(record) || runtime.kind !== "codex" || !runtime.release) {
      throw new Error("当前 Agent 不使用可释放的 App Server。");
    }

    let schedule = this.appServerReleaseSchedules.get(record.agentName);
    const created = !schedule;
    if (!schedule) {
      const blockers = this.appServerReleaseBlockers(record.agentName, runtime);
      const blockingTaskCount = blockers.length;
      schedule = {
        id: this.nextAppServerReleaseScheduleId++,
        agentName: record.agentName,
        runtime,
        status: "waiting",
        blockingTaskCount,
        blockingTaskTitles: this.appServerReleaseTaskTitles(blockers),
        targets: new Map(),
        forced: false,
      };
      this.appServerReleaseSchedules.set(record.agentName, schedule);
    }

    try {
      const messageId = await this.outbound.sendInteractiveCard(
        contextKey,
        this.cardRenderer.renderAppServerRelease(this.appServerReleaseCardView(schedule, contextKey)),
      );
      if (messageId) {
        schedule.targets.set(`${contextKey}\u0000${messageId}`, { contextKey, messageId });
      }
    } catch (error) {
      if (created && schedule.targets.size === 0) {
        this.clearAppServerReleaseSchedule(schedule);
      }
      throw error;
    }

    this.armAppServerReleaseCheck(schedule);
    return {
      agentName: schedule.agentName,
      status: schedule.status === "failed" ? "failed" : schedule.status === "released" ? "released" : "waiting",
      blockingTaskCount: schedule.blockingTaskCount,
      ...(schedule.error ? { error: schedule.error } : {}),
    };
  }

  private async releaseAppServerNow(action: CardAction): Promise<void> {
    const scheduleId = Number(action.value.scheduleId);
    const agentName = typeof action.value.agentName === "string" ? action.value.agentName : "";
    const schedule = this.appServerReleaseSchedules.get(agentName);
    if (!Number.isSafeInteger(scheduleId) || !schedule || schedule.id !== scheduleId || schedule.status !== "waiting") {
      throw new Error("释放卡片已失效，请重新发送 /release。");
    }
    await this.performAppServerRelease(schedule);
  }

  private async cancelAppServerRelease(action: CardAction): Promise<void> {
    const scheduleId = Number(action.value.scheduleId);
    const agentName = typeof action.value.agentName === "string" ? action.value.agentName : "";
    const schedule = this.appServerReleaseSchedules.get(agentName);
    const cancellable = schedule?.status === "waiting"
      || (schedule?.status === "releasing" && schedule.releaseStarted !== true);
    if (!Number.isSafeInteger(scheduleId) || !schedule || schedule.id !== scheduleId || !cancellable) {
      throw new Error("释放卡片已失效，请重新发送 /release。");
    }
    const pendingRelease = schedule.inFlight;
    schedule.status = "cancelled";
    if (schedule.timer) {
      clearTimeout(schedule.timer);
      schedule.timer = undefined;
    }
    if (pendingRelease) await pendingRelease;
    await this.publishAppServerReleaseSchedule(schedule);
    this.clearAppServerReleaseSchedule(schedule);
  }

  private appServerReleaseBlockers(agentName: string, runtime: AgentRuntime): SessionRecord[] {
    return this.store.listAllSessions().filter((session) => {
      if (session.agentName !== agentName || session.status === "closed") return false;
      return session.status === "starting"
        || session.status === "running"
        || this.store.countQueuedPrompts(session.localSessionId) > 0
        || this.queuedPromptStarts.has(session.localSessionId)
        || this.sessionLoads.has(session.localSessionId)
        || Boolean(runtime.getSession(session.localSessionId)?.activeTurnId);
    });
  }

  private appServerReleaseTaskTitles(blockers: SessionRecord[]): string[] {
    return blockers.map((session) => session.title?.trim() || "未命名任务");
  }

  private armAppServerReleaseCheck(schedule: AppServerReleaseSchedule): void {
    if (schedule.status !== "waiting" || schedule.timer || schedule.inFlight) return;
    schedule.timer = setTimeout(() => {
      schedule.timer = undefined;
      void this.refreshAppServerReleaseSchedule(schedule).catch((error: unknown) => {
        this.logger.warn({ error, agentName: schedule.agentName }, "Failed to refresh App Server release status.");
        this.armAppServerReleaseCheck(schedule);
      });
    }, APP_SERVER_RELEASE_POLL_INTERVAL_MS);
    schedule.timer.unref?.();
  }

  private async refreshAppServerReleaseSchedule(schedule: AppServerReleaseSchedule): Promise<void> {
    if (this.appServerReleaseSchedules.get(schedule.agentName) !== schedule || schedule.status !== "waiting") return;
    const blockers = this.appServerReleaseBlockers(schedule.agentName, schedule.runtime);
    const blockingTaskCount = blockers.length;
    const blockingTaskTitles = this.appServerReleaseTaskTitles(blockers);
    const titlesChanged = schedule.blockingTaskTitles.length !== blockingTaskTitles.length
      || schedule.blockingTaskTitles.some((title, index) => title !== blockingTaskTitles[index]);
    if (schedule.blockingTaskCount !== blockingTaskCount || titlesChanged) {
      schedule.blockingTaskCount = blockingTaskCount;
      schedule.blockingTaskTitles = blockingTaskTitles;
      await this.publishAppServerReleaseSchedule(schedule);
    }
    this.armAppServerReleaseCheck(schedule);
  }

  private async performAppServerRelease(schedule: AppServerReleaseSchedule): Promise<void> {
    if (schedule.inFlight) return schedule.inFlight;
    const operation = this.performAppServerReleaseNow(schedule);
    schedule.inFlight = operation;
    try {
      await operation;
    } finally {
      if (schedule.inFlight === operation) schedule.inFlight = undefined;
      if (schedule.status === "waiting") this.armAppServerReleaseCheck(schedule);
    }
  }

  private async performAppServerReleaseNow(schedule: AppServerReleaseSchedule): Promise<void> {
    if (schedule.timer) {
      clearTimeout(schedule.timer);
      schedule.timer = undefined;
    }
    const interruptedWork = this.appServerReleaseBlockers(schedule.agentName, schedule.runtime).length > 0;
    await this.cancelQueuedPromptsForAppServerRelease(schedule.agentName);

    schedule.status = "releasing";
    schedule.blockingTaskCount = 0;
    schedule.blockingTaskTitles = [];
    schedule.releaseStarted = false;
    schedule.forced = interruptedWork;
    await this.publishAppServerReleaseSchedule(schedule);
    if (
      this.appServerReleaseWasCancelled(schedule)
      || this.appServerReleaseSchedules.get(schedule.agentName) !== schedule
    ) return;
    schedule.releaseStarted = true;
    try {
      const result = await schedule.runtime.release?.({ force: true });
      if (!result) throw new Error("当前 Agent 不支持释放 App Server。");
      if (result.status === "busy") {
        const blockers = this.appServerReleaseBlockers(schedule.agentName, schedule.runtime);
        schedule.status = "waiting";
        schedule.blockingTaskCount = Math.max(
          result.activeSessionIds?.length ?? 0,
          blockers.length,
          1,
        );
        schedule.blockingTaskTitles = this.appServerReleaseTaskTitles(blockers);
        schedule.forced = false;
        schedule.releaseStarted = false;
        await this.publishAppServerReleaseSchedule(schedule);
        this.armAppServerReleaseCheck(schedule);
        return;
      }
      schedule.status = "released";
    } catch (error) {
      schedule.status = "failed";
      schedule.error = error instanceof Error ? error.message : String(error);
      this.logger.warn({ error, agentName: schedule.agentName }, "Failed to release App Server tasks.");
    }
    await this.publishAppServerReleaseSchedule(schedule);
    this.clearAppServerReleaseSchedule(schedule);
  }

  private appServerReleaseWasCancelled(schedule: AppServerReleaseSchedule): boolean {
    return schedule.status === "cancelled";
  }

  private async cancelQueuedPromptsForAppServerRelease(agentName: string): Promise<void> {
    for (const session of this.store.listAllSessions()) {
      if (session.agentName !== agentName) continue;
      const retryTimer = this.queuedPromptRetryTimers.get(session.localSessionId);
      if (retryTimer) {
        clearTimeout(retryTimer);
        this.queuedPromptRetryTimers.delete(session.localSessionId);
      }
      const queued = this.store.listQueuedPrompts(session.localSessionId);
      for (const prompt of queued) {
        const cancelled = this.store.cancelQueuedPrompt(prompt.promptId, session.localSessionId);
        if (!cancelled?.messageId) continue;
        await this.finalizeStandaloneMessageReaction(cancelled.messageId, "cancelled").catch((error: unknown) => {
          this.logger.warn(
            { error, agentName, sessionId: session.localSessionId, promptId: cancelled.promptId },
            "Failed to finalize a queued Prompt reaction during App Server release.",
          );
        });
      }
      if (queued.length > 0) {
        await this.refreshPromptQueueCards(session.localSessionId).catch((error: unknown) => {
          this.logger.warn(
            { error, agentName, sessionId: session.localSessionId },
            "Failed to refresh queued Prompt cards during App Server release.",
          );
        });
      }
    }
  }

  private appServerReleaseCardView(
    schedule: AppServerReleaseSchedule,
    contextKey: string,
  ): AppServerReleaseCardView {
    return {
      status: schedule.status,
      contextKey,
      scheduleId: schedule.id,
      agentName: schedule.agentName,
      ...(schedule.blockingTaskCount > 0 ? { blockingTaskCount: schedule.blockingTaskCount } : {}),
      ...(schedule.blockingTaskTitles.length > 0 ? { blockingTaskTitles: schedule.blockingTaskTitles } : {}),
      ...(schedule.forced ? { forced: true } : {}),
      ...(schedule.error ? { error: schedule.error } : {}),
    };
  }

  private async publishAppServerReleaseSchedule(schedule: AppServerReleaseSchedule): Promise<void> {
    await Promise.all([...schedule.targets.values()].map(async (target) => {
      try {
        await this.outbound.updateInteractiveCard(
          target.contextKey,
          target.messageId,
          this.cardRenderer.renderAppServerRelease(this.appServerReleaseCardView(schedule, target.contextKey)),
        );
      } catch (error) {
        this.logger.warn(
          { error, agentName: schedule.agentName, messageId: target.messageId },
          "Failed to update App Server release card.",
        );
      }
    }));
  }

  private clearAppServerReleaseSchedule(schedule: AppServerReleaseSchedule): void {
    if (schedule.timer) clearTimeout(schedule.timer);
    schedule.timer = undefined;
    if (this.appServerReleaseSchedules.get(schedule.agentName) === schedule) {
      this.appServerReleaseSchedules.delete(schedule.agentName);
    }
  }

  private async presentThreadWriterConflict(
    record: SessionRecord,
    contextKey: string,
    error: unknown,
    replacePendingTurn: boolean,
  ): Promise<boolean> {
    if (contextKey.startsWith("console:") || isWorkspaceContextKey(contextKey)) return false;
    const threadId = activeWriterThreadId(error);
    if (!threadId || record.remoteSessionId !== threadId) return false;
    const runtime = this.runtimes.forAgent(record.agentName);
    const lockPath = runtime.getThreadWriterLockPath?.(threadId);
    let owners: ThreadWriterProcess[] = [];
    if (lockPath) {
      try {
        owners = await this.threadWriterProcesses.inspect(lockPath);
      } catch (inspectionError) {
        this.logger.warn(
          { error: inspectionError, threadId, lockPath },
          "Failed to inspect the process holding a thread writer lock.",
        );
      }
    }
    const owner = owners.length === 1 ? owners[0] : undefined;
    const applicationIdle = owner && lockPath
      ? await this.inspectThreadWriterApplicationIdle(runtime, lockPath, threadId, owner)
      : undefined;
    const card = this.cardRenderer.renderThreadWriterConflict(this.threadWriterConflictView(
      record,
      contextKey,
      threadId,
      owners,
      "occupied",
      lockPath
        ? undefined
        : "无法识别占用进程。",
      applicationIdle,
    ));
    if (replacePendingTurn) {
      const replaced = await this.outbound.failPendingTurn(
        record.localSessionId,
        "任务被占用。",
        card,
      );
      if (!replaced) await this.outbound.sendInteractiveCard(contextKey, card);
    } else {
      await this.outbound.sendInteractiveCard(contextKey, card);
    }
    return true;
  }

  private threadWriterConflictView(
    record: SessionRecord,
    contextKey: string,
    threadId: string,
    owners: ThreadWriterProcess[],
    status: ThreadWriterConflictCardView["status"],
    notice?: string,
    applicationIdle?: boolean,
  ): ThreadWriterConflictCardView {
    const owner = owners.length === 1 ? owners[0] : undefined;
    return {
      status,
      contextKey,
      sessionId: record.localSessionId,
      threadId,
      taskTitle: record.title,
      notice: notice ?? (owners.length > 1
        ? `检测到 ${owners.length} 个相关进程，无法安全地自动关闭。`
        : undefined),
      applicationIdle,
      ...(owner ? {
        owner: {
          displayName: owner.displayName,
          writerPid: owner.writerPid,
          writerProcessName: owner.writerProcessName,
          writerStartedAt: owner.writerStartedAt,
          applicationPid: owner.applicationPid,
          applicationProcessName: owner.applicationProcessName,
          applicationStartedAt: owner.applicationStartedAt,
          canClose: owner.canClose,
        },
      } : {}),
    };
  }

  private async closeThreadWriter(action: CardAction, contextKey: string): Promise<void> {
    const messageId = requiredCardMessageId(action.messageId);
    const sessionId = String(action.value.sessionId ?? "");
    const threadId = String(action.value.threadId ?? "");
    const expectedWriterPid = positiveActionPid(action.value.writerPid);
    const expectedApplicationPid = positiveActionPid(action.value.applicationPid);
    const expectedWriterStartedAt = String(action.value.writerStartedAt ?? "");
    const expectedApplicationStartedAt = String(action.value.applicationStartedAt ?? "");
    const force = action.value.force === true || action.value.force === "true";
    const record = this.requireSession(contextKey, sessionId);
    if (!threadId || record.remoteSessionId !== threadId) {
      throw new Error("任务占用卡片已经失效，请重新发送消息获取最新状态。");
    }
    const runtime = this.runtimes.forAgent(record.agentName);
    const lockPath = runtime.getThreadWriterLockPath?.(threadId);
    if (!lockPath) throw new Error("当前 Agent 不支持自动关闭占用程序。");

    await this.outbound.sendText(contextKey, CLOSE_WRITER_STARTED_MESSAGE);
    let owners = await this.threadWriterProcesses.inspect(lockPath);
    const expectedOwner = owners.length === 1 && threadWriterMatches(
      owners[0],
      expectedWriterPid,
      expectedWriterStartedAt,
      expectedApplicationPid,
      expectedApplicationStartedAt,
    ) ? owners[0] : undefined;
    if (!expectedOwner) {
      const currentOwner = owners.length === 1 ? owners[0] : undefined;
      const applicationIdle = currentOwner
        ? await this.inspectThreadWriterApplicationIdle(runtime, lockPath, threadId, currentOwner)
        : undefined;
      await this.outbound.updateInteractiveCard(
        contextKey,
        messageId,
        this.cardRenderer.renderThreadWriterConflict(this.threadWriterConflictView(
          record,
          contextKey,
          threadId,
          owners,
          owners.length === 0 ? "released" : "occupied",
          owners.length === 0
            ? "请重新发送消息。"
            : "占用进程已变化，请重试。",
          applicationIdle,
        )),
      );
      return;
    }
    if (!expectedOwner.canClose) throw new Error("无法确认占用者是 Agent 程序，已拒绝关闭。");

    try {
      await this.threadWriterProcesses.close(expectedOwner, force);
    } catch (error) {
      owners = await this.threadWriterProcesses.inspect(lockPath);
      if (owners.some((owner) => threadWriterMatches(
        owner,
        expectedWriterPid,
        expectedWriterStartedAt,
        expectedApplicationPid,
        expectedApplicationStartedAt,
      ))) throw error;
    }
    owners = await this.waitForThreadWriterChange(lockPath, expectedOwner);
    const sameOwnerRemains = owners.some((owner) => threadWriterMatches(
      owner,
      expectedOwner.writerPid,
      expectedOwner.writerStartedAt ?? "",
      expectedOwner.applicationPid,
      expectedOwner.applicationStartedAt ?? "",
    ));
    if (sameOwnerRemains && force) {
      throw new Error(`无法关闭 ${expectedOwner.displayName}（PID ${expectedOwner.applicationPid}）。`);
    }
    const status: ThreadWriterConflictCardView["status"] = owners.length === 0
      ? "released"
      : sameOwnerRemains ? "force_required" : "occupied";
    const notice = owners.length === 0
      ? "请重新发送消息。"
      : sameOwnerRemains
        ? "普通关闭失败，可强制关闭。"
        : "占用进程已变化，请重试。";
    const currentOwner = owners.length === 1 ? owners[0] : undefined;
    const applicationIdle = currentOwner
      ? await this.inspectThreadWriterApplicationIdle(runtime, lockPath, threadId, currentOwner)
      : undefined;
    await this.outbound.updateInteractiveCard(
      contextKey,
      messageId,
      this.cardRenderer.renderThreadWriterConflict(this.threadWriterConflictView(
        record,
        contextKey,
        threadId,
        owners,
        status,
        notice,
        applicationIdle,
      )),
    );
  }

  private async inspectThreadWriterApplicationIdle(
    runtime: AgentRuntime,
    lockPath: string,
    threadId: string,
    owner: ThreadWriterProcess,
  ): Promise<boolean | undefined> {
    if (!owner.applicationStartedAt
      || !this.threadWriterProcesses.inspectApplicationThreadIds
      || !runtime.inspectRemoteSessionActivity) return undefined;
    try {
      const ownedThreadIds = await this.threadWriterProcesses.inspectApplicationThreadIds(lockPath, owner);
      if (!ownedThreadIds.includes(threadId)) return undefined;
      const activities = await Promise.all(
        ownedThreadIds.map((ownedThreadId) => runtime.inspectRemoteSessionActivity!(ownedThreadId)),
      );
      return activities.every((activity) => !activity.active);
    } catch (error) {
      this.logger.warn(
        { error, threadId, applicationPid: owner.applicationPid },
        "Failed to inspect thread-writer application activity.",
      );
      return undefined;
    }
  }

  private async waitForThreadWriterChange(
    lockPath: string,
    expectedOwner: ThreadWriterProcess,
  ): Promise<ThreadWriterProcess[]> {
    const deadline = Date.now() + 5_000;
    let owners: ThreadWriterProcess[] = [];
    do {
      owners = await this.threadWriterProcesses.inspect(lockPath);
      if (!owners.some((owner) => threadWriterMatches(
        owner,
        expectedOwner.writerPid,
        expectedOwner.writerStartedAt ?? "",
        expectedOwner.applicationPid,
        expectedOwner.applicationStartedAt ?? "",
      ))) return owners;
      await delay(250);
    } while (Date.now() < deadline);
    return owners;
  }

  private async sendError(
    contextKey: string,
    error: unknown,
    details: RequestFailureDetails = {},
  ): Promise<void> {
    if (error instanceof PresentedRequestError) {
      this.logger.warn(
        { error: errorLogValue(error.originalError), contextKey, ...details },
        "Request failed after a dedicated error card was presented.",
      );
      return;
    }
    const record = this.currentSession(contextKey);
    if (record) {
      try {
        if (await this.presentThreadWriterConflict(record, contextKey, error, false)) return;
      } catch (presentationError) {
        this.logger.warn(
          { error: presentationError, originalError: errorLogValue(error), contextKey, ...details },
          "Failed to present the thread writer conflict card.",
        );
      }
    }
    this.logger.warn({ error, contextKey, ...details }, "Request failed.");
    try {
      await this.outbound.sendText(contextKey, error instanceof Error ? error.message : String(error));
    } catch (deliveryError) {
      this.logger.error(
        {
          error: deliveryError,
          originalError: errorLogValue(error),
          contextKey,
          ...details,
          phase: "error_response_send",
        },
        "Failed to deliver the request failure to the user.",
      );
    }
  }
}

function activeWriterThreadId(error: unknown): string | undefined {
  const visited = new Set<unknown>();
  let current = error;
  while (current !== undefined && current !== null && !visited.has(current)) {
    visited.add(current);
    const message = current instanceof Error
      ? current.message
      : typeof current === "string" ? current : undefined;
    const match = message?.match(
      /thread(?:\/resume failed:\s*thread)?\s+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\s+already has an active writer/iu,
    );
    if (match?.[1]) return match[1];
    current = current instanceof Error ? current.cause : undefined;
  }
  return undefined;
}

function positiveActionPid(value: unknown): number {
  const pid = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(pid) || pid <= 4) {
    throw new Error("任务占用卡片中的进程信息无效，请重新发送消息获取最新状态。");
  }
  return pid;
}

function threadWriterMatches(
  owner: ThreadWriterProcess,
  writerPid: number,
  writerStartedAt: string,
  applicationPid: number,
  applicationStartedAt: string,
): boolean {
  return Boolean(writerStartedAt)
    && Boolean(applicationStartedAt)
    && owner.writerPid === writerPid
    && owner.writerStartedAt === writerStartedAt
    && owner.applicationPid === applicationPid
    && owner.applicationStartedAt === applicationStartedAt;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function threadForkAnchorMessageIds(message: IncomingMessage): string[] {
  return [...new Set([message.rootMessageId, message.parentMessageId]
    .filter((messageId): messageId is string => Boolean(messageId && messageId !== message.messageId)))];
}

function mergeExecutionSettings(
  defaults: AgentExecutionDefaults,
  overrides: SessionExecutionSettings,
): SessionExecutionSettings {
  return {
    modelProvider: overrides.modelProvider ?? defaults.modelProvider,
    model: overrides.model ?? defaults.model,
    modelBackendVariant: overrides.modelBackendVariant,
    reasoningEffort: overrides.reasoningEffort ?? defaults.reasoningEffort,
    permissionMode: overrides.permissionMode ?? defaults.permissionMode,
  };
}

function sessionStatusLabel(status: SessionRecord["status"], activeTurnId?: string): string {
  if (activeTurnId || status === "running") return "执行中";
  const labels: Record<SessionRecord["status"], string> = {
    starting: "正在启动",
    ready: "就绪",
    running: "执行中",
    closed: "已关闭",
    failed: "异常",
  };
  return labels[status];
}

function statusCardAction(
  text: "Stop" | "Switch",
  type: "danger" | "default",
  action: "session_stop" | "session_switch",
  sessionId: string,
  contextKey: string,
): TaskListCardAction {
  return {
    text,
    type,
    value: { action, sessionId, cardView: "status", contextKey },
  };
}

function statusRefreshAction(
  sessionId: string | undefined,
  contextKey: string,
): TaskListCardAction {
  return {
    text: "Refresh",
    value: {
      action: "session_status_refresh",
      ...(sessionId ? { sessionId } : {}),
      cardView: "status",
      contextKey,
    },
  };
}

interface UnifiedTaskListEntry {
  reference: string;
  id: string;
  localSessionId?: string;
  agentName: string;
  title: string;
  cwd: string;
  status: string;
  active: boolean;
  current: boolean;
  lastUserPrompt?: string;
  updatedAt: number;
  updatedLabel: string;
}

interface TaskProjectInfo {
  key: string;
  title: string;
}

function orderTaskListByRecency(entries: UnifiedTaskListEntry[]): UnifiedTaskListEntry[] {
  return [...entries].sort(compareTaskListEntries);
}

function groupTaskListPagesByProject(
  entries: UnifiedTaskListEntry[],
  pageSize: number,
): UnifiedTaskListEntry[] {
  const result: UnifiedTaskListEntry[] = [];
  for (let offset = 0; offset < entries.length; offset += pageSize) {
    const groups = new Map<string, UnifiedTaskListEntry[]>();
    for (const entry of entries.slice(offset, offset + pageSize)) {
      const key = taskProjectInfo(entry).key;
      const group = groups.get(key);
      if (group) group.push(entry);
      else groups.set(key, [entry]);
    }
    for (const group of groups.values()) {
      result.push(...group.sort(compareTaskListEntries));
    }
  }
  return result;
}

function compareTaskListEntries(left: UnifiedTaskListEntry, right: UnifiedTaskListEntry): number {
  return Number(right.current) - Number(left.current)
    || Number(right.active) - Number(left.active)
    || right.updatedAt - left.updatedAt
    || left.title.localeCompare(right.title, undefined, { sensitivity: "base" });
}

function taskProjectInfo(entry: UnifiedTaskListEntry): TaskProjectInfo {
  if (!entry.cwd) return { key: "unknown", title: "📁 目录未知" };
  if (detectProjectlessWorkspace(entry.cwd)) {
    return { key: "projectless", title: "🗒️ 未指定项目" };
  }
  const windowsPath = isWindowsAbsolutePath(entry.cwd);
  const normalized = windowsPath
    ? path.win32.normalize(entry.cwd).toLowerCase()
    : path.resolve(entry.cwd);
  return {
    key: `cwd:${normalized}`,
    title: `📁 ${abbreviateHomeDirectory(entry.cwd)}`,
  };
}

function mergeTaskList(
  localSessions: SessionRecord[],
  remoteSessions: AgentRemoteSessionSummary[],
  currentLocalSessionId?: string,
  latestLocalUserPrompts: ReadonlyMap<string, string> = new Map(),
  latestRemoteUserPrompts: ReadonlyMap<string, string> = new Map(),
): UnifiedTaskListEntry[] {
  const localByRemoteId = new Map(
    localSessions
      .filter((session) => session.runtimeKind === "codex" && session.remoteSessionId)
      .map((session) => [agentRemoteKey(session.agentName, session.remoteSessionId!), session]),
  );
  const representedLocalIds = new Set<string>();
  const entries = remoteSessions.map(({ agentName, session: remote }): UnifiedTaskListEntry => {
    const local = localByRemoteId.get(agentRemoteKey(agentName, remote.id));
    if (local) representedLocalIds.add(local.localSessionId);
    const active = remote.status === "active" || remote.lastTurnStatus === "inProgress";
    const status = local?.lastTurnStatus === "unknown"
      && (!remote.lastTurnStatus || remote.lastTurnId !== local.lastTurnId) ? "待核实"
      : remote.status === "active" || remote.lastTurnStatus === "inProgress"
      ? local && isBotOwnedActiveTurn(local, remote) ? "执行中" : "外部执行中"
      : remoteSessionStatusLabel(remote.status);
    const recencyAt = remote.recencyAt ?? remote.updatedAt;
    return {
      reference: remoteSessionReference(agentName, remote.id),
      id: remote.id,
      localSessionId: local?.localSessionId,
      agentName,
      title: remote.title ?? remote.preview ?? local?.title ?? "未命名任务",
      cwd: remote.cwd || local?.cwd || "",
      status,
      active,
      current: Boolean(local && local.localSessionId === currentLocalSessionId),
      lastUserPrompt: remote.lastUserPrompt
        ?? (local ? latestLocalUserPrompts.get(local.localSessionId) : undefined)
        ?? latestRemoteUserPrompts.get(agentRemoteKey(agentName, remote.id)),
      updatedAt: (recencyAt ?? 0) * 1_000,
      updatedLabel: formatRemoteTime(recencyAt),
    };
  });

  for (const local of localSessions) {
    if (representedLocalIds.has(local.localSessionId)) continue;
    const updatedAt = Date.parse(local.updatedAt);
    entries.push({
      reference: local.remoteSessionId
        ? remoteSessionReference(local.agentName, local.remoteSessionId)
        : local.localSessionId,
      id: local.remoteSessionId ?? local.localSessionId,
      localSessionId: local.localSessionId,
      agentName: local.agentName,
      title: local.title ?? "未命名任务",
      cwd: local.cwd,
      status: local.lastTurnStatus === "unknown" ? "待核实" : sessionStatusLabel(local.status),
      active: local.status === "running",
      current: local.localSessionId === currentLocalSessionId,
      lastUserPrompt: latestLocalUserPrompts.get(local.localSessionId),
      updatedAt: Number.isNaN(updatedAt) ? 0 : updatedAt,
      updatedLabel: formatStatusTime(local.updatedAt),
    });
  }
  return entries;
}

function agentRemoteKey(agentName: string, remoteSessionId: string): string {
  return `${agentName}\u0000${remoteSessionId}`;
}

function remoteSessionReference(agentName: string, remoteSessionId: string): string {
  return `${REMOTE_SESSION_REFERENCE_PREFIX}${encodeURIComponent(agentName)}:${encodeURIComponent(remoteSessionId)}`;
}

function parseRemoteSessionReference(reference: string): { agentName: string; remoteSessionId: string } | undefined {
  if (!reference.startsWith(REMOTE_SESSION_REFERENCE_PREFIX)) return undefined;
  const value = reference.slice(REMOTE_SESSION_REFERENCE_PREFIX.length);
  const separator = value.indexOf(":");
  if (separator <= 0 || separator === value.length - 1) return undefined;
  try {
    const agentName = decodeURIComponent(value.slice(0, separator));
    const remoteSessionId = decodeURIComponent(value.slice(separator + 1));
    return agentName && remoteSessionId ? { agentName, remoteSessionId } : undefined;
  } catch {
    return undefined;
  }
}

function bindSessionCardAction(
  action: TaskListCardAction,
  bindings: Map<string, CardActionBinding>,
): TaskListCardAction {
  const serialized = JSON.stringify(action.value);
  const token = createHash("sha256").update(serialized).digest("hex").slice(0, 16);
  const existing = bindings.get(token);
  if (existing && JSON.stringify(existing.value) !== serialized) {
    throw new Error("任务列表卡片操作令牌发生冲突，请重试。");
  }
  bindings.set(token, { token, value: action.value });
  return { ...action, value: { t: token } };
}

function runtimeErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isUnmaterializedCodexThreadError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /thread\/read failed:[^\n]*(?:not materialized|not loaded|includeTurns is unavailable before first user message)/i.test(message);
}

function needsHistoricalDetails(state: TurnViewState): boolean {
  if (!isTerminalTurnViewStatus(state.status) || state.historyDetail === "full") return false;
  if (state.historyDetail === "summary") return true;
  return state.status === "completed" && state.finalResponse === undefined && !state.assistantText
    && !state.error && !state.progressText && !state.approval && !state.activeTool
    && !state.activities?.length && !state.plan?.length && !state.reasoningItems?.length
    && !state.completedTools?.length && !state.failedTools?.length && !state.fileSummary?.length
    && !state.totalToolCount && !state.totalTokens
    && state.fullToolOutputs === undefined && state.fullToolErrors === undefined && state.toolStatuses === undefined;
}

function turnViewSnapshot(value: unknown): TurnViewState | undefined {
  if (!value || typeof value !== "object") return undefined;
  const candidate = value as Partial<TurnViewState>;
  return typeof candidate.turnId === "string" && typeof candidate.status === "string"
    ? candidate as TurnViewState
    : undefined;
}

function latestUserPromptFromTurnView(snapshot: TurnViewState | undefined): string | undefined {
  const latestUserActivity = [...(snapshot?.activities ?? [])]
    .reverse()
    .find((activity): activity is Extract<TurnActivity, { kind: "user" }> =>
      activity.kind === "user" && Boolean(activity.text.trim()));
  return latestUserActivity?.text.trim() || snapshot?.prompt?.trim() || undefined;
}

function sessionPromptPreview(prompt: string | undefined): string {
  const normalized = prompt?.replace(/\s+/gu, " ").trim() || "暂无用户 Prompt";
  const characters = Array.from(normalized);
  return characters.length > SESSION_PROMPT_PREVIEW_LENGTH
    ? `${characters.slice(0, SESSION_PROMPT_PREVIEW_LENGTH).join("")}...`
    : normalized;
}

function isTerminalTurnViewStatus(status: TurnViewState["status"]): boolean {
  return status === "completed" || status === "cancelled" || status === "failed";
}

function isIncompleteTurnAttemptStatus(status: TurnAttemptRecord["status"]): boolean {
  return status === "accepted" || status === "running" || status === "recovering";
}

function executionDetailLines(
  record: SessionRecord,
  snapshot: TurnViewState | undefined,
  remote: RemoteSessionSummary | undefined,
  activeTurnId: string | undefined,
  queued: number,
): string[] {
  const remoteActive = isRemoteSessionActive(remote);
  const turnId = remoteActive
    ? remote?.lastTurnId ?? activeTurnId
    : activeTurnId ?? remote?.lastTurnId ?? snapshot?.turnId ?? record.lastTurnId;
  if (!turnId) return ["尚无执行记录。"];
  const relevantSnapshot = snapshot?.turnId === turnId ? snapshot : undefined;
  const externallyActive = Boolean(remoteActive && remote && !isBotOwnedActiveTurn(record, remote));
  const lines = [
    `**回合 ID**：${cardText(turnId)}`,
    `**执行状态**：${externallyActive ? "外部执行中" : relevantSnapshot ? turnViewStatusLabel(relevantSnapshot.status) : remoteTurnStatusLabel(remote?.lastTurnStatus ?? remoteStatusToTurnStatus(remote?.status) ?? record.lastTurnStatus)}`,
    `**当前 / 最后步骤**：${statusExcerpt(currentOrLastStep(relevantSnapshot, remote), 600)}`,
  ];

  const remoteCountsApply = remote?.lastTurnId === turnId && remote.lastTurnToolCount !== undefined;
  if (relevantSnapshot || remoteCountsApply) {
    const lastTool = [...(relevantSnapshot?.activities ?? [])]
      .reverse()
      .find((activity): activity is Extract<TurnActivity, { kind: "tool" }> => activity.kind === "tool")?.tool;
    const tool = relevantSnapshot?.activeTool ?? lastTool;
    const completedTools = remoteCountsApply
      ? remote.lastTurnCompletedToolCount ?? 0
      : relevantSnapshot?.completedToolCount ?? relevantSnapshot?.completedTools?.length ?? 0;
    const failedTools = remoteCountsApply
      ? remote.lastTurnFailedToolCount ?? 0
      : relevantSnapshot?.failedToolCount ?? relevantSnapshot?.failedTools?.length ?? 0;
    const runningTools = remoteCountsApply
      ? remote.lastTurnRunningToolCount ?? 0
      : relevantSnapshot?.activeTool ? 1 : 0;
    lines.push(`**工具执行**：完成 ${completedTools}，失败 ${failedTools}${runningTools > 0 ? `，当前 ${runningTools}` : ""}`);
    if (tool) lines.push(`**当前 / 最后工具**：${statusExcerpt(tool.title, 400)}（${toolStatusLabel(tool.status)}）`);
    if (relevantSnapshot?.durationMs !== undefined) lines.push(`**耗时**：${formatDuration(relevantSnapshot.durationMs)}`);
  }
  if (queued > 0) lines.push(`**排队消息**：${queued} 条`);
  return lines;
}

function finalResultLines(snapshot?: TurnViewState, remote?: RemoteSessionSummary): string[] {
  const relevantSnapshot = !remote?.lastTurnId || snapshot?.turnId === remote.lastTurnId ? snapshot : undefined;
  if (relevantSnapshot?.status === "waiting_for_approval") return ["任务正在等待确认，尚无最终结果。"];
  if (relevantSnapshot?.status === "running" || relevantSnapshot?.status === "tool_running"
    || isRemoteSessionActive(remote)) {
    return ["任务仍在执行，尚无最终结果。"];
  }
  const result = remote?.finalResponse?.trim() || relevantSnapshot?.finalResponse?.trim();
  if (result) return [statusExcerpt(result, 2_800)];
  const error = remote?.lastError?.trim() || relevantSnapshot?.error?.trim();
  if (error) return [`❌ ${statusExcerpt(error, 2_400)}`];
  if (relevantSnapshot?.status === "cancelled" || remote?.lastTurnStatus === "interrupted") {
    return ["任务已停止，未产生最终回答。"];
  }
  if (relevantSnapshot?.status === "failed" || remote?.lastTurnStatus === "failed") {
    return ["任务执行失败，未记录最终回答。"];
  }
  return ["没有保存到可展示的最终结果。"];
}

function currentOrLastStep(snapshot?: TurnViewState, remote?: RemoteSessionSummary): string {
  const snapshotActive = snapshot?.status === "running" || snapshot?.status === "tool_running" || snapshot?.status === "waiting_for_approval";
  if (isRemoteSessionActive(remote) && !snapshotActive) return remote?.lastActivity ?? remoteStatusStep(remote);
  if (snapshot?.approval) return `等待确认：${snapshot.approval.title}`;
  if (snapshot?.activeTool) return `正在执行：${snapshot.activeTool.title}`;
  const activePlan = snapshot?.plan?.find((step) => step.status === "in_progress");
  if (activePlan) return activePlan.text;
  const activity = [...(snapshot?.activities ?? [])].reverse().find((item) =>
    item.kind === "reasoning" ? Boolean(item.text.trim()) : true,
  );
  if (activity?.kind === "reasoning") return activity.text;
  if (activity?.kind === "tool") return `${toolStatusLabel(activity.tool.status)}：${activity.tool.title}`;
  if (snapshot?.progressText) return snapshot.progressText;
  if (remote?.lastActivity) return remote.lastActivity;
  return remoteStatusStep(remote);
}

function remoteStatusStep(remote?: RemoteSessionSummary): string {
  if (!remote) return "未记录执行步骤";
  if (isRemoteSessionActive(remote)) return "外部任务正在执行，实时步骤尚未同步到本进程";
  if (remote.lastTurnStatus === "completed") return "最近回合已完成";
  if (remote.lastTurnStatus === "interrupted") return "最近回合已停止";
  if (remote.lastTurnStatus === "failed") return "最近回合执行失败";
  return "尚无执行记录";
}

function remoteSessionDetailStatus(remote: RemoteSessionSummary): string {
  if (isRemoteSessionActive(remote)) return "🟢 外部执行中";
  return remoteSessionStatusLabel(remote.status);
}

function isRemoteSessionActive(remote?: RemoteSessionSummary): boolean {
  return remote?.status === "active" || remote?.lastTurnStatus === "inProgress";
}

function remoteTurnStatusLabel(status?: string): string {
  const labels: Record<string, string> = {
    inProgress: "执行中",
    completed: "已完成",
    interrupted: "已停止",
    failed: "失败",
    running: "执行中",
    cancelled: "已停止",
    unknown: "待核实",
  };
  return status ? labels[status] ?? status : "尚无执行记录";
}

function remoteStatusToTurnStatus(status?: RemoteSessionSummary["status"]): string | undefined {
  if (status === "active") return "inProgress";
  if (status === "error") return "failed";
  return undefined;
}

function turnViewStatusLabel(status: TurnViewState["status"]): string {
  const labels: Record<TurnViewState["status"], string> = {
    starting: "正在启动",
    running: "执行中",
    tool_running: "工具执行中",
    waiting_for_approval: "等待确认",
    unknown: "待核实",
    completed: "已完成",
    cancelled: "已停止",
    failed: "失败",
  };
  return labels[status];
}

function toolStatusLabel(status: "running" | "completed" | "failed"): string {
  return status === "running" ? "执行中" : status === "completed" ? "已完成" : "失败";
}

function statusExcerpt(value: string, maxLength: number): string {
  const clean = value.replace(/\u001B\[[0-?]*[ -/]*[@-~]/g, "").trim();
  return cardText(truncateMiddle(clean || "未记录", maxLength));
}

function formatDuration(milliseconds: number): string {
  return milliseconds < 1_000 ? `${milliseconds}ms` : `${(milliseconds / 1_000).toFixed(1)}s`;
}

function statusTaskMetricsLine(turnCount: number | undefined, storageBytes: number | undefined): string {
  const turns = turnCount === undefined ? "未知" : `${Math.max(0, Math.round(turnCount)).toLocaleString("en-US")} 轮`;
  const storage = storageBytes === undefined ? "未知" : formatStorageSize(storageBytes);
  return `**已执行轮次 / 磁盘占用**：${turns} / ${storage}`;
}

function formatStatusTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).format(date);
}

function formatResetTurnTime(value?: number): string {
  return value === undefined ? "完成时间未知" : formatStatusTime(new Date(value).toISOString());
}

function cardText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("`", "&#96;").replaceAll("<", "&#60;").replaceAll(">", "&#62;");
}

function cardCode(value: string): string {
  return `\`${value.replaceAll("`", "'")}\``;
}

function permissionModeValue(value: unknown): PermissionMode {
  if (value === "auto" || value === "confirm") return value;
  throw new Error("权限模式只能是 auto 或 confirm。");
}

function executionSettingsTabValue(value: unknown): ExecutionSettingsTab {
  if (value === "agent" || value === "provider" || value === "model" || value === "thinking" || value === "permission") return value;
  throw new Error("设置卡片的 tab 无效，请重新发送设置命令。");
}

function modelCardPageValue(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  const page = typeof value === "number" || (typeof value === "string" && value.trim()) ? Number(value) : NaN;
  if (!Number.isSafeInteger(page) || page < 0) throw new Error("模型卡片页码无效，请重新发送 /model。");
  return page;
}

function resetHistoryPageValue(value: unknown): number {
  const page = Number(value);
  if (!Number.isSafeInteger(page) || page < 0) throw new Error("历史轮次卡片页码无效，请重新发送 /turns。");
  return page;
}

function requiredCardMessageId(value: string | undefined): string {
  if (value) return value;
  throw new Error("无法更新卡片，请重新发送对应命令。");
}

function remoteSessionStatusLabel(status: RemoteSessionSummary["status"]): string {
  const labels: Record<RemoteSessionSummary["status"], string> = {
    active: "执行中",
    idle: "空闲",
    not_loaded: "未加载",
    error: "异常",
  };
  return labels[status];
}

function formatRemoteTime(value?: number): string {
  if (value === undefined) return "时间未知";
  return formatStatusTime(new Date(normalizeRemoteTimestamp(value)).toISOString());
}

function mapRemoteTurnStatus(status?: RemoteSessionSummary["lastTurnStatus"]): string | undefined {
  if (status === "interrupted") return "cancelled";
  if (status === "inProgress") return "running";
  return status;
}

// For routed Codex threads the remote "openai" identifies the transport, not the user's selection.
function logicalProvider(saved?: string, remote?: string): string | undefined {
  return remote === "openai" && saved ? saved : remote ?? saved;
}

function mergeRemoteTaskStatus(record: SessionRecord, remote?: RemoteSessionSummary): SessionRecord {
  if (!remote) return record;
  if (record.lastTurnStatus === "unknown"
    && (!remote.lastTurnStatus || remote.lastTurnId !== record.lastTurnId)) return record;
  const remoteTurnStatus = mapRemoteTurnStatus(remote.lastTurnStatus);
  const createdAt = remote.createdAt === undefined
    ? record.createdAt
    : new Date(normalizeRemoteTimestamp(remote.createdAt)).toISOString();
  const remoteActivityAt = latestRemoteTimestamp(remote.recencyAt, remote.updatedAt);
  const updatedAt = remoteActivityAt === undefined
    ? record.updatedAt
    : new Date(remoteActivityAt).toISOString();
  return {
    ...record,
    title: remote.title ?? record.title,
    cwd: remote.cwd || record.cwd,
    modelProvider: logicalProvider(record.modelProvider, remote.modelProvider),
    model: remote.model ?? record.model,
    reasoningEffort: remote.reasoningEffort ?? record.reasoningEffort,
    permissionMode: remote.permissionMode ?? record.permissionMode,
    status: isRemoteSessionActive(remote)
      ? "running"
      : remote.lastTurnStatus
        ? "ready"
        : record.status,
    lastTurnId: remote.lastTurnId ?? record.lastTurnId,
    lastTurnStatus: remoteTurnStatus ?? record.lastTurnStatus,
    createdAt,
    updatedAt,
  };
}

function normalizeRemoteTimestamp(value: number): number {
  return value >= 10_000_000_000 ? value : value * 1_000;
}

function parseIsoTimestamp(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : undefined;
}

function latestRemoteTimestamp(...values: Array<number | undefined>): number | undefined {
  const timestamps = values
    .filter((value): value is number => value !== undefined)
    .map(normalizeRemoteTimestamp);
  return timestamps.length > 0 ? Math.max(...timestamps) : undefined;
}

function assertWorkspaceSteerTurn(expected: string | undefined, active: string | undefined): void {
  if (expected && expected !== active) throw new TurnNotSubmittedError("原轮次已结束或切换，未追加消息。");
}

function isTurnStillRunning(status?: string): boolean {
  return status === "starting"
    || status === "running"
    || status === "tool_running"
    || status === "waiting_for_approval";
}

function forkedTurnStatus(status?: TurnViewState["status"]): string | undefined {
  if (status === "cancelled") return "cancelled";
  if (status === "failed") return "failed";
  if (status === "completed") return "completed";
  return undefined;
}

function needsFullSessionSynchronization(
  record: SessionRecord,
  session: RuntimeSession,
  remoteActivity: RemoteSessionActivity | undefined,
): boolean {
  if (!remoteActivity) return Boolean(record.lastTurnId || session.activeTurnId);
  return Boolean(session.activeTurnId && !remoteActivity.active);
}

function isBotOwnedActiveTurn(record: SessionRecord, remote: RemoteSessionSummary): boolean {
  return record.status === "running"
    && record.lastTurnStatus === "running"
    && Boolean(record.lastTurnId)
    && record.lastTurnId === remote.lastTurnId;
}

function isQueueIndependentCommand(command: Command): boolean {
  if (["archive", "dismiss", "stop", "status", "restart", "update", "release", "mute", "help", "sessions", "dir", "file", "goal", "nosteer", "shell"].includes(command.type)) return true;
  if (command.type === "agent") return command.agent === undefined;
  if (["model", "provider", "thinking", "permissions"].includes(command.type)) return true;
  return false;
}

function shellCommandJobCardView(job: ShellCommandJobSnapshot): ShellCommandCardView {
  const status = job.status === "starting" ? "running" : job.status;
  return {
    jobId: job.id,
    contextKey: job.contextKey,
    command: job.command,
    cwd: job.cwd,
    output: [job.output.trimEnd(), job.error].filter(Boolean).join("\n"),
    status,
    exitCode: job.exitCode,
    elapsedMs: Math.max(0, (job.completedAt ?? Date.now()) - job.startedAt),
    outputTruncated: job.outputTruncated,
  };
}

function commandRequiresCurrentSession(command: Command): boolean {
  if (["dismiss", "stop", "title", "turns", "file", "model", "provider", "thinking", "permissions", "nosteer"].includes(command.type)) {
    return true;
  }
  if (command.type === "archive" || command.type === "fork") return command.sessionId === undefined;
  if (command.type === "goal") return command.action !== "set";
  return false;
}

function unboundThreadTaskMessage(): string {
  return "当前话题尚未绑定任务。发送普通消息后，Agent Bot 会从可识别的原始轮次创建分支；没有原始轮次时会创建全新任务。也可以使用 /new 创建全新任务，或使用 /sessions 绑定现有任务。";
}

function parseSessionPage(value: unknown): number {
  const parsed = typeof value === "string" || typeof value === "number" ? Number(value) : Number.NaN;
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
}

function directoryPageValue(value: unknown): number {
  const page = Number(value);
  if (!Number.isSafeInteger(page) || page < 0) throw new Error("文件浏览卡片页码无效，请重新发送 /dir。");
  return page;
}

function isWindowsDriveRoot(directory: string): boolean {
  return /^[a-z]:\\$/iu.test(path.win32.normalize(directory));
}

function directoryBrowserEntryKind(entry: Dirent, filePath: string): DirectoryBrowserCardEntry["kind"] {
  if (entry.isDirectory()) return "directory";
  try {
    if (classifyFileContent(filePath).kind === "text") return "file";
  } catch {
    return "file";
  }
  const extension = path.extname(entry.name).toLowerCase();
  if (IMAGE_FILE_EXTENSIONS.has(extension)) return "image";
  return "binary";
}

function directoryActionPath(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error("文件浏览卡片中的目录无效，请重新发送 /dir。");
  }
  return value === WINDOWS_DRIVES_DIRECTORY ? value : path.resolve(value);
}

function directoryFileActionPath(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error("文件浏览卡片中的文件无效，请重新发送 /dir。");
  }
  return path.resolve(value);
}

function cardFormValue(value: Record<string, unknown>, name: string): unknown {
  const formValue = value.formValue;
  return typeof formValue === "object" && formValue !== null
    ? (formValue as Record<string, unknown>)[name]
    : undefined;
}

function directoryFolderName(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new Error("请输入目录名。");
  const name = value.trim();
  if (name === "." || name === "..") throw new Error("目录名不能是 . 或 ..。");
  if (name.length > 255) throw new Error("目录名不能超过 255 个字符。");
  if (/[<>:"/\\|?*\u0000-\u001F]/u.test(name)) {
    throw new Error("目录名不能包含路径分隔符或以下字符：< > : \" / \\ | ? *");
  }
  if (/[. ]$/u.test(name)) throw new Error("目录名不能以空格或句点结尾。");
  if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/iu.test(name)) {
    throw new Error("该名称是系统保留名称，请使用其他目录名。");
  }
  return name;
}

function directoryCreationActions(
  directory: string,
  contextKey: string,
  page: number,
): TaskListCardAction[] {
  return [
    {
      text: "NewFolder",
      value: {
        action: "directory_new_folder_prompt",
        directory,
        contextKey,
        page: String(page),
      },
    },
    {
      text: "NewTask",
      value: {
        action: "directory_new",
        directory,
        contextKey,
      },
    },
    {
      text: "NewGroupTask",
      value: {
        action: "directory_new_group",
        directory,
        contextKey,
      },
    },
  ];
}

function directoryPaginationActions(
  directory: string,
  page: number,
  totalPages: number,
  contextKey: string,
): TaskListCardAction[] {
  return [
    ...(page > 0 ? [{
      text: "Previous",
      value: {
        action: "directory_page",
        directory,
        page: String(page - 1),
        contextKey,
      },
    }] : []),
    ...(page < totalPages - 1 ? [{
      text: "Next",
      value: {
        action: "directory_page",
        directory,
        page: String(page + 1),
        contextKey,
      },
    }] : []),
  ];
}

function windowsDriveDisplayName(drive: WindowsDriveInfo): string {
  const driveLetter = drive.root.slice(0, 2).toUpperCase();
  const label = drive.label?.trim() || windowsDriveTypeLabel(drive.driveType);
  return `${label} (${driveLetter})`;
}

function windowsDriveTypeLabel(driveType?: string): string {
  switch (driveType?.toLowerCase()) {
    case "fixed": return "本地磁盘";
    case "network": return "网络驱动器";
    case "removable": return "可移动磁盘";
    case "cdrom": return "光驱";
    case "ram": return "RAM 磁盘";
    default: return "磁盘";
  }
}

async function listWindowsDriveRoots(): Promise<WindowsDriveInfo[]> {
  if (process.platform !== "win32") throw new Error("磁盘列表仅在 Windows 上可用。");
  const result = await executeShellCommand(
    "$drives = @([System.IO.DriveInfo]::GetDrives() | ForEach-Object { $label = ''; if ($_.IsReady) { try { $label = $_.VolumeLabel } catch {} }; [PSCustomObject]@{ root = $_.Name; label = $label; driveType = $_.DriveType.ToString() } }); ConvertTo-Json -Compress -InputObject $drives",
    os.homedir(),
    { timeoutMs: 10_000, maxOutputBytes: 16 * 1024, platform: "win32" },
  );
  if (result.timedOut || result.exitCode !== 0) {
    const detail = result.stderr.trim() || `退出码 ${result.exitCode ?? "未知"}`;
    throw new Error(`无法读取 Windows 磁盘列表：${detail}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout.trim().replace(/^\uFEFF/u, ""));
  } catch (error) {
    throw new Error(`无法解析 Windows 磁盘列表：${runtimeErrorMessage(error)}`);
  }
  const values = Array.isArray(parsed) ? parsed : [parsed];
  const drives = values.flatMap((value): WindowsDriveInfo[] => {
    if (typeof value !== "object" || value === null) return [];
    const record = value as Record<string, unknown>;
    if (typeof record.root !== "string") return [];
    const root = path.win32.normalize(record.root.trim());
    if (!isWindowsDriveRoot(root)) return [];
    return [{
      root,
      ...(typeof record.label === "string" && record.label.trim() ? { label: record.label.trim() } : {}),
      ...(typeof record.driveType === "string" ? { driveType: record.driveType } : {}),
    }];
  }).sort((left, right) => left.root.localeCompare(right.root, undefined, { sensitivity: "base" }));
  if (drives.length === 0) throw new Error("没有检测到可用的 Windows 磁盘。");
  return drives;
}

function commandDefersReactionFinalization(command: Command): boolean {
  return command.type === "prompt" || command.type === "nosteer" || command.type === "shell";
}

function runtimePrompt(text: string, localImagePaths?: string[], skills?: SkillReference[]): RuntimePrompt {
  return localImagePaths?.length || skills?.length ? { text, localImagePaths, ...(skills?.length ? { skills } : {}) } : text;
}

function mergedForwardPrompt(
  instruction: string,
  transcript: string,
): string {
  return `${instruction}\n\n参考聊天记录：\n${transcript}`;
}

function referencedMessagePrompt(instruction: string, referencedMessage: string): string {
  return `${instruction}\n\n引用消息：\n${referencedMessage}`;
}

function topicRootMessagePrompt(instruction: string, rootMessage: string): string {
  return `${instruction}\n\n话题根消息：\n${rootMessage}`;
}

function topicRootMessageId(message: IncomingMessage): string | undefined {
  if (!message.threadContext) return undefined;
  const rootMessageId = message.rootMessageId?.trim();
  if (!rootMessageId || rootMessageId === message.messageId) return undefined;
  return rootMessageId;
}

function quotedMessageId(message: IncomingMessage): string | undefined {
  const messageId = message.parentMessageId?.trim();
  if (!messageId || message.contextKey.startsWith("console:")) return undefined;
  if (message.mergedForwardMessageId) return undefined;
  const text = message.text.trimStart();
  if (text.startsWith("/") || text.startsWith("!")) return undefined;
  if (message.threadContext && message.rootMessageId === messageId) return undefined;
  return messageId;
}

function renderLocalTurnReference(
  snapshot: TurnViewState,
  messageKind: "progress" | "final",
): string | undefined {
  if (messageKind === "final") {
    const response = snapshot.finalResponse?.trim() || snapshot.assistantText?.trim();
    return response
      ? `[消息类型：AgentBot 回复]\n${truncateMiddle(response, 48_000)}`
      : undefined;
  }

  const activityText = (snapshot.activities ?? [])
    .filter((activity): activity is Extract<TurnActivity, { kind: "assistant" | "reasoning" }> =>
      activity.kind === "assistant" || activity.kind === "reasoning")
    .map((activity) => activity.text.trim())
    .filter(Boolean)
    .join("\n\n");
  const content = [
    snapshot.prompt?.trim() ? `用户请求：\n${snapshot.prompt.trim()}` : "",
    activityText,
    snapshot.progressText?.trim() || "",
    snapshot.finalResponse?.trim() || snapshot.assistantText?.trim() || "",
    snapshot.error?.trim() ? `错误：${snapshot.error.trim()}` : "",
  ].filter(Boolean).join("\n\n");
  return content
    ? `[消息类型：AgentBot 思考卡片]\n${truncateMiddle(content, 48_000)}`
    : undefined;
}

function defaultResourcePrompt(message: IncomingMessage): string {
  return defaultResourcePromptFromCounts(message.images?.length ?? 0, message.files?.length ?? 0);
}

function isCommandMessage(message: IncomingMessage): boolean {
  const text = normalizeFeishuPostText(message.text).trimStart();
  return text.startsWith("/") || text.startsWith("!") || text.startsWith("！");
}

function isReferenceSource(message: IncomingMessage): boolean {
  return !quotedMessageId(message)
    && !message.contextKey.startsWith("console:")
    && !isCommandMessage(message);
}

function deduplicateImageReferences(
  images: Array<{ messageId: string; imageKey: string }>,
): Array<{ messageId: string; imageKey: string }> {
  const seen = new Set<string>();
  return images.filter((image) => {
    const key = `${image.messageId}:${image.imageKey}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function deduplicateFileReferences(
  files: Array<{ messageId: string; fileKey: string; fileName: string }>,
): Array<{ messageId: string; fileKey: string; fileName: string }> {
  const seen = new Set<string>();
  return files.filter((file) => {
    const key = `${file.messageId}:${file.fileKey}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function selectProviderModel(models: ModelOption[], previousModel?: string): ModelOption | undefined {
  return models.find((model) => model.id === previousModel)
    ?? models.find((model) => model.isDefault)
    ?? models[0];
}

function selectProviderReasoningEffort(model: ModelOption, previousEffort?: string): string {
  if (previousEffort && (model.supportedReasoningEfforts.length === 0
    || model.supportedReasoningEfforts.some((option) => option.value === previousEffort))) {
    return previousEffort;
  }
  return model.defaultReasoningEffort
    ?? model.supportedReasoningEfforts[0]?.value
    ?? previousEffort
    ?? "medium";
}

function recoveryCardPrompt(prompt: string): string {
  return `恢复重启前的任务：${prompt}`;
}



function llmRetryCardPrompt(prompt: string, retryNumber: number): string {
  return `自动重试 ${retryNumber}/${MAX_LLM_TURN_RETRIES}：${prompt}`;
}



function isRetryableLlmTurnFailure(message: string): boolean {
  const normalized = message.trim().toLowerCase();
  if (!normalized) return false;
  const permanentFailure = [
    /\b(?:auth|authenticat\w*|unauthenticat\w*|authoriz\w*|unauthorized|forbidden)\b|invalid api key|incorrect api key/u,
    /(?:^|\D)(?:401|403)(?:\D|$)/u,
    /insufficient[_ -]?quota|quota (?:exceeded|exhausted)|usage limit|billing|credit balance/u,
    /context (?:length|window)|maximum context|too many tokens|token limit/u,
    /invalid request|bad request|invalid argument|malformed|unsupported|not supported/u,
    /model (?:not found|does not exist)|unknown model/u,
    /permission|approval|sandbox|policy violation|content policy/u,
  ].some((pattern) => pattern.test(normalized));
  if (permanentFailure) return false;

  return [
    /(?:^|\D)429(?:\D|$)|rate[_ -]?limit|too many requests/u,
    /overload|high demand|at capacity|capacity limit|temporar(?:y|ily) unavailable/u,
    /service unavailable|internal server error|bad gateway|gateway timeout/u,
    /(?:^|\D)(?:500|502|503|504)(?:\D|$)|upstream (?:error|failure|timeout)/u,
    /deadline exceeded|request timed out|request timeout|response timeout/u,
    /connection (?:reset|closed|aborted|disconnected)|network error|socket hang up/u,
    /app server .*(?:closed|disconnected|exited|reset|aborted)/u,
    /stream (?:closed|disconnected|interrupted|error)/u,
    /\b(?:llm|model|provider|inference)\b.*\b(?:error|failed|failure|unavailable|timeout|timed out)\b/u,
  ].some((pattern) => pattern.test(normalized));
}

function remoteTurnMatchesAttempt(remote: RemoteSessionSummary | undefined, attempt: TurnAttemptRecord): boolean {
  return Boolean(attempt.turnId && remote?.lastTurnId === attempt.turnId);
}

function isPendingRecoveryContinuation(attempt: TurnAttemptRecord): boolean {
  return attempt.attemptId.startsWith("recovery_continuation:") && Boolean(attempt.recoveredFromTurnId)
    && !attempt.turnId && attempt.submissionState === "not_submitted" && isIncompleteTurnAttemptStatus(attempt.status);
}

function isRecoveryAttemptRecent(attempt: TurnAttemptRecord, cutoff: number): boolean {
  const updatedAt = Date.parse(attempt.updatedAt);
  return Number.isFinite(updatedAt) && updatedAt >= cutoff;
}

function abbreviateHomeDirectory(value: string): string {
  const homeDirectory = os.homedir();
  const valueIsWindows = isWindowsAbsolutePath(value);
  const homeIsWindows = isWindowsAbsolutePath(homeDirectory);
  if (valueIsWindows !== homeIsWindows && (valueIsWindows || path.posix.isAbsolute(value))) return value;
  const pathApi = valueIsWindows ? path.win32 : path;
  const relative = pathApi.relative(homeDirectory, value);
  if (relative === "") return "~";
  if (pathApi.isAbsolute(relative) || relative === ".." || relative.startsWith(`..${pathApi.sep}`)) return value;
  return `~${pathApi.sep}${relative}`;
}

function isWindowsAbsolutePath(value: string): boolean {
  return /^[a-z]:[\\/]|^\\\\/iu.test(value);
}

function parseAgentGroupName(value: string): { agentName: string; title: string } | undefined {
  const match = /^\[([^[\]]+)\]\s+(.+)$/.exec(value.trim());
  const agentName = match?.[1]?.trim();
  const remainder = match?.[2]?.trim();
  if (!agentName || !remainder) return undefined;
  const projectPrefix = /^\[([^[\]]+)\](?:\s+(.+))?$/.exec(remainder);
  const title = projectPrefix ? projectPrefix[2]?.trim() : remainder;
  return agentName && title ? { agentName, title } : undefined;
}

function isDefaultGroupNameFormat(format: AppConfig["feishu"]["groupNameFormat"]): boolean {
  return format.project === DEFAULT_GROUP_NAME_FORMAT.project
    && format.projectless === DEFAULT_GROUP_NAME_FORMAT.projectless;
}

function isLegacyGroupPrefixOnly(value: string): boolean {
  return /^\[[^[\]]+\]\s+\[[^[\]]+\]\s*$/u.test(value.trim());
}

function validateGoalObjective(objective: string): void {
  const length = Array.from(objective.trim()).length;
  if (length === 0) throw new Error("Goal 不能为空。");
  if (length > 4_000) {
    throw new Error("Goal 最多 4000 个字符。请把详细说明写入文件，并在 Goal 中引用该文件。");
  }
}

function goalDetailLines(goal: RuntimeGoal): string[] {
  return [
    `**状态**：${goalStatusLabel(goal.status)}`,
    `**目标**：${statusExcerpt(goal.objective, 2_800)}`,
    `**消耗**：${formatGoalTokenCount(goal.tokensUsed)} tokens / ${formatGoalElapsed(goal.timeUsedSeconds)}`,
    ...(goal.tokenBudget === null || goal.tokenBudget === undefined
      ? []
      : [`**Token 预算**：${formatGoalTokenCount(goal.tokenBudget)}`]),
    `**更新时间**：${formatUnixTime(goal.updatedAt)}`,
  ];
}

function goalStatusLabel(status: RuntimeGoal["status"]): string {
  const labels: Record<RuntimeGoal["status"], string> = {
    active: "执行中",
    paused: "已暂停",
    blocked: "已阻塞",
    usageLimited: "额度受限",
    budgetLimited: "Token 预算受限",
    complete: "已完成",
  };
  return labels[status];
}

function formatGoalTokenCount(tokens: number): string {
  const rounded = Math.max(0, Math.round(tokens));
  if (rounded < 10_000) return new Intl.NumberFormat("zh-CN").format(rounded);
  return new Intl.NumberFormat("en-US", {
    notation: "compact",
    compactDisplay: "short",
    maximumSignificantDigits: 3,
  }).format(rounded);
}

function formatGoalElapsed(seconds: number): string {
  const totalSeconds = Math.max(0, Math.round(seconds));
  const second = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const minute = totalMinutes % 60;
  const hours = Math.floor(totalMinutes / 60);
  if (hours > 0) return `${String(hours).padStart(2, "0")}:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}`;
  if (totalMinutes > 0) return `${String(totalMinutes).padStart(2, "0")}:${String(second).padStart(2, "0")}`;
  return `${totalSeconds}s`;
}

function formatUnixTime(seconds: number): string {
  return formatStatusTime(new Date(seconds * 1_000).toISOString());
}
