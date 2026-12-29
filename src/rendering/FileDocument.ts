import type { WorkspaceDocument } from "../protocol/WorkspaceContent.js";
import { renderMarkdownDocument } from "./Markdown.js";
import { renderDiffRows, renderGitFileDiff, renderRecordedDiff } from "./Diff.js";
import { highlightTextLines, syntaxLanguageFor } from "./Syntax.js";
import { renderCsvPreview } from "./Csv.js";

const escape = (value: string) => value.replace(/[&<>"']/gu, value => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[value]!);
const notices = (messages?: string[]) => (messages ?? []).map(message => '<div class="workspace-notice">' + escape(message) + '</div>').join("");

export function renderFileDocument(document: WorkspaceDocument, resource: (url: string) => string = value => value): string {
  switch (document.kind) {
    case "panels": return document.panels.map(panel => panel.view ? `<section data-view-panel="${panel.view}">${renderFileDocument(panel.document, resource)}</section>`
      : renderFileDocument(panel.document, resource)).join("");
    case "csv": return renderCsvPreview(document.text, document.truncated);
    case "directory": {
      const labels = {directory: ["📁", "目录"], text: ["📄", "文本"], image: ["🖼️", "图片"], pdf: ["📕", "PDF"], media: ["🎞️", "媒体"], binary: ["📦", "二进制"]};
      const rows = document.entries.map(entry => `<a class="directory-entry" href="${escape(resource(entry.url))}"><span class="entry-name">${labels[entry.kind][0]} ${escape(entry.name)}</span><span class="entry-kind">${labels[entry.kind][1]}</span><span class="entry-detail">${escape(entry.detail)}</span></a>`).join("");
      const link = (url: string | undefined, label: string) => url ? `<a href="${escape(resource(url))}">${label}</a>` : "";
      return '<div class="directory-list">' + (rows || '<div class="empty-directory">这个目录是空的。</div>') + '</div>'
        + (document.totalPages > 1 ? `<nav class="pagination">${link(document.previous, "上一页")}<span>第 ${document.page + 1}/${document.totalPages} 页</span>${link(document.next, "下一页")}</nav>` : "");
    }
    case "markdown": return notices(document.notices) + (document.context === "file" ? '<article class="markdown-body">' : "")
      + renderMarkdownDocument(document, resource) + (document.context === "file" ? '</article>' : "");
    case "source": {
      const language = syntaxLanguageFor(document.path);
      const lightweight = document.page || (language === "markdown" && (document.total || document.text.length > 32 * 1024));
      const lines = lightweight ? document.text.split("\n").map(escape) : highlightTextLines(document.text, document.path);
      const width = Math.max(2, String(document.total ?? lines.length).length);
      return notices(document.notices) + `<pre class="code hljs" style="--line-number-width:${width}ch"><code${language ? ' class="language-' + escape(language) + '"' : ''}>`
        + lines.map((line, index) => {
          const number = Number(document.firstLine ?? 1) + index;
          return `<span class="line" id="L${number}"><a class="line-number" href="#L${number}">${number}</a><span class="line-text">${line}</span></span>`;
        }).join("") + '</code></pre>';
    }
    case "media": {
      const url = escape(resource(document.url)), name = escape(document.name);
      const download = (reason: string) => {
        const parsed = new URL(resource(document.url), "http://workspace.invalid"); parsed.searchParams.set("download", "1");
        const href = parsed.origin === "http://workspace.invalid" ? parsed.pathname + parsed.search : parsed.href;
        return '<div class="file-unavailable" role="status"><span>' + escape(reason) + '</span><a class="file-download" href="' + escape(href) + '" download>下载文件</a></div>';
      };
      switch (document.media) {
        case "archive": return `<div class="file-archive" data-archive-url="${url}" data-name="${name}">正在读取压缩包目录…</div>`;
        case "audio": return `<div class="workspace-media"><audio controls src="${url}"></audio></div>`;
        case "video": return `<div class="workspace-media workspace-video"><video controls playsinline preload="metadata" src="${url}" aria-label="${name}"></video></div>`;
        case "image": return `<div class="workspace-media"><img src="${url}" alt="${name}"></div>`;
        case "html": return `<iframe class="html-preview" data-view-panel="rendered" title="HTML 预览" sandbox="allow-scripts" referrerpolicy="no-referrer" src="${url}"></iframe>`;
        case "pdf": return `<object class="workspace-pdf" type="application/pdf" data="${url}">${download("浏览器无法预览该 PDF。")}</object>`;
        case "download": return download(document.reason ?? "当前不支持预览此文件。");
      }
    }
    case "file-diff": {
      const html = renderGitFileDiff(document.patch || "diff --git a/file b/file\n", document.current, text => highlightTextLines(text, document.path));
      if (html === undefined) throw new Error("无法合并完整文件与改动，请刷新后重试。");
      return notices(document.notices) + html;
    }
    case "diff-rows": {
      const rows = document.rows.map(row => ({ ...row }));
      const highlight = (kind: "addition" | "deletion") => highlightTextLines(rows.filter(row => row.kind !== kind).map(row => row.text).join("\n"), document.path);
      const before = highlight("addition"), after = highlight("deletion");
      let left = 0, right = 0;
      return notices(document.notices) + renderDiffRows(rows, document.oldNumberWidth, document.newNumberWidth, "Git diff", row => {
        const previous = row.oldNumber ? before[left++] : undefined;
        return row.newNumber ? after[right++] : previous;
      });
    }
    case "recorded-diff": return notices(document.truncated ? ["仅显示已保存的补丁开头。"] : [])
      + renderRecordedDiff(document.patch, document.path, document.originalPath, document.additions, document.deletions);
  }
}
