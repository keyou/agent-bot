import fs from "node:fs";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { TurnPreviewJournal, TurnPreviewProjection } from "../../src/state/TurnPreviewJournal.js";
import { createTurnViewState, reduceTurnEvent } from "../../src/presentation/TurnStateReducer.js";
import type { AgentEvent } from "../../src/runtime/types.js";

const directories: string[] = [];
const journals: TurnPreviewJournal[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const journal of journals.splice(0)) { try { journal.close(); } catch {} }
  for (const dir of directories.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
const identity = { sessionId: "s", turnId: "t" };
const tool = { id: "cmd", kind: "command", title: "test", command: "run", status: "running" as const };
function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-journal-"));
  directories.push(dir);
  const journal = new TurnPreviewJournal(dir);
  journals.push(journal);
  journal.seed(createTurnViewState("s", "t", 1000, undefined, undefined, dir, "prompt", undefined, "model", ["initial.png"]));
  journal.event({ ...identity, type: "tool_started", tool });
  return journal;
}

test("pages journal tool fields across UTF-16 deltas and follows replacements without replaying the Turn", async () => {
  const journal = setup();
  journal.event({ ...identity, type: "tool_output_delta", toolId: tool.id, delta: "ab\ud83d" });
  journal.event({ ...identity, type: "tool_output_delta", toolId: tool.id, delta: "\ude00cd" });
  journal.event({ ...identity, type: "tool_updated", tool: { ...tool, error: "ab😀cd" } });
  const head = await journal.toolTextPage("t", tool.id, 0, 3);
  expect(head).toMatchObject({ command: "run", output: "ab\ud83d", error: "", remaining: ["output"], next: 3 });
  const tail = await journal.toolTextPage("t", tool.id, 3, 3);
  expect(tail).toMatchObject({ output: "\ude00cd", error: "", remaining: [] });
  expect(tail).not.toHaveProperty("next", 6);
  journal.event({ ...identity, type: "tool_updated", tool: { ...tool, status: "completed", output: "replacement", error: "Check input" } });
  const final = await journal.toolTextPage("t", tool.id, 0, 50);
  expect(final).toMatchObject({ command: "run", output: "replacement", error: "Check input", remaining: [] });
  expect(final).not.toMatchObject({ revision: head && "revision" in head ? head.revision : "" });
  expect(await journal.toolTextPage("t", "not-this-tool", 0, 50)).toBeUndefined();
});

test("persists local timing for zero-timestamp tools instead of an epoch start", () => {
  const journal = setup();
  const now = vi.spyOn(Date, "now").mockReturnValue(1796304850000);
  const read = { ...tool, id: "read", title: "Read workspace.js", startedAt: 0, completedAt: 0 };
  journal.event({ ...identity, type: "tool_started", tool: read });
  now.mockReturnValue(1796304853707);
  journal.event({ ...identity, type: "tool_updated", tool: { ...read, status: "completed" } });
  const activity = journal.load("t")?.activities.find((item) => item.id === "read");
  expect(activity).toMatchObject({ kind: "tool", tool: { startedAt: 1796304850000, completedAt: 1796304853707 } });
});

test("keeps old zero starts unknown on replay and does not reuse them after restart", () => {
  const journal = setup();
  journal.close();
  const read = { ...tool, id: "read", title: "Read workspace.js", startedAt: 0 };
  fs.appendFileSync(journal.file("t"), JSON.stringify({ kind: "event", event: { ...identity, type: "tool_started", tool: read }, texts: [] }) + "\n");
  const reopened = new TurnPreviewJournal(journal.directory);
  journals.push(reopened);
  expect(reopened.load("t")?.activities.find((item) => item.id === "read")).toMatchObject({ tool: { startedAt: undefined } });
  vi.spyOn(Date, "now").mockReturnValue(1796304853707);
  reopened.event({ ...identity, type: "tool_updated", tool: { ...read, completedAt: 0, status: "completed" } });
  expect(reopened.load("t")?.activities.find((item) => item.id === "read")).toMatchObject({ tool: { startedAt: 1796304853707, completedAt: 1796304853707 } });
});

