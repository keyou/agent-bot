import fs from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { describe, expect, test, vi } from "vitest";
import type { RuntimeEvent, RuntimeExecutionSettings, RuntimeGoal } from "../../src/runtime/types.js";
import { AppServerRequestError } from "../../src/codex/AppServerConnection.js";
import { CodexRuntime, type AppServerClientProvider } from "../../src/codex/CodexRuntime.js";
import { CodexLocalActivityDetector } from "../../src/codex/CodexLocalActivityDetector.js";
import * as traePlanEntry from "../../src/codex/TraePlanEntry.js";
import * as agentHistory from "../../src/codex/AgentMessageHistory.js";
import { PROVIDER_SWITCH_EMPTY, ProviderSwitchError } from "../../src/codex/ProviderSwitch.js";
import { CardRenderer } from "../../src/feishu/CardRenderer.js";
import { createTurnViewState, reduceTurnEvent } from "../../src/presentation/TurnStateReducer.js";

describe("App Server user stop context", () => {
  async function fixture(family: "codex" | "traex" = "codex") {
    const client = new FakeAppServerClient(), log = logger();
    const runtime = new CodexRuntime({ ...provider(client), getAgentFamily: () => family }, log);
    await runtime.createSession({ localSessionId: "s", agentName: family, cwd: process.cwd(), permissionMode: "auto" });
    const turnId = await runtime.startTurn("s", "old");
    client.nextTurnId = "turn_2";
    client.requests = [];
    const finish = (status = "interrupted") => client.emit("turn/completed", { threadId: "thr_1", turn: { id: turnId, status } });
    return { runtime, client, log, turnId, finish };
  }

  test.each(["codex", "traex"] as const)("serializes one developer note before %s can start queued work", async family => {
    const { runtime, client, turnId, finish } = await fixture(family);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    client.injectResponse = () => gate;
    let queued: Promise<string> | undefined;
    runtime.onEvent(event => {
      if (event.type === "turn_cancelled") queued = runtime.startTurn("s", "new");
    });
    try {
      await runtime.interruptRemoteTurn("thr_1", turnId, { sessionId: "s", userStop: true });
      await expect(runtime.steerTurn("s", turnId, "too early")).rejects.toThrow("正在停止");
      expect(client.requests.map(r => r.method)).toEqual(["turn/interrupt"]);
      finish();
      finish();
      await vi.waitFor(() => expect(client.requests.map(r => r.method)).toEqual(["turn/interrupt", "thread/inject_items"]));
      expect(client.requests[1].params).toEqual({ threadId: "thr_1", items: [{
        type: "message", role: "developer", content: [{ type: "input_text", text: expect.stringMatching(/^<turn_aborted>.*除非用户明确要求继续.*<\/turn_aborted>$/s) }],
      }] });
      release();
      await expect(queued).resolves.toBe("turn_2");
      expect(client.requests.filter(r => r.method === "turn/start")).toMatchObject([
        { params: { threadId: "thr_1", input: [{ type: "text", text: "new" }] } },
      ]);
    } finally { release(); runtime.close(); }
  });

  test.each(["restart", "edit", "external", "failed", "completed"])("does not write a cancellation note for %s", async cause => {
    const { runtime, client, turnId, finish } = await fixture();
    try {
      if (cause === "restart") await runtime.cancelTurn("s", turnId);
      else if (cause === "external") await runtime.interruptRemoteTurn("thr_1", turnId);
      else await runtime.interruptRemoteTurn("thr_1", turnId, { sessionId: "s", userStop: cause !== "edit" });
      finish(cause === "failed" || cause === "completed" ? cause : "interrupted");
      await runtime.startTurn("s", "next");
      expect(client.requests.some(r => r.method === "thread/inject_items")).toBe(false);
    } finally { runtime.close(); }
  });

  test("records a user stop confirmed by reconciliation and tolerates unsupported injection", async () => {
    const { runtime, client, log, turnId } = await fixture();
    try {
      await runtime.cancelTurn("s", turnId, "user");
      client.injectResponse = async () => { throw new Error("unsupported"); };
      client.readResult = { thread: { id: "thr_1", status: { type: "idle" }, turns: [{ id: turnId, status: "interrupted" }] } };
      await runtime.synchronizeSession("s");
      await expect(runtime.startTurn("s", "next")).resolves.toBe("turn_2");
      expect(client.requests.filter(r => r.method === "thread/inject_items")).toHaveLength(1);
      expect(log.warn).toHaveBeenCalledWith(expect.objectContaining({ turnId }), expect.stringContaining("user cancellation"));
    } finally { runtime.close(); }
  });
});

describe("subagent completion", () => {
  const parent = { threadId: "thr_1", turnId: "turn_1" };
  const dispatch = { type: "collabAgentToolCall", tool: "sendInput", id: "retry", senderThreadId: "thr_1",
    status: "completed", receiverThreadIds: ["child"], agentsStates: { child: { status: "running" } } };
  const timeout = { ...dispatch, id: "wait", tool: "wait", receiverThreadIds: [], agentsStates: {} };
  const end = { threadId: parent.threadId, turn: { id: parent.turnId, status: "completed", durationMs: 200 } };

  async function fixture(family: "traex" | "codex" = "traex") {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime({ ...provider(client), getAgentFamily: () => family }, logger());
    const events: RuntimeEvent[] = [];
    runtime.onEvent(event => events.push(event));
    await runtime.createSession({ localSessionId: "s", agentName: family, cwd: process.cwd(), permissionMode: "auto" });
    await runtime.startTurn("s", "delegate");
    const item = (value: unknown) => client.emit("item/completed", { ...parent, item: value });
    const card = () => {
      let state = createTurnViewState("s", parent.turnId, Date.now());
      for (const event of events) if (event.type !== "session_metadata_updated") state = reduceTurnEvent(state, event);
      return JSON.stringify(new CardRenderer().renderTurn(state));
    };
    return { client, runtime, events, item, card };
  }

  test.each(["codex", "traex"] as const)("holds %s output across a wait timeout and a retried dispatch until the new turn finishes", async family => {
    vi.useFakeTimers();
    const { client, runtime, events, item, card } = await fixture(family);
    try {
      item({ ...dispatch, id: "spawn", tool: "spawnAgent", agentsStates: { child: { status: "pendingInit" } } });
      item({ ...timeout, id: "first-result", agentsStates: { child: { status: "completed" } } });
      item({ ...dispatch, agentsStates: { child: { status: "completed" } } });
      item(timeout);
      const now = Math.floor(Date.now() / 1000);
      client.turnListResults.push({ data: [{ id: "old", completedAt: now - 10, status: "completed" }] },
        { data: [{ id: "new", status: "inProgress" }] }, { data: [{ id: "new", status: "completed", completedAt: now + 10 }] });
      client.emit("item/started", { ...parent, item: { type: "agentMessage", id: "answer", phase: "final_answer" } });
      client.emit("item/agentMessage/delta", { ...parent, itemId: "answer", delta: "final" });
      client.emit("turn/completed", end);
      client.emit("thread/status/changed", { threadId: "thr_1", status: { type: "idle" } });
      client.emit("turn/completed", end);
      expect((await runtime.synchronizeSession("s")).activeTurnId).toBe("turn_1");
      expect(card()).toContain("已派发 1 个子代理");
      expect(card()).toContain("正在等待 1 个子代理结束");
      expect(card()).toContain("等待子代理");
      expect(events.filter(e => e.type === "tool_updated")).toHaveLength(4);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(events.some(e => e.type === "turn_completed")).toBe(false);
      await expect(runtime.steerTurn("s", "turn_1", "more")).rejects.toThrow("等待子代理");
      await vi.advanceTimersByTimeAsync(5_000);
      expect(events.filter(e => e.type === "turn_completed")).toEqual([
        expect.objectContaining({ finalResponse: "final", durationMs: 10_200 }),
      ]);
      expect(runtime.getSession("s")?.activeTurnId).toBeUndefined();
      expect(card()).toContain("全部完成");
      expect(client.requests.filter(r => r.method === "thread/turns/list")).toEqual(Array(3).fill({
        method: "thread/turns/list", params: { threadId: "child", limit: 1, itemsView: "summary", sortDirection: "desc" },
      }));
    } finally { runtime.close(); vi.useRealTimers(); }
  });

  test("joins multiple children from a snapshot and does not publish a premature success after failure", async () => {
    const { client, runtime, events, card } = await fixture();
    try {
      client.turnListResults.push({ data: [{ ...end.turn, items: [dispatch,
        { type: "subAgentActivity", id: "b", kind: "started", agentThreadId: "other" },
        { type: "agentMessage", text: "done", phase: "final_answer" }] }] });
      await runtime.synchronizeSession("s");
      expect(card()).toContain("正在等待 2 个子代理结束");
      client.emit("turn/completed", { threadId: "child", turn: { id: "child-turn", status: "failed" } });
      expect(runtime.getSession("s")?.activeTurnId).toBe("turn_1");
      client.emit("item/completed", { ...parent, item: { type: "subAgentActivity", kind: "completed", agentThreadId: "other" } });
      expect(events.at(-1)).toMatchObject({ type: "turn_failed", turnId: "turn_1", message: expect.stringContaining("子代理") });
      expect(events.some(e => e.type === "turn_completed")).toBe(false);
    } finally { runtime.close(); }
  });

  test("an explicit wait result settles a child; a failed submission or inherited call does not block", async () => {
    const { client, runtime, item, events } = await fixture();
    try {
      item(dispatch);
      item({ ...timeout, agentsStates: { child: { status: "completed" } } });
      item({ ...dispatch, id: "failed", status: "failed" });
      item({ ...dispatch, id: "inherited", senderThreadId: "another" });
      client.emit("turn/completed", { ...end, turn: { ...end.turn, items: [dispatch, timeout] } });
      expect(events.at(-1)?.type).toBe("turn_completed");
      expect(client.requests.some(r => r.method === "thread/turns/list")).toBe(false);
    } finally { runtime.close(); }
  });

  test("Stop while waiting cancels the hold and ignores late child results", async () => {
    const { client, runtime, item, events, card } = await fixture();
    try {
      item(dispatch);
      item({ ...dispatch, id: "list", tool: "listAgents", agentsStates: { child: { status: "completed" } } });
      client.emit("turn/completed", end);
      await runtime.cancelTurn("s", "turn_1");
      client.emit("turn/completed", { threadId: "child", turn: { id: "late", status: "completed" } });
      expect(events.at(-1)).toMatchObject({ type: "turn_cancelled", turnId: "turn_1" });
      expect(card()).toContain("已停止等待，子代理可能仍在执行");
      expect(card()).not.toContain("正在等待 1 个子代理结束");
      expect(runtime.getSession("s")?.activeTurnId).toBeUndefined();
    } finally { runtime.close(); }
  });

  test("missing results become unverified, but a confirmed running child has no two-minute deadline", async () => {
    vi.useFakeTimers();
    const { client, runtime, item, events } = await fixture();
    try {
      client.readResult = { thread: { turns: [{ id: "active", status: "inProgress" }] } };
      item(dispatch);
      client.emit("turn/completed", end);
      await vi.advanceTimersByTimeAsync(180_000);
      expect(runtime.getSession("s")?.activeTurnId).toBe("turn_1");
      client.readResult = { thread: { turns: [] } };
      await vi.advanceTimersByTimeAsync(120_000);
      expect(events.at(-1)).toMatchObject({ type: "turn_status_unknown", message: expect.stringContaining("子代理") });
      expect(events.some(e => e.type === "turn_completed")).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    } finally { runtime.close(); vi.useRealTimers(); }
  });

  test("old child notifications replayed at parent completion do not settle a retry", async () => {
    const { client, runtime, item, events } = await fixture();
    try {
      const first = { ...dispatch, tool: "spawnAgent", id: "first" };
      const activity = { type: "subAgentActivity", agentThreadId: "child", id: "old-end", kind: "completed" };
      item(first);
      item(activity);
      item(dispatch);
      client.emit("turn/completed", { ...end, turn: { ...end.turn, items: [first, activity, dispatch] } });
      expect(runtime.getSession("s")?.activeTurnId).toBe("turn_1");
      item({ ...activity, id: "new-end" });
      expect(events.at(-1)?.type).toBe("turn_completed");
    } finally { runtime.close(); }
  });
});

