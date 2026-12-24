export const workspaceApplyTailEdit = function applyWorkspaceTailEdit(
  before,
  delta,
) {
  if (Array.isArray(delta)) {
    if (delta.length === 1) return delta[0];
    const [left, text, right] = delta;
    if (
      typeof before !== "string" ||
      left < 0 ||
      right < 0 ||
      left + right > before.length
    )
      throw Error("Invalid text edit");
    return before.slice(0, left) + text + before.slice(before.length - right);
  }
  if (!before || typeof before !== "object")
    throw Error("Invalid tail baseline");
  const copy = Array.isArray(before) ? before.slice() : { ...before };
  for (const [key, change] of Object.entries(delta)) {
    if (key === "__proto__") throw Error("Invalid tail key");
    if (change === null) delete copy[key];
    else copy[key] = applyWorkspaceTailEdit(copy[key], change);
  }
  return copy;
};
export const workspaceHighlightedLines = function splitHighlightedLines(value) {
  const lines = [];
  const openTags = [];
  const tokenPattern = /<span class="[^"]+">|<\/span>|\n/gu;
  let current = "";
  let offset = 0;
  for (const match of value.matchAll(tokenPattern)) {
    const token = match[0];
    const index = match.index ?? offset;
    current += value.slice(offset, index);
    offset = index + token.length;
    if (token === "\n") {
      current += "</span>".repeat(openTags.length);
      lines.push(current);
      current = openTags.join("");
    } else if (token === "</span>") {
      current += token;
      openTags.pop();
    } else {
      current += token;
      openTags.push(token);
    }
  }
  current += value.slice(offset);
  current += "</span>".repeat(openTags.length);
  lines.push(current);
  return lines;
};
export const workspacePngDisplaySize = function workspacePngDisplaySize(view) {
  if (
    view.byteLength < 33 ||
    view.getUint32(0) !== 2303741511 ||
    view.getUint32(4) !== 218765834 ||
    view.getUint32(8) !== 13 ||
    view.getUint32(12) !== 1229472850
  )
    return;
  const width = view.getUint32(16),
    height = view.getUint32(20);
  if (!width || !height || Math.max(width, height) > 1e6) return;
  for (let offset = 33; offset + 12 <= view.byteLength;) {
    const length = view.getUint32(offset),
      type = view.getUint32(offset + 4),
      data = offset + 8;
    if (
      type === 1229209940 ||
      type === 1229278788 ||
      data + length + 4 > view.byteLength
    )
      return;
    if (type === 1883789683) {
      if (length !== 9 || view.getUint8(data + 8) !== 1) return;
      const pixelsPerMeter = view.getUint32(data);
      if (pixelsPerMeter !== view.getUint32(data + 4)) return;
      const dpi = Math.round(pixelsPerMeter * 0.0254);
      if (dpi <= 96) return;
      return [
        Math.max(1, Math.round((width * 96) / dpi)),
        Math.max(1, Math.round((height * 96) / dpi)),
      ];
    }
    offset = data + length + 4;
  }
};
export const workspaceFindPattern = function workspaceFindPattern(
  query,
  options,
) {
  const flags = options.matchCase ? "gu" : "giu";
  const source = options.regex
    ? new RegExp(query, flags).source
    : query.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const word = "[\\p{L}\\p{N}\\p{M}\\p{Pc}$]";
  return new RegExp(
    options.wholeWord
      ? "(?<!" + word + ")(?:" + source + ")(?!" + word + ")"
      : source,
    flags,
  );
};
export const workspaceFindOccurrences = function* workspaceFindOccurrences(
  text,
  pattern,
  byLine = false,
) {
  if (!byLine) {
    for (const match of text.matchAll(pattern))
      if (match[0]) yield { index: match.index, value: match[0] };
    return;
  }
  let start = 0;
  while (start < text.length) {
    const newline = text.indexOf("\n", start);
    const end = newline < 0 ? text.length : newline;
    for (const match of text.slice(start, end).matchAll(pattern)) {
      if (match[0]) yield { index: start + match.index, value: match[0] };
    }
    start = end + 1;
  }
};
export const workspaceFindRows = function workspaceFindRows(
  rows,
  query,
  options,
  page,
  origin,
) {
  const pageSize = 64,
    pattern = workspaceFindPattern(query, options);
  let total = 0,
    start = page * pageSize,
    focusIndex,
    fromColumn;
  const matches = [];
  for (const [row, { id, text }] of rows.entries()) {
    if (origin && id === origin.id) fromColumn = origin.column;
    for (const { index, value } of workspaceFindOccurrences(
      text,
      pattern,
      options.regex,
    )) {
      if (
        focusIndex === void 0 &&
        fromColumn !== void 0 &&
        index + value.length > fromColumn
      ) {
        focusIndex = total;
        if (total >= pageSize) {
          start = total;
          matches.length = 0;
        }
      }
      if (total >= start && matches.length < pageSize)
        matches.push({ row, column: index, value });
      total++;
    }
    if (fromColumn !== void 0) fromColumn = 0;
  }
  return { matches, start, total, pageSize, focusIndex: focusIndex ?? 0 };
};
export const workspacePromptQuoteTextLength = function promptQuoteTextLength(
  item,
) {
  let length =
    (item.quote?.length ?? 0) +
    (item.kind === "annotation" ? item.note.trim().length : 0);
  if ("files" in item.source) {
    for (const file of item.source.files)
      length += file.path.length + (file.originalPath?.length ?? 0);
    return length;
  }
  for (const value of Object.values(item.source)) {
    if (typeof value === "string") length += value.length;
  }
  return length;
};
export const workspacePromptAnnotationInstruction =
  "请阅读所附批注，并处理其中提出的要求。";
export const workspacePromptQuoteTextLimit = 20000;
export const workspacePreviewRowHeight = 23;
export const workspacePngHeaderBytes = 65536;
export const workspacePatchHunkHeader =
  /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?:.*)$/u;
export const workspaceVideoTypes = new Map([
  [".mp4", "video/mp4"],
  [".m4v", "video/mp4"],
  [".webm", "video/webm"],
  [".mov", "video/quicktime"],
  [".ogv", "video/ogg"],
  [".mkv", "video/x-matroska"],
  [".avi", "video/x-msvideo"],
  [".mpeg", "video/mpeg"],
  [".mpg", "video/mpeg"],
  [".3gp", "video/3gpp"],
  [".3g2", "video/3gpp2"],
  [".flv", "video/x-flv"],
  [".wmv", "video/x-ms-wmv"],
  [".m2ts", "video/mp2t"],
  [".vob", "video/mpeg"],
]);
export const narrowWorkspaceLayout = () => window.innerWidth <= 650 || window.innerWidth <= 950 && window.innerHeight <= 500;

export const workspaceZipExtensions = new Set([
  ".zip",
  ".zipx",
  ".whl",
  ".egg",
  ".pyz",
  ".jar",
  ".war",
  ".ear",
  ".apk",
  ".aab",
  ".aar",
  ".ipa",
  ".xpi",
  ".vsix",
  ".nupkg",
  ".epub",
  ".cbz",
  ".kmz",
  ".odt",
  ".ods",
  ".odp",
  ".docx",
  ".xlsx",
  ".pptx",
  ".npz",
]);
import workspaceFeishuLogo from "../../assets/feishu-logo.png";
export { workspaceFeishuLogo };
