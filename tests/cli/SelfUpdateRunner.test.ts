import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  applySelfUpdatePlan,
  waitForServer,
  runNpmCommand,
  resolveNpmCli,
  notifySelfUpdateProgress,
  sanitizeUpdateDiagnostic,
  readSelfUpdateRecoveryAttemptIds,
  SELF_UPDATE_RECOVERY_ATTEMPTS_ENV,
  SELF_UPDATE_PLAN_VERSION,
  type SelfUpdatePlan,
  type SelfUpdateRunnerDependencies,
} from "../../src/cli/SelfUpdateRunner.js";

const temporaryDirectories: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe("self-update runner", () => {
  const workspace = { binding: "same-profile-and-policy", port: 1423, device: "registered-device", online: true };
  const identity = { version: "1.2.3", supervisorPid: 101 };
  const oldService = { ...identity, localReady: true, ready: true, workspace };

  test("checks readiness for the requested phase only", async () => {
    vi.useFakeTimers();
    for (const restoring of [false, true]) {
      const request = vi.fn().mockResolvedValue({ ok: true, data: {
        ...identity, localReady: restoring, ready: !restoring,
      } });
      const result = waitForServer("endpoint", 500, { ...identity, restoring }, request);
      await vi.advanceTimersByTimeAsync(500);
      await expect(result).resolves.toBe(false);
    }
  });

  test("refuses an incomplete update before changing the installation", async () => {
    const plan = createPlan();
    const dependencies = createDependencies();
    await expect(applySelfUpdatePlan({ ...plan, configPath: "" }, [], dependencies)).rejects.toThrow(/incomplete/);
    expect(dependencies.runNpm).not.toHaveBeenCalled();
  });

  test("checks the original Workspace binding even if no account or bot is configured", async () => {
    const direct = { binding: workspace.binding, port: 1423, online: false };
    const verify = { ...identity, workspace: direct, restoring: true };
    const request = vi.fn().mockResolvedValue({ ok: true, data: { ...oldService, workspace: direct } });
    await expect(waitForServer("endpoint", 1000, verify, request)).resolves.toBe(true);
    for (const entry of [undefined, { ...direct, port: 1515 }, { ...direct, binding: "changed-policy" }]) {
      request.mockResolvedValue({ ok: true, data: { ...oldService, workspace: entry } });
      await expect(waitForServer("endpoint", 1000, verify, request)).rejects.toThrow(/Workspace/);
    }
  });

  test("requires the same cloud device, not just a signed-in Profile", async () => {
    const verify = { ...identity, workspace, restoring: true };
    for (const device of [undefined, "other-device"]) {
      const request = vi.fn().mockResolvedValue({ ok: true, data: {
        ...oldService, signedIn: true, workspace: { ...workspace, device },
      } });
      await expect(waitForServer("endpoint", 1000, verify, request)).rejects.toThrow(/设备/);
    }
  });

  test("an online Workspace alone blocks a bad upgrade; rollback waits for its relay", async () => {
    vi.useFakeTimers();
    const plan = { ...createPlan(), workspace };
    const deps = createDependencies();
    const request = vi.fn(async () => ({ ok: true, data: {
      ...oldService, version: plan.toVersion, supervisorPid: 123, localReady: true, ready: false,
      workspace: { ...workspace, online: false },
    } }));
    const restored = vi.fn().mockResolvedValueOnce({ ok: true, data: { ...oldService, workspace: { ...workspace, online: false } } })
      .mockResolvedValue({ ok: true, data: oldService });
    vi.mocked(deps.startSupervisor).mockResolvedValueOnce(123).mockResolvedValueOnce(oldService.supervisorPid);
    deps.waitForServer = (endpoint, timeout, check) =>
      waitForServer(endpoint, timeout, check, check?.restoring ? restored : request);
    const pending = applySelfUpdatePlan(plan, [], deps);
    await vi.advanceTimersByTimeAsync(91_000);
    const result = await pending;
    expect(result).toMatchObject({ status: "rolled-back", error: expect.stringContaining("Workspace"), serviceReady: true });
    expect(result.pendingConnections).toBeUndefined();
    expect(restored).toHaveBeenCalledTimes(2);
  });

  test.each([false, true])("either original remote entry is sufficient (restoring: %s)", async restoring => {
    const verify = { ...identity, workspace, appId: "bot", restoring };
    const data = { ...oldService, localReady: true, ready: restoring, feishuAppId: "bot" };
    for (const snapshot of [
      { ...data, feishu: { state: "failed" } },
      { ...data, feishu: { state: "connecting" }, workspace: { ...workspace, port: 1515 } },
      { ...data, feishu: { state: "connected" }, workspace: { ...workspace, online: false } },
      { ...data, feishu: { state: "connected" }, workspace: undefined, workspaceStarting: true },
    ]) {
      const request = vi.fn().mockResolvedValue({ ok: true, data: snapshot });
      await expect(waitForServer("endpoint", 1000, verify, request)).resolves.toBe(true);
      expect(request).toHaveBeenCalledOnce();
    }
  });

  test("a failed bot cannot abort an online Workspace reconnect and a different bot cannot satisfy it", async () => {
    vi.useFakeTimers();
    const verify = { ...identity, workspace, appId: "bot" };
    const connecting = { ...oldService, workspace: { ...workspace, online: false } };
    const request = vi.fn()
      .mockResolvedValueOnce({ ok: true, data: { ...oldService, workspace: undefined, workspaceStarting: true,
        feishuAppId: "bot", feishu: { state: "failed" } } })
      .mockResolvedValueOnce({ ok: true, data: { ...connecting, feishuAppId: "other", feishu: { state: "connected" } } })
      .mockResolvedValueOnce({ ok: true, data: { ...connecting, feishuAppId: "bot", feishu: { state: "failed" } } })
      .mockResolvedValue({ ok: true, data: oldService });
    const ready = waitForServer("endpoint", 1000, verify, request);
    await vi.advanceTimersByTimeAsync(1500);
    await expect(ready).resolves.toBe(true);
    expect(request).toHaveBeenCalledTimes(4);
  });

  test("a different online device does not count; the original bot can still connect", async () => {
    vi.useFakeTimers();
    const verify = { ...identity, workspace, appId: "bot" };
    const data = { ...oldService, workspace: { ...workspace, device: "other" }, feishuAppId: "bot" };
    const request = vi.fn()
      .mockResolvedValueOnce({ ok: true, data: { ...data, feishu: { state: "connecting" } } })
      .mockResolvedValue({ ok: true, data: { ...data, feishu: { state: "connected" } } });
    const ready = waitForServer("endpoint", 1000, verify, request);
    await vi.advanceTimersByTimeAsync(500);
    await expect(ready).resolves.toBe(true);
    expect(request).toHaveBeenCalledTimes(2);
  });

  test("local readiness alone cannot commit an upgrade when both remote links are down", async () => {
    vi.useFakeTimers();
    const verify = { ...identity, workspace, appId: "bot" };
    const request = vi.fn().mockResolvedValue({ ok: true, data: {
      ...oldService, workspace: { ...workspace, online: false }, feishuAppId: "bot", feishu: { state: "failed" },
    } });
    const failure = expect(waitForServer("endpoint", 1000, verify, request)).rejects.toThrow(/Workspace.*Feishu.*90/);
    await vi.advanceTimersByTimeAsync(90_000);
    await failure;
  });

  test("keeps a serving recovery alive if both remote links are still reconnecting", async () => {
    vi.useFakeTimers();
    const verify = { ...identity, workspace, appId: "bot", restoring: true };
    const request = vi.fn().mockResolvedValue({ ok: true, data: {
      ...oldService, workspace: { ...workspace, online: false }, feishuAppId: "bot", feishu: { state: "failed" },
    } });
    const ready = waitForServer("endpoint", 90_000, verify, request);
    await vi.advanceTimersByTimeAsync(90_000);
    await expect(ready).resolves.toEqual(["Workspace", "Feishu"]);
  });

  test("uses the npm archive only after both local backup launch paths fail", async () => {
    const plan = createPlan();
    const deps = createDependencies();
    vi.mocked(deps.runNpm).mockReturnValueOnce({ status: 1, stdout: "", stderr: "bad update" });
    vi.mocked(deps.startSupervisor).mockRejectedValueOnce(new Error("invalid snapshot"))
      .mockRejectedValueOnce(new Error("cannot start backup")).mockResolvedValueOnce(111);
    await expect(applySelfUpdatePlan(plan, [], deps)).resolves.toMatchObject({
      status: "rolled-back", fallback: "npm", activeVersion: plan.fromVersion, serviceReady: true,
    });
    expect(deps.runNpm).toHaveBeenLastCalledWith(expect.arrayContaining([plan.backupTarball]), plan.workingDirectory);
    expect(vi.mocked(deps.startSupervisor).mock.invocationCallOrder[1]).toBeLessThan(vi.mocked(deps.runNpm).mock.invocationCallOrder[1]!);
  });

  test("preserves both the handoff failure and backup startup failure", async () => {
    const plan = createPlan();
    const dependencies = createDependencies();
    vi.mocked(dependencies.waitForProcesses).mockRejectedValue(new Error("exit timeout"));
    vi.mocked(dependencies.forceTerminateProcesses).mockRejectedValue(new Error("termination denied"));
    vi.mocked(dependencies.waitForServer).mockResolvedValue(false);
    vi.mocked(dependencies.startSupervisor).mockRejectedValue(new Error("backup startup denied"));
    await expect(applySelfUpdatePlan(plan, [10], dependencies)).resolves.toMatchObject({
      status: "failed", error: "termination denied", rollbackError: "backup startup denied",
    });
    expect(JSON.parse(fs.readFileSync(plan.resultPath, "utf8"))).toMatchObject({
      status: "failed", error: "termination denied", rollbackError: "backup startup denied",
    });
    expect(dependencies.runNpm).not.toHaveBeenCalled();
    expect(fs.existsSync(plan.lockPath)).toBe(false);
  });

  test("does not restore the database or reinstall over an updated service that cannot be stopped", async () => {
    const plan = createPlan();
    fs.writeFileSync(plan.databasePath, "old database");
    const dependencies = createDependencies();
    vi.mocked(dependencies.startSupervisor).mockImplementation(async () => { fs.writeFileSync(plan.databasePath, "live migrated database"); return 123; });
    vi.mocked(dependencies.waitForServer).mockResolvedValue(false);
    vi.mocked(dependencies.stopServer).mockRejectedValue(new Error("termination denied"));
    await expect(applySelfUpdatePlan(plan, [], dependencies)).resolves.toMatchObject({ status: "failed", rollbackError: expect.stringContaining("termination denied") });
    expect(dependencies.runNpm).toHaveBeenCalledOnce();
    expect(fs.readFileSync(plan.databasePath, "utf8")).toBe("live migrated database");
  });

  test("does not claim a successful restart when forced termination was denied and the old service is still online", async () => {
    const plan = createPlan();
    const dependencies = createDependencies();
    vi.mocked(dependencies.waitForProcesses).mockRejectedValue(new Error("timeout"));
    vi.mocked(dependencies.forceTerminateProcesses).mockRejectedValue(new Error("termination denied"));
    await expect(applySelfUpdatePlan(plan, [10], dependencies)).resolves.toMatchObject({ status: "failed", serviceReady: true, error: "termination denied" });
    expect(dependencies.runNpm).not.toHaveBeenCalled();
    expect(dependencies.startSupervisor).not.toHaveBeenCalled();
  });
  test("an updated service spawn failure rolls back and restarts the previous package", async () => {
    const plan = createPlan();
    const dependencies = createDependencies();
    vi.mocked(dependencies.startSupervisor).mockRejectedValueOnce(new Error("spawn permission denied")).mockResolvedValueOnce(456);
    const result = await applySelfUpdatePlan(plan, [], dependencies);
    expect(result).toMatchObject({ status: "rolled-back", activeVersion: plan.fromVersion, serviceReady: true, error: "spawn permission denied" });
    expect(dependencies.startSupervisor).toHaveBeenCalledTimes(2);
  });

  test("stops an unhealthy restored service before starting the complete backup", async () => {
    const plan = createPlan();
    const dependencies = createDependencies();
    vi.mocked(dependencies.runNpm).mockReturnValueOnce({ status: 1, stdout: "", stderr: "candidate install failed" });
    vi.mocked(dependencies.startSupervisor).mockResolvedValueOnce(111).mockResolvedValueOnce(222);
    vi.mocked(dependencies.waitForServer).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const result = await applySelfUpdatePlan(plan, [], dependencies);
    expect(result).toMatchObject({ status: "rolled-back", fallback: "backup", serviceReady: true });
    expect(dependencies.stopServer).toHaveBeenLastCalledWith(plan.controlEndpoint, 111);
    expect(vi.mocked(dependencies.stopServer).mock.invocationCallOrder.at(-1)).toBeLessThan(vi.mocked(dependencies.startSupervisor).mock.invocationCallOrder[1]!);
    expect(dependencies.startSupervisor).toHaveBeenLastCalledWith(plan.backupPackageRoot, plan.workingDirectory, plan.fromVersion);
  });
  test("a slow progress notification does not delay ten-second forced termination", async () => {
    vi.useFakeTimers();
    const plan = createPlan();
    const dependencies = createDependencies();
    vi.mocked(dependencies.waitForProcesses).mockImplementationOnce((_pids, timeout) => new Promise((_resolve, reject) => {
      setTimeout(() => reject(new Error("old process timeout")), timeout);
    }));
    let release!: () => void;
    dependencies.notifyProgress = vi.fn().mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));
    const pending = applySelfUpdatePlan(plan, [20, 10], dependencies);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(dependencies.forceTerminateProcesses).toHaveBeenCalledExactlyOnceWith([20, 10]);
    expect(dependencies.runNpm).not.toHaveBeenCalled();
    release();
    await expect(pending).resolves.toMatchObject({ status: "updated", serviceReady: true });
  });
  test("forces the recorded old processes after ten seconds and verifies exit before installing", async () => {
    const plan = createPlan();
    const dependencies = createDependencies();
    vi.mocked(dependencies.waitForProcesses).mockRejectedValueOnce(new Error("exit timeout"));
    const result = await applySelfUpdatePlan(plan, [20, 10, 30], dependencies);
    expect(result).toMatchObject({ status: "updated", serviceReady: true });
    expect(dependencies.waitForProcesses).toHaveBeenNthCalledWith(1, [20, 10, 30], 10_000);
    expect(dependencies.forceTerminateProcesses).toHaveBeenCalledExactlyOnceWith([20, 10, 30]);
    expect(dependencies.waitForProcesses).toHaveBeenNthCalledWith(2, [20, 10, 30], 5_000);
    expect(vi.mocked(dependencies.forceTerminateProcesses).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(dependencies.runNpm).mock.invocationCallOrder[0]!);
    expect(fs.readFileSync(plan.logPath, "utf8")).toContain("old_processes_force_terminated");
  });

  test.each([true, false])("passes update recovery checkpoints to the restarted service (install success=%s)", async (success) => {
    const plan = createPlan();
    plan.recoveryAttemptIds = ["running-attempt"];
    const dependencies = createDependencies();
    if (!success) vi.mocked(dependencies.runNpm).mockReturnValueOnce({ status: 1, stdout: "", stderr: "install failed" });
    vi.mocked(dependencies.startSupervisor).mockImplementation(async () => {
      expect(readSelfUpdateRecoveryAttemptIds(process.env[SELF_UPDATE_RECOVERY_ATTEMPTS_ENV])).toEqual(["running-attempt"]);
      return 123;
    });
    await expect(applySelfUpdatePlan(plan, [], dependencies)).resolves.toMatchObject({ status: success ? "updated" : "rolled-back", serviceReady: true });
    expect(dependencies.startSupervisor).toHaveBeenCalledOnce();
  });

  test("ignores malformed recovery checkpoint values and removes duplicates", () => {
    expect(readSelfUpdateRecoveryAttemptIds(undefined)).toEqual([]);
    expect(readSelfUpdateRecoveryAttemptIds("not JSON")).toEqual([]);
    expect(readSelfUpdateRecoveryAttemptIds('{"attemptId":"a"}')).toEqual([]);
    expect(readSelfUpdateRecoveryAttemptIds('["a",false,null,"","a","b"]')).toEqual(["a", "b"]);
  });
  test.each(["rollback", "preinstall recovery"])("holds the update reservation until %s finishes", async (phase) => {
    const plan = createPlan();
    const dependencies = createDependencies();
    if (phase === "rollback") vi.mocked(dependencies.runNpm).mockReturnValueOnce({ status: 1, stdout: "", stderr: "npm EPERM" });
    else {
      vi.mocked(dependencies.waitForProcesses).mockRejectedValueOnce(new Error("old process still running"));
      vi.mocked(dependencies.forceTerminateProcesses).mockRejectedValueOnce(new Error("termination denied"));
    }
    let ready!: (value: boolean) => void;
    vi.mocked(dependencies.waitForServer).mockImplementationOnce(() => new Promise<boolean>((resolve) => { ready = resolve; }));
    const pending = applySelfUpdatePlan(plan, [], dependencies);
    await vi.waitFor(() => expect(dependencies.waitForServer).toHaveBeenCalledOnce());
    expect(fs.existsSync(plan.lockPath)).toBe(true);
    expect(fs.existsSync(plan.pendingMarkerPath)).toBe(true);
    expect(fs.existsSync(plan.resultPath)).toBe(false);
    ready(true);
    await expect(pending).resolves.toMatchObject({ status: phase === "rollback" ? "rolled-back" : "failed" });
    expect(fs.existsSync(plan.resultPath)).toBe(true);
    expect(fs.existsSync(plan.lockPath)).toBe(false);
  });
  test("waits for the preparation CLI as well as the old service to release native files", async () => {
    const plan = createPlan();
    plan.preparationPid = 456;
    const dependencies = createDependencies();
    await applySelfUpdatePlan(plan, [123, 123], dependencies);
    expect(dependencies.waitForProcesses).toHaveBeenCalledWith([123, 456], 10_000);
  });
  test("publishes progress before installation and preserves the failure after rollback", async () => {
    const plan = createPlan();
    const dependencies = createDependencies();
    const notify = vi.fn(async () => undefined);
    dependencies.notifyProgress = notify;
    vi.mocked(dependencies.runNpm).mockReturnValueOnce({ status: 1, stdout: "", stderr: "npm EACCES permission denied" });
    const result = await applySelfUpdatePlan(plan, [], dependencies);
    expect(result).toMatchObject({ status: "rolled-back", error: "npm EACCES permission denied" });
    expect(notify.mock.invocationCallOrder[2]).toBeLessThan(vi.mocked(dependencies.runNpm).mock.invocationCallOrder[0]!);
    expect(notify).toHaveBeenLastCalledWith(plan, expect.stringContaining("已恢复"), result);
    expect(fs.readFileSync(plan.logPath, "utf8")).toContain("正在安装");
  });

  test("notification failures never undo an installation or hide its result", async () => {
    const plan = createPlan();
    const dependencies = createDependencies();
    dependencies.notifyProgress = vi.fn(async () => { throw new Error("Feishu offline"); });
    await expect(applySelfUpdatePlan(plan, [], dependencies)).resolves.toMatchObject({ status: "updated" });
    expect(JSON.parse(fs.readFileSync(plan.resultPath, "utf8"))).toMatchObject({ status: "updated" });
    expect(fs.readFileSync(plan.logPath, "utf8")).toContain("update_notification_failed");
  });

  test("updates the original Feishu card even when the service cannot recover", async () => {
    const plan = createPlan();
    plan.notificationMessageId = "card/id";
    vi.stubEnv("AGENT_BOT_UPDATE_APP_ID", "app");
    vi.stubEnv("AGENT_BOT_UPDATE_APP_SECRET", "private-secret");
    const request = vi.fn(async () => new Response(JSON.stringify({ code: 0 })));
    request.mockResolvedValueOnce(new Response(JSON.stringify({ code: 0, tenant_access_token: "access-token", expire: 60 })));
    vi.stubGlobal("fetch", request);
    await notifySelfUpdateProgress(plan, "更新失败", { status: "failed", fromVersion: plan.fromVersion, toVersion: plan.toVersion, error: "npm EPERM private-secret", rollbackError: "backup start failed", completedAt: new Date().toISOString() });
    expect(request).toHaveBeenCalledTimes(2);
    const calls = request.mock.calls as unknown as Array<[string, RequestInit]>;
    expect(calls[1]![0]).toContain("card%2Fid");
    const body = String(calls[1]![1].body);
    expect(body).toContain("npm EPERM");
    expect(body).toContain("backup start failed");
    expect(body).not.toContain("private-secret");
    expect(body).not.toContain("access-token");
  });

  test("preserves spaces and shell metacharacters by invoking npm-cli.js without a shell", () => {
    const plan = createPlan();
    const directory = path.join(plan.workingDirectory, "node & npm files");
    fs.mkdirSync(directory);
    const entry = path.join(directory, "npm-cli.js");
    fs.writeFileSync(entry, "process.stdout.write(JSON.stringify(process.argv.slice(2)))");
    vi.stubEnv("npm_execpath", entry);
    const args = ["pack", "D:/A B/candidate.tgz", "D:/A&B/archive.tgz", "D:/你好/100%^(test).tgz"];
    const result = runNpmCommand(args, plan.workingDirectory);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(args);
  });

  test("finds portable npm on PATH and ignores npm.cmd in npm_execpath", () => {
    const plan = createPlan();
    const directory = path.join(plan.workingDirectory, "portable node");
    const entry = path.join(directory, "node_modules", "npm", "bin", "npm-cli.js");
    fs.mkdirSync(path.dirname(entry), { recursive: true });
    fs.writeFileSync(entry, "");
    const shim = path.join(plan.workingDirectory, "npm.cmd");
    fs.writeFileSync(shim, "");
    expect(resolveNpmCli({ npm_execpath: shim, Path: directory }, path.join(plan.workingDirectory, "other-node.exe"))).toBe(entry);
    expect(resolveNpmCli({ npm_execpath: shim }, path.join(plan.workingDirectory, "other-node.exe"))).toBeUndefined();
  });

  test("redacts credentials without losing actionable npm error codes", () => {
    vi.stubEnv("FEISHU_APP_SECRET", "private-app-secret");
    const message = sanitizeUpdateDiagnostic("npm EACCES https://user:pass@registry.local/ token=abcdef private-app-secret");
    expect(message).toContain("npm EACCES");
    expect(message).not.toMatch(/user:pass|abcdef|private-app-secret/);
  });
  test("local readiness suffices only without a configured bot; otherwise verify the replacement connection", async () => {
    const local = { version: "2.0.0", localReady: true, ready: false, supervisorPid: 10, signedIn: true };
    const verify = { version: "2.0.0", supervisorPid: 10 };
    const request = vi.fn().mockResolvedValue({ ok: true, data: local });
    await expect(waitForServer("endpoint", 90_000, verify, request)).resolves.toBe(true);
    const expected = { ...verify, appId: "bot" };
    await expect(waitForServer("endpoint", 90_000, expected, request)).rejects.toThrow(/配置/);
    const data = { ...local, feishuAppId: "bot" };
    request.mockResolvedValueOnce({ ok: true, data: { ...data, feishu: { state: "connecting" } } })
      .mockResolvedValueOnce({ ok: true, data: { ...data, feishu: { state: "connected" } } });
    await expect(waitForServer("endpoint", 100, expected, request)).resolves.toBe(true);
    expect(request).toHaveBeenCalledTimes(4);
    await expect(waitForServer("endpoint", 90_000, { ...verify, supervisorPid: 11 }, request)).rejects.toThrow(/identity/);
    request.mockResolvedValue({ ok: true, data: { ...local, signedIn: false } });
    await expect(waitForServer("endpoint", 90_000, verify, request)).resolves.toBe(true);
    await expect(waitForServer("endpoint", 90_000, expected, request)).rejects.toThrow(/配置/);
  });

  test("a signed-out Profile keeps the restored Worker reconnecting instead of cycling through installations", async () => {
    vi.useFakeTimers();
    const plan = { ...createPlan(), feishuAppId: "bot" };
    const deps = createDependencies();
    deps.waitForServer = (endpoint, timeout, verify) => waitForServer(endpoint, timeout, verify, async () => ({
      ok: true, data: { version: verify?.version, supervisorPid: 123,
        signedIn: false, localReady: true, ready: !!verify?.restoring, feishuAppId: "bot", feishu: { state: "failed" },
        startupError: verify?.restoring ? undefined : "飞书连接失败" },
    }));
    const pending = applySelfUpdatePlan(plan, [], deps);
    await vi.advanceTimersByTimeAsync(90_000);
    const result = await pending;
    expect(result).toMatchObject({
      status: "rolled-back", serviceReady: true, activeVersion: plan.fromVersion, fallback: "backup",
      error: "飞书连接失败", pendingConnections: ["Feishu"],
    });
    expect(deps.startSupervisor).toHaveBeenCalledTimes(2);
    expect(deps.runNpm).toHaveBeenCalledOnce();
    expect(deps.stopServer).toHaveBeenCalledOnce();
  });

  test("checks the original bot after restoring the Profile", async () => {
    const plan = createPlan();
    const deps = createDependencies();
    const config = plan.configPath;
    plan.feishuAppId = "bot";
    fs.writeFileSync(config, "original");
    deps.initializeProfile = () => {
      fs.writeFileSync(config, "changed");
      return { status: 0, stdout: "{}", stderr: "" };
    };
    deps.waitForServer = vi.fn(async (endpoint, timeout, verify) => {
      if (verify?.restoring) return fs.readFileSync(config, "utf8") === "original";
      return waitForServer(endpoint, timeout, verify, async () => ({
        ok: true, data: { version: plan.toVersion, supervisorPid: 123, localReady: true, feishuAppId: "bot", feishu: { state: "failed" } },
      }));
    });
    const result = await applySelfUpdatePlan(plan, [], deps);
    expect(deps.stopServer).toHaveBeenCalledWith(plan.controlEndpoint, 123);
    expect(deps.waitForServer).toHaveBeenLastCalledWith(plan.controlEndpoint, 90_000,
      { restoring: true, version: plan.fromVersion, appId: "bot", supervisorPid: 123 });
    expect(result).toMatchObject({ status: "rolled-back", error: expect.stringContaining("飞书连接失败") });
  });

  test("installs the verified candidate and restores the running service", async () => {
    const plan = createPlan();
    const dependencies = createDependencies();

    const result = await applySelfUpdatePlan(plan, [10, 20], dependencies);

    expect(result).toMatchObject({
      status: "updated",
      activeVersion: "1.2.4",
      initialized: true,
      serviceReady: true,
    });
    expect(dependencies.waitForProcesses).toHaveBeenCalledWith(
      [10, 20],
      10_000,
    );
    expect(dependencies.runNpm).toHaveBeenCalledTimes(1);
    expect(dependencies.validatePackage).toHaveBeenCalledWith(
      plan.packageRoot,
      plan.packageName,
      plan.toVersion,
    );
    expect(dependencies.initializeProfile).toHaveBeenCalledWith(
      plan.packageRoot,
      plan.workingDirectory,
    );
    expect(JSON.parse(fs.readFileSync(plan.resultPath, "utf8"))).toMatchObject({
      status: "updated",
      initialized: true,
    });
    expect(fs.existsSync(plan.lockPath)).toBe(false);
    expect(fs.existsSync(plan.pendingMarkerPath)).toBe(false);
  });

  test("restores the snapshot in place without npm when candidate validation fails", async () => {
    const plan = createPlan();
    const dependencies = createDependencies();
    vi.mocked(dependencies.validatePackage)
      .mockImplementationOnce(() => {
        throw new Error("candidate invalid");
      })
      .mockImplementationOnce(() => undefined);

    const result = await applySelfUpdatePlan(plan, [], dependencies);

    expect(result).toMatchObject({
      status: "rolled-back",
      activeVersion: "1.2.3",
      fallback: "backup",
      serviceReady: true,
      error: "candidate invalid",
    });
    expect(dependencies.runNpm).toHaveBeenCalledOnce();
    for (const root of [plan.packageRoot, plan.backupPackageRoot]) {
      expect(JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version).toBe(plan.fromVersion);
    }
    expect(dependencies.initializeProfile).not.toHaveBeenCalled();
  });

  test("rolls back without starting the updated service when automatic initialization fails", async () => {
    const plan = createPlan();
    const dependencies = createDependencies();
    vi.mocked(dependencies.initializeProfile).mockReturnValue({
      status: 1,
      stdout: "",
      stderr: "automatic init failed",
    });

    const result = await applySelfUpdatePlan(plan, [], dependencies);

    expect(result).toMatchObject({
      status: "rolled-back",
      activeVersion: "1.2.3",
      fallback: "backup",
      serviceReady: true,
      error: "automatic init failed",
    });
    expect(dependencies.runNpm).toHaveBeenCalledOnce();
    expect(dependencies.startSupervisor).toHaveBeenCalledTimes(1);
    expect(dependencies.startSupervisor).toHaveBeenCalledWith(
      plan.packageRoot,
      plan.workingDirectory,
      plan.fromVersion,
    );
  });

  test("boots from the independent backup if the global installation cannot be replaced", async () => {
    const plan = createPlan();
    fs.writeFileSync(path.join(plan.packageRoot, "package.json"), "{}");
    const dependencies = createDependencies();
    vi.mocked(dependencies.runNpm)
      .mockReturnValueOnce({
        status: 1,
        stdout: "",
        stderr: "candidate install failed",
      });

    const result = await applySelfUpdatePlan(plan, [], dependencies);

    expect(result).toMatchObject({
      status: "rolled-back",
      activeVersion: "1.2.3",
      fallback: "backup",
      serviceReady: true,
      error: "candidate install failed",
    });
    expect(dependencies.runNpm).toHaveBeenCalledOnce();
    expect(fs.readFileSync(path.join(plan.packageRoot, "package.json"), "utf8")).toBe("{}");
    expect(dependencies.startSupervisor).toHaveBeenCalledWith(
      plan.backupPackageRoot,
      plan.workingDirectory,
      plan.fromVersion,
    );
  });

  test("does not touch npm when forced termination cannot release the old processes", async () => {
    const plan = createPlan();
    const dependencies = createDependencies();
    vi.mocked(dependencies.waitForProcesses).mockRejectedValue(
      new Error("old Supervisor still running"),
    );
    vi.mocked(dependencies.forceTerminateProcesses).mockRejectedValue(new Error("forced termination denied"));
    vi.mocked(dependencies.waitForServer)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);

    const result = await applySelfUpdatePlan(plan, [10], dependencies);

    expect(result).toMatchObject({
      status: "rolled-back",
      activeVersion: "1.2.3",
      fallback: "backup",
      serviceReady: true,
      error: "forced termination denied",
    });
    expect(dependencies.runNpm).not.toHaveBeenCalled();
    expect(dependencies.startSupervisor).toHaveBeenCalledWith(
      plan.backupPackageRoot,
      plan.workingDirectory,
      plan.fromVersion,
    );
  });

  test("restores the pre-update database before starting the old version", async () => {
    const plan = createPlan();
    fs.writeFileSync(plan.databasePath, "old database");
    const dependencies = createDependencies();
    vi.mocked(dependencies.startSupervisor)
      .mockImplementationOnce(async () => {
        fs.writeFileSync(plan.databasePath, "migrated database");
        return 123;
      })
      .mockResolvedValueOnce(456);
    vi.mocked(dependencies.waitForServer)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);

    const result = await applySelfUpdatePlan(plan, [], dependencies);

    expect(result).toMatchObject({
      status: "rolled-back",
      fallback: "backup",
      serviceReady: true,
    });
    expect(fs.readFileSync(plan.databasePath, "utf8")).toBe("old database");
    expect(
      fs.existsSync(
        path.join(
          path.dirname(plan.resultPath),
          "database-backup",
          "manifest.json",
        ),
      ),
    ).toBe(true);
  });
});

