import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { AgentCommandRunner, AgentCommandSpec } from "../../src/cli/AgentPrerequisites.js";
import { appConfigSchema } from "../../src/config/schema.js";
import { CardRenderer } from "../../src/feishu/CardRenderer.js";
import type { FeishuOutbound } from "../../src/feishu/types.js";
import { createAgentRuntimeRegistry } from "../../src/runtime/createAgentRuntimeRegistry.js";
import { startupAgents, StartupNotifier } from "../../src/startup/StartupNotifier.js";
import { StateStore } from "../../src/state/StateStore.js";

const directories: string[] = [];
const stores: StateStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

function createStore(): StateStore {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-startup-"));
  directories.push(directory);
  const store = new StateStore(path.join(directory, "state.sqlite"));
  stores.push(store);
  return store;
}

function createOutbound(
  sendInteractiveCard: FeishuOutbound["sendInteractiveCard"],
  replyInteractiveCard?: FeishuOutbound["replyInteractiveCard"],
): FeishuOutbound {
  return {
    sendText: vi.fn(async () => "text"),
    sendMarkdown: vi.fn(async () => "markdown"),
    sendInteractiveCard,
    ...(replyInteractiveCard ? { replyInteractiveCard } : {}),
    updateInteractiveCard: vi.fn(async () => undefined),
  };
}

function markActive(
  store: StateStore,
  contextKey: string,
  chatType: "p2p" | "group" = "p2p",
  activeAt = "2026-07-15T05:44:00.000Z",
): void {
  store.recordChatContext(contextKey, chatType);
  store.markChatActive(contextKey, new Date(activeAt));
}

const options = {
  agentBotVersion: "1.2.3",
  defaultAgentTitle: "Codex",
  defaultUserOpenId: "ou_initializer",
};

