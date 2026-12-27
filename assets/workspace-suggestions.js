import { ChevronDown, CirclePlay, createElement, Keyboard, SlidersHorizontal, TextCursorInput, WandSparkles } from 'lucide';
import { InputPrediction } from './workspace-input-prediction.js';
import { apiCatalog, responsesSettings } from './workspace-responses.js';
import { WORKSPACE_NATIVE_AGENT } from '../src/protocol/WorkspaceContract.js';
import { workspaceClient } from '../web/client/WorkspaceClient.js';

const node = (tag, text) => {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  return el;
};

const compact = new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:1});
const count = n => n >= 100000 ? compact.format(n) : n.toLocaleString('en-US');
const duration = ms => ms < 1000 ? Math.round(ms)+' ms' : (ms/1000).toFixed(2)+' s';

function example(inline) {
  const hint = node('div'), copy = node('p'), toggle = node('button');
  hint.className = 'workspace-example';
  copy.className = 'workspace-account-hint';
  copy.append(node('span',inline ? '写到一半时，帮你补全后半句。' : '每轮对话结束后，建议你接下来可以问什么。'));
  toggle.type = 'button';
  toggle.setAttribute('aria-expanded','false');
  toggle.setAttribute('aria-label',(inline ? '输入预测' : '下一步推荐')+'示例');
  toggle.append(createElement(CirclePlay),'示例');
  copy.append(toggle);
  const demo = node('div'), line = node('div');
  demo.className = 'workspace-example-demo';
  demo.hidden = true;
  demo.append(node('small',inline ? '正在输入' : '助手：桌面端已验证，手机端还没测试。'));
  const suggestion = node('span',inline ? '移到标题右侧' : '也在手机上试一下。');
  line.append(inline ? '把搜索框' : '',suggestion,node('kbd','Tab'));
  demo.append(line);
  toggle.onclick = () => {
    demo.hidden = !demo.hidden;
    toggle.setAttribute('aria-expanded',String(!demo.hidden));
  };
  hint.append(copy,demo);
  return hint;
}

function statistics(feature,read) {
  const row = node('dl');
  row.className = 'workspace-draft-stats';
  row.setAttribute('aria-label','本机累计统计');
  const cells = ['执行次数','采纳率','平均耗时','非缓存 Token'].map(label => {
    const cell = node('div'), value = node('dd','—');
    cell.append(node('dt',label),value);
    row.append(cell);
    return (text,title) => { value.textContent = text; cell.title = title; };
  });
  void read('/draft-statistics').then(data => {
    const {executions=0,generated=0,accepted=0,elapsedMs=0,completed=0,tokens=0,reported=0} = data[feature] ?? {};
    cells[0](count(executions),'本机累计执行 '+executions+' 次，生成有效内容 '+generated+' 次');
    cells[1](generated ? parseFloat((accepted*100/generated).toFixed(1))+'%' : '—',
      '已采纳 '+accepted+' 次 / 有效生成 '+generated+' 次');
    cells[2](completed ? duration(elapsedMs/completed) : '—','已完成 '+completed+' 次，不含失败和中断');
    cells[3](reported ? (reported < executions ? '≥ ' : '')+count(tokens) : '—',
      '非缓存输入与输出合计 '+(reported ? tokens.toLocaleString('en-US') : '未知')+'，'+reported+' / '+executions+' 次返回用量');
  }).catch(() => { row.title = '统计暂不可用'; });
  return row;
}

export class DraftSuggestions {
  constructor(session) {
    this.session = session;
    this.settings = {enabled:false};
    this.prediction = new InputPrediction(session);
    this.watch(this,'draft-suggestion');
    this.watch(this.prediction,'input-prediction');
  }

  watch(feature, capability) {
    feature.issue = workspaceClient.capabilityIssue(capability);
    feature.unwatch = workspaceClient.watchCapability(capability,issue => {
      feature.issue = issue;
      if (issue) feature.clear();
      else if (this.session.csrf) feature.restore();
      feature.refreshAvailability?.();
    });
  }

