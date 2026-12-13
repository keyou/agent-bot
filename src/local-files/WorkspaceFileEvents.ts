import fs from "node:fs";
import type { ServerResponse } from "node:http";
import path from "node:path";
import { readWorkspaceGitDirectories, readWorkspaceGitStatus, resolveWorkspacePath, WorkspaceError } from "./WorkspaceFiles.js";

const MAX_PROJECTS = 12;
const MAX_STREAMS = 48;
const MAX_PATHS = 64;
const CHANGE_BATCH_MS = 250;
const HEARTBEAT_MS = 15_000;
const GIT_CACHE_MS = 1_000;
const nativeRecursive = process.platform === "win32" || process.platform === "darwin";
const MAX_DIRECTORY_WATCHERS = 64;

type GitStatus = ReturnType<typeof readWorkspaceGitStatus>;
interface Project {
  root: string;
  responses: Set<ServerResponse>;
  watchers: fs.FSWatcher[];
  paths: Set<string>;
  git: boolean;
  reset: boolean;
  batch?: NodeJS.Timeout;
  heartbeat?: NodeJS.Timeout;
  gitRevision: number;
  directories: Map<string, fs.FSWatcher>;
  statuses: Map<string, { expires: number; revision: number; pending: GitStatus }>;
}

function gitMetadata(entry: string): boolean {
  return /^(?:HEAD|index|config(?:\.worktree)?|packed-refs|commondir|info(?:\/exclude)?|refs(?:\/.*)?)$/u.test(entry);
}

/** Shares one project watcher and one Git read across that project's browser views. */
export class WorkspaceFileEvents {
  constructor(private readonly invalidateSearch?: (root: string) => void) {}

  private readonly projects = new Map<string, Project>();
  private streams = 0;

  subscribe(root: string, response: ServerResponse): void {
    let project = this.projects.get(root);
    if (this.streams >= MAX_STREAMS || !project && this.projects.size >= MAX_PROJECTS) {
      throw new WorkspaceError("项目实时连接较多，请稍后重试。", 429);
    }
    if (!project) {
      project = { root, responses: new Set(), watchers: [], paths: new Set(), git: false, reset: false, gitRevision: 0, directories: new Map(), statuses: new Map() };
      this.projects.set(root, project);
      this.startWatching(project);
    }
    const current = project;
    this.streams++;
    current.responses.add(response);
    response.once("close", () => {
      if (current.responses.delete(response)) this.streams--;
      if (!current.responses.size) this.release(current);
    });
    response.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no", "Cross-Origin-Resource-Policy": "same-origin" });
    response.write("retry: 2500\nevent: ready\ndata: {}\n\n");
  }

  gitStatus(root: string, baseline?: string, lineStats = true): GitStatus {
    const project = this.projects.get(root);
    const read = () => readWorkspaceGitStatus(root, { lineStats, baseline });
    if (!project) return read();
    const key = baseline ?? "HEAD", cached = project.statuses.get(key);
    if (cached) {
      const { expires, pending, revision } = cached;
      if (revision === project.gitRevision && expires > Date.now()) return pending;
      if (expires === Infinity) return pending.then(() => this.gitStatus(root, baseline, lineStats), () => this.gitStatus(root, baseline, lineStats));
    }
    if (!lineStats) return read();
    const pending = read(), item = { expires: Infinity, revision: project.gitRevision, pending };
    project.statuses.delete(key);
    project.statuses.set(key, item);
    if (project.statuses.size > 4) project.statuses.delete(project.statuses.keys().next().value!);
    void pending.then(() => { item.expires = Date.now() + GIT_CACHE_MS; }, () => { if (project.statuses.get(key) === item) project.statuses.delete(key); });
    return pending;
  }

  invalidateGit(root: string): void {
    const project = this.projects.get(root);
    if (project) project.gitRevision++;
  }

  watchDirectory(root: string, entry: string): void {
    if (nativeRecursive || !entry) return;
    const project = this.projects.get(root);
    if (!project) return;
    const existing = project.directories.get(entry);
    if (existing) { project.directories.delete(entry); project.directories.set(entry, existing); return; }
    try {
      const directory = resolveWorkspacePath(root, entry);
      if (!fs.lstatSync(directory).isDirectory() || fs.realpathSync(directory) !== directory) return;
      const watcher = this.watch(project, directory, false, (name) => {
        this.worktreeChange(project, name ? path.join(entry, name) : null);
      });
      if (!watcher) return;
      project.directories.set(entry, watcher);
      watcher.once("close", () => { if (project.directories.get(entry) === watcher) project.directories.delete(entry); });
      if (project.directories.size > MAX_DIRECTORY_WATCHERS) {
        const first = project.directories.keys().next().value!;
        project.directories.get(first)!.close(); project.directories.delete(first);
      }
    } catch { /* A directory may disappear between the request and subscription. */ }
  }

