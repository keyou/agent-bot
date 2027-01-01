import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import pino from 'pino';
import { calculateJwkThumbprint, importJWK } from 'jose';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { CloudServer } from '../../src/cloud/CloudServer.ts';
import { LocalFileViewerServer } from '../../src/local-files/LocalFileViewerServer.ts';
import { WorkspaceSessions } from '../../src/local-files/WorkspaceSessions.ts';
import { StateStore } from '../../src/state/StateStore.ts';
import { DeviceClient } from '../../src/connection/DeviceClient.ts';
import { deviceChallenge } from '../../src/connection/DeviceStatus.ts';
import { DeviceCredentialStore, generateDeviceKey } from '../../src/connection/DeviceCredentialStore.ts';
import { isBrowserPortAllowed } from '../../src/utils/browserPort.ts';

fs.mkdirSync('.tmp', { recursive: true });
const root = fs.mkdtempSync(path.resolve('.tmp/workspace-install-'));
const store = new StateStore(path.join(root, 'local.sqlite'));
const viewer = new LocalFileViewerServer({ host: '127.0.0.1', port: 0, stateDirectory: path.join(root, 'viewer') });
const models = [{ id: 'test-model', isDefault: true, supportedReasoningEfforts: [] }];
const service = new WorkspaceSessions(viewer, { store, owner: () => store.identity.profile.id, canSubmit: () => true,
  controller: { controlWorkspaceAgents: () => ({ agents: [{ name: 'test', title: 'Test' }], defaultAgent: 'test' }),
    controlWorkspaceDraftSettings: async () => ({ model: 'test-model', models, providers: [] }), controlWorkspaceQuota: async () => ({ buckets: [] }) },
  deviceConnection: { loginState: { signedIn: false, pending: false }, wishes: async () => ({ status: 200, data: { hasUnread: false } }) },
  pet: { request: async () => ({}), chatStarted() {}, close() {} },
  inboundImageDirectory: path.join(root, 'images'), logger: pino({ level: 'silent' }) });