  dispose() {
    for (const feature of [this,this.prediction]) {
      feature.unwatch();
      feature.clear();
    }
  }

  get enabled() {
    return !this.issue && this.settings.enabled &&
      !(this.settings.agent === WORKSPACE_NATIVE_AGENT && workspaceClient.capabilityIssue('draft-responses'));
  }

  renderSettings(dialog, effortLabel, addPage) {
    if (!this.session.csrf) return;
    const controller = new AbortController(), requests = new Map();
    dialog.addEventListener('close',() => controller.abort(),{once:true});
    // Both sections can request the same catalog. Share only within this dialog.
    const read = (route,params) => {
      const key = JSON.stringify([route,params]);
      if (!requests.has(key)) {
        const promise = this.session.fetch(route,{params,signal:controller.signal,timeout:60_000});
        requests.set(key,promise);
        void promise.catch(() => requests.delete(key));
      }
      return requests.get(key);
    };
    const region = document.createDocumentFragment();
    const apis = responsesSettings(region,this.session,read,id => {
      for (const feature of [this,this.prediction]) {
        if (id && feature.settings.agent === WORKSPACE_NATIVE_AGENT && feature.settings.provider === id) {
          feature.clear();
          if (feature === this) {
            for (const page of this.session.taskPages.values()) delete page.data.draftSuggestion;
          }
          feature.restore();
        }
        feature.refreshAvailability?.();
      }
    },id => dialog.dispatchEvent(new CustomEvent('responses-catalog',{detail:id})),controller.signal);
    const input = addPage('input',Keyboard,'智能输入');
    this.renderSection(dialog,effortLabel,this,read,apis,input);
    this.renderSection(dialog,effortLabel,this.prediction,read,apis,input);
    const note = node('p','开启后，所选模型会收到相关对话或草稿，并消耗模型额度。');
    note.className = 'workspace-account-hint workspace-model-notice';
    const stats = node('section');
    stats.className = 'workspace-input-usage';
    stats.append(node('h4','智能输入使用统计'));
    const issue = workspaceClient.capabilityIssue('draft-statistics');
    if (issue) stats.append(node('p',issue));
    else stats.append(node('strong','下一步推荐'),statistics('suggestion',read),
      node('strong','输入预测'),statistics('prediction',read));
    const advanced = addPage('advanced',SlidersHorizontal,'高级设置');
    advanced.append(region);
    input.append(note,stats);
  }

