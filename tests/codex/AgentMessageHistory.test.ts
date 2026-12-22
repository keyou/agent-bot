import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { expect, test, vi } from "vitest";
import { agentMessageRepairs, repairAgentMessage } from "../../src/codex/AgentMessageHistory.js";
import { CodexProviderProxy } from "../../src/codex/CodexProviderProxy.js";
import { BridgeMessages, providerEvents, providerJson, providerRequest } from "../../src/codex/ProviderResponses.js";

const text = "已检查目录选择器。";
const sender = { author: "/root/picker", recipient: "/root" };
const header = { type: "input_text", text: "Sender: /root/picker\nPayload:\n" };
const privatePart = { type: "encrypted_content", encrypted_content: "opaque" };
const encrypted = { type: "encrypted_content", encrypted_content: text };
const message = { type: "agent_message", id: "amsg_1", ...sender, content: [header, encrypted],
  internal_chat_message_metadata_passthrough: { turn_id: "old" } };
const fixed = { ...message, content: [header, { type: "input_text", text }] };
const repairs = new Map([[message.id, { ...sender, text }]]);
const call = { type: "function_call", namespace: "collaboration", name: "send_message",
  arguments: JSON.stringify({ target: sender.recipient, message: text }) };

test("correlates only a matching child send_message across chunk boundaries without changing the rollout", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-agent-messages-"));
  const parent = path.join(home, "parent.jsonl"), child = path.join(home, "child.jsonl");
  const line = (payload: unknown) => JSON.stringify({ type: "response_item", payload }) + "\n";
  try {
    const db = new Database(path.join(home, "state_5.sqlite"));
    try {
      db.exec(`CREATE TABLE threads(id TEXT PRIMARY KEY, model_provider TEXT, agent_path TEXT, rollout_path TEXT);
        CREATE TABLE thread_spawn_edges(parent_thread_id TEXT, child_thread_id TEXT);
        INSERT INTO thread_spawn_edges VALUES ('parent','child')`);
      const insert = db.prepare("INSERT INTO threads VALUES (?, 'openai', ?, ?)");
      insert.run("parent", "/root", parent);
      insert.run("child", sender.author, child);
    } finally { db.close(); }
    const history = line({ ...message, id: "discarded" }) + '{"type":"compacted","payload":{}}\n'
      + line({ ...message, id: "other", author: "/root/other" }) + line({ ...message, id: "private", content: [privatePart] })
      + line(message) + line({ type: "message", role: "user", text: "a".repeat(9 * 1024 * 1024 - 200) });
    fs.writeFileSync(parent, history);
    fs.writeFileSync(child, line({ ...call, encrypted_content: "private" }) + line({ ...call, namespace: "other" }));
    expect((await agentMessageRepairs(home, "parent")).size).toBe(0);
    fs.appendFileSync(child, line(call) + "incomplete");
    expect(await agentMessageRepairs(home, "parent")).toEqual(repairs);
    expect((await agentMessageRepairs(home, "unrelated")).size).toBe(0);
    expect(fs.readFileSync(parent, "utf8")).toBe(history);
    fs.unlinkSync(child);
    expect((await agentMessageRepairs(home, "parent")).size).toBe(0);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test("matches the item id, sender, recipient and exact payload, retaining metadata and valid encrypted parts", () => {
  for (const override of [{id:"other"}, {author:"other"}, {recipient:"other"}, {type:"message"}, {content:[privatePart]}]) {
    const item = structuredClone({ ...message, ...override });
    expect(repairAgentMessage(item, repairs)).toBe(false);
    expect(item).toEqual({ ...message, ...override });
  }
  const item = structuredClone({ ...message, content:[header,encrypted,privatePart] });
  expect(repairAgentMessage(item, repairs)).toBe(true);
  expect(item).toEqual({ ...fixed, content:[...fixed.content,privatePart] });
  expect(repairAgentMessage(item, repairs)).toBe(false);
});

test("third-party JSON and SSE keep readable text and exclude nested opaque collaboration parts", async () => {
  const mixed = { ...message, content:[header,encrypted,privatePart] };
  const body = { model:"test", input:[mixed, { ...message, content:[privatePart] }] };
  const wire = JSON.parse(providerRequest(Buffer.from(JSON.stringify(body)), "session", { repairs }).body);
  expect(wire.input).toEqual([{ type:message.type, id:message.id, ...sender, content:fixed.content }]);
  const response = { output:[mixed] };
  const json = providerJson(Buffer.from(JSON.stringify(response)));
  expect(JSON.parse(json).output[0].content).toEqual([header]);
  const events = [{type:"response.content_part.done",part:privatePart}, {type:"response.output_item.done",item:mixed},
    {type:"response.completed",response}];
  async function* chunks() { yield Buffer.from(events.map(e => "data: " + JSON.stringify(e) + "\n\n").join("")); }
  let stream = "";
  for await (const chunk of providerEvents(chunks())) stream += chunk;
  expect(stream).not.toMatch(/opaque|encrypted_content|metadata_passthrough/);
  expect(stream).toContain("Sender: /root/picker");
});

test.each(["JSON", "SSE"])("recognizes a new %s collaboration message only on the originating bridge", async format => {
  const live = new BridgeMessages();
  if (format === "JSON") {
    providerJson(Buffer.from(JSON.stringify({ output: [call] })), live);
  } else {
    async function* events() {
      yield Buffer.from("data: " + JSON.stringify({ type: "response.output_item.done", item: call }) + "\n\n");
    }
    for await (const chunk of providerEvents(events(), undefined, live)) expect(chunk).toContain("send_message");
  }
  const bytes = Buffer.from(JSON.stringify({ model: "test", input: [message] }));
  expect(JSON.parse(providerRequest(bytes, "c", { live }).body).input[0].content).toEqual(fixed.content);
  expect(JSON.parse(providerRequest(bytes, "c", { live: new BridgeMessages() }).body).input[0].content).toEqual([header]);
});

test.each(["chatgpt","apiKey"] as const)("isolates %s repair requests, passes through native events and revokes routes", async account => {
  const proxy = new CodexProviderProxy();
  const local = globalThis.fetch;
  const mock = vi.spyOn(globalThis,"fetch").mockImplementation(async () => new Response("data: [DONE]\n\n", {
    headers: { "content-type": "text/event-stream", "x-request-id": "request" },
  }));
  const url = account === "chatgpt" ? "https://chatgpt.com/backend-api/codex/responses" : "https://api.openai.com/v1/responses";
  const native = { type:"reasoning", encrypted_content:"native" };
  const input = { model:"test", previous_response_id:"prior", input:[message, native] };
  const send = (url: string) => local(url,{ method:"POST", headers:{ authorization:"Bearer example",cookie:"private" },
    body:JSON.stringify(input) });
  try {
    const route = await proxy.repairOpenAI(account, repairs);
    const endpoint = route.baseUrl + "/responses";
    for (const suffix of ["", "/compact"]) {
      const res = await send(endpoint + suffix + "?upstream=other");
      expect(await res.text()).toBe("data: [DONE]\n\n");
      expect(res.headers.get("x-request-id")).toBe("request");
      const [target, options] = mock.mock.calls.at(-1)!;
      expect(target).toBe(url + suffix);
      expect(options?.redirect).toBe("error");
      expect(new Headers(options?.headers).get("cookie")).toBeNull();
      expect(new Headers(options?.headers).get("authorization")).toBe("Bearer example");
      expect(JSON.parse(String(options?.body))).toEqual({ ...input, input:[fixed, native] });
    }
    route.dispose();
    expect((await send(endpoint)).status).toBe(404);
    expect((await send(endpoint + "/compact")).status).toBe(404);
    expect(mock).toHaveBeenCalledTimes(2);
  } finally { mock.mockRestore(); proxy.close(); }
});
