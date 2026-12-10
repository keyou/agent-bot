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
  const plainLinkClick = event => event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey;
  const headerNumbers = new Intl.NumberFormat('zh-CN');
  const headerTokens = new Intl.NumberFormat('en',{notation:'compact',maximumFractionDigits:1});
  const localDateTime = (date,timeZone) => new Intl.DateTimeFormat('sv-SE',{
    timeZone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23',
  }).format(date).replace(' ','T');
  const scheduleDate = (value,timeZone) => {
    const nominal = Date.parse(value+'Z');
    let time = nominal;
    for (let attempt = 0; attempt < 3 && Number.isFinite(time); attempt++) {
      const formatted = localDateTime(time,timeZone);
      if (formatted === value) return new Date(time);
      time += nominal-Date.parse(formatted+'Z');
    }
    throw new Error('该时区中没有这个日期或时间。');
  };
  const scheduleStatuses = {draft:'草稿',enabled:'已启用',paused:'已暂停',completed:'已完成',deleted:'已删除'};
  const scheduleFrequency = cron => {
    if (!cron) return '仅一次';
    const [minute,hour,day,month,week] = cron.split(/\s+/u);
    if (/^\d+$/u.test(minute) && hour === '*' && day === '*' && month === '*' && week === '*') return '每小时';
    if (!/^\d+$/u.test(minute) || !/^\d+$/u.test(hour)) return cron;
    if (/^\d+$/u.test(day) && /^\d+$/u.test(month) && week === '*') return '每年';
    if (month !== '*') return cron;
    if (day === '*' && week === '*') return '每天';
    if (day === '*' && week === '1-5') return '工作日';
    if (day === '*' && /^[0-6]$/u.test(week)) return '每周';
    if (/^\d+$/u.test(day) && week === '*') return '每月';
    return cron;
  };
  const scheduleOptions = [['once','仅一次'],['hourly','每小时'],['daily','每天'],['weekdays','工作日'],
    ['weekly','每周'],['monthly','每月'],['yearly','每年'],['cron','自定义 Cron']];
  const scheduleRunStatuses = {queued:'排队中',dispatching:'准备中',submitting:'提交中',running:'运行中',completed:'已完成',
    failed:'失败',cancelled:'已取消',expired:'已过期',skipped:'已跳过',unknown:'待核实'};
  const labelButton = (node,label) => { if (node.getAttribute('aria-label') !== label) node.setAttribute('aria-label',label); };
  const setText = (node,text) => { if (node.textContent !== text) node.textContent = text; };
  const iconButton = (label,path,className,handler) => {
    const node = button('',handler,className);
    labelButton(node,label);
    node.innerHTML = '<svg class="workspace-icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="'+path+'"/></svg>';
    return node;
  };
  const feishuGroupIcon = () => {
    const icon = make('img','workspace-icon'); icon.src = workspaceFeishuLogo; icon.alt = ''; icon.draggable = false;
    return icon;
  };
  const noImages = [];
  const imageTypes = ['image/png','image/jpeg','image/gif','image/webp'];
  const imageTypesByExtension = {png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',gif:'image/gif',webp:'image/webp'};
  const imageLimit = 5 * 1024 * 1024, draftLimit = 12 * 1024 * 1024;
  const quoteLimitMessage = '文字附件合计不能超过 20,000 字符。';
  const chatImageSizeLimit = 256;
  const chatAnchorParts = '.session-message-text,.session-prompt-quote,.session-message-images > *,.session-message-files,.markdown-body > *';
  const numberChatCode = (code,diff) => {
    const source = code.textContent.replace(/\r\n?/gu,'\n');
    const lines = source.split('\n'), highlighted = workspaceHighlightedLines(code.innerHTML.replace(/\r\n?/gu,'\n'));
    if (highlighted.length !== lines.length) return;
    const tail = source.endsWith('\n') ? '\n' : '';
    if (tail) lines.pop();
    const hunks = diff && lines.some(line => workspacePatchHunkHeader.test(line));
    let oldLine = 0, newLine = 0, oldRemaining = 0, newRemaining = 0, oldWidth = 2, newWidth = 2;
    const rows = lines.map((line,index) => {
      let oldNumber = '', number = hunks ? '' : index+1, change = '';
      const hunk = hunks && workspacePatchHunkHeader.exec(line);
      if (hunk) {
        oldLine = Number(hunk[1]); oldRemaining = Number(hunk[2] ?? 1);
        newLine = Number(hunk[3]); newRemaining = Number(hunk[4] ?? 1);
      } else if (hunks && line.startsWith('+') && newRemaining > 0) {
        number = newLine++; newRemaining--; change = ' session-code-added';
      } else if (hunks && line.startsWith('-') && oldRemaining > 0) {
        oldNumber = oldLine++; oldRemaining--; change = ' session-code-deleted';
      } else if (hunks && line.startsWith(' ') && oldRemaining > 0 && newRemaining > 0) {
        oldNumber = oldLine++; oldRemaining--; number = newLine++; newRemaining--;
      } else if (diff && !hunks) {
        if (highlighted[index].startsWith('<span class="hljs-addition">')) change = ' session-code-added';
        if (highlighted[index].startsWith('<span class="hljs-deletion">')) change = ' session-code-deleted';
      }
      oldWidth = Math.max(oldWidth,String(oldNumber).length); newWidth = Math.max(newWidth,String(number).length);
      return `<span class="session-code-line${change}" data-line="${number}"${hunks ? ` data-old-line="${oldNumber}"` : ''}>${highlighted[index]}</span>`;
    });
    code.classList.add('session-code-lines');
    code.style.setProperty('--code-line-width',newWidth+'ch');
    if (hunks) code.style.setProperty('--old-code-line-width',oldWidth+'ch');
    code.innerHTML = rows.join('\n')+tail;
  };
  const clipboardFiles = clipboard => {
    const files = Array.from(clipboard?.files ?? []);
    if (files.length) return files;
    return Array.from(clipboard?.items ?? []).filter(item=>item.kind === 'file')
      .map(item=>item.getAsFile()).filter(Boolean);
  };
  const previewImageType = file => {
    if (imageTypes.includes(file.type)) return file.type;
    if (file.type && file.type !== 'application/octet-stream') return;
    const extension = /\.(png|jpe?g|gif|webp)$/iu.exec(file.name)?.[1].toLowerCase();
    return imageTypesByExtension[extension];
  };
  const readAttachment = file => new Promise((resolve,reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',',2)[1]);
    reader.onerror = reader.onabort = () => reject(new Error('无法读取附件，请移除后重新添加。'));
    reader.readAsDataURL(file);
  });
  const effortLabel = value => ({none:'无',minimal:'极低',low:'低',medium:'中',high:'高',xhigh:'极高',max:'最高'})[value] ?? value;
  const revokeAttachment = attachment => { if (attachment.src) URL.revokeObjectURL(attachment.src); };
  const draftAttachment = (file,metadata) => {
    const type = file.size && previewImageType(file);
    const preview = type ? (file.type === type ? file : file.slice(0,file.size,type)) : undefined;
    const displaySize = type === 'image/png' ? preview.slice(0,workspacePngHeaderBytes).arrayBuffer()
      .then(bytes => workspacePngDisplaySize(new DataView(bytes))).catch(() => undefined) : undefined;
    return {id:uuid(),file,src:preview ? URL.createObjectURL(preview) : undefined,displaySize,...metadata};
  };
  const declaredChatImageSize = src => {
    const size = /#size=([1-9]\d{0,5})x([1-9]\d{0,5})$/u.exec(src);
    if (size) return [Number(size[1]),Number(size[2])];
  };
  const annotationLocation = item => [item.line && `第 ${item.line} 行`,item.originalLine && `变更前第 ${item.originalLine} 行`].filter(Boolean).join(' · ');
  const fileLineSource = item => Boolean(item.path && (item.line || item.originalLine));
  const fileLocationTitle = (path,line) => (path.split(/[\\/]/u).filter(Boolean).at(-1) || path)+(line ? ':'+line : '');
  const sourceTitle = item => {
    if (!item.path) return item.title || item.label;
    if (!item.originalLine) return fileLocationTitle(item.path,item.line);
    const original = fileLocationTitle(item.originalPath || item.path,item.originalLine)+'（变更前）';
    return item.line ? fileLocationTitle(item.path,item.line)+' · '+original : original;
  };
  const attachmentPrompt = (text,attachments) => text.trim() || (attachments.some(item => item.annotation)
    ? '请阅读所附批注，并处理其中提出的要求。' : attachments.some(item => item.reference) ? '请查看所附引用。' : '');
  const queueCommandText = text => {
    const command = /^\s*\/([a-z]+)(?=\s|$)/iu.exec(text);
    if (command && 'queue'.startsWith(command[1].toLowerCase())) return text.slice(command[0].length).trimStart();
  };
  const queueShortcuts = 'Control+Enter Meta+Enter Alt+Enter';
  const validAnnotationNote = note => typeof note === 'string' && Boolean(note.trim());
  const quoteDetails = source => source.path
    ? [source.path,annotationLocation(source),source.originalPath && '变更前的文件：'+source.originalPath].filter(Boolean).join(' · ')
    : source.sessionId ? '会话 ID '+source.sessionId
      : source.commitId ? [source.repository,source.commitId,source.author,source.committedAt,source.refs].filter(Boolean).join(' · ')
        : [source.label,source.url,source.turn && '轮次 '+source.turn].filter(Boolean).join(' · ');
  const promptQuotes = attachments => attachments.flatMap(({annotation,reference}) => {
    const item = annotation || reference;
    if (!item) return [];
    const {quote,note,anchor: _anchor,...source} = item;
    return [annotation ? {kind:'annotation',source,quote,note} : {kind:'reference',source,quote}];
  });
  const quoteTextLength = quotes => quotes.reduce((total,quote) => total+workspacePromptQuoteTextLength(quote),0);
  const draftQuoteTextLength = attachments => quoteTextLength(promptQuotes(attachments));
  const exceedsQuoteLimit = attachments => draftQuoteTextLength(attachments) > workspacePromptQuoteTextLimit;
  const draftQuote = ({kind,source,quote,note}) => ({id:uuid(),...(kind === 'annotation'
    ? {annotation:{...source,quote,note}} : {reference:{...source,quote}})});
  const attachmentName = item => item.file?.name || sourceTitle(item.annotation || item.reference || {});
  const attachmentBytes = item => item.file?.size ?? 0;
  const validFileSource = item => typeof item.path === 'string' && Boolean(item.path) && item.path.length <= 4096
    && [item.line,item.originalLine].every(line => line === undefined || typeof line === 'string' && /^\d{1,10}(?:–\d{1,10})?$/u.test(line))
    && (item.originalPath === undefined || typeof item.originalPath === 'string' && item.originalPath.length <= 4096);
  const validChatSource = item => typeof item.label === 'string' && Boolean(item.label) && item.label.length <= 120
    && (item.turn === undefined || typeof item.turn === 'string' && item.turn.length <= 400);
  const encodeAttachments = async attachments => {
    const quotes = promptQuotes(attachments);
    if (quoteTextLength(quotes) > workspacePromptQuoteTextLimit) throw new Error(quoteLimitMessage);
    const entries = await Promise.all(attachments.filter(attachment => attachment.file && !attachment.annotation && !attachment.reference)
      .map(async attachment => ({attachment,data:await readAttachment(attachment.file)})));
    const images = entries.filter(({attachment})=>attachment.src).map(({data})=>data);
    const files = entries.filter(({attachment})=>!attachment.src).map(({attachment,data})=>({name:attachment.file.name?.slice(0,255) || 'file',data}));
    return {...(images.length?{images}:{}),...(files.length?{files}:{}),...(quotes.length?{quotes}:{})};
  };
  const timeTool = tool => {
    const start = tool.startedAt, end = tool.completedAt;
    if (!start) return '';
    const format = ms => ms < 1000 ? `${Math.round(ms)} 毫秒` : ms < 60_000 ? `${Number((ms/1000).toFixed(1))} 秒` : `${Math.floor(ms/60_000)} 分 ${Math.floor(ms/1000)%60} 秒`;
    const clock = {hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false};
    const startText = new Date(start).toLocaleTimeString('zh-CN',clock);
    const elapsed = end && end >= start ? `耗时 ${format(end-start)}` : '';
    return elapsed ? `开始 ${startText} · ${elapsed}` : `开始 ${startText}`;
  };
  const executionClock = seconds => {
    const hours = Math.floor(seconds/3600);
    const parts = [Math.floor(seconds/60)%60,seconds%60];
    if (hours) parts.unshift(hours);
    return parts.map(part=>String(part).padStart(2,'0')).join(':');
  };
  const labels = {ready:'空闲',starting:'启动中',running:'执行中',tool_running:'执行中',waiting_for_approval:'等待确认',completed:'已完成',failed:'失败',cancelled:'已停止',unknown:'待核实',closed:'已归档'};
  const status = value => labels[value] || '空闲';
  const taskProgress = {starting:'启动中',running:'正在执行',tool_running:'正在执行',waiting_for_approval:'等待确认'};
  const taskClock = new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const taskDate = new Intl.DateTimeFormat('zh-CN',{month:'long',day:'numeric'});
  const taskFullDate = new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'long',day:'numeric'});
  const chatTime = (timestamp,className) => {
    const date = new Date(timestamp);
    const time = make('time',className,date.toDateString() === new Date().toDateString()
      ? taskClock.format(date) : date.toLocaleString(undefined,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}));
    time.setAttribute('datetime',date.toISOString());
    return time;
  };
  const taskDateLabel = (date, today = new Date()) => {
    if (date.toDateString() === today.toDateString()) return taskClock.format(date);
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate()-1);
    if (date.toDateString() === yesterday.toDateString()) return '昨天';
    return (date.getFullYear() === today.getFullYear() ? taskDate : taskFullDate).format(date);
  };
  const syncRows = (container, before, rows) => {
    const retained = new Set(rows.values());
    for (const row of before.values()) if (!retained.has(row) && row.node.parentNode === container) row.node.remove();
    let next = container.firstChild;
    for (const {node} of rows.values()) {
      if (node !== next) container.insertBefore(node,next);
      next = node.nextSibling;
    }
  };
  const keepOpenGroups = (previous, rows, visibleTools) => {
    if (!visibleTools) return rows;
    const current = new Map([...rows].map(([key,row]) => [row,key])), held = new Map();
    let after = rows.has('prompt') ? 'prompt' : undefined;
    for (const [key,row] of previous) {
      if (current.has(row)) after = current.get(row);
      else if (row.rows && row.node.open && ![...row.rows.keys()].some(id => visibleTools.has(id))) {
        const earlier = held.get(after) || [];
        earlier.push([key,row]); held.set(after,earlier);
      }
    }
    if (!held.size) return rows;
    const merged = new Map(held.get(undefined));
    for (const [key,row] of rows) {
      merged.set(key,row);
      for (const [heldKey,heldRow] of held.get(key) || []) merged.set(heldKey,heldRow);
    }
    return merged;
  };
  const activeTurn = value => ['running','tool_running','waiting_for_approval'].includes(value);
  const queueableTurn = state => state === 'starting' || activeTurn(state);
  const queuedMessage = message => message.queued ?? (message.payload.action === 'queue' && !message.accepted);
  const read = (key,fallback,storage = 'localStorage') => { try { return JSON.parse(window[storage]?.getItem(key)) ?? fallback; } catch { return fallback; } };
  const save = (key,value,storage = 'localStorage') => {
    try { window[storage].setItem(key,JSON.stringify(value)); return true; } catch { return false; }
  };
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
      this.pendingTaskPins = new Set();
      this.creatingChatGroups = new Set();
      this.drafts = new Map(); this.imageDrafts = new Map(); this.operations = new Map(); this.pendingSettings = new Set(); this.heading = make('h2','pane-heading','任务');
      this.draftFiles = new window.AgentBotWorkspaceDraftFiles(base,uuid);
      this.fileRecords = new Set(); this.fileLoads = new Map(); this.loadingDraftFiles = new Set();
      this.chatImageSizeKey = 'agentbot-workspace-chat-image-sizes:'+base;
      const imageSizes = read(this.chatImageSizeKey,[],'sessionStorage');
      this.chatImageSizes = new Map(Array.isArray(imageSizes) ? imageSizes.slice(-chatImageSizeLimit).filter(Array.isArray) : []);
      this.chatImageHandoffs = new Map();
      this.syncChatImageDpr();
      window.addEventListener('resize',this.syncChatImageDpr);
      this.newDraftKey = 'agentbot-workspace-new-draft:'+base;
      const savedDraft = read(this.newDraftKey,null,'sessionStorage');
      this.parkedDrafts = new Map();
      for (const draft of Array.isArray(savedDraft?.drafts) ? savedDraft.drafts : [savedDraft?.draft]) {
        if (typeof draft?.id !== 'string') continue;
        this.parkedDrafts.set(draft.sourceTask,draft);
        if (savedDraft.active === draft.id || savedDraft.active === true) this.resumeNewDraft = draft;
      }
      this.newDraftSaved = Boolean(this.parkedDrafts.size);
      this.pendingTurnActions = new Set();
      this.sendingFromQueue = new Map();
      this.restoringFromQueue = new Map();
      const outbox = read('agentbot-workspace-outbox',[],'sessionStorage');
      this.outboxes = new Map((Array.isArray(outbox) ? outbox : []).map(([task,items]) => [task,
        new Map(items.map(([id,payload,error,startedAt]) => [id,{payload,error,startedAt,images:noImages,restored:true}]))]));
      this.left.classList.add('session-task-pane'); this.chat.classList.add('session-chat-pane');
      this.locked('正在检查工作台会话…'); void this.session();
      this.offline = () => { if (this.csrf) { this.connected = false; this.app.updateSessionStatus(false,'网络已断开'); } };
      this.online = () => { if (this.csrf) this.connect(); };
      window.addEventListener('offline',this.offline); window.addEventListener('online',this.online);
    }
    async fetch(route, options = {}) {
      const {params,body,signal} = options, url = new URL(this.base+route,window.location.href);
      for (const [name,value] of Object.entries(params || {})) if (value !== undefined) url.searchParams.set(name,value);
      const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), options.timeout ?? (body?.images?.length || body?.files?.length ? 60_000 : 15_000));
      const abort = () => controller.abort(); if (signal?.aborted) abort(); else signal?.addEventListener('abort',abort,{once:true});
      try {
        const response = await fetch(url,{cache:'no-store',credentials:'same-origin',signal:controller.signal,
          ...(body === undefined ? {} : {method:'POST',headers:{'content-type':'application/json','x-workspace-csrf':this.csrf || ''},body:JSON.stringify(body)})});
        const reloading = (route === '/session' || response.status === 401)
          && this.app.reloadWorkspaceIfUpdated(response.headers?.get('X-AgentBot-Workspace-Revision'),response.headers?.get('X-AgentBot-Workspace-Instance'));
        const data = await response.json();
        if (!response.ok) {
          if (response.status === 401 && route !== '/login' && this.csrf && !reloading) this.expire();
          throw Object.assign(new Error(data.error || `请求失败（HTTP ${response.status}）`),{status:response.status});
        }
        return reloading ? {...data,reloading:true} : data;
      } finally { clearTimeout(timeout); signal?.removeEventListener('abort',abort); }
    }
    session(autoLogin = true, note) {
      return this.sessionCheck ??= this.checkSession(autoLogin,note).finally(() => { this.sessionCheck = undefined; });
    }
    async checkSession(autoLogin, note) {
      try {
        const data = await this.fetch('/session'); if (this.disposed || data.reloading) return;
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
      this.timelineObserver?.disconnect(); this.closeSettingsMenu();
      this.scheduleDialog?.close();
      if (this.loggingOut) {
        this.resetImageDrafts(); this.resetOutboxes(); this.saveOutboxes();
        this.draftFiles.clear(); this.fileRecords.clear(); this.fileLoads.clear(); this.loadingDraftFiles.clear();
      }
      this.clearImageInteractions();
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
      const selection = task ? this.choose(task,{initial:true,href}) : undefined;
      const resume = this.resumeNewDraft;
      if (resume) {
        this.resumeNewDraft = undefined;
        void Promise.resolve(selection).then(() => {
          if (!this.disposed && this.csrf === csrf && !this.newDraft && this.parkedDrafts.get(resume.sourceTask) === resume) this.openNewTask(resume);
        });
      }
    }
    expire() {
      if (!this.csrf) return;
      this.app.annotations?.cancel();
      this.csrf = undefined; this.stream?.close(); clearTimeout(this.watchdog); this.connected = false;
      this.safeRestartStatus = undefined;
      clearTimeout(this.executionTimer); this.executionTimer = undefined; this.updateHead();
      if (!this.loggingOut) {
        if (this.newDraft) {
          this.parkedDrafts.set(this.newDraft.sourceTask,this.newDraft);
          this.resumeNewDraft = this.newDraft; this.newDraft = undefined;
        }
      } else {
        this.parkedDrafts.clear(); this.newDraft = this.resumeNewDraft = undefined;
      }
      this.saveNewTaskDraft();
      this.selection?.abort(); this.groupRequest?.abort(); this.resetNewer(); this.generation++;
      this.setRemovedHistory();
      this.app.releaseSessionPanels(); this.task = undefined; this.headPlan = []; this.projects.clear();
      this.selecting = false; this.refreshing = undefined; this.app.dataset.taskPending = 'false';
      this.locked('正在检查工作台会话…');
      this.app.updateSessionStatus(false,'未登录');
      void this.session(!this.loggingOut,this.loggingOut ? '已退出工作台。' : '登录已过期，请重新进入。');
    }
    cancelSelection() {
      this.selection?.abort(); this.generation++; this.selecting = false; this.target = this.task?.id;
      this.app.dataset.taskPending = 'false'; this.setChatError(''); this.updateComposer();
      if (this.connected && this.task) void this.refreshConversation(true);
      else void this.loadNewer();
    }
    clearTask() {
      this.app.annotations?.cancel();
      this.leaveDraft();
      this.selection?.abort(); this.resetNewer(); this.generation++; this.target = undefined; this.selecting = false; this.refreshing = undefined;
      this.app.dataset.taskPending = 'false'; this.task = undefined; this.updateHead(); this.turns = []; this.headPlan = [];
      this.lastPosition = this.pendingPosition = this.restoredPosition = undefined;
      this.renderChat(); this.updateSelected();
      if (this.connected) void this.fetch('/focus',{body:{page:this.page,generation:this.generation}}).catch(() => {});
    }
    dispose() {
      this.setRemovedHistory();
      this.timelineObserver?.disconnect(); this.turnVisibility?.disconnect(); this.turnVisibilityEvents?.abort();
      this.closeSettingsMenu(); this.resetImageDrafts(); this.resetOutboxes(); this.clearImageInteractions();
      this.chatImageResolution?.removeEventListener?.('change',this.syncChatImageDpr);
      window.removeEventListener('resize',this.syncChatImageDpr);
      this.scheduleDialog?.close();
      this.draftFiles.dispose();
      this.disposed = true; this.stream?.close(); this.selection?.abort(); this.groupRequest?.abort(); this.resetNewer(); clearTimeout(this.searchTimer); clearTimeout(this.watchdog);
      clearTimeout(this.executionTimer);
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
        const today = new Date(), day = today.toDateString();
        if (day !== this.taskDatesDay) {
          this.taskDatesDay = day;
          for (const time of this.groupList.querySelectorAll('.session-task-time')) time.textContent = taskDateLabel(new Date(time.getAttribute('datetime')),today);
        }
      };
      watch(); stream.addEventListener('heartbeat',watch);
      stream.addEventListener('sync',event => {
        if (this.stream !== stream) return;
        try {
          const version = JSON.parse(event.data);
          if (this.app.reloadWorkspaceIfUpdated(version?.revision,version?.instance)) return;
          this.setSafeRestartStatus(version?.safeRestart);
        } catch { /* Older servers may omit restart metadata. */ }
        watch();
        const wasConnected = this.everConnected; this.connected = this.everConnected = true; this.connectionEpoch++;
        this.app.updateSessionStatus(true,'实时连接');
        if (!this.selecting && this.task) void this.refreshConversation(true);
        if (wasConnected) void this.loadGroups(true);
      });
      stream.addEventListener('tasks',() => { if (this.stream === stream) void this.loadGroups(true); });
      stream.addEventListener('safe-restart',event => {
        if (this.stream !== stream) return;
        try { this.setSafeRestartStatus(JSON.parse(event.data).status); }
        catch { /* A later status or reconnect will resync the banner. */ }
      });
      stream.addEventListener('expired',() => this.expire());
      stream.addEventListener('tail',event => {
        if (this.stream !== stream) return;
        try {
          const data = {...JSON.parse(event.data), version:Number(event.lastEventId), epoch:this.connectionEpoch};
          if (data.taskId !== this.target || data.generation !== this.generation) return;
          if (this.selecting || this.refreshing || this.newerRequest) {
            const previous = this.bufferedTail;
            if (data.value?.queuedPrompts !== undefined) {
              data.queue = {version:data.version,queued:data.value.queued,queuedPrompts:data.value.queuedPrompts};
            } else if (data.value && previous?.epoch === data.epoch) data.queue = previous.queue;
            this.bufferedTail = data;
          } else if (data.taskId === this.task?.id) this.applyTail(data.value);
        } catch { this.setChatError('实时更新无法读取，请刷新对话。',true); }
      });
      stream.onerror = () => {
        if (this.stream !== stream || !this.csrf) return;
        this.connected = false; this.app.updateSessionStatus(false,'正在重连');
        this.app.scheduleWorkspaceVersionCheck(2000);
        if (!this.probing) {
          this.probing = true;
          void this.fetch('/session').then(data => { if (this.stream === stream && !data.reloading && !data.csrf) this.expire(); })
            .catch(() => {}).finally(() => { this.probing = false; });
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
      const actions = make('div','session-task-actions');
      const create = button('新建任务',() => this.openNewTask(),'session-new-task');
      actions.append(create,logout); bar.append(heading,actions);
      const controls = make('div','session-task-controls'), field = this.search = make('input');
      field.type = 'search'; field.placeholder = '搜索任务或项目'; field.setAttribute('aria-label','搜索任务或项目'); field.maxLength = 160;
      const filter = this.filter = make('select'); filter.setAttribute('aria-label','任务筛选');
      for (const [value,title] of [['open','未归档'],['archived','已归档']]) { const o = make('option',null,title); o.value = value; filter.append(o); }
      this.listNote = make('div','session-list-note'); this.listNote.setAttribute('role','status');
      this.groupList = make('div','session-groups');
      const pins = make('section','session-pinned-tasks'), rows = make('div','session-task-rows');
      pins.setAttribute('aria-label','置顶任务'); pins.hidden = true;
      pins.append(make('h3','session-pinned-heading','置顶'),rows);
      this.pinnedView = {node:pins,rows,items:[]};
      this.projectList = make('div','session-projects');
      this.groupList.append(pins,this.projectList);
      field.oninput = event => { if (event.isComposing) return; clearTimeout(this.searchTimer); this.searchTimer = setTimeout(() => this.loadGroups(),220); };
      field.oncompositionend = () => { clearTimeout(this.searchTimer); void this.loadGroups(); };
      filter.onchange = () => { clearTimeout(this.searchTimer); void this.loadGroups(); };
      controls.append(field,filter); this.left.replaceChildren(bar,controls,this.listNote,this.groupList);
    }
    createDialog(caption,parent) {
      const dialog = make('dialog','session-form-dialog'), header = make('header');
      const title = make('h2',null,caption); title.id = 'session-dialog-'+uuid();
      const close = iconButton('关闭','M6 6l12 12M18 6 6 18','session-dialog-close',() => dialog.close());
      dialog.setAttribute('aria-labelledby',title.id); header.append(title,close); dialog.append(header);
      dialog.onclick = event => { if (event.target === dialog) dialog.close(); };
      parent.append(dialog); return dialog;
    }
    dialogField(form,name,field) {
      const label = make('label','session-dialog-field'); label.append(make('span',null,name),field); form.append(label);
    }
    annotationTask() { return this.csrf && !this.input?.disabled ? this.newDraft?.id ?? this.task?.id : undefined; }
    addAnnotation(item,task) {
      if (!task || task !== this.annotationTask()) return '当前任务已切换或无法输入消息。';
      if (!validAnnotationNote(item?.note) || typeof item.quote !== 'string' || !item.quote.trim()) return '批注内容无效。';
      if (item.quote.length > 100_000) return '选中的文字过长，请缩小选区后再添加批注。';
      if (item.path !== undefined ? !validFileSource(item) || ![item.line,item.originalLine].some(Boolean) : !validChatSource(item)) return '批注来源无效。';
      return this.addDraftQuote(task,{annotation:item});
    }
    addReference(item,task) {
      if (!task || task !== this.annotationTask()) return '当前任务已切换或无法输入消息。';
      if (!item || item.quote !== undefined && (typeof item.quote !== 'string' || !item.quote.trim())) return '引用内容无效。';
      if (item.quote?.length > 100_000) return '选中的文字过长，请缩小选区后再添加引用。';
      let reference;
      if (item.url !== undefined) {
        let url;
        if (typeof item.url !== 'string' || item.url.length > 4096) return '引用网址无效。';
        try { url = new URL(item.url); } catch { return '引用网址无效。'; }
        if (!['http:','https:'].includes(url.protocol) || url.username || url.password) return '引用网址无效。';
        reference = {url:url.href,label:typeof item.label === 'string' && item.label.trim().slice(0,160) || url.hostname};
      } else if (item.path !== undefined) {
        if (!validFileSource(item) || !/^[\\/]|^[a-z]:[\\/]/iu.test(item.path)) return '引用文件路径无效。';
        const {path,line,originalLine,originalPath,quote} = item;
        reference = {path,line,originalLine,originalPath,quote,...(item.directory === true ? {directory:true} : {}),
          ...(item.wholeLines === true ? {wholeLines:true} : {})};
      } else if (item.sessionId !== undefined) {
        const {sessionId,title} = item;
        if (typeof sessionId !== 'string' || !/^[^\x00-\x1f\x7f]{1,200}$/u.test(sessionId)
          || typeof title !== 'string' || !title.trim() || title.length > 200) return '引用会话无效。';
        reference = {sessionId,title:title.trim()};
      } else if (item.commitId !== undefined) {
        const {commitId,repository,title,author,committedAt,refs} = item;
        if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(commitId) || typeof repository !== 'string' || !repository || repository.length > 4096 ||
          typeof title !== 'string' || !title.trim()) return '引用提交无效。';
        reference = {commitId,repository,title:title.trim().slice(0,500),author:author?.trim().slice(0,200) || undefined,
          committedAt,refs:refs?.trim().slice(0,500) || undefined};
      } else {
        if (!item.quote || !validChatSource(item)) return '引用来源无效。';
        const {label,turn,quote} = item;
        reference = {label,turn,quote};
      }
      return this.addDraftQuote(task,{reference});
    }
    addDraftQuote(task,item) {
      const items = this.images(task);
      if (exceedsQuoteLimit([...items,item])) return quoteLimitMessage;
      const position = this.position(true);
      this.replaceImages(task,[...items,{id:uuid(),...item}]);
      this.noticeImages(''); this.updateComposer(); this.keepComposerPosition(position);
      this.attachments.scrollLeft = this.attachments.scrollWidth;
    }
    editAnnotation(id,note,task) {
      if (!task || task !== this.annotationTask()) return '当前任务已切换或无法输入消息。';
      if (!validAnnotationNote(note)) return '批注内容无效。';
      const images = this.images(task), existing = images.find(item => item.id === id);
      if (!existing?.annotation) return '这条批注已从草稿移除。';
      if (existing.annotation.note === note.trim()) return;
      const annotation = {...existing.annotation,note:note.trim()};
      const updated = images.map(item => item === existing ? {...item,annotation} : item);
      if (annotation.note.length > existing.annotation.note.length && exceedsQuoteLimit(updated)) return quoteLimitMessage;
      const position = this.position(true);
      this.replaceImages(task,updated);
      this.updateComposer(); this.keepComposerPosition(position);
    }
    removeAnnotation(id,task) {
      if (!task || task !== this.annotationTask()) return '当前任务已切换或无法输入消息。';
      const existing = this.images(task).find(item => item.id === id);
      if (!existing) return;
      if (!existing.annotation) return '无法移除这条批注。';
      this.removeImage(task,id,{focus:false});
    }
    openSchedule() {
      if (!this.task || this.newDraft || this.selecting || this.scheduleDialog?.open) return;
      const task = this.task.id, grant = this.csrf, editor = this.input, original = editor.value, attachments = this.images(task);
      const prompt = attachmentPrompt(original,attachments);
      const dialog = this.scheduleDialog = this.createDialog('定时任务',this.chat);
      dialog.classList.add('session-schedule-dialog');
      const current = () => dialog.open && this.task?.id === task && this.csrf === grant;
      dialog.onclose = () => dialog.remove();
      const history = make('div','session-schedule-history'); history.setAttribute('aria-label','本会话的定时任务');
      const feedback = make('p','session-schedule-feedback'); feedback.setAttribute('role','status');
      const area = make('div'); dialog.append(area,history,feedback);
      let offset = 0, version = 0;
      const load = async (more = false) => {
        const loading = ++version;
        if (!more) { offset = 0; history.replaceChildren(make('p','session-muted','正在读取定时任务…')); }
        try {
          const data = await this.fetch('/schedules',{params:{task,offset}});
          if (!current() || version !== loading) return;
          if (!more) history.replaceChildren();
          for (const job of data.jobs) history.append(this.scheduleRow(job,current,edit,async (action,revision) => {
            await this.fetch('/schedules/action',{body:{task,job:job.id,revision,action},timeout:60_000});
            if (current()) { feedback.textContent = '定时任务已更新。'; void load(); }
          }));
          offset += data.jobs.length;
          if (!offset) history.append(make('p','session-muted','暂无定时任务。'));
          if (data.more) {
            const next = button('更多',() => { next.remove(); void load(true); },'session-more'); history.append(next);
          }
        } catch (error) { if (current() && version === loading) history.replaceChildren(make('p','session-error',error.message),button('重试',() => void load(),'session-more')); }
      };
      let usedDraft = false;
      const edit = job => {
        feedback.textContent = '';
        if (!job && (usedDraft || !(prompt || attachments.length))) {
          area.replaceChildren(make('p','session-schedule-feedback','在聊天框输入消息或添加附件后可创建定时任务。')); return;
        }
        area.replaceChildren(this.scheduleForm(job,prompt,attachments,current,async (schedule,request) => {
          if (job) {
            await this.fetch('/schedules/action',{body:{task,job:job.id,revision:job.revision,action:'edit',schedule}});
          } else {
            const encoded = await encodeAttachments(attachments);
            if (!current()) return;
            await this.fetch('/schedules',{body:{task,request,schedule,...encoded}});
            usedDraft = true;
            if (this.task?.id === task && this.csrf === grant && this.images(task) === attachments && editor === this.input && editor.value === original) {
              editor.value = ''; this.setDraft(task,''); this.replaceImages(task,[]); this.updateComposer();
            }
          }
          if (current()) { edit(); feedback.textContent = job ? '定时任务已保存。' : '定时任务已创建。'; void load(); }
        },() => edit()));
      };
      edit();
      dialog.showModal(); void load();
    }
    scheduleRow(job,current,onEdit,onAction) {
      const row = make('details','session-schedule-row'), summary = make('summary');
      const time = job.nextRunAt ?? (job.at ? Date.parse(job.at) : undefined);
      const dateLabel = value => new Intl.DateTimeFormat('zh-CN',{dateStyle:'short',timeStyle:'short',timeZone:job.timeZone}).format(value);
      const details = [scheduleStatuses[job.status] || job.status,scheduleFrequency(job.cron),time === undefined ? '' : dateLabel(time)].filter(Boolean);
      summary.append(make('span','session-schedule-prompt',job.name || job.prompt),make('small','session-muted',details.join(' · ')));
      row.append(summary);
      if (job.prompt) row.append(make('p','session-schedule-preview',job.prompt));
      const names = [...(job.images ? [`${job.images} 张图片`] : []),...(job.files || []),...(job.quotes ? [`${job.quotes} 条引用或批注`] : [])];
      if (names.length) row.append(make('div','session-muted session-schedule-attachments',names.join(' · ')));
      if (job.notice) row.append(make('p','session-muted',job.notice));
      const actions = make('div','session-schedule-actions'), feedback = make('div','session-muted'); feedback.setAttribute('role','status');
      const runAction = (label,action) => button(label,async () => {
        const controls = [...actions.querySelectorAll('button')]; controls.forEach(control => { control.disabled = true; });
        try { await onAction(action,job.revision); }
        catch (error) { if (current()) feedback.textContent = error.message; }
        finally { controls.forEach(control => { control.disabled = false; }); }
      },'session-quiet');
      actions.append(button('编辑',() => onEdit(job),'session-quiet'));
      if (job.status === 'draft') actions.append(runAction('启用','confirm'));
      if (job.status === 'enabled') actions.append(runAction('暂停','pause'));
      if (job.status === 'paused') actions.append(runAction('恢复','resume'));
      if (job.status !== 'draft') actions.append(runAction('立即执行','run'));
      const remove = runAction('确认删除','delete'); remove.hidden = true;
      const ask = button('删除',() => { remove.hidden = !remove.hidden; },'session-quiet');
      actions.append(ask,remove);
      const runs = make('details','session-schedule-runs'); runs.append(make('summary',null,'最近运行'));
      const log = make('ul'); runs.append(log);
      runs.ontoggle = async () => {
        if (!runs.open) return;
        log.replaceChildren(make('li','session-muted','正在读取…'));
        try {
          const data = await this.fetch('/schedules/runs',{params:{task:this.task.id,job:job.id}});
          if (!current() || !runs.open) return;
          log.replaceChildren(...data.runs.map(run => make('li',null,[dateLabel(run.scheduledFor),scheduleRunStatuses[run.status],run.detail].filter(Boolean).join(' · '))));
          if (!data.runs.length) log.append(make('li','session-muted','暂无运行记录。'));
        } catch (error) { if (current()) log.replaceChildren(make('li','session-muted',error.message)); }
      };
      row.append(actions,feedback,runs); return row;
    }
    scheduleForm(job,prompt,attachments,current,saveSchedule,cancel) {
      const form = make('form','session-schedule-form'), fields = make('div','session-schedule-fields');
      const name = make('input'), frequency = make('select'), date = make('input'), cron = make('input'), timeZone = make('input'), end = make('input');
      timeZone.value = job?.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone; timeZone.required = true;
      date.type = end.type = 'datetime-local';
      const initialTime = job ? job.at ?? job.startsAt : Date.now()+30*60_000;
      if (initialTime !== undefined) date.value = localDateTime(new Date(initialTime),timeZone.value);
      if (job?.endsAt) end.value = localDateTime(new Date(job.endsAt),timeZone.value);
      name.maxLength = 120; name.placeholder = '定时任务';
      name.value = job?.name || prompt.split('\n')[0].slice(0,120) || (attachments[0] && attachmentName(attachments[0])?.slice(0,120)) || '';
      for (const [value,label] of scheduleOptions) {
        const option = make('option',null,label); option.value = value; option.selected = value === (job?.cron ? 'cron' : 'once'); frequency.append(option);
      }
      cron.value = job?.cron || ''; cron.maxLength = 120; cron.placeholder = '0 9 * * 1-5';
      let message;
      this.dialogField(form,'名称',name);
      if (job) {
        message = make('textarea'); message.rows = 3; message.maxLength = 24_000; message.value = job.prompt;
        this.dialogField(form,'Prompt',message);
      } else if (prompt) form.append(make('p','session-schedule-preview',prompt));
      const names = job ? [...(job.images ? [`${job.images} 张图片`] : []),...(job.files || []),...(job.quotes ? [`${job.quotes} 条引用或批注`] : [])]
        : attachments.map(attachmentName);
      if (names.length) form.append(make('div','session-muted session-schedule-attachments',names.join(' · ')));
      form.append(fields); this.dialogField(fields,'频率',frequency); this.dialogField(fields,'执行时间',date); this.dialogField(form,'Cron 表达式（五段）',cron);
      const advanced = make('details','session-schedule-advanced'), settings = make('div','session-schedule-fields');
      advanced.append(make('summary',null,'高级设置'),settings);
      const maxDelay = make('input'), catchUp = make('input');
      for (const [input,min,value] of [[maxDelay,1,job?.maxDelayMinutes ?? 60],[catchUp,0,job?.catchUpMinutes ?? 0]]) {
        input.type = 'number'; input.min = String(min); input.max = '10080'; input.value = String(value); input.required = true;
      }
      this.dialogField(settings,'时区（IANA）',timeZone); this.dialogField(settings,'结束时间（可选）',end);
      this.dialogField(settings,'最长等待（分钟）',maxDelay); this.dialogField(settings,'补跑窗口（分钟，0 为跳过）',catchUp);
      form.append(advanced);
      const syncFields = () => {
        const once = frequency.value === 'once', custom = frequency.value === 'cron';
        date.required = !custom;
        date.parentElement.firstElementChild.textContent = `${once ? '执行时间' : '开始时间'}（${timeZone.value.trim()}）`;
        cron.required = custom; cron.parentElement.hidden = !custom; end.parentElement.hidden = once;
      };
      frequency.onchange = timeZone.oninput = syncFields; syncFields();
      const actions = make('div','session-schedule-actions'), feedback = make('div','session-muted'); feedback.setAttribute('role','status');
      const submit = button(job ? '保存设置' : '创建定时任务',undefined,'session-primary'); submit.type = 'submit';
      if (job) actions.append(button('取消编辑',cancel,'session-quiet'));
      actions.append(submit); form.append(actions,feedback);
      let sent, request;
      form.onsubmit = async event => {
        event.preventDefault(); if (!current() || submit.disabled) return;
        const timeZoneName = timeZone.value.trim(), type = frequency.value;
        try {
          if (!timeZoneName) throw new Error('请输入时区。');
          const start = date.value ? scheduleDate(date.value,timeZoneName) : undefined;
          const timing = {};
          if (type === 'once') {
            if (!start || start.getTime() <= Date.now()) throw new Error('请选择未来的执行时间。');
            timing.at = start.toISOString();
          } else {
            if (type === 'cron') timing.cron = cron.value.trim();
            else {
              const nominal = new Date(date.value+'Z'), minute = nominal.getUTCMinutes(), hour = nominal.getUTCHours(), day = nominal.getUTCDate();
              const rules = {hourly:'* * * *',daily:`${hour} * * *`,weekdays:`${hour} * * 1-5`,weekly:`${hour} * * ${nominal.getUTCDay()}`,
                monthly:`${hour} ${day} * *`,yearly:`${hour} ${day} ${nominal.getUTCMonth()+1} *`};
              timing.cron = `${minute} ${rules[type]}`;
            }
            if (start) timing.startsAt = start.toISOString();
            if (end.value) timing.endsAt = scheduleDate(end.value,timeZoneName).toISOString();
          }
          const schedule = { name:name.value.trim() || '定时任务',prompt:message ? message.value.trim() : prompt,timeZone:timeZoneName,
            maxDelayMinutes:Number(maxDelay.value),catchUpMinutes:Number(catchUp.value),...timing };
          const next = JSON.stringify(schedule);
          if (sent !== next) { sent = next; request = uuid(); }
          submit.disabled = true; feedback.textContent = '';
          await saveSchedule(schedule,request);
        } catch (error) { if (current()) feedback.textContent = error.message; }
        finally { submit.disabled = false; }
      };
      return form;
    }
    openNewTask(restored) {
      if (!this.csrf) return;
      this.app.annotations?.cancel();
      if (this.selecting) this.cancelSelection();
      const task = this.task, resume = this.newDraft || restored || this.parkedDrafts.get(task?.id);
      this.newDraft = resume || {
        id:uuid(),request:uuid(),text:'',sourceTask:task?.id,directory:task?.project.root,
        agent:task?.agent,provider:task?.provider,model:task?.model,thinking:task?.thinking,
      };
      const draft = this.newDraft;
      this.parkedDrafts.delete(draft.sourceTask);
      if (resume) void this.restoreDraftFiles(draft.id);
      this.setChatError('');
      this.input.value = draft.text; this.noticeImages(''); this.updateDraftView();
      this.app.navigate(() => { this.app.selectPane('chat'); this.app.applyLayout(); });
      this.input.focus();
      if (draft.agents) return;
      const grant = this.csrf;
      void this.fetch('/task-agents').then(data => {
        if (this.csrf !== grant || (this.newDraft !== draft && this.parkedDrafts.get(draft.sourceTask) !== draft)) return;
        draft.agents = data.agents;
        if (!data.agents.some(agent=>agent.name === draft.agent)) {
          Object.assign(draft,{agent:data.defaultAgent ?? data.agents[0]?.name,provider:undefined,model:undefined,thinking:undefined,request:uuid()});
        }
        if (this.newDraft === draft) { this.updateDraftView(); if (!draft.agent) this.setChatError('未配置支持 Workspace 的 App Server Agent。'); }
      }).catch(error => { if (this.newDraft === draft && this.csrf === grant) this.setChatError(error.message); });
    }
    leaveDraft(discard = false) {
      const draft = this.newDraft;
      if (!draft) return;
      this.app.annotations?.cancel();
      draft.text = this.input.value; this.newDraft = undefined;
      if (discard) this.replaceImages(draft.id,[]);
      else this.parkedDrafts.set(draft.sourceTask,draft);
      this.closeSettingsMenu();
      this.input.value = this.task ? this.draft(this.task.id) : '';
      this.noticeImages(''); this.setChatError(''); this.updateDraftView();
      this.app.applyLayout();
    }
    saveNewTaskDraft() {
      const drafts = [...this.parkedDrafts.values()];
      if (this.newDraft) drafts.push(this.newDraft);
      if (drafts.length) {
        this.newDraftSaved = save(this.newDraftKey,{active:(this.newDraft ?? this.resumeNewDraft)?.id,
          drafts:drafts.map(({id,request,text,sourceTask,directory,agent,provider,model,thinking,creationTitle,filesCollapsed}) =>
            ({id,request,text,sourceTask,directory,agent,provider,model,thinking,creationTitle,filesCollapsed}))},'sessionStorage');
      } else if (this.newDraftSaved) {
        this.newDraftSaved = false;
        save(this.newDraftKey,null,'sessionStorage');
      }
    }
    updateDraftView() {
      const draft = this.newDraft, submission = draft?.sending;
      this.saveNewTaskDraft();
      this.chat.toggleAttribute('data-draft',Boolean(draft));
      this.body.hidden = Boolean(draft && !submission);
      this.composer.hidden = Boolean(submission);
      this.draftPreview.hidden = !submission;
      if (!submission) this.draftPreview.replaceChildren();
      else if (!this.draftPreview.firstElementChild)
        this.draftPreview.append(this.outgoingNode(submission.message),this.pendingOutput(submission.label));
      else setText(this.draftPreview.lastElementChild,submission.label);
      this.updatePlan(this.headPlan);
      this.draftTools.hidden = !draft;
      this.draftTools.replaceChildren();
      if (draft) {
        const project = button(draft.directory ? draft.directory.split(/[\\/]/u).filter(Boolean).at(-1) : '选择项目目录',
          () => this.openDraftProject(draft),'session-draft-project');
        if (draft.directory) project.dataset.tooltip = draft.directory;
        project.disabled = Boolean(draft.sending);
        this.draftTools.append(project);
        if (draft.directory) {
          const clear = iconButton('清除项目','M6 6l12 12M18 6 6 18','session-clear-project',() => {
            draft.directory = undefined; draft.request = uuid(); this.updateDraftView();
          });
          clear.disabled = project.disabled; this.draftTools.append(clear);
        }
        const cancel = button('取消草稿',() => this.leaveDraft(true),'session-quiet'); cancel.disabled = project.disabled;
        this.draftTools.append(cancel);
      }
      this.renderChatHeader(); this.updateComposer();
    }
    openDraftProject(draft) {
      if (draft.sending) return;
      const dialog = this.createDialog('选择项目目录',this.chat);
      const form = make('form'), input = make('input');
      input.placeholder = '输入主机上的绝对目录路径'; input.required = true; input.maxLength = 4096; input.value = draft.directory || '';
      this.dialogField(form,'目录路径',input);
      const apply = make('button','session-dialog-submit','选择目录'); apply.type = 'submit';
      const chooseProject = root => {
        draft.directory = root; draft.request = uuid(); dialog.close(); this.setChatError(''); this.updateDraftView();
      };
      const projects = make('div','session-project-choices');
      for (const { group:project } of this.projects.values()) {
        if (!project?.root) continue;
        const choice = button(project.name,() => chooseProject(project.root)); choice.dataset.tooltip = project.root; projects.append(choice);
      }
      form.append(projects,apply); dialog.append(form);
      form.onsubmit = event => { event.preventDefault(); const root = input.value.trim().replace(/^"(.+)"$/u,'$1'); if (root) chooseProject(root); };
      dialog.addEventListener('close',() => dialog.remove(),{once:true});
      dialog.showModal(); input.focus();
    }
    listParams() { return {q:this.search.value.trim(),archived:this.filter.value === 'archived'?'1':undefined}; }
    async loadGroups(refresh = false, more = false) {
      if (!this.csrf || this.disposed) return;
      if (refresh && this.groupPending) { this.groupRefresh = true; return; }
      this.groupRequest?.abort(); const controller = this.groupRequest = new AbortController();
      this.groupPending = true;
      const params = this.listParams(), last = more ? [...this.projects.keys()].at(-1) : undefined;
      if (!refresh) this.listNote.replaceChildren(make('span',null,'正在加载项目…'));
      try {
        const data = await this.fetch('/tasks',{params:{...params,after:last},signal:controller.signal});
        if (controller.signal.aborted || !this.csrf) return;
        this.listNote.replaceChildren();
        this.renderPinnedTasks(data.pinned ?? []);
        if (refresh && this.projects.size > 30) {
          for (const view of this.projects.values()) if (view.node.open) void this.loadGroup(view,false,true);
          return;
        }
        if (!refresh && !more) { this.projectList.replaceChildren(); this.projects.clear(); }
        const ids = new Set(data.groups.map(group => group.id));
        if (refresh) for (const [id,view] of this.projects) if (!ids.has(id)) { view.node.remove(); this.projects.delete(id); }
        for (const group of data.groups) {
          let view = this.projects.get(group.id);
          if (!view) { view = this.createGroup(group); this.projects.set(group.id,view); }
          view.title.textContent = group.name; view.count.textContent = String(group.count);
          view.summary.dataset.tooltip = group.root || group.name;
          if (view.node.open) void this.loadGroup(view,false,refresh);
        }
        this.groupMore?.remove();
        if (data.more) { this.groupMore = button('更多项目',() => this.loadGroups(false,true),'session-more'); this.projectList.append(this.groupMore); }
        if (!this.projects.size) this.listNote.textContent = params.q ? '没有匹配的任务。' : '暂无'+(params.archived?'已归档':'未归档')+'任务。';
      } catch (error) {
        if (!controller.signal.aborted && this.csrf) this.listNote.replaceChildren(make('span','session-error',refresh?'任务列表暂未更新。':error.message),button('重试',() => this.loadGroups(),'session-quiet'));
      } finally {
        if (this.groupRequest === controller) {
          this.groupPending = false;
          if (this.groupRefresh) { this.groupRefresh = false; void this.loadGroups(true); }
        }
      }
    }
    renderPinnedTasks(items) {
      const view = this.pinnedView;
      if (this.taskRename?.view === view && this.taskRename.row.isConnected) return;
      const signature = JSON.stringify(items);
      if (view.signature === signature) return;
      const active = document.activeElement;
      const focused = active && view.rows.contains(active) ? active.dataset.sessionTask : undefined;
      view.items = items; view.signature = signature;
      view.rows.replaceChildren(...items.map(item => this.taskButton(item,view)));
      view.node.hidden = !items.length;
      if (focused) {
        const replacement = [...this.groupList.querySelectorAll('button[data-session-task]')]
          .find(node => node.dataset.sessionTask === focused && !node.closest('details:not([open])'));
        (replacement ?? this.search).focus({preventScroll:true});
      }
    }
    createGroup(group) {
      const node = make('details','session-project'), summary = make('summary'), title = make('span','session-project-title',group.name), count = make('span','session-project-count'), rows = make('div','session-task-rows');
      const view = {node,summary,title,count,rows,group,items:[],pages:1,sequence:0};
      summary.append(title,count); node.append(summary,rows); this.projectList.append(node);
      node.open = Boolean(this.search.value || this.openGroups.has(group.id) || this.task?.project.id === group.id || this.projects.size === 0);
      node.ontoggle = () => {
        if (node.open) { this.openGroups.add(group.id); void this.loadGroup(view,false,Boolean(view.signature)); }
        else this.openGroups.delete(group.id);
        if (!this.search.value) save('agentbot-workspace-groups',[...this.openGroups].slice(-100));
      };
      return view;
    }
    async loadGroup(view, more = false, refresh = false) {
      if (!this.csrf) return;
      if (this.taskRename?.view === view && this.taskRename.row.isConnected) return;
      if (view.loading) { if (refresh) view.refresh = true; return; }
      view.loading = true; view.refresh = false;
      const sequence = ++view.sequence, params = this.listParams();
      if (!refresh && !more) view.rows.replaceChildren(make('div','session-list-note','加载任务…'));
      try {
        const readPage = after => this.fetch('/tasks',{params:{...params,project:view.group.id,after}});
        let {items,more:hasMore} = await readPage(more ? view.items.at(-1)?.id : undefined);
        const current = () => view.node.isConnected && sequence === view.sequence && Boolean(this.csrf);
        const pages = refresh ? view.pages : 1;
        for (let page = 1; page < pages && current() && hasMore && items.length; page++) {
          const next = await readPage(items.at(-1).id);
          const merged = [...new Map([...items,...next.items].map(item => [item.id,item])).values()];
          if (merged.length === items.length) break;
          items = merged; hasMore = next.more;
        }
        if (!current() || this.taskRename?.view === view && this.taskRename.row.isConnected) return;
        if (more) {
          items = [...new Map([...view.items,...items].map(item => [item.id,item])).values()];
          if (items.length > view.items.length) view.pages++;
        } else if (!refresh) view.pages = 1;
        const signature = JSON.stringify([items,hasMore]);
        if (signature !== view.signature) {
          const active = document.activeElement;
          const focused = active && view.rows.contains(active) ? active.dataset.sessionTask : undefined;
          view.items = items; view.signature = signature;
          view.rows.replaceChildren(...items.map(item => this.taskButton(item,view)));
          if (hasMore) view.rows.append(button('更多任务',() => this.loadGroup(view,true),'session-more'));
          if (focused) [...view.rows.querySelectorAll('[data-session-task]')].find(node => node.dataset.sessionTask === focused)?.focus({preventScroll:true});
        }
      } catch (error) {
        if (view.node.isConnected && !refresh) { view.signature = undefined; view.rows.replaceChildren(make('span','session-list-note session-error',error.message),button('重试',() => this.loadGroup(view),'session-quiet')); }
      } finally {
        view.loading = false;
        if (view.refresh && view.node.isConnected && view.node.open) { view.refresh = false; void this.loadGroup(view,false,true); }
      }
    }
    taskButton(item,view) {
      const label = item.title || '未命名任务';
      const node = button('',() => this.choose(item.id),'session-task'), title = make('span','session-task-title',label);
      const dot = make('span','session-dot'); dot.dataset.status = item.status; dot.setAttribute('aria-hidden','true');
      const details = make('span','session-task-details'), line = make('span','session-task-line');
      const progress = taskProgress[item.status], subtitle = progress
        ? (item.promptPreview ? progress+'：'+item.promptPreview : progress) : item.promptPreview || status(item.status);
      line.append(title);
      const updated = new Date(item.updatedAt);
      let updatedLabel;
      if (item.updatedAt && Number.isFinite(updated.getTime())) {
        const time = make('time','session-task-time',taskDateLabel(updated));
        time.setAttribute('datetime',updated.toISOString()); line.append(time);
        updatedLabel = '更新于 '+taskFullDate.format(updated)+' '+taskClock.format(updated);
      }
      details.append(line,make('span','session-task-subtitle',subtitle));
      node.append(dot,details); node.dataset.sessionTask = item.id;
      node.dataset.tooltipOverflow = '.session-task-title';
      labelButton(node,[label,subtitle,!progress && item.promptPreview ? status(item.status) : null,item.agent,updatedLabel].filter(Boolean).join(' · '));
      node.oncontextmenu = event => {
        const task = this.annotationTask(), annotations = this.app.annotations;
        const pinned = this.pinnedView.items.some(entry => entry.id === item.id);
        annotations.showReferenceMenu(event,node,[
          ['quote','引用该会话',() => annotations.addReference({sessionId:item.id,title:label},task)],
          ['pencil','重命名',() => this.beginTaskRename(item,view,node)],
          [pinned?'unpin':'pin',pinned?'Unpin':'Pin',() => void this.setTaskPinned(item.id,!pinned)],
        ]);
      };
      if (item.id === this.task?.id) node.setAttribute('aria-current','true'); return node;
    }
    async setTaskPinned(task,pinned) {
      if (!this.csrf || this.pendingTaskPins.has(task)) return;
      const csrf = this.csrf;
      this.pendingTaskPins.add(task);
      try {
        await this.fetch('/task-pin',{body:{task,pinned}});
        if (this.csrf === csrf) await this.loadGroups(true);
      } catch (error) {
        if (this.csrf === csrf) this.listNote.textContent = error.message;
      } finally { this.pendingTaskPins.delete(task); }
    }
    beginTaskRename(item,view,node) {
      if (!node.isConnected || this.taskRename?.saving) return;
      if (this.taskRename) this.finishTaskRename(this.taskRename);
      const row = make('div','session-task session-task-editing');
      row.dataset.sessionTask = item.id;
      if (item.id === this.task?.id) row.setAttribute('aria-current','true');
      row.append(...node.childNodes); node.replaceWith(row);
      const input = make('input','session-task-rename');
      input.type = 'text'; input.maxLength = 120; input.value = item.title || '';
      input.setAttribute('aria-label','会话标题'); input.setAttribute('enterkeyhint','done');
      row.querySelector('.session-task-title').replaceWith(input);
      const error = make('span','session-task-rename-error'); error.hidden = true;
      error.setAttribute('role','alert'); row.querySelector('.session-task-details').append(error);
      const edit = this.taskRename = {item,view,row,input,error};
      input.oninput = () => { error.hidden = true; };
      input.onkeydown = event => {
        if (event.isComposing || event.keyCode === 229 || !['Enter','Escape'].includes(event.key)) return;
        event.preventDefault(); event.stopPropagation();
        if (edit.saving) return;
        if (event.key === 'Escape') this.finishTaskRename(edit);
        else void this.saveTaskRename(edit);
      };
      input.focus({preventScroll:true}); input.select?.();
    }
    async saveTaskRename(edit) {
      const title = edit.input.value.trim();
      if (!title) { edit.error.textContent = '请输入会话标题。'; edit.error.hidden = false; return; }
      if (title === edit.item.title) { this.finishTaskRename(edit); return; }
      edit.saving = true; edit.input.readOnly = true; edit.error.hidden = true;
      try {
        const saved = await this.fetch('/task-title',{method:'POST',body:{task:edit.item.id,title}});
        edit.item.title = saved.title;
        if (this.task?.id === edit.item.id) {
          this.task.title = saved.title;
          this.renderChatHeader();
        }
        this.finishTaskRename(edit);
      } catch (error) {
        edit.saving = false; edit.input.readOnly = false;
        edit.error.textContent = error.message; edit.error.hidden = false;
      }
    }
    finishTaskRename(edit) {
      if (this.taskRename !== edit) return;
      this.taskRename = undefined;
      if (!edit.row.isConnected) return;
      const focused = document.activeElement === edit.input;
      const node = this.taskButton(edit.item,edit.view);
      edit.row.replaceWith(node);
      if (focused) node.focus({preventScroll:true});
      if (edit.view.loading) edit.view.sequence++;
      if (edit.view === this.pinnedView || this.pinnedView.items.some(item => item.id === edit.item.id)) void this.loadGroups(true);
      else void this.loadGroup(edit.view,false,true);
    }
    updateSelected() {
      for (const node of this.groupList?.querySelectorAll('[data-session-task]') || []) {
        if (node.dataset.sessionTask === this.task?.id) node.setAttribute('aria-current','true'); else node.removeAttribute('aria-current');
      }
    }
    async choose(taskId, nav = {}) {
      if (this.newDraft && this.newDraft !== nav.sentDraft) this.leaveDraft();
      if (!this.csrf || !taskId || this.task?.id === taskId && !nav.history && !this.selecting) {
        if (this.task?.id === taskId) this.app.navigate(() => this.app.selectPane('chat'),true);
        return;
      }
      if (this.task?.id !== taskId) this.app.annotations?.cancel();
      this.selection?.abort(); this.resetNewer(); const controller = this.selection = new AbortController();
      this.closeSettingsMenu();
      if (this.scheduleDialog?.open) this.scheduleDialog.close();
      const generation = ++this.generation; this.target = taskId; this.selecting = true; this.bufferedTail = undefined; this.refreshing = undefined;
      this.app.dataset.taskPending = 'true';
      const position = nav.position?.chat || (nav.href ? this.app.chatPositionFromUrl(nav.href) : this.app.savedSessionChat(taskId));
      const anchor = position?.turn;
      let snapshot;
      if (!nav.sentDraft) this.setChatError('正在打开任务…');
      this.updateComposer();
      try {
        const [data] = await Promise.all([this.loadTask(taskId,generation,anchor,controller.signal),this.restoreDraftFiles(taskId)]);
        snapshot = data;
        if (controller.signal.aborted || !this.csrf || generation !== this.generation) return;
        this.app.activateTaskPanel(data.task,nav,() => {
          if (nav.sentDraft && this.newDraft === nav.sentDraft) this.leaveDraft(true);
          this.imageDialog?.open && this.imageDialog.close();
          this.imageNotice.hidden = true;
          this.task = data.task; this.updateHead(data.head,data.headStatus,data.execution);
          this.setPlanOpen(false); this.updatePlan(data.plan);
          this.setRemovedHistory();
          this.turns = data.turns; this.more = data.more; this.turnVisibility?.disconnect(); this.turnNodes.clear(); this.timeline.replaceChildren();
          this.setRemovedHistory(data.removedHistory);
          this.clearChatImageHandoffs();
          this.restoredPosition = undefined; this.pendingPosition = position || {bottom:true};
          this.input.value = this.draft(taskId); this.checkOperation(taskId,false);
          this.outboxRows = new Map(); this.outbox.replaceChildren();
          this.renderConversation(); this.updateSelected(); this.checkRestoredMessages(taskId);
          const project = this.projects.get(this.task.project.id);
          if (project && !project.node.open) project.node.open = true;
        });
        this.setChatError('');
        if (!nav.history && !nav.initial && !this.left.clientHeight) this.chatTitle.focus({preventScroll:true});
      } catch (error) {
        if (!controller.signal.aborted && this.csrf) {
          if (nav.sentDraft && this.newDraft === nav.sentDraft) this.leaveDraft(true);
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
          if (this.connected && this.task && (!snapshot || snapshot.epoch !== this.connectionEpoch)) void this.refreshConversation(true);
          else { this.drainTail(snapshot); void this.loadNewer(); }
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
      if (!tail || tail.taskId !== this.task?.id || tail.generation !== this.generation || tail.epoch !== this.connectionEpoch) return;
      const afterSnapshot = version => snapshot?.epoch !== tail.epoch || version > snapshot.version;
      if (!afterSnapshot(tail.version)) return;
      const queue = tail.queue;
      const value = tail.value && queue && afterSnapshot(queue.version)
        ? {...tail.value,queued:queue.queued,queuedPrompts:queue.queuedPrompts} : tail.value;
      this.applyTail(value);
    }
    updateHead(head, status, execution) {
      this.head = head; this.headStatus = status; this.execution = execution;
    }
    applyTail(data) {
      if (!this.task) return;
      if (!data) { this.resetNewer(); this.updateHead(); this.updatePlan(); this.setChatError('此任务已不可用。'); this.task.status = 'closed'; this.updateComposer(); return; }
      Object.assign(this.task,data.task);
      if (data.queued !== undefined) this.task.queued = data.queued;
      if (data.queuedPrompts !== undefined) this.task.queuedPrompts = data.queuedPrompts;
      this.app.filesPanel.setTaskDirectories(this.task.directories);
      const next = data.turn, last = this.turns.at(-1), previousHead = this.head;
      this.updateHead(next?.id,next?.status,data.execution);
      this.updatePlan(data.plan);
      const promoted = next?.promptRequestId && next.promptRequestId === last?.promptRequestId
        && last.id.startsWith('pending_') && !next.id.startsWith('pending_');
      if (next && (next.id === last?.id || promoted)) {
        this.turns[this.turns.length-1] = next;
        this.redraw();
        if (!promoted && previousHead && previousHead !== next.id) void this.refreshConversation(false);
      } else if (next && (data.parent === last?.id || !last && !data.parent)) {
        this.turns.push(next); this.redraw();
      } else if (!last || !next) {
        if (last || next) void this.refreshConversation(false);
      } else void this.loadNewer();
      if (this.newerFailed && this.head && !this.hasNewer()) { this.newerFailed = false; this.setChatError(''); }
      this.updateComposer(); this.renderChatHeader();
    }
    hasNewer() { return Boolean(this.head && this.turns.length && this.turns.at(-1).id !== this.head); }
    resetNewer() { this.newerRequest?.abort(); this.newerRequest = undefined; this.newerFailed = false; }
    async loadNewer() {
      if (!this.csrf || !this.task || this.selecting || this.refreshing || this.newerRequest || this.newerFailed || !this.hasNewer()) return;
      const task = this.task.id, after = this.turns.at(-1).id, epoch = this.connectionEpoch;
      const controller = this.newerRequest = new AbortController();
      let snapshot, resetBranch = false;
      try {
        const data = await this.fetch('/task',{params:{task,after,page:this.connected?this.page:undefined},signal:controller.signal});
        if (this.newerRequest !== controller) return;
        if (data.turns.length === 0 && data.head !== after) throw new Error('未能继续读取对话。');
        snapshot = data.version === undefined ? undefined : {...data,epoch};
        this.pendingPosition = this.position();
        this.turns.push(...data.turns);
        this.updateHead(data.head,data.headStatus,data.execution); this.task = data.task; this.updatePlan(data.plan);
        this.setRemovedHistory(data.removedHistory);
        this.app.filesPanel.setTaskDirectories(this.task.directories);
        this.renderConversation(); this.setChatError('');
      } catch (error) {
        if (this.newerRequest !== controller) return;
        if (error.status === 409) resetBranch = true;
        else {
          this.newerFailed = true;
          this.setChatError('后续对话读取失败：'+error.message,false,() => { this.newerFailed = false; void this.loadNewer(); });
        }
      } finally {
        if (this.newerRequest === controller) {
          this.newerRequest = undefined;
          if (resetBranch) void this.refreshConversation(false,{anchor:this.position()?.turn});
          else { this.drainTail(snapshot); void this.loadNewer(); }
        }
      }
    }
    async refreshConversation(refocus, {anchor = this.turns.at(-1)?.id, position: requestedPosition} = {}) {
      const task = this.task?.id;
      if (!task || this.selecting || this.refreshing && !refocus) return;
      this.resetNewer();
      const generation = this.generation, refresh = this.refreshing = {};
      let snapshot, updated = false;
      const startPosition = requestedPosition || this.position();
      try {
        const data = snapshot = await this.loadTask(task,generation,anchor);
        if (generation !== this.generation || refresh !== this.refreshing || this.selecting) return;
        const position = requestedPosition || this.position() || startPosition;
        const first = data.turns[0]?.id, overlap = this.turns.findIndex(turn => turn.id === first);
        this.turns = overlap > 0 ? [...this.turns.slice(0,overlap),...data.turns] : data.turns;
        this.more = overlap > 0 ? this.more : data.more;
        this.updateHead(data.head,data.headStatus,data.execution); this.task = data.task; this.updatePlan(data.plan);
        this.setRemovedHistory(data.removedHistory);
        this.app.filesPanel.setTaskDirectories(this.task.directories);
        this.pendingPosition = position; this.renderConversation(); this.setChatError(''); updated = true;
      } catch (error) {
        if (refresh === this.refreshing && generation === this.generation && this.csrf) {
          this.setChatError('对话更新失败：'+error.message,false,() => this.refreshConversation(true,{anchor,position:requestedPosition}));
        }
      }
      finally {
        if (this.refreshing === refresh) {
          this.refreshing = undefined;
          this.drainTail(snapshot);
          if (updated) void this.loadNewer();
        }
      }
    }
    renderChat() {
      this.clearChatImageHandoffs();
      this.composing = false;
      this.chatHeader = make('header','session-chat-header');
      this.chatTitle = make('h2',null,'聊天'); this.chatTitle.tabIndex = -1;
      this.chatTitle.dataset.tooltipOverflow = '';
      const group = this.chatGroup = make('a','session-chat-group'); group.hidden = true;
      group.target = '_self'; group.append(feishuGroupIcon());
      const createGroup = this.chatGroupCreate = button('',() => void this.createChatGroup(),'session-chat-group');
      createGroup.hidden = true;
      const plus = make('span','session-chat-group-plus','+'); plus.setAttribute('aria-hidden','true');
      createGroup.append(feishuGroupIcon(),plus);
      this.chatMeta = make('div','session-chat-meta'); this.chatMeta.hidden = true;
      this.chatHeader.append(this.chatTitle,group,createGroup,this.chatMeta);
      this.chatMeta.tabIndex = 0; this.chatMeta.setAttribute('role','group'); this.chatMeta.setAttribute('aria-label','任务信息');
      this.chatState = make('span','session-state'); this.chatAgent = make('span','session-agent');
      this.chatTurns = make('span','session-turn-count'); this.chatTokens = make('span','session-token-usage');
      this.chatStorage = make('span','session-storage-size'); this.chatStorage.hidden = true;
      this.chatMeta.append(this.chatState,this.chatAgent,this.chatTurns,this.chatTokens,this.chatStorage);
      const restart = this.safeRestartBar = make('div','session-safe-restart');
      restart.setAttribute('role','status');
      const details = make('span','session-safe-restart-details');
      details.tabIndex = 0;
      this.safeRestartLead = make('span'); this.safeRestartTaskList = make('span'); this.safeRestartTail = make('span');
      this.safeRestartTaskSignature = undefined;
      details.append(this.safeRestartLead,this.safeRestartTaskList,this.safeRestartTail);
      restart.append(make('strong',null,'安全重启'),details);
      this.chatHeader.append(restart); this.renderSafeRestartStatus();
      this.chatError = make('div','session-chat-error'); this.chatError.setAttribute('role','status'); this.chatError.hidden = true;
      const body = this.body = make('div','chat-body session-chat-body'); body.tabIndex = 0; body.setAttribute('role','region'); body.setAttribute('aria-label','对话记录');
      this.readingScrollTop = undefined;
      const reading = make('div','session-chat-reading');
      this.planPanel = make('aside','session-plan-sidebar'); this.planPanel.id = 'workspace-plan-'+this.page;
      this.planPanel.setAttribute('aria-label','执行计划'); this.planPanel.tabIndex = -1;
      const planHeader = make('header');
      this.planProgress = make('span','session-plan-progress');
      planHeader.append(make('h3',null,'执行计划'),this.planProgress);
      this.planSteps = make('ol','session-plan-steps'); this.planPanel.append(planHeader,this.planSteps);
      this.planButton = button('',() => {
        const open = this.planButton.getAttribute('aria-expanded') !== 'true';
        this.setPlanOpen(open);
        if (open) this.planPanel.focus({preventScroll:true});
      },'session-plan-trigger');
      this.planButton.setAttribute('aria-controls',this.planPanel.id);
      this.planPanel.onkeydown = this.planButton.onkeydown = event => {
        if (event.key !== 'Escape' || this.planButton.getAttribute('aria-expanded') !== 'true') return;
        event.preventDefault(); event.stopPropagation();
        this.setPlanOpen(false); this.planButton.focus({preventScroll:true});
      };
      this.setPlanOpen(false); this.planSignature = undefined; this.updatePlan(this.headPlan);
      reading.append(body,this.planPanel);
      this.older = button('加载更早的对话',() => this.loadOlder(),'session-more session-older'); this.older.hidden = true;
      this.setRemovedHistory();
      this.timeline = make('div','session-timeline'); this.turnNodes = new Map();
      this.turnVisibility?.disconnect(); this.turnVisibility = undefined; this.turnVisibilityEvents?.abort();
      if ('onbeforematch' in this.timeline && typeof IntersectionObserver === 'function') {
        const timeline = this.timeline, {signal} = this.turnVisibilityEvents = new AbortController();
        const visibility = this.turnVisibility = new IntersectionObserver(entries => {
          if (this.body === body && body.clientHeight) this.updateTurnVisibility(entries);
        },{root:body,rootMargin:'800px 0px'});
        timeline.addEventListener('beforematch',event => {
          this.pendingPosition = this.lastPosition = this.restoredPosition = undefined;
          this.revealChatTurn(event.target);
        },{signal});
        body.addEventListener('scroll',event => {
          const scroller = event.target, node = scroller.closest?.('.session-turn');
          const turn = node && this.turnNodes.get(node.dataset.turn);
          if (!turn) return;
          const {scrollLeft,scrollTop} = scroller;
          if (scrollLeft || scrollTop) (turn.scrollOffsets ??= new Map()).set(scroller,[scrollLeft,scrollTop]);
          else turn.scrollOffsets?.delete(scroller);
        },{capture:true,signal});
        let selectAllTurns;
        body.addEventListener('keydown',event => {
          if (!['a','A'].includes(event.key) || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey
            || event.target.closest?.('input,textarea,[contenteditable=true]')) return;
          const parked = [...timeline.querySelectorAll(':scope > .session-turn[hidden=until-found]')];
          if (!parked.length) return;
          selectAllTurns = parked;
          for (const turn of parked) this.revealChatTurn(turn);
        },{signal});
        document.addEventListener('selectionchange',() => {
          if (!selectAllTurns || window.getSelection()?.isCollapsed === false) return;
          for (const turn of selectAllTurns) if (turn.parentElement === timeline) { visibility.unobserve(turn); visibility.observe(turn); }
          selectAllTurns = undefined;
        },{signal});
      }
      this.outbox = make('div','session-outbox'); this.outboxRows = new Map();
      this.draftPreview = make('div','session-outbox session-draft-preview'); this.draftPreview.hidden = true;
      this.timelineObserver?.disconnect(); this.closeSettingsMenu();
      this.chat.removeAttribute('data-draft');
      let resizeFrame;
      const canStabilize = () => this.body === body && body.isConnected && this.task && !this.newDraft && body.clientHeight;
      const stabilizeReadingPosition = () => {
        if (!canStabilize() || resizeFrame !== undefined) return;
        const restore = () => {
          resizeFrame = undefined;
          if (!canStabilize()) return;
          if (!this.captureReadingScroll()) this.pendingPosition ||= this.lastPosition;
          this.restorePosition();
        };
        if (body.clientHeight === this.chatBodyHeight) restore();
        else resizeFrame = window.requestAnimationFrame(restore);
      };
      this.timelineObserver = new ResizeObserver(stabilizeReadingPosition);
      this.timelineObserver.observe(this.timeline);
      this.timelineObserver.observe(this.outbox);
      this.timelineObserver.observe(body);
      body.addEventListener('load', event => {
        const image = event.target;
        if (image.matches?.('img[data-chat-image]')) { this.rememberChatImageSize(image); stabilizeReadingPosition(); }
      }, true);
      body.addEventListener('error', event => {
        const image = event.target;
        if (image instanceof HTMLImageElement) {
          this.showChatImageError(image);
          stabilizeReadingPosition();
        }
      }, true);
      this.timeline.append(make('div','session-empty','从左侧选择一个任务，查看对话并继续工作。'));
      this.body.append(this.older,this.timeline,this.outbox,this.draftPreview);
      body.addEventListener('click', event => {
        if (this.previewChatImage(event)) return;
        const link = event.target.closest?.('[data-chat-file]');
        if (!link || !plainLinkClick(event)) return;
        event.preventDefault();
        const href = link.getAttribute('href');
        this.app.openChatFile(link.dataset.chatFile,'file',href?.startsWith('#') && href.length > 1 ? href : undefined);
      });
      body.addEventListener('keydown',event => {
        if (event.key === 'Enter' || event.key === ' ') this.previewChatImage(event);
      });
      this.jump = iconButton('回到最新','M12 4v16m-6-6 6 6 6-6','session-jump',() => this.jumpToBottom());
      this.jump.hidden = true;
      body.onscroll = () => {
        if (this.body !== body || !this.task || this.newDraft || !body.clientHeight) return;
        this.captureReadingScroll();
        const atBottom = this.atBottom();
        if (this.jump.hidden !== atBottom) this.jump.hidden = atBottom;
      };
      const form = this.composer = make('form','session-composer'), field = make('div','session-composer-field');
      this.composerMirror = window.CSS?.supports('field-sizing','content') ? undefined : field;
      this.input = make('textarea'); this.input.rows = 2; this.input.maxLength = 24_000; this.input.setAttribute('aria-label','发送给 Agent 的消息');
      field.append(this.input);
      let beforeEdit;
      this.input.onbeforeinput = () => { beforeEdit = this.position(true); };
      this.input.oninput = () => {
        const position = beforeEdit; beforeEdit = undefined;
        if (this.newDraft) { this.newDraft.text = this.input.value; this.saveNewTaskDraft(); }
        else if (this.task) this.setDraft(this.task.id,this.input.value);
        this.updateComposer();
        this.keepComposerPosition(position);
      };
      this.input.onkeydown = event => {
        if (event.key !== 'Enter' || event.shiftKey || event.isComposing || this.composing || event.keyCode === 229) return;
        event.preventDefault();
        this.submit(event.ctrlKey || event.metaKey || event.altKey ? 'queue' : 'send');
      };
      this.input.setAttribute('aria-keyshortcuts','Enter Shift+Enter '+queueShortcuts);
      this.input.oncompositionstart = () => { this.composing = true; }; this.input.oncompositionend = () => { this.composing = false; };
      this.opNote = make('div','session-operation'); this.opNote.setAttribute('role','status'); this.opNote.hidden = true;
      const actions = make('div','session-composer-actions');
      const picker = make('input'); picker.type = 'file'; picker.multiple = true; picker.hidden = true;
      picker.onchange = () => { this.addAttachments(picker.files); picker.value = ''; };
      this.attach = iconButton('添加附件','M12 5v14M5 12h14','session-attach',() => picker.click());
      form.append(picker);
      form.addEventListener('paste',event => {
        if (event.defaultPrevented || this.input.disabled) return;
        const files = clipboardFiles(event.clipboardData);
        if (!files.length) return;
        event.preventDefault();
        this.addAttachments(files);
      });
      this.chat.ondragover = event => {
        if (!event.dataTransfer?.types.includes('Files')) return;
        event.preventDefault(); event.dataTransfer.dropEffect = this.input.disabled ? 'none' : 'copy';
        form.toggleAttribute('data-drop',!this.input.disabled);
      };
      this.chat.ondragleave = event => { if (!this.chat.contains(event.relatedTarget)) form.removeAttribute('data-drop'); };
      this.chat.ondragend = () => form.removeAttribute('data-drop');
      this.chat.ondrop = event => {
        if (!event.dataTransfer?.files.length) return;
        event.preventDefault(); form.removeAttribute('data-drop'); this.addAttachments(event.dataTransfer.files);
      };
      this.schedule = iconButton('定时任务','M12 7v5l3 2m6-2a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z','session-schedule',() => this.openSchedule());
      this.schedule.setAttribute('aria-haspopup','dialog');
      this.stop = iconButton('停止','M6 6h12v12H6Z','session-stop',() => this.submit('stop')); this.stop.hidden = true;
      this.send = iconButton('发送','M12 20V4m-6 6 6-6 6 6','session-primary'); this.send.type = 'submit';
      this.send.setAttribute('aria-keyshortcuts','Enter');
      const narrow = window.matchMedia?.('(max-width:650px),(max-width:950px) and (max-height:500px)');
      this.bindSendLongPress(this.send,narrow);
      this.send.tooltipDetail = () => this.send.dataset.tooltipDetailShortcut ? '发送排队消息' : '';
      this.send.tooltipNote = () => {
        if (!this.send.dataset.tooltipDetailShortcut) return '';
        return narrow?.matches ? '输入 /queue 或长按发送键 1 秒也可排队' : '输入 /queue 也可排队';
      };
      for (const control of [this.attach,this.stop,this.schedule,this.send]) control.dataset.tooltip = '';
      form.onsubmit = event => { event.preventDefault(); void this.submit('send'); };
      this.attachments = make('div','session-draft-images'); this.attachments.setAttribute('role','group'); this.attachments.setAttribute('aria-label','待发送附件');
      this.attachments.addEventListener('wheel',this.app.scrollbars.scrollStrip,{passive:false});
      this.imageNotice = make('div','session-image-notice session-error'); this.imageNotice.setAttribute('role','status'); this.imageNotice.hidden = true;
      this.draftStorageNote = make('div','session-image-notice session-error','草稿附件暂未保存，刷新可能会丢失。');
      this.draftStorageNote.setAttribute('role','status'); this.draftStorageNote.hidden = true;
      const dialog = this.imageDialog = make('dialog','session-image-dialog'); dialog.setAttribute('aria-label','图片预览');
      const dismiss = iconButton('关闭图片预览','M6 6l12 12M18 6 6 18','session-image-dismiss',() => dialog.close());
      dismiss.autofocus = true; dismiss.setAttribute('aria-keyshortcuts','Escape');
      const preview = this.imagePreview = make('img'); preview.alt = '';
      preview.onload = () => this.applyChatImagePixels(preview,[preview.naturalWidth,preview.naturalHeight]);
      dialog.append(preview,dismiss);
      dialog.onclick = event => { if (event.target === dialog || event.target === preview) dialog.close(); };
      dialog.onclose = () => {
        if (!dialog.open) { this.imagePreviewLoad?.abort(); preview.removeAttribute('src'); }
      };
      const settings = make('div','session-compose-settings');
      this.modelButton = button('',() => this.openTaskSettings('model'),'session-compose-model');
      this.thinkingButton = button('',() => this.openTaskSettings('thinking'),'session-compose-thinking');
      this.modelButton.setAttribute('aria-label','切换模型'); this.thinkingButton.setAttribute('aria-label','切换思考强度');
      const menu = this.settingsMenu = make('div','session-settings-picker'); menu.hidden = true;
      menu.id = 'session-settings-'+this.page; menu.tabIndex = -1; menu.setAttribute('role','dialog');
      for (const control of [this.modelButton,this.thinkingButton]) {
        control.append(make('span')); control.setAttribute('aria-haspopup','dialog');
        control.setAttribute('aria-controls',menu.id); control.setAttribute('aria-expanded','false');
      }
      settings.append(this.modelButton,this.thinkingButton);
      const trailing = make('div','session-composer-trailing'), controls = make('div','session-composer-controls');
      controls.append(this.stop,this.schedule,this.send); trailing.append(settings,controls); actions.append(this.attach,trailing);
      form.append(this.attachments,field,actions,menu);
      this.draftTools = make('div','session-new-draft-tools'); this.draftTools.hidden = true;
      this.executionBar = make('div','session-run-status'); this.executionBar.hidden = true; this.executionBar.tabIndex = 0;
      this.executionBar.setAttribute('role','group'); this.executionBar.setAttribute('aria-label','本轮执行信息');
      const duration = make('span','session-run-duration');
      this.elapsedTime = make('time'); duration.append(this.elapsedTime);
      this.executionModel = make('span','session-run-model'); this.executionThinking = make('span','session-run-thinking');
      this.executionTokens = make('span','session-run-tokens'); this.executionTokens.hidden = true;
      this.executionBar.append(duration,this.executionModel,this.executionThinking,this.executionTokens);
      this.queueList = make('ol','session-prompt-queue'); this.queueList.setAttribute('aria-label','已排队的消息');
      this.queueRows = new Map(); this.queueEdit = undefined;
      const footer = make('div','session-chat-footer'); footer.append(this.jump,this.planButton,this.opNote,this.imageNotice,this.draftStorageNote,this.draftTools,this.executionBar,this.queueList,form);
      this.chat.replaceChildren(this.chatHeader,this.chatError,reading,footer,dialog);
      this.updateComposer();
    }
    bindSendLongPress(send,narrow) {
      let press;
      send.onpointerdown = event => {
        if (!event.isPrimary || event.button !== 0) return;
        clearTimeout(press?.timer); press = undefined;
        if (!narrow?.matches || send.disabled || !this.task || this.newDraft) return;
        const {pointerId,clientX,clientY} = event, generation = this.generation;
        const current = press = {pointerId,clientX,clientY,down:true};
        current.timer = setTimeout(() => {
          current.suppressClick = true;
          if (press === current && !this.disposed && generation === this.generation && !this.newDraft
            && this.send === send && !send.disabled && send.getClientRects().length && !document.hidden && narrow.matches) {
            this.submit('queue',true);
          }
        },1000);
        send.setPointerCapture?.(pointerId);
      };
      send.onpointermove = event => {
        if (!press?.down || press.pointerId !== event.pointerId) return;
        if (Math.hypot(event.clientX-press.clientX,event.clientY-press.clientY) <= 10) return;
        clearTimeout(press.timer); press.suppressClick = true;
      };
      send.onpointerup = send.onlostpointercapture = event => {
        if (!press || press.pointerId !== event.pointerId) return;
        clearTimeout(press.timer); press.down = false;
      };
      send.onpointercancel = event => {
        if (!press || press.pointerId !== event.pointerId) return;
        clearTimeout(press.timer); press = undefined;
      };
      send.oncontextmenu = event => { if (press?.down) event.preventDefault(); };
      send.onclick = event => {
        if (event.detail > 0 && press?.suppressClick) event.preventDefault();
      };
    }
    setPlanOpen(open) {
      this.chat.toggleAttribute('data-plan-open',open);
      this.planButton.setAttribute('aria-expanded',String(open));
    }
    updatePlan(plan = []) {
      this.headPlan = plan;
      if (!this.planPanel) return;
      const hidden = !this.task || !plan.length || Boolean(this.newDraft);
      this.planPanel.hidden = this.planButton.hidden = hidden;
      this.body.parentElement?.toggleAttribute('hidden',Boolean(this.newDraft && !this.newDraft.sending));
      if (hidden) this.setPlanOpen(false);
      const signature = JSON.stringify(plan);
      if (this.planSignature === signature) return;
      this.planSignature = signature;
      const progress = plan.filter(step => step.status === 'completed').length+'/'+plan.length;
      this.planButton.textContent = this.planProgress.textContent = progress;
      labelButton(this.planButton,'执行计划 '+progress);
      const names = {pending:'待执行',in_progress:'执行中',completed:'已完成'};
      this.planSteps.replaceChildren(...plan.map(step => {
        const item = make('li'); item.dataset.status = step.status;
        const mark = make('span','session-plan-mark'); mark.setAttribute('aria-hidden','true');
        item.append(mark,make('span',null,step.text));
        item.setAttribute('aria-label',(names[step.status] || names.pending)+' · '+step.text);
        return item;
      }));
    }
    openSettingsMenu(preferred,task,draft) {
      const grant = this.csrf;
      const anchor = preferred === 'thinking' ? this.thinkingButton : this.modelButton;
      if (this.settingsMenuState?.anchor === anchor) { this.closeSettingsMenu(true); return; }
      this.closeSettingsMenu();
      const menu = this.settingsMenu, choices = make('div','session-settings-options');
      const note = make('div','session-dialog-status','正在读取…'); note.setAttribute('role','status');
      const view = this.settingsMenuState = {task,draft,anchor,events:new AbortController()};
      const current = () => this.settingsMenuState === view && menu.isConnected && this.csrf === grant
        && (draft ? this.newDraft === draft : this.task?.id === task);
      menu.replaceChildren(choices,note);
      menu.setAttribute('aria-label',preferred === 'thinking' ? '选择思考强度' : draft ? '模型设置' : '选择模型');
      menu.hidden = false; anchor.setAttribute('aria-expanded','true'); menu.focus({preventScroll:true});
      const outside = event => {
        if (!menu.contains(event.target) && !this.modelButton.contains(event.target) && !this.thinkingButton.contains(event.target)) this.closeSettingsMenu();
      };
      const {signal} = view.events;
      document.addEventListener('pointerdown',outside,{signal}); document.addEventListener('focusin',outside,{signal});
      document.addEventListener('keydown',event => {
        if (event.key === 'Escape') { event.preventDefault(); this.closeSettingsMenu(true); return; }
        if (!menu.contains(event.target)) return;
        const option = event.target.closest('.session-settings-option');
        if (event.key === 'Enter' && option) { event.preventDefault(); option.click(); return; }
        if (!['ArrowDown','ArrowUp','Home','End'].includes(event.key)) return;
        const options = [...menu.querySelectorAll('button:not(:disabled)')]; if (!options.length) return;
        event.preventDefault();
        const index = options.indexOf(document.activeElement), last = options.length-1;
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? last : event.key === 'ArrowDown'
          ? (index+1)%options.length : index <= 0 ? last : index-1;
        options[next].focus();
      },{signal});
      const showNote = (text,error = false) => {
        note.textContent = text; note.hidden = !text; note.classList.toggle('session-error',error);
      };
      return {menu,choices,showNote,current,signal};
    }
    settingsOptions(container,items,selected,pick) {
      container.replaceChildren(...items.map(([value,label]) => {
        const option = button('',() => pick(value),'session-settings-option');
        option.setAttribute('aria-pressed',String(value === selected));
        option.append(make('span',null,label));
        if (value === selected) { const mark = make('span','session-settings-check','✓'); mark.setAttribute('aria-hidden','true'); option.append(mark); }
        return option;
      }));
      return container.querySelector('[aria-pressed=true]') || container.firstElementChild;
    }
    openTaskSettings(preferred) {
      if (this.newDraft) { this.openDraftSettings(this.newDraft,preferred); return; }
      const task = this.task?.id, grant = this.csrf;
      if (!task || !grant || this.selecting || this.task.status === 'closed' || this.pendingSettings.has(task)) return;
      const view = this.openSettingsMenu(preferred,task);
      if (!view) return;
      const {menu,choices,current,showNote,signal} = view;
      let state;
      const render = (data,error) => {
        state = data;
        const models = preferred === 'model', selected = models ? data.model : data.thinking;
        const items = models ? data.models.map(item=>[item.id,item.displayName || item.id]) : data.reasoningOptions.map(item=>[item.value,effortLabel(item.value)]);
        const selectedOption = this.settingsOptions(choices,items,selected,saveSetting);
        showNote(error || (data.pending ? '当前轮次完成后生效。' : items.length ? '' : models ? '没有可选模型。' : '当前模型不支持切换思考强度。'),Boolean(error));
        (selectedOption || menu).focus({preventScroll:true});
        selectedOption?.scrollIntoView({block:'nearest'});
      };
      const saveSetting = async value => {
        if (!current() || !value || this.pendingSettings.has(task)) return;
        if (value === state[preferred]) { this.closeSettingsMenu(true); return; }
        this.pendingSettings.add(task); this.updateComposer();
        menu.focus({preventScroll:true});
        for (const choice of choices.children) choice.disabled = true;
        showNote('正在保存…');
        let saved = false;
        try {
          const data = await this.fetch('/task-settings',{body:{task,setting:preferred,value},timeout:60_000});
          if (!data.pending && this.task?.id === task && this.csrf === grant) {
            Object.assign(this.task,{model:data.model,provider:data.provider,thinking:data.thinking}); this.renderChatHeader();
          }
          if (current() && data.pending) render(data);
          saved = !data.pending;
        } catch (error) { if (current()) render(state,error.message); }
        finally {
          this.pendingSettings.delete(task); if (this.task?.id === task) this.updateComposer();
          if (saved && current()) this.closeSettingsMenu(true);
        }
      };
      void this.fetch('/task-settings',{params:{task},signal,timeout:60_000}).then(data => {
        if (current()) render(data);
      }).catch(error => { if (current()) showNote(error.message,true); });
    }
    closeSettingsMenu(focus = false) {
      const view = this.settingsMenuState; if (!view) return;
      this.settingsMenuState = undefined; view.events.abort();
      this.settingsMenu.hidden = true; view.anchor.setAttribute('aria-expanded','false');
      if (focus && !view.anchor.disabled) view.anchor.focus({preventScroll:true});
    }
    openDraftSettings(draft,preferred) {
      if (!draft.agents?.length || !draft.agent || draft.sending) return;
      const view = this.openSettingsMenu(preferred,draft.id,draft);
      if (!view) return;
      const {menu,choices,current,showNote,signal} = view;
      const thinkingOnly = preferred === 'thinking';
      const navigation = make('div','session-settings-navigation'); menu.prepend(navigation);
      let catalog, submenu, controller;
      signal.addEventListener('abort',() => controller?.abort(),{once:true});
      const save = () => { draft.request = uuid(); this.saveNewTaskDraft(); this.updateComposer(); };
      const selectedModel = data => {
        if (draft.provider && draft.provider !== data.provider) return;
        return data.models.find(item=>item.id === (draft.model || data.model)) ?? (!draft.model ? data.models.find(item=>item.isDefault) : undefined);
      };
      const agents = draft.agents.map(item=>[item.name,item.title || item.name]);
      const back = () => {
        const setting = submenu; submenu = undefined; render(setting);
      };
      const render = (focusSetting = document.activeElement?.dataset.settingsSubmenu) => {
        const providers = catalog?.providers ?? [];
        const sections = thinkingOnly ? [] : [
          {setting:'agent',label:'Agent',items:agents,selected:draft.agent},
          {setting:'provider',label:'Provider',items:providers.map(item=>[item.id,item.displayName || item.id]),selected:catalog?.provider},
        ].filter(section=>section.items.length > 1);
        const section = sections.find(item=>item.setting === submenu);
        submenu = section?.setting;
        const selected = catalog && selectedModel(catalog);
        const setting = submenu || (thinkingOnly ? 'thinking' : 'model');
        const label = section?.label ?? (thinkingOnly ? '思考强度' : '模型');
        let items = section?.items ?? (catalog?.models ?? []).map(item=>[item.id,item.displayName || item.id]);
        if (thinkingOnly) {
          const levels = selected?.supportedReasoningEfforts ?? [];
          const defaultEffort = levels.some(item=>item.value === catalog?.thinking) ? catalog.thinking : selected?.defaultReasoningEffort;
          items = levels.length ? [
            ['',defaultEffort ? `默认 · ${effortLabel(defaultEffort)}` : '使用模型默认值'],
            ...levels.map(item=>[item.value,effortLabel(item.value)]),
          ] : [];
        }
        const chosen = section ? section.selected : thinkingOnly ? draft.thinking || '' : selected?.id;
        const pick = value => {
          if (!current()) return;
          if (section) {
            if (value === chosen) { back(); return; }
            Object.assign(draft,{provider:undefined,model:undefined,thinking:undefined,defaultModel:undefined,[setting]:value});
            catalog = setting === 'provider' ? {providers,provider:value,models:[]} : undefined;
            save(); showNote('正在读取…'); back(); void load();
            return;
          }
          if (value !== chosen) {
            if (thinkingOnly) draft.thinking = value || undefined;
            else {
              if (draft.provider && draft.provider !== catalog.provider) draft.provider = catalog.provider;
              draft.model = value;
              if (!selectedModel(catalog)?.supportedReasoningEfforts.some(item=>item.value === draft.thinking)) draft.thinking = undefined;
            }
            save();
          }
          this.closeSettingsMenu(true);
        };
        menu.setAttribute('aria-label',section ? '选择 '+label : thinkingOnly ? '选择思考强度' : '模型设置');
        navigation.replaceChildren(); navigation.hidden = !sections.length;
        let focused;
        if (section) {
          const previous = button(label,back,'session-settings-option session-settings-back');
          previous.setAttribute('aria-label','返回模型列表 · '+label);
          navigation.append(previous);
        } else for (const entry of sections) {
          const row = button('',() => { submenu = entry.setting; render(); },'session-settings-option session-settings-submenu');
          row.dataset.settingsSubmenu = entry.setting;
          row.append(make('span',null,entry.label),make('span','session-settings-submenu-value',
            entry.items.find(([value]) => value === entry.selected)?.[1] || '默认'));
          navigation.append(row);
          if (entry.setting === focusSetting) focused = row;
        }
        const group = make('div'); group.dataset.setting = setting;
        group.setAttribute('role','group'); group.setAttribute('aria-label',label);
        choices.replaceChildren(group);
        const option = this.settingsOptions(group,items,chosen,pick);
        const target = focused || option || navigation.firstElementChild || menu;
        target.focus({preventScroll:true});
        if (target === option) option.scrollIntoView({block:'nearest'});
      };
      menu.addEventListener('keydown',event => {
        const entry = event.target.closest('[data-settings-submenu]');
        if (submenu ? event.key === 'ArrowLeft' || event.key === 'Escape' : entry && event.key === 'ArrowRight') {
          event.preventDefault(); event.stopPropagation();
          if (submenu) back(); else entry.click();
        }
      },{signal});
      const load = async () => {
        controller?.abort();
        const pending = controller = new AbortController(), requestedProvider = draft.provider;
        try {
          const data = await this.fetch('/draft-settings',{params:{agent:draft.agent,provider:requestedProvider},signal:pending.signal,timeout:60_000});
          if (!current() || controller !== pending) return;
          const providers = data.providers ?? [], unavailable = requestedProvider && data.provider !== requestedProvider;
          const {provider:oldProvider,model:oldModel,thinking:oldThinking} = draft;
          const task = this.task;
          const inherited = task && task.id === draft.sourceTask && task.agent === draft.agent && task.provider === draft.provider
            && task.model === draft.model && task.thinking === draft.thinking;
          if (!inherited) {
            if (unavailable) Object.assign(draft,{provider:undefined,model:undefined,thinking:undefined});
            if (providers.length === 1) draft.provider = data.provider;
            if (data.models.length && draft.model && !data.models.some(item=>item.id === draft.model)) draft.model = undefined;
          }
          const selected = selectedModel(data);
          if (!inherited && selected && draft.thinking && !selected.supportedReasoningEfforts.some(item=>item.value === draft.thinking)) draft.thinking = undefined;
          draft.defaultModel = data.model;
          if (oldProvider !== draft.provider || oldModel !== draft.model || oldThinking !== draft.thinking) save();
          else this.updateComposer();
          const empty = thinkingOnly ? !selected?.supportedReasoningEfforts.length : !data.models.length;
          catalog = data;
          showNote(unavailable ? '之前选择的 Provider 已不可用。' : data.warning
            || (empty ? thinkingOnly ? '当前模型不支持切换思考强度。' : '没有可选模型。' : ''));
          if (submenu !== 'agent') render();
        } catch (error) {
          if (current() && controller === pending) showNote(error.message,true);
        }
      };
      render();
      void load();
    }
    setChatError(message, retry = false, action) {
      if (!this.chatError?.isConnected) return;
      this.chatError.replaceChildren(make('span',null,message)); this.chatError.hidden = !message;
      if (retry || action) this.chatError.append(button('重试',action || (() => this.refreshConversation(true)),'session-quiet'));
    }
    renderChatHeader() {
      const task = this.task, draft = Boolean(this.newDraft);
      setText(this.chatTitle,draft ? '新建任务' : task ? task.title || '未命名任务' : '聊天');
      this.chatMeta.hidden = draft || !task;
      this.renderChatGroup(draft ? undefined : task);
      if (draft) return;
      this.app.updateTaskTitle(task);
      if (!task) return;
      const {turnCount,totalTokens,storageSize} = task.metrics ?? {};
      const items = [
        [this.chatState,status(task.status)],
        [this.chatAgent,task.agent],
        [this.chatTurns,Number.isSafeInteger(turnCount) ? headerNumbers.format(turnCount)+' 轮' : ''],
        [this.chatTokens,Number.isSafeInteger(totalTokens) ? headerTokens.format(totalTokens)+' tokens' : ''],
        [this.chatStorage,storageSize ? '磁盘 '+storageSize : ''],
      ];
      for (const [node,text] of items) {
        setText(node,text || ''); node.hidden = !text;
      }
      this.chatState.dataset.status = task.status;
    }
    renderChatGroup(task) {
      const group = task?.feishuGroup, link = this.chatGroup, create = this.chatGroupCreate, before = link.dataset.groupId;
      const creating = this.creatingChatGroups.has(task?.id);
      create.hidden = !task || Boolean(group) || task.status === 'closed';
      create.disabled = creating;
      const createLabel = creating ? '正在创建飞书群' : '创建飞书群并绑定此任务';
      labelButton(create,createLabel);
      if (create.dataset.tooltip !== createLabel) create.dataset.tooltip = createLabel;
      if (link.hidden !== !group) link.hidden = !group;
      if (!group) { delete link.dataset.groupId; link.removeAttribute('href'); return; }
      if (before !== group.id) link.dataset.groupId = group.id;
      if (link.getAttribute('href') !== group.url) link.href = group.url;
      const label = group.name ? '打开飞书群 · '+group.name : '打开飞书群';
      labelButton(link,label);
      if (link.dataset.tooltip !== (group.name || '打开飞书群')) link.dataset.tooltip = group.name || '打开飞书群';
      if (link.dataset.tooltipDetail !== '群 ID '+group.id) link.dataset.tooltipDetail = '群 ID '+group.id;
      if (!group.name && before !== group.id) {
        const grant = this.csrf;
        void this.fetch('/task-feishu-group',{params:{task:task.id}}).then(({group:resolved}) => {
          if (!resolved?.name || resolved.id !== group.id || this.csrf !== grant || this.newDraft || this.task?.id !== task.id
            || this.task.feishuGroup?.id !== resolved.id || this.task.feishuGroup.name) return;
          this.task.feishuGroup = resolved;
          this.renderChatGroup(this.task);
        }).catch(() => {});
      }
    }
    async createChatGroup() {
      const task = this.task, grant = this.csrf;
      if (!grant || !task || this.newDraft || this.selecting || task.feishuGroup || task.status === 'closed' || this.creatingChatGroups.has(task.id)) return;
      const current = () => !this.disposed && this.csrf === grant && !this.newDraft && this.task?.id === task.id;
      const focused = document.activeElement === this.chatGroupCreate;
      this.creatingChatGroups.add(task.id); this.renderChatGroup(task); this.setChatError('');
      try {
        const {group} = await this.fetch('/task-feishu-group',{body:{task:task.id},timeout:60_000});
        if (current()) this.task.feishuGroup = group;
      } catch (error) {
        if (current()) this.setChatError(error.message);
      } finally {
        this.creatingChatGroups.delete(task.id);
        if (current()) {
          this.renderChatGroup(this.task);
          if (focused && !this.chatGroup.hidden && (document.activeElement === this.chatGroupCreate || document.activeElement === document.body))
            this.chatGroup.focus({preventScroll:true});
        }
      }
    }
    renderConversation() {
      this.renderChatHeader(); this.redraw(); this.updateComposer();
      this.older.hidden = !this.more;
      this.jump.hidden = this.atBottom();
    }
    setRemovedHistory(info) {
      const previous = this.removedHistory, task = this.task?.id;
      if (previous && previous.task === task && previous.info.revision === info?.revision && previous.info.count === info.count) return;
      if (previous) {
        previous.request?.abort(); previous.node.remove();
        for (const node of previous.turns.children) this.turnNodes.delete(node.dataset.turn);
      }
      this.removedHistory = undefined;
      if (!info?.count || !task) return;
      const node = make('details','session-removed-history'), summary = make('summary',null,`重置移除的轮次 · ${info.count}`);
      const turns = make('div','session-removed-turns'), notice = make('div','session-muted');
      notice.setAttribute('role','status');
      const group = {info,task,node,turns,notice};
      group.more = button('加载更多轮次',() => this.loadRemovedHistory(group),'session-more');
      group.more.hidden = true;
      node.append(summary,turns,notice,group.more);
      this.bindExecutionSummary(node,summary);
      node.ontoggle = () => { if (node.open && !group.loaded && group.more.hidden) void this.loadRemovedHistory(group); };
      this.removedHistory = group;
    }
    async loadRemovedHistory(group) {
      if (group.request || this.removedHistory !== group) return;
      const request = group.request = new AbortController();
      const current = () => this.removedHistory === group && this.task?.id === group.task && !request.signal.aborted;
      group.more.disabled = true; group.notice.textContent = '正在读取轮次…';
      try {
        const data = await this.fetch('/reset-history',{params:{task:group.task,revision:group.info.revision,after:group.next},signal:request.signal});
        if (!current()) return;
        group.turns.append(...data.turns.map(turn => this.renderTurn(turn)));
        group.loaded = true; group.next = data.next;
        group.notice.textContent = ''; group.more.hidden = !group.next; group.more.textContent = '加载更多轮次';
      } catch (error) {
        if (!current()) return;
        group.notice.textContent = error.message;
        group.more.hidden = false; group.more.textContent = '重试读取';
        if (error.status === 409) void this.refreshConversation(true);
      } finally {
        group.request = undefined; group.more.disabled = false;
      }
    }
    redraw() {
      let position = this.pendingPosition || this.position();
      const messages = this.messages(this.task.id), matched = new Set();
      const removed = [];
      const reconcile = request => {
        const message = this.removeMessage(this.task.id,request);
        if (message) removed.push(...message.images);
      };
      for (const prompt of this.task.queuedPrompts || []) {
        if (prompt.id.startsWith('workspace:')) reconcile(prompt.id.slice('workspace:'.length));
      }
      if (messages.size) for (const turn of this.turns) {
        if (turn.promptRequestId && messages.has(turn.promptRequestId)) {
          if (turn.id.startsWith('pending_')) {
            const message = messages.get(turn.promptRequestId);
            message.queued = false; matched.add(turn.promptRequestId);
          }
          else reconcile(turn.promptRequestId);
        }
        for (const item of turn.timeline) if (item.kind === 'user' && item.requestId) reconcile(item.requestId);
      }
      const steers = new Map();
      for (const [id,message] of messages) {
        if (message.payload.action !== 'steer' || (queuedMessage(message) && this.task.status !== 'closed')) continue;
        const list = steers.get(message.payload.turn) ?? [];
        list.push([id,message]); steers.set(message.payload.turn,list);
      }
      if (!this.turns.length) {
        this.timeline.replaceChildren(...(messages.size ? [] : [make('div','session-empty','还没有对话。发送一条消息，开始新的轮次。')]));
        this.turnVisibility?.disconnect();
        this.turnNodes.clear();
      }
      else {
        this.timeline.querySelector('.session-empty')?.remove();
        const pending = new Map([...this.turnNodes].flatMap(([id,entry]) => id.startsWith('pending_') && entry.turn?.promptRequestId
          ? [[entry.turn.promptRequestId,entry]] : []));
        for (const turn of this.turns) {
          const entry = pending.get(turn.promptRequestId);
          if (!entry || turn.id.startsWith('pending_') || this.turnNodes.has(turn.id)) continue;
          const temporary = entry.node.dataset.turn;
          this.turnNodes.delete(temporary);
          entry.node.dataset.turn = turn.id;
          this.turnNodes.set(turn.id,entry);
          if (position?.turn === temporary) position = {...position,turn:turn.id};
        }
        const keep = new Set(this.turns.map(turn => turn.id));
        for (const [id,state] of this.turnNodes) if (!keep.has(id) && !state.turn?.removed) { this.turnVisibility?.unobserve(state.node); state.node.remove(); this.turnNodes.delete(id); }
        let previous = null;
        for (const turn of this.turns) {
          const pendingSteers = steers.get(turn.id);
          for (const [id] of pendingSteers || []) matched.add(id);
          const node = this.renderTurn(turn,messages.get(turn.promptRequestId),pendingSteers);
          let next = previous ? previous.nextSibling : this.timeline.firstChild;
          if (next && next === this.removedHistory?.node) next = next.nextSibling;
          if (node !== next) {
            if (typeof this.timeline.moveBefore === 'function' && node.isConnected) this.timeline.moveBefore(node,next);
            else this.timeline.insertBefore(node,next);
          }
          previous = node;
        }
        const removed = this.removedHistory;
        if (removed) {
          const anchor = this.turnNodes.get(removed.info.anchor)?.node;
          const next = anchor?.parentElement === this.timeline ? anchor.nextSibling : this.timeline.firstChild;
          if (next !== removed.node) this.timeline.insertBefore(removed.node,next);
        }
      }
      this.renderOutbox(messages,matched);
      for (const image of removed) if (!this.chatImageHandoffs.has(image.src)) revokeAttachment(image);
      for (const [src,handoff] of this.chatImageHandoffs) {
        if (!handoff.image.isConnected && ![...this.turnNodes.values()].some(entry => entry.searchIndex && entry.content.contains(handoff.image))) {
          this.releaseChatImageHandoff(src);
        }
      }
      this.renderExecutionStatus();
      this.pendingPosition = position; this.restorePosition();
    }
    createTurnEntry(separateTurn) {
      const content = make('div','session-turn-content');
      if (!separateTurn) return {node:content,content,rows:new Map()};
      const node = make('article','session-turn'), meta = make('div','session-turn-meta');
      meta.hidden = true; node.append(content);
      return {node,content,meta,rows:new Map()};
    }
    renderTurn(turn,op,steers) {
      let entry = this.turnNodes.get(turn.id);
      if (!entry) {
        const outgoing = turn.removed ? undefined : this.outboxRows.get(turn.promptRequestId);
        entry = outgoing?.meta ? outgoing : this.createTurnEntry(true);
        entry.node.dataset.turn = turn.id; this.turnNodes.set(turn.id,entry);
        if (!turn.removed) this.turnVisibility?.observe(entry.node);
      }
      const error = op?.error, closed = this.task.status === 'closed';
      const active = !closed && turn.id === this.head && !turn.final && (turn.status === 'starting' || turn.status === 'running' || turn.status === 'tool_running');
      const steerState = steers && JSON.stringify(steers.map(([id,message]) => [id,message.error,message.stale,message.accepted,message.restored]));
      if (entry.turn === turn && entry.error === error && entry.closed === closed && entry.active === active && entry.steerState === steerState) return entry.node;
      const signature = JSON.stringify([turn,error,closed,active,steerState]);
      Object.assign(entry,{turn,error,closed,active,steerState});
      if (entry.signature === signature) return entry.node;
      entry.signature = signature;
      setText(entry.meta,[['completed','starting','running','tool_running'].includes(turn.status) ? null : status(turn.status),turn.summary?'仅有摘要':null,turn.delivered === false?'飞书待投递':null].filter(Boolean).join(' · '));
      entry.meta.hidden = !entry.meta.textContent;
      const rows = new Map(), usedGroups = new Set();
      const visibleTools = turn.compact ? new Set(turn.timeline.flatMap(item => item.kind === 'execution' ? item.tools.map(tool => tool.id) : [])) : undefined;
      const groupsByTool = new Map();
      for (const existing of entry.rows.values()) {
        for (const toolId of existing.rows?.keys() || []) groupsByTool.set(toolId,existing);
      }
      const place = (key, value, build) => {
        const old = entry.rows.get(key), signature = JSON.stringify(value);
        rows.set(key,old?.signature === signature ? old : {signature,node:build()});
      };
      const message = (key, role, text, images, answer, note, outgoing, files, request, startedAt, quotes) => {
        const previous = entry.rows.get(key) ?? this.outboxRows.get(request)?.rows.get('prompt');
        startedAt ??= previous?.startedAt;
        const signature = JSON.stringify([role,text,images,answer,note,outgoing?.error,outgoing?.error && this.task.status,files,startedAt,quotes]);
        if (previous?.signature === signature) { rows.set(key,previous); return; }
        const node = this.messageNode(role,text,images,answer,note,outgoing,files,startedAt,quotes);
        if (previous?.node.localName === node.localName && !outgoing?.error && !previous.node.querySelector('.session-send-retry')) {
          if (role === 'user' && request) {
            const oldImages = previous.node.querySelectorAll('.session-message-images > *');
            for (const [index,image] of [...node.querySelectorAll('.session-message-images > *')].entries()) {
              const old = oldImages[index];
              if (image.tagName === 'IMG' && old?.tagName === 'IMG') {
                if (!image.hasAttribute('data-chat-image-sized')) {
                  this.applyChatImageSize(image,[Number(old.getAttribute('width')) || old.naturalWidth,
                    Number(old.getAttribute('height')) || old.naturalHeight]);
                }
                this.applyChatImagePixels(image,[old.naturalWidth,old.naturalHeight]);
                this.handoffChatImage(old,image);
              }
            }
          }
          window.agentBotLiveMarkup.patchNode(previous.node,node);
          Object.assign(previous,{signature,startedAt}); rows.set(key,previous);
        } else rows.set(key,{signature,node,startedAt});
      };
      let awaitingOutput = !turn.answer;
      if (turn.prompt || turn.promptImages?.length || turn.promptFiles?.length || turn.promptQuotes?.length)
        message('prompt','user',turn.prompt,turn.promptImages,undefined,undefined,op,turn.promptFiles,turn.promptRequestId,turn.startedAt,turn.promptQuotes);
      for (const item of turn.timeline) {
        const key = item.kind === 'user' && item.requestId ? 'steer:'+item.requestId : 'activity:'+item.id;
        if (item.kind === 'execution') {
          const exact = entry.rows.get(key);
          const old = exact && !usedGroups.has(exact) ? exact
            : item.tools.map(tool => groupsByTool.get(tool.id)).find(group => group && !usedGroups.has(group));
          const group = this.executionGroup(turn,item,old,visibleTools);
          usedGroups.add(group); rows.set(key,group);
        }
        else if (item.kind === 'reasoning') rows.set(key,this.thinkingSummary(item,entry.rows.get(key)));
        else if (item.kind === 'user') message(key,'user',item.text,item.images,undefined,undefined,undefined,item.files,item.requestId,item.startedAt,item.quotes);
        else message(key,'assistant',item.text,undefined,item.rich,item.kind === 'system' ? 'session-system' : 'session-commentary');
        if (item.kind !== 'system') awaitingOutput = item.kind === 'user';
      }
      let outgoingSteer;
      for (const [id,outgoing] of steers || []) {
        const key = 'steer:'+id;
        rows.set(key,this.outgoingRow(outgoing,entry.rows.get(key) ?? this.outboxRows.get(id)?.rows.get('prompt')));
        if (!outgoing.error && !outgoing.restored && !closed) outgoingSteer = outgoing;
      }
      if (active && !turn.answer) {
        let label = '';
        if (outgoingSteer && !outgoingSteer.accepted) label = '正在发送';
        else if (outgoingSteer || awaitingOutput) label = turn.status === 'starting' ? '正在启动 Agent' : '等待 Agent 输出';
        place('pending-output',label,() => this.pendingOutput(label));
      }
      if (turn.hasDetails) rows.set('overview',this.executionOverview(turn,entry.rows.get('overview')));
      if (turn.compact) place('compact',true,() => make('p','session-muted session-compact','此轮的部分活动记录已不可用。'));
      if (turn.answer) message('answer','assistant',undefined,undefined,turn.answer);
      if (turn.error) place('error',turn.error,() => make('p','session-error session-turn-error',turn.error));
      if (turn.status === 'waiting_for_approval' && !turn.workspaceOnly)
        place('approval',true,() => make('p','session-waiting','请到任务原来的飞书会话确认。'));
      const answerActions = Boolean(turn.final && turn.answerExport);
      if (answerActions || turn.completedAt != null || turn.durationMs != null || turn.usage?.length) {
        place('answer-actions',[turn.status,turn.previewUrl,closed,answerActions,turn.removed],
          () => this.answerActions(turn,closed,answerActions));
        const actions = rows.get('answer-actions');
        const metadata = JSON.stringify([turn.completedAt,turn.durationMs,turn.usage]);
        if (actions.metadata !== metadata) {
          this.updateAnswerMetadata(actions.node.querySelector('.session-answer-timing'),turn);
          actions.metadata = metadata;
        }
      }
      if (!rows.size) place('waiting',true,() => make('div','session-muted','正在等待 Agent 的输出…'));
      rows.set('meta',entry.rows.get('meta') ?? {node:entry.meta});
      const displayed = keepOpenGroups(entry.rows,rows,visibleTools);
      if (displayed !== rows) {
        for (const [key,group] of displayed) {
          if (!rows.has(key) && group.node.hasAttribute('data-tool-running')) this.setExecutionGroupRunning(group,false);
        }
      }
      syncRows(entry.content,entry.rows,displayed);
      entry.rows = displayed;
      if (entry.searchIndex) entry.searchIndex.textContent = entry.content.textContent;
      return entry.node;
    }
    answerActions(turn,closed,showActions) {
      const row = make('div','session-answer-actions'), feedback = make('span','session-muted');
      row.setAttribute('role','group'); row.setAttribute('aria-label',showActions ? '最终回答操作' : '轮次信息');
      feedback.setAttribute('role','status');
      const actions = showActions ? [
        ['copy','复制 Markdown','M9 9h11v12H9zM15 9V4H4v12h5'],
        ['download','下载 Markdown','M12 3v12m-5-5 5 5 5-5M5 16v5h14v-5'],
        ['reset','重置当前聊天到这一轮','M5 5v14M19 6l-9 6 9 6z'],
        ['fork','从这一轮创建分支','M6 3a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm0 14a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm0 0V7m0 7h4a7 7 0 0 0 7-7m0-4a2 2 0 1 0 0 4 2 2 0 0 0 0-4z'],
      ] : [];
      const task = this.task.id;
      for (const [action,label,path] of actions) {
        if (turn.removed && (action === 'reset' || action === 'fork')) continue;
        const control = iconButton(label,path,'session-answer-action',() => void this.runAnswerAction(task,turn,action,control,feedback));
        control.dataset.answerAction = action;
        control.dataset.tooltip = label;
        control.disabled = action === 'reset' ? closed || turn.status !== 'completed'
          : action === 'fork' && turn.status !== 'completed';
        row.append(control);
      }
      if (showActions) {
        const share = make(turn.previewUrl ? 'a' : 'button','session-answer-action');
        if (turn.previewUrl) {
          share.href = turn.previewUrl; share.target = '_blank'; share.rel = 'noopener noreferrer';
        } else { share.type = 'button'; share.disabled = true; }
        share.dataset.answerAction = 'share'; share.dataset.tooltip = '分享 · 打开 Turn Preview';
        labelButton(share,share.dataset.tooltip);
        share.append(this.app.createIcon('share')); row.append(share,feedback);
      }
      row.append(make('span','session-answer-timing'));
      return row;
    }
    updateAnswerMetadata(timing,turn) {
      const fields = [];
      if (Number.isFinite(turn.completedAt) && turn.completedAt > 0) {
        const end = make('span','session-answer-ended','结束 ');
        end.append(chatTime(turn.completedAt));
        fields.push(end);
      }
      if (Number.isFinite(turn.durationMs) && turn.durationMs >= 0) {
        const seconds = Math.floor(turn.durationMs/1000), duration = make('time',null,executionClock(seconds));
        duration.setAttribute('datetime','PT'+seconds+'S');
        const elapsed = make('span','session-answer-elapsed','耗时 ');
        elapsed.append(duration);
        fields.push(elapsed);
      }
      const usage = turn.usage ?? [];
      timing.toggleAttribute('data-tooltip-on-click',Boolean(usage.length));
      if (usage.length) {
        if (!fields.length) fields.push(make('span','session-answer-elapsed','耗时未记录'));
        timing.tabIndex = 0;
        timing.dataset.tooltip = '本轮统计';
        timing.tooltipDetail = () => usage.map(item => item.text).join(' · ');
      } else {
        timing.removeAttribute('tabindex');
        delete timing.dataset.tooltip;
        timing.tooltipDetail = undefined;
      }
      timing.replaceChildren(...fields);
    }
    async runAnswerAction(task, turn, action, control, feedback) {
      const generation = this.generation, mutates = action === 'reset' || action === 'fork';
      if (control.disabled || task !== this.task?.id || mutates && (this.selecting || this.pendingTurnActions.has(task))) return;
      if (mutates) this.pendingTurnActions.add(task);
      control.disabled = true; feedback.textContent = '';
      try {
        if (action === 'copy' || action === 'download') {
          const answer = this.fetch('/answer',{params:{task,turn:turn.id}});
          if (action === 'copy') await window.agentBotMarkdown.copy(answer.then(data => data.markdown));
          else {
            const {markdown,filename} = await answer;
            window.agentBotMarkdown.download(markdown,filename);
          }
          feedback.textContent = action === 'copy' ? '已复制 Markdown' : '已开始下载';
        } else {
          feedback.textContent = action === 'reset' ? '正在重置…' : '正在创建分支…';
          const data = await this.fetch('/turn-action',{body:{task,turn:turn.id,action},timeout:300_000});
          if (this.generation !== generation || this.task?.id !== task) return;
          if (action === 'reset') {
            await this.refreshConversation(true,{anchor:turn.id,position:{bottom:true}});
            feedback.textContent = '已重置到这一轮';
          } else {
            feedback.textContent = '已创建分支';
            await this.choose(data.id);
            void this.loadGroups(true);
          }
        }
      } catch (error) {
        feedback.textContent = error.status ? error.message : action === 'copy'
          ? '复制失败，请检查剪贴板权限或网络连接。' : action === 'download' ? '下载失败，请重试。' : '无法确认操作结果，请刷新任务列表。';
      } finally {
        if (mutates) this.pendingTurnActions.delete(task);
        control.disabled = false;
      }
    }
    messageNode(role,text,images,answer,note,outgoing,files,startedAt,quotes) {
      const node = make('section','session-message '+role+(note?' '+note:''));
      node.setAttribute('aria-label',role === 'user' ? '你的消息' : note === 'session-commentary' ? '进展说明'
        : note ? '运行提示' : 'Agent 回答');
      if (images?.length) {
        const attachments = make('div','session-message-images');
        for (const [index,item] of images.entries()) {
          const src = typeof item === 'string' ? item : item?.src;
          if (!src) { attachments.append(make('span','session-image-unavailable','图片不可用')); continue; }
          const image = make('img'); image.alt = `附件 ${index+1}`; image.loading = 'lazy'; image.decoding = 'async'; image.src = src;
          this.prepareChatImage(image); attachments.append(image);
          if (item.displaySize) {
            image.previewDisplaySize = item.displaySize;
            void item.displaySize.then(size => this.applyChatImageSize(image,size));
          }
        }
        node.append(attachments);
      }
      if (text) node.append(make('div','session-message-text',text));
      for (const {source,quote,note} of quotes || []) {
        const block = make('blockquote','session-prompt-quote');
        const label = source.directory ? source.path : sourceTitle(source);
        const jump = source.path ? () => this.app.openQuoteFile(source)
          : source.turn ? () => void this.jumpToQuoteTurn(source.turn.split(' → ')[0],quote)
            : source.sessionId ? () => void this.choose(source.sessionId)
              : source.url ? () => this.app.openQuoteWeb(source.url) : undefined;
        const title = jump ? button(label,jump,'session-quote-title session-quote-jump') : make('span','session-quote-title',label);
        title.dataset.tooltip = note ? '批注来源' : '引用来源';
        title.dataset.tooltipDetail = quoteDetails(source);
        title.dataset.tooltipHoverOnly = '';
        block.append(title);
        if (quote && quote !== label && !fileLineSource(source)) block.append(make('span','session-quote-text',quote));
        if (note) block.append(make('span','session-quote-note',note));
        node.append(block);
      }
      if (files?.length) {
        const list = make('ul','session-message-files');
        for (const file of files) {
          const item = make('li'), label = make(file.url?'a':'span',null,file.name);
          if (file.url) label.href = file.url;
          item.append(label); list.append(item);
        }
        node.append(list);
      }
      if (answer) {
        node.append(this.markdown(answer));
        if (answer.truncated) node.append(make('small','session-muted','内容较长，此处只显示前一部分。'));
      }
      if (role !== 'user') return node;
      const row = make('div','session-user-row');
      if (outgoing?.error) {
        const retry = iconButton(outgoing.stale?'恢复到输入框':'重试发送',
          'M20 5v5h-5m-11 4v5h5m10.4-9A8 8 0 0 0 5.5 7m-.9 7a8 8 0 0 0 13.9 3','session-send-retry',
          () => outgoing.stale ? this.restoreUnsentMessage(outgoing) : this.sendMessage(outgoing,true));
        retry.dataset.tooltip = ''; retry.tooltipDetail = () => outgoing.error;
        retry.disabled = this.task.status === 'closed';
        row.append(retry);
      }
      row.append(node);
      if (Number.isFinite(startedAt) && startedAt > 0) row.append(chatTime(startedAt,'session-prompt-time'));
      return row;
    }
    pendingOutput(label) {
      const node = make('p',label ? 'session-pending-output' : 'session-thinking-progress',label);
      node.setAttribute('role','status');
      if (!label) {
        node.setAttribute('aria-label','正在思考');
        for (let index = 0; index < 3; index++) {
          const dot = make('span'); dot.setAttribute('aria-hidden','true'); node.append(dot);
        }
      }
      return node;
    }
    outgoingNode(message) {
      return this.messageNode('user',message.payload.text,message.images.filter(image=>image.src),
        undefined,undefined,message,message.images.filter(image=>image.file && !image.src && !image.annotation && !image.reference)
          .map(image=>({name:image.file.name})),message.startedAt,promptQuotes(message.images));
    }
    outgoingRow(message,previous) {
      const signature = JSON.stringify([message.error,message.error && message.stale,this.task.status === 'closed']);
      return previous?.signature === signature ? previous : {signature,node:this.outgoingNode(message),startedAt:message.startedAt};
    }
    renderOutbox(messages,matched) {
      const entries = new Map();
      for (const [id,message] of messages) {
        if (matched.has(id) || this.task.status !== 'closed' && queuedMessage(message)) continue;
        const entry = this.outboxRows.get(id) ?? this.createTurnEntry(message.payload.action !== 'steer');
        const rows = new Map();
        rows.set('prompt',this.outgoingRow(message,entry.rows.get('prompt')));
        if (!message.error && !message.restored && this.task.status !== 'closed') {
          const label = message.accepted ? '等待 Agent 输出' : '正在发送';
          const old = entry.rows.get('pending-output');
          rows.set('pending-output',old?.signature === JSON.stringify(label) ? old : {signature:JSON.stringify(label),node:this.pendingOutput(label)});
        }
        syncRows(entry.content,entry.rows,rows);
        entry.rows = rows; entries.set(id,entry);
      }
      syncRows(this.outbox,this.outboxRows,entries); this.outboxRows = entries;
    }
    markdown(data) {
      const rich = make('div','markdown-body'); rich.innerHTML = data.html;
      for (const code of rich.querySelectorAll('pre>code')) numberChatCode(code,code.classList.contains('language-diff'));
      for (const image of rich.querySelectorAll('img[src]')) this.prepareChatImage(image);
      return rich;
    }
    prepareChatImage(image) {
      image.dataset.chatImage = ''; image.tabIndex = 0;
      image.setAttribute('role','button'); image.setAttribute('aria-label',image.alt ? '查看大图 · '+image.alt : '查看大图');
      const pixels = this.chatImageSizes.get(this.chatImageKey(image));
      this.applyChatImageSize(image,declaredChatImageSize(image.getAttribute('src')) ?? pixels);
      this.applyChatImagePixels(image,image.naturalWidth ? [image.naturalWidth,image.naturalHeight] : pixels);
    }
    handoffChatImage(current,incoming) {
      const src = current.getAttribute('src'), saved = incoming.getAttribute('src');
      if (!src?.startsWith('blob:') || !saved || src === saved) return;
      const tracked = this.chatImageHandoffs.get(src);
      if (tracked?.image === current && tracked.saved === saved) {
        incoming.src = src; return;
      }
      const replacement = incoming.cloneNode(true), handoff = {image:current,saved};
      this.chatImageHandoffs.set(src,handoff);
      incoming.src = src;
      replacement.loading = 'eager'; replacement.decoding = 'sync';
      replacement.addEventListener('load',() => {
        if (this.chatImageHandoffs.get(src) !== handoff) return;
        if (current.isConnected && current.getAttribute('src') === src) {
          const focused = document.activeElement === current;
          current.replaceWith(replacement);
          this.rememberChatImageSize(replacement);
          if (focused) replacement.focus({preventScroll:true});
        }
        this.releaseChatImageHandoff(src);
      },{once:true});
    }
    releaseChatImageHandoff(src) {
      this.chatImageHandoffs.delete(src);
      URL.revokeObjectURL(src);
    }
    clearChatImageHandoffs() {
      for (const src of this.chatImageHandoffs.keys()) this.releaseChatImageHandoff(src);
    }
    chatImageKey(image) {
      try {
        const url = new URL(image.getAttribute('src'),window.location.href);
        if (!['http:','https:'].includes(url.protocol) || url.origin !== window.location.origin) return;
        if (url.pathname === this.base+'/image') url.searchParams.delete('proof');
        return url.pathname+url.search;
      } catch { /* An image with no usable URL cannot have a cached size. */ }
    }
    syncChatImageDpr = () => {
      const dpr = window.devicePixelRatio || 1;
      if (this.chatImageDpr === dpr) return;
      this.chatImageDpr = dpr;
      this.app.style.setProperty('--chat-image-dpr',String(Math.max(1,dpr)));
      this.chatImageResolution?.removeEventListener?.('change',this.syncChatImageDpr);
      this.chatImageResolution = window.matchMedia?.(`(resolution: ${dpr}dppx)`);
      this.chatImageResolution?.addEventListener?.('change',this.syncChatImageDpr);
    };
    validChatImageSize(size) {
      return Array.isArray(size) && size.length === 2
        && size.every(value => Number.isInteger(value) && value > 0 && value <= 1_000_000);
    }
    applyChatImageSize(image,size) {
      if (!this.validChatImageSize(size)) return;
      const [width,height] = size;
      image.setAttribute('width',String(width)); image.setAttribute('height',String(height));
      image.style.setProperty('--chat-image-width',width+'px');
      image.style.setProperty('--chat-image-ratio',String(width/height));
      image.dataset.chatImageSized = '';
    }
    applyChatImagePixels(image,size) {
      if (!this.validChatImageSize(size)) return;
      const [width,height] = size;
      image.style.setProperty('--chat-image-pixel-width',width+'px');
      image.style.setProperty('--chat-image-pixel-ratio',String(width/height));
      if (!image.hasAttribute('data-chat-image-sized')) this.applyChatImageSize(image,size);
    }
    rememberChatImageSize(image) {
      const size = [image.naturalWidth,image.naturalHeight];
      this.applyChatImagePixels(image,size);
      const key = this.chatImageKey(image), previous = this.chatImageSizes.get(key);
      if (!key || !this.validChatImageSize(size) || previous?.[0] === size[0] && previous[1] === size[1]) return;
      this.chatImageSizes.delete(key); this.chatImageSizes.set(key,size);
      if (this.chatImageSizes.size > chatImageSizeLimit) this.chatImageSizes.delete(this.chatImageSizes.keys().next().value);
      save(this.chatImageSizeKey,[...this.chatImageSizes],'sessionStorage');
    }
    showChatImageError(image) {
      image.replaceWith(make('span','session-image-unavailable',image.alt ? `图片不可用：${image.alt}` : '图片不可用'));
    }
    previewChatImage(event) {
      const image = event.target.closest?.('[data-chat-image][src]');
      if (!image || event.defaultPrevented) return false;
      event.preventDefault();
      this.openImage(image.currentSrc || image.src,image.alt,declaredChatImageSize(image.getAttribute('src')) ?? image.previewDisplaySize,
        [image.naturalWidth,image.naturalHeight]);
      return true;
    }
    previewImageSize(src,signal) {
      const data = /^data:image\/png;base64,/iu.exec(src);
      if (data) {
        try {
          const prefix = atob(src.slice(data[0].length,data[0].length+Math.ceil(workspacePngHeaderBytes/3)*4));
          return workspacePngDisplaySize(new DataView(Uint8Array.from(prefix,char => char.charCodeAt(0)).buffer));
        } catch { return; }
      }
      let url;
      try { url = new URL(src,window.location.href); } catch { return; }
      if (url.origin !== window.location.origin || url.pathname !== this.base+'/image'
        || !/\.png$/iu.test(url.searchParams.get('entry') || '')) return;
      return fetch(url,{headers:{Range:`bytes=0-${workspacePngHeaderBytes-1}`},redirect:'error',signal})
        .then(async response => {
          if (response.status !== 206) { await response.body?.cancel(); return; }
          return workspacePngDisplaySize(new DataView(await response.arrayBuffer()));
        }).catch(() => undefined);
    }
    openImage(src,label,size,pixels) {
      if (this.imageDialog.open) return;
      this.imagePreviewLoad?.abort();
      const controller = this.imagePreviewLoad = new AbortController(), preview = this.imagePreview;
      preview.removeAttribute('width'); preview.removeAttribute('height'); preview.removeAttribute('data-chat-image-sized');
      preview.style.removeProperty('visibility');
      preview.style.removeProperty('--chat-image-pixel-width'); preview.style.removeProperty('--chat-image-pixel-ratio');
      this.applyChatImagePixels(preview,pixels);
      const displaySize = size === undefined ? this.previewImageSize(src,controller.signal) : size;
      if (displaySize?.then) {
        preview.style.visibility = 'hidden';
        const timeout = setTimeout(() => controller.abort(),1500);
        void displaySize.then(dimensions => {
          if (this.imagePreviewLoad !== controller || !this.imageDialog.open) return;
          this.applyChatImageSize(preview,dimensions); preview.style.removeProperty('visibility');
        }).finally(() => clearTimeout(timeout));
      } else this.applyChatImageSize(preview,displaySize);
      preview.alt = label || ''; preview.src = src;
      this.imageDialog.showModal();
    }
    keepExecutionTitle(summary, change) {
      const body = this.body, title = summary?.getBoundingClientRect();
      const viewport = body?.getBoundingClientRect();
      if (!this.task || !body?.clientHeight || !title || title.bottom <= viewport.top || title.top >= viewport.bottom) {
        change(); return;
      }
      change();
      const shift = summary.getBoundingClientRect().top-title.top;
      if (shift) body.scrollTop += shift;
      // The resize observer also uses this position when newly expanded content grows the timeline.
      this.pendingPosition = this.restoredPosition = undefined;
      this.lastPosition = this.position(true);
      this.readingScrollTop = body.scrollTop;
      this.jump.hidden = this.atBottom();
    }
    bindExecutionSummary(details, summary) {
      summary.onclick = event => {
        if (event.defaultPrevented || details.open) return;
        event.preventDefault();
        this.keepExecutionTitle(summary,() => { details.open = true; });
      };
    }
    disclosure(className,title) {
      const node = make('details',className), summary = make('summary'), label = make('span','session-execution-title',title), body = make('div','session-execution-body');
      const badge = make('span','session-execution-badge');
      summary.append(label,badge); node.append(summary,body);
      this.bindExecutionSummary(node,summary);
      return {node,summary,label,badge,body};
    }
    setExecutionIcon(row,kind) {
      if (row.iconKind === kind) return;
      row.iconKind = kind;
      row.icon?.remove(); row.icon = this.app.toolIcon(kind); row.summary.prepend(row.icon);
    }
    setExecutionGroupRunning(group,running) {
      group.node.toggleAttribute('data-tool-running',running);
      this.setExecutionIcon(group,running ? 'hourglass' : 'tool');
    }
    rollingTitle(label) {
      const viewport = make('span','session-execution-title-viewport');
      label.replaceWith(viewport); viewport.append(label);
      return viewport;
    }
    updateRollingTitle(row,title) {
      const {label} = row, previous = label.textContent;
      if (previous === title) return;
      row.finishTitleChange?.();
      label.textContent = title;
      if (!previous || !title || !label.animate || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
      const outgoing = make('span','session-execution-title-outgoing',previous);
      outgoing.setAttribute('aria-hidden','true');
      label.after(outgoing);
      const timing = {duration:180,easing:'ease-out'};
      const incomingAnimation = label.animate([{transform:'translateY(100%)'},{transform:'translateY(0)'}],timing);
      const outgoingAnimation = outgoing.animate([{transform:'translateY(0)'},{transform:'translateY(-100%)'}],timing);
      const finish = () => {
        if (row.finishTitleChange !== finish) return;
        row.finishTitleChange = undefined;
        incomingAnimation.cancel(); outgoingAnimation.cancel(); outgoing.remove();
      };
      row.finishTitleChange = incomingAnimation.onfinish = finish;
    }
    thinkingSummary(item,existing) {
      let row = existing;
      if (!row) {
        const node = make('section','session-thinking'), label = make('span','session-execution-title');
        node.setAttribute('aria-label','思考摘要');
        row = {node,label,viewport:this.rollingTitle(label),icon:this.app.toolIcon('think')};
      }
      const html = item.detail?.html;
      if (!row.node.firstChild || Boolean(row.body) !== Boolean(html)) {
        row.open = row.details?.open ?? row.open;
        const heading = make(html?'summary':'div','session-thinking-heading');
        heading.append(row.icon,row.viewport);
        if (html) {
          row.details = make('details','session-execution');
          row.body = make('div','session-execution-body session-thinking-detail');
          row.details.open = row.open ?? false;
          row.details.append(heading,row.body);
          this.bindExecutionSummary(row.details,heading);
          row.node.replaceChildren(row.details);
        } else {
          row.details = row.body = undefined;
          row.node.replaceChildren(heading);
        }
        row.detailHtml = undefined;
      }
      this.updateRollingTitle(row,item.title ?? item.text ?? '思考摘要');
      if (row.body && row.detailHtml !== html) {
        const detail = this.markdown(item.detail);
        if (row.body.firstElementChild) window.agentBotLiveMarkup.patchNode(row.body.firstElementChild,detail);
        else row.body.append(detail);
        row.detailHtml = html;
      }
      return row;
    }
    executionGroup(turn,item,existing,visibleTools) {
      let group = existing;
      if (!group) {
        group = this.disclosure('session-execution','');
        this.rollingTitle(group.label);
        group.tools = make('div','session-tools'); group.rows = new Map();
        group.body.append(group.tools);
        group.node.ontoggle = () => this.refreshExecutionGroup(group);
      }
      group.node.dataset.executionGroup = item.id;
      const running = (turn.status === 'starting' || activeTurn(turn.status)) && item.tools.some(tool => tool.status === 'running');
      this.setExecutionGroupRunning(group,running);
      this.updateRollingTitle(group,item.title);
      const rows = new Map(visibleTools ? [...group.rows].filter(([id,row]) => row.node.open && !visibleTools.has(id)) : []);
      for (const tool of item.tools) rows.set(tool.id,this.executionTool(turn,tool,group));
      setText(group.badge,rows.size ? `· ${rows.size} 项工具` : '');
      syncRows(group.tools,group.rows,rows); group.rows = rows;
      this.refreshExecutionGroup(group);
      return group;
    }
    refreshExecutionGroup(group) {
      if (!group.node.open) return;
      for (const row of group.rows.values()) if (row.node.open) void this.loadExecution(row.body,row.request);
    }
    executionTool(turn,tool,group) {
      let row = group.rows.get(tool.id);
      if (!row) {
        row = this.disclosure('session-tool',''); row.node.dataset.tool = tool.id;
        row.node.ontoggle = () => { if (group.node.open && row.node.open) void this.loadExecution(row.body,row.request); };
      }
      const kind = tool.kind || (tool.command ? 'command' : 'tool');
      row.node.dataset.toolKind = kind;
      this.setExecutionIcon(row,kind);
      row.label.textContent = tool.title?.replace(/\s+/gu,' ').trim() || '工具';
      row.label.classList.toggle('session-tool-command-title',tool.command === true);
      row.badge.textContent = tool.status === 'completed' ? '' : status(tool.status); row.badge.dataset.status = tool.status;
      row.request = {route:'/tool',params:{turn:turn.id,tool:tool.id},tool,revision:`${turn.id}:${tool.status}:${tool.completedAt}:${tool.status === 'running' ? turn.status : ''}`};
      return row;
    }
    executionOverview(turn,existing) {
      const row = existing || this.disclosure('session-execution','文件变更');
      this.setExecutionIcon(row,'file_change');
      setText(row.badge,turn.fileChangeCount ? ` · ${turn.fileChangeCount}` : '');
      row.request = {route:'/detail',params:{turn:turn.id},revision:turn.detailRevision || turn.status};
      row.node.ontoggle = () => { if (row.node.open) void this.loadExecution(row.body,row.request); };
      if (row.node.open) void this.loadExecution(row.body,row.request);
      return row;
    }
    async loadExecution(body, request) {
      if (!this.task || !request || body.loading === request.revision || body.loaded === request.revision) return;
      const generation = this.generation, task = this.task.id;
      body.loading = request.revision;
      const update = change => this.keepExecutionTitle(body.previousElementSibling,change);
      if (!body.firstChild) update(() => body.append(make('p','session-muted','正在读取…')));
      const current = () => generation === this.generation && body.loading === request.revision && this.chatTurnContains(request.params.turn,body);
      try {
        const data = await this.fetch(request.route,{params:{task,...request.params}});
        if (!current()) return;
        const nodes = [];
        if (request.route === '/tool') {
          update(() => this.renderToolDetails(body,request,data,task,generation));
          body.loaded = request.revision;
          return;
        }
        const changes = this.renderToolFiles(data.changes,data.changesTruncated);
        if (changes) nodes.push(changes);
        if (data.truncated) nodes.push(make('p','session-muted','仅显示部分内容，完整记录请查看 Turn Preview。'));
        update(() => body.replaceChildren(...nodes)); body.loaded = request.revision;
      } catch (error) {
        if (current()) update(() => body.replaceChildren(make('span','session-error',error.message),button('重试',() => this.loadExecution(body,request),'session-quiet')));
      } finally {
        if (current()) this.syncChatTurnSearch(request.params.turn);
        if (body.loading === request.revision) body.loading = undefined;
      }
    }
    renderToolFiles(files, truncated, tool, opened) {
      if (!files?.length) return;
      const section = make('div','session-tool-files'), list = make('ul');
      list.setAttribute('aria-label','此工具修改的文件'); section.append(list);
      for (const file of files) {
        const item = make('li'), header = make(file.patch?'summary':'div','session-tool-file');
        const fileLink = file.entry && !file.patch;
        const name = make(fileLink?'a':'span','session-tool-file-name',file.name);
        if (fileLink) {
          name.setAttribute('href',this.app.chatDiffUrl(file));
          name.setAttribute('aria-label','查看 '+file.name+' 的 Diff');
          name.onclick = event => {
            if (!plainLinkClick(event)) return;
            event.preventDefault();
            this.app.openChatFile(file.entry,'diff',undefined,file.source,file.original);
          };
        }
        header.append(name);
        const counts = make('span','session-tool-file-counts');
        if (Number.isSafeInteger(file.additions) && file.additions > 0) counts.append(make('span','line-additions','+'+file.additions));
        if (Number.isSafeInteger(file.deletions) && file.deletions > 0) counts.append(make('span','line-deletions','−'+file.deletions));
        if (file.additions === 0 && file.deletions === 0) counts.append(make('span',null,'0'));
        if (counts.childElementCount) header.append(counts);
        if (file.patch) {
          const details = make('details','session-tool-file-patch'), preview = make('div','session-tool-patch-preview');
          details.dataset.patch = file.patchId || file.name;
          details.open = opened?.has(details.dataset.patch) ?? false;
          this.bindExecutionSummary(details,header);
          const patch = make('pre'); patch.tabIndex = 0; patch.setAttribute('aria-label','本次修改的补丁');
          const code = make('code');
          if (file.patchHtml) code.innerHTML = file.patchHtml;
          else code.textContent = file.patch;
          numberChatCode(code,true);
          patch.append(code); preview.append(patch);
          if (tool && file.patchId) {
            const ref = JSON.stringify([tool.turn,tool.tool,file.patchId]);
            const open = iconButton('在 Tab 中打开本次修改','M14 3h7v7M21 3l-8 8m7 2v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h6','session-tool-patch-open',
              () => this.app.openChatFile(file.entry || file.name,'diff',undefined,file.source,file.original,ref));
            preview.append(open);
          }
          details.append(header,preview);
          if (file.patchTruncated) details.append(make('small','session-muted','已保存补丁的开头。'));
          item.append(details);
        } else item.append(header);
        list.append(item);
      }
      if (truncated) section.append(make('small','session-muted','仅显示前 '+files.length+' 个文件。'));
      return section;
    }
    renderToolDetails(body,request,first,task,generation) {
      const texts = make('div','session-tool-texts'), previous = body.querySelector('.session-tool-texts');
      const image = first.image;
      if (image) texts.classList.add('session-tool-image-details');
      texts.tabIndex = 0; texts.setAttribute('role','region'); texts.setAttribute('aria-label',image?'图片路径与工具输出':'工具命令与输出');
      const fields = [['command',image?'图片路径':'命令',image?undefined:'$'],['output',first.outputIsError?'执行错误':'结果'],['error','错误']];
      const blocks = new Map();
      const more = button('加载更多输出',() => void loadMore(true),'session-more');
      const issue = make('p','session-muted'); issue.setAttribute('role','status');
      let offset, revision = first.revision, failure;
      const current = () => generation === this.generation && body.contains(more) && this.chatTurnContains(request.params.turn,body) && body.loaded === request.revision;
      const loadMore = async explicit => {
        if (!current() || offset === undefined || more.disabled || failure && !explicit) return;
        if (failure === 409) { body.loaded = undefined; void this.loadExecution(body,request); return; }
        more.disabled = true; more.textContent = '正在读取…';
        try {
          const data = await this.fetch('/tool',{params:{task,...request.params,offset,revision}});
          if (current()) append(data);
        } catch (error) {
          if (current()) {
            failure = error.status ?? true; more.textContent = failure === 409?'重新读取':'重试读取';
            issue.textContent = error.message; issue.hidden = false;
          }
        } finally {
          more.disabled = false;
          if (current()) this.syncChatTurnSearch(request.params.turn);
        }
      };
      const append = data => {
        for (const [key,label,marker] of fields) {
          const page = key === 'command' ? (image ? (data === first ? image.path : '') : data.displayCommand ?? data.command) : data[key];
          if (!page) continue;
          if (!blocks.has(key)) {
            const section = make('div','session-tool-log session-tool-'+key+'-section'), pre = make('pre','session-tool-'+key);
            pre.setAttribute('aria-label',label);
            if (key === 'error' || key === 'output' && first.outputIsError) {
              section.classList.add('session-tool-error-section');
              section.append(make('span','session-tool-error-label',label));
            }
            if (marker) {
              const mark = make('span','session-tool-marker',marker); mark.setAttribute('aria-hidden','true'); section.append(mark);
            }
            section.append(pre); blocks.set(key,{pre,section});
          }
          const pre = blocks.get(key).pre, last = pre.lastChild;
          const joinsPair = last && /[\uD800-\uDBFF]$/u.test(last.data) && /^[\uDC00-\uDFFF]/u.test(page);
          if (joinsPair) last.appendData(page[0]);
          pre.append(joinsPair ? page.slice(1) : page);
        }
        let index = 0;
        for (const [key] of fields) {
          const block = blocks.get(key);
          if (block && texts.children[index++] !== block.section) texts.insertBefore(block.section,texts.children[index-1] || null);
        }
        offset = data.next; revision = data.revision; failure = undefined;
        more.hidden = offset === undefined; more.textContent = '加载更多输出'; issue.replaceChildren();
        if (data.partial) issue.textContent = data.reason ? `未能读取原始工具日志：${data.reason}` : '未找到完整的原始工具日志，上方是已保存的摘要。';
        issue.hidden = !data.partial;
      };
      append(first);
      const opened = new Set([...body.querySelectorAll('.session-tool-file-patch[open]')].map(node => node.dataset.patch));
      const files = this.renderToolFiles(first.files,first.filesTruncated,request.params,opened);
      const empty = !files && !blocks.size && !first.next ? make('p','session-muted','该工具暂无输出。') : undefined;
      let preview;
      if (image) {
        preview = make('div','session-tool-image');
        if (image.src) {
          const picture = make('img'); picture.alt = image.path.split(/[\\/]/u).at(-1) || '工具图片'; picture.decoding = 'async'; picture.src = image.src;
          this.prepareChatImage(picture); preview.append(picture);
        } else preview.append(make('span','session-image-unavailable','图片不可用'));
      }
      const timing = timeTool(request.tool);
      const footer = timing ? make('div','session-tool-footer',timing) : undefined;
      const offsets = this.turnNodes.get(request.params.turn)?.scrollOffsets;
      const [left,top] = (!body.isConnected && offsets?.get(previous)) || [previous?.scrollLeft || 0,previous?.scrollTop || 0];
      const hadFocus = document.activeElement === previous;
      body.replaceChildren(...(files?[files]:[]),texts,...(preview?[preview]:[]),...(empty?[empty]:[]),more,issue,...(footer?[footer]:[]));
      if (offsets?.delete(previous) && (left || top)) offsets.set(texts,[left,top]);
      texts.scrollLeft = left; texts.scrollTop = top;
      if (hadFocus && blocks.size) texts.focus({preventScroll:true});
      let lastLeft = texts.scrollLeft, lastTop = texts.scrollTop;
      texts.addEventListener('scroll',() => {
        const {scrollLeft,scrollTop,clientWidth,clientHeight,scrollWidth,scrollHeight} = texts;
        const vertical = scrollHeight-clientHeight;
        const nearEnd = vertical > 0 ? scrollTop > lastTop && vertical-scrollTop <= 64
          : scrollLeft > lastLeft && scrollWidth-clientWidth-scrollLeft <= 64;
        lastLeft = scrollLeft; lastTop = scrollTop;
        if (clientWidth > 0 && clientHeight > 0 && nearEnd) void loadMore(false);
      },{passive:true});
    }
    async loadOlder() {
      if (!this.task || this.selecting || this.refreshing || !this.more || !this.turns.length || this.older.disabled) return;
      const generation = this.generation, task = this.task.id, before = this.turns[0].id, older = this.older;
      const current = () => !this.disposed && generation === this.generation && !this.refreshing && this.turns[0]?.id === before;
      older.disabled = true; older.textContent = '正在加载…';
      try {
        const data = await this.fetch('/task',{params:{task,before}});
        if (!current()) return;
        this.pendingPosition = this.position(); this.turns = [...new Map([...data.turns,...this.turns].map(turn => [turn.id,turn])).values()]; this.more = data.more;
        this.renderConversation();
      } catch (error) { if (current()) this.setChatError('历史读取失败：'+error.message,false,() => error.status === 409 ? this.refreshConversation(false) : this.loadOlder()); }
      finally { older.disabled = false; older.textContent = '加载更早的对话'; }
    }
    restoreHistoryPosition(position) {
      if (position.turn && !this.turnNodes.has(position.turn)) void this.refreshConversation(true,{anchor:position.turn,position});
      else { this.pendingPosition = position; this.restorePosition(); }
    }
    updateTurnVisibility(entries) {
      const selection = window.getSelection?.();
      const range = selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : undefined;
      const entering = [], leaving = [];
      for (const {target,boundingClientRect,isIntersecting} of entries) {
        if (target.parentElement !== this.timeline) continue;
        const parked = target.getAttribute('hidden') === 'until-found';
        if (isIntersecting) {
          if (parked) entering.push(target);
          continue;
        }
        const turn = this.turnNodes.get(target.dataset.turn);
        if (parked || !turn || !boundingClientRect.height || target.contains(document.activeElement) || range?.intersectsNode(target)) continue;
        const style = window.getComputedStyle(target);
        const insets = ['paddingTop','paddingBottom','borderTopWidth','borderBottomWidth']
          .reduce((sum,property) => sum+(Number.parseFloat(style[property]) || 0),0);
        leaving.push([turn,Math.max(0,boundingClientRect.height-insets)]);
      }
      if (!entering.length && !leaving.length) return;
      const position = this.position();
      for (const target of entering) this.revealChatTurn(target);
      for (const [turn,height] of leaving) {
        turn.searchIndex = make('div',undefined,turn.content.textContent);
        turn.node.style.containIntrinsicBlockSize = `${height}px`;
        turn.node.setAttribute('hidden','until-found');
        turn.content.replaceWith(turn.searchIndex);
      }
      this.pendingPosition = position; this.restorePosition();
    }
    revealChatTurn(node) {
      const turn = node && this.turnNodes.get(node.dataset?.turn);
      if (!turn?.searchIndex) return;
      turn.searchIndex.replaceWith(turn.content); turn.searchIndex = undefined;
      node.removeAttribute('hidden'); node.style.removeProperty('contain-intrinsic-block-size');
      // A detached image can finish loading outside the chat body's event listeners.
      for (const image of turn.content.querySelectorAll('img[data-chat-image]')) {
        if (!image.complete) continue;
        if (image.naturalWidth) this.rememberChatImageSize(image);
        else this.showChatImageError(image);
      }
      for (const [scroller,[left,top]] of turn.scrollOffsets || []) {
        if (turn.content.contains(scroller)) { scroller.scrollLeft = left; scroller.scrollTop = top; }
        else turn.scrollOffsets.delete(scroller);
      }
    }
    chatTurnContains(id,node) {
      return this.body.isConnected && (this.body.contains(node) || Boolean(this.turnNodes.get(id)?.content.contains(node)));
    }
    syncChatTurnSearch(id) {
      const turn = this.turnNodes.get(id);
      if (turn?.searchIndex) turn.searchIndex.textContent = turn.content.textContent;
    }
    async jumpToQuoteTurn(turn,quote) {
      const task = this.task?.id;
      if (!task || this.selecting) return;
      const jump = this.quoteTurnJump = {};
      if (!this.turnNodes.has(turn)) await this.refreshConversation(true,{anchor:turn,position:{turn,offset:0}});
      if (this.quoteTurnJump !== jump || this.task?.id !== task || this.selecting || this.newDraft) return;
      const target = this.turnNodes.get(turn);
      if (!target) { this.setChatError('找不到批注对应的轮次。'); return; }
      if (target.turn.removed && this.removedHistory) this.removedHistory.node.open = true;
      const position = {turn,offset:0};
      for (const [row,{node}] of target.rows) {
        const part = [...node.querySelectorAll(chatAnchorParts)].findIndex(element => quote && element.textContent.includes(quote));
        if (part >= 0) { position.target = {row,part,offset:0}; break; }
      }
      this.pendingPosition = position; this.restorePosition(); this.app.queuePersist();
    }
    jumpToBottom() {
      this.pendingPosition = {bottom:true}; this.restorePosition();
      this.jump.hidden = true;
      this.app.queuePersist();
    }
    atBottom() { return this.body.scrollHeight-this.body.scrollTop-this.body.clientHeight <= 2; }
    captureReadingScroll() {
      if (this.pendingPosition || this.readingScrollTop === undefined) return false;
      const {scrollTop,scrollHeight,clientHeight} = this.body;
      // A resize can clamp the previous offset before the scroll event is delivered.
      const previous = Math.min(this.readingScrollTop,Math.max(0,scrollHeight-clientHeight));
      if (Math.abs(scrollTop-previous) < .5) return false;
      this.restoredPosition = undefined;
      this.lastPosition = this.position(true);
      this.readingScrollTop = this.body.scrollTop;
      return true;
    }
    position(measure = false) {
      if (this.pendingPosition && !measure) return this.pendingPosition;
      if (!this.task || !this.body?.clientHeight) return this.lastPosition;
      if (!measure && this.restoredPosition?.top === this.body.scrollTop) return this.restoredPosition.anchor;
      if (this.atBottom()) return {bottom:true};
      return this.visibleChatPosition() || {top:Math.round(this.body.scrollTop)};
    }
    visibleChatPosition() {
      const top = this.body.getBoundingClientRect().top;
      const group = this.removedHistory;
      const entries = group?.node.open
        ? [...this.timeline.children].flatMap(node => node === group.node ? [...group.turns.children] : [node]) : this.timeline.children;
      for (const node of entries) {
        const turn = node.dataset.turn;
        if (!turn) continue;
        let rect = node.getBoundingClientRect();
        if (rect.bottom <= top+1) continue;
        if (node.getAttribute('hidden') === 'until-found') {
          this.revealChatTurn(node);
          rect = node.getBoundingClientRect();
          if (rect.bottom <= top+1) continue;
        }
        const target = this.readingTarget(this.turnNodes.get(turn),top);
        return {turn,offset:Math.round(top-rect.top),...(target ? {target} : {})};
      }
    }
    readingTarget(turn,top) {
      for (const [row,{node}] of turn?.rows || []) {
        const rect = node.getBoundingClientRect?.();
        if (!rect || rect.top > top+1 || rect.bottom <= top+1) continue;
        const parts = [...node.querySelectorAll(chatAnchorParts)];
        for (const [part,element] of parts.entries()) {
          const bounds = element.getBoundingClientRect?.();
          if (bounds && bounds.top <= top+1 && bounds.bottom > top+1) return {row,part,offset:Math.round(top-bounds.top)};
        }
        return {row,offset:Math.round(top-rect.top)};
      }
    }
    restorePosition() {
      this.chatBodyHeight = this.body?.clientHeight;
      if (!this.chatBodyHeight) return;
      if (!this.pendingPosition) {
        this.readingScrollTop ??= this.body.scrollTop;
        this.jump.hidden = this.atBottom();
        return;
      }
      const position = this.pendingPosition; this.pendingPosition = undefined;
      let turn = position.turn && this.turnNodes.get(position.turn);
      if (turn?.turn?.removed && !this.removedHistory?.node.open) turn = undefined;
      this.revealChatTurn(turn?.node);
      const target = position.target;
      const row = target && turn?.rows.get(target.row)?.node;
      const part = target?.part === undefined ? row : row?.querySelectorAll(chatAnchorParts)[target.part];
      const node = part || turn?.node;
      const max = Math.max(0,this.body.scrollHeight-this.chatBodyHeight);
      let top = position.top ?? max;
      if (node) {
        const bounds = node.getBoundingClientRect();
        let offset = part ? target.offset : position.offset;
        if (part && bounds.height > 2) offset = Math.min(offset,bounds.height-2);
        top = this.body.scrollTop + bounds.top - this.body.getBoundingClientRect().top + offset;
      }
      top = Math.min(max,Math.max(0,top));
      if (Math.abs(top-this.body.scrollTop) >= .5) this.body.scrollTop = top;
      // A short history page or unloaded image can temporarily clamp scrollTop.
      this.readingScrollTop = this.body.scrollTop;
      this.lastPosition = node || position.top !== undefined ? position : {bottom:true};
      this.restoredPosition = {top:this.readingScrollTop,anchor:this.lastPosition};
      this.jump.hidden = this.atBottom();
    }
    images(id) { return this.imageDrafts.get(id) || noImages; }
    restoreDraftFiles(task) {
      const loading = this.fileLoads.get(task);
      if (loading) return loading;
      const unpack = attachments => (attachments || []).map(({id,file,preview,annotation,reference}) => annotation || reference
        ? {id,annotation,reference} : preview ? draftAttachment(file,{id}) : {id,file});
      this.loadingDraftFiles.add(task);
      const load = this.draftFiles.read(task).then(record => {
        if (!record || this.disposed || this.fileLoads.get(task) !== load) return;
        this.fileRecords.add(task);
        if (record.draft?.length && !this.imageDrafts.has(task)) this.imageDrafts.set(task,unpack(record.draft));
        const messages = this.messages(task);
        for (const [payload,error,attachments,startedAt] of record.outbox || []) {
          if (!messages.has(payload.request)) messages.set(payload.request,{payload,error,startedAt,images:unpack(attachments),restored:true});
        }
        if (messages.size) this.outboxes.set(task,messages);
      }).catch(() => {}).finally(() => {
        if (this.fileLoads.get(task) !== load) return;
        this.loadingDraftFiles.delete(task);
        if (!this.disposed && (this.newDraft?.id ?? this.task?.id) === task && this.composer?.isConnected) this.updateComposer();
      });
      this.fileLoads.set(task,load);
      return load;
    }
    persistDraftFiles(...tasks) {
      const pack = items => items.map(({id,file,src,annotation,reference}) => ({id,file,preview:Boolean(src),annotation,reference}));
      const records = [];
      for (const task of new Set(tasks)) {
        const draft = pack(this.images(task));
        const outbox = [...this.messages(task).values()].filter(message => !message.accepted && message.images.length)
          .map(message => [message.payload,message.error,pack(message.images),message.startedAt]);
        if (draft.length || outbox.length) {
          this.fileRecords.add(task); records.push([task,{draft,outbox}]);
        } else if (this.fileRecords.delete(task)) records.push([task,null]);
      }
      if (!records.length) return;
      return this.draftFiles.write(records).then(() => {
        if (!this.disposed && this.draftStorageNote) this.updateDraftStorageNotice();
      });
    }
    updateDraftStorageNotice() {
      const task = this.newDraft?.id ?? this.task?.id;
      this.draftStorageNote.hidden = !this.draftFiles.failed.has(task);
    }
    resetImageDrafts() {
      for (const images of this.imageDrafts.values()) for (const image of images) revokeAttachment(image);
      this.imageDrafts.clear();
    }
    clearImageInteractions() {
      if (this.imageDialog?.open) this.imageDialog.close();
      this.chat.ondragover = this.chat.ondragleave = this.chat.ondragend = this.chat.ondrop = null;
    }
    noticeImages(text) {
      this.imageNotice.textContent = text; this.imageNotice.hidden = !text;
    }
    keepComposerPosition(position) {
      if (position && this.body.clientHeight !== this.chatBodyHeight) {
        this.pendingPosition = position; this.restorePosition();
      }
    }
    addAttachments(files) {
      const task = this.newDraft?.id ?? this.task?.id;
      if (!task || this.input.disabled || !files?.length) return;
      const position = this.position(true), images = this.images(task), added = [...images];
      let total = images.reduce((size,image) => size+attachmentBytes(image),0);
      const issues = new Set();
      for (const file of files) {
        if (file.size > imageLimit || total+file.size > draftLimit) {
          issues.add('图片和文件单个不超过 5 MiB，合计不超过 12 MiB。'); continue;
        }
        total += file.size;
        added.push(draftAttachment(file));
      }
      if (added.length !== images.length) this.replaceImages(task,added);
      this.noticeImages([...issues].join(' ')); this.updateComposer(); this.keepComposerPosition(position);
      if (added.length > images.length) this.attachments.scrollLeft = this.attachments.scrollWidth;
      return added.length > images.length;
    }
    removeImage(task,id,{focus = true} = {}) {
      const images = this.images(task), index = images.findIndex(image => image.id === id);
      if (index < 0) return;
      this.replaceImages(task,images.filter(image => image.id !== id));
      if ((this.newDraft?.id ?? this.task?.id) === task) {
        const position = this.position(true);
        this.noticeImages(''); this.updateComposer(); this.keepComposerPosition(position);
        if (!focus) return;
        const next = this.attachments.children[Math.min(index,images.length-2)]?.querySelector('button:not(.session-image-remove)');
        (next || this.attach).focus({preventScroll:true});
      }
    }
    replaceImages(task,remaining) {
      const keep = new Set(remaining);
      for (const image of this.images(task)) if (!keep.has(image)) revokeAttachment(image);
      if (remaining.length) this.imageDrafts.set(task,remaining);
      else this.imageDrafts.delete(task);
      void this.persistDraftFiles(task);
    }
    renderPromptQueue() {
      const task = this.task;
      const restoring = this.restoringFromQueue.get(task?.id)?.prompt;
      const shortcut = !this.newDraft && task && task.status !== 'closed' ? queueShortcuts : '';
      if (this.send.dataset.tooltipDetailShortcut !== shortcut) this.send.dataset.tooltipDetailShortcut = shortcut;
      const prompts = !this.newDraft && task && task.status !== 'closed' ? (task.queuedPrompts ?? []).filter(row => row.id !== restoring) : [];
      if (!this.newDraft && task && task.status !== 'closed') {
        const confirmed = new Set(prompts.map(prompt => prompt.id));
        // A live queue update can arrive before the page containing the new turn.
        if (this.head && !this.turnNodes.has(this.head) && this.displayedQueue?.task === task.id) {
          for (const [index,prompt] of this.displayedQueue.prompts.entries()) {
            if (prompt.id !== restoring && !confirmed.has(prompt.id)) {
              prompts.splice(index,0,{...prompt,dispatching:true});
              confirmed.add(prompt.id);
            }
          }
        }
        this.displayedQueue = {task:task.id,prompts:[...prompts]};
        for (const message of this.messages(task.id).values()) {
          const id = 'workspace:'+message.payload.request;
          if (id !== restoring && queuedMessage(message) && !confirmed.has(id)) prompts.push({id,text:attachmentPrompt(message.payload.text,message.images).slice(0,180),
            hasAttachments:Boolean(message.images.length),pending:true,error:message.error,request:message.payload.request});
        }
      } else this.displayedQueue = undefined;
      if (this.queueEdit && (this.queueEdit.task !== task?.id || this.newDraft || task.status === 'closed')) this.queueEdit = undefined;
      const edit = this.queueEdit, operation = task && this.operation(task.id);
      const sendingPrompt = this.sendingFromQueue.get(task?.id);
      const sending = Boolean(sendingPrompt) || operation?.action === 'sendQueued' && ['pending','unknown'].includes(operation.status);
      const blocked = Boolean(restoring) || this.selecting || sending;
      const visiblePrompts = prompts.map(({id,text,hasAttachments,pending,error,revision,dispatching}) => [id,text,hasAttachments,pending,error,revision,dispatching]);
      const signature = JSON.stringify([task?.id,visiblePrompts,blocked,sendingPrompt,edit?.prompt,edit?.saving]);
      if (this.queueList.signature === signature) return;
      this.queueList.signature = signature; this.queueList.hidden = !prompts.length && !edit;
      this.queueList.toggleAttribute('data-editing',Boolean(edit));
      const rows = new Map();
      for (const [index,prompt] of prompts.entries()) {
        const dispatching = Boolean(prompt.dispatching || sendingPrompt === prompt.id);
        if (edit?.prompt === prompt.id) {
          if (edit.dispatching !== dispatching) {
            if (dispatching || edit.dispatching) setText(edit.note,dispatching ? '正在发送，可复制这里的内容。' : '');
            edit.dispatching = dispatching;
            edit.submit.disabled = dispatching || !edit.revision || edit.saving || Boolean(edit.left);
          }
          setText(edit.number,(index+1)+'.'); rows.set(prompt.id,edit); continue;
        }
        const existing = this.queueRows.get(prompt.id);
        const row = existing?.label ? existing : this.queuedPromptRow(prompt.id);
        setText(row.number,(index+1)+'.'); setText(row.label,prompt.text || '附件消息');
        labelButton(row.modify,`修改第 ${index+1} 条排队消息：${row.label.textContent}${prompt.hasAttachments ? '，含附件' : ''}`);
        row.attachment.hidden = !prompt.hasAttachments;
        row.sending.hidden = !dispatching;
        row.modify.disabled = blocked || Boolean(edit) || Boolean(prompt.pending) || dispatching;
        row.cancel.disabled = blocked || Boolean(prompt.pending) || dispatching;
        row.send.disabled = row.modify.disabled || !prompt.revision;
        if (prompt.error) {
          if (!row.retry) {
            row.retry = iconButton('重试排队','M20 5v5h-5m-11 4v5h5m10.4-9A8 8 0 0 0 5.5 7m-.9 7a8 8 0 0 0 13.9 3',
              'session-send-retry',() => {
                const message = this.messages(task.id).get(prompt.request);
                if (message) void this.sendMessage(message,true);
              });
            row.retry.dataset.tooltip = ''; row.node.insertBefore(row.retry,row.cancel);
          }
          row.retry.tooltipDetail = () => prompt.error; row.retry.disabled = blocked;
        } else if (row.retry) { row.retry.remove(); row.retry = undefined; }
        rows.set(prompt.id,row);
      }
      if (edit && !rows.has(edit.prompt)) {
        edit.left = true; edit.number.hidden = true; edit.submit.disabled = true;
        setText(edit.note,'这条消息已离开队列，可复制这里的内容。');
        rows.set(edit.prompt,edit);
      }
      syncRows(this.queueList,this.queueRows,rows); this.queueRows = rows;
    }
    queuedPromptRow(id) {
      const node = make('li'), number = make('span','session-queue-number'); number.setAttribute('aria-hidden','true');
      const modify = button('',() => void this.editQueuedPrompt(id),'session-queue-edit');
      const label = make('span','session-queued-prompt'); label.dataset.tooltipOverflow = '';
      const attachment = make('span','session-queue-attachment','附件'); modify.append(label,attachment);
      const sending = make('span','session-queue-attachment','发送中'); modify.append(sending);
      const send = iconButton('立即发送','M12 19V5m-6 6 6-6 6 6','session-send-queued',() => void this.sendQueuedPrompt(id));
      const cancel = iconButton('取消排队并恢复到输入框','M6 6l12 12M18 6 6 18','session-cancel-queued',() => void this.restoreQueuedPrompt(id));
      send.dataset.tooltip = ''; cancel.dataset.tooltip = ''; node.append(number,modify,send,cancel);
      return {node,number,modify,label,attachment,sending,send,cancel};
    }
    async sendQueuedPrompt(prompt) {
      const task = this.task?.id, grant = this.csrf;
      const queued = this.task?.queuedPrompts?.find(item => item.id === prompt);
      if (!task || !grant || !queued?.revision || queued.dispatching || this.selecting || this.newDraft || this.disposed
        || this.queueEdit || this.restoringFromQueue.has(task) || this.sendingFromQueue.has(task)) return;
      const request = uuid(), action = 'sendQueued';
      const current = () => this.task?.id === task && this.csrf === grant && !this.newDraft && !this.disposed;
      this.sendingFromQueue.set(task,prompt); this.setChatError(''); this.renderPromptQueue();
      try {
        let result;
        try { result = await this.fetch('/queue/send',{body:{task,prompt,request,revision:queued.revision},timeout:60_000}); }
        catch (error) {
          if (error.status && error.status !== 408 || this.csrf !== grant || this.disposed) throw error;
          result = await this.fetch('/operation',{params:{request}}).catch(() => ({status:'unknown'}));
        }
        if (this.csrf !== grant || this.disposed) return;
        if (result.status === 'accepted') {
          if (current() && (!this.connected || this.task.queuedPrompts?.some(item => item.id === prompt))) await this.refreshConversation(false);
          return;
        }
        if (['pending','unknown'].includes(result.status)) {
          this.setOperation(task,{request,action,status:result.status,message:result.message || '发送结果待核实。'});
        } else if (current()) this.setChatError(result.message || '发送排队消息失败。');
      } catch (error) {
        if (current()) {
          this.setChatError(error.message);
          if (error.status === 404 || error.status === 409) void this.refreshConversation(true);
        }
      } finally {
        this.sendingFromQueue.delete(task);
        if (current()) this.renderPromptQueue();
      }
    }
    async editQueuedPrompt(prompt) {
      const task = this.task?.id, grant = this.csrf;
      if (!task || !grant || this.newDraft || this.selecting || this.restoringFromQueue.has(task) || this.queueEdit) return;
      const queued = this.task.queuedPrompts?.find(row => row.id === prompt);
      if (!queued || queued.dispatching) return;
      const node = make('li','session-queue-editing'), number = make('span','session-queue-number'); number.setAttribute('aria-hidden','true');
      const form = make('form','session-queue-edit-form'), input = make('textarea');
      const revision = queued.revision, original = queued.editText ?? queued.text;
      input.setAttribute('aria-label','修改排队消息'); input.rows = 2; input.maxLength = 24_000;
      input.placeholder = '修改排队消息…';
      input.value = revision ? original : ''; input.disabled = !revision;
      const actions = make('div','session-queue-edit-actions'), note = make('small','session-queue-edit-note'); note.setAttribute('role','status');
      const attachment = make('span','session-queue-attachment','附件'); attachment.hidden = !queued.hasAttachments;
      const close = button('取消',() => this.closeQueueEdit(edit),'session-queue-edit-close');
      const submit = make('button','session-queue-save','保存'); submit.type = 'submit'; submit.disabled = !revision;
      const edit = this.queueEdit = {node,number,task,prompt,grant,input,note,submit,close,revision,original};
      form.onsubmit = event => { event.preventDefault(); void this.saveQueueEdit(edit); };
      input.onkeydown = event => {
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.closeQueueEdit(edit); }
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void this.saveQueueEdit(edit); }
      };
      const position = this.position(true);
      actions.append(attachment,note,close,submit); form.append(input,actions); node.append(number,form);
      this.renderPromptQueue(); this.keepComposerPosition(position);
      const bounds = node.getBoundingClientRect(), viewport = this.queueList.getBoundingClientRect();
      if (bounds.top < viewport.top || bounds.bottom > viewport.bottom) this.queueList.scrollTop += bounds.top-viewport.top;
      if (revision) { input.focus({preventScroll:true}); return; }
      try {
        const data = await this.fetch('/queue/edit',{params:{task,prompt}});
        if (this.queueEdit !== edit || this.disposed || this.csrf !== grant) return;
        edit.revision = data.revision; edit.original = input.value = data.text;
        input.disabled = false; submit.disabled = Boolean(edit.left || edit.dispatching);
        input.focus({preventScroll:true});
      } catch (error) { if (this.queueEdit === edit && !this.disposed) setText(note,error.message); }
    }
    closeQueueEdit(edit) {
      if (this.queueEdit !== edit || edit.saving) return;
      const position = this.position(true);
      this.queueEdit = undefined; this.renderPromptQueue();
      this.keepComposerPosition(position);
      (this.queueRows.get(edit.prompt)?.modify || this.input).focus({preventScroll:true});
    }
    async saveQueueEdit(edit) {
      if (this.queueEdit !== edit || edit.submit.disabled || edit.saving || this.selecting || this.csrf !== edit.grant) return;
      const {task,prompt,revision,input,submit,note,close} = edit;
      const before = this.task.queuedPrompts?.find(row => row.id === prompt);
      if (!before || before.dispatching) return;
      edit.saving = input.readOnly = close.disabled = submit.disabled = true; setText(note,'正在保存…');
      try {
        const result = await this.fetch('/queue/edit',{body:{task,prompt,revision,text:input.value}});
        if (this.queueEdit !== edit || this.disposed || this.csrf !== edit.grant) return;
        this.task.queuedPrompts = this.task.queuedPrompts?.map(row => row.id === prompt && row.revision === before.revision ? result : row);
        edit.saving = false; this.closeQueueEdit(edit);
      } catch (error) {
        if (this.queueEdit === edit && !this.disposed) {
          setText(note,error.message);
          if (error.status === 409 || error.status === 404) void this.refreshConversation(true);
        }
      }
      finally { edit.saving = input.readOnly = close.disabled = false; submit.disabled = Boolean(edit.left || edit.dispatching); }
    }
    async restoreQueuedPrompt(prompt) {
      const task = this.task?.id, grant = this.csrf;
      const cached = this.task?.queuedPrompts?.find(row => row.id === prompt);
      if (!task || !grant || !cached || cached.dispatching || this.newDraft || this.input.disabled || this.restoringFromQueue.has(task)) return;
      const original = this.draft(task), source = cached.editText ?? cached.text;
      const merge = text => [text,original].filter(Boolean).join('\n\n');
      const tooLong = '请先处理已有草稿，合并后的消息超出输入框限制。';
      let optimistic = merge(source);
      if (optimistic.length > 24_000) { this.setChatError(tooLong); return; }
      const current = () => this.csrf === grant && !this.disposed;
      const visible = () => current() && this.task?.id === task && !this.newDraft && !this.selecting;
      const write = text => {
        this.setDraft(task,text);
        if (visible()) this.input.value = text;
      };
      const position = this.position(true);
      const restore = {prompt,attachments:Boolean(cached.hasAttachments)};
      this.restoringFromQueue.set(task,restore); this.setChatError(''); write(optimistic);
      this.updateComposer(); this.keepComposerPosition(position); this.input.focus({preventScroll:true});

      const controller = new AbortController(), timeout = setTimeout(() => controller.abort(),30_000);
      let restored = [], submitted = false, refresh = false, message;
      try {
        let revision = cached.revision;
        if (!revision || cached.hasAttachments) {
          const queued = await this.fetch('/queue',{params:{task,prompt},signal:controller.signal});
          if (revision && queued.revision !== revision) {
            refresh = true; throw new Error('这条消息已被修改，请重新恢复。');
          }
          revision = queued.revision;
          const sources = [...(queued.images || []).map((url,index) => ({url,name:`图片 ${index+1}`})),...(queued.files || [])];
          const quotes = (queued.quotes || []).map(draftQuote);
          const files = await Promise.all(sources.map(async ({url,name}) => {
            if (!url) throw new Error('排队消息中的附件已不可用。');
            const response = await fetch(url,{cache:'no-store',credentials:'same-origin',signal:controller.signal});
            if (!response.ok) throw new Error('无法恢复排队消息中的附件。');
            const blob = await response.blob();
            return new File([blob],name,{type:blob.type});
          }));
          if (!current()) return;
          const previous = this.images(task), full = merge(queued.text);
          const useFullText = full !== optimistic && this.draft(task) === optimistic;
          if (useFullText && full.length > 24_000) throw new Error(tooLong);
          if (quotes.length && draftQuoteTextLength(previous) && exceedsQuoteLimit([...previous,...quotes])) throw new Error(quoteLimitMessage);
          if (files.some(file => file.size > imageLimit) || files.reduce((total,file)=>total+file.size,0)
            + previous.reduce((total,item)=>total+attachmentBytes(item),0) > draftLimit) {
            throw new Error('请先处理已有附件，合并后的消息超出附件大小限制。');
          }
          const position = visible() && this.position(true);
          if (useFullText) { optimistic = full; write(full); }
          restored = [...files.map(file => draftAttachment(file)),...quotes];
          if (restored.length) this.replaceImages(task,[...previous,...restored]);
          restore.attachments = false;
          if (visible()) { this.updateComposer(); this.keepComposerPosition(position); }
        }
        if (!current()) return;
        const request = uuid(), body = {task,prompt,request,revision};
        const cancel = () => this.fetch('/queue',{body});
        submitted = true;
        const result = await cancel().catch(error => { if (error.status || !current()) throw error; return cancel(); }).catch(async error => {
          if (!current() || error.status && error.status !== 408) throw error;
          const record = await this.fetch('/operation',{params:{request}}).catch(() => undefined);
          if (record?.status === 'accepted' || record?.status === 'stale') return {cancelled:record.status === 'accepted'};
          throw error;
        });
        if (!result.cancelled) { refresh = true; throw Object.assign(new Error('这条消息已离开队列。'),{status:409}); }
        if (current() && this.task?.id === task) {
          this.task.queuedPrompts = this.task.queuedPrompts?.filter(row => row.id !== prompt);
        }
      } catch (error) {
        if (!current()) return;
        const uncertain = submitted && (!error.status || error.status === 408);
        const edited = this.draft(task) !== optimistic;
        if (!edited && !uncertain) {
          write(original);
          if (restored.length) this.replaceImages(task,this.images(task).filter(item => !restored.includes(item)));
        }
        refresh ||= uncertain || error.status === 404 || error.status === 409;
        message = uncertain ? '取消结果暂未确认，已保留草稿。' : error.message + (edited ? ' 已保留你在输入框中的编辑。' : '');
      } finally {
        clearTimeout(timeout); this.restoringFromQueue.delete(task);
        if (visible()) {
          const position = this.position(true);
          this.updateComposer(); this.keepComposerPosition(position);
          if (message) {
            this.setChatError(message);
            if (refresh) void this.refreshConversation(false).then(() => {
              if (visible() && !this.restoringFromQueue.has(task) && this.chatError.hidden) this.setChatError(message);
            });
          }
        }
      }
    }
    renderDraftImages(task) {
      const all = this.images(task);
      if (this.renderedDraftImages === all && this.renderedDraftTask === task && this.attachments.childElementCount === all.length) return;
      this.renderedDraftImages = all; this.renderedDraftTask = task;
      this.app.annotations?.updateDrafts(task,all);
      const existing = new Map([...this.attachments.children].map(node => [node.dataset.image,node]));
      const nodes = all.map((image,index) => {
        const name = attachmentName(image) || `附件 ${index+1}`;
        if (existing.has(image.id)) return existing.get(image.id);
        const tile = make('div','session-image-tile'); tile.dataset.image = image.id;
        const remove = iconButton('移除 '+name,'M6 6l12 12M18 6 6 18','session-image-remove',() => this.removeImage(task,image.id));
        if (!image.src) {
          tile.classList.add('session-file-tile');
          const {annotation,reference} = image;
          const label = button('',() => label.focus({preventScroll:true}),'session-file-label');
          if (annotation || reference) {
            labelButton(label,(annotation ? '批注' : '引用')+' · '+name);
            label.append(this.app.createIcon(annotation ? 'annotation' : 'quote'),make('span',null,name));
          } else label.textContent = name;
          if (annotation) {
            const line = fileLineSource(annotation);
            const excerpt = line ? '' : annotation.quote.trim().replace(/\s+/gu,' ');
            const details = line ? quoteDetails(annotation) : `原文 · ${excerpt.length > 150 ? excerpt.slice(0,150)+'…' : excerpt}`;
            label.classList.add('session-annotation-label');
            label.dataset.tooltip = name; label.dataset.annotationTooltip = '';
            label.tooltipDetail = () => {
              const current = this.images(task).find(item => item.id === image.id)?.annotation;
              return current ? `${details}\n批注 · ${current.note}` : '';
            };
          }
          if (reference) {
            const details = fileLineSource(reference) ? [quoteDetails(reference)] : [reference.path || reference.url || ((reference.sessionId || reference.commitId) && quoteDetails(reference)),
              reference.quote?.trim().replace(/\s+/gu,' ').slice(0,160)].filter(Boolean);
            if (details.length) {
              label.dataset.tooltip = name; label.dataset.tooltipOnClick = '';
              label.tooltipDetail = () => details.join('\n');
            }
          }
          tile.append(label,remove);
          return tile;
        }
        let focusedOnPress;
        const open = button('',event => {
          open.focus({preventScroll:true});
          if (window.innerWidth <= 650 && event.detail > 0 && !focusedOnPress) return;
          this.openImage(image.src,name,image.displaySize ?? null,[thumbnail.naturalWidth,thumbnail.naturalHeight]);
        },'session-image-open');
        open.onpointerdown = () => { focusedOnPress = tile.contains(document.activeElement); };
        labelButton(open,'预览 '+name);
        const thumbnail = make('img'); thumbnail.alt = ''; thumbnail.src = image.src;
        thumbnail.onerror = () => {
          if (!this.images(task).includes(image)) return;
          this.replaceImages(task,this.images(task).map(entry=>entry === image ? {id:uuid(),file:image.file} : entry));
          if ((this.newDraft?.id ?? this.task?.id) === task && this.attachments.isConnected) {
            this.noticeImages('此图片无法预览，已作为文件添加。'); this.updateComposer();
          }
        };
        open.append(thumbnail); tile.append(open,remove);
        return tile;
      });
      const keep = new Set(nodes);
      for (const node of existing.values()) if (!keep.has(node)) node.remove();
      for (const node of nodes) if (!node.isConnected) this.attachments.append(node);
      this.attachments.hidden = !nodes.length;
    }
    draft(id) { return this.drafts.get(id) ?? read('agentbot-workspace-draft:'+id,'','sessionStorage'); }
    setDraft(id,text) { this.drafts.set(id,text); save('agentbot-workspace-draft:'+id,text,'sessionStorage'); }
    hasUnstoredDraft() {
      const drafts = [...this.parkedDrafts.values(),this.newDraft].filter(Boolean);
      const queueEdit = this.queueEdit;
      return Boolean(drafts.length && (!this.newDraftSaved || drafts.some(draft => draft.sending)) || this.composing || this.restoringFromQueue.size
        || queueEdit?.revision && queueEdit.input.value !== queueEdit.original
        || this.app.annotations?.hasDraft() || this.draftFiles.hasUnstored());
    }
    messages(task) { return this.outboxes.get(task) || new Map(); }
    saveOutboxes() {
      const entries = [...this.outboxes].map(([task,messages]) => [task,[...messages].flatMap(([id,message]) =>
        !message.images.length && !message.accepted ? [[id,message.payload,message.error,message.startedAt]] : [])]);
      save('agentbot-workspace-outbox',entries.filter(([,items])=>items.length),'sessionStorage');
    }
    removeMessage(task,id) {
      const messages = this.outboxes.get(task), message = messages?.get(id);
      if (!message) return;
      messages.delete(id);
      if (!messages.size) this.outboxes.delete(task);
      this.saveOutboxes();
      void this.persistDraftFiles(task);
      return message;
    }
    resetOutboxes() {
      this.clearChatImageHandoffs();
      for (const messages of this.outboxes.values()) for (const message of messages.values())
        for (const image of message.images) revokeAttachment(image);
      this.outboxes.clear();
    }
    operation(id) {
      const op = this.operations.get(id) ?? read('agentbot-workspace-operation:'+id,null,'sessionStorage');
      return ['stop','sendQueued'].includes(op?.action) ? op : null;
    }
    setOperation(id,op) {
      this.operations.set(id,op); save('agentbot-workspace-operation:'+id,op,'sessionStorage');
      if (this.task?.id === id) this.updateComposer();
    }
    setSafeRestartStatus(status) {
      this.safeRestartStatus = status;
      this.renderSafeRestartStatus();
    }
    renderSafeRestartStatus() {
      const status = this.safeRestartStatus;
      this.safeRestartBar.hidden = !status;
      if (!status) {
        this.safeRestartTaskList.replaceChildren(); this.safeRestartTaskSignature = undefined;
        return;
      }
      const {phase,tasks,activeTerminals,pendingInboundMessages,remainingSeconds} = status;
      const lead = [
        phase === 'restarting' && '正在重启',
        tasks.length && (phase === 'waiting_delivery' ? tasks.length+' 个任务待投递回复' : '等待 '+tasks.length+' 个任务'),
      ].filter(Boolean).join(' · ');
      const tail = [
        activeTerminals && '等待 '+activeTerminals+' 个终端',
        pendingInboundMessages && '正在处理 '+pendingInboundMessages+' 条消息',
        phase === 'countdown' && '空闲确认中 '+remainingSeconds+' 秒',
      ].filter(Boolean).join(' · ');
      setText(this.safeRestartLead,lead + (tasks.length ? ' · ' : ''));
      setText(this.safeRestartTail,tail ? (lead ? ' · ' : '')+tail : lead ? '' : '正在检查阻塞项');
      const signature = JSON.stringify(tasks);
      if (this.safeRestartTaskSignature === signature) return;
      this.safeRestartTaskSignature = signature;
      const list = document.createDocumentFragment();
      for (const [index,task] of tasks.entries()) {
        if (index) list.append('、');
        list.append(this.safeRestartTask(task));
      }
      this.safeRestartTaskList.replaceChildren(list);
    }
    safeRestartTask(task) {
      const title = task.title?.replace(/\s+/gu,' ').trim() || '未命名任务 '+task.id.slice(-8);
      const node = make('span','session-safe-restart-task',title);
      if (!task.running) return node;
      node.tabIndex = 0; node.dataset.tooltip = title; node.dataset.restartPromptTooltip = '';
      let loading = false;
      node.onpointerenter = node.onfocus = () => {
        if (loading) return;
        loading = true; node.dataset.tooltipDetail = '正在读取 Prompt…';
        void this.fetch('/safe-restart-prompt',{params:{task:task.id}}).then(({prompt}) => {
          if (node.isConnected) node.dataset.tooltipDetail = prompt?.trim() ? prompt : '暂无执行中的 Prompt';
        }).catch(() => {
          if (node.isConnected) node.dataset.tooltipDetail = '读取 Prompt 失败。';
        }).finally(() => { loading = false; });
      };
      return node;
    }
    renderExecutionStatus() {
      let execution;
      if (this.task && this.task.status !== 'closed' && !this.newDraft) {
        execution = this.execution;
        if (!execution) {
          const outgoing = [...this.messages(this.task.id).values()].find(message =>
            message.payload.action === 'send' && !queuedMessage(message) && !message.restored && !message.error);
          if (outgoing) execution = {startedAt:outgoing.startedAt,model:this.task.model,thinking:this.task.thinking};
        }
      }
      this.executionStart = execution?.startedAt;
      this.executionBar.hidden = !execution;
      const model = execution?.model || '', thinking = effortLabel(execution?.thinking) || '';
      const tokens = execution?.tokenUsage?.replace(' tokens · ',' · ') || '';
      this.executionModel.hidden = !model;
      this.executionThinking.hidden = !thinking;
      this.executionTokens.hidden = !tokens;
      setText(this.executionModel,model);
      setText(this.executionThinking,thinking);
      setText(this.executionTokens,tokens);
      this.updateElapsedTime();
    }
    updateElapsedTime() {
      clearTimeout(this.executionTimer); this.executionTimer = undefined;
      if (this.executionBar.hidden || this.disposed) return;
      const start = this.executionStart;
      if (!Number.isFinite(start) || start <= 0) {
        this.elapsedTime.removeAttribute('datetime'); this.elapsedTime.textContent = '未记录'; return;
      }
      const elapsed = Math.max(0,Date.now()-start), seconds = Math.floor(elapsed/1000);
      this.elapsedTime.setAttribute('datetime','PT'+seconds+'S');
      this.elapsedTime.textContent = executionClock(seconds);
      this.executionTimer = setTimeout(() => this.updateElapsedTime(),1000-elapsed%1000);
    }
    shouldQueuePrompt() {
      if (this.newDraft || !this.task) return false;
      return queueableTurn(this.headStatus ?? this.task.status) || Boolean(this.task.queuedPrompts?.length)
        || [...this.messages(this.task.id).values()].some(message => queuedMessage(message) && !message.error);
    }
    updateComposer() {
      const draft = this.newDraft, task = draft ?? this.task, running = !draft && activeTurn(this.headStatus), archived = task?.status === 'closed';
      const restoring = this.restoringFromQueue.get(task?.id);
      const op = !draft && task && this.operation(task.id), blocked = !task || archived || this.selecting || Boolean(draft?.sending)
        || this.loadingDraftFiles.has(task?.id);
      this.renderExecutionStatus();
      this.input.disabled = blocked;
      this.input.placeholder = archived ? '任务已归档' : !task ? '选择任务后继续' : '输入消息…';
      this.attach.disabled = this.input.disabled;
      const savingSettings = this.pendingSettings.has(task?.id);
      const settings = this.settingsMenuState;
      if (settings && (blocked || settings.draft !== draft || settings.task !== task?.id)) this.closeSettingsMenu();
      this.modelButton.disabled = this.thinkingButton.disabled = blocked || savingSettings || Boolean(draft && !draft.agents?.length);
      this.modelButton.firstElementChild.textContent = task?.model || draft?.defaultModel || '模型';
      this.thinkingButton.firstElementChild.textContent = effortLabel(task?.thinking) || '思考强度';
      const queuedText = queueCommandText(this.input.value);
      this.send.disabled = blocked || Boolean(restoring) || savingSettings || Boolean(draft && !draft.agent)
        || !((queuedText ?? this.input.value).trim() || this.images(task?.id).length);
      this.schedule.hidden = Boolean(draft);
      this.schedule.disabled = blocked || Boolean(restoring);
      labelButton(this.send,!draft && queuedText !== undefined ? '排队发送' : running && this.head ? '追加到当前轮次' : '发送');
      this.stop.hidden = !running || archived;
      this.stop.disabled = blocked || op?.action === 'stop' && ['pending','unknown'].includes(op.status);
      this.renderPromptQueue();
      if (this.composerMirror && this.composerMirror.dataset.value !== this.input.value) this.composerMirror.dataset.value = this.input.value;
      this.renderDraftImages(task?.id);
      this.updateDraftStorageNotice();
      const recoveringAttachments = Boolean(restoring?.attachments);
      const noteSignature = JSON.stringify([task?.id,op,recoveringAttachments]);
      if (this.opNote.signature === noteSignature) return;
      this.opNote.signature = noteSignature;
      this.opNote.replaceChildren(); this.opNote.hidden = !op?.message && !recoveringAttachments;
      if (recoveringAttachments) this.opNote.append(make('span',null,'正在恢复附件…'));
      if (op?.message) {
        this.opNote.append(make('span',op.status === 'unknown' || op.status === 'failed'?'session-error':null,op.message));
        if (op.status === 'unknown' || op.status === 'pending') this.opNote.append(button('核实状态',() => this.checkOperation(task.id,true),'session-quiet'));
        if (op.status === 'unknown') this.opNote.append(button('我已核实',() => this.setOperation(task.id,null),'session-quiet'));
      }
    }
    submit(action,forceQueue = false) {
      if (!this.csrf || this.selecting || this.disposed) return;
      const task = this.task?.id;
      if (action === 'stop') { if (task && !this.stop.disabled && !this.stop.hidden) void this.submitStop(task); return; }
      if (this.send.disabled) return;
      const queuedText = queueCommandText(this.input.value), text = queuedText ?? this.input.value;
      const images = this.images(this.newDraft?.id ?? task);
      if (exceedsQuoteLimit(images)) { this.noticeImages(quoteLimitMessage); return; }
      if (this.newDraft) {
        void this.submitDraft(this.newDraft,text);
        return;
      }
      if (!task) return;
      if (queuedText !== undefined) action = 'queue';
      else if (action === 'queue' && !forceQueue && !this.shouldQueuePrompt()) action = 'send';
      const request = uuid();
      const position = action === 'queue' ? this.position() : {bottom:true};
      const turn = action === 'send' && activeTurn(this.headStatus) ? this.head : undefined;
      const message = {payload:{task,request,text:text.trim(),...(turn ? {action:'steer',turn} : {action})},images,startedAt:Date.now()};
      const messages = this.messages(task);
      messages.set(request,message); this.outboxes.set(task,messages);
      this.input.value = ''; this.setDraft(task,''); this.imageDrafts.delete(task); this.noticeImages('');
      this.updateComposer(); this.pendingPosition = position;
      void this.sendMessage(message); this.app.queuePersist();
    }
    restoreUnsentMessage(message) {
      const {task,request,text} = message.payload, messages = this.outboxes.get(task);
      if (this.task?.id !== task || this.input.disabled || this.newDraft || messages?.get(request) !== message) return;
      if (this.input.value || this.images(task).length) { this.setChatError('请先处理输入框中已有的草稿。'); return; }
      messages.delete(request);
      if (!messages.size) this.outboxes.delete(task);
      this.replaceImages(task,message.images);
      this.input.value = text; this.setDraft(task,text); this.setChatError('');
      this.updateComposer(); this.updateOutbox(task); this.input.focus();
    }
    async submitDraft(draft,prompt) {
      const grant = this.csrf, images = this.images(draft.id), text = prompt.trim();
      const message = {payload:{request:draft.request,action:'send',text},images,startedAt:Date.now()};
      const submission = draft.sending = {message,label:'正在创建任务'};
      this.setChatError(''); this.updateDraftView(); this.body.scrollTop = this.body.scrollHeight;
      try {
        const encoded = await encodeAttachments(images);
        if (this.csrf !== grant) return;
        const result = await this.fetch('/tasks',{body:{request:draft.request,title:(draft.creationTitle ??= attachmentPrompt(text,images).slice(0,200)),
          sourceTask:draft.sourceTask,agent:draft.agent,directory:draft.directory,provider:draft.provider,model:draft.model,thinking:draft.thinking},timeout:60_000});
        await this.restoreDraftFiles(result.id);
        if (this.csrf !== grant) return;
        message.payload.task = result.id; message.encoded = encoded;
        submission.label = '正在发送';
        if (this.newDraft === draft) this.updateDraftView();
        const messages = this.messages(result.id);
        messages.set(draft.request,message); this.outboxes.set(result.id,messages);
        this.imageDrafts.delete(draft.id);
        await this.persistDraftFiles(result.id,draft.id);
        const visible = this.newDraft === draft;
        if (this.parkedDrafts.get(draft.sourceTask) === draft) this.parkedDrafts.delete(draft.sourceTask);
        this.saveNewTaskDraft();
        if (this.search) this.search.value = '';
        if (this.filter) for (const option of this.filter.options) option.selected = option.value === 'open';
        clearTimeout(this.searchTimer);
        void this.sendMessage(message); void this.loadGroups();
        if (visible) await this.choose(result.id,{sentDraft:draft});
      } catch (error) {
        if (this.newDraft === draft && this.csrf === grant) this.setChatError(error.message);
        else if (this.csrf === grant) this.listNote.textContent = error.message;
      } finally {
        draft.sending = false;
        if (this.newDraft === draft) this.updateDraftView();
      }
    }
    async sendMessage(message,retry = false) {
      const {payload,images} = message, {task,request} = payload, grant = this.csrf;
      if (!grant || this.disposed || this.outboxes.get(task)?.get(request) !== message
        || retry && (!message.error || this.task?.id !== task || this.selecting || this.task.status === 'closed')) return;
      const attempt = message.attempt = {};
      const current = () => !this.disposed && message.attempt === attempt && this.outboxes.get(task)?.get(request) === message;
      message.error = undefined; message.restored = false;
      const saved = this.updateOutbox(task);
      if (saved) await saved;
      let encoded;
      try { encoded = message.encoded ?? (images.length ? await encodeAttachments(images) : undefined); }
      catch (error) { if (current()) this.failMessage(message,error.message); return; }
      if (!current()) return;
      if (this.csrf !== grant) { this.failMessage(message,'会话已过期，登录后可重试。'); return; }
      try {
        const result = await this.fetch('/operation',{params:retry?{retry:1}:undefined,body:encoded?{...payload,...encoded}:payload});
        if (current()) this.handleMessage(message,result);
      } catch (error) {
        if (!current()) return;
        const rejected = error.status >= 400 && error.status < 500 && error.status !== 408 || error.status === 503 && error.message.includes('未提交');
        this.failMessage(message,rejected ? error.message : '暂未确认送达，点击重试。');
        if (!rejected && this.csrf === grant) void this.checkMessage(message,attempt);
      }
    }
    updateOutbox(task) {
      this.saveOutboxes();
      if (this.task?.id === task) { this.redraw(); this.renderPromptQueue(); }
      return this.persistDraftFiles(task);
    }
    failMessage(message,error) {
      message.error = error; this.updateOutbox(message.payload.task);
    }
    handleMessage(message,result) {
      const {task} = message.payload;
      message.stale = result.status === 'stale';
      if (result.status === 'accepted') {
        message.accepted = true; message.queued = Boolean(result.queued); message.error = undefined;
        this.updateOutbox(task);
        if (this.task?.id === task && !this.connected) void this.refreshConversation(false);
      } else this.failMessage(message,result.status === 'pending' ? '暂未确认送达，点击重试。'
        : result.status === 'unknown' ? `${result.posted?'已发到飞书，Agent 提交结果待核实':'发送结果待核实'}，不会重复发送。${result.message ? ' '+result.message : ''}`
        : result.message || '发送失败，点击重试。');
      if (message.stale && this.task?.id === task) void this.refreshConversation(false);
    }
    async checkMessage(message,attempt) {
      const {task,request} = message.payload;
      try {
        const result = await this.fetch('/operation',{params:{request}});
        if (!this.disposed && message.attempt === attempt && this.outboxes.get(task)?.get(request) === message) this.handleMessage(message,result);
      } catch { /* Leave the retry control available; a lookup never resubmits. */ }
    }
    checkRestoredMessages(task) {
      for (const message of this.messages(task).values()) if (message.restored) {
        message.restored = false;
        this.failMessage(message,message.error || '暂未确认送达，点击重试。');
        void this.checkMessage(message,message.attempt);
      }
    }
    async submitStop(task) {
      const request = uuid(), action = 'stop', turn = this.head, pending = {request,action,status:'pending',message:'正在请求停止…'};
      this.setOperation(task,pending);
      try { this.handleOperation(task,request,action,await this.fetch('/operation',{body:{task,request,action,turn}})); }
      catch (error) {
        if (error.status >= 400 && error.status < 500 && error.status !== 408 || error.status === 503 && error.message.includes('未提交')) {
          this.setOperation(task,{request,action,status:'failed',message:error.message});
        } else {
          this.setOperation(task,{...pending,status:'unknown',message:'连接中断，结果待核实。没有自动重发。'});
          void this.checkOperation(task,false);
        }
      }
    }
    handleOperation(task,request,action,result) {
      if (this.operation(task)?.request !== request) return;
      const sending = action === 'sendQueued';
      const message = result.status === 'accepted' ? (sending ? '排队消息已发送。' : '已请求停止此轮。')
        : result.status === 'pending' ? '服务端正在处理，可以稍后核实。'
        : result.status === 'stale' ? (sending ? '这条消息已离开队列。' : '这一轮已结束，没有停止后续轮次。')
        : result.status === 'unknown' ? `${sending ? '发送' : '停止'}结果待核实。${result.message ? ' '+result.message : ''}`
        : result.message || '未提交操作。';
      const notice = {request,action,status:result.status,message};
      this.setOperation(task,notice);
      if (sending && result.status === 'accepted' && this.task?.id === task) void this.refreshConversation(false);
      if (result.status === 'accepted') setTimeout(() => { if (!this.disposed && this.operations.get(task) === notice) this.setOperation(task,null); },6000);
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
