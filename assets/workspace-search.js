class WorkspaceProjectSearchUI {
  constructor(files, box, ui) {
    this.files = files;
    this.box = box;
    this.ui = ui;
    const {element,icon,iconControl} = ui;
    const field = element('div',undefined,'project-search-field');
    const input = files.search;
    input.enterKeyHint = 'search';
    const toggle = this.toggle = iconControl('button','searchFile','切换到搜索内容','project-search-mode');
    toggle.onclick = () => this.mode(!this.options.content);
    const clear = iconControl('button','close','清除搜索','project-search-clear');
    clear.type = 'button';
    clear.onclick = () => {
      this.clearQuery();
      input.focus({preventScroll:true});
    };
    const modes = this.modes = element('div',undefined,'project-search-options');
    for (const [key,title,label] of [['matchCase','区分大小写','Aa'],['wholeWord','全词匹配','ab'],['regex','使用正则表达式','.*']]) {
      const button = element('button',label,'workspace-file-find-mode');
      button.dataset.key = key; button.dataset.tooltip = title; button.setAttribute('aria-label',title);
      button.onclick = () => {
        this.options[key] = !this.options[key];
        this.sync(); this.change(true); input.focus();
      };
      modes.append(button);
    }
    const resume = this.resume = element('button',undefined,'project-search-resume');
    resume.type = 'button';
    this.savedQuery = element('span');
    resume.append(icon('search'),this.savedQuery,element('span','返回结果'));
    resume.onclick = event => this.browse(false,event.detail === 0);
    field.append(resume,toggle,input,clear,modes);
    this.advanced = element('button',undefined,'project-search-advanced');
    this.advanced.onclick = () => {
      this.options.expanded = !this.options.expanded;
      this.sync();
      if (this.options.expanded) this.include.focus();
    };
    this.filters = element('div',undefined,'project-search-filters');
    for (const [key,title,hint] of [['include','包含','src/, **/*.ts'],['exclude','排除','tests/, **/*.log']]) {
      const label = element('label'), entry = this[key] = element('input');
      entry.type = 'text'; entry.placeholder = hint; entry.maxLength = 1024;
      entry.setAttribute('aria-label',title+'路径'); entry.spellcheck = false;
      entry.oninput = event => {
        if (event.isComposing) return;
        this.options[key] = entry.value;
        this.updateScope(); this.change(false,true);
      };
      entry.onkeydown = event => {
        if (event.isComposing) return;
        if (event.key === 'Enter') { event.preventDefault(); this.change(true); input.focus(); }
        if (event.key === 'Escape') { event.preventDefault(); this.options.expanded = false; this.sync(); input.focus(); }
      };
      label.append(element('span',title),entry); this.filters.append(label);
    }
    this.chips = element('div',undefined,'project-search-chips');
    this.chips.setAttribute('aria-label','当前搜索范围');
    this.controls = element('div',undefined,'project-search-controls');
    this.controls.append(field,this.advanced);
    box.append(this.controls,this.filters,this.chips);
    input.addEventListener('input',event => { if (!event.isComposing) this.change(); });
    input.addEventListener('compositionstart',() => this.cancel());
    input.addEventListener('compositionend',() => this.change());
    input.addEventListener('keydown',event => this.keys(event));
    this.shortcut = event => {
      if (event.defaultPrevented || event.isComposing || !event.shiftKey || !(event.ctrlKey || event.metaKey)
          || event.altKey || event.key?.toLowerCase() !== 'f' || !files.treeApi || files.hidden) return;
      const app = files.closest('agentbot-workspace');
      if (app?.filesPanel !== files) return;
      event.preventDefault();
      app.navigate(() => {
        app.selectPane('files');
        app.setPanelCollapsed('explorer',false);
        if (files.choosingDirectory) files.showDirectoryChooser(false);
        files.dataset.view = 'list'; files.syncFrames(); app.applyLayout();
      });
      if (this.options.browsing && this.options.content) this.browse(false);
      else this.mode(true);
    };
    document.addEventListener('keydown',this.shortcut);
    const clearHold = () => { clearTimeout(this.hold); this.start = undefined; };
    files.addEventListener('pointerdown',event => {
      clearHold();
      const directory = event.target.closest('.file-navigation details[data-directory] > summary');
      if (!directory || event.pointerType !== 'touch' || !event.isPrimary) return;
      this.start = event;
      this.hold = setTimeout(() => {
        this.start = undefined;
        if (!directory.isConnected) return;
        this.held = directory;
        directory.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:event.clientX,clientY:event.clientY}));
        setTimeout(() => { if (this.held === directory) this.held = undefined; },850);
      },550);
    });
    files.addEventListener('pointermove',event => {
      if (this.start && Math.hypot(this.start.clientX-event.clientX,this.start.clientY-event.clientY)>8) clearHold();
    });
    for (const name of ['pointerup','pointercancel','contextmenu']) files.addEventListener(name,clearHold);
    files.addEventListener('click',event => {
      if (this.held?.contains(event.target)) { this.held = undefined; event.preventDefault(); event.stopPropagation(); }
    },true);
    this.resize = new ResizeObserver(() => this.fitPaths());
    this.resize.observe(files.explorerPane);
    this.sync();
  }
  get view() { return this.files.navigationView(this.files.listMode); }
  get options() { return this.view.searchOptions ??= {}; }
  sync() {
    const options = this.options, content = !!options.content, input = this.files.search;
    const browsing = !!(options.browsing && this.view.query);
    this.resume.hidden = !browsing;
    this.savedQuery.textContent = browsing ? this.view.query : '';
    this.resume.dataset.tooltip = '返回搜索结果 · '+this.savedQuery.textContent;
    this.toggle.hidden = input.hidden = browsing;
    this.box.dataset.content = String(content);
    input.placeholder = content ? (this.files.listMode === 'changes'?'搜索增删行':'搜索文件内容') : '搜索文件名或路径';
    input.setAttribute('aria-label',input.placeholder);
    this.toggle.dataset.tooltip = content ? '切换到搜索文件' : '切换到搜索内容';
    this.toggle.setAttribute('aria-label',this.toggle.dataset.tooltip);
    this.toggle.setAttribute('aria-pressed',String(content));
    this.toggle.replaceChildren(this.ui.icon(content?'searchText':'searchFile'));
    this.modes.hidden = this.advanced.hidden = browsing || !content;
    for (const button of this.modes.children) button.setAttribute('aria-pressed',String(!!options[button.dataset.key]));
    this.include.value = options.include || ''; this.exclude.value = options.exclude || '';
    this.filters.hidden = browsing || !content || !options.expanded;
    this.updateScope();
  }
  browse(showTree,focus = true) {
    const {files,view,options} = this;
    if (!view.query || !!options.browsing === showTree) return;
    files.saveTreeScroll();
    options.browsing = showTree;
    files.pendingFilterTarget = files.pendingTreeTarget = undefined;
    const node = showTree ? view.node : view.filterNode;
    files.navigation.replaceWith(node);
    files.navigation = node;
    this.sync();
    files.listScrollTop = view.listScrollTop;
    files.restoreTreeScroll();
    if (!showTree) {
      if (view.filterQuery !== view.query && !files.searchController) void this.run(files.listMode);
      else this.fitPaths();
    }
    files.updateCurrentFile();
    files.queuePersist();
    if (focus) (showTree ? this.resume : files.search).focus({preventScroll:true});
  }
  resultBar(mode,status,...actions) {
    const {element,icon} = this.ui;
    const bar = element('div',undefined,'search-results-bar');
    const changes = mode === 'changes', label = changes ? '改动列表' : '文件列表';
    const browse = element('button',undefined,'project-search-browse');
    browse.type = 'button';
    browse.dataset.tooltip = '暂时查看'+label+'，保留搜索结果';
    browse.setAttribute('aria-label',label);
    browse.append(icon(changes ? 'diff' : 'tree'),element('span',label));
    browse.onclick = event => this.browse(true,event.detail === 0);
    status.setAttribute('role','status');
    bar.append(status,...actions,browse);
    return bar;
  }
  updateScope() {
    const {element,icon} = this.ui, options = this.options;
    this.chips.replaceChildren();
    let count = 0;
    for (const key of ['include','exclude']) {
      const list = (options[key] || '').split(/[,，]/u).map(part => part.trim()).filter(Boolean);
      count += list.length;
      for (const [index,value] of list.entries()) {
        const label = (key === 'exclude'?'排除 ':'') + value;
        const chip = element('button',undefined,'project-search-chip');
        chip.append(element('span',label),icon('close'));
        chip.dataset.tooltip = label; chip.setAttribute('aria-label','移除范围 '+label);
        chip.onclick = () => {
          options[key] = list.filter((_,i) => i !== index).join(', ');
          this.sync(); this.change(true);
        };
        this.chips.append(chip);
      }
    }
    if (count > 1) {
      const clear = element('button','全部清除','project-search-reset');
      clear.onclick = () => { options.include = options.exclude = ''; this.sync(); this.change(true); };
      this.chips.append(clear);
    }
    this.advanced.replaceChildren(element('span','高级'+(count?' · '+count:'')),icon(options.expanded?'chevronUp':'chevronDown'));
    this.advanced.setAttribute('aria-expanded',String(!!options.expanded));
    this.chips.hidden = !!options.browsing || !options.content || !!options.expanded || !count;
  }
  scope(directory,exclude) {
    const path = directory + '/', options = this.options;
    if (exclude) {
      const paths = (options.exclude || '').split(/[,，]/u).map(value => value.trim()).filter(Boolean);
      options.exclude = [...new Set([...paths,path])].join(', ');
    } else options.include = path;
    options.expanded = false;
    this.mode(true);
  }
  mode(content) {
    this.options.content = content;
    this.sync(); this.change(true);
    this.files.search.focus(); this.files.search.select?.();
  }
  cancel() {
    clearTimeout(this.files.searchTimer);
    this.files.searchController?.abort();
    this.files.searchController = undefined;
    this.stop = undefined;
  }
  destroy() {
    clearTimeout(this.hold);
    this.cancel(); this.resize.disconnect();
    document.removeEventListener('keydown',this.shortcut);
    this.clearHighlight();
  }
  change(immediate = false, scope = false) {
    this.files.setFilter(this.files.search.value,immediate,scope);
  }
  clearQuery() {
    this.files.search.value = '';
    this.change();
  }
  keys(event) {
    if (event.isComposing) return;
    const {key} = event, files = this.files;
    if (key === 'Escape') {
      if (!files.search.value && !this.view.query && files.hasAttribute('data-explorer-preview')) return;
      event.preventDefault(); event.stopPropagation();
      if (this.stop && files.searchController) this.stop();
      else if (this.view.query) this.browse(true);
      else this.clearQuery();
      return;
    }
    if (!['Enter','ArrowDown','ArrowUp'].includes(key) || !this.view.query) return;
    event.preventDefault();
    const items = [...files.navigation.querySelectorAll('.search-path,.search-hit')].filter(item => !item.closest('details') || item.closest('details').open);
    const active = files.navigation.querySelector('.search-focus');
    if (key === 'Enter') {
      if (active || (!this.options.content && items.length)) (active || items[0]).click();
      else this.change(true);
      return;
    }
    if (!items.length) return;
    active?.classList.remove('search-focus');
    const next = items[active ? (items.indexOf(active)+(key === 'ArrowDown'?1:-1)+items.length)%items.length : key === 'ArrowDown'?0:items.length-1];
    next.classList.add('search-focus'); next.scrollIntoView?.({block:'nearest'});
  }
  async stream(params,controller,receive) {
    const files = this.files, url = new URL(files.treeApi);
    url.searchParams.set('api','search');
    for (const [key,value] of Object.entries(params)) if (value) url.searchParams.set(key,value);
    const response = await fetch(url,{signal:controller.signal,credentials:'same-origin',cache:'no-store'});
    if (!response.ok) throw new Error((await response.json()).error || '搜索失败');
    if (!response.body?.getReader) {
      const data = await response.json();
      receive({...data,type:'paths'}); receive({type:'done'}); return;
    }
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let buffer = '', finished = false;
    while (!controller.signal.aborted) {
      const {value,done} = await reader.read();
      if (done) break;
      const lines = (buffer+decoder.decode(value,{stream:true})).split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        const event = JSON.parse(line);
        if (event.type === 'done') finished = true;
        receive(event);
      }
    }
    if (!finished && !controller.signal.aborted) throw new Error('搜索连接中断，结果可能不完整');
  }
  async run(mode,background = false) {
    const files = this.files, view = this.view, query = view.query;
    if (!view.activeQuery || files.listMode !== mode || !files.treeApi || !files.isConnected) return;
    if (background && (this.options.content || files.searchController)) return;
    this.cancel();
    const controller = files.searchController = new AbortController();
    const current = () => !controller.signal.aborted && files.isConnected && files.searchController === controller && view === this.view && view.query === query;
    const node = view.filterNode ??= view.node.cloneNode(false);
    if (files.navigation !== node) { files.navigation.replaceWith(node); files.navigation = node; }
    const {element,iconControl} = this.ui;
    const status = element('span','正在搜索…');
    const list = element('div',undefined,'project-results');
    const options = this.options, content = options.content, groups = new Map(), dirty = new Set();
    let hits = 0, truncated = false, timer, finished = false;
    const stop = iconControl('button','searchStop','停止搜索','project-search-stop');
    const fold = iconControl('button','fold','全部折叠');
    fold.hidden = true;
    fold.onclick = () => {
      const expanded = [...groups.values()].some(group => group.node.open);
      for (const group of groups.values()) { group.node.open = !expanded; if (!expanded) group.draw(); }
      fold.replaceChildren(this.ui.icon(expanded?'unfold':'fold'));
      fold.dataset.tooltip = expanded?'全部展开':'全部折叠'; fold.setAttribute('aria-label',fold.dataset.tooltip);
    };
    node.replaceChildren(this.resultBar(mode,status,fold,stop),list);
    const info = () => content ? groups.size+' 个文件，'+hits+' 处匹配' : hits+' 个文件';
    const flush = () => {
      clearTimeout(timer); timer = undefined;
      if (!current()) return;
      for (const group of dirty) group.draw();
      dirty.clear();
      if (!finished) status.textContent = hits ? '搜索中 · '+info() : '正在搜索…';
      fold.hidden = !groups.size;
    };
    const complete = (partial,error) => {
      if (!current()) return;
      flush(); finished = true;
      stop.hidden = true;
      status.textContent = error ? '搜索失败' : partial ? partial+' · '+info() : truncated ? '结果未完整加载，显示前 '+hits+' 项' : hits ? info() : '没有匹配结果';
      status.dataset.tooltip = status.textContent;
      if (error) {
        const failure = element('div'); node.insertBefore(failure,list);
        files.notice(failure,error,() => this.run(mode));
      }
      view.filterQuery = query;
      files.revealFilteredFile();
      files.updateCurrentFile();
    };
    this.stop = stop.onclick = () => { complete('已停止'); this.cancel(); };
    const receive = event => {
      if (!current()) return;
      if (event.type === 'done') { complete(event.partial,event.error); return; }
      if (event.type === 'paths') {
        const entries = (event.entries || []).filter(entry => !entry.directory && !entry.blocked && !entry.ignored);
        this.paths(list,entries,query,mode); hits = entries.length; truncated = event.truncated;
        files.updateCurrentFile();
      }
      if (event.type === 'row') {
        const row = event.row;
        let group = groups.get(row.path);
        if (!group) {
          group = this.group(row.path,groups.size < 3,mode,view);
          groups.set(row.path,group); list.append(group.node);
        }
        group.rows.push(row); group.count += row.ranges.length;
        hits += row.ranges.length; dirty.add(group);
      }
      if (!timer) timer = setTimeout(flush,60);
    };
    files.controllers.add(controller);
    try {
      if (!content && view.preloaded && !view.gitError) {
        const q = query.toLowerCase().replaceAll('\\','/');
        receive({type:'paths',entries:view.preloaded.filter(entry => entry.path.toLowerCase().includes(q))});
        complete();
      } else if (!content && mode === 'changes') {
        const result = await files.requestTree('changes',{query},controller);
        receive({...result,type:'paths'}); complete(undefined,result.gitError);
      } else {
        const params = {query,kind:content ? (mode === 'changes'?'changes':'content'):'paths'};
        if (content) {
          for (const key of ['regex','matchCase','wholeWord']) if (options[key]) params[key] = '1';
          params.include = options.include; params.exclude = options.exclude;
          if (mode === 'changes') params.baseline = files.rangeFor(files.explorerDirectory)?.id;
        }
        if (view.searchRefresh) { params.refresh = '1'; view.searchRefresh = false; }
        await this.stream(params,controller,receive);
      }
      if (current() && files.navigation === node && view.filterScrollTop) node.scrollTop = files.listScrollTop = view.filterScrollTop;
    } catch (error) {
      if (current()) complete(undefined,error.message);
    } finally {
      clearTimeout(timer); files.controllers.delete(controller);
      if (files.searchController === controller) { files.searchController = undefined; this.stop = undefined; }
    }
  }
  paths(list,entries,query,mode) {
    const q = query.toLowerCase().replaceAll('\\','/');
    const rank = entry => {
      const path = entry.path.toLowerCase(), name = path.split('/').pop();
      return name === q || path === q ? 0 : name.startsWith(q) ? 1 : name.includes(q) ? 2 : 3;
    };
    entries.sort((a,b) => rank(a)-rank(b) || a.path.length-b.path.length || a.path.localeCompare(b.path));
    const buttons = entries.map(item => {
      const button = this.files.createFileButton(item,mode);
      button.classList.add('search-path'); delete button.dataset.tooltipOverflow;
      const name = button.querySelector('.tree-file-name');
      name.searchPath = {path:item.path,q};
      button.setAttribute('aria-label',item.path);
      this.bind(button,item.path,mode,undefined,item.originalPath);
      return button;
    });
    list.replaceChildren(...buttons);
    this.fitPaths();
  }
  fitPaths() {
    const labels = this.files.navigation.querySelectorAll('.search-path .tree-file-name');
    const widths = [...labels].map(label => label.clientWidth);
    let i = 0;
    for (const label of labels) {
      const {path,q} = label.searchPath;
      const width = widths[i++], at = path.toLowerCase().lastIndexOf(q);
      if (at < 0) { label.textContent = path; continue; }
      let start = 0, end = path.length;
      if (width && typeof window.getComputedStyle === 'function') {
        const ctx = this.ctx ??= document.createElement('canvas').getContext('2d');
        ctx.font = window.getComputedStyle(label).font || '12px sans-serif';
        const fits = (a,b) => ctx.measureText((a?'…':'')+path.slice(a,b)+(b<path.length?'…':'')).width <= width-2;
        if (!fits(start,end)) {
          start = at; end = at + q.length;
          while (start || end < path.length) {
            const right = end < path.length && fits(start,end+1);
            if (right) end++;
            const left = start && fits(start-1,end);
            if (left) start--;
            if (!left && !right) break;
          }
        }
      }
      const mark = this.ui.element('mark',path.slice(at,at+q.length));
      label.replaceChildren((start?'…':'')+path.slice(start,at),mark,path.slice(at+q.length,end)+(end<path.length?'…':''));
    }
  }
  group(path,open,mode,view) {
    const {element,fileIcon} = this.ui;
    const node = element('details',undefined,'search-group'), title = element('summary'), body = element('div');
    const name = element('span',undefined,'search-group-name'), count = element('span',undefined,'search-group-count');
    name.append(element('bdi',path));
    title.append(fileIcon(path),name,count); title.dataset.tooltip = path;
    node.open = open && !view.filterCollapsed?.has(path);
    node.append(title,body);
    const more = element('button',undefined,'search-more');
    const group = {node,rows:[],count:0,limit:4,rendered:0};
    group.draw = () => {
      count.textContent = String(group.count);
      if (!node.open) return;
      more.remove();
      while (group.rendered < Math.min(group.rows.length,group.limit)) {
        const row = group.rows[group.rendered++];
        const button = element('button',undefined,'search-hit');
        const number = (mode === 'changes'?(row.deletion?'−':'+'):'')+row.line;
        const snippet = element('code');
        if (mode === 'changes') button.classList.add(row.deletion?'search-deleted':'search-added');
        const after = element('span',undefined,'search-hit-suffix');
        let from = 0;
        for (const [a,b] of row.ranges) {
          if (a-row.offset >= row.text.length) break;
          const mark = element('mark',row.text.slice(a-row.offset,b-row.offset));
          mark.dataset.column = String(a);
          const gap = row.text.slice(from,a-row.offset);
          if (from === 0) {
            const prefix = element('span',undefined,'search-hit-prefix');
            // A literal tab splits the bidi run used for left-side truncation.
            const before = element('bdi',(row.offset?'…':'')+gap.replaceAll('\t','  '));
            before.dir = 'ltr';
            prefix.append(before);
            snippet.append(prefix,mark,after);
          } else after.append(gap,mark);
          from = b-row.offset;
        }
        after.append(row.text.slice(from));
        button.append(element('span',number),snippet);
        button.dataset.tooltip = row.text;
        this.bind(button,path,mode,row,row.original);
        body.append(button);
      }
      if (group.rows.length > group.rendered) {
        more.textContent = '查看其他 '+(group.rows.length-group.rendered)+' 行'; body.append(more);
      }
    };
    more.onclick = () => { group.limit += 50; group.draw(); };
    node.addEventListener('toggle',() => {
      if (!node.isConnected) return;
      view.filterCollapsed ??= new Set();
      if (node.open) { group.draw(); view.filterCollapsed.delete(path); } else view.filterCollapsed.add(path);
      this.files.queuePersist();
    });
    return group;
  }
  bind(button,path,mode,row,original) {
    button.onclick = event => {
      const files = this.files;
      if (event.detail > 0 && !window.getSelection()?.isCollapsed && window.getSelection()?.containsNode(button,true)) return;
      const column = Number(event.target.closest('mark')?.dataset.column);
      const range = row?.ranges.find(([at]) => at === column) || row?.ranges[0];
      const match = row && {line:row.line,deletion:row.deletion,column:range[0],end:range[1],text:row.text,offset:row.offset};
      for (const old of files.navigation.querySelectorAll('.search-focus')) old.classList.remove('search-focus');
      button.classList.add('search-focus');
      const temporary = Boolean((event.detail || 0) < 2 && !event.ctrlKey && !event.metaKey);
      const hash = row ? '#'+(row.deletion?'D':'L')+row.line : undefined;
      files.openListFile(path,mode,original,hash,undefined,{temporary,match});
    };
  }
  clearHighlight() { window.CSS?.highlights?.delete('workspace-project-hit'); }
  reveal(tab) {
    this.clearHighlight();
    const match = tab.searchMatch;
    if (!match) return;
    tab.searchMatch = undefined;
    const files = this.files;
    const row = files.content.querySelector('#'+(match.deletion?'D':'L')+match.line+' :is(.line-text,.diff-text)');
    if (!row || !row.textContent.startsWith(match.text.slice(match.column-match.offset,match.end-match.offset),match.column)) {
      files.showSourceStatus('匹配位置已变化或超出预览范围 · 第 '+match.line+' 行 · '+match.text);
      return;
    }
    tab.preview?.comparison?.reveal?.(row.parentElement);
    if (!window.CSS?.highlights || typeof Highlight !== 'function') return;
    const range = this.ui.textRange(row,match.column,match.end);
    if (!range) return;
    CSS.highlights.set('workspace-project-hit',new Highlight(range));
    files.fileFind.revealMatch(row,range);
    files.fileFind.pulseMatch(range);
  }
}
