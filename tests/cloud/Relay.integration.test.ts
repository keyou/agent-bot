import http from "node:http";
import net, { type AddressInfo } from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { WebSocket, WebSocketServer } from "ws";
import { RTCPeerConnection } from "werift";
import { DataChannelTransport } from "../../src/transport/DataChannelTransport.js";
import { MultiplexPeer } from "../../src/protocol/MultiplexPeer.js";
import { RTC_CHANNEL } from "../../src/protocol/WebRtcProtocol.js";
import { expect, test, afterEach } from "vitest";
import { CloudServer } from "../../src/cloud/CloudServer.js";
import { tokenHash } from "../../src/cloud/CloudTokens.js";
import { csrfToken } from "../../src/cloud/HttpSecurity.js";
import { DeviceClient } from "../../src/connection/DeviceClient.js";
import { DeviceCredentialStore } from "../../src/connection/DeviceCredentialStore.js";
import { enrollDevice } from "../../src/connection/DeviceEnrollment.js";
import { RemoteRequestRegistry, remoteWorkspacePrincipal } from "../../src/connection/RemoteRequestRegistry.js";
import { mockIdentityProvider } from "./MockIdentityProvider.js";
import { isBrowserPortAllowed } from "../../src/utils/browserPort.js";
import { confirmNativeLogin } from "./NativeLoginHelpers.js";
import { revokeDeviceRegistration } from "../../src/connection/DeviceLogout.js";
import { inspectDeviceRegistration } from "../../src/connection/DeviceStatus.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
async function unusedPort(): Promise<number> {
  const server = net.createServer(); await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port; await new Promise<void>(resolve => server.close(() => resolve()));
  return isBrowserPortAllowed(port) ? port : unusedPort();
}
async function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-cloud-integration-"));
  cleanup.push(async () => fs.rmSync(root, { recursive: true, force: true }));
  const issuer = await mockIdentityProvider(); cleanup.push(issuer.close);
  const port = await unusedPort(), origin = "http://127.0.0.1:" + port;
  const alias = "http://localhost:" + port;
  const cloud = new CloudServer({ origin, additionalOrigins: [alias], host: "127.0.0.1", port, sqlitePath: path.join(root, "cloud.sqlite"),
    oidc: { issuer: issuer.origin, clientId: "workspace-test" }, development: true });
  await cloud.start(); cleanup.push(() => cloud.close());
  return { root, cloud, origin, alias };
}
async function login(origin: string, invitation?: string) {
  const begin = await fetch(origin + "/auth/login" + (invitation ? "?invite=" + invitation : ""), { redirect: "manual" });
  expect(begin.status).toBe(302);
  const binding = begin.headers.getSetCookie()[0]!.split(";")[0]!;
  const authorize = await fetch(begin.headers.get("location")!, { redirect: "manual" });
  const callback = authorize.headers.get("location")!;
  expect(new URL(callback).origin).toBe(origin);
  const response = await fetch(callback, { headers: { cookie: binding }, redirect: "manual" });
  expect(response.status, await response.clone().text()).toBe(303);
  const cookie = response.headers.getSetCookie().find(value => value.startsWith("agentbot-dev-session="))!.split(";")[0]!;
  const session = await (await fetch(origin + "/auth/session", { headers: { cookie } })).json();
  return { cookie, session, callback, binding };
}

test("OIDC login validates PKCE and callback binding, then stores only an opaque session", async () => {
  const { origin } = await fixture();
  const { cookie, session, callback, binding } = await login(origin);
  expect(session).toMatchObject({ authenticated: true, csrf: expect.any(String) });
  expect(cookie).not.toContain("test-access-token");
  expect((await fetch(callback, { headers: { cookie: binding }, redirect: "manual" })).status).toBe(400);
  const withoutCsrf = await fetch(origin + "/auth/logout", { method: "POST", headers: { cookie, origin } });
  expect(withoutCsrf.status).toBe(403);
  const logout = await fetch(origin + "/auth/logout", { method: "POST", headers: { cookie, origin, "x-agentbot-csrf": session.csrf } });
  expect(logout.status).toBe(200);
  expect(await (await fetch(origin + "/auth/session", { headers: { cookie } })).json()).toEqual({ authenticated: false });
});

