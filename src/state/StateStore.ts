import fs from "node:fs";
import { ApprovalDecisionStore } from "./ApprovalDecisionStore.js";
import { TurnPreviewJournal } from "./TurnPreviewJournal.js";
import { compactTurnView } from "../presentation/TurnStateReducer.js";
import type { TurnViewState } from "../presentation/turnViewTypes.js";
import { isTerminalTurnStatus } from "../presentation/turnStatus.js";
import { WORKSPACE_CONTEXT_PREFIX, workspaceContextKey } from "../presentation/WorkspaceContext.js";
import path from "node:path";
import Database from "better-sqlite3";
import { ScheduledTaskStore } from "../scheduling/ScheduledTaskStore.js";
import { migrations } from "./migrations.js";
import { ExecutionProvenanceStore } from "./ExecutionProvenanceStore.js";
import { InboundMessageStore } from "./InboundMessageStore.js";
import { readTaskMessageActivity, type TaskMessageActivity } from "./TaskMessageActivity.js";
import type { UpdateCheckSchedule, UpdateNotice } from "../updates/types.js";
import type { ConversationTurn, PlanStep, RuntimeExecutionSettings, RuntimeSession } from "../runtime/types.js";
import { previewToolHeading } from "../local-files/ToolCommandDisplay.js";
import { workspaceToolImagePaths } from "../local-files/WorkspaceToolImages.js";
import { dailyUsage, usageWindowStart, type UsageTurn } from "./WorkspaceUsage.js";
import { firstPromptTitle } from "../utils/taskTitle.js";

export interface PendingProviderSettings {
  localSessionId: string;
  contextKey: string;
  settings: RuntimeExecutionSettings;
  messageId?: string;
  replyMessageId?: string;
  activeTab?: "provider" | "model" | "thinking" | "permission" | "agent";
  error?: string;
}

export type SessionStatus = "starting" | "ready" | "running" | "closed" | "failed";

// Scheduled queue entries survive a safe restart, but an in-flight submission must block it.
const RESTART_BLOCKING_WORK_SQL = `NOT EXISTS (
    SELECT 1 FROM task_metadata m WHERE m.local_session_id = sessions.local_session_id AND m.kind = 'restart' AND m.key = 'pause'
  ) AND (sessions.status = 'running'
  OR EXISTS (
    SELECT 1 FROM queued_prompts q WHERE q.local_session_id = sessions.local_session_id
    AND NOT EXISTS (SELECT 1 FROM scheduled_runs r WHERE r.id = q.prompt_id)
  )
  OR EXISTS (
    SELECT 1 FROM scheduled_jobs j JOIN scheduled_runs r ON r.job_id = j.id
    WHERE j.local_session_id = sessions.local_session_id AND r.status IN ('dispatching','submitting','running')
  ))`;

const RESTART_PENDING_DELIVERY_SQL = `
  SELECT x.local_session_id
  FROM (
    SELECT last_turn_id AS turn_id FROM sessions WHERE last_turn_id IS NOT NULL
    UNION SELECT value FROM json_each(?)
  ) pending
  LEFT JOIN turn_deliveries d ON d.turn_id = pending.turn_id
  JOIN turn_snapshots s ON s.turn_id = pending.turn_id
  JOIN sessions x ON x.local_session_id = s.local_session_id
  WHERE d.final_delivered_at IS NULL
    AND json_extract(s.snapshot_json, '$.status') = 'completed'
    AND (length(coalesce(json_extract(s.snapshot_json, '$.finalResponse'), '')) > 0
      OR json_array_length(s.snapshot_json, '$.taskNotificationCard') > 0)
    AND coalesce(s.context_key, x.context_key) NOT LIKE '${WORKSPACE_CONTEXT_PREFIX}%'
    AND NOT EXISTS (SELECT 1 FROM task_metadata m WHERE m.local_session_id = x.local_session_id AND m.kind = 'restart' AND m.key = 'pause')`;

