import fs from "node:fs/promises";
import net, { type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { afterEach, expect, test, vi } from "vitest";
import sharp from "sharp";
import { calculateJwkThumbprint, importJWK } from "jose";
import { CloudServer } from "../../src/cloud/CloudServer.js";
import { csrfToken } from "../../src/cloud/HttpSecurity.js";
import { devicePublicKeySchema } from "../../src/cloud/DeviceProof.js";
import { DeviceCredentialStore, generateDeviceKey, signDeviceProof } from "../../src/connection/DeviceCredentialStore.js";
import { clientNonce, CLOUD_TIME_HEADER } from "../../src/protocol/CloudIdentity.js";
import { changeDeviceServer, deviceChallenge, inspectDeviceRegistration, verifyDeviceCredential } from "../../src/connection/DeviceStatus.js";
import { enrollDevice } from "../../src/connection/DeviceEnrollment.js";
import { DeviceClient } from "../../src/connection/DeviceClient.js";
import { DeviceConnection } from "../../src/connection/DeviceConnection.js";
import { LocalControlServer } from "../../src/cli/LocalControlServer.js";
import { controlEndpoint, type ControlRequest } from "../../src/cli/controlProtocol.js";
import { RemoteRequestRegistry } from "../../src/connection/RemoteRequestRegistry.js";
import { confirmNativeLogin } from "./NativeLoginHelpers.js";
import { isBrowserPortAllowed } from "../../src/utils/browserPort.js";

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => { vi.restoreAllMocks(); for (const close of cleanup.splice(0).reverse()) await close(); });
async function unusedPort(): Promise<number> {
  const server = net.createServer(); await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port; await new Promise<void>(resolve => server.close(() => resolve()));
  return isBrowserPortAllowed(port) ? port : unusedPort();
}
async function fixture(multiple = false) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "agentbot-device-status-"));
  cleanup.push(() => fs.rm(root, { recursive: true, force: true }));
  const port = await unusedPort(), origin = "http://127.0.0.1:" + port;
  const cloud = new CloudServer({ origin, additionalOrigins: multiple ? ["http://localhost:" + port] : [], host: "127.0.0.1", port, sqlitePath: path.join(root, "cloud.sqlite"), development: true, accounts: { enabled: true, registration: "open" } });
  let running = true;
  const stop = async () => { if (running) { running = false; await cloud.close(); } };
  cleanup.push(stop); await cloud.start();
  const account = cloud.store.account("https://issuer.test", "alice", "Alice"), session = cloud.store.createSession(account.id);
  const keys = generateDeviceKey(), publicKey = devicePublicKeySchema.parse(keys.publicKey), key = await importJWK(keys.privateKey, "ES256", { extractable: true });
  const thumbprint = await calculateJwkThumbprint(publicKey);
  const pending = cloud.store.createPairing({ publicKey: JSON.stringify(publicKey), thumbprint, profileId: "profile:test", name: "Test host" });
  cloud.store.approvePairing(pending.userCode, account.id, thumbprint);
  const device = cloud.store.consumePairing(pending.deviceCode)!;
  const credentials = new DeviceCredentialStore(path.join(root, "device.json"));
  const { server } = await deviceChallenge(origin, publicKey, AbortSignal.timeout(5000), undefined, true);
  await credentials.save({ origin, server, deviceId: device.id, accountId: account.id, profileId: device.profileId, name: device.name, publicKey }, key, true);
  const identity = await credentials.load();
  const post = (route: string, body: unknown, headers: Record<string, string> = {}) => fetch(origin + "/auth/device/" + route, { method: "POST",
    headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const statusInput = async () => {
    const { nonce } = await (await post("challenge", { publicKey, clientNonce: clientNonce() })).json() as { nonce: string };
    return { deviceId: device.id, accountId: account.id, profileId: device.profileId, publicKey, nonce,
      proof: await signDeviceProof(key, origin + "/auth/device/status", device.id, nonce, Date.now()) };
  };
  return { root, origin, cloud, stop, account, session, device, credentials, identity, key, post, statusInput };
}

test("the device list uses the live Profile name without persisting a rename on the server", async () => {
  const f = await fixture();
  let name = "Profile name";
  const connect = async () => {
    const host = new DeviceConnection({ credentials: f.credentials, profileId: f.device.profileId, deviceName: () => name,
      target: new URL("http://127.0.0.1:1"), basePath: "", registry: new RemoteRequestRegistry(), development: true });
    cleanup.push(() => host.close());
    await host.reload();
    return host;
  };
  const headers = { cookie: "agentbot-dev-session=" + f.session.token };
  const list = async () => {
    const result = await (await fetch(f.origin + "/api/devices", { headers })).json();
    expect(result.accountId).toBe(f.account.id);
    return result.devices;
  };
  const host = await connect();
  await vi.waitFor(async () => expect(await list()).toMatchObject([{ name, nameSynced: true, online: true }]));
  name = "New <laptop>";
  host.syncDeviceName();
  await vi.waitFor(async () => expect(await list()).toMatchObject([{ name, online: true }]));
  expect(f.cloud.store.device(f.device.id)?.name).toBe(f.device.name);
  await host.close();
  await vi.waitFor(async () => expect(await list()).toMatchObject([{ name: f.device.name, online: false }]));
  expect((await list())[0]).not.toHaveProperty("nameSynced");
  await connect();
  await vi.waitFor(async () => expect(await list()).toMatchObject([{ name, online: true }]));
});

test("the wish wall signs device requests and rejects invalid images, revoked devices and foreign accounts", async () => {
  const f = await fixture();
  const host = new DeviceConnection({ credentials: f.credentials, profileId: f.device.profileId,
    target: new URL("http://127.0.0.1:1"), basePath: "", registry: new RemoteRequestRegistry(), development: true });
  cleanup.push(() => host.close());
  await host.reload();
  const image = await sharp({ create: { width: 48, height: 32, channels: 3, background: "red" } }).jpeg().toBuffer();
  const input = { op:"create" as const, title:"A wish", body:"", images:Array(3).fill("data:image/jpeg;base64," + image.toString("base64")) as string[] };
  const signal = AbortSignal.timeout(10000);
  expect((await f.post("wishes", { ...await f.statusInput(), request:input })).status).toBe(401);
  expect((await host.wishes(input, signal, "different-account")).status).toBe(403);
  expect((await host.wishes({ ...input, images: ["data:image/jpeg;base64,/9j/"] }, signal)).status).toBe(400);
  const result=await host.wishes(input,signal);
  expect(result.status).toBe(200);
  const id=(result.data as {id:string}).id;
  const comment = {op:"comment" as const,id,body:"  ",images:input.images};
  expect((await host.wishes({...comment,images:[]},signal)).status).toBe(400);
  expect((await host.wishes({...comment,images:[...input.images,input.images[0]!]},signal)).status).toBe(400);
  expect(await host.wishes(comment,signal)).toMatchObject({status:200,data:{total:1,items:[{body:"",thumbnails:expect.any(Array)}]}});
  vi.spyOn(globalThis,"fetch").mockResolvedValueOnce(new Response(null,{status:429}));
  expect((await host.wishes({op:"detail",id},signal)).status).toBe(429);
  f.cloud.store.prune(Date.now()+91*86400_000);
  expect(f.cloud.store.wishes.image(id,2)).toBeInstanceOf(Buffer);
  f.cloud.store.revokeDevice(f.device.id,f.account.id);
  expect((await host.wishes(input,signal)).status).toBe(403);
});
test("challenges prefer signed server time, advance monotonically and support the legacy Date header", async () => {
  const f = await fixture();
  const legacyTime = Date.parse("2020-01-01T00:00:00Z");
  const realFetch = globalThis.fetch;
  let legacy = false;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, options) => {
    const headers = new Headers(options?.headers);
    expect(headers.get(CLOUD_TIME_HEADER)).toBe("1");
    if (legacy) headers.delete(CLOUD_TIME_HEADER);
    const response = await realFetch(url, { ...options, headers });
    const body = await response.json();
    expect("serverTime" in body.server).toBe(!legacy);
    return Response.json(body, { headers: { date: new Date(legacyTime).toUTCString() } });
  });
  const challenge = () => deviceChallenge(f.origin, f.identity.credential.publicKey, AbortSignal.timeout(5000), f.identity.credential.server, true);
  const current = await challenge();
  expect(Math.abs(current.serverNow() - Date.now())).toBeLessThan(5000);
  legacy = true;
  const old = await challenge();
  expect(Math.abs(old.serverNow() - legacyTime)).toBeLessThan(5000);
  const before = current.serverNow();
  const later = performance.now() + 90_000;
  vi.spyOn(performance, "now").mockReturnValue(later);
  expect(current.serverNow() - before).toBeCloseTo(90_000, -2);
});

