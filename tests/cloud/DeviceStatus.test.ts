import fs from "node:fs/promises";
import net, { type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { afterEach, expect, test, vi } from "vitest";
import { calculateJwkThumbprint, importJWK } from "jose";
import { CloudServer } from "../../src/cloud/CloudServer.js";
import { csrfToken } from "../../src/cloud/HttpSecurity.js";
import { devicePublicKeySchema } from "../../src/cloud/DeviceProof.js";
import { DeviceCredentialStore, generateDeviceKey, signDeviceProof } from "../../src/connection/DeviceCredentialStore.js";
import { clientNonce } from "../../src/protocol/CloudIdentity.js";
import { changeDeviceServer, deviceChallenge, inspectDeviceRegistration, verifyDeviceCredential } from "../../src/connection/DeviceStatus.js";
import { enrollDevice } from "../../src/connection/DeviceEnrollment.js";
import { DeviceClient } from "../../src/connection/DeviceClient.js";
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
      proof: await signDeviceProof(key, origin + "/auth/device/status", device.id, nonce) };
  };
  return { root, origin, cloud, stop, account, session, device, credentials, identity, key, post, statusInput };
}

test("a second public entry cannot consume the device challenge from the original host", async () => {
  const f = await fixture(true), data = await f.statusInput();
  const response = await fetch(f.origin.replace("127.0.0.1", "localhost") + "/auth/device/status", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data),
  });
  expect(response.status).toBe(401);
  expect((await f.post("status", data)).status).toBe(200);
});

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
  expect(host.workspaceUrl).toBe(alias + "/workspace?device=" + f.device.id + "&profile=profile%3Atest");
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
  const saved = await fs.readFile(f.credentials.filename);
  expect(await inspectDeviceRegistration(f.credentials, { development: true })).toMatchObject({ paired: true, valid: true, status: "valid", credentialPresent: true });
  const response = await fetch(f.origin + "/api/devices/" + f.device.id + "/revoke", { method: "POST",
    headers: { cookie: "agentbot-dev-session=" + f.session.token, origin: f.origin, "x-agentbot-csrf": csrfToken(f.session.token) } });
  expect(response.status).toBe(200);
  const status = await inspectDeviceRegistration(f.credentials, { development: true });
  expect(status).toMatchObject({ paired: false, valid: false, status: "revoked", credentialPresent: true });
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
  expect((await f.post("status", { ...fresh, proof: await signDeviceProof(wrong, f.origin + "/auth/device/status", f.device.id, fresh.nonce) })).status).toBe(401);
  const other = await f.statusInput();
  expect((await f.post("status", { ...other, proof: await signDeviceProof(f.identity.key, f.origin + "/auth/device/revoke", f.device.id, other.nonce) })).status).toBe(401);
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
    await f.credentials.clear();
    await f.credentials.save({ ...f.identity.credential, deviceId: randomUUID() }, f.key, true);
    return response;
  });
  expect(await inspectDeviceRegistration(f.credentials, { development: true })).toMatchObject({ status: "credential_changed", valid: null, credentialPresent: true });
  expect((await f.credentials.load()).credential.deviceId).not.toBe(f.device.id);
});

test("real CLI distinguishes valid, revoked, absent and unverified credentials", async () => {
  const f = await fixture();
  await fs.writeFile(path.join(f.root, "config.yaml"), JSON.stringify({ agents: { test: { title: "Test", command: process.execPath } },
    storage: { sqlitePath: "./local.sqlite" }, connection: { development: true } }));
  const cli = () => new Promise<{ code: number; output: Record<string, unknown> }>((resolve, reject) => {
    execFile(process.execPath, ["--import", "tsx", "src/cli.ts", "--profile", f.root, "device", "status"], { windowsHide: true, timeout: 15_000 },
      (error, stdout, stderr) => {
        try { resolve({ code: Number(error?.code ?? 0), output: JSON.parse(stdout) as Record<string, unknown> }); }
        catch { reject(new Error("Device status CLI did not return JSON: " + stderr)); }
      });
  });
  expect(await cli()).toMatchObject({ code: 0, output: { paired: true, valid: true, status: "valid" } });
  f.cloud.store.revokeDevice(f.device.id, f.account.id);
  expect(await cli()).toMatchObject({ code: 0, output: { paired: false, valid: false, status: "revoked", credentialPresent: true } });
  expect(await f.credentials.exists()).toBe(true);
  await f.credentials.clear();
  expect(await cli()).toMatchObject({ code: 0, output: { paired: false, status: "signed_out" } });
  const port = await unusedPort();
  const origin = "http://127.0.0.1:" + port;
  await f.credentials.save({ ...f.identity.credential, origin, server: { ...f.identity.credential.server, origins: [origin] } }, f.key, true);
  expect(await cli()).toMatchObject({ code: 2, output: { paired: null, valid: null, status: "unreachable", credentialPresent: true } });
}, 20_000);

test("a host starting with a revoked credential stops cloud retries and can start login again", async () => {
  const f = await fixture(), statuses: string[] = [];
  f.cloud.store.revokeDevice(f.device.id, f.account.id);
  const host = new DeviceClient({ credentials: f.credentials, profileId: f.device.profileId, target: new URL("http://127.0.0.1:1"), basePath: "",
    registry: new RemoteRequestRegistry(), development: true, onStatus: status => statuses.push(status) });
  cleanup.push(() => host.close()); await host.start();
  await expect.poll(() => statuses.includes("revoked"), { timeout: 5000 }).toBe(true);
  expect(host.workspaceUrl).toBeUndefined();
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