test("aliases share accounts but reject unlisted hosts and cross-origin writes", async () => {
  const { origin, alias, cloud } = await fixture();
  cloud.store.accounts.setPolicy({ registration: "open", invitations: true, maintenance: false }, "test-admin");
  const ip = await login(origin, cloud.store.accounts.invitation(null, "test-admin").code);
  const { cookie, session } = await login(alias);
  expect(session.accountId).toBe(ip.session.accountId);
  const headers = { cookie, origin: alias, "x-agentbot-csrf": session.csrf };
  const invite = await fetch(alias + "/api/invitations", { method: "POST", headers });
  expect(new URL((await invite.json()).url).origin).toBe(alias);
  expect((await fetch(alias + "/auth/logout", { method: "POST", headers: { ...headers, origin } })).status).toBe(403);
  const status = await new Promise<number | undefined>((resolve, reject) => {
    http.get(origin + "/healthz", { headers: { host: "other.example", "x-forwarded-host": new URL(alias).host } }, response => {
      response.resume(); resolve(response.statusCode);
    }).on("error", reject);
  });
  expect(status).toBe(403);
});

test("first OIDC signup requires an invitation and later logins preserve the same account", async () => {
  const { origin, cloud } = await fixture();
  cloud.store.accounts.setPolicy({ registration: "open", invitations: true, maintenance: false }, "test-admin");
  const begin = await fetch(origin + "/auth/login", { redirect: "manual" });
  const binding = begin.headers.getSetCookie()[0]!.split(";")[0]!;
  const authorize = await fetch(begin.headers.get("location")!, { redirect: "manual" });
  const rejected = await fetch(authorize.headers.get("location")!, { headers: { cookie: binding }, redirect: "manual" });
  expect(rejected.status).toBe(400); expect(cloud.store.accounts.list("users", 0).total).toBe(0);
  const invitation = cloud.store.accounts.invitation(null, "test-admin");
  const first = await login(origin, invitation.code), second = await login(origin);
  expect(first.session.accountId).toBe(second.session.accountId);
  expect(cloud.store.accounts.list("users", 0).total).toBe(1);
  expect(() => cloud.store.accounts.assertRegistration(tokenHash(invitation.code))).not.toThrow();
  expect(cloud.store.accounts.list("invitations", 0).items[0]).toMatchObject({ usedCount: 1, maxUses: 100 });
});

test("explicit OIDC linking preserves the account and primary-email changes require CSRF", async () => {
  const { origin, cloud } = await fixture();
  const account = cloud.store.registerPasswordAccount("owner@qq.com", "password-hash", "recovery-hash");
  const browser = cloud.store.createSession(account.id), cookie = "agentbot-dev-session=" + browser.token;
  const headers = { cookie, origin, "x-agentbot-csrf": csrfToken(browser.token), "content-type": "application/json" };
  cloud.store.accounts.setPolicy({ registration: "closed", invitations: true, maintenance: false }, "test-admin");
  expect((await fetch(origin + "/api/account/link-oidc", { method: "POST", headers: { cookie, origin }, body: "{}" })).status).toBe(403);
  expect((await fetch(origin + "/api/account/link-oidc", { method: "POST", headers: { ...headers, origin: "https://attacker.example" }, body: "{}" })).status).toBe(403);
  const begin = await fetch(origin + "/api/account/link-oidc", { method: "POST", headers, body: "{}" });
  expect(begin.status).toBe(200);
  const binding = begin.headers.getSetCookie()[0]!.split(";")[0]!;
  const authorize = await fetch((await begin.json()).url, { redirect: "manual" });
  const result = await fetch(authorize.headers.get("location")!, { headers: { cookie: cookie + "; " + binding }, redirect: "manual" });
  expect(result.status, await result.clone().text()).toBe(303);
  expect(cloud.store.accountById(account.id)?.emails).toHaveLength(2);
  expect(cloud.store.accounts.list("users", 0).total).toBe(1);
  const emailBody = JSON.stringify({ email: "test-user@gmail.com" });
  expect((await fetch(origin + "/api/account/primary-email", { method: "POST", headers: { cookie, origin }, body: emailBody })).status).toBe(403);
  expect((await fetch(origin + "/api/account/primary-email", { method: "POST", headers, body: JSON.stringify({ email: "stranger@qq.com" }) })).status).toBe(404);
  expect((await fetch(origin + "/api/account/primary-email", { method: "POST", headers, body: emailBody })).status).toBe(200);
  expect(cloud.store.passwordAccount("owner@qq.com")).toBeUndefined();
  expect(cloud.store.passwordAccount("test-user@gmail.com")?.accountId).toBe(account.id);
  expect((await login(origin)).session.accountId).toBe(account.id);
});

