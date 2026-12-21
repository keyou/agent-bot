/// <reference lib="dom" />
import { vi } from "vitest";
import { WORKSPACE_REQUIRED_CAPABILITIES } from "../../src/protocol/WorkspaceContract.js";

export async function settleStream() {
  for (let index = 0; index < 60; index++) await Promise.resolve();
}

/** Supplies browser APIs and a real byte stream at the network boundary of DOM tests. */
export function browserStream(origin: string, fallback?: (url: URL, init: RequestInit) => Promise<unknown>) {
  const close = vi.fn();
  class Connection {
    private controller!: ReadableStreamDefaultController<Uint8Array>;
    closed = false;
    readonly body = new ReadableStream<Uint8Array>({
      start: controller => { this.controller = controller; },
      cancel: () => { this.close(); },
    });
    constructor(readonly url: URL) {}
    async emit(type: string, event: { data: string; lastEventId?: string }) {
      if (!this.closed) this.controller.enqueue(new TextEncoder().encode(
        (event.lastEventId ? 'id: ' + event.lastEventId + '\n' : '') + 'event: ' + type + '\n' +
        event.data.split('\n').map(line => 'data: ' + line + '\n').join('') + '\n'));
      await settleStream();
    }
    close() { if (!this.closed) { this.closed = true; close(); } }
    async fail() { if (!this.closed) { this.controller.error(new TypeError('Connection interrupted')); this.close(); } await settleStream(); }
  }
  const connections: Connection[] = [];
  const fetch = async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), origin);
    if (url.pathname.endsWith('/protocol')) return Response.json({
      version: 1, capabilities: WORKSPACE_REQUIRED_CAPABILITIES, basePath: '', resourceOrigin: new URL(origin).origin,
    });
    if (new Headers(init.headers).get('accept') === 'text/event-stream') {
      const stream = new Connection(url); connections.push(stream);
      init.signal?.addEventListener('abort', () => stream.close(), { once: true });
      return new Response(stream.body, { headers: { 'content-type': 'text/event-stream' } });
    }
    if (!fallback) throw new Error('Unexpected request: ' + url);
    const response = await fallback(url, init) as Response;
    return response.headers ? response : Object.assign(response, { headers: new Headers() });
  };
  return { close, connections,
    async emit(type: string, event: { data: string; lastEventId?: string }) {
      await settleStream();
      const stream = connections.at(-1);
      if (!stream) throw new Error('No event stream is connected');
      await stream.emit(type, event);
    },
    globals: { fetch, Headers, Request, Response, ReadableStream, queueMicrotask, AbortController, AbortSignal,
      DOMException, EventTarget, Event, MessageEvent, TextEncoder, TextDecoder, setTimeout, clearTimeout },
  };
}
