export interface WorkspaceFindOptions {
  matchCase?: boolean;
  wholeWord?: boolean;
  regex?: boolean;
}

export function workspaceFindPattern(query: string, options: WorkspaceFindOptions): RegExp {
  const flags = options.matchCase ? "gu" : "giu";
  const source = options.regex ? new RegExp(query, flags).source : query.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const word = "[\\p{L}\\p{N}\\p{M}\\p{Pc}$]";
  return new RegExp(options.wholeWord ? "(?<!" + word + ")(?:" + source + ")(?!" + word + ")" : source,
    flags);
}

export function* workspaceFindOccurrences(text: string, pattern: RegExp, byLine = false) {
  if (!byLine) {
    for (const match of text.matchAll(pattern)) if (match[0]) yield { index: match.index!, value: match[0] };
    return;
  }
  let start = 0;
  while (start < text.length) {
    const newline = text.indexOf("\n", start);
    const end = newline < 0 ? text.length : newline;
    for (const match of text.slice(start, end).matchAll(pattern)) {
      if (match[0]) yield { index: start + match.index!, value: match[0] };
    }
    start = end + 1;
  }
}

export function workspaceFindRows(
  rows: { id: string; text: string }[], query: string, options: WorkspaceFindOptions, page: number,
  origin?: { id?: string; column: number },
) {
  const pageSize = 64, pattern = workspaceFindPattern(query, options);
  let total = 0, start = page * pageSize, focusIndex: number | undefined, fromColumn: number | undefined;
  const matches: { row: number; column: number; value: string }[] = [];
  for (const [row, { id, text }] of rows.entries()) {
    if (origin && id === origin.id) fromColumn = origin.column;
    for (const { index, value } of workspaceFindOccurrences(text, pattern, options.regex)) {
      if (focusIndex === undefined && fromColumn !== undefined && index + value.length > fromColumn) {
        focusIndex = total;
        if (total >= pageSize) { start = total; matches.length = 0; }
      }
      if (total >= start && matches.length < pageSize) matches.push({ row, column: index, value });
      total++;
    }
    if (fromColumn !== undefined) fromColumn = 0;
  }
  return { matches, start, total, pageSize, focusIndex: focusIndex ?? 0 };
}

export const WORKSPACE_FIND_PATTERN_SCRIPT =
  workspaceFindPattern.toString() + "\n" + workspaceFindOccurrences.toString() + "\n" + workspaceFindRows.toString() + "\n";

export const WORKSPACE_FIND_WORKER_SCRIPT = WORKSPACE_FIND_PATTERN_SCRIPT + `
self.onmessage = ({ data }) => {
  const { query, options, rows, page, origin, text } = data;
  if (rows) { self.postMessage(workspaceFindRows(rows,query,options,page,origin)); return; }
  const matches = [];
  for (const hit of workspaceFindOccurrences(text,workspaceFindPattern(query,options),true)) {
    matches.push(hit);
    if (matches.length >= 4096) break;
  }
  self.postMessage(matches);
};
`;
