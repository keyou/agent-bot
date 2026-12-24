import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { monitorWindowsWorker } from "../../src/supervision/WindowsCrashMonitor.js";

const { spawn, execFile } = vi.hoisted(() => ({ spawn: vi.fn(), execFile: vi.fn() }));
vi.mock("node:child_process", () => ({ spawn, execFile }));

const env = {
  AGENT_BOT_WINDOWS_PROCDUMP: "C:\\Tools\\procdump64.exe",
  AGENT_BOT_WINDOWS_CDB: "C:\\Program Files\\Debuggers\\cdb.exe",
};
const log = vi.fn();
let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "worker-crash-monitor-"));
});
afterEach(() => {
  vi.resetAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

function start() {
  const child = Object.assign(new EventEmitter(), { pid: 4321, stdout: new EventEmitter() });
  spawn.mockReturnValueOnce(child);
  const finish = monitorWindowsWorker(1234, dir, log, env, "win32")!;
  const dump = spawn.mock.calls[0]![1].at(-1) as string;
  return { child, finish, dump };
}

test("requires Windows and an explicit local ProcDump path", () => {
  expect(monitorWindowsWorker(1234, dir, log, env, "linux")).toBeUndefined();
  expect(monitorWindowsWorker(1234, dir, log, {}, "win32")).toBeUndefined();
  expect(monitorWindowsWorker(1234, dir, log, { AGENT_BOT_WINDOWS_PROCDUMP: "procdump.exe" }, "win32")).toBeUndefined();
  expect(spawn).not.toHaveBeenCalled();
});

test("watches only the current PID for unhandled exceptions and does not dump on normal exit", () => {
  const { child, finish, dump } = start();
  expect(path.dirname(dump)).toBe(dir);
  expect(spawn).toHaveBeenCalledWith(env.AGENT_BOT_WINDOWS_PROCDUMP,
    ["-mt", "-e", "-n", "1", "-at", "10", "1234", dump], expect.objectContaining({windowsHide: true}));
  child.stdout.emit("data", Buffer.from("Press Ctrl-C to end ", "utf16le"));
  child.stdout.emit("data", Buffer.from("monitoring", "utf16le"));
  expect(log).toHaveBeenCalledWith("native_monitor_ready", { pid: 1234, monitorPid: 4321 });
  expect(finish()).toBeUndefined();
  child.emit("close", 0);
  expect(execFile).not.toHaveBeenCalled();
  expect(log).toHaveBeenCalledTimes(1);
});

test("monitor startup and incomplete dumps cannot prevent supervisor recovery", () => {
  const { child, finish, dump } = start();
  child.emit("error", new Error("not installed"));
  expect(log).toHaveBeenCalledWith("native_monitor_failed", expect.objectContaining({pid:1234}));
  fs.writeFileSync(dump, "");
  expect(finish()).toBeUndefined();
  expect(execFile).not.toHaveBeenCalled();
  expect(log).toHaveBeenCalledWith("native_dump_failed", expect.objectContaining({pid:1234}));
});

test("records the exact dump before offline symbolization and rotates only managed dump pairs", () => {
  const { child, finish, dump } = start();
  const previous = ["worker-1000000000000-1234.dmp", "worker-1000000000001-42.dmp", "worker-1000000000002-12.dmp"];
  for (const file of [...previous,"manual.dmp"]) {
    fs.writeFileSync(path.join(dir,file), "MDMP");
    fs.writeFileSync(path.join(dir,file+".txt"), "previous");
  }
  fs.writeFileSync(dump, "MDMP");
  child.emit("close", 1);
  expect(finish()).toBe(dump);
  expect(fs.existsSync(path.join(dir,previous[0]!))).toBe(false);
  expect(fs.existsSync(path.join(dir,previous[0]!+".txt"))).toBe(false);
  expect(fs.existsSync(path.join(dir,previous[1]!))).toBe(true);
  expect(fs.existsSync(path.join(dir,"manual.dmp"))).toBe(true);
  const [program, args, , done] = execFile.mock.calls[0]!;
  expect(program).toBe(env.AGENT_BOT_WINDOWS_CDB);
  expect(args).toEqual(expect.arrayContaining(["-sins","-noshell","-z",dump]));
  const trace = "ExceptionCode: c0000409\nCall Site\n00 addon!example\n";
  done(null, trace);
  expect(fs.readFileSync(dump+".txt", "utf8")).toBe(trace);
  expect(log).not.toHaveBeenCalledWith("native_monitor_stopped", expect.anything());
});
