import type { TurnPreviewJournal } from "../state/TurnPreviewJournal.js";
import { TASK_NOTIFICATION_ACTIVITY_PREFIX, type AgentEvent } from "../runtime/types.js";
import {
  appendSteerMessage as appendSteerMessageToState,
  createTurnViewState,
  compactTurnView,
  continueTurnView,
  reduceTurnEvent,
} from "../presentation/TurnStateReducer.js";
import { splitMarkdown } from "../presentation/splitMarkdown.js";
import type { TurnViewState } from "../presentation/turnViewTypes.js";
import { canApplyTurnEvent, isSettledTurnStatus, isTerminalTurnStatus } from "../presentation/turnStatus.js";
import { isWorkspaceContextKey } from "../presentation/WorkspaceContext.js";
import { CardRenderer } from "./CardRenderer.js";
import { CardUpdateScheduler } from "./CardUpdateScheduler.js";
import { normalizeFeishuMarkdown, type LocalFileUrlResolver } from "./FeishuMarkdown.js";
import type { FeishuOutbound, MessageReplyTarget } from "./types.js";
import { isThreadContextKey } from "./contextKey.js";
import {
  FINAL_RESPONSE_BRANDING_BLOCK,
} from "./FinalResponseBranding.js";
import { createId } from "../utils/id.js";
import { createHash } from "node:crypto";

const THINKING_CARD_RUNNING_REACTION = "OnIt";
const THINKING_CARD_FAILED_REACTION = "ERROR";
const THINKING_CARD_CANCELLED_REACTION = "CrossMark";

interface TurnDeliveryRecord {
  progressMessageId?: string;
  finalDelivered: boolean;
  finalMessageIds: string[];
}

export interface TurnPresentationStore {
  provenance?: Pick<import("../state/ExecutionProvenanceStore.js").ExecutionProvenanceStore, "forTurn">;
  previews?: TurnPreviewJournal;
  saveTurnSnapshot(turnId: string, localSessionId: string, snapshot: unknown, contextKey?: string): void;
  promotePendingTurn(
    pendingTurnId: string,
    turnId: string,
    localSessionId: string,
    snapshot: unknown,
    contextKey?: string,
  ): void;
  getTurnSnapshot(turnId: string): unknown;
  getTurnRuntimeOrigin?(turnId: string): { agentName: string; remoteSessionId: string } | undefined;
  getTurnContextKey?(turnId: string): string | undefined;
  findLatestMessageIdForSession?(localSessionId: string, contextKey?: string): string | undefined;
  findLatestMessageIdForContext?(contextKey: string): string | undefined;
  saveTurnDelivery(turnId: string, patch: { progressMessageId?: string; lastCardHash?: string }): void;
  saveFinalDeliveryProgress(turnId: string, messageIds: string[]): void;
  markFinalDelivered(turnId: string, messageIds: string[]): void;
  getTurnDelivery(turnId: string): TurnDeliveryRecord | undefined;
}

export interface FeishuTurnPresenterOptions {
  normalIntervalMs?: number;
  criticalGapMs?: number;
  elapsedUpdateIntervalMs?: number;
  finalChunkLength?: number;
  onError?: (error: unknown) => void;
  finalRetryBackoffMs?: number[];
  localFileUrl?: LocalFileUrlResolver;
  turnPreviewUrl?: (turnId: string) => string | undefined;
  workspaceUrl?: (directory: string | undefined, sessionId: string) => string | undefined;
}

const MAX_FINAL_TABLES_PER_CARD = 5;
const DEFAULT_ELAPSED_UPDATE_INTERVAL_MS = 3_000;
const FINAL_RESPONSE_BRANDING_THRESHOLD = 600;

interface TurnEntry {
  contextKey: string;
  state: TurnViewState;
  historySnapshot?: TurnViewState;
  initializing: Promise<void>;
  messageId?: string;
  reactionId?: string;
  reactionEmoji?: string;
  scheduler?: CardUpdateScheduler<TurnViewState>;
  localFirst?: boolean;
  elapsedTimer?: ReturnType<typeof setInterval>;
  finalizing?: Promise<void>;
  lastFinalizedStatus?: TurnViewState["status"];
  continuing?: boolean;
}

export class FeishuTurnPresenter {
  private readonly sessionContexts = new Map<string, string>();
  private readonly sessionTitles = new Map<string, string>();
  private readonly sessionCwds = new Map<string, string>();
  private readonly sessionAgentLabels = new Map<string, string>();
  private readonly sessionModels = new Map<string, string>();
  private readonly sessionModelProviders = new Map<string, string>();
  private readonly sessionReasoningEfforts = new Map<string, string>();
  private readonly entries = new Map<string, TurnEntry>();
  private readonly pendingEntries = new Map<string, TurnEntry>();
  private readonly renderer: CardRenderer;
  private readonly dirty = new Map<string, { state: TurnViewState; contextKey?: string }>();
  private readonly taskNotificationDeliveries = new Map<string, Promise<void>>();
  private persistTimer?: NodeJS.Timeout;

  constructor(
    private readonly outbound: FeishuOutbound,
    private readonly store: TurnPresentationStore,
    renderer?: CardRenderer,
    private readonly options: FeishuTurnPresenterOptions = {},
  ) {
    this.renderer = renderer ?? new CardRenderer();
  }

  registerSession(
    sessionId: string,
    contextKey: string,
    taskTitle?: string,
    projectCwd?: string,
    agentLabel?: string,
    model?: string,
    modelProvider?: string,
    reasoningEffort?: string,
  ): void {
    this.sessionContexts.set(sessionId, contextKey);
    if (taskTitle) this.sessionTitles.set(sessionId, taskTitle);
    if (projectCwd) this.sessionCwds.set(sessionId, projectCwd);
    if (agentLabel) this.sessionAgentLabels.set(sessionId, agentLabel);
    this.updateSessionModel(sessionId, model, modelProvider, reasoningEffort);
  }

