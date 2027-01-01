import { workspaceClient } from '../web/client/WorkspaceClient.js';
import { WORKSPACE_NATIVE_AGENT } from '../src/protocol/WorkspaceContract.js';

// Draft files stay on the device. Only an explicitly enabled image preview may carry bytes.
function metadata(item) {
  if (item.skill) return {kind:'reference',id:item.id,title:('Skill · $'+item.skill.name).slice(0,255),quote:''};
  const source = item.annotation || item.reference;
  if (source) return {
    kind:item.annotation ? 'annotation' : 'reference',id:item.id,
    title:String(source.title || source.label || source.path?.split(/[\\/]/).pop() || '').slice(0,255),
    quote:String(source.quote ?? '').slice(0,2000),note:source.note?.slice(0,1000),
  };
  const file = item.file;
  return {kind:item.src ? 'image' : 'file',id:item.id,name:(file.name || 'file').split(/[\\/]/).pop().slice(0,255),
    type:(file.type || '').slice(0,128),size:file.size};
}

async function thumbnail(item) {
  const image = new Image();
  image.src = item.src;
  await image.decode();
  const canvas = document.createElement('canvas');
  const scale = Math.min(1,1024/Math.max(image.naturalWidth,image.naturalHeight));
  canvas.width = Math.max(1,Math.round(image.naturalWidth*scale));
  canvas.height = Math.max(1,Math.round(image.naturalHeight*scale));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.drawImage(image,0,0,canvas.width,canvas.height);
  for (const quality of [.8,.55,.35]) {
    const url = canvas.toDataURL('image/jpeg',quality);
    if (url.length <= 512000) return {id:item.id,url};
  }
}

export class InputPrediction {
  constructor(session) {
    this.session = session;
    this.settings = {enabled:false};
    this.revision = 0;
  }

  mount(input) {
    this.clear();
    const layer = this.layer = document.createElement('div');
    layer.className = 'session-input-prediction';
    layer.hidden = true;
    layer.setAttribute('aria-hidden','true');
    this.prefix = document.createElement('span');
    this.suffix = document.createElement('span');
    // Let the suffix wrap without pulling the last word of the draft onto a new line.
    layer.append(this.prefix,document.createElement('wbr'),this.suffix);
    input.after(layer);
    this.resize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => this.align()) : undefined;
    input.addEventListener('scroll',() => { layer.scrollTop = input.scrollTop; });
    let held = false;
    const keepAtEnd = () => {
      if (held && this.session.input === input && input.value === this.accepted &&
          (input.selectionStart !== input.value.length || input.selectionEnd !== input.value.length)) {
        input.setSelectionRange(input.value.length,input.value.length);
      }
    };
    input.addEventListener('selectionchange',() => {
      keepAtEnd();
      if (this.layer === layer && this.settings.enabled) this.update();
    });
    input.addEventListener('touchstart',event => {
      this.cancelPress();
      held = false;
      const touch = event.touches[0];
      if (layer.hidden || event.touches.length !== 1 || event.defaultPrevented) return;
      const range = document.createRange();
      range.selectNodeContents(this.suffix);
      if (![...range.getClientRects()].some(r => touch.clientX >= r.left-5 && touch.clientX <= r.right+5 &&
          touch.clientY >= r.top-5 && touch.clientY <= r.bottom+5)) return;
      this.press = {x:touch.clientX,y:touch.clientY,timer:setTimeout(() => {
        this.cancelPress();
        if (this.layer === layer) held = this.accept();
      },200)};
    },{passive:true});
    input.addEventListener('touchmove',event => {
      const touch = event.touches[0];
      if (this.press && (event.touches.length !== 1 || Math.hypot(touch.clientX-this.press.x,touch.clientY-this.press.y)>10)) this.cancelPress();
    },{passive:true});
    input.addEventListener('touchcancel',() => { this.cancelPress(); held = false; });
    input.addEventListener('contextmenu',event => { if (this.press || held) event.preventDefault(); });
    input.addEventListener('touchend',event => {
      this.cancelPress();
      // The synthesized tap would otherwise move the caret back to the touched word.
      if (held && event.cancelable) event.preventDefault();
      keepAtEnd();
      held = false;
    },{passive:false});