  renderSection(dialog, effortLabel, feature, read, apis, input) {
    const inline = feature === this.prediction;
    const name = inline ? '输入预测' : '下一步推荐';
    const section = node('section'), title = node('label'), enabled = node('input');
    section.className = 'workspace-suggestion-settings';
    section.setAttribute('aria-label',name);
    title.className = 'workspace-suggestion-heading';
    enabled.type = 'checkbox';
    enabled.setAttribute('role','switch');
    enabled.setAttribute('aria-label',name);
    const icon = createElement(inline ? TextCursorInput : WandSparkles);
    icon.setAttribute('aria-hidden','true');
    const status = node('span');
    status.setAttribute('role','status');
    title.append(icon,node('strong',name),status,enabled);
    const hint = example(inline);
    const fields = node('div'), picker = node('button'), summary = node('span');
    fields.className = 'workspace-suggestion-controls';
    picker.type = 'button';
    picker.className = 'workspace-suggestion-model';
    picker.setAttribute('aria-haspopup','dialog');
    picker.setAttribute('aria-expanded','false');
    picker.append(summary,createElement(ChevronDown));
    fields.append(picker);
    const images = node('input');
    if (inline) {
      const label = node('label');
      label.className = 'workspace-prediction-images';
      images.type = 'checkbox'; images.setAttribute('aria-label','图片理解');
      images.onchange = () => commit(feature.settings);
      label.append(images,node('span','图片理解'),node('small','允许模型参考草稿里的图片'));
      fields.append(label);
    }
    const grant = this.session.csrf;
    let changed = false;
    const commit = next => {
      if (feature.issue) return;
      const settings = inline ? {...next,images:images.checked} : next;
      if (inline) feature.editing = true;
      feature.clear();
      if (!inline) for (const page of this.session.taskPages.values()) delete page.data.draftSuggestion;
      changed = true;
      feature.settings = settings;
      // Keep fast Agent/model/effort changes in order, even on a slow connection.
      feature.saving = Promise.resolve(feature.saving).then(async () => {
        if (feature.issue || grant !== this.session.csrf || feature.settings !== settings) return;
        try {
          await this.session.fetch(inline ? '/input-prediction-settings' : '/draft-suggestion-settings',{body:settings});
        } catch {
          if (feature.settings !== settings || grant !== this.session.csrf) return;
          feature.settings = {enabled:false};
          enabled.checked = false;
          fields.hidden = true;
          status.textContent = '保存失败，请重试';
          if (!dialog.open) this.session.setChatError('未能保存'+name+'设置，请重试。');
        }
      });
    };
    let closePicker, revision = 0, renderedSettings;
    const display = ({text,imagesDisabled,parts}) => {
      picker.removeAttribute('aria-busy');
      if (summary.textContent !== text || !!summary.querySelector('s') !== !!parts) {
        if (parts) summary.replaceChildren(parts[0],node('s',parts[1]),parts[2]);
        else summary.textContent = text;
        picker.title = text+(parts ? '（不可用）' : '');
        picker.setAttribute('aria-label',name+'模型：'+picker.title);
      }
      images.disabled = imagesDisabled;
    };
    const refresh = async () => {
      const saved = renderedSettings = feature.settings;
      enabled.disabled = !!feature.issue;
      enabled.checked = !feature.issue && saved.enabled;
      images.checked = !!saved.images;
      fields.hidden = !enabled.checked;
      status.textContent = feature.issue;
      if (fields.hidden) return;
      if (saved.agent === WORKSPACE_NATIVE_AGENT) {
        const showApi = (apiName,unavailable) => {
          const parts = ['AgentBot · '+(apiName || 'Responses API')+' · ',saved.model,
            ' · '+(saved.thinking ? effortLabel(saved.thinking) : '接口默认')];
          display({text:parts.join(''),imagesDisabled:!apiName,parts:unavailable ? parts : undefined});
        };
        if (feature.apiSummary?.id === saved.provider && feature.apiSummary.grant === grant)
          showApi(feature.apiSummary.name,feature.apiSummary.unavailable === saved.model);
        else picker.setAttribute('aria-busy','true');
        const api = (await apis()).find(entry => entry.id === saved.provider);
        if (renderedSettings !== saved || grant !== this.session.csrf || !dialog.open) return;
        const unavailable = !api?.models.includes(saved.model) || api.unavailable?.includes(saved.model) ? saved.model : undefined;
        if (api) feature.apiSummary = {id:api.id,name:api.name,grant,unavailable};
        showApi(api?.name,unavailable);
        if (unavailable)
          status.textContent = workspaceClient.capabilityIssue('draft-responses') || '接口或模型不可用，请重选';
        return;
      }
      if (!saved.agent) return display({text:'跟随当前任务 · 最低可用',imagesDisabled:false});
      // Keep only the last resolved label and image capability, not the live model catalog.
      const key = JSON.stringify([saved.agent,saved.provider,saved.model,saved.thinking]);
      const cached = feature.modelSummary;
      const known = cached?.grant === grant && cached.key === key;
      if (known) display(cached);
      else {
        summary.textContent = picker.title = '';
        picker.setAttribute('aria-label',name+'模型');
        picker.setAttribute('aria-busy','true');
        images.disabled = true;
      }
      const [list,catalog] = await Promise.all([
        read('/task-agents'), read('/draft-settings',{agent:saved.agent,provider:saved.provider}),
      ]).catch(() => []);
      if (feature.issue || renderedSettings !== saved || this.session.csrf !== grant || !dialog.open) return;
      // A workspace sync can replace the settings object while the catalog is loading.
      if (feature.settings !== saved) return refresh();
      const agent = list?.agents.find(item => item.name === saved.agent);
      const provider = catalog?.providers?.find(item => item.id === saved.provider);
      const model = catalog?.models.find(item => item.id === saved.model);
      const text = [agent?.title || saved.agent,
        (!catalog || catalog.providers?.length > 1) && (provider?.displayName || saved.provider),
        model?.displayName || saved.model || '默认模型',saved.thinking ? effortLabel(saved.thinking) :
          model?.supportedReasoningEfforts?.length === 0 ? undefined : '最低可用'].filter(Boolean).join(' · ');
      if (!catalog) {
        if (!known) display({text,imagesDisabled:true});
        status.textContent = '读取失败，请重试';
        return;
      }
      feature.modelSummary = {grant,key,text,imagesDisabled:!model?.inputModalities?.includes('image')};
      display(feature.modelSummary);
      if (saved.provider && catalog.provider !== saved.provider || saved.model && !model)
        status.textContent = '模型不可用，请重选';
    };
    picker.onclick = () => {
      if (feature.issue) return;
      if (closePicker) { closePicker(true,true); return; }
      const saved = feature.settings, version = ++revision;
      status.textContent = '';
      closePicker = this.openPicker(dialog,picker,saved,read,apis,async (selection,pending) => {
        closePicker = undefined;
        if (!selection) return;
        // Dismissal can precede the default model for a newly chosen Agent or Provider.
        if (selection.agent && !selection.model) {
          const data = await pending?.catch(() => undefined);
          if (version !== revision || grant !== this.session.csrf || feature.settings !== saved || !dialog.open) return;
          const model = data?.models.find(item => item.id === data.model) ?? data?.models.find(item => item.isDefault) ?? data?.models.find(item => !item.unavailable);
          if (!model) { status.textContent = '未能加载模型，已保留原设置'; return; }
          selection.provider = data.provider;
          selection.model = model.id;
          if (!model.supportedReasoningEfforts?.some(item => item.value === selection.thinking)) selection.thinking = undefined;
        }
        if (['agent','provider','model','thinking'].every(key => selection[key] === saved[key])) return;
        commit({enabled:true,...selection});
        void refresh();
      });
    };
    enabled.onchange = () => { commit({...feature.settings,enabled:enabled.checked}); void refresh(); };
    section.append(title,hint,fields);
    input.append(section);
    const refreshAvailability = feature.refreshAvailability = () => {
      ++revision;
      closePicker?.(false,false);
      void refresh();
    };
    dialog.addEventListener('responses-catalog',event => {
      if (feature.settings.agent === WORKSPACE_NATIVE_AGENT && feature.settings.provider === event.detail) void refresh();
    });
    dialog.addEventListener('close',async () => {
      if (feature.refreshAvailability === refreshAvailability) feature.refreshAvailability = undefined;
      closePicker?.(false,true);
      if (changed) {
        await feature.saving;
        if (inline) feature.editing = false;
        if (this.session.csrf === grant) feature.restore();
      }
    },{once:true});
    void refresh();
  }

