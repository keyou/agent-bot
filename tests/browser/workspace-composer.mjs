import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import pino from 'pino';
import { chromium } from 'playwright-core';
import { StateStore } from '../../src/state/StateStore.ts';
import { LocalFileViewerServer } from '../../src/local-files/LocalFileViewerServer.ts';
import { WorkspaceSessions } from '../../src/local-files/WorkspaceSessions.ts';
import { createTurnViewState } from '../../src/presentation/TurnStateReducer.ts';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'agentbot-composer-browser-'));
const cwd=path.join(root,'project'); fs.mkdirSync(cwd);
const store=new StateStore(path.join(root,'state.sqlite'));
const viewer=new LocalFileViewerServer({host:'127.0.0.1',port:0,stateDirectory:root,getTurnSnapshot:id=>store.getTurnSnapshot(id)});
const skills=Array.from({length:8},(_,index)=>({name:index===0?'review':index===1?'测试技能':'skill-'+index,
  path:path.join(index<2?cwd:path.join(root,'user skills'),'测试 #'+index,'SKILL.md'),description:'检查当前项目的代码与测试，不会自动发送消息。',scope:index<2?'repo':'user',enabled:index!==7}));
for(const skill of skills) { fs.mkdirSync(path.dirname(skill.path),{recursive:true}); fs.writeFileSync(skill.path,'# '+skill.name+'\n\nReview current changes.'); }
const refs=[{name:skills[0].name,path:skills[0].path}];
for(const task of ['task-a','task-b','task-projectless']) {
  const project=task==='task-projectless'?path.join(root,'Documents','Codex','2026-12-26',task):cwd;
  fs.mkdirSync(project,{recursive:true});
  store.createSession({localSessionId:task,contextKey:'workspace:'+task,agentName:'test-agent',cwd:project,status:'ready'});
  store.updateRuntimeSession(task,{runtimeKind:'codex',remoteSessionId:'thread-'+task,title:task,lastTurnId:'turn-'+task,lastTurnStatus:'completed'});
  const turn=createTurnViewState(task,'turn-'+task,Date.now(),undefined,undefined,project,'Previous prompt');
  turn.promptRequestId='request-'+task;
  store.setTaskMetadata(task,'workspace-prompt',turn.promptRequestId,JSON.stringify({action:'send',text:'Previous prompt',skills:refs,attachments:{images:[],files:[]}}));
  turn.status='completed';turn.finalResponse='Ready for skills.';store.saveTurnSnapshot(turn.turnId,task,turn);
}
const models=[{id:'test-model',isDefault:true,supportedReasoningEfforts:[{value:'high'}]}];
const submissions=[],errors=[],menuLayouts=[],skillPreviews=[]; let browser, releaseFork;
let catalog=skills;
const controller={
  controlWorkspaceFeishuContext:()=>undefined,controlWorkspaceChatAccess:async()=>({occupied:false}),
  controlWorkspaceAgents:()=>({agents:[{name:'test-agent',title:'Test Agent'}],defaultAgent:'test-agent'}),
  controlWorkspaceDraftSettings:async()=>({model:'test-model',models,providers:[],permissions:'auto'}),
  controlWorkspaceQuota:async()=>({plan:'test',buckets:[]}),
  controlWorkspaceSkills:async()=>({skills:catalog,errors:[]}),
  controlValidateWorkspaceSkills:async(_id,selected)=>{
    if(selected?.some(ref=>!catalog.some(skill=>skill.enabled&&skill.name===ref.name&&skill.path===ref.path))) throw new Error('Skill unavailable');
  },
  controlTaskSettings:async(id,setting,value)=>{
    if(setting==='permissions') store.updateRuntimeSession(id,{permissionMode:value});
    return {session:store.getSession(id),models,providers:[],reasoningOptions:[{value:'high'}],permissionModes:['auto','confirm']};
  },
  controlSendTaskPrompt:async(id,text,hooks)=>{submissions.push({id,text,skills:JSON.parse(store.getTaskMetadata(id,'workspace-prompt',hooks.requestId)).skills});hooks.onSubmitting();hooks.onPosted();return 'accepted';},
  controlQueueTaskPrompt:async(id,text,_images,request)=>{
    const promptId='workspace:'+request;store.enqueuePrompt({promptId,localSessionId:id,contextKey:'workspace:'+id,text});
    return {promptId,queued:store.countQueuedPrompts(id)};
  },
  controlCancelWorkspaceQueue:async(task,prompt,request)=>store.cancelWorkspaceQueuedPrompt(prompt,task,request).cancelled,
  controlForkWorkspaceChat:async source=>{
    await new Promise(resolve=>{releaseFork=resolve;});
    const localSessionId='branch';store.createSession({...source,localSessionId,contextKey:'workspace:branch',status:'ready'});
    store.updateRuntimeSession(localSessionId,{runtimeKind:'codex',remoteSessionId:'thread-branch'});
    return store.getSession(localSessionId);
  },
};
const service=new WorkspaceSessions(viewer,{store,controller,owner:()=>store.identity.profile.id,canSubmit:()=>true,
  pet:{request:async()=>({}),chatStarted(){},close(){}},inboundImageDirectory:path.join(root,'images'),logger:pino({level:'silent'})});
