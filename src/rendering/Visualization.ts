import type MarkdownIt from "markdown-it";

export interface Visualization {
  path: string;
  title?: string;
  mode?: "wide";
}

const marker = /^\uE200visualize\uE202(\{.*\})\uE201$/u;

/** Only a standalone block can request a visualization. Code spans and fences stay literal. */
export function enableVisualizations(markdown: InstanceType<typeof MarkdownIt>): void {
  markdown.block.ruler.before("paragraph", "visualize", (state, line, _end, silent) => {
    const start = state.bMarks[line]! + state.tShift[line]!;
    if (state.src.charCodeAt(start) !== 0xe200 || state.sCount[line]! - state.blkIndent >= 4) return false;
    const match = marker.exec(state.src.slice(start, state.eMarks[line]).trimEnd());
    if (!match) return false;
    let value: Visualization;
    try { value = JSON.parse(match[1]!); } catch { return false; }
    if (typeof value.path !== "string" || !value.path || value.path.length > 4096
      || (value.title !== undefined && typeof value.title !== "string")
      || (value.mode !== undefined && value.mode !== "wide")) return false;
    if (!silent) {
      const token = state.push("visualize", "", 0);
      token.map = [line, line + 1];
      token.content = value.path;
      token.meta = { visualization: value };
      state.line = line + 1;
    }
    return true;
  }, { alt: ["paragraph"] });
}

export function visualizationHtml(value: Visualization, source: string | undefined, resource: (url: string) => string, language: "zh" | "en", escape: (text: string) => string): string {
  const title = value.title?.trim() || (language === "zh" ? "交互图表" : "Interactive visualization");
  const unavailable = '<p class="visualization-unavailable">' + escape(title) + (language === "zh" ? "暂时无法预览" : " is unavailable") + '</p>\n';
  if (!source || !/^\/(?:[^/?#\\]+\/)*workspace\/visualization\?/u.test(source)) return unavailable;
  let url: string;
  try { url = resource(source); } catch { return unavailable; }
  return '<iframe class="workspace-visualization' + (value.mode === "wide" ? " wide" : "") + '" title="' + escape(title)
    + '" sandbox="allow-scripts" loading="lazy" referrerpolicy="no-referrer" data-preview-key="' + escape(source)
    + '" src="' + escape(url) + '"></iframe>\n';
}