  updateSessionModel(sessionId: string, model?: string, modelProvider?: string, reasoningEffort?: string): void {
    if (model) this.sessionModels.set(sessionId, model);
    if (modelProvider) this.sessionModelProviders.set(sessionId, modelProvider);
    if (reasoningEffort) this.sessionReasoningEfforts.set(sessionId, reasoningEffort);
    else this.sessionReasoningEfforts.delete(sessionId);
    const pending = this.pendingEntries.get(sessionId);
    const nextModel = this.sessionModels.get(sessionId);
    const nextProvider = this.sessionModelProviders.get(sessionId);
    const nextEffort = this.sessionReasoningEfforts.get(sessionId);
    if (!pending || (pending.state.model === nextModel && pending.state.modelProvider === nextProvider
      && pending.state.reasoningEffort === nextEffort)) return;
    pending.state = { ...pending.state, model: nextModel, modelProvider: nextProvider, reasoningEffort: nextEffort };
    this.persist(pending.state.turnId, sessionId, pending.state, pending.contextKey);
    if (!pending.historySnapshot) pending.scheduler?.update(pending.state, "critical");
  }

  updateSessionTitle(sessionId: string, taskTitle: string): void {
    this.sessionTitles.set(sessionId, taskTitle);
    for (const entry of this.entries.values()) {
      if (entry.state.sessionId !== sessionId || entry.state.taskTitle === taskTitle) continue;
      entry.state = { ...entry.state, taskTitle };
      this.persist(entry.state.turnId, sessionId, entry.state, entry.contextKey);
      if (!entry.historySnapshot) entry.scheduler?.update(entry.state, "critical");
    }
  }

  unregisterSession(sessionId: string): void {
    this.sessionContexts.delete(sessionId);
    this.sessionTitles.delete(sessionId);
    this.sessionCwds.delete(sessionId);
    this.sessionAgentLabels.delete(sessionId);
    this.sessionModels.delete(sessionId);
    this.sessionModelProviders.delete(sessionId);
    this.sessionReasoningEfforts.delete(sessionId);
  }

  async startPendingTurn(
    sessionId: string,
    contextKey: string,
    taskTitle?: string,
    replyTarget?: MessageReplyTarget,
    prompt?: string,
    localImagePaths?: string[],
    promptRequestId?: string,
    localFirst?: boolean,
  ): Promise<string | undefined> {
    const existing = this.pendingEntries.get(sessionId);
    if (existing) {
      if (!localFirst) await existing.initializing;
      if (existing.continuing) {
        existing.state = { ...existing.state, status: "running", error: undefined, completedAt: undefined, durationMs: undefined };
        this.persist(existing.state.turnId, sessionId, existing.state, existing.contextKey);
        existing.scheduler?.update(existing.state, "critical");
        this.startElapsedUpdates(existing);
        return existing.state.turnId;
      }
      const images = localImagePaths === undefined ? existing.state.promptImagePaths : [...new Set(localImagePaths)];
      if ((prompt && existing.state.prompt !== prompt) || JSON.stringify(images) !== JSON.stringify(existing.state.promptImagePaths)
        || promptRequestId !== undefined && promptRequestId !== existing.state.promptRequestId) {
        existing.state = { ...existing.state, ...(prompt ? { prompt } : {}), ...(images ? { promptImagePaths: images } : {}),
          ...(promptRequestId ? { promptRequestId } : {}) };
        this.persist(existing.state.turnId, sessionId, existing.state, existing.contextKey);
        if (!existing.historySnapshot) existing.scheduler?.update(existing.state, "critical");
      }
      return existing.state.turnId;
    }
    this.sessionContexts.set(sessionId, contextKey);
    if (taskTitle) this.sessionTitles.set(sessionId, taskTitle);
    const state = createTurnViewState(
      sessionId,
      createId("pending"),
      Date.now(),
      taskTitle ?? this.sessionTitles.get(sessionId),
      replyTarget,
      this.sessionCwds.get(sessionId),
      prompt,
      this.sessionAgentLabels.get(sessionId),
      this.sessionModels.get(sessionId),
      localImagePaths,
      this.sessionModelProviders.get(sessionId),
      this.sessionReasoningEfforts.get(sessionId),
    );
    if (promptRequestId) state.promptRequestId = promptRequestId;
    const entry: TurnEntry = { contextKey, state, localFirst, initializing: Promise.resolve() };
    this.entries.set(state.turnId, entry);
    this.pendingEntries.set(sessionId, entry);
    this.persist(state.turnId, sessionId, state, contextKey);
    entry.initializing = this.initializeEntry(entry);
    if (localFirst) {
      entry.initializing = entry.initializing.catch(error => { this.options.onError?.(error); });
      return state.turnId;
    }
    try {
      await entry.initializing;
      return state.turnId;
    } catch (error) {
      this.stopElapsedUpdates(entry);
      if (this.pendingEntries.get(sessionId) === entry) this.pendingEntries.delete(sessionId);
      this.entries.delete(state.turnId);
      throw error;
    }
  }

  async failPendingTurn(
    sessionId: string,
    message: string,
    replacementCard?: Record<string, unknown>,
  ): Promise<boolean> {
    const entry = this.pendingEntries.get(sessionId);
    if (!entry) return false;
    if (!entry.continuing) this.pendingEntries.delete(sessionId);
    if (!entry.continuing) this.stopElapsedUpdates(entry);
    const completedAt = Date.now();
    entry.state = {
      ...entry.state,
      status: entry.continuing ? "running" : "failed",
      error: message,
      completedAt: entry.continuing ? undefined : completedAt,
      durationMs: entry.continuing ? undefined : Math.max(0, completedAt - entry.state.startedAt),
    };
    this.persist(entry.state.turnId, sessionId, entry.state, entry.contextKey);
    if (entry.localFirst && !replacementCard) {
      void this.presentPendingFailure(entry).catch(error => this.options.onError?.(error));
      return false;
    }
    return this.presentPendingFailure(entry, replacementCard);
  }

