import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as zlib from "node:zlib";
import Database from "better-sqlite3";
import pino from "pino";
import { afterEach, expect, test, vi } from "vitest";
import { WorkspaceConversationIndex, type IndexTask } from "../../src/local-files/WorkspaceConversationIndex.js";
import { StateStore, type WorkspaceMessageMatch } from "../../src/state/StateStore.js";

const cleanups: (() => void)[] = [];
afterEach(() => { while (cleanups.length) cleanups.pop()!(); });
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "workspace-index-"));
  const file = path.join(root, "search.sqlite");
  const store = new StateStore(":memory:");
  const tasks: IndexTask[] = [];
  const logger = pino({ level: "silent" });
  const create = () => new WorkspaceConversationIndex(file, store, async () => ({ tasks, incomplete: false }), logger);
  let index = create();
  cleanups.push(() => { index.close(); store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  function add(id: string, age = 0): IndexTask {
    const at = new Date(Date.now() - age * 86400000).toISOString();
    const entry: IndexTask = { external: true, task: { agentName: "test", remoteSessionId: id, localSessionId: id,
      contextKey: "", status: "ready", cwd: root, updatedAt: at, createdAt: at } };
    tasks.push(entry);
    return entry;
  }
  async function search(query: string) {
    const hits: WorkspaceMessageMatch[] = [];
    await index.search(tasks.map(item => item.task), query, (_, hit) => hits.push(hit), () => false);
    return hits;
  }
  return { root, store, add, file, search, refresh: () => index.refresh(), restart() { index.close(); index = create(); } };
}
function event(type: string, fields: object) {
  return JSON.stringify({ type: "event_msg", payload: { type, ...fields } }) + "\n";
}
function message(role: string, text: string, phase?: string) {
  return JSON.stringify({ type: "response_item", payload: { type: "message", role, phase,
    content: [{ type: "text", text }] } }) + "\n";
}

test("external prompt search matches the displayed entities without changing code or assistant replies", async () => {
  const f = fixture();
  const item = f.add("app_desktop");
  item.path = path.join(f.root, "desktop.jsonl");
  fs.writeFileSync(item.path, event("task_started", { turn_id: "turn" }) +
    message("user", "&#x20;A&amp;B `x&amp;y`") + message("assistant", "one&amp;two", "final_answer"));
  await f.refresh();
  expect(await f.search("a&b")).toMatchObject([{ row: "prompt", excerpt: "A&B `x&amp;y`" }]);
  expect(await f.search("one&amp;two")).toMatchObject([{ row: "answer" }]);
});

test("conversation index starts in recency order, reuses pages on restart and purges inactive, temporary and archived tasks", async () => {
  const f = fixture();
  const readRemoteHistoryPage = vi.fn(async (id: string) => ({
    turns: [{ turnId: id+"-turn", status: "completed" as const, items: [], finalResponse: id+"-answer" }],
  }));
  const older = f.add("older", 25);
  const now = f.add("new");
  const closed = f.add("closed");
  closed.task.status = "closed";
  const inactive = f.add("inactive", 31);
  for (const item of [older, now, closed, inactive, f.add("sess_tmp_123")]) item.runtime = { readRemoteHistoryPage };
  await vi.waitFor(() => expect(readRemoteHistoryPage).toHaveBeenCalledTimes(2));
  expect(readRemoteHistoryPage.mock.calls.map(([id]) => id)).toEqual(["new", "older"]);
  f.restart();
  await f.refresh();
  expect(readRemoteHistoryPage).toHaveBeenCalledTimes(2);
  expect(await f.search("answer")).toHaveLength(2);
  older.task.updatedAt = inactive.task.updatedAt;
  now.task.status = "closed";
  expect(await f.search("answer")).toEqual([]);
  await f.refresh();
  const db = new Database(f.file, { readonly: true });
  try {
    expect(db.prepare("SELECT task FROM tasks").all()).toEqual([]);
    expect(db.prepare("SELECT task FROM placements").all()).toEqual([]);
    expect(db.prepare("SELECT id FROM messages").all()).toEqual([]);
  } finally { db.close(); }
  inactive.task.updatedAt = new Date().toISOString();
  await f.refresh();
  expect(await f.search("answer")).toMatchObject([{ turn: "inactive-turn" }]);
});

test("conversation index shares fork text until its last active branch is removed", async () => {
  const f = fixture(), parent = f.add("parent"), fork = f.add("fork");
  parent.path = fork.path = path.join(f.root, "shared.jsonl");
  fs.writeFileSync(parent.path, event("task_started",{turn_id:"shared"}) + message("user","shared text").trimEnd());
  await f.refresh();
  const db = new Database(f.file, {readonly:true});
  try {
    expect(await f.search("shared")).toHaveLength(2);
    expect(db.prepare("SELECT count(*) FROM messages").pluck().get()).toBe(1);
    parent.task.status = "closed";
    await f.refresh();
    expect(await f.search("shared")).toHaveLength(1);
    fork.task.status = "closed";
    await f.refresh();
    expect(db.prepare("SELECT count(*) FROM messages").pluck().get()).toBe(0);
  } finally { db.close(); }
});

test("conversation index reads complete lines incrementally, deduplicates final text and follows rollbacks", async () => {
  const f = fixture(), entry = f.add("native");
  const file = entry.path = path.join(f.root, "rollout.jsonl");
  fs.writeFileSync(file, event("task_started", { turn_id: "one" }) + message("user", "<environment_context>hidden") +
    message("user", "100%_搜索 Needle") + event("user_message", { message: "100%_搜索 Needle" }) +
    message("assistant", "hidden", "commentary") + message("assistant", "搜索 needle", "final_answer") +
    event("task_complete", { turn_id: "one", last_agent_message: "搜索 needle" }) +
    event("task_started", { turn_id: "two" }) + '{"type":');
  await f.refresh();
  expect(await f.search("needle")).toHaveLength(2);
  expect(await f.search("hidden")).toEqual([]);
  expect(await f.search("%_")).toHaveLength(1);
  fs.appendFileSync(file, '"event_msg","payload":{"type":"user_message","message":"再次搜索"}}\n');
  await f.refresh();
  expect(await f.search("搜索")).toMatchObject([{turn:"two"},{turn:"one"},{turn:"one"}]);
  fs.appendFileSync(file, event("thread_rolled_back", { num_turns: 1 }));
  await f.refresh();
  expect(await f.search("搜索")).toHaveLength(2);
});

test.skipIf(!zlib.zstdCompressSync)("conversation index reads compressed rollouts and prefers current local snapshots for shared turns", async () => {
  const f = fixture(), entry = f.add("local");
  entry.external = false;
  entry.path = path.join(f.root, "test.jsonl");
  fs.writeFileSync(entry.path+".zst", zlib.zstdCompressSync(Buffer.from(event("task_started", {turn_id:"old"}) +
    message("user", "historical") + event("task_started", {turn_id:"shared"}) + message("user", "duplicate"))));
  f.store.createSession({localSessionId:"local",contextKey:"test",agentName:"test",cwd:f.root,status:"ready"});
  f.store.saveTurnSnapshot("shared","local",{status:"completed",prompt:"duplicate",finalResponse:"original"});
  f.store.saveTurnParent("shared","local");
  entry.task.lastTurnId = "shared";
  await f.refresh();
  expect(await f.search("historical")).toHaveLength(1);
  expect(await f.search("duplicate")).toHaveLength(1);
  f.store.saveTurnSnapshot("shared","local",{status:"completed",prompt:"revised"});
  await f.refresh();
  expect(await f.search("duplicate")).toEqual([]);
  expect(await f.search("revised")).toHaveLength(1);
});
