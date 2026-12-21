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
    devices.href = '/#workspace'; devices.target = '_blank'; devices.rel = 'noopener noreferrer';
    devices.onclick = event => { if (!workspaceClient.features.accountAccess) event.preventDefault(); this.close(); };
    this.menu.append(devices); this.devices = devices;
    const switchDevice = this.switchDevice = node('a', '切换设备'); switchDevice.setAttribute('role', 'menuitem');
    switchDevice.href = '/#workspace'; switchDevice.onclick = () => this.close(); this.menu.append(switchDevice);
    const security = this.security = node('a', '安全中心'); security.setAttribute('role', 'menuitem');
    security.href = '/#security'; security.target = '_blank'; security.rel = 'noopener noreferrer';
    security.onclick = () => this.close(); this.menu.append(security);
    this.share = action('分享邀请链接', () => void this.invitation());
    this.signIn = action('登录', () => this.openOnline('login'));
    this.signOut = action('退出登录', () => this.localLogin ? this.openOnline('logout') : void this.logout()); this.signOut.className = 'workspace-account-signout';
    if (!workspaceClient.features.accountAccess && document.body.dataset.cloudServer) {
      this.localLogin = new LocalWorkspaceLogin(document.body.dataset.cloudServer, signal, active => {
        this.signIn.hidden = active;
        this.signOut.hidden = !active;
      });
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
    this.account = account; this.button.replaceChildren();
    const initial = node('span', [...(account?.name || '本机')][0]); initial.setAttribute('aria-hidden', 'true'); this.button.append(initial);
    if (account?.hasAvatar) {
      const image = node('img'); image.alt = ''; image.src = '/api/profile/avatar?t=' + Date.now();
      image.onload = () => { initial.hidden = true; }; image.onerror = () => image.remove(); this.button.append(image);
    }
    this.label.textContent = account?.name || '本机用户';
    this.share.disabled = !account; this.devices.setAttribute('aria-disabled', String(!workspaceClient.features.accountAccess));
    const hint = !account ? '请在云端工作台登录后使用' : '';
    this.share.title = hint; this.devices.title = hint;
    this.security.hidden = this.switchDevice.hidden = !workspaceClient.features.accountAccess;
    if (!this.localLogin) {
      this.signIn.hidden = !workspaceClient.features.accountAccess || !!account;
      this.signOut.hidden = !account;
    }
  }
  openOnline(action) {
    if (!this.localLogin) { window.location.assign('/'); return; }
    if (!this.localLogin.open(action)) {
      this.dialog('无法打开登录页面').append(node('p', '请允许此网站打开新窗口后重试。', 'workspace-account-hint'));
    }
  }
  async refreshAccount() {
    try { const session = await accountClient.session(); if (!this.events.signal.aborted) this.renderAccount(session.authenticated ? session.account : undefined); } catch { /* Keep the last known avatar during reconnection. */ }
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
    const themeLabel = node('label', '外观'), theme = node('select'); theme.setAttribute('aria-label', '外观');
    for (const [value, label] of [['system', '跟随系统'], ['light', '浅色'], ['dark', '深色']]) { const option = node('option', label); option.value = value; theme.append(option); }
    theme.value = this.app.themePreference || 'system'; theme.onchange = () => this.app.setThemePreference(theme.value);
    themeLabel.append(theme); dialog.append(themeLabel);
    const fontLabel = node('label', '文件预览字号'), font = node('input'); font.type = 'number'; font.min = '8'; font.max = '28'; font.step = '1';
    font.value = String(this.app.previewFontSize || 12); font.setAttribute('aria-label', '文件预览字号');
    font.onchange = () => { if (font.checkValidity()) this.app.setPreviewFontSize(Number(font.value)); }; fontLabel.append(font); dialog.append(fontLabel);
    dialog.append(node('p', '设置会自动保存在当前浏览器。', 'workspace-account-hint'));
    if (this.account) { const link = node('a', '管理个人资料与邀请记录'); link.href = '/#account-tools'; link.target = '_blank'; link.rel = 'noopener noreferrer'; dialog.append(link); }
  }
  async invitation() {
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
