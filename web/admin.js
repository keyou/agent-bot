import { setupAppearance } from './CloudAppearance.js';
import './admin.css';
import { AdminClient } from './client/AdminClient.js';
setupAppearance();
const client = new AdminClient(), $ = id => document.getElementById(id);
const titles = { users: '用户', devices: '设备', invitations: '邀请码', audit: '审计记录' };
let tab = 'users', offset = 0, search = '', policy;
const notify = (text, error = false) => { $('notice').textContent = text; $('notice').classList.toggle('error', error); };
const date = value => value ? new Date(value).toLocaleString() : '—';
function signedOut() { $('login-panel').hidden = false; $('console').hidden = true; $('logout').hidden = true; $('admin-email').textContent = ''; $('invitation-url').value = ''; $('rows').replaceChildren(); }
async function run(button, operation) {
  button.disabled = true;
  try { await operation(); }
  catch (error) { if ([401, 428].includes(error.status)) signedOut(); notify(error.message, true); }
  finally { button.disabled = false; }
}
async function refreshStatus() {
  const status = await client.manage('status'); policy = status.policy;
  $('cloud-origin').textContent = status.origin; $('metric-status').textContent = policy.maintenance ? '维护中' : '运行中';
  $('metric-devices').textContent = status.onlineDevices; $('metric-streams').textContent = status.activeStreams;
  const hours = Math.floor(status.uptimeSeconds / 3600), minutes = Math.floor(status.uptimeSeconds % 3600 / 60);
  $('metric-uptime').textContent = hours ? hours + ' 小时 ' + minutes + ' 分' : minutes + ' 分钟';
  $('registration').checked = policy.registration === 'open'; $('invitations').checked = policy.invitations; $('maintenance').checked = policy.maintenance;
  $('restart').disabled = !status.canRestart;
}
function element(tag, text, className) { const node = document.createElement(tag); if (text !== undefined) node.textContent = text; if (className) node.className = className; return node; }
function action(container, label, operation, dangerous = false) { const button = element('button', label, dangerous ? 'danger' : ''); button.onclick = () => void run(button, operation); container.append(button); }
async function mutate(target, body, confirmation) { if (confirmation && !window.confirm(confirmation)) return; await client.manage(target, body); await refresh(); notify('操作已完成。'); }
function renderRow(item) {
  const row = element('article', undefined, 'row'), details = element('div', undefined, 'details'), actions = element('div', undefined, 'actions');
  if (tab === 'users') {
    const heading = element('div'); heading.append(element('strong', item.name), element('span', item.disabledAt ? '已停用' : '正常', 'badge' + (item.disabledAt ? ' off' : ''))); details.append(heading, element('div', item.email || '旧账号 · 未设置邮箱'), element('small', 'ID ' + item.id + ' · ' + (item.emailVerified ? '邮箱已验证' : '邮箱未验证')));
    action(actions, item.disabledAt ? '启用' : '停用', () => mutate('users/' + item.id + '/status', { disabled: !item.disabledAt }, (item.disabledAt ? '启用' : '停用') + '账号「' + item.name + '」？'), !item.disabledAt);
    action(actions, '撤销会话', () => mutate('users/' + item.id + '/sessions', {}, '使该用户的所有登录会话立即失效？'), true);
    if (!item.email) action(actions, '补录邮箱', async () => { const email = window.prompt('为旧账号设置登录邮箱。请先核实账号持有者，已有设备关联将保留。'); if (email) await mutate('users/' + item.id + '/email', { email }); });
  } else if (tab === 'devices') {
    const heading = element('div'); heading.append(element('strong', item.name), element('span', item.revokedAt ? '已撤销' : item.online ? '在线' : '离线', 'badge' + (item.revokedAt || !item.online ? ' off' : ''))); details.append(heading, element('small', '设备 ' + item.id), element('small', '账号 ' + item.accountId), element('small', '注册于 ' + date(item.createdAt)));
    if (!item.revokedAt) action(actions, '撤销设备', () => mutate('devices/' + item.id + '/revoke', {}, '撤销「' + item.name + '」的设备授权？此操作会断开远程访问。'), true);
  } else if (tab === 'invitations') {
    const state = item.revokedAt ? '已撤销' : item.expiresAt <= Date.now() ? '已过期' : item.usedCount >= item.maxUses ? '名额已满' : '可使用';
    row.dataset.invitationId = item.id;
    const heading = element('div'); heading.append(element('strong', state), element('span', item.createdBy ? '用户邀请' : '管理员邀请', 'badge')); details.append(heading, element('small', '记录 ID ' + item.id), element('small', '有效期至 ' + date(item.expiresAt)), element('small', '创建者 ' + (item.createdBy || item.adminActor || '—')));
    details.append(element('small', '已注册 ' + item.usedCount + ' / ' + item.maxUses + ' 人'));
    const fields = element('div', undefined, 'invitation-fields'); fields.hidden = true;
    const codeLabel = element('label', '邀请码'), code = element('input'); code.readOnly = true; code.setAttribute('aria-label', '邀请码'); codeLabel.append(code);
    const linkLabel = element('label', '邀请链接'), link = element('input'); link.readOnly = true; link.setAttribute('aria-label', '邀请链接'); linkLabel.append(link);
    const hint = element('small'); fields.append(codeLabel, linkLabel, hint); details.append(fields);
    const reveal = async () => {
      const result = await client.manage('invitations/' + item.id + '/link', {});
      if (!row.isConnected || $('console').hidden) return;
      code.value = result.code; link.value = result.url; fields.hidden = false;
      hint.textContent = result.legacy ? '旧版邀请已补充可查看的链接。原链接仍有效，两者共用有效期和名额。' : '此邀请码和邀请链接可随时再次查看。';
      return result;
    };
    const view = element('button', '查看邀请码'); view.setAttribute('aria-expanded', 'false');
    view.onclick = () => void run(view, async () => {
      if (!fields.hidden) { fields.hidden = true; code.value = ''; link.value = ''; view.textContent = '查看邀请码'; view.setAttribute('aria-expanded', 'false'); return; }
      if (await reveal()) { view.textContent = '收起邀请码'; view.setAttribute('aria-expanded', 'true'); }
    });
    actions.append(view);
    if (state === '可使用') action(actions, '复制邀请链接', async () => {
      const result = await reveal(); if (!result) return;
      view.textContent = '收起邀请码'; view.setAttribute('aria-expanded', 'true');
      await copyInvitation(link);
    });
    if (state === '可使用') action(actions, '撤销', () => mutate('invitations/' + item.id + '/revoke', {}, '撤销此邀请码？'), true);
  } else details.append(element('strong', item.action), element('small', date(item.at)), element('small', '账号 ' + (item.accountId || '—') + ' · 管理员 ' + (item.actor || '—')), element('small', item.resourceId || ''));
  row.append(details, actions); return row;
}
async function loadRows() {
  $('listing').hidden = tab === 'settings'; $('settings').hidden = tab !== 'settings';
  document.querySelectorAll('[data-tab]').forEach(button => button.setAttribute('aria-selected', String(button.dataset.tab === tab)));
  if (tab === 'settings') return;
  $('list-title').textContent = titles[tab]; $('search-form').hidden = !['users', 'devices'].includes(tab); $('generate-invite').hidden = tab !== 'invitations'; $('invitation-result').hidden = true;
  const result = await client.manage(tab + '?offset=' + offset + '&search=' + encodeURIComponent(search));
  $('rows').replaceChildren(...result.items.map(renderRow)); if (!result.items.length) $('rows').append(element('p', '暂无记录', 'empty'));
  $('count').textContent = '共 ' + result.total + ' 条' + (result.items.length ? ' · ' + (offset + 1) + '–' + (offset + result.items.length) : '');
  $('previous').disabled = offset === 0; $('next').disabled = offset + result.limit >= result.total;
}
async function refresh() { await refreshStatus(); await loadRows(); }
async function copyInvitation(input) {
  try { await navigator.clipboard.writeText(input.value); notify('已复制邀请链接。'); }
  catch { input.focus(); input.select(); notify('浏览器未允许自动复制，已选中邀请链接，请复制。'); }
}
async function start() { const session = await client.session(); if (!session.authenticated) { signedOut(); return; } $('login-panel').hidden = true; $('console').hidden = false; $('logout').hidden = false; $('admin-email').textContent = session.email; await refresh(); }
$('login-form').onsubmit = event => { event.preventDefault(); void run($('login'), async () => { try { await client.login({ email: $('email').value, password: $('password').value, code: $('code').value }); await start(); notify(''); } finally { $('password').value = ''; $('code').value = ''; } }); };
$('logout').onclick = () => void run($('logout'), async () => { await client.logout(); signedOut(); notify('已退出登录。'); });
$('refresh').onclick = () => void run($('refresh'), refresh);
for (const button of document.querySelectorAll('[data-tab]')) button.onclick = () => void run(button, async () => { tab = button.dataset.tab; offset = 0; search = ''; $('search').value = ''; await loadRows(); });
$('search-form').onsubmit = event => { event.preventDefault(); offset = 0; search = $('search').value; void run($('search-form').querySelector('button'), loadRows); };
// Pagination controls are set by loadRows; do not reset their disabled state after loading.
for (const [id, delta] of [['previous', -50], ['next', 50]]) $(id).onclick = () => { offset = Math.max(0, offset + delta); void loadRows().catch(error => notify(error.message, true)); };
$('generate-invite').onclick = () => void run($('generate-invite'), async () => { const result = await client.manage('invitations', {}); await loadRows(); $('invitation-url').value = result.url; $('invitation-expiry').textContent = '有效期至 ' + date(result.expiresAt) + ' · 最多邀请 ' + result.maxUses + ' 人'; $('invitation-result').hidden = false; notify('邀请码已生成。'); });
$('copy-invite').onclick = () => void run($('copy-invite'), () => copyInvitation($('invitation-url')));
$('policy-form').onsubmit = event => { event.preventDefault(); void run($('save-policy'), async () => { const next = { registration: $('registration').checked ? 'open' : 'closed', invitations: $('invitations').checked, maintenance: $('maintenance').checked }; if (next.maintenance && !policy.maintenance && !window.confirm('进入维护模式并断开全部云端远程连接？')) return; await client.manage('policy', next); await refreshStatus(); notify('服务设置已保存。'); }); };
$('restart').onclick = () => void run($('restart'), async () => { if (!window.confirm('重启云端服务？设备连接会暂时中断。')) return; await client.manage('restart', {}); notify('已请求重启。稍后点击刷新检查服务状态。'); });
void start().catch(error => notify(error.message, true));
