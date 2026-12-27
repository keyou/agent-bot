import { createElement, ArrowUpCircle, CircleCheck, CircleAlert, RefreshCw, Download, Clock3, LoaderCircle, ExternalLink } from 'lucide';

const labels = {
  idle:'检查更新', checking:'正在检查更新', current:'已是最新版本', available:'立即更新',
  countdown:'立即更新', cancelled:'立即更新', preparing:'正在下载', scheduled:'等待安全重启',
  installing:'正在安装', restarting:'正在重启', failed:'更新失败', completed:'更新完成',
};
const icons = {
  current:CircleCheck, completed:CircleCheck, failed:CircleAlert, available:ArrowUpCircle,
  countdown:Clock3, scheduled:Clock3, preparing:Download, installing:LoaderCircle,
};
const el = (tag,text,style) => {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (style) node.className = style;
  return node;
};

export class WorkspaceUpdates {
  constructor(account,signal) {
    this.account = account;
    this.signal = signal;
    this.row = el('button','','workspace-update-menu');
    this.row.type = 'button'; this.row.hidden = true; this.row.setAttribute('role','menuitem');
    this.row.onclick = () => {
      if (['idle','current','completed'].includes(this.state.status) && !this.error) void this.send({action:'check'});
      else { account.close(); account.settings('updates'); }
    };
    account.menu.append(this.row);
    signal.addEventListener('abort',() => {
      if (this.countdown) window.clearInterval(this.countdown);
      clearTimeout(this.reset); clearTimeout(this.reload);
      this.toast?.remove();
    },{once:true});
  }

  receive(state) {
    if (this.signal.aborted) return;
    const previous = this.state;
    this.state = state;
    this.row.hidden = !state;
    if (this.countdown) window.clearInterval(this.countdown);
    this.countdown = undefined;
    clearTimeout(this.reset);
    if (!state) {
      delete this.account.button.dataset.update;
      return;
    }
    this.error = '';
    this.current = state.status === 'current' && previous?.status === 'checking';
    if (this.current) this.reset = setTimeout(() => { this.current = false; this.render(); },3000);
    if (state.status === 'countdown') {
      this.until = performance.now() + state.deadline - state.serverTime;
      this.countdown = window.setInterval(() => this.renderTime(),1000);
    }
    this.render();
    if (state.status === 'completed' && previous?.version === state.currentVersion &&
        (previous.currentVersion !== state.currentVersion || previous.status === 'restarting')) {
      this.refreshAfterUpdate(state.currentVersion);
    } else if (!previous) {
      try {
        const key = 'workspace-updated:' + location.pathname;
        if (sessionStorage.getItem(key) === state.currentVersion) {
          sessionStorage.removeItem(key);
          const toast = this.toast = el('div','已更新至 ' + state.currentVersion,'workspace-update-toast');
          toast.setAttribute('role','status'); this.account.app.append(toast);
          setTimeout(() => toast.remove(),4000);
        }
      } catch { /* Storage may be disabled. */ }
    }
  }

  refreshAfterUpdate(version) {
    const app = this.account.app;
    if (app.reloadingWorkspace || this.signal.aborted) return;
    if (app.sessions?.hasUnstoredDraft()) {
      this.reload = setTimeout(() => this.refreshAfterUpdate(version),2000);
      return;
    }
    try { sessionStorage.setItem('workspace-updated:' + location.pathname,version); } catch { /* Optional toast. */ }
    app.reloadingWorkspace = true;
    app.persistHistory();
    location.reload();
  }

  async send(body) {
    if (this.sending) return;
    this.sending = true;
    const previous = this.state;
    this.error = ''; this.render();
    try {
      const state = await this.account.app.sessions.fetch('/updates',{body,timeout:12000});
      // A pushed status can overtake the response to its triggering request.
      if (previous === this.state) this.receive(state);
    } catch (error) {
      this.error = error.message || '请求失败，请稍后重试。';
      if (!this.panel && !this.signal.aborted) { this.account.close(); this.account.settings('updates'); }
    } finally {
      this.sending = false;
      this.render();
    }
  }

