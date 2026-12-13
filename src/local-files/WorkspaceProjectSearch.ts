import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";
import { z } from "zod";
import { resolveWorkspacePath, WorkspaceError } from "./WorkspaceFiles.js";

const scope = z.string().max(1024).regex(/^[^\0\r\n]*$/u).default("");
export const projectSearchSchema = z.object({
  query: z.string().min(1).max(160).regex(/^[^\0\r\n]+$/u),
  kind: z.enum(["paths", "content", "changes"]).default("paths"),
  include: scope, exclude: scope,
  matchCase: z.literal("1").optional(), wholeWord: z.literal("1").optional(), regex: z.literal("1").optional(),
  baseline: z.string().optional(),
});
export type SearchOptions = z.infer<typeof projectSearchSchema>;
export type SearchRow = {
  path: string; line: number; deletion?: boolean; original?: string;
  text: string; offset: number; ranges: [number, number][];
};
export type PathResults = { type: "paths"; entries: { path: string; name: string; directory: boolean }[]; truncated: boolean };
export type SearchEvent = PathResults | { type: "row"; row: SearchRow } | { type: "status"; message: string }
  | { type: "done"; partial?: string; error?: string };
export type SearchRequest = { id: number; options?: SearchOptions; invalidate?: boolean };
export type SearchReply = { id: number; event: SearchEvent; memory?: number };

interface Project {
  worker: Worker;
  pending: Map<number, (event: SearchEvent) => void>;
  cancelling: Map<number, NodeJS.Timeout>;
  memory: number;
  expiry?: NodeJS.Timeout;
}

// A project owns one path inventory, shared by the palette and all its open tabs.
export class WorkspaceProjectSearch {
  private projects = new Map<string, Project>();
  private sequence = 0;

  constructor(private readonly disableRg = false) {}

  private release(root: string, project: Project, error?: string) {
    if (this.projects.get(root) !== project) return;
    this.projects.delete(root);
    clearTimeout(project.expiry);
    for (const timer of project.cancelling.values()) clearTimeout(timer);
    for (const receive of project.pending.values()) receive({ type: "done", error });
    project.worker.postMessage({ close: true });
    project.worker.unref();
  }

  private trim() {
    let bytes = [...this.projects.values()].reduce((sum, p) => sum + p.memory, 0);
    for (const [root, project] of this.projects) {
      if (this.projects.size <= 4 && bytes <= 384 * 1024 * 1024) break;
      if (project.pending.size) continue;
      bytes -= project.memory;
      this.release(root, project);
    }
  }

  private acquire(root: string): Project {
    let project = this.projects.get(root);
    if (!project) {
      if (this.projects.size >= 8) throw new WorkspaceError("搜索项目过多，请稍后重试。", 429);
      const source = import.meta.url.endsWith(".ts");
      const url = new URL(source ? "./WorkspaceSearchWorker.ts" : "./WorkspaceSearchWorker.js", import.meta.url);
      const workerData = { root, disableRg: this.disableRg };
      // Development and Vitest run directly from TypeScript. Installed builds only need Node.
      const worker = source ? new Worker(
        'const {workerData:d}=require("node:worker_threads");require(d.loader).tsImport(d.url,d.parent)',
        { eval: true, workerData: { ...workerData, loader: createRequire(import.meta.url).resolve("tsx/esm/api"), url: url.href, parent: import.meta.url } },
      ) : new Worker(url, { workerData });
      const current: Project = { worker, pending: new Map(), cancelling: new Map(), memory: 0 };
      worker.on("message", (reply: SearchReply | { id: number; cancelled: true }) => {
        if ("cancelled" in reply) {
          clearTimeout(current.cancelling.get(reply.id));
          current.cancelling.delete(reply.id);
          return;
        }
        const { id, event, memory } = reply;
        if (memory) current.memory = memory;
        current.pending.get(id)?.(event);
      });
      worker.on("error", () => this.release(root, current, "搜索进程异常，请重试。"));
      worker.on("exit", () => this.release(root, current, "搜索已中断，请重试。"));
      project = current;
    }
    clearTimeout(project.expiry);
    this.projects.delete(root);
    this.projects.set(root, project);
    return project;
  }

  async run(root: string, options: SearchOptions, signal: AbortSignal, emit: (event: SearchEvent) => void) {
    if (signal.aborted) return;
    resolveWorkspacePath(root);
    const project = this.acquire(root);
    if (project.pending.size >= 4) throw new WorkspaceError("搜索请求过多，请稍后重试。", 429);
    const id = ++this.sequence;
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
        project.pending.delete(id);
        if (!project.pending.size && this.projects.get(root) === project) {
          project.expiry = setTimeout(() => this.release(root, project), 120_000);
          project.expiry.unref();
          this.trim();
        }
        resolve();
      };
      const cancel = () => {
        project.worker.postMessage({ id });
        // An expensive synchronous expression must not leave the project worker stuck.
        const watchdog = setTimeout(() => {
          this.release(root, project, "搜索进程无响应，请缩小范围后重试。");
          void project.worker.terminate();
        }, 5000);
        watchdog.unref();
        project.cancelling.set(id, watchdog);
        finish();
      };
      const timer = setTimeout(() => {
        emit({ type: "done", partial: "搜索超时" });
        cancel();
      }, 60_000);
      signal.addEventListener("abort", cancel, { once: true });
      project.pending.set(id, (event) => {
        emit(event);
        if (event.type === "done") finish();
      });
      project.worker.postMessage({ id, options } satisfies SearchRequest);
    });
  }

  invalidate(root: string) {
    this.projects.get(root)?.worker.postMessage({ invalidate: true });
  }

  close() {
    for (const [root, project] of this.projects) this.release(root, project, "工作台已关闭。");
  }
}
