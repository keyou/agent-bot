/// <reference lib="dom" />
import { browserStream, settleStream } from "./BrowserStream.js";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { parseHTML } from "linkedom";
import { describe, expect, test, vi } from "vitest";
import type { TurnViewState } from "../../src/presentation/turnViewTypes.js";
import { reduceTurnEvent } from "../../src/presentation/TurnStateReducer.js";
import {
  renderTurnPreviewPage,
  renderTurnPreviewSnapshot,
  renderTurnPreviewPatch,
  renderTurnPreviewDetail,
  TURN_PREVIEW_CLIENT_SCRIPT,
} from "./TurnPresentation.js";

const imagePath = path.resolve("preview/image.png");
const localFileUrl = (filePath: string) => `https://viewer.test/preview/image?path=${encodeURIComponent(filePath)}`;

function previewHistory(state: unknown = null) {
  const history = { state, replaceState: vi.fn((next: unknown, _title: string) => { history.state = structuredClone(next); }) };
  return history;
}

function initialState(): TurnViewState {
  return {
    sessionId: "session", turnId: "turn", startedAt: 1_000, status: "running",
    prompt: "Inspect this image.", assistantText: "", plan: [],
    completedTools: [], failedTools: [], fileSummary: [],
    activities: [{ kind: "tool", id: "tool:image", tool: {
      id: "tool:image", kind: "image", title: "Screenshot", status: "running", imagePath, startedAt: 1_000,
    } }],
  };
}

async function startClient(initial = initialState(), lazy = false, options: {
  clipboard?: { writeText: (text: string) => Promise<void> };
  legacyCopy?: (text: string) => boolean;
  language?: "zh" | "en";
  history?: { state: unknown; replaceState: (next: unknown, title: string) => void };
} = {}) {
  let current = initial;
  const { document } = parseHTML(renderTurnPreviewPage({
    state: initial, eventsUrl: "/turn-events", scriptPath: "/client.js", localFileUrl, language: options.language,
  }));
  if (!lazy) document.getElementById("turn-content")!.innerHTML = renderTurnPreviewSnapshot(initial, localFileUrl, options.language).content;
  const detailsPrototype = Object.getPrototypeOf(document.createElement("details"));
  Object.defineProperty(detailsPrototype, "open", { configurable: true,
    get(this: Element) { return this.hasAttribute("open"); },
    set(this: Element, open: boolean) { this.toggleAttribute("open", open); },
  });
  const requests: Array<{ key: string; signal: AbortSignal }> = [];
  const fetchDetail = vi.fn(async (url: URL, options: { signal: AbortSignal }) => {
    const key = url.searchParams.get("detail")!;
    requests.push({ key, signal: options.signal });
    const detail = renderTurnPreviewDetail(current, key, localFileUrl);
    return { ok: Boolean(detail), status: detail ? 200 : 404, json: async () => detail };
  });
  const network = browserStream("https://viewer.test/turn", (url, init) => fetchDetail(url, init as { signal: AbortSignal }));
  const { close, connections, emit } = network;
  const frames: Array<() => void> = [];
  let timerId = 0;
  const setInterval = vi.fn((_callback: () => void, _delay: number) => ++timerId);
  const clearInterval = vi.fn();
  const scrollTo = vi.fn();
  const pageListeners = new Map<string, Array<(event: { persisted: boolean }) => void>>();
  const history = options.history ?? previewHistory();
  const window = { location: new URL("https://viewer.test/turn"), history, scrollY: 120, innerHeight: 600, scrollTo,
    addEventListener: vi.fn((name: string, callback: (event: { persisted: boolean }) => void) => {
      const callbacks = pageListeners.get(name) ?? []; callbacks.push(callback); pageListeners.set(name, callbacks);
    }),
    navigator: { clipboard: options.clipboard } };
  const blobs = new Map<string, Blob>();
  const createObjectURL = vi.fn((blob: Blob) => {
    const url = "blob:answer-" + blobs.size;
    blobs.set(url, blob);
    return url;
  });
  const revokeObjectURL = vi.fn((url: string) => { blobs.delete(url); });
  class PreviewURL extends URL {
    static override createObjectURL = createObjectURL;
    static override revokeObjectURL = revokeObjectURL;
  }
  const downloads: Array<{ filename: string; blob?: Blob }> = [];
  const createElement = document.createElement.bind(document);
  document.createElement = ((tag: string) => {
    const element = createElement(tag);
    if (tag === "a") element.click = () => {
      downloads.push({ filename: element.getAttribute("download") ?? "", blob: blobs.get(element.getAttribute("href") ?? "") });
    };
    if (tag === "textarea") {
      Object.assign(element, { select: vi.fn(), setSelectionRange: vi.fn() });
    }
    return element;
  }) as typeof document.createElement;
  const legacyCopy = vi.fn(() => options.legacyCopy?.(document.querySelector("textarea")?.value ?? "") ?? false);
  Object.assign(document, { execCommand: legacyCopy });
  Object.defineProperty(document.documentElement, "scrollHeight", { value: 2_000, configurable: true });
  runInNewContext(TURN_PREVIEW_CLIENT_SCRIPT, Object.assign(window, {
    ...network.globals, self: window, document, window, setInterval, clearInterval, setTimeout, clearTimeout, AbortController, Date,
    URL: PreviewURL, Blob, TextEncoder, TextDecoder, atob, btoa,
    requestAnimationFrame: (callback: () => void) => frames.push(callback),
  }));
  const element = <T extends Element = HTMLElement>(selector: string): T => {
    const found = document.querySelector<T>(selector);
    if (!found) throw new Error(`Missing element: ${selector}`);
    return found;
  };
  const update = async (state: TurnViewState) => {
    current = state;
    await emit("update", { data: JSON.stringify(renderTurnPreviewSnapshot(state, localFileUrl, "zh", { deferDetails: lazy })) });
    expect(element("#turn-live").className).toBe(state.status === "completed" ? "live terminal" : "live connected");
  };
  const flushFrames = () => { for (const callback of frames.splice(0)) callback(); };
  const toggle = (selector: string, open: boolean) => {
    const details = element<HTMLDetailsElement>(selector);
    Object.defineProperty(details, "open", { configurable: true, get: () => details.hasAttribute("open") });
    details.toggleAttribute("open", open);
    details.dispatchEvent(new document.defaultView!.Event("toggle", { bubbles: true }));
  };
  const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
  const pageEvent = async (name: string, persisted = true) => { for (const callback of pageListeners.get(name) ?? []) callback({ persisted }); await settleStream(); };
  await settleStream();
  return { document, element, update, flushFrames, close, setInterval, clearInterval, scrollTo, window, emit, requests, fetchDetail, toggle, settle,
    history, connections, pageEvent,
    downloads, createObjectURL, revokeObjectURL, legacyCopy };

}

