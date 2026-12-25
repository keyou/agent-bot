import { expect, test } from "vitest";
import { decodeMarkdownTextEntities as decode } from "../../src/presentation/MarkdownText.js";

test("decodes named, decimal and hexadecimal references in external plain text", () => {
  expect(decode("&#x20;agentkaka.com 这个域名解析出问题了？在浏览器打不开\n")).toBe("agentkaka.com 这个域名解析出问题了？在浏览器打不开\n");
  expect(decode("&nbsp;&#32;&#X20;a&Tab;b&#10;c&NewLine;d&#x3000;")).toBe("a\tb\nc\nd");
  expect(decode("&lt;a&gt; &quot;A&amp;B&quot; &#39;x&apos; &copy; &rarr; &#x1F600;")).toBe("<a> \"A&B\" 'x' \u00a9 \u2192 \u{1F600}");
  expect(decode("&amp;lt;img&amp;gt;")).toBe("&lt;img&gt;");
  expect(decode("\n&#32;hello&Tab;\r\n")).toBe("\nhello\r\n");
});

test("keeps code, literal escapes, unknown references and unsafe character codes intact", () => {
  const code = ["    &lt;code&gt;", "", "`&#32;` and ``a ` &quot;``", "~~~", "&amp;", "~~~",
    "```html", "&#x20;", "```", "C:\\path\\_name \\&amp; &unknown; &#0; &#xD800; &#x110000; &#x202E;"].join("\n");
  expect(decode(code + "\nA&amp;B")).toBe(code + "\nA&B");
});
