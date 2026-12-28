import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Logger } from "pino";
import { describe, expect, test, vi } from "vitest";
import { AcpRequestError } from "../../src/acp/AcpJsonRpcConnection.js";
import type { AcpProcessManager } from "../../src/acp/AcpProcessManager.js";
import { AcpSessionManager } from "../../src/acp/AcpSessionManager.js";
import { antigravityAgent, inspectSupportedAgent } from "../../src/cli/AgentPrerequisites.js";
import { AcpRuntimeAdapter } from "../../src/runtime/AcpRuntimeAdapter.js";
import type { RuntimeEvent } from "../../src/runtime/types.js";

const base = {
  localSessionId: "local", agentName: "antigravity", cwd: process.cwd(), permissionMode: "confirm" as const,
};
const features = {
  sessionCapabilities: { resume: {}, additionalDirectories: {} },
  promptCapabilities: { image: true }, loadSession: true,
};

function fixture(agentCapabilities: object = features) {
  const connection = Object.assign(new EventEmitter(), {
    notify: vi.fn(), registerHandler: vi.fn(),
    request: vi.fn().mockResolvedValueOnce({
      protocolVersion: 1, agentCapabilities, authMethods: [{ id: "google" }, { id: "gemini" }],
    }),
  });
  let running = false;
  const managed = { connection };
  const processManager = {
    get: () => running ? managed : undefined,
    start: () => { running = true; return managed; },
  } as unknown as AcpProcessManager;
  const manager = new AcpSessionManager("antigravity", antigravityAgent, processManager, { debug: vi.fn() } as unknown as Logger);
  const runtime = new AcpRuntimeAdapter(manager);
  const events: RuntimeEvent[] = [];
  runtime.onEvent(event => events.push(event));
  return { runtime, connection, request: connection.request, events };
}

