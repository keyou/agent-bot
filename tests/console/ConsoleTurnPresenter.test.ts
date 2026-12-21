import { expect, test, vi } from "vitest";
import { ConsoleTurnPresenter } from "../../src/console/ConsoleTurnPresenter.js";
import type { FeishuOutbound } from "../../src/feishu/types.js";
import { StateStore } from "../../src/state/StateStore.js";

test("Console turns keep authoritative state when output fails", async () => {
  const store = new StateStore(":memory:");
  const outbound: FeishuOutbound = {
    sendText: vi.fn(async () => undefined),
    sendMarkdown: vi.fn(async () => { throw new Error("output closed"); }),
    sendInteractiveCard: vi.fn(async () => undefined),
    updateInteractiveCard: vi.fn(async () => undefined),
  };
  const presenter = new ConsoleTurnPresenter(outbound, store);
  try {
    store.createSession({ localSessionId: "task", contextKey: "console:local", agentName: "codex", cwd: process.cwd(), status: "ready" });
    presenter.registerSession("task", "console:local");
    const pending = await presenter.startPendingTurn("task", "console:local", undefined, undefined, "inspect");
    expect(store.getTurnSnapshot(pending!)).toMatchObject({ prompt: "inspect" });
    await presenter.onEvent({ type: "turn_started", sessionId: "task", turnId: "turn", startedAt: Date.now() });
    await presenter.appendSteerMessage("task", "turn", "also verify");
    await expect(presenter.onEvent({ type: "turn_completed", sessionId: "task", turnId: "turn", finalResponse: "saved result" })).rejects.toThrow("output closed");
    expect(store.getTurnSnapshot("turn")).toMatchObject({ status: "completed", prompt: "inspect", finalResponse: "saved result" });
    expect(store.getTurnSnapshot(pending!)).toBeUndefined();
  } finally { await presenter.flushAll(); store.close(); }
});
