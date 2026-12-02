import type { TurnActivity, TurnViewState } from "./turnViewTypes.js";
import { modelQueueLabel } from "./turnStatus.js";

export const USER_ACTIVITY_ICON = "\u{1f64b}";

export function normalizeTurnActivity(activity: TurnActivity): TurnActivity {
  let normalized = activity;
  // Recognize saved system records by their generated IDs, never by message text.
  if (activity.kind === "assistant") {
    if (activity.id.startsWith("context-compaction:")) normalized = { ...activity, kind: "system", category: "context_compaction" };
    if (activity.id.startsWith("model-queue:")) normalized = { ...activity, kind: "system", category: "model_queue" };
  }
  if (normalized.kind === "system" && normalized.category === "context_compaction") {
    const text = normalized.text.replace(/^Codex (?=正在压缩上下文|已完成(?:本轮第 \d+ 次)?上下文压缩)/u, "");
    if (text !== normalized.text) return { ...normalized, text };
  }
  return normalized;
}

export function isCommentaryActivity(activity: TurnActivity): boolean {
  const normalized = normalizeTurnActivity(activity);
  return normalized.kind === "assistant"
    || (normalized.kind === "reasoning" && normalized.id.startsWith("commentary:"));
}

export function systemActivityQuote(text: string): string {
  return text.split(/\r?\n/u).map((line) => line ? `> ${line}` : ">").join("\n");
}

export function liveModelQueueActivity(state: TurnViewState): { id: string; label: string; startedAt: number } | undefined {
  const label = modelQueueLabel(state);
  const startedAt = state.modelQueueStartedAt;
  if (!label || !state.modelQueueActivityId || startedAt === undefined || !Number.isFinite(startedAt)) return undefined;
  return { id: state.modelQueueActivityId, label, startedAt };
}

export function formatModelQueueDuration(durationMs: number): string {
  const seconds = Math.max(0, Math.floor(durationMs / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const time = `${String(minutes).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
  return hours > 0 ? `${String(hours).padStart(2, "0")}:${time}` : time;
}
