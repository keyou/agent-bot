import { hostname } from "node:os";
import { cloudServerOrigin } from "../config/connection.js";
import { DeviceClient, type DeviceClientOptions } from "./DeviceClient.js";
import { enrollDevice, type DeviceLoginResult } from "./DeviceEnrollment.js";
import { logoutDevice } from "./DeviceLogout.js";
import { guestWishRequest, type WishRequest } from "../protocol/WorkspaceWishes.js";
/** A running Profile can change registrations. Each relay client owns one login and its retries. */
export class DeviceConnection {
  private client?: DeviceClient;
  private pending = Promise.resolve();
  private closed = false;
  private enrollment?: { owner: AbortSignal; url: Promise<string>; cancel: AbortController; done: Promise<void> };
  private signingOut?: Promise<void>;

  constructor(private readonly options: DeviceClientOptions & {onLogout?:(origin:string)=>Promise<void>}) {}

  get workspaceUrl(): string | undefined {
    return this.client?.workspaceUrl;
  }
  get deviceName(): string | undefined {
    return this.options.deviceName?.() ?? this.client?.deviceName;
  }
  syncDeviceName(): void { this.client?.syncDeviceName(); }
  get deviceNumber(): string | undefined {
    return this.client?.deviceNumber;
  }

  get registeredDeviceId(): string | undefined {
    return this.client?.registeredDeviceId;
  }
  get online(): boolean {
    return this.client?.online === true && !this.signingOut;
  }

  get accountId(): string | undefined {
    return this.client?.accountId;
  }

  get loginState() {
    const account = this.client?.account;
    return { signedIn: !!this.client?.registeredDeviceId, pending: !!this.enrollment, ...(account && { account }) };
  }

  async beginLogin(owner: AbortSignal): Promise<string> {
    await this.pending;
    owner.throwIfAborted();
    if (this.closed || this.signingOut) throw new Error("设备正在断开连接，请稍后重试。");
    if (this.enrollment) {
      if (this.enrollment.owner === owner) return this.enrollment.url;
      throw new Error("另一工作台正在登录，请在原页面完成授权或取消。");
    }
    if (this.loginState.signedIn) throw new Error("本机已登录，请先退出登录。");
    const { server, profileId, credentials, development } = this.options;
    const cancel = new AbortController();
    // Return only the consent link. Polling and credential storage stay on this host.
    let ready!: (url: string) => void;
    let fail!: (error: Error) => void;
    const url = new Promise<string>((resolve, reject) => { ready = resolve; fail = reject; });
    const done = enrollDevice({
      origin: cloudServerOrigin(server, development), profileId, credentials, development, source: "workspace",
      name: hostname().slice(0, 100), signal: AbortSignal.any([owner, cancel.signal]),
      onVerification: value => ready(value.url),
    }).then(async result => {
      if (result.warning) this.options.onError?.(new Error(result.warning));
      await this.reload(result);
    }).catch(error => {
      fail(new Error("无法发起设备登录，请检查服务地址和本机登录状态。"));
      if (!cancel.signal.aborted && !owner.aborted) this.options.onError?.(error);
    }).finally(() => { this.enrollment = undefined; });
    this.enrollment = { owner, url, cancel, done };
    return url;
  }

  async cancelLogin(owner: AbortSignal): Promise<void> {
    const request = this.enrollment;
    if (request?.owner !== owner) return;
    request.cancel.abort();
    await request.done;
  }

  async wishes(input: WishRequest, owner: AbortSignal, accountId?: string): Promise<{ status: number; data?: unknown }> {
    const signal = AbortSignal.any([owner, AbortSignal.timeout(45_000)]);
    if (this.closed || this.signingOut) return { status: 403 };
    if (this.client?.registeredDeviceId) return this.client.wishes(input, signal, accountId);
    if (accountId || !guestWishRequest(input)) return { status: 403 };
    const origin = cloudServerOrigin(this.options.server, this.options.development);
    const response = await fetch(origin + "/api/wishes/public", {
      method: "POST", redirect: "error", signal, headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    if (!response.ok) { await response.body?.cancel(); return { status: response.status }; }
    return { status: 200, data: await response.json() };
  }
  async logout(): Promise<void> {
    await this.pending;
    if (this.signingOut) return this.signingOut;
    if (this.closed || this.enrollment) throw new Error("设备正在切换登录状态，请稍后重试。");
    const id = this.client?.registeredDeviceId;
    if (!id) return;
    const origin=this.client?.account?.origin??cloudServerOrigin(this.options.server,this.options.development);
    this.signingOut = logoutDevice(this.options.credentials, this.options.development, id)
      .then(() => this.reload()).then(()=>this.options.onLogout?.(origin)).finally(() => { this.signingOut = undefined; });
    return this.signingOut;
  }

  reload(login?: DeviceLoginResult): Promise<void> {
    const change = this.pending.then(async () => {
      await this.client?.close();
      this.client = undefined;
      if (this.closed || !await this.options.credentials.exists()) return;
      const client = new DeviceClient(this.options);
      await client.start(login);
      this.client = client;
    });
    // Return the error to this caller without blocking a subsequent login.
    this.pending = change.catch(() => undefined);
    return change;
  }

  async close(): Promise<void> {
    this.closed = true;
    this.enrollment?.cancel.abort();
    await this.enrollment?.done;
    await this.signingOut?.catch(() => undefined);
    await this.pending;
    await this.client?.close();
    this.client = undefined;
  }
}
