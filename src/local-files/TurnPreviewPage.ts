import { readWorkspaceAsset } from "./WorkspacePage.js";
import { renderWebBootstrap } from "./WebBootstrap.js";
import { turnPreviewDocument, type PreviewFileUrl } from "./TurnPreviewDocument.js";
import type { TurnViewState } from "../presentation/turnViewTypes.js";
export type TurnPreviewLanguage = "zh" | "en";
export function detectTurnPreviewLanguage(
  acceptLanguage: string | string[] | undefined,
): TurnPreviewLanguage {
  const value = Array.isArray(acceptLanguage) ? acceptLanguage.join(",") : acceptLanguage;
  if (!value?.trim()) return "zh";
  const candidates = value.split(",")
    .map((item, index) => {
      const [tag, ...parameters] = item.trim().split(";");
      const quality = Number(parameters.find((parameter) => parameter.trim().startsWith("q="))?.trim().slice(2) ?? "1");
      return { tag: tag?.trim() ?? "", quality: Number.isFinite(quality) ? quality : 0, index };
    })
    .filter((item) => item.tag && item.quality > 0)
    .sort((left, right) => right.quality - left.quality || left.index - right.index);
  return /^zh(?:[-_]|$)/iu.test(candidates[0]?.tag ?? "") ? "zh" : "en";
}

export function isTurnPreviewState(value: unknown): value is TurnViewState {
  if (!value || typeof value !== "object") return false;
  const state = value as Partial<TurnViewState>;
  return typeof state.sessionId === "string"
    && typeof state.turnId === "string"
    && typeof state.startedAt === "number"
    && typeof state.status === "string"
    && Array.isArray(state.plan)
    && Array.isArray(state.completedTools)
    && Array.isArray(state.failedTools)
    && Array.isArray(state.fileSummary);
}

export const TURN_PREVIEW_CLIENT_SCRIPT = readWorkspaceAsset("assets/turn-preview.js").toString("utf8");
export function renderTurnPreviewPage(input: { state: TurnViewState; eventsUrl: string; scriptPath: string; diagramScriptPath?: string;
  localFileUrl?: PreviewFileUrl; language?: TurnPreviewLanguage }): string {
  const document = turnPreviewDocument(input.state, input.localFileUrl, input.language);
  return renderWebBootstrap("turn-preview", { ...document, eventsUrl: input.eventsUrl, scriptPath: input.scriptPath, diagramScriptPath: input.diagramScriptPath });
}
