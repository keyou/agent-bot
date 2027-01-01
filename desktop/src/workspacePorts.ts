import type { MessagePortMain } from "electron";
import { z } from "zod";
import { WebSocket } from "ws";
import type { ClientRequest, IncomingMessage } from "node:http";
import {
  connectRequest,
  responseHeaders,
  resolveOperation,
  type BoundRequest,
  type PageRole,
} from "./workspaceRoutes.js";
import { authorization, type Target } from "./targets.js";
import { workspaceRequestLimits } from "./WorkspaceAttachments.js";
import { STREAM_CHUNK_BYTES, STREAM_WINDOW_BYTES, MAX_CONNECTION_STREAMS } from "./StreamLimits.js";

const open = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("http"),
      path: z.string().max(49152),
      method: z.enum(["GET", "POST", "HEAD"]),
      headers: z.record(z.string().max(80), z.string().max(8192)),
    })
    .strict(),
  z.object({ kind: z.literal("socket"), path: z.string().max(4096) }).strict(),
]);

// One port per operation. A document owns every port it opens.
export class WorkspacePorts {
  private readonly streams = new Set<() => void>();
  constructor(private readonly target: Target) {}
  close() {
    for (const cancel of this.streams) cancel();
  }
  attach(port: MessagePortMain, input: unknown, role: PageRole) {
    let active = true,
      out: ClientRequest | undefined,
      incoming: IncomingMessage | undefined,
      ws: WebSocket | undefined;
    let timer: NodeJS.Timeout | undefined;
    const dispose = () => {
      if (!active) return;
      active = false;
      clearTimeout(timer);
      this.streams.delete(dispose);
      out?.destroy();
      incoming?.destroy();
      ws?.terminate();
      port.close();
    };
    const done = (type: string, code?: number) => {
      if (!active) return;
      port.postMessage({ type, code });
      dispose();
    };
    const fail = () => done("error");
    const request = open.safeParse(input);
    if (!request.success || this.streams.size >= MAX_CONNECTION_STREAMS) return fail();
    this.streams.add(dispose);
    port.once("close", dispose);
    const req = request.data;
    let dest: BoundRequest;
    try {
      dest = resolveOperation(this.target, req.path, req.kind === "socket" ? "socket" : req.method, role);
    } catch {
      return fail();
    }
    const { maxBytes, timeoutMs } = workspaceRequestLimits(req.kind === "socket" ? "GET" : req.method, dest.route);
    timer = setTimeout(fail, timeoutMs);
    let uploadCredit = 0,
      uploaded = 0,
      sentEnd = false,
      outstanding = 0,
      pulling = false;
    port.on("message", ({ data }) => {
      if (!active) return;
      if (data?.type === "cancel") return dispose();
      if (ws) {
        if (
          data?.type === "credit" &&
          Number.isSafeInteger(data.bytes) &&
          data.bytes > 0 &&
          data.bytes <= outstanding
        ) {
          outstanding -= data.bytes;
          if (outstanding < STREAM_WINDOW_BYTES) ws.resume();
          return;
        }
        if (data?.type !== "message" || typeof data.value !== "string" || ws.readyState !== WebSocket.OPEN)
          return fail();
        const size = Buffer.byteLength(data.value);
        if (size > STREAM_WINDOW_BYTES || ws.bufferedAmount > STREAM_WINDOW_BYTES) return fail();
        ws.send(data.value, (error) => {
          if (error) fail();
          else if (active) port.postMessage({ type: "credit", bytes: size });
        });
        return;
      }
      if (!out) return fail();
      if (data?.type === "pull" && incoming && !pulling) {
        pulling = true;
        incoming.resume();
        return;
      }
      if (sentEnd) return fail();
      if (data?.type === "end") {
        sentEnd = true;
        out.end();
        return;
      }
      if (data?.type !== "data" || !ArrayBuffer.isView(data.bytes) || !data.bytes.byteLength) return fail();
      const size = data.bytes.byteLength;
      if (size > STREAM_CHUNK_BYTES || size > uploadCredit || (uploaded += size) > maxBytes) return fail();
      uploadCredit -= size;
      out.write(Buffer.from(data.bytes.buffer, data.bytes.byteOffset, data.bytes.byteLength), (error) => {
        if (error) return fail();
        if (!active) return;
        uploadCredit += size;
        port.postMessage({ type: "credit", bytes: size, consumed: true });
      });
    });
    void (async () => {
      const access = await this.target.access();
      if (!active) return;
      if (req.kind === "socket") {
        const headers = authorization(access);
        if (!this.target.device && !this.target.lan) headers.origin = access.origin;
        ws = new WebSocket(access.origin.replace(/^http/, "ws") + dest.path, {
          ...access.tls,
          headers,
          followRedirects: false,
          maxPayload: 4 * 1024 * 1024,
          handshakeTimeout: 10000,
        });
        ws.on("open", () => {
          clearTimeout(timer);
          if (active) port.postMessage({ type: "open" });
        });
        ws.on("error", fail);
        ws.on("close", (code) => done("close", code));
        ws.on("message", (raw) => {
          if (!active || !ws) return;
          const value = raw.toString(),
            bytes = Buffer.byteLength(value);
          outstanding += bytes;
          if (outstanding >= STREAM_WINDOW_BYTES) ws.pause();
          port.postMessage({ type: "message", value, bytes });
        });
      } else {
        out = connectRequest(this.target, access, dest, req.method, req.headers);
        out.on("error", fail);
        out.on("response", (res: IncomingMessage) => {
          if (!active) return res.destroy();
          incoming = res;
          const status = res.statusCode ?? 502;
          if (status < 200 || (status >= 300 && status < 400 && status !== 304)) return fail();
          clearTimeout(timer);
          res.pause();
          res.on("error", fail);
          res.once("aborted", fail);
          res.on("end", () => done("end"));
          res.on("data", (bytes: Buffer) => {
            res.pause();
            pulling = false;
            if (active) port.postMessage({ type: "data", bytes: new Uint8Array(bytes) });
          });
          port.postMessage({ type: "headers", status, headers: responseHeaders(res) });
          if (req.method === "HEAD" || [204, 205, 304].includes(status)) res.resume();
        });
        if (req.method === "POST") {
          uploadCredit = STREAM_WINDOW_BYTES;
          port.postMessage({ type: "credit", bytes: uploadCredit });
        }
      }
      port.start();
    })().catch(fail);
  }
}
