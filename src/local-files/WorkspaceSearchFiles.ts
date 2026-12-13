import { spawn } from "node:child_process";
import { promises as fs, lstatSync } from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";
import { Minimatch } from "minimatch";
import { resolveWorkspacePath } from "./WorkspaceFiles.js";
import type { SearchOptions, PathResults } from "./WorkspaceProjectSearch.js";

export const fileKey = (name: string) => process.platform === "win32" ? name.toLowerCase() : name;
export const gitArgs = ["--no-pager", "--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", "core.quotepath=false"];
export const rgArgs = ["--no-config", "--hidden", "--no-ignore-dot", "--no-follow", "-g", "!.git",
  "-j", String(Math.min(12, availableParallelism()))];
const env: NodeJS.ProcessEnv = { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1", LC_ALL: "C" };
for (const key of Object.keys(env)) if (/^GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|CONFIG.*)$/u.test(key)) delete env[key];

export function regularFile(root: string, name: string) {
  try {
    const entry = resolveWorkspacePath(root, name);
    return lstatSync(entry).isFile() ? entry : undefined;
  } catch { return; }
}

export function searchFilter(options: SearchOptions) {
  const parse = (patterns: string) => {
    const parts = patterns.split(/[,，]/u).map(s => s.trim().replaceAll("\\", "/").replace(/^\.\//u, "")).filter(Boolean);
    if (parts.length > 32) throw new Error("搜索范围最多可填 32 项。");
    return parts.map(part => {
      if (part.startsWith("/") || part.split("/").includes("..") || /^[a-z]:/iu.test(part)) throw new Error("请使用项目内的相对路径。");
      if (part.endsWith("/") && !part.includes("*")) return (file: string) => fileKey(file).startsWith(fileKey(part));
      const glob = new Minimatch(part.endsWith("/") ? part + "**" : part,
        { dot: true, nocomment: true, nonegate: true, noext: true, nobrace: true, nocase: process.platform === "win32", platform: "linux" });
      return (file: string) => glob.match(file);
    });
  };
  const include = parse(options.include), exclude = parse(options.exclude);
  return (file: string) => !exclude.some(test => test(file)) && (!include.length || include.some(test => test(file)));
}

// Split at record boundaries, even when the underlying pipe splits a UTF-8 character.
// git grep -z has three NUL-delimited fields before the matching line.
export async function records(root: string, bin: string, args: string[], signal: AbortSignal,
  format: "paths" | "grep" | "lines", read: (record: string) => void | Promise<void>) {
  signal.throwIfAborted();
  resolveWorkspacePath(root);
  const child = spawn(bin, args, { cwd: root, windowsHide: true, env, stdio: ["ignore", "pipe", "pipe"] });
  let error = "", failure: Error | undefined;
  const closed = new Promise<number>((resolve) => {
    child.once("error", reason => { failure = reason; });
    child.once("close", code => resolve(code ?? -1));
  });
  const stop = () => { child.kill(); };
  signal.addEventListener("abort", stop, { once: true });
  child.stderr.on("data", chunk => { if (error.length < 4096) error += chunk; });
  child.stdout.setEncoding("utf8");
  const separator = format === "paths" ? "\0" : "\n";
  let tail = "";
  try {
    for await (const chunk of child.stdout) {
      signal.throwIfAborted();
      const data = tail + chunk;
      let start = 0;
      while (start < data.length) {
        let at = start;
        if (format === "grep") {
          for (let i = 0; i < 3; i++) {
            at = data.indexOf("\0", at);
            if (at < 0) break;
            at++;
          }
          if (at < 0) break;
        }
        const end = data.indexOf(separator, at);
        if (end < 0) break;
        const wait = read(data.slice(start, end));
        if (wait) await wait;
        start = end + 1;
      }
      tail = data.slice(start);
      if (tail.length > 4 * 1024 * 1024) throw new Error("搜索结果中有超长行，请缩小搜索范围。");
    }
    const code = await closed;
    signal.throwIfAborted();
    if (failure) throw failure;
    if (tail) await read(tail);
    return { code, error };
  } finally {
    signal.removeEventListener("abort", stop);
    if (child.exitCode === null) stop();
  }
}

async function repository(root: string, signal: AbortSignal) {
  try {
    const result = await records(root, "git", [...gitArgs, "rev-parse", "--show-toplevel"], signal, "lines", () => {});
    if (!result.code) return true;
    if (/not a git repository/iu.test(result.error)) return false;
    throw new Error("无法确认 Git 搜索范围。");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    for (let dir = root; ; dir = path.dirname(dir)) {
      if (lstatSync(path.join(dir, ".git"), { throwIfNoEntry: false })) throw new Error("需要 Git 才能确认此项目的搜索范围。");
      if (path.dirname(dir) === dir) return false;
    }
  }
}

async function ripgrep(root: string, disabled: boolean, signal: AbortSignal) {
  if (disabled) return;
  try {
    const { rgPath } = await import("@vscode/ripgrep");
    if (!(await records(root, rgPath, ["--version"], signal, "lines", () => {})).code) return rgPath;
  } catch { signal.throwIfAborted(); }
}

export async function* localFiles(root: string, signal: AbortSignal, dir = ""): AsyncGenerator<string> {
  const handle = await fs.opendir(resolveWorkspacePath(root, dir));
  for await (const item of handle) {
    signal.throwIfAborted();
    if (item.name.toLowerCase() === ".git" || item.isSymbolicLink()) continue;
    const entry = dir ? dir + "/" + item.name : item.name;
    if (item.isDirectory()) yield* localFiles(root, signal, entry);
    else if (item.isFile()) yield entry;
  }
}

export class SearchFiles {
  readonly controller = new AbortController();
  readonly created = Date.now();
  readonly git: Promise<boolean>;
  readonly rg: Promise<string | undefined>;
  private readonly pathsByKey = new Map<string, number>();
  private readonly names: string[] = [];
  private readonly others: string[] = [];
  private trackedRead?: Promise<void>;
  private othersRead?: Promise<void>;
  othersReady = false;
  private missingRead?: Promise<string[]>;

  constructor(readonly root: string, disabled: boolean) {
    this.git = repository(root, this.controller.signal);
    this.rg = ripgrep(root, disabled, this.controller.signal);
    // A query can be rejected by validation before either probe is needed.
    void Promise.allSettled([this.git, this.rg]);
  }

  private async enumerate(untracked: boolean) {
    const signal = this.controller.signal;
    const add = (file: string) => {
      if (!file || file.endsWith("/") || file.includes("\ufffd")) return;
      const key = fileKey(file);
      if (this.pathsByKey.has(key)) return;
      this.pathsByKey.set(key, this.names.length);
      this.names.push(file);
      if (untracked) this.others.push(file);
    };
    if (await this.git) {
      const args = untracked ? ["--others", "--exclude-standard"] : ["--cached"];
      const result = await records(this.root, "git", [...gitArgs, "ls-files", "-z", "--deduplicate", ...args, "--", "."], signal, "paths", add);
      if (result.code) throw new Error("读取 Git 文件清单失败。");
    } else if (!untracked) {
      for await (const item of localFiles(this.root, signal)) add(item);
    }
  }

  tracked() { return this.trackedRead ??= this.enumerate(false); }
  untracked() { return this.othersRead ??= this.enumerate(true).then(() => { this.othersReady = true; }); }
  otherNames() { return this.others.values(); }
  has(name: string) { return this.pathsByKey.has(fileKey(name)); }
  missing(rg: string) { return this.missingRead ??= this.difference(rg); }

  private async difference(rg: string) {
    await Promise.all([this.tracked(), this.untracked()]);
    const visited = new Uint8Array(this.names.length);
    const result = await records(this.root, rg, [...rgArgs, "--files", "-0", "."], this.controller.signal, "paths",
      entry => {
        const index = this.pathsByKey.get(fileKey(entry.split(path.sep).join("/").replace(/^\.\//u, "")));
        if (index !== undefined) visited[index] = 1;
      });
    if (result.code > 1) throw new Error("未能完整校验搜索范围。");
    return this.names.filter((_, index) => !visited[index]);
  }

  paths(query: string): PathResults {
    const q = query.replaceAll("\\", "/").toLowerCase();
    const buckets: string[][] = [[], [], [], []];
    let count = 0;
    for (const [key, index] of this.pathsByKey) {
      const file = this.names[index]!;
      const value = process.platform === "win32" ? key : file.toLowerCase();
      if (!value.includes(q)) continue;
      const name = value.slice(value.lastIndexOf("/") + 1);
      const list = buckets[name === q || value === q ? 0 : name.startsWith(q) ? 1 : name.includes(q) ? 2 : 3]!;
      count++;
      if (list.length >= 300 && list[299]!.length <= file.length) continue;
      let low = 0, high = list.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (list[mid]!.length <= file.length) low = mid + 1; else high = mid;
      }
      list.splice(low, 0, file);
      if (list.length > 300) list.pop();
    }
    const entries: PathResults["entries"] = [];
    for (const file of buckets.flat()) {
      if (regularFile(this.root, file)) entries.push({ path: file, name: path.posix.basename(file), directory: false });
      if (entries.length >= 300) break;
    }
    return { type: "paths", entries, truncated: count > 300 };
  }
}
