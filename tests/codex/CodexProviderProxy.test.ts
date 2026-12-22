import { createServer, type IncomingHttpHeaders } from "node:http";
import { gzipSync } from "node:zlib";
import { afterEach, expect, test } from "vitest";
import { CodexProviderProxy } from "../../src/codex/CodexProviderProxy.js";
import { providerEvents } from "../../src/codex/ProviderResponses.js";
import { formatCodexError } from "../../src/codex/CodexEventMapper.js";

const calls: Array<{ url?: string; headers: IncomingHttpHeaders; body: Record<string, unknown> }> = [];
const reasoning = { type: "reasoning", id: "r", content: [{ type: "reasoning_text", text: "secret" }],
  summary: [{ type: "summary_text", text: "摘要" }], encrypted_content: "secret" };
const tool = { type: "function_call", name: "check", arguments: "{}", call_id: "1" };
const history = [
  { type: "message", role: "user", content: [{ type: "input_image", image_url: "data:image/png;base64,test" }] },
  tool, { type: "function_call_output", call_id: "1", output: "42" },
];
const input = { model: "shared-model", input: [...history.map(item => ({ ...item, internal_chat_message_metadata_passthrough: "private" })), reasoning], previous_response_id: "from-openai",
  include: ["reasoning.encrypted_content"], prompt_cache_key: "from-openai", client_metadata: { user: "private" } };
const events = [
  { type: "response.output_item.added", item: reasoning, output_index: 0 },
  { type: "response.reasoning_text.delta", delta: "secret" },
  { type: "response.content_part.done", part: reasoning.content[0] },
  { type: "response.reasoning_summary_text.delta", delta: "摘要" },
  { type: "response.output_item.done", item: reasoning, output_index: 0 },
  { type: "response.output_item.done", item: tool, output_index: 1 },
  { type: "response.completed", response: { output: [reasoning, tool], usage: { total_tokens: 10 } } },
];
const sse = events.map(e => "event: " + e.type + "\r\ndata: " + JSON.stringify(e) + "\r\n\r\n").join("") + "data: [DONE]\n\n";
const proxy = new CodexProviderProxy();
const upstream = createServer(async (req, res) => {
  const parts: Buffer[] = [];
  for await (const part of req) parts.push(part);
  calls.push({ url: req.url, headers: req.headers, body: JSON.parse(Buffer.concat(parts).toString()) });
  if (req.url?.startsWith("/long")) {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(": keepalive\n\n");
  } else if (req.url?.startsWith("/redirect")) {
    res.writeHead(307, { location: "/other/responses" }).end();
  } else if (req.url?.startsWith("/one")) {
    res.writeHead(200, { "content-type": "text/event-stream" }).end(sse);
  } else {
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ output: [reasoning, tool] }));
  }
});
async function listen() {
  await new Promise<void>(resolve => upstream.listen(0, "127.0.0.1", resolve));
  const address = upstream.address();
  if (!address || typeof address === "string") throw new Error("No test port");
  return "http://127.0.0.1:" + address.port;
}
const send = (base: string) => fetch(base + "/responses", {
  method: "POST", body: new Uint8Array(gzipSync(JSON.stringify(input))),
  headers: { authorization: "Bearer subscription", "content-encoding": "gzip", cookie: "private", "chatgpt-account-id": "private" },
});
afterEach(() => {
  proxy.close();
  upstream.close();
  upstream.closeAllConnections();
  calls.length = 0;
});

test("separates same-model routes, replaces authentication and preserves tools, images, summaries and usage", async () => {
  const url = await listen();
  const [one, two] = await Promise.all([
    proxy.create("one", { base_url: url + "/one/", env_key: "TOKEN", query_params: { version: "1" },
      env_http_headers: { "X-Test": "HEADER" } }, key => key === "TOKEN" ? "target" : "header"),
    proxy.create("two", { base_url: url + "/two/v1", experimental_bearer_token: "second" }, () => undefined),
  ]);
  const [stream, json] = await Promise.all([send(one.baseUrl), send(two.baseUrl)]);
  const first = calls.find(x => x.url === "/one/responses?version=1")!;
  const second = calls.find(x => x.url === "/two/v1/responses")!;
  expect(first.headers.authorization).toBe("Bearer target");
  expect(first.headers["x-test"]).toBe("header");
  expect(second.headers.authorization).toBe("Bearer second");
  expect(first.headers.session_id).not.toBe(second.headers.session_id);
  expect(first.body.input).toEqual(history);
  expect(JSON.stringify(calls)).not.toMatch(/private|secret|subscription|from-openai|reasoning.encrypted_content/);
  const output = await stream.text();
  expect(output).not.toMatch(/secret|reasoning_text|encrypted_content/);
  expect(output).toContain("摘要");
  expect(output).toContain('"total_tokens":10');
  expect(output).toContain("data: [DONE]");
  expect(await json.json()).toEqual({ output: [{ type: "reasoning", id: "r", summary: reasoning.summary }, tool] });
  one.dispose();
  expect((await send(one.baseUrl)).status).toBe(404);
  expect((await send(two.baseUrl)).ok).toBe(true);
  expect(calls).toHaveLength(3);
});

