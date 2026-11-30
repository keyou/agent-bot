import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, test } from "vitest";
import { StateStore } from "../../src/state/StateStore.js";

const cleanups: Array<() => void> = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });

function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-inbound-"));
  cleanups.push(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, "state.sqlite");
  const store = new StateStore(file);
  cleanups.push(() => store.close());
  return { file, store };
}

describe("InboundMessageStore", () => {
  test("atomically persists original routing and attachments before deduplication survives reopen", () => {
    const { file, store } = fixture();
    const message = {
      messageId: "om_pending", contextKey: "chat_id:c:thread_id:t", text: "inspect", userId: "ou_owner",
      replyInThread: true, threadId: "t", rootMessageId: "root", parentMessageId: "parent",
      images: [{ imageKey: "img_original" }], files: [{ fileKey: "file", fileName: "report.md" }],
    } as const;
    const input = { ...message, images: [...message.images], files: [...message.files] };
    expect(store.inboundMessages.claim(input, "session", 3)).toBe(true);
    expect(store.inboundMessages.claim(input)).toBe(false);
    store.close();
    const reopened = new StateStore(file);
    cleanups.push(() => reopened.close());
    expect(reopened.claimInboundEvent(message.messageId, "message")).toBe(false);
    expect(reopened.inboundMessages.listPending()).toEqual([{
      message: input, localSessionId: "session", executionGeneration: 3, status: "received", createdAt: expect.any(String),
    }]);
    reopened.inboundMessages.beginDispatch(message.messageId);
    expect(reopened.inboundMessages.listPending()[0]?.status).toBe("dispatching");
    reopened.inboundMessages.finish(message.messageId);
    expect(reopened.inboundMessages.listPending()).toEqual([]);
    expect(reopened.inboundMessages.claim(input)).toBe(false);
    const inspection = new Database(file, { readonly: true });
    try {
      expect(inspection.prepare("SELECT status, message_json FROM inbound_messages").get())
        .toEqual({ status: "handled", message_json: null });
    } finally { inspection.close(); }
  });

  test("does not consume the receipt if the message body cannot be persisted", () => {
    const { file, store } = fixture();
    const db = new Database(file);
    try {
      db.exec("CREATE TRIGGER reject_inbound BEFORE INSERT ON inbound_messages BEGIN SELECT RAISE(ABORT, 'disk write failed'); END");
      expect(() => store.inboundMessages.claim({ messageId: "m", contextKey: "chat", text: "work" })).toThrow("disk write failed");
      expect(db.prepare("SELECT count(*) AS n FROM inbound_event_receipts WHERE event_id = 'm'").get()).toEqual({ n: 0 });
    } finally { db.close(); }
  });

  test("upgrades legacy receipts without replaying their already-consumed messages", () => {
    const { file, store } = fixture();
    store.close();
    const old = new Database(file);
    old.exec("DROP TABLE inbound_messages; INSERT INTO inbound_event_receipts VALUES ('old', 'message', '2026-11-01')");
    old.close();
    const upgraded = new StateStore(file);
    cleanups.push(() => upgraded.close());
    expect(upgraded.inboundMessages.claim({ messageId: "old", contextKey: "chat", text: "old work" })).toBe(false);
    expect(upgraded.inboundMessages.listPending()).toEqual([]);
    expect(upgraded.inboundMessages.claim({ messageId: "new", contextKey: "chat", text: "new work" })).toBe(true);
  });

  test("detects later messages only in the same conversation, even after their bodies are cleared", () => {
    const { store } = fixture();
    store.inboundMessages.claim({ messageId: "first", contextKey: "one", text: "old" });
    store.inboundMessages.claim({ messageId: "other", contextKey: "two", text: "other" });
    expect(store.inboundMessages.hasNewerMessage("first", "one")).toBe(false);
    store.inboundMessages.claim({ messageId: "next", contextKey: "one", text: "new" });
    store.inboundMessages.finish("next");
    expect(store.inboundMessages.hasNewerMessage("first", "one")).toBe(true);
  });

  test("treats later instructions for a shared task in another chat as a new boundary", () => {
    const { store } = fixture();
    store.inboundMessages.claim({ messageId: "first", contextKey: "one", text: "old" }, "shared");
    store.inboundMessages.claim({ messageId: "other", contextKey: "two", text: "new" }, "shared");
    expect(store.inboundMessages.hasNewerMessage("first", "one")).toBe(false);
    expect(store.inboundMessages.hasNewerMessage("first", "one", "shared")).toBe(true);
  });

  test.each(["binding", "queue", "attempt"])("recognizes %s work instead of replaying the message", (kind) => {
    const { store } = fixture();
    expect(store.inboundMessages.hasDurableWork("m")).toBe(false);
    if (kind === "binding") store.bindMessageToTurn("m", "session", "turn");
    if (kind === "queue") store.enqueuePrompt({ promptId: "q", localSessionId: "session", contextKey: "chat", text: "work", messageId: "m" });
    if (kind === "attempt") store.createTurnAttempt({ attemptId: "a", localSessionId: "session", contextKey: "chat", promptText: "work", messageId: "m" });
    expect(store.inboundMessages.hasDurableWork("m")).toBe(true);
  });
});
