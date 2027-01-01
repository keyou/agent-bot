import { Notification } from "electron";
import { z } from "zod";
import { digest } from "./ProfileCloud.js";
import type { View } from "./windows.js";
const messages = { turn_completed: "任务已完成", turn_failed: "任务执行失败", approval_requested: "任务等待审批" };
const activity = z.object({
  eventId: z.string().max(128).optional(),
  id: z.string().min(1).max(512),
  type: z.enum([
    "turn_completed",
    "turn_failed",
    "approval_requested",
    "approval_resolved",
    "turn_cancelled",
    "turn_started",
  ]),
  reading: z.boolean(),
});
const visible = new Map<string, Notification>();
export function dismiss(key = "") {
  for (const [id, n] of visible)
    if (id.startsWith(key)) {
      n.close();
      visible.delete(id);
    }
}
export function notify(
  view: View,
  input: unknown,
  prefs: { notifications: boolean; seen: string[] },
  save: () => void,
  open: (task: string) => void,
) {
  const event = activity.safeParse(input);
  if (!event.success || !view.target) return;
  const { eventId, id, type, reading } = event.data;
  const task = view.target.key + "/" + id;
  if (type === "approval_resolved" || type === "turn_started" || type === "turn_cancelled") {
    dismiss(task + "/");
    return;
  }
  const key = digest(task + "/" + type + "/" + (eventId || Math.floor(Date.now() / 4000)));
  if (prefs.seen.includes(key)) return;
  dismiss(task + "/");
  prefs.seen = [key, ...prefs.seen.slice(0, 499)];
  save();
  if (!prefs.notifications || !Notification.isSupported() || (reading && view.window.isFocused())) return;
  try {
    const notification = new Notification({ title: "AgentBot", body: messages[type] });
    visible.set(task + "/" + key, notification);
    notification.once("click", () => {
      if (!view.window.isDestroyed()) open(id);
    });
    notification.once("close", () => visible.delete(task + "/" + key));
    notification.show();
  } catch {
    /* Workspace also has unread indicators. */
  }
}
