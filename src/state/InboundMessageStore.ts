import type Database from "better-sqlite3";
import type { IncomingMessage } from "../feishu/types.js";

export interface PendingInboundMessage {
  message: IncomingMessage;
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
    return rows.map((row) => ({
      message: JSON.parse(row.message_json) as IncomingMessage,
      localSessionId: row.local_session_id ?? undefined,
      executionGeneration: row.execution_generation,
      status: row.status,
      createdAt: row.created_at,
    }));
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