describe("CodexRuntime", () => {
  test("coalesces TraeX model requests and reuses load metadata for thirty seconds", async () => {
    const client = new FakeAppServerClient();
    let complete!: (value: unknown) => void;
    client.modelListResult = new Promise(resolve => { complete = resolve; });
    const runtime = new CodexRuntime({ ...provider(client), getAgentFamily: () => "traex" }, logger());
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    try {
      const first = runtime.listModels(), second = runtime.listModels("trae");
      await vi.waitFor(() => expect(client.requests.filter(item => item.method === "model/list")).toHaveLength(1));
      complete({ data: [{ id: "fast", businessMetadata: { load: { load_percent: 17 } } }] });
      expect(await first).toEqual(await second);
      now.mockReturnValue(30_999);
      expect(await runtime.listModels()).toMatchObject([{ id: "fast", loadPercent: 17 }]);
      expect(client.requests.filter(item => item.method === "model/list")).toHaveLength(1);
      client.modelListResult = { data: [{ id: "fast", businessMetadata: { load: { load_percent: 24 } } }] };
      now.mockReturnValue(31_000);
      expect(await runtime.listModels()).toMatchObject([{ id: "fast", loadPercent: 24 }]);
      expect(client.requests.filter(item => item.method === "model/list")).toHaveLength(2);
      await runtime.release();
      await runtime.listModels();
      expect(client.requests.filter(item => item.method === "model/list")).toHaveLength(3);
    } finally { now.mockRestore(); runtime.close(); }
  });

  test("retries a failed TraeX catalog and invalidates cached models for a new client", async () => {
    let client = new FakeAppServerClient();
    const runtime = new CodexRuntime({ ...provider(client), getClient: async () => client, getAgentFamily: () => "traex" }, logger());
    try {
      client.modelListResult = Promise.reject(new Error("offline"));
      await expect(runtime.listModels()).rejects.toThrow("offline");
      client.modelListResult = { data: [{ id: "recovered" }] };
      expect(await runtime.listModels()).toMatchObject([{ id: "recovered" }]);
      expect(client.requests.filter(item => item.method === "model/list")).toHaveLength(2);
      client = new FakeAppServerClient();
      client.modelListResult = { data: [{ id: "new-client" }] };
      expect(await runtime.listModels()).toMatchObject([{ id: "new-client" }]);
    } finally { runtime.close(); }
  });

  test("does not restore a stale remote Max variant after a locally saved model change", async () => {
    const client = new FakeAppServerClient();
    client.resumeResult = { thread: { id: "thr_1" }, model: "plain", modelBackendVariant: "old__max", reasoningEffort: "high" };
    const runtime = new CodexRuntime({ ...provider(client), getAgentFamily: () => "traex" }, logger());
    const session = await runtime.resumeSession({ localSessionId: "s", remoteSessionId: "thr_1", agentName: "traex",
      cwd: process.cwd(), permissionMode: "auto", model: "plain", modelBackendVariant: undefined });
    expect(session.modelBackendVariant).toBeUndefined();
    await runtime.startTurn("s", "test");
    expect(client.requests.at(-1)).toMatchObject({ method: "turn/start", params: { model: "plain", modelBackendVariant: null } });
    runtime.close();
  });
  test("maps model load and context variants without inventing missing data", async () => {
    const client = new FakeAppServerClient();
    client.modelListResult = { data: [
      { id: "extended", businessMetadata: { load: { load_percent: 118 }, variants: {
        standard_key: "extended__std", max_key: "extended__max", standard_context_window: 256000, max_context_window: 1000000,
      } } }, { id: "plain" },
    ] };
    const runtime = new CodexRuntime({ ...provider(client), getAgentFamily: () => "traex" }, logger());
    const models = await runtime.listModels();
    expect(models[0]).toMatchObject({ loadPercent: 118, contextOptions: [
      { id: "standard", modelBackendVariant: "extended__std", contextWindow: 256000 },
      { id: "max", modelBackendVariant: "extended__max", contextWindow: 1000000 },
    ] });
    expect(models[1]).not.toHaveProperty("loadPercent");
    expect(models[1]).not.toHaveProperty("contextOptions");
    expect(client.requests).toContainEqual({ method: "model/list", params: { forceRefresh: true } });
    runtime.close();
  });

  test.each(["create", "resume", "fork"] as const)("passes a context variant through %s and the next turn, then clears it on model change", async method => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime({ ...provider(client), getAgentFamily: () => "traex" }, logger());
    const input = { localSessionId: "context-task", agentName: "traex", cwd: process.cwd(), permissionMode: "auto" as const,
      model: "gpt-test", modelBackendVariant: "gpt-test__max" };
    const session = method === "create" ? await runtime.createSession(input) : method === "resume"
      ? await runtime.resumeSession({ ...input, remoteSessionId: "thr_1" })
      : await runtime.forkSession({ ...input, remoteSessionId: "source", lastTurnId: "complete-turn" });
    expect(session.modelBackendVariant).toBe("gpt-test__max");
    expect(client.requests).toContainEqual({ method: "thread/" + (method === "create" ? "start" : method),
      params: expect.objectContaining({ config: { model_backend_variant: "gpt-test__max" } }) });
    await runtime.startTurn(input.localSessionId, "test");
    expect(client.requests.at(-1)).toMatchObject({ method: "turn/start", params: { modelBackendVariant: "gpt-test__max" } });
    client.emit("turn/completed", { threadId: session.remoteSessionId, turn: { id: "turn_1", status: "completed" } });
    await runtime.setModel(input.localSessionId, "gpt-next");
    await runtime.startTurn(input.localSessionId, "test again");
    expect(client.requests.at(-1)).toMatchObject({ method: "turn/start", params: { model: "gpt-next", modelBackendVariant: null } });
    runtime.close();
  });
  test.each([
    { modelProvider: "other", model: "selected" },
    { modelProvider: "expected", model: "other" },
    { modelProvider: undefined, model: "selected" },
    { modelProvider: "expected", model: undefined },
  ])("rejects a draft suggestion thread without confirmed settings: %j", async actual => {
    const client = new FakeAppServerClient();
    client.startResult = { thread: { id: "prediction", ephemeral: true }, ...actual };
    const runtime = new CodexRuntime({...provider(client), getAgentFamily: () => "traex"}, logger());
    const input = { cwd: process.cwd(), model: "selected", modelProvider: "expected", developerInstructions: "Predict" };
    const options = { textOnly: true as const, signal: new AbortController().signal };
    try {
      await expect(runtime.openReadOnlyThread(input, options)).rejects.toThrow("未生效");
      expect(client.requests.at(-1)).toEqual({ method: "thread/unsubscribe", params: { threadId: "prediction" } });
      expect(client.requests.some(request => request.method === "turn/start")).toBe(false);
      client.startResult = { thread: { id: "prediction", ephemeral: true }, modelProvider: "expected", model: "selected" };
      const thread = await runtime.openReadOnlyThread(input, options);
      expect(thread.sample).toBeTypeOf("function");
      await thread.close();
    } finally { runtime.close(); }
  });

  test("TraeX predictions inject the draft and sample without a tool-capable turn, including after cancellation", async () => {
    const client = new FakeAppServerClient();
    const threadId = "prediction";
    client.startResult = {thread:{id:threadId,ephemeral:true},model:"selected",modelProvider:"trae"};
    const runtime = new CodexRuntime({...provider(client),getAgentFamily:() => "traex"},logger());
    const stop = new AbortController();
    try {
      const thread = await runtime.openReadOnlyThread({cwd:process.cwd(),model:"selected",modelProvider:"trae",developerInstructions:"Complete drafts"},
        {textOnly:true,effort:"low",signal:stop.signal});
      const previous = new AbortController();
      const first = thread.sample!("old",[],previous.signal);
      await vi.waitFor(() => expect(client.requests.at(-1)?.method).toBe("turn/btw"));
      previous.abort();
      expect(await first).toBeUndefined();
      expect(client.requests.at(-1)).toEqual({method:"turn/btw/cancel",params:{threadId,turnId:"first"}});
      const next = thread.sample!("new",["thumbnail"],stop.signal);
      await vi.waitFor(() => expect(client.requests.at(-1)?.method).toBe("turn/btw"));
      expect(client.requests.at(-2)).toMatchObject({method:"thread/inject_items",params:{threadId,items:[
        {role:"user",content:[{type:"input_text",text:"new"},{type:"input_image",image_url:"thumbnail"}]},
      ]}});
      expect(client.requests.at(-1)?.params).toMatchObject({effort:"low",question:"Complete drafts"});
      client.emit("turn/btw/completed",{threadId,turnId:"first",answer:"late"});
      client.emit("turn/btw/completed",{threadId:"other",turnId:"second",answer:"unrelated"});
      client.emit("turn/btw/completed",{threadId,turnId:"second",answer:"new suffix"});
      expect(await next).toBe("new suffix");
      await expect(thread.start("no fallback")).rejects.toThrow("tool-free");
      expect(client.requests.some(r => r.method === "turn/start")).toBe(false);
      await thread.close();
    } finally { runtime.close(); }
  });

  test("Codex predictions use a private tool-free catalog and no execution environment", async () => {
    const client = new FakeAppServerClient();
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(),"prediction-test-"));
    client.startResult = {thread:{id:"prediction",ephemeral:true},model:"selected",modelProvider:"openai"};
    const runtime = new CodexRuntime({...provider(client),getAgentFamily:() => "codex"},logger());
    try {
      const thread = await runtime.openReadOnlyThread({cwd,model:"selected",modelProvider:"openai",developerInstructions:"Draft"},
        {textOnly:true,signal:new AbortController().signal});
      const file = path.join(cwd,"prediction-model.json");
      expect(client.requests.find(r => r.method === "thread/start")?.params).toMatchObject({
        environments:[],ephemeral:true,dynamicTools:[],config:{model_catalog_json:file,agents:{enabled:false},skills:{enabled:false},
          features:{shell_tool:false,view_image:false,code_mode:false,plugins:false,apps:false}},
      });
      expect(JSON.parse(fs.readFileSync(file,"utf8")).models).toMatchObject([
        {slug:"selected",experimental_supported_tools:[],tool_mode:"direct",shell_type:"disabled",multi_agent_version:"disabled"},
      ]);
      await thread.start("draft");
      expect(client.requests.at(-1)).toMatchObject({method:"turn/start",params:{environments:[]}});
      await thread.close();
    } finally { runtime.close(); fs.rmSync(cwd,{force:true,recursive:true}); }
  });

  test("starts an ephemeral thread without persisted title or history requests", async () => {
    const client = new FakeAppServerClient();
    client.startResult = { thread: { id: "tmp-thread", ephemeral: true }, model: "test", reasoningEffort: "medium" };
    const runtime = new CodexRuntime(provider(client), logger());
    const session = await runtime.createSession({ localSessionId: "tmp", agentName: "codex", cwd: process.cwd(),
      permissionMode: "auto", title: "First", ephemeral: true });
    expect(session).toMatchObject({ ephemeral: true, title: "First" });
    await runtime.setTitle("tmp", "Renamed");
    expect((await runtime.synchronizeSession("tmp")).title).toBe("Renamed");
    await runtime.startTurn("tmp", "Temporary text");
    expect(client.requests.filter(r => r.method.startsWith("thread/"))).toEqual([
      { method: "thread/start", params: expect.objectContaining({ ephemeral: true }) },
    ]);
    expect(client.requests).toContainEqual({ method: "turn/start", params: expect.objectContaining({ threadId: "tmp-thread" }) });
    const event = vi.fn();
    runtime.onEvent(event);
    client.emit("thread/closed", { threadId: "tmp-thread" });
    expect(event).toHaveBeenCalledWith(expect.objectContaining({ type: "turn_failed", sessionId: "tmp" }));
    expect(runtime.getSession("tmp")).toBeUndefined();
  });

  test("closes an idle ephemeral task by unsubscribing its thread", async () => {
    const client = new FakeAppServerClient();
    client.startResult = { thread: { id: "tmp-thread", ephemeral: true }, model: "test", reasoningEffort: "medium" };
    const runtime = new CodexRuntime(provider(client), logger());
    await runtime.createSession({ localSessionId: "tmp", agentName: "codex", cwd: process.cwd(), permissionMode: "auto", ephemeral: true });
    client.requests.length = 0;
    await runtime.closeSession("tmp");
    expect(client.requests).toEqual([{ method: "thread/unsubscribe", params: { threadId: "tmp-thread" } }]);
    expect(runtime.getSession("tmp")).toBeUndefined();
  });

  test("does not send a temporary prompt if the server ignores the ephemeral flag", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    await expect(runtime.createSession({ localSessionId: "tmp", agentName: "codex", cwd: process.cwd(),
      permissionMode: "auto", title: "Do not save", ephemeral: true })).rejects.toThrow("未确认临时对话");
    expect(client.requests.map(r => r.method)).toEqual(["thread/start", "thread/unsubscribe"]);
    expect(runtime.getSession("tmp")).toBeUndefined();
  });

  test("reads subscription quota for a loaded thread, coalesces requests and strips account data", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime({ ...provider(client), getAgentFamily: () => "codex" }, logger());
    await runtime.createSession({ localSessionId: "s", agentName: "codex", cwd: process.cwd(), permissionMode: "auto" });
    client.requests.length = 0;
    const main = { limitId: "codex", planType: "plus", primary: { usedPercent: 30, windowDurationMins: 300, resetsAt: 2_000_000_000 },
      secondary: { usedPercent: 103, windowDurationMins: 10080 } };
    client.quotaResult = { accountId: "private", rateLimits: main, rateLimitsByLimitId: {
      codex: main, extra: { limitName: "Extra", credits: { unlimited: false, balance: "1.20" } },
    } };
    const [quota, duplicate] = await Promise.all([runtime.readSubscriptionQuota("s"), runtime.readSubscriptionQuota("s")]);
    expect(quota).toEqual({ plan: "plus", buckets: [
      { name: "codex", windows: [{ remaining: 70, minutes: 300, resetsAt: 2_000_000_000_000 }, { remaining: 0, minutes: 10080 }] },
      { name: "Extra", windows: [], credits: "1.20" },
    ] });
    expect(duplicate).toEqual(quota);
    expect(client.requests).toEqual([{ method: "account/rateLimits/read", params: { threadId: "thr_1", excludeResetCreditDetails: true } }]);
    client.emit("account/updated", {});
    client.quotaResult = { rateLimits: { primary: { usedPercent: -1 }, planType: "plus" } };
    expect(await runtime.readSubscriptionQuota("s")).toBeUndefined();
    await runtime.release();
    expect(await runtime.readSubscriptionQuota("s")).toBeUndefined();
    expect(client.requests).toHaveLength(2);
  });

  test("does not substitute the default subscription quota for another provider or resume a thread", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime({ ...provider(client), getAgentFamily: () => "codex" }, logger());
    client.quotaResult = { rateLimits: { secondary: { usedPercent: 0, windowDurationMins: 10080 } } };
    expect(await runtime.readSubscriptionQuota("unloaded", "custom")).toBeUndefined();
    expect(client.requests.map(r => r.method)).toEqual(["config/read"]);
    expect(await runtime.readSubscriptionQuota(undefined, "openai")).toMatchObject({ buckets: [{ windows: [{ remaining: 100 }] }] });
    expect(client.requests.map(r => r.method)).toEqual(["config/read", "config/read", "account/rateLimits/read"]);
    client.emit("account/rateLimits/updated", {});
    client.quotaResult = new Error("unsupported");
    expect(await runtime.readSubscriptionQuota(undefined, "openai")).toBeUndefined();
  });

  test("only emits TraeX taskV2 steps written or advanced in the current turn", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-trae-plan-"));
    try {
      const client = new FakeAppServerClient();
      const runtime = new CodexRuntime({
        ...provider(client), getAgentFamily: () => "traex",
        getEnvironmentVariable: (name) => name === "TRAE_HOME" ? home : undefined,
      }, logger());
      const events: RuntimeEvent[] = [];
      runtime.onEvent((event) => events.push(event));
      await runtime.createSession({ localSessionId: "s1", agentName: "traex", cwd: process.cwd(), permissionMode: "auto" });
      const threadId = "thr_1";
      const directory = path.join(home, "tasks", threadId);
      fs.mkdirSync(directory, { recursive: true });
      const time = 1_790_000_000;
      const writeTask = (id: string, seconds: number) => {
        const file = path.join(directory, id + ".json");
        fs.writeFileSync(file, "{}");
        fs.utimesSync(file, seconds, seconds);
      };
      writeTask("1", time - 30);
      writeTask("2", time - 20);
      writeTask("3", time + 2);
      const old = { taskId: "1", step: "Inspect", status: "completed" };
      const pending = { taskId: "2", step: "Follow up", status: "pending" };
      const current = { taskId: "3", step: "Inspect", status: "completed" };
      const plan = (turnId: string, steps: unknown[], source: string | null = "taskV2") =>
        client.emit("turn/plan/updated", { threadId, turnId, source, plan: steps });
      client.emit("turn/started", { threadId, turn: { id: "current", startedAt: time } });
      plan("current", [old, pending, current]);
      expect(events.at(-1)).toMatchObject({ type: "plan_updated", turnId: "current",
        steps: [{ text: "Inspect", status: "completed" }] });
      plan("current", [old, { ...pending, status: "inProgress" }, current]);
      plan("current", [old, { ...pending, status: "completed" }, current]);
      expect(events.at(-1)).toMatchObject({ type: "plan_updated", turnId: "current",
        steps: [{ text: "Follow up", status: "completed" }, { text: "Inspect", status: "completed" }] });
      client.emit("turn/completed", { threadId, turn: { id: "current", status: "completed" } });

      client.emit("turn/started", { threadId, turn: { id: "next", startedAt: time + 10 } });
      client.emit("item/completed", { threadId, turnId: "next", item: { type: "userMessage", id: "next-prompt", content: [] } });
      plan("next", [old, { ...pending, status: "completed" }, current]);
      expect(events.at(-1)).toMatchObject({ type: "plan_updated", turnId: "next", steps: [] });
      plan("next", [{ step: "Ordinary turn-local plan", status: "pending" }], null);
      expect(events.at(-1)).toMatchObject({ type: "plan_updated", turnId: "next",
        steps: [{ text: "Ordinary turn-local plan", status: "pending" }] });
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  test("forwards and deduplicates TraeX queue status without changing execution or submitting RPCs", async () => {
    const client = new FakeAppServerClient();
    const log = logger();
    const runtime = new CodexRuntime({ ...provider(client), getAgentFamily: () => "traex" }, log);
    const events: RuntimeEvent[] = [];
    runtime.onEvent((event) => events.push(event));
    await runtime.createSession({ localSessionId: "s1", agentName: "traex", cwd: process.cwd(), permissionMode: "auto" });
    const turnId = await runtime.startTurn("s1", "hello");
    client.requests.length = 0;
    log.info.mockClear();
    const queue = (fields: Record<string, unknown>) => client.emit("queue/status", { threadId: "thr_1", turnId, ...fields });
    queue({ state: "queued" });
    queue({ state: "waiting", position: 5 });
    queue({ state: "waiting", position: 5 });
    queue({ state: "waiting", position: 0, operation: "contextCompaction" });
    queue({ state: "waiting", position: 0, operation: "contextCompaction", message: "updated notice" });
    queue({ state: "ready" });
    queue({ state: "ready" });
    expect(events.filter((event) => event.type === "model_queue_updated").map((event) => event.queue)).toEqual([
      { state: "queued" }, { state: "waiting", position: 5 },
      { state: "waiting", position: 0, operation: "contextCompaction" },
      { state: "waiting", position: 0, operation: "contextCompaction", message: "updated notice" }, { state: "ready" },
    ]);
    expect(log.info).toHaveBeenCalledTimes(4);
    expect(log.info).toHaveBeenCalledWith(expect.objectContaining({ state: "waiting", position: 5, source: "queue/status" }),
      "App Server model queue status changed.");
    expect(client.requests).toEqual([]);
    expect(runtime.getSession("s1")?.activeTurnId).toBe(turnId);
    const before = events.length;
    for (const invalid of [{ threadId: "other" }, { turnId: "old" }, { state: "unknown" }, { position: -1 }]) {
      queue({ state: "waiting", position: 3, ...invalid });
    }
    expect(events).toHaveLength(before);
    expect(client.requests).toEqual([]);
    client.emit("turn/completed", { threadId: "thr_1", turn: { id: turnId, status: "completed" } });
    const after = events.length;
    queue({ state: "waiting", position: 1 });
    expect(events).toHaveLength(after);
  });

  test.each(["item", "terminal payload", "snapshot"])("presents task notifications from a %s before settling an external turn", async (source) => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime({ ...provider(client), getAgentFamily: () => "traex" }, logger());
    const events: RuntimeEvent[] = [];
    runtime.onEvent((event) => events.push(event));
    await runtime.createSession({ localSessionId: "s1", agentName: "traex", cwd: process.cwd(), permissionMode: "auto" });
    const threadId = "thr_1", turnId = "background-turn";
    const item = { type: "taskNotification", id: "notification_1", content: [{ type: "text", text:
      "<task-notification>\n<task-id>44288</task-id>\n<status>failed</status>\n<summary>Shell task failed with exit code 1</summary>\n</task-notification>" }] };
    const turn = { id: turnId, status: "completed", items: [item, { type: "agentMessage", id: "answer", phase: "final_answer", text: "Follow-up" }] };
    client.emit("turn/started", { threadId, turn: { id: turnId } });
    if (source === "item") {
      client.emit("queue/status", { threadId, turnId, state: "waiting", position: 2 });
      client.emit("item/completed", { threadId, turnId, item });
      expect(events.at(-1)).toMatchObject({ type: "progress", turnId, text: "后台任务失败 · #44288 · Shell 退出码 1" });
      expect(events.filter((event) => event.type === "model_queue_updated").map((event) => event.queue.state)).toEqual(["waiting"]);
    }
    if (source === "snapshot") {
      client.readResult = { thread: { id: threadId, status: { type: "idle" }, turns: [turn] } };
      await runtime.synchronizeSession("s1");
    } else if (source === "item") {
      client.emit("item/started", { threadId, turnId, item: turn.items[1] });
      client.emit("item/agentMessage/delta", { threadId, turnId, itemId: "answer", delta: "Follow-up" });
      client.emit("turn/completed", { threadId, turn: { id: turnId, status: "completed" } });
    } else {
      client.emit("turn/completed", { threadId, turn });
    }
    expect(events.filter((event) => event.type === "progress")).toEqual([{
      type: "progress", sessionId: "s1", turnId, activityId: "commentary:task-notification:notification_1",
      text: "后台任务失败 · #44288 · Shell 退出码 1", append: false,
    }]);
    expect(events.at(-1)).toMatchObject({ type: "turn_completed", turnId, finalResponse: "Follow-up" });
    expect(client.requests.some(({ method }) => method === "turn/start")).toBe(false);
  });

  test.each(["item/started", "item/completed", "start payload", "terminal payload", "snapshot", "active snapshot", "empty snapshot"])(
    "ignores post-completion background turns from %s without filtering reply text", async source => {
      const client = new FakeAppServerClient();
      const runtime = new CodexRuntime({ ...provider(client), getAgentFamily: () => "traex" }, logger());
      const events: RuntimeEvent[] = [];
      runtime.onEvent(event => events.push(event));
      await runtime.createSession({ localSessionId: "s1", agentName: "traex", cwd: process.cwd(), permissionMode: "auto" });
      const threadId = "thr_1", first = await runtime.startTurn("s1", "Run tests");
      client.emit("turn/completed", { threadId, turn: { id: first, status: "completed" } });
      const original = [...events];
      try {
        for (const status of ["completed", "failed"]) {
          const turnId = "background-" + status;
          const item = { type: "taskNotification", id: "notice-" + status, content: [{ type: "text", text:
            `<task-notification>\n<task-id>44288</task-id>\n<status>${status}</status>\n<summary>Shell task ${status} with exit code ${status === "completed" ? 0 : 1}</summary>\n</task-notification>` }] };
          const followUp = "Any follow-up, including a detailed report with [a link](https://example.test).";
          const turn = { id: turnId, status: "completed", items: [item,
            { type: "agentMessage", id: "answer", phase: "final_answer", text: followUp }] };
          if (source !== "active snapshot") {
            client.emit("turn/started", { threadId, turn: { id: turnId, ...(source === "start payload" ? { items: [item] } : {}) } });
            client.emit("queue/status", { threadId, turnId, state: "waiting", position: 2 });
          }
          expect(events).toEqual(original);
          if (source === "empty snapshot") {
            client.readResult = { thread: { id: threadId, status: { type: "active" }, turns: [{ id: turnId, status: "inProgress", items: [] }] } };
            await runtime.synchronizeSession("s1");
            expect(events).toEqual(original);
            client.emit("item/completed", { threadId, turnId, item });
          } else if (source === "snapshot" || source === "active snapshot") {
            client.readResult = { thread: { id: threadId, status: { type: source === "snapshot" ? "idle" : "active" },
              turns: [{ ...turn, status: source === "snapshot" ? "completed" : "inProgress" }] } };
            await runtime.synchronizeSession("s1");
          } else if (source === "terminal payload") {
            client.emit("turn/completed", { threadId, turn });
          } else {
            client.emit(source === "start payload" ? "item/completed" : source, { threadId, turnId, item });
          }
          client.emit("item/started", { threadId, turnId, item: turn.items[1] });
          client.emit("item/agentMessage/delta", { threadId, turnId, itemId: "answer", delta: followUp });
          client.emit("turn/completed", { threadId, turn });
          client.emit("turn/started", { threadId, turn: { id: turnId } });
          client.readResult = { thread: { id: threadId, status: { type: "idle" }, turns: [turn] } };
          await runtime.synchronizeSession("s1");
          expect(events).toEqual(original);
          expect(runtime.getSession("s1")?.activeTurnId).toBeUndefined();
        }
        expect(client.requests.some(({ method }) => method === "turn/interrupt")).toBe(false);
        client.nextTurnId = "next-user-turn";
        const next = await runtime.startTurn("s1", "Another request");
        client.emit("item/started", { threadId, turnId: "out-of-order-notice", item: { type: "taskNotification", id: "late" } });
        client.emit("turn/completed", { threadId, turn: { id: "out-of-order-notice", status: "completed" } });
        expect(runtime.getSession("s1")?.activeTurnId).toBe(next);
        client.emit("item/started", { threadId, turnId: next, item: { type: "agentMessage", id: "next-answer", phase: "final_answer" } });
        client.emit("item/agentMessage/delta", { threadId, turnId: next, itemId: "next-answer", delta: "Normal answer" });
        client.emit("turn/completed", { threadId, turn: { id: next, status: "completed" } });
        expect(events.slice(original.length).map(event => event.type)).toEqual(["turn_started", "agent_text_delta", "turn_completed"]);
        expect(events.at(-1)).toMatchObject({ turnId: next, finalResponse: "Normal answer" });
      } finally { runtime.close(); }
    },
  );

  test.each(["usage", "compaction", "error", "plan"])("does not adopt a background turn from early %s telemetry", async source => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime({ ...provider(client), getAgentFamily: () => "traex" }, logger());
    const events: RuntimeEvent[] = [];
    runtime.onEvent(event => events.push(event));
    await runtime.createSession({ localSessionId: "s1", agentName: "traex", cwd: process.cwd(), permissionMode: "auto" });
    try {
      const threadId = "thr_1", first = await runtime.startTurn("s1", "First request");
      client.emit("turn/completed", { threadId, turn: { id: first, status: "completed" } });
      const original = [...events], turnId = "background", ids = { threadId, turnId };
      client.emit("turn/started", { threadId, turn: { id: turnId } });
      if (source === "usage") client.emit("thread/tokenUsage/updated", { ...ids,
        tokenUsage: { last: { inputTokens: 100, outputTokens: 0 }, total: { inputTokens: 100, outputTokens: 0 } } });
      if (source === "compaction") {
        client.emit("item/started", { ...ids, item: { id: "compact", type: "contextCompaction" } });
        client.emit("thread/compacted", ids);
        client.readResult = { thread: { id: threadId, status: { type: "active" }, turns: [
          { id: turnId, status: "inProgress", items: [{ id: "compact", type: "contextCompaction" }] },
        ] } };
        await runtime.synchronizeSession("s1");
      }
      if (source === "error") client.emit("error", { ...ids, willRetry: true, error: { message: "Request failed (3003)" } });
      if (source === "plan") client.emit("turn/plan/updated", { ...ids, plan: [{ step: "old plan", status: "completed" }] });
      expect(events).toEqual(original);
      const item = { type: "taskNotification", id: "notice", content: [{ type: "text", text:
        "<task-notification>\n<status>completed</status>\n<summary>Shell task completed with exit code 0</summary>\n</task-notification>" }] };
      client.emit("item/completed", { ...ids, item });
      client.emit("turn/completed", { threadId, turn: { id: turnId, status: "failed", items: [item], error: { message: "3003" } } });
      expect(events).toEqual(original);
      expect(runtime.getSession("s1")?.activeTurnId).toBeUndefined();
      expect(client.requests.some(request => request.method === "turn/interrupt")).toBe(false);
      client.nextTurnId = "next-user";
      await runtime.startTurn("s1", "Next request");
      client.emit("thread/tokenUsage/updated", { threadId, turnId: "next-user",
        tokenUsage: { last: { inputTokens: 100, outputTokens: 5 }, total: { inputTokens: 100, outputTokens: 5 } } });
      expect(events.at(-1)).toMatchObject({ type: "token_usage_updated", turnId: "next-user" });
    } finally { runtime.close(); }
  });

  test("reconciles the requested completion without adopting a later notification snapshot", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime({ ...provider(client), getAgentFamily: () => "traex" }, logger());
    const events: RuntimeEvent[] = [];
    runtime.onEvent(event => events.push(event));
    await runtime.createSession({ localSessionId: "s1", agentName: "traex", cwd: process.cwd(), permissionMode: "auto" });
    try {
      const first = await runtime.startTurn("s1", "First request");
      client.readResult = { thread: { id: "thr_1", status: { type: "active" }, turns: [
        { id: first, status: "completed", items: [{ type: "agentMessage", phase: "final_answer", text: "Done" }] },
        { id: "notice", status: "inProgress", items: [{ type: "taskNotification", id: "notice-item" }] },
      ] } };
      await runtime.synchronizeSession("s1");
      expect(events.map(event => event.type)).toEqual(["turn_started"]);
      expect(runtime.getSession("s1")?.activeTurnId).toBe(first);
      client.emit("turn/completed", { threadId: "thr_1", turn: { id: first, status: "completed" } });
      expect(events.map(event => event.type)).toEqual(["turn_started", "turn_completed"]);
      expect(events.at(-1)).toMatchObject({ turnId: first });
      expect(runtime.getSession("s1")?.activeTurnId).toBeUndefined();
    } finally { runtime.close(); }
  });

  test.each(["user item", "start payload", "terminal payload", "snapshot"])("keeps a new external user turn containing notifications (%s)", async source => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime({ ...provider(client), getAgentFamily: () => "traex" }, logger());
    const events: RuntimeEvent[] = [];
    runtime.onEvent(event => events.push(event));
    await runtime.createSession({ localSessionId: "s1", agentName: "traex", cwd: process.cwd(), permissionMode: "auto" });
    const threadId = "thr_1", first = await runtime.startTurn("s1", "First request");
    client.emit("turn/completed", { threadId, turn: { id: first, status: "completed" } });
    const turnId = "external-user-turn", user = { type: "userMessage", id: "user", content: [{ type: "text", text: "Next request" }] };
    const item = { type: "taskNotification", id: "notice", content: [{ type: "text", text:
      "<task-notification>\n<task-id>42</task-id>\n<status>completed</status>\n<summary>Shell task completed with exit code 0</summary>\n</task-notification>" }] };
    const turn = { id: turnId, status: "completed", items: [user, item,
      { type: "agentMessage", id: "answer", phase: "final_answer", text: "Normal reply" }] };
    try {
      client.emit("turn/started", { threadId, turn: { id: turnId, ...(source === "start payload" ? { items: [user, item] } : {}) } });
      if (source === "user item" || source === "start payload") {
        client.emit("item/completed", { threadId, turnId, item: user });
        client.emit("item/completed", { threadId, turnId, item });
      }
      if (source === "snapshot") {
        client.readResult = { thread: { id: threadId, status: { type: "idle" }, turns: [turn] } };
        await runtime.synchronizeSession("s1");
      } else client.emit("turn/completed", { threadId, turn });
      expect(events.filter(event => event.type === "turn_started").map(event => event.turnId)).toEqual([first, turnId]);
      expect(events.at(-1)).toMatchObject({ type: "turn_completed", turnId, finalResponse: "Normal reply" });
      expect(events).toContainEqual(expect.objectContaining({ type: "progress", turnId, activityId: "commentary:task-notification:notice" }));
    } finally { runtime.close(); }
  });

  test("keeps a requested turn when notifications arrive before the turn/start response", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime({ ...provider(client), getAgentFamily: () => "traex" }, logger());
    const events: RuntimeEvent[] = [];
    runtime.onEvent(event => events.push(event));
    await runtime.createSession({ localSessionId: "s1", agentName: "traex", cwd: process.cwd(), permissionMode: "auto" });
    const threadId = "thr_1", first = await runtime.startTurn("s1", "First request");
    client.emit("turn/completed", { threadId, turn: { id: first, status: "completed" } });
    client.nextTurnId = "requested";
    const request = client.request.bind(client);
    const spy = vi.spyOn(client, "request").mockImplementation(<T>(method: string, params?: unknown, timeout?: number): Promise<T> => {
      if (method === "turn/start") {
        client.emit("turn/started", { threadId, turn: { id: "requested" } });
        client.emit("item/completed", { threadId, turnId: "requested", item: {
          type: "taskNotification", id: "notice", content: [{ type: "text", text:
            "<task-notification>\n<status>completed</status>\n<summary>Shell task completed with exit code 0</summary>\n</task-notification>" }],
        } });
      }
      return request<T>(method, params, timeout);
    });
    try {
      await runtime.startTurn("s1", "Next request");
      expect(events.filter(event => event.type === "turn_started").map(event => event.turnId)).toEqual([first, "requested"]);
      expect(events.at(-1)).toMatchObject({ type: "progress", turnId: "requested", activityId: "commentary:task-notification:notice" });
      expect(runtime.getSession("s1")?.activeTurnId).toBe("requested");
    } finally { spy.mockRestore(); runtime.close(); }
  });

  test("ignores a late notification after restoring a completed session", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime({ ...provider(client), getAgentFamily: () => "traex" }, logger());
    const events: RuntimeEvent[] = [];
    runtime.onEvent(event => events.push(event));
    await runtime.resumeSession({ localSessionId: "s1", remoteSessionId: "thr_1", agentName: "traex", cwd: process.cwd(),
      permissionMode: "auto", lastTurnId: "finished", lastTurnStatus: "completed" });
    try {
      client.emit("turn/started", { threadId: "thr_1", turn: { id: "late" } });
      client.emit("item/started", { threadId: "thr_1", turnId: "late", item: { type: "taskNotification", id: "notice" } });
      client.emit("turn/completed", { threadId: "thr_1", turn: { id: "late", status: "completed" } });
      expect(events).toEqual([]);
      expect(runtime.getSession("s1")?.activeTurnId).toBeUndefined();
    } finally { runtime.close(); }
  });

  test("reports the active turn's output rate without input, queued time or overlapping tools", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    const rates: (number | undefined)[] = [];
    runtime.onEvent(event => {
      if (event.type === "token_usage_updated") rates.push(event.outputTokensPerSecond);
    });
    await runtime.createSession({ localSessionId: "s1", agentName: "codex", cwd: process.cwd(), permissionMode: "auto" });
    let now = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    try {
      const ids = { threadId: "thr_1", turnId: await runtime.startTurn("s1", "hello") };
      const usage = (last: number, total: number) => client.emit("thread/tokenUsage/updated", {
        ...ids, tokenUsage: {
          last: { inputTokens: 12_000, cachedInputTokens: 10_000, outputTokens: last, reasoningOutputTokens: 20 },
          total: { inputTokens: 500_000, cachedInputTokens: 400_000, outputTokens: total },
        },
      });
      client.emit("queue/status", { ...ids, state: "waiting" });
      now = 10_000;
      client.emit("queue/status", { ...ids, state: "ready" });
      now += 2_000;
      usage(100, 8_000);
      const tool = (id: string, running: boolean) => client.emit(running ? "item/started" : "item/completed", {
        ...ids, item: { type: "commandExecution", id, command: "test", status: running ? "inProgress" : "completed" },
      });
      tool("a", true);
      now += 1_000;
      tool("b", true);
      now += 4_000;
      tool("a", false);
      now += 3_000;
      tool("b", false);
      usage(100, 8_000);
      usage(100, 7_000);
      now += 3_000;
      usage(50, 8_050);
      expect(rates).toEqual([50, undefined, undefined, 30]);
      client.emit("turn/completed", { threadId: ids.threadId, turn: { id: ids.turnId, status: "completed" } });
      client.nextTurnId = "turn_2";
      ids.turnId = await runtime.startTurn("s1", "next");
      now += 2_000;
      usage(150, 8_200);
      expect(rates.at(-1)).toBe(75);
    } finally { clock.mockRestore(); }
  });

  test("clears queue status on real model output even when queue-end was omitted", async () => {
    const client = new FakeAppServerClient();
    const log = logger();
    const runtime = new CodexRuntime(provider(client), log);
    const events: RuntimeEvent[] = [];
    runtime.onEvent((event) => events.push(event));
    await runtime.createSession({ localSessionId: "s1", agentName: "traex", cwd: process.cwd(), permissionMode: "auto" });
    const turnId = await runtime.startTurn("s1", "hello");
    const queued = () => client.emit("queue/status", { threadId: "thr_1", turnId, state: "waiting", position: 2 });
    queued();
    client.emit("item/agentMessage/delta", { threadId: "thr_1", turnId, itemId: "answer", delta: "Working" });
    expect(events.slice(-2)).toMatchObject([
      { type: "model_queue_updated", queue: { state: "ready" } }, { type: "progress", text: "Working" },
    ]);
    expect(log.info).toHaveBeenCalledWith(expect.objectContaining({ state: "ready", source: "progress" }),
      "App Server model queue status changed.");
    queued();
    expect(events.at(-1)).toMatchObject({ type: "model_queue_updated", queue: { state: "waiting", position: 2 } });
    client.emit("item/started", { threadId: "thr_1", turnId, item: { id: "cmd", type: "commandExecution", command: "echo ok", status: "inProgress" } });
    expect(events.slice(-2)).toMatchObject([
      { type: "model_queue_updated", queue: { state: "ready" } }, { type: "tool_started" },
    ]);
  });

  test("keeps ordinary Codex notifications unchanged without requiring the TraeX extension", async () => {
    const client = new FakeAppServerClient();
    const log = logger();
    const runtime = new CodexRuntime({ ...provider(client), getAgentFamily: () => "codex" }, log);
    const events: RuntimeEvent[] = [];
    runtime.onEvent((event) => events.push(event));
    await runtime.createSession({ localSessionId: "s1", agentName: "codex", cwd: process.cwd(), permissionMode: "auto" });
    const turnId = await runtime.startTurn("s1", "hello");
    client.emit("item/agentMessage/delta", { threadId: "thr_1", turnId, itemId: "answer", delta: "Done" });
    client.emit("turn/completed", { threadId: "thr_1", turn: { id: turnId, status: "completed" } });
    expect(events.some((event) => event.type === "model_queue_updated")).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: "turn_completed", finalResponse: "Done" });
    expect(log.info).not.toHaveBeenCalledWith(expect.anything(), "App Server model queue status changed.");
  });

  describe("Responses continuation recovery", () => {
    const message = JSON.stringify({ type: "error", status: 400, error: {
      message: "Persisted response cannot be replayed.", type: "invalid_request_error",
      param: "previous_response_id", code: "unsupported_persisted_item_context",
    } });
    async function setup() {
      const client = new FakeAppServerClient();
      const runtime = new CodexRuntime({ ...provider(client), getAgentFamily: () => "codex" }, logger());
      await runtime.createSession({ localSessionId: "s1", agentName: "codex", cwd: process.cwd(),
        model: "gpt-test", reasoningEffort: "high", permissionMode: "auto" });
      await runtime.startTurn("s1", { text: "original user input", localImagePaths: ["C:/input.png"] });
      client.readResult = { thread: { id: "thr_1", status: { type: "idle" }, turns: [
        { id: "turn_1", status: "failed", error: { message } },
      ] } };
      return { client, runtime };
    }
    function fail(client: FakeAppServerClient, error = message) {
      client.emit("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "failed", error: { message: error } } });
    }

    test.each(["notification", "snapshot"])("continues a verified %s failure with empty input in the same thread", async (terminal) => {
      const { client, runtime } = await setup();
      if (terminal === "snapshot") await runtime.synchronizeSession("s1");
      else fail(client);
      client.nextTurnId = "continued";
      client.requests.length = 0;
      expect(await runtime.recoverResponseContinuation!("s1", "turn_1")).toBe("continued");
      expect(client.requests).toEqual([
        { method: "thread/read", params: { threadId: "thr_1", includeTurns: false } },
        { method: "thread/turns/list", params: { threadId: "thr_1", limit: 1, sortDirection: "desc", itemsView: "summary" } },
        { method: "turn/start", params: expect.objectContaining({ threadId: "thr_1", input: [], model: "gpt-test",
          effort: "high", approvalPolicy: "never", cwd: process.cwd() }) },
      ]);
      expect(runtime.getSession("s1")?.activeTurnId).toBe("continued");
      await expect(runtime.recoverResponseContinuation!("s1", "turn_1")).rejects.toThrow("失效");
    });

    test("does not continue a warning before the backend declares failure", async () => {
      const { client, runtime } = await setup();
      client.emit("error", { threadId: "thr_1", turnId: "turn_1", error: { message }, willRetry: false });
      await expect(runtime.recoverResponseContinuation!("s1", "turn_1")).rejects.toThrow("失效");
    });

    test.each(["different-error", "cancelled", "different-turn", "new-active", "settings"])("refuses %s recovery", async (scenario) => {
      const { client, runtime } = await setup();
      if (scenario === "cancelled") client.emit("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "interrupted" } });
      else fail(client, scenario === "different-error" ? "HTTP 400: Bad request" : message);
      if (scenario === "different-turn") client.readResult = { thread: { id: "thr_1", status: { type: "idle" }, turns: [{ id: "external", status: "completed" }] } };
      if (scenario === "new-active") client.readResult = { thread: { id: "thr_1", status: { type: "active" }, turns: [{ id: "external", status: "inProgress" }] } };
      if (scenario === "settings") await runtime.setModel("s1", "other-model");
      const count = client.requests.filter((r) => r.method === "turn/start").length;
      await expect(runtime.recoverResponseContinuation!("s1", "turn_1")).rejects.toThrow();
      expect(client.requests.filter((r) => r.method === "turn/start")).toHaveLength(count);
    });

    test("consumes recovery before an ambiguous start timeout; never resubmits", async () => {
      const { client, runtime } = await setup();
      fail(client);
      client.turnStartErrors = [new Error("App Server request timed out: turn/start")];
      await expect(runtime.recoverResponseContinuation!("s1", "turn_1")).rejects.toThrow("timed out");
      await expect(runtime.recoverResponseContinuation!("s1", "turn_1")).rejects.toThrow("失效");
      expect(client.requests.filter((r) => r.method === "turn/start")).toHaveLength(2);
    });

    test("honors cancellation during preflight and interrupts a continuation cancelled while starting", async () => {
      for (const stage of ["thread/read", "turn/start"]) {
        const { client, runtime } = await setup();
        fail(client);
        client.nextTurnId = "continued";
        const abort = new AbortController();
        const request = client.request.bind(client);
        vi.spyOn(client, "request").mockImplementation(async (method, params, timeout) => {
          const result = await request(method, params, timeout);
          if (method === stage) abort.abort();
          return result;
        });
        await expect(runtime.recoverResponseContinuation!("s1", "turn_1", abort.signal)).rejects.toThrow();
        expect(client.requests.filter((r) => r.method === "turn/start")).toHaveLength(stage === "turn/start" ? 2 : 1);
        if (stage === "turn/start") expect(client.requests.at(-1)).toEqual({ method: "turn/interrupt", params: { threadId: "thr_1", turnId: "continued" } });
      }
    });

    test("does not expose Codex-specific recovery on TraeX", () => {
      const runtime = new CodexRuntime({ ...provider(new FakeAppServerClient()), getAgentFamily: () => "traex" }, logger());
      expect(runtime.recoverResponseContinuation).toBeUndefined();
    });

    test("enables recovery when a wrapped executable is identified as Codex during initialization", async () => {
      const client = new FakeAppServerClient();
      let identified = false;
      const runtime = new CodexRuntime({ getAgentFamily: () => identified ? "codex" : undefined,
        getClient: async () => { identified = true; return client; }, close: vi.fn() }, logger());
      expect(runtime.recoverResponseContinuation).toBeUndefined();
      await runtime.createSession({ localSessionId: "s1", agentName: "custom-wrapper", cwd: process.cwd(), permissionMode: "auto" });
      expect(runtime.recoverResponseContinuation).toBeTypeOf("function");
    });
  });

  test("locates one historical Turn with summary cursors and reads only that Turn in full", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    const events: RuntimeEvent[] = [];
    runtime.onEvent((event) => events.push(event));
    const output = "complete output\n".repeat(1000);
    client.turnListResults = [
      { data: [{ id: "newest" }], nextCursor: "page2" },
      { data: [{ id: "before" }, { id: "target" }, { id: "after" }], nextCursor: "page3" },
      { data: [{ id: "before" }], nextCursor: "target-boundary" },
      { data: [{ id: "target", status: "completed", itemsView: "full", startedAt: 10, completedAt: 13, durationMs: 3000, items: [
        { type: "userMessage", id: "u", content: [{ type: "text", text: "Original prompt" }, { type: "localImage", path: "C:/input.png" }] },
        { type: "agentMessage", id: "c", text: "Inspecting", phase: null },
        { type: "reasoning", id: "r", summary: ["Summary"], content: ["Body"] },
        { type: "plan", id: "p", text: "The plan" },
        { type: "taskNotification", id: "note", content: [{ type: "text", text:
          "<task-notification>\n<task-id>44288</task-id>\n<status>completed</status>\n<summary>Shell task completed with exit code 0</summary>\n</task-notification>" }] },
        { type: "commandExecution", id: "cmd", command: "npm test", status: "completed", aggregatedOutput: output, exitCode: 0 },
        { type: "mcpToolCall", id: "mcp", server: "browser", tool: "open", status: "completed", result: { ok: true } },
        { type: "agentMessage", id: "final", text: "Answer", phase: null },
      ] }], nextCursor: "unused" },
    ];
    const details = await runtime.readRemoteTurn("original-thread", "target");
    expect(client.requests).toEqual([
      { method: "thread/turns/list", params: { threadId: "original-thread", limit: 50, itemsView: "summary", sortDirection: "desc" } },
      { method: "thread/turns/list", params: { threadId: "original-thread", cursor: "page2", limit: 50, itemsView: "summary", sortDirection: "desc" } },
      { method: "thread/turns/list", params: { threadId: "original-thread", cursor: "page2", limit: 1, itemsView: "summary", sortDirection: "desc" } },
      { method: "thread/turns/list", params: { threadId: "original-thread", cursor: "target-boundary", limit: 1, itemsView: "full", sortDirection: "desc" } },
    ]);
    expect(details).toMatchObject({ turnId: "target", status: "completed", startedAt: 10000, completedAt: 13000, durationMs: 3000, finalResponse: "Answer" });
    expect(details.items).toEqual([
      { kind: "message", id: "u", role: "user", text: "Original prompt", localImagePaths: ["C:/input.png"] },
      { kind: "message", id: "c", role: "assistant", text: "Inspecting" },
      { kind: "reasoning", id: "r", summary: ["Summary"], content: ["Body"] },
      { kind: "message", id: "p", role: "assistant", text: "The plan" },
      { kind: "message", id: "task-notification:note", role: "assistant", text: "后台任务已完成 · #44288 · Shell 退出码 0" },
      { kind: "tool", tool: expect.objectContaining({ id: "cmd", output }) },
      { kind: "tool", tool: expect.objectContaining({ id: "mcp", title: "browser.open" }) },
    ]);
    expect(events).toEqual([]);
    expect(runtime.getSession("original-thread")).toBeUndefined();
  });

  test.each(["failed", "interrupted"])("reads historical %s status and error without emitting terminal events", async (status) => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    client.turnListResults = [{ data: [{ id: "target" }] }, { data: [{ id: "target", status, items: [], error: { message: "Failure", additionalDetails: "Reason" } }] }];
    expect(await runtime.readRemoteTurn("thread", "target")).toMatchObject({
      status: status === "failed" ? "failed" : "cancelled", error: "Failure\n\nReason",
    });
  });

  test.each([
    [{ data: [], nextCursor: null }, "未找到"],
    [{ data: [{ id: "target", status: "inProgress", items: [] }] }, "仍在执行"],
    [{ data: [{ id: "different", status: "completed", items: [] }] }, "历史发生变化"],
    [{ data: [{ id: "target", status: "completed", itemsView: "summary", items: [] }] }, "未返回完整"],
  ])("rejects unavailable or changing historical details", async (response, error) => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    client.turnListResults = response.data.length ? [{ data: [{ id: "target" }] }, response] : [response];
    await expect(runtime.readRemoteTurn("thread", "target")).rejects.toThrow(error);
    expect(client.requests.every((request) => request.method === "thread/turns/list")).toBe(true);
  });

  test("stops repeated cursors and propagates history failures without fetching whole threads", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    client.turnListResults = [{ data: [], nextCursor: "same" }, { data: [], nextCursor: "same" }];
    await expect(runtime.readRemoteTurn("thread", "target")).rejects.toThrow("repeated");
    client.turnListErrors = [new Error("history request timed out")];
    await expect(runtime.readRemoteTurn("thread", "target")).rejects.toThrow("timed out");
    expect(client.requests.every((request) => request.method === "thread/turns/list")).toBe(true);
  });

  test.each(["codex", "traex"])("routes %s reasoning content and completions only to preview events", async (agentName) => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    const events: RuntimeEvent[] = [];
    runtime.onEvent((event) => events.push(event));
    await runtime.createSession({ localSessionId: "s1", agentName, cwd: process.cwd(), permissionMode: "auto" });
    const turnId = await runtime.startTurn("s1", "hello");
    const base = { threadId: "thr_1", turnId, itemId: "r1" };
    client.emit("item/reasoning/textDelta", { ...base, contentIndex: 0, delta: "Body" });
    expect(events.at(-1)).toEqual({ type: "reasoning_delta", sessionId: "s1", turnId, itemId: "r1", contentIndex: 0, text: "Body" });
    client.emit("item/completed", { ...base, item: { type: "reasoning", id: "r1", summary: ["Summary"], content: ["Final body"] } });
    expect(events.at(-1)).toEqual({ type: "reasoning_completed", sessionId: "s1", turnId, itemId: "r1", summary: ["Summary"], content: ["Final body"] });
    expect(events.filter((event) => event.type === "progress" || event.type === "agent_text_delta")).toHaveLength(0);
    client.emit("item/reasoning/summaryTextDelta", { ...base, summaryIndex: 0, delta: "Summary" });
    expect(events.at(-1)).toMatchObject({ type: "progress", reasoning: { itemId: "r1", summaryIndex: 0 } });
    client.emit("turn/completed", { threadId: "thr_1", turn: { id: turnId, status: "completed" } });
    const count = events.length;
    client.emit("item/reasoning/textDelta", { ...base, contentIndex: 0, delta: "late" });
    expect(events).toHaveLength(count);
    expect(events.find((event) => event.type === "turn_completed")).toMatchObject({ finalResponse: "" });
  });

  test.each(["notification", "snapshot"])("separates unphased progress from the final answer through %s", async (completion) => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    const events: RuntimeEvent[] = [];
    runtime.onEvent((event) => events.push(event));
    await runtime.createSession({ localSessionId: "s1", agentName: "codex", cwd: process.cwd(), permissionMode: "auto" });
    const turnId = await runtime.startTurn("s1", "continue");
    const delta = (itemId: string, text: string) => client.emit("item/agentMessage/delta", {
      threadId: "thr_1", turnId, itemId, delta: text,
    });
    client.emit("item/started", { threadId: "thr_1", turnId, item: { type: "agentMessage", id: "progress", phase: null } });
    delta("progress", "I will inspect ");
    delta("progress", "the code.");
    client.emit("item/started", { threadId: "thr_1", turnId,
      item: { type: "commandExecution", id: "tool", command: "git status", status: "inProgress" } });
    delta("update", "Checking the result.");
    delta("answer", "Final ");
    delta("answer", "answer.");
    expect(events.filter((event) => event.type === "agent_text_delta")).toHaveLength(0);
    expect(events.filter((event) => event.type === "progress").map((event) => event.activityId))
      .toEqual(["commentary:progress", "commentary:progress", "commentary:update", "commentary:answer", "commentary:answer"]);
    if (completion === "snapshot") {
      client.readResult = { thread: { id: "thr_1", status: { type: "idle" }, turns: [{ id: turnId, status: "completed", items: [
        { type: "agentMessage", id: "progress", phase: null, text: "I will inspect the code." },
        { type: "commandExecution", id: "tool" },
        { type: "agentMessage", id: "answer", phase: null, text: "Final answer." },
      ] }] } };
      await runtime.synchronizeSession("s1");
    } else {
      client.emit("turn/completed", { threadId: "thr_1", turn: { id: turnId, status: "completed" } });
    }
    expect(events.filter((event) => event.type === "agent_text_delta")).toEqual([{
      type: "agent_text_delta", sessionId: "s1", turnId, text: "Final answer.", replacesActivityId: "commentary:answer",
    }]);
    expect(events.at(-1)).toMatchObject({ type: "turn_completed", finalResponse: "Final answer." });
  });

  test.each(["commentary", "final_answer"])("honors a late %s phase without duplicating streamed text", async (phase) => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    const events: RuntimeEvent[] = [];
    runtime.onEvent((event) => events.push(event));
    await runtime.createSession({ localSessionId: "s1", agentName: "codex", cwd: process.cwd(), permissionMode: "auto" });
    const turnId = await runtime.startTurn("s1", "hello");
    client.emit("item/agentMessage/delta", { threadId: "thr_1", turnId, itemId: "message", delta: "hello" });
    for (let i = 0; i < 2; i++) client.emit("item/completed", {
      threadId: "thr_1", turnId, item: { type: "agentMessage", id: "message", phase, text: "hello" },
    });
    client.emit("turn/completed", { threadId: "thr_1", turn: { id: turnId, status: "completed" } });
    expect(events.at(-1)).toMatchObject({ type: "turn_completed", finalResponse: phase === "final_answer" ? "hello" : "" });
    expect(events.filter((event) => event.type === "agent_text_delta")).toHaveLength(phase === "final_answer" ? 1 : 0);
  });

  test.each(["completed", "failed", "interrupted"])("does not deliver pre-tool commentary as a %s turn's answer", async (status) => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    const events: RuntimeEvent[] = [];
    runtime.onEvent((event) => events.push(event));
    await runtime.createSession({ localSessionId: "s1", agentName: "codex", cwd: process.cwd(), permissionMode: "auto" });
    const turnId = await runtime.startTurn("s1", "hello");
    client.emit("item/agentMessage/delta", { threadId: "thr_1", turnId, itemId: "message", delta: "Inspecting" });
    client.emit("item/started", { threadId: "thr_1", turnId,
      item: { type: "commandExecution", id: "tool", command: "git status", status: "inProgress" } });
    client.emit("turn/completed", { threadId: "thr_1", turn: { id: turnId, status } });
    expect(events.filter((event) => event.type === "agent_text_delta")).toHaveLength(0);
    if (status === "completed") expect(events.at(-1)).toMatchObject({ type: "turn_completed", finalResponse: "" });
  });

  test.each(["completed", "failed"])("shows retry errors without terminating before %s", async (status) => {
    const client = new FakeAppServerClient();
    const log = logger();
    const runtime = new CodexRuntime(provider(client), log);
    const events: RuntimeEvent[] = [];
    runtime.onEvent((event) => events.push(event));
    await runtime.createSession({ localSessionId: "s1", agentName: "codex", cwd: process.cwd(), permissionMode: "auto" });
    const turnId = await runtime.startTurn("s1", "hello");
    const error = { message: "Reconnecting... 2/5", additionalDetails: "rate_limit_reached (code=3003). Please try again in 60 seconds." };
    const fullError = `${error.message}\n\n${error.additionalDetails}`;
    client.emit("error", { threadId: "unrelated", turnId, error, willRetry: true });
    expect(events.filter((event) => event.type === "progress")).toHaveLength(0);
    for (const willRetry of [true, true, false]) {
      client.emit("error", { threadId: "thr_1", turnId, error, willRetry });
      expect(runtime.getSession("s1")?.activeTurnId).toBe(turnId);
      expect(events.at(-1)).toMatchObject({
        type: "progress", sessionId: "s1", turnId, severity: "warning", append: false,
        activityId: `commentary:runtime-error:${turnId}`,
        text: `${willRetry ? "运行请求出错，Agent 正在重试" : "运行请求失败，等待 Agent 返回最终状态"}：${fullError}`,
      });
    }
    expect(events.some((event) => event.type === "turn_failed" || event.type === "turn_completed")).toBe(false);
    expect(log.warn).toHaveBeenCalledWith(expect.objectContaining({ turnId, willRetry: true, error: fullError }),
      "App Server reported a turn error.");
    client.emit("item/agentMessage/delta", { threadId: "thr_1", turnId, itemId: "answer", delta: "Recovered" });
    client.emit("turn/completed", { threadId: "thr_1", turn: { id: turnId, status, error: status === "failed" ? error : null } });
    expect(runtime.getSession("s1")?.activeTurnId).toBeUndefined();
    expect(events.at(-1)).toMatchObject(status === "failed"
      ? { type: "turn_failed", message: fullError }
      : { type: "turn_completed", finalResponse: "Recovered" });
    const count = events.length;
    client.emit("error", { threadId: "thr_1", turnId, error, willRetry: true });
    client.emit("turn/completed", { threadId: "thr_1", turn: { id: turnId, status, error } });
    expect(events).toHaveLength(count);
  });

  test("preserves failure details when synchronizing and inspecting a remote turn", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    const events: RuntimeEvent[] = [];
    runtime.onEvent((event) => events.push(event));
    await runtime.createSession({ localSessionId: "s1", agentName: "codex", cwd: process.cwd(), permissionMode: "auto" });
    const turnId = await runtime.startTurn("s1", "hello");
    client.readResult = { thread: { id: "thr_1", status: { type: "idle" }, turns: [{
      id: turnId, status: "failed", items: [],
      error: { message: "Request failed", additionalDetails: "HTTP 429: rate_limit_reached" },
    }] } };
    await runtime.synchronizeSession("s1");
    expect(events.at(-1)).toMatchObject({ type: "turn_failed", message: "Request failed\n\nHTTP 429: rate_limit_reached" });
    await expect(runtime.readRemoteSession("thr_1")).resolves.toMatchObject({
      lastError: "Request failed\n\nHTTP 429: rate_limit_reached", lastTurnStatus: "failed",
    });
  });

  test.each(["network", "401", "404", "503"])("keeps model fallback warnings visible for %s failures", async (failure) => {
    const client = new FakeAppServerClient();
    client.configResult = { config: { model_providers: { custom: { base_url: "https://provider.example/v1" } } } };
    const fetchMock = vi.fn(async () => {
      if (failure === "network") throw new TypeError("fetch failed");
      return new Response("failed", { status: Number(failure) });
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const runtime = new CodexRuntime(provider(client), logger());
      const result = await runtime.listModelsWithStatus("custom", "current");
      expect(result.models.map((model) => model.id)).toEqual(["current"]);
      expect(result.warning).toContain("服务可用性未确认");
      expect(result.warning).toContain(failure === "network" ? "无法连接" : failure);
      const catalog = client.modelListResult;
      client.modelListResult = { data: [] };
      await expect(runtime.listModelsWithStatus("custom")).rejects.toThrow();
      client.modelListResult = catalog;
      fetchMock.mockImplementation(async () => new Response(JSON.stringify({ data: [{ id: "online" }] })));
      expect(await runtime.listModelsWithStatus("custom", "current")).toEqual({
        models: [expect.objectContaining({ id: "online" })],
      });
      expect((await runtime.listModelsWithStatus("openai")).warning).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("treats a new unmaterialized task as empty without masking pagination failures", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    client.turnListErrors.push(new AppServerRequestError("thread/turns/list", -32600,
      "thread empty is not materialized yet; thread/turns/list is unavailable before first user message"));
    expect((await runtime.readRemoteSession("empty")).completedTurns).toEqual([]);
    client.turnListErrors.push(new AppServerRequestError("thread/turns/list", -32601, "Unknown method"));
    await expect(runtime.listRemoteTurnSummaries("empty", { limit: 10 })).rejects.toThrow("Unknown method");
    expect(client.requests.filter((r) => r.method === "thread/read")).toEqual([
      { method: "thread/read", params: { threadId: "empty", includeTurns: false } },
    ]);
  });

  test("exports paginated prompts and final answers without tools, reasoning, or active Turns", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    const answer = "long answer".repeat(2_000);
    client.turnListResults.push(
      { data: [{ id: "active", status: "inProgress" }, { id: "last", status: "completed" }], nextCursor: null },
      { data: [{ id: "first", status: "completed", items: [
        { type: "userMessage", content: [{ type: "text", text: "first prompt" }, { type: "image", url: "excluded" }] },
        { type: "reasoning", text: "private reasoning" },
        { type: "agentMessage", phase: "commentary", text: "progress" },
        { type: "commandExecution", output: "huge output" },
        { type: "agentMessage", phase: "final_answer", text: answer },
      ] }], nextCursor: "page2" },
      { data: [{ id: "failed", status: "failed", items: [{ type: "userMessage", content: [{ type: "text", text: "excluded failed prompt" }] }] }, { id: "last", status: "completed", items: [
        { type: "userMessage", content: [{ type: "text", text: "second prompt" }] },
        { type: "userMessage", content: [{ type: "text", text: "steered prompt" }] },
        { type: "agentMessage", text: "legacy final" },
      ] }, { id: "active", status: "inProgress" }], nextCursor: "unused" },
    );
    const turns = [];
    for await (const turn of runtime.readConversation("source")) turns.push(turn);
    expect(turns).toEqual([
      { turnId: "first", messages: [{ role: "user", text: "first prompt" }, { role: "assistant", text: answer }] },
      { turnId: "last", messages: [{ role: "user", text: "second prompt" }, { role: "user", text: "steered prompt" }, { role: "assistant", text: "legacy final" }] },
    ]);
    expect(client.requests.every((request) => request.method === "thread/turns/list")).toBe(true);
    expect(client.requests.at(-1)?.params).toEqual({ threadId: "source", cursor: "page2", limit: 50, sortDirection: "asc", itemsView: "summary" });
  });

  test("conversation export respects an explicit boundary and rejects repeated cursors and missing anchors", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    const collect = async () => {
      const turns = [];
      for await (const turn of runtime.readConversation("source", "anchor")) turns.push(turn);
      return turns;
    };
    client.turnListResults.push({ data: [{ id: "anchor", status: "completed", items: [] }, { id: "later", status: "completed", items: [] }], nextCursor: null });
    expect(await collect()).toEqual([{ turnId: "anchor", messages: [] }]);
    client.turnListResults.push({ data: [], nextCursor: "repeat" }, { data: [], nextCursor: "repeat" });
    await expect(collect()).rejects.toThrow("repeated");
    client.turnListResults.push({ data: [], nextCursor: null });
    await expect(collect()).rejects.toThrow("截止轮次");
    client.turnListResults.push({ data: [{ id: "anchor", status: "inProgress" }], nextCursor: null });
    await expect(collect()).rejects.toThrow("历史发生变化");
  });

  test("reads an unloaded Codex task's current disk usage from its persisted rollout", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-indexed-rollout-"));
    const getClient = vi.fn();
    const runtime = new CodexRuntime({ getClient, close: vi.fn(),
      getAgentFamily: () => "codex", getCodexHome: () => home }, logger());
    try {
      const archived = path.join(home, "archived_sessions");
      fs.mkdirSync(archived);
      const rollout = path.join(archived, "completed.jsonl");
      fs.writeFileSync(rollout, "completed\n");
      const database = new Database(path.join(home, "state_5.sqlite"));
      try {
        database.exec("CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT)");
        database.prepare("INSERT INTO threads VALUES (?, ?)").run("completed", rollout);
      } finally {
        database.close();
      }

      expect(runtime.getSession("task")).toBeUndefined();
      expect(runtime.getSessionStorageBytes("task", "completed")).toBe(10);
      fs.appendFileSync(rollout, "done\n");
      expect(runtime.getSessionStorageBytes("task", "completed")).toBe(15);
      expect(runtime.getSessionStorageBytes("task", "unknown")).toBeUndefined();
      expect(getClient).not.toHaveBeenCalled();
    } finally {
      runtime.close();
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  test.each([["keep", "cancelled", 2], [null, "first", 0]] as const)(
    "reverts a paginated thread in place through %s, excluding the following turn", async (lastTurnId, beforeTurnId, count) => {
      const client = new FakeAppServerClient();
      client.resumeResult = { thread: { id: "original", historyMode: "paginated" } };
      client.turnListResults.push(
        { data: [{ id: "head", status: "completed" }, { id: "cancelled", status: "interrupted" }], nextCursor: "older" },
        { data: [{ id: "keep", status: "completed" }, { id: "first", status: "completed" }] },
      );
      const runtime = new CodexRuntime(provider(client), logger());
      const task = { localSessionId: "s", remoteSessionId: "original" };
      await runtime.resumeSession({ ...task, agentName: "codex", cwd: process.cwd(), permissionMode: "auto" });
      await expect(runtime.revertSession({ ...task, lastTurnId, expectedHeadTurnId: "head" })).resolves.toMatchObject(task);
      expect(client.requests.at(-1)).toEqual({ method: "thread/revert", params: { threadId: "original", beforeTurnId } });
      expect(runtime.getSession("s")).toMatchObject({ ...task, turnCount: count });
      runtime.close();
    });

  test("native Reset rejects stale history and ambiguous errors, and falls back only on unsupported servers", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    const task = { localSessionId: "s", remoteSessionId: "original", agentName: "codex", cwd: process.cwd(), permissionMode: "auto" as const };
    const request = { ...task, lastTurnId: "keep", expectedHeadTurnId: "head" };
    client.resumeResult = { thread: { id: "original", historyMode: "legacy" } };
    await runtime.resumeSession(task);
    expect(await runtime.revertSession(request)).toBeUndefined();
    client.resumeResult = { thread: { id: "original", historyMode: "paginated" } };
    await runtime.resumeSession(task);
    client.readResult = { thread: { turns: [{ id: "keep", status: "completed" }, { id: "head", status: "completed" }] } };
    await expect(runtime.revertSession({ ...request, expectedHeadTurnId: "stale" })).rejects.toThrow("历史已变化");
    await expect(runtime.revertSession({ ...request, lastTurnId: "missing" })).rejects.toThrow("历史已变化");
    await expect(runtime.revertSession({ ...request, lastTurnId: null, editingTurnId: "head" })).rejects.toThrow("历史不完整");
    expect(client.requests.some(r => r.method === "thread/revert")).toBe(false);
    client.revertError = new AppServerRequestError("thread/revert", -32601, "Method not found");
    expect(await runtime.revertSession(request)).toBeUndefined();
    client.revertError = new Error("timeout");
    await expect(runtime.revertSession(request)).rejects.toThrow("timeout");
    runtime.close();
  });

  test("counts paginated Turns and reads rollout disk usage without loading full history", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-metrics-"));
    const rolloutPath = path.join(directory, "rollout.jsonl");
    const header = JSON.stringify({ type: "session_meta", payload: {
      id: "large", history_mode: "paginated", history_base: { thread_id: "parent", end_byte_offset: 900_000 },
    } }) + "\n";
    fs.writeFileSync(rolloutPath, header + "x".repeat(12_345));
    try {
      const client = new FakeAppServerClient();
      client.readResult = { thread: { id: "large", name: "Large task", path: rolloutPath } };
      client.turnListResults.push(
        {
          data: Array.from({ length: 100 }, (_, index) => ({ id: `turn_${123 - index}`, status: "completed" })),
          nextCursor: "page_2",
        },
        {
          data: Array.from({ length: 23 }, (_, index) => ({ id: `turn_${23 - index}`, status: "completed" })),
          nextCursor: null,
        },
      );
      const runtime = new CodexRuntime(provider(client), logger());

      await expect(runtime.readRemoteSessionMetrics("large")).resolves.toEqual({
        turnCount: 123,
        storageBytes: 900_000 + Buffer.byteLength(header) + 12_345,
      });
      expect(client.requests).toEqual([
        { method: "thread/read", params: { threadId: "large", includeTurns: false } },
        {
          method: "thread/turns/list",
          params: { threadId: "large", limit: 100, sortDirection: "desc", itemsView: "summary" },
        },
        {
          method: "thread/turns/list",
          params: {
            threadId: "large", cursor: "page_2", limit: 100, sortDirection: "desc", itemsView: "summary",
          },
        },
      ]);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  test("uses TraeX's explicit updated_at sorting without a failed Codex-protocol probe", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime({ ...provider(client), getAgentFamily: () => "traex" }, logger());
    await runtime.listRemoteSessions();
    expect(client.requests).toEqual([{ method: "thread/list", params: expect.objectContaining({ sortKey: "updated_at" }) }]);
  });

  test("status fetches one full turn while metadata fetches none, even with thousands of turns", async () => {
    const client = new FakeAppServerClient();
    client.readResult = { thread: {
      id: "large", status: { type: "idle" },
      turns: Array.from({ length: 2_000 }, (_, i) => ({
        id: `turn_${i}`, status: "completed",
        items: [{ type: "agentMessage", phase: "final_answer", text: `Result ${i}` }],
      })),
    } };
    const runtime = new CodexRuntime(provider(client), logger());
    expect((await runtime.readRemoteSession("large", "metadata")).lastTurnId).toBeUndefined();
    expect(client.requests.map((r) => r.method)).toEqual(["thread/read"]);
    const result = await runtime.readRemoteSession("large", "latest-full");
    expect(result.finalResponse).toBe("Result 1999");
    expect(result.completedTurns).toHaveLength(1);
    expect(client.requests.at(-1)).toEqual({
      method: "thread/turns/list",
      params: { threadId: "large", limit: 1, sortDirection: "desc", itemsView: "full" },
    });
  });

  test("refreshes only the current thread and retries once when turn/start rejects a stale cwd", async () => {
    const client = new FakeAppServerClient();
    const testLogger = logger();
    const runtime = new CodexRuntime(provider(client), testLogger);
    await runtime.createSession({
      localSessionId: "s1",
      agentName: "codex",
      cwd: "/Volumes/Work/project",
      permissionMode: "auto",
    });
    client.turnStartErrors.push(new AppServerRequestError(
      "turn/start",
      -32602,
      "invalid cwd: No such file or directory (os error 2)",
    ));

    await expect(runtime.startTurn("s1", "continue")).resolves.toBe("turn_1");

    expect(client.requests.map((request) => request.method)).toEqual([
      "thread/start",
      "turn/start",
      "thread/resume",
      "turn/start",
    ]);
    expect(testLogger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: "s1", cwd: "/Volumes/Work/project" }),
      "App Server rejected the task working directory; refreshing the current thread before retrying.",
    );
  });

  test("sends text and local images as Codex app-server user input blocks", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    await runtime.createSession({
      localSessionId: "s1",
      agentName: "codex",
      cwd: process.cwd(),
      permissionMode: "auto",
    });

    const turnId = await runtime.startTurn("s1", {
      text: "检查这张截图",
      localImagePaths: ["D:\\captures\\screen.png"],
    });
    await runtime.steerTurn("s1", turnId, {
      text: "再看这张",
      localImagePaths: ["D:\\captures\\detail.jpg"],
    });

    expect(client.requests.find((request) => request.method === "turn/start")?.params).toEqual(
      expect.objectContaining({
        input: [
          { type: "text", text: "检查这张截图", text_elements: [] },
          { type: "localImage", path: "D:\\captures\\screen.png" },
        ],
      }),
    );
    expect(client.requests.find((request) => request.method === "turn/steer")?.params).toEqual(
      expect.objectContaining({
        input: [
          { type: "text", text: "再看这张", text_elements: [] },
          { type: "localImage", path: "D:\\captures\\detail.jpg" },
        ],
      }),
    );
  });

  test("adds DPI-aware Windows screenshot instructions to every thread lifecycle request", async () => {
    const client = new FakeAppServerClient();
    let disconnect: ((error: Error) => void) | undefined;
    const runtime = new CodexRuntime({
      getClient: async () => client,
      close: vi.fn(),
      onDisconnect: (listener) => {
        disconnect = listener;
        return () => { disconnect = undefined; };
      },
    }, logger());

    await runtime.createSession({
      localSessionId: "created",
      agentName: "codex",
      cwd: process.cwd(),
      permissionMode: "auto",
    });
    client.resumeResults.push({ thread: { id: "thr_restored" }, model: "gpt-test", reasoningEffort: "medium" });
    await runtime.resumeSession({
      localSessionId: "restored",
      remoteSessionId: "thr_restored",
      agentName: "codex",
      cwd: process.cwd(),
      permissionMode: "auto",
    });
    await runtime.startTurn("created", "first");
    disconnect?.(new Error("process exited"));
    await runtime.startTurn("created", "second");

    const lifecycleRequests = client.requests.filter(
      (request) => request.method === "thread/start" || request.method === "thread/resume",
    );
    expect(lifecycleRequests).toHaveLength(3);
    for (const request of lifecycleRequests) {
      expect(request.params).toEqual(expect.objectContaining({
        developerInstructions: expect.stringContaining("SetProcessDpiAwarenessContext"),
      }));
      const instructions = (request.params as { developerInstructions: string }).developerInstructions;
      expect(instructions).toContain("-4");
      expect(instructions).toContain("specific window");
      expect(instructions).toContain("DwmGetWindowAttribute");
      expect(instructions).toContain("DWMWA_EXTENDED_FRAME_BOUNDS");
      expect(instructions).toContain("GetWindowRect");
      expect(instructions).toContain("UI Automation");
      expect(instructions).toContain("bitmap dimensions");
    }
  });

  test("starts generated Codex task directories with projectless workspace metadata", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    const workspaceRoot = path.join(os.homedir(), "Documents", "Codex");
    const cwd = path.join(workspaceRoot, "2026-07-15", "new-chat");

    await runtime.createSession({
      localSessionId: "projectless",
      agentName: "codex",
      cwd,
      permissionMode: "auto",
    });

    const request = client.requests.find((item) => item.method === "thread/start");
    expect(request?.params).toEqual(expect.objectContaining({
      cwd,
      threadSource: "user",
      developerInstructions: expect.stringMatching(/Projectless Chat[\s\S]*outputs/),
    }));
    expect(request?.params).not.toHaveProperty("runtimeWorkspaceRoots");
  });

  test("allows slow App Server session lifecycle requests to finish", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());

    await runtime.createSession({
      localSessionId: "slow-start",
      agentName: "traex",
      cwd: process.cwd(),
      permissionMode: "auto",
    });
    client.resumeResult = { thread: { id: "thr_slow" }, model: "gpt-test", reasoningEffort: "medium" };
    await runtime.resumeSession({
      localSessionId: "slow-resume",
      remoteSessionId: "thr_slow",
      agentName: "traex",
      cwd: process.cwd(),
      permissionMode: "auto",
    });

    expect(client.timeouts).toContainEqual({ method: "thread/start", timeoutMs: 60_000 });
    expect(client.timeouts).toContainEqual({ method: "thread/resume", timeoutMs: 60_000 });
  });

  test("archives a remote App Server thread and releases its loaded session", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    await runtime.createSession({
      localSessionId: "archive-local",
      agentName: "codex",
      cwd: process.cwd(),
      permissionMode: "auto",
    });

    await runtime.archiveRemoteSession("thr_1");

    expect(client.requests).toContainEqual({
      method: "thread/archive",
      params: { threadId: "thr_1" },
    });
    expect(runtime.getSession("archive-local")).toBeUndefined();
  });

  test.each([false, true])("releases an explicitly known empty task without a materialized rollout (loaded=%s)", async (loaded) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-archive-empty-"));
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    try {
      if (loaded) {
        client.startResult = { thread: { id: "empty" }, model: "gpt-test", reasoningEffort: "medium" };
        await runtime.createSession({ localSessionId: "local", agentName: "codex", cwd: home, permissionMode: "auto" });
        client.requests = [];
      }
      client.readResult = { thread: {
        id: "empty", preview: "", forkedFromId: null, status: { type: "notLoaded" },
        path: path.join(home, "missing.jsonl"),
      } };
      client.archiveErrors.push(new AppServerRequestError("thread/archive", -32600, "no rollout found for thread id empty"));
      // The controller's persisted empty-task evidence must also work after a service restart.
      await runtime.archiveRemoteSession("empty", { allowUnmaterialized: true });
      expect(client.requests.map((request) => request.method)).toEqual([
        "thread/archive", "thread/read", "thread/unsubscribe",
      ]);
      expect(client.requests).toContainEqual({ method: "thread/read", params: { threadId: "empty", includeTurns: false } });
      expect(runtime.getSession("local")).toBeUndefined();
    } finally {
      runtime.close();
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  test.each([
    "no opt-in", "timeout", "permission", "fork", "history", "active", "unknown status",
    "unknown origin", "existing rollout", "recorded turn", "unsubscribe failure", "unsubscribe unknown",
  ])("refuses the empty-archive fallback for %s", async (scenario) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-archive-guard-"));
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    try {
      const file = path.join(home, "rollout.jsonl");
      client.startResult = { thread: { id: "thr_1" }, model: "gpt-test", reasoningEffort: "medium" };
      await runtime.createSession({ localSessionId: "local", agentName: "codex", cwd: home, permissionMode: "auto" });
      if (scenario === "recorded turn") {
        const turnId = await runtime.startTurn("local", "a real prompt");
        client.emit("turn/completed", { threadId: "thr_1", turn: { id: turnId, status: "completed" } });
      }
      client.requests = [];
      client.readResult = { thread: {
        id: "thr_1", preview: scenario === "history" ? "previous prompt" : "",
        forkedFromId: scenario === "fork" ? "parent" : scenario === "unknown origin" ? undefined : null,
        status: { type: scenario === "active" ? "active" : scenario === "unknown status" ? undefined : "notLoaded" },
        path: file,
      } };
      if (scenario === "existing rollout") fs.writeFileSync(file, "historical content");
      const error = scenario === "timeout" ? new Error("App Server request timed out: thread/archive")
        : new AppServerRequestError("thread/archive", -32600,
          scenario === "permission" ? "permission denied" : "no rollout found for thread id thr_1");
      client.archiveErrors.push(error);
      if (scenario === "unsubscribe failure") client.unsubscribeErrors.push(new Error("unsubscribe failed"));
      if (scenario === "unsubscribe unknown") client.unsubscribeResult = { status: "busy" };
      await expect(runtime.archiveRemoteSession("thr_1", { allowUnmaterialized: scenario !== "no opt-in" })).rejects.toThrow();
      expect(runtime.getSession("local")).toBeDefined();
      if (!scenario.startsWith("unsubscribe")) {
        expect(client.requests.some((request) => request.method === "thread/unsubscribe")).toBe(false);
      }
      expect(client.requests.some((request) => ["thread/turns/list", "turn/start", "thread/resume", "thread/fork"].includes(request.method))).toBe(false);
      if (scenario === "existing rollout") expect(fs.readFileSync(file, "utf8")).toBe("historical content");
    } finally {
      runtime.close();
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  test("releases the shared App Server only when idle unless forced", async () => {
    const client = new FakeAppServerClient();
    const release = vi.fn(async () => undefined);
    const runtime = new CodexRuntime({ ...provider(client), release }, logger());
    const events: RuntimeEvent[] = [];
    runtime.onEvent((event) => events.push(event));
    await runtime.createSession({
      localSessionId: "release-local",
      agentName: "codex",
      cwd: process.cwd(),
      permissionMode: "auto",
    });
    await runtime.startTurn("release-local", "keep working");

    await expect(runtime.release()).resolves.toEqual({
      status: "busy",
      activeSessionIds: ["release-local"],
    });
    expect(release).not.toHaveBeenCalled();

    await expect(runtime.release({ force: true })).resolves.toEqual({ status: "released" });
    expect(release).toHaveBeenCalledOnce();
    expect(events).toContainEqual({
      type: "turn_cancelled",
      sessionId: "release-local",
      turnId: "turn_1",
      message: "Task interrupted because Agent Bot released the App Server.",
    });

    await runtime.startTurn("release-local", "resume through Agent Bot");
    expect(client.requests.slice(-2).map((request) => request.method)).toEqual([
      "thread/resume",
      "turn/start",
    ]);
  });

  test("forks a thread through the requested completed turn", async () => {
    const client = new FakeAppServerClient();
    client.forkResult = {
      thread: { id: "thr_forked", name: "Forked task" },
      model: "gpt-test",
      reasoningEffort: "high",
    };
    const runtime = new CodexRuntime(provider(client), logger());

    const session = await runtime.forkSession({
      localSessionId: "forked_local",
      remoteSessionId: "thr_source",
      lastTurnId: "turn_anchor",
      agentName: "codex",
      cwd: process.cwd(),
      title: "Forked task（分支 1）",
      modelProvider: "azure",
      model: "gpt-test",
      reasoningEffort: "high",
      permissionMode: "auto",
    });

    expect(session).toMatchObject({
      localSessionId: "forked_local",
      remoteSessionId: "thr_forked",
      title: "Forked task（分支 1）",
    });
    expect(client.requests).toContainEqual({
      method: "thread/fork",
      params: expect.objectContaining({
        threadId: "thr_source",
        lastTurnId: "turn_anchor",
        excludeTurns: true,
        cwd: process.cwd(),
        modelProvider: "azure",
        model: "gpt-test",
        threadSource: "user",
        approvalPolicy: "never",
        sandbox: "danger-full-access",
      }),
    });
    expect(client.timeouts).toContainEqual({
      method: "thread/fork",
      timeoutMs: 0,
    });
    expect(client.requests).toContainEqual({
      method: "thread/name/set",
      params: { threadId: "thr_forked", name: "Forked task（分支 1）" },
    });
  });

  test("does not retry a fork with a full-history response when excludeTurns is rejected", async () => {
    const client = new FakeAppServerClient();
    client.forkErrors.push(new AppServerRequestError(
      "thread/fork",
      -32602,
      "Invalid params",
      { detail: "unknown field `excludeTurns`" },
    ));
    const testLogger = logger();
    const runtime = new CodexRuntime(provider(client), testLogger);

    await expect(runtime.forkSession({
      localSessionId: "fallback_local",
      remoteSessionId: "thr_source",
      lastTurnId: "turn_anchor",
      agentName: "codex",
      cwd: process.cwd(),
      permissionMode: "auto",
    })).rejects.toThrow("Invalid params");

    const requests = client.requests.filter((request) => request.method === "thread/fork");
    expect(requests).toHaveLength(1);
    expect(requests[0]?.params).toEqual(expect.objectContaining({ excludeTurns: true }));
  });

  test("does not retry a fork after an ambiguous failure", async () => {
    const client = new FakeAppServerClient();
    client.forkErrors.push(new Error("App Server connection closed."));
    const runtime = new CodexRuntime(provider(client), logger());

    await expect(runtime.forkSession({
      localSessionId: "failed_local",
      remoteSessionId: "thr_source",
      lastTurnId: "turn_anchor",
      agentName: "codex",
      cwd: process.cwd(),
      permissionMode: "auto",
    })).rejects.toThrow("App Server connection closed");

    expect(client.requests.filter((request) => request.method === "thread/fork")).toHaveLength(1);
  });

  test("sets an explicit title immediately after creating a thread", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());

    const session = await runtime.createSession({
      localSessionId: "titled_local",
      agentName: "codex",
      cwd: process.cwd(),
      title: "  修复   会话列表  ",
      permissionMode: "auto",
    });

    expect(client.requests).toContainEqual({
      method: "thread/name/set",
      params: { threadId: "thr_1", name: "修复 会话列表" },
    });
    expect(session.title).toBe("修复 会话列表");
  });

  test("renames a thread through thread/name/set", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    await runtime.createSession({
      localSessionId: "renamed_local",
      agentName: "codex",
      cwd: process.cwd(),
      permissionMode: "auto",
    });

    await runtime.setTitle("renamed_local", "  Renamed   task  ");

    expect(client.requests).toContainEqual({
      method: "thread/name/set",
      params: { threadId: "thr_1", name: "Renamed task" },
    });
    expect(runtime.getSession("renamed_local")?.title).toBe("Renamed task");
  });

  test("manages a persisted thread goal and adopts its automatic continuation turn", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    const events: RuntimeEvent[] = [];
    runtime.onEvent((event) => events.push(event));
    await runtime.createSession({
      localSessionId: "goal_local",
      agentName: "codex",
      cwd: process.cwd(),
      permissionMode: "auto",
    });

    await expect(runtime.getGoal("goal_local")).resolves.toBeUndefined();
    const goal = await runtime.setGoal("goal_local", {
      objective: "完成迁移并通过全部测试",
      status: "active",
    });
    expect(goal).toMatchObject({ objective: "完成迁移并通过全部测试", status: "active" });
    await runtime.setGoal("goal_local", { status: "paused" });

    client.emit("turn/started", {
      threadId: "thr_1",
      turn: { id: "goal_turn_1", status: "inProgress", startedAt: 42 },
    });
    expect(events).toContainEqual({
      type: "turn_started",
      sessionId: "goal_local",
      turnId: "goal_turn_1",
      startedAt: 42_000,
    });

    await expect(runtime.clearGoal("goal_local")).resolves.toBe(true);
    expect(client.requests).toContainEqual({
      method: "thread/goal/get",
      params: { threadId: "thr_1" },
    });
    expect(client.requests).toContainEqual({
      method: "thread/goal/set",
      params: { threadId: "thr_1", objective: "完成迁移并通过全部测试", status: "active" },
    });
    expect(client.requests).toContainEqual({
      method: "thread/goal/set",
      params: { threadId: "thr_1", status: "paused" },
    });
    expect(client.requests).toContainEqual({
      method: "thread/goal/clear",
      params: { threadId: "thr_1" },
    });
  });

  test("reports only the inherited prefix plus current fork growth during compaction", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-fork-compaction-"));
    const rollout = path.join(dir, "fork.jsonl");
    const client = new FakeAppServerClient();
    client.forkResult = {
      thread: { id: "thr_forked", path: rollout }, model: "gpt-test", reasoningEffort: "medium",
    };
    const input = {
      localSessionId: "s1", remoteSessionId: "thr_1", lastTurnId: "source_turn",
      agentName: "codex", cwd: dir, permissionMode: "auto" as const,
    };
    const runtime = new CodexRuntime(provider(client), logger());
    const resumed = new CodexRuntime(provider(client), logger());
    try {
      await runtime.forkSession(input);
      // The fork is allowed to return before the child rollout is materialized.
      const header = JSON.stringify({
        type: "session_meta",
        payload: { id: "thr_forked", history_mode: "paginated",
          history_base: { thread_id: "thr_1", end_byte_offset: 64_000 } },
      }) + "\n";
      fs.writeFileSync(rollout, header);
      const turnId = await runtime.startTurn("s1", "Continue the fork");
      const events: RuntimeEvent[] = [];
      runtime.onEvent((event) => events.push(event));
      const item = { type: "contextCompaction", id: "compact_1" };
      const before = runtime.getSessionStorageBytes("s1", "thr_forked");
      client.emit("item/started", { threadId: "thr_forked", turnId, item });
      const growth = '{"type":"compacted"}\n';
      fs.appendFileSync(rollout, growth);
      const after = runtime.getSessionStorageBytes("s1", "thr_forked");
      client.emit("item/completed", { threadId: "thr_forked", turnId, item });
      expect(before).toBe(64_000 + Buffer.byteLength(header));
      expect(after).toBe(64_000 + Buffer.byteLength(header + growth));
      expect(events.filter((event) => event.type === "context_compaction")).toMatchObject([
        { phase: "started", storageBytes: before },
        { phase: "completed", storageBytes: after },
      ]);
      // A restart can recover the same baseline without Agent Bot metadata or another Fork.
      client.resumeResult = client.forkResult;
      await resumed.resumeSession({ ...input, remoteSessionId: "thr_forked", activeTurnId: turnId });
      const resumedEvents: RuntimeEvent[] = [];
      resumed.onEvent((event) => resumedEvents.push(event));
      client.emit("item/started", { threadId: "thr_forked", turnId, item: { ...item, id: "compact_2" } });
      expect(resumedEvents).toContainEqual(expect.objectContaining({
        type: "context_compaction", storageBytes: 64_000 + Buffer.byteLength(header + growth),
      }));
      expect(client.requests.some(({ method }) => method === "thread/turns/list")).toBe(false);
    } finally {
      resumed.close();
      runtime.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("creates a thread and emits active turn deltas and completion", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    const events: RuntimeEvent[] = [];
    runtime.onEvent((event) => events.push(event));

    const session = await runtime.createSession({
      localSessionId: "s1",
      agentName: "codex",
      cwd: process.cwd(),
      permissionMode: "auto",
    });
    const turnId = await runtime.startTurn("s1", "inspect the repo");
    expect(client.requests.find((request) => request.method === "turn/start")?.params).toEqual(
      expect.objectContaining({ effort: "medium", summary: "auto" }),
    );
    client.emit("item/started", {
      threadId: "thr_1", turnId,
      item: { type: "agentMessage", id: "item_1", phase: "final_answer" },
    });
    client.emit("item/agentMessage/delta", {
      threadId: "thr_1",
      turnId,
      itemId: "item_1",
      delta: "hello",
    });
    client.emit("thread/tokenUsage/updated", {
      threadId: "thr_1",
      turnId,
      tokenUsage: {
        total: { inputTokens: 98_765, cachedInputTokens: 90_000, outputTokens: 500, totalTokens: 99_265 },
        last: { inputTokens: 12_345, cachedInputTokens: 10_000, outputTokens: 100, totalTokens: 12_445 },
        modelContextWindow: 200_000,
      },
    });
    client.emit("item/started", {
      threadId: "thr_1",
      turnId,
      startedAtMs: 1_000,
      item: { type: "contextCompaction", id: "compact_1" },
    });
    client.emit("item/completed", {
      threadId: "thr_1",
      turnId,
      completedAtMs: 3_500,
      item: { type: "contextCompaction", id: "compact_1" },
    });
    client.emit("item/started", {
      threadId: "thr_1",
      turnId,
      item: { type: "commandExecution", id: "command_1", command: "npm test", status: "inProgress" },
    });
    client.emit("item/commandExecution/outputDelta", {
      threadId: "thr_1",
      turnId,
      itemId: "command_1",
      delta: "running tests\n",
    });
    client.emit("turn/completed", {
      threadId: "thr_1",
      turn: { id: turnId, status: "completed", durationMs: 1200 },
    });

    expect(session.remoteSessionId).toBe("thr_1");
    expect(session.reasoningEffort).toBe("medium");
    expect(events).toContainEqual(expect.objectContaining({ type: "agent_text_delta", text: "hello", turnId }));
    expect(events).toContainEqual({
      type: "token_usage_updated",
      sessionId: "s1",
      turnId,
      lastTokens: 2_445,
      cumulativeTokens: 9_265,
      lastTotalTokens: 12_445,
      cumulativeTotalTokens: 99_265,
      lastCachedTokens: 10_000,
      cumulativeCachedTokens: 90_000,
      contextTokens: 12_445,
    });
    expect(events).toContainEqual({
      type: "context_compaction",
      sessionId: "s1",
      turnId,
      phase: "started",
      compactionId: "compact_1",
      timestampMs: 1_000,
      turnCount: 1,
      storageBytes: undefined,
    });
    expect(events).toContainEqual({
      type: "context_compaction",
      sessionId: "s1",
      turnId,
      phase: "completed",
      compactionId: "compact_1",
      timestampMs: 3_500,
      turnCount: 1,
      storageBytes: undefined,
    });
    expect(events).toContainEqual(expect.objectContaining({
      type: "tool_started",
      turnId,
      tool: expect.objectContaining({ id: "command_1", status: "running" }),
    }));
    expect(events).toContainEqual({
      type: "tool_output_delta",
      sessionId: "s1",
      turnId,
      toolId: "command_1",
      delta: "running tests\n",
    });
    expect(events).toContainEqual(
      expect.objectContaining({ type: "turn_completed", finalResponse: "hello", durationMs: 1200 }),
    );
  });

  test("routes commentary messages to the timeline and keeps only final-answer text in the response", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    const events: RuntimeEvent[] = [];
    runtime.onEvent((event) => events.push(event));
    await runtime.createSession({
      localSessionId: "s1",
      agentName: "codex",
      cwd: process.cwd(),
      permissionMode: "auto",
    });
    const turnId = await runtime.startTurn("s1", "explain it");

    client.emit("item/started", {
      threadId: "thr_1",
      turnId,
      item: { type: "agentMessage", id: "commentary_1", text: "", phase: "commentary" },
    });
    client.emit("item/agentMessage/delta", {
      threadId: "thr_1",
      turnId,
      itemId: "commentary_1",
      delta: "我先检查官方文档。",
    });
    client.emit("item/started", {
      threadId: "thr_1",
      turnId,
      item: { type: "agentMessage", id: "final_1", text: "", phase: "final_answer" },
    });
    client.emit("item/agentMessage/delta", {
      threadId: "thr_1",
      turnId,
      itemId: "final_1",
      delta: "这是最终结论。",
    });
    client.emit("turn/completed", {
      threadId: "thr_1",
      turn: { id: turnId, status: "completed" },
    });

    expect(events).toContainEqual({
      type: "progress",
      sessionId: "s1",
      turnId,
      activityId: "commentary:commentary_1",
      text: "我先检查官方文档。",
      append: true,
    });
    expect(events).not.toContainEqual(expect.objectContaining({
      type: "agent_text_delta",
      text: "我先检查官方文档。",
    }));
    expect(events).toContainEqual(expect.objectContaining({
      type: "agent_text_delta",
      text: "这是最终结论。",
    }));
    expect(events).toContainEqual(expect.objectContaining({
      type: "turn_completed",
      finalResponse: "这是最终结论。",
    }));
  });

  test("suggests switching models when a completed turn reports the code-mode stdout failure", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    const events: RuntimeEvent[] = [];
    runtime.onEvent((event) => events.push(event));
    await runtime.createSession({
      localSessionId: "s1",
      agentName: "traex",
      cwd: process.cwd(),
      permissionMode: "auto",
      model: "gpt-5.6-sol",
    });
    const turnId = await runtime.startTurn("s1", "run it");

    client.emit("item/agentMessage/delta", {
      threadId: "thr_1",
      turnId,
      itemId: "final_1",
      delta: "The command failed: code-mode host closed its stdout",
    });
    client.emit("turn/completed", {
      threadId: "thr_1",
      turn: { id: turnId, status: "completed" },
    });

    expect(events).toContainEqual(expect.objectContaining({
      type: "turn_completed",
      finalResponse: [
        "The command failed: code-mode host closed its stdout",
        "> 当前模型 `gpt-5.6-sol` 的本地工具执行通道异常。请发送 `/model` 切换到其他模型后重试。",
      ].join("\n\n"),
    }));
  });

  test("suggests switching models when snapshot recovery reports malformed exec input", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    const events: RuntimeEvent[] = [];
    runtime.onEvent((event) => events.push(event));
    await runtime.createSession({
      localSessionId: "s1",
      agentName: "traex",
      cwd: process.cwd(),
      permissionMode: "auto",
      model: "gpt-5.6-luna",
    });
    await runtime.startTurn("s1", "run it");
    client.readResult = {
      thread: {
        id: "thr_1",
        status: { type: "idle" },
        turns: [{
          id: "turn_1",
          status: "completed",
          items: [{
            type: "agentMessage",
            id: "final",
            phase: "final_answer",
            text: "exec expects an object containing raw JavaScript in `input`",
          }],
        }],
      },
    };

    await runtime.synchronizeSession("s1");

    expect(events).toContainEqual(expect.objectContaining({
      type: "turn_completed",
      finalResponse: [
        "exec expects an object containing raw JavaScript in `input`",
        "> 当前模型 `gpt-5.6-luna` 的本地工具执行通道异常。请发送 `/model` 切换到其他模型后重试。",
      ].join("\n\n"),
    }));
  });

  test("does not add model guidance for ordinary command failures", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    const events: RuntimeEvent[] = [];
    runtime.onEvent((event) => events.push(event));
    await runtime.createSession({
      localSessionId: "s1",
      agentName: "traex",
      cwd: process.cwd(),
      permissionMode: "auto",
      model: "gpt-5.6-sol",
    });
    const turnId = await runtime.startTurn("s1", "run it");

    client.emit("item/agentMessage/delta", {
      threadId: "thr_1",
      turnId,
      itemId: "final_1",
      delta: "The command exited with code 1.",
    });
    client.emit("turn/completed", {
      threadId: "thr_1",
      turn: { id: turnId, status: "completed" },
    });

    expect(events).toContainEqual(expect.objectContaining({
      type: "turn_completed",
      finalResponse: "The command exited with code 1.",
    }));
  });

  test("turns generated image items into a deliverable final response", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    const events: RuntimeEvent[] = [];
    runtime.onEvent((event) => events.push(event));
    await runtime.createSession({
      localSessionId: "s1",
      agentName: "codex",
      cwd: process.cwd(),
      permissionMode: "auto",
    });
    const turnId = await runtime.startTurn("s1", "generate an avatar");
    const imagePath = path.resolve("generated avatar.png");

    client.emit("item/completed", {
      threadId: "thr_1",
      turnId,
      completedAtMs: 1234,
      item: {
        type: "imageGeneration",
        id: "generated_1",
        status: "completed",
        revisedPrompt: "A square profile avatar",
        result: "large-base64-result",
        savedPath: imagePath,
      },
    });
    client.emit("turn/completed", {
      threadId: "thr_1",
      turn: { id: turnId, status: "completed" },
    });

    expect(events).toContainEqual(expect.objectContaining({
      type: "tool_updated",
      turnId,
      tool: expect.objectContaining({ kind: "image_generation", imagePath }),
    }));
    expect(events).toContainEqual(expect.objectContaining({
      type: "turn_completed",
      turnId,
      finalResponse: `![生成图片 1](<${imagePath.replaceAll("\\", "/")}>)`,
    }));
  });

  test("persists a selected effort in runtime state and exposes model effort metadata", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    await runtime.createSession({
      localSessionId: "s1",
      agentName: "codex",
      cwd: process.cwd(),
      permissionMode: "auto",
      reasoningEffort: "high",
    });

    await runtime.setReasoningEffort("s1", "low");
    expect(runtime.getSession("s1")?.reasoningEffort).toBe("low");
    await expect(runtime.listModels()).resolves.toEqual([
      expect.objectContaining({
        id: "gpt-test",
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: [
          { value: "low", description: "Fast" },
          { value: "medium", description: "Balanced" },
        ],
      }),
    ]);
  });

  test("uses the model default when a new thread omits reasoning effort", async () => {
    const client = new FakeAppServerClient();
    client.startResult = { thread: { id: "thr_1" }, model: "gpt-test", reasoningEffort: null };
    const runtime = new CodexRuntime(provider(client), logger());

    const session = await runtime.createSession({
      localSessionId: "s1",
      agentName: "codex",
      cwd: process.cwd(),
      permissionMode: "auto",
    });

    expect(session.reasoningEffort).toBe("medium");
  });

  test("uses the Codex-configured default Provider when starting without an override", async () => {
    const client = new FakeAppServerClient();
    client.startResult = {
      thread: { id: "thr_default_provider" },
      modelProvider: "codex-default",
      model: "gpt-test",
      reasoningEffort: "medium",
    };
    const runtime = new CodexRuntime(provider(client), logger());

    const session = await runtime.createSession({
      localSessionId: "default-provider",
      agentName: "codex",
      cwd: process.cwd(),
      permissionMode: "auto",
    });

    const request = client.requests.find((item) => item.method === "thread/start");
    expect(request?.params).not.toHaveProperty("modelProvider");
    expect(session.modelProvider).toBe("codex-default");
  });

  test("lists configured Providers and applies unified execution settings", async () => {
    const client = new FakeAppServerClient();
    client.configResult = {
      config: {
        model_provider: "openai",
        model_providers: {
          openai: { name: "OpenAI" },
          azure: { name: "Azure OpenAI", env_key: "SECRET_MUST_NOT_BE_EXPOSED" },
        },
      },
    };
    client.startResult = {
      thread: { id: "thr_settings" },
      modelProvider: "openai",
      model: "gpt-test",
      reasoningEffort: "medium",
    };
    client.resumeResult = {
      thread: { id: "thr_settings" },
      modelProvider: "azure",
      model: "gpt-test",
      reasoningEffort: "medium",
    };
    const runtime = new CodexRuntime(provider(client), logger());
    await runtime.createSession({
      localSessionId: "settings",
      agentName: "codex",
      cwd: process.cwd(),
      permissionMode: "auto",
    });

    await expect(runtime.listModelProviders()).resolves.toEqual([
      { id: "openai", displayName: "OpenAI", isDefault: true },
      { id: "azure", displayName: "Azure OpenAI" },
    ]);
    client.readResult = { thread: { id: "thr_settings", preview: "existing task", status: { type: "idle" } } };
    const session = await runtime.setExecutionSettings("settings", {
      modelProvider: "azure",
      model: "gpt-test",
      reasoningEffort: "high",
      permissionMode: "confirm",
    });

    expect(client.requests).toContainEqual({
      method: "thread/resume",
      params: expect.objectContaining({
        threadId: "thr_settings",
        modelProvider: "azure",
        model: "gpt-test",
        approvalPolicy: "on-request",
        sandbox: "workspace-write",
      }),
    });
    expect(session).toMatchObject({
      modelProvider: "azure",
      model: "gpt-test",
      reasoningEffort: "high",
      permissionMode: "confirm",
    });
  });

  test("keeps the built-in OpenAI Provider available beside custom Codex Providers", async () => {
    const client = new FakeAppServerClient();
    client.configResult = {
      config: {
        model_providers: {
          ai_coding: { name: "AI Coding" },
        },
      },
    };
    const runtime = new CodexRuntime({
      ...provider(client),
      getAgentFamily: () => "codex",
    }, logger());

    await expect(runtime.listModelProviders()).resolves.toEqual([
      { id: "openai", displayName: "OpenAI", isDefault: true },
      { id: "ai_coding", displayName: "AI Coding" },
    ]);
  });

  test.each([
    ["traex", "trae"], ["traex", " trae "], ["traex", undefined], ["codex", "openai"],
  ] as const)("uses the complete native catalog for %s Provider %s", async (family, modelProvider) => {
    const client = new FakeAppServerClient();
    client.configResult = { config: { model_provider: null, model_providers: {} } };
    client.modelListResult = { data: [
      { id: "first-model", displayName: "First Model", isDefault: true },
      {
        id: "current-model", displayName: "Current Model", isDefault: false,
        supportedReasoningEfforts: [{ reasoningEffort: "high", description: "Thorough" }],
        defaultReasoningEffort: "high",
      },
      { id: "other-model", displayName: "Other Model", isDefault: false },
    ] };
    const log = logger();
    const runtime = new CodexRuntime({ ...provider(client), getAgentFamily: () => family }, log);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    try {
      const models = await runtime.listModels(modelProvider, "current-model");
      expect(models.map((model) => model.id)).toEqual(["first-model", "current-model", "other-model"]);
      expect(models[0]).toMatchObject({ displayName: "First Model", isDefault: true });
      expect(models[1]).toMatchObject({
        displayName: "Current Model", isDefault: false, defaultReasoningEffort: "high",
        supportedReasoningEfforts: [{ value: "high", description: "Thorough" }],
      });
      expect(client.requests).toEqual([{ method: "model/list", params: family === "traex" ? { forceRefresh: true } : {} }]);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(log.warn).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      runtime.close();
    }
  });

  test.each([
    ["codex", "azure"], ["traex", "azure"], ["traex", "openai"], ["codex", "trae"],
  ] as const)("lists only models returned by %s custom Provider %s", async (family, providerId) => {
    const client = new FakeAppServerClient();
    client.configResult = {
      config: {
        model_providers: {
          [providerId]: { name: "Azure OpenAI", base_url: "https://azure.example/v1", env_key: "AZURE_TOKEN" },
        },
      },
    };
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      data: [{ id: "azure-only", is_default: true }],
    }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const runtime = new CodexRuntime({
        ...provider(client),
        getAgentFamily: () => family,
        getEnvironmentVariable: (name) => name === "AZURE_TOKEN" ? "azure-secret" : undefined,
      }, logger());

      await expect(runtime.listModels(providerId)).resolves.toEqual([{
        id: "azure-only",
        isDefault: true,
        supportedReasoningEfforts: [],
      }]);
      expect(client.requests.map((request) => request.method)).toEqual(["config/read", "model/list"]);
      const fetchCalls = fetchMock.mock.calls as unknown as Array<[URL, RequestInit?]>;
      const headers = new Headers(fetchCalls[0]?.[1]?.headers);
      expect(headers.get("authorization")).toBe("Bearer azure-secret");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test.each(["codex", "traex"] as const)("keeps a custom Provider on %s usable without a model list", async (family) => {
    const client = new FakeAppServerClient();
    client.configResult = {
      config: {
        model_providers: {
          single: { name: "Single Model", base_url: "https://single.example/v1" },
        },
      },
    };
    vi.stubGlobal("fetch", vi.fn(async () => new Response("not found", { status: 404 })));
    try {
      const runtime = new CodexRuntime({
        ...provider(client),
        getAgentFamily: () => family,
      }, logger());

      await expect(runtime.listModels("single", "single-default")).resolves.toEqual([{
        id: "single-default",
        isDefault: true,
        supportedReasoningEfforts: [],
      }]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("does not add the Codex OpenAI Provider to TraeX", async () => {
    const client = new FakeAppServerClient();
    client.configResult = {
      config: {
        model_providers: {
          trae: { name: "Trae" },
        },
      },
    };
    const runtime = new CodexRuntime({
      ...provider(client),
      getAgentFamily: () => "traex",
    }, logger());

    await expect(runtime.listModelProviders()).resolves.toEqual([
      { id: "trae", displayName: "Trae" },
    ]);
  });

  test("resume ignores history and historical notifications", async () => {
    const client = new FakeAppServerClient();
    client.resumeResult = {
      thread: {
        id: "thr_1",
        turns: [{ id: "old", items: [{ type: "agentMessage", id: "old_i", text: "already sent" }] }],
      },
      model: "gpt-test",
    };
    const runtime = new CodexRuntime(provider(client), logger());
    const events: RuntimeEvent[] = [];
    runtime.onEvent((event) => events.push(event));

    await runtime.resumeSession({
      localSessionId: "s1",
      remoteSessionId: "thr_1",
      agentName: "codex",
      cwd: process.cwd(),
      permissionMode: "auto",
    });
    client.emit("item/agentMessage/delta", {
      threadId: "thr_1",
      turnId: "old",
      itemId: "old_i",
      delta: "already sent",
    });

    expect(events).toEqual([]);
  });

  test("steers and interrupts the active turn", async () => {
    const client = new FakeAppServerClient();
    const log = logger();
    const runtime = new CodexRuntime(provider(client), log);
    await runtime.createSession({
      localSessionId: "s1",
      agentName: "codex",
      cwd: process.cwd(),
      permissionMode: "auto",
    });
    const turnId = await runtime.startTurn("s1", "build it");

    await runtime.steerTurn("s1", turnId, "also update docs");
    await runtime.cancelTurn("s1", turnId);

    expect(client.requests).toContainEqual(
      expect.objectContaining({ method: "turn/steer", params: expect.objectContaining({ expectedTurnId: turnId }) }),
    );
    expect(client.requests).toContainEqual(
      expect.objectContaining({ method: "turn/interrupt", params: { threadId: "thr_1", turnId } }),
    );
    expect(client.timeouts).toContainEqual({ method: "turn/steer", timeoutMs: 10_000 });
    expect(client.timeouts).toContainEqual({ method: "turn/interrupt", timeoutMs: 10_000 });
    expect(log.info).toHaveBeenCalledWith(
      { sessionId: "s1", threadId: "thr_1", turnId },
      "App Server accepted the turn interrupt request.",
    );
  });

  test("reconciles a stale active turn and recovers the latest completed result", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    const events: RuntimeEvent[] = [];
    runtime.onEvent((event) => events.push(event));
    await runtime.createSession({
      localSessionId: "s1",
      agentName: "codex",
      cwd: process.cwd(),
      permissionMode: "auto",
    });
    await runtime.startTurn("s1", "monitor it");
    client.readResult = {
      thread: {
        id: "thr_1",
        status: { type: "idle" },
        turns: [
          { id: "turn_1", status: "completed", items: [], startedAt: 10, durationMs: 100 },
          {
            id: "turn_2",
            status: "completed",
            startedAt: 20,
            durationMs: 250,
            items: [{ type: "agentMessage", id: "final", phase: "final_answer", text: "最新执行结果" }],
          },
        ],
      },
    };

    await runtime.synchronizeSession("s1");

    expect(runtime.getSession("s1")?.activeTurnId).toBeUndefined();
    expect(events).toContainEqual({ type: "turn_cancelled", sessionId: "s1", turnId: "turn_1" });
    expect(events).toContainEqual({ type: "turn_started", sessionId: "s1", turnId: "turn_2", startedAt: 20_000 });
    expect(events).toContainEqual({
      type: "turn_completed",
      sessionId: "s1",
      turnId: "turn_2",
      finalResponse: "最新执行结果",
      durationMs: 250,
    });
  });

  test("recovers generated images from a completed thread snapshot", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    const events: RuntimeEvent[] = [];
    runtime.onEvent((event) => events.push(event));
    await runtime.createSession({
      localSessionId: "s1",
      agentName: "codex",
      cwd: process.cwd(),
      permissionMode: "auto",
    });
    await runtime.startTurn("s1", "generate an avatar");
    const imagePath = path.resolve("recovered avatar.png");
    client.readResult = {
      thread: {
        id: "thr_1",
        status: { type: "idle" },
        turns: [{
          id: "turn_1",
          status: "completed",
          startedAt: 10,
          items: [{
            type: "imageGeneration",
            status: "completed",
            savedPath: imagePath,
          }],
        }],
      },
    };

    await runtime.synchronizeSession("s1");

    expect(events).toContainEqual(expect.objectContaining({
      type: "turn_completed",
      turnId: "turn_1",
      finalResponse: `![生成图片 1](<${imagePath.replaceAll("\\", "/")}>)`,
    }));
  });

  test("tracks a live Codex turn that supersedes the locally active turn", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    const events: RuntimeEvent[] = [];
    runtime.onEvent((event) => events.push(event));
    await runtime.createSession({ localSessionId: "s1", agentName: "codex", cwd: process.cwd(), permissionMode: "auto" });
    await runtime.startTurn("s1", "start");

    const newerStartedAt = Math.floor(Date.now() / 1_000) + 1;
    client.emit("turn/started", {
      threadId: "thr_1",
      turn: { id: "turn_2", status: "inProgress", startedAt: newerStartedAt, items: [] },
    });
    client.emit("item/started", {
      threadId: "thr_1",
      turnId: "turn_2",
      item: { type: "agentMessage", id: "final_2", phase: "final_answer" },
    });
    client.emit("item/agentMessage/delta", {
      threadId: "thr_1",
      turnId: "turn_2",
      itemId: "final_2",
      delta: "done",
    });
    client.emit("turn/completed", {
      threadId: "thr_1",
      turn: { id: "turn_2", status: "completed" },
    });

    expect(events).toContainEqual({ type: "turn_cancelled", sessionId: "s1", turnId: "turn_1" });
    expect(events).toContainEqual({
      type: "turn_started",
      sessionId: "s1",
      turnId: "turn_2",
      startedAt: newerStartedAt * 1_000,
    });
    expect(events).toContainEqual(expect.objectContaining({
      type: "turn_completed",
      turnId: "turn_2",
      finalResponse: "done",
    }));
    expect(runtime.getSession("s1")?.activeTurnId).toBeUndefined();
  });

  test("ignores a replayed historical turn start while a newer turn is active", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    const events: RuntimeEvent[] = [];
    runtime.onEvent((event) => events.push(event));
    await runtime.createSession({
      localSessionId: "s1",
      agentName: "codex",
      cwd: process.cwd(),
      permissionMode: "auto",
    });
    await runtime.startTurn("s1", "start");
    events.length = 0;

    client.emit("turn/started", {
      threadId: "thr_1",
      turn: { id: "historical_turn", status: "inProgress", startedAt: 1, items: [] },
    });

    expect(runtime.getSession("s1")?.activeTurnId).toBe("turn_1");
    expect(events).toEqual([]);
  });

  test("ignores replayed events for the terminal turn known at resume time", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    const events: RuntimeEvent[] = [];
    runtime.onEvent((event) => events.push(event));
    await runtime.resumeSession({
      localSessionId: "s1",
      remoteSessionId: "thr_1",
      agentName: "codex",
      cwd: process.cwd(),
      permissionMode: "auto",
      lastTurnId: "completed_turn",
      lastTurnStatus: "completed",
    });

    client.emit("turn/started", {
      threadId: "thr_1",
      turn: { id: "completed_turn", status: "inProgress", startedAt: 1, items: [] },
    });
    client.emit("turn/completed", {
      threadId: "thr_1",
      turn: { id: "completed_turn", status: "completed" },
    });

    expect(runtime.getSession("s1")?.activeTurnId).toBeUndefined();
    expect(events).toEqual([]);
  });

  test("reconciles an idle thread status notification when completion was missed", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    const events: RuntimeEvent[] = [];
    runtime.onEvent((event) => events.push(event));
    await runtime.createSession({ localSessionId: "s1", agentName: "codex", cwd: process.cwd(), permissionMode: "auto" });
    await runtime.startTurn("s1", "start");
    client.readResult = {
      thread: {
        id: "thr_1",
        status: { type: "idle" },
        turns: [{
          id: "turn_1",
          status: "completed",
          startedAt: 1,
          durationMs: 50,
          items: [{ type: "agentMessage", phase: "final_answer", text: "recovered" }],
        }],
      },
    };

    client.emit("thread/status/changed", { threadId: "thr_1", status: { type: "idle" } });

    await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
      type: "turn_completed",
      turnId: "turn_1",
      finalResponse: "recovered",
    })));
  });

  test.each(["codex", "traex"])("applies both permission policies on the next %s turn without restarting or replacing the thread", async (agentName) => {
    const client = new FakeAppServerClient();
    const connection = provider(client);
    const runtime = new CodexRuntime(connection, logger());
    const workspacePolicy = { type: "workspaceWrite", writableRoots: [path.join(process.cwd(), "extra")],
      networkAccess: true, excludeTmpdirEnvVar: true, excludeSlashTmp: true };
    client.startResult = { thread: { id: "thr_1" }, model: "gpt-test", reasoningEffort: "medium", sandbox: workspacePolicy };
    const session = await runtime.createSession({ localSessionId: "s1", agentName, cwd: process.cwd(), permissionMode: "confirm" });
    client.requests = [];
    const first = await runtime.startTurn("s1", "first");
    await runtime.setPermissionMode("s1", "auto");
    expect(session.activeTurnId).toBe(first);
    await runtime.steerTurn("s1", first, "continue");
    expect(client.requests.map((r) => r.method)).toEqual(["turn/start", "turn/steer"]);
    expect(client.requests[1]?.params).not.toHaveProperty("sandboxPolicy");
    const finish = (id: string) => client.emit("turn/completed", { threadId: "thr_1", turn: { id, status: "completed" } });
    finish(first);
    client.nextTurnId = "turn_2";
    const second = await runtime.startTurn("s1", "second");
    finish(second);
    await runtime.setPermissionMode("s1", "confirm");
    client.nextTurnId = "turn_3";
    await runtime.startTurn("s1", "third");
    expect(client.requests.filter((r) => r.method === "turn/start").map((r) => {
      const p = r.params as Record<string, unknown>;
      return { threadId: p.threadId, approvalPolicy: p.approvalPolicy, sandboxPolicy: p.sandboxPolicy };
    })).toEqual([
      { threadId: "thr_1", approvalPolicy: "on-request", sandboxPolicy: workspacePolicy },
      { threadId: "thr_1", approvalPolicy: "never", sandboxPolicy: { type: "dangerFullAccess" } },
      { threadId: "thr_1", approvalPolicy: "on-request", sandboxPolicy: workspacePolicy },
    ]);
    expect(client.requests.every((r) => r.method === "turn/start" || r.method === "turn/steer")).toBe(true);
    expect(session.remoteSessionId).toBe("thr_1");
    expect(connection.close).not.toHaveBeenCalled();
    runtime.close();
  });

  test.each([false, true])("resolves and caches workspace settings when an auto task first switches to confirm (configured=%s)", async (configured) => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    const cwd = process.cwd();
    const roots = [path.join(cwd, "extra")];
    client.configResult = { config: configured ? { sandbox_workspace_write: { writable_roots: roots, network_access: true,
      exclude_tmpdir_env_var: true, exclude_slash_tmp: true } } : {} };
    await runtime.createSession({ localSessionId: "s1", agentName: "codex", cwd, permissionMode: "auto" });
    client.requests = [];
    await runtime.setPermissionMode("s1", "confirm");
    for (const id of ["turn_1", "turn_2"]) {
      client.nextTurnId = id;
      await runtime.startTurn("s1", "run");
      expect(client.requests.at(-1)).toMatchObject({ method: "turn/start", params: { approvalPolicy: "on-request",
        sandboxPolicy: { type: "workspaceWrite", writableRoots: configured ? roots : [], networkAccess: configured,
          excludeTmpdirEnvVar: configured, excludeSlashTmp: configured } } });
      client.emit("turn/completed", { threadId: "thr_1", turn: { id, status: "completed" } });
    }
    expect(client.requests.filter((r) => r.method === "config/read")).toEqual([
      { method: "config/read", params: { cwd, includeLayers: false } },
    ]);
    expect(client.requests.map((r) => r.method)).toEqual(["config/read", "turn/start", "turn/start"]);
    runtime.close();
  });

  test("does not start a turn with stale full access when workspace configuration is invalid", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    await runtime.createSession({ localSessionId: "s1", agentName: "codex", cwd: process.cwd(), permissionMode: "auto" });
    await runtime.setPermissionMode("s1", "confirm");
    client.requests = [];
    client.configResult = { config: { sandbox_workspace_write: { network_access: "false" } } };
    await expect(runtime.startTurn("s1", "run")).rejects.toThrow();
    expect(client.requests.map((r) => r.method)).toEqual(["config/read"]);
    expect(runtime.getSession("s1")?.activeTurnId).toBeUndefined();
    runtime.close();
  });

  test.each(["start", "resume", "fork"])("passes selected projects through thread/%s and turn/start without replacing configured roots", async (operation) => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    const cwd = process.cwd(), second = path.join(cwd, "second"), third = path.join(cwd, "third"), configured = path.join(cwd, "configured");
    const runtimeWorkspaceRoots = [cwd, second, third];
    const sandbox = { type: "workspaceWrite", writableRoots: [configured, second], networkAccess: true,
      excludeTmpdirEnvVar: true, excludeSlashTmp: false };
    const response = { thread: { id: "thr_multi" }, model: "gpt-test", reasoningEffort: "medium", sandbox };
    client.startResult = client.resumeResult = client.forkResult = response;
    const input = { localSessionId: "multi", agentName: "codex", cwd, runtimeWorkspaceRoots, permissionMode: "confirm" as const };
    if (operation === "resume") await runtime.resumeSession({ ...input, remoteSessionId: "thr_multi" });
    else if (operation === "fork") await runtime.forkSession({ ...input, remoteSessionId: "thr_original", lastTurnId: "source_turn" });
    else await runtime.createSession(input);
    expect(client.requests.find((r) => r.method === "thread/" + operation)?.params).toMatchObject({ cwd, runtimeWorkspaceRoots });
    await runtime.startTurn("multi", "continue");
    expect(client.requests.at(-1)).toMatchObject({ method: "turn/start", params: { cwd, runtimeWorkspaceRoots,
      sandboxPolicy: { ...sandbox, writableRoots: [configured, second, third] } } });
  });

  test.each(["resume", "fork"])("uses the %s response's workspace policy without extra config or history reads", async (operation) => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    const sandboxPolicy = { type: "workspaceWrite", writableRoots: [], networkAccess: false,
      excludeTmpdirEnvVar: true, excludeSlashTmp: false };
    const response = { thread: { id: "thr_restored" }, model: "gpt-test", reasoningEffort: "medium", sandbox: sandboxPolicy };
    client.resumeResult = response;
    client.forkResult = response;
    const input = { localSessionId: "s1", remoteSessionId: operation === "resume" ? "thr_restored" : "thr_source", agentName: "codex",
      cwd: process.cwd(), permissionMode: "confirm" as const };
    if (operation === "resume") await runtime.resumeSession(input);
    else await runtime.forkSession({ ...input, lastTurnId: "source_turn" });
    client.requests = [];
    await runtime.startTurn("s1", "continue");
    expect(client.requests).toEqual([{ method: "turn/start", params: expect.objectContaining({
      threadId: "thr_restored", approvalPolicy: "on-request", sandboxPolicy,
    }) }]);
    runtime.close();
  });

  test("refreshes workspace policy on a cwd retry and does not drop sandbox restrictions when rejected", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    const firstPolicy = { type: "workspaceWrite", writableRoots: [], networkAccess: true,
      excludeTmpdirEnvVar: false, excludeSlashTmp: false };
    const updatedPolicy = { ...firstPolicy, networkAccess: false, excludeTmpdirEnvVar: true };
    client.startResult = { thread: { id: "thr_1" }, model: "gpt-test", reasoningEffort: "medium", sandbox: firstPolicy };
    client.resumeResult = { thread: { id: "thr_1" }, sandbox: updatedPolicy };
    await runtime.createSession({ localSessionId: "s1", agentName: "codex", cwd: process.cwd(), permissionMode: "confirm" });
    client.requests = [];
    client.turnStartErrors.push(new AppServerRequestError("turn/start", -32602, "invalid cwd: missing directory"));
    await runtime.startTurn("s1", "run");
    expect(client.requests.map((r) => r.method)).toEqual(["turn/start", "thread/resume", "turn/start"]);
    expect(client.requests[0]?.params).toMatchObject({ sandboxPolicy: firstPolicy });
    expect(client.requests[2]?.params).toMatchObject({ sandboxPolicy: updatedPolicy });
    client.emit("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } });
    client.requests = [];
    client.turnStartErrors.push(new AppServerRequestError("turn/start", -32602, "sandbox policy rejected"));
    await expect(runtime.startTurn("s1", "retry")).rejects.toThrow("sandbox policy rejected");
    expect(client.requests).toEqual([{ method: "turn/start", params: expect.objectContaining({ sandboxPolicy: updatedPolicy }) }]);
    expect(runtime.getSession("s1")?.activeTurnId).toBeUndefined();
    runtime.close();
  });

  test("does not start a turn when reading the workspace config fails", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    await runtime.createSession({ localSessionId: "s1", agentName: "codex", cwd: process.cwd(), permissionMode: "auto" });
    await runtime.setPermissionMode("s1", "confirm");
    const request = client.request.bind(client);
    vi.spyOn(client, "request").mockImplementation(async (method, params, timeoutMs) => {
      if (method === "config/read") throw new Error("config unavailable");
      return request(method, params, timeoutMs);
    });
    client.requests = [];
    await expect(runtime.startTurn("s1", "run")).rejects.toThrow("config unavailable");
    expect(client.requests).toEqual([]);
    expect(runtime.getSession("s1")?.activeTurnId).toBeUndefined();
    runtime.close();
  });

  test("auto approvals accept immediately and confirm approvals wait for a response", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    await runtime.createSession({
      localSessionId: "s1",
      agentName: "codex",
      cwd: process.cwd(),
      permissionMode: "auto",
    });
    const auto = await client.invokeRequest("item/commandExecution/requestApproval", 7, {
      threadId: "thr_1",
      turnId: "turn_1",
      command: "npm test",
    });
    expect(auto).toEqual({ decision: "accept" });

    await runtime.setPermissionMode("s1", "confirm");
    const events: RuntimeEvent[] = [];
    runtime.onEvent((event) => events.push(event));
    const pending = client.invokeRequest("item/commandExecution/requestApproval", 8, {
      threadId: "thr_1",
      turnId: "turn_1",
      command: "npm test",
    });
    await vi.waitFor(() => expect(events.some((event) => event.type === "approval_requested")).toBe(true));
    await runtime.respondToApproval("s1", "8", "acceptForSession");
    await expect(pending).resolves.toEqual({ decision: "acceptForSession" });
  });

  test("marks execution unknown on App Server exit and resumes before the next explicit turn", async () => {
    const client = new FakeAppServerClient();
    let disconnect: ((error: Error) => void) | undefined;
    const runtime = new CodexRuntime({
      getClient: async () => client,
      close: vi.fn(),
      onDisconnect: (listener) => {
        disconnect = listener;
        return () => { disconnect = undefined; };
      },
    }, logger());
    const events: RuntimeEvent[] = [];
    runtime.onEvent((event) => events.push(event));
    await runtime.createSession({ localSessionId: "s1", agentName: "codex", cwd: process.cwd(), permissionMode: "auto" });
    await runtime.startTurn("s1", "first");

    disconnect?.(new Error("process exited"));
    expect(events).toContainEqual(expect.objectContaining({ type: "turn_status_unknown", message: expect.stringContaining("process exited") }));
    expect(events.some((event) => event.type === "turn_failed")).toBe(false);
    expect(runtime.getSession("s1")?.activeTurnId).toBeUndefined();

    await runtime.startTurn("s1", "second");
    const methods = client.requests.map((request) => request.method);
    expect(methods.slice(-2)).toEqual(["thread/resume", "turn/start"]);
  });

  test("prefers a generated thread name and falls back to the thread preview", async () => {
    const client = new FakeAppServerClient();
    client.startResult = {
      thread: { id: "thr_1", name: "Generated title", preview: "First prompt" },
      model: "gpt-test",
      reasoningEffort: "medium",
    };
    client.resumeResult = {
      thread: { id: "thr_2", name: null, preview: "Restored first prompt", turns: [] },
      model: "gpt-test",
      reasoningEffort: "medium",
    };
    const runtime = new CodexRuntime(provider(client), logger());

    const created = await runtime.createSession({
      localSessionId: "created",
      agentName: "codex",
      cwd: process.cwd(),
      permissionMode: "auto",
    });
    const resumed = await runtime.resumeSession({
      localSessionId: "resumed",
      remoteSessionId: "thr_2",
      agentName: "codex",
      cwd: process.cwd(),
      permissionMode: "auto",
    });

    expect(created.title).toBe("Generated title");
    expect(resumed.title).toBe("Restored first prompt");
  });

  test("prefers a thread preview to a date placeholder without setting the remote name", async () => {
    const client = new FakeAppServerClient();
    const input = { localSessionId: "workspace", agentName: "codex", cwd: process.cwd(), permissionMode: "auto" as const };
    const fallbackTitle = "新任务 (12-15)";
    client.startResult = { thread: { id: "thr_ws", preview: "first prompt" }, model: "gpt-test", reasoningEffort: "medium" };
    const runtime = new CodexRuntime(provider(client), logger());
    const created = await runtime.createSession({ ...input, fallbackTitle });
    expect(created.title).toBe("first prompt");
    expect(client.requests.some(request => request.method === "thread/name/set")).toBe(false);

    client.resumeResult = { thread: { id: "thr_ws", preview: "first prompt", turns: [] }, model: "gpt-test", reasoningEffort: "medium" };
    const restored = await new CodexRuntime(provider(client), logger()).resumeSession({
      ...input, remoteSessionId: "thr_ws", fallbackTitle,
    });
    expect(restored.title).toBe("first prompt");
    expect((await new CodexRuntime(provider(client), logger()).resumeSession({
      ...input, remoteSessionId: "thr_ws", title: "Saved title",
    })).title).toBe("Saved title");
    client.startResult = { thread: { id: "thr_named", name: "Generated task name", preview: "first prompt" },
      model: "gpt-test", reasoningEffort: "medium" };
    expect((await runtime.createSession({ ...input, localSessionId: "other", fallbackTitle })).title).toBe("Generated task name");
    expect(client.requests.some(request => request.method === "thread/name/set")).toBe(false);
  });

  test("updates task metadata from a thread name notification without an active turn", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    const events: RuntimeEvent[] = [];
    runtime.onEvent((event) => events.push(event));
    await runtime.createSession({
      localSessionId: "s1",
      agentName: "codex",
      cwd: process.cwd(),
      title: "Prompt fallback",
      permissionMode: "auto",
    });

    client.emit("thread/name/updated", { threadId: "thr_1", threadName: "Updated title" });
    client.emit("thread/name/updated", { threadId: "thr_1", threadName: "   " });

    expect(runtime.getSession("s1")?.title).toBe("Updated title");
    expect(events).toContainEqual({
      type: "session_metadata_updated",
      sessionId: "s1",
      title: "Updated title",
    });
    expect(events.filter((event) => event.type === "session_metadata_updated")).toHaveLength(1);
  });

  test("reads title-only metadata without loading thread turns", async () => {
    const client = new FakeAppServerClient();
    client.readResult = { thread: { id: "thr_1", name: null, preview: "  Legacy\n task  " } };
    const runtime = new CodexRuntime(provider(client), logger());

    await expect(runtime.readSessionMetadata("thr_1")).resolves.toEqual({ title: "Legacy task" });
    expect(client.requests).toContainEqual({
      method: "thread/read",
      params: { threadId: "thr_1", includeTurns: false },
    });
  });

  test("inspects thread activity without loading turns", async () => {
    const client = new FakeAppServerClient();
    client.readResult = {
      thread: {
        id: "large_thread",
        status: { type: "active" },
      },
    };
    const runtime = new CodexRuntime(provider(client), logger());

    await expect(runtime.inspectRemoteSessionActivity("large_thread")).resolves.toEqual({
      active: true,
    });
    expect(client.requests).toContainEqual({
      method: "thread/read",
      params: { threadId: "large_thread", includeTurns: false },
    });
    expect(client.timeouts).toContainEqual({
      method: "thread/read",
      timeoutMs: 5_000,
    });
  });

  test("uses the TraeX rollout sidecar to inspect an idle external writer", async () => {
    const client = new FakeAppServerClient();
    const rollout = path.resolve("rollout-2026-12-16-thread.jsonl");
    const runtime = new CodexRuntime({ ...provider(client), getAgentFamily: () => "traex" }, logger());
    client.readResult = { thread: { id: "thread", path: rollout, status: { type: "notLoaded" } } };
    await expect(runtime.inspectRemoteSessionActivity("thread")).resolves.toEqual({ active: false, writerLockPath: rollout + ".lock" });
    await expect(runtime.inspectRemoteSessionActivity("different")).resolves.toEqual({ active: false });
    expect(client.requests.filter(request => request.method === "thread/read").every(request =>
      (request.params as { includeTurns?: boolean }).includeTurns === false)).toBe(true);
  });

  test("reads the latest external user Prompt from a bounded summary page, including interrupted turns", async () => {
    const client = new FakeAppServerClient();
    client.turnListResults.push({ data: [
      { id: "latest", status: "interrupted", items: [
        { type: "userMessage", content: [{ type: "text", text: "Start" }] },
        { type: "userMessage", content: [{ type: "text", text: "Latest follow-up" }] },
      ] },
      { id: "old", status: "completed", items: [{ type: "userMessage", content: [{ type: "text", text: "Old request" }] }] },
    ] });
    const runtime = new CodexRuntime(provider(client), logger());
    await expect(runtime.readRemoteLatestUserPrompt("thread")).resolves.toBe("Latest follow-up");
    expect(client.requests).toContainEqual({ method: "thread/turns/list",
      params: { threadId: "thread", limit: 4, sortDirection: "desc", itemsView: "summary" } });
    expect(client.requests.some(request => request.method === "thread/read")).toBe(false);
  });

  test("reports the in-memory turn id for activity owned by Agent Bot", async () => {
    const client = new FakeAppServerClient();
    client.readResult = {
      thread: {
        id: "thr_1",
        status: { type: "notLoaded" },
      },
    };
    const runtime = new CodexRuntime(provider(client), logger());
    await runtime.createSession({
      localSessionId: "s1",
      agentName: "codex",
      cwd: process.cwd(),
      permissionMode: "auto",
    });
    await runtime.startTurn("s1", "work");

    await expect(runtime.inspectRemoteSessionActivity("thr_1")).resolves.toEqual({
      active: true,
      activeTurnId: "turn_1",
    });
  });

  test("a restored activeTurnId and unfinished crash rollout do not imply a live execution", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-crash-runtime-"));
    const id = "00000000-0000-4000-8000-000000000001";
    const rollout = path.join(home, "rollout.jsonl");
    const client = new FakeAppServerClient();
    client.readResult = { thread: { id, status: { type: "notLoaded" }, turns: [{ id: "old-turn", status: "inProgress", items: [] }] } };
    client.resumeResult = { thread: { id }, model: "gpt-test", reasoningEffort: "high" };
    const runtime = new CodexRuntime({ ...provider(client), getCodexHome: () => home }, logger());
    try {
      fs.writeFileSync(rollout, JSON.stringify({ type: "event_msg", payload: { type: "task_started", turn_id: "old-turn" } }) + "\n");
      const db = new Database(path.join(home, "state_5.sqlite"));
      db.exec("CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT)");
      db.prepare("INSERT INTO threads VALUES (?, ?)").run(id, rollout);
      db.close();
      await expect(runtime.readRemoteSession(id)).resolves.toMatchObject({ status: "not_loaded", lastTurnStatus: "interrupted" });
      await runtime.resumeSession({ localSessionId: "restored", remoteSessionId: id, agentName: "codex", cwd: home, permissionMode: "auto", activeTurnId: "old-turn" });
      await expect(runtime.inspectRemoteSessionActivity(id)).resolves.toEqual({ active: false });
      await expect(runtime.synchronizeSession("restored")).resolves.toMatchObject({ activeTurnId: undefined, remoteSummary: { status: "not_loaded", lastTurnStatus: "interrupted" } });
    } finally {
      runtime.close();
      if (path.dirname(home) !== path.resolve(os.tmpdir()) || !path.basename(home).startsWith("agentbot-crash-runtime-")) throw new Error("Unsafe cleanup path");
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  test.each(["prepared", "resumed"] as const)("does not publish a %s saved turn ID as ownership of unknown remote activity", async (attachment) => {
    const client = new FakeAppServerClient();
    client.readResult = { thread: { id: "thr_1", status: { type: "active" } } };
    const runtime = new CodexRuntime(provider(client), logger());
    const input = { localSessionId: "s1", remoteSessionId: "thr_1", agentName: "codex", cwd: process.cwd(),
      permissionMode: "auto" as const, reasoningEffort: "high", activeTurnId: "saved-turn" };
    if (attachment === "prepared") await runtime.prepareSessionForSettings(input);
    else await runtime.resumeSession(input);
    client.requests = [];

    await expect(runtime.inspectRemoteSessionActivity("thr_1")).resolves.toEqual({ active: true });
    expect(runtime.getSession("s1")?.activeTurnId).toBe("saved-turn");
    expect(client.requests).toEqual([{ method: "thread/read", params: { threadId: "thr_1", includeTurns: false } }]);
    runtime.close();
  });

  test("local forgetting neither archives nor interrupts a remote thread", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    await runtime.createSession({ localSessionId: "s1", agentName: "codex", cwd: process.cwd(), permissionMode: "auto" });
    await runtime.startTurn("s1", "work");
    client.requests = [];
    runtime.forgetSession("s1");
    expect(runtime.getSession("s1")).toBeUndefined();
    expect(client.requests).toEqual([]);
  });

  test("does not overwrite the loaded App Server idle status with old unfinished rollout state", async () => {
    const client = new FakeAppServerClient();
    const active = vi.spyOn(CodexLocalActivityDetector.prototype, "activeThreads").mockResolvedValue(new Map([["thr_1", "old-turn"]]));
    const runtime = new CodexRuntime({ ...provider(client), getCodexHome: () => "missing-test-home" }, logger());
    try {
      client.readResult = { thread: { id: "thr_1", status: { type: "idle" }, turns: [{ id: "old-turn", status: "inProgress", items: [] }] } };
      await expect(runtime.readRemoteSession("thr_1")).resolves.toMatchObject({ status: "idle", lastTurnStatus: "interrupted" });
      await expect(runtime.inspectRemoteSessionActivity("thr_1")).resolves.toEqual({ active: false });
      expect(active).not.toHaveBeenCalled();
    } finally { active.mockRestore(); runtime.close(); }
  });

  test("does not adopt a different stale inProgress turn during reconciliation", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    await runtime.resumeSession({ localSessionId: "s1", remoteSessionId: "thr_1", agentName: "codex", cwd: process.cwd(), permissionMode: "auto", activeTurnId: "old-turn" });
    client.readResult = { thread: { id: "thr_1", status: { type: "notLoaded" }, turns: [{ id: "another-stale-turn", status: "inProgress", items: [] }] } };
    const events: RuntimeEvent[] = [];
    runtime.onEvent((event) => events.push(event));
    await expect(runtime.synchronizeSession("s1")).resolves.toMatchObject({ activeTurnId: undefined });
    expect(events).toEqual([{ type: "turn_cancelled", sessionId: "s1", turnId: "old-turn" }]);
  });

  test("discovers and inspects existing Codex sessions without resuming them", async () => {
    const client = new FakeAppServerClient();
    client.listResult = {
      data: [{
        id: "external_1",
        name: "Desktop task",
        preview: "first prompt",
        cwd: "D:\\work\\desktop",
        source: "vscode",
        createdAt: 80,
        updatedAt: 100,
        recencyAt: 90,
        status: { type: "notLoaded" },
        turns: [],
      }],
      nextCursor: "next",
    };
    client.readResult = {
      thread: {
        id: "external_1",
        name: "Desktop task",
        cwd: "D:\\work\\desktop",
        source: "vscode",
        updatedAt: 100,
        status: { type: "notLoaded" },
        turns: [{
          id: "turn_external",
          status: "completed",
          items: [
            { type: "userMessage", content: [{ type: "text", text: "Initial request" }] },
            { type: "commandExecution", status: "completed" },
            { type: "userMessage", content: [{ type: "text", text: "Latest follow-up" }] },
            { type: "mcpToolCall", status: "failed" },
            { type: "agentMessage", phase: "final_answer", text: "done" },
          ],
        }],
      },
    };
    const runtime = new CodexRuntime(provider(client), logger());

    await expect(runtime.listRemoteSessions({ searchTerm: "Desktop", limit: 10 })).resolves.toEqual({
      sessions: [expect.objectContaining({
        id: "external_1",
        title: "Desktop task",
        source: "vscode",
        createdAt: 80,
        recencyAt: 90,
        lastTurnStatus: "completed",
        lastUserPrompt: "Latest follow-up",
      })],
      nextCursor: "next",
    });
    await expect(runtime.readRemoteSession("external_1")).resolves.toEqual(expect.objectContaining({
      id: "external_1",
      lastTurnId: "turn_external",
      lastCompletedTurnId: "turn_external",
      lastTurnStatus: "completed",
      lastUserPrompt: "Latest follow-up",
      lastTurnToolCount: 2,
      lastTurnCompletedToolCount: 1,
      lastTurnFailedToolCount: 1,
      lastTurnRunningToolCount: 0,
      completedTurns: [expect.objectContaining({
        id: "turn_external",
        prompt: "Latest follow-up",
      })],
    }));
    expect(client.requests.filter((request) => request.method === "thread/resume")).toHaveLength(0);
    expect(client.requests).toContainEqual({
      method: "thread/read",
      params: { threadId: "external_1", includeTurns: false },
    });
    expect(client.requests).toContainEqual(expect.objectContaining({
      method: "thread/list",
      params: expect.objectContaining({
        searchTerm: "Desktop",
        limit: 10,
        sourceKinds: ["cli", "vscode", "exec", "appServer"],
      }),
    }));
  });

  test("Workspace preserves explicit child threads and checks the last turn independently of thread load state", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    client.listResult = { data: [
      { id: "child", source: { subAgent: { thread_spawn: { parent_thread_id: "parent", agent_nickname: "验收" } } } },
      { id: "nested", agentNickname: "检查", source: { subAgent: { threadSpawn: { parentThreadId: "child" } } } },
      { id: "fork", forkedFromId: "parent", source: "vscode" },
    ] };
    const { sessions } = await runtime.listRemoteSessions({ catalogue: true });
    expect(sessions.map(s => s.subagent)).toEqual([{ parentThreadId: "parent", nickname: "验收" },
      { parentThreadId: "child", nickname: "检查" }, undefined]);
    client.turnListResults.push({ data: [{ id: "work", status: "inProgress" }] },
      { data: [{ id: "work", status: "failed", completedAt: 123 }] });
    expect(await runtime.readSubagentProgress("child")).toEqual({ status: "running" });
    expect(await runtime.readSubagentProgress("child")).toEqual({ status: "failed", completedAt: 123000 });
    expect(client.requests.map(r => r.method)).toEqual(["thread/list", "thread/turns/list", "thread/turns/list"]);
  });

  test("Workspace enumerates sources and archived providers without reading or resuming each thread", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    client.listResult = { data: [{ id: "thread", name: "External", model: "test-model" }], nextCursor: "next" };
    expect(await runtime.listRemoteSessions({ catalogue: true, archived: true, cursor: "first", limit: 100 }))
      .toMatchObject({ sessions: [{ id: "thread", title: "External", model: "test-model" }], nextCursor: "next" });
    expect(client.requests).toEqual([{ method: "thread/list", params: expect.objectContaining({
      limit: 100, cursor: "first", modelProviders: [], archived: true, includeAttachedThreads: true,
      sourceKinds: expect.arrayContaining(["cli","vscode","exec","appServer","subAgent","unknown"]),
    }) }]);
    client.turnListResults.push({ data: [{ id: "failed", status: "failed", items: [] },
      { id: "done", status: "completed", items: [{ type: "agentMessage", text: "reply" }] }], nextCursor: "older" });
    expect(await runtime.readRemoteHistoryPage("thread", { cursor: "a", limit: 4 })).toMatchObject({
      turns: [{ turnId: "failed", status: "failed" }, { turnId: "done", finalResponse: "reply" }], nextCursor: "older",
    });
    expect(client.requests.slice(1)).toEqual([{ method: "thread/turns/list", params: {
      threadId: "thread", itemsView: "full", sortDirection: "desc", cursor: "a", limit: 4,
    } }]);
  });

  test.each(["codex", "traex"] as const)("lists every Provider on %s for initial and searched cursor pages", async (family) => {
    const client = new FakeAppServerClient();
    const threads = [
      { id: "default_task", name: "Default task", modelProvider: "openai", cwd: "D:\\dev\\agent-bot" },
      { id: "custom_task", name: "各种优化", modelProvider: "ai_coding", cwd: "D:\\dev\\agent-bot" },
    ];
    client.listResult = { data: threads, nextCursor: "page_2" };
    const runtime = new CodexRuntime({ ...provider(client), getAgentFamily: () => family }, logger());

    const first = await runtime.listRemoteSessions({ limit: 2 });
    expect(first.sessions.map((session) => session.id)).toEqual(["default_task", "custom_task"]);
    expect(first.nextCursor).toBe("page_2");
    client.listResult = { data: [threads[1]], nextCursor: null };
    const next = await runtime.listRemoteSessions({ cursor: "page_2", searchTerm: "优化", limit: 2 });
    expect(next.sessions).toEqual([expect.objectContaining({ id: "custom_task", title: "各种优化" })]);
    expect(next.nextCursor).toBeUndefined();
    const common = {
      limit: 2,
      modelProviders: [],
      sortKey: family === "traex" ? "updated_at" : "recency_at",
      sortDirection: "desc",
      sourceKinds: ["cli", "vscode", "exec", "appServer"],
      archived: false,
    };
    expect(client.requests.filter((request) => request.method === "thread/list")).toEqual([
      { method: "thread/list", params: { ...common, cursor: undefined, searchTerm: undefined } },
      { method: "thread/list", params: { ...common, cursor: "page_2", searchTerm: "优化" } },
    ]);
    expect(client.requests.every((request) => ["thread/list", "thread/turns/list"].includes(request.method))).toBe(true);
    expect(client.requests.filter((request) => request.method === "thread/turns/list"))
      .toEqual(threads.concat(threads.slice(1)).map((thread) => ({
        method: "thread/turns/list",
        params: { threadId: thread.id, limit: 1, sortDirection: "desc", itemsView: "summary" },
      })));
  });

  test("reports the latest completed turn while a newer turn is still running", async () => {
    const client = new FakeAppServerClient();
    client.readResult = {
      thread: {
        id: "active_with_history",
        cwd: "D:\\work\\active",
        source: "vscode",
        status: { type: "active" },
        turns: [
          { id: "turn_completed_1", status: "completed", items: [] },
          { id: "turn_failed", status: "failed", items: [] },
          { id: "turn_completed_2", status: "completed", items: [] },
          { id: "turn_running", status: "inProgress", items: [] },
        ],
      },
    };
    const runtime = new CodexRuntime(provider(client), logger());

    await expect(runtime.readRemoteForkSource("active_with_history")).resolves.toEqual(expect.objectContaining({
      lastTurnId: "turn_running",
      lastCompletedTurnId: "turn_completed_2",
      lastTurnStatus: "inProgress",
      status: "active",
    }));
  });

  test("reads only recent summary Turns when resolving an external Fork source", async () => {
    const client = new FakeAppServerClient();
    client.readResult = {
      thread: {
        id: "external_fork_source",
        name: "Large external task",
        cwd: "D:\\work\\large-external",
        source: "vscode",
        status: { type: "active" },
        turns: [],
      },
    };
    client.turnListResults.push(
      {
        data: [
          {
            id: "turn_running",
            status: "inProgress",
            items: [{ type: "userMessage", content: [{ type: "text", text: "Current work" }] }],
          },
          { id: "turn_failed", status: "failed", items: [] },
        ],
        nextCursor: "next_page",
      },
      {
        data: [
          { id: "turn_interrupted", status: "interrupted", items: [] },
          {
            id: "turn_completed",
            status: "completed",
            items: [{ type: "userMessage", content: [{ type: "text", text: "Fork anchor" }] }],
          },
          {
            id: "turn_older",
            status: "completed",
            items: [{ type: "userMessage", content: [{ type: "text", text: "Older history" }] }],
          },
        ],
        nextCursor: "older_history",
      },
    );
    const runtime = new CodexRuntime(provider(client), logger());

    await expect(runtime.readRemoteForkSource("external_fork_source")).resolves.toEqual(expect.objectContaining({
      id: "external_fork_source",
      lastTurnId: "turn_running",
      lastCompletedTurnId: "turn_completed",
      lastTurnStatus: "inProgress",
      completedTurns: [expect.objectContaining({ id: "turn_completed", prompt: "Fork anchor" })],
    }));
    expect(client.requests).toContainEqual({
      method: "thread/read",
      params: { threadId: "external_fork_source", includeTurns: false },
    });
    expect(client.requests).toContainEqual({
      method: "thread/turns/list",
      params: {
        threadId: "external_fork_source",
        limit: 20,
        sortDirection: "desc",
        itemsView: "summary",
      },
    });
    expect(client.requests).toContainEqual({
      method: "thread/turns/list",
      params: {
        threadId: "external_fork_source",
        cursor: "next_page",
        limit: 20,
        sortDirection: "desc",
        itemsView: "summary",
      },
    });
    expect(client.requests.some((request) => (
      request.method === "thread/read"
      && (request.params as { includeTurns?: boolean }).includeTurns === true
    ))).toBe(false);
    expect(client.requests.filter((request) => request.method === "thread/turns/list")).toHaveLength(2);
  });

  test("reads only one requested page of Turn summaries without fetching complete history", async () => {
    const client = new FakeAppServerClient();
    client.turnListResults.push({
      data: [
        { id: "running", status: "inProgress", items: [] },
        { id: "done_2", status: "completed", items: [{ type: "userMessage", content: [{ type: "text", text: "Second" }] }] },
        { id: "done_1", status: "completed", items: [{ type: "userMessage", content: [{ type: "text", text: "First" }] }] },
      ],
      nextCursor: "older",
    });
    const runtime = new CodexRuntime(provider(client), logger());
    await expect(runtime.listRemoteTurnSummaries("large_thread", { cursor: "page_2", limit: 3 })).resolves.toEqual({
      turns: [expect.objectContaining({ id: "done_2", prompt: "Second" }), expect.objectContaining({ id: "done_1", prompt: "First" })],
      nextCursor: "older",
    });
    expect(client.requests).toEqual([{
      method: "thread/turns/list",
      params: { threadId: "large_thread", cursor: "page_2", limit: 3, sortDirection: "desc", itemsView: "summary" },
    }]);
  });

  test("reads only the latest turn and does not follow its history cursor", async () => {
    const client = new FakeAppServerClient();
    client.readResult = {
      thread: {
        id: "paginated_thread",
        name: "Paginated task",
        cwd: "D:\\work\\paginated",
        source: "vscode",
        status: { type: "notLoaded" },
        turns: [],
      },
    };
    client.turnListResults.push(
      {
        data: [{
          id: "turn_2",
          status: "completed",
          items: [{ type: "userMessage", content: [{ type: "text", text: "Latest request" }] }],
        }],
        nextCursor: "page_2",
      },
      {
        data: [{
          id: "turn_2",
          status: "completed",
          items: [{ type: "userMessage", content: [{ type: "text", text: "Latest request" }] }],
        }],
        nextCursor: null,
      },
    );
    const runtime = new CodexRuntime(provider(client), logger());

    await expect(runtime.readRemoteSession("paginated_thread")).resolves.toEqual(expect.objectContaining({
      id: "paginated_thread",
      lastTurnId: "turn_2",
      lastCompletedTurnId: "turn_2",
      lastUserPrompt: "Latest request",
      completedTurns: [
        expect.objectContaining({ id: "turn_2", prompt: "Latest request" }),
      ],
    }));
    expect(client.requests).toEqual([
      {
        method: "thread/read",
        params: { threadId: "paginated_thread", includeTurns: false },
      },
      {
        method: "thread/turns/list",
        params: {
          threadId: "paginated_thread",
          limit: 1,
          sortDirection: "desc",
          itemsView: "summary",
        },
      },
    ]);
    expect(client.turnListResults).toHaveLength(1);
  });

  test("reads metadata without Turns for an unmaterialized thread", async () => {
    const client = new FakeAppServerClient();
    client.readResult = {
      thread: {
        id: "empty_thread",
        name: "Empty task",
        cwd: "D:\\work\\empty",
        source: "appServer",
        status: { type: "notLoaded" },
        turns: [],
      },
    };
    const runtime = new CodexRuntime(provider(client), logger());

    await expect(runtime.readRemoteSession("empty_thread", "metadata")).resolves.toEqual(expect.objectContaining({
      id: "empty_thread",
      title: "Empty task",
      completedTurns: [],
    }));
    expect(client.requests).toContainEqual({
      method: "thread/read",
      params: { threadId: "empty_thread", includeTurns: false },
    });
    expect(client.requests.some((request) => request.method === "thread/turns/list")).toBe(false);
  });

  test("does not retry unsupported legacy thread sorting", async () => {
    const client = new FakeAppServerClient();
    client.listErrors.push(new AppServerRequestError(
      "thread/list",
      -32602,
      "Invalid request: unknown variant recency_at, expected created_at or updated_at",
    ));
    const testLogger = logger();
    const runtime = new CodexRuntime(provider(client), testLogger);

    await expect(runtime.listRemoteSessions()).rejects.toThrow("unknown variant recency_at");

    const requests = client.requests.filter((request) => request.method === "thread/list");
    expect(requests).toHaveLength(1);
    expect(requests[0]?.params).toEqual(expect.objectContaining({ sortKey: "recency_at" }));
  });

  test("enriches external task reads with locally persisted execution settings", async () => {
    const client = new FakeAppServerClient();
    client.readResult = {
      thread: {
        id: "external_settings",
        cwd: "D:\\work\\external-settings",
        source: "vscode",
        status: { type: "notLoaded" },
        turns: [],
      },
    };
    const activeSpy = vi.spyOn(CodexLocalActivityDetector.prototype, "activeThreads")
      .mockResolvedValue(new Map());
    const settingsSpy = vi.spyOn(CodexLocalActivityDetector.prototype, "threadSettings")
      .mockResolvedValue(new Map([["external_settings", {
        model: "gpt-5.6-sol",
        reasoningEffort: "xhigh",
        permissionMode: "confirm",
      }]]));
    const runtime = new CodexRuntime({
      ...provider(client),
      getCodexHome: () => "C:\\codex-home",
    }, logger());

    try {
      await expect(runtime.readRemoteSession("external_settings")).resolves.toEqual(expect.objectContaining({
        model: "gpt-5.6-sol",
        reasoningEffort: "xhigh",
        permissionMode: "confirm",
      }));
    } finally {
      activeSpy.mockRestore();
      settingsSpy.mockRestore();
    }
  });

  test("does not treat a stale inProgress turn from an unloaded app-server as active", async () => {
    const client = new FakeAppServerClient();
    client.listResult = {
      data: [{
        id: "stale_external",
        cwd: "D:\\work\\desktop",
        source: "vscode",
        status: { type: "notLoaded" },
        turns: [{ id: "stale_turn", status: "inProgress", items: [] }],
      }],
    };
    client.readResult = {
      thread: {
        id: "stale_external",
        cwd: "D:\\work\\desktop",
        source: "vscode",
        status: { type: "notLoaded" },
        turns: [{ id: "stale_turn", status: "inProgress", items: [] }],
      },
    };
    const runtime = new CodexRuntime(provider(client), logger());

    await expect(runtime.listRemoteSessions()).resolves.toEqual({
      sessions: [expect.objectContaining({
        id: "stale_external",
        status: "not_loaded",
        lastTurnId: "stale_turn",
        lastTurnStatus: "interrupted",
      })],
      nextCursor: undefined,
    });
    expect(client.requests).toContainEqual({
      method: "thread/turns/list",
      params: { threadId: "stale_external", limit: 1, sortDirection: "desc", itemsView: "summary" },
    });
  });
});

