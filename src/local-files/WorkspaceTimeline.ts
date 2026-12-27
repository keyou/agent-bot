import type { ToolStatus } from "../runtime/types.js";
import type { TurnViewState } from "../presentation/turnViewTypes.js";
import { toolTimestamp } from "../utils/toolTimestamp.js";
import { previewToolHeading, type PreviewToolHeading } from "./ToolCommandDisplay.js";
import { workspaceToolImagePaths } from "./WorkspaceToolImages.js";
import type { ExternalSession } from "./WorkspaceAppServerSessions.js";

export type WorkspaceActivity = { id: string } & (
  | { kind: "assistant" | "user" | "system" | "reasoning"; text: string | null; images: unknown; startedAt?: number | null }
  | { kind: "tool"; heading: PreviewToolHeading; imageCount?: number; toolKind: string | null; status: ToolStatus; startedAt?: number | null; completedAt?: number | null; spawnedThreads?: string[] | null }
);
export interface WorkspaceReasoning {
  id: string;
  after: string | null;
  parts: Array<{ index: number; text: string }>;
}

export function recordedWorkspaceTimeline(state: TurnViewState) {
  const activities = state.activities.map((activity): WorkspaceActivity => {
    const { id, kind } = activity;
    if (kind !== "tool") return { id, kind, text: activity.text,
      images: kind === "user" ? activity.localImagePaths : undefined,
      startedAt: kind === "user" ? activity.startedAt : undefined };
    const { tool } = activity;
    const heading = previewToolHeading(tool, "命令");
    return { id, kind, heading: { ...heading, title: heading.title.slice(0, 240) }, toolKind: tool.kind ?? null,
      imageCount: workspaceToolImagePaths(tool).length,
      status: tool.status, startedAt: tool.startedAt, completedAt: tool.completedAt, spawnedThreads: tool.spawnedThreads };
  });
  const reasoning = (state.reasoningItems ?? []).map((item): WorkspaceReasoning => ({
    id: item.itemId, after: item.afterActivityId ?? null,
    parts: item.summary.flatMap((text, index) => text?.trim() ? [{ index, text: text.slice(0, 512) }] : []),
  }));
  return { activities, reasoning };
}
type WorkspaceTool = { id: string; title: string; kind: string; command?: true; imageCount?: number; status: ToolStatus; startedAt?: number; completedAt?: number };
interface ExecutionGroup {
  kind: "execution";
  id: string;
  title: string;
  tools: WorkspaceTool[];
}
type WorkspaceMessage = { id: string; kind: "assistant" | "user" | "system"; text: string | null; images: unknown; startedAt?: number | null };
type ThinkingSummary = { title?: string; detail?: string };

interface SubagentRow {
  kind: "subagent";
  id: string;
  title: string;
  status: "running" | "failed" | "unknown";
  startedAt?: number;
}

// Older journals have no receiver IDs. Only consider children of this exact
// thread, created during this turn (thread/list timestamps have second precision).
function subagentPositions(activities: WorkspaceActivity[], children: ExternalSession[], start?: number, end?: number) {
  const positions = new Map<number, { rows: SubagentRow[]; replace: boolean }>();
  if (!children.length) return positions;
  const dispatched = new Map<string, number>();
  const legacy = new Map<number, string>();
  for (const [i, item] of activities.entries()) {
    if (item.kind !== "tool" || item.toolKind !== "subagent" || item.status === "failed") continue;
    if (item.spawnedThreads?.length) {
      for (const id of item.spawnedThreads) dispatched.set(id, i);
    } else if (item.heading.title.startsWith("派发子代理")) legacy.set(i, item.heading.title);
  }
  const ordered = [...children].sort((a,b) => a.createdAt.localeCompare(b.createdAt));
  for (const child of ordered) {
    const at = Date.parse(child.createdAt);
    let index = dispatched.get(child.remoteSessionId) ?? -1;
    if (index < 0) {
      if (!start || !at || at < Math.floor(start / 1000) * 1000 || end && at > end) continue;
      const label = child.subagent?.nickname;
      for (const [i, title] of legacy) {
        if (title === "派发子代理" && index < 0) index = i;
        if ((label && title.endsWith(label)) || title.endsWith(child.remoteSessionId.slice(-8))) {
          index = i;
          break;
        }
      }
      if (index >= 0) legacy.delete(index);
      else if (!end && !activities.some(item => item.id.startsWith("subagents:"))) continue;
    }
    const replace = index >= 0;
    if (!replace) {
      index = activities.findIndex(item => item.id.startsWith("subagents:") || (item.startedAt ?? 0) > at);
      if (index < 0) index = activities.length;
    }
    const group = positions.get(index) ?? { rows: [], replace };
    group.rows.push({ kind: "subagent", id: child.localSessionId,
      title: child.subagent?.nickname || "子代理", startedAt: at || undefined,
      status: child.status === "running" || child.status === "failed" ? child.status : "unknown" });
    positions.set(index, group);
  }
  return positions;
}

const reasoningPart = /^reasoning:(.+):(\d+)$/u;
const isNativeReasoning = (activity: WorkspaceActivity) => activity.kind === "reasoning" && !activity.id.startsWith("commentary:");

