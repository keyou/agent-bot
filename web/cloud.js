import './asset-path.js';
import './cloud.css';
import { accountClient } from './client/AccountClient.js';
import { WorkspaceLoginReturn } from './client/WorkspaceLogin.js';
import { localLoginReturn } from './client/LocalWorkspaceLogin.js';
import { setupDeviceRegistrationGuide } from './DeviceRegistrationGuide.js';
import { setupBrowserLogins } from './BrowserLogins.js';
setupDeviceRegistrationGuide();
const workspaceReturn = new WorkspaceLoginReturn(window.location.href, sessionStorage);
const finishLocalLogin = localLoginReturn();
const byId = id => document.getElementById(id);
const notice = (text, error = false) => { byId('notice').textContent = text; byId('notice').classList.toggle('error', error); };
const parameters = new URL(window.location.href).searchParams, pending = parameters.get('login'), invitation = parameters.get('invite');
if (invitation && /^[A-Za-z0-9_-]{43}$/u.test(invitation)) sessionStorage.setItem('agentbot-invitation', invitation);
if (pending && /^[A-Za-z0-9_-]{43}$/u.test(pending)) { sessionStorage.setItem('agentbot-native-login', pending); history.replaceState(null, '', '/'); }
if (invitation) history.replaceState(null, '', '/');
byId('invitation').value = sessionStorage.getItem('agentbot-invitation') || '';
let timer, currentLogin, currentSession, authOptions, mode = invitation ? 'register' : 'login';
const logins = setupBrowserLogins(logout, handleError);
let inviteOffset = 0, inviteTotal = 0, inviteRequest = 0, linkedSection = ['#workspace', '#account-tools', '#invited-users'].includes(location.hash) ? location.hash.slice(1) : undefined;
function showLogin() {
  clearTimeout(timer); currentLogin = undefined; currentSession = undefined;
  logins.hide(); byId('security-link').hidden = true;
  byId('welcome').hidden = false; byId('current-account').textContent = '';
  byId('logout').hidden = true;
  byId('workspace').hidden = true;
  byId('account-tools').hidden = true;
  byId('share-url').value = ''; byId('share-result').hidden = true;
  byId('invited-users').replaceChildren(); byId('invited-count').textContent = '';
  byId('pairing').hidden = true;
}
function handleError(error) {
  const expired = error.status === 401 && currentSession?.authenticated;
  if (error.status === 401) showLogin();
  notice(expired ? '登录已过期，请重新登录。' : error.message, true);
}
const run = async (button, operation) => {
  button.disabled = true;
  try { await operation(); } catch (error) { handleError(error); }
  finally { button.disabled = false; }
};
async function refresh() {
  clearTimeout(timer);
  const { devices } = await accountClient.devices();
  const list = byId('devices'); list.replaceChildren();
  const visible = devices.filter(device => !device.revokedAt);
  byId('empty').hidden = visible.length > 0;
  for (const device of visible) {
    const row = document.createElement('article'); row.className = 'device';
    const text = document.createElement('div'), name = document.createElement('strong'), status = document.createElement('small');
    name.textContent = device.name; status.textContent = device.online ? '在线' : '离线 · 设备启动后自动连接'; text.append(name, status);
    const actions = document.createElement('div'); actions.className = 'device-actions';
    if (device.online) {
      const link = document.createElement('a'); link.className = 'open'; link.textContent = '打开 Workspace';
      link.href = '/workspace?device=' + encodeURIComponent(device.id) + '&profile=' + encodeURIComponent(device.profileId); actions.append(link);
    }
    const revoke = document.createElement('button'); revoke.className = 'revoke'; revoke.textContent = '撤销授权';
    revoke.onclick = () => { if (window.confirm('撤销「' + device.name + '」的远程访问授权？已有远程连接会断开。')) void run(revoke, async () => { await accountClient.revoke(device.id); await refresh(); notice('设备授权已撤销。'); }); };
    actions.append(revoke); row.append(text, actions); list.append(row);
  }
  timer = setTimeout(() => { if (!document.hidden) void refresh().catch(handleError); }, 10_000);
}
function setMode(value) {
  mode = value;
  byId('auth-title').textContent = value === 'register' ? '注册你的账号' : value === 'recover' ? '恢复账号' : '登录你的账号';
  byId('submit-account').textContent = value === 'register' ? '注册' : value === 'recover' ? '重置密码并登录' : '登录';
  byId('password-label').textContent = value === 'recover' ? '新密码' : '密码';
  byId('email-help').textContent = value === 'register' ? '支持飞书企业邮箱、QQ、163、126、Yeah、Sina、Gmail、Outlook 等，邮箱不能与已有账号重复。' : value === 'recover' ? '请输入邮箱注册账号的当前主邮箱和恢复码。' : '邮箱注册的账号仅支持使用当前主邮箱登录。' + (authOptions?.oidc ? '外部账号请使用下方的外部登录入口。' : '');
  byId('password').autocomplete = value === 'login' ? 'current-password' : 'new-password';
  byId('recovery-label').hidden = value !== 'recover'; byId('recovery-code').required = value === 'recover';
  byId('registration-fields').hidden = value !== 'register'; byId('invitation').required = value === 'register' && !!authOptions?.invitations;
  byId('invitation-help').textContent = authOptions?.invitations ? '当前注册需要有效的邀请码。' : '当前开放注册；收到邀请链接时会自动填写。';
  updateIdentityLink();
  byId('show-login').hidden = value === 'login'; byId('show-register').hidden = !authOptions?.registration || value === 'register';
  byId('show-recover').hidden = value === 'recover'; notice('');
}
async function start() {
  clearTimeout(timer);
  if (!byId('recovery-saved').hidden) return;
  authOptions = await accountClient.options();
  byId('password-auth').hidden = !authOptions.password; byId('oidc-login').hidden = !authOptions.oidc;
  setMode(mode);
  const session = currentSession = await accountClient.session();
  if (!sessionStorage.getItem('agentbot-native-login') && await finishLocalLogin(session, accountClient)) { showLogin(); return; }
  byId('welcome').hidden = session.authenticated; byId('logout').hidden = !session.authenticated;
  byId('workspace').hidden = !session.authenticated; byId('pairing').hidden = true;
  byId('account-tools').hidden = !session.authenticated;
  if (!session.authenticated) { showLogin(); return; }
  if (!sessionStorage.getItem('agentbot-native-login')) {
    const destination = workspaceReturn.take();
    if (destination) { window.location.replace(destination); return; }
  }
  byId('current-account').textContent = session.account.name;
  const security = location.hash === '#security' && !sessionStorage.getItem('agentbot-native-login');
  byId('security-link').hidden = security;
  if (security) {
    byId('workspace').hidden = byId('account-tools').hidden = byId('logout').hidden = true;
    return logins.show(session.accountId);
  }
  logins.hide();
  byId('profile-name').value = session.account.name;
  byId('profile-id').textContent = session.account.id;
  const emailList = byId('profile-emails'); emailList.replaceChildren();
  for (const email of session.account.emails) {
    const row = document.createElement('div'); row.className = 'account-email';
    const text = document.createElement('span'); text.textContent = email.email + (email.primary ? ' · 主邮箱' : '') + (email.loginEnabled ? ' · 邮箱登录' : '') + (email.verified ? ' · 已验证' : ' · 未验证'); row.append(text);
    if (!email.primary && email.verified) {
      const button = document.createElement('button'); button.type = 'button'; button.textContent = '设为主邮箱';
      button.onclick = () => void run(button, async () => { await accountClient.primaryEmail(email.email); await start(); notice('主邮箱已更新。'); }); row.append(button);
    }
    emailList.append(row);
  }
  if (!session.account.emails.length) emailList.textContent = '尚未关联邮箱';
  const identities = session.account.identities.filter(identity => identity.provider !== 'password');
  const providerNames = { github: 'GitHub', google: 'Google', oidc: '外部账号' };
  byId('profile-identities').textContent = identities.length ? identities.map(identity => providerNames[identity.provider] || identity.provider).join('、') : '尚未关联第三方账号';
  byId('link-identity').hidden = !authOptions.oidc;
  byId('profile-avatar-preview').hidden = !session.account.hasAvatar;
  if (session.account.hasAvatar) byId('profile-avatar-preview').src = '/api/profile/avatar?t=' + Date.now();
  byId('remove-avatar').hidden = !session.account.hasAvatar;
  const requestId = sessionStorage.getItem('agentbot-native-login');
  if (requestId) {
    try {
      currentLogin = await accountClient.deviceLogin(requestId); byId('pairing').hidden = false;
      byId('approve').textContent = currentLogin.callbackAvailable ? '授权并返回本机' : '确认账号并授权';
      byId('approve-remote').hidden = !currentLogin.callbackAvailable;
      byId('login-method-hint').textContent = currentLogin.callbackAvailable
        ? '在运行 AgentBot 的电脑上打开时，选择“授权并返回本机”；在另一台电脑或手机上打开时，选择“在其他设备上授权”。'
        : '可在任意电脑或手机上授权，AgentBot 会自动完成登录。';
      const details = byId('pairing-details'); details.replaceChildren();
      for (const [label, value] of [['登录账号', session.account.name], ['主邮箱', session.account.email || '未设置主邮箱'], ['账号标识', session.account.id], ['设备名称', currentLogin.name], ['密钥指纹', currentLogin.thumbprint]]) {
        const key = document.createElement('dt'), text = document.createElement('dd'); key.textContent = label; text.textContent = value; details.append(key, text);
      }
    } catch (error) { sessionStorage.removeItem('agentbot-native-login'); notice(error.message, true); }
  }
  await Promise.all([refresh(), refreshInvitedUsers(0)]);
  if (linkedSection) { byId(linkedSection)?.scrollIntoView(); linkedSection = undefined; }
}
async function refreshInvitedUsers(offset = inviteOffset) {
  const accountId = currentSession?.accountId;
  const request = ++inviteRequest;
  byId('invited-previous').disabled = true; byId('invited-next').disabled = true;
  try {
    const result = await accountClient.invitedUsers(offset);
    if (request !== inviteRequest || !currentSession?.authenticated || currentSession.accountId !== accountId) return;
    if (!result.items.length && offset > 0) return refreshInvitedUsers(Math.max(0, offset - result.limit));
    inviteOffset = result.offset; inviteTotal = result.total;
    const list = byId('invited-users'); list.replaceChildren();
    byId('invited-count').textContent = '已成功邀请 ' + result.total + ' 人';
    if (!result.items.length) { const empty = document.createElement('p'); empty.textContent = '还没有通过你的邀请链接注册的用户。'; list.append(empty); }
    for (const user of result.items) {
      const row = document.createElement('li'), name = document.createElement('strong'), date = document.createElement('time');
      name.textContent = user.name; date.dateTime = new Date(user.registeredAt).toISOString(); date.textContent = new Date(user.registeredAt).toLocaleString();
      row.append(name, date); list.append(row);
    }
    byId('invited-pagination').hidden = result.total <= result.limit;
  } finally {
    if (request === inviteRequest) {
      byId('invited-previous').disabled = inviteOffset === 0;
      byId('invited-next').disabled = inviteOffset + 50 >= inviteTotal;
    }
  }
}
const authorize = async (allow, method = 'device') => {
  const result = await accountClient.authorize(currentLogin, currentSession.accountId, allow, method);
  if (result.status === 'redirect') {
    sessionStorage.removeItem('agentbot-native-login'); window.location.assign(result.redirectUri); return;
  }
  sessionStorage.removeItem('agentbot-native-login'); currentLogin = undefined; byId('pairing').hidden = true;
  notice(result.status === 'approved' ? '已授权。设备会自动完成登录；上线后即可打开 Workspace。' : '已取消授权，设备不会关联到此账号。');
  await refresh();
  clearTimeout(timer); timer = setTimeout(() => void refresh().catch(handleError), 5000);
};
byId('approve').onclick = () => void run(byId('approve'), () => authorize(true, currentLogin.callbackAvailable ? 'callback' : 'device'));
byId('approve-remote').onclick = () => void run(byId('approve-remote'), () => authorize(true));
byId('deny-login').onclick = () => void run(byId('deny-login'), () => authorize(false));
byId('switch-account').onclick = () => void run(byId('switch-account'), async () => { await accountClient.logout(); await start(); });
async function logout() {
  await accountClient.logout();
  if (location.hash === '#security') history.replaceState(null, '', '/');
  showLogin(); await start();
}
byId('logout').onclick = () => void run(byId('logout'), logout);
window.addEventListener('hashchange', () => {
  if (!currentSession?.authenticated) return;
  if (location.hash === '#security' || !byId('security').hidden) {
    window.scrollTo(0, 0); void start().catch(handleError);
  }
});
byId('refresh').onclick = () => void run(byId('refresh'), refresh);
for (const value of ['login','register','recover']) byId('show-' + value).onclick = () => setMode(value);
byId('account-form').onsubmit = event => {
  event.preventDefault();
  void run(byId('submit-account'), async () => {
    const credentials = { email: byId('email').value, password: byId('password').value };
    if (mode === 'register') {
      if (byId('display-name').value.trim()) credentials.name = byId('display-name').value.trim();
      if (byId('invitation').value.trim()) credentials.invitation = byId('invitation').value.trim();
      const avatar = await readAvatar(byId('registration-avatar')); if (avatar) credentials.avatar = avatar;
    }
    if (mode === 'recover') credentials.recoveryCode = byId('recovery-code').value;
    try {
      const result = await accountClient.password(mode, credentials);
      if (mode === 'register') { sessionStorage.removeItem('agentbot-invitation'); byId('invitation').value = ''; mode = 'login'; }
      if (result.recoveryCode) {
        clearTimeout(timer); byId('welcome').hidden = true; byId('workspace').hidden = true; byId('pairing').hidden = true;
        byId('recovery-saved').hidden = false; byId('new-recovery-code').textContent = result.recoveryCode; notice('');
      } else await start();
    } finally { byId('password').value = ''; byId('recovery-code').value = ''; }
  });
};
byId('continue-account').onclick = () => void run(byId('continue-account'), async () => {
  byId('new-recovery-code').textContent = ''; byId('recovery-saved').hidden = true; await start();
});
document.addEventListener('visibilitychange', () => { if (!document.hidden) void start().catch(handleError); });
function updateIdentityLink() { const code = byId('invitation').value.trim(); byId('oidc-login').href = '/auth/login' + (code ? '?invite=' + encodeURIComponent(code) : ''); }
byId('invitation').addEventListener('input', updateIdentityLink);
async function readAvatar(input) {
  const file = input.files?.[0]; if (!file) return undefined;
  if (file.size > 1024 * 1024) throw new Error('头像不能超过 1 MB。');
  return new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.onerror = () => reject(new Error('无法读取图片。')); reader.readAsDataURL(file); });
}
byId('profile-form').onsubmit = event => { event.preventDefault(); void run(byId('save-profile'), async () => { const avatar = await readAvatar(byId('profile-avatar')); await accountClient.profile({ name: byId('profile-name').value, ...(avatar ? { avatar } : {}) }); byId('profile-avatar').value = ''; await start(); notice('个人资料已保存。'); }); };
byId('remove-avatar').onclick = () => void run(byId('remove-avatar'), async () => { await accountClient.profile({ name: byId('profile-name').value, avatar: null }); await start(); notice('头像已移除。'); });
byId('link-identity').onclick = () => void run(byId('link-identity'), async () => { const result = await accountClient.linkIdentity(); window.location.assign(result.url); });
byId('share-invitation').onclick = () => void run(byId('share-invitation'), async () => { const result = await accountClient.invite(); byId('share-url').value = result.url; byId('share-expiry').textContent = '有效期至 ' + new Date(result.expiresAt).toLocaleString(); byId('share-result').hidden = false; notice('邀请链接已生成。'); });
byId('copy-invitation').onclick = () => void run(byId('copy-invitation'), async () => { await navigator.clipboard.writeText(byId('share-url').value); notice('邀请链接已复制。'); });
byId('refresh-invited').onclick = () => void run(byId('refresh-invited'), () => refreshInvitedUsers(0));
byId('invited-previous').onclick = () => void refreshInvitedUsers(inviteOffset - 50).catch(handleError);
byId('invited-next').onclick = () => void refreshInvitedUsers(inviteOffset + 50).catch(handleError);
void start().catch(handleError);
