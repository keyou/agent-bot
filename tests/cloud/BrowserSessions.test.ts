import net, { type AddressInfo } from "node:net";
import { afterEach, expect, test, vi } from "vitest";
import { CloudServer } from "../../src/cloud/CloudServer.js";
import { csrfToken } from "../../src/cloud/HttpSecurity.js";
import { tokenHash } from "../../src/cloud/CloudTokens.js";
import { CloudStore } from "../../src/cloud/CloudStore.js";
import { isBrowserPortAllowed } from "../../src/utils/browserPort.js";

let cloud: CloudServer | undefined;
afterEach(async () => { vi.restoreAllMocks(); await cloud?.close(); cloud = undefined; });

async function fixture(): Promise<{ origin: string; cloud: CloudServer }> {
  const listener = net.createServer();
  await new Promise<void>(resolve => listener.listen(0, "127.0.0.1", resolve));
  const port = (listener.address() as AddressInfo).port;
  await new Promise<void>(resolve => listener.close(() => resolve()));
  if (!isBrowserPortAllowed(port)) return fixture();
  const origin = "http://127.0.0.1:" + port;
  cloud = new CloudServer({ origin, port, host: "127.0.0.1", development: true, sqlitePath: ":memory:", accounts: { enabled: true, registration: "open" } });
  await cloud.start();
  return { origin, cloud };
}

test("local login receipts are origin-bound, non-authenticating and expire with their browser login", async () => {
  const { origin, cloud } = await fixture();
  const account = cloud.store.account("https://issuer.test", "local", "Local");
  const { token, expiresAt } = cloud.store.createSession(account.id);
  const local = "http://192.168.1.2:1423", cookie = "agentbot-dev-session=" + token;
  const issue = (from: string, target = local) => fetch(origin + "/api/account/login-state", {
    method: "POST", headers: { origin: from, cookie, "content-type": "application/json", "x-agentbot-csrf": csrfToken(token) },
    body: JSON.stringify({ origin: target }),
  });
  expect((await issue(local)).status).toBe(403);
  expect((await issue(origin, local + "/workspace")).status).toBe(400);
  const { state } = await (await issue(origin)).json() as { state: string };
  expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/u);
  expect(cloud.store.session(state)).toBeUndefined();
  const check = (from = local, headers = {}) => fetch(origin + "/auth/login-state", {
    method: "POST", headers: { origin: from, "content-type": "application/json", ...headers }, body: JSON.stringify({ state }),
  });
  const result = await check();
  expect(result.headers.has("access-control-allow-credentials")).toBe(false);
  expect(result.headers.has("set-cookie")).toBe(false);
  expect(await result.json()).toEqual({ active: true });
  expect(await (await check("https://elsewhere.test")).json()).toEqual({ active: false });
  expect((await check(local, { cookie })).status).toBe(403);
  const now = vi.spyOn(Date, "now").mockReturnValue(expiresAt);
  expect(await (await check()).json()).toEqual({ active: false });
  now.mockRestore();
  cloud.store.revokeSession(token);
  expect(await (await check()).json()).toEqual({ active: false });
});

test("activity refreshes both cookie and persisted expiry while reads, CSRF failures and logout cannot renew", async () => {
  const { origin, cloud } = await fixture();
  const account = cloud.store.account("https://issuer.test", "browser", "Browser"), now = Date.now();
  const created = cloud.store.createSession(account.id, now), cookie = "agentbot-dev-session=" + created.token;
  const headers = { cookie, origin, "content-type": "application/json", "x-agentbot-csrf": csrfToken(created.token) };
  vi.spyOn(Date, "now").mockReturnValue(now + 86400_000);
  const read = await fetch(origin + "/auth/session", { headers: { cookie } });
  expect(read.headers.get("set-cookie")).toBeNull();
  expect(await read.json()).toMatchObject({expiresAt:created.expiresAt,
    workspaceCapabilities:expect.arrayContaining(["draft-suggestion","input-prediction"])});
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
  expect(cloud.store.browserLogins(account.id, created.token, "active", 0).items[0]?.lastActiveAt).toBe(now + 86400_000);
  expect((await fetch(origin + "/auth/logout", { method: "POST", headers, body: "{}" })).status).toBe(200);
  const revoked = await fetch(origin + "/auth/session/activity", { method: "POST", headers, body: "{}" });
  expect(revoked.status).toBe(401); expect(revoked.headers.get("set-cookie")).toBeNull();
});

