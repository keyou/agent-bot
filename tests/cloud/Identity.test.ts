import { afterEach, expect, test } from "vitest";
import { importJWK } from "jose";
import { CloudStore } from "../../src/cloud/CloudStore.js";
import { validateDeviceKey, verifyDeviceProof } from "../../src/cloud/DeviceProof.js";
import { generateDeviceKey, signDeviceProof } from "../../src/connection/DeviceCredentialStore.js";
import { RateLimiter, requireSecureUrl } from "../../src/cloud/HttpSecurity.js";

const stores: CloudStore[] = [];
afterEach(() => { for (const store of stores.splice(0)) store.close(); });
function fixture() { const store = new CloudStore(":memory:"); stores.push(store); return store; }

test("OIDC subjects are isolated by issuer and sessions expire and revoke", () => {
  const store = fixture();
  const alice = store.account("https://idp-a.test", "123", "Alice");
  expect(store.account("https://idp-a.test", "123", "New name").id).toBe(alice.id);
  expect(store.account("https://idp-b.test", "123", "Alice").id).not.toBe(alice.id);
  const session = store.createSession(alice.id, 100);
  expect(store.session(session.token, 100)?.accountId).toBe(alice.id);
  expect(store.session(session.token, session.expiresAt)).toBeUndefined();
  store.revokeSession(session.token);
  expect(store.session(session.token, 100)).toBeUndefined();
});

test("authorization callbacks are browser-bound, expiring, and consumed once", () => {
  const store = fixture();
  store.beginLogin({ state: "state", binding: "browser", verifier: "verifier", nonce: "nonce", expiresAt: 200 });
  expect(store.consumeLogin("state", "attacker", 100)).toBeUndefined();
  expect(store.consumeLogin("state", "browser", 100)).toMatchObject({ verifier: "verifier", nonce: "nonce" });
  expect(store.consumeLogin("state", "browser", 100)).toBeUndefined();
  store.beginLogin({ state: "other", binding: "browser", verifier: "verifier", nonce: "nonce", expiresAt: 200 });
  expect(store.consumeLogin("other", "browser", 200)).toBeUndefined();
});

test("browser sessions expire after thirty idle days and only explicit activity renews them", () => {
  const store = fixture(), account = store.account("https://idp.test", "idle", "Idle user"), day = 86400_000;
  const created = store.createSession(account.id, 100);
  expect(created.expiresAt).toBe(100 + 30 * day);
  expect(store.session(created.token, 100 + 29 * day)?.expiresAt).toBe(created.expiresAt);
  const renewed = store.refreshSession(created.token, 100 + 29 * day)!;
  expect(renewed.expiresAt).toBe(100 + 59 * day);
  expect(store.session(created.token, created.expiresAt)).toBeDefined();
  expect(store.session(created.token, renewed.expiresAt)).toBeUndefined();
  expect(store.refreshSession(created.token, renewed.expiresAt)).toBeUndefined();
  store.prune(renewed.expiresAt);
  expect(store.refreshSession(created.token, 100)).toBeUndefined();
});

test("activity cannot restore revoked or disabled sessions or shorten an existing expiry", () => {
  const store = fixture(), account = store.account("https://idp.test", "revoked", "Revoked user");
  const created = store.createSession(account.id);
  const renewed = store.refreshSession(created.token, Date.now() + 1000)!;
  expect(store.refreshSession(created.token, Date.now())?.expiresAt).toBe(renewed.expiresAt);
  store.revokeSession(created.token);
  expect(store.refreshSession(created.token)).toBeUndefined();
  const disabled = store.createSession(account.id);
  store.accounts.setDisabled(account.id, true, "test");
  expect(store.refreshSession(disabled.token)).toBeUndefined();
  expect(store.refreshSession("invalid")).toBeUndefined();
});

test("pairing cannot change accounts, keys, or profiles after approval and is consumed once", async () => {
  const store = fixture();
  const alice = store.account("https://idp.test", "alice", "Alice"), bob = store.account("https://idp.test", "bob", "Bob");
  const key = await validateDeviceKey(generateDeviceKey().publicKey);
  const enrollment = { publicKey: JSON.stringify(key.key), thumbprint: key.thumbprint, profileId: "profile:a", name: "Laptop" };
  const pairing = store.createPairing(enrollment, 100);
  expect(store.consumePairing(pairing.deviceCode, 100)).toBeUndefined();
  expect(store.approvePairing(pairing.userCode, alice.id, "wrong-key", 100)).toBe(false);
  expect(store.approvePairing(pairing.userCode, alice.id, key.thumbprint, 100)).toBe(true);
  expect(store.approvePairing(pairing.userCode, bob.id, key.thumbprint, 100)).toBe(false);
  const device = store.consumePairing(pairing.deviceCode, 100)!;
  expect(device).toMatchObject({ accountId: alice.id, profileId: "profile:a", thumbprint: key.thumbprint });
  expect(store.consumePairing(pairing.deviceCode, 100)).toBeUndefined();
  expect(store.devices(bob.id)).toEqual([]);
  expect(store.revokeDevice(device.id, bob.id, 110)).toBe(false);
  expect(store.revokeDevice(device.id, alice.id, 110)).toBe(true);
  expect(store.device(device.id)?.revokedAt).toBe(110);
  expect(() => store.createPairing(enrollment, 120)).toThrow("already registered");
});

test("device proof binds the challenge, service, identity and private key", async () => {
  const generated = generateDeviceKey();
  const { key } = await validateDeviceKey(generated.publicKey);
  const signer = await importJWK(generated.privateKey, "ES256");
  const expected = { audience: "https://cloud.test/device", subject: "device-a", nonce: "one-time-challenge" };
  const proof = await signDeviceProof(signer, expected.audience, expected.subject, expected.nonce, Date.now());
  await expect(verifyDeviceProof(proof, key, expected)).resolves.toBeUndefined();
  for (const mismatch of [{ nonce: "other" }, { subject: "device-b" }, { audience: "https://other.test/device" }]) {
    await expect(verifyDeviceProof(proof, key, { ...expected, ...mismatch })).rejects.toThrow();
  }
  await expect(verifyDeviceProof(proof, generateDeviceKey().publicKey, expected)).rejects.toThrow();
  await expect(verifyDeviceProof(proof, key, expected, Date.now() + 120_000)).rejects.toThrow();
  await expect(validateDeviceKey(generated.privateKey)).rejects.toThrow();
});

test("insecure transport is restricted to explicit loopback development and limits fail closed", () => {
  expect(() => requireSecureUrl("http://127.0.0.1:1234")).toThrow();
  expect(requireSecureUrl("http://127.0.0.1:1234", true).port).toBe("1234");
  expect(() => requireSecureUrl("http://192.168.1.1", true)).toThrow();
  expect(() => requireSecureUrl("https://user:pass@cloud.test")).toThrow();
  const limits = new RateLimiter();
  limits.consume("approval", 2, 1000, 0); limits.consume("approval", 2, 1000, 0);
  expect(() => limits.consume("approval", 2, 1000, 0)).toThrow();
  expect(() => limits.consume("approval", 2, 1000, 1000)).not.toThrow();
});
