import type { ApprovalDecision, ApprovalRequest } from "../runtime/types.js";
export interface PendingApproval { turnId: string; request: ApprovalRequest }
export interface ApprovalResolution { decision: ApprovalDecision; status: "pending" | "complete" | "unknown" }
export interface ApprovalLedger {
  claim(sessionId: string, turnId: string, requestId: string, decision: ApprovalDecision): ApprovalResolution | undefined;
  settle(sessionId: string, turnId: string, requestId: string, status: "complete" | "unknown"): void;
}
/** Shared arbitration for browser, console and Feishu decisions. */
export class ApprovalService {
  private readonly resolutions = new Map<string, { decision: ApprovalDecision; operation: Promise<void> }>();
  constructor(private readonly pending: (sessionId: string) => PendingApproval | undefined,
    private readonly respond: (sessionId: string, requestId: string, decision: ApprovalDecision) => Promise<void>,
    private readonly ledger?: ApprovalLedger) {}
  resolve(sessionId: string, turnId: string, requestId: string, decision: ApprovalDecision): Promise<void> {
    const key = JSON.stringify([sessionId, turnId, requestId]), previous = this.resolutions.get(key);
    if (previous) return previous.decision === decision ? previous.operation : Promise.reject(new Error("此确认请求已由另一个入口处理。"));
    const current = this.pending(sessionId);
    if (!current || current.turnId !== turnId || current.request.id !== requestId) return Promise.reject(new Error("确认请求已过期，请刷新任务。"));
    if (!current.request.options.some(option => option.id === decision)) return Promise.reject(new Error("无效的确认选项。"));
    const saved = this.ledger?.claim(sessionId, turnId, requestId, decision);
    if (saved) return saved.decision !== decision ? Promise.reject(new Error("此确认请求已由另一个入口处理。"))
      : saved.status === "complete" ? Promise.resolve() : Promise.reject(new Error("确认已提交，结果待核实；不会重复执行。"));
    // Do not replay an ambiguous runtime response. Its result must be reconciled through the task state.
    const operation = Promise.resolve().then(() => this.respond(sessionId, requestId, decision)).then(() => {
      this.ledger?.settle(sessionId, turnId, requestId, "complete");
    }, error => {
      this.ledger?.settle(sessionId, turnId, requestId, "unknown"); throw error;
    });
    this.resolutions.set(key, { decision, operation });
    // Durable ledgers retain the no-replay guarantee after this process or cache entry is gone.
    if (this.ledger) void operation.finally(() => this.resolutions.delete(key)).catch(() => undefined);
    return operation;
  }
}
