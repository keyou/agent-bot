import { existsSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { pino } from "pino";
import { appConfigSchema } from "../../src/config/schema.js";
import { CodexProcessManager } from "../../src/codex/CodexProcessManager.js";
import { createAgentRuntimeRegistry } from "../../src/runtime/createAgentRuntimeRegistry.js";
import { blueprintArtists } from "../../src/integrations/pet/BlueprintArtist.js";
import type { AppServerClient } from "../../src/codex/CodexRuntime.js";
import { SessionUnavailable, type DrawingSession } from "../../src/pet/Atelier.js";

const cleanup: Array<() => void> = [];
afterEach(() => {
  while (cleanup.length) cleanup.pop()!();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function connection(ephemeral = true, complete = true) {
  const listeners = new Set<(method: string, params: unknown) => void>();
  const send = (method: string, params: unknown) => {
    for (const listener of listeners) listener(method, params);
  };
  let threads = 0, turns = 0;
  const request = vi.fn(async (method: string, params: { threadId?: string; cwd?: string }) => {
    if (method === "thread/start") return { thread: { id: "private-" + ++threads, ephemeral } };
    if (method === "thread/unsubscribe") return { status: "unsubscribed" };
    if (method !== "turn/start") return {};
    const id = "T" + ++turns;
    const threadId = params.threadId;
    if (complete) {
      send("item/agentMessage/delta", { threadId: "another", turnId: id, delta: "no" });
      send("item/agentMessage/delta", { threadId, turnId: "T0", delta: "old" });
      send("item/agentMessage/delta", { threadId, turnId: id, delta: "{" });
      send("item/agentMessage/delta", { threadId, turnId: id, delta: "}" });
      send("turn/completed", { threadId, turn: { id: "T0", status: "failed" } });
      send("item/completed", {
        threadId,
        turnId: id,
        item: { type: "agentMessage", text: "answer " + id, phase: "final_answer" },
      });
      send("turn/completed", { threadId, turn: { id, status: "completed" } });
    }
    return { turn: { id } };
  });
  const client: AppServerClient = {
    request: request as AppServerClient["request"],
    notify: vi.fn(),
    registerRequestHandler: vi.fn(),
    onNotification(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const config = appConfigSchema.parse({
    feishu: {},
    defaults: { agent: "b" },
    agents: {
      a: {
        kind: "app-server",
        title: "Alpha",
        command: "a",
        defaults: { model: "one", modelProvider: "cloud" },
      },
      acp: { kind: "acp", title: "ACP", command: "other" },
      b: { kind: "app-server", title: "Beta", command: "b" },
    },
  });
  const logger = pino({ level: "silent" });
  const connect = vi.spyOn(CodexProcessManager.prototype, "getClient").mockResolvedValue(client);
  const release = vi.spyOn(CodexProcessManager.prototype, "release");
  const close = vi.spyOn(CodexProcessManager.prototype, "close");
  const runtimes = createAgentRuntimeRegistry(config, logger);
  cleanup.push(() => runtimes.close());
  const runtime = runtimes.forAgent("a");
  const artists = blueprintArtists(config, logger, runtimes);
  return { connect, close, release, runtime, artists, request, send, listeners };
}

const draw = (session: DrawingSession, prompt = "draw") => session.draw(prompt, new AbortController().signal, vi.fn());

test("按所选 Agent 复用运行中的 App Server，每件作品独占一个只读临时对话，三轮后仅退订该对话", async () => {
  const { connect, close, release, runtime, artists, request, listeners } = connection();
  const list = vi.spyOn(runtime, "listModels").mockResolvedValue([{ id: "two", supportedReasoningEfforts: [] }]);
  expect(artists.map((a) => a.id)).toEqual(["b", "a"]);
  expect(await artists[1].models()).toMatchObject([{ id: "two" }]);
  expect(list).toHaveBeenCalledWith("cloud", "one");
  expect(connect).not.toHaveBeenCalled();
  // A user's task already owns this Agent's connection.
  await runtime.createSession({
    agentName: "a", localSessionId: "chat", cwd: process.cwd(), permissionMode: "auto", reasoningEffort: "medium",
  });
  const event = vi.fn();
  runtime.onEvent(event);
  const session = artists[1].open("two");
  const progress = vi.fn();
  try {
    expect(await session.draw("draw", new AbortController().signal, progress)).toBe("answer T1");
    expect(await draw(session, "fix 1")).toBe("answer T2");
    expect(await draw(session, "fix 2")).toBe("answer T3");
    expect(progress.mock.calls).toEqual([["{"], ["{}"]]);
    expect(connect.mock.instances[1]).toBe(connect.mock.instances[0]);
    expect(connect).toHaveBeenCalledTimes(2);
    expect(request.mock.calls.map(([method]) => method)).toEqual([
      "thread/start", "thread/start", "turn/start", "turn/start", "turn/start",
    ]);
    expect(request.mock.calls[1][1]).toMatchObject({
      ephemeral: true, model: "two", modelProvider: "cloud", sandbox: "read-only", approvalPolicy: "never",
      config: { web_search: "disabled" },
    });
    const cwd = request.mock.calls[1][1].cwd!;
    expect(existsSync(cwd)).toBe(true);
    for (const [, params] of request.mock.calls.slice(2)) {
      expect(params).toMatchObject({
        threadId: "private-2", cwd, sandboxPolicy: { type: "readOnly", networkAccess: false },
      });
    }
  } finally {
    await session.close();
  }
  expect(existsSync(request.mock.calls[1][1].cwd!)).toBe(false);
  expect(request.mock.calls.at(-1)?.slice(0, 2)).toEqual(["thread/unsubscribe", { threadId: "private-2" }]);
  expect(runtime.getSession("chat")?.remoteSessionId).toBe("private-1");
  expect(event).not.toHaveBeenCalled();
  expect(listeners.size).toBe(1);
  expect(release).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  const next = artists[1].open();
  try {
    expect(await draw(next)).toBe("answer T4");
    expect(request.mock.calls.at(-1)?.[1]).toMatchObject({ threadId: "private-3" });
  } finally {
    await next.close();
  }
});

test("没有临时对话确认时仅退订，不向持久会话发送图纸需求", async () => {
  const { artists, request } = connection(false);
  const session = artists[1].open();
  try {
    await expect(draw(session)).rejects.toThrow(SessionUnavailable);
    expect(request.mock.calls.map(([method]) => method)).toEqual(["thread/start", "thread/unsubscribe"]);
  } finally {
    await session.close();
  }
});

test("超时只停止当前轮，确认结束后继续原临时对话，不接收迟到的旧回复", async () => {
  const { artists, request, send, listeners } = connection(true, false);
  const session = artists[1].open();
  const controller = new AbortController();
  const flush = () => new Promise<void>(resolve => setImmediate(resolve));
  const finish = (id: string, status: string) =>
    send("turn/completed", { threadId: "private-1", turn: { id, status } });
  try {
    const reply = session.draw("draw", controller.signal, vi.fn());
    await flush();
    controller.abort();
    const ready = vi.fn();
    const idle = session.waitForIdle().then(ready);
    await flush();
    expect(request.mock.calls.at(-1)?.slice(0, 2)).toEqual(["turn/interrupt", { threadId: "private-1", turnId: "T1" }]);
    expect(ready).not.toHaveBeenCalled();
    finish("T1", "interrupted");
    await expect(reply).rejects.toThrow("临时任务执行失败");
    await idle;
    const reply2 = draw(session, "fix");
    await flush();
    send("item/agentMessage/delta", { threadId: "private-1", turnId: "T1", delta: "old" });
    finish("T1", "completed");
    send("item/agentMessage/delta", { threadId: "private-1", turnId: "T2", delta: "new" });
    finish("T2", "completed");
    expect(await reply2).toBe("new");
    expect(request.mock.calls.map(([method]) => method)).toEqual(["thread/start", "turn/start", "turn/interrupt", "turn/start"]);
    expect(listeners.size).toBe(1);
  } finally {
    await session.close();
  }
});

test("临时对话关闭时退出等待，不重启共享进程", async () => {
  const { artists, request, send, close, release } = connection(true, false);
  const session = artists[1].open();
  const reply = draw(session);
  await new Promise<void>(resolve => setImmediate(resolve));
  send("thread/closed", { threadId: "private-1" });
  await expect(reply).rejects.toThrow(SessionUnavailable);
  await session.close();
  expect(request.mock.calls.map(([method]) => method)).toEqual(["thread/start", "turn/start"]);
  expect(release).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});

test("未确认中断时不在同一对话内叠加新轮次，仍清理自己的订阅", async () => {
  vi.useFakeTimers();
  const { artists, request, listeners } = connection(true, false);
  const session = artists[1].open();
  const controller = new AbortController();
  const result = session.draw("draw", controller.signal, vi.fn());
  await vi.advanceTimersByTimeAsync(0);
  controller.abort();
  const check = expect(result).rejects.toThrow(SessionUnavailable);
  const idle = expect(session.waitForIdle()).rejects.toThrow(SessionUnavailable);
  await vi.advanceTimersByTimeAsync(10_000);
  await Promise.all([check, idle]);
  await session.close();
  expect(request.mock.calls.map(([method]) => method)).toEqual([
    "thread/start", "turn/start", "turn/interrupt", "thread/unsubscribe",
  ]);
  expect(listeners.size).toBe(1);
});

test("用户释放共享进程时，工坊不重连或恢复丢失的对话", async () => {
  const { runtime, artists, connect, release, request } = connection(true, false);
  const session = artists[1].open();
  const result = session.draw("draw", new AbortController().signal, vi.fn());
  await new Promise<void>(resolve => setImmediate(resolve));
  const check = expect(result).rejects.toThrow(SessionUnavailable);
  expect((await runtime.release!()).status).toBe("busy");
  await runtime.release!({ force: true });
  await check;
  await session.close();
  expect(release).toHaveBeenCalledOnce();
  expect(connect).toHaveBeenCalledOnce();
  expect(request.mock.calls.map(([method]) => method)).toEqual(["thread/start", "turn/start"]);
});
