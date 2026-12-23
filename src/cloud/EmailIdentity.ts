import { Resolver } from "node:dns/promises";
import { z } from "zod";
import { HttpError } from "./HttpSecurity.js";

export const emailSchema = z.string().trim().toLowerCase().max(254).email();
export const accountPasswordSchema = z.string().min(8).max(128);
export const displayNameSchema = z.string().trim().min(1).max(80).refine(value => !/[\p{Cc}\p{Cf}]/u.test(value), "Invalid display name.");
const domains = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com",
  "icloud.com", "me.com", "mac.com", "yahoo.com", "yahoo.co.jp", "yahoo.co.uk", "ymail.com",
  "aol.com", "proton.me", "protonmail.com", "pm.me", "fastmail.com", "hey.com", "gmx.com", "gmx.net", "mail.com",
  "qq.com", "foxmail.com", "163.com", "126.com", "yeah.net", "sina.com", "sina.cn", "vip.sina.com",
  "sohu.com", "aliyun.com", "139.com", "189.cn", "wo.cn", "21cn.com", "vip.163.com", "vip.126.com",
]);
// Enterprise domains are accepted only when their MX points at a known mail provider.
const mxSuffixes = ["feishu.cn", "mxhichina.com", "mxmail.netease.com", "qq.com", "google.com", "googlemail.com", "protection.outlook.com"];
const resolver = new Resolver({ timeout: 2000, tries: 2 });
type MxLookup = (domain: string) => Promise<Array<{ exchange: string; priority: number }>>;
export class EmailProviderPolicy {
  private readonly cache = new Map<string, { supported: boolean; expiresAt: number }>();
  constructor(private readonly lookup: MxLookup = domain => resolver.resolveMx(domain)) {}
  async validate(input: string): Promise<string> {
    const email = emailSchema.parse(input), domain = email.slice(email.lastIndexOf("@") + 1);
    if (domains.has(domain)) return email;
    let cached = this.cache.get(domain);
    if (!cached || cached.expiresAt <= Date.now()) {
      let records;
      try { records = await this.lookup(domain); }
      catch { throw new HttpError(400, "无法确认邮箱服务商，请使用常见服务商的邮箱，或稍后重试。"); }
      const supported = records.some(record => {
        const host = record.exchange.toLowerCase().replace(/\.$/u, "");
        return mxSuffixes.some(suffix => host === suffix || host.endsWith("." + suffix));
      });
      if (this.cache.size >= 1024) this.cache.delete(this.cache.keys().next().value!);
      cached = { supported, expiresAt: Date.now() + 5 * 60_000 }; this.cache.set(domain, cached);
    }
    if (!cached.supported) throw new HttpError(400, "请使用受支持的邮箱服务商，包括飞书企业邮箱、QQ、网易、Sina、Gmail 或 Outlook 等。");
    return email;
  }
}
