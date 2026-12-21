import type { TurnPreviewJournal } from "../state/TurnPreviewJournal.js";
import { TASK_NOTIFICATION_ACTIVITY_PREFIX, type AgentEvent } from "../runtime/types.js";
import { appendSteerMessage as appendSteerMessageToState, createTurnViewState, compactTurnView, continueTurnView, reduceTurnEvent } from "../presentation/TurnStateReducer.js";
import type { TurnViewState } from "../presentation/turnViewTypes.js";
import { canApplyTurnEvent, isSettledTurnStatus, isTerminalTurnStatus } from "../presentation/turnStatus.js";
import type { MessageReplyTarget } from "./MessageRoute.js";
import { createId } from "../utils/id.js";

export interface TurnStateOptions {
  onError?: (error: unknown) => void;
  turnPreviewUrl?: (turnId: string) => string | undefined;
}

export interface TurnStateEntry {
  contextKey: string;
  state: TurnViewState;
  initializing: Promise<void>;
  localFirst?: boolean;
  continuing?: boolean;
  finalizing?: Promise<void>;
  lastFinalizedStatus?: TurnViewState["status"];
}

export interface TurnStateStore {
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
}

export class TurnStateService<TStore extends TurnStateStore = TurnStateStore> {
  private readonly sessionContexts = new Map<string, string>();
  private readonly sessionTitles = new Map<string, string>();
  private readonly sessionCwds = new Map<string, string>();
  private readonly sessionAgentLabels = new Map<string, string>();
  private readonly sessionModels = new Map<string, string>();
  private readonly sessionModelProviders = new Map<string, string>();
  private readonly sessionReasoningEfforts = new Map<string, string>();
  protected readonly entries = new Map<string, TurnStateEntry>();
  private readonly pendingEntries = new Map<string, TurnStateEntry>();
  private readonly dirty = new Map<string, { state: TurnViewState; contextKey?: string }>();
  private persistTimer?: NodeJS.Timeout;

