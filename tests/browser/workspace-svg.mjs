import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { chromium } from 'playwright-core';
import { LocalFileViewerServer } from '../../src/local-files/LocalFileViewerServer.ts';

fs.mkdirSync('.tmp', { recursive: true });
const root = fs.mkdtempSync(path.resolve('.tmp/workspace-svg-'));
const project = path.join(root, 'project'); fs.mkdirSync(project);
const artwork = fs.readFileSync('assets/kaka.svg', 'utf8');
const file = path.join(project, 'kaka.svg'); fs.writeFileSync(file, artwork);
const hostile = '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80" onload="fetch(`/svg-executed`)"><script>window.svgExecuted=true;fetch(`/svg-executed`)</script><rect width="80" height="80" fill="cyan"/></svg>';
fs.writeFileSync(path.join(project, 'hostile.SVG'), hostile);
fs.writeFileSync(path.join(project, 'utf16.svg'), '\ufeff<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><text y="40">中文</text></svg>', 'utf16le');
const viewer = new LocalFileViewerServer({ host: '127.0.0.1', port: 0, stateDirectory: path.join(root, 'state') });
const portServer = net.createServer(); await new Promise(resolve => portServer.listen(0, '127.0.0.1', resolve));
const debugPort = portServer.address().port; await new Promise(resolve => portServer.close(resolve));
const report = [], errors = [], requests = []; let browser;
try {
  await viewer.start();
  browser = await chromium.launch({ executablePath: process.env.AGENTBOT_TEST_BROWSER || (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : undefined),
    headless: true, args: ['--no-proxy-server', '--disable-background-networking', '--remote-debugging-port=' + debugPort] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on('pageerror', error => errors.push(String(error)));
  page.on('request', request => requests.push(request.url()));
  const capture = async name => {
    if (process.env.AGENTBOT_TEST_CAPTURE !== '1') return;
    const cdp = await page.context().newCDPSession(page), { targetInfo } = await cdp.send('Target.getTargetInfo');
    const size = page.viewportSize();
    await promisify(execFile)('python', ['tests/browser/capture.py', 'ws://127.0.0.1:' + debugPort + '/devtools/page/' + targetInfo.targetId,
      path.join(root, name + '.png'), String(size.width), String(size.height)], { windowsHide: true });
    await cdp.detach();
  };
  const sidebar = entry => { const url = new URL(viewer.createWorkspaceUrl(project)); url.searchParams.set('entry', entry); return url.href; };
  for (const width of [1280, 390]) {
    fs.writeFileSync(file, artwork);
    await page.setViewportSize({ width, height: 844 });
    await page.goto(sidebar('kaka.svg'));
    const image = page.locator('.workspace-media img');
    await image.waitFor({ state: 'visible' });
    assert.equal(await image.evaluate(async image => { await image.decode(); return image.naturalWidth; }), 200);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await capture('sidebar-' + width);
    await page.locator('.toggle-file-preview').click();
    await page.locator('pre.code:not(.workspace-code-gutter)').waitFor({ state: 'visible' });
    assert((await page.locator('pre.code:not(.workspace-code-gutter)').innerText()).includes('kaka-head'));
    assert.equal(await page.locator('.workspace-media img:visible').count(), 0);
    await capture('source-' + width);
    await page.locator('.toggle-file-preview').click();
    await image.waitFor({ state: 'visible' });
    const before = await image.getAttribute('src');
    fs.writeFileSync(file, artwork.replace('width="200" height="200"', 'width="240" height="240"'));
    await page.locator('.refresh-address').click();
    await page.waitForFunction(before => { const image = document.querySelector('.workspace-media img'); return image?.complete && image.naturalWidth === 240 && image.getAttribute('src') !== before; }, before);
    report.push({ mode: 'sidebar', width, image: true, source: true, refresh: true });
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(viewer.createFileUrl(file));
  const rendered = page.locator('[data-view-panel="rendered"] img');
  await rendered.waitFor({ state: 'visible' }); await rendered.evaluate(image => image.decode());
  await page.getByRole('tab', { name: '代码', exact: true }).click();
  await rendered.waitFor({ state: 'hidden' });
  assert((await page.locator('[data-view-panel="code"]').innerText()).includes('kaka-head'));
  await page.getByRole('tab', { name: '预览', exact: true }).click();
  await rendered.waitFor({ state: 'visible' });
  await capture('standalone');
  for (const entry of ['hostile.SVG', 'utf16.svg']) {
    await page.goto(sidebar(entry));
    const image = page.locator('.workspace-media img'); await image.waitFor({ state: 'visible' });
    assert.equal(await image.evaluate(async image => { await image.decode(); return image.naturalWidth; }), 80);
    const raw = await image.evaluate(image => image.src);
    const response = await page.context().request.get(raw);
    assert(response.headers()['content-security-policy'].includes('sandbox;'));
    if (entry === 'hostile.SVG') {
      await page.goto(raw);
      assert.equal(await page.evaluate(() => window.svgExecuted), undefined);
    }
    report.push({ entry, image: true, sandboxed: true });
  }
  assert.equal(requests.some(url => url.endsWith('/svg-executed')), false);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ passed: true, report, artifacts: root }, null, 2));
} finally {
  await browser?.close(); await viewer.close();
  fs.writeFileSync(path.join(root, 'report.json'), JSON.stringify({ report, errors }, null, 2));
}
