/// <reference lib="dom" />
import { parseHTML } from "linkedom";
import hljs from "highlight.js/lib/common";
import { afterEach, describe, expect, test, vi } from "vitest";
import { highlightPreviewCode, highlightTextLines, MAX_PREVIEW_HIGHLIGHT_BYTES } from "../../src/local-files/PreviewSyntaxHighlight.js";
import { renderTurnPreviewPage, renderTurnPreviewSnapshot } from "./TurnPresentation.js";
import type { TurnViewState } from "../../src/presentation/turnViewTypes.js";

function state(text: string): TurnViewState {
  return { sessionId: "s", turnId: "t", startedAt: 1, status: "completed", prompt: text,
    assistantText: "", finalResponse: text, plan: [], completedTools: [], failedTools: [], fileSummary: [],
    activities: [{ id: "commentary:1", kind: "assistant", text }] };
}
function fence(language: string, code: string): string { return `\`\`\`${language}\n${code}\n\`\`\``; }
function content(text: string) {
  return parseHTML(`<main>${renderTurnPreviewSnapshot(state(text)).content}</main>`).document;
}
afterEach(() => vi.restoreAllMocks());

test("distinguishes Markdown syntax and embedded code while preserving every source line", () => {
  const source = [
    "# Guide", "", "> **Example**", "", "[Guide](./guide.md) and `run`", "",
    "| Name |", "| :--- |", "| Test |", "",
    "> ~~~ts title=example", '> const view = "<script>";', "> ~~~", "",
    "````unknown", "```", "<img src=x>", "````", "",
    "~~~js", "/* a comment", "   continues */", "const next = 42;",
  ];
  const rows = highlightTextLines(source.join("\r\n") + "\r\n", "README.md").map(html =>
    parseHTML(`<div>${html}</div>`).document.querySelector("div")!);

  expect(rows.map(row => row.textContent)).toEqual([...source, ""]);
  expect(rows[0]!.querySelector(".hljs-md-prose .hljs-section")?.textContent).toBe("# Guide");
  expect(rows[2]!.querySelector(".hljs-quote .hljs-strong")).not.toBeNull();
  expect(rows[4]!.querySelector(".hljs-link")?.textContent).toBe("./guide.md");
  expect(rows[4]!.querySelector(".hljs-code")?.textContent).toBe("`run`");
  expect(rows[6]!.querySelector(".hljs-md-table-heading")).not.toBeNull();
  for (const index of [7, 10, 12, 14, 17, 19]) expect(rows[index]!.querySelector(".hljs-md-delimiter")).not.toBeNull();
  expect(rows[11]!.querySelector(".hljs-keyword")?.textContent).toBe("const");
  expect(rows[11]!.querySelector(".hljs-string")?.textContent).toBe('"<script>"');
  expect(rows[11]!.querySelector("script")).toBeNull();
  expect(rows[15]!.querySelector("span")).toBeNull();
  expect(rows[16]!.querySelector("img,span")).toBeNull();
  expect(rows[20]!.querySelector(".hljs-comment")).not.toBeNull();
  expect(rows[21]!.querySelector(".hljs-comment")).not.toBeNull();
  expect(rows[22]!.querySelector(".hljs-number")?.textContent).toBe("42");
});

