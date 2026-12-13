import type Database from "better-sqlite3";

export interface TaskMessageActivity {
  localSessionId: string;
  sentAt: string;
}

export function readTaskMessageActivity(db: Database.Database, since: string, through: string): TaskMessageActivity[] {
  // Use the inbound receipt time even if the message only reached the turn later via the queue.
  return db.prepare(`
    WITH audit AS (
      SELECT id, event_type, created_at,
        json_extract(payload_json, '$.localSessionId') AS task,
        json_extract(payload_json, '$.source') AS source,
        json_extract(payload_json, '$.requestId') AS request_id,
        json_extract(payload_json, '$.promptId') AS prompt_id,
        json_extract(payload_json, '$.messageId') AS message_id,
        json_extract(payload_json, '$.queuedAt') AS queued_at
      FROM audit_events
      WHERE event_type IN ('task_prompt_sent', 'queued_prompt_added', 'inbound_prompt_queued')
        AND created_at BETWEEN @since AND @through
    ), receipts(task, message, sent_at) AS (
      SELECT b.local_session_id, 'inbound:' || m.message_id, m.created_at
      FROM inbound_messages m JOIN message_turn_bindings b USING (message_id)
      WHERE m.created_at BETWEEN @since AND @through
      UNION ALL
      SELECT q.local_session_id, 'inbound:' || m.message_id, m.created_at
      FROM queued_prompts q JOIN inbound_messages m USING (message_id)
      WHERE q.created_at BETWEEN @since AND @through AND q.prompt_id NOT GLOB 'schedule_run_*'
      UNION ALL
      SELECT a.task,
        coalesce('inbound:' || a.message_id, 'queue:' || a.prompt_id, 'queue:workspace:' || a.request_id, 'audit:' || a.id),
        coalesce(m.created_at, a.queued_at, strftime('%Y-%m-%dT%H:%M:%fZ', w.created_at / 1000.0, 'unixepoch'), a.created_at)
      FROM audit a
      LEFT JOIN inbound_messages m ON m.message_id = a.message_id
      LEFT JOIN workspace_requests w ON w.id = a.request_id AND w.local_session_id = a.task
      WHERE (a.event_type = 'inbound_prompt_queued' OR a.source IN ('workspace', 'cli'))
        AND coalesce(a.prompt_id, '') NOT GLOB 'schedule_run_*'
        AND NOT EXISTS (SELECT 1 FROM scheduled_runs r WHERE r.id = 'schedule_run_' || a.request_id)
    )
    SELECT task AS localSessionId, min(sent_at) AS sentAt
    FROM receipts WHERE task IS NOT NULL
    GROUP BY task, message HAVING sentAt BETWEEN @since AND @through
  `).all({ since, through }) as TaskMessageActivity[];
}
