import type { ToolStatus } from "../runtime/types.js";
import { toolTimestamp } from "../utils/toolTimestamp.js";
import type { PreviewToolHeading } from "./ToolCommandDisplay.js";

export type WorkspaceActivity = { id: string } & (
  | { kind: "assistant" | "user" | "system" | "reasoning"; text: string | null; images: unknown }
  | { kind: "tool"; heading: PreviewToolHeading; toolKind: string | null; status: ToolStatus; startedAt?: number | null; completedAt?: number | null }
);
export interface WorkspaceReasoning {
  id: string;
  after: string | null;
  parts: Array<{ index: number; text: string }>;
}
type WorkspaceTool = { id: string; title: string; kind: string; command?: true; status: ToolStatus; startedAt?: number; completedAt?: number };
interface ExecutionGroup {
  kind: "execution";
  id: string;
  title: string;
  tools: WorkspaceTool[];
}

const reasoningPart = /^reasoning:(.+):(\d+)$/u;
const isNativeReasoning = (activity: WorkspaceActivity) => activity.kind === "reasoning" && !activity.id.startsWith("commentary:");

function reasoningTitle(summary: string | null): string | undefined {
  const line = summary?.trim().split(/\r?\n/u, 1)[0]?.replace(/^#{1,6}\s+/u, "").trim() ?? "";
  const title = /^(?:\*\*(.+)\*\*|__(.+)__)$/u.exec(line);
  if (!title && /^(?:\*\*|__|#{1,6}$)/u.test(line)) return undefined;
  const text = title?.[1] ?? title?.[2] ?? line;
  return text.length > 140 ? `${text.slice(0, 139)}…` : text || undefined;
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
  const result = new Map<number, { title?: string; excerpt: string }>();
  const add = (index: number, text: string | null) => {
    const excerpt = text?.trim().slice(0, 512);
    if (!excerpt || /^[*_#\s]+$/u.test(excerpt)) return;
    result.set(index, { title: reasoningTitle(excerpt) ?? result.get(index)?.title, excerpt });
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
) {
  const reasoningAt = reasoningUpdates(activities, saved);
  const rows: Array<ExecutionGroup | Exclude<WorkspaceActivity, { kind: "tool" }>> = [];
  let group: ExecutionGroup | undefined, title: string | undefined, thinking: string | undefined;
  for (let index = 0; index <= activities.length; index++) {
    const next = reasoningAt.get(index);
    if (next) {
      thinking = next.excerpt;
      if (next.title) { title = next.title; if (group) group.title = title; }
    }
    const activity = activities[index];
    if (!activity) break;
    if (isNativeReasoning(activity)) continue;
    if (activity.kind === "tool") {
      if (!group) {
        group = { kind: "execution", id: `tools:${activity.id}`, title: title ?? "工具执行", tools: [] };
        rows.push(group);
      }
      const { heading } = activity;
      group.tools.push({ id: activity.id, title: heading.title, kind: heading.repl ? "repl" : activity.toolKind || "tool",
        command: heading.command, status: activity.status,
        startedAt: toolTimestamp(activity.startedAt), completedAt: toolTimestamp(activity.completedAt) });
    } else {
      const kind = activity.kind === "assistant" && /^(?:model-queue|context-compaction):/u.test(activity.id) ? "system"
        : activity.kind === "reasoning" ? "assistant" : activity.kind;
      if (kind === "assistant" && activity.text === answer && index === activities.length - 1) { group = title = thinking = undefined; continue; }
      if (!activity.text?.trim() && !(kind === "user" && Array.isArray(activity.images) && activity.images.length)) continue;
      rows.push({ ...activity, kind });
      group = title = thinking = undefined;
    }
  }
  if (showThinking && !answer && thinking && !group) {
    rows.push({ kind: "reasoning", id: "workspace:thinking", text: thinking, images: null });
  }
  return rows;
}
