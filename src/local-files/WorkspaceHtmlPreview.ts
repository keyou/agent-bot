import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { pipeline } from "node:stream";
import { Parser } from "htmlparser2";
import { HtmlAssets, replaceRanges, type HtmlAssetKind } from "./HtmlAssets.js";

// Install before document scripts. Only this closure gets the sending port.
const linkBridge = String.raw`<script>(() => {
  document.currentScript.remove();
  if (parent === window) return;
  const {port1, port2} = new MessageChannel();
  const send = port1.postMessage.bind(port1);
  parent.postMessage('agentbot-workspace-html-links', '*', [port2]);
  // A script may change an image after parsing. The opaque frame cannot fetch it itself.
  const pending = new Map(), latest = new WeakMap(), directory = new URL('.', location.href).href;
  let sequence = 0;
  port1.onmessage = ({data:{id, url}}) => {
    const request = pending.get(id);
    if (!request) return;
    pending.delete(id);
    const {element, name, original, assigned} = request;
    if (latest.get(element)?.[name] !== id || element.getAttribute(name) !== original) return;
    if (!url) {
      if (assigned) element.dispatchEvent(new Event('error'));
      return;
    }
    element.setAttribute(name, url);
    if (element.localName === 'source') element.parentElement?.load?.();
  };
  function load(element, name, value) {
    const tag = element.localName;
    if (name === 'poster' ? tag !== 'video' : !['img','video','audio','source','track'].includes(tag)) return;
    const assigned = value !== undefined;
    const raw = assigned ? value : element.getAttribute(name);
    if (typeof raw !== 'string' || !raw || raw.length > 8192 || pending.size >= 128) return;
    let ref = raw.trim();
    if (ref.startsWith(directory)) ref = ref.slice(directory.length);
    if (!ref || /^(?:[?#]|[\\/]{2}|(?:https?|data|blob):)/iu.test(ref)) return;
    const kind = name === 'poster' || tag === 'img' ? 'image' : 'media';
    const ids = latest.get(element) || {};
    if (!assigned && pending.get(ids[name])?.original === raw) return;
    if (assigned) element.removeAttribute(name);
    const id = ids[name] = ++sequence;
    latest.set(element, ids);
    pending.set(id, {element, name, original:element.getAttribute(name), assigned});
    send({id, ref, kind});
    return true;
  }
  // Intercept direct assignments before the browser fires a CSP error. This also covers new Image().
  for (const [type, name] of [[HTMLImageElement,'src'], [HTMLMediaElement,'src'], [HTMLVideoElement,'poster'],
    [HTMLSourceElement,'src'], [HTMLTrackElement,'src']]) {
    const descriptor = Object.getOwnPropertyDescriptor(type.prototype, name);
    if (!descriptor?.configurable || !descriptor.set) continue;
    Object.defineProperty(type.prototype, name, {...descriptor, set(value) {
      if (!load(this, name, value)) descriptor.set.call(this, value);
    }});
  }
  // Markup inserted with innerHTML and setAttribute does not use the property setters.
  new MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'attributes') load(record.target, record.attributeName);
      else for (const node of record.addedNodes) {
        if (node.nodeType !== 1) continue;
        for (const el of [node, ...node.querySelectorAll('img[src],video,audio[src],source[src],track[src]')]) {
          load(el, 'src');
          if (el.localName === 'video') load(el, 'poster');
        }
      }
    }
  }).observe(document, {subtree:true, childList:true, attributeFilter:['src','poster']});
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

type Attribute = { name: string; value: string; start: number; end: number };
type Edit = { start: number; end: number; resolve: (text: string) => Promise<string | undefined> };

function assetKind(tag: string, name: string, attrs: Record<string, string>): HtmlAssetKind | "srcset" | undefined {
  if (name === "src") {
    if (tag === "script") return "script";
    if (tag === "img" || tag === "input" && attrs.type?.toLowerCase() === "image") return "image";
    if (tag === "audio" || tag === "video" || tag === "track" || tag === "source") return "media";
  }
  if (name === "poster" && tag === "video") return "image";
  if (name === "srcset" && (tag === "source" || tag === "img")) return "srcset";
  if (name === "href" || name === "xlink:href") {
    if (tag === "image" || tag === "use") return "image";
    const rel = tag === "link" ? attrs.rel?.toLowerCase().split(/\s+/u) : undefined;
    if (rel?.includes("stylesheet")) return "style";
    if (rel?.includes("icon")) return "image";
  }
  return;
}

async function srcset(value: string, file: string, assets: HtmlAssets) {
  const edits = [];
  // A data URL may contain commas. Descriptors follow the first whitespace.
  for (const match of value.matchAll(/(?:^|,)\s*([^\s,][^\s]*?)(?=,\s|\s|$)/gu)) {
    const source = match[1]!;
    const url = await assets.url(source, file, "image");
    const end = match.index + match[0].length;
    if (url) edits.push({ start: end - source.length, end, value: url });
  }
  return replaceRanges(value, edits);
}

// Patch only the original URL spans. Keep comments, templates, script order and large documents intact.
async function* embed(chunks: AsyncIterable<string>, file: string, assets: HtmlAssets) {
  let buffer = "", offset = 0, tagStart: number | undefined;
  let attrs: Attribute[] = [];
  let body: { tag: string; start: number } | undefined;
  const edits: Edit[] = [];
  const parser = new Parser({
    onopentagname() { tagStart = parser.startIndex; attrs = []; },
    onattribute(name, value, quote) {
      if (quote !== undefined) attrs.push({ name, value, start: parser.startIndex, end: parser.endIndex });
    },
    onopentag(tag, values, implied) {
      if (implied) return;
      tagStart = undefined;
      for (const { name, value, start, end } of attrs) {
        const kind = assetKind(tag, name, values);
        if (!kind && name !== "style") continue;
        edits.push({ start, end, async resolve() {
          const result = !kind ? await assets.css(value, file) : kind === "srcset" ? await srcset(value, file, assets)
            : await assets.url(value, file, kind);
          if (result && result !== value) return name + '="' + result.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;") + '"';
        } });
      }
      attrs = [];
      if (tag === "style" || (tag === "script" && !values.src && (!values.type || values.type === "module" || /javascript/iu.test(values.type)))) {
        body = { tag, start: parser.endIndex + 1 };
      }
    },
    onclosetag(tag) {
      if (!body || body.tag !== tag) return;
      edits.push({ start: body.start, end: parser.startIndex,
        resolve: text => tag === "style" ? assets.css(text, file) : assets.script(text, file) });
      body = undefined;
    },
  });

  for await (const chunk of chunks) {
    buffer += chunk;
    parser.write(chunk);
    if (body && buffer.length > 8 * 1024 * 1024) body = undefined;
    const until = tagStart ?? body?.start ?? parser.startIndex;
    for (const edit of edits) {
      const original = buffer.slice(edit.start - offset, edit.end - offset);
      const replacement = await edit.resolve(original);
      if (replacement === undefined || replacement === original) continue;
      yield buffer.slice(0, edit.start - offset);
      yield replacement;
      buffer = buffer.slice(edit.end - offset);
      offset = edit.end;
    }
    edits.length = 0;
    if (until > offset) {
      yield buffer.slice(0, until - offset);
      buffer = buffer.slice(until - offset);
      offset = until;
    }
  }
  yield buffer;
}

export function serveWorkspaceHtml(request: IncomingMessage, response: ServerResponse, file: string, encoding: string,
  workspace: boolean, project?: string) {
  response.setHeader("Cache-Control", "no-store");
  const utf16 = !workspace && encoding.startsWith("utf-16");
  response.setHeader("Content-Type", "text/html; charset=" + (utf16 ? encoding : "utf-8"));
  if (request.method === "HEAD" && workspace) { response.end(); return; }

  async function* decode(chunks: AsyncIterable<Buffer>) {
    const decoder = new TextDecoder(encoding, { ignoreBOM: !workspace });
    let first = workspace;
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
  }

  pipeline(fs.createReadStream(file), async function* (chunks: AsyncIterable<Buffer>) {
    const assets = await HtmlAssets.forDocument(file, project);
    let size = 0;
    for await (const text of embed(decode(chunks), file, assets)) {
      const data = Buffer.from(text, utf16 ? "utf16le" : "utf8");
      if (utf16 && encoding === "utf-16be") data.swap16();
      if (request.method === "HEAD") size += data.length;
      else yield data;
    }
    if (request.method === "HEAD") response.setHeader("Content-Length", size);
  }, response, error => { if (error) response.destroy(error); });
}
