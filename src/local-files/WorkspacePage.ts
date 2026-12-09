import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { readPackageVersion } from "../cli/packageVersion.js";
import { GIT_DIFF_PREVIEW_CSS, PATCH_HUNK_HEADER } from "./GitDiffPreview.js";
import { DIAGRAM_PREVIEW_CLIENT_SCRIPT, DIAGRAM_PREVIEW_CSS } from "./DiagramPreview.js";
import { previewCodeFontCss } from "./PreviewCodeFont.js";
import { MARKDOWN_EXPORT_CLIENT_SCRIPT } from "./MarkdownExport.js";
import { LIVE_MARKUP_CLIENT_SCRIPT } from "./LiveMarkup.js";
import { WORKSPACE_IMAGE_CLIENT_SCRIPT } from "./WorkspaceImages.js";
import { splitHighlightedLines } from "./PreviewSyntaxHighlight.js";
import { PROMPT_QUOTE_TEXT_LIMIT, promptQuoteTextLength } from "../utils/promptQuotes.js";

const FEISHU_LOGO = fs.readFileSync(new URL("../../assets/feishu-logo.png", import.meta.url), "base64");
export const WORKSPACE_SCRIPT = DIAGRAM_PREVIEW_CLIENT_SCRIPT + MARKDOWN_EXPORT_CLIENT_SCRIPT + LIVE_MARKUP_CLIENT_SCRIPT + WORKSPACE_IMAGE_CLIENT_SCRIPT
  + `const workspaceHighlightedLines = ${splitHighlightedLines.toString()};\nconst workspacePatchHunkHeader = ${PATCH_HUNK_HEADER};\n`
  + `const workspacePromptQuoteTextLimit = ${PROMPT_QUOTE_TEXT_LIMIT};\nconst workspacePromptQuoteTextLength = ${promptQuoteTextLength.toString()};\n`
  + `const workspaceFeishuLogo = "data:image/png;base64,${FEISHU_LOGO}";\n`
  + fs.readFileSync(new URL("../../assets/workspace-drafts.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/workspace-sessions.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/workspace.js", import.meta.url), "utf8");
export const WORKSPACE_ICON_NAME = "agent-bot.ico";
export const WORKSPACE_ICON = fs.readFileSync(new URL("../../assets/" + WORKSPACE_ICON_NAME, import.meta.url));
const WORKSPACE_CSS = fs.readFileSync(new URL("../../assets/workspace.css", import.meta.url), "utf8") + GIT_DIFF_PREVIEW_CSS + DIAGRAM_PREVIEW_CSS;
export const WORKSPACE_REVISION_HEADER = "X-AgentBot-Workspace-Revision";
export const WORKSPACE_INSTANCE_HEADER = "X-AgentBot-Workspace-Instance";
export const WORKSPACE_INSTANCE = randomBytes(16).toString("hex");
export const WORKSPACE_REVISION = createHash("sha256").update(readPackageVersion()).update("\0")
  .update(WORKSPACE_SCRIPT).update("\0").update(WORKSPACE_CSS).digest("hex");

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

export function renderWorkspacePage(root: string, workspaceUrl: string, scriptUrl: string, appBase?: string): string {
  const project = path.basename(root) || root;
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<link rel="icon" type="image/x-icon" href="' + escapeHtml(scriptUrl.replace(/workspace\.js$/u, WORKSPACE_ICON_NAME)) + '">'
    + '<title>' + (project ? escapeHtml(project) + ' · ' : '') + 'AgentBot Workspace</title><style>' + previewCodeFontCss(scriptUrl) + WORKSPACE_CSS + '</style>'
    + '<script id="workspace-script" defer src="' + escapeHtml(scriptUrl) + '"></script></head><body data-workspace-revision="' + WORKSPACE_REVISION + '" data-workspace-instance="' + WORKSPACE_INSTANCE + '" data-workspace-url="' + escapeHtml(workspaceUrl) + '" data-diagram-script="' + escapeHtml(scriptUrl.replace(/workspace\.js$/u, "mermaid.js")) + '" data-root="' + escapeHtml(root) + '" data-project="' + escapeHtml(project || "Agent Bot") + '"'
    + (appBase ? ' data-workspace-app="' + escapeHtml(appBase) + '"' : '')
    + '><agentbot-workspace></agentbot-workspace></body></html>';
}
