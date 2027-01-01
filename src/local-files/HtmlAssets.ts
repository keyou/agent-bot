import { constants, promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { init, parse } from "es-module-lexer";
import valueParser from "postcss-value-parser";
import { within } from "./WorkspaceFiles.js";
import { imageContentTypes } from "./WorkspaceToolImages.js";

const MiB = 1024 * 1024;
const types: Record<string, string> = {
  ...imageContentTypes, ".avif": "image/avif", ".apng": "image/apng",
  ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript",
  ".ttf": "font/ttf", ".otf": "font/otf", ".woff": "font/woff", ".woff2": "font/woff2",
  ".mp3": "audio/mpeg", ".aac": "audio/aac", ".m4a": "audio/mp4", ".wav": "audio/wav",
  ".oga": "audio/ogg", ".ogg": "audio/ogg", ".opus": "audio/ogg", ".flac": "audio/flac",
  ".mp4": "video/mp4", ".webm": "video/webm", ".m4v": "video/mp4", ".mov": "video/quicktime",
  ".ogv": "video/ogg", ".vtt": "text/vtt",
};
export type HtmlAssetKind = "image" | "media" | "style" | "script" | "css-url";

function accepts(kind: HtmlAssetKind, mime: string): boolean {
  switch (kind) {
    case "image": return mime.startsWith("image/");
    case "media": return /^(?:audio\/|video\/|text\/vtt$)/u.test(mime);
    case "css-url": return /^(?:image|font)\//u.test(mime);
    case "script": return mime === "text/javascript";
    case "style": return mime === "text/css";
  }
}

// Resolve locally, never hand a user-controlled string to a network client.
function localPath(input: string, from: string, roots: string[]): string | undefined {
  if (!input || input.length > 8192 || /^(?:[\\/]{2}|[?#])|[\x00-\x1f\x7f]/u.test(input)) return;
  let name: string;
  if (/^file:/iu.test(input)) {
    const url = new URL(input);
    if (url.host) return;
    name = fileURLToPath(url);
  } else {
    if (/^[a-z][a-z0-9+.-]*:/iu.test(input) && !(process.platform === "win32" && /^[a-z]:[\\/]/iu.test(input))) return;
    name = decodeURIComponent(input.split(/[?#]/u, 1)[0]!);
  }
  if (!name || /^(?:[\\/]{2})|[\x00-\x1f\x7f]/u.test(name)) return;
  const parts = name.replaceAll("\\", "/").split("/");
  if (parts.some(part => /^\.git[ .]*$/iu.test(part))) return;
  if (process.platform === "win32" && name.replace(/^[a-z]:[\\/]/iu, "").includes(":")) return;
  const target = path.resolve(path.dirname(from), name);
  if (roots.some(root => within(root, target))) return target;
  // /images/a.png is relative to the preview's project, not to the machine.
  if (input.startsWith("/") && !input.startsWith("//")) {
    const relative = path.resolve(roots[0]!, "." + name);
    if (within(roots[0]!, relative)) return relative;
  }
  return;
}

type Replacement = { start: number; end: number; value: string };

export function replaceRanges(text: string, replacements: Replacement[]): string {
  let position = 0, out = "";
  for (const { start, end, value } of replacements) {
    out += text.slice(position, start) + value;
    position = end;
  }
  return out + text.slice(position);
}

export class HtmlAssets {
  // Budgets cover repeated references and recursive imports as well as distinct files.
  private remaining = 64 * MiB;
  private output = 128 * MiB;
  private count = 512;
  private readonly active = new Set<string>();
  private constructor(private readonly roots: string[]) {}

  static async forDocument(file: string, project?: string): Promise<HtmlAssets> {
    const directory = path.dirname(file);
    const roots: string[] = [];
    const candidates = project ? [project] : [];
    if (!project || !within(project, file)) candidates.push(directory);
    // A signed root must never be silently retargeted by a new symlink.
    for (const candidate of candidates) {
      const canonical = await fs.realpath(candidate).catch(() => undefined);
      if (canonical && path.relative(candidate, canonical) === "") roots.push(canonical);
    }
    return new HtmlAssets(roots);
  }

  async url(input: string, from: string, kind: HtmlAssetKind): Promise<string | undefined> {
    if (!this.roots.length || this.count <= 0 || this.active.size >= 12 || input.length > 8192) return;
    const ref = input.trim();
    if (!ref || /^(?:data:|blob:|#)/iu.test(ref)) return;
    try {
      const file = localPath(ref, from, this.roots);
      if (!file || this.active.has(file)) return;
      const mime = types[path.extname(file).toLowerCase()];
      if (!mime || !accepts(kind, mime)) return;
      this.count--;
      const physical = await fs.realpath(file);
      if (!this.roots.some(root => within(root, physical)) ||
          physical.split(path.sep).some(part => /^\.git[ .]*$/iu.test(part)) ||
          types[path.extname(physical).toLowerCase()] !== mime) return;
      const stat = await fs.stat(physical, { bigint: true });
      if (!stat.isFile() || stat.size > this.remaining || (mime.startsWith("text/") && stat.size > 8 * MiB)) return;
      const handle = await fs.open(physical, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
      let bytes: Buffer;
      try {
        const opened = await handle.stat({ bigint: true });
        if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size !== stat.size ||
            await fs.realpath(file) !== physical) return;
        bytes = Buffer.alloc(Number(opened.size));
        for (let offset = 0; offset < bytes.length;) {
          const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
          if (!bytesRead) return;
          offset += bytesRead;
        }
      } finally { await handle.close(); }
      this.remaining -= bytes.length;
      if (kind === "style" || kind === "script") {
        this.active.add(file);
        try {
          const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
          bytes = Buffer.from(kind === "style" ? await this.css(text, file) : await this.script(text, file));
        } finally { this.active.delete(file); }
      }
      const size = 4 * Math.ceil(bytes.length / 3);
      if (size > this.output) return;
      this.output -= size;
      const hash = ref.indexOf("#");
      const suffix = hash < 0 ? "" : "#" + encodeURIComponent(decodeURIComponent(ref.slice(hash + 1))).replaceAll("'", "%27");
      return "data:" + mime + ";base64," + bytes.toString("base64") + suffix;
    } catch {
      // Missing, malformed or out-of-scope dependencies must not break the page.
      return;
    }
  }

  async css(text: string, from: string): Promise<string> {
    if (!/@import|url\s*\(/iu.test(text)) return text;
    const edits: Replacement[] = [];
    const nodes = valueParser(text);
    let importing = false;
    const refs: { node: valueParser.Node; kind: HtmlAssetKind }[] = [];
    nodes.walk(node => {
      if (node.type === "space" || node.type === "comment") return;
      const isUrl = node.type === "function" && node.value.toLowerCase() === "url";
      const value = isUrl ? node.nodes[0] : importing ? node : undefined;
      if (value && (value.type === "string" || value.type === "word"))
        refs.push({ node: value, kind: importing ? "style" : "css-url" });
      importing = node.type === "word" && node.value.toLowerCase() === "@import";
      if (isUrl) return false;
    });
    for (const { node, kind } of refs) {
      const url = await this.url(node.value, from, kind);
      if (url) edits.push({ start: node.sourceIndex, end: node.sourceEndIndex, value: '"' + url + '"' });
    }
    return replaceRanges(text, edits);
  }

  async script(text: string, from: string): Promise<string> {
    if (!/\b(?:import|export)\b/u.test(text)) return text;
    const edits: Replacement[] = [];
    await init;
    let imports;
    try { [imports] = parse(text); } catch { return text; }
    for (const item of imports) {
      if (!item.n || !/^(?:\.{1,2}\/|\/|file:)/iu.test(item.n)) continue;
      const url = await this.url(item.n, from, "script");
      if (url) edits.push({ start: item.s, end: item.e, value: item.d >= 0 ? JSON.stringify(url) : url });
    }
    return replaceRanges(text, edits);
  }
}