test("persists optional model queue events and clears them through journal replay", () => {
  const journal = setup();
  journal.event({ ...identity, type: "model_queue_updated", queue: { state: "waiting", position: 7 } });
  expect(journal.load("t")?.modelQueue).toEqual({ state: "waiting", position: 7 });
  expect(journal.load("t")?.activities.at(-1)).toMatchObject({ kind: "system", category: "model_queue", id: "model-queue:t:1", text: "模型排队中 · 第 7 位。" });
  journal.close();
  const reopened = new TurnPreviewJournal(journal.directory);
  journals.push(reopened);
  expect(reopened.load("t")?.modelQueue).toEqual({ state: "waiting", position: 7 });
  reopened.event({ ...identity, type: "model_queue_updated", queue: { state: "ready" } });
  expect(reopened.load("t")?.modelQueue).toBeUndefined();
  expect(reopened.load("t")?.activities.at(-1)).toMatchObject({ id: "model-queue:t:1", text: "模型排队结束，继续处理。" });
  reopened.event({ ...identity, type: "model_queue_updated", queue: { state: "queued" } });
  reopened.event({ ...identity, type: "turn_completed", finalResponse: "Done" });
  reopened.event({ ...identity, type: "model_queue_updated", queue: { state: "waiting", position: 1 } });
  expect(reopened.load("t")?.modelQueue).toBeUndefined();
  expect(reopened.load("t")?.activities.at(-1)).toMatchObject({ text: "本轮已结束，模型排队记录已关闭。" });
  const projection = new TurnPreviewProjection(false);
  projection.apply({ kind: "seed", state: createTurnViewState("s", "t", 1000) }, 1);
  projection.apply({ kind: "event", event: { ...identity, type: "model_queue_updated", queue: { state: "queued" }, timestampMs: 1000 }, texts: [] }, 2);
  expect([...projection.changed]).toContain("model-queue:t:1");
  projection.changed.clear();
  projection.apply({ kind: "event", event: { ...identity, type: "model_queue_updated", queue: { state: "waiting", position: 97 }, timestampMs: 2000 }, texts: [] }, 3);
  expect([...projection.changed]).toEqual(["model-queue:t:1"]);
  projection.changed.clear();
  projection.apply({ kind: "event", event: { ...identity, type: "turn_cancelled" }, texts: [] }, 4);
  expect([...projection.changed]).toEqual(["model-queue:t:1"]);
});

test("retains final queue duration across replay without using the current clock", () => {
  const journal = setup();
  journal.event({ ...identity, type: "model_queue_updated", queue: { state: "waiting", position: 7 }, timestampMs: 1000 });
  journal.event({ ...identity, type: "model_queue_updated", queue: { state: "waiting", position: 2 }, timestampMs: 31000 });
  journal.event({ ...identity, type: "model_queue_updated", queue: { state: "ready" }, timestampMs: 96000 });
  journal.close();
  vi.spyOn(Date, "now").mockReturnValue(3601000);
  const reopened = new TurnPreviewJournal(journal.directory);
  journals.push(reopened);
  expect(reopened.load("t")?.activities.at(-1)).toMatchObject({ kind: "system", category: "model_queue",
    text: "模型排队结束 · 耗时 01:35，继续处理。" });
  expect(reopened.load("t")?.modelQueueStartedAt).toBeUndefined();
});

