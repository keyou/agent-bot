import { once } from "node:events";

export interface OptionalConnector {
  start(signal: AbortSignal): Promise<void>;
  stop(): void;
}

const attemptTimeoutMs = 8_000;
const retryDelays = [1_000, 2_000];

export class ConnectorLifecycle {
  private readonly abort = new AbortController();
  private startup?: Promise<void>;
  status: "idle" | "connecting" | "online" | "retrying" | "failed" | "stopped" = "idle";

  constructor(private readonly connector: OptionalConnector, private readonly options: {
    connected(): Promise<void>;
    onError(error: unknown): void;
  }) {}

  start(): Promise<void> {
    return this.startup ??= this.connect();
  }

  async runInBackground(): Promise<void> {
    while (!this.abort.signal.aborted) {
      await this.start();
      if (this.status !== "failed") return;
      await this.waitForRetry(60_000);
      this.startup = undefined;
    }
  }

  private async connect(): Promise<void> {
    for (let attempt = 0; !this.abort.signal.aborted; attempt++) {
      this.status = "connecting";
      try {
        await this.tryConnect();
      } catch (error) {
        if (this.abort.signal.aborted) return;
        this.connector.stop();
        this.options.onError(error);
        const wait = retryDelays[attempt];
        if (wait === undefined) {
          this.status = "failed";
          return;
        }
        this.status = "retrying";
        await this.waitForRetry(wait);
        continue;
      }
      if (this.abort.signal.aborted) return;
      this.status = "online";
      // Sending a startup card must not delay readiness or restart a healthy connection.
      void Promise.resolve().then(() => this.options.connected()).catch(error => this.options.onError(error));
      return;
    }
  }

  private waitForRetry(ms: number): Promise<void> {
    return new Promise(resolve => {
      const finish = () => {
        clearTimeout(timer);
        this.abort.signal.removeEventListener("abort", finish);
        resolve();
      };
      const timer = setTimeout(finish, ms);
      this.abort.signal.addEventListener("abort", finish, { once: true });
    });
  }

  private async tryConnect(): Promise<void> {
    const timeout = new AbortController();
    const signal = AbortSignal.any([this.abort.signal, timeout.signal]);
    const timer = setTimeout(() => timeout.abort(new Error("Connector startup timed out.")), attemptTimeoutMs);
    try {
      await Promise.race([
        once(signal, "abort").then(() => { throw signal.reason; }),
        this.connector.start(signal),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  stop(): void {
    if (this.abort.signal.aborted) return;
    this.abort.abort();
    this.status = "stopped";
    this.connector.stop();
  }
}
