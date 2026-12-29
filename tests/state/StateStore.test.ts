import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, test, vi } from "vitest";
import { StateStore } from "../../src/state/StateStore.js";

const tempDirectories: string[] = [];
const stores: StateStore[] = [];

test("repairs only marked Workspace placeholders from the first visible prompt without reordering tasks", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-workspace-title-"));
  tempDirectories.push(directory);
  const file = path.join(directory, "state.sqlite"), initial = new StateStore(file);
  const placeholder = "新任务 (12-28)";
  let lastActive: string | undefined;
  try {
    for (const id of ["old", "empty", "renamed", "explicit"]) {
      initial.createSession({ localSessionId: id, contextKey: "workspace:" + id, agentName: "codex", cwd: directory, status: "ready" });
      initial.updateRuntimeSession(id, { title: id === "renamed" ? "Custom" : placeholder });
      if (id !== "explicit") initial.setTaskMetadata(id, "workspace-create", "fallback-title", placeholder);
      if (id === "empty") continue;
      for (const [turn, prompt, startedAt] of [["first", "  GRU\n vs Transformer  ", 1], ["next", "Another question", 2]] as const) {
        initial.saveTurnSnapshot(id + turn, id, { turnId: id + turn, startedAt, status: "completed", prompt });
        initial.saveTurnParent(id + turn, id, turn === "first" ? null : id + "first");
      }
      initial.updateRuntimeSession(id, { lastTurnId: id + "next" });
    }
    lastActive = initial.getSession("old")?.updatedAt;
  } finally { initial.close(); }
  for (let reopen = 0; reopen < 2; reopen++) {
    const store = new StateStore(file);
    try {
      expect(store.getSession("old")).toMatchObject({ title: "GRU vs Transformer", updatedAt: lastActive });
      expect(store.getTaskMetadata("old", "workspace-create", "fallback-title")).toBeUndefined();
      expect(store.getSession("empty")?.title).toBe(placeholder);
      expect(store.getSession("explicit")?.title).toBe(placeholder);
      expect(store.getSession("renamed")?.title).toBe("Custom");
    } finally { store.close(); }
  }
});

test("retains a context variant across reopen and unrelated updates, with explicit clearing", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-model-context-"));
  tempDirectories.push(directory);
  const file = path.join(directory, "state.sqlite"), initial = new StateStore(file);
  initial.createSession({ localSessionId: "context", contextKey: "workspace:context", agentName: "traex", cwd: directory, status: "ready" });
  initial.updateRuntimeSession("context", { model: "model", modelBackendVariant: "model__max" });
  initial.close();
  const reopened = new StateStore(file); stores.push(reopened);
  expect(reopened.getSession("context")?.modelBackendVariant).toBe("model__max");
  reopened.updateRuntimeSession("context", { title: "Renamed" });
  expect(reopened.getSession("context")?.modelBackendVariant).toBe("model__max");
  reopened.updateRuntimeSession("context", { model: "plain", modelBackendVariant: null });
  expect(reopened.getSession("context")?.modelBackendVariant).toBeUndefined();
});

afterEach(() => {
  for (const store of stores.splice(0)) {
    store.close();
  }
  for (const directory of tempDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test.each(["cancelled", "failed", "missing", "other-task", "self", "user"] as const)("repairs only a recorded restart continuation with a valid %s source on reopen", scenario => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-recovery-lineage-"));
  tempDirectories.push(directory);
  const file = path.join(directory,"state.sqlite"), initial = new StateStore(file);
  const repaired = scenario === "cancelled" || scenario === "failed";
  try {
    for (const [id,owner,context,startedAt] of [
      ["early","task","workspace:task",1], ["recent","task","chat_id:group",2],
      ["interrupted",scenario === "other-task" ? "other" : "task","chat_id:group",3],
      ["continuation","task","chat_id:group",4],
    ] as const) {
      if (id === "interrupted" && scenario === "missing") continue;
      initial.saveTurnSnapshot(id,owner,{turnId:id,startedAt,status:id === "interrupted" ? scenario : "completed",prompt:id},context);
    }
    initial.saveTurnParent("early","task",null);
    initial.saveTurnParent("recent","task","early");
    initial.saveTurnParent("interrupted",scenario === "other-task" ? "other" : "task","recent");
    initial.saveTurnParent("continuation","task","early");
    const submission = initial.provenance.recordSubmission({attemptId:"recovery",localSessionId:"task",
      trigger:scenario === "user" ? "user" : "recovery_continuation",
      parentSourceTurnId:scenario === "self" ? "continuation" : "interrupted",
      settings:{agentName:"traex",cwd:directory,permissionMode:"auto"}});
    initial.provenance.bindTurn(submission.submissionId,"continuation");
  } finally { initial.close(); }
  for (let reopen = 0; reopen < 2; reopen++) {
    const store = new StateStore(file);
    try {
      expect(store.getTurnParent("continuation","task")).toBe(repaired ? "interrupted" : "early");
      expect(store.workspaceTurnPage("task","continuation").ids).toEqual(repaired
        ? ["continuation","interrupted","recent","early"] : ["continuation","early"]);
      expect(store.getTurnSnapshot("recent")).toMatchObject({prompt:"recent",startedAt:2,status:"completed"});
    } finally { store.close(); }
  }
});

test("repairs legacy Workspace forks with an untouched source-group binding on reopen", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-workspace-fork-binding-"));
  tempDirectories.push(directory);
  const file = path.join(directory, "state.sqlite");
  const group = "chat_id:oc_source";
  const linkedGroup = "chat_id:oc_new_group";
  const topic = `${group}:thread_id:omt_source`;
  const initial = new StateStore(file);
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    initial.recordChatContext(group, "group");
    initial.recordChatContext(linkedGroup, "group");
    initial.getOrCreateUserContext(group, "codex");
    initial.createSession({ localSessionId: "source", contextKey: group, agentName: "codex", cwd: directory, status: "ready" });
    initial.attachSessionToContext(topic, "source");
    for (const localSessionId of ["legacy", "activated", "linked", "topic-fork", "running"]) {
      initial.createSession({
        localSessionId, contextKey: localSessionId === "topic-fork" ? topic : group,
        agentName: "codex", cwd: directory, status: localSessionId === "running" ? "running" : "ready",
      });
    }
    vi.setSystemTime(new Date("2026-01-01T00:00:01Z"));
    for (const forkedLocalSessionId of ["legacy", "activated", "linked", "running"]) {
      initial.audit(group, "session_forked", { sourceLocalSessionId: "source", sourceTurnId: "source-turn", forkedLocalSessionId });
    }
    initial.audit(topic, "thread_forked", { sourceLocalSessionId: "source", forkedLocalSessionId: "topic-fork" });
    initial.setCurrentSession(group, "activated");
    initial.setCurrentSession(group, "source");
    initial.setCurrentSession(group, undefined);
    initial.setCurrentSession(group, "source");
    initial.attachSessionToContext(linkedGroup, "linked");
    initial.saveTurnSnapshot("legacy-turn", "legacy", { status: "completed", prompt: "Old group message" }, group);
  } finally {
    initial.close();
    vi.useRealTimers();
  }

  const store = new StateStore(file);
  stores.push(store);
  expect(store.getSession("legacy")?.contextKey).toBe("workspace:legacy");
  expect(store.listSessionContextKeys("legacy")).toEqual(["workspace:legacy"]);
  expect(store.getSessionForContext("legacy", group)).toBeUndefined();
  expect(store.getForkHistorySource("legacy")?.sourceTurnId).toBe("source-turn");
  expect(store.getTurnContextKey("legacy-turn")).toBe(group);
  expect(store.getUserContext(group)?.currentSessionId).toBe("source");
  expect(store.listSessionContextKeys("activated")).toEqual([group]);
  expect(store.listSessionContextKeys("linked")).toEqual(expect.arrayContaining([group, linkedGroup]));
  expect(store.listSessionContextKeys("topic-fork")).toEqual([topic]);
  expect(store.listSessionContextKeys("running")).toEqual([group]);
});

