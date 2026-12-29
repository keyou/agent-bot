import type { RuntimeSkills, SkillReference } from "./skills.js";

export type RuntimeKind = "acp" | "codex";
export interface AgentProcessInfo {
  pid?: number;
  version?: string;
}
export type PermissionMode = "auto" | "confirm";
export type ApprovalDecision = "accept" | "acceptForSession" | "decline" | "cancel";
export type ToolStatus = "running" | "completed" | "failed";
export type RuntimeGoalStatus =
  | "active"
  | "paused"
  | "blocked"
  | "usageLimited"
  | "budgetLimited"
  | "complete";

export interface RuntimeGoal {
  threadId: string;
  objective: string;
  status: RuntimeGoalStatus;
  tokenBudget?: number | null;
  tokensUsed: number;
  timeUsedSeconds: number;
  createdAt: number;
  updatedAt: number;
}

export interface RuntimeGoalUpdate {
  objective?: string;
  status?: RuntimeGoalStatus;
  tokenBudget?: number | null;
}

export type RuntimePrompt = string | {
  text: string;
  localImagePaths?: string[];
  collaborationMode?: "default";
  skills?: SkillReference[];
};

export interface PlanStep {
  text: string;
  status: "pending" | "in_progress" | "completed";
}

export interface ToolState {
  spawnedThreads?: string[];
  previewRevision?: number;
  id: string;
  title: string;
  kind: string;
  status: ToolStatus;
  command?: string;
  output?: string;
  error?: string;
  exitCode?: number;
  startedAt?: number;
  completedAt?: number;
  imagePath?: string;
  files?: Array<{ path: string; moveTo?: string; additions?: number; deletions?: number; patch?: string; patchTruncated?: true }>;
}

export interface ApprovalRequest {
  id: string;
  kind?: "mode_change";
  automatic?: boolean;
  title: string;
  command?: string;
  reason?: string;
  options: Array<{ id: ApprovalDecision; label: string }>;
}

export interface ModelQueueStatus {
  state: "queued" | "waiting" | "ready";
  position?: number;
  message?: string;
  operation?: "contextCompaction";
}

export const TASK_NOTIFICATION_ACTIVITY_PREFIX = "commentary:task-notification:";

export type AgentEvent =
  | { type: "turn_started"; sessionId: string; turnId: string; startedAt: number }
  | {
      type: "model_queue_updated";
      sessionId: string;
      turnId: string;
      queue: ModelQueueStatus;
      timestampMs?: number;
      reason?: "output" | "turn_ended" | "disconnected";
    }
  | { type: "agent_text_delta"; sessionId: string; turnId: string; text: string; replacesActivityId?: string }
  | {
      type: "token_usage_updated";
      sessionId: string;
      turnId: string;
      lastTokens: number;
      cumulativeTokens: number;
      lastTotalTokens?: number;
      cumulativeTotalTokens?: number;
      lastCachedTokens?: number;
      cumulativeCachedTokens?: number;
      outputTokensPerSecond?: number;
      contextTokens?: number;
    }
  | {
      type: "context_compaction";
      sessionId: string;
      turnId: string;
      phase: "started" | "completed";
      compactionId?: string;
      timestampMs?: number;
      turnCount?: number;
      storageBytes?: number;
    }
  | {
      type: "progress";
      sessionId: string;
      turnId: string;
      text: string;
      activityId?: string;
      append?: boolean;
      severity?: "warning";
      reasoning?: { itemId: string; summaryIndex: number };
    }
  | { type: "reasoning_delta"; sessionId: string; turnId: string; itemId: string; contentIndex: number; text: string }
  | { type: "reasoning_completed"; sessionId: string; turnId: string; itemId: string; summary: string[]; content: string[] }
  | { type: "plan_updated"; sessionId: string; turnId: string; steps: PlanStep[] }
  | { type: "tool_started"; sessionId: string; turnId: string; tool: ToolState }
  | { type: "tool_updated"; sessionId: string; turnId: string; tool: ToolState }
  | { type: "tool_output_delta"; sessionId: string; turnId: string; toolId: string; delta: string }
  | { type: "approval_requested"; sessionId: string; turnId: string; request: ApprovalRequest }
  | { type: "approval_resolved"; sessionId: string; turnId: string; requestId: string; decision: ApprovalDecision; automatic?: boolean }
  | { type: "turn_completed"; sessionId: string; turnId: string; finalResponse: string; durationMs?: number; approvedPlan?: boolean }
  | { type: "turn_cancelled"; sessionId: string; turnId: string; message?: string }
  | { type: "turn_status_unknown"; sessionId: string; turnId: string; message: string }
  | { type: "turn_failed"; sessionId: string; turnId: string; message: string };

