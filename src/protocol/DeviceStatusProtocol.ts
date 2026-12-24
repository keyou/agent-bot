import { z } from "zod";

export const devicePublicKeySchema = z.object({ kty: z.literal("EC"), crv: z.literal("P-256"),
  x: z.string().regex(/^[A-Za-z0-9_-]{43}$/u), y: z.string().regex(/^[A-Za-z0-9_-]{43}$/u) }).strict();

export const deviceChallengeSchema = z.object({ nonce: z.string().regex(/^[A-Za-z0-9_-]{43}$/u) }).strict();
const identity = { deviceId: z.uuid(), accountId: z.uuid(), profileId: z.string().min(1).max(200) };
export const deviceStatusRequestSchema = z.object({ ...identity, ...deviceChallengeSchema.shape,
  publicKey: devicePublicKeySchema, proof: z.string().min(1).max(4096) }).strict();
export const deviceAuthorizationStatusSchema = z.enum([
  "valid", "revoked", "not_registered", "credential_mismatch", "account_disabled",
]);
export const deviceStatusResponseSchema = z.object({ ...identity, ...deviceChallengeSchema.shape,
  status: deviceAuthorizationStatusSchema }).strict();
export const DEVICE_PROFILE_HEADER = "x-agentbot-device-profile";
export const deviceDisplayProfile = z.object({
  name: z.string().min(1).max(512),
  avatar: z.string().max(512_000).regex(/^[A-Za-z0-9+/]+={0,2}$/u).optional(),
}).strict();
export const deviceStatusWithProfileSchema = deviceStatusResponseSchema.extend({ account: deviceDisplayProfile.optional().catch(undefined) });
export type DeviceDisplayProfile = z.infer<typeof deviceDisplayProfile>;
export type DeviceAuthorizationStatus = z.infer<typeof deviceAuthorizationStatusSchema>;
export function isDeviceCredentialInvalidated(status: string): boolean {
  return status === "revoked" || status === "not_registered" || status === "credential_mismatch";
}
