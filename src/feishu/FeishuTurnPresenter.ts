import type { TurnPreviewJournal } from "../state/TurnPreviewJournal.js";
import { splitMarkdown } from "../presentation/splitMarkdown.js";
import type { TurnViewState } from "../presentation/turnViewTypes.js";
import { isSettledTurnStatus } from "../presentation/turnStatus.js";
import { isWorkspaceContextKey } from "../presentation/WorkspaceContext.js";
import { CardRenderer } from "./CardRenderer.js";
import { CardUpdateScheduler } from "./CardUpdateScheduler.js";
import { normalizeFeishuMarkdown, type LocalFileUrlResolver } from "./FeishuMarkdown.js";
import type { FeishuOutbound, MessageReplyTarget } from "./types.js";
import { isThreadContextKey } from "./contextKey.js";
import {
  FINAL_RESPONSE_BRANDING_BLOCK,
} from "./FinalResponseBranding.js";
import { createHash } from "node:crypto";

import { TurnStateService, isTurnViewState, type TurnStateEntry } from "../application/TurnStateService.js";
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

interface FeishuDelivery {
  historySnapshot?: TurnViewState;
  messageId?: string;
  reactionId?: string;
  reactionEmoji?: string;
  scheduler?: CardUpdateScheduler<TurnViewState>;
  elapsedTimer?: ReturnType<typeof setInterval>;
}

export class FeishuTurnPresenter extends TurnStateService<TurnPresentationStore> {
  private readonly deliveries = new WeakMap<TurnStateEntry, FeishuDelivery>();
  private readonly taskNotificationDeliveries = new Map<string, Promise<void>>();
  private readonly renderer: CardRenderer;
  constructor(private readonly outbound: FeishuOutbound, store: TurnPresentationStore, renderer?: CardRenderer,
    protected override readonly options: FeishuTurnPresenterOptions = {}) {
    super(store, options);
    this.renderer = renderer ?? new CardRenderer();
  }

  private delivery(entry: TurnStateEntry): FeishuDelivery {
    let value = this.deliveries.get(entry);
    if (!value) { value = {}; this.deliveries.set(entry, value); }
    return value;
  }

  protected override updatePresentation(entry: TurnStateEntry, priority: "normal" | "critical"): void {
    const delivery = this.delivery(entry);
    if (!delivery.historySnapshot) delivery.scheduler?.update(entry.state, priority);
  }
  protected override async flushPresentation(entry: TurnStateEntry): Promise<void> {
    const delivery = this.delivery(entry);
    if (!delivery.historySnapshot) await delivery.scheduler?.flush(entry.state);
  }
  protected override resetPresentation(entry: TurnStateEntry): void { this.delivery(entry).historySnapshot = undefined; }
  protected override continuePresentation(entry: TurnStateEntry, turnId: string): void {
    const messageId = this.delivery(entry).messageId;
    if (messageId) this.store.saveTurnDelivery(turnId, { progressMessageId: messageId });
  }
  protected override async interruptPresentation(contextKey: string, state: TurnViewState): Promise<void> {
    const delivery = this.store.getTurnDelivery(state.turnId);
    if (!isWorkspaceContextKey(contextKey) && delivery?.progressMessageId)
      await this.outbound.updateInteractiveCard(delivery.progressMessageId, this.renderTurn(state));
  }

  protected override async failPresentation(entry: TurnStateEntry, replacementCard?: Record<string, unknown>): Promise<boolean> {
    const presentation = this.delivery(entry);
    await entry.initializing;
    try {
      await presentation.scheduler?.flush(entry.state);
    } catch (error) {
      this.options.onError?.(error);
      return false;
    }
    if (replacementCard && presentation.messageId) {
      try {
        await this.outbound.updateInteractiveCard(presentation.messageId, replacementCard);
      } catch (error) {
        this.options.onError?.(error);
        return false;
      }
    }
    await this.refreshPresentation(entry);
    return Boolean(replacementCard && presentation.messageId);
  }

  override async showDetails(contextKey: string, turnId: string): Promise<void> {
    if (isWorkspaceContextKey(contextKey)) return;
    const saved = this.store.getTurnSnapshot(turnId);
    const snapshot = this.store.previews?.load(isTurnViewState(saved) ? saved.previewTurnId ?? turnId : turnId) ?? saved;
    if (!isTurnViewState(snapshot)) {
      await this.outbound.sendText(contextKey, "未找到这次执行的详情。可能已被清理。");
      return;
    }
    await this.outbound.sendInteractiveCard(contextKey, this.renderTurnDetails(snapshot));
  }