describe("StateStore runtime metadata", () => {
  test("keeps task metrics across reopen and separates branch totals from rollout size", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-task-metrics-"));
    tempDirectories.push(directory);
    const file = path.join(directory, "state.sqlite");
    const store = new StateStore(file);
    try {
      store.createSession({ localSessionId: "task", contextKey: "chat", agentName: "codex", cwd: directory, status: "ready" });
      store.saveTurnSnapshot("first", "task", { startedAt: 1, tokenUsageTotalCumulative: 200 });
      store.saveTurnSnapshot("second", "task", { startedAt: 2, tokenUsageTotalCumulative: 500 });
      store.saveTurnParent("first", "task", undefined);
      store.saveTurnParent("second", "task", "first");
      store.updateRuntimeSession("task", { runtimeKind: "codex", remoteSessionId: "thread", lastTurnId: "second" });
      expect(store.refreshTaskMetrics(store.getSession("task")!, "second", 4_096))
        .toEqual({ turnCount: 2, totalTokens: 500, storageBytes: 4_096 });
    } finally {
      store.close();
    }
    const reopened = new StateStore(file);
    stores.push(reopened);
    expect(JSON.parse(reopened.getTaskMetadata("task", "task-metrics", "thread")!))
      .toEqual({ head: "second", turnCount: 2, totalTokens: 500, storageBytes: 4_096 });

    reopened.updateRuntimeSession("task", { lastTurnId: "first" });
    const task = reopened.getSession("task")!;
    expect(reopened.refreshTaskMetrics(task, "first")).toEqual({ turnCount: 1, totalTokens: 200, storageBytes: 4_096 });
    reopened.refreshTaskMetrics(task, "second");
    expect(JSON.parse(reopened.getTaskMetadata("task", "task-metrics", "thread")!))
      .toEqual({ head: "first", turnCount: 1, totalTokens: 200, storageBytes: 4_096 });

    reopened.updateRuntimeSession("task", { remoteSessionId: "replacement" });
    expect(reopened.refreshTaskMetrics(reopened.getSession("task")!, "first").storageBytes).toBeUndefined();
  });

  test("recovers notification cards without a final answer but ignores empty ordinary turns", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-notification-delivery-"));
    tempDirectories.push(directory);
    const store = new StateStore(path.join(directory, "state.sqlite"));
    stores.push(store);
    store.createSession({ localSessionId: "s", contextKey: "c", agentName: "traex", cwd: directory, status: "ready" });
    store.saveTurnSnapshot("empty", "s", { status: "completed", finalResponse: "" }, "c");
    store.saveTurnSnapshot("notice", "s", { status: "completed", finalResponse: "",
      taskNotificationCard: [{ id: "note", text: "后台任务已完成" }] }, "c");
    expect(store.listUndeliveredCompletedTurns().map(({ turnId }) => turnId)).toEqual(["notice"]);
    store.markFinalDelivered("notice", []);
    expect(store.listUndeliveredCompletedTurns()).toEqual([]);
  });

  test("legacy submission records migrate conservatively and new stop boundaries survive reopen", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-legacy-submission-"));
    tempDirectories.push(directory);
    const file = path.join(directory, "state.sqlite");
    const legacy = new Database(file);
    legacy.exec(`CREATE TABLE turn_attempts (
      attempt_id TEXT PRIMARY KEY, local_session_id TEXT NOT NULL, context_key TEXT NOT NULL,
      prompt_text TEXT NOT NULL, local_image_paths_json TEXT NOT NULL DEFAULT '[]', message_id TEXT,
      reply_message_id TEXT, pending_turn_id TEXT, turn_id TEXT, recovered_from_turn_id TEXT,
      recovery_count INTEGER NOT NULL DEFAULT 0, retry_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    INSERT INTO turn_attempts(attempt_id, local_session_id, context_key, prompt_text, status, created_at, updated_at)
      VALUES ('legacy', 'task', 'chat', 'private prompt', 'accepted', '2026-11-07', '2026-11-07');`);
    legacy.close();
    const store = new StateStore(file);
    stores.push(store);
    expect(store.getTurnAttempt("legacy")).toMatchObject({ submissionState: "submission_unknown", executionGeneration: 0 });
    expect(store.prepareTurnAttemptRecovery("legacy")).toBeUndefined();
    expect(() => store.beginTurnAttemptSubmission("legacy")).toThrow();
    store.createTurnAttempt({ attemptId: "new", localSessionId: "task", contextKey: "chat", promptText: "new work" });
    store.requestSessionExecutionStop("task");
    const reopened = new StateStore(file);
    stores.push(reopened);
    expect(reopened.executionGeneration("task")).toBe(1);
    expect(() => reopened.beginTurnAttemptSubmission("new")).toThrow();
    expect(reopened.provenance.latestForAttempt("legacy")).toBeUndefined();
  });

  test("remembers even failed turn attempts when checking whether a task is pristine", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-empty-task-"));
    tempDirectories.push(directory);
    const file = path.join(directory, "state.sqlite");
    const first = new StateStore(file);
    first.createSession({ localSessionId: "s", contextKey: "c", agentName: "codex", cwd: directory, status: "ready" });
    expect(first.hasTurnAttemptsForSession("s")).toBe(false);
    first.createTurnAttempt({ attemptId: "a", localSessionId: "s", contextKey: "c", promptText: "hello" });
    first.updateTurnAttempt("a", { status: "failed" });
    first.close();
    const second = new StateStore(file);
    stores.push(second);
    expect(second.findIncompleteTurnAttemptForSession("s")).toBeUndefined();
    expect(second.hasTurnAttemptsForSession("s")).toBe(true);
    expect(second.hasTurnAttemptsForSession("other")).toBe(false);
  });

  test("persists pending Provider settings separately and removes them on archive", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-pending-settings-"));
    tempDirectories.push(directory);
    const file = path.join(directory, "state.sqlite");
    const first = new StateStore(file);
    first.createSession({ localSessionId: "s", contextKey: "c", agentName: "codex", cwd: directory, status: "running" });
    first.updateRuntimeSession("s", { modelProvider: "openai", model: "old-model" });
    const pending = { localSessionId: "s", contextKey: "c", messageId: "card", settings: {
      modelProvider: "azure", model: "new-model", reasoningEffort: "high", permissionMode: "auto" as const,
    } };
    first.savePendingProviderSettings(pending);
    first.savePendingProviderSettings({ ...pending, settings: { ...pending.settings, model: "chosen-model" } });
    first.close();
    const store = new StateStore(file);
    stores.push(store);
    expect(store.getSession("s")).toMatchObject({ modelProvider: "openai", model: "old-model" });
    expect(store.getPendingProviderSettings("s")?.settings.model).toBe("chosen-model");
    expect(store.listPendingProviderSettings()).toHaveLength(1);
    store.archiveSession("s");
    expect(store.getPendingProviderSettings("s")).toBeUndefined();
    expect(store.listPendingProviderSettings()).toEqual([]);
  });

  test("reads submitted message boundaries without full snapshots and isolates task, branch and topic", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-boundary-"));
    tempDirectories.push(directory);
    const store = new StateStore(path.join(directory, "state.sqlite"));
    stores.push(store);
    const seed = (message: string, turn: string, task: string, remote: string, context: string) => {
      store.saveTurnRuntimeOrigin(turn, task, "codex", remote);
      store.saveTurnSnapshot(turn, task, { status: "running", fullToolOutputs: { large: "x".repeat(10_000) } }, context);
      store.bindMessageToTurn(message, task, turn);
    };
    seed("current", "turn-current", "task", "remote", "topic");
    seed("old-branch", "turn-old", "task", "old-remote", "topic");
    seed("other-topic", "turn-topic", "task", "remote", "other-topic");
    seed("other-task", "turn-task", "other-task", "remote", "topic");
    store.enqueuePrompt({ promptId: "queued", localSessionId: "task", contextKey: "topic", text: "waiting", messageId: "not-submitted" });
    const parse = vi.spyOn(JSON, "parse");
    try {
      expect([...store.recentSubmittedMessageIds("task", "remote", "topic")]).toEqual(["current"]);
      expect(parse).not.toHaveBeenCalled();
    } finally {
      parse.mockRestore();
    }
    for (let i = 0; i < 205; i++) store.bindMessageToTurn(`bound-${i}`, "task", "turn-current");
    expect(store.recentSubmittedMessageIds("task", "remote", "topic").size).toBe(200);
  });


  test.each([false, true])("upgrades legacy recent-context receipts with existing rows=%s and survives reopen", (populated) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-legacy-context-"));
    tempDirectories.push(directory);
    const file = path.join(directory, "state.sqlite");
    const legacy = new Database(file);
    legacy.exec(`CREATE TABLE recent_context_receipts (
      local_session_id TEXT NOT NULL, remote_session_id TEXT NOT NULL,
      context_key TEXT NOT NULL, message_id TEXT NOT NULL,
      PRIMARY KEY (local_session_id, remote_session_id, context_key, message_id)
    )`);
    if (populated) legacy.prepare("INSERT INTO recent_context_receipts VALUES (?, ?, ?, ?)")
      .run("task", "remote", "topic", "old-context");
    legacy.close();
    const store = new StateStore(file);
    stores.push(store);
    store.bindMessageToTurn("old-context", "task", "old-turn");
    expect([...store.recentContextMessageIds("task", "remote", "topic")]).toEqual([]);
    store.bindMessageToTurn("prompt", "task", "turn");
    store.rememberRecentContextMessages("task", "remote", "topic", "prompt", ["new-context"]);
    expect([...store.recentContextMessageIds("task", "remote", "topic", false)]).toEqual(["new-context"]);
    const reopened = new StateStore(file);
    stores.push(reopened);
    expect([...reopened.recentContextMessageIds("task", "remote", "topic")]).toEqual(["new-context"]);
    const inspection = new Database(file, { readonly: true });
    try {
      expect(inspection.prepare("SELECT message_id FROM recent_context_receipts ORDER BY message_id").all())
        .toEqual(populated ? [{ message_id: "new-context" }, { message_id: "old-context" }] : [{ message_id: "new-context" }]);
    } finally { inspection.close(); }
    reopened.rememberRecentContextMessages("task", "remote", "topic", "prompt", ["old-context"]);
    expect([...reopened.recentContextMessageIds("task", "remote", "topic")].sort()).toEqual(["new-context", "old-context"]);
    expect(reopened.recentContextMessageIds("task", "remote", "another-topic").size).toBe(0);
  });

  test("persists bounded recent-context receipts scoped to task, remote branch and conversation", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-context-"));
    tempDirectories.push(directory);
    const file = path.join(directory, "state.sqlite");
    const store = new StateStore(file);
    store.bindMessageToTurn("prompt", "task", "turn");
    store.rememberRecentContextMessages("task", "remote", "topic", "prompt", ["a", "a", "b"]);
    expect([...store.recentContextMessageIds("task", "remote", "topic")].sort()).toEqual(["a", "b"]);
    expect(store.recentContextMessageIds("other-task", "remote", "topic").size).toBe(0);
    expect(store.recentContextMessageIds("task", "reset-remote", "topic").size).toBe(0);
    expect(store.recentContextMessageIds("task", "remote", "other-topic").size).toBe(0);
    store.enqueuePrompt({ promptId: "queued", localSessionId: "task", contextKey: "topic", text: "context", messageId: "queued-message" });
    store.rememberRecentContextMessages("task", "remote", "topic", "queued-message", ["queued-image"]);
    expect(store.recentContextMessageIds("task", "remote", "topic").has("queued-image")).toBe(true);
    expect(store.recentContextMessageIds("task", "remote", "topic", false).has("queued-image")).toBe(false);
    expect(store.recentContextMessageIds("task", "remote", "topic", false).has("a")).toBe(true);
    store.cancelQueuedPrompt("queued", "task");
    expect(store.recentContextMessageIds("task", "remote", "topic").has("queued-image")).toBe(false);
    store.rememberRecentContextMessages("task", "remote", "topic", "prompt", ["queued-image"]);
    expect(store.recentContextMessageIds("task", "remote", "topic").has("queued-image")).toBe(true);
    store.close();
    const reopened = new StateStore(file);
    stores.push(reopened);
    expect(reopened.recentContextMessageIds("task", "remote", "topic").has("a")).toBe(true);
    reopened.rememberRecentContextMessages("task", "remote", "topic", "prompt", Array.from({ length: 220 }, (_, i) => `m${i}`));
    const recent = reopened.recentContextMessageIds("task", "remote", "topic");
    expect(recent.size).toBe(200);
    expect(recent.has("m19")).toBe(false);
    expect(recent.has("m20")).toBe(true);
    expect(recent.has("m219")).toBe(true);
    expect(recent.has("a")).toBe(false);
  });


  test("exports only dialogue from the selected completed branch and inherited ancestry", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const store = new StateStore(path.join(directory, "state.sqlite"));
    stores.push(store);
    store.getOrCreateUserContext("chat_id:test", "acp");
    store.createSession({ localSessionId: "branch", contextKey: "chat_id:test", agentName: "acp", cwd: directory, status: "ready" });
    const answer = "full answer".repeat(2_000);
    store.saveTurnSnapshot("root", "source", { status: "completed", prompt: "first", finalResponse: answer, startedAt: 1,
      activities: [{ kind: "reasoning", text: "excluded thinking" }, { kind: "user", text: "followup" }, { kind: "assistant", text: "excluded commentary" }],
      fullToolOutputs: { command: "excluded output".repeat(10_000) },
    });
    store.audit("chat_id:test", "session_forked", { forkedLocalSessionId: "branch", sourceTurnId: "root" });
    store.saveTurnSnapshot("discarded", "branch", { status: "completed", prompt: "discarded", startedAt: 2 });
    store.saveTurnParent("discarded", "branch", "root");
    store.saveTurnSnapshot("selected", "branch", { status: "completed", prompt: "second", finalResponse: "done", startedAt: 3 });
    store.saveTurnParent("selected", "branch", "root");
    store.saveTurnSnapshot("active", "branch", { status: "running", prompt: "active prompt", startedAt: 4 });
    store.updateRuntimeSession("branch", { lastTurnId: "selected", lastTurnStatus: "completed" });
    const parse = vi.spyOn(JSON, "parse");
    try {
      expect([...store.readConversation("branch")]).toEqual([
        { turnId: "root", messages: [{ role: "user", text: "first" }, { role: "user", text: "followup" }, { role: "assistant", text: answer }] },
        { turnId: "selected", messages: [{ role: "user", text: "second" }, { role: "assistant", text: "done" }] },
      ]);
      expect([...store.readConversation("branch", "root")]).toHaveLength(1);
      store.updateRuntimeSession("branch", { lastTurnId: "root", lastTurnStatus: "completed" });
      expect([...store.readConversation("branch")].map((turn) => turn.turnId)).toEqual(["root"]);
      store.saveTurnParent("active", "branch", "root");
      store.updateRuntimeSession("branch", { lastTurnId: "active", lastTurnStatus: "running" });
      expect([...store.readConversation("branch")].map((turn) => turn.turnId)).toEqual(["root"]);
      expect(() => [...store.readConversation("branch", "active")]).toThrow("不完整");
      expect([...store.readConversation("empty")]).toEqual([]);
      expect(parse.mock.calls.some(([text]) => text.includes("excluded output"))).toBe(false);
    } finally {
      parse.mockRestore();
    }
  });

  test("reads graph indexes and prompt summaries without parsing complete snapshots", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const store = new StateStore(path.join(directory, "state.sqlite"));
    stores.push(store);
    store.getOrCreateUserContext("chat_id:test", "codex");
    store.createSession({ localSessionId: "large", contextKey: "chat_id:test", agentName: "codex", cwd: directory, status: "ready" });
    for (let i = 1; i <= 20; i++) {
      store.saveTurnSnapshot(`turn_${i}`, "large", {
        turnId: `turn_${i}`, status: "completed", prompt: `Prompt ${i}`,
        startedAt: i, completedAt: i + 1, activities: [{ output: "large-output".repeat(10_000) }],
      }, "chat_id:test");
    }
    const parse = vi.spyOn(JSON, "parse");
    try {
      const index = store.listTaskTurnGraphIndex("large");
      expect(index).toHaveLength(20);
      expect(index[0]).toMatchObject({ turnId: "turn_20", parentTurnId: "turn_19" });
      expect(index[0]).not.toHaveProperty("snapshot");
      expect(store.countTaskTurns("large")).toBe(20);
      expect(store.getTurnPromptSummary("turn_20")).toMatchObject({ prompt: "Prompt 20", completedAt: 21 });
      expect(parse.mock.calls.some(([value]) => value.includes("large-output"))).toBe(false);
    } finally {
      parse.mockRestore();
    }
  });

  test("persists and replaces compact card action bindings", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const dbPath = path.join(directory, "state.sqlite");
    const first = new StateStore(dbPath);
    stores.push(first);

    first.upsertCardActionBindings("message-1", [
      { token: "token-a", value: { action: "session_switch", sessionId: "task-a" } },
      { token: "token-b", value: { action: "session_status", sessionId: "task-b" } },
    ]);
    first.close();
    stores.pop();

    const second = new StateStore(dbPath);
    stores.push(second);
    expect(second.getCardActionBinding("message-1", "token-a")).toEqual({
      action: "session_switch",
      sessionId: "task-a",
    });
    second.upsertCardActionBindings("message-1", [{
      token: "token-c",
      value: { action: "session_page", page: "1" },
    }]);
    second.retainCardActionBindings("message-1", ["token-c"]);
    expect(second.getCardActionBinding("message-1", "token-a")).toBeUndefined();
    expect(second.getCardActionBinding("message-1", "token-c")).toEqual({
      action: "session_page",
      page: "1",
    });
  });

  test("persists Goal card deliveries across store restarts", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const dbPath = path.join(directory, "state.sqlite");
    const first = new StateStore(dbPath);
    stores.push(first);

    first.saveGoalCardDelivery("session-1", "chat_id:c1", "message-1");
    first.saveGoalCardDelivery("session-1", "chat_id:c2", "message-2");
    expect(first.getGoalCardDelivery("session-1", "chat_id:c1")).toMatchObject({
      localSessionId: "session-1",
      contextKey: "chat_id:c1",
      messageId: "message-1",
    });
    first.close();
    stores.pop();

    const second = new StateStore(dbPath);
    stores.push(second);
    expect(second.listGoalCardDeliveries("session-1")).toMatchObject([
      { contextKey: "chat_id:c1", messageId: "message-1" },
      { contextKey: "chat_id:c2", messageId: "message-2" },
    ]);
  });

  test("lists all persisted user contexts in creation order", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const store = new StateStore(path.join(directory, "state.sqlite"));
    stores.push(store);

    store.getOrCreateUserContext("chat_id:c1", "codex");
    store.getOrCreateUserContext("console:local", "codex");

    expect(store.listUserContexts().map((context) => context.contextKey)).toEqual([
      "chat_id:c1",
      "console:local",
    ]);
  });

  test("persists a project binding on a taskless chat context", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const dbPath = path.join(directory, "state.sqlite");
    const projectCwd = path.join(directory, "project");
    const first = new StateStore(dbPath);
    stores.push(first);

    first.getOrCreateUserContext("chat_id:new_group", "codex");
    first.setBoundProjectCwd("chat_id:new_group", projectCwd);
    expect(first.getUserContext("chat_id:new_group")).toMatchObject({
      currentSessionId: undefined,
      boundProjectCwd: projectCwd,
    });
    first.close();
    stores.pop();

    const second = new StateStore(dbPath);
    stores.push(second);
    expect(second.getUserContext("chat_id:new_group")?.boundProjectCwd).toBe(projectCwd);
  });

  test("persists Feishu chat types independently from task contexts", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const store = new StateStore(path.join(directory, "state.sqlite"));
    stores.push(store);

    store.recordChatContext("chat_id:private", "p2p");
    store.recordChatContext("chat_id:group", "group");
    store.markChatActive("chat_id:private", new Date("2026-07-20T12:00:00.000Z"));

    expect(store.listChatContexts("p2p")).toMatchObject([
      { contextKey: "chat_id:private", chatType: "p2p" },
    ]);
    expect(store.listChatContexts("group")).toMatchObject([
      { contextKey: "chat_id:group", chatType: "group" },
    ]);
    expect(store.listRecentlyActiveChatContexts(new Date("2026-07-20T00:00:00.000Z"))).toMatchObject([
      { contextKey: "chat_id:private", chatType: "p2p", lastActivityAt: "2026-07-20T12:00:00.000Z" },
    ]);
  });

  test("persists group creation identity across incoming messages, group renames and restarts", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const dbPath = path.join(directory, "state.sqlite");
    const first = new StateStore(dbPath);
    first.recordChatContext("chat_id:bot", "group", "Original", "cli_bot");
    first.recordChatContext("chat_id:bot", "group");
    first.recordChatContext("chat_id:bot", "group", "Renamed");
    first.recordChatContext("chat_id:manual", "group", "Renamed");
    first.close();
    const store = new StateStore(dbPath);
    stores.push(store);
    expect(store.getChatContext("chat_id:bot")).toMatchObject({ name: "Renamed", createdByAppId: "cli_bot" });
    expect(store.getChatContext("chat_id:manual")?.createdByAppId).toBe("");
    store.removeChatContext("chat_id:bot");
    store.recordChatContext("chat_id:bot", "group");
    expect(store.getChatContext("chat_id:bot")?.createdByAppId).toBe("");
  });

  test("persists the group mention requirement across store restarts", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const dbPath = path.join(directory, "state.sqlite");
    const first = new StateStore(dbPath);
    stores.push(first);

    first.recordChatContext("chat_id:group", "group");
    first.setChatRequiresMention("chat_id:group", true);
    expect(first.chatRequiresMention("chat_id:group")).toBe(true);
    expect(first.getChatContext("chat_id:group")).toMatchObject({
      chatType: "group",
      requiresMention: true,
    });
    first.close();
    stores.pop();

    const second = new StateStore(dbPath);
    stores.push(second);
    expect(second.chatRequiresMention("chat_id:group")).toBe(true);
    second.setChatRequiresMention("chat_id:group", false);
    expect(second.chatRequiresMention("chat_id:group")).toBe(false);
  });

  test("removes a dissolved group and all of its topic bindings", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const store = new StateStore(path.join(directory, "state.sqlite"));
    stores.push(store);
    const group = "chat_id:oc_group_with_underscore";
    const topic = `${group}:thread_id:omt_topic`;

    store.recordChatContext(group, "group");
    store.getOrCreateUserContext(group, "codex");
    store.getOrCreateUserContext(topic, "codex");
    store.createSession({
      localSessionId: "group_task",
      contextKey: group,
      agentName: "codex",
      cwd: directory,
      status: "ready",
    });
    store.createSession({
      localSessionId: "topic_task",
      contextKey: topic,
      agentName: "codex",
      cwd: directory,
      status: "ready",
    });
    store.recordChatContext("chat_id:oc_other", "group");

    expect(store.removeChatContext(group).sort()).toEqual(["group_task", "topic_task"]);

    expect(store.getChatContext(group)).toBeUndefined();
    expect(store.getUserContext(group)).toBeUndefined();
    expect(store.getUserContext(topic)).toBeUndefined();
    expect(store.listSessions(group)).toEqual([]);
    expect(store.listSessions(topic)).toEqual([]);
    expect(store.getChatContext("chat_id:oc_other")).toBeDefined();
    expect(store.getSession("group_task")).toBeDefined();
    expect(store.getSession("topic_task")).toBeDefined();
  });

  test("adds activity tracking to an existing chat context table", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const dbPath = path.join(directory, "state.sqlite");
    const legacy = new Database(dbPath);
    legacy.exec(`
      CREATE TABLE chat_contexts (
        context_key TEXT PRIMARY KEY,
        chat_type TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO chat_contexts VALUES (
        'chat_id:private', 'p2p',
        '2026-07-20T00:00:00.000Z', '2026-07-20T00:00:00.000Z'
      );
    `);
    legacy.close();

    const store = new StateStore(dbPath);
    stores.push(store);
    store.markChatActive("chat_id:private", new Date("2026-07-20T12:00:00.000Z"));
    store.recordChatContext("chat_id:private", "p2p");
    expect(store.getChatContext("chat_id:private")?.createdByAppId).toBeUndefined();
    for (const kind of ["session_switch_group", "workspace_task_group_created"]) {
      store.audit("workspace:task", kind, { groupContextKey: "chat_id:" + kind });
      expect(store.hasGroupCreationAudit("chat_id:" + kind)).toBe(true);
    }
    store.audit("chat_id:other", "session_forked", { groupContextKey: "chat_id:other" });
    expect(store.hasGroupCreationAudit("chat_id:other")).toBe(false);

    expect(store.listRecentlyActiveChatContexts(new Date("2026-07-20T00:00:00.000Z"))).toMatchObject([
      {
        contextKey: "chat_id:private",
        requiresMention: false,
        lastActivityAt: "2026-07-20T12:00:00.000Z",
      },
    ]);
  });

  test("persists the previous task and toggles it when the current task changes", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const dbPath = path.join(directory, "state.sqlite");
    const first = new StateStore(dbPath);
    stores.push(first);

    first.getOrCreateUserContext("chat_id:c1", "codex");
    first.setCurrentSession("chat_id:c1", "s1");
    first.setCurrentSession("chat_id:c1", "s2");
    expect(first.getOrCreateUserContext("chat_id:c1", "codex")).toMatchObject({
      currentSessionId: "s2",
      previousSessionId: "s1",
    });
    first.close();
    stores.pop();

    const second = new StateStore(dbPath);
    stores.push(second);
    expect(second.getOrCreateUserContext("chat_id:c1", "codex")).toMatchObject({
      currentSessionId: "s2",
      previousSessionId: "s1",
    });
    second.setCurrentSession("chat_id:c1", "s1");
    expect(second.getOrCreateUserContext("chat_id:c1", "codex")).toMatchObject({
      currentSessionId: "s1",
      previousSessionId: "s2",
    });
  });

  test("archives a task and clears every current or previous context reference", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const store = new StateStore(path.join(directory, "state.sqlite"));
    stores.push(store);

    store.getOrCreateUserContext("chat_id:first", "codex");
    store.getOrCreateUserContext("chat_id:second", "codex");
    store.createSession({
      localSessionId: "archived",
      contextKey: "chat_id:first",
      agentName: "codex",
      cwd: directory,
      status: "ready",
    });
    store.createSession({
      localSessionId: "remaining",
      contextKey: "chat_id:second",
      agentName: "codex",
      cwd: directory,
      status: "ready",
    });
    store.setCurrentSession("chat_id:first", "archived");
    store.attachSessionToContext("chat_id:second", "archived");
    store.setCurrentSession("chat_id:second", "archived");
    store.setCurrentSession("chat_id:second", "remaining");

    store.archiveSession("archived");

    expect(store.getSession("archived")?.status).toBe("closed");
    expect(store.getUserContext("chat_id:first")?.currentSessionId).toBeUndefined();
    expect(store.getUserContext("chat_id:second")).toMatchObject({
      currentSessionId: "remaining",
      previousSessionId: undefined,
    });
  });

  test("allocates persistent fork title sequences by root title", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const dbPath = path.join(directory, "state.sqlite");
    const first = new StateStore(dbPath);
    stores.push(first);

    expect(first.nextForkTitle("Inspect sessions")).toBe("Inspect sessions（分支 1）");
    expect(first.nextForkTitle("Inspect sessions（分支 1）")).toBe("Inspect sessions（分支 2）");
    expect(first.nextForkTitle("Another task")).toBe("Another task（分支 1）");
    first.close();
    stores.pop();

    const second = new StateStore(dbPath);
    stores.push(second);
    expect(second.nextForkTitle("Inspect sessions")).toBe("Inspect sessions（分支 3）");
  });

  test("persists queued prompts in FIFO order and cancels individual entries", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-queue-"));
    tempDirectories.push(directory);
    const dbPath = path.join(directory, "state.sqlite");
    const first = new StateStore(dbPath);
    stores.push(first);

    first.enqueuePrompt({
      promptId: "prompt_1",
      localSessionId: "session_1",
      contextKey: "chat_id:c1",
      text: "first",
      messageId: "message_1",
    });
    first.enqueuePrompt({
      promptId: "prompt_2",
      localSessionId: "session_1",
      contextKey: "chat_id:c1",
      text: "second",
      displayPrompt: "Second display title",
      localImagePaths: ["D:\\images\\one.png"],
      replyMessageId: "reply_2",
    });
    first.enqueuePrompt({
      promptId: "prompt_other",
      localSessionId: "session_2",
      contextKey: "chat_id:c2",
      text: "other",
    });

    expect(first.listQueuedPromptSessionIds()).toEqual(["session_1", "session_2"]);
    expect(first.countQueuedPrompts("session_1")).toBe(2);
    expect(first.listQueuedPrompts("session_1").map((prompt) => prompt.promptId)).toEqual([
      "prompt_1",
      "prompt_2",
    ]);
    expect(first.cancelQueuedPrompt("prompt_1", "session_2")).toBeUndefined();
    expect(first.cancelQueuedPrompt("prompt_1", "session_1")).toMatchObject({
      text: "first",
      messageId: "message_1",
    });
    first.close();
    stores.pop();

    const second = new StateStore(dbPath);
    stores.push(second);
    expect(second.takeNextQueuedPrompt("session_1")).toMatchObject({
      promptId: "prompt_2",
      displayPrompt: "Second display title",
      localImagePaths: ["D:\\images\\one.png"],
      replyMessageId: "reply_2",
    });
    expect(second.countQueuedPrompts("session_1")).toBe(0);
    expect(second.takeNextQueuedPrompt("session_1")).toBeUndefined();
  });

  test("persists Codex thread settings", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const store = new StateStore(path.join(directory, "state.sqlite"));
    stores.push(store);
    store.createSession({
      localSessionId: "s1",
      contextKey: "chat_id:c1",
      agentName: "codex",
      cwd: process.cwd(),
      status: "ready",
    });

    store.updateRuntimeSession("s1", {
      runtimeKind: "codex",
      remoteSessionId: "thr_1",
      title: "Show startup metadata",
      modelProvider: "azure",
      model: "gpt-test",
      reasoningEffort: "high",
      permissionMode: "auto",
    });

    expect(store.getSession("s1")).toMatchObject({
      runtimeKind: "codex",
      remoteSessionId: "thr_1",
      title: "Show startup metadata",
      modelProvider: "azure",
      model: "gpt-test",
      reasoningEffort: "high",
      permissionMode: "auto",
    });
    expect(store.findSessionByRemoteSessionId("thr_1", "chat_id:c1")?.localSessionId).toBe("s1");
    expect(store.findSessionByRemoteSessionId("thr_1", "chat_id:other")).toBeUndefined();
  });

  test("allows different Agents to persist the same remote task id without merging", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const store = new StateStore(path.join(directory, "state.sqlite"));
    stores.push(store);
    for (const [localSessionId, agentName] of [["codex_task", "codex"], ["traex_task", "traex"]] as const) {
      store.createSession({
        localSessionId,
        contextKey: "chat_id:c1",
        agentName,
        cwd: process.cwd(),
        status: "ready",
      });
      store.updateRuntimeSession(localSessionId, {
        runtimeKind: "codex",
        remoteSessionId: "shared_remote",
      });
    }

    expect(store.findSessionByRemoteSessionId("shared_remote", undefined, "codex")?.localSessionId)
      .toBe("codex_task");
    expect(store.findSessionByRemoteSessionId("shared_remote", undefined, "traex")?.localSessionId)
      .toBe("traex_task");
    expect(store.listAllSessions().filter((session) => session.remoteSessionId === "shared_remote"))
      .toHaveLength(2);
  });

  test("migrates duplicate remote tasks into one canonical task with multiple context links", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const dbPath = path.join(directory, "state.sqlite");
    const legacy = new Database(dbPath);
    legacy.exec(`
      CREATE TABLE user_contexts (
        context_key TEXT PRIMARY KEY,
        default_agent TEXT NOT NULL,
        current_session_id TEXT,
        previous_session_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE sessions (
        local_session_id TEXT PRIMARY KEY,
        context_key TEXT NOT NULL,
        agent_name TEXT NOT NULL,
        cwd TEXT NOT NULL,
        acp_session_id TEXT,
        runtime_kind TEXT,
        remote_session_id TEXT,
        title TEXT,
        model TEXT,
        reasoning_effort TEXT,
        permission_mode TEXT,
        last_turn_id TEXT,
        last_turn_status TEXT,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE turn_snapshots (
        turn_id TEXT PRIMARY KEY,
        local_session_id TEXT NOT NULL,
        snapshot_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO sessions VALUES
        ('canonical', 'chat_id:first', 'codex', 'D:\\work', NULL, 'codex', 'shared_remote', 'Shared', 'gpt', 'high', 'auto', 'turn_old', 'cancelled', 'ready', '2026-07-17T00:00:00.000Z', '2026-07-17T01:00:00.000Z'),
        ('duplicate', 'chat_id:second', 'codex', 'D:\\work', NULL, 'codex', 'shared_remote', 'Shared', 'gpt', 'xhigh', 'auto', 'turn_new', 'failed', 'failed', '2026-07-18T00:00:00.000Z', '2026-07-18T01:00:00.000Z');
      INSERT INTO user_contexts VALUES
        ('chat_id:first', 'codex', 'canonical', NULL, '2026-07-17T00:00:00.000Z', '2026-07-17T00:00:00.000Z'),
        ('chat_id:second', 'codex', 'duplicate', NULL, '2026-07-18T00:00:00.000Z', '2026-07-18T00:00:00.000Z');
      INSERT INTO turn_snapshots VALUES
        ('turn_old', 'canonical', '{"sessionId":"canonical","turnId":"turn_old","status":"cancelled"}', '2026-07-17T01:00:00.000Z'),
        ('turn_new', 'duplicate', '{"sessionId":"duplicate","turnId":"turn_new","status":"failed"}', '2026-07-18T01:00:00.000Z');
    `);
    legacy.close();

    const store = new StateStore(dbPath);
    stores.push(store);

    expect(store.listAllSessions().filter((session) => session.remoteSessionId === "shared_remote"))
      .toHaveLength(1);
    expect(store.getSession("canonical")).toMatchObject({
      remoteSessionId: "shared_remote",
      lastTurnId: "turn_new",
      lastTurnStatus: "failed",
      status: "failed",
      reasoningEffort: "xhigh",
    });
    expect(store.getSession("duplicate")).toBeUndefined();
    expect(store.getUserContext("chat_id:second")?.currentSessionId).toBe("canonical");
    expect(store.getSessionForContext("canonical", "chat_id:first")).toBeDefined();
    expect(store.getSessionForContext("canonical", "chat_id:second")).toBeDefined();
    expect(store.getTurnSnapshot("turn_new")).toMatchObject({ sessionId: "canonical", status: "failed" });
    expect(store.getTurnContextKey("turn_old")).toBe("chat_id:first");
    expect(store.getTurnContextKey("turn_new")).toBe("chat_id:second");

    store.createSession({
      localSessionId: "another",
      contextKey: "chat_id:third",
      agentName: "codex",
      cwd: "D:\\work",
      status: "ready",
    });
    expect(() => store.updateRuntimeSession("another", { remoteSessionId: "shared_remote" })).toThrow();
  });

  test("reports global task and delivery activity for CLI management", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const store = new StateStore(path.join(directory, "state.sqlite"));
    stores.push(store);
    store.createSession({
      localSessionId: "running",
      contextKey: "chat_id:c1",
      agentName: "codex",
      cwd: process.cwd(),
      status: "running",
    });
    store.createSession({
      localSessionId: "waiting-delivery",
      contextKey: "chat_id:c2",
      agentName: "codex",
      cwd: process.cwd(),
      status: "ready",
    });
    store.createSession({
      localSessionId: "queued",
      contextKey: "chat_id:c3",
      agentName: "codex",
      cwd: process.cwd(),
      status: "ready",
    });
    store.enqueuePrompt({
      promptId: "queued_prompt",
      localSessionId: "queued",
      contextKey: "chat_id:c3",
      text: "run after restart blocker",
    });
    store.updateRuntimeSession("waiting-delivery", { lastTurnId: "turn_2", lastTurnStatus: "completed" });
    store.saveTurnSnapshot("turn_2", "waiting-delivery", {
      status: "completed",
      finalResponse: "done",
    });
    store.saveTurnDelivery("turn_2", { progressMessageId: "om_progress" });
    store.claimInboundEvent("message_1", "message");

    expect(store.listAllSessions().map((session) => session.localSessionId)).toEqual(
      expect.arrayContaining(["running", "waiting-delivery"]),
    );
    expect(store.getServerActivityState()).toMatchObject({
      runningSessions: 2,
      pendingFinalDeliveries: 1,
      latestInboundAt: expect.any(String),
    });
  });

  test("stores bounded turn snapshots and final delivery state", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const store = new StateStore(path.join(directory, "state.sqlite"));
    stores.push(store);

    store.saveTurnSnapshot("turn_1", "s1", { status: "completed", summary: "done" });
    store.saveTurnDelivery("turn_1", { progressMessageId: "om_progress" });
    store.saveFinalDeliveryProgress("turn_1", ["om_part_1"]);
    store.markFinalDelivered("turn_1", ["om_final"]);

    expect(store.getTurnSnapshot("turn_1")).toEqual({ status: "completed", summary: "done" });
    expect(store.getTurnDelivery("turn_1")).toMatchObject({
      progressMessageId: "om_progress",
      finalMessageIds: ["om_final"],
      finalDelivered: true,
    });
  });

  test("keeps the first App Server thread origin recorded for a turn", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const dbPath = path.join(directory, "state.sqlite");
    const first = new StateStore(dbPath);
    stores.push(first);

    first.saveTurnRuntimeOrigin("turn_1", "session_1", "codex", "thread_original");
    first.saveTurnRuntimeOrigin("turn_1", "session_1", "codex", "thread_rebound");
    expect(first.getTurnRuntimeOrigin("turn_1")).toMatchObject({
      turnId: "turn_1",
      localSessionId: "session_1",
      agentName: "codex",
      remoteSessionId: "thread_original",
    });

    first.close();
    stores.pop();
    const second = new StateStore(dbPath);
    stores.push(second);
    expect(second.getTurnRuntimeOrigin("turn_1")?.remoteSessionId).toBe("thread_original");
  });

  test("finds the latest completed turn owned by a session in one context", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const store = new StateStore(path.join(directory, "state.sqlite"));
    stores.push(store);

    store.saveTurnSnapshot("turn_anchor", "source", {
      status: "completed",
      completedAt: 500,
    }, "chat_id:c1");
    store.saveTurnSnapshot("turn_topic_running", "topic", {
      status: "running",
      startedAt: 600,
    }, "chat_id:c1:thread_id:t1");
    store.saveTurnSnapshot("turn_topic_old", "topic", {
      status: "completed",
      completedAt: 200,
    }, "chat_id:c1:thread_id:t1");
    store.saveTurnSnapshot("turn_topic_latest", "topic", {
      status: "completed",
      completedAt: 400,
    }, "chat_id:c1:thread_id:t1");
    store.saveTurnSnapshot("turn_other_topic", "topic", {
      status: "completed",
      completedAt: 700,
    }, "chat_id:c1:thread_id:t2");

    expect(store.findLatestCompletedTurnId("topic", "chat_id:c1:thread_id:t1"))
      .toBe("turn_topic_latest");
    expect(store.findLatestCompletedTurnId("source", "chat_id:c1:thread_id:t1"))
      .toBeUndefined();
  });

  test("pages completed turn snapshots by completion time within one task context", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const store = new StateStore(path.join(directory, "state.sqlite"));
    stores.push(store);

    for (let index = 1; index <= 12; index += 1) {
      store.saveTurnSnapshot(`turn_${index}`, "session_1", {
        turnId: `turn_${index}`,
        status: "completed",
        completedAt: index * 1_000,
      }, "chat_id:c1");
    }
    store.saveTurnSnapshot("turn_running", "session_1", {
      turnId: "turn_running",
      status: "running",
      startedAt: 99_000,
    }, "chat_id:c1");
    store.saveTurnSnapshot("turn_other_context", "session_1", {
      turnId: "turn_other_context",
      status: "completed",
      completedAt: 100_000,
    }, "chat_id:c2");

    expect(store.countCompletedTurnSnapshots("session_1", "chat_id:c1")).toBe(12);
    expect(store.findLatestCompletedTurnId("session_1", "chat_id:c1")).toBe("turn_12");
    expect(store.findLatestCompletedTurnId("session_1")).toBe("turn_other_context");
    expect(store.findLatestCompletedTurnId("missing_session")).toBeUndefined();
    expect(store.listCompletedTurnSnapshots("session_1", "chat_id:c1", 10).map((turn) => turn.turnId))
      .toEqual(["turn_12", "turn_11", "turn_10", "turn_9", "turn_8", "turn_7", "turn_6", "turn_5", "turn_4", "turn_3"]);
    expect(store.listCompletedTurnSnapshots("session_1", "chat_id:c1", 10, 10).map((turn) => turn.turnId))
      .toEqual(["turn_2", "turn_1"]);
  });

  test("backfills Reset branches with their selected parent turn", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const store = new StateStore(path.join(directory, "state.sqlite"));
    stores.push(store);
    const now = Date.now();
    const saveCompleted = (turnId: string, startedAt: number) => store.saveTurnSnapshot(turnId, "session_1", {
      turnId,
      status: "completed",
      startedAt,
      completedAt: startedAt + 100,
    }, "chat_id:c1");

    saveCompleted("turn_8", now - 4_000);
    saveCompleted("turn_7", now - 3_000);
    saveCompleted("turn_6", now - 2_000);
    store.audit("chat_id:c1", "session_reset_to_turn", {
      localSessionId: "session_1",
      resetTurnId: "turn_8",
      forkedRemoteSessionId: "thread_reset",
    });
    store.saveTurnParent("turn_5", "session_1");
    saveCompleted("turn_5", now + 1_000);

    expect(store.listCompletedTurnGraph("session_1", "chat_id:c1").map((turn) => ({
      turnId: turn.turnId,
      parentTurnId: turn.parentTurnId,
    }))).toEqual([
      { turnId: "turn_5", parentTurnId: "turn_8" },
      { turnId: "turn_6", parentTurnId: "turn_7" },
      { turnId: "turn_7", parentTurnId: "turn_8" },
      { turnId: "turn_8", parentTurnId: undefined },
    ]);
    expect(store.workspaceRemovedTurns("session_1","turn_5")).toMatchObject([
      { anchor: "turn_8", ids: ["turn_7","turn_6"] },
    ]);
  });

  test("isolates reset history from 76 older snapshots when resending a stopped prompt", () => {
    const store = new StateStore(":memory:");
    stores.push(store);
    const task = "edited", context = "chat_id:c1";
    const save = (turnId:string, parent:string | undefined, status:string) => {
      store.saveTurnSnapshot(turnId, task, {turnId,status,startedAt:Date.now()-1_000}, context);
      store.saveTurnParent(turnId, task, parent);
    };
    save("kept",undefined,"completed");
    for (let i = 0; i < 75; i++) save("orphan_"+i,"kept","failed");
    save("old","kept","completed");
    store.saveTurnRuntimeOrigin("old",task,"codex","first");
    store.audit(context,"session_reset_to_turn",{localSessionId:task,previousRemoteSessionId:"first",resetTurnId:"kept"});
    save("stopped","kept","cancelled");
    store.saveTurnRuntimeOrigin("stopped",task,"codex","second");
    store.audit(context,"session_reset_to_turn",{localSessionId:task,previousRemoteSessionId:"second",resetTurnId:"kept"});
    save("replacement","kept","running");
    expect(store.workspaceRemovedTurns(task,"replacement")).toMatchObject([
      {anchor:"kept",ids:["old"]}, {anchor:"kept",ids:["stopped"]},
    ]);
  });

  test("includes the inherited Fork ancestry in a task Turn graph across contexts", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const store = new StateStore(path.join(directory, "state.sqlite"));
    stores.push(store);

    store.saveTurnSnapshot("turn_root", "source", {
      sessionId: "source",
      turnId: "turn_root",
      status: "completed",
      completedAt: 100,
    }, "chat_id:source");
    store.saveTurnParent("turn_root", "source");
    store.saveTurnSnapshot("turn_anchor", "source", {
      sessionId: "source",
      turnId: "turn_anchor",
      status: "completed",
      completedAt: 200,
    }, "chat_id:source");
    store.saveTurnParent("turn_anchor", "source", "turn_root");
    store.saveTurnSnapshot("turn_source_later", "source", {
      sessionId: "source",
      turnId: "turn_source_later",
      status: "completed",
      completedAt: 300,
    }, "chat_id:source");
    store.saveTurnParent("turn_source_later", "source", "turn_anchor");
    store.audit("chat_id:fork-topic", "thread_forked", {
      sourceLocalSessionId: "source",
      sourceTurnId: "turn_anchor",
      forkedLocalSessionId: "forked",
    });

    expect(store.listTaskTurnGraph("forked").map((turn) => turn.turnId))
      .toEqual(["turn_anchor", "turn_root"]);

    store.saveTurnSnapshot("turn_forked", "forked", {
      sessionId: "forked",
      turnId: "turn_forked",
      status: "completed",
      completedAt: 400,
    }, "chat_id:new-group");
    store.saveTurnParent("turn_forked", "forked", "turn_anchor");

    expect(store.listTaskTurnGraph("forked").map((turn) => turn.turnId))
      .toEqual(["turn_forked", "turn_anchor", "turn_root"]);
  });

  test("checks linked multi-level Fork ancestry without rebuilding parent links", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const dbPath = path.join(directory, "state.sqlite");
    const store = new StateStore(dbPath);
    stores.push(store);
    for (const [turnId, sessionId, parent] of [
      ["root", "source", undefined],
      ["anchor", "source", "root"],
      ["branch", "fork", "anchor"],
      ["local", "nested-fork", "branch"],
    ] as const) {
      store.saveTurnSnapshot(turnId, sessionId, { status: "completed" });
      store.saveTurnParent(turnId, sessionId, parent);
    }
    store.audit("chat_id:fork", "session_forked", {
      forkedLocalSessionId: "fork", sourceTurnId: "anchor",
    });
    store.audit("chat_id:nested", "thread_forked", {
      forkedLocalSessionId: "nested-fork", sourceTurnId: "branch",
    });
    const db = new Database(dbPath);
    try {
      db.exec(`CREATE TRIGGER reject_parent_rebuild BEFORE INSERT ON turn_parent_links
        BEGIN SELECT RAISE(ABORT, 'History membership must not rebuild linked ancestry'); END`);
    } finally {
      db.close();
    }

    expect(store.hasTaskHistoryTurn("nested-fork", "local")).toBe(true);
    expect(store.hasTaskHistoryTurn("nested-fork", "branch")).toBe(true);
    expect(store.hasTaskHistoryTurn("nested-fork", "anchor")).toBe(true);
    expect(store.hasTaskHistoryTurn("nested-fork", "root")).toBe(true);
    expect(store.hasTaskHistoryTurn("nested-fork", "missing")).toBe(false);
  });

  test("preserves legacy Reset and Fork membership without requiring a graph read first", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const store = new StateStore(path.join(directory, "state.sqlite"));
    stores.push(store);
    const now = Date.now();
    for (const [turnId, startedAt] of [["root", now - 3_000], ["discarded", now - 2_000], ["reset-branch", now + 1_000]] as const) {
      store.saveTurnSnapshot(turnId, "source", { status: "completed", startedAt });
    }
    store.audit("chat_id:source", "session_reset_to_turn", {
      localSessionId: "source", resetTurnId: "root",
    });
    store.audit("chat_id:fork", "thread_forked", {
      forkedLocalSessionId: "fork", sourceTurnId: "reset-branch",
    });
    store.saveTurnSnapshot("later", "source", { status: "completed", startedAt: now + 2_000 });
    store.saveTurnSnapshot("running", "fork", { status: "running" });
    store.saveTurnSnapshot("failed", "fork", { status: "failed" });
    store.saveTurnSnapshot("unrelated", "other", { status: "completed" });

    for (const [turnId, expected] of [
      ["reset-branch", true], ["root", true], ["discarded", false], ["later", false],
      ["running", false], ["failed", false], ["unrelated", false], ["missing", false],
    ] as const) {
      expect(store.hasTaskHistoryTurn("fork", turnId), turnId).toBe(expected);
    }
    expect(store.listTaskTurnGraph("fork").map((turn) => turn.turnId)).toEqual(["reset-branch", "root"]);
    expect(store.hasTaskHistoryTurn("source", "discarded")).toBe(true);
  });

  test("finds legacy cross-session Reset parents without a Fork audit record", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const dbPath = path.join(directory, "state.sqlite");
    const store = new StateStore(dbPath);
    stores.push(store);
    store.saveTurnSnapshot("root", "source", { status: "completed", startedAt: 100 });
    store.audit("chat_id:reset", "session_reset_to_turn", {
      localSessionId: "reset", resetTurnId: "root",
    });
    store.saveTurnSnapshot("after-reset", "reset", { status: "completed", startedAt: Date.now() + 1_000 });
    store.saveTurnParent("after-reset", "reset");
    store.saveTurnSnapshot("later-root", "other", { status: "completed", startedAt: 200 });
    store.saveTurnSnapshot("later", "reset", { status: "completed", startedAt: Date.now() + 2_000 });
    store.saveTurnParent("later", "reset", "later-root");
    const db = new Database(dbPath);
    try {
      db.prepare("UPDATE turn_parent_links SET created_at = ? WHERE turn_id = ?")
        .run("2000-01-01T00:00:00.000Z", "after-reset");
    } finally {
      db.close();
    }

    expect(store.hasTaskHistoryTurn("reset", "root")).toBe(true);
    expect(store.hasTaskHistoryTurn("reset", "later-root")).toBe(false);
    expect(store.listTaskTurnGraph("reset").map((turn) => turn.turnId)).toEqual(["later", "after-reset", "root"]);
  });

  test("stops ancestry membership checks at incomplete, missing, or cyclic parents", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const store = new StateStore(path.join(directory, "state.sqlite"));
    stores.push(store);
    store.saveTurnSnapshot("target", "source", { status: "completed" });
    store.saveTurnSnapshot("incomplete", "source", { status: "running" });
    store.saveTurnParent("incomplete", "source", "target");
    store.saveTurnSnapshot("cycle-a", "cycle", { status: "completed" });
    store.saveTurnSnapshot("cycle-b", "cycle", { status: "completed" });
    store.saveTurnParent("cycle-a", "cycle", "cycle-b");
    store.saveTurnParent("cycle-b", "cycle", "cycle-a");
    for (const sourceTurnId of ["incomplete", "missing", "cycle-a"]) {
      store.audit("chat_id:fork", "thread_forked", {
        forkedLocalSessionId: `fork-${sourceTurnId}`, sourceTurnId,
      });
      expect(store.hasTaskHistoryTurn(`fork-${sourceTurnId}`, "target")).toBe(false);
    }
    expect(store.hasTaskHistoryTurn("fork-cycle-a", "cycle-b")).toBe(true);
  });

  test("imports remote completed Turn history without replacing richer local snapshots", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const store = new StateStore(path.join(directory, "state.sqlite"));
    stores.push(store);
    store.saveTurnSnapshot("turn_1", "source", {
      sessionId: "source",
      turnId: "turn_1",
      prompt: "Local prompt",
      status: "completed",
      completedAt: 1_000,
      finalResponse: "Local details",
    }, "chat_id:source");

    store.importCompletedTurnHistory({
      localSessionId: "source",
      contextKey: "chat_id:source",
      agentName: "codex",
      remoteSessionId: "thread_source",
      turns: [
        {
          turnId: "turn_1",
          snapshot: { turnId: "turn_1", prompt: "Remote prompt", status: "completed", completedAt: 1_000 },
          updatedAt: new Date(1_000).toISOString(),
        },
        {
          turnId: "turn_2",
          snapshot: { turnId: "turn_2", prompt: "Second prompt", status: "completed", completedAt: 2_000 },
          updatedAt: new Date(2_000).toISOString(),
        },
        {
          turnId: "turn_3",
          snapshot: { turnId: "turn_3", prompt: "Third prompt", status: "completed", completedAt: 3_000 },
          updatedAt: new Date(3_000).toISOString(),
        },
      ],
    });

    expect(store.listTaskTurnGraph("source").map((turn) => ({
      turnId: turn.turnId,
      parentTurnId: turn.parentTurnId,
    }))).toEqual([
      { turnId: "turn_3", parentTurnId: "turn_2" },
      { turnId: "turn_2", parentTurnId: "turn_1" },
      { turnId: "turn_1", parentTurnId: undefined },
    ]);
    expect(store.getTurnSnapshot("turn_1")).toEqual(expect.objectContaining({
      prompt: "Local prompt",
      finalResponse: "Local details",
    }));
    expect(store.getTurnRuntimeOrigin("turn_3")).toMatchObject({
      localSessionId: "source",
      agentName: "codex",
      remoteSessionId: "thread_source",
    });
  });

  test("repairs null parents for Workspace pages and metrics without a CLI graph read", async () => {
    const store = new StateStore(":memory:");
    stores.push(store);
    const task = store.createSession({ localSessionId: "history", contextKey: "workspace:history", agentName: "traex", cwd: "/fixture", status: "ready" });
    for (let i = 1; i <= 12; i++) {
      const id = "turn-" + i;
      store.saveTurnSnapshot(id, task.localSessionId, { turnId: id, status: "completed", startedAt: i * 1000, prompt: "Request " + i });
      store.saveTurnParent(id, task.localSessionId, i === 1 || i === 5 ? undefined : "turn-" + (i - 1));
    }
    expect(store.workspaceTurnPage(task.localSessionId, "turn-12", undefined, 5)).toEqual({
      ids: ["turn-12", "turn-11", "turn-10", "turn-9", "turn-8"], more: true, beforeMissing: false,
    });
    expect(store.refreshTaskMetrics(task, "turn-12").turnCount).toBe(12);
    expect((await store.workspacePromptPage(task.localSessionId, "turn-12", undefined, () => false))?.turns).toHaveLength(12);
    expect(store.workspaceTurnPage(task.localSessionId, "turn-12", "turn-5").ids).toEqual(["turn-4", "turn-3", "turn-2", "turn-1"]);
  });

  test.each(["root reset", "selected reset", "import boundary"])("keeps the %s boundary while repairing null parents", source => {
    const store = new StateStore(":memory:");
    stores.push(store);
    const task = "boundary", now = Date.now();
    for (const [id, at] of [["old-root", now - 3000], ["discarded", now - 2000]] as const) {
      store.saveTurnSnapshot(id, task, { status: "completed", startedAt: at });
      store.saveTurnParent(id, task, id === "discarded" ? "old-root" : undefined);
    }
    if (source !== "import boundary") store.audit("workspace:boundary", "session_reset_to_turn", {
      localSessionId: task, resetTurnId: source === "root reset" ? null : "old-root", forkedRemoteSessionId: "new-thread",
    });
    store.saveTurnSnapshot("new", task, { status: "completed", startedAt: now + 1000 });
    store.saveTurnParent("new", task);
    if (source === "import boundary") store.setTaskMetadata(task, "workspace-app-parent", "new", "");
    expect(store.workspaceTurnPage(task, "new").ids).toEqual(source === "selected reset" ? ["new", "old-root"] : ["new"]);
    expect(store.getTurnSnapshot("discarded")).toBeDefined();
  });

  test("does not reconnect a root through its descendant when old timestamps sort after newer records", () => {
    const store = new StateStore(":memory:");
    stores.push(store);
    store.saveTurnSnapshot("root", "task", { status: "completed", startedAt: 2000 });
    store.saveTurnParent("root", "task");
    store.saveTurnSnapshot("sibling", "task", { status: "completed", startedAt: 1000 });
    store.saveTurnParent("sibling", "task", "root");
    store.saveTurnSnapshot("current", "task", { status: "running", startedAt: 3000 });
    store.saveTurnParent("current", "task", "root");
    expect(store.workspaceTurnPage("task", "current").ids).toEqual(["current", "root"]);
    expect(store.getTurnParent("root", "task")).toBeUndefined();
  });

  test("repairs a missing parent recorded before crash recovery completed", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const store = new StateStore(path.join(directory, "state.sqlite"));
    stores.push(store);

    store.saveTurnSnapshot("turn_6", "session_1", {
      turnId: "turn_6",
      status: "completed",
      startedAt: 1_000,
      completedAt: 2_000,
    }, "chat_id:c1");
    store.saveTurnParent("turn_6", "session_1");
    store.saveTurnParent("turn_5", "session_1");
    store.saveTurnSnapshot("turn_5", "session_1", {
      turnId: "turn_5",
      status: "completed",
      startedAt: 3_000,
      completedAt: 4_000,
    }, "chat_id:c1");

    const graph = () => store.listCompletedTurnGraph("session_1", "chat_id:c1").map((turn) => ({
      turnId: turn.turnId,
      parentTurnId: turn.parentTurnId,
    }));
    expect(graph()).toEqual([
      { turnId: "turn_5", parentTurnId: "turn_6" },
      { turnId: "turn_6", parentTurnId: undefined },
    ]);

    store.saveTurnParent("turn_5", "session_1", "turn_other");
    expect(graph()[0]).toEqual({ turnId: "turn_5", parentTurnId: "turn_6" });
  });

  test("atomically promotes a pending turn snapshot and progress delivery", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const store = new StateStore(path.join(directory, "state.sqlite"));
    stores.push(store);

    store.saveTurnSnapshot("pending_1", "s1", { turnId: "pending_1", status: "starting" }, "chat_id:c1");
    store.saveTurnDelivery("pending_1", { progressMessageId: "om_progress" });
    store.promotePendingTurn(
      "pending_1",
      "turn_1",
      "s1",
      { turnId: "turn_1", status: "running" },
      "chat_id:c1",
    );

    expect(store.getTurnSnapshot("pending_1")).toBeUndefined();
    expect(store.getTurnDelivery("pending_1")).toBeUndefined();
    expect(store.getTurnSnapshot("turn_1")).toEqual({ turnId: "turn_1", status: "running" });
    expect(store.getTurnDelivery("turn_1")).toMatchObject({
      progressMessageId: "om_progress",
      finalDelivered: false,
    });
  });

  test("resolves fork anchors from inbound, progress, and final message ids", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const store = new StateStore(path.join(directory, "state.sqlite"));
    stores.push(store);

    store.bindMessageToTurn("om_user", "session_1", "turn_1");
    store.saveTurnSnapshot("turn_1", "session_1", { status: "completed" });
    store.saveTurnDelivery("turn_1", { progressMessageId: "om_progress" });
    store.markFinalDelivered("turn_1", ["om_final_1", "om_final_2"]);

    expect(store.findTurnAnchorByMessageId("om_user")).toEqual({
      turnId: "turn_1",
      localSessionId: "session_1",
    });
    expect(store.findTurnAnchorByMessageId("om_progress")).toEqual({
      turnId: "turn_1",
      localSessionId: "session_1",
    });
    expect(store.findTurnAnchorByMessageId("om_final_2")).toEqual({
      turnId: "turn_1",
      localSessionId: "session_1",
    });
    expect(store.findTurnAnchorByMessageId("om_unknown")).toBeUndefined();
    expect(store.findAgentBotTurnMessageById("om_user")).toBeUndefined();
    expect(store.findAgentBotTurnMessageById("om_progress")).toEqual({
      turnId: "turn_1",
      localSessionId: "session_1",
      messageKind: "progress",
    });
    expect(store.findAgentBotTurnMessageById("om_final_2")).toEqual({
      turnId: "turn_1",
      localSessionId: "session_1",
      messageKind: "final",
    });
  });

  test("persists unfinished turn attempts and rolls the same attempt forward for recovery", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const dbPath = path.join(directory, "state.sqlite");
    const first = new StateStore(dbPath);
    stores.push(first);
    first.createTurnAttempt({
      attemptId: "attempt_1",
      localSessionId: "session_1",
      contextKey: "chat_id:c1:thread_id:t1",
      promptText: "finish the task",
      localImagePaths: ["D:\\images\\input.png"],
      messageId: "om_user",
      replyMessageId: "om_topic",
      pendingTurnId: "pending_1",
      retryCount: 2,
    });
    first.updateTurnAttempt("attempt_1", { turnId: "turn_1", pendingTurnId: null, status: "running" });
    first.close();
    stores.pop();

    const second = new StateStore(dbPath);
    stores.push(second);
    expect(second.listIncompleteTurnAttempts()).toEqual([
      expect.objectContaining({
        attemptId: "attempt_1",
        promptText: "finish the task",
        localImagePaths: ["D:\\images\\input.png"],
        messageId: "om_user",
        replyMessageId: "om_topic",
        turnId: "turn_1",
        retryCount: 2,
        status: "running",
      }),
    ]);

    expect(second.prepareTurnAttemptRecovery("attempt_1", "turn_1")).toBeUndefined();
    expect(second.getTurnAttempt("attempt_1")).toMatchObject({
      turnId: "turn_1",
      pendingTurnId: undefined,
      recoveryCount: 0,
      status: "running",
      submissionState: "submitted",
    });
    second.markTurnAttemptTerminal("turn_1", "completed");
    expect(second.listIncompleteTurnAttempts()).toEqual([]);
    expect(second.getTurnAttempt("attempt_1")).toMatchObject({ turnId: "turn_1", status: "completed" });
  });

  test("atomically claims one continuation per interrupted source and persists it across reopen", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-recovery-claim-"));
    tempDirectories.push(directory);
    const file = path.join(directory, "state.sqlite");
    const first = new StateStore(file);
    stores.push(first);
    first.createTurnAttempt({ attemptId: "source", localSessionId: "s", contextKey: "chat:topic",
      promptText: "original sensitive prompt", turnId: "old-turn", messageId: "user", replyMessageId: "root",
      localImagePaths: ["original.png"] });
    const next = first.claimRecoveryContinuation("source", "continue remaining work")!;
    expect(next).toMatchObject({
      promptText: "continue remaining work", localImagePaths: undefined, contextKey: "chat:topic", messageId: "user",
      replyMessageId: "root", recoveredFromTurnId: "old-turn", recoveryCount: 1,
      submissionState: "not_submitted", status: "accepted", executionGeneration: 0,
    });
    expect(first.getTurnAttempt("source")).toMatchObject({ status: "cancelled", promptText: "original sensitive prompt", turnId: "old-turn" });
    expect(first.claimRecoveryContinuation("source", "duplicate")).toBeUndefined();
    first.close();
    stores.pop();
    const reopened = new StateStore(file);
    stores.push(reopened);
    expect(reopened.listIncompleteTurnAttempts().map((attempt) => attempt.attemptId)).toEqual([next.attemptId]);
    expect(reopened.claimRecoveryContinuation("source", "duplicate after restart")).toBeUndefined();
    expect(reopened.isLatestTurnAttempt("source")).toBe(false);
    expect(reopened.isLatestTurnAttempt(next.attemptId)).toBe(true);
    reopened.beginTurnAttemptSubmission(next.attemptId);
    expect(() => reopened.beginTurnAttemptSubmission(next.attemptId)).toThrow();
  });

  test.each(["stop", "unknown-submission", "newer-work", "completed"] as const)(
    "does not claim an automatic continuation over %s", (change) => {
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-recovery-guard-"));
      tempDirectories.push(directory);
      const store = new StateStore(path.join(directory, "state.sqlite"));
      stores.push(store);
      store.createTurnAttempt({ attemptId: "source", localSessionId: "s", contextKey: "chat", promptText: "original", turnId: "old-turn" });
      if (change === "stop") store.requestSessionExecutionStop("s");
      if (change === "unknown-submission") store.updateTurnAttempt("source", { submissionState: "submission_unknown" });
      if (change === "newer-work") store.createTurnAttempt({ attemptId: "newer", localSessionId: "s", contextKey: "chat", promptText: "new work" });
      if (change === "completed") store.markTurnAttemptTerminal("old-turn", "completed");
      expect(store.claimRecoveryContinuation("source", "continue")).toBeUndefined();
      expect(store.hasStoppedTurnAttemptForTurn("old-turn")).toBe(change === "stop");
    },
  );

  test("persists user cancellation intent separately from crash-recoverable attempts", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const store = new StateStore(path.join(directory, "state.sqlite"));
    stores.push(store);
    store.createTurnAttempt({
      attemptId: "attempt_cancel",
      localSessionId: "session_cancel",
      contextKey: "chat_id:c1",
      promptText: "stop this task",
      turnId: "turn_cancel",
      status: "running",
    });

    const previous = store.requestTurnAttemptCancellation("turn_cancel");

    expect(previous).toMatchObject({ status: "running" });
    expect(store.listIncompleteTurnAttempts()).toEqual([]);
    expect(store.listCancellationRequestedTurnAttempts()).toEqual([
      expect.objectContaining({ attemptId: "attempt_cancel", status: "cancelling" }),
    ]);
    expect(store.executionGeneration("session_cancel")).toBe(1);
    store.requestSessionExecutionStop("session_cancel");
    expect(store.getTurnAttempt("attempt_cancel")?.status).toBe("cancelling");
    const reopened = new StateStore(path.join(directory, "state.sqlite"));
    stores.push(reopened);
    expect(reopened.executionGeneration("session_cancel")).toBe(2);
    expect(reopened.prepareTurnAttemptRecovery("attempt_cancel")).toBeUndefined();
    expect(() => reopened.beginTurnAttemptSubmission("attempt_cancel")).toThrow("automatic replay refused");
  });

  test("distinguishes non-user interruption from Stop across reopen without extending the recovery deadline", () => {
    vi.useFakeTimers();
    const interruptedAt = Date.now();
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-interruption-recovery-"));
    tempDirectories.push(directory);
    const file = path.join(directory, "state.sqlite");
    const first = new StateStore(file);
    stores.push(first);
    try {
      first.createTurnAttempt({ attemptId: "source", localSessionId: "s", contextKey: "chat", promptText: "original", turnId: "old-turn" });
      first.markTurnAttemptTerminal("old-turn", "cancelled");
      vi.setSystemTime(interruptedAt + 15 * 60_000);
      first.markTurnAttemptTerminal("old-turn", "cancelled");
      expect(first.getTurnAttempt("source")?.updatedAt).toBe(new Date(interruptedAt).toISOString());
      first.close();
      stores.pop();
      const second = new StateStore(file);
      stores.push(second);
      const cutoff = new Date(Date.now() - 20 * 60_000).toISOString();
      expect(second.listRecentlyInterruptedTurnAttempts(cutoff).map((attempt) => attempt.attemptId)).toEqual(["source"]);
      expect(second.prepareInterruptedTurnAttemptRecovery("source", cutoff)).toMatchObject({
        status: "recovering", updatedAt: new Date(interruptedAt).toISOString(),
      });
      expect(second.prepareInterruptedTurnAttemptRecovery("source", cutoff)).toBeUndefined();
      second.requestTurnAttemptCancellation("old-turn");
      second.markTurnAttemptTerminal("old-turn", "cancelled");
      second.close();
      stores.pop();
      const third = new StateStore(file);
      stores.push(third);
      expect(third.hasStoppedTurnAttemptForTurn("old-turn")).toBe(true);
      expect(third.listRecentlyInterruptedTurnAttempts(cutoff)).toEqual([]);
      expect(third.prepareInterruptedTurnAttemptRecovery("source", cutoff)).toBeUndefined();
    } finally { vi.useRealTimers(); }
  });

  test.each(["cancelled", "failed", "completed", "unknown"] as const)("Stop remains authoritative after the turn is reported %s", (status) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-stop-status-"));
    tempDirectories.push(directory);
    const store = new StateStore(path.join(directory, "state.sqlite"));
    stores.push(store);
    store.createTurnAttempt({ attemptId: "source", localSessionId: "s", contextKey: "chat", promptText: "original", turnId: "old-turn" });
    store.requestTurnAttemptCancellation("old-turn");
    store.updateTurnAttempt("source", { status });
    expect(store.hasStoppedTurnAttemptForTurn("old-turn")).toBe(true);
    expect(store.listRecentlyInterruptedTurnAttempts(new Date(Date.now() - 20 * 60_000).toISOString())).toEqual([]);
  });

  test.each(["stale", "newer-work", "not-submitted", "ambiguous"] as const)("does not reopen a cancelled record with %s", (change) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-interruption-candidate-"));
    tempDirectories.push(directory);
    const store = new StateStore(path.join(directory, "state.sqlite"));
    stores.push(store);
    store.createTurnAttempt({ attemptId: "source", localSessionId: "s", contextKey: "chat", promptText: "original", turnId: "old-turn" });
    store.markTurnAttemptTerminal("old-turn", "cancelled");
    if (change === "newer-work") store.createTurnAttempt({ attemptId: "newer", localSessionId: "s", contextKey: "chat", promptText: "new" });
    if (change === "not-submitted") store.updateTurnAttempt("source", { submissionState: "not_submitted" });
    if (change === "ambiguous") store.updateTurnAttempt("source", { submissionState: "submission_unknown" });
    const cutoff = new Date(Date.now() + (change === "stale" ? 60_000 : -20 * 60_000)).toISOString();
    expect(store.listRecentlyInterruptedTurnAttempts(cutoff)).toEqual([]);
    expect(store.prepareInterruptedTurnAttemptRecovery("source", cutoff)).toBeUndefined();
    expect(store.getTurnAttempt("source")?.status).toBe("cancelled");
  });

  test("refreshes unfinished turn activity while throttling frequent persistence writes", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const store = new StateStore(path.join(directory, "state.sqlite"));
    stores.push(store);
    store.createTurnAttempt({
      attemptId: "attempt_activity",
      localSessionId: "session_activity",
      contextKey: "chat_id:c1",
      promptText: "long running work",
      turnId: "turn_activity",
      status: "running",
      createdAt: "2026-08-08T00:00:00.000Z",
      updatedAt: "2026-08-08T00:00:00.000Z",
    });

    store.touchTurnAttempt("turn_activity", new Date("2026-08-08T00:01:00.000Z"));
    expect(store.getTurnAttempt("attempt_activity")?.updatedAt).toBe("2026-08-08T00:01:00.000Z");

    store.touchTurnAttempt("turn_activity", new Date("2026-08-08T00:01:10.000Z"));
    expect(store.getTurnAttempt("attempt_activity")?.updatedAt).toBe("2026-08-08T00:01:00.000Z");

    store.touchTurnAttempt("turn_activity", new Date("2026-08-08T00:01:16.000Z"));
    expect(store.getTurnAttempt("attempt_activity")?.updatedAt).toBe("2026-08-08T00:01:16.000Z");
  });

  test("persists LLM retry counts and rebinds pending messages to the retry turn", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const store = new StateStore(path.join(directory, "state.sqlite"));
    stores.push(store);
    store.createTurnAttempt({
      attemptId: "attempt_retry",
      localSessionId: "session_retry",
      contextKey: "chat_id:c1",
      promptText: "finish the task",
      turnId: "turn_1",
      status: "running",
    });
    for (const messageId of ["om_original", "om_steer"]) {
      store.saveMessageReaction(messageId, "chat_id:c1", `reaction_${messageId}`, "OnIt");
      store.bindMessageToTurn(messageId, "session_retry", "turn_1");
      store.bindMessageReaction(messageId, "session_retry", "turn_1");
    }

    expect(store.prepareTurnAttemptRetry("attempt_retry", "turn_1")).toBeUndefined();
    expect(store.prepareTurnAttemptRetry("attempt_retry", "turn_1", true)).toMatchObject({
      turnId: undefined,
      recoveredFromTurnId: "turn_1",
      retryCount: 1,
      status: "recovering",
    });
    store.bindTurnAttempt("session_retry", "turn_2");
    store.rebindPendingTurnMessages("session_retry", "turn_1", "turn_2");

    expect(store.getMessageReaction("om_original")).toMatchObject({ turnId: "turn_2", status: "pending" });
    expect(store.getMessageReaction("om_steer")).toMatchObject({ turnId: "turn_2", status: "pending" });
    expect(store.findTurnAnchorByMessageId("om_original")).toMatchObject({ turnId: "turn_2" });
    expect(store.findTurnAnchorByMessageId("om_steer")).toMatchObject({ turnId: "turn_2" });
  });

  test("increments retry state before a turn id has been assigned", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const store = new StateStore(path.join(directory, "state.sqlite"));
    stores.push(store);
    store.createTurnAttempt({
      attemptId: "attempt_start_retry",
      localSessionId: "session_retry",
      contextKey: "chat_id:c1",
      promptText: "start reliably",
      pendingTurnId: "pending_1",
    });

    expect(store.prepareUnstartedTurnAttemptRetry("attempt_start_retry")).toMatchObject({
      pendingTurnId: undefined,
      retryCount: 1,
      status: "recovering",
    });
  });

  test("claims an inbound event only once across store restarts", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const dbPath = path.join(directory, "state.sqlite");
    const first = new StateStore(dbPath);
    stores.push(first);
    expect(first.claimInboundEvent("event_1", "message")).toBe(true);
    expect(first.claimInboundEvent("event_1", "message")).toBe(false);
    first.close();
    stores.pop();

    const second = new StateStore(dbPath);
    stores.push(second);
    expect(second.claimInboundEvent("event_1", "message")).toBe(false);
  });

  test("persists and atomically claims message reactions bound to a turn", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const dbPath = path.join(directory, "state.sqlite");
    const first = new StateStore(dbPath);
    stores.push(first);
    first.saveMessageReaction("om_1", "chat_id:c1", "reaction_on_it", "OnIt");
    first.bindMessageToTurn("om_1", "session_1", "turn_1");
    first.bindMessageReaction("om_1", "session_1", "turn_1");
    first.close();
    stores.pop();

    const second = new StateStore(dbPath);
    stores.push(second);
    expect(second.listPendingMessageReactions()).toEqual([
      expect.objectContaining({
        messageId: "om_1",
        localSessionId: "session_1",
        turnId: "turn_1",
        emojiType: "OnIt",
        status: "pending",
      }),
    ]);
    expect(second.findTurnAnchorByMessageId("om_1")).toEqual({
      localSessionId: "session_1",
      turnId: "turn_1",
    });
    expect(second.claimMessageReactionsForTurn("turn_1")).toEqual([
      expect.objectContaining({ messageId: "om_1", status: "updating" }),
    ]);
    expect(second.claimMessageReactionsForTurn("turn_1")).toEqual([]);
    second.finishMessageReaction("om_1", "reaction_done", "DONE", "completed");
    expect(second.getMessageReaction("om_1")).toMatchObject({
      reactionId: "reaction_done",
      emojiType: "DONE",
      status: "completed",
    });
  });

  test("finds the latest inbound message anchor for a task and context", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const store = new StateStore(path.join(directory, "state.sqlite"));
    stores.push(store);
    store.saveMessageReaction("om_old", "chat_id:c1:thread_id:t1", "reaction_old", "OnIt");
    store.bindMessageReaction("om_old", "session_1", "turn_1");
    store.saveMessageReaction("om_other", "chat_id:c2:thread_id:t2", "reaction_other", "OnIt");
    store.bindMessageReaction("om_other", "session_1", "turn_2");
    store.saveMessageReaction("om_latest", "chat_id:c1:thread_id:t1", "reaction_latest", "OnIt");
    store.bindMessageReaction("om_latest", "session_1", "turn_3");

    expect(store.findLatestMessageIdForSession("session_1")).toBe("om_latest");
    expect(store.findLatestMessageIdForSession("session_1", "chat_id:c1:thread_id:t1"))
      .toBe("om_latest");
    expect(store.findLatestMessageIdForSession("session_1", "chat_id:c2:thread_id:t2"))
      .toBe("om_other");
    expect(store.findLatestMessageIdForSession("unknown")).toBeUndefined();

    store.audit("chat_id:c1:thread_id:t1", "incoming_message", { messageId: "om_command" });
    expect(store.findLatestMessageIdForContext("chat_id:c1:thread_id:t1")).toBe("om_command");
    expect(store.findLatestMessageIdForContext("chat_id:missing")).toBeUndefined();
  });

  test("persists whether a topic root was injected for a task", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const store = new StateStore(path.join(directory, "state.sqlite"));
    stores.push(store);

    expect(store.hasInjectedTopicRoot("session_1", "om_root_1")).toBe(false);
    store.audit("chat_id:c1:thread_id:t1", "topic_root_injected", {
      localSessionId: "session_1",
      rootMessageId: "om_root_1",
      promptMessageId: "om_prompt_1",
    });

    expect(store.hasInjectedTopicRoot("session_1", "om_root_1")).toBe(true);
    expect(store.hasInjectedTopicRoot("session_1", "om_root_2")).toBe(false);
    expect(store.hasInjectedTopicRoot("session_2", "om_root_1")).toBe(false);
  });

  test("retries a reaction replacement interrupted by process restart", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-state-"));
    tempDirectories.push(directory);
    const dbPath = path.join(directory, "state.sqlite");
    const first = new StateStore(dbPath);
    stores.push(first);
    first.saveMessageReaction("om_restart", "chat_id:c1", "reaction_on_it", "OnIt");
    first.bindMessageReaction("om_restart", "session_1", "turn_1");
    expect(first.claimMessageReactionsForTurn("turn_1")).toHaveLength(1);
    first.close();
    stores.pop();

    const second = new StateStore(dbPath);
    stores.push(second);
    expect(second.getMessageReaction("om_restart")?.status).toBe("pending");
    expect(second.claimMessageReactionsForTurn("turn_1")).toHaveLength(1);
  });
});