  private async presentPendingFailure(entry: TurnEntry, replacementCard?: Record<string, unknown>): Promise<boolean> {
    await entry.initializing;
    try {
      await entry.scheduler?.flush(entry.state);
    } catch (error) {
      this.options.onError?.(error);
      return false;
    }
    if (replacementCard && entry.messageId) {
      try {
        await this.outbound.updateInteractiveCard(entry.messageId, replacementCard);
      } catch (error) {
        this.options.onError?.(error);
        return false;
      }
    }
    await this.syncThinkingCardReaction(entry);
    return Boolean(replacementCard && entry.messageId);
  }

  async interruptTurnForRecovery(
    sessionId: string,
    contextKey: string,
    turnId: string,
    message: string,
  ): Promise<void> {
    const snapshot = this.store.getTurnSnapshot(turnId);
    if (!isTurnViewState(snapshot) || snapshot.sessionId !== sessionId || isTerminalTurnStatus(snapshot.status)) return;
    const completedAt = Date.now();
    const state: TurnViewState = {
      ...snapshot,
      status: "cancelled",
      statusMessage: message,
      activeTool: undefined,
      approval: undefined,
      completedAt,
      durationMs: Math.max(0, completedAt - snapshot.startedAt),
    };
    this.persist(turnId, sessionId, state, contextKey);
    const entry = this.entries.get(turnId);
    if (entry) {
      entry.state = state;
      this.stopElapsedUpdates(entry);
      this.entries.delete(turnId);
      if (this.pendingEntries.get(sessionId) === entry) this.pendingEntries.delete(sessionId);
    }
    const delivery = this.store.getTurnDelivery(turnId);
    if (!isWorkspaceContextKey(contextKey) && delivery?.progressMessageId) {
      await this.outbound.updateInteractiveCard(delivery.progressMessageId, this.renderTurn(state));
    }
  }

  async appendSteerMessage(
    sessionId: string,
    turnId: string,
    text: string,
    messageId?: string,
    localImagePaths?: string[],
  ): Promise<void> {
    const activityId = `steer:${messageId ?? createId("message")}`;
    const startedAt = Date.now();
    let entry = this.entries.get(turnId);
    const saved = entry?.state ?? this.store.getTurnSnapshot(turnId);
    if (isTurnViewState(saved) && saved.taskNotificationCard) return;
    if (!entry) {
      const contextKey = this.store.getTurnContextKey?.(turnId) ?? this.sessionContexts.get(sessionId);
      if (!contextKey) return;
      const initial = isTurnViewState(saved) && saved.sessionId === sessionId
        ? saved
        : {
            ...createTurnViewState(
              sessionId,
              turnId,
              Date.now(),
              this.sessionTitles.get(sessionId),
              undefined,
              this.sessionCwds.get(sessionId),
              undefined,
              this.sessionAgentLabels.get(sessionId),
              this.sessionModels.get(sessionId),
              undefined,
              this.sessionModelProviders.get(sessionId),
              this.sessionReasoningEfforts.get(sessionId),
            ),
            status: "running" as const,
          };
      this.store.previews?.seed(initial);
      this.store.previews?.user(initial.previewTurnId ?? turnId, activityId, text, localImagePaths, startedAt);
      const state = this.cardState(appendSteerMessageToState(initial, activityId, text, localImagePaths, startedAt));
      entry = { contextKey, state, localFirst: messageId?.startsWith("workspace:"), initializing: Promise.resolve() };
      this.entries.set(turnId, entry);
      this.persist(turnId, sessionId, state, contextKey);
      entry.initializing = this.initializeEntry(entry);
      if (entry.localFirst) {
        entry.initializing = entry.initializing.catch(error => { this.options.onError?.(error); });
        return;
      }
      await entry.initializing;
      return;
    }

    await entry.initializing;
    this.store.previews?.user(entry.state.previewTurnId ?? turnId, activityId, text, localImagePaths, startedAt);
    entry.state = this.cardState(appendSteerMessageToState(entry.state, activityId, text, localImagePaths, startedAt));
    this.persist(turnId, sessionId, entry.state, entry.contextKey);
    if (!entry.historySnapshot) entry.scheduler?.update(entry.state, "critical");
  }

