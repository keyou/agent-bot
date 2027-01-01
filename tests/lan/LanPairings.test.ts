import { expect, test } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LanPairings } from "../../src/lan/LanPairings.js";
import { lanOptions } from "../../src/protocol/Lan.js";
test("pairings require explicit approval, reject replay and expire independently of Cloud", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-lan-"));
  try {
    let now = 1;
    const file = path.join(dir, "clients.json"),
      pairs = new LanPairings(file, "first", () => now);
    const stale = pairs.invite();
    now = stale.expires;
    expect(pairs.pair(stale.secret, "stale", false)).toBeUndefined();
    const invite = pairs.invite();
    expect(pairs.pair("wrong", "client", false)).toBeUndefined();
    const { id, claim } = pairs.pair(invite.secret, "client", false)!;
    expect(pairs.pair(invite.secret, "client", false)).toBeUndefined();
    expect(pairs.claim(id, claim, false)).toEqual({ pending: true });
    pairs.approve(id);
    expect(pairs.claim(id, claim, true)).toBeUndefined();
    expect(pairs.claim(id, "different", false)).toBeUndefined();
    const result = pairs.claim(id, claim, false);
    if (!result || result.pending) throw Error();
    expect(pairs.claim(id, claim, false)).toBeUndefined();
    expect(pairs.authenticate(result.access, true)).toBeUndefined();
    const session = pairs.authenticate(result.access, false)!;
    const text = fs.readFileSync(file, "utf8");
    for (const secret of [result.access, result.refresh!, claim, invite.secret]) expect(text).not.toContain(secret);
    expect(() => new LanPairings(file, "other")).toThrow();
    now = result.accessUntil;
    expect(pairs.authenticate(result.access, false)).toBeUndefined();
    const next = pairs.renew(result.refresh!)!;
    expect(pairs.renew(result.refresh!)).toBeUndefined();
    expect(pairs.authenticate(next.access, false)).toBeDefined();
    pairs.revoke(id);
    expect(session.signal.aborted).toBe(true);
    expect(pairs.renew(next.refresh!)).toBeUndefined();
    expect(new LanPairings(file, "first").status().devices).toEqual([]);
    expect(lanOptions.safeParse({ host: "0.0.0.0", port: 443 }).success).toBe(false);
    expect(lanOptions.safeParse({ host: "8.8.8.8", port: 443 }).success).toBe(false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
