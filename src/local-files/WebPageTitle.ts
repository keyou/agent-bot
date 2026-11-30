import { lookup } from "node:dns/promises";
import http, { type IncomingMessage } from "node:http";
import https from "node:https";
import { BlockList, isIP } from "node:net";
import MarkdownIt from "markdown-it";
import { WorkspaceError } from "./WorkspaceFiles.js";

const blocked = new BlockList(), globalV6 = new BlockList();
for (const [address, prefix] of [["0.0.0.0",8],["10.0.0.0",8],["100.64.0.0",10],["127.0.0.0",8],["169.254.0.0",16],["172.16.0.0",12],["192.0.0.0",24],["192.0.2.0",24],["192.88.99.0",24],["192.168.0.0",16],["198.18.0.0",15],["198.51.100.0",24],["203.0.113.0",24],["224.0.0.0",4],["240.0.0.0",4]] as const) blocked.addSubnet(address, prefix, "ipv4");
globalV6.addSubnet("2000::", 3, "ipv6");
for (const [address, prefix] of [["2001::",23],["2001:db8::",32],["2002::",16],["3fff::",20]] as const) blocked.addSubnet(address, prefix, "ipv6");
const unescape = new MarkdownIt().utils.unescapeAll;
const MAX_BYTES = 64 * 1024;

function publicAddress(address: string): boolean {
  const family = isIP(address);
  return family === 4 ? !blocked.check(address, "ipv4") : family === 6 && globalV6.check(address, "ipv6") && !blocked.check(address, "ipv6");
}

export async function readWebPageTitle(input: string): Promise<{ title?: string }> {
  if (input.length > 4096) throw new WorkspaceError("网页地址过长。");
  let url: URL;
  try { url = new URL(input); } catch { throw new WorkspaceError("网页地址无效。"); }
  const signal = AbortSignal.timeout(5000);
  for (let redirects = 0; redirects <= 3; redirects++) {
    if (!["http:","https:"].includes(url.protocol) || url.username || url.password || url.port) throw new WorkspaceError("标题读取仅支持不含账号密码、使用标准端口的公开 HTTP / HTTPS 网页。", 403);
    const hostname = url.hostname.replace(/^\[|\]$/gu, "");
    let abort!: () => void;
    const addresses = await Promise.race([lookup(hostname, { all: true, verbatim: true }), new Promise<never>((_, reject) => { abort = () => reject(new WorkspaceError("读取网页标题超时。", 504)); signal.addEventListener("abort", abort, { once: true }); if (signal.aborted) abort(); })]).finally(() => signal.removeEventListener("abort", abort));
    if (!addresses.length || addresses.some(item => !publicAddress(item.address))) throw new WorkspaceError("为保护本机和内网，不能从这个地址读取网页标题。", 403);
    const address = addresses.find(item => item.family === 4) ?? addresses[0]!;
    // Pin the validated DNS result so a second lookup cannot reach a private address.
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const request = (url.protocol === "https:" ? https : http).get(url, { signal, family: address.family, lookup: (_host, _options, done) => done(null, address.address, address.family), headers: { Accept: "text/html,application/xhtml+xml" } }, resolve);
      request.on("error", reject);
    });
    if (response.statusCode! >= 300 && response.statusCode! < 400 && response.headers.location) {
      response.destroy();
      if (redirects === 3) throw new WorkspaceError("网页重定向次数过多。", 502);
      url = new URL(response.headers.location, url); continue;
    }
    if (response.statusCode! < 200 || response.statusCode! >= 300) { response.destroy(); throw new WorkspaceError("读取网页标题失败（HTTP " + response.statusCode + "）。", 502); }
    const contentType = response.headers["content-type"] ?? "";
    if (!/^(?:text\/html|application\/xhtml\+xml)(?:;|$)/iu.test(contentType)) { response.destroy(); return {}; }
    const chunks: Buffer[] = []; let size = 0;
    for await (const chunk of response) {
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array), remaining = MAX_BYTES - size;
      chunks.push(data.subarray(0, remaining)); size += Math.min(data.length, remaining);
      if (size === MAX_BYTES || /<\/title\s*>|<\/head\s*>/iu.test(Buffer.concat(chunks).toString("latin1"))) break;
    }
    const buffer = Buffer.concat(chunks), prefix = buffer.subarray(0, 1024).toString("latin1");
    const encoding = /charset\s*=\s*["']?([^\s;"'>]+)/iu.exec(contentType)?.[1] ?? /<meta\b[^>]*charset\s*=\s*["']?([^\s;"'>]+)/iu.exec(prefix)?.[1] ?? "utf-8";
    let decoder: TextDecoder; try { decoder = new TextDecoder(encoding); } catch { decoder = new TextDecoder("utf-8"); }
    const html = decoder.decode(buffer).replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/giu, ""), text = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/iu.exec(html)?.[1];
    const title = text && unescape(text.replaceAll("\\", "&#92;")).replace(/[\u0000-\u001f\u007f]/gu, " " ).replace(/\s+/gu, " ").trim().slice(0, 200);
    return title ? { title } : {};
  }
  return {};
}
