import { PUBLIC_IDS_HEADER, DEVICE_PROFILE_HEADER, deviceChallengeSchema, deviceStatusWithProfileSchema,
  type DeviceAuthorizationStatus, type DeviceDisplayProfile } from "../protocol/DeviceStatusProtocol.js";
import { requireSecureUrl } from "../protocol/HttpSecurity.js";
import { DeviceCredentialStore, LegacyDeviceCredentialError, signDeviceProof, type DeviceCredential } from "./DeviceCredentialStore.js";
import { cloudServerOrigin } from "../config/connection.js";
import { retryAfterMs } from '../protocol/RetryPolicy.js';
import { CLOUD_TIME_HEADER, clientNonce, serverProofSchema, verifyCloud, type CloudIdentity } from "../protocol/CloudIdentity.js";
import type { JWK } from "jose";

type Identity = Awaited<ReturnType<DeviceCredentialStore["load"]>>;
type StoredIdentity = Awaited<ReturnType<DeviceCredentialStore["loadForAccountCommand"]>>;
export interface DeviceVerificationOptions { development?: boolean; signal?: AbortSignal; timeoutMs?: number; includeProfile?: boolean }
export type DeviceVerification = { status: DeviceAuthorizationStatus; valid: boolean }
  | { status: "unreachable" | "verification_failed"; valid: null; message: string; retryAfterMs?: number };
export class VerificationHttpError extends Error { constructor(readonly status: number, readonly retryAfterMs: number) { super("Device status request failed."); } }

async function readResponse(response: Response, limit = 8192): Promise<unknown> {
  if (!response.ok) { await response.body?.cancel(); throw new VerificationHttpError(response.status, retryAfterMs(response.headers.get('retry-after'))); }
  if (!response.headers.get("content-type")?.startsWith("application/json") || !response.body) {
    await response.body?.cancel(); throw new Error("Invalid device status response.");
  }
  const reader = response.body.getReader(), chunks: Uint8Array[] = []; let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      size += value.byteLength; if (size > limit) throw new Error("Device status response too large.");
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } finally { await reader.cancel(); reader.releaseLock(); }
}

const challengeSchema = deviceChallengeSchema.extend({ server: serverProofSchema });
export async function deviceChallenge(origin: string, publicKey: JWK, signal: AbortSignal, pinned?: CloudIdentity, development = false) {
  const audience = origin + "/auth/device/challenge", random = clientNonce();
  const response = await fetch(audience, {
    method: "POST", headers: { "content-type": "application/json", [CLOUD_TIME_HEADER]: "1" },
    body: JSON.stringify({ publicKey, clientNonce: random }), redirect: "error", signal,
  });
  const receivedAt = performance.now();
  const { nonce, server } = challengeSchema.parse(await readResponse(response, 65536));
  const identity = verifyCloud(server, { audience, clientNonce: random, nonce }, pinned, development);
  // Older servers only provide the HTTPS Date header. Keep this clock local to this challenge and its follow-up requests.
  const serverTime = server.serverTime ?? Date.parse(response.headers.get("date") ?? "");
  if (!Number.isFinite(serverTime)) throw new Error("Missing device challenge server time.");
  return { nonce, server: identity, serverNow: () => serverTime + (performance.now() - receivedAt) };
}

type Resolution = { origin: string; server?: CloudIdentity; serverNow?: () => number; verification: DeviceVerification;
  account?: DeviceDisplayProfile; deviceNumber?: string; userNumber?: string; profileNumber?: string };
async function checkAddress(identity: StoredIdentity, origin: string, options: DeviceVerificationOptions): Promise<Resolution> {
  const { credential, key } = identity;
  const signal = AbortSignal.any([options.signal ?? new AbortController().signal, AbortSignal.timeout(options.timeoutMs ?? 10_000)]);
  try {
    if (requireSecureUrl(origin, options.development).origin !== origin) throw new Error("Invalid device server address.");
    const pinned = credential.version === 2 ? credential.server : undefined;
    const { nonce, server, serverNow } = await deviceChallenge(origin, credential.publicKey, signal, pinned, options.development);
    const audience = origin + "/auth/device/status";
    const headers: Record<string, string> = { "content-type": "application/json", [PUBLIC_IDS_HEADER]: "1" };
    if (options.includeProfile) headers[DEVICE_PROFILE_HEADER] = "1";
    const body = JSON.stringify({
      publicKey: credential.publicKey, deviceId: credential.deviceId, accountId: credential.accountId, profileId: credential.profileId, nonce,
      proof: await signDeviceProof(key, audience, credential.deviceId, nonce, serverNow()),
    });
    const raw = await readResponse(await fetch(audience, { method: "POST", headers, body, redirect: "error", signal }), options.includeProfile ? 524288 : 8192);
    const response = deviceStatusWithProfileSchema.parse(raw);
    if (response.nonce !== nonce || response.deviceId !== credential.deviceId || response.accountId !== credential.accountId || response.profileId !== credential.profileId) {
      throw new Error("Device status response binding mismatch.");
    }
    const account = options.includeProfile && response.status === "valid" ? response.account : undefined;
    const { deviceNumber, userNumber, profileNumber } = response;
    return { origin, server, serverNow, account, deviceNumber, userNumber, profileNumber,
      verification: { status: response.status, valid: response.status === "valid" } };
  } catch (error) {
    options.signal?.throwIfAborted();
    if (signal.aborted || error instanceof TypeError || (error instanceof VerificationHttpError && (error.status >= 500 || error.status === 429))) {
      return { origin, verification: { status: "unreachable", valid: null, message: "Cannot verify with the server right now. Check connectivity, TLS trust and service availability; credentials were retained.",
        ...(error instanceof VerificationHttpError && error.retryAfterMs ? { retryAfterMs: error.retryAfterMs } : {}) } };
    }
    return { origin, verification: { status: "verification_failed", valid: null, message: "The server did not return a valid verification result. Check the server identity and system clock; credentials were retained." } };
  }
}