describe("Turn Preview syntax highlighting", () => {
  test.each([
    ["javascript", 'const message = "hello";'], ["js", 'console.log("hello");'],
    ["jsx", 'const view = <div title="hello">World</div>;'],
    ["typescript", 'interface User { name: string; }'], ["TS", 'const count: number = 42;'],
    ["tsx", 'const view = <span>Hi</span>;'], ["python", 'def hello(name):\n    return "Hello " + name'],
    ["py", 'print("hello")'], ["bash", 'echo "$HOME"'], ["sh", 'echo "hello"'], ["zsh", 'echo "$USER"'],
    ["powershell", 'Get-Content "$HOME/test.txt"'], ["pwsh", '$value = "Hello"'], ["ps1", '$value = 123'],
    ["json", '{"enabled": true, "count": 12}'], ["yaml", 'enabled: true\ncount: 12'], ["yml", 'name: example'],
    ["sql", 'SELECT name FROM users WHERE active = true;'], ["html", '<div class="hello">World</div>'],
    ["xml", '<item id="1">value</item>'], ["css", '.item { color: red; }'],
    ["go", 'func main() { println("hello") }'], ["rust", 'fn main() { let value = 12; }'],
    ["java", 'public class Main { int count = 1; }'], ["c", '#include <stdio.h>\nint main() { return 0; }'],
    ["cpp", 'class Example { public: int value = 1; };'], ["csharp", 'public class Example { string Name = "hi"; }'],
    ["kotlin", 'fun main() { val name = "hi" }'], ["swift", 'let message = "Hello"'],
    ["dockerfile", 'FROM node:22\nRUN npm install'], ["bat", '@echo off\necho Hello'],
    ["diff", '-removed\n+added'], ["toml", '[server]\nport = 1234'],
  ])("highlights %s in prompts, Commentary and answers while preserving exact code", (language, code) => {
    const document = content(fence(language, code));
    for (const selector of [".user.prompt", ".commentary", ".final-result"]) {
      const block = document.querySelector(`${selector} pre code`)!;
      expect(block).not.toBeNull();
      expect(block.textContent).toBe(code + "\n");
      expect(block.querySelector('[class^="hljs-"]')).not.toBeNull();
    }
  });

  test.each(["", "text", "plaintext", "unknown-language", 'unknown" onclick="alert(1)', "constructor", "__proto__"])("keeps %s safe and plain", (language) => {
    const code = '<script>alert("unsafe")</script>\n  & value';
    const block = content(fence(language, code)).querySelector("pre code")!;
    expect(block.textContent).toBe(code + "\n");
    expect(block.querySelector("script,[onclick],span")).toBeNull();
  });

  test("escapes HTML in supported languages and leaves inline code, indented code and diagrams alone", () => {
    const text = [fence("html", '<img src=x onerror="evil()"><script>alert(1)</script>'),
      '`const x = "hi"`', '    const indented = 1;', fence("mermaid", "flowchart LR\nA --> B")].join("\n\n");
    const document = content(text);
    expect(document.querySelector(".user.prompt .markdown > p > code")!.textContent).toBe('const x = "hi"');
    expect(document.querySelector(".user.prompt code:not([class]) span")).toBeNull();
    expect(document.querySelector("img,script,[onerror]")).toBeNull();
    expect(document.querySelector(".diagram-source code")!.textContent).toBe("flowchart LR\nA --> B\n");
    expect(document.querySelector(".diagram-source span")).toBeNull();
  });

  test("limits highlighting by UTF-8 bytes without truncating source", () => {
    const code = `const text = "${"汉".repeat(MAX_PREVIEW_HIGHLIGHT_BYTES / 2)}";\nEND`;
    const highlight = vi.spyOn(hljs, "highlight");
    const block = content(fence("js", code)).querySelector("pre code")!;
    expect(block.textContent).toBe(code + "\n");
    expect(block.querySelector("span")).toBeNull();
    expect(highlight).not.toHaveBeenCalled();
  });

  test("falls back to escaped source on highlighter failure", () => {
    vi.spyOn(hljs, "highlight").mockImplementation(() => { throw new Error("Parser failed"); });
    const code = 'const syntax_failure_123 = "<unsafe>";';
    const block = content(fence("js", code)).querySelector("pre code")!;
    expect(block.textContent).toBe(code + "\n");
    expect(block.querySelector("unsafe,span")).toBeNull();
  });

  test("caches unchanged SSE code while bounding retained entries", () => {
    const code = 'const unique_cache_check = "ok";';
    const highlight = vi.spyOn(hljs, "highlight");
    const initial = state(fence("js", code));
    renderTurnPreviewSnapshot(initial);
    renderTurnPreviewSnapshot({ ...initial, model: "another-model" });
    expect(highlight).toHaveBeenCalledTimes(1);
    for (let index = 0; index < 33; index++) highlightPreviewCode(`const eviction_${index} = 1;`, "js");
    const calls = highlight.mock.calls.length;
    renderTurnPreviewSnapshot(initial);
    expect(highlight).toHaveBeenCalledTimes(calls + 1);
  });

  test("includes scoped light/dark colors without changing tool backgrounds or weights", () => {
    const html = renderTurnPreviewPage({ state: state(fence("js", "const x = 1;")), eventsUrl: "/events", scriptPath: "/client.js" });
    expect(html).toContain(".markdown pre .hljs-keyword");
    expect(html).toContain("@media (prefers-color-scheme:dark)");
    expect(html).toContain("--syntax-keyword:#ff7b72");
    const rule = html.match(/\.tool-content pre\{([^}]+)\}/u)?.[1];
    expect(rule).toContain("max-width:none");
    expect(rule).toContain("max-height:none");
    expect(rule).toContain("padding:0");
    expect(rule).toContain("overflow:visible");
    expect(rule).toContain("background:0 0");
  });
});
