import { describe, expect, test, vi } from "vitest";
import path from "node:path";
import { parseHTML } from "linkedom";
import MarkdownIt from "markdown-it";
import type { RuntimeSession } from "../../src/acp/AcpSessionManager.js";
import { HELP_CARDS } from "../../src/commands/CommandHelp.js";
import { COMMAND_NAMES, CommandRouter } from "../../src/commands/CommandRouter.js";
import { CardRenderer } from "../../src/feishu/CardRenderer.js";
import type { TurnViewState } from "../../src/presentation/turnViewTypes.js";

test("renders terminal delivery fallback without rejected content or execution controls", () => {
  const renderer = new CardRenderer();
  for (const [status, title] of [["completed", "已完成"], ["failed", "执行失败"], ["cancelled", "已停止"]] as const) {
    const input = { ...state(), status, prompt: "rejected prompt", taskTitle: "rejected title", error: "rejected error",
      activities: [{ kind: "assistant" as const, id: "a", text: "rejected content" }] };
    const card = renderer.renderTurnDeliveryFallback(input, "https://preview.test/turn", "https://preview.test/workspace");
    expect(card).toMatchObject({ header: { title: { content: expect.stringContaining(title) } } });
    const serialized = JSON.stringify(card);
    expect(serialized).toContain("https://preview.test/turn");
    expect(serialized).toContain("https://preview.test/workspace");
    expect(serialized).not.toContain("rejected");
    expect(serialized).not.toContain("turn_cancel");
    expect(serialized).not.toContain("turn_reset");
  }
});

test("shows model queue positions on the same running card without changing Codex status or controls", () => {
  const renderer = new CardRenderer();
  const input = { ...state(), status: "running" as const };
  expect(renderer.renderTurn(input)).toMatchObject({ header: { title: { content: expect.stringContaining("正在处理") } } });
  for (const position of [undefined, 0, 7]) {
    const queued = { ...input, modelQueue: { state: "waiting" as const, position, message: "<img src=x>" } };
    const label = position === undefined ? "模型排队中" : `模型排队中 · 第 ${position} 位`;
    const card = renderer.renderTurn(queued, "https://preview.test/turn");
    expect(card).toMatchObject({ header: { title: { content: expect.stringContaining(label) } } });
    expect(JSON.stringify(renderer.renderTurnDetails(queued))).toContain(label);
    expect(JSON.stringify(card)).toContain("turn_cancel");
    expect(JSON.stringify(card)).toContain("Preview");
    expect(JSON.stringify(card)).not.toContain("<img src=x>");
  }
  const compacting = { ...input, modelQueue: { state: "queued" as const, operation: "contextCompaction" as const } };
  expect(JSON.stringify(renderer.renderTurn(compacting))).toContain("上下文压缩排队中");
  for (const status of ["completed", "cancelled", "failed", "unknown", "waiting_for_approval"] as const) {
    expect(JSON.stringify(renderer.renderTurn({ ...compacting, status }))).not.toContain("排队中");
  }
  expect(renderer.renderTurn({ ...input, modelQueue: { state: "ready" } })).toEqual(renderer.renderTurn(input));
});

test("command cards retain the independent terminal link in running and completed states", () => {
  for (const status of ["running", "completed"] as const) {
    const card = JSON.stringify(new CardRenderer().renderShellCommandCard({
      command: "echo hello", cwd: "/tmp", output: "hello", status, elapsedMs: 100, outputTruncated: false,
      terminalUrl: "https://preview.example/terminal/A7k2M9qR",
    }));
    expect(card).toContain("[Open Terminal](https://preview.example/terminal/A7k2M9qR)");
    expect(card).toContain("输入终端密码连接");
  }
});

test("terminal management uses password links and has no approval decisions or password", () => {
  const card = new CardRenderer().renderTerminalAuthorization({ contextKey: "chat_id:source:thread_id:topic", commandCardMessageId: "command", shellStarted: false, requestId: "request", terminalId: "terminal", approvalToken: "token", cwd: "/tmp", expiresAt: Date.now() + 300_000, reopenToken: "B8j3N2pS", reopenUrl: "https://preview.example/terminal/B8j3N2pS", recovery: false, state: "approved", connected: false });
  expect(JSON.stringify(card)).toContain("输入终端密码");
  expect(JSON.stringify(card)).not.toContain("验证码");
  const decisions = collectObjects(card).filter((item) => item.action === "terminal_authorize");
  expect(decisions).toEqual([
    { action: "terminal_authorize", contextKey: "chat_id:source:thread_id:topic", requestId: "request", token: "token", decision: "close" },
    { action: "terminal_authorize", contextKey: "chat_id:source:thread_id:topic", requestId: "request", token: "token", decision: "refresh" },
  ]);
});

test("keeps historical detail loading failures separate from execution failures", () => {
  const input = { ...state(), status: "completed" as const, historyDetail: "summary" as const, historyDetailError: "history request timed out" };
  const card = JSON.stringify(new CardRenderer().renderTurnDetails(input));
  expect(card).toContain("历史执行详情读取失败");
  expect(card).toContain("history request timed out");
  expect(card).toContain("本轮执行状态未改变");
  expect(input.status).toBe("completed");
});

test("execution details show provenance without changing ordinary progress cards", () => {
  const renderer = new CardRenderer();
  const provenance = { submissionId: "submission", attemptId: "attempt", instructionId: "instruction", localSessionId: "task",
    trigger: "plan_handoff" as const, parentSourceTurnId: "plan-turn", submittedAt: 1000,
    settings: { agentName: "codex", modelProvider: "provider", model: "model", permissionMode: "confirm" as const, cwd: "/project" } };
  const details = JSON.stringify(renderer.renderTurnDetails(state(), undefined, provenance));
  expect(details).toContain("已批准方案续接");
  expect(details).toContain("plan-turn");
  expect(details).toContain("instruction");
  expect(details).toContain("提交设置");
  expect(JSON.stringify(renderer.renderTurn(state()))).not.toContain("执行来源");
});

test("source terminal management card retains reopen and close controls after the webpage is gone", () => {
  const renderer = new CardRenderer();
  const view = { contextKey: "chat_id:source", commandCardMessageId: "command", shellStarted: true, requestId: "recovery-id", terminalId: "original-id", approvalToken: "token", code: "123456", cwd: "/tmp",
    expiresAt: Date.now() + 300_000, reopenToken: "B8j3N2pS", reopenUrl: "https://preview.example/terminal/B8j3N2pS", recovery: true, connected: false };
  const card = renderer.renderTerminalAuthorization({ ...view, state: "running" });
  expect(JSON.stringify(card)).toContain("网页已断开，Shell 仍在运行");
  expect(JSON.stringify(card)).toContain("网页断开 30 分钟后会自动关闭 Shell");
  expect(JSON.stringify(card)).toContain("无需再次输入密码");
  expect(JSON.stringify(card)).toContain("[重新打开终端](https://preview.example/terminal/B8j3N2pS)");
  expect(JSON.stringify(card)).toContain("**终端**：`B8j3N2pS`");
  expect(JSON.stringify(card)).not.toContain("original");
  expect(collectObjects(card)).toContainEqual({ action: "terminal_authorize", contextKey: "chat_id:source", requestId: "recovery-id", token: "token", decision: "close" });
  const closed = renderer.renderTerminalAuthorization({ ...view, state: "closed", message: "已关闭" });
  expect(JSON.stringify(closed)).not.toContain("重新打开终端");
  expect(collectObjects(closed).some((item) => item.decision === "close")).toBe(false);
  const pending = JSON.stringify(renderer.renderTerminalAuthorization({ ...view, state: "running" }));
  expect(pending).toContain("恢复原 Shell");
  expect(pending).not.toContain("验证码");
  const waiting = JSON.stringify(renderer.renderTerminalAuthorization({ ...view, shellStarted: false, state: "approved" }));
  expect(waiting).toContain("[打开终端](https://preview.example/terminal/B8j3N2pS)");
  expect(waiting).toContain("Shell 尚未启动");
  expect(waiting).not.toContain("可在这里");
  const reopenUnstarted = JSON.stringify(renderer.renderTerminalAuthorization({ ...view, shellStarted: false, state: "approved" }));
  expect(reopenUnstarted).toContain("输入终端密码");
  expect(reopenUnstarted).not.toContain("恢复原 Shell");
});

test.each(["approved", "running", "closed"] as const)("terminal cards display the recovery token instead of an internal ID when %s", (state) => {
  for (const reopenToken of ["B8j3N2pS", "a_-Z9bQ2"]) {
    const requestId = "f".repeat(32), approvalToken = "e".repeat(64), terminalId = "a55ccf55".repeat(4);
    const card = new CardRenderer().renderTerminalAuthorization({
      contextKey: "chat_id:source", commandCardMessageId: "command", shellStarted: state === "running",
      requestId, terminalId, approvalToken, cwd: "/tmp", expiresAt: 300_000,
      reopenToken, reopenUrl: `https://preview.example/bot/terminal/${reopenToken}`, recovery: true, state, connected: false,
    });
    const contents = collectObjects(card).filter((item) => item.tag === "markdown").map((item) => item.content);
    expect(contents).toContain(`**目录**：\`/tmp\`\n**终端**：\`${reopenToken}\``);
    expect(JSON.stringify(contents)).not.toContain(terminalId.slice(0, 8));
    for (const action of collectObjects(card).filter((item) => item.action === "terminal_authorize")) {
      expect(action).toMatchObject({ requestId, token: approvalToken });
    }
  }
});

function collectObjects(value: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(value)) return value.flatMap(collectObjects);
  if (typeof value !== "object" || value === null) return [];
  const record = value as Record<string, unknown>;
  return [record, ...Object.values(record).flatMap(collectObjects)];
}

function state(): TurnViewState {
  const completed = {
    id: "ok",
    title: "npm test",
    kind: "command",
    status: "completed" as const,
    command: "npm test",
    output: "\u001b[32mall passed\u001b[0m",
    exitCode: 0,
  };
  const failed = {
    id: "bad",
    title: "npm run lint",
    kind: "command",
    status: "failed" as const,
    command: "npm run lint",
    error: "命令失败",
    exitCode: 1,
  };
  return {
    sessionId: "s1",
    turnId: "turn_1",
    agentLabel: "Codex",
    prompt: "检查卡片渲染",
    status: "running",
    startedAt: 1_000,
    durationMs: 51_600,
    progressText: "正在运行测试",
    assistantText: "",
    plan: [{ text: "执行测试", status: "in_progress" }],
    activities: [
      { kind: "reasoning", id: "reasoning:r1:0", text: "先检查测试配置" },
      { kind: "tool", id: "ok", tool: completed },
      { kind: "reasoning", id: "reasoning:r2:0", text: "再检查代码风格" },
      { kind: "tool", id: "bad", tool: failed },
    ],
    completedTools: [completed],
    failedTools: [failed],
    fileSummary: [{ path: "src/index.ts", additions: 5, deletions: 2 }],
  };
}

