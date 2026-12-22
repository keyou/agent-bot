import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, expect, test, vi } from "vitest";
import { CodexProviderProxy } from "../../src/codex/CodexProviderProxy.js";
import { ProviderCompaction, SUMMARY_PREFIX } from "../../src/codex/ProviderCompaction.js";
import { providerEvents, providerJson, providerRequest } from "../../src/codex/ProviderResponses.js";
import { hasProviderSummary } from "../../src/codex/RolloutStorage.js";

const dirs: string[] = [];
function fixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-compact-"));
  dirs.push(home);
  const key = path.join(home, "keys", "codex-compaction.key");
  return { home, key, summaries: new ProviderCompaction(key) };
}
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const trigger = { type: "compaction_trigger" };
const question = { type: "message", role: "user", content: "example" };
const message = { type: "message", role: "assistant", content: [{ type: "output_text", text: "private summary" }] };
const response = { id: "resp_summary", output: [message], status: "completed", usage: { total_tokens: 841 } };
const request = Buffer.from(JSON.stringify({ model: "test", input: [question, trigger], tools: [{ name: "shell" }],
  tool_choice: "auto", parallel_tool_calls: true, text: { format: { type: "json_schema" } } }));

test("converts an unsupported compaction trigger into a summary request and restores only authenticated checkpoints", () => {
  const { summaries, key } = fixture();
  const compact = providerRequest(request, "s", { summaries });
  expect(compact.compact).toBe(summaries);
  expect(JSON.parse(compact.body)).toEqual({ model: "test", input: [question,
    { type: "message", role: "user", content: [{ type: "input_text", text: expect.stringContaining("summary") }] }] });
  const native = providerRequest(request, "s", { summaries, remoteCompaction: true });
  expect(native.compact).toBeUndefined();
  expect(JSON.parse(native.body)).toEqual(JSON.parse(request.toString()));
  expect(fs.existsSync(key)).toBe(false);
  const result = providerJson(Buffer.from(JSON.stringify(response)), undefined, summaries);
  expect(result).not.toContain("private summary");
  const [item] = JSON.parse(result).output;
  expect(item.type).toBe("compaction");
  expect(item.encrypted_content.startsWith(SUMMARY_PREFIX)).toBe(true);
  const next = Buffer.from(JSON.stringify({ model: "test", input: [item, question] }));
  const replay = providerRequest(next, "s", { summaries: new ProviderCompaction(key) });
  expect(JSON.parse(replay.body).input).toEqual([{ ...message, content: [
    { type: "output_text", text: "Conversation summary:\nprivate summary" }] }, question]);
  const foreign = [{ type: "compaction", encrypted_content: "native" }];
  expect(summaries.restore(foreign)).toBe(false);
  expect(() => summaries.restore([{ ...item, encrypted_content: item.encrypted_content.slice(0, -5) }])).toThrow(/摘要/);
  fs.unlinkSync(key);
  expect(() => summaries.restore([item])).toThrow(/codex-compaction.key/);
  expect(fs.existsSync(key)).toBe(false);
});

test("streamed summaries emit exactly one completed checkpoint and preserve usage, never partial text", async () => {
  const { summaries } = fixture();
  async function* stream(output: unknown[]) {
    const events = [{ type: "response.created", response: { id: "resp_summary" } },
      { type: "response.output_text.delta", delta: "private" }, { type: "response.output_item.done", item: message },
      { type: "response.completed", response: { ...response, output } }];
    yield Buffer.from(events.map(e => "data: " + JSON.stringify(e) + "\n\n").join(""));
  }
  let result = "";
  for await (const chunk of providerEvents(stream([message]), undefined, undefined, summaries)) result += chunk;
  expect(result).not.toContain("private");
  const events = result.trim().split("\n\n").map(e => JSON.parse(e.slice(6)));
  expect(events.map(e => e.type)).toEqual(["response.created", "response.output_item.done", "response.completed"]);
  expect(events[1].item.type).toBe("compaction");
  expect(events[2].response.output).toEqual([events[1].item]);
  expect(events[2].response.usage).toEqual(response.usage);
  let empty = "";
  for await (const chunk of providerEvents(stream([]), undefined, undefined, summaries)) empty += chunk;
  expect(empty).toContain("response.failed");
  expect(empty).not.toContain("response.output_item.done");
  expect(() => summaries.complete({ ...response, status: "incomplete" })).toThrow(/摘要/);
});

test("recognizes a fork's inherited checkpoint up to its saved offset and restores on a new OpenAI route", async () => {
  const { home, key, summaries } = fixture();
  const item = summaries.complete({ ...response });
  const parent = path.join(home, "parent.jsonl"), child = path.join(home, "child.jsonl");
  const line = JSON.stringify({ type: "compacted", payload: { replacement_history: [item] } }) + "\n";
  const prefix = line + " ".repeat(1024 * 1024 - 35) + "\n";
  fs.writeFileSync(parent, prefix + '{"type":"compacted","payload":{}}\n');
  fs.writeFileSync(child, JSON.stringify({ type: "session_meta", payload: { id: "child", history_mode: "paginated",
    history_base: { thread_id: "parent", end_byte_offset: Buffer.byteLength(prefix) } } }) + "\n");
  const db = new Database(path.join(home, "state_5.sqlite"));
  try {
    db.exec("CREATE TABLE threads(id TEXT PRIMARY KEY, rollout_path TEXT)");
    db.prepare("INSERT INTO threads VALUES ('parent', ?), ('child', ?)").run(parent, child);
  } finally { db.close(); }
  expect(await hasProviderSummary(home, "parent")).toBe(false);
  expect(await hasProviderSummary(home, "child")).toBe(true);
  const local = globalThis.fetch;
  const mock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("ok"));
  const proxy = new CodexProviderProxy(key);
  try {
    const route = await proxy.repairOpenAI("apiKey", new Map());
    const r = await local(route.baseUrl + "/responses", { method: "POST", body: JSON.stringify({ input: [item] }) });
    expect(await r.text()).toBe("ok");
    expect(mock.mock.calls[0][1]?.body).toContain("private summary");
    expect(mock.mock.calls[0][1]?.body).not.toContain(SUMMARY_PREFIX);
  } finally { proxy.close(); }
});
