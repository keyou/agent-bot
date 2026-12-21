import { createHmac, randomUUID } from "node:crypto";
import { z } from "zod";
import type { RtcIceServer } from "../protocol/WebRtcProtocol.js";

export const iceConfigurationSchema = z.object({
  enabled: z.boolean().default(true), policy: z.enum(["all", "relay"]).default("all"),
  stunUrls: z.array(z.string().max(1024).regex(/^stuns?:[^\s]+$/u)).max(8).default([]),
  turn: z.object({urls: z.array(z.string().max(1024).regex(/^turns?:[^\s]+$/u)).min(1).max(8),
    secret: z.string().min(32).max(512).optional(), ttlSeconds: z.int().min(60).max(3600).default(600),
  }).strict().optional(),
}).strict();
export type IceConfiguration = z.infer<typeof iceConfigurationSchema>;
/** Coturn REST credentials are short lived; the shared signing secret never leaves the cloud. */
export function iceServers(configuration: IceConfiguration, expiresAt: number): RtcIceServer[] {
  const servers: RtcIceServer[] = [];
  if (configuration.stunUrls.length) servers.push({urls:configuration.stunUrls});
  if (configuration.turn) {
    const {turn} = configuration;
    if (!turn.secret) throw new Error("TURN requires a shared secret with at least 32 characters.");
    const expires = Math.min(Math.floor(expiresAt / 1000), Math.floor(Date.now() / 1000) + turn.ttlSeconds);
    const username = expires + ":" + randomUUID();
    servers.push({urls:turn.urls, username, credential:createHmac("sha1", turn.secret).update(username).digest("base64")});
  }
  return servers;
}
