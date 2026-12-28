import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocket } from "ws";
import { z } from "zod";
import type { importJWK } from "jose";
import { DeviceCredentialStore, signDeviceProof, type DeviceCredential } from "./DeviceCredentialStore.js";
import { LocalWorkspaceBridge } from "./LocalWorkspaceBridge.js";
import { MultiplexPeer } from "../protocol/MultiplexPeer.js";
import { RtcHost } from "./RtcHost.js";
import type { RemoteRequestRegistry } from "./RemoteRequestRegistry.js";
import { DEVICE_LEASE_MS, MAX_FRAME_BYTES, WORKSPACE_PROTOCOL_VERSION } from "../protocol/WorkspaceProtocol.js";
import { requireSecureUrl } from "../protocol/HttpSecurity.js";
import { CLOUD_CHALLENGE_HEADER, clientNonce, serverProofSchema, verifyCloud } from "../protocol/CloudIdentity.js";
import { deviceChallenge, deviceServiceOrigin, resolveDeviceServer, VerificationHttpError } from "./DeviceStatus.js";
import type { WishRequest } from "../protocol/WorkspaceWishes.js";
import { deviceNameSchema, isDeviceCredentialInvalidated, type DeviceDisplayProfile } from "../protocol/DeviceStatusProtocol.js";
import { reconnectDelay, retryAfterMs } from '../protocol/RetryPolicy.js';

const challenge = z.object({ type: z.literal("challenge"), nonce: z.string().min(32).max(128), server: serverProofSchema, protocol: z.literal(WORKSPACE_PROTOCOL_VERSION) }).strict();
const ready = z.object({ type: z.literal("ready"), protocol: z.literal(WORKSPACE_PROTOCOL_VERSION), capabilities: z.array(z.string()).max(64) }).strict();

function deviceWorkspaceUrl({ deviceId, profileId }: DeviceCredential, serviceOrigin: string, deviceNumber?: string, profileNumber?: string): string {
  const url = new URL("/workspace", serviceOrigin);
  url.searchParams.set("device", deviceNumber ?? deviceId);
  url.searchParams.set("profile", profileNumber ?? profileId);
  return url.href;
}