test("a second public entry cannot consume the device challenge from the original host", async () => {
  const f = await fixture(true), data = await f.statusInput();
  const response = await fetch(f.origin.replace("127.0.0.1", "localhost") + "/auth/device/status", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data),
  });
  expect(response.status).toBe(401);
  expect((await f.post("status", data)).status).toBe(200);
});

test("relay failover to an IP keeps the enrolled service URL across reconnects and reloads", async () => {
  const f = await fixture(true), domain = f.origin.replace("127.0.0.1", "localhost");
  await f.credentials.save({ ...f.identity.credential, origin: domain }, f.key, true, f.identity.credential);
  const fetch = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => String(input).startsWith(domain + "/")
    ? Promise.reject(new TypeError("unreachable")) : fetch(input, init));
  const host = new DeviceConnection({ credentials: f.credentials, profileId: f.device.profileId, server: f.origin,
    target: new URL("http://127.0.0.1:1"), basePath: "", registry: new RemoteRequestRegistry(), development: true });
  cleanup.push(() => host.close());
  const entry = "/workspace?device=" + f.device.id + "&profile=profile%3Atest";
  for (let attempt = 0; attempt < 2; attempt++) {
    await host.reload();
    expect(host.workspaceUrl).toBe(domain + entry);
    await expect.poll(() => host.online, { timeout: 5000 }).toBe(true);
    expect(host.workspaceUrl).toBe(domain + entry.replace(f.device.id, f.device.deviceNumber).replace("profile%3Atest", f.device.profileNumber));
    expect(host.loginState.account?.origin).toBe(domain);
  }
  expect((await f.credentials.load()).credential).toMatchObject({ origin: f.origin, serviceOrigin: domain });
  expect(await inspectDeviceRegistration(f.credentials, { development: true })).toMatchObject({ server: domain, valid: true });
  // Explicitly selecting the already active relay must still change the service URL.
  await changeDeviceServer(f.credentials, f.origin, { development: true });
  await host.reload();
  expect(host.workspaceUrl).toBe(f.origin + entry);
}, 20_000);

