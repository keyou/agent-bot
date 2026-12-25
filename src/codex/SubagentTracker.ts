import { z } from "zod";
import type { ToolState } from "../runtime/types.js";

const call = z.object({
  id: z.string().min(1),
  senderThreadId: z.string().nullish(),
  tool: z.string(),
  status: z.string().optional(),
  receiverThreadIds: z.array(z.string()).nullish(),
  agentsStates: z.record(z.string(), z.object({ status: z.string() })).nullish(),
  agentNickname: z.string().nullish(),
});

const names = new Map([
  ["spawnAgent", "派发子代理"], ["sendInput", "向子代理发送任务"], ["followupTask", "追加子代理任务"],
  ["wait", "等待子代理"], ["closeAgent", "关闭子代理"], ["resumeAgent", "恢复子代理"],
  ["sendMessage", "向子代理发送消息"], ["interruptAgent", "中断子代理"], ["listAgents", "列出子代理"],
]);

export interface Collaboration {
  action: string;
  targets: string[];
  states: Record<string, { status: string }>;
}

export function collaborationTool(item: unknown, threadId: string, started: boolean, startedAt?: number, completedAt?: number) {
  const parsed = call.safeParse(item);
  if (!parsed.success) return;
  const { id, senderThreadId, tool: action, status, receiverThreadIds, agentsStates, agentNickname } = parsed.data;
  const title = names.get(action);
  if (!title || (senderThreadId && senderThreadId !== threadId)) return;
  const states = agentsStates ?? {};
  const targets = [...new Set([...(receiverThreadIds ?? []), ...Object.keys(states)])].filter(t => t && t !== threadId);
  const label = agentNickname?.trim().slice(0, 48) || targets.slice(0, 3).map(t => t.slice(-8)).join("、");
  const tool: ToolState = {
    id, kind: "subagent", title: label ? title + " · " + label : title,
    ...(action === "spawnAgent" && targets.length ? { spawnedThreads: targets } : {}),
    status: status === "failed" || status === "interrupted" ? "failed"
      : started || status === "inProgress" ? "running" : "completed",
    startedAt, completedAt,
  };
  return { tool, collaboration: { action, targets, states } };
}

interface ChildTurn {
  id: string;
  status: string;
  startedAt?: number | null;
  completedAt?: number | null;
}

type Outcome = "completed" | "failed" | "unknown";

interface Dispatch {
  since: number;
  turnId?: string;
  missed: number;
  status: "running" | Outcome;
}

// A completed collaboration call acknowledges submission, not execution. Never
// use the previous turn's result to satisfy a new sendInput on the same thread.
export class SubagentTracker {
  private readonly children = new Map<string, Dispatch>();
  private readonly seen = new Set<string>();
  private readonly finishedTurns = new Set<string>();
  private readonly starts = new Map<string, number>();
  private timer?: NodeJS.Timeout;
  private finish?: (outcome: Outcome) => void;
  private lastProgress?: string;
  private disposed = false;

  constructor(
    readonly turnId: string,
    private readonly report: (text: string) => void,
    private readonly latest: (threadId: string) => Promise<ChildTurn | undefined>,
  ) {}

  get waiting(): boolean { return !!this.finish; }

  observe(tool: ToolState, call: Collaboration, since: number): boolean {
    if (this.seen.has(tool.id)) return false;
    if (tool.status === "running") {
      this.starts.set(tool.id, tool.startedAt ?? since);
      return true;
    }
    this.seen.add(tool.id);
    const started = this.starts.get(tool.id) ?? tool.startedAt ?? since;
    this.starts.delete(tool.id);
    if (tool.status === "failed") return true;
    for (const id of call.targets) {
      const status = call.states[id]?.status;
      if (call.action === "spawnAgent" || call.action === "sendInput" || call.action === "followupTask") {
        this.children.set(id, { since: started, missed: 0, status: "running" });
        if (call.action !== "spawnAgent") continue;
      }
      // Metadata on messaging/list calls may still describe a previous dispatch.
      if (call.action !== "spawnAgent" && call.action !== "wait"
        && call.action !== "closeAgent" && call.action !== "interruptAgent") continue;
      const child = this.children.get(id);
      if (!child || child.status !== "running") continue;
      if (status === "errored" || status === "interrupted" || status === "shutdown" || status === "notFound"
        || call.action === "interruptAgent") child.status = "failed";
      else if (status === "completed" || call.action === "closeAgent") child.status = "completed";
    }
    this.changed();
    return true;
  }

