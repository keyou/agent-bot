(() => {
  const zh = /^zh/i.test(document.documentElement.lang);
  const loading = zh ? "正在渲染图表…" : "Rendering diagram…";
  const failed = zh ? "图表暂时无法渲染，已显示源码。" : "Diagram could not be rendered. Showing source.";
  const states = new WeakMap();
  let library;
  let sequence = 0;
  const workspaceTheme = () => document.documentElement.dataset.workspaceTheme;
  const isRendered = (state) => state.rendered === state.source && state.renderedTheme === workspaceTheme();
  const loadLibrary = () => {
    if (!library) library = new Promise((resolve, reject) => {
      const url = document.body.dataset.diagramScript;
      if (!url) { reject(new Error("Diagram renderer unavailable")); return; }
      const script = document.createElement("script");
      script.src = url;
      const timeout = setTimeout(() => {
        script.remove();
        reject(new Error("Diagram renderer timed out"));
      }, 15000);
      script.onload = () => {
        clearTimeout(timeout);
        const mermaid = window.mermaid;
        if (!mermaid) { reject(new Error("Diagram renderer unavailable")); return; }
        try {
          mermaid.initialize({
            startOnLoad: false, securityLevel: "strict", suppressErrorRendering: true,
            maxTextSize: 50000, maxEdges: 500, htmlLabels: false,
            flowchart: { htmlLabels: false },
            theme: window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "default",
            secure: ["securityLevel", "startOnLoad", "maxTextSize", "maxEdges", "suppressErrorRendering", "htmlLabels", "flowchart", "secure"],
          });
          resolve(mermaid);
        } catch (error) { reject(error); }
      };
      script.onerror = () => { clearTimeout(timeout); script.remove(); reject(new Error("Diagram renderer unavailable")); };
      document.head.appendChild(script);
    }).catch((error) => { library = undefined; throw error; });
    return library;
  };
  const show = (block, state) => {
    const mode = state.error ? "source" : state.mode;
    block.querySelector(".diagram-preview").hidden = mode !== "preview";
    block.querySelector(".diagram-source").hidden = mode !== "source";
    block.dataset.diagramSize = state.size;
    const sizeButton = block.querySelector("[data-diagram-size-toggle]");
    const ready = isRendered(state);
    sizeButton.hidden = mode !== "preview" || !ready;
    sizeButton.textContent = state.size === "actual" ? (zh ? "适应" : "Fit") : (zh ? "原大" : "Actual size");
    sizeButton.setAttribute("aria-label", state.size === "actual"
      ? (zh ? "适应容器宽度" : "Fit diagram to width")
      : (zh ? "按原始尺寸查看图表" : "View diagram at actual size"));
    const notice = block.querySelector(".diagram-notice");
    notice.hidden = !state.error && (ready || mode === "source");
    notice.textContent = state.error ? failed : loading;
    block.querySelectorAll("[data-diagram-mode]").forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.diagramMode === mode));
    });
  };
  const render = async (block, state, revision) => {
    const source = state.source, theme = workspaceTheme();
    let container;
    try {
      // Keep model-authored Mermaid config from weakening the renderer's safety policy.
      if (source.length > 50000 || /^\s*---(?:\r?\n|$)/u.test(source) || /%%\s*\{/u.test(source)) {
        throw new Error("Diagram configuration or size is unsupported");
      }
      const mermaid = await loadLibrary();
      if (!block.isConnected || state.revision !== revision) return;
      container = document.createElement("div");
      container.style.cssText = "position:absolute;left:-100000px;top:0;width:1000px;visibility:hidden;pointer-events:none";
      document.body.appendChild(container);
      const themedSource = theme ? "---\nconfig:\n  theme: " + (theme === "dark" ? "dark" : "default") + "\n---\n" + source : source;
      const result = await mermaid.render("agentbot-diagram-" + (++sequence), themedSource, container);
      if (!block.isConnected || state.revision !== revision) return;
      const template = document.createElement("template");
      template.innerHTML = result.svg;
      // Mermaid's strict renderer sanitizes SVG. Also prohibit links, images and callbacks.
      template.content.querySelectorAll("script,foreignObject,iframe,object,embed,image").forEach((node) => node.remove());
      template.content.querySelectorAll("*").forEach((node) => {
        for (const attr of Array.from(node.attributes)) {
          if (/^on/i.test(attr.name) || /^(href|xlink:href|src)$/i.test(attr.name) && !attr.value.startsWith("#")) node.removeAttribute(attr.name);
        }
      });
      const svg = template.content.querySelector("svg");
      if (!svg) throw new Error("Missing SVG");
      const viewBox = (svg.getAttribute("viewBox") || "").split(/[ ,]+/).map(Number);
      if (viewBox.length === 4 && viewBox.every(Number.isFinite) && viewBox[2] > 0 && viewBox[3] > 0) {
        svg.style.setProperty("--diagram-width", viewBox[2] + "px");
      }
      block.querySelector(".diagram-preview").replaceChildren(template.content);
      state.rendered = source;
      state.renderedTheme = theme;
      state.error = false;
      show(block, state);
    } catch {
      if (block.isConnected && state.revision === revision) { state.error = true; show(block, state); }
    } finally { if (container) container.remove(); }
  };
  const schedule = (block, state) => {
    clearTimeout(state.timer);
    state.revision += 1;
    if (state.mode !== "preview" || isRendered(state)) return;
    const revision = state.revision;
    state.timer = setTimeout(() => void render(block, state, revision), 180);
  };
  const refresh = (block) => {
    const source = block.querySelector(".diagram-source code").textContent;
    let state = states.get(block);
    if (!state) {
      state = { source, mode: "preview", size: "fit", revision: 0, error: false };
      states.set(block, state);
      block.querySelector("[data-diagram-size-toggle]").addEventListener("click", () => {
        state.size = state.size === "actual" ? "fit" : "actual";
        const preview = block.querySelector(".diagram-preview");
        preview.scrollLeft = 0;
        preview.scrollTop = 0;
        show(block, state);
      });
      block.querySelectorAll("[data-diagram-mode]").forEach((button) => {
        button.addEventListener("click", () => {
          state.mode = button.dataset.diagramMode;
          if (state.mode === "preview") state.error = false;
          show(block, state);
          schedule(block, state);
        });
      });
    } else if (state.source === source && (state.mode !== "preview" || isRendered(state) || state.error)) { return; }
    else { state.source = source; state.error = false; }
    show(block, state);
    schedule(block, state);
  };
  const scan = () => document.querySelectorAll("[data-diagram]").forEach(refresh);
  window.agentBotDiagrams = { refresh, scan };
  scan();
})();
export {  };
