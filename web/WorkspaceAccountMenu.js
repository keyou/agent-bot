import { createElement, X } from 'lucide';
import { accountClient } from './client/AccountClient.js';
import { workspaceClient } from './client/WorkspaceClient.js';
import { LocalWorkspaceLogin } from './client/LocalWorkspaceLogin.js';
import './workspace-account.css';

const node = (tag, text, className) => { const value = document.createElement(tag); if (text) value.textContent = text; if (className) value.className = className; return value; };

export class WorkspaceAccountMenu {
  constructor(app, bar) {
    this.app = app; this.events = new AbortController();
    const { signal } = this.events;
    this.button = node('button', '', 'icon-control workspace-account-toggle');
    this.button.type = 'button'; this.button.setAttribute('aria-label', '用户菜单');
    this.button.dataset.tooltip = '用户菜单'; this.button.setAttribute('aria-haspopup', 'menu');
    this.button.setAttribute('aria-expanded', 'false');
    bar.prepend(this.button);
    this.menu = node('div', '', 'workspace-account-menu'); this.menu.id = 'workspace-account-menu';
    this.menu.setAttribute('role', 'menu'); this.menu.setAttribute('aria-label', '用户菜单');
    this.menu.setAttribute('popover', 'auto'); this.menu.hidden = true;
    this.button.setAttribute('aria-controls', this.menu.id);
    const label = this.label = node('div', '', 'workspace-account-name'); this.menu.append(label);
    const action = (text, handler) => {
      const button = node('button', text); button.type = 'button'; button.setAttribute('role', 'menuitem');
      button.onclick = () => { this.close(); handler(); }; this.menu.append(button); return button;
    };
    action('工作台设置', () => this.settings());
    const devices = node('a', '设备管理'); devices.setAttribute('role', 'menuitem');
    devices.target = '_blank'; devices.rel = 'noopener noreferrer';
    devices.onclick = event => { if (!this.account) event.preventDefault(); this.close(); };
    this.menu.append(devices); this.devices = devices;
    const switchDevice = this.switchDevice = node('a', '切换设备'); switchDevice.setAttribute('role', 'menuitem');
    switchDevice.onclick = () => this.close(); this.menu.append(switchDevice);
    const security = this.security = node('a', '安全中心'); security.setAttribute('role', 'menuitem');
    security.target = '_blank'; security.rel = 'noopener noreferrer';
    security.onclick = () => this.close(); this.menu.append(security);
    this.share = action('分享邀请链接', () => void this.invitation());
    this.signIn = action('登录', () => this.localLogin ? void this.localLogin.change('login') : window.location.assign('/'));
    this.signOut = action('退出登录', () => this.localLogin ? this.confirmDeviceLogout() : void this.logout()); this.signOut.className = 'workspace-account-signout';
    if (!workspaceClient.features.accountAccess && document.body.dataset.cloudServer && document.body.dataset.workspaceApp) {
      this.signIn.hidden = this.signOut.hidden = true;
      this.localLogin = new LocalWorkspaceLogin(app, signal, ({ enabled, signedIn, pending, account }) => {
        this.deviceLoginState = { enabled, signedIn, pending };
        this.renderAccount(signedIn ? account : undefined);
        this.signIn.hidden = !enabled || signedIn;
        this.signIn.textContent = pending ? '继续授权' : '登录';
        this.signOut.hidden = !enabled || !signedIn;
        app.dispatchEvent(new Event('workspace-device-login'));
      }, (title, message) => this.dialog(title).append(node('p', message, 'workspace-account-hint')));
    }
    app.append(this.menu); this.renderAccount(workspaceClient.account);
    this.button.onclick = () => this.opened ? this.close() : this.open();
    this.menu.addEventListener('toggle', event => { if (event.newState === 'closed') this.close(); }, { signal });
    this.menu.addEventListener('keydown', event => {
      if (event.key === 'Escape') { this.close(); this.button.focus(); return; }
      const items = [...this.menu.querySelectorAll('[role=menuitem]:not([hidden]):not(:disabled):not([aria-disabled=true])')];
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const current = items.indexOf(document.activeElement), next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (current + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
      items[next]?.focus();
    }, { signal });
    for (const event of ['resize', 'scroll']) window.addEventListener(event, () => this.close(), { signal });
    window.addEventListener('focus', () => { if (workspaceClient.features.accountAccess) void this.refreshAccount(); }, { signal });
  }
  renderAccount(account) {
    if (this.localLogin && this.account && account && this.account.name === account.name
        && this.account.avatar === account.avatar && this.account.origin === account.origin) return;
    this.account = account;
    this.accountOrigin = this.localLogin ? account?.origin : location.origin;
    this.button.replaceChildren();
    const initial = node('span', [...(account?.name || '本机')][0], 'workspace-icon'); initial.setAttribute('aria-hidden', 'true'); this.button.append(initial);
    if (account?.hasAvatar || account?.avatar) {
      const image = node('img', '', 'workspace-icon'); image.alt = '';
      image.src = account.avatar ? 'data:image/webp;base64,' + account.avatar : '/api/profile/avatar?t=' + Date.now();
      image.onload = () => { initial.hidden = true; }; image.onerror = () => image.remove(); this.button.append(image);
    }
    this.label.textContent = account?.name || '本机用户';
    this.share.disabled = !account; this.devices.setAttribute('aria-disabled', String(!account));
    const hint = !account ? '请先登录' : '';
    this.share.title = hint; this.devices.title = hint;
    this.security.hidden = this.switchDevice.hidden = !account;
    if (account) {
      this.devices.href = this.switchDevice.href = new URL('/#workspace', this.accountOrigin).href;
      this.security.href = new URL('/#security', this.accountOrigin).href;
    } else {
      for (const link of [this.devices, this.switchDevice, this.security]) link.removeAttribute('href');
    }
    if (!this.localLogin) {
      this.signIn.hidden = !workspaceClient.features.accountAccess || !!account;
      this.signOut.hidden = !account;
    }
  }
  confirmDeviceLogout() {
    const dialog = this.dialog('退出本机登录？'), confirm = node('button', '退出登录');
    confirm.type = 'button';
    confirm.onclick = () => { dialog.close(); void this.localLogin.change('logout'); };
    dialog.append(node('p', '退出后，账号将无法再远程访问这台电脑。浏览器中的网站登录不受影响。'), confirm);
  }
  async refreshAccount() {
    try {
      const session = await accountClient.session();
      if (this.events.signal.aborted) return;
      workspaceClient.setServerCapabilities(session.workspaceCapabilities);
      this.renderAccount(session.authenticated ? session.account : undefined);
    } catch { /* Keep the last known avatar during reconnection. */ }
  }
  open() {
    void this.localLogin?.refresh();
    this.app.tooltips?.dismiss(); this.menu.hidden = false; this.opened = true;
    this.menu.showPopover?.();
    const rect = this.button.getBoundingClientRect(), width = this.menu.getBoundingClientRect().width || 216;
    this.menu.style.left = Math.max(8, Math.min(rect.right - width, innerWidth - width - 8)) + 'px';
    this.menu.style.top = (rect.bottom + 6) + 'px';
    this.button.setAttribute('aria-expanded', 'true'); this.menu.querySelector('button')?.focus();
  }
  close() {
    this.opened = false; this.menu.hidePopover?.(); this.menu.hidden = true; this.button.setAttribute('aria-expanded', 'false');
  }
  dialog(title) {
    this.dialogNode?.remove();
    const dialog = this.dialogNode = node('dialog', '', 'workspace-account-dialog');
    const header = node('header'), heading = node('h2', title), close = node('button', '×');
    heading.id = 'workspace-account-dialog-title'; dialog.setAttribute('aria-labelledby', heading.id);
    close.type = 'button'; close.setAttribute('aria-label', '关闭'); close.onclick = () => dialog.close();
    header.append(heading, close); dialog.append(header); this.app.append(dialog);
    dialog.addEventListener('close', () => { dialog.remove(); this.button.focus(); }, { once: true });
    dialog.addEventListener('click', event => { if (event.target !== dialog) return; const rect = dialog.getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close(); });
    dialog.showModal(); return dialog;
  }
  settings() {
    const dialog = this.dialog('工作台设置');
    dialog.classList.add('workspace-preferences');
    dialog.querySelector('header button').replaceChildren(createElement(X));
    const appearance = node('div', '', 'workspace-appearance');
    const themeLabel = node('label', '外观'), theme = node('select'); theme.setAttribute('aria-label', '外观');
    for (const [value, label] of [['system', '跟随系统'], ['light', '浅色'], ['dark', '深色']]) { const option = node('option', label); option.value = value; theme.append(option); }
    theme.value = this.app.themePreference || 'system'; theme.onchange = () => this.app.setThemePreference(theme.value);
    themeLabel.append(theme);
    const fontLabel = node('label', '文件预览字号'), font = node('input'); font.type = 'number'; font.min = '8'; font.max = '28'; font.step = '1';
    font.value = String(this.app.previewFontSize || 12); font.setAttribute('aria-label', '文件预览字号');
    font.onchange = () => { if (font.checkValidity()) this.app.setPreviewFontSize(Number(font.value)); };
    fontLabel.append(font);
    appearance.append(themeLabel, fontLabel);
    dialog.append(appearance);
    this.app.sessions?.renderSuggestionSettings(dialog);
    const footer = node('footer', '', 'workspace-account-hint');
    footer.append(node('span','外观和字号保存在当前浏览器。'));
    dialog.append(footer);
    if (this.account) { const link = node('a', '管理个人资料与邀请记录'); link.href = new URL('/#account-tools', this.accountOrigin).href; link.target = '_blank'; link.rel = 'noopener noreferrer'; footer.append(link); }
  }
  async invitation() {
    if (this.localLogin) {
      window.open(new URL('/#invited-users', this.accountOrigin).href, '_blank', 'noopener,noreferrer');
      return;
    }
    const dialog = this.dialog('分享邀请链接'), status = node('p', '正在生成邀请链接…'); status.setAttribute('role', 'status'); dialog.append(status);
    try {
      const session = await accountClient.session();
      if (!session.authenticated) throw new Error('登录已过期，请重新登录。');
      const result = await accountClient.invite(); if (!dialog.isConnected) return;
      const label = node('label', '邀请链接'), input = node('input'); input.readOnly = true; input.value = result.url; input.setAttribute('aria-label', '邀请链接'); label.append(input);
      const copy = node('button', '复制邀请链接'); copy.type = 'button';
      copy.onclick = async () => {
        try { await navigator.clipboard.writeText(result.url); status.textContent = '邀请链接已复制。'; }
        catch { input.focus(); input.select(); status.textContent = '请复制已选中的邀请链接。'; }
      };
      status.textContent = '7 天内有效，最多邀请 ' + result.maxUses + ' 人注册。';
      dialog.append(label, node('p', '有效期至 ' + new Date(result.expiresAt).toLocaleString(), 'workspace-account-hint'), copy);
    } catch (error) { if (dialog.isConnected) status.textContent = error.message; }
  }
  async logout() {
    if (this.signOut.disabled) return;
    this.signOut.disabled = true; this.signOut.textContent = '正在退出…';
    try { await accountClient.logout(); window.location.replace('/'); }
    catch (error) {
      if (error.status === 401) { window.location.replace('/'); return; }
      const dialog = this.dialog('退出登录失败'); dialog.append(node('p', error.message, 'workspace-account-hint'));
    } finally { this.signOut.disabled = false; this.signOut.textContent = '退出登录'; }
  }
  dispose() { this.events.abort(); this.close(); this.dialogNode?.remove(); this.menu.remove(); this.button.remove(); }
}
