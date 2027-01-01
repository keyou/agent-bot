import {platform} from './platform/PlatformServices.js';
import { createElement, Monitor, Cloud, X, Shield, ChevronLeft, ChevronRight, RefreshCw, ChartNoAxesColumn } from 'lucide';
import { mountWorkspaceUsage } from './WorkspaceUsage.js';
import { WorkspaceUpdates } from './WorkspaceUpdates.js';
import { accountClient } from './client/AccountClient.js';
import { deviceDisplayName, rememberDeviceName } from './client/DeviceNameCache.js';
import { workspaceClient } from './client/WorkspaceClient.js';
import { LocalWorkspaceLogin } from './client/LocalWorkspaceLogin.js';
import { deviceNameButton, editDeviceName } from './DeviceNameDialog.js';
import { localWorkspaceLink, workspaceModeTarget } from './client/WorkspaceMode.js';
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
    const header = node('div', '', 'workspace-account-identity');
    this.label = node('div', '', 'workspace-account-name');
    const device = node('div', '', 'workspace-account-device');
    this.deviceName = node('span', '正在获取设备名称…');
    this.deviceNumber = node('small');
    const rename = this.rename = deviceNameButton();
    rename.disabled = true;
    rename.dataset.tooltip = rename.title;
    rename.onclick = () => {
      const previous = this.deviceName.textContent;
      this.close();
      editDeviceName(previous, async name => {
        const saved = await this.app.sessions.fetch('/device-name', { body: { name, previous } });
        rememberDeviceName(workspaceClient.account?.id, workspaceClient.device?.id, saved.name);
        this.showDevice(saved.name, this.currentDeviceNumber);
      }, this.button);
    };
    if (workspaceClient.device) {
      this.showDevice(deviceDisplayName(workspaceClient.account?.id, workspaceClient.device), workspaceClient.device.deviceNumber);
    }
    device.append(createElement(Monitor), this.deviceName, rename, this.deviceNumber);
    header.append(this.label, device, this.createModeSwitch()); this.menu.append(header);
    const action = (text, handler) => {
      const button = node('button', text); button.type = 'button'; button.setAttribute('role', 'menuitem');
      button.onclick = () => { this.close(); handler(); }; this.menu.append(button); return button;
    };
    action('工作台设置', () => this.settings());
    if (platform.profile) {
      action('管理在线账号', () => void platform.profile.manage('account-tools'));
    }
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
    this.updates = new WorkspaceUpdates(this, signal);
    this.signIn = action('登录', () => this.localLogin ? void this.localLogin.change('login') : window.location.assign('/'));
    this.signOut = action('退出登录', () => this.localLogin || platform.profile ? this.confirmDeviceLogout() : void this.logout());
    this.signOut.className = 'workspace-account-signout';
    // Desktop sign-in belongs to the client. A registered host may outlive any desktop session.
    if (!platform.profile && !workspaceClient.features.accountAccess && document.body.dataset.cloudServer && document.body.dataset.workspaceApp) {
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
    app.append(this.menu);
    if (!platform.profile) this.renderAccount(workspaceClient.account);
    this.button.onclick = () => this.menu.hidden ? this.open() : this.close();
    this.button.oncontextmenu = this.menu.oncontextmenu = event => {
      event.preventDefault(); event.stopPropagation(); this.open(true);
    };
    this.menu.addEventListener('toggle', event => {
      if (event.newState === 'closed') this.close();
    }, { signal });
    this.menu.addEventListener('keydown', event => this.menuKey(event), { signal });
    for (const event of ['resize', 'scroll']) window.addEventListener(event, () => this.close(), { signal });
    window.addEventListener('focus', () => { if (!platform.profile && workspaceClient.features.accountAccess) void this.refreshAccount(); }, { signal });
  }
  menuKey(event) {
    if (event.key === 'Escape') { this.close(); this.button.focus(); return; }
    if (event.target.matches('[role=menuitemradio]') && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
      event.preventDefault();
      this.menu.querySelector('[role=menuitemradio]:enabled:not(:focus)')?.focus();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = [...this.menu.querySelectorAll('[role^=menuitem]:not([hidden]):not(:disabled):not([aria-disabled=true])')];
    event.preventDefault();
    const current = items.indexOf(document.activeElement), next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (current + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
    items[next]?.focus();
  }
  createModeSwitch() {
    const group = node('div', '', 'workspace-mode-switch');
    group.setAttribute('role', 'group'); group.setAttribute('aria-label', '连接模式');
    for (const [online, label, icon] of [[false, '本机', Monitor], [true, '在线', Cloud]]) {
      const item = node('button'), current = online === workspaceClient.features.accountAccess;
      item.type = 'button'; item.setAttribute('role', 'menuitemradio');
      item.setAttribute('aria-label', label + '模式');
      item.setAttribute('aria-checked', String(current));
      item.append(createElement(icon), label);
      if (!current) {
        this.modeSwitch = item;
        item.onclick = () => {
          if (item.disabled) return;
          if (online) return void this.checkMode(true);
          // Open synchronously during the click so the browser retains user activation.
          const href = localWorkspaceLink(this.localTarget, this.app.taskFromUrl(location.href));
          this.close();
          window.open(href, '_blank', 'noopener,noreferrer');
        };
      }
      group.append(item);
    }
    if (platform.profile) group.hidden = true;
    return group;
  }
  showDevice(name, number) {
    this.currentDeviceNumber = number;
    this.rename.disabled = !name;
    this.deviceName.textContent = name || '设备名称不可用';
    this.deviceName.title = name ? '当前设备：' + name : '';
    this.deviceNumber.textContent = number ? 'ID ' + number : '';
    this.deviceNumber.hidden = !number;
  }
  async checkMode(navigate = false) {
    this.modeCheck?.abort();
    const { signal } = this.modeCheck = new AbortController();
    const item = this.modeSwitch;
    const disable = reason => {
      item.disabled = true; item.dataset.tooltip = reason; item.setAttribute('aria-description', reason);
    };
    disable('正在检查连接状态…');
    try {
      const online = workspaceClient.features.accountAccess;
      const result = await workspaceModeTarget(this.app.sessions, online, signal);
      if (signal.aborted) return;
      const { target, deviceName, deviceNumber, reason } = result;
      const selected = workspaceClient.device;
      if (!selected || (deviceName && deviceNumber === selected.deviceNumber)) {
        rememberDeviceName(workspaceClient.account?.id, selected?.id, deviceName);
        this.showDevice(deviceName, deviceNumber);
      }
      if (!target) return disable(reason);
      if (online) {
        const issue = workspaceClient.capabilityIssue('local-handoff');
        if (issue) return disable(issue);
        this.localTarget = result;
      }
      item.disabled = false; delete item.dataset.tooltip; item.removeAttribute('aria-description');
      if (navigate) {
        const task = this.app.taskFromUrl(location.href);
        if (task) target.searchParams.set('task', task);
        this.close();
        location.assign(target.href);
      }
    } catch (error) {
      if (signal.aborted) return;
      if (!this.deviceName.title) this.deviceName.textContent = '设备名称不可用';
      disable(error.status === 404 ? '当前设备版本不支持切换模式，请更新 AgentBot。' : '无法确认设备连接状态，请重新连接后重试。');
    }
  }
  renderAccount(account) {
    if (this.localLogin && this.account && account && this.account.name === account.name
        && this.account.avatar === account.avatar && this.account.origin === account.origin) return;
    this.account = account;
    this.accountOrigin = platform.profile?.context.cloudServer || (this.localLogin ? account?.origin : location.origin);
    if (platform.profile) this.share.hidden = true;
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
    this.security.hidden = !account;
    this.switchDevice.hidden = !!platform.profile || !account;
    if (account) {
      this.devices.href = this.switchDevice.href = new URL('/#workspace', this.accountOrigin).href;
      this.security.href = new URL('/#security', this.accountOrigin).href;
    } else {
      for (const link of [this.devices, this.switchDevice, this.security]) link.removeAttribute('href');
    }
    if (!this.localLogin) {
      this.signIn.hidden = !!platform.profile || !workspaceClient.features.accountAccess || !!account;
      this.signOut.hidden = !account;
    }
  }
  confirmDeviceLogout() {
    const desktop = platform.profile;
    const dialog = this.dialog(desktop ? '退出登录？' : '退出本机登录？'), confirm = node('button', '退出登录');
    confirm.type = 'button';
    const note = node('p', desktop ? (this.account?.local ? '客户端和本机服务将一起退出登录，其他设备将无法再远程访问这台电脑。' : '客户端将断开远程设备。')
      + '浏览器中的网站登录不受影响。' : '退出后，账号将无法再远程访问这台电脑。浏览器中的网站登录不受影响。');
    confirm.onclick = async () => {
      if (!desktop) { dialog.close(); void this.localLogin.change('logout'); return; }
      confirm.disabled = true;
      try { await desktop.logout(); dialog.close(); }
      catch (error) { note.textContent = error.message; confirm.disabled = false; }
    };
    dialog.append(note, confirm);
  }
  async refreshAccount() {
    try {
      const session = await accountClient.session();
      if (this.events.signal.aborted) return;
      workspaceClient.setServerCapabilities(session.workspaceCapabilities);
      this.renderAccount(session.authenticated ? session.account : undefined);
    } catch { /* Keep the last known avatar during reconnection. */ }
  }
  open(focusMode = false) {
    const menu = this.menu;
    this.app.tooltips?.dismiss();
    if (menu.hidden) {
      void this.localLogin?.refresh();
      menu.hidden = false;
      this.button.setAttribute('aria-expanded', 'true');
    }
    void this.checkMode();
    menu.showPopover?.();
    const rect = this.button.getBoundingClientRect(), width = menu.getBoundingClientRect().width || 216;
    menu.style.left = Math.max(8, Math.min(rect.right - width, innerWidth - width - 8)) + 'px';
    menu.style.top = (rect.bottom + 6) + 'px';
    menu.querySelector(focusMode ? '[aria-checked=true]' : '[role=menuitem]')?.focus();
  }
  close() {
    const menu = this.menu;
    if (menu.hidden) return;
    this.modeCheck?.abort();
    menu.hidePopover?.(); menu.hidden = true; this.button.setAttribute('aria-expanded', 'false');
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
  settings(initial) {
    const dialog = this.dialog('工作台设置');
    dialog.classList.add('workspace-preferences');
    dialog.querySelector('header button').replaceChildren(createElement(X));
    const header = dialog.querySelector('header'), title = header.querySelector('h2');
    const back = node('button'), nav = node('nav'), pages = new Map();
    back.type = 'button'; back.setAttribute('aria-label','返回设置'); back.append(createElement(ChevronLeft));
    header.prepend(back);
    nav.setAttribute('aria-label','设置分类');
    dialog.append(nav);
    const narrow = matchMedia('(max-width: 640px)');
    let selected = initial || this.lastCategory || 'display', detail = !!initial;
    const show = () => {
      const mobile = narrow.matches;
      nav.hidden = mobile && detail;
      if (mobile) { nav.removeAttribute('role'); nav.removeAttribute('aria-orientation'); }
      else { nav.setAttribute('role','tablist'); nav.setAttribute('aria-orientation','vertical'); }
      back.hidden = !nav.hidden;
      title.textContent = nav.hidden ? pages.get(selected).label : '工作台设置';
      for (const [key,{button,page}] of pages) {
        const active = key === selected;
        page.hidden = !active || (mobile && !detail);
        button.tabIndex = mobile || active ? 0 : -1;
        if (mobile) {
          button.removeAttribute('role'); button.removeAttribute('aria-selected'); page.removeAttribute('role');
        } else {
          button.setAttribute('role','tab'); button.setAttribute('aria-selected',String(active));
          page.setAttribute('role','tabpanel');
        }
        if (!page.hidden) page.dispatchEvent(new Event('show'));
      }
    };
    const addPage = (key, icon, label) => {
      const button = node('button'), page = node('section','','workspace-pref-page');
      button.type = 'button'; button.id = 'pref-tab-' + key;
      page.id = 'pref-page-' + key; page.hidden = true; page.tabIndex = 0;
      page.setAttribute('aria-labelledby',button.id); button.setAttribute('aria-controls',page.id);
      button.append(createElement(icon),label,createElement(ChevronRight));
      page.append(node('h3',label,'workspace-pref-title'));
      button.onclick = () => {
        selected = key; detail = true;
        if (!narrow.matches) this.lastCategory = key;
        show();
        if (narrow.matches) back.focus();
      };
      pages.set(key,{page,button,label}); nav.append(button); dialog.append(page);
      return page;
    };
    back.onclick = () => { detail = false; show(); pages.get(selected).button.focus({preventScroll:true}); };
    nav.onkeydown = event => {
      if (narrow.matches || !['Home','End','ArrowUp','ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      const buttons = [...nav.children], index = buttons.indexOf(event.target);
      const next = buttons[event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length-1
        : (index + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length];
      next.click(); next.focus();
    };
    narrow.addEventListener('change',show);
    dialog.addEventListener('close',() => narrow.removeEventListener('change',show),{once:true});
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
    const display = addPage('display',Monitor,'显示');
    display.append(appearance);
    this.app.sessions?.renderSuggestionSettings(dialog,addPage);
    if (this.app.sessions?.csrf) mountWorkspaceUsage(addPage('stats',ChartNoAxesColumn,'使用统计'),dialog,this.app.sessions);
    if (this.app.sessions?.canManageNetwork) this.networkSettings(addPage('network',Shield,'工作台直连'));
    if (this.updates.state) this.updates.mount(addPage('updates',RefreshCw,'软件更新'),dialog);
    if (this.account) {
      const footer = node('footer', '', 'workspace-account-hint');
      const link = node('a', '管理个人资料与邀请记录');
      link.href = new URL('/#account-tools', this.accountOrigin).href;
      link.target = '_blank'; link.rel = 'noopener noreferrer';
      footer.append(link); display.append(footer);
    }
    if (!pages.has(selected)) selected = 'display';
    show();
    (nav.hidden ? back : pages.get(selected).button).focus();
  }
  networkSettings(section) {
    const sessions = this.app.sessions;
    const status = node('p', '', 'workspace-account-hint');
    status.setAttribute('role', 'status');
    section.append(status);
    let loaded = false;
    section.addEventListener('show',async () => {
      if (loaded) return;
      loaded = true;
      status.textContent = '正在读取配置…';
      let saved;
      try { saved = await sessions.fetch('/network-settings'); }
      catch (error) { status.textContent = error.message; loaded = false; return; }
      if (!section.isConnected) return;
      const form = node('form', '', 'workspace-network-settings');
      const choice = (label, options, value) => {
        const field = node('label', label), select = node('select');
        for (const [key, title] of options) select.add(new Option(title, key));
        select.value = value; field.append(select); form.append(field); return select;
      };
      const hosts = [['127.0.0.1', '仅本机 · 127.0.0.1'], ['0.0.0.0', '所有网卡 · 0.0.0.0']];
      if (!hosts.some(([ip]) => ip === saved.host)) hosts.push([saved.host, saved.host]);
      const host = choice('监听地址', hosts, saved.host);
      const local = '127.0.0.0/8, ::1/128';
      const policies = [['all', '所有来源'], [local, '仅本机'], ['custom', '指定 IP 或网段'], ['none', '关闭直连']];
      const preset = value => policies.some(([key]) => key === value) ? value : 'custom';
      const policy = choice('免登录直连来源', policies, preset(saved.allowFrom));
      const custom = node('label', '允许的 IP 或 CIDR 网段（逗号分隔）'), input = node('input');
      input.type = 'text'; input.placeholder = '127.0.0.1, 192.168.1.0/24'; input.maxLength = 6400;
      input.value = policy.value === 'custom' ? saved.allowFrom : '';
      custom.append(input);
      const warn = node('p', '', 'workspace-account-hint'), save = node('button', '保存并安全重启');
      save.type = 'submit'; form.append(custom, warn, save); section.insertBefore(form, status);
      const allowFrom = () => policy.value === 'custom' ? input.value.trim() : policy.value;
      const refresh = () => {
        custom.hidden = input.disabled = policy.value !== 'custom';
        input.required = !input.disabled;
        const ranges = allowFrom().split(/[,，]/).map(value => value.trim());
        const exposed = host.value !== '127.0.0.1' && (allowFrom() === 'all' || ranges.some(range => range.endsWith('/0')));
        warn.classList.toggle('exposed', exposed);
        warn.textContent = exposed ? '所有能连到此地址的设备都可免登录使用文件、终端，并管理更新和直连设置。'
          : policy.value === 'none' ? '重启后本机也不能直连。请先确认已开通在线访问。'
          : policy.value === 'custom' ? '要保留本机直连，请在列表中包含 127.0.0.1。'
          : '仅影响直连，不改变在线访问权限。';
        status.textContent = '';
        save.disabled = !allowFrom() || (host.value === saved.host && allowFrom() === saved.allowFrom);
      };
      form.oninput = refresh;
      form.onsubmit = async event => {
        event.preventDefault();
        if (save.disabled) return;
        const body = { revision: saved.revision, host: host.value, allowFrom: allowFrom() };
        host.disabled = policy.disabled = input.disabled = save.disabled = true;
        status.textContent = '正在保存…';
        try {
          saved = await sessions.fetch('/network-settings', { body });
          policy.value = preset(saved.allowFrom);
          if (policy.value === 'custom') input.value = saved.allowFrom;
          refresh();
          status.textContent = '已保存，安全重启后生效。';
        } catch (error) { refresh(); status.textContent = error.message; }
        finally { host.disabled = policy.disabled = false; }
      };
      refresh();
    });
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
    if (platform.profile) return platform.profile.logout();
    try { await accountClient.logout(); window.location.replace('/'); }
    catch (error) {
      if (error.status === 401) { window.location.replace('/'); return; }
      const dialog = this.dialog('退出登录失败'); dialog.append(node('p', error.message, 'workspace-account-hint'));
    } finally { this.signOut.disabled = false; this.signOut.textContent = '退出登录'; }
  }
  dispose() { this.events.abort(); this.close(); this.dialogNode?.remove(); this.menu.remove(); this.button.remove(); }
}
