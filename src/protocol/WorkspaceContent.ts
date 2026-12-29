export interface MarkdownPage {
  start: number; end: number; total: number; previous?: number; next?: number;
}
export interface MarkdownDocument {
  kind: "markdown";
  text: string;
  plain?: boolean;
  short?: boolean;
  context?: "file";
  page?: MarkdownPage;
  notices?: string[];
  visualizations?: Record<string, string>;
  references?: { link: Record<string, Record<string, string> | null>; image: Record<string, Record<string, string> | null> };
}
export interface SourceDocument {
  kind: "source"; text: string; path: string; firstLine?: number; total?: number; notices?: string[];
  page?: MarkdownPage;
}
export interface MediaDocument {
  kind: "media"; media: "archive" | "audio" | "video" | "image" | "html" | "pdf" | "download";
  url: string; name: string; reason?: string;
}
export interface DiffRow {
  kind: "context" | "addition" | "deletion"; text: string; oldNumber?: number; newNumber?: number;
  hunk?: string; replacement?: boolean; changes?: Array<[number, number]>;
}
export interface DiffRowsDocument {
  kind: "diff-rows"; rows: DiffRow[]; path: string; oldNumberWidth: number; newNumberWidth: number; notices?: string[];
}
export interface FileDiffDocument {
  kind: "file-diff"; patch: string; current: string; path: string; notices?: string[];
}
export interface PanelsDocument { kind: "panels"; panels: Array<{ view?: "rendered" | "code"; document: WorkspaceDocument }> }
export interface CsvDocument { kind: "csv"; text: string; truncated: boolean }
export interface DirectoryDocument {
  kind: "directory"; entries: Array<{ name: string; kind: "directory" | "text" | "image" | "pdf" | "media" | "binary"; detail: string; url: string }>;
  page: number; totalPages: number; previous?: string; next?: string;
}
export type WorkspaceDocument = MarkdownDocument | RecordedDiffDocument | SourceDocument | MediaDocument | DiffRowsDocument | FileDiffDocument | PanelsDocument | CsvDocument | DirectoryDocument;
export interface ViewerDocument {
  title: string; filePath: string; metadata: string[]; actions: Array<{href: string; label: string}>; document: WorkspaceDocument;
  gitDiff?: boolean; viewMode?: "markdown" | "html" | "csv" | "svg"; diagramScriptPath?: string; eventsUrl?: string; scriptPath?: string;
}
export interface RecordedDiffDocument {
  kind: "recorded-diff"; patch: string; path: string; originalPath: string; additions?: number; deletions?: number; truncated?: boolean;
}
