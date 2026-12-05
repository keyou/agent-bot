import fs from "node:fs";

export const PREVIEW_CODE_FONT_NAME = "roboto-mono-latin.woff2";
export const PREVIEW_CODE_FONT = fs.readFileSync(new URL("../../assets/" + PREVIEW_CODE_FONT_NAME, import.meta.url));

export function previewCodeFontCss(scriptPath: string): string {
  const assetPath = scriptPath.replace(/[^/]+$/u, PREVIEW_CODE_FONT_NAME);
  return `
@font-face { font-family: "Roboto Mono"; src: url(${JSON.stringify(assetPath)}) format("woff2"); font-style: normal; font-weight: 400; font-display: swap; }
:root { --preview-code-font: "Roboto Mono", "Cascadia Mono", Consolas, Menlo, "Liberation Mono", "Noto Sans Mono CJK SC", "Microsoft YaHei", monospace; }
`;
}
