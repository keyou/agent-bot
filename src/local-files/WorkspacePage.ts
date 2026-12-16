import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { readPackageVersion } from "../cli/packageVersion.js";
import { GIT_DIFF_PREVIEW_CSS, PATCH_HUNK_HEADER } from "./GitDiffPreview.js";
import { DIAGRAM_PREVIEW_CLIENT_SCRIPT, DIAGRAM_PREVIEW_CSS } from "./DiagramPreview.js";
import { PREVIEW_CODE_ROW_HEIGHT, previewCodeFontCss } from "./PreviewCodeFont.js";
import { MARKDOWN_EXPORT_CLIENT_SCRIPT } from "./MarkdownExport.js";
import { LIVE_MARKUP_CLIENT_SCRIPT } from "./LiveMarkup.js";
import { WORKSPACE_IMAGE_CLIENT_SCRIPT } from "./WorkspaceImages.js";
import { FILE_PREVIEW_CSS, FILE_PREVIEW_SCRIPT } from "./FilePreview.js";
import { applyWorkspaceTailEdit } from "./WorkspaceTail.js";
import { MARKDOWN_SOURCE_SYNTAX_CSS, splitHighlightedLines } from "./PreviewSyntaxHighlight.js";
import { WORKSPACE_FIND_PATTERN_SCRIPT } from "./WorkspaceFindPattern.js";
import { PROMPT_ANNOTATION_INSTRUCTION, PROMPT_QUOTE_TEXT_LIMIT, promptQuoteTextLength } from "../utils/promptQuotes.js";

const FEISHU_LOGO = fs.readFileSync(new URL("../../assets/feishu-logo.png", import.meta.url), "base64");
// Fixed, packaged scripts only. Artwork reaches a separate worker over a message port.
export const WORKSPACE_CANVAS_FRAME = '<!doctype html><meta charset="utf-8"><script id="renderer" type="text/plain">'
  + fs.readFileSync(new URL("../../docs/kaka/canvas/atelier.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/pet/canvas-worker.js", import.meta.url), "utf8")
  + '</script><script>' + fs.readFileSync(new URL("../../assets/pet/canvas-frame.js", import.meta.url), "utf8")
  + '</script>';
export const WORKSPACE_SCRIPT = DIAGRAM_PREVIEW_CLIENT_SCRIPT + MARKDOWN_EXPORT_CLIENT_SCRIPT + LIVE_MARKUP_CLIENT_SCRIPT + WORKSPACE_IMAGE_CLIENT_SCRIPT
  + WORKSPACE_FIND_PATTERN_SCRIPT
  + `const workspaceApplyTailEdit = ${applyWorkspaceTailEdit.toString()};\n`
  + `const workspaceHighlightedLines = ${splitHighlightedLines.toString()};\nconst workspacePatchHunkHeader = ${PATCH_HUNK_HEADER};\n`
  + `const workspacePromptQuoteTextLimit = ${PROMPT_QUOTE_TEXT_LIMIT};\nconst workspacePromptQuoteTextLength = ${promptQuoteTextLength.toString()};\n`
  + `const workspacePromptAnnotationInstruction = ${JSON.stringify(PROMPT_ANNOTATION_INSTRUCTION)};\n`
  + `const workspacePreviewRowHeight = ${PREVIEW_CODE_ROW_HEIGHT};\n`
  + `const workspaceFeishuLogo = "data:image/png;base64,${FEISHU_LOGO}";\n`
  + fs.readFileSync(new URL("../../assets/workspace-drafts.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/workspace-image-preview.js", import.meta.url), "utf8")
  + FILE_PREVIEW_SCRIPT
  + fs.readFileSync(new URL("../../assets/workspace-quota.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/workspace-status-bar.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/workspace-comparison.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/workspace-markdown-diff.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/workspace-search.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/pet/workspace-pet-rig.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/pet/workspace-pet-stage.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/pet/workspace-pet-behavior.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/pet/workspace-pet-wardrobe.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/pet/workspace-pet-shows.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/pet/workspace-pet-effects.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/pet/workspace-pet-letters.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/pet/workspace-pet-games.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/pet/workspace-pet-world.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/pet/workspace-pet-weather.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/pet/workspace-pet-garden.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/pet/workspace-pet-winter.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/pet/physics.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/pet/windowsill.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/pet/decorations.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/pet/routine.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/pet/blueprint.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/pet/program.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/pet/canvas.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/pet/piece.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/pet/shelf.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/pet/landscape.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/pet/city.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/pet/habitat.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/pet/terrain.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/pet/workshop.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/pet/panel.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/pet/life.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/pet/workspace-pet.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/workspace-sessions.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/workspace.js", import.meta.url), "utf8");
export const WORKSPACE_ICON_NAME = "agent-bot.ico";
export const WORKSPACE_ICON = fs.readFileSync(new URL("../../assets/" + WORKSPACE_ICON_NAME, import.meta.url));
export const WORKSPACE_LOGO_NAME = "agent-bot-logo.png";
export const WORKSPACE_LOGO = fs.readFileSync(new URL("../../assets/" + WORKSPACE_LOGO_NAME, import.meta.url));
const WORKSPACE_CSS = fs.readFileSync(new URL("../../assets/workspace.css", import.meta.url), "utf8")
  + FILE_PREVIEW_CSS
  + fs.readFileSync(new URL("../../assets/pet/pet.css", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/pet/windowsill.css", import.meta.url), "utf8")
  + GIT_DIFF_PREVIEW_CSS + MARKDOWN_SOURCE_SYNTAX_CSS + DIAGRAM_PREVIEW_CSS
  + fs.readFileSync(new URL("../../assets/workspace-theme.css", import.meta.url), "utf8");
export const WORKSPACE_REVISION_HEADER = "X-AgentBot-Workspace-Revision";
export const WORKSPACE_INSTANCE_HEADER = "X-AgentBot-Workspace-Instance";
export const WORKSPACE_INSTANCE = randomBytes(16).toString("hex");
export const WORKSPACE_REVISION = createHash("sha256").update(readPackageVersion()).update("\0")
  .update(WORKSPACE_SCRIPT).update("\0").update(WORKSPACE_CSS).update("\0").update(WORKSPACE_CANVAS_FRAME).digest("hex");

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

export function renderWorkspacePage(root: string, workspaceUrl: string, scriptUrl: string, appBase?: string): string {
  const project = path.basename(root) || root;
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<link rel="icon" type="image/x-icon" href="' + escapeHtml(scriptUrl.replace(/workspace\.js$/u, WORKSPACE_ICON_NAME)) + '">'
    + '<title>' + (project ? escapeHtml(project) + ' · ' : '') + 'AgentBot Workspace</title><style>' + previewCodeFontCss(scriptUrl) + WORKSPACE_CSS + '</style>'
    + '<script id="workspace-script" defer src="' + escapeHtml(scriptUrl) + '"></script></head><body data-workspace-revision="' + WORKSPACE_REVISION + '" data-workspace-instance="' + WORKSPACE_INSTANCE + '" data-workspace-url="' + escapeHtml(workspaceUrl) + '" data-diagram-script="' + escapeHtml(scriptUrl.replace(/workspace\.js$/u, "mermaid.js")) + '" data-root="' + escapeHtml(root) + '" data-project="' + escapeHtml(project || "Agent Bot") + '"'
    + (appBase ? ' data-workspace-app="' + escapeHtml(appBase) + '" data-workspace-logo="'
      + escapeHtml(scriptUrl.replace(/workspace\.js$/u, WORKSPACE_LOGO_NAME)) + '"' : '')
    + '><agentbot-workspace></agentbot-workspace></body></html>';
}
