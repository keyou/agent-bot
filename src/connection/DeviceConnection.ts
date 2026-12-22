import { DeviceClient, type DeviceClientOptions } from "./DeviceClient.js";

/** A running Profile can change registrations. Each relay client owns one login and its retries. */
export class DeviceConnection {
  private client?: DeviceClient;
  private pending = Promise.resolve();
  private closed = false;

  constructor(private readonly options: DeviceClientOptions) {}

  get workspaceUrl(): string | undefined {
    return this.client?.workspaceUrl;
  }

  reload(): Promise<void> {
    const change = this.pending.then(async () => {
      await this.client?.close();
      this.client = undefined;
      if (this.closed || !await this.options.credentials.exists()) return;
      const client = new DeviceClient(this.options);
      await client.start();
      this.client = client;
    });
    // Return the error to this caller without blocking a subsequent login.
    this.pending = change.catch(() => undefined);
    return change;
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.pending;
    await this.client?.close();
    this.client = undefined;
  }
}
