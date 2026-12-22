import { readFileSync } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import path from "node:path";
import { resolveWorkspacePath } from "./WorkspaceFiles.js";

const maxBytes = 1024 * 1024;
const shell = readFileSync(new URL("../../assets/visualization-frame.html", import.meta.url), "utf8");
const libraries = "https://cdnjs.cloudflare.com https://esm.sh https://cdn.jsdelivr.net https://unpkg.com https://persistent.oaistatic.com/plugins/visualize/";
const policy = [
  "sandbox allow-scripts", "default-src 'none'", "connect-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'self'",
  "script-src 'unsafe-inline' " + libraries, "style-src 'unsafe-inline' https://fonts.googleapis.com https://fonts.bunny.net " + libraries,
  "font-src data: https://fonts.gstatic.com https://fonts.bunny.net", "img-src data: blob:", "media-src data: blob:",
].join("; ");

async function readFragment(root: string, entry: string): Promise<string> {
  const file = resolveWorkspacePath(root, entry);
  if (!/\.html?$/iu.test(file)) throw new Error("Unexpected visualization path");
  const before = await stat(file);
  if (!before.isFile() || before.size > maxBytes) throw new Error("Invalid visualization file");
  const handle = await open(file, "r");
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino || opened.size > maxBytes
      || path.relative(file, await realpath(file))) throw new Error("Visualization changed");
    const buffer = Buffer.alloc(opened.size);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) throw new Error("Incomplete visualization");
      offset += bytesRead;
    }
    const html = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    if (!html.trim() || html.includes("\0")) throw new Error("Invalid visualization");
    return html;
  } finally { await handle.close(); }
}

export async function serveWorkspaceVisualization(response: ServerResponse, root: string, entry: string): Promise<void> {
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.setHeader("Content-Security-Policy", policy);
  response.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=(), clipboard-read=(), clipboard-write=()");
  let fragment: string;
  try { fragment = await readFragment(root, entry); }
  catch {
    response.statusCode = 404;
    fragment = '<p class="text-muted">图表暂时无法预览，请检查原文件是否存在且不超过 1 MiB。</p>';
  }
  response.end(shell.replace("<!--fragment-->", () => fragment));
}
