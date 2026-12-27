import { expect, test, vi } from "vitest";
import { SuggestionThreads, WorkspaceSuggestions } from "../../src/local-files/WorkspaceSuggestions.js";

function suggestionPool(padding = "") {
  let focused = ["a"];
  const pool = new SuggestionThreads(id => focused.includes(id));
  const threads: ReturnType<typeof create>[] = [];
  const create = () => {
    const stop = new AbortController();
    return {
      signal:stop.signal, stop, close:vi.fn(async () => stop.abort()),
      sample:vi.fn(async (_prompt:string) => "请验证这个结果"),
      onNotification:() => () => {}, start:vi.fn(async () => "turn"), interrupt:vi.fn(async () => {}),
    };
  };
  const open = async () => {
    const thread = create();
    threads.push(thread);
    return thread;
  };
  type Source = Parameters<SuggestionThreads["generate"]>[0];
  const generate = (id:string, head:number, modelKey="model", runtime:Source["open"]=open) => pool.generate({
    task:{localSessionId:id,agentName:"test",contextKey:id,cwd:"",status:"ready",createdAt:"",updatedAt:""},
    turn:String(head),modelKey,record:vi.fn(),open:runtime,
    store:{visitWorkspaceMessages:async (_tasks,visit,_,limit=20) => {
      for (let n=head;n>0 && head-n<limit;n--) {
        if (visit(id,String(n),[{row:"prompt",text:id+"-request-"+n},{row:"answer",text:"answer-"+n+padding}]) === false) break;
      }
    }},
  },new AbortController().signal);
  return {pool,threads,generate,focus(...ids:string[]) {
    focused = ids;
    for (const id of ids) pool.touch(id);
  }};
}

test("suggestion threads survive days away, stay isolated and recover after disconnect",async () => {
  vi.useFakeTimers({toFake:["setTimeout","clearTimeout"]});
  const {pool,threads,generate,focus} = suggestionPool();
  const minutes = (n:number) => vi.advanceTimersByTimeAsync(n * 60_000);
  try {
    await generate("a",1);
    await minutes(60);
    focus("b");
    await generate("b",1);
    await minutes(48*60);
    focus("a");
    await minutes(24*60);
    expect(threads[1]!.close).not.toHaveBeenCalled();
    await generate("a",2);
    expect(threads).toHaveLength(2);
    expect(threads[0]!.sample.mock.calls[1]![0]).not.toContain("a-request-1");
    expect(threads[1]!.sample.mock.calls[0]![0]).not.toContain("a-request");
    threads[0]!.stop.abort();
    await generate("a",3);
    expect(threads[2]!.sample.mock.calls[0]![0]).toContain("a-request-1");
    await generate("a",4,"changed");
    expect(threads[2]!.close).toHaveBeenCalledOnce();
    expect(threads[3]!.sample.mock.calls[0]![0]).toContain("a-request-1");
  } finally { pool.close(); vi.useRealTimers(); }
});

test("suggestion threads evict the least recently used inactive task after 32, including cached visits",async () => {
  const {pool,threads,generate,focus} = suggestionPool();
  try {
    focus("t0","t1");
    for (let i=0;i<32;i++) await generate("t"+i,1);
    await generate("t2",2);
    pool.touch("t3");
    expect(threads.every(thread => !thread.signal.aborted)).toBe(true);
    await generate("t32",1);
    expect(threads[4]!.close).toHaveBeenCalledOnce();
    expect(threads.filter(thread => !thread.signal.aborted)).toHaveLength(32);
    await generate("t4",2);
    expect(threads[5]!.close).toHaveBeenCalledOnce();
    expect(threads[33]!.sample.mock.calls[0]![0]).toContain("t4-request-1");
    await generate("t0",2);
    expect(threads[0]!.sample.mock.calls[1]![0]).not.toContain("t0-request-1");
    expect(threads[1]!.close).not.toHaveBeenCalled();
  } finally { pool.close(); }
});

test("a background suggestion cannot displace any of 32 selected tasks",async () => {
  const {pool,threads,generate,focus} = suggestionPool();
  try {
    const ids = Array.from({length:32},(_,i) => "tab-"+i);
    focus(...ids);
    for (const id of ids) await generate(id,1);
    expect(await generate("background",1)).toMatchObject({text:"请验证这个结果"});
    await vi.waitFor(() => expect(threads[32]!.close).toHaveBeenCalledOnce());
    expect(threads.slice(0,32).every(thread => !thread.signal.aborted)).toBe(true);
  } finally { pool.close(); }
  await vi.waitFor(() => expect(threads.every(thread => thread.signal.aborted)).toBe(true));
});

test("a busy suggestion thread survives cache pressure even after its tab leaves",async () => {
  const {pool,threads,generate} = suggestionPool();
  let finish!: (answer:string) => void;
  try {
    await generate("busy",1);
    threads[0]!.sample.mockImplementationOnce(() => new Promise(resolve => {finish = resolve;}));
    const pending = generate("busy",2);
    for (let i=0;i<32;i++) await generate("t"+i,1);
    expect(threads[1]!.close).toHaveBeenCalledOnce();
    finish("继续检查");
    expect(await pending).toMatchObject({text:"继续检查"});
    expect(threads[0]!.close).not.toHaveBeenCalled();
  } finally { pool.close(); }
});

test("a long suggestion thread restarts with recent history, then resumes incremental updates",async () => {
  const {pool,threads,generate} = suggestionPool("x".repeat(12_000));
  try {
    for (let n=21;n<=26;n++) await generate("a",n);
    expect(threads).toHaveLength(1);
    await generate("a",27);
    expect(threads[0]!.close).toHaveBeenCalledOnce();
    const prompt = threads[1]!.sample.mock.calls[0]![0];
    expect(prompt.length).toBeLessThanOrEqual(10_000);
    const {history} = JSON.parse(prompt);
    expect(history).toHaveLength(20);
    expect(history[0]).toEqual({user:["a-request-8"]});
    expect(history.at(-1).user).toEqual(["a-request-27"]);
    await generate("a",28);
    expect(JSON.parse(threads[1]!.sample.mock.calls[1]![0]).history).toHaveLength(1);
    expect(threads).toHaveLength(2);
  } finally { pool.close(); }
});

test("stateless suggestion requests keep a bounded stable prefix after a full history window",async () => {
  const {pool,generate} = suggestionPool();
  const calls:string[] = [];
  try {
    for (let n=20;n<=42;n++) await generate("a",n,"native",{
      revision:"rev",generate:async input => { calls.push(input.text); return {text:"NONE",usage:undefined}; },
    });
    expect(calls[2]!.startsWith(calls[1]!)).toBe(true);
    for (const [index,text] of calls.entries()) {
      expect(text.length).toBeLessThanOrEqual(10_000);
      expect(text.match(/a-request-/g)!.length).toBeLessThanOrEqual(20);
      expect(text).toContain("a-request-"+(index+20));
    }
  } finally { pool.close(); }
});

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