  async onEvent(event: AgentEvent): Promise<void> {
    let existing = this.entries.get(event.turnId);
    const saved = existing?.state ?? this.store.getTurnSnapshot(event.turnId);
    if (isTurnViewState(saved)) {
      if (saved.sessionId !== event.sessionId || saved.continuedToTurnId) return;
      // Repeated terminal events may retry delivery, but must not rewrite the result.
      if (!canApplyTurnEvent(saved, event) && !(isTerminalEvent(event) && isTerminalTurnStatus(saved.status))) return;
    }
    let eventApplied = false;
    if (event.type === "turn_completed" && event.approvedPlan) {
      if (isTurnViewState(saved) && isSettledTurnStatus(saved.status)) return;
      const entry = existing ?? this.createEntry({ type: "progress", sessionId: event.sessionId,
        turnId: event.turnId, activityId: "plan-handoff", text: "方案已确认，继续执行" });
      if (!entry || entry.continuing) return;
      entry.continuing = true;
      entry.historySnapshot = undefined;
      this.store.previews?.seed(entry.state);
      entry.state = { ...entry.state, status: "running", approval: undefined };
      this.pendingEntries.set(event.sessionId, entry);
      this.persist(event.turnId, event.sessionId, entry.state, entry.contextKey);
      await entry.initializing;
      await entry.scheduler?.flush(entry.state);
      return;
    }
    if (!existing && !isTurnViewState(saved) && event.type === "turn_started") {
      const pending = this.pendingEntries.get(event.sessionId);
      if (pending?.continuing) {
        const previous = pending.state;
        const previewTurnId = previous.previewTurnId ?? previous.turnId;
        this.flushPersistence();
        const state = continueTurnView(previous, event.turnId, event.startedAt);
        this.store.previews?.handoff(previewTurnId, event.turnId, event.startedAt);
        this.store.saveTurnSnapshot(previous.turnId, event.sessionId, {
          ...previous, status: "completed", completedAt: event.startedAt,
          durationMs: Math.max(0, event.startedAt - previous.startedAt),
          finalResponse: "", continuedToTurnId: event.turnId, previewTurnId,
        }, pending.contextKey);
        if (pending.messageId) this.store.saveTurnDelivery(event.turnId, { progressMessageId: pending.messageId });
        this.entries.delete(previous.turnId);
        this.pendingEntries.delete(event.sessionId);
        pending.state = state;
        pending.continuing = false;
        pending.lastFinalizedStatus = undefined;
        pending.historySnapshot = undefined;
        this.entries.set(event.turnId, pending);
        this.persist(event.turnId, event.sessionId, state, pending.contextKey);
        existing = pending;
        eventApplied = true;
      } else if (pending) {
        const pendingTurnId = pending.state.turnId;
        const state = reduceTurnEvent(
          createTurnViewState(
            event.sessionId,
            event.turnId,
            event.startedAt,
            pending.state.taskTitle,
            pending.state.replyTarget,
            pending.state.projectCwd,
            pending.state.prompt,
            pending.state.agentLabel,
            pending.state.model,
            pending.state.promptImagePaths,
            pending.state.modelProvider,
            pending.state.reasoningEffort,
          ),
          event,
        );
        if (pending.state.promptRequestId) state.promptRequestId = pending.state.promptRequestId;
        this.flushPersistence();
        this.store.previews?.seed(state);
        this.store.previews?.event(event);
        this.store.previews?.flush(event.turnId, true);
        this.store.previews?.release(pendingTurnId);
        this.store.promotePendingTurn(
          pendingTurnId,
          event.turnId,
          event.sessionId,
          this.cardState(state),
          pending.contextKey,
        );
        this.pendingEntries.delete(event.sessionId);
        this.entries.delete(pendingTurnId);
        pending.state = this.cardState(state);
        this.entries.set(event.turnId, pending);
        existing = pending;
        eventApplied = true;
      }
    }
    const entry = existing ?? this.createEntry(event);
    if (!entry) return;

    if (existing && !eventApplied) {
      event = presentationEvent(event, entry.state);
      if (canApplyTurnEvent(entry.state, event)) {
        this.store.previews?.seed(entry.state);
        this.store.previews?.event(event, entry.state.previewTurnId);
        entry.state = this.cardState(reduceTurnEvent(entry.state, event));
        this.persist(event.turnId, event.sessionId, entry.state, entry.contextKey, true);
      }
    }

    await entry.initializing;
    if (!entry.scheduler && !entry.localFirst && !isWorkspaceContextKey(entry.contextKey)
      && !(event.type === "turn_completed" && entry.state.taskNotificationCard)) return;

    if (event.type === "turn_status_unknown" && entry.state.status === "unknown") {
      if (this.pendingEntries.get(event.sessionId) === entry) this.pendingEntries.delete(event.sessionId);
      entry.continuing = false;
      this.stopElapsedUpdates(entry);
      if (!entry.historySnapshot) await entry.scheduler?.flush(entry.state);
      await this.syncThinkingCardReaction(entry);
      return;
    }

    if (isTerminalEvent(event)) {
      if (this.pendingEntries.get(event.sessionId) === entry) this.pendingEntries.delete(event.sessionId);
      entry.continuing = false;
      this.stopElapsedUpdates(entry);
      if (entry.finalizing) await entry.finalizing;
      const terminalState = entry.state;
      if (entry.lastFinalizedStatus === terminalState.status) return;
      const finalizing = this.finalize(entry, terminalState);
      entry.finalizing = finalizing;
      try {
        await finalizing;
        entry.lastFinalizedStatus = terminalState.status;
      } finally {
        if (entry.finalizing === finalizing) entry.finalizing = undefined;
      }
      return;
    }

    if (event.type === "reasoning_delta" || event.type === "reasoning_completed") return;
    if (!entry.historySnapshot) entry.scheduler?.update(entry.state, eventPriority(event));
  }

  async showDetails(contextKey: string, turnId: string): Promise<void> {
    if (isWorkspaceContextKey(contextKey)) return;
    const saved = this.store.getTurnSnapshot(turnId);
    const snapshot = this.store.previews?.load(isTurnViewState(saved) ? saved.previewTurnId ?? turnId : turnId) ?? saved;
    if (!isTurnViewState(snapshot)) {
      await this.outbound.sendText(contextKey, "未找到这次执行的详情。可能已被清理。");
      return;
    }
    await this.outbound.sendInteractiveCard(contextKey, this.renderTurnDetails(snapshot));
  }

