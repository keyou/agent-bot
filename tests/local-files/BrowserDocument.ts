import fs from "node:fs";
import { parseHTML } from "linkedom";
import { renderViewerBody, renderViewerMetadata } from "../../src/rendering/ViewerPage.js";
import { renderFileDocument } from "../../src/rendering/FileDocument.js";
import type { ViewerDocument, WorkspaceDocument } from "../../src/protocol/WorkspaceContent.js";
import type { TurnPreviewDocument } from "../../src/protocol/TurnPreviewDocument.js";
import { renderTurnPreviewBody, renderTurnPreviewSnapshot, renderTurnPreviewDetail, renderToolFooter } from "../../src/rendering/TurnPreview.js";

/** Apply the production browser renderer before legacy DOM regression assertions. */
export function renderBrowserPage(page: string): string {
  if (!page.includes('id="page-bootstrap"')) return page;
  const { document } = parseHTML(page);
  const bootstrap = document.getElementById("page-bootstrap");
  if (!bootstrap) return page;
  const value = JSON.parse(bootstrap.textContent!);
  const scriptNode = document.querySelector("script[src]");
  if (scriptNode) document.head.append(scriptNode);
  if (value.state) {
    const input = value as TurnPreviewDocument;
    document.documentElement.lang = input.language === "zh" ? "zh-CN" : "en";
    document.body.dataset.turnId = input.state.turnId; document.body.dataset.terminal = String(input.terminal);
    document.body.dataset.eventsUrl = input.eventsUrl!; document.body.dataset.diagramScript = input.diagramScriptPath ?? "";
    document.body.innerHTML = renderTurnPreviewBody(input); bootstrap.remove();
    const script = document.querySelector('script[src]'); if (script && input.scriptPath) script.setAttribute("src", input.scriptPath);
    const style = document.createElement("style"); style.textContent = fs.readFileSync(new URL("../../dist/web/assets/turn-preview.css", import.meta.url), "utf8");
    document.head.append(style); return document.toString();
  }
  const input = value as ViewerDocument;
  if (!input.document) return page;
  document.title = input.title + " · Agent Bot";
  document.body.dataset.viewMode = input.viewMode ? "rendered" : "";
  if (input.eventsUrl) document.body.dataset.eventsUrl = input.eventsUrl;
  if (input.diagramScriptPath) document.body.dataset.diagramScript = input.diagramScriptPath;
  document.body.innerHTML = renderViewerBody(input);
  bootstrap.remove();
  const script = document.querySelector('script[src]');
  if (script && input.scriptPath) script.setAttribute("src", input.scriptPath);
  const style = document.createElement("style");
  style.textContent = fs.readFileSync(new URL("../../dist/web/assets/viewer.css", import.meta.url), "utf8");
  document.head.append(style);
  return document.toString();
}
export const browserFetch: typeof globalThis.fetch = async (...args) => {
  const response = await globalThis.fetch(...args), text = response.text.bind(response), json = response.json.bind(response);
  response.text = async () => renderBrowserPage(await text());
  response.json = async () => {
    const value = await json();
    if (value.document?.state) { const d = value.document as TurnPreviewDocument;
      return {...renderTurnPreviewDetail(d.state, value.key, d.resources, d.language), cursor:value.cursor}; }
    return value.tool ? {...value, footer: renderToolFooter(value.tool, value.characters, value.language)} : value;
  };
  return response;
};
export function renderBrowserEvent(value: string): string {
  const data = JSON.parse(value) as { document?: WorkspaceDocument; metadata?: string[] } & Partial<TurnPreviewDocument>;
  if (data.state && data.resources) return JSON.stringify({...renderTurnPreviewSnapshot(data.state, data.resources, data.language, {deferDetails: true}), terminal:data.terminal, removed:data.removed, before:data.before});
  return data.document ? JSON.stringify({ ...data, content: renderFileDocument(data.document), metadata: renderViewerMetadata(data.metadata ?? []) }) : value;
}
