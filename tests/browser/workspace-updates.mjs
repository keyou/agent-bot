import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import pino from 'pino';
import YAML from 'yaml';
import { chromium } from 'playwright-core';
import { SettingsStore } from '../../src/config/SettingsStore.ts';
import { appConfigSchema } from '../../src/config/schema.ts';
import { DailyUpdateMonitor } from '../../src/updates/DailyUpdateMonitor.ts';
import { LocalFileViewerServer } from '../../src/local-files/LocalFileViewerServer.ts';
import { WorkspaceSessions } from '../../src/local-files/WorkspaceSessions.ts';
import { StateStore } from '../../src/state/StateStore.ts';

fs.mkdirSync('.tmp',{recursive:true});
const root = fs.mkdtempSync(path.resolve('.tmp/workspace-updates-'));
const store = new StateStore(path.join(root,'test.sqlite'));
const viewer = new LocalFileViewerServer({host:'127.0.0.1',port:0,stateDirectory:root});
const logger = pino({level:'silent'});
const configFile = path.join(root,'config.yaml');
const config = {agents:{test:{title:'Test',command:'test'}}};
fs.writeFileSync(configFile,YAML.stringify(config));
const settings = new SettingsStore(configFile,appConfigSchema.parse(config));
const prefs = {enabled:false,alpha:false};
const installed = [], errors = [];
let browser, service;
const updates = new DailyUpdateMonitor({
  store,logger,currentVersion:'1.0.0',userOpenId:()=>undefined,
  preferences:()=>prefs,configure:(key,value)=>{prefs[key]=value;},
  readLatest:async alpha=>alpha?'1.1.0-alpha.1':'1.0.1',
  readNotes:async()=>({notes:'- 工作台可独立更新。',englishNotes:'- Update directly from Workspace.'}),
  checkSupport:async()=>{},applyUpdate:async version=>{installed.push(version);},
  pendingVersion:()=>undefined,hasPendingUpdate:()=>false,onChange:()=>service?.publishUpdate(),
});
try {
  const local = await viewer.start();
  service = new WorkspaceSessions(viewer,{store,updates,logger,settings,profilePath:root,owner:()=>store.identity.profile.id,canSubmit:()=>true,
    controller:{controlWorkspaceAgents:()=>({agents:[{name:'test',title:'Test'}],defaultAgent:'test'}),
      controlWorkspaceDraftSettings:async()=>({model:'test',models:[],providers:[]}),controlWorkspaceQuota:async()=>({buckets:[]})},
    pet:{request:async()=>({}),chatStarted(){},close(){}},inboundImageDirectory:root});
  viewer.enableWorkspaceApp(service.start());
  await updates.start();
  browser = await chromium.launch({executablePath:process.env.AGENTBOT_TEST_BROWSER || (process.platform==='win32'?'C:/Program Files/Google/Chrome/Application/chrome.exe':undefined),headless:true});
  const page = await browser.newPage();
  const cdp = await page.context().newCDPSession(page);
  page.setDefaultTimeout(7000);
  page.on('pageerror',err=>errors.push(err.message));
  await page.goto('http://127.0.0.1:'+local.port+'/workspace');
  const avatar = page.locator('.workspace-account-toggle'), menu = page.locator('.workspace-account-menu');
  const dialog = page.locator('.workspace-preferences');
  const row = menu.locator('.workspace-update-menu');
  const detail = dialog.locator('#pref-page-updates');
  const button = name => dialog.getByRole('button',{name,exact:true});
  await avatar.click();
  await menu.getByText('工作台设置').click();
  await dialog.getByLabel('外观',{exact:true}).selectOption('dark');
  const font = dialog.getByLabel('文件预览字号');
  await font.fill('17');
  await font.press('Tab');
  await page.waitForFunction(()=>!document.querySelector('agentbot-workspace').displayWrite);
  assert.deepEqual(YAML.parse(fs.readFileSync(configFile,'utf8')).workspace,{theme:'dark',previewFontSize:17});
  await button('关闭').click();
  const other = await browser.newPage();
  await other.goto(page.url());
  await other.waitForFunction(()=>document.documentElement.dataset.workspaceTheme==='dark' &&
    document.querySelector('agentbot-workspace').previewFontSize===17);
  await other.locator('.toggle-theme:visible').first().click();
  await page.waitForFunction(()=>document.documentElement.dataset.workspaceTheme==='light');
  await other.close();
  fs.writeFileSync(configFile,YAML.stringify({...config,workspace:{theme:'dark',previewFontSize:14}}));
  await page.reload();
  await page.waitForFunction(()=>document.documentElement.dataset.workspaceTheme==='dark' &&
    document.querySelector('agentbot-workspace').previewFontSize===14);
  for (const width of [1280,760,390,320]) {
    await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:740,deviceScaleFactor:1,mobile:false});
    await avatar.click();
    await menu.getByText('工作台设置').click();
    await dialog.getByRole(width<=640?'button':'tab',{name:'软件更新'}).click();
    await detail.waitFor({state:'visible'});
    assert.equal(await dialog.locator('details').count(),0);
    assert(await detail.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth));
    assert.equal(await detail.getByRole('switch').count(),2);
    if (width<=640) {
      await button('返回设置').click();
      await button('显示').click();
      await dialog.getByLabel('外观',{exact:true}).waitFor();
    }
    await button('关闭').click();
  }
  await avatar.click();
  await row.getByText('检查更新').click();
  await row.getByText('立即更新').waitFor();
  assert.equal(await avatar.getAttribute('data-update'),'available');
  await row.click();
  await detail.getByText('工作台可独立更新。').waitFor();
  await detail.getByRole('switch',{name:'包含 Alpha 版'}).click();
  await button('检查更新').click();
  await detail.getByText(/1\.1\.0-alpha/).waitFor();
  assert.deepEqual(installed,[]);
  const primary = button('立即更新');
  const color = await primary.evaluate(el=>getComputedStyle(el).backgroundColor);
  await primary.hover();
  assert.equal(await primary.evaluate(el=>getComputedStyle(el).backgroundColor),color);
  await button('立即更新').click();
  await detail.getByText('等待安全重启',{exact:true}).waitFor();
  assert.deepEqual(installed,['1.1.0-alpha.1']);
  updates.installing('1.1.0-alpha.1','test');
  await detail.getByText('正在安装',{exact:true}).waitFor();
  updates.installFailed(new Error('安装失败：磁盘不足'));
  await detail.getByText('安装失败：磁盘不足').waitFor();
  assert.deepEqual(errors,[]);
  console.log('Workspace updates passed: 1280, 760, 390, 320; check, opt-in Alpha, prepare, wait, install, failure');
} finally {
  await browser?.close();
  await updates.stop();
  await viewer.close();
  store.close();
  fs.rmSync(root,{recursive:true,force:true});
}