  async showActivityPage(
    contextKey: string,
    turnId: string,
    page: number | "latest",
    messageId?: string,
  ): Promise<void> {
    if (isWorkspaceContextKey(contextKey)) return;
    turnId = this.latestPresentationTurn(turnId, contextKey, messageId);
    const entry = this.entries.get(turnId);
    if (entry) await entry.initializing;
    const ownsProgressCard = entry
      && entry.contextKey === contextKey
      && (!messageId || !entry.messageId || messageId === entry.messageId);

    if (ownsProgressCard) {
      const targetMessageId = messageId ?? entry.messageId;
      if (page === "latest") {
        entry.historySnapshot = undefined;
        if (entry.scheduler) {
          entry.scheduler.invalidateRenderedCard();
          await entry.scheduler.flush(entry.state);
        } else if (targetMessageId) {
          await this.outbound.updateInteractiveCard(targetMessageId, this.renderTurn(entry.state));
        } else {
          await this.outbound.sendInteractiveCard(contextKey, this.renderTurn(entry.state));
        }
        return;
      }

      if (!entry.historySnapshot) {
        entry.historySnapshot = this.store.previews?.load(entry.state.previewTurnId ?? turnId) ?? entry.state;
        await entry.scheduler?.flush();
      }
      const card = this.renderActivityHistory(entry.historySnapshot, page);
      if (targetMessageId) await this.outbound.updateInteractiveCard(targetMessageId, card);
      else await this.outbound.sendInteractiveCard(contextKey, card);
      return;
    }

    const saved = this.store.getTurnSnapshot(turnId);
    const snapshot = this.store.previews?.load(isTurnViewState(saved) ? saved.previewTurnId ?? turnId : turnId) ?? saved;
    if (!isTurnViewState(snapshot)) throw new Error("未找到这次执行的活动历史。");
    const card = page === "latest"
      ? this.renderTurn(snapshot)
      : this.renderActivityHistory(snapshot, page);
    if (messageId) await this.outbound.updateInteractiveCard(messageId, card);
    else await this.outbound.sendInteractiveCard(contextKey, card);
  }

  async resumeDelivery(_sessionId: string, contextKey: string, turnId: string): Promise<void> {
    const originalContext = this.store.getTurnContextKey?.(turnId);
    if (isWorkspaceContextKey(contextKey) || (originalContext && originalContext !== contextKey)) return;
    const delivery = this.store.getTurnDelivery(turnId);
    if (delivery?.finalDelivered) return;
    const snapshot = this.store.getTurnSnapshot(turnId);
    if (!isTurnViewState(snapshot) || snapshot.status !== "completed") return;
    const entry = snapshot.taskNotificationCard ? this.entries.get(turnId) : undefined;
    if (entry) await entry.initializing;
    await this.deliverFinal(contextKey, snapshot, entry?.scheduler);
  }

  async flushAll(): Promise<void> {
    this.store.previews?.flush(undefined, true);
    this.flushPersistence();
    await Promise.all(
      [...this.entries.values()].map(async (entry) => {
        await entry.initializing;
        if (!entry.historySnapshot) await entry.scheduler?.flush();
      }),
    );
  }

  private cardState(state: TurnViewState): TurnViewState {
    return this.store.previews ? { ...compactTurnView(state), toolStatuses: state.toolStatuses } : state;
  }

  private persist(turnId: string, sessionId: string, state: TurnViewState, contextKey?: string, event = false): void {
    if (!this.store.previews) { this.store.saveTurnSnapshot(turnId, sessionId, state, contextKey); return; }
    if (!event || isSettledTurnStatus(state.status)) this.store.previews.state(state);
    const compact = compactTurnView(state);
    this.dirty.set(turnId, { state: compact, contextKey });
    if (!event || isSettledTurnStatus(state.status) || state.status === "waiting_for_approval") {
      this.store.previews.flush(state.previewTurnId ?? turnId, true);
      this.flushPersistence();
      if (isSettledTurnStatus(state.status)) this.store.previews.release(state.previewTurnId ?? turnId);
    } else if (!this.persistTimer) {
      this.persistTimer = setTimeout(() => {
        try { this.flushPersistence(); } catch (error) { this.options.onError?.(error); }
      }, 750);
      this.persistTimer.unref();
    }
  }

  private flushPersistence(): void {
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = undefined;
    this.store.previews?.flush();
    for (const [id, { state, contextKey }] of this.dirty) {
      this.store.saveTurnSnapshot(id, state.sessionId, state, contextKey);
      this.dirty.delete(id);
    }
  }

  private createEntry(event: AgentEvent): TurnEntry | undefined {
    const saved = this.store.getTurnSnapshot(event.turnId);
    const contextKey = this.store.getTurnContextKey?.(event.turnId) ?? this.sessionContexts.get(event.sessionId);
    if (!contextKey) return undefined;
    const startedAt = event.type === "turn_started" ? event.startedAt : Date.now();
    const initial = isTurnViewState(saved) && saved.sessionId === event.sessionId
      ? saved
      : createTurnViewState(
          event.sessionId,
          event.turnId,
          startedAt,
          this.sessionTitles.get(event.sessionId),
          undefined,
          this.sessionCwds.get(event.sessionId),
          undefined,
          this.sessionAgentLabels.get(event.sessionId),
          this.sessionModels.get(event.sessionId),
          undefined,
          this.sessionModelProviders.get(event.sessionId),
          this.sessionReasoningEfforts.get(event.sessionId),
        );
    this.store.previews?.seed(initial);
    event = presentationEvent(event, initial);
    if (canApplyTurnEvent(initial, event)) this.store.previews?.event(event, initial.previewTurnId);
    const state = this.cardState(reduceTurnEvent(initial, event));
    const entry = { contextKey, state, initializing: Promise.resolve() } as TurnEntry;
    this.entries.set(event.turnId, entry);
    this.persist(event.turnId, event.sessionId, state, contextKey, true);
    this.flushPersistence();
    entry.initializing = this.initializeEntry(entry);
    return entry;
  }