describe("CardRenderer", () => {
  test("shows the terminal error once without losing distinct warnings", () => {
    const input = state();
    const message = JSON.stringify({ type: "error", status: 400, error: {
      message: "Persisted response cannot be replayed.", code: "unsupported_persisted_item_context", param: "previous_response_id",
    } });
    const warning = { kind: "assistant" as const, id: "commentary:runtime-error:turn_1",
      text: `运行请求失败，等待 Agent 返回最终状态：${message}` };
    input.activities = [warning];
    input.status = "failed";
    input.error = message + "\n\n模型续接状态失效，正在恢复连接并继续（1/1）。";
    const renderer = new CardRenderer();
    const original = JSON.stringify(input);
    for (const card of [renderer.renderTurn(input), renderer.renderTurnDetails(input)]) {
      const serialized = JSON.stringify(card);
      expect(serialized.match(/unsupported_persisted_item_context/g)).toHaveLength(1);
      expect(serialized).toContain("恢复连接并继续");
      expect(serialized).not.toContain('\\"type\\":\\"error\\"');
    }
    expect(JSON.stringify(input)).toBe(original);
    input.error = "A different final failure";
    const distinct = JSON.stringify(renderer.renderTurn(input));
    expect(distinct).toContain("unsupported_persisted_item_context");
    expect(distinct).toContain("A different final failure");
    input.status = "running";
    input.error = undefined;
    expect(JSON.stringify(renderer.renderTurn(input))).toContain("unsupported_persisted_item_context");
  });

  test("renders runtime error reasons as literal text", () => {
    const input = state();
    const text = '运行请求出错，Agent 正在重试：Reconnecting... 2/5\n\nrate_limit_reached (code=3003). Please try again in 60 seconds.\n<img src=x onerror="alert(1)"> ![remote](https://example.test/error.png)';
    input.activities = [{ kind: "assistant", id: "commentary:runtime-error:turn_1", text }];
    const renderer = new CardRenderer();
    for (const card of [renderer.renderTurn(input), renderer.renderTurnDetails(input)]) {
      const error = collectObjects(card).find((item) => item.tag === "markdown" && String(item.content).includes("rate_limit_reached"));
      expect(error?.content).toBe(`\`\`\`\n${text}\n\`\`\``);
      const html = new MarkdownIt({ html: true }).render(String(error?.content));
      expect(html).not.toContain("<img");
      expect(html).toContain("&lt;img");
    }
  });

  test("identifies a requested Turn and links its saved runtime details to Preview", () => {
    const serialized = JSON.stringify(new CardRenderer().renderTurnDetails({
      ...state(), status: "completed", assistantText: "Completed result",
    }, "https://preview.example.test/turn_1"));
    expect(serialized).toContain("Turn: `turn_1`");
    expect(serialized).toContain("检查卡片渲染");
    expect(serialized).toContain("npm test");
    expect(serialized).toContain("Completed result");
    expect(serialized).toContain("https://preview.example.test/turn_1");
    expect(serialized).not.toContain('"action":"turn_reset"');
    expect(serialized).not.toContain('"action":"stop"');
  });

  test("renders Preview and Workspace to the right of Stop using the same text action style", () => {
    const previewUrl = "https://preview.example.test/turn/turn_1";
    const workspaceUrl = "https://preview.example.test/workspace/signed";
    const card = new CardRenderer().renderTurn(state(), previewUrl, workspaceUrl);
    const actions = collectObjects(card).filter((item) => item.tag === "interactive_container");
    const stopIndex = actions.findIndex((item) => JSON.stringify(item).includes("Stop"));
    const previewIndex = actions.findIndex((item) => JSON.stringify(item).includes("Preview"));

    expect(stopIndex).toBeGreaterThanOrEqual(0);
    expect(previewIndex).toBe(stopIndex + 1);
    expect(actions[previewIndex]).toMatchObject({
      has_border: false,
      behaviors: [{ type: "open_url", default_url: previewUrl }],
    });
    expect(JSON.stringify(actions[previewIndex])).toContain("color='blue'");
    expect(actions[previewIndex + 1]).toMatchObject({
      elements: [{ tag: "markdown", content: "<font color='blue'>Workspace</font>" }],
      behaviors: [{ type: "open_url", default_url: workspaceUrl }],
    });
    expect(collectObjects(card).some((item) => item.tag === "markdown"
      && item.content === "<font color='grey'>·</font>")).toBe(true);
    expect(collectObjects(card).some((item) => item.tag === "button"
      && JSON.stringify(item).includes("Preview"))).toBe(false);
  });

  test("renders waiting and completed App Server release cards", () => {
    const renderer = new CardRenderer();
    const waiting = renderer.renderAppServerRelease({
      status: "waiting",
      contextKey: "chat_id:c1",
      scheduleId: 7,
      agentName: "codex",
      blockingTaskCount: 2,
      blockingTaskTitles: ["Fix release card", "Run\nverification"],
    });
    const button = collectObjects(waiting).find(
      (item) => item.tag === "button" && (item.text as { content?: unknown } | undefined)?.content === "Release Now",
    );

    expect(waiting).toMatchObject({
      header: { template: "orange", title: { content: "等待释放" } },
    });
    expect(JSON.stringify(waiting)).toContain("**等待任务**：2");
    expect(JSON.stringify(waiting)).toContain("1. `Fix release card`");
    expect(JSON.stringify(waiting)).toContain("2. `Run verification`");
    expect(button).toMatchObject({
      type: "danger",
      behaviors: [{
        type: "callback",
        value: {
          action: "app_server_release_now",
          contextKey: "chat_id:c1",
          scheduleId: 7,
          agentName: "codex",
        },
      }],
    });

    const countdown = renderer.renderAppServerRelease({
      status: "waiting",
      contextKey: "chat_id:c1",
      scheduleId: 8,
      agentName: "codex",
    });
    const cancelButton = collectObjects(countdown).find(
      (item) => item.tag === "button" && (item.text as { content?: unknown } | undefined)?.content === "Cancel",
    );
    expect(countdown).toMatchObject({
      header: { template: "orange", title: { content: "确认释放" } },
    });
    expect(JSON.stringify(countdown)).toContain("**状态**：可以释放");
    expect(JSON.stringify(countdown)).toContain('"content":"Release"');
    expect(cancelButton).toMatchObject({
      type: "default",
      behaviors: [{
        type: "callback",
        value: {
          action: "app_server_release_cancel",
          contextKey: "chat_id:c1",
          scheduleId: 8,
          agentName: "codex",
        },
      }],
    });

    const released = renderer.renderAppServerRelease({
      status: "released",
      contextKey: "chat_id:c1",
      scheduleId: 7,
      agentName: "codex",
      forced: true,
    });
    expect(released).toMatchObject({
      header: { template: "green", title: { content: "任务已释放" } },
    });
    expect(JSON.stringify(released)).toContain("执行中的任务已中断");
    expect(JSON.stringify(released)).toContain("Retry");

    const cancelled = renderer.renderAppServerRelease({
      status: "cancelled",
      contextKey: "chat_id:c1",
      scheduleId: 8,
      agentName: "codex",
    });
    expect(cancelled).toMatchObject({
      header: { template: "grey", title: { content: "已取消释放" } },
    });
    expect(JSON.stringify(cancelled)).toContain("Agent Bot 将继续保持当前任务连接");
  });

  test("renders a thread-writer conflict with the owning process and a safe close action", () => {
    const card = new CardRenderer().renderThreadWriterConflict({
      status: "occupied",
      contextKey: "chat_id:c1",
      sessionId: "s1",
      threadId: "01a05543-1cfd-75b1-9eba-1ce331ab4230",
      taskTitle: "Desktop task",
      applicationIdle: true,
      owner: {
        displayName: "Codex Desktop",
        writerPid: 53704,
        writerProcessName: "codex.exe",
        writerStartedAt: "2026-09-05T10:00:00.000Z",
        applicationPid: 81552,
        applicationProcessName: "ChatGPT.exe",
        applicationStartedAt: "2026-09-05T09:00:00.000Z",
        canClose: true,
      },
    });
    const buttons = collectObjects(card).filter((item) => item.tag === "button");
    const forkButton = buttons.find((item) => (item.text as { content?: unknown } | undefined)?.content === "Fork");
    const closeButton = buttons.find(
      (item) => (item.text as { content?: unknown } | undefined)?.content === "Close 81552",
    );

    expect(card).toMatchObject({
      header: {
        template: "orange",
        title: { tag: "plain_text", content: "任务被占用" },
      },
    });
    expect(JSON.stringify(card)).toContain("ChatGPT.exe (81552)");
    expect(JSON.stringify(card)).not.toContain("Codex Desktop");
    expect(JSON.stringify(card)).not.toContain("任务 ID");
    expect(JSON.stringify(card)).not.toContain("Writer");
    expect(JSON.stringify(card)).toContain("无执行中任务，可安全关闭");
    expect(forkButton).toMatchObject({
      text: { tag: "plain_text", content: "Fork" },
      behaviors: [{
        type: "callback",
        value: expect.objectContaining({
          action: "thread_writer_fork",
          sessionId: "s1",
        }),
      }],
    });
    expect(closeButton).toMatchObject({
      text: { tag: "plain_text", content: "Close 81552" },
      type: "danger",
      behaviors: [{
        type: "callback",
        value: expect.objectContaining({
          action: "thread_writer_close",
          writerPid: 53704,
          applicationPid: 81552,
          force: false,
        }),
      }],
    });
  });

  test("offers Force Close only after a normal close request leaves the writer active", () => {
    const card = new CardRenderer().renderThreadWriterConflict({
      status: "force_required",
      contextKey: "chat_id:c1",
      sessionId: "s1",
      threadId: "01a05543-1cfd-75b1-9eba-1ce331ab4230",
      applicationIdle: false,
      owner: {
        displayName: "Codex CLI",
        writerPid: 53704,
        writerProcessName: "codex.exe",
        writerStartedAt: "2026-09-05T10:00:00.000Z",
        applicationPid: 53704,
        applicationProcessName: "codex.exe",
        applicationStartedAt: "2026-09-05T10:00:00.000Z",
        canClose: true,
      },
    });

    expect(card).toMatchObject({ header: { template: "red" } });
    expect(JSON.stringify(card)).toContain("Force 53704");
    expect(JSON.stringify(card)).toContain("有任务执行中，关闭会中断任务");
  });

  test("does not offer a close action without a stable process fingerprint", () => {
    const card = new CardRenderer().renderThreadWriterConflict({
      status: "occupied",
      contextKey: "chat_id:c1",
      sessionId: "s1",
      threadId: "01a05543-1cfd-75b1-9eba-1ce331ab4230",
      owner: {
        displayName: "Unknown process",
        writerPid: 53704,
        writerProcessName: "unknown.exe",
        applicationPid: 53704,
        applicationProcessName: "unknown.exe",
        canClose: false,
      },
    });

    const buttons = collectObjects(card).filter((item) => item.tag === "button");
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toMatchObject({ text: { content: "Fork" } });
  });

  test("renders live shell output with head-and-tail truncation", () => {
    const card = new CardRenderer().renderShellCommandCard({
      command: "npm run noisy",
      cwd: "D:\\dev\\agent-bot",
      output: `HEAD-${"x".repeat(7_000)}-TAIL`,
      status: "running",
      elapsedMs: 12_300,
      outputTruncated: false,
    });
    const serialized = JSON.stringify(card);

    expect(card).toMatchObject({
      config: { update_multi: true },
      header: { template: "blue", title: { content: "正在执行命令" } },
    });
    expect(serialized).toContain("HEAD-");
    expect(serialized).toContain("中间输出已截断");
    expect(serialized).toContain("-TAIL");
    expect(serialized).toContain("输出过长，已保留开头和结尾并截断中间内容");
  });

  test("normalizes cross-platform lines and carriage-return progress in merged shell output", () => {
    const card = new CardRenderer().renderShellCommandCard({
      command: "git clone repository",
      cwd: "/tmp/repository",
      output: [
        "windows line\r\n",
        "linux line\n",
        "macOS progress 10%\r",
        "macOS progress 20%\n",
        "remote progress 40%\r",
        "remote progress 50%\r",
      ].join(""),
      status: "running",
      elapsedMs: 1_000,
      outputTruncated: false,
    });
    const content = collectObjects(card)
      .filter((item) => item.tag === "markdown")
      .map((item) => String(item.content ?? ""))
      .join("\n");

    expect(content).toContain("windows line\nlinux line\nmacOS progress 20%");
    expect(content).toContain("remote progress 50%");
    expect(content).not.toContain("[stderr]");
    expect(content).not.toContain("macOS progress 10%");
    expect(content).not.toContain("remote progress 40%");
    expect(content).not.toContain("\r");
  });

  test("removes terminal title and hyperlink control sequences from shell output", () => {
    const card = new CardRenderer().renderShellCommandCard({
      command: "node task.mjs",
      cwd: "D:\\dev\\agent-bot",
      output: [
        "load shell init\n",
        "\u001b]0;C:\\Program Files\\PowerShell\\7\\pwsh.exe\u0007",
        "{\n  \"ok\": false\n}\n",
        "\u001b]8;;https://example.com\u001b\\link\u001b]8;;\u001b\\\n",
        "\u0000plain output",
      ].join(""),
      status: "failed",
      elapsedMs: 2_700,
      exitCode: 1,
      outputTruncated: false,
    });
    const content = collectObjects(card)
      .filter((item) => item.tag === "markdown")
      .map((item) => String(item.content ?? ""))
      .join("\n");

    expect(content).toContain("load shell init\n{\n  \"ok\": false");
    expect(content).toContain("link\nplain output");
    expect(content).not.toContain("pwsh.exe");
    expect(content).not.toContain("example.com");
    expect(content).not.toMatch(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/);
  });

  test("shows discovery warnings even after a successful settings change", () => {
    const renderer = new CardRenderer();
    const common = {
      sessionId: "s1", contextKey: "chat_id:c1", notice: "Provider 已切换", warning: "无法连接 Provider，服务可用性未确认。",
    };
    const cards = [
      renderer.renderExecutionSettings({
        ...common, activeTab: "model", currentAgent: "codex", agents: [], runtimeSettingsAvailable: true,
        currentPermissionMode: "auto", providers: [], providerSupported: true,
        models: [{ id: "current", supportedReasoningEfforts: [] }], reasoningOptions: [],
      }),
      renderer.renderModelSelector({ ...common, models: [{ id: "current", supportedReasoningEfforts: [] }] }),
      renderer.renderReasoningSelector({ ...common, model: "current", options: [] }),
    ];
    for (const card of cards) {
      expect(card).toMatchObject({ header: { template: "orange" } });
      expect(JSON.stringify(card)).toContain(common.warning);
      expect(JSON.stringify(card)).toContain(common.notice);
      expect(JSON.stringify(card)).toContain("current");
    }
  });

  describe.each(["settings", "provider", "legacy"] as const)("%s model pagination", (kind) => {
    const render = (count: number, modelPage?: number, currentModel?: string) => {
      const models = Array.from({ length: count }, (_, index) => ({ id: `model-${index}`, supportedReasoningEfforts: [] }));
      const common = { sessionId: "session_1", contextKey: "chat_id:c1:thread_id:t1", models, modelPage, currentModel,
        warning: "Discovery warning", notice: "Settings notice" };
      return kind === "settings"
        ? new CardRenderer().renderExecutionSettings({
            ...common, activeTab: "model", currentAgent: "codex", taskAgent: "codex",
            agents: [{ name: "codex", title: "Codex" }, { name: "traex", title: "TraeX" }],
            runtimeSettingsAvailable: true, currentProvider: "azure", currentPermissionMode: "confirm",
            providerSupported: true, providers: [], reasoningOptions: [],
          })
        : new CardRenderer().renderModelSelector({ ...common, modelProvider: "azure", permissionMode: "confirm", unifiedSettings: kind === "provider" });
    };
    const modelIds = (card: unknown) => collectObjects(card)
      .filter((item) => item.tag === "markdown" && /^`model-\d+`$/u.test(String(item.content)))
      .map((item) => String(item.content).slice(1, -1));
    const pages = (card: unknown) => collectObjects(card).filter((item) => typeof item.action === "string" && item.page !== undefined);

    test.each([0, 1, 20, 21, 33, 40, 401])("keeps all %i models reachable within the element limit", (count) => {
      const visited: string[] = [];
      const pageCount = Math.max(1, Math.ceil(count / 20));
      for (let page = 0; page < pageCount; page++) {
        const card = render(count, page);
        const ids = modelIds(card);
        expect(ids).toHaveLength(Math.min(20, count - page * 20));
        visited.push(...ids);
        expect(collectObjects(card).filter((item) => typeof item.tag === "string").length).toBeLessThanOrEqual(200);
        expect(card).toMatchObject({ header: { template: "orange" } });
        expect(JSON.stringify(card)).toContain("Discovery warning");
        expect(JSON.stringify(card)).toContain("Settings notice");
        expect(pages(card).map((value) => value.page)).toEqual([
          ...(page > 0 ? [String(page - 1)] : []),
          ...(page < pageCount - 1 ? [String(page + 1)] : []),
        ]);
        for (const value of pages(card)) {
          expect(value).toMatchObject({ sessionId: "session_1", contextKey: "chat_id:c1:thread_id:t1", provider: "azure" });
          expect(value.action).toBe(kind === "settings" ? "settings_tab_open" : kind === "provider" ? "provider_model_open" : "model_open");
          if (kind === "settings") expect(value.tab).toBe("model");
          if (kind === "provider") expect(value.permissionMode).toBe("confirm");
        }
        if (pageCount > 1) expect(JSON.stringify(card)).toContain(`第 ${page + 1}/${pageCount} 页 · 共 ${count} 个模型`);
        else expect(JSON.stringify(card)).not.toContain("下一页");
        const switches = collectObjects(card).filter((item) => item.action === (kind === "settings" ? "settings_model_select" : kind === "provider" ? "provider_model_select" : "model_select"));
        expect(switches.map((value) => value.model)).toEqual(ids);
      }
      expect(visited).toEqual(Array.from({ length: count }, (_, index) => `model-${index}`));
    });

    test("opens the current model's page and clamps pages when the list shrinks", () => {
      const card = render(33, undefined, "model-21");
      expect(modelIds(card)).toEqual(Array.from({ length: 13 }, (_, index) => `model-${index + 20}`));
      expect(JSON.stringify(card)).toContain(kind === "provider" ? "Continue" : "当前");
      expect(modelIds(render(33, 0, "model-21"))).toHaveLength(20);
      expect(modelIds(render(33, undefined, "unavailable"))[0]).toBe("model-0");
      expect(modelIds(render(21, 99))).toEqual(["model-20"]);
      expect(modelIds(render(1, 99))).toEqual(["model-0"]);
    });
  });

  test("keeps auto-sized execution-setting tabs on one dot-separated row", () => {
    const card = new CardRenderer().renderExecutionSettings({
      sessionId: "session_1",
      contextKey: "chat_id:c1",
      activeTab: "permission",
      currentAgent: "codex",
      taskAgent: "codex",
      agents: [
        { name: "codex", title: "Codex" },
        { name: "traex", title: "TraeX" },
      ],
      runtimeSettingsAvailable: true,
      currentProvider: "openai",
      currentModel: "gpt-test",
      currentEffort: "high",
      currentPermissionMode: "auto",
      providers: [],
      providerSupported: true,
      models: [],
      reasoningOptions: [],
    });
    const tabRow = collectObjects(card).find((item) => (
      item.tag === "column_set"
      && Array.isArray(item.columns)
      && item.columns.length === 9
    ));
    const columns = tabRow?.columns as Array<Record<string, unknown>>;

    expect(columns).toHaveLength(9);
    expect(tabRow).toMatchObject({ flex_mode: "none", horizontal_spacing: "2px" });
    expect(columns.every((column) => column.width === "auto")).toBe(true);
    expect(columns.filter((_, index) => index % 2 === 1).map((column) => (
      (column.elements as Array<Record<string, unknown>>)[0]?.content
    ))).toEqual(["·", "·", "·", "·"]);
    const tabActions = collectObjects(tabRow).filter((item) => item.tag === "interactive_container");
    expect(tabActions).toHaveLength(4);
    expect(tabActions.every((action) => action.padding === "6px 0px")).toBe(true);
    expect(collectObjects(tabRow)
      .filter((item) => item.tag === "markdown")
      .every((label) => label.text_align === "center" && label.text_size === "notation")).toBe(true);
    expect(JSON.stringify(tabRow)).toContain("Permission");
  });

  test.each([
    ["agent", "只影响新建任务，不切换当前任务。", { agent: "traex" }],
    ["provider", "只影响当前任务；运行中选择将在本轮结束后生效。", { provider: "ai_coding" }],
    ["model", "只影响当前任务，下一轮生效。", { model: "gpt-next", provider: "openai" }],
    ["thinking", "只影响当前任务，下一轮生效。", { model: "gpt-test", effort: "low", provider: "openai" }],
    ["permission", "只影响当前任务，下一轮生效。", { permissionMode: "confirm" }],
  ] as const)("ends %s settings with one concise blockquote without changing callbacks", (activeTab, effect, selectedValue) => {
    const card = new CardRenderer().renderExecutionSettings({
      sessionId: "session_1",
      contextKey: "chat_id:c1",
      activeTab,
      currentAgent: "codex",
      taskAgent: "traex",
      agents: [
        { name: "codex", title: "Codex" },
        { name: "traex", title: "TraeX" },
      ],
      runtimeSettingsAvailable: true,
      currentProvider: "openai",
      currentModel: "gpt-test",
      currentEffort: "high",
      currentPermissionMode: "auto",
      providers: [
        { id: "openai", displayName: "OpenAI", isDefault: true },
        { id: "ai_coding", displayName: "AI Coding" },
      ],
      providerSupported: true,
      models: [
        { id: "gpt-test", supportedReasoningEfforts: [], isDefault: true },
        { id: "gpt-next", supportedReasoningEfforts: [] },
      ],
      reasoningOptions: [{ value: "high" }, { value: "low" }],
    });
    const objects = collectObjects(card);
    const notes = objects.filter((item) => item.tag === "markdown"
      && String(item.content).startsWith("> "));
    expect(notes).toEqual([{ tag: "markdown", content: `> ${effect}` }]);
    const elements = (card.body as { elements: Array<Record<string, unknown>> }).elements;
    expect(elements.at(-1)).toBe(notes[0]);
    expect(JSON.stringify(card)).not.toContain("同时保存为该 Agent 的默认设置");
    expect(objects).toContainEqual({
      action: `settings_${activeTab}_select`,
      sessionId: "session_1",
      contextKey: "chat_id:c1",
      ...selectedValue,
    });
    const content = objects.filter((item) => item.tag === "markdown")
      .map((item) => String(item.content ?? "")).join("\n");
    expect(content).toContain("**默认 Agent / 当前任务 Agent**：`codex` / `traex`");
    expect(content).toContain("当前");
    if (activeTab === "agent") {
      expect(content).toContain("`traex`");
      expect(content).not.toContain("Codex");
      expect(content).not.toContain("TraeX");
    }
    if (activeTab === "provider") {
      expect(content).toContain("`openai` · 默认");
      expect(content).toContain("`ai_coding`");
      expect(content).not.toContain("OpenAI");
      expect(content).not.toContain("AI Coding");
    }
  });

  test("explains the default Agent setting without an existing task", () => {
    const card = new CardRenderer().renderExecutionSettings({
      contextKey: "chat_id:c1",
      activeTab: "agent",
      currentAgent: "codex",
      agents: [{ name: "codex", title: "Codex" }, { name: "traex", title: "TraeX" }],
      runtimeSettingsAvailable: false,
      currentPermissionMode: "auto",
      providers: [],
      providerSupported: false,
      models: [],
      reasoningOptions: [],
    });
    const serialized = JSON.stringify(card);
    expect(serialized).toContain("> 只影响新建任务，不切换当前任务。");
    expect(serialized).not.toContain("同时保存为该 Agent 的默认设置");
    expect(serialized).not.toContain("当前任务 Agent");
    expect(collectObjects(card)).toContainEqual({
      action: "settings_agent_select", contextKey: "chat_id:c1", agent: "traex",
    });
  });

  test("renders ACP permission buttons in English regardless of supplied names", () => {
    const card = new CardRenderer().renderPermissionRequest(
      { localSessionId: "session_1" } as RuntimeSession,
      "permission_1",
      "npm test",
      [
        { optionId: "once", name: "允许一次", kind: "allow_once" },
        { optionId: "always", name: "始终允许", kind: "allow_always" },
        { optionId: "reject", name: "拒绝一次", kind: "reject_once" },
        { optionId: "never", name: "始终拒绝", kind: "reject_always" },
      ],
    );
    const labels = collectObjects(card)
      .filter((item) => item.tag === "button")
      .map((item) => (item.text as { content: string }).content);

    expect(labels).toEqual(["Allow Once", "Always Allow", "Deny Once", "Always Deny"]);
  });

  test("renders a compact cancellable prompt queue", () => {
    const card = new CardRenderer().renderPromptQueue({
      sessionId: "session_1",
      contextKey: "chat_id:c1",
      prompts: [
        { id: "queue_1", text: "先运行全部测试" },
        { id: "queue_2", text: "然后更新文档" },
      ],
    });
    const objects = collectObjects(card);
    const buttons = objects.filter((item) => item.tag === "button");
    const columns = objects.filter((item) => item.tag === "column");

    expect(card).toMatchObject({
      schema: "2.0",
      config: { width_mode: "fill" },
      header: { title: { content: "排队 Prompt · 2" }, padding: "8px 12px 8px 12px" },
      body: { vertical_spacing: "4px", padding: "8px 12px 8px 12px" },
    });
    expect(buttons).toHaveLength(2);
    expect(buttons[0]).toMatchObject({
      size: "tiny",
      text: { content: "Cancel" },
      behaviors: [{
        type: "callback",
        value: { action: "queued_prompt_cancel", promptId: "queue_1", sessionId: "session_1" },
      }],
    });
    expect(JSON.stringify(card)).toContain("1. 先运行全部测试");
    expect(JSON.stringify(card)).toContain("2. 然后更新文档");
    expect(columns.every((column) => (
      (column.elements as Array<Record<string, unknown>>)
        .every((element) => element.tag !== "plain_text")
    ))).toBe(true);
  });

  test("renders an empty prompt queue without unsupported plain_text body elements", () => {
    const card = new CardRenderer().renderPromptQueue({
      sessionId: "session_1",
      contextKey: "chat_id:c1",
      prompts: [],
    });

    expect(card).toMatchObject({
      body: {
        elements: [{ tag: "markdown", content: "队列为空" }],
      },
    });
  });

  test.each(["active", "superseded"] as const)("marks image prompts after their text without truncating the marker (%s)", (phase) => {
    const card = new CardRenderer().renderPromptQueue({
      sessionId: "session_1", contextKey: "chat_id:c1", phase,
      prompts: [
        { id: "with-image", text: "查看这张图片", hasImages: true },
        { id: "text-only", text: "运行测试", hasImages: false },
        { id: "long", text: "很长的 Prompt ".repeat(100), hasImages: true },
        { id: "image-only", text: "", hasImages: true },
      ],
    });
    const rows = (card.body as { elements: Array<{ columns: Array<{ elements: Array<{ content: string }> }> }> }).elements.slice(0, 4)
      .map((row) => row.columns[0]!.elements[0]!.content);
    expect(rows[0]).toBe("1. 查看这张图片 [图片]");
    expect(rows[1]).toBe("2. 运行测试");
    expect(rows[2]).toMatch(/ \[图片\]$/);
    expect(rows[2]!.length).toBeLessThan(200);
    expect(rows[3]).toContain("[图片]");
    const { document } = parseHTML(new MarkdownIt().render(rows[0]!));
    expect(document.querySelector("li")?.textContent).toBe("查看这张图片 [图片]");
  });

  test("renders a superseded prompt queue without active callbacks", () => {
    const card = new CardRenderer().renderPromptQueue({
      sessionId: "session_1",
      contextKey: "chat_id:c1",
      phase: "superseded",
      prompts: [{ id: "queue_1", text: "先运行全部测试" }],
    });
    const serialized = JSON.stringify(card);

    expect(card).toMatchObject({
      header: { title: { content: "排队 Prompt · 已停止" } },
    });
    expect(serialized).toContain("此卡片已由新的排队卡片替代");
    expect(serialized).not.toContain("queued_prompt_cancel");
    expect(serialized).not.toContain("Cancel");
  });

  test("groups startup task, versions and restart details with just one Workspace divider", () => {
    const workspaceUrl = "https://preview.example.test/workspace/signed?task=sess_1&list=changes";
    const card = new CardRenderer().renderStartupStatus({
      startedAt: new Date("2026-07-15T05:45:00.000Z"),
      restartReason: "用户执行 /restart 命令",
      workspaceUrl,
      agentBotVersion: "1.2.3",
      defaultAgentTitle: "Codex",
      agentVersions: [{ title: "Codex", version: "0.177.3" }, { title: "TraeX", version: "0.222.0-alpha.5" }],
      currentTask: {
        cwd: "D:\\dev\\agent-bot",
        title: "Startup task metadata",
        modelProvider: "openai",
        model: "gpt-test",
        reasoningEffort: "high",
        permissionMode: "confirm",
        agentName: "Codex",
        sessionStatus: "running",
        lastTurnStatus: "running",
      },
    });
    const serialized = JSON.stringify(card);
    const objects = collectObjects(card);

    expect(card).toMatchObject({
      schema: "2.0",
      config: { update_multi: true, width_mode: "fill" },
      header: { template: "green" },
      body: { elements: expect.any(Array) },
    });
    expect(card).not.toHaveProperty("elements");
    expect(serialized).toContain("Agent Bot 已启动");
    expect(serialized).not.toContain("在线");
    expect(serialized).not.toContain("任务 ID");
    expect(serialized).toContain("> 发送消息即可开始对话；发送 `/new` 创建新任务；发送 `/help` 查看帮助。");
    expect(serialized).not.toContain("发送 /status 查看详情");
    expect(objects.filter((item) => item.tag === "button" || item.tag === "action")).toHaveLength(0);
    expect(objects.filter((item) => item.tag === "interactive_container")).toHaveLength(0);
    expect(card).toMatchObject({ body: { elements: [
      { tag: "markdown" },
      { tag: "hr" },
      { tag: "markdown", content: `打开 [Workspace](${workspaceUrl}) 有惊喜！` },
    ] } });
    const content = String(objects.find((item) => item.tag === "markdown")?.content);
    expect(content.split("\n\n")).toEqual([
      "**任务**：Startup task metadata · 重启前运行中\n**目录**：`D:\\dev\\agent-bot`\n**Agent**：Codex · openai\n**模型**：gpt-test · high\n**权限**：执行前确认",
      "**Agent Bot**：`1.2.3`\n**Codex**：`0.177.3`\n**TraeX**：`0.222.0-alpha.5`",
      expect.stringMatching(/^\*\*启动时间\*\*：.+\n\*\*重启原因\*\*：用户执行 \/restart 命令$/),
      expect.stringContaining("> 发送消息即可开始对话"),
    ]);
  });

  test("omits task details and unconfigured agents at startup without a current task", () => {
    const card = new CardRenderer().renderStartupStatus({
      startedAt: new Date("2026-07-15T05:45:00.000Z"),
      restartReason: "Supervisor 启动",
      agentBotVersion: "1.2.3",
      defaultAgentTitle: "Codex",
      agentVersions: [{ title: "Codex", version: "0.177.3" }],
    });
    const serialized = JSON.stringify(card);

    expect(serialized).toContain("**默认 Agent**：Codex");
    expect(serialized).toContain("**Codex**：`0.177.3`");
    expect(serialized).not.toContain("TraeX");
    expect(serialized).not.toMatch(/目录|模型|权限|任务范围|\*\*任务\*\*/);
    expect(serialized).not.toContain("interactive_container");
    expect(serialized).not.toContain("Workspace");
    expect(serialized).not.toContain('"tag":"hr"');
    expect(serialized).not.toContain("有惊喜");
  });

  test("renders a polished initialization welcome card with the project logo", () => {
    const card = new CardRenderer().renderInitializationWelcome({
      kind: "first",
      version: "1.2.3",
      defaultAgentName: "codex",
      defaultAgentTitle: "Codex",
      availableAgents: ["Codex", "TraeX"],
      logoPath: "D:\\agent-bot\\assets\\agent-bot-logo.png",
      features: [
        { icon: "💬", title: "飞书直接对话", description: "私聊、群聊和话题分别维护上下文。" },
        { icon: "🤖", title: "连接本地 Agent", description: "使用 Codex 或 TraeX。" },
        { icon: "🌿", title: "新建与分支", description: "并行推进多个任务。" },
        { icon: "📍", title: "进度始终可见", description: "查看工具和文件变更。" },
      ],
    });
    const objects = collectObjects(card);
    const serialized = JSON.stringify(card);
    const image = objects.find((item) => item.tag === "img");

    expect(card).toMatchObject({
      schema: "2.0",
      config: { update_multi: true },
      header: {
        template: "turquoise",
        title: { content: "欢迎使用 Agent Bot" },
        subtitle: { content: "本地 Agent 已接入飞书" },
      },
    });
    expect(image).toMatchObject({
      img_key: "",
      __acp_local_image_path: "D:\\agent-bot\\assets\\agent-bot-logo.png",
      preview: false,
    });
    expect(serialized).toContain("初始化完成");
    expect(serialized).toContain("飞书直接对话");
    expect(serialized).toContain("Codex");
    expect(serialized).toContain("TraeX");
    expect(serialized).toContain("/new");
    expect(serialized).toContain("[查看更新日志](https://github.com/keyou/agent-bot/blob/master/CHANGELOG.md)");
    expect(objects.filter((item) => item.tag === "button" || item.tag === "interactive_container"))
      .toHaveLength(0);
    expect((card.config as Record<string, unknown>).width_mode).toBeUndefined();
    const featureRows = objects.filter((item) => (
      item.tag === "column_set"
      && Array.isArray(item.columns)
      && (item.columns as unknown[]).every((column) => (
        typeof column === "object"
        && column !== null
        && (column as Record<string, unknown>).width === "weighted"
      ))
    ));
    expect(featureRows).toHaveLength(3);
    expect(featureRows.every((row) => (row.columns as unknown[]).length === 2)).toBe(true);
  });

  test("shows the previous and current versions in an upgrade welcome card", () => {
    const card = new CardRenderer().renderInitializationWelcome({
      kind: "upgrade",
      version: "1.3.0",
      previousVersion: "1.2.3",
      activationPending: true,
      defaultAgentName: "traex",
      defaultAgentTitle: "TraeX",
      availableAgents: ["TraeX"],
      logoPath: "C:\\agent-bot-logo.png",
      features: [{ icon: "🛡️", title: "Recovery", description: "Turn links are repaired." }],
    });
    const serialized = JSON.stringify(card);

    expect(card).toMatchObject({
      header: {
        template: "blue",
        title: { content: "Agent Bot 已更新" },
        subtitle: { content: "配置已完成，安全重启后生效" },
      },
    });
    expect(serialized).toContain("1.2.3");
    expect(serialized).toContain("1.3.0");
    expect(serialized).toContain("本版亮点");
    expect(serialized).toContain("当前任务完成并安全重启后生效");
    expect(serialized).toContain("[查看更新日志](https://github.com/keyou/agent-bot/blob/master/CHANGELOG.md)");
  });

  test("renders safe restart blockers and countdown", () => {
    const renderer = new CardRenderer();
    const waiting = renderer.renderSafeRestartStatus({
      scheduleId: 7,
      reason: "更新卡片分页",
      phase: "waiting_tasks",
      pendingFinalDeliveries: 1,
      waitingTasks: [{ prompt: "Compile the application", localSessionId: "session_1", isRunning: true, title: "Long build" }],
    });
    const countdown = renderer.renderSafeRestartStatus({
      scheduleId: 7,
      reason: "更新卡片分页",
      phase: "countdown",
      remainingMs: 12_350,
      pendingFinalDeliveries: 0,
      waitingTasks: [],
    });

    expect(JSON.stringify(waiting)).toContain("等待任务完成");
    expect(JSON.stringify(waiting)).toContain("Long build");
    expect(JSON.stringify(waiting)).toContain("Compile the application");
    expect(JSON.stringify(waiting)).toContain("等待阻塞项清空后开始");
    expect(JSON.stringify(waiting)).toContain("<font color='blue'>Cancel</font>");
    expect(JSON.stringify(waiting)).toContain('"action":"safe_restart_cancel","scheduleId":"7"');
    expect(JSON.stringify(waiting)).toContain("<font color='blue'>ForceRestart</font>");
    expect(JSON.stringify(waiting)).toContain('"action":"safe_restart_force","scheduleId":"7"');
    expect(JSON.stringify(waiting)).toContain("<font color='red'>Stop</font>");
    expect(JSON.stringify(waiting)).toContain('"action":"session_stop","sessionId":"session_1","cardView":"safe_restart"');
    expect(JSON.stringify(countdown)).toContain("13s");
    expect(countdown).toMatchObject({ header: { template: "orange" } });

    const cancelled = renderer.renderSafeRestartStatus({
      scheduleId: 7,
      reason: "更新卡片分页",
      phase: "cancelled",
      pendingFinalDeliveries: 0,
      waitingTasks: [],
    });
    expect(JSON.stringify(cancelled)).toContain("已取消");
    expect(JSON.stringify(cancelled)).not.toContain(">Cancel</font>");
    expect(cancelled).toMatchObject({ header: { template: "grey" } });

    const superseded = renderer.renderSafeRestartStatus({
      scheduleId: 7,
      reason: "更新卡片分页",
      phase: "superseded",
      pendingFinalDeliveries: 0,
      waitingTasks: [],
    });
    expect(JSON.stringify(superseded)).toContain("已停止");
    expect(JSON.stringify(superseded)).not.toContain(">Cancel</font>");
    expect(superseded).toMatchObject({ header: { template: "grey" } });

    const restarting = renderer.renderSafeRestartStatus({
      scheduleId: 7,
      reason: "更新卡片分页",
      phase: "restarting",
      remainingMs: 0,
      pendingFinalDeliveries: 0,
      waitingTasks: [],
    });
    expect(JSON.stringify(restarting)).not.toContain(">Cancel</font>");
  });

  test("shortens safe restart prompts after collapsing whitespace and escapes HTML", () => {
    const renderer = new CardRenderer();
    const prompt = `  第一行\n第二行\t${"测试".repeat(50)}  `;
    const card = renderer.renderSafeRestartStatus({
      scheduleId: 1, reason: "test", phase: "waiting_tasks", pendingFinalDeliveries: 0,
      waitingTasks: [
        { localSessionId: "s1", isRunning: true, title: "开发任务", prompt },
        { localSessionId: "s2", isRunning: true, prompt: "检查 <img src=x> 和 **文本**" },
        { localSessionId: "s3", isRunning: true, prompt: "短 Prompt" },
        { localSessionId: "s4", isRunning: true, prompt: "  \n  " },
        { localSessionId: "s5", isRunning: false },
      ],
    });
    const labels = collectObjects(card).filter((item) => item.tag === "markdown").map((item) => String(item.content));
    const normalized = prompt.replace(/\s+/gu, " ").trim();
    const firstLabel = "1. **开发任务** · " + normalized.slice(0, 37) + "...";
    expect(labels).toContain(firstLabel);
    const { document } = parseHTML(new MarkdownIt().render(firstLabel));
    expect(document.querySelector("strong")?.textContent).toBe("开发任务");
    expect(document.querySelector("code")).toBeNull();
    expect(labels).not.toContain(normalized);
    expect(labels).toContain("2. 检查 &lt;img src=x&gt; 和 &#42;&#42;文本&#42;&#42;");
    expect(labels).toContain("3. 短 Prompt");
    expect(labels).toContain("4. Prompt 暂不可用");
    expect(labels).toContain("5. 等待执行");
  });

  test.each(["waiting_tasks", "cancelled", "restarting", "superseded"] as const)("lists terminal activity and commands with scoped close buttons during %s", (phase) => {
    const terminals = [
      { terminalId: "a".repeat(32), token: "Ab_-1234", cwd: "D:\\dev\\agent-bot", state: "running" as const,
        active: true, foreground: false, connected: false, command: { status: "running" as const, command: "Start-Sleep 60", source: "shell" as const } },
      { terminalId: "b".repeat(32), token: "Cd_-5678", cwd: "/tmp", state: "running" as const,
        active: false, foreground: false, connected: true, command: { status: "idle" as const } },
      { terminalId: "c".repeat(32), token: "Ef_-9012", cwd: "/tmp", state: "closing" as const,
        active: false, foreground: false, connected: false, command: { status: "unknown" as const } },
    ];
    const card = new CardRenderer().renderSafeRestartStatus({ scheduleId: 3, reason: "test", phase, pendingFinalDeliveries: 0,
      waitingTasks: [], activeTerminals: terminals.length, terminalBlockers: terminals, contextKey: "chat_id:g:thread_id:t" });
    const text = JSON.stringify(card);
    expect(text).toContain("Ab_-1234"); expect(text).toContain("Start-Sleep 60"); expect(text).toContain("不活跃");
    expect(text).toContain("网页已断开"); expect(text).toContain("Shell 空闲"); expect(text).toContain("等待 Shell 退出");
    const actions = collectObjects(card).filter(item => item.action === "safe_restart_terminal_stop");
    expect(actions).toEqual(phase === "waiting_tasks" ? terminals.slice(0, 2).map(t => ({
      action: "safe_restart_terminal_stop", scheduleId: "3", terminalId: t.terminalId, contextKey: "chat_id:g:thread_id:t",
    })) : []);
    if (phase === "waiting_tasks") expect(text).toContain("<font color='red'>结束终端</font>");
  });

  test.each([
    "waiting_tasks", "waiting_delivery", "countdown", "restarting", "cancelled", "superseded",
  ] as const)("renders safe restart actions only while the %s plan is pending", (phase) => {
    const card = new CardRenderer().renderSafeRestartStatus({
      scheduleId: 8, reason: "restart", phase, pendingFinalDeliveries: 0,
      waitingTasks: [
        { prompt: "First prompt", localSessionId: "local_1", isRunning: true, title: "First task" },
        { prompt: "Second prompt", localSessionId: "local_2", isRunning: true, title: "Second task" },
        { localSessionId: "local_3", isRunning: false, title: "Queued task" },
      ],
    });
    const actions = collectObjects(card).filter((item) => item.tag === "interactive_container");
    if (["restarting", "cancelled", "superseded"].includes(phase)) {
      expect(actions).toEqual([]);
      return;
    }
    expect(actions).toHaveLength(4);
    for (const action of actions) expect(action).toMatchObject({ margin: "0px", padding: "0px", has_border: false });
    const values = collectObjects(card).filter((item) => item.type === "callback").map((item) => item.value);
    expect(values).toEqual([
      { action: "session_stop", sessionId: "local_1", cardView: "safe_restart" },
      { action: "session_stop", sessionId: "local_2", cardView: "safe_restart" },
      { action: "safe_restart_cancel", scheduleId: "8" },
      { action: "safe_restart_force", scheduleId: "8" },
    ]);
    const rows = collectObjects(card).filter((item) => item.tag === "column_set");
    expect(JSON.stringify(rows[0])).toContain("First task");
    expect(JSON.stringify(rows[0])).toContain('"sessionId":"local_1"');
    expect(JSON.stringify(rows[1])).toContain("Second task");
    expect(JSON.stringify(rows[1])).toContain('"sessionId":"local_2"');
  });

  test("uses the same execution grouping in progress, details and history cards", () => {
    const input = state();
    const original = structuredClone(input);
    const renderer = new CardRenderer();
    const cards = [renderer.renderTurn(input), renderer.renderTurnDetails(input), renderer.renderActivityHistory(input, 0)];
    const ids = cards.map((card) => {
      const objects = collectObjects(card);
      const execution = objects.filter((item) => String(item.element_id).startsWith("turn_exec_"));
      expect(execution).toHaveLength(1);
      expect(panelTitle(execution[0]!)).toContain("再检查代码风格 · 2 个工具");
      expect(execution[0]).toMatchObject({ expanded: false, border: { color: "grey" } });
      const tools = collectObjects(execution[0]).filter((item) => String(item.element_id).startsWith("turn_tool_"));
      expect(tools).toHaveLength(2);
      expect(tools.every((item) => item.expanded === false)).toBe(true);
      const serialized = JSON.stringify(card);
      expect(serialized).toContain("$ npm test");
      expect(serialized).toContain("all passed");
      expect(serialized).toContain("$ npm run lint");
      expect(serialized).toContain("命令失败");
      expect(serialized).not.toContain("先检查测试配置");
      return execution.map((item) => item.element_id);
    });
    expect(ids[1]).toEqual(ids[0]);
    expect(ids[2]).toEqual(ids[0]);
    expect(input).toEqual(original);
  });

  test("uses grouped thinking cards by default and keeps only the latest native reasoning per execution group", () => {
    const running = state();
    const activeTool = {
      ...running.completedTools[0]!,
      id: "active-tool",
      title: "npm test --runInBand",
      command: "npm test --runInBand",
      status: "running" as const,
    };
    running.status = "tool_running";
    running.plan = [];
    running.fileSummary = [];
    running.activities = [
      { kind: "assistant", id: "commentary:1", text: "先确认项目结构。" },
      { kind: "reasoning", id: "reasoning:1", text: "第一段原生思考" },
      { kind: "tool", id: running.completedTools[0]!.id, tool: running.completedTools[0]! },
      { kind: "reasoning", id: "reasoning:2", text: "第二段原生思考" },
      { kind: "tool", id: running.failedTools[0]!.id, tool: running.failedTools[0]! },
      { kind: "assistant", id: "commentary:2", text: "结构已经明确，开始验证。" },
      { kind: "reasoning", id: "reasoning:3", text: "运行完整测试" },
      { kind: "tool", id: activeTool.id, tool: activeTool },
    ];

    const renderer = new CardRenderer();
    const card = renderer.renderTurn(running);
    const objects = collectObjects(card);
    const executionPanels = objects.filter((item) =>
      item.tag === "collapsible_panel" && String(item.element_id ?? "").startsWith("turn_exec_"));
    const serialized = JSON.stringify(card);

    expect(executionPanels).toHaveLength(2);
    expect(panelTitle(executionPanels[0]!)).toContain("第二段原生思考 · 2 个工具");
    expect(panelTitle(executionPanels[0]!)).not.toContain("第一段原生思考");
    expect(executionPanels[0]).toMatchObject({ expanded: false, border: { color: "grey" } });
    expect(panelTitle(executionPanels[0]!)).toMatch(/^💭 /);
    expect(panelTitle(executionPanels[0]!)).not.toContain("❌");
    expect((executionPanels[0]!.elements as unknown[])).toHaveLength(2);
    const failedToolPanel = collectObjects(executionPanels[0]).find((item) =>
      item.tag === "collapsible_panel" && String(item.element_id ?? "").startsWith("turn_tool_")
      && panelTitle(item).startsWith("❌"));
    expect(failedToolPanel).toBeDefined();
    expect(panelTitle(executionPanels[1]!)).toContain("运行完整测试 · 1 个工具");
    expect(executionPanels[1]).toMatchObject({ expanded: false, border: { color: "blue" } });
    expect(executionPanels.every((panel) => String(panel.element_id).length <= 20)).toBe(true);
    expect(serialized).toContain("先确认项目结构。");
    expect(serialized).toContain("结构已经明确，开始验证。");
    expect(serialized).not.toContain("第一段原生思考");

    const history = JSON.stringify(renderer.renderActivityHistory(running, 0));
    expect(history).not.toContain("第一段原生思考");
    expect(history).toContain("第二段原生思考");
    expect(history).toContain("运行完整测试");
  });

  test("shows only the latest native reasoning when an execution group has no tools", () => {
    const running = state();
    running.plan = [];
    running.fileSummary = [];
    running.activities = [
      { kind: "reasoning", id: "reasoning:1", text: "较早的原生思考" },
      { kind: "reasoning", id: "reasoning:2", text: "最新的原生思考" },
    ];

    const card = new CardRenderer().renderTurn(running);
    const serialized = JSON.stringify(card);
    expect(serialized).not.toContain("较早的原生思考");
    expect(serialized).toContain("最新的原生思考");
    expect(serialized).not.toContain("turn_exec_");
  });

  test("keeps many small grouped activities together when their rendered content fits", () => {
    const running = state();
    running.plan = [];
    running.fileSummary = [];
    running.activities = Array.from({ length: 7 }, (_value, segmentIndex) => {
      const segment = segmentIndex + 1;
      const tool = {
        ...running.completedTools[0]!,
        id: `segment-tool:${segment}`,
        title: `Tool ${segment}`,
        command: `tool-${segment}`,
      };
      return [
        { kind: "assistant" as const, id: `commentary:${segment}`, text: `Commentary ${segment}` },
        ...Array.from({ length: 19 }, (_entry, reasoningIndex) => ({
          kind: "reasoning" as const,
          id: `reasoning:${segment}:${reasoningIndex + 1}`,
          text: `Reasoning ${segment}.${reasoningIndex + 1}`,
        })),
        { kind: "tool" as const, id: tool.id, tool },
      ];
    }).flat();

    const renderer = new CardRenderer();
    const card = renderer.renderTurn(running);
    const serialized = JSON.stringify(card);
    const executionPanels = collectObjects(card).filter((item) =>
      item.tag === "collapsible_panel" && String(item.element_id ?? "").startsWith("turn_exec_"));

    expect(serialized).not.toContain("查看历史思考");
    expect(serialized).toContain("Commentary 1");
    expect(serialized).toContain("Commentary 7");
    expect(executionPanels).toHaveLength(7);
    expect(serialized).not.toContain("Reasoning 1.5");
    expect(serialized).toContain("Reasoning 1.19");

    const history = JSON.stringify(renderer.renderActivityHistory(running, 0));
    expect(history).toContain("思考活动历史 · 1/1");
    expect(history).toContain("Commentary 1");
    expect(history).not.toMatch(/Reasoning 1\.1(?!9)/);
    expect(history).toContain("Reasoning 1.19");
    expect(history).toContain("Commentary 7");
  });

  test("paginates complete tool results by rendered card size instead of tool count", () => {
    const running = state();
    running.plan = [];
    running.fileSummary = [];
    running.activities = Array.from({ length: 52 }, (_value, index) => {
      const position = index + 1;
      const tool = {
        ...running.completedTools[0]!,
        id: `long-tool:${position}`,
        title: `Long tool ${position}`,
        command: `long-tool-${position}`,
      };
      return { kind: "tool" as const, id: tool.id, tool };
    });

    const renderer = new CardRenderer();
    const card = renderer.renderTurn(running);
    const serialized = JSON.stringify(card);
    const executionPanels = collectObjects(card).filter((item) =>
      item.tag === "collapsible_panel" && String(item.element_id ?? "").startsWith("turn_exec_"));
    const toolPanels = collectObjects(card).filter((item) =>
      item.tag === "collapsible_panel" && String(item.element_id ?? "").startsWith("turn_tool_"));
    const toolTitles = toolPanels.map(panelTitle);

    expect(serialized).toContain("查看历史思考（共 2 页）");
    expect(executionPanels).toHaveLength(6);
    expect(toolPanels).toHaveLength(44);
    expect(toolTitles).not.toContain("✅ Long tool 1");
    expect(toolTitles).toContain("✅ Long tool 9");
    expect(toolTitles).toContain("✅ Long tool 17");
    expect(toolTitles).toContain("✅ Long tool 52");
    expect(Buffer.byteLength(serialized, "utf8")).toBeLessThanOrEqual(30 * 1024);

    const historyCard = renderer.renderActivityHistory(running, 0);
    const history = JSON.stringify(historyCard);
    const historyToolTitles = collectObjects(historyCard)
      .filter((item) => item.tag === "collapsible_panel" && String(item.element_id ?? "").startsWith("turn_tool_"))
      .map(panelTitle);
    expect(historyToolTitles).toContain("✅ Long tool 1");
    expect(historyToolTitles).toContain("✅ Long tool 8");
    expect(historyToolTitles).not.toContain("✅ Long tool 9");
    expect(history).toContain("思考活动历史 · 1/2");
    expect(history).toContain("最新页");
    expect(history).toContain('"page":"latest"');
  });

  test("uses more pages for larger rendered results with the same tool count", () => {
    const renderTools = (output: string): Record<string, unknown> => {
      const running = state();
      running.plan = [];
      running.fileSummary = [];
      running.activities = Array.from({ length: 20 }, (_value, index) => {
        const position = index + 1;
        const tool = {
          ...running.completedTools[0]!,
          id: `sized-tool:${position}`,
          title: `Sized tool ${position}`,
          command: `sized-tool-${position}`,
          output,
        };
        return { kind: "tool" as const, id: tool.id, tool };
      });
      return new CardRenderer().renderTurn(running);
    };

    const shortCard = renderTools("ok");
    const verboseCard = renderTools(`${"result-".repeat(170)}tail`);
    const shortSerialized = JSON.stringify(shortCard);
    const verboseSerialized = JSON.stringify(verboseCard);

    expect(shortSerialized).not.toContain("查看历史思考");
    expect(verboseSerialized).toContain("查看历史思考（共 2 页）");
    expect(verboseSerialized).toContain("tail");
    expect(Buffer.byteLength(shortSerialized, "utf8")).toBeLessThanOrEqual(30 * 1024);
    expect(Buffer.byteLength(verboseSerialized, "utf8")).toBeLessThanOrEqual(30 * 1024);
  });

  test("chooses one execution-group cutoff and pins the three nearest earlier commentaries", () => {
    const running = state();
    running.plan = [];
    running.fileSummary = [];
    const segment = (position: number) => {
      const commentary = {
        kind: "assistant" as const,
        id: `commentary:${position}`,
        text: `Commentary ${position}`,
      };
      const tools = Array.from({ length: 6 }, (_value, toolIndex) => {
        const toolPosition = toolIndex + 1;
        const tool = {
          ...running.completedTools[0]!,
          id: `segment-${position}-tool-${toolPosition}`,
          title: `Segment ${position} tool ${toolPosition}`,
          command: `segment-${position}-tool-${toolPosition}`,
          output: `SEGMENT_${position}_RESULT_${toolPosition}\n${"result-data-".repeat(140)}`,
        };
        return { kind: "tool" as const, id: tool.id, tool };
      });
      return [
        commentary,
        {
          kind: "reasoning" as const,
          id: `reasoning:${position}`,
          text: `Native reasoning ${position}`,
        },
        ...tools,
      ];
    };
    const imageTool = {
      ...running.completedTools[0]!,
      id: "segment-1-image",
      title: "View generated preview",
      kind: "image_view",
      command: "view_image preview.png",
      output: "IMAGE_RESULT_KEEP",
      imagePath: "D:\\tmp\\preview.png",
    };
    running.activities = [
      ...segment(1),
      { kind: "tool", id: imageTool.id, tool: imageTool } as const,
      ...segment(2),
      ...segment(3),
      ...segment(4),
    ];

    const renderer = new CardRenderer();
    const card = renderer.renderTurn(running);
    const serialized = JSON.stringify(card);

    expect(serialized).toContain("查看历史思考");
    expect(serialized).toContain("Commentary 1");
    expect(serialized).toContain("Commentary 2");
    expect(serialized).toContain("Commentary 3");
    expect(serialized).toContain("Commentary 4");
    expect(serialized).not.toContain("segment-1-tool-1");
    expect(serialized).not.toContain("SEGMENT_1_RESULT_1");
    expect(serialized).not.toContain("segment-2-tool-1");
    expect(serialized).not.toContain("SEGMENT_2_RESULT_1");
    expect(serialized).toContain("segment-3-tool-1");
    expect(serialized).toContain("SEGMENT_3_RESULT_1");
    expect(serialized).not.toContain("Native reasoning 1");
    expect(serialized).not.toContain("Native reasoning 2");
    expect(serialized).toContain("Native reasoning 3");
    expect(serialized).toContain("Native reasoning 4");
    expect(serialized).toContain("SEGMENT_4_RESULT_1");
    expect(serialized).not.toContain("IMAGE_RESULT_KEEP");
    expect(serialized).not.toContain("D:\\\\tmp\\\\preview.png");
    expect(serialized).not.toContain("View generated preview");
    expect(collectObjects(card).filter((item) => item.tag === "markdown" && item.content === "…").length)
      .toBeGreaterThanOrEqual(2);
    expect(Buffer.byteLength(serialized, "utf8")).toBeLessThanOrEqual(30 * 1024);

    const history = JSON.stringify(renderer.renderActivityHistory(running, 0));
    expect(history).toContain("Commentary 1");
    expect(history).toContain("SEGMENT_1_RESULT_1");
    expect(history).toContain("IMAGE_RESULT_KEEP");

    const historyAction = collectObjects(card).find((item) => item.action === "activity_history");
    expect(historyAction?.page).toEqual(expect.any(String));
    const cutoffHistory = JSON.stringify(renderer.renderActivityHistory(running, Number(historyAction?.page)));
    expect(cutoffHistory).toContain("Commentary 1");
    expect(cutoffHistory).toContain("Commentary 2");
    expect(cutoffHistory).toContain("Commentary 3");
    expect(cutoffHistory).toContain("SEGMENT_2_RESULT_1");
    expect(cutoffHistory).not.toContain("SEGMENT_3_RESULT_1");
    expect(cutoffHistory).not.toContain("SEGMENT_4_RESULT_1");
  });

  describe("grouped omission markers", () => {
    function inputWithCommentaries(texts: string[]): TurnViewState {
      const input = state();
      input.status = "completed";
      input.plan = [];
      input.fileSummary = [];
      input.activities = texts.flatMap((text, index) => {
        const position = index + 1;
        return [
          { kind: "assistant" as const, id: `commentary:${position}`, text },
          ...Array.from({ length: 6 }, (_value, toolIndex) => {
            const toolPosition = toolIndex + 1;
            const tool = {
              ...input.completedTools[0]!,
              id: `gap-${position}-tool-${toolPosition}`,
              title: `Segment ${position} tool ${toolPosition}`,
              command: `gap-${position}-tool-${toolPosition}`,
              output: `RESULT_${position}_${toolPosition}\n${"result-data-".repeat(140)}`,
            };
            return { kind: "tool" as const, id: tool.id, tool };
          }),
        ];
      });
      return input;
    }

    function topLevelMarkdown(card: Record<string, unknown>): unknown[] {
      const body = card.body as { elements: Array<Record<string, unknown>> };
      return body.elements.filter((item) => item.tag === "markdown").map((item) => item.content);
    }

    test.each([
      { kind: "assistant", text: "" },
      { kind: "assistant", text: " " },
      { kind: "assistant", text: "\n\t\r\n" },
      { kind: "reasoning", text: "" },
      { kind: "reasoning", text: " " },
      { kind: "reasoning", text: "\n\t\r\n" },
    ] as const)("does not leave adjacent generated gaps around blank $kind commentary ($text)", ({ kind, text }) => {
      const input = inputWithCommentaries(["Commentary 1", text, "Commentary 3", "Commentary 4"]);
      input.activities[7] = { kind, id: "commentary:2", text };
      const original = structuredClone(input);
      const renderer = new CardRenderer();
      for (const status of ["running", "completed"] as const) {
        const card = renderer.renderTurn({ ...input, status });
        expect(topLevelMarkdown(card).slice(0, 4)).toEqual([
          "Commentary 1", "…", "Commentary 3", "Commentary 4",
        ]);
        expect(Buffer.byteLength(JSON.stringify(card), "utf8")).toBeLessThanOrEqual(30 * 1024);
        expect(collectObjects(card).filter((item) => typeof item.tag === "string").length).toBeLessThan(200);
      }
      const card = renderer.renderTurn(input);
      const historyAction = collectObjects(card).find((item) => item.action === "activity_history");
      expect(historyAction?.page).toEqual(expect.any(String));
      const cards = [card, ...Array.from({ length: Number(historyAction?.page) + 1 }, (_value, page) =>
        renderer.renderActivityHistory(input, page))];
      const serialized = JSON.stringify(cards);
      for (const activity of input.activities) {
        if (activity.kind === "tool") {
          expect(serialized).toContain(activity.tool.id);
          expect(serialized).toContain(activity.tool.output!.split("\n")[0]);
        }
      }
      const executionIds = (values: unknown) => collectObjects(values)
        .filter((item) => item.tag === "collapsible_panel" && String(item.element_id).startsWith("turn_exec_"))
        .map((item) => item.element_id).sort();
      const populated = structuredClone(input);
      populated.activities[7] = { kind, id: "commentary:2", text: "Commentary 2" };
      const populatedCards = [renderer.renderTurn(populated), ...Array.from(
        { length: Number(historyAction?.page) + 1 }, (_value, page) => renderer.renderActivityHistory(populated, page),
      )];
      expect(executionIds(cards)).toEqual(executionIds(populatedCards));
      expect(input).toEqual(original);
    });

    test("pins three visible earlier commentaries instead of spending a slot on whitespace", () => {
      const input = inputWithCommentaries([
        "Commentary 1", "Commentary 2", "Commentary 3", " ", "Commentary 4", "Commentary 5",
      ]);
      const card = new CardRenderer().renderTurn(input);
      expect(topLevelMarkdown(card).slice(0, 6)).toEqual([
        "Commentary 2", "…", "Commentary 3", "…", "Commentary 4", "Commentary 5",
      ]);
    });

    test.each([false, true])("system records never spend pinned commentary slots (legacy=%s)", (legacy) => {
      const renderer = new CardRenderer();
      const input = inputWithCommentaries(["Commentary 1", "Commentary 2", "Commentary 3", "Commentary 4", "Commentary 5"]);
      const visibleCommentaries = (card: Record<string, unknown>) => topLevelMarkdown(card)
        .filter((text) => typeof text === "string" && text.startsWith("Commentary "));
      const baseline = visibleCommentaries(renderer.renderTurn(input));
      const activities = input.activities;
      input.activities = [];
      for (const activity of activities) {
        input.activities.push(activity);
        if (activity.kind !== "assistant") continue;
        input.activities.push(legacy
          ? { kind: "assistant", id: `context-compaction:${activity.id}`, text: "Compacted" }
          : { kind: "system", category: "context_compaction", id: `context-compaction:${activity.id}`, text: "Compacted" });
        input.activities.push(legacy
          ? { kind: "assistant", id: `model-queue:${activity.id}`, text: "Dequeued" }
          : { kind: "system", category: "model_queue", id: `model-queue:${activity.id}`, text: "Dequeued" });
      }
      const original = structuredClone(input);
      const card = renderer.renderTurn(input);
      expect(baseline).toEqual(["Commentary 2", "Commentary 3", "Commentary 4", "Commentary 5"]);
      expect(visibleCommentaries(card)).toEqual(baseline);
      expect(Buffer.byteLength(JSON.stringify(card), "utf8")).toBeLessThanOrEqual(30 * 1024);
      expect(collectObjects(card).filter((item) => typeof item.tag === "string").length).toBeLessThan(200);
      expect(input).toEqual(original);
    });

    test("renders system notices as quotes between their original execution groups", () => {
      const input = inputWithCommentaries([]);
      const command = input.completedTools[0]!;
      input.activities = [
        { kind: "tool", id: "before", tool: { ...command, id: "before", title: "Before", command: "before" } },
        { kind: "assistant", id: "context-compaction:old", text: "Compacted\n\nContext reduced" },
        { kind: "system", category: "model_queue", id: "model-queue:turn:1", text: "Model queued" },
        { kind: "tool", id: "after", tool: { ...command, id: "after", title: "After", command: "after" } },
        { kind: "assistant", id: "commentary:1", text: "Discussing model queue behavior" },
      ];
      const card = new CardRenderer().renderTurn(input);
      expect(topLevelMarkdown(card)).toEqual(expect.arrayContaining([
        "> Compacted\n>\n> Context reduced", "> Model queued", "Discussing model queue behavior",
      ]));
      const serialized = JSON.stringify(card);
      expect(serialized.indexOf("before")).toBeLessThan(serialized.indexOf("> Compacted"));
      expect(serialized.indexOf("> Model queued")).toBeLessThan(serialized.indexOf("after"));
    });

    test("keeps literal assistant ellipses even when they appear between generated gaps", () => {
      const input = inputWithCommentaries(["Commentary 1", "…", "Commentary 3", "Commentary 4"]);
      const card = new CardRenderer().renderTurn(input);
      expect(topLevelMarkdown(card).slice(0, 6)).toEqual([
        "Commentary 1", "…", "…", "…", "Commentary 3", "Commentary 4",
      ]);
    });

    test.each(["assistant", "reasoning", "user"] as const)("does not merge literal %s text into the truncation marker", (kind) => {
      const input = inputWithCommentaries([]);
      input.activitiesTruncated = true;
      input.activities = [
        { kind: "assistant", id: "commentary:blank", text: " \n" },
        { kind, id: "commentary:literal", text: "…" },
      ];
      const card = new CardRenderer().renderTurn(input);
      expect(topLevelMarkdown(card).slice(0, 2)).toEqual([
        "…", kind === "user" ? "**🙋 …**" : "…",
      ]);
    });

    test("preserves a leading truncation marker and separate gaps across visible commentary", () => {
      const input = inputWithCommentaries(["Commentary 1", " ", "Commentary 3", "Commentary 4"]);
      input.activitiesTruncated = true;
      const card = new CardRenderer().renderTurn(input);
      expect(topLevelMarkdown(card).slice(0, 5)).toEqual([
        "…", "Commentary 1", "…", "Commentary 3", "Commentary 4",
      ]);
    });
  });

  test("keeps a single tool before the latest commentary when the rendered card has room", () => {
    const running = state();
    running.plan = [];
    running.fileSummary = [];
    const verboseTools = (segment: number) => Array.from({ length: 10 }, (_value, index) => {
      const position = index + 1;
      const tool = {
        ...running.completedTools[0]!,
        id: `verbose-${segment}-${position}`,
        title: `Verbose ${segment}.${position}`,
        command: `verbose-${segment}-${position}`,
        output: `VERBOSE_${segment}_${position}\n${"result-data-".repeat(180)}`,
      };
      return { kind: "tool" as const, id: tool.id, tool };
    });
    const targetTool = {
      ...running.completedTools[0]!,
      id: "single-before-latest",
      title: "Single before latest",
      command: "single-before-latest",
      output: "SINGLE_RESULT",
    };
    const latestTool = {
      ...running.completedTools[0]!,
      id: "latest-tool",
      title: "Latest tool",
      command: "latest-tool",
      output: "LATEST_RESULT",
    };
    running.activities = [
      { kind: "assistant", id: "commentary:1", text: "Commentary 1" },
      ...verboseTools(1),
      { kind: "assistant", id: "commentary:2", text: "Commentary 2" },
      ...verboseTools(2),
      { kind: "assistant", id: "commentary:3", text: "Commentary 3" },
      { kind: "reasoning", id: "reasoning:target", text: "Target native reasoning" },
      { kind: "tool", id: targetTool.id, tool: targetTool },
      { kind: "assistant", id: "commentary:4", text: "Commentary 4" },
      { kind: "reasoning", id: "reasoning:latest", text: "Latest native reasoning" },
      { kind: "tool", id: latestTool.id, tool: latestTool },
    ];

    const card = new CardRenderer().renderTurn(running);
    const serialized = JSON.stringify(card);

    expect(serialized).toContain("查看历史思考");
    expect(serialized).not.toContain('"content":"✅ Verbose 1.1"');
    expect(serialized).toContain("single-before-latest");
    expect(serialized).toContain("SINGLE_RESULT");
    expect(serialized).toContain("Target native reasoning");
    expect(serialized).toContain("Latest native reasoning");
    expect(serialized).toContain("LATEST_RESULT");
  });

  test("keeps a stable collapsed default so the client can preserve manual expansion", () => {
    const running = state();
    const command = {
      ...running.completedTools[0]!,
      id: "stable-command",
      status: "running" as const,
    };
    running.plan = [];
    running.fileSummary = [];
    running.activities = [
      { kind: "reasoning", id: "reasoning:stable", text: "正在验证结果" },
      { kind: "tool", id: command.id, tool: command },
    ];

    const renderer = new CardRenderer();
    const runningPanel = collectObjects(renderer.renderTurn(running)).find((item) =>
      item.tag === "collapsible_panel" && String(item.element_id ?? "").startsWith("turn_exec_"));
    expect(runningPanel).toMatchObject({ expanded: false, border: { color: "blue" } });

    running.activities[1] = {
      kind: "tool",
      id: command.id,
      tool: { ...command, status: "completed" },
    };
    const completedPanel = collectObjects(renderer.renderTurn(running)).find((item) =>
      item.tag === "collapsible_panel" && String(item.element_id ?? "").startsWith("turn_exec_"));
    expect(completedPanel).toMatchObject({
      element_id: runningPanel?.element_id,
      expanded: false,
      border: { color: "grey" },
    });

    running.activities.push({
      kind: "user",
      id: "steer:next",
      text: "同时检查边界情况。",
    });
    const steeredPanel = collectObjects(renderer.renderTurn(running)).find((item) =>
      item.tag === "collapsible_panel" && String(item.element_id ?? "").startsWith("turn_exec_"));
    expect(steeredPanel).toMatchObject({
      element_id: runningPanel?.element_id,
      expanded: false,
      border: { color: "grey" },
    });

    const followUpTool = {
      ...command,
      id: "follow-up-command",
      title: "npm run typecheck",
      status: "running" as const,
    };
    running.activities.push(
      { kind: "reasoning", id: "reasoning:follow-up", text: "继续检查边界情况" },
      { kind: "tool", id: followUpTool.id, tool: followUpTool },
    );
    const continuedCard = renderer.renderTurn(running);
    const continuedPanel = collectObjects(continuedCard).find((item) =>
      item.tag === "collapsible_panel" && String(item.element_id ?? "").startsWith("turn_exec_"));
    expect(continuedPanel).toMatchObject({
      element_id: runningPanel?.element_id,
      expanded: false,
      border: { color: "blue" },
    });
    expect((continuedPanel?.elements as unknown[])).toHaveLength(2);
    expect(panelTitle(continuedPanel!)).toContain("继续检查边界情况 · 2 个工具");
    const continuedSerialized = JSON.stringify(continuedCard);
    expect(continuedSerialized.indexOf("同时检查边界情况。")).toBeLessThan(
      continuedSerialized.indexOf("继续检查边界情况 · 2 个工具"),
    );

    running.activities.push({
      kind: "assistant",
      id: "commentary:next",
      text: "验证完成，继续整理结论。",
    });
    const settledPanel = collectObjects(renderer.renderTurn(running)).find((item) =>
      item.tag === "collapsible_panel" && String(item.element_id ?? "").startsWith("turn_exec_"));
    expect(settledPanel).toMatchObject({
      element_id: runningPanel?.element_id,
      expanded: false,
      border: { color: "blue" },
    });
  });

  test("shows Reset with a compact explanation only after a turn completes successfully", () => {
    const renderer = new CardRenderer();
    const completed = renderer.renderTurn({
      ...state(),
      status: "completed",
      completedAt: 2_000,
    });
    const completedObjects = collectObjects(completed);
    const resetNote = completedObjects.find((item) =>
      item.tag === "markdown" && String(item.content ?? "").includes("不会回退本地文件"));
    const completedSerialized = JSON.stringify(completed);
    const completedElements = (completed as {
      body: { elements: Array<Record<string, unknown>> };
    }).body.elements;
    const resetActionIndex = completedElements.findIndex((item) => JSON.stringify(item).includes('"action":"turn_reset"'));
    const resetNoteIndex = completedElements.findIndex((item) => String(item.content ?? "").includes("不会回退本地文件"));

    expect(resetNote).toMatchObject({ text_size: "notation" });
    expect(resetNoteIndex).toBe(resetActionIndex + 1);
    expect(completedSerialized).toContain("<font color='blue'>Reset</font>");
    expect(completedSerialized).not.toContain("<font color='grey'>· 52s</font>");
    expect(completedSerialized).toContain('"action":"turn_reset","sessionId":"s1","turnId":"turn_1"');
    expect(completedSerialized).not.toContain('"action":"turn_cancel"');

    const failedSerialized = JSON.stringify(renderer.renderTurn({
      ...state(),
      status: "failed",
      error: "failed",
    }));
    expect(failedSerialized).not.toContain('"action":"turn_reset"');
  });

  test("renders each Reset history action beside its completed turn", () => {
    const card = new CardRenderer().renderResetHistoryCard({
      entries: [
        {
          sequence: 1,
          graphNodeLine: "● 1",
          graphConnectorLine: "│",
          lines: ["First prompt"],
          timestamp: "08/03 10:00",
          current: true,
        },
        {
          sequence: 2,
          graphNodeLine: "● 2",
          lines: ["Earlier prompt"],
          timestamp: "08/03 09:00",
          actions: [{ text: "Reset", value: { action: "turn_reset", turnId: "turn_1" } }],
        },
      ],
      footerLines: ["第 1/1 页 · 共 2 个已完成 turn"],
      pageActions: [],
    });
    const elements = (card as { body: { elements: Array<Record<string, unknown>> } }).body.elements;
    const rows = elements.filter((item) =>
      item.tag === "column_set"
      && item.flex_mode === "none"
      && Array.isArray(item.columns)
      && item.columns.length === 3);

    expect(rows).toHaveLength(2);
    expect(elements[0]).toMatchObject({ tag: "markdown", text_size: "notation" });
    expect(String(elements[0]?.content)).toContain("不会回退本地文件");
    expect(elements[1]).toEqual({ tag: "hr" });
    expect(JSON.stringify(rows[0])).toContain("<font color='green'>●</font>");
    expect(JSON.stringify(rows[0])).toContain("<font color='green'>1</font>");
    expect(JSON.stringify(rows[0])).not.toContain("<font color='grey'>│</font>");
    expect(JSON.stringify(rows[1])).toContain("<font color='blue'>●</font>");
    expect(JSON.stringify(rows[1])).toContain("<font color='blue'>2</font>");
    expect(JSON.stringify(rows[1])).not.toContain("<font color='grey'>│</font>");
    const promptContents = rows.map((row) => {
      const columns = row.columns as Array<{ elements?: Array<Record<string, unknown>> }>;
      expect(columns[1]?.elements?.[0]).not.toHaveProperty("padding");
      expect(columns[1]?.elements?.[0]?.content).not.toMatch(/^\*\*/);
      expect(columns[1]?.elements).toHaveLength(1);
      expect(columns[1]?.elements?.[0]?.content).not.toContain("turn_");
      return columns[1]?.elements?.[0]?.content;
    });
    expect(promptContents).toEqual([
      "First prompt <font color='grey'>08/03 10:00</font>",
      "Earlier prompt <font color='grey'>08/03 09:00</font>",
    ]);
    expect(card).toMatchObject({ header: { title: { content: "历史对话轮次" } } });
    expect(JSON.stringify(card)).toContain("✅ 当前");
    expect(JSON.stringify(card).match(/"action":"turn_reset"/g)).toHaveLength(1);
  });

  test("only renders graph connector rows for branch transitions", () => {
    const card = new CardRenderer().renderResetHistoryCard({
      entries: [{
        sequence: 1,
        graphNodeLine: "│ ● 1",
        graphConnectorLine: "│ ╱",
        lines: ["Branch prompt"],
        timestamp: "08/03 10:00",
      }],
      footerLines: [],
      pageActions: [],
    });
    const serialized = JSON.stringify(card);

    expect(serialized).toContain("<font color='blue'>│</font>");
    expect(serialized).toContain("<font color='blue'>●</font>");
    expect(serialized).toContain("<font color='grey'>│</font>");
    expect(serialized).toContain("<font color='grey'>╱</font>");
  });

  test("aligns branch connectors in fixed lanes independently of turn number width", () => {
    const card = new CardRenderer().renderResetHistoryCard({
      entries: [{
        sequence: 9, graphNodeLine: "│ ● 9", graphConnectorLine: "│ ╱", lines: ["Branch prompt"],
      }, {
        sequence: 10, graphNodeLine: "● │ 10", graphConnectorLine: "╲ │", lines: ["Another branch"],
      }, {
        sequence: 100, graphNodeLine: "│ │ ● 100", graphConnectorLine: "│ │ ╱", lines: ["Deep branch"],
      }],
      footerLines: [], pageActions: [],
    });
    const graphs = collectObjects(card)
      .filter((element) => element.tag === "column_set" && element.horizontal_spacing === "0px")
      .map((row) => row.columns as Array<{
        width: string; elements: Array<{ content: string; text_align: string }>;
      }>);
    expect(graphs.map((columns) => columns.map((column) => column.width))).toEqual([
      ["16px", "16px", "30px"], ["16px", "16px", "30px"], ["16px", "16px", "16px", "30px"],
    ]);
    expect(graphs.map((columns) => columns.slice(0, -1).map((column) => column.elements[0]!.content))).toEqual([
      ["<font color='blue'>│</font>\n<font color='grey'>│</font>", "<font color='blue'>●</font>\n<font color='grey'>╱</font>"],
      ["<font color='blue'>●</font>\n<font color='grey'>╲</font>", "<font color='blue'>│</font>\n<font color='grey'>│</font>"],
      ["<font color='blue'>│</font>\n<font color='grey'>│</font>", "<font color='blue'>│</font>\n<font color='grey'>│</font>",
        "<font color='blue'>●</font>\n<font color='grey'>╱</font>"],
    ]);
    for (const columns of graphs) {
      expect(columns.slice(0, -1).every((column) => column.elements[0]?.text_align === "center")).toBe(true);
      expect(columns.at(-1)?.elements[0]?.text_align).toBe("left");
    }
  });

  test("renders a running turn without a Reset action", () => {
    const card = new CardRenderer().renderResetHistoryCard({
      entries: [{
        sequence: 1,
        graphNodeLine: "● 1",
        graphConnectorLine: "│",
        lines: ["Active prompt"],
        timestamp: "08/03 10:00",
        running: true,
      }],
      footerLines: ["第 1/1 页 · 共 1 个 turn（0 个已完成，1 个运行中）"],
      pageActions: [],
    });
    const serialized = JSON.stringify(card);

    expect(serialized).toContain("<font color='orange'>●</font>");
    expect(serialized).toContain("Active prompt <font color='grey'>08/03 10:00</font>");
    expect(serialized).not.toContain("turn_active");
    expect(serialized).toContain("⏳ 运行中");
    expect(serialized).not.toContain('"action":"turn_reset"');
  });

  test("renders the selected turn as resetting without a Reset action", () => {
    const card = new CardRenderer().renderResetHistoryCard({
      entries: [{
        sequence: 1,
        graphNodeLine: "● 1",
        graphConnectorLine: "│",
        lines: ["Reset target"],
        timestamp: "08/03 10:00",
        resetting: true,
      }, {
        sequence: 2,
        graphNodeLine: "● 2",
        lines: ["Another completed turn"],
        timestamp: "08/03 09:00",
      }],
      footerLines: ["正在 Reset 到所选轮次，请稍候…"],
      pageActions: [{ text: "Next", value: { action: "turn_reset_page", page: "1" } }],
    });
    const serialized = JSON.stringify(card);

    expect(serialized).toContain("<font color='orange'>●</font>");
    expect(serialized).toContain("⏳ 正在 Reset");
    expect(serialized).toContain("正在 Reset 到所选轮次，请稍候…");
    expect(serialized).not.toContain('"action":"turn_reset"');
    expect(serialized).toContain('"action":"turn_reset_page"');
    const rows = ((card.body as { elements: Array<Record<string, unknown>> }).elements)
      .filter((item) => item.tag === "column_set" && item.flex_mode === "none");
    expect(rows).toHaveLength(2);
    expect((rows[1]?.columns as unknown[])).toHaveLength(2);
  });

  test.each([
    [850, "0.9s"],
    [9_849, "9.8s"],
    [9_950, "10s"],
    [10_400, "10s"],
    [10_500, "11s"],
    [188_000, "03:08"],
    [4_320_000, "01:12:00"],
    [93_600_000, "26:00:00"],
  ])("formats a %i ms turn duration with adaptive precision", (durationMs, expectedDuration) => {
    const current = { ...state(), durationMs, totalTokens: 12_345 };
    const card = new CardRenderer().renderTurn(current) as { header: { subtitle: { content: string } } };

    expect(card.header.subtitle.content).toBe(`耗时 ${expectedDuration} · 12.3K tokens · 2 个工具 · 1 个文件`);
    expect(JSON.stringify(card)).toContain(`<font color='grey'>· ${expectedDuration}</font>`);
  });

  test("uses a terminal timestamp to freeze elapsed time for legacy snapshots without durationMs", () => {
    const failed = {
      ...state(),
      status: "failed" as const,
      startedAt: 1_000,
      completedAt: 94_000,
      durationMs: undefined,
      error: "connection lost",
    };

    const serialized = JSON.stringify(new CardRenderer().renderTurn(failed));

    expect(serialized).toContain('"content":"耗时 01:33 · 2 个工具 · 1 个文件"');
    expect(serialized).not.toContain("<font color='grey'>01:33</font>");
    expect(serialized).not.toContain("Stop");
  });

  test.each([
    [9_999, "9,999 tokens"],
    [10_000, "10K tokens"],
    [12_345, "12.3K tokens"],
    [2_242_908, "2.24M tokens"],
    [117_476_956, "117M tokens"],
    [1_234_567_890, "1.23B tokens"],
  ])("formats %i tokens compactly as %s", (totalTokens, expected) => {
    const current = { ...state(), totalTokens };
    const card = new CardRenderer().renderTurn(current) as { header: { subtitle: { content: string } } };

    expect(card.header.subtitle.content).toContain(expected);
  });

  test("uses the unbounded tool counter in the subtitle", () => {
    const current = { ...state(), totalToolCount: 778 };
    const card = new CardRenderer().renderTurn(current) as { header: { subtitle: { content: string } } };

    expect(card.header.subtitle.content).toContain("778 个工具");
  });

  test("shows context compaction as an activity inside the thinking card", () => {
    const renderer = new CardRenderer();
    const running = renderer.renderTurn({
      ...state(),
      contextCompactionStatus: "running",
      activities: [{
        kind: "assistant",
        id: "context-compaction:compact_1",
        text: "Codex 正在压缩上下文（压缩前 228,188 tokens）…",
      }],
    }) as { header: { subtitle: { content: string } } };
    const completed = renderer.renderTurn({
      ...state(),
      contextCompactionStatus: "completed",
      contextCompactionCount: 2,
      activities: [{
        kind: "assistant",
        id: "context-compaction:compact_2",
        text: "Codex 已完成本轮第 2 次上下文压缩 · 耗时 02:43 · 上下文 228,188 → 72,373 tokens（减少 68%），继续处理。",
      }],
    }) as { header: { subtitle: { content: string } } };

    expect(running.header.subtitle.content).not.toContain("压缩上下文");
    expect(completed.header.subtitle.content).not.toContain("上下文压缩");
    expect(JSON.stringify(running)).toContain("> 正在压缩上下文（压缩前 228,188 tokens）…");
    expect(JSON.stringify(running)).not.toContain("Codex 正在压缩上下文");
    expect(JSON.stringify(completed)).toContain(
      "> 已完成本轮第 2 次上下文压缩 · 耗时 02:43 · 上下文 228,188 → 72,373 tokens（减少 68%），继续处理。",
    );
    expect(JSON.stringify(completed)).not.toContain("Codex 已完成");
  });

  test.each([
    [12_400, "12.4s"],
    [72_400, "01:12.4s"],
    [7_272_400, "02:01:12.4s"],
    [59_960, "01:00.0s"],
  ])("adds a compact %s ms duration to completed tool titles", (durationMs, expectedDuration) => {
    const current = state();
    const completed = {
      id: "timed",
      title: "npm test",
      kind: "command",
      status: "completed" as const,
      command: "npm test",
      startedAt: 1_000,
      completedAt: 1_000 + durationMs,
    };
    current.activities = [{ kind: "tool", id: completed.id, tool: completed }];

    const card = new CardRenderer().renderTurn(current);
    const panel = collectObjects(card).find((item) =>
      item.tag === "collapsible_panel" && panelTitle(item).includes("npm test"));

    expect(panelTitle(panel ?? {})).toBe(`✅ npm test · ${expectedDuration}`);
  });

  test("uses a compact trailing ellipsis in long tool headers", () => {
    const running = state();
    const command = `Get-Content ${"x".repeat(150)}`;
    const active = { id: "long", title: command, kind: "command", status: "running" as const, command };
    running.activities = [{ kind: "tool", id: active.id, tool: active }];

    const card = new CardRenderer().renderTurn(running);
    const panel = collectObjects(card).find((item) => item.tag === "collapsible_panel" && panelTitle(item).includes("Get-Content"));

    expect(panelTitle(panel ?? {})).toMatch(/\.\.\.$/);
    expect(panelTitle(panel ?? {})).not.toContain("已截断");
  });

  test("unwraps PowerShell launchers in both tool titles and expanded command details", () => {
    const running = state();
    const command = '"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -NoProfile -Command "Get-Content src/index.ts | Select-Object -First 20"';
    const active = { id: "wrapped", title: command, kind: "command", status: "running" as const, command };
    running.activities = [{ kind: "tool", id: active.id, tool: active }];

    const card = new CardRenderer().renderTurn(running);
    const panel = collectObjects(card).find((item) => item.tag === "collapsible_panel" && panelTitle(item).includes("Get-Content"));
    const details = String(((panel?.elements as Array<{ content?: string }> | undefined)?.[0]?.content) ?? "");

    expect(panelTitle(panel ?? {})).toBe("⏳ Get-Content src/index.ts | Select-Object -First 20");
    expect(panelTitle(panel ?? {})).not.toMatch(/powershell|pwsh/i);
    expect(details).toContain("$ Get-Content src/index.ts | \\\n  Select-Object -First 20");
    expect(details).not.toMatch(/powershell|pwsh/i);
  });

  test("unwraps single-quoted multiline PowerShell commands into compact titles", () => {
    const running = state();
    const command = "powershell.exe -Command 'npm test -- --run\nif ($LASTEXITCODE -ne 0) { exit 1 }'";
    const tool = { id: "multiline", title: command, kind: "command", status: "completed" as const, command };
    running.activities = [{ kind: "tool", id: tool.id, tool }];

    const card = new CardRenderer().renderTurn(running);
    const panel = collectObjects(card).find((item) => item.tag === "collapsible_panel" && panelTitle(item).includes("npm test"));
    const details = String(((panel?.elements as Array<{ content?: string }> | undefined)?.[0]?.content) ?? "");

    expect(panelTitle(panel ?? {})).toBe("✅ npm test -- --run if ($LASTEXITCODE -ne 0) { exit 1 }");
    expect(details).toContain("$ npm test -- --run\nif ($LASTEXITCODE -ne 0) { exit 1 }");
    expect(details).not.toMatch(/powershell|pwsh/i);
  });

  test("decodes adjacent shell-quoted PowerShell command fragments", () => {
    const running = state();
    const command = String.raw`"C:\Program Files\PowerShell\7\pwsh.exe" -Command 'Start-Sleep -Seconds 40; $ps=Get-CimInstance Win32_Process | Where-Object {$_.Name -eq '"'blazecache.exe' -and "'$_.CommandLine -like '"'*pull*--repo*./*--product*doubao*'}; [pscustomobject]@{Running=[bool]"'$ps;Pids=($ps.ProcessId -join '"',')} | Format-List; Get-Content '.cache\\m147_bua_update_build_20260824\\blazecache_pull.stderr.log' -Tail 28"`;
    const tool = { id: "quoted-fragments", title: command, kind: "command", status: "running" as const, command };
    running.activities = [{ kind: "tool", id: tool.id, tool }];

    const card = new CardRenderer().renderTurn(running);
    const panel = collectObjects(card).find((item) =>
      item.tag === "collapsible_panel" && panelTitle(item).includes("Start-Sleep"));
    const title = panelTitle(panel ?? {});
    const details = String(((panel?.elements as Array<{ content?: string }> | undefined)?.[0]?.content) ?? "");

    expect(title).not.toMatch(/powershell|pwsh/i);
    expect(title).not.toContain("\"'");
    expect(details).toContain("$ Start-Sleep -Seconds 40; \\\n  $ps=Get-CimInstance Win32_Process | \\\n  Where-Object {$_.Name -eq 'blazecache.exe' -and $_.CommandLine -like '*pull*--repo*./*--product*doubao*'}; \\");
    expect(details).toContain("[pscustomobject]@{Running=[bool]$ps;");
    expect(details).not.toMatch(/powershell|pwsh/i);
    expect(details).not.toContain("\"'");
  });

  test("keeps the shell launcher when a quoted command payload cannot be fully decoded", () => {
    const running = state();
    const command = "powershell.exe -Command 'Write-Output unterminated";
    const tool = { id: "invalid-payload", title: command, kind: "command", status: "running" as const, command };
    running.activities = [{ kind: "tool", id: tool.id, tool }];

    const card = new CardRenderer().renderTurn(running);
    const panel = collectObjects(card).find((item) =>
      item.tag === "collapsible_panel" && panelTitle(item).includes("powershell.exe"));
    const details = String(((panel?.elements as Array<{ content?: string }> | undefined)?.[0]?.content) ?? "");

    expect(panelTitle(panel ?? {})).toContain(command);
    expect(details).toContain(`$ ${command}`);
  });

  test.each([
    ["macOS zsh", "/bin/zsh -lc 'npm run typecheck && npm test'", "npm run typecheck && npm test"],
    ["Linux bash", "/bin/bash -c \"git status --short\"", "git status --short"],
    ["POSIX sh", "sh -c 'pwd && ls -la'", "pwd && ls -la"],
    ["env zsh", "/usr/bin/env zsh -lc 'npm run build'", "npm run build"],
  ])("unwraps %s launchers in tool titles and expanded command details", (_name, command, expected) => {
    const running = state();
    const tool = { id: "posix-shell", title: command, kind: "command", status: "running" as const, command };
    running.activities = [{ kind: "tool", id: tool.id, tool }];

    const card = new CardRenderer().renderTurn(running);
    const panel = collectObjects(card).find((item) =>
      item.tag === "collapsible_panel" && panelTitle(item).includes(expected));
    const details = String(((panel?.elements as Array<{ content?: string }> | undefined)?.[0]?.content) ?? "");

    expect(panelTitle(panel ?? {})).toBe(`⏳ ${expected}`);
    expect(panelTitle(panel ?? {})).not.toMatch(/(?:^|\s)(?:zsh|bash|sh)\b|\/bin\/|\/usr\/bin\/env|\s-l?c\b/i);
    expect(details).toContain(`$ ${expected.replaceAll(" && ", " && \\\n  ")}`);
    expect(details).not.toContain(command);
  });

  test("wraps shell command separators in expanded tool details", () => {
    const running = state();
    const command = "git status --short; git remote -v | Select-String origin && npm test || Write-Output 'failed | keep; together'";
    const tool = { id: "compound", title: command, kind: "command", status: "running" as const, command };
    running.activities = [{ kind: "tool", id: tool.id, tool }];

    const card = new CardRenderer().renderTurn(running);
    const panel = collectObjects(card).find((item) =>
      item.tag === "collapsible_panel" && panelTitle(item).includes("git status"));
    const details = String(((panel?.elements as Array<{ content?: string }> | undefined)?.[0]?.content) ?? "");

    expect(details).toContain([
      "$ git status --short; \\",
      "  git remote -v | \\",
      "  Select-String origin && \\",
      "  npm test || \\",
      "  Write-Output 'failed | keep; together'",
    ].join("\n"));
  });

  test("keeps POSIX shell invocations without a command-string flag intact", () => {
    const running = state();
    const command = "/bin/bash scripts/check.sh";
    const tool = { id: "shell-script", title: command, kind: "command", status: "running" as const, command };
    running.activities = [{ kind: "tool", id: tool.id, tool }];

    const card = new CardRenderer().renderTurn(running);
    const panel = collectObjects(card).find((item) =>
      item.tag === "collapsible_panel" && panelTitle(item).includes(command));
    const details = String(((panel?.elements as Array<{ content?: string }> | undefined)?.[0]?.content) ?? "");

    expect(panelTitle(panel ?? {})).toBe(`⏳ ${command}`);
    expect(details).toContain(`$ ${command}`);
  });

  test("uses the useful web-search action title while keeping full details expandable", () => {
    const running = state();
    const tool = {
      id: "web_1",
      title: "打开网页 · developers.openai.com/codex/app-server",
      kind: "web_search",
      status: "completed" as const,
      command: "open_page https://developers.openai.com/codex/app-server?source=test",
    };
    running.activities = [{ kind: "tool", id: tool.id, tool }];

    const card = new CardRenderer().renderTurn(running);
    const panel = collectObjects(card).find((item) => panelTitle(item).includes("打开网页"));
    const details = String(((panel?.elements as Array<{ content?: string }> | undefined)?.[0]?.content) ?? "");

    expect(panelTitle(panel ?? {})).toBe("✅ 打开网页 · developers.openai.com/codex/app-server");
    expect(details).toContain("$ open_page https://developers.openai.com/codex/app-server?source=test");
  });

  test("renders a view_image preview inside the collapsed tool panel", () => {
    const running = state();
    const imagePath = "D:\\dev\\agent-bot\\.tmp\\preview.png";
    const tool = {
      id: "image_1",
      title: `查看图片 ${imagePath}`,
      kind: "image_view",
      status: "completed" as const,
      command: `view_image ${imagePath}`,
      imagePath,
    };
    running.activities = [{ kind: "tool", id: tool.id, tool }];

    const card = new CardRenderer().renderTurn(running);
    const panel = collectObjects(card).find((item) => panelTitle(item).includes("查看图片"));
    const elements = panel?.elements as Array<Record<string, unknown>> | undefined;

    expect(panel).toMatchObject({ tag: "collapsible_panel", expanded: false });
    expect(elements?.map((element) => element.tag)).toEqual(["markdown", "img"]);
    expect(elements?.[1]).toMatchObject({
      tag: "img",
      img_key: "",
      __acp_local_image_path: imagePath,
      preview: true,
    });
  });

  test("renders a generated image preview inside its tool panel", () => {
    const running = state();
    const imagePath = "D:\\dev\\agent-bot\\.tmp\\generated.png";
    const tool = {
      id: "generated_1",
      title: "生成图片",
      kind: "image_generation",
      status: "completed" as const,
      imagePath,
    };
    running.activities = [{ kind: "tool", id: tool.id, tool }];

    const card = new CardRenderer().renderTurn(running);
    const panel = collectObjects(card).find((item) => panelTitle(item).includes("生成图片"));
    const elements = panel?.elements as Array<Record<string, unknown>> | undefined;

    expect(elements?.[1]).toMatchObject({
      tag: "img",
      __acp_local_image_path: imagePath,
      preview: true,
    });
  });

  test("keeps a stable identity for the trailing file panel as activities are inserted before it", () => {
    const running = state();
    const renderer = new CardRenderer();
    const before = collectObjects(renderer.renderTurn(running)).find((item) => panelTitle(item).startsWith("文件变更"));

    running.activities.push({ kind: "reasoning", id: "reasoning:new", text: "新增进度" });
    const after = collectObjects(renderer.renderTurn(running)).find((item) => panelTitle(item).startsWith("文件变更"));

    expect(before).toMatchObject({ element_id: "turn_files" });
    expect(after).toMatchObject({ element_id: "turn_files" });
  });

  test("shows project files as relative paths and external files as absolute paths", () => {
    const running = state();
    running.projectCwd = "D:\\dev\\agent-bot";
    const files = [
      { path: "D:\\dev\\agent-bot\\src\\index.ts", additions: 1 },
      { path: "src/relative.ts", additions: 2 },
      { path: "..\\shared\\config.ts", deletions: 1 },
      { path: "E:\\external\\other.ts", additions: 3 },
    ];
    const tool = {
      id: "file_change_1",
      title: "更新文件",
      kind: "file_change",
      status: "completed" as const,
      files,
    };
    running.activities = [{ kind: "tool", id: tool.id, tool }];
    running.fileSummary = files;

    const card = new CardRenderer().renderTurn(running);
    const markdownContents = collectObjects(card)
      .filter((item) => item.tag === "markdown")
      .map((item) => String(item.content ?? ""))
      .join("\n");

    expect(markdownContents).toContain("src\\index.ts  +1");
    expect(markdownContents).toContain("src\\relative.ts  +2");
    expect(markdownContents).toContain("D:\\dev\\shared\\config.ts  -1");
    expect(markdownContents).toContain("E:\\external\\other.ts  +3");
    expect(markdownContents).not.toContain("D:\\dev\\agent-bot\\src\\index.ts");
  });

  test("links trailing file summaries to resolved Diff previews without changing labels or counts", () => {
    const running = state();
    running.projectCwd = "D:/dev/agent-bot";
    running.fileSummary = [
      { path: "src/[draft]_file (x) #中文.ts", additions: 5, deletions: 2 },
      { path: "../shared/deleted.ts", additions: 0, deletions: 3 },
      { path: "E:/external/config.json", additions: 1 },
    ];
    const original = structuredClone(running);
    const resolver = vi.fn((filePath: string) => {
      const url = new URL("https://viewer.test/preview/file(test)");
      url.searchParams.set("path", filePath);
      url.searchParams.set("diff", "1");
      return url.toString();
    });
    const renderer = new CardRenderer(resolver);
    for (const card of [renderer.renderTurn(running), renderer.renderTurnDetails(running)]) {
      const panel = collectObjects(card).find((item) => panelTitle(item).startsWith("文件变更"));
      const content = String((panel?.elements as Array<{ content?: string }> | undefined)?.[0]?.content ?? "");
      const { document } = parseHTML(new MarkdownIt().render(content));
      const links = [...document.querySelectorAll("a")];
      expect(links).toHaveLength(3);
      expect(links.map((link) => link.textContent)).toEqual([
        path.win32.join("src", "[draft]_file (x) #中文.ts"),
        path.win32.normalize("D:/dev/shared/deleted.ts"),
        path.win32.normalize("E:/external/config.json"),
      ]);
      for (const [index, link] of links.entries()) {
        const url = new URL(link.getAttribute("href")!);
        expect(url.searchParams.get("diff")).toBe("1");
        expect(url.searchParams.get("path")).toBe(path.win32.resolve(running.projectCwd, running.fileSummary[index]!.path));
      }
      expect(document.querySelector("ul")?.textContent).toContain("+5 -2");
      expect(document.querySelector("ul")?.textContent).toContain("-3");
      expect(panel).toMatchObject({ element_id: "turn_files", expanded: false });
      expect(links[0]?.getAttribute("href")).toContain("/file(test)");
    }
    expect(resolver).toHaveBeenCalledWith(path.win32.resolve(running.projectCwd, running.fileSummary[1]!.path));
    expect(running).toEqual(original);
  });

  test.each([
    { cwd: "D:/dev/agent-bot", file: "src/cli/SelfUpdater.ts", label: "src/cli/SelfUpdater.ts" },
    { cwd: "D:/dev/agent-bot", file: "src/_private/__init__.py", label: "src/_private/__init__.py" },
    { cwd: "D:/dev/agent-bot", file: "C:/Users/Admin/.agent-bot/config.yaml", label: "C:/Users/Admin/.agent-bot/config.yaml" },
    { cwd: "D:/dev/agent-bot", file: "//server/shared_dir/__init__.py", label: "//server/shared_dir/__init__.py" },
    { cwd: undefined, file: "D:/dev/agent-bot/src/index.ts", label: "D:/dev/agent-bot/src/index.ts" },
  ])("preserves single Windows separators in hyperlink labels for $file", ({ cwd, file, label }) => {
    const running = state();
    running.projectCwd = cwd;
    const filePath = path.win32.normalize(file);
    running.fileSummary = [{ path: filePath, additions: 12, deletions: 4 }];
    const target = new URL("https://viewer.test/preview/file");
    target.searchParams.set("path", cwd ? path.win32.resolve(cwd, filePath) : filePath);
    target.searchParams.set("diff", "1");
    const resolver = vi.fn(() => target.toString());
    const renderer = new CardRenderer(resolver);
    for (const card of [renderer.renderTurn(running), renderer.renderTurnDetails(running)]) {
      const panel = collectObjects(card).find((item) => panelTitle(item).startsWith("文件变更"));
      const content = String((panel?.elements as Array<{ content?: string }> | undefined)?.[0]?.content ?? "");
      const rawLabel = content.slice(content.indexOf("[") + 1, content.indexOf("]("));
      const expectedLabel = path.win32.normalize(label);
      expect(rawLabel).toContain("&#92;");
      expect(rawLabel).not.toContain(String.fromCharCode(92));
      expect(parseHTML(`<span>${rawLabel}</span>`).document.querySelector("span")?.textContent).toBe(expectedLabel);
      const { document } = parseHTML(new MarkdownIt().render(content));
      expect(document.querySelector("a")?.textContent).toBe(expectedLabel);
      expect(document.querySelector("a")?.getAttribute("href")).toBe(target.toString());
      expect(document.querySelector("ul")?.textContent).toContain("+12 -4");
      expect(document.querySelector("a")?.querySelector("em, strong, code")).toBeNull();
    }
    expect(resolver).toHaveBeenCalledWith(target.searchParams.get("path"));
  });

  test("uses the host system separator for linked project paths", () => {
    const running = state();
    running.projectCwd = path.resolve("project");
    running.fileSummary = [{ path: "src/cli/file.ts", additions: 1 }];
    const resolver = vi.fn(() => "https://viewer.test/preview/file");
    const renderer = new CardRenderer(resolver);
    for (const card of [renderer.renderTurn(running), renderer.renderTurnDetails(running)]) {
      const panel = collectObjects(card).find((item) => panelTitle(item).startsWith("文件变更"));
      const content = String((panel?.elements as Array<{ content?: string }> | undefined)?.[0]?.content ?? "");
      const { document } = parseHTML(new MarkdownIt().render(content));
      expect(document.querySelector("a")?.textContent).toBe(path.join("src", "cli", "file.ts"));
      if (process.platform !== "win32") expect(content).toContain("[src/cli/file.ts](");
    }
    expect(resolver).toHaveBeenCalledWith(path.resolve(running.projectCwd, "src/cli/file.ts"));
  });

  test("omits zero or missing line counts in linked summaries and tool file details", () => {
    const running = state();
    running.fileSummary = [
      { path: "noop.ts", additions: 0, deletions: 0 },
      { path: "unknown.ts" },
      { path: "added.ts", additions: 5, deletions: 0 },
      { path: "deleted.ts", additions: 0, deletions: 3 },
      { path: "changed.ts", additions: 2, deletions: 1 },
    ];
    const tool = { id: "files", title: "Update files", kind: "file_change", status: "completed" as const,
      files: running.fileSummary };
    running.activities = [{ kind: "tool", id: tool.id, tool }];
    for (const renderer of [new CardRenderer(), new CardRenderer(() => "https://viewer.test/preview/file")]) {
      for (const card of [renderer.renderTurn(running), renderer.renderTurnDetails(running)]) {
        const objects = collectObjects(card);
        const panel = objects.find((item) => panelTitle(item).startsWith("文件变更"));
        const content = String((panel?.elements as Array<{ content?: string }> | undefined)?.[0]?.content ?? "");
        const { document } = parseHTML(new MarkdownIt().render(content));
        expect([...document.querySelectorAll("li")].map((item) => item.textContent)).toEqual([
          "noop.ts", "unknown.ts", "added.ts  +5", "deleted.ts  -3", "changed.ts  +2 -1",
        ]);
        const markdown = objects.filter((item) => item.tag === "markdown").map((item) => String(item.content)).join(" ");
        expect(markdown).not.toContain("+0");
        expect(markdown).not.toContain("-0");
      }
    }
  });

  test("keeps file summary text when the viewer is unavailable or a relative path has no project", () => {
    const running = state();
    expect(new CardRenderer(() => undefined).renderTurn(running)).toEqual(new CardRenderer().renderTurn(running));
    running.projectCwd = undefined;
    running.fileSummary = [{ path: "src/file.ts", additions: 2 }];
    const resolver = vi.fn(() => "https://viewer.test/preview/file");
    expect(new CardRenderer(resolver).renderTurn(running)).toEqual(new CardRenderer().renderTurn(running));
    expect(resolver).not.toHaveBeenCalled();
  });

  test("does not turn non-HTTP file resolver targets into clickable links", () => {
    const running = state();
    running.projectCwd = "D:/dev/agent-bot";
    expect(new CardRenderer(() => "javascript:alert(1)").renderTurn(running)).toEqual(new CardRenderer().renderTurn(running));
  });

  test("preserves the Windows separator before a dot directory in the file summary", () => {
    const running = state();
    running.projectCwd = "D:\\dev\\agent-bot";
    running.fileSummary = [{
      path: "C:\\Users\\Admin\\.agent-bot\\config.yaml",
      additions: 28,
      deletions: 4,
    }];

    const card = new CardRenderer().renderTurn(running);
    const panel = collectObjects(card).find((item) => panelTitle(item).startsWith("文件变更"));
    const content = String((panel?.elements as Array<{ content?: string }> | undefined)?.[0]?.content ?? "");

    expect(new MarkdownIt().render(content)).toContain("C:\\Users\\Admin\\.agent-bot\\config.yaml  +28 -4");
    expect(content).not.toContain("`");
  });

  test("preserves literal file paths in summaries and details", () => {
    const running = state();
    running.projectCwd = "D:\\dev\\agent-bot";
    const paths = [
      "aha\\components\\cua_sandbox\\task-mode-resource\\python-packages\\gac_runtime\\aha_browser_use_speedup\\__init__.py",
      "src\\_private\\_helpers_.py",
      "C:\\Users\\Admin\\.agent-bot\\_cache\\__init__.py",
      "\\\\server\\shared_dir\\__init__.py",
      "notes\\[draft]_notes.md",
      "notes\\`sample`.md",
    ];
    running.fileSummary = paths.map((filePath) => ({ path: filePath, additions: 6, deletions: 2 }));
    const renderer = new CardRenderer();
    for (const card of [renderer.renderTurn(running), renderer.renderTurnDetails(running)]) {
      const panel = collectObjects(card).find((item) => panelTitle(item).startsWith("文件变更"));
      const content = String((panel?.elements as Array<{ content?: string }> | undefined)?.[0]?.content ?? "");
      const rendered = new MarkdownIt().render(content);
      for (const filePath of paths) expect(rendered).toContain(`${filePath}  +6 -2`);
      expect(rendered).not.toMatch(/<(?:em|strong|code|a)(?:\s|>)/u);
      expect(panel).toMatchObject({ tag: "collapsible_panel", element_id: "turn_files", expanded: false });
    }
  });

  test("keeps a stable identity for a tool panel while command output is updated", () => {
    const running = state();
    const renderer = new CardRenderer();
    const command = { id: "command:with/slashes", title: "npm test", kind: "command", status: "running" as const, command: "npm test" };
    running.activities = [{ kind: "tool", id: command.id, tool: command }];
    const before = collectObjects(renderer.renderTurn(running)).find((item) => panelTitle(item).includes("npm test"));

    running.activities = [{ kind: "tool", id: command.id, tool: { ...command, output: "test 1 passed" } }];
    const after = collectObjects(renderer.renderTurn(running)).find((item) => panelTitle(item).includes("npm test"));

    expect(before?.element_id).toMatch(/^turn_tool_[a-f0-9]{16}$/);
    expect(after?.element_id).toBe(before?.element_id);
  });

  test("preserves raw command formatting and both ends of oversized tool results", () => {
    const running = state();
    const command = `Write-Output 'first'\n${"x".repeat(900)}`;
    const output = `RESULT_HEAD\n${"a".repeat(700)}MIDDLE_SENTINEL${"b".repeat(700)}\nRESULT_TAIL`;
    const tool = { id: "long-output", title: "long output", kind: "command", status: "completed" as const, command, output };
    running.activities = [{ kind: "tool", id: tool.id, tool }];

    const card = new CardRenderer().renderTurn(running);
    const panel = collectObjects(card).find((item) => item.tag === "collapsible_panel" && panelTitle(item).includes("long output"));
    const content = String(((panel?.elements as Array<{ content?: string }> | undefined)?.[0]?.content) ?? "");
    const inner = content.slice(4, -4);
    const resultStart = inner.indexOf("\nRESULT_HEAD");
    const renderedCommand = inner.slice(2, resultStart);
    const renderedResult = inner.slice(resultStart + 1);

    expect(renderedCommand).toHaveLength(600);
    expect(renderedCommand).toMatch(/^Write-Output 'first'\n/);
    expect(renderedCommand).toMatch(/\.\.\.$/);
    expect(renderedResult).toHaveLength(900);
    expect(renderedResult).toContain("RESULT_HEAD");
    expect(renderedResult).toContain("RESULT_TAIL");
    expect(renderedResult).toContain("\n...\n");
    expect(renderedResult).not.toContain("MIDDLE_SENTINEL");
    expect(renderedResult.slice(-600)).toBe(output.slice(-600));
  });

  test("collapses carriage-return progress updates into separate latest-status lines", () => {
    const running = state();
    const output = [
      "Cloning into '.'...\r\n",
      "remote: Counting objects: 94% (431234/458759)\r",
      "remote: Counting objects: 95% (435821/458759)\r",
      "remote: Counting objects: 100% (458759/458759), done.\n",
      "remote: Compressing objects: 36% (43662/119295)\r",
      "remote: Compressing objects: 37% (45277/119295)\r",
    ].join("");
    const tool = {
      id: "git-progress",
      title: "git clone",
      kind: "command",
      status: "running" as const,
      command: "git clone repository",
      output,
    };
    running.activities = [{ kind: "tool", id: tool.id, tool }];

    const card = new CardRenderer().renderTurn(running);
    const panel = collectObjects(card).find((item) =>
      item.tag === "collapsible_panel" && panelTitle(item).includes("git clone"));
    const content = String(((panel?.elements as Array<{ content?: string }> | undefined)?.[0]?.content) ?? "");

    expect(content).toContain("Cloning into '.'...\nremote: Counting objects: 100% (458759/458759), done.\nremote: Compressing objects: 37% (45277/119295)");
    expect(content).not.toContain("Counting objects: 94%");
    expect(content).not.toContain("Counting objects: 95%");
    expect(content).not.toContain("Compressing objects: 36%");
    expect(content).not.toContain("\r");
  });

  test("shows the active tool prominently and uses a completed header on completion", () => {
    const running = state();
    running.activeTool = { id: "active", title: "查看仓库", kind: "command", status: "running", command: "rg --files" };
    running.activities.push({ kind: "tool", id: "active", tool: running.activeTool });
    const runningCard = new CardRenderer().renderTurn(running);
    const runningPanel = collectObjects(runningCard).find((item) => panelTitle(item).includes("查看仓库"));
    expect(panelTitle(runningPanel ?? {})).toBe("⏳ 查看仓库");
    expect(runningPanel).toMatchObject({ border: { color: "grey", corner_radius: "5px" } });

    const completed = { ...state(), status: "completed" as const, completedAt: 4_000, durationMs: 3_000 };
    const completedCard = JSON.stringify(new CardRenderer().renderTurn(completed));
    expect(completedCard).toContain("已完成");
    expect(completedCard).not.toContain("turn_cancel");
  });

  test("uses the current status and prompt in every turn card header", () => {
    const completed = {
      ...state(),
      taskTitle: "任务标题不应出现在思考卡片中",
      prompt: "优化飞书交互体验",
      status: "completed" as const,
      completedAt: 4_000,
      durationMs: 3_000,
    };

    const card = new CardRenderer().renderTurn(completed) as {
      header: { title: { content: string } };
    };

    expect(card.header.title).toEqual({
      tag: "plain_text",
      content: "✅ 已完成：优化飞书交互体验",
    });
  });

  test.each([
    ["starting", "⏳ 正在处理"],
    ["running", "⏳ 正在处理"],
    ["tool_running", "⏳ 正在处理"],
    ["waiting_for_approval", "🙋 等待确认"],
    ["completed", "✅ 已完成"],
    ["failed", "❌ 执行失败"],
    ["cancelled", "⏹️ 已停止"],
  ] as const)("prefixes the %s turn title with its reaction emoji", (status, expectedTitle) => {
    const card = new CardRenderer().renderTurn({
      ...state(),
      prompt: undefined,
      taskTitle: undefined,
      status,
    }) as { header: { title: { content: string } } };

    expect(card.header.title.content).toBe(expectedTitle);
  });

  test("limits the prompt part of the turn title to 40 characters with three trailing dots", () => {
    const exact = new CardRenderer().renderTurn({
      ...state(),
      prompt: "问".repeat(40),
    }) as { header: { title: { content: string } } };
    const truncated = new CardRenderer().renderTurn({
      ...state(),
      prompt: `${"问".repeat(40)}🙂`,
    }) as { header: { title: { content: string } } };

    expect(exact.header.title.content).toBe(`⏳ 正在处理：${"问".repeat(40)}`);
    expect(truncated.header.title.content).toBe(`⏳ 正在处理：${"问".repeat(37)}...`);
  });

  test("keeps markup-like prompt text literal in a plain-text turn title", () => {
    const card = new CardRenderer().renderTurn({
      ...state(),
      prompt: "<at id=all></at> :DONE:",
    }) as { header: { title: { tag: string; content: string } } };

    expect(card.header.title).toEqual({
      tag: "plain_text",
      content: "⏳ 正在处理：<at id=all></at> :DONE:",
    });
  });

  test("renders mode confirmation labels and callbacks", () => {
    const waiting = state();
    waiting.status = "waiting_for_approval";
    waiting.activities.push({ kind: "assistant", id: "commentary:plan:p1", text: "## Implementation plan\nRun tests before building." });
    waiting.approval = {
      id: "mode:thr_1:r1", kind: "mode_change", title: "确认方案并开始执行", reason: "Review the plan\n- PowerShell: run tests",
      options: [
        { id: "accept", label: "Approve Plan" }, { id: "decline", label: "Reject" }, { id: "cancel", label: "Cancel Request" },
      ],
    };
    const renderer = new CardRenderer();
    expect(renderer.renderTurn(waiting)).toMatchObject({
      header: { title: { content: expect.stringContaining("等待确认") } },
    });
    for (const card of [renderer.renderTurn(waiting), renderer.renderTurnDetails(waiting)]) {
      const objects = collectObjects(card);
      for (const columns of objects.filter((item) => item.tag === "column_set")) {
        expect(columns).not.toHaveProperty("vertical_spacing");
      }
      for (const option of waiting.approval.options) {
        expect(objects).toContainEqual(expect.objectContaining({
          tag: "button", text: { tag: "plain_text", content: option.label },
          behaviors: [{ type: "callback", value: {
            action: "approval", sessionId: "s1", turnId: "turn_1", requestId: "mode:thr_1:r1", decision: option.id,
          } }],
        }));
      }
      expect(JSON.stringify(card)).toContain("Run tests before building.");
      expect(JSON.stringify(card)).toContain("确认方案并开始执行");
      expect(JSON.stringify(card)).not.toContain("Cancel Task");
      expect(JSON.stringify(card)).not.toContain("Allow Once");
    }
  });

  test("renders approval controls with Card 2.0 callback behaviors", () => {
    const waiting = state();
    waiting.status = "waiting_for_approval";
    waiting.approval = {
      id: "approval_1",
      title: "允许运行命令？",
      command: "npm test",
      options: [
        { id: "accept", label: "允许" },
        { id: "cancel", label: "取消" },
      ],
    };

    const card = new CardRenderer().renderTurn(waiting);
    const objects = collectObjects(card);

    expect(card).toMatchObject({
      schema: "2.0",
      config: { width_mode: "fill" },
      body: { elements: expect.any(Array) },
    });
    expect(objects.some((item) => item.tag === "action")).toBe(false);
    expect(objects).toContainEqual(expect.objectContaining({
      tag: "column_set",
      flex_mode: "flow",
      horizontal_spacing: "8px",
    }));
    for (const columns of objects.filter((item) => item.tag === "column_set")) {
      expect(columns).not.toHaveProperty("vertical_spacing");
    }
    expect(objects).toContainEqual(expect.objectContaining({
      tag: "button",
      text: { tag: "plain_text", content: "Allow Once" },
      type: "primary",
      behaviors: [{
        type: "callback",
        value: {
          action: "approval",
          sessionId: "s1",
          turnId: "turn_1",
          requestId: "approval_1",
          decision: "accept",
        },
      }],
    }));
    expect(objects).toContainEqual(expect.objectContaining({
      tag: "button",
      text: { tag: "plain_text", content: "Cancel Task" },
      type: "danger",
    }));
  });

  test("keeps command approvals compact without changing decisions", () => {
    const command = '"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command "Get-Content -LiteralPath aha/components/bua/AGENTS.md | Select-Object -First 115; ' + 'Get-ChildItem -LiteralPath aha/components/bua/skills -Recurse; '.repeat(12) + 'Write-Output END"';
    const waiting = state();
    waiting.status = "waiting_for_approval";
    waiting.approval = {
      id: "approval_1", title: command, command,
      reason: "是否允许继续只读检查当前开发约定，以便做最小范围删除？",
      options: [
        { id: "accept", label: "允许" }, { id: "acceptForSession", label: "本次会话允许" },
        { id: "decline", label: "拒绝" }, { id: "cancel", label: "取消" },
      ],
    };
    const original = structuredClone(waiting.approval);
    const renderer = new CardRenderer();
    let elementId: unknown;
    for (const card of [renderer.renderTurn(waiting), renderer.renderTurnDetails(waiting)]) {
      const objects = collectObjects(card);
      const texts = objects.filter((item) => item.tag === "markdown").map((item) => item.content);
      const panel = objects.find((item) => String(item.element_id).startsWith("approval_"))!;
      expect(texts).toContain("**命令执行确认**");
      expect(texts).not.toContain("**" + command + "**");
      expect(texts.indexOf(waiting.approval.reason)).toBeLessThan(texts.indexOf("\x60\x60\x60\n" + command + "\n\x60\x60\x60"));
      expect(texts).toContain("\x60\x60\x60\n" + command + "\n\x60\x60\x60");
      expect(panel).toMatchObject({ expanded: false, border: { color: "grey" } });
      expect(panelTitle(panel)).toMatch(/^查看命令 · Get-Content/);
      expect(panelTitle(panel).length).toBeLessThanOrEqual(72);
      expect(panel.element_id).toMatch(/^approval_[a-f0-9]{11}$/);
      if (elementId) expect(panel.element_id).toBe(elementId);
      elementId = panel.element_id;
      expect(collectObjects(panel).filter((item) => item.tag === "button")).toHaveLength(0);
      expect(objects.filter((item) => item.tag === "button")).toEqual(waiting.approval.options.map((option, index) => expect.objectContaining({
        text: { tag: "plain_text", content: ["Allow Once", "Allow for Session", "Deny", "Cancel Task"][index] },
        type: ["primary", "primary", "default", "danger"][index],
        behaviors: [{ type: "callback", value: {
          action: "approval", sessionId: "s1", turnId: "turn_1", requestId: "approval_1", decision: option.id,
        } }],
      })));
    }
    expect(waiting.approval).toEqual(original);
    waiting.approval = { ...original, id: "approval_2" };
    const next = collectObjects(renderer.renderTurn(waiting)).find((item) => String(item.element_id).startsWith("approval_"));
    expect(next?.element_id).not.toBe(elementId);
  });

  test("shows a distinct approval title as a fallback reason, without duplicating a command", () => {
    const waiting = state();
    waiting.approval = { id: "a", title: "Allow read-only inspection?", command: "git status", options: [] };
    const render = () => collectObjects(new CardRenderer().renderTurn(waiting))
      .filter((item) => item.tag === "markdown").map((item) => item.content);
    expect(render()).toContain("Allow read-only inspection?");
    waiting.approval.title = "git status";
    expect(render()).not.toContain("git status");
    waiting.approval.reason = "git status";
    expect(render()).not.toContain("git status");
    waiting.approval.title = "File change approval";
    waiting.approval.command = undefined;
    waiting.approval.reason = "**Review the diff**";
    expect(render()).toContain("**File change approval**\n**Review the diff**");
  });

  test("escapes approval reasons as text while preserving command quotes, paths and Unicode", () => {
    const waiting = state();
    const reason = '<at id=all></at> **check** C:\\dir\\_name \x60code\x60 [click](https://example.test) 👋';
    const command = 'Write-Output "<script>👋</script>"; Get-Content C:\\dir\\_name';
    waiting.approval = { id: "a", title: command, command, reason, options: [] };
    const texts = collectObjects(new CardRenderer().renderTurn(waiting)).filter((item) => item.tag === "markdown").map((item) => String(item.content));
    const html = new MarkdownIt({ html: true }).render(texts.find((text) => text.includes("&lt;at"))!);
    expect(html).not.toMatch(/<(?:at|strong|a|code)[ >]/);
    expect(html).toContain("**check**");
    expect(html).toContain("C:\\dir\\_name");
    expect(texts).toContain("\x60\x60\x60\n" + command + "\n\x60\x60\x60");
  });

  test("bounds verbose approvals and warns before showing truncated commands", () => {
    const waiting = state();
    waiting.status = "waiting_for_approval";
    waiting.plan = [];
    waiting.fileSummary = [];
    waiting.activities = Array.from({ length: 100 }, (_, index) => ({
      kind: "tool" as const, id: "tool:" + index,
      tool: { ...waiting.completedTools[0]!, id: "tool:" + index, output: "输出结果👋".repeat(300) },
    }));
    waiting.approval = {
      id: "a", title: "long command", command: 'Write-Output "' + '中文👋\\"\n'.repeat(2_000) + 'COMMAND_END"',
      reason: '<>&*_[\\\x60👋'.repeat(1_000) + "REASON_END", options: [
        { id: "accept", label: "Allow" }, { id: "acceptForSession", label: "Allow for session" },
        { id: "decline", label: "Deny" }, { id: "cancel", label: "Cancel" },
      ],
    };
    const renderer = new CardRenderer();
    const card = renderer.renderTurn(waiting);
    const serialized = JSON.stringify(card);
    expect(serialized).toContain("请在 Preview 中查看完整命令后再授权");
    expect(serialized).toContain("说明较长");
    expect(serialized).not.toContain("COMMAND_END");
    expect(serialized).not.toContain("REASON_END");
    const objects = collectObjects(card);
    const panel = objects.find((item) => String(item.element_id).startsWith("approval_"));
    const code = collectObjects(panel).find((item) => item.tag === "markdown")?.content;
    expect(String(code)).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/u);
    const withoutApproval = JSON.stringify(renderer.renderTurn({ ...waiting, approval: undefined }));
    expect(Buffer.byteLength(serialized, "utf8") - Buffer.byteLength(withoutApproval, "utf8")).toBeLessThan(5_500);
    expect(Buffer.byteLength(serialized, "utf8")).toBeLessThanOrEqual(30 * 1024);
    expect(objects.filter((item) => typeof item.tag === "string").length).toBeLessThanOrEqual(200);
  });

  test("renders a useful Card 2.0 placeholder before the first progress event", () => {
    const starting = state();
    starting.status = "starting";
    starting.progressText = undefined;
    starting.activeTool = undefined;
    starting.plan = [];
    starting.activities = [];
    starting.completedTools = [];
    starting.failedTools = [];
    starting.fileSummary = [];

    const card = new CardRenderer().renderTurn(starting) as {
      schema: string;
      body: { elements: Array<{ tag: string; content: string }> };
    };

    expect(card.schema).toBe("2.0");
    expect(card.body.elements[0]).toEqual({ tag: "markdown", content: "正在连接 Codex…" });
    expect(JSON.stringify(card.body.elements.at(-1))).toContain("<font color='grey'>52s</font>");
  });

  test("uses the current Agent label in empty progress states", () => {
    const starting = state();
    starting.agentLabel = "TraeX";
    starting.status = "starting";
    starting.progressText = undefined;
    starting.activeTool = undefined;
    starting.plan = [];
    starting.activities = [];
    starting.completedTools = [];
    starting.failedTools = [];
    starting.fileSummary = [];

    const card = new CardRenderer().renderTurn(starting) as {
      body: { elements: Array<{ tag: string; content: string }> };
    };

    expect(card.body.elements[0]).toEqual({ tag: "markdown", content: "正在连接 TraeX…" });
    expect(JSON.stringify(card.body.elements.at(-1))).toContain("<font color='grey'>52s</font>");

    starting.status = "running";
    const waitingCard = new CardRenderer().renderTurn(starting) as {
      body: { elements: Array<{ tag: string; content: string }> };
    };
    expect(waitingCard.body.elements[0]).toEqual({ tag: "markdown", content: "正在等待 TraeX 返回进度…" });
  });

  test.each(["Codex", "TraeX", "ACP Agent"])("shows %s execution settings only in the subtitle while connecting or waiting", (agentLabel) => {
    const waiting: TurnViewState = { ...state(), agentLabel, modelProvider: "custom-provider", model: "selected-model",
      reasoningEffort: "xhigh", progressText: undefined, activeTool: undefined, plan: [], activities: [],
      completedTools: [], failedTools: [], fileSummary: [] };
    for (const status of ["starting", "running", "tool_running"] as const) {
      const card = new CardRenderer().renderTurn({ ...waiting, status }) as { body: { elements: unknown[] } };
      expect(card).toMatchObject({ header: { subtitle: { tag: "plain_text", content: expect.stringMatching(/ · selected-model · xhigh$/u) } } });
      expect(card.body.elements[0]).toEqual({
        tag: "markdown", content: status === "starting" ? `正在连接 ${agentLabel}…` : `正在等待 ${agentLabel} 返回进度…`,
      });
      expect(JSON.stringify(card.body)).not.toMatch(/Model:|selected-model|xhigh/u);
      expect(JSON.stringify(card)).not.toContain("custom-provider");
    }
  });

  test.each([
    ["selected-model", "  xhigh  ", " · selected-model · xhigh"],
    ["  custom/selected\nmodel  ", undefined, " · custom/selected model"],
    ["  ", "low", " · low"],
    [undefined, undefined, ""],
  ])("appends model %s and effort %s after all existing subtitle content", (model, reasoningEffort, suffix) => {
    const renderer = new CardRenderer();
    for (const status of ["running", "completed", "failed"] as const) {
      const current = { ...state(), status, durationMs: 52_000, totalTokens: 12_345, model, reasoningEffort };
      const card = renderer.renderTurn(current);
      expect(card).toMatchObject({ header: { subtitle: {
        tag: "plain_text", content: `耗时 52s · 12.3K tokens · 2 个工具 · 1 个文件${suffix}`,
      } } });
    }
  });

  test("renders commentary assistant text as plain Markdown and keeps final-answer text out of progress cards", () => {
    const generating = state();
    generating.progressText = undefined;
    generating.activeTool = undefined;
    generating.plan = [];
    generating.activities = [{
      kind: "reasoning",
      id: "commentary:1",
      text: "正在组织回答",
    }];
    generating.completedTools = [];
    generating.failedTools = [];
    generating.fileSummary = [];
    generating.assistantText = "正在组织回答正文";

    const runningCard = new CardRenderer().renderTurn(generating) as {
      body: { elements: Array<Record<string, unknown>> };
    };
    expect(runningCard.body.elements[0]).toEqual({
      tag: "markdown",
      content: "正在组织回答",
    });
    expect(JSON.stringify(runningCard.body.elements)).toContain('"action":"turn_cancel"');

    generating.status = "completed";
    const completedCard = new CardRenderer().renderTurn(generating) as {
      body: { elements: Array<Record<string, unknown>> };
    };
    expect(completedCard.body.elements[0]).toEqual({
      tag: "markdown",
      content: "正在组织回答",
    });
    expect(JSON.stringify(completedCard.body.elements)).toContain('"action":"turn_reset"');
    expect(JSON.stringify(completedCard.body.elements)).not.toContain("正在组织回答正文");

    const detailsCard = new CardRenderer().renderTurnDetails(generating) as {
      body: { elements: Array<Record<string, unknown>> };
    };
    expect(detailsCard.body.elements).toEqual([
      { tag: "markdown", content: "Turn: `turn_1`" },
      { tag: "markdown", content: "**Prompt**\n检查卡片渲染" },
      { tag: "markdown", content: "正在组织回答" },
      { tag: "hr" },
      { tag: "markdown", content: "**回答**\n正在组织回答正文" },
    ]);
  });

  test("renders reasoning lines without Markdown bold styling", () => {
    const running = state();
    running.activities = [{
      kind: "reasoning",
      id: "reasoning:bold:0",
      text: "**规划实现步骤**\n继续 __检查测试__",
    }];

    const card = new CardRenderer().renderTurn(running);
    const reasoning = collectObjects(card).find(
      (item) => item.tag === "markdown" && String(item.content).startsWith("> 💭"),
    );

    expect(reasoning).toEqual({
      tag: "markdown",
      content: "> 💭 规划实现步骤\n> 继续 检查测试",
    });
    expect(String(reasoning?.content)).not.toContain("**");
    expect(String(reasoning?.content)).not.toContain("__");
  });

  test("keeps the latest reasoning per commentary-delimited execution group", () => {
    const running = state();
    running.plan = [];
    running.fileSummary = [];
    const tool = { ...running.completedTools[0]!, id: "boundary-tool", title: "Boundary tool" };
    running.activities = [
      { kind: "reasoning", id: "reasoning:1", text: "第一段思考" },
      { kind: "reasoning", id: "reasoning:2", text: "第二段思考" },
      { kind: "tool", id: tool.id, tool },
      { kind: "reasoning", id: "reasoning:3", text: "第三段思考" },
      { kind: "reasoning", id: "reasoning:4", text: "第四段思考" },
      { kind: "assistant", id: "commentary:1", text: "Assistant text" },
      { kind: "reasoning", id: "reasoning:5", text: "第五段思考" },
    ];

    const renderer = new CardRenderer();
    const card = renderer.renderTurn(running);
    const reasoning = collectObjects(card)
      .filter((item) => item.tag === "markdown" && String(item.content).startsWith("> 💭"))
      .map((item) => String(item.content));

    expect(reasoning).toEqual([
      "> 💭 第五段思考",
    ]);
    const serialized = JSON.stringify(card);
    for (const text of ["第一段思考", "第二段思考", "第三段思考"]) expect(serialized).not.toContain(text);
    expect(serialized.indexOf("第四段思考")).toBeLessThan(serialized.indexOf("Boundary tool"));
    expect(serialized.indexOf("Boundary tool")).toBeLessThan(serialized.indexOf("Assistant text"));
    expect(serialized.indexOf("第四段思考")).toBeLessThan(serialized.indexOf("Assistant text"));
    expect(serialized.indexOf("Assistant text")).toBeLessThan(serialized.indexOf("第五段思考"));

    const history = renderer.renderActivityHistory(running, 0);
    const historyReasoning = collectObjects(history)
      .filter((item) => item.tag === "markdown" && String(item.content).startsWith("> 💭"));
    expect(historyReasoning).toHaveLength(1);
    expect(JSON.stringify(history)).toContain("第四段思考 · 1 个工具");
  });

  test("renders steer messages inline and preserves their activity order", () => {
    const running = state();
    running.plan = [];
    running.fileSummary = [];
    running.activities = [
      { kind: "reasoning", id: "reasoning:1", text: "先检查代码" },
      { kind: "user", id: "steer:m1", text: "同时补充测试\n并检查结果" },
      { kind: "reasoning", id: "reasoning:2", text: "继续处理" },
    ];

    const renderer = new CardRenderer();
    const card = renderer.renderTurn(running);
    const serialized = JSON.stringify(card);
    expect(collectObjects(card)).toContainEqual({
      tag: "markdown",
      content: "**🙋 同时补充测试**\n**并检查结果**",
    });
    expect(serialized).not.toContain("用户追加");
    expect(serialized).not.toContain("先检查代码");
    expect(serialized.indexOf("同时补充测试")).toBeLessThan(serialized.indexOf("继续处理"));

    const history = renderer.renderActivityHistory(running, 0);
    expect(collectObjects(history)).toContainEqual({
      tag: "markdown",
      content: "**🙋 同时补充测试**\n**并检查结果**",
    });
  });

  test("shows an ellipsis before retained activities when older history was discarded", () => {
    const running = state();
    running.plan = [];
    running.activitiesTruncated = true;
    running.activities = [{ kind: "reasoning", id: "reasoning:recent", text: "最近的思考" }];

    const card = new CardRenderer().renderTurn(running) as {
      body: { elements: Array<Record<string, unknown>> };
    };

    expect(card.body.elements.slice(0, 2)).toEqual([
      { tag: "markdown", content: "…" },
      { tag: "markdown", content: "> 💭 最近的思考" },
    ]);
  });

  test("does not split short commentaries at the retired fixed activity count", () => {
    const running = state();
    running.plan = [];
    running.fileSummary = [];
    running.activities = Array.from({ length: 45 }, (_value, index) => ({
      kind: "assistant" as const, id: `commentary:${index}`, text: `[Activity-${index}]`,
    }));
    const renderer = new CardRenderer();
    for (const card of [renderer.renderTurn(running), renderer.renderTurnDetails(running)]) {
      const serialized = JSON.stringify(card);
      for (let index = 0; index < 45; index++) expect(serialized).toContain(`[Activity-${index}]`);
      expect(serialized).not.toContain("查看历史思考");
      expect(Buffer.byteLength(serialized, "utf8")).toBeLessThan(30 * 1024);
    }
  });

  test("navigates grouped history pages and clamps out-of-range page requests", () => {
    const running = state();
    running.activities = Array.from({ length: 81 }, (_value, index) => ({
      kind: "assistant" as const, id: `commentary:${index}`,
      text: `[Activity-${index}] ${"x".repeat(800)}`,
    }));
    const renderer = new CardRenderer();
    const live = renderer.renderTurn(running);
    const historyAction = collectObjects(live).find((item) => item.action === "activity_history")!;
    expect(historyAction).toBeDefined();
    const lastPageIndex = Number(historyAction.page);
    expect(lastPageIndex).toBeGreaterThan(0);
    const first = renderer.renderActivityHistory(running, 0);
    const last = renderer.renderActivityHistory(running, lastPageIndex);
    expect(renderer.renderActivityHistory(running, -1)).toEqual(first);
    expect(renderer.renderActivityHistory(running, Number.MAX_SAFE_INTEGER)).toEqual(last);
    const actions = (card: unknown) => collectObjects(card).filter((item) => item.action === "activity_history").map((item) => item.page);
    expect(actions(first)).toEqual(["latest", "1"]);
    expect(actions(last)).toEqual(["latest", String(lastPageIndex - 1)]);
    expect(JSON.stringify(first)).toContain(`思考活动历史 · 1/${lastPageIndex + 2}`);
    const pages = Array.from({ length: lastPageIndex + 1 }, (_, page) => renderer.renderActivityHistory(running, page));
    const serialized = JSON.stringify([live, ...pages]);
    for (let index = 0; index < 81; index++) expect(serialized).toContain(`[Activity-${index}]`);
    for (const page of pages) {
      expect(Buffer.byteLength(JSON.stringify(page), "utf8")).toBeLessThan(30 * 1024);
      expect(collectObjects(page).filter((item) => typeof item.tag === "string").length).toBeLessThan(200);
    }
  });

  test("renders task actions as colored callback links below the body", () => {
    const card = new CardRenderer().renderTaskListCard("Codex 任务", "任务", [{
      lines: ["**Task**", "就绪"],
      actions: [
        {
          text: "Switch",
          value: { action: "session_switch", sessionId: "thr_1" },
        },
        {
          text: "Status",
          value: { action: "session_status", sessionId: "thr_1" },
        },
      ],
    }], ["说明"]);
    const objects = collectObjects(card);
    const links = objects.filter((item) => item.tag === "interactive_container");

    expect(links).toContainEqual(expect.objectContaining({
      margin: "0px",
      padding: "0px",
      has_border: false,
      elements: [{
        tag: "markdown",
        content: "<font color='blue'>Switch</font>",
      }],
      behaviors: [{
        type: "callback",
        value: { action: "session_switch", sessionId: "thr_1" },
      }],
    }));
    expect(links).toContainEqual(expect.objectContaining({
      elements: [{
        tag: "markdown",
        content: "<font color='blue'>Status</font>",
      }],
      behaviors: [{
        type: "callback",
        value: { action: "session_status", sessionId: "thr_1" },
      }],
    }));
    expect(card).toMatchObject({
      schema: "2.0",
      config: { width_mode: "fill" },
      body: { elements: expect.any(Array) },
    });
    expect(objects).toContainEqual(expect.objectContaining({
      tag: "column_set",
      flex_mode: "flow",
      horizontal_spacing: "8px",
      margin: "2px 0 0 0",
    }));
    expect(objects.filter((item) => item.tag === "column")).toHaveLength(2);
    expect(objects.filter((item) => item.tag === "column")).toEqual(expect.arrayContaining([expect.objectContaining({
      tag: "column",
      width: "auto",
    })]));

    const bodyElements = (card as { body: { elements: Array<Record<string, unknown>> } }).body.elements;
    const taskBodyIndex = bodyElements.findIndex((item) => item.tag === "markdown" && item.content === "**Task**\n就绪");
    const actionRowIndex = bodyElements.findIndex((item) => item.tag === "column_set");
    expect(actionRowIndex).toBe(taskBodyIndex + 1);
  });

  test("renders compact clickable directory rows without per-directory creation actions", () => {
    const card = new CardRenderer().renderDirectoryBrowserCard({
      directory: "D:\\dev\\agent-bot",
      entries: [
        {
          name: "..",
          kind: "directory",
          openAction: {
            text: "..",
            value: { action: "directory_open", directory: "D:\\dev" },
          },
        },
        {
          name: "src",
          kind: "directory",
          openAction: {
            text: "src",
            value: { action: "directory_open", directory: "D:\\dev\\agent-bot\\src" },
          },
        },
        {
          name: "Windows (C:)",
          kind: "drive",
          openAction: {
            text: "Windows (C:)",
            value: { action: "directory_open", directory: "C:\\" },
          },
        },
        {
          name: "README.md",
          kind: "file",
          openAction: {
            text: "README.md",
            value: { action: "directory_send_file", filePath: "D:\\dev\\agent-bot\\README.md" },
          },
        },
        {
          name: "logo.png",
          kind: "image",
          openAction: {
            text: "logo.png",
            value: { action: "directory_send_file", filePath: "D:\\dev\\agent-bot\\logo.png" },
          },
        },
        {
          name: "agentbot.exe",
          kind: "binary",
          openAction: {
            text: "agentbot.exe",
            value: { action: "directory_send_file", filePath: "D:\\dev\\agent-bot\\agentbot.exe" },
          },
        },
      ],
      currentActions: [
        { text: "NewFolder", value: { action: "directory_new_folder_prompt", directory: "D:\\dev\\agent-bot" } },
        { text: "NewTask", value: { action: "directory_new", directory: "D:\\dev\\agent-bot" } },
        { text: "NewGroupTask", value: { action: "directory_new_group", directory: "D:\\dev\\agent-bot" } },
      ],
      navigationActions: [],
      footerLines: ["第 1/1 页 · 1 个目录 · 1 个文件"],
    });
    const objects = collectObjects(card);
    const directoryRow = objects.find((item) =>
      item.tag === "column_set"
      && item.flex_mode === "none"
      && JSON.stringify(item).includes("📁 src"));
    const fileRow = objects.find((item) =>
      item.tag === "column_set"
      && item.flex_mode === "none"
      && JSON.stringify(item).includes("📄 README.md"));
    const creationRow = objects.find((item) =>
      item.tag === "column_set"
      && JSON.stringify(item).includes("NewFolder")
      && JSON.stringify(item).includes("NewGroupTask"));

    expect(card).toMatchObject({ header: { title: { content: "文件浏览" } } });
    expect(card).toMatchObject({ body: { vertical_spacing: "2px" } });
    expect(JSON.stringify(card)).toContain("**当前目录**：`D:\\\\dev\\\\agent-bot`");
    expect(JSON.stringify(card)).toContain("📁 ..");
    expect(JSON.stringify(card)).not.toContain("Parent");
    expect(directoryRow).toMatchObject({
      margin: "0px",
      columns: [expect.objectContaining({ width: "weighted" })],
    });
    expect(JSON.stringify(directoryRow)).toContain('"action":"directory_open"');
    expect(JSON.stringify(directoryRow)).not.toContain('"action":"directory_new"');
    expect(JSON.stringify(directoryRow)).not.toContain('"action":"directory_new_group"');
    expect(fileRow).toMatchObject({ columns: [expect.objectContaining({ width: "weighted" })] });
    expect(JSON.stringify(fileRow)).toContain('"action":"directory_send_file"');
    expect(JSON.stringify(card)).toContain("🖼️ logo.png");
    expect(JSON.stringify(card)).toContain("📦 agentbot.exe");
    expect(JSON.stringify(card)).toContain("💽 Windows (C:)");
    expect(JSON.stringify(card)).toContain("NewFolder");
    expect(JSON.stringify(card)).toContain("NewTask");
    expect(JSON.stringify(card)).toContain("NewGroupTask");
    expect(JSON.stringify(card)).toContain('"action":"directory_new_folder_prompt"');
    expect(creationRow).toMatchObject({
      columns: [
        expect.any(Object),
        { elements: [{ content: "<font color='grey'>·</font>" }] },
        expect.any(Object),
        { elements: [{ content: "<font color='grey'>·</font>" }] },
        expect.any(Object),
      ],
    });
    const browserRows = (card as { body: { elements: Array<Record<string, unknown>> } }).body.elements.filter((item) =>
      item.tag === "column_set"
      && item.flex_mode === "none"
      && item.horizontal_spacing === "12px"
      && item.margin === "0px");
    expect(browserRows).toHaveLength(16);
    expect(browserRows.at(-1)).toMatchObject({
      columns: [{ elements: [{ tag: "markdown", content: "\u00a0" }] }],
    });
  });

  test("renders a required new-folder form with English actions", () => {
    const card = new CardRenderer().renderDirectoryNewFolderCard({
      directory: "C:\\Users\\Admin\\work",
      displayDirectory: "~\\work",
      contextKey: "chat_id:c1",
      page: 2,
    });
    const objects = collectObjects(card);
    const input = objects.find((item) => item.tag === "input");
    const create = objects.find((item) => item.tag === "button" && item.action_type === "form_submit");

    expect(card).toMatchObject({
      config: { width_mode: "compact" },
      header: { title: { content: "新建目录" } },
    });
    expect(JSON.stringify(card)).toContain("`~\\\\work`");
    expect(input).toMatchObject({ name: "folderName", required: true, max_length: 255 });
    expect(create).toMatchObject({
      text: { content: "Create" },
      value: {
        action: "directory_new_folder_submit",
        directory: "C:\\Users\\Admin\\work",
        contextKey: "chat_id:c1",
        page: "2",
      },
    });
    expect(JSON.stringify(card)).toContain("Back");
    expect(JSON.stringify(card)).toContain('"action":"directory_new_folder_cancel"');
  });

  test("renders status Preview as a separated blue URL action after Stop", () => {
    const url = "https://viewer.example/turn-preview/signed?turn=turn_1";
    const card = new CardRenderer().renderSectionsCard("Agent 状态", [{ lines: ["执行中"] }], [
      { text: "Refresh", value: { action: "session_status_refresh" } },
      { text: "Stop", type: "danger", value: { action: "session_stop" } },
      { text: "Preview", value: {}, url },
    ]);
    const actions = collectObjects(card).filter((item) => item.tag === "interactive_container");
    expect(actions).toHaveLength(3);
    expect(actions[2]).toMatchObject({ has_border: false,
      elements: [{ tag: "markdown", content: "<font color='blue'>Preview</font>" }],
      behaviors: [{ type: "open_url", default_url: url }],
    });
    expect(collectObjects(card)).toContainEqual(expect.objectContaining({
      tag: "column_set", horizontal_spacing: "8px", columns: expect.any(Array),
    }));
  });

  test("renders status card actions as callback links after the sections", () => {
    const card = new CardRenderer().renderSectionsCard("Codex 状态", [
      {
        title: "指定任务",
        lines: ["空闲"],
      },
      {
        title: "执行详情",
        lines: ["最近步骤"],
        collapsible: true,
        elementId: "status_execution_details",
      },
    ], [{
      text: "Switch",
      value: { action: "session_switch", sessionId: "thr_1", cardView: "status" },
    }]);
    const bodyElements = (card as { body: { elements: Array<Record<string, unknown>> } }).body.elements;

    expect(collectObjects(card)).toContainEqual(expect.objectContaining({
      tag: "collapsible_panel",
      element_id: "status_execution_details",
      expanded: false,
      header: expect.objectContaining({
        title: { tag: "plain_text", content: "执行详情" },
      }),
    }));
    expect(bodyElements.at(-1)).toMatchObject({
      tag: "column_set",
      columns: [expect.objectContaining({
        elements: [expect.objectContaining({
          tag: "interactive_container",
          elements: [{ tag: "markdown", content: "<font color='blue'>Switch</font>" }],
          behaviors: [{
            type: "callback",
            value: { action: "session_switch", sessionId: "thr_1", cardView: "status" },
          }],
        })],
      })],
    });
    expect(bodyElements.at(-2)).toEqual({ tag: "hr" });
  });

  test("preloads all six bordered help panels within Feishu limits and keeps topic shortcuts", () => {
    const renderer = new CardRenderer();
    const contextKey = `chat_id:oc_${"a".repeat(32)}:thread_id:omt_${"b".repeat(32)}`;
    const cards = HELP_CARDS.map(card => renderer.renderHelpCard(contextKey, card));
    expect(cards).toHaveLength(2);
    const commands = (value: unknown) => collectObjects(value)
      .filter(item => item.action === "help_command").map(item => item.command);
    const panels = cards.flatMap((card, index) => {
      const serialized = JSON.stringify(card);
      expect(Buffer.byteLength(serialized)).toBeLessThanOrEqual(30 * 1024);
      expect(serialized.match(/"tag":"/g)!.length).toBeLessThanOrEqual(200);
      for (const action of collectObjects(card).filter(item => item.action)) {
        expect(action).toMatchObject({ action: "help_command", contextKey });
      }
      const { elements } = card.body as { elements: Record<string, unknown>[] };
      expect(commands(elements.filter(item => item.tag !== "collapsible_panel"))).toEqual(index === 0 ? [
        "/workspace", "/new", "/sessions", "/turns", "/model", "/schedule", "/status",
      ] : []);
      return elements.filter(item => item.tag === "collapsible_panel");
    });
    expect(panels).toMatchObject([
      "任务管理 · 8", "分支与克隆 · 4", "文件与工作台 · 3",
      "执行与定时 · 6", "模型与 Agent · 5", "系统与群管理 · 7",
    ].map((content, index) => ({
      expanded: index === 0,
      border: { color: "grey", corner_radius: "5px" },
      header: { title: { content } },
    })));
    expect(panels.map(commands)).toEqual([
      ["/new", "/newgroup", "/sessions", "/switch", "/status", "/turns", "/archive"],
      ["/fork", "/forkgroup", "/clone", "/clonegroup"],
      ["/workspace", "/dir"],
      ["/stop", "/schedule", "/goal"],
      ["/agent", "/provider", "/model", "/thinking", "/permissions"],
      ["/settings", "/restart", "/update", "/release", "/mute", "/dismiss", "/help"],
    ]);
    const tasks = JSON.stringify(panels[0]);
    expect(tasks).toContain("**/title**");
    expect(tasks).toContain("&#60;新标题&#62;");
    expect(tasks).toContain("[任务序号或任务 ID]");
    expect(tasks).toContain("--nodir 不关联项目");
    const execution = JSON.stringify(panels[3]);
    expect(execution).toContain("--cron");
    expect(execution).toContain("history");
    expect(execution).toContain("/goal edit");
  });

  test("help covers every command and its examples parse without executing them", () => {
    const router = new CommandRouter();
    const commands = HELP_CARDS.flatMap(card => card.sections).flatMap(section => section.commands);
    expect(commands.map(item => item.command).sort()).toEqual(["!", ...COMMAND_NAMES.map(name => "/" + name)].sort());
    for (const item of commands) {
      if (item.requiresArgument) expect(() => router.parse(item.command)).toThrow();
      else expect(() => router.parse(item.command)).not.toThrow();
      if (item.usage) {
        expect(item.example).toBeTruthy();
        expect(router.parse(item.example!).type).not.toBe("prompt");
      }
    }
  });

  test("renders destructive task actions as red callback links", () => {
    const card = new CardRenderer().renderTaskListCard("Codex 任务", "任务", [{
      lines: ["**Task**"],
      actions: [{
        text: "Stop",
        type: "danger",
        value: { action: "session_stop", sessionId: "thr_1" },
      }],
    }], []);

    expect(collectObjects(card)).toContainEqual(expect.objectContaining({
      tag: "interactive_container",
      elements: [{
        tag: "markdown",
        content: "<font color='red'>Stop</font>",
      }],
      behaviors: [{
        type: "callback",
        value: { action: "session_stop", sessionId: "thr_1" },
      }],
    }));
  });

  test("allows the current task to render without an action control", () => {
    const card = new CardRenderer().renderTaskListCard("Codex 任务", "任务", [{
      lines: ["✅ **Current task**", "执行中"],
    }], []);

    expect(collectObjects(card).some((item) => item.tag === "button" || item.tag === "interactive_container")).toBe(false);
  });

  test("renders compact Previous and Next actions for task pagination", () => {
    const card = new CardRenderer().renderTaskListCard("Codex 任务", "任务", [], [
      "第 2 页",
      "",
      "> **Next** 查看下一页。",
    ], [
      { text: "Previous", value: { action: "session_page", page: "0" } },
      { text: "Next", value: { action: "session_page", page: "2" } },
    ]);
    const serialized = JSON.stringify(card);
    const bodyElements = (card as { body: { elements: Array<Record<string, unknown>> } }).body.elements;
    const paginationIndex = bodyElements.findIndex((item) => JSON.stringify(item).includes('"action":"session_page"'));
    const footerIndex = bodyElements.findIndex((item) => item.tag === "markdown" && item.content === [
      "第 2 页",
      "",
      "> **Next** 查看下一页。",
    ].join("\n"));

    expect(serialized).toContain("<font color='blue'>Previous</font>");
    expect(serialized).toContain('"action":"session_page","page":"0"');
    expect(serialized).toContain("<font color='blue'>Next</font>");
    expect(serialized).toContain('"action":"session_page","page":"2"');
    expect(serialized).not.toContain('"tag":"button"');
    expect(paginationIndex).toBeGreaterThan(-1);
    expect(footerIndex).toBeGreaterThan(paginationIndex);
    expect(bodyElements.at(-1)).toMatchObject({
      tag: "markdown",
      content: "第 2 页\n\n> **Next** 查看下一页。",
    });
  });

  test("labels read-only task Turns without suggesting Reset of the current task", () => {
    const card = new CardRenderer().renderResetHistoryCard({
      taskTitle: "Other <task>", readOnly: true, entries: [], footerLines: [], pageActions: [],
    });
    const text = JSON.stringify(card);
    expect(text).toContain("Other &lt;task&gt;");
    expect(text).toContain("仅查看此任务");
    expect(text).toContain("此任务还没有可显示的 turn");
    expect(text).not.toContain("Reset 会将当前任务");
  });

  test("renders project-grouped sessions as compact collapsed task rows", () => {
    const card = new CardRenderer().renderSessionTaskListCard("任务列表", "任务", [{
      title: "📁 D:\\work\\agent-bot",
      actions: [
        { text: "New", value: { action: "session_new", sessionId: "thr_1" } },
        { text: "NewGroup", value: { action: "session_new_group", sessionId: "thr_1" } },
      ],
      entries: [{
        reference: "agent-runtime:codex:thr_1",
        summary: "1. ✅ Improve sessions · codex",
        detailLines: [
          "**最新 Prompt**：优化任务列表",
          "<font color='grey'>最近更新：刚刚</font>",
        ],
        actions: [
          { text: "Status", value: { action: "session_status", sessionId: "thr_1" } },
          { text: "Turns", value: { action: "session_turns", sessionId: "thr_1" } },
          { text: "SwitchGroup", value: { action: "session_switch_group", sessionId: "thr_1" } },
        ],
        current: true,
      }],
    }], ["> 点击任务行展开详情与操作。"]);
    const objects = collectObjects(card);
    const panel = objects.find((item) => item.tag === "collapsible_panel");
    const projectRow = (card as { body: { elements: Array<Record<string, unknown>> } }).body.elements
      .find((item) => JSON.stringify(item).includes("📁 D:&#92;work&#92;agent-bot"));

    expect(JSON.stringify(card)).toContain("📁 D:&#92;work&#92;agent-bot");
    expect(projectRow).toMatchObject({ tag: "column_set", flex_mode: "none" });
    expect(JSON.stringify(projectRow)).toContain("session_new_group");
    expect(JSON.stringify(projectRow)).toContain("thr_1");
    expect(JSON.stringify(projectRow)).toContain(
      '"tag":"overflow","options":[{"text":{"tag":"plain_text","content":"New"}',
    );
    expect(panel).toMatchObject({
      tag: "collapsible_panel",
      expanded: false,
      vertical_spacing: "2px",
      padding: "4px 6px",
      header: {
        title: { tag: "plain_text", content: "1. ✅ Improve sessions · codex" },
        padding: "2px 4px 2px 4px",
      },
      border: { color: "green" },
    });
    expect(JSON.stringify(panel)).toContain("最新 Prompt");
    expect(JSON.stringify(panel)).toContain("优化任务列表");
    expect(JSON.stringify(panel)).not.toContain("最后一个用户 Prompt");
    expect(JSON.stringify(panel)).toContain("<font color='grey'>最近更新：刚刚</font>");
    expect(JSON.stringify(panel)).not.toContain("**更新时间**");
    expect(JSON.stringify(panel)).not.toContain("任务 ID");
    expect(JSON.stringify(panel)).not.toContain("目录");
    expect(JSON.stringify(panel)).toContain('"tag":"overflow"');
    expect(JSON.stringify(panel)).toContain('"content":"Status"');
    expect(JSON.stringify(panel)).toContain('session_status');
    expect(JSON.stringify(panel)).toContain('"content":"Turns"');
    expect(JSON.stringify(panel)).toContain('session_turns');
    expect(JSON.stringify(panel)).toContain('"content":"SwitchGroup"');
    expect(JSON.stringify(panel)).toContain('session_switch_group');
    expect(JSON.stringify(panel)).toContain('thr_1');
    expect(JSON.stringify(panel)).not.toContain('"action":"session_new"');
    expect(JSON.stringify(panel)).not.toContain('"tag":"interactive_container"');
    expect((card as { body: { elements: Array<Record<string, unknown>> } }).body.elements)
      .not.toContainEqual(expect.objectContaining({ tag: "hr" }));
  });

  test("renders a direct Stop button inside running task details without changing the collapsed row", () => {
    const renderer = new CardRenderer();
    const entry = {
      reference: "agent-runtime:codex:running",
      summary: "1. ✅ Running task · codex",
      detailLines: ["**最新 Prompt**：Build"],
      current: true,
      actions: [{ text: "Status", value: { t: "status-token" } }],
    };
    const render = (running: boolean) => renderer.renderSessionTaskListCard("任务列表", "任务", [{
      title: "📁 Project",
      entries: [{
        ...entry,
        ...(running ? { stopAction: { text: "Stop", type: "danger" as const, value: { t: "stop-token" } } } : {}),
      }],
    }], []);
    const running = collectObjects(render(true));
    const idle = collectObjects(render(false));
    const panel = running.find((item) => item.tag === "collapsible_panel");
    expect(panel).toMatchObject({ expanded: false, border: { color: "green" } });
    expect(panel?.element_id).toBe(idle.find((item) => item.tag === "collapsible_panel")?.element_id);
    expect(panel?.elements).toContainEqual({
      tag: "button", text: { tag: "plain_text", content: "Stop" }, type: "danger", size: "tiny",
      behaviors: [{ type: "callback", value: { t: "stop-token" } }],
    });
    expect(running.filter((item) => item.tag === "button")).toHaveLength(1);
    expect(idle.filter((item) => item.tag === "button")).toHaveLength(0);
    expect(JSON.stringify(running.find((item) => item.tag === "overflow"))).not.toContain("stop-token");
  });

  test.each([false, true])("keeps a ten-project sessions page within Feishu card limits (running: %s)", (running) => {
    const groups = Array.from({ length: 10 }, (_, index) => ({
      title: `📁 D:\\work\\organization\\project-${index + 1}`,
      actions: [
        { text: "New", value: { t: `project-new-${index + 1}` } },
        { text: "NewGroup", value: { t: `project-group-${index + 1}` } },
      ],
      entries: [{
        reference: `agent-runtime:codex:thr_${index + 1}`,
        summary: `${index + 1}. Task ${index + 1} · codex`,
        detailLines: [
          `**最新 Prompt**：Review project ${index + 1} ${"x".repeat(50)}`,
          "<font color='grey'>最近更新：2026/08/15 10:00:00</font>",
        ],
        stopAction: running ? { text: "Stop", type: "danger" as const, value: { t: `stop-${index + 1}` } } : undefined,
        actions: [
          { text: "Switch", value: { t: `switch-${index + 1}` } },
          { text: "SwitchGroup", value: { t: `switch-group-${index + 1}` } },
          { text: "Fork", value: { t: `fork-${index + 1}` } },
          { text: "ForkGroup", value: { t: `fork-group-${index + 1}` } },
          { text: "Status", value: { t: `status-${index + 1}` } },
          { text: "Turns", value: { t: `turns-${index + 1}` } },
          ...(!running ? [{ text: "Archive", value: { t: `archive-${index + 1}` } }] : []),
        ],
      }],
    }));
    const card = new CardRenderer().renderSessionTaskListCard(
      "任务列表",
      "任务",
      groups,
      ["第 2 页 · 每页 10 个任务"],
      [
        { text: "Previous", value: { t: "previous" } },
        { text: "Next", value: { t: "next" } },
      ],
    );
    const taggedElements = collectObjects(card).filter((item) => typeof item.tag === "string");
    const serialized = JSON.stringify(card);

    expect(taggedElements.filter((item) => item.tag === "collapsible_panel")).toHaveLength(10);
    expect(taggedElements.filter((item) => item.tag === "overflow")).toHaveLength(20);
    expect(taggedElements.filter((item) => item.tag === "button")).toHaveLength(running ? 10 : 0);
    expect(taggedElements.length).toBeLessThanOrEqual(200);
    expect(Buffer.byteLength(serialized, "utf8")).toBeLessThanOrEqual(30 * 1024);
  });

  test("renders a compact Chinese group-dismiss confirmation with equal action buttons", () => {
    const card = new CardRenderer().renderDismissGroupConfirmation({
      contextKey: "chat_id:oc_group",
      sessionId: "session_1",
      taskTitle: "修复登录流程",
      requestedBy: "ou_owner",
    });
    const objects = collectObjects(card);
    const buttonLabels = objects
      .filter((item) => item.tag === "button")
      .map((item) => (item.text as { content?: string } | undefined)?.content);
    const actionValues = objects
      .filter((item) => item.type === "callback")
      .map((item) => item.value);

    expect(card).toMatchObject({
      schema: "2.0",
      config: { width_mode: "compact", update_multi: true },
      header: { title: { content: "解散当前群聊" } },
    });
    expect(JSON.stringify(card)).toContain("当前任务「修复登录流程」将同时归档");
    expect(buttonLabels).toEqual(["Dismiss", "Keep"]);
    expect(actionValues).toContainEqual({
      action: "group_dismiss_confirm",
      contextKey: "chat_id:oc_group",
      sessionId: "session_1",
      requestedBy: "ou_owner",
    });
    expect(actionValues).toContainEqual(expect.objectContaining({ action: "group_dismiss_keep" }));
    const buttonRow = objects.find((item) => (
      item.tag === "column_set" && JSON.stringify(item).includes("group_dismiss_confirm")
    ));
    expect(buttonRow).toMatchObject({
      flex_mode: "none",
      columns: [
        { width: "weighted", weight: 1 },
        { width: "weighted", weight: 1 },
      ],
    });
  });
});

function panelTitle(panel: Record<string, unknown>): string {
  const header = panel.header as { title?: { content?: string } } | undefined;
  return header?.title?.content ?? "";
}
