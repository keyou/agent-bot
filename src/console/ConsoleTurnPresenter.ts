import type { AgentEvent } from "../runtime/types.js";
import type { FeishuOutbound } from "../feishu/types.js";
import { TurnStateService, type TurnStateOptions, type TurnStateStore } from "../application/TurnStateService.js";

export class ConsoleTurnPresenter extends TurnStateService {
  private readonly contexts = new Map<string, string>();
  private readonly agentLabels = new Map<string, string>();
  private readonly delivered = new Set<string>();

  constructor(private readonly outbound: FeishuOutbound, store: TurnStateStore, options: TurnStateOptions = {}) {
    super(store, options);
  }

  override registerSession(
    sessionId: string,
    contextKey: string,
    taskTitle?: string,
    projectCwd?: string,
    agentLabel?: string,
    model?: string,
    modelProvider?: string,
    reasoningEffort?: string,
  ): void {
    super.registerSession(sessionId, contextKey, taskTitle, projectCwd, agentLabel, model, modelProvider, reasoningEffort);
    this.contexts.set(sessionId, contextKey);
    if (agentLabel) this.agentLabels.set(sessionId, agentLabel);
  }

  override unregisterSession(sessionId: string): void {
    super.unregisterSession(sessionId);
    this.contexts.delete(sessionId);
    this.agentLabels.delete(sessionId);
  }

  override async startPendingTurn(...args: Parameters<TurnStateService["startPendingTurn"]>): Promise<string | undefined> {
    const id = await super.startPendingTurn(...args);
    await this.outbound.sendText(args[1], `Connecting to ${this.agentLabel(args[0])}...`);
    return id;
  }

  override async failPendingTurn(sessionId: string, message: string): Promise<boolean> {
    await super.failPendingTurn(sessionId, message);
    const contextKey = this.contexts.get(sessionId);
    if (contextKey) await this.outbound.sendText(contextKey, `${this.agentLabel(sessionId)} failed to start: ${message}`);
    return false;
  }

  override async onEvent(event: AgentEvent): Promise<void> {
    await super.onEvent(event);
    const contextKey = this.contexts.get(event.sessionId);
    if (!contextKey) return;
    if (event.type === "turn_started") {
      await this.outbound.sendText(contextKey, `${this.agentLabel(event.sessionId)} started (${event.turnId})`);
    } else if (event.type === "progress") {
      await this.outbound.sendText(contextKey, event.text);
    } else if (event.type === "tool_started") {
      await this.outbound.sendText(contextKey, `> ${event.tool.title}`);
    } else if (event.type === "approval_requested") {
      await this.outbound.sendText(contextKey, `Approval required: ${event.request.title}. Open Workspace to respond.`);
    } else if (event.type === "turn_completed" && !this.delivered.has(event.turnId)) {
      this.delivered.add(event.turnId);
      await this.outbound.sendMarkdown(contextKey, event.finalResponse || "(completed without text)");
    } else if (event.type === "turn_failed") {
      await this.outbound.sendText(contextKey, `${this.agentLabel(event.sessionId)} failed: ${event.message}`);
    } else if (event.type === "turn_status_unknown") {
      await this.outbound.sendText(contextKey, `${this.agentLabel(event.sessionId)} execution unverified: ${event.message}`);
    } else if (event.type === "turn_cancelled") {
      await this.outbound.sendText(contextKey, `${this.agentLabel(event.sessionId)} stopped.`);
    }
  }

  override async showDetails(contextKey: string, turnId: string): Promise<void> {
    await this.outbound.sendText(contextKey, `Turn details: ${this.getTurnPreviewUrl(turnId) ?? turnId}`);
  }

  override async showActivityPage(contextKey: string, turnId: string): Promise<void> {
    await this.showDetails(contextKey, turnId);
  }

  private agentLabel(sessionId: string): string {
    return this.agentLabels.get(sessionId) ?? "Agent";
  }
}
