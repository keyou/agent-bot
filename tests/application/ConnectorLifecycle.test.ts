import { afterEach, expect, test, vi } from "vitest";
import { ConnectorLifecycle } from "../../src/application/ConnectorLifecycle.js";

test("background startup retries after a failed batch and stops retrying once connected", async () => {
  vi.useFakeTimers();
  const start = vi.fn().mockRejectedValueOnce(new Error()).mockRejectedValueOnce(new Error())
    .mockRejectedValueOnce(new Error()).mockResolvedValue(undefined);
  const connected = vi.fn();
  const lifecycle = new ConnectorLifecycle({ start, stop: vi.fn() }, { connected, onError: vi.fn() });
  const background = lifecycle.runInBackground();
  await vi.advanceTimersByTimeAsync(3_000);
  expect(lifecycle.status).toBe("failed");
  await vi.advanceTimersByTimeAsync(60_000);
  await background;
  expect(connected).toHaveBeenCalledTimes(1);
  expect(lifecycle.status).toBe("online");
  lifecycle.stop();
});

afterEach(() => { vi.useRealTimers(); });

test("a transient failure retries once and notifies only after connection", async () => {
  vi.useFakeTimers();
  const start = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
  const stop = vi.fn(), connected = vi.fn(async () => undefined), onError = vi.fn();
  const lifecycle = new ConnectorLifecycle({ start, stop }, { connected, onError });
  try {
    const ready = lifecycle.start();
    await vi.advanceTimersByTimeAsync(999);
    expect(lifecycle.status).toBe("retrying");
    expect(connected).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await ready;
    expect(connected).toHaveBeenCalledOnce();
    expect(start).toHaveBeenCalledTimes(2);
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: "offline" }));
  } finally { lifecycle.stop(); }
  await lifecycle.start();
  expect(lifecycle.status).toBe("stopped");
  expect(start).toHaveBeenCalledTimes(2);
});

test("three stalled attempts finish within the startup budget and leave no background retries", async () => {
  vi.useFakeTimers();
  const start = vi.fn((_signal: AbortSignal) => new Promise<void>(() => {}));
  const stop = vi.fn(), connected = vi.fn(), onError = vi.fn();
  const lifecycle = new ConnectorLifecycle({ start, stop }, { connected, onError });
  const ready = lifecycle.start();
  await vi.advanceTimersByTimeAsync(27_000);
  expect(lifecycle.status).toBe("failed");
  await ready;
  await vi.advanceTimersByTimeAsync(120_000);
  expect(start).toHaveBeenCalledTimes(3);
  expect(start.mock.calls.every(([signal]) => signal.aborted)).toBe(true);
  expect(stop).toHaveBeenCalledTimes(3);
  expect(onError).toHaveBeenCalledTimes(3);
  expect(connected).not.toHaveBeenCalled();
});

test("shutdown cancels retry backoff", async () => {
  vi.useFakeTimers();
  const start = vi.fn().mockRejectedValue(new Error("offline"));
  const lifecycle = new ConnectorLifecycle({ start, stop: vi.fn() }, { connected: vi.fn(), onError: vi.fn() });
  const ready = lifecycle.start();
  await vi.advanceTimersByTimeAsync(1);
  expect(lifecycle.status).toBe("retrying");
  lifecycle.stop();
  await ready;
  await vi.advanceTimersByTimeAsync(30_000);
  expect(start).toHaveBeenCalledOnce();
  expect(lifecycle.status).toBe("stopped");
});

test("shutdown aborts a pending connection and ignores late success", async () => {
  let resolve!: () => void;
  const start = vi.fn(() => new Promise<void>(done => { resolve = done; }));
  const stop = vi.fn(), connected = vi.fn(async () => undefined), onError = vi.fn();
  const lifecycle = new ConnectorLifecycle({ start, stop }, { connected, onError });
  const ready = lifecycle.start();
  lifecycle.stop();
  await ready;
  resolve();
  expect(stop).toHaveBeenCalledOnce();
  expect(connected).not.toHaveBeenCalled();
  expect(lifecycle.status).toBe("stopped");
});
