import { TurnPreviewProjection, type TurnPreviewJournal } from "../state/TurnPreviewJournal.js";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import path from "node:path";
import { z } from "zod";
import hljs from "highlight.js/lib/common";
import MarkdownIt from "markdown-it";
import { detectProjectlessWorkspace } from "../codex/ProjectlessWorkspace.js";
import { CSV_PREVIEW_CSS, renderCsvPreview, csvSourcePreview } from "./CsvPreview.js";
import { GIT_DIFF_PREVIEW_CSS, readGitFileDiff, renderGitFileDiff } from "./GitDiffPreview.js";
import { renderWorkspacePage, WORKSPACE_CANVAS_FRAME, WORKSPACE_ICON, WORKSPACE_ICON_NAME, WORKSPACE_INSTANCE, WORKSPACE_INSTANCE_HEADER, WORKSPACE_LOGO, WORKSPACE_LOGO_NAME, WORKSPACE_REVISION, WORKSPACE_REVISION_HEADER, WORKSPACE_SCRIPT } from "./WorkspacePage.js";
import { PREVIEW_CODE_FONT, PREVIEW_CODE_FONT_NAME, previewCodeFontCss } from "./PreviewCodeFont.js";
import { highlightLines, highlightTextLines, MARKDOWN_SOURCE_SYNTAX_CSS, MAX_SYNTAX_HIGHLIGHT_BYTES, syntaxLanguageFor } from "./PreviewSyntaxHighlight.js";
import { directWorkspaceOrigin } from "./WorkspaceOrigin.js";
import { WorkspaceFileEvents } from "./WorkspaceFileEvents.js";
import { serveWorkspaceHtml } from "./WorkspaceHtmlPreview.js";
import { WorkspaceSourcePreview, type WorkspaceSourceRange } from "./WorkspaceSourcePreview.js";
import { FILE_PREVIEW_CSS, FILE_PREVIEW_SCRIPT, VIDEO_CONTENT_TYPES, ZIP_EXTENSIONS, hasZipSignature } from "./FilePreview.js";
import { MAX_PAGED_DIFF_BYTES } from "./WorkspaceFiles.js";
import { sendWorkspaceText } from "./WorkspaceTransfer.js";
import { WorkspaceDiffPreview, needsDiffWindow } from "./WorkspaceDiffPreview.js";
import { searchWorkspaceText } from "./WorkspaceTextSearch.js";
import { projectSearchSchema, WorkspaceProjectSearch, type PathResults } from "./WorkspaceProjectSearch.js";
import { WORKSPACE_FIND_WORKER_SCRIPT } from "./WorkspaceFindPattern.js";
import { readWebPageTitle } from "./WebPageTitle.js";
import { WORKSPACE_COMMIT_ID, WORKSPACE_INDEX_BASELINE, workspaceCommitRange, WorkspaceError, readWorkspaceAddress, readWorkspaceEntries, readWorkspaceChanges,
  readWorkspaceFileVersions, readWorkspaceGitGraph, readWorkspaceGitRange, readWorkspaceCommitFile, readWorkspaceCommitFiles, readWorkspaceCommitVersions,
  createWorkspaceDiff, renderWorkspaceDiff, resolveWorkspacePath, within, type WorkspaceChange } from "./WorkspaceFiles.js";
import { enableDiagramFences, DIAGRAM_PREVIEW_CLIENT_SCRIPT, DIAGRAM_PREVIEW_CSS } from "./DiagramPreview.js";
import { isFileUrl, rewriteMarkdownFileLinks } from "./MarkdownFileLinks.js";
import {
  selectPreferredNetworkAddress,
  type NetworkConnectionKind,
} from "./NetworkAddressSelector.js";
import {
  isTurnPreviewState,
  detectTurnPreviewLanguage,
  renderTurnPreviewPage,
  renderTurnPreviewPatch,
  renderToolFooter,
  renderTurnPreviewDetail,
  renderTurnPreviewSnapshot,
  TURN_PREVIEW_CLIENT_SCRIPT,
} from "./TurnPreviewPage.js";

const require = createRequire(import.meta.url);
let mermaidSource: string | undefined;
let zipSource: string | undefined;
const SECRET_FILE = "secret";
const PORT_FILE = "port";
const SHORT_TOKEN_BYTES = 12;
const SHORT_TOKEN_LENGTH = 16;
const legacyWorkspaceRoute = new RegExp("^/workspace/([A-Za-z0-9_-]{" + SHORT_TOKEN_LENGTH + "})$", "u");
const workspaceScriptBytes = Buffer.from(WORKSPACE_SCRIPT);
const MAX_TEXT_PREVIEW_BYTES = 2 * 1024 * 1024;
const MAX_CONTENT_SAMPLE_BYTES = 64 * 1024;
const DIRECTORY_PAGE_SIZE = 100;
const WORKSPACE_QUERY = z.object({
  api: z.string().optional(), entry: z.string().default(""),
  page: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
  line: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER).default(1),
  mode: z.enum(["all", "staged", "unstaged"]).default("all"), original: z.string().optional(),
  commit: z.string().regex(WORKSPACE_COMMIT_ID).optional(),
  baseline: z.string().refine(value => value === "HEAD" || value === WORKSPACE_INDEX_BASELINE
    || WORKSPACE_COMMIT_ID.test(value) || !!workspaceCommitRange(value)).optional(),
  branch: z.string().max(1024).regex(/^(?:HEAD|all|refs\/(?:heads|remotes)\/[^\x00-\x20\x7f]+)$/u).optional(),
  source: z.literal("1").optional(), compare: z.literal("1").optional(),
  diffStyle: z.enum(["file","diff"]).optional(),
  markdownDiff: z.literal("1").optional(),
  diffOpen: z.enum(["0","1"]).optional(),
  diffRevision: z.string().regex(/^[a-f0-9]{64}$/u).optional(),
  diffRow: z.coerce.number().int().positive().safe().optional(),
  diffTarget: z.string().regex(/^[LD][1-9]\d{0,9}$/u).optional(),
  diffFolds: z.string().max(8192).regex(/^\d+(?:,\d+)*$/u).optional(),
  prefetch: z.enum(["0", "1"]).optional(), query: z.string().trim().max(160).optional(),
  find: z.string().min(1).max(1024).regex(/^[^\r\n\x00]+$/u).optional(),
  findColumn: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  findCase: z.literal("1").optional(), findWord: z.literal("1").optional(), findRegex: z.literal("1").optional(),
  refresh: z.enum(["1"]).optional(),
  instance: z.string().regex(/^[a-f0-9]{16}$/u).optional(),
});
const MARKDOWN_EXTENSIONS = new Set([".markdown", ".md", ".mdown", ".mkd", ".mkdn"]);
const HTML_EXTENSIONS = new Set([".html", ".htm"]);
const MARKDOWN_RENDERER = new MarkdownIt({
  breaks: false,
  html: false,
  linkify: true,
  typographer: false,
  highlight(value, language) {
    const highlighted = language && hljs.getLanguage(language) && Buffer.byteLength(value, "utf8") <= MAX_SYNTAX_HIGHLIGHT_BYTES
      ? highlightLines(value, language).join("\n")
      : escapeHtml(value);
    const languageAttribute = language && hljs.getLanguage(language)
      ? ` class="language-${escapeAttribute(language)}"`
      : "";
    return `<pre class="markdown-code-block hljs"><code${languageAttribute}>${highlighted}</code></pre>`;
  },
});
enableDiagramFences(MARKDOWN_RENDERER);
MARKDOWN_RENDERER.renderer.rules.table_open = (tokens, index, _options, _env, renderer) =>
  '<div class="markdown-table-scroll" role="region" aria-label="Markdown 表格" tabindex="0"><table' + renderer.renderAttrs(tokens[index]!) + '>\n';
MARKDOWN_RENDERER.renderer.rules.table_close = () => '</table></div>\n';
for (const kind of ["fence", "code_block"] as const) {
  const render = MARKDOWN_RENDERER.renderer.rules[kind]!;
  MARKDOWN_RENDERER.renderer.rules[kind] = (tokens, index, options, env, renderer) => {
    const html = render(tokens, index, options, env, renderer), token = tokens[index]!;
    const start = token.attrGet("data-source-start"), end = token.attrGet("data-source-end");
    return start === null ? html : `<div data-source-start="${start}" data-source-end="${end}">${html}</div>\n`;
  };
}
const validateMarkdownLink = MARKDOWN_RENDERER.validateLink.bind(MARKDOWN_RENDERER);
MARKDOWN_RENDERER.validateLink = (url) => isFileUrl(url) || validateMarkdownLink(url);

const VIEWER_CLIENT_SCRIPT = FILE_PREVIEW_SCRIPT + DIAGRAM_PREVIEW_CLIENT_SCRIPT + `(() => {
  const eventsUrl = document.body.dataset.eventsUrl;
  const content = document.getElementById("viewer-content");
  const metadata = document.getElementById("viewer-metadata");
  const header = document.getElementById("viewer-header");
  const title = document.getElementById("viewer-title");
  const viewSwitch = document.getElementById("viewer-view-switch");
  const diffPrevious = document.getElementById("diff-previous");
  const diffNext = document.getElementById("diff-next");
  const viewButtons = Array.from(document.querySelectorAll("[data-view-mode-button]"));
  if (!content || !metadata || !header || !title) return;
  FilePreview.mount(content);
  const filePath = title.dataset.filePath || title.textContent || "";

  const syncViewMode = () => {
    const mode = document.body.dataset.viewMode === "code" ? "code" : "rendered";
    for (const button of viewButtons) {
      const active = button.dataset.viewModeButton === mode;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-selected", String(active));
    }
    for (const panel of content.querySelectorAll("[data-view-panel]")) {
      panel.setAttribute("aria-hidden", String(panel.dataset.viewPanel !== mode));
    }
  };
  const setViewMode = (mode) => {
    document.body.dataset.viewMode = mode === "code" ? "code" : "rendered";
    syncViewMode();
    if (mode === "code") requestAnimationFrame(positionHashTarget);
  };
  for (const button of viewButtons) {
    button.addEventListener("click", () => setViewMode(button.dataset.viewModeButton));
  }

  title.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const selection = window.getSelection();
    if (!selection) return;
    const range = document.createRange();
    range.selectNodeContents(title);
    selection.removeAllRanges();
    selection.addRange(range);
  });

  const diffBlocks = [];
  if (diffPrevious && diffNext) {
    for (const line of content.querySelectorAll(".git-diff .diff-addition, .git-diff .diff-deletion")) {
      if (!line.previousElementSibling?.matches(".diff-addition, .diff-deletion")) {
        diffBlocks.push({ first: line, highlight: line, hash: "#diff-" + line.id });
      } else if (line.matches(".diff-replacement") && line.previousElementSibling.matches(".diff-deletion")) {
        // Highlight the edited code like Workspace, keeping the original block URL and scroll position.
        diffBlocks[diffBlocks.length - 1].highlight = line;
      }
    }
  }
  let diffPositions = [], selectedDiff = -1;
  const updateDiffNavigation = () => {
    let previous = -1, next = -1;
    const top = window.scrollY;
    // Adjacent blocks can share a scroll position near the ends of the file.
    const current = Math.abs(diffPositions[selectedDiff] - top) <= 1
      ? selectedDiff : diffPositions.findIndex(position => Math.abs(position - top) <= 1);
    if (current >= 0) {
      previous = current - 1;
      next = current + 1 < diffPositions.length ? current + 1 : -1;
    } else {
      for (let i = 0; i < diffPositions.length; i++) {
        if (diffPositions[i] < top) previous = i;
        else { next = i; break; }
      }
    }
    if (diffPrevious && diffNext) {
      diffPrevious.disabled = previous < 0;
      diffNext.disabled = next < 0;
    }
    return { previous, next };
  };
  const measureDiffPositions = () => {
    if (!diffBlocks.length) return;
    const height = window.innerHeight;
    const readerCenter = (header.getBoundingClientRect().height + height) / 2;
    const maxTop = Math.max(0, document.documentElement.scrollHeight - height);
    diffPositions = diffBlocks.map(({ first }) => {
      const line = first.getBoundingClientRect();
      const center = (line.top + line.bottom) / 2;
      return Math.min(maxTop, Math.max(0, window.scrollY + center - readerCenter));
    });
    updateDiffNavigation();
  };
  const updateHeaderOffset = () => {
    const offset = Math.ceil(header.getBoundingClientRect().height) + 8;
    document.documentElement.style.setProperty("--viewer-header-offset", offset + "px");
    measureDiffPositions();
  };
  const highlightHashTarget = () => {
    content.querySelector(".line.is-target-line")?.classList.remove("is-target-line");
    const hash = window.location.hash;
    selectedDiff = hash ? diffBlocks.findIndex(block => block.hash === hash) : (diffBlocks.length ? 0 : -1);
    let id;
    try { id = decodeURIComponent(hash.slice(1)); } catch { id = ""; }
    const lineNumber = /^L(\\d+)$/.exec(id)?.[1];
    title.textContent = lineNumber ? filePath + ":" + lineNumber : filePath;
    const target = diffBlocks[selectedDiff]?.highlight ?? (lineNumber ? document.getElementById(id) : null);
    target?.classList.add("is-target-line");
    return target;
  };
  const centerDiffBlock = () => {
    measureDiffPositions();
    const top = diffPositions[selectedDiff];
    if (top !== undefined) window.scrollTo(window.scrollX, top);
    updateDiffNavigation();
  };
  const positionHashTarget = () => {
    const target = highlightHashTarget();
    if (window.location.hash && selectedDiff >= 0) centerDiffBlock();
    else if (selectedDiff < 0) target?.scrollIntoView({ block: "start" });
    if (diffBlocks.length) updateDiffNavigation();
  };
  const positionInitialContent = () => {
    if (!diffBlocks.length) return positionHashTarget();
    if (["reload", "back_forward"].includes(performance.getEntriesByType("navigation")[0]?.type)) {
      highlightHashTarget();
      updateDiffNavigation();
    } else if (window.location.hash) positionHashTarget();
    else { highlightHashTarget(); centerDiffBlock(); }
  };
  const jumpDiff = (direction) => {
    const index = updateDiffNavigation()[direction];
    if (index < 0) return;
    window.history.pushState(null, "", diffBlocks[index].hash);
    positionHashTarget();
  };
  if (diffBlocks.length) {
    diffPrevious.addEventListener("click", () => jumpDiff("previous"));
    diffNext.addEventListener("click", () => jumpDiff("next"));
    window.addEventListener("scroll", updateDiffNavigation, { passive: true });
    window.addEventListener("resize", measureDiffPositions);
  }
  if (/^#L\\d+$/u.test(window.location.hash)) document.body.dataset.viewMode = "code";
  syncViewMode();
  updateHeaderOffset();
  if (typeof ResizeObserver === "function") {
    new ResizeObserver(updateHeaderOffset).observe(header);
  }
  window.addEventListener("hashchange", () => {
    if (/^#L\\d+$/u.test(window.location.hash)) setViewMode("code");
    else requestAnimationFrame(positionHashTarget);
  });
  requestAnimationFrame(positionInitialContent);
  if (!eventsUrl || typeof EventSource !== "function") return;

  const restoreScroll = (top, left, atBottom, codeScrollLeft, tablePositions) => {
    requestAnimationFrame(() => {
      const maxTop = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      window.scrollTo(left, atBottom ? maxTop : Math.min(top, maxTop));
      const code = content.querySelector(".code");
      if (code) code.scrollLeft = codeScrollLeft;
      content.querySelectorAll(".markdown-table-scroll, .csv-table-scroll").forEach((table, index) => {
        table.scrollLeft = tablePositions[index]?.left ?? 0;
        table.scrollTop = tablePositions[index]?.top ?? 0;
      });
    });
  };
  const replaceContent = (nextContent, nextMetadata) => {
    const top = window.scrollY;
    const left = window.scrollX;
    const maxTop = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    const atBottom = maxTop - top <= 24;
    const codeScrollLeft = content.querySelector(".code")?.scrollLeft ?? 0;
    const tablePositions = Array.from(content.querySelectorAll(".markdown-table-scroll, .csv-table-scroll"), (table) => ({ left: table.scrollLeft, top: table.scrollTop }));
    const template = document.createElement("template");
    template.innerHTML = nextContent;
    const previousDiagrams = new Set(content.querySelectorAll("[data-diagram]"));
    const nextDiagrams = Array.from(template.content.querySelectorAll("[data-diagram]"));
    const retainedDiagrams = new Map();
    const diagramSource = (block) => block.querySelector(".diagram-source code").textContent;
    // Match unchanged diagrams first so inserted text or diagrams do not reset their state.
    for (const next of nextDiagrams) {
      const current = Array.from(previousDiagrams).find((block) => diagramSource(block) === diagramSource(next));
      if (current) { retainedDiagrams.set(next, current); previousDiagrams.delete(current); }
    }
    for (const next of nextDiagrams) {
      if (retainedDiagrams.has(next)) continue;
      const current = Array.from(previousDiagrams).find((block) => block.dataset.previewKey === next.dataset.previewKey);
      if (current) { retainedDiagrams.set(next, current); previousDiagrams.delete(current); }
    }
    const diagramScroll = [];
    for (const [next, current] of retainedDiagrams) {
      for (const panel of current.querySelectorAll(".diagram-preview, .diagram-source")) {
        diagramScroll.push([panel, panel.scrollLeft, panel.scrollTop]);
      }
      const source = current.querySelector(".diagram-source code");
      if (source.textContent !== diagramSource(next)) source.textContent = diagramSource(next);
      current.dataset.previewKey = next.dataset.previewKey;
      next.replaceWith(current);
    }
    content.replaceChildren(template.content);
    FilePreview.mount(content);
    metadata.innerHTML = nextMetadata;
    syncViewMode();
    window.agentBotDiagrams.scan();
    for (const [panel, left, top] of diagramScroll) { panel.scrollLeft = left; panel.scrollTop = top; }
    highlightHashTarget();
    restoreScroll(top, left, atBottom, codeScrollLeft, tablePositions);
  };

  const source = new EventSource(eventsUrl);
  source.addEventListener("update", (event) => {
    try {
      const update = JSON.parse(event.data);
      if (typeof update.content === "string" && typeof update.metadata === "string") {
        if (viewSwitch) viewSwitch.hidden = update.viewMode !== "markdown" && update.viewMode !== "html" && update.viewMode !== "csv";
        replaceContent(update.content, update.metadata);
      }
    } catch {
      // A later valid event will repair the view.
    }
  });
  source.addEventListener("unavailable", (event) => {
    let message = "文件暂时无法读取，服务会继续等待它恢复。";
    try {
      const update = JSON.parse(event.data);
      if (typeof update.message === "string") message = update.message;
    } catch {
      // Keep the fallback message.
    }
    const notice = document.createElement("div");
    notice.className = "notice";
    notice.textContent = message;
    replaceContent(notice.outerHTML, metadata.innerHTML);
  });
  window.addEventListener("pagehide", () => source.close(), { once: true });
})();
`;

