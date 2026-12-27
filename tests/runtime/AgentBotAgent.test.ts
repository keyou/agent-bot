import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { AgentBotAgent } from "../../src/runtime/AgentBotAgent.js";
import { ResponsesApiStore, responsesApiChange, responsesUrl } from "../../src/config/ResponsesApiStore.js";

test("auto discovery merges manual models, persists only a private cache and survives discovery failures", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"agentbot-models-"));
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch",fetcher);
  try {
    const store = new ResponsesApiStore(root);
    const settings = {action:"save",name:"test",url:"https://api.example.org/prefix/v1/responses",apiKey:"private"} as const;
    const initial = responsesApiChange.parse(settings);
    if (initial.action !== "save") throw Error("expected save");
    store.change(initial);
    const id = store.list()[0]!.id;
    fetcher.mockResolvedValueOnce(Response.json({data:[{id:"discovered"},{id:"both"}],has_more:true,last_id:"both"}))
      .mockResolvedValueOnce(Response.json({data:[null,{id:" "},{id:"both",reasoning:{supported_efforts:["low","max"]}}]}));
    const refresh = store.refresh(id);
    expect(store.refresh(id)).toBe(refresh);
    expect(await refresh).toBe(true);
    expect(fetcher).toHaveBeenCalledWith("https://api.example.org/prefix/v1/models",expect.objectContaining({
      redirect:"error",headers:expect.objectContaining({Authorization:"Bearer private"}),
    }));
    expect(fetcher.mock.calls[1]![0]).toBe("https://api.example.org/prefix/v1/models?after=both");
    store.change({...settings,id,models:["manual","both","manual"]});
    const list = store.list();
    expect(list[0]).toMatchObject({manualModels:["manual","both"],models:["manual","both","discovered"],
      discovered:[{id:"discovered"},{id:"both",efforts:["low","max"]}],stale:false});
    expect(fs.readFileSync(path.join(root,"responses-apis.yaml"),"utf8")).not.toContain("discovered");
    expect(fs.readFileSync(path.join(root,"data","responses-models",id+".json"),"utf8")).not.toContain("private");
    const restarted = new ResponsesApiStore(root);
    expect(restarted.list()).toEqual(list);
    expect(new AgentBotAgent(restarted).select(id,"discovered")).toBeDefined();
    for (const response of [new Response("",{status:403}),Response.json({data:[]}),new Response("bad")]) {
      fetcher.mockResolvedValueOnce(response);
      expect(await restarted.refresh(id)).toBe(false);
      expect(restarted.list()).toEqual(list);
    }
    const revision = restarted.get(id)!.revision;
    fetcher.mockResolvedValueOnce(Response.json({data:[{id:"replacement"}]}));
    expect(await restarted.refresh(id)).toBe(true);
    expect(restarted.get(id)).toMatchObject({revision,models:["manual","both","replacement"]});
    fetcher.mockResolvedValueOnce(Response.json({data:[{id:"old-key-result"}]}));
    const stale = restarted.refresh(id);
    restarted.change({...settings,id,models:["manual"],apiKey:"different"});
    expect(await stale).toBe(false);
    expect(new ResponsesApiStore(root).list()[0]).toMatchObject({models:["manual"],stale:true});
  } finally {
    vi.unstubAllGlobals();
    fs.rmSync(root,{recursive:true,force:true});
  }
});

test("an outstanding model test does not mark a replacement endpoint as unavailable",async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"agentbot-test-"));
  let respond!: (response:Response) => void;
  const delayed = new Promise<Response>(resolve => { respond = resolve; });
  const fetcher = vi.fn(() => delayed);
  vi.stubGlobal("fetch",fetcher);
  try {
    const store = new ResponsesApiStore(root);
    const settings = {action:"save",name:"api",models:["one"],url:"https://example.org"} as const;
    store.change({...settings,models:["one"]});
    const agent = new AgentBotAgent(store), id = store.list()[0]!.id;
    const signal = new AbortController().signal;
    const pending = agent.test(id,"one",signal);
    expect(await agent.test(id,"one",signal)).toMatchObject({ok:false});
    expect(fetcher).toHaveBeenCalledOnce();
    store.change({...settings,id,models:["one"],url:"https://replacement.example.org"});
    respond(new Response("",{status:404}));
    expect(await pending).toBeUndefined();
    expect(store.list()[0]!.unavailable).toEqual([]);
  } finally {
    vi.unstubAllGlobals();
    fs.rmSync(root,{recursive:true,force:true});
  }
});

test("built-in Agent reloads its profile, never forwards stale keys and refuses tool outputs", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"agentbot-api-"));
  const fetcher = vi.fn(async (_url:string, _init:RequestInit) => Response.json({output_text:"next"}));
  vi.stubGlobal("fetch",fetcher);
  try {
    const settings = {action:"save",name:"personal",url:"https://example.org/v1/",models:["one"],apiKey:"private"} as const;
    const store = new ResponsesApiStore(root);
    store.change({...settings,models:["one"]});
    const id = store.list()[0]!.id;
    const agent = new AgentBotAgent(new ResponsesApiStore(root));
    const model = agent.select(id,"one")!;
    const input = {instructions:"Answer briefly",text:"Test",images:["data:image/jpeg;base64,AA=="]};
    const signal = new AbortController().signal;
    expect(await model.generate(input,signal)).toEqual({text:"next",usage:undefined});
    const [url,init] = fetcher.mock.calls[0]!;
    expect(url).toBe("https://example.org/v1/responses");
    expect(init).toMatchObject({redirect:"error",headers:{Authorization:"Bearer private"}});
    expect(init.signal).toBe(signal);
    expect(JSON.parse(String(init.body)).input[0].content[1]).toEqual({type:"input_image",image_url:input.images[0]});
    store.change({...settings,id,models:["one"],url:"https://other.example",apiKey:"replacement"});
    await expect(model.generate(input,signal)).rejects.toThrow("changed");
    expect(fetcher).toHaveBeenCalledOnce();
    fetcher.mockResolvedValueOnce(Response.json({output:[{type:"function_call"}]}));
    await expect(agent.select(id,"one")!.generate(input,signal)).rejects.toThrow("Unexpected tool");
    expect(fetcher.mock.calls[1]![1].headers).toMatchObject({Authorization:"Bearer replacement"});
    await expect(agent.select(id,"one")!.generate(input,AbortSignal.abort())).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(responsesUrl("https://user:password@example.org")).toBeUndefined();
    expect(responsesUrl("http://example.org")).toBeUndefined();
    expect(responsesUrl("http://localhost:8080")).toBe("http://localhost:8080/v1/responses");
  } finally {
    vi.unstubAllGlobals();
    fs.rmSync(root,{recursive:true,force:true});
  }
});