test.each(["switched", "expired", "identity-conflict", "email-conflict"])("OIDC linking rejects %s without linking or merging accounts", async reason => {
  const { origin, cloud } = await fixture();
  const owner = cloud.store.registerPasswordAccount("owner@qq.com", "hash", "recovery"), other = cloud.store.registerPasswordAccount("other@qq.com", "hash", "recovery");
  if (reason === "identity-conflict") await login(origin);
  if (reason === "email-conflict") cloud.store.registerPasswordAccount("test-user@gmail.com", "hash", "recovery");
  const before = cloud.store.accounts.list("users", 0).total;
  const session = cloud.store.createSession(owner.id);
  const begin = await fetch(origin + "/api/account/link-oidc", { method: "POST", headers: { cookie: "agentbot-dev-session=" + session.token, origin, "x-agentbot-csrf": csrfToken(session.token), "content-type": "application/json" }, body: "{}" });
  expect(begin.status).toBe(200);
  const binding = begin.headers.getSetCookie()[0]!.split(";")[0]!;
  const authorize = await fetch((await begin.json()).url, { redirect: "manual" });
  const callbackToken = reason === "switched" ? cloud.store.createSession(other.id).token : session.token;
  if (reason === "expired") cloud.store.revokeSession(session.token);
  const result = await fetch(authorize.headers.get("location")!, { headers: { cookie: "agentbot-dev-session=" + callbackToken + "; " + binding }, redirect: "manual" });
  expect(result.status).toBe(reason.endsWith("conflict") ? 409 : 401);
  expect(cloud.store.accountById(owner.id)?.identities).toHaveLength(1);
  expect(cloud.store.accountById(owner.id)?.emails).toHaveLength(1);
  expect(cloud.store.accounts.list("users", 0).total).toBe(before);
});

