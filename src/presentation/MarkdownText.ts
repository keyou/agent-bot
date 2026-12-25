import MarkdownIt from "markdown-it";

const markdownParser = new MarkdownIt();
const entityReference = /&(?:#(?:x[a-f0-9]{1,8}|[0-9]{1,8})|[a-z][a-z0-9]{1,31});/gi;

export function markdownCodeRanges(markdown: string): Array<[number, number]> {
  const lineOffsets = [0, ...[...markdown.matchAll(/\r\n?|\n/gu)].map(match => match.index + match[0].length)];
  const ranges: Array<[number, number]> = [];
  for (const token of markdownParser.parse(markdown, {})) {
    if (!token.map) continue;
    const start = lineOffsets[token.map[0]] ?? markdown.length;
    const end = lineOffsets[token.map[1]] ?? markdown.length;
    if (token.type === "fence" || token.type === "code_block") {
      ranges.push([start, end]);
    } else if (token.type === "inline") {
      const text = markdown.slice(start, end);
      const runs = [...text.matchAll(/`+/gu)];
      for (let index = 0; index < runs.length; index += 1) {
        const opener = runs[index]!;
        if (escapedAt(text, opener.index)) continue;
        let closing = index + 1;
        while (closing < runs.length && runs[closing]![0].length !== opener[0].length) closing++;
        if (closing === runs.length) continue;
        const closer = runs[closing]!;
        ranges.push([start + opener.index, start + closer.index + closer[0].length]);
        index = closing;
      }
    }
  }
  return ranges;
}

export function escapedAt(text: string, offset: number): boolean {
  let slashes = 0;
  while (offset > 0 && text[--offset] === "\\") slashes += 1;
  return slashes % 2 !== 0;
}

// Decode only entity references, never Markdown escapes or a second layer of HTML.
export function decodeMarkdownTextEntities(text: string): string {
  if (!text.includes("&") || text.search(entityReference) === -1) return text;
  const code = markdownCodeRanges(text);
  let range = 0;
  const result = text.replace(entityReference, (entity, offset: number) => {
    while (range < code.length && code[range]![1] <= offset) range++;
    if ((range < code.length && code[range]![0] <= offset) || escapedAt(text, offset)) return entity;
    const value = markdownParser.utils.unescapeAll(entity);
    // Do not turn visible character references into hidden direction overrides.
    return /[\u202a-\u202e\u2066-\u2069]/u.test(value) ? entity : value;
  });
  if (result === text) return text;
  // Keep literal indentation and newlines; only drop added edge whitespace.
  const leading = text.length - text.trimStart().length;
  const end = result.length - (text.length - text.trimEnd().length);
  return result.slice(0, leading) + result.slice(leading, end).trim() + result.slice(end);
}
