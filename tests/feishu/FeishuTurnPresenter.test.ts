import { describe, expect, test, vi } from "vitest";
import { CardRenderer } from "../../src/feishu/CardRenderer.js";
import { FeishuTurnPresenter } from "../../src/feishu/FeishuTurnPresenter.js";
import type { FeishuOutbound } from "../../src/feishu/types.js";
import type { TurnViewState } from "../../src/presentation/turnViewTypes.js";
import { createTurnViewState, reduceTurnEvent } from "../../src/presentation/TurnStateReducer.js";
import type { AgentEvent } from "../../src/runtime/types.js";
import type { TurnPresentationStore } from "../../src/feishu/FeishuTurnPresenter.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TurnPreviewJournal } from "../../src/state/TurnPreviewJournal.js";
import { StateStore } from "../../src/state/StateStore.js";
import { OutboundRouter } from "../../src/presentation/OutboundRouter.js";

function completed(finalResponse = "answer"): AgentEvent {
  return { type: "turn_completed", sessionId: "s1", turnId: "turn_1", finalResponse, durationMs: 1_000 };
}

function createFixture(delivered = false, renderer?: CardRenderer) {
  const outbound: FeishuOutbound = {
    sendText: vi.fn(async () => "text_1"),
    sendMarkdown: vi.fn(async () => "final_1"),
    sendInteractiveCard: vi.fn(async () => "progress_1"),
    replyMarkdown: vi.fn(async () => "thread_final_1"),
    replyInteractiveCard: vi.fn(async () => "thread_progress_1"),
    updateInteractiveCard: vi.fn(async () => undefined),
    addReaction: vi.fn(async () => "reaction_1"),
    deleteReaction: vi.fn(async () => undefined),
  };
  const store = {
    saveTurnSnapshot: vi.fn(),
    promotePendingTurn: vi.fn(),
    getTurnSnapshot: vi.fn(),
    getTurnContextKey: vi.fn(),
    saveTurnDelivery: vi.fn(),
    saveFinalDeliveryProgress: vi.fn(),
    markFinalDelivered: vi.fn(),
    getTurnDelivery: vi.fn(() => (delivered
      ? { progressMessageId: undefined as string | undefined, finalDelivered: true, finalMessageIds: ["old"] }
      : undefined)),
  };
  const presenter = new FeishuTurnPresenter(outbound, store, renderer, {
    normalIntervalMs: 1,
    criticalGapMs: 0,
  });
  presenter.registerSession("s1", "chat_id:c1", undefined, "D:\\dev\\agent-bot");
  return { presenter, outbound, store };
}

