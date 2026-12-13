import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { StateStore } from "../../src/state/StateStore.js";

const context = "chat_id:chat";
const day = 24 * 60 * 60_000;

function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-message-activity-"));
  const store = new StateStore(path.join(directory, "state.sqlite"));
  return { store, close: () => { store.close(); fs.rmSync(directory, { recursive: true, force: true }); } };
}

test("uses only recorded user messages, keeping their original timestamps across retries and queue dispatch", () => {
  const f = fixture(), { store } = f;
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const now = Date.now(), at = (days: number) => new Date(now + days * day).toISOString();
    const counts = () => store.listTaskMessageActivity(at(-7), at(0)).sort((a, b) => a.sentAt.localeCompare(b.sentAt));
    vi.setSystemTime(now - 8 * day);
    store.inboundMessages.claim({ messageId: "old", contextKey: context, text: "older message" });
    vi.setSystemTime(now - 2 * day);
    store.inboundMessages.claim({ messageId: "from-feishu", contextKey: context, text: "fresh message" });
    store.inboundMessages.claim({ messageId: "command", contextKey: context, text: "/status" }, "command-only");
    store.beginWorkspaceRequest("browser-message", "from-browser", "same-request");
    store.setTaskMetadata("clicked", "workspace-task-usage", "owner", JSON.stringify([now]));
    vi.setSystemTime(now - day);
    store.bindMessageToTurn("from-feishu", "from-feishu", "turn");
    store.bindMessageToTurn("old", "old", "old-turn");
    store.updateWorkspaceRequest("browser-message", "accepted");
    store.audit(context, "task_prompt_sent", { localSessionId: "from-browser", source: "workspace", requestId: "browser-message" });
    store.audit(context, "task_prompt_sent", { localSessionId: "scheduled", source: "workspace", promptId: "schedule_run_test" });
    store.audit(context, "queued_prompt_added", { localSessionId: "scheduled", source: "cli", promptId: "schedule_run_test" });
    store.provenance.recordSubmission({ attemptId: "retry", localSessionId: "retry", trigger: "recovery_continuation",
      settings: { agentName: "agent", permissionMode: "auto", cwd: "." } });
    vi.setSystemTime(now);
    store.inboundMessages.finish("from-feishu");
    store.bindMessageToTurn("from-feishu", "from-feishu", "retry-turn");
    store.audit(context, "task_prompt_sent", { localSessionId: "from-browser", source: "workspace", requestId: "browser-message" });
    expect(counts()).toEqual(expect.arrayContaining([
      { localSessionId: "from-feishu", sentAt: at(-2) }, { localSessionId: "from-browser", sentAt: at(-2) },
    ]));
    expect(counts()).toHaveLength(2);
  } finally { vi.useRealTimers(); f.close(); }
});
