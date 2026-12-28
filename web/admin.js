import { setupAppearance } from './CloudAppearance.js';
import './admin.css';
import { AdminClient } from './client/AdminClient.js';
setupAppearance();
const client = new AdminClient(), $ = id => document.getElementById(id);
const titles = { users: '用户', devices: '设备', invitations: '邀请码', wishes: '许愿墙', audit: '审计记录' };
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

const stages = {fresh:'新愿望',plan:'安排上了',making:'正在实现',later:'再等等吧',done:'如愿以偿'};
function options(label, values, value) {
  const select = element('select');
  select.setAttribute('aria-label',label);
  for (const [key,text] of Object.entries(values)) select.add(new Option(text,key));
  select.value = value;
  return select;
}
const filter = options('愿望状态',{all:'全部状态',...stages,hidden:'已隐藏'},'all');
const order = options('愿望排序',{hot:'最热门',new:'最新许愿',recent:'最近回应'},'hot');
filter.onchange = order.onchange = () => { offset = 0; void run(filter, loadRows); };
$('search-form').prepend(filter,order);
function renderWish(item, details, actions) {
  const path = 'wishes/' + item.id;
  const heading = element('div');
  heading.append(element('strong',item.title),element('span',item.hidden ? '已隐藏' : stages[item.stage],'badge'));
  details.append(heading,element('small',`${item.name} · ${(item.userNumber ?? item.accountId)} · ${date(item.time)}`),
    element('small',`赞 ${item.up} · 踩 ${item.down} · ${item.id}`));
  if (item.body) details.append(element('p',item.body,'wish-message'));
  const editor = element('details',undefined,'wish-editor');
  editor.append(element('summary',`管理愿望 · ${item.replyCount} 条回应`));
  const stage = options('愿望进度',stages,item.stage), version = element('input'), reply = element('textarea');
  version.placeholder = '实现版本（选填）'; version.maxLength = 32; version.value = item.version || '';
  stage.onchange = () => { version.hidden = stage.value !== 'done'; };
  stage.onchange();
  reply.placeholder = '写下 Kaka 的回应（公开）'; reply.maxLength = 1800;
  let replyId;
  const controls = element('div',undefined,'actions');
  action(controls,'保存',() => mutate(path,{op:'update',stage:stage.value,version:version.hidden?'':version.value,reply:reply.value,replyId}));
  action(controls,'取消编辑',async () => { replyId = undefined; reply.value = ''; reply.placeholder = '写下 Kaka 的回应（公开）'; });
  editor.append(stage,version,reply,controls);
  for (const r of item.replies) {
    const tools = element('div',undefined,'actions');
    action(tools,'编辑回应',async () => { replyId = r.id; reply.value = r.text; reply.placeholder = '编辑回应'; reply.focus(); });
    action(tools,'删除回应',() => mutate(path,{op:'removeReply',id:r.id},'删除这条公开回应？'),true);
    editor.append(element('small',date(r.time)),element('p',r.text,'wish-message'),tools);
  }
  const merge = element('details'), query = element('input'), results = element('div',undefined,'actions');
  query.placeholder = '目标愿望标题或 ID'; query.maxLength = 200;
  merge.append(element('summary','合并重复愿望'),query);
  action(merge,'查找愿望',async () => {
    const data = await client.manage('wishes?search='+encodeURIComponent(query.value));
    const choices = data.items.filter(w => w.id !== item.id);
    results.replaceChildren();
    if (!choices.length) { results.textContent = '未找到其他愿望'; return; }
    const target = options('合并到',Object.fromEntries(choices.map(w => [w.id, w.title+' · '+w.id.slice(0,8)])),choices[0].id);
    results.append(target);
    action(results,'合并',() => mutate(path,{op:'merge',target:target.value},'将当前愿望的投票合入「'+target.selectedOptions[0].text+'」并删除当前愿望及配图，确认继续？'),true);
  });
  merge.append(results);
  editor.append(merge);
  details.append(editor);
  action(actions,item.hidden?'恢复':'隐藏',() => mutate(path,{op:'visibility',hidden:!item.hidden}));
  action(actions,'删除',() => mutate(path,{op:'delete'},'永久删除愿望「'+item.title+'」及其所有配图和投票？'),true);
}
function renderRow(item) {
  const row = element('article', undefined, 'row'), details = element('div', undefined, 'details'), actions = element('div', undefined, 'actions');
  if (tab === 'users') {
    const heading = element('div'); heading.append(element('strong', item.name), element('span', item.disabledAt ? '已停用' : '正常', 'badge' + (item.disabledAt ? ' off' : ''))); details.append(heading, element('div', item.email || '旧账号 · 未设置邮箱'), element('small', 'ID ' + (item.userNumber ?? item.id) + ' · ' + (item.emailVerified ? '邮箱已验证' : '邮箱未验证')));
    action(actions, item.disabledAt ? '启用' : '停用', () => mutate('users/' + item.id + '/status', { disabled: !item.disabledAt }, (item.disabledAt ? '启用' : '停用') + '账号「' + item.name + '」？'), !item.disabledAt);
    action(actions, '撤销会话', () => mutate('users/' + item.id + '/sessions', {}, '使该用户的所有登录会话立即失效？'), true);
    if (!item.email) action(actions, '补录邮箱', async () => { const email = window.prompt('为旧账号设置登录邮箱。请先核实账号持有者，已有设备关联将保留。'); if (email) await mutate('users/' + item.id + '/email', { email }); });
  } else if (tab === 'devices') {
    const heading = element('div'); heading.append(element('strong', item.name), element('span', item.revokedAt ? '已撤销' : item.online ? '在线' : '离线', 'badge' + (item.revokedAt || !item.online ? ' off' : ''))); details.append(heading, element('small', '设备 ' + item.deviceNumber), element('small', '账号 ' + (item.userNumber ?? item.accountId)), element('small', 'Profile ' + (item.profileNumber ?? item.profileId)), element('small', '注册于 ' + date(item.createdAt)));
    if (!item.revokedAt) action(actions, '撤销设备', () => mutate('devices/' + item.id + '/revoke', {}, '撤销「' + item.name + '」的设备授权？此操作会断开远程访问。'), true);
  } else if (tab === 'wishes') {
    renderWish(item,details,actions);
    if (item.imageCount) {
      const gallery = element('details', undefined, 'wishes-gallery');
      gallery.append(element('summary', '配图 · ' + item.imageCount));
      gallery.ontoggle = () => {
        if (!gallery.open || gallery.children.length > 1) return;
        for (let i = 0; i < item.imageCount; i++) {
          const link = element('a'), image = element('img');
          link.href = '/api/manage/wishes/' + item.id + '/' + i;
          link.target = '_blank'; link.rel = 'noopener noreferrer';
          image.loading = 'lazy'; image.alt = '配图 ' + (i + 1); image.src = link.href;
          link.append(image); gallery.append(link);
        }
      };
      details.append(gallery);
    }
  } else if (tab === 'invitations') {
    const state = item.revokedAt ? '已撤销' : item.expiresAt <= Date.now() ? '已过期' : item.usedCount >= item.maxUses ? '名额已满' : '可使用';
    row.dataset.invitationId = item.id;
    const heading = element('div'); heading.append(element('strong', state), element('span', item.createdBy ? '用户邀请' : '管理员邀请', 'badge')); details.append(heading, element('small', '记录 ID ' + item.id), element('small', '有效期至 ' + date(item.expiresAt)), element('small', '创建者 ' + (item.userNumber || item.adminActor || '—')));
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
  } else details.append(element('strong', item.action), element('small', date(item.at)), element('small', '账号 ' + (item.userNumber || '—') + ' · 管理员 ' + (item.actor || '—')), element('small', item.deviceNumber || item.resourceId || ''));
  row.append(details, actions); return row;
}
async function loadRows() {
  $('listing').hidden = tab === 'settings'; $('settings').hidden = tab !== 'settings';
  document.querySelectorAll('[data-tab]').forEach(button => button.setAttribute('aria-selected', String(button.dataset.tab === tab)));
  if (tab === 'settings') return;
  $('list-title').textContent = titles[tab]; $('search-form').hidden = !['users', 'devices','wishes'].includes(tab); $('generate-invite').hidden = tab !== 'invitations'; $('invitation-result').hidden = true;
  filter.hidden = order.hidden = tab !== 'wishes';
  $('search').placeholder = tab === 'wishes' ? '搜索愿望、许愿人或 ID' : '搜索邮箱、用户名或 ID';
  const extra = tab === 'wishes' ? '&stage='+filter.value+'&sort='+order.value : '';
  const result = await client.manage(tab + '?offset=' + offset + '&search=' + encodeURIComponent(search)+extra);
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
