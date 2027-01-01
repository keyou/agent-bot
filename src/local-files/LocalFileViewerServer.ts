import { turnPreviewDocument, selectTurnPreviewDetail } from "./TurnPreviewDocument.js";
import { isBrowserPortAllowed } from "../utils/browserPort.js";
import { renderWebBootstrap } from "./WebBootstrap.js";
import { workspaceManifest } from "./WorkspaceManifest.js";
import { allowsRemoteWorkspaceClients, directWorkspaceOrigin, isDirectWorkspaceRequest, isLoopbackHost } from "./WorkspaceOrigin.js";
import { IpAllowList, defaultAllowFrom } from "../utils/IpAllowList.js";
import { TurnPreviewProjection, type TurnPreviewJournal } from "../state/TurnPreviewJournal.js";
import type { WorkspaceDocument, MarkdownDocument, MediaDocument, ViewerDocument, DirectoryDocument } from "../protocol/WorkspaceContent.js";
import { RemoteRequestRegistry, remoteWorkspacePrincipal } from "../connection/RemoteRequestRegistry.js";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import path from "node:path";
import { z } from "zod";
import MarkdownIt from "markdown-it";
import { detectProjectlessWorkspace } from "../codex/ProjectlessWorkspace.js";
import { csvSourcePreview } from "./CsvPreview.js";
import { readGitFileDiff } from "./GitDiffPreview.js";
import { readWorkspaceAsset, renderWorkspacePage, WORKSPACE_CANVAS_FRAME, WORKSPACE_ICON, WORKSPACE_ICON_NAME, WORKSPACE_INSTANCE, WORKSPACE_INSTANCE_HEADER, WORKSPACE_LOGO, WORKSPACE_LOGO_NAME, WORKSPACE_REVISION, WORKSPACE_REVISION_HEADER, WORKSPACE_SCRIPT } from "./WorkspacePage.js";
import { PREVIEW_CODE_FONT, PREVIEW_CODE_FONT_NAME, previewCodeFontCss } from "./PreviewCodeFont.js";
import { WorkspaceFileEvents } from "./WorkspaceFileEvents.js";
import { serveWorkspaceHtml } from "./WorkspaceHtmlPreview.js";
import { HtmlAssets } from "./HtmlAssets.js";
import { WorkspaceSourcePreview, type WorkspaceSourceRange } from "./WorkspaceSourcePreview.js";
import { VIDEO_CONTENT_TYPES, ZIP_EXTENSIONS, hasZipSignature } from "./FilePreview.js";
import { imageContentTypes, isWorkspaceChatImagePath } from "./WorkspaceToolImages.js";
export { isWorkspaceChatImagePath } from "./WorkspaceToolImages.js";
import { MAX_PAGED_DIFF_BYTES } from "./WorkspaceFiles.js";
import { sendWorkspaceText } from "./WorkspaceTransfer.js";
import { WorkspaceDiffPreview, needsDiffWindow } from "./WorkspaceDiffPreview.js";
import { searchWorkspaceText } from "./WorkspaceTextSearch.js";
import { projectSearchSchema, WorkspaceProjectSearch, type PathResults } from "./WorkspaceProjectSearch.js";
import { WORKSPACE_FIND_WORKER_SCRIPT } from "./WorkspaceFindPattern.js";
import { readWebPageTitle } from "./WebPageTitle.js";
import { WORKSPACE_COMMIT_ID, WORKSPACE_INDEX_BASELINE, workspaceCommitRange, WorkspaceError, readWorkspaceAddress, readWorkspaceEntries, readWorkspaceChanges,
  readWorkspaceFileVersions, readWorkspaceGitGraph, readWorkspaceGitRange, readWorkspaceCommitFile, readWorkspaceCommitFiles, readWorkspaceCommitVersions,
  createWorkspaceDiff, resolveWorkspacePath, within, type WorkspaceChange } from "./WorkspaceFiles.js";
import { isFileUrl, rewriteMarkdownFileLinks } from "./MarkdownFileLinks.js";
import { isMarkdownFile, MarkdownPreview, type MarkdownSlice } from "./MarkdownPreview.js";
import {
  selectPreferredNetworkAddress,
  type NetworkConnectionKind,
  type PreferredNetworkAddress,
} from "./NetworkAddressSelector.js";
import {
  isTurnPreviewState,
  detectTurnPreviewLanguage,
  renderTurnPreviewPage,
  TURN_PREVIEW_CLIENT_SCRIPT,
} from "./TurnPreviewPage.js";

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
  htmlAsset: z.string().min(1).max(8192).optional(),
  htmlKind: z.enum(["image", "media"]).optional(),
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
const HTML_EXTENSIONS = new Set([".html", ".htm"]);
const MARKDOWN_RENDERER = new MarkdownIt({ breaks: false, html: false, linkify: true });
const validateMarkdownLink = MARKDOWN_RENDERER.validateLink.bind(MARKDOWN_RENDERER);
MARKDOWN_RENDERER.validateLink = (url) => isFileUrl(url) || validateMarkdownLink(url);

const VIEWER_CLIENT_SCRIPT = readWorkspaceAsset("assets/viewer.js").toString("utf8");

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
  document: WorkspaceDocument;
  metadata: string[];
  viewMode?: "markdown" | "html" | "csv" | "svg";
}

export interface LocalFileViewerServerOptions {
  cloudServer?: string;
  workspaceAppExpected?: boolean;
  host: string;
  port: number;
  directAccess?: { allowFrom: readonly string[] };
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
  readonly publicBaseUrl: string;
  readonly publicInterface?: string;
  readonly publicConnectionKind?: NetworkConnectionKind;
}

export interface MountedViewerService {
  readonly basePath: string;
  readonly publicOrigin: string;
  readonly publicBaseUrl: string;
  unmount(): void;
}

