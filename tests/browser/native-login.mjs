import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { once } from 'node:events';
import { controlEndpoint } from '../../src/cli/controlProtocol.ts';
import { isServerRunning, sendControlRequest } from '../../src/cli/LocalControlClient.ts';
import { StateStore } from '../../src/state/StateStore.ts';
import { chromium } from 'playwright-core';
import { CloudServer } from '../../src/cloud/CloudServer.ts';
import { DeviceCredentialStore } from '../../src/connection/DeviceCredentialStore.ts';
import { enrollDevice } from '../../src/connection/DeviceEnrollment.ts';
import { isBrowserPortAllowed } from '../../src/utils/browserPort.ts';

fs.mkdirSync('.tmp', { recursive: true });
const root = fs.mkdtempSync(path.resolve('.tmp/native-login-browser-'));
const freePort = async () => {
  const server = net.createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port; await new Promise(resolve => server.close(resolve));
  return isBrowserPortAllowed(port) ? port : freePort();
};
const port = await freePort(), origin = 'http://localhost:' + port;
const cloud = new CloudServer({ origin, host: '127.0.0.1', port, sqlitePath: path.join(root, 'cloud.sqlite'), development: true,
  accounts: { enabled: true, registration: 'open' } });
const controllers = [], pending = [], errors = [], screenshots = [];
let browser, host;
const profile = path.join(root, 'cli-profile'), sqlite = path.join(profile, 'data', 'agent-bot.sqlite');
const endpoint = controlEndpoint(sqlite);
async function startHost() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:AGENT_BOT|FEISHU_)/iu.test(key)));
  host = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    windowsHide: true, env: { ...env, AGENT_BOT_HOME: profile }, stdio: ['ignore', 'ignore', 'inherit'],
  });
  const deadline = Date.now() + 15000;
  while (!await isServerRunning(endpoint)) {
    assert(host.exitCode === null && Date.now() < deadline, 'Isolated host failed to start');
    await delay(100);
  }
  const store = new StateStore(sqlite);
  try {
    store.createSession({ localSessionId: 'active', contextKey: 'workspace:active', agentName: 'test', status: 'running', cwd: root });
  } finally { store.close(); }
}
async function checkHost() {
  const { data } = await sendControlRequest(endpoint, { action: 'health' });
  assert.equal(data.pid, host.pid);
  assert.equal(data.safeRestartScheduled, false);
  assert.equal(data.activity.runningSessions, 1);
}
async function checkOnline(id) {
  const deadline = Date.now() + 5000;
  while (!cloud.relay.online(id) && Date.now() < deadline) await delay(50);
  assert(cloud.relay.online(id));
  await checkHost();
}
const password = randomBytes(24).toString('base64url');
async function native(name) {
  let verified; const ready = new Promise(resolve => { verified = resolve; });
  const abort = new AbortController(); controllers.push(abort);
  const credentials = new DeviceCredentialStore(path.join(root, name, 'device.json'));
  const completion = enrollDevice({ origin, profileId: 'profile:' + name, name, credentials, development: true,
    signal: AbortSignal.any([abort.signal, AbortSignal.timeout(60_000)]), onVerification: value => { verified(value); } });
  void completion.catch(() => {}); pending.push(completion);
  return { completion, credentials, review: await ready, cancel: () => abort.abort() };
}
async function nativeCli(name, useConfig = false) {
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(path.join(profile, 'config.yaml'), JSON.stringify({ agents: { test: { title: 'Isolated test', command: process.execPath } },
    console: { enabled: false }, terminal: { enabled: false }, updates: { enabled: false },
    connection: { server: useConfig ? origin : 'https://unused.example.test', development: true },
    storage: { sqlitePath: './data/agent-bot.sqlite' } }));
  const args = useConfig ? ['login'] : ['login', '--server', origin];
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/cli.ts', '--profile', profile, ...args, '--name', name],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const abort = new AbortController(); controllers.push(abort); abort.signal.addEventListener('abort', () => { if (child.exitCode === null) child.kill(); });
  let stdout = '', stderr = '', resolveReady, rejectReady;
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  void ready.catch(() => {});
  const completion = new Promise((resolve, reject) => {
    const timer = setTimeout(() => child.kill(), 60_000);
    child.stdout.on('data', bytes => {
      stdout += String(bytes); if (stdout.length > 16384) child.kill();
      const url = stdout.match(/http:\/\/(?:localhost|127\.0\.0\.1):\d+\/\?login=[A-Za-z0-9_-]{43}/u)?.[0];
      const thumbprint = stdout.match(/Key fingerprint: ([A-Za-z0-9_-]{43})/u)?.[1];
      if (url && thumbprint) resolveReady({ url, thumbprint });
    });
    child.stderr.on('data', bytes => { stderr += String(bytes); });
    child.on('error', error => { clearTimeout(timer); rejectReady(error); reject(error); });
    child.on('exit', code => {
      clearTimeout(timer);
      if (code !== 0) { const error = new Error('Isolated login CLI failed: ' + stderr); rejectReady(error); reject(error); return; }
      const record = stdout.split(/\r?\n/u).find(line => line.startsWith('{"paired":true'));
      if (!record) { const error = new Error('CLI did not return a device registration'); rejectReady(error); reject(error); return; }
      resolve(JSON.parse(record));
    });
  });
  void completion.catch(() => {}); pending.push(completion);
  return { completion, credentials: new DeviceCredentialStore(path.join(profile, 'data', 'device.json')), review: await ready,
    logout: () => promisify(execFile)(process.execPath, ['--import', 'tsx', 'src/cli.ts', '--profile', profile, 'logout', '--development'], { windowsHide: true }) };
}
try {
  await cloud.start();
  const debugPort = await freePort();
  browser = await chromium.launch({ executablePath: process.env.AGENTBOT_TEST_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true,
    args: ['--no-proxy-server', '--disable-background-networking', '--remote-debugging-port=' + debugPort] });
  async function capture(page, name, width) {
    await page.setViewportSize({ width, height: 844 });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), name + ' overflows');
    if (process.env.AGENTBOT_TEST_CAPTURE !== '1') return;
    const session = await page.context().newCDPSession(page), { targetInfo } = await session.send('Target.getTargetInfo');
    const file = path.resolve('.tmp/native-login-' + name + '-' + width + '.png');
    await promisify(execFile)('python', ['tests/browser/capture.py', 'ws://127.0.0.1:' + debugPort + '/devtools/page/' + targetInfo.targetId, file, String(width), '844'], { windowsHide: true });
    await session.detach(); screenshots.push(file);
  }
  const alice = await browser.newContext(), bob = await browser.newContext();
  const unexpectedDestinations = [];
  for (const context of [alice, bob]) await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    unexpectedDestinations.push(route.request().url()); return route.abort();
  });
  const a = await alice.newPage(), b = await bob.newPage();
  for (const page of [a, b]) page.on('pageerror', error => errors.push(String(error)));
  const first = await nativeCli('Alice laptop');
  await startHost();
  await a.goto(first.review.url); await a.locator('#show-register').click();
  for (const width of [1280, 390]) await capture(a, 'signup', width);
  async function register(page, username) {
    await page.locator('#email').fill(username + '@qq.com'); await page.locator('#password').fill(password);
    await page.locator('#submit-account').click(); await page.locator('#continue-account').waitFor();
    assert.match(await page.locator('#new-recovery-code').innerText(), /^[A-Za-z0-9_-]{43}$/u);
    await page.locator('#continue-account').click(); await page.locator('#logout').waitFor();
  }
  await register(a, 'alice');
  await a.locator('#device-registration-title').waitFor();
  assert.equal(await a.locator('#empty').isVisible(), true);
  const registrationCommands = await a.locator('#device-registration-commands').textContent();
  assert.equal(registrationCommands.split('\n').filter(line => line && !line.startsWith('#')).join('\n'), [
    'agentbot init --skip-feishu', 'agentbot login --server "' + origin + '"',
    'agentbot server start', 'agentbot device status', 'agentbot server status',
  ].join('\n'));
  assert(!registrationCommands.includes(new URL(first.review.url).search));
  await a.locator('#pairing-details').getByText('alice', { exact: true }).waitFor();
  for (const width of [1280, 390]) await capture(a, 'authorize', width);
  const aSession = await (await alice.request.get(origin + '/auth/session')).json();
  await a.locator('#approve-remote').click(); await a.locator('#notice').getByText('已授权。', { exact: false }).waitFor();
  assert.equal(new URL(a.url()).origin, origin);
  for (const width of [1280, 390]) await capture(a, 'authorized', width);
  const firstDisplay = await first.completion;
  const firstDevice = (await first.credentials.load()).credential;
  assert.match(firstDisplay.deviceId, /^D\d{8}$/u);
  assert.equal(firstDisplay.deviceId, cloud.store.device(firstDevice.deviceId).deviceNumber);
  assert.equal(firstDisplay.accountId, cloud.store.device(firstDevice.deviceId).userNumber);
  await checkOnline(firstDevice.deviceId);
  assert.equal(firstDevice.accountId, aSession.accountId);
  assert.equal((await first.credentials.load()).credential.accountId, aSession.accountId);
  await a.locator('#devices .device.online').getByText('Alice laptop', { exact: true }).waitFor({ timeout: 4000 });
  for (const width of [1280, 390]) await capture(a, 'devices', width);
  await alice.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  for (const width of [1280, 390]) {
    await a.setViewportSize({ width, height: 844 });
    await a.locator('#device-registration-title').evaluate(element => element.scrollIntoView({ block: 'start' }));
    await a.locator('#copy-device-commands').click();
    await a.locator('#copy-device-commands-status').getByText('命令已复制', { exact: true }).waitFor();
    assert.equal((await a.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/gu, '\n'), registrationCommands);
    await capture(a, 'registration', width);
    await a.locator('.registration-agent summary').click();
    await a.locator('#copy-device-prompt').click();
    await a.locator('#copy-device-prompt-status').getByText('Prompt已复制', { exact: true }).waitFor();
    const prompt = await a.evaluate(() => navigator.clipboard.readText());
    assert.equal(prompt.replace(/\r\n/gu, '\n'), await a.locator('#device-registration-prompt').textContent());
    assert(prompt.includes('agentbot login --server "' + origin + '"'));
    assert(prompt.includes('valid 为 true'));
    assert(prompt.includes('在其他设备上授权'));
    assert(prompt.includes('无需重启'));
    assert(!prompt.includes(new URL(first.review.url).search));
    await a.locator('.registration-agent summary').evaluate(element => element.scrollIntoView({ block: 'start' }));
    await capture(a, 'registration-prompt', width);
    await a.locator('.registration-agent summary').click();
  }
  await a.emulateMedia({ colorScheme: 'dark' });
  await a.locator('#device-registration-title').evaluate(element => element.scrollIntoView({ block: 'start' })); await capture(a, 'registration-dark', 390);
  await a.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(new DOMException('Not allowed', 'NotAllowedError')); });
  await a.locator('#copy-device-commands').click();
  await a.locator('#copy-device-commands-status').getByText('请复制已选中的命令', { exact: true }).waitFor();
  assert.equal(await a.evaluate(() => getSelection().toString()), registrationCommands);
  await a.emulateMedia({ colorScheme: 'light' });

  await b.goto(origin); await b.locator('#show-register').click(); await register(b, 'bob');
  const second = await native('Bob desktop'); await b.goto(second.review.url);
  await b.locator('#pairing-details').getByText('bob', { exact: true }).waitFor();
  await b.locator('#approve-remote').click();
  const secondDevice = await second.completion;
  assert.notEqual(firstDevice.accountId, secondDevice.accountId);
  assert.equal(cloud.store.devices(firstDevice.accountId).length, 1); assert.equal(cloud.store.devices(secondDevice.accountId).length, 1);
  await b.goto(origin); await b.getByText('Bob desktop', { exact: true }).waitFor();
  assert.equal(await b.getByText('Alice laptop', { exact: true }).count(), 0);

  await a.locator('#logout').click(); await a.locator('#submit-account').waitFor();
  const cancelled = await native('Rejected account'); await a.goto(cancelled.review.url);
  await a.locator('#email').fill('alice@qq.com'); await a.locator('#password').fill(password); await a.locator('#submit-account').click();
  await a.locator('#pairing-details').getByText('alice', { exact: true }).waitFor();
  await a.locator('#switch-account').click(); await a.locator('#submit-account').waitFor();
  await a.locator('#email').fill('bob@qq.com'); await a.locator('#password').fill(password); await a.locator('#submit-account').click();
  await a.locator('#pairing-details').getByText('bob', { exact: true }).waitFor();
  await a.locator('#deny-login').click();
  await assert.rejects(cancelled.completion, /declined/u);
  assert.equal(await cancelled.credentials.exists(), false); assert.equal(cloud.store.devices(secondDevice.accountId).length, 1);
  const locallyCancelled = await native('Cancelled in terminal');
  locallyCancelled.cancel(); await assert.rejects(locallyCancelled.completion, /abort|cancelled/u);
  assert.equal(await locallyCancelled.credentials.exists(), false);
  assert.equal(cloud.store.devices(secondDevice.accountId).length, 1);
  await first.logout(); assert.equal(await first.credentials.exists(), false); assert(cloud.store.device(firstDevice.deviceId).revokedAt);
  assert(!cloud.relay.online(firstDevice.deviceId));
  await checkHost();
  const callbackContext = await browser.newContext(), c = await callbackContext.newPage();
  c.on('pageerror', error => errors.push(String(error)));
  const callbackLogin = await nativeCli('Callback laptop', true);
  await c.goto(callbackLogin.review.url);
  await c.locator('#email').fill('bob@qq.com'); await c.locator('#password').fill(password); await c.locator('#submit-account').click();
  await c.locator('#approve').click(); await c.getByRole('heading', { name: '确认本机登录账号' }).waitFor();
  assert.equal(new URL(c.url()).hostname, '127.0.0.1');
  assert.equal(cloud.store.devices(secondDevice.accountId).length, 1);
  for (const width of [1280, 390]) await capture(c, 'confirm', width);
  await c.getByRole('button', { name: '确认并完成登录' }).click();
  await c.getByRole('link', { name: '返回我的设备' }).click();
  const callbackDisplay = await callbackLogin.completion;
  const callbackDevice = (await callbackLogin.credentials.load()).credential;
  assert.equal(callbackDisplay.deviceId, cloud.store.device(callbackDevice.deviceId).deviceNumber);
  assert.equal(callbackDisplay.accountId, cloud.store.device(callbackDevice.deviceId).userNumber);
  await checkOnline(callbackDevice.deviceId);
  await c.locator('#devices .device.online').getByText('Callback laptop', { exact: true }).waitFor({ timeout: 4000 });
  assert.equal(callbackDevice.accountId, secondDevice.accountId); assert.equal(cloud.store.devices(secondDevice.accountId).length, 2);
  await callbackLogin.logout(); assert.equal(await callbackLogin.credentials.exists(), false);
  assert(!cloud.relay.online(callbackDevice.deviceId));
  await checkHost();
  const callbackCancelled = await native('Callback cancelled'); await c.goto(callbackCancelled.review.url);
  await c.locator('#approve').click(); await c.getByRole('button', { name: '取消', exact: true }).click();
  await assert.rejects(callbackCancelled.completion, /cancelled locally/u);
  assert.equal(await callbackCancelled.credentials.exists(), false); assert.equal(cloud.store.devices(secondDevice.accountId).length, 2);
  assert.deepEqual(errors, []);
  assert.deepEqual(unexpectedDestinations, []);
  console.log(JSON.stringify({ cliLogin: true, cliLogout: true, signup: true, signedOutLoginResumes: true, signedInConsent: true, cloudOnlyBrowser: true,
    accountSwitch: true, deniedLoginCreatesNoDevice: true, cliCancellation: true, defaultCallback: true, callbackCancellation: true, isolatedAccounts: 2,
    registrationGuide: true, commandAndPromptClipboard: true, deniedClipboardFallback: true, screenshots }));
} finally {
  for (const abort of controllers) abort.abort();
  if (host?.exitCode === null) {
    const exited = once(host, 'exit');
    await sendControlRequest(endpoint, { action: 'server_stop' });
    await exited;
  }
  await Promise.allSettled(pending); await browser?.close(); await cloud.close();
  assert(root.startsWith(path.resolve('.tmp') + path.sep)); fs.rmSync(root, { recursive: true, force: true });
}