test("old v2 logins recover a trusted configured service on first verified connection only", async () => {
  const f = await fixture(true), domain = f.origin.replace("127.0.0.1", "localhost");
  const { serviceOrigin, ...old } = f.identity.credential;
  expect(serviceOrigin).toBe(f.origin);
  await fs.writeFile(f.credentials.filename, JSON.stringify(old));
  const options = { credentials: f.credentials, profileId: f.device.profileId, target: new URL("http://127.0.0.1:1"),
    basePath: "", registry: new RemoteRequestRegistry(), development: true };
  expect(await inspectDeviceRegistration(f.credentials, { development: true, server: "https://another.example" }))
    .toMatchObject({ valid: true, server: f.origin });
  const host = new DeviceConnection({ ...options, server: domain });
  cleanup.push(() => host.close());
  await host.reload();
  expect(host.loginState.account?.origin).toBe(domain);
  await expect.poll(() => host.online, { timeout: 5000 }).toBe(true);
  expect((await f.credentials.load()).credential).toEqual({ ...old, serviceOrigin: domain });
  expect(await inspectDeviceRegistration(f.credentials, { development: true, server: f.origin }))
    .toMatchObject({ valid: true, server: domain });
}, 15_000);

test("removing the IP keeps the same device online through a known domain, even after a server restart", async () => {
  const f = await fixture(true), alias = f.origin.replace("127.0.0.1", "localhost");
  await f.stop();
  const next = new CloudServer({ origin: alias, host: "127.0.0.1", port: Number(new URL(alias).port),
    sqlitePath: path.join(f.root, "cloud.sqlite"), development: true, accounts: { enabled: true, registration: "open" } });
  cleanup.push(() => next.close()); await next.start();
  expect(await inspectDeviceRegistration(f.credentials, { development: true })).toMatchObject({ valid: true, server: alias });
  const host = new DeviceClient({ credentials: f.credentials, profileId: f.device.profileId, target: new URL("http://127.0.0.1:1"),
    basePath: "", registry: new RemoteRequestRegistry(), development: true });
  cleanup.push(() => host.close()); await host.start();
  await expect.poll(() => next.relay.online(f.device.id), { timeout: 5000 }).toBe(true);
  expect(host.workspaceUrl).toBe(alias + "/workspace?device=" + f.device.deviceNumber + "&profile=" + f.device.profileNumber);
  const saved = (await f.credentials.load()).credential;
  expect(saved).toEqual({ ...f.identity.credential, origin: alias, server: { ...f.identity.credential.server, origins: [alias] } });
  expect(next.store.devices(f.account.id)).toHaveLength(1);
}, 15_000);

