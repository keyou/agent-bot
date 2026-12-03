import type { ToolStatus } from "../runtime/types.js";

export type WorkspaceActivity = { id: string } & (
  | { kind: "assistant" | "user" | "system" | "reasoning"; text: string | null; images: unknown }
  | { kind: "tool"; title: string | null; status: ToolStatus }
);
export interface WorkspaceReasoning {
  id: string;
  after: string | null;
  summary: string | null;
  completed?: boolean | 0 | 1 | null;
}
type WorkspaceTool = Pick<Extract<WorkspaceActivity, { kind: "tool" }>, "id" | "title" | "status">;
interface ExecutionGroup {
  kind: "execution";
  id: string;
  title: string;
  reasoning?: { id: string; completed: boolean };
  tools: WorkspaceTool[];
}

const reasoningPart = /^reasoning:(.+):\d+$/u;
const reasoningId = (activity: WorkspaceActivity) => activity.kind === "reasoning" && !activity.id.startsWith("commentary:")
  ? reasoningPart.exec(activity.id)?.[1] ?? activity.id : undefined;

export function reasoningGroupTitle(summary: string | null): string {
  const line = summary?.trim().split(/\r?\n/u, 1)[0]?.replace(/^#{1,6}\s+/u, "").trim() ?? "";
  const title = /^(?:\*\*(.+)\*\*|__(.+)__)$/u.exec(line);
  const text = title?.[1] ?? title?.[2] ?? line;
  return text.length > 140 ? `${text.slice(0, 139)}…` : text || "思考过程";
}

/** Preserve activity order; a visible message or new reasoning item ends the preceding tool group. */
export function workspaceTimeline(activities: WorkspaceActivity[], saved: WorkspaceReasoning[], answer?: string | null) {
  const positions = new Map(activities.map((item, index) => [item.id, index]));
  const summaryPositions = new Map<string, number>();
  const items = new Map(saved.map((item) => [item.id, item]));
  for (const [index, activity] of activities.entries()) {
    if (activity.kind !== "reasoning") continue;
    const id = reasoningId(activity);
    if (!id) continue;
    if (!summaryPositions.has(id)) summaryPositions.set(id, index);
    const item = items.get(id);
    if (!item) items.set(id, { id, after: activities[index - 1]?.id ?? null, summary: activity.text });
    else if (!item.summary?.trim() && activity.text?.trim()) items.set(id, { ...item, summary: activity.text });
  }

  const reasoningAt = new Map<number, WorkspaceReasoning[]>();
  for (const item of items.values()) {
    const anchor = item.after === null ? -1 : positions.get(item.after);
    const index = anchor === undefined ? summaryPositions.get(item.id) : anchor + 1;
    if (index === undefined) continue;
    const list = reasoningAt.get(index) ?? [];
    list.push(item); reasoningAt.set(index, list);
  }

  const rows: Array<ExecutionGroup | Exclude<WorkspaceActivity, { kind: "tool" }>> = [];
  let group: ExecutionGroup | undefined;
  for (let index = 0; index <= activities.length; index++) {
    for (const item of reasoningAt.get(index) ?? []) {
      group = { kind: "execution", id: `reasoning:${item.id}`, title: reasoningGroupTitle(item.summary),
        reasoning: { id: item.id, completed: Boolean(item.completed) }, tools: [] };
      rows.push(group);
    }
    const activity = activities[index];
    if (!activity) break;
    if (reasoningId(activity)) continue;
    if (activity.kind === "tool") {
      if (!group) {
        group = { kind: "execution", id: `tools:${activity.id}`, title: "工具执行", tools: [] };
        rows.push(group);
      }
      group.tools.push({ id: activity.id, title: activity.title, status: activity.status });
    } else {
      const kind = activity.kind === "assistant" && /^(?:model-queue|context-compaction):/u.test(activity.id) ? "system" : activity.kind;
      if (kind === "assistant" && activity.text === answer && index === activities.length - 1) continue;
      if (!activity.text && !(kind === "user" && Array.isArray(activity.images) && activity.images.length)) continue;
      rows.push({ ...activity, kind });
      group = undefined;
    }
  }
  return rows;
}
