import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { expect, test, vi } from "vitest";
import { workspaceFileManager } from "../../src/local-files/WorkspaceFileManager.js";

vi.mock("node:child_process", async (original) => ({
  ...await original<typeof import("node:child_process")>(), spawn: vi.fn(),
}));

function nextChild() {
  const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
  vi.mocked(spawn).mockReturnValueOnce(child as unknown as ChildProcess);
  return child;
}

test("selects a Windows path with Explorer and does not wait for the window to close", async () => {
  const manager = workspaceFileManager("win32")!;
  expect(manager.label).toBe("在资源管理器中显示");
  const file = "C:\\project\\a b,中文 & c.txt", child = nextChild();
  const result = manager.show(file, true);
  expect(spawn).toHaveBeenLastCalledWith(expect.stringMatching(/\\explorer\.exe$/i), ["/select,", file], { stdio: "ignore" });
  child.emit("spawn");
  await result;
  expect(child.unref).toHaveBeenCalledOnce();
});

test("reveals in Finder, opening only the folder when the file was deleted", async () => {
  const manager = workspaceFileManager("darwin")!;
  expect(manager.label).toBe("在访达中显示");
  const file = "/repo/a b.txt", child = nextChild();
  const result = manager.show(file, true);
  expect(spawn).toHaveBeenLastCalledWith("/usr/bin/open", ["-R", file], { stdio: "ignore" });
  child.emit("exit", 0);
  await result;
  const folder = nextChild(), fallback = manager.show("/repo", false);
  expect(spawn).toHaveBeenLastCalledWith("/usr/bin/open", ["/repo"], { stdio: "ignore" });
  folder.emit("exit", 1);
  await expect(fallback).rejects.toThrow("访达");
  expect(workspaceFileManager("linux")).toBeUndefined();
});
