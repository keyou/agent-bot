import type { importJWK } from "jose";
import { z } from "zod";
import { deviceChallenge, resolveDeviceServer } from "./DeviceStatus.js";
import { signDeviceProof, type DeviceCredential } from "./DeviceCredentialStore.js";

export async function revokeDeviceRegistration(credential: DeviceCredential, key: Awaited<ReturnType<typeof importJWK>>, development = false): Promise<void> {
  const { origin, verification } = await resolveDeviceServer({ credential, key }, { development });
  if (verification.valid === null) throw new Error("Could not verify the server. Device credentials were retained.");
  const { deviceId, publicKey } = credential;
  const request = async (route: string, body: unknown): Promise<unknown> => {
    const response = await fetch(origin + "/auth/device/" + route, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error("Device revocation failed (HTTP " + response.status + "). Credentials were retained; retry logout or revoke the device in the browser.");
    return response.json();
  };
  const { nonce } = await deviceChallenge(origin, publicKey, AbortSignal.timeout(15_000), credential.server, development);
  const proof = await signDeviceProof(key, origin + "/auth/device/revoke", deviceId, nonce);
  z.object({ revoked: z.literal(true) }).parse(await request("revoke", { deviceId, nonce, proof }));
}
