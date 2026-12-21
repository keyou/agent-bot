import type { JWK, importJWK } from "jose";
import { z } from "zod";
import { requireSecureUrl } from "../cloud/HttpSecurity.js";
import { signDeviceProof } from "./DeviceCredentialStore.js";

export async function revokeDeviceRegistration(originValue: string, deviceId: string, publicKey: JWK, key: Awaited<ReturnType<typeof importJWK>>, development = false): Promise<void> {
  const origin = requireSecureUrl(originValue, development).origin;
  const request = async (route: string, body: unknown): Promise<unknown> => {
    const response = await fetch(origin + "/auth/device/" + route, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error("Device revocation failed (HTTP " + response.status + "). Credentials were retained; retry logout or revoke the device in the browser.");
    return response.json();
  };
  const { nonce } = z.object({ nonce: z.string().regex(/^[A-Za-z0-9_-]{43}$/u) }).parse(await request("challenge", { publicKey }));
  const proof = await signDeviceProof(key, origin + "/auth/device/revoke", deviceId, nonce);
  z.object({ revoked: z.literal(true) }).parse(await request("revoke", { deviceId, nonce, proof }));
}
