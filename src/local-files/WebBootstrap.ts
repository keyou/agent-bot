import { readWorkspaceAsset } from "./WorkspacePage.js";

/** Only data is embedded at request time; page markup and assets belong to the web build. */
export function renderWebBootstrap(entry: "viewer" | "turn-preview", data: unknown, _scriptPath?: string): string {
  const json = JSON.stringify(data).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e").replaceAll("&", "\\u0026");
  return readWorkspaceAsset(entry + ".html").toString("utf8")
    .replace('<script type="application/json" id="page-bootstrap">{}</script>', '<script type="application/json" id="page-bootstrap">' + json + '</script>');
}
