import { describe, expect, it } from "vitest";
import { renderMarkdownDocument } from "../../src/rendering/Markdown.js";

function render(text: string) {
  return renderMarkdownDocument({ kind: "markdown", text });
}

describe("Markdown math", () => {
  it.each([["\\[", "\\]"], ["$$", "$$"], ["[", "]"]])("renders %s display math with Chinese subscripts", (open, close) => {
    const html = render([
      "核心指标：", open,
      String.raw`\text{Observation Age}`,
      String.raw`= T_{\text{应用收到动作}}-T_{\text{动作所依据画面的采集时间}}`,
      close, "继续说明。",
    ].join("\n"));
    expect(html).toContain("</p>\n<div class=\"markdown-math markdown-math-display\"");
    expect(html).toContain('display="block"');
    expect(html).toContain("<msub><mi>T</mi><mtext>应用收到动作</mtext></msub>");
    expect(html).toContain("<msub><mi>T</mi><mtext>动作所依据画面的采集时间</mtext></msub>");
    expect(html).toContain("<p>继续说明。</p>");
  });

  it("keeps inline math in prose and handles escaped dollars inside a formula", () => {
    const html = render(String.raw`行内 $x^2$ 和 \(\frac{1}{2}\) 的价格为 $\$5$。`);
    expect(html.match(/<math /gu)).toHaveLength(3);
    expect(html).toContain("<msup>");
    expect(html).toContain("<mfrac>");
    expect(html).not.toContain("markdown-math-display");
  });

  it("preserves Markdown file line mapping for multiline math", () => {
    const html = renderMarkdownDocument({ kind: "markdown", context: "file", text: "# Math\n\n$$\na=b\n\n+c\n$$" });
    expect(html).toContain('data-source-start="3" data-source-end="7"');
    expect(html).toContain("<math ");
  });

  it("leaves Markdown syntax, prices, escaped dollars and code examples alone", () => {
    const html = render([
      "[文档](https://example.com) 价格 $5 和 $10。", "", "[", "说明", "]", "",
      String.raw`\$x\$`, "", "`$x$`", "", "```tex", "\\[a+b\\]", "```",
    ].join("\n"));
    expect(html).not.toContain("<math ");
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain("$5 和 $10");
    expect(html).toContain("<code>$x$</code>");
  });

  it("escapes invalid input and never enables TeX links or images", () => {
    const html = render(String.raw`$$\frac{<img src=x>}{$$

\(\href{javascript:alert(1)}{click}\) and $\includegraphics{https://example.com/test.png}$`);
    expect(html).toContain("$$\\frac{&lt;img src=x&gt;}{$$");
    expect(html).not.toMatch(/<(?:img|a|mglyph)\b/u);
  });
});