test("normalizes saved system records without changing commentary or steer content", () => {
  const journal = setup();
  const seed = createTurnViewState("s", "legacy", 1000);
  seed.activities = [
    { kind: "assistant", id: "context-compaction:old", text: "Codex 正在压缩上下文…" },
    { kind: "assistant", id: "model-queue:legacy:1", text: "Dequeued" },
    { kind: "assistant", id: "commentary:1", text: "Discussing model queue behavior" },
    { kind: "user", id: "steer:1", text: "Continue", localImagePaths: ["steer.png"] },
  ];
  const original = structuredClone(seed);
  journal.seed(seed);
  journal.close();
  const reopened = new TurnPreviewJournal(journal.directory);
  journals.push(reopened);
  expect(reopened.load("legacy")?.activities).toEqual([
    { kind: "system", category: "context_compaction", id: "context-compaction:old", text: "正在压缩上下文…" },
    { kind: "system", category: "model_queue", id: "model-queue:legacy:1", text: "Dequeued" },
    ...original.activities.slice(2),
  ]);
  expect(seed).toEqual(original);
});

test("uses a single hash-sharded path and creates only the required buckets on write", () => {
  const journal = setup();
  expect(fs.readdirSync(journal.directory)).toEqual([]);
  const ids = ["t", "second-turn", "../../profile/escape", "轮次"];
  for (const id of ids) {
    const hash = createHash("sha256").update(id).digest("hex");
    expect(journal.file(id)).toBe(path.join(journal.directory, hash.slice(0, 2), `${hash}.jsonl`));
    if (id !== "t") journal.seed(createTurnViewState("s", id, 123));
  }
  journal.close();
  const reopened = new TurnPreviewJournal(journal.directory);
  journals.push(reopened);
  for (const id of ids) {
    expect(reopened.has(id)).toBe(true);
    expect(reopened.load(id)?.turnId).toBe(id);
    reopened.user(id, "followup", "after reopening");
    expect(reopened.load(id)?.activities.at(-1)).toMatchObject({ id: "followup", text: "after reopening" });
  }
  const entries = fs.readdirSync(journal.directory, { withFileTypes: true });
  expect(entries.every((entry) => entry.isDirectory() && /^[a-f0-9]{2}$/u.test(entry.name))).toBe(true);
  expect(entries).toHaveLength(new Set(ids.map((id) => path.basename(path.dirname(journal.file(id))))).size);
});

test("preserves complete approval requests and ignores unrelated or duplicate decisions", () => {
  const journal = setup();
  const request = { id: "request", title: "Review", reason: "Detailed reason\n".repeat(1_000),
    command: "long command\n".repeat(1_000), options: [{ id: "accept" as const, label: "Approve Plan" }] };
  journal.event({ ...identity, type: "approval_requested", request });
  journal.event({ ...identity, type: "approval_resolved", requestId: "unrelated", decision: "decline" });
  let state = journal.load("t")!;
  let record = state.activities.find((a) => a.id === "approval:t:request");
  expect(record).toMatchObject({ text: expect.stringContaining("等待选择") });
  journal.event({ ...identity, type: "approval_resolved", requestId: request.id, decision: "accept" });
  journal.event({ ...identity, type: "approval_resolved", requestId: request.id, decision: "decline" });
  journal.handoff("t", "next", 2_000);
  state = journal.load("t")!;
  record = state.activities.find((a) => a.id === "approval:t:request");
  expect(record).toMatchObject({ text: expect.stringContaining("Approve Plan") });
  if (!record || record.kind === "tool") throw new Error("Expected approval history");
  expect(record.text).toContain(request.reason);
  expect(record.text).toContain(request.command);
  expect(state).toMatchObject({ turnId: "next", previewTurnId: "t", status: "running" });
  expect(journal.has("next")).toBe(false);
});

test("writes 1 MiB of chunked output linearly, including repeated cumulative values", () => {
  const journal = setup();
  const delta = "x".repeat(8192);
  let output = "";
  for (let i = 0; i < 128; i++) {
    output += delta;
    journal.event({ ...identity, type: "tool_output_delta", toolId: tool.id, delta });
    journal.event({ ...identity, type: "tool_updated", tool: { ...tool, output } });
  }
  journal.event({ ...identity, type: "tool_updated", tool: { ...tool, status: "completed", output } });
  journal.flush("t", true);
  const bytes = fs.statSync(journal.file("t")).size;
  expect(bytes).toBeLessThan(1.3 * 1024 * 1024);
  expect(journal.load("t")?.fullToolOutputs?.cmd).toBe(output);
  expect(journal.load("t", false)?.fullToolOutputs?.cmd?.length).toBeLessThanOrEqual(6000);
  expect(journal.load("t", "tool:cmd")?.fullToolOutputs?.cmd).toBe(output);
  console.log("Journal benchmark bytes:", bytes);
});