type TextEncoding = "utf-8" | "utf-16le" | "utf-16be" | "gb18030";

type FileContentClassification =
  | { kind: "text"; encoding: TextEncoding }
  | { kind: "binary"; archive?: true };

type DirectoryViewerEntryKind = "directory" | "text" | "image" | "pdf" | "media" | "binary";

interface DirectoryViewerEntry {
  name: string;
  path: string;
  stat: fs.Stats;
  kind: DirectoryViewerEntryKind;
}

interface RenderedFileSnapshot {
  content: string;
  metadata: string[];
  viewMode?: "markdown" | "html" | "csv";
}

export interface LocalFileViewerServerOptions {
  host: string;
  port: number;
  publicBaseUrl?: string;
  stateDirectory: string;
  previewJournal?: TurnPreviewJournal;
  getTurnSnapshot?: (turnId: string) => unknown;
  loadTurnSnapshot?: (turnId: string) => Promise<unknown>;
  turnPreviewPollIntervalMs?: number;
  createWorkspaceTerminalUrl?: (root: string, instance: string, request: IncomingMessage) => string;
}

export interface LocalFileViewerAddress {
  host: string;
  port: number;
  publicBaseUrl: string;
  publicInterface?: string;
  publicConnectionKind?: NetworkConnectionKind;
}

export interface LocalFileViewerService {
  workspaceImageSigner?(request: IncomingMessage, origin: string): ((file: string) => URL | undefined) | undefined;
  handleRequest(request: IncomingMessage, response: ServerResponse): void;
  handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void;
  close(): Promise<void>;
}

export class LocalFileViewerServer {
  private server?: http.Server;
  private secret?: Buffer;
  private address?: LocalFileViewerAddress;
  private basePath = "";
  private readonly services = new Map<string, LocalFileViewerService>();
  private readonly projectSearch = new WorkspaceProjectSearch();
  private readonly workspaceFileEvents = new WorkspaceFileEvents(root => this.projectSearch.invalidate(root));
  private readonly workspaceSourcePreview = new WorkspaceSourcePreview();
  private recentDiff?: { key: string; preview: WorkspaceDiffPreview; canViewFile: boolean };
  private workspaceAppBase?: string;

  enableWorkspaceApp(base: string): void { this.workspaceAppBase = base; }

  serveWorkspaceAppPage(response: ServerResponse, url: URL, headOnly: boolean): void {
    this.sendHtml(response, 200, renderWorkspacePage("", url.toString(), this.basePath + "/assets/workspace.js", this.workspaceAppBase), headOnly, true);
  }

  constructor(private readonly options: LocalFileViewerServerOptions) {}

  async start(): Promise<LocalFileViewerAddress> {
    if (this.address) return this.address;

    fs.mkdirSync(this.options.stateDirectory, { recursive: true });
    this.secret = readOrCreateSecret(path.join(this.options.stateDirectory, SECRET_FILE));
    const configuredPublicBaseUrl = this.options.publicBaseUrl
      ? normalizePublicBaseUrl(this.options.publicBaseUrl)
      : undefined;

    const configuredPort = this.options.port;
    const persistedPort = configuredPort === 0
      ? readPersistedPort(path.join(this.options.stateDirectory, PORT_FILE))
      : undefined;
    const preferredPort = configuredPort || persistedPort || 0;
    const server = http.createServer((request, response) => {
      void this.handleRequest(request, response).catch((error: unknown) => {
        if (response.headersSent) {
          response.destroy(error instanceof Error ? error : new Error(String(error)));
          return;
        }
        this.sendHtml(response, 500, errorPage("无法读取文件", "本地文件查看服务处理请求时发生错误。"));
      });
    });
    server.on("clientError", (_error, socket) => socket.end("HTTP/1.1 400 Bad Request\r\n\r\n"));
    server.on("upgrade", (request, socket, head) => {
      const service = this.serviceFor(request);
      if (service) service.handleUpgrade(request, socket, head);
      else socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
    });

    let selectedPort = preferredPort;
    try {
      await listen(server, this.options.host, selectedPort);
    } catch (error) {
      if (configuredPort !== 0 || preferredPort === 0 || !isAddressInUse(error)) throw error;
      selectedPort = 0;
      await listen(server, this.options.host, selectedPort);
    }

    const boundAddress = server.address();
    if (!boundAddress || typeof boundAddress === "string") {
      await closeServer(server);
      throw new Error("Local file viewer did not bind to a TCP port.");
    }

    try {
      const selectedNetwork = configuredPublicBaseUrl || !isWildcardHost(this.options.host)
        ? undefined
        : selectPreferredNetworkAddress();
      const publicHost = selectedNetwork?.address ?? urlHost(this.options.host);
      const publicBaseUrl = configuredPublicBaseUrl
        ?? normalizePublicBaseUrl(`http://${urlHost(publicHost)}:${boundAddress.port}`);
      this.basePath = normalizeBasePath(new URL(publicBaseUrl).pathname);
      if (configuredPort === 0 && persistedPort !== boundAddress.port) {
        fs.writeFileSync(path.join(this.options.stateDirectory, PORT_FILE), `${boundAddress.port}\n`, {
          encoding: "utf8",
          mode: 0o600,
        });
      }
      this.server = server;
      this.address = {
        host: this.options.host,
        port: boundAddress.port,
        publicBaseUrl,
        publicInterface: selectedNetwork?.interfaceName,
        publicConnectionKind: selectedNetwork?.kind,
      };
    } catch (error) {
      await closeServer(server);
      throw error;
    }
    return this.address;
  }

  async close(): Promise<void> {
    await Promise.all([...this.services.values()].map((service) => service.close()));
    this.services.clear();
    this.workspaceFileEvents.close();
    this.projectSearch.close();
    const server = this.server;
    this.server = undefined;
    this.address = undefined;
    if (server) await closeServer(server);
  }

  mountService(name: string, service: LocalFileViewerService): { publicBaseUrl: string; unmount(): void } {
    if (!this.address || !this.server) throw new Error("Preview server is not running.");
    if (!/^[a-z][a-z0-9-]*$/u.test(name) || ["preview", "turn-preview", "assets", "view", "raw"].includes(name)) {
      throw new Error("Invalid Preview service route.");
    }
    const basePath = `${this.basePath}/${name}`;
    if (this.services.has(basePath)) throw new Error("Preview service route is already mounted.");
    this.services.set(basePath, service);
    const url = new URL(this.address.publicBaseUrl);
    url.pathname = basePath;
    return { publicBaseUrl: url.toString(), unmount: () => {
      if (this.services.get(basePath) === service) this.services.delete(basePath);
    } };
  }

  private serviceFor(request: IncomingMessage | URL): LocalFileViewerService | undefined {
    try {
      const pathname = request instanceof URL ? request.pathname : new URL(request.url ?? "/", "http://127.0.0.1").pathname;
      return [...this.services].find(([base]) => pathname === base || pathname.startsWith(`${base}/`))?.[1];
    } catch { return undefined; }
  }

