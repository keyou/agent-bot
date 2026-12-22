import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { resolveUserPath } from "../config/paths.js";

const runFile = promisify(execFile);
const PAGE_SIZE = 100;
const PRELOAD_LIMIT = 300;
const SEARCH_SCAN_LIMIT = 20_000;
const MAX_GIT_BYTES = 4 * 1024 * 1024;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_PAGED_DIFF_BYTES = 16 * 1024 * 1024;
export type WorkspaceDiffMode = "all" | "staged" | "unstaged";
export class WorkspaceError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

export function within(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep));
}

function gitInternal(root: string, target: string): boolean {
  return path.relative(root, target).split(path.sep).some((part) => (process.platform === "win32" ? part.toLowerCase() : part) === ".git");
}

export function resolveWorkspacePath(root: string, entry = "", allowMissing = false): string {
  if (entry.includes("\0") || path.isAbsolute(entry) || (process.platform === "win32" && entry.includes(":")))
    throw new WorkspaceError("文件路径无效。", 403);
  const target = path.resolve(root, entry);
  if (!within(root, target) || gitInternal(root, target))
    throw new WorkspaceError("不能访问项目范围之外或 Git 内部的文件。", 403);
  if (path.resolve(fs.realpathSync(root)) !== path.resolve(root))
    throw new WorkspaceError("项目根目录已改变，请重新打开工作台链接。", 403);
  let ancestor = target;
  while (!fs.existsSync(ancestor)) {
    if (!allowMissing || ancestor === root) throw new WorkspaceError("文件不存在，可能已被移动或删除。", 404);
    ancestor = path.dirname(ancestor);
  }
  const physical = path.resolve(fs.realpathSync(ancestor), path.relative(ancestor, target));
  if (!within(root, physical) || gitInternal(root, physical))
    throw new WorkspaceError("这个链接指向项目范围之外或 Git 内部，未读取文件。", 403);
  return target;
}

function paginate<T>(entries: T[], requestedPage: number) {
  const totalPages = Math.max(1, Math.ceil(entries.length / PAGE_SIZE));
  const page = Math.min(requestedPage, totalPages - 1);
  return { entries: entries.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE), total: entries.length, page, totalPages };
}