  override async showActivityPage(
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
      && (!messageId || !this.delivery(entry).messageId || messageId === this.delivery(entry).messageId);

    if (ownsProgressCard) {
      const presentation = this.delivery(entry);
        const targetMessageId = messageId ?? presentation.messageId;
      if (page === "latest") {
        presentation.historySnapshot = undefined;
        if (presentation.scheduler) {
          presentation.scheduler.invalidateRenderedCard();
          await presentation.scheduler.flush(entry.state);
        } else if (targetMessageId) {
          await this.outbound.updateInteractiveCard(targetMessageId, this.renderTurn(entry.state));
        } else {
          await this.outbound.sendInteractiveCard(contextKey, this.renderTurn(entry.state));
        }
        return;
      }

      if (!presentation.historySnapshot) {
        presentation.historySnapshot = this.store.previews?.load(entry.state.previewTurnId ?? turnId) ?? entry.state;
        await presentation.scheduler?.flush();
      }
      const card = this.renderActivityHistory(presentation.historySnapshot, page);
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

  override async resumeDelivery(_sessionId: string, contextKey: string, turnId: string): Promise<void> {
    const originalContext = this.store.getTurnContextKey?.(turnId);
    if (isWorkspaceContextKey(contextKey) || (originalContext && originalContext !== contextKey)) return;
    const delivery = this.store.getTurnDelivery(turnId);
    if (delivery?.finalDelivered) return;
    const snapshot = this.store.getTurnSnapshot(turnId);
    if (!isTurnViewState(snapshot) || snapshot.status !== "completed") return;
    const entry = snapshot.taskNotificationCard ? this.entries.get(turnId) : undefined;
    if (entry) await entry.initializing;
    await this.deliverFinal(contextKey, snapshot, (entry ? this.delivery(entry).scheduler : undefined));
  }

  protected override async initializePresentation(entry: TurnStateEntry): Promise<void> {
    const presentation = this.delivery(entry);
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
    presentation.messageId = messageId;
    if (!messageId) return;
    this.store.saveTurnDelivery(entry.state.turnId, { progressMessageId: messageId });
    presentation.scheduler = new CardUpdateScheduler<TurnViewState>({
      render: (state) => this.renderTurn(state),
      write: (card) => this.outbound.updateInteractiveCard(messageId, card),
      normalIntervalMs: this.options.normalIntervalMs,
      criticalGapMs: this.options.criticalGapMs,
      onError: this.options.onError,
    });
    presentation.scheduler.seed(sentState);
    this.restartPresentation(entry);
    if (entry.state !== sentState) presentation.scheduler.update(entry.state, "critical");
    await this.refreshPresentation(entry);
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

  override getTurnPreviewUrl(turnId: string): string | undefined {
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

  protected override restartPresentation(entry: TurnStateEntry): void {
    const presentation = this.delivery(entry);
    if (presentation.elapsedTimer || isSettledTurnStatus(entry.state.status)) return;
    const intervalMs = Math.max(1, this.options.elapsedUpdateIntervalMs ?? DEFAULT_ELAPSED_UPDATE_INTERVAL_MS);
    presentation.elapsedTimer = setInterval(() => {
      if (isSettledTurnStatus(entry.state.status)) {
        this.stopPresentation(entry);
        return;
      }
      if (!presentation.historySnapshot) presentation.scheduler?.update(entry.state);
    }, intervalMs);
    presentation.elapsedTimer.unref?.();
  }

  protected override stopPresentation(entry: TurnStateEntry): void {
    const presentation = this.delivery(entry);
    if (!presentation.elapsedTimer) return;
    clearInterval(presentation.elapsedTimer);
    presentation.elapsedTimer = undefined;
  }

  protected override async finalizePresentation(entry: TurnStateEntry, state: TurnViewState): Promise<void> {
    try {
      await this.finalizeCardAndAnswer(entry, state);
    } finally {
      // Execution has ended even when card or answer delivery fails.
      await this.refreshPresentation(entry);
    }
  }

  private async finalizeCardAndAnswer(entry: TurnStateEntry, state: TurnViewState): Promise<void> {
    const presentation = this.delivery(entry);
    if (state.status === "completed" && state.taskNotificationCard) {
      if (presentation.historySnapshot) presentation.scheduler?.invalidateRenderedCard();
      presentation.historySnapshot = undefined;
      await this.deliverFinal(entry.contextKey, state, presentation.scheduler);
      return;
    }
    let terminalCardError: unknown;
    if (!presentation.historySnapshot) {
      try {
        await presentation.scheduler?.flush(state);
      } catch (error) {
        this.options.onError?.(error);
        terminalCardError = error;
        if (presentation.messageId && isCardContentRejection(error)) {
          try {
            const card = this.renderer.renderTurnDeliveryFallback(state, this.turnPreviewUrl(state),
              this.options.workspaceUrl?.(state.projectCwd, state.sessionId));
            await this.outbound.updateInteractiveCard(presentation.messageId, card);
            presentation.scheduler?.dispose();
            presentation.scheduler = undefined;
            terminalCardError = undefined;
          } catch (fallbackError) {
            terminalCardError = fallbackError;
          }
        }
      }
    }
    if (state.status === "completed" && state.finalResponse) {
      await this.deliverFinal(entry.contextKey, state);
    }
    if (terminalCardError) throw terminalCardError;
  }

  protected override async refreshPresentation(entry: TurnStateEntry): Promise<void> {
    const presentation = this.delivery(entry);
    const messageId = presentation.messageId;
    if (!messageId) return;
    const desiredEmoji = thinkingCardReactionForStatus(entry.state.status);
    if (desiredEmoji === presentation.reactionEmoji) return;

    if (!desiredEmoji) {
      if (!presentation.reactionId || !this.outbound.deleteReaction) return;
      try {
        await this.outbound.deleteReaction(messageId, presentation.reactionId);
        presentation.reactionId = undefined;
        presentation.reactionEmoji = undefined;
      } catch (error) {
        this.options.onError?.(error);
      }
      return;
    }

    if (!this.outbound.addReaction) return;
    try {
      const replacementId = await this.outbound.addReaction(messageId, desiredEmoji);
      if (!replacementId) return;
      const previousId = presentation.reactionId;
      presentation.reactionId = replacementId;
      presentation.reactionEmoji = desiredEmoji;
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

function thinkingCardReactionForStatus(status: TurnViewState["status"]): string | undefined {
  if (status === "completed" || status === "unknown") return undefined;
  if (status === "failed") return THINKING_CARD_FAILED_REACTION;
  if (status === "cancelled") return THINKING_CARD_CANCELLED_REACTION;
  return THINKING_CARD_RUNNING_REACTION;
}

function isRetryableError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (("isRetryable" in error && error.isRetryable === true) || ("isRateLimit" in error && error.isRateLimit === true))
  );
}

function isCardContentRejection(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error
    && (error.code === 230028 || error.code === 230099) && !isRetryableError(error);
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