  private async initializeEntry(entry: TurnEntry): Promise<void> {
    if (isWorkspaceContextKey(entry.contextKey)) return;
    const sentState = entry.state;
    const card = this.renderTurn(sentState);
    const delivery = this.store.getTurnDelivery(sentState.turnId);
    const persistedMessageId = delivery?.progressMessageId;
    if (delivery?.finalDelivered && !persistedMessageId) return;
    let messageId = persistedMessageId;
    if (messageId) {
      await this.outbound.updateInteractiveCard(messageId, card);
    } else {
      const replyTarget = this.turnReplyTarget(entry.contextKey, sentState);
      if (replyTarget && !this.outbound.replyInteractiveCard) throw new Error("当前消息通道不支持在话题中发送卡片。");
      messageId = replyTarget && this.outbound.replyInteractiveCard
        ? await this.outbound.replyInteractiveCard(
            entry.contextKey,
            replyTarget,
            card,
            progressMessageKey(sentState.turnId),
          )
        : sentState.taskNotificationCard
          ? await this.outbound.sendInteractiveCard(entry.contextKey, card, progressMessageKey(sentState.turnId))
          : await this.outbound.sendInteractiveCard(entry.contextKey, card);
    }
    entry.messageId = messageId;
    if (!messageId) return;
    this.store.saveTurnDelivery(entry.state.turnId, { progressMessageId: messageId });
    entry.scheduler = new CardUpdateScheduler<TurnViewState>({
      render: (state) => this.renderTurn(state),
      write: (card) => this.outbound.updateInteractiveCard(messageId, card),
      normalIntervalMs: this.options.normalIntervalMs,
      criticalGapMs: this.options.criticalGapMs,
      onError: this.options.onError,
    });
    entry.scheduler.seed(sentState);
    this.startElapsedUpdates(entry);
    if (entry.state !== sentState) entry.scheduler.update(entry.state, "critical");
    await this.syncThinkingCardReaction(entry);
  }

  private turnReplyTarget(contextKey: string, state: TurnViewState): MessageReplyTarget | undefined {
    if (state.replyTarget) return state.replyTarget;
    if (!isThreadContextKey(contextKey)) return undefined;
    const messageId = this.store.findLatestMessageIdForSession?.(state.sessionId, contextKey)
      ?? this.store.findLatestMessageIdForContext?.(contextKey);
    if (!messageId) throw new Error("无法确定当前话题的回复位置，未向群正文发送。");
    return { messageId, replyInThread: true };
  }

  private renderTurn(state: TurnViewState): Record<string, unknown> {
    const previewUrl = this.turnPreviewUrl(state);
    const workspaceUrl = this.options.workspaceUrl?.(state.projectCwd, state.sessionId);
    if (state.taskNotificationCard) {
      const [answer, ...remaining] = this.taskNotificationAnswer(state);
      return this.renderer.renderTaskNotification(state, previewUrl, answer, remaining.length > 0, workspaceUrl);
    }
    return this.renderer.renderTurn(normalizeTurnCardMarkdown(state, this.options.localFileUrl), previewUrl, workspaceUrl);
  }

  private taskNotificationAnswer(state: TurnViewState): string[] {
    const answer = state.status === "completed" && state.finalResponse?.trim();
    if (!answer) return [];
    return splitMarkdown(normalizeFeishuMarkdown(answer, state.projectCwd, this.options.localFileUrl),
      this.options.finalChunkLength ?? 4_000, MAX_FINAL_TABLES_PER_CARD);
  }

  private renderTurnDetails(state: TurnViewState): Record<string, unknown> {
    return this.renderer.renderTurnDetails(
      normalizeTurnCardMarkdown(state, this.options.localFileUrl),
      this.turnPreviewUrl(state),
      this.store.provenance?.forTurn(state.turnId, state.sessionId),
    );
  }

  private renderActivityHistory(state: TurnViewState, page: number): Record<string, unknown> {
    return this.renderer.renderActivityHistory(
      normalizeTurnCardMarkdown(state, this.options.localFileUrl),
      page,
    );
  }

  getTurnPreviewUrl(turnId: string): string | undefined {
    if (turnId.startsWith("pending_") || !this.options.turnPreviewUrl) return undefined;
    const state = this.entries.get(turnId)?.state ?? this.store.getTurnSnapshot(turnId);
    if (isTurnViewState(state) && state.turnId === turnId) return this.turnPreviewUrl(state);
    return this.store.previews?.has(turnId) || this.store.getTurnRuntimeOrigin?.(turnId)
      ? this.options.turnPreviewUrl(turnId) : undefined;
  }

  private turnPreviewUrl(state: TurnViewState): string | undefined {
    return state.turnId.startsWith("pending_")
      ? undefined
      : this.options.turnPreviewUrl?.(state.previewTurnId ?? state.turnId);
  }

  private latestPresentationTurn(turnId: string, contextKey: string, messageId?: string): string {
    const seen = new Set<string>();
    while (!seen.has(turnId)) {
      seen.add(turnId);
      const saved = this.store.getTurnSnapshot(turnId);
      if (!isTurnViewState(saved) || !saved.continuedToTurnId) break;
      const next = saved.continuedToTurnId;
      if (this.store.getTurnContextKey?.(next) !== contextKey
        || (messageId && this.store.getTurnDelivery(next)?.progressMessageId !== messageId)) break;
      turnId = next;
    }
    return turnId;
  }

  private startElapsedUpdates(entry: TurnEntry): void {
    if (entry.elapsedTimer || isSettledTurnStatus(entry.state.status)) return;
    const intervalMs = Math.max(1, this.options.elapsedUpdateIntervalMs ?? DEFAULT_ELAPSED_UPDATE_INTERVAL_MS);
    entry.elapsedTimer = setInterval(() => {
      if (isSettledTurnStatus(entry.state.status)) {
        this.stopElapsedUpdates(entry);
        return;
      }
      if (!entry.historySnapshot) entry.scheduler?.update(entry.state);
    }, intervalMs);
    entry.elapsedTimer.unref?.();
  }

  private stopElapsedUpdates(entry: TurnEntry): void {
    if (!entry.elapsedTimer) return;
    clearInterval(entry.elapsedTimer);
    entry.elapsedTimer = undefined;
  }

