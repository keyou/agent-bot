import path from "node:path";
import hljs from "highlight.js/lib/common";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import dos from "highlight.js/lib/languages/dos";
import powershell from "highlight.js/lib/languages/powershell";
import MarkdownIt, { type Token } from "markdown-it";

hljs.registerLanguage("dockerfile", dockerfile);
hljs.registerLanguage("dos", dos);
hljs.registerLanguage("powershell", powershell);

const markdownSource = new MarkdownIt();

const LANGUAGE_ALIASES: Readonly<Record<string, string>> = { zsh: "bash", pwsh: "powershell" };
const HIGHLIGHT_LANGUAGE_BY_EXTENSION: Readonly<Record<string, string>> = {
  ".bash": "bash", ".bat": "dos", ".c": "c", ".cc": "cpp", ".cmd": "dos", ".cpp": "cpp",
  ".cs": "csharp", ".css": "css", ".cxx": "cpp", ".diff": "diff", ".go": "go", ".h": "cpp",
  ".hpp": "cpp", ".htm": "xml", ".html": "xml", ".ini": "ini", ".ipynb": "json", ".java": "java",
  ".js": "javascript", ".json": "json", ".jsonl": "json", ".jsx": "javascript", ".kt": "kotlin",
  ".kts": "kotlin", ".less": "less", ".lua": "lua", ".markdown": "markdown", ".md": "markdown",
  ".mdown": "markdown", ".mkd": "markdown", ".mkdn": "markdown",
  ".mjs": "javascript", ".patch": "diff", ".php": "php", ".pl": "perl", ".ps1": "powershell",
  ".py": "python", ".r": "r", ".rb": "ruby", ".rs": "rust", ".scss": "scss", ".sh": "bash",
  ".sql": "sql", ".swift": "swift", ".toml": "ini", ".ts": "typescript", ".tsx": "typescript",
  ".vue": "xml", ".xml": "xml", ".yaml": "yaml", ".yml": "yaml", ".zsh": "bash",
};
const HIGHLIGHT_LANGUAGE_BY_FILENAME: Readonly<Record<string, string>> = {
  ".env": "ini",
  ".gitignore": "ini",
  "dockerfile": "dockerfile",
  "makefile": "makefile",
};
export const MAX_PREVIEW_HIGHLIGHT_BYTES = 64 * 1024;
export const MAX_SYNTAX_HIGHLIGHT_BYTES = 512 * 1024;
const MAX_CACHE_BYTES = 1024 * 1024;
const MAX_CACHE_ENTRIES = 32;
const cache = new Map<string, { html: string; bytes: number }>();
let cacheBytes = 0;

// Returning an empty string asks MarkdownIt to escape the original code unchanged.
export function highlightPreviewCode(value: string, language: string): string {
  const name = language.trim().toLowerCase();
  const resolved = Object.hasOwn(LANGUAGE_ALIASES, name) ? LANGUAGE_ALIASES[name]! : name;
  if (!resolved || !hljs.getLanguage(resolved) || Buffer.byteLength(value, "utf8") > MAX_PREVIEW_HIGHLIGHT_BYTES) return "";
  const key = `${resolved}\0${value}`;
  const cached = cache.get(key);
  if (cached) {
    cache.delete(key);
    cache.set(key, cached);
    return cached.html;
  }
  try {
    const html = hljs.highlight(value, { language: resolved, ignoreIllegals: true }).value;
    const bytes = Buffer.byteLength(key, "utf8") + Buffer.byteLength(html, "utf8");
    if (bytes <= MAX_CACHE_BYTES) {
      while (cache.size >= MAX_CACHE_ENTRIES || cacheBytes + bytes > MAX_CACHE_BYTES) {
        const oldest = cache.keys().next().value!;
        cacheBytes -= cache.get(oldest)!.bytes;
        cache.delete(oldest);
      }
      cache.set(key, { html, bytes });
      cacheBytes += bytes;
    }
    return html;
  } catch {
    return "";
  }
}

export function syntaxLanguageFor(filePath: string): string | undefined {
  const fileName = path.basename(filePath).toLowerCase();
  return Object.hasOwn(HIGHLIGHT_LANGUAGE_BY_FILENAME, fileName) ? HIGHLIGHT_LANGUAGE_BY_FILENAME[fileName]
    : HIGHLIGHT_LANGUAGE_BY_EXTENSION[path.extname(fileName)];
}

export function highlightTextLines(value: string, filePath: string): string[] {
  const normalized = value.replace(/\r\n?/gu, "\n");
  const language = syntaxLanguageFor(filePath);
  return language && Buffer.byteLength(normalized, "utf8") <= MAX_SYNTAX_HIGHLIGHT_BYTES
    ? highlightLines(normalized, language)
    : normalized.split("\n").map(escapeHtml);
}

export function highlightLines(value: string, language: string): string[] {
  try {
    return language === "markdown" ? highlightMarkdownLines(value) : highlightLanguageLines(value, language);
  } catch {
    return value.split("\n").map(escapeHtml);
  }
}

function highlightLanguageLines(value: string, language: string): string[] {
  return splitHighlightedLines(hljs.highlight(value, { language, ignoreIllegals: true }).value);
}

function markdownSpan(kind: string, html: string): string {
  return html ? `<span class="hljs-md-${kind}">${html}</span>` : "";
}