const freePort = async () => {
  const server = net.createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port; await new Promise(resolve => server.close(resolve));
  return isBrowserPortAllowed(port) ? port : freePort();
};
let cloud, browser, device;
const report = [], issues = [];
try {
  const local = await viewer.start(), base = service.start(); viewer.enableWorkspaceApp(base);
  const localOrigin = 'http://127.0.0.1:' + local.port;
  const port = await freePort(), origin = 'http://127.0.0.1:' + port;
  cloud = new CloudServer({ origin, host: '127.0.0.1', port, development: true, sqlitePath: path.join(root, 'cloud.sqlite'),
    accounts: { enabled: true, registration: 'open' }, webrtc: { enabled: true, stunUrls: [] } });
  await cloud.start();
  browser = await chromium.launchPersistentContext(path.join(root, 'chrome'), { executablePath: process.env.AGENTBOT_TEST_BROWSER || (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : undefined),
    headless: true, deviceScaleFactor: 2, args: ['--no-proxy-server', '--disable-background-networking'] });
  const context = browser;
  const page = await context.newPage();
  page.on('pageerror', error => issues.push(String(error)));
  page.on('console', message => { if (message.type() === 'error') issues.push(message.location().url + ' ' + message.text()); });
  const cdp = await context.newCDPSession(page);
  async function inspect(url, expectedStart, label) {
    await page.goto(url);
    if (label === 'local' || label.endsWith('workspace')) await page.locator('.session-new-task').waitFor({ state: 'attached' });
    await page.waitForFunction(() => document.querySelector('link[rel="manifest"]')?.href === new URL('/manifest.webmanifest', location.href).href);
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      const manifest = await cdp.send('Page.getAppManifest');
      assert.deepEqual(manifest.errors, [], label + ' manifest errors');
      const data = JSON.parse(manifest.data);
      assert.equal(new URL(data.start_url, manifest.url).href, expectedStart);
      assert.equal(new URL(data.id, manifest.url).href, expectedStart);
      assert.equal(data.display, 'standalone');
      assert(data.icons.some(icon => icon.type === 'image/svg+xml' && icon.sizes === 'any' && icon.src.endsWith('/assets/kaka.svg')));
      const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
      assert.deepEqual(installabilityErrors, [], label + ' installability');
      const { primaryIcon } = await cdp.send('Page.getManifestIcons');
      assert(primaryIcon, label + ' install icon');
      const iconBytes = Buffer.from(primaryIcon, 'base64'), icon = await sharp(iconBytes).metadata();
      assert(icon.hasAlpha, label + ' install icon must preserve transparency');
      const alpha = await sharp(iconBytes).extractChannel('alpha').raw().toBuffer();
      assert.equal(alpha[0], 0, label + ' install icon background');
      assert(icon.width >= 128 && icon.height >= 128, label + ' install icon dimensions: ' + icon.width + 'x' + icon.height);
      fs.writeFileSync(path.join(root, label + '-' + width + '-icon.png'), iconBytes);
      assert(await page.evaluate(() => isSecureContext));
      assert.equal(await page.evaluate(() => devicePixelRatio), 2);
      const vector = page.locator('link[rel="icon"][type="image/svg+xml"]');
      assert.equal(await vector.getAttribute('sizes'), 'any');
      const vectorUrl = await vector.evaluate(link => link.href);
      assert.equal(new URL(vectorUrl).pathname, '/assets/kaka.svg');
      const vectorResponse = await context.request.get(vectorUrl);
      assert.equal(vectorResponse.headers()['content-type'], 'image/svg+xml');
      assert.equal(await vectorResponse.text(), fs.readFileSync('assets/kaka.svg', 'utf8'));
      const shortcuts = await page.locator('link[rel="icon"][type="image/png"]').evaluateAll(links => links.map(link => ({ href: link.href, size: Number(link.sizes.value.split('x')[0]) })));
      assert.deepEqual(shortcuts.map(icon => icon.size), [32, 48, 192, 512, 1024]);
      for (const shortcut of shortcuts) {
        assert.equal(new URL(shortcut.href).pathname, '/assets/app-icon-' + shortcut.size + '.png');
        const response = await context.request.get(shortcut.href);
        assert.equal(response.status(), 200);
        const metadata = await sharp(await response.body()).metadata();
        assert(metadata.hasAlpha, label + ' transparent shortcut icon ' + shortcut.size);
        assert.equal(metadata.width, shortcut.size);
        assert.equal(metadata.height, shortcut.size);
      }
      const touch = await page.locator('link[rel="apple-touch-icon"]').getAttribute('href');
      assert.equal((await context.request.get(new URL(touch, page.url()).href)).status(), 200);
      report.push({ label, width, pixelRatio: 2, primaryIconSize: icon.width, shortcutIconSizes: shortcuts.map(icon => icon.size), manifest: manifest.url, start: expectedStart, installabilityErrors });
    }
    console.log(JSON.stringify({ label, installable: true }));
  }
  await inspect(localOrigin + base, localOrigin + base, 'local');
  await inspect(origin + '/', origin + '/', 'cloud-before-login');
  const account = cloud.store.account('https://issuer.test', 'install-test', 'Install test');
  const session = cloud.store.createSession(account.id);
  await context.addCookies([{ name: 'agentbot-dev-session', value: session.token, url: origin, httpOnly: true, sameSite: 'Lax' }]);
  const keys = generateDeviceKey(), key = await importJWK(keys.privateKey, 'ES256', { extractable: true });
  const thumbprint = await calculateJwkThumbprint(keys.publicKey), profile = store.identity.profile.id;
  const pending = cloud.store.createPairing({ publicKey: JSON.stringify(keys.publicKey), thumbprint, profileId: profile, name: 'Install fixture' });
  cloud.store.approvePairing(pending.userCode, account.id, thumbprint);
  const enrolled = cloud.store.consumePairing(pending.deviceCode);
  const credentials = new DeviceCredentialStore(path.join(root, 'device.json'));
  const { server: identity } = await deviceChallenge(origin, keys.publicKey, AbortSignal.timeout(5000), undefined, true);
  await credentials.save({ origin, server: identity,  deviceId: enrolled.id, accountId: account.id, profileId: profile, name: enrolled.name, publicKey: keys.publicKey }, key, true);
  let online; const connected = new Promise(resolve => { online = resolve; });
  device = new DeviceClient({ credentials, profileId: profile, target: new URL(localOrigin), basePath: '', registry: viewer.remoteRequests, development: true,
    onStatus: value => { if (value === 'online') online(); }, onError: error => issues.push(String(error)) });
  await device.start();
  await Promise.race([connected, new Promise((_, reject) => { const timer = setTimeout(() => reject(new Error('Device did not connect')), 15000); timer.unref(); })]);
  await inspect(origin + '/workspace?device=' + enrolled.id + '&profile=' + encodeURIComponent(profile), origin + '/', 'cloud-workspace');
  await inspect(origin + '/api/devices/' + enrolled.id + '/profiles/' + encodeURIComponent(profile) + '/workspace', origin + '/', 'relayed-workspace');
  await page.goto(origin + '/');
  await device.close(); device = undefined;
  await inspect(origin + '/', origin + '/', 'cloud-device-offline');
  await context.clearCookies();
  await inspect(origin + '/', origin + '/', 'cloud-after-logout');
  await inspectReminder(page, cdp, localOrigin + base);
  assert.deepEqual(issues, []);
  console.log(JSON.stringify({ passed: true, report }, null, 2));
} finally {
  await browser?.close(); await device?.close(); await cloud?.close(); await viewer.close(); store.close();
  fs.writeFileSync(path.join(root, 'report.json'), JSON.stringify({ report, issues }, null, 2));
}