test("moving to a completely new address requires the same server key and a valid registration", async () => {
  const f = await fixture(), options = { development: true, accounts: { enabled: true, registration: "open" as const } };
  await f.stop();
  const port = await unusedPort(), origin = "http://localhost:" + port;
  const other = new CloudServer({ origin, host: "127.0.0.1", port, sqlitePath: ":memory:", ...options });
  const before = await fs.readFile(f.credentials.filename);
  await other.start();
  try {
    await expect(changeDeviceServer(f.credentials, origin, options)).rejects.toThrow("same server");
    expect(await fs.readFile(f.credentials.filename)).toEqual(before);
  } finally { await other.close(); }
  const moved = new CloudServer({ origin, host: "127.0.0.1", port, sqlitePath: path.join(f.root, "cloud.sqlite"), ...options });
  cleanup.push(() => moved.close()); await moved.start();
  await changeDeviceServer(f.credentials, origin, options);
  expect(await inspectDeviceRegistration(f.credentials, options)).toMatchObject({ server: origin, deviceId: f.device.id, valid: true });
  expect((await f.credentials.load()).credential.protectedKey).toBe(f.identity.credential.protectedKey);
}, 15_000);

test("online status authenticates the device and reports revoked credentials without deleting them", async () => {
  const f = await fixture();
  const display = { "x-agentbot-device-profile": "1" };
  expect(await (await f.post("status", await f.statusInput())).json()).not.toHaveProperty("account");
  expect((await (await f.post("status", await f.statusInput(), display)).json()).account).toEqual({ name: "Alice" });
  const mismatch = { ...await f.statusInput(), profileId: "different-profile" };
  expect(await (await f.post("status", mismatch, display)).json()).not.toHaveProperty("account");
  const saved = await fs.readFile(f.credentials.filename);
  expect(await inspectDeviceRegistration(f.credentials, { development: true })).toMatchObject({ paired: true, valid: true, status: "valid", credentialPresent: true });
  const response = await fetch(f.origin + "/api/devices/" + f.device.id + "/revoke", { method: "POST",
    headers: { cookie: "agentbot-dev-session=" + f.session.token, origin: f.origin, "x-agentbot-csrf": csrfToken(f.session.token) } });
  expect(response.status).toBe(200);
  const status = await inspectDeviceRegistration(f.credentials, { development: true });
  expect(status).toMatchObject({ paired: false, valid: false, status: "revoked", credentialPresent: true });
  expect(await (await f.post("status", await f.statusInput(), display)).json()).not.toHaveProperty("account");
  expect(JSON.stringify(status)).not.toMatch(/protectedKey|publicKey|proof/u);
  expect(await fs.readFile(f.credentials.filename)).toEqual(saved);
  expect(await inspectDeviceRegistration(f.credentials, { development: true })).toMatchObject({ paired: false, valid: false, status: "revoked", credentialPresent: true });
});

test('overload is transient, carries Retry-After and preserves the device key file', async () => {
  const f = await fixture(), before = await fs.readFile(f.credentials.filename);
  vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response('busy',{status:503,headers:{'retry-after':'12'}}));
  expect(await verifyDeviceCredential(f.identity,{development:true})).toMatchObject({valid:null,status:'unreachable',retryAfterMs:12_000});
  expect(await fs.readFile(f.credentials.filename)).toEqual(before);
});

test("suspension and maintenance retain credentials; reinstating an account restores validity", async () => {
  const f = await fixture(), actor = randomUUID();
  f.cloud.store.accounts.setPolicy({ registration: "open", invitations: false, maintenance: true }, actor);
  expect(await inspectDeviceRegistration(f.credentials, { development: true })).toMatchObject({ status: "unreachable", valid: null, credentialPresent: true });
  f.cloud.store.accounts.setPolicy({ registration: "open", invitations: false, maintenance: false }, actor);
  f.cloud.store.accounts.setDisabled(f.account.id, true, actor);
  expect(await inspectDeviceRegistration(f.credentials, { development: true })).toMatchObject({ status: "account_disabled", valid: false, credentialPresent: true });
  f.cloud.store.accounts.setDisabled(f.account.id, false, actor);
  expect(await inspectDeviceRegistration(f.credentials, { development: true })).toMatchObject({ status: "valid", valid: true });
});

test.each(["deviceId", "accountId", "profileId"] as const)("verifies the complete registration scope including %s", async field => {
  const f = await fixture(), identity = { ...f.identity, credential: { ...f.identity.credential, [field]: randomUUID() } };
  expect(await verifyDeviceCredential(identity, { development: true })).toEqual({ valid: false, status: field === "deviceId" ? "not_registered" : "credential_mismatch" });
});

test("status requires a fresh key-bound challenge and rejects replay and browser-origin requests", async () => {
  const f = await fixture(), input = await f.statusInput();
  expect((await f.post("status", input)).status).toBe(200);
  expect((await f.post("status", input)).status).toBe(401);
  const fresh = await f.statusInput();
  expect((await f.post("status", fresh, { origin: f.origin })).status).toBe(403);
  const wrong = await importJWK(generateDeviceKey().privateKey, "ES256");
  expect((await f.post("status", { ...fresh, proof: await signDeviceProof(wrong, f.origin + "/auth/device/status", f.device.id, fresh.nonce, Date.now()) })).status).toBe(401);
  const other = await f.statusInput();
  expect((await f.post("status", { ...other, proof: await signDeviceProof(f.identity.key, f.origin + "/auth/device/revoke", f.device.id, other.nonce, Date.now()) })).status).toBe(401);
  expect(f.cloud.store.device(f.device.id)?.revokedAt).toBeNull();
});

