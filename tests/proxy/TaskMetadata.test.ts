import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { recordTaskMetadata } from "../../src/proxy/TaskMetadata.js";
import { StateStore } from "../../src/state/StateStore.js";

test("task metadata canonicalizes Git roots, supports user folders and excludes temporary paths", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.homedir(), ".agentbot-metadata-test-")));
  const store = new StateStore(path.join(root, "state.sqlite"));
  try {
    const project = path.join(root, "project"), nested = path.join(project, "packages", "app");
    const personal = path.join(root, "documents"), scratch = path.join(project, ".tmp");
    for (const directory of [nested, personal, scratch]) fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(nested, "package.json"), "{}");
    fs.writeFileSync(path.join(project, ".git"), "gitdir: somewhere\n");
    for (const localSessionId of ["task-a", "task-b"]) {
      store.createSession({ localSessionId, contextKey: "chat", cwd: root, agentName: "codex", status: "ready" });
    }
    const add = (directory: string, userDirectory = false) =>
      recordTaskMetadata(store, "task-a", { kind: "directory", operation: "add", directory, userDirectory }).directories;
    const first = add("project/packages/app");
    expect(first).toMatchObject([{ path: project, name: "project" }]);
    expect(add(project)).toEqual(first);
    expect(() => add(personal)).toThrow("--user-directory");
    expect(add(personal, true)).toHaveLength(2);
    expect(() => add(scratch, true)).toThrow("临时目录");
    expect(() => add(os.tmpdir(), true)).toThrow("临时目录");
    expect(recordTaskMetadata(store, "task-b", { kind: "directory", operation: "list" }).directories).toEqual([]);
    const result = recordTaskMetadata(store, "task-a", { kind: "directory", operation: "remove", key: first[0]!.id });
    expect(result.directories).toMatchObject([{ path: personal }]);
    expect(store.getSession("task-a")?.cwd).toBe(root);
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
