import { expect, test } from "vitest";
import { URI } from "otpauth";
import { randomBytes } from "node:crypto";
import { AdminStore } from "../../src/admin/AdminStore.js";
test("administrator MFA is mandatory, TOTP and recovery codes are single-use, sessions expire when idle", async () => {
  const store = new AdminStore(":memory:", randomBytes(32));
  try {
    const setup = await store.bootstrap("admin@example.com"), totp = URI.parse(setup.totpUri), now = Date.now();
    await expect(store.bootstrap("other@example.com")).rejects.toThrow("already exists");
    await expect(store.authenticate(setup.email, setup.password, "invalid", now)).rejects.toThrow("动态码");
    const code = totp.generate({ timestamp: now }), id = await store.authenticate(setup.email, setup.password, code, now);
    await expect(store.authenticate(setup.email, setup.password, code, now)).rejects.toThrow("重用");
    expect(await store.authenticate(setup.email, setup.password, setup.recoveryCodes[0]!, now)).toBe(id);
    await expect(store.authenticate(setup.email, setup.password, setup.recoveryCodes[0]!, now)).rejects.toThrow("动态码");
    const session = store.createSession(id, now);
    expect(store.session(session.token, now + 1000)?.adminId).toBe(id);
    expect(store.session(session.token, now + 21 * 60_000)).toBeUndefined();
  } finally { store.close(); }
}, 20_000);
