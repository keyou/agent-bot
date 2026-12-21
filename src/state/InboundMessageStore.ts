import type Database from "better-sqlite3";
import type { IncomingMessage } from "../feishu/types.js";

export interface PendingInboundMessage {
  message: IncomingMessage;
  source?: IncomingMessage;
  localSessionId?: string;
  executionGeneration: number;
  status: "received" | "dispatching";
  createdAt: string;
}

export class InboundMessageStore {
  constructor(private readonly db: Database.Database) {}

  claim(message: IncomingMessage, localSessionId?: string, executionGeneration = 0): boolean {
    return this.db.transaction(() => {
      const now = new Date().toISOString();
      const receipt = this.db.prepare(`INSERT OR IGNORE INTO inbound_event_receipts
        (event_id, event_kind, created_at) VALUES (?, 'message', ?)`).run(message.messageId, now);
      if (!receipt.changes) return false;
      this.db.prepare(`INSERT INTO inbound_messages
        (message_id, context_key, message_json, local_session_id, execution_generation, status, created_at)
        VALUES (?, ?, ?, ?, ?, 'received', ?)`).run(
        message.messageId, message.contextKey, JSON.stringify(message), localSessionId ?? null, executionGeneration, now,
      );
      return true;
    })();
  }

  coalesce(sourceId: string, instructionId: string): void {
    this.db.transaction(() => {
      const result = this.db.prepare(`UPDATE inbound_messages AS instruction
        SET message_json = json_set(instruction.message_json, '$.coalescedSource', json(source.message_json))
        FROM inbound_messages AS source
        WHERE instruction.message_id = ? AND source.message_id = ?
          AND instruction.status = 'received' AND source.status = 'received'
          AND source.context_key = instruction.context_key`).run(instructionId, sourceId);
      if (result.changes !== 1) throw new Error("Cannot combine inbound messages after dispatch.");
      this.finish(sourceId);
    })();
  }

  bindInitialSession(messageId: string, localSessionId: string, executionGeneration: number): boolean {
    return this.db.prepare(`UPDATE inbound_messages SET local_session_id = ?, execution_generation = ?
      WHERE message_id = ? AND status = 'received' AND local_session_id IS NULL`)
      .run(localSessionId, executionGeneration, messageId).changes === 1;
  }

  beginDispatch(messageId: string): void {
    this.db.prepare("UPDATE inbound_messages SET status = 'dispatching' WHERE message_id = ? AND status = 'received'")
      .run(messageId);
  }

  isPending(messageId: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM inbound_messages WHERE message_id = ? AND status IN ('received', 'dispatching')")
      .get(messageId));
  }

  finish(messageId: string): void {
    this.db.prepare("UPDATE inbound_messages SET status = 'handled', message_json = NULL WHERE message_id = ?")
      .run(messageId);
  }

  listPending(): PendingInboundMessage[] {
    const rows = this.db.prepare(`SELECT message_json, local_session_id, execution_generation, status, created_at
      FROM inbound_messages WHERE status IN ('received', 'dispatching') ORDER BY rowid`).all() as Array<{
      message_json: string; local_session_id: string | null; execution_generation: number;
      status: PendingInboundMessage["status"]; created_at: string;
    }>;
    return rows.map((row) => {
      const { coalescedSource, ...message } = JSON.parse(row.message_json) as IncomingMessage & { coalescedSource?: IncomingMessage };
      return {
        message,
        ...(coalescedSource ? { source: coalescedSource } : {}),
        localSessionId: row.local_session_id ?? undefined,
        executionGeneration: row.execution_generation,
        status: row.status,
        createdAt: row.created_at,
      };
    });
  }

  hasNewerMessage(messageId: string, contextKey: string, localSessionId?: string): boolean {
    return Boolean(this.db.prepare(`SELECT 1 FROM inbound_messages
      WHERE (context_key = ? OR local_session_id = ?)
        AND rowid > (SELECT rowid FROM inbound_messages WHERE message_id = ?) LIMIT 1`)
      .get(contextKey, localSessionId ?? null, messageId));
  }

  hasDurableWork(messageId: string): boolean {
    return Boolean(this.db.prepare(`SELECT 1 FROM message_turn_bindings WHERE message_id = ?
      UNION ALL SELECT 1 FROM turn_attempts WHERE message_id = ?
      UNION ALL SELECT 1 FROM queued_prompts WHERE message_id = ? LIMIT 1`).get(messageId, messageId, messageId));
  }
}