  close(): void {
    for (const project of this.projects.values()) {
      this.release(project);
      for (const response of project.responses) response.end();
    }
  }

  private startWatching(project: Project): void {
    this.watch(project, project.root, nativeRecursive, (filename) => this.worktreeChange(project, filename));
    void readWorkspaceGitDirectories(project.root).then((directories) => {
      if (this.projects.get(project.root) !== project) return;
      for (const directory of directories) {
        this.watch(project, directory, false, (filename) => {
          if (!filename || gitMetadata(filename)) this.changed(project, undefined, true);
        });
        for (const folder of ["refs", "info"]) {
          const target = path.join(directory, folder);
          if (fs.existsSync(target)) this.watch(project, target, nativeRecursive, () => this.changed(project, undefined, true));
        }
      }
    }).catch(() => { /* The periodic reconciliation also covers non-Git and unavailable Git. */ });
    let pulses = 0;
    project.heartbeat = setInterval(() => {
      for (const response of project.responses) this.write(response, ": heartbeat\n\n");
      if (++pulses % (nativeRecursive && project.watchers.length ? 8 : 4) === 0) this.changed(project, undefined, true, true);
    }, HEARTBEAT_MS);
    project.heartbeat.unref();
  }

  private worktreeChange(project: Project, filename: string | null): void {
    if (!filename) { this.changed(project, undefined, true, true); return; }
    const entry = filename.split(path.sep).join("/");
    if (path.isAbsolute(filename) || entry.split("/").some((part) => part === "..") || entry.length > 4096) return;
    const segments = entry.split("/");
    const git = segments.findIndex((part) => part.toLowerCase() === ".git");
    if (git >= 0) {
      if (git === 0 && (segments.length === 1 || gitMetadata(segments.slice(1).join("/")))) this.changed(project, undefined, true);
    } else this.changed(project, entry, /(?:^|\/)\.(?:gitignore|gitattributes)$/u.test(entry));
  }

  private watch(project: Project, directory: string, recursive: boolean, receive: (filename: string | null) => void): fs.FSWatcher | undefined {
    try {
      const watcher = fs.watch(directory, { recursive, persistent: false }, (_event, filename) => receive(filename));
      project.watchers.push(watcher);
      watcher.on("error", () => { watcher.close(); this.changed(project, undefined, true, true); });
      watcher.once("close", () => { project.watchers = project.watchers.filter((value) => value !== watcher); });
      return watcher;
    } catch { return undefined; }
  }

  private changed(project: Project, entry?: string, git = false, reset = false): void {
    if (this.projects.get(project.root) !== project) return;
    this.invalidateSearch?.(project.root);
    project.git ||= git;
    if (entry && !project.reset) project.paths.add(entry);
    project.reset ||= reset || project.paths.size > MAX_PATHS;
    if (project.reset) project.paths.clear();
    if (project.batch) return;
    project.batch = setTimeout(() => {
      project.batch = undefined;
      try { resolveWorkspacePath(project.root); } catch {
        this.release(project);
        for (const response of project.responses) response.end();
        return;
      }
      project.gitRevision++;
      const data = JSON.stringify({ paths: [...project.paths], git: project.git, reset: project.reset });
      project.paths.clear(); project.git = project.reset = false;
      for (const response of project.responses) this.write(response, `event: change\ndata: ${data}\n\n`);
    }, CHANGE_BATCH_MS);
    project.batch.unref();
  }

  private write(response: ServerResponse, value: string): void {
    if (response.writableEnded || response.destroyed) return;
    if (response.writableLength > 64 * 1024) response.destroy();
    else response.write(value);
  }

  private release(project: Project): void {
    if (this.projects.get(project.root) !== project) return;
    this.projects.delete(project.root);
    clearInterval(project.heartbeat);
    clearTimeout(project.batch);
    for (const watcher of project.watchers) watcher.close();
  }
}