  private async finalize(entry: TurnEntry, state: TurnViewState): Promise<void> {
    if (state.status === "completed" && state.taskNotificationCard) {
      if (entry.historySnapshot) entry.scheduler?.invalidateRenderedCard();
      entry.historySnapshot = undefined;
      await this.deliverFinal(entry.contextKey, state, entry.scheduler);
      await this.syncThinkingCardReaction(entry);
      return;
    }
    let terminalCardError: unknown;
    if (!entry.historySnapshot) {
      try {
        await entry.scheduler?.flush(state);
      } catch (error) {
        this.options.onError?.(error);
        terminalCardError = error;
      }
    }
    if (state.status === "completed" && state.finalResponse) {
      await this.deliverFinal(entry.contextKey, state);
    }
    if (terminalCardError) throw terminalCardError;
    await this.syncThinkingCardReaction(entry);
  }

  private async syncThinkingCardReaction(entry: TurnEntry): Promise<void> {
    const messageId = entry.messageId;
    if (!messageId) return;
    const desiredEmoji = thinkingCardReactionForStatus(entry.state.status);
    if (desiredEmoji === entry.reactionEmoji) return;

    if (!desiredEmoji) {
      if (!entry.reactionId || !this.outbound.deleteReaction) return;
      try {
        await this.outbound.deleteReaction(messageId, entry.reactionId);
        entry.reactionId = undefined;
        entry.reactionEmoji = undefined;
      } catch (error) {
        this.options.onError?.(error);
      }
      return;
    }

    if (!this.outbound.addReaction) return;
    try {
      const replacementId = await this.outbound.addReaction(messageId, desiredEmoji);
      if (!replacementId) return;
      const previousId = entry.reactionId;
      entry.reactionId = replacementId;
      entry.reactionEmoji = desiredEmoji;
      if (previousId && this.outbound.deleteReaction) {
        try {
          await this.outbound.deleteReaction(messageId, previousId);
        } catch (error) {
          this.options.onError?.(error);
        }
      }
    } catch (error) {
      this.options.onError?.(error);
    }
  }

  private async deliverFinal(
    contextKey: string,
    state: TurnViewState,
    scheduler?: CardUpdateScheduler<TurnViewState>,
  ): Promise<void> {
    if (isWorkspaceContextKey(contextKey)) return;
    const delivery = this.store.getTurnDelivery(state.turnId);
    if (delivery?.finalDelivered) return;
    if (state.taskNotificationCard) {
      let pending = this.taskNotificationDeliveries.get(state.turnId);
      if (!pending) {
        pending = this.deliverTaskNotification(contextKey, state, delivery, scheduler)
          .finally(() => this.taskNotificationDeliveries.delete(state.turnId));
        this.taskNotificationDeliveries.set(state.turnId, pending);
      }
      await pending;
      return;
    }
    if (!state.finalResponse) return;
    const chunks = brandedFinalChunks(
      normalizeFeishuMarkdown(state.finalResponse, state.projectCwd, this.options.localFileUrl),
      this.options.finalChunkLength ?? 4_000,
    );
    await this.deliverFinalChunks(contextKey, state, chunks, delivery);
  }

  private async deliverTaskNotification(
    contextKey: string,
    state: TurnViewState,
    delivery?: TurnDeliveryRecord,
    scheduler?: CardUpdateScheduler<TurnViewState>,
  ): Promise<void> {
    if (scheduler) {
      await scheduler.flush(state);
    } else {
      const card = this.renderTurn(state);
      if (delivery?.progressMessageId) {
        await this.outbound.updateInteractiveCard(delivery.progressMessageId, card);
      } else {
        const key = progressMessageKey(state.turnId);
        const replyTarget = this.turnReplyTarget(contextKey, state);
        if (replyTarget && !this.outbound.replyInteractiveCard) throw new Error("当前消息通道不支持在话题中发送卡片。");
        const messageId = replyTarget && this.outbound.replyInteractiveCard
          ? await this.outbound.replyInteractiveCard(contextKey, replyTarget, card, key)
          : await this.outbound.sendInteractiveCard(contextKey, card, key);
        if (!messageId) throw new Error("后台任务通知卡片未返回消息 ID。");
        this.store.saveTurnDelivery(state.turnId, { progressMessageId: messageId });
      }
    }
    // The card serves as the final delivery. Only spill oversized replies when Preview is unavailable.
    const remaining = this.turnPreviewUrl(state) ? [] : this.taskNotificationAnswer(state).slice(1);
    await this.deliverFinalChunks(contextKey, state, remaining, delivery);
  }

  private async deliverFinalChunks(
    contextKey: string,
    state: TurnViewState,
    chunks: string[],
    delivery?: TurnDeliveryRecord,
  ): Promise<void> {
    const messageIds = [...(delivery?.finalMessageIds ?? [])];
    for (let index = messageIds.length; index < chunks.length; index += 1) {
      const chunk = chunks[index];
      if (chunk === undefined) continue;
      const messageId = await this.sendFinalChunk(
        contextKey,
        this.turnReplyTarget(contextKey, state),
        chunk,
        finalMessageKey(state.turnId, index),
      );
      messageIds.push(messageId ?? `delivered-chunk-${index}`);
      this.store.saveFinalDeliveryProgress(state.turnId, messageIds);
    }
    this.store.markFinalDelivered(state.turnId, messageIds);
  }

  private async sendFinalChunk(
    contextKey: string,
    replyTarget: MessageReplyTarget | undefined,
    chunk: string,
    idempotencyKey: string,
  ): Promise<string | undefined> {
    if (replyTarget && !this.outbound.replyMarkdown) throw new Error("当前消息通道不支持在话题中发送回答。");
    const backoffs = this.options.finalRetryBackoffMs ?? [2_000, 4_000, 8_000];
    for (let attempt = 0; ; attempt += 1) {
      try {
        if (replyTarget && this.outbound.replyMarkdown) {
          return await this.outbound.replyMarkdown(contextKey, replyTarget, chunk, idempotencyKey);
        }
        return await this.outbound.sendMarkdown(contextKey, chunk, idempotencyKey);
      } catch (error) {
        if (!isRetryableError(error) || attempt >= backoffs.length) throw error;
        await delay(backoffs[attempt] ?? 8_000);
      }
    }
  }
}

