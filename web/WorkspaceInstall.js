import { createElement, Download, X } from 'lucide';
import './workspace-install.css';

const key = 'agentbot.workspace.install.v1';
const week = 7 * 24 * 60 * 60 * 1000;

function read() {
  try { return JSON.parse(localStorage.getItem(key)) || {}; }
  catch { return {}; }
}

function record(state) {
  const shownAt = state === 'shown' ? Date.now() : read().shownAt;
  try { localStorage.setItem(key, JSON.stringify({ state, shownAt })); return true; }
  catch { return false; }
}

function due() {
  const { state, shownAt } = read();
  return state !== 'installed' && state !== 'dismissed' && (!Number.isFinite(shownAt) || Date.now() - shownAt >= week);
}

function iosSafari() {
  const { userAgent, platform, maxTouchPoints } = navigator;
  return (/iPhone|iPad|iPod/u.test(userAgent) || (platform === 'MacIntel' && maxTouchPoints > 1))
    && /Version\/.*Safari\//u.test(userAgent) && !/CriOS|FxiOS|EdgiOS|OPiOS/u.test(userAgent);
}

// Listen before the online Workspace finishes connecting. Chrome may offer installation during login.
export class WorkspaceInstall {
  constructor() {
    const display = matchMedia('(display-mode: standalone), (display-mode: minimal-ui), (display-mode: window-controls-overlay)');
    const installed = () => { record('installed'); this.hide(); };
    if (navigator.standalone || display.matches) { installed(); return; }
    this.manual = iosSafari();
    display.addEventListener('change', () => { if (display.matches) installed(); });
    window.addEventListener('appinstalled', installed);
    window.addEventListener('beforeinstallprompt', event => {
      event.preventDefault();
      if (!due() || typeof event.prompt !== 'function') return;
      this.offer = event;
      this.schedule();
    });
    window.addEventListener('storage', event => { if (event.key === key && !due()) this.hide(); });
    document.addEventListener('visibilitychange', () => this.schedule());
  }

  connect(app) {
    if (this.app === app) return;
    this.app = app;
    if (!app && this.panel) this.hide();
    else this.schedule();
  }

  schedule() {
    clearTimeout(this.timer);
    if (!this.app || this.panel || document.hidden || (!this.manual && !this.offer) || !due()) return;
    this.timer = setTimeout(() => this.show(), 1200);
  }

  show() {
    if (!this.app?.isConnected || document.hidden || !due() || !record('shown')) return;
    const panel = this.panel = document.createElement('section');
    panel.className = 'workspace-install';
    panel.setAttribute('aria-label', '安装 AgentBot 工作台');
    panel.innerHTML = '<img alt="" width="42" height="42"><div><strong>安装 AgentBot 工作台</strong><p></p></div>'
      + '<button type="button" class="workspace-install-close" aria-label="关闭安装提醒"></button>'
      + '<div class="workspace-install-actions"><button type="button">不再提醒</button><button type="button"></button></div>';
    panel.querySelector('img').src = document.querySelector('link[rel="icon"][type="image/svg+xml"]')?.href || document.body.dataset.workspaceLogo;
    panel.querySelector('p').textContent = this.manual
      ? '轻点 Safari 的「分享」，选择「添加到主屏幕」。'
      : /Android/u.test(navigator.userAgent) ? '下次可以直接从主屏幕打开工作台。' : '下次可以直接从桌面打开工作台。';
    const [close, dismiss, install] = panel.querySelectorAll('button');
    close.append(createElement(X));
    close.onclick = () => this.hide();
    dismiss.onclick = () => { record('dismissed'); this.hide(); };
    if (this.manual) install.textContent = '已添加';
    else install.append(createElement(Download), '立即安装');
    install.onclick = () => {
      if (this.manual) { record('installed'); this.hide(); }
      else void this.install(this.offer);
    };
    this.events = new AbortController();
    const { signal } = this.events;
    document.addEventListener('keydown', event => { if (event.key === 'Escape') this.hide(); }, { signal });
    document.addEventListener('pointerdown', event => { if (!panel.contains(event.target)) this.hide(); }, { signal });
    this.app.append(panel);
  }

  async install(offer) {
    this.hide();
    try {
      const choice = await offer.prompt() ?? await offer.userChoice;
      if (choice?.outcome === 'accepted') record('installed');
      else if (choice?.outcome === 'dismissed' && read().state !== 'installed') record('dismissed');
    } catch { /* A stale browser offer is not a user cancellation. */ }
  }

  hide() {
    clearTimeout(this.timer);
    this.events?.abort();
    this.panel?.remove();
    this.panel = this.offer = undefined;
  }
}
