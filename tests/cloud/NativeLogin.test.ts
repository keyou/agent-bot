import { afterEach, expect, test, vi } from "vitest";
import { importJWK, calculateJwkThumbprint } from "jose";
import { CloudStore, tokenHash, opaqueToken } from "../../src/cloud/CloudStore.js";
import { NativeLoginService, loopbackRedirectSchema } from "../../src/cloud/NativeLoginService.js";
import { pkceChallenge } from "../../src/cloud/NativeLoginStore.js";
import { generateDeviceKey, signDeviceProof } from "../../src/connection/DeviceCredentialStore.js";

const stores: CloudStore[] = [];
afterEach(() => { for (const store of stores.splice(0)) store.close(); });
async function fixture(callback = false, clientSkewMs = 0) {
  const store = new CloudStore(":memory:"); stores.push(store);
  const origin = "https://cloud.example", revoked: string[] = [], service = new NativeLoginService(store, origin, id => revoked.push(id));
  const alice = store.account("https://idp.example", "alice", "Alice"), bob = store.account("https://idp.example", "bob", "Bob");
  const session = store.createSession(alice.id), otherSession = store.createSession(bob.id);
  const keys = generateDeviceKey(), key = await importJWK(keys.privateKey, "ES256");
  const thumbprint = await calculateJwkThumbprint(keys.publicKey);
  const state = opaqueToken(), verifier = opaqueToken(), redirectUri = "http://127.0.0.1:49152/callback";
  const proof = (route: string, nonce: string) => signDeviceProof(key, origin + "/auth/device/" + route, thumbprint, nonce, Date.now() + clientSkewMs);
  const challenge = await service.client("challenge", { publicKey: keys.publicKey, clientNonce: opaqueToken() }) as { nonce: string };
  const start = { publicKey: keys.publicKey, name: "Alice laptop", profileId: "profile:test", nonce: challenge.nonce,
    proof: await proof("start", challenge.nonce), ...(callback ? { callback: { state, redirectUri, codeChallenge: pkceChallenge(verifier) } } : {}) };
  const pending = await service.client("start", start) as { requestId: string; deviceCode: string; verificationUri: string; expiresAt: number };
  const authorize = (allow = true, method: "device" | "callback" = "device") => service.authorize({ requestId: pending.requestId, accountId: alice.id, thumbprint, allow, method }, alice.id, session.token);
  const pollInput = async (route = "poll") => ({ requestId: pending.requestId, deviceCode: pending.deviceCode, proof: await proof(route, pending.deviceCode) });
  return { store, service, alice, bob, session, otherSession, start, pending, authorize, proof, pollInput, thumbprint, revoked, state, verifier, redirectUri };
}

test("browser approval binds to its account and the original device claims the result without a callback", async () => {
  const f = await fixture();
  expect(f.service.review(f.pending.requestId).thumbprint).toBe(f.thumbprint);
  expect(f.pending.verificationUri).toBe("https://cloud.example/?login=" + f.pending.requestId);
  expect(f.pending.verificationUri).not.toContain(f.pending.deviceCode);
  expect(f.store.nativeLogins.get(f.pending.requestId)?.deviceCodeHash).toBe(tokenHash(f.pending.deviceCode));
  expect(f.authorize()).toEqual({ status: "approved" });
  expect(f.store.devices(f.alice.id)).toEqual([]);
  const result = await f.service.client("poll", await f.pollInput()) as { status: string; device: { id: string; accountId: string }; account: { id: string } };
  expect(result).toMatchObject({ status: "authorized", account: { id: f.alice.id }, device: { accountId: f.alice.id } });
  expect(f.store.devices(f.alice.id)).toHaveLength(1); expect(f.store.devices(f.bob.id)).toEqual([]);
  // A lost HTTP response is retried without registering another device.
  expect(f.store.nativeLogins.poll(f.pending.requestId, Date.now() + 6000)).toMatchObject({ status: "authorized", device: { id: result.device.id } });
  expect(f.store.devices(f.alice.id)).toHaveLength(1);
});

test("another browser cannot supply Alice's ID or change the account after approval", async () => {
  const f = await fixture();
  expect(() => f.service.authorize({ requestId: f.pending.requestId, accountId: f.alice.id, thumbprint: f.thumbprint, allow: true }, f.bob.id, f.otherSession.token)).toThrow("account or device changed");
  f.authorize();
  expect(() => f.service.authorize({ requestId: f.pending.requestId, accountId: f.bob.id, thumbprint: f.thumbprint, allow: true }, f.bob.id, f.otherSession.token)).toThrow("already authorized");
  expect(() => f.service.review(f.pending.requestId)).toThrow("already authorized");
});