describe("Turn Preview incremental client", () => {
  test.each(["running", "completed"] as const)("restores open and closed file lists after returning to a reloaded %s preview", async (status) => {
    const input = { ...initialState(), status, fileSummary: [{ path: path.resolve("preview/changed.ts"), additions: 5 }] };
    const history = previewHistory({ unrelated: "preserved" });
    const first = await startClient(input, true, { history });
    first.toggle(".files-summary", true);
    await first.settle();
    await first.pageEvent("pagehide", false);
    expect(history.state).toMatchObject({ unrelated: "preserved" });
    expect(JSON.stringify(history.state)).not.toContain("changed.ts");

    const returned = await startClient(input, true, { history });
    await returned.settle();
    expect(returned.element(".files-summary").hasAttribute("open")).toBe(true);
    expect(returned.element(".files-summary .file-link").textContent).toContain("changed.ts");
    expect(returned.requests.map((request) => request.key)).toEqual(["files"]);
    expect(returned.element(".tool-step").hasAttribute("open")).toBe(false);
    returned.toggle(".files-summary", false);
    await returned.pageEvent("pagehide", false);

    const closed = await startClient(input, true, { history });
    await closed.settle();
    expect(closed.element(".files-summary").hasAttribute("open")).toBe(false);
    expect(closed.requests).toHaveLength(0);
    expect(closed.document.querySelector(".file-link")).toBeNull();
  });

  test("keeps disclosure preferences within their Turn and history entry", async () => {
    const input = { ...initialState(), fileSummary: [{ path: "changed.ts" }] };
    const first = await startClient(input, true);
    first.toggle(".files-summary", true);
    await first.settle();
    const otherTurn = await startClient({ ...input, turnId: "other-turn" }, true, { history: first.history });
    const freshEntry = await startClient(input, true);
    for (const client of [otherTurn, freshEntry]) {
      expect(client.element(".files-summary").hasAttribute("open")).toBe(false);
      expect(client.requests).toHaveLength(0);
    }
  });

  test.each(["update", "patch"] as const)("restores saved file-list expansion arriving later via %s without undoing later user toggles", async (event) => {
    const history = previewHistory({ agentBotTurnPreview: { turnId: "turn", details: [["turn:files-summary", true]] } });
    const initial = initialState();
    const client = await startClient(initial, true, { history });
    expect(client.document.querySelector(".files-summary")).toBeNull();
    const next = { ...initial, fileSummary: [{ path: "changed.ts" }] };
    const publish = async (state: TurnViewState) => {
      if (event === "update") await client.update(state);
      else await client.emit("patch", { data: JSON.stringify(renderTurnPreviewPatch(state, new Set(), new Set(), localFileUrl, "zh")) });
    };
    await publish(next);
    await client.settle();
    expect(client.element(".files-summary").hasAttribute("open")).toBe(true);
    expect(client.fetchDetail).toHaveBeenCalledTimes(1);
    client.toggle(".files-summary", false);
    await publish({ ...next, totalTokens: 50 });
    await client.settle();
    expect(client.element(".files-summary").hasAttribute("open")).toBe(false);
    expect(client.fetchDetail).toHaveBeenCalledTimes(1);
  });

  test("restores tool and reasoning disclosures through the same history state", async () => {
    const initial = initialState();
    initial.reasoningItems = [{ itemId: "r1", summary: ["**Checking image**"], content: ["Look at the image."] }];
    const first = await startClient(initial, true);
    first.toggle(".reasoning-step", true);
    first.toggle(".tool-step", true);
    await first.settle();
    await first.pageEvent("pagehide");
    const returned = await startClient(initial, true, { history: first.history });
    await returned.settle();
    expect(returned.element(".reasoning-step").hasAttribute("open")).toBe(true);
    expect(returned.element(".tool-step").hasAttribute("open")).toBe(true);
    expect(returned.requests.map((request) => request.key).sort()).toEqual(["reasoning:r1", "tool:tool:image"]);
    expect(returned.element(".tool-image img")).toBeDefined();
  });

  test.each(["read", "write"] as const)("continues lazy loading and live updates when history %s is unavailable", async (failure) => {
    const history = previewHistory();
    if (failure === "read") Object.defineProperty(history, "state", { get: () => { throw new Error("History denied"); } });
    else history.replaceState.mockImplementation(() => { throw new Error("History denied"); });
    const initial = { ...initialState(), fileSummary: [{ path: path.resolve("preview/changed.ts") }] };
    const client = await startClient(initial, true, { history });
    client.toggle(".files-summary", true);
    await client.settle();
    expect(client.element(".files-summary .file-link")).toBeDefined();
    await client.update({ ...initial, totalTokens: 10 });
    expect(client.element(".files-summary").hasAttribute("open")).toBe(true);
    await client.pageEvent("pagehide");
    await client.pageEvent("pageshow");
    expect(client.connections).toHaveLength(2);
  });

  test("ignores malformed stored disclosure values", async () => {
    const history = previewHistory({ agentBotTurnPreview: { turnId: "turn", details: [null, true, {}, ["turn:files-summary", "yes"]] } });
    const client = await startClient({ ...initialState(), fileSummary: [{ path: "changed.ts" }] }, true, { history });
    expect(client.element(".files-summary").hasAttribute("open")).toBe(false);
    expect(client.fetchDetail).not.toHaveBeenCalled();
  });

  test("keeps loaded disclosures and reconnects live updates on repeated back-forward cache returns", async () => {
    const input = { ...initialState(), fileSummary: [{ path: path.resolve("preview/changed.ts") }] };
    const client = await startClient(input, true);
    client.toggle(".files-summary", true);
    await client.settle();
    const list = client.element(".files-summary");
    const link = client.element(".file-link");
    await client.pageEvent("pageshow", false);
    expect(client.connections).toHaveLength(1);
    for (let round = 1; round <= 2; round += 1) {
      const previous = client.connections.at(-1)!;
      await client.pageEvent("pagehide");
      expect(client.clearInterval).toHaveBeenCalledTimes(round);
      await client.pageEvent("pageshow");
      await client.pageEvent("pageshow");
      expect(client.connections).toHaveLength(round + 1);
      expect(client.setInterval).toHaveBeenCalledTimes(round + 1);
      await previous.emit("unavailable", { data: "" });
      await previous.fail();
      expect(client.element("#turn-live").className).toBe("live connected");
      await client.update({ ...input, totalTokens: round * 10 });
      expect(client.element(".files-summary")).toBe(list);
      expect(list.hasAttribute("open")).toBe(true);
      expect(client.element(".file-link")).toBe(link);
    }
    expect(client.requests).toHaveLength(1);
  });

  test.each(["update", "patch"] as const)("resumes the last applied %s cursor after a back-forward cache return", async (event) => {
    const initial = initialState();
    const client = await startClient(initial, true);
    const update = event === "update" ? renderTurnPreviewSnapshot(initial, localFileUrl, "zh", { deferDetails: true })
      : renderTurnPreviewPatch(initial, new Set(), new Set(), localFileUrl, "zh");
    await client.emit(event, { data: JSON.stringify(update), lastEventId: "42" });
    await client.pageEvent("pagehide");
    await client.pageEvent("pageshow");
    expect(new URL(client.connections.at(-1)!.url).searchParams.get("after")).toBe("42");
  });

  test.each([true, false])("does not reopen a completed Turn's stream or timer on cache return (completed at load: %s)", async (atLoad) => {
    const input = initialState();
    const client = await startClient(atLoad ? { ...input, status: "completed" } : input, true);
    if (!atLoad) await client.update({ ...input, status: "completed" });
    const count = client.connections.length;
    const timers = client.setInterval.mock.calls.length;
    await client.pageEvent("pagehide");
    await client.pageEvent("pageshow");
    expect(client.connections).toHaveLength(count);
    expect(client.setInterval).toHaveBeenCalledTimes(timers);
  });

  test("aborts pending details on leave and retries them after a cache return without a spurious error", async () => {
    const client = await startClient(initialState(), true);
    client.fetchDetail.mockImplementationOnce(async (_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(new Error("Aborted")), { once: true });
    }));
    client.toggle(".tool-step", true);
    await client.pageEvent("pagehide");
    await client.settle();
    expect(client.element("[data-detail-message]").textContent).not.toContain("加载失败");
    await client.pageEvent("pageshow");
    await client.settle();
    expect(client.fetchDetail).toHaveBeenCalledTimes(2);
    expect(client.element(".tool-image img")).toBeDefined();
    expect(client.element("[data-detail-body]").hasAttribute("aria-busy")).toBe(false);
  });

  test.each(["update", "patch"] as const)("adds a disclosure only when a reasoning body arrives via %s", async (event) => {
    const initial = initialState();
    initial.reasoningItems = [{ itemId: "r1", summary: ["**Reading build log**"], content: [" "] }];
    let current = initial;
    const client = await startClient(initial, true);
    client.fetchDetail.mockImplementation(async (url) => {
      const detail = renderTurnPreviewDetail(current, url.searchParams.get("detail")!, localFileUrl);
      return { ok: Boolean(detail), status: detail ? 200 : 404, json: async () => detail };
    });
    const selector = '[data-activity-id="reasoning:r1"]';
    const tool = client.element(".tool-step");
    expect(client.element(selector).tagName).toBe("ARTICLE");
    expect(client.element(selector).hasAttribute("data-detail-key")).toBe(false);
    expect(client.document.querySelector(`${selector} summary`)).toBeNull();
    expect(client.fetchDetail).not.toHaveBeenCalled();

    const publish = async (content: string[]) => {
      current = { ...initial, reasoningItems: [{ ...initial.reasoningItems![0]!, content }] };
      if (event === "update") await client.update(current);
      else await client.emit("patch", { data: JSON.stringify(renderTurnPreviewPatch(
        current, new Set(["reasoning:r1"]), new Set(), localFileUrl, "zh",
      )) });
    };
    await publish(["The build finished successfully."]);
    const details = client.element(selector);
    expect(details.tagName).toBe("DETAILS");
    expect(client.document.querySelectorAll(selector)).toHaveLength(1);
    expect(client.fetchDetail).not.toHaveBeenCalled();
    client.toggle(selector, true);
    await client.settle();
    expect(client.fetchDetail).toHaveBeenCalledTimes(1);
    expect(client.element(`${selector} .reasoning-part`).textContent).toContain("The build finished successfully.");

    await publish(["The build finished successfully. All checks passed."]);
    await client.settle();
    expect(client.element(selector)).toBe(details);
    expect(details.hasAttribute("open")).toBe(true);
    expect(client.fetchDetail).toHaveBeenCalledTimes(2);
    expect(client.element(`${selector} .reasoning-part`).textContent).toContain("All checks passed.");

    await publish([]);
    await client.settle();
    expect(client.element(selector).tagName).toBe("ARTICLE");
    expect(client.element(`${selector} .reasoning-title`).textContent).toBe("💭 Reading build log");
    expect(client.document.querySelector(`${selector} summary, ${selector} [data-detail-body]`)).toBeNull();
    expect(client.fetchDetail).toHaveBeenCalledTimes(2);
    expect(client.element(".tool-step")).toBe(tool);
  });

  test.each(["update", "patch"] as const)("retains command approval expansion and scroll during live %s updates", async (event) => {
    const initial = initialState();
    initial.status = "waiting_for_approval";
    initial.activities = [];
    initial.approval = { id: "a1", title: "command", command: "Get-Content file.txt", reason: "Read files", options: [] };
    const client = await startClient(initial);
    const details = client.element(".approval-details");
    client.toggle(".approval-details", true);
    const command = client.element(".approval-details pre");
    command.scrollLeft = 27;
    command.scrollTop = 42;
    const update = async (state: TurnViewState) => {
      if (event === "update") await client.update(state);
      else await client.emit("patch", { data: JSON.stringify(renderTurnPreviewPatch(state, new Set(), new Set(), localFileUrl, "zh")) });
      client.flushFrames();
    };
    await update({ ...initial, approval: { ...initial.approval, reason: "Read files before the next step" } });
    expect(client.element(".approval-details")).toBe(details);
    expect(details.hasAttribute("open")).toBe(true);
    expect(client.element(".approval-details pre")).toBe(command);
    expect([command.scrollLeft, command.scrollTop]).toEqual([27, 42]);
    await update({ ...initial, approval: { ...initial.approval, id: "a2", command: "git status" } });
    expect(client.element(".approval-details").hasAttribute("open")).toBe(false);
    expect(client.element(".approval-details pre").textContent).toBe("git status");
    await update({ ...initial, status: "running", approval: undefined });
    expect(client.document.querySelector('[data-preview-key="approval"]')).toBeNull();
  });

  test("copies raw Markdown and downloads an exact UTF-8 .md file from an already completed page", async () => {
    const markdown = '\n# 结果 👋\r\n\r\n**bold**\n|a|b|\n|-|-|\n|1|2|\n[原链接](dir/file.md)\n\n    code\n<script>alert("text")</script>\n';
    const writeText = vi.fn(async () => undefined);
    const client = await startClient({ ...initialState(), status: "completed", finalResponse: markdown }, false, { clipboard: { writeText } });
    expect(client.connections.length).toBe(0);
    client.element<HTMLButtonElement>('[data-answer-action="copy"]').click();
    await client.settle();
    expect(writeText).toHaveBeenCalledExactlyOnceWith(markdown);
    expect(client.legacyCopy).not.toHaveBeenCalled();
    expect(client.element("[data-answer-feedback]").textContent).toBe("已复制 Markdown");
    client.element('[data-answer-action="download"] path')
      .dispatchEvent(new client.document.defaultView!.Event("click", { bubbles: true }));
    await client.settle();
    expect(client.downloads).toHaveLength(1);
    expect(client.downloads[0]?.filename).toBe("turn-turn.md");
    expect(client.downloads[0]?.blob?.type).toBe("text/markdown;charset=utf-8");
    expect(await client.downloads[0]?.blob?.text()).toBe(markdown);
    expect(client.document.querySelector('a[download]')).toBeNull();
    expect(client.element("[data-answer-feedback]").textContent).toBe("已开始下载");
    await vi.waitFor(() => expect(client.revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:answer-0"), { timeout: 3_000 });
  });

  test.each(["unavailable", "denied"])("falls back to legacy copy when clipboard access is %s", async (mode) => {
    const markdown = "**HTTP LAN preview**\r\n中文";
    const legacyCopy = vi.fn(() => true);
    const client = await startClient({ ...initialState(), status: "completed", finalResponse: markdown }, false, {
      clipboard: mode === "denied" ? { writeText: vi.fn(async () => { throw new Error("Denied"); }) } : undefined,
      legacyCopy,
    });
    client.element<HTMLButtonElement>('[data-answer-action="copy"]').click();
    await client.settle();
    expect(legacyCopy).toHaveBeenCalledExactlyOnceWith(markdown);
    expect(client.legacyCopy).toHaveBeenCalledExactlyOnceWith("copy");
    expect(client.document.querySelector("textarea")).toBeNull();
    expect(client.element("[data-answer-feedback]").textContent).toBe("已复制 Markdown");
  });

  test("ignores duplicate copy clicks while pending and preserves leading BOMs", async () => {
    const markdown = "\ufeff# Original Markdown\n";
    let resolveCopy: (() => void) | undefined;
    const writeText = vi.fn(() => new Promise<void>((resolve) => { resolveCopy = resolve; }));
    const client = await startClient({ ...initialState(), status: "completed", finalResponse: markdown }, false, { clipboard: { writeText } });
    const copy = client.element<HTMLButtonElement>('[data-answer-action="copy"]');
    copy.click();
    copy.click();
    expect(writeText).toHaveBeenCalledExactlyOnceWith(markdown);
    expect(copy.disabled).toBe(true);
    resolveCopy!();
    await client.settle();
    expect(copy.disabled).toBe(false);
    expect(client.element("[data-answer-feedback]").textContent).toBe("已复制 Markdown");
  });

  test("reports export failures and allows retries without claiming success", async () => {
    const legacyCopy = vi.fn(() => false);
    const client = await startClient({ ...initialState(), status: "completed", finalResponse: "# Answer" }, false, { legacyCopy, language: "en" });
    const copy = client.element<HTMLButtonElement>('[data-answer-action="copy"]');
    copy.click();
    await client.settle();
    expect(client.element("[data-answer-feedback]").textContent).toContain("Copy failed");
    expect(copy.disabled).toBe(false);
    expect(client.document.querySelector("textarea")).toBeNull();
    legacyCopy.mockReturnValue(true);
    copy.click();
    await client.settle();
    expect(client.element("[data-answer-feedback]").textContent).toBe("Markdown copied");

    client.createObjectURL.mockImplementationOnce(() => { throw new Error("Download blocked"); });
    const download = client.element<HTMLButtonElement>('[data-answer-action="download"]');
    download.click();
    await client.settle();
    expect(client.element("[data-answer-feedback]").textContent).toContain("Download failed");
    expect(download.disabled).toBe(false);
    expect(client.downloads).toHaveLength(0);
  });

  test.each(["update", "patch"] as const)("exports the latest final Markdown after a live %s without rebinding buttons", async (event) => {
    const initial = initialState();
    initial.assistantText = "Draft";
    const writeText = vi.fn(async () => undefined);
    const client = await startClient(initial, false, { clipboard: { writeText } });
    expect(client.document.querySelector("[data-answer-action]")).toBeNull();
    const update = async (finalResponse: string, completed = false) => {
      const next = { ...initial, status: completed ? "completed" as const : "running" as const, finalResponse };
      if (event === "update") await client.update(next);
      else await client.emit("patch", { data: JSON.stringify(renderTurnPreviewPatch(next, new Set(), new Set(), localFileUrl, "zh")) });
    };
    await update("**First answer**");
    const copy = client.element<HTMLButtonElement>('[data-answer-action="copy"]');
    copy.click();
    await client.settle();
    expect(writeText).toHaveBeenLastCalledWith("**First answer**");
    await update("# Corrected answer\n中文", true);
    expect(client.element('[data-answer-action="copy"]')).toBe(copy);
    copy.click();
    await client.settle();
    expect(writeText).toHaveBeenCalledTimes(2);
    expect(writeText).toHaveBeenLastCalledWith("# Corrected answer\n中文");
    expect(client.document.querySelectorAll("[data-answer-action]")).toHaveLength(2);
    client.element<HTMLButtonElement>('[data-answer-action="download"]').click();
    await client.settle();
    expect(await client.downloads[0]?.blob?.text()).toBe("# Corrected answer\n中文");
  });

  test.each(["update", "patch"] as const)("keeps a generic processing header across tool transitions via %s", async (event) => {
    const initial = initialState();
    const client = await startClient(initial);
    const header = client.element("#turn-status");
    expect(header.textContent).toBe("正在处理");
    for (const status of ["tool_running", "running", "tool_running", "completed"] as const) {
      const next = { ...initial, status };
      if (event === "update") {
        await client.update(next);
      } else {
        const patch = renderTurnPreviewPatch(next, new Set(), new Set(), localFileUrl, "zh");
        await client.emit("patch", { data: JSON.stringify(patch) });
      }
      client.flushFrames();
      expect(client.element("#turn-status")).toBe(header);
      expect(header.textContent).toBe(status === "completed" ? "已完成" : "正在处理");
      expect(header.classList.contains(status)).toBe(true);
    }
    expect(client.close).toHaveBeenCalled();
  });

  test("journal patches retain unchanged blocks, images and disclosures and append final sections once", async () => {
    const state = initialState();
    state.activities.unshift({ kind: "assistant", id: "commentary:old", text: "Old commentary" });
    const client = await startClient(state, true);
    client.toggle(".tool-step", true);
    await client.settle();
    const old = client.element('[data-activity="commentary:old"]');
    const image = client.element(".tool-image img");
    const next = structuredClone(state);
    next.activities.push({ kind: "assistant", id: "commentary:new", text: "New commentary" });
    next.fileSummary = [{ path: "changed.ts" }];
    next.finalResponse = "Final answer";
    next.status = "completed";
    const patch = renderTurnPreviewPatch(next, new Set(["commentary:new"]), new Set(), localFileUrl, "zh");
    await client.emit("patch", { data: JSON.stringify(patch) });
    expect(client.element('[data-activity="commentary:old"]')).toBe(old);
    expect(client.element(".tool-image img")).toBe(image);
    expect(client.element(".tool-step").hasAttribute("open")).toBe(true);
    expect(client.element('[data-preview-key="result"]').textContent).toContain("Final answer");
    expect(client.element(".files-summary")).toBeDefined();
    await client.emit("patch", { data: JSON.stringify(patch) });
    expect(client.document.querySelectorAll('[data-activity="commentary:new"]')).toHaveLength(1);
    expect(client.document.querySelectorAll('[data-preview-key="result"]')).toHaveLength(1);
    expect(client.close).toHaveBeenCalled();
  });


  test("appends streamed output without replacing the loaded command/image DOM", async () => {
    const state = initialState();
    state.activities = [{ kind: "tool", id: "cmd", tool: { id: "cmd", kind: "command", title: "run", command: "run", status: "running", output: "first", previewRevision: 1 } }];
    const client = await startClient(state, true);
    client.toggle(".tool-step", true);
    await client.settle();
    const output = client.element(".tool-output");
    const command = client.element(".command-block");
    client.fetchDetail.mockResolvedValueOnce({ ok: true, status: 200,
      json: async () => ({ key: "tool:cmd", revision: "2", content: "", outputAppend: "\nsecond", footer: "metadata" }) });
    const next = structuredClone(state);
    if (next.activities[0]?.kind === "tool") next.activities[0].tool.previewRevision = 2;
    await client.emit("patch", { data: JSON.stringify(renderTurnPreviewPatch(next, new Set(["cmd"]), new Set(), localFileUrl, "zh")) });
    await client.settle();
    expect(client.element(".tool-output")).toBe(output);
    expect(client.element(".command-block")).toBe(command);
    expect(output.textContent).toBe("first\nsecond");
  });

  test("lazy loads reasoning and keeps its expansion and tool images across streamed updates", async () => {
    const input = initialState();
    input.reasoningItems = [{ itemId: "r1", summary: ["**Understanding API Implementation**\n\nSummary"], content: ["Body"] }];
    const client = await startClient(input, true);
    expect(client.requests).toHaveLength(0);
    expect(client.element(".reasoning-header").textContent).toBe("💭 Understanding API Implementation");
    client.toggle(".reasoning-step", true);
    await client.settle();
    const panel = client.element(".reasoning-step");
    expect(panel.textContent).toContain("Body");
    expect(client.requests).toHaveLength(1);
    client.toggle(".tool-step", true);
    await client.settle();
    const image = client.element(".tool-image img");
    const next = structuredClone(input);
    next.reasoningItems![0]!.summary[0] = "## Verifying the implementation\n\nSummary";
    next.reasoningItems![0]!.content[0] += " more";
    await client.update(next);
    await client.settle();
    expect(client.element(".reasoning-step")).toBe(panel);
    expect(panel.hasAttribute("open")).toBe(true);
    expect(panel.textContent).toContain("Body more");
    expect(client.element(".reasoning-header").textContent).toBe("💭 Verifying the implementation");
    expect(client.element(".reasoning-section").textContent).not.toContain("Verifying the implementation");
    expect(client.element(".tool-image img")).toBe(image);
    expect(client.requests).toHaveLength(3);
    client.toggle(".reasoning-step", false);
    next.reasoningItems![0]!.content[0] += " closed";
    next.reasoningItems![0]!.summary[0] = "**Finishing verification**\n\nSummary";
    await client.update(next);
    await client.settle();
    expect(client.requests).toHaveLength(3);
    expect(client.element(".reasoning-header").textContent).toBe("💭 Finishing verification");
    client.toggle(".reasoning-step", true);
    await client.settle();
    expect(panel.textContent).toContain("closed");
    expect(client.requests).toHaveLength(4);
  });

  test("moves a completed streamed heading into the header without losing the open body or image", async () => {
    const input = initialState();
    input.reasoningItems = [{ itemId: "r1", summary: ["**Understanding API"], content: [`![Reference](${imagePath})`] }];
    const client = await startClient(input, true);
    client.toggle(".reasoning-step", true);
    await client.settle();
    const panel = client.element(".reasoning-step");
    const header = client.element(".reasoning-header");
    const image = client.element(".reasoning-part img");
    const attrs = vi.spyOn(image, "setAttribute");
    expect(header.textContent).toBe("💭 思考");
    expect(panel.textContent).toContain("**Understanding API");
    const next = structuredClone(input);
    next.reasoningItems![0]!.summary[0] += " Implementation**\n\nRead the implementation.";
    await client.update(next);
    await client.settle();
    expect(client.element(".reasoning-step")).toBe(panel);
    expect(panel.hasAttribute("open")).toBe(true);
    expect(client.element(".reasoning-header")).toBe(header);
    expect(header.textContent).toBe("💭 Understanding API Implementation");
    expect(client.element('[data-reasoning-field="summary"]').textContent?.trim()).toBe("Read the implementation.");
    expect(client.element(".reasoning-part img")).toBe(image);
    expect(attrs).not.toHaveBeenCalled();
  });

  test.each(["summary", "content"] as const)("retains %s images when a streamed title-only part moves into the header", async (imageField) => {
    const input = initialState();
    input.reasoningItems = [{ itemId: "r1", summary: ["**Inspecting image"], content: [] }];
    input.reasoningItems[0]![imageField].push(`![Reference](${imagePath})`);
    const client = await startClient(input, true);
    client.toggle(".reasoning-step", true);
    await client.settle();
    const image = client.element(".reasoning-part img");
    const next = structuredClone(input);
    next.reasoningItems![0]!.summary[0] += "**";
    await client.update(next);
    await client.settle();
    expect(client.element(".reasoning-header").textContent).toBe("💭 Inspecting image");
    expect(client.element(".reasoning-part img")).toBe(image);
    expect(client.document.querySelector('[data-reasoning-field="summary"] [data-reasoning-part="0"]')).toBeNull();
  });

  test("removes the waiting placeholder when an answer arrives and reveals later progress in place", async () => {
    const input = { ...initialState(), activities: [] };
    const client = await startClient(input, true);
    const timeline = client.element(".timeline");
    expect(client.element(".empty").textContent).toContain("正在等待");
    await client.update({ ...input, assistantText: "Streaming answer" });
    expect(client.element(".timeline")).toBe(timeline);
    expect(timeline.hasAttribute("hidden")).toBe(true);
    expect(client.document.querySelector(".empty")).toBeNull();
    await client.update({ ...initialState(), assistantText: "Streaming answer" });
    expect(client.element(".timeline")).toBe(timeline);
    expect(timeline.hasAttribute("hidden")).toBe(false);
    expect(client.element(".activity.tool")).toBeDefined();
    await client.update({ ...input, status: "completed", finalResponse: "The final answer." });
    expect(client.element(".timeline")).toBe(timeline);
    expect(timeline.hasAttribute("hidden")).toBe(true);
    expect(client.document.querySelector(".empty")).toBeNull();
    expect(client.element(".final-result").textContent).toContain("The final answer.");
    expect(client.close).toHaveBeenCalledOnce();
  });

  test("adds appended user images on SSE updates and keeps loaded attachments across updates", async () => {
    const input = initialState();
    const c = await startClient(input);
    const next = structuredClone(input);
    next.activities.push({ kind: "user", id: "steer:image", text: "Look here", localImagePaths: [imagePath] });
    await c.update(next);
    const image = c.element<HTMLImageElement>('[data-activity="steer:image"] img');
    expect(new URL(image.src).searchParams.get("raw")).toBe("1");
    const attrs = vi.spyOn(image, "setAttribute");
    await c.update({ ...next, assistantText: "Continuing" });
    expect(c.element('[data-activity="steer:image"] img')).toBe(image);
    expect(attrs).not.toHaveBeenCalled();
  });

  test("preserves highlighted code and its scroll position while streaming new content", async () => {
    const input = initialState();
    input.assistantText = '```ts\nconst value: string = "<safe>";\n```';
    const c = await startClient(input);
    const block = c.element(".result pre");
    const keyword = c.element(".result .hljs-keyword");
    block.scrollLeft = 37;
    block.scrollTop = 12;
    await c.update({ ...input, assistantText: input.assistantText + "\n\nMore details." });
    c.flushFrames();
    expect(c.element(".result pre")).toBe(block);
    expect(c.element(".result .hljs-keyword")).toBe(keyword);
    expect([block.scrollLeft, block.scrollTop]).toEqual([37, 12]);
    const next = { ...input, assistantText: '```ts\nconst value: number = 42;\n```' };
    await c.update(next);
    expect(c.element(".result code").textContent).toBe("const value: number = 42;\n");
    expect(c.element(".result .hljs-number").textContent).toBe("42");
    expect(c.document.querySelector(".result code span span span")).toBeNull();
  });

  test("retains the loaded image and open disclosure even for the initial SSE snapshot", async () => {
    const input = initialState();
    const client = await startClient(input);
    const image = client.element(".tool-image img");
    const block = client.element("details");
    const article = client.element(".activity.tool");
    block.setAttribute("open", "");
    const imageAttributes = vi.spyOn(image, "setAttribute");
    const insert = vi.spyOn(article.parentNode!, "insertBefore");
    const scroller = client.element(".tool-content");
    scroller.scrollLeft = 61;
    scroller.scrollTop = 43;

    await client.update(input);
    client.flushFrames();

    expect(client.element(".tool-image img")).toBe(image);
    expect(client.element("details")).toBe(block);
    expect(block.hasAttribute("open")).toBe(true);
    expect(client.element(".tool-content")).toBe(scroller);
    expect([scroller.scrollLeft, scroller.scrollTop]).toEqual([61, 43]);
    expect(imageAttributes).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
    expect(client.scrollTo).toHaveBeenLastCalledWith(0, 120);
  });

  test("appends activities and patches tool output/status without replacing existing images", async () => {
    const input = initialState();
    const client = await startClient(input);
    const image = client.element(".tool-image img");
    const details = client.element("details");
    const body = client.element(".tool-content");
    const footer = client.element(".tool-footer");
    details.setAttribute("open", "");
    const imageAttributes = vi.spyOn(image, "setAttribute");
    const next = structuredClone(input);
    const activity = next.activities[0]!;
    if (activity.kind !== "tool") throw new Error("Expected tool");
    activity.tool.output = "Screenshot loaded";
    activity.tool.status = "completed";
    activity.tool.completedAt = 3_000;
    next.activities.push({ kind: "assistant", id: "commentary:next", text: "Inspecting the result." });
    await client.update(next);

    expect(client.element(".tool-image img")).toBe(image);
    expect(client.element("details")).toBe(details);
    expect(details.hasAttribute("open")).toBe(true);
    expect(details.getAttribute("data-tool-status")).toBe("completed");
    expect(client.element(".tool-content")).toBe(body);
    expect(client.element(".tool-footer")).toBe(footer);
    expect(body.textContent).toContain("Screenshot loaded");
    expect(footer.textContent).toContain("成功");
    expect(imageAttributes).not.toHaveBeenCalled();
    const outputText = client.element(".tool-output").firstChild;
    activity.tool.output += "\nMore information";
    await client.update(next);
    expect(client.element(".tool-output").firstChild).toBe(outputText);
    expect(outputText?.textContent).toContain("More information");
  });

  test.each(["update", "patch"] as const)("queue-only %s events update the timeline in place without replacing tools or images", async (event) => {
    const input = initialState();
    const client = await startClient(input);
    const update = async (state: TurnViewState) => {
      if (event === "update") await client.update(state);
      else await client.emit("patch", { data: JSON.stringify(renderTurnPreviewPatch(state,
        new Set(["model-queue:" + state.turnId + ":1"]), new Set(), localFileUrl, "zh")) });
      client.flushFrames();
    };
    await update(input);
    const details = client.element("details");
    details.setAttribute("open", "");
    const image = client.element(".tool-image img");
    const imageAttributes = vi.spyOn(image, "setAttribute");
    let next = input;
    for (const position of [7, 7, 3, 0]) {
      next = reduceTurnEvent(next, { type: "model_queue_updated", sessionId: input.sessionId,
        turnId: input.turnId, queue: { state: "waiting", position }, timestampMs: 1000 });
      await update(next);
      expect(client.element("#turn-status").textContent).toBe(`模型排队中 · 第 ${position} 位`);
      expect(client.element("#turn-content").textContent).toContain(`模型排队中 · 第 ${position} 位`);
      expect(client.element(".message.system.model_queue blockquote").textContent).toContain(`第 ${position} 位`);
      expect(client.element("details")).toBe(details);
      expect(details.hasAttribute("open")).toBe(true);
      expect(client.element(".tool-image img")).toBe(image);
    }
    await update(reduceTurnEvent(next, { type: "model_queue_updated", sessionId: input.sessionId,
      turnId: input.turnId, queue: { state: "ready" }, timestampMs: 61000 }));
    expect(client.element("#turn-status").textContent).toBe("正在处理");
    expect(client.element("#turn-content").textContent).toContain("模型排队结束 · 耗时 01:00，继续处理。");
    expect(imageAttributes).not.toHaveBeenCalled();
  });

  test.each(["update", "patch"] as const)("queue timing ticks locally and freezes on dequeue through %s", async (event) => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    try {
      const initial = initialState();
      const queueEvent = { type: "model_queue_updated" as const, sessionId: initial.sessionId, turnId: initial.turnId };
      let state = reduceTurnEvent(initial, { ...queueEvent, queue: { state: "waiting", position: 4 }, timestampMs: 1000 });
      const client = await startClient(state);
      const tick = client.setInterval.mock.calls[0]![0];
      const image = client.element(".tool-image img");
      const queue = client.element(".system.model_queue");
      const update = async () => {
        if (event === "update") await client.update(state);
        else await client.emit("patch", { data: JSON.stringify(renderTurnPreviewPatch(state,
          new Set([state.activities.at(-1)!.id]), new Set(), localFileUrl, "zh")) });
        client.flushFrames();
      };
      expect(client.element("[data-live-queue-duration]").textContent).toBe("00:00");
      vi.setSystemTime(62000);
      tick();
      expect(client.element("[data-live-queue-duration]").textContent).toBe("01:01");
      state = reduceTurnEvent(state, { ...queueEvent, queue: { state: "waiting", position: 1 }, timestampMs: Date.now() });
      await update();
      expect(client.element(".system.model_queue")).toBe(queue);
      expect(queue.textContent).toContain("第 1 位 · 已等待 01:01");
      vi.setSystemTime(81000);
      state = reduceTurnEvent(state, { ...queueEvent, queue: { state: "ready" }, timestampMs: Date.now() });
      await update();
      expect(client.document.querySelector("[data-live-queue-duration]")).toBeNull();
      expect(queue.textContent).toContain("模型排队结束 · 耗时 01:20");
      vi.setSystemTime(3601000);
      tick();
      expect(queue.textContent).toContain("模型排队结束 · 耗时 01:20");
      state = reduceTurnEvent(state, { ...queueEvent, queue: { state: "queued", operation: "contextCompaction" }, timestampMs: Date.now() });
      await update();
      expect(client.element("[data-live-queue-duration]").textContent).toBe("00:00");
      expect(client.element("[data-live-queue-duration]").closest("blockquote")?.textContent).toContain("上下文压缩排队中");
      vi.setSystemTime(7202000);
      tick();
      expect(client.element("[data-live-queue-duration]").textContent).toBe("01:00:01");
      expect(client.element(".tool-image img")).toBe(image);
      expect(client.fetchDetail).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  test.each(["update", "patch"] as const)("metadata-only and duplicate %s events do not touch the content DOM or reset scroll", async (event) => {
    const input = initialState();
    const tool = input.activities[0];
    if (tool?.kind === "tool") { tool.tool.status = "completed"; tool.tool.completedAt = 2_000; }
    const client = await startClient(input);
    const update = async (state: TurnViewState) => {
      if (event === "update") await client.update(state);
      else await client.emit("patch", { data: JSON.stringify(renderTurnPreviewPatch(state, new Set(), new Set(), localFileUrl, "zh")) });
    };
    await update(input);
    client.flushFrames();
    const content = client.element("#turn-content");
    const details = client.element("details");
    details.setAttribute("open", "");
    const before = content.innerHTML;
    const insert = vi.spyOn(content, "insertBefore");
    const images = client.element(".tool-image img");
    const imageAttributes = vi.spyOn(images, "setAttribute");
    client.scrollTo.mockClear();
    const next = { ...input, totalTokens: 3, totalTokensIncludingCache: 103, cachedInputTokens: 100, modelCallCount: 1 };
    await update(next);
    client.flushFrames();
    expect(content.innerHTML).toBe(before);
    expect(insert).not.toHaveBeenCalled();
    expect(imageAttributes).not.toHaveBeenCalled();
    expect(client.element("#turn-metadata").textContent).toContain("非缓存 3 tokens");
    expect(client.element("#turn-metadata").textContent).toContain("总计 103 tokens");
    expect(client.element("#turn-metadata").textContent).toContain("模型调用 1 次");
    expect(client.element("#turn-metadata").textContent).not.toContain("缓存命中");
    await update({ ...next, modelProvider: "azure", model: "gpt-test" });
    client.flushFrames();
    const metadata = client.element("#turn-metadata");
    for (const modelCallCount of [2, 2, 3]) {
      await update({ ...next, modelProvider: "azure", model: "gpt-test", modelCallCount });
      client.flushFrames();
      expect(metadata.textContent).toContain(`模型调用 ${modelCallCount} 次`);
    }
    expect(metadata.textContent).not.toContain("Provider:");
    expect(Array.from(metadata.querySelectorAll("span"), (span) => span.textContent).slice(1, 3))
      .toEqual(["azure", "gpt-test"]);
    for (const [latestContextTokens, expected] of [[128_456, "128.5K"], [32_000, "32K"], [0, "0"]] as const) {
      await update({ ...next, modelProvider: "azure", model: "gpt-test", latestContextTokens,
        totalToolCount: latestContextTokens === 0 ? 0 : 2,
        contextCompactionBeforeTokens: 128_456, contextCompactionAfterTokens: 32_000 });
      client.flushFrames();
      expect(metadata.textContent).toContain(`上下文 ${expected} tokens`);
      const context = Array.from(metadata.children).find((field) => field.textContent === `上下文 ${expected} tokens`);
      expect(context?.nextElementSibling?.textContent).toBe("模型调用 1 次");
      expect(metadata.innerHTML).not.toContain("压缩");
      expect(metadata.textContent).not.toContain("→");
      expect(metadata.textContent).toContain("总计 103 tokens");
      expect(metadata.textContent).toContain("非缓存 3 tokens");
    }
    expect(content.innerHTML).toBe(before);
    expect(client.element("details")).toBe(details);
    expect(details.hasAttribute("open")).toBe(true);
    expect(insert).not.toHaveBeenCalled();
    expect(imageAttributes).not.toHaveBeenCalled();
    expect(client.scrollTo).not.toHaveBeenCalled();
  });

  test("inserts and removes sections and activity IDs without detaching the retained image block", async () => {
    const input = initialState();
    input.activities.unshift({ kind: "assistant", id: "commentary:old", text: "Earlier thought" });
    const client = await startClient(input);
    const timeline = client.element(".timeline");
    const article = client.element(".activity.tool");
    const image = client.element(".tool-image img");
    const next = structuredClone(input);
    next.plan = [{ text: "Read image", status: "in_progress" }];
    next.activitiesTruncated = true;
    next.activities.splice(1, 0, { kind: "assistant", id: "commentary:inserted", text: "Inserted thought" });
    next.assistantText = "Partial answer";
    await client.update(next);
    expect(client.element(".timeline")).toBe(timeline);
    expect(client.element(".activity.tool")).toBe(article);
    expect(client.element(".tool-image img")).toBe(image);
    expect(Array.from(timeline.children, (node) => node.getAttribute("data-activity")))
      .toEqual(["commentary:old", "commentary:inserted", "tool:image"]);
    const move = vi.spyOn(timeline, "insertBefore");
    next.plan = [];
    next.activities = next.activities.filter((activity) => activity.id === "tool:image");
    await client.update(next);
    expect(timeline.children).toHaveLength(1);
    expect(move).not.toHaveBeenCalled();
    expect(client.element(".tool-image img")).toBe(image);
    expect(client.document.querySelector(".plan")).toBeNull();
  });

  test("reorders existing activities by ID rather than reusing another activity's DOM", async () => {
    const input = initialState();
    input.activities.push({ kind: "user", id: "user:extra", text: "Follow-up" });
    const client = await startClient(input);
    const article = client.element(".activity.tool");
    const user = client.element('[data-activity="user:extra"]');
    const image = client.element(".tool-image img");
    await client.update({ ...input, activities: [...input.activities].reverse() });
    expect(Array.from(client.element(".timeline").children)).toEqual([user, article]);
    expect(client.element(".tool-image img")).toBe(image);
  });

  test("updates only the image whose URL changed and removes images no longer in the snapshot", async () => {
    const input = initialState();
    input.prompt = `![Prompt](<${imagePath}>)`;
    const client = await startClient(input);
    const promptImage = client.element(".prompt img");
    const oldImage = client.element(".tool-image img");
    const next = structuredClone(input);
    const activity = next.activities[0]!;
    if (activity.kind !== "tool") throw new Error("Expected tool");
    activity.tool.imagePath = path.resolve("preview/new.png");
    await client.update(next);
    const newImage = client.element(".tool-image img");
    expect(newImage).not.toBe(oldImage);
    expect(newImage.getAttribute("src")).toContain("new.png");
    expect(oldImage.isConnected).toBe(false);
    expect(client.element(".prompt img")).toBe(promptImage);
    activity.tool.imagePath = undefined;
    await client.update(next);
    expect(client.document.querySelector(".tool-image")).toBeNull();
    expect(client.element(".prompt img")).toBe(promptImage);
  });

  test("preserves Markdown images as surrounding text grows and a draft becomes the final answer", async () => {
    const input = initialState();
    const markdown = `![Report](<${imagePath}>)`;
    input.assistantText = markdown;
    const client = await startClient(input);
    const result = client.element(".result");
    const image = client.element(".result img");
    const paragraph = image.parentNode;
    const imageAttributes = vi.spyOn(image, "setAttribute");
    const next = { ...input, assistantText: `## Report\n\nDescription\n\n${markdown}\n\nAfter image` };
    await client.update(next);
    expect(client.element(".result img")).toBe(image);
    expect(image.parentNode).toBe(paragraph);
    await client.update({ ...next, status: "completed", completedAt: 4_000, finalResponse: next.assistantText });
    expect(client.element(".result")).toBe(result);
    expect(client.element(".result img")).toBe(image);
    expect(result.classList.contains("final-result")).toBe(true);
    expect(imageAttributes).not.toHaveBeenCalled();
    expect(client.close).toHaveBeenCalledOnce();
  });

  test("retains expanded file summaries as files change and clears obsolete sections", async () => {
    const input = initialState();
    input.fileSummary = [{ path: "one.ts", additions: 1 }];
    input.error = "Temporary error";
    const client = await startClient(input);
    const summary = client.element(".files-summary");
    summary.setAttribute("open", "");
    await client.update({ ...input, error: undefined, fileSummary: [...input.fileSummary, { path: "two.ts", deletions: 2 }] });
    expect(client.element(".files-summary")).toBe(summary);
    expect(summary.hasAttribute("open")).toBe(true);
    expect(summary.querySelectorAll("li")).toHaveLength(2);
    expect(client.document.querySelector(".error-result")).toBeNull();
    await client.update({ ...input, error: undefined, fileSummary: [] });
    expect(client.document.querySelector(".files-summary")).toBeNull();
  });

  test("keeps elapsed timers working and stops live tool timing when the tool completes", async () => {
    const input = initialState();
    const client = await startClient(input);
    expect(client.setInterval).toHaveBeenCalledWith(expect.any(Function), 1_000);
    const tick = client.setInterval.mock.calls[0]![0] as () => void;
    const duration = client.element("[data-live-tool-duration]");
    tick();
    expect(duration.textContent).toBeTruthy();
    const next = structuredClone(input);
    const activity = next.activities[0]!;
    if (activity.kind !== "tool") throw new Error("Expected tool");
    activity.tool.status = "completed";
    activity.tool.completedAt = 4_000;
    await client.update(next);
    expect(client.element(".tool-header-timing")).toBe(duration);
    expect(duration.hasAttribute("data-live-tool-duration")).toBe(false);
    expect(duration.textContent).toBe("3s");
    tick();
    expect(duration.textContent).toBe("3s");
    await client.emit("unavailable", { data: "" });
    expect(client.element("#turn-live").textContent).toBe("暂时不可用");
  });

  test("does not start a live epoch timer for an invalid saved tool start", async () => {
    const input = initialState();
    const activity = input.activities[0]!;
    if (activity.kind !== "tool") throw new Error("Expected tool");
    activity.tool.startedAt = 0;
    const client = await startClient(input);
    expect(client.document.querySelector("[data-live-tool-duration]")).toBeNull();
    expect(client.element(".tool-header-timing").textContent).toBe("?");
    const tick = client.setInterval.mock.calls[0]![0] as () => void;
    tick();
    expect(client.element(".tool-header-timing").textContent).toBe("?");
  });

  test("keeps a collapsed step collapsed, handles empty timelines, and follows the bottom only when appropriate", async () => {
    const input = initialState();
    const client = await startClient({ ...input, activities: [] });
    const timeline = client.element(".timeline");
    client.window.scrollY = 1_400;
    await client.update(input);
    client.flushFrames();
    expect(client.element(".timeline")).toBe(timeline);
    expect(client.document.querySelector(".empty")).toBeNull();
    expect(client.element("details").hasAttribute("open")).toBe(false);
    expect(client.scrollTo).toHaveBeenLastCalledWith(0, 1_400);
    await client.update({ ...input, activities: [] });
    expect(client.element(".timeline")).toBe(timeline);
    expect(client.document.querySelector(".activity.tool")).toBeNull();
    expect(client.element(".empty").textContent).toContain("正在等待");
  });
});

describe("Turn Preview lazy details", () => {
  test("does not request collapsed contents and loads only the expanded tool, preserving it on reopen", async () => {
    const input = initialState();
    const client = await startClient(input, true);
    expect(client.document.querySelector(".tool-image")).toBeNull();
    expect(client.requests).toHaveLength(0);
    await client.update(input);
    await client.settle();
    expect(client.requests).toHaveLength(0);
    client.toggle("details", true);
    expect(client.element("[data-detail-message]").textContent).toContain("正在加载");
    await client.settle();
    expect(client.requests.map((request) => request.key)).toEqual(["tool:tool:image"]);
    const image = client.element(".tool-image img");
    client.toggle("details", false);
    client.toggle("details", true);
    await client.settle();
    expect(client.requests).toHaveLength(1);
    expect(client.element(".tool-image img")).toBe(image);
  });

  test("loads changed open details but does not fetch for metadata, other activities, or collapsed updates", async () => {
    const input = initialState();
    const client = await startClient(input, true);
    client.toggle("details", true);
    await client.settle();
    const image = client.element(".tool-image img");
    await client.update({ ...input, totalTokens: 5, activities: [...input.activities, { kind: "assistant", id: "next", text: "Next" }] });
    await client.settle();
    expect(client.requests).toHaveLength(1);
    const next = structuredClone(input);
    const activity = next.activities[0]!;
    if (activity.kind !== "tool") throw new Error("Expected tool");
    activity.tool.output = "A new output";
    await client.update(next);
    await client.settle();
    expect(client.requests).toHaveLength(2);
    expect(client.element(".tool-output").textContent).toBe("A new output");
    expect(client.element(".tool-image img")).toBe(image);
    client.toggle("details", false);
    activity.tool.output = "Closed update";
    await client.update(next);
    await client.settle();
    expect(client.requests).toHaveLength(2);
    client.toggle("details", true);
    await client.settle();
    expect(client.requests).toHaveLength(3);
    expect(client.element(".tool-output").textContent).toBe("Closed update");
    expect(client.element(".tool-image img")).toBe(image);
  });

  test.each(["completed", "failed", "cancelled"] as const)("keeps %s pages static while permitting detail requests", async (status) => {
    const client = await startClient({ ...initialState(), status }, true);
    expect(client.connections.length).toBe(0);
    expect(client.setInterval).not.toHaveBeenCalled();
    expect(client.requests).toHaveLength(0);
    client.toggle("details", true);
    await client.settle();
    expect(client.requests).toHaveLength(1);
    expect(client.element(".tool-image img")).toBeDefined();
  });

  test("fetches file summaries independently of tool details", async () => {
    const input = { ...initialState(), fileSummary: [{ path: "changed.ts", additions: 5 }] };
    const client = await startClient(input, true);
    expect(client.document.querySelector(".file-link")).toBeNull();
    client.toggle(".files-summary", true);
    await client.settle();
    expect(client.requests.map((request) => request.key)).toEqual(["files"]);
    expect(client.element(".files-summary").textContent).toContain("changed.ts");
    expect(client.document.querySelector(".tool-image")).toBeNull();
  });

  test("shows a retry action on failure without repeatedly fetching unchanged failed details", async () => {
    const input = initialState();
    const client = await startClient(input, true);
    client.fetchDetail.mockRejectedValueOnce(new Error("offline"));
    client.toggle("details", true);
    await client.settle();
    expect(client.element("[data-detail-message]").textContent).toContain("加载失败");
    expect(client.element("[data-detail-body]").hasAttribute("aria-busy")).toBe(false);
    await client.update({ ...input, totalTokens: 50 });
    await client.settle();
    expect(client.fetchDetail).toHaveBeenCalledTimes(1);
    client.element<HTMLButtonElement>("[data-detail-message] button").click();
    await client.settle();
    expect(client.fetchDetail).toHaveBeenCalledTimes(2);
    expect(client.element(".tool-image img")).toBeDefined();
    expect(client.element("[data-detail-message]").textContent).toBe("");
  });

  test("discards an older response and fetches the latest revision after a concurrent update", async () => {
    const input = initialState();
    const client = await startClient(input, true);
    const old = renderTurnPreviewDetail(input, "tool:tool:image", localFileUrl)!;
    let resolve!: (value: { ok: boolean; status: number; json: () => Promise<typeof old> }) => void;
    client.fetchDetail.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    client.toggle("details", true);
    const next = structuredClone(input);
    const activity = next.activities[0]!;
    if (activity.kind !== "tool") throw new Error("Expected tool");
    activity.tool.output = "Latest output";
    await client.update(next);
    expect(client.fetchDetail).toHaveBeenCalledTimes(1);
    resolve({ ok: true, status: 200, json: async () => old });
    await client.settle();
    expect(client.fetchDetail).toHaveBeenCalledTimes(2);
    expect(client.element(".tool-output").textContent).toBe("Latest output");
  });

  test("aborts a collapsed request and does not insert its images if the response arrives late", async () => {
    const input = initialState();
    const client = await startClient(input, true);
    const detail = renderTurnPreviewDetail(input, "tool:tool:image", localFileUrl)!;
    let resolve!: (value: { ok: boolean; status: number; json: () => Promise<typeof detail> }) => void;
    let signal!: AbortSignal;
    client.fetchDetail.mockImplementationOnce((_url, options) => {
      signal = options.signal;
      return new Promise((done) => { resolve = done; });
    });
    client.toggle("details", true);
    client.toggle("details", false);
    expect(signal.aborted).toBe(true);
    resolve({ ok: true, status: 200, json: async () => detail });
    await client.settle();
    expect(client.document.querySelector(".tool-image")).toBeNull();
    client.toggle("details", true);
    await client.settle();
    expect(client.element(".tool-image img")).toBeDefined();
  });
});