function viewerAddress(host: string, port: number, configuredUrl?: string): LocalFileViewerAddress {
  const fallback = configuredUrl ?? normalizePublicBaseUrl(`http://${urlHost(host)}:${port}`);
  if (configuredUrl || !isWildcardHost(host)) return { host, port, publicBaseUrl: fallback };

  // Share one interface scan across a synchronous render, never across separate card updates.
  let selected: PreferredNetworkAddress | null | undefined;
  const network = () => {
    if (selected === undefined) {
      try { selected = selectPreferredNetworkAddress() ?? null; }
      catch { selected = null; } // Interfaces can be temporarily unavailable during a switch.
      queueMicrotask(() => { selected = undefined; });
    }
    return selected;
  };
  return {
    host, port,
    get publicBaseUrl() {
      const ip = network()?.address;
      return ip ? normalizePublicBaseUrl(`http://${ip}:${port}`) : fallback;
    },
    get publicInterface() { return network()?.interfaceName; },
    get publicConnectionKind() { return network()?.kind; },
  };
}

export interface LocalFileViewerService {
  workspaceImageSigner?(request: IncomingMessage, origin: string): ((file: string) => URL | undefined) | undefined;
  handleRequest(request: IncomingMessage, response: ServerResponse): void;
  handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void;
  close(): Promise<void>;
}

export class LocalFileViewerServer {
  readonly remoteRequests = new RemoteRequestRegistry();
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