export interface UserContextRecord {
  contextKey: string;
  defaultAgent: string;
  currentSessionId?: string;
  previousSessionId?: string;
  boundProjectCwd?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChatContextRecord {
  contextKey: string;
  chatType: "p2p" | "group";
  name?: string;
  // Undefined for pre-tracking chats, empty for chats observed without a creation record.
  createdByAppId?: string;
  requiresMention: boolean;
  lastActivityAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SessionRecord {
  localSessionId: string;
  contextKey: string;
  agentName: string;
  cwd: string;
  acpSessionId?: string;
  runtimeKind?: "acp" | "codex";
  remoteSessionId?: string;
  title?: string;
  modelProvider?: string;
  model?: string;
  modelBackendVariant?: string;
  reasoningEffort?: string;
  permissionMode?: "auto" | "confirm";
  lastTurnId?: string;
  lastTurnStatus?: string;
  status: SessionStatus;
  createdAt: string;
  updatedAt: string;
}

export type MessageReactionStatus = "pending" | "updating" | "completed" | "failed" | "cancelled";

export interface MessageReactionRecord {
  messageId: string;
  contextKey: string;
  reactionId: string;
  emojiType: string;
  localSessionId?: string;
  turnId?: string;
  status: MessageReactionStatus;
  createdAt: string;
  updatedAt: string;
}

export interface TurnAnchorRecord {
  turnId: string;
  localSessionId: string;
  contextKey?: string;
}

export interface AgentBotTurnMessageRecord extends TurnAnchorRecord {
  messageKind: "progress" | "final";
}

export interface GoalCardDeliveryRecord {
  localSessionId: string;
  contextKey: string;
  messageId: string;
  updatedAt: string;
}

export interface CardActionBinding {
  token: string;
  value: Record<string, string>;
}

export interface TurnRuntimeOriginRecord {
  turnId: string;
  localSessionId: string;
  agentName: string;
  remoteSessionId: string;
  createdAt: string;
}

export interface CompletedTurnSnapshotRecord {
  turnId: string;
  parentTurnId?: string;
  snapshot: unknown;
  updatedAt: string;
}

export interface CompletedTurnIndexRecord {
  turnId: string;
  parentTurnId?: string;
  timestamp: number;
  updatedAt: string;
}

export interface WorkspaceMessageMatch {
  turn?: string;
  row: string;
  excerpt: string;
}

type WorkspaceTurnNode = { owner: string; linked: string | null; parent: string | null; workspaceParent: string | null; notification: number };

// Hide only structurally identified, finished notification turns; retain the stored records and branch links.
const WORKSPACE_NOTIFICATION_TURN_SQL = `EXISTS (
  SELECT 1 FROM turn_snapshots n INDEXED BY idx_workspace_notification_turn
  WHERE n.turn_id = s.turn_id AND json_array_length(n.snapshot_json, '$.taskNotificationCard') > 0
    AND json_extract(n.snapshot_json, '$.status') IN ('completed', 'failed', 'cancelled')
    AND coalesce(json_extract(n.snapshot_json, '$.prompt'), '') = ''
    AND coalesce(json_array_length(n.snapshot_json, '$.promptImagePaths'), 0) = 0
    AND json_extract(n.snapshot_json, '$.promptRequestId') IS NULL
    AND NOT EXISTS (SELECT 1 FROM json_each(n.snapshot_json, '$.activities') a WHERE json_extract(a.value, '$.kind') = 'user')
    AND NOT EXISTS (SELECT 1 FROM execution_provenance e WHERE e.turn_id = n.turn_id AND e.local_session_id = n.local_session_id))`;
type WorkspacePromptRow = {
  owner: string; startedAt: number | null; prompt: string | null; request: string | null;
  status: string; completedAt: number | null; durationMs: number | null;
  images: number | null; answer: string | null; followups: string | null;
};
type SearchMessages = { rid: number; revision: string; messages: { row: string; text: string }[]; preview?: WorkspacePromptRow };
const workspaceSearchAnswer = `CASE WHEN json_extract(snapshot_json, '$.status') = 'completed'
  AND json_extract(snapshot_json, '$.continuedToTurnId') IS NULL
  THEN coalesce(nullif(json_extract(snapshot_json, '$.finalResponse'), ''), json_extract(snapshot_json, '$.assistantText'))
  END`;
const workspacePromptColumns = `local_session_id AS owner,
  json_extract(snapshot_json, '$.startedAt') AS startedAt,
  json_extract(snapshot_json, '$.status') AS status,
  json_extract(snapshot_json, '$.completedAt') AS completedAt,
  json_extract(snapshot_json, '$.durationMs') AS durationMs,
  json_extract(snapshot_json, '$.prompt') AS prompt,
  json_extract(snapshot_json, '$.promptRequestId') AS request,
  json_array_length(snapshot_json, '$.promptImagePaths') AS images,
  CASE WHEN instr(snapshot_json, '"kind":"user"') THEN
    (SELECT json_group_array(json_object('id', json_extract(value, '$.id'), 'text', json_extract(value, '$.text'),
      'images', json_array_length(value, '$.localImagePaths'), 'startedAt', json_extract(value, '$.startedAt')))
     FROM json_each(snapshot_json, '$.activities') WHERE json_extract(value, '$.kind') = 'user')
  END AS followups`;

export function matchWorkspaceMessage(text: string, query: string, row: string, turn?: string): WorkspaceMessageMatch | undefined {
  const index = text.toLowerCase().indexOf(query);
  if (index < 0) return;
  const start = Math.max(0, index - 16), end = index + query.length + 64;
  const excerpt = (start ? "…" : "") + text.slice(start, end).replace(/\s+/gu, " ").trim() + (end < text.length ? "…" : "");
  return { turn, row, excerpt };
}

export interface TurnPromptSummary {
  status?: string;
  prompt?: string;
  taskNotification?: boolean;
  taskTitle?: string;
  startedAt?: number;
  completedAt?: number;
}

export interface ImportedCompletedTurnRecord {
  turnId: string;
  snapshot: unknown;
  updatedAt: string;
}

export interface ForkHistorySourceRecord {
  sourceLocalSessionId?: string;
  sourceRemoteSessionId?: string;
  sourceTurnId: string;
  sourceTurnPrompt?: string;
  sourceTurnStartedAt?: number;
  sourceTurnCompletedAt?: number;
  sourceTurnHistoryCount?: number;
  createdAt: string;
}

export interface QueuedPromptRecord {
  promptId: string;
  localSessionId: string;
  contextKey: string;
  text: string;
  displayPrompt?: string;
  localImagePaths?: string[];
  messageId?: string;
  replyMessageId?: string;
  createdAt: string;
}

export type TurnAttemptStatus =
  | "accepted"
  | "running"
  | "recovering"
  | "cancelling"
  | "completed"
  | "failed"
  | "cancelled"
  | "interrupted"
  | "unknown";

export type TurnSubmissionState = "not_submitted" | "submission_unknown" | "submitted";

export interface TurnAttemptRecord {
  attemptId: string;
  localSessionId: string;
  contextKey: string;
  promptText: string;
  localImagePaths?: string[];
  messageId?: string;
  replyMessageId?: string;
  pendingTurnId?: string;
  turnId?: string;
  recoveredFromTurnId?: string;
  recoveryCount: number;
  retryCount: number;
  status: TurnAttemptStatus;
  submissionState: TurnSubmissionState;
  executionGeneration: number;
  createdAt: string;
  updatedAt: string;
}

export interface PersistedTurnSnapshotRecord {
  turnId: string;
  localSessionId: string;
  contextKey?: string;
  snapshot: unknown;
  updatedAt: string;
}

interface UserContextRow {
  context_key: string;
  default_agent: string;
  current_session_id: string | null;
  previous_session_id: string | null;
  bound_project_cwd: string | null;
  created_at: string;
  updated_at: string;
}

interface ChatContextRow {
  context_key: string;
  chat_type: "p2p" | "group";
  chat_name: string | null;
  created_by_app_id: string | null;
  require_mention: number;
  last_activity_at: string | null;
  created_at: string;
  updated_at: string;
}

interface SessionRow {
  local_session_id: string;
  context_key: string;
  agent_name: string;
  cwd: string;
  acp_session_id: string | null;
  runtime_kind: "acp" | "codex" | null;
  remote_session_id: string | null;
  title: string | null;
  model_provider: string | null;
  model_backend_variant: string | null;
  model: string | null;
  reasoning_effort: string | null;
  permission_mode: "auto" | "confirm" | null;
  last_turn_id: string | null;
  last_turn_status: string | null;
  status: SessionStatus;
  created_at: string;
  updated_at: string;
}

interface MessageReactionRow {
  message_id: string;
  context_key: string;
  reaction_id: string;
  emoji_type: string;
  local_session_id: string | null;
  turn_id: string | null;
  status: MessageReactionStatus;
  created_at: string;
  updated_at: string;
}

interface QueuedPromptRow {
  prompt_id: string;
  local_session_id: string;
  context_key: string;
  prompt_text: string;
  display_prompt: string | null;
  local_image_paths_json: string;
  message_id: string | null;
  reply_message_id: string | null;
  created_at: string;
}

interface TurnAttemptRow {
  execution_generation: number;
  attempt_id: string;
  local_session_id: string;
  context_key: string;
  prompt_text: string;
  local_image_paths_json: string;
  message_id: string | null;
  reply_message_id: string | null;
  pending_turn_id: string | null;
  turn_id: string | null;
  recovered_from_turn_id: string | null;
  recovery_count: number;
  retry_count: number;
  status: TurnAttemptStatus;
  submission_state: TurnSubmissionState;
  created_at: string;
  updated_at: string;
}

export type DraftFeature = "suggestion" | "prediction";
export type DraftMeasurement = { elapsedMs?: number; tokens?: number; receipt?: string };
type DraftStats = {
  executions: number; completed: number; elapsedMs: number; generated: number;
  accepted: number; tokens: number; reported: number;
};

export class StateStore {
  readonly identity: ProfileIdentityStore;
  readonly approvals: ApprovalDecisionStore;
  private readonly db: Database.Database;
  private readonly queuedPromptDispatches = new Map<string, QueuedPromptRecord>();
  private readonly deliveringTurns = new Map<string, Promise<void>>();
  private replyRevision = 0;
  private readonly searchMessages = new Map<string, SearchMessages>();
  private readonly searchListeners = new Set<(id: string) => void>();

  onWorkspaceHistoryChanged(listener: (id: string) => void) {
    this.searchListeners.add(listener);
    return () => this.searchListeners.delete(listener);
  }

  workspaceSearchRevision(id: string) {
    return this.db.prepare("SELECT max(updated_at) FROM turn_snapshots WHERE local_session_id=?").pluck().get(id) as string | null;
  }

  clearWorkspaceSearchCache() {
    this.searchMessages.clear();
  }
  private searchDataVersion?: number;
  readonly previews: TurnPreviewJournal;
  readonly inMemory: boolean;
  readonly schedules: ScheduledTaskStore;
  readonly provenance: ExecutionProvenanceStore;
  readonly inboundMessages: InboundMessageStore;

  constructor(sqlitePath: string, onPreviewError?: (error: unknown) => void) {
    this.inMemory = sqlitePath === ":memory:";
    this.previews = new TurnPreviewJournal(this.inMemory ? ":memory:" : path.join(path.dirname(sqlitePath), "turn-previews"), onPreviewError);
    if (!this.inMemory) fs.mkdirSync(path.dirname(sqlitePath), { recursive: true });
    this.db = new Database(sqlitePath);
    if (this.inMemory) this.db.pragma("temp_store = MEMORY");
    this.db.function("workspace_tool_heading", { deterministic: true }, (title: string | null, kind: string | null, command: string | null) => {
      const heading = previewToolHeading({ title: title ?? "", kind: kind ?? "工具", command: command ?? undefined }, "命令");
      return JSON.stringify({ ...heading, title: heading.title.slice(0, 240) });
    });
    this.db.function("workspace_image_count", { deterministic: true },
      (kind, status, imagePath, command) => workspaceToolImagePaths({ kind, status, imagePath, command }).length);
    this.db.pragma("journal_mode = WAL");
    for (const migration of migrations) {
      this.db.exec(migration);
    }
    this.db.exec("UPDATE message_reactions SET status = 'pending' WHERE status = 'updating'");
    this.ensureUserContextColumns();
    this.ensureSessionColumns();
    this.ensureTurnSnapshotColumns();
    this.ensureChatContextColumns();
    this.ensureTurnAttemptColumns();
    this.ensureQueuedPromptColumns();
    this.ensureRecentContextReceiptColumns();
    this.identity = new ProfileIdentityStore(this.db);
    this.approvals = new ApprovalDecisionStore(this.db);
    this.schedules = new ScheduledTaskStore(this.db);
    this.provenance = new ExecutionProvenanceStore(this.db);
    this.inboundMessages = new InboundMessageStore(this.db);
    this.initializeContextSessionMappings();
    this.db.exec("DROP INDEX IF EXISTS idx_sessions_remote_session_id_unique");
    this.reconcileDuplicateRemoteSessions();
    this.repairLegacyWorkspaceForkBindings();
    this.repairWorkspacePlaceholderTitles();
    this.db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_agent_remote_session_unique
      ON sessions(agent_name, remote_session_id)
      WHERE remote_session_id IS NOT NULL
    `);
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_chat_contexts_activity
      ON chat_contexts(last_activity_at)
    `);
  }

  getUpdateCheckSchedule(): UpdateCheckSchedule | undefined {
    const row = this.db.prepare("SELECT value_json FROM update_check_schedule WHERE id = 1")
      .get() as { value_json: string } | undefined;
    return row ? JSON.parse(row.value_json) as UpdateCheckSchedule : undefined;
  }

  getPendingProviderSettings(localSessionId: string): PendingProviderSettings | undefined {
    const row = this.db.prepare("SELECT value_json FROM pending_provider_settings WHERE local_session_id = ?")
      .get(localSessionId) as { value_json: string } | undefined;
    return row ? JSON.parse(row.value_json) as PendingProviderSettings : undefined;
  }

  savePendingProviderSettings(pending: PendingProviderSettings): void {
    this.db.prepare(`INSERT INTO pending_provider_settings (local_session_id, value_json) VALUES (?, ?)
      ON CONFLICT(local_session_id) DO UPDATE SET value_json = excluded.value_json`)
      .run(pending.localSessionId, JSON.stringify(pending));
  }

  deletePendingProviderSettings(localSessionId: string): void {
    this.db.prepare("DELETE FROM pending_provider_settings WHERE local_session_id = ?").run(localSessionId);
  }

  listPendingProviderSettings(): PendingProviderSettings[] {
    const rows = this.db.prepare("SELECT value_json FROM pending_provider_settings").all() as Array<{ value_json: string }>;
    return rows.map((row) => JSON.parse(row.value_json) as PendingProviderSettings);
  }

  saveUpdateCheckSchedule(schedule: UpdateCheckSchedule): void {
    this.db.prepare(`INSERT INTO update_check_schedule (id, value_json) VALUES (1, ?)
      ON CONFLICT(id) DO UPDATE SET value_json = excluded.value_json`).run(JSON.stringify(schedule));
  }

  getUpdateNotice(version: string): UpdateNotice | undefined {
    const row = this.db.prepare("SELECT value_json FROM update_notices WHERE version = ?")
      .get(version) as { value_json: string } | undefined;
    return row ? JSON.parse(row.value_json) as UpdateNotice : undefined;
  }

  saveUpdateNotice(notice: UpdateNotice): void {
    this.db.prepare(`INSERT INTO update_notices (version, status, value_json) VALUES (?, ?, ?)
      ON CONFLICT(version) DO UPDATE SET status = excluded.status, value_json = excluded.value_json`)
      .run(notice.version, notice.status, JSON.stringify(notice));
  }

  listPendingUpdateNotices(): UpdateNotice[] {
    const rows = this.db.prepare(`SELECT value_json FROM update_notices
      WHERE status IN ('announcing', 'countdown', 'preparing', 'scheduled', 'installing')`)
      .all() as Array<{ value_json: string }>;
    return rows.map((row) => JSON.parse(row.value_json) as UpdateNotice);
  }

  saveGoalCardDelivery(localSessionId: string, contextKey: string, messageId: string): void {
    const updatedAt = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO goal_card_deliveries (local_session_id, context_key, message_id, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(local_session_id, context_key) DO UPDATE SET
        message_id = excluded.message_id,
        updated_at = excluded.updated_at
    `).run(localSessionId, contextKey, messageId, updatedAt);
  }

  getGoalCardDelivery(localSessionId: string, contextKey: string): GoalCardDeliveryRecord | undefined {
    const row = this.db.prepare(`
      SELECT local_session_id, context_key, message_id, updated_at
      FROM goal_card_deliveries
      WHERE local_session_id = ? AND context_key = ?
    `).get(localSessionId, contextKey) as {
      local_session_id: string;
      context_key: string;
      message_id: string;
      updated_at: string;
    } | undefined;
    return row ? goalCardDeliveryFromRow(row) : undefined;
  }

  listGoalCardDeliveries(localSessionId: string): GoalCardDeliveryRecord[] {
    const rows = this.db.prepare(`
      SELECT local_session_id, context_key, message_id, updated_at
      FROM goal_card_deliveries
      WHERE local_session_id = ?
      ORDER BY updated_at ASC
    `).all(localSessionId) as Array<{
      local_session_id: string;
      context_key: string;
      message_id: string;
      updated_at: string;
    }>;
    return rows.map(goalCardDeliveryFromRow);
  }

  upsertCardActionBindings(messageId: string, bindings: CardActionBinding[]): void {
    if (bindings.length === 0) return;
    const createdAt = new Date().toISOString();
    const upsert = this.db.prepare(`
      INSERT INTO card_action_bindings (message_id, token, value_json, created_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(message_id, token) DO UPDATE SET
        value_json = excluded.value_json,
        created_at = excluded.created_at
    `);
    this.db.transaction(() => {
      for (const binding of bindings) {
        upsert.run(messageId, binding.token, JSON.stringify(binding.value), createdAt);
      }
    })();
  }

  retainCardActionBindings(messageId: string, tokens: string[]): void {
    if (tokens.length === 0) {
      this.db.prepare("DELETE FROM card_action_bindings WHERE message_id = ?").run(messageId);
      return;
    }
    const placeholders = tokens.map(() => "?").join(", ");
    this.db.prepare(`
      DELETE FROM card_action_bindings
      WHERE message_id = ? AND token NOT IN (${placeholders})
    `).run(messageId, ...tokens);
  }

  getCardActionBinding(messageId: string, token: string): Record<string, unknown> | undefined {
    const row = this.db.prepare(`
      SELECT value_json
      FROM card_action_bindings
      WHERE message_id = ? AND token = ?
    `).get(messageId, token) as { value_json: string } | undefined;
    if (!row) return undefined;
    try {
      const value = JSON.parse(row.value_json) as unknown;
      return value && typeof value === "object" && !Array.isArray(value)
        ? value as Record<string, unknown>
        : undefined;
    } catch {
      return undefined;
    }
  }

  close(): void {
    this.searchMessages.clear();
    this.previews.close();
    this.db.close();
  }

  getOrCreateUserContext(contextKey: string, defaultAgent: string): UserContextRecord {
    const existing = this.db
      .prepare("SELECT * FROM user_contexts WHERE context_key = ?")
      .get(contextKey) as UserContextRow | undefined;

    if (existing) {
      return mapUserContext(existing);
    }

    const now = new Date().toISOString();
    this.db
      .prepare(
        `
        INSERT INTO user_contexts (context_key, default_agent, current_session_id, created_at, updated_at)
        VALUES (?, ?, NULL, ?, ?)
        `,
      )
      .run(contextKey, defaultAgent, now, now);

    return {
      contextKey,
      defaultAgent,
      createdAt: now,
      updatedAt: now,
    };
  }

  getUserContext(contextKey: string): UserContextRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM user_contexts WHERE context_key = ?")
      .get(contextKey) as UserContextRow | undefined;
    return row ? mapUserContext(row) : undefined;
  }

  listUserContexts(): UserContextRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM user_contexts ORDER BY created_at ASC")
      .all() as UserContextRow[];
    return rows.map(mapUserContext);
  }

  recordChatContext(contextKey: string, chatType: "p2p" | "group", name?: string, createdByAppId?: string): void {
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO chat_contexts (context_key, chat_type, chat_name, created_by_app_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(context_key) DO UPDATE SET
        chat_type = excluded.chat_type,
        chat_name = coalesce(excluded.chat_name, chat_contexts.chat_name),
        created_by_app_id = coalesce(nullif(excluded.created_by_app_id, ''), chat_contexts.created_by_app_id),
        updated_at = excluded.updated_at
    `).run(contextKey, chatType, name?.trim() || null, createdByAppId ?? "", now, now);
  }

  hasGroupCreationAudit(contextKey: string): boolean {
    return Boolean(this.db.prepare(`
      SELECT 1 FROM audit_events
      WHERE event_type IN ('workspace_task_group_created', 'session_switch_group')
        AND json_extract(payload_json, '$.groupContextKey') = ? LIMIT 1
    `).get(contextKey));
  }

  getChatContext(contextKey: string): ChatContextRecord | undefined {
    const row = this.db.prepare("SELECT * FROM chat_contexts WHERE context_key = ?")
      .get(contextKey) as ChatContextRow | undefined;
    return row ? mapChatContext(row) : undefined;
  }

  setChatRequiresMention(contextKey: string, requiresMention: boolean): void {
    const now = new Date().toISOString();
    this.db.prepare(`
      UPDATE chat_contexts
      SET require_mention = ?, updated_at = ?
      WHERE context_key = ? AND chat_type = 'group'
    `).run(requiresMention ? 1 : 0, now, contextKey);
  }

  chatRequiresMention(contextKey: string): boolean {
    const row = this.db.prepare(`
      SELECT require_mention
      FROM chat_contexts
      WHERE context_key = ? AND chat_type = 'group'
    `).get(contextKey) as { require_mention: number } | undefined;
    return row?.require_mention === 1;
  }

  listChatContexts(chatType?: "p2p" | "group"): ChatContextRecord[] {
    const rows = chatType
      ? this.db.prepare(`
          SELECT * FROM chat_contexts
          WHERE chat_type = ?
          ORDER BY updated_at DESC
        `).all(chatType) as ChatContextRow[]
      : this.db.prepare("SELECT * FROM chat_contexts ORDER BY updated_at DESC").all() as ChatContextRow[];
    return rows.map(mapChatContext);
  }

  markChatActive(contextKey: string, activeAt = new Date()): void {
    const timestamp = activeAt.toISOString();
    this.db.prepare(`
      UPDATE chat_contexts
      SET last_activity_at = ?, updated_at = ?
      WHERE context_key = ?
    `).run(timestamp, timestamp, contextKey);
  }

  listRecentlyActiveChatContexts(since: Date): ChatContextRecord[] {
    const rows = this.db.prepare(`
      SELECT * FROM chat_contexts
      WHERE last_activity_at >= ?
      ORDER BY last_activity_at DESC
    `).all(since.toISOString()) as ChatContextRow[];
    return rows.map(mapChatContext);
  }

  removeChatContext(contextKey: string): string[] {
    const threadPrefix = `${contextKey}:thread_id:`;
    const linked = this.db.prepare(`
      SELECT DISTINCT local_session_id
      FROM context_sessions
      WHERE context_key = ? OR instr(context_key, ?) = 1
    `).all(contextKey, threadPrefix) as Array<{ local_session_id: string }>;
    const remove = this.db.transaction(() => {
      this.db.prepare(`
        DELETE FROM context_sessions
        WHERE context_key = ? OR instr(context_key, ?) = 1
      `).run(contextKey, threadPrefix);
      this.db.prepare(`
        DELETE FROM user_contexts
        WHERE context_key = ? OR instr(context_key, ?) = 1
      `).run(contextKey, threadPrefix);
      this.db.prepare(`
        DELETE FROM chat_contexts
        WHERE context_key = ? OR instr(context_key, ?) = 1
      `).run(contextKey, threadPrefix);
    });
    remove();
    return linked.map((row) => row.local_session_id);
  }

  enqueuePrompt(input: {
    promptId: string;
    localSessionId: string;
    contextKey: string;
    text: string;
    displayPrompt?: string;
    localImagePaths?: string[];
    messageId?: string;
    replyMessageId?: string;
    createdAt?: string;
  }): QueuedPromptRecord {
    const createdAt = input.createdAt ?? new Date().toISOString();
    this.db.prepare(`
      INSERT INTO queued_prompts (
        prompt_id, local_session_id, context_key, prompt_text, display_prompt, local_image_paths_json,
        message_id, reply_message_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.promptId,
      input.localSessionId,
      input.contextKey,
      input.text,
      input.displayPrompt ?? null,
      JSON.stringify(input.localImagePaths ?? []),
      input.messageId ?? null,
      input.replyMessageId ?? null,
      createdAt,
    );
    return {
      ...input,
      localImagePaths: input.localImagePaths?.length ? [...input.localImagePaths] : undefined,
      createdAt,
    };
  }

  listQueuedPrompts(localSessionId: string): QueuedPromptRecord[] {
    const rows = this.db.prepare(`
      SELECT * FROM queued_prompts
      WHERE local_session_id = ?
      ORDER BY created_at ASC, rowid ASC
    `).all(localSessionId) as QueuedPromptRow[];
    return rows.map(mapQueuedPrompt);
  }

  // Keep the claimed prompt readable in Workspace while its chat entry is being published.
  trackQueuedPromptDispatch(prompt: QueuedPromptRecord): () => void {
    this.queuedPromptDispatches.set(prompt.promptId, prompt);
    return () => {
      if (this.queuedPromptDispatches.get(prompt.promptId) === prompt) this.queuedPromptDispatches.delete(prompt.promptId);
    };
  }

  listQueuedPromptDispatches(localSessionId: string): QueuedPromptRecord[] {
    return [...this.queuedPromptDispatches.values()].filter(prompt => prompt.localSessionId === localSessionId);
  }

  getQueuedPrompt(localSessionId: string, promptId: string): QueuedPromptRecord | undefined {
    const row = this.db.prepare("SELECT * FROM queued_prompts WHERE local_session_id = ? AND prompt_id = ?")
      .get(localSessionId, promptId) as QueuedPromptRow | undefined;
    return row ? mapQueuedPrompt(row) : undefined;
  }

  updateQueuedPrompt(previous: QueuedPromptRecord, content: Pick<QueuedPromptRecord, "text" | "displayPrompt">): boolean {
    const updated = this.db.prepare(`
      UPDATE queued_prompts SET prompt_text = ?, display_prompt = ?
      WHERE local_session_id = ? AND prompt_id = ? AND prompt_text = ? AND display_prompt IS ?
    `).run(content.text, content.displayPrompt ?? null, previous.localSessionId, previous.promptId,
      previous.text, previous.displayPrompt ?? null);
    return updated.changes === 1;
  }

  hasQueuedPrompt(promptId: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM queued_prompts WHERE prompt_id = ?").get(promptId));
  }

  peekQueuedPrompt(localSessionId: string): QueuedPromptRecord | undefined {
    const row = this.db.prepare(`SELECT * FROM queued_prompts WHERE local_session_id = ?
      ORDER BY created_at ASC, rowid ASC LIMIT 1`).get(localSessionId) as QueuedPromptRow | undefined;
    return row ? mapQueuedPrompt(row) : undefined;
  }

  listQueuedPromptSessionIds(includeDispatching = false): string[] {
    const rows = this.db.prepare(`
      SELECT local_session_id, min(created_at) AS first_created_at, min(rowid) AS first_rowid
      FROM queued_prompts
      GROUP BY local_session_id
      ORDER BY first_created_at ASC, first_rowid ASC
    `).all() as Array<{ local_session_id: string }>;
    const sessions = rows.map((row) => row.local_session_id);
    if (!includeDispatching) return sessions;
    return [...new Set([...sessions, ...Array.from(this.queuedPromptDispatches.values(), (prompt) => prompt.localSessionId)])];
  }

  countQueuedPrompts(localSessionId: string): number {
    const row = this.db.prepare(`
      SELECT count(*) AS count FROM queued_prompts WHERE local_session_id = ?
    `).get(localSessionId) as { count: number };
    return row.count;
  }

  takeNextQueuedPrompt(localSessionId: string): QueuedPromptRecord | undefined {
    const take = this.db.transaction(() => {
      while (true) {
        const row = this.db.prepare(`
          SELECT * FROM queued_prompts
          WHERE local_session_id = ?
          ORDER BY created_at ASC, rowid ASC
          LIMIT 1
        `).get(localSessionId) as QueuedPromptRow | undefined;
        if (!row) return undefined;
        this.db.prepare("DELETE FROM queued_prompts WHERE prompt_id = ?").run(row.prompt_id);
        if (!this.schedules.claimStart(row.prompt_id)) continue;
        const prompt = mapQueuedPrompt(row);
        if (this.schedules.getRun(row.prompt_id)) {
          const existing = this.getTurnAttempt(row.prompt_id);
          if (existing) {
            if (existing.submissionState !== "not_submitted" || existing.turnId) {
              this.schedules.finish(row.prompt_id, "unknown", "存在无法安全重发的提交记录，未自动派发。");
              continue;
            }
            this.updateTurnAttempt(row.prompt_id, { status: "accepted", pendingTurnId: null,
              executionGeneration: this.executionGeneration(localSessionId) });
          } else {
            this.createTurnAttempt({ attemptId: row.prompt_id, localSessionId, contextKey: row.context_key,
              promptText: row.prompt_text, localImagePaths: prompt.localImagePaths,
              replyMessageId: row.reply_message_id ?? undefined });
          }
        }
        return prompt;
      }
    });
    return take();
  }

  claimQueuedPromptForImmediateSend(prompt: QueuedPromptRecord): boolean {
    return this.db.transaction(() => {
      const current = this.getQueuedPrompt(prompt.localSessionId, prompt.promptId);
      if (!current || current.text !== prompt.text || current.displayPrompt !== prompt.displayPrompt) return false;
      const run = this.schedules.getRun(prompt.promptId);
      if (run) {
        const attempt = this.getTurnAttempt(run.id);
        if (attempt && (attempt.submissionState !== "not_submitted" || attempt.turnId)) return false;
        if (!this.schedules.claimStart(run.id)) return false;
        this.schedules.saveRun({ ...this.schedules.getRun(run.id)!, status: "submitting" });
      }
      this.db.prepare("DELETE FROM queued_prompts WHERE local_session_id = ? AND prompt_id = ?").run(prompt.localSessionId, prompt.promptId);
      return true;
    })();
  }

  restoreQueuedPromptAfterImmediateSend(prompt: QueuedPromptRecord): void {
    this.db.transaction(() => {
      const run = this.schedules.getRun(prompt.promptId);
      if (run) {
        if (run.status !== "submitting") return;
        this.schedules.saveRun({ ...run, status: "queued", startedAt: undefined });
        if (!this.schedules.canSubmit(run.id)) return;
      }
      if (!this.hasQueuedPrompt(prompt.promptId)) this.enqueuePrompt(prompt);
    })();
  }

  cancelQueuedPrompt(promptId: string, localSessionId: string): QueuedPromptRecord | undefined {
    const cancel = this.db.transaction(() => {
      const row = this.db.prepare(`
        SELECT * FROM queued_prompts WHERE prompt_id = ? AND local_session_id = ?
      `).get(promptId, localSessionId) as QueuedPromptRow | undefined;
      if (!row) return undefined;
      this.db.prepare("DELETE FROM queued_prompts WHERE prompt_id = ?").run(promptId);
      const scheduled = this.schedules.getRun(promptId);
      if (scheduled?.status === "queued") this.schedules.finish(promptId, "cancelled", "已取消排队。");
      return mapQueuedPrompt(row);
    });
    return cancel();
  }

  cancelWorkspaceQueuedPrompt(promptId: string, localSessionId: string, request: string) {
    return this.db.transaction(() => {
      const fingerprint = JSON.stringify(["cancel-queued-prompt", localSessionId, promptId]);
      const previous = this.workspaceRequest(request);
      if (previous) {
        if (previous.fingerprint !== fingerprint) throw new Error("该请求标识已用于另一项操作。");
        return { cancelled: previous.status === "accepted", prompt: undefined };
      }
      this.beginWorkspaceRequest(request, localSessionId, fingerprint);
      const prompt = this.cancelQueuedPrompt(promptId, localSessionId);
      this.updateWorkspaceRequest(request, prompt ? "accepted" : "stale");
      return { cancelled: Boolean(prompt), prompt };
    })();
  }

  createTurnAttempt(input: {
    attemptId: string;
    localSessionId: string;
    contextKey: string;
    promptText: string;
    localImagePaths?: string[];
    messageId?: string;
    replyMessageId?: string;
    pendingTurnId?: string;
    turnId?: string;
    recoveredFromTurnId?: string;
    recoveryCount?: number;
    retryCount?: number;
    submissionState?: TurnSubmissionState;
    executionGeneration?: number;
    status?: Extract<TurnAttemptStatus, "accepted" | "running" | "recovering">;
    createdAt?: string;
    updatedAt?: string;
  }, beforeCreate?: () => void): TurnAttemptRecord {
    if (beforeCreate) return this.db.transaction(() => {
      beforeCreate();
      return this.createTurnAttempt(input);
    })();
    const createdAt = input.createdAt ?? new Date().toISOString();
    const updatedAt = input.updatedAt ?? createdAt;
    const status = input.status ?? (input.turnId ? "running" : "accepted");
    this.db.prepare(`
      INSERT INTO turn_attempts (
        attempt_id, local_session_id, context_key, prompt_text, local_image_paths_json,
        message_id, reply_message_id, pending_turn_id, turn_id, recovered_from_turn_id,
        recovery_count, retry_count, submission_state, status, created_at, updated_at, execution_generation
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.attemptId,
      input.localSessionId,
      input.contextKey,
      input.promptText,
      JSON.stringify(input.localImagePaths ?? []),
      input.messageId ?? null,
      input.replyMessageId ?? null,
      input.pendingTurnId ?? null,
      input.turnId ?? null,
      input.recoveredFromTurnId ?? null,
      input.recoveryCount ?? 0,
      input.retryCount ?? 0,
      input.submissionState ?? (input.turnId ? "submitted" : "not_submitted"),
      status,
      createdAt,
      updatedAt,
      input.executionGeneration ?? this.executionGeneration(input.localSessionId),
    );
    return this.getTurnAttempt(input.attemptId)!;
  }

  getTurnAttempt(attemptId: string): TurnAttemptRecord | undefined {
    const row = this.db.prepare("SELECT * FROM turn_attempts WHERE attempt_id = ?")
      .get(attemptId) as TurnAttemptRow | undefined;
    return row ? mapTurnAttempt(row) : undefined;
  }

  findLatestTurnAttemptByTurnId(turnId: string): TurnAttemptRecord | undefined {
    const row = this.db.prepare("SELECT * FROM turn_attempts WHERE turn_id = ? ORDER BY rowid DESC LIMIT 1")
      .get(turnId) as TurnAttemptRow | undefined;
    return row ? mapTurnAttempt(row) : undefined;
  }

  isLatestTurnAttempt(attemptId: string): boolean {
    return Boolean(this.db.prepare(`SELECT 1 FROM turn_attempts source WHERE source.attempt_id = ?
      AND NOT EXISTS (SELECT 1 FROM turn_attempts newer
        WHERE newer.local_session_id = source.local_session_id AND newer.rowid > source.rowid)`)
      .get(attemptId));
  }

  claimRecoveryContinuation(attemptId: string, promptText: string, resumeBeforeQueue = false): TurnAttemptRecord | undefined {
    return this.db.transaction(() => {
      const source = this.getTurnAttempt(attemptId);
      if (!source?.turnId || source.submissionState !== "submitted" || !isIncompleteTurnAttemptStatus(source.status)
        || source.executionGeneration !== this.executionGeneration(source.localSessionId)
        || !this.isLatestTurnAttempt(attemptId) || (!resumeBeforeQueue && this.countQueuedPrompts(source.localSessionId) > 0)) return undefined;
      const continuationId = `recovery_continuation:${source.localSessionId}:${source.turnId}`;
      if (this.getTurnAttempt(continuationId)) return undefined;
      // Commit the terminal source and its one-shot successor together, including across a second crash.
      this.updateTurnAttempt(attemptId, { status: "cancelled" });
      return this.createTurnAttempt({
        attemptId: continuationId, localSessionId: source.localSessionId, contextKey: source.contextKey,
        promptText, messageId: source.messageId, replyMessageId: source.replyMessageId,
        recoveredFromTurnId: source.turnId, recoveryCount: 1, executionGeneration: source.executionGeneration,
      });
    })();
  }

  hasTurnAttemptsForSession(localSessionId: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM turn_attempts WHERE local_session_id = ? LIMIT 1")
      .get(localSessionId));
  }

  hasStoppedTurnAttemptForTurn(turnId: string): boolean {
    return Boolean(this.db.prepare(`SELECT 1 FROM turn_attempts WHERE turn_id = ?
      AND execution_generation < COALESCE((SELECT generation FROM task_execution_control
        WHERE local_session_id = turn_attempts.local_session_id), 0) LIMIT 1`).get(turnId));
  }

  findIncompleteTurnAttemptForSession(localSessionId: string): TurnAttemptRecord | undefined {
    const row = this.db.prepare(`
      SELECT * FROM turn_attempts
      WHERE local_session_id = ?
        AND status IN ('accepted', 'running', 'recovering')
      ORDER BY updated_at DESC, rowid DESC
      LIMIT 1
    `).get(localSessionId) as TurnAttemptRow | undefined;
    return row ? mapTurnAttempt(row) : undefined;
  }

  listIncompleteTurnAttempts(): TurnAttemptRecord[] {
    const rows = this.db.prepare(`
      SELECT * FROM turn_attempts
      WHERE status IN ('accepted', 'running', 'recovering')
      ORDER BY created_at ASC, rowid ASC
    `).all() as TurnAttemptRow[];
    return rows.map(mapTurnAttempt);
  }

  listRecentlyInterruptedTurnAttempts(cutoff: string): TurnAttemptRecord[] {
    const rows = this.db.prepare(`SELECT source.* FROM turn_attempts source
      WHERE source.status = 'cancelled' AND source.turn_id IS NOT NULL
        AND source.submission_state = 'submitted' AND source.updated_at >= ?
        AND source.execution_generation = COALESCE((SELECT generation FROM task_execution_control
          WHERE local_session_id = source.local_session_id), 0)
        AND NOT EXISTS (SELECT 1 FROM turn_attempts newer
          WHERE newer.local_session_id = source.local_session_id AND newer.rowid > source.rowid)
      ORDER BY source.updated_at, source.rowid`).all(cutoff) as TurnAttemptRow[];
    return rows.map(mapTurnAttempt);
  }

  prepareInterruptedTurnAttemptRecovery(attemptId: string, cutoff: string): TurnAttemptRecord | undefined {
    return this.db.transaction(() => {
      const source = this.getTurnAttempt(attemptId);
      if (!source?.turnId || source.status !== "cancelled" || source.submissionState !== "submitted"
        || source.updatedAt < cutoff || source.executionGeneration !== this.executionGeneration(source.localSessionId)
        || !this.isLatestTurnAttempt(attemptId)) return undefined;
      // Checking an interruption is not new execution activity; retain the original recovery deadline.
      this.db.prepare("UPDATE turn_attempts SET status = 'recovering' WHERE attempt_id = ?").run(attemptId);
      return this.getTurnAttempt(attemptId);
    })();
  }

  markTurnAttemptRecovering(attemptId: string): void {
    this.db.prepare(`UPDATE turn_attempts SET status = 'recovering' WHERE attempt_id = ?
      AND status IN ('accepted', 'running', 'recovering')
      AND execution_generation = COALESCE((SELECT generation FROM task_execution_control
        WHERE local_session_id = turn_attempts.local_session_id), 0)`).run(attemptId);
  }

  listCancellationRequestedTurnAttempts(): TurnAttemptRecord[] {
    const rows = this.db.prepare(`
      SELECT * FROM turn_attempts
      WHERE status = 'cancelling'
      ORDER BY created_at ASC, rowid ASC
    `).all() as TurnAttemptRow[];
    return rows.map(mapTurnAttempt);
  }

  updateTurnAttempt(
    attemptId: string,
    patch: Partial<{
      messageId: string | null;
      replyMessageId: string | null;
      pendingTurnId: string | null;
      turnId: string | null;
      recoveredFromTurnId: string | null;
      recoveryCount: number;
      retryCount: number;
      submissionState: TurnSubmissionState;
      executionGeneration: number;
      status: TurnAttemptStatus;
    }>,
  ): void {
    const existing = this.getTurnAttempt(attemptId);
    if (!existing) return;
    const value = <T>(candidate: T | null | undefined, fallback: T | undefined): T | null =>
      candidate === undefined ? fallback ?? null : candidate;
    this.db.prepare(`
      UPDATE turn_attempts
      SET message_id = ?, reply_message_id = ?, pending_turn_id = ?, turn_id = ?,
          recovered_from_turn_id = ?, recovery_count = ?, retry_count = ?, submission_state = ?, execution_generation = ?, status = ?, updated_at = ?
      WHERE attempt_id = ?
    `).run(
      value(patch.messageId, existing.messageId),
      value(patch.replyMessageId, existing.replyMessageId),
      value(patch.pendingTurnId, existing.pendingTurnId),
      value(patch.turnId, existing.turnId),
      value(patch.recoveredFromTurnId, existing.recoveredFromTurnId),
      patch.recoveryCount ?? existing.recoveryCount,
      patch.retryCount ?? existing.retryCount,
      patch.submissionState ?? (patch.turnId ? "submitted" : existing.submissionState),
      patch.executionGeneration ?? existing.executionGeneration,
      patch.status ?? existing.status,
      new Date().toISOString(),
      attemptId,
    );
  }

  bindTurnAttempt(localSessionId: string, turnId: string): TurnAttemptRecord | undefined {
    const attempt = this.findIncompleteTurnAttemptForSession(localSessionId);
    if (!attempt || (attempt.turnId && attempt.turnId !== turnId)) return undefined;
    this.updateTurnAttempt(attempt.attemptId, { turnId, status: "running", submissionState: "submitted" });
    return this.getTurnAttempt(attempt.attemptId);
  }

  markTurnAttemptTerminal(
    turnId: string,
    status: Extract<TurnAttemptStatus, "completed" | "failed" | "cancelled">,
  ): void {
    this.db.prepare(`
      UPDATE turn_attempts
      SET status = ?, updated_at = ?
      WHERE turn_id = ? AND status <> ?
    `).run(status, new Date().toISOString(), turnId, status);
    const runs = this.db.prepare(`SELECT s.id FROM scheduled_runs s JOIN turn_attempts t ON t.attempt_id = s.id
      WHERE t.turn_id = ?`).all(turnId) as Array<{ id: string }>;
    for (const run of runs) this.schedules.finish(run.id, status);
  }

  findIncompleteTurnAttemptByTurnId(turnId: string): TurnAttemptRecord | undefined {
    const row = this.db.prepare(`
      SELECT * FROM turn_attempts
      WHERE turn_id = ? AND status IN ('accepted', 'running', 'recovering')
      ORDER BY updated_at DESC, rowid DESC
      LIMIT 1
    `).get(turnId) as TurnAttemptRow | undefined;
    return row ? mapTurnAttempt(row) : undefined;
  }

  requestTurnAttemptCancellation(turnId: string): TurnAttemptRecord | undefined {
    const existing = this.findIncompleteTurnAttemptByTurnId(turnId);
    if (!existing) return undefined;
    this.requestSessionExecutionStop(existing.localSessionId);
    return existing;
  }

  touchTurnAttempt(turnId: string, activityAt = new Date()): void {
    const timestamp = activityAt.toISOString();
    const throttleCutoff = new Date(activityAt.getTime() - 15_000).toISOString();
    this.db.prepare(`
      UPDATE turn_attempts
      SET updated_at = ?
      WHERE turn_id = ?
        AND status IN ('accepted', 'running', 'recovering')
        AND updated_at < ?
    `).run(timestamp, turnId, throttleCutoff);
  }

  hasUnknownTurnAttemptForSession(localSessionId: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM turn_attempts WHERE local_session_id = ? AND status = 'unknown' LIMIT 1")
      .get(localSessionId));
  }

  hasCancellationRequestedForSession(localSessionId: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM turn_attempts WHERE local_session_id = ? AND status = 'cancelling' LIMIT 1")
      .get(localSessionId));
  }

