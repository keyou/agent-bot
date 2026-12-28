import { workspaceClient } from '../web/client/WorkspaceClient.js';
import './workspace-composer.css';

export const composerCommands = [
  ['skills','选择技能','选择当前设备上已安装的技能'],
  ['model','模型','打开模型选择器'],
  ['thinking','思考强度','打开思考强度选择器'],
  ['permissions','权限模式','选择自动执行或执行前确认'],
  ['new','新建任务','沿用当前设置，保留草稿'],
  ['fork','创建分支','从最近已完成轮次分叉，不停止原任务'],
  ['queue','排队发送','等当前轮次结束后执行'],
  ['help','命令帮助','查看可用命令'],
];

export function composerTrigger(text, start, end = start) {
  if (start !== end) return;
  const prefix = text.slice(0,start);
  if (/^\s*\/[^\s/]*$/u.test(prefix)) return {kind:'commands',query:prefix.trimStart().slice(1),start:prefix.indexOf('/'),end:start};
  let fence, inline = 0;
  for (const line of prefix.split('\n')) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
    if (marker && !inline) {
      if (!fence) fence = marker[1];
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
      continue;
    }
    if (fence) continue;
    for (const match of line.matchAll(/\\.|`+/gu)) {
      if (match[0][0] !== '`') continue;
      if (!inline) inline = match[0].length;
      else if (inline === match[0].length) inline = 0;
    }
  }
  if (fence || inline) return;
  const skill = /(?:^|\s)([$@])([\p{L}_][\p{L}\p{N}_.:-]*|)$/u.exec(prefix);
  if (skill) return {kind:'skills',query:skill[2],sigil:skill[1],start:start-skill[2].length-1,end:start};
}

export const promptSkills = items => items.flatMap(item => item.skill ? [{name:item.skill.name,path:item.skill.path}] : []);
function inlineSkillToken(text,skill) {
  for (const sigil of ['$','@']) {
    const token = sigil+skill.name;
    for (let start = text.indexOf(token); start >= 0; start = text.indexOf(token,start+token.length)) {
      if (!/[\p{L}\p{N}_.:-]/u.test(text[start+token.length] || '') && composerTrigger(text,start+1)?.kind === 'skills') return token;
    }
  }
}
export const hasInlineSkill = (text,skill) => Boolean(inlineSkillToken(text,skill));
export function inlineSkillText(text,items) {
  const missing = [...new Set(promptSkills(items).filter(skill => !hasInlineSkill(text,skill)).map(skill => '$'+skill.name))];
  return missing.length ? missing.join(' ')+' '+text : text;
}
export const validSkill = skill => skill && typeof skill.name === 'string' && skill.name.length > 0 && skill.name.length <= 200
  && typeof skill.path === 'string' && skill.path.length > 0 && skill.path.length <= 4096
  && !/[\x00-\x1f\x7f]/u.test(skill.name+skill.path);
const scopeNames = {repo:'当前项目',user:'用户安装',system:'Agent 内置',admin:'设备共享'};
const scopeOrder = {repo:0,user:1,admin:2,system:3};
const node = (tag,cls,text) => {
  const element = document.createElement(tag);
  if (cls) element.className = cls;
  if (text !== undefined) element.textContent = text;
  return element;
};
const button = (text,click,cls) => {
  const control = node('button',cls,text); control.type = 'button'; control.onclick = click; return control;
};