  activity(id: string, kind: string, since: number, eventId?: string): void {
    if (eventId && this.seen.has(eventId)) return;
    if (eventId) this.seen.add(eventId);
    const child = this.children.get(id);
    if (kind === "started" && !child) this.children.set(id, { since, missed: 0, status: "running" });
    else if (child?.status === "running" && (kind === "completed" || kind === "interrupted")) {
      child.status = kind === "completed" ? "completed" : "failed";
    } else return;
    this.changed();
  }

  childTurn(id: string, turn: ChildTurn, live = true): boolean {
    const child = this.children.get(id);
    if (this.disposed || child?.status !== "running" || !turn.id || this.finishedTurns.has(turn.id)) return false;
    const timestamp = turn.completedAt ?? turn.startedAt;
    if (child.turnId && child.turnId !== turn.id && live && turn.status !== "inProgress") return false;
    if (timestamp != null && timestamp < Math.floor(child.since / 1000) && turn.status !== "inProgress"
      && !(turn.completedAt == null && child.turnId === turn.id)) return false;
    if (!live && timestamp == null && turn.status !== "inProgress" && child.turnId !== turn.id) return false;
    if (turn.status === "inProgress") child.turnId = turn.id;
    else if (turn.status === "completed") child.status = "completed";
    else if (turn.status === "failed" || turn.status === "interrupted") child.status = "failed";
    else return false;
    if (child.status !== "running") this.finishedTurns.add(turn.id);
    child.missed = 0;
    this.changed();
    return true;
  }

  wait(finish: (outcome: Outcome) => void): boolean {
    if (!this.pending().length) return false;
    this.finish = finish;
    this.changed();
    void this.poll();
    return true;
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    this.finish = undefined;
  }

  private pending() {
    return [...this.children].filter(([, child]) => child.status === "running");
  }

  private changed(): void {
    if (!this.children.size || this.disposed) return;
    const pending = this.pending().length;
    const children = [...this.children.values()];
    const failed = children.filter(c => c.status === "failed").length;
    const unknown = children.filter(c => c.status === "unknown").length;
    const text = [`已派发 ${children.length} 个子代理`,
      pending ? (this.waiting ? `正在等待 ${pending} 个子代理结束` : `执行中 ${pending}`) : undefined,
      failed ? `失败或中断 ${failed}` : undefined, unknown ? `状态未确认 ${unknown}` : undefined,
      !pending && !failed && !unknown ? "全部完成" : undefined].filter(Boolean).join(" · ");
    if (this.lastProgress !== text) {
      this.lastProgress = text;
      this.report(text);
    }
    if (!pending && this.finish) {
      const finish = this.finish;
      this.dispose();
      finish(unknown ? "unknown" : failed ? "failed" : "completed");
    }
  }

  private async poll(): Promise<void> {
    for (const [id, child] of this.pending()) {
      if (this.disposed) return;
      const turn = await this.latest(id).catch(() => undefined);
      if (this.disposed || this.children.get(id) !== child || child.status !== "running") continue;
      if (turn && this.childTurn(id, turn, false)) continue;
      // Bound missing/unreadable results, not the lifetime of a confirmed running child.
      if (++child.missed >= 24) {
        child.status = "unknown";
        this.changed();
      }
    }
    if (!this.disposed) this.timer = setTimeout(() => void this.poll(), 5_000).unref();
  }
}