  createFileUrl(filePath: string, reference?: string, options?: { diff?: boolean }): string | undefined {
    if (!this.address || !this.secret) return undefined;
    const absolutePath = normalizeAbsolutePath(filePath);
    if (!absolutePath) return undefined;
    try {
      const stat = fs.statSync(absolutePath);
      if (!stat.isFile() && !stat.isDirectory()) return undefined;
      if (options?.diff && stat.isDirectory()) return undefined;
    } catch (error) {
      if (!options?.diff || !["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return undefined;
    }

    const url = this.createPreviewUrl(absolutePath);
    if (options?.diff) url.searchParams.set("diff", "1");
    const line = parseLineReference(reference);
    if (line !== undefined) url.hash = `L${line}`;
    return url.toString();
  }

  createWorkspaceUrl(directory: string, origin?: string): string | undefined {
    if (!this.address || !this.secret) return undefined;
    try {
      const root = fs.realpathSync(directory);
      if (!fs.statSync(root).isDirectory()) return undefined;
      const url = new URL(origin ?? this.address.publicBaseUrl);
      url.pathname = this.basePath + "/workspace";
      url.searchParams.set("scope", this.createShortToken("workspace:" + root));
      url.searchParams.set("path", root);
      return url.toString();
    } catch { return undefined; }
  }

  resolveSignedWorkspaceRoot(url: URL): string | undefined {
    const route = routeWithinBasePath(url.pathname, this.basePath);
    const scope = route === "/workspace" ? url.searchParams.get("scope") : legacyWorkspaceRoute.exec(route)?.[1];
    const root = normalizeAbsolutePath(url.searchParams.get("path") ?? "");
    if (!scope || Buffer.byteLength(scope) !== SHORT_TOKEN_LENGTH || !root) return undefined;
    const expected = this.createShortToken("workspace:" + root);
    return timingSafeEqual(Buffer.from(expected), Buffer.from(scope)) ? root : undefined;
  }

  createWorkspaceEntryUrl(directory?: string, taskId?: string): string | undefined {
    if (!this.address) return undefined;
    const project = directory && !detectProjectlessWorkspace(directory);
    if (!this.workspaceAppBase) {
      const signed = project ? this.createWorkspaceUrl(directory) : undefined;
      if (!signed || !taskId) return signed;
      const files = new URL(signed);
      files.searchParams.set("list", "changes");
      return files.href;
    }
    // The authenticated task response supplies the file scope, even if the project has moved.
    const url = new URL(this.address.publicBaseUrl);
    url.pathname = this.workspaceAppBase;
    if (taskId) {
      url.searchParams.set("task", taskId);
      url.searchParams.set("pane", "chat");
      if (project) url.searchParams.set("list", "changes");
    }
    return url.href;
  }

  serveWorkspaceChatImage(request: IncomingMessage, response: ServerResponse, root: string, entry: string): void {
    const file = resolveWorkspacePath(root, entry);
    const stat = fs.statSync(file);
    if (!stat.isFile() || !isWorkspaceChatImagePath(file)) {
      throw new WorkspaceError("图片格式不可预览。", 404);
    }
    this.serveRawFile(request, response, file, stat, false);
  }

  serveWorkspaceAttachment(request: IncomingMessage, response: ServerResponse, root: string,
    attachment: { entry: string; name: string }, preview: boolean): void {
    const file = resolveWorkspacePath(root, attachment.entry);
    const stat = fs.statSync(file);
    if (!stat.isFile()) throw new WorkspaceError("附件不可用。", 404);
    const type = preview && VIDEO_CONTENT_TYPES.get(path.extname(attachment.name).toLowerCase());
    response.setHeader("Content-Security-Policy", "sandbox; default-src 'none'");
    this.streamFile(request, response, file, stat.size, type || "application/octet-stream", attachment.name, !type);
  }

  createTurnPreviewUrl(turnId: string): string | undefined {
    const normalizedTurnId = normalizeTurnId(turnId);
    if (!this.address || !this.secret || !this.options.getTurnSnapshot || !normalizedTurnId) return undefined;
    const url = new URL(this.address.publicBaseUrl);
    url.pathname = `${this.basePath}/turn-preview/${this.createShortToken(`turn:${normalizedTurnId}`)}`
      .replace(/\/{2,}/gu, "/");
    url.search = "";
    url.hash = "";
    url.searchParams.set("turn", normalizedTurnId);
    return url.toString();
  }

  private async handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const requestUrl = new URL(request.url ?? "/", "http://127.0.0.1");
    const route = routeWithinBasePath(requestUrl.pathname, this.basePath);
    const params = requestUrl.searchParams;
    const legacyScope = params.has("path") && legacyWorkspaceRoute.exec(route)?.[1];
    // Open tabs also use the old session endpoint to detect a restart and save their drafts.
    const legacyApp = this.workspaceAppBase && (route === "/workspace-app" || route.startsWith("/workspace-app/"));
    if (legacyScope || legacyApp || (this.workspaceAppBase && route === "/workspace/")) {
      if (legacyScope && this.workspaceAppBase && params.has("task") && !params.has("api")) params.delete("path");
      else if (legacyScope) params.set("scope", legacyScope);
      const suffix = legacyApp ? route.slice("/workspace-app".length) : "";
      const location = this.basePath + "/workspace" + suffix + requestUrl.search;
      response.writeHead(307, { Location: location, "Cache-Control": "no-store" });
      response.end();
      return;
    }
    const scoped = route === "/workspace" && (params.has("scope") || params.has("api"));
    const service = scoped ? undefined : this.serviceFor(requestUrl);
    if (service) { service.handleRequest(request, response); return; }
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.setHeader("Allow", "GET, HEAD");
      this.sendHtml(response, 405, errorPage("不支持的请求", "该服务只接受只读请求。"), request.method === "HEAD");
      return;
    }

    const resource = workspaceAssets.get(route);
    if (resource) {
      const [asset, contentType] = resource;
      setSecurityHeaders(response);
      response.statusCode = 200;
      response.setHeader("Content-Type", contentType);
      response.setHeader("Cache-Control", "public, max-age=86400");
      response.setHeader("Content-Length", asset.length);
      response.end(request.method === "HEAD" ? undefined : asset);
      return;
    }
    if (route === "/assets/workspace.js") {
      response.setHeader(WORKSPACE_REVISION_HEADER, WORKSPACE_REVISION);
      response.setHeader(WORKSPACE_INSTANCE_HEADER, WORKSPACE_INSTANCE);
      setSecurityHeaders(response);
      const etag = `W/"${WORKSPACE_REVISION}"`;
      response.setHeader("Cache-Control", request.method === "HEAD" ? "no-store" : "no-cache");
      response.setHeader("ETag", etag);
      response.setHeader("Vary", "Accept-Encoding");
      if (request.headers["if-none-match"] === etag) {
        response.writeHead(304); response.end(); return;
      }
      response.setHeader("Content-Type", "text/javascript; charset=utf-8");
      sendWorkspaceText(response, workspaceScriptBytes, request.method === "HEAD");
      return;
    }
    if (route === "/assets/kaka-canvas.html") {
      setSecurityHeaders(response);
      response.setHeader("Content-Security-Policy", "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; worker-src blob:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'");
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.setHeader("Cache-Control", "no-cache");
      response.end(request.method === "HEAD" ? undefined : WORKSPACE_CANVAS_FRAME);
      return;
    }
    if (route === "/assets/workspace-find-worker.js") {
      this.sendJavascript(response, request.method === "HEAD", WORKSPACE_FIND_WORKER_SCRIPT);
      return;
    }
    if (scoped) {
      const root = this.resolveSignedWorkspaceRoot(requestUrl);
      if (!root) {
        this.sendWorkspaceJson(response, 403, { error: "工作台链接无效，项目签名校验失败。" }, request.method === "HEAD");
        return;
      }
      try { await this.handleWorkspace(request, response, requestUrl, root); }
      catch (error) {
        this.sendWorkspaceJson(response, this.workspaceErrorStatus(error),
          { error: error instanceof Error ? error.message : String(error) }, request.method === "HEAD");
      }
      return;
    }
    if (!route.startsWith("/")) {
      this.sendHtml(response, 404, errorPage("文件链接无效", "请从 Agent Bot 的回答中重新打开文件链接。"), request.method === "HEAD");
      return;
    }
    if (route === "/assets/viewer.js") {
      this.sendJavascript(response, request.method === "HEAD");
      return;
    }
    if (route === "/assets/zip-reader.js") {
      zipSource ??= fs.readFileSync(path.join(path.dirname(require.resolve("@zip.js/zip.js/package.json")), "dist/zip-native.min.js"), "utf8");
      this.sendJavascript(response, request.method === "HEAD", zipSource);
      return;
    }
    if (route === "/assets/turn-preview.js") {
      this.sendJavascript(response, request.method === "HEAD", TURN_PREVIEW_CLIENT_SCRIPT);
      return;
    }
    if (route === "/assets/mermaid.js") {
      mermaidSource ??= fs.readFileSync(require.resolve("mermaid/dist/mermaid.min.js"), "utf8");
      this.sendJavascript(response, request.method === "HEAD", mermaidSource);
      return;
    }
    const turnPreviewMatch = new RegExp(`^/turn-preview/([A-Za-z0-9_-]{${SHORT_TOKEN_LENGTH}})$`, "u").exec(route);
    if (turnPreviewMatch) {
      const turnId = this.verifyTurnPreviewToken(
        turnPreviewMatch[1] ?? "",
        requestUrl.searchParams.get("turn") ?? "",
      );
      if (!turnId) {
        this.sendHtml(response, 403, errorPage("Turn 链接无效", "签名校验失败，Agent Bot 已拒绝该请求。"), request.method === "HEAD");
        return;
      }
      const journal = this.options.previewJournal;
      const stored = journal?.has(turnId) ? undefined : this.options.getTurnSnapshot?.(turnId);
      const journalId = isTurnPreviewState(stored) ? stored.previewTurnId ?? turnId : turnId;
      const recorded = journal?.has(journalId);
      if (recorded && requestUrl.searchParams.get("events") === "1") {
        this.serveJournalEvents(request, response, journalId, journal!);
        return;
      }
      const detailKey = requestUrl.searchParams.get("detail");
      let snapshot = recorded
        ? await journal!.loadAsync(journalId, detailKey ?? false)
        : this.options.getTurnSnapshot?.(turnId);
      if (!recorded && this.options.loadTurnSnapshot && request.method !== "HEAD"
        && requestUrl.searchParams.get("events") !== "1" && !requestUrl.searchParams.has("detail")) {
        const saved = snapshot;
        try {
          snapshot = await this.options.loadTurnSnapshot(turnId);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (!isTurnPreviewState(saved)) {
            this.sendHtml(response, 502, errorPage("历史执行详情读取失败", `${message} 刷新页面重试；任务状态未改变。`), false);
            return;
          }
          snapshot = { ...saved, historyDetailError: message };
        }
      }
      if (!isTurnPreviewState(snapshot)) {
        this.sendHtml(response, 404, errorPage("Turn 不存在", "这次执行可能尚未保存或已被清理。"), request.method === "HEAD");
        return;
      }
      if (requestUrl.searchParams.has("detail")) {
        const language = detectTurnPreviewLanguage(request.headers["accept-language"]);
        const key = requestUrl.searchParams.get("detail") ?? "";
        const tool = snapshot.activities.find((a) => a.kind === "tool" && `tool:${a.id}` === key);
        const after = requestUrl.searchParams.get("detailAfter");
        const outputAppend = recorded && after && tool?.kind === "tool" && tool.tool.kind === "command" && !tool.tool.error
          && !/repl/i.test(tool.tool.title) && snapshot.previewCursor !== undefined
          ? journal!.outputAppend(journalId, tool.id, Number(after), snapshot.previewCursor) : undefined;
        const detail = outputAppend !== undefined && tool?.kind === "tool"
          && (snapshot.fullToolOutputs?.[tool.id]?.length ?? 0) > outputAppend.length
          ? { key, revision: String(tool.tool.previewRevision), content: "", outputAppend,
              footer: renderToolFooter(tool.tool, snapshot.fullToolOutputs?.[tool.id]?.length ?? 0, language) }
          : renderTurnPreviewDetail(snapshot, key, (filePath, options) => this.createFileUrl(filePath, undefined, options), language);
        setSecurityHeaders(response);
        response.statusCode = detail ? 200 : 404;
        response.setHeader("Cache-Control", "no-store");
        response.setHeader("Content-Type", "application/json; charset=utf-8");
        response.end(request.method === "HEAD" ? undefined : JSON.stringify(detail ? { ...detail, cursor: snapshot.previewCursor } : { error: "Turn detail not found." }));
        return;
      }
      if (requestUrl.searchParams.get("events") === "1") {
        this.serveTurnEvents(request, response, turnId);
        return;
      }
      const eventsUrl = new URL(this.createTurnPreviewUrl(turnId)!);
      eventsUrl.searchParams.set("events", "1");
      if (snapshot.previewCursor !== undefined) eventsUrl.searchParams.set("after", String(snapshot.previewCursor));
      const language = detectTurnPreviewLanguage(request.headers["accept-language"]);
      const html = renderTurnPreviewPage({
        state: snapshot,
        eventsUrl: eventsUrl.toString(),
        scriptPath: `${this.basePath}/assets/turn-preview.js`.replace(/\/{2,}/gu, "/"),
        localFileUrl: (filePath, options) => this.createFileUrl(filePath, undefined, options),
        diagramScriptPath: `${this.basePath}/assets/mermaid.js`.replace(/\/{2,}/gu, "/"),
        language,
      });
      this.sendHtml(response, 200, html, request.method === "HEAD");
      return;
    }
    const previewMatch = new RegExp(`^/preview/([A-Za-z0-9_-]{${SHORT_TOKEN_LENGTH}})$`, "u").exec(route);
    const legacyMatch = /^\/(view|raw)\/([A-Za-z0-9_-]+)$/u.exec(route);
    const previewPath = previewMatch?.[1]
      ? this.verifyPreviewToken(previewMatch[1], requestUrl.searchParams.get("path") ?? "")
      : undefined;
    const legacyPath = legacyMatch?.[2]
      ? this.verifyLegacyToken(legacyMatch[2], requestUrl.searchParams.get("sig") ?? "")
      : undefined;
    const filePath = previewPath ?? legacyPath;
    if (!previewMatch && !legacyMatch) {
      this.sendHtml(response, 404, errorPage("文件链接无效", "请从 Agent Bot 的回答中重新打开文件链接。"), request.method === "HEAD");
      return;
    }
    if (!filePath) {
      this.sendHtml(response, 403, errorPage("文件链接无效", "签名校验失败，Agent Bot 已拒绝该请求。"), request.method === "HEAD");
      return;
    }

    if (requestUrl.searchParams.get("diff") === "1" && requestUrl.searchParams.get("raw") !== "1"
      && legacyMatch?.[1] !== "raw" && requestUrl.searchParams.get("render") !== "html"
      && requestUrl.searchParams.get("events") !== "1") {
      const content = await readGitDiffPreview(filePath);
      if (content !== undefined) {
        const original = this.createFileUrl(filePath);
        const actions: Array<{ href: string; label: string }> = [];
        if (original) {
          const raw = new URL(original); raw.searchParams.set("raw", "1");
          const download = new URL(raw); download.searchParams.set("download", "1");
          actions.push({ href: original, label: "查看文件" }, { href: raw.toString(), label: "打开原始文件" }, { href: download.toString(), label: "下载" });
        }
        this.sendHtml(response, 200, renderViewerPage({ title: path.basename(filePath), filePath,
          metadata: ["Git diff", "完整文件", "当前工作区"], actions, content, gitDiff: true,
          scriptPath: `${this.basePath}/assets/viewer.js`.replace(/\/{2,}/gu, "/") }), request.method === "HEAD");
        return;
      }
    }

    let stat: fs.Stats;
    try {
      stat = fs.statSync(filePath);
      if (!stat.isFile() && !stat.isDirectory()) throw new Error("Unsupported path type");
    } catch {
      this.sendHtml(response, 404, errorPage("文件不存在", "文件可能已被移动、重命名或删除。"), request.method === "HEAD");
      return;
    }

    if (requestUrl.searchParams.get("events") === "1") {
      if (!stat.isFile()) {
        this.sendHtml(response, 400, errorPage("无法监听目录", "实时更新目前只适用于文件。"), request.method === "HEAD");
        return;
      }
      this.serveFileEvents(request, response, filePath);
      return;
    }

    const raw = legacyMatch?.[1] === "raw" || requestUrl.searchParams.get("raw") === "1";
    const renderHtml = !raw && requestUrl.searchParams.get("render") === "html";
    if (raw || renderHtml) {
      if (stat.isDirectory()) {
        this.sendHtml(response, 400, errorPage("无法打开目录", "目录只能通过文件列表页面浏览。"), request.method === "HEAD");
        return;
      }
      this.serveRawFile(request, response, filePath, stat, requestUrl.searchParams.get("download") === "1", renderHtml ? "standalone" : undefined);
      return;
    }

    const html = stat.isDirectory()
      ? this.renderDirectoryViewer(filePath, stat, parseDirectoryPage(requestUrl.searchParams.get("page")))
      : this.renderViewer(filePath, stat);
    this.sendHtml(response, 200, html, request.method === "HEAD");
  }

  private verifyLegacyToken(token: string, signature: string): string | undefined {
    if (!this.secret || !/^[a-f0-9]{64}$/u.test(signature)) return undefined;
    const expected = this.sign(token);
    const actualBuffer = Buffer.from(signature, "hex");
    const expectedBuffer = Buffer.from(expected, "hex");
    if (actualBuffer.length !== expectedBuffer.length || !timingSafeEqual(actualBuffer, expectedBuffer)) return undefined;

    let decoded: string;
    try {
      decoded = Buffer.from(token, "base64url").toString("utf8");
    } catch {
      return undefined;
    }
    if (!decoded || decoded.includes("\0") || Buffer.from(decoded, "utf8").toString("base64url") !== token) return undefined;
    return normalizeAbsolutePath(decoded);
  }

  private verifyPreviewToken(token: string, rawPath: string): string | undefined {
    const filePath = normalizeAbsolutePath(rawPath);
    if (!filePath || !this.secret) return undefined;
    const expected = this.createShortToken(filePath);
    const actualBuffer = Buffer.from(token, "utf8");
    const expectedBuffer = Buffer.from(expected, "utf8");
    return actualBuffer.length === expectedBuffer.length && timingSafeEqual(actualBuffer, expectedBuffer)
      ? filePath
      : undefined;
  }

  private verifyTurnPreviewToken(token: string, rawTurnId: string): string | undefined {
    const turnId = normalizeTurnId(rawTurnId);
    if (!turnId || !this.secret) return undefined;
    const expected = this.createShortToken(`turn:${turnId}`);
    const actualBuffer = Buffer.from(token, "utf8");
    const expectedBuffer = Buffer.from(expected, "utf8");
    return actualBuffer.length === expectedBuffer.length && timingSafeEqual(actualBuffer, expectedBuffer)
      ? turnId
      : undefined;
  }

  private sign(token: string): string {
    return createHmac("sha256", this.secret!).update(token).digest("hex");
  }