  mount(page,dialog) {
    const status = el('div','','workspace-update-status');
    status.setAttribute('role','status');
    const title = el('strong'), icon = el('span'), versions = el('p'), time = el('small');
    const check = el('button','','workspace-update-primary'), cancel = el('button','取消本次更新');
    const actions = el('div','','workspace-update-actions'), notes = el('div','','workspace-update-notes');
    const reason = el('p','','workspace-update-error');
    actions.append(check,cancel);
    status.append(icon,title,versions,time);
    page.append(status,reason,actions,notes);
    const switches = {};
    for (const [key,label,hint] of [
      ['enabled','自动更新','每天检查一次，有新版本时等任务结束再安装。'],
      ['alpha','包含 Alpha 版','提前试用新功能，稳定性可能不及正式版。'],
    ]) {
      const row = el('label','','workspace-suggestion-heading workspace-update-switch');
      const copy = el('span'), input = switches[key] = el('input');
      input.type = 'checkbox'; input.setAttribute('role','switch'); input.setAttribute('aria-label',label);
      input.onchange = () => void this.send({action:'configure',field:key,value:input.checked});
      copy.append(el('strong',label),el('small',hint)); row.append(copy,input); page.append(row);
    }
    check.onclick = () => void this.send(check.dataset.action === 'install'
      ? {action:'install',version:this.state.version} : {action:'check'});
    cancel.onclick = () => void this.send({action:'cancel',version:this.state.version});
    this.panel = {page,title,icon,versions,time,check,cancel,notes,reason,switches};
    dialog.addEventListener('close',() => { if (this.panel?.page === page) this.panel = null; },{once:true});
    this.render();
  }

  renderTime() {
    if (!this.panel || this.state?.status !== 'countdown') return;
    const seconds = Math.max(0,Math.ceil((this.until-performance.now())/1000));
    this.panel.title.textContent = seconds ? seconds + ' 秒后自动更新' : '正在准备更新';
    this.panel.cancel.disabled = this.sending || !seconds;
  }

  render() {
    const state = this.state;
    if (!state || this.signal.aborted) return;
    const {status,currentVersion,version,unsupported} = state;
    const canInstall = ['countdown','available','cancelled'].includes(status);
    const busy = ['checking','preparing','installing','scheduled','restarting'].includes(status);
    const label = unsupported ? '需手动升级' : labels[status] || labels.idle;
    const button = this.account.button;
    const badge = unsupported ? 'available' : status;
    if (['current','idle','completed','cancelled'].includes(badge)) delete button.dataset.update;
    else button.dataset.update = badge;
    const menuLabel = (status === 'current' && !this.current) || status === 'completed' ? labels.idle : label;
    button.dataset.tooltip = button.dataset.update ? '用户菜单 · '+label : '用户菜单';
    this.row.replaceChildren(el('span',menuLabel),el('small',version || currentVersion));
    this.row.disabled = this.sending || status === 'checking';
    this.row.classList.toggle('available',canInstall);
    if (!this.panel) return;
    const {page,title,icon,versions,time,check,cancel,notes,reason,switches} = this.panel;
    page.dataset.phase = status;
    icon.replaceChildren(createElement(icons[status] || RefreshCw));
    title.textContent = status === 'idle' ? 'Agent Bot' : status === 'available' ? '有新版本可用'
      : status === 'cancelled' ? '已取消自动安装此版本' : label;
    versions.textContent = '当前版本 ' + currentVersion + (version && version !== currentVersion ? ' → '+version : '');
    time.textContent = status === 'scheduled' ? '任务结束后将自动安装并重新加载工作台。'
      : busy && status !== 'checking' ? state.progress || '完成后将自动重新加载工作台。'
      : state.checkedAt ? '上次检查：' + new Date(state.checkedAt).toLocaleString(document.documentElement.lang || 'zh-CN',
        {dateStyle:'medium',timeStyle:'short'}) : '尚未检查更新';
    reason.textContent = this.error || state.error || '';
    reason.hidden = !reason.textContent;
    check.dataset.action = canInstall ? 'install' : 'check';
    check.textContent = canInstall ? '立即更新' : status === 'checking' ? '正在检查…' : reason.textContent ? '重新检查' : '检查更新';
    check.hidden = busy && status !== 'checking';
    check.disabled = busy || this.sending;
    cancel.hidden = status !== 'countdown';
    for (const [field,input] of Object.entries(switches)) {
      input.checked = !!state[field]; input.disabled = this.sending;
    }
    notes.replaceChildren();
    notes.hidden = !version || version === currentVersion || !state.notes;
    if (!notes.hidden) {
      const english = document.documentElement.lang.toLowerCase().startsWith('en');
      const copy = english ? state.englishNotes || 'No English highlights available.' : state.notes;
      const list = el('ul'), link = el('a',english ? 'Full release notes' : '完整更新日志');
      for (const line of copy.split('\n').filter(Boolean).slice(0,5)) list.append(el('li',line.replace(/^[-*] /,'')));
      link.href = 'https://github.com/keyou/agent-bot/releases/tag/v'+encodeURIComponent(version);
      link.target = '_blank'; link.rel = 'noopener noreferrer'; link.append(createElement(ExternalLink));
      notes.append(el('strong',english ? "What's new" : '本版更新'),list,link);
    }
    this.renderTime();
  }
}