export interface DeviceClientOptions {
  credentials: DeviceCredentialStore; profileId: string; target: URL; basePath: string; registry: RemoteRequestRegistry;
  development?: boolean; server?: string;
  deviceName?(): string | undefined;
  onStatus?(status: "connecting" | "online" | "offline" | "stopped" | "revoked" | "account_disabled"): void;
  onError?(error: unknown): void;
}
/** The host dials out. Reconnection restores transport only, never application requests. */
export class DeviceClient {
  private readonly abort = new AbortController();
  private socket?: WebSocket;
  private peer?: MultiplexPeer;
  private bridge?: LocalWorkspaceBridge;
  private rtc?: RtcHost;
  private running?: Promise<void>;
  private serverDelay = 0;
  private workspaceEntry?: string;
  private registration?: string;
  private number?: string;
  private publishedName?: string;
  private supportsDeviceName = false;
  private identity?: Awaited<ReturnType<DeviceCredentialStore["load"]>>;
  private profile?: DeviceDisplayProfile & { origin: string };
  constructor(private readonly options: DeviceClientOptions) {}
  get registeredDeviceId(): string | undefined {
    return this.abort.signal.aborted ? undefined : this.registration;
  }
  get deviceName(): string | undefined {
    return this.options.deviceName?.() ?? (this.registeredDeviceId ? this.identity?.credential.name : undefined);
  }
  syncDeviceName(): void {
    const peer = this.peer, name = this.deviceName;
    if (!peer || !this.online || !this.supportsDeviceName || !name || this.publishedName === name || !deviceNameSchema.safeParse(name).success) return;
    this.publishedName = name;
    void peer.send({ type: "device-name", name }).catch(error => {
      if (this.peer === peer && this.publishedName === name) this.publishedName = undefined;
      if (!this.abort.signal.aborted) this.options.onError?.(error);
    });
  }
  get deviceNumber(): string | undefined {
    return this.registeredDeviceId ? this.number : undefined;
  }
  get accountId(): string | undefined {
    return this.registeredDeviceId ? this.identity?.credential.accountId : undefined;
  }
  get account() {
    return this.registeredDeviceId ? this.profile : undefined;
  }
  get workspaceUrl(): string | undefined {
    return this.abort.signal.aborted ? undefined : this.workspaceEntry;
  }
  get online(): boolean {
    return !this.abort.signal.aborted && !!this.peer && this.socket?.readyState === WebSocket.OPEN;
  }
  async start(login?: { deviceId: string; deviceNumber?: string; profileNumber?: string; accountName: string }): Promise<void> {
    if (this.running) return;
    const identity = await this.options.credentials.load();
    if (identity.credential.profileId !== this.options.profileId) throw new Error("This device registration belongs to another Profile.");
    requireSecureUrl(identity.credential.origin, this.options.development);
    const serviceOrigin = deviceServiceOrigin(identity.credential, this.options);
    requireSecureUrl(serviceOrigin, this.options.development);
    this.registration = identity.credential.deviceId;
    this.identity = identity;
    this.profile = { origin: serviceOrigin, name: login?.deviceId === this.registration ? login.accountName : "在线用户" };
    // Startup cards can precede the relay handshake. Reconnecting does not sign the device out.
    this.number = login?.deviceId === this.registration ? login.deviceNumber : undefined;
    this.workspaceEntry = deviceWorkspaceUrl(identity.credential, serviceOrigin, this.number, login?.deviceId === this.registration ? login.profileNumber : undefined);
    this.running = this.run(identity.credential, identity.key).catch(error => { if (!this.abort.signal.aborted) this.options.onError?.(error); });
  }
  async wishes(request: WishRequest, owner: AbortSignal, accountId?: string) {
    if (!this.identity || !this.registeredDeviceId) return { status: 403 };
    const { credential, key } = this.identity;
    const { origin, server, deviceId, publicKey, profileId } = credential;
    if (accountId && accountId !== credential.accountId) return { status: 403 };
    const signal = AbortSignal.any([owner, this.abort.signal]);
    const challenge = await deviceChallenge(origin, publicKey, signal, server, this.options.development).catch(error => {
      if (error instanceof VerificationHttpError && error.status === 429) return null;
      throw error;
    });
    if (!challenge) return { status: 429 };
    const { nonce, serverNow } = challenge;
    const url = origin + "/auth/device/wishes";
    const proof = await signDeviceProof(key, url, deviceId, nonce, serverNow());
    if (!this.registeredDeviceId) return { status: 403 };
    const response = await fetch(url, {
      method: "POST", redirect: "error", signal, headers: { "content-type": "application/json" },
      body: JSON.stringify({ publicKey, deviceId, profileId, accountId: credential.accountId, nonce, proof, request }),
    });
    if (!response.ok) { await response.body?.cancel(); return { status: response.status }; }
    const result = await response.json() as { nonce?: string; result?: unknown };
    return result.nonce === nonce && result.result ? { status: 200, data: result.result } : { status: 502 };
  }
  private async run(credential: DeviceCredential, key: Awaited<ReturnType<typeof importJWK>>): Promise<void> {
    let failures = 0;
    let preferred = credential.origin;
    while (!this.abort.signal.aborted) {
      this.options.onStatus?.("connecting");
      let onlineAt = 0;
      this.serverDelay = 0;
      try {
        const { verification, origin, server, serverNow, account, deviceNumber, profileNumber } = await resolveDeviceServer({ credential, key },
          { development: this.options.development, signal: this.abort.signal, includeProfile: true }, preferred);
        if (verification.valid === null) this.serverDelay = verification.retryAfterMs ?? 0;
        if (verification.valid === false) { this.workspaceEntry = undefined; this.profile = undefined; }
        if (isDeviceCredentialInvalidated(verification.status)) {
          this.registration = undefined;
          this.options.onStatus?.("revoked");
          return;
        }
        if (verification.status === "valid" && server && serverNow) {
          const serviceOrigin = deviceServiceOrigin(credential, this.options, server);
          credential = await this.options.credentials.rememberServer(credential, origin, server, credential.serviceOrigin ?? serviceOrigin);
          if (this.abort.signal.aborted) return;
          this.identity = { credential, key };
          this.number = deviceNumber;
          this.workspaceEntry = deviceWorkspaceUrl(credential, serviceOrigin, deviceNumber, profileNumber);
          this.profile = { name: "在线用户", ...(account ?? this.profile), origin: serviceOrigin };
          // HTTPS can work even while a proxy blocks the WebSocket upgrade.
          preferred = server.origins[(server.origins.indexOf(origin) + 1) % server.origins.length]!;
          await this.connect(credential, key, serverNow, () => { preferred = origin; onlineAt = Date.now(); this.options.onStatus?.("online"); });
        }
        else if (verification.status === "account_disabled") this.options.onStatus?.("account_disabled");
        else if (verification.valid === null) this.options.onError?.(new Error(verification.message));
      } catch (error) { if (!this.abort.signal.aborted) this.options.onError?.(error); }
      finally {
        this.rtc?.close(); this.rtc = undefined;
        this.peer?.close(); this.peer = undefined; this.socket?.terminate(); this.socket = undefined;
        this.bridge?.close(); this.bridge = undefined;
      }
      if (this.abort.signal.aborted) break;
      this.options.onStatus?.("offline");
      failures = onlineAt && Date.now() - onlineAt > 30_000 ? 0 : Math.min(failures + 1, 6);
      await delay(reconnectDelay(failures, this.serverDelay), undefined, { signal: this.abort.signal }).catch(() => undefined);
    }
    this.options.onStatus?.("stopped");
  }
  private async connect(credential: DeviceCredential, key: Awaited<ReturnType<typeof importJWK>>, serverNow: () => number, online: () => void): Promise<void> {
    const url = new URL("/device/connect", credential.origin); url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const random = clientNonce();
    const socket = this.socket = new WebSocket(url, { headers: { [CLOUD_CHALLENGE_HEADER]: random },
      maxPayload: MAX_FRAME_BYTES, perMessageDeflate: false, handshakeTimeout: 10_000 });
    socket.on("error", () => undefined);
    socket.once('unexpected-response', (_request, response) => {
      this.serverDelay = retryAfterMs(typeof response.headers['retry-after'] === 'string' ? response.headers['retry-after'] : undefined);
      response.resume(); socket.terminate();
    });
    const disconnected = new AbortController();
    socket.once("close", () => disconnected.abort(new Error("Cloud device connection closed.")));
    const handshake = AbortSignal.any([this.abort.signal, disconnected.signal, AbortSignal.timeout(12_000)]);
    const first = once(socket, "message", { signal: handshake });
    void first.catch(() => undefined);
    await once(socket, "open", { signal: handshake });
    const [bytes] = await first;
    const value = challenge.parse(JSON.parse(String(bytes)));
    verifyCloud(value.server, { audience: credential.origin + "/device/connect", clientNonce: random, nonce: value.nonce },
      credential.server, this.options.development);
    const proof = await signDeviceProof(key, credential.origin + "/device/connect", credential.deviceId, value.nonce, serverNow());
    const authenticated = once(socket, "message", { signal: handshake });
    socket.send(JSON.stringify({ type: "authenticate", protocol: WORKSPACE_PROTOCOL_VERSION, deviceId: credential.deviceId, proof }));
    const [confirmation] = await authenticated;
    this.supportsDeviceName = ready.parse(JSON.parse(String(confirmation))).capabilities.includes("device-name");
    this.publishedName = undefined;
    const bridge = this.bridge = new LocalWorkspaceBridge(this.options.target, this.options.basePath, this.options.registry,
      { origin: deviceServiceOrigin(credential, this.options), accountId: credential.accountId, profileId: credential.profileId,
        prefix: "/api/devices/" + credential.deviceId + "/profiles/" + encodeURIComponent(credential.profileId) });
    let leaseUntil = Date.now() + DEVICE_LEASE_MS;
    const lease = setInterval(() => { if (Date.now() >= leaseUntil) { this.rtc?.close(); bridge.close(); socket.terminate(); } }, 1000); lease.unref();
    socket.on("ping", () => { leaseUntil = Date.now() + DEVICE_LEASE_MS; });
    const rtc = this.rtc = new RtcHost(stream => {
      if (Date.now() >= leaseUntil) throw new Error("Cloud authorization lease expired.");
      return bridge.dispatch(stream);
    });
    this.peer = new MultiplexPeer(socket, stream => stream.metadata.kind === "http" && stream.metadata.method === "POST"
      && stream.metadata.path === "/connection/offer" ? rtc.offer(stream) : bridge.dispatch(stream),
      (id, expiresAt) => { rtc.revokeSession(id); bridge.revokeSession(id, expiresAt); });
    this.syncDeviceName();
    online();
    try { await once(socket, "close", { signal: this.abort.signal }); }
    finally { clearInterval(lease); }
  }
  async close(): Promise<void> {
    this.abort.abort(); this.rtc?.close(); this.peer?.close(); this.socket?.terminate(); this.bridge?.close();
    await this.running;
  }
}
