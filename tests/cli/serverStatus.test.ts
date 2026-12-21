import { describe, expect, test } from "vitest";
import {
  formatServerStatus,
  withConfiguredFeishuAppId,
} from "../../src/cli/serverStatus.js";

describe("server status output", () => {
  test("warns about exhausted startup attempts only when local services are ready", () => {
    const status = { ready: true, feishu: { enabled: true, state: "failed" } };
    expect(formatServerStatus(status, "zh")).toContain("警告：飞书未连接");
    expect(formatServerStatus(status, "en")).toContain("agentbot server restart");
    expect(formatServerStatus({ ...status, ready: false }, "en")).not.toContain("Warning");
    expect(formatServerStatus({ feishu: { enabled: false, state: "disabled" } }, "en")).not.toContain("Warning");
  });
  test("reports terminal sessions separately from running Agent tasks", () => {
    const output = formatServerStatus({ activity: { runningSessions: 0, activeTerminals: 2 } }, "en");
    expect(output).toContain("Running tasks: 0");
    expect(output).toContain("Active terminals: 2");
  });
  test("includes the running server's Lark App ID in English output", () => {
    const status = withConfiguredFeishuAppId({
      ready: true,
      feishuAppId: "cli_running",
      pid: 42,
      supervised: true,
      agents: [
        { name: "codex", title: "Codex", pid: 101, version: "0.146.0" },
        { name: "traex", title: "TraeX", pid: null, version: null },
      ],
      safeRestartScheduled: false,
      activity: {
        runningSessions: 2,
        pendingFinalDeliveries: 1,
      },
    }, "cli_configured");

    expect(status.feishuAppId).toBe("cli_running");
    expect(formatServerStatus(status, "en")).toBe([
      "Agent Bot server: running",
      "Lark App ID: cli_running",
      "PID: 42",
      "Started at: -",
      "Supervisor: enabled",
      "Agents:",
      "  codex (Codex): PID 101, version 0.146.0",
      "  traex (TraeX): PID -, version -",
      "Running tasks: 2",
      "Pending final deliveries: 1",
      "Safe restart: not scheduled",
      "",
    ].join("\n"));
  });

  test("falls back to the selected profile App ID for older or stopped servers", () => {
    expect(withConfiguredFeishuAppId({ running: false }, "cli_profile")).toEqual({
      running: false,
      feishuAppId: "cli_profile",
    });
    expect(formatServerStatus({
      running: false,
      feishuAppId: "cli_profile",
    }, "en")).toContain("Lark App ID: cli_profile");
  });

  test("renders Chinese labels and states", () => {
    const output = formatServerStatus({
      ready: false,
      feishuAppId: "cli_profile",
      supervised: true,
      safeRestartScheduled: false,
    }, "zh");

    expect(output).toContain("Agent Bot 服务：正在启动");
    expect(output).toContain("飞书 App ID：cli_profile");
    expect(output).toContain("Supervisor：已启用");
    expect(output).toContain("Agent 进程：-");
    expect(output).toContain("安全重启：未计划");
  });
});
