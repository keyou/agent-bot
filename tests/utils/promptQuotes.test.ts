import { expect, test } from "vitest";
import { appendPromptQuotes, promptQuotesSchema, promptQuoteTextLength } from "../../src/utils/promptQuotes.js";

test("a file group sends all paths with one note and counts the note only once", () => {
  const files = [{path:"/p/a.ts"},{path:"/p/b.ts",originalPath:"/p/old.ts"}];
  const note = "Review both";
  const quotes = promptQuotesSchema.parse([{kind:"annotation",source:{files},note}]);
  expect(appendPromptQuotes("Check",quotes)).toBe([
    "Check", "", "批注来源：", "    /p/a.ts", "    /p/b.ts · 变更前的文件：/p/old.ts", "用户批注：", "    Review both",
  ].join("\n"));
  expect(promptQuoteTextLength(quotes[0]!)).toBe("/p/a.ts/p/b.ts/p/old.ts".length+note.length);
  for (const invalid of [[],[files[0]],[files[0],{path:""}],[files[0],{files}]]) {
    expect(promptQuotesSchema.safeParse([{kind:"reference",source:{files:invalid}}]).success).toBe(false);
  }
});