  beginTurnAttemptSubmission(attemptId: string, recordProvenance?: () => void): void {
    this.db.transaction(() => {
      const result = this.db.prepare(`
        UPDATE turn_attempts SET submission_state = 'submission_unknown', updated_at = ?
        WHERE attempt_id = ? AND submission_state = 'not_submitted'
          AND status IN ('accepted', 'recovering') AND turn_id IS NULL
          AND execution_generation = COALESCE((SELECT generation FROM task_execution_control
            WHERE local_session_id = turn_attempts.local_session_id), 0)
      `).run(new Date().toISOString(), attemptId);
      if (result.changes !== 1) throw new Error("Prompt submission is not provably safe; automatic replay refused.");
      recordProvenance?.();
    })();
  }

  executionGeneration(localSessionId: string): number {
    const row = this.db.prepare("SELECT generation FROM task_execution_control WHERE local_session_id = ?")
      .get(localSessionId) as { generation: number } | undefined;
    return row?.generation ?? 0;
  }

  requestSessionExecutionStop(localSessionId: string): void {
    this.db.transaction(() => {
      this.clearRestartPause(localSessionId);
      this.db.prepare(`INSERT INTO task_execution_control (local_session_id, generation) VALUES (?, 1)
        ON CONFLICT(local_session_id) DO UPDATE SET generation = generation + 1`).run(localSessionId);
      this.db.prepare(`UPDATE turn_attempts SET status = 'cancelling', updated_at = ?
        WHERE local_session_id = ? AND status IN ('accepted', 'running', 'recovering', 'unknown')
          AND attempt_id NOT IN (SELECT prompt_id FROM queued_prompts)`)
        .run(new Date().toISOString(), localSessionId);
    })();
  }

  prepareUnstartedTurnAttemptRetry(attemptId: string): TurnAttemptRecord | undefined {
    const existing = this.getTurnAttempt(attemptId);
    if (!existing || existing.turnId || existing.submissionState !== "not_submitted"
      || !isIncompleteTurnAttemptStatus(existing.status)) return undefined;
    this.updateTurnAttempt(attemptId, {
      pendingTurnId: null,
      retryCount: existing.retryCount + 1,
      status: "recovering",
    });
    return this.getTurnAttempt(attemptId);
  }

  prepareTurnAttemptRecovery(attemptId: string, recoveredFromTurnId?: string): TurnAttemptRecord | undefined {
    const existing = this.getTurnAttempt(attemptId);
    if (!existing || existing.turnId || existing.submissionState !== "not_submitted"
      || !isIncompleteTurnAttemptStatus(existing.status)) return undefined;
    this.updateTurnAttempt(attemptId, {
      recoveredFromTurnId, recoveryCount: existing.recoveryCount + 1, status: "recovering",
    });
    return this.getTurnAttempt(attemptId);
  }

  prepareTurnAttemptRetry(attemptId: string, failedTurnId: string, verifiedContinuation = false): TurnAttemptRecord | undefined {
    const existing = this.getTurnAttempt(attemptId);
    if (!verifiedContinuation || !existing || existing.turnId !== failedTurnId
      || !isIncompleteTurnAttemptStatus(existing.status)) return undefined;
    this.updateTurnAttempt(attemptId, {
      pendingTurnId: null, turnId: null, recoveredFromTurnId: failedTurnId,
      retryCount: existing.retryCount + 1, status: "recovering", submissionState: "not_submitted",
    });
    return this.getTurnAttempt(attemptId);
  }

  acknowledgeUnknownTurnAttempts(localSessionId: string): void {
    this.db.prepare("UPDATE turn_attempts SET status = 'interrupted' WHERE local_session_id = ? AND status = 'unknown'")
      .run(localSessionId);
  }

  rebindPendingTurnMessages(localSessionId: string, sourceTurnId: string, targetTurnId: string): void {
    const now = new Date().toISOString();
    const rebind = this.db.transaction(() => {
      this.db.prepare(`
        UPDATE message_reactions
        SET turn_id = ?, updated_at = ?
        WHERE local_session_id = ? AND turn_id = ? AND status = 'pending'
      `).run(targetTurnId, now, localSessionId, sourceTurnId);
      this.db.prepare(`
        UPDATE message_turn_bindings
        SET turn_id = ?, updated_at = ?
        WHERE local_session_id = ? AND turn_id = ?
      `).run(targetTurnId, now, localSessionId, sourceTurnId);
    });
    rebind();
  }

  nextForkTitle(sourceTitle?: string): string {
    const baseTitle = forkBaseTitle(sourceTitle);
    const allocate = this.db.transaction(() => {
      const existing = this.db
        .prepare("SELECT last_sequence FROM fork_title_sequences WHERE base_title = ?")
        .get(baseTitle) as { last_sequence: number } | undefined;
      const nextSequence = (existing?.last_sequence ?? 0) + 1;
      this.db.prepare(`
        INSERT INTO fork_title_sequences (base_title, last_sequence)
        VALUES (?, ?)
        ON CONFLICT(base_title) DO UPDATE SET last_sequence = excluded.last_sequence
      `).run(baseTitle, nextSequence);
      return nextSequence;
    });
    return formatForkTitle(baseTitle, allocate());
  }

  setDefaultAgent(contextKey: string, agentName: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare("UPDATE user_contexts SET default_agent = ?, updated_at = ? WHERE context_key = ?")
      .run(agentName, now, contextKey);
  }

  setBoundProjectCwd(contextKey: string, cwd?: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare("UPDATE user_contexts SET bound_project_cwd = ?, updated_at = ? WHERE context_key = ?")
      .run(cwd ? path.resolve(cwd) : null, now, contextKey);
  }

  setCurrentSession(contextKey: string, localSessionId?: string): void {
    const now = new Date().toISOString();
    if (localSessionId && this.getSession(localSessionId)) {
      this.attachSessionToContext(contextKey, localSessionId);
    }
    this.db
      .prepare(`
        UPDATE user_contexts
        SET previous_session_id = CASE
              WHEN current_session_id IS NOT ? THEN current_session_id
              ELSE previous_session_id
            END,
            current_session_id = ?,
            updated_at = ?
        WHERE context_key = ?
      `)
      .run(localSessionId ?? null, localSessionId ?? null, now, contextKey);
  }

  createSession(input: {
    localSessionId: string;
    contextKey: string;
    agentName: string;
    cwd: string;
    status: SessionStatus;
  }): SessionRecord {
    const now = new Date().toISOString();
    const create = this.db.transaction(() => {
      this.db.prepare(
        `
        INSERT INTO sessions (
          local_session_id,
          context_key,
          agent_name,
          cwd,
          acp_session_id,
          status,
          created_at,
          updated_at
        ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?)
        `,
      ).run(
        input.localSessionId,
        input.contextKey,
        input.agentName,
        input.cwd,
        input.status,
        now,
        now,
      );
      this.db.prepare(`
        INSERT INTO context_sessions (context_key, local_session_id, created_at, updated_at)
        VALUES (?, ?, ?, ?)
      `).run(input.contextKey, input.localSessionId, now, now);
    });
    create();

    return {
      ...input,
      createdAt: now,
      updatedAt: now,
    };
  }

  updateSession(
    localSessionId: string,
    patch: Partial<Pick<SessionRecord, "acpSessionId" | "status">>,
  ): void {
    const existing = this.getSession(localSessionId);
    if (!existing) {
      return;
    }

    const now = new Date().toISOString();
    this.db
      .prepare(
        `
        UPDATE sessions
        SET acp_session_id = ?, status = ?, updated_at = ?
        WHERE local_session_id = ?
        `,
      )
      .run(
        patch.acpSessionId ?? existing.acpSessionId ?? null,
        patch.status ?? existing.status,
        now,
        localSessionId,
      );
  }

  archiveSession(localSessionId: string): void {
    const now = new Date().toISOString();
    const archive = this.db.transaction(() => {
      this.deletePendingProviderSettings(localSessionId);
      this.db.prepare(`
        UPDATE sessions
        SET status = 'closed', updated_at = ?
        WHERE local_session_id = ?
      `).run(now, localSessionId);
      this.db.prepare(`
        UPDATE user_contexts
        SET current_session_id = CASE WHEN current_session_id = ? THEN NULL ELSE current_session_id END,
            previous_session_id = CASE WHEN previous_session_id = ? THEN NULL ELSE previous_session_id END,
            updated_at = ?
        WHERE current_session_id = ? OR previous_session_id = ?
      `).run(localSessionId, localSessionId, now, localSessionId, localSessionId);
    });
    archive();
    for (const notify of this.searchListeners) notify(localSessionId);
  }

  updateRuntimeSession(
    localSessionId: string,
    patch: Partial<
      Pick<
        SessionRecord,
        "runtimeKind" | "remoteSessionId" | "title" | "modelProvider" | "model" | "reasoningEffort" | "permissionMode"
      >
    > & { modelBackendVariant?: string | null; lastTurnId?: string | null; lastTurnStatus?: string | null },
  ): void {
    const existing = this.getSession(localSessionId);
    if (!existing) {
      return;
    }

    this.db
      .prepare(
        `
        UPDATE sessions
        SET runtime_kind = ?, remote_session_id = ?, title = ?, model_provider = ?, model = ?, model_backend_variant = ?, reasoning_effort = ?, permission_mode = ?,
            last_turn_id = ?, last_turn_status = ?, updated_at = ?
        WHERE local_session_id = ?
        `,
      )
      .run(
        patch.runtimeKind ?? existing.runtimeKind ?? null,
        patch.remoteSessionId ?? existing.remoteSessionId ?? existing.acpSessionId ?? null,
        patch.title ?? existing.title ?? null,
        patch.modelProvider ?? existing.modelProvider ?? null,
        patch.model ?? existing.model ?? null,
        patch.modelBackendVariant === undefined ? existing.modelBackendVariant ?? null : patch.modelBackendVariant,
        patch.reasoningEffort ?? existing.reasoningEffort ?? null,
        patch.permissionMode ?? existing.permissionMode ?? null,
        patch.lastTurnId === undefined ? existing.lastTurnId ?? null : patch.lastTurnId,
        patch.lastTurnStatus === undefined ? existing.lastTurnStatus ?? null : patch.lastTurnStatus,
        new Date().toISOString(),
        localSessionId,
      );
  }

  get workspaceReplyRevision(): number { return this.replyRevision; }

  saveTurnSnapshot(turnId: string, localSessionId: string, snapshot: unknown, contextKey?: string): void {
    const turn = snapshot as TurnViewState | null | undefined;
    if (turn?.previewJournal) snapshot = compactTurnView(turn);
    const now = new Date().toISOString();
    const result = this.db
      .prepare(
        `
        INSERT INTO turn_snapshots (turn_id, local_session_id, context_key, snapshot_json, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(turn_id) DO UPDATE SET
          local_session_id = excluded.local_session_id,
          context_key = coalesce(excluded.context_key, turn_snapshots.context_key),
          snapshot_json = excluded.snapshot_json,
          updated_at = excluded.updated_at
        WHERE turn_snapshots.snapshot_json != excluded.snapshot_json
          OR turn_snapshots.local_session_id != excluded.local_session_id
          OR (excluded.context_key IS NOT NULL AND turn_snapshots.context_key IS NOT excluded.context_key)
        `,
      )
      .run(turnId, localSessionId, contextKey ?? null, JSON.stringify(snapshot), now);
    if (result.changes) {
      this.searchMessages.delete(turnId);
      for (const notify of this.searchListeners) notify(localSessionId);
    }
    if (result.changes && turn?.status === "completed") this.replyRevision++;
  }

  promotePendingTurn(
    pendingTurnId: string,
    turnId: string,
    localSessionId: string,
    snapshot: unknown,
    contextKey?: string,
  ): void {
    if (pendingTurnId === turnId) {
      this.saveTurnSnapshot(turnId, localSessionId, snapshot, contextKey);
      return;
    }
    this.db.transaction(() => {
      const pendingDelivery = this.getTurnDelivery(pendingTurnId);
      this.saveTurnSnapshot(turnId, localSessionId, snapshot, contextKey);
      if (pendingDelivery) {
        this.saveTurnDelivery(turnId, {
          progressMessageId: pendingDelivery.progressMessageId,
          lastCardHash: pendingDelivery.lastCardHash,
        });
      }
      this.db.prepare("DELETE FROM turn_deliveries WHERE turn_id = ?").run(pendingTurnId);
      this.db.prepare("DELETE FROM turn_snapshots WHERE turn_id = ?").run(pendingTurnId);
      this.searchMessages.delete(pendingTurnId);
    })();
  }

  listTaskMessageActivity(since: string, through: string): TaskMessageActivity[] {
    return readTaskMessageActivity(this.db, since, through);
  }

  runProfileMigration(migration: string, migrate: (owner: string) => void): void {
    const owner = this.identity.profile.id;
    this.db.transaction(() => {
      if (this.db.prepare("SELECT 1 FROM profile_migrations WHERE profile_id = ? AND migration = ?").get(owner, migration)) return;
      migrate(owner);
      this.db.prepare("INSERT INTO profile_migrations (profile_id, migration) VALUES (?, ?)").run(owner, migration);
    }).immediate();
  }

