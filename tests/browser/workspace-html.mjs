import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { LocalFileViewerServer } from '../../src/local-files/LocalFileViewerServer.ts';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-html-')));
const project = path.join(root, 'project'), pages = path.join(project, 'pages');
const viewer = new LocalFileViewerServer({ host: '127.0.0.1', port: 0, stateDirectory: path.join(root, 'state') });
const requests = [], errors = [];
const external = http.createServer((req, res) => { requests.push(req.url); res.end(); });
let browser;
try {
  await new Promise(resolve => external.listen(0, '127.0.0.1', resolve));
  const remote = 'http://127.0.0.1:' + external.address().port;
  fs.mkdirSync(pages, { recursive: true });
  const svg = size => '<svg xmlns="http://www.w3.org/2000/svg" width="' + size + '" height="40"/>';
  fs.writeFileSync(path.join(project, 'one.svg'), svg(81));
  fs.writeFileSync(path.join(pages, 'two.svg'), svg(82));
  fs.writeFileSync(path.join(project, 'colors.css'), 'h1{color:rgb(201,0,72)}');
  fs.writeFileSync(path.join(pages, 'style.css'), '@import "../colors.css"; body{background-image:url(../one.svg)}');
  fs.writeFileSync(path.join(project, 'value.mjs'), 'export default 234;');
  fs.writeFileSync(path.join(pages, 'main.js'), 'import v from "../value.mjs"; document.body.dataset.result = v;');
  fs.writeFileSync(path.join(pages, 'index.html'), `<!doctype html>
    <link rel="stylesheet" href="style.css"><h1>Preview</h1><img id="local" src="../one.svg">
    <script type="module" src="main.js"></script>
    <a id="full"><img id="photo" onerror="document.body.dataset.error='yes'"></a>
    <button onclick="full.href='two.svg'; photo.src=full.href">Change image</button>
    <img src="${remote}/img.png"><link rel="stylesheet" href="${remote}/style.css">
    <script src="${remote}/script.js"></script><iframe src="${remote}/frame"></iframe>
    <script>fetch('${remote}/fetch').catch(()=>document.body.dataset.blocked='yes')</script>`);
  await viewer.start();
  const url = new URL(viewer.createWorkspaceUrl(project));
  url.searchParams.set('entry', 'pages/index.html');
  browser = await chromium.launch({ executablePath: process.env.AGENTBOT_TEST_BROWSER ||
    (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : undefined), headless: true });
  const page = await browser.newPage();
  page.on('pageerror', error => errors.push(error.message));
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(url.href);
    const frame = page.frameLocator('iframe.html-preview');
    await frame.locator('body[data-result="234"][data-blocked="yes"]').waitFor();
    await frame.locator('button').click();
    await frame.locator('#photo[src^="data:image/"]').waitFor();
    const result = await frame.locator('h1').evaluate(async el => {
      const denied = fn => { try { fn(); return false; } catch (e) { return e.name === 'SecurityError'; } };
      await Promise.all([local.decode(), photo.decode()]);
      return [local.naturalWidth, photo.naturalWidth, !!document.body.dataset.error, getComputedStyle(el).color,
        getComputedStyle(document.body).backgroundImage.startsWith('url("data:image/'), window.origin,
        denied(() => parent.document), denied(() => localStorage.getItem('key'))];
    });
    assert.deepEqual(result, [81, 82, false, 'rgb(201, 0, 72)', true, 'null', true, true]);
    assert.deepEqual(errors, []);
    assert.deepEqual(requests, []);
  }
} finally {
  await browser?.close();
  await viewer.close();
  external.close();
  fs.rmSync(root, { recursive: true, force: true });
}
