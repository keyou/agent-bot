import { EventEmitter } from "node:events";
import { lookup } from "node:dns/promises";
import http, { type ClientRequest, type IncomingMessage } from "node:http";
import https from "node:https";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { readWebPageTitle } from "../../src/local-files/WebPageTitle.js";

vi.mock("node:dns/promises", () => ({ lookup: vi.fn() }));
const lookupAll = vi.mocked(lookup as (host: string, options: { all: true; verbatim: true }) => Promise<import("node:dns").LookupAddress[]>);
const responses: { status?: number; headers?: Record<string,string>; body?: string | Buffer }[] = [];
const streams: PassThrough[] = [];
beforeEach(() => {
  lookupAll.mockReset().mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  const get = (_url: URL, _options: http.RequestOptions, callback: (response: IncomingMessage) => void) => {
    const fixture = responses.shift() ?? {}, body = new PassThrough(); streams.push(body);
    const response = Object.assign(body, { statusCode: fixture.status ?? 200, headers: fixture.headers ?? { "content-type": "text/html; charset=utf-8" } }) as unknown as IncomingMessage;
    queueMicrotask(() => { callback(response); body.end(fixture.body ?? "<title>Example</title>"); });
    return new EventEmitter() as ClientRequest;
  };
  vi.spyOn(http, "get").mockImplementation(get as typeof http.get); vi.spyOn(https, "get").mockImplementation(get as typeof https.get);
});
afterEach(() => { vi.restoreAllMocks(); responses.length = 0; for (const stream of streams.splice(0)) stream.destroy(); });

test("reads a bounded public HTML title, decodes entities and pins DNS without credentials", async () => {
  responses.push({ body: "<!-- <title>fake</title> --><script>const text='<title>script</title>'</script><title>中文 &amp; A &#35; B &#x1f600; &#92;path\n title</title>" });
  expect(await readWebPageTitle("https://example.com/page#anchor")).toEqual({ title: "中文 & A # B 😀 " + String.fromCharCode(92) + "path title" });
  const options = vi.mocked(https.get).mock.calls[0]![1] as https.RequestOptions, callback = vi.fn();
  (options.lookup as (...args: unknown[]) => void)("example.com", {}, callback); expect(callback).toHaveBeenCalledWith(null, "93.184.216.34", 4);
  expect(options.family).toBe(4); expect(options.headers).toEqual({ Accept: "text/html,application/xhtml+xml" }); expect(options.signal).toBeInstanceOf(AbortSignal);
});

test.each(["0.0.0.0","10.1.2.3","100.64.0.1","127.0.0.1","169.254.169.254","172.16.0.1","192.168.1.1","198.18.0.1","203.0.113.1","224.0.0.1","255.255.255.255","::1","::ffff:127.0.0.1","fc00::1","fe80::1","2001:db8::1","2002:7f00:1::1","3fff::1"])("does not request private or reserved DNS result %s", async address => {
  lookupAll.mockResolvedValue([{ address, family: address.includes(":") ? 6 : 4 }]);
  await expect(readWebPageTitle("https://example.com")).rejects.toThrow("本机和内网"); expect(https.get).not.toHaveBeenCalled();
});

test("rejects mixed private DNS records and supports pinned global IPv6", async () => {
  lookupAll.mockResolvedValueOnce([{address:"93.184.216.34",family:4},{address:"::1",family:6}]);
  await expect(readWebPageTitle("https://example.com")).rejects.toThrow("本机和内网");
  lookupAll.mockResolvedValueOnce([{address:"2606:4700:4700::1111",family:6}]);
  expect(await readWebPageTitle("https://example.com")).toEqual({title:"Example"});
  expect((vi.mocked(https.get).mock.calls[0]![1] as https.RequestOptions).family).toBe(6);
});

test.each(["file:///etc/passwd","javascript:alert(1)","https://user:secret@example.com","http://example.com:8080"])("rejects unsupported URL %s before DNS or HTTP", async url => {
  await expect(readWebPageTitle(url)).rejects.toThrow("公开 HTTP"); expect(lookup).not.toHaveBeenCalled(); expect(https.get).not.toHaveBeenCalled(); expect(http.get).not.toHaveBeenCalled();
});

test("revalidates every redirect, blocks private destinations and limits loops", async () => {
  responses.push({status:302,headers:{location:"http://127.0.0.1/private"}});
  lookupAll.mockResolvedValueOnce([{address:"93.184.216.34",family:4}]).mockResolvedValueOnce([{address:"127.0.0.1",family:4}]);
  await expect(readWebPageTitle("https://example.com")).rejects.toThrow("本机和内网"); expect(http.get).not.toHaveBeenCalled();
  for(let index=0;index<4;index++)responses.push({status:302,headers:{location:"/next"}});
  await expect(readWebPageTitle("https://example.com")).rejects.toThrow("重定向次数");
});

test("follows public relative redirects and reports failed HTTP responses", async () => {
  responses.push({status:301,headers:{location:"/next"}},{body:"<title>Redirect title</title>"});
  expect(await readWebPageTitle("https://example.com")).toEqual({title:"Redirect title"}); expect(String(vi.mocked(https.get).mock.calls[1]![0])).toBe("https://example.com/next");
  responses.push({status:503}); await expect(readWebPageTitle("https://example.com")).rejects.toThrow("HTTP 503");
});

test("bounds bytes and label length, supports declared encodings and ignores non-HTML", async () => {
  responses.push({body:"x".repeat(65536)+"<title>Too late</title>"},{body:"<title>"+"长".repeat(240)+"</title>"},{headers:{"content-type":"text/html; charset=windows-1252"},body:Buffer.from("<title>Café</title>","latin1")},{headers:{"content-type":"application/json"},body:"<title>Not HTML</title>"},{body:"<title>   </title>"});
  expect(await readWebPageTitle("https://example.com")).toEqual({}); expect(streams[0]!.destroyed).toBe(true);
  expect((await readWebPageTitle("https://example.com")).title).toHaveLength(200);
  expect(await readWebPageTitle("https://example.com")).toEqual({title:"Café"});
  expect(await readWebPageTitle("https://example.com")).toEqual({}); expect(await readWebPageTitle("https://example.com")).toEqual({});
});

test("limits DNS wait and rejects malformed or oversized input", async () => {
  await expect(readWebPageTitle("not a URL")).rejects.toThrow("地址无效"); await expect(readWebPageTitle("https://example.com/"+"x".repeat(4096))).rejects.toThrow("地址过长");
  const controller = new AbortController(); vi.spyOn(AbortSignal,"timeout").mockReturnValue(controller.signal); lookupAll.mockImplementation(() => new Promise(() => {}));
  const request=readWebPageTitle("https://example.com"); controller.abort(); await expect(request).rejects.toThrow("超时"); expect(https.get).not.toHaveBeenCalled();
});