test("ownership is selected by the approving browser account, including authorization from a different device", async () => {
  const f = await fixture();
  f.service.authorize({ requestId: f.pending.requestId, accountId: f.bob.id, thumbprint: f.thumbprint, allow: true }, f.bob.id, f.otherSession.token);
  expect(await f.service.client("poll", await f.pollInput())).toMatchObject({ status: "authorized", account: { id: f.bob.id } });
  expect(f.store.devices(f.alice.id)).toEqual([]); expect(f.store.devices(f.bob.id)).toHaveLength(1);
});

test("a copied browser link cannot claim credentials or substitute another private key", async () => {
  const f = await fixture(); f.authorize();
  await expect(f.service.client("poll", { ...await f.pollInput(), deviceCode: f.pending.requestId })).rejects.toThrow("credential");
  const wrongKey = await importJWK(generateDeviceKey().privateKey, "ES256");
  const proof = await signDeviceProof(wrongKey, "https://cloud.example/auth/device/poll", f.thumbprint, f.pending.deviceCode, Date.now());
  await expect(f.service.client("poll", { ...await f.pollInput(), proof })).rejects.toThrow("proof rejected");
  expect(f.store.devices(f.alice.id)).toEqual([]);
});

test("legacy device login accepts 15 seconds ahead and rejects 16, with replay protection through expiry", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const now = Date.now();
    await expect(fixture(false, 16_000)).rejects.toMatchObject({ status: 401, message: "Device proof rejected." });
    const f = await fixture(false, 15_000);
    f.authorize();
    const input = await f.pollInput();
    expect(await f.service.client("poll", input)).toMatchObject({ status: "authorized" });
    vi.setSystemTime(now + 89_000);
    await expect(f.service.client("poll", input)).rejects.toThrow("already used");
    vi.setSystemTime(now + 90_000);
    await expect(f.service.client("poll", input)).rejects.toThrow("proof rejected");
  } finally { vi.useRealTimers(); }
});

test("poll proofs are audience-bound and cannot be replayed", async () => {
  const f = await fixture(), input = await f.pollInput();
  expect(await f.service.client("poll", input)).toEqual({ status: "authorization_pending", interval: 5 });
  await expect(f.service.client("poll", input)).rejects.toThrow("already used");
  await expect(f.service.client("cancel", await f.pollInput())).rejects.toThrow("proof rejected");
  await expect(f.service.client("start", f.start)).rejects.toThrow("challenge expired");
});

test("polling too fast backs off without creating a device", async () => {
  const f = await fixture(), now = Date.now();
  expect(f.store.nativeLogins.poll(f.pending.requestId, now)).toEqual({ status: "authorization_pending", interval: 5 });
  expect(f.store.nativeLogins.poll(f.pending.requestId, now + 1000)).toEqual({ status: "slow_down", interval: 10 });
  expect(f.store.nativeLogins.poll(f.pending.requestId, now + 11_000)).toEqual({ status: "authorization_pending", interval: 10 });
  expect(f.store.devices(f.alice.id)).toEqual([]);
});

test("denial, expiry and logout before claiming never create devices", async () => {
  const denied = await fixture(); expect(denied.authorize(false)).toEqual({ status: "denied" });
  expect(await denied.service.client("poll", await denied.pollInput())).toEqual({ status: "access_denied" });
  const expired = await fixture();
  expect(expired.store.nativeLogins.poll(expired.pending.requestId, expired.pending.expiresAt)).toEqual({ status: "expired_token" });
  expect(expired.store.nativeLogins.authorize(expired.pending.requestId, expired.alice.id, expired.session.token, true, "device", expired.pending.expiresAt)).toBe(false);
  const loggedOut = await fixture(); loggedOut.authorize(); loggedOut.store.revokeSession(loggedOut.session.token);
  expect(await loggedOut.service.client("poll", await loggedOut.pollInput())).toEqual({ status: "access_denied" });
  for (const f of [denied, expired, loggedOut]) expect(f.store.devices(f.alice.id)).toEqual([]);
});

test("signed cancellation prevents a pending login and revokes a registration whose response was lost", async () => {
  const pending = await fixture();
  expect(await pending.service.client("cancel", await pending.pollInput("cancel"))).toEqual({ status: "cancelled" });
  expect(() => pending.authorize()).toThrow("already authorized");
  const f = await fixture(); f.authorize();
  const result = await f.service.client("poll", await f.pollInput()) as { device: { id: string } };
  await f.service.client("cancel", await f.pollInput("cancel"));
  expect(f.revoked).toEqual([result.device.id]); expect(f.store.device(result.device.id)?.revokedAt).not.toBeNull();
  expect(await f.service.client("poll", await f.pollInput())).toEqual({ status: "access_denied" });
});

