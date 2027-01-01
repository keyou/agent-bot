import './turn-preview.css';
import './shared/diagrams.css';
import './shared/math.css';
import './shared/syntax.css';
import './fonts.css';
import { renderTurnPreviewBody, renderTurnPreviewSnapshot, renderTurnPreviewDetail, renderToolFooter } from '../src/rendering/TurnPreview.js';
import { prepareConnection } from './client/prepare-connection.js';
import "./asset-path.js";
import "./shared/diagrams.js";
import "./shared/markdown-export.js";
import "./shared/live-markup.js";
import { workspaceClient } from "./client/WorkspaceClient.js";
function mountTurnPreview() {
  const eventsUrl = document.body.dataset.eventsUrl;
  const content = document.getElementById("turn-content");
  const metadata = document.getElementById("turn-metadata");
  const status = document.getElementById("turn-status");
  const live = document.getElementById("turn-live");
  if (!eventsUrl || !content || !metadata || !status || !live) return;

  const isChinese = /^zh/i.test(document.documentElement.lang);
  const labels = {
    elapsed: isChinese ? "耗时 " : "Duration ",
    live: isChinese ? "实时更新" : "Live updates",
    waitingForUpdates: isChinese ? "等待更新" : "Waiting for updates",
    unavailable: isChinese ? "暂时不可用" : "Temporarily unavailable",
    reconnecting: isChinese ? "正在重连" : "Reconnecting",
    loading: isChinese ? "正在加载…" : "Loading…",
    loadFailed: isChinese ? "加载失败，请重试。" : "Could not load details.",
    retry: isChinese ? "重试" : "Retry",
    copied: isChinese ? "已复制 Markdown" : "Markdown copied",
    downloaded: isChinese ? "已开始下载" : "Download started",
    copyFailed: isChinese ? "复制失败，请检查浏览器剪贴板权限后重试。" : "Copy failed. Check clipboard permissions and retry.",
    downloadFailed: isChinese ? "下载失败，请重试。" : "Download failed. Please retry.",
  };
  const answerActionsInFlight = new WeakSet();
  content.addEventListener("click", async (event) => {
    const button = event.target.closest?.("button[data-answer-action]");
    const section = button?.closest(".final-result[data-answer-markdown]");
    if (!section || !content.contains(section) || answerActionsInFlight.has(button)) return;
    const action = button.dataset.answerAction;
    if (action !== "copy" && action !== "download") return;
    event.preventDefault();
    const feedback = section.querySelector("[data-answer-feedback]");
    answerActionsInFlight.add(button);
    button.disabled = true;
    try {
      const markdown = new TextDecoder("utf-8", { ignoreBOM: true }).decode(Uint8Array.from(atob(section.dataset.answerMarkdown), (char) => char.charCodeAt(0)));
      if (action === "copy") await window.agentBotMarkdown.copy(markdown);
      else window.agentBotMarkdown.download(markdown, section.dataset.answerFilename);
      if (feedback) feedback.textContent = action === "copy" ? labels.copied : labels.downloaded;
    } catch {
      if (feedback) feedback.textContent = action === "copy" ? labels.copyFailed : labels.downloadFailed;
    } finally {
      button.disabled = false;
      answerActionsInFlight.delete(button);
    }
  });

  let source;
  let eventCursor;
  const terminalAtLoad = document.body.dataset.terminal === "true";
  let terminal = terminalAtLoad;
  const updateElapsed = () => {
    document.querySelectorAll("[data-live-elapsed]").forEach((element) => {
      const startedAt = Number(element.dataset.startedAt);
      const completedAt = Number(element.dataset.completedAt) || Date.now();
      if (!Number.isFinite(startedAt)) return;
      const seconds = Math.max(0, Math.floor((completedAt - startedAt) / 1000));
      const hours = Math.floor(seconds / 3600);
      const minutes = Math.floor((seconds % 3600) / 60);
      const remainder = seconds % 60;
      element.textContent = hours > 0
        ? String(hours).padStart(2, "0") + ":" + String(minutes).padStart(2, "0") + ":" + String(remainder).padStart(2, "0")
        : String(minutes).padStart(2, "0") + ":" + String(remainder).padStart(2, "0");
    });
    document.querySelectorAll("[data-live-tool-duration]").forEach((element) => {
      const startedAt = Number(element.dataset.startedAt);
      const completedAt = Number(element.dataset.completedAt) || Date.now();
      if (!Number.isFinite(startedAt) || startedAt <= 0) return;
      const seconds = Math.max(0, Math.floor((completedAt - startedAt) / 1000));
      const hours = Math.floor(seconds / 3600);
      const minutes = Math.floor((seconds % 3600) / 60);
      const remainder = seconds % 60;
      const duration = hours > 0
        ? String(hours).padStart(2, "0") + ":" + String(minutes).padStart(2, "0") + ":" + String(remainder).padStart(2, "0")
        : String(minutes).padStart(2, "0") + ":" + String(remainder).padStart(2, "0");
      const shortDuration = hours > 0
        ? String(hours * 60 + minutes) + ":" + String(remainder).padStart(2, "0")
        : minutes > 0
          ? String(minutes) + ":" + String(remainder).padStart(2, "0")
          : remainder > 0 ? String(remainder) + "s" : "";
      element.textContent = element.dataset.shortDuration === "1" ? shortDuration : labels.elapsed + duration;
    });
    document.querySelectorAll("[data-live-queue-duration]").forEach((element) => {
      const startedAt = Number(element.dataset.startedAt);
      if (!Number.isFinite(startedAt)) return;
      const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
      const hours = Math.floor(seconds / 3600);
      const minutes = Math.floor((seconds % 3600) / 60);
      const time = String(minutes).padStart(2, "0") + ":" + String(seconds % 60).padStart(2, "0");
      element.textContent = hours > 0 ? String(hours).padStart(2, "0") + ":" + time : time;
    });
  };
  updateElapsed();
  let clock = terminalAtLoad ? undefined : setInterval(updateElapsed, 1000);

  const historyKey = "agentBotTurnPreview";
  const turnId = document.body.dataset.turnId;
  const disclosureStates = new Map();
  const restoredDisclosures = new WeakSet();
  try {
    const saved = window.history?.state?.[historyKey];
    if (saved?.turnId === turnId && Array.isArray(saved.details)) {
      for (const entry of saved.details) {
        if (Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "boolean") disclosureStates.set(entry[0], entry[1]);
      }
    }
  } catch {}
  const saveDisclosures = () => {
    for (const details of content.querySelectorAll("details[data-activity-id]")) {
      disclosureStates.set(details.dataset.activityId, details.hasAttribute("open"));
    }
    try {
      window.history?.replaceState({ ...window.history.state,
        [historyKey]: { turnId, details: Array.from(disclosureStates) } }, "");
    } catch {}
  };
  const restoreDisclosures = () => {
    for (const details of content.querySelectorAll("details[data-activity-id]")) {
      if (restoredDisclosures.has(details)) continue;
      restoredDisclosures.add(details);
      const open = disclosureStates.get(details.dataset.activityId);
      if (typeof open === "boolean") details.toggleAttribute("open", open);
    }
  };

  const { nodeKey, patchNode, patchMarkup } = window.agentBotLiveMarkup;
  const detailStates = new WeakMap();
  const detailState = (details) => {
    if (!detailStates.has(details)) detailStates.set(details, {});
    return detailStates.get(details);
  };
  const loadDetails = async (details, retry = false) => {
    if (!details.open || !details.isConnected) return;
    const state = detailState(details);
    const revision = details.dataset.detailRevision;
    if (state.loadedRevision === revision) state.loadedFor = revision;
    if (state.pending || state.loadedFor === revision || (!retry && state.failedRevision === revision)) return;
    const body = details.querySelector("[data-detail-body]");
    const target = details.querySelector("[data-detail-content]");
    const message = details.querySelector("[data-detail-message]");
    if (!body || !target || !message) return;
    const controller = new AbortController();
    const request = { controller, revision };
    state.pending = request;
    state.failedRevision = undefined;
    body.setAttribute("aria-busy", "true");
    message.textContent = state.loadedRevision ? "" : labels.loading;
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const url = new URL(eventsUrl, window.location.href);
      url.searchParams.delete("events");
      url.searchParams.set("detail", details.dataset.detailKey);
      if (state.cursor !== undefined) url.searchParams.set("detailAfter", String(state.cursor));
      const response = await workspaceClient.fetch(url, { signal: controller.signal, cache: "no-store" });
      if (!response.ok) throw new Error("Detail HTTP " + response.status);
      const result = renderTurnDetail(await response.json());
      if (result.key !== details.dataset.detailKey || typeof result.content !== "string" || typeof result.revision !== "string") throw new Error("Invalid detail response");
      if (state.pending !== request || !details.open || !details.isConnected) return;
      if (details.dataset.detailRevision !== revision && result.revision !== details.dataset.detailRevision) return;
      const positions = Array.from(target.querySelectorAll("[data-scroll-id]"), (item) => [item, item.scrollLeft, item.scrollTop]);
      if (typeof result.outputAppend === "string") {
        const output = target.querySelector(".tool-output:not(.error-output)");
        if (!output) throw new Error("Output delta without a loaded body");
        output.append(document.createTextNode(result.outputAppend));
        const footer = target.querySelector(".tool-footer");
        if (footer && result.footer) patchMarkup(footer, result.footer);
      } else patchMarkup(target, result.content);
      state.cursor = result.cursor;
      window.agentBotDiagrams?.scan();
      for (const [item, left, top] of positions) { if (item.isConnected) { item.scrollLeft = left; item.scrollTop = top; } }
      state.loadedRevision = result.revision;
      state.loadedFor = details.dataset.detailRevision;
      message.textContent = "";
      updateElapsed();
    } catch {
      if (state.pending !== request || !details.open || !details.isConnected) return;
      state.cursor = undefined;
      state.failedRevision = revision;
      message.textContent = labels.loadFailed;
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = labels.retry;
      button.addEventListener("click", () => { void loadDetails(details, true); });
      message.append(button);
    } finally {
      clearTimeout(timeout);
      if (state.pending === request) {
        state.pending = undefined;
        body.removeAttribute("aria-busy");
        if (details.dataset.detailRevision !== revision) void loadDetails(details);
      }
    }
  };
  content.addEventListener("toggle", (event) => {
    const details = event.target;
    if (details.matches?.("details[data-activity-id]")) saveDisclosures();
    if (!details.matches?.("details[data-detail-key]")) return;
    if (details.open) { void loadDetails(details, true); return; }
    const state = detailState(details);
    state.pending?.controller.abort();
    state.pending = undefined;
    details.querySelector("[data-detail-body]")?.removeAttribute("aria-busy");
    const message = details.querySelector("[data-detail-message]");
    if (message) message.textContent = "";
  }, true);
  const refreshDetails = () => {
    restoreDisclosures();
    for (const details of content.querySelectorAll("details[data-detail-key][open]")) void loadDetails(details);
  };
  window.addEventListener("pagehide", () => {
    saveDisclosures();
    source?.close();
    source = undefined;
    clearInterval(clock);
    clock = undefined;
    for (const details of content.querySelectorAll("details[data-detail-key]")) {
      const state = detailStates.get(details);
      state?.pending?.controller.abort();
      if (state) state.pending = undefined;
      details.querySelector("[data-detail-body]")?.removeAttribute("aria-busy");
    }
  });
  let previousContent;
  let previousMetadata;
  const applySnapshot = (update) => {
    const contentChanged = update.content !== previousContent;
    const scrollPositions = new Map(Array.from(contentChanged ? content.querySelectorAll("[data-scroll-id]") : [], (item) => [item.dataset.scrollId, [item.scrollLeft, item.scrollTop]]));
    const top = window.scrollY;
    const maxTop = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    const atBottom = maxTop - top <= 32;
    if (contentChanged) {
      patchMarkup(content, update.content);
      window.agentBotDiagrams.scan();
      previousContent = update.content;
    }
    if (update.metadata !== previousMetadata) {
      patchMarkup(metadata, update.metadata);
      previousMetadata = update.metadata;
    }
    status.textContent = update.statusLabel;
    status.className = "status " + update.status;
    for (const item of content.querySelectorAll("[data-scroll-id]")) {
      const position = scrollPositions.get(item.dataset.scrollId);
      if (position) { item.scrollLeft = position[0]; item.scrollTop = position[1]; }
    }
    updateElapsed();
    refreshDetails();
    if (!contentChanged) return;
    requestAnimationFrame(() => {
      const nextMaxTop = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      window.scrollTo(0, atBottom ? nextMaxTop : Math.min(top, nextMaxTop));
    });
  };

  const applyPatch = (update) => {
    const template = document.createElement("template");
    template.innerHTML = update.content;
    const incoming = template.content;
    const timeline = content.querySelector('[data-preview-key="timeline"]');
    const nextTimeline = incoming.querySelector('[data-preview-key="timeline"]');
    for (const id of update.removed || []) {
      for (const node of timeline.children) if (node.dataset.activity === id || node.dataset.activityId === id) node.remove();
    }
    for (const node of Array.from(nextTimeline.children)) {
      const id = node.dataset.activity || node.dataset.activityId;
      if (!id) continue;
      timeline.querySelector(".empty")?.remove();
      const current = Array.from(timeline.children).find((item) => (item.dataset.activity || item.dataset.activityId) === id);
      if (current) patchNode(current, node);
      else {
        const nextId = update.before?.[id];
        const anchor = Array.from(timeline.children).find((child) => (child.dataset.activity || child.dataset.activityId) === nextId);
        timeline.insertBefore(node, anchor || null);
      }
    }
    timeline.hidden = !timeline.children.length;
    const incomingKeys = new Set(Array.from(incoming.children, (node) => node.dataset.previewKey));
    for (const node of Array.from(incoming.children)) {
      const key = nodeKey(node);
      if (node.dataset.previewKey === "timeline" || !key) continue;
      const current = Array.from(content.children).find((item) => nodeKey(item) === key);
      if (current) patchNode(current, node);
      else {
        const result = content.querySelector('[data-preview-key="result"]');
        content.insertBefore(node, node.dataset.activityId === "turn:files-summary" ? result : null);
      }
    }
    for (const key of ["approval", "error", "plan", "result"]) {
      if (!incomingKeys.has(key)) content.querySelector('[data-preview-key="' + key + '"]')?.remove();
    }
    patchMarkup(metadata, update.metadata);
    status.textContent = update.statusLabel;
    status.className = "status " + update.status;
    window.agentBotDiagrams.scan();
    refreshDetails();
    updateElapsed();
  };
  const connect = () => {
    if (terminal || source) return;
    const resumeUrl = eventCursor ? new URL(eventsUrl, window.location.href) : undefined;
    if (resumeUrl) resumeUrl.searchParams.set("after", eventCursor);
    const connection = workspaceClient.events(resumeUrl?.toString() ?? eventsUrl);
    source = connection;
    connection.addEventListener("patch", (event) => {
      if (source !== connection) return;
      try {
        const update = renderTurnUpdate(JSON.parse(event.data));
        applyPatch(update);
        eventCursor = event.lastEventId || eventCursor;
        live.textContent = update.terminal ? "" : labels.live;
        live.className = update.terminal ? "live terminal" : "live connected";
        if (update.terminal) { terminal = true; connection.close(); clearInterval(clock); }
      } catch { live.textContent = labels.waitingForUpdates; }
    });
    connection.addEventListener("update", (event) => {
      if (source !== connection) return;
      try {
        const update = renderTurnUpdate(JSON.parse(event.data));
        if (typeof update.content !== "string" || typeof update.metadata !== "string") return;
        applySnapshot(update);
        eventCursor = event.lastEventId || eventCursor;
        live.textContent = update.terminal ? "" : labels.live;
        live.className = update.terminal ? "live terminal" : "live connected";
        if (update.terminal) { terminal = true; connection.close(); clearInterval(clock); }
      } catch {
        live.textContent = labels.waitingForUpdates;
        live.className = "live";
      }
    });
    connection.addEventListener("unavailable", () => {
      if (source !== connection) return;
      live.textContent = labels.unavailable;
      live.className = "live disconnected";
    });
    connection.onerror = () => {
      if (source !== connection) return;
      live.textContent = labels.reconnecting;
      live.className = "live disconnected";
    };
  };
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted) return;
    updateElapsed();
    refreshDetails();
    if (!terminal && clock === undefined) clock = setInterval(updateElapsed, 1000);
    connect();
  });
  refreshDetails();
  connect();
}



