import { z } from "zod";
import { requireSecureUrl } from "../protocol/HttpSecurity.js";

export const DEFAULT_CLOUD_SERVER = "https://agentkaka.com";

export function cloudServerOrigin(server?: string, development = false): string {
  const url = requireSecureUrl(server?.trim() || DEFAULT_CLOUD_SERVER, development);
  if (url.pathname !== "/" || url.href !== url.origin + "/" || url.hostname.includes("*")) {
    throw new Error("Expected a cloud server origin without a path or query.");
  }
  return url.origin;
}

export const connectionSchema = z.object({
  enabled: z.boolean().default(true),
  development: z.boolean().default(false),
  server: z.string().trim().nullish().transform(value => value || undefined),
}).superRefine((value, context) => {
  try { cloudServerOrigin(value.server, value.development); }
  catch { context.addIssue({ code: "custom", path: ["server"], message: "Expected an HTTPS origin, e.g. https://agentkaka.com." }); }
});
