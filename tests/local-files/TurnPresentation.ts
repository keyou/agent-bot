import type { TurnViewState } from "../../src/presentation/turnViewTypes.js";
import { turnPreviewDocument, type PreviewFileUrl } from "../../src/local-files/TurnPreviewDocument.js";
import { renderTurnPreviewPage as shell } from "../../src/local-files/TurnPreviewPage.js";
import * as browser from "../../src/rendering/TurnPreview.js";
import { renderBrowserPage } from "./BrowserDocument.js";
export { TURN_PREVIEW_CLIENT_SCRIPT, detectTurnPreviewLanguage } from "../../src/local-files/TurnPreviewPage.js";
export const renderTurnPreviewPage = (input: Parameters<typeof shell>[0]) => renderBrowserPage(shell(input));
export function renderTurnPreviewSnapshot(state: TurnViewState, url?: PreviewFileUrl, language: "zh" | "en" = "zh", options: {deferDetails?:boolean} = {}) {
  const document = turnPreviewDocument(state, url, language, undefined, {details: !options.deferDetails});
  return browser.renderTurnPreviewSnapshot(document.state, document.resources, language, options);
}
export function renderTurnPreviewDetail(state: TurnViewState, key: string, url?: PreviewFileUrl, language: "zh" | "en" = "zh") {
  const document = turnPreviewDocument(state, url, language, undefined, {details: true});
  return browser.renderTurnPreviewDetail(document.state, key, document.resources, language);
}
export function renderTurnPreviewPatch(state: TurnViewState, changed: Set<string>, removed: Set<string>, url: PreviewFileUrl, language: "zh" | "en") {
  const document = turnPreviewDocument(state, url, language, {changed, removed});
  return { ...browser.renderTurnPreviewSnapshot(document.state, document.resources, language, {deferDetails: true}),
    removed: document.removed!, before: document.before! };
}
