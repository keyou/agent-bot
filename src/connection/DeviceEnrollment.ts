import { setTimeout as delay } from "node:timers/promises";
import { randomBytes, createHash } from "node:crypto";
import { importJWK, calculateJwkThumbprint } from "jose";
import { z } from "zod";
import { DeviceCredentialStore, generateDeviceKey, signDeviceProof, type DeviceCredential } from "./DeviceCredentialStore.js";
import { HttpError, requireSecureUrl } from "../cloud/HttpSecurity.js";
import { NativeLoginCallback } from "./NativeLoginCallback.js";
import { deviceChallenge, verifyDeviceCredential } from "./DeviceStatus.js";
import { isDeviceCredentialInvalidated } from "../protocol/DeviceStatusProtocol.js";

const token = z.string().regex(/^[A-Za-z0-9_-]{43}$/u);
const intervalSchema = z.number().int().min(5).max(60);
const startedSchema = z.object({ requestId: token, deviceCode: token, expiresAt: z.number(), interval: intervalSchema, verificationUri: z.string().url() }).strict();
const accountSchema = z.object({ id: z.uuid(), name: z.string() }).strict();
const registrationSchema = z.object({ id: z.uuid(), accountId: z.uuid(), profileId: z.string() }).strict();
const grantSchema = z.object({ grant: token, expiresAt: z.number(), accountId: z.uuid(), account: accountSchema }).strict();
const pollSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("authorization_pending"), interval: intervalSchema }).strict(),
  z.object({ status: z.literal("slow_down"), interval: intervalSchema }).strict(),
  z.object({ status: z.literal("access_denied") }).strict(),
  z.object({ status: z.literal("expired_token") }).strict(),
  z.object({ status: z.literal("authorized"), device: registrationSchema, account: accountSchema }).strict(),
]);
export interface DeviceLoginResult { deviceId: string; accountId: string; accountName: string }
export interface DeviceEnrollmentOptions {
  origin: string; profileId: string; name: string; credentials: DeviceCredentialStore; development?: boolean; signal?: AbortSignal;
  onVerification(value: { url: string; requestId: string; thumbprint: string; expiresAt: number }): void | Promise<void>;
}
export async function enrollDevice(options: DeviceEnrollmentOptions): Promise<DeviceLoginResult> {
  const origin = requireSecureUrl(options.origin, options.development).origin;
  let previous: DeviceCredential | undefined;
  if (await options.credentials.exists()) {
    const identity = await options.credentials.load();
    const status = await verifyDeviceCredential(identity, { development: options.development, signal: options.signal });
    if (status.valid === null) throw new Error("Existing device authorization could not be verified. Use device status to diagnose it, or device unlink to explicitly remove the local credential.");
    if (!isDeviceCredentialInvalidated(status.status)) throw new Error("This Profile still has a device registration. Use device status to inspect it or logout before changing accounts.");
    previous = identity.credential;
  }
  const keys = generateDeviceKey(), key = await importJWK(keys.privateKey, "ES256", { extractable: true });
  const thumbprint = await calculateJwkThumbprint(keys.publicKey);
  const state = randomBytes(32).toString("base64url"), verifier = randomBytes(32).toString("base64url");
  const lifetime = AbortSignal.any([options.signal ?? new AbortController().signal, AbortSignal.timeout(10 * 60_000)]);
  const stopPolling = new AbortController(), pollSignal = AbortSignal.any([lifetime, stopPolling.signal]);
  const request = async (route: string, body: unknown, signal = lifetime): Promise<unknown> => {
    const response = await fetch(origin + "/auth/device/" + route, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(body), redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) });
    if (!response.ok) { await response.body?.cancel(); throw new HttpError(response.status, "Device login rejected (HTTP " + response.status + "). Restart login from the command line."); }
    const text = await response.text(); if (text.length > 16_384) throw new Error("Device login response too large.");
    return JSON.parse(text) as unknown;
  };
  const proof = (route: string, nonce: string) => signDeviceProof(key, origin + "/auth/device/" + route, thumbprint, nonce);
  const { nonce, server } = await deviceChallenge(origin, keys.publicKey, AbortSignal.any([lifetime, AbortSignal.timeout(15_000)]), undefined, options.development);
  let started: z.infer<typeof startedSchema> | undefined;
  let saving: Promise<DeviceLoginResult> | undefined, polling: Promise<DeviceLoginResult> | undefined, redirectUri = "";
  const persist = (device: z.infer<typeof registrationSchema>, account: z.infer<typeof accountSchema>): Promise<DeviceLoginResult> => {
    if (device.profileId !== options.profileId || device.accountId !== account.id) throw new Error("Device registration identity mismatch.");
    return saving ??= options.credentials.save({ origin, server, deviceId: device.id, accountId: device.accountId, profileId: device.profileId, name: options.name,
      publicKey: keys.publicKey as { kty: "EC"; crv: "P-256"; x: string; y: string } }, key, options.development, previous)
      .then(() => ({ deviceId: device.id, accountId: device.accountId, accountName: account.name }));
  };
  const callback = new NativeLoginCallback({ origin, state, name: options.name, exchange: async code => {
    const grant = grantSchema.parse(await request("exchange", { requestId: started!.requestId, code, verifier, redirectUri,
      proof: await proof("exchange", code) }));
    if (grant.account.id !== grant.accountId) throw new Error("Account identity mismatch.");
    return { account: grant.account, complete: async () => {
      if (grant.expiresAt <= Date.now()) throw new Error("Device login confirmation expired.");
      const device = registrationSchema.parse(await request("complete", { requestId: started!.requestId, grant: grant.grant,
        proof: await proof("complete", grant.grant) }));
      return persist(device, grant.account);
    } };
  } });
  const cancelCallback = () => callback.cancel(new Error("Device login cancelled or timed out."));
  lifetime.addEventListener("abort", cancelCallback, { once: true });
  try {
    lifetime.throwIfAborted();
    redirectUri = await callback.start();
    started = startedSchema.parse(await request("start", { publicKey: keys.publicKey, name: options.name, profileId: options.profileId,
      nonce, proof: await proof("start", nonce), callback: { redirectUri, state, codeChallenge: createHash("sha256").update(verifier).digest("base64url") } }));
    const verification = new URL(started.verificationUri);
    if (verification.origin !== origin || verification.pathname !== "/" || verification.searchParams.get("login") !== started.requestId) throw new Error("Invalid login URL.");
    await options.onVerification({ url: verification.href, requestId: started.requestId, thumbprint, expiresAt: started.expiresAt });
    const login = started;
    polling = (async () => {
      let interval = login.interval;
      for (;;) {
        await delay(interval * 1000, undefined, { signal: pollSignal });
        let result: z.infer<typeof pollSchema>;
        try {
          result = pollSchema.parse(await request("poll", { requestId: login.requestId, deviceCode: login.deviceCode,
            proof: await proof("poll", login.deviceCode) }, pollSignal));
        } catch (error) {
          pollSignal.throwIfAborted();
          if ((error instanceof HttpError && (error.status === 429 || error.status >= 500)) || error instanceof TypeError
            || (error instanceof Error && error.name === "TimeoutError")) { interval = Math.min(interval * 2, 60); continue; }
          throw error;
        }
        if (result.status === "authorization_pending" || result.status === "slow_down") { interval = result.interval; continue; }
        if (result.status === "access_denied") throw new Error("Device login was declined, cancelled, or its approving session expired.");
        if (result.status === "expired_token") throw new Error("Device login expired. Start login again for a new authorization link.");
        const { device, account } = result;
        return persist(device, account);
      }
    })();
    return await Promise.race([polling, callback.result]);
  } catch (error) {
    if (started) {
      try {
        await request("cancel", { requestId: started.requestId, deviceCode: started.deviceCode,
          proof: await proof("cancel", started.deviceCode) }, AbortSignal.timeout(5000));
      } catch {
        throw new Error("Login did not finish and the server could not confirm cancellation. Check your cloud device list and revoke any unfinished registration before retrying.", { cause: error });
      }
    }
    throw error;
  } finally {
    stopPolling.abort(); lifetime.removeEventListener("abort", cancelCallback);
    callback.cancel(new Error("Device login finished."));
    await Promise.allSettled(polling ? [polling] : []); await callback.close();
  }
}
