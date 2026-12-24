import { describe, expect, test, vi } from "vitest";
import {
  appendSteerMessage,
  compactTurnView,
  continueTurnView,
  createTurnViewState,
  hydrateTurnViewState,
  reduceTurnEvent,
} from "../../src/presentation/TurnStateReducer.js";
import type { AgentEvent, ToolState } from "../../src/runtime/types.js";

const tool = (id: string, title: string, status: ToolState["status"], extra: Partial<ToolState> = {}): ToolState => ({
  id,
  title,
  kind: "command",
  status,
  ...extra,
});

function event(type: AgentEvent["type"], fields: Record<string, unknown>): AgentEvent {
  return { type, sessionId: "s1", turnId: "turn_1", ...fields } as AgentEvent;
}

describe("TurnStateReducer", () => {
  test("preserves the turn's execution settings through hydration and snapshot compaction", () => {
    const initial = createTurnViewState("s1", "turn_1", 1000, undefined, undefined, undefined,
      "Prompt", "TraeX", "selected-model", undefined, "trae", "high");
    const settings = { agentLabel: "TraeX", model: "selected-model", modelProvider: "trae", reasoningEffort: "high" };
    expect(initial).toMatchObject(settings);
    const hydrated = hydrateTurnViewState(initial, { turnId: "turn_1", status: "completed", items: [], finalResponse: "Done" });
    expect(hydrated).toMatchObject(settings);
    expect(compactTurnView(hydrated)).toMatchObject(settings);
  });

  test("measures zero-timestamp tools from receipt time and preserves that start on completion", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1796304850000);
    try {
      let state = createTurnViewState("s1", "turn_1", 1796304840000);
      state = reduceTurnEvent(state, event("tool_started", { tool: tool("read", "Read", "running", { startedAt: 0, completedAt: 0 }) }));
      expect(state.activeTool).toMatchObject({ startedAt: 1796304850000, completedAt: undefined });
      now.mockReturnValue(1796304853707);
      state = reduceTurnEvent(state, event("tool_updated", { tool: tool("read", "Read", "completed", { startedAt: 0, completedAt: 0 }) }));
      expect(state.completedTools[0]).toMatchObject({ startedAt: 1796304850000, completedAt: 1796304853707 });
    } finally { now.mockRestore(); }
  });

  test("does not invent the missing start of a historical zero-timestamp tool", () => {
    let state = createTurnViewState("s1", "turn_1", 1796304840000);
    state = reduceTurnEvent(state, event("tool_started", { tool: tool("read", "Read", "running", { startedAt: 0 }) }), true, true);
    state = reduceTurnEvent(state, event("tool_updated", { tool: tool("read", "Read", "completed", { startedAt: 0, completedAt: 1796304853707 }) }), true, true);
    expect(state.completedTools[0]).toMatchObject({ startedAt: undefined, completedAt: 1796304853707 });
  });
  test.each([false, true])("keeps three genuine commentaries outside the recent activity window (legacy systems=%s)", (legacy) => {
    const input = createTurnViewState("s1", "turn_1", 1000);
    input.activities = [
      { kind: "assistant", id: "commentary:1", text: "First" },
      { kind: "reasoning", id: "commentary:2", text: "Second" },
      { kind: "assistant", id: "commentary:3", text: "Discussing model queue behavior" },
      { kind: "assistant", id: "commentary:4", text: "Fourth" },
    ];
    for (let index = 0; index < 6; index += 1) {
      input.activities.push(legacy
        ? { kind: "assistant", id: `context-compaction:${index}`, text: "Compacted" }
        : { kind: "system", category: "context_compaction", id: `context-compaction:${index}`, text: "Compacted" });
      input.activities.push(legacy
        ? { kind: "assistant", id: `model-queue:turn_1:${index}`, text: "Dequeued" }
        : { kind: "system", category: "model_queue", id: `model-queue:turn_1:${index}`, text: "Dequeued" });
    }
    for (let index = 0; index < 80; index += 1) {
      input.activities.push({ kind: "tool", id: `tool:${index}`, tool: tool(`tool:${index}`, "Read", "completed") });
    }
    const original = structuredClone(input);
    const compacted = compactTurnView(input);
    expect(compacted.activities.slice(0, 3)).toEqual(original.activities.slice(1, 4));
    expect(compacted.activities).toHaveLength(80);
    expect(compacted.activities.slice(3).every((activity) => activity.kind === "tool")).toBe(true);
    expect(compacted.activitiesTruncated).toBe(true);
    expect(input).toEqual(original);
  });

  test("keeps bounded reasoning anchors and titles out of full-body persistence", () => {
    const input = createTurnViewState("s1", "turn_1", 1000);
    input.reasoningItems = Array.from({ length: 40 }, (_, index) => ({
      itemId: `r:${index}`, afterActivityId: `tool:${index}`, completed: true,
      summary: ["x".repeat(1000), "2", "3", "4", "5"], content: ["Full reasoning body"],
    }));
    const compacted = compactTurnView(input);
    expect(compacted.reasoningItems).toHaveLength(32);
    expect(compacted.reasoningItems?.[0]).toEqual({ itemId: "r:8", afterActivityId: "tool:8", completed: true,
      summary: ["x".repeat(512), "2", "3", "4"], content: [] });
    expect(input.reasoningItems[0]?.content).toEqual(["Full reasoning body"]);
    expect(compactTurnView(compacted).reasoningItems).toEqual(compacted.reasoningItems);
  });

  test("records model queue episodes in place without changing execution or usage", () => {
    const initial = reduceTurnEvent(createTurnViewState("s1", "turn_1", 1000), event("turn_started", { startedAt: 1000 }));
    const queue = { state: "waiting" as const, position: 0, operation: "contextCompaction" as const };
    const queued = reduceTurnEvent(initial, event("model_queue_updated", { queue }));
    expect(queued.modelQueue).toEqual(queue);
    expect(queued.status).toBe("running");
    expect(queued.activities).toEqual([{ kind: "system", category: "model_queue", id: "model-queue:turn_1:1", text: "上下文压缩排队中 · 第 0 位。" }]);
    expect(queued.modelCallCount).toBe(initial.modelCallCount);
    expect(reduceTurnEvent(queued, event("model_queue_updated", { queue: { state: "queued" } })).modelQueue).toEqual({ state: "queued" });
    expect(reduceTurnEvent(queued, event("model_queue_updated", { queue: { state: "ready" } })).modelQueue).toBeUndefined();
    expect(continueTurnView(queued, "turn_2", 2000).modelQueue).toBeUndefined();
    expect(reduceTurnEvent(queued, event("model_queue_updated", { turnId: "other", queue }))).toBe(queued);
    for (const type of ["turn_completed", "turn_failed", "turn_cancelled", "turn_status_unknown"] as const) {
      const settled = reduceTurnEvent(queued, event(type, { finalResponse: "Done", message: "Ended" }));
      expect(settled.modelQueue).toBeUndefined();
      expect(reduceTurnEvent(settled, event("model_queue_updated", { queue }))).toBe(settled);
    }
    const hydrated = hydrateTurnViewState(queued, { turnId: "turn_1", status: "completed", items: [], finalResponse: "Done" });
    expect(hydrated.modelQueue).toBeUndefined();
    expect(hydrated.modelQueueActivityId).toBeUndefined();
    const identity = { sessionId: "s1", turnId: "turn_1", type: "model_queue_updated" as const };
    let waiting = reduceTurnEvent(initial, { ...identity, queue: { state: "queued" }, timestampMs: 2000 });
    for (const position of [97, 90, 90, 5]) {
      waiting = reduceTurnEvent(waiting, { ...identity, queue: { state: "waiting", position }, timestampMs: 62000 });
      expect(waiting.activities).toEqual([{ kind: "system", category: "model_queue", id: "model-queue:turn_1:1",
        text: `模型排队中 · 第 ${position} 位。` }]);
    }
    const ended = reduceTurnEvent(waiting, { ...identity, queue: { state: "ready" }, timestampMs: 122000 });
    expect(ended.activities).toEqual([{ kind: "system", category: "model_queue", id: "model-queue:turn_1:1", text: "模型排队结束 · 耗时 02:00，继续处理。" }]);
    expect(reduceTurnEvent(ended, { ...identity, queue: { state: "ready" } }).activities).toEqual(ended.activities);
    const next = reduceTurnEvent(ended, { ...identity, queue: { state: "queued" }, timestampMs: 123000 });
    expect(next.activities.map((activity) => activity.id)).toEqual(["model-queue:turn_1:1", "model-queue:turn_1:2"]);
    expect(continueTurnView(next, "turn_2", 124000).modelQueueActivityId).toBeUndefined();
    for (const type of ["turn_failed", "turn_cancelled", "turn_status_unknown"] as const) {
      const closed = reduceTurnEvent(next, event(type, { message: "Stopped" }));
      expect(closed.activities.at(-1)).toMatchObject({ text: type === "turn_status_unknown"
        ? "模型排队状态待核实。" : "本轮已结束，模型排队记录已关闭。" });
      expect(closed.activities.at(-1)).not.toMatchObject({ text: expect.stringContaining("继续处理") });
    }
  });

  test.each([false, true])("keeps terminal adjudication monotonic in full=%s projections", (full) => {
    const initial = createTurnViewState("s1", "turn_1", 1000);
    for (const type of ["turn_completed", "turn_cancelled", "turn_failed"] as const) {
      const settled = reduceTurnEvent(initial, event(type, { finalResponse: "Answer", message: "Failure", durationMs: 2000 }), full);
      for (const stale of [
        event("turn_started", { startedAt: 9000 }),
        event("progress", { text: "Old progress" }),
        event("tool_started", { tool: tool("stale", "Old tool", "running") }),
        event("approval_requested", { request: { id: "stale", title: "Old approval", options: [] } }),
        event("turn_cancelled", {}),
        event("turn_failed", { message: "Conflicting failure" }),
      ]) expect(reduceTurnEvent(settled, stale, full)).toBe(settled);
      const completed = reduceTurnEvent(settled, event("turn_completed", { finalResponse: "Authoritative answer" }), full);
      if (type === "turn_completed") expect(completed).toBe(settled);
      else expect(completed).toMatchObject({ status: "completed", finalResponse: "Authoritative answer" });
    }
  });


  test.each(["completed", "failed", "cancelled"] as const)("reconstructs %s history without inventing tool timing or truncating full output", (status) => {
    const initial = { ...createTurnViewState("s1", "t1", 1), historyDetail: "summary" as const, historyDetailError: "old failure" };
    const output = "full log ".repeat(2000);
    const result = hydrateTurnViewState(initial, {
      turnId: "t1", status, startedAt: 1000, completedAt: 4000, finalResponse: "Answer",
      error: status === "failed" ? "Execution failed" : undefined,
      items: [
        { kind: "message", id: "u", role: "user", text: "Prompt", localImagePaths: ["C:/first.png"] },
        { kind: "message", id: "c", role: "assistant", text: "Inspecting" },
        { kind: "reasoning", id: "r", summary: ["Summary"], content: ["Body"] },
        { kind: "tool", tool: tool("cmd", "Read", "completed", { output }) },
        { kind: "message", id: "u2", role: "user", text: "Continue", localImagePaths: ["C:/second.png"] },
        { kind: "plan", steps: [{ text: "Finish", status: "completed" }] },
      ],
    });
    expect(result).toMatchObject({ status, startedAt: 1000, completedAt: 4000, durationMs: 3000,
      historyDetail: "full", prompt: "Prompt", promptImagePaths: ["C:/first.png"], finalResponse: "Answer" });
    expect(result.historyDetailError).toBeUndefined();
    expect(result.fullToolOutputs?.cmd).toBe(output);
    expect(result.completedTools[0]?.startedAt).toBeUndefined();
    expect(result.completedTools[0]?.completedAt).toBeUndefined();
    expect(result.activities).toContainEqual({ kind: "user", id: "u2", text: "Continue", localImagePaths: ["C:/second.png"] });
    expect(result.reasoningItems?.[0]).toMatchObject({ summary: ["Summary"], content: ["Body"], afterActivityId: "commentary:c" });
    expect(result.activities.some((item) => item.kind === "reasoning" && item.text === "Summary")).toBe(true);
    expect(result.plan).toEqual([{ text: "Finish", status: "completed" }]);
    expect(result.activeTool).toBeUndefined();
    expect(initial.activities).toEqual([]);
  });

  test.each([undefined, "azure"])("preserves recorded Provider %s when hydrating history", (modelProvider) => {
    const summary = createTurnViewState("s", "t", 123, undefined, undefined, undefined, undefined, "Codex", "model", undefined, modelProvider);
    expect(summary.modelProvider).toBe(modelProvider);
    const result = hydrateTurnViewState(summary, { turnId: "t", status: "completed", finalResponse: "", items: [] });
    expect(result.modelProvider).toBe(modelProvider);
  });

  test("does not convert imported placeholder times into historical duration", () => {
    const summary = { ...createTurnViewState("s", "t", 123), completedAt: 123 };
    const result = hydrateTurnViewState(summary, { turnId: "t", status: "completed", finalResponse: "", items: [] });
    expect(result.completedAt).toBeUndefined();
    expect(result.durationMs).toBeUndefined();
  });

  test("keeps complete reasoning data separate from card activities and replaces completed sections", () => {
    const initial = createTurnViewState("s1", "t1", 1);
    const base = { sessionId: "s1", turnId: "t1", itemId: "r1" };
    let input = reduceTurnEvent(initial, { type: "reasoning_delta", ...base, contentIndex: 1, text: "Body" });
    expect(input.activities).toEqual(initial.activities);
    expect(input.progressText).toBe(initial.progressText);
    input = reduceTurnEvent(input, { type: "reasoning_delta", ...base, contentIndex: 1, text: " tail" });
    input = reduceTurnEvent(input, { type: "reasoning_delta", ...base, contentIndex: 0, text: "First" });
    const long = "x".repeat(8000);
    input = reduceTurnEvent(input, { type: "progress", sessionId: "s1", turnId: "t1", activityId: "reasoning:r1:0",
      text: long, append: true, reasoning: { itemId: "r1", summaryIndex: 0 } });
    expect(input.reasoningItems?.[0]).toMatchObject({ content: ["First", "Body tail"], summary: [long] });
    expect(input.activities[0]).toMatchObject({ kind: "reasoning", text: "x".repeat(5999) + "…" });
    const activities = input.activities;
    const event = { type: "reasoning_completed" as const, ...base, summary: ["Corrected summary"], content: ["Final body".repeat(1000)] };
    input = reduceTurnEvent(input, event);
    expect(input.activities).toBe(activities);
    expect(input.reasoningItems?.[0]).toMatchObject({ summary: event.summary, content: event.content, completed: true });
    expect(reduceTurnEvent(input, event)).toEqual(input);
    expect(reduceTurnEvent(input, { type: "reasoning_delta", ...base, contentIndex: 0, text: "late" })).toBe(input);
    expect(JSON.parse(JSON.stringify(input)).reasoningItems).toEqual(input.reasoningItems);
    expect(initial.reasoningItems).toBeUndefined();
    expect(reduceTurnEvent(input, { ...event, sessionId: "other" })).toBe(input);
  });

  test("retains legacy summaries and their position when resuming with reasoning content", () => {
    let input = createTurnViewState("s1", "t1", 1);
    const original = [
      { kind: "assistant" as const, id: "intro", text: "Introduction" },
      { kind: "reasoning" as const, id: "reasoning:r1:0", text: "Saved summary" },
      { kind: "reasoning" as const, id: "reasoning:r1:1", text: "Second summary" },
      { kind: "assistant" as const, id: "after", text: "Next message" },
    ];
    input = { ...input, activities: original };
    input = reduceTurnEvent(input, { type: "reasoning_delta", sessionId: "s1", turnId: "t1", itemId: "r1", contentIndex: 0, text: "Resumed body" });
    expect(input.activities).toBe(original);
    expect(input.reasoningItems).toEqual([{
      itemId: "r1", afterActivityId: "intro", summary: ["Saved summary", "Second summary"], content: ["Resumed body"],
    }]);
    input = reduceTurnEvent(input, { type: "progress", sessionId: "s1", turnId: "t1", activityId: "reasoning:r1:1",
      text: " continued", append: true, reasoning: { itemId: "r1", summaryIndex: 1 } });
    expect(input.reasoningItems?.[0]?.summary).toEqual(["Saved summary", "Second summary continued"]);
    expect(original[2]?.text).toBe("Second summary");
  });

  test("moves repeated warnings to the latest activity without accumulating duplicates", () => {
    let state = createTurnViewState("s1", "turn_1", 1_000);
    state = reduceTurnEvent(state, event("turn_started", { startedAt: 1_000 }));
    const activityId = "commentary:runtime-error:turn_1";
    state = reduceTurnEvent(state, event("progress", { activityId, text: "Retry 1", severity: "warning" }));
    state = reduceTurnEvent(state, event("progress", { activityId: "commentary:work", text: "Working again" }));
    state = reduceTurnEvent(state, event("progress", { activityId, text: "Retry 2", severity: "warning", append: true }));
    expect(state.status).toBe("running");
    expect(state.activities).toEqual([
      { kind: "assistant", id: "commentary:work", text: "Working again" },
      { kind: "assistant", id: activityId, text: "Retry 2" },
    ]);
    const text = `Reconnecting... 2/5\n${"x".repeat(20_000)}\nrate_limit_reached`;
    state = reduceTurnEvent(state, event("progress", { activityId, text, severity: "warning" }));
    expect(state.activities?.at(-1)).toMatchObject({ text });
    expect(state.progressText?.length).toBeLessThanOrEqual(6_000);
    expect(state.activities).toHaveLength(2);
    state = reduceTurnEvent(state, event("turn_failed", { message: text }));
    expect(state.error).toBe(text);
  });

  test("replaces streamed plan text without duplicating it or exposing a final answer", () => {
    let state = createTurnViewState("s1", "turn_1", 1_000);
    for (const text of ["## Plan\n", "Run tests"]) {
      state = reduceTurnEvent(state, event("progress", { activityId: "commentary:plan:p1", text, append: true }));
    }
    state = reduceTurnEvent(state, event("progress", {
      activityId: "commentary:plan:p1", text: "## Plan\nRun tests", append: false,
    }));
    expect(state.activities).toEqual([{ kind: "assistant", id: "commentary:plan:p1", text: "## Plan\nRun tests" }]);
    expect(state.assistantText).toBe("");
    expect(state.finalResponse).toBeUndefined();
  });

  test.each(["completed", "failed"] as const)("keeps approval pending through tool start, output, and %s updates", (status) => {
    let state = createTurnViewState("s1", "turn_1", 1_000);
    state = reduceTurnEvent(state, event("approval_requested", {
      request: { id: "mode:thr_1:r1", kind: "mode_change", title: "Review plan", options: [] },
    }));
    for (const update of [
      event("tool_started", { tool: tool("t1", "test", "running") }),
      event("tool_updated", { tool: tool("t1", "test", "running") }),
      event("tool_output_delta", { toolId: "t1", delta: "result" }),
      event("tool_updated", { tool: tool("t1", "test", status) }),
    ]) {
      state = reduceTurnEvent(state, update);
      expect(state.status).toBe("waiting_for_approval");
      expect(state.approval?.id).toBe("mode:thr_1:r1");
    }
    expect(reduceTurnEvent(state, event("approval_resolved", { requestId: "other", decision: "accept" }))).toBe(state);
    state = reduceTurnEvent(state, event("approval_resolved", { requestId: "mode:thr_1:r1", decision: "decline" }));
    expect(state.status).toBe("running");
    expect(state.approval).toBeUndefined();
  });

  test("restores running tool status after confirmation and ignores late responses after completion", () => {
    let state = createTurnViewState("s1", "turn_1", 1_000);
    state = reduceTurnEvent(state, event("tool_started", { tool: tool("t1", "test", "running") }));
    state = reduceTurnEvent(state, event("approval_requested", { request: { id: "r1", title: "Review plan", options: [] } }));
    state = reduceTurnEvent(state, event("approval_resolved", { requestId: "r1", decision: "accept" }));
    expect(state.status).toBe("tool_running");
    state = reduceTurnEvent(state, event("turn_completed", { finalResponse: "done", durationMs: 1_000 }));
    expect(reduceTurnEvent(state, event("approval_resolved", { requestId: "r1", decision: "accept" }))).toBe(state);
  });

  test.each(["accept", "acceptForSession", "decline", "cancel"] as const)("retains the approval request and %s choice exactly once", (decision) => {
    let state = createTurnViewState("s1", "turn_1", 1_000);
    const request = { id: "r1", title: "Review operation", command: "npm test", reason: "Verify the changes",
      options: [{ id: decision, label: "User choice: " + decision }] };
    state = reduceTurnEvent(state, event("approval_requested", { request }));
    const resolved = event("approval_resolved", { requestId: "r1", decision });
    state = reduceTurnEvent(state, resolved);
    state = reduceTurnEvent(state, resolved);
    state = reduceTurnEvent(state, event("turn_completed", { finalResponse: "done" }));
    expect(state.approval).toBeUndefined();
    expect(state.activities).toHaveLength(1);
    const record = state.activities[0]!;
    expect(record.kind).toBe("assistant");
    if (record.kind === "tool") throw new Error("Expected approval text");
    for (const text of [request.title, request.command, request.reason, "User choice: " + decision]) expect(record.text).toContain(text);
  });

  test("restores manual controls after automatic approval fails and records the later user choice", () => {
    let state = createTurnViewState("s1", "turn_1", 1_000);
    const request = { id: "auto", kind: "mode_change" as const, automatic: true, title: "Plan", options: [] };
    state = reduceTurnEvent(state, event("approval_requested", { request }));
    expect(state.status).toBe("running");
    state = reduceTurnEvent(state, event("approval_requested", { request: { ...request, automatic: false, reason: "自动同意失败，请手动确认。" } }));
    expect(state.status).toBe("waiting_for_approval");
    state = reduceTurnEvent(state, event("approval_resolved", { requestId: "auto", decision: "decline" }));
    expect(state.activities).toHaveLength(1);
    expect(state.activities[0]).toMatchObject({ text: expect.stringContaining("用户选择：拒绝") });
    expect(state.activities[0]).toMatchObject({ text: expect.stringContaining("自动同意失败") });
    expect(state.approval).toBeUndefined();
  });

  test("keeps the active tool visible and moves successful tools to bounded history", () => {
    let state = createTurnViewState("s1", "turn_1", 1_000);
    state = reduceTurnEvent(state, event("tool_started", { tool: tool("t1", "npm test", "running") }));
    expect(state.activeTool?.title).toBe("npm test");
    expect(state.activeTool?.startedAt).toEqual(expect.any(Number));
    const startedAt = state.activeTool?.startedAt;

    state = reduceTurnEvent(
      state,
      event("tool_updated", { tool: tool("t1", "npm test", "completed", { output: "ok", completedAt: 2_000 }) }),
    );
    expect(state.activeTool).toBeUndefined();
    expect(state.completedTools).toHaveLength(1);
    expect(state.completedTools[0]?.output).toBe("ok");
    expect(state.completedTools[0]?.startedAt).toBe(startedAt);
    expect(state.completedTools[0]?.completedAt).toBe(2_000);

    for (let index = 2; index <= 25; index += 1) {
      state = reduceTurnEvent(state, event("tool_updated", { tool: tool(`t${index}`, `tool ${index}`, "completed") }));
    }
    expect(state.completedTools).toHaveLength(20);
    expect(state.completedTools[0]?.id).toBe("t6");
    expect(state.totalToolCount).toBe(25);
    expect(state.completedToolCount).toBe(25);
    expect(state.failedToolCount).toBe(0);
  });

  test("does not double count repeated tool updates and tracks status transitions", () => {
    let state = createTurnViewState("s1", "turn_1", 1_000);
    state = reduceTurnEvent(state, event("tool_started", { tool: tool("t1", "npm test", "running") }));
    state = reduceTurnEvent(state, event("tool_updated", { tool: tool("t1", "npm test", "running") }));
    state = reduceTurnEvent(state, event("tool_updated", { tool: tool("t1", "npm test", "failed") }));
    state = reduceTurnEvent(state, event("tool_updated", { tool: tool("t1", "npm test", "failed") }));

    expect(state).toMatchObject({ totalToolCount: 1, completedToolCount: 0, failedToolCount: 1 });
  });

  test("appends bounded command output while running and trusts the final aggregated output", () => {
    let state = createTurnViewState("s1", "turn_1", 1_000);
    state = reduceTurnEvent(
      state,
      event("tool_started", { tool: tool("t1", "npm test", "running", { output: "starting\n" }) }),
    );
    state = reduceTurnEvent(state, event("tool_output_delta", { toolId: "t1", delta: "test 1 passed\n" }));
    expect(state.activeTool?.output).toBe("starting\ntest 1 passed\n");
    expect(state.activities.find((activity) => activity.id === "t1")).toMatchObject({
      kind: "tool",
      tool: { status: "running", output: "starting\ntest 1 passed\n" },
    });

    state = reduceTurnEvent(state, event("tool_output_delta", { toolId: "t1", delta: "x".repeat(7_000) }));
    const boundedOutput = state.activeTool?.output ?? "";
    expect(boundedOutput).toHaveLength(6_000);
    expect(boundedOutput.startsWith("…")).toBe(true);
    expect(boundedOutput.endsWith("x".repeat(100))).toBe(true);
    expect(state.fullToolOutputs?.t1).toBe(`starting\ntest 1 passed\n${"x".repeat(7_000)}`);

    state = reduceTurnEvent(
      state,
      event("tool_updated", { tool: tool("t1", "npm test", "completed", { output: "2 tests passed" }) }),
    );
    expect(state.activeTool).toBeUndefined();
    expect(state.completedTools[0]?.output).toBe("2 tests passed");
  });

  test("ignores output deltas for unknown or non-command tools", () => {
    let state = createTurnViewState("s1", "turn_1", 1_000);
    const unchanged = reduceTurnEvent(state, event("tool_output_delta", { toolId: "missing", delta: "ignored" }));
    expect(unchanged).toBe(state);

    state = reduceTurnEvent(
      state,
      event("tool_started", { tool: { ...tool("mcp", "search", "running"), kind: "mcp" } }),
    );
    const withMcp = reduceTurnEvent(state, event("tool_output_delta", { toolId: "mcp", delta: "ignored" }));
    expect(withMcp.activeTool?.output).toBeUndefined();
  });

  test("keeps failed tools separate and records plans, files, progress, and completion", () => {
    let state = createTurnViewState("s1", "turn_1", 1_000);
    state = reduceTurnEvent(
      state,
      event("plan_updated", {
        steps: [
          { text: "Inspect", status: "completed" },
          { text: "Implement", status: "in_progress" },
        ],
      }),
    );
    state = reduceTurnEvent(state, event("progress", { text: "正在分析调用链" }));
    state = reduceTurnEvent(
      state,
      event("tool_updated", {
        tool: tool("f1", "修改文件", "failed", {
          error: "permission denied",
          files: [{ path: "src/index.ts", additions: 3, deletions: 1 }],
        }),
      }),
    );
    state = reduceTurnEvent(state, event("turn_completed", { finalResponse: "done", durationMs: 2_500 }));

    expect(state.plan[1]).toMatchObject({ text: "Implement", status: "in_progress" });
    expect(state.progressText).toBe("正在分析调用链");
    expect(state.failedTools).toHaveLength(1);
    expect(state.fileSummary).toEqual([{ path: "src/index.ts", additions: 3, deletions: 1 }]);
    expect(state).toMatchObject({ status: "completed", finalResponse: "done", durationMs: 2_500 });
  });

  test.each([
    ["turn_cancelled", {}],
    ["turn_failed", { message: "connection lost" }],
  ] as const)("freezes elapsed time when a turn ends with %s", (type, fields) => {
    const now = vi.spyOn(Date, "now").mockReturnValue(4_000);
    try {
      const initial = createTurnViewState("s1", "turn_1", 1_000);
      const terminal = reduceTurnEvent(initial, event(type, fields));

      expect(terminal).toMatchObject({
        completedAt: 4_000,
        durationMs: 3_000,
      });
      now.mockReturnValue(10_000);
      expect(terminal.durationMs).toBe(3_000);
    } finally {
      now.mockRestore();
    }
  });

  test("ignores events belonging to another turn and bounds verbose fields", () => {
    let state = createTurnViewState("s1", "turn_1", 1_000);
    state = reduceTurnEvent(state, {
      type: "progress",
      sessionId: "s1",
      turnId: "another",
      text: "ignore me",
    });
    expect(state.progressText).toBeUndefined();

    state = reduceTurnEvent(state, event("progress", { text: "x".repeat(7_000) }));
    expect(state.progressText?.length).toBeLessThanOrEqual(6_000);
  });

  test("uses completed generated images when Codex finishes without text", () => {
    let state = createTurnViewState("s1", "turn_1", 1_000);
    state = reduceTurnEvent(state, event("tool_updated", {
      tool: {
        id: "generated_1",
        title: "生成图片",
        kind: "image_generation",
        status: "completed",
        imagePath: "D:\\images\\avatar.png",
      },
    }));
    state = reduceTurnEvent(state, event("turn_completed", { finalResponse: "" }));

    expect(state.finalResponse).toBe("![生成图片 1](<D:/images/avatar.png>)");
  });

  test("accumulates current-turn token usage from cumulative notifications without double counting", () => {
    let state = createTurnViewState("s1", "turn_1", 1_000);
    state = reduceTurnEvent(state, event("token_usage_updated", {
      lastTokens: 123, cumulativeTokens: 1_000, contextTokens: 120_000, outputTokensPerSecond: 42,
    }));
    state = reduceTurnEvent(state, event("token_usage_updated", {
      lastTokens: 123, cumulativeTokens: 1_000, contextTokens: 120_000,
    }));
    state = reduceTurnEvent(state, event("token_usage_updated", {
      lastTokens: 456, cumulativeTokens: 1_456, contextTokens: 121_000,
    }));

    expect(state.totalTokens).toBe(579);
    expect(state.outputTokensPerSecond).toBe(42);
    expect(state.tokenUsageCumulative).toBe(1_456);
    expect(state.latestContextTokens).toBe(121_000);
    expect(state.modelCallCount).toBe(2);
  });

  test("counts effective usage updates once and preserves the counter across restore and hydration", () => {
    const initial = createTurnViewState("s1", "turn_1", 1_000);
    const first = event("token_usage_updated", { lastTokens: 10, cumulativeTokens: 1_000_000 });
    let state = reduceTurnEvent(initial, first);
    expect(state.modelCallCount).toBe(1);
    state = JSON.parse(JSON.stringify(state)) as typeof state;
    for (const usage of [first, event("token_usage_updated", { lastTokens: 50, cumulativeTokens: 999_999 }),
      event("token_usage_updated", { lastTokens: 0, cumulativeTokens: 1_000_000, contextTokens: 50_000 })]) {
      state = reduceTurnEvent(state, usage);
      expect(state.modelCallCount).toBe(1);
    }
    state = reduceTurnEvent(state, event("token_usage_updated", { lastTokens: 20, cumulativeTokens: 1_000_020 }));
    expect(state.modelCallCount).toBe(2);
    expect(state.totalTokens).toBe(30);
    expect(reduceTurnEvent(state, { ...first, sessionId: "another" })).toBe(state);
    expect(reduceTurnEvent(state, { ...first, turnId: "another" })).toBe(state);
    const hydrated = hydrateTurnViewState(state, { turnId: "turn_1", status: "completed", finalResponse: "Done", items: [] });
    expect(hydrated.modelCallCount).toBe(2);
    expect(hydrated.modelCallTokenBaseline).toEqual(state.modelCallTokenBaseline);
    expect(reduceTurnEvent(hydrated, first).modelCallCount).toBe(2);
    const next = reduceTurnEvent(createTurnViewState("s1", "turn_2", 2_000), { ...first, turnId: "turn_2" });
    expect(next.modelCallCount).toBe(1);
  });

  test("counts cache-only usage and deduplicates legacy and detailed reports of the same usage", () => {
    let state = createTurnViewState("s1", "turn_1", 1_000);
    const update = (fields: Record<string, number>, expected: number) => {
      state = reduceTurnEvent(state, event("token_usage_updated", fields));
      expect(state.modelCallCount).toBe(expected);
    };
    update({ lastTokens: 0, cumulativeTokens: 100, lastTotalTokens: 50, cumulativeTotalTokens: 500 }, 1);
    update({ lastTokens: 0, cumulativeTokens: 100, lastTotalTokens: 50, cumulativeTotalTokens: 550 }, 2);
    update({ lastTokens: 0, cumulativeTokens: 100 }, 2);
    update({ lastTokens: 0, cumulativeTokens: 100, lastTotalTokens: 50, cumulativeTotalTokens: 550 }, 2);
    update({ lastTokens: 10, cumulativeTokens: 110 }, 3);
    state = JSON.parse(JSON.stringify(state)) as typeof state;
    update({ lastTokens: 10, cumulativeTokens: 100, lastTotalTokens: 100, cumulativeTotalTokens: 500 }, 3);
    update({ lastTokens: 10, cumulativeTokens: 110, lastTotalTokens: 60, cumulativeTotalTokens: 610 }, 3);
    update({ lastTokens: 10, cumulativeTokens: 110, lastTotalTokens: 60, cumulativeTotalTokens: 610 }, 3);
    update({ lastTokens: 0, cumulativeTokens: 110, lastTotalTokens: 50, cumulativeTotalTokens: 660 }, 4);
    update({ lastTokens: 10, cumulativeTokens: 100, lastTotalTokens: 100, cumulativeTotalTokens: 500 }, 4);
    update({ lastTokens: 0, cumulativeTokens: 100, lastTotalTokens: 50, cumulativeTotalTokens: 710 }, 5);
    update({ lastTokens: 0, cumulativeTokens: 100, lastTotalTokens: 50, cumulativeTotalTokens: 710 }, 5);
    expect(state.totalTokensIncludingCache).toBeUndefined();
  });

  test("starts with legacy usage and rebases detailed totals without counting the same update again", () => {
    let state = reduceTurnEvent(createTurnViewState("s1", "turn_1", 1),
      event("token_usage_updated", { lastTokens: 25, cumulativeTokens: 100 }));
    const detailed = event("token_usage_updated", { lastTokens: 25, cumulativeTokens: 100,
      lastTotalTokens: 100, cumulativeTotalTokens: 1_000 });
    state = reduceTurnEvent(state, detailed);
    expect(state.modelCallCount).toBe(1);
    state = reduceTurnEvent(state, event("token_usage_updated", { lastTokens: 0, cumulativeTokens: 100,
      lastTotalTokens: 100, cumulativeTotalTokens: 1_100 }));
    expect(state.modelCallCount).toBe(2);
  });

  test("ignores invalid usage and counts valid later updates without poisoning the counter", () => {
    for (const invalid of [NaN, Infinity, -1]) {
      let state = createTurnViewState("s1", "turn_1", 1);
      const bad = event("token_usage_updated", { lastTokens: invalid, cumulativeTokens: invalid,
        lastTotalTokens: invalid, cumulativeTotalTokens: invalid, contextTokens: 100 });
      state = reduceTurnEvent(state, bad);
      expect(state.modelCallCount).toBeUndefined();
      state = reduceTurnEvent(state, event("token_usage_updated", { lastTokens: 10, cumulativeTokens: 100 }));
      expect(state.modelCallCount).toBe(1);
      state = reduceTurnEvent(state, bad);
      expect(state.modelCallCount).toBe(1);
      state = reduceTurnEvent(state, event("token_usage_updated", { lastTokens: 10, cumulativeTokens: 100 }));
      expect(state.modelCallCount).toBe(1);
    }
    const fallback = reduceTurnEvent(createTurnViewState("s1", "turn_1", 1), event("token_usage_updated", {
      lastTokens: 10, cumulativeTokens: 100, lastTotalTokens: NaN, cumulativeTotalTokens: Infinity,
    }));
    expect(fallback.modelCallCount).toBe(1);
  });

  test("does not count zero usage, inherited cumulative totals, or non-usage activities", () => {
    const initial = createTurnViewState("s1", "turn_1", 1);
    let state = reduceTurnEvent(initial, event("progress", { text: "Thinking" }));
    state = reduceTurnEvent(state, event("tool_started", { tool: tool("cmd", "Read", "running") }));
    expect(state.modelCallCount).toBeUndefined();
    state = reduceTurnEvent(state, event("token_usage_updated", { lastTokens: 0, cumulativeTokens: 1_000,
      lastTotalTokens: 0, cumulativeTotalTokens: 5_000, contextTokens: 100 }));
    expect(state.modelCallCount).toBe(0);
    state = reduceTurnEvent(state, event("token_usage_updated", { lastTokens: 0, cumulativeTokens: 1_000,
      lastTotalTokens: 10, cumulativeTotalTokens: 5_010, contextTokens: 110 }));
    expect(state.modelCallCount).toBe(1);
    const oldSnapshot = { ...initial, totalTokens: 100, tokenUsageCumulative: 1_000 };
    expect(reduceTurnEvent(oldSnapshot, event("token_usage_updated", { lastTokens: 10, cumulativeTokens: 1_010 }))
      .modelCallCount).toBeUndefined();
  });

  test("accumulates total and cached tokens for this turn, including after snapshot restore", () => {
    let state = createTurnViewState("s1", "turn_1", 1_000);
    const first = event("token_usage_updated", {
      lastTokens: 2_445, cumulativeTokens: 9_265,
      lastTotalTokens: 12_445, cumulativeTotalTokens: 99_265,
      lastCachedTokens: 10_000, cumulativeCachedTokens: 90_000,
    });
    state = reduceTurnEvent(state, first);
    state = reduceTurnEvent(state, first);
    expect(state.totalTokensIncludingCache).toBe(12_445);
    expect(state.cachedInputTokens).toBe(10_000);
    state = JSON.parse(JSON.stringify(state)) as typeof state;
    state = reduceTurnEvent(state, event("token_usage_updated", {
      lastTokens: 1_000, cumulativeTokens: 10_265,
      lastTotalTokens: 5_000, cumulativeTotalTokens: 104_265,
      lastCachedTokens: 4_000, cumulativeCachedTokens: 94_000,
    }));
    state = reduceTurnEvent(state, first);
    state = reduceTurnEvent(state, event("token_usage_updated", {
      lastTokens: 0, cumulativeTokens: 10_265, contextTokens: 2_000,
      lastTotalTokens: 0, cumulativeTotalTokens: 104_265,
      lastCachedTokens: 0, cumulativeCachedTokens: 94_000,
    }));
    expect(state).toMatchObject({
      totalTokens: 3_445, totalTokensIncludingCache: 17_445, cachedInputTokens: 14_000,
      tokenUsageTotalCumulative: 104_265, tokenUsageCachedCumulative: 94_000, latestContextTokens: 2_000,
    });
    expect(reduceTurnEvent(state, { ...first, turnId: "other" })).toBe(state);
    const nextTurn = reduceTurnEvent(createTurnViewState("s1", "turn_2", 2_000), { ...first, turnId: "turn_2" });
    expect(nextTurn.totalTokensIncludingCache).toBe(12_445);
    expect(nextTurn.cachedInputTokens).toBe(10_000);
  });

  test("distinguishes zero cache hits from missing or incomplete turn breakdowns", () => {
    const initial = createTurnViewState("s1", "turn_1", 1_000);
    const legacy = event("token_usage_updated", { lastTokens: 25, cumulativeTokens: 100 });
    const detailed = event("token_usage_updated", {
      lastTokens: 25, cumulativeTokens: 125,
      lastTotalTokens: 25, cumulativeTotalTokens: 225,
      lastCachedTokens: 0, cumulativeCachedTokens: 100,
    });
    const known = reduceTurnEvent(initial, detailed);
    expect(known).toMatchObject({ totalTokens: 25, totalTokensIncludingCache: 25, cachedInputTokens: 0 });
    for (const missing of [reduceTurnEvent(initial, legacy), reduceTurnEvent(known, legacy)]) {
      expect(missing.totalTokensIncludingCache).toBeUndefined();
      expect(missing.cachedInputTokens).toBeUndefined();
      const later = reduceTurnEvent(missing, detailed);
      expect(later.totalTokensIncludingCache).toBeUndefined();
      expect(later.cachedInputTokens).toBeUndefined();
    }
    for (const invalid of [NaN, Infinity, -1]) {
      const result = reduceTurnEvent(initial, event("token_usage_updated", {
        ...detailed, lastTotalTokens: invalid, lastCachedTokens: invalid,
      }));
      expect(result.totalTokensIncludingCache).toBeUndefined();
      expect(result.cachedInputTokens).toBeUndefined();
    }
  });

  test("tracks context compaction lifecycle and ignores duplicate completion notifications", () => {
    let state = createTurnViewState("s1", "turn_1", 1_000);
    state = reduceTurnEvent(state, event("token_usage_updated", {
      lastTokens: 1_000, cumulativeTokens: 1_000, contextTokens: 120_000,
    }));
    state = reduceTurnEvent(state, event("context_compaction", {
      phase: "started",
      compactionId: "compact_1",
      timestampMs: 1_000,
      turnCount: 12,
      storageBytes: 714 * 1_024 * 1_024,
    }));
    expect(state).toMatchObject({
      contextCompactionStatus: "running",
      contextCompactionId: "compact_1",
      contextCompactionBeforeTokens: 120_000,
      contextCompactionTurnCount: 12,
      contextCompactionStorageBytes: 714 * 1_024 * 1_024,
      progressText: "正在压缩上下文（压缩前 120,000 tokens）… · 已执行 12 轮 · 磁盘占用 714 MB",
    });
    expect(state.contextCompactionCount).toBeUndefined();
    expect(state.activities).toContainEqual({
      kind: "system",
      category: "context_compaction",
      id: "context-compaction:compact_1",
      text: "正在压缩上下文（压缩前 120,000 tokens）… · 已执行 12 轮 · 磁盘占用 714 MB",
    });

    state = reduceTurnEvent(state, event("token_usage_updated", {
      lastTokens: 0, cumulativeTokens: 1_000, contextTokens: 40_000,
    }));
    state = reduceTurnEvent(state, event("context_compaction", {
      phase: "completed",
      compactionId: "compact_1",
      timestampMs: 3_500,
      turnCount: 12,
      storageBytes: 715 * 1_024 * 1_024,
    }));
    state = reduceTurnEvent(state, event("token_usage_updated", {
      lastTokens: 100, cumulativeTokens: 1_100, contextTokens: 55_000,
    }));
    state = reduceTurnEvent(state, event("context_compaction", {
      phase: "completed",
      compactionId: "compact_1",
      timestampMs: 4_000,
    }));
    state = reduceTurnEvent(state, event("context_compaction", { phase: "completed" }));
    expect(state).toMatchObject({
      contextCompactionStatus: "completed",
      contextCompactionCount: 1,
      contextCompactionId: "compact_1",
      contextCompactionDurationMs: 2_500,
      contextCompactionBeforeTokens: 120_000,
      contextCompactionAfterTokens: 40_000,
      contextCompactionTurnCount: 12,
      contextCompactionStorageBytes: 715 * 1_024 * 1_024,
      progressText: "已完成上下文压缩 · 耗时 2.5s · 上下文 120,000 → 40,000 tokens（减少 67%） · 已执行 12 轮 · 磁盘占用 715 MB，继续处理。",
    });
    expect(state.activities.filter((activity) => activity.id === "context-compaction:compact_1")).toEqual([{
      kind: "system",
      category: "context_compaction",
      id: "context-compaction:compact_1",
      text: "已完成上下文压缩 · 耗时 2.5s · 上下文 120,000 → 40,000 tokens（减少 67%） · 已执行 12 轮 · 磁盘占用 715 MB，继续处理。",
    }]);

    state = reduceTurnEvent(state, event("context_compaction", {
      phase: "started",
      compactionId: "compact_2",
      timestampMs: 4_000,
      turnCount: 13,
      storageBytes: 716 * 1_024 * 1_024,
    }));
    state = reduceTurnEvent(state, event("token_usage_updated", {
      lastTokens: 0, cumulativeTokens: 1_100, contextTokens: 20_000,
    }));
    state = reduceTurnEvent(state, event("context_compaction", {
      phase: "completed",
      compactionId: "compact_2",
      timestampMs: 7_000,
      turnCount: 13,
      storageBytes: 717 * 1_024 * 1_024,
    }));
    expect(state.contextCompactionCount).toBe(2);
    expect(state.progressText).toBe(
      "已完成本轮第 2 次上下文压缩 · 耗时 3s · 上下文 55,000 → 20,000 tokens（减少 64%） · 已执行 13 轮 · 磁盘占用 717 MB，继续处理。",
    );
  });

  test("marks compaction task metrics unknown when runtime data is unavailable", () => {
    let state = createTurnViewState("s1", "turn_1", 1_000);
    state = reduceTurnEvent(state, event("context_compaction", { phase: "completed" }));

    expect(state.progressText).toBe("已完成上下文压缩 · 已执行轮次未知 · 磁盘占用未知，继续处理。");
  });

  test("preserves reasoning and tool activity order while updating entries in place", () => {
    let state = createTurnViewState("s1", "turn_1", 1_000);
    state = reduceTurnEvent(
      state,
      event("progress", { activityId: "reasoning:r1:0", text: "分析仓库", append: true }),
    );
    state = reduceTurnEvent(state, event("tool_started", { tool: tool("t1", "rg --files", "running") }));
    state = reduceTurnEvent(
      state,
      event("tool_updated", { tool: tool("t1", "rg --files", "completed", { output: "a.ts" }) }),
    );
    state = reduceTurnEvent(
      state,
      event("progress", { activityId: "reasoning:r2:0", text: "准备测试", append: true }),
    );
    state = reduceTurnEvent(state, event("tool_started", { tool: tool("t2", "npm test", "running") }));
    state = reduceTurnEvent(
      state,
      event("progress", { activityId: "reasoning:r1:0", text: "并定位入口", append: true }),
    );

    expect(state.activities.map((activity) => activity.id)).toEqual([
      "reasoning:r1:0",
      "t1",
      "reasoning:r2:0",
      "t2",
    ]);
    expect(state.activities[0]).toEqual({
      kind: "reasoning",
      id: "reasoning:r1:0",
      text: "分析仓库并定位入口",
    });
    expect(state.activities[1]).toMatchObject({
      kind: "tool",
      id: "t1",
      tool: { status: "completed", output: "a.ts" },
    });
  });

  test("persists initial and appended images separately from bounded message text", () => {
    const images = ["C:/cache/first.png", "C:/cache/first.png", "C:/cache/second.png"];
    let state = createTurnViewState("s1", "turn_1", 1000, undefined, undefined, undefined, "Prompt", undefined, undefined, images);
    expect(state.promptImagePaths).toEqual(["C:/cache/first.png", "C:/cache/second.png"]);
    state = appendSteerMessage(state, "steer:image", " ", images);
    expect(state.activities[0]).toEqual({ kind: "user", id: "steer:image", text: "", localImagePaths: state.promptImagePaths });
    state = appendSteerMessage(state, "steer:image", "x".repeat(7000));
    expect(state.activities).toHaveLength(1);
    expect(state.activities[0]).toMatchObject({ localImagePaths: ["C:/cache/first.png", "C:/cache/second.png"] });
    images.push("C:/cache/later.png");
    expect(state.promptImagePaths).toHaveLength(2);
    expect(state.activities[0]).toMatchObject({ localImagePaths: ["C:/cache/first.png", "C:/cache/second.png"] });
    const saved = JSON.parse(JSON.stringify(state));
    state = reduceTurnEvent(saved, event("turn_completed", { finalResponse: "done" }));
    expect(state.promptImagePaths).toHaveLength(2);
    expect(state.activities[0]).toMatchObject({ localImagePaths: state.promptImagePaths });
  });

  test("inserts steer messages into the activity timeline once", () => {
    let state = createTurnViewState("s1", "turn_1", 1_000);
    state = reduceTurnEvent(state, event("progress", {
      activityId: "reasoning:before",
      text: "先检查代码",
    }));
    state = appendSteerMessage(state, "steer:m1", "  同时补充测试  ", undefined, 1_100);
    state = reduceTurnEvent(state, event("progress", {
      activityId: "reasoning:after",
      text: "继续处理",
    }));
    state = appendSteerMessage(state, "steer:m1", "同时补充测试", undefined, 1_200);

    expect(state.activities).toEqual([
      { kind: "reasoning", id: "reasoning:before", text: "先检查代码" },
      { kind: "user", id: "steer:m1", text: "同时补充测试", startedAt: 1_100 },
      { kind: "reasoning", id: "reasoning:after", text: "继续处理" },
    ]);
  });

  test("retains activity history independently of card display pagination", () => {
    let state = createTurnViewState("s1", "turn_1", 1_000);
    for (let index = 1; index <= 41; index += 1) {
      state = reduceTurnEvent(
        state,
        event("progress", { activityId: `reasoning:${index}`, text: `步骤 ${index}` }),
      );
    }

    expect(state.activities).toHaveLength(41);
    expect(state.activities[0]?.id).toBe("reasoning:1");
    expect(state.activities.at(-1)?.id).toBe("reasoning:41");
    expect(state.activitiesTruncated).toBe(false);
  });

  test("retains assistant, reasoning, and tool activities uniformly for pagination", () => {
    let state = createTurnViewState("s1", "turn_1", 1_000);
    for (let index = 1; index <= 25; index += 1) {
      state = reduceTurnEvent(state, event("progress", {
        activityId: `commentary:${index}`,
        text: `Assistant ${index}`,
      }));
    }
    for (let index = 1; index <= 30; index += 1) {
      state = reduceTurnEvent(state, event("progress", {
        activityId: `reasoning:${index}`,
        text: `Reasoning ${index}`,
      }));
    }
    for (let index = 1; index <= 20; index += 1) {
      state = reduceTurnEvent(state, event("tool_updated", {
        tool: tool(`tool:${index}`, `Tool ${index}`, "completed"),
      }));
    }

    expect(state.activities.filter((activity) => activity.kind === "assistant")).toHaveLength(25);
    expect(state.activities.filter((activity) => activity.kind === "tool")).toHaveLength(20);
    expect(state.activities.filter((activity) => activity.kind === "reasoning")).toHaveLength(30);
    expect(state.activities.some((activity) => activity.id === "reasoning:1")).toBe(true);
    expect(state.activities.some((activity) => activity.id === "tool:1")).toBe(true);
    expect(state.activitiesTruncated).toBe(false);
  });

  test("does not truncate a long assistant activity in the saved timeline", () => {
    let state = createTurnViewState("s1", "turn_1", 1_000);
    state = reduceTurnEvent(state, event("progress", {
      activityId: "commentary:long",
      text: "a".repeat(4_000),
      append: true,
    }));
    state = reduceTurnEvent(state, event("progress", {
      activityId: "commentary:long",
      text: "b".repeat(4_000),
      append: true,
    }));

    expect(state.activities[0]).toMatchObject({ kind: "assistant", id: "commentary:long" });
    expect((state.activities[0] as { text: string }).text).toHaveLength(8_000);
  });
});