  openPicker(dialog,anchor,saved,read,apis,done) {
    const session = this.session, grant = session.csrf;
    const menu = node('div');
    menu.className = 'session-settings-picker workspace-suggestion-picker';
    menu.setAttribute('role','dialog');
    menu.tabIndex = -1;
    menu.popover = 'manual';
    dialog.append(menu);
    const events = new AbortController(), {signal} = events;
    const current = () => !signal.aborted && session.csrf === grant && !session.disposed;
    const draft = {...saved,follow:!saved.agent};
    let changed = false, pending;
    const close = (focus,apply) => {
      if (signal.aborted) return;
      const save = current() && changed && apply;
      events.abort();
      menu.remove();
      anchor.setAttribute('aria-expanded','false');
      if (focus) anchor.focus({preventScroll:true});
      const {agent,provider,model,thinking} = draft;
      void done(!save ? undefined : draft.follow ? {} : {agent,provider,model,thinking},pending);
    };
    // A top-layer menu stays anchored without resizing or scrolling the settings dialog.
    const position = () => {
      const rect = anchor.getBoundingClientRect();
      const below = window.innerHeight-rect.bottom, above = rect.top;
      const down = below >= above;
      Object.assign(menu.style,{left:rect.left+'px',width:rect.width+'px',
        top:down ? rect.bottom+4+'px' : 'auto',bottom:down ? 'auto' : window.innerHeight-rect.top+4+'px',
        maxHeight:Math.max(80,Math.max(below,above)-14)+'px'});
    };
    position();
    dialog.addEventListener('scroll',position,{signal});
    window.addEventListener('resize',position,{signal});
    menu.showPopover?.();
    const view = session.bindSettingsMenu({menu,anchor,events},'模型设置',current,close);
    void Promise.all([read('/task-agents').catch(() => ({agents:[]})),apis()]).then(([{agents,defaultAgent},connections]) => {
      if (!current()) return;
      if (!agents.length && !connections.length) { view.showNote('没有可用的 Agent。',true); return; }
      const task = session.newDraft ?? session.task;
      const active = agents.some(item => item.name === task?.agent) ? task : undefined;
      view.follow = {agent:active?.agent || defaultAgent || agents[0]?.name,provider:active?.provider,model:active?.model};
      view.nativeAgent = connections.length ? WORKSPACE_NATIVE_AGENT : undefined;
      draft.agents = connections.length ? [{name:WORKSPACE_NATIVE_AGENT,title:'AgentBot（内置）'},...agents] : agents;
      if (draft.follow || !draft.agents.some(item => item.name === draft.agent)) Object.assign(draft,view.follow);
      const reload = session.mountDraftModelPicker(view,draft,'model',follow => {
        changed = true;
        draft.follow = !!follow;
      },(agent,provider) => {
        if (agent === WORKSPACE_NATIVE_AGENT) return pending = Promise.resolve(apiCatalog(connections,provider));
        if (!agent) return pending = Promise.resolve({models:[],providers:[]});
        pending = read('/draft-settings',{agent,provider}).then(data => {
          if (provider && data.provider !== provider) throw new Error('服务商不可用，请重新选择。');
          return data;
        });
        return pending;
      });
      dialog.addEventListener('responses-catalog',event => {
        if (current() && draft.agent === WORKSPACE_NATIVE_AGENT && draft.provider === event.detail) void reload();
      },{signal});
    }).catch(() => { if (current()) view.showNote('读取失败，请重试。',true); });
    return close;
  }