test.each([401, 403, 404, 429, 500, 503])("HTTP %s cannot erase a credential or report a successful login", async httpStatus => {
  const f = await fixture(), realFetch = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => String(input).endsWith("/status")
    ? Promise.resolve(new Response("error", { status: httpStatus })) : realFetch(input, init));
  const result = await inspectDeviceRegistration(f.credentials, { development: true });
  expect(result).toMatchObject({ valid: null, paired: null, credentialPresent: true });
  expect(result.status).toBe(httpStatus >= 429 ? "unreachable" : "verification_failed");
});

test.each(["malformed", "wrong_nonce", "wrong_device", "oversize", "network", "timeout"])("retains credentials on %s responses", async mode => {
  const f = await fixture(), realFetch = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    if (!String(input).endsWith("/status")) return realFetch(input, init);
    expect(init?.redirect).toBe("error");
    if (mode === "network") throw new TypeError("fetch failed");
    if (mode === "timeout") return new Promise<Response>((_resolve, reject) => {
      init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason), { once: true });
    });
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    const response = { status: "revoked", deviceId: body.deviceId, accountId: body.accountId, profileId: body.profileId, nonce: body.nonce };
    if (mode === "wrong_nonce") response.nonce = "a".repeat(43);
    if (mode === "wrong_device") response.deviceId = randomUUID();
    return new Response(mode === "malformed" ? "{}" : mode === "oversize" ? "x".repeat(9000) : JSON.stringify(response), { headers: { "content-type": "application/json" } });
  });
  expect(await inspectDeviceRegistration(f.credentials, { development: true, timeoutMs: 100 })).toMatchObject({ paired: null, valid: null, credentialPresent: true });
});

test("a verification result cannot describe a different login saved while the request was in flight", async () => {
  const f = await fixture(), realFetch = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    if (!String(input).endsWith("/status")) return realFetch(input, init);
    f.cloud.store.revokeDevice(f.device.id, f.account.id);
    const response = await realFetch(input, init);
    await f.credentials.remove(f.identity.credential);
    await f.credentials.save({ ...f.identity.credential, deviceId: randomUUID() }, f.key, true);
    return response;
  });
  expect(await inspectDeviceRegistration(f.credentials, { development: true })).toMatchObject({ status: "credential_changed", valid: null, credentialPresent: true });
  expect((await f.credentials.load()).credential.deviceId).not.toBe(f.device.id);
});

async function profileCli(root: string) {
  await fs.writeFile(path.join(root, "config.yaml"), JSON.stringify({ agents: { test: { title: "Test", command: process.execPath } },
    storage: { sqlitePath: "./local.sqlite" }, connection: { development: true } }));
  return (...args: string[]) => new Promise<{ code: number; stdout: string; stderr: string }>(resolve => {
    execFile(process.execPath, ["--import", "tsx", "src/cli.ts", "--profile", root, ...args], { windowsHide: true, timeout: 15_000 },
      (error, stdout, stderr) => resolve({ code: Number(error?.code ?? 0), stdout, stderr }));
  });
}

test("the running host picks up login, server changes and logout without restarting", async () => {
  const f = await fixture(true), run = await profileCli(f.root);
  const host = new DeviceConnection({ credentials: f.credentials, profileId: f.device.profileId,
    target: new URL("http://127.0.0.1:1"), basePath: "", registry: new RemoteRequestRegistry(), development: true });
  cleanup.push(() => host.close());
  const requests: ControlRequest[] = [];
  const control = new LocalControlServer(controlEndpoint(path.join(f.root, "local.sqlite")), async request => {
    requests.push(request);
    if (request.action !== "device_reload") return { ok: false };
    await host.reload();
    return { ok: true };
  });
  await control.start();
  cleanup.push(() => control.close());
  await f.credentials.remove(f.identity.credential);
  await host.reload();
  expect(host.workspaceUrl).toBeUndefined();
  await f.credentials.save(f.identity.credential, f.key, true);
  await host.reload();
  await expect.poll(() => f.cloud.relay.online(f.device.id)).toBe(true);
  const entry = "/workspace?device=" + f.device.deviceNumber + "&profile=" + f.device.profileNumber;
  expect(host.workspaceUrl).toBe(f.origin + entry);
  expect(host.loginState).toEqual({ signedIn: true, pending: false, account: { name: "Alice", origin: f.origin } });

  expect(await run("device", "status")).toMatchObject({ code: 0 });
  expect(requests).toEqual([]);
  const alias = f.origin.replace("127.0.0.1", "localhost");
  expect(await run("device", "set-server", "--server", alias)).toMatchObject({ code: 0 });
  await expect.poll(() => f.cloud.relay.online(f.device.id)).toBe(true);
  expect(host.workspaceUrl).toBe(alias + entry);
  expect(host.loginState.account?.origin).toBe(alias);
  expect(await run("logout")).toMatchObject({ code: 0 });
  expect(requests).toEqual([{ action: "device_reload" }, { action: "device_reload" }]);
  expect(host.loginState).toEqual({ signedIn: false, pending: false });
  expect(host.workspaceUrl).toBeUndefined();
  expect(f.cloud.relay.online(f.device.id)).toBe(false);
  expect(await f.credentials.exists()).toBe(false);
}, 30_000);

