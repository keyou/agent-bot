import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import { z } from "zod";
import { desktopSecret } from "./DesktopContract.js";
import { digest, type Cloud, type Device } from "./ProfileCloud.js";

const discovery = z.object({
  version: z.literal(1),
  endpoint: z.string(),
  profileId: z.string().min(1),
  proof: desktopSecret,
  cloudOrigin:z.string().optional(),
});
const grant = z.object({
  profileId: z.string(),
  workspaceUrl: z.string(),
  instance: z.string(),
  secret: desktopSecret,
  expires: z.number(),
});
type LocalGrant = z.infer<typeof grant>;
export type Access = { origin: string; tls?:ReturnType<typeof import('./LanClient.js').trustedTls> } & ({ token: string; cookie?: never } | { cookie: string; token?: never });
export function authorization(access: Access): Record<string, string> {
  if (access.cookie !== undefined) {
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(access.origin)) throw new Error("兼容连接仅限本机");
    return { cookie: access.cookie };
  }
  return { authorization: "Bearer " + access.token };
}
export type Target = {
  legacyInstance?: string;
  key: string;
  name: string;
  detail: string;
  online: boolean;
  device?: Device;
  lan?:boolean;
  editableAddress?:boolean;
  accountId?: string;
  prefix: string;
  home?: string;
  localProfileId?: string;
  readonly localOrigin?: string;
  readonly pairedOrigin?: string;
  access: () => Promise<Access>;
};
export function summary({ key, name, detail, online, device,lan,editableAddress }: Target) {
  return { key, name, detail, online, lan,editableAddress, remote: !!device };
}
export class ProfileError extends Error {}
export function profile(home: string) {
  const file = path.join(home, "data", "desktop.json");
  try {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return;
    if (
      !stat.isFile() ||
      stat.size > 8192 ||
      (process.platform !== "win32" && ((stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.()))
    )
      throw new ProfileError("请检查本机授权文件权限。");
    const data = discovery.parse(JSON.parse(fs.readFileSync(file, "utf8")));
    const name = path.basename(data.endpoint);
    if (
      process.platform === "win32"
        ? data.endpoint !== "\\\\.\\pipe\\" + name || !/^agent-bot-[\da-f]{16}$/.test(name)
        : !path.isAbsolute(data.endpoint) || !/^\.agent-bot-[\da-f]{16}\.sock$/.test(name)
    )
      throw new ProfileError("本机授权文件的服务地址无效。");
    return data;
  } catch (error) {
    if (error instanceof ProfileError) throw error;
    throw new ProfileError("无法读取本机授权文件，请检查目录权限或安全重启 CLI 服务。");
  }
}
function requiredProfile(home: string) {
  const data = profile(home);
  if (!data) throw new ProfileError("本机服务尚未提供桌面授权，请刷新执行环境。");
  return data;
}
async function connect(home: string, expected: string) {
  const { endpoint, profileId, proof } = requiredProfile(home);
  if (profileId !== expected) throw new Error("本机 Profile 已更换，请重新选择");
  const value = await new Promise<string>((resolve, reject) => {
    const socket = net.createConnection(endpoint);
    let text = "";
    socket.setTimeout(4000, () => socket.destroy(new Error("无法连接本机服务")));
    socket.on("error", reject);
    socket.setEncoding("utf8");
    socket.on("connect", () => socket.write(JSON.stringify({ action: "desktop_connect", proof }) + "\n"));
    socket.on("data", (data) => {
      text += data;
      if (text.length > 8192) socket.destroy(new Error("无效的本机响应"));
    });
    socket.on("end", () => resolve(text));
  });
  const result = JSON.parse(value);
  if (result.ok !== true) throw new ProfileError("无法获取本机授权，请检查工作台是否开启并允许本机访问。");
  const data = grant.parse(result.data),
    url = new URL(data.workspaceUrl);
  if (
    data.profileId !== expected ||
    url.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    !url.port ||
    url.href !== url.origin + url.pathname ||
    !url.pathname.endsWith("/workspace")
  )
    throw new Error("本机工作台地址无效");
  return data;
}
export async function local(home: string, defaultHome: boolean): Promise<Target> {
  const { profileId, proof } = requiredProfile(home);
  let current = await connect(home, profileId),
    revision = proof,
    pending: Promise<LocalGrant> | undefined;
  const prefix = new URL(current.workspaceUrl).pathname.slice(0, -10);
  return {
    home,
    key: digest(JSON.stringify(["local", home, profileId])),
    name: defaultHome ? "本机" : "本机 · " + path.basename(home),
    detail: defaultHome ? "当前电脑" : "Profile " + profileId,
    localProfileId: profileId,
    get localOrigin(){return new URL(current.workspaceUrl).origin;},
    online: true,
    prefix,
    async access() {
      const next = requiredProfile(home);
      if (next.proof !== revision || current.expires <= Date.now() + 5000) {
        current = await (pending ??= connect(home, profileId).finally(() => {
          pending = undefined;
        }));
        revision = next.proof;
      }
      const url = new URL(current.workspaceUrl);
      if (url.pathname !== prefix + "/workspace") throw new Error("工作台地址已变化，请重新连接");
      return { origin: url.origin, token: current.secret };
    },
  };
}
export function remote(cloud: Cloud, device: Device): Target {
  const accountId = cloud.account!.accountId;
  return {
    key: digest(JSON.stringify([cloud.origin, accountId, device.id, device.profileId])),
    device,
    accountId,
    name: device.name,
    detail: "#" + device.deviceNumber + " · Profile " + device.profileNumber,
    online: device.online,
    prefix: "/api/devices/" + device.id + "/profiles/" + encodeURIComponent(device.profileId),
    async access() {
      const token = await cloud.bearer();
      if (!cloud.account || cloud.account.accountId !== accountId) throw new Error("请重新选择登录账号");
      return { origin: cloud.origin, token };
    },
  };
}
