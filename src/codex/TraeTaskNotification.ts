import { TASK_NOTIFICATION_ACTIVITY_PREFIX } from "../runtime/types.js";

export interface TaskNotificationActivity {
  activityId: string;
  text: string;
}

export function readTaskNotification(item: unknown): TaskNotificationActivity | undefined {
  if (!isRecord(item) || item.type !== "taskNotification" || typeof item.id !== "string"
    || !item.id.trim() || !Array.isArray(item.content)) return;

  for (const block of item.content) {
    if (!isRecord(block) || block.type !== "text" || typeof block.text !== "string" || block.text.length > 16_384) continue;
    const payload = /^<task-notification>\s*([\s\S]*?)\s*<\/task-notification>$/u.exec(block.text.trim())?.[1];
    if (!payload) continue;
    const status = field(payload, "status");
    const summary = field(payload, "summary");
    if (!status && !summary) continue;
    const taskId = field(payload, "task-id");
    const label = status === "completed" ? "后台任务已完成"
      : status === "failed" ? "后台任务失败"
        : status === "stopped" || status === "cancelled" || status === "canceled" || status === "interrupted" || status === "killed" ? "后台任务已停止"
          : status === "timeout" || status === "timed_out" ? "后台任务超时" : "后台任务通知";
    const title = label + (taskId && /^[a-z\d][a-z\d._-]{0,63}$/iu.test(taskId) ? ` · #${taskId}` : "");
    const exitCode = /^Shell task (?:completed|failed) with exit code (-?\d{1,12})$/iu.exec(summary ?? "")?.[1];
    // Keep the reported summary as text. Do not surface or read the output-file field.
    const characters = Array.from(summary?.replace(/[\u0000-\u001f\u007f-\u009f]/gu, " ").trim() ?? "");
    const detail = characters.slice(0, 360).join("").replaceAll("```", "'''") + (characters.length > 360 ? "…" : "");
    const text = exitCode !== undefined ? `${title} · Shell 退出码 ${exitCode}`
      : detail ? `${title}\n\n\`\`\`\n${detail}\n\`\`\`` : title;
    return { activityId: TASK_NOTIFICATION_ACTIVITY_PREFIX + item.id, text };
  }
}

export function readTaskNotifications(items: unknown): TaskNotificationActivity[] {
  return Array.isArray(items) ? items.flatMap((item) => {
    const activity = readTaskNotification(item);
    return activity ? [activity] : [];
  }) : [];
}

function field(payload: string, name: "status" | "task-id" | "summary"): string | undefined {
  const value = new RegExp(`(?:^|\\n)[ \\t]*<${name}>([\\s\\S]*?)</${name}>(?=[ \\t]*(?:\\r?\\n|$))`, "u").exec(payload)?.[1]?.trim();
  return value || undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
