import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { createServer } from 'node:http';
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import pino from 'pino';
import { chromium } from 'playwright-core';
import { StateStore } from '../../src/state/StateStore.ts';
import { LocalFileViewerServer } from '../../src/local-files/LocalFileViewerServer.ts';
import { WorkspaceSessions } from '../../src/local-files/WorkspaceSessions.ts';
import { createTurnViewState } from '../../src/presentation/TurnStateReducer.ts';
import { TerminalServer } from '../../src/terminal/TerminalServer.ts';
import { CloudServer } from '../../src/cloud/CloudServer.ts';
import { DeviceClient } from '../../src/connection/DeviceClient.ts';
import { DeviceCredentialStore } from '../../src/connection/DeviceCredentialStore.ts';
import { enrollDevice } from '../../src/connection/DeviceEnrollment.ts';
import { inspectDeviceRegistration } from '../../src/connection/DeviceStatus.ts';
import { mockIdentityProvider } from '../cloud/MockIdentityProvider.ts';
import { isBrowserPortAllowed } from '../../src/utils/browserPort.ts';
fs.mkdirSync('.tmp', {recursive:true});
const root = fs.mkdtempSync(path.resolve('.tmp/product-browser-'));
const cwd = path.join(root,'project'); fs.mkdirSync(cwd);
fs.writeFileSync(path.join(cwd,'README.md'),'# 浏览器渲染验证\n\n**Markdown** 与 [源文件](example.ts)。\n\n|项目|状态|\n|---|---|\n|本机|正常|\n');
fs.writeFileSync(path.join(cwd,'example.ts'),'export const message = "browser rendering";\n');
const logger = pino({level:'silent'}), store = new StateStore(path.join(root,'local.sqlite'));
const profile = store.identity.profile.id;
const task = 'browser-task', turnId = 'browser-turn';
store.createSession({localSessionId:task,contextKey:'workspace:'+task,agentName:'test-agent',cwd,status:'ready'});
store.updateRuntimeSession(task,{runtimeKind:'codex',remoteSessionId:'browser-thread',title:'架构改造验收',lastTurnId:turnId,lastTurnStatus:'completed'});
const turn = createTurnViewState(task,turnId,Date.now(),undefined,undefined,cwd,'检查任务、Markdown 和文件预览');
const images = path.join(root,'images');
fs.mkdirSync(images);
const attachment = path.join(images,'history.png');
fs.writeFileSync(attachment,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAPAAAAB4AQAAAADkzUKKAAAACXBIWXMAABYlAAAWJQFJUiTwAAAAGklEQVR4nO3BMQEAAADCoPVPbQsvoAAAAOBnDogAARwZszIAAAAASUVORK5CYII=','base64'));
turn.promptImagePaths=[attachment];
turn.status='completed'; turn.finalResponse='## 已完成\n\n**本机与云端使用同一套前端。**\n\n查看 [项目说明](README.md) 与 [源文件](example.ts#L1)。';
const chart = path.join(cwd,'chart.html');
fs.writeFileSync(chart,'<button id="chart">Run</button><script>document.querySelector("#chart").onclick=()=>{document.querySelector("#chart").textContent=window.openai.theme}</script>');
turn.finalResponse += '\n\n\uE200visualize\uE202'+JSON.stringify({path:chart,mode:'wide'})+'\uE201';
turn.reasoningItems=[{itemId:'reasoning-1',summary:['**执行方案**\n\n验证浏览器中的结构化内容渲染。'],content:[]}];
store.saveTurnSnapshot(turnId,task,turn,'workspace:'+task);
let terminal, device, browser, cloud, issuer, turnServer, cleanupDevice, enrollment, outsideServer;
const loginAbort = new AbortController();
const externalOrigin = process.env.AGENTBOT_TEST_CLOUD_ORIGIN;
const largeUpload = process.env.AGENTBOT_TEST_LARGE_UPLOAD === '1';
const reportPrefix = externalOrigin ? 'docker-' : '';
const createViewer=(port=0)=>new LocalFileViewerServer({host:process.env.AGENTBOT_TEST_LAN_ADDRESS ? '0.0.0.0' : '127.0.0.1',port,stateDirectory:path.join(root,'viewer'),
  directAccess:process.env.AGENTBOT_TEST_LAN_ADDRESS ? {allowFrom:['0.0.0.0/0']} : undefined,
  getTurnSnapshot:id=>store.getTurnSnapshot(id),createWorkspaceTerminalUrl:(directory,instance,request)=>terminal.createWorkspaceUrl(directory,instance,request)});
let viewer=createViewer();
const models=[{id:'test-model',isDefault:true,supportedReasoningEfforts:[{value:'high'}]}];
const submissions=[],terminalInput=[];
const controller={
  controlWorkspaceFeishuContext:()=>undefined,controlWorkspaceChatAccess:async()=>({occupied:false}),
  controlWorkspaceAgents:()=>({agents:[{name:'test-agent',title:'Test Agent'}],defaultAgent:'test-agent'}),
  controlWorkspaceDraftSettings:async()=>({model:'test-model',models,providers:[]}),
  controlTaskSettings:async id=>({session:store.getSession(id),models,reasoningOptions:[{value:'high'}],providers:[],permissionModes:[]}),
  controlWorkspaceQuota:async()=>({plan:'test',buckets:[]}),
  controlSendTaskPrompt:async(id,text,hooks)=>{submissions.push({id,text,files:hooks.files});hooks.onSubmitting();hooks.onPosted();return 'accepted';},
};
const createService=()=>new WorkspaceSessions(viewer,{store,controller,owner:()=>profile,canSubmit:()=>true,
  deviceConnection:{loginState:{signedIn:false,pending:false},wishes:async()=>({status:200,data:{hasUnread:false}})},
  pet:{request:async()=>({}),chatStarted(){},close(){}},inboundImageDirectory:images,logger});
let service=createService();
const unusedPort=async()=>{const s=net.createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const p=s.address().port;await new Promise(r=>s.close(r));return isBrowserPortAllowed(p)?p:unusedPort();};
const issues=[]; const outputs=[]; let revoking=false,restarting=false;
const record=issue=>issues.push({...issue,phase:revoking?'logout':restarting?'restart':'active'});
const observe=page=>{page.on('pageerror',error=>record({page:page.url(),error:String(error)}));
  page.on('console',message=>{if(message.type()==='error')record({page:page.url(),console:message.text(),location:message.location()});});
  page.on('response',response=>{if(response.status()>=400)record({url:response.url(),status:response.status()});});};
try {
  if (process.env.AGENTBOT_TEST_TURN_EXECUTABLE) {
    process.env.AGENTBOT_TEST_TURN_SECRET = randomBytes(32).toString('base64url');
    turnServer = spawn(process.env.AGENTBOT_TEST_TURN_EXECUTABLE, [], {windowsHide:true,stdio:['ignore','pipe','inherit']});
    process.env.AGENTBOT_TEST_TURN_URL = await new Promise((resolve,reject)=>{
      let output='';const timer=setTimeout(()=>reject(new Error('TURN fixture did not start')),10000);
      turnServer.once('error',error=>{clearTimeout(timer);reject(error);});
      turnServer.stdout.on('data',data=>{output+=data.toString();if(output.includes('\n')){clearTimeout(timer);resolve(output.trim().split('\n')[0]);}});
    });
  }
  const local=await viewer.start(), base=service.start(); viewer.enableWorkspaceApp(base);
  const startTerminal=async()=>{
  terminal=new TerminalServer({stateDirectory:path.join(root,'terminal'),ownerId:()=>profile,logger,
    workspaceAccess:(request,origin)=>service.terminalAccess(request,origin),
    spawn:async()=>{let data,exit;return {write:value=>{terminalInput.push(value);data?.(value);},resize(){},kill(){exit?.({exitCode:0});},
      onData:listener=>{data=listener;return {dispose(){}};},onExit:listener=>{exit=listener;return {dispose(){}};},commandState:()=>({status:'idle'})};}});
  await terminal.start(viewer);
  };
  await startTerminal();
  const debugPort=await unusedPort();
  browser=await chromium.launch({executablePath:process.env.AGENTBOT_TEST_BROWSER || (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : undefined),headless:true,
    args:['--disable-background-networking','--no-proxy-server','--remote-debugging-port='+debugPort]});
  const capture=async(page,name,width,height)=>{
    if (process.env.AGENTBOT_TEST_CAPTURE !== '1') return;
    const cdp=await page.context().newCDPSession(page), {targetInfo}=await cdp.send('Target.getTargetInfo');
    const file=path.resolve('.tmp/'+reportPrefix+'product-'+name+'.png');
    await promisify(execFile)('python',['tests/browser/capture.py','ws://127.0.0.1:'+debugPort+'/devtools/page/'+targetInfo.targetId,file,String(width),String(height)],{windowsHide:true});
    await cdp.detach(); outputs.push(file);
  };
  const inspect=async(page,mode,workspaceBase=base)=>{
    await page.bringToFront();
    await page.locator('.session-chat-body .session-message').first().waitFor({timeout:15000});
    assert.equal(await page.locator('input[type=password]').count(),0);
    assert((await page.locator('.session-chat-body').innerText()).includes('本机与云端使用同一套前端'));
    const widget=page.locator('iframe.workspace-visualization.wide');
    await widget.scrollIntoViewIfNeeded();
    const button=widget.contentFrame().locator('#chart');
    await button.click();
    assert.match(await button.textContent(),/^(light|dark)$/u);
    assert.equal(await button.evaluate(()=>{try{return !parent.document;}catch(error){return error.name==='SecurityError';}}),true);
    await page.locator('iframe.workspace-visualization[height]').waitFor();
    for(const [width,height] of [[1280,800],[390,844]]) {
      await page.setViewportSize({width,height}); await capture(page,mode+'-'+width,width,height);
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      if (mode==='local' && largeUpload) {
        await page.evaluate(() => {
          const files = new DataTransfer();
          files.items.add(new File([new Uint8Array(50*1024*1024+1)],'oversized.bin'));
          document.querySelector('.session-composer textarea').dispatchEvent(
            new ClipboardEvent('paste',{clipboardData:files,bubbles:true,cancelable:true}));
        });
        const notice = page.locator('.session-image-notice:visible').filter({hasText:'50 MiB'});
        await notice.waitFor({timeout:5000});
        assert(await notice.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().bottom<=innerHeight));
        assert.equal(await page.locator('.session-draft-images .session-image-tile').count(),0);
        await page.evaluate(()=>document.querySelector('agentbot-workspace').sessions.noticeImages(''));
      }
      const thumbnail=page.locator('.session-message-images').first();
      await thumbnail.scrollIntoViewIfNeeded();
      const source=await thumbnail.evaluate(async strip=>{
        const image=strip.querySelector('img');
        if (!image) throw new Error(strip.textContent);
        await image.decode();
        return {url:image.currentSrc,width:image.naturalWidth,height:image.naturalHeight};
      });
      const url=new URL(source.url);
      assert.equal(url.origin,new URL(page.url()).origin);
      assert.equal(url.pathname,workspaceBase+'/image');
      assert.equal(url.searchParams.get('entry'),'history.png');
      assert(url.searchParams.get('proof'));
      assert.equal(url.hash,'#size=160x80');
      assert.deepEqual([source.width,source.height],[240,120]);
      const draft=page.locator('.session-composer textarea');
      if (mode==='local') {
        const result=await draft.evaluate(input=>{
          const prediction=document.querySelector('agentbot-workspace').sessions.suggestions.prediction;
          const field=input.parentElement, previous=input.value, width=field.style.width;
          try {
            // Rounding up to clientWidth would let one extra CJK character fit on the first line.
            const size=parseFloat(getComputedStyle(input).fontSize);
            const columns=Math.floor((input.clientWidth-24)/size)-1;
            field.style.width=(columns*size+24-.25)+'px';
            input.value='文'.repeat(columns+2);
            prediction.render('接着输入');
            const box=input.getBoundingClientRect(), suffix=prediction.suffix.getBoundingClientRect();
            const padding=parseFloat(getComputedStyle(input).paddingLeft);
            return {width:prediction.layer.getBoundingClientRect().width===box.width,
              aligned:Math.abs(suffix.left-box.left-padding-3*size)<1};
          } finally {
            prediction.render(); field.style.width=width; input.value=previous;
          }
        });
        assert.deepEqual(result,{width:true,aligned:true});
      }
      if (width===390 && mode==='local') {
        await page.evaluate(()=>document.documentElement.requestFullscreen());
        await draft.fill('长草稿\n'.repeat(24));
        await page.evaluate(()=>document.querySelector('agentbot-workspace').sessions.jumpToBottom());
        // Headless Chrome has no IME. Simulate a keyboard that resizes and then pans only the visual viewport.
        try {
          for (const [event,height,offsetTop,scale] of [
            ['resize',360,0,1],['scroll',360,240,1],['resize',844,0,1],['resize',420,0,1],['resize',390,80,2],
          ]) {
            const bounds=await draft.evaluate(async (input,view)=>{
              const {event,...values}=view;
              for (const [key,value] of Object.entries(values)) Object.defineProperty(visualViewport,key,{value,configurable:true});
              visualViewport.dispatchEvent(new Event(event));
              await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
              const chat=document.querySelector('.session-chat-body');
              return {
                top:document.querySelector('.workspace-header').getBoundingClientRect().top,
                bottom:input.form.getBoundingClientRect().bottom,
                focused:document.activeElement===input,
                gap:chat.scrollHeight-chat.clientHeight-chat.scrollTop,
                jumpHidden:document.querySelector('.session-jump').hidden,
              };
            },{event,height,offsetTop,scale});
            const bottom=scale===1 ? height+offsetTop : 844;
            assert(bounds.focused && bounds.top===(scale===1 ? offsetTop : 0));
            assert(bounds.bottom<=bottom && bounds.bottom>=bottom-12);
            assert(bounds.gap<=2 && bounds.jumpHidden,JSON.stringify(bounds));
          }
        } finally {
          await page.evaluate(async ()=>{
            for (const key of ['height','offsetTop','scale']) delete visualViewport[key];
            visualViewport.dispatchEvent(new Event('resize'));
            await document.exitFullscreen();
          });
        }
      }
      await draft.fill('继续输入');
      await draft.evaluate(input=>input.setSelectionRange(2,2));
      await thumbnail.locator('img').click();
      const dialog=page.getByRole('dialog',{name:'图片预览'});
      assert.equal(await dialog.locator('img').evaluate(image=>image.currentSrc),source.url);
      if (width===390) await dialog.locator('.session-image-dismiss').click();
      else await page.keyboard.press('Escape');
      await dialog.waitFor({state:'hidden',timeout:3000});
      assert.deepEqual(await draft.evaluate(input=>[document.activeElement===input,input.selectionStart,input.selectionEnd]),[width!==390,2,2]);
      await draft.fill('');
      if (width===390) {
        await page.getByRole('button',{name:'编辑消息',exact:true}).first().click();
        const editor=page.locator('.session-sent-prompt-edit');
        assert.equal(await editor.locator('img').evaluate(async image=>{await image.decode();return image.currentSrc;}),source.url);
        await editor.getByRole('button',{name:'取消',exact:true}).click();
      }
    }
    await page.setViewportSize({width:1280,height:800});
    console.log(JSON.stringify({mode,rendered:true}));
  };
  const context=await browser.newContext({viewport:{width:1280,height:800}});
  await context.addInitScript(forceRelay=>{
    const Original=window.RTCPeerConnection;window.__rtc=[];window.__sockets=[];
    const NativeSocket=window.WebSocket;window.WebSocket=class extends NativeSocket{constructor(...args){super(...args);window.__sockets.push(this);}};
    window.RTCPeerConnection=class extends Original {constructor(configuration,...args){super(forceRelay ? {...configuration,iceTransportPolicy:'relay'} : configuration,...args);window.__rtc.push(this);}async setRemoteDescription(...args){if(window.__holdRtc)await new Promise(resolve=>{window.__releaseRtc=resolve;});return super.setRemoteDescription(...args);}createDataChannel(...args){const channel=super.createDataChannel(...args);this.__channel=channel;const send=channel.send.bind(channel);channel.__sent=0;channel.__opens=[];channel.send=value=>{channel.__sent++;try{const frame=JSON.parse(value);if(frame.type==='open')channel.__opens.push(frame.metadata);}catch{}return send(value);};return channel;}};
  },process.env.AGENTBOT_TEST_FORCE_TURN === '1');
  const page=await context.newPage(); observe(page);
  await page.goto('http://127.0.0.1:'+local.port+base+'?task='+task+'&pane=chat');await inspect(page,'local');
  if (process.env.AGENTBOT_TEST_LAN_ADDRESS) {
    const lan='http://'+process.env.AGENTBOT_TEST_LAN_ADDRESS+':'+local.port;
    await page.goto(lan+base+'?task='+task+'&pane=chat');await inspect(page,'lan');
    if (process.env.AGENTBOT_TEST_WSL_HOST) {
      const result=await promisify(execFile)('wsl.exe',['-d','AgentBot-Docker','-u','root','--exec','curl','--fail','--silent','--max-time','10',
        'http://'+process.env.AGENTBOT_TEST_WSL_HOST+':'+local.port+base+'/session'],{windowsHide:true});
      assert.equal(JSON.parse(result.stdout).available,true);console.log(JSON.stringify({physicalLanPeer:true}));
    }
  }
  const preview=await context.newPage();observe(preview);
  await preview.goto(viewer.createFileUrl(path.join(cwd,'README.md')));
  await preview.getByRole('heading',{name:'浏览器渲染验证'}).waitFor();
  await capture(preview,'markdown',1280,800);
  await preview.goto(viewer.createTurnPreviewUrl(turnId));
  await preview.getByText('本机与云端使用同一套前端。',{exact:true}).waitFor();
  await capture(preview,'turn',1280,800);await preview.close();
  const port=await unusedPort(),origin=externalOrigin || 'http://127.0.0.1:'+port;
  if (!externalOrigin) {
    issuer=await mockIdentityProvider();
    cloud=new CloudServer({origin,host:'127.0.0.1',port,sqlitePath:path.join(root,'cloud.sqlite'),
    oidc:{issuer:issuer.origin,clientId:'workspace-test'},development:true,webrtc:process.env.AGENTBOT_TEST_TURN_URL ? {enabled:true,policy:'relay',stunUrls:[],turn:{urls:[process.env.AGENTBOT_TEST_TURN_URL],secret:process.env.AGENTBOT_TEST_TURN_SECRET,ttlSeconds:600}} : undefined,onError:error=>issues.push({cloud:String(error)})});
    await cloud.start();
  }
  const account=await context.newPage();observe(account);await account.goto(origin);
  const login=async()=>{
    if(externalOrigin){
      const credentials=JSON.parse(fs.readFileSync(process.env.AGENTBOT_TEST_LOGIN_FILE,'utf8'));
      await account.locator('#email').fill(credentials.email);
      await account.locator('#password').fill(credentials.password);
      await account.locator('#submit-account').click();
    } else await account.locator('#oidc-login').click();
    await account.locator('#logout').waitFor({state:'visible'});
  };
  assert.equal((await context.request.get(origin+'/api/devices')).status(),401);
  await login();
  const cookie=(await context.cookies(origin)).find(c=>c.name===(externalOrigin ? '__Host-agentbot-session' : 'agentbot-dev-session'));
  assert.equal(cookie?.httpOnly,true);if(externalOrigin)assert.equal(cookie?.secure,true);
  const credentials=new DeviceCredentialStore(path.join(root,'device.json'));
  let verify;const verification=new Promise(resolve=>{verify=resolve;});
  const pairing=enrollment=enrollDevice({origin,profileId:profile,name:'浏览器验收设备 '+profile.slice(-8),credentials,development:!externalOrigin,onVerification:verify,signal:loginAbort.signal});
  void pairing.catch(()=>{});
  const review=await verification;await account.goto(review.url);
  await account.locator('#pairing-details').getByText(review.thumbprint,{exact:true}).waitFor();
  await capture(account,'pairing',1280,800);
  const useCallback=process.env.AGENTBOT_TEST_CALLBACK === '1';
  await account.locator(useCallback ? '#approve' : '#approve-remote').click();
  if(useCallback)await account.getByRole('button',{name:'确认并完成登录'}).click();
  const registered=await pairing;
  assert.equal(new URL(account.url()).origin === origin,!useCallback);
  console.log(JSON.stringify({login:useCallback ? 'callback' : 'device'}));
  await account.goto(origin);
  if(externalOrigin)cleanupDevice=async()=>{
    await page.close();
    await device?.close();
    await account.goto(origin);
    const session = await (await context.request.get(origin+'/auth/session')).json();
    if(!session.authenticated)await login();
    else await account.locator('#logout').waitFor({state:'visible'});
    assert.equal(await account.evaluate(async id=>{
      const session=await (await fetch('/auth/session')).json();
      const response=await fetch('/api/devices/'+id+'/revoke',{method:'POST',headers:{'X-AgentBot-CSRF':session.csrf,'Content-Type':'application/json'},body:'{}'});
      return response.status;
    },registered.deviceId),200);
    const revoked = await inspectDeviceRegistration(credentials);
    assert.equal(revoked.status,'revoked'); assert.equal(revoked.valid,false); assert.equal(revoked.credentialPresent,true);
    console.log(JSON.stringify({revokedCredentialsRetained:true}));
    await account.locator('#logout').click();
    await account.locator(externalOrigin ? '#password-auth' : '#oidc-login').waitFor();
  };
  let online;const connected=new Promise(resolve=>{online=resolve;});
  device=new DeviceClient({credentials,profileId:profile,target:new URL('http://127.0.0.1:'+local.port),basePath:base.slice(0,-'/workspace'.length),registry:viewer.remoteRequests,development:!externalOrigin,
    onStatus:status=>{if(status==='online')online();},onError:error=>issues.push({device:String(error)})});
  await device.start();await connected;await account.locator('#refresh').click();
  await account.locator('a[href*="device='+(registered.deviceNumber ?? registered.deviceId)+'"]').waitFor();await capture(account,'devices',1280,800);
  await page.goto(origin+'/workspace?device='+registered.deviceId+'&profile='+encodeURIComponent(profile)+'&task='+task+'&pane=chat');
  const cloudBase='/api/devices/'+registered.deviceId+'/profiles/'+encodeURIComponent(profile)+'/workspace';
  await inspect(page,'cloud',cloudBase);
  await page.addInitScript(()=>{if(window===top)window.__holdRtc=true;});
  await page.reload();await inspect(page,'cloud-reloaded',cloudBase);
  await page.waitForFunction(()=>window.__releaseRtc && document.querySelector('agentbot-workspace').sessions.stream.transport==='relay');
  await page.evaluate(()=>{window.__holdRtc=false;window.__releaseRtc();delete window.__releaseRtc;});
  await page.waitForFunction(()=>document.querySelector('agentbot-workspace').sessions.stream.transport==='webrtc');
  console.log(JSON.stringify({relayStreamAutomaticallyUpgraded:true}));
  await page.waitForFunction(() => location.pathname === '/workspace' && new URL(location.href).searchParams.has('device'));
  const restoreHash='#workspace='+encodeURIComponent(JSON.stringify({v:1,layout:{filesCollapsed:true}}));
  const restored=await context.newPage(); observe(restored);
  // A navigation from another site carries the same Fetch Metadata that can appear when restoring an external tab.
  outsideServer=createServer((_request,response)=>{response.writeHead(200,{'Content-Type':'text/html'});response.end('<!doctype html><link rel="icon" href="data:,"><title>External link</title><body></body>');});
  await new Promise(resolve=>outsideServer.listen(0,'127.0.0.1',resolve));
  const outside='http://localhost:'+outsideServer.address().port+'/restore-link';
  await restored.goto(outside);
  const restoreUrl=new URL('/workspace',origin);
  restoreUrl.searchParams.set('device',registered.deviceId); restoreUrl.searchParams.set('profile',profile);
  restoreUrl.searchParams.set('task',task); restoreUrl.searchParams.set('pane','chat'); restoreUrl.hash=restoreHash;
  await restored.evaluate(url => { const link=document.createElement('a'); link.href=url; link.textContent='恢复任务'; document.body.append(link); },restoreUrl.href);
  const opened=restored.waitForResponse(response=>new URL(response.url()).pathname==='/workspace' && response.request().isNavigationRequest());
  await restored.getByRole('link',{name:'恢复任务',exact:true}).click();
  const navigation=await opened;
  assert.equal(navigation.status(),200);
  assert.equal((await navigation.request().allHeaders())['sec-fetch-site'],'cross-site');
  await restored.waitForURL(url=>url.pathname==='/workspace');
  assert.equal(new URL(restored.url()).hash,restoreHash);
  await restored.locator('.session-chat-body .session-message').first().waitFor();
  assert.equal(new URL(restored.url()).searchParams.get('task'),task);
  const savedPage=restored.url(); await restored.close();
  const reopenedContext=await browser.newContext({storageState:await context.storageState()});
  const reopened=await reopenedContext.newPage(); observe(reopened); await reopened.goto(savedPage);
  await reopened.locator('.session-chat-body .session-message').first().waitFor();
  assert.equal(new URL(reopened.url()).pathname,'/workspace');
  await reopenedContext.close(); console.log(JSON.stringify({crossSiteRestore:true,reopenedTask:true,layoutPreserved:true}));
  try {
    await page.waitForFunction(()=>window.__rtc.some(peer=>peer.__channel?.readyState==='open'),null,{timeout:30000});
  } catch(error) {
    console.error(JSON.stringify({rtc:await page.evaluate(()=>window.__rtc.map(peer=>({state:peer.connectionState,ice:peer.iceConnectionState,gathering:peer.iceGatheringState,localCandidates:peer.localDescription?.sdp.match(/^a=candidate:.*$/gm),remoteCandidates:peer.remoteDescription?.sdp.match(/^a=candidate:.*$/gm)})))}));
    throw error;
  }
  const direct=await page.evaluate(async()=>{
    const channel=window.__rtc.find(peer=>peer.__channel?.readyState==='open').__channel,before=channel.__sent;
    const result=await document.querySelector('agentbot-workspace').sessions.fetch('/task',{params:{task:'browser-task'}});
    return {before,after:channel.__sent,task:result.task?.id};
  });assert(direct.after>direct.before,'SDK must use direct transport');console.log(JSON.stringify({direct}));
  await page.waitForFunction(()=>{
    const sessions=document.querySelector('agentbot-workspace').sessions;
    return sessions.connected && sessions.stream.transport==='webrtc' && window.__rtc.some(peer=>peer.__channel?.__opens.some(open=>open.path.includes('/events')));
  });
  console.log(JSON.stringify({directEvents:true,automaticEventMigration:true}));
  restarting=true;
  const restartPageUrl=page.url();
  const previous=await page.evaluate(()=>{
    const app=document.querySelector('agentbot-workspace'),sessions=app.sessions;
    window.__beforeRestart=app;
    sessions.input.value='重启期间保留的草稿'; sessions.input.dispatchEvent(new Event('input',{bubbles:true}));
    return {csrf:sessions.csrf,epoch:sessions.connectionEpoch,layoutTop:app.querySelector('.workspace-layout').getBoundingClientRect().top};
  });
  await device.close(); await viewer.close();
  await page.waitForFunction(()=>!document.querySelector('agentbot-workspace').sessions.connected);
  const disconnected = page.locator('.workspace-connection-notice');
  await disconnected.waitFor({state:'visible'});
  assert.equal(await page.locator('.workspace-layout').evaluate(node=>node.getBoundingClientRect().top),previous.layoutTop);
  for (const [width,height] of [[1280,800],[390,844]]) {
    await page.setViewportSize({width,height});
    for (const selector of ['.workspace-connection-notice','.workspace-connection-retry','.workspace-connection-refresh']) {
      const box = await page.locator(selector).boundingBox();
      assert(box && box.x>=0 && box.x+box.width<=width && box.y>=0 && box.y+box.height<=height);
      if(selector === '.workspace-connection-notice')assert(Math.abs(box.x+box.width/2-width/2)<1);
    }
    await capture(page,'disconnected-'+width,width,height);
    if(width===1280){
      await page.evaluate(()=>{document.documentElement.dataset.workspaceTheme='dark';});
      await capture(page,'disconnected-dark',width,height);
      await page.evaluate(()=>{document.documentElement.dataset.workspaceTheme='light';});
    }
  }
  await page.setViewportSize({width:1280,height:800});
  const offline=await context.newPage();observe(offline);
  await offline.goto(restartPageUrl);
  await offline.locator('.workspace-connection-reason').filter({hasText:'HTTP 503'}).waitFor();
  await offline.getByRole('button',{name:'刷新页面',exact:true}).click();
  await offline.locator('.workspace-connection-reason').filter({hasText:'HTTP 503'}).waitFor();
  await offline.getByRole('button',{name:'立即重连',exact:true}).click();
  viewer=createViewer(local.port); service=createService(); await viewer.start();
  assert.equal(service.start(),base); viewer.enableWorkspaceApp(base); await startTerminal();
  const resumed=new Promise(resolve=>{online=resolve;});
  device=new DeviceClient({credentials,profileId:profile,target:new URL('http://127.0.0.1:'+local.port),basePath:base.slice(0,-'/workspace'.length),registry:viewer.remoteRequests,development:!externalOrigin,
    onStatus:status=>{if(status==='online')online();},onError:error=>record({device:String(error)})});
  await device.start(); await resumed; await page.bringToFront();
  await page.getByRole('button',{name:'立即重连',exact:true}).click();
  await page.waitForFunction(previous=>{
    const app=document.querySelector('agentbot-workspace'),sessions=app.sessions;
    return app===window.__beforeRestart && sessions.connected && sessions.connectionEpoch>previous.epoch && sessions.csrf!==previous.csrf;
  },previous,{timeout:40000});
  assert.equal(await page.evaluate(()=>document.querySelector('agentbot-workspace').sessions.input.value),'重启期间保留的草稿');
  assert.equal(await disconnected.isVisible(),false);
  await page.evaluate(()=>{const sessions=document.querySelector('agentbot-workspace').sessions;return sessions.fetch('/focus',{body:{page:sessions.page,task:'browser-task',generation:sessions.generation}});});
  assert.equal(submissions.length,0); assert.equal(terminalInput.length,0);
  await offline.locator('.session-chat-body .session-message').first().waitFor({timeout:30000});
  await offline.close();
  await page.waitForFunction(()=>document.querySelector('agentbot-workspace').sessions.stream.transport==='webrtc',null,{timeout:40000});
  restarting=false;
  console.log(JSON.stringify({hostRestartRecovered:true,initialOfflineRecovered:true,draftPreserved:true,csrfRenewed:true,noWritesReplayed:true}));
  const incompatible=await context.newPage();
  await incompatible.addInitScript(()=>{window.RTCPeerConnection=undefined;});
  await incompatible.route('**/workspace/protocol',async route=>{
    const response=await route.fetch(),body=await response.json();
    await route.fulfill({response,json:{...body,version:2}});
  });
  await incompatible.goto(restartPageUrl);
  await incompatible.getByText('工作台版本不兼容',{exact:true}).waitFor();
  assert.equal(await incompatible.getByRole('button',{name:'立即重连',exact:true}).count(),0);
  assert.equal(await incompatible.getByRole('button',{name:'刷新页面',exact:true}).isVisible(),true);
  assert.equal(await incompatible.locator('agentbot-workspace').count(),0);
  await incompatible.close();
  console.log(JSON.stringify({incompatibleHostBlocked:true}));
  for (const status of [401,403,404]) {
    const denied=await context.newPage();
    const pageErrors=[]; denied.on('pageerror',error=>pageErrors.push(String(error)));
    await denied.addInitScript(()=>{window.RTCPeerConnection=undefined;});
    let sessionRequests=0;
    await denied.route('**/workspace/session',route=>{
      sessionRequests++;
      return route.fulfill({status,contentType:'application/json',body:JSON.stringify({error:'Rejected'})});
    });
    await denied.goto(restartPageUrl);
    const action=status===401 ? 'login' : 'devices';
    await denied.locator('.session-task-pane [data-recovery-action="'+action+'"]').waitFor();
    assert.equal(await denied.getByRole('button',{name:'立即重连',exact:true}).count(),0);
    assert.equal(await denied.getByRole('button',{name:'刷新页面',exact:true}).count(),0);
    assert.equal(await denied.locator('.workspace-connection-'+(status===401?'login':'back')).isVisible(),true);
    await denied.evaluate(()=>window.dispatchEvent(new Event('offline')));
    assert.equal(await denied.locator('.workspace-connection-title').innerText(),status===401?'登录已过期':status===403?'无权访问工作台':'工作台不可用');
    assert.equal(sessionRequests,1);
    assert.deepEqual(pageErrors,[]);
    await denied.close();
  }
  console.log(JSON.stringify({lockedPaneRecoveryActions:true}));
  const network = page.locator('.workspace-network');
  for (const [width,height] of [[1280,800],[390,844]]) {
    await page.setViewportSize({width,height});
    if (width === 390) {
      await page.locator('.workspace-status-toggle').waitFor({state:'visible'});
      assert(await network.isHidden());
      assert(await page.locator('.workspace-account-toggle').isVisible());
      await page.locator('.workspace-status-toggle').click();
    }
    await network.click();
    const tooltip = page.locator('.workspace-tooltip[data-connection]:not([hidden])');
    await tooltip.waitFor();
    await page.waitForFunction(() => /通信链路：WebRTC · (P2P 直连|TURN 中继) · DTLS 加密/.test(document.querySelector('.workspace-tooltip[data-connection]')?.textContent));
    const detail = await tooltip.innerText();
    assert.match(detail,/请求延迟：\d+ ms · [\d.<]+ KB\/s/);
    assert.doesNotMatch(detail,/往返延迟：|最近请求延迟：/);
    assert.match(detail,/通信协议：v1 · 兼容/);
    assert.doesNotMatch(detail,/通信链路：已连接| · 本机 |数据链路：|消息链路：|请求路径：|实时更新：|UDP|TCP|ICE 路径：|WebRTC：已连接|传输协议：/);
    assert.match(detail,/最近心跳：/);
    const box = await tooltip.boundingBox();
    assert(box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= height);
    await capture(page,'connection-'+width,width,height);
    await page.keyboard.press('Escape');
  }
  await page.setViewportSize({width:1280,height:800});
  const recoveredRead = await page.evaluate(async () => {
    const channel = window.__rtc.find(peer => peer.__channel?.readyState === 'open').__channel;
    const send = channel.send.bind(channel); let interrupted = false;
    channel.send = value => {
      const message = JSON.parse(value);
      if (!interrupted && message.type === 'open' && message.metadata.method === 'GET' && message.metadata.path.includes('/stashes')) {
        interrupted = true; channel.close(); return;
      }
      return send(value);
    };
    const result = await document.querySelector('agentbot-workspace').sessions.fetch('/stashes',{params:{task:'browser-task'}});
    return {interrupted,entries:result.entries};
  });
  assert.equal(recoveredRead.interrupted,true); assert(Array.isArray(recoveredRead.entries));
  await page.waitForFunction(() => window.__rtc.some(peer => peer.__channel?.readyState === 'open'),null,{timeout:30000});
  await network.click();
  await page.locator('.workspace-tooltip[data-connection]:not([hidden])').waitFor();
  assert.match(await page.locator('.workspace-tooltip[data-connection]').innerText(),/只读请求回退：[1-9]\d* 次/);
  await page.keyboard.press('Escape');
  console.log(JSON.stringify({interruptedReadRecovered:true,connectionDetails:true}));
  const uploadBytes = largeUpload ? 50*1024*1024 : 768*1024;
  const upload = async relay => {
    const before = submissions.length;
    const result = await page.evaluate(async ({size,relay})=>{
      const sessions = document.querySelector('agentbot-workspace').sessions;
      const body = {task:'browser-task',request:crypto.randomUUID(),action:'send',text:'测试大附件',files:[{name:'large.txt',data:btoa('x'.repeat(size))}]};
      const channel = window.__rtc.find(peer=>peer.__channel?.readyState==='open').__channel;
      const previous = channel.__opens.length;
      if (relay) channel.close();
      const response = await sessions.fetch('/operation',{body});
      const direct = channel.__opens.slice(previous).some(open=>open.method==='POST' && open.path==='/workspace/operation');
      return {status:response.status,direct};
    },{size:uploadBytes,relay});
    assert.equal(result.status,'accepted');assert.equal(result.direct,!relay);
    assert.equal(submissions.length,before+1);
    assert.equal(fs.statSync(submissions[before].files[0].filePath).size,uploadBytes);
    console.log(JSON.stringify({upload:result,uploadBytes}));
  };
  await upload(false);
  await page.getByRole('link',{name:'项目说明',exact:true}).first().click();
  await page.getByRole('heading',{name:'浏览器渲染验证'}).waitFor();
  await capture(page,'cloud-file',1280,800);
  await page.getByRole('button',{name:'打开底部面板',exact:true}).click();
  await capture(page,'cloud-terminal-opening',1280,800);
  console.log(JSON.stringify({panel:await page.evaluate(()=>({api:document.querySelector('agentbot-workspace').filesPanel.fileApi,body:document.querySelector('.workspace-terminal-panel')?.textContent,frames:[...document.querySelectorAll('iframe')].map(frame=>({src:frame.src,text:frame.contentDocument?.body.textContent?.slice(0,500)}))}))}));
  const terminalFrame=page.frameLocator('.workspace-terminal-frame');
  await terminalFrame.locator('.xterm-helper-textarea').waitFor({state:'attached',timeout:20000});
  await page.waitForFunction(()=>[...document.querySelectorAll('.workspace-terminal-frame')].some(frame=>frame.contentDocument?.body.classList.contains('connected')));
  await terminalFrame.locator('.xterm-helper-textarea').focus();await page.keyboard.type('terminal-proof');
  await new Promise((resolve,reject)=>{const deadline=Date.now()+10000;const check=()=>terminalInput.join('').includes('terminal-proof') ? resolve() : Date.now()>deadline ? reject(new Error('Terminal input did not reach PTY')) : setTimeout(check,20);check();});
  await capture(page,'cloud-terminal',1280,800);
  assert(terminalInput.join('').includes('terminal-proof'));console.log(JSON.stringify({terminalConnected:true}));
  const frame=page.frames().find(frame=>frame.url().includes('/terminal/'));
  await frame.waitForFunction(()=>window.__rtc.some(peer=>peer.__channel?.readyState==='open'));
  const closedNativeSocket = await frame.evaluate(()=>{
    window.__previousTerminalInput=document.querySelector('.xterm-helper-textarea');
    const active=window.__sockets.filter(socket=>socket.readyState===WebSocket.OPEN);active.forEach(socket=>socket.close());return active.length>0;
  });
  await frame.waitForFunction(()=>document.body.classList.contains('connected') && window.__rtc.some(peer=>peer.__channel?.__opens.some(open=>open.kind==='socket')));
  if(closedNativeSocket)await frame.waitForFunction(()=>document.querySelector('.xterm-helper-textarea')!==window.__previousTerminalInput);
  await frame.waitForFunction(()=>document.querySelector('.xterm-rows')?.textContent.includes('terminal-proof'));
  await terminalFrame.locator('.xterm-helper-textarea').focus();await page.keyboard.type('direct-terminal-proof');
  await new Promise((resolve,reject)=>{const deadline=Date.now()+10000;const check=()=>terminalInput.join('').includes('direct-terminal-proof') ? resolve() : Date.now()>deadline ? reject(new Error('Direct terminal input did not reach PTY')) : setTimeout(check,20);check();});
  assert(terminalInput.join('').includes('direct-terminal-proof'));
  const candidate=await frame.evaluate(async()=>{
    const peer=window.__rtc.find(peer=>peer.__channel?.readyState==='open'),stats=await peer.getStats();
    return [...stats.values()].filter(value=>value.type==='candidate-pair'&&value.state==='succeeded').map(value=>stats.get(value.localCandidateId)?.candidateType);
  });
  if(process.env.AGENTBOT_TEST_TURN_URL || process.env.AGENTBOT_TEST_FORCE_TURN === '1')assert(candidate.includes('relay'),'TURN-only mode must select a relay candidate');
  console.log(JSON.stringify({directTerminal:true,candidate}));
  if (largeUpload) await upload(true);
  await page.evaluate(()=>window.__rtc.forEach(peer=>peer.__channel?.close()));
  const fallback=await page.evaluate(()=>document.querySelector('agentbot-workspace').sessions.fetch('/task',{params:{task:'browser-task'}}));assert.equal(fallback.task.id,task);
  await page.waitForFunction(()=>window.__rtc.filter(peer=>peer.__channel?.readyState==='open').length>0,{timeout:20000});
  console.log(JSON.stringify({relayFallbackAndDirectReconnect:true}));
  revoking=true;
  await account.locator('#logout').click();await account.locator(externalOrigin ? '#password-auth' : '#oidc-login').waitFor();
  await page.waitForFunction(()=>window.__rtc.every(peer=>peer.__channel?.readyState==='closed'));
  await page.locator('.workspace-connection-login').waitFor();
  assert.equal(await page.locator('.workspace-connection-back').isVisible(),false);
  assert.equal(await page.locator('.workspace-connection-retry').isVisible(),false);
  assert.equal(await page.locator('.workspace-connection-refresh').isVisible(),false);
  await page.locator('.session-task-pane [data-recovery-action="login"]').waitFor();
  const returnUrl=page.url();
  for (const [width,height] of [[1280,800],[390,844]]) {
    await page.setViewportSize({width,height});
    await capture(page,'expired-'+width,width,height);
    const bounds=await page.locator('.workspace-connection-notice').boundingBox();
    assert(bounds.x>=0 && bounds.x+bounds.width<=width && bounds.y>=0 && bounds.y+bounds.height<=height);
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    if (width === 1280) {
      const blur=await page.evaluate(()=>{
        const habitat=document.createElement('div'); habitat.className='pet-habitat';
        document.querySelector('agentbot-workspace').before(habitat);
        document.documentElement.dataset.workspaceTheme='dark';
        return getComputedStyle(document.querySelector('.workspace-connection-notice')).backdropFilter;
      });
      assert.match(blur,/blur/);
      await capture(page,'expired-background',width,height);
      await page.evaluate(()=>{document.querySelector('.pet-habitat')?.remove();document.documentElement.dataset.workspaceTheme='light';});
    }
  }
  const expired=await context.newPage();
  await expired.goto(returnUrl);
  await expired.locator('.workspace-connection-login').waitFor();
  assert.equal(new URL(expired.url()).pathname,'/workspace');
  assert.equal(await expired.locator('agentbot-workspace').count(),0);
  await expired.close();
  await page.setViewportSize({width:1280,height:800});
  await page.locator('.session-task-pane [data-recovery-action="login"]').click();
  await page.locator(externalOrigin?'#password-auth':'#oidc-login').waitFor();
  if (externalOrigin) {
    const credentials=JSON.parse(fs.readFileSync(process.env.AGENTBOT_TEST_LOGIN_FILE,'utf8'));
    await page.locator('#email').fill(credentials.email); await page.locator('#password').fill(credentials.password);
    await page.locator('#submit-account').click();
  } else await page.locator('#oidc-login').click();
  await page.waitForURL(url=>url.pathname==='/workspace');
  assert.equal(new URL(page.url()).searchParams.get('task'),new URL(returnUrl).searchParams.get('task'));
  assert.equal(new URL(page.url()).hash,new URL(returnUrl).hash);
  await page.waitForFunction(()=>{const sessions=document.querySelector('agentbot-workspace')?.sessions;return sessions?.connected && sessions.task?.id==='browser-task';});
  assert.equal(await page.locator('.workspace-connection-notice').isVisible(),false);
  console.log(JSON.stringify({expiredLoginActions:true,loginRestoresTask:true}));
  console.log(JSON.stringify({logoutClosesDirect:true}));
  if(externalOrigin){
    await page.close();await cleanupDevice();cleanupDevice=undefined;
  }
} catch(error){record({test:String(error),terminalInput});console.error(error);process.exitCode=1;}
finally {
  loginAbort.abort(); await Promise.allSettled(enrollment ? [enrollment] : []);
  if(cleanupDevice)try{await cleanupDevice();}catch(error){issues.push({cleanup:String(error)});}
  await browser?.close();await device?.close();await cloud?.close();await issuer?.close();await viewer.close();store.close();turnServer?.kill();
  if(outsideServer)await new Promise(resolve=>outsideServer.close(resolve));
  // Revocation resets active HTTP/1 streams and HTTP/2 streams at the gateway.
  const unexpected=issues.filter(issue=>!(issue.phase==='logout' && !issue.error && (issue.status===401 || /ERR_INCOMPLETE_CHUNKED_ENCODING|ERR_HTTP2_PROTOCOL_ERROR|401 \((?:Unauthorized)?\)/u.test(issue.console||'')))
    && !(issue.phase==='restart' && !issue.error && (issue.status===503 || /ERR_INCOMPLETE_CHUNKED_ENCODING|ERR_CONNECTION_RESET|503 \(Service Unavailable\)/u.test(issue.console||''))));
  if(unexpected.length){console.error('Unexpected browser failures:',unexpected);process.exitCode=1;}
  fs.writeFileSync(path.resolve('.tmp/'+reportPrefix+'product-browser-report.json'),JSON.stringify({root,outputs,issues,passed:!process.exitCode},null,2));console.log(JSON.stringify({root,outputs,issues}));}
