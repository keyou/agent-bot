import { randomUUID } from "node:crypto";
import type { View } from "./windows.js";
import { present, views } from "./windows.js";
import { sendControls } from "./windowControls.js";

type Query = { type: "exit-check" } | { type: "exit-save" } | { type: "exit-confirm"; count: number; install: boolean };
const pending = new Map<View, { id: string; finish: (value: unknown) => void }>();

export function exitReply(view: View, value: unknown) {
  const reply = value as { id?: unknown; result?: unknown } | null;
  const request = pending.get(view);
  if (request && request.id === reply?.id) request.finish(reply.result);
}

function ask(view: View, query: Query, timeout?: number) {
  return new Promise<unknown>((resolve) => {
    const web = view.window.webContents;
    const id = randomUUID();
    const cancel = () => finish(undefined);
    const finish = (value: unknown) => {
      if (pending.get(view)?.id !== id) return;
      clearTimeout(timer);
      web.off("destroyed", cancel);
      web.off("render-process-gone", cancel);
      web.off("did-navigate", cancel);
      pending.delete(view);
      resolve(value);
    };
    const timer = timeout ? setTimeout(cancel, timeout) : undefined;
    pending.set(view, { id, finish });
    web.once("destroyed", cancel);
    web.once("render-process-gone", cancel);
    web.once("did-navigate", cancel);
    sendControls(web, { ...query, id });
  });
}

export async function prepareExit(active: View | undefined, install: boolean) {
  const workspaces = () => [...views.values()].filter((v) => v.target && v.ready && !v.window.isDestroyed());
  const open = workspaces();
  const counts = await Promise.all(
    open.map(async (v) => {
      const count = await ask(v, { type: "exit-check" }, 2400);
      return typeof count === "number" && Number.isSafeInteger(count) && count > 0 ? count : 0;
    }),
  );
  const count = counts.reduce((sum, n) => sum + n, 0);
  if (count) {
    const available = workspaces();
    const parent =
      active && available.includes(active) ? active : (available.find((v) => counts[open.indexOf(v)]) ?? available[0]);
    if (parent) {
      present(parent);
      if ((await ask(parent, { type: "exit-confirm", count, install })) !== true) return false;
    }
  }
  const failed = (
    await Promise.all(
      workspaces().map(async (view) => {
        const saved = await ask(view, { type: "exit-save" }, 30000);
        return saved !== true && !view.window.isDestroyed() ? view : undefined;
      }),
    )
  ).find(Boolean);
  if (failed) {
    present(failed);
    sendControls(failed.window.webContents, {
      type: "notice",
      message: "未能保存本机草稿，已保留窗口。请检查磁盘空间后重试。",
    });
    return false;
  }
  return true;
}
