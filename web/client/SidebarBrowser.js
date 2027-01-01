import {platform} from '../platform/PlatformServices.js';
// A native web view sits above Chromium's DOM. Only expose its slot while unobstructed.
export class SidebarBrowser {
  constructor(panel, tab, url) {
    this.panel = panel;
    this.tab = tab;
    this.url = url;
    this.id = crypto.randomUUID();
    this.api = platform;
    this.slot = document.createElement('div');
    this.slot.className = 'workspace-frame desktop-browser-slot';
    this.unsubscribe = this.api.controls((event) => {
      if (event.type !== 'browser' || event.id !== this.id) return;
      if (event.error) {
        this.failed = true;
        this.bounds = undefined;
        this.slot.textContent = '网页加载失败（' + event.error + '）。请刷新或在系统浏览器中打开。';
        return;
      }
      this.back = event.back;
      this.forward = event.forward;
      this.url = event.url;
      const title = event.title || this.url;
      if (tab.pageTitle !== title) {
        tab.pageTitle = title;
        if (panel.tabs.get(tab.key) === tab) panel.renderTabs();
      }
      if (panel.addressPicker?.tab !== tab) return;
      this.link.href = this.url;
      if (document.activeElement !== panel.addressInput) panel.updateAddress();
      panel.updateNavigation();
    });
    this.queue = () => {
      if (!this.active || this.pending) return;
      this.pending = requestAnimationFrame(() => {
        this.pending = undefined;
        this.layout();
      });
    };
  }

  send(action, bounds) {
    this.api.browser({ id: this.id, action, ...(bounds && { url: this.url, bounds }) });
  }

  attach(link, refresh) {
    this.link = link;
    link.href = this.url;
    if (refresh) {
      if (!this.failed) this.send('reload');
      this.failed = false;
      this.slot.textContent = '';
    }
    this.panel.updateAddress();
    this.panel.updateNavigation();
    this.queue();
  }

  sync(active) {
    if (this.active === active) return;
    this.active = active;
    if (!active) {
      this.resize?.disconnect();
      this.intersection?.disconnect();
      this.changes?.disconnect();
      this.events?.abort();
      cancelAnimationFrame(this.pending);
      this.pending = undefined;
      this.hide();
      return;
    }
    this.events = new AbortController();
    const options = { capture: true, signal: this.events.signal };
    for (const name of ['toggle', 'close', 'transitionend', 'fullscreenchange'])
      document.addEventListener(name, this.queue, options);
    window.addEventListener('resize', this.queue, options);
    this.resize = new ResizeObserver(this.queue);
    this.resize.observe(this.slot);
    this.intersection = new IntersectionObserver(this.queue);
    this.intersection.observe(this.slot);
    this.changes = new MutationObserver(this.queue);
    this.changes.observe(this.panel.toolbar, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['hidden'],
    });
    const app = this.panel.closest('agentbot-workspace');
    if (app) this.changes.observe(app, { attributes: true });
    this.changes.observe(document.body, { childList: true });
    this.changes.observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ['open'] });
    this.queue();
  }

  hide() {
    if (this.bounds) this.send('hide');
    this.bounds = undefined;
  }

  layout() {
    if (!this.active || this.failed || !this.slot.isConnected) return this.hide();
    const app = this.panel.closest('agentbot-workspace');
    const rect = this.slot.getBoundingClientRect();
    if (
      !app ||
      !rect.width ||
      !rect.height ||
      (innerWidth > 950 ? app.panelCollapsed('files') : app.dataset.pane !== 'files') ||
      document.querySelector('dialog[open]') ||
      this.panel.addressPicker?.list.hidden === false
    )
      return this.hide();
    for (const popup of document.querySelectorAll(':popover-open')) {
      const r = popup.getBoundingClientRect();
      if (
        r.left < rect.right &&
        r.right > rect.left &&
        r.top < rect.bottom &&
        r.bottom > rect.top &&
        getComputedStyle(popup).pointerEvents !== 'none'
      )
        return this.hide();
    }
    const { x, y, width, height } = rect;
    if (this.bounds && ['x', 'y', 'width', 'height'].every((key) => rect[key] === this.bounds[key])) return;
    this.bounds = { x, y, width, height };
    this.send('show', this.bounds);
  }

  close() {
    this.sync(false);
    this.unsubscribe();
    this.send('close');
  }
}