const port=async()=>{const s=net.createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const result=s.address().port;await new Promise(r=>s.close(r));return result;};
try {
  const local=await viewer.start(),base=service.start();viewer.enableWorkspaceApp(base);
  const debugPort=await port();
  browser=await chromium.launch({executablePath:process.env.AGENTBOT_TEST_BROWSER || (process.platform==='win32'?'C:/Program Files/Google/Chrome/Application/chrome.exe':undefined),headless:true,
    args:['--disable-background-networking','--no-proxy-server','--remote-debugging-port='+debugPort]});
  const context=await browser.newContext({viewport:{width:1280,height:800}}),page=await context.newPage();
  page.on('pageerror',error=>errors.push(String(error)));
  await page.goto(`http://127.0.0.1:${local.port}${base}?task=task-a&pane=chat`);
  const input=page.locator('.session-composer textarea').first(),popup=page.locator('.session-completions');
  await input.waitFor();
  await page.getByRole('button',{name:'编辑消息',exact:true}).click();
  const editInput=page.getByRole('textbox',{name:'编辑已发送的消息',exact:true});
  assert.equal(await editInput.inputValue(),'$review Previous prompt');
  assert.equal(await page.locator('.session-sent-prompt-edit .session-draft-images > *').count(),0);
  await editInput.fill('Previous prompt');
  assert.deepEqual(await page.evaluate(()=>document.querySelector('agentbot-workspace').sessions.sentPromptEdit.items),[]);
  await page.locator('.session-sent-prompt-edit').getByRole('button',{name:'取消',exact:true}).click();
  await input.fill('/');
  await popup.waitFor();
  assert.deepEqual(await popup.locator('.session-completion-title').allTextContents(),['/skills','/model','/thinking','/permissions','/new','/fork','/queue','/help']);
  await input.press('Escape');await input.fill('$rev');
  await popup.getByRole('button',{name:'$review',exact:false}).waitFor();
  await input.press('Enter');
  const selected=()=>page.evaluate(()=>{const s=document.querySelector('agentbot-workspace').sessions;return s.images(s.annotationTask()).flatMap(item=>item.skill?[item.skill]:[]);});
  const clipboard=async(type='copy')=>input.evaluate((input,type)=>{
    const clipboardData=new DataTransfer();input.dispatchEvent(new ClipboardEvent(type,{clipboardData,bubbles:true,cancelable:true}));
    return Object.fromEntries([...clipboardData.types].map(type=>[type,clipboardData.getData(type)]));
  },type);
  const paste=async copied=>{
    await input.evaluate((input,copied)=>{
      const clipboardData=new DataTransfer();for(const [type,data] of Object.entries(copied)) clipboardData.setData(type,data);
      input.dispatchEvent(new ClipboardEvent('paste',{clipboardData,bubbles:true,cancelable:true}));
    },copied);
    await page.waitForFunction(()=>!document.querySelector('agentbot-workspace').sessions.clipboardPastes.size);
  };
  assert.equal(await input.inputValue(),'$review ');assert.equal(submissions.length,0);
  assert.deepEqual(await selected(),refs);
  assert.equal(await page.locator('.session-draft-images > *').count(),0);
  // Choosing from + inserts at the cursor, not in the attachment strip or at the start.
  await input.fill('Please inspect carefully');assert.deepEqual(await selected(),[]);
  await input.evaluate(input=>input.setSelectionRange(7,7));
  await page.locator('.session-composer .session-attach').click();
  await page.getByRole('button',{name:'选择技能',exact:true}).click();
  await popup.getByRole('button',{name:'$review',exact:false}).click();
  assert.equal(await input.inputValue(),'Please $review inspect carefully');
  assert.equal(await input.evaluate(input=>input.selectionStart),15);
  // Partial selection copies/cuts the selected reference without selecting all attachments.
  await input.evaluate(input=>input.setSelectionRange(7,14));
  const partial=await clipboard('cut');
  assert.equal(partial['text/plain'],'$review');
  assert.equal(await input.inputValue(),'Please  inspect carefully');assert.deepEqual(await selected(),[]);
  await paste(partial);
  assert.equal(await input.inputValue(),'Please $review inspect carefully');assert.deepEqual(await selected(),refs);
  // Intermediate IME text must not remove a reference; committing its deletion must.
  const composing=await input.evaluate(input=>{
    input.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
    input.value='Please $rev inspect carefully';input.dispatchEvent(new InputEvent('input',{isComposing:true,bubbles:true}));
    const s=document.querySelector('agentbot-workspace').sessions;
    return {composing:s.composing,skills:s.images('task-a').flatMap(item=>item.skill?[item.skill]:[])};
  });
  assert.deepEqual(composing,{composing:true,skills:refs});
  await input.evaluate(input=>{
    input.value='Please $review inspect carefully';input.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));
  });
  assert.deepEqual(await selected(),refs);
  await input.fill('$review $review');await input.evaluate(input=>input.setSelectionRange(0,8));await clipboard('cut');
  assert.equal(await input.inputValue(),'$review');assert.deepEqual(await selected(),refs);
  await input.evaluate(input=>input.select());
  await page.locator('.session-composer .session-attach').click();
  await page.getByRole('button',{name:'选择技能',exact:true}).click();
  await popup.getByRole('button',{name:'$测试技能',exact:false}).click();
  assert.equal(await input.inputValue(),'$测试技能 ');
  assert.deepEqual(await selected(),[{name:skills[1].name,path:skills[1].path}]);
  await input.fill('$reviewer');assert.deepEqual(await selected(),[]);
  await input.fill('$rev');await popup.getByRole('button',{name:'$review',exact:false}).waitFor();await input.press('Tab');
  await input.fill('$review Review this');
  // Legacy drafts containing metadata but no inline text are upgraded once when restored.
  await page.evaluate(()=>{const s=document.querySelector('agentbot-workspace').sessions;s.input.value='Review this';s.setDraft('task-a','Review this');});
  await page.waitForFunction(()=>!document.querySelector('agentbot-workspace').sessions.draftFiles.writes.size);
  assert.deepEqual(await page.evaluate(async()=>{const s=document.querySelector('agentbot-workspace').sessions;return (await s.draftFiles.read('task-a'))?.draft?.map(item=>item.skill);}),refs);
  await page.reload();await input.waitFor();
  await page.waitForFunction(()=>document.querySelector('.session-composer textarea').value==='$review Review this');
  assert.deepEqual(await selected(),refs);assert.equal(await page.locator('.session-draft-images > *').count(),0);
  await page.reload();await input.waitFor();
  await page.waitForFunction(()=>document.querySelector('agentbot-workspace').sessions.images('task-a').length===1);
  assert.equal(await input.inputValue(),'$review Review this');
  // Real files remain in the attachment strip; a partial skill copy must not include them.
  await page.evaluate(()=>document.querySelector('agentbot-workspace').sessions.addDraftAttachments('task-a',[{file:new File(['Review context'],'context.txt',{type:'text/plain'})}]));
  assert.equal(await page.locator('.session-draft-images > *').count(),1);
  assert((await page.locator('.session-draft-images').innerText()).includes('context.txt'));
  await input.evaluate(input=>{input.focus();input.setSelectionRange(0,7);});const skillOnly=await clipboard();
  assert.deepEqual(await page.evaluate(async token=>{const s=document.querySelector('agentbot-workspace').sessions;return (await s.readClipboardAttachments(token)).map(item=>item.skill);},skillOnly['application/x-agentbot-workspace-draft']),refs);
  // Workspace clipboard data keeps the reference and avoids duplicating $name in the body.
  await input.press('Control+a');const copied=await clipboard();
  assert.equal(copied['text/plain'],'$review Review this');
  await page.evaluate(()=>document.querySelector('agentbot-workspace').sessions.choose('task-b'));
  await paste(copied);
  assert.equal(await input.inputValue(),'$review Review this');assert.deepEqual(await selected(),refs);
  assert.equal(await page.locator('.session-draft-images > *').count(),1);
  await page.getByRole('button',{name:'移除 context.txt',exact:true}).click();
  assert.deepEqual(await selected(),refs);
  // A native IME Enter must not choose or submit.
  await input.fill('@测试');
  await popup.getByRole('button',{name:'@测试技能',exact:false}).waitFor();
  await input.evaluate(input=>input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true,cancelable:true})));
  assert.equal(await input.inputValue(),'@测试');assert.equal(submissions.length,0);
  await input.press('Escape');await input.fill('/unknown keep me');await input.press('Enter');
  await page.getByRole('button',{name:'作为普通文本发送',exact:true}).waitFor();assert.equal(submissions.length,0);
  await input.fill('');await paste(copied);assert.deepEqual(await selected(),refs);
  await Promise.all([page.waitForResponse(response=>response.url().includes('/operation')&&response.request().method()==='POST'),input.press('Enter')]);
  await page.waitForFunction(()=>document.querySelector('.session-composer textarea').value==='');
  assert.deepEqual(submissions.at(-1),{id:'task-b',text:'$review Review this',skills:refs});
  // @ is an alias for skill selection, not a trigger inside emails, URLs or code.
  for(const text of ['user@review','https://example.test/@review','`@review','```js\n@review','\\@review']) {
    await input.fill(text);assert.equal(await popup.isVisible(),false);
  }
  await input.fill('使用 @rev 检查');
  await input.evaluate(input=>{input.setSelectionRange(7,7);input.dispatchEvent(new Event('input',{bubbles:true}));});
  await popup.getByRole('button',{name:'@review',exact:false}).click();
  assert.equal(await input.inputValue(),'使用 @review 检查');assert.deepEqual(await selected(),refs);
  assert.equal(await input.evaluate(input=>input.selectionStart),10);
  await page.waitForFunction(()=>!document.querySelector('agentbot-workspace').sessions.draftFiles.writes.size);
  await page.reload();await input.waitFor();
  await page.waitForFunction(()=>document.querySelector('agentbot-workspace').sessions.images('task-b').length===1);
  assert.equal(await input.inputValue(),'使用 @review 检查');assert.deepEqual(await selected(),refs);
  await input.evaluate(input=>{input.focus();input.setSelectionRange(3,10);});
  const atReference=await clipboard('cut');assert.equal(atReference['text/plain'],'@review');
  assert.equal(await input.inputValue(),'使用  检查');assert.deepEqual(await selected(),[]);
  await paste(atReference);
  assert.equal(await input.inputValue(),'使用 @review 检查');assert.deepEqual(await selected(),refs);
  assert.equal(await page.locator('.session-draft-images > *').count(),0);
  await input.press('Control+a');const atCopied=await clipboard();
  assert.equal(atCopied['text/plain'],'使用 @review 检查');
  await page.evaluate(()=>document.querySelector('agentbot-workspace').sessions.choose('task-projectless'));
  await paste(atCopied);
  assert.equal(await input.inputValue(),'使用 @review 检查');assert.deepEqual(await selected(),refs);
  await Promise.all([page.waitForResponse(response=>response.url().includes('/operation')&&response.request().method()==='POST'),input.press('Enter')]);
  await page.waitForFunction(()=>document.querySelector('.session-composer textarea').value==='');
  assert.deepEqual(submissions.at(-1),{id:'task-projectless',text:'使用 @review 检查',skills:refs});
  await page.evaluate(()=>document.querySelector('agentbot-workspace').sessions.choose('task-b'));
  // Check the + menu itself before entering skills, including real touch input.
  for(const [width,height] of [[390,844],[320,740],[430,932],[844,390],[1280,800]]) {
    const mobile=width<950;
    const menuContext=await browser.newContext({viewport:{width,height},isMobile:mobile,hasTouch:mobile});
    try {
      const menuPage=await menuContext.newPage();
      menuPage.on('pageerror',error=>errors.push(String(error)));
      await menuPage.goto(`http://127.0.0.1:${local.port}${base}?task=task-a&pane=chat`);
      const attach=menuPage.locator('.session-composer .session-attach'),menu=menuPage.locator('.session-settings-picker');
      const activate=target=>mobile?target.tap():target.click();
      const capture=async name=>{
        const cdp=await menuContext.newCDPSession(menuPage),{targetInfo}=await cdp.send('Target.getTargetInfo');
        const size=menuPage.viewportSize();
        await promisify(execFile)('python',['tests/browser/capture.py',`ws://127.0.0.1:${debugPort}/devtools/page/${targetInfo.targetId}`,path.resolve(`.tmp/${name}.png`),String(size.width),String(size.height)],{windowsHide:true});
        await cdp.detach();
      };
      const geometry=()=>menu.evaluate(element=>{
        const rect=element.getBoundingClientRect(),anchor=document.querySelector('.session-composer .session-attach').getBoundingClientRect();
        const composer=element.closest('.session-composer').getBoundingClientRect();
        return {left:rect.left,right:rect.right,top:rect.top,bottom:rect.bottom,anchorLeft:anchor.left,anchorTop:anchor.top,composerRight:composer.right,width:innerWidth,height:innerHeight};
      });
      const assertAnchored=async()=>{
        const bounds=await geometry();
        assert(bounds.top>=0&&bounds.bottom<=bounds.height&&bounds.left>=0&&bounds.right<=bounds.width,JSON.stringify(bounds));
        assert(Math.abs(bounds.left-bounds.anchorLeft)<=4&&bounds.bottom<=bounds.anchorTop,JSON.stringify(bounds));
        return bounds;
      };
      await activate(attach);
      await menuPage.getByRole('button',{name:'添加文件或图片',exact:true}).waitFor();
      await capture(`composer-menu-${width}`);
      menuLayouts.push(await assertAnchored());
      assert.equal(await attach.getAttribute('aria-expanded'),'true');
      if(width===390) {
        await menuPage.setViewportSize({width:844,height:390});
        await assertAnchored();
        await menuPage.setViewportSize({width,height});
        await assertAnchored();
      }
      await activate(attach);assert.equal(await menu.isVisible(),false);
      await activate(attach);await menu.press('Escape');
      assert.equal(await menu.isVisible(),false);assert.equal(await attach.getAttribute('aria-expanded'),'false');
      await activate(attach);await activate(menuPage.getByText('Ready for skills.',{exact:true}));
      assert.equal(await menu.isVisible(),false);
      await activate(attach);
      await activate(menuPage.getByRole('button',{name:'选择技能',exact:true}));
      const candidates=menuPage.locator('.session-completions');
      await candidates.locator('.session-completion-pick').first().waitFor();
      assert.equal(await menu.isVisible(),false);
      assert.equal(await candidates.locator('.session-completion-pick:disabled').count(),1);
      const bounds=await candidates.evaluate(element=>{const rect=element.getBoundingClientRect();return {left:rect.left,right:rect.right,top:rect.top,bottom:rect.bottom,chatTop:document.querySelector('.session-chat-body').getBoundingClientRect().top,width:innerWidth,height:innerHeight};});
      await capture(`composer-${width}`);
      assert(bounds.top>=Math.max(0,bounds.chatTop)&&bounds.bottom<=bounds.height&&bounds.left>=0&&bounds.right<=bounds.width,JSON.stringify(bounds));
      const close=candidates.getByRole('button',{name:'关闭输入候选'});
      assert(await close.evaluate(element=>{const rect=element.getBoundingClientRect();return element.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2));}),'Candidate close button must not be covered');
      await activate(close);
      await activate(menuPage.locator('.session-compose-model'));
      await menuPage.getByRole('button',{name:'test-model',exact:false}).waitFor();
      const modelBounds=await geometry();
      assert(Math.abs(modelBounds.right-(modelBounds.composerRight-9))<=1,JSON.stringify(modelBounds));
      await activate(attach);await assertAnchored();
      await activate(attach);
      const menuInput=menuPage.locator('.session-composer textarea');
      await menuInput.fill('检查 当前项目');await menuInput.evaluate(input=>input.setSelectionRange(3,3));
      await activate(attach);await activate(menuPage.getByRole('button',{name:'选择技能',exact:true}));
      await activate(candidates.getByRole('button',{name:'$测试技能',exact:false}));
      assert.equal(await menuInput.inputValue(),'检查 $测试技能 当前项目');
      assert.equal(await menuPage.locator('.session-draft-images > *').count(),0);
      assert.deepEqual(await menuPage.evaluate(()=>{const s=document.querySelector('agentbot-workspace').sessions;return s.images('task-a').map(item=>item.skill.name);}),['测试技能']);
      await capture(`composer-inline-skill-${width}`);
      await menuInput.fill('@测试');
      await candidates.getByRole('button',{name:'@测试技能',exact:false}).waitFor();
      await capture(`composer-at-candidates-${width}`);
      await activate(candidates.getByRole('button',{name:'@测试技能',exact:false}));
      assert.equal(await menuInput.inputValue(),'@测试技能 ');
      assert.equal(await menuPage.locator('.session-draft-images > *').count(),0);
      assert.deepEqual(await menuPage.evaluate(()=>{const s=document.querySelector('agentbot-workspace').sessions;return s.images('task-a').map(item=>item.skill.name);}),['测试技能']);
      await capture(`composer-at-skill-${width}`);
      assert(await menuPage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    } finally {await menuContext.close();}
  }
  // Skill details use local-file previews, including skills outside the task project.
  for(const [width,height] of [[1280,800],[390,844]]) for(const [task,skill] of [['task-a',skills[0]],['task-a',skills[2]],['task-projectless',skills[2]]]) {
    const mobile=width<950,previewContext=await browser.newContext({viewport:{width,height},isMobile:mobile,hasTouch:mobile});
    try {
      const previewPage=await previewContext.newPage(),responses=[];
      previewPage.on('pageerror',error=>errors.push(String(error)));
      previewPage.on('response',response=>{if(new URL(response.url()).searchParams.get('api')==='file') responses.push(response.status());});
      const activate=target=>mobile?target.tap():target.click();
      await previewPage.goto(`http://127.0.0.1:${local.port}${base}?task=${task}&pane=chat`);
      await activate(previewPage.locator('.session-composer .session-attach'));
      await activate(previewPage.getByRole('button',{name:'选择技能',exact:true}));
      await activate(previewPage.getByRole('button',{name:'查看 '+skill.name+' 的技能文件',exact:true}));
      const markdown=previewPage.locator('workspace-files .markdown-body');
      await markdown.getByRole('heading',{name:skill.name,exact:true}).waitFor();
      assert((await markdown.innerText()).includes('Review current changes.'));
      assert.equal(new URL(previewPage.url()).searchParams.get('entry'),'SKILL.md');
      assert.equal(await previewPage.getByText('读取文件失败： 文件路径无效。',{exact:false}).count(),0);
      assert(await previewPage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      await activate(previewPage.locator('.toggle-file-preview'));
      const code=previewPage.locator('workspace-files pre.code:not(.workspace-code-gutter)');
      await code.waitFor();assert((await code.innerText()).includes('# '+skill.name));
      await activate(previewPage.locator('.toggle-file-preview'));
      await markdown.getByRole('heading',{name:skill.name,exact:true}).waitFor();
      await previewPage.reload();
      await markdown.getByRole('heading',{name:skill.name,exact:true}).waitFor();
      await Promise.all([previewPage.waitForResponse(response=>new URL(response.url()).searchParams.get('api')==='file'),activate(previewPage.locator('.refresh-address'))]);
      await markdown.getByRole('heading',{name:skill.name,exact:true}).waitFor();
      const cdp=await previewContext.newCDPSession(previewPage),{targetInfo}=await cdp.send('Target.getTargetInfo');
      const screenshot=`.tmp/skill-preview-${width}-${task}-${skill.name}.png`;
      await promisify(execFile)('python',['tests/browser/capture.py',`ws://127.0.0.1:${debugPort}/devtools/page/${targetInfo.targetId}`,path.resolve(screenshot),String(width),String(height)],{windowsHide:true});
      await cdp.detach();
      assert(responses.length>0&&responses.every(status=>status===200||status===304),JSON.stringify(responses));
      skillPreviews.push({width,task,scope:skill.scope,rendered:true,source:true,reload:true,refresh:true,screenshot});
    } finally {await previewContext.close();}
  }
  // Permission command reuses settings; it does not start a model turn.
  await input.fill('/permissions');await input.press('Escape');await input.press('Enter');
  await page.getByRole('button',{name:'执行前确认 · confirm',exact:true}).click();
  await page.waitForFunction(()=>!document.querySelector('agentbot-workspace').sessions.pendingSettings.size);
  assert.equal(store.getSession('task-b').permissionMode,'confirm');
  // Disabled / removed skills block sending and stay visible for repair.
  await input.fill('@rev');await popup.getByRole('button',{name:'@review',exact:false}).waitFor();await input.press('Enter');
  catalog=[];
  await page.evaluate(()=>document.querySelector('agentbot-workspace').sessions.completions.open());
  await page.waitForFunction(()=>document.querySelector('agentbot-workspace').sessions.completions.catalog?.data?.skills.length===0);
  assert.equal(await page.locator('.session-composer .session-primary').isDisabled(),true);
  assert.equal(await page.locator('.session-composer-skill-error').isVisible(),true);
  assert((await page.locator('.session-composer-skill-error').innerText()).includes('@review'));
  assert.equal(await page.locator('.session-draft-images > *').count(),0);
  catalog=skills;
  await popup.getByRole('button',{name:'刷新技能'}).click();
  await popup.getByRole('button',{name:'关闭输入候选'}).click();
  await page.waitForFunction(()=>document.querySelector('agentbot-workspace').sessions.completions.catalog?.data?.skills.length===8);
  // Fork transfers only the captured draft; attachments added during the request survive on the source.
  await input.fill('$review Fork draft');
  await page.evaluate(()=>{void document.querySelector('agentbot-workspace').sessions.composerTaskAction('fork');});
  await page.waitForFunction(()=>document.querySelector('agentbot-workspace').sessions.pendingTurnActions.size===1);
  await page.evaluate(skill=>document.querySelector('agentbot-workspace').sessions.addDraftAttachments('task-b',[{skill}]),{name:skills[1].name,path:skills[1].path});
  assert(releaseFork);releaseFork();
  await page.waitForFunction(()=>document.querySelector('agentbot-workspace').sessions.task?.id==='branch');
  const drafts=await page.evaluate(()=>{const s=document.querySelector('agentbot-workspace').sessions;return {source:s.images('task-b').map(item=>item.skill.name),branch:s.images('branch').map(item=>item.skill.name),text:s.input.value};});
  assert.deepEqual(drafts,{source:['测试技能'],branch:['review'],text:'$review Fork draft'});
  await input.fill('/new $review Continue in a new task');await input.press('Enter');
  await page.waitForFunction(()=>Boolean(document.querySelector('agentbot-workspace').sessions.newDraft));
  assert.deepEqual(await page.evaluate(()=>{const s=document.querySelector('agentbot-workspace').sessions;return {text:s.input.value,skills:s.images(s.newDraft.id).map(item=>item.skill.name),source:s.images('branch').length};}),
    {text:'$review Continue in a new task',skills:['review'],source:0});
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({desktop:true,mobile:true,touchMenus:true,inlineSkills:true,atSkills:true,atLiteralBoundaries:true,atCrossTaskClipboard:true,cursorInsertion:true,partialCutPaste:true,menuLayouts,skillPreviews,commands:true,ime:true,clipboard:true,persistence:true,legacyDrafts:true,typedSend:true,permissions:true,invalidSkills:true,forkDraftRace:true,screenshots:menuLayouts.flatMap(({width})=>[`.tmp/composer-menu-${width}.png`,`.tmp/composer-${width}.png`,`.tmp/composer-inline-skill-${width}.png`,`.tmp/composer-at-candidates-${width}.png`,`.tmp/composer-at-skill-${width}.png`])}));
} catch(error) {
  for(const context of browser?.contexts() || []) for(const page of context.pages()) {
    console.error(await page.evaluate(async()=>{const s=document.querySelector('agentbot-workspace')?.sessions;return {url:location.href,task:s?.task?.id,images:s?.images(s?.task?.id),record:await s?.draftFiles.read('task-a'),failed:[...(s?.draftFiles.failed||[])],note:s?.chatError?.textContent,body:document.body.innerText.slice(-1800)};}).catch(()=>null));
  }
  console.error(errors);throw error;
} finally {
  releaseFork?.();await browser?.close();await viewer.close();store.close();fs.rmSync(root,{recursive:true,force:true});
}