  private createLegacySignedUrl(route: "view" | "raw", token: string): URL {
    const url = new URL(this.address!.publicBaseUrl);
    url.pathname = `${this.basePath}/${route}/${token}`.replace(/\/{2,}/gu, "/");
    url.search = "";
    url.hash = "";
    url.searchParams.set("sig", this.sign(token));
    return url;
  }

  private createPreviewUrl(filePath: string): URL {
    const url = new URL(this.address!.publicBaseUrl);
    url.pathname = `${this.basePath}/preview/${this.createShortToken(filePath)}`
      .replace(/\/{2,}/gu, "/");
    url.search = `?path=${encodeReadableQueryPath(filePath)}`;
    url.hash = "";
    return url;
  }

  private createShortToken(filePath: string): string {
    return createHmac("sha256", this.secret!)
      .update(filePath)
      .digest()
      .subarray(0, SHORT_TOKEN_BYTES)
      .toString("base64url");
  }

  private renderViewer(filePath: string, stat: fs.Stats): string {
    const fileName = path.basename(filePath);
    const rawUrl = new URL(this.createFileUrl(filePath)!);
    rawUrl.hash = "";
    appendUrlQueryParameter(rawUrl, "raw", "1");
    const downloadUrl = new URL(rawUrl);
    appendUrlQueryParameter(downloadUrl, "download", "1");
    const eventsUrl = new URL(this.createFileUrl(filePath)!);
    eventsUrl.hash = "";
    appendUrlQueryParameter(eventsUrl, "events", "1");
    const snapshot = this.renderFileSnapshot(filePath, stat);

    return renderViewerPage({
      title: fileName,
      filePath,
      metadata: snapshot.metadata,
      actions: [
        { href: rawUrl.toString(), label: "打开原始文件" },
        { href: downloadUrl.toString(), label: "下载" },
      ],
      content: snapshot.content,
      viewMode: snapshot.viewMode,
      diagramScriptPath: isMarkdownFile(filePath) ? `${this.basePath}/assets/mermaid.js`.replace(/\/{2,}/gu, "/") : undefined,
      eventsUrl: eventsUrl.toString(),
      scriptPath: `${this.basePath}/assets/viewer.js`.replace(/\/{2,}/gu, "/"),
    });
  }

  private renderFileSnapshot(filePath: string, stat: fs.Stats): RenderedFileSnapshot {
    const fileName = path.basename(filePath);
    const extension = path.extname(filePath).toLowerCase();
    const classification = classifyFileContent(filePath, stat.size);
    const contentType = binaryContentTypeFor(extension);
    const rawUrl = new URL(this.createFileUrl(filePath)!);
    rawUrl.hash = "";
    appendUrlQueryParameter(rawUrl, "raw", "1");

    let content: string;
    let viewMode: RenderedFileSnapshot["viewMode"];
    if (classification.kind === "text") {
      const preview = readTextPreview(filePath, stat.size, classification.encoding);
      const notice = preview.truncated
        ? '<div class="notice">文件较大，源码仅显示开头 2 MiB。可打开原始文件或下载完整文件。</div>'
        : "";
      if (HTML_EXTENSIONS.has(extension)) {
        viewMode = "html";
        const renderUrl = this.createPreviewUrl(filePath);
        appendUrlQueryParameter(renderUrl, "render", "html");
        appendUrlQueryParameter(renderUrl, "version", `${stat.mtimeMs}-${stat.ctimeMs}-${stat.size}`);
        content = `${renderHtmlPreviewFrame(renderUrl.href)}<section data-view-panel="code">${notice}${renderText(preview.text, filePath)}</section>`;
      } else if (extension === ".csv") {
        viewMode = "csv";
        const source = csvSourcePreview(preview.text);
        const sourceNotice = source.truncated ? '<div class="notice">代码仅显示前 2000 个物理行，可打开原始文件或下载完整文件。</div>' : "";
        content = `${renderCsvPreview(preview.text, preview.truncated)}<section data-view-panel="code">${notice}${sourceNotice}${renderText(source.text, filePath)}</section>`;
      } else {
        viewMode = isMarkdownFile(filePath) ? "markdown" : undefined;
        const previewContent = viewMode === "markdown"
          ? renderMarkdownDocument(preview.text, filePath, (target) => this.createPreviewUrl(target))
          : renderText(preview.text, filePath);
        content = `${notice}${previewContent}`;
      }
    } else if (classification.archive) {
      content = renderArchive(rawUrl, fileName);
    } else if (contentType.startsWith("image/")) {
      content = `<div class="media"><img src="${escapeAttribute(rawUrl.toString())}" alt="${escapeAttribute(fileName)}"></div>`;
    } else if (contentType === "application/pdf") {
      content = `<object class="document" data="${escapeAttribute(rawUrl.toString())}" type="application/pdf">${renderDownload(rawUrl, "浏览器无法预览该 PDF。")}</object>`;
    } else if (contentType.startsWith("audio/")) {
      content = `<div class="media"><audio controls src="${escapeAttribute(rawUrl.toString())}"></audio></div>`;
    } else if (contentType.startsWith("video/")) {
      content = `<div class="media"><video controls playsinline preload="metadata" src="${escapeAttribute(rawUrl.toString())}"></video></div>`;
    } else {
      content = renderDownload(rawUrl, "该文件是二进制格式，无法直接预览。");
    }
    return {
      content,
      metadata: [formatFileSize(stat.size), stat.mtime.toLocaleString()],
      ...(viewMode ? { viewMode } : {}),
    };
  }