test("Workspace can reopen its own consent link, and shutdown cancels the outstanding request", async () => {
  const f = await fixture();
  await f.credentials.remove(f.identity.credential);
  const host = new DeviceConnection({ credentials: f.credentials, profileId: f.device.profileId, server: f.origin,
    target: new URL("http://127.0.0.1:1"), basePath: "", registry: new RemoteRequestRegistry(), development: true });
  cleanup.push(() => host.close());
  const owner = new AbortController();
  const link = await host.beginLogin(owner.signal);
  const requestId = new URL(link).searchParams.get("login")!;
  expect(new URL(link).origin).toBe(f.origin);
  expect(f.cloud.store.nativeLogins.get(requestId)?.redirectUri).toBeFalsy();
  expect(host.loginState).toEqual({ signedIn: false, pending: true });
  expect(await host.beginLogin(owner.signal)).toBe(link);
  await expect(host.beginLogin(new AbortController().signal)).rejects.toThrow("另一工作台");
  await host.close();
  expect(f.cloud.store.nativeLogins.authorize(requestId, f.account.id, f.session.token, true, "device")).toBe(false);
  expect(await f.credentials.exists()).toBe(false);
});

test("a failed reload can recover and closing the host stops outstanding retries", async () => {
  const f = await fixture(), statuses: string[] = [];
  const host = new DeviceConnection({ credentials: f.credentials, profileId: f.device.profileId,
    target: new URL("http://127.0.0.1:1"), basePath: "", registry: new RemoteRequestRegistry(), development: true,
    onStatus: status => statuses.push(status) });
  cleanup.push(() => host.close());
  vi.spyOn(f.credentials, "load").mockRejectedValueOnce(new Error("could not unlock"));
  await expect(host.reload()).rejects.toThrow("could not unlock");
  await f.stop();
  await host.reload();
  await expect.poll(() => statuses.includes("offline")).toBe(true);
  await Promise.all([host.reload(), host.close()]);
  expect(host.workspaceUrl).toBeUndefined();
  expect(statuses.at(-1)).toBe("stopped");
  expect(statuses.filter(s => s === "connecting")).toHaveLength(1);
}, 10_000);

test("a separate CLI verifies and revokes a device despite hour-scale server clock skew", async () => {
  const f = await fixture(), run = await profileCli(f.root);
  const now = Date.now;
  const clock = vi.spyOn(Date, "now");
  for (const offset of [-3_600_000, 3_600_000]) {
    clock.mockImplementation(() => now() + offset);
    const status = await run("device", "status");
    expect(status.code).toBe(0);
    expect(JSON.parse(status.stdout)).toMatchObject({ status: "valid", valid: true });
  }
  expect(await run("logout")).toMatchObject({ code: 0 });
  expect(f.cloud.store.device(f.device.id)?.revokedAt).toBeTypeOf("number");
}, 20_000);

test("real CLI distinguishes valid, revoked, absent and unverified credentials", async () => {
  const f = await fixture(), run = await profileCli(f.root);
  const cli = async () => {
    const { code, stdout } = await run("device", "status");
    return { code, output: JSON.parse(stdout) as Record<string, unknown> };
  };
  expect(await cli()).toMatchObject({ code: 0, output: { paired: true, valid: true, status: "valid",
    deviceId: f.device.deviceNumber, accountId: f.device.userNumber, profileId: f.device.profileNumber } });
  f.cloud.store.revokeDevice(f.device.id, f.account.id);
  expect(await cli()).toMatchObject({ code: 0, output: { paired: false, valid: false, status: "revoked", credentialPresent: true } });
  expect(await f.credentials.exists()).toBe(true);
  await f.credentials.remove(f.identity.credential);
  expect(await cli()).toMatchObject({ code: 0, output: { paired: false, status: "signed_out" } });
  const port = await unusedPort();
  const origin = "http://127.0.0.1:" + port;
  await f.credentials.save({ ...f.identity.credential, origin, server: { ...f.identity.credential.server, origins: [origin] } }, f.key, true);
  expect(await cli()).toMatchObject({ code: 2, output: { paired: null, valid: null, status: "unreachable", credentialPresent: true } });
}, 20_000);

