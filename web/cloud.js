import './asset-path.js';
import { icon, setupAppearance } from './CloudAppearance.js';
import './cloud.css';
import { accountClient } from './client/AccountClient.js';
import { deviceDisplayName, rememberDeviceName } from './client/DeviceNameCache.js';
import { WorkspaceLoginReturn } from './client/WorkspaceLogin.js';
import { setupDeviceRegistrationGuide } from './DeviceRegistrationGuide.js';
import { setupBrowserLogins } from './BrowserLogins.js';
import { deviceNameButton, editDeviceName } from './DeviceNameDialog.js';
setupAppearance();
setupDeviceRegistrationGuide();
import { acceptDesktopRequest, finishDesktopLogin } from './DesktopAuthorization.js';
acceptDesktopRequest();
const workspaceReturn = new WorkspaceLoginReturn(window.location.href, sessionStorage);
const byId = id => document.getElementById(id);
const loginTitle = byId('auth-title').textContent;
const loginCopy = byId('auth-copy').textContent;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
let unmountKaka;
async function updateKaka() {
  const stage = byId('kaka-stage');
  const shouldPlay = () => !byId('welcome').hidden && !reducedMotion.matches;
  if (!shouldPlay()) {
    unmountKaka?.();
    unmountKaka = undefined;
    return;
  }
  if (unmountKaka || !window.WebGL2RenderingContext) return;
  try {
    const { mountKaka } = await import(/* webpackChunkName: "kaka" */ './kaka/renderer.js');
    if (shouldPlay() && !unmountKaka) unmountKaka = mountKaka(stage);
  } catch {
    // The pre-rendered pose remains visible when WebGL or the optional chunk is unavailable.
  }
}
reducedMotion.addEventListener('change', updateKaka);
const privacy = byId('privacy');
for (const button of document.querySelectorAll('[aria-controls="privacy"]')) {
  button.onclick = () => {
    privacy.showModal();
    privacy.querySelector('.privacy-body').scrollTop = 0;
  };
}
privacy.addEventListener('click', event => { if (event.target === privacy) privacy.close(); });
const notice = (text, error = false) => { byId('notice').textContent = text; byId('notice').classList.toggle('error', error); };
const parameters = new URL(window.location.href).searchParams, pending = parameters.get('login'), invitation = parameters.get('invite');
if (invitation && /^[A-Za-z0-9_-]{43}$/u.test(invitation)) sessionStorage.setItem('agentbot-invitation', invitation);
if (pending && /^[A-Za-z0-9_-]{43}$/u.test(pending)) { sessionStorage.setItem('agentbot-native-login', pending); history.replaceState(null, '', '/'); }
if (invitation) history.replaceState(null, '', '/');
byId('invitation').value = sessionStorage.getItem('agentbot-invitation') || '';
let timer, currentLogin, currentSession, authOptions, mode = invitation ? 'register' : 'login';
// A local callback leaves this tab and can return before the host finishes connecting.
const returningDevice = sessionStorage.getItem('agentbot-returning-device');
sessionStorage.removeItem('agentbot-returning-device');
let waitingFor = returningDevice, waitUntil = Date.now() + 10_000;
const logins = setupBrowserLogins(logout, handleError);
let inviteOffset = 0, inviteTotal = 0, inviteRequest = 0, deviceRequest = 0;
let editingName = false;
byId('profile-name').oninput = () => { editingName = byId('profile-name').value !== currentSession.account.name; };
function showSection(id) {
  if (id !== 'workspace') document.querySelector('.device-name-dialog')?.close();
  const member = !['welcome', 'recovery-saved'].includes(id);
  document.body.dataset.section = id;
  if (id === 'welcome' && authOptions.password) byId('submit-account').before(byId('notice'));
  else if (id === 'welcome') byId('oidc-login').before(byId('notice'));
  else document.querySelector('main').prepend(byId('notice'));
  for (const panel of document.querySelectorAll('main > section')) panel.hidden = panel.id !== id;
  void updateKaka();
  byId('navigation').hidden = byId('account-link').hidden = byId('logout').hidden = !member;
  const target = id === 'invites' ? 'invited-users' : id;
  for (const link of byId('navigation').children) {
    if (link.hash === '#' + target) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  document.title = 'AgentKaka · ' + byId(id).querySelector('h1').textContent;
}
function showLogin() {
  clearTimeout(timer); currentLogin = undefined; currentSession = undefined;
  logins.hide(); showSection('welcome'); byId('current-account').textContent = '';
  byId('devices').replaceChildren(); byId('device-count').textContent = '';
  byId('share-url').value = ''; byId('share-result').hidden = true;
  byId('profile-form').reset(); byId('profile-emails').replaceChildren();
  byId('profile-id').textContent = byId('profile-identities').textContent = '';
  byId('avatar').replaceChildren(); byId('profile-avatar-preview').removeAttribute('src');
  byId('invited-users').replaceChildren(); byId('invited-count').textContent = '';
  byId('pairing-details').replaceChildren();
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
  const request = ++deviceRequest;
  const { devices, accountId } = await accountClient.devices();
  if (request !== deviceRequest || byId('workspace').hidden || !currentSession) return;
  if (accountId && accountId !== currentSession.accountId) return start();
  const list = byId('devices'); list.replaceChildren();
  const visible = [];
  for (const device of devices) {
    const name = deviceDisplayName(accountId, device);
    if (!device.revokedAt) visible.push({ ...device, displayName: name });
  }
  if (waitingFor && (Date.now() >= waitUntil || visible.some(device => device.thumbprint === waitingFor && device.online))) {
    waitingFor = undefined;
  }
  visible.sort((a,b) => Number(b.online) - Number(a.online));
  byId('device-count').textContent = visible.length ? visible.filter(item => item.online).length + ' 台在线，共 ' + visible.length + ' 台已授权' : '';
  byId('empty').hidden = visible.length > 0;
  for (const device of visible) {
    const row = document.createElement('article'); row.className = 'device';
    const text = document.createElement('div'), name = document.createElement('strong'), status = document.createElement('small');
    row.classList.toggle('online', device.online);
    row.append(icon('Monitor'));
    name.textContent = device.displayName;
    status.textContent = device.online ? '在线' : waitingFor && device.thumbprint === waitingFor ? '等待设备连接' : '离线 · 启动后自动连接';
    if (device.deviceNumber) status.append(' · ID ' + device.deviceNumber);
    const heading = document.createElement('div'); heading.className = 'device-heading';
    const rename = deviceNameButton();
    rename.disabled = !device.online;
    if (rename.disabled) rename.title = '设备离线，连接后可重命名';
    rename.onclick = () => editDeviceName(name.textContent, async value => {
      const saved = await accountClient.renameDevice(device, value);
      if (accountId !== currentSession?.accountId) return;
      rememberDeviceName(accountId, device.id, saved.name);
      device.name = name.textContent = saved.name;
      notice('设备名称已更新。');
      void refresh().catch(handleError);
    });
    heading.append(name, rename);
    text.append(heading, status);
    const actions = document.createElement('div'); actions.className = 'device-actions';
    if (device.online) {
      const link = document.createElement('a'); link.className = 'open'; link.textContent = '打开 Workspace';
      link.append(icon('ArrowUpRight'));
      link.href = '/workspace?' + new URLSearchParams({ device: device.deviceNumber ?? device.id,
        profile: device.profileNumber ?? device.profileId }); actions.append(link);
    }
    const revoke = document.createElement('button'); revoke.className = 'revoke'; revoke.textContent = '撤销授权';
    revoke.onclick = () => { if (window.confirm('撤销「' + name.textContent + '」的远程访问授权？已有远程连接会断开。')) void run(revoke, async () => { await accountClient.revoke(device.id); await refresh(); notice('设备授权已撤销。'); }); };
    actions.prepend(revoke); row.append(text, actions); list.append(row);
  }
  timer = setTimeout(() => { if (!document.hidden) void refresh().catch(handleError); }, waitingFor ? 1000 : 10_000);
}
function setMode(value) {
  mode = value;
  const recovering = mode === 'recover', registering = mode === 'register';
  byId('auth-title').textContent = recovering ? '找回账号' : registering ? '创建你的账号' : loginTitle;
  byId('auth-copy').textContent = recovering ? '填上主邮箱和之前保存的恢复码，就能设置新密码了。' : registering ? '注册后连上装有 AgentBot 的电脑，换到手机也能接着聊。' : loginCopy;
  byId('submit-label').textContent = registering ? '创建账号' : recovering ? '重置密码并登录' : '登录';
  byId('password-label').textContent = value === 'recover' ? '新密码' : '密码';
  byId('email-help').textContent = registering ? '支持飞书企业邮箱、QQ、163、Gmail、Outlook 等。' : '';
  byId('password').placeholder = value === 'login' ? '输入密码' : '至少 ' + byId('password').minLength + ' 个字符';
  byId('password').autocomplete = value === 'login' ? 'current-password' : 'new-password';
  byId('recovery-label').hidden = value !== 'recover'; byId('recovery-code').required = value === 'recover';
  byId('registration-fields').hidden = value !== 'register'; byId('invitation').required = value === 'register' && !!authOptions?.invitations;
  byId('invitation-label').textContent = authOptions?.invitations ? '邀请码' : '邀请码（选填）';
  byId('invitation-help').textContent = authOptions?.invitations ? '还没有邀请码？请已经在用的朋友发你一个邀请链接。' : '';
  updateIdentityLink();
  byId('show-login').hidden = !authOptions?.registration && !recovering;
  byId('show-register').hidden = !authOptions?.registration || recovering;
  byId('show-login').textContent = recovering ? '返回登录' : '登录';
  byId('show-login').setAttribute('aria-pressed', String(value === 'login'));
  byId('show-register').setAttribute('aria-pressed', String(registering));
  byId('show-recover').hidden = value !== 'login'; notice('');
}
function reveal(show) {
  byId('password').type = show ? 'text' : 'password';
  const button = byId('reveal');
  button.replaceChildren(icon(show ? 'EyeOff' : 'Eye'));
  button.title = show ? '隐藏密码' : '显示密码';
  button.setAttribute('aria-label',button.title);
}
byId('reveal').onclick = () => reveal(byId('password').type === 'password');
async function start() {
  clearTimeout(timer);
  if (!byId('recovery-saved').hidden) return;
  authOptions = await accountClient.options();
  byId('password-auth').hidden = !authOptions.password; byId('oidc-login').hidden = !authOptions.oidc;
  setMode(mode === 'register' && !authOptions.registration ? 'login' : mode);
  const previous = currentSession?.accountId;
  const session = currentSession = await accountClient.session();
  if (!session.authenticated) { showLogin(); return; }
  if (await finishDesktopLogin(accountClient, session)) return;
  if (previous !== session.accountId) {
    document.querySelector('.device-name-dialog')?.close();
    editingName = false;
    byId('profile-form').reset();
    byId('devices').replaceChildren(); byId('invited-users').replaceChildren();
    byId('share-result').hidden = true; byId('share-url').value = ''; inviteOffset = 0;
  }
  if (!sessionStorage.getItem('agentbot-native-login')) {
    const destination = workspaceReturn.take();
    if (destination) { window.location.replace(destination); return; }
  }
  byId('current-account').textContent = session.account.name;
  const initial = [...session.account.name][0] || 'A';
  byId('avatar').textContent = byId('profile-initial').textContent = initial;
  byId('profile-initial').hidden = session.account.hasAvatar;
  if (session.account.hasAvatar) {
    const avatar = new Image(); avatar.alt = ''; avatar.src = '/api/profile/avatar?t=' + Date.now();
    byId('avatar').replaceChildren(avatar);
  }
  await navigate();
}
function renderProfile(session) {
  if (!editingName) byId('profile-name').value = session.account.name;
  byId('profile-id').textContent = session.account.userNumber;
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
}
async function navigate() {
  const session = currentSession;
  clearTimeout(timer); deviceRequest++; inviteRequest++;
  const requestId = sessionStorage.getItem('agentbot-native-login');
  const pages = { '#security': 'security', '#invited-users': 'invites', '#account-tools': 'account-tools' };
  const section = requestId ? 'workspace' : pages[location.hash] || 'workspace';
  showSection(section);
  if (section === 'security') return logins.show(session.accountId);
  logins.hide();
  if (section === 'account-tools') return renderProfile(session);
  if (section === 'invites') return refreshInvitedUsers(inviteOffset);
  if (requestId) {
    try {
      currentLogin = await accountClient.deviceLogin(requestId); byId('pairing').hidden = false;
      byId('approve').textContent = currentLogin.callbackAvailable ? '授权并返回本机' : '确认账号并授权';
      byId('approve-remote').hidden = !currentLogin.callbackAvailable;
      byId('login-method-hint').textContent = currentLogin.callbackAvailable
        ? '在运行 AgentBot 的电脑上打开时，选择“授权并返回本机”；在另一台电脑或手机上打开时，选择“在其他设备上授权”。'
        : '授权后，AgentBot 会自动注册这台电脑。你可以用当前账号远程访问它的 Workspace。';
      const details = byId('pairing-details'); details.replaceChildren();
      for (const [label, value] of [['登录账号', session.account.name], ['主邮箱', session.account.email || '未设置主邮箱'], ['账号标识', session.account.userNumber], ['设备名称', currentLogin.name], ['密钥指纹', currentLogin.thumbprint]]) {
        const key = document.createElement('dt'), text = document.createElement('dd'); key.textContent = label; text.textContent = value; details.append(key, text);
      }
      if (!currentLogin.callbackAvailable) { showSection('pairing'); return; }
    } catch (error) { sessionStorage.removeItem('agentbot-native-login'); notice(error.message, true); }
  }
  await refresh();
  if (location.hash === '#register-device' && !requestId) byId('register-device').scrollIntoView();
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
  const login = currentLogin;
  const result = await accountClient.authorize(login, currentSession.accountId, allow, method);
  if (result.status === 'redirect') {
    if (allow) sessionStorage.setItem('agentbot-returning-device', login.thumbprint);
    sessionStorage.removeItem('agentbot-native-login'); window.location.assign(result.redirectUri); return;
  }
  if (result.status === 'approved') { waitingFor = login.thumbprint; waitUntil = Date.now() + 10_000; }
  sessionStorage.removeItem('agentbot-native-login'); currentLogin = undefined; byId('pairing').hidden = true;
  showSection('workspace');
  notice(result.status === 'approved' ? '已授权。设备会自动完成登录；上线后即可打开 Workspace。' : '已取消授权，设备不会关联到此账号。');
  await refresh();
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
  notice(''); window.scrollTo(0, 0); void navigate().catch(handleError);
});
byId('refresh').onclick = () => void run(byId('refresh'), refresh);
for (const value of ['login','register','recover']) byId('show-' + value).onclick = () => {
  if (mode === value) return;
  reveal(false); byId('password').value = ''; byId('recovery-code').value = '';
  setMode(value);
};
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
        clearTimeout(timer); showSection('recovery-saved');
        byId('new-recovery-code').textContent = result.recoveryCode; notice('');
      } else await start();
    } finally { reveal(false); byId('password').value = ''; byId('recovery-code').value = ''; }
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
async function saveProfile(avatar, message) {
  const name = byId('profile-name').value;
  await accountClient.profile({ name, ...(avatar === undefined ? {} : { avatar }) });
  editingName = byId('profile-name').value !== name;
  byId('profile-avatar').value = '';
  await start();
  notice(message);
}
byId('profile-form').onsubmit = event => {
  event.preventDefault();
  void run(byId('save-profile'), async () => saveProfile(await readAvatar(byId('profile-avatar')), '个人资料已保存。'));
};
byId('remove-avatar').onclick = () => void run(byId('remove-avatar'), () => saveProfile(null, '头像已移除。'));
byId('link-identity').onclick = () => void run(byId('link-identity'), async () => { const result = await accountClient.linkIdentity(); window.location.assign(result.url); });
byId('share-invitation').onclick = () => void run(byId('share-invitation'), async () => { const result = await accountClient.invite(); byId('share-url').value = result.url; byId('share-expiry').textContent = '有效期至 ' + new Date(result.expiresAt).toLocaleString(); byId('share-result').hidden = false; notice('邀请链接已生成。'); });
byId('copy-invitation').onclick = () => void run(byId('copy-invitation'), async () => { await navigator.clipboard.writeText(byId('share-url').value); notice('邀请链接已复制。'); });
byId('refresh-invited').onclick = () => void run(byId('refresh-invited'), () => refreshInvitedUsers(0));
byId('invited-previous').onclick = () => void refreshInvitedUsers(inviteOffset - 50).catch(handleError);
byId('invited-next').onclick = () => void refreshInvitedUsers(inviteOffset + 50).catch(handleError);
void start().catch(handleError);
