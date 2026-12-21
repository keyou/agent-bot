import { afterEach, expect, test, vi } from 'vitest';
import { AccountClient } from '../../web/client/AccountClient.js';
import { EventSubscription } from '../../web/protocol/EventSubscription.js';
import { retryWorkspaceConnection } from '../../web/client/WorkspaceRecovery.js';
import { connectionError } from '../../web/protocol/ProtocolError.js';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

test('HTML overload responses preserve status and Retry-After for account clients', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('<h1>Busy</h1>', {status:503, headers:{'retry-after':'10'}})));
  await expect(new AccountClient().session()).rejects.toMatchObject({status:503,retryAfterMs:10_000});
});

test('initial recovery honors server cooldown and cancellation without replaying a write', async () => {
  vi.useFakeTimers(); vi.spyOn(Math, 'random').mockReturnValue(0);
  const controller = new AbortController();
  const connect = vi.fn().mockRejectedValueOnce(connectionError(503, new Headers({'retry-after':'10'}))).mockResolvedValue('ready');
  const pending = retryWorkspaceConnection(connect, undefined, controller.signal);
  await vi.advanceTimersByTimeAsync(11_999); expect(connect).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1); expect(await pending).toBe('ready');
  const cancelled = retryWorkspaceConnection(async () => { throw connectionError(503); }, undefined, controller.signal);
  const assertion = expect(cancelled).rejects.toMatchObject({name:'AbortError'});
  await vi.advanceTimersByTimeAsync(0); controller.abort(); await assertion; expect(vi.getTimerCount()).toBe(0);
});

test('SSE respects Retry-After, grows backoff through flapping and resets after stable service', async () => {
  vi.useFakeTimers(); vi.spyOn(Math, 'random').mockReturnValue(0); let streamController;
  const fetcher = vi.fn().mockResolvedValueOnce(new Response('busy', {status:503,headers:{'retry-after':'5'}}))
    .mockImplementation(async () => new Response(new ReadableStream({start(c) {streamController=c;}}), {headers:{'content-type':'text/event-stream'}}));
  const stream = new EventSubscription('/events',fetcher);
  try {
    await vi.advanceTimersByTimeAsync(6999); expect(fetcher).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1); expect(fetcher).toHaveBeenCalledTimes(2);
    streamController.close(); await vi.advanceTimersByTimeAsync(3999); expect(fetcher).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1); expect(fetcher).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(30_000); streamController.close();
    await vi.advanceTimersByTimeAsync(1999); expect(fetcher).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1); expect(fetcher).toHaveBeenCalledTimes(4);
  } finally {stream.close();}
});

test('manual startup retry skips backoff but preserves server cooldown and cleans up listeners', async () => {
  vi.useFakeTimers(); vi.spyOn(Math,'random').mockReturnValue(0);
  const retry = new EventTarget(), remove = vi.spyOn(retry,'removeEventListener');
  const connect = vi.fn().mockRejectedValueOnce(connectionError(503,new Headers({'retry-after':'5'}))).mockResolvedValue('ready');
  const result = retryWorkspaceConnection(connect,undefined,undefined,retry);
  await vi.advanceTimersByTimeAsync(0);
  retry.dispatchEvent(new Event('retry')); retry.dispatchEvent(new Event('retry'));
  await vi.advanceTimersByTimeAsync(4999); expect(connect).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1); expect(await result).toBe('ready');
  expect(remove).toHaveBeenCalledWith('retry',expect.any(Function));
  retry.dispatchEvent(new Event('retry')); await vi.advanceTimersByTimeAsync(30_000);
  expect(connect).toHaveBeenCalledTimes(2); expect(vi.getTimerCount()).toBe(0);
});

test('manual SSE reconnect merges repeated clicks and preserves cursor and permanent auth failures', async () => {
  vi.useFakeTimers(); let source, release;
  const fetcher = vi.fn().mockResolvedValueOnce(new Response('busy',{status:503,headers:{'retry-after':'5'}}))
    .mockImplementationOnce(() => new Promise(resolve => {release=resolve;}))
    .mockResolvedValue(new Response('denied',{status:403}));
  const stream = new EventSubscription('/events',fetcher);
  try {
    await vi.advanceTimersByTimeAsync(0); stream.reconnect({manual:true}); expect(fetcher).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(5000);
    stream.reconnect({manual:true}); stream.reconnect({manual:true}); expect(fetcher).toHaveBeenCalledTimes(2);
    release(new Response(new ReadableStream({start(c){source=c;}}),{headers:{'content-type':'text/event-stream'}}));
    await vi.advanceTimersByTimeAsync(0); source.enqueue(new TextEncoder().encode('id: 9\ndata: ready\n\n'));
    await vi.advanceTimersByTimeAsync(0); source.close(); await vi.advanceTimersByTimeAsync(0);
    stream.reconnect({manual:true}); await vi.advanceTimersByTimeAsync(0);
    expect(fetcher.mock.calls[2][1].headers['last-event-id']).toBe('9');
    expect(stream.failure).toMatchObject({status:403,retryable:false});
    stream.reconnect({manual:true}); await vi.advanceTimersByTimeAsync(30_000); expect(fetcher).toHaveBeenCalledTimes(3);
  } finally {stream.close();}
});
