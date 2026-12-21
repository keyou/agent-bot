import type Database from "better-sqlite3";
import type { ApprovalDecision } from "../runtime/types.js";
import type { ApprovalLedger, ApprovalResolution } from "../application/ApprovalService.js";

export class ApprovalDecisionStore implements ApprovalLedger {
  constructor(private readonly db: Database.Database) {}
  claim(sessionId: string, turnId: string, requestId: string, decision: ApprovalDecision): ApprovalResolution | undefined {
    return this.db.transaction(() => {
      const existing = this.db.prepare("SELECT decision, status FROM approval_decisions WHERE session_id = ? AND turn_id = ? AND request_id = ?")
        .get(sessionId, turnId, requestId) as ApprovalResolution | undefined;
      if (existing) return existing;
      this.db.prepare("INSERT INTO approval_decisions (session_id, turn_id, request_id, decision, status, updated_at) VALUES (?, ?, ?, ?, 'pending', ?)")
        .run(sessionId, turnId, requestId, decision, Date.now());
      return undefined;
    })();
  }
  settle(sessionId: string, turnId: string, requestId: string, status: "complete" | "unknown"): void {
    this.db.prepare("UPDATE approval_decisions SET status = ?, updated_at = ? WHERE session_id = ? AND turn_id = ? AND request_id = ?")
      .run(status, Date.now(), sessionId, turnId, requestId);
  }
}
