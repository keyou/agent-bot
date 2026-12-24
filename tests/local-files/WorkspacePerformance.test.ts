import { afterEach, expect, it, vi } from "vitest";

async function monitor() {
  vi.resetModules();
  vi.useFakeTimers();
  const page = new EventTarget();
  const frames: (() => void)[] = [];
  let time = 100;
  const browser = {
    performance: { now: () => time },
    requestAnimationFrame: (callback: () => void) => frames.push(callback),
    agentBotPerformance: undefined as unknown as { recent(kind?: string): Record<string, unknown>[] },
  };
  vi.stubGlobal("document", page);
  vi.stubGlobal("window", browser);
  // @ts-expect-error The browser module is JavaScript; type its test boundary below.
  const metrics = await import("../../assets/workspace-performance.js") as {
    measureSwitch(nav: { inputTime?: number; href?: string }, signal: AbortSignal, count: number, loading: boolean): {
      request(cached: boolean): void;
      headers(): void;
      response(data: { serverMs: number; turns: unknown[] }): void;
      complete(success: boolean, visible: boolean): void;
    } | undefined;
    measureResize(panel: string, stamp: number): {
      frame(time: number): void;
      applied(): void;
      end(released: boolean, time: number): void;
    } | undefined;
  };
  return {
    ...metrics, page, frames, recent: browser.agentBotPerformance.recent,
    at(ms: number) { time = ms; },
    paint(ms: number) {
      time = ms;
      frames.splice(0).forEach(callback => callback());
      vi.runOnlyPendingTimers();
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("separates a warm switch's visible frame from the refreshed conversation and response phases", async () => {
  const m = await monitor();
  const switchTask = m.measureSwitch({ inputTime: 90 }, new AbortController().signal, 24, true)!;
  m.at(120); switchTask.request(true);
  m.paint(135);
  m.at(500); switchTask.headers();
  m.at(700); switchTask.response({ serverMs: 115, turns: Array(4) });
  m.at(760); switchTask.complete(true, true);
  expect(m.recent()).toHaveLength(0);
  m.paint(810);
  expect(m.recent("switch")).toMatchObject([{
    result: "ok", cached: true, previousTurns: 24, loadingOlder: true, inputDelayMs: 10,
    firstPaintMs: 45, totalMs: 720, beforeRequestMs: 20, requestMs: 580,
    waitHeadersMs: 380, bodyMs: 200, serverMs: 115, renderMs: 60,
  }]);
  m.at(1135);
  const next = new AbortController();
  m.measureSwitch({}, next.signal, 4, false);
  next.abort();
  expect(m.recent()[1]).toMatchObject({ dwellMs: 1000, result: "cancelled" });
});

it("drops background samples, bounds the history and does not retain task metadata", async () => {
  const m = await monitor();
  const abort = new AbortController();
  m.measureSwitch({}, abort.signal, 4, false)!.request(true);
  m.page.dispatchEvent(new Event("visibilitychange"));
  abort.abort(); m.paint(10000);
  expect(m.recent()).toHaveLength(0);
  for (let i = 0; i < 70; i++) {
    m.measureSwitch({ href: "private" }, new AbortController().signal, i, false)!.complete(false, false);
  }
  const history = m.recent();
  expect(history).toHaveLength(64);
  expect(history[0].previousTurns).toBe(6);
  expect(JSON.stringify(history)).not.toContain("private");
  expect(m.frames).toHaveLength(0);
});

it("counts only active resize frames and reports pointer lag separately from layout work", async () => {
  const m = await monitor();
  const drag = m.measureResize("sidebar", 95)!;
  drag.frame(98); m.at(103); drag.applied(); m.paint(116);
  expect(m.frames).toHaveLength(0);
  m.at(2100); drag.frame(2060); m.at(2160); drag.applied(); m.paint(2180);
  drag.end(true, 2180); m.paint(2200);
  expect(m.recent("resize")).toMatchObject([{
    panel: "sidebar", frames: 2, over33: 1, over50: 1, maxFrameMs: 80, avgFrameMs: 48,
    maxInputWaitMs: 40, maxApplyMs: 60, releaseMs: 20,
  }]);
  expect(m.frames).toHaveLength(0);
});
