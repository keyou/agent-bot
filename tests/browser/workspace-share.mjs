import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { pathToFileURL } from 'node:url';
import pino from 'pino';
import { calculateJwkThumbprint, importJWK } from 'jose';
import { chromium } from 'playwright-core';
import { CloudServer } from '../../src/cloud/CloudServer.ts';
import { LocalFileViewerServer } from '../../src/local-files/LocalFileViewerServer.ts';
import { WorkspaceSessions } from '../../src/local-files/WorkspaceSessions.ts';
import { StateStore } from '../../src/state/StateStore.ts';
import { createTurnViewState } from '../../src/presentation/TurnStateReducer.ts';
import { DeviceClient } from '../../src/connection/DeviceClient.ts';
import { deviceChallenge } from '../../src/connection/DeviceStatus.ts';
import { DeviceCredentialStore, generateDeviceKey } from '../../src/connection/DeviceCredentialStore.ts';
import { isBrowserPortAllowed } from '../../src/utils/browserPort.ts';

const port = async () => {
  const server = net.createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const value = server.address().port; await new Promise(resolve => server.close(resolve));
  return isBrowserPortAllowed(value) ? value : port();
};
fs.mkdirSync('.tmp', {recursive:true});
const root = fs.mkdtempSync(path.resolve('.tmp/workspace-share-'));
const cwd = path.join(root,'project'), codeFile = path.join(cwd,'src','code.ts');
const outsideFile = path.join(root,'outside','report.txt'), specialFile = path.join(cwd,'docs','说明 # %.txt');
for (const file of [codeFile,outsideFile,specialFile]) {
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,Array.from({length:6},(_,index) => 'linked file line '+(index+1)).join('\n'));
}
const fileLinks = [
  {label:'相对路径',target:'src/code.ts:2',file:codeFile,line:2},
  {label:'绝对路径',target:pathToFileURL(codeFile).pathname+':3',file:codeFile,line:3},
  {label:'文件 URI',target:pathToFileURL(codeFile).href+'#L4',file:codeFile,line:4},
  {label:'项目外文件',target:'../outside/report.txt#L2',file:outsideFile,line:2},
  {label:'中文空格与特殊字符',target:'docs/'+encodeURIComponent(path.basename(specialFile))+'#L2',file:specialFile,line:2},
  ...(process.platform === 'win32' ? [{label:'Windows 反斜线',target:codeFile.replaceAll('\\','\\\\')+':5',file:codeFile,line:5}] : []),
];
const store = new StateStore(path.join(root, 'local.sqlite'));
const task = 'share-task', turnId = 'share-earlier', profile = store.identity.profile.id;
store.createSession({localSessionId:task,contextKey:'workspace:'+task,agentName:'test',cwd,status:'ready'});
store.updateRuntimeSession(task,{runtimeKind:'codex',remoteSessionId:'share-thread',title:'分享链接验证',lastTurnId:'share-latest',lastTurnStatus:'completed'});
for (const id of [turnId,'share-latest']) {
  const turn = createTurnViewState(task,id,Date.now(),undefined,undefined,cwd,'Prompt for '+id);
  turn.status = 'completed'; turn.finalResponse = 'Answer for '+id;
  store.saveTurnSnapshot(id,task,turn,'workspace:'+task);
}
const localPort = await port();
const viewer = new LocalFileViewerServer({host:'127.0.0.1',port:localPort,stateDirectory:path.join(root,'viewer'),
  publicBaseUrl:'http://127.0.0.1:'+localPort+'/host',getTurnSnapshot:id=>store.getTurnSnapshot(id)});
const service = new WorkspaceSessions(viewer,{store,owner:()=>profile,canSubmit:()=>true,logger:pino({level:'silent'}),
  controller:{controlWorkspaceFeishuContext:()=>undefined,controlWorkspaceChatOccupied:async()=>false,
    controlWorkspaceAgents:()=>({agents:[{name:'test',title:'Test'}],defaultAgent:'test'}),controlWorkspaceQuota:async()=>({buckets:[]}),
    controlTaskSettings:async()=>({session:store.getSession(task),models:[],providers:[],reasoningOptions:[],permissionModes:[]})},
  pet:{request:async()=>({}),chatStarted(){},close(){}}});
