import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { generateKeyPair, exportPKCS8, exportSPKI } from 'jose';
import { URI } from 'otpauth';
import sharp from 'sharp';
import Database from 'better-sqlite3';
import { chromium } from 'playwright-core';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { CloudServer } from '../../src/cloud/CloudServer.ts';
import { AdminServer } from '../../src/admin/AdminServer.ts';
import { isBrowserPortAllowed } from '../../src/utils/browserPort.ts';
import { mockIdentityProvider } from '../cloud/MockIdentityProvider.ts';
const port = async () => { const server = net.createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); const value = server.address().port; await new Promise(resolve => server.close(resolve)); return isBrowserPortAllowed(value) ? value : port(); };
fs.mkdirSync('.tmp', { recursive: true });
const root = fs.mkdtempSync(path.resolve('.tmp/admin-browser-')), external = !!process.env.AGENTBOT_TEST_ADMIN_ORIGIN;
let cloud, admin, browser, issuer, setup, legacyInvite, originalPolicy, management, temporaryUsers = [];
let origin = process.env.AGENTBOT_TEST_CLOUD_ORIGIN, adminOrigin = process.env.AGENTBOT_TEST_ADMIN_ORIGIN;
const screenshots = [], errors = [], password = randomBytes(24).toString('base64url'), tag = 'acceptance-' + Date.now();
try {
  if (!external) {
    const cloudPort = await port(), adminPort = await port(), managementPort = await port(), keys = await generateKeyPair('ES256', { extractable: true });
    origin = 'http://127.0.0.1:' + cloudPort; adminOrigin = 'http://localhost:' + adminPort;
    const publicKey = path.join(root, 'public.pem'), signingKey = path.join(root, 'private.pem'), encryptionKey = path.join(root, 'encryption');
    fs.writeFileSync(publicKey, await exportSPKI(keys.publicKey)); fs.writeFileSync(signingKey, await exportPKCS8(keys.privateKey)); fs.writeFileSync(encryptionKey, randomBytes(32).toString('base64url'));
    issuer = await mockIdentityProvider();
    cloud = new CloudServer({ origin, host: '127.0.0.1', port: cloudPort, sqlitePath: path.join(root, 'cloud.sqlite'), development: true, oidc: { issuer: issuer.origin, clientId: 'workspace-test' }, accounts: { enabled: true, registration: 'open' }, management: { port: managementPort, publicKey, allowRestart: false } });
    admin = new AdminServer({ origin: adminOrigin, cloudOrigin: origin, host: '127.0.0.1', port: adminPort, development: true, sqlitePath: path.join(root, 'admin.sqlite'), signingKey, encryptionKey, managementUrl: 'http://127.0.0.1:' + managementPort });
    setup = await admin.store.bootstrap('admin@example.com'); await cloud.start(); await admin.start();
    legacyInvite = cloud.store.accounts.invitation(null, '00000000-0000-0000-0000-000000000001');
    const database = new Database(path.join(root, 'cloud.sqlite'));
    try { database.prepare('UPDATE account_invitations SET code_cipher = NULL WHERE id = ?').run(legacyInvite.id); }
    finally { database.close(); }
  } else setup = JSON.parse(fs.readFileSync(process.env.AGENTBOT_TEST_ADMIN_LOGIN_FILE, 'utf8'));
  const debugPort = await port();
  browser = await chromium.launch({ executablePath: process.env.AGENTBOT_TEST_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, args: ['--no-proxy-server', '--disable-background-networking', '--remote-debugging-port=' + debugPort] });
  const adminContext = await browser.newContext(), context = await browser.newContext(), other = await browser.newContext();
  await adminContext.grantPermissions(['clipboard-read','clipboard-write'], {origin:adminOrigin});
  const a = await adminContext.newPage(), page = await context.newPage(), b = await other.newPage();
  for (const current of [a, page, b]) current.on('pageerror', error => errors.push(String(error)));
  a.on('dialog', dialog => dialog.accept());
  async function capture(current, name, width) {
    await current.setViewportSize({ width, height: 900 });
    assert(await current.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), name + ' has horizontal overflow');
    if (process.env.AGENTBOT_TEST_CAPTURE !== '1') return;
    const session = await current.context().newCDPSession(current), { targetInfo } = await session.send('Target.getTargetInfo');
    const file = path.resolve('.tmp/' + (external ? 'docker-' : '') + 'admin-' + name + '-' + width + '.png');
    await promisify(execFile)('python', ['tests/browser/capture.py', 'ws://127.0.0.1:' + debugPort + '/devtools/page/' + targetInfo.targetId, file, String(width), '900'], { windowsHide: true });
    await session.detach(); screenshots.push(file);
  }
  await a.goto(adminOrigin);
  for (const width of [1280, 390]) await capture(a, 'login', width);
  await a.locator('#email').fill(setup.email); await a.locator('#password').fill(setup.password); await a.locator('#code').fill(URI.parse(setup.totpUri).generate()); await a.locator('#login').click();
  await a.locator('#console').waitFor(); await a.locator('#metric-status').getByText('运行中', { exact: true }).waitFor();
  management = async (target, body) => {
    const session = await (await adminContext.request.get(adminOrigin + '/api/session')).json();
    const response = body === undefined ? await adminContext.request.get(adminOrigin + '/api/manage/' + target) : await adminContext.request.post(adminOrigin + '/api/manage/' + target, { headers: { Origin: adminOrigin, 'X-AgentBot-CSRF': session.csrf }, data: body });
    assert(response.ok(), 'admin ' + target + ': ' + response.status()); return response.json();
  };
  originalPolicy = (await management('status')).policy;
  await a.locator('[data-tab=settings]').click(); await a.locator('#invitations').check(); await a.locator('#registration').check(); await a.locator('#save-policy').click(); await a.locator('#notice').getByText('服务设置已保存。').waitFor();
  assert.equal((await management('status')).policy.invitations, true);
  for (const width of [1280, 390]) await capture(a, 'settings', width);
  await a.locator('[data-tab=invitations]').click();
  const generated = a.waitForResponse(response => response.url() === adminOrigin + '/api/manage/invitations' && response.request().method() === 'POST');
  await a.locator('#generate-invite').click(); await a.locator('#invitation-result').waitFor();
  const invitationId = (await (await generated).json()).id;
  const link = await a.locator('#invitation-url').inputValue(); assert(new URL(link).searchParams.get('invite'));
  await a.reload(); await a.locator('[data-tab=invitations]').click();
  const invitationRow = a.locator('[data-invitation-id="'+invitationId+'"]');
  await invitationRow.getByRole('button',{name:'查看邀请码',exact:true}).click();
  assert.equal(await invitationRow.getByRole('textbox',{name:'邀请码',exact:true}).inputValue(),new URL(link).searchParams.get('invite'));
  assert.equal(await invitationRow.getByRole('textbox',{name:'邀请链接',exact:true}).inputValue(),link);
  await invitationRow.getByRole('button',{name:'复制邀请链接',exact:true}).click();
  await a.locator('#notice').getByText('已复制邀请链接。',{exact:true}).waitFor();
  assert.equal(await a.evaluate(()=>navigator.clipboard.readText()),link);
  for (const width of [1280,390]) await capture(a, 'invitation-reopened', width);
  await a.evaluate(()=>Object.defineProperty(navigator.clipboard,'writeText',{configurable:true,value:async()=>{throw new Error('Clipboard denied');}}));
  await invitationRow.getByRole('button',{name:'复制邀请链接',exact:true}).click();
  await a.locator('#notice').getByText('浏览器未允许自动复制，已选中邀请链接，请复制。',{exact:true}).waitFor();
  assert.equal(await invitationRow.getByRole('textbox',{name:'邀请链接',exact:true}).evaluate(input=>input.selectionEnd-input.selectionStart),link.length);
  await a.evaluate(()=>delete navigator.clipboard.writeText);
  if (legacyInvite) {
    const legacyRow = a.locator('[data-invitation-id="'+legacyInvite.id+'"]');
    await legacyRow.getByRole('button',{name:'查看邀请码',exact:true}).click();
    const legacyLink = await legacyRow.getByRole('textbox',{name:'邀请链接',exact:true}).inputValue();
    assert.notEqual(new URL(legacyLink).searchParams.get('invite'),legacyInvite.code);
    await legacyRow.getByText('旧版邀请已补充可查看的链接。原链接仍有效，两者共用有效期和名额。',{exact:true}).waitFor();
    await a.reload(); await a.locator('[data-tab=invitations]').click();
    await legacyRow.getByRole('button',{name:'复制邀请链接',exact:true}).click();
    await a.locator('#notice').getByText('已复制邀请链接。',{exact:true}).waitFor();
    assert.equal(await a.evaluate(()=>navigator.clipboard.readText()),legacyLink);
    for (const width of [1280,390]) await capture(a, 'legacy-invitation', width);
  }
  for (const width of [1280, 390]) await capture(a, 'invitations', width);
  const denied = await context.request.post(origin + '/auth/accounts/register', { headers: { Origin: origin }, data: { email: tag + '@qq.com', password } }); assert.equal(denied.status(), 400);
  await page.goto(link); await page.locator('#registration-fields').waitFor(); assert.equal(await page.locator('#invitation').inputValue(), new URL(link).searchParams.get('invite'));
  await page.locator('#email').fill(tag + '@qq.com'); await page.locator('#password').fill(password);
  await page.locator('#registration-fields summary').click(); await page.locator('#display-name').fill('受邀用户');
  const avatar = path.join(root, 'avatar.png'); await sharp({ create: { width: 300, height: 300, channels: 3, background: '#315ad1' } }).png().toFile(avatar);
  await page.locator('#registration-avatar').setInputFiles(avatar);
  for (const width of [1280, 390]) await capture(page, 'signup', width);
  await page.locator('#submit-account').click(); await page.locator('#continue-account').click();
  await page.locator('nav a[href="#account-tools"]').click(); await page.locator('#account-tools').waitFor();
  const session = await (await context.request.get(origin + '/auth/session')).json(); temporaryUsers.push(session.accountId); assert.equal(session.account.name, '受邀用户'); assert.equal(session.account.hasAvatar, true);
  const publicAccountId = session.account.userNumber;
  assert.equal(await page.locator('#profile-id').textContent(), publicAccountId);
  if (!external) {
    await page.locator('#link-identity').click();
    await page.locator('#profile-emails').getByText('test-user@gmail.com', { exact: false }).waitFor();
    assert.equal(await page.locator('#profile-id').textContent(), publicAccountId);
    assert.equal((await other.request.post(origin + '/auth/accounts/login', { headers: { Origin: origin }, data: { email: 'test-user@gmail.com', password } })).status(), 401);
    for (const width of [1280, 390]) { await page.setViewportSize({ width, height: 900 }); await page.locator('#account-tools').scrollIntoViewIfNeeded(); await capture(page, 'linked-account', width); }
    await page.locator('#profile-emails').getByRole('button', { name: '设为主邮箱' }).click();
    await page.locator('#notice').getByText('主邮箱已更新。', { exact: true }).waitFor();
    assert.equal((await (await context.request.get(origin + '/auth/session')).json()).account.email, 'test-user@gmail.com');
    const loginContext = await browser.newContext(), loginPage = await loginContext.newPage();
    await loginPage.goto(origin); await loginPage.locator('#email').fill(tag + '@qq.com'); await loginPage.locator('#password').fill(password); await loginPage.locator('#submit-account').click();
    await loginPage.locator('#notice').getByText('邮箱或密码不正确。', { exact: true }).waitFor();
    await loginPage.locator('#email').fill('test-user@gmail.com'); await loginPage.locator('#password').fill(password); await loginPage.locator('#submit-account').click();
    await loginPage.locator('nav a[href="#account-tools"]').click();
    await loginPage.locator('#account-tools').waitFor(); assert.equal(await loginPage.locator('#profile-id').textContent(), publicAccountId);
    await loginPage.locator('#logout').click(); await loginContext.close();
  }
  for (const width of [1280, 390]) { await page.setViewportSize({ width, height: 900 }); await page.locator('#account-tools').scrollIntoViewIfNeeded(); await capture(page, 'account', width); }
  await page.locator('#profile-name').fill('更新后的用户名');
  await page.locator('nav a[href="#workspace"]').click();
  await page.locator('#workspace').waitFor();
  await page.locator('nav a[href="#account-tools"]').click();
  await page.locator('#account-tools').waitFor();
  assert.equal(await page.locator('#profile-name').inputValue(), '更新后的用户名');
  await page.locator('#save-profile').click(); await page.locator('#notice').getByText('个人资料已保存。').waitFor();
  assert.equal((await (await context.request.get(origin + '/auth/session')).json()).account.name, '更新后的用户名');
  await page.locator('nav a[href="#invited-users"]').click();
  await page.locator('#share-invitation').click(); await page.locator('#share-result').waitFor(); const old = await page.locator('#share-url').inputValue();
  await page.locator('#share-invitation').click(); await page.waitForFunction(value => document.getElementById('share-url').value !== value, old); const shared = await page.locator('#share-url').inputValue();
  const registerExtra = async (url, email) => {
    const extra = await browser.newContext();
    try {
      const response = await extra.request.post(origin + '/auth/accounts/register', { headers: { Origin: origin }, data: { email, password, invitation: new URL(url).searchParams.get('invite') } });
      assert.equal(response.status(), 200); temporaryUsers.push((await (await extra.request.get(origin + '/auth/session')).json()).accountId);
    } finally { await extra.close(); }
  };
  await registerExtra(old, tag + '-old@163.com');
  await b.goto(shared); await b.locator('#registration-fields').waitFor(); await b.locator('#email').fill(tag + '-friend@163.com'); await b.locator('#password').fill(password); await b.locator('#submit-account').click(); await b.locator('#continue-account').click(); await b.locator('#workspace').waitFor();
  temporaryUsers.push((await (await other.request.get(origin + '/auth/session')).json()).accountId);
  await registerExtra(shared, tag + '-reused@sina.com');
  await page.locator('#refresh-invited').click(); await page.locator('#invited-count').getByText('已成功邀请 3 人', { exact: true }).waitFor();
  assert.equal(await page.locator('#invited-users li').count(), 3);
  for (const width of [1280, 390]) { await page.setViewportSize({ width, height: 900 }); await page.locator('#invited-users').scrollIntoViewIfNeeded(); await capture(page, 'invited-users', width); }
  if (!external) {
    const image = await sharp({ create: { width: 48, height: 30, channels: 3, background: '#009975' } }).jpeg().toBuffer();
    await cloud.store.wishes.request({op:'create', title:'<b>登录后无法加载项目</b>', body:'', images:['data:image/jpeg;base64,'+image.toString('base64')]},session.accountId);
    await a.locator('[data-tab=wishes]').click();
    await a.getByText('<b>登录后无法加载项目</b>', { exact: true }).waitFor();
    const gallery = a.locator('.wishes-gallery');
    assert.equal(await gallery.locator('img').count(), 0);
    await gallery.locator('summary').click();
    assert.equal(await gallery.locator('img').evaluate(async img => { await img.decode(); return img.naturalWidth; }), 48);
    await a.locator('.wish-editor > summary').click();
    await a.getByLabel('愿望进度').selectOption('plan');
    await a.locator('.wish-editor textarea').fill('好的，我们会跟进。');
    for (const width of [1280, 390]) {
      await a.setViewportSize({width,height:900});
      assert(await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await capture(a, 'wishes', width);
    }
    await a.locator('.wish-editor').getByRole('button',{name:'保存',exact:true}).click();
    await a.locator('#rows .badge').getByText('安排上了',{exact:true}).waitFor();
  }
  const registeredUserRow = a.locator('#rows .row').filter({ hasText: publicAccountId });
  await a.locator('[data-tab=users]').click(); await a.locator('#search').fill(publicAccountId); await a.locator('#search-form button').click(); await registeredUserRow.getByText('更新后的用户名', { exact: true }).waitFor();
  for (const width of [1280, 390]) await capture(a, 'users', width);
  await registeredUserRow.getByRole('button', { name: '停用', exact: true }).click(); await registeredUserRow.locator('.badge').getByText('已停用', { exact: true }).waitFor();
  assert.equal((await (await context.request.get(origin + '/auth/session')).json()).authenticated, false);
  await a.locator('[data-tab=audit]').click(); await a.locator('#rows .row').first().waitFor();
  await a.locator('#rows').getByText('admin.account.disabled', { exact: true }).first().waitFor();
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ passed: true, external, tested: ['admin MFA', 'policy UI', 'admin invitation', 'invite prefill', 'email signup', 'avatar', 'profile edit', 'reusable user invitations', 'invited user list', 'account suspension', 'audit', '390/1280 layouts'], screenshots }, null, 2));
} finally {
  if (management) {
    for (const id of temporaryUsers) await management('users/' + id + '/status', { disabled: true }).catch(() => {});
    if (originalPolicy) await management('policy', originalPolicy).catch(() => {});
  }
  await browser?.close(); await admin?.close(); await cloud?.close(); await issuer?.close();
}
