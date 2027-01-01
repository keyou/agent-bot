import https from "node:https";
import { checkServerIdentity } from "node:tls";
import { X509Certificate } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { decodeInvitation, lanInvitation, lanAuthorityPin, lanIssuerName, privateAddress } from "../protocol/Lan.js";

const issued = z.object({
  id: z.uuid(),
  hostId: z.uuid(),
  profileId: z.string(),
  access: z.string().length(43),
  refresh: z.string().length(43),
  accessUntil: z.number().int().positive(),
});
export const pairedDevice = lanInvitation
  .omit({ secret: true, expires: true })
  .extend({ id: z.uuid(), refresh: z.string().length(43) });
export type PairedDevice = z.infer<typeof pairedDevice>;
type Identity = Pick<PairedDevice, "origin" | "fingerprint" | "cert" | "hostId" | "profileId">;

export function trustedTls(
  info: Identity,
): Pick<https.RequestOptions, "agent" | "minVersion" | "rejectUnauthorized" | "ca" | "checkServerIdentity"> {
  const cert = info.cert ? new X509Certificate(Buffer.from(info.cert, "base64url")) : undefined;
  if (
    cert &&
    (!cert.ca ||
      !cert.verify(cert.publicKey) ||
      cert.subject !== "CN=" + lanIssuerName(info.hostId, info.profileId) ||
      lanAuthorityPin(cert) !== info.fingerprint)
  )
    throw Error("配对链接中的设备 CA 与当前电脑或 Profile 不匹配");
  return {
    agent: false,
    minVersion: "TLSv1.2",
    rejectUnauthorized: true,
    ca: cert?.toString(),
    checkServerIdentity(host, peer) {
      return (
        checkServerIdentity(host, peer) ??
        ((cert ? !new X509Certificate(peer.raw).verify(cert.publicKey) : peer.fingerprint256 !== info.fingerprint)
          ? new Error("局域网电脑的证书已变更，请重新配对")
          : undefined)
      );
    },
  };
}

async function post(target: Identity, operation: "pair" | "claim" | "refresh", body: object, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(10000);
  return new Promise<unknown>((resolve, reject) => {
    const req = https.request(target.origin + "/lan/" + operation, {
      ...trustedTls(target),
      method: "POST",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { "content-type": "application/json" },
    });
    req.on("error", reject);
    req.on("response", (res) => {
      if (![200, 202].includes(res.statusCode ?? 0)) {
        res.resume();
        reject(Error("配对无效、已过期或已被撤销"));
        return;
      }
      let text = "";
      res.setEncoding("utf8");
      res.on("error", reject);
      res.on("data", (chunk) => {
        text += chunk;
        if (text.length > 8192) res.destroy(Error("无效的配对响应"));
      });
      res.on("end", () => {
        try {
          resolve(JSON.parse(text));
        } catch {
          reject(Error("配对响应格式错误"));
        }
      });
    });
    req.end(JSON.stringify(body));
  });
}
export async function pairComputer(link: string, name: string, notify: (id: string) => void, signal: AbortSignal) {
  const { secret, expires, ...endpoint } = decodeInvitation(link.trim());
  const attempt = z
    .object({ id: z.uuid(), claim: z.string().length(43) })
    .parse(await post(endpoint, "pair", { secret, name }, signal));
  notify(attempt.id);
  const until = Math.min(expires, Date.now() + 300000);
  while (Date.now() < until) {
    const value = await post(endpoint, "claim", attempt, signal);
    if (z.object({ pending: z.literal(true) }).safeParse(value).success) {
      await sleep(1200, undefined, { signal });
      continue;
    }
    const auth = issued.parse(value);
    if (auth.hostId !== endpoint.hostId || auth.profileId !== endpoint.profileId || auth.id !== attempt.id)
      throw Error("局域网授权目标发生变化");
    return pairedDevice.parse({ ...endpoint, id: auth.id, refresh: auth.refresh });
  }
  throw Error("等待配对确认超时");
}

export class LanConnection {
  private current?: z.infer<typeof issued>;
  private pending?: Promise<string>;
  private moving = false;
  constructor(
    readonly endpoint: PairedDevice,
    private save: (device: PairedDevice) => void,
  ) {}
  async bearer() {
    if (this.moving) throw Error("正在更新局域网地址");
    if (this.current && this.current.accessUntil > Date.now() + 15000) return this.current.access;
    return (this.pending ??= this.renew().finally(() => {
      this.pending = undefined;
    }));
  }
  async relocate(address: string) {
    if (!this.endpoint.cert) throw Error("更换自定义证书的访问地址需要重新配对");
    if (this.moving || this.pending) throw Error("设备正在连接，请稍后重试");
    const input = address.trim();
    if (!/^https:\/\/[\d.]+(?::\d{1,5})?\/?$/.test(input) || !URL.canParse(input))
      throw Error("请输入当前电脑的局域网 HTTPS 地址");
    const url = new URL(input);
    if (!privateAddress(url.hostname) || !input.startsWith("https://" + url.hostname) || url.port === "0")
      throw Error("仅支持局域网 IPv4 地址");
    this.moving = true;
    try {
      await this.renew(url.origin);
    } finally {
      this.moving = false;
    }
  }
  private async renew(origin = this.endpoint.origin) {
    const item = this.endpoint;
    // Keep the original trust anchor. Only commit a new address after an authenticated refresh.
    const next = issued.parse(await post({ ...item, origin }, "refresh", { refresh: item.refresh }));
    if (next.id !== item.id || next.profileId !== item.profileId || next.hostId !== item.hostId)
      throw Error("目标电脑或 Profile 已改变");
    item.refresh = next.refresh;
    item.origin = origin;
    this.save(item);
    this.current = next;
    return next.access;
  }
}