export interface SessionMetadataUpdatedEvent {
  type: "session_metadata_updated";
  sessionId: string;
  title: string;
}

export type RuntimeEvent = AgentEvent | SessionMetadataUpdatedEvent;

export interface RuntimeSessionMetadata {
  title?: string;
}

export type RemoteSessionStatus = "active" | "idle" | "not_loaded" | "error";

export interface RemoteCompletedTurnSummary {
  id: string;
  prompt?: string;
  startedAt?: number;
  completedAt?: number;
}

export interface ConversationTurn {
  turnId: string;
  messages: Array<{ role: "user" | "assistant"; text: string }>;
}

export interface RemoteTurnDetails {
  turnId: string;
  olderCursor?: string;
  status: "completed" | "cancelled" | "failed";
  startedAt?: number;
  completedAt?: number;
  durationMs?: number;
  finalResponse: string;
  error?: string;
  items: Array<
    | { kind: "message"; id: string; role: "user" | "assistant"; text: string; localImagePaths?: string[] }
    | { kind: "reasoning"; id: string; summary: string[]; content: string[] }
    | { kind: "tool"; tool: ToolState }
    | { kind: "plan"; steps: PlanStep[] }
  >;
}

export interface RemoteTurnPage {
  turns: RemoteCompletedTurnSummary[];
  nextCursor?: string;
}

export interface RemoteHistoryPage {
  turns: (RemoteTurnDetails & { inProgress?: boolean })[];
  nextCursor?: string;
}

export interface RemoteSessionSummary {
  id: string;
  subagent?: { parentThreadId: string; nickname?: string };
  rolloutPath?: string;
  title?: string;
  preview?: string;
  cwd: string;
  source: string;
  status: RemoteSessionStatus;
  modelProvider?: string;
  model?: string;
  modelBackendVariant?: string;
  reasoningEffort?: string;
  permissionMode?: PermissionMode;
  createdAt?: number;
  updatedAt?: number;
  recencyAt?: number;
  lastTurnId?: string;
  lastCompletedTurnId?: string;
  lastTurnStatus?: "completed" | "interrupted" | "failed" | "inProgress";
  lastUserPrompt?: string;
  lastActivity?: string;
  finalResponse?: string;
  lastError?: string;
  lastTurnToolCount?: number;
  lastTurnCompletedToolCount?: number;
  lastTurnFailedToolCount?: number;
  lastTurnRunningToolCount?: number;
  completedTurns?: RemoteCompletedTurnSummary[];
}

export interface RemoteSessionPage {
  sessions: RemoteSessionSummary[];
  nextCursor?: string;
}

export interface RemoteSessionActivity {
  active: boolean;
  activeTurnId?: string;
  writerLockPath?: string;
}

export interface RemoteSessionMetrics {
  turnCount: number;
  storageBytes?: number;
}

export interface RuntimeSession {
  localSessionId: string;
  ephemeral?: boolean;
  remoteSessionId: string;
  runtimeKind: RuntimeKind;
  agentName: string;
  cwd: string;
  title?: string;
  modelProvider?: string;
  model?: string;
  modelBackendVariant?: string;
  reasoningEffort?: string;
  permissionMode: PermissionMode;
  activeTurnId?: string;
  // Returned by reconciliation so status callers can reuse the same observation.
  remoteSummary?: RemoteSessionSummary;
}

export interface CreateRuntimeSessionInput {
  localSessionId: string;
  ephemeral?: boolean;
  agentName: string;
  cwd: string;
  /** Explicit multi-project selection, with cwd first. */
  runtimeWorkspaceRoots?: string[];
  title?: string;
  /** Local display name only. Leave the remote thread free to generate its own name. */
  fallbackTitle?: string;
  modelProvider?: string;
  model?: string;
  modelBackendVariant?: string;
  reasoningEffort?: string;
  permissionMode: PermissionMode;
}

