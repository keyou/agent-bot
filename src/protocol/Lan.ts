import { z } from "zod";
import { createHash, type X509Certificate } from "node:crypto";
import { isIPv4 } from "node:net";

export const privateAddress = (ip: string) =>
  isIPv4(ip) && /^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(ip);
export const lanOptions = z
  .object({
    host: z.string().refine(privateAddress),
    port: z.number().int().min(0).max(65535),
    hostname: z
      .string()
      .regex(/^[a-z0-9][a-z0-9.-]{0,252}$/i)
      .optional(),
    cert: z.string().min(1).optional(),
    key: z.string().min(1).optional(),
  })
  .strict()
  .refine((v) => !!v.cert === !!v.key && (!v.hostname || !!v.cert));
export const lanCommand = z.discriminatedUnion("op", [
  z.object({ op: z.literal("enable"), options: lanOptions }).strict(),
  z.object({ op: z.enum(["status", "disable", "invite"]) }).strict(),
  z.object({ op: z.enum(["approve", "revoke"]), id: z.uuid() }).strict(),
]);
export type LanOptions = z.infer<typeof lanOptions>;
// A managed CA signs certificates for precisely one Host and Profile.
export function lanIssuerName(hostId: string, profileId: string) {
  return (
    "AgentBot LAN " +
    createHash("sha256")
      .update(JSON.stringify([hostId, profileId]))
      .digest("base64url")
  );
}
export function lanAuthorityPin(ca: X509Certificate) {
  return createHash("sha256")
    .update(ca.publicKey.export({ type: "spki", format: "der" }))
    .digest("hex")
    .toUpperCase()
    .match(/../g)!
    .join(":");
}
export const lanInvitation = z
  .object({
    version: z.literal(2),
    origin: z.url().refine((input) => {
      const u = new URL(input);
      return (
        u.protocol === "https:" &&
        u.origin === input &&
        (privateAddress(u.hostname) || /^[a-z0-9][a-z0-9.-]+$/i.test(u.hostname))
      );
    }),
    hostId: z.uuid(),
    profileId: z.string().min(1).max(160),
    expires: z.number().int().positive(),
    secret: z.string().regex(/^[\w-]{16}$/),
    cert: z.string().max(4096).optional(),
    fingerprint: z.string().regex(/^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/),
  })
  .strict();
export type LanInvitation = z.infer<typeof lanInvitation>;
export const invitationPrefix = "agentbot-pair://join#";
export function encodeInvitation(data: LanInvitation) {
  return invitationPrefix + Buffer.from(JSON.stringify(lanInvitation.parse(data))).toString("base64url");
}
export function decodeInvitation(text: string) {
  if (!text.startsWith(invitationPrefix) || text.length > 8192) throw Error("请使用电脑显示的配对链接");
  const data = lanInvitation.parse(
    JSON.parse(Buffer.from(text.slice(invitationPrefix.length), "base64url").toString()),
  );
  if (data.expires <= Date.now()) throw Error("配对邀请已过期");
  return data;
}
