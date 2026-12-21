import { createPublicKey, randomBytes, sign, verify, type KeyObject } from "node:crypto";
import { z } from "zod";
import { requireSecureUrl } from "../cloud/HttpSecurity.js";

export const CLOUD_CHALLENGE_HEADER = "x-agentbot-client-nonce";
export const clientNonce = () => randomBytes(32).toString("base64url");
export const clientNonceSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/u);
export const cloudIdentitySchema = z.object({
  key: z.string().regex(/^[A-Za-z0-9_-]{59}$/u),
  origins: z.array(z.string().url()).min(1),
}).strict();
export type CloudIdentity = z.infer<typeof cloudIdentitySchema>;
export const serverProofSchema = cloudIdentitySchema.extend({ signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/u) });
type Challenge = { audience: string; clientNonce: string; nonce: string };

function message({ audience, clientNonce, nonce }: Challenge, origins: string[]) {
  return Buffer.from(JSON.stringify(["agentbot-cloud-v1", audience, clientNonce, nonce, origins]));
}

export function cloudSigner(privateKey: KeyObject, origins: string[]) {
  const key = createPublicKey(privateKey).export({ type: "spki", format: "der" }).toString("base64url");
  return (challenge: Challenge) => ({
    key, origins, signature: sign(null, message(challenge, origins), privateKey).toString("base64url"),
  });
}

// First contact uses the user-selected HTTPS origin. All later addresses must prove the same identity.
export function verifyCloud(proof: z.infer<typeof serverProofSchema>, challenge: Challenge,
  pinned?: CloudIdentity, development = false): CloudIdentity {
  if (pinned && pinned.key !== proof.key) throw new Error("Cloud identity changed.");
  const key = createPublicKey({ key: Buffer.from(proof.key, "base64url"), type: "spki", format: "der" });
  if (key.asymmetricKeyType !== "ed25519" || !verify(null, message(challenge, proof.origins), key, Buffer.from(proof.signature, "base64url"))) {
    throw new Error("Invalid cloud proof.");
  }
  const current = new URL(challenge.audience);
  if (!proof.origins.includes(current.origin) || proof.origins.some(value => {
    const url = requireSecureUrl(value, development);
    return url.origin !== value || url.protocol !== current.protocol || url.hostname.includes("*");
  })) throw new Error("Invalid cloud address list.");
  return { key: proof.key, origins: proof.origins };
}