function reasoningSummary(excerpt: string): ThinkingSummary {
  const [first, ...body] = excerpt.split(/\r?\n/u);
  const line = first!.replace(/^#{1,6}\s+/u, "").trim();
  const title = /^(?:\*\*(.+)\*\*|__(.+)__)$/u.exec(line);
  const detail = body.join("\n").trim() || undefined;
  if (!title && /^(?:\*\*|__|#{1,6}$)/u.test(line)) return { detail };
  const text = title?.[1] ?? title?.[2] ?? line;
  return text.length > 140 ? { title: `${text.slice(0, 139)}…`, detail: excerpt } : { title: text || undefined, detail };
}

function reasoningUpdates(activities: WorkspaceActivity[], saved: WorkspaceReasoning[]) {
  const positions = new Map(activities.map((item, index) => [item.id, index]));
  const markers = new Map<string, Map<number, { position: number; text: string | null }>>();
  for (const [index, activity] of activities.entries()) {
    if (activity.kind !== "reasoning" || !isNativeReasoning(activity)) continue;
    const match = reasoningPart.exec(activity.id);
    const id = match?.[1] ?? activity.id;
    let parts = markers.get(id);
    if (!parts) { parts = new Map(); markers.set(id, parts); }
    const section = match ? Number(match[2]) : 0;
    parts.set(section, { position: index, text: activity.text });
  }
  const result = new Map<number, ThinkingSummary>();
  const add = (index: number, text: string | null) => {
    const excerpt = text?.trim().slice(0, 512);
    if (!excerpt || /^[*_#\s]+$/u.test(excerpt)) return;
    const { title, detail } = reasoningSummary(excerpt);
    result.set(index, { title: title ?? result.get(index)?.title, detail });
  };
  for (const item of saved) {
    const parts = markers.get(item.id);
    markers.delete(item.id);
    const anchor = item.after === null ? -1 : positions.get(item.after);
    let position = anchor === undefined ? parts?.values().next().value?.position : anchor + 1;
    if (position === undefined) continue;
    const projected = new Map(item.parts.map((part) => [part.index, part.text]));
    const sections = [...new Set([...projected.keys(), ...(parts?.keys() ?? [])])].sort((a, b) => a - b);
    for (const section of sections) {
      const marker = parts?.get(section);
      const summary = projected.get(section);
      const sectionPosition = marker?.position ?? position;
      add(sectionPosition, summary?.trim() ? summary : marker?.text ?? null);
      position = Math.max(position, sectionPosition);
    }
  }
  for (const parts of markers.values()) for (const { position, text } of parts.values()) add(position, text);
  return result;
}

/** Visible messages split execution stretches; native summary sections update the title in arrival order. */
export function workspaceTimeline(
  activities: WorkspaceActivity[], saved: WorkspaceReasoning[], answer?: string | null, showThinking = false,
  children: ExternalSession[] = [], startedAt?: number, completedAt?: number,
) {
  const reasoningAt = reasoningUpdates(activities, saved);
  const childrenAt = subagentPositions(activities, children, startedAt, completedAt);
  const rows: Array<ExecutionGroup | WorkspaceMessage | SubagentRow | { kind: "reasoning"; id: string; title: string; detail?: string }> = [];
  let group: ExecutionGroup | undefined, title: string | undefined, thinking: ThinkingSummary | undefined;
  for (let index = 0; index <= activities.length; index++) {
    const next = reasoningAt.get(index);
    if (next) {
      thinking = next;
      if (next.title) { title = next.title; if (group) group.title = title; }
    }
    const activity = activities[index];
    const spawned = childrenAt.get(index);
    if (spawned) {
      rows.push(...spawned.rows);
      group = title = undefined; thinking = undefined;
      if (spawned.replace) continue;
    }
    if (!activity) break;
    if (childrenAt.size && activity.id.startsWith("subagents:")) continue;
    if (isNativeReasoning(activity)) continue;
    if (activity.kind === "tool") {
      if (!group) {
        group = { kind: "execution", id: `tools:${activity.id}`, title: title ?? "工具执行", tools: [] };
        rows.push(group);
      }
      const { heading } = activity;
      group.tools.push({ id: activity.id, title: heading.title, kind: heading.repl ? "repl" : activity.toolKind || "tool",
        command: heading.command, status: activity.status, imageCount: activity.imageCount || undefined,
        startedAt: toolTimestamp(activity.startedAt), completedAt: toolTimestamp(activity.completedAt) });
    } else {
      const kind = activity.kind === "assistant" && /^(?:model-queue|context-compaction):/u.test(activity.id) ? "system"
        : activity.kind === "reasoning" ? "assistant" : activity.kind;
      if (kind === "assistant" && activity.text === answer && index === activities.length - 1) {
        group = title = undefined; thinking = undefined; continue;
      }
      if (!activity.text?.trim() && !(kind === "user" && Array.isArray(activity.images) && activity.images.length)) continue;
      rows.push({ ...activity, kind });
      group = title = undefined; thinking = undefined;
    }
  }
  if (showThinking && !answer && thinking && !group && (title || thinking.detail)) {
    rows.push({ kind: "reasoning", id: "workspace:thinking", title: title || "思考摘要", detail: thinking.detail });
  }
  return rows;
}
