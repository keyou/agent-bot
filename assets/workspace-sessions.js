(() => {
  const make = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const button = (text, handler, className) => {
    const node = make('button',className,text); node.type = 'button'; node.onclick = handler; return node;
  };
  const labels = {ready:'空闲',starting:'启动中',running:'执行中',tool_running:'执行中',waiting_for_approval:'等待确认',completed:'已完成',failed:'失败',cancelled:'已停止',unknown:'待核实',closed:'已归档'};
  const status = value => labels[value] || '空闲';
  const activeTurn = value => ['running','tool_running','waiting_for_approval'].includes(value);
  const read = (key,fallback,storage = 'localStorage') => { try { return JSON.parse(window[storage]?.getItem(key)) ?? fallback; } catch { return fallback; } };
  const save = (key,value,storage = 'localStorage') => { try { window[storage]?.setItem(key,JSON.stringify(value)); } catch {} };
  const uuid = () => {
    const bytes = crypto.getRandomValues(new Uint8Array(16)); bytes[6] = bytes[6]&15|64; bytes[8] = bytes[8]&63|128;
    return Array.from(bytes,(byte,index) => ([4,6,8,10].includes(index)?'-':'')+byte.toString(16).padStart(2,'0')).join('');
  };
  class SessionWorkspace {
    constructor(app, base) {
      this.app = app; this.base = base;
      this.left = app.querySelector('workspace-task-list'); this.chat = app.querySelector('workspace-chat');
      this.page = uuid(); this.generation = this.connectionEpoch = 0;
      const groups = read('agentbot-workspace-groups',[]);
      this.openGroups = new Set(Array.isArray(groups) ? groups.filter(item => typeof item === 'string') : []); this.projects = new Map();
      this.drafts = new Map(); this.operations = new Map(); this.heading = make('h2','pane-heading','任务');
      this.left.classList.add('session-task-pane'); this.chat.classList.add('session-chat-pane');
      this.locked('正在检查工作台会话…'); void this.session();
      this.offline = () => { if (this.csrf) { this.connected = false; this.app.updateSessionStatus(false,'网络已断开'); } };
      this.online = () => { if (this.csrf) this.connect(); };
      window.addEventListener('offline',this.offline); window.addEventListener('online',this.online);
    }
    async fetch(route, options = {}) {
      const {params,body,signal} = options, url = new URL(this.base+route,window.location.href);
      for (const [name,value] of Object.entries(params || {})) if (value !== undefined) url.searchParams.set(name,value);
      const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 15_000);
      const abort = () => controller.abort(); if (signal?.aborted) abort(); else signal?.addEventListener('abort',abort,{once:true});
      try {
        const response = await fetch(url,{cache:'no-store',credentials:'same-origin',signal:controller.signal,
          ...(body === undefined ? {} : {method:'POST',headers:{'content-type':'application/json','x-workspace-csrf':this.csrf || ''},body:JSON.stringify(body)})});
        const data = await response.json();
        if (!response.ok) {
          if (response.status === 401 && route !== '/login' && this.csrf) this.expire();
          throw Object.assign(new Error(data.error || `请求失败（HTTP ${response.status}）`),{status:response.status});
        }
        return data;
      } finally { clearTimeout(timeout); signal?.removeEventListener('abort',abort); }
    }
    session(autoLogin = true, note) {
      return this.sessionCheck ??= this.checkSession(autoLogin,note).finally(() => { this.sessionCheck = undefined; });
    }
    async checkSession(autoLogin, note) {
      try {
        const data = await this.fetch('/session'); if (this.disposed) return;
        if (data.csrf) this.unlock(data.csrf);
        else if (data.auth === 'automatic' && autoLogin) {
          const login = await this.fetch('/login',{body:{}});
          if (!this.disposed) this.unlock(login.csrf);
        } else if (data.auth === 'automatic') this.locked(note || '点击继续使用工作台。','automatic');
        else if (data.available) this.locked(note || '登录后可使用任务、聊天和终端。','password');
        else this.locked('任务和聊天暂不可用。',undefined,data.hint);
      } catch (error) {
        if (!this.disposed) this.locked('无法登录工作台。','retry',error.status ? error.message : '连接失败，请重试。文件浏览不受影响。');
      }
    }
    showLogin(afterLogin) {
      this.afterLogin = afterLogin;
      this.app.navigate(() => {
        if (this.app.layout.sidebarCollapsed) { this.app.layout.sidebarCollapsed = false; this.app.applyLayout(); }
        this.app.selectPane('tasks');
      });
      this.left.querySelector('.session-login input,.session-primary')?.focus({preventScroll:true});
    }
    locked(message, mode, hint) {
      this.timelineObserver?.disconnect();
      const box = make('div','session-empty'); box.append(make('strong',null,message));
      if (hint) box.append(make('p',null,hint));
      this.left.replaceChildren(this.heading,box);
      this.chat.replaceChildren(make('h2','pane-heading','聊天'));
      const view = make('div','chat-body session-chat-body session-empty'); view.append(make('strong',null,'在工作台继续任务'),make('p',null,'登录后查看 App Server 任务、执行过程与对话。文件链接保留原有只读权限。'));
      this.chat.append(view);
      if (mode === 'automatic' || mode === 'retry') {
        const action = button(mode === 'automatic' ? '继续使用' : '重试',() => this.session(),'session-primary');
        box.append(action);
        view.append(button('前往任务栏',() => this.app.navigate(() => { this.app.selectPane('tasks'); action.focus({preventScroll:true}); }),'session-mobile-login'));
        return;
      }
      if (mode !== 'password') return;
      const form = make('form','session-login'), label = make('label',null,'工作台 / 终端密码'), input = make('input');
      input.type = 'password'; input.required = true; input.maxLength = 256; input.autocomplete = 'current-password'; label.append(input);
      const submit = make('button','session-primary','登录'); submit.type = 'submit';
      const error = make('p','session-error'); error.setAttribute('role','alert');
      form.append(label,submit,error); box.append(form);
      form.onsubmit = async event => {
        event.preventDefault(); if (submit.disabled || !input.value) return;
        submit.disabled = true; error.textContent = '';
        try { const data = await this.fetch('/login',{body:{password:input.value}}); input.value = ''; this.unlock(data.csrf); }
        catch (failure) { error.textContent = failure.status ? failure.message : '连接失败，请重试。'; input.focus(); }
        finally { submit.disabled = false; }
      };
      view.append(button('前往任务栏登录',() => this.app.navigate(() => { this.app.selectPane('tasks'); input.focus({preventScroll:true}); }), 'session-mobile-login'));
    }
    unlock(csrf) {
      this.csrf = csrf; this.renderSidebar(); this.renderChat(); this.connect();
      const afterLogin = this.afterLogin; this.afterLogin = undefined; afterLogin?.();
      void this.loadGroups();
      const href = window.location.href, task = this.app.taskFromUrl(href);
      if (task) void this.choose(task,{initial:true,href});
    }
    expire() {
      if (!this.csrf) return;
      this.csrf = undefined; this.stream?.close(); clearTimeout(this.watchdog); this.connected = false;
      this.selection?.abort(); this.groupRequest?.abort(); this.generation++;
      this.app.releaseSessionPanels(); this.task = undefined; this.projects.clear();
      this.selecting = false; this.refreshing = undefined; this.app.dataset.taskPending = 'false';
      this.locked('正在检查工作台会话…');
      this.app.updateSessionStatus(false,'未登录');
      void this.session(!this.loggingOut,this.loggingOut ? '已退出工作台。' : '登录已过期，请重新进入。');
    }
    cancelSelection() {
      this.selection?.abort(); this.generation++; this.selecting = false; this.target = this.task?.id;
      this.app.dataset.taskPending = 'false'; this.setChatError(''); this.updateComposer();
      if (this.connected && this.task) void this.refreshConversation(true);
    }
    clearTask() {
      this.selection?.abort(); this.generation++; this.target = undefined; this.selecting = false; this.refreshing = undefined;
      this.app.dataset.taskPending = 'false'; this.task = this.head = undefined; this.turns = [];
      this.lastPosition = this.pendingPosition = undefined;
      this.renderChat(); this.updateSelected();
      if (this.connected) void this.fetch('/focus',{body:{page:this.page,generation:this.generation}}).catch(() => {});
    }
    dispose() {
      this.timelineObserver?.disconnect();
      this.disposed = true; this.stream?.close(); this.selection?.abort(); this.groupRequest?.abort(); clearTimeout(this.searchTimer); clearTimeout(this.watchdog);
      window.removeEventListener('offline',this.offline); window.removeEventListener('online',this.online);
    }
    connect() {
      this.stream?.close(); clearTimeout(this.watchdog); this.connected = false;
      const url = new URL(this.base+'/events',window.location.href); url.searchParams.set('page',this.page);
      const stream = this.stream = new EventSource(url);
      const watch = () => {
        if (this.stream !== stream || !this.csrf) return;
        clearTimeout(this.watchdog);
        this.watchdog = setTimeout(() => { this.app.updateSessionStatus(false,'正在重连'); this.connect(); },36_000);
      };
      watch(); stream.addEventListener('heartbeat',watch);
      stream.addEventListener('sync',() => {
        watch();
        if (this.stream !== stream) return;
        const wasConnected = this.everConnected; this.connected = this.everConnected = true; this.connectionEpoch++;
        this.app.updateSessionStatus(true,'实时连接');
        if (!this.selecting && this.task) void this.refreshConversation(true);
        if (wasConnected) void this.loadGroups(true);
      });
      stream.addEventListener('tasks',() => { if (this.stream === stream) void this.loadGroups(true); });
      stream.addEventListener('expired',() => this.expire());
      stream.addEventListener('tail',event => {
        if (this.stream !== stream) return;
        try {
          const data = {...JSON.parse(event.data), version:Number(event.lastEventId), epoch:this.connectionEpoch};
          if (data.taskId !== this.target || data.generation !== this.generation) return;
          if (this.selecting || this.refreshing) this.bufferedTail = data;
          else if (data.taskId === this.task?.id) this.applyTail(data.value);
        } catch { this.setChatError('实时更新无法读取，请刷新对话。',true); }
      });
      stream.onerror = () => {
        if (this.stream !== stream || !this.csrf) return;
        this.connected = false; this.app.updateSessionStatus(false,'正在重连');
        if (!this.probing) {
          this.probing = true;
          void this.fetch('/session').then(data => { if (!data.csrf) this.expire(); }).catch(() => {}).finally(() => { this.probing = false; });
        }
      };
    }
    renderSidebar() {
      const bar = make('div','session-task-header'), heading = make('h2',null,'任务');
      const logout = button('退出',async () => {
        logout.disabled = true; this.loggingOut = true;
        try { await this.fetch('/logout',{body:{}}); this.expire(); }
        catch (error) { if (this.csrf) this.listNote.textContent = error.message; }
        finally { logout.disabled = false; this.loggingOut = false; }
      },'session-quiet'); logout.setAttribute('aria-label','退出工作台');
      bar.append(heading,logout);
      const controls = make('div','session-task-controls'), field = this.search = make('input');
      field.type = 'search'; field.placeholder = '搜索任务或项目'; field.setAttribute('aria-label','搜索任务或项目'); field.maxLength = 160;
      const filter = this.filter = make('select'); filter.setAttribute('aria-label','任务筛选');
      for (const [value,title] of [['open','未归档'],['archived','已归档']]) { const o = make('option',null,title); o.value = value; filter.append(o); }
      this.listNote = make('div','session-list-note'); this.listNote.setAttribute('role','status');
      this.groupList = make('div','session-groups');
      field.oninput = event => { if (event.isComposing) return; clearTimeout(this.searchTimer); this.searchTimer = setTimeout(() => this.loadGroups(),220); };
      field.oncompositionend = () => { clearTimeout(this.searchTimer); void this.loadGroups(); };
      filter.onchange = () => { clearTimeout(this.searchTimer); void this.loadGroups(); };
      controls.append(field,filter); this.left.replaceChildren(bar,controls,this.listNote,this.groupList);
    }
    listParams() { return {q:this.search.value.trim(),archived:this.filter.value === 'archived'?'1':undefined}; }
    async loadGroups(refresh = false, more = false) {
      if (!this.csrf || refresh && (this.groupPending || this.projects.size > 30)) return;
      this.groupRequest?.abort(); const controller = this.groupRequest = new AbortController();
      this.groupPending = true;
      const params = this.listParams(), last = more ? [...this.projects.keys()].at(-1) : undefined;
      if (!refresh) this.listNote.replaceChildren(make('span',null,'正在加载项目…'));
      try {
        const data = await this.fetch('/tasks',{params:{...params,after:last},signal:controller.signal});
        if (controller.signal.aborted || !this.csrf) return;
        this.listNote.replaceChildren();
        if (!refresh && !more) { this.groupList.replaceChildren(); this.projects.clear(); }
        const ids = new Set(data.groups.map(group => group.id));
        if (refresh) for (const [id,view] of this.projects) if (!ids.has(id)) { view.node.remove(); this.projects.delete(id); }
        for (const group of data.groups) {
          let view = this.projects.get(group.id);
          if (!view) { view = this.createGroup(group); this.projects.set(group.id,view); }
          view.title.textContent = group.name; view.count.textContent = String(group.count);
          view.title.title = group.root || group.name;
          if (view.node.open) void this.loadGroup(view,false,refresh);
        }
        this.groupMore?.remove();
        if (data.more) { this.groupMore = button('更多项目',() => this.loadGroups(false,true),'session-more'); this.groupList.append(this.groupMore); }
        if (!this.projects.size) this.listNote.textContent = params.q ? '没有匹配的任务。' : '暂无'+(params.archived?'已归档':'未归档')+'任务。';
      } catch (error) {
        if (!controller.signal.aborted && this.csrf) this.listNote.replaceChildren(make('span','session-error',refresh?'任务列表暂未更新。':error.message),button('重试',() => this.loadGroups(),'session-quiet'));
      } finally { if (this.groupRequest === controller) this.groupPending = false; }
    }
    createGroup(group) {
      const node = make('details','session-project'), summary = make('summary'), title = make('span','session-project-title',group.name), count = make('span','session-project-count'), rows = make('div','session-task-rows');
      const view = {node,title,count,rows,group,items:[],sequence:0};
      summary.append(title,count); node.append(summary,rows); this.groupList.append(node);
      node.open = Boolean(this.search.value || this.openGroups.has(group.id) || this.task?.project.id === group.id || this.projects.size === 0);
      node.ontoggle = () => {
        if (node.open) { this.openGroups.add(group.id); if (!view.items.length) void this.loadGroup(view); }
        else this.openGroups.delete(group.id);
        if (!this.search.value) save('agentbot-workspace-groups',[...this.openGroups].slice(-100));
      };
      return view;
    }
    async loadGroup(view, more = false, refresh = false) {
      if (!this.csrf || view.loading || refresh && view.items.length > 20) return;
      view.loading = true; const sequence = ++view.sequence, params = this.listParams();
      if (!refresh && !more) view.rows.replaceChildren(make('div','session-list-note','加载任务…'));
      try {
        const data = await this.fetch('/tasks',{params:{...params,project:view.group.id,after:more?view.items.at(-1)?.id:undefined}});
        if (!view.node.isConnected || sequence !== view.sequence || !this.csrf) return;
        const items = more ? [...new Map([...view.items,...data.items].map(item => [item.id,item])).values()] : data.items;
        const signature = JSON.stringify([items,data.more]);
        if (signature !== view.signature) {
          const focused = document.activeElement?.dataset?.sessionTask;
          view.items = items; view.signature = signature;
          view.rows.replaceChildren(...items.map(item => this.taskButton(item)));
          if (data.more) view.rows.append(button('更多任务',() => this.loadGroup(view,true),'session-more'));
          if (focused) [...view.rows.querySelectorAll('[data-session-task]')].find(node => node.dataset.sessionTask === focused)?.focus({preventScroll:true});
        }
      } catch (error) {
        if (view.node.isConnected && !refresh) { view.signature = undefined; view.rows.replaceChildren(make('span','session-list-note session-error',error.message),button('重试',() => this.loadGroup(view),'session-quiet')); }
      } finally { view.loading = false; }
    }
    taskButton(item) {
      const node = button('',() => this.choose(item.id),'session-task'), title = make('span','session-task-title',item.title);
      const dot = make('span','session-dot'); dot.dataset.status = item.status; dot.setAttribute('aria-hidden','true');
      node.append(dot,title); node.dataset.sessionTask = item.id; node.title = `${item.title} · ${status(item.status)} · ${item.agent}`;
      node.setAttribute('aria-label',node.title);
      if (item.id === this.task?.id) node.setAttribute('aria-current','true'); return node;
    }
    updateSelected() {
      for (const node of this.groupList?.querySelectorAll('[data-session-task]') || []) {
        if (node.dataset.sessionTask === this.task?.id) node.setAttribute('aria-current','true'); else node.removeAttribute('aria-current');
      }
    }
    async choose(taskId, nav = {}) {
      if (!this.csrf || !taskId || this.task?.id === taskId && !nav.history && !this.selecting) {
        if (this.task?.id === taskId) this.app.navigate(() => this.app.selectPane('chat'),true);
        return;
      }
      this.selection?.abort(); const controller = this.selection = new AbortController();
      const generation = ++this.generation; this.target = taskId; this.selecting = true; this.bufferedTail = undefined; this.refreshing = undefined;
      this.app.dataset.taskPending = 'true';
      const position = nav.position?.chat || (nav.href ? this.app.chatPositionFromUrl(nav.href) : this.app.savedSessionChat(taskId));
      const anchor = position?.turn;
      let snapshot;
      this.setChatError('正在打开任务…'); this.updateComposer();
      try {
        const data = snapshot = await this.loadTask(taskId,generation,anchor,controller.signal);
        if (controller.signal.aborted || !this.csrf || generation !== this.generation) return;
        this.app.activateTaskPanel(data.task,nav,() => {
          this.task = data.task; this.head = data.head; this.headStatus = data.headStatus; this.anchored = data.anchored;
          this.turns = data.turns; this.more = data.more; this.turnNodes.clear(); this.timeline.replaceChildren();
          this.pendingPosition = position || {bottom:true}; this.input.value = this.draft(taskId); this.checkOperation(taskId,false);
          this.renderConversation(); this.updateSelected();
        });
        this.setChatError('');
        if (!nav.history && !nav.initial && !this.left.clientHeight) this.chatTitle.focus({preventScroll:true});
      } catch (error) {
        if (!controller.signal.aborted && this.csrf) {
          const message = `无法打开任务：${error.status ? error.message : '连接失败，请重试。'}`;
          const retry = () => this.choose(taskId,nav);
          this.setChatError(message,false,retry);
          if (this.app.dataset.pane === 'tasks') this.listNote.replaceChildren(make('span','session-error',message),button('重试',retry,'session-quiet'));
          if (nav.history) this.app.finishHistoryTraversal();
        }
      } finally {
        if (generation === this.generation) {
          this.selecting = false; this.app.dataset.taskPending = 'false'; this.updateComposer(); this.restorePosition();
          if (!snapshot) this.target = this.task?.id;
          this.drainTail(snapshot);
          if (this.connected && this.task && (!snapshot || snapshot.epoch !== this.connectionEpoch)) void this.refreshConversation(true);
        }
      }
    }
    async loadTask(task,generation,anchor,signal) {
      if (this.connected) {
        const epoch = this.connectionEpoch;
        try { return {...await this.fetch('/focus',{body:{page:this.page,task,generation,anchor},signal}),epoch}; }
        catch (error) { if (error.status !== 409) throw error; }
      }
      return this.fetch('/task',{params:{task,anchor},signal});
    }
    drainTail(snapshot) {
      const tail = this.bufferedTail; this.bufferedTail = undefined;
      if (tail && tail.taskId === this.task?.id && tail.generation === this.generation && tail.epoch === this.connectionEpoch
        && (snapshot?.epoch !== tail.epoch || tail.version > snapshot.version)) this.applyTail(tail.value);
    }
    applyTail(data) {
      if (!this.task) return;
      if (!data) { this.setChatError('此任务已不可用。'); this.task.status = 'closed'; this.updateComposer(); return; }
      const previous = this.head;
      Object.assign(this.task,data.task,{queued:data.queued});
      this.headStatus = data.turn?.status;
      if ((data.turn?.id || undefined) !== previous) {
        if (!this.anchored) void this.refreshConversation(false);
        else { this.head = data.turn?.id; this.jump.hidden = false; }
      } else if (data.turn) {
        const i = this.turns.findIndex(turn => turn.id === data.turn.id);
        if (i >= 0) { this.turns[i] = data.turn; this.redraw(); }
      }
      this.updateComposer(); this.renderChatHeader();
    }
    async refreshConversation(refocus, latest = false) {
      const task = this.task?.id;
      if (!task || this.selecting || this.refreshing && !refocus && !latest) return;
      const generation = this.generation, refresh = this.refreshing = {};
      let snapshot;
      const position = latest ? {bottom:true} : this.position();
      try {
        const anchor = this.anchored && !latest ? position?.turn : undefined;
        const data = snapshot = await this.loadTask(task,generation,anchor);
        if (generation !== this.generation || refresh !== this.refreshing || this.selecting) return;
        const first = data.turns[0]?.id, overlap = this.turns.findIndex(turn => turn.id === first);
        this.turns = !latest && overlap >= 0 ? [...this.turns.slice(0,overlap),...data.turns] : data.turns;
        this.more = !latest && overlap > 0 ? this.more : data.more;
        this.head = data.head; this.headStatus = data.headStatus; this.anchored = data.anchored; this.task = data.task;
        this.pendingPosition = position; this.renderConversation(); this.setChatError('');
      } catch (error) { if (generation === this.generation && this.csrf) this.setChatError('对话更新失败：'+error.message,true); }
      finally {
        if (this.refreshing === refresh) {
          this.refreshing = undefined;
          this.drainTail(snapshot);
        }
      }
    }
    renderChat() {
      this.chatHeader = make('header','session-chat-header');
      this.chatTitle = make('h2',null,'聊天'); this.chatTitle.tabIndex = -1; this.chatMeta = make('div','session-chat-meta'); this.chatHeader.append(this.chatTitle,this.chatMeta);
      this.chatError = make('div','session-chat-error'); this.chatError.setAttribute('role','status'); this.chatError.hidden = true;
      this.body = make('div','chat-body session-chat-body'); this.body.tabIndex = 0; this.body.setAttribute('role','region'); this.body.setAttribute('aria-label','对话记录');
      this.older = button('加载更早的对话',() => this.loadOlder(),'session-more session-older'); this.older.hidden = true;
      this.timeline = make('div','session-timeline'); this.turnNodes = new Map();
      this.timelineObserver?.disconnect();
      this.timelineObserver = new ResizeObserver(() => {
        if (!this.task || !this.body.clientHeight) return;
        this.pendingPosition ||= this.lastPosition;
        this.restorePosition();
      });
      this.timelineObserver.observe(this.timeline);
      this.timeline.addEventListener('error', event => {
        const image = event.target;
        if (image instanceof HTMLImageElement) image.replaceWith(make('span','session-image-unavailable',image.alt ? `图片不可用：${image.alt}` : '图片不可用'));
      }, true);
      this.timeline.append(make('div','session-empty','从左侧选择一个任务，查看对话并继续工作。'));
      this.body.append(this.older,this.timeline);
      this.jump = button('回到最新',() => this.refreshConversation(false,true),'session-jump'); this.jump.hidden = true;
      this.body.onscroll = () => {
        if (!this.task || !this.body.clientHeight) return;
        if (!this.pendingPosition) this.lastPosition = this.position(true);
        if (!this.anchored) this.jump.hidden = this.atBottom();
      };
      const form = this.composer = make('form','chat-composer session-composer');
      this.input = make('textarea'); this.input.rows = 2; this.input.maxLength = 24_000; this.input.setAttribute('aria-label','发送给 Agent 的消息');
      this.input.oninput = () => { if (this.task) this.setDraft(this.task.id,this.input.value); this.updateComposer(); };
      this.input.onkeydown = event => { if (event.key === 'Enter' && !event.isComposing && !this.composing && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void this.submit('send'); } };
      this.input.oncompositionstart = () => { this.composing = true; }; this.input.oncompositionend = () => { this.composing = false; };
      this.opNote = make('div','session-operation'); this.opNote.setAttribute('role','status'); this.opNote.hidden = true;
      const actions = make('div','session-composer-actions'); this.queue = button('排队',() => this.submit('queue'),'session-quiet');
      this.stop = button('停止',() => this.submit('stop'),'session-stop'); this.stop.hidden = true;
      this.send = make('button','session-primary','发送'); this.send.type = 'submit'; this.send.title = 'Ctrl / ⌘ + Enter';
      this.queueCount = make('small','session-queued'); actions.append(this.queueCount,this.stop,this.queue,this.send); form.append(this.input,actions);
      form.onsubmit = event => { event.preventDefault(); void this.submit('send'); };
      this.chat.replaceChildren(this.chatHeader,this.chatError,this.body,this.jump,this.opNote,form);
      this.updateComposer();
    }
    setChatError(message, retry = false, action) {
      if (!this.chatError?.isConnected) return;
      this.chatError.replaceChildren(make('span',null,message)); this.chatError.hidden = !message;
      if (retry || action) this.chatError.append(button('重试',action || (() => this.refreshConversation(true)),'session-quiet'));
    }
    renderChatHeader() {
      const task = this.task;
      this.chatTitle.textContent = task?.title || '聊天'; this.chatTitle.title = this.chatTitle.textContent;
      this.chatMeta.replaceChildren();
      if (!task) return;
      const badge = make('span','session-state',status(task.status)); badge.dataset.status = task.status;
      const info = make('span','session-model',[task.agent,task.provider,task.model].filter(Boolean).join(' · ')); info.title = info.textContent;
      this.chatMeta.append(badge,info);
    }
    renderConversation() {
      this.renderChatHeader(); this.redraw(); this.updateComposer();
      this.older.hidden = !this.more;
      if (this.anchored) this.jump.hidden = false;
    }
    redraw() {
      const position = this.pendingPosition || this.position();
      if (!this.turns.length) this.timeline.replaceChildren(make('div','session-empty','还没有对话。发送一条消息，开始新的轮次。'));
      else {
        this.timeline.querySelector('.session-empty')?.remove();
        const keep = new Set(this.turns.map(turn => turn.id));
        for (const [id,state] of this.turnNodes) if (!keep.has(id)) { state.node.remove(); this.turnNodes.delete(id); }
        let previous = null;
        for (const turn of this.turns) {
          const node = this.renderTurn(turn), next = previous ? previous.nextSibling : this.timeline.firstChild;
          if (node !== next) this.timeline.insertBefore(node,next);
          previous = node;
        }
      }
      this.pendingPosition = position; this.restorePosition();
    }
    renderTurn(turn) {
      let entry = this.turnNodes.get(turn.id);
      if (!entry) {
        const node = make('article','session-turn'); node.dataset.turn = turn.id;
        const header = make('div','session-turn-meta'), content = make('div','session-turn-content'), details = make('details','session-turn-details');
        const summary = make('summary',null,'执行过程'), body = make('div','session-detail-body');
        details.append(summary,body); node.append(header,content,details);
        entry = {node,header,content,details,body,rows:new Map()}; this.turnNodes.set(turn.id,entry);
        details.ontoggle = () => { if (details.open && !entry.loaded) void this.loadDetail(turn.id,entry); };
      }
      const signature = JSON.stringify(turn);
      if (entry.signature === signature) return entry.node;
      entry.signature = signature;
      const time = Number.isFinite(turn.startedAt) && turn.startedAt > 0 ? new Date(turn.startedAt).toLocaleString(undefined,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}) : '';
      entry.header.textContent = [time,status(turn.status),turn.summary?'仅有摘要':null,turn.delivered === false?'飞书待投递':null].filter(Boolean).join(' · ');
      const rows = new Map();
      const place = (key, value, build) => {
        const old = entry.rows.get(key), signature = JSON.stringify(value);
        rows.set(key,old?.signature === signature ? old : {signature,node:build()});
      };
      const message = (key, name, role, text, images, answer) => place(key,[role,text,images,answer],() => {
        const node = make('section','session-message '+role); node.append(make('div','session-message-label',name));
        if (text) node.append(make('div','session-message-text',text));
        if (images?.length) {
          const attachments = make('div','session-message-images');
          for (const [index,src] of images.entries()) {
            if (!src) { attachments.append(make('span','session-image-unavailable','图片不可用')); continue; }
            const image = make('img'); image.alt = `附件 ${index+1}`; image.loading = 'lazy'; image.decoding = 'async'; image.src = src;
            attachments.append(image);
          }
          node.append(attachments);
        }
        if (answer) {
          const rich = make('div','markdown-body'); rich.innerHTML = answer.html;
          rich.onclick = event => {
            const a = event.target.closest('[data-chat-file]'); if (!a || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            event.preventDefault(); this.app.openChatFile(a.dataset.chatFile,'file',a.getAttribute('href')?.slice(1)?a.getAttribute('href'):undefined);
          };
          node.append(rich); if (answer.truncated) node.append(make('small','session-muted','回答较长，此处只显示前一部分。'));
        }
        return node;
      });
      if (turn.prompt || turn.promptImages?.length) message('prompt','你','user',turn.prompt,turn.promptImages);
      for (const item of turn.messages) message('message:'+item.id,item.role === 'user'?'你 · 追加':'Agent',item.role,item.text,item.images,item.rich);
      if (turn.answer) message('answer','Agent','assistant',undefined,undefined,turn.answer);
      if (turn.error) place('error',turn.error,() => make('p','session-error session-turn-error',turn.error));
      if (turn.status === 'waiting_for_approval') place('approval',true,() => make('p','session-waiting','请到任务原来的飞书会话确认。'));
      if (!rows.size) place('waiting',true,() => make('div','session-muted','正在等待 Agent 的输出…'));
      for (const [key,old] of entry.rows) if (rows.get(key) !== old) old.node.remove();
      let next = entry.content.firstChild;
      for (const {node} of rows.values()) {
        if (node !== next) entry.content.insertBefore(node,next);
        next = node.nextSibling;
      }
      entry.rows = rows;
      if (entry.details.open && entry.loaded && entry.loadedStatus !== turn.status) { entry.loaded = false; void this.loadDetail(turn.id,entry); }
      entry.status = turn.status; return entry.node;
    }
    async loadDetail(id, entry) {
      if (entry.loading || !this.task) return;
      const task = this.task.id, generation = this.generation; entry.loading = true;
      entry.body.replaceChildren(make('span','session-muted','正在读取执行过程…'));
      try {
        const data = await this.fetch('/detail',{params:{task,turn:id}});
        if (generation !== this.generation || this.turnNodes.get(id) !== entry) return;
        entry.body.replaceChildren();
        if (data.plan.length) {
          const list = make('ol','session-plan'); for (const item of data.plan) list.append(make('li',null,`${item.status === 'completed'?'✓ ':''}${item.text}`)); entry.body.append(list);
        }
        for (const tool of data.tools) {
          const details = make('details','session-tool'), summary = make('summary',null,`${tool.title || '工具'} · ${status(tool.status)}`), output = make('div','session-tool-output');
          details.append(summary); if (tool.command) details.append(make('pre',null,tool.command)); details.append(output); entry.body.append(details);
          if (!tool.hasOutput) continue;
          let loading = false, loaded = false;
          const fetchOutput = async () => {
            if (loading || loaded || generation !== this.generation) return;
            loading = true; output.replaceChildren(make('span','session-muted','正在读取工具输出…'));
            try {
              const result = await this.fetch('/tool',{params:{task,turn:id,tool:tool.id}});
              if (!output.isConnected || generation !== this.generation) return;
              loaded = tool.status !== 'running'; output.replaceChildren();
              const text = [result.output,result.error].filter(Boolean).join('\n\n');
              if (text) output.append(make('pre',null,text)); else output.append(make('span','session-muted','该工具暂无输出。'));
              if (result.truncated) output.append(make('p','session-muted','仅显示部分输出。完整记录请在原飞书会话打开 Turn Preview。'));
            } catch (error) {
              if (output.isConnected && generation === this.generation) output.replaceChildren(make('span','session-error',error.message),button('重试',fetchOutput,'session-quiet'));
            } finally { loading = false; }
          };
          details.ontoggle = () => { if (details.open) void fetchOutput(); };
        }
        for (const change of data.changes) {
          entry.body.append(change.entry ? button(change.name,() => this.app.openChatFile(change.entry,'diff'), 'session-quiet') : make('div','session-muted',change.name));
        }
        if (data.changes.length) entry.body.append(make('div','session-muted','文件名来自本轮记录，打开的是当前 Git 工作区的变更。'));
        if (!entry.body.firstChild || data.compact) entry.body.append(make('div','session-muted',entry.body.firstChild?'此处显示已保存的执行摘要。':'暂无可显示的执行过程。'));
        entry.loaded = true; entry.loadedStatus = entry.status;
      } catch (error) {
        if (generation === this.generation) entry.body.replaceChildren(make('span','session-error',error.message),button('重试',() => this.loadDetail(id,entry),'session-quiet'));
      } finally { entry.loading = false; }
    }
    async loadOlder() {
      if (!this.task || !this.more || !this.turns.length || this.older.disabled) return;
      const generation = this.generation, task = this.task.id, before = this.turns[0].id;
      this.older.disabled = true; this.older.textContent = '正在加载…';
      try {
        const data = await this.fetch('/task',{params:{task,before}});
        if (generation !== this.generation) return;
        this.pendingPosition = this.position(); this.turns = [...new Map([...data.turns,...this.turns].map(turn => [turn.id,turn])).values()]; this.more = data.more;
        this.renderConversation();
      } catch (error) { if (generation === this.generation) this.setChatError('历史读取失败：'+error.message,false,() => error.status === 409 ? this.refreshConversation(false,true) : this.loadOlder()); }
      finally { this.older.disabled = false; this.older.textContent = '加载更早的对话'; }
    }
    restoreHistoryPosition(position) {
      this.pendingPosition = position;
      if (position.bottom && this.anchored) void this.refreshConversation(false,true);
      else if (position.turn && !this.turnNodes.has(position.turn)) {
        this.anchored = true;
        void this.refreshConversation(true);
      } else this.restorePosition();
    }
    atBottom() { return this.body.scrollHeight-this.body.scrollTop-this.body.clientHeight < 36; }
    position(measure = false) {
      if (this.pendingPosition && !measure) return this.pendingPosition;
      if (!this.task || !this.body?.clientHeight) return this.lastPosition;
      if (!this.anchored && this.atBottom()) return {bottom:true};
      const top = this.body.getBoundingClientRect().top;
      for (const node of this.timeline.children) {
        const rect = node.getBoundingClientRect();
        if (node.dataset.turn && rect.bottom > top + 1) return {turn:node.dataset.turn,offset:Math.round(top-rect.top)};
      }
      return {bottom:true};
    }
    restorePosition() {
      if (!this.pendingPosition || !this.body?.clientHeight) return;
      const position = this.pendingPosition; this.pendingPosition = undefined;
      if (position.bottom) this.body.scrollTop = this.body.scrollHeight;
      else {
        const node = this.turnNodes.get(position.turn)?.node;
        if (node) this.body.scrollTop += node.getBoundingClientRect().top - this.body.getBoundingClientRect().top + position.offset;
        else this.body.scrollTop = this.body.scrollHeight;
      }
      this.lastPosition = this.position(true); this.jump.hidden = !this.anchored && this.atBottom();
    }
    draft(id) { return this.drafts.get(id) ?? read('agentbot-workspace-draft:'+id,'','sessionStorage'); }
    setDraft(id,text) { this.drafts.set(id,text); save('agentbot-workspace-draft:'+id,text,'sessionStorage'); }
    operation(id) { return this.operations.get(id) ?? read('agentbot-workspace-operation:'+id,null,'sessionStorage'); }
    setOperation(id,op) {
      this.operations.set(id,op); save('agentbot-workspace-operation:'+id,op,'sessionStorage');
      if (this.task?.id === id) this.updateComposer();
    }
    updateComposer() {
      const task = this.task, running = activeTurn(this.headStatus), archived = task?.status === 'closed';
      const op = task && this.operation(task.id), blocked = !task || archived || this.selecting || Boolean(op?.status === 'pending' || op?.status === 'unknown');
      this.input.disabled = !task || archived || Boolean(this.selecting);
      this.input.placeholder = archived ? '任务已归档' : !task ? '选择任务后继续' : '输入消息…';
      this.send.disabled = this.queue.disabled = blocked || !this.input.value.trim();
      this.send.textContent = running ? '追加' : '发送';
      this.stop.hidden = !running || archived;
      this.stop.disabled = blocked;
      this.queueCount.textContent = task?.queued ? `${task.queued} 条排队` : '';
      this.opNote.replaceChildren(); this.opNote.hidden = !op?.message;
      if (op?.message) {
        this.opNote.append(make('span',op.status === 'unknown' || op.status === 'failed'?'session-error':null,op.message));
        if (op.status === 'unknown' || op.status === 'pending') this.opNote.append(button('核实状态',() => this.checkOperation(task.id,true),'session-quiet'));
        if (op.status === 'unknown') this.opNote.append(button('我已核实',() => this.setOperation(task.id,null),'session-quiet'));
      }
    }
    async submit(action) {
      const task = this.task?.id;
      if (!task || this.selecting || (action === 'stop' ? this.stop.disabled || this.stop.hidden : this.send.disabled)) return;
      const text = this.input.value.trim(), request = uuid(), turn = this.head;
      const payload = {task,request,action,...(action === 'stop'?{turn}:{text})};
      const pending = {request,action,submittedText:action === 'stop'?undefined:text};
      this.setOperation(task,{...pending,status:'pending',message:action === 'stop'?'正在请求停止…':'正在提交…'});
      try { this.handleOperation(task,request,action,await this.fetch('/operation',{body:payload}),text); }
      catch (error) {
        if ((error.status >= 400 && error.status < 500 && error.status !== 408) || (error.status === 503 && error.message.includes('未提交'))) {
          this.setOperation(task,{request,action,status:'failed',message:error.message});
        }
        else {
          this.setOperation(task,{...pending,status:'unknown',message:'连接中断，结果待核实。没有自动重发。'});
          void this.checkOperation(task,false);
        }
      }
    }
    handleOperation(task,request,action,result,text) {
      const op = this.operation(task); if (op?.request !== request) return;
      text ??= op.submittedText;
      if (result.status === 'accepted' && action !== 'stop' && text !== undefined && this.draft(task).trim() === text) {
        this.setDraft(task,''); if (this.task?.id === task) this.input.value = '';
      }
      const message = result.status === 'accepted' ? ({send:'消息已受理，正在等待 Agent。',queue:'已加入队列。',stop:'已请求停止此轮。'})[action]
        : result.status === 'pending' ? '服务端正在处理，可以稍后核实。'
        : result.status === 'stale' ? '这一轮已结束，没有停止后续轮次。'
        : result.status === 'unknown' ? `${result.posted?'消息已发到飞书，Agent 提交结果待核实。':'操作结果待核实。'}没有自动重发。`
        : result.message || '未提交操作。';
      const notice = {request,action,status:result.status,
        submittedText:['pending','unknown'].includes(result.status)?text:undefined,
        message:result.status === 'unknown' && result.message ? message+' '+result.message : message};
      this.setOperation(task,notice);
      if (result.status === 'accepted') {
        setTimeout(() => { if (!this.disposed && this.operations.get(task) === notice) this.setOperation(task,null); },6000);
        if (action === 'send' && this.task?.id === task && !this.selecting) void this.refreshConversation(false,true);
      }
    }
    async checkOperation(task, explicit) {
      const op = this.operation(task); if (!op || !['pending','unknown'].includes(op.status)) return;
      try { this.handleOperation(task,op.request,op.action,await this.fetch('/operation',{params:{request:op.request}})); }
      catch (error) {
        if (explicit && this.operation(task)?.request === op.request) this.setOperation(task,{...op,status:'unknown',message:'仍未能确认操作结果：'+error.message+' 请检查对话后再发送。'});
      }
    }
  }
  window.AgentBotSessionWorkspace = SessionWorkspace;
})();