function highlightMarkdownLines(value: string): string[] {
  const source = value.split("\n");
  const blocks: Token[] = [];
  markdownSource.block.parse(value, markdownSource, {}, blocks);
  const tableHeadings = new Set<number>();
  const fences = [];
  for (const block of blocks) {
    if (!block.map) continue;
    if (block.type === "thead_open") tableHeadings.add(block.map[0]);
    if (block.type === "fence") fences.push({ token: block, range: block.map });
  }

  const lines: string[] = [];
  function appendProse(end: number): void {
    const start = lines.length;
    if (start >= end) return;
    const prose = highlightLanguageLines(source.slice(start, end).join("\n"), "markdown");
    for (const [offset, html] of prose.entries()) {
      const index = start + offset;
      if (tableHeadings.has(index)) lines.push(markdownSpan("table-heading", markdownSpan("prose", html)));
      else if (tableHeadings.has(index - 1)) lines.push(markdownSpan("delimiter", escapeHtml(source[index]!)));
      else lines.push(html.includes("<span ") ? markdownSpan("prose", html) : html);
    }
  }

  for (const { token, range: [start, end] } of fences) {
    appendProse(start);
    lines.push(markdownSpan("delimiter", escapeHtml(source[start]!)));
    const body = token.content ? token.content.replace(/\n$/u, "").split("\n") : [];
    const language = token.info.trim().split(/\s+/u, 1)[0] ?? "";
    // The block parser removes list indentation and quote markers from the code.
    // Only use its highlighting when it can be mapped back to the original lines.
    const exact = start + 1 + body.length <= end && body.every((line, index) => source[start + 1 + index]!.endsWith(line));
    const highlighted = exact && language ? highlightPreviewCode(body.join("\n"), language) : "";
    const code = highlighted ? splitHighlightedLines(highlighted) : undefined;
    while (lines.length < end) {
      const index = lines.length;
      const raw = source[index]!;
      const offset = index - start - 1;
      const bodyLine = body[offset];
      if (bodyLine === undefined) lines.push(markdownSpan("delimiter", escapeHtml(raw)));
      else if (code) {
        const prefix = raw.slice(0, raw.length - bodyLine.length);
        lines.push(escapeHtml(prefix) + code[offset]!);
      } else lines.push(escapeHtml(raw));
    }
  }
  appendProse(source.length);
  return lines;
}

export function splitHighlightedLines(value: string): string[] {
  const lines: string[] = [];
  const openTags: string[] = [];
  const tokenPattern = /<span class="[^"]+">|<\/span>|\n/gu;
  let current = "";
  let offset = 0;
  for (const match of value.matchAll(tokenPattern)) {
    const token = match[0];
    const index = match.index ?? offset;
    current += value.slice(offset, index);
    offset = index + token.length;
    if (token === "\n") {
      current += "</span>".repeat(openTags.length);
      lines.push(current);
      current = openTags.join("");
    } else if (token === "</span>") {
      current += token;
      openTags.pop();
    } else {
      current += token;
      openTags.push(token);
    }
  }
  current += value.slice(offset);
  current += "</span>".repeat(openTags.length);
  lines.push(current);
  return lines;
}

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

export const MARKDOWN_SOURCE_SYNTAX_CSS = `
.code :is(.hljs-md-prose .hljs-section,.hljs-md-table-heading) { color:var(--md-heading, light-dark(#2059a0,#94bfff)); font-weight:600; }
.code .hljs-md-prose .hljs-quote { color:var(--md-quote, light-dark(#556273,#adb8c8)); }
.code .hljs-md-prose .hljs-string { color:var(--md-string, light-dark(#6542a3,#c8b0fa)); }
.code .hljs-md-prose :is(.hljs-link,.hljs-symbol) { color:var(--md-link, light-dark(#485e81,#a4b6d7)); }
.code .hljs-md-prose .hljs-bullet { color:var(--md-bullet, light-dark(#365f96,#8faee1)); }
.code .hljs-md-prose .hljs-code { color:var(--md-code, light-dark(#914818,#f1c38e)); }
.code .hljs-md-delimiter { color:var(--md-delimiter, light-dark(#5b6476,#99a3b7)); }
`;

export const PREVIEW_SYNTAX_CSS = `
.markdown pre { --syntax-comment:#667080; --syntax-keyword:#9639a5; --syntax-string:#087f5b; --syntax-number:#986801; --syntax-title:#005cc5; --syntax-deletion:#b31d28; }
.markdown pre .hljs-comment, .markdown pre .hljs-quote { color:var(--syntax-comment); }
.markdown pre .hljs-keyword, .markdown pre .hljs-selector-tag, .markdown pre .hljs-literal, .markdown pre .hljs-section, .markdown pre .hljs-link { color:var(--syntax-keyword); }
.markdown pre .hljs-string, .markdown pre .hljs-regexp, .markdown pre .hljs-name, .markdown pre .hljs-type, .markdown pre .hljs-attribute, .markdown pre .hljs-symbol, .markdown pre .hljs-bullet, .markdown pre .hljs-addition, .markdown pre .hljs-variable, .markdown pre .hljs-template-tag, .markdown pre .hljs-template-variable { color:var(--syntax-string); }
.markdown pre .hljs-number, .markdown pre .hljs-meta, .markdown pre .hljs-built_in, .markdown pre .hljs-builtin-name, .markdown pre .hljs-params, .markdown pre .hljs-attr { color:var(--syntax-number); }
.markdown pre .hljs-title { color:var(--syntax-title); }
.markdown pre .hljs-deletion { color:var(--syntax-deletion); }
@media (prefers-color-scheme:dark) {
  .markdown pre { --syntax-comment:#8b949e; --syntax-keyword:#ff7b72; --syntax-string:#a5d6ff; --syntax-number:#d2a8ff; --syntax-title:#79c0ff; --syntax-deletion:#ffdcd7; }
}
`;
