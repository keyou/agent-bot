// The local Profile owns the registration. The browser only opens its consent URL.
export class LocalWorkspaceLogin {
  constructor(app, signal, render, report) {
    this.app = app;
    this.signal = signal;
    this.render = render;
    this.report = report;
    this.revision = 0;
    window.addEventListener('focus', () => void this.refresh(), { signal });
    signal.addEventListener('abort', () => clearTimeout(this.timer), { once: true });
  }
  async refresh() {
    if (this.busy || this.signal.aborted || !this.app.sessions?.csrf) return;
    const revision = ++this.revision;
    clearTimeout(this.timer);
    try {
      const state = await this.app.sessions.fetch('/device-login', { signal: this.signal });
      if (revision !== this.revision || this.signal.aborted) return;
      this.render(state);
      if (this.started && !state.pending) {
        this.started = false;
        if (!state.signedIn) this.report('设备未登录', '授权已取消、已过期或注册未完成，请重新登录。');
      }
      this.pending = state.pending;
    } catch { /* Keep the last local state while the host reconnects. */ }
    if (revision === this.revision && this.pending && !this.signal.aborted) {
      this.timer = setTimeout(() => void this.refresh(), 1500);
    }
  }
  async change(action) {
    if (this.busy || this.signal.aborted || !this.app.sessions?.csrf) return;
    const login = action === 'login';
    let tab;
    if (login) {
      // Reserve the tab during the user gesture, before requesting the one-time URL.
      tab = window.open('about:blank', '_blank');
      if (!tab) return this.report('无法打开登录页面', '请允许此网站打开新窗口后重试。');
      tab.opener = null;
      tab.document.title = '正在打开设备授权';
      tab.document.body.textContent = '正在打开设备授权…';
    }
    this.busy = true;
    this.revision++;
    clearTimeout(this.timer);
    try {
      const state = await this.app.sessions.fetch('/device-login', { body: { action }, signal: this.signal, timeout: 60_000 });
      if (tab) {
        const url = new URL(state.url);
        if (url.origin !== document.body.dataset.cloudServer || url.pathname !== '/' || !url.searchParams.has('login')) {
          throw new Error('设备授权地址无效。');
        }
        if (!tab.closed) tab.location.replace(url.href);
        this.started = true;
      }
      this.pending = state.pending;
      this.render(state);
    } catch (error) {
      tab?.close();
      if (!this.signal.aborted) this.report(login ? '登录失败' : '退出登录失败', error.message);
    } finally {
      this.busy = false;
      void this.refresh();
    }
  }
}