  mount(input) {
    this.clear();
    this.prediction.mount(input);
    let accepted = false;
    const stationary = touch => this.press && touch && touch.identifier === this.press.identifier &&
      Math.hypot(touch.clientX-this.press.x,touch.clientY-this.press.y) <= 10;
    input.addEventListener('touchstart',event => {
      this.cancelPress();
      accepted = false;
      if (event.defaultPrevented || event.touches.length !== 1 || !this.visible()) return;
      const {identifier,clientX,clientY} = event.touches[0];
      const pending = this.pending;
      const timer = setTimeout(() => {
        this.press = undefined;
        if (this.pending !== pending || this.session.input !== input || !this.visible()) return;
        accepted = true;
        this.accept();
      },200);
      this.press = {identifier,x:clientX,y:clientY,timer};
    },{passive:true});
    input.addEventListener('touchmove',event => {
      if (event.touches.length !== 1 || !stationary(event.touches[0])) this.cancelPress();
    },{passive:true});
    input.addEventListener('touchcancel',() => { this.cancelPress(); accepted = false; });
    input.oncontextmenu = event => { if (this.press || accepted) event.preventDefault(); };
    input.addEventListener('touchend',event => {
      this.cancelPress();
      if (accepted && event.cancelable) event.preventDefault();
      accepted = false;
    },{passive:false});
    // Software keyboards can insert a space without a usable keydown event.
    input.addEventListener('beforeinput',event => {
      if (event.inputType !== 'insertText' || event.data !== ' ' || !event.cancelable ||
          event.defaultPrevented || event.isComposing || !this.visible()) return;
      event.preventDefault();
      this.accept();
    });
  }

