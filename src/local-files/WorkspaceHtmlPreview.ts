import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { pipeline } from "node:stream";

// Install before document scripts. Only this closure gets the sending port.
const linkBridge = `<script>(() => {
  document.currentScript.remove();
  if (parent === window) return;
  const {port1, port2} = new MessageChannel();
  const send = port1.postMessage.bind(port1);
  parent.postMessage('agentbot-workspace-html-links', '*', [port2]);
  window.addEventListener('click', event => {
    if (event.defaultPrevented || event.button !== 0) return;
    const link = event.target.closest?.('a[href],area[href]');
    const href = link?.getAttribute('href')?.trim();
    if (!href) return;
    if (href.startsWith('#')) {
      if (link.target) link.target = '_self';
      return;
    }
    event.preventDefault();
    if (event.isTrusted) send(href);
  });
})();</script>`;

export function serveWorkspaceHtml(request: IncomingMessage, response: ServerResponse, file: string, encoding: string) {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  if (request.method === "HEAD") { response.end(); return; }
  const decoder = new TextDecoder(encoding);
  pipeline(fs.createReadStream(file), async function* (chunks: AsyncIterable<Buffer>) {
    let first = true;
    for await (const chunk of chunks) {
      const text = decoder.decode(chunk, { stream: true });
      if (first) {
        // Preserve standards mode and explicit attributes on the document and head.
        const start = /^(?:\s*<!doctype\s+[^>]*>)?(?:\s*<html\b[^>]*>)?(?:\s*<head\b[^>]*>)?/iu.exec(text)![0];
        yield start + linkBridge + text.slice(start.length);
        first = false;
      } else yield text;
    }
    yield decoder.decode();
  }, response, error => { if (error) response.destroy(error); });
}
