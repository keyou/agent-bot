import fs from "node:fs";
import { runInNewContext } from "node:vm";
import { afterEach, expect, test, vi } from "vitest";
import { reconnectDelay } from '../../src/protocol/RetryPolicy.js';

const source = fs.readFileSync(new URL("../../web/transport/RtcTransport.js", import.meta.url), "utf8");
const lifecycle = source.slice(source.indexOf("export function maintainRtc"),source.indexOf("export class RtcTransport")).replace("export function", "function") + ";maintainRtc(adapter);";
afterEach(() => vi.useRealTimers());
function fixture(connect: (adapter: { channel?: { available: boolean; close(): void } }, closed: () => void, signal: AbortSignal) => Promise<unknown>) {
  vi.useFakeTimers();
  const window = new EventTarget(), document = Object.assign(new EventTarget(), { hidden: false });
  const adapter: { channel?: { available: boolean; close(): void }; blocked?: boolean; connection: {update: ReturnType<typeof vi.fn>} } = {connection:{update:vi.fn()}};
  const connectRtc = vi.fn(connect);
  const manager = runInNewContext(lifecycle, { adapter, connectRtc, RTCPeerConnection: class {},
    window, document, navigator: { onLine: true }, setTimeout, clearTimeout, AbortController, DOMException, Date,
    reconnectDelay: (attempt: number, delay?: number) => reconnectDelay(attempt, delay, () => 0) });
  return { window, document, adapter, connectRtc, manager };
}

test("returning from the browser back-forward cache restores channel transport", async () => {
  const f = fixture(async (adapter, closed) => {
    const connection = { available: true, close() { this.available = false; adapter.channel = undefined; closed(); } };
    adapter.channel = connection; return connection;
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(f.adapter.channel?.available).toBe(true);
  f.window.dispatchEvent(new Event("pagehide"));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(f.connectRtc).toHaveBeenCalledOnce();
  expect(f.adapter.channel).toBeUndefined();
  f.window.dispatchEvent(new Event("pageshow"));
  await vi.advanceTimersByTimeAsync(1999);
  expect(f.connectRtc).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  expect(f.connectRtc).toHaveBeenCalledTimes(2);
  expect(f.adapter.channel?.available).toBe(true);
  f.manager.close();
  f.window.dispatchEvent(new Event("pageshow"));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(f.connectRtc).toHaveBeenCalledTimes(2);
});

test("navigation cancels pending negotiation and a rapid return schedules a fresh attempt", async () => {
  let finish!: (value: undefined) => void;
  const f = fixture(async () => new Promise(resolve => { finish = resolve; }));
  const signal = f.connectRtc.mock.calls[0]![2];
  f.window.dispatchEvent(new Event("pagehide"));
  expect(signal.aborted).toBe(true);
  f.window.dispatchEvent(new Event("pageshow"));
  finish(undefined);
  await vi.advanceTimersByTimeAsync(2000);
  expect(f.connectRtc).toHaveBeenCalledTimes(2);
  f.manager.close(); finish(undefined);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(f.connectRtc).toHaveBeenCalledTimes(2);
});

test('repeated wakes cannot bypass RTC cooldown and stable connections reset backoff', async () => {
  const f = fixture(async (adapter, closed) => {
    const connection = {available:true,close() {this.available=false;adapter.channel=undefined;closed();}};
    adapter.channel=connection;return connection;
  });
  await vi.advanceTimersByTimeAsync(0); f.adapter.channel!.close();
  for (let i=0;i<10;i++) {f.window.dispatchEvent(new Event('online'));f.document.dispatchEvent(new Event('visibilitychange'));}
  await vi.advanceTimersByTimeAsync(1999); expect(f.connectRtc).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1); f.adapter.channel!.close();
  await vi.advanceTimersByTimeAsync(3999); expect(f.connectRtc).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1); await vi.advanceTimersByTimeAsync(30_000); f.adapter.channel!.close();
  await vi.advanceTimersByTimeAsync(2000); expect(f.connectRtc).toHaveBeenCalledTimes(4); f.manager.close();
});
