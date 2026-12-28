import type MarkdownIt from "markdown-it";

export function isTextDiagram(info: string, text: string): boolean {
  const language = info.trim().split(/\s+/u, 1)[0];
  if (language && !/^(?:text|txt|plain|plain_?text|ascii|ascii-?art|tree)$/iu.test(language)) return false;
  return /[\u2500-\u259f▲▼◀▶]/u.test(text)
    || (/\n[^\n]/u.test(text) && /[←↑→↓↔↕]|[-=]>|<[-=]|\+[-=]{2}|^[ \t]*\|/mu.test(text));
}

function zoomButton(direction: "in" | "out", label: string): string {
  return `<button type="button" data-diagram-zoom="${direction}" aria-label="${label}" title="${label}" hidden>
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
      <circle cx="10" cy="10" r="6"/><path d="m14.5 14.5 5 5M7 10h6${direction === "in" ? "m-3-3v6" : ""}"/>
    </svg>
  </button>`;
}

export function enableDiagramFences(markdown: InstanceType<typeof MarkdownIt>, { noscript = true } = {}): void {
  const original = markdown.renderer.rules.fence!;
  markdown.renderer.rules.fence = (tokens, index, options, environment, renderer) => {
    const token = tokens[index]!;
    if (!/^(mermaid|flowchart)$/iu.test(token.info.trim())) return original(tokens, index, options, environment, renderer);
    const zh = environment?.language !== "en";
    const source = markdown.utils.escapeHtml(token.content);
    return `<div class="diagram" data-diagram data-preview-key="diagram:${index}">
      <div class="diagram-toolbar" role="group" aria-label="${zh ? "图表显示模式" : "Diagram display mode"}">
        <button type="button" data-diagram-mode="preview" aria-pressed="true">${zh ? "预览" : "Preview"}</button>
        <button type="button" data-diagram-mode="source" aria-pressed="false">${zh ? "源码" : "Source"}</button>
        ${zoomButton("out", zh ? "缩小" : "Zoom out")}
        <button type="button" data-diagram-size-toggle title="${zh ? "恢复到 100%" : "Reset zoom to 100%"}" hidden>100%</button>
        ${zoomButton("in", zh ? "放大" : "Zoom in")}
      </div>
      <p class="diagram-notice" role="status">${zh ? "正在渲染图表…" : "Rendering diagram…"}</p>
      <div class="diagram-preview" role="img" aria-label="${zh ? "Mermaid 图表" : "Mermaid diagram"}"></div>
      <pre class="diagram-source" hidden><code>${source}</code></pre>
      ${noscript ? `<noscript><pre><code>${source}</code></pre></noscript>` : ""}
    </div>`;
  };
}
