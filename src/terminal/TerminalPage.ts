import { readWorkspaceAsset } from "../local-files/WorkspacePage.js";

const standaloneTemplate = readWorkspaceAsset("terminal.html").toString("utf8");
const workspaceTemplate = readWorkspaceAsset("workspace-terminal.html").toString("utf8");
export const TERMINAL_CSS = readWorkspaceAsset("assets/terminal.css").toString("utf8");
export const TERMINAL_SCRIPT = readWorkspaceAsset("assets/terminal.js").toString("utf8");
export function terminalPage(base: string, recovery = false, autoResume = false, workspace = false,
  connection?: { prefix: string; launchPath: string }): string {
  const config = JSON.stringify({ base, recovery: recovery && !workspace, autoResume: autoResume && !workspace,
    directAccess: true, workspace, ...connection })
    .replaceAll("<", "\\u003c").replaceAll(">", "\\u003e").replaceAll("&", "\\u0026");
  const assetBase = connection ? "/assets/" : base + "/assets/";
  const template = workspace ? workspaceTemplate : standaloneTemplate;
  return template.replace('<script type="application/json" id="terminal-bootstrap">{}</script>',
    '<script type="application/json" id="terminal-bootstrap">' + config + '</script>')
    .replaceAll("./assets/", assetBase.replaceAll("&", "&amp;").replaceAll('"', "&quot;"));
}