  cancelPress() {
    clearTimeout(this.press?.timer);
    this.press = undefined;
  }

  empty(id) {
    const s = this.session;
    return !s.composing && !s.completions?.active && !s.input.value &&
      !s.images(id).length && !s.loadingDraftFiles.has(id) && !s.clipboardPastes.has(id) && !s.restoringFromQueue.has(id) &&
      !s.taskHasQueuedPrompts(id,s.task) && !s.pendingSettings.has(id) && !s.sentPromptEdit &&
      ![...s.messages(id).values()].some(message => !message.accepted);
  }

  available(preview = false) {
    const s = this.session, id = s.task?.id;
    return this.enabled && id && !s.disposed && s.csrf && !document.hidden && (!s.selecting || preview && s.target === id) && !s.newDraft &&
      !s.composer.hidden && !s.input.disabled && this.empty(id);
  }

  restore() {
    const s = this.session;
    if (s.headStatus === 'completed') this.completed(s.task?.id,s.head);
  }

  loadPage({task,head,headStatus,draftSuggestion,draftSuggestionReceipt}) {
    this.clear();
    if (!this.enabled || !head || headStatus !== 'completed' || draftSuggestion === null) return;
    this.pending = {task:task.id,turn:head,text:draftSuggestion,receipt:draftSuggestionReceipt};
  }

  refreshPage(data) {
    if (data.headStatus !== 'completed') return;
    const {task,head,draftSuggestion} = data;
    const cached = this.session.taskPages.get(task.id)?.data;
    if (cached?.head === head && draftSuggestion !== undefined) {
      cached.draftSuggestion = draftSuggestion;
      cached.draftSuggestionReceipt = data.draftSuggestionReceipt;
    }
    // A partial page or an overlapping refresh need not restart a live prediction.
    if (this.pending?.task === task.id && this.pending.turn === head &&
        (draftSuggestion === undefined || draftSuggestion === this.pending.text && this.pending.receipt === data.draftSuggestionReceipt)) return;
    this.loadPage(data);
  }

  remember(text) {
    const {task,turn} = this.pending;
    const data = this.session.taskPages.get(task)?.data;
    if (data?.head === turn) {
      data.draftSuggestion = text;
      data.draftSuggestionReceipt = text ? this.pending.receipt : undefined;
    }
  }

  completed(task,turn) {
    const s = this.session;
    if (!turn || !task || !this.enabled || s.task?.id !== task || s.newDraft || s.selecting) return;
    if (this.pending?.task === task && this.pending.turn === turn) return this.update();
    this.clear();
    this.pending = {task,turn};
    this.update();
  }

  visible() {
    const s = this.session, pending = this.pending;
    return Boolean(pending?.text && s.task?.id === pending.task && s.head === pending.turn &&
      s.headStatus === 'completed' && this.available());
  }

  sendableText() {
    const {input} = this.session;
    if (input.hasAttribute('data-suggestion') && this.visible() && input.placeholder === this.pending.text) return this.pending.text;
  }

