import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { observeSelfUpdateCommand, waitForSelfUpdateResult } from "../../src/cli/SelfUpdateObserver.js";
import { launchSelfUpdateRunner } from "../../src/cli/SelfUpdater.js";
import { writeSelfUpdateJson } from "../../src/cli/SelfUpdateRunner.js";

const directories: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-observed-update-"));
  directories.push(directory);
  const operation = { planPath: path.join(directory, "plan.json"), resultPath: path.join(directory, "result.json"), logPath: path.join(directory, "update.log") };
  const lockPath = path.join(directory, "update.lock");
  const pendingMarkerPath = path.join(directory, "pending.json");
  writeSelfUpdateJson(operation.planPath, { lockPath, lockToken: "token", pendingMarkerPath });
  writeSelfUpdateJson(lockPath, { token: "token" });
  const result = { status: "updated", fromVersion: "1.2.3", toVersion: "1.2.4", activeVersion: "1.2.4", completedAt: new Date().toISOString() };
  return { directory, operation, lockPath, pendingMarkerPath, result };
}

describe("self-update observation", () => {
  test("keeps waiting after scheduling and shows preparation and installation progress", async () => {
    // Drive the polling fallback even when the OS batches file notifications.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { directory, operation, result } = fixture();
    const entry = path.join(directory, "cli.mjs");
    fs.writeFileSync(entry, `process.stderr.write(${JSON.stringify("downloading\n")}); process.stdout.write(${JSON.stringify(JSON.stringify({ status: "scheduled", ...operation }))});`);
    const write = vi.fn();
    let completed = false;
    const pending = observeSelfUpdateCommand(entry, [], write).then((value) => { completed = true; return value; });
    await vi.waitFor(() => expect(write.mock.calls.flat().join("")).toContain("Update log"));
    expect(completed).toBe(false);
    fs.appendFileSync(operation.logPath, JSON.stringify({ event: "update_progress", message: "installing" }) + "\n");
    await vi.advanceTimersByTimeAsync(1000);
    expect(write).toHaveBeenCalledWith("installing\n");
    expect(completed).toBe(false);
    writeSelfUpdateJson(operation.resultPath, result);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(pending).resolves.toMatchObject({ ...result, logPath: operation.logPath });
  });

  test("returns an already-written failure including both installation and rollback reasons", async () => {
    const { operation, result } = fixture();
    const failed = { ...result, status: "failed", error: "npm EPERM", rollbackError: "backup failed" };
    writeSelfUpdateJson(operation.resultPath, failed);
    await expect(waitForSelfUpdateResult(operation, vi.fn())).resolves.toEqual(failed);
  });

  test("reassembles fragmented UTF-8 progress records without duplication", async () => {
    vi.useFakeTimers();
    const { operation, result } = fixture();
    const write = vi.fn();
    const pending = waitForSelfUpdateResult(operation, write);
    const bytes = Buffer.from(JSON.stringify({ event: "update_progress", message: "正在安装……" }) + "\n");
    const boundary = bytes.indexOf(Buffer.from("正")) + 1;
    fs.writeFileSync(operation.logPath, bytes.subarray(0, boundary));
    await vi.advanceTimersByTimeAsync(1000);
    expect(write).not.toHaveBeenCalled();
    fs.appendFileSync(operation.logPath, bytes.subarray(boundary));
    await vi.advanceTimersByTimeAsync(1000);
    expect(write).toHaveBeenCalledExactlyOnceWith("正在安装……\n");
    writeSelfUpdateJson(operation.resultPath, result);
    await vi.advanceTimersByTimeAsync(1000);
    await pending;
  });

  test("reports cancellation rather than waiting forever", async () => {
    vi.useFakeTimers();
    const { operation, lockPath } = fixture();
    const pending = waitForSelfUpdateResult(operation, vi.fn());
    const rejected = expect(pending).rejects.toThrow("cancelled");
    fs.rmSync(lockPath);
    await vi.advanceTimersByTimeAsync(1000);
    await rejected;
  });

  test("reports a dead runner without claiming the update completed", async () => {
    const { operation, pendingMarkerPath } = fixture();
    writeSelfUpdateJson(pendingMarkerPath, { phase: "running", runnerPid: 2147483646 });
    await expect(waitForSelfUpdateResult(operation, vi.fn())).rejects.toThrow("exited without a result");
  });

  test("requires a startup acknowledgement before handing off to a detached runner", async () => {
    const { operation, directory } = fixture();
    fs.writeFileSync(path.join(directory, "update-runner.mjs"), "process.send({status:'ready'}, () => { if (process.connected) process.disconnect(); });");
    const pid = await launchSelfUpdateRunner(operation.planPath);
    expect(pid).toBeGreaterThan(0);
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow());
  });

  test("reports missing and early-exiting runners instead of silently detaching", async () => {
    const { operation, directory } = fixture();
    await expect(launchSelfUpdateRunner(operation.planPath)).rejects.toThrow("before startup");
    fs.writeFileSync(path.join(directory, "update-runner.mjs"), "process.exitCode = 1;");
    await expect(launchSelfUpdateRunner(operation.planPath)).rejects.toThrow("before startup");
  });
});