test("the CLI exposes account login and logout only for binding and unbinding", async () => {
  const f = await fixture(), run = await profileCli(f.root);
  const help = await run("--help");
  expect(help.stdout).toContain("login [--server");
  expect(help.stdout).toContain("logout");
  expect(help.stdout).not.toMatch(/device (pair|unlink)/u);
  const saved = await fs.readFile(f.credentials.filename);
  for (const command of ["unlink", "pair", "login", "logout"]) {
    expect(await run("device", command)).toMatchObject({ code: 1, stderr: expect.stringContaining("agentbot logout") });
  }
  expect(await fs.readFile(f.credentials.filename)).toEqual(saved);
  expect(f.cloud.store.device(f.device.id)?.revokedAt).toBeNull();
  expect(await run("logout")).toMatchObject({ code: 0 });
  expect(f.cloud.store.device(f.device.id)?.revokedAt).toBeTypeOf("number");
  expect(await f.credentials.exists()).toBe(false);
  expect(await run("logout")).toMatchObject({ code: 0, stdout: expect.stringContaining("not signed in") });
}, 35_000);

async function useLegacyLogin(f: Awaited<ReturnType<typeof fixture>>, origin = f.origin) {
  const { server: _, serviceOrigin: _service, ...record } = f.identity.credential;
  const saved = JSON.stringify({ ...record, version: 1, origin });
  await fs.writeFile(f.credentials.filename, saved);
  return saved;
}

test("legacy login requires fresh consent, keeps the old key on cancellation and retires it after success", async () => {
  const f = await fixture(), saved = await useLegacyLogin(f);
  expect(await inspectDeviceRegistration(f.credentials)).toMatchObject({ status: "login_required", valid: null });
  await expect(f.credentials.load()).rejects.toThrow("agentbot login");
  const options = { origin: f.origin, credentials: f.credentials, profileId: f.device.profileId, name: f.device.name, development: true };
  await expect(enrollDevice({ ...options, onVerification() { throw new Error("cancelled"); } })).rejects.toThrow("cancelled");
  expect(await fs.readFile(f.credentials.filename, "utf8")).toBe(saved);
  expect(f.cloud.store.device(f.device.id)?.revokedAt).toBeNull();
  const result = await enrollDevice({ ...options, onVerification: ({ requestId, thumbprint }) =>
    confirmNativeLogin(f.origin, "agentbot-dev-session=" + f.session.token, csrfToken(f.session.token), f.account.id, { requestId, thumbprint }) });
  expect(result.warning).toBeUndefined();
  expect(f.cloud.store.device(f.device.id)?.revokedAt).toBeTypeOf("number");
  expect((await f.credentials.load()).credential).toMatchObject({ version: 2, deviceId: result.deviceId, accountId: f.account.id });
  expect(await inspectDeviceRegistration(f.credentials, { development: true })).toMatchObject({ valid: true });
}, 20_000);

test("logout revokes a legacy login on its own server even when the login default changed", async () => {
  const f = await fixture(), run = await profileCli(f.root);
  await useLegacyLogin(f);
  expect(await run("logout")).toMatchObject({ code: 0 });
  expect(f.cloud.store.device(f.device.id)?.revokedAt).toBeTypeOf("number");
  expect(await f.credentials.exists()).toBe(false);
}, 15_000);

test("a fresh login at another address never sends the legacy identity there or contacts the previous server", async () => {
  const f = await fixture(), realFetch = globalThis.fetch;
  const oldOrigin = "http://127.0.0.1:" + await unusedPort();
  await useLegacyLogin(f, oldOrigin);
  const requests = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    if (String(input).startsWith(oldOrigin + "/")) throw new Error("Unexpected legacy server request");
    return realFetch(input, init);
  });
  const result = await enrollDevice({ origin: f.origin, profileId: f.device.profileId, name: f.device.name, credentials: f.credentials, development: true,
    onVerification: ({ requestId, thumbprint }) =>
      confirmNativeLogin(f.origin, "agentbot-dev-session=" + f.session.token, csrfToken(f.session.token), f.account.id, { requestId, thumbprint }) });
  expect(result.warning).toContain("another server");
  expect(result.deviceId).not.toBe(f.device.id);
  for (const [input, init] of requests.mock.calls) {
    expect(new URL(String(input)).origin).toBe(f.origin);
    expect(String(init?.body)).not.toContain(f.identity.credential.publicKey.x);
    expect(String(init?.body)).not.toContain(f.device.id);
  }
}, 15_000);