describe("Provider switching", () => {
  const target: RuntimeExecutionSettings = {
    modelProvider: "azure", model: "gpt-test", reasoningEffort: "high", permissionMode: "confirm",
  };
  const oldResponse = { thread: { id: "thr_1" }, modelProvider: "openai", model: "gpt-test" };
  const targetResponse = { ...oldResponse, modelProvider: "azure" };
  async function setup(empty = false) {
    const client = new FakeAppServerClient();
    client.startResult = oldResponse;
    client.resumeResult = targetResponse;
    client.readResult = { thread: { id: "thr_1", preview: empty ? "" : "previous prompt", status: { type: "idle" } } };
    const runtime = new CodexRuntime(provider(client), logger());
    const session = await runtime.createSession({ localSessionId: "s", agentName: "codex", cwd: process.cwd(),
      modelProvider: "openai", model: "gpt-test", reasoningEffort: "medium", permissionMode: "auto", title: "Original" });
    client.requests = [];
    return { client, runtime, session };
  }

  describe("Codex thread unloading", () => {
    test("rebuilds a verified repair on switch and reconnect without replacing the thread or a custom endpoint", async () => {
      const client = new FakeAppServerClient();
      client.resumeResult = oldResponse;
      client.readResult = { thread: { id: "thr_1", modelProvider: "openai", preview: "prior history", status: { type: "notLoaded" } } };
      client.configResult = { config: { model_providers: { azure: { base_url: "http://127.0.0.1:1/v1" } } } };
      const runtime = new CodexRuntime({ ...provider(client), getAgentFamily: () => "codex",
        getCodexHome: () => "missing-test-home" }, logger());
      const history = vi.spyOn(agentHistory, "agentMessageRepairs").mockResolvedValue(new Map([
        ["amsg_1", { author: "/root/child", recipient: "/root", text: "example" }],
      ]));
      const args = { localSessionId: "s", agentName: "codex", remoteSessionId: "thr_1", cwd: process.cwd(), ...target };
      const direct = { ...target, modelProvider: "openai" };
      const resumes = () => client.requests.filter(r => r.method === "thread/resume").map(r => r.params as {
        threadId: string; config?: { openai_base_url?: string };
      });
      const route = () => resumes().at(-1)?.config?.openai_base_url;
      try {
        await runtime.resumeSession(args);
        const thirdParty = route();
        await runtime.setExecutionSettings("s", direct);
        const repaired = route();
        expect(history).toHaveBeenCalledWith("missing-test-home", "thr_1");
        expect(repaired).toMatch(/^http:\/\/127\.0\.0\.1:/);
        expect(repaired).not.toBe(thirdParty);
        expect(runtime.getSession("s")?.modelProvider).toBe("openai");
        await runtime.release();
        await runtime.resumeSession({ ...args, ...direct });
        expect(route()).toBeTruthy();
        expect(route()).not.toBe(repaired);
        await runtime.release();
        client.configResult = { config: { openai_base_url: "https://custom.example/v1" } };
        await runtime.resumeSession({ ...args, ...direct });
        expect(route()).toBeUndefined();
        expect(resumes().every(r => r.threadId === "thr_1")).toBe(true);
        expect(client.requests.some(r => ["thread/start", "thread/fork", "turn/start"].includes(r.method))).toBe(false);
      } finally { history.mockRestore(); runtime.close(); }
    });

    test("reports Bridge SSE queue positions on the active turn and tracks concurrent requests independently", async () => {
      const streams: ServerResponse[] = [];
      const server = createServer((req, res) => {
        req.resume();
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(': trae-queue {"pos');
        streams.push(res);
      });
      await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
      const { client, runtime } = await setupCodex("idle");
      const events: RuntimeEvent[] = [];
      runtime.onEvent(event => events.push(event));
      const queues = () => events.filter(e => e.type === "model_queue_updated");
      try {
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("missing address");
        client.configResult = { config: { model_providers: { azure: { base_url: "http://127.0.0.1:" + address.port + "/v1" } } } };
        client.readResult = { thread: { id: "thr_1", modelProvider: "openai", status: { type: "idle" } } };
        client.resumeResult = oldResponse;
        await runtime.setExecutionSettings("s", target);
        const base = (client.requests.find(req => req.method === "thread/resume")!.params as {config:{openai_base_url:string}}).config.openai_base_url;
        const turnId = await runtime.startTurn("s", "hello");
        const call = () => fetch(base + "/responses", {method:"POST",body:JSON.stringify({model:"test",input:[]})}).then(r => r.text());
        const first = call();
        await vi.waitFor(() => expect(streams).toHaveLength(1));
        streams[0].write('ition":128}\r\n\r\n: trae-queue invalid\n\ndata: {"type":"response.created"}\n\n');
        streams[0].write(': trae-queue {"position":85}\n\n: trae-queue {"position":85}\n\ndata: {"type":"response.in_progress"}\n\n');
        await vi.waitFor(() => expect(queues().map(e => e.queue.position)).toEqual([128, 85]));
        const other = fetch(base + "/responses", {method:"POST",body:JSON.stringify({model:"test",input:[]})});
        await vi.waitFor(() => expect(streams).toHaveLength(2));
        streams[1].write('ition":12}\n\n');
        const second = await other;
        expect(queues()[0]).toMatchObject({sessionId:"s",turnId});
        streams[0].end('data: {"type":"response.output_item.added"}\n\n');
        expect(await first).toContain(': trae-queue {"position":85}');
        await vi.waitFor(() => expect(queues().at(-1)?.queue.position).toBe(12));
        streams[1].end('data: {"type":"response.output_text.delta","delta":"OK"}\n\n');
        await second.text();
        expect(queues().map(e => e.queue.state)).toEqual(["waiting", "waiting", "waiting", "ready"]);
        expect(queues().at(-1)?.reason).toBe("output");
        const interrupted = call();
        await vi.waitFor(() => expect(streams).toHaveLength(3));
        streams[2].end('ition":0}\n\n');
        await interrupted;
        expect(queues().at(-2)?.queue.position).toBe(0);
        expect(queues().at(-1)?.reason).toBe("disconnected");
      } finally {
        await runtime.release();
        server.closeAllConnections(); server.close();
      }
    });

    test("routes only third-party requests and keeps the logical provider through rollback and reconnect", async () => {
      const { client, runtime, session } = await setupCodex("idle");
      const metadata = { id: "thr_1", modelProvider: "openai", preview: "prior history" };
      client.readResult = { thread: { ...metadata, status: { type: "idle" } } };
      client.unsubscribeResponse = async () => {
        client.readResult = { thread: { ...metadata, status: { type: "notLoaded" } } };
      };
      client.configResult = { config: { model_providers: { azure: { base_url: "http://127.0.0.1:1/v1" } } } };
      client.resumeResult = oldResponse;
      const resumes = () => client.requests.filter(r => r.method === "thread/resume").map(r => r.params as {
        modelProvider: string; threadId: string; config?: { openai_base_url?: string };
      });
      const direct = { ...target, modelProvider: "openai" };
      try {
        const save = vi.fn();
        await runtime.setExecutionSettings("s", target, save);
        expect(session.modelProvider).toBe("azure");
        expect(save).toHaveBeenCalledWith(expect.objectContaining({ ...target, remoteSessionId: "thr_1" }));
        const base = resumes()[0].config?.openai_base_url;
        expect(base).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/r\/[a-f0-9]{48}\/v1$/);
        expect(JSON.stringify(session)).not.toContain(base!);
        await expect(runtime.setExecutionSettings("s", direct, async () => { throw new Error("disk full"); }))
          .rejects.toMatchObject({ previousSettingsRestored: true });
        expect(resumes().at(-1)?.config?.openai_base_url).toBe(base);
        expect(session.modelProvider).toBe("azure");
        await runtime.release();
        await runtime.resumeSession({ localSessionId: "s", agentName: "codex", remoteSessionId: "thr_1",
          cwd: process.cwd(), ...target });
        const fresh = resumes().at(-1)?.config?.openai_base_url;
        expect(fresh).toBeTruthy();
        expect(fresh).not.toBe(base);
        expect(runtime.getSession("s")?.modelProvider).toBe("azure");
        await runtime.setExecutionSettings("s", direct);
        expect(resumes().at(-1)?.config?.openai_base_url).toBeUndefined();
        expect(runtime.getSession("s")?.modelProvider).toBe("openai");
        expect(resumes().every(r => r.modelProvider === "openai" && r.threadId === "thr_1")).toBe(true);
        expect(client.requests.some(r => ["thread/start", "thread/fork", "turn/start"].includes(r.method))).toBe(false);
        expect((await fetch(fresh + "/responses", { method: "POST" })).status).toBe(404);
      } finally { runtime.close(); }
    });

    async function setupCodex(status = "systemError") {
      const client = new FakeAppServerClient();
      client.startResult = oldResponse;
      client.resumeResult = targetResponse;
      client.readResult = { thread: { id: "thr_1", preview: "previous prompt", status: { type: status } } };
      client.unsubscribeResponse = async () => {
        client.readResult = { thread: { id: "thr_1", status: { type: "notLoaded" } } };
      };
      const release = vi.fn();
      const close = vi.fn();
      const runtime = new CodexRuntime({ getClient: async () => client, getAgentFamily: () => "codex", release, close }, logger());
      const session = await runtime.createSession({ localSessionId: "s", agentName: "codex", cwd: process.cwd(),
        modelProvider: "openai", model: "gpt-test", reasoningEffort: "medium", permissionMode: "auto", title: "Original" });
      client.requests = [];
      return { client, runtime, session, release, close };
    }

    test("releases only the idle Codex writer after confirming unload, without archiving or resuming", async () => {
      const { client, runtime, release, close } = await setupCodex("idle");
      client.startResult = { ...oldResponse, thread: { ...oldResponse.thread, id: "other" } };
      const other = await runtime.createSession({ localSessionId: "second", agentName: "codex", cwd: process.cwd(), permissionMode: "auto" });
      client.requests = [];
      client.readResults.push(...Array(2).fill({ thread: { id: "thr_1", status: { type: "idle" } } }));
      await runtime.releaseThreadWriter("s", "thr_1");
      expect(client.requests.map(r => r.method)).toEqual(["thread/read", "thread/unsubscribe", "thread/read", "thread/read"]);
      expect(client.requests[1]?.params).toEqual({ threadId: "thr_1" });
      expect(runtime.getSession("s")).toBeUndefined();
      expect(runtime.getSession("second")).toBe(other);
      expect(runtime.ownsThreadWriter("second", "other")).toBe(true);
      expect(release).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
    });

    test("never unsubscribes an active or replaced Codex thread and discards an uncertain writer", async () => {
      const { client, runtime } = await setupCodex("active");
      await expect(runtime.releaseThreadWriter("s", "wrong")).rejects.toThrow("未持有");
      await expect(runtime.releaseThreadWriter("s", "thr_1")).rejects.toThrow("空闲");
      expect(client.requests.map(r => r.method)).toEqual(["thread/read"]);
      expect(runtime.ownsThreadWriter("s", "thr_1")).toBe(true);
      client.readResult = { thread: { id: "thr_1", status: { type: "idle" } } };
      client.unsubscribeErrors.push(new Error("timeout"));
      await expect(runtime.releaseThreadWriter("s", "thr_1")).rejects.toThrow("timeout");
      expect(runtime.getSession("s")).toBeUndefined();
    });

    test.each(["idle", "error", "systemError"])("waits for the selected %s thread to unload before resuming with new settings", async (status) => {
      const { client, runtime, session, release, close } = await setupCodex(status);
      const persist = vi.fn();
      await runtime.setExecutionSettings("s", target, persist);
      expect(client.requests.map((request) => request.method)).toEqual([
        "thread/read", "thread/read", "thread/unsubscribe", "thread/read", "thread/resume",
      ]);
      expect(persist).toHaveBeenCalledWith(expect.objectContaining({ ...target, remoteSessionId: "thr_1" }));
      expect(session).toMatchObject({ ...target, remoteSessionId: "thr_1", title: "Original" });
      expect(release).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
      await runtime.startTurn("s", "use the selected provider");
      expect(client.requests.at(-1)).toMatchObject({ method: "turn/start", params: { threadId: "thr_1", effort: "high" } });
    });

    test("switches a failed thread while another task runs and an empty sibling remains subscribed", async () => {
      const { client, runtime, release, close } = await setupCodex();
      client.startResult = { ...oldResponse, thread: { id: "thr_running" } };
      await runtime.createSession({ localSessionId: "running", agentName: "codex", cwd: process.cwd(),
        modelProvider: "openai", model: "gpt-test", reasoningEffort: "medium", permissionMode: "auto" });
      await runtime.startTurn("running", "keep working");
      client.startResult = { ...oldResponse, thread: { id: "thr_empty" } };
      await runtime.createSession({ localSessionId: "empty", agentName: "codex", cwd: process.cwd(),
        modelProvider: "openai", model: "gpt-test", reasoningEffort: "medium", permissionMode: "auto" });
      client.requests = [];
      const events: RuntimeEvent[] = [];
      runtime.onEvent((event) => events.push(event));
      await runtime.setExecutionSettings("s", target);
      expect(runtime.getSession("running")).toMatchObject({ remoteSessionId: "thr_running", modelProvider: "openai", activeTurnId: "turn_1" });
      expect(runtime.getSession("empty")).toMatchObject({ remoteSessionId: "thr_empty", modelProvider: "openai" });
      expect(client.requests.every((request) => (request.params as { threadId: string }).threadId === "thr_1")).toBe(true);
      expect(release).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
      expect(events).toEqual([]);
    });

    test("does not mistake unsubscribe success or an unrelated close notification for actual unloading", async () => {
      vi.useFakeTimers();
      try {
        const { client, runtime } = await setupCodex();
        client.unsubscribeResponse = async () => {
          client.emit("thread/closed", { threadId: "unrelated" });
          client.readResults.push(
            { thread: { id: "thr_1", status: { type: "systemError" } } },
            { thread: { id: "thr_1", status: { type: "idle" } } },
            { thread: { id: "thr_1", status: { type: "notLoaded" } } },
          );
        };
        const switching = runtime.setExecutionSettings("s", target);
        await vi.advanceTimersByTimeAsync(0);
        expect(client.requests.some((request) => request.method === "thread/resume")).toBe(false);
        await vi.advanceTimersByTimeAsync(200);
        await switching;
        expect(client.requests.at(-1)?.method).toBe("thread/resume");
      } finally { vi.useRealTimers(); }
    });

    test("reports an unload timeout and reattaches original settings without restarting or forking", async () => {
      vi.useFakeTimers();
      try {
        const { client, runtime, session, release } = await setupCodex();
        client.unsubscribeResponse = undefined;
        client.resumeResult = oldResponse;
        const persist = vi.fn();
        const switching = runtime.setExecutionSettings("s", target, persist);
        const rejected = expect(switching).rejects.toMatchObject({
          previousSettingsRestored: true, message: expect.stringContaining("等待任务卸载超时"),
        });
        await vi.advanceTimersByTimeAsync(10_000);
        await rejected;
        expect(persist).not.toHaveBeenCalled();
        expect(session.modelProvider).toBe("openai");
        expect(client.requests.filter((request) => request.method === "thread/resume")).toEqual([
          { method: "thread/resume", params: expect.objectContaining({ threadId: "thr_1", modelProvider: "openai" }) },
        ]);
        expect(client.requests.some((request) => request.method === "thread/fork")).toBe(false);
        expect(release).not.toHaveBeenCalled();
        await runtime.startTurn("s", "continue with verified original settings");
        expect(client.requests.at(-1)?.method).toBe("turn/start");
      } finally { vi.useRealTimers(); }
    });

    test.each(["wrong ID", "active"])("does not apply target settings after an unsafe unload response (%s)", async (scenario) => {
      const { client, runtime, release } = await setupCodex();
      client.unsubscribeResponse = async () => {
        client.readResult = { thread: { id: scenario === "wrong ID" ? "unexpected" : "thr_1",
          status: { type: scenario === "active" ? "active" : "notLoaded" } } };
      };
      client.resumeResult = oldResponse;
      await expect(runtime.setExecutionSettings("s", target)).rejects.toMatchObject({ previousSettingsRestored: true });
      expect(client.requests.filter((request) => request.method === "thread/resume").map((request) => request.params)).toEqual([
        expect.objectContaining({ threadId: "thr_1", modelProvider: "openai" }),
      ]);
      expect(release).not.toHaveBeenCalled();
    });

    test("unloads the changed thread again when restoring after persistence fails", async () => {
      const { client, runtime, session, release } = await setupCodex();
      client.resumeResults.push(targetResponse, oldResponse);
      await expect(runtime.setExecutionSettings("s", target, async () => { throw new Error("disk full"); }))
        .rejects.toMatchObject({ previousSettingsRestored: true });
      expect(client.requests.map((request) => request.method)).toEqual([
        "thread/read", "thread/read", "thread/unsubscribe", "thread/read", "thread/resume",
        "thread/read", "thread/unsubscribe", "thread/read", "thread/resume",
      ]);
      expect(session.modelProvider).toBe("openai");
      expect(release).not.toHaveBeenCalled();
    });
  });

  test("unloads idle history before resuming and does not read turn contents", async () => {
    const { client, runtime, session } = await setup();
    const persist = vi.fn(async () => { expect(session.modelProvider).toBe("openai"); });
    await runtime.setExecutionSettings("s", target, persist);
    expect(client.requests.map((r) => r.method)).toEqual([
      "thread/read", "thread/read", "thread/unsubscribe", "thread/resume",
    ]);
    expect(client.requests.at(-1)?.params).toMatchObject({ threadId: "thr_1", excludeTurns: true, modelProvider: "azure" });
    expect(persist).toHaveBeenCalledWith(expect.objectContaining({ ...target, remoteSessionId: "thr_1" }));
    expect(session).toMatchObject(target);
  });

  test("refuses ignored Provider settings without forking or reading history", async () => {
    const { client, runtime, session } = await setup();
    client.resumeResults.push(oldResponse, oldResponse);
    client.turnListResults.push({
      data: [
        { id: "turn_failed", status: "failed" },
        { id: "turn_interrupted", status: "interrupted" },
        { id: "turn_latest", status: "completed" },
      ],
      nextCursor: null,
    });
    client.forkResult = {
      thread: { id: "thr_provider_fork", turns: [] },
      modelProvider: "azure",
      model: "gpt-test",
      reasoningEffort: "high",
    };

    const persist = vi.fn();
    await expect(runtime.setExecutionSettings("s", target, persist)).rejects.toMatchObject({
      previousSettingsRestored: true, message: expect.stringContaining("Provider 未生效"),
    });
    expect(persist).not.toHaveBeenCalled();
    expect(client.requests.map((request) => request.method)).toEqual([
      "thread/read", "thread/read", "thread/unsubscribe", "thread/resume",
      "thread/read", "thread/unsubscribe", "thread/resume",
    ]);
    expect(client.turnListResults).toHaveLength(1);
    expect(session).toMatchObject({
      modelProvider: "openai", model: "gpt-test", reasoningEffort: "medium", permissionMode: "auto",
      remoteSessionId: "thr_1",
      title: "Original",
    });
  });

  test("refuses a failed-only loaded thread without requiring a completed Turn or releasing the process", async () => {
    const { client, runtime, session } = await setup();
    client.readResult = { thread: { id: "thr_1", preview: "failed prompt", status: { type: "systemError" } } };
    const release = vi.spyOn(runtime, "release");
    client.resumeResults.push(oldResponse, oldResponse);
    client.turnListResults.push({
      data: [{ id: "failed", status: "failed" }, { id: "interrupted", status: "interrupted" }],
      nextCursor: null,
    });
    const persist = vi.fn();

    await expect(runtime.setExecutionSettings("s", target, persist)).rejects.toThrow("Provider 未生效");

    expect(client.requests.some((request) => ["thread/fork", "thread/start", "thread/turns/list", "turn/start"].includes(request.method))).toBe(false);
    expect(release).not.toHaveBeenCalled();
    expect(persist).not.toHaveBeenCalled();
    expect(session).toMatchObject({ remoteSessionId: "thr_1", modelProvider: "openai" });
  });

  test.each(["empty summary", "no rollout found", "missing source rollout", "thread is not materialized yet"])("switches a verified empty thread before its first message (%s)", async (history) => {
    const { client, runtime, session } = await setup(true);
    if (history !== "empty summary") client.turnListErrors.push(new AppServerRequestError("thread/turns/list", -32600, history));
    client.startResult = { ...targetResponse, thread: { id: "thr_new" } };
    const persist = vi.fn();
    await runtime.setExecutionSettings("s", target, persist);
    expect(persist).toHaveBeenCalledWith(expect.objectContaining({ ...target, remoteSessionId: "thr_new", title: "Original", cwd: process.cwd() }), { emptyRemoteSessionId: "thr_1" });
    expect(client.requests.filter(r => r.method === "thread/turns/list").every(r =>
      JSON.stringify(r.params) === JSON.stringify({ threadId: "thr_1", limit: 1, sortDirection: "desc", itemsView: "summary" }))).toBe(true);
    expect(client.requests.some(r => ["thread/resume", "thread/fork", "turn/start"].includes(r.method))).toBe(false);
    expect(client.requests.at(-1)).toEqual({ method: "thread/unsubscribe", params: { threadId: "thr_1" } });
    expect(session).toMatchObject({ ...target, remoteSessionId: "thr_new", localSessionId: "s" });
    client.requests = [];
    await runtime.startTurn("s", "first message uses the selected Provider");
    expect(client.requests.at(-1)).toEqual({ method: "turn/start", params: expect.objectContaining({ threadId: "thr_new", model: "gpt-test", effort: "high" }) });
    expect(client.requests.some(r => r.method === "thread/resume")).toBe(false);
  });

  test.each(["start", "model", "persist", "changed history"])("preserves the original empty thread after replacement failure: %s", async (failure) => {
    const { client, runtime, session } = await setup(true);
    client.startResult = { ...targetResponse, thread: { id: "thr_new" }, model: failure === "model" ? "wrong" : target.model };
    if (failure === "start") client.startErrors.push(new Error("start failed"));
    if (failure === "changed history") client.readResults.push(
      { thread: { id: "thr_1", preview: "", status: { type: "idle" } } },
      { thread: { id: "thr_1", preview: "new external message", status: { type: "active" } } },
    );
    const persist = vi.fn(async () => { if (failure === "persist") throw new Error("disk full"); });
    await expect(runtime.setExecutionSettings("s", target, persist)).rejects.toBeInstanceOf(ProviderSwitchError);
    expect(session).toMatchObject({ remoteSessionId: "thr_1", modelProvider: "openai" });
    expect(client.requests.filter(r => r.method === "thread/unsubscribe")).toEqual(failure === "start" ? [] : [
      { method: "thread/unsubscribe", params: { threadId: "thr_new" } },
    ]);
    expect(client.requests.some(r => r.method === "thread/resume" || r.method === "thread/fork")).toBe(false);
  });

  test.each([false, true])("switches a persisted empty session after hydration or rejected resume (rejected=%s)", async (rejected) => {
    const { client, runtime } = await setup(true);
    client.readResult = { thread: { id: "thr_1", preview: "", forkedFromId: null, status: { type: "idle" } } };
    runtime.forgetSession("s");
    const input = { localSessionId: "s", remoteSessionId: "thr_1", agentName: "codex", cwd: process.cwd(),
      modelProvider: "openai", model: "gpt-test", reasoningEffort: "medium", permissionMode: "auto" as const };
    if (rejected) {
      client.resumeResult = { ...oldResponse, modelProvider: "ignored" };
      await runtime.resumeSession(input);
    } else await runtime.prepareSessionForSettings(input);
    client.startResult = { ...targetResponse, thread: { id: "thr_new" } };
    await expect(runtime.setExecutionSettings("s", target)).resolves.toMatchObject({ remoteSessionId: "thr_new", ...target });
    await runtime.startTurn("s", "first message");
    expect(client.requests.at(-1)).toMatchObject({ method: "turn/start", params: { threadId: "thr_new" } });
  });

  test.each(["fork", "failed turn", "history error"])("never replaces threads with history or unverified emptiness (%s)", async (scenario) => {
    const { client, runtime, session } = await setup(true);
    if (scenario === "fork") client.readResult = { thread: { id: "thr_1", preview: "", forkedFromId: "source", status: { type: "idle" } } };
    else if (scenario === "failed turn") client.turnListResults.push({ data: [{ id: "failed", status: "failed" }], nextCursor: null });
    else client.turnListErrors.push(new Error("permission denied"));
    try { await runtime.setExecutionSettings("s", target); } catch { /* Inspection errors must not trigger replacement. */ }
    expect(session.remoteSessionId).toBe("thr_1");
    expect(client.requests.some(r => r.method === "thread/start" || r.method === "thread/fork")).toBe(false);
  });

  test("waits for same-thread settings persistence before starting a turn", async () => {
    const { client, runtime, session } = await setup();
    let finish!: () => void;
    const persisted = new Promise<void>((resolve) => { finish = resolve; });
    const persist = vi.fn(async () => persisted);
    const switching = runtime.setExecutionSettings("s", target, persist);
    await vi.waitFor(() => expect(persist).toHaveBeenCalledOnce());
    expect(session.remoteSessionId).toBe("thr_1");
    expect(await runtime.release()).toEqual({ status: "busy", activeSessionIds: ["s"] });
    const starting = runtime.startTurn("s", "next prompt");
    expect(client.requests.some((r) => r.method === "turn/start")).toBe(false);
    finish();
    await switching;
    await starting;
    expect(client.requests.some((request) => ["thread/turns/list", "thread/fork", "thread/start", "thread/name/set"].includes(request.method))).toBe(false);
    expect(client.requests).toContainEqual({ method: "thread/unsubscribe", params: { threadId: "thr_1" } });
    expect(client.requests.at(-1)).toMatchObject({ method: "turn/start", params: {
      threadId: "thr_1", model: "gpt-test", effort: "high", approvalPolicy: "on-request",
    } });
    expect(session).toMatchObject({ ...target, remoteSessionId: "thr_1", title: "Original", cwd: process.cwd() });
  });

  test.each(["local", "remote"])("refuses an active %s turn without detaching", async (kind) => {
    const { client, runtime, session } = await setup();
    if (kind === "local") session.activeTurnId = "running";
    else client.readResult = { thread: { id: "thr_1", status: { type: "active" } } };
    await expect(runtime.setExecutionSettings("s", target)).rejects.toThrow("当前任务正在执行");
    expect(client.requests.every((r) => r.method === "thread/read")).toBe(true);
  });

  test("rechecks active status immediately before unloading", async () => {
    const { client, runtime } = await setup();
    client.readResults.push(
      { thread: { id: "thr_1", preview: "history", status: { type: "idle" } } },
      { thread: { id: "thr_1", status: { type: "active" } } },
    );
    await expect(runtime.setExecutionSettings("s", target)).rejects.toThrow("当前任务正在执行");
    expect(client.requests.some((r) => r.method === "thread/unsubscribe")).toBe(false);
  });

  test.each(["fork", "resume"])("does not replace a %s thread without its own message", async (kind) => {
    const { client, runtime } = await setup(true);
    client.forkResult = oldResponse;
    client.resumeResult = oldResponse;
    const input = { localSessionId: "inherited", remoteSessionId: "thr_1", agentName: "codex",
      cwd: process.cwd(), permissionMode: "auto" as const, modelProvider: "openai", model: "gpt-test", reasoningEffort: "medium" };
    if (kind === "fork") await runtime.forkSession({ ...input, lastTurnId: "inherited-turn" });
    else await runtime.resumeSession(input);
    client.resumeResults.push(new AppServerRequestError("thread/resume", -32600, "invalid paginated history lineage: missing source rollout"));
    client.requests = [];
    await expect(runtime.setExecutionSettings("inherited", target)).rejects.toThrow("missing source rollout");
    expect(client.requests.some((r) => r.method === "thread/start" || r.method === "thread/turns/list")).toBe(false);
    expect(runtime.getSession("inherited")?.remoteSessionId).toBe("thr_1");
  });

  test.each([
    ["old Provider", oldResponse, "Provider 未生效"],
    ["fallback model", { ...targetResponse, model: "different" }, "模型未生效"],
    ["unsupported model", new AppServerRequestError("thread/resume", -1, "model gpt-test is not supported"), "不支持当前模型"],
    ["authentication", new AppServerRequestError("thread/resume", -1, "authentication failed"), "配置和认证"],
    ["active writer", new AppServerRequestError("thread/resume", -1, "thread already has an active writer"), "原客户端释放任务"],
  ])("rejects %s and restores the old Provider without persisting", async (_name, response, expected) => {
    const { client, runtime, session } = await setup();
    client.resumeResults.push(response, oldResponse);
    const persist = vi.fn();
    await expect(runtime.setExecutionSettings("s", target, persist)).rejects.toThrow(String(expected));
    expect(persist).not.toHaveBeenCalled();
    expect(session).toMatchObject({ remoteSessionId: "thr_1", modelProvider: "openai", model: "gpt-test", reasoningEffort: "medium", permissionMode: "auto" });
    expect(client.requests.at(-1)).toMatchObject({ method: "thread/resume", params: { modelProvider: "openai" } });
    expect(client.requests.some((r) => r.method === "thread/start")).toBe(false);
  });

  test("preserves settings and the same thread on persistence failure", async () => {
    const { client, runtime, session } = await setup();
    client.resumeResults.push(targetResponse, oldResponse);
    await expect(runtime.setExecutionSettings("s", target, async () => { throw new Error("disk full"); })).rejects.toThrow("disk full");
    expect(session).toMatchObject({ remoteSessionId: "thr_1", modelProvider: "openai" });
    expect(client.requests.at(-1)).toMatchObject({ method: "thread/resume", params: { threadId: "thr_1", modelProvider: "openai" } });
  });

  test("blocks the next turn after failed recovery until settings are verified again", async () => {
    const { client, runtime } = await setup();
    client.resumeResults.push(oldResponse, new Error("restore failed"));
    const switching = runtime.setExecutionSettings("s", target);
    await expect(switching).rejects.toThrow("远端恢复失败");
    await expect(switching).rejects.toMatchObject({ previousSettingsRestored: false });
    await expect(runtime.startTurn("s", "do not use uncertain settings")).rejects.toThrow("远端恢复失败");
    expect(client.requests.some((r) => r.method === "turn/start")).toBe(false);
    await runtime.setExecutionSettings("s", target);
    await expect(runtime.startTurn("s", "verified")).resolves.toBe("turn_1");
  });

  test.each(["request", "persistence"])("reports verified rollback after a %s failure and starts the next turn with the original model", async (failure) => {
    const { client, runtime, session } = await setup();
    const requested = { ...target, model: "gpt-next" };
    client.resumeResults.push(
      failure === "request" ? new Error("target unavailable") : { ...targetResponse, model: "gpt-next" },
      oldResponse,
    );
    const switching = runtime.setExecutionSettings("s", requested, async () => { throw new Error("save failed"); });
    await expect(switching).rejects.toBeInstanceOf(ProviderSwitchError);
    await expect(switching).rejects.toMatchObject({ previousSettingsRestored: true });
    expect(session).toMatchObject({ modelProvider: "openai", model: "gpt-test", reasoningEffort: "medium", permissionMode: "auto" });
    expect(client.requests.at(-1)).toMatchObject({ method: "thread/resume", params: {
      threadId: "thr_1", modelProvider: "openai", model: "gpt-test",
    } });
    await runtime.startTurn("s", "continue");
    expect(client.requests.at(-1)).toMatchObject({ method: "turn/start", params: {
      threadId: "thr_1", model: "gpt-test", effort: "medium", approvalPolicy: "never",
    } });
  });

  test("does not report rollback success when restoring the original model is ignored", async () => {
    const { client, runtime } = await setup();
    client.resumeResults.push(new Error("target unavailable"), { ...oldResponse, model: "wrong-model" });
    await expect(runtime.setExecutionSettings("s", target)).rejects.toMatchObject({ previousSettingsRestored: false });
    await expect(runtime.startTurn("s", "wait")).rejects.toThrow("远端恢复失败");
    expect(client.requests.some((request) => request.method === "turn/start")).toBe(false);
    client.readErrors.push(new Error("metadata unavailable"));
    await expect(runtime.setExecutionSettings("s", target)).rejects.toMatchObject({ previousSettingsRestored: false });
  });

  test.each(["openai", "azure"])("verifies the metadata Provider when restoring a legacy settings snapshot (returned=%s)", async (restoredProvider) => {
    const client = new FakeAppServerClient();
    client.readResult = { thread: { id: "thr_1", modelProvider: "openai", preview: "existing history", status: { type: "idle" } } };
    client.resumeResults.push(targetResponse, { ...oldResponse, modelProvider: restoredProvider });
    const runtime = new CodexRuntime(provider(client), logger());
    const session = await runtime.prepareSessionForSettings({ localSessionId: "s", remoteSessionId: "thr_1",
      agentName: "codex", cwd: process.cwd(), permissionMode: "auto" });
    const persist = vi.fn(async () => { throw new Error("state commit failed"); });
    await expect(runtime.setExecutionSettings("s", target, persist)).rejects.toMatchObject({
      previousSettingsRestored: restoredProvider === "openai",
    });
    expect(persist).toHaveBeenCalledOnce();
    expect(client.requests.filter((request) => request.method === "thread/resume").map((request) => request.params)).toEqual([
      expect.objectContaining({ threadId: "thr_1", modelProvider: "azure" }),
      expect.objectContaining({ threadId: "thr_1", modelProvider: "openai" }),
    ]);
    expect(session.remoteSessionId).toBe("thr_1");
    expect(session.modelProvider).toBeUndefined();
    expect(session.model).toBeUndefined();
    client.requests = [];
    if (restoredProvider === "openai") {
      await runtime.startTurn("s", "continue with verified effective Provider");
      expect(client.requests.map((request) => request.method)).toEqual(["turn/start"]);
    } else {
      await expect(runtime.startTurn("s", "do not use the rejected Provider")).rejects.toThrow("远端恢复失败");
      expect(client.requests).toEqual([]);
    }
  });

  test.each([undefined, "", "   "])("blocks rollback when neither saved settings nor metadata identifies the old Provider (%j)", async (modelProvider) => {
    const client = new FakeAppServerClient();
    client.readResult = { thread: { id: "thr_1", modelProvider, preview: "existing history", status: { type: "idle" } } };
    client.resumeResult = targetResponse;
    const runtime = new CodexRuntime(provider(client), logger());
    const session = await runtime.prepareSessionForSettings({ localSessionId: "s", remoteSessionId: "thr_1",
      agentName: "codex", cwd: process.cwd(), permissionMode: "auto" });
    await expect(runtime.setExecutionSettings("s", target, async () => { throw new Error("state commit failed"); }))
      .rejects.toMatchObject({ previousSettingsRestored: false });
    expect(session.remoteSessionId).toBe("thr_1");
    expect(session.modelProvider).toBeUndefined();
    expect(client.requests.filter((request) => request.method === "thread/resume")).toEqual([
      { method: "thread/resume", params: expect.objectContaining({ threadId: "thr_1", modelProvider: "azure" }) },
    ]);
    client.requests = [];
    await expect(runtime.startTurn("s", "unknown previous Provider must remain blocked")).rejects.toThrow("远端恢复失败");
    expect(client.requests).toEqual([]);
    await runtime.setExecutionSettings("s", target);
    expect(session).toMatchObject({ remoteSessionId: "thr_1", ...target });
  });

  test("reports intact previous settings for preflight failures without detaching", async () => {
    const { client, runtime } = await setup();
    client.readErrors.push(new Error("metadata unavailable"));
    await expect(runtime.setExecutionSettings("s", target)).rejects.toMatchObject({ previousSettingsRestored: true });
    expect(client.requests.map((request) => request.method)).toEqual(["thread/read"]);
  });

  test("serializes consecutive switches so the last verified choice wins", async () => {
    const { client, runtime, session } = await setup();
    client.resumeResults.push(targetResponse, { ...targetResponse, modelProvider: "third" });
    const persist = vi.fn(async () => undefined);
    await Promise.all([
      runtime.setExecutionSettings("s", target, persist),
      runtime.setExecutionSettings("s", { ...target, modelProvider: "third" }, persist),
    ]);
    expect(persist.mock.calls.map((call) => (call as unknown[])[0])).toMatchObject([
      { modelProvider: "azure" }, { modelProvider: "third" },
    ]);
    expect(session.modelProvider).toBe("third");
  });

  test.each(["unsubscribed", "notLoaded", "notSubscribed"])("verifies same-thread settings after unsubscribe status %s", async (status) => {
    const { client, runtime, session } = await setup();
    client.unsubscribeResult = { status };
    await runtime.setExecutionSettings("s", target);
    expect(client.requests.map((request) => request.method)).toEqual([
      "thread/read", "thread/read", "thread/unsubscribe", "thread/resume",
    ]);
    expect(session).toMatchObject({ ...target, remoteSessionId: "thr_1" });
  });

  test("does not replace a task with a Goal even before its first turn", async () => {
    const { client, runtime } = await setup(true);
    await runtime.setGoal("s", { objective: "keep this goal" });
    client.requests = [];
    await expect(runtime.setExecutionSettings("s", target)).rejects.toThrow(PROVIDER_SWITCH_EMPTY);
    expect(client.requests.map((request) => request.method)).toEqual(["thread/read", "thread/turns/list", "thread/goal/get"]);
    expect(runtime.getSession("s")?.remoteSessionId).toBe("thr_1");
    expect(client.goalResult?.objective).toBe("keep this goal");
  });

  test("refuses a turn detected in local state even if App Server reports idle", async () => {
    const client = new FakeAppServerClient();
    const active = vi.spyOn(CodexLocalActivityDetector.prototype, "activeThreads").mockResolvedValue(new Map([["thr_1", "running-turn"]]));
    try {
      const runtime = new CodexRuntime({ ...provider(client), getCodexHome: () => os.tmpdir() }, logger());
      await runtime.createSession({ localSessionId: "s", agentName: "codex", cwd: process.cwd(), permissionMode: "auto" });
      client.requests = [];
      await expect(runtime.setExecutionSettings("s", target)).rejects.toThrow("当前任务正在执行");
      expect(client.requests.some((r) => r.method === "thread/unsubscribe")).toBe(false);
    } finally {
      active.mockRestore();
    }
  });

  test.each([true, false])("verifies recovery after an ambiguous unsubscribe timeout (restored=%s)", async (restored) => {
    const { client, runtime, session } = await setup();
    client.unsubscribeErrors.push(new Error("App Server request timed out: thread/unsubscribe"));
    client.resumeResults.push(restored ? oldResponse : new Error("restore unavailable"));
    const persist = vi.fn();
    await expect(runtime.setExecutionSettings("s", target, persist)).rejects.toMatchObject({ previousSettingsRestored: restored });
    expect(persist).not.toHaveBeenCalled();
    expect(client.requests.map((request) => request.method)).toEqual([
      "thread/read", "thread/read", "thread/unsubscribe", "thread/resume",
    ]);
    expect(client.requests.at(-1)?.params).toMatchObject({ threadId: "thr_1", modelProvider: "openai" });
    expect(session).toMatchObject({ remoteSessionId: "thr_1", modelProvider: "openai" });
    client.requests = [];
    if (restored) {
      await runtime.startTurn("s", "continue after verified recovery");
      expect(client.requests.at(-1)?.method).toBe("turn/start");
    } else {
      await expect(runtime.startTurn("s", "must stay blocked")).rejects.toThrow("远端恢复失败");
      expect(client.requests).toEqual([]);
    }
  });

  test("keeps the original ID when the settings response returns another thread", async () => {
    const { client, runtime, session } = await setup();
    client.resumeResults.push({ ...targetResponse, thread: { id: "unexpected" } }, oldResponse);
    const persist = vi.fn();
    await expect(runtime.setExecutionSettings("s", target, persist)).rejects.toMatchObject({
      previousSettingsRestored: true, message: expect.stringContaining("不同的任务 ID"),
    });
    expect(persist).not.toHaveBeenCalled();
    expect(session).toMatchObject({ remoteSessionId: "thr_1", modelProvider: "openai" });
    expect(client.requests.filter((request) => request.method === "thread/resume").map((request) => request.params)).toEqual([
      expect.objectContaining({ threadId: "thr_1", modelProvider: "azure" }),
      expect.objectContaining({ threadId: "thr_1", modelProvider: "openai" }),
    ]);
  });

  test("retains a same-ID attachment with an ignored Provider for explicit repair but blocks turns", async () => {
    const client = new FakeAppServerClient();
    client.resumeResult = oldResponse;
    client.readResult = { thread: { id: "thr_1", preview: "existing history", status: { type: "idle" } } };
    const runtime = new CodexRuntime(provider(client), logger());
    const session = await runtime.resumeSession({ localSessionId: "s", remoteSessionId: "thr_1",
      agentName: "codex", cwd: process.cwd(), ...target });
    expect(runtime.getSession("s")).toBe(session);
    expect(session).toMatchObject({ remoteSessionId: "thr_1", modelProvider: "azure" });
    client.requests = [];
    await expect(runtime.startTurn("s", "must not use openai")).rejects.toThrow("Provider 未生效");
    expect(client.requests).toEqual([]);
    client.resumeResult = targetResponse;
    const persist = vi.fn(async () => undefined);
    await runtime.setExecutionSettings("s", target, persist);
    expect(persist).toHaveBeenCalledWith(expect.objectContaining({ remoteSessionId: "thr_1", ...target }));
    await runtime.startTurn("s", "verified provider");
    expect(client.requests.at(-1)).toMatchObject({ method: "turn/start", params: { threadId: "thr_1" } });
    expect(client.requests.some((request) => ["thread/start", "thread/fork", "thread/turns/list"].includes(request.method))).toBe(false);
  });

  test("rejects a different ID during ordinary resume without replacing an existing attachment", async () => {
    const { client, runtime, session } = await setup();
    client.resumeResult = { ...targetResponse, thread: { id: "unexpected" } };
    await expect(runtime.resumeSession({ localSessionId: "s", remoteSessionId: "thr_1",
      agentName: "codex", cwd: process.cwd(), ...target })).rejects.toThrow("不同的任务 ID");
    expect(runtime.getSession("s")).toBe(session);
    expect(session).toMatchObject({ remoteSessionId: "thr_1", modelProvider: "openai" });
    await expect(runtime.resumeSession({ localSessionId: "new-local", remoteSessionId: "thr_1",
      agentName: "codex", cwd: process.cwd(), ...target })).rejects.toThrow("不同的任务 ID");
    expect(runtime.getSession("new-local")).toBeUndefined();
  });

  test.each(["provider", "id"])("verifies %s before starting a turn after reconnect", async (mismatch) => {
    const first = new FakeAppServerClient();
    const second = new FakeAppServerClient();
    first.startResult = targetResponse;
    second.resumeResult = mismatch === "provider" ? oldResponse : { ...targetResponse, thread: { id: "unexpected" } };
    let current = first;
    let disconnected: ((error: Error) => void) | undefined;
    const runtime = new CodexRuntime({ ...provider(first), getClient: async () => current,
      onDisconnect: (listener) => { disconnected = listener; return () => { disconnected = undefined; }; } }, logger());
    await runtime.createSession({ localSessionId: "s", agentName: "codex", cwd: process.cwd(), ...target });
    current = second;
    disconnected?.(new Error("process exited"));
    await expect(runtime.startTurn("s", "do not send yet")).rejects.toThrow(mismatch === "provider" ? "Provider 未生效" : "不同的任务 ID");
    expect(second.requests.map((request) => request.method)).toEqual(["thread/resume"]);
    expect(runtime.getSession("s")).toMatchObject({ remoteSessionId: "thr_1", modelProvider: "azure" });
    second.resumeResult = targetResponse;
    await runtime.startTurn("s", "retry verified");
    expect(second.requests.map((request) => request.method)).toEqual(["thread/resume", "thread/resume", "config/read", "turn/start"]);
  });

  test("preserves a local next-turn model override across ordinary resume and reconnect", async () => {
    const client = new FakeAppServerClient();
    client.resumeResult = oldResponse;
    let disconnected: ((error: Error) => void) | undefined;
    const runtime = new CodexRuntime({ ...provider(client),
      onDisconnect: (listener) => { disconnected = listener; return () => { disconnected = undefined; }; } }, logger());
    await runtime.resumeSession({ localSessionId: "s", remoteSessionId: "thr_1", agentName: "codex", cwd: process.cwd(),
      modelProvider: "openai", model: "new-model", reasoningEffort: "high", permissionMode: "auto" });
    await runtime.setModel("s", "newer-model");
    disconnected?.(new Error("process exited"));
    client.requests = [];
    await runtime.startTurn("s", "use the local model override");
    expect(client.requests.map((request) => request.method)).toEqual(["thread/resume", "turn/start"]);
    expect(client.requests.at(-1)?.params).toMatchObject({ threadId: "thr_1", model: "newer-model" });
  });

  test("retains the reconnect requirement when persistence completes after a disconnect", async () => {
    const first = new FakeAppServerClient();
    const second = new FakeAppServerClient();
    first.startResult = oldResponse;
    first.resumeResult = targetResponse;
    second.resumeResult = targetResponse;
    first.readResult = { thread: { id: "thr_1", preview: "history", status: { type: "idle" } } };
    let current = first;
    let disconnected: ((error: Error) => void) | undefined;
    const runtime = new CodexRuntime({ ...provider(first), getClient: async () => current,
      onDisconnect: (listener) => { disconnected = listener; return () => { disconnected = undefined; }; } }, logger());
    await runtime.createSession({ localSessionId: "s", agentName: "codex", cwd: process.cwd(),
      modelProvider: "openai", model: "gpt-test", reasoningEffort: "medium", permissionMode: "auto" });
    let finish!: () => void;
    const persisted = new Promise<void>((resolve) => { finish = resolve; });
    const persist = vi.fn(async () => persisted);
    const switching = runtime.setExecutionSettings("s", target, persist);
    await vi.waitFor(() => expect(persist).toHaveBeenCalledOnce());
    current = second;
    disconnected?.(new Error("process exited during persistence"));
    finish();
    await switching;
    await runtime.startTurn("s", "resume before starting");
    expect(second.requests.map((request) => request.method)).toEqual(["thread/resume", "config/read", "turn/start"]);
    expect(second.requests[0]?.params).toMatchObject({ threadId: "thr_1", modelProvider: "azure" });
    expect(runtime.getSession("s")).toMatchObject({ remoteSessionId: "thr_1", ...target });
  });

  test("prepares a local settings snapshot without contacting the App Server and reuses it", async () => {
    const client = new FakeAppServerClient();
    const getClient = vi.fn(async () => client);
    const runtime = new CodexRuntime({ ...provider(client), getClient }, logger());
    const input = { localSessionId: "s", remoteSessionId: "thr_saved", agentName: "codex", cwd: process.cwd(),
      title: "Saved task", modelProvider: "unavailable", model: "saved-model", permissionMode: "auto" as const };
    const session = await runtime.prepareSessionForSettings(input);
    expect(session).toMatchObject(input);
    expect(runtime.getSession("s")).toBe(session);
    expect(await runtime.prepareSessionForSettings({ ...input, modelProvider: "different" })).toBe(session);
    expect(session.modelProvider).toBe("unavailable");
    expect(getClient).not.toHaveBeenCalled();
    expect(client.requests).toEqual([]);
  });

  test("verifies a prepared session before its first turn", async () => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime(provider(client), logger());
    await runtime.prepareSessionForSettings({ localSessionId: "s", remoteSessionId: "thr_1",
      agentName: "codex", cwd: process.cwd(), ...target });
    client.resumeResult = oldResponse;
    await expect(runtime.startTurn("s", "must verify")).rejects.toThrow("Provider 未生效");
    expect(client.requests.map((request) => request.method)).toEqual(["thread/resume"]);
    client.resumeResult = targetResponse;
    await runtime.startTurn("s", "now verified");
    expect(client.requests.map((request) => request.method)).toEqual(["thread/resume", "thread/resume", "config/read", "turn/start"]);
  });

  test("switches a prepared session directly to the target without first resuming the dead Provider", async () => {
    const client = new FakeAppServerClient();
    client.resumeResult = targetResponse;
    client.readResult = { thread: { id: "thr_1", preview: "failed prompt", status: { type: "notLoaded" } } };
    client.unsubscribeResult = { status: "notLoaded" };
    const runtime = new CodexRuntime(provider(client), logger());
    await runtime.prepareSessionForSettings({ localSessionId: "s", remoteSessionId: "thr_1",
      agentName: "codex", cwd: process.cwd(), ...target, modelProvider: "dead-provider" });
    const persist = vi.fn(async () => undefined);
    const session = await runtime.setExecutionSettings("s", target, persist);
    expect(client.requests.map((request) => request.method)).toEqual(["thread/read", "thread/read", "thread/unsubscribe", "thread/resume"]);
    expect(client.requests.at(-1)?.params).toMatchObject({ threadId: "thr_1", modelProvider: "azure" });
    expect(session).toMatchObject({ remoteSessionId: "thr_1", ...target });
    expect(persist).toHaveBeenCalledWith(expect.objectContaining({ remoteSessionId: "thr_1", ...target }));
  });
});