describe("Antigravity ACP", () => {
  test("only offers an installed CLI that supports the ACP subcommand", async () => {
    const run = vi.fn(async ({ display }: { display: string }) => ({
      status: 0, stdout: display === "agy --version" ? "agy 1.6.4" : "Usage: agy acp", stderr: "",
    }));
    expect(await inspectSupportedAgent("antigravity", { run })).toMatchObject({ state: "ready", installedVersion: "1.6.4" });
    expect(run.mock.calls.map(([cmd]) => cmd.display)).toEqual(["agy --version", "agy acp --help"]);
    expect(antigravityAgent).toMatchObject({ command: "agy", args: ["acp"], kind: "acp" });
  });

  test("restores the exact session, reapplying selections in order against session options", async () => {
    const { runtime, request } = fixture();
    const options = (model: string, level: string) => ({ configOptions: [
      { type: "select", category: "model", id: "variant", currentValue: model, options: [
        { group: "gemini", options: [{ value: "flash" }, { value: "pro", name: "Pro" }] },
      ] },
      { type: "select", id: "thought_level", currentValue: level,
        options: model === "flash" ? [{ value: "high" }] : [{ value: "high" }, { value: "low" }] },
    ] });
    request.mockResolvedValueOnce(options("flash", "high")).mockResolvedValueOnce(options("pro", "high"))
      .mockResolvedValueOnce(options("pro", "low"));
    const session = await runtime.resumeSession({
      ...base, remoteSessionId: "original", model: "pro", reasoningEffort: "low",
      runtimeWorkspaceRoots: [base.cwd, tmpdir()],
    });
    expect(request.mock.calls.slice(1).map(call => call.slice(0, 2))).toEqual([
      ["session/resume", { sessionId: "original", cwd: base.cwd, mcpServers: [], additionalDirectories: [tmpdir()] }],
      ["session/set_config_option", { sessionId: "original", configId: "variant", value: "pro" }],
      ["session/set_config_option", { sessionId: "original", configId: "thought_level", value: "low" }],
    ]);
    expect(session).toMatchObject({ remoteSessionId: "original", model: "pro", reasoningEffort: "low" });
    expect(runtime.listSessionModels("local")[1]).toMatchObject({ displayName: "Pro", defaultReasoningEffort: "low" });
    expect(runtime.capabilities("local")).toMatchObject({ workspace: true, resumeSession: true, steer: false,
      modelSelection: true, reasoningEffort: true, imageInput: true });
  });

  test("loads when resume is unavailable and never silently replaces the conversation", async () => {
    const { runtime, request } = fixture({ loadSession: true });
    request.mockResolvedValueOnce({});
    const input = { ...base, remoteSessionId: "original" };
    expect((await runtime.resumeSession(input)).remoteSessionId).toBe("original");
    expect(request.mock.calls[1]?.[0]).toBe("session/load");
    const unsupported = fixture({});
    await expect(unsupported.runtime.resumeSession(input)).rejects.toThrow("不支持恢复");
    expect(unsupported.request).toHaveBeenCalledTimes(1);
    const mismatched = fixture();
    mismatched.request.mockResolvedValueOnce({ sessionId: "different" });
    await expect(mismatched.runtime.resumeSession(input)).rejects.toThrow("ID 无效");
  });

  test("negotiates native fork independently of resume and registers the returned session", async () => {
    const { runtime, request, connection, events } = fixture({ sessionCapabilities: { fork: {}, additionalDirectories: {} } });
    expect(runtime.capabilities().fork).toBe(false);
    expect(request).not.toHaveBeenCalled();
    await runtime.prepareFork("parent");
    expect(runtime.capabilities()).toMatchObject({ fork: true, forkLatestOnly: true, resumeSession: false });
    const options = (currentValue: string) => ({ configOptions: [
      { type: "select", category: "model", id: "model", currentValue, options: [{ value: "one" }, { value: "two" }] },
    ] });
    request.mockResolvedValueOnce({ sessionId: "branch", ...options("one") }).mockResolvedValueOnce(options("two"));
    const session = await runtime.forkSession({ ...base, remoteSessionId: "parent", lastTurnId: "local-anchor",
      runtimeWorkspaceRoots: [base.cwd, tmpdir()], model: "two" });
    expect(session).toMatchObject({ remoteSessionId: "branch", model: "two", runtimeKind: "acp" });
    expect(request.mock.calls.slice(1).map(call => call.slice(0, 2))).toEqual([
      ["session/fork", { sessionId: "parent", cwd: base.cwd, mcpServers: [], additionalDirectories: [tmpdir()] }],
      ["session/set_config_option", { sessionId: "branch", configId: "model", value: "two" }],
    ]);
    let finish!: () => void;
    request.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve({ stopReason: "end_turn" }); }));
    await runtime.startTurn(base.localSessionId, "continue");
    expect(request).toHaveBeenLastCalledWith("session/prompt", { sessionId: "branch", prompt: [{ type: "text", text: "continue" }] });
    connection.emit("notification", "session/update", { sessionId: "branch", update: {
      sessionUpdate: "agent_message_chunk", content: { text: "response" },
    } });
    finish();
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: "turn_completed", sessionId: "local", finalResponse: "response" }));
  });

  test("never substitutes a fresh session, reuses the source or aliases another task on fork failure", async () => {
    const input = { ...base, remoteSessionId: "parent", lastTurnId: "anchor" };
    const unsupported = fixture();
    await expect(unsupported.runtime.forkSession(input)).rejects.toThrow("不支持创建分支");
    expect(unsupported.request).toHaveBeenCalledTimes(1);
    const { runtime, request } = fixture({ sessionCapabilities: { fork: {} } });
    request.mockResolvedValueOnce({ sessionId: "other" });
    await runtime.createSession({ ...base, localSessionId: "existing" });
    for (const sessionId of [undefined, "", " ", "parent", "other"]) {
      request.mockResolvedValueOnce({ sessionId });
      await expect(runtime.forkSession(input)).rejects.toThrow(/ID 无效|已由其他任务使用/);
      expect(runtime.getSession(base.localSessionId)).toBeUndefined();
    }
    expect(runtime.getSession("existing")?.remoteSessionId).toBe("other");
    expect(request.mock.calls.slice(2).every(call => call[0] === "session/fork")).toBe(true);
  });

  test("does not choose an account or launch an interactive sign-in", async () => {
    const { runtime, request } = fixture();
    request.mockRejectedValueOnce(new AcpRequestError(-32000, "session/new", "Login required"));
    await expect(runtime.createSession(base)).rejects.toThrow(/agy.*登录/);
    expect(request.mock.calls.map(call => call[0])).toEqual(["initialize", "session/new"]);
    expect(runtime.getSession("local")).toBeUndefined();
  });

  test("routes rich prompts, plan, thoughts, text and cancellation to the right local turn", async () => {
    const { runtime, request, connection, events } = fixture();
    request.mockResolvedValueOnce({ sessionId: "remote" });
    await runtime.createSession(base);
    let settle!: (value: { stopReason: string }) => void;
    request.mockReturnValueOnce(new Promise(resolve => { settle = resolve; }));
    const dir = await mkdtemp(path.join(tmpdir(), "acp-image-"));
    try {
      const file = path.join(dir, "test.png");
      await writeFile(file, "test");
      const turnId = await runtime.startTurn("local", { text: "hello", localImagePaths: [file] });
      expect(request).toHaveBeenLastCalledWith("session/prompt", { sessionId: "remote", prompt: [
        { type: "text", text: "hello" }, { type: "image", mimeType: "image/png", data: "dGVzdA==" },
      ] });
      for (const update of [
        { sessionUpdate: "plan", entries: [{ content: "run", status: "in_progress" }] },
        { sessionUpdate: "agent_thought_chunk", content: { text: "thinking" } },
        { sessionUpdate: "agent_message_chunk", content: { text: "reply" } },
      ]) connection.emit("notification", "session/update", { sessionId: "remote", update });
      const permission = connection.registerHandler.mock.calls[0]![1];
      const pending = permission({ sessionId: "remote", toolCall: { title: "test" },
        options: [{ kind: "allow_once", optionId: "ok" }] });
      const approval = events.find(event => event.type === "approval_requested")!;
      await runtime.respondToApproval("local", approval.request.id, "decline");
      await expect(pending).resolves.toEqual({ outcome: { outcome: "cancelled" } });
      await runtime.cancelTurn("local", turnId);
      expect(connection.notify).toHaveBeenCalledWith("session/cancel", { sessionId: "remote" });
      settle({ stopReason: "cancelled" });
      await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: "turn_cancelled", turnId, sessionId: "local" }));
      expect(events.map(event => event.type)).toEqual(["turn_started", "plan_updated", "reasoning_delta",
        "agent_text_delta", "approval_requested", "approval_resolved", "turn_cancelled"]);
      connection.emit("close");
      expect(runtime.getSession("local")).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
