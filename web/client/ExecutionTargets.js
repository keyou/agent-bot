import {pairingForm,addressForm} from './LanPairing.js';
import {createElement, Pencil, Network, X, Laptop, Cloud, Search, Check, ChevronRight, ArrowLeft, RotateCw} from 'lucide';
import './execution-targets.css';

import {platform} from '../platform/PlatformServices.js';
const bridge = platform.targets;
const element = (tag,name,text) => {
  const node=document.createElement(tag);
  if (name) node.className=name;
  if (text) node.textContent=text;
  return node;
};
const icon = symbol => createElement(symbol,{width:18,height:18,'stroke-width':1.7});
function action(label,click,symbol) {
  const item=element('button','desktop-choice');
  item.type='button';
  if(symbol)item.append(icon(symbol));
  item.append(element('span',null,label)); item.onclick=click;
  return item;
}
export function bindDesktop(session) {
  if(!bridge || session.desktop) return;
  const self=bridge.context.target;
  const targets=element('details','desktop-tasks');
  const heading=element('summary',null,self.name+' · 其他设备的任务');
  const list=element('div');targets.append(heading,list);
  const switcher=action(self.name,()=>choose(session,switcher),self.remote?Cloud:Laptop);
  switcher.title='选择执行环境 · '+self.detail;
  switcher.setAttribute('aria-haspopup','dialog');
  switcher.classList.add('desktop-environment');
  session.desktop={switcher,targets};
  const unsubscribe=bridge.listen(command=>{
    if(session.disposed)return;
    if(command.type==='resume'){
      session.stream?.close();
      session.connect();
      void session.loadGroups(true);
      return;
    }
    if(command.type==='recent'){
      list.replaceChildren();
      for(const group of command.items){
        list.append(element('strong',null,group.target.name+' · '+group.target.detail));
        for(const task of group.tasks)list.append(action(task.title,()=>bridge.select(group.target.key,{task:task.id}).catch(e=>session.setChatError(e.message))));
      }
      targets.hidden=!command.items.length;
    } else if(command.type==='open'){
      if(command.task) { void session.choose(command.task);return; }
      const draft=session.newDraft ?? session.parkedDrafts.get(undefined);
      if(draft?.sending || draft && (draft.text?.trim() || session.images(draft.id).length || session.stashes.get(draft.id)?.length)){
        session.openNewTask(draft);
        if(command.text && draft.text!==command.text)session.setChatError('此设备已有草稿，已保留两端的原文。');
        return;
      }
      if(session.newDraft)session.leaveDraft(true);
      session.openNewTask({id:crypto.randomUUID(),request:crypto.randomUUID(),text:command.text||'',transferred:!!command.text});
    }
  });
  window.addEventListener('pagehide',unsubscribe,{once:true});
  bridge.ready();
}
export function displayTarget(session,draft) {
  if(!session.desktop)return;
  const {switcher}=session.desktop;
  switcher.disabled=!draft || !!draft.sending;
  switcher.title=(draft?'选择执行环境':'任务执行环境已固定')+' · '+bridge.context.target.detail;
  session.draftTools.hidden=false;
  session.draftTools.prepend(switcher);
}
export function desktopRecent(items) {
  if(bridge)bridge.recent(items.slice(0,16).map(item=>({id:item.id,title:(item.title||item.id).slice(0,160)})));
}
export function desktopActivity(session,activity) {
  if(bridge)bridge.activity({eventId:activity.eventId,id:activity.id,type:activity.type,
    reading:document.hasFocus() && !session.newDraft && activity.id===session.task?.id && session.app.dataset.pane==='chat'});
}
async function choose(session,anchor) {
  const draft=session.newDraft;
  if(!draft || draft.sending)return;
  const panel=element('dialog','desktop-environments');
  const header=element('div'),field=element('input'),results=element('section'),note=element('p');
  const redraw=()=>void refresh();
  field.placeholder='搜索执行环境';field.setAttribute('aria-label',field.placeholder);
  const back=action('',()=>{remote=false;render();},ArrowLeft);
  const reload=action('',redraw,RotateCw);
  reload.title='刷新设备';back.title='返回';
  header.append(back,icon(Search),field,reload);
  panel.append(header,results,note); document.body.append(panel);
  const rect=anchor.getBoundingClientRect();
  panel.style.left=Math.max(8,Math.min(rect.left,innerWidth-360))+'px';
  panel.style.bottom=Math.max(8,innerHeight-rect.top+8)+'px';
  panel.style.maxHeight=Math.max(150,rect.top-14)+'px';
  let pairing;
  panel.onclose=()=>{pairing?.dispose();panel.remove();if(waiting)bridge.cancel();};
  panel.onclick=e=>{
    const box=panel.getBoundingClientRect();
    if(e.target===panel && (e.clientX<box.left || e.clientX>box.right || e.clientY<box.top || e.clientY>box.bottom)) panel.close();
  };
  panel.showModal();field.focus();
  let remote=false,waiting=false,version=0,state;
  const select=async target=>{
    if(target.key===bridge.context.target.key)return panel.close();
    if(session.newDraft!==draft || draft.sending)return panel.close();
    const attached=session.images(draft.id).length || session.stashes.get(draft.id)?.length;
    if(attached && !confirm('附件、引用和暂存内容将留在原设备。只带上输入框中的文字切换到 '+target.name+'？'))return;
    try {
      for(const entry of results.children)entry.disabled=true;
      await bridge.select(target.key,{text:session.input.value});panel.close();
    } catch(e){render();note.textContent=e.message;}
  };
  const showForm=(target)=>{
    version++;
    header.hidden=results.hidden=true;
    note.textContent='';
    const leave=()=>{
      pairing.dispose();pairing=null;
      header.hidden=results.hidden=false;
      field.value='';field.focus();
      render();
    };
    const saved=()=>{leave();void refresh();};
    pairing=target?addressForm(bridge,target,note,saved,leave):pairingForm(bridge,note,saved,leave);
    note.before(pairing.form);
    pairing.form.querySelector('input').focus();
  };
  const render=()=>{
    if(!state || pairing || !panel.open)return;
    back.hidden=!remote;
    const query=field.value.toLowerCase().trim();
    results.replaceChildren();note.textContent=state.error||'';
    for(const target of state.targets){
      if(query ? ![target.name,target.detail].join(' ').toLowerCase().includes(query) : target.remote!==remote)continue;
      const item=action(target.name,()=>select(target),target.remote?Cloud:Laptop);
      item.disabled=!target.online;
      item.append(element('small',null,target.online?target.detail:'离线 · '+target.detail));
      if(target.key===bridge.context.target.key)item.append(icon(Check));
      if(target.lan && target.key!==bridge.context.target.key){
        const row=element('div','lan-target');
        const forget=action('',async()=>{
          try{await bridge.forgetLan(target.key);await refresh();}
          catch(error){note.textContent=error.message;}
        },X);
        forget.title='从本机移除配对记录';
        row.append(item);
        if(target.editableAddress&&bridge.updateLanAddress){
          const change=action('',()=>showForm(target),Pencil);
          change.title='更新局域网地址';
          change.setAttribute('aria-label',change.title);
          row.append(change);
        }
        row.append(forget);results.append(row);
      }else results.append(item);
    }
    if(bridge.pairLan&&!remote&&!query)results.append(action('配对局域网电脑',()=>showForm(),Network));
    if(!remote && (!query || !state.remoteAccess)){
      const item=action(state.remoteAccess?'远程设备':state.signedIn?'授权访问远程设备':'登录并选择远程设备',async()=>{
        if(!state.remoteAccess){
          if(waiting)return;
          waiting=true;note.textContent='请在系统浏览器中登录，按 Esc 取消';
          try {await bridge.login();}catch(e){note.textContent=e.message;return;}finally{waiting=false;}
        }
        remote=true;await refresh();
      },Cloud);
      item.append(icon(ChevronRight));results.append(item);
    }
    if(!results.childElementCount && !note.textContent)note.textContent='没有可用的执行环境';
  };
  async function refresh(){
    const generation=++version;
    note.textContent='正在刷新…';
    try{const next=await bridge.list();if(generation===version){state=next;render();}}
    catch(error){note.textContent=error.message;}
  }
  field.oninput=render;await refresh();
}