test.each(["device", "logout", "remote-logout", "native-logout"])("approved device isolates accounts and revokes live connections through %s", async (revocation) => {
  const { root, cloud, origin: primary, alias } = await fixture();
  const origin = revocation === "device" ? alias : primary;
  const deviceOrigin = revocation === "native-logout" ? alias : primary;
  const { cookie, session } = await login(origin);
  const authHeaders = { cookie, origin, "x-agentbot-csrf": session.csrf, "content-type": "application/json" };
  const credentials = new DeviceCredentialStore(path.join(root, "device.json"));
  const approval = deviceOrigin === origin ? { cookie, session } : await login(deviceOrigin);
  const enrolled = await enrollDevice({ origin: deviceOrigin, profileId: "profile:test", name: "Test laptop", credentials, development: true,
    onVerification: value => confirmNativeLogin(deviceOrigin, approval.cookie, approval.session.csrf, session.accountId, { requestId: value.requestId, thumbprint: value.thumbprint }) });
  const stored = JSON.parse(fs.readFileSync(credentials.filename, "utf8"));
  expect(stored.protection).toBe(process.platform === "win32" ? "windows-dpapi" : "posix-owner");
  expect(stored.publicKey.d).toBeUndefined();
  const registry = new RemoteRequestRegistry(), sockets = new WebSocketServer({ noServer: true });
  let calls = 0;
  let localSession: AbortSignal | undefined;
  const local = http.createServer((request, response) => {
    expect(registry.accept(request)).toBe(true);
    const principal = remoteWorkspacePrincipal(request);
    expect(principal).toMatchObject({ profileId: "profile:test", accountId: session.accountId, origin: deviceOrigin });
    localSession = principal!.signal;
    calls++;
    if (request.url === "/workspace/stream") {
      response.writeHead(200, { "content-type": "text/event-stream" }); response.write("data: ready\n\n"); return;
    }
    if (request.url === "/workspace/binary") {
      response.writeHead(200, { "content-type": "application/octet-stream" }); response.end(Buffer.alloc(768 * 1024, 61)); return;
    }
    if (request.url === "/workspace/hostile") {
      response.writeHead(200, {"content-type": "image/svg+xml", "content-security-policy": "sandbox; default-src 'none'"});
      response.end("<svg onload='alert(1)'/>"); return;
    }
    response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify({ ok: true, profile: principal!.profileId }));
  });
  local.on("upgrade", (request, socket, head) => {
    expect(registry.accept(request)).toBe(true); expect(remoteWorkspacePrincipal(request)).toBeDefined();
    sockets.handleUpgrade(request, socket, head, ws => { sockets.emit("connection", ws, request); ws.on("message", data => ws.send(data.toString())); });
  });
  await new Promise<void>(resolve => local.listen(0, "127.0.0.1", resolve));
  cleanup.push(async () => { for (const socket of sockets.clients) socket.terminate(); sockets.close(); local.closeAllConnections(); await new Promise<void>(resolve => local.close(() => resolve())); });
  let online!: () => void; const connected = new Promise<void>(resolve => { online = resolve; });
  let connectionStatus = "";
  const device = new DeviceClient({ credentials, profileId: "profile:test", target: new URL("http://127.0.0.1:" + (local.address() as AddressInfo).port),
    basePath: "", registry, development: true, onStatus: status => { connectionStatus = status; if (status === "online") online(); } });
  cleanup.push(() => device.close()); await device.start(); await connected;
  expect(await inspectDeviceRegistration(credentials, { development: true })).toMatchObject({ status: "valid", valid: true });
  expect(cloud.relay.online(enrolled.deviceId)).toBe(true);
  expect((await (await fetch(origin + "/api/devices", { headers: { cookie } })).json()).devices)
    .toContainEqual(expect.objectContaining({ id: enrolled.deviceId, online: true }));
  const prefix = origin + "/api/devices/" + enrolled.deviceId + "/profiles/" + encodeURIComponent("profile:test");
  const request = (resource: string, headers = { cookie }) => fetch(prefix + resource, { headers });
  expect(await (await request("/workspace/session")).json()).toEqual({ ok: true, profile: "profile:test" });
  const binary = Buffer.from(await (await request("/workspace/binary")).arrayBuffer());
  expect(binary.length).toBe(768 * 1024); expect(binary.every(byte => byte === 61)).toBe(true);
  expect((await request("/workspace/hostile")).headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
  const count = calls, other = cloud.store.account("https://issuer.test", "bob", "Bob"), otherSession = cloud.store.createSession(other.id);
  expect((await request("/workspace/session", { cookie: "agentbot-dev-session=" + otherSession.token })).status).toBe(404);
  expect((await fetch(prefix.replace("profile%3Atest", "profile%3Aother") + "/workspace/session", { headers: { cookie } })).status).toBe(404);
  expect(calls).toBe(count);
  const rtc = new RTCPeerConnection({iceServers:[],iceUseDefaultStunServer:false,iceUseTcp:false,iceTcpPassive:false,dtlsHandshakeValidation:"standard"});
  cleanup.push(() => rtc.close());
  const channel = rtc.createDataChannel(RTC_CHANNEL,{ordered:true});
  const opened = new Promise<void>(resolve => channel.stateChange.subscribe(state => {if (state === "open") resolve();}));
  await rtc.setLocalDescription(await rtc.createOffer());
  const signaling = await fetch(prefix + "/connection", {method:"POST",headers:authHeaders,body:JSON.stringify(rtc.localDescription)});
  expect(signaling.status, await signaling.clone().text()).toBe(200);
  const answer = await signaling.json();
  await rtc.setRemoteDescription(answer.description); await opened;
  const direct = new MultiplexPeer(new DataChannelTransport(channel,rtc),async () => {throw new Error("Unexpected host request");});
  const renewed = await fetch(origin + "/auth/session/activity", { method: "POST", headers: authHeaders, body: "{}" });
  expect(renewed.status).toBe(200);
  expect((await renewed.json() as { expiresAt: number }).expiresAt).toBeGreaterThan(answer.scope.expiresAt);
  expect((await request("/workspace/session")).status).toBe(200);
  const directRequest = direct.open({...answer.scope,kind:"http",method:"GET",path:"/workspace/binary",headers:{}});
  await directRequest.end(); expect((await directRequest.headers).status).toBe(200);
  let directBytes = 0; for await (const chunk of directRequest.input) {directBytes += (chunk as Buffer).length; expect((chunk as Buffer).every(byte => byte === 61)).toBe(true);}
  expect(directBytes).toBe(768 * 1024);
  const forbidden = direct.open({...answer.scope,profileId:"profile:other",kind:"http",method:"GET",path:"/workspace/session",headers:{}});
  await forbidden.end(); await expect(forbidden.headers).rejects.toThrow();
  const ws = new WebSocket(prefix.replace(/^http/u, "ws") + "/terminal/socket", { headers: { cookie, origin } });
  await once(ws, "open"); const echo = once(ws, "message"); ws.send(JSON.stringify({ type: "resize", cols: 90, rows: 25 }));
  expect(String((await echo)[0])).toContain('"cols":90');
  const stream = await request("/workspace/stream"), reader = stream.body!.getReader(); expect((await reader.read()).done).toBe(false);
  const closed = once(ws, "close");
  let keptCookie: string | undefined;
  if (revocation === "native-logout") {
    const { credential, key } = await credentials.load();
    await revokeDeviceRegistration(credential, key, true);
  } else if (revocation === "remote-logout") {
    const kept = await login(alias);
    keptCookie = kept.cookie;
    const headers = { cookie: keptCookie, origin: alias, "x-agentbot-csrf": kept.session.csrf };
    const list = await (await fetch(alias + "/api/account/sessions", { headers })).json();
    expect(list.items).toMatchObject([{ current: true, method: "oidc", host: new URL(alias).host }, { current: false, host: new URL(origin).host }]);
    expect((await fetch(alias + "/api/account/sessions/" + list.items[1].id + "/revoke", { method: "POST", headers })).status).toBe(200);
  } else {
    const revokeUrl = revocation === "device" ? "/api/devices/" + enrolled.deviceId + "/revoke" : "/auth/logout";
    expect((await fetch(origin + revokeUrl, { method: "POST", headers: authHeaders, body: "{}" })).status).toBe(200);
  }
  await closed;
  expect(localSession?.aborted).toBe(true);
  await expect.poll(() => channel.readyState).toBe("closed");
  await expect(reader.read()).rejects.toThrow();
  const logout = revocation === "logout" || revocation === "remote-logout";
  expect((await request("/workspace/session")).status).toBe(logout ? 401 : 404);
  if (!logout) await expect.poll(() => connectionStatus, { timeout: 10_000 }).toBe("revoked");
  if (keptCookie) {
    expect(connectionStatus).toBe("online");
    expect((await fetch(prefix.replace(origin, alias) + "/workspace/session", { headers: { cookie: keptCookie } })).status).toBe(200);
  }
  expect(JSON.parse(fs.readFileSync(credentials.filename, "utf8"))).toEqual(stored);
}, 30_000);
