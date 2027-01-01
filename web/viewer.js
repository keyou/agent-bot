import "../assets/file-preview.css";
import "./shared/file-icons.css";
import './viewer.css';
import './fonts.css';
import './shared/diagrams.css';
import './shared/math.css';
import './shared/diff.css';
import './shared/syntax.css';
import './csv.css';
import { workspaceClient } from './client/WorkspaceClient.js';
import { prepareConnection } from './client/prepare-connection.js';
import { renderViewerBody, renderViewerMetadata } from '../src/rendering/ViewerPage.js';
import { renderFileDocument } from '../src/rendering/FileDocument.js';
import { mountMarkdownStream } from '../assets/markdown-stream.js';
import "./preview.js";
function mountViewer(initial) {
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
  let archive = FilePreview.mount(content);
  const mountStreams = snapshot => {
    if (!eventsUrl || snapshot?.kind !== 'panels') return;
    for (const panel of snapshot.panels) {
      const {page} = panel.document;
      if (!page) continue;
      const root = content.querySelector(panel.view === 'code' ? 'pre.code > code' : '.markdown-body');
      mountMarkdownStream(root,page,{
        render:chunk => renderFileDocument(chunk,url => workspaceClient.resource(url)),
        load:async (line,controller) => {
          const url = new URL(eventsUrl,location.href);
          url.searchParams.delete('events');
          url.searchParams.set('segment',panel.view);
          url.searchParams.set('line',String(line));
          const response = await workspaceClient.fetch(url,{signal:controller.signal,cache:'no-store'});
          if (!response.ok) throw new Error('HTTP '+response.status);
          return response.json();
        }
      });
    }
  };
  mountStreams(initial);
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
    const lineNumber = /^L(\d+)$/.exec(id)?.[1];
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
  if (/^#L\d+$/u.test(window.location.hash)) document.body.dataset.viewMode = "code";
  syncViewMode();
  updateHeaderOffset();
  if (typeof ResizeObserver === "function") {
    new ResizeObserver(updateHeaderOffset).observe(header);
  }
  window.addEventListener("hashchange", () => {
    if (/^#L\d+$/u.test(window.location.hash)) setViewMode("code");
    else requestAnimationFrame(positionHashTarget);
  });
  requestAnimationFrame(positionInitialContent);
  if (!eventsUrl) return;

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
  const replaceContent = (nextContent, nextMetadata, snapshot) => {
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
    archive?.cancel();
    content.replaceChildren(template.content);
    archive = FilePreview.mount(content);
    mountStreams(snapshot);
    metadata.innerHTML = nextMetadata;
    syncViewMode();
    window.agentBotDiagrams.scan();
    for (const [panel, left, top] of diagramScroll) { panel.scrollLeft = left; panel.scrollTop = top; }
    highlightHashTarget();
    restoreScroll(top, left, atBottom, codeScrollLeft, tablePositions);
  };

  const source = workspaceClient.events(eventsUrl);
  source.addEventListener("update", (event) => {
    try {
      const update = JSON.parse(event.data);
      if (update.document && Array.isArray(update.metadata)) {
        update.content = renderFileDocument(update.document, url => workspaceClient.resource(url));
        update.metadata = renderViewerMetadata(update.metadata);
      }
      if (typeof update.content === "string" && typeof update.metadata === "string") {
        if (viewSwitch) viewSwitch.hidden = !update.viewMode;
        replaceContent(update.content, update.metadata, update.document);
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
}



import { previewData } from './client/PreviewData.js';
const bootstrap = document.getElementById('page-bootstrap');
if (bootstrap) {
  void previewData(bootstrap).then(input => {
  return prepareConnection([input.eventsUrl, ...input.actions.map(action => action.href)]).then(() => {
    document.title = input.title + ' · Agent Bot';
    document.body.dataset.viewMode = input.viewMode ? 'rendered' : '';
    if (input.eventsUrl) document.body.dataset.eventsUrl = workspaceClient.resource(input.eventsUrl);
    if (input.diagramScriptPath) document.body.dataset.diagramScript = workspaceClient.resource(input.diagramScriptPath);
    document.body.innerHTML = renderViewerBody(input, url => workspaceClient.resource(url));
    mountViewer(input.document); window.agentBotDiagrams?.scan();
    });
  }).catch(error => { document.body.textContent = error.message; });
} else mountViewer();
