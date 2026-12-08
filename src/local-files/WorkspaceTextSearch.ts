import { createReadStream } from "node:fs";

const PAGE_SIZE = 64;
const CONTEXT = 96;

export async function searchWorkspaceText(file: string, encoding: string, query: string, page: number, signal: AbortSignal) {
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "giu");
  const start = page * PAGE_SIZE;
  const matches: Array<{ line: number; column: number; prefix: string; value: string; suffix: string }> = [];
  let total = 0, line = 1, column = 0, tail = "", trailingCR = false;

  const scan = (decoded: string, final = false) => {
    let next = (trailingCR ? "\r" : "") + decoded;
    trailingCR = !final && next.endsWith("\r");
    if (trailingCR) next = next.slice(0, -1);
    const text = tail + next.replace(/\r\n?/gu, "\n");
    // Defer positions near a chunk boundary until their entire match is available.
    let end = final ? text.length : Math.max(0, text.length - query.length - CONTEXT);
    if (end && /[\uD800-\uDBFF]/u.test(text[end - 1]!)) end--;
    let cursor = 0;
    const advance = (position: number) => {
      for (let newline = text.indexOf("\n", cursor); newline >= 0 && newline < position; newline = text.indexOf("\n", cursor)) {
        line++;
        column = 0;
        cursor = newline + 1;
      }
      column += position - cursor;
      cursor = position;
    };
    pattern.lastIndex = 0;
    for (let match = pattern.exec(text); match && match.index < end; match = pattern.exec(text)) {
      const position = match.index, value = match[0], after = position + value.length;
      if (total >= start && matches.length < PAGE_SIZE) {
        advance(position);
        const before = Math.max(position - CONTEXT, column ? text.lastIndexOf("\n", position - 1) + 1 : position);
        const newline = text.indexOf("\n", after);
        const stop = Math.min(after + CONTEXT, newline < 0 ? text.length : newline);
        matches.push({ line, column, prefix: text.slice(before, position), value, suffix: text.slice(after, stop) });
      }
      total++;
      end = Math.max(end, after);
    }
    advance(end);
    tail = text.slice(end);
  };

  const decoder = new TextDecoder(encoding);
  for await (const bytes of createReadStream(file, { signal })) scan(decoder.decode(bytes, { stream: true }));
  scan(decoder.decode(), true);
  return { total, start, pageSize: PAGE_SIZE, matches };
}