test("revoked registrations cannot be claimed again", async () => {
  const f = await fixture(); f.authorize();
  const result = f.store.nativeLogins.poll(f.pending.requestId);
  if (result.status !== "authorized") throw new Error("Expected device registration");
  f.store.revokeDevice(result.device.id, f.alice.id);
  expect(f.store.nativeLogins.poll(f.pending.requestId, Date.now() + 6000)).toEqual({ status: "access_denied" });
});

test("the same login supports callback PKCE, exact redirect binding and local confirmation", async () => {
  const f = await fixture(true);
  expect(f.service.review(f.pending.requestId).callbackAvailable).toBe(true);
  const approval = f.authorize(true, "callback");
  if (!("redirectUri" in approval) || !approval.redirectUri) throw new Error("Expected callback");
  const callback = new URL(approval.redirectUri), code = callback.searchParams.get("code")!;
  expect(callback.origin + callback.pathname).toBe(f.redirectUri); expect(callback.searchParams.get("state")).toBe(f.state);
  expect(callback.searchParams.get("iss")).toBe("https://cloud.example");
  expect(await f.service.client("poll", await f.pollInput())).toMatchObject({ status: "authorization_pending" });
  const exchange = { requestId: f.pending.requestId, code, verifier: f.verifier, redirectUri: f.redirectUri, proof: await f.proof("exchange", code) };
  await expect(f.service.client("exchange", { ...exchange, verifier: opaqueToken() })).rejects.toThrow("authorization code");
  await expect(f.service.client("exchange", { ...exchange, redirectUri: "http://127.0.0.1:49153/callback" })).rejects.toThrow("authorization code");
  const grant = await f.service.client("exchange", exchange) as { grant: string; account: { id: string } };
  expect(grant.account.id).toBe(f.alice.id);
  await expect(f.service.client("exchange", exchange)).rejects.toThrow("authorization code");
  expect(f.store.devices(f.alice.id)).toEqual([]);
  const complete = { requestId: f.pending.requestId, grant: grant.grant, proof: await f.proof("complete", grant.grant) };
  const device = await f.service.client("complete", complete) as { id: string; accountId: string };
  expect(device.accountId).toBe(f.alice.id); expect(f.store.devices(f.alice.id)).toHaveLength(1);
  await expect(f.service.client("complete", complete)).rejects.toThrow("expired");
  expect(f.store.nativeLogins.poll(f.pending.requestId, Date.now() + 6000)).toMatchObject({ status: "authorized", device: { id: device.id } });
  expect(f.store.devices(f.alice.id)).toHaveLength(1);
});

test("authorization fixes the completion method and polling cannot bypass a callback confirmation", async () => {
  const f = await fixture(true); f.authorize(true, "callback");
  expect(() => f.authorize(true, "device")).toThrow("already authorized");
  expect(await f.service.client("poll", await f.pollInput())).toMatchObject({ status: "authorization_pending" });
  expect(f.store.devices(f.alice.id)).toEqual([]);
  const remote = await fixture(true); remote.authorize(true, "device");
  expect(() => remote.authorize(true, "callback")).toThrow("already authorized");
  expect(await remote.service.client("poll", await remote.pollInput())).toMatchObject({ status: "authorized" });
});

test("callback codes and grants require the original key, unexpired code and approving session", async () => {
  const f = await fixture(true), approval = f.authorize(true, "callback");
  if (!("redirectUri" in approval) || !approval.redirectUri) throw new Error("Expected callback");
  const code = new URL(approval.redirectUri).searchParams.get("code")!;
  const wrongKey = await importJWK(generateDeviceKey().privateKey, "ES256");
  const proof = await signDeviceProof(wrongKey, "https://cloud.example/auth/device/exchange", f.thumbprint, code, Date.now());
  await expect(f.service.client("exchange", { requestId: f.pending.requestId, code, verifier: f.verifier, redirectUri: f.redirectUri, proof })).rejects.toThrow("proof rejected");
  expect(f.store.nativeLogins.exchange(f.pending.requestId, code, f.verifier, f.redirectUri, Date.now() + 61_000)).toBeUndefined();
  const grant = f.store.nativeLogins.exchange(f.pending.requestId, code, f.verifier, f.redirectUri)!;
  f.store.revokeSession(f.session.token);
  expect(f.store.nativeLogins.complete(f.pending.requestId, grant.grant)).toBeUndefined();
  expect(f.store.devices(f.alice.id)).toEqual([]);
});

test.each(["https://evil.example/callback", "http://192.168.1.2:49152/callback", "http://localhost:49152/callback", "http://127.0.0.1:22/callback", "http://127.0.0.1:49152/other", "http://127.0.0.1:49152/callback?next=evil", "http://user@127.0.0.1:49152/callback"])("callback validation rejects %s", value => {
  expect(loopbackRedirectSchema.safeParse(value).success).toBe(false);
});