  private serveFileEvents(request: IncomingMessage, response: ServerResponse, filePath: string): void {
    setSecurityHeaders(response);
    response.statusCode = 200;
    response.setHeader("Cache-Control", "no-cache, no-store");
    response.setHeader("Connection", "keep-alive");
    response.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    response.setHeader("X-Accel-Buffering", "no");
    if (request.method === "HEAD") {
      response.end();
      return;
    }
    response.flushHeaders();
    response.write("retry: 2000\n\n");

    let closed = false;
    let pendingUpdate: NodeJS.Timeout | undefined;
    let previousStat: fs.Stats | undefined;
    const sendSnapshot = () => {
      if (closed || response.destroyed) return;
      try {
        const stat = fs.statSync(filePath);
        previousStat = stat;
        if (!stat.isFile()) throw new Error("Path is no longer a file");
        const snapshot = this.renderFileSnapshot(filePath, stat);
        writeServerSentEvent(response, "update", JSON.stringify({
          content: snapshot.content,
          metadata: renderMetadata(snapshot.metadata),
          viewMode: snapshot.viewMode ?? null,
        }));
      } catch {
        writeServerSentEvent(response, "unavailable", JSON.stringify({
          message: "文件可能已被移动、重命名或删除。",
        }));
      }
    };
    const scheduleSnapshot = () => {
      if (pendingUpdate) clearTimeout(pendingUpdate);
      pendingUpdate = setTimeout(sendSnapshot, 100);
      pendingUpdate.unref();
    };
    sendSnapshot();
    // Compare against the sent snapshot so edits during watcher startup cannot be missed.
    let checking = false;
    const poller = setInterval(() => {
      if (closed || checking) return;
      checking = true;
      fs.stat(filePath, (error, stat) => {
        checking = false;
        if (closed) return;
        const current = error ? undefined : stat;
        if (
          current?.mtimeMs === previousStat?.mtimeMs
          && current?.ctimeMs === previousStat?.ctimeMs
          && current?.size === previousStat?.size
          && current?.nlink === previousStat?.nlink
        ) return;
        previousStat = current;
        scheduleSnapshot();
      });
    }, 1_000);
    poller.unref();
    const keepAlive = setInterval(() => {
      if (!closed && !response.destroyed) response.write(": keep-alive\n\n");
    }, 15_000);
    keepAlive.unref();

    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (pendingUpdate) clearTimeout(pendingUpdate);
      clearInterval(keepAlive);
      clearInterval(poller);
    };
    request.once("aborted", cleanup);
    response.once("close", cleanup);
  }

  private serveJournalEvents(request: IncomingMessage, response: ServerResponse, turnId: string, journal: TurnPreviewJournal): void {
    journal.flush(turnId);
    setSecurityHeaders(response);
    response.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-store", "X-Accel-Buffering": "no" });
    if (request.method === "HEAD") { response.end(); return; }
    response.flushHeaders();
    const language = detectTurnPreviewLanguage(request.headers["accept-language"]);
    let projection = new TurnPreviewProjection(false);
    let offset = 0;
    let closed = false;
    let initial = true;
    const cursor = request.headers["last-event-id"] ?? new URL(request.url!, "http://localhost").searchParams.get("after");
    if (typeof cursor === "string" && /^\d+$/u.test(cursor) && Number.isSafeInteger(Number(cursor)) && Number(cursor) > 0
      && Number(cursor) <= fs.statSync(journal.file(turnId)).size) {
      const cached = journal.cachedProjection(turnId, Number(cursor));
      if (cached) { projection = cached; offset = Number(cursor); }
      while (!cached && offset < Number(cursor)) {
        const batch = journal.read(turnId, offset, 256 * 1024, Number(cursor));
        for (const record of batch.records) projection.apply(record, ++projection.revision);
        if (batch.offset === offset) break;
        offset = batch.offset;
      }
      initial = offset !== Number(cursor);
    }
    let waitingDrain = false;
    const poll = () => {
      if (closed || waitingDrain) return;
      try {
        projection.changed.clear();
        projection.removed.clear();
        const batch = journal.read(turnId, offset);
        if (!batch.records.length) {
          const state = projection.state;
          if (state && ["completed", "cancelled", "failed"].includes(state.status)) {
            const update = renderTurnPreviewPatch(state, new Set(), new Set(), (file, options) => this.createFileUrl(file, undefined, options), language);
            response.write(`id: ${offset}\nevent: patch\ndata: ${JSON.stringify(update)}\n\n`);
            cleanup(); response.end();
          }
          return;
        }
        offset = batch.offset;
        for (const record of batch.records) projection.apply(record, ++projection.revision);
        const state = projection.state;
        if (!state) return;
        const render = initial
          ? renderTurnPreviewSnapshot(state, (file, options) => this.createFileUrl(file, undefined, options), language, { deferDetails: true })
          : renderTurnPreviewPatch(state, projection.changed, projection.removed, (file, options) => this.createFileUrl(file, undefined, options), language);
        // A terminal record can share a batch with later metadata. Drain the captured prefix first.
        render.terminal = render.terminal && batch.end;
        waitingDrain = !response.write(`id: ${offset}\nevent: ${initial ? "update" : "patch"}\ndata: ${JSON.stringify(render)}\n\n`);
        initial = false;
        if (render.terminal) { cleanup(); response.end(); }
        else if (!batch.end) setImmediate(poll);
      } catch (error) {
        writeServerSentEvent(response, "unavailable", JSON.stringify({ message: "Turn preview could not be read." }));
        cleanup();
        response.end();
      }
    };
    const poller = setInterval(poll, Math.max(50, this.options.turnPreviewPollIntervalMs ?? 1_000));
    poller.unref();
    const keepAlive = setInterval(() => { if (!closed && !waitingDrain) response.write(": keep-alive\n\n"); }, 15_000);
    keepAlive.unref();
    const cleanup = () => { closed = true; clearInterval(poller); clearInterval(keepAlive); };
    response.on("drain", () => { waitingDrain = false; poll(); });
    response.once("close", cleanup);
    request.once("aborted", cleanup);
    poll();
  }

  private serveTurnEvents(request: IncomingMessage, response: ServerResponse, turnId: string): void {
    setSecurityHeaders(response);
    response.statusCode = 200;
    response.setHeader("Cache-Control", "no-cache, no-store");
    response.setHeader("Connection", "keep-alive");
    response.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    response.setHeader("X-Accel-Buffering", "no");
    if (request.method === "HEAD") {
      response.end();
      return;
    }
    response.flushHeaders();
    response.write("retry: 2000\n\n");
    const language = detectTurnPreviewLanguage(request.headers["accept-language"]);

    let closed = false;
    let previousSnapshot = "";
    const sendSnapshot = () => {
      if (closed || response.destroyed) return;
      const state = this.options.getTurnSnapshot?.(turnId);
      if (!isTurnPreviewState(state)) {
        writeServerSentEvent(response, "unavailable", JSON.stringify({ message: "Turn 暂时无法读取。" }));
        return;
      }
      const serialized = JSON.stringify(state);
      if (serialized === previousSnapshot) return;
      previousSnapshot = serialized;
      const snapshot = renderTurnPreviewSnapshot(state, (filePath, options) => this.createFileUrl(filePath, undefined, options), language, { deferDetails: true });
      writeServerSentEvent(response, "update", JSON.stringify(snapshot));
    };
    sendSnapshot();
    const poller = setInterval(
      sendSnapshot,
      Math.max(50, this.options.turnPreviewPollIntervalMs ?? 1_000),
    );
    poller.unref();
    const keepAlive = setInterval(() => {
      if (!closed && !response.destroyed) response.write(": keep-alive\n\n");
    }, 15_000);
    keepAlive.unref();

    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(poller);
      clearInterval(keepAlive);
    };
    request.once("aborted", cleanup);
    response.once("close", cleanup);
  }

  private sendWorkspaceJson(response: ServerResponse, status: number, value: unknown, headOnly: boolean, request?: IncomingMessage): void {
    const body = Buffer.from(JSON.stringify(value), "utf8");
    setSecurityHeaders(response);
    response.setHeader("Vary", "Accept-Encoding");
    if (request) {
      const etag = 'W/"' + createHash("sha256").update(body).digest("base64url") + '"';
      response.setHeader("ETag", etag);
      if (request.headers["if-none-match"] === etag) {
        response.writeHead(304, { "Cache-Control": "no-store" }); response.end(); return;
      }
    }
    response.statusCode = status;
    response.setHeader("Content-Type", "application/json; charset=utf-8");
    response.setHeader("Cache-Control", "no-store");
    sendWorkspaceText(response, body, headOnly);
  }

  async serveTaskDirectory(request: IncomingMessage, response: ServerResponse, url: URL, root: string, base: URL): Promise<void> {
    try {
      await this.handleWorkspace(request, response, url, root, base);
    } catch (error) {
      if (response.headersSent) throw error;
      const status = this.workspaceErrorStatus(error);
      const message = status < 500 && error instanceof Error ? error.message : "暂时无法打开此目录，请重试。";
      this.sendWorkspaceJson(response, status, { error: message }, request.method === "HEAD");
    }
  }

  private workspaceErrorStatus(error: unknown): number {
    if (error instanceof WorkspaceError) return error.status;
    const code = (error as NodeJS.ErrnoException)?.code;
    return code === "ENOENT" || code === "ENOTDIR" ? 404 : code === "EACCES" || code === "EPERM" ? 403 : 500;
  }

  private async handleWorkspace(request: IncomingMessage, response: ServerResponse, url: URL, root: string, scopedBase?: URL): Promise<void> {
    if (!fs.statSync(resolveWorkspacePath(root)).isDirectory()) throw new WorkspaceError("目录已不可用。", 404);
    const headOnly = request.method === "HEAD";
    const published = new URL(this.address!.publicBaseUrl);
    const origin = scopedBase?.origin ?? (request.headers.host === published.host ? published.origin : directWorkspaceOrigin(request));
    const workspaceUrl = scopedBase?.href ?? this.createWorkspaceUrl(root, origin)!;
    if (!url.searchParams.get("api")) {
      if (scopedBase) throw new WorkspaceError("请在工作台文件区打开此目录。", 404);
      this.sendHtml(response, 200, renderWorkspacePage(root, workspaceUrl, this.basePath + "/assets/workspace.js", this.workspaceAppBase), headOnly, true);
      return;
    }
    const parsed = WORKSPACE_QUERY.safeParse(Object.fromEntries(url.searchParams));
    if (!parsed.success) throw new WorkspaceError("工作台参数无效：" + parsed.error.issues.map((issue) => issue.message).join("；"));
    const { api, entry, page, line, mode, original, prefetch, query, instance, refresh, source, find, commit, baseline, branch } = parsed.data;
    const selectedBase = baseline === "HEAD" ? undefined : baseline;
    if (scopedBase && (api === "terminal" || api === "web-title")) throw new WorkspaceError("该目录只支持文件浏览。", 404);
    if (api === "events") {
      if (request.headers["sec-fetch-site"] === "cross-site" || (request.headers.origin && request.headers.origin !== origin)) {
        throw new WorkspaceError("项目实时连接来源不受信任。", 403);
      }
      if (headOnly) this.sendWorkspaceJson(response, 200, {}, true);
      else this.workspaceFileEvents.subscribe(root, response);
      return;
    }
    if (api === "search" || (api === "address" && !entry && query)) {
      if (request.headers["sec-fetch-site"] === "cross-site" || (request.headers.origin && request.headers.origin !== origin))
        throw new WorkspaceError("项目搜索来源不受信任。", 403);
      const parsedSearch = projectSearchSchema.safeParse(api === "address" ? { query }
        : { ...Object.fromEntries(url.searchParams), baseline: selectedBase });
      if (!parsedSearch.success) throw new WorkspaceError("请检查搜索关键词和范围。");
      if (headOnly) { this.sendWorkspaceJson(response, 200, {}, true); return; }
      const controller = new AbortController();
      response.once("close", () => controller.abort());
      if (refresh) this.projectSearch.invalidate(root);
      if (api === "address") {
        let paths: PathResults | undefined, error: string | undefined;
        await this.projectSearch.run(root, parsedSearch.data, controller.signal, event => {
          if (event.type === "paths") paths = event;
          if (event.type === "done") error = event.error ?? event.partial;
        });
        if (controller.signal.aborted) return;
        if (error && !paths) throw new WorkspaceError(error, 502);
        this.sendWorkspaceJson(response, 200, { entries: paths?.entries.slice(0, 20) ?? [],
          truncated: !!error || paths?.truncated || (paths?.entries.length ?? 0) > 20 }, false);
        return;
      }
      setSecurityHeaders(response);
      response.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
      response.setHeader("Cache-Control", "no-store, no-transform");
      response.setHeader("X-Accel-Buffering", "no");
      await this.projectSearch.run(root, parsedSearch.data, controller.signal, event => {
        if (!response.destroyed) response.write(JSON.stringify(event) + "\n");
      });
      response.end();
      return;
    }
    if (api === "tree" || api === "changes") {
      if (refresh) this.workspaceFileEvents.invalidateGit(root);
      const read = api === "tree" ? readWorkspaceEntries : readWorkspaceChanges;
      const data = await read(root, entry, page, {
        prefetch: prefetch === "1" && request.headers["save-data"] !== "on", query,
        readGitStatus: () => this.workspaceFileEvents.gitStatus(root, selectedBase),
      });
      if (!headOnly && !query && page === 0) {
        this.workspaceFileEvents.watchDirectory(root, entry);
        if ("preloaded" in data && data.preloaded) for (const item of data.preloaded) if (item.directory) this.workspaceFileEvents.watchDirectory(root, item.path);
      }
      this.sendWorkspaceJson(response, 200, data, headOnly, request);
      return;
    }
    if (api === "changes-summary") {
      const { changes, repository, branch, notice } = await this.workspaceFileEvents.gitStatus(root, selectedBase);
      this.sendWorkspaceJson(response, 200, { totalChanges: changes.length, repository, branch, notice }, headOnly, request);
      return;
    }
    if (api === "address") {
      this.sendWorkspaceJson(response, 200, await readWorkspaceAddress(root, entry, query), headOnly);
      return;
    }
    if (api === "web-title") {
      this.sendWorkspaceJson(response, 200, headOnly ? {} : await readWebPageTitle(entry), headOnly);
      return;
    }
    if (api === "terminal") {
      if (!instance) throw new WorkspaceError("终端标签标识无效。");
      if (!this.options.createWorkspaceTerminalUrl) throw new WorkspaceError("网页终端服务未启用。", 503);
      if (!headOnly) this.sendWorkspaceJson(response, 200, { url: this.options.createWorkspaceTerminalUrl(root, instance, request) }, false);
      else this.sendWorkspaceJson(response, 200, {}, true);
      return;
    }
    if (api === "git-range") {
      this.sendWorkspaceJson(response, 200, await readWorkspaceGitRange(root, page, selectedBase), headOnly, request);
      return;
    }
    if (api === "git-graph" || api === "commit-files") {
      if (api === "commit-files" && !commit) throw new WorkspaceError("请选择一个提交。");
      const data = api === "git-graph" ? await readWorkspaceGitGraph(root, page, branch) : await readWorkspaceCommitFiles(root, commit!);
      this.sendWorkspaceJson(response, 200, data, headOnly, request);
      return;
    }
    if (commit && api === "raw") {
      const type = contentTypeFor(path.extname(entry).toLowerCase());
      if (!type.startsWith("image/")) throw new WorkspaceError("仅支持预览提交中的图片。", 415);
      const { bytes: image } = await readWorkspaceCommitFile(root, entry, commit, MAX_PAGED_DIFF_BYTES);
      setSecurityHeaders(response);
      response.writeHead(200, { "Content-Type": type, "Content-Length": image.length, "Cache-Control": "no-store",
        "Content-Security-Policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:" });
      response.end(headOnly ? undefined : image);
      return;
    }
    let change: WorkspaceChange | undefined, gitError: string | undefined;
    if (api === "file" && !commit) {
      const relative = path.relative(root, resolveWorkspacePath(root, entry, true)).split(path.sep).join("/");
      const normalize = (value: string) => process.platform === "win32" ? value.toLowerCase() : value;
      try {
        const status = await this.workspaceFileEvents.gitStatus(root, selectedBase, false);
        change = status.changes.find(item => normalize(item.path) === normalize(relative));
      } catch (error) { gitError = error instanceof Error ? error.message : String(error); }
    }
    // Binary previews stream from disk. Avoid loading a large video or archive into a text comparison.
    let workingBinary = false;
    if ((api === "diff" || api === "file" && parsed.data.compare && change) && !commit && !workspaceCommitRange(baseline) && mode === "all") {
      const current = resolveWorkspacePath(root, entry, true);
      const stat = fs.statSync(current, { throwIfNoEntry: false });
      workingBinary = !!stat?.isFile() && classifyFileContent(current, stat.size).kind === "binary";
    }
    const markdownDiff = parsed.data.markdownDiff === "1";
    const removedMarkdown = change && isMarkdownFile(entry) && (change.index === "D" || change.worktree === "D");
    const compareFile = !workingBinary && api === "file" && parsed.data.compare && change &&
      (source || removedMarkdown || (isMarkdownFile(entry) ? markdownDiff : !HTML_EXTENSIONS.has(path.extname(entry).toLowerCase())));
    if ((api === "diff" && !workingBinary) || compareFile || (api === "file" && commit)) {
      try {
        if (baseline && (commit || mode !== "all")) throw new WorkspaceError("不能同时选择多个 Git 比较范围。");
        let previousPath = api === "file" && !commit ? change?.originalPath : original;
        if (baseline && api === "diff") {
          resolveWorkspacePath(root, entry, true);
          const { changes } = await this.workspaceFileEvents.gitStatus(root, selectedBase, false);
          const normalize = (value: string) => process.platform === "win32" ? value.replaceAll("\\", "/").toLowerCase() : value;
          previousPath = changes.find(change => normalize(change.path) === normalize(entry))?.originalPath;
        }
        const file = commit ? entry : resolveWorkspacePath(root, entry, true);
        const emptyNotice = commit || baseline ? (previousPath ? `路径变更 ${escapeHtml(previousPath)} → ${escapeHtml(entry)}，文件内容相同。`
          : commit ? "这个提交中的该文件没有文本差异。" : workspaceCommitRange(baseline) ? "两个提交中的该文件没有文本差异。" : "此文件与所选基线没有文本差异。") : undefined;
        const key = JSON.stringify([root,entry,previousPath,mode,commit,selectedBase]);
        const {diffRevision,diffTarget,diffRow,findColumn,findCase,findWord,findRegex} = parsed.data;
        const range = workspaceCommitRange(baseline);
        const revision = commit ?? range?.end;
        const snapshotDownload = () => {
          const target = new URL(url);
          target.searchParams.set("api", "diff");
          target.searchParams.set("source", "1");
          return renderDownload(target, "这个文件是二进制格式，无法显示文本 Diff。");
        };
        const renderedMarkdown = !source && !find && mode === "all" && isMarkdownFile(entry)
          && (markdownDiff || (parsed.data.diffStyle ?? api) === "file");
        if (renderedMarkdown && !markdownDiff && revision) {
          const snapshot = await readWorkspaceCommitFile(root, entry, revision, MAX_PAGED_DIFF_BYTES, { original: previousPath, start: range?.start });
          const classification = classifyContentSample(snapshot.bytes, true);
          if (classification.kind !== "text") {
            this.sendWorkspaceJson(response, 200, { html: snapshotDownload(), canViewFile: false }, headOnly, request);
            return;
          }
          const truncated = snapshot.bytes.length > MAX_TEXT_PREVIEW_BYTES;
          const text = decodeText(snapshot.bytes.subarray(0, MAX_TEXT_PREVIEW_BYTES), classification.encoding, !truncated);
          const notice = snapshot.commit === revision ? "" : '<div class="workspace-notice">此提交已删除该文件，正在预览删除前的版本。</div>';
          const html = notice + this.renderWorkspaceMarkdown(root, path.resolve(root, snapshot.entry), { text, truncated }, workspaceUrl,
            undefined, snapshot.commit);
          this.sendWorkspaceJson(response, 200, { html, canTogglePreview: true, canViewFile: false, original: previousPath }, headOnly, request);
          return;
        }
        const cached = !renderedMarkdown && this.recentDiff?.key === key && this.recentDiff.preview.revision === diffRevision ? this.recentDiff : undefined;
        let preview = cached?.preview, canViewFile = cached?.canViewFile, binary = false, html = "";
        if (!cached) {
          const versions = commit ? await readWorkspaceCommitVersions(root, entry, commit, original, MAX_PAGED_DIFF_BYTES)
            : await readWorkspaceFileVersions(root, entry, mode, previousPath, selectedBase, MAX_PAGED_DIFF_BYTES);
          canViewFile = versions.canViewFile;
          const before = classifyContentSample(versions.before, true), after = classifyContentSample(versions.after, true);
          binary = before.kind === "binary" || after.kind === "binary";
          if (before.kind === "binary" || after.kind === "binary") {
            if (api === "diff" && url.searchParams.get("download") === "1") {
              // Preserve the selected Git version, including files deleted from the working tree.
              const bytes = versions.afterExists ? versions.after : versions.before;
              setSecurityHeaders(response);
              response.writeHead(200, { "Content-Type":"application/octet-stream", "Content-Length":bytes.length,
                "Cache-Control":"no-store", "Content-Disposition":contentDisposition(path.basename(entry),true) });
              response.end(headOnly ? undefined : bytes);
              return;
            }
            html = snapshotDownload();
          } else {
            const previous = decodeText(versions.before, before.encoding, true), current = decodeText(versions.after, after.encoding, true);
            if (renderedMarkdown) {
              const deleted = !versions.afterExists && versions.beforeExists;
              const bytes = deleted ? versions.before : versions.after;
              const truncated = bytes.length > MAX_TEXT_PREVIEW_BYTES;
              const text = truncated ? decodeText(bytes.subarray(0, MAX_TEXT_PREVIEW_BYTES), deleted ? before.encoding : after.encoding, false)
                : deleted ? previous : current;
              const comparison = markdownDiff && !deleted ? await WorkspaceDiffPreview.create(root, previous, current) : undefined;
              const changes = comparison?.markdownChanges(text.split(/\r\n?|\n/u, 10_000).length, MAX_TEXT_PREVIEW_BYTES) ?? [];
              const signImage = !revision && this.workspaceAppBase && origin
                ? this.services.get(this.workspaceAppBase)?.workspaceImageSigner?.(request, origin) : undefined;
              const pathInTree = deleted ? previousPath ?? entry : entry;
              const rendered = this.renderWorkspaceMarkdown(root, path.resolve(root,pathInTree), { text, truncated }, workspaceUrl,
                signImage, deleted ? versions.beforeCommit : revision);
              let notice = "";
              if (deleted && !markdownDiff) notice = '<div class="workspace-notice">文件已删除，正在预览删除前的版本。</div>';
              else if (comparison && !changes.length) notice = '<div class="workspace-notice">' + (emptyNotice ?? "预览范围内没有内容差异。") + '</div>';
              this.sendWorkspaceJson(response, 200, { html: notice + rendered, change,
                ...(markdownDiff ? { markdownChanges: changes, markdownDeleted: deleted } : {}),
                canTogglePreview: true, canViewFile, original: previousPath }, headOnly, request);
              return;
            }
            if (needsDiffWindow(previous,current)) {
              preview = await WorkspaceDiffPreview.create(root,previous,current);
              this.recentDiff = {key,preview,canViewFile};
            } else html = renderWorkspaceDiff(await createWorkspaceDiff(root, previous, current), current, (value) => highlightTextLines(value, file), emptyNotice);
          }
        }
        if (preview && find) {
          const controller = new AbortController(), cancel = () => controller.abort();
          response.once("close",cancel);
          try {
            const results = await preview.find(find,page,controller.signal,{matchCase:findCase === "1",wholeWord:findWord === "1",regex:findRegex === "1"},diffTarget,findColumn);
            this.sendWorkspaceJson(response,200,results,headOnly,request);
          } finally { response.off("close",cancel); }
          return;
        }
        if (!compareFile || !binary) {
          const canTogglePreview = mode === "all" && !binary && (isMarkdownFile(file)
            || (!revision && canViewFile && HTML_EXTENSIONS.has(path.extname(file).toLowerCase())));
          const window = preview?.render(file,{...parsed.data,diffStyle:parsed.data.diffStyle ?? api,
            diffTarget:diffTarget ?? (url.searchParams.has("line") ? "L"+line : undefined),
            diffRow:diffRow ?? (api === "file" ? 1 : undefined)},emptyNotice);
          this.sendWorkspaceJson(response, 200, { html, ...window, change, canViewFile, canTogglePreview,
            ...((baseline || compareFile) ? { original: previousPath } : {}) }, headOnly, request);
          return;
        }
      } catch (error) {
        if (!compareFile) throw error;
        // A failed comparison must not prevent reading the paged source.
        gitError = error instanceof Error ? error.message : String(error);
      }
    }
    if (!workingBinary && api !== "file" && api !== "raw" && api !== "render-html" && api !== "find") throw new WorkspaceError("工作台接口不存在。", 404);
    const file = resolveWorkspacePath(root, entry);
    const stat = fs.statSync(file);
    if (!stat.isFile()) throw new WorkspaceError("这不是普通文件，未读取内容。");
    if (api === "raw" || api === "render-html") {
      this.serveRawFile(request, response, file, stat, api === "raw" && url.searchParams.get("download") === "1",
        api === "render-html" ? "workspace" : undefined);
      return;
    }
    const classification = classifyFileContent(file, stat.size);
    const revision = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    const fileRevision = classification.kind === "text" ? revision : undefined;
    if (api === "find") {
      if (!find) throw new WorkspaceError("请输入要查找的文字。");
      if (classification.kind !== "text") throw new WorkspaceError("当前文件没有可搜索的文本内容。", 415);
      if (headOnly) { this.sendWorkspaceJson(response, 200, {}, true); return; }
      const controller = new AbortController(), cancel = () => controller.abort();
      response.once("close", cancel);
      try {
        const { findColumn, findCase, findWord, findRegex } = parsed.data;
        const origin = page === 0 && findColumn !== undefined ? { line, column: findColumn } : undefined;
        const options = { matchCase: findCase === "1", wholeWord: findWord === "1", regex: findRegex === "1" };
        const results = await searchWorkspaceText(file, classification.encoding, find, page, controller.signal, origin, options);
        this.sendWorkspaceJson(response, 200, { ...results, fileRevision }, false);
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      } finally {
        response.off("close", cancel);
      }
      return;
    }
    const raw = new URL(workspaceUrl);
    raw.searchParams.set("api", "raw"); raw.searchParams.set("entry", entry);
    const extension = path.extname(file).toLowerCase();
    const type = binaryContentTypeFor(extension);
    const isHtml = HTML_EXTENSIONS.has(extension), isMarkdown = isMarkdownFile(file);
    const canTogglePreview = classification.kind === "text" && (isHtml || isMarkdown);
    let html: string;
    let sourceRange: WorkspaceSourceRange | undefined;
    if (classification.kind === "binary" && classification.archive) {
      const archiveUrl = new URL(raw);
      archiveUrl.searchParams.set("version", revision);
      html = renderArchive(archiveUrl, path.basename(file));
    } else if (type.startsWith("video/")) {
      const previewUrl = new URL(raw);
      previewUrl.searchParams.set("version", revision);
      html = '<div class="workspace-media workspace-video"><video controls playsinline preload="metadata" src="'
        + escapeAttribute(workspaceResourcePath(previewUrl)) + '" aria-label="' + escapeAttribute(path.basename(file)) + '"></video></div>';
    } else if (fileRevision && isHtml && source !== "1") {
      const renderUrl = new URL(raw);
      renderUrl.searchParams.set("api", "render-html");
      renderUrl.searchParams.set("version", fileRevision);
      html = renderHtmlPreviewFrame(workspaceResourcePath(renderUrl));
    } else if (classification.kind === "text" && isMarkdown && source !== "1") {
      // A shared project URL alone does not grant access to other directories.
      const signImage = this.workspaceAppBase && origin
        ? this.services.get(this.workspaceAppBase)?.workspaceImageSigner?.(request, origin) : undefined;
      const preview = readTextPreview(file, stat.size, classification.encoding);
      html = this.renderWorkspaceMarkdown(root, file, preview, workspaceUrl, signImage);
    } else if (classification.kind === "text") {
      const preview = await this.workspaceSourcePreview.read(file, stat, classification.encoding, line);
      sourceRange = preview.range;
      const notices = [preview.truncated ? "源码预览支持文件的前 16 MiB。" : "", preview.clipped ? "过长的单行只显示开头。" : ""].filter(Boolean);
      html = notices.map(notice => '<div class="workspace-notice">' + notice + '</div>').join("")
        + renderText(preview.text, file, preview.firstLine, sourceRange?.total);
    } else if (type.startsWith("image/")) {
      const previewUrl = new URL(raw);
      previewUrl.searchParams.set("version", revision);
      html = '<div class="workspace-media"><img src="' + escapeAttribute(workspaceResourcePath(previewUrl)) + '" alt="' + escapeAttribute(path.basename(file)) + '"></div>';
    } else if (type === "application/pdf") {
      html = '<object class="workspace-pdf" type="application/pdf" data="' + escapeAttribute(workspaceResourcePath(raw)) + '">' + renderDownload(raw, "浏览器无法预览该 PDF。") + '</object>';
    } else {
      html = renderDownload(raw, "当前不支持预览此文件。");
    }
    this.sendWorkspaceJson(response, 200, { html, rawUrl: raw.toString(), canTogglePreview, sourceRange, change, gitError, fileRevision }, headOnly, request);
  }

  private renderWorkspaceMarkdown(root: string, file: string, preview: { text: string; truncated: boolean }, workspaceUrl: string,
    signImage?: (file: string) => URL | undefined, commit?: string): string {
    const lines = preview.text.split(/\r\n?|\n/u);
    const value = lines.slice(0, 10_000).join("\n");
    const notice = preview.truncated || lines.length > 10_000 ? '<div class="workspace-notice">渲染预览最多处理前 2 MiB 或 10,000 行，可切换到源码继续查看。</div>' : "";
    const environment = {}, tokens = MARKDOWN_RENDERER.parse(value, environment), targets = new Map<string, string>();
    for (const token of tokens) {
      if (token.map && !token.hidden && token.tag && token.nesting >= 0) {
        token.attrSet("data-source-start", String(token.map[0] + 1));
        token.attrSet("data-source-end", String(token.map[1]));
      }
    }
    const localUrl = (target: string, image = false) => {
      const external = !within(root, target);
      if (external && !signImage) return;
      if (external && image) return signImage!(target);
      const entry = external ? target : path.relative(root, target).split(path.sep).join("/");
      if (commit) {
        if (entry.split("/").some(part => part.toLowerCase() === ".git")) return;
      } else if (!external) {
        try {
          const resolved = resolveWorkspacePath(root, entry);
          if (!fs.statSync(resolved).isFile()) return;
        } catch { return; }
      }
      const url = new URL(workspaceUrl); url.searchParams.set("api", "raw"); url.searchParams.set("entry", entry);
      if (commit) url.searchParams.set("commit", commit);
      if (image) url.searchParams.set("raw", "1");
      else targets.set(url.href, entry);
      return url;
    };
    const images = new Set<string>();
    rewriteMarkdownFileLinks(tokens, file, localUrl, target => {
      const url = localUrl(target, true);
      if (url) images.add(url.origin + url.pathname + url.search);
      return url;
    });
    const rewriteLinks = (items: typeof tokens): void => {
      for (const token of items) {
        const href = token.type === "link_open" ? token.attrGet("href") : null;
        if (typeof href === "string" && href) {
          const entry = targets.get(href.split("#")[0]!);
          if (entry !== undefined) {
            const url = new URL(href); url.searchParams.delete("api");
            token.attrSet("href", path.isAbsolute(entry) ? url.hash || "#" : workspaceResourcePath(url));
            token.attrSet("data-workspace-entry", entry);
            if (commit) token.attrSet("data-workspace-commit", commit);
          }
        }
        const src = token.type === "image" ? token.attrGet("src") : null;
        if (typeof src === "string" && images.has(src.split("#", 1)[0]!)) token.attrSet("src", workspaceResourcePath(new URL(src)));
        if (token.children) rewriteLinks(token.children);
      }
    };
    rewriteLinks(tokens);
    return notice + '<article class="markdown-body">' + MARKDOWN_RENDERER.renderer.render(tokens, MARKDOWN_RENDERER.options, environment) + '</article>';
  }

  private renderDirectoryViewer(directory: string, stat: fs.Stats, requestedPage: number): string {
    const entries = fs.readdirSync(directory, { withFileTypes: true })
      .flatMap((entry): DirectoryViewerEntry[] => {
        const entryPath = path.join(directory, entry.name);
        try {
          const entryStat = fs.statSync(entryPath);
          if (!entryStat.isDirectory() && !entryStat.isFile()) return [];
          return [{
            name: entry.name,
            path: entryPath,
            stat: entryStat,
            kind: directoryViewerEntryKind(entryPath, entryStat),
          }];
        } catch {
          return [];
        }
      })
      .sort((left, right) => Number(right.kind === "directory") - Number(left.kind === "directory")
        || left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: "base" }));
    const totalPages = Math.max(1, Math.ceil(entries.length / DIRECTORY_PAGE_SIZE));
    const page = Math.min(requestedPage, totalPages - 1);
    const visibleEntries = entries.slice(page * DIRECTORY_PAGE_SIZE, (page + 1) * DIRECTORY_PAGE_SIZE);
    const rows = visibleEntries.length > 0
      ? visibleEntries.map((entry) => renderDirectoryEntry(entry, this.createFileUrl(entry.path)!)).join("")
      : '<div class="empty-directory">这个目录是空的。</div>';
    const pagination = totalPages > 1
      ? renderDirectoryPagination(page, totalPages, (targetPage) => {
          const url = new URL(this.createFileUrl(directory)!);
          appendUrlQueryParameter(url, "page", String(targetPage));
          return url.toString();
        })
      : "";
    const title = path.basename(directory) || directory;
    return renderViewerPage({
      title,
      filePath: directory,
      metadata: [`${entries.length} 项`, stat.mtime.toLocaleString()],
      actions: [{ href: this.createWorkspaceUrl(directory)!, label: "打开项目工作台" }],
      content: `<div class="directory-list">${rows}</div>${pagination}`,
    });
  }

  private serveRawFile(
    request: IncomingMessage,
    response: ServerResponse,
    filePath: string,
    stat: fs.Stats,
    download: boolean,
    renderHtml?: "standalone" | "workspace",
  ): void {
    const extension = path.extname(filePath).toLowerCase();
    const classification = classifyFileContent(filePath, stat.size);
    if (renderHtml && (!HTML_EXTENSIONS.has(extension) || classification.kind !== "text")) {
      this.sendHtml(response, 400, errorPage("无法预览 HTML", "只有 HTML 文本文件支持此预览模式。"), request.method === "HEAD");
      return;
    }
    const contentType = classification.kind === "text"
      ? textContentTypeFor(extension, classification.encoding)
      : binaryContentTypeFor(extension);
    setSecurityHeaders(response);
    if (renderHtml) {
      // A response-level sandbox also isolates this document when opened outside the viewer iframe.
      response.setHeader("Content-Security-Policy", "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'");
    } else {
      // Raw HTML/SVG/XML must not gain the shared origin's storage or execution privileges.
      response.setHeader("Content-Security-Policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'");
    }
    if (renderHtml === "workspace" && classification.kind === "text") {
      serveWorkspaceHtml(request, response, filePath, classification.encoding);
      return;
    }
    this.streamFile(request, response, filePath, stat.size, contentType, path.basename(filePath), download);
  }

  private streamFile(request: IncomingMessage, response: ServerResponse, filePath: string, size: number,
    contentType: string, fileName: string, download: boolean): void {
    const range = parseRange(request.headers.range, size);
    response.setHeader("Accept-Ranges", "bytes");
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Content-Type", contentType);
    response.setHeader("Content-Disposition", contentDisposition(fileName, download));

    if (range === "invalid") {
      response.statusCode = 416;
      response.setHeader("Content-Range", `bytes */${size}`);
      response.end();
      return;
    }

    const start = range?.start ?? 0;
    const end = range?.end ?? Math.max(0, size - 1);
    const contentLength = size === 0 ? 0 : end - start + 1;
    response.statusCode = range ? 206 : 200;
    response.setHeader("Content-Length", contentLength);
    if (range) response.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
    if (request.method === "HEAD" || size === 0) {
      response.end();
      return;
    }

    const stream = fs.createReadStream(filePath, { start, end });
    response.once("close", () => stream.destroy());
    stream.on("error", (error) => response.destroy(error));
    stream.pipe(response);
  }

  private sendHtml(response: ServerResponse, status: number, html: string, headOnly = false, workspace = false): void {
    const body = Buffer.from(html, "utf8");
    setSecurityHeaders(response);
    // External frame redirects must not expose privileged viewer documents.
    response.setHeader("X-Frame-Options", "DENY");
    if (workspace) response.setHeader("Content-Security-Policy", "default-src 'none'; img-src 'self' data: blob:; media-src 'self' blob:; object-src 'self'; frame-src 'self' http: https:; script-src 'self'; connect-src 'self'; font-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    else response.setHeader("Content-Security-Policy", String(response.getHeader("Content-Security-Policy")).replace("frame-ancestors 'self'", "frame-ancestors 'none'"));
    response.statusCode = status;
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    if (workspace) { sendWorkspaceText(response, body, headOnly); return; }
    response.setHeader("Content-Length", body.length);
    response.end(headOnly ? undefined : body);
  }

  private sendJavascript(response: ServerResponse, headOnly: boolean, source = VIEWER_CLIENT_SCRIPT): void {
    const body = Buffer.from(source, "utf8");
    setSecurityHeaders(response);
    response.statusCode = 200;
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Content-Type", "text/javascript; charset=utf-8");
    response.setHeader("Content-Length", body.length);
    response.end(headOnly ? undefined : body);
  }
}

