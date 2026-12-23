import { calculateJwkThumbprint, importJWK, jwtVerify, type JWK } from "jose";
import { z } from "zod";

const proofLifetimeSeconds = 60;
const clockToleranceSeconds = 15;
// A proof can arrive early and remain valid through the expiry tolerance.
export const DEVICE_PROOF_REPLAY_TTL_MS = (proofLifetimeSeconds + 2 * clockToleranceSeconds) * 1000;

export const devicePublicKeySchema = z.object({ kty: z.literal("EC"), crv: z.literal("P-256"),
  x: z.string().regex(/^[A-Za-z0-9_-]{43}$/u), y: z.string().regex(/^[A-Za-z0-9_-]{43}$/u) }).strict();
export async function validateDeviceKey(value: unknown): Promise<{ key: JWK; thumbprint: string }> {
  const key = devicePublicKeySchema.parse(value);
  await importJWK(key, "ES256");
  return { key, thumbprint: await calculateJwkThumbprint(key) };
}
export async function verifyDeviceProof(proof: string, key: JWK, expected: { audience: string; nonce: string; subject: string }, now = Date.now()): Promise<void> {
  if (proof.length > 4096) throw new Error("Invalid device proof.");
  const { payload, protectedHeader } = await jwtVerify(proof, await importJWK(key, "ES256"), {
    algorithms: ["ES256"], audience: expected.audience, subject: expected.subject, currentDate: new Date(now),
    maxTokenAge: proofLifetimeSeconds, clockTolerance: clockToleranceSeconds, requiredClaims: ["iat", "exp", "jti", "nonce"],
  });
  if (protectedHeader.typ !== "agentbot-device-proof+jwt" || payload.nonce !== expected.nonce
    || typeof payload.jti !== "string" || !/^[A-Za-z0-9_-]{20,128}$/u.test(payload.jti)
    || typeof payload.iat !== "number" || typeof payload.exp !== "number" || payload.exp - payload.iat > proofLifetimeSeconds) {
    throw new Error("Invalid device proof binding.");
  }
}
