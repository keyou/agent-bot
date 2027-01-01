import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { addAbortListener } from "node:events";
import { REMOTE_REQUEST_HEADER, type RemoteRequestRegistry } from "../connection/RemoteRequestRegistry.js";
import { workspaceRequestLimits } from "../protocol/WorkspaceAttachments.js";
import type { LanIdentity } from "./LanPairings.js";

export interface LanHost {
  target: URL;
  basePath: string;
  registry: RemoteRequestRegistry;
  profileId: string;
}
export function forward(
  host: LanHost,
  origin: string,
  session: LanIdentity,
  request: IncomingMessage,
  output: ServerResponse | Duplex,
  head?: Buffer,
) {
  const upgrade = head !== undefined;
  const url = new URL(request.url!, origin);
  const path =
    host.basePath && url.pathname.startsWith(host.basePath + "/")
      ? url.pathname.slice(host.basePath.length)
      : url.pathname;
  if (
    url.origin !== origin ||
    /%(?:2f|5c|2e|00)/i.test(path) ||
    (upgrade
      ? path !== "/terminal/socket" || !!url.search
      : !/^\/(?:workspace|terminal|assets|preview|view|turn-preview|raw)(?:\/|$)/.test(path)) ||
    !["GET", "POST", "HEAD"].includes(request.method ?? "")
  )
    return output.destroy();
  const issuer = host.registry;
  const token = issuer.issue({
    profileId: host.profileId,
    origin,
    accountId: "lan:" + session.id,
    sessionId: session.id,
    expiresAt: session.expires,
    signal: session.signal,
  });
  const headers: http.OutgoingHttpHeaders = { [REMOTE_REQUEST_HEADER]: token, origin, "sec-fetch-site": "same-origin" };
  const keep = upgrade
    ? ["sec-websocket-key", "sec-websocket-version", "sec-websocket-protocol", "sec-websocket-extensions"]
    : [
        "content-type",
        "content-length",
        "range",
        "if-none-match",
        "accept",
        "x-workspace-csrf",
        "x-workspace-protocol",
        "last-event-id",
      ];
  for (const name of keep) if (request.headers[name]) headers[name] = request.headers[name];
  if (upgrade) {
    headers.connection = "Upgrade";
    headers.upgrade = "websocket";
  }
  const upstream = http.request(new URL(host.basePath + path + url.search, host.target), {
    method: request.method,
    headers,
  });
  let peer: Duplex | undefined;
  const terminate = () => {
    upstream.destroy();
    peer?.destroy();
    output.destroy();
  };
  const expiry = setTimeout(terminate, Math.max(1, session.expires - Date.now()));
  expiry.unref();
  const listener = addAbortListener(session.signal, terminate);
  output.once("close", () => {
    listener[Symbol.dispose]();
    clearTimeout(expiry);
    issuer.revoke(token);
    upstream.destroy();
    peer?.destroy();
  });
  upstream.on("error", terminate);
  request.on("error", terminate);
  if (upgrade) {
    const socket = output as Duplex;
    socket.on("error", terminate);
    upstream.on("response", terminate);
    upstream.on("upgrade", (response, remote, first) => {
      peer = remote;
      remote.on("error", terminate);
      remote.once("close", terminate);
      if (socket.destroyed) return terminate();
      const reply = ["HTTP/1.1 101 Switching Protocols", "Connection: Upgrade", "Upgrade: websocket"];
      for (const name of ["sec-websocket-accept", "sec-websocket-protocol", "sec-websocket-extensions"])
        if (response.headers[name]) reply.push(name + ": " + response.headers[name]);
      socket.write(reply.join("\r\n") + "\r\n\r\n");
      if (first.length) socket.write(first);
      if (head.length) remote.write(head);
      remote.pipe(socket);
      socket.pipe(remote);
    });
    upstream.end();
    return;
  }
  const res = output as ServerResponse;
  upstream.on("response", (response) => {
    const fields = { ...response.headers };
    for (const name of [
      "set-cookie",
      "connection",
      "keep-alive",
      "transfer-encoding",
      "upgrade",
      "access-control-allow-origin",
    ])
      delete fields[name];
    if (fields.location && !fields.location.startsWith("/")) delete fields.location;
    res.writeHead(response.statusCode ?? 502, fields);
    res.flushHeaders();
    response.on("error", terminate);
    response.pipe(res);
  });
  const { maxBytes } = workspaceRequestLimits(request.method!, path);
  let count = 0;
  request.on("data", (chunk: Buffer) => {
    if ((count += chunk.length) > maxBytes) terminate();
  });
  request.pipe(upstream);
}
