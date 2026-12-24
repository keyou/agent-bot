import { expect, test, vi } from "vitest";
import { WorkspaceSuggestions } from "../../src/local-files/WorkspaceSuggestions.js";

test("draft suggestions use a 30 second deadline and can retry after timeout", async () => {
  const suggestions = new WorkspaceSuggestions();
  const reader = new AbortController(), deadline = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
  try {
    const request = suggestions.request("a", "turn", reader.signal, () => new Promise<string>(() => {}));
    expect(timeout).toHaveBeenCalledWith(30_000);
    deadline.abort();
    expect(await request).toBeUndefined();
    expect(await suggestions.request("a", "turn", reader.signal, async () => "retry")).toBe("retry");
  } finally { timeout.mockRestore(); }
});

test("draft suggestions share queued work and run different tasks in bounded FIFO order", async () => {
  const suggestions = new WorkspaceSuggestions();
  const started: string[] = [];
  const finish = new Map<string, (text: string) => void>();
  const ask = (task: string, reader = new AbortController()) =>
    suggestions.request(task, task + "-turn", reader.signal, () => new Promise(resolve => {
      started.push(task);
      finish.set(task, resolve);
    }));
  const first = ask("a"), second = ask("b"), reader = new AbortController();
  const waiting = ask("c", reader), shared = ask("c"), last = ask("d");
  expect(started).toEqual(["a", "b"]);
  reader.abort();
  finish.get("b")!("B");
  expect(await second).toBe("B");
  expect(started).toEqual(["a", "b", "c"]);
  finish.get("a")!("A");
  expect(await first).toBe("A");
  expect(started).toEqual(["a", "b", "c", "d"]);
  finish.get("c")!("C");
  finish.get("d")!("D");
  expect(await shared).toBe("C");
  expect(await last).toBe("D");
  await waiting;
});

test("draft suggestions skip abandoned waiters and release slots on cancellation or failure", async () => {
  const suggestions = new WorkspaceSuggestions();
  const reader = new AbortController(), disconnected = new AbortController();
  const hold = () => new Promise<string>(() => {});
  const a = suggestions.request("a", "a", reader.signal, hold);
  const b = suggestions.request("b", "b", reader.signal, hold);
  const skipped = vi.fn(async () => "stale");
  const c = suggestions.request("c", "c", disconnected.signal, skipped);
  const d = suggestions.request("d", "d", reader.signal, skipped);
  const e = suggestions.request("e", "e", reader.signal, async () => { throw new Error("failed"); });
  const f = suggestions.request("f", "f", reader.signal, async () => "ready");
  disconnected.abort();
  suggestions.cancel("d");
  expect(await Promise.all([c, d])).toEqual([undefined, undefined]);
  suggestions.cancel("a");
  await expect(e).rejects.toThrow("failed");
  expect(await f).toBe("ready");
  suggestions.cancel();
  expect(await Promise.all([a, b])).toEqual([undefined, undefined]);
  expect(skipped).not.toHaveBeenCalled();
});