describe("CodexRuntime mode confirmations", () => {
  const requestId = "mode:thr_1:request_1";
  const notification = {
    threadId: "thr_1", turnId: "turn_1", requestId: "request_1", targetMode: "default",
    reason: "Review the implementation plan", allowedPrompts: [{ tool: "PowerShell", prompt: "run tests" }],
  };

  async function setup(permissionMode: "auto" | "confirm" = "confirm", family: "codex" | "traex" = "traex", rolloutPath?: string) {
    const client = new FakeAppServerClient();
    if (rolloutPath) client.startResult = { thread: { id: "thr_1", path: rolloutPath } };
    let disconnect: ((error: Error) => void) | undefined;
    const log = logger();
    const runtime = new CodexRuntime({
      ...provider(client),
      getAgentFamily: () => family,
      onDisconnect: (listener) => { disconnect = listener; return () => { disconnect = undefined; }; },
    }, log);
    const events: RuntimeEvent[] = [];
    runtime.onEvent((event) => events.push(event));
    await runtime.createSession({ localSessionId: "s1", agentName: family, cwd: process.cwd(), permissionMode });
    await runtime.startTurn("s1", "create a plan");
    events.length = 0;
    return { client, runtime, events, log, disconnect: () => disconnect?.(new Error("process exited")) };
  }

  const missingModeError = () => new AppServerRequestError("mode/change/respond", -32600,
    "failed to respond to mode change request: No pending mode change found for request_id: request_1");
  function planEntryRecords(callId: string, format: "history_mutation" | "response_item"): string {
    return [
      { type: "function_call", name: "EnterPlanMode", call_id: callId, arguments: "{}" },
      { type: "function_call_output", call_id: callId, output: "Entered plan mode. More instructions." },
    ].map((item) => JSON.stringify({ type: format, payload: format === "history_mutation" ? {
      version: 1, turn_id: "turn_1", operation: "append", items: [item],
    } : { ...item, internal_chat_message_metadata_passthrough: { turn_id: "turn_1" } } }) + "\n").join("");
  }

  test.each([
    ["history_mutation", undefined], ["history_mutation", "source_call"],
    ["response_item", undefined], ["response_item", "source_call"],
  ] as const)("verifies an already completed %s plan entry without manual controls (%s)", async (format, sourceToolCallId) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-plan-"));
    const file = path.join(dir, "rollout.jsonl");
    fs.writeFileSync(file, planEntryRecords(sourceToolCallId ?? "request_1", format));
    const { client, runtime, events, log } = await setup("auto", "traex", file);
    try {
      client.modeChangeResponse = async () => { throw missingModeError(); };
      const params = { ...notification, targetMode: "plan", sourceToolCallId };
      client.emit("mode/changeRequested", params);
      client.emit("mode/changeRequested", params);
      await vi.waitFor(() => expect(events.filter((e) => e.type === "approval_resolved")).toHaveLength(1));
      expect(events).toEqual([
        expect.objectContaining({ type: "approval_requested", request: expect.objectContaining({ automatic: true }) }),
        { type: "approval_resolved", sessionId: "s1", turnId: "turn_1", requestId, decision: "accept", automatic: true },
      ]);
      client.emit("mode/changeResolved", { ...params, decision: "approved" });
      client.emit("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } });
      expect(events.filter((e) => e.type === "approval_resolved")).toHaveLength(1);
      expect(events.at(-1)).not.toHaveProperty("approvedPlan");
      expect(log.warn).not.toHaveBeenCalled();
      expect(client.requests.filter((r) => r.method === "mode/change/respond")).toHaveLength(1);
      expect(client.requests.some((r) => r.method === "thread/read" || r.method === "thread/turns/list")).toBe(false);
    } finally { runtime.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  });

  test("waits briefly for the completed plan entry to flush", async () => {
    const verify = vi.spyOn(traePlanEntry, "hasCompletedTraePlanEntry").mockResolvedValueOnce(false).mockResolvedValue(true);
    const { client, runtime, events } = await setup("auto", "traex", "test-rollout.jsonl");
    try {
      client.modeChangeResponse = async () => { throw missingModeError(); };
      client.emit("mode/changeRequested", { ...notification, targetMode: "plan" });
      await vi.waitFor(() => expect(events.filter((e) => e.type === "approval_resolved")).toHaveLength(1));
      expect(verify).toHaveBeenCalledTimes(2);
      expect(events.filter((e) => e.type === "approval_requested")).toHaveLength(1);
    } finally { runtime.close(); verify.mockRestore(); }
  });

  test.each(["missing", "unreadable", "no-path", "transport", "different-request", "exit-plan"])(
    "does not infer success without verified matching plan entry: %s", async (scenario) => {
      const verify = vi.spyOn(traePlanEntry, "hasCompletedTraePlanEntry").mockResolvedValue(scenario !== "missing");
      if (scenario === "unreadable") verify.mockRejectedValue(new Error("cannot read rollout"));
      const { client, runtime, events } = await setup("auto", "traex", scenario === "no-path" ? undefined : "test-rollout.jsonl");
      try {
        client.modeChangeResponse = async () => {
          if (scenario === "transport") throw new Error("transport failed");
          if (scenario === "different-request") throw new AppServerRequestError("mode/change/respond", -32600,
            "failed to respond to mode change request: No pending mode change found for request_id: another_request");
          throw missingModeError();
        };
        client.emit("mode/changeRequested", { ...notification, targetMode: scenario === "exit-plan" ? "default" : "plan" });
        await vi.waitFor(() => expect(events).toHaveLength(2));
        expect(events[1]).toMatchObject({ type: "approval_requested", request: { automatic: false, reason: expect.stringContaining("自动同意失败") } });
        expect(events.some((e) => e.type === "approval_resolved")).toBe(false);
        expect(verify).toHaveBeenCalledTimes(["missing", "unreadable"].includes(scenario) ? 3 : 0);
      } finally { runtime.close(); verify.mockRestore(); }
    },
  );

  test.each(["completed", "interrupted", "failed", "disconnect", "resolved", "close"])(
    "does not revive a request during verification after %s", async (scenario) => {
      let finish!: (value: boolean) => void;
      const verify = vi.spyOn(traePlanEntry, "hasCompletedTraePlanEntry").mockImplementation(
        () => new Promise<boolean>((resolve) => { finish = resolve; }),
      );
      const { client, runtime, events, disconnect, log } = await setup("auto", "traex", "test-rollout.jsonl");
      try {
        client.modeChangeResponse = async () => { throw missingModeError(); };
        client.emit("mode/changeRequested", { ...notification, targetMode: "plan" });
        await vi.waitFor(() => expect(finish).toBeDefined());
        if (scenario === "disconnect") disconnect();
        else if (scenario === "close") runtime.close();
        else if (scenario === "resolved") client.emit("mode/changeResolved", { ...notification, targetMode: "plan", decision: "rejected" });
        else client.emit("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: scenario } });
        const count = events.length;
        finish(true);
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(events).toHaveLength(count);
        expect(log.warn).not.toHaveBeenCalled();
      } finally { runtime.close(); verify.mockRestore(); }
    },
  );

  test.each(["plan", "default"])("requires explicit confirmation for %s in confirm mode", async (targetMode) => {
    const { client, runtime, events } = await setup();
    client.emit("mode/changeRequested", { ...notification, targetMode });
    client.emit("mode/changeRequested", { ...notification, targetMode });
    expect(events).toEqual([{
      type: "approval_requested", sessionId: "s1", turnId: "turn_1",
      request: {
        id: requestId, kind: "mode_change",
        title: targetMode === "default" ? "确认方案并开始执行" : "确认进入规划模式",
        reason: "Review the implementation plan\n- PowerShell: run tests",
        options: [
          { id: "accept", label: targetMode === "default" ? "Approve Plan" : "Enter Plan Mode" },
          { id: "decline", label: "Reject" }, { id: "cancel", label: "Cancel Request" },
        ],
      },
    }]);
    expect(client.requests.some((entry) => entry.method === "mode/change/respond")).toBe(false);
    expect(runtime.getSession("s1")?.activeTurnId).toBe("turn_1");
    runtime.close();
  });

  test.each(["plan", "default"])("automatically approves TraeX %s once in auto mode", async (targetMode) => {
    const { client, runtime, events } = await setup("auto");
    try {
      client.emit("mode/changeRequested", { ...notification, targetMode });
      client.emit("mode/changeRequested", { ...notification, targetMode });
      await vi.waitFor(() => expect(events.filter((event) => event.type === "approval_resolved")).toHaveLength(1));
      expect(client.requests.filter((r) => r.method === "mode/change/respond")).toEqual([{
        method: "mode/change/respond", params: { threadId: "thr_1", requestId: "request_1", decision: "approved" },
      }]);
      expect(events[0]).toMatchObject({ type: "approval_requested", request: { automatic: true } });
      expect(events[1]).toEqual({ type: "approval_resolved", sessionId: "s1", turnId: "turn_1", requestId, decision: "accept", automatic: true });
      client.emit("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } });
      if (targetMode === "default") expect(events.at(-1)).toMatchObject({ type: "turn_completed", approvedPlan: true });
      else expect(events.at(-1)).not.toHaveProperty("approvedPlan");
    } finally { runtime.close(); }
  });

  test("does not auto approve mode changes from other runtimes", async () => {
    const { client, runtime, events } = await setup("auto", "codex");
    client.emit("mode/changeRequested", notification);
    await Promise.resolve();
    expect(client.requests.some((r) => r.method === "mode/change/respond")).toBe(false);
    expect(events[0]).toMatchObject({ type: "approval_requested" });
    expect(events[0]).not.toHaveProperty("request.automatic");
    runtime.close();
  });

  test.each(["resolved-first", "terminal-first"])("hands off an automatically approved plan once (%s)", async (order) => {
    const { client, runtime, events } = await setup("auto");
    try {
      client.modeChangeResponse = async () => {
        if (order === "resolved-first") client.emit("mode/changeResolved", { ...notification, decision: "approved" });
        client.emit("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } });
      };
      client.emit("mode/changeRequested", notification);
      await vi.waitFor(() => expect(events.filter((e) => e.type === "turn_completed")).toHaveLength(1));
      expect(events.filter((e) => e.type === "approval_resolved")).toEqual([
        expect.objectContaining({ decision: "accept", automatic: true }),
      ]);
      expect(events.at(-1)).toMatchObject({ type: "turn_completed", approvedPlan: true });
    } finally { runtime.close(); }
  });

  test("falls back to manual confirmation after an automatic response fails", async () => {
    const { client, runtime, events } = await setup("auto");
    try {
      client.modeChangeResponse = async () => { throw new Error("transport failed"); };
      client.emit("mode/changeRequested", notification);
      await vi.waitFor(() => expect(events.filter((e) => e.type === "approval_requested")).toHaveLength(2));
      expect(events.at(-1)).toMatchObject({ request: { automatic: false, reason: expect.stringContaining("自动同意失败") } });
      expect(events.some((e) => e.type === "approval_resolved")).toBe(false);
      client.modeChangeResponse = undefined;
      await runtime.respondToApproval("s1", requestId, "accept");
      expect(events.at(-1)).toMatchObject({ type: "approval_resolved", decision: "accept" });
      expect(events.at(-1)).not.toHaveProperty("automatic");
    } finally { runtime.close(); }
  });

  test("does not approve or resurrect a cancelled automatic request", async () => {
    const { client, runtime, events } = await setup("auto");
    client.emit("mode/changeRequested", notification);
    client.emit("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "interrupted" } });
    await new Promise((resolve) => setImmediate(resolve));
    expect(client.requests.some((r) => r.method === "mode/change/respond")).toBe(false);
    expect(events.filter((e) => e.type === "approval_requested")).toHaveLength(1);
    expect(events.filter((e) => e.type === "approval_resolved")).toHaveLength(0);
    runtime.close();
  });

  test("uses the current permission setting for each new plan request", async () => {
    const { client, runtime, events } = await setup("auto");
    try {
      await runtime.setPermissionMode("s1", "confirm");
      client.emit("mode/changeRequested", notification);
      expect(events[0]).not.toHaveProperty("request.automatic");
      expect(client.requests.some((r) => r.method === "mode/change/respond")).toBe(false);
      await runtime.respondToApproval("s1", requestId, "decline");
      await runtime.setPermissionMode("s1", "auto");
      client.emit("mode/changeRequested", { ...notification, requestId: "request_2" });
      await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: "approval_resolved", automatic: true }));
      expect(client.requests.filter((r) => r.method === "mode/change/respond")).toHaveLength(2);
    } finally { runtime.close(); }
  });

  test("does not claim automatic approval or continue if the backend rejects the request", async () => {
    const { client, runtime, events } = await setup("auto");
    try {
      client.modeChangeResponse = async () => {
        client.emit("mode/changeResolved", { ...notification, decision: "rejected" });
        client.emit("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } });
      };
      client.emit("mode/changeRequested", notification);
      await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: "turn_completed" }));
      const resolved = events.find((e) => e.type === "approval_resolved");
      expect(resolved).toMatchObject({ decision: "decline" });
      expect(resolved).not.toHaveProperty("automatic");
      expect(events.at(-1)).not.toHaveProperty("approvedPlan");
    } finally { runtime.close(); }
  });

  test.each([
    ["accept", "approved"], ["decline", "rejected"], ["cancel", "cancelled"],
  ] as const)("sends %s as %s without completing the turn", async (decision, remoteDecision) => {
    const { client, runtime, events } = await setup();
    client.emit("mode/changeRequested", notification);
    await runtime.respondToApproval("s1", requestId, decision);
    expect(client.requests.at(-1)).toEqual({
      method: "mode/change/respond", params: { threadId: "thr_1", requestId: "request_1", decision: remoteDecision },
    });
    expect(events.at(-1)).toEqual({ type: "approval_resolved", sessionId: "s1", turnId: "turn_1", requestId, decision });
    expect(runtime.getSession("s1")?.activeTurnId).toBe("turn_1");
    client.emit("mode/changeRequested", notification);
    expect(events.filter((event) => event.type === "approval_requested")).toHaveLength(1);
    await expect(runtime.respondToApproval("s1", requestId, decision)).rejects.toThrow("no longer pending");
    runtime.close();
  });

  test("rejects incorrect sessions and unsupported decisions while retaining the request", async () => {
    const { client, runtime } = await setup();
    client.emit("mode/changeRequested", notification);
    await expect(runtime.respondToApproval("s2", requestId, "accept")).rejects.toThrow("no longer pending");
    await expect(runtime.respondToApproval("s1", requestId, "acceptForSession")).rejects.toThrow("Invalid mode change decision");
    expect(client.requests.some((entry) => entry.method === "mode/change/respond")).toBe(false);
    await runtime.respondToApproval("s1", requestId, "decline");
    runtime.close();
  });

  test("retains failed confirmations for retry and blocks concurrent responses", async () => {
    const { client, runtime, events } = await setup();
    client.emit("mode/changeRequested", notification);
    let fail: ((error: Error) => void) | undefined;
    client.modeChangeResponse = () => new Promise<void>((_resolve, reject) => { fail = reject; });
    const response = runtime.respondToApproval("s1", requestId, "accept");
    const rejected = expect(response).rejects.toThrow("transport failed");
    await vi.waitFor(() => expect(fail).toBeDefined());
    await expect(runtime.respondToApproval("s1", requestId, "accept")).rejects.toThrow("already in progress");
    fail?.(new Error("transport failed"));
    await rejected;
    expect(events.filter((event) => event.type === "approval_resolved")).toHaveLength(0);
    client.modeChangeResponse = undefined;
    await runtime.respondToApproval("s1", requestId, "accept");
    expect(events.filter((event) => event.type === "approval_resolved")).toHaveLength(1);
    runtime.close();
  });

  test.each([
    ["approved", "accept"], ["rejected", "decline"], ["cancelled", "cancel"],
  ] as const)("handles a remote %s resolution once", async (decision, localDecision) => {
    const { client, runtime, events } = await setup();
    client.emit("mode/changeRequested", notification);
    client.emit("mode/changeResolved", { ...notification, targetMode: "plan", decision });
    client.emit("mode/changeResolved", { ...notification, requestId: "unrelated", decision });
    expect(events.filter((event) => event.type === "approval_resolved")).toHaveLength(0);
    client.emit("mode/changeResolved", { ...notification, decision });
    client.emit("mode/changeResolved", { ...notification, decision });
    expect(events.filter((event) => event.type === "approval_resolved")).toEqual([{
      type: "approval_resolved", sessionId: "s1", turnId: "turn_1", requestId, decision: localDecision,
    }]);
    await expect(runtime.respondToApproval("s1", requestId, "accept")).rejects.toThrow("no longer pending");
    runtime.close();
  });

  test("does not resolve twice when the remote notification precedes the response", async () => {
    const { client, runtime, events } = await setup();
    client.emit("mode/changeRequested", notification);
    client.modeChangeResponse = async () => { client.emit("mode/changeResolved", { ...notification, decision: "approved" }); };
    await runtime.respondToApproval("s1", requestId, "accept");
    expect(events.filter((event) => event.type === "approval_resolved")).toHaveLength(1);
    runtime.close();
  });

  test.each(["completed", "interrupted", "failed", "disconnect", "close"])("clears pending confirmations on %s", async (status) => {
    const { client, runtime, disconnect } = await setup();
    client.emit("mode/changeRequested", notification);
    if (status === "disconnect") disconnect();
    else if (status === "close") runtime.close();
    else client.emit("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status } });
    client.emit("mode/changeRequested", notification);
    await expect(runtime.respondToApproval("s1", requestId, "accept")).rejects.toThrow("no longer pending");
    expect(client.requests.some((entry) => entry.method === "mode/change/respond")).toBe(false);
    runtime.close();
  });

  test("keeps plan text in progress rather than the final answer", async () => {
    const { client, runtime, events } = await setup();
    client.emit("item/plan/delta", { threadId: "thr_1", turnId: "turn_1", itemId: "plan_1", delta: "Review" });
    client.emit("item/completed", { threadId: "thr_1", turnId: "turn_1", item: { id: "plan_1", type: "plan", text: "Review and test" } });
    client.emit("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } });
    expect(events.filter((event) => event.type === "progress")).toEqual([
      { type: "progress", sessionId: "s1", turnId: "turn_1", activityId: "commentary:plan:plan_1", text: "Review", append: true },
      { type: "progress", sessionId: "s1", turnId: "turn_1", activityId: "commentary:plan:plan_1", text: "Review and test", append: false },
    ]);
    expect(events).toContainEqual(expect.objectContaining({ type: "turn_completed", finalResponse: "" }));
    runtime.close();
  });

  test.each(["resolved-first", "response-first", "terminal-first"])("hands off an approved plan once (%s)", async (order) => {
    const { client, runtime, events } = await setup();
    client.emit("mode/changeRequested", notification);
    const completed = () => client.emit("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } });
    client.modeChangeResponse = async () => {
      if (order === "resolved-first") client.emit("mode/changeResolved", { ...notification, decision: "approved" });
      if (order !== "response-first") completed();
    };
    await runtime.respondToApproval("s1", requestId, "accept");
    completed();
    expect(events.filter((event) => event.type === "turn_completed")).toEqual([
      expect.objectContaining({ turnId: "turn_1", approvedPlan: true }),
    ]);
    expect(events.filter((event) => event.type === "approval_resolved")).toHaveLength(1);
    client.nextTurnId = "turn_2";
    await runtime.startTurn("s1", { text: "Implement the approved plan", collaborationMode: "default" });
    expect(client.requests.at(-1)).toMatchObject({ method: "turn/start", params: {
      threadId: "thr_1", model: "gpt-test", effort: "medium", approvalPolicy: "on-request",
      collaborationMode: { mode: "default", settings: {
        model: "gpt-test", reasoning_effort: "medium", developer_instructions: null,
      } },
    } });
    client.emit("turn/completed", { threadId: "thr_1", turn: { id: "turn_2", status: "completed" } });
    expect(events.at(-1)).not.toHaveProperty("approvedPlan");
    runtime.close();
  });

  test.each(["decline", "cancel", "enter-plan", "external", "failed", "interrupted", "tools-continued"])(
    "does not hand off for %s", async (scenario) => {
      const { client, runtime, events } = await setup();
      client.emit("mode/changeRequested", { ...notification, targetMode: scenario === "enter-plan" ? "plan" : "default" });
      if (scenario === "external") client.emit("mode/changeResolved", { ...notification, decision: "approved" });
      else await runtime.respondToApproval("s1", requestId, scenario === "decline" || scenario === "cancel" ? scenario : "accept");
      if (scenario === "tools-continued") client.emit("item/started", { threadId: "thr_1", turnId: "turn_1",
        item: { id: "tool_1", type: "commandExecution", command: "echo implemented", status: "inProgress" } });
      client.emit("turn/completed", { threadId: "thr_1", turn: {
        id: "turn_1", status: scenario === "failed" || scenario === "interrupted" ? scenario : "completed",
      } });
      expect(events.at(-1)).not.toHaveProperty("approvedPlan");
      runtime.close();
    },
  );

  test("does not hang or continue when approval fails after a terminal notification", async () => {
    const { client, runtime, events } = await setup();
    client.emit("mode/changeRequested", notification);
    client.modeChangeResponse = async () => {
      client.emit("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } });
      throw new Error("approval rejected");
    };
    await expect(runtime.respondToApproval("s1", requestId, "accept")).rejects.toThrow("approval rejected");
    expect(events.filter((event) => event.type === "turn_completed")).toHaveLength(1);
    expect(events.at(-1)).not.toHaveProperty("approvedPlan");
    runtime.close();
  });

  test("does not hand off when the backend starts tools before the approval RPC completes", async () => {
    const { client, runtime, events } = await setup();
    client.emit("mode/changeRequested", notification);
    client.modeChangeResponse = async () => {
      client.emit("item/started", { threadId: "thr_1", turnId: "turn_1",
        item: { id: "tool_1", type: "commandExecution", command: "echo implemented", status: "inProgress" } });
      client.emit("turn/completed", { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } });
    };
    await runtime.respondToApproval("s1", requestId, "accept");
    expect(events.filter((event) => event.type === "turn_completed")).toHaveLength(1);
    expect(events.at(-1)).not.toHaveProperty("approvedPlan");
    runtime.close();
  });
});

describe("native skills", () => {
  test.each(["codex", "traex"] as const)("maps %s skills and sends typed input on start and steer", async family => {
    const client = new FakeAppServerClient();
    const runtime = new CodexRuntime({ ...provider(client), getAgentFamily: () => family }, logger());
    const cwd = process.cwd(), skill = { name:"review", path:path.join(cwd,"SKILL.md") };
    client.skillsResult = {data:[{cwd,skills:[{...skill,enabled:true,scope:"repo",description:"Long",interface:{shortDescription:"Short"},extra:true}],errors:[]}]};
    try {
      expect(await runtime.listSkills(cwd)).toEqual({skills:[{...skill,enabled:true,scope:"repo",description:"Short"}],errors:[]});
      await runtime.createSession({localSessionId:"s",agentName:family,cwd,permissionMode:"auto"});
      await runtime.startTurn("s", {text:"Review",skills:[skill]});
      await runtime.steerTurn("s", "turn_1", {text:"",skills:[skill]});
      expect(client.requests.find(item => item.method === "turn/start")?.params).toMatchObject({input:[{type:"text",text:"Review"},{type:"skill",...skill}]});
      expect(client.requests.find(item => item.method === "turn/steer")?.params).toMatchObject({input:[{type:"skill",...skill}]});
      expect(client.requests.filter(item => item.method === "skills/list").map(item => item.params))
        .toEqual([{cwds:[cwd],forceReload:false},{cwds:[cwd],forceReload:true},{cwds:[cwd],forceReload:true}]);
      client.skillsResult = {data:[{cwd,skills:[{...skill,enabled:false,scope:"repo"}],errors:[]}]};
      await expect(runtime.steerTurn("s","turn_1",{text:"Continue",skills:[skill]})).rejects.toThrow("不可用");
      expect(client.requests.filter(item => item.method === "turn/steer")).toHaveLength(1);
    } finally { runtime.close(); }
  });
  test("rejects a missing project response and preserves skill loader errors", async () => {
    const client = new FakeAppServerClient(), runtime = new CodexRuntime(provider(client),logger());
    try {
      client.skillsResult = {data:[]};
      await expect(runtime.listSkills(process.cwd())).rejects.toThrow("当前项目");
      const errors = [{path:"bad/SKILL.md",message:"invalid metadata"}];
      client.skillsResult = {data:[{cwd:process.cwd(),skills:[],errors}]};
      expect(await runtime.listSkills(process.cwd(),true)).toEqual({skills:[],errors});
    } finally { runtime.close(); }
  });
});

class FakeAppServerClient {
  skillsResult: unknown;
  quotaResult: unknown;
  requests: Array<{ method: string; params: unknown }> = [];
  timeouts: Array<{ method: string; timeoutMs: number | undefined }> = [];
  startResult: unknown = { thread: { id: "thr_1" }, model: "gpt-test", reasoningEffort: "medium" };
  startErrors: Error[] = [];
  resumeResult: unknown = { thread: { id: "thr_1", turns: [] }, model: "gpt-test", reasoningEffort: "medium" };
  resumeResults: unknown[] = [];
  revertError?: Error;
  unsubscribeResult: unknown = { status: "unsubscribed" };
  unsubscribeErrors: Error[] = [];
  unsubscribeResponse?: () => Promise<void>;
  archiveErrors: Error[] = [];
  forkResult: unknown = { thread: { id: "thr_forked", turns: [] }, model: "gpt-test", reasoningEffort: "medium" };
  forkErrors: Error[] = [];
  readResult: unknown = { thread: { id: "thr_1", name: null, preview: "" } };
  readErrors: Error[] = [];
  readResults: unknown[] = [];
  turnListResults: unknown[] = [];
  turnListErrors: Error[] = [];
  listResult: unknown = { data: [], nextCursor: null };
  listErrors: Error[] = [];
  turnStartErrors: Error[] = [];
  nextTurnId = "turn_1";
  injectResponse?: () => Promise<void>;
  modeChangeResponse?: () => Promise<void>;
  configResult: unknown = { config: { model_provider: "openai", model_providers: {} } };
  modelListResult: unknown = { data: [{
    id: "gpt-test",
    displayName: "GPT Test",
    isDefault: true,
    supportedReasoningEfforts: [
      { reasoningEffort: "low", description: "Fast" },
      { reasoningEffort: "medium", description: "Balanced" },
    ],
    defaultReasoningEffort: "medium",
  }] };
  goalResult: RuntimeGoal | null = null;
  private notificationListener?: (method: string, params: unknown) => void;
  private readonly requestHandlers = new Map<
    string,
    (params: unknown, id: string | number, method: string) => Promise<unknown>
  >();

  async request<T>(method: string, params?: unknown, timeoutMs?: number): Promise<T> {
    this.requests.push({ method, params });
    this.timeouts.push({ method, timeoutMs });
    if (method === "thread/inject_items") await this.injectResponse?.();
    if (method === "turn/btw") return {turnId:this.requests.filter(r => r.method === method).length === 1 ? "first" : "second"} as T;
    if (method === "skills/list") return this.skillsResult as T;
    if (method === "account/rateLimits/read") {
      if (this.quotaResult instanceof Error) throw this.quotaResult;
      return this.quotaResult as T;
    }
    if (method === "mode/change/respond") {
      await this.modeChangeResponse?.();
      return {} as T;
    }
    if (method === "thread/start") {
      const error = this.startErrors.shift();
      if (error) throw error;
      return this.startResult as T;
    }
    if (method === "thread/archive") {
      const error = this.archiveErrors.shift();
      if (error) throw error;
      return {} as T;
    }
    if (method === "thread/resume") {
      const result = this.resumeResults.shift() ?? this.resumeResult;
      if (result instanceof Error) throw result;
      return result as T;
    }
    if (method === "thread/unsubscribe") {
      const error = this.unsubscribeErrors.shift();
      if (error) throw error;
      await this.unsubscribeResponse?.();
      return this.unsubscribeResult as T;
    }
    if (method === "thread/revert") {
      if (this.revertError) throw this.revertError;
      return { thread: { id: (params as { threadId: string }).threadId } } as T;
    }
    if (method === "thread/fork") {
      const error = this.forkErrors.shift();
      if (error) throw error;
      return this.forkResult as T;
    }
    if (method === "thread/read") {
      if ((params as { includeTurns?: boolean }).includeTurns) throw new Error("Full history must not be requested");
      const error = this.readErrors.shift();
      if (error) throw error;
      const result = (this.readResults.shift() ?? this.readResult) as { thread: Record<string, unknown> };
      return { thread: { ...result.thread, turns: [] } } as T;
    }
    if (method === "thread/turns/list") {
      const error = this.turnListErrors.shift();
      if (error) throw error;
      const turns = (this.readResult as { thread: { turns?: unknown[] } }).thread.turns ?? [];
      const limit = (params as { limit: number }).limit;
      return (this.turnListResults.shift() ?? { data: turns.slice().reverse().slice(0, limit), nextCursor: null }) as T;
    }
    if (method === "thread/list") {
      const error = this.listErrors.shift();
      if (error) throw error;
      return this.listResult as T;
    }
    if (method === "config/read") return this.configResult as T;
    if (method === "account/read") return { account: { type: "chatgpt" } } as T;
    if (method === "thread/goal/get") return { goal: this.goalResult } as T;
    if (method === "thread/goal/set") {
      const update = params as Partial<RuntimeGoal>;
      this.goalResult = {
        threadId: "thr_1",
        objective: update.objective ?? this.goalResult?.objective ?? "",
        status: update.status ?? this.goalResult?.status ?? "active",
        tokenBudget: update.tokenBudget ?? this.goalResult?.tokenBudget ?? null,
        tokensUsed: this.goalResult?.tokensUsed ?? 0,
        timeUsedSeconds: this.goalResult?.timeUsedSeconds ?? 0,
        createdAt: this.goalResult?.createdAt ?? 1_776_272_400,
        updatedAt: 1_776_272_460,
      };
      return { goal: this.goalResult } as T;
    }
    if (method === "thread/goal/clear") {
      const cleared = this.goalResult !== null;
      this.goalResult = null;
      return { cleared } as T;
    }
    if (method === "turn/start") {
      const error = this.turnStartErrors.shift();
      if (error) throw error;
      return { turn: { id: this.nextTurnId, status: "inProgress" } } as T;
    }
    if (method === "model/list") return this.modelListResult as T;
    return {} as T;
  }

  notify(): void {}

  registerRequestHandler(
    method: string,
    handler: (params: unknown, id: string | number, method: string) => Promise<unknown>,
  ): void {
    this.requestHandlers.set(method, handler);
  }

  onNotification(listener: (method: string, params: unknown) => void): () => void {
    this.notificationListener = listener;
    return () => {
      this.notificationListener = undefined;
    };
  }

  emit(method: string, params: unknown): void {
    this.notificationListener?.(method, params);
  }

  invokeRequest(method: string, id: string | number, params: unknown): Promise<unknown> {
    const handler = this.requestHandlers.get(method);
    if (!handler) throw new Error(`Missing request handler: ${method}`);
    return handler(params, id, method);
  }
}

function provider(client: FakeAppServerClient): AppServerClientProvider {
  return { getClient: async () => client, close: vi.fn() };
}

function logger() {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as any;
}
