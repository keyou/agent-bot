import { afterEach, expect, test, vi } from 'vitest';
import { SessionActivity } from '../../web/client/SessionActivity.js';

const active = [];
afterEach(() => { active.splice(0).forEach(tracker => tracker.dispose()); vi.useRealTimers(); });
function fixture(renew = vi.fn(async () => {}), hidden = false) {
  vi.useFakeTimers();
  const window = new EventTarget(), document = Object.assign(new EventTarget(), { hidden });
  const tracker = new SessionActivity(renew, { window, document }); active.push(tracker);
  return { tracker, renew, window, document };
}

test('idle pages and synthetic input do not produce renewal heartbeats', async () => {
  const { window, renew } = fixture();
  await vi.advanceTimersByTimeAsync(0); expect(renew).toHaveBeenCalledOnce();
  window.dispatchEvent(new Event('pointerdown'));
  window.dispatchEvent(new Event('keydown'));
  await vi.advanceTimersByTimeAsync(31 * 86400_000);
  expect(renew).toHaveBeenCalledOnce();
});

test('real activity is coalesced and the last interaction is reported once', async () => {
  const { tracker, renew } = fixture();
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(1000);
  for (let i = 0; i < 100; i++) tracker.activity();
  await vi.advanceTimersByTimeAsync(58_999); expect(renew).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1); expect(renew).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(86400_000); expect(renew).toHaveBeenCalledTimes(2);
});

test('hidden documents do not renew and returning from bfcache resumes activity', async () => {
  const { tracker, window, document, renew } = fixture(undefined, true);
  await vi.advanceTimersByTimeAsync(60_000); expect(renew).not.toHaveBeenCalled();
  document.hidden = false; window.dispatchEvent(new Event('pageshow'));
  await vi.advanceTimersByTimeAsync(0); expect(renew).toHaveBeenCalledOnce();
  tracker.activity(); window.dispatchEvent(new Event('pagehide'));
  await vi.advanceTimersByTimeAsync(60_000); expect(renew).toHaveBeenCalledOnce();
});

test('network failures wait for further user activity, and expired sessions stop tracking', async () => {
  const renew = vi.fn().mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(Object.assign(new Error('expired'), { status: 401 }));
  const { tracker } = fixture(renew);
  await vi.advanceTimersByTimeAsync(3600_000); expect(renew).toHaveBeenCalledOnce();
  tracker.activity(); await vi.advanceTimersByTimeAsync(0);
  expect(renew).toHaveBeenCalledTimes(2); expect(tracker.stopped).toBe(true);
  tracker.activity(); await vi.advanceTimersByTimeAsync(3600_000); expect(renew).toHaveBeenCalledTimes(2);
});

test('logging out aborts an outstanding renewal and cancels pending reports', async () => {
  let signal;
  const { tracker, renew } = fixture(vi.fn(value => { signal = value; return new Promise(resolve => value.addEventListener('abort', resolve)); }));
  await vi.advanceTimersByTimeAsync(0); tracker.activity(); tracker.dispose();
  expect(signal.aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(3600_000); expect(renew).toHaveBeenCalledOnce();
});