describe("StartupNotifier", () => {
  test("defers version checks and bounds both attempts if a CLI never closes its output streams", async () => {
    const config = appConfigSchema.parse({ feishu: {}, agents: {
      traex: { kind: "app-server", title: "TraeX", command: "traex", args: ["app-server"] },
    } });
    const registry = createAgentRuntimeRegistry(config, pino({ level: "silent" }));
    vi.useFakeTimers();
    try {
      const run = vi.fn(() => new Promise<never>(() => {}));
      const agents = startupAgents(config.agents, registry, run);
      expect(Object.keys(agents)).toEqual(["traex"]);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(run).not.toHaveBeenCalled();
      const logger = { warn: vi.fn() };
      const resolved = vi.fn();
      const version = agents.traex!.readVersion!(logger);
      void version.then(resolved);
      expect(run).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1_999);
      expect(resolved).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(run).toHaveBeenCalledTimes(2);
      expect(resolved).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(resolved).toHaveBeenCalledOnce();
      await expect(version).resolves.toBeUndefined();
      expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
        { agentName: "traex", attempts: 2, reason: "timeout" },
        "Unable to read startup agent version.",
      );
    } finally {
      vi.useRealTimers();
      registry.close();
    }
  });

  test("shares version lookups across startup notifications and logs an isolated failure", async () => {
    const store = createStore();
    markActive(store, "chat_id:c1");
    markActive(store, "chat_id:c2");
    const config = appConfigSchema.parse({ feishu: {}, agents: {
      work: { kind: "app-server", title: "Codex", command: "/opt/bin/codex", args: ["app-server"], env: { CODEX_HOME: os.tmpdir() } },
      traex: { kind: "app-server", title: "TraeX", command: "traex", args: ["app-server", "--disable", "feature"] },
      other: { kind: "acp", title: "Other", command: "other" },
    } });
    const registry = createAgentRuntimeRegistry(config, pino({ level: "silent" }));
    const run = vi.fn(async ({ command }: AgentCommandSpec) => {
      if (command === "traex") throw new Error("not installed");
      return { status: 0, stdout: "codex-cli 0.177.3", stderr: "" };
    });
    const send = vi.fn(async (_key: string, _card: Record<string, unknown>) => "om_startup");
    try {
      const agents = startupAgents(config.agents, registry, run);
      const logger = { warn: vi.fn() };
      const notifier = new StartupNotifier(store, createOutbound(send), new CardRenderer(), logger, {
        ...options, agents,
      });
      expect(run).not.toHaveBeenCalled();
      await notifier.notify(new Date(), "restart");
      expect(run.mock.calls.map(([spec]) => [spec.command, spec.args])).toEqual([
        ["/opt/bin/codex", ["--version"]], ["traex", ["--version"]], ["traex", ["--version"]],
      ]);
      expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
        { agentName: "traex", attempts: 2, reason: "command_failed", error: "not installed" },
        "Unable to read startup agent version.",
      );
      expect(send).toHaveBeenCalledTimes(2);
      for (const [, card] of send.mock.calls) {
        const text = JSON.stringify(card);
        expect(text).toContain("**Codex**：`0.177.3`");
        expect(text).toContain("**TraeX**：未获取");
        expect(text).not.toContain("Other");
      }
      registry.forAgent("traex").getProcessInfo = () => ({ pid: 42, version: "0.222.0-alpha.5" });
      run.mockClear();
      expect(await agents.traex?.readVersion?.(logger)).toBe("0.222.0-alpha.5");
      expect(run).not.toHaveBeenCalled();
    } finally {
      registry.close();
    }
  });

  test("uses the running version at notification time and retries a transient local probe", async () => {
    const config = appConfigSchema.parse({ feishu: {}, agents: {
      codex: { kind: "app-server", title: "Codex", command: "codex", args: ["app-server"] },
      traex: { kind: "app-server", title: "TraeX", command: "traex", args: ["app-server"] },
    } });
    const registry = createAgentRuntimeRegistry(config, pino({ level: "silent" }));
    try {
      const run = vi.fn<AgentCommandRunner>()
        .mockResolvedValueOnce({ status: null, stdout: "", stderr: "", error: "temporary spawn failure" })
        .mockResolvedValueOnce({ status: 0, stdout: "traecli 0.222.0-alpha.5", stderr: "" });
      const agents = startupAgents(config.agents, registry, run);
      registry.forAgent("codex").getProcessInfo = () => ({ pid: 42, version: "0.177.3" });
      const send = vi.fn<FeishuOutbound["sendInteractiveCard"]>().mockResolvedValue("om_startup");
      const logger = { warn: vi.fn() };
      const notifier = new StartupNotifier(createStore(), createOutbound(send), new CardRenderer(), logger, { ...options, agents });
      await notifier.notify(new Date(), "restart");
      expect(run.mock.calls.map(([spec]) => [spec.command, spec.args])).toEqual([
        ["traex", ["--version"]], ["traex", ["--version"]],
      ]);
      expect(logger.warn).not.toHaveBeenCalled();
      const text = JSON.stringify(send.mock.lastCall?.[1]);
      expect(text).toContain("**Codex**：`0.177.3`");
      expect(text).toContain("**TraeX**：`0.222.0-alpha.5`");
    } finally {
      registry.close();
    }
  });

  test("sends startup cards to every private chat, recent groups, and all safe-restart groups", async () => {
    const store = createStore();
    store.getOrCreateUserContext("chat_id:private", "codex");
    store.getOrCreateUserContext("chat_id:recent-group", "codex");
    store.getOrCreateUserContext("chat_id:boundary-group", "codex");
    store.getOrCreateUserContext("chat_id:stale-group", "codex");
    store.getOrCreateUserContext("chat_id:scheduled-group", "codex");
    store.getOrCreateUserContext("chat_id:topic-parent", "codex");
    store.getOrCreateUserContext("chat_id:group:thread_id:topic", "codex");
    store.getOrCreateUserContext("console:local", "codex");
    store.recordChatContext("chat_id:private", "p2p");
    markActive(store, "chat_id:recent-group", "group", "2026-07-15T05:44:59.000Z");
    markActive(store, "chat_id:boundary-group", "group", "2026-07-15T05:44:00.000Z");
    markActive(store, "chat_id:stale-group", "group", "2026-07-15T05:43:59.999Z");
    markActive(store, "chat_id:scheduled-group", "group", "2026-07-15T05:00:00.000Z");
    markActive(store, "chat_id:topic-parent", "group", "2026-07-15T05:44:59.000Z");
    markActive(store, "chat_id:group:thread_id:topic", "group", "2026-07-15T05:44:59.000Z");
    store.createSession({
      localSessionId: "sess_1",
      contextKey: "chat_id:private",
      agentName: "codex",
      cwd: "D:\\dev\\session-project",
      status: "running",
    });
    store.updateRuntimeSession("sess_1", {
      runtimeKind: "codex",
      remoteSessionId: "thread_1",
      title: "Current task title",
      model: "gpt-test",
      reasoningEffort: "high",
      permissionMode: "confirm",
      lastTurnStatus: "running",
    });
    store.setCurrentSession("chat_id:private", "sess_1");
    const sendInteractiveCard = vi.fn(async (_contextKey: string, _card: Record<string, unknown>) => "om_startup");
    const replyInteractiveCard = vi.fn(async () => "om_topic_startup");
    const logger = { warn: vi.fn() };
    const notifier = new StartupNotifier(
      store,
      createOutbound(sendInteractiveCard, replyInteractiveCard),
      new CardRenderer(),
      logger,
      options,
    );

    await notifier.notify(
      new Date("2026-07-15T05:45:00.000Z"),
      "用户执行 /restart 命令",
      [
        { contextKey: "chat_id:scheduled-group" },
        {
          contextKey: "chat_id:topic-parent:thread_id:topic",
          replyMessageId: "om_topic_request",
        },
      ],
    );

    expect(sendInteractiveCard).toHaveBeenCalledTimes(4);
    expect(sendInteractiveCard).toHaveBeenCalledWith("chat_id:private", expect.any(Object));
    expect(sendInteractiveCard).toHaveBeenCalledWith("chat_id:recent-group", expect.any(Object));
    expect(sendInteractiveCard).toHaveBeenCalledWith("chat_id:boundary-group", expect.any(Object));
    expect(sendInteractiveCard).not.toHaveBeenCalledWith("chat_id:stale-group", expect.any(Object));
    expect(sendInteractiveCard).toHaveBeenCalledWith("chat_id:scheduled-group", expect.any(Object));
    expect(sendInteractiveCard).not.toHaveBeenCalledWith("chat_id:topic-parent", expect.any(Object));
    expect(sendInteractiveCard).not.toHaveBeenCalledWith(
      "chat_id:topic-parent:thread_id:topic",
      expect.any(Object),
    );
    expect(replyInteractiveCard).toHaveBeenCalledOnce();
    expect(replyInteractiveCard).toHaveBeenCalledWith(
      "chat_id:topic-parent:thread_id:topic",
      { messageId: "om_topic_request", replyInThread: true },
      expect.any(Object),
    );
    expect(sendInteractiveCard).not.toHaveBeenCalledWith("chat_id:group:thread_id:topic", expect.any(Object));
    const privateCard = sendInteractiveCard.mock.calls.find(([contextKey]) => contextKey === "chat_id:private")?.[1];
    expect(privateCard).toMatchObject({
      schema: "2.0",
      header: { template: "green" },
      body: { elements: expect.any(Array) },
    });
    expect(JSON.stringify(privateCard)).not.toContain("thread_1");
    expect(JSON.stringify(privateCard)).not.toContain("sess_1");
    expect(JSON.stringify(privateCard)).toContain("Current task title");
    expect(JSON.stringify(privateCard)).toContain("1.2.3");
    expect(JSON.stringify(privateCard)).toContain("gpt-test");
    expect(JSON.stringify(privateCard)).toContain("high");
    expect(JSON.stringify(privateCard)).toContain("执行前确认");
    expect(JSON.stringify(privateCard)).toContain("用户执行 /restart 命令");
    expect(JSON.stringify(privateCard)).toContain("D:\\\\dev\\\\session-project");
    expect(JSON.stringify(privateCard)).not.toContain("未指定项目");
  });

  test("opens each recipient's Workspace using the local task, bound project or home", async () => {
    const store = createStore();
    const chat = "chat_id:private";
    const topic = chat + ":thread_id:topic";
    const group = "chat_id:group";
    for (const key of [chat, topic, group]) store.getOrCreateUserContext(key, "codex");
    markActive(store, chat);
    markActive(store, group, "group");
    store.setBoundProjectCwd(chat, "/parent");
    store.createSession({
      localSessionId: "local_task", contextKey: topic, agentName: "codex", cwd: "/topic", status: "running",
    });
    store.updateRuntimeSession("local_task", { runtimeKind: "codex", remoteSessionId: "remote_thread" });
    store.setCurrentSession(topic, "local_task");
    const send = vi.fn(async (_key: string, _card: Record<string, unknown>) => "om_startup");
    const reply = vi.fn(async (_key: string, _target: unknown, _card: Record<string, unknown>) => "om_reply");
    const notifier = new StartupNotifier(store, createOutbound(send, reply), new CardRenderer(), { warn: vi.fn() }, {
      ...options,
      workspaceUrl: (cwd, id) => `https://example.test/${cwd ? path.basename(cwd) : "home"}${id ? "?task=" + id : ""}`,
    });

    await notifier.notify(new Date("2026-07-15T05:45:00.000Z"), "restart", [
      { contextKey: topic, replyMessageId: "om_topic" },
    ]);

    const privateCard = send.mock.calls.find(([key]) => key === chat)?.[1];
    const groupCard = send.mock.calls.find(([key]) => key === group)?.[1];
    expect(JSON.stringify(privateCard)).toContain("[Workspace](https://example.test/parent)");
    expect(JSON.stringify(groupCard)).toContain("[Workspace](https://example.test/home)");
    expect(JSON.stringify(reply.mock.calls[0]?.[2])).toContain("[Workspace](https://example.test/topic?task=local_task)");
  });

  test("keeps a parent-group startup card when the parent also requested the restart", async () => {
    const store = createStore();
    markActive(store, "chat_id:parent", "group", "2026-07-15T05:44:59.000Z");
    store.getOrCreateUserContext("chat_id:parent", "codex");
    store.getOrCreateUserContext("chat_id:parent:thread_id:topic", "codex");
    const sendInteractiveCard = vi.fn(async () => "om_group_startup");
    const replyInteractiveCard = vi.fn(async () => "om_topic_startup");
    const notifier = new StartupNotifier(
      store,
      createOutbound(sendInteractiveCard, replyInteractiveCard),
      new CardRenderer(),
      { warn: vi.fn() },
      options,
    );

    await notifier.notify(
      new Date("2026-07-15T05:45:00.000Z"),
      "two requesters",
      [
        { contextKey: "chat_id:parent" },
        {
          contextKey: "chat_id:parent:thread_id:topic",
          replyMessageId: "om_topic_request",
        },
      ],
    );

    expect(sendInteractiveCard).toHaveBeenCalledOnce();
    expect(sendInteractiveCard).toHaveBeenCalledWith("chat_id:parent", expect.any(Object));
    expect(replyInteractiveCard).toHaveBeenCalledOnce();
  });

  test("replies in a private-chat thread that requested the restart", async () => {
    const store = createStore();
    store.getOrCreateUserContext("chat_id:private", "codex");
    store.getOrCreateUserContext("chat_id:private:thread_id:topic", "codex");
    store.recordChatContext("chat_id:private", "p2p");
    const sendInteractiveCard = vi.fn(async () => "om_private_startup");
    const replyInteractiveCard = vi.fn(async () => "om_topic_startup");
    const notifier = new StartupNotifier(
      store,
      createOutbound(sendInteractiveCard, replyInteractiveCard),
      new CardRenderer(),
      { warn: vi.fn() },
      options,
    );

    await notifier.notify(
      new Date("2026-07-15T05:45:00.000Z"),
      "private topic restart",
      [{
        contextKey: "chat_id:private:thread_id:topic",
        replyMessageId: "om_topic_request",
      }],
    );

    expect(sendInteractiveCard).toHaveBeenCalledOnce();
    expect(sendInteractiveCard).toHaveBeenCalledWith("chat_id:private", expect.any(Object));
    expect(replyInteractiveCard).toHaveBeenCalledOnce();
    expect(replyInteractiveCard).toHaveBeenCalledWith(
      "chat_id:private:thread_id:topic",
      { messageId: "om_topic_request", replyInThread: true },
      expect.any(Object),
    );
  });

  test("renders a current projectless task from the session workspace instead of the global default", async () => {
    const store = createStore();
    store.getOrCreateUserContext("chat_id:c1", "codex");
    markActive(store, "chat_id:c1");
    store.createSession({
      localSessionId: "sess_1",
      contextKey: "chat_id:c1",
      agentName: "codex",
      cwd: "C:\\Users\\Admin\\Documents\\Codex\\2026-07-24\\new-chat",
      status: "ready",
    });
    store.setCurrentSession("chat_id:c1", "sess_1");
    const sendInteractiveCard = vi.fn(async (_contextKey: string, _card: Record<string, unknown>) => "om_startup");
    const notifier = new StartupNotifier(
      store,
      createOutbound(sendInteractiveCard),
      new CardRenderer(),
      { warn: vi.fn() },
      options,
    );

    await notifier.notify(new Date("2026-07-15T05:45:00.000Z"), "Supervisor 启动");

    const serialized = JSON.stringify(sendInteractiveCard.mock.calls[0]?.[1]);
    expect(serialized).toContain("未指定项目");
    expect(serialized).toContain("未命名任务");
    expect(serialized).not.toContain("sess_1");
    expect(serialized).not.toContain("D:\\\\dev\\\\agent-bot");
  });

  test("continues startup delivery when legacy metadata hydration fails", async () => {
    const store = createStore();
    store.getOrCreateUserContext("chat_id:c1", "codex");
    markActive(store, "chat_id:c1");
    store.createSession({
      localSessionId: "sess_1",
      contextKey: "chat_id:c1",
      agentName: "codex",
      cwd: "D:\\dev\\agent-bot",
      status: "ready",
    });
    store.updateRuntimeSession("sess_1", { runtimeKind: "codex", remoteSessionId: "thread_1" });
    store.setCurrentSession("chat_id:c1", "sess_1");
    const sendInteractiveCard = vi.fn(async () => "om_startup");
    const logger = { warn: vi.fn() };
    const hydrator = { hydrate: vi.fn(async () => { throw new Error("read failed"); }) };
    const notifier = new StartupNotifier(
      store,
      createOutbound(sendInteractiveCard),
      new CardRenderer(),
      logger,
      options,
      hydrator,
    );

    await expect(notifier.notify(
      new Date("2026-07-15T05:45:00.000Z"),
      "Supervisor 启动",
    )).resolves.toBeUndefined();

    expect(sendInteractiveCard).toHaveBeenCalledOnce();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: "sess_1" }),
      "Failed to hydrate startup task metadata.",
    );
  });

  test("isolates a failed chat delivery and continues notifying other chats", async () => {
    const store = createStore();
    store.getOrCreateUserContext("chat_id:c1", "codex");
    store.getOrCreateUserContext("chat_id:c2", "codex");
    markActive(store, "chat_id:c1", "p2p");
    markActive(store, "chat_id:c2", "group");
    const sendInteractiveCard = vi.fn(async (contextKey: string, _card: Record<string, unknown>) => {
      if (contextKey === "chat_id:c1") throw new Error("delivery failed");
      return "om_startup";
    });
    const logger = { warn: vi.fn() };
    const notifier = new StartupNotifier(store, createOutbound(sendInteractiveCard), new CardRenderer(), logger, options);

    await expect(notifier.notify(
      new Date("2026-07-15T05:45:00.000Z"),
      "Supervisor 启动",
    )).resolves.toBeUndefined();

    expect(sendInteractiveCard).toHaveBeenCalledTimes(2);
    expect(sendInteractiveCard).toHaveBeenCalledWith("chat_id:c2", expect.any(Object));
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ contextKey: "chat_id:c1" }),
      "Failed to send startup status notification.",
    );
  });

  test("fails startup when every notification delivery fails", async () => {
    const store = createStore();
    store.getOrCreateUserContext("chat_id:c1", "codex");
    store.getOrCreateUserContext("chat_id:c2", "codex");
    markActive(store, "chat_id:c1", "p2p");
    markActive(store, "chat_id:c2", "group");
    const sendInteractiveCard = vi.fn(async () => { throw new Error("delivery failed"); });
    const notifier = new StartupNotifier(
      store,
      createOutbound(sendInteractiveCard),
      new CardRenderer(),
      { warn: vi.fn() },
      options,
    );

    await expect(notifier.notify(
      new Date("2026-07-15T05:45:00.000Z"),
      "Supervisor 启动",
    )).rejects.toThrow("Failed to send any startup status notification.");

    expect(sendInteractiveCard).toHaveBeenCalledTimes(2);
  });

  test("sends the first startup notification privately to the initializing user", async () => {
    const store = createStore();
    const sendInteractiveCard = vi.fn(async () => "om_startup");
    const notifier = new StartupNotifier(
      store,
      createOutbound(sendInteractiveCard),
      new CardRenderer(),
      { warn: vi.fn() },
      options,
    );

    await expect(notifier.notify(
      new Date("2026-07-15T05:45:00.000Z"),
      "首次启动",
    )).resolves.toBeUndefined();

    expect(sendInteractiveCard).toHaveBeenCalledOnce();
    expect(sendInteractiveCard).toHaveBeenCalledWith("open_id:ou_initializer", expect.any(Object));
  });

  test("allows first startup when neither a known chat nor an initializing user is available", async () => {
    const store = createStore();
    const sendInteractiveCard = vi.fn(async () => "om_startup");
    const notifier = new StartupNotifier(
      store,
      createOutbound(sendInteractiveCard),
      new CardRenderer(),
      { warn: vi.fn() },
      {
        agentBotVersion: options.agentBotVersion,
        defaultAgentTitle: options.defaultAgentTitle,
      },
    );

    await expect(notifier.notify(
      new Date("2026-07-15T05:45:00.000Z"),
      "首次启动",
    )).resolves.toBeUndefined();

    expect(sendInteractiveCard).not.toHaveBeenCalled();
  });
});