function createPlan(): SelfUpdatePlan {
  vi.stubEnv(SELF_UPDATE_RECOVERY_ATTEMPTS_ENV, undefined);
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "agent-bot-update-runner-"),
  );
  temporaryDirectories.push(root);
  fs.mkdirSync(path.join(root, "updates"));
  const resultPath = path.join(root, "result.json");
  const plan: SelfUpdatePlan = {
    schemaVersion: SELF_UPDATE_PLAN_VERSION,
    packageName: "@keyou007/agent-bot",
    fromVersion: "1.2.3",
    toVersion: "1.2.4",
    packageRoot: path.join(root, "@keyou007", "agent-bot"),
    configPath: path.join(root, "config.yaml"),
    candidateTarball: path.join(root, "candidate.tgz"),
    backupTarball: path.join(root, "backup.tgz"),
    backupPackageRoot: path.join(root, "backup-package"),
    lockPath: path.join(root, "update.lock"),
    lockToken: "test-token",
    pendingMarkerPath: path.join(root, "updates", "pending-update.json"),
    databasePath: path.join(root, "agent-bot.sqlite"),
    controlEndpoint: "test-endpoint",
    workingDirectory: root,
    restartService: true,
    resultPath,
    logPath: path.join(root, "update.log"),
  };
  fs.writeFileSync(
    path.join(root, "update.lock"),
    JSON.stringify({ token: "test-token" }),
  );
  fs.writeFileSync(
    plan.pendingMarkerPath,
    JSON.stringify({
      token: "test-token",
      phase: "prepared",
    }),
  );
  for (const dir of [plan.packageRoot, plan.backupPackageRoot]) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({
      name: plan.packageName, version: dir === plan.packageRoot ? plan.toVersion : plan.fromVersion,
    }));
  }
  return plan;
}

function createDependencies(): SelfUpdateRunnerDependencies {
  return {
    runNpm: vi.fn(() => ({ status: 0, stdout: "ok", stderr: "" })),
    validatePackage: vi.fn(),
    initializeProfile: vi.fn(() => ({ status: 0, stdout: "{}", stderr: "" })),
    startSupervisor: vi.fn(async () => 123),
    waitForServer: vi.fn(async () => true),
    stopServer: vi.fn(async () => undefined),
    waitForProcesses: vi.fn(async () => undefined),
    forceTerminateProcesses: vi.fn(async () => undefined),
    now: vi.fn(() => new Date("2026-08-08T12:00:00.000Z")),
  };
}
