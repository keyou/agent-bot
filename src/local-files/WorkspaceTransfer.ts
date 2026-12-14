import type { ServerResponse } from "node:http";
import { gzip } from "node:zlib";

const encodedScripts = new WeakMap<Buffer, Buffer>();
function acceptsGzip(header: string): boolean {
  let wildcard = false;
  for (const entry of header.toLowerCase().split(",")) {
    const [encoding, quality] = entry.trim().split(/\s*;\s*q\s*=\s*/u);
    const allowed = quality === undefined || Number(quality) > 0;
    if (encoding === "gzip") return allowed;
    if (encoding === "*") wildcard = allowed;
  }
  return wildcard;
}

// Only finite text responses use this path. SSE must flush on each event.
export function sendWorkspaceText(response: ServerResponse, body: Buffer, headOnly = false): void {
  const send = (bytes: Buffer) => {
    if (response.destroyed || response.writableEnded) return;
    if (bytes !== body) response.setHeader("Content-Encoding", "gzip");
    response.setHeader("Content-Length", bytes.length);
    response.end(headOnly ? undefined : bytes);
  };
  response.setHeader("Vary", "Accept-Encoding");
  if (body.length < 1024 || !acceptsGzip(response.req.headers["accept-encoding"] ?? "")) {
    send(body);
    return;
  }
  const cached = encodedScripts.get(body);
  if (cached) { send(cached); return; }
  gzip(body, { level: 3 }, (error, result) => {
    if (error || result.length >= body.length) { send(body); return; }
    if (response.getHeader("Content-Type") === "text/javascript; charset=utf-8") encodedScripts.set(body, result);
    send(result);
  });
}
