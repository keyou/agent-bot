import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { desktopSecret } from "./DesktopContract.js";
import { authorization, type Target } from "./targets.js";

const state = z.object({
  enabled: z.boolean(),
  signedIn: z.boolean().optional(),
  accountId: z.string().optional(),
  account: z.object({ name: z.string(), avatar: z.string().nullish(), origin: z.string() }).optional(),
  pending: z.boolean().optional(),
  url: z.string().optional(),
});
const unavailable = "无法注册这台设备，请检查本机服务和云端连接。";
export type HostState = z.infer<typeof state>;

// The Host creates and keeps the device key. Desktop only receives its short-lived consent request.
export async function deviceSession(target: Target) {
  if (!target.home || target.device) throw new Error("只能注册本机。");
  const access = await target.access();
  const base = access.origin + target.prefix + "/workspace";
  const headers = authorization(access);
  async function request(path: string, action?: string, csrf?: string) {
    const response = await fetch(base + path, {
      signal: AbortSignal.timeout(20000),
      redirect: "error",
      method: action ? "POST" : "GET",
      headers: action
        ? { ...headers, origin: access.origin, "content-type": "application/json", "x-workspace-csrf": csrf! }
        : headers,
      body: action ? JSON.stringify({ action }) : undefined,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(unavailable);
    }
    return response.json();
  }
  const read = async () => state.parse(await request("/device-login"));
  const csrf = async () => z.object({ csrf: z.string().min(1) }).parse(await request("/session"));
  return { read, request, csrf };
}

export async function prepareRegistration(target: Target, origin: string, signal: AbortSignal) {
  const { read, request, csrf: getCsrf } = await deviceSession(target);
  const status = await read();
  if (status.signedIn) {
    if (status.account && status.account.origin !== origin) throw new Error("本机账号与客户端使用的服务地址不同。");
    return;
  }
  if (!status.enabled) throw new Error("本机服务已关闭云端连接。");
  if (status.pending) throw new Error("本机已有设备授权正在进行，请完成或取消后再试。");
  const { csrf } = await getCsrf();
  const cancel = async () => {
    await request("/device-login", "cancel", csrf).catch(() => undefined);
  };
  signal.throwIfAborted();
  try {
    const started = state.parse(await request("/device-login", "login", csrf));
    signal.throwIfAborted();
    const url = new URL(started.url ?? "");
    if (url.origin !== origin || url.pathname !== "/" || url.username || url.password || url.searchParams.size !== 1)
      throw new Error("本机服务和桌面端的登录地址不一致。");
    const id = desktopSecret.parse(url.searchParams.get("login"));
    return {
      id,
      cancel,
      async completed() {
        for (let i = 0; i < 30; i++) {
          const status = await read();
          if (status.signedIn) return true;
          if (!status.pending) return false;
          await delay(500);
        }
        return false;
      },
    };
  } catch (error) {
    await cancel();
    throw error;
  }
}
