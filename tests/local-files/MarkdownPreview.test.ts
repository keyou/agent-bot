import { expect, test } from "vitest";
import { MarkdownPreview } from "../../src/local-files/MarkdownPreview.js";
import { renderFileDocument } from "../../src/rendering/FileDocument.js";

test("Markdown pages preserve every line and keep oversized fenced blocks literal", () => {
  const text = "# Log\n\n~~~text\n" + "![literal](file.png)\n".repeat(1300) + "~~~\n\n# End";
  const preview = new MarkdownPreview(text, text.split("\n").length);
  const chunks: string[] = [];
  let line: number | undefined = 1;
  while (line) {
    const slice = preview.read(line, []);
    expect(slice.page?.start).toBe(line);
    expect(slice.plain).toBe(true);
    expect(renderFileDocument({ kind: "markdown", context: "file", ...slice })).not.toContain("<img");
    chunks.push(slice.text);
    line = slice.page?.next;
  }
  expect(chunks.join("\n")).toBe(text);
});

test("Markdown snapshots bound huge lines without losing the next line or creating a trailing empty page", () => {
  const text = "x".repeat(500_000) + "\r\n# End\r\n";
  const first = MarkdownPreview.fromSnapshot(text, 1);
  expect(first.text.length).toBeLessThan(33_000);
  expect(first.notices).toHaveLength(1);
  expect(first.page?.next).toBe(2);
  expect(MarkdownPreview.fromSnapshot(text, 2).text).toBe("# End\n");
  expect(MarkdownPreview.fromSnapshot("x\n".repeat(400), 1).page).toBeUndefined();
});
