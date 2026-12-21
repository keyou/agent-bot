import net, { type AddressInfo } from "node:net";
import { afterEach, expect, test, vi } from "vitest";
import { CloudServer } from "../../src/cloud/CloudServer.js";
import { csrfToken } from "../../src/cloud/HttpSecurity.js";

let cloud: CloudServer | undefined;
afterEach(async () => { vi.restoreAllMocks(); await cloud?.close(); cloud = undefined; });

test("activity refreshes both cookie and persisted expiry while reads, CSRF failures and logout cannot renew", async () => {
  const listener = net.createServer();
  await new Promise<void>(resolve => listener.listen(0, "127.0.0.1", resolve));
  const port = (listener.address() as AddressInfo).port;
  await new Promise<void>(resolve => listener.close(() => resolve()));
  const origin = "http://127.0.0.1:" + port;
  cloud = new CloudServer({ origin, port, host: "127.0.0.1", development: true, sqlitePath: ":memory:", accounts: { enabled: true, registration: "open" } });
  await cloud.start();
  const account = cloud.store.account("https://issuer.test", "browser", "Browser"), now = Date.now();
  const created = cloud.store.createSession(account.id, now), cookie = "agentbot-dev-session=" + created.token;
  const headers = { cookie, origin, "content-type": "application/json", "x-agentbot-csrf": csrfToken(created.token) };
  vi.spyOn(Date, "now").mockReturnValue(now + 86400_000);
  const read = await fetch(origin + "/auth/session", { headers: { cookie } });
  expect(read.headers.get("set-cookie")).toBeNull();
  expect((await read.json() as { expiresAt: number }).expiresAt).toBe(created.expiresAt);
  const missingCsrf = await fetch(origin + "/auth/session/activity", { method: "POST", headers: { cookie, origin, "content-type": "application/json" }, body: "{}" });
  expect(missingCsrf.status).toBe(403);
  const crossOrigin = await fetch(origin + "/auth/session/activity", { method: "POST", headers: { ...headers, origin: "https://other.test" }, body: "{}" });
  expect(crossOrigin.status).toBe(403);
  expect(cloud.store.session(created.token)?.expiresAt).toBe(created.expiresAt);
  const renewed = await fetch(origin + "/auth/session/activity", { method: "POST", headers, body: "{}" });
  expect(renewed.status).toBe(200);
  expect(renewed.headers.get("set-cookie")).toContain("Max-Age=2592000");
  expect(renewed.headers.get("set-cookie")).toContain("HttpOnly; SameSite=Lax");
  expect(await renewed.json()).toEqual({ expiresAt: now + 31 * 86400_000 });
  expect(cloud.store.session(created.token)?.expiresAt).toBe(now + 31 * 86400_000);
  expect((await fetch(origin + "/auth/logout", { method: "POST", headers, body: "{}" })).status).toBe(200);
  const revoked = await fetch(origin + "/auth/session/activity", { method: "POST", headers, body: "{}" });
  expect(revoked.status).toBe(401); expect(revoked.headers.get("set-cookie")).toBeNull();
});