let cloud, device, browser, context;
const errors = [], results = [];
try {
  await viewer.start(); const base = service.start(); viewer.enableWorkspaceApp(base);
  const cloudPort = await port(), origin = 'http://127.0.0.1:'+cloudPort;
  cloud = new CloudServer({origin,host:'127.0.0.1',port:cloudPort,development:true,sqlitePath:path.join(root,'cloud.sqlite'),accounts:{enabled:true,registration:'open'}});
  await cloud.start();
  const frontendOrigin = process.env.AGENTBOT_TEST_FRONTEND_ORIGIN;
  const httpsOrigin = frontendOrigin || 'https://workspace.agentbot.test';
  for (const id of [turnId,'share-latest']) {
    const turn = store.getTurnSnapshot(id);
    turn.finalResponse += '\n\n[工作台入口]('+origin+'/workspace) · [HTTPS 工作台入口]('+httpsOrigin+'/workspace)';
    turn.finalResponse += '\n\n'+fileLinks.map(link => '['+link.label+'](<'+link.target+'>)').join(' · ');
    store.saveTurnSnapshot(id,task,turn,'workspace:'+task);
  }
  const account = cloud.store.account('https://issuer.test','owner','Share test');
  const keys = generateDeviceKey(), key = await importJWK(keys.privateKey,'ES256',{extractable:true}), thumbprint = await calculateJwkThumbprint(keys.publicKey);
  const pending = cloud.store.createPairing({publicKey:JSON.stringify(keys.publicKey),thumbprint,profileId:profile,name:'Share fixture'});
  cloud.store.approvePairing(pending.userCode,account.id,thumbprint); const enrolled = cloud.store.consumePairing(pending.deviceCode);
  const credentials = new DeviceCredentialStore(path.join(root,'device.json'));
  const { server: identity } = await deviceChallenge(origin, keys.publicKey, AbortSignal.timeout(5000), undefined, true);
  await credentials.save({ origin, server: identity, deviceId:enrolled.id,accountId:account.id,profileId:profile,name:enrolled.name,publicKey:keys.publicKey},key,true);
  let online; const connected = new Promise(resolve => {online=resolve;});
  device = new DeviceClient({credentials,profileId:profile,target:new URL('http://127.0.0.1:'+localPort),basePath:'/host',
    registry:viewer.remoteRequests,development:true,onStatus:status=>{if(status==='online')online();}});
  await device.start(); await connected;
  browser = await chromium.launch({executablePath:process.env.AGENTBOT_TEST_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true,args:['--no-proxy-server','--disable-background-networking']});
  context = await browser.newContext();
  const session = cloud.store.createSession(account.id);
  await context.addCookies([origin,httpsOrigin].map(url => ({name:'agentbot-dev-session',value:session.token,url,httpOnly:true,sameSite:'Lax'})));
  // Model a default HTTPS origin while the real fixture Cloud/Device bridge uses loopback HTTP.
  await context.route(httpsOrigin+'/**',async route => {
    const request = route.request(), url = new URL(request.url()), headers = {...await request.allHeaders(),host:new URL(origin).host};
    const asset = /\/assets\/[\w.-]+$/u.exec(url.pathname);
    if (frontendOrigin && asset) {
      const response = await fetch(frontendOrigin+asset[0],{signal:AbortSignal.timeout(15000)});
      await route.fulfill({status:response.status,contentType:response.headers.get('content-type') || undefined,body:Buffer.from(await response.arrayBuffer())});
      return;
    }
    if (headers.origin === httpsOrigin) headers.origin = origin;
    if (headers.accept === 'text/event-stream') {
      // route.fetch buffers the entire body. Forward a real initial event and
      // close the upstream so repeated file navigation cannot leak open streams.
      const response = await fetch(origin+url.pathname+url.search,{headers,signal:AbortSignal.timeout(10000)});
      const reader = response.body.getReader(), {value} = await reader.read();
      await reader.cancel();
      await route.fulfill({status:response.status,contentType:response.headers.get('content-type') || undefined,body:Buffer.from(value || [])});
      return;
    }
    const response = await route.fetch({url:origin+url.pathname+url.search,headers});
    await route.fulfill({response});
  });
  const prefix = '/api/devices/'+enrolled.id+'/profiles/'+encodeURIComponent(profile);
  const expected = new URL(viewer.createTurnPreviewUrl(turnId));
  for (const [mode,url,expectedOrigin,expectedPath] of [
    ['local','http://127.0.0.1:'+localPort+base+'?task='+task+'&pane=chat',expected.origin,expected.pathname],
    ['cloud',origin+'/workspace?device='+enrolled.id+'&profile='+encodeURIComponent(profile)+'&task='+task+'&pane=chat',origin,prefix+expected.pathname.slice('/host'.length)],
    ['cloud-https',httpsOrigin+'/workspace?device='+enrolled.id+'&profile='+encodeURIComponent(profile)+'&task='+task+'&pane=chat',httpsOrigin,prefix+expected.pathname.slice('/host'.length)],
  ]) for (const width of [1280,390]) {
    const page = await context.newPage(); await page.setViewportSize({width,height:844});
    page.on('pageerror',error=>errors.push(String(error)));
    await page.goto(url);
    const share = page.locator('[data-turn='+turnId+'] [data-answer-action=share]');
    await share.waitFor();
    const href = new URL(await share.getAttribute('href'));
    assert.equal(href.origin,expectedOrigin,mode+' shares through the current access route');
    assert.equal(href.pathname,expectedPath);
    assert.equal(href.searchParams.get('turn'),turnId);
    if (mode !== 'local') {
      const link = page.locator('[data-turn='+turnId+']').getByRole('link',{name:mode === 'cloud-https' ? 'HTTPS 工作台入口' : '工作台入口',exact:true});
      const entry = new URL(await link.getAttribute('href'));
      assert.equal(entry.origin,expectedOrigin); assert.equal(entry.pathname,'/workspace');
      assert.equal(entry.searchParams.get('device'),enrolled.id); assert.equal(entry.searchParams.get('profile'),profile);
    }
    const opened = context.waitForEvent('page'); await share.click();
    const preview = await opened; preview.on('pageerror',error=>errors.push(String(error)));
    await preview.getByText('Answer for '+turnId,{exact:true}).waitFor();
    assert.equal(new URL(preview.url()).href,href.href);
    assert.equal(await preview.locator('body').getAttribute('data-turn-id'),turnId);
    assert.equal(await preview.evaluate(()=>window.opener===null),true);
    await preview.close();
    for (const item of fileLinks) {
      await page.goto(url);
      const link = page.locator('[data-turn='+turnId+']').getByRole('link',{name:item.label,exact:true});
      await link.waitFor();
      const value = await link.getAttribute('href');
      const destination = new URL(value,page.url());
      assert.notEqual(destination.pathname,new URL(page.url()).pathname,'File links need a standalone destination: '+item.label);
      assert.equal(destination.origin,expectedOrigin);
      assert.equal(destination.hash,'#L'+item.line);
      const expectedPreview = new URL(viewer.createFileUrl(item.file));
      assert.equal(destination.pathname,mode === 'local' ? expectedPreview.pathname : prefix+expectedPreview.pathname.slice('/host'.length));
      assert.equal(path.resolve(destination.searchParams.get('path')),item.file);
      let filePage;
      // Chromium's native modified-click navigation bypasses Playwright routing.
      // Exercise it on real loopback servers; copy URLs for the routed HTTPS origin.
      if (mode !== 'cloud-https' && (item === fileLinks[0] || item === fileLinks[1])) {
        const opened = context.waitForEvent('page');
        await link.click(item === fileLinks[0] ? {modifiers:[process.platform === 'darwin' ? 'Meta' : 'Control']} : {button:'middle'});
        filePage = await opened;
      } else {
        filePage = await context.newPage(); await filePage.goto(destination.href);
      }
      filePage.on('pageerror',error=>errors.push(String(error)));
      try {
        await filePage.locator('#L'+item.line+' .line-text').filter({hasText:'linked file line '+item.line}).waitFor();
      } catch (error) {
        console.error(JSON.stringify({mode,width,file:item.label,path:new URL(filePage.url()).pathname,
          body:(await filePage.locator('body').innerText()).slice(0,1600),errors}));
        throw error;
      }
      assert.equal(new URL(filePage.url()).hash,'#L'+item.line);
      await filePage.close();
      await link.click();
      await page.locator('.content-body #L'+item.line+' .line-text').filter({hasText:'linked file line '+item.line}).waitFor();
      await page.waitForFunction(line => history.state?.route.tab?.hash === '#L'+line,item.line);
    }
    results.push({mode,width,correctTurn:true,correctRoute:true,fileLinks:fileLinks.length,inlineAndStandaloneFiles:true});
    console.log(JSON.stringify(results.at(-1)));
    await page.close();
  }
  assert.deepEqual(errors,[]); console.log(JSON.stringify({passed:true,frontendOrigin,results}));
} finally {await context?.unrouteAll({behavior:'ignoreErrors'});await browser?.close();await device?.close();await cloud?.close();await viewer.close();store.close();}