function renderViewerPage(input: {
  title: string;
  filePath: string;
  metadata: string[];
  actions: Array<{ href: string; label: string }>;
  content: string;
  gitDiff?: boolean;
  viewMode?: RenderedFileSnapshot["viewMode"];
  diagramScriptPath?: string;
  eventsUrl?: string;
  scriptPath?: string;
}): string {
  const metadata = renderMetadata(input.metadata);
  const actions = input.actions.length > 0
    ? `<nav class="actions">${input.actions.map((action) => `<a href="${escapeAttribute(action.href)}">${escapeHtml(action.label)}</a>`).join("")}</nav>`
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
  const liveAttributes = input.eventsUrl
    ? ` data-events-url="${escapeAttribute(input.eventsUrl)}"`
    : "";
  const clientScript = input.scriptPath
    ? `<script src="${escapeAttribute(input.scriptPath)}" defer></script>`
    : "";
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(input.title)} · Agent Bot</title>
  <style>${FILE_PREVIEW_CSS}${input.scriptPath ? previewCodeFontCss(input.scriptPath) : ""}${input.diagramScriptPath ? DIAGRAM_PREVIEW_CSS : ""}
    :root { --viewer-header-offset: 56px; color-scheme: light dark; font-family: Inter, "Segoe UI", system-ui, sans-serif; }
    * { box-sizing: border-box; }
    body { margin: 0; background: #f5f7fa; color: #1f2329; }
    header { position: sticky; top: 0; z-index: 2; padding: 7px 12px; background: rgba(255,255,255,.96); border-bottom: 1px solid #dfe3e8; }
    h1 { margin: 0; cursor: text; font: 600 13px/1.4 ui-monospace, SFMono-Regular, Consolas, monospace; overflow-wrap: anywhere; }
    .meta { display: flex; flex-wrap: wrap; gap: 6px 10px; align-items: center; min-height: 26px; margin-top: 3px; color: #646a73; font-size: 11px; }
    .metadata-values { display: contents; }
    .toolbar { margin-left: auto; display: flex; gap: 8px; align-items: center; }
    .actions { display: flex; gap: 8px; }
    .actions a { color: #1456f0; text-decoration: none; padding: 3px 7px; border: 1px solid #c9d0db; border-radius: 4px; background: #fff; }
    .diff-navigation { display: inline-flex; gap: 4px; }
    .diff-navigation button { display: grid; place-items: center; width: 28px; height: 28px; padding: 0; border: 1px solid #c9d0db; border-radius: 4px; background: transparent; color: inherit; cursor: pointer; }
    .diff-navigation button:disabled { opacity: .4; cursor: default; }
    .diff-navigation button:not(:disabled):hover { background: #f0f4ff; color: #1456f0; }
    .diff-navigation button:focus-visible { outline: 2px solid currentColor; outline-offset: 1px; }
    .diff-navigation svg { width: 16px; height: 16px; }
    .view-switch { display: inline-flex; padding: 2px; border: 1px solid #c9d0db; border-radius: 5px; background: #f2f3f5; }
    .view-switch[hidden] { display: none; }
    .view-switch button { min-width: 46px; padding: 2px 8px; border: 0; border-radius: 3px; background: transparent; color: #646a73; cursor: pointer; font: inherit; }
    .view-switch button.is-active { background: #fff; color: #1456f0; box-shadow: 0 1px 3px rgba(31,35,41,.16); }
    main { padding: 0; }
    .notice, .unsupported { margin: 8px; padding: 10px 12px; border: 1px solid #f3cf8f; background: #fff7e6; border-radius: 5px; }
    .code { margin: 0; padding: 6px 0; overflow: auto; border: 0; border-radius: 0; background: #fff; color: #1f2329; font-size: var(--preview-code-size); line-height: var(--preview-code-row); tab-size: 2; }
    .code, .code code, .code .line, .code .line * { font-family: var(--preview-code-font); font-variant-ligatures: none; }
    .line { display: block; min-height: 1lh; padding-right: 16px; scroll-margin-top: var(--viewer-header-offset); }
    .code :is(.line-number, .diff-number) { font-size: calc(1em - 1px); font-variant-numeric: tabular-nums; }
    .line:target, .line.is-target-line { background: #fff1b8; box-shadow: inset 4px 0 #e6a700; }
    .line-number { display: inline-block; box-sizing: content-box; width: var(--line-number-width, 2ch); margin-right: 8px; padding: 0 6px; text-align: right; color: #8f959e; border-right: 1px solid #eceff3; text-decoration: none; user-select: none; }
    .hljs-comment, .hljs-quote { color: #6a737d; font-style: italic; }
    .hljs-keyword, .hljs-selector-tag, .hljs-literal, .hljs-section, .hljs-link { color: #a626a4; }
    .hljs-string, .hljs-regexp, .hljs-title, .hljs-name, .hljs-type, .hljs-attribute, .hljs-symbol, .hljs-bullet, .hljs-addition, .hljs-variable, .hljs-template-tag, .hljs-template-variable { color: #087f5b; }
    .hljs-number, .hljs-meta, .hljs-built_in, .hljs-builtin-name, .hljs-params { color: #986801; }
    .hljs-title.function_, .hljs-title.class_ { color: #005cc5; }
    .hljs-deletion { color: #b31d28; background: #ffeef0; }
    .hljs-addition { background: #e6ffed; }
    .hljs-emphasis { font-style: italic; }
    .hljs-strong { font-weight: 700; }
    body[data-view-mode="rendered"] [data-view-panel="code"], body[data-view-mode="code"] [data-view-panel="rendered"] { display: none; }
    .markdown-body { max-width: 980px; margin: 0 auto; padding: 20px 28px 48px; background: #fff; font-size: 15px; line-height: 1.72; overflow-wrap: anywhere; }
    .markdown-body > :first-child { margin-top: 0; }
    .markdown-body > :last-child { margin-bottom: 0; }
    .markdown-body h1, .markdown-body h2, .markdown-body h3, .markdown-body h4, .markdown-body h5, .markdown-body h6 { margin: 1.45em 0 .6em; line-height: 1.28; }
    .markdown-body h1 { padding-bottom: .35em; border-bottom: 1px solid #dfe3e8; font-size: 2em; }
    .markdown-body h2 { padding-bottom: .3em; border-bottom: 1px solid #eceff3; font-size: 1.5em; }
    .markdown-body h3 { font-size: 1.25em; }
    .markdown-body p, .markdown-body ul, .markdown-body ol, .markdown-body blockquote, .markdown-body table, .markdown-body pre { margin: 0 0 1em; }
    .markdown-body ul, .markdown-body ol { padding-left: 1.8em; }
    .markdown-body li + li { margin-top: .28em; }
    .markdown-body blockquote { margin-left: 0; padding: .15em 1em; border-left: 4px solid #c9d0db; color: #646a73; }
    .markdown-body a { color: #1456f0; text-decoration: none; }
    .markdown-body a:hover { text-decoration: underline; }
    .markdown-body code { padding: .14em .35em; border-radius: 4px; background: #f2f3f5; font-family: var(--preview-code-font); font-size: .9em; }
    .markdown-body .markdown-code-block { margin: 0 0 1em; padding: 14px 16px; overflow: auto; border-radius: 6px; background: #f6f8fa; line-height: 1.55; }
    .markdown-body .markdown-code-block code { padding: 0; background: transparent; font-size: var(--preview-code-size); line-height: var(--preview-code-row); }
    .markdown-body .diagram-source { padding: 14px 16px; }
    .markdown-body .diagram-source code { padding: 0; background: transparent; font-size: var(--preview-code-size); line-height: var(--preview-code-row); }
    .markdown-table-scroll { max-width: 100%; margin: 0 0 1em; overflow-x: auto; }
    .markdown-table-scroll:focus-visible { outline: 2px solid #1456f0; outline-offset: 2px; }
    .markdown-body table { width: max-content; margin: 0; border-collapse: collapse; white-space: nowrap; overflow-wrap: normal; word-break: normal; }
    .markdown-body th, .markdown-body td { padding: 7px 12px; border: 1px solid #dfe3e8; text-align: left; }
    .markdown-body th { background: #f5f7fa; }
    .markdown-body img { max-width: 100%; height: auto; }
    .markdown-body hr { height: 1px; margin: 1.5em 0; border: 0; background: #dfe3e8; }
    ${CSV_PREVIEW_CSS}
    ${GIT_DIFF_PREVIEW_CSS}
    .media { display: grid; place-items: center; min-height: 220px; }
    .media img, .media video { max-width: 100%; max-height: calc(100vh - 70px); }
    .media audio { width: min(720px, 100%); }
    .document { width: 100%; height: calc(100vh - 70px); border: 0; border-radius: 0; background: #fff; }
    .html-preview { display: block; width: 100%; height: calc(100dvh - var(--viewer-header-offset)); min-height: 240px; border: 0; background: #fff; color-scheme: normal; }
    .directory-list { overflow: hidden; border: 0; border-radius: 0; background: #fff; }
    .directory-entry { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; gap: 18px; align-items: center; min-height: 44px; padding: 8px 14px; color: inherit; text-decoration: none; border-bottom: 1px solid #eceff3; }
    .directory-entry:last-child { border-bottom: 0; }
    .directory-entry:hover { background: #f0f4ff; }
    .entry-name { min-width: 0; overflow-wrap: anywhere; }
    .entry-kind, .entry-detail { color: #8f959e; font-size: 12px; white-space: nowrap; }
    .empty-directory { padding: 36px 18px; color: #8f959e; text-align: center; }
    .pagination { display: flex; justify-content: center; align-items: center; gap: 14px; margin-top: 16px; color: #646a73; font-size: 13px; }
    .pagination a { color: #1456f0; text-decoration: none; }
    @media (max-width: 640px) {
      .directory-entry { grid-template-columns: minmax(0, 1fr) auto; gap: 8px 12px; }
      .entry-detail { grid-column: 1 / -1; padding-left: 28px; }
    }
    @media (prefers-color-scheme: dark) {
      body { background: #17181a; color: #e5e6eb; }
      header { background: rgba(32,33,36,.96); border-color: #3a3b3d; }
      .meta, .pagination { color: #a6a9ad; }
      .actions a, .pagination a { color: #8ab4ff; }
      .actions a { border-color: #55585c; background: #292a2d; }
      .diff-navigation button { border-color: #55585c; }
      .diff-navigation button:not(:disabled):hover { background: #292f3d; color: #8ab4ff; }
      .view-switch { border-color: #55585c; background: #292a2d; }
      .view-switch button { color: #a6a9ad; }
      .view-switch button.is-active { background: #3a3b3d; color: #8ab4ff; box-shadow: none; }
      .code, .directory-list { background: #202124; color: #e8eaed; border-color: #3a3b3d; }
      .markdown-body { background: #202124; color: #e8eaed; }
      .markdown-body .diagram { --border: #55585c; }
      .markdown-body h1, .markdown-body h2 { border-color: #3a3b3d; }
      .markdown-body blockquote { color: #a6a9ad; border-color: #55585c; }
      .markdown-body a { color: #8ab4ff; }
      .markdown-body code { background: #303134; }
      .markdown-body .markdown-code-block { background: #282a2d; }
      .markdown-body th, .markdown-body td { border-color: #55585c; }
      .markdown-body th { background: #292a2d; }
      .markdown-body hr { background: #3a3b3d; }
      .directory-entry { border-color: #3a3b3d; }
      .directory-entry:hover { background: #292f3d; }
      .line-number { color: #8b9098; border-color: #3a3b3d; }
      .line:target, .line.is-target-line { background: #594c20; box-shadow: inset 4px 0 #d29922; }
      .hljs-comment, .hljs-quote { color: #8b949e; }
      .hljs-keyword, .hljs-selector-tag, .hljs-literal, .hljs-section, .hljs-link { color: #ff7b72; }
      .hljs-string, .hljs-regexp, .hljs-title, .hljs-name, .hljs-type, .hljs-attribute, .hljs-symbol, .hljs-bullet, .hljs-addition, .hljs-variable, .hljs-template-tag, .hljs-template-variable { color: #a5d6ff; }
      .hljs-number, .hljs-meta, .hljs-built_in, .hljs-builtin-name, .hljs-params { color: #d2a8ff; }
      .hljs-title.function_, .hljs-title.class_ { color: #d2a8ff; }
      .hljs-deletion { color: #ffdcd7; background: #67060c; }
      .hljs-addition { color: #aff5b4; background: #033a16; }
      .notice, .unsupported { color: #f5d58a; background: #3b321c; border-color: #705b28; }
    }
    ${MARKDOWN_SOURCE_SYNTAX_CSS}
  </style>
</head>
<body${input.viewMode ? ' data-view-mode="rendered"' : ""}${liveAttributes}${input.diagramScriptPath ? ` data-diagram-script="${escapeAttribute(input.diagramScriptPath)}"` : ""}>
  <header id="viewer-header">
    <h1 id="viewer-title" data-file-path="${escapeAttribute(input.filePath)}">${escapeHtml(input.filePath)}</h1>
    <div class="meta"><span class="metadata-values" id="viewer-metadata">${metadata}</span>${toolbar}</div>
  </header>
  <main id="viewer-content">${input.content}</main>
  ${clientScript}
</body>
</html>`;
}

function renderMetadata(metadata: string[]): string {
  return metadata.map((item) => `<span>${escapeHtml(item)}</span>`).join("");
}

function directoryViewerEntryKind(filePath: string, stat: fs.Stats): DirectoryViewerEntryKind {
  if (stat.isDirectory()) return "directory";
  if (classifyFileContent(filePath, stat.size).kind === "text") return "text";
  const contentType = binaryContentTypeFor(path.extname(filePath).toLowerCase());
  if (contentType.startsWith("image/")) return "image";
  if (contentType === "application/pdf") return "pdf";
  if (contentType.startsWith("audio/") || contentType.startsWith("video/")) return "media";
  return "binary";
}

function renderDirectoryEntry(entry: DirectoryViewerEntry, viewerUrl: string): string {
  const labels: Record<DirectoryViewerEntryKind, { icon: string; label: string }> = {
    directory: { icon: "📁", label: "目录" },
    text: { icon: "📄", label: "文本" },
    image: { icon: "🖼️", label: "图片" },
    pdf: { icon: "📕", label: "PDF" },
    media: { icon: "🎞️", label: "媒体" },
    binary: { icon: "📦", label: "二进制" },
  };
  const display = labels[entry.kind];
  const detail = entry.kind === "directory"
    ? entry.stat.mtime.toLocaleString()
    : `${formatFileSize(entry.stat.size)} · ${entry.stat.mtime.toLocaleString()}`;
  return `<a class="directory-entry" href="${escapeAttribute(viewerUrl)}"><span class="entry-name">${display.icon} ${escapeHtml(entry.name)}</span><span class="entry-kind">${display.label}</span><span class="entry-detail">${escapeHtml(detail)}</span></a>`;
}

function renderDirectoryPagination(
  page: number,
  totalPages: number,
  pageUrl: (page: number) => string,
): string {
  const previous = page > 0
    ? `<a href="${escapeAttribute(pageUrl(page - 1))}">上一页</a>`
    : "";
  const next = page + 1 < totalPages
    ? `<a href="${escapeAttribute(pageUrl(page + 1))}">下一页</a>`
    : "";
  return `<nav class="pagination">${previous}<span>第 ${page + 1}/${totalPages} 页</span>${next}</nav>`;
}

function readOrCreateSecret(filePath: string): Buffer {
  try {
    const existing = fs.readFileSync(filePath, "utf8").trim();
    if (/^[a-f0-9]{64}$/u.test(existing)) return Buffer.from(existing, "hex");
    throw new Error(`Invalid local file viewer secret: ${filePath}`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  const secret = randomBytes(32);
  try {
    fs.writeFileSync(filePath, `${secret.toString("hex")}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 });
    return secret;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const existing = fs.readFileSync(filePath, "utf8").trim();
    if (!/^[a-f0-9]{64}$/u.test(existing)) throw new Error(`Invalid local file viewer secret: ${filePath}`);
    return Buffer.from(existing, "hex");
  }
}

function readPersistedPort(filePath: string): number | undefined {
  try {
    const port = Number.parseInt(fs.readFileSync(filePath, "utf8").trim(), 10);
    return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : undefined;
  } catch {
    return undefined;
  }
}

function normalizeAbsolutePath(filePath: string): string | undefined {
  const normalized = /^\/[a-z]:[\\/]/iu.test(filePath) ? filePath.slice(1) : filePath;
  if (!path.isAbsolute(normalized)) return undefined;
  return path.resolve(normalized);
}

function encodeReadableQueryPath(filePath: string): string {
  return encodeURIComponent(filePath.replaceAll("\\", "/"))
    .replaceAll("%3A", ":")
    .replaceAll("%2F", "/");
}

function appendUrlQueryParameter(url: URL, name: string, value: string): void {
  const parameter = `${encodeURIComponent(name)}=${encodeURIComponent(value)}`;
  url.search = url.search ? `${url.search}&${parameter}` : `?${parameter}`;
}

function normalizePublicBaseUrl(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Local file viewer publicBaseUrl must use http or https.");
  }
  url.search = "";
  url.hash = "";
  url.pathname = url.pathname.replace(/\/+$/u, "") || "/";
  return url.toString().replace(/\/$/u, "");
}

function normalizeBasePath(value: string): string {
  const pathName = value.replace(/\/+$/u, "");
  return pathName === "/" ? "" : pathName;
}

function routeWithinBasePath(pathName: string, basePath: string): string {
  if (!basePath) return pathName;
  if (!pathName.startsWith(`${basePath}/`)) return "";
  return pathName.slice(basePath.length);
}

function urlHost(host: string): string {
  if (host === "0.0.0.0") return "127.0.0.1";
  if (host === "::") return "[::1]";
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}

function isWildcardHost(host: string): boolean {
  return host === "0.0.0.0" || host === "::";
}

function parseLineReference(reference: string | undefined): number | undefined {
  if (!reference) return undefined;
  const match = /^:(\d+)(?::\d+)?$/u.exec(reference);
  if (!match?.[1]) return undefined;
  const line = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(line) && line > 0 ? line : undefined;
}

function parseDirectoryPage(value: string | null): number {
  if (!value || !/^\d+$/u.test(value)) return 0;
  const page = Number.parseInt(value, 10);
  return Number.isSafeInteger(page) && page >= 0 ? page : 0;
}

async function readGitDiffPreview(filePath: string): Promise<string | undefined> {
  try {
    const before = fs.statSync(filePath, { throwIfNoEntry: false });
    let text = "";
    if (before) {
      if (!before.isFile() || before.size > MAX_TEXT_PREVIEW_BYTES) return undefined;
      const classification = classifyFileContent(filePath, before.size);
      if (classification.kind !== "text") return undefined;
      const preview = readTextPreview(filePath, before.size, classification.encoding);
      if (preview.truncated) return undefined;
      text = preview.text;
    }
    const diff = await readGitFileDiff(filePath);
    let content = diff ? renderGitFileDiff(diff, text, (value) => highlightTextLines(value, filePath)) : undefined;
    if (!content && !fs.lstatSync(filePath, { throwIfNoEntry: false })?.isSymbolicLink()) {
      let directory = path.dirname(filePath);
      while (!fs.existsSync(directory)) {
        const parent = path.dirname(directory); if (parent === directory) return undefined; directory = parent;
      }
      const root = fs.realpathSync(directory), entry = path.relative(directory, filePath).split(path.sep).join("/");
      const versions = await readWorkspaceFileVersions(root, entry, "all");
      if (!versions.beforeExists) return undefined;
      const previous = classifyContentSample(versions.before, true), current = classifyContentSample(versions.after, true);
      if (previous.kind !== "text" || current.kind !== "text") return undefined;
      const previousText = decodeText(versions.before, previous.encoding, true), currentText = decodeText(versions.after, current.encoding, true);
      const patch = await createWorkspaceDiff(root, previousText, currentText);
      if (!patch) return undefined;
      content = renderGitFileDiff(patch, currentText, (value) => highlightTextLines(value, filePath));
    }
    const after = fs.statSync(filePath, { throwIfNoEntry: false });
    if (before?.size !== after?.size || before?.mtimeMs !== after?.mtimeMs || before?.ctimeMs !== after?.ctimeMs
      || before?.ino !== after?.ino || before?.dev !== after?.dev) return undefined;
    return content;
  } catch {
    return undefined;
  }
}

function readTextPreview(
  filePath: string,
  size: number,
  encoding: TextEncoding,
): { text: string; truncated: boolean } {
  const length = Math.min(size, MAX_TEXT_PREVIEW_BYTES);
  const buffer = Buffer.alloc(length);
  const descriptor = fs.openSync(filePath, "r");
  try {
    const bytesRead = fs.readSync(descriptor, buffer, 0, length, 0);
    const truncated = size > bytesRead;
    return {
      text: decodeText(buffer.subarray(0, bytesRead), encoding, !truncated),
      truncated,
    };
  } finally {
    fs.closeSync(descriptor);
  }
}

export function classifyFileContent(filePath: string, size = fs.statSync(filePath).size): FileContentClassification {
  const ext = path.extname(filePath).toLowerCase();
  if (ZIP_EXTENSIONS.includes(ext)) return { kind: "binary", archive: true };
  if (VIDEO_CONTENT_TYPES.has(ext)) return { kind: "binary" };
  const length = Math.min(size, MAX_CONTENT_SAMPLE_BYTES);
  if (length === 0) return { kind: "text", encoding: "utf-8" };

  const sample = Buffer.alloc(length);
  const descriptor = fs.openSync(filePath, "r");
  try {
    const bytesRead = fs.readSync(descriptor, sample, 0, length, 0);
    return classifyContentSample(sample.subarray(0, bytesRead), bytesRead >= size);
  } finally {
    fs.closeSync(descriptor);
  }
}

function classifyContentSample(sample: Buffer, complete: boolean): FileContentClassification {
  if (sample.length === 0) return { kind: "text", encoding: "utf-8" };
  if (hasZipSignature(sample)) return { kind: "binary", archive: true };

  if (sample.length >= 4 && (
    sample.subarray(0, 4).equals(Buffer.from([0xff, 0xfe, 0x00, 0x00]))
    || sample.subarray(0, 4).equals(Buffer.from([0x00, 0x00, 0xfe, 0xff]))
  )) {
    return { kind: "binary" };
  }

  const bomEncoding = sample[0] === 0xff && sample[1] === 0xfe
    ? "utf-16le"
    : sample[0] === 0xfe && sample[1] === 0xff
      ? "utf-16be"
      : undefined;
  if (bomEncoding) {
    return isTextForEncoding(sample, bomEncoding, complete)
      ? { kind: "text", encoding: bomEncoding }
      : { kind: "binary" };
  }

  if (sample.includes(0)) return { kind: "binary" };

  for (const encoding of ["utf-8", "gb18030"] as const) {
    if (isTextForEncoding(sample, encoding, complete)) return { kind: "text", encoding };
  }
  return { kind: "binary" };
}

function isTextForEncoding(sample: Buffer, encoding: TextEncoding, complete: boolean): boolean {
  try {
    return hasTextLikeCharacters(decodeText(sample, encoding, complete, true));
  } catch {
    return false;
  }
}

function decodeText(
  value: Buffer,
  encoding: TextEncoding,
  complete: boolean,
  fatal = false,
): string {
  const decoder = new TextDecoder(encoding, { fatal });
  return decoder.decode(value, { stream: !complete });
}

function hasTextLikeCharacters(value: string): boolean {
  let controls = 0;
  let characters = 0;
  for (const character of value) {
    const codePoint = character.codePointAt(0)!;
    characters += 1;
    if ((codePoint < 0x20 && ![0x08, 0x09, 0x0a, 0x0c, 0x0d, 0x1b].includes(codePoint))
      || (codePoint >= 0x7f && codePoint <= 0x9f)) {
      controls += 1;
    }
  }
  return controls <= 2 || controls / Math.max(1, characters) <= 0.02;
}

function renderText(value: string, filePath: string, firstLine = 1, total?: number): string {
  const language = syntaxLanguageFor(filePath), lines = highlightTextLines(value, filePath);
  const languageClass = language ? ` class="language-${escapeAttribute(language)}"` : "";
  const numberWidth = Math.max(2, String(total ?? lines.length).length);
  return `<pre class="code hljs" style="--line-number-width:${numberWidth}ch"><code${languageClass}>${lines.map((line, index) => {
    const lineNumber = firstLine + index;
    return `<span class="line" id="L${lineNumber}"><a class="line-number" href="#L${lineNumber}">${lineNumber}</a><span class="line-text">${line}</span></span>`;
  }).join("")}</code></pre>`;
}

function renderMarkdownDocument(value: string, filePath: string, createPreviewUrl: (filePath: string) => URL): string {
  const environment = {};
  const tokens = MARKDOWN_RENDERER.parse(value, environment);
  rewriteMarkdownFileLinks(tokens, filePath, createPreviewUrl);
  const rendered = MARKDOWN_RENDERER.renderer.render(tokens, MARKDOWN_RENDERER.options, environment);
  return `<article class="markdown-body" data-view-panel="rendered">${rendered}</article><section data-view-panel="code">${renderText(value, filePath)}</section>`;
}

function isMarkdownFile(filePath: string): boolean {
  return MARKDOWN_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

export function isWorkspaceChatImagePath(file: string): boolean {
  return contentTypeFor(path.extname(file).toLowerCase()).startsWith("image/");
}

function contentTypeFor(extension: string): string {
  const known: Record<string, string> = {
    ".aac": "audio/aac", ".bmp": "image/bmp", ".css": "text/css; charset=utf-8",
    ".csv": "text/csv; charset=utf-8", ".gif": "image/gif", ".htm": "text/html; charset=utf-8",
    ".html": "text/html; charset=utf-8", ".ico": "image/x-icon", ".jpeg": "image/jpeg", ".jpg": "image/jpeg",
    ".js": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8", ".m4a": "audio/mp4",
    ".md": "text/markdown; charset=utf-8", ".mp3": "audio/mpeg",
    ".oga": "audio/ogg", ".ogg": "audio/ogg", ".pdf": "application/pdf",
    ".png": "image/png", ".svg": "image/svg+xml", ".tif": "image/tiff", ".tiff": "image/tiff",
    ".ts": "text/plain; charset=utf-8", ".txt": "text/plain; charset=utf-8", ".wav": "audio/wav",
    ".webp": "image/webp", ".xml": "application/xml; charset=utf-8",
    ".yaml": "text/yaml; charset=utf-8", ".yml": "text/yaml; charset=utf-8",
  };
  return VIDEO_CONTENT_TYPES.get(extension) ?? known[extension] ?? "application/octet-stream";
}

function binaryContentTypeFor(extension: string): string {
  const contentType = contentTypeFor(extension);
  return isTextContentType(contentType) ? "application/octet-stream" : contentType;
}

function textContentTypeFor(extension: string, encoding: TextEncoding): string {
  const contentType = contentTypeFor(extension);
  if (!isTextContentType(contentType)) return `text/plain; charset=${encoding}`;
  return contentType.replace(/;\s*charset=[^;]+/iu, `; charset=${encoding}`);
}

function isTextContentType(contentType: string): boolean {
  return contentType.startsWith("text/")
    || contentType.includes("json")
    || contentType.includes("xml")
    || contentType.includes("yaml")
    || contentType === "image/svg+xml";
}

function parseRange(value: string | undefined, size: number): { start: number; end: number } | "invalid" | undefined {
  if (!value) return undefined;
  const match = /^bytes=(\d*)-(\d*)$/u.exec(value.trim());
  if (!match) return "invalid";
  const startText = match[1] ?? "";
  const endText = match[2] ?? "";
  if (!startText && !endText) return "invalid";

  let start: number;
  let end: number;
  if (!startText) {
    const suffix = Number.parseInt(endText, 10);
    if (!Number.isSafeInteger(suffix) || suffix <= 0 || size === 0) return "invalid";
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number.parseInt(startText, 10);
    end = endText ? Number.parseInt(endText, 10) : size - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || start >= size) {
      return "invalid";
    }
    end = Math.min(end, size - 1);
  }
  return { start, end };
}

function formatFileSize(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KiB`;
  if (size < 1024 * 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)} MiB`;
  return `${(size / 1024 / 1024 / 1024).toFixed(1)} GiB`;
}

function writeServerSentEvent(response: ServerResponse, event: string, data: string): void {
  if (response.destroyed || response.writableEnded) return;
  response.write(`event: ${event}\n`);
  for (const line of data.split(/\r?\n/u)) response.write(`data: ${line}\n`);
  response.write("\n");
}

const workspaceAssets = new Map<string, [Buffer, string]>([
  ["/assets/" + WORKSPACE_ICON_NAME, [WORKSPACE_ICON, "image/x-icon"]],
  ["/assets/" + WORKSPACE_LOGO_NAME, [WORKSPACE_LOGO, "image/png"]],
  ["/assets/" + PREVIEW_CODE_FONT_NAME, [PREVIEW_CODE_FONT, "font/woff2"]],
]);

function setSecurityHeaders(response: ServerResponse): void {
  response.setHeader("Content-Security-Policy", "default-src 'none'; img-src 'self' data: blob:; media-src 'self'; object-src 'self'; frame-src 'self'; script-src 'self'; connect-src 'self'; font-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'");
  response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("X-Frame-Options", "SAMEORIGIN");
}

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function escapeAttribute(value: string): string {
  return escapeHtml(value);
}

function contentDisposition(name: string, download: boolean): string {
  const encoded = encodeURIComponent(name).replace(/['()*]/gu, char => "%" + char.charCodeAt(0).toString(16));
  return `${download ? "attachment" : "inline"}; filename*=UTF-8''${encoded}`;
}

function renderArchive(url: URL, name: string): string {
  return `<div class="file-archive" data-archive-url="${escapeAttribute(workspaceResourcePath(url))}" data-name="${escapeAttribute(name)}">正在读取压缩包目录…</div>`;
}

function renderDownload(url: URL, reason: string): string {
  const download = new URL(url);
  appendUrlQueryParameter(download, "download", "1");
  return `<div class="file-unavailable" role="status"><span>${escapeHtml(reason)}</span><a class="file-download" href="${escapeAttribute(workspaceResourcePath(download))}" download>下载文件</a></div>`;
}

// Embedded resources must use the same browser-facing origin as the Workspace shell.
function workspaceResourcePath(url: URL): string {
  return url.pathname.replace(/^\/{2,}/u, "/") + url.search + url.hash;
}

function renderHtmlPreviewFrame(src: string): string {
  return `<iframe class="html-preview" data-view-panel="rendered" title="HTML 预览" sandbox="allow-scripts" referrerpolicy="no-referrer" src="${escapeAttribute(src)}"></iframe>`;
}

function normalizeTurnId(value: string): string | undefined {
  const normalized = value.trim();
  return normalized && normalized.length <= 256 && !normalized.includes("\0")
    ? normalized
    : undefined;
}

function errorPage(title: string, message: string): string {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)} · Agent Bot</title><style>body{font-family:system-ui,sans-serif;max-width:720px;margin:12vh auto;padding:0 24px;color:#1f2329}h1{font-size:24px}p{color:#646a73}</style></head><body><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></body></html>`;
}

function listen(server: http.Server, host: string, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen({ host, port });
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
    server.closeAllConnections();
  });
}

function isAddressInUse(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "EADDRINUSE";
}