  constructor(protected readonly store: TStore, protected readonly options: TurnStateOptions = {}) {}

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
    this.updatePresentation(pending, "critical");
  }

  updateSessionTitle(sessionId: string, taskTitle: string): void {
    this.sessionTitles.set(sessionId, taskTitle);
    for (const entry of this.entries.values()) {
      if (entry.state.sessionId !== sessionId || entry.state.taskTitle === taskTitle) continue;
      entry.state = { ...entry.state, taskTitle };
      this.persist(entry.state.turnId, sessionId, entry.state, entry.contextKey);
      this.updatePresentation(entry, "critical");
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
      if (existing.continuing) {
        existing.state = { ...existing.state, status: "running", error: undefined, completedAt: undefined, durationMs: undefined };
        this.persist(existing.state.turnId, sessionId, existing.state, existing.contextKey);
        this.updatePresentation(existing, "critical");
        this.restartPresentation(existing);
        if (!localFirst) await existing.initializing;
        return existing.state.turnId;
      }
      const images = localImagePaths === undefined ? existing.state.promptImagePaths : [...new Set(localImagePaths)];
      if ((prompt && existing.state.prompt !== prompt) || JSON.stringify(images) !== JSON.stringify(existing.state.promptImagePaths)
        || promptRequestId !== undefined && promptRequestId !== existing.state.promptRequestId) {
        existing.state = { ...existing.state, ...(prompt ? { prompt } : {}), ...(images ? { promptImagePaths: images } : {}),
          ...(promptRequestId ? { promptRequestId } : {}) };
        this.persist(existing.state.turnId, sessionId, existing.state, existing.contextKey);
        this.updatePresentation(existing, "critical");
      }
      if (!localFirst) await existing.initializing;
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
    const entry: TurnStateEntry = { contextKey, state, localFirst, initializing: Promise.resolve() };
    this.entries.set(state.turnId, entry);
    this.pendingEntries.set(sessionId, entry);
    this.persist(state.turnId, sessionId, state, contextKey);
    entry.initializing = this.initializePresentation(entry);
    if (localFirst) {
      entry.initializing = entry.initializing.catch(error => { this.options.onError?.(error); });
      return state.turnId;
    }
    try {
      await entry.initializing;
      return state.turnId;
    } catch (error) {
      this.stopPresentation(entry);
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
    if (!entry.continuing) this.stopPresentation(entry);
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
      void this.failPresentation(entry).catch(error => this.options.onError?.(error));
      return false;
    }
    return this.failPresentation(entry, replacementCard);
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
      this.stopPresentation(entry);
      this.entries.delete(turnId);
      if (this.pendingEntries.get(sessionId) === entry) this.pendingEntries.delete(sessionId);
    }
    await this.interruptPresentation(contextKey, state);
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
      const state = this.compactState(appendSteerMessageToState(initial, activityId, text, localImagePaths, startedAt));
      entry = { contextKey, state, localFirst: messageId?.startsWith("workspace:"), initializing: Promise.resolve() };
      this.entries.set(turnId, entry);
      this.persist(turnId, sessionId, state, contextKey);
      entry.initializing = this.initializePresentation(entry);
      if (entry.localFirst) {
        entry.initializing = entry.initializing.catch(error => { this.options.onError?.(error); });
        return;
      }
      await entry.initializing;
      return;
    }

    this.store.previews?.user(entry.state.previewTurnId ?? turnId, activityId, text, localImagePaths, startedAt);
    entry.state = this.compactState(appendSteerMessageToState(entry.state, activityId, text, localImagePaths, startedAt));
    this.persist(turnId, sessionId, entry.state, entry.contextKey);
    this.updatePresentation(entry, "critical");
    if (!entry.localFirst && !messageId?.startsWith("workspace:")) await entry.initializing;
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
      this.resetPresentation(entry);
      this.store.previews?.seed(entry.state);
      entry.state = { ...entry.state, status: "running", approval: undefined };
      this.pendingEntries.set(event.sessionId, entry);
      this.persist(event.turnId, event.sessionId, entry.state, entry.contextKey);
      await entry.initializing;
      await this.flushPresentation(entry);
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
        this.continuePresentation(pending, event.turnId);
        this.entries.delete(previous.turnId);
        this.pendingEntries.delete(event.sessionId);
        pending.state = state;
        pending.continuing = false;
        pending.lastFinalizedStatus = undefined;
        this.resetPresentation(pending);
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
          this.compactState(state),
          pending.contextKey,
        );
        this.pendingEntries.delete(event.sessionId);
        this.entries.delete(pendingTurnId);
        pending.state = this.compactState(state);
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
        entry.state = this.compactState(reduceTurnEvent(entry.state, event));
        this.persist(event.turnId, event.sessionId, entry.state, entry.contextKey, true);
      }
    }

    await entry.initializing;

    if (event.type === "turn_status_unknown" && entry.state.status === "unknown") {
      if (this.pendingEntries.get(event.sessionId) === entry) this.pendingEntries.delete(event.sessionId);
      entry.continuing = false;
      this.stopPresentation(entry);
      await this.flushPresentation(entry);
      await this.refreshPresentation(entry);
      return;
    }

    if (isTerminalEvent(event)) {
      if (this.pendingEntries.get(event.sessionId) === entry) this.pendingEntries.delete(event.sessionId);
      entry.continuing = false;
      this.stopPresentation(entry);
      if (entry.finalizing) await entry.finalizing;
      const terminalState = entry.state;
      if (entry.lastFinalizedStatus === terminalState.status) return;
      const finalizing = this.finalizePresentation(entry, terminalState);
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
    this.updatePresentation(entry, eventPriority(event));
  }

  async flushAll(): Promise<void> {
    this.store.previews?.flush(undefined, true);
    this.flushPersistence();
    await Promise.all(
      [...this.entries.values()].map(async (entry) => {
        await entry.initializing;
        await this.flushPresentation(entry);
      }),
    );
  }

  private compactState(state: TurnViewState): TurnViewState {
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

  private createEntry(event: AgentEvent): TurnStateEntry | undefined {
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
    const state = this.compactState(reduceTurnEvent(initial, event));
    const entry = { contextKey, state, initializing: Promise.resolve() } as TurnStateEntry;
    this.entries.set(event.turnId, entry);
    this.persist(event.turnId, event.sessionId, state, contextKey, true);
    this.flushPersistence();
    entry.initializing = this.initializePresentation(entry);
    return entry;
  }

  protected async initializePresentation(_entry: TurnStateEntry): Promise<void> {}
  protected updatePresentation(_entry: TurnStateEntry, _priority: "normal" | "critical"): void {}
  protected async flushPresentation(_entry: TurnStateEntry): Promise<void> {}
  protected restartPresentation(_entry: TurnStateEntry): void {}
  protected stopPresentation(_entry: TurnStateEntry): void {}
  protected resetPresentation(_entry: TurnStateEntry): void {}
  protected continuePresentation(_entry: TurnStateEntry, _turnId: string): void {}
  protected async finalizePresentation(_entry: TurnStateEntry, _state: TurnViewState): Promise<void> {}
  protected async refreshPresentation(_entry: TurnStateEntry): Promise<void> {}
  protected async interruptPresentation(_contextKey: string, _state: TurnViewState): Promise<void> {}
  protected async failPresentation(_entry: TurnStateEntry, _replacement?: Record<string, unknown>): Promise<boolean> { return false; }
  async showDetails(_contextKey: string, _turnId: string): Promise<void> {}
  async showActivityPage(_contextKey: string, _turnId: string, _page: number | "latest", _messageId?: string): Promise<void> {}
  async resumeDelivery(_sessionId: string, _contextKey: string, _turnId: string): Promise<void> {}
  getTurnPreviewUrl(turnId: string): string | undefined { return this.options.turnPreviewUrl?.(turnId); }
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
    if (event.type === "progress" && event.activityId === "subagents:" + event.turnId) return event;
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

function eventPriority(event: AgentEvent): "normal" | "critical" {
  if (
    event.type === "turn_started"
    || event.type === "model_queue_updated"
    || event.type === "approval_requested"
    || event.type === "approval_resolved"
    || event.type === "tool_started"
    || event.type === "context_compaction"
    || (event.type === "progress" && (event.severity === "warning"
      || event.activityId === "subagents:" + event.turnId
      || event.activityId?.startsWith(TASK_NOTIFICATION_ACTIVITY_PREFIX)))
  ) {
    return "critical";
  }
  return "normal";
}

function isTerminalEvent(event: AgentEvent): boolean {
  return event.type === "turn_completed" || event.type === "turn_cancelled" || event.type === "turn_failed";
}

export function isTurnViewState(value: unknown): value is TurnViewState {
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
