import { workspaceRecovery } from './client/WorkspaceRecovery.js';
import { workspaceLoginUrl } from './client/WorkspaceLogin.js';

export function disconnectReason(error, fallback = '实时连接已中断，暂时无法确定具体原因。') {
  const recovery = workspaceRecovery(error,{cloud:true,online:window.navigator?.onLine !== false});
  return !error && window.navigator?.onLine !== false ? fallback : recovery.reason;
}

/** Shared by startup recovery and an already mounted workspace. */
export class ConnectionNotice {
  constructor({retry, refresh = () => window.location.reload(), cloud = false, recovery = error => workspaceRecovery(error,{cloud,online:window.navigator?.onLine !== false})}) {
    const node = (tag, className, text) => {
      const value = document.createElement(tag); value.className = className;
      if (text) value.textContent = text;
      return value;
    };
    this.element = node('section','workspace-connection-notice');
    this.element.hidden = true; this.element.setAttribute('aria-label','工作台连接');
    const symbol = (path, className) => {
      const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
      svg.setAttribute('class',className); svg.setAttribute('viewBox','0 0 24 24');
      svg.setAttribute('fill','none'); svg.setAttribute('stroke','currentColor'); svg.setAttribute('stroke-width','1.6');
      svg.setAttribute('stroke-linecap','round'); svg.setAttribute('stroke-linejoin','round'); svg.setAttribute('aria-hidden','true'); svg.setAttribute('focusable','false');
      const line = document.createElementNS(svg.namespaceURI,'path'); line.setAttribute('d',path); svg.append(line);
      return svg;
    };
    const indicator = symbol('m3 3 18 18M2 8a15 15 0 0 1 2.7-1.9M9 4.4A15 15 0 0 1 22 8M5.5 11.5a10 10 0 0 1 3-1.8M13.8 9.2a10 10 0 0 1 4.7 2.3M9 15a5 5 0 0 1 6 0M12 19h.01','workspace-connection-icon');
    const message = node('div','workspace-connection-message');
    message.setAttribute('role','status'); message.setAttribute('aria-live','polite'); message.setAttribute('aria-atomic','true');
    this.title = node('strong','workspace-connection-title');
    this.reason = node('span','workspace-connection-reason');
    this.detail = node('span','workspace-connection-detail');
    const heading = node('div','workspace-connection-heading'); heading.append(this.title,this.detail);
    message.append(heading,this.reason);
    const actions = node('div','workspace-connection-actions');
    this.retry = node('button','workspace-connection-retry','立即重连');
    this.refresh = node('button','workspace-connection-refresh');
    this.refresh.setAttribute('aria-label','刷新页面'); this.refresh.title = '刷新页面';
    this.refresh.append(symbol('M20 7a8 8 0 1 0 1 9M20 2v5h-5','workspace-icon'),node('span','workspace-connection-refresh-label','刷新页面'));
    this.retry.type = this.refresh.type = 'button';
    this.refresh.onclick = refresh;
    this.retry.onclick = async () => {
      if (this.disposed || this.retry.hidden || this.busy || this.retryUntil > Date.now()) return;
      this.busy = true; this.controls();
      try { await retry(); }
      catch (error) { this.show({error}); }
      finally { this.busy = false; this.retryUntil = Math.max(this.retryUntil || 0,Date.now()+1000); this.controls(); }
    };
    this.back = node('a','workspace-connection-back','切换设备'); this.back.href = '/#workspace'; this.back.hidden = true;
    this.login = node('a','workspace-connection-login','重新登录'); this.login.hidden = true;
    this.recovery = recovery; actions.append(this.retry,this.refresh,this.back,this.login); this.element.append(indicator,message,actions);
  }
  show({error, reason, title, retryAfterMs = error?.retryAfterMs || 0} = {}) {
    if (this.disposed) return;
    const recovery = this.recovery(error);
    this.element.hidden = false;
    this.title.textContent = recovery.retryable && title || recovery.title;
    this.reason.textContent = recovery.retryable && reason || recovery.reason;
    this.element.dataset.retryable = String(recovery.retryable);
    this.detail.textContent = recovery.retryable ? '自动重连中' : ''; this.detail.hidden = !recovery.retryable;
    for (const [id,control] of Object.entries({retry:this.retry,refresh:this.refresh,devices:this.back,login:this.login})) {
      control.hidden = !recovery.actions.some(action => action.id === id);
      control.dataset.primary = String(recovery.actions[0].id === id);
    }
    const login = recovery.actions.find(action => action.id === 'login');
    if (login) {
      this.login.textContent = login.label;
      this.login.setAttribute('href',login.href ?? workspaceLoginUrl(window.location.href));
    }
    this.retryUntil = recovery.retryable ? Math.max(this.retryUntil || 0,Date.now()+retryAfterMs) : 0; this.controls();
  }
  controls() {
    clearTimeout(this.timer);
    if (this.disposed || this.element.hidden || this.retry.hidden) return;
    const seconds = Math.ceil(((this.retryUntil || 0)-Date.now())/1000);
    this.retry.disabled = Boolean(this.busy || seconds > 0);
    this.retry.textContent = this.busy ? '正在重连…' : seconds > 0 ? '重连（'+seconds+' 秒）' : '立即重连';
    if (seconds > 0) this.timer = setTimeout(() => this.controls(),Math.min(1000,this.retryUntil-Date.now()));
  }
  hide() { this.element.hidden = true; clearTimeout(this.timer); this.retryUntil = 0; }
  dispose() { this.disposed = true; clearTimeout(this.timer); this.element.remove(); }
}
