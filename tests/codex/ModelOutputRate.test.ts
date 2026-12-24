import { expect, test, vi } from "vitest";
import { ModelOutputRate } from "../../src/codex/ModelOutputRate.js";

test("joining a turn takes a fresh baseline and excludes approval time", () => {
  const clock = vi.spyOn(performance, "now").mockReturnValue(30_000);
  try {
    const rate = new ModelOutputRate();
    const ids = { sessionId: "s", turnId: "turn" };
    expect(rate.sample(500, 90_000)).toBeUndefined();
    clock.mockReturnValue(31_000);
    rate.observe({ ...ids, type: "approval_requested", request: { id: "r", title: "Allow?", options: [] } });
    clock.mockReturnValue(51_000);
    rate.observe({ ...ids, type: "approval_resolved", requestId: "r", decision: "accept" });
    clock.mockReturnValue(52_000);
    expect(rate.sample(70, 90_070)).toBe(35);
  } finally { clock.mockRestore(); }
});

test("missing output counts and short samples never produce an initial spike", () => {
  const clock = vi.spyOn(performance, "now").mockReturnValue(10);
  try {
    const rate = new ModelOutputRate(0);
    expect(rate.sample(undefined, undefined)).toBeUndefined();
    expect(rate.sample(12, 100)).toBeUndefined();
    clock.mockReturnValue(2_000);
    expect(rate.sample(30, undefined)).toBeUndefined();
    expect(rate.sample(10, 140)).toBe(26);
  } finally { clock.mockRestore(); }
});
