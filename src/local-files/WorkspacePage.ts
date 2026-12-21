import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_CLOUD_SERVER } from "../config/connection.js";

const packagedFrontend = new URL("../web/", import.meta.url);
const frontend = fs.existsSync(new URL("workspace.html", packagedFrontend))
  ? packagedFrontend : new URL("../../dist/web/", import.meta.url);
export function readWorkspaceAsset(name: string): Buffer {
  if (!/^[\w./-]+$/u.test(name) || name.split("/").some(part => part === "..")) throw new Error("Invalid frontend asset.");
  return fs.readFileSync(new URL(name, frontend));
}
export const WORKSPACE_SCRIPT = readWorkspaceAsset("assets/workspace.js").toString("utf8");
export const WORKSPACE_ICON_NAME = "agent-bot.ico";
export const WORKSPACE_ICON = readWorkspaceAsset("assets/" + WORKSPACE_ICON_NAME);
export const WORKSPACE_LOGO_NAME = "kaka.svg";
export const WORKSPACE_LOGO = readWorkspaceAsset("assets/" + WORKSPACE_LOGO_NAME);
const html = readWorkspaceAsset("workspace.html").toString("utf8");
const css = readWorkspaceAsset("assets/workspace.css");
export const WORKSPACE_CANVAS_FRAME = readWorkspaceAsset("assets/kaka-canvas.html").toString("utf8");
export const WORKSPACE_REVISION_HEADER = "X-AgentBot-Workspace-Revision";
export const WORKSPACE_INSTANCE_HEADER = "X-AgentBot-Workspace-Instance";
export const WORKSPACE_INSTANCE = randomBytes(16).toString("hex");
export const WORKSPACE_REVISION = createHash("sha256").update(WORKSPACE_SCRIPT).update(css).update(html).digest("hex");

export function renderWorkspacePage(root: string, workspaceUrl: string, scriptUrl: string, appBase?: string, cloudServer = DEFAULT_CLOUD_SERVER): string {
  const config = JSON.stringify({ root, project: path.basename(root) || root, workspaceUrl, appBase, cloudServer,
    revision: WORKSPACE_REVISION, instance: WORKSPACE_INSTANCE }).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e").replaceAll("&", "\\u0026");
  const assetBase = scriptUrl.slice(0, scriptUrl.lastIndexOf("/") + 1).replaceAll("&", "&amp;").replaceAll('"', "&quot;");
  return html.replace('<script type="application/json" id="workspace-bootstrap">{}</script>',
    '<script type="application/json" id="workspace-bootstrap">' + config + '</script>')
    .replace('<link rel="manifest" href="/manifest.webmanifest">', appBase
      ? '<link rel="manifest" href="' + assetBase.replace(/assets\/$/u, "") + 'manifest.webmanifest">' : "")
    .replaceAll("./assets/", assetBase);
}