async function inspectReminder(page, cdp, url) {
  const key = 'agentbot.workspace.install.v1', week = 7 * 86400000;
  await page.goto(url);
  await page.evaluate(key => localStorage.removeItem(key), key);
  const reminder = page.getByRole('region', { name: '安装 AgentBot 工作台' });
  const state = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), key);
  const age = days => page.evaluate(({ key, days }) => {
    const current = JSON.parse(localStorage.getItem(key));
    localStorage.setItem(key, JSON.stringify({ ...current, shownAt: Date.now() - days * 86400000 }));
  }, { key, days });
  // Chrome controls eligibility and the native dialog. Exercise both outcomes without installing on the test host.
  await page.addInitScript(() => {
    window.addEventListener('beforeinstallprompt', event => {
      if (event.isTrusted) { event.preventDefault(); event.stopImmediatePropagation(); }
    }, true);
    if (sessionStorage.getItem('standalone')) Object.defineProperty(navigator, 'standalone', { value: true });
    document.addEventListener('DOMContentLoaded', () => {
      if (sessionStorage.getItem('manual')) return;
      const offer = new Event('beforeinstallprompt', { cancelable: true });
      offer.prompt = async () => {
        sessionStorage.setItem('prompted', 'yes');
        return { outcome: sessionStorage.getItem('choice') || 'dismissed' };
      };
      window.dispatchEvent(offer);
    });
  });
  const open = async visible => {
    await page.goto(url);
    await page.waitForFunction(() => document.querySelector('.workspace-network')?.dataset.quality === 'good');
    if (visible) await reminder.waitFor({ timeout: 5000 });
    else {
      await page.waitForTimeout(1500);
      assert(await reminder.isHidden());
    }
  };
  await open(true);
  assert.equal((await state()).state, 'shown');
  assert.equal(await page.evaluate(() => sessionStorage.getItem('prompted')), null);
  assert.doesNotMatch(await reminder.innerText(), /一周|7 天/u);
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 720 });
    await page.emulateMedia({ colorScheme: width === 390 ? 'dark' : 'light' });
    assert(await reminder.evaluate(el => {
      const box = el.getBoundingClientRect(), icon = el.querySelector('img');
      const buttons = [...el.querySelectorAll('button')].map(item => item.getBoundingClientRect());
      return box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight && el.scrollWidth <= el.clientWidth
        && icon.naturalWidth > 0 && buttons[1].right <= buttons[2].left && buttons[0].bottom <= buttons[2].top
        && buttons.every(b => b.left >= box.left && b.right <= box.right);
    }), 'Install reminder layout: ' + width);
  }
  await reminder.getByRole('button', { name: '关闭安装提醒' }).click();
  const shown = await state();
  await open(false);
  assert.deepEqual(await state(), shown);
  await age(8);
  await open(true);
  assert(Date.now() - (await state()).shownAt < week);
  await reminder.getByRole('button', { name: '不再提醒' }).click();
  assert.equal((await state()).state, 'dismissed');
  await age(30);
  await open(false);
  for (const choice of ['dismissed', 'accepted']) {
    await page.evaluate(({ key, choice }) => {
      localStorage.removeItem(key); sessionStorage.clear(); sessionStorage.setItem('choice', choice);
    }, { key, choice });
    await open(true);
    await reminder.getByRole('button', { name: '立即安装' }).click();
    assert.equal(await page.evaluate(() => sessionStorage.getItem('prompted')), 'yes');
    assert.equal((await state()).state, choice === 'accepted' ? 'installed' : 'dismissed');
    await age(30);
    await open(false);
  }
  await page.evaluate(key => localStorage.removeItem(key), key);
  await open(true);
  await page.evaluate(() => window.dispatchEvent(new Event('appinstalled')));
  assert(await reminder.isHidden());
  assert.equal((await state()).state, 'installed');
  await page.evaluate(key => { localStorage.removeItem(key); sessionStorage.setItem('standalone', '1'); }, key);
  await open(false);
  assert.equal((await state()).state, 'installed');
  await page.evaluate(key => {
    localStorage.removeItem(key); sessionStorage.clear(); sessionStorage.setItem('manual', '1');
  }, key);
  await cdp.send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1' });
  await open(true);
  assert.match(await reminder.innerText(), /添加到主屏幕/u);
  await reminder.getByRole('button', { name: '已添加' }).click();
  assert.equal((await state()).state, 'installed');
  report.push({ installReminder: true, widths: [1280, 390, 320], weekly: true, noRepeatAfterCancel: true, standalone: true, iosGuide: true });
}
