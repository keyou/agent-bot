import fs from "node:fs";
import net, { type AddressInfo } from "node:net";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { CloudServer } from "../../src/cloud/CloudServer.js";
import { csrfToken } from "../../src/cloud/HttpSecurity.js";
import { isBrowserPortAllowed } from "../../src/utils/browserPort.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
function request(url: string | URL, headers: Record<string, string>, method = "GET"): Promise<Response> {
  // Node fetch replaces Sec-Fetch-Mode with cors; use raw HTTP to model browser navigation metadata.
  return new Promise((resolve, reject) => {
    const outgoing = http.request(url, { headers, method }, incoming => {
      const chunks: Buffer[] = [];
      incoming.on("data", chunk => chunks.push(Buffer.from(chunk)));
      incoming.on("error", reject);
      incoming.on("end", () => resolve(new Response(Buffer.concat(chunks), { status: incoming.statusCode, headers: incoming.headers as Record<string, string> })));
    });
    outgoing.on("error", reject); outgoing.end();
  });
}
async function unusedPort(): Promise<number> {
  const listener = net.createServer();
  await new Promise<void>(resolve => listener.listen(0, "127.0.0.1", resolve));
  const port = (listener.address() as AddressInfo).port;
  await new Promise<void>(resolve => listener.close(() => resolve()));
  return isBrowserPortAllowed(port) ? port : unusedPort();
}
async function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-navigation-"));
  cleanup.push(async () => fs.rmSync(root, { recursive: true, force: true }));
  const port = await unusedPort();
  const origin = "http://127.0.0.1:" + port;
  const cloud = new CloudServer({ origin, host: "127.0.0.1", port, sqlitePath: path.join(root, "cloud.sqlite"), development: true, accounts: { enabled: true, registration: "open" } });
  cleanup.push(() => cloud.close()); await cloud.start();
  const account = cloud.store.account("test", "owner", "Owner"), session = cloud.store.createSession(account.id);
  const forward = vi.spyOn(cloud.relay, "forward");
  const prefix = "/api/devices/16bb7679-480f-4131-b45a-a2870a3cf03b/profiles/profile%3Ab1e7d554-8191-4309-add3-014b050b3af3";
  return { cloud, origin, prefix, forward, session, cookie: "agentbot-dev-session=" + session.token };
}

test.each(["cross-site", "none", "same-origin"])("a %s document opens the canonical page without forwarding to the device", async site => {
  const f = await fixture();
  const source = new URL(f.origin + "/workspace?device=16bb7679-480f-4131-b45a-a2870a3cf03b&profile=profile%3Ab1e7d554-8191-4309-add3-014b050b3af3&task=task-a&chat=%7B%22offset%22%3A2308%7D");
  for (const cookie of [f.cookie, ""]) {
    const response = await request(source, { cookie, "sec-fetch-site": site, "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(await response.text()).toContain("agentbot-workspace");
  }
  expect(f.forward).not.toHaveBeenCalled();
  expect((await fetch(f.origin + f.prefix + "/workspace/task")).status).toBe(401);
});

test("legacy and compact links resolve only for the owner and the original active registration", async () => {
  const f = await fixture(), store = f.cloud.store;
  const account = store.session(f.session.token)!.accountId;
  const other = store.createSession(store.account("test", "other", "Other").id);
  const profileId = "profile:b1e7d554-8191-4309-add3-014b050b3af3";
  const pairing = store.createPairing({ profileId, name: "Desktop </script>", publicKey: "{}", thumbprint: "key" });
  store.approvePairing(pairing.userCode, account, "key");
  const device = store.consumePairing(pairing.deviceCode)!;
  const load = async (id: string, profile: string, cookie = f.cookie) => {
    const html = await (await request(f.origin + "/workspace?" + new URLSearchParams({ device: id, profile }), { cookie })).text();
    expect(html).not.toContain("Desktop </script>");
    return JSON.parse(/id="workspace-bootstrap">([^<]+)<\/script>/u.exec(html)![1]!).device;
  };
  const short = device.profileNumber;
  for (const id of [device.id, device.deviceNumber]) {
    for (const profile of [profileId, short]) {
      expect(await load(id, profile)).toEqual({ id: device.id, deviceNumber: device.deviceNumber, name: device.name, profileId, profileNumber: short });
    }
  }
  expect(await load(device.deviceNumber, short, "")).toBeUndefined();
  expect(await load(device.deviceNumber, short, "agentbot-dev-session=" + other.token)).toBeUndefined();
  expect(await load(device.deviceNumber, short.replace(/^./u, c => c === "a" ? "A" : "a"))).toBeUndefined();
  store.revokeDevice(device.id, account);
  expect(await load(device.deviceNumber, short)).toBeUndefined();
  expect(f.forward).not.toHaveBeenCalled();
});

test("HTML navigation without Fetch Metadata reaches the canonical page", async () => {
  const f = await fixture();
  const response = await request(f.origin + "/workspace?task=task-a", { accept: "text/html,application/xhtml+xml;q=0.9" });
  expect(response.status).toBe(200);
  expect(response.headers.get("location")).toBeNull();
  const incompleteMetadata: Array<Record<string, string>> = [{ "sec-fetch-mode": "cors" }, { "sec-fetch-dest": "iframe" }];
  for (const metadata of incompleteMetadata) {
    const response = await request(f.origin + f.prefix + "/workspace", { cookie: f.cookie, accept: "text/html", "sec-fetch-site": "cross-site", ...metadata });
    expect(response.status).toBe(403);
    expect(response.headers.get("location")).toBeNull();
  }
  expect(f.forward).not.toHaveBeenCalled();
});

test("cross-site fetches, frames, writes and device APIs retain origin and CSRF protection", async () => {
  const f = await fixture();
  const headers = { cookie: f.cookie, "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };
  for (const resource of ["/workspace", "/workspace/task", "/workspace/session", "/workspace?api=files", "/connection"]) {
    const response = await request(f.origin + f.prefix + resource, headers);
    expect(response.status).toBe(403);
    expect(response.headers.get("location")).toBeNull();
  }
  for (const extra of [{ "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" }, { "sec-fetch-dest": "iframe" }]) {
    expect((await request(f.origin + f.prefix + "/workspace", { ...headers, ...extra })).status).toBe(403);
  }
  expect((await request(f.origin + f.prefix + "/workspace", { ...headers, origin: f.origin, "x-agentbot-csrf": csrfToken(f.session.token) }, "POST")).status).toBe(403);
  expect((await fetch(f.origin + f.prefix + "/workspace", { method: "POST", headers: { cookie: f.cookie, origin: f.origin, "sec-fetch-site": "same-origin" } })).status).toBe(403);
  expect(f.forward).not.toHaveBeenCalled();
});