    // Accept immediately. A second space can replace only the suffix we just inserted.
    input.addEventListener('beforeinput',event => {
      const first = this.firstSpace;
      this.firstSpace = undefined;
      if (event.inputType !== 'insertText' || event.data !== ' ' || event.defaultPrevented || !event.cancelable ||
          event.isComposing || this.session.composing || this.skipSpace || input.disabled ||
          input.selectionStart !== input.value.length || input.selectionEnd !== input.value.length) return;
      const at = Date.now();
      if (first && this.accepted === input.value && at-first.at <= 300) {
        event.preventDefault();
        clearTimeout(first.timer);
        this.insert(' ',first.start);
      } else if (!layer.hidden && input.value === this.prefix.textContent) {
        event.preventDefault();
        this.accept(at);
      }
    });
    input.addEventListener('keyup',() => { this.skipSpace = false; });
    input.addEventListener('blur',() => { this.firstSpace = undefined; this.skipSpace = false; });
  }

  cancelPress() {
    clearTimeout(this.press?.timer);
    this.press = undefined;
  }

  render(text = '',receipt) {
    this.cancelPress();
    this.receipt = receipt;
    // Moving the caret through a draft repeatedly pauses an already hidden prediction.
    if (!this.layer || (!text && this.layer.hidden)) return;
    this.layer.hidden = !text;
    this.layer.parentElement?.toggleAttribute('data-input-prediction',!!text);
    this.prefix.textContent = text ? this.session.input.value : '';
    this.suffix.textContent = text;
    if (text) {
      this.align();
      this.resize?.observe(this.session.input);
    } else {
      this.resize?.disconnect();
      this.layer.parentElement?.style.removeProperty('--prediction-tail');
    }
  }

  align() {
    const {input} = this.session, layer = this.layer;
    if (layer.hidden || !input.clientWidth) return;
    const field = layer.parentElement;
    const previous = parseInt(field.style.getPropertyValue('--prediction-tail'),10) || 0;
    const atEnd = input.scrollTop+input.clientHeight >= input.scrollHeight-6;
    // The textarea must be able to scroll through lines occupied only by the suffix.
    const extra = Math.max(0,layer.scrollHeight-input.scrollHeight+previous);
    if (extra !== previous) field.style.setProperty('--prediction-tail',extra+'px');
    if (atEnd && extra) input.scrollTop = input.scrollHeight;
    layer.scrollTop = input.scrollTop;
  }

  accept(spaceAt) {
    const {input} = this.session;
    if (this.layer.hidden || input.value !== this.prefix.textContent || this.session.composing || input.disabled) return false;
    const start = input.value.length, receipt = this.receipt;
    this.insert(this.suffix.textContent,start);
    const report = () => this.session.suggestions.reportAcceptance(receipt);
    // Commit only after the double-space undo window, without delaying the edit.
    if (spaceAt !== undefined) this.firstSpace = {start,at:spaceAt,timer:setTimeout(report,301)};
    else report();
    return true;
  }

  insert(suffix,start) {
    const {input} = this.session;
    this.accepted = input.value.slice(0,start)+suffix;
    this.pause();
    input.focus({preventScroll:true});
    input.setRangeText(suffix,start,input.value.length,'end');
    input.dispatchEvent(new window.Event('input',{bubbles:true}));
  }

  keydown(event) {
    const modified = event.ctrlKey || event.altKey || event.metaKey || event.shiftKey;
    this.skipSpace = event.key === ' ' && (event.repeat || modified);
    if (event.key !== ' ' || this.skipSpace) this.firstSpace = undefined;
    if (!this.layer || this.layer.hidden || modified) return false;
    if (event.key === 'Tab') this.accept();
    else if (event.key === 'Escape') { this.dismissed = this.snapshot; this.pause(); }
    else return false;
    event.preventDefault();
    return true;
  }

  request(action, fields, signal) {
    if (this.issue) return Promise.resolve();
    const s = this.session;
    return s.fetch('/input-prediction',{signal,timeout:action === 'predict' || action === 'prepare' ? 0 : 14000,
      body:{page:s.page,revision:++this.revision,action,...this.scope,...fields}});
  }

  pause() {
    this.firstSpace = undefined;
    clearTimeout(this.timer);
    if (this.pending) {
      this.pending.abort();
      this.pending = undefined;
      if (this.submitted && this.session.connected && this.scope) void this.request('cancel').catch(() => {});
      this.submitted = false;
    }
    this.snapshot = undefined;
    this.render();
  }

  clear() {
    this.pause();
    this.scope = this.scopeKey = this.prepared = this.cache = this.dismissed = this.accepted = undefined;
  }

  configure(settings) {
    this.clear();
    this.settings = settings ?? {enabled:false};
  }

  restore() {
    this.update();
  }


  update() {
    const s = this.session, input = s.input, task = s.newDraft ?? s.task;
    if (s.newDraft?.transferred) return this.pause();
    if (this.settings.agent === WORKSPACE_NATIVE_AGENT && workspaceClient.capabilityIssue('draft-responses')) return this.pause();
    if (this.issue || !this.settings.enabled || this.editing || !this.layer || !s.csrf || s.disposed) return;
    if (!s.connected || s.selecting) return this.pause();
    if (document.hidden) return;
    const scope = s.newDraft && task.agent
      ? {draftTask:{request:task.request,ephemeral:task.ephemeral,agent:task.agent,provider:task.provider,model:task.model}}
      : task && !s.newDraft ? {task:task.id} : {};
    const scopeKey = JSON.stringify([s.connectionEpoch,scope,task?.agent,task?.provider,task?.model]);
    if (scopeKey !== this.scopeKey) {
      this.clear();
      this.scope = scope;
      this.scopeKey = scopeKey;
      void this.request('focus').catch(() => {});
    }
    if (!task || (!scope.task && !scope.draftTask) || input.disabled || s.composer.hidden || s.sentPromptEdit ||
        s.composing || s.completions?.active || s.loadingDraftFiles.has(task.id) || s.clipboardPastes.has(task.id) || s.restoringFromQueue.has(task.id) ||
        s.pendingSettings.has(task.id) || input.selectionStart !== input.value.length || input.selectionEnd !== input.value.length) {
      return this.pause();
    }
    const items = s.images(task.id);
    const draft = input.value;
    if (this.accepted !== draft) this.accepted = undefined;
    if ((!draft.trim() && !items.length) || /^\s*\//.test(draft) || draft.length >= input.maxLength || draft === this.accepted) {
      if (!draft && !items.length) this.dismissed = this.cache = undefined;
      if (this.snapshot || this.pending) this.pause();
      return;
    }
    const attachments = items.slice(0,48).map(metadata);
    const context = JSON.stringify([s.head,s.headStatus,attachments]);
    // Status updates in the main task must not interrupt a prediction for unchanged input.
    const snapshot = JSON.stringify([attachments,draft]);
    if (snapshot === this.snapshot || snapshot === this.dismissed) return;
    this.dismissed = undefined;
    this.pause();
    this.snapshot = snapshot;
    const recommendation = !items.length && s.suggestions.enabled && s.suggestions.pending;
    const cached = this.cache?.context === context ? this.cache :
      recommendation?.task === task.id && recommendation.turn === s.head ? recommendation : undefined;
    if (draft && cached?.text?.startsWith(draft) && cached.text.length > draft.length) {
      this.render(cached.text.slice(draft.length),cached.receipt);
      return;
    }
    // Open the thread during the debounce interval; this does not submit a model turn.
    this.prepared ??= this.request('prepare').catch(() => undefined);
    this.timer = setTimeout(() => void this.generate(snapshot,context,draft,attachments,items),300);
  }

  async generate(snapshot,context,draft,attachments,items,retried = false) {
    const controller = this.pending = new AbortController();
    const {signal} = controller;
    let retry = false;
    try {
      const prepared = await this.prepared;
      if (signal.aborted) return;
      if (typeof prepared?.vision !== 'boolean') {
        this.prepared = undefined;
        retry = !prepared || prepared.retryable;
        return;
      }
      const images = [];
      if (prepared.vision && this.settings.images) {
        for (const item of items.slice(0,48).filter(item => item.src).slice(-4)) {
          if (prepared.known?.includes(item.id)) continue;
          const image = await thumbnail(item).catch(() => undefined);
          if (signal.aborted) return;
          if (image) images.push(image);
        }
      }
      this.submitted = true;
      const result = await this.request('predict',{draft,attachments,images},signal);
      if (signal.aborted || this.snapshot !== snapshot || this.session.input.value !== draft) return;
      this.prepared = typeof result.vision === 'boolean' ? Promise.resolve(result) : undefined;
      retry = result.retryable;
      if (!result.text || draft.length+result.text.length > this.session.input.maxLength) return;
      this.cache = {context,text:draft+result.text,receipt:result.receipt};
      this.render(result.text,result.receipt);
    } catch (error) {
      if (!signal.aborted) {
        this.prepared = undefined;
        retry = !error.status || error.status === 409 || error.status >= 500;
      }
    } finally {
      if (this.pending === controller) {
        this.pending = undefined;
        this.submitted = false;
        // Recover once from a broken thread or transport, never from an explicit NONE.
        if (retry && !retried && this.snapshot === snapshot) this.timer = setTimeout(() => {
          if (this.snapshot !== snapshot || this.session.input.value !== draft) return;
          this.prepared = this.request('prepare').catch(() => undefined);
          void this.generate(snapshot,context,draft,attachments,items,true);
        },500);
      }
    }
  }
}