  migrateWorkspaceSettings(account: string, save: (legacy: { showSubtitles?: boolean; assistant?: unknown }) => void): void {
    this.runProfileMigration("workspace-yaml-v1", owner => {
      const tables = this.db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'
        AND name IN ('workspace_suggestion_settings', 'workspace_task_list_settings')`).pluck().all();
      const subtitles = tables.includes("workspace_task_list_settings") && this.db.prepare(`SELECT show_subtitles
        FROM workspace_task_list_settings WHERE owner_id = ?
        ORDER BY (account_id = ?) DESC, (account_id = '') DESC, rowid DESC LIMIT 1`).pluck().get(owner, account);
      const assistant = tables.includes("workspace_suggestion_settings") && this.db.prepare(
        "SELECT value_json FROM workspace_suggestion_settings WHERE owner_id = ?").pluck().get(owner);
      // If the YAML write fails the transaction must leave all legacy preferences intact.
      if (typeof subtitles === "number" || typeof assistant === "string") {
        save({ showSubtitles: typeof subtitles === "number" ? subtitles !== 0 : undefined,
          assistant: typeof assistant === "string" ? JSON.parse(assistant) : undefined });
      }
      if (typeof subtitles === "number") this.db.prepare("DELETE FROM workspace_task_list_settings WHERE owner_id = ?").run(owner);
      if (typeof assistant === "string") this.db.prepare("DELETE FROM workspace_suggestion_settings WHERE owner_id = ?").run(owner);
    });
  }

  private pendingUsage?: Promise<{ days: ReturnType<typeof dailyUsage> }>;

  workspaceUsage() {
    return this.pendingUsage ??= this.readWorkspaceUsage().finally(() => { this.pendingUsage = undefined; });
  }

  private async readWorkspaceUsage() {
    const now = new Date();
    const since = usageWindowStart(now).toISOString();
    // Read the unique snapshots, not branch links or cumulative per-thread token counters.
    const query = this.db.prepare(`SELECT s.rowid AS id,
      json_extract(snapshot_json, '$.status') AS status,
      json_extract(snapshot_json, '$.startedAt') AS startedAt,
      json_extract(snapshot_json, '$.completedAt') AS completedAt,
      json_extract(snapshot_json, '$.durationMs') AS durationMs,
      coalesce(json_extract(snapshot_json, '$.totalTokensIncludingCache'),
        json_extract(snapshot_json, '$.totalTokens') + coalesce(json_extract(snapshot_json, '$.cachedInputTokens'), 0)) AS tokens
      FROM turn_snapshots s WHERE s.rowid > ? AND s.updated_at >= ?
        AND json_extract(snapshot_json, '$.continuedToTurnId') IS NULL AND NOT ${WORKSPACE_NOTIFICATION_TURN_SQL}
      ORDER BY s.rowid LIMIT 32`);
    const turns: UsageTurn[] = [];
    let cursor = 0;
    for (;;) {
      const rows = query.all(cursor, since) as (UsageTurn & { id: number })[];
      turns.push(...rows);
      if (rows.length < 32) break;
      cursor = rows[rows.length - 1].id;
      await new Promise<void>(resolve => setImmediate(resolve));
    }
    return { days: dailyUsage(turns, now) };
  }

  workspaceDraftStats(owner: string) {
    const rows = this.db.prepare(`SELECT feature, executions, completed, elapsed_ms AS elapsedMs,
      generated, accepted, tokens, reported FROM workspace_draft_stats WHERE owner_id = ?`)
      .all(owner) as (DraftStats & {feature: DraftFeature})[];
    return Object.fromEntries(rows.map(({feature, ...values}) => [feature, values]));
  }

  recordWorkspaceDraft(owner: string, feature: DraftFeature, run: DraftMeasurement, slot?: string) {
    this.db.transaction(() => {
      this.db.prepare(`INSERT INTO workspace_draft_stats
        (owner_id, feature, executions, completed, elapsed_ms, generated, tokens, reported)
        VALUES (?, ?, 1, ?, ?, ?, ?, ?)
        ON CONFLICT(owner_id, feature) DO UPDATE SET executions = executions + 1,
          completed = completed + excluded.completed, elapsed_ms = elapsed_ms + excluded.elapsed_ms,
          generated = generated + excluded.generated, tokens = tokens + excluded.tokens,
          reported = reported + excluded.reported`)
        .run(owner, feature, Number(run.elapsedMs !== undefined), run.elapsedMs ?? 0,
          Number(!!run.receipt), run.tokens ?? 0, Number(run.tokens !== undefined));
      if (!run.receipt) return;
      // Keep one receipt per saved suggestion. Inline completions are transient and have no task cache.
      this.db.prepare(`INSERT INTO workspace_draft_receipts (id, owner_id, feature, slot) VALUES (?, ?, ?, ?)
        ON CONFLICT(owner_id, feature, slot) DO UPDATE SET id = excluded.id`)
        .run(run.receipt, owner, feature, slot ?? null);
      if (!slot) this.db.prepare(`DELETE FROM workspace_draft_receipts
        WHERE owner_id = ? AND feature = ? AND slot IS NULL AND rowid <= (
          SELECT rowid FROM workspace_draft_receipts WHERE owner_id = ? AND feature = ? AND slot IS NULL
          ORDER BY rowid DESC LIMIT 1 OFFSET 512)`).run(owner, feature, owner, feature);
    })();
  }

  acceptWorkspaceDraft(owner: string, id: string) {
    this.db.transaction(() => {
      const receipt = this.db.prepare("DELETE FROM workspace_draft_receipts WHERE owner_id = ? AND id = ? RETURNING feature")
        .get(owner, id) as {feature: DraftFeature} | undefined;
      if (receipt) this.db.prepare(`UPDATE workspace_draft_stats SET accepted = accepted + 1
        WHERE owner_id = ? AND feature = ?`).run(owner, receipt.feature);
    })();
  }

  listWorkspaceStashes(scope: string): {id: string; summary: string}[] {
    return this.db.prepare("SELECT id, summary FROM workspace_stashes WHERE scope = ? ORDER BY rowid DESC")
      .all(scope) as {id: string; summary: string}[];
  }

  workspaceStash(scope: string, id: string): string | undefined {
    return this.db.prepare("SELECT content FROM workspace_stashes WHERE scope = ? AND id = ?")
      .pluck().get(scope, id) as string | undefined;
  }

  saveWorkspaceStash(scope: string, id: string, summary: string, content: string): boolean {
    const result = this.db.prepare("INSERT INTO workspace_stashes(scope, id, summary, content) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING")
      .run(scope, id, summary, content);
    return result.changes > 0 || this.workspaceStash(scope, id) === content;
  }

  removeWorkspaceStash(scope: string, id: string): void {
    this.db.prepare("DELETE FROM workspace_stashes WHERE scope = ? AND id = ?").run(scope, id);
  }

  moveWorkspaceStashes(source: string, target: string, ids: string[]): void {
    this.db.prepare("UPDATE workspace_stashes SET scope = ? WHERE scope = ? AND id IN (SELECT value FROM json_each(?))")
      .run(target, source, JSON.stringify(ids));
  }

  listTaskMetadata(localSessionId: string, kind: string): { key: string; value: string }[] {
    return this.db.prepare("SELECT key, value FROM task_metadata WHERE local_session_id = ? AND kind = ? ORDER BY value")
      .all(localSessionId, kind) as { key: string; value: string }[];
  }

  getTaskMetadata(localSessionId: string, kind: string, key: string): string | undefined {
    const row = this.db.prepare("SELECT value FROM task_metadata WHERE local_session_id = ? AND kind = ? AND key = ?")
      .get(localSessionId, kind, key) as { value: string } | undefined;
    return row?.value;
  }

  setTaskMetadata(localSessionId: string, kind: string, key: string, value: string): void {
    this.db.prepare(`INSERT INTO task_metadata (local_session_id, kind, key, value) VALUES (?, ?, ?, ?)
      ON CONFLICT (local_session_id, kind, key) DO UPDATE SET value = excluded.value`).run(localSessionId, kind, key, value);
  }

  removeTaskMetadata(localSessionId: string, kind: string, key: string): boolean {
    return this.db.prepare("DELETE FROM task_metadata WHERE local_session_id = ? AND kind = ? AND key = ?")
      .run(localSessionId, kind, key).changes > 0;
  }

  workspaceRequest(id: string) {
    return this.db.prepare(`SELECT local_session_id AS localSessionId, fingerprint, status, posted, message
      FROM workspace_requests WHERE id = ?`).get(id) as
      { localSessionId: string; fingerprint: string; status: string; posted: number; message: string | null } | undefined;
  }

  beginWorkspaceRequest(id: string, localSessionId: string, fingerprint: string): void {
    this.db.prepare("INSERT INTO workspace_requests (id, local_session_id, fingerprint, status, created_at) VALUES (?, ?, ?, 'pending', ?)")
      .run(id, localSessionId, fingerprint, Date.now());
  }

  updateWorkspaceRequest(id: string, status: "pending" | "accepted" | "failed" | "unknown" | "stale", posted = false, message?: string): void {
    this.db.prepare("UPDATE workspace_requests SET status = ?, posted = max(posted, ?), message = ? WHERE id = ?")
      .run(status, Number(posted), message ?? null, id);
  }

  markWorkspaceRequestPosted(id: string): void {
    this.db.prepare("UPDATE workspace_requests SET posted = 1 WHERE id = ?").run(id);
  }

  isWorkspaceNotificationTurn(turnId: string): boolean {
    return Boolean(this.db.prepare(`SELECT ${WORKSPACE_NOTIFICATION_TURN_SQL} FROM turn_snapshots s WHERE s.turn_id = ?`).pluck().get(turnId));
  }

  workspaceTurnHead(task: SessionRecord): string | undefined {
    if (!task.lastTurnId && task.remoteSessionId && this.isRootReset(task.localSessionId, task.remoteSessionId)) return undefined;
    let head = task.lastTurnId && task.status !== "running" && task.status !== "starting"
      && this.db.prepare("SELECT 1 FROM turn_snapshots WHERE turn_id = ?").get(task.lastTurnId) ? task.lastTurnId : undefined;
    if (!head) {
      const row = this.db.prepare(`SELECT turn_id AS id FROM turn_snapshots
        WHERE local_session_id = ? ORDER BY coalesce(json_extract(snapshot_json, '$.startedAt'), 0) DESC, updated_at DESC, rowid DESC LIMIT 1`)
        .get(task.localSessionId) as { id: string } | undefined;
      head = row?.id ?? this.findForkSourceTurnId(task.localSessionId);
    }
    return this.workspaceTurnChain(task.localSessionId, head).next().value;
  }

  private isRootReset(task: string, remote: string): boolean {
    return Boolean(this.db.prepare(`
      SELECT 1 FROM audit_events WHERE event_type = 'session_reset_to_turn'
        AND json_extract(payload_json, '$.localSessionId') = ?
        AND json_extract(payload_json, '$.forkedRemoteSessionId') = ?
        AND json_type(payload_json, '$.resetTurnId') = 'null'`).get(task, remote));
  }

  listReplacedResetThreads(): Array<{ agentName: string; remoteSessionId: string }> {
    // Only the displaced thread is superseded. The fork source may be another user's task.
    return this.db.prepare(`
      SELECT DISTINCT s.agent_name AS agentName, json_extract(a.payload_json, '$.previousRemoteSessionId') AS remoteSessionId
      FROM audit_events a JOIN sessions s ON s.local_session_id = json_extract(a.payload_json, '$.localSessionId')
      WHERE a.event_type = 'session_reset_to_turn'
        AND json_extract(a.payload_json, '$.previousRemoteSessionId') <> json_extract(a.payload_json, '$.forkedRemoteSessionId')
        AND NOT EXISTS (SELECT 1 FROM sessions live WHERE live.agent_name = s.agent_name
          AND live.remote_session_id = json_extract(a.payload_json, '$.previousRemoteSessionId'))
    `).all() as Array<{ agentName: string; remoteSessionId: string }>;
  }

  recordSessionReset(task: string, context: string, session: RuntimeSession, details: {
    previousRemoteSessionId: string; sourceRemoteSessionId: string; resetTurnId: string | null; resetTurnStatus?: string; workspaceEditRequest?: string;
  }): void {
    this.db.transaction(() => {
      const previous = this.getSession(task);
      const previousHeadTurnId = previous && this.workspaceTurnHead(previous);
      this.updateRuntimeSession(task, { ...session, lastTurnId: details.resetTurnId,
        lastTurnStatus: details.resetTurnStatus ?? null });
      this.updateSession(task, { status: "ready" });
      this.audit(context, "session_reset_to_turn", { localSessionId: task, ...details,
        previousHeadTurnId: previousHeadTurnId ?? null, forkedRemoteSessionId: session.remoteSessionId });
    })();
  }

  workspacePromptEditReset(task: string, request: string): { remote: string; anchor: string | null } | undefined {
    return this.db.prepare(`SELECT json_extract(payload_json, '$.forkedRemoteSessionId') AS remote,
      json_extract(payload_json, '$.resetTurnId') AS anchor FROM audit_events
      WHERE event_type = 'session_reset_to_turn' AND json_extract(payload_json, '$.localSessionId') = ?
        AND json_extract(payload_json, '$.workspaceEditRequest') = ? ORDER BY id DESC LIMIT 1`).get(task, request) as
      { remote: string; anchor: string | null } | undefined;
  }

  workspaceTurnAt(localSessionId: string, timestamp: number): string | undefined {
    return this.db.prepare(`SELECT turn_id FROM turn_snapshots WHERE local_session_id = ?
      AND coalesce(json_extract(snapshot_json, '$.startedAt'), 0) <= ?
      ORDER BY coalesce(json_extract(snapshot_json, '$.startedAt'), 0) DESC, updated_at DESC LIMIT 1`)
      .pluck().get(localSessionId, timestamp) as string | undefined;
  }

  workspaceTurnPage(localSessionId: string, head: string | undefined, before?: string, limit = 20): {
    ids: string[]; more: boolean; beforeMissing: boolean;
  } {
    const ids: string[] = [];
    let found = !before;
    for (const id of this.workspaceTurnChain(localSessionId, head)) {
      if (found) ids.push(id);
      if (id === before) found = true;
      if (ids.length > limit) break;
    }
    return { ids: ids.slice(0, limit), more: ids.length > limit, beforeMissing: !found };
  }

  async workspacePromptPage(session: string, head: string | undefined, before: string | undefined, cancelled: () => boolean, fullAnswers = false) {
    this.validateWorkspaceSearchCache();
    const page = this.workspaceTurnPage(session, head, before, 100);
    // Project only public messages. Never hydrate a turn journal or send tool output to the navigator.
    const answer = fullAnswers ? workspaceSearchAnswer : `substr(coalesce(nullif(json_extract(snapshot_json, '$.finalResponse'), ''),
      json_extract(snapshot_json, '$.assistantText')), 1, 240)`;
    const read = this.db.prepare(`SELECT ${workspacePromptColumns}, ${answer} AS answer FROM turn_snapshots WHERE turn_id = ?`);
    const turns = [];
    let size = 0, deadline = performance.now() + 8;
    for (const id of page.ids) {
      if (performance.now() >= deadline) {
        await new Promise<void>(resolve => setImmediate(resolve));
        if (cancelled()) return;
        deadline = performance.now() + 8;
      }
      const cached = this.searchMessages.get(id);
      const row = !cached?.preview ? read.get(id) as WorkspacePromptRow | undefined
        : fullAnswers ? { ...cached.preview, answer: cached.messages.find(item => item.row === "answer")?.text ?? null }
        : cached.preview;
      if (!row) return { turns, beforeMissing: true, more: false };
      turns.push({ ...row, id });
      size += (row.prompt?.length ?? 0) + (row.followups?.length ?? 0) + (fullAnswers ? row.answer?.length ?? 0 : 0);
      if (size >= 256_000) break;
    }
    return { turns, beforeMissing: page.beforeMissing, more: page.more || turns.length < page.ids.length };
  }

  async searchWorkspaceMessages(tasks: SessionRecord[], query: string, receive: (id: string, match: WorkspaceMessageMatch) => void,
    cancelled: () => boolean): Promise<void> {
    if (!query || !tasks.length || cancelled()) return;
    await this.visitWorkspaceMessages(tasks, (id, turn, messages) => {
      for (const message of messages) {
        const match = matchWorkspaceMessage(message.text, query, message.row, turn);
        if (match) receive(id, match);
      }
    }, cancelled);
  }

  private validateWorkspaceSearchCache(): void {
    // Local writes invalidate one turn. Other SQLite connections can replace snapshots too.
    const version = this.db.pragma("data_version", { simple: true }) as number;
    if (version !== this.searchDataVersion && this.searchMessages.size) {
      // Both columns are covered by idx_workspace_turn_head, even for very large snapshots.
      const revisions = new Map(this.db.prepare("SELECT rowid, updated_at FROM turn_snapshots").raw().all() as [number, string][]);
      for (const [id, cached] of this.searchMessages) {
        if (revisions.get(cached.rid) !== cached.revision) this.searchMessages.delete(id);
      }
    }
    this.searchDataVersion = version;
  }

  async visitWorkspaceMessages(tasks: SessionRecord[],
    receive: (id: string, turn: string, messages: SearchMessages["messages"]) => void | false,
    cancelled: () => boolean, maxTurnsPerTask = Infinity): Promise<void> {
    this.validateWorkspaceSearchCache();
    const read = this.db.prepare(`SELECT rowid AS rid, updated_at AS revision, ${workspacePromptColumns}, ${workspaceSearchAnswer} AS answer
      FROM turn_snapshots WHERE turn_id = ? AND coalesce(json_array_length(snapshot_json, '$.taskNotificationCard'), 0) = 0`);
    const links = new Map<string, WorkspaceTurnNode>();
    let deadline = performance.now() + 8;
    for (const task of tasks) {
      const id = task.localSessionId;
      const shared = this.listTaskMetadata(id, "workspace-app-parent").length ? undefined : links;
      let remaining = maxTurnsPerTask;
      for (const turn of this.workspaceTurnChain(id, this.workspaceTurnHead(task), shared)) {
        if (remaining-- <= 0) break;
        // Yield during cold searches; never retain tools, reasoning or in-progress model output.
        if (performance.now() >= deadline) {
          await new Promise<void>(resolve => setImmediate(resolve));
          if (cancelled()) return;
          deadline = performance.now() + 8;
        }
        let cached = this.searchMessages.get(turn);
        if (!cached) {
          const data = read.get(turn) as (WorkspacePromptRow & { rid: number; revision: string }) | undefined;
          const messages: SearchMessages["messages"] = [];
          if (data?.prompt) messages.push({ row: "prompt", text: data.prompt });
          for (const item of JSON.parse(data?.followups ?? "[]") as { id: string; text: string }[]) {
            const row = item.id?.startsWith("steer:workspace:") ? item.id.replace("steer:workspace:", "steer:") : "activity:" + item.id;
            if (item.text) messages.push({ row, text: item.text });
          }
          if (data?.answer) messages.push({ row: "answer", text: data.answer });
          if (data) {
            const { rid, revision, answer, ...prompt } = data;
            cached = { rid, revision, messages };
            if (answer != null) cached.preview = { ...prompt, answer: Array.from(answer.slice(0,480)).slice(0,240).join("") };
            this.searchMessages.set(turn, cached);
          }
        }
        if (receive(id, turn, cached?.messages ?? []) === false) break;
      }
    }
  }

  workspacePromptBeforeNotifications(localSessionId: string, head: string | undefined): string | undefined {
    for (const id of this.workspaceTurnChain(localSessionId, head)) {
      if (id === head) continue;
      const turn = this.getTurnPromptSummary(id);
      if (!turn?.taskNotification) return turn?.prompt;
    }
    return undefined;
  }

  workspaceLatestReply(localSessionId: string, head: string | undefined): { id: string; completedAt: number } | null {
    return this.workspaceReplyOnBranch(localSessionId, head);
  }

  private workspaceReplyOnBranch(localSessionId: string, head: string | undefined, turn?: string): { id: string; completedAt: number } | null {
    if (!head) return null;
    const read = this.db.prepare(`SELECT local_session_id AS owner,
      CASE WHEN json_extract(snapshot_json, '$.status') = 'completed'
        AND coalesce(json_array_length(snapshot_json, '$.taskNotificationCard'), 0) = 0
        AND json_extract(snapshot_json, '$.continuedToTurnId') IS NULL
        AND coalesce(nullif(json_extract(snapshot_json, '$.finalResponse'), ''),
          nullif(json_extract(snapshot_json, '$.assistantText'), '')) IS NOT NULL
        THEN json_extract(snapshot_json, '$.completedAt') END AS completedAt
      FROM turn_snapshots WHERE turn_id = ?`);
    for (const id of this.workspaceTurnChain(localSessionId, head)) {
      const row = read.get(id) as { owner: string; completedAt: number | null } | undefined;
      if (row?.owner !== localSessionId) break;
      if ((!turn || id === turn) && typeof row.completedAt === "number" && row.completedAt > 0) return { id, completedAt: row.completedAt };
      if (id === turn) break;
    }
    return null;
  }

  workspaceReadReplyAt(task: string, owner: string): number {
    const row = this.db.prepare("SELECT completed_at AS at FROM workspace_reply_reads WHERE local_session_id = ? AND owner_id = ?")
      .get(task, owner) as { at: number } | undefined;
    return row?.at ?? 0;
  }

  markWorkspaceReplyRead(task: string, owner: string, head: string | undefined, turn: string): number | undefined {
    const reply = this.workspaceReplyOnBranch(task, head, turn);
    if (!reply) return undefined;
    const result = this.db.prepare(`INSERT INTO workspace_reply_reads (local_session_id, owner_id, completed_at) VALUES (?, ?, ?)
      ON CONFLICT(local_session_id, owner_id) DO UPDATE SET completed_at = excluded.completed_at
      WHERE excluded.completed_at > workspace_reply_reads.completed_at`).run(task, owner, reply.completedAt);
    if (result.changes) this.replyRevision++;
    return this.workspaceReadReplyAt(task, owner);
  }

  workspaceTurnsAfter(localSessionId: string, head: string | undefined, after: string, limit: number): {
    ids: string[]; more: boolean; cursorMissing: boolean;
  } {
    if (after === head) return { ids: [], more: false, cursorMissing: false };
    // Walk the current branch from its head, retaining only the closest successors of the cursor.
    const nearest: string[] = [];
    for (const id of this.workspaceTurnChain(localSessionId, head)) {
      if (id === after) return { ids: nearest.slice(-limit).reverse(), more: nearest.length > limit, cursorMissing: false };
      if (nearest.length > limit) nearest.shift();
      nearest.push(id);
    }
    return { ids: [], more: false, cursorMissing: true };
  }

  workspaceRemovedTurns(localSessionId: string, head: string | undefined) {
    const resets = this.db.prepare(`SELECT id AS revision, created_at AS resetAt,
      json_extract(payload_json, '$.resetTurnId') AS anchor,
      json_extract(payload_json, '$.previousHeadTurnId') AS previousHead,
      json_extract(payload_json, '$.previousRemoteSessionId') = json_extract(payload_json, '$.forkedRemoteSessionId') AS reverted,
      json_type(payload_json, '$.previousHeadTurnId') IS NULL AS legacy,
      json_extract(payload_json, '$.previousRemoteSessionId') AS previousRemote
      FROM audit_events
      WHERE event_type = 'session_reset_to_turn' AND json_extract(payload_json, '$.localSessionId') = ?
      ORDER BY id DESC`).all(localSessionId) as Array<{ revision: number; resetAt: string; anchor: string | null;
        previousHead: string | null; legacy: number; previousRemote: string | null; reverted: number | null }>;
    if (!resets.length) return [];
    const claimed = new Set(this.workspaceTurnChain(localSessionId, head));
    const notification = this.db.prepare(`SELECT ${WORKSPACE_NOTIFICATION_TURN_SQL} FROM turn_snapshots s WHERE s.turn_id = ?`).pluck();
    // Shared snapshots use the importing task's links, just as in workspaceTurnChain.
    const parent = this.db.prepare(`SELECT coalesce(w.value, p.parent_turn_id) FROM turn_snapshots s
      LEFT JOIN task_metadata w ON w.local_session_id = @task AND w.kind = 'workspace-app-parent' AND w.key = s.turn_id
      LEFT JOIN turn_parent_links p ON p.turn_id = s.turn_id AND p.local_session_id = s.local_session_id
      WHERE s.turn_id = @turn AND (w.value IS NOT NULL OR p.local_session_id = @task)`).pluck();
    // Older resets recorded the original runtime session but not its last turn.
    const legacyHead = this.db.prepare(`SELECT r.turn_id FROM turn_runtime_origins r
      JOIN turn_snapshots s ON s.turn_id = r.turn_id AND s.local_session_id = r.local_session_id
      WHERE r.local_session_id = ? AND r.remote_session_id = ? AND r.created_at <= ?
      ORDER BY r.created_at DESC, r.rowid DESC LIMIT 1`).pluck();
    // Before runtime origins were tracked, only trust a linked path back to the recorded anchor.
    const untrackedHead = this.db.prepare(`SELECT s.turn_id FROM turn_snapshots s
      JOIN turn_parent_links p ON p.turn_id = s.turn_id AND p.local_session_id = s.local_session_id
      WHERE s.local_session_id = ? AND NOT EXISTS (SELECT 1 FROM turn_runtime_origins r WHERE r.turn_id = s.turn_id)
        AND json_extract(s.snapshot_json, '$.startedAt') <= ?
      ORDER BY json_extract(s.snapshot_json, '$.startedAt') DESC, s.rowid DESC LIMIT 1`).pluck();
    const groups: Array<{ revision: number; anchor: string | null; ids: string[]; reverted: boolean }> = [];
    for (const { revision, anchor, previousHead, legacy, previousRemote, resetAt, reverted } of resets) {
      let id: string | null | undefined = previousHead;
      if (legacy) {
        id = legacyHead.get(localSessionId, previousRemote, resetAt) as string | undefined
          ?? untrackedHead.get(localSessionId, Date.parse(resetAt)) as string | undefined;
      }
      const ids: string[] = [];
      const seen = new Set<string>();
      while (id && id !== anchor && !claimed.has(id) && !seen.has(id)) {
        const next = parent.get({ task: localSessionId, turn: id }) as string | null | undefined;
        if (next === undefined) break;
        if (!notification.get(id)) ids.push(id);
        seen.add(id);
        id = next;
      }
      if (!ids.length || (legacy && id !== anchor)) continue;
      for (const turn of ids) claimed.add(turn);
      groups.push({ revision, anchor, ids: ids.reverse(), reverted: Boolean(reverted) });
    }
    return groups.reverse();
  }

  refreshTaskMetrics(task: SessionRecord, head: string | undefined, storageBytes?: number) {
    const session = task.localSessionId;
    const kind = "task-metrics", key = task.remoteSessionId ?? "";
    const saved = this.getTaskMetadata(session, kind, key);
    if (storageBytes === undefined && saved) {
      try {
        const recorded: unknown = JSON.parse(saved)?.storageBytes;
        if (typeof recorded === "number" && Number.isSafeInteger(recorded) && recorded >= 0) storageBytes = recorded;
      } catch { /* Ignore invalid saved metrics. */ }
    }
    const metrics = { ...this.workspaceConversationMetrics(session, head), storageBytes };
    const value = JSON.stringify({ head, ...metrics });
    if (value !== saved) {
      const current = this.getSession(session);
      if (current && current.remoteSessionId === task.remoteSessionId && this.workspaceTurnHead(current) === head) {
        this.setTaskMetadata(session, kind, key, value);
      }
    }
    return metrics;
  }

  private workspaceConversationMetrics(localSessionId: string, head: string | undefined) {
    const readUsage = this.db.prepare(`SELECT json_extract(snapshot_json, '$.tokenUsageTotalCumulative') AS totalTokens
      FROM turn_snapshots WHERE turn_id = ? AND local_session_id = ?`);
    let turnCount = 0;
    let totalTokens: number | undefined;
    for (const id of this.workspaceTurnChain(localSessionId, head)) {
      turnCount++;
      if (totalTokens !== undefined || turnCount > 20) continue;
      // Use the latest published total from this task, including while its next turn is starting.
      const tokens = (readUsage.get(id, localSessionId) as { totalTokens?: unknown } | undefined)?.totalTokens;
      if (typeof tokens === "number" && Number.isSafeInteger(tokens) && tokens >= 0) totalTokens = tokens;
    }
    return { turnCount, totalTokens };
  }

  private *workspaceTurnChain(localSessionId: string, head: string | undefined, shared?: Map<string, WorkspaceTurnNode>): IterableIterator<string> {
    const read = this.db.prepare(`SELECT s.local_session_id AS owner, p.turn_id AS linked,
        p.parent_turn_id AS parent, w.value AS workspaceParent, (${WORKSPACE_NOTIFICATION_TURN_SQL}) AS notification
      FROM turn_snapshots s LEFT JOIN turn_parent_links p ON p.turn_id = s.turn_id
      LEFT JOIN task_metadata w ON w.local_session_id = ? AND w.kind = 'workspace-app-parent' AND w.key = s.turn_id
      WHERE s.turn_id = ?`);
    let id = head;
    const seen = new Set<string>(), backfilled = new Set<string>();
    while (id && !seen.has(id) && seen.size < 20_000) {
      seen.add(id);
      let node = shared?.get(id) ?? read.get(localSessionId, id) as WorkspaceTurnNode | undefined;
      if (!node || seen.size === 1 && node.owner !== localSessionId
        && node.workspaceParent === null && !this.hasTaskHistoryTurn(localSessionId, id)) break;
      if (node.workspaceParent === null && (!node.linked || !node.parent) && !backfilled.has(node.owner)) {
        this.backfillTurnParents(node.owner, node.linked ? id : undefined);
        backfilled.add(node.owner);
        node = read.get(localSessionId, id) as WorkspaceTurnNode;
      }
      if (node.linked && node.workspaceParent === null) shared?.set(id, node);
      if (!node.notification) yield id;
      if (node.workspaceParent !== null) {
        id = node.workspaceParent || undefined;
        continue;
      }
      const origin = !node.parent && seen.size === 1 && node.owner === localSessionId ? this.getTurnRuntimeOrigin(id) : undefined;
      id = node.parent ?? (seen.size === 1 && node.owner === localSessionId && !(origin && this.isRootReset(localSessionId, origin.remoteSessionId))
        ? this.findForkSourceTurnId(localSessionId) : undefined);
    }
  }

  workspaceTurnText(turnId: string) {
    return this.db.prepare(`SELECT updated_at AS revision, local_session_id AS ownerTask,
      substr(json_extract(snapshot_json, '$.prompt'), 1, 24001) AS prompt,
      coalesce(json_array_length(snapshot_json, '$.taskNotificationCard'), 0) > 0 AS taskNotification,
      snapshot_json -> '$.promptImagePaths' AS promptImages,
      json_extract(snapshot_json, '$.promptRequestId') AS promptRequestId,
      json_extract(snapshot_json, '$.finalResponse') AS answer,
      json_extract(snapshot_json, '$.assistantText') AS live,
      substr(json_extract(snapshot_json, '$.error'), 1, 3000) AS error,
      substr(json_extract(snapshot_json, '$.statusMessage'), 1, 3000) AS notice,
      json_extract(snapshot_json, '$.status') AS status,
      json_extract(snapshot_json, '$.startedAt') AS startedAt,
      json_extract(snapshot_json, '$.completedAt') AS completedAt,
      json_extract(snapshot_json, '$.durationMs') AS durationMs,
      json_extract(snapshot_json, '$.totalTokens') AS totalTokens,
      json_extract(snapshot_json, '$.cachedInputTokens') AS cachedInputTokens,
      json_extract(snapshot_json, '$.totalTokensIncludingCache') AS totalTokensIncludingCache,
      json_extract(snapshot_json, '$.modelCallCount') AS modelCallCount,
      json_extract(snapshot_json, '$.totalToolCount') AS totalToolCount,
      json_extract(snapshot_json, '$.historyDetail') AS detail,
      coalesce(json_array_length(snapshot_json, '$.fileSummary'), 0) AS changeCount,
      snapshot_json -> '$.fileSummary' AS changeSummary,
      json_extract(snapshot_json, '$.previewTurnId') AS journalId,
      json_extract(snapshot_json, '$.continuedToTurnId') AS continuedToTurnId,
      coalesce(json_extract(snapshot_json, '$.activitiesTruncated'), 0) AS compact,
      (SELECT json_group_array(json_object('kind', kind, 'id', id, 'text', body, 'images', json(images),
          'heading', json(heading), 'toolKind', toolKind, 'imageCount', imageCount, 'spawnedThreads', json(spawnedThreads), 'status', status, 'startedAt', activityStart, 'completedAt', toolEnd) ORDER BY ordinal) FROM (
        SELECT key AS ordinal, json_extract(value, '$.kind') AS kind, json_extract(value, '$.id') AS id,
          json_extract(value, '$.text') AS body, value -> '$.localImagePaths' AS images,
          CASE WHEN json_extract(value, '$.kind') = 'tool' THEN workspace_tool_heading(json_extract(value, '$.tool.title'),
            json_extract(value, '$.tool.kind'), json_extract(value, '$.tool.command')) END AS heading,
          json_extract(value, '$.tool.kind') AS toolKind, json_extract(value, '$.tool.status') AS status,
          CASE WHEN json_extract(value, '$.tool.kind') IN ('image_view','image_generation','command')
            THEN workspace_image_count(json_extract(value, '$.tool.kind'), json_extract(value, '$.tool.status'),
              json_extract(value, '$.tool.imagePath'), json_extract(value, '$.tool.command')) END AS imageCount,
          json_extract(value, '$.tool.spawnedThreads') AS spawnedThreads,
          coalesce(json_extract(value, '$.tool.startedAt'), json_extract(value, '$.startedAt')) AS activityStart,
          json_extract(value, '$.tool.completedAt') AS toolEnd
        FROM json_each(snapshot_json, '$.activities'))) AS activities,
      (SELECT json_group_array(json_object('id', id, 'after', after, 'parts', json(parts))
          ORDER BY ordinal) FROM (
        SELECT item.key AS ordinal, json_extract(item.value, '$.itemId') AS id,
          json_extract(item.value, '$.afterActivityId') AS after,
          (SELECT json_group_array(json_object('index', section, 'text', snippet) ORDER BY section) FROM (
            SELECT part.key AS section, substr(part.value, 1, 512) AS snippet
            FROM json_each(item.value, '$.summary') AS part
            WHERE part.type = 'text' AND trim(part.value) != '')) AS parts
        FROM json_each(snapshot_json, '$.reasoningItems') AS item)) AS reasoning
      FROM turn_snapshots WHERE turn_id = ?`).get(turnId) as {
      revision: string; ownerTask: string; prompt: string | null; taskNotification: 0 | 1;
      promptImages: string | null; promptRequestId: string | null; answer: string | null; live: string | null;
      error: string | null; notice: string | null; status: string; startedAt: number; completedAt: number | null;
      durationMs: number | null; detail: string | null;
      totalTokens: number | null; cachedInputTokens: number | null; totalTokensIncludingCache: number | null;
      modelCallCount: number | null; totalToolCount: number | null;
      changeCount: number; changeSummary: string | null; journalId: string | null; continuedToTurnId: string | null;
      compact: number; activities: string; reasoning: string;
    } | undefined;
  }

  workspaceTurnPlan(turnId: string): PlanStep[] {
    const row = this.db.prepare("SELECT snapshot_json -> '$.plan' AS plan FROM turn_snapshots WHERE turn_id = ?")
      .get(turnId) as { plan: string | null } | undefined;
    return row?.plan ? JSON.parse(row.plan) ?? [] : [];
  }

  workspaceTurnExecution(turnId: string) {
    return this.db.prepare(`SELECT
      json_extract(snapshot_json, '$.startedAt') AS startedAt,
      json_extract(snapshot_json, '$.model') AS model,
      json_extract(snapshot_json, '$.reasoningEffort') AS thinking,
      json_extract(snapshot_json, '$.outputTokensPerSecond') AS outputTokensPerSecond,
      json_extract(snapshot_json, '$.totalTokens') AS totalTokens,
      json_extract(snapshot_json, '$.cachedInputTokens') AS cachedInputTokens,
      json_extract(snapshot_json, '$.totalTokensIncludingCache') AS totalTokensIncludingCache
      FROM turn_snapshots WHERE turn_id = ?`).get(turnId) as
      { startedAt: number | null; model: string | null; thinking: string | null;
        outputTokensPerSecond: number | null;
        totalTokens: number | null; cachedInputTokens: number | null; totalTokensIncludingCache: number | null } | undefined;
  }

  workspaceTurnAnswer(turnId: string): string | undefined {
    const row = this.db.prepare("SELECT json_extract(snapshot_json, '$.finalResponse') AS answer FROM turn_snapshots WHERE turn_id = ?")
      .get(turnId) as { answer: string | null } | undefined;
    return row?.answer ?? undefined;
  }

  getTurnSnapshot(turnId: string): unknown {
    const row = this.db
      .prepare("SELECT snapshot_json FROM turn_snapshots WHERE turn_id = ?")
      .get(turnId) as { snapshot_json: string } | undefined;
    return row ? JSON.parse(row.snapshot_json) : undefined;
  }

  *readConversation(localSessionId: string, throughTurnId?: string): Iterable<ConversationTurn> {
    const index = this.listTaskTurnGraphIndex(localSessionId);
    const byId = new Map(index.map((turn) => [turn.turnId, turn]));
    const task = this.getSession(localSessionId), current = task?.lastTurnId;
    if (!throughTurnId && task?.remoteSessionId && this.isRootReset(localSessionId, task.remoteSessionId) && !current) return;
    const parent = current ? this.getTurnParent(current, localSessionId) : undefined;
    const head = throughTurnId ?? (current && byId.has(current) ? current : undefined)
      ?? (parent && byId.has(parent) ? parent : undefined)
      ?? this.findLatestCompletedTurnId(localSessionId) ?? index[0]?.turnId;
    const branch: string[] = [];
    const seen = new Set<string>();
    let turnId: string | undefined = head;
    while (turnId && !seen.has(turnId)) {
      seen.add(turnId);
      const turn = byId.get(turnId);
      if (!turn) throw new Error("上下文历史不完整，无法导出当前分支。");
      branch.push(turnId);
      turnId = turn.parentTurnId;
    }
    if (turnId) throw new Error("上下文历史包含循环，无法导出当前分支。");
    const read = this.db.prepare(`SELECT
      json_extract(snapshot_json, '$.prompt') AS prompt,
      json_extract(snapshot_json, '$.finalResponse') AS answer,
      (SELECT json_group_array(json_extract(value, '$.text'))
        FROM json_each(snapshot_json, '$.activities')
        WHERE json_extract(value, '$.kind') = 'user') AS followups
      FROM turn_snapshots WHERE turn_id = ?`);
    for (const id of branch.reverse()) {
      const row = read.get(id) as { prompt: string | null; answer: string | null; followups: string };
      const messages: ConversationTurn["messages"] = [];
      const preview = this.previews.has(id) ? this.previews.load(id, false) : undefined;
      const followups = preview ? preview.activities.flatMap((a) => a.kind === "user" ? [a.text] : []) : JSON.parse(row.followups) as string[];
      for (const text of [row.prompt, ...followups]) {
        if (text?.trim()) messages.push({ role: "user", text });
      }
      if (row.answer?.trim()) messages.push({ role: "assistant", text: row.answer });
      yield { turnId: id, messages };
    }
  }

  getTurnPromptSummary(turnId: string): TurnPromptSummary | undefined {
    const row = this.db.prepare(`SELECT
      json_extract(snapshot_json, '$.status') AS status,
      json_extract(snapshot_json, '$.prompt') AS prompt,
      coalesce(json_array_length(snapshot_json, '$.taskNotificationCard'), 0) > 0 AS taskNotification,
      json_extract(snapshot_json, '$.taskTitle') AS taskTitle,
      json_extract(snapshot_json, '$.startedAt') AS startedAt,
      json_extract(snapshot_json, '$.completedAt') AS completedAt
      FROM turn_snapshots WHERE turn_id = ?`).get(turnId) as (Omit<TurnPromptSummary, "taskNotification"> & { taskNotification: 0 | 1 }) | undefined;
    return row ? {
      status: row.status ?? undefined, prompt: row.prompt ?? undefined,
      taskNotification: Boolean(row.taskNotification),
      taskTitle: row.taskTitle ?? undefined, startedAt: row.startedAt ?? undefined,
      completedAt: row.completedAt ?? undefined,
    } : undefined;
  }

  getActiveTaskPrompt(session: Pick<SessionRecord, "localSessionId" | "status" | "lastTurnId">): string | undefined {
    if (session.status !== "running") return undefined;
    const attempt = this.findIncompleteTurnAttemptForSession(session.localSessionId);
    const turnId = attempt ? attempt.turnId ?? attempt.pendingTurnId : session.lastTurnId;
    const summary = turnId ? this.getTurnPromptSummary(turnId) : undefined;
    return summary && !isTerminalTurnStatus(summary.status ?? "")
      ? summary.prompt ?? attempt?.promptText : attempt?.promptText;
  }

  findLatestTurnSnapshotForSession(localSessionId: string): PersistedTurnSnapshotRecord | undefined {
    const row = this.db.prepare(`
      SELECT turn_id, local_session_id, context_key, snapshot_json, updated_at
      FROM turn_snapshots
      WHERE local_session_id = ?
      ORDER BY
        coalesce(json_extract(snapshot_json, '$.startedAt'), 0) DESC,
        updated_at DESC,
        rowid DESC
      LIMIT 1
    `).get(localSessionId) as {
      turn_id: string;
      local_session_id: string;
      context_key: string | null;
      snapshot_json: string;
      updated_at: string;
    } | undefined;
    return row
      ? {
          turnId: row.turn_id,
          localSessionId: row.local_session_id,
          contextKey: row.context_key ?? undefined,
          snapshot: JSON.parse(row.snapshot_json),
          updatedAt: row.updated_at,
        }
      : undefined;
  }

  saveTurnRuntimeOrigin(
    turnId: string,
    localSessionId: string,
    agentName: string,
    remoteSessionId: string,
  ): void {
    this.db.prepare(`
      INSERT OR IGNORE INTO turn_runtime_origins (
        turn_id, local_session_id, agent_name, remote_session_id, created_at
      ) VALUES (?, ?, ?, ?, ?)
    `).run(turnId, localSessionId, agentName, remoteSessionId, new Date().toISOString());
  }

  getTurnRuntimeOrigin(turnId: string): TurnRuntimeOriginRecord | undefined {
    const row = this.db.prepare(`
      SELECT turn_id, local_session_id, agent_name, remote_session_id, created_at
      FROM turn_runtime_origins
      WHERE turn_id = ?
    `).get(turnId) as {
      turn_id: string;
      local_session_id: string;
      agent_name: string;
      remote_session_id: string;
      created_at: string;
    } | undefined;
    return row
      ? {
          turnId: row.turn_id,
          localSessionId: row.local_session_id,
          agentName: row.agent_name,
          remoteSessionId: row.remote_session_id,
          createdAt: row.created_at,
        }
      : undefined;
  }

  saveTurnParent(turnId: string, localSessionId: string, parentTurnId?: string | null, replaceExisting = false): void {
    this.db.prepare(`
      INSERT INTO turn_parent_links (
        turn_id, local_session_id, parent_turn_id, created_at
      ) VALUES (?, ?, ?, ?)
      ON CONFLICT(turn_id) DO UPDATE SET
        parent_turn_id = excluded.parent_turn_id
      WHERE (turn_parent_links.parent_turn_id IS NULL OR ?)
        AND (excluded.parent_turn_id IS NOT NULL OR ?)
    `).run(turnId, localSessionId, parentTurnId ?? null, new Date().toISOString(), Number(replaceExisting), Number(parentTurnId === null));
  }

  hasWorkspaceImportedTurn(localSessionId: string, turnId: string): boolean {
    return this.getTaskMetadata(localSessionId, "workspace-app-parent", turnId) !== undefined;
  }

  importCompletedTurnHistory(input: {
    localSessionId: string;
    contextKey: string;
    agentName: string;
    remoteSessionId: string;
    turns: ImportedCompletedTurnRecord[];
    replaceParents?: boolean;
    workspacePage?: { before?: string; nextCursor?: string };
  }): void {
    const importHistory = this.db.transaction(() => {
      const { localSessionId, workspacePage } = input;
      const owned = workspacePage && this.db.prepare("SELECT 1 FROM turn_snapshots WHERE turn_id = ? AND local_session_id = ?");
      let parentTurnId: string | undefined;
      for (const turn of input.turns) {
        this.db.prepare(`
          INSERT OR IGNORE INTO turn_snapshots (
            turn_id, local_session_id, context_key, snapshot_json, updated_at
          ) VALUES (?, ?, ?, ?, ?)
        `).run(
          turn.turnId,
          input.localSessionId,
          input.contextKey,
          JSON.stringify(turn.snapshot),
          turn.updatedAt,
        );
        this.db.prepare(`
          INSERT OR IGNORE INTO turn_runtime_origins (
            turn_id, local_session_id, agent_name, remote_session_id, created_at
          ) VALUES (?, ?, ?, ?, ?)
        `).run(
          turn.turnId,
          input.localSessionId,
          input.agentName,
          input.remoteSessionId,
          turn.updatedAt,
        );
        // A shared snapshot keeps its owner's lineage. An empty scoped parent ends the imported page.
        if (workspacePage) this.setTaskMetadata(localSessionId, "workspace-app-parent", turn.turnId, parentTurnId ?? "");
        if (!owned || owned.get(turn.turnId, localSessionId))
          this.saveTurnParent(turn.turnId, localSessionId, parentTurnId, input.replaceParents);
        parentTurnId = turn.turnId;
      }
      if (workspacePage?.before) {
        this.setTaskMetadata(localSessionId, "workspace-app-parent", workspacePage.before, parentTurnId ?? "");
        this.removeTaskMetadata(localSessionId, "codex-history", workspacePage.before);
      }
      const tail = input.turns[0];
      if (workspacePage && tail) {
        if (workspacePage.nextCursor) this.setTaskMetadata(localSessionId, "codex-history", tail.turnId,
          JSON.stringify({ remoteSessionId: input.remoteSessionId, cursor: workspacePage.nextCursor }));
        else this.removeTaskMetadata(localSessionId, "codex-history", tail.turnId);
      }
    });
    importHistory();
  }

  getTurnParent(turnId: string, localSessionId: string): string | undefined {
    const row = this.db.prepare(`
      SELECT parent_turn_id
      FROM turn_parent_links
      WHERE turn_id = ? AND local_session_id = ?
    `).get(turnId, localSessionId) as { parent_turn_id: string | null } | undefined;
    return row?.parent_turn_id ?? undefined;
  }

  findLatestCompletedTurnId(localSessionId: string, contextKey?: string): string | undefined {
    // A later wall-clock completion may now be a detached, read-only Reset snapshot.
    if (this.db.prepare(`SELECT 1 FROM audit_events WHERE event_type = 'session_reset_to_turn'
      AND json_extract(payload_json, '$.localSessionId') = ? LIMIT 1`).get(localSessionId)) {
      const task = this.getSession(localSessionId);
      if (!task) return undefined;
      const completed = this.db.prepare(`SELECT 1 FROM turn_snapshots WHERE turn_id = ?
        AND (? IS NULL OR context_key = ?) AND json_extract(snapshot_json, '$.status') = 'completed'`);
      for (const id of this.workspaceTurnChain(localSessionId, this.workspaceTurnHead(task))) {
        if (completed.get(id, contextKey ?? null, contextKey ?? null)) return id;
      }
      return undefined;
    }
    const row = this.db
      .prepare(`
        SELECT turn_id
        FROM turn_snapshots
        WHERE local_session_id = ?
          AND (? IS NULL OR context_key = ?)
          AND json_extract(snapshot_json, '$.status') = 'completed'
        ORDER BY
          coalesce(
            json_extract(snapshot_json, '$.completedAt'),
            json_extract(snapshot_json, '$.startedAt'),
            0
          ) DESC,
          updated_at DESC
        LIMIT 1
      `)
      .get(localSessionId, contextKey ?? null, contextKey ?? null) as { turn_id: string } | undefined;
    return row?.turn_id;
  }

  countCompletedTurnSnapshots(localSessionId: string, contextKey: string): number {
    const row = this.db.prepare(`
      SELECT count(*) AS count
      FROM turn_snapshots
      WHERE local_session_id = ?
        AND context_key = ?
        AND json_extract(snapshot_json, '$.status') = 'completed'
    `).get(localSessionId, contextKey) as { count: number };
    return row.count;
  }

  listCompletedTurnSnapshots(
    localSessionId: string,
    contextKey: string,
    limit: number,
    offset = 0,
  ): CompletedTurnSnapshotRecord[] {
    const normalizedLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
    const normalizedOffset = Math.max(0, Math.trunc(offset));
    const rows = this.db.prepare(`
      SELECT turn_id, snapshot_json, updated_at
      FROM turn_snapshots
      WHERE local_session_id = ?
        AND context_key = ?
        AND json_extract(snapshot_json, '$.status') = 'completed'
      ORDER BY
        coalesce(
          json_extract(snapshot_json, '$.completedAt'),
          json_extract(snapshot_json, '$.startedAt'),
          0
        ) DESC,
        updated_at DESC
      LIMIT ? OFFSET ?
    `).all(localSessionId, contextKey, normalizedLimit, normalizedOffset) as Array<{
      turn_id: string;
      snapshot_json: string;
      updated_at: string;
    }>;
    return rows.map((row) => ({
      turnId: row.turn_id,
      snapshot: JSON.parse(row.snapshot_json),
      updatedAt: row.updated_at,
    }));
  }

  listCompletedTurnGraph(
    localSessionId: string,
    contextKey: string,
  ): CompletedTurnSnapshotRecord[] {
    this.backfillTurnParents(localSessionId);
    const rows = this.db.prepare(`
      SELECT ts.turn_id, tpl.parent_turn_id, ts.snapshot_json, ts.updated_at
      FROM turn_snapshots ts
      LEFT JOIN turn_parent_links tpl ON tpl.turn_id = ts.turn_id
      WHERE ts.local_session_id = ?
        AND ts.context_key = ?
        AND json_extract(ts.snapshot_json, '$.status') = 'completed'
      ORDER BY
        coalesce(
          json_extract(ts.snapshot_json, '$.completedAt'),
          json_extract(ts.snapshot_json, '$.startedAt'),
          0
        ) DESC,
        ts.updated_at DESC
    `).all(localSessionId, contextKey) as Array<{
      turn_id: string;
      parent_turn_id: string | null;
      snapshot_json: string;
      updated_at: string;
    }>;
    return rows.map((row) => ({
      turnId: row.turn_id,
      parentTurnId: row.parent_turn_id ?? undefined,
      snapshot: JSON.parse(row.snapshot_json),
      updatedAt: row.updated_at,
    }));
  }

  hasTaskHistoryTurn(localSessionId: string, turnId: string): boolean {
    const readParent = this.db.prepare(`
      SELECT ts.local_session_id, tpl.parent_turn_id
      FROM turn_snapshots ts
      LEFT JOIN turn_parent_links tpl ON tpl.turn_id = ts.turn_id
      WHERE ts.turn_id = ?
        AND json_extract(ts.snapshot_json, '$.status') = 'completed'
    `);
    type ParentRow = { local_session_id: string; parent_turn_id: string | null };
    const target = readParent.get(turnId) as ParentRow | undefined;
    if (!target) return false;
    if (target.local_session_id === localSessionId) return true;
    if (this.hasWorkspaceImportedTurn(localSessionId, turnId)) return true;

    const backfilledSessions = new Set<string>();
    let ancestorTurnId = this.findForkSourceTurnId(localSessionId);
    if (!ancestorTurnId) {
      // Reset-only legacy tasks may have partially saved cross-session links.
      this.backfillTurnParents(localSessionId);
      backfilledSessions.add(localSessionId);
      ancestorTurnId = this.findCrossSessionParentTurnId(localSessionId);
    }
    const visited = new Set<string>();
    while (ancestorTurnId && !visited.has(ancestorTurnId)) {
      if (ancestorTurnId === turnId) return true;
      visited.add(ancestorTurnId);
      const ancestor = readParent.get(ancestorTurnId) as ParentRow | undefined;
      if (!ancestor) return false;
      let parentTurnId = ancestor.parent_turn_id;
      // Older snapshots may lack parent links. Repair each owner at most once,
      // without loading full snapshots or rebuilding already linked ancestry.
      if (!parentTurnId && !backfilledSessions.has(ancestor.local_session_id)) {
        this.backfillTurnParents(ancestor.local_session_id);
        backfilledSessions.add(ancestor.local_session_id);
        parentTurnId = (readParent.get(ancestorTurnId) as ParentRow | undefined)?.parent_turn_id ?? null;
      }
      ancestorTurnId = parentTurnId ?? undefined;
    }
    return false;
  }

  listTaskTurnGraph(localSessionId: string): CompletedTurnSnapshotRecord[] {
    return this.listTaskTurnGraphIndex(localSessionId).map((record) => ({
      ...record, snapshot: this.getTurnSnapshot(record.turnId),
    }));
  }

  countTaskTurns(localSessionId: string): number {
    const turnIds = new Set(this.listTaskTurnGraphIndex(localSessionId).map((turn) => turn.turnId));
    const own = this.db.prepare(
      "SELECT turn_id AS turnId FROM turn_snapshots WHERE local_session_id = ?",
    ).all(localSessionId) as Array<{ turnId: string }>;
    for (const turn of own) turnIds.add(turn.turnId);
    return turnIds.size;
  }

  listTaskTurnGraphIndex(localSessionId: string): CompletedTurnIndexRecord[] {
    const backfilled = new Set<string>();
    const backfill = (id: string): void => {
      if (backfilled.has(id)) return;
      this.backfillTurnParents(id);
      backfilled.add(id);
    };
    backfill(localSessionId);
    const projection = `SELECT ts.turn_id AS turnId, tpl.parent_turn_id AS parentTurnId,
      ts.local_session_id AS localSessionId, ts.updated_at AS updatedAt,
      coalesce(json_extract(ts.snapshot_json, '$.completedAt'),
        json_extract(ts.snapshot_json, '$.startedAt'),
        cast(strftime('%s', ts.updated_at) AS INTEGER) * 1000, 0) AS timestamp
      FROM turn_snapshots ts LEFT JOIN turn_parent_links tpl ON tpl.turn_id = ts.turn_id
      WHERE json_extract(ts.snapshot_json, '$.status') = 'completed'`;
    type Row = CompletedTurnIndexRecord & { localSessionId: string; parentTurnId: string | undefined };
    const normalize = (row: Row): CompletedTurnIndexRecord => ({
      turnId: row.turnId, parentTurnId: row.parentTurnId ?? undefined,
      timestamp: row.timestamp, updatedAt: row.updatedAt,
    });
    const own = this.db.prepare(`${projection} AND ts.local_session_id = ?`).all(localSessionId) as Row[];
    const read = this.db.prepare(`${projection} AND ts.turn_id = ?`);
    const records = new Map(own.map((row) => [row.turnId, normalize(row)]));
    let ancestorTurnId = this.findForkSourceTurnId(localSessionId)
      ?? this.findCrossSessionParentTurnId(localSessionId);
    const visited = new Set<string>();

    while (ancestorTurnId && !visited.has(ancestorTurnId)) {
      visited.add(ancestorTurnId);
      let ancestor = read.get(ancestorTurnId) as Row | undefined;
      if (!ancestor) break;
      if (!backfilled.has(ancestor.localSessionId)) {
        backfill(ancestor.localSessionId);
        ancestor = read.get(ancestorTurnId) as Row;
      }
      records.set(ancestor.turnId, normalize(ancestor));
      ancestorTurnId = ancestor.parentTurnId;
    }

    return [...records.values()].sort((a, b) => b.timestamp - a.timestamp || b.updatedAt.localeCompare(a.updatedAt));
  }

  getForkHistorySource(localSessionId: string): ForkHistorySourceRecord | undefined {
    const row = this.db.prepare(`
      SELECT payload_json, created_at
      FROM audit_events
      WHERE event_type IN ('session_forked', 'thread_forked')
        AND json_extract(payload_json, '$.forkedLocalSessionId') = ?
      ORDER BY id DESC
      LIMIT 1
    `).get(localSessionId) as { payload_json: string; created_at: string } | undefined;
    if (!row) return undefined;
    const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
    const sourceTurnId = stringValue(payload.sourceTurnId);
    if (!sourceTurnId) return undefined;
    return {
      sourceLocalSessionId: stringValue(payload.sourceLocalSessionId),
      sourceRemoteSessionId: stringValue(payload.sourceRemoteSessionId),
      sourceTurnId,
      sourceTurnPrompt: stringValue(payload.sourceTurnPrompt),
      sourceTurnStartedAt: numberValue(payload.sourceTurnStartedAt),
      sourceTurnCompletedAt: numberValue(payload.sourceTurnCompletedAt),
      sourceTurnHistoryCount: numberValue(payload.sourceTurnHistoryCount),
      createdAt: row.created_at,
    };
  }

  hasImportedForkTurnHistory(localSessionId: string, sourceRemoteSessionId?: string, sourceTurnId?: string): boolean {
    return Boolean(this.db.prepare(`
      SELECT 1
      FROM audit_events
      WHERE event_type = 'fork_turn_history_imported'
        AND json_extract(payload_json, '$.forkedLocalSessionId') = ?
        AND (? IS NULL OR json_extract(payload_json, '$.sourceRemoteSessionId') = ?)
        AND (? IS NULL OR json_extract(payload_json, '$.sourceTurnId') = ?)
      LIMIT 1
    `).get(localSessionId, sourceRemoteSessionId ?? null, sourceRemoteSessionId ?? null, sourceTurnId ?? null, sourceTurnId ?? null));
  }

  private findForkSourceTurnId(localSessionId: string): string | undefined {
    return this.getForkHistorySource(localSessionId)?.sourceTurnId;
  }

  private findCrossSessionParentTurnId(localSessionId: string): string | undefined {
    const row = this.db.prepare(`
      SELECT links.parent_turn_id
      FROM turn_parent_links links
      JOIN turn_snapshots parent ON parent.turn_id = links.parent_turn_id
      WHERE links.local_session_id = ?
        AND parent.local_session_id <> ?
      ORDER BY links.created_at ASC
      LIMIT 1
    `).get(localSessionId, localSessionId) as { parent_turn_id: string } | undefined;
    return row?.parent_turn_id;
  }

  private backfillTurnParents(localSessionId: string, missingParentTurnId?: string): void {
    const turns = this.db.prepare(`
      SELECT
        turn_id,
        coalesce(
          json_extract(snapshot_json, '$.startedAt'),
          json_extract(snapshot_json, '$.completedAt'),
          cast(strftime('%s', updated_at) AS INTEGER) * 1000,
          0
        ) AS started_at
      FROM turn_snapshots
      WHERE local_session_id = ?
        AND json_extract(snapshot_json, '$.status') = 'completed'
      ORDER BY started_at ASC, updated_at ASC, rowid ASC
    `).all(localSessionId) as Array<{ turn_id: string; started_at: number }>;
    if (turns.length === 0 || turns[0]!.turn_id === missingParentTurnId) return;

    const resets = (this.db.prepare(`
      SELECT payload_json, created_at
      FROM audit_events
      WHERE event_type = 'session_reset_to_turn'
        AND json_extract(payload_json, '$.localSessionId') = ?
      ORDER BY created_at ASC, id ASC
    `).all(localSessionId) as Array<{ payload_json: string; created_at: string }>).flatMap((row) => {
      try {
        const payload = JSON.parse(row.payload_json) as { resetTurnId?: unknown };
        const resetTurnId = typeof payload.resetTurnId === "string" || payload.resetTurnId === null ? payload.resetTurnId : undefined;
        const at = Date.parse(row.created_at);
        return resetTurnId !== undefined && Number.isFinite(at) ? [{ resetTurnId, at }] : [];
      } catch {
        return [];
      }
    });

    let headTurnId: string | undefined;
    let resetIndex = 0;
    const upsert = this.db.prepare(`
      INSERT INTO turn_parent_links (
        turn_id, local_session_id, parent_turn_id, created_at
      ) VALUES (?, ?, ?, ?)
      ON CONFLICT(turn_id) DO UPDATE SET
        parent_turn_id = excluded.parent_turn_id
      WHERE turn_parent_links.parent_turn_id IS NULL
        AND excluded.parent_turn_id IS NOT NULL
        AND NOT EXISTS (
          WITH RECURSIVE ancestors(id) AS (
            SELECT excluded.parent_turn_id UNION
            SELECT p.parent_turn_id FROM turn_parent_links p JOIN ancestors a ON p.turn_id = a.id
            WHERE p.parent_turn_id IS NOT NULL
          ) SELECT 1 FROM ancestors WHERE id = excluded.turn_id
        )
    `);
    const backfill = this.db.transaction(() => {
      for (const turn of turns) {
        while (resetIndex < resets.length && resets[resetIndex]!.at <= turn.started_at) {
          headTurnId = resets[resetIndex]!.resetTurnId ?? undefined;
          resetIndex += 1;
        }
        upsert.run(turn.turn_id, localSessionId, headTurnId ?? null, new Date().toISOString());
        headTurnId = turn.turn_id;
      }
    });
    backfill();
  }

  saveTurnDelivery(
    turnId: string,
    patch: { progressMessageId?: string; lastCardHash?: string },
  ): void {
    const existing = this.getTurnDelivery(turnId);
    const now = new Date().toISOString();
    this.db
      .prepare(
        `
        INSERT INTO turn_deliveries (
          turn_id, progress_message_id, final_message_ids_json, final_delivered_at, last_card_hash, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(turn_id) DO UPDATE SET
          progress_message_id = excluded.progress_message_id,
          last_card_hash = excluded.last_card_hash,
          updated_at = excluded.updated_at
        `,
      )
      .run(
        turnId,
        patch.progressMessageId ?? existing?.progressMessageId ?? null,
        JSON.stringify(existing?.finalMessageIds ?? []),
        existing?.finalDeliveredAt ?? null,
        patch.lastCardHash ?? existing?.lastCardHash ?? null,
        now,
      );
  }

  markFinalDelivered(turnId: string, messageIds: string[]): void {
    const now = new Date().toISOString();
    const existing = this.getTurnDelivery(turnId);
    this.db
      .prepare(
        `
        INSERT INTO turn_deliveries (
          turn_id, progress_message_id, final_message_ids_json, final_delivered_at, last_card_hash, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(turn_id) DO UPDATE SET
          final_message_ids_json = excluded.final_message_ids_json,
          final_delivered_at = excluded.final_delivered_at,
          updated_at = excluded.updated_at
        `,
      )
      .run(
        turnId,
        existing?.progressMessageId ?? null,
        JSON.stringify(messageIds),
        now,
        existing?.lastCardHash ?? null,
        now,
      );
  }

  saveFinalDeliveryProgress(turnId: string, messageIds: string[]): void {
    const now = new Date().toISOString();
    const existing = this.getTurnDelivery(turnId);
    this.db
      .prepare(
        `
        INSERT INTO turn_deliveries (
          turn_id, progress_message_id, final_message_ids_json, final_delivered_at, last_card_hash, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(turn_id) DO UPDATE SET
          final_message_ids_json = excluded.final_message_ids_json,
          updated_at = excluded.updated_at
        `,
      )
      .run(
        turnId,
        existing?.progressMessageId ?? null,
        JSON.stringify(messageIds),
        existing?.finalDeliveredAt ?? null,
        existing?.lastCardHash ?? null,
        now,
      );
  }

  getTurnDelivery(turnId: string):
    | {
        progressMessageId?: string;
        finalMessageIds: string[];
        finalDelivered: boolean;
        finalDeliveredAt?: string;
        lastCardHash?: string;
      }
    | undefined {
    const row = this.db
      .prepare("SELECT * FROM turn_deliveries WHERE turn_id = ?")
      .get(turnId) as
      | {
          progress_message_id: string | null;
          final_message_ids_json: string;
          final_delivered_at: string | null;
          last_card_hash: string | null;
        }
      | undefined;
    if (!row) {
      return undefined;
    }
    return {
      progressMessageId: row.progress_message_id ?? undefined,
      finalMessageIds: JSON.parse(row.final_message_ids_json) as string[],
      finalDelivered: Boolean(row.final_delivered_at),
      finalDeliveredAt: row.final_delivered_at ?? undefined,
      lastCardHash: row.last_card_hash ?? undefined,
    };
  }

  getSession(localSessionId: string): SessionRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM sessions WHERE local_session_id = ?")
      .get(localSessionId) as SessionRow | undefined;

    return row ? mapSession(row) : undefined;
  }

  getSessionForContext(localSessionId: string, contextKey: string): SessionRecord | undefined {
    const linked = this.db.prepare(`
      SELECT 1
      FROM context_sessions
      WHERE context_key = ? AND local_session_id = ?
    `).get(contextKey, localSessionId);
    if (!linked) return undefined;
    const session = this.getSession(localSessionId);
    return session ? { ...session, contextKey } : undefined;
  }

  attachSessionToContext(contextKey: string, localSessionId: string): void {
    if (!this.getSession(localSessionId)) throw new Error(`找不到任务：${localSessionId}`);
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO context_sessions (context_key, local_session_id, created_at, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(context_key, local_session_id) DO UPDATE SET updated_at = excluded.updated_at
    `).run(contextKey, localSessionId, now, now);
  }

  listSessions(contextKey: string): SessionRecord[] {
    const rows = this.db
      .prepare(`
        SELECT sessions.*
        FROM context_sessions
        JOIN sessions ON sessions.local_session_id = context_sessions.local_session_id
        WHERE context_sessions.context_key = ?
        ORDER BY context_sessions.created_at DESC
      `)
      .all(contextKey) as SessionRow[];

    return rows.map((row) => ({ ...mapSession(row), contextKey }));
  }

  listSessionContextKeys(localSessionId: string): string[] {
    const rows = this.db.prepare(`
      SELECT context_key FROM context_sessions WHERE local_session_id = ?
      ORDER BY updated_at DESC, context_key
    `).all(localSessionId) as Array<{ context_key: string }>;
    return rows.map(row => row.context_key);
  }

  listSessionsForChat(contextKey: string): SessionRecord[] {
    const threadPrefix = `${contextKey}:thread_id:`;
    const rows = this.db.prepare(`
      SELECT DISTINCT sessions.*
      FROM context_sessions
      JOIN sessions ON sessions.local_session_id = context_sessions.local_session_id
      WHERE context_sessions.context_key = ? OR instr(context_sessions.context_key, ?) = 1
      ORDER BY sessions.updated_at DESC
    `).all(contextKey, threadPrefix) as SessionRow[];
    return rows.map(mapSession);
  }

  listAllSessions(): SessionRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM sessions ORDER BY updated_at DESC, created_at DESC")
      .all() as SessionRow[];
    return rows.map(mapSession);
  }

  workspaceTurnCounts(): Map<string, number> {
    // Each snapshot has a single owner, even when forks share its history.
    const rows = this.db.prepare(`SELECT local_session_id AS task, count(*) AS turns
      FROM turn_snapshots GROUP BY local_session_id`).all() as { task: string; turns: number }[];
    return new Map(rows.map(row => [row.task, row.turns]));
  }

  listUndeliveredCompletedTurns(): TurnAnchorRecord[] {
    const rows = this.db.prepare(`
      SELECT snapshots.turn_id, snapshots.local_session_id, snapshots.context_key
      FROM turn_snapshots AS snapshots
      LEFT JOIN turn_deliveries AS deliveries ON deliveries.turn_id = snapshots.turn_id
      WHERE json_extract(snapshots.snapshot_json, '$.status') = 'completed'
        AND (length(coalesce(json_extract(snapshots.snapshot_json, '$.finalResponse'), '')) > 0
          OR json_array_length(snapshots.snapshot_json, '$.taskNotificationCard') > 0)
        AND deliveries.final_delivered_at IS NULL
        AND coalesce(snapshots.context_key, '') NOT LIKE '${WORKSPACE_CONTEXT_PREFIX}%'
      ORDER BY snapshots.updated_at ASC
    `).all() as Array<{
      turn_id: string;
      local_session_id: string;
      context_key: string | null;
    }>;
    return rows.map((row) => ({
      turnId: row.turn_id,
      localSessionId: row.local_session_id,
      contextKey: row.context_key ?? undefined,
    }));
  }

  findMessageIdForTurn(turnId: string): string | undefined {
    const binding = this.db.prepare(`
      SELECT message_id
      FROM message_turn_bindings
      WHERE turn_id = ?
      ORDER BY updated_at DESC, rowid DESC
      LIMIT 1
    `).get(turnId) as { message_id: string } | undefined;
    if (binding) return binding.message_id;
    const reaction = this.db.prepare(`
      SELECT message_id
      FROM message_reactions
      WHERE turn_id = ?
      ORDER BY updated_at DESC, rowid DESC
      LIMIT 1
    `).get(turnId) as { message_id: string } | undefined;
    return reaction?.message_id;
  }

  findLatestMessageIdForSession(localSessionId: string, contextKey?: string): string | undefined {
    const row = this.db.prepare(`
      SELECT message_id
      FROM message_reactions
      WHERE local_session_id = ?
        AND (? IS NULL OR context_key = ?)
      ORDER BY created_at DESC, rowid DESC
      LIMIT 1
    `).get(localSessionId, contextKey ?? null, contextKey ?? null) as { message_id: string } | undefined;
    return row?.message_id;
  }

  findLatestMessageIdForContext(contextKey: string): string | undefined {
    const row = this.db.prepare(`
      SELECT json_extract(payload_json, '$.messageId') AS message_id
      FROM audit_events
      WHERE context_key = ?
        AND event_type = 'incoming_message'
        AND json_type(payload_json, '$.messageId') = 'text'
      ORDER BY id DESC
      LIMIT 1
    `).get(contextKey) as { message_id: string } | undefined;
    return row?.message_id;
  }

  // A restart pause preserves the execution generation, queue and delivery ledger.
  setRestartPause(localSessionId: string, attemptId?: string): void {
    this.setTaskMetadata(localSessionId, "restart", "pause", attemptId ?? "");
  }

  clearRestartPause(localSessionId: string): void {
    this.removeTaskMetadata(localSessionId, "restart", "pause");
  }

  isPausedForRestart(localSessionId: string): boolean {
    return this.getTaskMetadata(localSessionId, "restart", "pause") !== undefined;
  }

  listRestartPauses(): Array<{ localSessionId: string; attemptId: string }> {
    return this.db.prepare(`SELECT local_session_id AS localSessionId, value AS attemptId
      FROM task_metadata WHERE kind = 'restart' AND key = 'pause'`).all() as Array<{ localSessionId: string; attemptId: string }>;
  }

  // A newer turn can replace the session head before Feishu finishes delivering the previous answer.
  isDeliveringTurn(turnId: string): boolean {
    return this.deliveringTurns.has(turnId);
  }

  async trackFinalDelivery(turnId: string, delivery: Promise<void>): Promise<void> {
    this.deliveringTurns.set(turnId, delivery);
    try { await delivery; }
    finally {
      if (this.deliveringTurns.get(turnId) === delivery) this.deliveringTurns.delete(turnId);
    }
  }

  private deliveringTurnIds(): string {
    return JSON.stringify([...this.deliveringTurns.keys()]);
  }

  getServerActivityState(): {
    runningSessions: number;
    pendingFinalDeliveries: number;
    latestInboundAt?: string;
  } {
    const running = this.db
      .prepare(`
        SELECT COUNT(*) AS count
        FROM sessions
        WHERE ${RESTART_BLOCKING_WORK_SQL}
      `)
      .get() as { count: number };
    const pending = this.db.prepare(`SELECT COUNT(*) AS count FROM (${RESTART_PENDING_DELIVERY_SQL})`)
      .get(this.deliveringTurnIds()) as { count: number };
    const inbound = this.db
      .prepare("SELECT max(created_at) AS latest FROM inbound_event_receipts")
      .get() as { latest: string | null };
    return {
      runningSessions: running.count,
      pendingFinalDeliveries: pending.count,
      latestInboundAt: inbound.latest ?? undefined,
    };
  }

  sessionBlocksSafeRestart(localSessionId: string): boolean {
    return Boolean(this.db.prepare(`SELECT 1 FROM sessions WHERE local_session_id = ? AND (${RESTART_BLOCKING_WORK_SQL})`)
      .get(localSessionId));
  }

  listSafeRestartBlockingTasks(): Array<{ id: string; title: string | null; status: SessionStatus; turnId: string | null }> {
    return this.db.prepare(`
      SELECT sessions.local_session_id AS id, sessions.title, sessions.status, sessions.last_turn_id AS turnId
      FROM sessions JOIN (
        SELECT local_session_id FROM sessions WHERE ${RESTART_BLOCKING_WORK_SQL}
        UNION ${RESTART_PENDING_DELIVERY_SQL}
      ) AS blockers USING (local_session_id)
      ORDER BY sessions.updated_at DESC, sessions.local_session_id
    `).all(this.deliveringTurnIds()) as Array<{ id: string; title: string | null; status: SessionStatus; turnId: string | null }>;
  }

  findSessionByRemoteSessionId(
    remoteSessionId: string,
    contextKey?: string,
    agentName?: string,
  ): SessionRecord | undefined {
    const row = contextKey
      ? this.db
          .prepare(`
            SELECT sessions.*
            FROM sessions
            JOIN context_sessions ON context_sessions.local_session_id = sessions.local_session_id
            WHERE sessions.remote_session_id = ?
              AND context_sessions.context_key = ?
              AND (? IS NULL OR sessions.agent_name = ?)
              AND sessions.status != 'closed'
            LIMIT 1
          `)
          .get(remoteSessionId, contextKey, agentName ?? null, agentName ?? null) as SessionRow | undefined
      : this.db
          .prepare(`
            SELECT * FROM sessions
            WHERE remote_session_id = ?
              AND (? IS NULL OR agent_name = ?)
              AND status != 'closed'
            ORDER BY created_at ASC LIMIT 1
          `)
          .get(remoteSessionId, agentName ?? null, agentName ?? null) as SessionRow | undefined;
    return row ? { ...mapSession(row), ...(contextKey ? { contextKey } : {}) } : undefined;
  }

  getTurnContextKey(turnId: string): string | undefined {
    const row = this.db.prepare("SELECT context_key FROM turn_snapshots WHERE turn_id = ?")
      .get(turnId) as { context_key: string | null } | undefined;
    return row?.context_key ?? undefined;
  }

  audit(contextKey: string, eventType: string, payload: unknown): void {
    this.db
      .prepare(
        `
        INSERT INTO audit_events (context_key, event_type, payload_json, created_at)
        VALUES (?, ?, ?, ?)
        `,
      )
      .run(contextKey, eventType, JSON.stringify(payload), new Date().toISOString());
  }

  recentSubmittedMessageIds(localSessionId: string, remoteSessionId: string, contextKey: string): Set<string> {
    const rows = this.db.prepare(`SELECT b.message_id
      FROM (SELECT turn_id FROM turn_runtime_origins
        WHERE local_session_id = ? AND remote_session_id = ? ORDER BY created_at DESC LIMIT 200) o
      JOIN message_turn_bindings b ON b.turn_id = o.turn_id
      JOIN turn_snapshots t ON t.turn_id = o.turn_id
      WHERE b.local_session_id = ? AND t.context_key = ?
      ORDER BY b.created_at DESC LIMIT 200`)
      .all(localSessionId, remoteSessionId, localSessionId, contextKey) as Array<{ message_id: string }>;
    return new Set(rows.map((row) => row.message_id));
  }

  recentContextMessageIds(localSessionId: string, remoteSessionId: string, contextKey: string, includeQueued = true): Set<string> {
    const rows = this.db.prepare(`SELECT message_id FROM recent_context_receipts r
      WHERE local_session_id = ? AND remote_session_id = ? AND context_key = ?
        AND (EXISTS (SELECT 1 FROM message_turn_bindings b WHERE b.message_id = r.prompt_message_id AND b.local_session_id = r.local_session_id)
          OR (? AND EXISTS (SELECT 1 FROM queued_prompts q WHERE q.message_id = r.prompt_message_id AND q.local_session_id = r.local_session_id)))`)
      .all(localSessionId, remoteSessionId, contextKey, includeQueued ? 1 : 0) as Array<{ message_id: string }>;
    return new Set(rows.map((row) => row.message_id));
  }

  rememberRecentContextMessages(localSessionId: string, remoteSessionId: string, contextKey: string, promptMessageId: string, messageIds: string[]): void {
    const insert = this.db.prepare("INSERT INTO recent_context_receipts (local_session_id, remote_session_id, context_key, prompt_message_id, message_id) VALUES (?, ?, ?, ?, ?) ON CONFLICT(local_session_id, remote_session_id, context_key, message_id) DO UPDATE SET prompt_message_id = excluded.prompt_message_id");
    this.db.transaction(() => {
      for (const id of new Set(messageIds)) insert.run(localSessionId, remoteSessionId, contextKey, promptMessageId, id);
      this.db.prepare(`DELETE FROM recent_context_receipts WHERE local_session_id = ? AND remote_session_id = ? AND context_key = ? AND rowid NOT IN (
        SELECT rowid FROM recent_context_receipts WHERE local_session_id = ? AND remote_session_id = ? AND context_key = ? ORDER BY rowid DESC LIMIT 200
      )`).run(localSessionId, remoteSessionId, contextKey, localSessionId, remoteSessionId, contextKey);
    })();
  }

  hasInjectedTopicRoot(localSessionId: string, rootMessageId: string): boolean {
    return Boolean(this.db.prepare(`
      SELECT 1
      FROM audit_events
      WHERE event_type = 'topic_root_injected'
        AND json_extract(payload_json, '$.localSessionId') = ?
        AND json_extract(payload_json, '$.rootMessageId') = ?
      LIMIT 1
    `).get(localSessionId, rootMessageId));
  }

  claimInboundEvent(eventId: string, eventKind: "message" | "card_action"): boolean {
    const result = this.db
      .prepare(
        `
        INSERT OR IGNORE INTO inbound_event_receipts (event_id, event_kind, created_at)
        VALUES (?, ?, ?)
        `,
      )
      .run(eventId, eventKind, new Date().toISOString());
    return result.changes === 1;
  }

  saveMessageReaction(messageId: string, contextKey: string, reactionId: string, emojiType: string): void {
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO message_reactions (
        message_id, context_key, reaction_id, emoji_type, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'pending', ?, ?)
      ON CONFLICT(message_id) DO UPDATE SET
        context_key = excluded.context_key,
        reaction_id = excluded.reaction_id,
        emoji_type = excluded.emoji_type,
        status = 'pending',
        updated_at = excluded.updated_at
    `).run(messageId, contextKey, reactionId, emojiType, now, now);
  }

  bindMessageReaction(messageId: string, localSessionId: string, turnId: string): void {
    this.db.prepare(`
      UPDATE message_reactions
      SET local_session_id = ?, turn_id = ?, updated_at = ?
      WHERE message_id = ? AND status = 'pending'
    `).run(localSessionId, turnId, new Date().toISOString(), messageId);
  }

  bindMessageToTurn(messageId: string, localSessionId: string, turnId: string): void {
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO message_turn_bindings (message_id, local_session_id, turn_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(message_id) DO UPDATE SET
        local_session_id = excluded.local_session_id,
        turn_id = excluded.turn_id,
        updated_at = excluded.updated_at
    `).run(messageId, localSessionId, turnId, now, now);
  }

  claimMessageReactionsForTurn(turnId: string): MessageReactionRecord[] {
    const claim = this.db.transaction(() => {
      const rows = this.db.prepare(`
        SELECT * FROM message_reactions WHERE turn_id = ? AND status = 'pending' ORDER BY created_at ASC
      `).all(turnId) as MessageReactionRow[];
      if (rows.length > 0) {
        this.db.prepare(`
          UPDATE message_reactions SET status = 'updating', updated_at = ?
          WHERE turn_id = ? AND status = 'pending'
        `).run(new Date().toISOString(), turnId);
      }
      return rows.map((row) => ({ ...mapMessageReaction(row), status: "updating" as const }));
    });
    return claim();
  }

  claimMessageReaction(messageId: string): MessageReactionRecord | undefined {
    const claim = this.db.transaction(() => {
      const row = this.db.prepare(`
        SELECT * FROM message_reactions WHERE message_id = ? AND status = 'pending'
      `).get(messageId) as MessageReactionRow | undefined;
      if (!row) return undefined;
      this.db.prepare(`
        UPDATE message_reactions SET status = 'updating', updated_at = ? WHERE message_id = ? AND status = 'pending'
      `).run(new Date().toISOString(), messageId);
      return { ...mapMessageReaction(row), status: "updating" as const };
    });
    return claim();
  }

  listPendingMessageReactions(): MessageReactionRecord[] {
    const rows = this.db.prepare(`
      SELECT * FROM message_reactions WHERE status = 'pending' AND turn_id IS NOT NULL ORDER BY created_at ASC
    `).all() as MessageReactionRow[];
    return rows.map(mapMessageReaction);
  }

  finishMessageReaction(
    messageId: string,
    reactionId: string,
    emojiType: string,
    status: Exclude<MessageReactionStatus, "pending" | "updating">,
  ): void {
    this.db.prepare(`
      UPDATE message_reactions
      SET reaction_id = ?, emoji_type = ?, status = ?, updated_at = ?
      WHERE message_id = ?
    `).run(reactionId, emojiType, status, new Date().toISOString(), messageId);
  }

  releaseMessageReaction(messageId: string): void {
    this.db.prepare(`
      UPDATE message_reactions SET status = 'pending', updated_at = ?
      WHERE message_id = ? AND status = 'updating'
    `).run(new Date().toISOString(), messageId);
  }

  getMessageReaction(messageId: string): MessageReactionRecord | undefined {
    const row = this.db.prepare("SELECT * FROM message_reactions WHERE message_id = ?")
      .get(messageId) as MessageReactionRow | undefined;
    return row ? mapMessageReaction(row) : undefined;
  }

  findTurnAnchorByMessageId(messageId: string): TurnAnchorRecord | undefined {
    const binding = this.db.prepare(`
      SELECT turn_id, local_session_id
      FROM message_turn_bindings
      WHERE message_id = ?
      LIMIT 1
    `).get(messageId) as { turn_id: string; local_session_id: string } | undefined;
    if (binding) {
      return {
        turnId: binding.turn_id,
        localSessionId: binding.local_session_id,
        contextKey: this.getTurnContextKey(binding.turn_id),
      };
    }

    const reaction = this.db.prepare(`
      SELECT turn_id, local_session_id
      FROM message_reactions
      WHERE message_id = ? AND turn_id IS NOT NULL AND local_session_id IS NOT NULL
      LIMIT 1
    `).get(messageId) as { turn_id: string; local_session_id: string } | undefined;
    if (reaction) {
      const context = this.db.prepare("SELECT context_key FROM message_reactions WHERE message_id = ?")
        .get(messageId) as { context_key: string } | undefined;
      return {
        turnId: reaction.turn_id,
        localSessionId: reaction.local_session_id,
        contextKey: context?.context_key ?? this.getTurnContextKey(reaction.turn_id),
      };
    }

    const delivery = this.db.prepare(`
      SELECT deliveries.turn_id, snapshots.local_session_id
      FROM turn_deliveries AS deliveries
      JOIN turn_snapshots AS snapshots ON snapshots.turn_id = deliveries.turn_id
      WHERE deliveries.progress_message_id = ?
         OR EXISTS (
           SELECT 1
           FROM json_each(deliveries.final_message_ids_json)
           WHERE json_each.value = ?
         )
      ORDER BY deliveries.updated_at DESC
      LIMIT 1
    `).get(messageId, messageId) as { turn_id: string; local_session_id: string } | undefined;
    return delivery
      ? {
          turnId: delivery.turn_id,
          localSessionId: delivery.local_session_id,
          contextKey: this.getTurnContextKey(delivery.turn_id),
        }
      : undefined;
  }

  findAgentBotTurnMessageById(messageId: string): AgentBotTurnMessageRecord | undefined {
    const row = this.db.prepare(`
      SELECT deliveries.turn_id, snapshots.local_session_id,
        CASE WHEN deliveries.progress_message_id = ? THEN 'progress' ELSE 'final' END AS message_kind
      FROM turn_deliveries AS deliveries
      JOIN turn_snapshots AS snapshots ON snapshots.turn_id = deliveries.turn_id
      WHERE deliveries.progress_message_id = ?
         OR EXISTS (
           SELECT 1
           FROM json_each(deliveries.final_message_ids_json)
           WHERE json_each.value = ?
         )
      ORDER BY deliveries.updated_at DESC
      LIMIT 1
    `).get(messageId, messageId, messageId) as {
      turn_id: string;
      local_session_id: string;
      message_kind: "progress" | "final";
    } | undefined;
    return row
      ? {
          turnId: row.turn_id,
          localSessionId: row.local_session_id,
          contextKey: this.getTurnContextKey(row.turn_id),
          messageKind: row.message_kind,
        }
      : undefined;
  }

  private initializeContextSessionMappings(): void {
    this.db.exec(`
      INSERT OR IGNORE INTO context_sessions (context_key, local_session_id, created_at, updated_at)
      SELECT context_key, local_session_id, created_at, updated_at FROM sessions;

      UPDATE turn_snapshots
      SET context_key = (
        SELECT sessions.context_key
        FROM sessions
        WHERE sessions.local_session_id = turn_snapshots.local_session_id
      )
      WHERE context_key IS NULL;
    `);
  }

  private repairWorkspacePlaceholderTitles(): void {
    const candidates = this.db.prepare(`
      SELECT m.local_session_id AS id, m.value AS placeholder FROM task_metadata m
      JOIN sessions s ON s.local_session_id = m.local_session_id AND s.title = m.value
      WHERE m.kind = 'workspace-create' AND m.key = 'fallback-title'
    `).all() as { id: string; placeholder: string }[];
    if (!candidates.length) return;
    const read = this.db.prepare(`SELECT json_extract(snapshot_json, '$.prompt') AS prompt,
      json_array_length(snapshot_json, '$.promptImagePaths') AS images FROM turn_snapshots WHERE turn_id = ?`);
    // Walk only the visible branch; a reset may have discarded the earliest stored prompt.
    // A title repair must not bump the task in Recents.
    const update = this.db.prepare("UPDATE sessions SET title = ? WHERE local_session_id = ? AND title = ?");
    for (const { id, placeholder } of candidates) {
      const task = this.getSession(id);
      if (!task) continue;
      let first: string | undefined;
      for (const turn of this.workspaceTurnChain(id, this.workspaceTurnHead(task))) first = turn;
      if (!first) continue;
      const row = read.get(first) as { prompt: string | null; images: number | null } | undefined;
      const title = firstPromptTitle(row?.prompt, row?.images ?? 0);
      if (title && update.run(title, id, placeholder).changes) {
        this.removeTaskMetadata(id, "workspace-create", "fallback-title");
      }
    }
  }

  private repairLegacyWorkspaceForkBindings(): void {
    // Older Workspace forks inherited the source context but never activated it.
    // Feishu forks activated their context after auditing the fork, touching the binding.
    const repair = this.db.transaction(() => {
      const forks = this.db.prepare(`
        SELECT DISTINCT fork.local_session_id, fork.context_key, fork.created_at
        FROM audit_events AS event
        JOIN sessions AS fork ON fork.local_session_id = json_extract(event.payload_json, '$.forkedLocalSessionId')
          AND fork.context_key = event.context_key
        JOIN context_sessions AS inherited ON inherited.local_session_id = fork.local_session_id
          AND inherited.context_key = fork.context_key
        JOIN context_sessions AS source ON source.local_session_id = json_extract(event.payload_json, '$.sourceLocalSessionId')
          AND source.context_key = inherited.context_key
          AND source.created_at <= inherited.created_at
        JOIN chat_contexts AS chat ON chat.context_key = CASE
          WHEN instr(fork.context_key, ':thread_id:') > 0
            THEN substr(fork.context_key, 1, instr(fork.context_key, ':thread_id:') - 1)
          ELSE fork.context_key
        END AND chat.chat_type = 'group'
        WHERE event.event_type = 'session_forked'
          AND fork.status = 'ready'
          AND inherited.created_at = fork.created_at
          AND inherited.updated_at = inherited.created_at
          AND event.created_at > inherited.created_at
          AND NOT EXISTS (
            SELECT 1 FROM user_contexts
            WHERE current_session_id = fork.local_session_id OR previous_session_id = fork.local_session_id
          )
          AND NOT EXISTS (
            SELECT 1 FROM context_sessions AS other
            WHERE other.local_session_id = fork.local_session_id AND other.context_key <> inherited.context_key
              AND other.context_key <> ? || fork.local_session_id
          )
          AND NOT EXISTS (SELECT 1 FROM queued_prompts WHERE local_session_id = fork.local_session_id)
          AND NOT EXISTS (SELECT 1 FROM scheduled_jobs WHERE local_session_id = fork.local_session_id)
          AND NOT EXISTS (
            SELECT 1 FROM turn_attempts
            WHERE local_session_id = fork.local_session_id AND status IN ('accepted', 'running', 'recovering', 'cancelling')
          )
      `).all(WORKSPACE_CONTEXT_PREFIX) as Array<{ local_session_id: string; context_key: string; created_at: string }>;
      const addWorkspace = this.db.prepare(`
        INSERT OR IGNORE INTO context_sessions (context_key, local_session_id, created_at, updated_at)
        VALUES (?, ?, ?, ?)
      `);
      const updateSession = this.db.prepare("UPDATE sessions SET context_key = ? WHERE local_session_id = ?");
      const removeInherited = this.db.prepare("DELETE FROM context_sessions WHERE context_key = ? AND local_session_id = ?");
      for (const fork of forks) {
        const contextKey = workspaceContextKey(fork.local_session_id);
        addWorkspace.run(contextKey, fork.local_session_id, fork.created_at, fork.created_at);
        updateSession.run(contextKey, fork.local_session_id);
        removeInherited.run(fork.context_key, fork.local_session_id);
      }
    });
    repair.immediate();
  }

  private reconcileDuplicateRemoteSessions(): void {
    const duplicateIds = this.db.prepare(`
      SELECT agent_name, remote_session_id
      FROM sessions
      WHERE remote_session_id IS NOT NULL
      GROUP BY agent_name, remote_session_id
      HAVING count(*) > 1
    `).all() as Array<{ agent_name: string; remote_session_id: string }>;
    if (duplicateIds.length === 0) return;

    const reconcile = this.db.transaction(() => {
      for (const { agent_name: agentName, remote_session_id: remoteSessionId } of duplicateIds) {
        const rows = this.db.prepare(`
          SELECT * FROM sessions
          WHERE agent_name = ? AND remote_session_id = ?
          ORDER BY created_at ASC
        `).all(agentName, remoteSessionId) as SessionRow[];
        const canonical = rows[0];
        if (!canonical) continue;
        const latest = [...rows].sort((left, right) => right.updated_at.localeCompare(left.updated_at))[0] ?? canonical;

        for (const duplicate of rows.slice(1)) {
          this.db.prepare(`
            INSERT OR IGNORE INTO context_sessions (context_key, local_session_id, created_at, updated_at)
            SELECT context_key, ?, created_at, updated_at
            FROM context_sessions
            WHERE local_session_id = ?
          `).run(canonical.local_session_id, duplicate.local_session_id);
          this.db.prepare(`
            UPDATE user_contexts
            SET current_session_id = CASE WHEN current_session_id = ? THEN ? ELSE current_session_id END,
                previous_session_id = CASE WHEN previous_session_id = ? THEN ? ELSE previous_session_id END
          `).run(
            duplicate.local_session_id,
            canonical.local_session_id,
            duplicate.local_session_id,
            canonical.local_session_id,
          );
          this.db.prepare("UPDATE turn_snapshots SET local_session_id = ? WHERE local_session_id = ?")
            .run(canonical.local_session_id, duplicate.local_session_id);
          this.db.prepare("UPDATE message_reactions SET local_session_id = ? WHERE local_session_id = ?")
            .run(canonical.local_session_id, duplicate.local_session_id);
          this.db.prepare("UPDATE message_turn_bindings SET local_session_id = ? WHERE local_session_id = ?")
            .run(canonical.local_session_id, duplicate.local_session_id);
          this.db.prepare("UPDATE queued_prompts SET local_session_id = ? WHERE local_session_id = ?")
            .run(canonical.local_session_id, duplicate.local_session_id);
          this.db.prepare("DELETE FROM context_sessions WHERE local_session_id = ?")
            .run(duplicate.local_session_id);
          this.db.prepare(`INSERT OR IGNORE INTO task_metadata (local_session_id, kind, key, value)
            SELECT ?, kind, key, value FROM task_metadata WHERE local_session_id = ?`)
            .run(canonical.local_session_id, duplicate.local_session_id);
          this.db.prepare("DELETE FROM task_metadata WHERE local_session_id = ?").run(duplicate.local_session_id);
          this.db.prepare("DELETE FROM sessions WHERE local_session_id = ?")
            .run(duplicate.local_session_id);
        }

        this.db.prepare(`
          UPDATE sessions
          SET agent_name = ?, cwd = ?, acp_session_id = ?, runtime_kind = ?, title = ?, model_provider = ?, model = ?,
              reasoning_effort = ?, permission_mode = ?, last_turn_id = ?, last_turn_status = ?,
              status = ?, updated_at = ?
          WHERE local_session_id = ?
        `).run(
          latest.agent_name,
          latest.cwd,
          latest.acp_session_id,
          latest.runtime_kind,
          latest.title,
          latest.model_provider,
          latest.model,
          latest.reasoning_effort,
          latest.permission_mode,
          latest.last_turn_id,
          latest.last_turn_status,
          latest.status,
          latest.updated_at,
          canonical.local_session_id,
        );

        this.db.prepare(`
          UPDATE turn_snapshots
          SET snapshot_json = json_set(snapshot_json, '$.sessionId', ?)
          WHERE local_session_id = ? AND json_valid(snapshot_json)
        `).run(canonical.local_session_id, canonical.local_session_id);
      }
    });
    reconcile();
  }

  private ensureSessionColumns(): void {
    const existing = new Set(
      (this.db.pragma("table_info(sessions)") as Array<{ name: string }>).map((column) => column.name),
    );
    const columns: Array<[string, string]> = [
      ["runtime_kind", "TEXT"],
      ["remote_session_id", "TEXT"],
      ["title", "TEXT"],
      ["model_provider", "TEXT"],
      ["model", "TEXT"],
      ["model_backend_variant", "TEXT"],
      ["reasoning_effort", "TEXT"],
      ["permission_mode", "TEXT"],
      ["last_turn_id", "TEXT"],
      ["last_turn_status", "TEXT"],
    ];
    for (const [name, type] of columns) {
      if (!existing.has(name)) {
        this.db.exec(`ALTER TABLE sessions ADD COLUMN ${name} ${type}`);
      }
    }
  }

  private ensureUserContextColumns(): void {
    const existing = new Set(
      (this.db.pragma("table_info(user_contexts)") as Array<{ name: string }>).map((column) => column.name),
    );
    if (!existing.has("previous_session_id")) {
      this.db.exec("ALTER TABLE user_contexts ADD COLUMN previous_session_id TEXT");
    }
    if (!existing.has("bound_project_cwd")) {
      this.db.exec("ALTER TABLE user_contexts ADD COLUMN bound_project_cwd TEXT");
    }
  }

  private ensureTurnSnapshotColumns(): void {
    const existing = new Set(
      (this.db.pragma("table_info(turn_snapshots)") as Array<{ name: string }>).map((column) => column.name),
    );
    if (!existing.has("context_key")) {
      this.db.exec("ALTER TABLE turn_snapshots ADD COLUMN context_key TEXT");
    }
  }

  private ensureChatContextColumns(): void {
    const existing = new Set(
      (this.db.pragma("table_info(chat_contexts)") as Array<{ name: string }>).map((column) => column.name),
    );
    if (!existing.has("last_activity_at")) {
      this.db.exec("ALTER TABLE chat_contexts ADD COLUMN last_activity_at TEXT");
    }
    if (!existing.has("require_mention")) {
      this.db.exec("ALTER TABLE chat_contexts ADD COLUMN require_mention INTEGER NOT NULL DEFAULT 0");
    }
    if (!existing.has("chat_name")) {
      this.db.exec("ALTER TABLE chat_contexts ADD COLUMN chat_name TEXT");
    }
    if (!existing.has("created_by_app_id")) {
      this.db.exec("ALTER TABLE chat_contexts ADD COLUMN created_by_app_id TEXT");
    }
  }

  private ensureTurnAttemptColumns(): void {
    const existing = new Set(
      (this.db.pragma("table_info(turn_attempts)") as Array<{ name: string }>).map((column) => column.name),
    );
    if (!existing.has("submission_state")) {
      this.db.transaction(() => {
        this.db.exec("ALTER TABLE turn_attempts ADD COLUMN submission_state TEXT NOT NULL DEFAULT 'submission_unknown'");
        this.db.exec("UPDATE turn_attempts SET submission_state = 'submitted' WHERE turn_id IS NOT NULL");
      })();
    }
    if (!existing.has("retry_count")) {
      this.db.exec("ALTER TABLE turn_attempts ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0");
    }
    if (!existing.has("execution_generation")) {
      this.db.exec("ALTER TABLE turn_attempts ADD COLUMN execution_generation INTEGER NOT NULL DEFAULT 0");
    }
  }

  private ensureQueuedPromptColumns(): void {
    const existing = new Set(
      (this.db.pragma("table_info(queued_prompts)") as Array<{ name: string }>).map((column) => column.name),
    );
    if (!existing.has("display_prompt")) {
      this.db.exec("ALTER TABLE queued_prompts ADD COLUMN display_prompt TEXT");
    }
  }

  private ensureRecentContextReceiptColumns(): void {
    const existing = new Set(
      (this.db.pragma("table_info(recent_context_receipts)") as Array<{ name: string }>).map((column) => column.name),
    );
    if (!existing.has("prompt_message_id")) {
      // Old receipts have no provable source Prompt, so they cannot be stop boundaries.
      this.db.exec("ALTER TABLE recent_context_receipts ADD COLUMN prompt_message_id TEXT NOT NULL DEFAULT ''");
    }
  }
}

const MAX_TASK_TITLE_LENGTH = 120;
const FORK_TITLE_SUFFIX = /\s*（分支\s+(\d+)）$/u;

function forkBaseTitle(sourceTitle?: string): string {
  let title = sourceTitle?.replace(/\s+/g, " ").trim() || "未命名任务";
  while (FORK_TITLE_SUFFIX.test(title)) title = title.replace(FORK_TITLE_SUFFIX, "").trim();
  return title || "未命名任务";
}

function formatForkTitle(baseTitle: string, sequence: number): string {
  const suffix = `（分支 ${sequence}）`;
  const available = Math.max(1, MAX_TASK_TITLE_LENGTH - suffix.length);
  const truncatedBase = baseTitle.length <= available ? baseTitle : baseTitle.slice(0, available).trimEnd();
  return `${truncatedBase}${suffix}`;
}

function mapUserContext(row: UserContextRow): UserContextRecord {
  return {
    contextKey: row.context_key,
    defaultAgent: row.default_agent,
    currentSessionId: row.current_session_id ?? undefined,
    previousSessionId: row.previous_session_id ?? undefined,
    boundProjectCwd: row.bound_project_cwd ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapChatContext(row: ChatContextRow): ChatContextRecord {
  return {
    contextKey: row.context_key,
    chatType: row.chat_type,
    ...(row.chat_name ? { name: row.chat_name } : {}),
    createdByAppId: row.created_by_app_id ?? undefined,
    requiresMention: row.require_mention === 1,
    lastActivityAt: row.last_activity_at ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapSession(row: SessionRow): SessionRecord {
  return {
    localSessionId: row.local_session_id,
    contextKey: row.context_key,
    agentName: row.agent_name,
    cwd: row.cwd,
    acpSessionId: row.acp_session_id ?? undefined,
    runtimeKind: row.runtime_kind ?? (row.acp_session_id ? "acp" : undefined),
    remoteSessionId: row.remote_session_id ?? row.acp_session_id ?? undefined,
    title: row.title ?? undefined,
    modelProvider: row.model_provider ?? undefined,
    model: row.model ?? undefined,
    modelBackendVariant: row.model_backend_variant ?? undefined,
    reasoningEffort: row.reasoning_effort ?? undefined,
    permissionMode: row.permission_mode ?? undefined,
    lastTurnId: row.last_turn_id ?? undefined,
    lastTurnStatus: row.last_turn_status ?? undefined,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapMessageReaction(row: MessageReactionRow): MessageReactionRecord {
  return {
    messageId: row.message_id,
    contextKey: row.context_key,
    reactionId: row.reaction_id,
    emojiType: row.emoji_type,
    localSessionId: row.local_session_id ?? undefined,
    turnId: row.turn_id ?? undefined,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function goalCardDeliveryFromRow(row: {
  local_session_id: string;
  context_key: string;
  message_id: string;
  updated_at: string;
}): GoalCardDeliveryRecord {
  return {
    localSessionId: row.local_session_id,
    contextKey: row.context_key,
    messageId: row.message_id,
    updatedAt: row.updated_at,
  };
}

function mapQueuedPrompt(row: QueuedPromptRow): QueuedPromptRecord {
  const parsedPaths = JSON.parse(row.local_image_paths_json) as unknown;
  const localImagePaths = Array.isArray(parsedPaths)
    ? parsedPaths.filter((value): value is string => typeof value === "string")
    : [];
  return {
    promptId: row.prompt_id,
    localSessionId: row.local_session_id,
    contextKey: row.context_key,
    text: row.prompt_text,
    displayPrompt: row.display_prompt ?? undefined,
    localImagePaths: localImagePaths.length > 0 ? localImagePaths : undefined,
    messageId: row.message_id ?? undefined,
    replyMessageId: row.reply_message_id ?? undefined,
    createdAt: row.created_at,
  };
}

function mapTurnAttempt(row: TurnAttemptRow): TurnAttemptRecord {
  const parsedPaths = JSON.parse(row.local_image_paths_json) as unknown;
  const localImagePaths = Array.isArray(parsedPaths)
    ? parsedPaths.filter((value): value is string => typeof value === "string")
    : [];
  return {
    attemptId: row.attempt_id,
    localSessionId: row.local_session_id,
    contextKey: row.context_key,
    promptText: row.prompt_text,
    localImagePaths: localImagePaths.length > 0 ? localImagePaths : undefined,
    messageId: row.message_id ?? undefined,
    replyMessageId: row.reply_message_id ?? undefined,
    pendingTurnId: row.pending_turn_id ?? undefined,
    turnId: row.turn_id ?? undefined,
    recoveredFromTurnId: row.recovered_from_turn_id ?? undefined,
    recoveryCount: row.recovery_count,
    retryCount: row.retry_count,
    submissionState: row.submission_state,
    executionGeneration: row.execution_generation,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function numberValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function isIncompleteTurnAttemptStatus(status: TurnAttemptStatus): boolean {
  return status === "accepted" || status === "running" || status === "recovering";
}
import { ProfileIdentityStore } from "../application/ProfileIdentity.js";
