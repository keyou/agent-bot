import { element } from "./title-menu.js";

const defaults = { pinned: ["files"], more: [] };

export function installToolbar({ app, tools, more, toggle, save }) {
  const status = app.statusBar;
  let order = defaults,
    capacity = 2;
  let drag, blocked;
  const nodes = new Map();
  const empty = element("span", "dt-empty", "拖动工具到这里");
  more.append(empty);
  const isOpen = () => more.matches(":popover-open");
  // Keep the drop target visible until the pointer is released, even when capture is on the title bar.
  const dismiss = (event) => {
    if (
      !isOpen() ||
      drag ||
      more.contains(event.target) ||
      toggle.contains(event.target) ||
      event.target.closest?.(".pet-header-menu,.workspace-tooltip,.ww-panel")
    )
      return;
    more.hidePopover();
  };
  for (const kind of ["pointerdown", "focusin"]) document.addEventListener(kind, dismiss, true);
  window.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || drag || !isOpen()) return;
    more.hidePopover();
    toggle.focus({ preventScroll: true });
  });
  function position() {
    if (!isOpen()) return;
    const bounds = toggle.getBoundingClientRect();
    more.style.right = Math.max(8, Math.min(innerWidth - bounds.right, innerWidth - more.offsetWidth - 8)) + "px";
    more.style.top = Math.round(app.querySelector(".workspace-header").getBoundingClientRect().bottom + 5) + "px";
  }
  more.addEventListener("toggle", () => {
    toggle.setAttribute("aria-expanded", String(isOpen()));
    if (!isOpen() && more.contains(app.sessions?.quota?.active?.toggle ?? null)) app.sessions.quota.close();
    position();
  });
  const visible = (key) => nodes.has(key) && !nodes.get(key).hidden;
  function layout() {
    if (drag?.active) return;
    const pinned = order.pinned.filter(visible);
    const rest = [...new Set([...order.more, ...nodes.keys()])].filter((key) => !order.pinned.includes(key));
    // Overflow only changes placement in this window. Never discard the user's order on resize.
    capacity =
      innerWidth < 560
        ? 0
        : innerWidth < 720
          ? 2
          : innerWidth < 850
            ? 3
            : innerWidth < 960
              ? 5
              : Math.max(4, Math.floor((innerWidth * 0.64 - 510) / 33));
    const barKeys = pinned.slice(0, capacity);
    const moreKeys = [...pinned.slice(capacity), ...rest];
    for (const [key, node] of nodes) {
      const onBar = barKeys.includes(key);
      const parent = onBar ? tools : key.startsWith("quota:") ? (app.sessions?.quota?.list ?? more) : more;
      if (node.parentElement !== parent) {
        if (app.sessions?.quota?.active?.toggle === node) app.sessions.quota.close();
        parent.append(node);
      }
      node.style.order = String((onBar ? barKeys : moreKeys).indexOf(key));
    }
    empty.hidden = moreKeys.some(visible);
    position();
  }
  const observer = new MutationObserver(layout);
  status.desktopLayout = () => {
    observer.disconnect();
    nodes.clear();
    for (const [key, node] of status.controls) {
      if (!node || ["account", "panes", "fullscreen"].includes(key)) continue;
      node.dataset.tool = key;
      nodes.set(key, node);
      observer.observe(node, { attributes: true, attributeFilter: ["hidden"] });
    }
    layout();
  };
  const update = (value) => {
    order = value ?? defaults;
    layout();
  };
  const buttons = (parent) =>
    [...parent.querySelectorAll("[data-tool]")]
      .filter((el) => !el.hidden)
      .sort((a, b) => Number(a.style.order) - Number(b.style.order));
  function move(key, parent, anchor, after) {
    const pinned = order.pinned.filter((k) => k !== key);
    const moreKeys = [...new Set([...order.more, ...nodes.keys()])].filter(
      (k) => k !== key && !order.pinned.includes(k),
    );
    const dest = parent === tools ? pinned : moreKeys;
    const i = dest.indexOf(anchor);
    let at = i < 0 ? dest.length : i + Number(after);
    if (parent === tools && !tools.contains(nodes.get(key))) {
      const shown = buttons(tools),
        last = shown.at(-1)?.dataset.tool;
      if (last && shown.length >= capacity) at = Math.min(at, dest.indexOf(last));
    }
    dest.splice(at, 0, key);
    save({ pinned, more: moreKeys });
  }
  function clearMark() {
    drag?.anchor?.classList.remove("dt-before", "dt-after");
    drag?.parent?.classList.remove("dt-drop");
  }
  function track(event) {
    if (!drag || event.pointerId !== drag.pointer) return;
    const { clientX: x, clientY: y } = event;
    if (!drag.active) {
      if (Math.hypot(x - drag.x, y - drag.y) < 5) return;
      drag.active = true;
      app.tooltips.dismiss();
      app.sessions?.quota?.close();
      app.sessions?.pet?.closeMenu();
      document.documentElement.setAttribute("data-toolbar-drag", "");
      drag.node.classList.add("dt-dragging");
      if (!isOpen()) {
        more.showPopover();
        position();
      }
      const ghost = (drag.ghost = element("div", "dt-ghost"));
      ghost.popover = "manual";
      ghost.setAttribute("aria-hidden", "true");
      const copy = drag.node.cloneNode(true);
      copy.classList.remove("dt-dragging");
      copy.removeAttribute("id");
      copy.removeAttribute("data-tool");
      copy.tabIndex = -1;
      ghost.append(copy);
      document.body.append(ghost);
      ghost.showPopover();
    }
    drag.ghost.style.transform = "translate(" + Math.round(x - 17) + "px," + Math.round(y - 17) + "px)";
    clearMark();
    const inside = (el, pad = 0) => {
      const r = el.getBoundingClientRect();
      return x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad;
    };
    const parent = (drag.parent = inside(more, 4) || inside(toggle) ? more : inside(tools, 9) ? tools : null);
    drag.anchor = null;
    if (!parent) return;
    parent.classList.add("dt-drop");
    let closest = Infinity;
    for (const node of buttons(parent)) {
      if (node === drag.node) continue;
      const rect = node.getBoundingClientRect(),
        mid = rect.x + rect.width / 2;
      const distance = Math.abs(mid - x) + Math.abs(rect.y + rect.height / 2 - y) * 5;
      if (distance >= closest) continue;
      closest = distance;
      drag.anchor = node;
      drag.after = x > mid;
    }
    if (inside(toggle)) {
      drag.anchor = buttons(more)
        .filter((n) => n !== drag.node)
        .at(-1);
      drag.after = true;
    }
    drag.anchor?.classList.add(drag.after ? "dt-after" : "dt-before");
  }
  function finish(commit) {
    if (!drag) return;
    const { active, node, parent, anchor, after, events, ghost, pointer } = drag;
    events.abort();
    clearMark();
    drag = undefined;
    if (node.hasPointerCapture(pointer)) node.releasePointerCapture(pointer);
    if (!active) return;
    document.documentElement.removeAttribute("data-toolbar-drag");
    ghost.remove();
    node.classList.remove("dt-dragging");
    blocked = true;
    setTimeout(() => {
      blocked = false;
    }, 0);
    if (commit && parent) {
      move(node.dataset.tool, parent, anchor?.dataset.tool, after);
      if (parent === tools && tools.contains(node) && isOpen()) more.hidePopover();
    }
    layout();
  }
  function begin(event) {
    const node = event.target.closest("[data-tool]");
    if (!node || drag || event.button !== 0 || !event.isPrimary) return;
    const events = new AbortController(),
      opts = { capture: true, signal: events.signal };
    drag = { node, events, x: event.clientX, y: event.clientY, pointer: event.pointerId };
    node.setPointerCapture(event.pointerId);
    window.addEventListener("pointermove", track, opts);
    window.addEventListener(
      "pointerup",
      (up) => {
        if (up.pointerId === event.pointerId) finish(true);
      },
      opts,
    );
    for (const type of ["pointercancel", "blur", "resize"])
      window.addEventListener(type, () => finish(false), { signal: events.signal });
    node.addEventListener("lostpointercapture", () => finish(false), opts);
    window.addEventListener(
      "keydown",
      (e) => {
        if (e.key === "Escape") finish(false);
      },
      opts,
    );
  }
  for (const parent of [tools, more]) {
    parent.addEventListener("pointerdown", begin, true);
    parent.addEventListener(
      "click",
      (event) => {
        if (blocked && event.detail) {
          event.stopImmediatePropagation();
          event.preventDefault();
        }
      },
      true,
    );
  }
  window.addEventListener("resize", layout);
  status.refresh();
  return {
    update,
    reset: () => save(defaults),
    move: (key) => move(key, tools.contains(nodes.get(key)) ? more : tools),
  };
}
