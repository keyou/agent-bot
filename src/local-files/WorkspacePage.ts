import fs from "node:fs";
import path from "node:path";
import { GIT_DIFF_PREVIEW_CSS } from "./GitDiffPreview.js";
import { DIAGRAM_PREVIEW_CLIENT_SCRIPT, DIAGRAM_PREVIEW_CSS } from "./DiagramPreview.js";

export const WORKSPACE_SCRIPT = DIAGRAM_PREVIEW_CLIENT_SCRIPT
  + fs.readFileSync(new URL("../../assets/workspace-sessions.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../assets/workspace.js", import.meta.url), "utf8");
const WORKSPACE_CSS = fs.readFileSync(new URL("../../assets/workspace.css", import.meta.url), "utf8") + GIT_DIFF_PREVIEW_CSS + DIAGRAM_PREVIEW_CSS;

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

export function renderWorkspacePage(root: string, workspaceUrl: string, scriptUrl: string, appBase?: string): string {
  const project = path.basename(root) || root;
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>' + (project ? escapeHtml(project) + ' · ' : '') + 'AgentBot Workspace</title><style>' + WORKSPACE_CSS + '</style>'
    + '<script defer src="' + escapeHtml(scriptUrl) + '"></script></head><body data-workspace-url="' + escapeHtml(workspaceUrl) + '" data-diagram-script="' + escapeHtml(scriptUrl.replace(/workspace\.js$/u, "mermaid.js")) + '" data-root="' + escapeHtml(root) + '" data-project="' + escapeHtml(project || "Agent Bot") + '"'
    + (appBase ? ' data-workspace-app="' + escapeHtml(appBase) + '"' : '') + '><agentbot-workspace></agentbot-workspace></body></html>';
}
