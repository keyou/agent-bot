import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import { z } from "zod";

const token = () => randomBytes(32).toString("base64url");
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const inviteLife = 5 * 60000,
  accessLife = 10 * 60000,
  idleLife = 30 * 86400000;
const record = z.object({
  id: z.uuid(),
  name: z.string().max(80),
  browser: z.boolean(),
  access: z.string(),
  refresh: z.string().optional(),
  accessUntil: z.number(),
  expires: z.number(),
  created: z.number(),
});
type RecordEntry = z.infer<typeof record>;
export type LanIdentity = { id: string; signal: AbortSignal; expires: number };
type Attempt = { id: string; name: string; browser: boolean; claim: string; expires: number; approved: boolean };
export function writePrivate(file: string, data: unknown) {
  const temp = file + "." + randomUUID();
  fs.writeFileSync(temp, JSON.stringify(data), { mode: 0o600, flag: "wx" });
  fs.renameSync(temp, file);
}

// Requests, invitations and pairing approval are local to this listener's lifetime.
export class LanPairings {
  private invitation?: { hash: string; expires: number };
  private attempts = new Map<string, Attempt>();
  private entries: RecordEntry[] = [];
  private active = new Map<string, AbortController>();
  constructor(
    private file: string,
    private profileId: string,
    private clock = Date.now,
  ) {
    if (fs.existsSync(file)) {
      const saved = z
        .object({ profileId: z.string(), sessions: z.array(record).max(64) })
        .parse(JSON.parse(fs.readFileSync(file, "utf8")));
      if (saved.profileId !== profileId) throw Error("局域网授权所属 Profile 不匹配");
      this.entries = saved.sessions;
    }
  }
  private save(entries: RecordEntry[]) {
    writePrivate(this.file, { profileId: this.profileId, sessions: entries });
    this.entries = entries;
  }
  private prune() {
    for (const [key, entry] of this.attempts) if (entry.expires <= this.clock()) this.attempts.delete(key);
    for (const entry of this.entries) if (entry.expires <= this.clock()) this.revoke(entry.id);
  }
  invite() {
    const secret = randomBytes(12).toString("base64url");
    const expires = this.clock() + inviteLife;
    this.invitation = { hash: digest(secret), expires };
    return { secret, expires };
  }
  pair(secret: string, name: string, browser: boolean) {
    this.prune();
    const current = this.invitation;
    if (
      !current ||
      current.expires <= this.clock() ||
      current.hash !== digest(secret) ||
      this.entries.length + this.attempts.size >= 64
    )
      return;
    this.invitation = undefined;
    const id = randomUUID(),
      claim = token();
    this.attempts.set(id, { id, name, browser, claim: digest(claim), expires: current.expires, approved: false });
    return { id, claim, expires: current.expires };
  }
  status() {
    this.prune();
    return {
      pending: [...this.attempts.values()].map(({ id, name, expires, browser, approved }) => ({
        id,
        name,
        expires,
        browser,
        approved,
      })),
      devices: this.entries.map(({ id, name, browser, created, expires }) => ({ id, name, browser, created, expires })),
    };
  }
  approve(id: string) {
    this.prune();
    const item = this.attempts.get(id);
    if (!item) throw Error("配对申请已过期或不存在");
    item.approved = true;
  }
  claim(id: string, claim: string, browser: boolean) {
    this.prune();
    const attempt = this.attempts.get(id);
    if (!attempt || attempt.browser !== browser || attempt.claim !== digest(claim)) return;
    if (!attempt.approved) return { pending: true as const };
    this.attempts.delete(id);
    return this.issue(attempt);
  }
  private issue(entry: Pick<RecordEntry, "id" | "name" | "browser">) {
    const { id, name, browser } = entry;
    const access = token(),
      refresh = browser ? undefined : token();
    const now = this.clock(),
      expires = now + idleLife,
      accessUntil = browser ? now + 8 * 3600000 : now + accessLife;
    const created = this.entries.find((row) => row.id === id)?.created ?? now;
    this.save([
      ...this.entries.filter((row) => row.id !== id),
      {
        id,
        name,
        created,
        browser,
        access: digest(access),
        refresh: refresh && digest(refresh),
        expires: browser ? accessUntil : expires,
        accessUntil,
      },
    ]);
    return { pending: false as const, id, access, refresh, accessUntil };
  }
  renew(refresh: string) {
    this.prune();
    const hash = digest(refresh),
      entry = this.entries.find((item) => !item.browser && item.refresh === hash);
    if (entry) return this.issue(entry);
  }
  authenticate(token: string, browser: boolean): LanIdentity | undefined {
    const hash = digest(token),
      entry = this.entries.find((row) => row.browser === browser && row.access === hash);
    if (!entry || entry.accessUntil <= this.clock() || entry.expires <= this.clock()) return;
    let abort = this.active.get(entry.id);
    if (!abort) {
      abort = new AbortController();
      this.active.set(entry.id, abort);
    }
    return { id: entry.id, expires: entry.accessUntil, signal: abort.signal };
  }
  revoke(id: string) {
    if (this.attempts.delete(id)) return;
    if (!this.entries.some((row) => row.id === id)) throw Error("未找到该局域网设备");
    this.save(this.entries.filter((row) => row.id !== id));
    this.active.get(id)?.abort();
    this.active.delete(id);
  }
  close() {
    this.invitation = undefined;
    this.attempts.clear();
    for (const controller of this.active.values()) controller.abort();
    this.active.clear();
  }
}
