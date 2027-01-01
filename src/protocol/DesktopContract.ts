import { z } from "zod";

export const desktopSecret = z.string().regex(/^[A-Za-z0-9_-]{43}$/u);
export const callbackAddress = z.string().max(80).refine(value => {
  try {
    const url = new URL(value);
    return Number(url.port) >= 1024 && value === "http://127.0.0.1:" + url.port + "/desktop/callback";
  } catch { return false; }
});
export const desktopAuthorization = z.object({
  client_id: z.literal("agentbot-desktop"), redirect_uri: callbackAddress,
  state: desktopSecret, code_challenge_method: z.literal("S256"), code_challenge: desktopSecret,
  device_request: desktopSecret.optional(),
}).strict();
export const desktopExchange = z.discriminatedUnion("grant_type", [
  z.object({ grant_type: z.literal("authorization_code"), code: desktopSecret, code_verifier: desktopSecret,
    redirect_uri: callbackAddress, client_id: z.literal("agentbot-desktop"), device_request: desktopSecret.optional() }).strict(),
  z.object({ grant_type: z.literal("refresh_token"), refresh_token: desktopSecret }).strict(),
]);
export const desktopTokens = z.object({
  access_token: desktopSecret, refresh_token: desktopSecret,
  expires_at: z.number().int().positive(), token_type: z.literal("Bearer"),
}).strict();