function directoryNode(root: string, directory: string, name: string) {
  const absolute = path.join(directory, name), relative = path.relative(root, absolute).split(path.sep).join("/");
  try {
    resolveWorkspacePath(root, relative);
    const stat = fs.statSync(absolute);
    return { name, path: relative, directory: stat.isDirectory(), blocked: !stat.isDirectory() && !stat.isFile() };
  } catch (error) {
    return { name, path: relative, directory: false, blocked: true, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function listProjectDirectories(address: string, page: number, { includeFiles = false, query = "" } = {}) {
  const { root } = await resolveWorkspaceDirectoryAddress(address, { directoryOnly: true });
  let directories: fs.Dirent[];
  try {
    directories = await fs.promises.readdir(root, { withFileTypes: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EPERM" || code === "EACCES") throw new WorkspaceError("没有读取该目录的权限。", 403);
    throw new WorkspaceError("无法读取该目录。", 404);
  }
  const needle = query.toLowerCase();
  const entries = directories.filter(item => (item.isDirectory() || (includeFiles && item.isFile()))
    && item.name.toLowerCase().includes(needle) && !gitInternal(root, path.join(root, item.name)))
    .map(item => ({ name: item.name, directory: item.isDirectory(), path: path.join(root, item.name) }))
    .sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name, undefined, { numeric: true }));
  const parent = path.dirname(root);
  if (includeFiles && parent !== root && "..".includes(needle)) entries.unshift({ name: "..", directory: true, path: parent });
  return paginate(entries, page);
}

export function readWorkspaceDirectory(root: string, entry: string, page: number) {
  const directory = resolveWorkspacePath(root, entry);
  if (!fs.statSync(directory).isDirectory()) throw new WorkspaceError("这不是目录。");
  const entries = fs.readdirSync(directory, { withFileTypes: true }).filter((item) => item.name !== ".git")
    .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name, undefined, { numeric: true }));
  const result = paginate(entries, page);
  return { ...result, entries: result.entries.map((item) => directoryNode(root, directory, item.name)) };
}

export async function readWorkspaceTree(root: string, query = "") {
  resolveWorkspacePath(root);
  const entries: ReturnType<typeof directoryNode>[] = [], pending = [root];
  const normalized = query.trim().replaceAll("\\", "/").toLowerCase();
  const limit = normalized ? SEARCH_SCAN_LIMIT : PRELOAD_LIMIT + 1, deadline = Date.now() + 1000;
  let scanned = 0, truncated = false;
  if (normalized.includes("/")) {
    const prefix = query.trim().replaceAll("\\", "/").slice(0, query.trim().replaceAll("\\", "/").lastIndexOf("/"));
    const directory = resolveWorkspacePath(root, prefix, true);
    if (fs.statSync(directory, { throwIfNoEntry: false })?.isDirectory()) pending[0] = directory;
  }
  scan: while (pending.length) {
    const directory = pending.shift()!;
    resolveWorkspacePath(root, path.relative(root, directory));
    let handle: fs.Dir;
    try { handle = await fs.promises.opendir(directory); }
    catch (error) {
      if (!normalized && ["EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) { truncated = true; break; }
      throw error;
    }
    for await (const item of handle) {
      if (item.name.toLowerCase() === ".git") continue;
      if (++scanned > limit || Date.now() > deadline) { truncated = true; break scan; }
      const node = directoryNode(root, directory, item.name);
      if (!normalized && node.directory && item.isSymbolicLink()) { truncated = true; break scan; }
      if (!normalized || node.path.toLowerCase().includes(normalized)) entries.push(node);
      if (normalized && entries.length >= PRELOAD_LIMIT) { truncated = true; break scan; }
      if (node.directory && !node.blocked && !item.isSymbolicLink()) pending.push(path.join(directory, item.name));
    }
  }
  return normalized ? { entries, truncated, scanned } : { preloaded: truncated || entries.length > PRELOAD_LIMIT ? undefined : entries };
}

export async function readWorkspaceAddress(root: string, entry: string, query?: string) {
  if (entry.length > 4096) throw new WorkspaceError("文件路径过长。");
  entry = entry.replaceAll("\\", "/");
  let exact: string | undefined;
  try {
    const file = resolveWorkspacePath(root, entry);
    if (fs.statSync(file).isFile()) exact = path.relative(root, file).split(path.sep).join("/");
  } catch (error) {
    if (!(error instanceof WorkspaceError && error.status === 404)) throw error;
  }
  const data = query ? await readWorkspaceTree(root, query) : { entries: [], truncated: false };
  const matches = (data.entries ?? []).filter(item => !item.directory && !item.blocked).sort((a,b) => a.path.localeCompare(b.path,undefined,{numeric:true})), entries = matches.slice(0, 20);
  if (exact) {
    const requested = exact, existing = entries.find(item => process.platform === "win32" ? item.path.toLowerCase() === requested.toLowerCase() : item.path === requested);
    if (existing) exact = existing.path;
    else entries.unshift(directoryNode(root, path.dirname(path.join(root, exact)), path.basename(exact)));
  }
  return { exact, entries: entries.slice(0, 20), truncated: data.truncated || matches.length > 20 };
}

async function readOnlyGit(cwd: string, mode: "worktree" | "metadata" | "history" | "baseline" = "worktree") {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" };
  for (const name of Object.keys(env)) {
    if (/^GIT_(?:DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|CONFIG.*)$/u.test(name)) delete env[name];
  }
  if (mode === "history" || mode === "baseline") Object.assign(env, { GIT_NO_REPLACE_OBJECTS: "1", GIT_NO_LAZY_FETCH: "1" });
  const args = ["--no-pager", "--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", "core.quotepath=false"];
  const signal = AbortSignal.timeout(10_000);
  const git = async (command: string[], input?: string, maxBuffer = MAX_GIT_BYTES): Promise<{ stdout: Buffer; stderr: string; code: number }> => {
    resolveWorkspacePath(cwd);
    try {
      const pending = runFile("git", [...args, ...command], { cwd, env, signal, windowsHide: true,
        maxBuffer, encoding: "buffer" });
      // execFile reports child failures, including a closed input pipe.
      pending.child.stdin?.on("error", () => {});
      pending.child.stdin?.end(input);
      const result = await pending;
      return { stdout: result.stdout, stderr: "", code: 0 };
    } catch (error) {
      const failure = error as { code?: unknown; stdout?: Buffer; stderr?: Buffer };
      if (typeof failure.code === "number") return { stdout: failure.stdout ?? Buffer.alloc(0),
        stderr: failure.stderr?.toString("utf8") ?? "", code: failure.code };
      if (failure.code === "ENOENT") throw new WorkspaceError("未找到 Git，请在主机安装 Git 后重试。", 503);
      if (failure.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" && command[0] === "cat-file" && command[1] === "blob")
        throw new WorkspaceError(`文件版本超过 ${maxBuffer / 1024 / 1024} MiB，无法生成完整 Diff。`, 413);
      throw new WorkspaceError("Git 读取失败：" + (error instanceof Error ? error.message : String(error)), 502);
    }
  };
  if (mode === "history" || mode === "metadata") return git;
  const filters = await git(["config", "--null", "--name-only", "--get-regexp", "^filter\\..*\\.(clean|process|required)$"]);
  if (filters.code !== 0 && filters.code !== 1) throw new WorkspaceError("读取 Git 配置失败：" + filters.stderr, 502);
  const names = gitText(filters.stdout).split("\0").filter(Boolean);
  if (names.length > 128 || names.some((name) => !/^filter\.[^\r\n]+\.(?:clean|process|required)$/u.test(name)))
    throw new WorkspaceError("Git filter 配置过多或无效，未执行仓库配置的外部程序。", 502);
  for (const name of names) args.push("-c", name + "=" + (name.endsWith(".required") ? "false" : ""));
  return git;
}

function gitText(value: Buffer): string { return new TextDecoder("utf-8", { fatal: true }).decode(value); }

export const WORKSPACE_COMMIT_ID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;
export const WORKSPACE_INDEX_BASELINE = "INDEX";
export function workspaceCommitRange(baseline?: string) {
  if (!baseline?.includes("..")) return;
  const [start, end, extra] = baseline.split("..");
  if (start && end && extra === undefined && start.length === end.length && WORKSPACE_COMMIT_ID.test(start) && WORKSPACE_COMMIT_ID.test(end))
    return { start, end };
}
const GRAPH_PAGE_SIZE = 50;
const RANGE_PAGE_SIZE = 4096;

async function workspaceHistory(root: string) {
  const git = await readOnlyGit(root, "history");
  const repository = await git(["rev-parse", "--show-toplevel"]);
  if (repository.code !== 0) return undefined;
  return { git, repoRoot: fs.realpathSync.native(gitText(repository.stdout).trimEnd()), scope: fs.realpathSync.native(root) };
}

export async function readWorkspaceGitGraph(root: string, page: number, branch?: string) {
  const history = await workspaceHistory(root);
  if (!history) return { commits: [], more: false, notice: "这个目录不在 Git 仓库中。" };
  const { git, repoRoot, scope } = history;
  const [head, refList, current] = await Promise.all([
    git(["rev-parse", "--verify", "--quiet", "HEAD"]),
    git(["for-each-ref", "--format=%(refname)%09%(symref)%09%(objectname)",
      ...(branch === undefined ? ["refs/remotes/*/HEAD"] : ["refs/heads", "refs/remotes"])]),
    branch === undefined ? undefined : git(["symbolic-ref", "--quiet", "--short", "HEAD"]),
  ]);
  if (head.code > 1) throw new WorkspaceError("读取 Git HEAD 失败：" + head.stderr.trim(), 502);
  if (branch !== undefined && refList.code !== 0) throw new WorkspaceError("读取 Git 分支失败：" + refList.stderr.trim(), 502);
  const refs = refList.code === 0 ? gitText(refList.stdout).trimEnd().split("\n").flatMap((line) => {
    const [ref, target, id] = line.split("\t");
    return ref && id && WORKSPACE_COMMIT_ID.test(id) ? [{ ref, target, id }] : [];
  }) : [];
  const remoteDefaults = refs.filter(({ ref, target }) =>
    ref.startsWith("refs/remotes/") && ref.endsWith("/HEAD") && target?.startsWith("refs/remotes/"));
  const defaultBranch = remoteDefaults.find(({ ref }) => ref === "refs/remotes/origin/HEAD")
    ?? (remoteDefaults.length === 1 ? remoteDefaults[0] : undefined);
  const branchRefs = refs.filter(({ target }) => !target);
  const selected = branchRefs.find(({ ref }) => ref === branch);
  const selectedBranch = branch === undefined || branch === "all" ? branch : selected?.ref ?? "HEAD";
  const branchInfo = branch === undefined ? {} : {
    selectedBranch,
    currentBranch: current?.code === 0 ? gitText(current.stdout).trimEnd() : "分离 HEAD",
    branches: branchRefs.map(({ ref }) => ({ ref, name: ref.replace(/^refs\/(?:heads|remotes)\//u, "") })),
  };
  const headId = head.code === 0 ? gitText(head.stdout).trim() : undefined;
  if (selectedBranch === "HEAD" && !headId) return { commits: [], more: false, ...branchInfo };
  const revisions = selected ? [selected.id] : selectedBranch === "HEAD" ? [headId!] :
    ["--branches", "--remotes", "--tags", ...(headId ? [headId] : [])];
  const result = await git(["log", "--topo-order", "--full-history", "--parents", "--no-patch", "--no-show-signature", "--no-notes",
    "--decorate=full", "--decorate-refs=HEAD", "--decorate-refs=refs/heads/*", "--decorate-refs=refs/remotes/*", "--decorate-refs=refs/tags/*",
    "--format=%H%x00%P%x00%ct%x00%an%x00%D%x00%s", "-z", `--max-count=${GRAPH_PAGE_SIZE + 1}`, `--skip=${page * GRAPH_PAGE_SIZE}`,
    ...revisions, "--", ...(scope === repoRoot ? [] : ["."])]);
  if (result.code !== 0) {
    if (head.code === 1 && result.stderr.includes("does not have any commits yet")) return { commits: [], more: false, ...branchInfo };
    throw new WorkspaceError("读取提交记录失败：" + result.stderr.trim(), 502);
  }
  const fields = result.stdout.toString("utf8").split("\0");
  const commits = [];
  for (let index = 0; index + 5 < fields.length; index += 6) {
    const [id, parents, timestamp, author, decorations, subject] = fields.slice(index, index + 6) as [string,string,string,string,string,string];
    const refs = decorations.split(", ").filter(Boolean).map((ref) => {
      const head = ref.startsWith("HEAD -> ") || ref === "HEAD";
      const value = ref.replace(/^HEAD -> /u, "");
      const kind = value.startsWith("tag: ") ? "tag" : value.startsWith("refs/remotes/") ? "remote" : "branch";
      return { name: value.replace(/^(?:tag: )?refs\/(?:heads|remotes|tags)\//u, ""), kind, head };
    });
    commits.push({ id, parents: parents.split(" ").filter(Boolean), timestamp: Number(timestamp), author, subject, refs,
      defaultBranch: defaultBranch?.id === id ? defaultBranch.target?.slice("refs/remotes/".length) : undefined });
  }
  return { commits: commits.slice(0, GRAPH_PAGE_SIZE), more: commits.length > GRAPH_PAGE_SIZE, ...branchInfo };
}

export async function readWorkspaceGitRange(root: string, page: number, baseline?: string) {
  const range = workspaceCommitRange(baseline);
  if (!range || !Number.isSafeInteger(page * RANGE_PAGE_SIZE)) throw new WorkspaceError("提交范围无效。");
  const history = await workspaceHistory(root);
  if (!history) throw new WorkspaceError("这个目录不在 Git 仓库中。", 404);
  const { git, scope, repoRoot } = history;
  const result = await git(["rev-list", "--full-history", `--max-count=${RANGE_PAGE_SIZE + 1}`, `--skip=${page * RANGE_PAGE_SIZE}`,
    range.end, "^" + range.start, "--", ...(scope === repoRoot ? [] : ["."])]);
  if (result.code !== 0) throw new WorkspaceError("无法读取所选提交范围。", 404);
  const ids = gitText(result.stdout).trim().split("\n").filter(Boolean);
  return { ids: ids.slice(0, RANGE_PAGE_SIZE), more: ids.length > RANGE_PAGE_SIZE };
}

async function workspaceCommit(root: string, commit: string) {
  const history = await workspaceHistory(root);
  if (!history) throw new WorkspaceError("这个目录不在 Git 仓库中。", 404);
  const parent = await readWorkspaceCommitParent(history.git, commit);
  return { ...history, parent };
}

async function readWorkspaceCommitParent(git: Awaited<ReturnType<typeof readOnlyGit>>, commit: string) {
  if (!WORKSPACE_COMMIT_ID.test(commit)) throw new WorkspaceError("提交标识无效。");
  const result = await git(["rev-list", "--parents", "-n", "1", commit, "--"]);
  const [id, parent] = gitText(result.stdout).trim().split(" ");
  if (result.code !== 0 || id !== commit) throw new WorkspaceError("此提交已不可用。", 404);
  return parent;
}

const workspaceGitPath = (entry: string) => entry.split(path.sep).join("/");

export async function readWorkspaceCommitFiles(root: string, commit: string) {
  const { git, repoRoot, scope, parent } = await workspaceCommit(root, commit);
  const result = await git(["diff-tree", "--no-commit-id", "--no-ext-diff", "-r", "--name-status", "-z", "-M",
    ...(parent ? [parent, commit] : ["--root", commit]), "--"]);
  if (result.code !== 0) throw new WorkspaceError("读取提交文件失败：" + result.stderr.trim(), 502);
  const scopedPath = (entry: string) => {
    const file = path.resolve(repoRoot, entry);
    if (within(scope, file) && !gitInternal(scope, file)) return workspaceGitPath(path.relative(scope, file));
  };
  return { files: parseWorkspaceNameStatus(result.stdout, scopedPath) };
}

function parseWorkspaceNameStatus(output: Buffer, scopedPath: (value: string) => string | undefined = value => value) {
  const records = gitText(output).split("\0");
  const files = [];
  for (let index = 0; index + 1 < records.length;) {
    let status = records[index++]![0];
    if (!status) throw new WorkspaceError("Git 文件变更格式无效。", 502);
    const first = scopedPath(records[index++]!);
    const moved = status === "R" || status === "C";
    let entry = moved ? scopedPath(records[index++]!) : first;
    if (moved && entry && !first) status = "A";
    if (status === "R" && !entry) { entry = first; status = "D"; }
    if (entry) files.push({ path: entry, status, ...(moved && first && (status === "R" || status === "C") ? { original: first } : {}) });
  }
  return files;
}

async function readWorkspaceBlob(git: Awaited<ReturnType<typeof readOnlyGit>>, id: string | undefined, limit: number): Promise<Buffer> {
  if (!id) return Buffer.alloc(0);
  const size = await git(["cat-file", "-s", id]);
  if (size.code !== 0) throw new WorkspaceError("读取文件版本失败：" + size.stderr.trim(), 502);
  checkDiffSize(Number(gitText(size.stdout)), limit);
  const result = await git(["cat-file", "blob", id], undefined, limit);
  if (result.code !== 0) throw new WorkspaceError("读取文件版本失败：" + result.stderr.trim(), 502);
  return result.stdout;
}

function checkDiffSize(size: number, limit: number) {
  if (size > limit) throw new WorkspaceError(`文件版本超过 ${limit / 1024 / 1024} MiB，无法生成完整 Diff。`, 413);
}

async function commitBlobId({ git, repoRoot, scope }: Awaited<ReturnType<typeof workspaceCommit>>, revision: string | undefined, entry: string) {
  const file = path.resolve(scope, entry);
  if (!entry || entry.includes("\0") || path.isAbsolute(entry) || (process.platform === "win32" && entry.includes(":"))
    || file === scope || !within(scope, file) || gitInternal(scope, file)) throw new WorkspaceError("文件路径无效。", 403);
  if (!revision) return undefined;
  const pathname = workspaceGitPath(path.relative(repoRoot, file));
  const result = await git(["ls-tree", "--full-tree", "-z", revision, "--", pathname]);
  if (result.code !== 0) throw new WorkspaceError("读取文件版本失败：" + result.stderr.trim(), 502);
  const id = /^\d{6} blob ([a-f\d]+)\t/u.exec(gitText(result.stdout))?.[1];
  if (result.stdout.length && !id) throw new WorkspaceError("目录或子模块不支持文本 Diff。");
  return id;
}

export async function readWorkspaceCommitFile(root: string, entry: string, commit: string, limit: number,
  deleted?: { original?: string; start?: string }) {
  const history = await workspaceCommit(root, commit);
  const current = await commitBlobId(history, commit, entry);
  if (current) return { bytes: await readWorkspaceBlob(history.git, current, limit), commit, entry };
  const previous = deleted?.start ?? history.parent;
  if (deleted && previous) {
    if (deleted.start) await readWorkspaceCommitParent(history.git, previous);
    const original = deleted.original ?? entry;
    const id = await commitBlobId(history, previous, original);
    if (id) return { bytes: await readWorkspaceBlob(history.git, id, limit), commit: previous, entry: original };
  }
  throw new WorkspaceError("此提交中没有该文件。", 404);
}

export async function readWorkspaceCommitVersions(root: string, entry: string, commit: string, original?: string, limit = MAX_FILE_BYTES, start?: string) {
  const history = await workspaceCommit(root, commit);
  const { git, parent } = history;
  if (start) await readWorkspaceCommitParent(git, start);
  const previousCommit = start ?? parent;
  const [beforeId, afterId] = await Promise.all([
    commitBlobId(history, previousCommit, original ?? entry), commitBlobId(history, commit, entry),
  ]);
  if (!beforeId && !afterId) throw new WorkspaceError("此提交中没有该文件。", 404);
  const [before, after] = await Promise.all([readWorkspaceBlob(git, beforeId, limit), readWorkspaceBlob(git, afterId, limit)]);
  return { before, after, beforeExists: beforeId !== undefined, afterExists: afterId !== undefined, beforeCommit: previousCommit, canViewFile: false };
}

type AddressOptions = { directoryOnly?: boolean; locateDirectory?: boolean; keepDirectory?: boolean };

export async function resolveWorkspaceDirectoryAddress(input: string, options: AddressOptions = {}): Promise<{ root: string; entry?: string; hash?: string }> {
  const suffix = !options.directoryOnly && !options.locateDirectory && /(:|#L)([1-9]\d*)$/u.exec(input);
  if (!suffix || !Number.isSafeInteger(Number(suffix[2]))) return resolveExactAddress(input, options);

  // A literal filename wins over a line reference when the host permits both.
  const explicit = (process.platform === "win32" && suffix[1] === ":") || (/^file:/iu.test(input) && suffix[1] === "#L");
  if (!explicit) {
    try { return await resolveExactAddress(input, options); }
    catch (error) { if (!(error instanceof WorkspaceError) || error.status !== 404) throw error; }
  }
  const file = await resolveExactAddress(input.slice(0, suffix.index), options);
  if (!file.entry) throw new WorkspaceError("行号只能用于文件路径。");
  return { ...file, hash: "#L" + suffix[2] };
}

async function resolveExactAddress(input: string, { directoryOnly, locateDirectory, keepDirectory }: AddressOptions): Promise<{ root: string; entry?: string }> {
  let requested = input;
  if (/^~(?:[\\/]|$)/u.test(requested)) {
    requested = resolveUserPath(requested.startsWith("~\\") ? requested.replaceAll("\\", "/") : requested);
  } else if (/^file:/iu.test(requested)) {
    try { requested = fileURLToPath(requested); }
    catch { throw new WorkspaceError("本地文件网址无效。"); }
  }
  if (!path.isAbsolute(requested)
    || (process.platform === "win32" && !/^(?:[a-z]:[\\/]|[\\/]{2}[^.?\\/])/iu.test(requested))) {
    throw new WorkspaceError(directoryOnly ? "请输入主机上的绝对目录路径。" : "请输入主机上的绝对文件或目录路径。");
  }
  const check = (value: string) => {
    if (gitInternal(path.parse(value).root, value)) throw new WorkspaceError("不能打开 Git 内部文件或目录。", 403);
    if (process.platform === "win32" && value.slice(path.parse(value).root.length).includes(":")) {
      throw new WorkspaceError("本地路径无效。");
    }
  };
  check(requested);
  let directory: string, file: string | undefined;
  try {
    const physical = await fs.promises.realpath(requested);
    check(physical);
    const stat = await fs.promises.stat(physical);
    if (!stat.isFile() && !stat.isDirectory()) throw new WorkspaceError("该路径不是普通文件或目录。");
    if ((directoryOnly || locateDirectory) && !stat.isDirectory()) throw new WorkspaceError("请输入目录路径。");
    directory = stat.isDirectory() ? physical : path.dirname(physical);
    if (stat.isFile()) file = physical;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") throw new WorkspaceError("文件或目录不存在。", 404);
    if (code === "EACCES" || code === "EPERM") throw new WorkspaceError("没有读取该路径的权限。", 403);
    throw error;
  }
  if (directoryOnly || (keepDirectory && !file)) return { root: directory };
  const target = locateDirectory ? directory : file;
  if (locateDirectory) directory = path.dirname(directory);
  let root = directory;
  // An ordinary folder can still be opened on a host without Git installed.
  for (let ancestor = directory;; ancestor = path.dirname(ancestor)) {
    if (fs.existsSync(path.join(ancestor, ".git"))) {
      const git = await readOnlyGit(directory, "metadata");
      const result = await git(["rev-parse", "--show-toplevel"]);
      if (result.code === 0) {
        const top = await fs.promises.realpath(gitText(result.stdout).replace(/\r?\n$/u, ""));
        if (within(top, directory)) root = top;
      } else if (!result.stderr.includes("not a git repository")) {
        throw new WorkspaceError("无法确定 Git 仓库根目录：" + result.stderr.trim(), 502);
      }
      break;
    }
    if (path.dirname(ancestor) === ancestor) break;
  }
  const entry = target && path.relative(root, target).split(path.sep).join("/");
  return { root, ...(entry ? { entry } : {}) };
}

export async function readWorkspaceGitDirectories(root: string): Promise<string[]> {
  const git = await readOnlyGit(root);
  const resolved = await git(["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"]);
  if (resolved.code !== 0) return [];
  return [...new Set(gitText(resolved.stdout).trimEnd().split(/\r?\n/u).slice(0, 2).filter((value) => path.isAbsolute(value)))];
}

interface WorkspaceLineStats {
  additions?: number;
  deletions?: number;
}

export interface WorkspaceChange extends WorkspaceLineStats {
  path: string;
  originalPath?: string;
  index: string;
  worktree: string;
  untracked: boolean;
  conflict: boolean;
}

export function parseWorkspaceStatus(output: string): WorkspaceChange[] {
  const records = output.split("\0");
  const entries: WorkspaceChange[] = [];
  for (let i = 0; i < records.length; i++) {
    const record = records[i]!;
    if (!record) continue;
    if (record.length < 4 || record[2] !== " ") throw new WorkspaceError("Git 状态格式无效。", 502);
    const index = record[0]!, worktree = record[1]!;
    const originalPath = /[RC]/u.test(index + worktree) ? records[++i] : undefined;
    if (/[RC]/u.test(index + worktree) && !originalPath) throw new WorkspaceError("Git 重命名状态不完整。", 502);
    entries.push({ path: record.slice(3), ...(originalPath ? { originalPath } : {}), index, worktree,
      untracked: index === "?", conflict: index === "U" || worktree === "U" || index + worktree === "AA" || index + worktree === "DD" });
  }
  return entries;
}

export function parseWorkspaceNumstat(output: string): Map<string, WorkspaceLineStats> {
  const records = output.split("\0"), entries = new Map<string, WorkspaceLineStats>();
  for (let i = 0; i < records.length; i++) {
    const record = records[i]!;
    if (!record) continue;
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/u.exec(record);
    if (!match) throw new WorkspaceError("Git 行数统计格式无效。", 502);
    let entry = match[3]!;
    if (!entry) {
      if (!records[++i] || !(entry = records[++i]!)) throw new WorkspaceError("Git 重命名行数统计不完整。", 502);
    }
    if (match[1] === "-" && match[2] === "-") entries.set(entry, {});
    else {
      const additions = Number(match[1]), deletions = Number(match[2]);
      if (!Number.isSafeInteger(additions) || !Number.isSafeInteger(deletions) || additions < 0 || deletions < 0)
        throw new WorkspaceError("Git 行数统计无效。", 502);
      entries.set(entry, { additions, deletions });
    }
  }
  return entries;
}

async function readUntrackedLineStats(root: string, entry: string): Promise<WorkspaceLineStats> {
  try {
    const file = resolveWorkspacePath(root, entry), stat = await fs.promises.lstat(file);
    if (stat.isSymbolicLink()) return { additions: 1, deletions: 0 };
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return {};
    const handle = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      const snapshot = await handle.stat();
      if (!snapshot.isFile() || snapshot.size > MAX_FILE_BYTES) return {};
      const buffer = Buffer.alloc(snapshot.size + 1), { bytesRead } = await handle.read(buffer, 0, buffer.length, 0), completed = await handle.stat();
      resolveWorkspacePath(root, entry);
      if (bytesRead !== snapshot.size || snapshot.size !== completed.size || snapshot.mtimeMs !== completed.mtimeMs || snapshot.ctimeMs !== completed.ctimeMs) return {};
      const content = buffer.subarray(0, bytesRead);
      if (content.subarray(0, 8000).includes(0)) return {};
      let additions = content.length && content[content.length - 1] !== 10 ? 1 : 0;
      for (const byte of content) if (byte === 10) additions++;
      return { additions, deletions: 0 };
    } finally { await handle.close(); }
  } catch { return {}; }
}

async function assignUntrackedLineStats(root: string, changes: WorkspaceChange[]) {
  const untracked = changes.filter(item => item.untracked), deadline = Date.now() + 5000;
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(8, untracked.length) }, async () => {
    while (next < untracked.length && Date.now() < deadline) {
      const item = untracked[next++]!;
      Object.assign(item, await readUntrackedLineStats(root, item.path));
    }
  }));
}

async function readWorkspaceBaselineChanges(root: string, baseline: string, lineStats: boolean) {
  const git = await readOnlyGit(root, "baseline");
  const range = workspaceCommitRange(baseline);
  const revisions = range ? [range.start, range.end] : baseline === WORKSPACE_INDEX_BASELINE ? [] : [baseline];
  await Promise.all(revisions.map(revision => readWorkspaceCommitParent(git, revision)));
  const args = ["-z", "--relative", "--no-ext-diff", "--no-textconv", "--no-color", "--find-renames", ...revisions, "--", "."];
  const [status, others, branch] = await Promise.all([
    git(["diff", "--name-status", ...args]),
    range ? undefined : git(["ls-files", "--others", "--exclude-standard", "-z", "--", "."]),
    git(["symbolic-ref", "--quiet", "--short", "HEAD"]),
  ]);
  if (baseline === WORKSPACE_INDEX_BASELINE && /not a git repository/iu.test(others?.stderr ?? ""))
    return { changes: [], repository: false, notice: "这个项目不是 Git 仓库，仍可浏览文件。" };
  if (status.code !== 0 || (others && others.code !== 0))
    throw new WorkspaceError("读取 Git 改动失败：" + (status.stderr || others?.stderr || "").trim(), 502);
  const normalize = (value: string) => process.platform === "win32" ? value.toLowerCase() : value;
  const paths = new Map<string, WorkspaceChange>();
  for (const file of parseWorkspaceNameStatus(status.stdout)) {
    const key = normalize(file.path);
    if (!paths.get(key)?.conflict) paths.set(key, { path: file.path, originalPath: file.original, index: " ", worktree: file.status,
      untracked: false, conflict: file.status === "U" });
  }
  const restored = new Set<string>();
  for (const entry of others ? gitText(others.stdout).split("\0").filter(Boolean) : []) {
    const key = normalize(entry), tracked = paths.get(key);
    if (tracked?.worktree === "D") { tracked.worktree = "M"; restored.add(key); }
    else if (!tracked) paths.set(key, { path: entry, index: "?", worktree: "?", untracked: true, conflict: false });
  }
  const changes = [...paths.values()];
  let lineStatsError: string | undefined;
  if (lineStats && changes.length) {
    try {
      const result = await git(["diff", "--numstat", ...args]);
      if (result.code !== 0) throw new WorkspaceError("读取 Git 增删行数失败：" + result.stderr.trim(), 502);
      const stats = parseWorkspaceNumstat(gitText(result.stdout));
      for (const item of changes) {
        const counts = stats.get(item.path);
        if (counts && !restored.has(normalize(item.path))) Object.assign(item, counts);
      }
      if (!range) await assignUntrackedLineStats(root, changes);
    } catch (error) { lineStatsError = error instanceof Error ? error.message : String(error); }
  }
  return { changes, repository: true, branch: branch.code === 0 ? gitText(branch.stdout).trimEnd() : "分离 HEAD", lineStatsError };
}

interface WorkspaceDirectoryChanges { changes: number; additions: number; deletions: number; lineStatsIncomplete?: boolean }

function workspaceDirectoryChanges(changes: WorkspaceChange[], includeOriginal = false): Map<string, WorkspaceDirectoryChanges> {
  const folders = new Map<string, WorkspaceDirectoryChanges>();
  for (const item of changes) {
    const parents = new Set<string>();
    for (const entry of [item.path, ...(includeOriginal && /R/u.test(item.index + item.worktree) && item.originalPath ? [item.originalPath] : [])])
      for (let folder = path.posix.dirname(entry); folder !== "."; folder = path.posix.dirname(folder))
        parents.add(process.platform === "win32" ? folder.toLowerCase() : folder);
    for (const folder of parents) {
      const previous = folders.get(folder) ?? { changes: 0, additions: 0, deletions: 0 };
      previous.changes++; previous.additions += item.additions ?? 0; previous.deletions += item.deletions ?? 0;
      if (item.additions === undefined || item.deletions === undefined) previous.lineStatsIncomplete = true;
      folders.set(folder, previous);
    }
  }
  return folders;
}

type WorkspaceChangeNode = (WorkspaceChange & { name: string; directory: false })
  | (WorkspaceDirectoryChanges & { path: string; name: string; directory: true });

export async function readWorkspaceGitStatus(root: string, options: { lineStats?: boolean; baseline?: string } = {}): Promise<{ changes: WorkspaceChange[]; repository: boolean; branch?: string; notice?: string; lineStatsError?: string }> {
  if (options.baseline) return readWorkspaceBaselineChanges(root, options.baseline, options.lineStats === true);
  const git = await readOnlyGit(root);
  const repository = await git(["rev-parse", "--show-toplevel"]);
  if (repository.code !== 0) {
    if (/not a git repository/iu.test(repository.stderr))
      return { changes: [], repository: false, notice: "这个项目不是 Git 仓库，仍可浏览文件。" };
    throw new WorkspaceError("读取 Git 仓库失败：" + repository.stderr.trim(), 502);
  }
  const repoRoot = fs.realpathSync.native(gitText(repository.stdout).trimEnd());
  const physicalRoot = fs.realpathSync.native(root);
  const status = await git(["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", "."]);
  if (status.code !== 0) throw new WorkspaceError("读取未提交改动失败：" + status.stderr.trim(), 502);
  const changes = parseWorkspaceStatus(gitText(status.stdout)).flatMap((item) => {
    const absolute = path.resolve(repoRoot, item.path);
    const original = item.originalPath ? path.resolve(repoRoot, item.originalPath) : undefined;
    if (!within(physicalRoot, absolute)) {
      if (!original || !within(physicalRoot, original)) return [];
      return [{ ...item, path: path.relative(physicalRoot, original).split(path.sep).join("/"), originalPath: undefined, index: "D" }];
    }
    return [{ ...item, path: path.relative(physicalRoot, absolute).split(path.sep).join("/"),
      originalPath: original && within(physicalRoot, original) ? path.relative(physicalRoot, original).split(path.sep).join("/") : undefined }];
  });
  const branch = await git(["symbolic-ref", "--quiet", "--short", "HEAD"]);
  let lineStatsError: string | undefined;
  if (options.lineStats && changes.length) {
    try {
      const head = await git(["rev-parse", "--verify", "--quiet", "HEAD"]);
      if (head.code !== 0 && head.code !== 1) throw new WorkspaceError("读取 Git HEAD 失败：" + head.stderr.trim(), 502);
      const empty = head.code === 1 ? await git(["hash-object", "-t", "tree", "--stdin"], "") : undefined;
      if (empty && empty.code !== 0) throw new WorkspaceError("读取 Git 空树失败：" + empty.stderr.trim(), 502);
      const baseline = gitText((empty ?? head).stdout).trim();
      const result = await git(["diff", "--numstat", "-z", "--relative", "--no-ext-diff", "--no-textconv", "--no-color", "--find-renames", baseline, "--", "."]);
      if (result.code !== 0) throw new WorkspaceError("读取 Git 增删行数失败：" + result.stderr.trim(), 502);
      const normalize = (value: string) => process.platform === "win32" ? value.toLowerCase() : value;
      const stats = new Map([...parseWorkspaceNumstat(gitText(result.stdout))].map(([entry,counts]) => [normalize(entry),counts]));
      for (const item of changes) if (!item.untracked) {
        const current = stats.get(normalize(item.path)) ?? { additions: 0, deletions: 0 };
        const previous = item.originalPath && /R/u.test(item.index + item.worktree) ? stats.get(normalize(item.originalPath)) : undefined;
        Object.assign(item, previous?.additions === 0 && previous.deletions && current.deletions === 0
          ? { additions: current.additions, deletions: previous.deletions } : current);
      }
      await assignUntrackedLineStats(root, changes);
    } catch (error) { lineStatsError = error instanceof Error ? error.message : String(error); }
  }
  return { changes, repository: true, branch: branch.code === 0 ? gitText(branch.stdout).trimEnd() : "分离 HEAD", ...(lineStatsError ? { lineStatsError } : {}) };
}

interface WorkspaceTreeOptions {
  prefetch?: boolean;
  query?: string;
  readGitStatus?: () => ReturnType<typeof readWorkspaceGitStatus>;
}

export async function readWorkspaceEntries(root: string, entry: string, page: number, options: WorkspaceTreeOptions = {}) {
  const data = options.query ? await readWorkspaceTree(root, options.query) : { ...readWorkspaceDirectory(root, entry, page), ...(options.prefetch && !entry && page === 0 ? await readWorkspaceTree(root) : {}) };
  let status: Awaited<ReturnType<typeof readWorkspaceGitStatus>>;
  try { status = await (options.readGitStatus?.() ?? readWorkspaceGitStatus(root, { lineStats: true })); }
  catch (error) { return { ...data, gitError: error instanceof Error ? error.message : String(error) }; }
  const normalize = (value: string) => process.platform === "win32" ? value.toLowerCase() : value;
  const ignored = new Set<string>();
  let gitError: string | undefined = status.lineStatsError;
  const paths = new Set([...("entries" in data ? data.entries ?? [] : []), ...("preloaded" in data ? data.preloaded ?? [] : [])].filter(item => !item.blocked).map(item => item.path));
  if (options.query) for (const entry of [...paths])
    for (let folder = path.posix.dirname(entry); folder !== "."; folder = path.posix.dirname(folder)) paths.add(folder);
  if (status.repository && paths.size) {
    try {
      const git = await readOnlyGit(root);
      // check-ignore treats stdin as literal paths and rejects pathspec magic.
      const result = await git(["--no-literal-pathspecs", "check-ignore", "--stdin", "-z"], [...paths].join("\0") + "\0");
      if (result.code !== 0 && result.code !== 1) throw new WorkspaceError("读取 Git 忽略状态失败：" + result.stderr.trim(), 502);
      for (const entry of gitText(result.stdout).split("\0").filter(Boolean)) ignored.add(normalize(entry));
    } catch (error) { gitError = error instanceof Error ? error.message : String(error); }
  }
  const files = new Map(status.changes.map(item => [normalize(item.path),item])), folders = workspaceDirectoryChanges(status.changes, true);
  const decorate = (item: ReturnType<typeof directoryNode>) => ({ ...item, ...(ignored.has(normalize(item.path)) ? { ignored: true } : {}),
    ...(item.directory ? folders.get(normalize(item.path)) : files.get(normalize(item.path))) });
  const directoryChanges = options.query ? [...paths].flatMap(entry => { const counts = folders.get(normalize(entry)); return counts ? [{path:entry,...counts}] : []; }) : undefined;
  return { ...data, ...(gitError ? { gitError } : {}), ...(options.query ? { ignoredPaths: [...ignored], directoryChanges } : {}), ...("entries" in data && data.entries ? { entries: data.entries.map(decorate) } : {}), ...("preloaded" in data && data.preloaded ? { preloaded: data.preloaded.map(decorate) } : {}) };
}

export async function readWorkspaceChanges(root: string, entry: string, page: number, options: WorkspaceTreeOptions = {}) {
  const directory = resolveWorkspacePath(root, entry, true), stat = fs.statSync(directory, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) throw new WorkspaceError("这不是目录。");
  const directoryEntry = path.relative(root, directory).split(path.sep).join("/");
  const status = await (options.readGitStatus?.() ?? readWorkspaceGitStatus(root, { lineStats: true })), changes = status.changes;
  if (!status.repository) return { ...paginate<WorkspaceChangeNode>([], page), ...(options.prefetch ? { preloaded: [] as WorkspaceChangeNode[] } : {}), totalChanges: 0, repository: false, notice: status.notice };
  const normalize = (value: string) => process.platform === "win32" ? value.toLowerCase() : value;
  const counts = workspaceDirectoryChanges(changes);
  const prefix = directoryEntry ? directoryEntry + "/" : "", folders = new Map<string, WorkspaceChangeNode>();
  const files: WorkspaceChangeNode[] = [];
  for (const item of changes) {
    if (!item.path.startsWith(prefix)) continue;
    const relative = item.path.slice(prefix.length), separator = relative.indexOf("/");
    if (separator < 0) files.push({ ...item, name: relative, directory: false });
    else {
      const name = relative.slice(0, separator);
      if (!folders.has(name)) folders.set(name, { path: prefix + name, name, directory: true, ...counts.get(normalize(prefix + name))! });
    }
  }
  if (!stat && !folders.size && !files.length) throw new WorkspaceError("目录不存在，可能已被移动或删除。", 404);
  const entries = [...folders.values(), ...files].sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name, undefined, { numeric: true }));
  const result = paginate(entries, page);
  const visible = result.entries.map((item) => {
    try { resolveWorkspacePath(root, item.path, true); return { ...item, blocked: false }; }
    catch (error) { return { ...item, blocked: true, error: error instanceof Error ? error.message : String(error) }; }
  });
  const metadata = { totalChanges: changes.length, repository: true, branch: status.branch, ...(status.lineStatsError ? { gitError: status.lineStatsError } : {}) };
  const checked = (item: WorkspaceChangeNode) => {
    try { resolveWorkspacePath(root, item.path, true); return { ...item, blocked: false }; }
    catch (error) { return { ...item, blocked: true, error: error instanceof Error ? error.message : String(error) }; }
  };
  if (options.query) {
    const matches = changes.filter(item => item.path.toLowerCase().includes(options.query!.trim().replaceAll("\\", "/").toLowerCase()));
    const entries = matches.slice(0, PRELOAD_LIMIT).map(item => checked({ ...item, name: path.posix.basename(item.path), directory: false }));
    const parents = new Set<string>();
    for (const item of entries) for (let folder = path.posix.dirname(item.path); folder !== "."; folder = path.posix.dirname(folder)) parents.add(normalize(folder));
    return { ...metadata, total: matches.length, page: 0, totalPages: 1, entries, directoryChanges:[...parents].map(path => ({path,...counts.get(path)!})), truncated: matches.length > PRELOAD_LIMIT };
  }
  const flat = new Map<string, WorkspaceChangeNode>();
  if (options.prefetch) for (const item of changes) {
    flat.set(item.path, { ...item, name: path.posix.basename(item.path), directory: false });
    for (let folder = path.posix.dirname(item.path); folder !== "."; folder = path.posix.dirname(folder)) {
      flat.set(folder, { path: folder, name: path.posix.basename(folder), directory: true, ...counts.get(normalize(folder))! });
    }
    if (flat.size > PRELOAD_LIMIT) break;
  }
  return { ...result, entries: visible, ...metadata, ...(options.prefetch && flat.size <= PRELOAD_LIMIT ? { preloaded: [...flat.values()].map(checked) } : {}) };
}

export async function readWorkspaceFileVersions(root: string, entry: string, mode: WorkspaceDiffMode, originalEntry?: string, baseline?: string, limit = MAX_FILE_BYTES): Promise<{ before: Buffer; after: Buffer; beforeExists: boolean; afterExists: boolean; beforeCommit?: string; canViewFile: boolean }> {
  const range = workspaceCommitRange(baseline);
  if (range) {
    if (mode !== "all") throw new WorkspaceError("提交之间的比较不支持暂存范围。");
    return readWorkspaceCommitVersions(root, entry, range.end, originalEntry, limit, range.start);
  }
  const indexBaseline = baseline === WORKSPACE_INDEX_BASELINE;
  const compareIndex = indexBaseline || mode === "unstaged";
  const file = resolveWorkspacePath(root, entry, true);
  const original = originalEntry ? resolveWorkspacePath(root, originalEntry, true) : file;
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat && !stat.isFile() && !stat.isSymbolicLink()) throw new WorkspaceError("目录或子模块不支持文本 Diff。", 400);
  if (mode !== "staged" && stat) checkDiffSize(stat.size, limit);
  const git = await readOnlyGit(root, baseline ? "baseline" : "worktree");
  const [repository, head] = await Promise.all([git(["rev-parse", "--show-toplevel"]), compareIndex ? undefined
    : baseline ? readWorkspaceCommitParent(git, baseline).then(() => undefined) : git(["rev-parse", "--verify", "--quiet", "HEAD"])]);
  if (repository.code !== 0) throw new WorkspaceError("读取 Git 仓库失败：" + repository.stderr.trim(), 502);
  if (head && head.code !== 0 && head.code !== 1) throw new WorkspaceError("读取 Git HEAD 失败：" + head.stderr.trim(), 502);
  const revision = compareIndex ? undefined : baseline ?? (head?.code === 0 ? gitText(head.stdout).trim() : undefined);
  const repoRoot = fs.realpathSync.native(gitText(repository.stdout).trimEnd());
  const physicalRoot = fs.realpathSync.native(root);
  const previousPath = path.relative(repoRoot, path.resolve(physicalRoot, path.relative(root, original))).split(path.sep).join("/");
  const indexPath = path.relative(root, indexBaseline ? original : file).split(path.sep).join("/");
  const [tree, index] = await Promise.all([
    revision ? git(["ls-tree", "--full-tree", "-z", revision, "--", previousPath]) : Promise.resolve({ stdout: Buffer.alloc(0), stderr: "", code: 0 }),
    git(["ls-files", "--stage", "-z", "--", indexPath]),
  ]);
  if (tree.code !== 0 || index.code !== 0) throw new WorkspaceError("读取文件版本失败：" + (tree.stderr || index.stderr).trim(), 502);
  const headBlob = /^\d{6} blob ([a-f\d]+)\t/u.exec(gitText(tree.stdout))?.[1];
  if (tree.stdout.length && !headBlob) throw new WorkspaceError("目录或子模块不支持文本 Diff。", 400);
  const stages = gitText(index.stdout).split("\0").flatMap((record) => {
    const match = /^(\d{6}) ([a-f\d]+) ([0-3])\t/u.exec(record);
    return match ? [{ mode: match[1]!, id: match[2]!, stage: match[3]! }] : [];
  });
  if (stages.some((item) => item.mode === "160000")) throw new WorkspaceError("子模块不支持文本 Diff。", 400);
  const staged = stages.find((item) => item.stage === "0");
  if (!staged && stages.length && mode === "staged") throw new WorkspaceError("文件存在合并冲突，暂存区没有合并版本；请切换全部或未暂存范围。", 409);
  const beforeId = compareIndex ? (staged ?? stages.find((item) => item.stage === "2"))?.id : headBlob;
  const readBlob = async (id: string | undefined): Promise<Buffer> => {
    if (!id) return Buffer.alloc(0);
    const result = await git(["cat-file", "blob", id], undefined, limit);
    if (result.code !== 0) throw new WorkspaceError("读取文件版本失败：" + result.stderr.trim(), 502);
    return result.stdout;
  };
  const [before, indexed] = await Promise.all([readBlob(beforeId), mode === "staged" ? readBlob(staged?.id) : Promise.resolve(Buffer.alloc(0))]);
  let after = indexed;
  let afterExists = staged !== undefined;
  resolveWorkspacePath(root, entry, true);
  if (mode !== "staged") {
    const current = fs.lstatSync(file, { throwIfNoEntry: false });
    afterExists = current !== undefined;
    if (current?.isSymbolicLink()) after = Buffer.from(fs.readlinkSync(file));
    else if (current?.isFile()) {
      const descriptor = fs.openSync(file, "r");
      try {
        const snapshot = fs.fstatSync(descriptor);
        checkDiffSize(snapshot.size,limit);
        const buffer = Buffer.alloc(snapshot.size + 1), bytesRead = fs.readSync(descriptor, buffer, 0, buffer.length, 0), completed = fs.fstatSync(descriptor);
        checkDiffSize(Math.max(bytesRead,completed.size),limit);
        if (bytesRead !== snapshot.size || snapshot.size !== completed.size || snapshot.mtimeMs !== completed.mtimeMs || snapshot.ctimeMs !== completed.ctimeMs)
          throw new WorkspaceError("文件在读取期间发生变化，未生成不完整 Diff；请刷新后重试。", 409);
        after = buffer.subarray(0, bytesRead);
      } finally { fs.closeSync(descriptor); }
    }
  }
  checkDiffSize(after.length,limit);
  return { before, after, beforeExists: beforeId !== undefined, afterExists, canViewFile: fs.statSync(file, { throwIfNoEntry: false })?.isFile() ?? false };
}

export async function createWorkspaceDiff(root: string, before: string, after: string, indexOnly = false): Promise<string> {
  const sources = [before, after].map((text) => text.replace(/\r\n?/gu, "\n"));
  if (!indexOnly && sources.some((text) => Buffer.byteLength(text, "utf8") > MAX_FILE_BYTES || (text ? text.replace(/\n$/u, "").split("\n").length : 0) > 10_000))
    throw new WorkspaceError("完整文件超过 Diff 预览上限（2 MiB 或 10000 行），请在本地 Git 工具中查看。", 413);
  if (sources[0] === sources[1]) return "";
  const git = await readOnlyGit(root);
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-workspace-diff-"));
  try {
    const files = [path.join(temporary, "before.txt"), path.join(temporary, "after.txt")];
    files.forEach((file, index) => fs.writeFileSync(file, sources[index]!));
    const context = indexOnly ? ["--unified=0", "--inter-hunk-context=0"] : ["--unified=3"];
    const result = await git(["-c", "core.autocrlf=false", "diff", "--no-index", "--text", "--no-ext-diff", "--no-textconv", "--no-color", ...context, "--", ...files],
      undefined, indexOnly ? 4 * MAX_PAGED_DIFF_BYTES : MAX_GIT_BYTES);
    if (result.code > 1) throw new WorkspaceError("读取 Diff 失败：" + result.stderr.trim(), 502);
    const diff = gitText(result.stdout);
    if (!indexOnly && (Buffer.byteLength(diff, "utf8") > 1024 * 1024 || diff.split("\n").length > 10_000))
      throw new WorkspaceError("改动超过 Diff 预览上限（1 MiB 或 10000 行），请在本地 Git 工具中查看。", 413);
    const hunks = diff.search(/^@@ /mu);
    // The temporary filenames are an implementation detail, not part of the content revision.
    return hunks < 0 ? diff : "diff --git a/file b/file\n--- a/file\n+++ b/file\n" + diff.slice(hunks);
  } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
}
