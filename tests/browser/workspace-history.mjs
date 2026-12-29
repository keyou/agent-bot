import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import pino from 'pino';
import {chromium} from 'playwright-core';
import {StateStore} from '../../src/state/StateStore.ts';
import {LocalFileViewerServer} from '../../src/local-files/LocalFileViewerServer.ts';
import {WorkspaceSessions} from '../../src/local-files/WorkspaceSessions.ts';
import {createTurnViewState} from '../../src/presentation/TurnStateReducer.ts';
import {TASK_NOTIFICATION_ACTIVITY_PREFIX} from '../../src/runtime/types.ts';

const root=fs.mkdtempSync(path.resolve('.tmp/history-browser-'));
const store=new StateStore(path.join(root,'state.sqlite'));
const task='history-task',now=Date.now(),errors=[];
store.createSession({localSessionId:task,contextKey:'workspace:'+task,agentName:'test-agent',cwd:root,status:'ready'});
for(let i=1;i<=32;i++) {
  const id='turn-'+i,stamp=now-60_000+i*1000;
  const turn=createTurnViewState(task,id,stamp,undefined,undefined,root,`第${String(i).padStart(2,'0')}轮：历史提问`);
  turn.status='completed';turn.completedAt=stamp+500;turn.finalResponse=`历史回答 ${i}，内容仍然完整。`;
  store.saveTurnSnapshot(id,task,turn);
  store.saveTurnParent(id,task,i===1||i===25?undefined:'turn-'+(i-1));
}
let parent='turn-32';
for(const status of ['completed','failed']) {
  const id='notice-'+status,turn=createTurnViewState(task,id,now-2000+(status==='failed'?1000:0));
  turn.status=status;turn.taskNotificationCard=[{id:TASK_NOTIFICATION_ACTIVITY_PREFIX+id,text:'后台任务已完成'}];
  turn.finalResponse='UNWANTED_NOTIFICATION_REPLY';turn.error=status==='failed'?'UNWANTED_3003':undefined;
  store.saveTurnSnapshot(id,task,turn);store.saveTurnParent(id,task,parent);parent=id;
}
store.updateRuntimeSession(task,{runtimeKind:'codex',remoteSessionId:'history-thread',title:'历史轮次回归验证',lastTurnId:parent,lastTurnStatus:'failed'});
const viewer=new LocalFileViewerServer({host:'127.0.0.1',port:0,stateDirectory:root,getTurnSnapshot:id=>store.getTurnSnapshot(id)});
const models=[{id:'test-model',isDefault:true,supportedReasoningEfforts:[{value:'high'}]}];
const controller={
  controlWorkspaceFeishuContext:()=>undefined,controlWorkspaceChatAccess:async()=>({occupied:false}),
  controlWorkspaceAgents:()=>({agents:[{name:'test-agent',title:'Test Agent'}],defaultAgent:'test-agent'}),
  controlWorkspaceDraftSettings:async()=>({model:'test-model',models,providers:[],permissions:'auto'}),
  controlWorkspaceQuota:async()=>({plan:'test',buckets:[]}),
  controlTaskSettings:async id=>({session:store.getSession(id),models,providers:[],reasoningOptions:[{value:'high'}],permissionModes:['auto','confirm']}),
};
const service=new WorkspaceSessions(viewer,{store,controller,owner:()=>store.identity.profile.id,canSubmit:()=>true,
  pet:{request:async()=>({}),chatStarted(){},close(){}},inboundImageDirectory:path.join(root,'images'),logger:pino({level:'silent'})});
const port=async()=>{const s=net.createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const p=s.address().port;await new Promise(r=>s.close(r));return p;};
let browser;
try {
  const local=await viewer.start(),base=service.start();viewer.enableWorkspaceApp(base);
  const debugPort=await port();
  browser=await chromium.launch({executablePath:process.env.AGENTBOT_TEST_BROWSER||(process.platform==='win32'?'C:/Program Files/Google/Chrome/Application/chrome.exe':undefined),
    headless:true,args:['--disable-background-networking','--no-proxy-server','--remote-debugging-port='+debugPort]});
  for(const [width,height] of [[1280,800],[390,844]]) {
    const mobile=width<950,context=await browser.newContext({viewport:{width,height},isMobile:mobile,hasTouch:mobile});
    try {
      const page=await context.newPage();page.on('pageerror',error=>errors.push(String(error)));
      await page.goto(`http://127.0.0.1:${local.port}${base}?task=${task}&pane=chat`);
      const trigger=page.locator('.session-turn-trigger');
      await page.waitForFunction(()=>document.querySelector('.session-turn-trigger')?.textContent==='32 轮');
      assert(!/UNWANTED|后台任务已完成/.test(await page.locator('.session-chat-body').innerText()));
      if(!mobile) {
        const rail=page.locator('.session-turn-rail'),panel=page.locator('.session-turn-nearby');
        await rail.waitFor();
        for(const [side,prompt] of [[-1,'第01轮'],[1,'第32轮']]) {
          const {x,y,width,height}=await rail.boundingBox(),edge=side<0?y:y+height;
          await page.mouse.move(x+width/2,edge+side*5);
          const selected=panel.locator('[aria-current=true]').filter({hasText:prompt});
          await selected.waitFor({timeout:3000});
          const position=await panel.boundingBox();
          await page.mouse.move(position.x-2,edge+side*17);
          await page.waitForTimeout(250);
          assert(await selected.isVisible());
          assert.equal((await panel.boundingBox()).y,position.y);
          await page.mouse.move(x+width/2,edge+side*30);
          await panel.waitFor({state:'hidden',timeout:1500});
        }
      }
      const activate=element=>mobile?element.tap():element.click();
      await activate(trigger);
      const search=page.getByRole('searchbox',{name:'搜索提问或轮次'});
      await search.fill('#1');
      const choice=page.locator('.session-turn-choice').filter({hasText:'第01轮：历史提问'});
      await choice.waitFor();await activate(choice);
      await page.locator('.session-chat-body').getByText('第01轮：历史提问',{exact:true}).waitFor();
      assert.equal(await trigger.textContent(),'32 轮');
      assert(!/失败/.test(await page.locator('.session-chat-header').innerText()));
      assert(!/UNWANTED|后台任务已完成/.test(await page.locator('.session-chat-body').innerText()));
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      const cdp=await context.newCDPSession(page),{targetInfo}=await cdp.send('Target.getTargetInfo');
      await promisify(execFile)('python',['tests/browser/capture.py',`ws://127.0.0.1:${debugPort}/devtools/page/${targetInfo.targetId}`,
        path.resolve(`.tmp/history-${width}.png`),String(width),String(height)],{windowsHide:true});
      await cdp.detach();
      console.log(JSON.stringify({viewport:[width,height],turnCount:32,oldestPromptVisible:true,notificationsVisible:false}));
    } finally {await context.close();}
  }
  assert(store.getTurnSnapshot('notice-failed'));assert(store.getTurnSnapshot('notice-completed'));
  assert.deepEqual(errors,[]);
} finally {
  await browser?.close();await viewer.close();store.close();fs.rmSync(root,{recursive:true,force:true});
}
