import { expect, test, vi } from "vitest";
import { drawBlueprint } from "../../src/integrations/pet/BlueprintArtist.js";
import type { AppServerClient } from "../../src/codex/CodexRuntime.js";

function connection(ephemeral: boolean, complete = true) {
  let send: (method: string, params: unknown) => void;
  const remove = vi.fn();
  const request = vi.fn(async (method: string) => {
    if (method === "thread/start") return { thread: { id: "private", ephemeral } };
    if (complete) {
      send("item/agentMessage/delta", { threadId: "another", turnId: "T", delta: "no" });
      send("item/agentMessage/delta", { threadId: "private", turnId: "T", delta: "{" });
      send("item/agentMessage/delta", { threadId: "private", turnId: "T", delta: "}" });
      send("turn/completed", { threadId: "private", turn: { id: "old", status: "failed" } });
      send("item/completed", {
        threadId: "private",
        turnId: "T",
        item: { type: "agentMessage", text: "answer", phase: "final_answer" },
      });
      send("turn/completed", { threadId: "private", turn: { id: "T", status: "completed" } });
    }
    return { turn: { id: "T" } };
  });
  const client: AppServerClient = {
    request: request as AppServerClient["request"],
    notify: vi.fn(),
    registerRequestHandler: vi.fn(),
    onNotification(listener) {
      send = listener;
      return remove;
    },
  };
  return { request, client, remove };
}
test("没有临时任务确认时不向持久会话发送图纸需求", async () => {
  const { client, request } = connection(false);
  await expect(
    drawBlueprint(client, "empty", {}, "draw", new AbortController().signal, vi.fn()),
  ).rejects.toThrow();
  expect(request).toHaveBeenCalledOnce();
});
test("只读取本次临时任务的最终答复，兼容先通知后应答，退出移除监听", async () => {
  const { client, request, remove } = connection(true);
  const progress = vi.fn();
  expect(
    await drawBlueprint(client, "empty", { model: "art" }, "draw", new AbortController().signal, progress),
  ).toBe("answer");
  expect(progress.mock.calls).toEqual([["{"], ["{}"]]);
  expect(remove).toHaveBeenCalledOnce();
  expect(request).toHaveBeenCalledWith(
    "thread/start",
    expect.objectContaining({
      ephemeral: true,
      model: "art",
      cwd: "empty",
      sandbox: "read-only",
      approvalPolicy: "never",
    }),
  );
  expect(request).toHaveBeenCalledWith(
    "turn/start",
    expect.objectContaining({
      threadId: "private",
      sandboxPolicy: { type: "readOnly", networkAccess: false },
    }),
  );
});
test("关闭功能或超时时终止等待并解绑", async () => {
  const { client, remove } = connection(true, false);
  const controller = new AbortController();
  const reply = drawBlueprint(client, "empty", {}, "draw", controller.signal, vi.fn());
  await Promise.resolve();
  controller.abort();
  await expect(reply).rejects.toThrow();
  expect(remove).toHaveBeenCalledOnce();
});
