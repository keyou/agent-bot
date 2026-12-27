export const migrations = [
  `CREATE TABLE IF NOT EXISTS task_metadata (
    local_session_id TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL,
    PRIMARY KEY (local_session_id, kind, key)
  );`,
  `CREATE TABLE IF NOT EXISTS workspace_requests (
    id TEXT PRIMARY KEY, local_session_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
    status TEXT NOT NULL, posted INTEGER NOT NULL DEFAULT 0, message TEXT, created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_workspace_requests_task ON workspace_requests(local_session_id, created_at DESC);`,
  `CREATE TABLE IF NOT EXISTS execution_provenance (
    submission_id TEXT PRIMARY KEY, instruction_id TEXT NOT NULL, attempt_id TEXT NOT NULL,
    local_session_id TEXT NOT NULL, turn_id TEXT, trigger TEXT NOT NULL, parent_source_turn_id TEXT,
    scheduled_for INTEGER, submitted_at INTEGER NOT NULL, agent_name TEXT NOT NULL,
    model_provider TEXT, model TEXT, reasoning_effort TEXT, permission_mode TEXT NOT NULL, cwd TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_execution_provenance_attempt ON execution_provenance(attempt_id);
  CREATE INDEX IF NOT EXISTS idx_execution_provenance_turn ON execution_provenance(turn_id, local_session_id);`,
  `CREATE TABLE IF NOT EXISTS task_execution_control (
    local_session_id TEXT PRIMARY KEY,
    generation INTEGER NOT NULL DEFAULT 0
  );`,
  `
  CREATE TABLE IF NOT EXISTS user_contexts (
    context_key TEXT PRIMARY KEY,
    default_agent TEXT NOT NULL,
    current_session_id TEXT,
    previous_session_id TEXT,
    bound_project_cwd TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  `,
  `
  CREATE TABLE IF NOT EXISTS sessions (
    local_session_id TEXT PRIMARY KEY,
    context_key TEXT NOT NULL,
    agent_name TEXT NOT NULL,
    cwd TEXT NOT NULL,
    acp_session_id TEXT,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  `,
  `
  CREATE TABLE IF NOT EXISTS audit_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    context_key TEXT NOT NULL,
    event_type TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  `,
  `
  CREATE TABLE IF NOT EXISTS turn_snapshots (
    turn_id TEXT PRIMARY KEY,
    local_session_id TEXT NOT NULL,
    context_key TEXT,
    snapshot_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  `,
  `
  CREATE TABLE IF NOT EXISTS turn_deliveries (
    turn_id TEXT PRIMARY KEY,
    progress_message_id TEXT,
    final_message_ids_json TEXT NOT NULL DEFAULT '[]',
    final_delivered_at TEXT,
    last_card_hash TEXT,
    updated_at TEXT NOT NULL
  );
  `,
  `
  CREATE TABLE IF NOT EXISTS inbound_event_receipts (
    event_id TEXT PRIMARY KEY,
    event_kind TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  `,
  `
  CREATE TABLE IF NOT EXISTS inbound_messages (
    message_id TEXT PRIMARY KEY,
    context_key TEXT NOT NULL,
    message_json TEXT,
    local_session_id TEXT,
    execution_generation INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_inbound_messages_status ON inbound_messages(status);
  CREATE INDEX IF NOT EXISTS idx_inbound_messages_context ON inbound_messages(context_key, created_at);
  `,
  `
  CREATE TABLE IF NOT EXISTS message_reactions (
    message_id TEXT PRIMARY KEY,
    context_key TEXT NOT NULL,
    reaction_id TEXT NOT NULL,
    emoji_type TEXT NOT NULL,
    local_session_id TEXT,
    turn_id TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_message_reactions_turn_status
    ON message_reactions(turn_id, status);
  `,
  `
  CREATE TABLE IF NOT EXISTS message_turn_bindings (
    message_id TEXT PRIMARY KEY,
    local_session_id TEXT NOT NULL,
    turn_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_message_turn_bindings_turn
    ON message_turn_bindings(turn_id);
  `,
  `
  CREATE TABLE IF NOT EXISTS fork_title_sequences (
    base_title TEXT PRIMARY KEY,
    last_sequence INTEGER NOT NULL
  );
  `,
  `
  CREATE TABLE IF NOT EXISTS context_sessions (
    context_key TEXT NOT NULL,
    local_session_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (context_key, local_session_id)
  );
  CREATE INDEX IF NOT EXISTS idx_context_sessions_local_session
    ON context_sessions(local_session_id);
  `,
  `
  CREATE TABLE IF NOT EXISTS chat_contexts (
    context_key TEXT PRIMARY KEY,
    chat_type TEXT NOT NULL,
    chat_name TEXT,
    created_by_app_id TEXT,
    require_mention INTEGER NOT NULL DEFAULT 0,
    last_activity_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_chat_contexts_type
    ON chat_contexts(chat_type, updated_at);
  `,
  `
  CREATE TABLE IF NOT EXISTS queued_prompts (
    prompt_id TEXT PRIMARY KEY,
    local_session_id TEXT NOT NULL,
    context_key TEXT NOT NULL,
    prompt_text TEXT NOT NULL,
    display_prompt TEXT,
    local_image_paths_json TEXT NOT NULL DEFAULT '[]',
    message_id TEXT,
    reply_message_id TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_queued_prompts_session_order
    ON queued_prompts(local_session_id, created_at);
  `,
  `
  CREATE TABLE IF NOT EXISTS turn_runtime_origins (
    turn_id TEXT PRIMARY KEY,
    local_session_id TEXT NOT NULL,
    agent_name TEXT NOT NULL,
    remote_session_id TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_turn_runtime_origins_session
    ON turn_runtime_origins(local_session_id);
  `,
  `
  CREATE TABLE IF NOT EXISTS turn_parent_links (
    turn_id TEXT PRIMARY KEY,
    local_session_id TEXT NOT NULL,
    parent_turn_id TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_turn_parent_links_session
    ON turn_parent_links(local_session_id);
  `,
  `
  CREATE TABLE IF NOT EXISTS turn_attempts (
    attempt_id TEXT PRIMARY KEY,
    local_session_id TEXT NOT NULL,
    context_key TEXT NOT NULL,
    prompt_text TEXT NOT NULL,
    local_image_paths_json TEXT NOT NULL DEFAULT '[]',
    message_id TEXT,
    reply_message_id TEXT,
    pending_turn_id TEXT,
    turn_id TEXT,
    recovered_from_turn_id TEXT,
    recovery_count INTEGER NOT NULL DEFAULT 0,
    retry_count INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_turn_attempts_recovery
    ON turn_attempts(status, created_at);
  CREATE INDEX IF NOT EXISTS idx_turn_attempts_session
    ON turn_attempts(local_session_id, updated_at);
  CREATE INDEX IF NOT EXISTS idx_turn_attempts_turn
    ON turn_attempts(turn_id);
  CREATE INDEX IF NOT EXISTS idx_turn_attempts_message ON turn_attempts(message_id);
  `,
  `
  CREATE TABLE IF NOT EXISTS goal_card_deliveries (
    local_session_id TEXT NOT NULL,
    context_key TEXT NOT NULL,
    message_id TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (local_session_id, context_key)
  );
  CREATE INDEX IF NOT EXISTS idx_goal_card_deliveries_session
    ON goal_card_deliveries(local_session_id);
  `,
  `
  CREATE TABLE IF NOT EXISTS card_action_bindings (
    message_id TEXT NOT NULL,
    token TEXT NOT NULL,
    value_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (message_id, token)
  );
  CREATE INDEX IF NOT EXISTS idx_card_action_bindings_created
    ON card_action_bindings(created_at);
  `,
  `
  CREATE TABLE IF NOT EXISTS update_check_schedule (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    value_json TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS update_notices (
    version TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    value_json TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_update_notices_status ON update_notices(status);
  `,
  `
  CREATE TABLE IF NOT EXISTS recent_context_receipts (
    prompt_message_id TEXT NOT NULL,
    local_session_id TEXT NOT NULL,
    remote_session_id TEXT NOT NULL,
    context_key TEXT NOT NULL,
    message_id TEXT NOT NULL,
    PRIMARY KEY (local_session_id, remote_session_id, context_key, message_id)
  );
  `,
  `
  CREATE TABLE IF NOT EXISTS pending_provider_settings (
    local_session_id TEXT PRIMARY KEY,
    value_json TEXT NOT NULL
  );
  `,
  `
  CREATE TABLE IF NOT EXISTS scheduled_jobs (
    id TEXT PRIMARY KEY,
    local_session_id TEXT NOT NULL,
    context_key TEXT NOT NULL,
    status TEXT NOT NULL,
    next_run_at INTEGER,
    revision INTEGER NOT NULL,
    value_json TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_scheduled_jobs_due ON scheduled_jobs(status, next_run_at);
  CREATE INDEX IF NOT EXISTS idx_scheduled_jobs_context ON scheduled_jobs(context_key);
  CREATE INDEX IF NOT EXISTS idx_scheduled_jobs_session ON scheduled_jobs(local_session_id);
  CREATE TABLE IF NOT EXISTS scheduled_runs (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL,
    occurrence_key TEXT NOT NULL,
    status TEXT NOT NULL,
    value_json TEXT NOT NULL,
    UNIQUE(job_id, occurrence_key)
  );
  CREATE INDEX IF NOT EXISTS idx_scheduled_runs_status ON scheduled_runs(status);
  CREATE INDEX IF NOT EXISTS idx_scheduled_runs_job ON scheduled_runs(job_id);
  CREATE INDEX IF NOT EXISTS idx_turn_attempts_pending_turn ON turn_attempts(pending_turn_id);
  CREATE INDEX IF NOT EXISTS idx_workspace_turn_head ON turn_snapshots(local_session_id, coalesce(json_extract(snapshot_json, '$.startedAt'), 0) DESC, updated_at DESC);
  `,
  `
  CREATE TABLE IF NOT EXISTS workspace_schedule_failure_views (
    run_id TEXT PRIMARY KEY
  );
  `,
  `
  CREATE INDEX IF NOT EXISTS idx_inbound_messages_created_at ON inbound_messages(created_at);
  CREATE INDEX IF NOT EXISTS idx_queued_prompts_created_at ON queued_prompts(created_at);
  CREATE INDEX IF NOT EXISTS idx_task_message_audits_created_at ON audit_events(created_at)
    WHERE event_type IN ('task_prompt_sent', 'queued_prompt_added', 'inbound_prompt_queued');
  `,
  `CREATE TABLE IF NOT EXISTS workspace_stashes (
    scope TEXT NOT NULL,
    id TEXT NOT NULL,
    summary TEXT NOT NULL,
    content TEXT NOT NULL,
    UNIQUE(scope, id)
  );`,
  `CREATE TABLE IF NOT EXISTS workspace_reply_reads (
    local_session_id TEXT NOT NULL REFERENCES sessions(local_session_id) ON DELETE CASCADE,
    owner_id TEXT NOT NULL,
    completed_at INTEGER NOT NULL,
    PRIMARY KEY (local_session_id, owner_id)
  );`,
  `CREATE TABLE IF NOT EXISTS local_profile (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    id TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS profile_identity_bindings (
    provider TEXT NOT NULL, subject TEXT NOT NULL, profile_id TEXT NOT NULL REFERENCES local_profile(id),
    PRIMARY KEY (provider, subject)
  );`,
  `CREATE TABLE IF NOT EXISTS approval_decisions (
    session_id TEXT NOT NULL REFERENCES sessions(local_session_id) ON DELETE CASCADE,
    turn_id TEXT NOT NULL, request_id TEXT NOT NULL, decision TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'complete', 'unknown')), updated_at INTEGER NOT NULL,
    PRIMARY KEY (session_id, turn_id, request_id)
  );`,
  // Restart continuations have an explicit source; a context-scoped fallback could skip newer history.
  `UPDATE turn_parent_links AS links
    SET parent_turn_id = provenance.parent_source_turn_id
    FROM execution_provenance AS provenance
    JOIN turn_snapshots AS continuation ON continuation.turn_id = provenance.turn_id
      AND continuation.local_session_id = provenance.local_session_id
    JOIN turn_snapshots AS source ON source.turn_id = provenance.parent_source_turn_id
      AND source.local_session_id = provenance.local_session_id
    WHERE provenance.trigger = 'recovery_continuation'
      AND provenance.turn_id <> provenance.parent_source_turn_id
      AND links.turn_id = provenance.turn_id AND links.local_session_id = provenance.local_session_id
      AND links.parent_turn_id IS NOT provenance.parent_source_turn_id
      AND provenance.rowid = (SELECT max(latest.rowid) FROM execution_provenance latest
        WHERE latest.turn_id = provenance.turn_id AND latest.local_session_id = provenance.local_session_id);`,
  `CREATE INDEX IF NOT EXISTS idx_fork_source_by_session
    ON audit_events(json_extract(payload_json, '$.forkedLocalSessionId'), id DESC)
    WHERE event_type IN ('session_forked', 'thread_forked');`,
  `CREATE INDEX IF NOT EXISTS idx_reset_by_session
    ON audit_events(json_extract(payload_json, '$.localSessionId'), id DESC)
    WHERE event_type = 'session_reset_to_turn';`,
  `CREATE TABLE IF NOT EXISTS workspace_suggestion_settings (
    owner_id TEXT PRIMARY KEY,
    value_json TEXT NOT NULL
  );`,
  `CREATE TABLE IF NOT EXISTS workspace_draft_stats (
    owner_id TEXT NOT NULL,
    feature TEXT NOT NULL,
    executions INTEGER NOT NULL,
    completed INTEGER NOT NULL,
    elapsed_ms INTEGER NOT NULL,
    generated INTEGER NOT NULL,
    accepted INTEGER NOT NULL DEFAULT 0,
    tokens INTEGER NOT NULL,
    reported INTEGER NOT NULL,
    PRIMARY KEY (owner_id, feature)
  );`,
  `CREATE TABLE IF NOT EXISTS workspace_draft_receipts (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    feature TEXT NOT NULL,
    slot TEXT,
    UNIQUE(owner_id, feature, slot)
  );`,
  `CREATE TABLE IF NOT EXISTS workspace_task_list_settings (
    owner_id TEXT NOT NULL,
    account_id TEXT NOT NULL,
    show_subtitles INTEGER NOT NULL,
    PRIMARY KEY (owner_id, account_id)
  );`,
  `CREATE INDEX IF NOT EXISTS idx_workspace_notification_turn ON turn_snapshots(turn_id)
    WHERE json_array_length(snapshot_json, '$.taskNotificationCard') > 0;
  CREATE INDEX IF NOT EXISTS idx_turn_parent_backfill ON turn_snapshots(local_session_id,
    coalesce(json_extract(snapshot_json, '$.startedAt'), json_extract(snapshot_json, '$.completedAt'),
      cast(strftime('%s', updated_at) AS INTEGER) * 1000, 0), updated_at, turn_id)
    WHERE json_extract(snapshot_json, '$.status') = 'completed';`,
] as const;