export class ComposerCommands {
  constructor(session) {
    this.session = session;
    this.catalogs = new Map();
    this.recentKey = 'agentbot-workspace-skills:'+session.storageBase;
    try { this.recent = JSON.parse(localStorage.getItem(this.recentKey)) || []; } catch { this.recent = []; }
    if (!Array.isArray(this.recent)) this.recent = [];
  }
  mount(form,input) {
    this.events?.abort();
    const {signal} = this.events = new AbortController();
    this.popup = node('div','session-completions'); this.popup.hidden = true;
    this.popup.setAttribute('role','dialog'); this.popup.setAttribute('aria-label','输入候选');
    this.header = node('div','session-completion-header');
    this.heading = node('span');
    const refresh = this.refresh = button('↻',() => { this.load(true); },'session-completion-refresh');
    refresh.setAttribute('aria-label','刷新技能'); refresh.dataset.tooltip = '重新读取设备上的技能';
    const close = button('×',() => { this.close(); input.focus({preventScroll:true}); });
    close.setAttribute('aria-label','关闭输入候选'); close.dataset.tooltip = '关闭';
    this.header.append(this.heading,refresh,close);
    this.search = node('input','session-completion-search'); this.search.type = 'search';
    this.search.setAttribute('aria-label','搜索技能或命令'); this.search.placeholder = '搜索名称或描述';
    this.search.oninput = () => { this.index = 0; this.render(); };
    this.search.onkeydown = event => {
      if (event.key === 'Enter') event.preventDefault();
      if (!event.isComposing && event.keyCode !== 229) this.keydown(event);
    };
    this.list = node('div','session-completion-list'); this.list.id = 'composer-options-'+this.session.page;
    this.list.setAttribute('role','listbox'); this.list.setAttribute('aria-label','候选列表');
    this.note = node('div','session-completion-note'); this.note.setAttribute('role','status');
    this.popup.append(this.header,this.search,this.list,this.note); form.append(this.popup);
    this.skillNotice = node('div','session-composer-skill-error'); this.skillNotice.hidden = true;
    this.skillNotice.setAttribute('role','status'); form.append(this.skillNotice);
    input.setAttribute('aria-autocomplete','list');
    input.addEventListener('click',() => this.update(),{signal});
    input.addEventListener('keyup',event => { if (['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) this.update(); },{signal});
    document.addEventListener('pointerdown',event => {
      if (!form.contains(event.target)) this.close();
    },{signal});
    window.visualViewport?.addEventListener('resize',() => this.fit(),{signal});
    window.addEventListener('resize',() => this.fit(),{signal});
  }
  dispose() { this.events?.abort(); this.close(); this.catalogs.clear(); }
  context() {
    const s = this.session, draft = s.newDraft, task = draft ?? s.task;
    if (!task?.agent) return;
    const params = draft ? {agent:draft.agent,directory:draft.directory} : {task:task.id};
    return {key:JSON.stringify([s.connectionEpoch,s.csrf,task.id,task.agent,draft?.directory ?? task.project?.root]),params,task};
  }
  get active() { return Boolean(this.mode && !this.popup?.hidden); }
  update() {
    const s = this.session, input = s.input, context = this.context();
    if (this.unknownText !== undefined && input?.value !== this.unknownText) { this.unknownText = undefined; s.setChatError(''); }
    if (!this.popup || !context || input.disabled || s.composer.hidden || s.composing) { this.close(false); return; }
    if (this.scope !== context.key) {
      this.close(false); this.scope = context.key; this.catalog = undefined; this.blocked = false;
    }
    const selected = promptSkills(s.images(context.task.id));
    if (selected.length && !this.catalog) this.load();
    const issue = workspaceClient.capabilityIssue('skills');
    this.blocked = selected.length > 0 && Boolean(issue || !this.catalog?.data || this.catalog.error
      || selected.some(skill => !this.catalog.data.skills.some(item => item.enabled && item.path === skill.path && item.name === skill.name)));
    const invalid = selected.filter(skill => issue || this.catalog?.error || (this.catalog?.data
      && !this.catalog.data.skills.some(item => item.enabled && item.path === skill.path && item.name === skill.name)));
    this.skillNotice.hidden = !invalid.length;
    this.skillNotice.textContent = invalid.length ? '技能 '+invalid.map(skill => inlineSkillToken(input.value,skill) || '$'+skill.name).join('、')+' 不可用，请在输入框中删除或重新选择。' : '';
    if (this.manual) return this.render();
    const trigger = composerTrigger(input.value,input.selectionStart,input.selectionEnd);
    const fingerprint = JSON.stringify([context.key,input.value,input.selectionStart]);
    if (!trigger || this.dismissed === fingerprint || document.activeElement !== input) { this.close(false); return; }
    if (this.trigger?.start !== trigger.start || this.trigger?.query !== trigger.query || this.trigger?.sigil !== trigger.sigil || this.mode !== trigger.kind) this.index = 0;
    this.trigger = trigger; this.mode = trigger.kind;
    if (this.mode === 'skills' && !this.catalog) this.load();
    this.render();
  }
  inputChanged() {
    const s = this.session, task = (s.newDraft ?? s.task)?.id;
    if (!task || s.composing) return;
    const items = s.images(task), keep = items.filter(item => !item.skill || hasInlineSkill(s.input.value,item.skill));
    if (keep.length !== items.length) s.replaceImages(task,keep);
  }
  restoreSkills() {
    const s = this.session, task = (s.newDraft ?? s.task)?.id;
    if (!task || s.composing || s.loadingDraftFiles.has(task)) return;
    const input = s.input, text = inlineSkillText(input.value,s.images(task));
    if (text === input.value) return;
    const offset = text.length-input.value.length, start = input.selectionStart, end = input.selectionEnd;
    input.value = text; input.setSelectionRange(start+offset,end+offset);
    if (s.newDraft) { s.newDraft.text = text; s.saveNewTaskDraft(); }
    else s.setDraft(task,text);
  }
  load(force = false) {
    const context = this.context();
    if (!context) return;
    const issue = workspaceClient.capabilityIssue('skills');
    if (issue) { this.catalog = {error:issue}; this.render(); return; }
    const cached = this.catalogs.get(context.key);
    if (!force && cached) { this.catalog = cached; return; }
    const entry = this.catalog = {loading:true};
    this.catalogs.set(context.key,entry);
    if (this.catalogs.size > 12) this.catalogs.delete(this.catalogs.keys().next().value);
    void this.session.fetch('/skills',{params:{...context.params,refresh:force ? 1 : undefined},timeout:30_000}).then(data => {
      entry.data = data;
    }).catch(error => { entry.error = error.message; }).finally(() => {
      entry.loading = false;
      if (!this.session.disposed && context.key === this.context()?.key && this.catalog === entry) {
        this.session.updateComposer(); this.render();
      }
    });
    this.render();
  }
  open(kind = 'skills') {
    this.session.closeSettingsMenu();
    this.scope = this.context()?.key; this.manual = true; this.mode = kind;
    this.trigger = undefined; this.index = 0; this.search.value = '';
    if (kind === 'skills') this.load(true);
    this.render(); this.search.focus({preventScroll:true});
    this.session.suggestions.update(); this.session.suggestions.prediction.pause();
  }
  close(dismiss = true) {
    if (dismiss) {
      const s = this.session;
      this.dismissed = JSON.stringify([this.context()?.key,s.input?.value,s.input?.selectionStart]);
    }
    this.mode = this.manual = this.trigger = undefined;
    if (this.popup) this.popup.hidden = true;
    this.session.input?.setAttribute('aria-expanded','false');
    this.session.input?.removeAttribute('aria-activedescendant');
    this.session.input?.removeAttribute('aria-controls');
  }
  render() {
    if (!this.popup || !this.mode) return;
    const s = this.session, skills = this.mode === 'skills', query = (this.manual ? this.search.value : this.trigger?.query || '').toLowerCase();
    const selected = promptSkills(s.images((s.newDraft ?? s.task)?.id));
    const latestOnly = s.task?.capabilities?.forkLatestOnly;
    const forkDisabled = s.newDraft || !s.task?.id || s.task.ephemeral || s.task.capabilities?.fork === false
      || (latestOnly && (s.task.status === 'closed' || !s.head || s.headStatus !== 'completed'));
    const issue = workspaceClient.capabilityIssue(skills ? 'skills' : 'composer-commands');
    const entries = skills ? [...(this.catalog?.data?.skills || [])].sort((a,b) => {
      const recent = item => this.recent.indexOf(JSON.stringify([this.context()?.task.agent,item.path]));
      const ar = recent(a), br = recent(b);
      return (ar < 0 ? Infinity : ar)-(br < 0 ? Infinity : br) || (scopeOrder[a.scope] ?? 4)-(scopeOrder[b.scope] ?? 4) || a.name.localeCompare(b.name);
    }).map(skill => ({label:(this.trigger?.sigil || '$')+skill.name,description:[!skill.enabled ? '已禁用' : selected.some(item => item.path === skill.path) ? '已添加' : '',skill.description].filter(Boolean).join(' · '),source:scopeNames[skill.scope] || skill.scope,
      disabled:!skill.enabled || selected.some(item => item.path === skill.path),skill}))
      : composerCommands.map(([command,label,description]) => ({label:'/'+command,
        description:label+' · '+(command === 'fork' && latestOnly ? '仅可从已成功完成的最后一轮创建分支' : description),command,
        disabled:(command === 'fork' && Boolean(forkDisabled)) || (command === 'queue' && Boolean(s.newDraft))}));
    this.choices = issue ? [] : entries.filter(item => (item.label+' '+item.description+' '+(item.source || '')).toLowerCase().includes(query));
    this.index = Math.max(0,Math.min(this.index || 0,this.choices.length-1));
    const fingerprint = JSON.stringify([this.mode,this.manual,query,this.choices,issue,this.catalog?.loading,this.catalog?.error]);
    if (fingerprint !== this.rendered) {
      this.rendered = fingerprint;
      this.heading.textContent = skills ? '技能 · '+(this.context()?.task.agent || '')+' · 当前设备' : '命令';
      this.refresh.hidden = !skills; this.refresh.disabled = Boolean(this.catalog?.loading);
      this.search.hidden = !this.manual;
      this.list.replaceChildren(...this.choices.map((item,index) => {
        const row = node('div','session-completion-option'); row.id = this.list.id+'-'+index;
        row.setAttribute('role','option'); row.setAttribute('aria-disabled',String(Boolean(item.disabled)));
        const pick = button('',() => this.pick(index),'session-completion-pick'); pick.tabIndex = -1; pick.disabled = item.disabled;
        const title = node('span','session-completion-title',item.label);
        if (item.source) title.append(node('small',null,item.source));
        pick.append(title,node('span','session-completion-description',item.description)); row.append(pick);
        if (item.skill) {
          row.title = item.skill.path;
          const detail = button('ⓘ',() => void this.preview(item.skill),'session-completion-detail');
          detail.setAttribute('aria-label','查看 '+item.skill.name+' 的技能文件'); detail.dataset.tooltip = item.skill.path;
          row.append(detail);
        }
        row.onpointerdown = event => { if (event.pointerType === 'mouse') event.preventDefault(); };
        row.onpointermove = () => { this.index = index; this.highlight(); };
        return row;
      }));
      this.note.textContent = issue || (skills && this.catalog?.loading ? '正在读取设备上的技能…' : skills && this.catalog?.error
        ? '读取失败：'+this.catalog.error : !this.choices.length ? (query ? '没有匹配项' : '当前 Agent 没有可用技能')
          : skills && this.catalog?.data?.errors?.length ? this.catalog.data.errors.length+' 个技能读取失败，可刷新重试'
            : '↑↓ 选择 · Enter / Tab 确认 · Esc 关闭');
    }
    this.popup.hidden = false;
    s.input.setAttribute('aria-expanded','true'); s.input.setAttribute('aria-controls',this.list.id);
    this.highlight(); this.fit();
  }
  fit() {
    if (!this.active) return;
    const bounds = this.session.composer.getBoundingClientRect();
    const top = Math.max(window.visualViewport?.offsetTop || 0,this.session.body?.getBoundingClientRect().top || 0);
    this.popup.style.maxHeight = Math.max(100,Math.min(360,bounds.top-top-8))+'px';
  }
  highlight() {
    for (const [index,row] of [...this.list.children].entries()) row.setAttribute('aria-selected',String(index === this.index));
    const row = this.list.children[this.index];
    if (row) this.session.input.setAttribute('aria-activedescendant',row.id);
  }
  keydown(event) {
    if (!this.active || event.isComposing || this.session.composing || event.keyCode === 229) return false;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.close(); this.session.input.focus({preventScroll:true}); return true; }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault(); const count = this.choices?.length || 0;
      if (count) this.index = ((this.index || 0)+(event.key === 'ArrowDown' ? 1 : -1)+count)%count;
      this.highlight(); this.list.children[this.index]?.scrollIntoView({block:'nearest'}); return true;
    }
    if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey) {
      event.preventDefault(); this.pick(this.index); return true;
    }
    return false;
  }
  replaceTrigger(value = '') {
    const input = this.session.input;
    if (this.trigger) input.setRangeText(value,this.trigger.start,this.trigger.end,'end');
    this.close(false); input.dispatchEvent(new Event('input',{bubbles:true}));
  }
  pick(index) {
    const item = this.choices?.[index];
    if (!item || item.disabled) return;
    const s = this.session;
    if (item.skill) {
      const input = s.input, start = this.trigger?.start ?? input.selectionStart, end = this.trigger?.end ?? input.selectionEnd;
      const value = (start && !/\s/u.test(input.value[start-1]) ? ' ' : '')+(this.trigger?.sigil || '$')+item.skill.name
        + (/\s/u.test(input.value[end] || '') ? '' : ' ');
      if (input.value.length-end+start+value.length > input.maxLength) { s.setChatError('输入内容过长，请先缩短消息。'); return; }
      input.setRangeText(value,start,end,'end'); this.close(false); this.inputChanged();
      s.addDraftAttachments(s.annotationTask(),[{skill:{name:item.skill.name,path:item.skill.path}}]);
      input.dispatchEvent(new Event('input',{bubbles:true}));
      input.focus({preventScroll:true}); return;
    }
    if (['new','fork','queue'].includes(item.command)) {
      if (this.trigger) this.replaceTrigger('/'+item.command+' ');
      else { this.close(false); s.input.value = '/'+item.command+' '+s.input.value; s.input.dispatchEvent(new Event('input',{bubbles:true})); }
      s.input.focus({preventScroll:true});
      if (item.command !== 'queue') s.setChatError('再次按 Enter '+(item.command === 'new' ? '新建任务' : '创建分支')+'。');
      return;
    }
    this.replaceTrigger(); this.execute(item.command);
  }
  beforeSubmit() {
    const s = this.session, text = s.input.value;
    if (this.plainText === text) { this.plainText = undefined; return false; }
    const command = /^\s*\/([^\s]+)(?:\s+|$)/u.exec(text);
    if (!command) return false;
    const name = command[1].toLowerCase();
    if (/^q(?:u(?:e(?:u(?:e)?)?)?)?$/u.test(name)) return false;
    if (!composerCommands.some(item => item[0] === name)) {
      this.unknownText = text;
      s.setChatError('未知命令 /'+command[1]+'。');
      const send = button('作为普通文本发送',() => {
        if (s.input.value !== text) return;
        this.plainText = text; s.setChatError(''); s.submit('send');
      },'session-quiet');
      s.chatError.append(' ',send); return true;
    }
    this.close(false); s.input.value = text.slice(command[0].length); s.input.dispatchEvent(new Event('input',{bubbles:true}));
    this.execute(name); return true;
  }
  execute(command) {
    const s = this.session;
    s.setChatError('');
    if (command === 'skills' || command === 'help') { this.open(command === 'skills' ? 'skills' : 'commands'); return; }
    if (command === 'model' || command === 'thinking') { s.openTaskSettings(command); return; }
    if (command === 'permissions') { void s.openPermissions(); return; }
    if (command === 'new' || command === 'fork') void s.composerTaskAction(command);
  }
  async preview(skill) {
    const context = this.context();
    if (!context) return;
    try {
      await this.session.fetch('/skills',{params:{...context.params,entry:skill.path}});
      if (context.key !== this.context()?.key) return;
      this.close();
      this.session.app.openChatFile(skill.path,'file');
    } catch (error) { this.session.setChatError(error.message); }
  }
  sent(items,agent = this.context()?.task.agent) {
    for (const skill of promptSkills(items)) {
      const key = JSON.stringify([agent,skill.path]); this.recent = [key,...this.recent.filter(item => item !== key)].slice(0,30);
    }
    try { localStorage.setItem(this.recentKey,JSON.stringify(this.recent)); } catch {}
  }
}
