import type { ViewerDocument } from "../protocol/WorkspaceContent.js";
import { renderFileDocument } from "./FileDocument.js";
const escapeHtml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const escapeAttribute = (value: string) => escapeHtml(value).replaceAll('"', "&quot;");
export function renderViewerBody(input: ViewerDocument, resource: (url: string) => string = value => value): string {
  const metadata = renderViewerMetadata(input.metadata);
  const actions = input.actions.length > 0
    ? `<nav class="actions">${input.actions.map((action) => `<a href="${escapeAttribute(resource(action.href))}">${escapeHtml(action.label)}</a>`).join("")}</nav>`
    : "";
  const viewSwitch = input.viewMode
    ? '<div class="view-switch" id="viewer-view-switch" role="tablist" aria-label="预览模式"><button class="is-active" type="button" role="tab" aria-selected="true" data-view-mode-button="rendered">预览</button><button type="button" role="tab" aria-selected="false" data-view-mode-button="code">代码</button></div>'
    : "";
  const diffNavigation = input.gitDiff ? `<div class="diff-navigation" role="group" aria-label="Git Diff 导航">${[
    ["previous", "上一处改动", "M12 20V4m-6 6 6-6 6 6"], ["next", "下一处改动", "M12 4v16m-6-6 6 6 6-6"],
  ].map(([direction, label, arrow]) => `<button type="button" id="diff-${direction}" title="${label}" aria-label="${label}" disabled><svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${arrow}"/></svg></button>`).join("")}</div>` : "";
  const toolbar = viewSwitch || actions || diffNavigation
    ? `<div class="toolbar">${viewSwitch}${diffNavigation}${actions}</div>`
    : "";
  return `  <header id="viewer-header">
    <h1 id="viewer-title" data-file-path="${escapeAttribute(input.filePath)}">${escapeHtml(input.filePath)}</h1>
    <div class="meta"><span class="metadata-values" id="viewer-metadata">${metadata}</span>${toolbar}</div>
  </header>
  <main id="viewer-content">${renderFileDocument(input.document, resource)}</main>`;
}
export function renderViewerMetadata(metadata: string[]): string {
  return metadata.map((item) => `<span>${escapeHtml(item)}</span>`).join("");
}