describe("FeishuTurnPresenter", () => {
  test("saves Workspace-only progress and answers without creating Feishu delivery work", async () => {
    const { outbound } = createFixture();
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-local-turn-"));
    const store = new StateStore(path.join(directory, "state.sqlite"));
    const contextKey = "workspace:s1", presenter = new FeishuTurnPresenter(outbound, store);
    try {
      store.createSession({ localSessionId: "s1", contextKey, agentName: "codex", cwd: directory, status: "ready" });
      presenter.registerSession("s1", contextKey, "Workspace task", directory);
      await presenter.startPendingTurn("s1", contextKey, "Workspace task", undefined, "Local prompt", undefined, "request-id", true);
      const event = { sessionId: "s1", turnId: "turn_1" };
      await presenter.onEvent({ ...event, type: "turn_started", startedAt: Date.now() });
      const group = "chat_id:new-group";
      store.attachSessionToContext(group, "s1");
      presenter.registerSession("s1", group, "Workspace task", directory);
      await presenter.onEvent({ ...event, type: "progress", activityId: "commentary:local", text: "Local progress" });
      await presenter.onEvent(completed("Local answer"));
      await presenter.flushAll();
      const restarted = new FeishuTurnPresenter(outbound, store);
      await restarted.resumeDelivery("s1", group, "turn_1");
      await restarted.resumeDelivery("s1", contextKey, "turn_1");
      store.updateRuntimeSession("s1", { lastTurnId: "turn_1", lastTurnStatus: "completed" });
      expect(store.getTurnSnapshot("turn_1")).toMatchObject({ prompt: "Local prompt", finalResponse: "Local answer", status: "completed" });
      expect(store.previews.load("turn_1")).toMatchObject({ activities: expect.arrayContaining([expect.objectContaining({ text: "Local progress" })]) });
      expect(store.listUndeliveredCompletedTurns()).toEqual([]);
      expect(store.getServerActivityState().pendingFinalDeliveries).toBe(0);
      expect(store.getTurnDelivery("turn_1")).toBeUndefined();
      for (const send of Object.values(outbound)) expect(send).not.toHaveBeenCalled();
    } finally {
      store.close();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  test("updates queue positions in place, persists them and sends no additional progress or final cards", async () => {
    const { presenter, outbound, store } = createFixture();
    const identity = { sessionId: "s1", turnId: "turn_1" };
    await presenter.onEvent({ ...identity, type: "turn_started", startedAt: Date.now() });
    await presenter.onEvent({ ...identity, type: "model_queue_updated", queue: { state: "waiting", position: 4 }, timestampMs: 1000 });
    await vi.waitFor(() => expect(JSON.stringify(vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1))).toContain("模型排队中 · 第 4 位"));
    expect(store.saveTurnSnapshot).toHaveBeenCalledWith("turn_1", "s1", expect.objectContaining({ modelQueue: { state: "waiting", position: 4 } }), "chat_id:c1");
    expect(store.saveTurnSnapshot).toHaveBeenCalledWith("turn_1", "s1", expect.objectContaining({ activities: [
      { kind: "system", category: "model_queue", id: "model-queue:turn_1:1", text: "模型排队中 · 第 4 位。" },
    ] }), "chat_id:c1");
    expect(outbound.sendInteractiveCard).toHaveBeenCalledOnce();
    expect(outbound.sendMarkdown).not.toHaveBeenCalled();
    await presenter.onEvent({ ...identity, type: "model_queue_updated", queue: { state: "ready" }, timestampMs: 61000 });
    await vi.waitFor(() => expect(JSON.stringify(vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1))).not.toContain("排队中"));
    expect(JSON.stringify(vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1))).toContain("模型排队结束 · 耗时 01:00，继续处理。");
    await presenter.onEvent(completed());
    expect(outbound.sendInteractiveCard).toHaveBeenCalledOnce();
    expect(outbound.sendMarkdown).toHaveBeenCalledOnce();
  });

  test("puts the late background result and follow-up on the same card without changing the original turn", async () => {
    const { outbound } = createFixture();
    vi.mocked(outbound.sendInteractiveCard).mockResolvedValueOnce("original-card").mockResolvedValueOnce("background-card");
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-background-card-"));
    const store = new MemoryStore();
    store.previews = new TurnPreviewJournal(directory);
    const presenter = new FeishuTurnPresenter(outbound, store, undefined, { criticalGapMs: 0 });
    const identity = { sessionId: "s1", turnId: "background" };
    try {
      presenter.registerSession("s1", "chat_id:c1", "Workspace");
      await presenter.onEvent({ type: "turn_started", sessionId: "s1", turnId: "turn_1", startedAt: Date.now() });
      await presenter.onEvent(completed("Original answer"));
      const originalCardWrites = vi.mocked(outbound.updateInteractiveCard).mock.calls.length;
      await presenter.onEvent({ ...identity, type: "turn_started", startedAt: Date.now() });
      const result: AgentEvent = { ...identity, type: "progress", activityId: "commentary:task-notification:note",
        text: "后台任务失败 · #44288 · Shell 退出码 1", append: false };
      await presenter.onEvent(result);
      await presenter.onEvent(result);
      await presenter.onEvent({ ...identity, type: "turn_completed", finalResponse: "Background follow-up", durationMs: 34_000 });
      const update = vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1);
      const card = JSON.stringify(update?.[1]);
      expect(update?.[0]).toBe("background-card");
      expect(card).toContain("后台任务通知");
      expect(card.match(/后台任务失败 · #44288 · Shell 退出码 1/gu)).toHaveLength(1);
      expect(card).not.toContain("本轮已完成。");
      expect(card).toContain("**补充回答**");
      expect(card).toContain("Background follow-up");
      expect(vi.mocked(outbound.updateInteractiveCard).mock.calls.slice(originalCardWrites).every(([id]) => id === "background-card")).toBe(true);
      expect(outbound.sendInteractiveCard).toHaveBeenCalledTimes(2);
      expect(vi.mocked(outbound.sendMarkdown).mock.calls.map(([, text]) => text)).toEqual(["Original answer"]);
      expect(store.getTurnDelivery("background")).toMatchObject({ progressMessageId: "background-card", finalDelivered: true });
      expect(store.previews.load("background")).toMatchObject({ status: "completed", activities: [
        { kind: "assistant", id: result.activityId, text: result.text },
      ] });
    } finally { store.previews.close(); fs.rmSync(directory, { recursive: true, force: true }); }
  });

  test("keeps an ordinary prompted turn on its thinking card when a task notification arrives during it", async () => {
    const { presenter, outbound } = createFixture();
    const identity = { sessionId: "s1", turnId: "turn_1" };
    await presenter.startPendingTurn("s1", "chat_id:c1", undefined, undefined, "Run tests");
    await presenter.onEvent({ ...identity, type: "turn_started", startedAt: Date.now() });
    await presenter.onEvent({ ...identity, type: "progress", activityId: "commentary:task-notification:note",
      text: "后台任务已完成 · #42 · Shell 退出码 0" });
    await presenter.onEvent(completed("The regular answer"));
    const card = JSON.stringify(vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)?.[1]);
    expect(card).toContain("已完成：Run tests");
    expect(card).toContain("后台任务已完成 · #42 · Shell 退出码 0");
    expect(card).not.toContain("补充回答");
    expect(outbound.sendInteractiveCard).toHaveBeenCalledOnce();
    expect(outbound.sendMarkdown).toHaveBeenCalledExactlyOnceWith("chat_id:c1", "The regular answer", expect.any(String));
  });

  test.each([false, true])("routes a standalone notification and its oversized answer to the original topic (recovery: %s)", async (recovery) => {
    const { outbound } = createFixture();
    const context = "chat_id:c1:thread_id:topic";
    const identity = { sessionId: "s1", turnId: "background" };
    const store = Object.assign(new MemoryStore(), {
      findLatestMessageIdForSession: vi.fn((_sessionId: string, contextKey?: string) => contextKey === context ? "om_source" : undefined),
      findLatestMessageIdForContext: vi.fn(() => "om_other"),
    });
    const presenter = new FeishuTurnPresenter(outbound, store, undefined, { criticalGapMs: 0, finalChunkLength: 64 });
    const result: AgentEvent = { ...identity, type: "progress",
      activityId: "commentary:task-notification:note", text: "后台任务失败 · #95965 · Shell 退出码 1" };
    const first = "a".repeat(60), rest = "b".repeat(60);
    const completion: AgentEvent = { ...identity, type: "turn_completed", finalResponse: `${first}\n\n${rest}` };
    presenter.registerSession(identity.sessionId, context);
    if (recovery) {
      const state = reduceTurnEvent(createTurnViewState(identity.sessionId, identity.turnId, Date.now()), result);
      store.saveTurnSnapshot(identity.turnId, identity.sessionId, reduceTurnEvent(state, completion), context);
      await presenter.resumeDelivery(identity.sessionId, context, identity.turnId);
    } else {
      await presenter.onEvent({ ...identity, type: "turn_started", startedAt: Date.now() });
      await presenter.onEvent(result);
      await presenter.onEvent(completion);
    }
    expect(store.findLatestMessageIdForSession).toHaveBeenCalledWith(identity.sessionId, context);
    expect(store.findLatestMessageIdForContext).not.toHaveBeenCalled();
    expect(outbound.replyInteractiveCard).toHaveBeenCalledExactlyOnceWith(context,
      { messageId: "om_source", replyInThread: true }, expect.any(Object), expect.any(String));
    expect(outbound.replyMarkdown).toHaveBeenCalledExactlyOnceWith(context,
      { messageId: "om_source", replyInThread: true }, rest, expect.any(String));
    expect(outbound.sendInteractiveCard).not.toHaveBeenCalled();
    expect(outbound.sendMarkdown).not.toHaveBeenCalled();
    expect(store.getTurnSnapshot(identity.turnId)).toMatchObject({ taskNotificationCard: [{ id: result.activityId, text: result.text }] });
  });

  test("uses only the current topic's message anchor and never falls back to the group body", async () => {
    const { outbound } = createFixture();
    const store = Object.assign(new MemoryStore(), {
      findLatestMessageIdForSession: vi.fn(() => undefined),
      findLatestMessageIdForContext: vi.fn((contextKey: string) => contextKey === "chat_id:c1:thread_id:topic" ? "om_topic" : undefined),
    });
    const presenter = new FeishuTurnPresenter(outbound, store);
    presenter.registerSession("s1", "chat_id:c1:thread_id:topic");
    await presenter.onEvent({ type: "progress", sessionId: "s1", turnId: "background",
      activityId: "commentary:task-notification:note", text: "后台任务已完成" });
    expect(store.findLatestMessageIdForContext).toHaveBeenCalledWith("chat_id:c1:thread_id:topic");
    expect(outbound.replyInteractiveCard).toHaveBeenCalledWith("chat_id:c1:thread_id:topic",
      { messageId: "om_topic", replyInThread: true }, expect.any(Object), expect.any(String));
    presenter.registerSession("s2", "chat_id:c1:thread_id:other");
    await expect(presenter.onEvent({ type: "progress", sessionId: "s2", turnId: "other-background",
      activityId: "commentary:task-notification:note", text: "后台任务已完成" })).rejects.toThrow("话题");
    expect(outbound.replyInteractiveCard).toHaveBeenCalledOnce();
    expect(outbound.sendInteractiveCard).not.toHaveBeenCalled();
  });

  test.each([false, true])("does not append user instructions to a notification card (reopened: %s)", async (reopened) => {
    const { outbound } = createFixture();
    const store = new MemoryStore();
    const identity = { sessionId: "s1", turnId: "background" };
    const presenter = new FeishuTurnPresenter(outbound, store, undefined, { criticalGapMs: 0 });
    presenter.registerSession(identity.sessionId, "chat_id:c1");
    await presenter.onEvent({ ...identity, type: "progress",
      activityId: "commentary:task-notification:note", text: "后台任务已完成" });
    await presenter.flushAll();
    const before = store.getTurnSnapshot(identity.turnId);
    const writes = vi.mocked(outbound.updateInteractiveCard).mock.calls.length;
    const target = reopened ? new FeishuTurnPresenter(outbound, store) : presenter;
    await target.appendSteerMessage(identity.sessionId, identity.turnId, "恢复暂存文件", "om_user");
    await target.flushAll();
    expect(store.getTurnSnapshot(identity.turnId)).toEqual(before);
    expect(outbound.updateInteractiveCard).toHaveBeenCalledTimes(writes);
    expect(outbound.sendInteractiveCard).toHaveBeenCalledOnce();
  });

  test.each(["Background follow-up", ""])("recovers a completed notification card with answer %j without posting it again", async (finalResponse) => {
    const { outbound } = createFixture();
    const context = "chat_id:c1", identity = { sessionId: "s1", turnId: "background" };
    const store = new MemoryStore();
    const state = reduceTurnEvent(createTurnViewState(identity.sessionId, identity.turnId, Date.now()), {
      ...identity, type: "progress", activityId: "commentary:task-notification:note", text: "后台任务已完成 · #42 · Shell 退出码 0",
    });
    store.saveTurnSnapshot(identity.turnId, identity.sessionId, reduceTurnEvent(state, { ...identity, type: "turn_completed", finalResponse }), context);
    store.saveTurnDelivery(identity.turnId, { progressMessageId: "existing-card" });
    vi.mocked(outbound.updateInteractiveCard).mockRejectedValueOnce(new Error("offline"));
    const recover = (presenter: FeishuTurnPresenter) => presenter.resumeDelivery(identity.sessionId, context, identity.turnId);
    await expect(recover(new FeishuTurnPresenter(outbound, store))).rejects.toThrow("offline");
    expect(store.getTurnDelivery(identity.turnId)?.finalDelivered).toBe(false);
    const reopened = new FeishuTurnPresenter(outbound, store);
    await Promise.all([recover(reopened), recover(reopened)]);
    await recover(new FeishuTurnPresenter(outbound, store));
    expect(store.getTurnDelivery(identity.turnId)?.finalDelivered).toBe(true);
    expect(outbound.updateInteractiveCard).toHaveBeenCalledTimes(2);
    const update = vi.mocked(outbound.updateInteractiveCard).mock.calls[1];
    expect(update?.[0]).toBe("existing-card");
    const card = JSON.stringify(update?.[1]);
    expect(card).toContain("后台任务已完成 · #42 · Shell 退出码 0");
    if (finalResponse) expect(card).toContain(finalResponse);
    else expect(card).not.toContain("补充回答");
    expect(outbound.sendInteractiveCard).not.toHaveBeenCalled();
    expect(outbound.sendMarkdown).not.toHaveBeenCalled();
  });

  test.each([true, false])("keeps a long notification answer accessible with Preview=%s", async (preview) => {
    const { outbound } = createFixture();
    const store = new MemoryStore();
    const presenter = new FeishuTurnPresenter(outbound, store, undefined, { finalChunkLength: 64, criticalGapMs: 0,
      turnPreviewUrl: preview ? () => "https://preview.test/turn" : undefined });
    const identity = { sessionId: "s1", turnId: "background" };
    presenter.registerSession(identity.sessionId, "chat_id:c1");
    await presenter.onEvent({ ...identity, type: "progress", activityId: "commentary:task-notification:note", text: "后台任务已完成" });
    const first = "a".repeat(60), rest = "b".repeat(60), finalResponse = `${first}\n\n${rest}`;
    await presenter.onEvent({ ...identity, type: "turn_completed", finalResponse });
    const card = JSON.stringify(vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)?.[1]);
    expect(card).toContain(first);
    expect(card).not.toContain(rest);
    expect(card).toContain(preview ? "完整内容可在 Preview 查看" : "剩余内容将另行发送");
    expect(store.getTurnSnapshot(identity.turnId)).toMatchObject({ finalResponse });
    expect(outbound.sendInteractiveCard).toHaveBeenCalledOnce();
    expect(vi.mocked(outbound.sendMarkdown).mock.calls.map(([, text]) => text.trim())).toEqual(preview ? [] : [rest]);
  });

  test("keeps one card for unknown execution and delivers a later authoritative answer once", async () => {
    const { presenter, outbound } = createFixture();
    await presenter.onEvent({ type: "turn_started", sessionId: "s1", turnId: "turn_1", startedAt: Date.now() });
    await presenter.onEvent({ type: "turn_status_unknown", sessionId: "s1", turnId: "turn_1", message: "Connection lost; check execution." });
    expect(JSON.stringify(vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1))).toContain("待核实");
    expect(outbound.sendMarkdown).not.toHaveBeenCalled();
    await presenter.onEvent(completed("verified answer"));
    await presenter.onEvent({ type: "turn_started", sessionId: "s1", turnId: "turn_1", startedAt: Date.now() });
    await presenter.onEvent(completed("verified answer"));
    expect(outbound.sendInteractiveCard).toHaveBeenCalledOnce();
    expect(outbound.sendMarkdown).toHaveBeenCalledOnce();
  });
  test("keeps approval and implementation on one card and one complete preview journal", async () => {
    const { outbound } = createFixture();
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-plan-card-"));
    const store = new MemoryStore();
    store.previews = new TurnPreviewJournal(directory);
    const presenter = new FeishuTurnPresenter(outbound, store, undefined, { normalIntervalMs: 1, criticalGapMs: 0,
      turnPreviewUrl: (id) => "https://preview.test/?turn=" + id });
    const id = { sessionId: "s1", turnId: "plan" };
    const startedAt = Date.now() - 10_000;
    try {
      presenter.registerSession("s1", "chat_id:c1:thread_id:topic", "Task");
      await presenter.startPendingTurn("s1", "chat_id:c1:thread_id:topic", "Task",
        { messageId: "root", replyInThread: true }, "original prompt", ["prompt.png"]);
      await presenter.onEvent({ ...id, type: "turn_started", startedAt });
      await presenter.onEvent({ ...id, type: "progress", activityId: "commentary:plan", text: "Plan: preserve the old content" });
      const planningSteps = [{ text: "Previous planning checklist", status: "completed" as const }];
      await presenter.onEvent({ ...id, type: "plan_updated", steps: planningSteps });
      const fullOutput = "original output\n".repeat(10_000);
      await presenter.onEvent({ ...id, type: "tool_updated", tool: { id: "before", title: "Inspect", kind: "command",
        status: "completed", output: fullOutput } });
      const request = { id: "approval-1", kind: "mode_change" as const, title: "Review implementation", reason: "Run tests",
        options: [{ id: "accept" as const, label: "Approve Plan" }] };
      await presenter.onEvent({ ...id, type: "approval_requested", request });
      await presenter.onEvent({ ...id, type: "approval_resolved", requestId: request.id, decision: "accept" });
      const before = fs.statSync(store.previews.file("plan")).size;
      await presenter.onEvent({ ...id, type: "turn_completed", approvedPlan: true, finalResponse: "Do not send the plan as final" });
      expect(outbound.replyMarkdown).not.toHaveBeenCalled();
      expect(outbound.deleteReaction).not.toHaveBeenCalled();
      expect(store.getTurnSnapshot("plan")).toMatchObject({ status: "running" });
      await presenter.startPendingTurn("s1", "chat_id:c1:thread_id:topic", "Task", undefined, "synthetic implementation prompt");
      await presenter.onEvent({ sessionId: "s1", turnId: "implementation", type: "turn_started", startedAt: startedAt + 5000 });
      await presenter.onEvent({ sessionId: "s1", turnId: "implementation", type: "progress", activityId: "commentary:impl", text: "Implementing" });
      await presenter.onEvent({ sessionId: "s1", turnId: "implementation", type: "tool_started", tool: {
        id: "before", title: "Repeated ID", kind: "command", status: "running", command: "npm test",
      } });
      await presenter.onEvent({ sessionId: "s1", turnId: "implementation", type: "tool_output_delta", toolId: "before", delta: "new output" });
      await presenter.onEvent({ sessionId: "s1", turnId: "implementation", type: "tool_updated", tool: {
        id: "before", title: "Repeated ID", kind: "command", status: "completed",
      } });
      await presenter.flushAll();
      expect(outbound.replyInteractiveCard).toHaveBeenCalledOnce();
      expect(outbound.sendInteractiveCard).not.toHaveBeenCalled();
      const card = JSON.stringify(vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)?.[1]);
      for (const text of ["Plan: preserve", "审批请求", "Review implementation", "用户选择", "Approve Plan", "Implementing"])
        expect(card).toContain(text);
      expect(card).toContain('"action":"turn_cancel","sessionId":"s1","turnId":"implementation"');
      expect(card).toContain("https://preview.test/?turn=plan");
      expect(card).not.toContain('"action":"approval"');
      expect(card).not.toContain("Previous planning checklist");
      expect(store.getTurnSnapshot("plan")).toMatchObject({
        status: "completed", continuedToTurnId: "implementation", plan: planningSteps,
      });
      expect(store.getTurnSnapshot("implementation")).toMatchObject({ status: "running", prompt: "original prompt",
        promptImagePaths: ["prompt.png"], previewTurnId: "plan", startedAt });
      expect(store.previews.has("implementation")).toBe(false);
      expect(fs.statSync(store.previews.file("plan")).size - before).toBeLessThan(15_000);
      expect(store.previews.load("plan")?.fullToolOutputs?.before).toBe(fullOutput);
      expect(store.previews.load("plan")?.fullToolOutputs?.["implementation:before"]).toBe("new output");
      const history = store.previews.load("plan")!;
      expect(history.plan).toEqual([]);
      expect(history.activities.filter((a) => a.id.startsWith("approval:"))).toHaveLength(1);
      const reopened = new FeishuTurnPresenter(outbound, store, undefined, { criticalGapMs: 0,
        turnPreviewUrl: (id) => "https://preview.test/?turn=" + id });
      expect(reopened.getTurnPreviewUrl("implementation")).toBe("https://preview.test/?turn=plan");
      await reopened.onEvent({ sessionId: "s1", turnId: "implementation", type: "progress", activityId: "commentary:recovered", text: "After recovery" });
      await reopened.onEvent({ sessionId: "s1", turnId: "implementation", type: "turn_completed", finalResponse: "Done", durationMs: 2500 });
      expect(store.previews.load("plan")).toMatchObject({ status: "completed", durationMs: 7500 });
      expect(store.previews.load("plan")?.activities.some((a) => a.kind === "assistant" && a.text === "After recovery")).toBe(true);
      await reopened.onEvent({ ...id, type: "turn_completed", finalResponse: "stale plan" });
      await reopened.showActivityPage("chat_id:c1:thread_id:topic", "plan", "latest", "thread_progress_1");
      expect(JSON.stringify(vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)?.[1])).toContain("After recovery");
      expect(outbound.replyMarkdown).toHaveBeenCalledExactlyOnceWith("chat_id:c1:thread_id:topic",
        { messageId: "root", replyInThread: true }, "Done", expect.any(String));
      expect(outbound.replyInteractiveCard).toHaveBeenCalledOnce();
      // Stop the original in-memory timer without changing the persisted result.
      await presenter.onEvent({ sessionId: "s1", turnId: "implementation", type: "turn_completed", finalResponse: "", durationMs: 2500 });
    } finally { store.previews.close(); fs.rmSync(directory, { recursive: true, force: true }); }
  });

  test("retains distinct approval decisions across repeated plan handoffs on one card", async () => {
    const { outbound } = createFixture();
    const store = new MemoryStore();
    const presenter = new FeishuTurnPresenter(outbound, store, undefined, { criticalGapMs: 0 });
    presenter.registerSession("s1", "chat_id:c1");
    const startedAt = Date.now() - 10_000;
    const turns = ["plan", "implementation", "revision"];
    await presenter.onEvent({ sessionId: "s1", turnId: turns[0]!, type: "turn_started", startedAt });
    for (const [index, turnId] of turns.entries()) {
      const id = { sessionId: "s1", turnId };
      await presenter.onEvent({ ...id, type: "approval_requested", request: {
        id: "repeated-id", title: "Request " + turnId, options: [{ id: "accept", label: "Approve " + turnId }],
      } });
      await presenter.onEvent({ ...id, type: "approval_resolved", requestId: "repeated-id", decision: "accept" });
      if (index < turns.length - 1) {
        await presenter.onEvent({ ...id, type: "turn_completed", approvedPlan: true, finalResponse: "" });
        await presenter.startPendingTurn("s1", "chat_id:c1");
        await presenter.onEvent({ sessionId: "s1", turnId: turns[index + 1]!, type: "turn_started", startedAt: startedAt + (index + 1) * 1_000 });
      }
    }
    await presenter.onEvent({ sessionId: "s1", turnId: "revision", type: "progress", activityId: "commentary:final", text: "Draft answer" });
    await presenter.onEvent({ sessionId: "s1", turnId: "revision", type: "agent_text_delta", replacesActivityId: "commentary:final", text: "Final answer" });
    await presenter.onEvent({ sessionId: "s1", turnId: "revision", type: "turn_completed", finalResponse: "Final answer", durationMs: 3_000 });
    const snapshot = store.getTurnSnapshot("revision") as TurnViewState;
    expect(snapshot).toMatchObject({ startedAt, durationMs: 5_000, previewTurnId: "plan", continuedFromTurnId: "implementation" });
    expect(snapshot.activities).toHaveLength(3);
    for (const [index, turnId] of turns.entries()) expect(snapshot.activities[index]).toMatchObject({
      id: "approval:" + turnId + ":repeated-id", text: expect.stringContaining("Approve " + turnId),
    });
    await presenter.showActivityPage("chat_id:c1", "plan", "latest", "progress_1");
    const card = JSON.stringify(vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)?.[1]);
    for (const turnId of turns) expect(card).toContain("Approve " + turnId);
    expect(card).not.toContain("Draft answer");
    expect(outbound.sendInteractiveCard).toHaveBeenCalledOnce();
    expect(outbound.sendMarkdown).toHaveBeenCalledOnce();
  });

  test("retries handoff on the same card and stops reusing it after cancellation", async () => {
    const { outbound } = createFixture();
    const store = new MemoryStore();
    const presenter = new FeishuTurnPresenter(outbound, store, undefined, { criticalGapMs: 0 });
    presenter.registerSession("s1", "chat_id:c1");
    await presenter.onEvent({ type: "turn_started", sessionId: "s1", turnId: "plan", startedAt: Date.now() });
    await presenter.onEvent({ type: "turn_completed", sessionId: "s1", turnId: "plan", approvedPlan: true, finalResponse: "" });
    await presenter.failPendingTurn("s1", "transient failure; retrying");
    await presenter.startPendingTurn("s1", "chat_id:c1");
    expect(outbound.sendInteractiveCard).toHaveBeenCalledOnce();
    expect(store.getTurnSnapshot("plan")).toMatchObject({ status: "running", error: undefined });
    await presenter.onEvent({ type: "turn_cancelled", sessionId: "s1", turnId: "plan" });
    await presenter.startPendingTurn("s1", "chat_id:c1", undefined, undefined, "unrelated prompt");
    expect(outbound.sendInteractiveCard).toHaveBeenCalledTimes(2);
    await presenter.failPendingTurn("s1", "cleanup");
  });

  test.each(["accept", "acceptForSession", "decline", "cancel"] as const)("keeps %s approval history visible with no live buttons", async (decision) => {
    const { presenter, outbound } = createFixture();
    const id = { sessionId: "s1", turnId: "turn_1" };
    await presenter.onEvent({ ...id, type: "turn_started", startedAt: Date.now() });
    await presenter.onEvent({ ...id, type: "approval_requested", request: {
      id: "approval", title: "Check the operation", reason: "Explain why", command: "npm test",
      options: [{ id: decision, label: "Choice " + decision }],
    } });
    await presenter.flushAll();
    let card = JSON.stringify(vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)?.[1]);
    expect(card).toContain('"action":"approval"');
    expect(card).not.toContain("等待选择");
    await presenter.onEvent({ ...id, type: "approval_resolved", requestId: "approval", decision });
    await presenter.onEvent({ ...id, type: "approval_resolved", requestId: "approval", decision });
    await presenter.onEvent(completed("done"));
    card = JSON.stringify(vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)?.[1]);
    for (const text of ["Check the operation", "Explain why", "npm test", "Choice " + decision]) expect(card).toContain(text);
    expect(card).not.toContain('"action":"approval"');
    expect(card.match(/用户选择/g)).toHaveLength(1);
    expect(outbound.sendInteractiveCard).toHaveBeenCalledOnce();
  });
  test("keeps automatic approval history without prompting or attributing a user choice", async () => {
    const { presenter, outbound } = createFixture();
    const id = { sessionId: "s1", turnId: "turn_1" };
    await presenter.onEvent({ ...id, type: "turn_started", startedAt: Date.now() });
    await presenter.onEvent({ ...id, type: "approval_requested", request: {
      id: "auto-plan", kind: "mode_change", automatic: true, title: "确认方案并开始执行", reason: "Implement and test",
      options: [{ id: "accept", label: "Approve Plan" }],
    } });
    await presenter.onEvent({ ...id, type: "tool_updated", tool: { id: "exit", kind: "function", title: "ExitPlanMode", status: "completed" } });
    await presenter.flushAll();
    let card = JSON.stringify(vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)?.[1]);
    expect(card).toContain("正在自动同意");
    expect(card).not.toContain('"action":"approval"');
    expect(card).not.toContain("等待确认");
    await presenter.onEvent({ ...id, type: "approval_resolved", requestId: "auto-plan", decision: "accept", automatic: true });
    await presenter.onEvent({ ...id, type: "turn_completed", approvedPlan: true, finalResponse: "" });
    await presenter.startPendingTurn("s1", "chat_id:c1");
    await presenter.onEvent({ sessionId: "s1", turnId: "impl", type: "turn_started", startedAt: Date.now() });
    await presenter.onEvent({ sessionId: "s1", turnId: "impl", type: "turn_completed", finalResponse: "Done" });
    card = JSON.stringify(vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)?.[1]);
    expect(card).toContain("自动同意（auto）");
    expect(card).toContain("Implement and test");
    expect(card).not.toContain("用户选择");
    expect(card).not.toContain('"action":"approval"');
    expect(outbound.sendInteractiveCard).toHaveBeenCalledOnce();
    expect(outbound.sendMarkdown).toHaveBeenCalledOnce();
  });

  test("links known external Turn origins without inventing a snapshot and hides unknown or disabled previews", () => {
    const { store, outbound } = createFixture();
    const origins = { ...store, getTurnRuntimeOrigin: vi.fn((id: string) => id === "external" ? { agentName: "codex", remoteSessionId: "thread" } : undefined) };
    const url = vi.fn((id: string) => `https://viewer.test/turn?turn=${id}`);
    const presenter = new FeishuTurnPresenter(outbound, origins, undefined, { turnPreviewUrl: url });
    expect(presenter.getTurnPreviewUrl("external")).toBe("https://viewer.test/turn?turn=external");
    expect(presenter.getTurnPreviewUrl("unknown")).toBeUndefined();
    expect(presenter.getTurnPreviewUrl("pending_external")).toBeUndefined();
    expect(store.saveTurnSnapshot).not.toHaveBeenCalled();
    expect(new FeishuTurnPresenter(outbound, origins).getTurnPreviewUrl("external")).toBeUndefined();
  });

  test("provides the progress-card Preview URL only for available real Turn snapshots", async () => {
    const { outbound } = createFixture();
    const store = new MemoryStore();
    const url = vi.fn((turnId: string) => `https://viewer.example/prefix/turn-preview/signed?turn=${turnId}`);
    const workspace = vi.fn(() => "https://viewer.example/prefix/workspace/signed?task=s1&list=changes");
    const presenter = new FeishuTurnPresenter(outbound, store, undefined, { criticalGapMs: 0, turnPreviewUrl: url, workspaceUrl: workspace });
    presenter.registerSession("s1", "chat_id:c1", "Task", process.cwd());
    expect(presenter.getTurnPreviewUrl("missing")).toBeUndefined();
    expect(url).not.toHaveBeenCalled();
    const pending = await presenter.startPendingTurn("s1", "chat_id:c1", "Task");
    expect(presenter.getTurnPreviewUrl(pending!)).toBeUndefined();
    await presenter.onEvent({ type: "turn_started", sessionId: "s1", turnId: "turn_1", startedAt: Date.now() });
    expect(presenter.getTurnPreviewUrl("turn_1")).toBe(url("turn_1"));
    await presenter.flushAll();
    const progress = JSON.stringify(vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)?.[1]);
    expect(progress).toContain(url("turn_1"));
    expect(workspace).toHaveBeenCalledWith(process.cwd(), "s1");
    expect(progress).toContain(workspace.mock.results[0]?.value);
    await presenter.onEvent(completed());
    const recovered = new FeishuTurnPresenter(outbound, store, undefined, { turnPreviewUrl: url });
    expect(recovered.getTurnPreviewUrl("turn_1")).toBe(url("turn_1"));
    expect(new FeishuTurnPresenter(outbound, store).getTurnPreviewUrl("turn_1")).toBeUndefined();
    expect(new FeishuTurnPresenter(outbound, store, undefined, { turnPreviewUrl: () => undefined }).getTurnPreviewUrl("turn_1")).toBeUndefined();
    store.saveTurnSnapshot("mismatched", "s1", store.getTurnSnapshot("turn_1"));
    expect(recovered.getTurnPreviewUrl("mismatched")).toBeUndefined();
  });


  test("persists preview-only reasoning without refreshing or changing the thinking card", async () => {
    const { outbound } = createFixture();
    const store = new MemoryStore();
    const presenter = new FeishuTurnPresenter(outbound, store, undefined, { normalIntervalMs: 1, criticalGapMs: 0 });
    presenter.registerSession("s1", "chat_id:c1");
    await presenter.onEvent({ type: "turn_started", sessionId: "s1", turnId: "turn_1", startedAt: Date.now() });
    await presenter.flushAll();
    const before = store.getTurnSnapshot("turn_1") as TurnViewState;
    vi.mocked(outbound.updateInteractiveCard).mockClear();
    await presenter.onEvent({ type: "reasoning_delta", sessionId: "s1", turnId: "turn_1", itemId: "r1", contentIndex: 0, text: "Body" });
    await presenter.onEvent({ type: "reasoning_completed", sessionId: "s1", turnId: "turn_1", itemId: "r1", summary: ["Summary"], content: ["Final body"] });
    const after = store.getTurnSnapshot("turn_1") as TurnViewState;
    expect(after.reasoningItems).toEqual([{ itemId: "r1", afterActivityId: undefined, summary: ["Summary"], content: ["Final body"], completed: true }]);
    expect(new CardRenderer().renderTurn(after)).toEqual(new CardRenderer().renderTurn(before));
    expect(outbound.updateInteractiveCard).not.toHaveBeenCalled();
    expect(outbound.sendInteractiveCard).toHaveBeenCalledOnce();
    expect(outbound.sendMarkdown).not.toHaveBeenCalled();
    await presenter.onEvent(completed());
  });

  test("refreshes runtime warnings promptly on the same card without ending the turn", async () => {
    const { outbound } = createFixture();
    const store = new MemoryStore();
    const presenter = new FeishuTurnPresenter(outbound, store, undefined, {
      normalIntervalMs: 60_000, criticalGapMs: 0,
    });
    presenter.registerSession("s1", "chat_id:c1");
    await presenter.onEvent({ type: "turn_started", sessionId: "s1", turnId: "turn_1", startedAt: Date.now() });
    await presenter.flushAll();
    vi.mocked(outbound.updateInteractiveCard).mockClear();
    for (const text of [
      "运行请求出错，Agent 正在重试：Reconnecting... 1/5\n\nrate_limit_reached (code=3003). Please try again in 60 seconds.",
      "运行请求出错，Agent 正在重试：Reconnecting... 2/5\n\nHTTP 503: Service unavailable",
    ]) {
      await presenter.onEvent({
        type: "progress", sessionId: "s1", turnId: "turn_1", severity: "warning",
        activityId: "commentary:runtime-error:turn_1", append: false, text,
      });
      await vi.waitFor(() => expect(JSON.stringify(vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)?.[1]))
        .toContain(JSON.stringify(text).slice(1, -1)));
      expect(store.getTurnSnapshot("turn_1")).toMatchObject({
        status: "running", activities: [{ kind: "assistant", id: "commentary:runtime-error:turn_1", text }],
      });
    }
    expect(outbound.sendInteractiveCard).toHaveBeenCalledOnce();
    expect(outbound.sendMarkdown).not.toHaveBeenCalled();
    await presenter.onEvent(completed("Recovered"));
    expect(outbound.sendMarkdown).toHaveBeenCalledExactlyOnceWith("chat_id:c1", "Recovered", expect.any(String));
    await presenter.flushAll();
  });

  test("shows requested details without claiming the live card or redelivering the answer", async () => {
    const { outbound } = createFixture();
    const store = new MemoryStore();
    const presenter = new FeishuTurnPresenter(outbound, store, undefined, {
      criticalGapMs: 0,
      turnPreviewUrl: (turnId) => `https://preview.example.test/${turnId}`,
    });
    presenter.registerSession("s1", "chat_id:c1");
    await presenter.onEvent({ type: "turn_started", sessionId: "s1", turnId: "turn_1", startedAt: Date.now() });
    await presenter.flushAll();
    const delivery = store.getTurnDelivery("turn_1");
    const updates = vi.mocked(outbound.updateInteractiveCard).mock.calls.length;

    await presenter.showDetails("chat_id:c1:thread_id:details", "turn_1");
    expect(outbound.sendInteractiveCard).toHaveBeenLastCalledWith("chat_id:c1:thread_id:details", expect.any(Object));
    const card = JSON.stringify(vi.mocked(outbound.sendInteractiveCard).mock.calls.at(-1)?.[1]);
    expect(card).toContain("https://preview.example.test/turn_1");
    expect(card).toContain("Turn: `turn_1`");
    expect(store.getTurnDelivery("turn_1")).toEqual(delivery);
    expect(outbound.updateInteractiveCard).toHaveBeenCalledTimes(updates);
    expect(outbound.sendMarkdown).not.toHaveBeenCalled();

    await presenter.onEvent(completed());
    expect(outbound.sendMarkdown).toHaveBeenCalledExactlyOnceWith("chat_id:c1", "answer", expect.any(String));
    await presenter.showDetails("chat_id:c1:thread_id:details", "turn_1");
    expect(outbound.sendMarkdown).toHaveBeenCalledOnce();
    await presenter.flushAll();
  });

  test("adds the stable Turn Preview URL after the pending Turn receives its App Server ID", async () => {
    const outbound: FeishuOutbound = {
      sendText: vi.fn(async () => "text_1"),
      sendMarkdown: vi.fn(async () => "final_1"),
      sendInteractiveCard: vi.fn(async () => "progress_1"),
      updateInteractiveCard: vi.fn(async () => undefined),
    };
    const presenter = new FeishuTurnPresenter(outbound, new MemoryStore(), undefined, {
      criticalGapMs: 0,
      turnPreviewUrl: (turnId) => `https://preview.example.test/${turnId}`,
    });
    presenter.registerSession("s1", "chat_id:c1");

    await presenter.startPendingTurn("s1", "chat_id:c1", undefined, undefined, "Preview this Turn");
    expect(JSON.stringify((outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls[0]?.[1]))
      .not.toContain("preview.example.test");

    await presenter.onEvent({ type: "turn_started", sessionId: "s1", turnId: "turn_1", startedAt: Date.now() });
    await presenter.flushAll();
    const updated = JSON.stringify((outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1]);
    expect(updated).toContain("https://preview.example.test/turn_1");
    expect(updated).toContain("Preview");
  });

  test("creates one progress card and delivers a duplicated completion once", async () => {
    const { presenter, outbound, store } = createFixture();
    await presenter.onEvent({ type: "turn_started", sessionId: "s1", turnId: "turn_1", startedAt: Date.now() - 1_000 });
    await Promise.all([presenter.onEvent(completed()), presenter.onEvent(completed())]);

    expect(outbound.sendInteractiveCard).toHaveBeenCalledOnce();
    expect(outbound.sendMarkdown).toHaveBeenCalledOnce();
    expect(outbound.addReaction).toHaveBeenCalledOnce();
    expect(outbound.addReaction).toHaveBeenCalledWith("progress_1", "OnIt");
    expect(outbound.deleteReaction).toHaveBeenCalledOnce();
    expect(outbound.deleteReaction).toHaveBeenCalledWith("progress_1", "reaction_1");
    expect(store.markFinalDelivered).toHaveBeenCalledOnce();
    expect(store.markFinalDelivered).toHaveBeenCalledWith("turn_1", ["final_1"]);
    expect(store.saveTurnSnapshot).toHaveBeenCalledWith(
      "turn_1",
      "s1",
      expect.objectContaining({ projectCwd: "D:\\dev\\agent-bot" }),
      "chat_id:c1",
    );
  });

  test("normalizes project-local and external file link labels before delivering the final answer", async () => {
    const { presenter, outbound } = createFixture();
    await presenter.onEvent({ type: "turn_started", sessionId: "s1", turnId: "turn_1", startedAt: Date.now() });
    await presenter.onEvent(completed([
      "[inside.ts](D:\\dev\\agent-bot\\src\\inside.ts:10)",
      "[app.ts](D:\\dev\\agent-bot\\src\\app.ts:11)",
      "[runner.py](C:\\Users\\Admin\\runtime\\runner.py:122)",
    ].join("\n")));

    expect(outbound.sendMarkdown).toHaveBeenCalledWith(
      "chat_id:c1",
      [
        "[inside.ts:10](D:\\dev\\agent-bot\\src\\inside.ts:10)",
        "[app.ts:11](D:\\dev\\agent-bot\\src\\app.ts:11)",
        "runner.py(`C:\\Users\\Admin\\runtime\\runner.py:122`)",
      ].join("\n"),
      expect.stringMatching(/^codex-final-/),
    );
  });

  test("uses the local file viewer resolver for final answer links", async () => {
    const outbound: FeishuOutbound = {
      sendText: vi.fn(async () => "text_1"),
      sendMarkdown: vi.fn(async () => "final_1"),
      sendInteractiveCard: vi.fn(async () => "progress_1"),
      updateInteractiveCard: vi.fn(async () => undefined),
    };
    const store = new MemoryStore();
    const presenter = new FeishuTurnPresenter(outbound, store, undefined, {
      criticalGapMs: 0,
      localFileUrl: (_filePath, reference) => `http://127.0.0.1:3210/view/file?sig=signed${reference ? "#L10" : ""}`,
    });
    presenter.registerSession("s1", "chat_id:c1", undefined, "D:\\dev\\agent-bot");

    await presenter.onEvent({ type: "turn_started", sessionId: "s1", turnId: "turn_1", startedAt: Date.now() });
    await presenter.onEvent(completed("[inside.ts](D:\\dev\\agent-bot\\src\\inside.ts:10)"));

    expect(outbound.sendMarkdown).toHaveBeenCalledWith(
      "chat_id:c1",
      "[inside.ts:10](http://127.0.0.1:3210/view/file?sig=signed#L10)",
      expect.stringMatching(/^codex-final-/),
    );
  });

  test("uses the local file viewer resolver for live and historical thinking-card links", async () => {
    const outbound: FeishuOutbound = {
      sendText: vi.fn(async () => "text_1"),
      sendMarkdown: vi.fn(async () => "final_1"),
      sendInteractiveCard: vi.fn(async () => "progress_1"),
      updateInteractiveCard: vi.fn(async () => undefined),
    };
    const store = new MemoryStore();
    const presenter = new FeishuTurnPresenter(outbound, store, undefined, {
      criticalGapMs: 0,
      localFileUrl: () => "http://127.0.0.1:3210/view/log?sig=signed",
    });
    presenter.registerSession("s1", "chat_id:c1", undefined, "D:\\dev\\agent-bot");

    await presenter.onEvent({ type: "turn_started", sessionId: "s1", turnId: "turn_1", startedAt: Date.now() });
    await presenter.onEvent({
      type: "progress",
      sessionId: "s1",
      turnId: "turn_1",
      activityId: "commentary:log",
      text: "日志：[compact_snapshot_text_20260830.log](D:\\dev\\agent-bot\\compact_snapshot_text_20260830.log)",
    });
    await presenter.flushAll();

    const liveCard = JSON.stringify(
      (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1],
    );
    expect(liveCard).toContain("http://127.0.0.1:3210/view/log?sig=signed");
    expect(JSON.stringify(store.getTurnSnapshot("turn_1"))).not.toContain("http://127.0.0.1:3210");

    await presenter.showDetails("chat_id:c1", "turn_1");
    const detailsCard = JSON.stringify(
      (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1],
    );
    expect(detailsCard).toContain("http://127.0.0.1:3210/view/log?sig=signed");

    await presenter.showActivityPage("chat_id:c1", "turn_1", 0, "history_card");
    const historyCard = JSON.stringify(
      (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1],
    );
    expect(historyCard).toContain("http://127.0.0.1:3210/view/log?sig=signed");
  });

  test.each([
    [false, "outputs/jev-ultrafast-vs-aha-bua.md"], [true, "outputs/jev-ultrafast-vs-aha-bua.md"],
    [false, ".tmp/workspace-compact-tools.png"], [true, ".tmp/workspace-compact-tools.png"],
  ] as const)("resolves relative file links in cards and final replies (topic: %s, file: %s)", async (topic, file) => {
    const { outbound } = createFixture();
    const store = new MemoryStore();
    const viewerUrl = "http://127.0.0.1:3210/preview/report?path=report.md";
    const localFileUrl = vi.fn(() => viewerUrl);
    const presenter = new FeishuTurnPresenter(outbound, store, undefined, {
      criticalGapMs: 0, localFileUrl,
    });
    const projectCwd = "C:\\Users\\Admin\\Documents\\Codex\\2026-09-20\\jev";
    presenter.registerSession("s1", "chat_id:c1", undefined, projectCwd);
    const replyTarget = { messageId: "topic_root", replyInThread: true } as const;
    if (topic) await presenter.startPendingTurn("s1", "chat_id:c1", undefined, replyTarget);
    const markdown = `[查看文件](${file})`;
    await presenter.onEvent({ type: "turn_started", sessionId: "s1", turnId: "turn_1", startedAt: Date.now() });
    await presenter.onEvent({
      type: "progress", sessionId: "s1", turnId: "turn_1", activityId: "commentary:report", text: markdown,
    });
    await presenter.flushAll();
    expect(JSON.stringify(vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)?.[1])).toContain(viewerUrl);
    await presenter.onEvent(completed(markdown));
    const normalized = `[查看文件](${viewerUrl})`;
    if (topic) {
      expect(outbound.replyMarkdown).toHaveBeenCalledExactlyOnceWith("chat_id:c1", replyTarget, normalized, expect.any(String));
      expect(outbound.sendMarkdown).not.toHaveBeenCalled();
    } else {
      expect(outbound.sendMarkdown).toHaveBeenCalledExactlyOnceWith("chat_id:c1", normalized, expect.any(String));
    }
    expect(localFileUrl).toHaveBeenCalledWith(projectCwd + String.fromCharCode(92) + file.replaceAll("/", String.fromCharCode(92)), undefined);
    expect(store.getTurnSnapshot("turn_1")).toMatchObject({ finalResponse: markdown, projectCwd });
    expect(JSON.stringify(store.getTurnSnapshot("turn_1"))).not.toContain(viewerUrl);
    await presenter.showDetails("chat_id:c1", "turn_1");
    expect(JSON.stringify(vi.mocked(outbound.sendInteractiveCard).mock.calls.at(-1)?.[1])).toContain(viewerUrl);
    await presenter.showActivityPage("chat_id:c1", "turn_1", 0, "history_card");
    expect(JSON.stringify(vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)?.[1])).toContain(viewerUrl);
    await presenter.flushAll();
  });

  test("adds Agent Bot branding only to the last chunk of a long final answer", async () => {
    const { outbound, store } = createFixture();
    const presenter = new FeishuTurnPresenter(outbound, store, undefined, {
      finalChunkLength: 128,
      criticalGapMs: 0,
    });
    presenter.registerSession("s1", "chat_id:c1");

    await presenter.onEvent({ type: "turn_started", sessionId: "s1", turnId: "turn_1", startedAt: Date.now() });
    await presenter.onEvent(completed("x".repeat(150)));

    const chunks = (outbound.sendMarkdown as ReturnType<typeof vi.fn>).mock.calls
      .map((call) => call[1] as string);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.slice(0, -1).every((chunk) => !chunk.includes("Powered by [AgentBot]"))).toBe(true);
    expect(chunks.at(-1)).toMatch(
      /----\n\n> Powered by \[AgentBot\]\(https:\/\/keyou\.github\.io\/agent-bot\/\)$/u,
    );
    expect(chunks.every((chunk) => chunk.length <= 128)).toBe(true);
  });

  test("adds linked Agent Bot branding to a long final answer that still fits one chunk", async () => {
    const { presenter, outbound } = createFixture();
    const answer = "x".repeat(601);

    await presenter.onEvent({ type: "turn_started", sessionId: "s1", turnId: "turn_1", startedAt: Date.now() });
    await presenter.onEvent(completed(answer));

    expect(outbound.sendMarkdown).toHaveBeenCalledOnce();
    expect((outbound.sendMarkdown as ReturnType<typeof vi.fn>).mock.calls[0]?.[1]).toBe(
      `${answer}\n\n----\n\n> Powered by [AgentBot](https://keyou.github.io/agent-bot/)`,
    );
  });

  test("does not add Agent Bot branding to a final answer with at most 600 characters", async () => {
    const { presenter, outbound } = createFixture();
    const answer = "x".repeat(600);

    await presenter.onEvent({ type: "turn_started", sessionId: "s1", turnId: "turn_1", startedAt: Date.now() });
    await presenter.onEvent(completed(answer));

    expect(outbound.sendMarkdown).toHaveBeenCalledOnce();
    expect((outbound.sendMarkdown as ReturnType<typeof vi.fn>).mock.calls[0]?.[1]).toBe(answer);
  });

  test("delivers completion after an earlier cancelled event for the same turn", async () => {
    const { presenter, outbound } = createFixture();
    await presenter.onEvent({
      type: "turn_started",
      sessionId: "s1",
      turnId: "turn_1",
      startedAt: Date.now() - 1_000,
    });
    await presenter.onEvent({ type: "turn_cancelled", sessionId: "s1", turnId: "turn_1" });
    await presenter.onEvent(completed("completed after stale cancellation"));

    expect(outbound.sendMarkdown).toHaveBeenCalledOnce();
    expect(outbound.sendMarkdown).toHaveBeenCalledWith(
      "chat_id:c1",
      "completed after stale cancellation",
      expect.stringMatching(/^codex-final-/),
    );
  });

  test.each([
    [
      "failed",
      { type: "turn_failed", sessionId: "s1", turnId: "turn_1", message: "network failed" } satisfies AgentEvent,
      "ERROR",
    ],
    [
      "cancelled",
      { type: "turn_cancelled", sessionId: "s1", turnId: "turn_1" } satisfies AgentEvent,
      "CrossMark",
    ],
  ])("replaces the running thinking-card reaction when a turn is %s", async (_status, event, terminalEmoji) => {
    const { presenter, outbound } = createFixture();
    (outbound.addReaction as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce("reaction_running")
      .mockResolvedValueOnce("reaction_terminal");

    await presenter.onEvent({ type: "turn_started", sessionId: "s1", turnId: "turn_1", startedAt: Date.now() });
    await presenter.onEvent(event);

    expect(outbound.addReaction).toHaveBeenNthCalledWith(1, "progress_1", "OnIt");
    expect(outbound.addReaction).toHaveBeenNthCalledWith(2, "progress_1", terminalEmoji);
    expect(outbound.deleteReaction).toHaveBeenCalledWith("progress_1", "reaction_running");
  });

  test("does not let thinking-card reaction failures block the final answer", async () => {
    const onError = vi.fn();
    const { presenter, outbound } = createFixture();
    (outbound.addReaction as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("missing reaction scope"));
    const resilientPresenter = new FeishuTurnPresenter(outbound, {
      saveTurnSnapshot: vi.fn(),
      promotePendingTurn: vi.fn(),
      getTurnSnapshot: vi.fn(),
      getTurnContextKey: vi.fn(),
      saveTurnDelivery: vi.fn(),
      saveFinalDeliveryProgress: vi.fn(),
      markFinalDelivered: vi.fn(),
      getTurnDelivery: vi.fn(),
    }, undefined, { normalIntervalMs: 1, criticalGapMs: 0, onError });
    resilientPresenter.registerSession("s1", "chat_id:c1");

    await resilientPresenter.onEvent({
      type: "turn_started",
      sessionId: "s1",
      turnId: "turn_1",
      startedAt: Date.now(),
    });
    await resilientPresenter.onEvent(completed());

    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: "missing reaction scope" }));
    expect(outbound.sendMarkdown).toHaveBeenCalledOnce();
  });

  test("delivers generated images when Codex completes with an empty text response", async () => {
    const { presenter, outbound } = createFixture();
    await presenter.onEvent({ type: "turn_started", sessionId: "s1", turnId: "turn_1", startedAt: Date.now() });
    await presenter.onEvent({
      type: "tool_updated",
      sessionId: "s1",
      turnId: "turn_1",
      tool: {
        id: "generated_1",
        title: "生成图片",
        kind: "image_generation",
        status: "completed",
        imagePath: "D:\\images\\avatar.png",
      },
    });
    await presenter.onEvent(completed(""));

    expect(outbound.sendMarkdown).toHaveBeenCalledWith(
      "chat_id:c1",
      "![生成图片 1](<D:/images/avatar.png>)",
      expect.stringMatching(/^codex-final-/),
    );
  });

  test("reuses the immediate starting card and Workspace request ID when the real turn id arrives", async () => {
    const { presenter, outbound, store } = createFixture();
    const request = "b9da5eec-3f50-453d-88ba-713049707947";
    await presenter.startPendingTurn("s1", "chat_id:c1", undefined, undefined, "Workspace prompt", undefined, request);
    const pendingTurnId = (store.saveTurnSnapshot as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as string;
    await presenter.onEvent({ type: "turn_started", sessionId: "s1", turnId: "turn_1", startedAt: Date.now() - 1_000 });
    expect(outbound.sendInteractiveCard).toHaveBeenCalledOnce();
    expect(store.promotePendingTurn).toHaveBeenCalledWith(
      pendingTurnId,
      "turn_1",
      "s1",
      expect.objectContaining({ turnId: "turn_1", status: "running", promptRequestId: request, prompt: "Workspace prompt" }),
      "chat_id:c1",
    );
    await vi.waitFor(() => expect(outbound.updateInteractiveCard).toHaveBeenCalled());
  });

  test("persists and promotes a local Workspace prompt while the Feishu card is still pending", async () => {
    const { outbound } = createFixture();
    const store = new MemoryStore();
    const presenter = new FeishuTurnPresenter(outbound,store,undefined,{criticalGapMs:0});
    presenter.registerSession("s1","chat_id:c1");
    let failCard!: (error: Error) => void;
    vi.mocked(outbound.sendInteractiveCard).mockImplementationOnce(() => new Promise((_resolve,reject) => { failCard = reject; }));
    const images = ["C:/cache/workspace.png"], request = "workspace-request";
    const pendingId = await presenter.startPendingTurn("s1","chat_id:c1",undefined,undefined,"Check this image",images,request,true);
    expect(store.getTurnSnapshot(pendingId!)).toMatchObject({prompt:"Check this image",promptImagePaths:images,promptRequestId:request});
    const starting = presenter.onEvent({ type:"turn_started",sessionId:"s1",turnId:"turn_1",startedAt:Date.now() });
    expect(store.getTurnSnapshot("turn_1")).toMatchObject({status:"running",promptImagePaths:images,promptRequestId:request});
    await presenter.appendSteerMessage("s1", "turn_1", "Also inspect the caption", "workspace:steer");
    expect(JSON.stringify(store.getTurnSnapshot("turn_1"))).toContain("Also inspect the caption");
    failCard(new Error("Feishu card unavailable"));
    await starting;
    await presenter.onEvent(completed("The result is saved."));
    expect(store.getTurnSnapshot("turn_1")).toMatchObject({status:"completed",finalResponse:"The result is saved."});
    expect(outbound.sendMarkdown).toHaveBeenCalledWith("chat_id:c1","The result is saved.",expect.any(String));
  });

  test("replaces a failed pending turn with a dedicated card when requested", async () => {
    const { presenter, outbound } = createFixture();
    const replacementCard = {
      schema: "2.0",
      header: { title: { tag: "plain_text", content: "任务被其他程序占用" } },
    };
    await presenter.startPendingTurn("s1", "chat_id:c1", "Occupied task");

    const replaced = await presenter.failPendingTurn("s1", "active writer", replacementCard);

    expect(replaced).toBe(true);
    expect(outbound.updateInteractiveCard).toHaveBeenLastCalledWith("progress_1", replacementCard);
  });

  test("persists and renders the registered Agent label on the starting card", async () => {
    const { presenter, outbound, store } = createFixture();
    presenter.registerSession("s1", "chat_id:c1", undefined, "D:\\dev\\agent-bot", "TraeX", "gpt-5.3-codex");

    await presenter.startPendingTurn("s1", "chat_id:c1");

    expect(store.saveTurnSnapshot).toHaveBeenCalledWith(
      expect.stringMatching(/^pending_/),
      "s1",
      expect.objectContaining({ agentLabel: "TraeX", model: "gpt-5.3-codex" }),
      "chat_id:c1",
    );
    expect(JSON.stringify((outbound.sendInteractiveCard as ReturnType<typeof vi.fn>).mock.calls[0]?.[1]))
      .toContain("正在连接 TraeX…");
  });

  test("updates pending execution settings without relabeling running or completed turns", async () => {
    const { outbound } = createFixture();
    const store = new MemoryStore();
    const presenter = new FeishuTurnPresenter(outbound, store, undefined, { criticalGapMs: 0 });
    const router = new OutboundRouter([{ matches: () => true, outbound, presenter }]);
    router.registerSession("s1", "chat_id:c1", undefined, undefined, "Codex", "old-model", "openai", "high");
    const pendingId = await presenter.startPendingTurn("s1", "chat_id:c1");
    expect(store.getTurnSnapshot(pendingId!)).toMatchObject({ model: "old-model", modelProvider: "openai", reasoningEffort: "high" });
    expect(vi.mocked(outbound.sendInteractiveCard).mock.calls[0]?.[1]).toMatchObject({
      header: { subtitle: { content: expect.stringMatching(/ · old-model · high$/u) } },
    });
    router.updateSessionModel("s1", "old-model", "openai", "xhigh");
    expect(store.getTurnSnapshot(pendingId!)).toMatchObject({ model: "old-model", modelProvider: "openai", reasoningEffort: "xhigh" });
    router.updateSessionModel("s1", "new-model", undefined, "high");
    router.updateSessionModel("s1", undefined, "azure", "xhigh");
    expect(store.getTurnSnapshot(pendingId!)).toMatchObject({ model: "new-model", modelProvider: "azure", reasoningEffort: "xhigh" });
    await presenter.onEvent({ type: "turn_started", sessionId: "s1", turnId: "turn_1", startedAt: Date.now() });
    router.updateSessionModel("s1", "next-model", "other", "low");
    expect(store.getTurnSnapshot("turn_1")).toMatchObject({ model: "new-model", modelProvider: "azure", reasoningEffort: "xhigh" });
    await presenter.onEvent(completed());
    expect(vi.mocked(outbound.updateInteractiveCard).mock.lastCall?.[1]).toMatchObject({
      header: { subtitle: { content: expect.stringMatching(/ · new-model · xhigh$/u) } },
    });
    const nextPendingId = await presenter.startPendingTurn("s1", "chat_id:c1");
    expect(store.getTurnSnapshot(nextPendingId!)).toMatchObject({ model: "next-model", modelProvider: "other", reasoningEffort: "low" });
    expect(vi.mocked(outbound.sendInteractiveCard).mock.lastCall?.[1]).toMatchObject({
      header: { subtitle: { content: expect.stringMatching(/ · next-model · low$/u) } },
    });
    router.updateSessionModel("s1", "next-model", "other", undefined);
    expect(store.getTurnSnapshot(nextPendingId!)).toMatchObject({ reasoningEffort: undefined });
    expect(store.getTurnSnapshot("turn_1")).toMatchObject({ model: "new-model", modelProvider: "azure", reasoningEffort: "xhigh", status: "completed" });
    await presenter.failPendingTurn("s1", "test cleanup");
    presenter.unregisterSession("s1");
    presenter.registerSession("s1", "chat_id:c1");
    const unknownId = await presenter.startPendingTurn("s1", "chat_id:c1");
    expect(store.getTurnSnapshot(unknownId!)).toMatchObject({ model: undefined, modelProvider: undefined, reasoningEffort: undefined });
    await presenter.failPendingTurn("s1", "test cleanup");
  });

  test("updates a persisted progress card instead of sending another card after restart", async () => {
    const { presenter, outbound, store } = createFixture();
    store.getTurnDelivery.mockReturnValue({
      progressMessageId: "persisted_progress",
      finalDelivered: false,
      finalMessageIds: [],
    });

    await presenter.onEvent({
      type: "turn_started",
      sessionId: "s1",
      turnId: "turn_1",
      startedAt: Date.now(),
    });

    expect(outbound.sendInteractiveCard).not.toHaveBeenCalled();
    expect(outbound.updateInteractiveCard).toHaveBeenCalledWith("persisted_progress", expect.any(Object));
  });

  test("keeps a group turn progress card and final answer inside the triggering message thread", async () => {
    const { presenter, outbound, store } = createFixture();
    const target = { messageId: "om_question", replyInThread: true as const };

    await presenter.startPendingTurn("s1", "chat_id:c1", "Group question", target, "Current group prompt");
    await presenter.onEvent({ type: "turn_started", sessionId: "s1", turnId: "turn_1", startedAt: Date.now() });
    await presenter.onEvent(completed("thread answer"));

    expect(outbound.replyInteractiveCard).toHaveBeenCalledWith(
      "chat_id:c1",
      target,
      expect.any(Object),
      expect.stringMatching(/^codex-progress-/),
    );
    expect(outbound.replyMarkdown).toHaveBeenCalledWith(
      "chat_id:c1",
      target,
      "thread answer",
      expect.stringMatching(/^codex-final-/),
    );
    expect(outbound.sendInteractiveCard).not.toHaveBeenCalled();
    expect(outbound.sendMarkdown).not.toHaveBeenCalled();
    expect(store.saveTurnSnapshot).toHaveBeenCalledWith(
      "turn_1",
      "s1",
      expect.objectContaining({ replyTarget: target }),
      "chat_id:c1",
    );
  });

  test("keeps the current prompt in the active card when Codex generates a new task title", async () => {
    const { presenter, outbound } = createFixture();
    presenter.registerSession("s1", "chat_id:c1", "Initial title");
    await presenter.startPendingTurn("s1", "chat_id:c1", "Initial title", undefined, "Current prompt");
    await presenter.onEvent({ type: "turn_started", sessionId: "s1", turnId: "turn_1", startedAt: Date.now() });

    presenter.updateSessionTitle("s1", "Generated title");
    await presenter.flushAll();

    expect(outbound.updateInteractiveCard).toHaveBeenCalledWith(
      "progress_1",
      expect.objectContaining({
        header: expect.objectContaining({
          title: expect.objectContaining({ tag: "plain_text", content: "⏳ 正在处理：Current prompt" }),
        }),
      }),
    );
  });

  test("updates an already-created pending card with the prompt before the real turn starts", async () => {
    const { presenter, outbound, store } = createFixture();
    await presenter.startPendingTurn("s1", "chat_id:c1", "Task title");

    await presenter.startPendingTurn("s1", "chat_id:c1", "Task title", undefined, "Actual prompt");
    await presenter.flushAll();

    expect(store.saveTurnSnapshot).toHaveBeenLastCalledWith(
      expect.stringMatching(/^pending_/),
      "s1",
      expect.objectContaining({ prompt: "Actual prompt" }),
      "chat_id:c1",
    );
    expect(outbound.updateInteractiveCard).toHaveBeenCalledWith(
      "progress_1",
      expect.objectContaining({
        header: expect.objectContaining({
          title: expect.objectContaining({ tag: "plain_text", content: "⏳ 正在处理：Actual prompt" }),
        }),
      }),
    );
  });

  test("persists image-only pending updates and steer attachments across snapshot recovery", async () => {
    const { outbound } = createFixture();
    const store = new MemoryStore();
    const presenter = new FeishuTurnPresenter(outbound, store, undefined, { criticalGapMs: 0 });
    presenter.registerSession("s1", "chat_id:c1");
    await presenter.startPendingTurn("s1", "chat_id:c1", "Title", undefined, "Prompt");
    await presenter.startPendingTurn("s1", "chat_id:c1", "Title", undefined, "Prompt", ["C:/cache/initial.png"]);
    await presenter.onEvent({ type: "turn_started", sessionId: "s1", turnId: "turn_1", startedAt: Date.now() });
    await presenter.appendSteerMessage("s1", "turn_1", "See this", "om_image", ["C:/cache/appended.png"]);
    await presenter.flushAll();
    expect(store.getTurnSnapshot("turn_1")).toMatchObject({
      prompt: "Prompt", promptImagePaths: ["C:/cache/initial.png"],
      activities: [{ kind: "user", text: "See this", localImagePaths: ["C:/cache/appended.png"] }],
    });
    await presenter.onEvent(completed("done"));
    const recovered = new FeishuTurnPresenter(outbound, store, undefined, { criticalGapMs: 0 });
    recovered.registerSession("s1", "chat_id:c1");
    await recovered.appendSteerMessage("s1", "turn_1", "More", "om_more", ["C:/cache/more.png"]);
    const snapshot = store.getTurnSnapshot("turn_1") as TurnViewState;
    expect(snapshot.promptImagePaths).toEqual(["C:/cache/initial.png"]);
    expect(snapshot.activities.filter((activity) => activity.kind === "user").map((activity) => activity.localImagePaths))
      .toEqual([["C:/cache/appended.png"], ["C:/cache/more.png"]]);
    await recovered.flushAll();
  });

  test("persists a steer message and updates the active thinking card", async () => {
    const { presenter, outbound, store } = createFixture();
    await presenter.onEvent({ type: "turn_started", sessionId: "s1", turnId: "turn_1", startedAt: Date.now() });

    await presenter.appendSteerMessage("s1", "turn_1", "同时补充测试", "om_steer");
    await presenter.flushAll();

    expect(store.saveTurnSnapshot).toHaveBeenLastCalledWith(
      "turn_1",
      "s1",
      expect.objectContaining({
        activities: expect.arrayContaining([
          { kind: "user", id: "steer:om_steer", text: "同时补充测试", startedAt: expect.any(Number) },
        ]),
      }),
      "chat_id:c1",
    );
    expect(JSON.stringify((outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1]))
      .toContain("**🙋 同时补充测试**");
  });

  test("coalesces command output deltas into an incremental tool panel update", async () => {
    const { presenter, outbound, store } = createFixture();
    await presenter.onEvent({ type: "turn_started", sessionId: "s1", turnId: "turn_1", startedAt: Date.now() });
    await presenter.onEvent({
      type: "tool_started",
      sessionId: "s1",
      turnId: "turn_1",
      tool: { id: "command_1", title: "npm test", kind: "command", status: "running", command: "npm test" },
    });
    await presenter.flushAll();
    (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mockClear();

    await presenter.onEvent({
      type: "tool_output_delta",
      sessionId: "s1",
      turnId: "turn_1",
      toolId: "command_1",
      delta: "test 1 passed\n",
    });
    await presenter.onEvent({
      type: "tool_output_delta",
      sessionId: "s1",
      turnId: "turn_1",
      toolId: "command_1",
      delta: "test 2 passed\n",
    });
    await presenter.flushAll();

    expect(outbound.updateInteractiveCard).toHaveBeenCalledOnce();
    expect(JSON.stringify((outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls[0]?.[1])).toContain(
      "test 1 passed\\ntest 2 passed",
    );
    expect(store.saveTurnSnapshot).toHaveBeenLastCalledWith(
      "turn_1",
      "s1",
      expect.objectContaining({ activeTool: expect.objectContaining({ output: "test 1 passed\ntest 2 passed\n" }) }),
      "chat_id:c1",
    );
  });

  test("refreshes elapsed time every three seconds while a turn is running", async () => {
    vi.useFakeTimers();
    try {
      const { presenter, outbound } = createFixture();
      await presenter.onEvent({
        type: "turn_started",
        sessionId: "s1",
        turnId: "turn_1",
        startedAt: Date.now(),
      });
      await vi.advanceTimersByTimeAsync(0);
      (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mockClear();

      await vi.advanceTimersByTimeAsync(2_999);
      expect(outbound.updateInteractiveCard).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(outbound.updateInteractiveCard).toHaveBeenCalledOnce();
      expect(JSON.stringify((outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls[0]?.[1]))
        .toContain("<font color='grey'>· 3.0s</font>");
    } finally {
      vi.useRealTimers();
    }
  });

  test("refreshes queue wait time on the existing card clock without writing timer events", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    const { presenter, outbound, store } = createFixture();
    const identity = { sessionId: "s1", turnId: "turn_1" };
    try {
      await presenter.onEvent({ ...identity, type: "turn_started", startedAt: Date.now() });
      await vi.advanceTimersByTimeAsync(0);
      await presenter.onEvent({ ...identity, type: "model_queue_updated", queue: { state: "waiting", position: 4 }, timestampMs: Date.now() });
      await vi.advanceTimersByTimeAsync(1);
      const lastCard = () => JSON.stringify(vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)?.[1]);
      expect(lastCard()).toContain("> 模型排队中 · 第 4 位 · 已等待 00:00。");
      vi.mocked(store.saveTurnSnapshot).mockClear();
      await vi.advanceTimersByTimeAsync(3000);
      expect(lastCard()).toContain("> 模型排队中 · 第 4 位 · 已等待 00:03。");
      expect(store.saveTurnSnapshot).not.toHaveBeenCalled();
      await presenter.onEvent({ ...identity, type: "model_queue_updated", queue: { state: "waiting", position: 1 }, timestampMs: Date.now() });
      await vi.advanceTimersByTimeAsync(1);
      expect(lastCard()).toContain("> 模型排队中 · 第 1 位 · 已等待 00:03。");
      await presenter.onEvent({ ...identity, type: "model_queue_updated", queue: { state: "ready" }, timestampMs: Date.now() });
      await vi.advanceTimersByTimeAsync(1);
      expect(lastCard()).toContain("> 模型排队结束 · 耗时 00:03，继续处理。");
      await vi.advanceTimersByTimeAsync(6000);
      expect(lastCard()).toContain("> 模型排队结束 · 耗时 00:03，继续处理。");
      expect(lastCard()).not.toContain("已等待");
      expect(outbound.sendInteractiveCard).toHaveBeenCalledOnce();
      expect(outbound.sendMarkdown).not.toHaveBeenCalled();
    } finally {
      const completion = presenter.onEvent(completed());
      await vi.advanceTimersByTimeAsync(0);
      await completion;
      vi.useRealTimers();
    }
  });

  test("stops elapsed-time refreshes after a turn reaches a terminal state", async () => {
    vi.useFakeTimers();
    try {
      const { presenter, outbound } = createFixture();
      await presenter.onEvent({
        type: "turn_started",
        sessionId: "s1",
        turnId: "turn_1",
        startedAt: Date.now(),
      });
      await vi.advanceTimersByTimeAsync(0);
      const completion = presenter.onEvent(completed());
      await vi.advanceTimersByTimeAsync(0);
      await completion;
      (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mockClear();

      await vi.advanceTimersByTimeAsync(6_000);
      expect(outbound.updateInteractiveCard).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  test("stops elapsed-time refreshes when a turn fails unexpectedly", async () => {
    vi.useFakeTimers();
    try {
      const { presenter, outbound, store } = createFixture();
      await presenter.onEvent({
        type: "turn_started",
        sessionId: "s1",
        turnId: "turn_1",
        startedAt: Date.now(),
      });
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(1_500);
      const failure = presenter.onEvent({
        type: "turn_failed",
        sessionId: "s1",
        turnId: "turn_1",
        message: "stream disconnected",
      });
      await vi.advanceTimersByTimeAsync(0);
      await failure;
      const terminal = (store.saveTurnSnapshot as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[2];
      expect(terminal).toMatchObject({ status: "failed", durationMs: 1_500 });
      (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mockClear();

      await vi.advanceTimersByTimeAsync(6_000);
      expect(outbound.updateInteractiveCard).not.toHaveBeenCalled();
      expect((store.saveTurnSnapshot as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[2])
        .toMatchObject({ durationMs: 1_500 });
    } finally {
      vi.useRealTimers();
    }
  });

  test("freezes in-place history pages and resumes live updates on the latest page", async () => {
    const { presenter, outbound } = createFixture();
    await presenter.onEvent({ type: "turn_started", sessionId: "s1", turnId: "turn_1", startedAt: Date.now() });
    for (let index = 1; index <= 45; index += 1) {
      await presenter.onEvent({
        type: "progress",
        sessionId: "s1",
        turnId: "turn_1",
        activityId: `commentary:${index}`,
        text: `Activity ${index} ${"x".repeat(800)}`,
      });
    }
    await presenter.flushAll();
    (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mockClear();

    await presenter.showActivityPage("chat_id:c1", "turn_1", 0, "progress_1");

    expect(outbound.updateInteractiveCard).toHaveBeenCalledOnce();
    let rendered = JSON.stringify((outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls[0]?.[1]);
    expect(rendered).toContain("思考活动历史 · 1/");
    expect(rendered).toContain("最新页");
    expect(rendered).toContain("Activity 1");
    expect(rendered).not.toContain("Activity 45");
    (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mockClear();

    await presenter.onEvent({
      type: "progress",
      sessionId: "s1",
      turnId: "turn_1",
      activityId: "reasoning:46",
      text: "Activity 46",
    });
    await presenter.flushAll();
    expect(outbound.updateInteractiveCard).not.toHaveBeenCalled();

    await presenter.showActivityPage("chat_id:c1", "turn_1", "latest", "progress_1");
    expect(outbound.updateInteractiveCard).toHaveBeenCalledOnce();
    rendered = JSON.stringify((outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls[0]?.[1]);
    expect(rendered).toContain("Activity 46");
    expect(rendered).toContain("正在处理");
    (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mockClear();

    await presenter.onEvent({
      type: "progress",
      sessionId: "s1",
      turnId: "turn_1",
      activityId: "reasoning:47",
      text: "Activity 47",
    });
    await presenter.flushAll();
    expect(JSON.stringify((outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1])).toContain(
      "Activity 47",
    );
  });

  test("delivers a terminal answer without replacing the history page until latest is selected", async () => {
    const { presenter, outbound } = createFixture();
    await presenter.onEvent({ type: "turn_started", sessionId: "s1", turnId: "turn_1", startedAt: Date.now() - 1_000 });
    for (let index = 1; index <= 41; index += 1) {
      await presenter.onEvent({
        type: "progress",
        sessionId: "s1",
        turnId: "turn_1",
        activityId: `reasoning:${index}`,
        text: `Activity ${index}`,
      });
    }
    await presenter.flushAll();
    await presenter.showActivityPage("chat_id:c1", "turn_1", 0, "progress_1");
    (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mockClear();

    await presenter.onEvent(completed("terminal answer"));

    expect(outbound.updateInteractiveCard).not.toHaveBeenCalled();
    expect(outbound.sendMarkdown).toHaveBeenCalledWith(
      "chat_id:c1",
      "terminal answer",
      expect.stringMatching(/^codex-final-/),
    );

    await presenter.showActivityPage("chat_id:c1", "turn_1", "latest", "progress_1");
    expect(JSON.stringify((outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1])).toContain(
      "已完成",
    );
  });

  test("cleans up a failed starting card so a later prompt can retry", async () => {
    const { presenter, outbound } = createFixture();
    (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>)
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce("progress_2");
    await expect(presenter.startPendingTurn("s1", "chat_id:c1")).rejects.toThrow("network down");
    await expect(presenter.startPendingTurn("s1", "chat_id:c1")).resolves.toMatch(/^pending_/);
    expect(outbound.sendInteractiveCard).toHaveBeenCalledTimes(2);
  });

  test.each([false, true])("closes the interrupted card with one visible explanation (activities: %s)", async (hasActivities) => {
    const store = new MemoryStore();
    const outbound = outboundWithMarkdown(vi.fn(async () => "final"));
    (outbound.sendInteractiveCard as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce("progress_old")
      .mockResolvedValueOnce("progress_recovered");
    const presenter = new FeishuTurnPresenter(outbound, store, undefined, { criticalGapMs: 0 });
    presenter.registerSession("s1", "chat_id:c1", "Task");

    await presenter.startPendingTurn("s1", "chat_id:c1", "Task", undefined, "original prompt");
    await presenter.onEvent({ type: "turn_started", sessionId: "s1", turnId: "turn_1", startedAt: 1 });
    if (hasActivities) await presenter.onEvent({ type: "progress", sessionId: "s1", turnId: "turn_1", activityId: "commentary:build", text: "Building" });
    await presenter.interruptTurnForRecovery("s1", "chat_id:c1", "turn_1", "continuing after restart");
    expect(JSON.stringify(vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)?.[1]).match(/continuing after restart/g)).toHaveLength(1);
    const recoveredPendingId = await presenter.startPendingTurn(
      "s1",
      "chat_id:c1",
      "Task",
      undefined,
      "restore original prompt",
    );

    expect(recoveredPendingId).toMatch(/^pending_/);
    expect(outbound.sendInteractiveCard).toHaveBeenCalledTimes(2);
    expect(outbound.updateInteractiveCard).toHaveBeenCalledWith(
      "progress_old",
      expect.any(Object),
    );
    expect(store.getTurnSnapshot("turn_1")).toMatchObject({
      status: "cancelled",
      statusMessage: "continuing after restart",
    });
    expect((store.getTurnSnapshot("turn_1") as TurnViewState).progressText).toBe(hasActivities ? "Building" : undefined);
  });

  test("persists a recovered cancellation explanation in the card and Preview", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-recovery-result-"));
    const store = new MemoryStore();
    store.previews = new TurnPreviewJournal(directory);
    const outbound = outboundWithMarkdown(vi.fn(async () => "final"));
    const presenter = new FeishuTurnPresenter(outbound, store, undefined, { criticalGapMs: 0 });
    try {
      presenter.registerSession("s1", "chat_id:c1");
      await presenter.onEvent({ type: "turn_started", sessionId: "s1", turnId: "turn_1", startedAt: Date.now() });
      await presenter.onEvent({ type: "progress", sessionId: "s1", turnId: "turn_1", activityId: "commentary:build", text: "Building" });
      const event = { type: "turn_cancelled" as const, sessionId: "s1", turnId: "turn_1", message: "Original turn interrupted; not replayed. Send continue." };
      await presenter.onEvent(event);
      await presenter.flushAll();
      expect(store.getTurnSnapshot("turn_1")).toMatchObject({ status: "cancelled", statusMessage: event.message });
      expect(store.previews.load("turn_1")).toMatchObject({ status: "cancelled", statusMessage: event.message });
      expect(JSON.stringify(vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1)?.[1])).toContain(event.message);
      expect(outbound.sendMarkdown).not.toHaveBeenCalled();
    } finally { store.previews.close(); fs.rmSync(directory, { recursive: true, force: true }); }
  });

  test("delivers a rehydrated turn failure to its persisted group instead of the latest session context", async () => {
    const { presenter, outbound, store } = createFixture();
    const persisted = {
      sessionId: "s1",
      turnId: "turn_1",
      status: "running" as const,
      startedAt: Date.now() - 1_000,
      assistantText: "",
      plan: [],
      activities: [],
      totalToolCount: 0,
      completedToolCount: 0,
      failedToolCount: 0,
      toolStatuses: {},
      completedTools: [],
      failedTools: [],
      fileSummary: [],
    };
    store.getTurnSnapshot.mockReturnValue(persisted);
    store.getTurnContextKey.mockReturnValue("chat_id:origin_group");
    presenter.registerSession("s1", "chat_id:current_private");

    await presenter.onEvent({
      type: "turn_failed",
      sessionId: "s1",
      turnId: "turn_1",
      message: "stream disconnected before completion",
    });

    expect(outbound.sendInteractiveCard).toHaveBeenCalledWith(
      "chat_id:origin_group",
      expect.any(Object),
    );
    expect(store.saveTurnSnapshot).toHaveBeenLastCalledWith(
      "turn_1",
      "s1",
      expect.objectContaining({
        status: "failed",
        error: "stream disconnected before completion",
      }),
      "chat_id:origin_group",
    );
  });

  test("does not resend a final answer already recorded as delivered", async () => {
    const { presenter, outbound } = createFixture(true);
    await presenter.onEvent({ type: "turn_started", sessionId: "s1", turnId: "turn_1", startedAt: Date.now() - 1_000 });
    await presenter.onEvent(completed("historical answer"));
    expect(outbound.sendMarkdown).not.toHaveBeenCalled();
  });

  test("does not recreate a missing progress card for an already-delivered historical turn", async () => {
    const { presenter, outbound } = createFixture(true);

    await presenter.onEvent({
      type: "turn_started",
      sessionId: "s1",
      turnId: "turn_1",
      startedAt: Date.now() - 1_000,
    });

    expect(outbound.sendInteractiveCard).not.toHaveBeenCalled();
    expect(outbound.updateInteractiveCard).not.toHaveBeenCalled();
  });

  test("details are rendered from the saved snapshot without runtime history", async () => {
    const { presenter, outbound, store } = createFixture();
    store.getTurnSnapshot.mockReturnValue({
      sessionId: "s1",
      turnId: "turn_1",
      status: "completed",
      startedAt: 1,
      assistantText: "",
      plan: [],
      completedTools: [],
      failedTools: [],
      fileSummary: [],
    });
    await presenter.showDetails("chat_id:c1", "turn_1");
    expect(outbound.sendInteractiveCard).toHaveBeenCalledOnce();
  });

  test("sends the final answer and clears the running reaction even when the terminal card update fails permanently", async () => {
    const { presenter, outbound } = createFixture();
    (outbound.updateInteractiveCard as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("bad card"));
    await presenter.onEvent({ type: "turn_started", sessionId: "s1", turnId: "turn_1", startedAt: Date.now() - 1_000 });
    await expect(presenter.onEvent(completed())).rejects.toThrow("bad card");
    expect(outbound.sendMarkdown).toHaveBeenCalledOnce();
    expect(outbound.deleteReaction).toHaveBeenCalledWith("progress_1", "reaction_1");
  });

  test.each([230028, 230099])("preserves terminal status on the same card when detailed content is rejected (%i)", async code => {
    const { presenter, outbound, store } = createFixture();
    await presenter.onEvent({ type: "turn_started", sessionId: "s1", turnId: "turn_1", startedAt: Date.now() - 1_000 });
    vi.mocked(outbound.updateInteractiveCard).mockRejectedValueOnce(Object.assign(new Error("content rejected"), { code }));
    await expect(presenter.onEvent(completed())).resolves.toBeUndefined();
    const card = vi.mocked(outbound.updateInteractiveCard).mock.calls.at(-1);
    expect(card?.[0]).toBe("progress_1");
    expect(JSON.stringify(card?.[1])).toContain("已完成");
    expect(JSON.stringify(card?.[1])).toContain("飞书未接受");
    expect(outbound.deleteReaction).toHaveBeenCalledWith("progress_1", "reaction_1");
    expect(store.saveTurnSnapshot).toHaveBeenLastCalledWith("turn_1", "s1", expect.objectContaining({ finalResponse: "answer", status: "completed" }), "chat_id:c1");
    await presenter.onEvent(completed());
    await presenter.flushAll();
    expect(outbound.sendInteractiveCard).toHaveBeenCalledOnce();
    expect(outbound.updateInteractiveCard).toHaveBeenCalledTimes(2);
    expect(outbound.sendMarkdown).toHaveBeenCalledOnce();
  });

  test("clears the running reaction even when final answer delivery fails", async () => {
    const { presenter, outbound } = createFixture();
    await presenter.onEvent({ type: "turn_started", sessionId: "s1", turnId: "turn_1", startedAt: Date.now() });
    vi.mocked(outbound.sendMarkdown).mockRejectedValue(new Error("answer rejected"));
    await expect(presenter.onEvent(completed())).rejects.toThrow("answer rejected");
    expect(outbound.deleteReaction).toHaveBeenCalledWith("progress_1", "reaction_1");
  });

  test("checkpoints final chunks and resumes only unsent chunks", async () => {
    const store = new MemoryStore();
    const firstOutbound = outboundWithMarkdown(
      vi.fn().mockResolvedValueOnce("part_1").mockRejectedValueOnce(new Error("permanent failure")),
    );
    const first = new FeishuTurnPresenter(firstOutbound, store, undefined, { finalChunkLength: 32, criticalGapMs: 0 });
    first.registerSession("s1", "chat_id:c1");
    await first.onEvent({ type: "turn_started", sessionId: "s1", turnId: "turn_1", startedAt: Date.now() });
    await expect(first.onEvent(completed("x".repeat(50)))).rejects.toThrow("permanent failure");
    expect(store.getTurnDelivery("turn_1")?.finalMessageIds).toEqual(["part_1"]);
    expect((firstOutbound.sendMarkdown as ReturnType<typeof vi.fn>).mock.calls[0]?.[2]).toMatch(/^codex-final-/);

    const secondSend = vi.fn().mockResolvedValue("part_2");
    const second = new FeishuTurnPresenter(outboundWithMarkdown(secondSend), store, undefined, { finalChunkLength: 32 });
    second.registerSession("s1", "chat_id:c1");
    await second.resumeDelivery("s1", "chat_id:c1", "turn_1");

    expect(secondSend).toHaveBeenCalledTimes(2);
    expect(store.getTurnDelivery("turn_1")).toMatchObject({
      finalDelivered: true,
      finalMessageIds: ["part_1", "part_2", "part_2"],
    });
  });

  test("splits table-heavy final answers at the Feishu card table limit", async () => {
    const { presenter, outbound, store } = createFixture();
    const answer = Array.from({ length: 9 }, (_, index) => [
      `### Table ${index + 1}\n`,
      "| Name | Value |\n",
      "| --- | --- |\n",
      `| item | ${index + 1} |\n`,
      "\n",
    ].join("")).join("");

    await presenter.onEvent({ type: "turn_started", sessionId: "s1", turnId: "turn_1", startedAt: Date.now() });
    await presenter.onEvent(completed(answer));

    expect(outbound.sendMarkdown).toHaveBeenCalledTimes(2);
    const chunks = (outbound.sendMarkdown as ReturnType<typeof vi.fn>).mock.calls
      .map((call) => call[1] as string);
    expect(chunks[0]?.match(/^\| Name \| Value \|$/gmu)).toHaveLength(5);
    expect(chunks[1]?.match(/^\| Name \| Value \|$/gmu)).toHaveLength(4);
    expect(chunks[0]).not.toContain("Powered by [AgentBot]");
    expect(chunks[1]).toMatch(
      /----\n\n> Powered by \[AgentBot\]\(https:\/\/keyou\.github\.io\/agent-bot\/\)$/u,
    );
    expect(store.saveFinalDeliveryProgress).toHaveBeenCalledTimes(2);
    expect(store.markFinalDelivered).toHaveBeenCalledWith("turn_1", ["final_1", "final_1"]);
  });
});

class MemoryStore implements TurnPresentationStore {
  previews?: TurnPreviewJournal;
  private readonly snapshots = new Map<string, unknown>();
  private readonly contexts = new Map<string, string>();
  private readonly deliveries = new Map<
    string,
    { progressMessageId?: string; finalDelivered: boolean; finalMessageIds: string[] }
  >();
  saveTurnSnapshot(turnId: string, _sessionId: string, snapshot: unknown, contextKey?: string): void {
    this.snapshots.set(turnId, snapshot);
    if (contextKey) this.contexts.set(turnId, contextKey);
  }
  getTurnSnapshot(turnId: string): unknown { return this.snapshots.get(turnId); }
  getTurnContextKey(turnId: string): string | undefined { return this.contexts.get(turnId); }
  promotePendingTurn(
    pendingTurnId: string,
    turnId: string,
    localSessionId: string,
    snapshot: unknown,
    contextKey?: string,
  ): void {
    this.saveTurnSnapshot(turnId, localSessionId, snapshot, contextKey);
    const delivery = this.deliveries.get(pendingTurnId);
    if (delivery) this.deliveries.set(turnId, delivery);
    this.snapshots.delete(pendingTurnId);
    this.contexts.delete(pendingTurnId);
    this.deliveries.delete(pendingTurnId);
  }
  saveTurnDelivery(turnId: string, patch: { progressMessageId?: string }): void {
    const existing = this.deliveries.get(turnId);
    this.deliveries.set(turnId, {
      progressMessageId: patch.progressMessageId ?? existing?.progressMessageId,
      finalDelivered: existing?.finalDelivered ?? false,
      finalMessageIds: existing?.finalMessageIds ?? [],
    });
  }
  saveFinalDeliveryProgress(turnId: string, messageIds: string[]): void {
    this.deliveries.set(turnId, { ...this.deliveries.get(turnId), finalDelivered: false, finalMessageIds: [...messageIds] });
  }
  markFinalDelivered(turnId: string, messageIds: string[]): void {
    this.deliveries.set(turnId, { ...this.deliveries.get(turnId), finalDelivered: true, finalMessageIds: [...messageIds] });
  }
  getTurnDelivery(turnId: string) { return this.deliveries.get(turnId); }
}

function outboundWithMarkdown(sendMarkdown: FeishuOutbound["sendMarkdown"]): FeishuOutbound {
  return {
    sendText: vi.fn(async () => "text"),
    sendMarkdown,
    sendInteractiveCard: vi.fn(async () => "progress"),
    updateInteractiveCard: vi.fn(async () => undefined),
  };
}
