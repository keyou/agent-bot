import type { IncomingMessage } from "node:http";
import { timingSafeEqual } from "node:crypto";

export class HttpError extends Error {
  constructor(readonly status: number, message: string, readonly retryAfterMs?: number) { super(message); }
}

export function cookieValue(request: IncomingMessage, name: string): string {
  const matches = request.headers.cookie?.split(/;\s*/u).filter(part => part.startsWith(name + "=")) ?? [];
  return matches.length === 1 ? matches[0]!.slice(name.length + 1) : "";
}
export function secureEqual(left: string, right: string): boolean {
  const a = Buffer.from(left), b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function requireSameOrigin(request: IncomingMessage, origin: string): void {
  if (request.headers.origin !== origin || (request.headers["sec-fetch-site"] && request.headers["sec-fetch-site"] !== "same-origin")) {
    throw new HttpError(403, "Untrusted request origin.");
  }
}

export function requireSecureUrl(value: string, development = false): URL {
  const url = new URL(value);
  if (url.username || url.password || url.hash || url.search) throw new Error("Invalid service URL.");
  if (url.protocol !== "https:" && !(development && url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) {
    throw new Error("HTTPS is required outside isolated loopback development.");
  }
  return url;
}