test("append A+B followed by AB is not ABAB, replacement and restart work", () => {
  const journal = setup();
  for (const delta of ["A", "B"]) journal.event({ ...identity, type: "tool_output_delta", toolId: "cmd", delta });
  journal.event({ ...identity, type: "tool_updated", tool: { ...tool, output: "AB" } });
  journal.close();
  const reopened = new TurnPreviewJournal(journal.directory);
  journals.push(reopened);
  reopened.event({ ...identity, type: "tool_updated", tool: { ...tool, output: "ABC" } });
  expect(reopened.load("t")?.fullToolOutputs?.cmd).toBe("ABC");
  reopened.event({ ...identity, type: "tool_updated", tool: { ...tool, output: "replacement", status: "completed" } });
  expect(reopened.load("t")?.fullToolOutputs?.cmd).toBe("replacement");
});

test("preserves long commands, outputs, reasoning, commentary, messages, images and final answer", () => {
  const journal = setup();
  const long = "你好\n".repeat(5000);
  journal.event({ ...identity, type: "tool_updated", tool: { ...tool, command: long, output: long, error: "error " + long, status: "completed", imagePath: "result.png" } });
  journal.event({ ...identity, type: "progress", text: long, activityId: "commentary:c" });
  journal.event({ ...identity, type: "reasoning_delta", itemId: "r", contentIndex: 0, text: long });
  journal.event({ ...identity, type: "reasoning_completed", itemId: "r", summary: [long], content: [long] });
  journal.user("t", "u", long, ["followup.png"]);
  journal.event({ ...identity, type: "agent_text_delta", text: long });
  journal.event({ ...identity, type: "turn_completed", finalResponse: long, durationMs: 1000 });
  const state = journal.load("t")!;
  expect(state.activities.find((a) => a.kind === "tool" && a.tool.command === long)).toBeDefined();
  expect(state.fullToolOutputs?.cmd).toBe(long);
  expect(state.reasoningItems?.[0]?.content).toEqual([long]);
  expect(state.activities).toContainEqual({ kind: "assistant", id: "commentary:c", text: long });
  expect(state.activities).toContainEqual({ kind: "user", id: "u", text: long, localImagePaths: ["followup.png"] });
  expect(state.promptImagePaths).toEqual(["initial.png"]);
  expect(state.finalResponse).toBe(long);
  expect(state.assistantText).toBe(long);
});

test("persists model call counts and usage baselines without double-counting state patches or replayed events", () => {
  const journal = setup();
  let state = createTurnViewState("s", "t", 1_000);
  const first: AgentEvent = { ...identity, type: "token_usage_updated", lastTokens: 10, cumulativeTokens: 100,
    lastTotalTokens: 50, cumulativeTotalTokens: 500 };
  state = reduceTurnEvent(state, first);
  journal.event(first);
  journal.state(state);
  expect(journal.load("t")?.modelCallCount).toBe(1);
  journal.close();
  const reopened = new TurnPreviewJournal(journal.directory);
  journals.push(reopened);
  reopened.event(first);
  reopened.event({ ...first, lastTokens: 0, lastTotalTokens: 50, cumulativeTotalTokens: 550 });
  const completed: AgentEvent = { ...identity, type: "turn_completed", finalResponse: "Done" };
  reopened.event(completed);
  const restored = reopened.load("t")!;
  expect(restored).toMatchObject({ modelCallCount: 2, status: "completed",
    modelCallTokenBaseline: { nonCached: 100, total: 550 } });
  const saved = JSON.parse(JSON.stringify(restored)) as typeof restored;
  expect(reduceTurnEvent(saved, first).modelCallCount).toBe(2);
  expect(reduceTurnEvent(saved, { ...first, lastTokens: 20, cumulativeTokens: 120, cumulativeTotalTokens: 600 })
    .modelCallCount).toBe(3);
});

