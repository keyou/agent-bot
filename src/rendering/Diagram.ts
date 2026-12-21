import type MarkdownIt from "markdown-it";

export function enableDiagramFences(markdown: InstanceType<typeof MarkdownIt>, { noscript = true } = {}): void {
  const original = markdown.renderer.rules.fence!;
  markdown.renderer.rules.fence = (tokens, index, options, environment, renderer) => {
    const token = tokens[index]!;
    if (!/^(mermaid|flowchart)$/iu.test(token.info.trim())) return original(tokens, index, options, environment, renderer);
    const zh = environment?.language !== "en";
    const source = markdown.utils.escapeHtml(token.content);
    return `<div class="diagram" data-diagram data-diagram-size="fit" data-preview-key="diagram:${index}">
      <div class="diagram-toolbar" role="group" aria-label="${zh ? "图表显示模式" : "Diagram display mode"}">
        <button type="button" data-diagram-mode="preview" aria-pressed="true">${zh ? "预览" : "Preview"}</button>
        <button type="button" data-diagram-mode="source" aria-pressed="false">${zh ? "源码" : "Source"}</button>
        <button type="button" data-diagram-size-toggle hidden>${zh ? "原大" : "Actual size"}</button>
      </div>
      <p class="diagram-notice" role="status">${zh ? "正在渲染图表…" : "Rendering diagram…"}</p>
      <div class="diagram-preview" role="img" aria-label="${zh ? "Mermaid 图表" : "Mermaid diagram"}"></div>
      <pre class="diagram-source" hidden><code>${source}</code></pre>
      ${noscript ? `<noscript><pre><code>${source}</code></pre></noscript>` : ""}
    </div>`;
  };
}