test("login list is private, masks the client and only revokes one other browser of the same account", async () => {
  const { origin, cloud } = await fixture();
  const base = origin + "/api/account/sessions";
  const credentials = { email: "browser@qq.com", password: "sufficiently long test string" };
  const signIn = async (action: string) => {
    const reply = await fetch(origin + "/auth/accounts/" + action, { method: "POST", headers: {
      origin, "content-type": "application/json", "user-agent": "Mozilla/5.0 (Windows NT 10.0) Chrome/125.0 Safari/537.36",
      "x-agentbot-client-ip": "203.0.113.19",
    }, body: JSON.stringify(credentials) });
    expect(reply.status).toBe(200);
    return reply.headers.getSetCookie()[0]!.split(";")[0]!.split("=")[1]!;
  };
  const first = await signIn("register"), second = await signIn("login");
  const other = cloud.store.createSession(cloud.store.account("issuer", "other", "Other").id).token;
  const headers = (value: string) => ({ cookie: "agentbot-dev-session=" + value, origin, "x-agentbot-csrf": csrfToken(value) });
  expect((await fetch(base)).status).toBe(401);
  const list = await (await fetch(base, { headers: headers(second) })).json();
  expect(list.items).toMatchObject([{ current: true, method: "password", maskedIp: "127.0.*.*", client: "Chrome · Windows" },
    { current: false, method: "register" }]);
  for (const secret of [first, second, tokenHash(first), tokenHash(second), "Mozilla", "203.0.113.19"]) expect(JSON.stringify(list)).not.toContain(secret);
  const revoke = (id: string, h: Record<string, string>) => fetch(base + "/" + id + "/revoke", { headers: h, method: "POST" });
  const target = list.items[1].id;
  expect((await revoke(target, { cookie: headers(second).cookie, origin })).status).toBe(403);
  expect((await revoke(target, headers(other))).status).toBe(404);
  expect((await revoke(list.items[0].id, headers(second))).status).toBe(404);
  expect(cloud.store.session(first)).toBeDefined();
  expect((await revoke(target, headers(second))).status).toBe(200);
  expect((await revoke(target, headers(second))).status).toBe(404);
  expect((await fetch(base, { headers: headers(first) })).status).toBe(401);
  expect((await (await fetch(base, { headers: headers(second) })).json()).items).toHaveLength(1);
  const history = await (await fetch(base + "?view=history", { headers: headers(second) })).json();
  expect(history.items).toContainEqual(expect.objectContaining({ id: target, active: false }));
  expect(cloud.store.session(other)).toBeDefined();
});

test("history paginates, expires after 90 days and does not remove renewed active logins", () => {
  const store = new CloudStore(":memory:");
  try {
    const account = store.account("issuer", "alice", "Alice"), day = 86400_000;
    const sessions = Array.from({ length: 11 }, (_, i) => store.createSession(account.id, i));
    const token = sessions[0]!.token;
    expect(store.browserLogins(account.id, token, "history", 0, 20).hasMore).toBe(true);
    expect(store.browserLogins(account.id, token, "history", 10, 20).items).toMatchObject([{ current: true }]);
    for (const at of [25, 50, 75]) store.refreshSession(token, at * day);
    store.prune(91 * day);
    expect(store.browserLogins(account.id, token, "history", 0, 91 * day).items).toEqual([]);
    expect(store.browserLogins(account.id, token, "active", 0, 91 * day).items).toMatchObject([{ current: true }]);
  } finally { store.close(); }
});
