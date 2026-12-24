import type { AgentEvent } from "../runtime/types.js";

/** Average output rate at usage-report boundaries, excluding observed waits. */
export class ModelOutputRate {
  private readonly waits = new Set<string>();
  private pausedAt?: number;
  private previous?: number;
  private output = 0;

  constructor(private startedAt?: number) {}

  observe(event: AgentEvent): void {
    switch (event.type) {
      case "model_queue_updated":
        this.wait("queue", event.queue.state !== "ready");
        break;
      case "tool_started":
      case "tool_updated":
        this.wait("tool:" + event.tool.id, event.tool.status === "running");
        break;
      case "approval_requested":
        this.wait("approval:" + event.request.id, true);
        break;
      case "approval_resolved":
        this.wait("approval:" + event.requestId, false);
        break;
    }
  }

  private wait(key: string, active: boolean): void {
    if (active) {
      this.pausedAt ??= performance.now();
      this.waits.add(key);
    } else if (this.waits.delete(key) && !this.waits.size) {
      if (this.startedAt !== undefined) this.startedAt += performance.now() - this.pausedAt!;
      this.pausedAt = undefined;
    }
  }

  sample(last: number | undefined, cumulative: number | undefined): number | undefined {
    if (last === undefined || cumulative === undefined || last > cumulative) return;
    const delta = this.previous === undefined ? last : cumulative - this.previous;
    if (delta < 0) return;
    this.previous = cumulative;
    const now = this.pausedAt ?? performance.now();
    // When joining a running turn, the first report only establishes a baseline.
    if (this.startedAt === undefined) {
      this.startedAt = now;
      return;
    }
    if (!delta) return;
    this.output += delta;
    const elapsed = now - this.startedAt;
    return elapsed >= 1_000 ? this.output * 1_000 / elapsed : undefined;
  }
}
