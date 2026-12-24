import type { IncomingMessage, ServerResponse } from "node:http";
import { HttpError, requireSameOrigin, secureEqual } from "../protocol/HttpSecurity.js";
import { tokenHash } from "./CloudStore.js";

export { cookieValue, HttpError, requireSameOrigin, requireSecureUrl, secureEqual } from "../protocol/HttpSecurity.js";

export function json(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" });
  response.end(JSON.stringify(value));
}
export async function readJson(request: IncomingMessage, limit = 16_384): Promise<unknown> {
  if (request.headers["content-type"]?.split(";")[0] !== "application/json") throw new HttpError(415, "Expected JSON.");
  if (Number(request.headers["content-length"]) > limit) throw new HttpError(413, "Request too large.");
  const chunks: Buffer[] = []; let length = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.from(chunk as Uint8Array); length += bytes.length;
    if (length > limit) { request.resume(); throw new HttpError(413, "Request too large."); }
    chunks.push(bytes);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new HttpError(400, "Invalid JSON."); }
}
export const csrfToken = (session: string): string => tokenHash("agentbot-csrf:" + session);
export function requireCsrf(request: IncomingMessage, origin: string, session: string): void {
  requireSameOrigin(request, origin);
  if (!session || !secureEqual(String(request.headers["x-agentbot-csrf"] ?? ""), csrfToken(session))) throw new HttpError(403, "Invalid request token.");
}

export class RateLimiter {
  private readonly entries = new Map<string, { count: number; reset: number }>();
  consume(key: string, limit: number, period = 60_000, now = Date.now()): void {
    let entry = this.entries.get(key);
    if (!entry || entry.reset <= now) {
      if (this.entries.size >= 4096) for (const [id, value] of this.entries) if (value.reset <= now) this.entries.delete(id);
      if (this.entries.size >= 4096 && !entry) throw new HttpError(429, "Please try again later.", 1000);
      entry = { count: 0, reset: now + period }; this.entries.set(key, entry);
    }
    if (++entry.count > limit) throw new HttpError(429, "Please try again later.", Math.max(1000, entry.reset - now));
  }
}
