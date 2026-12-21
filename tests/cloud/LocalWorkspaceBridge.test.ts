import http from "node:http";
import type { AddressInfo } from "node:net";
import { EventEmitter } from "node:events";
import { afterEach, expect, test, vi } from "vitest";
import { LocalWorkspaceBridge } from "../../src/connection/LocalWorkspaceBridge.js";
import type { FrameTransport } from '../../src/transport/FrameTransport.js';
import { MultiplexPeer, MultiplexStream } from "../../src/protocol/MultiplexPeer.js";
import { RemoteRequestRegistry, remoteWorkspacePrincipal, type RemoteWorkspacePrincipal } from "../../src/connection/RemoteRequestRegistry.js";

class ResponseTransport extends EventEmitter implements FrameTransport {
  readonly readyState = 1;
  readonly bufferedAmount = 0;
  send(_data: string, callback: (error?: Error) => void): void { callback(); }
  close(): void {}
}
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); vi.useRealTimers(); });
const day = 86400_000, hour = 3600_000;
async function fixture() {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const registry = new RemoteRequestRegistry(), principals: RemoteWorkspacePrincipal[] = [];
  const server = http.createServer((request, response) => {
    const accepted = registry.accept(request), principal = remoteWorkspacePrincipal(request);
    if (accepted && principal) principals.push(principal);
    response.writeHead(accepted && principal ? 200 : 401); response.end();
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const scope = { origin: "https://cloud.test", accountId: "account", profileId: "profile" };
  const bridge = new LocalWorkspaceBridge(new URL("http://127.0.0.1:" + (server.address() as AddressInfo).port), "", registry, scope);
  const peer = new MultiplexPeer(new ResponseTransport(), async () => {});
  cleanup.push(async () => { bridge.close(); peer.close(); await new Promise<void>(resolve => server.close(() => resolve())); });
  const dispatch = async (expiresAt: number) => {
    const stream = new MultiplexStream("request", { kind: "http", method: "GET", path: "/workspace/session", headers: {}, ...scope, sessionId: "session", expiresAt }, peer);
    stream.receive({ type: "end", id: stream.id });
    const before = principals.length;
    try { await bridge.dispatch(stream); } finally { stream.cancel(false); }
    expect(principals).toHaveLength(before + 1); return principals.at(-1)!;
  };
  return { bridge, dispatch };
}

test("thirty-day remote authorization does not overflow Node timers and expires at its deadline", async () => {
  const { dispatch } = await fixture();
  const principal = await dispatch(Date.now() + 30 * day);
  await vi.advanceTimersByTimeAsync(25 * day);
  expect(principal.signal.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(5 * day - 1);
  expect(principal.signal.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(principal.signal.aborted).toBe(true);
});

test("renewal survives the earlier deadline without extending old request authority and remains revocable", async () => {
  const { dispatch, bridge } = await fixture(), oldExpiry = Date.now() + 8 * hour;
  const original = await dispatch(oldExpiry);
  await vi.advanceTimersByTimeAsync(hour);
  const renewedExpiry = Date.now() + 30 * day, renewed = await dispatch(renewedExpiry);
  expect(renewed.signal).toBe(original.signal);
  expect(renewed.expiresAt).toBe(renewedExpiry);
  expect((await dispatch(oldExpiry)).expiresAt).toBe(oldExpiry);
  await vi.advanceTimersByTimeAsync(7 * hour);
  expect(original.signal.aborted).toBe(false);
  await expect(dispatch(oldExpiry)).rejects.toThrow("Remote scope is not authorized");
  expect((await dispatch(renewedExpiry)).signal.aborted).toBe(false);
  bridge.revokeSession("session", renewedExpiry);
  expect(renewed.signal.aborted).toBe(true);
  await expect(dispatch(renewedExpiry + day)).rejects.toThrow("Remote session was revoked");
});