test("derives calls from saved usage events but does not invent calls for old summary seeds", () => {
  const journal = setup();
  const first: AgentEvent = { ...identity, type: "token_usage_updated", lastTokens: 10, cumulativeTokens: 100 };
  journal.event(first);
  // Old state records do not contain the new counter, so replay retains the observed count.
  journal.state({ ...createTurnViewState("s", "t", 1_000), totalTokens: 10, tokenUsageCumulative: 100 });
  journal.event(first);
  journal.event({ ...first, cumulativeTokens: 110 });
  expect(journal.load("t")?.modelCallCount).toBe(2);
  journal.seed({ ...createTurnViewState("s", "old", 1_000), totalTokens: 10, tokenUsageCumulative: 100 });
  journal.event({ ...first, turnId: "old", cumulativeTokens: 110 });
  expect(journal.load("old")?.modelCallCount).toBeUndefined();
});

test("ignores incomplete UTF-8 tail and repairs it before the next append", () => {
  const journal = setup();
  journal.flush();
  const validSize = fs.statSync(journal.file("t")).size;
  journal.close();
  fs.appendFileSync(journal.file("t"), '{"kind":"event","text":"未完成');
  const reopened = new TurnPreviewJournal(journal.directory);
  journals.push(reopened);
  expect(reopened.load("t")?.previewCursor).toBe(validSize);
  reopened.user("t", "u", "after restart");
  expect(reopened.load("t")?.activities.at(-1)).toMatchObject({ id: "u", text: "after restart" });
  expect(fs.readFileSync(reopened.file("t"), "utf8")).not.toContain("未完成");
});

test("byte cursor batches have no missing or duplicate records and no parse work at EOF", () => {
  const journal = setup();
  for (let i = 0; i < 150; i++) journal.user("t", String(i), "界".repeat(1024));
  journal.flush();
  let offset = 0;
  const projection = new TurnPreviewProjection();
  for (;;) {
    const batch = journal.read("t", offset, 32768);
    for (const record of batch.records) projection.apply(record, ++projection.revision);
    offset = batch.offset;
    if (batch.end) break;
  }
  expect(projection.state?.activities.filter((a) => a.kind === "user")).toHaveLength(150);
  const parse = vi.spyOn(JSON, "parse");
  expect(journal.read("t", offset).records).toEqual([]);
  expect(parse).not.toHaveBeenCalled();
});

test("fails closed on disk failure instead of accumulating an unbounded retry queue", () => {
  const journal = setup();
  const write = vi.spyOn(fs, "writeFileSync").mockImplementationOnce(() => { throw new Error("disk full"); });
  expect(() => journal.flush()).toThrow("disk full");
  write.mockRestore();
  expect(() => journal.user("t", "u", "not silently accepted")).toThrow("disk full");
});


test("recovers a torn initial seed without skipping creation and isolates arbitrary turn IDs", () => {
  const journal = setup();
  const other = "../../profile/escape";
  expect(path.dirname(path.dirname(journal.file(other)))).toBe(journal.directory);
  fs.mkdirSync(path.dirname(journal.file(other)), { recursive: true });
  fs.writeFileSync(journal.file(other), '{"kind":"seed"');
  const state = createTurnViewState("s", other, 123);
  journal.seed(state);
  expect(journal.load(other)?.turnId).toBe(other);
  expect(journal.load("t")?.turnId).toBe("t");
});

