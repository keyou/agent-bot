import { setTimeout as delay } from "node:timers/promises";
import { randomBytes, createHash } from "node:crypto";
import { importJWK, calculateJwkThumbprint } from "jose";
import { z } from "zod";
import { DeviceCredentialStore, generateDeviceKey, signDeviceProof } from "./DeviceCredentialStore.js";
import { revokeDeviceRegistration } from "./DeviceLogout.js";
import { HttpError, requireSecureUrl } from "../protocol/HttpSecurity.js";
import { NativeLoginCallback } from "./NativeLoginCallback.js";
import { deviceChallenge, verifyDeviceCredential } from "./DeviceStatus.js";
import { PUBLIC_IDS_HEADER, publicIdFields, isDeviceCredentialInvalidated } from "../protocol/DeviceStatusProtocol.js";

const token = z.string().regex(/^[A-Za-z0-9_-]{43}$/u);
const intervalSchema = z.number().int().min(5).max(60);
const startedSchema = z.object({ requestId: token, deviceCode: token, expiresAt: z.number(), interval: intervalSchema, verificationUri: z.string().url() }).strict();
const accountSchema = z.object({ id: z.uuid(), name: z.string(), userNumber: publicIdFields.userNumber }).strict();
const registrationSchema = z.object({ id: z.uuid(), ...publicIdFields, accountId: z.uuid(), profileId: z.string() }).strict();
const grantSchema = z.object({ grant: token, expiresAt: z.number(), accountId: z.uuid(), account: accountSchema }).strict();
const pollSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("authorization_pending"), interval: intervalSchema }).strict(),
  z.object({ status: z.literal("slow_down"), interval: intervalSchema }).strict(),
  z.object({ status: z.literal("access_denied") }).strict(),
  z.object({ status: z.literal("expired_token") }).strict(),
  z.object({ status: z.literal("authorized"), device: registrationSchema, account: accountSchema }).strict(),
]);
export interface DeviceLoginResult {
  deviceId: string; accountId: string; accountName: string; warning?: string;
  deviceNumber?: string; userNumber?: string; profileNumber?: string;
}
export interface DeviceEnrollmentOptions {
  origin: string; profileId: string; name: string; credentials: DeviceCredentialStore; development?: boolean; signal?: AbortSignal;
  source?: "cli" | "workspace";
  onVerification(value: { url: string; requestId: string; thumbprint: string; expiresAt: number }): void | Promise<void>;
}
export async function enrollDevice(options: DeviceEnrollmentOptions): Promise<DeviceLoginResult> {
  const origin = requireSecureUrl(options.origin, options.development).origin;
  const previous = await options.credentials.exists() ? await options.credentials.loadForAccountCommand() : undefined;
  if (previous?.credential.version === 2) {
    const status = await verifyDeviceCredential({ credential: previous.credential, key: previous.key },
      { development: options.development, signal: options.signal });
    if (status.valid === null) throw new Error("Could not verify your current login. Run agentbot device status to diagnose it. Your login was preserved.");
    if (status.status === "account_disabled") throw new Error("This account is disabled. Run agentbot logout before signing in to another account.");
    if (!isDeviceCredentialInvalidated(status.status)) throw new Error("Already signed in. Run agentbot logout before changing accounts or servers.");
  }
  const keys = generateDeviceKey(), key = await importJWK(keys.privateKey, "ES256", { extractable: true });
  const thumbprint = await calculateJwkThumbprint(keys.publicKey);
  const state = randomBytes(32).toString("base64url"), verifier = randomBytes(32).toString("base64url");
  const lifetime = AbortSignal.any([options.signal ?? new AbortController().signal, AbortSignal.timeout(10 * 60_000)]);
  const stopPolling = new AbortController(), pollSignal = AbortSignal.any([lifetime, stopPolling.signal]);
  const request = async (route: string, body: unknown, signal = lifetime): Promise<unknown> => {
    const response = await fetch(origin + "/auth/device/" + route, { method: "POST", headers: { "content-type": "application/json", [PUBLIC_IDS_HEADER]: "1" },
      body: JSON.stringify(body), redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) });
    if (!response.ok) { await response.body?.cancel(); throw new HttpError(response.status, "Device login rejected (HTTP " + response.status + "). Restart login from the command line."); }
    const text = await response.text(); if (text.length > 16_384) throw new Error("Device login response too large.");
    return JSON.parse(text) as unknown;
  };
  const { nonce, server, serverNow } = await deviceChallenge(origin, keys.publicKey, AbortSignal.any([lifetime, AbortSignal.timeout(15_000)]), undefined, options.development);
  const proof = (route: string, nonce: string) => signDeviceProof(key, origin + "/auth/device/" + route, thumbprint, nonce, serverNow());
  let started: z.infer<typeof startedSchema> | undefined;
  let saving: Promise<DeviceLoginResult> | undefined, polling: Promise<DeviceLoginResult> | undefined, redirectUri = "";
  const persist = (device: z.infer<typeof registrationSchema>, account: z.infer<typeof accountSchema>): Promise<DeviceLoginResult> => {
    if (device.profileId !== options.profileId || device.accountId !== account.id) throw new Error("Device registration identity mismatch.");
    return saving ??= options.credentials.save({ origin, server, deviceId: device.id, accountId: device.accountId, profileId: device.profileId, name: options.name,
      publicKey: keys.publicKey as { kty: "EC"; crv: "P-256"; x: string; y: string } }, key, options.development, previous?.credential)
      .then(() => ({ deviceId: device.id, accountId: device.accountId, accountName: account.name,
        deviceNumber: device.deviceNumber, userNumber: device.userNumber, profileNumber: device.profileNumber }));
  };
  // A Workspace browser may be on another computer. Its loopback is not the AgentBot host.
  const callback = options.source === "workspace" ? undefined : new NativeLoginCallback({ origin, state, name: options.name, exchange: async code => {
    const grant = grantSchema.parse(await request("exchange", { requestId: started!.requestId, code, verifier, redirectUri,
      proof: await proof("exchange", code) }));
    if (grant.account.id !== grant.accountId) throw new Error("Account identity mismatch.");
    return { account: grant.account, complete: async () => {
      if (grant.expiresAt <= serverNow()) throw new Error("Device login confirmation expired.");
      const device = registrationSchema.parse(await request("complete", { requestId: started!.requestId, grant: grant.grant,
        proof: await proof("complete", grant.grant) }));
      return persist(device, grant.account);
    } };
  } });
  const cancelCallback = () => callback?.cancel(new Error("Device login cancelled or timed out."));
  lifetime.addEventListener("abort", cancelCallback, { once: true });
  let result: DeviceLoginResult;
  try {
    lifetime.throwIfAborted();
    if (callback) redirectUri = await callback.start();
    started = startedSchema.parse(await request("start", { publicKey: keys.publicKey, name: options.name, profileId: options.profileId,
      nonce, proof: await proof("start", nonce), callback: callback ? { redirectUri, state, codeChallenge: createHash("sha256").update(verifier).digest("base64url") } : undefined }));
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
    result = await (callback ? Promise.race([polling, callback.result]) : polling);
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
    callback?.cancel(new Error("Device login finished."));
    await Promise.allSettled(polling ? [polling] : []); await callback?.close();
  }
  // Only retire the old registration after the new login is durable. Never send the old identity to a new server.
  if (previous?.credential.version === 1) {
    if (previous.credential.origin !== origin) {
      return { ...result, warning: "The old login used another server. Check its device list and revoke the old registration if it is still active." };
    }
    try { await revokeDeviceRegistration(previous.credential, previous.key, options.development); }
    catch { return { ...result, warning: "Could not confirm removal of the old registration. Check the device list and revoke the old registration if it is still active." }; }
  }
  return result;
}
