import type { TurnViewState } from "../presentation/turnViewTypes.js";
import type { MarkdownDocument } from "./WorkspaceContent.js";
export interface TurnPreviewResources {
  files: Record<string, { url?: string; diff?: string; label: string }>;
  references: NonNullable<MarkdownDocument["references"]>;
  revisions: Record<string, string>;
}
export interface TurnPreviewDocument {
  state: TurnViewState; resources: TurnPreviewResources; language: "zh" | "en"; terminal: boolean;
  changed?: string[]; removed?: string[]; before?: Record<string, string>;
  eventsUrl?: string; scriptPath?: string; diagramScriptPath?: string;
}
