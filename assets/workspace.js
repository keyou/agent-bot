(() => {
  const apiBase = document.body.dataset.workspaceUrl;
  const project = document.body.dataset.project;
  const root = document.body.dataset.root;
  const projectPath = value => /^[a-z]:/iu.test(root) || root.startsWith(String.fromCharCode(92)) ? value?.replaceAll('\\','/').toLowerCase() : value;
  const choice = (value, values, fallback) => {
    if (value === undefined || value === null) return fallback;
    if (!values.includes(value)) throw new Error('页面状态中的选项无效。'); return value;
  };
  const offset = value => {
    if (value === undefined) return 0;
    if (!Number.isFinite(value) || value < 0) throw new Error('页面状态中的位置无效。'); return value;
  };
  const relativePath = (value, empty = false) => {
    if (typeof value !== 'string' || (!empty && !value) || value.includes('\0') || /^[\\/]|^[a-z]:/iu.test(value) || value.split(/[\\/]/u).includes('..')) throw new Error('页面状态中的路径无效。'); return value;
  };
  const tabKinds = ['file','diff','new','web','terminal'];
  const webAddress = value => {
    const url = new URL(value);
    if (!['http:','https:'].includes(url.protocol) || url.username || url.password || url.origin === window.location.origin || value.length > 4096) throw new Error('仅支持不含账号密码的外部 HTTP / HTTPS 网址。');
    return url.toString();
  };
  const addressTarget = (value, kind) => {
    if (/^https?:/iu.test(value)) return webAddress(value);
    if (/^file:|^[a-z]:[\\/]|^[./\\]/iu.test(value) && !value.startsWith('//')) return;
    const authority = value.replace(/^\/\//u,'').split(/[/?#]/u)[0];
    const host = authority.replace(/:[0-9]+$/u,'');
    const local = /^localhost$|[.]localhost$|^\[[a-f0-9:]+\]$|^[0-9]+(?:[.][0-9]+){3}$/iu.test(host);
    const file = /[.](?:md|mdx|markdown|mdown|mkdn?|txt|json|jsonc|json5|ya?ml|toml|ini|conf|config|lock|mod|sum|ts|tsx|mts|cts|js|jsx|mjs|cjs|css|scss|less|html?|svg|xml|py|pyi|pyw|go|rs|java|kt|c|cc|cpp|cxx|c[+][+]|ixx|cppm|h|hh|hpp|hxx|h[+][+]|inc|inl|cs|sh|ps1|bat|vue|svelte|sql|png|jpe?g|gif|webp|pdf|csv|log)$/iu.test(host);
    if (kind !== 'web' && !value.startsWith('//') && !local && (!/^[^\s@:.]+(?:[.][^\s@:.]+)+$/u.test(host) || file)) return;
    return webAddress((local?'http://':'https://')+value.replace(/^\/\//u,''));
  };
  const tabPath = (value, kind) => {
    if (kind === 'web') return webAddress(value);
    if (kind === 'new' || kind === 'terminal') { if (typeof value !== 'string' || !/^[a-f0-9]{16}$/u.test(value)) throw new Error('标签标识无效。'); return value; }
    return relativePath(value);
  };
  const instanceId = () => Array.from(crypto.getRandomValues(new Uint8Array(8)),n => n.toString(16).padStart(2,'0')).join('');
  const tabId = value => { if (typeof value !== 'string' || !/^[a-f0-9]{16}$/u.test(value)) throw new Error('标签标识无效。'); return value; };
  const readTreeState = input => {
    const trees = {};
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('本地目录状态无效。');
    for (const mode of ['files','changes']) {
      const value = input[mode]; if (value === undefined) continue;
      if (!value || !Array.isArray(value.expanded ?? []) || !Array.isArray(value.pages ?? []) || !Array.isArray(value.filterCollapsed ?? [])) throw new Error('本地目录状态无效。');
      const pages = (value.pages ?? []).map(item => {
        if (!Array.isArray(item) || item.length !== 2 || !Number.isSafeInteger(item[1]) || item[1] < 1) throw new Error('本地目录页数无效。'); return [relativePath(item[0],true),item[1]];
      });
      if (value.query !== undefined && (typeof value.query !== 'string' || value.query.length > 160)) throw new Error('本地过滤状态无效。');
      trees[mode] = {expanded:(value.expanded || []).map(item => relativePath(item)),pages,scrollTop:offset(value.scrollTop),query:value.query || '',filterScrollTop:offset(value.filterScrollTop),filterCollapsed:(value.filterCollapsed || []).map(item => relativePath(item))};
    }
    return trees;
  };
  const readUrlState = (href = window.location.href, resolveId) => {
    const url = new URL(href), params = url.searchParams;
    const entry = params.get('entry'), kind = choice(params.get('kind'),tabKinds,'file'), mode = choice(params.get('mode'),['all','staged','unstaged'],'all');
    const route = {pane:choice(params.get('pane'),['tasks','chat','files'],'files'),listMode:choice(params.get('list'),['files','changes'],'files'),view:choice(params.get('view'),['list','content'],entry?'content':'list'),tab:entry?{id:params.has('tab')?tabId(params.get('tab')):undefined,path:tabPath(entry,kind),kind,mode,original:params.has('original')?relativePath(params.get('original')):undefined}:null};
    let extra = {v:1}; const encoded = url.hash.startsWith('#workspace=');
    if (encoded) {
      extra = JSON.parse(decodeURIComponent(url.hash.slice(11)));
      if (!extra || typeof extra !== 'object' || Array.isArray(extra) || extra.v !== 1) throw new Error('链接中的页面状态格式无效。');
    }
    const tabs = [];
    if (extra.tabs !== undefined) {
      if (!Array.isArray(extra.tabs)) throw new Error('链接中的文件标签无效。');
      for (const value of extra.tabs) {
        if (!value || typeof value !== 'object') throw new Error('链接中的文件标签无效。');
        const kind = choice(value.kind,tabKinds,'file');
        const path = tabPath(value.path,kind);
        const tab = {id:value.id===undefined?resolveId?.(kind,path) || instanceId():tabId(value.id),path,kind,mode:choice(value.mode,['all','staged','unstaged'],'all'),original:value.original===undefined?undefined:relativePath(value.original),scrollTop:offset(value.scrollTop),scrollLeft:offset(value.scrollLeft),hash:undefined,requestedHash:undefined};
        for (const key of ['hash','requestedHash']) if (value[key] !== undefined) { if (typeof value[key] !== 'string' || !value[key].startsWith('#')) throw new Error('链接中的文件锚点无效。'); tab[key] = value[key]; }
        tabs.push(tab);
      }
    }
    if (route.tab) {
      let active = tabs.find(tab => route.tab.id?tab.id===route.tab.id:tab.path === route.tab.path && tab.kind === route.tab.kind);
      if (!active) { active = {...route.tab,id:route.tab.id || resolveId?.(kind,route.tab.path) || instanceId(),scrollTop:0,scrollLeft:0}; tabs.push(active); }
      Object.assign(active,{path:route.tab.path,kind:route.tab.kind,mode:route.tab.mode,original:route.tab.original}); route.tab.id = active.id;
      if (!encoded && url.hash) active.hash = active.requestedHash = url.hash;
      route.tab.hash = active.hash;
    }
    const trees = {};
    for (const list of ['files','changes']) {
      const query = extra.trees?.[list]?.query;
      if (query !== undefined && (typeof query !== 'string' || query.length > 160)) throw new Error('文件过滤条件无效。');
      trees[list] = {query:query || ''};
    }
    const scroll = {};
    for (const name of ['tasks','chat','composer','tabs']) if (extra.scroll?.[name] !== undefined) {
      const value = extra.scroll[name]; if (!Array.isArray(value) || value.length !== 2) throw new Error('链接中的滚动状态无效。'); scroll[name] = value.map(offset);
    }
    const layout = {};
    for (const key of ['sidebar','chat','explorer']) if (extra.layout?.[key] !== undefined) { const value = offset(extra.layout[key]); if (value > 4000) throw new Error('面板宽度无效。'); layout[key] = value; }
    for (const key of ['sidebarCollapsed','filesCollapsed','explorerCollapsed']) if (extra.layout?.[key] !== undefined) { if (typeof extra.layout[key] !== 'boolean') throw new Error('面板折叠状态无效。'); layout[key] = extra.layout[key]; }
    const recentTabs = extra.recentTabs ?? [], keys = new Map(tabs.flatMap(tab => [[tab.id,tab.id],[tab.kind+':'+tab.path,tab.id]]));
    if (new Set(tabs.map(tab => tab.id)).size !== tabs.length) throw new Error('链接中的标签标识重复。');
    if (!Array.isArray(recentTabs) || recentTabs.some(key => typeof key !== 'string' || !keys.has(key))) throw new Error('链接中的标签浏览顺序无效。');
    return {route,tabs,trees,scroll,layout,recentTabs:[...new Set(recentTabs.map(key => keys.get(key)))]};
  };
  const element = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const icons = {
    tasks: '<path d="m3 6 2 2 4-4M12 6h9M3 13h3M12 13h9M3 20h3M12 20h9"/>',
    chat: '<path d="M21 11a8 8 0 0 1-8 8H8l-5 3V11a8 8 0 0 1 8-8h2a8 8 0 0 1 8 8Z"/>',
    folder: '<path d="M3 7V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
    tree: '<rect x="3" y="2" width="6" height="5" rx="1"/><path d="M6 7v13h6M6 12h6"/><rect x="12" y="9" width="9" height="6" rx="1"/><rect x="12" y="17" width="9" height="6" rx="1"/>',
    file: '<path d="M14 2H5a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V9Z M14 2v7h7M8 13h8M8 17h8"/>',
    openFile: '<path d="M9 11v9a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1V9l-6-6h-2M16 3v6h6"/><path d="M3 10V6a2 2 0 0 1 2-2h7m-3-3 3 3-3 3"/>',
    diff: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M7 8h6M10 5v6M11 16h6"/>',
    refresh: '<path d="M20 7a8 8 0 1 0 1 9M20 2v5h-5"/>',
    back: '<path d="m14 5-7 7 7 7"/>',
    forward: '<path d="m10 5 7 7-7 7"/>',
    up: '<path d="M12 20V4m-6 6 6-6 6 6"/>',
    down: '<path d="M12 4v16m-6-6 6 6 6-6"/>',
    close: '<path d="m6 6 12 12M6 18 18 6"/>',
    download: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>',
    send: '<path d="m22 2-7 20-4-9-9-4Z M22 2 11 13"/>',
    lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V6a4 4 0 0 1 8 0v4M12 14v3"/>',
    branch: '<circle cx="6" cy="4" r="2"/><circle cx="6" cy="20" r="2"/><circle cx="18" cy="6" r="2"/><path d="M6 6v12M18 8a10 10 0 0 1-12 9"/>',
    plus: '<path d="M12 4v16M4 12h16"/>',
    sidebar: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/>',
    explorer: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M15 3v18"/>',
    web: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a17 17 0 0 1 0 18 17 17 0 0 1 0-18Z"/>',
    terminal: '<rect x="2" y="3" width="20" height="18" rx="2"/><path d="m6 8 4 4-4 4M13 16h5"/>',
    external: '<path d="M14 3h7v7M21 3 10 14M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5"/>',
    locate: '<circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>',
    'file-code': '<path d="m8 6-6 6 6 6m8-12 6 6-6 6m-3-15-2 18"/>',
    'file-typescript': '<path d="M2 6h9M6.5 6v12m15-11c-1-2-8-2-8 1.5 0 4 8 1.5 8 5.5 0 3.5-7 3.5-8 1.5"/>',
    'file-javascript': '<path d="M10 6v9a3 3 0 0 1-6 0m17-8c-1-2-8-2-8 1.5 0 4 8 1.5 8 5.5 0 3.5-7 3.5-8 1.5"/>',
    'file-python': '<path fill="currentColor" stroke="none" fill-rule="evenodd" d="M12 2c-4 0-5 1-5 3v3h5v1H5c-3 0-4 2-4 5s1 5 4 5h1v-3c0-3 2-4 5-4h4c2 0 3-1 3-3V5c0-2-2-3-6-3ZM9 4a1 1 0 1 1 0 2 1 1 0 0 1 0-2Z"/><path fill="currentColor" stroke="none" fill-rule="evenodd" opacity=".75" transform="rotate(180 12 12)" d="M12 2c-4 0-5 1-5 3v3h5v1H5c-3 0-4 2-4 5s1 5 4 5h1v-3c0-3 2-4 5-4h4c2 0 3-1 3-3V5c0-2-2-3-6-3ZM9 4a1 1 0 1 1 0 2 1 1 0 0 1 0-2Z"/>',
    'file-cpp': '<path d="M11 6a6 6 0 1 0 0 12m4-10v5m-2.5-2.5h5m3-2.5v5m-2.5-2.5h5"/>',
    'file-cpp-header': '<path d="M11 6a6 6 0 1 0 0 12m4-12v12m7-12v12m-7-6h7"/>',
    'file-go': '<text x="12" y="16" text-anchor="middle" fill="currentColor" stroke="none" font-size="13" font-weight="700">Go</text>',
    'file-rust': '<circle cx="12" cy="12" r="9"/><text x="12" y="17" text-anchor="middle" fill="currentColor" stroke="none" font-size="13" font-weight="700">R</text>',
    'file-markdown': '<path d="M3 18V6l4.5 7L12 6v12m7-12v12m-3-3 3 3 3-3"/>',
    'file-json': '<path d="M8 4H7a2 2 0 0 0-2 2v3a3 3 0 0 1-2 3 3 3 0 0 1 2 3v3a2 2 0 0 0 2 2h1m8-16h1a2 2 0 0 1 2 2v3a3 3 0 0 0 2 3 3 3 0 0 0-2 3v3a2 2 0 0 1-2 2h-1"/>',
    'file-style': '<path d="m3 8 3 11h12l3-11M6 13h12M8 4h8"/><path d="M9 8v11m6-11v11"/>',
    'file-html': '<path d="m8 6-6 6 6 6m8-12 6 6-6 6"/><path d="m14 3-4 18"/>',
    'file-image': '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8" cy="8" r="2"/><path d="m3 17 5-5 4 4 4-6 5 7"/>',
    'file-pdf': '<path d="M14 2H5v20h14V7l-5-5v5h5"/><text x="12" y="17" text-anchor="middle" fill="currentColor" stroke="none" font-size="7" font-weight="700">PDF</text>',
    'file-archive': '<path d="M14 2H5v20h14V7l-5-5v5h5M10 3v10m-2-8h4m-4 4h4"/><rect x="8" y="14" width="4" height="4" rx="1"/>',
    'file-shell': '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m6 8 4 4-4 4m7 0h5"/>',
    'file-database': '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14c0 4 18 4 18 0V5M3 12c0 4 18 4 18 0"/>',
    'file-config': '<path d="M4 5h16M4 12h16M4 19h16"/><rect x="7" y="3" width="4" height="4" rx="1"/><rect x="14" y="10" width="4" height="4" rx="1"/><rect x="6" y="17" width="4" height="4" rx="1"/>',
    'file-git': '<path d="m12 2 10 10-10 10L2 12 12 2m-4 6 8 8M8 8v8"/><circle cx="8" cy="8" r="1"/><circle cx="8" cy="16" r="1"/><circle cx="16" cy="16" r="1"/>',
    'file-package': '<path d="m12 2 10 5v10l-10 5-10-5V7l10-5m-10 5 10 5 10-5M12 12v10M7 4l10 5v4"/>',
    'file-docker': '<path d="M2 12h18c0 6-6 8-11 8-4 0-7-3-7-8m18 0 2-3m-2 3 2 2"/><path d="M5 8h4v4H5zm4 0h4v4H9zm4 0h4v4h-4zm-4-4h4v4H9z"/>',
  };
  const icon = name => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('viewBox','0 0 24 24'); svg.setAttribute('fill','none'); svg.setAttribute('stroke','currentColor');
    svg.setAttribute('stroke-width','1.7'); svg.setAttribute('stroke-linecap','round'); svg.setAttribute('stroke-linejoin','round');
    svg.setAttribute('aria-hidden','true'); svg.setAttribute('focusable','false'); svg.setAttribute('class','workspace-icon');
    svg.innerHTML = icons[name]; return svg;
  };
  const iconControl = (tag, name, label, className = '') => {
    const node = element(tag,undefined,'icon-control '+className); node.append(icon(name));
    node.title = label; node.setAttribute('aria-label',label); return node;
  };
  const fileIcon = path => {
    const name = path.replaceAll('\\','/').split('/').pop().toLowerCase(), extension = name.split('.').pop();
    const names = {dockerfile:'docker','docker-compose.yml':'docker','compose.yaml':'docker','.gitignore':'git','.gitattributes':'git','.gitmodules':'git','package.json':'package','package-lock.json':'package','npm-shrinkwrap.json':'package','yarn.lock':'package','pnpm-lock.yaml':'package','cargo.toml':'package','go.mod':'package',makefile:'shell'};
    const extensions = {ts:'typescript',tsx:'typescript',mts:'typescript',cts:'typescript',js:'javascript',jsx:'javascript',mjs:'javascript',cjs:'javascript',py:'python',pyi:'python',pyw:'python',go:'go',rs:'rust',md:'markdown',markdown:'markdown',mdx:'markdown',mdown:'markdown',mkd:'markdown',mkdn:'markdown',json:'json',jsonc:'json',json5:'json',css:'style',scss:'style',sass:'style',less:'style',html:'html',htm:'html',vue:'html',svelte:'html',svg:'image',png:'image',jpg:'image',jpeg:'image',gif:'image',webp:'image',ico:'image',bmp:'image',pdf:'pdf',zip:'archive',tar:'archive',gz:'archive','7z':'archive',rar:'archive',sh:'shell',bash:'shell',zsh:'shell',ps1:'shell',bat:'shell',cmd:'shell',sql:'database',csv:'database',db:'database',sqlite:'database',yaml:'config',yml:'config',toml:'config',ini:'config',conf:'config',env:'config',xml:'config',c:'cpp',cc:'cpp',cpp:'cpp',cxx:'cpp','c++':'cpp',ixx:'cpp',cppm:'cpp',h:'cpp-header',hh:'cpp-header',hpp:'cpp-header',hxx:'cpp-header','h++':'cpp-header',inl:'cpp-header',inc:'cpp-header',cs:'code',java:'code',kt:'code',swift:'code',rb:'code',php:'code'};
    const type = Object.hasOwn(names,name)?names[name]:Object.hasOwn(extensions,extension)?extensions[extension]:'file', svg = icon(type === 'file'?'file':'file-'+type);
    svg.classList.add('file-icon'); svg.dataset.type = type; return svg;
  };
  const gitStatus = item => {
    const index = item.index || ' ', worktree = item.worktree || ' '; if (index === ' ' && worktree === ' ') return;
    const names = {M:'修改',A:'新增',D:'删除',R:'重命名',C:'复制',T:'类型变化'};
    const labels = item.conflict ? ['冲突'] : item.untracked ? ['未跟踪'] : [index !== ' ' ? '已暂存 · '+(names[index] || index) : '',worktree !== ' ' ? '未暂存 · '+(names[worktree] || worktree) : ''].filter(Boolean);
    const status = element('span',item.conflict?'!':item.untracked?'U':index === 'D' || worktree === 'D'?'D':index !== ' '?index:worktree,'change-status');
    status.title = labels.join(' / '); status.setAttribute('aria-hidden','true'); status.dataset.kind = item.conflict?'conflict':item.untracked?'untracked':index === 'D' || worktree === 'D'?'deleted':'changed'; return status;
  };
  const directoryGitStatus = (summary,item) => {
    if (item.ignored) { summary.classList.add('is-git-ignored'); summary.setAttribute('aria-label',item.name+'，Git 已忽略'); }
    if (!item.changes) return;
    const dot = element('span',undefined,'directory-git-status'); dot.title = '目录内有 Git 变更'; dot.setAttribute('aria-hidden','true'); summary.append(dot); summary.setAttribute('aria-label',item.name+'，目录内有 Git 变更');
  };
  class WorkspaceScrollbars {
    constructor(host) {
      this.host = host; this.hovered = new Set(); this.recent = new Map(); this.entries = new Map();
      this.layer = element('div',undefined,'workspace-scrollbars'); this.layer.setAttribute('aria-hidden','true'); host.append(this.layer);
      host.addEventListener('pointerover',this.pointer); host.addEventListener('pointerout',this.pointer);
      host.addEventListener('scroll',this.scrolled,true); host.addEventListener('load',this.queue,true); window.addEventListener('resize',this.queue);
      this.observer = new window.MutationObserver(records => { if (records.some(record => !this.layer.contains(record.target))) this.queue(); });
      this.observer.observe(host,{subtree:true,childList:true,attributes:true,attributeFilter:['class','hidden','open','style','data-pane','data-view','data-file-tab','data-special-tab']});
    }
    pointer = event => {
      if (event.pointerType === 'touch') return;
      this.hovered.clear();
      let node = event.type === 'pointerout' ? event.relatedTarget : event.target;
      while (node?.nodeType === 1 && this.host.contains(node)) { this.hovered.add(node); node = node.parentElement; }
      this.queue();
    };
    scrolled = event => {
      if (this.axes(event.target)) this.recent.set(event.target,Date.now()+900);
      this.queue();
    };
    queue = () => {
      if (!this.host.isConnected || this.frame !== undefined) return;
      this.frame = window.requestAnimationFrame(() => { this.frame = undefined; this.render(); });
    };
    axes(node) {
      if (!this.host.contains(node) || !(node.clientWidth > 0 && node.clientHeight > 0)) return;
      const x = node.scrollWidth > node.clientWidth+1, y = node.scrollHeight > node.clientHeight+1; if (!x && !y) return;
      const style = window.getComputedStyle(node), horizontal = x && ['auto','scroll'].includes(style.overflowX), vertical = y && ['auto','scroll'].includes(style.overflowY);
      if (horizontal || vertical) return {horizontal,vertical};
    }
    bounds(node) {
      const rect = node.getBoundingClientRect(), left = rect.left+node.clientLeft, top = rect.top+node.clientTop;
      const port = {left,top,right:left+node.clientWidth,bottom:top+node.clientHeight};
      const clip = {left:Math.max(left,0),top:Math.max(top,0),right:Math.min(port.right,window.innerWidth),bottom:Math.min(port.bottom,window.innerHeight)};
      for (let parent = node.parentElement; parent; parent = parent.parentElement) {
        const style = window.getComputedStyle(parent); if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
        const box = parent.getBoundingClientRect();
        if (style.overflowX !== 'visible') { clip.left = Math.max(clip.left,box.left+parent.clientLeft); clip.right = Math.min(clip.right,box.left+parent.clientLeft+parent.clientWidth); }
        if (style.overflowY !== 'visible') { clip.top = Math.max(clip.top,box.top+parent.clientTop); clip.bottom = Math.min(clip.bottom,box.top+parent.clientTop+parent.clientHeight); }
      }
      if (clip.right > clip.left && clip.bottom > clip.top) return {port,clip};
    }
    render() {
      const now = Date.now(); clearTimeout(this.timer);
      for (const [node,until] of this.recent) if (until <= now || !this.host.contains(node)) this.recent.delete(node);
      for (const node of this.hovered) if (!this.host.contains(node)) this.hovered.delete(node);
      const visible = new Set();
      for (const node of new Set([...this.hovered,...this.recent.keys()])) {
        const axes = this.axes(node), bounds = axes && this.bounds(node); if (!bounds) continue;
        const {port,clip} = bounds; let entry = this.entries.get(node);
        if (!entry) {
          const box = element('div',undefined,'workspace-scrollbar'), x = element('span',undefined,'scrollbar-x'), y = element('span',undefined,'scrollbar-y');
          box.dataset.region = node.classList.contains('file-tabs') ? 'tabs' : node.classList.contains('content-body') ? 'content' : node.classList.contains('file-navigation') ? 'tree' : 'other';
          box.append(x,y); this.layer.append(box); entry = {box,x,y}; this.entries.set(node,entry);
        }
        visible.add(node);
        Object.assign(entry.box.style,{left:clip.left+'px',top:clip.top+'px',width:clip.right-clip.left+'px',height:clip.bottom-clip.top+'px'});
        entry.x.hidden = !axes.horizontal; entry.y.hidden = !axes.vertical;
        if (axes.horizontal) {
          const length = Math.min(node.clientWidth-4,Math.max(24,node.clientWidth*node.clientWidth/node.scrollWidth));
          const ratio = Math.max(0,Math.min(1,node.scrollLeft/(node.scrollWidth-node.clientWidth)));
          const top = node.classList.contains('file-tabs') ? port.top+1 : port.bottom-5;
          Object.assign(entry.x.style,{left:port.left-clip.left+2+ratio*(node.clientWidth-length-4)+'px',top:top-clip.top+'px',width:length+'px'});
        }
        if (axes.vertical) {
          const length = Math.min(node.clientHeight-4,Math.max(24,node.clientHeight*node.clientHeight/node.scrollHeight));
          const ratio = Math.max(0,Math.min(1,node.scrollTop/(node.scrollHeight-node.clientHeight)));
          Object.assign(entry.y.style,{left:port.right-clip.left-5+'px',top:port.top-clip.top+2+ratio*(node.clientHeight-length-4)+'px',height:length+'px'});
        }
      }
      for (const [node,entry] of this.entries) if (!visible.has(node)) { entry.box.remove(); this.entries.delete(node); }
      if (this.recent.size) this.timer = setTimeout(this.queue,Math.max(1,Math.min(...this.recent.values())-Date.now()));
    }
    disconnect() {
      this.observer.disconnect(); clearTimeout(this.timer); if (this.frame !== undefined) window.cancelAnimationFrame(this.frame);
      this.host.removeEventListener('pointerover',this.pointer); this.host.removeEventListener('pointerout',this.pointer);
      this.host.removeEventListener('scroll',this.scrolled,true); this.host.removeEventListener('load',this.queue,true); window.removeEventListener('resize',this.queue);
      this.hovered.clear(); this.recent.clear(); this.entries.clear();
    }
  }
  class WorkspaceTaskList extends HTMLElement {
    connectedCallback() {
      this.replaceChildren(element('h2','项目任务','pane-heading'),element('div',project,'workspace-project'),element('div','任务列表将在后续接入。当前页面只浏览这个项目，不创建或切换任务。','workspace-placeholder'));
    }
  }
  class WorkspaceChat extends HTMLElement {
    connectedCallback() {
      const body = element('div',undefined,'chat-body');
      body.append(element('div','Agent 聊天将在后续接入，不会启动 Agent。文件浏览保持只读，终端须单独点击并认证。','workspace-placeholder'));
      const composer = element('div',undefined,'chat-composer'), input = element('textarea'), send = iconControl('button','send','发送（聊天尚未接入）');
      input.disabled = send.disabled = true;
      input.placeholder = '聊天能力尚未接入'; input.setAttribute('aria-label','聊天输入（尚未接入）');
      composer.append(input,send);
      this.replaceChildren(element('h2','聊天','pane-heading'),body,composer);
    }
  }
  class WorkspaceFiles extends HTMLElement {
    connectedCallback() {
      this.controllers = new Set(); this.tabs = new Map(); this.views = new Map(); this.activeKey = undefined; this.recentTabs = [];
      this.renderedKey = undefined;
      this.dataset.view = 'list'; this.listScrollTop = 0;
      this.generation = 0; this.navigationGeneration = 0; this.navigationSequence = 0; this.listMode = 'files';
      this.innerHTML = '<div class="file-tabs" role="tablist" aria-label="已打开文件"></div><div class="content-toolbar" hidden></div><div class="file-layout"><section class="file-main"><div class="content-body" role="region" aria-label="文件内容" tabindex="0"><div class="content-empty">从右侧文件树选择文件，或在改动列表中查看 Git 变更。</div></div></section><aside class="file-explorer" aria-label="文件浏览"><div class="file-toolbar"><div class="file-list-switch" role="group" aria-label="文件浏览方式"><button data-list="files" aria-pressed="true">文件</button><button data-list="changes" aria-pressed="false">未提交</button></div><button class="refresh" title="刷新列表和当前文件">刷新</button></div><nav class="file-navigation" aria-label="项目文件"></nav></aside></div>';
      this.navigation = this.querySelector('.file-navigation'); this.tabBar = this.querySelector('.file-tabs');
      const strip = element('div',undefined,'file-tab-strip'); this.tabBar.before(strip); strip.append(this.tabBar);
      const actions = element('div',undefined,'tab-actions'), add = iconControl('button','plus','新标签','new-tab');
      add.onclick = () => this.openNew(); actions.append(add); strip.append(actions);
      this.explorerToggle = iconControl('button','explorer','折叠文件列表','toggle-explorer');
      this.explorerToggle.onclick = () => { this.saveScroll(); this.closest('agentbot-workspace').togglePanel('explorer'); this.restoreScroll(); };
      const mobileAdd = iconControl('button','plus','新标签','mobile-new-tab'); mobileAdd.onclick = () => this.openNew(); this.querySelector('.file-toolbar').append(mobileAdd);
      this.frameLayer = element('div',undefined,'workspace-frame-layer'); this.frameLayer.hidden = true; this.querySelector('.file-main').append(this.frameLayer);
      this.querySelector('.file-explorer').before(this.closest('agentbot-workspace').separator('explorer','调整文件列表宽度'));
      const searchBox = element('div',undefined,'file-search'), search = element('input'); search.type = 'search'; search.placeholder = '过滤文件 / 路径'; search.maxLength = 160; search.setAttribute('aria-label','过滤文件');
      searchBox.append(search); this.querySelector('.file-toolbar').after(searchBox); this.search = search;
      search.addEventListener('input',() => this.setFilter(search.value));
      this.tabBar.addEventListener('wheel',event => {
        if (event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
        const left = this.tabBar.scrollLeft, scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.tabBar.clientWidth : 1;
        this.scrollTabs(left+event.deltaY*scale);
        if (this.tabBar.scrollLeft !== left) event.preventDefault();
      },{passive:false});
      this.tabBar.addEventListener('scroll',() => this.rememberTabsScroll());
      this.tabResize = new ResizeObserver(() => this.resizeTabs()); this.tabResize.observe(this.tabBar);
      this.toolbar = this.querySelector('.content-toolbar'); this.content = this.querySelector('.content-body');
      this.navigationBack = iconControl('button','back','后退','navigation-back mobile-back'); this.navigationBack.onclick = () => this.closest('agentbot-workspace').goBack();
      this.navigationForward = iconControl('button','forward','前进','navigation-forward'); this.navigationForward.onclick = () => this.closest('agentbot-workspace').traverseHistory(1);
      this.content.addEventListener('scroll',() => this.updateDiffNavigation());
      this.diffResize = () => this.updateDiffNavigation(); window.addEventListener('resize',this.diffResize);
      this.content.onclick = event => {
        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        const link = event.target.closest('a'); if (!link) return;
        if (link.dataset.workspaceEntry !== undefined) { event.preventDefault(); this.openFile(link.dataset.workspaceEntry,'file',undefined,new URL(link.href).hash); }
        else if (link.getAttribute('href')?.startsWith('#')) {
          event.preventDefault(); this.navigate(() => { const tab = this.tabs.get(this.activeKey); tab.hash = tab.requestedHash = link.getAttribute('href'); this.restoreHash(tab); });
        }
      };
      this.navigationViews = new Map([['files',{node:this.navigation,scrollTop:0,pending:0,ready:false,expanded:new Set(),pages:new Map(),restorePages:new Map(),observers:new Set()}]]);
      const filesButton = this.querySelector('[data-list=files]'), changesButton = this.querySelector('[data-list=changes]');
      filesButton.replaceChildren(icon('tree')); filesButton.classList.add('icon-control'); filesButton.title = '项目文件'; filesButton.setAttribute('aria-label','项目文件');
      const count = element('span',undefined,'count-badge'); count.hidden = true; count.setAttribute('aria-hidden','true');
      changesButton.replaceChildren(icon('diff'),count); changesButton.classList.add('icon-control'); changesButton.title = '未提交改动'; changesButton.setAttribute('aria-label','未提交改动');
      const refresh = this.querySelector('.refresh'); refresh.replaceChildren(icon('refresh')); refresh.classList.add('icon-control'); refresh.setAttribute('aria-label',refresh.title);
      this.locateButton = iconControl('button','locate','在列表中定位当前文件','locate-current-file'); refresh.before(this.locateButton); this.locateButton.onclick = () => this.revealCurrentFile();
      this.revealMessage = element('div',undefined,'reveal-message'); this.revealMessage.hidden = true; this.revealMessage.setAttribute('role','status'); this.navigation.before(this.revealMessage);
      for (const button of this.querySelectorAll('[data-list]')) {
        button.onclick = () => this.selectList(button.dataset.list);
      }
      this.querySelector('.refresh').onclick = () => {
        this.saveScroll(); this.loadNavigation(this.listMode,true); const tab = this.tabs.get(this.activeKey); if (tab) this.loadTab(tab,true);
      };
      this.renderTabs(); this.loadNavigation(); this.updateChangesCount();
    }
    disconnectedCallback() {
      window.removeEventListener('resize',this.diffResize);
      this.tabResize.disconnect();
      for (const controller of this.controllers) controller.abort();
      this.controllers.clear();
      for (const view of this.navigationViews.values()) for (const observer of view.observers) observer.disconnect();
      this.tabs.clear(); this.views.clear();
      clearTimeout(this.searchTimer); this.searchController?.abort();
    }
    navigate(action, replace = false) { this.closest('agentbot-workspace').navigate(action,replace); }
    queuePersist() { this.closest('agentbot-workspace').queuePersist(); }
    navigationView(mode) {
      let view = this.navigationViews.get(mode);
      if (!view) { view = {node:this.navigation.cloneNode(false),scrollTop:0,pending:0,ready:false,expanded:new Set(),pages:new Map(),restorePages:new Map(),observers:new Set()}; this.navigationViews.set(mode,view); }
      return view;
    }
    restoreTrees(trees) {
      for (const mode of ['files','changes']) {
        const saved = trees[mode], view = this.navigationViews.get(mode) || (saved ? this.navigationView(mode) : undefined); if (!view) continue;
        const expanded = new Set(saved?.expanded || []);
        const changed = [...view.expanded].some(path => !expanded.has(path)) || [...expanded].some(path => !view.expanded.has(path));
        const pages = new Map(saved?.pages || []), needsPages = [...pages].some(([entry,count]) => count > (view.pages.get(entry) || 0));
        view.expanded = expanded; view.restorePages = pages; view.scrollTop = saved?.scrollTop || 0;
        view.filterScrollTop = saved?.filterScrollTop || 0; view.filterCollapsed = new Set(saved?.filterCollapsed || []);
        for (const details of view.node.querySelectorAll('details[data-directory]')) details.open = expanded.has(details.dataset.directory);
        for (const details of view.filterNode?.querySelectorAll('details[data-filter-directory]') || []) details.open = !view.filterCollapsed.has(details.dataset.filterDirectory);
        if (view.ready && (changed || needsPages)) this.loadNavigation(mode);
        if ((view.query || '') !== (saved?.query || '')) { view.query = saved?.query || ''; if (view.query && !view.filterNode) view.filterNode = view.node.cloneNode(false); }
      }
    }
    selectList(mode) {
      this.navigate(() => {
        if (mode === this.listMode) {
          const view = this.navigationView(mode), node = view.query?view.filterNode:view.node;
          if (this.navigation !== node) { this.navigation.replaceWith(node); this.navigation = node; }
          this.search.value = view.query || ''; if (view.query && view.filterQuery !== view.query) this.filterNavigation(mode); return;
        }
        this.saveScroll(); const previous = this.navigationViews.get(this.listMode);
        previous.scrollTop = this.listScrollTop;
        const view = this.navigationView(mode);
        const node = view.query ? view.filterNode : view.node;
        this.navigation.replaceWith(node); this.navigation = node; this.listMode = mode; this.search.value = view.query || '';
        if (view.query && view.filterQuery !== view.query) this.filterNavigation(mode);
        this.navigationGeneration = view.generation; this.listScrollTop = view.query ? view.filterScrollTop || 0 : view.scrollTop; this.dataset.view = 'list';
        for (const button of this.querySelectorAll('[data-list]')) button.setAttribute('aria-pressed',String(button.dataset.list === mode));
        if (!view.ready && !view.pending) this.loadNavigation(); this.restoreScroll(); this.syncFrames();
        this.updateCurrentFile();
      });
    }
    async request(api, params = {}, controller = new AbortController()) {
      const url = new URL(apiBase); url.searchParams.set('api',api);
      for (const [key,value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(key,String(value));
      this.controllers.add(controller);
      const timer = setTimeout(() => controller.abort(),15000);
      try {
        const response = await fetch(url,{signal:controller.signal,credentials:'omit',cache:'no-store'});
        let data;
        try { data = await response.json(); }
        catch { throw new Error('服务器返回无效 JSON（HTTP '+response.status+'）'); }
        if (!response.ok) throw new Error(data.error || '读取失败（HTTP '+response.status+'）');
        return data;
      } catch (error) {
        if (error.name === 'AbortError') throw new Error('读取超时，请重试。');
        if (error.name === 'TypeError') throw new Error('网络不可用：'+error.message);
        throw error;
      } finally { clearTimeout(timer); this.controllers.delete(controller); }
    }
    notice(container, text, retry) {
      const message = element('div',text,'navigation-message'+(retry?' error':'')); container.replaceChildren(message);
      if (retry) { const button = iconControl('button','refresh','重试'); button.onclick = retry; container.append(button); }
    }
    async updateChangesCount() {
      const generation = this.navigationGeneration;
      try {
        const data = await this.request('changes',{prefetch:1}); if (!this.isConnected || generation !== this.navigationGeneration) return;
        const view = this.navigationView('changes'); if (!view.ready && !view.pending && Array.isArray(data.preloaded)) { view.rootData = data; this.cacheMetadata(view,data); }
        this.applyChangesMetadata(data);
      } catch (error) {
        if (this.isConnected && generation === this.navigationGeneration) {
          const button = this.querySelector('[data-list=changes]');
          const count = button.querySelector('.count-badge'); count.textContent = '!'; count.hidden = false;
          button.title = '读取未提交改动失败：'+error.message; button.setAttribute('aria-label',button.title);
        }
      }
    }
    applyChangesMetadata(data) {
      const button = this.querySelector('[data-list=changes]'), count = button.querySelector('.count-badge');
      count.textContent = String(data.totalChanges); count.hidden = data.totalChanges === 0;
      button.title = '未提交改动，'+data.totalChanges+' 个'+(data.notice?' · '+data.notice:''); button.setAttribute('aria-label',button.title);
      this.dispatchEvent(new CustomEvent('workspace-status',{bubbles:true,detail:{label:data.branch || data.notice || '只读工作台',repository:data.repository === true}}));
    }
    cacheMetadata(view, data) {
      if (!Array.isArray(data.preloaded)) return;
      view.preloaded = data.preloaded; view.directoryCache = new Map([['',[]]]);
      for (const item of data.preloaded) {
        const parent = item.path.includes('/')?item.path.slice(0,item.path.lastIndexOf('/')):'';
        if (!view.directoryCache.has(parent)) view.directoryCache.set(parent,[]); view.directoryCache.get(parent).push(item);
        if (item.directory && !view.directoryCache.has(item.path)) view.directoryCache.set(item.path,[]);
      }
      for (const [entry,items] of view.directoryCache) view.directoryCache.set(entry,{...data,preloaded:undefined,entries:items.sort((a,b) => Number(b.directory)-Number(a.directory) || a.name.localeCompare(b.name,undefined,{numeric:true})),total:items.length,page:0,totalPages:1});
    }
    createFileButton(item, mode) {
      const changed = mode === 'changes', button = element('button',undefined,changed?'change-file':'tree-file');
      button.dataset.filePath = item.path;
      button.append(fileIcon(item.path),element('span',item.name,changed?'change-name':undefined));
      const title = item.originalPath ? item.originalPath+' → '+item.path : item.path;
      button.title = item.error || title; button.disabled = item.blocked;
      if (item.ignored) { button.classList.add('is-git-ignored'); button.setAttribute('aria-label',title+' · Git 已忽略'); }
      const status = gitStatus(item);
      if (status) {
        button.setAttribute('aria-label',title+' · '+status.title); button.append(status);
      }
      button.onclick = () => this.openFile(item.path,changed?'diff':'file',item.originalPath); return button;
    }
    updateCurrentFile() {
      const tab = this.tabs.get(this.activeKey), path = tab && ['file','diff'].includes(tab.kind) ? tab.path : undefined;
      this.locateButton.disabled = !path || this.revealing;
      for (const view of this.navigationViews.values()) for (const node of [view.node,view.filterNode]) if (node) for (const button of node.querySelectorAll('[data-file-path]')) {
        const active = projectPath(button.dataset.filePath) === projectPath(path); button.classList.toggle('is-current-file',active);
        if (active) button.setAttribute('aria-current','true'); else button.removeAttribute('aria-current');
      }
    }
    async revealCurrentFile(keepView = false) {
      const tab = this.tabs.get(this.activeKey); if (this.revealing || !tab || !['file','diff'].includes(tab.kind)) return;
      const mode = keepView?this.listMode:tab.kind === 'diff' ? 'changes' : 'files';
      if (keepView && this.navigationView(mode).query) { this.pendingFilterTarget = {key:tab.key,mode,path:tab.path,query:this.navigationView(mode).query}; this.revealFilteredFile(); return; }
      this.revealing = true; this.revealMessage.hidden = true; this.locateButton.setAttribute('aria-busy','true'); this.updateCurrentFile();
      if (!keepView) this.navigate(() => {
        this.saveScroll(); this.selectList(mode);
        if (this.navigationView(mode).query) { this.search.value = ''; this.setFilter(''); }
        this.dataset.view = 'list';
        const app = this.closest('agentbot-workspace'); app.selectPane('files'); if (app.layout.explorerCollapsed) { app.layout.explorerCollapsed = false; app.applyLayout(); }
      });
      const view = this.navigationView(mode), generation = view.generation;
      const current = () => this.isConnected && this.activeKey === tab.key && this.listMode === mode && (keepView || this.dataset.view === 'list' && this.closest('agentbot-workspace').dataset.pane === 'files') && this.navigation === view.node && generation === view.generation && !view.query;
      const find = async (container, path) => {
        let loaded;
        while (current()) {
          if (loaded !== container.loading) { const pending = container.loading; await pending; loaded = pending; continue; }
          const item = [...container.children].find(node => projectPath(node.dataset.directory) === projectPath(path) || projectPath(node.dataset.filePath) === projectPath(path));
          if (item) return item;
          const continuation = [...container.children].find(node => node.classList.contains('navigation-continuation'));
          if (!continuation) throw new Error(container.querySelector('.navigation-message.error')?.textContent || '当前文件不在'+(mode === 'changes'?'未提交改动':'文件')+'列表中，可能已移动、删除或状态已变化。');
          await continuation.loadNext();
        }
      };
      try {
        await view.loading;
        if (!current()) return;
        let container = view.node.firstElementChild; const parts = projectPath(tab.path).split('/');
        for (let index = 1; index < parts.length; index++) {
          const path = parts.slice(0,index).join('/'), directory = await find(container,path); if (!directory || !current()) return;
          if (!directory.dataset.directory) throw new Error('父目录不是可访问目录：'+directory.title);
          if (directory.firstElementChild.getAttribute('aria-disabled') === 'true') throw new Error(directory.textContent);
          view.expanded.add(directory.dataset.directory); directory.open = true; await directory.loadChildren(); if (!current() || !directory.open) return; container = directory.lastElementChild;
        }
        const target = await find(container,tab.path); if (!target || !current()) return;
        for (let parent = target.closest('details'); parent; parent = parent.parentElement.closest('details')) if (!parent.open) return;
        if (!target.dataset.filePath) throw new Error('当前路径已变成目录，无法定位原文件。');
        if (target.disabled) throw new Error(target.title);
        this.updateCurrentFile();
        this.pendingTreeTarget = {key:tab.key,mode,node:target}; this.centerTreeTarget();
        if (!keepView) target.focus({preventScroll:true}); this.saveScroll(); this.queuePersist();
      } catch (error) {
        if (current()) { this.revealMessage.hidden = false; this.notice(this.revealMessage,'定位失败：'+error.message,() => { this.loadNavigation(mode,true).then(() => this.revealCurrentFile(keepView)); }); }
      } finally {
        this.revealing = false;
        if (this.isConnected) { this.locateButton.removeAttribute('aria-busy'); this.updateCurrentFile(); }
      }
    }
    centerTreeTarget() {
      const target = this.pendingTreeTarget; if (!target) return;
      if (target.key !== this.activeKey || target.mode !== this.listMode || !this.navigation.contains(target.node)) { this.pendingTreeTarget = undefined; return; }
      if (this.navigation.clientHeight <= 0) return;
      for (let parent = target.node.closest('details'); parent; parent = parent.parentElement.closest('details')) if (!parent.open) { this.pendingTreeTarget = undefined; return; }
      const row = target.node.getBoundingClientRect(), viewport = this.navigation.getBoundingClientRect();
      this.navigation.scrollTop = Math.max(0,this.navigation.scrollTop+row.top-viewport.top-(this.navigation.clientHeight-row.height)/2); this.pendingTreeTarget = undefined; this.saveScroll();
    }
    revealFilteredFile() {
      const target = this.pendingFilterTarget; if (!target) return;
      const view = this.navigationView(target.mode);
      if (target.key !== this.activeKey || target.mode !== this.listMode || target.query !== view.query) { this.pendingFilterTarget = undefined; return; }
      if (view.filterQuery !== target.query || this.navigation !== view.filterNode) return;
      this.pendingFilterTarget = undefined;
      const node = [...view.filterNode.querySelectorAll('[data-file-path]')].find(node => projectPath(node.dataset.filePath) === projectPath(target.path)); if (!node) return;
      for (let parent = node.closest('details'); parent; parent = parent.parentElement.closest('details')) { parent.open = true; view.filterCollapsed?.delete(parent.dataset.filterDirectory); }
      this.pendingTreeTarget = {key:target.key,mode:target.mode,node}; this.centerTreeTarget(); this.queuePersist();
    }
    setFilter(query) {
      const view = this.navigationView(this.listMode); if (!view.query) this.saveScroll();
      if (view.query !== query.trim()) { view.filterScrollTop = 0; view.filterCollapsed = new Set(); }
      view.query = query.trim(); this.searchController?.abort(); this.searchSequence = (this.searchSequence || 0)+1; clearTimeout(this.searchTimer);
      if (!view.query) { this.navigation.replaceWith(view.node); this.navigation = view.node; this.navigation.scrollTop = view.scrollTop; this.listScrollTop = view.scrollTop; }
      else {
        if (!view.filterNode) view.filterNode = view.node.cloneNode(false);
        if (this.navigation !== view.filterNode) { this.navigation.replaceWith(view.filterNode); this.navigation = view.filterNode; }
        this.notice(view.filterNode,'正在过滤…'); view.filterNode.scrollTop = this.listScrollTop = 0;
        this.searchTimer = setTimeout(() => this.filterNavigation(this.listMode),180);
      }
      this.queuePersist();
    }
    async filterNavigation(mode) {
      const view = this.navigationView(mode), query = view.query; if (!query) return;
      if (!view.filterNode) view.filterNode = view.node.cloneNode(false);
      if (mode !== this.listMode) return;
      const sequence = this.searchSequence = (this.searchSequence || 0)+1;
      if (mode === this.listMode && this.navigation !== view.filterNode) { this.navigation.replaceWith(view.filterNode); this.navigation = view.filterNode; }
      const node = view.filterNode; this.notice(node,'正在过滤…');
      this.searchController?.abort(); const controller = this.searchController = new AbortController();
      try {
        const normalized = query.replaceAll('\\','/').toLowerCase();
        const data = view.preloaded ? {entries:view.preloaded.filter(item => item.path.toLowerCase().includes(normalized)),truncated:false,gitError:view.gitError} : await this.request(mode === 'changes'?'changes':'tree',{query},controller);
        if (!this.isConnected || sequence !== this.searchSequence || query !== view.query) return;
        view.filterQuery = query;
        const flat = new Map(), ignored = new Set((data.ignoredPaths || view.preloaded?.filter(item => item.directory && item.ignored).map(item => item.path) || []).map(projectPath));
        for (const item of data.entries) {
          flat.set(item.path,item);
          for (let path = item.path.includes('/')?item.path.slice(0,item.path.lastIndexOf('/')):''; path; path = path.includes('/')?path.slice(0,path.lastIndexOf('/')):'') {
            if (!flat.has(path)) flat.set(path,{path,name:path.split('/').pop(),directory:true,ignored:ignored.has(projectPath(path))});
            if (item.changes || (item.index || ' ') !== ' ' || (item.worktree || ' ') !== ' ') flat.get(path).changes ||= 1;
          }
        }
        node.replaceChildren(); const folders = new Map([['',node]]);
        const entries = [...flat.values()].sort((a,b) => a.path.split('/').length-b.path.split('/').length || Number(b.directory)-Number(a.directory) || a.path.localeCompare(b.path,undefined,{numeric:true}));
        for (const item of entries) {
          const parent = folders.get(item.path.includes('/')?item.path.slice(0,item.path.lastIndexOf('/')):'');
          if (item.directory) {
            const details = element('details'), summary = element('summary'), children = element('div'); summary.append(element('span',item.name)); summary.title = item.path;
            directoryGitStatus(summary,item);
            details.dataset.filterDirectory = item.path;
            details.open = !view.filterCollapsed?.has(item.path); details.append(summary,children); parent.append(details); folders.set(item.path,children);
            details.addEventListener('toggle',() => { if (query !== view.query || !node.contains(details)) return; view.filterCollapsed ??= new Set(); if (details.open) view.filterCollapsed.delete(item.path); else view.filterCollapsed.add(item.path); this.queuePersist(); });
          }
          else parent.append(this.createFileButton(item,mode));
        }
        if (!entries.length) node.append(element('div',data.notice || '没有匹配的文件。','navigation-message'));
        if (data.gitError) node.append(element('div','读取 Git 状态失败：'+data.gitError,'navigation-message error'));
        if (data.truncated) node.append(element('div','结果未完整加载（最多扫描 20000 条 / 1 秒，返回 300 个匹配）。请用目录前缀缩小范围，例如 src/名称。','navigation-message'));
        if (mode === this.listMode) this.search.value = view.query;
        node.scrollTop = view.filterScrollTop || 0; this.listScrollTop = view.filterScrollTop || 0;
        this.updateCurrentFile();
        this.revealFilteredFile();
      } catch (error) {
        if (this.isConnected && sequence === this.searchSequence && query === view.query) this.notice(node,'过滤失败：'+error.message,() => this.filterNavigation(mode));
      }
    }
    async loadNavigation(mode = this.listMode, refresh = false) {
      const generation = ++this.navigationSequence, view = this.navigationView(mode);
      if (mode === this.listMode) this.navigationGeneration = generation;
      for (const details of view.node.querySelectorAll('details[data-directory]')) {
        if (details.open) view.expanded.add(details.dataset.directory); else view.expanded.delete(details.dataset.directory);
      }
      for (const observer of view.observers) observer.disconnect(); view.observers.clear();
      if (!view.restorePages.size) view.restorePages = new Map(view.pages); view.pages.clear();
      view.generation = generation; view.ready = false;
      if (refresh) { view.preloaded = view.directoryCache = view.rootData = undefined; }
      view.node.setAttribute('aria-label',mode === 'changes'?'未提交改动目录树':'项目文件');
      const list = element('div'); view.node.replaceChildren(list);
      view.loading = this.loadDirectory(list,'',0,generation,mode); await view.loading;
      if (generation === view.generation) {
        view.ready = true;
        if (view.query) this.filterNavigation(mode);
        if (this.navigation === view.node) { this.listScrollTop = view.scrollTop; this.restoreScroll(); }
      }
    }
    expandSingleDirectory(container) {
      let parent = container.closest('details');
      while (parent) { if (!parent.open) return; parent = parent.parentElement.closest('details'); }
      return container.expandSingle?.();
    }
    loadDirectory(container, entry, page, generation, mode, expandChain = false) {
      const pending = this.readDirectory(container,entry,page,generation,mode,expandChain); container.loading = pending; return pending;
    }
    async readDirectory(container, entry, page, generation, mode, expandChain = false) {
      const view = this.navigationViews.get(mode); view.pending++;
      const loading = element('div','正在读取…','navigation-message'); loading.setAttribute('role','status'); container.append(loading);
      try {
        let data = view.directoryCache?.get(entry) || (!entry && page === 0 ? view.rootData : undefined);
        if (!data) data = await this.request(mode === 'changes'?'changes':'tree',{entry,page,prefetch:!entry && page === 0?1:undefined});
        if (!this.isConnected || generation !== view.generation) return;
        if (data.preloaded) { this.cacheMetadata(view,data); data = view.directoryCache.get(entry); }
        if (data.page !== page) throw new Error('目录内容发生变化，请刷新后重试。');
        loading.remove();
        if (mode === 'files') { view.gitError = data.gitError; if (data.gitError && page === 0) container.append(element('div','读取 Git 状态失败：'+data.gitError,'navigation-message error')); }
        if (mode === 'changes') this.applyChangesMetadata(data);
        if (!data.total) container.append(element('div',data.notice || (mode === 'changes'?'没有尚未提交的改动。':'空目录'),'navigation-message'));
        const expandedLoads = [];
        for (const item of data.entries) {
          if (item.directory) {
            const details = element('details'), summary = element('summary'); summary.append(element('span',item.name)); summary.title = item.path;
            details.dataset.directory = item.path;
            directoryGitStatus(summary,item);
            const children = element('div'); details.append(summary,children); let loaded = false;
            const expandChildren = chain => {
              if (generation !== view.generation) return;
              if (!loaded && !item.blocked) { loaded = true; return this.loadDirectory(children,item.path,0,generation,mode,chain); }
              if (chain) return this.expandSingleDirectory(children);
            };
            details.loadChildren = () => expandChildren(false) || children.loading;
            if (page === 0 && data.total === 1 && data.entries.length === 1 && !item.blocked) {
              container.expandSingle = () => {
                if (generation !== view.generation) return;
                details.open = true; view.expanded.add(item.path); return expandChildren(true);
              };
            }
            if (item.blocked) { summary.setAttribute('aria-disabled','true'); this.notice(children,item.error); }
            details.addEventListener('toggle',() => {
              if (generation !== view.generation) return;
              const changed = view.expanded.has(item.path) !== details.open;
              if (details.open) view.expanded.add(item.path); else view.expanded.delete(item.path);
              if (details.open) expandChildren(changed);
              if (changed && !this.closest('agentbot-workspace').restoring) this.closest('agentbot-workspace').persistHistory(); else this.queuePersist();
            });
            container.append(details);
            if (view.expanded.has(item.path)) {
              details.open = true;
              if (!item.blocked) expandedLoads.push(expandChildren(expandChain));
            }
          } else container.append(this.createFileButton(item,mode));
        }
        view.pages.set(entry,data.page+1);
        if (data.page+1<data.totalPages && data.page+1<(view.restorePages.get(entry) || 1)) {
          expandedLoads.push(this.loadDirectory(container,entry,data.page+1,generation,mode));
        } else if (data.page+1<data.totalPages) {
          view.restorePages.delete(entry);
          const continuation = element('div',Math.min((data.page+1)*100,data.total)+'/'+data.total+' · 向下滚动加载','navigation-message navigation-continuation');
          continuation.setAttribute('role','status'); container.append(continuation);
          const observer = new IntersectionObserver(entries => {
            if (!entries.some(item => item.isIntersecting) || !this.isConnected || !continuation.isConnected || generation !== view.generation || this.navigation !== view.node || view.node.clientHeight <= 0) return;
            let parent = continuation.parentElement.closest('details');
            while (parent) { if (!parent.open) return; parent = parent.parentElement.closest('details'); }
            continuation.loadNext();
          },{root:view.node,rootMargin:'120px 0px'});
          continuation.loadNext = () => {
            if (continuation.loading) return continuation.loading;
            if (!continuation.isConnected || generation !== view.generation) return;
            observer.disconnect(); view.observers.delete(observer); continuation.remove();
            return continuation.loading = this.loadDirectory(container,entry,data.page+1,generation,mode);
          };
          view.observers.add(observer); observer.observe(continuation);
        } else view.restorePages.delete(entry);
        if (expandChain) expandedLoads.push(this.expandSingleDirectory(container));
        await Promise.all(expandedLoads);
        this.updateCurrentFile();
        this.queuePersist();
      } catch (error) {
        if (this.isConnected && generation === view.generation) {
          loading.remove(); const failure = element('div'); container.append(failure);
          this.notice(failure,(mode === 'changes'?'读取未提交改动失败：':'')+error.message,() => { failure.remove(); this.loadDirectory(container,entry,page,generation,mode,expandChain); });
        }
      } finally { view.pending--; }
    }
    activateTab(key) {
      this.activeKey = key; this.recentTabs = this.recentTabs.filter(current => current !== key && this.tabs.has(current));
      if (key) this.recentTabs.push(key);
    }
    tabView(key, path, kind, original) {
      let views = this.views.get(key); if (!views) { views = new Map(); this.views.set(key,views); }
      const viewKey = kind+':'+path; let tab = views.get(viewKey);
      if (!tab) { tab = {key,path,kind,original,mode:'all',scrollTop:0,scrollLeft:0}; views.set(viewKey,tab); }
      return tab;
    }
    showTab(tab) {
      if (this.tabs.get(tab.key) !== tab) this.renderedKey = undefined;
      this.tabs.set(tab.key,tab); this.activateTab(tab.key); this.dataset.view = 'content';
      this.renderTabs(); this.restoreScroll(); this.loadTab(tab);
    }
    closeViews(key) { for (const tab of this.views.get(key)?.values() || []) { tab.frame?.remove(); tab.frame = tab.preview = undefined; } this.views.delete(key); }
    openFile(path, kind, original, hash, replaceKey) {
      this.navigate(() => {
        this.saveScroll(); this.dataset.view = 'content';
        let tab = [...this.tabs.values()].find(tab => projectPath(tab.path) === projectPath(path) && tab.kind === kind);
        if (tab && ['file','diff'].includes(kind)) { if (original !== undefined) tab.original = original; if (hash) tab.hash = tab.requestedHash = hash; this.showTab(tab); this.revealActiveTab(); return; }
        const replace = replaceKey === this.activeKey && this.tabs.get(replaceKey)?.kind === 'new';
        if (!tab || replace) {
          tab ??= this.tabView(replace?replaceKey:kind==='new'?path:instanceId(),path,kind,original);
          const key = tab.key;
          const tabs = new Map();
          for (const [currentKey,current] of this.tabs) {
            if (replace && currentKey === key && key !== replaceKey) continue;
            if (!replace || currentKey !== replaceKey) tabs.set(currentKey,current);
            if (currentKey === (replace?replaceKey:this.activeKey)) tabs.set(key,tab);
          }
          if (!tabs.has(key)) tabs.set(key,tab);
          if (replace && key !== replaceKey) this.closeViews(replaceKey);
          if (this.tabs.get(key) && this.tabs.get(key) !== tab) this.renderedKey = undefined;
          this.tabs = tabs; this.revealTabKey = key;
        }
        if (hash) tab.hash = tab.requestedHash = hash;
        this.showTab(tab);
      });
    }
    openNew() { this.openFile(instanceId(),'new'); }
    openAddress(value, source, tabKey, kind) {
      const current = this.tabs.get(tabKey); if (!current || tabKey !== this.activeKey) return;
      try {
        const input = value.trim(); if (!input) throw new Error('请输入项目文件路径或 HTTP / HTTPS 网址。');
        if (input.startsWith('#') && current && ['file','diff'].includes(current.kind)) { this.navigate(() => { current.draft = undefined; current.hash = current.requestedHash = input; this.restoreHash(current); }); return; }
        const open = (path,kind,hash) => {
          this.navigate(() => {
            if (kind === 'file') {
              const existing = [...this.tabs.values()].find(tab => tab.kind === 'file' && projectPath(tab.path) === projectPath(path));
              if (existing) { current.draft = existing.draft = undefined; this.openFile(path,kind,undefined,hash); return; }
            }
            this.saveScroll(); const tab = this.tabView(tabKey,path,kind); current.draft = tab.draft = undefined;
            if (kind === 'file') tab.hash = tab.requestedHash = hash;
            this.showTab(tab);
          });
        };
        const target = /^https?:/iu.test(input)?webAddress(input):input.startsWith('#') && current.kind === 'web'?webAddress(new URL(input,current.path).toString()):kind === 'file'?undefined:addressTarget(input,kind);
        if (target) { open(target,'web'); return; }
        if (/^[a-z][a-z0-9+.-]*:/iu.test(input) && !/^file:|^[a-z]:[\\/]/iu.test(input)) throw new Error('仅支持项目文件或 HTTP / HTTPS 网址。');
        const hashIndex = input.indexOf('#'), hash = hashIndex < 0?undefined:input.slice(hashIndex);
        let path = hashIndex < 0?input:input.slice(0,hashIndex);
        if (/^file:/iu.test(path)) { const url = new URL(path); if (url.host && url.host !== 'localhost') throw new Error('仅支持项目内的本地文件。'); path = decodeURIComponent(url.pathname).replace(/^\/([a-z]:)/iu,'$1'); }
        path = path.replaceAll('\\','/'); const base = root.replaceAll('\\','/').replace(/\/$/u,''), insensitive = /^[a-z]:/iu.test(base);
        if (/^[a-z]:|^\//iu.test(path)) {
          const match = insensitive ? path.toLowerCase().startsWith(base.toLowerCase()+'/') : path.startsWith(base+'/');
          if (!match) throw new Error('文件必须位于当前项目目录内。'); path = path.slice(base.length+1);
        }
        path = path.replace(/^\.\//u,''); open(relativePath(path),'file',hash);
      } catch (error) { source.textContent = error.message; source.hidden = false; source.classList.add('workspace-address-error'); }
    }
    tabTitle(tab) { return tab.kind === 'new'?'新标签':tab.kind === 'terminal'?'Terminal':tab.kind === 'web'?new URL(tab.path).host:tab.path.split('/').pop(); }
    syncFrames() {
      const current = this.tabs.get(this.activeKey), framed = Boolean(current?.frame);
      this.dataset.fileTab = String(Boolean(current && ['file','diff'].includes(current.kind)));
      if (this.dataset.fileTab === 'false') this.explorerToggle.remove();
      this.dataset.specialTab = String(Boolean(current && ['new','web','terminal'].includes(current.kind)));
      this.frameLayer.hidden = !framed; this.content.hidden = framed;
      for (const views of this.views.values()) for (const tab of views.values()) if (tab.frame) {
        tab.frame.hidden = tab.frame !== current?.frame;
        if (tab.kind === 'terminal') tab.frame.contentWindow?.postMessage({type:'agentbot-workspace-visibility',visible:!tab.frame.hidden && tab.frame.clientHeight > 0},window.location.origin);
      }
    }
    renderAddress(tab, hint) {
      const address = element('div',undefined,'workspace-address'), input = element('input');
      input.placeholder = '文件路径或 https://…'; input.setAttribute('aria-label','文件路径或网页地址'); input.maxLength = 4096; this.addressInput = input; this.updateAddress();
      const active = () => input.isConnected && this.addressInput === input && this.activeKey === tab.key;
      input.oninput = () => { if (active()) this.tabs.get(tab.key).draft = input.value; };
      input.onkeydown = event => { if (event.key === 'Enter' && !event.isComposing && active()) { event.preventDefault(); this.openAddress(input.value,hint,tab.key,this.tabs.get(tab.key).addressKind); } }; address.append(this.navigationBack,this.navigationForward,input); this.toolbar.append(address); return input;
    }
    updateAddress() { const tab = this.tabs.get(this.activeKey); if (this.addressInput && tab) this.addressInput.value = tab.draft ?? (['file','diff'].includes(tab.kind)?tab.path+(tab.hash || ''):tab.kind==='web'?tab.path:''); }
    async loadSpecialTab(tab, forceRefresh, generation, controller) {
      this.toolbar.hidden = false; this.toolbar.replaceChildren();
      const hint = element('p',tab.kind === 'web'?'网站可能禁止内嵌，可使用新窗口打开。':'输入项目内文件路径或 HTTP / HTTPS 网址。','launch-hint'), input = this.renderAddress(tab,hint);
      const actions = element('div',undefined,'workspace-view-actions'); this.toolbar.append(actions);
      const list = iconControl('button','tree','返回文件列表','mobile-list'); list.onclick = () => this.showList(); actions.append(list);
      if (tab.kind === 'new') {
        if (!tab.launch) {
          const launch = element('div',undefined,'workspace-launchpad'), actions = element('div',undefined,'launch-actions');
          for (const [kind,label] of [['file','打开文件'],['web','打开网页'],['terminal','打开 Terminal']]) {
            const button = element('button'); button.append(icon(kind),element('span',label)); button.dataset.launch = kind;
            actions.append(button);
          }
          launch.append(element('h2','新标签'),actions); tab.launch = launch;
        }
        for (const button of tab.launch.querySelectorAll('[data-launch]')) button.onclick = () => { if (button.dataset.launch === 'terminal') this.openFile(tab.path,'terminal',undefined,undefined,tab.key); else { tab.addressKind = button.dataset.launch; input.placeholder = tab.addressKind === 'file'?'项目内文件路径':'网址（自动补齐协议）'; input.focus(); } };
        tab.launch.querySelector('.launch-hint')?.remove(); tab.launch.append(hint); this.content.replaceChildren(tab.launch); this.renderedKey = tab.key; this.syncFrames(); return;
      }
      const refresh = iconControl('button','refresh','刷新视图'); refresh.onclick = () => this.loadTab(tab,true); actions.append(refresh);
      try {
        if (!tab.frame) {
          this.content.replaceChildren(element('div','正在打开…','content-empty')); this.syncFrames();
          const url = tab.kind === 'terminal' ? new URL((await this.request('terminal',{instance:tab.path},controller)).url) : new URL(webAddress(tab.path));
          if (!this.isConnected || generation !== this.generation || !this.tabs.has(tab.key)) return;
          const terminalBase = new URL(apiBase).pathname.split('/workspace/')[0]+'/terminal/';
          if (tab.kind === 'terminal' && (url.origin !== window.location.origin || url.username || url.password || !url.pathname.startsWith(terminalBase) || !/^[A-Za-z0-9_-]{8}$/u.test(url.pathname.slice(terminalBase.length)) || url.search || url.hash)) throw new Error('终端服务返回了无效地址。');
          const frame = element('iframe',undefined,'workspace-frame'); frame.title = this.tabTitle(tab); frame.referrerPolicy = 'no-referrer';
          if (tab.kind === 'web') frame.setAttribute('sandbox','allow-scripts allow-forms');
          frame.src = url.toString(); tab.frame = frame; this.frameLayer.append(frame); frame.addEventListener('load',() => this.syncFrames());
        } else if (forceRefresh) tab.frame.src = tab.frame.src;
        const external = iconControl('a','external','新窗口打开'); external.href = tab.path; if (tab.kind === 'terminal') external.href = tab.frame.src; external.target = '_blank'; external.rel = 'noopener noreferrer'; actions.append(external);
        if (tab.kind === 'web') { const label = element('span','若网站禁止内嵌，请新窗口打开','frame-hint'); label.title = hint.textContent; actions.append(label); }
        this.renderedKey = tab.key; this.syncFrames(); this.queuePersist();
      } catch (error) {
        if (this.isConnected && generation === this.generation) this.notice(this.content,'打开'+(tab.kind === 'terminal'?'终端':'网页')+'失败：'+error.message,() => this.loadTab(tab,true));
      }
    }
    saveScroll() {
      const previous = this.tabs.get(this.activeKey);
      if (previous && this.renderedKey === this.activeKey && this.content.clientHeight > 0) { previous.scrollTop = this.content.scrollTop; previous.scrollLeft = this.content.scrollLeft; }
      const view = this.navigationViews.get(this.listMode);
      if (view.ready && this.navigation.clientHeight > 0) {
        if (view.query) this.listScrollTop = view.filterScrollTop = this.navigation.scrollTop;
        else this.listScrollTop = view.scrollTop = this.navigation.scrollTop;
      }
    }
    restoreScroll() {
      const current = this.tabs.get(this.activeKey);
      if (current && this.content.clientHeight > 0) { this.content.scrollTop = current.scrollTop; this.content.scrollLeft = current.scrollLeft; }
      if (this.navigation.clientHeight > 0) this.navigation.scrollTop = this.listScrollTop;
      if (current && this.renderedKey === this.activeKey) this.restoreHash(current);
      this.centerTreeTarget();
      this.updateDiffNavigation();
    }
    restoreHash(tab) {
      this.updateAddress();
      for (const node of this.content.querySelectorAll('.workspace-anchor')) node.classList.remove('workspace-anchor');
      if (!tab.hash) return;
      let id; try { id = decodeURIComponent(tab.hash.slice(1)); } catch { return; }
      const target = document.getElementById(id);
      if (target && this.content.contains(target)) {
        target.classList.add('workspace-anchor');
        if (tab.requestedHash && this.content.clientHeight > 0) {
          if (tab.kind === 'diff' && this.diffBlocks.includes(target)) this.content.scrollTop = this.diffBlockScrollTop(target);
          else target.scrollIntoView({block:'start'});
          this.saveScroll();
        }
      }
      if (this.content.clientHeight > 0) tab.requestedHash = undefined;
    }
    showList() {
      this.navigate(() => { this.saveScroll(); this.dataset.view = 'list'; this.restoreScroll(); this.syncFrames(); });
    }
    diffBlockScrollTop(block) {
      let end = block;
      while (end.nextElementSibling?.matches('.diff-addition,.diff-deletion')) end = end.nextElementSibling;
      const center = (block.getBoundingClientRect().top+end.getBoundingClientRect().bottom)/2;
      const top = this.content.scrollTop+center-this.content.getBoundingClientRect().top-this.content.clientHeight/2;
      return Math.min(Math.max(0,top),Math.max(0,this.content.scrollHeight-this.content.clientHeight));
    }
    updateDiffNavigation() {
      if (!this.diffControls || this.content.clientHeight === 0) return;
      const tab = this.tabs.get(this.activeKey), blocks = this.renderedKey === this.activeKey ? this.diffBlocks : [];
      if (!blocks.length) { this.diffControls.previous.disabled = this.diffControls.next.disabled = true; return {blocks,previous:-1,next:-1}; }
      const top = this.content.scrollTop, positions = blocks.map(block => this.diffBlockScrollTop(block));
      let previous = -1, next = -1;
      for (let index = 0; index < positions.length; index++) {
        if (positions[index] < top-1) previous = index;
        if (next < 0 && positions[index] > top+1) next = index;
      }
      const selected = blocks.findIndex(block => '#'+block.id === tab?.hash);
      if (selected >= 0 && Math.abs(top-positions[selected]) <= 1) { previous = selected-1; next = selected+1 < blocks.length ? selected+1 : -1; }
      this.diffControls.previous.disabled = previous < 0; this.diffControls.next.disabled = next < 0;
      return {blocks,previous,next};
    }
    jumpDiff(direction) {
      const state = this.updateDiffNavigation(), target = state?.blocks[state[direction]]; if (!target) return;
      this.navigate(() => {
        const tab = this.tabs.get(this.activeKey), left = this.content.scrollLeft;
        tab.hash = tab.requestedHash = '#'+target.id; this.restoreHash(tab); this.content.scrollLeft = left;
        this.saveScroll(); this.updateDiffNavigation();
      });
    }
    restoreView(route, position) {
      this.selectList(route.listMode); this.dataset.view = route.view;
      if (position) this.listScrollTop = position.listScrollTop;
      if (route.tab) {
        const key = route.tab.id, tab = this.tabs.get(key);
        const retained = this.activeKey === key && tab?.mode === route.tab.mode && this.renderedKey === key;
        if (tab.mode !== route.tab.mode) this.renderedKey = undefined;
        tab.mode = route.tab.mode; tab.hash = route.tab.hash; if (position) { tab.scrollTop = position.scrollTop; tab.scrollLeft = position.scrollLeft; }
        this.activateTab(key);
        this.renderTabs();
        this.restoreScroll(); if (!retained) this.loadTab(tab);
      } else {
        this.tabController?.abort(); this.generation++; this.activeKey = this.renderedKey = undefined;
        this.toolbar.hidden = true; this.syncFrames(); this.content.replaceChildren(element('div','选择一个文件或改动。','content-empty')); this.renderTabs(); this.restoreScroll();
      }
    }
    renderTabs() {
      const left = this.rememberTabsScroll(), rows = new Map([...this.tabBar.querySelectorAll('.file-tab')].map(row => [row.dataset.key,row]));
      this.tabBar.querySelector('.file-tabs-placeholder')?.remove();
      for (const [key,row] of rows) if (!this.tabs.has(key)) row.remove();
      let activeRow, addedActive = this.revealTabKey === this.activeKey, index = 0;
      this.revealTabKey = undefined;
      for (const tab of this.tabs.values()) {
        let row = rows.get(tab.key);
        if (!row) {
          row = element('div',undefined,'file-tab'); row.dataset.key = tab.key;
          const select = element('button'), close = iconControl('button','close','关闭 '+this.tabTitle(tab)+(tab.kind === 'diff'?' 改动':''),'close-tab');
          select.setAttribute('role','tab'); row.append(select,close);
          if (tab.key === this.activeKey) addedActive = true;
        }
        const select = row.querySelector('[role=tab]'), close = row.querySelector('.close-tab');
        if (select.title !== tab.path || row.dataset.kind !== tab.kind) { select.replaceChildren(icon(tab.kind === 'new'?'plus':tab.kind),element('span',this.tabTitle(tab),'tab-name')); select.title = tab.path; row.dataset.kind = tab.kind; }
        select.setAttribute('aria-label',(tab.kind === 'diff'?'查看改动 ':'查看文件 ')+tab.path);
        const label = '关闭 '+this.tabTitle(tab)+(tab.kind === 'diff'?' 改动':''); close.title = label; close.setAttribute('aria-label',label);
        select.onclick = () => this.navigate(() => { this.saveScroll(); this.showTab(this.tabs.get(tab.key)); });
        close.onclick = () => this.navigate(() => {
            const keys = [...this.tabs.keys()], index = keys.indexOf(tab.key);
            this.saveScroll(); this.tabs.delete(tab.key); this.closeViews(tab.key);
            this.recentTabs = this.recentTabs.filter(key => this.tabs.has(key));
            if (this.activeKey === tab.key) {
              this.tabController?.abort();
              this.activateTab(this.recentTabs.at(-1) || keys[index-1] || keys[index+1]); const next = this.tabs.get(this.activeKey);
              if (next) { this.restoreScroll(); this.loadTab(next); }
              else { this.generation++; this.renderedKey = undefined; this.toolbar.hidden = true; this.syncFrames(); this.content.replaceChildren(element('div','选择一个文件或改动。','content-empty')); this.showList(); }
            }
            this.renderTabs();
          },true);
        if (this.tabBar.children[index] !== row) this.tabBar.insertBefore(row,this.tabBar.children[index] || null);
        index++;
        row.classList.toggle('is-active',tab.key === this.activeKey);
        row.querySelector('[role=tab]').setAttribute('aria-selected',String(tab.key === this.activeKey));
        if (tab.key === this.activeKey) activeRow = row;
      }
      if (!this.tabs.size) this.tabBar.append(element('span','文件预览','file-tabs-placeholder'));
      this.syncFrames();
      this.updateCurrentFile();
      this.scrollTabs(left);
      if (activeRow && this.tabBar.clientWidth > 0) {
        const bar = this.tabBar.getBoundingClientRect(), row = activeRow.getBoundingClientRect();
        if (addedActive || row.right <= bar.left || row.left >= bar.right) {
          this.revealActiveTab();
        }
      }
    }
    revealActiveTab() {
      const row = this.tabBar.querySelector('.file-tab.is-active'); if (!row || this.tabBar.clientWidth <= 0) return;
      const bar = this.tabBar.getBoundingClientRect(), bounds = row.getBoundingClientRect();
      if (bounds.left < bar.left) this.scrollTabs(this.tabBar.scrollLeft+bounds.left-bar.left);
      else if (bounds.right > bar.right) this.scrollTabs(this.tabBar.scrollLeft+bounds.right-bar.right);
    }
    rememberTabsScroll() {
      const width = this.tabBar.clientWidth;
      if (this.tabWidth === undefined || width > 0 && width === this.tabWidth) this.tabScrollLeft = Math.max(0,this.tabBar.scrollLeft || 0);
      return this.tabScrollLeft || 0;
    }
    scrollTabs(left) {
      const width = this.tabBar.clientWidth;
      this.tabScrollLeft = Math.max(0,left);
      if (width > 0) this.tabScrollLeft = Math.min(this.tabScrollLeft,Math.max(0,this.tabBar.scrollWidth-width));
      this.tabWidth = width; this.tabBar.scrollLeft = this.tabScrollLeft;
    }
    resizeTabs() { this.scrollTabs(this.rememberTabsScroll()); }
    async loadTab(tab, forceRefresh = false) {
      if (!forceRefresh && this.loadingTab?.key === tab.key && this.loadingTab.path === tab.path && this.loadingTab.kind === tab.kind && this.loadingTab.mode === tab.mode && this.loadingTab.original === tab.original && !this.tabController.signal.aborted) return;
      const generation = ++this.generation;
      this.tabController?.abort(); const controller = new AbortController(); this.tabController = controller;
      this.syncFrames();
      if (['new','web','terminal'].includes(tab.kind)) { this.loadingTab = undefined; this.diffBlocks = []; this.diffControls = undefined; await this.loadSpecialTab(tab,forceRefresh,generation,controller); return; }
      const cached = !forceRefresh && tab.preview?.mode === tab.mode && tab.preview.original === tab.original ? tab.preview : undefined;
      const focusFirstDiff = tab.kind === 'diff' && !tab.preview && !tab.hash && tab.scrollTop === 0;
      this.loadingTab = cached ? undefined : {key:tab.key,path:tab.path,kind:tab.kind,mode:tab.mode,original:tab.original};
      this.diffBlocks = []; this.diffControls = undefined;
      if (!cached) tab.preview = undefined;
      this.toolbar.hidden = false; this.toolbar.replaceChildren();
      const hint = element('p',undefined,'launch-hint'); hint.hidden = true; this.renderAddress(tab,hint); this.toolbar.append(hint);
      const actions = element('div',undefined,'workspace-view-actions'); this.toolbar.append(actions);
      const refresh = iconControl('button','refresh','刷新当前文件','content-refresh');
      const list = iconControl('button','tree',this.listMode === 'changes'?'返回改动列表':'返回文件列表','mobile-list');
      list.onclick = () => this.showList();
      refresh.onclick = () => { this.saveScroll(); this.loadTab(tab,true); };
      actions.append(list);
      if (tab.kind === 'diff') {
        const previous = iconControl('button','up','上一处改动','diff-previous'), next = iconControl('button','down','下一处改动','diff-next');
        previous.disabled = next.disabled = true; previous.onclick = () => this.jumpDiff('previous'); next.onclick = () => this.jumpDiff('next');
        this.diffControls = {previous,next}; actions.append(previous,next);
        const select = element('select'); select.setAttribute('aria-label','Diff 范围');
        select.title = 'Diff 范围：全部、已暂存、未暂存';
        for (const [value,label] of [['all','全部'],['staged','已暂存'],['unstaged','未暂存']]) {
          const option = element('option',label); option.value = value; option.selected = value === tab.mode; select.append(option);
        }
        select.onchange = () => this.navigate(() => { this.saveScroll(); tab.mode = select.value; tab.scrollTop = tab.scrollLeft = 0; this.renderedKey = undefined; this.loadTab(tab,true); });
        actions.append(select);
      }
      actions.append(this.explorerToggle,refresh);
      const retained = this.renderedKey === tab.key;
      if (!retained && !cached) { this.renderedKey = undefined; this.content.replaceChildren(element('div','正在读取…','content-empty')); }
      try {
        const data = cached || await this.request(tab.kind,{entry:tab.path,mode:tab.mode,original:tab.original},controller);
        if (!this.isConnected || generation !== this.generation || !this.tabs.has(tab.key)) return;
        const visible = retained && this.content.clientHeight > 0;
        const top = visible ? this.content.scrollTop : tab.scrollTop, left = visible ? this.content.scrollLeft : tab.scrollLeft;
        if (cached) { if (!retained) this.content.replaceChildren(...cached.nodes); }
        else {
          this.content.innerHTML = data.html;
          tab.preview = {mode:tab.mode,original:tab.original,nodes:[...this.content.childNodes],canViewFile:data.canViewFile,rawUrl:data.rawUrl,change:data.change,gitError:data.gitError};
        }
        this.renderedKey = tab.key;
        if (tab.kind === 'diff') this.diffBlocks = [...this.content.querySelectorAll('.git-diff .diff-addition,.git-diff .diff-deletion')].filter(block => !block.previousElementSibling?.matches('.diff-addition,.diff-deletion'));
        this.content.scrollTop = top; this.content.scrollLeft = left;
        if (focusFirstDiff && this.diffBlocks.length) tab.hash = tab.requestedHash = '#'+this.diffBlocks[0].id;
        window.agentBotDiagrams?.scan();
        this.restoreHash(tab); this.updateDiffNavigation(); this.queuePersist();
        if (tab.kind === 'diff') {
          const file = iconControl('button','openFile','查看文件内容','file-content'); file.disabled = !data.canViewFile;
          file.onclick = () => this.openFile(tab.path,'file'); refresh.before(file);
        } else if (data.rawUrl) {
          const download = iconControl('a','download','下载'), url = new URL(data.rawUrl); url.searchParams.set('download','1');
          download.href = url; download.target = '_blank'; download.rel = 'noopener noreferrer'; refresh.before(download);
        }
        if (tab.kind === 'file' && data.change) { const changes = iconControl('button','diff','查看文件变更','file-changes'); changes.onclick = () => this.openFile(data.change.path,'diff',data.change.originalPath); refresh.before(changes); }
        if (data.gitError) { hint.textContent = '读取 Git 状态失败：'+data.gitError; hint.hidden = false; }
      } catch (error) {
        if (this.isConnected && generation === this.generation) {
          this.renderedKey = undefined;
          this.updateDiffNavigation();
          this.notice(this.content,'读取'+(tab.kind === 'diff'?' Diff':'文件')+'失败：'+error.message,() => this.loadTab(tab,true));
        }
      } finally { if (generation === this.generation) this.loadingTab = undefined; }
    }
  }
  class AgentBotWorkspace extends HTMLElement {
    connectedCallback() {
      this.positions = new Map(); this.historyRoutes = new Map(); this.paneScrollPositions = new Map(); this.navigating = this.restoring = false;
      this.treeStorageKey = 'agentbot-workspace-tree:'+projectPath(root); this.treeStates = {};
      try { const saved = JSON.parse(window.localStorage?.getItem(this.treeStorageKey) || '{"v":1,"trees":{}}'); if (saved.v === 1) this.treeStates = readTreeState(saved.trees); } catch {}
      this.savedTreeModes = new Set(Object.keys(this.treeStates));
      const state = window.history.state; this.historyIndex = state?.workspace === apiBase ? state.index : 0;
      this.historyMaximum = state?.workspace === apiBase ? state.maximum ?? state.index : 0;
      this.historyMaximumKnown = state?.workspace !== apiBase || state.maximum !== undefined;
      this.historyGuard = Boolean(state?.workspace === apiBase && state.guarded);
      this.dataset.pane = 'files';
      this.innerHTML = '<header class="workspace-header"><div class="workspace-title"></div><small class="workspace-status">只读工作台</small><nav class="workspace-nav" aria-label="工作台区域"><button data-pane="tasks">任务</button><button data-pane="chat">聊天</button><button data-pane="files" aria-pressed="true">文件</button></nav></header><main class="workspace-layout"><workspace-task-list></workspace-task-list><workspace-chat></workspace-chat><workspace-files></workspace-files></main>';
      this.layout = {};
      this.querySelector('workspace-chat').before(this.separator('sidebar','调整任务侧栏宽度'));
      this.querySelector('workspace-files').before(this.separator('chat','调整聊天区域宽度'));
      const collapse = iconControl('button','sidebar','折叠任务侧栏','toggle-sidebar'); collapse.onclick = () => this.togglePanel('sidebar'); this.querySelector('.workspace-header').prepend(collapse);
      const collapseFiles = iconControl('button','explorer','折叠文件工作区','toggle-files'); collapseFiles.onclick = () => this.togglePanel('files'); this.querySelector('.workspace-header').append(collapseFiles);
      this.layoutResize = () => this.applyLayout(); window.addEventListener('resize',this.layoutResize);
      this.scrollbars = new WorkspaceScrollbars(this);
      this.querySelector('.workspace-title').textContent = project+' · Workspace'; this.querySelector('.workspace-title').title = root;
      const status = this.querySelector('.workspace-status'); status.replaceChildren(icon('lock'),element('span','只读')); status.title = '只读工作台';
      for (const button of this.querySelectorAll('[data-pane]')) {
        const pane = button.dataset.pane, label = {tasks:'任务',chat:'聊天',files:'文件与改动列表'}[pane];
        button.replaceChildren(icon(pane === 'files'?'folder':pane)); button.classList.add('icon-control'); button.title = label; button.setAttribute('aria-label',label);
        button.onclick = () => this.navigate(() => {
          if (pane === 'files' && this.dataset.pane === pane) this.querySelector('workspace-files').showList();
          else this.selectPane(pane);
        });
      }
      this.addEventListener('workspace-status',this.statusChanged);
      window.addEventListener('popstate',this.historyChanged); window.addEventListener('pagehide',this.persistHistory);
      window.addEventListener('beforeunload',this.persistHistory);
      // Reload may snapshot its URL before beforeunload saves the final reading position.
      const reload = state?.workspace === apiBase && window.performance?.getEntriesByType('navigation')[0]?.type === 'reload';
      this.restoreUrl(false,reload?state.position:undefined,reload?state.url:undefined);
      this.addEventListener('scroll',this.queuePersist,true);
      window.addEventListener('hashchange',this.urlChanged);
      if (state?.workspace === apiBase && state.boundary) { this.syncedUrl = window.location.href; this.stepHistory(1,false,true); return; }
      const files = this.querySelector('workspace-files');
      if (state?.workspace !== apiBase && files.tabs.get(files.activeKey)?.kind === 'web') {
        this.historyGuard = true; const initial = this.historyState();
        window.history.replaceState({...initial,index:-1,boundary:true},'',initial.url); window.history.pushState(initial,'',initial.url);
      }
      this.persistHistory();
      if (!this.savedTreeModes.has(files.listMode)) files.revealCurrentFile(true);
    }
    disconnectedCallback() {
      this.removeEventListener('workspace-status',this.statusChanged);
      this.scrollbars.disconnect();
      this.finishHistoryTraversal();
      window.removeEventListener('resize',this.layoutResize); this.endDrag?.();
      this.removeEventListener('scroll',this.queuePersist,true); window.removeEventListener('hashchange',this.urlChanged); clearTimeout(this.persistTimer);
      window.removeEventListener('popstate',this.historyChanged); window.removeEventListener('pagehide',this.persistHistory); window.removeEventListener('beforeunload',this.persistHistory);
    }
    selectPane(pane) {
      if (pane === this.dataset.pane) return;
      const files = this.querySelector('workspace-files'), scrollers = this.querySelectorAll('workspace-task-list,.chat-body,workspace-chat textarea,.file-tabs');
      files.saveScroll();
      if (!this.restoring) for (const node of scrollers) if (node.clientHeight > 0) this.paneScrollPositions.set(node,{top:Math.max(0,node.scrollTop || 0),left:Math.max(0,node.scrollLeft || 0)});
      this.dataset.pane = pane;
      files.syncFrames();
      for (const button of this.querySelectorAll('[data-pane]')) button.setAttribute('aria-pressed',String(button.dataset.pane === pane));
      files.restoreScroll();
      for (const node of scrollers) {
        const position = this.paneScrollPositions.get(node);
        if (position && node.clientHeight > 0) { node.scrollTop = position.top; if (node === files.tabBar) files.scrollTabs(position.left); else node.scrollLeft = position.left; }
      }
      files.resizeTabs();
    }
    route() {
      const files = this.querySelector('workspace-files'), tab = files.tabs.get(files.activeKey);
      return {pane:this.dataset.pane,listMode:files.listMode,view:files.dataset.view,tab:tab?{id:tab.key,path:tab.path,kind:tab.kind,original:tab.original,mode:tab.mode,hash:tab.hash}:null};
    }
    separator(panel, label) {
      const node = element('div',undefined,'workspace-separator'); node.dataset.panel = panel; node.tabIndex = 0;
      node.setAttribute('role','separator'); node.setAttribute('aria-orientation','vertical'); node.setAttribute('aria-label',label);
      const change = delta => {
        const current = panel === 'explorer' ? this.querySelector('.file-explorer').getBoundingClientRect().width : this.querySelector(panel === 'sidebar'?'workspace-task-list':'workspace-chat').getBoundingClientRect().width;
        this.layout[panel] = current + (panel === 'explorer'?-delta:delta); this.applyLayout(); this.queuePersist();
      };
      node.onkeydown = event => { if (['ArrowLeft','ArrowRight'].includes(event.key)) { event.preventDefault(); change(event.key === 'ArrowRight'?16:-16); } };
      node.onpointerdown = event => {
        if (event.button !== 0) return;
        event.preventDefault(); this.endDrag?.(); node.setPointerCapture(event.pointerId);
        let x = event.clientX; this.classList.add('is-resizing'); node.classList.add('is-dragging');
        const move = next => { if (next.pointerId !== event.pointerId) return; const delta = next.clientX-x; x = next.clientX; change(delta); };
        const end = next => { if (next && next.pointerId !== event.pointerId) return; this.classList.remove('is-resizing'); node.classList.remove('is-dragging'); window.removeEventListener('pointermove',move); window.removeEventListener('pointerup',end); window.removeEventListener('pointercancel',end); this.endDrag = undefined; if (this.isConnected) this.persistHistory(); };
        this.endDrag = end; window.addEventListener('pointermove',move); window.addEventListener('pointerup',end); window.addEventListener('pointercancel',end);
      };
      return node;
    }
    togglePanel(panel) {
      const files = this.querySelector('workspace-files'), scrollers = this.querySelectorAll('workspace-task-list,.chat-body,workspace-chat textarea,.file-tabs');
      files.saveScroll();
      for (const node of scrollers) if (node.clientHeight > 0) this.paneScrollPositions.set(node,{top:Math.max(0,node.scrollTop || 0),left:Math.max(0,node.scrollLeft || 0)});
      this.layout[panel+'Collapsed'] = !this.layout[panel+'Collapsed']; this.applyLayout(); files.restoreScroll();
      for (const node of scrollers) {
        const position = this.paneScrollPositions.get(node);
        if (position && node.clientHeight > 0) { node.scrollTop = position.top; if (node === files.tabBar) files.scrollTabs(position.left); else node.scrollLeft = position.left; }
      }
      this.persistHistory();
    }
    applyLayout() {
      const files = this.querySelector('workspace-files'); if (!files) return;
      files.rememberTabsScroll();
      const clamp = (value,min,max) => Math.max(min,Math.min(value,max));
      const width = this.querySelector('.workspace-layout').clientWidth || window.innerWidth;
      const sidebar = this.layout.sidebarCollapsed ? 0 : clamp(this.layout.sidebar ?? width*.16,140,Math.min(400,Math.max(140,width-600)));
      const chat = clamp(this.layout.chat ?? (width-sidebar)*.4,200,Math.max(200,width-sidebar-402));
      this.style.setProperty('--sidebar-size',sidebar+'px'); this.style.setProperty('--chat-size',chat+'px');
      this.dataset.sidebarCollapsed = String(Boolean(this.layout.sidebarCollapsed)); this.dataset.filesCollapsed = String(Boolean(this.layout.filesCollapsed)); files.dataset.explorerCollapsed = String(Boolean(this.layout.explorerCollapsed));
      const available = files.clientWidth || Math.max(400,width-sidebar-chat-2), explorer = clamp(this.layout.explorer ?? available*.32,120,Math.max(120,Math.min(600,available-161)));
      files.style.setProperty('--explorer-size',explorer+'px');
      for (const [panel,size,min,max] of [['sidebar',sidebar,140,400],['chat',chat,200,Math.max(200,width-sidebar-402)],['explorer',explorer,120,Math.max(120,available-161)]]) {
        const splitter = this.querySelector('.workspace-separator[data-panel='+panel+']'); splitter.setAttribute('aria-valuenow',String(Math.round(size))); splitter.setAttribute('aria-valuemin',String(min)); splitter.setAttribute('aria-valuemax',String(Math.round(max)));
        if (this.layout[panel] !== undefined && (panel === 'explorer'?window.innerWidth>650:window.innerWidth>950) && !this.layout[panel+'Collapsed']) this.layout[panel] = size;
      }
      for (const panel of ['sidebar','files','explorer']) {
        const button = panel === 'explorer' ? files.explorerToggle : this.querySelector(panel === 'files'?'.toggle-files':'.toggle-sidebar'), collapsed = Boolean(this.layout[panel+'Collapsed']);
        button.title = (collapsed?'展开':'折叠')+{sidebar:'任务侧栏',files:'文件工作区',explorer:'文件列表'}[panel]; button.setAttribute('aria-label',button.title); button.setAttribute('aria-pressed',String(!collapsed));
      }
      files.syncFrames();
      files.resizeTabs();
    }
    rememberPosition() {
      const files = this.querySelector('workspace-files'); files.saveScroll(); const tab = files.tabs.get(files.activeKey);
      const position = {listScrollTop:files.listScrollTop,scrollTop:tab?.scrollTop || 0,scrollLeft:tab?.scrollLeft || 0};
      this.positions.set(this.historyIndex,position); return position;
    }
    historyState() { return {workspace:apiBase,index:this.historyIndex,maximum:this.historyMaximumKnown?this.historyMaximum:undefined,guarded:this.historyGuard,route:this.route(),position:this.rememberPosition(),url:this.stateUrl()}; }
    persistTrees() {
      const files = this.querySelector('workspace-files');
      for (const [mode,view] of files.navigationViews) {
        if (!view.ready && !view.expanded.size) continue;
        const pages = new Map(view.pages);
        for (const [entry,count] of view.restorePages) pages.set(entry,Math.max(count,pages.get(entry) || 0));
        this.treeStates[mode] = {expanded:[...view.expanded].sort(),pages:[...pages].filter(([,count]) => count > 1),scrollTop:view.scrollTop || 0,query:view.query || '',filterScrollTop:view.filterScrollTop || 0,filterCollapsed:[...(view.filterCollapsed || [])]};
      }
      if (Object.keys(this.treeStates).length) try { window.localStorage?.setItem(this.treeStorageKey,JSON.stringify({v:1,trees:this.treeStates})); } catch {}
    }
    stateUrl() {
      const files = this.querySelector('workspace-files'), route = this.route(), url = new URL(apiBase), extra = {v:1}; files.saveScroll();
      if (route.pane !== 'files') url.searchParams.set('pane',route.pane);
      if (route.listMode !== 'files') url.searchParams.set('list',route.listMode);
      if (route.tab) {
        url.searchParams.set('entry',route.tab.path);
        url.searchParams.set('tab',route.tab.id);
        if (route.tab.kind !== 'file') url.searchParams.set('kind',route.tab.kind);
        if (route.tab.mode !== 'all') url.searchParams.set('mode',route.tab.mode);
        if (route.tab.original) url.searchParams.set('original',route.tab.original);
        if (route.view !== 'content') url.searchParams.set('view',route.view);
      } else if (route.view !== 'list') url.searchParams.set('view',route.view);
      const tabs = [...files.tabs.values()].map(tab => {
        const value = {id:tab.key,path:tab.path};
        if (tab.kind !== 'file') value.kind = tab.kind;
        if (tab.mode !== 'all') value.mode = tab.mode;
        if (tab.original) value.original = tab.original;
        if (tab.scrollTop > 0) value.scrollTop = tab.scrollTop;
        if (tab.scrollLeft > 0) value.scrollLeft = tab.scrollLeft;
        if (tab.hash) value.hash = tab.hash;
        if (tab.requestedHash) value.requestedHash = tab.requestedHash;
        return value;
      });
      if (tabs.length !== (route.tab?1:0) || tabs.some(tab => tab.scrollTop || tab.scrollLeft || tab.hash || tab.requestedHash)) extra.tabs = tabs;
      if (files.recentTabs.length > 1) extra.recentTabs = files.recentTabs;
      const trees = {};
      for (const [mode,view] of files.navigationViews) {
        if (view.query) trees[mode] = {query:view.query};
      }
      if (Object.keys(trees).length) extra.trees = trees;
      const scroll = {};
      for (const [name,selector] of [['tasks','workspace-task-list'],['chat','.chat-body'],['composer','workspace-chat textarea'],['tabs','.file-tabs']]) {
        const node = this.querySelector(selector); if (node.clientHeight > 0) this.paneScrollPositions.set(node,{top:Math.max(0,node.scrollTop || 0),left:Math.max(0,node.scrollLeft || 0)});
        const position = this.paneScrollPositions.get(node); if (position && (position.top || position.left)) scroll[name] = [position.top,position.left];
      }
      if (Object.keys(scroll).length) extra.scroll = scroll;
      if (Object.keys(this.layout).length) extra.layout = this.layout;
      if (Object.keys(extra).length > 1) url.hash = 'workspace='+encodeURIComponent(JSON.stringify(extra));
      return url.toString();
    }
    queuePersist = () => {
      if (this.restoring || this.navigating) return;
      clearTimeout(this.persistTimer); this.persistTimer = setTimeout(() => { if (this.isConnected) this.persistHistory(); },200);
    };
    persistHistory = event => {
      if (this.historyTraversal?.skipping) return;
      if (event && window.history.state?.workspace !== apiBase) return;
      clearTimeout(this.persistTimer); const state = this.historyState(), url = state.url;
      this.persistTrees();
      if (window.history.state?.workspace !== apiBase || window.history.state.url !== url || window.history.state.index !== this.historyIndex) window.history.replaceState(state,'',url);
      this.syncedUrl = url; this.historyRoutes.set(this.historyIndex,state.route); this.updateNavigation();
    };
    navigate(action, replace = false) {
      if (this.navigating || this.restoring) { action(); return; }
      this.finishHistoryTraversal();
      const before = JSON.stringify(this.route()); this.persistHistory();
      this.navigating = true; try { action(); } finally { this.navigating = false; }
      const changed = before !== JSON.stringify(this.route());
      if (changed && !replace) {
        this.historyIndex++; this.historyMaximum = this.historyIndex; this.historyMaximumKnown = true;
        for (const index of this.historyRoutes.keys()) if (index >= this.historyIndex) this.historyRoutes.delete(index);
        const state = this.historyState(), url = state.url; window.history.pushState(state,'',url); this.syncedUrl = url;
        this.historyRoutes.set(this.historyIndex,state.route); this.updateNavigation();
      }
      else this.persistHistory();
    }
    updateNavigation() {
      const files = this.querySelector('workspace-files'), current = files.tabs.get(files.activeKey);
      const available = direction => {
        if (!current) return false;
        if (direction < 0 && this.historyIndex === 0) return current.kind === 'web' && this.historyGuard;
        // Cross-origin frames do not expose their own Back/Forward boundaries.
        if (current.kind === 'web' || direction > 0 && !this.historyMaximumKnown) return true;
        const count = direction < 0 ? this.historyIndex : this.historyMaximum-this.historyIndex;
        let known = 0;
        for (const [index,route] of this.historyRoutes) if (direction < 0 ? index >= 0 && index < this.historyIndex : index > this.historyIndex && index <= this.historyMaximum) {
          known++;
          if (route.pane === 'files' && route.view === 'content' && route.tab && files.tabs.has(route.tab.id)) return true;
        }
        return known < count;
      };
      files.navigationBack.disabled = !available(-1); files.navigationForward.disabled = !available(1);
    }
    goBack() { this.traverseHistory(-1); }
    traverseHistory(direction) {
      const files = this.querySelector('workspace-files'), current = files.tabs.get(files.activeKey);
      this.updateNavigation(); if (!current || (direction < 0 ? files.navigationBack : files.navigationForward).disabled) return;
      files.revealActiveTab(); this.persistHistory();
      if (direction < 0 && this.historyIndex === 0 && (!this.historyGuard || current?.kind !== 'web')) return;
      this.stepHistory(direction,true,false);
    }
    finishHistoryTraversal() { clearTimeout(this.historyTimer); this.historyTraversal = undefined; this.updateNavigation(); }
    stepHistory(direction, local, skipping) {
      clearTimeout(this.historyTimer); const index = window.history.state?.index, traversal = this.historyTraversal = {direction,local,skipping};
      this.updateNavigation();
      // Native history has no completion event for a no-op or child-only traversal.
      this.historyTimer = setTimeout(() => {
        if (this.historyTraversal !== traversal) return;
        if (skipping && window.history.state?.workspace === apiBase && window.history.state.index === index) this.stepHistory(-direction,local,true);
        else this.finishHistoryTraversal();
      },250);
      window.history.go(direction);
    }
    restoreUrl(merge, position, href, local = false) {
      this.restoring = true;
      try {
        const files = this.querySelector('workspace-files');
        const resolveId = (kind,path) => {
          const view = kind+':'+path;
          if (files.views.get(files.activeKey)?.has(view)) return files.activeKey;
          for (const [key,views] of files.views) if (files.tabs.has(key) && views.has(view)) return key;
        };
        let saved;
        try { saved = readUrlState(href,merge?resolveId:undefined); }
        catch (error) {
          const notice = element('div','无法还原链接中的页面状态：'+error.message+' 已返回文件列表。','workspace-notice'); notice.setAttribute('role','status'); this.querySelector('.workspace-layout').before(notice);
          saved = {route:{pane:'files',listMode:'files',view:'list',tab:null},tabs:[],trees:{},scroll:{}};
        }
        const activeKey = saved.route.tab?.id;
        if (merge) this.historyRoutes.set(window.history.state.index,{...saved.route});
        if (merge && (saved.route.tab && !files.tabs.has(activeKey) || local && (!saved.route.tab || saved.route.pane !== 'files' || saved.route.view !== 'content'))) return false;
        if (merge) {
          const tab = saved.tabs.find(tab => tab.id === activeKey), previous = files.tabs.get(activeKey);
          if (tab) {
            if (files.activeKey === activeKey && (previous.path !== tab.path || previous.kind !== tab.kind || previous.mode !== tab.mode || previous.original !== tab.original)) files.renderedKey = undefined;
            files.tabs.set(activeKey,Object.assign(files.tabView(activeKey,tab.path,tab.kind,tab.original),tab));
          }
          if (local) saved.route.listMode = files.listMode;
        } else {
          this.layout = saved.layout || {}; this.applyLayout();
          files.tabs = new Map(saved.tabs.map(tab => [tab.id,Object.assign(files.tabView(tab.id,tab.path,tab.kind,tab.original),tab)])); files.recentTabs = saved.recentTabs || [];
          const trees = {};
          for (const mode of ['files','changes']) {
            const value = this.treeStates[mode] || {}, query = saved.trees[mode]?.query || '';
            trees[mode] = {...value,query,...(query !== (value.query || '')?{filterCollapsed:[],filterScrollTop:0}:{})};
          }
          files.restoreTrees(trees); const view = files.navigationView(files.listMode); files.listScrollTop = (view.query?view.filterScrollTop:view.scrollTop) || 0;
        }
        if (merge) for (const node of this.querySelectorAll('workspace-task-list,.chat-body,workspace-chat textarea,.file-tabs')) if (node.clientHeight > 0) this.paneScrollPositions.set(node,{top:Math.max(0,node.scrollTop || 0),left:Math.max(0,node.scrollLeft || 0)});
        this.selectPane(saved.route.pane);
        const tree = files.navigationView(saved.route.listMode);
        const active = files.tabs.get(activeKey), target = {...(position || {listScrollTop:(tree?.query?tree.filterScrollTop:tree?.scrollTop) || 0,scrollTop:active?.scrollTop || 0,scrollLeft:active?.scrollLeft || 0})};
        if (merge) { const view = files.navigationView(saved.route.listMode); target.listScrollTop = (view.query?view.filterScrollTop:view.scrollTop) || 0; }
        files.restoreView(saved.route,target);
        if (!merge) for (const [name,selector] of [['tasks','workspace-task-list'],['chat','.chat-body'],['composer','workspace-chat textarea'],['tabs','.file-tabs']]) {
          const node = this.querySelector(selector), values = saved.scroll[name];
          if (values) { this.paneScrollPositions.set(node,{top:values[0],left:values[1]}); if (node === files.tabBar) files.scrollTabs(values[1]); if (node.clientHeight > 0) { node.scrollTop = values[0]; if (node !== files.tabBar) node.scrollLeft = values[1]; } }
        }
        if (merge) files.revealActiveTab();
        return true;
      }
      finally { this.restoring = false; }
    }
    historyChanged = event => {
      if (event.state?.workspace !== apiBase) { this.finishHistoryTraversal(); return; }
      const traversal = this.historyTraversal, direction = traversal?.direction || Math.sign(event.state.index-this.historyIndex) || -1, local = Boolean(traversal?.local);
      if (event.state.boundary) { this.stepHistory(local?-direction:direction,local,true); return; }
      if (event.state.index === this.historyIndex && window.location.href === this.syncedUrl) { this.finishHistoryTraversal(); this.querySelector('workspace-files').revealActiveTab(); this.persistHistory(); return; }
      const sameIndex = event.state.index === this.historyIndex; this.rememberPosition();
      if (this.restoreUrl(true,sameIndex?undefined:this.positions.get(event.state.index) || event.state.position,undefined,local)) {
        this.historyIndex = event.state.index; this.finishHistoryTraversal(); this.persistHistory();
      } else if (local && (direction < 0 && event.state.index <= 0 || direction > 0 && this.historyMaximumKnown && event.state.index >= this.historyMaximum)) this.stepHistory(-direction,local,true);
      else this.stepHistory(direction,local,true);
    };
    urlChanged = () => { if (window.location.href !== this.syncedUrl && window.history.state?.workspace === apiBase) this.historyChanged({state:window.history.state}); };
    statusChanged = event => {
      const status = this.querySelector('.workspace-status'); status.replaceChildren(icon(event.detail.repository?'branch':'lock'),element('span',event.detail.label)); status.title = event.detail.label;
    };
  }
  customElements.define('workspace-task-list',WorkspaceTaskList);
  customElements.define('workspace-chat',WorkspaceChat);
  customElements.define('workspace-files',WorkspaceFiles);
  customElements.define('agentbot-workspace',AgentBotWorkspace);
})();
