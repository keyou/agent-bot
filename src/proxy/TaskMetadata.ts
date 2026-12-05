import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { agentBotHome, resolveUserPath } from "../config/paths.js";
import type { StateStore } from "../state/StateStore.js";

export const TASK_DIRECTORY_KIND = "directory";
export const taskDirectoryId = z.string().regex(/^[a-f0-9]{32}$/u);
const commandSchema = z.discriminatedUnion("operation", [
  z.object({ kind: z.literal(TASK_DIRECTORY_KIND), operation: z.literal("list") }),
  z.object({ kind: z.literal(TASK_DIRECTORY_KIND), operation: z.literal("add"),
    directory: z.string().min(1).max(2048).regex(/^[^\x00-\x1f\x7f]+$/u), userDirectory: z.boolean() }),
  z.object({ kind: z.literal(TASK_DIRECTORY_KIND), operation: z.literal("remove"), key: taskDirectoryId }),
]);
export type TaskMetadataCommand = z.infer<typeof commandSchema>;

const projectFiles = ["package.json", "pyproject.toml", "go.mod", "Cargo.toml", "pom.xml", "settings.gradle", "settings.gradle.kts"];
const excludedComponents = new Set([".git", ".tmp", "tmp", "temp", "node_modules", ".cache"]);
const MAX_DIRECTORIES = 32;

function physicalPath(directory: string): string {
  try { return fs.realpathSync(directory); } catch { return directory; }
}

function inDirectory(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep));
}

function eligibleDirectory(directory: string): boolean {
  const { root } = path.parse(directory);
  if (directory === root || inDirectory(directory, os.homedir())) return false;
  if (directory.slice(root.length).split(path.sep).some((part) => excludedComponents.has(part.toLowerCase()))) return false;
  return ![os.tmpdir(), agentBotHome()].some((base) => inDirectory(physicalPath(path.resolve(base)), directory));
}

function projectDirectory(input: string, cwd: string, userDirectory: boolean): string {
  const requested = resolveUserPath(input, cwd);
  const directory = fs.realpathSync(requested);
  if (!eligibleDirectory(requested) || !eligibleDirectory(directory) || !fs.statSync(directory).isDirectory()) {
    throw new Error("请选择项目根目录或任务使用的用户目录。临时目录和运行数据目录不能登记。");
  }
  let marked: string | undefined;
  for (let ancestor = directory; eligibleDirectory(ancestor); ancestor = path.dirname(ancestor)) {
    const git = fs.lstatSync(path.join(ancestor, ".git"), { throwIfNoEntry: false });
    if (git?.isDirectory() || git?.isFile()) return ancestor;
    if (!marked && (fs.statSync(path.join(ancestor, ".vscode"), { throwIfNoEntry: false })?.isDirectory()
      || projectFiles.some((file) => fs.statSync(path.join(ancestor, file), { throwIfNoEntry: false })?.isFile()))) {
      marked = ancestor;
    }
  }
  if (marked) return marked;
  if (userDirectory) return directory;
  throw new Error("未找到 Git 或项目根目录标记。若这是任务使用的用户目录，请指定 --user-directory。");
}

export function listTaskDirectories(store: StateStore, taskId: string) {
  return store.listTaskMetadata(taskId, TASK_DIRECTORY_KIND)
    .map(({ key, value }) => ({ id: key, name: path.basename(value), path: value }));
}

export function recordTaskMetadata(store: StateStore, taskId: string, input: TaskMetadataCommand) {
  const task = store.getSession(taskId);
  if (!task) throw new Error("任务不存在。");
  const command = commandSchema.parse(input);
  if (command.operation === "add") {
    const directory = projectDirectory(command.directory, task.cwd, command.userDirectory);
    if (directory.length > 2048) throw new Error("目录路径太长。");
    const normalized = process.platform === "win32" ? directory.toLowerCase() : directory;
    const key = createHash("sha256").update(normalized).digest("hex").slice(0, 32);
    if (!store.getTaskMetadata(taskId, command.kind, key) && listTaskDirectories(store, taskId).length >= MAX_DIRECTORIES) {
      throw new Error(`每个任务最多可登记 ${MAX_DIRECTORIES} 个目录。`);
    }
    store.setTaskMetadata(taskId, command.kind, key, directory);
  } else if (command.operation === "remove") {
    if (!store.removeTaskMetadata(taskId, command.kind, command.key)) throw new Error("任务中没有该目录记录。");
  }
  return { directories: listTaskDirectories(store, taskId) };
}