export interface ResumeRuntimeSessionInput extends CreateRuntimeSessionInput {
  remoteSessionId: string;
  activeTurnId?: string;
  lastTurnId?: string;
  lastTurnStatus?: string;
}

export interface ForkRuntimeSessionInput extends CreateRuntimeSessionInput {
  remoteSessionId: string;
  lastTurnId: string;
}

export interface RevertRuntimeSessionInput {
  localSessionId: string;
  remoteSessionId: string;
  lastTurnId: string | null;
  expectedHeadTurnId: string;
  editingTurnId?: string;
}

export interface ModelOption {
  id: string;
  displayName?: string;
  inputModalities?: string[];
  isDefault?: boolean;
  supportedReasoningEfforts: ReasoningEffortOption[];
  defaultReasoningEffort?: string;
  loadPercent?: number;
  contextOptions?: ModelContextOption[];
}

export interface ModelContextOption {
  id: "standard" | "max";
  modelBackendVariant: string;
  contextWindow: number;
  supportedReasoningEfforts?: ReasoningEffortOption[];
  defaultReasoningEffort?: string;
}

export interface ModelListResult {
  models: ModelOption[];
  warning?: string;
}

export interface ModelProviderOption {
  id: string;
  displayName?: string;
  isDefault?: boolean;
}

export interface RuntimeExecutionSettings {
  modelProvider: string;
  model: string;
  modelBackendVariant?: string;
  reasoningEffort: string;
  permissionMode: PermissionMode;
}

export interface RuntimeSettingsReplacement {
  emptyRemoteSessionId: string;
}

export interface RuntimeReleaseResult {
  status: "released" | "busy";
  activeSessionIds?: string[];
}

export interface ReasoningEffortOption {
  value: string;
  description?: string;
}

export interface SubscriptionQuota {
  plan?: string;
  buckets: Array<{
    name?: string;
    windows: Array<{ remaining: number; minutes?: number; resetsAt?: number }>;
    credits?: string;
  }>;
}

