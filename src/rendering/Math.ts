import katex from "katex";
import type MarkdownIt from "markdown-it";

const maxLength = 8192;
const delimiters = new Map([["\\(", "\\)"], ["\\[", "\\]"], ["$$", "$$"], ["$", "$"], ["[", "]"]]);

function closingIndex(text: string, from: number, end: number, close: string): number {
  for (let i = from; i <= end - close.length; i++) {
    if (text.startsWith(close, i)) return i;
    if (text[i] === "\\") i++;
  }
  return -1;
}

export function enableMath(markdown: InstanceType<typeof MarkdownIt>): void {
  // Read display math before Markdown treats its lines as paragraphs, lists or headings.
  markdown.block.ruler.before("fence", "math_block", (state, start, end, silent) => {
    const pos = state.bMarks[start]! + state.tShift[start]!;
    if (state.sCount[start]! - state.blkIndent >= 4) return false;
    const open = state.src.startsWith("\\[", pos) ? "\\[" : state.src.startsWith("$$", pos) ? "$$"
      : state.src[pos] === "[" && state.src.slice(pos, state.eMarks[start]).trimEnd() === "[" ? "[" : "";
    if (!open) return false;
    const close = delimiters.get(open)!;
    for (let line = start; line < end && state.eMarks[line]! - pos <= maxLength; line++) {
      if (state.sCount[line]! < state.blkIndent && !state.isEmpty(line)) break;
      const from = line === start ? pos + open.length : state.bMarks[line]! + state.tShift[line]!;
      const last = state.eMarks[line]!;
      const at = open === "[" ? (state.src.slice(from, last).trimEnd() === "]" ? from : -1)
        : closingIndex(state.src, from, last, close);
      if (at < 0) continue;
      if (state.src.slice(at + close.length, last).trim()) return false;
      const raw = state.getLines(start, line + 1, state.blkIndent, false).trim();
      const content = raw.slice(open.length, -close.length);
      // Some agents emit bare bracket lines. Never turn ordinary bracketed prose into math.
      if (!content.trim() || (open === "[" && !/\\(?:text|frac|sqrt|sum|int|begin|mathrm|mathbf)\b/u.test(content))) return false;
      if (!silent) {
        const token = state.push("math_block", "div", 0);
        token.map = [start, line + 1];
        token.markup = open;
        token.content = content;
        state.line = line + 1;
      }
      return true;
    }
    return false;
  }, { alt: ["paragraph"] });

  markdown.inline.ruler.before("escape", "math_inline", (state, silent) => {
    const { src, pos, posMax } = state;
    if (src[pos] !== "\\" && src[pos] !== "$") return false;
    const open = src[pos] === "$" && src[pos + 1] !== "$" ? "$" : src.slice(pos, pos + 2);
    const close = delimiters.get(open);
    if (!close) return false;
    const from = pos + open.length;
    if (open === "$" && /\s/u.test(src[from]!)) return false;
    const at = closingIndex(src, from, Math.min(posMax, pos + maxLength), close);
    if (at <= from || (open === "$" && (/\s/u.test(src[at - 1]!) || /\d/u.test(src[at + 1]!)))) return false;
    if (!silent) {
      const token = state.push("math_inline", "span", 0);
      token.markup = open;
      token.content = src.slice(from, at);
    }
    state.pos = at + close.length;
    return true;
  });

  markdown.renderer.rules.math_block = markdown.renderer.rules.math_inline = (tokens, index, _options, _env, renderer) => {
    const token = tokens[index]!, open = token.markup;
    const displayMode = open !== "$" && open !== "\\(";
    let body: string;
    try {
      body = katex.renderToString(token.content.trim(), {
        output: "mathml", displayMode, trust: false, strict: "ignore", maxExpand: 500, maxSize: 20,
      });
    } catch {
      body = markdown.utils.escapeHtml(open + token.content + delimiters.get(open));
    }
    const classes = displayMode ? "markdown-math markdown-math-display" : "markdown-math";
    return "<" + token.tag + ' class="' + classes + '"' + renderer.renderAttrs(token) + ">" + body + "</" + token.tag + ">";
  };
}