  async verifyWorkspacePage(): Promise<void> {
    const bound = this.server?.address();
    if (!bound || typeof bound === "string" || !this.workspaceAppBase) throw new Error("Workspace is not listening.");
    const url = new URL(`http://${urlHost(bound.address)}:${bound.port}`);
    url.pathname = this.workspaceAppBase;
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(5_000) });
    if (!response.ok || !(await response.text()).includes("workspace-bootstrap")) {
      throw new Error(`Workspace recovery probe failed: HTTP ${response.status}.`);
    }
  }

  loopbackWorkspace(): URL | undefined {
    const bound = this.server?.address();
    if (!bound || typeof bound === "string" || !this.workspaceAppBase) return;
    const peers = bound.address === "::" ? ["127.0.0.1", "::1"]
      : bound.address === "0.0.0.0" ? ["127.0.0.1"] : [bound.address];
    const peer = peers.find(ip => (ip === "127.0.0.1" || ip === "::1") && this.directAccess.includes(ip));
    if (!peer) return;
    return new URL(this.workspaceAppBase, `http://${peer === "::1" ? "localhost" : peer}:${bound.port}`);
  }

  connectionEndpoint(): { target: URL; basePath: string } {
    if (!this.address) throw new Error("Workspace is not listening.");
    const host = this.options.host === "::1" || this.options.host === "::" ? "[::1]" : "127.0.0.1";
    return { target: new URL("http://" + host + ":" + this.address.port), basePath: this.basePath };
  }

  serveWorkspaceAppPage(response: ServerResponse, url: URL, headOnly: boolean): void {
    this.sendHtml(response, 200, renderWorkspacePage("", url.toString(), this.basePath + "/assets/workspace.js", this.workspaceAppBase, this.options.cloudServer), headOnly, true);
  }

  private readonly directAccess: IpAllowList;
  private readonly allowsRemoteClients: boolean;

  constructor(private readonly options: LocalFileViewerServerOptions) {
    const ranges = options.directAccess?.allowFrom ?? defaultAllowFrom(options.host);
    this.directAccess = new IpAllowList(ranges);
    this.allowsRemoteClients = !isLoopbackHost(options.host) && allowsRemoteWorkspaceClients(ranges);
  }

  allowsDirectAccess(request: IncomingMessage): boolean {
    return isDirectWorkspaceRequest(request, this.directAccess);
  }

  async start(): Promise<LocalFileViewerAddress> {
    if (this.address) return this.address;

    fs.mkdirSync(this.options.stateDirectory, { recursive: true });
    this.secret = readOrCreateSecret(path.join(this.options.stateDirectory, SECRET_FILE));
    const configuredPublicBaseUrl = this.options.publicBaseUrl
      ? normalizePublicBaseUrl(this.options.publicBaseUrl)
      : undefined;

    const configuredPort = this.options.port;
    if (configuredPort !== 0 && !isBrowserPortAllowed(configuredPort)) {
      throw new Error(`Port ${configuredPort} is blocked by web browsers. Choose another fileViewer.port.`);
    }
    const persistedPort = configuredPort === 0
      ? readPersistedPort(path.join(this.options.stateDirectory, PORT_FILE))
      : undefined;
    const preferredPort = configuredPort || (persistedPort && isBrowserPortAllowed(persistedPort) ? persistedPort : 0);
    const server = http.createServer((request, response) => {
      if (!this.remoteRequests.accept(request)) { response.writeHead(403); response.end(); return; }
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
      if (!this.remoteRequests.accept(request)) { socket.destroy(); return; }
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

    let boundAddress = server.address();
    for (let attempt = 0; boundAddress && typeof boundAddress !== "string" && !isBrowserPortAllowed(boundAddress.port); attempt++) {
      await closeServer(server);
      if (attempt >= 10) throw new Error("Could not allocate a browser-accessible port. Configure fileViewer.port explicitly.");
      await listen(server, this.options.host, 0);
      boundAddress = server.address();
    }
    if (!boundAddress || typeof boundAddress === "string") {
      await closeServer(server);
      throw new Error("Local file viewer did not bind to a TCP port.");
    }

    try {
      const address = viewerAddress(this.options.host, boundAddress.port, configuredPublicBaseUrl);
      this.basePath = configuredPublicBaseUrl ? normalizeBasePath(new URL(configuredPublicBaseUrl).pathname) : "";
      if (configuredPort === 0 && persistedPort !== boundAddress.port) {
        fs.writeFileSync(path.join(this.options.stateDirectory, PORT_FILE), `${boundAddress.port}\n`, {
          encoding: "utf8",
          mode: 0o600,
        });
      }
      this.server = server;
      this.address = address;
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

  mountService(name: string, service: LocalFileViewerService): MountedViewerService {
    if (!this.address || !this.server) throw new Error("Preview server is not running.");
    if (!/^[a-z][a-z0-9-]*$/u.test(name) || ["preview", "turn-preview", "assets", "view", "raw"].includes(name)) {
      throw new Error("Invalid Preview service route.");
    }
    const basePath = `${this.basePath}/${name}`;
    if (this.services.has(basePath)) throw new Error("Preview service route is already mounted.");
    this.services.set(basePath, service);
    const address = this.address;
    return {
      basePath,
      get publicOrigin() { return new URL(address.publicBaseUrl).origin; },
      get publicBaseUrl() { return this.publicOrigin + basePath; },
      unmount: () => {
        if (this.services.get(basePath) === service) this.services.delete(basePath);
      },
    };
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

  createSharedWorkspaceEntryUrl(directory?: string, taskId?: string, cloudWorkspaceUrl?: string): string | undefined {
    if (!cloudWorkspaceUrl && !this.allowsRemoteClients) return;
    const entry = this.createWorkspaceEntryUrl(directory, taskId, cloudWorkspaceUrl);
    if (entry && !isLoopbackHost(new URL(entry).hostname)) return entry;
    return undefined;
  }

  createWorkspaceEntryUrl(directory?: string, taskId?: string, cloudWorkspaceUrl?: string): string | undefined {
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
    let base: string | undefined;
    if (!cloudWorkspaceUrl && !this.allowsRemoteClients) {
      const { host, port } = this.address;
      const candidates = host === "::" || host === "localhost" ? ["::1", "127.0.0.1"]
        : host === "0.0.0.0" ? ["127.0.0.1"] : [host];
      const local = candidates.find(ip => this.directAccess.includes(ip));
      if (!local) return;
      if (!this.options.publicBaseUrl) base = `http://${urlHost(local)}:${port}`;
    }
    const url = cloudWorkspaceUrl ? new URL(cloudWorkspaceUrl) : new URL(this.workspaceAppBase, base ?? this.address.publicBaseUrl);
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
    const hasApp = this.options.workspaceAppExpected || !!this.workspaceAppBase;
    // Open tabs also use the old session endpoint to detect a restart and save their drafts.
    const legacyApp = hasApp && (route === "/workspace-app" || route.startsWith("/workspace-app/"));
    if (legacyScope || legacyApp || (hasApp && route === "/workspace/")) {
      if (legacyScope && hasApp && params.has("task") && !params.has("api")) params.delete("path");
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
    // Open tabs probe the script before reloading. The shared listener can be up
    // before WorkspaceSessions mounts the page and its session endpoints.
    const versionProbe = route === "/assets/workspace.js" && request.method === "HEAD";
    if (this.options.workspaceAppExpected && !this.workspaceAppBase && !scoped && (versionProbe || route === "/workspace" || route.startsWith("/workspace/"))) {
      response.setHeader("Retry-After", "2");
      const head = request.method === "HEAD";
      if (route === "/workspace" && (head || request.method === "GET")) {
        const retry = this.basePath + "/assets/workspace-starting.js";
        this.sendHtml(response, 503, errorPage("工作台正在启动", "就绪后将自动重新加载。", retry), head);
      } else {
        this.sendWorkspaceJson(response, 503, { error: "工作台正在启动，请稍后重试。" }, head);
      }
      return;
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.setHeader("Allow", "GET, HEAD");
      this.sendHtml(response, 405, errorPage("不支持的请求", "该服务只接受只读请求。"), request.method === "HEAD");
      return;
    }

    if (route === "/manifest.webmanifest" && this.workspaceAppBase) {
      setSecurityHeaders(response);
      const manifest = Buffer.from(JSON.stringify(workspaceManifest(this.workspaceAppBase, this.basePath + "/")));
      response.writeHead(200, { "Content-Type": "application/manifest+json; charset=utf-8", "Cache-Control": "no-cache", "Content-Length": manifest.length });
      response.end(request.method === "HEAD" ? undefined : manifest);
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
    if (route === "/assets/workspace-starting.js" && hasApp) {
      // HTTP Refresh can become a same-document navigation for #workspace=... URLs.
      this.sendJavascript(response, request.method === "HEAD", `
        setTimeout(async function retry() {
          const result = await fetch(location.href, { method: "HEAD", cache: "no-store" }).catch(() => null);
          if (result && result.status !== 503) location.reload();
          else setTimeout(retry, 2000);
        }, 2000);
      `);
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
    if (/^\/assets\/[a-zA-Z0-9_.-]+\.(?:css|png|svg|woff2|js)$/u.test(route) && !route.endsWith("/workspace-find-worker.js")) {
      let bytes: Buffer | undefined;
      try { bytes = readWorkspaceAsset(route.slice(1)); } catch { /* Legacy viewer assets follow below. */ }
      if (bytes) {
        setSecurityHeaders(response);
        const types: Record<string, string> = { ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".png": "image/png", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
        response.setHeader("Content-Type", types[path.extname(route)]!);
        response.setHeader("Cache-Control", "no-cache");
        sendWorkspaceText(response, bytes, request.method === "HEAD");
        return;
      }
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
    if (route === "/assets/turn-preview.js") {
      this.sendJavascript(response, request.method === "HEAD", TURN_PREVIEW_CLIENT_SCRIPT);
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
        const selected = selectTurnPreviewDetail(snapshot, key);
        const tool = snapshot.activities.find((a) => a.kind === "tool" && `tool:${a.id}` === key);
        const after = requestUrl.searchParams.get("detailAfter");
        const outputAppend = recorded && after && tool?.kind === "tool" && tool.tool.kind === "command" && !tool.tool.error
          && !/repl/i.test(tool.tool.title) && snapshot.previewCursor !== undefined
          ? journal!.outputAppend(journalId, tool.id, Number(after), snapshot.previewCursor) : undefined;
        const detail = outputAppend !== undefined && tool?.kind === "tool"
          && (snapshot.fullToolOutputs?.[tool.id]?.length ?? 0) > outputAppend.length
          ? { key, revision: String(tool.tool.previewRevision), content: "", outputAppend,
              tool: { ...tool.tool, output: undefined, error: undefined, command: undefined, files: undefined }, characters: snapshot.fullToolOutputs?.[tool.id]?.length ?? 0, language }
          : selected ? { key, document: turnPreviewDocument(selected, (filePath, options) => this.createFileUrl(filePath, undefined, options), language, undefined, {details: true}) } : undefined;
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
      if (requestUrl.searchParams.get("format") === "workspace-json") {
        const data = turnPreviewDocument(snapshot, (filePath, options) => this.createFileUrl(filePath, undefined, options), language);
        this.sendWorkspaceJson(response, 200, { ...data, eventsUrl:eventsUrl.href }, request.method === "HEAD", request);
        return;
      }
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
        const viewer: ViewerDocument = { title: path.basename(filePath), filePath,
          metadata: ["Git diff", "完整文件", "当前工作区"], actions, document: content, gitDiff: true,
          scriptPath: `${this.basePath}/assets/viewer.js`.replace(/\/{2,}/gu, "/") };
        if (requestUrl.searchParams.get("format") === "workspace-json") this.sendWorkspaceJson(response, 200, viewer, request.method === "HEAD", request);
        else this.sendHtml(response, 200, renderViewerPage(viewer), request.method === "HEAD");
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

    const line = parseDirectoryPage(requestUrl.searchParams.get("line")) || 1;
    const segment = requestUrl.searchParams.get("segment");
    if ((segment === "rendered" || segment === "code") && stat.isFile() && isMarkdownFile(filePath)) {
      const { document } = await this.renderFileSnapshot(filePath, stat, line);
      const panel = document.kind === "panels" && document.panels.find(panel => panel.view === segment);
      this.sendWorkspaceJson(response, panel ? 200 : 404, panel || {}, request.method === "HEAD", request);
      return;
    }
    if (requestUrl.searchParams.get("events") === "1") {
      if (!stat.isFile()) {
        this.sendHtml(response, 400, errorPage("无法监听目录", "实时更新目前只适用于文件。"), request.method === "HEAD");
        return;
      }
      this.serveFileEvents(request, response, filePath, line);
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

    const viewer = stat.isDirectory()
      ? this.renderDirectoryViewer(filePath, stat, parseDirectoryPage(requestUrl.searchParams.get("page")))
      : await this.renderViewer(filePath, stat, line);
    if (requestUrl.searchParams.get("format") === "workspace-json") {
      this.sendWorkspaceJson(response, 200, viewer, request.method === "HEAD", request);
      return;
    }
    this.sendHtml(response, 200, renderViewerPage(viewer), request.method === "HEAD");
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

  private async renderViewer(filePath: string, stat: fs.Stats, line: number): Promise<ViewerDocument> {
    const fileName = path.basename(filePath);
    const rawUrl = new URL(this.createFileUrl(filePath)!);
    rawUrl.hash = "";
    appendUrlQueryParameter(rawUrl, "raw", "1");
    const downloadUrl = new URL(rawUrl);
    appendUrlQueryParameter(downloadUrl, "download", "1");
    const eventsUrl = new URL(this.createFileUrl(filePath)!);
    eventsUrl.hash = "";
    appendUrlQueryParameter(eventsUrl, "events", "1");
    if (line > 1) eventsUrl.searchParams.set("line", String(line));
    const snapshot = await this.renderFileSnapshot(filePath, stat, line);

    return ({
      title: fileName,
      filePath,
      metadata: snapshot.metadata,
      actions: [
        { href: rawUrl.toString(), label: "打开原始文件" },
        { href: downloadUrl.toString(), label: "下载" },
      ],
      document: snapshot.document,
      viewMode: snapshot.viewMode,
      diagramScriptPath: isMarkdownFile(filePath) ? `${this.basePath}/assets/mermaid.js`.replace(/\/{2,}/gu, "/") : undefined,
      eventsUrl: eventsUrl.toString(),
      scriptPath: `${this.basePath}/assets/viewer.js`.replace(/\/{2,}/gu, "/"),
    });
  }

  private async renderFileSnapshot(filePath: string, stat: fs.Stats, line: number): Promise<RenderedFileSnapshot> {
    const fileName = path.basename(filePath);
    const extension = path.extname(filePath).toLowerCase();
    const classification = classifyFileContent(filePath, stat.size);
    const contentType = binaryContentTypeFor(extension);
    const rawUrl = new URL(this.createFileUrl(filePath)!);
    rawUrl.hash = "";
    appendUrlQueryParameter(rawUrl, "raw", "1");

    let document: WorkspaceDocument;
    let viewMode: RenderedFileSnapshot["viewMode"];
    if (classification.kind === "text" && isMarkdownFile(filePath)) {
      viewMode = "markdown";
      const slice = await this.workspaceSourcePreview.readMarkdown(filePath, stat, classification.encoding, line);
      const { text, notices, page } = slice;
      const markdown: MarkdownDocument = slice.plain ? { kind: "markdown", context: "file", text, plain: true }
        : this.standaloneMarkdown(filePath, text);
      document = { kind: "panels", panels: [
        { view: "rendered", document: { ...markdown, page, notices } },
        { view: "code", document: { kind: "source", text, path: filePath, notices, page, firstLine: page?.start, total: page?.total } },
      ] };
    } else if (classification.kind === "text") {
      const preview = readTextPreview(filePath, stat.size, classification.encoding);
      const notices = preview.truncated ? ["文件较大，源码仅显示开头 2 MiB。可打开原始文件或下载完整文件。"] : [];
      const source = { kind: "source", text: preview.text, path: filePath, notices } as const;
      if (extension === ".svg") {
        viewMode = "svg";
        appendUrlQueryParameter(rawUrl, "version", String(stat.mtimeMs) + "-" + stat.ctimeMs + "-" + stat.size);
        document = { kind: "panels", panels: [{ view: "rendered", document: { kind: "media", media: "image", url: rawUrl.href, name: fileName } }, { view: "code", document: source }] };
      } else if (HTML_EXTENSIONS.has(extension)) {
        viewMode = "html";
        const renderUrl = this.createPreviewUrl(filePath);
        appendUrlQueryParameter(renderUrl, "render", "html");
        appendUrlQueryParameter(renderUrl, "version", String(stat.mtimeMs) + "-" + stat.ctimeMs + "-" + stat.size);
        document = { kind: "panels", panels: [{ document: { kind: "media", media: "html", url: renderUrl.href, name: fileName } }, { view: "code", document: source }] };
      } else if (extension === ".csv") {
        viewMode = "csv";
        const code = csvSourcePreview(preview.text);
        if (code.truncated) notices.push("代码仅显示前 2000 个物理行，可打开原始文件或下载完整文件。");
        document = { kind: "panels", panels: [{ document: { kind: "csv", text: preview.text, truncated: preview.truncated } },
          { view: "code", document: { ...source, text: code.text } }] };
      } else document = source;
    } else {
      const media = classification.archive ? "archive" : contentType.startsWith("image/") ? "image" : contentType === "application/pdf" ? "pdf"
        : contentType.startsWith("audio/") ? "audio" : contentType.startsWith("video/") ? "video" : "download";
      document = { kind: "media", media, url: rawUrl.href, name: fileName, reason: "该文件是二进制格式，无法直接预览。" };
    }
    return { document, metadata: [formatFileSize(stat.size), stat.mtime.toLocaleString()], ...(viewMode ? { viewMode } : {}) };
  }

  private standaloneMarkdown(filePath: string, text: string): MarkdownDocument {
    const tokens = MARKDOWN_RENDERER.parse(text, {});
    const tracked: Array<{ token: (typeof tokens)[number]; source: string; kind: "link" | "image" }> = [];
    const remember = (items: typeof tokens): void => {
      for (const token of items) {
        const kind = token.type === "link_open" ? "link" : token.type === "image" ? "image" : undefined;
        if (kind) tracked.push({ token, kind, source: String(token.attrGet(kind === "link" ? "href" : "src") ?? "") });
        if (token.children) remember(token.children);
      }
    };
    remember(tokens);
    const images = new Set<string>();
    rewriteMarkdownFileLinks(tokens, filePath, target => this.createPreviewUrl(target), target => {
      const url = this.createPreviewUrl(target); url.searchParams.set("raw", "1"); images.add(url.href); return url;
    });
    const references = (kind: "link" | "image") => Object.fromEntries(tracked.filter(item => item.kind === kind).map(({token, source}) => {
      const src = String(token.attrGet("src") ?? "");
      const allowed = kind === "link" || images.has(src.split("#")[0]!) || /^data:image\/(?:gif|png|jpeg|webp);base64,/u.test(src);
      return [source, allowed ? Object.fromEntries((token.attrs ?? []).map(([key, value]) => [key, String(value)])) : null];
    }));
    return { kind: "markdown", context: "file", text, references: { link: references("link"), image: references("image") } };
  }

  private serveFileEvents(request: IncomingMessage, response: ServerResponse, filePath: string, line: number): void {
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
    const sendSnapshot = async () => {
      if (closed || response.destroyed) return;
      try {
        const stat = fs.statSync(filePath);
        previousStat = stat;
        if (!stat.isFile()) throw new Error("Path is no longer a file");
        const snapshot = await this.renderFileSnapshot(filePath, stat, line);
        if (closed || response.destroyed || previousStat !== stat) return;
        writeServerSentEvent(response, "update", JSON.stringify({
          document: snapshot.document,
          metadata: snapshot.metadata,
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
    void sendSnapshot();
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
            const update = turnPreviewDocument(state, (file, options) => this.createFileUrl(file, undefined, options), language, {changed: new Set(), removed: new Set()});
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
          ? turnPreviewDocument(state, (file, options) => this.createFileUrl(file, undefined, options), language)
          : turnPreviewDocument(state, (file, options) => this.createFileUrl(file, undefined, options), language, {changed: projection.changed, removed: projection.removed});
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
      const snapshot = turnPreviewDocument(state, (filePath, options) => this.createFileUrl(filePath, undefined, options), language);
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

  async serveTaskDirectory(request: IncomingMessage, response: ServerResponse, url: URL, root: string, base: URL, project?: string): Promise<void> {
    try {
      await this.handleWorkspace(request, response, url, root, base, project);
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

  private async handleWorkspace(request: IncomingMessage, response: ServerResponse, url: URL, root: string, scopedBase?: URL, project?: string): Promise<void> {
    if (!fs.statSync(resolveWorkspacePath(root)).isDirectory()) throw new WorkspaceError("目录已不可用。", 404);
    const headOnly = request.method === "HEAD";
    const published = new URL(this.address!.publicBaseUrl);
    const origin = remoteWorkspacePrincipal(request)?.origin ?? scopedBase?.origin ?? (request.headers.host === published.host ? published.origin : directWorkspaceOrigin(request));
    const workspaceUrl = scopedBase?.href ?? this.createWorkspaceUrl(root, origin)!;
    if (!url.searchParams.get("api")) {
      if (scopedBase) throw new WorkspaceError("请在工作台文件区打开此目录。", 404);
      this.sendHtml(response, 200, renderWorkspacePage(root, workspaceUrl, this.basePath + "/assets/workspace.js", this.workspaceAppBase, this.options.cloudServer), headOnly, true);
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
    const isSvg = path.extname(entry).toLowerCase() === ".svg";
    const removedSvg = isSvg && change && (change.index === "D" || change.worktree === "D");
    const compareFile = !workingBinary && api === "file" && parsed.data.compare && change &&
      (source || removedMarkdown || removedSvg || (isMarkdownFile(entry) ? markdownDiff : !isSvg && !HTML_EXTENSIONS.has(path.extname(entry).toLowerCase())));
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
        const emptyNotice = commit || baseline ? (previousPath ? `路径变更 ${previousPath} → ${entry}，文件内容相同。`
          : commit ? "这个提交中的该文件没有文本差异。" : workspaceCommitRange(baseline) ? "两个提交中的该文件没有文本差异。" : "此文件与所选基线没有文本差异。") : undefined;
        const key = JSON.stringify([root,entry,previousPath,mode,commit,selectedBase]);
        const {diffRevision,diffTarget,diffRow,findColumn,findCase,findWord,findRegex} = parsed.data;
        const range = workspaceCommitRange(baseline);
        const revision = commit ?? range?.end;
        if (isSvg && !source && !find && mode === "all" && revision && (parsed.data.diffStyle ?? api) === "file") {
          const snapshot = await readWorkspaceCommitFile(root, entry, revision, MAX_PAGED_DIFF_BYTES, { original: previousPath, start: range?.start });
          const imageUrl = new URL(workspaceUrl);
          imageUrl.searchParams.set("api", "raw");
          imageUrl.searchParams.set("entry", snapshot.entry);
          imageUrl.searchParams.set("commit", snapshot.commit);
          const document: MediaDocument = { kind: "media", media: "image", url: workspaceResourcePath(imageUrl), name: path.basename(entry) };
          this.sendWorkspaceJson(response, 200, { document, canTogglePreview: true, canViewFile: false, original: previousPath }, headOnly, request);
          return;
        }
        const snapshotDownload = () => {
          const target = new URL(url);
          target.searchParams.set("api", "diff");
          target.searchParams.set("source", "1");
          return { kind: "media", media: "download", url: workspaceResourcePath(target), name: path.basename(entry),
            reason: "这个文件是二进制格式，无法显示文本 Diff。" } satisfies MediaDocument;
        };
        const renderedMarkdown = !source && !find && mode === "all" && isMarkdownFile(entry)
          && (markdownDiff || (parsed.data.diffStyle ?? api) === "file");
        if (renderedMarkdown && !markdownDiff && revision) {
          const snapshot = await readWorkspaceCommitFile(root, entry, revision, MAX_PAGED_DIFF_BYTES, { original: previousPath, start: range?.start });
          const classification = classifyContentSample(snapshot.bytes, true);
          if (classification.kind !== "text") {
            this.sendWorkspaceJson(response, 200, { document: snapshotDownload(), canViewFile: false }, headOnly, request);
            return;
          }
          const slice = MarkdownPreview.fromSnapshot(decodeText(snapshot.bytes, classification.encoding, true), line);
          const document = this.workspaceMarkdownDocument(root, path.resolve(root, snapshot.entry), slice, workspaceUrl,
            undefined, snapshot.commit);
          if (snapshot.commit !== revision) document.notices?.unshift("此提交已删除该文件，正在预览删除前的版本。");
          this.sendWorkspaceJson(response, 200, { document, canTogglePreview: true, canViewFile: false, original: previousPath }, headOnly, request);
          return;
        }
        const cached = !renderedMarkdown && this.recentDiff?.key === key && this.recentDiff.preview.revision === diffRevision ? this.recentDiff : undefined;
        let preview = cached?.preview, canViewFile = cached?.canViewFile, binary = false;
        let document: WorkspaceDocument | undefined;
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
            document = snapshotDownload();
          } else {
            const previous = decodeText(versions.before, before.encoding, true), current = decodeText(versions.after, after.encoding, true);
            if (renderedMarkdown) {
              const deleted = !versions.afterExists && versions.beforeExists;
              const slice = MarkdownPreview.fromSnapshot(deleted ? previous : current, line);
              const comparison = markdownDiff && !deleted ? await WorkspaceDiffPreview.create(root, previous, current) : undefined;
              const changes = comparison?.markdownChanges(slice.page?.end ?? slice.text.split("\n").length,
                slice.page ? 32 * 1024 : MAX_TEXT_PREVIEW_BYTES, slice.page?.start) ?? [];
              const signImage = !revision && this.workspaceAppBase && origin
                ? this.services.get(this.workspaceAppBase)?.workspaceImageSigner?.(request, origin) : undefined;
              const pathInTree = deleted ? previousPath ?? entry : entry;
              const document = this.workspaceMarkdownDocument(root, path.resolve(root,pathInTree), slice, workspaceUrl,
                signImage, deleted ? versions.beforeCommit : revision);
              if (deleted && !markdownDiff) document.notices?.unshift("文件已删除，正在预览删除前的版本。");
              else if (comparison && !changes.length && !slice.page) document.notices?.unshift(emptyNotice ?? "预览范围内没有内容差异。");
              this.sendWorkspaceJson(response, 200, { document, change,
                ...(markdownDiff ? { markdownChanges: changes, markdownDeleted: deleted } : {}),
                canTogglePreview: true, canViewFile, original: previousPath }, headOnly, request);
              return;
            }
            if (needsDiffWindow(previous,current)) {
              preview = await WorkspaceDiffPreview.create(root,previous,current);
              this.recentDiff = {key,preview,canViewFile};
            } else {
              const patch = await createWorkspaceDiff(root, previous, current);
              document = { kind: "file-diff", patch, current, path: file, notices: patch ? []
                : [emptyNotice ?? "这个范围内没有内容差异。暂存和未暂存改动可能互相抵消，请切换范围查看。"] };
            }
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
          const canTogglePreview = mode === "all" && !binary && (isMarkdownFile(file) || (isSvg && (!!revision || canViewFile))
            || (!revision && canViewFile && HTML_EXTENSIONS.has(path.extname(file).toLowerCase())));
          const window = preview?.document(file,{...parsed.data,diffStyle:parsed.data.diffStyle ?? api,
            diffTarget:diffTarget ?? (url.searchParams.has("line") ? "L"+line : undefined),
            diffRow:diffRow ?? (api === "file" ? 1 : undefined)},emptyNotice);
          this.sendWorkspaceJson(response, 200, { document, ...window, change, canViewFile, canTogglePreview,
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
      const assetRoot = scopedBase ? project : root;
      if (api === "render-html" && parsed.data.htmlAsset) {
        if (!parsed.data.htmlKind || !HTML_EXTENSIONS.has(path.extname(file).toLowerCase()) ||
            classifyFileContent(file, stat.size).kind !== "text") throw new WorkspaceError("HTML 资源参数无效。");
        const assets = await HtmlAssets.forDocument(file, assetRoot);
        const data = await assets.url(parsed.data.htmlAsset, file, parsed.data.htmlKind);
        if (!data) throw new WorkspaceError("无法加载此 HTML 资源。", 404);
        this.sendWorkspaceJson(response, 200, { data }, headOnly, request);
        return;
      }
      this.serveRawFile(request, response, file, stat, api === "raw" && url.searchParams.get("download") === "1",
        api === "render-html" ? "workspace" : undefined, assetRoot);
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
    const canTogglePreview = classification.kind === "text" && (isHtml || isMarkdown || isSvg);
    let document: WorkspaceDocument;
    const media = (kind: MediaDocument["media"], url: URL): MediaDocument => ({
      kind: "media", media: kind, url: workspaceResourcePath(url), name: path.basename(file) });
    let sourceRange: WorkspaceSourceRange | undefined;
    if (classification.kind === "binary" && classification.archive) {
      const archiveUrl = new URL(raw);
      archiveUrl.searchParams.set("version", revision);
      document = media("archive", archiveUrl);
    } else if (type.startsWith("video/")) {
      const previewUrl = new URL(raw);
      previewUrl.searchParams.set("version", revision);
      document = media("video", previewUrl);
    } else if (fileRevision && isSvg && source !== "1") {
      const previewUrl = new URL(raw);
      previewUrl.searchParams.set("version", fileRevision);
      document = media("image", previewUrl);
    } else if (fileRevision && isHtml && source !== "1") {
      const renderUrl = new URL(raw);
      renderUrl.searchParams.set("api", "render-html");
      renderUrl.searchParams.set("version", fileRevision);
      document = media("html", renderUrl);
    } else if (classification.kind === "text" && isMarkdown && source !== "1") {
      // A shared project URL alone does not grant access to other directories.
      const signImage = this.workspaceAppBase && origin
        ? this.services.get(this.workspaceAppBase)?.workspaceImageSigner?.(request, origin) : undefined;
      const preview = await this.workspaceSourcePreview.readMarkdown(file, stat, classification.encoding, line);
      document = this.workspaceMarkdownDocument(root, file, preview, workspaceUrl, signImage);
    } else if (classification.kind === "text") {
      const preview = await this.workspaceSourcePreview.read(file, stat, classification.encoding, line);
      sourceRange = preview.range;
      const notices = [preview.truncated ? "源码预览支持文件的前 16 MiB。" : "", preview.clipped ? "过长的单行只显示开头。" : ""].filter(Boolean);
      document = { kind: "source", text: preview.text, path: file, firstLine: preview.firstLine, total: sourceRange?.total, notices };
    } else if (type.startsWith("image/")) {
      const previewUrl = new URL(raw);
      previewUrl.searchParams.set("version", revision);
      document = media("image", previewUrl);
    } else if (type === "application/pdf") {
      document = media("pdf", raw);
    } else {
      document = media("download", raw);
    }
    this.sendWorkspaceJson(response, 200, { document, rawUrl: raw.toString(), canTogglePreview, sourceRange, change, gitError, fileRevision }, headOnly, request);
  }

  private workspaceMarkdownDocument(root: string, file: string, preview: MarkdownSlice, workspaceUrl: string,
    signImage?: (file: string) => URL | undefined, commit?: string): MarkdownDocument {
    const { text: value, notices, page } = preview;
    if (preview.plain) return { kind: "markdown", context: "file", text: value, plain: true, page, notices };
    const environment = {}, tokens = MARKDOWN_RENDERER.parse(value, environment), targets = new Map<string, string>();
    const tracked: Array<{ token: (typeof tokens)[number]; source: string; kind: "link" | "image" }> = [];
    const remember = (items: typeof tokens): void => {
      for (const token of items) {
        const kind = token.type === "link_open" ? "link" : token.type === "image" ? "image" : undefined;
        if (kind) tracked.push({ token, kind, source: String(token.attrGet(kind === "link" ? "href" : "src") ?? "") });
        if (token.children) remember(token.children);
      }
    };
    remember(tokens);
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
    const attributes = (kind: "link" | "image") => Object.fromEntries(tracked.filter(item => item.kind === kind).map(({token,source}) => {
      const url = token.attrGet(kind === "link" ? "href" : "src");
      const allowed = typeof url === "string" && (kind === "link" || url.startsWith("/") && !url.startsWith("//") || /^data:image\/(?:gif|png|jpeg|webp);base64,/iu.test(url));
      return [source, allowed ? Object.fromEntries((token.attrs ?? []).map(([name,value]) => [name,String(value)])) : null];
    }));
    return { kind: "markdown", context: "file", text: value, page, notices, references: { link: attributes("link"), image: attributes("image") } };
  }

  private renderDirectoryViewer(directory: string, stat: fs.Stats, requestedPage: number): ViewerDocument {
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
    const pageUrl = (value: number) => { const url = new URL(this.createFileUrl(directory)!); appendUrlQueryParameter(url, "page", String(value)); return url.href; };
    const document: DirectoryDocument = { kind: "directory", page, totalPages,
      previous: page > 0 ? pageUrl(page - 1) : undefined, next: page + 1 < totalPages ? pageUrl(page + 1) : undefined,
      entries: visibleEntries.map(entry => ({name: entry.name, kind: entry.kind, url: this.createFileUrl(entry.path)!,
        detail: (entry.kind === "directory" ? "" : formatFileSize(entry.stat.size) + " · ") + entry.stat.mtime.toLocaleString()})) };
    const title = path.basename(directory) || directory;
    return ({
      title,
      filePath: directory,
      metadata: [`${entries.length} 项`, stat.mtime.toLocaleString()],
      actions: [{ href: this.createWorkspaceUrl(directory)!, label: "打开项目工作台" }],
      document,
      scriptPath: this.basePath + "/assets/viewer.js",
    });
  }

  private serveRawFile(
    request: IncomingMessage,
    response: ServerResponse,
    filePath: string,
    stat: fs.Stats,
    download: boolean,
    renderHtml?: "standalone" | "workspace",
    project?: string,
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
      response.setHeader("Content-Security-Policy", "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' data:; style-src 'unsafe-inline' data:; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; worker-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'");
    } else {
      // Raw HTML/SVG/XML must not gain the shared origin's storage or execution privileges.
      response.setHeader("Content-Security-Policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'");
    }
    if (renderHtml && classification.kind === "text") {
      serveWorkspaceHtml(request, response, filePath, classification.encoding, renderHtml === "workspace", project);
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
    if (workspace) {
      response.setHeader("Content-Security-Policy", "default-src 'none'; manifest-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; object-src 'self'; frame-src 'self' http: https:; script-src 'self'; connect-src 'self'; font-src 'self'; style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    }
    else response.setHeader("Content-Security-Policy", String(response.getHeader("Content-Security-Policy")).replace("frame-ancestors 'self'", "frame-ancestors 'none'"));
    response.statusCode = status;
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Content-Type", "text/html; charset=utf-8");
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

function renderViewerPage(input: ViewerDocument): string {
  return renderWebBootstrap("viewer", input, input.scriptPath);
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

async function readGitDiffPreview(filePath: string): Promise<WorkspaceDocument | undefined> {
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
    let content: WorkspaceDocument | undefined = diff ? { kind: "file-diff", patch: diff, current: text, path: filePath } : undefined;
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
      content = { kind: "file-diff", patch, current: currentText, path: filePath };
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
  if (ZIP_EXTENSIONS.includes(ext) || /\.(?:tgz|tar\.gz)$/iu.test(filePath)) return { kind: "binary", archive: true };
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

function contentTypeFor(extension: string): string {
  const known: Record<string, string> = {
    ...imageContentTypes,
    ".aac": "audio/aac", ".css": "text/css; charset=utf-8",
    ".csv": "text/csv; charset=utf-8", ".htm": "text/html; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8", ".m4a": "audio/mp4",
    ".md": "text/markdown; charset=utf-8", ".mp3": "audio/mpeg",
    ".oga": "audio/ogg", ".ogg": "audio/ogg", ".pdf": "application/pdf",
    ".ts": "text/plain; charset=utf-8", ".txt": "text/plain; charset=utf-8", ".wav": "audio/wav",
    ".xml": "application/xml; charset=utf-8",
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
  ["/assets/" + WORKSPACE_LOGO_NAME, [WORKSPACE_LOGO, "image/svg+xml"]],
  ["/assets/" + PREVIEW_CODE_FONT_NAME, [PREVIEW_CODE_FONT, "font/woff2"]],
]);

function setSecurityHeaders(response: ServerResponse): void {
  response.setHeader("Content-Security-Policy", "default-src 'none'; img-src 'self' data: blob:; media-src 'self'; object-src 'self'; frame-src 'self'; script-src 'self'; connect-src 'self'; font-src 'self'; style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'");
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

// Embedded resources must use the same browser-facing origin as the Workspace shell.
function workspaceResourcePath(url: URL): string {
  return url.pathname.replace(/^\/{2,}/u, "/") + url.search + url.hash;
}

function normalizeTurnId(value: string): string | undefined {
  const normalized = value.trim();
  return normalized && normalized.length <= 256 && !normalized.includes("\0")
    ? normalized
    : undefined;
}

function errorPage(title: string, message: string, retryScript?: string): string {
  const retry = retryScript ? `<script src="${escapeAttribute(retryScript)}"></script>` : "";
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)} · Agent Bot</title><style>body{font-family:system-ui,sans-serif;max-width:720px;margin:12vh auto;padding:0 24px;color:#1f2329}h1{font-size:24px}p{color:#646a73}</style></head><body><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>${retry}</body></html>`;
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
