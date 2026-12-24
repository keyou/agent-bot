const node = (tag, text) => {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  return el;
};

export class DraftSuggestions {
  constructor(session) {
    this.session = session;
    this.settings = {enabled:false};
  }

  renderSettings(dialog, effortLabel) {
    if (!this.session.csrf) return;
    const section = node('section'), title = node('label','下一步推荐'), enabled = node('input');
    section.className = 'workspace-suggestion-settings';
    enabled.type = 'checkbox';
    enabled.setAttribute('role','switch');
    enabled.checked = this.settings.enabled;
    title.append(enabled);
    const hint = node('p','所选模型会收到最近最多 20 轮的用户消息和 2 轮回答的摘录，并消耗模型额度。设置和推荐保存在运行 AgentBot 的设备上。');
    hint.className = 'workspace-account-hint';
    const fields = node('div'), status = node('p');
    status.className = 'workspace-account-hint';
    status.setAttribute('role','status');
    const select = name => {
      const label = node('label',name), control = node('select');
      control.setAttribute('aria-label',name);
      label.append(control); fields.append(label);
      return control;
    };
    const agent = select('Agent'), provider = select('Provider'), model = select('模型'), effort = select('思考强度');
    const choices = (control, items, selected) => {
      control.replaceChildren();
      for (const {value,label} of items) {
        const option = node('option',label || value);
        option.value = value;
        control.append(option);
      }
      const active = [...control.options].find(item => item.value === selected) ?? control.options[0];
      if (active) active.selected = true;
      control.disabled = !active;
    };
    const grant = this.session.csrf;
    let changed = false;
    const commit = settings => {
      this.clear();
      for (const page of this.session.taskPages.values()) delete page.data.draftSuggestion;
      changed = true;
      this.settings = settings;
      // Keep fast Agent/model/effort changes in order, even on a slow connection.
      this.saving = Promise.resolve(this.saving).then(async () => {
        if (grant !== this.session.csrf || this.settings !== settings) return;
        try {
          await this.session.fetch('/draft-suggestion-settings',{body:settings});
        } catch {
          if (this.settings !== settings || grant !== this.session.csrf) return;
          this.settings = {enabled:false};
          enabled.checked = false;
          fields.hidden = true;
          hint.textContent = '未能保存推荐设置，请重试。';
          if (!dialog.open) this.session.setChatError(hint.textContent);
        }
      });
    };
    let catalog, request;
    const commitModel = () => {
      if (model.value) commit({enabled:true, agent:agent.value, provider:provider.value || undefined,
        model:model.value, thinking:effort.value || undefined});
    };
    const updateEfforts = selected => {
      const levels = catalog.models.find(item => item.id === model.value)?.supportedReasoningEfforts ?? [];
      const defaultLabel = levels.some(item => item.value === 'low') ? '默认（低）' : levels.length ? '最低可用' : '模型默认';
      choices(effort,[{value:'',label:defaultLabel},...levels.map(({value}) =>
        ({value,label:effortLabel(value)}))],selected);
      effort.disabled = !levels.length;
    };
    effort.onchange = commitModel;
    model.onchange = () => { updateEfforts(effort.value); commitModel(); };
    const loadModels = async (requested, restoring = false) => {
      request?.abort();
      const {signal} = request = new AbortController();
      const follow = !agent.value;
      provider.parentElement.hidden = model.parentElement.hidden = effort.parentElement.hidden = follow;
      if (follow) {
        status.textContent = '沿用当前任务的模型，思考强度默认选低。';
        if (!restoring) commit({enabled:true});
        return;
      }
      status.textContent = '正在读取模型…';
      provider.disabled = model.disabled = effort.disabled = true;
      try {
        const data = await this.session.fetch('/draft-settings',{params:{agent:agent.value,provider:requested},signal,timeout:60_000});
        if (signal.aborted) return;
        catalog = data;
        const providers = data.providers ?? [];
        choices(provider,providers.map(item => ({value:item.id,label:item.displayName || item.id})),data.provider);
        provider.parentElement.hidden = providers.length < 2;
        const desired = restoring ? this.settings.model : data.model;
        choices(model,data.models.map(item => ({value:item.id,label:item.displayName || item.id})),desired);
        updateEfforts(restoring ? this.settings.thinking : undefined);
        if (!model.value || requested && requested !== data.provider || restoring && desired && desired !== model.value) {
          status.textContent = '所选模型暂不可用，请重新选择。';
          return;
        }
        status.textContent = '';
        if (!restoring) commitModel();
      } catch {
        if (!signal.aborted) status.textContent = '暂时无法读取模型，请重新选择 Agent。';
      }
    };
    agent.onchange = () => void loadModels();
    provider.onchange = () => void loadModels(provider.value);
    const refresh = async () => {
      request?.abort();
      fields.hidden = !enabled.checked;
      if (!enabled.checked) return;
      const {signal} = request = new AbortController();
      for (const field of [agent,provider,model,effort]) field.parentElement.hidden = true;
      status.textContent = '正在读取 Agent…';
      try {
        const {agents} = await this.session.fetch('/task-agents',{signal});
        if (signal.aborted) return;
        choices(agent,[{value:'',label:'跟随当前任务'},...agents.map(item => ({value:item.name,label:item.title || item.name}))],this.settings.agent);
        agent.parentElement.hidden = false;
        if (this.settings.agent && !agent.value) { status.textContent = '所选 Agent 暂不可用，请重新选择。'; return; }
        await loadModels(this.settings.provider,true);
      } catch {
        if (!signal.aborted) status.textContent = '暂时无法读取 Agent。';
      }
    };
    enabled.onchange = () => { commit({...this.settings,enabled:enabled.checked}); void refresh(); };
    fields.append(status);
    section.append(title,hint,fields); dialog.append(section);
    dialog.addEventListener('close',async () => {
      request?.abort();
      if (changed) {
        await this.saving;
        if (this.session.csrf === grant) this.restore();
      }
    },{once:true});
    void refresh();
  }