test("full seeded history stays available and repeated detail reads do not rescan", () => {
  const journal = setup();
  const state = createTurnViewState("s", "legacy", 1);
  state.activities = [{ kind: "tool", id: "old", tool: { ...tool, id: "old", output: "short", status: "completed" } }];
  state.fullToolOutputs = { old: "full".repeat(10000) };
  journal.seed(state);
  expect(journal.load("legacy", "tool:old")?.fullToolOutputs?.old).toBe(state.fullToolOutputs.old);
  const first = journal.load("legacy", "tool:old")!;
  const parse = vi.spyOn(JSON, "parse");
  expect(journal.load("legacy", "tool:old")?.previewCursor).toBe(first.previewCursor);
  expect(parse).not.toHaveBeenCalled();
});

test("reuses summary checkpoints without reparsing and only replays appended records", async () => {
  const journal = setup();
  journal.event({ ...identity, type: "tool_output_delta", toolId: "cmd", delta: "first" });
  const first = await journal.loadAsync("t");
  const parse = vi.spyOn(JSON, "parse");
  expect(await journal.loadAsync("t")).toEqual(first);
  expect(parse).not.toHaveBeenCalled();
  journal.event({ ...identity, type: "tool_output_delta", toolId: "cmd", delta: " second" });
  const second = journal.load("t", false)!;
  expect(parse).toHaveBeenCalledOnce();
  expect(second.fullToolOutputs?.cmd).toBe("first second");
  expect(first?.fullToolOutputs?.cmd).toBe("first");
  expect(first?.activities.find((a) => a.kind === "tool")?.tool.output).toBe("first");
});

test("forks independent SSE checkpoints with matching revisions and complete future deltas", () => {
  const journal = setup();
  journal.event({ ...identity, type: "tool_output_delta", toolId: "cmd", delta: "first" });
  const saved = journal.load("t", false)!;
  const projection = journal.cachedProjection("t", saved.previewCursor!)!;
  expect(journal.cachedProjection("t", saved.previewCursor! - 1)).toBeUndefined();
  projection.apply({ kind: "event", event: { ...identity, type: "tool_output_delta", toolId: "cmd", delta: "" },
    texts: [{ key: "tool:cmd:output", field: "delta", append: true, text: " streamed" }] }, ++projection.revision);
  expect(projection.state?.fullToolOutputs?.cmd).toBe("first streamed");
  expect(journal.load("t", false)?.fullToolOutputs?.cmd).toBe("first");
  expect(saved.fullToolOutputs?.cmd).toBe("first");
});

test("replays full output deltas without rebuilding tool accounting and preserves terminal states", () => {
  const journal = setup();
  const statuses = journal.load("t", false)!.toolStatuses;
  const projection = journal.cachedProjection("t", journal.load("t", false)!.previewCursor!)!;
  const accounting = projection.state!.toolStatuses;
  for (let i = 0; i < 1000; i++) projection.apply({ kind: "event",
    event: { ...identity, type: "tool_output_delta", toolId: "cmd", delta: "" },
    texts: [{ key: "tool:cmd:output", field: "delta", append: true, text: "result " }] }, ++projection.revision);
  expect(projection.state!.toolStatuses).toBe(accounting);
  expect(projection.state).toMatchObject({ totalToolCount: 1, completedToolCount: 0, failedToolCount: 0 });
  expect(projection.state!.fullToolOutputs?.cmd).toHaveLength(6000);
  expect(projection.state!.activities.find((a) => a.kind === "tool")?.tool.previewRevision).toBe(projection.revision);
  expect(statuses).toEqual(accounting);
  projection.apply({ kind: "event", event: { ...identity, type: "turn_completed", finalResponse: "done" }, texts: [] }, ++projection.revision);
  const before = structuredClone(projection.state);
  projection.apply({ kind: "event", event: { ...identity, type: "tool_output_delta", toolId: "cmd", delta: "" },
    texts: [{ key: "tool:cmd:output", field: "delta", append: true, text: "late" }] }, ++projection.revision);
  expect(projection.state).toEqual(before);
});

