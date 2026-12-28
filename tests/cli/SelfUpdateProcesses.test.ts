import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { forceTerminateUpdateProcesses, runNpmCommand, validateInstalledPackage } from "../../src/cli/SelfUpdateRunner.js";

vi.mock("node:child_process", async (importOriginal) => ({
  ...await importOriginal<typeof import("node:child_process")>(),
  spawnSync: vi.fn(),
}));

const platformDescriptor = Object.getOwnPropertyDescriptor(process, "platform")!;
const cwd = path.resolve("update work directory");
const npmCli = path.join(cwd, "npm", "bin", "npm-cli.js");

beforeEach(() => {
  vi.mocked(spawnSync).mockReset().mockReturnValue({
    pid: 123, status: 0, signal: null, output: [null, "command output", "command warning"],
    stdout: "command output", stderr: "command warning",
  });
  vi.stubEnv("npm_execpath", npmCli);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  Object.defineProperty(process, "platform", platformDescriptor);
});

describe("hidden self-update commands", () => {
  test("force terminates only the recorded PIDs, never its own process or the entire tree", async () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    vi.spyOn(process, "kill").mockReturnValue(true);
    await forceTerminateUpdateProcesses([200, 100, 200, process.pid, 0, -1]);
    expect(spawnSync).toHaveBeenCalledTimes(2);
    expect(spawnSync).toHaveBeenNthCalledWith(1, "taskkill.exe", ["/F", "/PID", "200"], expect.objectContaining({ windowsHide: true, shell: false }));
    expect(spawnSync).toHaveBeenNthCalledWith(2, "taskkill.exe", ["/F", "/PID", "100"], expect.any(Object));
  });

  test("reports force termination permission failures rather than installing over live files", async () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    vi.spyOn(process, "kill").mockReturnValue(true);
    vi.mocked(spawnSync).mockReturnValue({ pid: 123, status: 1, signal: null, output: [], stdout: "", stderr: "Access is denied" });
    await expect(forceTerminateUpdateProcesses([200])).rejects.toThrow("Access is denied");
  });
  test.each([
    ["view", "@keyou007/agent-bot@latest", "version", "--json"],
    ["install", "--global", path.join(cwd, "candidate package.tgz")],
    ["pack", "--ignore-scripts", path.join(cwd, "backup package")],
  ])("hides npm through its Node entry point for %s", (...args) => {
    Object.defineProperty(process, "platform", { value: "win32" });
    vi.spyOn(fs, "existsSync").mockImplementation((candidate) => candidate === npmCli);

    expect(runNpmCommand(args, cwd)).toEqual({
      status: 0, stdout: "command output", stderr: "command warning",
    });
    expect(spawnSync).toHaveBeenCalledExactlyOnceWith(process.execPath, [npmCli, ...args], {
      cwd, env: process.env, encoding: "utf8", maxBuffer: 32 * 1024 * 1024, windowsHide: true,
      timeout: 300_000, killSignal: "SIGKILL",
    });
  });

  test("fails clearly on Windows without an npm JS entry instead of using an unsafe shell", () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    vi.spyOn(fs, "existsSync").mockReturnValue(false);
    expect(runNpmCommand(["root", "--global"], cwd)).toMatchObject({ status: 1, stderr: expect.stringContaining("Cannot locate npm-cli.js") });
    expect(spawnSync).not.toHaveBeenCalled();
  });

  test("keeps the non-Windows npm fallback hidden and shell-free", () => {
    Object.defineProperty(process, "platform", { value: "linux" });
    vi.spyOn(fs, "existsSync").mockReturnValue(false);
    const args = ["root", "--global"];

    runNpmCommand(args, cwd);

    expect(spawnSync).toHaveBeenCalledExactlyOnceWith("npm", args, {
      cwd, env: process.env, encoding: "utf8", maxBuffer: 32 * 1024 * 1024,
      windowsHide: true, timeout: 300_000, killSignal: "SIGKILL",
    });
  });

  test("hides both package-validation probes and retains their captured output", () => {
    vi.spyOn(fs, "readFileSync").mockReturnValue(JSON.stringify({ name: "@keyou007/agent-bot", version: "1.2.3" }));
    vi.spyOn(fs, "existsSync").mockReturnValue(true);
    vi.mocked(spawnSync)
      .mockReturnValueOnce({ pid: 123, status: 0, signal: null, output: [], stdout: "1.2.3\n", stderr: "" })
      .mockReturnValueOnce({ pid: 124, status: 0, signal: null, output: [], stdout: "agentbot --help", stderr: "" });

    expect(() => validateInstalledPackage(cwd, "@keyou007/agent-bot", "1.2.3")).not.toThrow();

    expect(spawnSync).toHaveBeenCalledTimes(2);
    for (const [index, flag] of ["--version", "--help"].entries()) {
      expect(spawnSync).toHaveBeenNthCalledWith(index + 1, process.execPath, [path.join(cwd, "dist", "cli.js"), flag], {
        cwd, env: process.env, encoding: "utf8", maxBuffer: 32 * 1024 * 1024, windowsHide: true,
        timeout: 90_000, killSignal: "SIGKILL",
      });
    }
  });

  test.each([true, false])("preserves spawn failures when npm has a JS entry: %s", (hasEntry) => {
    Object.defineProperty(process, "platform", { value: hasEntry ? "win32" : "linux" });
    vi.spyOn(fs, "existsSync").mockImplementation((candidate) => hasEntry && candidate === npmCli);
    const error = new Error("spawn failed");
    vi.mocked(spawnSync).mockReturnValue({
      pid: 0, status: null, signal: null, output: [], stdout: "", stderr: "permission denied", error,
    });

    expect(runNpmCommand(["install", "--global", "candidate.tgz"], cwd)).toEqual({
      status: 1, stdout: "", stderr: "permission denied", error,
    });
    expect(spawnSync).toHaveBeenCalledWith(expect.any(String), expect.any(Array), expect.objectContaining({ windowsHide: true }));
  });

  test("never treats a signal-terminated command as successful", () => {
    vi.spyOn(fs, "existsSync").mockImplementation((candidate) => candidate === npmCli);
    vi.mocked(spawnSync).mockReturnValue({ pid: 123, status: null, signal: "SIGTERM", output: [], stdout: "", stderr: "" });
    expect(runNpmCommand(["install", "--global", "candidate.tgz"], cwd)).toMatchObject({ status: 1, error: expect.objectContaining({ message: "Command terminated by SIGTERM." }) });
  });
});
