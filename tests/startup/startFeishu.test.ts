import { describe, expect, test, vi } from "vitest";
import { createFeishuLifecycle } from "../../src/startup/startFeishu.js";

describe("startFeishu", () => {
  test("waits for the first connection but does not wait for a startup card", async () => {
    const order: string[] = [];
    const startedAt = new Date("2026-07-15T05:45:00.000Z");
    let connected!: () => void;
    const connection = new Promise<void>(resolve => { connected = resolve; });

    const lifecycle = createFeishuLifecycle(
      { start: async () => { order.push("connector"); await connection; }, stop: vi.fn() },
      {
        notify: async (received, reason, restartTargets) => {
          expect(received).toBe(startedAt);
          expect(reason).toBe("test restart");
          expect(restartTargets).toEqual([{ contextKey: "chat_id:scheduled" }]);
          order.push("notification");
          await new Promise<void>(() => {});
        },
      },
      startedAt,
      "test restart",
      [{ contextKey: "chat_id:scheduled" }],
    );

    const ready = lifecycle.start().then(() => order.push("ready"));
    expect(order).toEqual(["connector"]);
    connected();
    await ready;
    expect(order).toEqual(["connector", "notification", "ready"]);
    lifecycle.stop();
  });

  test("startup notification failure leaves the core and connected ingress available", async () => {
    const onError = vi.fn(), start = vi.fn(async () => undefined);

    const lifecycle = createFeishuLifecycle(
      { start, stop: vi.fn() },
      { notify: async () => { throw new Error("delivery failed"); } },
      new Date("2026-07-15T05:45:00.000Z"),
      "test restart",
      [],
      onError,
    );

    await lifecycle.start();
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: "delivery failed" })));
    expect(lifecycle.status).toBe("online");
    expect(start).toHaveBeenCalledOnce();
    lifecycle.stop();
  });
});