  update() {
    const s = this.session, pending = this.pending;
    // A reload can preview the authenticated hint before history arrives. Only a confirmed turn can accept it.
    if (this.opening && !s.task && !s.newDraft && s.selecting && s.target === this.opening.task) {
      const show = this.enabled && !document.hidden && !s.draft(s.target) && this.empty(s.target);
      return s.setComposerPlaceholder(show ? this.opening.text : undefined);
    }
    if (!pending) return s.setComposerPlaceholder();
    if (s.task?.id !== pending.task || s.selecting && s.target !== pending.task) return this.clear();
    if (!this.available(Boolean(pending.text))) return this.pause();
    // The completion notification and the final conversation snapshot can arrive in either order.
    if (s.head !== pending.turn || s.headStatus !== 'completed') {
      if (pending.text || pending.request || s.head && s.head !== pending.turn && s.headStatus === 'running') this.clear();
      else s.setComposerPlaceholder();
      return;
    }
    s.setComposerPlaceholder(pending.text);
    if (pending.text) return;
    if (pending.request || pending.timer) return;
    pending.timer = setTimeout(() => void this.generate(pending),350);
  }

  async generate(pending) {
    const s = this.session;
    if (this.pending !== pending) return;
    if (!this.available() || s.head !== pending.turn || s.headStatus !== 'completed' || s.input.checkVisibility?.() === false) return this.pause();
    const {signal} = pending.request = new AbortController();
    try {
      // Allow a queued request to wait for a slot before its 30-second generation window.
      const {suggestion,receipt} = await s.fetch('/draft-suggestion',{signal,timeout:65_000,
        body:{task:pending.task,turn:pending.turn}});
      if (signal.aborted || this.pending !== pending) return;
      if (!suggestion || !this.available() || s.task.id !== pending.task || s.head !== pending.turn || s.headStatus !== 'completed') return this.clear();
      pending.request = undefined;
      pending.text = suggestion;
      pending.receipt = receipt;
      this.remember(suggestion);
      this.update();
    } catch (error) {
      if (signal.aborted || this.pending !== pending) return;
      if (!pending.retried && (!error.status || error.status === 503) && this.available() &&
          s.task.id === pending.task && s.head === pending.turn && s.headStatus === 'completed') {
        pending.retried = true;
        pending.request = undefined;
        pending.timer = setTimeout(() => void this.generate(pending),1200);
      } else this.clear();
    }
  }

  keydown(event) {
    if (this.prediction.keydown(event)) return true;
    if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey ||
        !['Tab',' ','Escape'].includes(event.key) || !this.visible()) return false;
    event.preventDefault();
    if (event.key === 'Escape') this.dismiss();
    else this.accept();
    return true;
  }

  dismiss() {
    if (!this.enabled) return;
    const {task,turn} = this.pending;
    this.remember(null);
    this.clear();
    void this.session.fetch('/draft-suggestion',{body:{task,turn,dismiss:true}}).catch(() => {});
  }

  reportAcceptance(receipt) {
    if (!receipt || !this.session.csrf || workspaceClient.capabilityIssue('draft-statistics')) return;
    void this.session.fetch('/draft-statistics',{body:{receipt}}).catch(() => {});
  }

  accept() {
    const s = this.session;
    this.reportAcceptance(this.pending.receipt);
    s.input.value = this.pending.text;
    s.input.dispatchEvent(new window.Event('input',{bubbles:true}));
    s.input.focus({preventScroll:true});
  }

  // Editing hides a prediction, but clearing the draft should restore it immediately.
  pause() {
    this.cancelPress();
    if (this.pending) {
      clearTimeout(this.pending.timer);
      this.pending.timer = undefined;
      this.pending.request?.abort();
      this.pending.request = undefined;
    }
    this.session.setComposerPlaceholder();
  }

  clear() {
    this.pause();
    this.opening = undefined;
    this.pending = undefined;
  }
}
