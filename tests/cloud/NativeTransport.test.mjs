import { expect, test, vi } from "vitest";
import { NativeTransport } from "../../web/transport/NativeTransport.js";
import { STREAM_CHUNK_BYTES, STREAM_WINDOW_BYTES } from "../../src/protocol/StreamLimits.js";

function fixture() {
  const channels = [];
  const transport = new NativeTransport(
    { url: (path) => new URL(path, "https://host.example"), path: (value) => value },
    { failure: vi.fn() },
    (request) => {
      const { port1, port2 } = new MessageChannel();
      const messages = [];
      port2.onmessage = (message) => messages.push(message.data);
      channels.push({ port: port2, request, messages });
      return port1;
    },
  );
  return { transport, channels };
}
test("native response demand preserves split UTF-8, supports cancellation and drops closed operations", async () => {
  const { transport, channels } = fixture();
  const result = transport.fetch("/workspace/events?page=a");
  const { port, messages, request } = channels[0];
  try {
    expect(request.path).toBe("/workspace/events?page=a");
    port.postMessage({ type: "headers", status: 200, headers: { "content-type": "text/event-stream" } });
    const response = await result;
    await vi.waitFor(() => expect(messages.filter((m) => m.type === "pull")).toHaveLength(1));
    const bytes = new TextEncoder().encode("你好");
    const body = response.text();
    port.postMessage({ type: "data", bytes: bytes.slice(0, 1) });
    await vi.waitFor(() => expect(messages.filter((m) => m.type === "pull")).toHaveLength(2));
    port.postMessage({ type: "data", bytes: bytes.slice(1) });
    port.postMessage({ type: "end" });
    expect(await body).toBe("你好");
    const signal = new AbortController();
    const aborted = transport.fetch("/workspace/tasks", { signal: signal.signal });
    signal.abort();
    await expect(aborted).rejects.toMatchObject({ name: "AbortError" });
    const pending = transport.fetch("/workspace/session");
    transport.close();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(transport.pending.size).toBe(0);
  } finally {
    transport.close();
    channels.forEach((c) => c.port.close());
  }
});
test("native uploads obey byte credit, report consumed bytes and never replay POSTs", async () => {
  const { transport, channels } = fixture();
  const progress = vi.fn();
  const result = transport.fetch("/workspace/tasks", {
    method: "POST",
    body: new Uint8Array(STREAM_WINDOW_BYTES + 1),
    onUploadProgress: progress,
  });
  const { port, messages } = channels[0];
  try {
    port.postMessage({ type: "credit", bytes: STREAM_WINDOW_BYTES });
    const transferred = () => messages.reduce((n, message) => n + (message.bytes?.length ?? 0), 0);
    await vi.waitFor(() => expect(transferred()).toBe(STREAM_WINDOW_BYTES));
    expect(messages.every((m) => m.bytes.length <= STREAM_CHUNK_BYTES)).toBe(true);
    expect(progress).not.toHaveBeenCalled();
    port.postMessage({ type: "credit", bytes: STREAM_WINDOW_BYTES, consumed: true });
    await vi.waitFor(() => expect(messages.at(-1)?.type).toBe("end"));
    expect(transferred()).toBe(STREAM_WINDOW_BYTES + 1);
    expect(progress).toHaveBeenCalledWith(STREAM_WINDOW_BYTES);
    port.postMessage({ type: "headers", status: 413, headers: {} });
    port.postMessage({ type: "end" });
    const response = await result;
    expect(response.status).toBe(413);
    await response.text();
    expect(channels).toHaveLength(1);
  } finally {
    transport.close();
    port.close();
  }
});