test("async cold replay yields to other requests and retains all completed output", async () => {
  const journal = setup();
  for (let i = 0; i < 2000; i++) journal.event({ ...identity, type: "tool_output_delta", toolId: "cmd", delta: "x".repeat(1024) });
  journal.event({ ...identity, type: "tool_updated", tool: { ...tool, status: "completed" } });
  journal.event({ ...identity, type: "turn_completed", finalResponse: "done" });
  journal.flush();
  const clock = vi.spyOn(performance, "now");
  let tick = 0;
  clock.mockImplementation(() => tick += 10);
  let finished = false;
  const pending = journal.loadAsync("t", true);
  void pending.then(() => { finished = true; });
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(finished).toBe(false);
  const state = await pending;
  expect(state?.fullToolOutputs?.cmd).toHaveLength(2000 * 1024);
  expect(state).toMatchObject({ status: "completed", finalResponse: "done", totalToolCount: 1, completedToolCount: 1 });
});

test("keeps complete output and marks a bounded summary when a delta crosses exactly 6000 characters", () => {
  const journal = setup();
  journal.event({ ...identity, type: "tool_output_delta", toolId: "cmd", delta: "x".repeat(6000) });
  journal.event({ ...identity, type: "tool_output_delta", toolId: "cmd", delta: "more" });
  const state = journal.load("t")!;
  expect(state.fullToolOutputs?.cmd).toBe("x".repeat(6000) + "more");
  expect(state.activeTool?.output).toBe("x".repeat(5999) + "…");
});

test("concurrent async readers do not share mutable projections", async () => {
  const journal = setup();
  journal.load("t", false);
  for (let i = 0; i < 1000; i++) journal.event({ ...identity, type: "tool_output_delta", toolId: "cmd", delta: "result" });
  const [first, second] = await Promise.all([journal.loadAsync("t"), journal.loadAsync("t")]);
  expect(first).toEqual(second);
  expect(first?.fullToolOutputs?.cmd).toBe("result".repeat(1000));
  expect(journal.load("t", false)).toEqual(first);
});

test("drops a summary checkpoint when its journal is removed", () => {
  const journal = setup();
  journal.close();
  const reopened = new TurnPreviewJournal(journal.directory);
  journals.push(reopened);
  expect(reopened.load("t", false)).toBeDefined();
  fs.unlinkSync(reopened.file("t"));
  expect(reopened.load("t", false)).toBeUndefined();
});

test("bounds every seeded summary container without losing requested full details", () => {
  const journal = setup();
  const state = createTurnViewState("s", "large-seed", 1000);
  const long = "complete ".repeat(10000);
  const completed = { ...tool, status: "completed" as const, command: long, output: long };
  state.activities = [{ kind: "tool", id: tool.id, tool: completed }];
  state.completedTools = [completed];
  state.reasoningItems = [{ itemId: "r", summary: [long], content: [long], completed: true }];
  journal.seed(state);
  const summary = journal.load(state.turnId, false)!;
  expect(summary.completedTools[0]?.output).toHaveLength(6000);
  expect(summary.activities.find((a) => a.kind === "tool")?.tool.command).toHaveLength(6000);
  expect(summary.reasoningItems?.[0]?.content[0]).toHaveLength(6000);
  expect(journal.load(state.turnId, "tool:cmd")?.fullToolOutputs?.cmd).toBe(long);
  expect(journal.load(state.turnId, "reasoning:r")?.reasoningItems?.[0]?.content[0]).toBe(long);
  expect(state.completedTools[0]?.output).toBe(long);
});


test("flushes batched records and fsyncs already-written data at a critical boundary", async () => {
  vi.useFakeTimers();
  const journal = setup();
  const sync = vi.spyOn(fs, "fsyncSync");
  try {
    expect(fs.existsSync(journal.file("t"))).toBe(false);
    await vi.advanceTimersByTimeAsync(250);
    expect(fs.existsSync(journal.file("t"))).toBe(true);
    expect(sync).not.toHaveBeenCalled();
    journal.flush("t", true);
    expect(sync).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});