  mount(input) {
    this.clear();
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
    return !s.composing && !s.input.value &&
      !s.images(id).length && !s.loadingDraftFiles.has(id) && !s.clipboardPastes.has(id) && !s.restoringFromQueue.has(id) &&
      !s.taskHasQueuedPrompts(id,s.task) && !s.pendingSettings.has(id) && !s.sentPromptEdit &&
      ![...s.messages(id).values()].some(message => !message.accepted);
  }

  available(preview = false) {
    const s = this.session, id = s.task?.id;
    return this.settings.enabled && id && !s.disposed && s.csrf && !document.hidden && (!s.selecting || preview && s.target === id) && !s.newDraft &&
      !s.task.external && !s.composer.hidden && !s.input.disabled && this.empty(id);
  }

  restore() {
    const s = this.session;
    if (s.headStatus === 'completed') this.completed(s.task?.id,s.head);
  }

  loadPage({task,head,headStatus,draftSuggestion}) {
    this.clear();
    if (!this.settings.enabled || task.external || !head || headStatus !== 'completed' || draftSuggestion === null) return;
    this.pending = {task:task.id,turn:head,text:draftSuggestion};
  }

  refreshPage(data) {
    if (data.headStatus !== 'completed') return;
    const {task,head,draftSuggestion} = data;
    const cached = this.session.taskPages.get(task.id)?.data;
    if (cached?.head === head && draftSuggestion !== undefined) cached.draftSuggestion = draftSuggestion;
    // A partial page or an overlapping refresh need not restart a live prediction.
    if (this.pending?.task === task.id && this.pending.turn === head &&
        (draftSuggestion === undefined || draftSuggestion === this.pending.text)) return;
    this.loadPage(data);
  }

  remember(text) {
    const {task,turn} = this.pending;
    const data = this.session.taskPages.get(task)?.data;
    if (data?.head === turn) data.draftSuggestion = text;
  }

  completed(task,turn) {
    const s = this.session;
    if (!turn || !task || !this.settings.enabled || s.task?.id !== task || s.task.external || s.newDraft || s.selecting) return;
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

  update() {
    const s = this.session, pending = this.pending;
    // A reload can preview the authenticated hint before history arrives. Only a confirmed turn can accept it.
    if (this.opening && !s.task && !s.newDraft && s.selecting && s.target === this.opening.task) {
      const show = this.settings.enabled && !document.hidden && !s.draft(s.target) && this.empty(s.target);
      return s.setComposerPlaceholder(show ? this.opening.text : undefined);
    }
    if (!pending) return s.setComposerPlaceholder();
    if (s.task?.id !== pending.task || s.selecting && s.target !== pending.task) return this.clear();
    if (!this.available(Boolean(pending.text))) return this.pause();
    // The completion notification and the final conversation snapshot can arrive in either order.
    if (s.head !== pending.turn || s.headStatus !== 'completed') {
      if (pending.text || pending.request || s.head && s.head !== pending.turn && s.headStatus === 'running') this.clear();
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
      const {suggestion} = await s.fetch('/draft-suggestion',{signal,timeout:65_000,
        body:{task:pending.task,turn:pending.turn}});
      if (signal.aborted || this.pending !== pending) return;
      if (!suggestion || !this.available() || s.task.id !== pending.task || s.head !== pending.turn || s.headStatus !== 'completed') return this.clear();
      pending.request = undefined;
      pending.text = suggestion;
      this.remember(suggestion);
      this.update();
    } catch {
      if (!signal.aborted) this.clear();
    }
  }

  keydown(event) {
    if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey ||
        !['Tab',' ','Escape'].includes(event.key) || !this.visible()) return false;
    event.preventDefault();
    if (event.key === 'Escape') this.dismiss();
    else this.accept();
    return true;
  }

  dismiss() {
    const {task,turn} = this.pending;
    this.remember(null);
    this.clear();
    void this.session.fetch('/draft-suggestion',{body:{task,turn,dismiss:true}}).catch(() => {});
  }

  accept() {
    const s = this.session;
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
