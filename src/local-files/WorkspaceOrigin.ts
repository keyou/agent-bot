import type { IncomingMessage } from "node:http";
import { isIP } from "node:net";
import { IpAllowList, LOOPBACK_NETWORKS } from "../utils/IpAllowList.js";

const loopback = new IpAllowList(LOOPBACK_NETWORKS);

export function isLoopbackHost(host: string): boolean {
  return host === "localhost" || loopback.includes(ipAddress(host.replace(/^\[|\]$/gu, "")) ?? "");
}

// These ranges describe clients, not the address advertised by the listener.
export function allowsRemoteWorkspaceClients(ranges: readonly string[]): boolean {
  return ranges.some(range => {
    const [address = "", prefix] = range.split("/");
    return !isLoopbackHost(address) || (prefix !== undefined && Number(prefix) < (isIP(address) === 4 ? 8 : 128));
  });
}

export function ipAddress(address: string | undefined): string | undefined {
  const ip = address?.split("%")[0] ?? "";
  const family = isIP(ip);
  if (!family) return;
  const normalized = family === 6 ? new URL(`http://[${ip}]`).hostname.slice(1, -1) : ip;
  const mapped = /^::ffff:([\da-f]{1,4}):([\da-f]{1,4})$/u.exec(normalized);
  if (!mapped) return normalized;
  const high = parseInt(mapped[1]!, 16), low = parseInt(mapped[2]!, 16);
  return [high >>> 8, high & 255, low >>> 8, low & 255].join(".");
}

export function isDirectWorkspaceRequest(request: IncomingMessage, allowFrom: IpAllowList = loopback): boolean {
  if (request.headers["x-agentbot-relay-authorization"] !== undefined) return false;
  const peer = ipAddress(request.socket.remoteAddress);
  if (!peer || !allowFrom.includes(peer)) return false;
  const origin = directWorkspaceOrigin(request);
  if (!origin || (request.headers.origin && request.headers.origin !== origin)) return false;
  const site = request.headers["sec-fetch-site"];
  return !site || site === "same-origin" || site === "none";
}

/** Allow a literal listener address as an alternative to the configured public origin. */
export function directWorkspaceOrigin(request: IncomingMessage): string | undefined {
  const { host } = request.headers;
  if (!host || !/^(?:localhost|[\d.]+|\[[a-f0-9:.]+\])(?::\d{1,5})?$/iu.test(host)) return;
  if (Object.keys(request.headers).some((name) => name === "forwarded" || name.startsWith("x-forwarded-")
    || name === "via" || name === "x-real-ip" || name === "cf-connecting-ip" || name === "true-client-ip")) return;
  const local = ipAddress(request.socket.localAddress);
  if (!local) return;
  try {
    const origin = new URL(`http://${host}`);
    if (Number(origin.port || 80) !== request.socket.localPort) return;
    const hostname = origin.hostname;
    if (ipAddress(hostname.replace(/^\[|\]$/gu, "")) === local) return origin.origin;
    if (hostname === "localhost" && (local === "::1" || local.startsWith("127."))) return origin.origin;
  } catch { /* A malformed authority is not a direct listener address. */ }
  return undefined;
}
