import { expect, test, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { WorkspaceInputPredictions, type PredictionInput } from "../../src/local-files/WorkspaceInputPredictions.js";
import type { PredictionCursor } from "../../src/local-files/WorkspaceSuggestions.js";

function fixture(output = "检查一下") {
  const pool = new WorkspaceInputPredictions();
  const page = randomUUID(), grant = new AbortController();
  const threads: ReturnType<typeof thread>[] = [];
  const thread = () => {
    const stop = new AbortController();
    let listener: ((method:string, data:unknown) => void) | undefined;
    let id = 0;
    function complete(status = "completed") {
      listener?.("turn/completed",{turn:{id:String(id), status, items:[{type:"agentMessage", text:output}]}});
    }
    return {
      signal:stop.signal, complete,
      onNotification(fn:typeof listener) { listener = fn; return () => { listener = undefined; }; },
      start:vi.fn(async (_prompt:string,_images?:readonly string[]) => {
        id++;
        if (!hold) queueMicrotask(() => complete());
        return String(id);
      }),
      interrupt:vi.fn(async () => { complete("interrupted"); }),
      close:vi.fn(async () => stop.abort()),
    };
  };
  let revision = 0, hold = false;
  const source = {
    modelKey:"test",
    history:async (cursor?: PredictionCursor) => cursor ? {cursor} : {
      cursor:{turn:"one",rows:new Set(["prompt"])},context:{history:[{user:["正式消息"]}]},
    },
    open:async () => {
      const created = thread();
      threads.push(created);
      return {thread:created,vision:true};
    },
  };
  const send = (input:Partial<PredictionInput>) => pool.request(
    {page,revision:++revision,action:"predict",...input},grant.signal,grant.signal,source);
  return {pool,send,threads,grant,hold:(value:boolean) => { hold = value; }};
}

test.each([
  ["切换模型时弹窗会跳动","，也就是说，切换模型时弹窗会跳动。",null],
  ["任务切换太慢","，切换任务的时候真的很慢。",null],
  ["保留用户的草稿","，这一点非常重要！",null],
  ["设置页太丑了","NONE",null],
  ["为什","么","么"],
  ["为什么切换","为什么切换模型时弹窗会跳动？","模型时弹窗会跳动？"],
  ["任务切换太慢","，切换任务时不要清空列表","，切换任务时不要清空列表"],
  ["以前等待 5 秒","，现在等待 15 秒","，现在等待 15 秒"],
  ["检查文件"," file.ts"," file.ts"],
  ["检查 Config.ts"," 和 config.ts"," 和 config.ts"],
  ["先从 A 切到 B","，再从 B 切到 A","，再从 B 切到 A"],
])("prediction for %s keeps only a useful continuation: %s",async (draft,output,expected) => {
  const {pool,send,threads} = fixture(output);
  try {
    expect(await send({task:"a",draft})).toMatchObject({text:expected});
    expect(threads[0]!.start).toHaveBeenCalledOnce();
  } finally { pool.close(); }
});

test("warm prediction threads follow the first send, stay open while selected, then expire 30 minutes after leaving",async () => {
  vi.useFakeTimers({toFake:["setTimeout","clearTimeout"]});
  const {pool,send,threads} = fixture();
  const request = randomUUID(), task = "sess_"+request.replaceAll("-","");
  const minutes = (n:number) => vi.advanceTimersByTimeAsync(n * 60_000);
  try {
    await send({draftTask:{request,agent:"test"},draft:"第一次"});
    for (let i=0;i<12;i++) await send({task,draft:"编辑"+i});
    await minutes(60);
    expect(threads).toHaveLength(1);
    expect(threads[0]!.close).not.toHaveBeenCalled();
    await send({action:"focus",task:"second"});
    await minutes(29);
    await send({action:"focus",task});
    await minutes(40);
    expect(threads[0]!.close).not.toHaveBeenCalled();
    await send({action:"focus",task:"second"});
    await minutes(30);
    expect(threads[0]!.close).toHaveBeenCalledOnce();
    await send({task,draft:"返回"});
    expect(threads).toHaveLength(2);
  } finally { pool.close(); vi.useRealTimers(); }
});

test("prediction sends a thumbnail once, reports removal and never includes ordinary file bytes",async () => {
  const {pool,send,threads,grant} = fixture();
  const image = {id:"one",name:"test.jpg",size:100,type:"image/jpeg",kind:"image" as const};
  const file = {id:"two",name:"note.txt",size:103,type:"text/plain",kind:"file" as const};
  const url = "data:image/jpeg;base64,/9j/aW1n";
  const input = {task:"test",attachments:[image,file],images:[{id:"one",url},{id:"two",url}]};
  try {
    await send(input);
    await send({...input,draft:"怎么"});
    await send({task:"test",attachments:[file]});
    const calls = threads[0]!.start.mock.calls;
    expect(calls.map(call => call[1])).toEqual([[url],[],[]]);
    expect(JSON.parse(calls[2]![0])).toMatchObject({removed:["one"],attachments:[file]});
    expect(threads).toHaveLength(1);
    grant.abort();
    await Promise.resolve();
    expect(threads[0]!.close).toHaveBeenCalledOnce();
  } finally { pool.close(); }
});

test("an unchanged draft keeps waiting for the model even beyond the old deadlines",async () => {
  vi.useFakeTimers({toFake:["setTimeout","clearTimeout"]});
  const timeout = vi.spyOn(AbortSignal,"timeout").mockImplementation(ms => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(),ms);
    return controller.signal;
  });
  const {pool,send,threads,hold} = fixture();
  try {
    await send({task:"a",action:"prepare"});
    hold(true);
    const answer = send({task:"a",draft:"帮我"});
    await vi.advanceTimersByTimeAsync(60_000);
    expect(threads[0]!.start).toHaveBeenCalledOnce();
    expect(threads[0]!.interrupt).not.toHaveBeenCalled();
    threads[0]!.complete();
    expect(await answer).toMatchObject({text:"检查一下"});
  } finally { pool.close(); timeout.mockRestore(); vi.useRealTimers(); }
});

test("a newer draft interrupts the old turn without racing its response or reopening the thread",async () => {
  const {pool,send,threads,hold} = fixture();
  try {
    await send({action:"prepare",task:"a"});
    hold(true);
    const old = send({task:"a",draft:"第一句"});
    await vi.waitFor(() => expect(threads[0]!.start).toHaveBeenCalledOnce());
    hold(false);
    const latest = send({task:"a",draft:"改写"});
    expect(await old).toBeUndefined();
    expect(await latest).toMatchObject({text:"检查一下"});
    expect(threads).toHaveLength(1);
    expect(threads[0]!.interrupt).toHaveBeenCalledWith("1");
    expect(threads[0]!.start).toHaveBeenCalledTimes(2);
    const calls = threads[0]!.start.mock.calls;
    expect(calls[0]![0]).toContain("正式消息");
    expect(JSON.parse(calls[1]![0])).toEqual({draft:"改写",attachments:[],removed:[],imageIds:[]});
  } finally { pool.close(); }
});
