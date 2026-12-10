import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { expect, test } from "vitest";
import { indexedRolloutStorageBytes, rolloutHistoryStorageBytes } from "../../src/codex/RolloutStorage.js";

test("adds nested fork prefixes without counting later writes to an ancestor", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-rollout-storage-"));
  try {
    const sessions = path.join(home, "sessions", "2026", "12", "09");
    const archived = path.join(home, "archived_sessions");
    fs.mkdirSync(sessions, { recursive: true });
    fs.mkdirSync(archived);
    const parent = path.join(archived, "parent.jsonl");
    const child = path.join(sessions, "child.jsonl");
    const parentPrefix = sessionMeta("parent", { thread_id: "root", end_byte_offset: 500_000 })
      + '{"type":"event_msg"}\n';
    const childRollout = sessionMeta("child", { thread_id: "parent", end_byte_offset: Buffer.byteLength(parentPrefix) });
    fs.writeFileSync(parent, parentPrefix + '{"type":"compacted"}\n');
    fs.writeFileSync(child, childRollout);
    const database = new Database(path.join(home, "state_5.sqlite"));
    try {
      database.exec("CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT)");
      const insert = database.prepare("INSERT INTO threads VALUES (?, ?)");
      insert.run("parent", parent);
      insert.run("child", child);
    } finally {
      database.close();
    }

    const expected = 500_000 + Buffer.byteLength(parentPrefix) + Buffer.byteLength(childRollout);
    expect(rolloutHistoryStorageBytes(child, "child")).toBe(expected);
    expect(indexedRolloutStorageBytes(home, "child")).toBe(expected);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("does not add source bytes to rollouts without a referenced prefix", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-rollout-legacy-"));
  const rollout = path.join(dir, "legacy.jsonl");
  try {
    expect(rolloutHistoryStorageBytes(rollout, "legacy")).toBeUndefined();
    const copiedHistory = JSON.stringify({
      type: "session_meta", payload: { id: "legacy", forked_from_id: "root" },
    }) + '\n{"type":"event_msg"}\n';
    fs.writeFileSync(rollout, copiedHistory);
    expect(rolloutHistoryStorageBytes(rollout, "legacy")).toBe(Buffer.byteLength(copiedHistory));
    const invalidOffset = sessionMeta("legacy", { thread_id: "root", end_byte_offset: -1 });
    fs.writeFileSync(rollout, invalidOffset);
    expect(rolloutHistoryStorageBytes(rollout, "legacy")).toBe(Buffer.byteLength(invalidOffset));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function sessionMeta(id: string, historyBase: { thread_id: string; end_byte_offset: number }): string {
  return JSON.stringify({
    type: "session_meta", payload: { id, history_mode: "paginated", history_base: historyBase },
  }) + "\n";
}