function rebaseResources(resources) {
  const files = Object.fromEntries(Object.entries(resources.files).map(([key, file]) => [key, { ...file,
    url: file.url ? workspaceClient.resource(file.url) : undefined, diff: file.diff ? workspaceClient.resource(file.diff) : undefined }]));
  const references = Object.fromEntries(Object.entries(resources.references).map(([kind, values]) => [kind,
    Object.fromEntries(Object.entries(values).map(([key, attributes]) => {
      if (!attributes) return [key, null];
      const next = {...attributes}, name = kind === 'image' ? 'src' : 'href';
      if (next[name] && (kind === 'image' || !/^[a-z][a-z0-9+.-]*:/iu.test(next[name]) || workspaceClient.acceptsResource(new URL(next[name], location.href).origin))) next[name] = workspaceClient.resource(next[name]);
      return [key, next];
    }))]));
  return {...resources, files, references};
}
function renderTurnUpdate(data) {
  if (!data.state) return data;
  return {...renderTurnPreviewSnapshot(data.state, rebaseResources(data.resources), data.language, {deferDetails:true}),
    terminal: data.terminal, removed: data.removed, before: data.before};
}
function renderTurnDetail(data) {
  if (data.document) {
    const value = data.document;
    const result = renderTurnPreviewDetail(value.state, data.key, rebaseResources(value.resources), value.language);
    if (!result) throw new Error('Turn detail no longer exists.');
    return {...result, cursor:data.cursor};
  }
  return data.tool ? {...data, footer:renderToolFooter(data.tool, data.characters, data.language)} : data;
}
import { previewData } from './client/PreviewData.js';
const bootstrap = document.getElementById('page-bootstrap');
if (bootstrap) {
  void previewData(bootstrap).then(input => {
  const urls = [input.eventsUrl, ...Object.values(input.resources.files).flatMap(file => [file.url, file.diff])];
  return prepareConnection(urls).then(() => {
    document.documentElement.lang = input.language === 'zh' ? 'zh-CN' : 'en';
    document.body.dataset.turnId = input.state.turnId;
    document.body.dataset.terminal = String(input.terminal);
    document.body.dataset.eventsUrl = workspaceClient.resource(input.eventsUrl);
    if (input.diagramScriptPath) document.body.dataset.diagramScript = workspaceClient.resource(input.diagramScriptPath);
    document.body.innerHTML = renderTurnPreviewBody({...input, resources:rebaseResources(input.resources)});
    mountTurnPreview(); window.agentBotDiagrams?.scan();
    });
  }).catch(error => { document.body.textContent = error.message; });
} else mountTurnPreview();