export interface AgentRuntime {
  readonly kind: RuntimeKind;
  capabilities?(localSessionId?: string): Readonly<import("./AgentCapabilities.js").AgentCapabilities>;
  listSessionModels?(localSessionId: string): ModelOption[];
  readSubscriptionQuota?(localSessionId?: string, provider?: string): Promise<SubscriptionQuota | undefined>;
  getProcessInfo?(): AgentProcessInfo;
  getThreadWriterLockPath?(remoteSessionId: string): string | undefined;
  invalidateWriterCheck?(remoteSessionId: string): void;
  getAgentFamily?(): "codex" | "traex" | undefined;
  ownsThreadWriter?(localSessionId: string, remoteSessionId: string): boolean;
  releaseThreadWriter?(localSessionId: string, remoteSessionId: string): Promise<void>;
  createSession(input: CreateRuntimeSessionInput): Promise<RuntimeSession>;
  resumeSession(input: ResumeRuntimeSessionInput): Promise<RuntimeSession>;
  // Hydrate the saved same-thread snapshot without contacting the old Provider.
  // The runtime must verify a resume before any subsequent turn or remote operation.
  prepareSessionForSettings?(input: ResumeRuntimeSessionInput): Promise<RuntimeSession>;
  /** Negotiate missing capabilities only for an explicit fork request. */
  prepareFork?(remoteSessionId: string): Promise<void>;
  forkSession?(input: ForkRuntimeSessionInput): Promise<RuntimeSession>;
  /** Keep the prefix through lastTurnId (null for an empty thread). Only unsupported runtimes return undefined. */
  revertSession?(input: RevertRuntimeSessionInput): Promise<RuntimeSession | undefined>;
  getSession(localSessionId: string): RuntimeSession | undefined;
  // Drop local monitoring only; do not interrupt, unsubscribe, or archive remote work.
  forgetSession?(localSessionId: string): void;
  readSessionMetadata(remoteSessionId: string): Promise<RuntimeSessionMetadata>;
  listRemoteSessions?(input?: { searchTerm?: string; cursor?: string; limit?: number; catalogue?: boolean; archived?: boolean }): Promise<RemoteSessionPage>;
  readRemoteHistoryPage?(remoteSessionId: string, input: { cursor?: string; limit: number }): Promise<RemoteHistoryPage>;
  readSubagentProgress?(remoteSessionId: string): Promise<{ status: "running" | "completed" | "failed" | "cancelled"; completedAt?: number } | undefined>;
  readRemoteSession?(remoteSessionId: string, view?: "metadata" | "latest" | "latest-full"): Promise<RemoteSessionSummary>;
  readRemoteLatestUserPrompt?(remoteSessionId: string): Promise<string | undefined>;
  readRemoteSessionMetrics?(remoteSessionId: string): Promise<RemoteSessionMetrics>;
  getSessionStorageBytes?(localSessionId: string, remoteSessionId?: string): number | undefined;
  readRemoteForkSource?(remoteSessionId: string): Promise<RemoteSessionSummary>;
  listRemoteTurnSummaries?(remoteSessionId: string, input: { cursor?: string; limit: number }): Promise<RemoteTurnPage>;
  readConversation?(remoteSessionId: string, throughTurnId?: string): AsyncIterable<ConversationTurn>;
  readRemoteTurn?(remoteSessionId: string, turnId: string): Promise<RemoteTurnDetails>;
  inspectRemoteSessionActivity?(remoteSessionId: string): Promise<RemoteSessionActivity>;
  synchronizeSession(sessionId: string): Promise<RuntimeSession>;
  startTurn(sessionId: string, prompt: RuntimePrompt): Promise<string>;
  // Continue a verified Responses replay failure without resubmitting user input.
  recoverResponseContinuation?(sessionId: string, failedTurnId: string, signal?: AbortSignal): Promise<string>;
  steerTurn(sessionId: string, turnId: string, prompt: RuntimePrompt): Promise<void>;
  cancelTurn(sessionId: string, turnId: string, reason?: "user"): Promise<void>;
  interruptRemoteTurn?(remoteSessionId: string, turnId: string, options?: { sessionId: string; userStop: boolean }): Promise<void>;
  archiveRemoteSession?(remoteSessionId: string, options?: { allowUnmaterialized?: boolean }): Promise<void>;
  closeSession(sessionId: string): Promise<void>;
  setTitle?(sessionId: string, title: string): Promise<void>;
  getGoal?(sessionId: string): Promise<RuntimeGoal | undefined>;
  setGoal?(sessionId: string, update: RuntimeGoalUpdate): Promise<RuntimeGoal>;
  clearGoal?(sessionId: string): Promise<boolean>;
  setModel(sessionId: string, model: string, modelBackendVariant?: string): Promise<void>;
  setReasoningEffort(sessionId: string, effort: string): Promise<void>;
  setPermissionMode(sessionId: string, mode: PermissionMode): Promise<void>;
  setExecutionSettings?(
    sessionId: string,
    settings: RuntimeExecutionSettings,
    // Called after remote verification, before releasing the task's operation lock.
    persist?: (session: RuntimeSession, replacement?: RuntimeSettingsReplacement) => Promise<void>,
  ): Promise<RuntimeSession>;
  respondToApproval(sessionId: string, requestId: string, decision: ApprovalDecision): Promise<void>;
  listSkills?(cwd: string, forceReload?: boolean): Promise<RuntimeSkills>;
  listModels(modelProvider?: string, fallbackModel?: string): Promise<ModelOption[]>;
  listModelsWithStatus?(modelProvider?: string, fallbackModel?: string): Promise<ModelListResult>;
  listModelProviders?(): Promise<ModelProviderOption[]>;
  release?(options?: { force?: boolean }): Promise<RuntimeReleaseResult>;
  onEvent(listener: (event: RuntimeEvent) => void): () => void;
  close(): void;
}

export function supportsWorkspaceChat(runtime?: Pick<AgentRuntime, "getAgentFamily">): boolean {
  const family = runtime?.getAgentFamily?.();
  return family === "codex" || family === "traex";
}
