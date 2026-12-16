export type InlineSpan = [start: number, end: number];
type Pair = [left: number, right: number];
type Characters = string | string[];
type LineChange = { left: number; right: number; removed: InlineSpan[]; added: InlineSpan[] };

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const MAX_LINES = 16;
const MAX_CHARACTERS = 16 * 1024;
const FULL_ALIGNMENT_LIMIT = 768;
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

function characters(text: string): Characters {
  // Index simple text directly. Only segment lines that may contain multi-unit graphemes.
  return /^[\x00-\x7f\u3000-\u3002\u3400-\u9fff]*$/u.test(text) ? text : Array.from(graphemes.segment(text), part => part.segment);
}

// Look only as far as the edit budget allows. A shared run can extend for
// thousands of characters without allocating a matrix for the whole line.
function nextRun(left: Characters, right: Characters, a: number, b: number, end: number, otherEnd: number): Pair | undefined {
  const minRun = 4, lookahead = 16;
  if (end - a < minRun || otherEnd - b < minRun) return;
  const window = right.slice(b, Math.min(otherEnd, b + MAX_CHANGED + minRun));
  let best: Pair | undefined, cost = Infinity;
  // Prefer a slightly farther match if it preserves a longer phrase around a repeated word.
  for (let i = a; i <= Math.min(end - minRun, a + MAX_CHANGED) && i - a < cost + lookahead; i++) {
    const needle = typeof window === "string" && typeof left === "string" ? left.slice(i, i + minRun) : left[i];
    for (let k = window.indexOf(needle); k >= 0 && i - a + k < cost + lookahead; k = window.indexOf(needle, k + 1)) {
      const j = b + k, distance = i - a + k;
      let length = 0;
      while (length < lookahead && i + length < end && j + length < otherEnd && left[i + length] === right[j + length]) length++;
      if (length >= minRun && distance - length < cost) {
        best = [i, j];
        cost = distance - length;
      }
    }
  }
  return best;
}

function compare(left: Characters, right: Characters, cellBudget: number) {
  if (Math.abs(left.length - right.length) > MAX_CHANGED) return;
  let start = 0, end = left.length, otherEnd = right.length;
  while (start < Math.min(end, otherEnd) && left[start] === right[start]) start++;
  while (end > start && otherEnd > start && left[end - 1] === right[otherEnd - 1]) { end--; otherEnd--; }
  const removed: InlineSpan[] = [], added: InlineSpan[] = [];
  let a = start, b = start, common = start + left.length - end;
  const width = Math.max(end, otherEnd) - start;
  if (width > 2 * MAX_CHANGED || (end - start) * (otherEnd - start) > cellBudget) {
    while (a < end && b < otherEnd) {
      const run = nextRun(left, right, a, b, end, otherEnd);
      if (!run) break;
      const [i, j] = run;
      if (a < i) removed.push([a, i]);
      if (b < j) added.push([b, j]);
      if (Math.max(removed.length, added.length) > MAX_FRAGMENTS) return;
      a = i;
      b = j;
      while (a < end && b < otherEnd && left[a] === right[b]) { a++; b++; common++; }
    }
  } else if (width > 1 && start < end && start < otherEnd) {
    // An isolated letter in two different words is usually an accidental match.
    const matches = align(end - start, otherEnd - start, (i, j) => Number(left[start + i] === right[start + j]))
      .filter(([i, j], k, all) => !/^[a-z]$/iu.test(left[start + i])
        || (all[k - 1]?.[0] === i - 1 && all[k - 1]?.[1] === j - 1)
        || (all[k + 1]?.[0] === i + 1 && all[k + 1]?.[1] === j + 1));
    for (const [i, j] of matches) {
      if (a < start + i) removed.push([a, start + i]);
      if (b < start + j) added.push([b, start + j]);
      a = start + i + 1;
      b = start + j + 1;
    }
    common += matches.length;
  }
  if (a < end) removed.push([a, end]);
  if (b < otherEnd) added.push([b, otherEnd]);
  const changed = Math.max(left.length, right.length) - common;
  let indent = 0;
  while (indent < start && /\s/u.test(left[indent])) indent++;
  const size = Math.max(left.length, right.length) - indent;
  if (changed > MAX_CHANGED || changed > size / 2 || Math.max(removed.length, added.length) > MAX_FRAGMENTS) return;
  return { removed, added, score: size ? 1 - changed / size : 1, changed };
}

export function inlineDiff(
  removed: number, added: number, before: (i: number) => string, after: (i: number) => string,
): LineChange[] {
  const rows = Math.max(removed, added);
  if (!removed || !added || rows > MAX_LINES || Math.min(removed, added) * 2 < rows) return [];
  const oldLines = Array.from({ length: removed }, (_, i) => before(i));
  const newLines = Array.from({ length: added }, (_, i) => after(i));
  // Bound the total work of comparing every candidate pair, even for minified input.
  const length = (lines: string[]) => lines.reduce((sum, line) => sum + line.length, 0);
  const size = Math.max(length(oldLines), length(newLines));
  if (size > MAX_CHARACTERS) return [];
  const left = oldLines.map(characters), right = newLines.map(characters);
  // For large blocks, allow offsets for inserted/deleted rows without comparing every long line to every other one.
  const large = size > FULL_ALIGNMENT_LIMIT;
  const band = large ? Math.abs(removed - added) + 1 : rows;
  const cellBudget = FULL_ALIGNMENT_LIMIT ** 2 / (Math.min(removed, added) * band);
  const candidates = left.map((line, i) => right.map((other, j) => {
    const offset = added > removed ? j - i : i - j;
    if (large && (offset < 0 || offset >= band)) return;
    return compare(line, other, cellBudget);
  }));
  const pairs = align(removed, added, (i, j) => candidates[i][j]?.score ?? 0);
  if (pairs.length * 2 < rows) return [];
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

function offsets(line: Characters, spans: InlineSpan[]): InlineSpan[] {
  if (typeof line === "string" || !spans.length) return spans;
  const starts = [0];
  for (const character of line) starts.push(starts[starts.length - 1] + character.length);
  return spans.map(([a, b]) => [starts[a], starts[b]]);
}

// Only wrap text inside syntax tokens. An escaped entity represents one source character.
export function markInlineChanges(html: string, spans?: InlineSpan[]): string {
  if (!spans?.length) return html;
  let offset = 0, index = 0, cursor = 0, open = false, marked = "";
  function toggle(at: number, active: boolean) {
    if (open === active) return;
    marked += html.slice(cursor, at) + (active ? '<span class="diff-inline-change">' : "</span>");
    cursor = at;
    open = active;
  }
  // Skip plain text in runs and stop scanning after the final change.
  const tokens = /<[^>]+>|&(?:amp|lt|gt|quot|#39|#x27);|[^<&]+|./gsu;
  for (let match; (match = tokens.exec(html));) {
    const token = match[0];
    if (token[0] === "<") { toggle(match.index, false); continue; }
    const limit = offset + (token[0] === "&" ? 1 : token.length);
    while (index < spans.length && spans[index][0] < limit) {
      const [start, end] = spans[index];
      toggle(match.index + Math.max(0, start - offset), true);
      if (end > limit) break;
      toggle(end === limit ? tokens.lastIndex : match.index + end - offset, false);
      index++;
    }
    if (index === spans.length) break;
    offset = limit;
  }
  toggle(html.length, false);
  return marked + html.slice(cursor);
}
