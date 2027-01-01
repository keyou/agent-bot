import { accountClient } from './client/AccountClient.js';
import { icon } from './CloudAppearance.js';
import './browser-logins.css';

const methods = { desktop: '桌面端登录', password: '密码登录', oidc: '外部账号登录', register: '注册登录', recover: '账号恢复' };
const date = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const time = value => value == null ? '未知' : date.format(value);
const el = (tag, text) => {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  return node;
};
const byId = id => document.getElementById(id);

export function setupBrowserLogins(onLogout, onExpired) {
  const panel = byId('security'), list = byId('login-list'), status = byId('login-status');
  const refresh = byId('login-refresh'), previous = byId('login-prev'), next = byId('login-next');
  let account, view = 'active', offset = 0, request;

  function row(item) {
    const li = el('li'), details = el('div'), title = el('strong', item.client || '未知浏览器');
    title.prepend(icon(/iPhone|iPad|Android|Mobile/iu.test(item.client) ? 'Smartphone' : 'Monitor'));
    if (item.current) title.append(el('span', '当前登录'));
    const source = [item.maskedIp, item.host, methods[item.method]].filter(Boolean).join(' · ');
    details.append(title, el('small', source || '旧版登录记录'));
    const dates = el('div');
    dates.append(el('small', '登录时间：' + time(item.createdAt)));
    if (view === 'active') dates.append(el('small', '最近活动：' + time(item.lastActiveAt)));
    li.append(details, dates);
    if (view === 'active') {
      const button = el('button', '退出登录');
      button.className = 'revoke';
      button.onclick = () => void signOut(item, button);
      li.append(button);
    }
    return li;
  }

  function errorMessage(error) {
    if (error.status === 401) { onExpired(error); return; }
    status.className = 'error'; status.textContent = error.message;
  }

  async function signOut(item, button) {
    const target = item.current ? '当前浏览器' : (item.client || '该浏览器') + '（' + time(item.createdAt) + '）';
    if (!window.confirm('退出' + target + '？该登录的远程连接和网页终端将关闭，已提交的 Agent 任务继续执行。')) return;
    const owner = account;
    button.disabled = true;
    try {
      if (item.current) { await onLogout(); return; }
      await accountClient.revokeLogin(item.id);
      if (account === owner && view === 'active') await load(offset, '已退出该登录。');
    } catch (error) {
      if (account === owner) errorMessage(error);
    } finally { button.disabled = false; }
  }

  async function load(start = 0, message = '') {
    request?.abort();
    const controller = request = new AbortController();
    const active = view === 'active';
    byId('login-active').setAttribute('aria-pressed', String(active));
    byId('login-history').setAttribute('aria-pressed', String(!active));
    list.setAttribute('aria-label', active ? '登录设备' : '登录历史');
    status.className = ''; status.textContent = '正在读取…';
    byId('login-pages').hidden = true;
    refresh.disabled = true;
    try {
      const result = await accountClient.browserLogins(view, start, controller.signal);
      if (controller.signal.aborted) return;
      if (!result.items.length && start > 0) return load(0, message);
      offset = result.offset;
      list.replaceChildren(...result.items.map(row));
      status.textContent = message || (active ? '' : '最近 90 天的成功登录');
      if (!result.items.length) status.textContent = '暂无登录记录';
      byId('login-pages').hidden = !offset && !result.hasMore;
      byId('login-page').textContent = '第 ' + (1 + offset / result.limit) + ' 页';
      previous.disabled = offset === 0; next.disabled = !result.hasMore;
      previous.onclick = () => void load(Math.max(0, offset - result.limit));
      next.onclick = () => void load(offset + result.limit);
    } catch (error) {
      if (!controller.signal.aborted) errorMessage(error);
    } finally {
      if (!controller.signal.aborted) refresh.disabled = false;
    }
  }
  refresh.onclick = () => void load(offset);
  for (const tab of ['active', 'history']) {
    byId('login-' + tab).onclick = () => {
      if (view === tab) return;
      view = tab; offset = 0; list.replaceChildren(); void load();
    };
  }
  return {
    show(id) {
      if (id !== account) { view = 'active'; offset = 0; list.replaceChildren(); }
      account = id; panel.hidden = false;
      return load(offset);
    },
    hide() {
      request?.abort(); account = undefined; panel.hidden = true;
      list.replaceChildren(); status.textContent = '';
    },
  };
}
