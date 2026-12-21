import { deviceChallengeSchema, deviceStatusResponseSchema, type DeviceAuthorizationStatus } from "../protocol/DeviceStatusProtocol.js";
import { requireSecureUrl } from "../cloud/HttpSecurity.js";
import { DeviceCredentialStore, signDeviceProof } from "./DeviceCredentialStore.js";
import { retryAfterMs } from '../protocol/RetryPolicy.js';

type Identity = Awaited<ReturnType<DeviceCredentialStore["load"]>>;
export interface DeviceVerificationOptions { development?: boolean; signal?: AbortSignal; timeoutMs?: number }
export type DeviceVerification = { status: DeviceAuthorizationStatus; valid: boolean }
  | { status: "unreachable" | "verification_failed"; valid: null; message: string; retryAfterMs?: number };
class VerificationHttpError extends Error { constructor(readonly status: number, readonly retryAfterMs: number) { super("Device status request failed."); } }

async function readResponse(response: Response): Promise<unknown> {
  if (!response.ok) { await response.body?.cancel(); throw new VerificationHttpError(response.status, retryAfterMs(response.headers.get('retry-after'))); }
  if (!response.headers.get("content-type")?.startsWith("application/json") || !response.body) {
    await response.body?.cancel(); throw new Error("Invalid device status response.");
  }
  const reader = response.body.getReader(), chunks: Uint8Array[] = []; let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      size += value.byteLength; if (size > 8192) throw new Error("Device status response too large.");
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } finally { await reader.cancel(); reader.releaseLock(); }
}

/** A status check never opens the relay or replaces an existing device connection. */
export async function verifyDeviceCredential(identity: Identity, options: DeviceVerificationOptions = {}): Promise<DeviceVerification> {
  const { credential, key } = identity;
  const signal = AbortSignal.any([options.signal ?? new AbortController().signal, AbortSignal.timeout(options.timeoutMs ?? 10_000)]);
  try {
    const origin = requireSecureUrl(credential.origin, options.development).origin;
    const request = async (route: string, body: unknown) => readResponse(await fetch(origin + "/auth/device/" + route, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), redirect: "error", signal,
    }));
    const { nonce } = deviceChallengeSchema.parse(await request("challenge", { publicKey: credential.publicKey }));
    const response = deviceStatusResponseSchema.parse(await request("status", {
      publicKey: credential.publicKey, deviceId: credential.deviceId, accountId: credential.accountId, profileId: credential.profileId, nonce,
      proof: await signDeviceProof(key, origin + "/auth/device/status", credential.deviceId, nonce),
    }));
    if (response.nonce !== nonce || response.deviceId !== credential.deviceId || response.accountId !== credential.accountId || response.profileId !== credential.profileId) {
      throw new Error("Device status response binding mismatch.");
    }
    return { status: response.status, valid: response.status === "valid" };
  } catch (error) {
    options.signal?.throwIfAborted();
    if (signal.aborted || error instanceof TypeError || (error instanceof VerificationHttpError && (error.status >= 500 || error.status === 429))) {
      return { status: "unreachable", valid: null, message: "Cannot verify with the server right now. Check connectivity, TLS trust and service availability; credentials were retained.",
        ...(error instanceof VerificationHttpError && error.retryAfterMs ? { retryAfterMs: error.retryAfterMs } : {}) };
    }
    return { status: "verification_failed", valid: null, message: "The server did not return a valid verification result. Check the server and system clock; credentials were retained." };
  }
}

export async function inspectDeviceRegistration(credentials: DeviceCredentialStore, options: DeviceVerificationOptions = {}) {
  if (!await credentials.exists()) return { paired: false, valid: false, status: "signed_out" as const, credentialPresent: false };
  let identity: Identity;
  try { identity = await credentials.load(); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { paired: false, valid: false, status: "signed_out" as const, credentialPresent: false };
    return { paired: null, valid: null, status: "credential_error" as const, credentialPresent: true,
      message: "Cannot read or unlock the local device credential. No credentials were removed." };
  }
  const result = await verifyDeviceCredential(identity, options), { credential } = identity;
  const credentialPresent = await credentials.exists();
  if (!await credentials.isCurrent(credential)) {
    return { paired: null, valid: null, status: "credential_changed" as const, credentialPresent,
      message: "The local credential changed during verification. Run device status again to check the new registration." };
  }
  return { paired: result.valid, ...result, credentialPresent,
    server: credential.origin, accountId: credential.accountId, deviceId: credential.deviceId, profileId: credential.profileId, name: credential.name };
}
