import { z } from "zod";

export const RTC_CHANNEL = "agentbot-workspace-v1";
export const RTC_SETUP_TIMEOUT_MS = 15_000;
export const rtcDescriptionSchema = z.object({ type: z.enum(["offer", "answer"]), sdp: z.string().min(100).max(60_000) }).strict()
  .refine(value => {
    const media = value.sdp.split(/\r?\n/u).filter(line => line.startsWith("m="));
    return media.length === 1 && /^m=application \d+ UDP[/]DTLS[/]SCTP webrtc-datachannel$/u.test(media[0]!)
      && /^a=fingerprint:sha-256 (?:[A-Fa-f0-9]{2}:){31}[A-Fa-f0-9]{2}\r?$/mu.test(value.sdp);
  }, "A single DTLS-authenticated data channel is required.");
export const rtcIceServerSchema = z.object({
  urls: z.array(z.string().max(1024).regex(/^(?:stun|stuns|turn|turns):[^\s]+$/u)).min(1).max(8),
  username: z.string().max(200).optional(), credential: z.string().max(200).optional(),
}).strict();
export const rtcOfferSchema = z.object({ description: rtcDescriptionSchema,
  iceServers: z.array(rtcIceServerSchema).max(8), policy: z.enum(["all", "relay"]),
}).strict();
export type RtcIceServer = z.infer<typeof rtcIceServerSchema>;
export type RtcOffer = z.infer<typeof rtcOfferSchema>;
export interface ConnectionScope { accountId: string; profileId: string; sessionId: string; expiresAt: number }
