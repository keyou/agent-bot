import { STREAM_CHUNK_BYTES, STREAM_WINDOW_BYTES } from "../../src/protocol/StreamLimits.js";
import { workspaceRequestLimits } from "../../src/protocol/WorkspaceAttachments.js";
import { TransportError } from "./TransportError.js";

function nativeError(code) {
  const error = new TransportError(code);
  error.message =
    { closed: "工作台连接已关闭", timeout: "工作台请求超时", protocol: "工作台数据格式错误" }[code] || "工作台请求失败";
  return error;
}
function openPort(request) {
  const { port1, port2 } = new MessageChannel();
  window.top.postMessage({ type: "workspace-port", request }, location.origin, [port2]);
  return port1;
}
const emit = (target, event) => {
  target.dispatchEvent(event);
  target["on" + event.type]?.(event);
};

class NativeSocket extends EventTarget {
  constructor(port, release) {
    super();
    this.port = port;
    this.readyState = 0;
    this.release = release;
    this.queued = 0;
    this.timer = setTimeout(() => this.finish(1006), 10000);
    port.onmessageerror = () => this.finish(1006);
    port.addEventListener("close", () => this.finish(1006));
    port.onmessage = ({ data: msg }) => {
      if (msg.type === "open") {
        clearTimeout(this.timer);
        this.readyState = 1;
        emit(this, new Event("open"));
      } else if (msg.type === "message") {
        emit(this, new MessageEvent("message", { data: msg.value }));
        port.postMessage({ type: "credit", bytes: msg.bytes });
      } else if (msg.type === "credit") this.queued -= msg.bytes;
      else this.finish(msg.code || 1006);
    };
  }
  send(value) {
    if (this.readyState !== 1) throw new DOMException("Socket closed", "InvalidStateError");
    this.queued += new TextEncoder().encode(value).length;
    if (this.queued > STREAM_WINDOW_BYTES) return this.finish(1006);
    this.port.postMessage({ type: "message", value });
  }
  close() {
    this.finish(1000);
  }
  finish(code) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    clearTimeout(this.timer);
    this.release();
    this.port.postMessage({ type: "cancel" });
    this.port.close();
    if (code === 1006) emit(this, new Event("error"));
    emit(this, new CloseEvent("close", { code, wasClean: code === 1000 }));
  }
}

// Ports are single-use. Browser Response, callbacks and AbortSignal never cross the bridge.
export class NativeTransport {
  constructor(endpoint, connection, connect = openPort) {
    this.endpoint = endpoint;
    this.connection = connection;
    this.connect = connect;
    this.path = endpoint.remote ? "relay" : "local";
    this.pending = new Set();
    this.responses = new WeakSet();
  }
  address(input) {
    const url = this.endpoint.url(input);
    return url.pathname + url.search;
  }
  async request(input, options, consume) {
    try {
      return await consume(await this.fetch(input, options));
    } catch (error) {
      if (!options.signal?.aborted) this.connection.failure(error, "工作台请求");
      throw error;
    }
  }
  async fetch(input, options = {}) {
    const { signal, onUploadProgress } = options;
    signal?.throwIfAborted();
    if (this.closed) throw nativeError("closed");
    const path = this.address(input);
    const request = new Request(this.endpoint.url(input), options);
    const { method } = request;
    const port = this.connect({ kind: "http", path, method, headers: Object.fromEntries(request.headers) });
    const reader = request.body?.getReader();
    const { timeoutMs } = workspaceRequestLimits(method, this.endpoint.path(input));
    return new Promise((resolve, reject) => {
      let controller,
        pulled,
        credit = 0,
        uploaded = 0,
        pumping = false,
        ended = false,
        settled = false;
      const timer = setTimeout(() => stop(nativeError("timeout")), timeoutMs);
      const abort = () => stop(signal?.reason ?? new DOMException("Cancelled", "AbortError"));
      const stop = (error) => {
        if (ended) return;
        ended = true;
        pulled?.();
        clearTimeout(timer);
        this.pending.delete(abort);
        signal?.removeEventListener("abort", abort);
        if (error) {
          port.postMessage({ type: "cancel" });
          reject(error);
          if (controller) {
            try {
              controller.error(error);
            } catch {}
          }
        } else controller?.close();
        port.close();
        void reader?.cancel().catch(() => {});
      };
      this.pending.add(abort);
      signal?.addEventListener("abort", abort, { once: true });
      const pump = async () => {
        if (!reader || pumping) return;
        pumping = true;
        try {
          while (credit > 0 && !ended) {
            if (!chunk?.byteLength) {
              const { value, done } = await reader.read();
              if (done) {
                port.postMessage({ type: "end" });
                reading = false;
                break;
              }
              chunk = value;
            }
            const size = Math.min(credit, chunk.length, STREAM_CHUNK_BYTES);
            if (!size) continue;
            const bytes = chunk.slice(0, size);
            chunk = chunk.subarray(size);
            credit -= size;
            port.postMessage({ type: "data", bytes });
          }
        } catch (error) {
          stop(error);
        } finally {
          pumping = false;
        }
      };
      let chunk,
        reading = !!reader;
      port.onmessageerror = () => stop(nativeError("protocol"));
      port.addEventListener("close", () => stop(nativeError("closed")));
      port.onmessage = ({ data: msg }) => {
        if (ended) return;
        try {
          if (msg.type === "credit") {
            credit += msg.bytes;
            if (msg.consumed) onUploadProgress?.((uploaded += msg.bytes));
            if (reading) void pump();
          } else if (msg.type === "headers") {
            settled = true;
            clearTimeout(timer);
            const empty = method === "HEAD" || [204, 205, 304].includes(msg.status);
            const body = empty
              ? null
              : new ReadableStream(
                  {
                    start(ctrl) {
                      controller = ctrl;
                    },
                    pull() {
                      return new Promise((resolve) => {
                        pulled = resolve;
                        port.postMessage({ type: "pull" });
                      });
                    },
                    cancel: abort,
                  },
                  { highWaterMark: 1 },
                );
            const response = new Response(body, { status: msg.status, headers: msg.headers });
            this.responses.add(response);
            resolve(response);
          } else if (msg.type === "data") {
            controller.enqueue(msg.bytes);
            pulled?.();
            pulled = undefined;
          } else if (msg.type === "end" && settled) stop();
          else stop(nativeError(msg.code || "closed"));
        } catch (error) {
          stop(error);
        }
      };
      if (!reader) port.postMessage({ type: "end" });
    });
  }
  socket(input) {
    if (this.closed) throw nativeError("closed");
    const port = this.connect({ kind: "socket", path: this.address(input) });
    const close = () => socket.close();
    const socket = new NativeSocket(port, () => this.pending.delete(close));
    this.pending.add(close);
    return socket;
  }
  responsePath(response) {
    return this.responses.has(response) ? this.path : undefined;
  }
  start() {}
  preferred() {
    return this;
  }
  subscribePreferred() {
    return () => {};
  }
  close() {
    this.closed = true;
    for (const cancel of this.pending) cancel();
  }
}