test("logout preserves an unverified login for retry", async () => {
  const f = await fixture(), run = await profileCli(f.root);
  const saved = await fs.readFile(f.credentials.filename);
  await f.stop();
  expect(await run("logout")).toMatchObject({ code: 1, stderr: expect.stringContaining("retained") });
  expect(await fs.readFile(f.credentials.filename)).toEqual(saved);
}, 15_000);

test("logout clears a login that the server has already revoked", async () => {
  const f = await fixture(), run = await profileCli(f.root);
  f.cloud.store.revokeDevice(f.device.id, f.account.id);
  expect(await run("logout")).toMatchObject({ code: 0 });
  expect(await f.credentials.exists()).toBe(false);
}, 15_000);

test("a host starting with a revoked credential stops cloud retries and can start login again", async () => {
  const f = await fixture(), statuses: string[] = [];
  f.cloud.store.revokeDevice(f.device.id, f.account.id);
  const host = new DeviceClient({ credentials: f.credentials, profileId: f.device.profileId, target: new URL("http://127.0.0.1:1"), basePath: "",
    registry: new RemoteRequestRegistry(), development: true, onStatus: status => statuses.push(status) });
  cleanup.push(() => host.close()); await host.start();
  await expect.poll(() => statuses.includes("revoked"), { timeout: 5000 }).toBe(true);
  expect(host.workspaceUrl).toBeUndefined();
  expect(host.registeredDeviceId).toBeUndefined();
  expect(statuses).toEqual(["connecting", "revoked"]);
  expect(await f.credentials.exists()).toBe(true);
  const saved = await fs.readFile(f.credentials.filename);
  const consent = vi.fn(() => { throw new Error("Test reached fresh consent"); });
  await expect(enrollDevice({ origin: f.origin, profileId: f.device.profileId, name: "Test relogin", credentials: f.credentials,
    development: true, onVerification: consent })).rejects.toThrow("Test reached fresh consent");
  expect(consent).toHaveBeenCalledOnce();
  expect(await fs.readFile(f.credentials.filename)).toEqual(saved);
}, 15_000);

test("successful reauthorization atomically replaces a revoked credential and rejects stale replacements", async () => {
  const f = await fixture(), saved = await fs.readFile(f.credentials.filename);
  f.cloud.store.revokeDevice(f.device.id, f.account.id);
  const result = await enrollDevice({ origin: f.origin, profileId: f.device.profileId, name: "Reauthorized host", credentials: f.credentials, development: true,
    onVerification: async value => {
      expect(await fs.readFile(f.credentials.filename)).toEqual(saved);
      await confirmNativeLogin(f.origin, "agentbot-dev-session=" + f.session.token, csrfToken(f.session.token), f.account.id, { requestId: value.requestId, thumbprint: value.thumbprint });
    } });
  expect(result.deviceId).not.toBe(f.device.id);
  expect(await fs.readFile(f.credentials.filename)).not.toEqual(saved);
  expect(await inspectDeviceRegistration(f.credentials, { development: true })).toMatchObject({ valid: true, deviceId: result.deviceId });
  await expect(f.credentials.save(f.identity.credential, f.key, true, f.identity.credential)).rejects.toThrow("changed while login");
  expect((await f.credentials.load()).credential.deviceId).toBe(result.deviceId);
}, 15_000);

test.each([404, 503])("a failed status check (HTTP %s) never falls back to connecting the relay", async httpStatus => {
  const f = await fixture(), statuses: string[] = [], realFetch = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => String(input).endsWith("/status")
    ? Promise.resolve(new Response("error", { status: httpStatus })) : realFetch(input, init));
  const upgrade = vi.spyOn(f.cloud.relay, "upgrade");
  const host = new DeviceClient({ credentials: f.credentials, profileId: f.device.profileId, target: new URL("http://127.0.0.1:1"), basePath: "",
    registry: new RemoteRequestRegistry(), development: true, onStatus: status => statuses.push(status) });
  cleanup.push(() => host.close());
  expect(host.workspaceUrl).toBeUndefined();
  await host.start();
  const entry = f.origin + "/workspace?device=" + f.device.id + "&profile=profile%3Atest";
  expect(host.workspaceUrl).toBe(entry);
  await expect.poll(() => statuses.includes("offline"), { timeout: 5000 }).toBe(true);
  expect(host.workspaceUrl).toBe(entry);
  await host.close();
  expect(host.workspaceUrl).toBeUndefined();
  expect(upgrade).not.toHaveBeenCalled();
  expect(statuses).not.toContain("online");
  expect(await f.credentials.exists()).toBe(true);
});