export function deviceServiceOrigin(credential: DeviceCredential, options: { server?: string; development?: boolean },
  server = credential.server): string {
  const { origins } = server;
  if (!credential.serviceOrigin) {
    // Recover pre-split logins only from addresses approved by this deployment.
    const configured = cloudServerOrigin(options.server, options.development);
    if (origins.includes(configured)) return configured;
  }
  const selected = credential.serviceOrigin ?? credential.origin;
  // If a deployment retired an address, use its signed primary, not the endpoint that answered first.
  return origins.includes(selected) ? selected : origins[0]!;
}

export async function resolveDeviceServer(identity: StoredIdentity, options: DeviceVerificationOptions = {}, preferred?: string): Promise<Resolution> {
  // A legacy key can only be retired at the exact origin that registered it.
  if (identity.credential.version === 1) return checkAddress(identity, identity.credential.origin, options);
  const { origin, server } = identity.credential;
  const addresses = new Set([origin, ...server.origins]);
  const first = preferred && addresses.has(preferred) ? preferred : origin;
  let result = await checkAddress(identity, first, options);
  addresses.delete(first);
  for (const candidate of addresses) {
    // A definitive authorization result or a requested cooldown applies to the entire deployment.
    if (result.verification.valid !== null || result.verification.retryAfterMs) break;
    result = await checkAddress(identity, candidate, options);
  }
  return result;
}

/** A status check never opens the relay or replaces an existing device connection. */
export async function verifyDeviceCredential(identity: Identity, options: DeviceVerificationOptions = {}): Promise<DeviceVerification> {
  return (await resolveDeviceServer(identity, options)).verification;
}

export async function changeDeviceServer(credentials: DeviceCredentialStore, address: string, options: DeviceVerificationOptions = {}) {
  const identity = await credentials.load();
  const origin = requireSecureUrl(address, options.development);
  if (origin.pathname !== "/" || origin.protocol !== new URL(identity.credential.origin).protocol) throw new Error("Expected a server origin using the original protocol.");
  const result = await checkAddress(identity, origin.origin, options);
  if (!result.verification.valid || !result.server) throw new Error("Could not verify the same server and device registration. Original settings retained.");
  await credentials.rememberServer(identity.credential, result.origin, result.server, result.origin);
}

export async function inspectDeviceRegistration(credentials: DeviceCredentialStore, options: DeviceVerificationOptions & { server?: string } = {}) {
  if (!await credentials.exists()) return { paired: false, valid: false, status: "signed_out" as const, credentialPresent: false };
  let identity: Identity;
  try { identity = await credentials.load(); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { paired: false, valid: false, status: "signed_out" as const, credentialPresent: false };
    if (error instanceof LegacyDeviceCredentialError) return { paired: null, valid: null, status: "login_required" as const, credentialPresent: true, message: error.message };
    return { paired: null, valid: null, status: "credential_error" as const, credentialPresent: true,
      message: "Cannot read or unlock the local device credential. No credentials were removed." };
  }
  const { verification: result, server, deviceNumber, userNumber, profileNumber } = await resolveDeviceServer(identity, options), { credential } = identity;
  const credentialPresent = await credentials.exists();
  if (!await credentials.isCurrent(credential)) {
    return { paired: null, valid: null, status: "credential_changed" as const, credentialPresent,
      message: "The local credential changed during verification. Run device status again to check the new registration." };
  }
  return { paired: result.valid, ...result, credentialPresent, deviceNumber, userNumber, profileNumber,
    server: deviceServiceOrigin(credential, options, server), accountId: credential.accountId, deviceId: credential.deviceId, profileId: credential.profileId, name: credential.name };
}