function presentationEvent(event: AgentEvent, state: TurnViewState): AgentEvent {
  if (event.type === "turn_started" && state.segmentStartedAt !== undefined) return { ...event, startedAt: state.startedAt };
  if (event.type === "turn_completed" && event.durationMs !== undefined && state.segmentStartedAt !== undefined) {
    return { ...event, durationMs: Math.max(0, state.segmentStartedAt - state.startedAt) + event.durationMs };
  }
  if (state.continuedFromTurnId) {
    // Tool/item IDs are only required to be unique within one runtime Turn.
    const scoped = (id: string) => event.turnId + ":" + id;
    if (event.type === "tool_started" || event.type === "tool_updated") return { ...event, tool: { ...event.tool, id: scoped(event.tool.id) } };
    if (event.type === "tool_output_delta") return { ...event, toolId: scoped(event.toolId) };
    if (event.type === "reasoning_delta" || event.type === "reasoning_completed") return { ...event, itemId: scoped(event.itemId) };
    if (event.type === "progress") return { ...event,
      activityId: (event.activityId?.startsWith("commentary:") ? "commentary:" : "") + scoped(event.activityId ?? "progress"),
      ...(event.reasoning ? { reasoning: { ...event.reasoning, itemId: scoped(event.reasoning.itemId) } } : {}) };
    if (event.type === "agent_text_delta" && event.replacesActivityId) return {
      ...event, replacesActivityId: "commentary:" + scoped(event.replacesActivityId),
    };
    if (event.type === "context_compaction" && event.compactionId) return { ...event, compactionId: scoped(event.compactionId) };
  }
  return event;
}

function normalizeTurnCardMarkdown(
  state: TurnViewState,
  localFileUrl: LocalFileUrlResolver | undefined,
): TurnViewState {
  if (!localFileUrl) return state;
  const normalize = (value: string): string => normalizeFeishuMarkdown(value, state.projectCwd, localFileUrl);
  return {
    ...state,
    assistantText: normalize(state.assistantText),
    ...(state.progressText !== undefined ? { progressText: normalize(state.progressText) } : {}),
    plan: state.plan.map((step) => ({ ...step, text: normalize(step.text) })),
    activities: state.activities.map((activity) => activity.kind === "tool"
      ? activity
      : { ...activity, text: normalize(activity.text) }),
  };
}

function brandedFinalChunks(response: string, maxLength: number): string[] {
  const chunks = splitMarkdown(response, maxLength, MAX_FINAL_TABLES_PER_CARD);
  if (chunks.length <= 1 && response.length <= FINAL_RESPONSE_BRANDING_THRESHOLD) return chunks;

  const last = chunks.pop();
  if (last === undefined) return chunks;
  const reservedLength = FINAL_RESPONSE_BRANDING_BLOCK.length + 2;
  const brandedContentLimit = maxLength - reservedLength;
  if (brandedContentLimit < 32) return [...chunks, last, FINAL_RESPONSE_BRANDING_BLOCK];

  const lastParts = splitMarkdown(last, brandedContentLimit, MAX_FINAL_TABLES_PER_CARD);
  const lastContent = lastParts.pop();
  if (lastContent === undefined || lastContent.length > brandedContentLimit) {
    return [...chunks, ...lastParts, lastContent ?? last, FINAL_RESPONSE_BRANDING_BLOCK];
  }
  const separator = lastContent.endsWith("\n\n") ? "" : lastContent.endsWith("\n") ? "\n" : "\n\n";
  return [...chunks, ...lastParts, `${lastContent}${separator}${FINAL_RESPONSE_BRANDING_BLOCK}`];
}

function eventPriority(event: AgentEvent): "normal" | "critical" {
  if (
    event.type === "turn_started"
    || event.type === "model_queue_updated"
    || event.type === "approval_requested"
    || event.type === "approval_resolved"
    || event.type === "tool_started"
    || event.type === "context_compaction"
    || (event.type === "progress" && (event.severity === "warning"
      || event.activityId?.startsWith(TASK_NOTIFICATION_ACTIVITY_PREFIX)))
  ) {
    return "critical";
  }
  return "normal";
}

function isTerminalEvent(event: AgentEvent): boolean {
  return event.type === "turn_completed" || event.type === "turn_cancelled" || event.type === "turn_failed";
}

function thinkingCardReactionForStatus(status: TurnViewState["status"]): string | undefined {
  if (status === "completed" || status === "unknown") return undefined;
  if (status === "failed") return THINKING_CARD_FAILED_REACTION;
  if (status === "cancelled") return THINKING_CARD_CANCELLED_REACTION;
  return THINKING_CARD_RUNNING_REACTION;
}

function isTurnViewState(value: unknown): value is TurnViewState {
  if (typeof value !== "object" || value === null) return false;
  const state = value as Partial<TurnViewState>;
  return (
    typeof state.sessionId === "string" &&
    typeof state.turnId === "string" &&
    typeof state.status === "string" &&
    typeof state.startedAt === "number" &&
    Array.isArray(state.plan) &&
    Array.isArray(state.completedTools) &&
    Array.isArray(state.failedTools) &&
    Array.isArray(state.fileSummary)
  );
}

function isRetryableError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (("isRetryable" in error && error.isRetryable === true) || ("isRateLimit" in error && error.isRateLimit === true))
  );
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function finalMessageKey(turnId: string, index: number): string {
  const digest = createHash("sha256").update(`${turnId}:${index}`).digest("hex").slice(0, 32);
  return `codex-final-${digest}`;
}

function progressMessageKey(turnId: string): string {
  const digest = createHash("sha256").update(`progress:${turnId}`).digest("hex").slice(0, 32);
  return `codex-progress-${digest}`;
}
