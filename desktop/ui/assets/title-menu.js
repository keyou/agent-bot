import icons from "./title-icons.js";

export function element(tag, name, text) {
  const node = document.createElement(tag);
  if (name) node.className = name;
  if (text != null) node.textContent = text;
  return node;
}

export function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  for (const [tag, attributes] of icons[name]) {
    const child = document.createElementNS(ns, tag);
    for (const [key, value] of Object.entries(attributes)) child.setAttribute(key, value);
    svg.append(child);
  }
  return svg;
}

function popup() {
  const node = element("div", "dt-menu");
  node.setAttribute("role", "menu");
  node.popover = "manual";
  document.body.append(node);
  return node;
}

const entries = (panel) => [...panel.querySelectorAll("button:enabled")];
const fit = (value, limit) => Math.max(6, Math.min(value, limit - 6));

export class TitleMenu {
  panel = popup();
  sub = popup();
  constructor(run) {
    this.run = run;
    this.sub.onpointerenter = () => clearTimeout(this.hover);
    this.panel.onscroll = () => this.closeSub();
    document.addEventListener(
      "pointerdown",
      (event) => {
        if (this.anchor && !this.owns(event.target) && !this.anchor.contains(event.target)) this.close(false);
      },
      true,
    );
    window.addEventListener("keydown", (event) => this.key(event), true);
    window.addEventListener("blur", () => this.close(false));
    window.addEventListener("resize", () => this.close(false));
  }

  owns(el) {
    return this.panel.contains(el) || this.sub.contains(el);
  }

  open(anchor, items, { keyboard = false, point, title } = {}) {
    const again = this.anchor === anchor && !point;
    this.close();
    if (again) return;
    this.focus = document.activeElement;
    this.anchor = anchor;
    anchor.setAttribute("aria-expanded", "true");
    const panel = this.panel;
    panel.setAttribute("aria-label", title || "窗口操作");
    this.render(panel, items);
    if (title) {
      const label = element("div", "dt-menu-brand", title);
      const img = element("img");
      img.src = "/assets/kaka.svg";
      img.alt = "";
      label.prepend(img);
      panel.prepend(label, element("hr"));
    }
    const rect = anchor.getBoundingClientRect();
    panel.style.maxHeight = "calc(100dvh - " + (point ? 12 : Math.ceil(rect.bottom + 13)) + "px)";
    panel.showPopover();
    panel.style.left = fit(point?.x ?? rect.left, innerWidth - panel.offsetWidth) + "px";
    panel.style.top = fit(point?.y ?? rect.bottom + 6, innerHeight - panel.offsetHeight) + "px";
    panel.scrollTop = 0;
    if (keyboard) entries(panel)[0]?.focus();
  }

  render(panel, items) {
    panel.replaceChildren();
    for (const item of items) {
      if (item === false || item === undefined) continue;
      if (item === null) {
        if (panel.lastElementChild?.tagName === "BUTTON") panel.append(element("hr"));
        continue;
      }
      const button = element("button", "dt-item");
      button.type = "button";
      button.disabled = !!item.disabled;
      button.tabIndex = -1;
      button.setAttribute("role", item.checked == null ? "menuitem" : "menuitemcheckbox");
      button.append(icon(item.icon), element("span", "", item.label));
      if (item.checked != null) button.setAttribute("aria-checked", String(item.checked));
      if (item.keys) button.append(element("kbd", "", item.keys));
      if (item.children) {
        button.setAttribute("aria-haspopup", "menu");
        button.setAttribute("aria-expanded", "false");
        button.append(icon("ChevronRight"));
      } else if (item.checked) button.append(icon("Check"));
      if (panel === this.panel) {
        button.onpointermove = () => {
          clearTimeout(this.hover);
          if (this.parent === button) return;
          this.hover = setTimeout(() => {
            if (button.matches(":hover")) item.children ? this.openSub(button, item) : this.closeSub();
          }, 145);
        };
      }
      button.onmousedown = (e) => e.preventDefault();
      button.onclick = (event) => {
        if (item.children) return this.openSub(button, item, !event.detail);
        this.close();
        this.run(item.run);
      };
      panel.append(button);
    }
  }

  openSub(button, item, keyboard = false) {
    this.closeSub();
    this.parent = button;
    button.setAttribute("aria-expanded", "true");
    const panel = this.sub,
      rect = button.getBoundingClientRect();
    panel.setAttribute("aria-label", item.label);
    this.render(panel, item.children());
    panel.showPopover();
    const space = innerWidth - panel.offsetWidth;
    const x = rect.right + 5 <= space ? rect.right + 5 : rect.left - panel.offsetWidth - 5;
    panel.style.left = fit(x, space) + "px";
    panel.style.top = fit(rect.top - 6, innerHeight - panel.offsetHeight) + "px";
    panel.scrollTop = 0;
    if (keyboard) entries(panel)[0]?.focus({ preventScroll: true });
  }

  closeSub() {
    clearTimeout(this.hover);
    if (!this.parent) return;
    this.parent.setAttribute("aria-expanded", "false");
    this.parent = undefined;
    this.sub.hidePopover();
  }

  close(restore = true) {
    if (!this.anchor) return;
    this.closeSub();
    this.anchor.setAttribute("aria-expanded", "false");
    this.anchor = undefined;
    this.panel.hidePopover();
    if (restore && this.focus?.isConnected) this.focus.focus({ preventScroll: true });
    this.focus = undefined;
  }

  key(event) {
    if (!this.anchor || event.isComposing) return;
    clearTimeout(this.hover);
    const { key } = event;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    event.stopImmediatePropagation();
    event.preventDefault();
    const active = document.activeElement;
    const buttons = entries(this.parent ? this.sub : this.panel);
    const index = buttons.indexOf(active);
    if (key === "Escape" || key === "ArrowLeft") {
      if (this.parent) {
        this.parent.focus({ preventScroll: true });
        this.closeSub();
      } else this.close();
    } else if (key === "ArrowRight" && active?.hasAttribute("aria-haspopup") && this.panel.contains(active)) {
      active.click();
    } else if (key === "Enter" || key === " ") {
      if (this.owns(active)) active.click();
    } else if (["ArrowDown", "ArrowUp", "Tab", "Home", "End"].includes(key)) {
      const up = key === "ArrowUp" || event.shiftKey;
      const next = key === "Home" ? 0 : key === "End" ? -1 : index < 0 ? (up ? -1 : 0) : index + (up ? -1 : 1);
      buttons.at(next % buttons.length)?.focus();
    }
  }
}
