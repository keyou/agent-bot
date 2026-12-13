import fs from "node:fs";

export const PREVIEW_CODE_FONT_NAME = "roboto-mono-latin.woff2";
export const PREVIEW_CODE_FONT = fs.readFileSync(new URL("../../assets/" + PREVIEW_CODE_FONT_NAME, import.meta.url));
export const PREVIEW_CODE_ROW_HEIGHT = 23;

export function previewCodeFontCss(scriptPath: string): string {
  const assetPath = scriptPath.replace(/[^/]+$/u, PREVIEW_CODE_FONT_NAME);
  return `
@font-face { font-family: "Roboto Mono"; src: url(${JSON.stringify(assetPath)}) format("woff2"); font-style: normal; font-weight: 400; font-display: swap; }
:root {
  --preview-code-font: Consolas, "Cascadia Mono", "Roboto Mono", Menlo, "Liberation Mono", "Noto Sans Mono CJK SC", "Microsoft YaHei", monospace;
  --preview-code-size: 14px;
  --preview-code-row: ${PREVIEW_CODE_ROW_HEIGHT}px;
}
@media (max-width: 800px) { :root { --preview-code-size: 13px; } }
@media (max-width: 600px) { :root { --preview-code-size: 12px; } }
`;
}
