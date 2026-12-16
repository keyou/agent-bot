export type InlineSpan = [start: number, end: number];
type Pair = [left: number, right: number];
type LineChange = { left: number; right: number; removed: InlineSpan[]; added: InlineSpan[] };

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const MAX_LINES = 16;
const MAX_CHARACTERS = 768;
const MAX_FRAGMENTS = 6;
const MAX_CHANGED = 120;
const SKIP_RIGHT = 0, SKIP_LEFT = 1, MATCH = 2;

// Use the same ordered alignment for similar lines and for equal characters within a line.
function align(n: number, m: number, weight: (i: number, j: number) => number): Pair[] {
  if (!n || !m) return [];
  const scores = new Float64Array(m + 1);
  const steps = new Uint8Array(n * m);
  for (let i = n - 1; i >= 0; i--) {
    let diagonal = 0;
    for (let j = m - 1; j >= 0; j--) {
      const skip = Math.max(scores[j + 1], scores[j]);
      const score = weight(i, j);
      const take = score + diagonal;
      steps[i * m + j] = score && take >= skip ? MATCH : scores[j] > scores[j + 1] ? SKIP_LEFT : SKIP_RIGHT;
      diagonal = scores[j];
      scores[j] = Math.max(skip, take);
    }
  }
  const pairs: Pair[] = [];
  for (let i = 0, j = 0; i < n && j < m;) {
    const step = steps[i * m + j];
    if (step === MATCH) pairs.push([i++, j++]);
    else if (step === SKIP_LEFT) i++;
    else j++;
  }
  return pairs;
}

function characters(text: string) {
  return /^[\x00-\x7f]*$/u.test(text) ? text.split("") : Array.from(graphemes.segment(text), part => part.segment);
}

function compare(left: string[], right: string[]) {
  let start = 0, end = left.length, otherEnd = right.length;
  while (start < Math.min(end, otherEnd) && left[start] === right[start]) start++;
  while (end > start && otherEnd > start && left[end - 1] === right[otherEnd - 1]) { end--; otherEnd--; }
  if (Math.max(end, otherEnd) - start > 2 * MAX_CHANGED) return;
  // An isolated letter in two different words is usually an accidental match.
  const matches = align(end - start, otherEnd - start, (i, j) => Number(left[start + i] === right[start + j]))
    .filter(([i, j], k, all) => !/^[a-z]$/iu.test(left[start + i])
      || (all[k - 1]?.[0] === i - 1 && all[k - 1]?.[1] === j - 1)
      || (all[k + 1]?.[0] === i + 1 && all[k + 1]?.[1] === j + 1));
  const removed: InlineSpan[] = [], added: InlineSpan[] = [];
  let a = start, b = start;
  for (const [i, j] of matches) {
    if (a < start + i) removed.push([a, start + i]);
    if (b < start + j) added.push([b, start + j]);
    a = start + i + 1;
    b = start + j + 1;
  }
  if (a < end) removed.push([a, end]);
  if (b < otherEnd) added.push([b, otherEnd]);
  const common = start + left.length - end + matches.length;
  const changed = Math.max(left.length, right.length) - common;
  let indent = 0;
  while (indent < start && /\s/u.test(left[indent])) indent++;
  const size = Math.max(left.length, right.length) - indent;
  if (changed > size / 2 || Math.max(removed.length, added.length) > MAX_FRAGMENTS) return;
  return { removed, added, score: size ? 1 - changed / size : 1, changed };
}

export function inlineDiff(
  removed: number, added: number, before: (i: number) => string, after: (i: number) => string,
): LineChange[] {
  if (!removed || !added || Math.max(removed, added) > MAX_LINES) return [];
  const oldLines = Array.from({ length: removed }, (_, i) => before(i));
  const newLines = Array.from({ length: added }, (_, i) => after(i));
  // Bound the total work of comparing every candidate pair, even for minified input.
  const length = (lines: string[]) => lines.reduce((sum, line) => sum + line.length, 0);
  if (Math.max(length(oldLines), length(newLines)) > MAX_CHARACTERS) return [];
  const left = oldLines.map(characters), right = newLines.map(characters);
  const candidates = left.map(line => right.map(other => compare(line, other)));
  const pairs = align(removed, added, (i, j) => candidates[i][j]?.score ?? 0);
  if (pairs.length * 2 < Math.max(removed, added)) return [];
  let changes = 0;
  const result: LineChange[] = [];
  for (const [i, j] of pairs) {
    const diff = candidates[i][j]!;
    changes += diff.changed;
    if (changes > MAX_CHANGED) return [];
    if (!diff.changed) continue;
    result.push({ left: i, right: j, removed: offsets(left[i], diff.removed), added: offsets(right[j], diff.added) });
  }
  return result;
}

function offsets(line: string[], spans: InlineSpan[]): InlineSpan[] {
  const starts = [0];
  for (const character of line) starts.push(starts[starts.length - 1] + character.length);
  return spans.map(([a, b]) => [starts[a], starts[b]]);
}

// Only wrap text inside syntax tokens. An escaped entity represents one source character.
export function markInlineChanges(html: string, spans?: InlineSpan[]): string {
  if (!spans?.length) return html;
  let offset = 0, index = 0, open = false;
  const marked = html.replace(/<[^>]+>|&(?:amp|lt|gt|quot|#39|#x27);|./gsu, token => {
    const tag = token.startsWith("<");
    if (offset === spans[index]?.[1]) index++;
    const active = !tag && offset >= spans[index]?.[0];
    if (!tag) offset += token.startsWith("&") ? 1 : token.length;
    if (active === open) return token;
    open = active;
    return (open ? '<span class="diff-inline-change">' : "</span>") + token;
  });
  return open ? marked + "</span>" : marked;
}
