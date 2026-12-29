import MarkdownIt from "markdown-it";
import { enableDiagramFences, isTextDiagram } from "./Diagram.js";
import { enableMath } from "./Math.js";
import { enableVisualizations, visualizationHtml, type Visualization } from "./Visualization.js";
import { highlightPreviewCode, highlightLines, MAX_SYNTAX_HIGHLIGHT_BYTES } from "./Syntax.js";
import type { MarkdownDocument } from "../protocol/WorkspaceContent.js";

function createMarkdown(file: boolean, lightweight = false) {
const markdown: InstanceType<typeof MarkdownIt> = new MarkdownIt({ html: false, breaks: !file, linkify: true, highlight: file ? (text, language): string => {
  const content = !lightweight && new TextEncoder().encode(text).byteLength <= MAX_SYNTAX_HIGHLIGHT_BYTES
    ? highlightLines(text, language).join('\n') : markdown.utils.escapeHtml(text);
  return '<pre class="markdown-code-block hljs"><code' + (language ? ' class="language-' + markdown.utils.escapeHtml(language) + '"' : '')
    + '>' + content + '</code></pre>';
} : highlightPreviewCode });
enableMath(markdown);
enableDiagramFences(markdown, { noscript: false });
if (!file) {
  enableVisualizations(markdown);
  markdown.renderer.rules.visualize = (tokens, index) => tokens[index]!.content;
}
markdown.renderer.rules.table_open = (tokens, index, options, _env, renderer) =>
  '<div class="markdown-table-scroll" role="region" aria-label="Markdown 表格" tabindex="0">' + renderer.renderToken(tokens, index, options);
markdown.renderer.rules.table_close = () => '</table></div>\n';
const validate = markdown.validateLink.bind(markdown);
markdown.validateLink = value => /^file:/iu.test(value) || /^\/?[a-z]:[\\/]/iu.test(value) || validate(value);
for (const kind of ["fence", "code_block"] as const) {
  const render = markdown.renderer.rules[kind]!;
  markdown.renderer.rules[kind] = (tokens, index, options, env, renderer) => {
    const token = tokens[index]!;
    const html = isTextDiagram(token.info, token.content)
      ? '<pre class="markdown-code-block text-diagram"><code>' + markdown.utils.escapeHtml(token.content) + '</code></pre>\n'
      : render(tokens, index, options, env, renderer);
    return file && token.map ? `<div data-source-start="${token.map[0] + 1}" data-source-end="${token.map[1]}">${html}</div>\n` : html;
  };
}
return markdown;
}
const chatMarkdown = createMarkdown(false), fileMarkdown = createMarkdown(true), pagedMarkdown = createMarkdown(true, true);
const allowedAttributes = new Set(["href", "src", "rel", "target", "data-chat-file", "data-tooltip", "data-workspace-entry", "data-workspace-commit", "loading", "decoding", "alt", "title"]);
export function renderMarkdownDocument(document: MarkdownDocument, resource: (url: string) => string = value => value, language: "zh" | "en" = "zh"): string {
  const file = document.context === "file", markdown = !file ? chatMarkdown : document.page ? pagedMarkdown : fileMarkdown;
  if (document.plain && document.page) {
    return `<pre class="markdown-code-block" data-source-start="${Number(document.page.start)}" data-source-end="${Number(document.page.end)}"><code>${markdown.utils.escapeHtml(document.text)}</code></pre>`;
  }
  const plain = () => '<p>' + markdown.utils.escapeHtml(document.text).replace(/\r?\n/gu, '<br>\n') + '</p>';
  if (document.plain || document.text.length > (file ? 2 * 1024 * 1024 : 48_000)) return plain();
  const environment = {language}, tokens = markdown.parse(document.text, environment);
  const offset = (document.page?.start ?? 1) - 1;
  if (file) for (const token of tokens) {
    if (offset && token.map) token.map = [token.map[0] + offset, token.map[1] + offset];
    if (token.map && !token.hidden && token.tag && token.nesting >= 0) {
      token.attrSet("data-source-start", String(token.map[0] + 1));
      token.attrSet("data-source-end", String(token.map[1]));
    }
  }
  const visit = (items: typeof tokens): void => {
    for (const item of items) {
      if (item.type === "visualize") {
        const value = item.meta!.visualization as Visualization;
        const source = document.visualizations && Object.hasOwn(document.visualizations, value.path) ? document.visualizations[value.path] : undefined;
        item.content = visualizationHtml(value, source, resource, language, markdown.utils.escapeHtml);
      }
      const kind = item.type === "link_open" ? "link" : item.type === "image" ? "image" : undefined;
      if (kind) {
        const attribute = kind === "link" ? "href" : "src", source = String(item.attrGet(attribute) ?? "");
        const references = document.references?.[kind];
        const mapped = references && Object.hasOwn(references, source) ? references[source] : undefined;
        if (mapped) {
          const title = item.attrGet("title");
          item.attrs = Object.entries(mapped).filter(([name]) => allowedAttributes.has(name) && name !== "title" && name !== "alt");
          if (title !== null) item.attrSet("title", title);
          const url = String(item.attrGet(attribute) ?? "");
          if (url && !url.startsWith("#")) {
            if (!chatMarkdown.validateLink(url) || /^file:/iu.test(url)) item.attrs = item.attrs.filter(([name]) => name !== attribute);
            else {
              // The SDK rebases authorized host resources and rejects unrelated origins.
              try { item.attrSet(attribute, resource(url)); }
              catch { if (kind === "image") item.attrs = item.attrs.filter(([name]) => name !== attribute); }
            }
          }
        } else if (mapped === null || /^file:|^\/?[a-z]:[\\/]/iu.test(source) || kind === "image" && !/^data:image\/(?:gif|png|jpeg|webp);base64,/iu.test(source)) {
          if (kind === "image") { item.type = "text"; item.content = item.content ? "[图片不可用：" + item.content + "]" : "[图片不可用]"; }
          else item.attrs = item.attrs?.filter(([name]) => name !== attribute) ?? null;
        }
        if (kind === "link") { item.attrSet("rel", "noreferrer noopener"); item.attrSet("target", "_blank"); }
        if (kind === "image") { item.attrSet("alt", item.content); item.attrSet("loading", "lazy"); item.attrSet("decoding", "async"); }
      }
      if (item.children) visit(item.children);
    }
  };
  visit(tokens);
  const html = markdown.renderer.render(tokens, markdown.options, environment);
  return file || html.length <= (document.short ? 12_000 : 220_000) ? html : plain();
}
