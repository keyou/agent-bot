import path from "node:path";
import { z } from "zod";
import { digest } from "./ProfileCloud.js";
import { profile, ProfileError, type Access, type Target } from "./targets.js";

const health = z.object({
  ready: z.literal(true),
  profileId: z.string().min(1).max(200),
  workspaceUrl: z.string().url(),
  workspace: z.object({ port: z.number().int().min(1).max(65535) }),
  desktopAccess: z.undefined().optional(),
});
const descriptor = z.object({
  version: z.literal(1),
  host: z.object({ instance: z.string().min(1).max(128) }),
  basePath: z.string(),
});
const unavailable = () => new ProfileError("无法使用本机兼容连接，请检查 CLI 的工作台和回环访问设置，或升级服务。");
const changed = () => new ProfileError("本机服务已更换，请刷新执行环境后重新连接。");

async function probe(base: string) {
  const r = await fetch(base + "/protocol", { signal: AbortSignal.timeout(4000), redirect: "error" });
  if (!r.ok) throw unavailable();
  const result = descriptor.safeParse(await r.json());
  if (!result.success || result.data.basePath + "/workspace" !== new URL(base).pathname) throw unavailable();
  return result.data.host.instance;
}

// Older CLI versions expose a loopback-only automatic Workspace session. Establish
// it on selection, never during discovery. No browser or renderer cookies are used.
export async function legacyLocal(
  home: string,
  defaultHome: boolean,
  status: unknown,
  previous?: Target,
): Promise<Target> {
  const checked = health.safeParse(status);
  if (!checked.success) throw unavailable();
  const { profileId, workspace, workspaceUrl } = checked.data;
  const url = new URL(workspaceUrl);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    !url.pathname.endsWith("/workspace") ||
    url.pathname.includes("//") ||
    /%(2f|5c|2e|00)/i.test(url.pathname)
  )
    throw unavailable();
  // The CLI may advertise its LAN/public URL. Only the port from local health is trusted.
  const origin = "http://127.0.0.1:" + workspace.port;
  const base = origin + url.pathname;
  const instance = await probe(base);
  const key = digest(JSON.stringify(["local-compat", home, profileId, base]));
  if (previous?.key === key && previous.legacyInstance === instance) return previous;
  let session: Promise<Access> | undefined;
  let expires = 0;
  async function login(): Promise<Access> {
    if (profile(home) || (await probe(base)) !== instance) throw changed();
    const info = await fetch(base + "/session", { signal: AbortSignal.timeout(4000), redirect: "error" });
    if (!info.ok || info.headers.get("x-agentbot-workspace-instance") !== instance) throw changed();
    const state = await info.json();
    if (state.available !== true || state.auth !== "automatic") throw unavailable();
    const res = await fetch(base + "/login", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(4000),
      headers: { origin, "content-type": "application/json" },
      body: "{}",
    });
    if (!res.ok) throw unavailable();
    const body = await res.json();
    const cookies = res.headers.getSetCookie();
    const field = cookies[0] || "";
    const cookie = field.split(";")[0];
    const age = Number(/;\s*Max-Age=(\d+)/i.exec(field)?.[1]);
    if (
      body.auth !== "automatic" ||
      !body.csrf ||
      cookies.length !== 1 ||
      !/^agentbot_workspace_[a-f0-9]{16}=[\w-]{43}$/.test(cookie) ||
      !/;\s*HttpOnly\b/i.test(field) ||
      !/;\s*SameSite=Strict\b/i.test(field) ||
      !Number.isSafeInteger(age) ||
      age <= 0
    )
      throw unavailable();
    expires = Date.now() + Math.min(age, 28800) * 1000;
    return { origin, cookie };
  }
  return {
    home,
    key,
    legacyInstance: instance,
    localProfileId: profileId,
    online: true,
    name: defaultHome ? "本机" : "本机 · " + path.basename(home),
    detail: defaultHome ? "当前电脑 · 兼容连接" : "CLI 兼容连接 · Profile " + profileId,
    prefix: url.pathname.slice(0, -"/workspace".length),
    access() {
      if (expires && Date.now() >= expires) {
        session = undefined;
        expires = 0;
      }
      return (session ??= login().catch((error) => {
        session = undefined;
        throw error instanceof ProfileError ? error : unavailable();
      }));
    },
  };
}