test("keeps Bridge metadata stable across tools and reconnects while isolating tasks, providers and subagents", async () => {
  const base_url = await listen() + "/one";
  const create = (localSessionId = "private-task", provider = "traex_bridge") =>
    proxy.create(provider, { base_url }, () => undefined, { localSessionId });
  const sendTurn = async (base: string, headers: Record<string, string>, metadata: Record<string, unknown> = {}) => {
    const response = await fetch(base + "/responses", { method: "POST", headers,
      body: JSON.stringify({ ...input, client_metadata: { ...metadata, installation_id: "private-install" } }) });
    await response.text();
    expect(response.ok).toBe(true);
    const sent = calls.at(-1)!;
    const id = sent.headers.session_id;
    expect(id).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.parse(String(sent.headers["x-codex-turn-metadata"]))).toEqual({ session_id: id });
    expect(sent.body.prompt_cache_key).toBe(id);
    expect(sent.body.client_metadata).toBeUndefined();
    expect(JSON.stringify(sent)).not.toMatch(/private|from-openai/);
    return id;
  };
  const route = await create();
  const thread = "private-parent";
  const parent = await sendTurn(route.baseUrl, { "thread-id": thread, "session-id": "private-session" });
  const turn = { thread_id: thread, turn_id: "private-turn", workspaces: ["private-path"] };
  expect(await sendTurn(route.baseUrl, { "x-codex-turn-metadata": JSON.stringify(turn) })).toBe(parent);
  expect(await sendTurn(route.baseUrl, {}, { ...turn, turn_id: "private-next" })).toBe(parent);
  const child = { thread_id: "private-child", parent_thread_id: thread };
  const other = await sendTurn(route.baseUrl, {}, { "x-codex-turn-metadata": JSON.stringify(child) });
  expect(other).not.toBe(parent);
  expect(await sendTurn(route.baseUrl, { "thread-id": child.thread_id })).toBe(other);
  route.dispose();
  const resumed = await create();
  expect(resumed.baseUrl).not.toBe(route.baseUrl);
  expect(await sendTurn(resumed.baseUrl, {}, turn)).toBe(parent);
  expect(await sendTurn((await create("private-task-2")).baseUrl, {}, turn)).not.toBe(parent);
  expect(await sendTurn((await create("private-task", "alternate")).baseUrl, {}, turn)).not.toBe(parent);
  const fallback = await sendTurn(resumed.baseUrl, {});
  expect(await sendTurn(resumed.baseUrl, { "x-codex-turn-metadata": "malformed" })).toBe(fallback);
});

test("handles split UTF-8, split SSE lines and a final incomplete delimiter", async () => {
  async function* chunks() { for (const byte of Buffer.from(sse.trimEnd())) yield Buffer.from([byte]); }
  let output = "";
  for await (const event of providerEvents(chunks())) output += event;
  expect(output).toContain("摘要");
  expect(output).not.toContain("secret");
  expect(output).toContain("data: [DONE]");
});

test("rejects unsupported credentials, missing secrets and redirects", async () => {
  const base_url = await listen() + "/redirect";
  const env = () => undefined;
  await expect(proxy.create("bad", { base_url, requires_openai_auth: true }, env)).rejects.toThrow("认证");
  await expect(proxy.create("missing", { base_url, env_key: "KEY" }, env)).rejects.toThrow("环境变量");
  const route = await proxy.create("redirect", { base_url }, env);
  expect((await send(route.baseUrl)).status).toBe(502);
  expect(calls).toHaveLength(1);
});

test("revoking a route cancels an open stream and hides its capability in diagnostics", async () => {
  const route = await proxy.create("slow", { base_url: await listen() + "/long" }, () => undefined);
  const closed = new Promise<void>(resolve => upstream.once("request", (_req, res) => res.once("close", resolve)));
  const response = await send(route.baseUrl);
  expect(response.status).toBe(200);
  route.dispose();
  await closed;
  await expect(response.text()).rejects.toThrow();
  const message = formatCodexError({ message: route.baseUrl, additionalDetails: route.baseUrl + "/responses" });
  expect(message).toContain("[redacted]");
  expect(message).not.toContain(route.baseUrl);
});
