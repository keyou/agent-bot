(() => {
  const apiBase = document.body.dataset.workspaceUrl;
  const project = document.body.dataset.project;
  const root = document.body.dataset.root || '';
  const appBase = document.body.dataset.workspaceApp;
  const historyScope = appBase ? new URL(appBase,window.location.href).href : apiBase;
  const isWindowsRoot = base => /^[a-z]:/iu.test(base) || base.startsWith(String.fromCharCode(92));
  const projectPath = (value, base = root) => isWindowsRoot(base) ? value?.replaceAll('\\','/').toLowerCase() : value;
  const stored = key => { try { return JSON.parse(window.localStorage?.getItem(key) || 'null'); } catch { return null; } };
  const chatAnchor = value => value?.bottom === true ? {bottom:true} :
    typeof value?.turn === 'string' && value.turn.length <= 200 && Number.isSafeInteger(value.offset) && Math.abs(value.offset) < 10_000_000
      ? {turn:value.turn,offset:value.offset} : undefined;
  const put = (key,value) => { try { window.localStorage?.setItem(key,JSON.stringify(value)); } catch {} };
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
  const addressTarget = value => {
    if (/^https?:/iu.test(value)) return webAddress(value);
    if (!value.startsWith('//') && /^file:|^[a-z]:[\\/]|^[\\/]/iu.test(value)) throw new Error('未找到对应的项目文件，请输入 HTTP / HTTPS 网址。');
    const authority = value.replace(/^\/\//u,'').split(/[/?#]/u)[0], host = authority.replace(/:[0-9]+$/u,'');
    const local = /^localhost$|[.]localhost$|^\[[a-f0-9:]+\]$|^[0-9]+(?:[.][0-9]+){3}$/iu.test(host);
    return webAddress((local?'http://':'https://')+value.replace(/^\/\//u,''));
  };
  const fileAddress = (value, root) => {
    const windowsRoot = isWindowsRoot(root);
    if (/^https?:|^\/\//iu.test(value) || /^[^\s/\\:@]+:[0-9]+(?:[/?#]|$)|^\[[a-f0-9:]+\](?::[0-9]+)?(?:[/?#]|$)/iu.test(value)) return;
    if (/^[a-z][a-z0-9+.-]*:/iu.test(value) && !/^file:|^[a-z]:[\\/]/iu.test(value)) throw new Error('仅支持项目文件或 HTTP / HTTPS 网址。');
    const hashIndex = value.indexOf('#'), hash = hashIndex < 0?undefined:value.slice(hashIndex);
    let path = hashIndex < 0?value:value.slice(0,hashIndex);
    if (/^file:/iu.test(path)) { const url = new URL(path); if (url.host && url.host !== 'localhost') throw new Error('仅支持项目内的本地文件。'); path = decodeURIComponent(url.pathname).replace(/^\/([a-z]:)/iu,'$1'); }
    path = path.replaceAll('\\','/'); const base = root.replaceAll('\\','/').replace(/\/$/u,'');
    if (/^[a-z]:|^\//iu.test(path)) {
      if (!projectPath(path,root).startsWith(projectPath(base,root)+'/')) throw new Error('文件必须位于当前项目目录内。'); path = path.slice(base.length+1);
    }
    relativePath(path,true); if (windowsRoot && /[<>:"|?*]/u.test(path)) return; const trailing = path.endsWith('/'); path = path.split('/').filter(part => part && part !== '.').join('/'); if (trailing && path) path += '/';
    return {path,hash,literal:hash && !/^file:/iu.test(value) && (!windowsRoot || !/[<>:"|?*]/u.test(path+hash))?path+hash:undefined};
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
    new: '<rect x="3" y="3" width="18" height="18" rx="2.5"/><path d="M3 8h18M7 5.5h.01M10 5.5h.01"/>',
    sidebar: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/>',
    explorer: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M15 3v18"/>',
    web: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a17 17 0 0 1 0 18 17 17 0 0 1 0-18Z"/>',
    terminal: '<rect x="2" y="3" width="20" height="18" rx="2"/><path d="m6 8 4 4-4 4M13 16h5"/>',
    external: '<path d="M14 3h7v7M21 3 10 14M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5"/>',
    locate: '<circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>',
    'file-javascript': '<g stroke="none"><g transform="matrix(0.5 0 0 0.5 3 -16)"><g><path fill="currentColor" stroke="none" d="M 12.65625 59.96094 Q 12.65625 64.94141 10.1953125 67.70508 Q 7.734375 70.46875 3.6328125 70.46875 Q 1.7187501 70.46875 0.48828125 70.01953 L 0.48828125 65.64453 Q 1.6015626 66.40625 3.359375 66.40625 Q 8.0078125 66.40625 8.0078125 59.21875 L 8.0078125 41.992188 L 12.65625 41.992188 L 12.65625 59.96094 Z M 18.027344 68.88672 L 18.027344 64.10156 Q 18.671875 64.6875 19.560547 65.15625 Q 20.449219 65.625 21.445313 65.947266 Q 22.441406 66.26953 23.437498 66.44531 Q 24.433596 66.62109 25.27344 66.62109 Q 28.203125 66.62109 29.638672 65.64453 Q 31.074219 64.66797 31.074219 62.812496 Q 31.074219 61.816406 30.595705 61.083984 Q 30.117188 60.351566 29.257813 59.746094 Q 28.398438 59.140625 27.236328 58.58398 Q 26.074219 58.027348 24.746094 57.421875 Q 23.320313 56.660156 22.089844 55.878906 Q 20.859375 55.097656 19.951172 54.15039 Q 19.042969 53.203125 18.52539 52.01172 Q 18.007813 50.820313 18.007813 49.21875 Q 18.007813 47.246094 18.896484 45.791016 Q 19.785156 44.335938 21.240234 43.38867 Q 22.69531 42.441406 24.550781 41.98242 Q 26.406248 41.523438 28.339842 41.523438 Q 32.734375 41.523438 34.746094 42.51953 L 34.746094 47.109375 Q 32.36328 45.39062 28.613281 45.39062 Q 27.578125 45.39062 26.552734 45.585934 Q 25.527344 45.781246 24.716797 46.230465 Q 23.90625 46.679684 23.398438 47.382816 Q 22.890623 48.085938 22.890623 49.08203 Q 22.890623 50.01953 23.28125 50.703125 Q 23.671875 51.386723 24.423828 51.953125 Q 25.175783 52.51953 26.259766 53.05664 Q 27.34375 53.59375 28.769531 54.218754 Q 30.234375 54.98047 31.533201 55.820313 Q 32.83203 56.660156 33.81836 57.67578 Q 34.804688 58.691406 35.38086 59.931644 Q 35.95703 61.171875 35.95703 62.753906 Q 35.95703 64.88281 35.097656 66.34766 Q 34.23828 67.8125 32.783203 68.73047 Q 31.328125 69.64844 29.433596 70.05859 Q 27.539063 70.46875 25.429688 70.46875 Q 24.72656 70.46875 23.701172 70.36133 Q 22.675781 70.25391 21.601563 70.04883 Q 20.527344 69.84375 19.570313 69.55078 Q 18.613281 69.25781 18.027344 68.88672 Z" /></g></g></g>',
    'file-typescript': '<g stroke="none"><g transform="matrix(0.46511627906976744 0 0 0.46511627906976744 2 -14.046511627906975)"><g><path fill="currentColor" stroke="none" d="M 21.425781 45.9375 L 13.378907 45.9375 L 13.378907 70 L 8.730469 70 L 8.730469 45.9375 L 0.70312494 45.9375 L 0.70312494 41.992188 L 21.425781 41.992188 L 21.425781 45.9375 Z M 24.238283 68.88672 L 24.238283 64.10156 Q 24.882813 64.6875 25.771484 65.15625 Q 26.660158 65.625 27.65625 65.947266 Q 28.652344 66.26953 29.648438 66.44531 Q 30.644531 66.62109 31.484375 66.62109 Q 34.414063 66.62109 35.84961 65.64453 Q 37.285156 64.66797 37.285156 62.812496 Q 37.285156 61.816406 36.80664 61.083984 Q 36.328125 60.351566 35.46875 59.746094 Q 34.609375 59.140625 33.447266 58.58398 Q 32.285156 58.027348 30.957031 57.421875 Q 29.531252 56.660156 28.300781 55.878906 Q 27.070313 55.097656 26.16211 54.15039 Q 25.253906 53.203125 24.736328 52.01172 Q 24.21875 50.820313 24.21875 49.21875 Q 24.21875 47.246094 25.107422 45.791016 Q 25.996094 44.335938 27.451172 43.38867 Q 28.90625 42.441406 30.761717 41.98242 Q 32.617188 41.523438 34.55078 41.523438 Q 38.945313 41.523438 40.95703 42.51953 L 40.95703 47.109375 Q 38.57422 45.39062 34.82422 45.39062 Q 33.789063 45.39062 32.76367 45.585934 Q 31.738281 45.781246 30.927734 46.230465 Q 30.117188 46.679684 29.609375 47.382816 Q 29.101563 48.085938 29.101563 49.08203 Q 29.101563 50.01953 29.492188 50.703125 Q 29.882813 51.386723 30.634766 51.953125 Q 31.386719 52.51953 32.470703 53.05664 Q 33.554688 53.59375 34.98047 54.218754 Q 36.445313 54.98047 37.74414 55.820313 Q 39.04297 56.660156 40.029297 57.67578 Q 41.015625 58.691406 41.591797 59.931644 Q 42.16797 61.171875 42.16797 62.753906 Q 42.16797 64.88281 41.308594 66.34766 Q 40.44922 67.8125 38.99414 68.73047 Q 37.539063 69.64844 35.64453 70.05859 Q 33.75 70.46875 31.640625 70.46875 Q 30.9375 70.46875 29.91211 70.36133 Q 28.88672 70.25391 27.8125 70.04883 Q 26.738281 69.84375 25.78125 69.55078 Q 24.824217 69.25781 24.238283 68.88672 Z" /></g></g></g>',
    'file-cpp': '<g stroke="none"><g transform="matrix(0.5333333333333333 0 0 0.5333333333333333 1.8000000000000007 -17.866666666666667)"><g><path fill="currentColor" stroke="none" d="M 22.988281 68.828125 Q 19.824219 70.46875 15.1171875 70.46875 Q 9.0234375 70.46875 5.3515625 66.62109 Q 1.6796875 62.773438 1.6796875 56.523438 Q 1.6796875 49.804688 5.8105464 45.664063 Q 9.941406 41.523438 16.25 41.523438 Q 20.3125 41.523438 22.988281 42.67578 L 22.988281 47.285156 Q 20.15625 45.60547 16.738281 45.60547 Q 12.187499 45.60547 9.365234 48.515625 Q 6.5429688 51.42578 6.5429688 56.289066 Q 6.5429688 60.91797 9.1796875 63.66211 Q 11.816405 66.40625 16.113281 66.40625 Q 20.078125 66.40625 22.988281 64.53125 L 22.988281 68.828125 Z" /></g></g><path d="M16.3 10.2v4.2m-1.45-2.1h2.9M21.3 10.2v4.2m-1.45-2.1h2.9" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" opacity="1" /></g>',
    'file-cpp-header': '<g stroke="none"><g transform="matrix(0.5172413793103449 0 0 0.5172413793103449 2.249999999999999 -16.70689655172414)"><g><path fill="currentColor" stroke="none" d="M 25.957031 70 L 21.289063 70 L 21.289063 57.851563 L 8.105469 57.851563 L 8.105469 70 L 3.4570313 70 L 3.4570313 41.992188 L 8.105469 41.992188 L 8.105469 53.769535 L 21.289063 53.769535 L 21.289063 41.992188 L 25.957031 41.992188 L 25.957031 70 Z" /></g></g><path d="M19 8h3M19 12h3" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" opacity="0.7" /></g>',
    'file-python': '<g stroke="none"><path fill="currentColor" fill-rule="evenodd" d="M11.85 2.25c-3.33 0-4.83 1.02-4.83 3.15v1.48h5.18v1.14H5.31C2.86 8.02 1.9 9.73 1.9 12.87c0 3.02 1.08 4.65 3.38 4.65h1.33v-2.65c0-2.49 1.71-4.02 4.23-4.02h3.31c2.28 0 3.67-1.14 3.67-3.41V5.47c0-2.15-1.81-3.22-5.97-3.22Z M10.28 4.76a.86.86 0 1 1-1.72 0 .86.86 0 0 1 1.72 0Z"/><path fill="var(--file-icon-secondary,#f2be3a)" fill-rule="evenodd" transform="rotate(180 12 12)" d="M11.85 2.25c-3.33 0-4.83 1.02-4.83 3.15v1.48h5.18v1.14H5.31C2.86 8.02 1.9 9.73 1.9 12.87c0 3.02 1.08 4.65 3.38 4.65h1.33v-2.65c0-2.49 1.71-4.02 4.23-4.02h3.31c2.28 0 3.67-1.14 3.67-3.41V5.47c0-2.15-1.81-3.22-5.97-3.22Z M10.28 4.76a.86.86 0 1 1-1.72 0 .86.86 0 0 1 1.72 0Z"/></g>',
    'file-go': '<g stroke="none"><g transform="matrix(0.32142857142857145 0 0 0.32142857142857145 4.678571428571429 -6.000000000000001)"><g><path fill="currentColor" stroke="none" d="M 25.3125 68.08594 Q 20.9375 70.46875 15.566406 70.46875 Q 9.355469 70.46875 5.5078125 66.60156 Q 1.6601564 62.73438 1.6601564 56.367188 Q 1.6601564 49.86328 5.8691406 45.69336 Q 10.078125 41.523438 16.5625 41.523438 Q 21.230469 41.523438 24.414063 42.890625 L 24.414063 47.67578 Q 21.191406 45.527344 16.738281 45.527344 Q 12.265626 45.527344 9.404297 48.476566 Q 6.5429688 51.42578 6.5429688 56.11328 Q 6.5429688 60.937496 9.003906 63.70117 Q 11.464844 66.46484 15.683595 66.46484 Q 18.574219 66.46484 20.683594 65.35156 L 20.683594 58.691406 L 14.785156 58.691406 L 14.785156 54.785156 L 25.3125 54.785156 L 25.3125 68.08594 Z M 42.890625 70.46875 Q 36.835938 70.46875 33.19336 66.54297 Q 29.550781 62.617184 29.550781 56.328125 Q 29.550781 49.570313 33.26172 45.546875 Q 36.972656 41.523438 43.339844 41.523438 Q 49.23828 41.523438 52.841793 45.429688 Q 56.445313 49.335938 56.445313 55.644535 Q 56.445313 62.5 52.753906 66.484375 Q 49.062504 70.46875 42.890625 70.46875 Z M 43.10547 45.60547 Q 39.257813 45.60547 36.845703 48.476566 Q 34.433594 51.347656 34.433594 56.035152 Q 34.433594 60.703125 36.777344 63.554688 Q 39.121094 66.40625 42.910156 66.40625 Q 46.933598 66.40625 49.257816 63.691406 Q 51.582027 60.976563 51.582027 56.093754 Q 51.582027 51.07422 49.32617 48.339844 Q 47.07031 45.60547 43.10547 45.60547 Z" /></g></g><path d="M1.5 8h2M.5 12h2M1.5 16h2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" opacity="1" /></g>',
    'file-rust': '<g stroke="none"><path fill="currentColor" fill-rule="evenodd" d="M20.18 9.34L21.88 9.90L21.88 14.10L20.18 14.66L19.66 15.90L20.47 17.50L17.50 20.47L15.90 19.66L14.66 20.18L14.10 21.88L9.90 21.88L9.34 20.18L8.10 19.66L6.50 20.47L3.53 17.50L4.34 15.90L3.82 14.66L2.12 14.10L2.12 9.90L3.82 9.34L4.34 8.10L3.53 6.50L6.50 3.53L8.10 4.34L9.34 3.82L9.90 2.12L14.10 2.12L14.66 3.82L15.90 4.34L17.50 3.53L20.47 6.50L19.66 8.10Z M18.8 12a6.8 6.8 0 1 0-13.6 0a6.8 6.8 0 1 0 13.6 0Z" /><g transform="matrix(0.3793103448275862 0 0 0.3793103448275862 6.5 -9.051724137931034)"><g><path fill="currentColor" stroke="none" d="M 25.097656 70 L 19.667969 70 L 15.1953125 62.5 Q 14.589843 61.464844 14.013672 60.73242 Q 13.4375 60 12.841797 59.53125 Q 12.246094 59.062504 11.542969 58.847656 Q 10.839844 58.632813 9.9609375 58.632813 L 8.0859375 58.632813 L 8.0859375 70 L 3.4570313 70 L 3.4570313 41.992188 L 12.675781 41.992188 Q 14.6484375 41.992188 16.308594 42.460938 Q 17.96875 42.929688 19.199219 43.87695 Q 20.429688 44.82422 21.123047 46.240234 Q 21.816406 47.65625 21.816406 49.55078 Q 21.816406 51.035156 21.376953 52.27539 Q 20.9375 53.51563 20.126953 54.48242 Q 19.316406 55.449223 18.173828 56.132813 Q 17.03125 56.816406 15.605468 57.187504 L 15.605468 57.26562 Q 16.367188 57.695313 16.933594 58.21289 Q 17.5 58.73047 18.007813 59.277344 Q 18.515625 59.82422 19.013672 60.517574 Q 19.511719 61.210938 20.117188 62.128906 L 25.097656 70 Z M 8.0859375 45.76172 L 8.0859375 54.863285 L 11.953125 54.863285 Q 13.027344 54.863285 13.935547 54.53125 Q 14.84375 54.19922 15.507813 53.574223 Q 16.171875 52.94922 16.542969 52.05078 Q 16.914063 51.152344 16.914063 50.03906 Q 16.914063 48.027348 15.644531 46.89453 Q 14.375 45.76172 11.992187 45.76172 L 8.0859375 45.76172 Z" /></g></g></g>',
    'file-markdown': '<g stroke="none"><g transform="matrix(0.41935483870967744 0 0 0.41935483870967744 0.24193548387096775 -11.2741935483871)"><g><path fill="currentColor" stroke="none" d="M 33.535156 70 L 28.925781 70 L 28.925781 51.875 Q 28.925781 49.648434 29.199219 46.425777 L 29.121094 46.425777 Q 28.691408 48.26172 28.359375 49.062504 L 20 70 L 16.796875 70 L 8.417969 49.21875 Q 8.066406 48.30078 7.6757813 46.425777 L 7.5976563 46.425777 Q 7.7539067 48.10547 7.7539067 51.914063 L 7.7539067 70 L 3.4570313 70 L 3.4570313 41.992188 L 10 41.992188 L 17.363281 60.64453 Q 18.203125 62.79297 18.457031 63.847656 L 18.554688 63.847656 Q 19.277344 61.64063 19.726563 60.566406 L 27.226563 41.992188 L 33.535156 41.992188 L 33.535156 70 Z" /></g></g><path d="M19.4 5v14m-2.8-2.8 2.8 2.8 2.8-2.8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" opacity="1" /></g>',
    'file-json': '<g stroke="none"><path d="M8.5 3H7.4C6 3 5.2 4 5.2 5.4v3.3c0 1.8-1.1 3.3-3.2 3.3 2.1 0 3.2 1.5 3.2 3.3v3.3C5.2 20 6 21 7.4 21h1.1M15.5 3h1.1c1.4 0 2.2 1 2.2 2.4v3.3c0 1.8 1.1 3.3 3.2 3.3-2.1 0-3.2 1.5-3.2 3.3v3.3c0 1.4-.8 2.4-2.2 2.4h-1.1" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" opacity="1" /><circle cx="12" cy="9" r=".8" fill="currentColor" /><circle cx="12" cy="15" r=".8" fill="currentColor" /></g>',
    'file-html': '<g stroke="none"><path d="M4 3h16l-1.5 17L12 22l-6.5-2L4 3Z" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round"/><path d="M7.5 7h8.9l-.2 2H9.8l.15 2.1h6.1l-.55 6.2L12 18.4l-3.7-1.05-.25-2.65h2.1l.12 1.08 1.74.48 1.7-.5 .2-2.6H8.25L7.5 7Z" fill="currentColor"/></g>',
    'file-style': '<g stroke="none"><g transform="matrix(0.6296296296296297 0 0 0.6296296296296297 4.759259259259259 -22.314814814814817)"><g><path fill="currentColor" stroke="none" d="M 22.851564 49.511723 L 22.246094 52.246094 L 17.8125 52.246094 L 16.679688 57.63672 L 21.523438 57.63672 L 20.839844 60.371094 L 16.113281 60.371094 L 14.511719 67.59766 L 11.40625 67.59766 L 12.96875 60.371094 L 8.2421875 60.371094 L 6.71875 67.59766 L 3.6132813 67.59766 L 5.1367188 60.371094 L 0.6640625 60.371094 L 1.2109375 57.63672 L 5.7421875 57.63672 L 6.8164063 52.246094 L 2.0507813 52.246094 L 2.6171875 49.511723 L 7.382813 49.511723 L 8.9453125 41.992188 L 12.089843 41.992188 L 10.546875 49.511723 L 15.2734375 49.511723 L 16.875 41.992188 L 19.960938 41.992188 L 18.398438 49.511723 L 22.851564 49.511723 Z M 14.7265625 52.246094 L 9.9609375 52.246094 L 8.7890625 57.63672 L 13.574218 57.63672 L 14.7265625 52.246094 Z" /></g></g></g>',
    'file-config': '<g stroke="none"><path d="M3 6h3.4m3.2 0H21M3 12h11.4m3.2 0H21M3 18h5.4m3.2 0H21" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" opacity="1" /><path d="M6.4 4h3.2v4h-3.2Z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" /><path d="M14.4 10h3.2v4h-3.2Z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" /><path d="M8.4 16h3.2v4h-3.2Z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" /></g>',
    'file-shell': '<g stroke="none"><path d="M12.2 6.6c-1.2-1.1-2.8-1.4-4.1-1-1.7.5-2.4 2-1.5 3.2.8 1 2.3 1.4 3.7 1.9 1.8.6 3 1.3 2.8 3-.3 1.9-2.6 2.7-4.5 2.1-1-.3-1.8-.7-2.4-1.4M9.8 3.5v15.5" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/><path d="M15.8 18h5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></g>',
    'file-image': '<g stroke="none"><rect x="2.7" y="4.5" width="18.6" height="15.5" rx="1.4" fill="none" stroke="currentColor" stroke-width="1.5" /><circle cx="8" cy="9.5" r="1.4" fill="currentColor" /><path d="m4 18 5-5 4 4 3-5 4 6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" opacity="1" /></g>',
    'file-pdf': '<g stroke="none"><path d="M7.5 17.5c2-3.7 3.8-8.7 4-12 .1-3.3-2.2-3.6-2.4-1.2-.4 5.2 4.5 10 8.8 11.1 4.1 1 5-.8 2.5-1.4-4.2-1.1-11.7.7-15.9 3.3-3.8 2.4-3.8 4.3-1.7 3.9 1.3-.3 2.8-2 4.7-5.7" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" opacity="1" /></g>',
    'file-archive': '<g stroke="none"><path d="M9 3.5h6V8H9ZM12 8v13M9 11h3m0 3h3M9 17h3m0 3h3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" opacity="1" /></g>',
    'file-database': '<g stroke="none"><ellipse cx="12" cy="5" rx="8" ry="3" fill="none" stroke="currentColor" stroke-width="1.5" /><path d="M4 5v13c0 4 16 4 16 0V5M4 11c0 4 16 4 16 0" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" opacity="1" /></g>',
    'file-git': '<g stroke="none"><path d="M7 6v12m0-10 8.4 6.4" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" opacity="1" /><circle cx="7" cy="4" r="2" fill="none" stroke="currentColor" stroke-width="1.5" /><circle cx="7" cy="20" r="2" fill="none" stroke="currentColor" stroke-width="1.5" /><circle cx="17" cy="16" r="2" fill="none" stroke="currentColor" stroke-width="1.5" /></g>',
    'file-package': '<g stroke="none"><path d="m12 2.5 8.5 4.7v9.6L12 21.5l-8.5-4.7V7.2L12 2.5m-8.5 4.7 8.5 4.7 8.5-4.7M12 11.9v9.6m-4.2-16.7 8.5 4.7v4.6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" opacity="1" /></g>',
    'file-docker': '<g stroke="none"><path fill="currentColor" fill-rule="evenodd" d="M2 12.5h15.7c1-2.1 3-2.9 4.7-2.1-.2 2.2-1.8 3.9-3.6 4.2-1.4 4.8-6 6.3-10.4 5.8-3.3-.4-5.9-2.6-6.4-7.9Zm14.5 1.2a.7.7 0 1 0 0 1.4.7.7 0 0 0 0-1.4Z" /><rect x="5.2" y="8.7" width="2.4" height="2.4" rx=".25" fill="currentColor" /><rect x="8.3" y="8.7" width="2.4" height="2.4" rx=".25" fill="currentColor" /><rect x="11.4" y="8.7" width="2.4" height="2.4" rx=".25" fill="currentColor" /><rect x="14.5" y="8.7" width="2.4" height="2.4" rx=".25" fill="currentColor" /><rect x="8.3" y="5.5" width="2.4" height="2.4" rx=".25" fill="currentColor" /><rect x="11.4" y="5.5" width="2.4" height="2.4" rx=".25" fill="currentColor" /></g>',
    'file-code': '<g stroke="none"><path d="m8 6-6 6 6 6m8-12 6 6-6 6m-2-15-4 18" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" opacity="1" /></g>',
    'file-file': '<g stroke="none"><path d="M14.5 2.5H6A1.5 1.5 0 0 0 4.5 4v16A1.5 1.5 0 0 0 6 21.5h12A1.5 1.5 0 0 0 19.5 20V7.5l-5-5v5h5M8 12h8M8 16h6" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" opacity="1" /></g>',
    'file-cmake': '<g stroke="none"><path d="M11.65 2.7 2.3 21.1 10.05 17.15Z" fill="currentColor"/><path d="m12.75 2.7 9 18.4-7.4-5.35Z" fill="var(--file-icon-secondary,#e36357)"/><path d="m11.5 11.6-3.2 7.1 11.75 2.5-6.35-5.6Z" fill="var(--file-icon-tertiary,#53b783)"/></g>',
    'file-make': '<g stroke="none"><g transform="rotate(-38 12 12)"><path d="M4.7 4.3h9.8l4.8 2.2-2.1 2.5-3.7-.7H9.6L7.5 9H4.7V4.3Z" fill="currentColor"/><rect x="9.5" y="8" width="3.5" height="13" rx=".8" fill="currentColor"/><path d="M10.5 16.8h1.5" fill="none" stroke="var(--file-icon-secondary,#f7d999)" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"/></g></g>',
    'file-gn': '<g stroke="none"><g transform="translate(0 -1.5)"><path d="M11.1 8.4v9.2c0 2.9-1.6 4.1-4.3 4.1-1.5 0-2.6-.4-3.4-1.1M11.1 11.7a3.75 3.75 0 1 1-7.5 0 3.75 3.75 0 0 1 7.5 0M15 7.9v10.2M15 11.1c0-2 1.3-3.4 3.4-3.4 2.2 0 3.4 1.5 3.4 3.5v6.9" fill="none" stroke="currentColor" stroke-width="2.05" stroke-linecap="round" stroke-linejoin="round"/></g></g>',
    'file-ninja': '<g stroke="none"><path fill="currentColor" fill-rule="evenodd" d="M12 2.5l2.1 6.25 7.4 3.25-6.25 2.1L12 21.5l-2.1-6.25L2.5 12l6.25-2.1L12 2.5Z M13.7 12a1.7 1.7 0 1 1-3.4 0 1.7 1.7 0 0 1 3.4 0Z"/></g>',
    'file-bazel': '<g stroke="none"><path d="m12 2.8 9.2 4.85L12 12.5 2.8 7.65Z" fill="currentColor"/><path d="m12 2.8 9.2 4.85L12 12.5Z" fill="var(--file-icon-secondary,#31a776)"/><path d="m2.8 11.3 9.2 4.85 9.2-4.85v4.2L12 20.35 2.8 15.5Z" fill="var(--file-icon-secondary,#31a776)"/><path d="m2.8 11.3 9.2 4.85v4.2L2.8 15.5Z" fill="currentColor"/></g>',
    'file-license': '<g stroke="none"><path d="M12 4v16M7 21h10M4.5 7.2h15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/><circle cx="12" cy="3.6" r="1.5" fill="currentColor"/><path d="m5 7.2-3 6.7m3-6.7 3 6.7m11-6.7-3 6.7m3-6.7 3 6.7" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/><path d="M1.7 13.7h6.6a3.3 3.3 0 0 1-6.6 0Zm14 0h6.6a3.3 3.3 0 0 1-6.6 0Z" fill="currentColor"/></g>',
    'file-agents': '<g stroke="none"><path d="M12 3.4v3.1M3.7 11.2H2v4.5h1.7m16.6-4.5H22v4.5h-1.7" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round"/><circle cx="12" cy="2.9" r="1.25" fill="currentColor"/><rect x="4.2" y="6.6" width="15.6" height="13.2" rx="3.2" fill="none" stroke="currentColor" stroke-width="1.65"/><rect x="7.5" y="10.4" width="2.3" height="3.2" rx="1.05" fill="currentColor"/><rect x="14.2" y="10.4" width="2.3" height="3.2" rx="1.05" fill="currentColor"/><path d="M9.2 16.7h5.6" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"/></g>',
    'file-readme': '<g stroke="none"><path d="M12 6.3C9.7 4.6 6.6 4.3 3.1 5v14.4c3.5-.7 6.6-.4 8.9 1.3 2.3-1.7 5.4-2 8.9-1.3V5c-3.5-.7-6.6-.4-8.9 1.3Zm0 0v14.4M6.1 9.1l3 .5m5.8 0 3-.5M6.1 12.6l3 .5m5.8 0 3-.5" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round"/></g>',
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
    const names = {dockerfile:'docker','docker-compose.yml':'docker','compose.yaml':'docker','.gitignore':'git','.gitattributes':'git','.gitmodules':'git','package.json':'package','package-lock.json':'package','npm-shrinkwrap.json':'package','yarn.lock':'package','pnpm-lock.yaml':'package','cargo.toml':'package','go.mod':'package','cmakelists.txt':'cmake',makefile:'make',gnumakefile:'make','makefile.am':'make','makefile.in':'make','.gn':'gn',build:'bazel','build.bazel':'bazel',workspace:'bazel','workspace.bazel':'bazel','module.bazel':'bazel','agents.md':'agents'};
    const extensions = {ts:'typescript',tsx:'typescript',mts:'typescript',cts:'typescript',js:'javascript',jsx:'javascript',mjs:'javascript',cjs:'javascript',py:'python',pyi:'python',pyw:'python',go:'go',rs:'rust',md:'markdown',markdown:'markdown',mdx:'markdown',mdown:'markdown',mkd:'markdown',mkdn:'markdown',json:'json',jsonc:'json',json5:'json',css:'style',scss:'style',sass:'style',less:'style',html:'html',htm:'html',vue:'html',svelte:'html',svg:'image',png:'image',jpg:'image',jpeg:'image',gif:'image',webp:'image',ico:'image',bmp:'image',pdf:'pdf',zip:'archive',tar:'archive',gz:'archive','7z':'archive',rar:'archive',sh:'shell',bash:'shell',zsh:'shell',ps1:'shell',bat:'shell',cmd:'shell',sql:'database',csv:'database',db:'database',sqlite:'database',yaml:'config',yml:'config',toml:'config',ini:'config',conf:'config',env:'config',xml:'config',cmake:'cmake',mk:'make',mak:'make',gn:'gn',gni:'gn',ninja:'ninja',bazel:'bazel',bzl:'bazel',c:'cpp',cc:'cpp',cpp:'cpp',cxx:'cpp','c++':'cpp',ixx:'cpp',cppm:'cpp',h:'cpp-header',hh:'cpp-header',hpp:'cpp-header',hxx:'cpp-header','h++':'cpp-header',inl:'cpp-header',inc:'cpp-header',cs:'code',java:'code',kt:'code',swift:'code',rb:'code',php:'code'};
    const special = /^readme(?:[.-]|$)/.test(name)?'readme':/^(?:licen[cs]e|copying)(?:[.-]|$)/.test(name)?'license':undefined;
    const type = Object.hasOwn(names,name)?names[name]:special ?? (Object.hasOwn(extensions,extension)?extensions[extension]:'file'), svg = icon('file-'+type);
    svg.setAttribute('stroke','none'); svg.setAttribute('stroke-linecap','butt'); svg.setAttribute('stroke-linejoin','miter');
    svg.classList.add('file-icon'); svg.dataset.type = type; return svg;
  };
  const gitStatus = item => {
    const index = item.index || ' ', worktree = item.worktree || ' '; if (index === ' ' && worktree === ' ') return;
    const names = {M:'修改',A:'新增',D:'删除',R:'重命名',C:'复制',T:'类型变化'};
    const labels = item.conflict ? ['冲突'] : item.untracked ? ['未跟踪'] : [index !== ' ' ? '已暂存 · '+(names[index] || index) : '',worktree !== ' ' ? '未暂存 · '+(names[worktree] || worktree) : ''].filter(Boolean);
    const status = element('span',item.conflict?'!':item.untracked?'U':index === 'D' || worktree === 'D'?'D':index !== ' '?index:worktree,'change-status');
    status.title = labels.join(' / '); status.setAttribute('aria-hidden','true'); status.dataset.kind = item.conflict?'conflict':item.untracked?'untracked':index === 'D' || worktree === 'D'?'deleted':'changed'; return status;
  };
  const lineStats = item => {
    const stats = element('span',undefined,'tree-line-stats');
    if (Number.isSafeInteger(item.additions) && Number.isSafeInteger(item.deletions)) {
      stats.append(element('span','+'+item.additions,'line-additions'),element('span','−'+item.deletions,'line-deletions'));
      stats.title = (item.directory?'目录累计':'')+'增加 '+item.additions+' 行，删除 '+item.deletions+' 行'+(item.lineStatsIncomplete?'（部分文件无可用行数，仅累计已统计文本文件）':'');
    } else { stats.textContent = '—'; stats.title = '无可用文本行数统计（二进制、超过 2 MiB、读取超时或失败）。'; }
    stats.setAttribute('aria-hidden','true'); return stats;
  };
  const directoryGitStatus = (summary,item) => {
    if (item.ignored) { summary.classList.add('is-git-ignored'); summary.setAttribute('aria-label',item.name+'，Git 已忽略'); }
    if (!item.changes) return;
    const count = element('span',String(item.changes),'directory-git-status count-badge'), label = '目录内 '+item.changes+' 个文件有 Git 变更', stats = lineStats(item), metadata = element('span',undefined,'tree-git-meta');
    count.title = label; count.setAttribute('aria-hidden','true'); metadata.append(stats,count); summary.append(metadata); summary.setAttribute('aria-label',item.name+(item.ignored?'，Git 已忽略':'')+'，'+label+'，'+stats.title);
  };
  class WorkspaceScrollbars {
    constructor(host) {
      this.host = host; this.hovered = new Set(); this.recent = new Map(); this.entries = new Map(); this.targets = new WeakMap();
      this.layer = element('div',undefined,'workspace-scrollbars'); this.layer.setAttribute('aria-hidden','true'); host.append(this.layer);
      this.layer.addEventListener('pointerdown',this.startDrag); this.layer.addEventListener('pointermove',this.moveDrag);
      this.layer.addEventListener('pointerup',this.endDrag); this.layer.addEventListener('pointercancel',this.endDrag); this.layer.addEventListener('lostpointercapture',this.endDrag);
      this.layer.addEventListener('wheel',this.wheel,{passive:false});
      host.addEventListener('pointerover',this.pointer); host.addEventListener('pointerout',this.pointer);
      host.addEventListener('scroll',this.scrolled,true); host.addEventListener('load',this.queue,true); window.addEventListener('resize',this.queue);
      this.observer = new window.MutationObserver(records => { if (records.some(record => !this.layer.contains(record.target))) this.queue(); });
      this.observer.observe(host,{subtree:true,childList:true,attributes:true,attributeFilter:['class','hidden','open','style','data-pane','data-view','data-file-tab','data-special-tab']});
    }
    pointer = event => {
      if (event.pointerType === 'touch') return;
      this.hovered.clear();
      let node = event.type === 'pointerout' ? event.relatedTarget : event.target;
      node = this.targets.get(node?.closest?.('.scrollbar-track'))?.node ?? node;
      while (node?.nodeType === 1 && this.host.contains(node)) { this.hovered.add(node); node = node.parentElement; }
      this.queue();
    };
    geometry(node,axis,axes) {
      const horizontal = axis === 'x', size = horizontal ? node.clientWidth : node.clientHeight, content = horizontal ? node.scrollWidth : node.scrollHeight;
      const length = Math.max(0,size-4-(axes[horizontal?'vertical':'horizontal']?12:0));
      const thumb = Math.min(length,Math.max(24,size*size/content)), travel = length-thumb, max = content-size;
      const ratio = Math.max(0,Math.min(1,(horizontal?node.scrollLeft:node.scrollTop)/max));
      return {length,thumb,travel,max,position:ratio*travel};
    }
    startDrag = event => {
      if (event.button !== 0 || this.dragging) return;
      const track = event.target.closest('.scrollbar-track'), target = this.targets.get(track); if (!target) return;
      const {node,axis} = target, axes = this.axes(node), bounds = axes && this.bounds(node); if (!bounds) return;
      const geometry = this.geometry(node,axis,axes); if (geometry.travel <= 0) return;
      const coordinate = axis === 'x'?event.clientX:event.clientY, start = bounds.port[axis === 'x'?'left':'top']+2, position = coordinate-start;
      const onThumb = position >= geometry.position && position <= geometry.position+geometry.thumb;
      this.dragging = {node,axis,track,pointerId:event.pointerId,grab:onThumb?position-geometry.position:geometry.thumb/2};
      track.setPointerCapture(event.pointerId); track.classList.add('is-dragging'); this.host.classList.add('is-scrollbar-dragging');
      event.preventDefault(); if (!onThumb) this.moveDrag(event); this.queue();
    };
    moveDrag = event => {
      const drag = this.dragging; if (!drag || event.pointerId !== drag.pointerId) return;
      const {node,axis,grab} = drag, axes = this.axes(node), bounds = axes && this.bounds(node);
      if (!bounds || !axes[axis === 'x'?'horizontal':'vertical']) { this.endDrag(); return; }
      const geometry = this.geometry(node,axis,axes); if (geometry.travel <= 0) { this.endDrag(); return; }
      const coordinate = axis === 'x'?event.clientX:event.clientY, start = bounds.port[axis === 'x'?'left':'top']+2;
      node[axis === 'x'?'scrollLeft':'scrollTop'] = Math.max(0,Math.min(1,(coordinate-start-grab)/geometry.travel))*geometry.max;
      event.preventDefault(); this.queue();
    };
    endDrag = event => {
      const drag = this.dragging; if (!drag || event && event.pointerId !== drag.pointerId) return;
      this.dragging = undefined; drag.track.classList.remove('is-dragging'); this.host.classList.remove('is-scrollbar-dragging');
      if (drag.track.hasPointerCapture(drag.pointerId)) drag.track.releasePointerCapture(drag.pointerId);
      this.recent.set(drag.node,Date.now()+900); this.queue();
    };
    wheel = event => {
      const target = this.targets.get(event.target.closest('.scrollbar-track')); if (!target || event.ctrlKey) return;
      let x = event.deltaX, y = event.deltaY;
      if (target.node.classList.contains('file-tabs') && Math.abs(y) > Math.abs(x) || event.shiftKey && x === 0) { x = y; y = 0; }
      let moved = false;
      for (const [axis,delta] of [['x',x],['y',y]]) {
        if (!delta) continue;
        const horizontal = axis === 'x', property = horizontal?'scrollLeft':'scrollTop';
        for (let node = target.node; node && this.host.contains(node); node = node.parentElement) {
          const axes = this.axes(node); if (!axes?.[horizontal?'horizontal':'vertical']) continue;
          const size = horizontal?node.clientWidth:node.clientHeight, maximum = (horizontal?node.scrollWidth:node.scrollHeight)-size;
          const before = node[property], scale = event.deltaMode === 1?16:event.deltaMode === 2?size:1;
          node[property] = Math.max(0,Math.min(maximum,before+delta*scale)); if (node[property] === before) continue;
          moved = true; this.recent.set(node,Date.now()+900); break;
        }
      }
      if (moved) { event.preventDefault(); this.queue(); }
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
      for (const node of new Set([...this.hovered,...this.recent.keys(),...(this.dragging?[this.dragging.node]:[])])) {
        const axes = this.axes(node), bounds = axes && this.bounds(node);
        if (this.dragging?.node === node && (!bounds || !axes[this.dragging.axis === 'x'?'horizontal':'vertical'])) this.endDrag();
        if (!bounds) continue;
        const {port,clip} = bounds; let entry = this.entries.get(node);
        if (!entry) {
          const box = element('div',undefined,'workspace-scrollbar'), x = element('span',undefined,'scrollbar-x'), y = element('span',undefined,'scrollbar-y');
          const trackX = element('div',undefined,'scrollbar-track scrollbar-track-x'), trackY = element('div',undefined,'scrollbar-track scrollbar-track-y');
          box.dataset.region = node.classList.contains('file-tabs') ? 'tabs' : node.classList.contains('content-body') ? 'content' : node.classList.contains('file-navigation') ? 'tree' : 'other';
          box.append(trackX,trackY,x,y); this.layer.append(box); entry = {box,x,y,trackX,trackY}; this.entries.set(node,entry);
          this.targets.set(trackX,{node,axis:'x'}); this.targets.set(trackY,{node,axis:'y'});
        }
        visible.add(node);
        Object.assign(entry.box.style,{left:clip.left+'px',top:clip.top+'px',width:clip.right-clip.left+'px',height:clip.bottom-clip.top+'px'});
        entry.x.hidden = entry.trackX.hidden = !axes.horizontal; entry.y.hidden = entry.trackY.hidden = !axes.vertical;
        if (axes.horizontal) {
          const geometry = this.geometry(node,'x',axes), tabs = entry.box.dataset.region === 'tabs', top = tabs ? port.top+1 : port.bottom-5;
          Object.assign(entry.x.style,{left:port.left-clip.left+2+geometry.position+'px',top:top-clip.top+'px',width:geometry.thumb+'px'});
          Object.assign(entry.trackX.style,{left:port.left-clip.left+2+'px',top:(tabs?port.top:port.bottom-12)-clip.top+'px',width:geometry.length+'px',height:(tabs?6:12)+'px'});
        }
        if (axes.vertical) {
          const geometry = this.geometry(node,'y',axes);
          Object.assign(entry.y.style,{left:port.right-clip.left-5+'px',top:port.top-clip.top+2+geometry.position+'px',height:geometry.thumb+'px'});
          Object.assign(entry.trackY.style,{left:port.right-clip.left-12+'px',top:port.top-clip.top+2+'px',width:'12px',height:geometry.length+'px'});
        }
      }
      for (const [node,entry] of this.entries) if (!visible.has(node)) { entry.box.remove(); this.entries.delete(node); }
      if (this.recent.size) this.timer = setTimeout(this.queue,Math.max(1,Math.min(...this.recent.values())-Date.now()));
    }
    disconnect() {
      this.endDrag();
      this.observer.disconnect(); clearTimeout(this.timer); if (this.frame !== undefined) window.cancelAnimationFrame(this.frame);
      this.layer.removeEventListener('pointerdown',this.startDrag); this.layer.removeEventListener('pointermove',this.moveDrag);
      this.layer.removeEventListener('pointerup',this.endDrag); this.layer.removeEventListener('pointercancel',this.endDrag); this.layer.removeEventListener('lostpointercapture',this.endDrag);
      this.layer.removeEventListener('wheel',this.wheel);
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
      this.dataset.noProject = String(!this.fileApi);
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
      this.addEventListener('click',this.keepTreeRow,true);
      this.addEventListener('mousedown',this.startTreeToggle,true);
      this.addEventListener('keydown',this.clearTreePointerFocus,true);
      this.addEventListener('scroll',this.trimTreeScroll,true);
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
      this.renderTabs();
      if (!this.fileApi) this.content.replaceChildren(element('div','此任务没有可浏览的项目目录。','content-empty'));
    }
    disconnectedCallback() {
      this.removeEventListener('click',this.keepTreeRow,true);
      this.removeEventListener('mousedown',this.startTreeToggle,true);
      this.removeEventListener('keydown',this.clearTreePointerFocus,true);
      this.removeEventListener('scroll',this.trimTreeScroll,true);
      this.disposeAddressPicker(); window.removeEventListener('resize',this.diffResize);
      this.tabResize.disconnect();
      for (const controller of this.controllers) controller.abort();
      this.controllers.clear();
      for (const view of this.navigationViews.values()) for (const observer of view.observers) observer.disconnect();
      this.tabs.clear(); this.views.clear();
      clearTimeout(this.searchTimer); this.searchController?.abort();
    }
    navigate(action, replace = false) {
      const app = this.closest('agentbot-workspace');
      if (app?.filesPanel === this) app.navigate(action,replace);
    }
    queuePersist() { const app = this.closest('agentbot-workspace'); if (app?.filesPanel === this) app.queuePersist(); }
    pathKey(value) { return projectPath(value,this.projectRoot); }
    startTreeToggle = event => {
      if (event.button !== 0) return;
      const summary = event.target.closest('summary'); if (!summary || !this.navigation.contains(summary)) return;
      this.clearTreePointerFocus(); summary.classList.add('is-pointer-focused');
      summary.focus({preventScroll:true}); event.preventDefault();
    };
    clearTreePointerFocus = event => {
      if (event && !['Tab','Enter',' ','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
      for (const summary of this.navigation.querySelectorAll('summary.is-pointer-focused')) summary.classList.remove('is-pointer-focused');
    };
    keepTreeRow = event => {
      const summary = event.target.closest('summary'); if (!summary || !this.navigation.contains(summary)) return;
      this.reserveTreeScroll(this.navigation.scrollTop);
    };
    trimTreeScroll = event => { if (event.target === this.navigation) this.reserveTreeScroll(this.navigation.scrollTop); };
    reserveTreeScroll(top) {
      const navigation = this.navigation; if (!navigation.clientHeight) return;
      const tree = navigation.querySelector(':scope > .navigation-tree');
      if (tree) tree.style.minHeight = top > 0 ? 'calc(100% + '+top+'px)' : '';
    }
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
          this.search.value = view.query || ''; if (view.query && view.filterQuery !== view.query) this.filterNavigation(mode);
          if (this.fileApi && !view.ready && !view.pending) this.loadNavigation(mode);
          return;
        }
        this.saveScroll(); const previous = this.navigationViews.get(this.listMode);
        previous.scrollTop = this.listScrollTop;
        const view = this.navigationView(mode);
        const node = view.query ? view.filterNode : view.node;
        this.navigation.replaceWith(node); this.navigation = node; this.listMode = mode; this.search.value = view.query || '';
        if (view.query && view.filterQuery !== view.query) this.filterNavigation(mode);
        this.navigationGeneration = view.generation; this.listScrollTop = view.query ? view.filterScrollTop || 0 : view.scrollTop; this.dataset.view = 'list';
        for (const button of this.querySelectorAll('[data-list]')) button.setAttribute('aria-pressed',String(button.dataset.list === mode));
        if (this.fileApi && !view.ready && !view.pending) this.loadNavigation(); this.restoreScroll(); this.syncFrames();
        this.updateCurrentFile();
      });
    }
    async request(api, params = {}, controller = new AbortController()) {
      if (!this.fileApi) throw new Error('此任务没有可浏览的项目目录。');
      const url = new URL(this.fileApi); url.searchParams.set('api',api);
      for (const [key,value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(key,String(value));
      this.controllers.add(controller);
      const timer = setTimeout(() => controller.abort(),15000);
      try {
        const response = await fetch(url,{signal:controller.signal,credentials:api === 'terminal'?'same-origin':'omit',cache:'no-store'});
        let data;
        try { data = await response.json(); }
        catch { throw new Error('服务器返回无效 JSON（HTTP '+response.status+'）'); }
        if (!response.ok) throw Object.assign(new Error(data.error || '读取失败（HTTP '+response.status+'）'),{status:response.status});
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
        const data = await this.request('changes',{prefetch:1});
        if (!this.isConnected || generation !== this.navigationGeneration) return;
        const view = this.navigationView('changes'); if (!view.ready && !view.pending && Array.isArray(data.preloaded)) { view.rootData = data; this.cacheMetadata(view,data); }
        this.applyChangesMetadata(data);
      } catch (error) {
        if (this.isConnected && generation === this.navigationGeneration) this.showChangesCountError(error);
      }
    }
    showChangesCountError(error) {
      const button = this.querySelector('[data-list=changes]');
      const count = button.querySelector('.count-badge'); count.textContent = '!'; count.hidden = false;
      button.title = '读取未提交改动失败：'+error.message; button.setAttribute('aria-label',button.title);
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
        const stats = lineStats(item), metadata = element('span',undefined,'tree-git-meta');
        metadata.append(stats,status); button.setAttribute('aria-label',title+' · '+status.title+' · '+stats.title); button.append(metadata);
      }
      button.onclick = event => {
        const selection = window.getSelection();
        if (event.detail > 0 && selection && !selection.isCollapsed && selection.containsNode(button,true)) return;
        this.openFile(item.path,changed?'diff':'file',item.originalPath);
      }; return button;
    }
    updateCurrentFile() {
      const tab = this.tabs.get(this.activeKey), path = tab && ['file','diff'].includes(tab.kind) ? tab.path : undefined, currentPath = this.pathKey(path);
      this.locateButton.disabled = !path || this.revealing;
      for (const view of this.navigationViews.values()) for (const node of [view.node,view.filterNode]) if (node) {
        for (const button of node.querySelectorAll('[data-file-path]')) {
          const active = this.pathKey(button.dataset.filePath) === currentPath; button.classList.toggle('is-current-file',active);
          if (active) button.setAttribute('aria-current','true'); else button.removeAttribute('aria-current');
        }
        for (const details of node.querySelectorAll('details[data-directory],details[data-filter-directory]')) {
          const directory = this.pathKey(details.dataset.directory ?? details.dataset.filterDirectory);
          details.classList.toggle('is-current-path',Boolean(currentPath?.startsWith(directory+'/')));
        }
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
          const item = [...container.children].find(node => this.pathKey(node.dataset.directory) === this.pathKey(path) || this.pathKey(node.dataset.filePath) === this.pathKey(path));
          if (item) return item;
          const continuation = [...container.children].find(node => node.classList.contains('navigation-continuation'));
          if (!continuation) throw new Error(container.querySelector('.navigation-message.error')?.textContent || '当前文件不在'+(mode === 'changes'?'未提交改动':'文件')+'列表中，可能已移动、删除或状态已变化。');
          await continuation.loadNext();
        }
      };
      try {
        await view.loading;
        if (!current()) return;
        let container = view.node.firstElementChild; const parts = this.pathKey(tab.path).split('/');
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
      const node = [...view.filterNode.querySelectorAll('[data-file-path]')].find(node => this.pathKey(node.dataset.filePath) === this.pathKey(target.path)); if (!node) return;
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
        const flat = new Map(), ignored = new Set((data.ignoredPaths || view.preloaded?.filter(item => item.directory && item.ignored).map(item => item.path) || []).map(value => this.pathKey(value)));
        const directoryChanges = new Map((data.directoryChanges || view.preloaded?.filter(item => item.directory) || []).map(item => [this.pathKey(item.path),item]));
        for (const item of data.entries) {
          flat.set(item.path,item);
          for (let path = item.path.includes('/')?item.path.slice(0,item.path.lastIndexOf('/')):''; path; path = path.includes('/')?path.slice(0,path.lastIndexOf('/')):'') {
            if (!flat.has(path)) flat.set(path,{...directoryChanges.get(this.pathKey(path)),path,name:path.split('/').pop(),directory:true,ignored:ignored.has(this.pathKey(path))});
          }
        }
        const list = element('div',undefined,'navigation-tree'); node.replaceChildren(list); const folders = new Map([['',list]]);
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
        if (!entries.length) list.append(element('div',data.notice || '没有匹配的文件。','navigation-message'));
        if (data.gitError) list.append(element('div','读取 Git 状态失败：'+data.gitError,'navigation-message error'));
        if (data.truncated) list.append(element('div','结果未完整加载（最多扫描 20000 条 / 1 秒，返回 300 个匹配）。请用目录前缀缩小范围，例如 src/名称。','navigation-message'));
        if (mode === this.listMode) this.search.value = view.query;
        this.reserveTreeScroll(view.filterScrollTop || 0);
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
      if (refresh) view.preloaded = view.directoryCache = view.rootData = undefined;
      view.node.setAttribute('aria-label',mode === 'changes'?'未提交改动目录树':'项目文件');
      const list = element('div',undefined,'navigation-tree'); view.node.replaceChildren(list);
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
      const view = this.navigationViews.get(mode), rootPage = !entry && page === 0; view.pending++;
      const loading = element('div','正在读取…','navigation-message'); loading.setAttribute('role','status'); container.append(loading);
      try {
        let data = view.directoryCache?.get(entry) || (rootPage ? view.rootData : undefined);
        if (!data) data = await this.request(mode === 'changes'?'changes':'tree',{entry,page,prefetch:rootPage?1:undefined});
        if (!this.isConnected || generation !== view.generation) return;
        if (data.preloaded) { this.cacheMetadata(view,data); data = view.directoryCache.get(entry); }
        if (data.page !== page) throw new Error('目录内容发生变化，请刷新后重试。');
        loading.remove();
        view.gitError = data.gitError; if (data.gitError && page === 0) container.append(element('div','读取 Git 信息失败：'+data.gitError,'navigation-message error'));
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
              const app = this.closest('agentbot-workspace');
              if (changed && app?.filesPanel === this && !app.restoring) app.persistHistory(); else this.queuePersist();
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
          if (mode === 'changes' && rootPage) this.showChangesCountError(error);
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
    closeViews(key) { for (const tab of this.views.get(key)?.values() || []) { tab.titleController?.abort(); tab.frame?.remove(); tab.frame = tab.preview = undefined; } this.views.delete(key); }
    openFile(path, kind, original, hash, replaceKey) {
      this.navigate(() => {
        this.saveScroll(); this.dataset.view = 'content';
        let tab = [...this.tabs.values()].find(tab => this.pathKey(tab.path) === this.pathKey(path) && tab.kind === kind);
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
        if (kind === 'terminal' && replace) tab.startTerminal = true;
        this.showTab(tab);
      });
    }
    openNew() { this.openFile(instanceId(),'new'); }
    navigateAddress(path, kind, tabKey, hash) {
      this.navigate(() => {
        const current = this.tabs.get(tabKey);
        if (kind === 'file') {
          const existing = [...this.tabs.values()].find(tab => tab.kind === 'file' && this.pathKey(tab.path) === this.pathKey(path));
          if (existing) { current.draft = existing.draft = undefined; this.openFile(path,kind,undefined,hash); return; }
        }
        this.saveScroll(); const tab = this.tabView(tabKey,path,kind); current.draft = tab.draft = undefined;
        if (kind === 'file') tab.hash = tab.requestedHash = hash;
        this.showTab(tab);
      });
    }
    async openAddress(value, source, tabKey, selectedPath) {
      const current = this.tabs.get(tabKey), picker = this.addressPicker; if (!current || tabKey !== this.activeKey || !picker) return;
      picker.lookupController?.abort(); const submission = picker.submission = (picker.submission || 0)+1;
      const pane = this.closest('agentbot-workspace').dataset.pane, view = this.dataset.view;
      const active = () => this.addressPicker === picker && picker.submission === submission && picker.input.isConnected && picker.input.value === value && this.activeKey === tabKey && this.tabs.get(tabKey) === current && this.dataset.view === view && this.closest('agentbot-workspace').dataset.pane === pane;
      this.hideAddressSuggestions(picker);
      try {
        const input = value.trim(); if (!input) throw new Error('请输入项目文件路径或 HTTP / HTTPS 网址。');

        if (input.startsWith('#')) {
          if (['file','diff'].includes(current.kind)) { this.navigate(() => { current.draft = undefined; current.hash = current.requestedHash = input; this.restoreHash(current); }); return; }
          if (current.kind === 'web') { this.navigateAddress(webAddress(new URL(input,current.path).toString()),'web',tabKey); return; }
        }
        const target = fileAddress(input,this.projectRoot);
        if (selectedPath !== undefined) { this.navigateAddress(selectedPath,'file',tabKey,this.pathKey(target?.path) === this.pathKey(selectedPath)?target?.hash:undefined); return; }
        if (target) {
          picker.lookupController = new AbortController(); picker.input.setAttribute('aria-busy','true');
          let entry = target.path; if (target.literal) try { entry = relativePath(target.literal); } catch {}
          let data = await this.request('address',{entry},picker.lookupController), hash = entry === target.path?target.hash:undefined;
          if (!active()) return;
          if (data.exact === undefined && entry !== target.path) {
            data = await this.request('address',{entry:target.path},picker.lookupController); hash = target.hash;
            if (!active()) return;
          }
          if (data.exact !== undefined) { this.navigateAddress(data.exact,'file',tabKey,hash); return; }
        }
        if (active()) this.navigateAddress(addressTarget(input),'web',tabKey);
      } catch (error) { if (active()) { source.textContent = error.message; source.hidden = false; source.classList.add('workspace-address-error'); } }
      finally { if (this.addressPicker === picker && picker.submission === submission) picker.input.removeAttribute('aria-busy'); }
    }
    hideAddressSuggestions(picker = this.addressPicker) {
      if (!picker) return;
      picker.sequence++; clearTimeout(picker.timer); picker.controller?.abort(); picker.items = []; picker.index = -1;
      picker.list.hidden = true; picker.input.setAttribute('aria-expanded','false'); picker.input.removeAttribute('aria-activedescendant'); picker.input.removeAttribute('aria-busy');
    }
    setAddressPickerVisible(visible) {
      const picker = this.addressPicker; if (!picker) return;
      if (visible) document.addEventListener('pointerdown',picker.outside,true);
      else {
        this.hideAddressSuggestions(picker); picker.submission = (picker.submission || 0)+1; picker.lookupController?.abort();
        document.removeEventListener('pointerdown',picker.outside,true);
      }
    }
    disposeAddressPicker() { this.setAddressPickerVisible(false); this.addressPicker = undefined; }
    selectAddressOption(picker, index) {
      picker.index = index;
      const options = [...picker.list.querySelectorAll('[role=option]')];
      for (const [position,option] of options.entries()) option.setAttribute('aria-selected',String(position === index));
      if (options[index]) { picker.input.setAttribute('aria-activedescendant',options[index].id); options[index].scrollIntoView({block:'nearest'}); }
      else picker.input.removeAttribute('aria-activedescendant');
    }
    async suggestAddress(picker, direction) {
      this.hideAddressSuggestions(picker); const value = picker.input.value, input = value.trim();
      let target; try { target = input && !input.startsWith('#') ? fileAddress(input,this.projectRoot) : undefined; } catch { return; }
      const query = (target?.literal || target?.path)?.replaceAll('\\','/'); if (!query) return; try { relativePath(query); } catch { return; }
      const sequence = picker.sequence, active = () => this.addressPicker === picker && sequence === picker.sequence && picker.input.isConnected && picker.input.value === value;
      picker.value = value;
      const show = (items, message, error = false) => {
        if (!active()) return;
        picker.items = items; picker.list.replaceChildren(); picker.list.hidden = false; picker.input.setAttribute('aria-expanded','true'); picker.input.removeAttribute('aria-busy');
        for (const [index,item] of items.entries()) {
          const option = element('button',undefined,'address-option'); option.type = 'button'; option.tabIndex = -1; option.id = picker.list.id+'-'+index;
          option.setAttribute('role','option'); option.setAttribute('aria-selected','false'); option.title = item.path; option.append(fileIcon(item.path),element('span',item.path));
          option.onpointerdown = event => { if (event.button === 0) event.preventDefault(); };
          option.onclick = () => { if (active() && option.isConnected && !picker.list.hidden) this.openAddress(value,picker.hint,picker.key,item.path); };
          picker.list.append(option);
        }
        if (message) { const status = element('div',message,'address-options-status'+(error?' error':'')); status.setAttribute('role','status'); picker.list.append(status); }
        if (direction && items.length) this.selectAddressOption(picker,direction > 0?0:items.length-1);
      };
      if (query.length > 160) { show([],'路径较长，请输入完整路径后按回车。'); return; }
      const preloaded = this.navigationViews.get('files')?.preloaded;
      if (preloaded) {
        const matches = preloaded.filter(item => !item.directory && !item.blocked && item.path.toLowerCase().includes(query.toLowerCase())).sort((a,b) => a.path.localeCompare(b.path,undefined,{numeric:true}));
        show(matches.slice(0,20),matches.length > 20?'还有更多匹配，请继续输入路径。':matches.length?'':'没有匹配的文件；按回车打开输入地址。'); return;
      }
      show([],'正在匹配项目文件…'); picker.input.setAttribute('aria-busy','true');
      picker.timer = setTimeout(async () => {
        if (!active()) return;
        picker.controller = new AbortController();
        try {
          const data = await this.request('address',{entry:query,query},picker.controller);
          if (!active()) return;
          show(data.entries,data.truncated?'匹配结果未完整显示，请继续输入路径。':data.entries.length?'':'没有匹配的文件；按回车打开输入地址。');
        } catch (error) { if (active()) show([],'读取匹配文件失败：'+error.message,true); }
      },180);
    }
    tabTitle(tab) { return tab.kind === 'new'?'新标签':tab.kind === 'terminal'?'Terminal':tab.kind === 'web'?tab.pageTitle || tab.path:tab.path.split('/').pop(); }
    async loadWebTitle(tab, refresh = false) {
      if (tab.titleRead && !refresh) return;
      tab.titleRead = true; tab.titleController?.abort(); const controller = tab.titleController = new AbortController();
      const current = () => this.isConnected && !controller.signal.aborted && tab.titleController === controller && this.views.get(tab.key)?.get('web:'+tab.path) === tab;
      try {
        const data = await this.request('web-title',{entry:tab.path},controller);
        if (!current()) return;
        tab.pageTitle = typeof data.title === 'string' ? data.title.replace(/\s+/gu,' ').trim().slice(0,200) || undefined : undefined;
      } catch { if (!current()) return; tab.pageTitle = undefined; }
      if (tab.frame) tab.frame.title = this.tabTitle(tab);
      if (this.tabs.get(tab.key) === tab) this.renderTabs();
    }
    syncFrames() {
      const current = this.tabs.get(this.activeKey), framed = Boolean(current?.frame);
      this.dataset.fileTab = String(Boolean(current && ['file','diff'].includes(current.kind)));
      if (this.dataset.fileTab === 'false') this.explorerToggle.remove();
      this.dataset.specialTab = String(Boolean(current && ['new','web','terminal'].includes(current.kind)));
      this.frameLayer.hidden = !framed; this.content.hidden = framed;
      for (const views of this.views.values()) for (const tab of views.values()) if (tab.frame) {
        tab.frame.hidden = tab.frame !== current?.frame;
        if (tab.kind === 'terminal') {
          const visible = !tab.frame.hidden && tab.frame.clientHeight > 0;
          const start = visible && tab.frameReady && tab.startTerminal === true;
          tab.frame.contentWindow?.postMessage({type:'agentbot-workspace-visibility',visible,start},window.location.origin);
          if (start) tab.startTerminal = false;
        }
      }
    }
    renderAddress(tab, hint) {
      this.disposeAddressPicker();
      const address = element('div',undefined,'workspace-address'), field = element('div',undefined,'workspace-address-field'), input = element('input'), list = element('div',undefined,'address-options');
      list.id = 'workspace-address-options-'+instanceId(); list.setAttribute('role','listbox'); list.setAttribute('aria-label','匹配的项目文件'); list.hidden = true;
      input.placeholder = '文件路径或 https://…'; input.setAttribute('aria-label','文件路径或网页地址'); input.maxLength = 4096; input.autocomplete = 'off'; input.spellcheck = false;
      input.setAttribute('role','combobox'); input.setAttribute('aria-autocomplete','list'); input.setAttribute('aria-controls',list.id); input.setAttribute('aria-expanded','false');
      this.addressInput = input; this.updateAddress();
      const picker = this.addressPicker = {input,list,field,hint,key:tab.key,sequence:0,items:[],index:-1};
      const active = () => input.isConnected && this.addressPicker === picker && this.activeKey === tab.key;
      picker.outside = event => { if (!field.contains(event.target)) this.hideAddressSuggestions(picker); }; if (!this.hidden) this.setAddressPickerVisible(true);
      const changed = event => { if (!active()) return; picker.lookupController?.abort(); picker.submission = (picker.submission || 0)+1; this.tabs.get(tab.key).draft = input.value; this.hideAddressSuggestions(picker); if (!picker.composing && !event?.isComposing) this.suggestAddress(picker); };
      input.oninput = changed; input.addEventListener('compositionstart',() => { picker.composing = true; changed(); }); input.addEventListener('compositionend',event => { picker.composing = false; changed(event); }); input.onfocus = () => { if (active() && !picker.composing) this.suggestAddress(picker); };
      input.onblur = event => { if (!field.contains(event.relatedTarget)) this.hideAddressSuggestions(picker); };
      input.onkeydown = event => {
        if (!active() || picker.composing || event.isComposing) return;
        if (event.key === 'Escape') { event.preventDefault(); picker.lookupController?.abort(); picker.submission = (picker.submission || 0)+1; this.hideAddressSuggestions(picker); }
        else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault(); const direction = event.key === 'ArrowDown'?1:-1;
          if (list.hidden || !picker.items.length) this.suggestAddress(picker,direction);
          else this.selectAddressOption(picker,picker.index < 0 ? direction > 0?0:picker.items.length-1 : (picker.index+direction+picker.items.length)%picker.items.length);
        } else if (event.key === 'Enter') {
          event.preventDefault(); const item = !list.hidden && picker.value === input.value ? picker.items[picker.index] : undefined;
          this.openAddress(input.value,hint,tab.key,item?.path);
        }
      };
      field.append(input,list); address.append(this.navigationBack,this.navigationForward,field); this.toolbar.append(address); return input;
    }
    updateAddress() { const tab = this.tabs.get(this.activeKey); if (this.addressInput && tab) this.addressInput.value = tab.draft ?? (['file','diff'].includes(tab.kind)?tab.path+(tab.hash || ''):tab.kind==='web'?tab.path:''); }
    async loadSpecialTab(tab, forceRefresh, generation, controller) {
      this.toolbar.hidden = false; this.toolbar.replaceChildren();
      const hint = element('p',tab.kind === 'web'?'网页仍可能受网站嵌入策略、第三方 Cookie 或混合内容限制，可在新窗口打开。':'输入项目内文件路径或 HTTP / HTTPS 网址。','launch-hint'), input = this.renderAddress(tab,hint);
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
        for (const button of tab.launch.querySelectorAll('[data-launch]')) button.onclick = () => { if (button.dataset.launch === 'terminal') this.openFile(tab.path,'terminal',undefined,undefined,tab.key); else { input.placeholder = button.dataset.launch === 'file'?'项目内完整文件路径':'网址（自动补齐协议）'; input.focus(); this.suggestAddress(this.addressPicker); } };
        tab.launch.querySelector('.launch-hint')?.remove(); tab.launch.append(hint); this.content.replaceChildren(tab.launch); this.renderedKey = tab.key; this.syncFrames(); return;
      }
      const refresh = iconControl('button','refresh','刷新视图'); refresh.onclick = () => this.loadTab(tab,true); actions.append(refresh);
      try {
        if (!tab.frame) {
          this.content.replaceChildren(element('div','正在打开…','content-empty')); this.syncFrames();
          if (tab.kind === 'terminal') await this.closest('agentbot-workspace').sessions?.sessionCheck;
          if (controller.signal.aborted) return;
          const url = tab.kind === 'terminal' ? new URL((await this.request('terminal',{instance:tab.path},controller)).url) : new URL(webAddress(tab.path));
          if (!this.isConnected || generation !== this.generation || !this.tabs.has(tab.key)) return;
          if (tab.kind === 'terminal') {
            const terminalBase = new URL(this.fileApi).pathname.split('/workspace/')[0]+'/terminal/';
            if (url.origin !== window.location.origin || url.username || url.password || !url.pathname.startsWith(terminalBase) || !/^[A-Za-z0-9_-]{8}$/u.test(url.pathname.slice(terminalBase.length)) || url.search || url.hash) throw new Error('终端服务返回了无效地址。');
          }
          const frame = element('iframe',undefined,'workspace-frame'); frame.title = this.tabTitle(tab); frame.referrerPolicy = tab.kind === 'web'?'strict-origin-when-cross-origin':'no-referrer';
          if (tab.kind === 'web') {
            frame.setAttribute('sandbox','allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals allow-pointer-lock allow-orientation-lock allow-presentation allow-storage-access-by-user-activation');
            frame.setAttribute('allow','autoplay; fullscreen; encrypted-media; picture-in-picture; clipboard-write; storage-access');
          }
          frame.addEventListener('load',() => { tab.frameReady = true; this.syncFrames(); });
          frame.src = url.toString(); tab.frame = frame; this.frameLayer.append(frame);
        } else if (forceRefresh) tab.frame.src = tab.frame.src;
        if (tab.kind === 'web') this.loadWebTitle(tab,forceRefresh);
        const external = iconControl('a','external','新窗口打开'); external.href = tab.path; if (tab.kind === 'terminal') external.href = tab.frame.src; external.target = '_blank'; external.rel = 'noopener noreferrer'; actions.append(external);
        if (tab.kind === 'web') { const label = element('span','无法内嵌时在新窗口打开','frame-hint'); label.title = hint.textContent; actions.append(label); }
        this.renderedKey = tab.key; this.syncFrames(); this.queuePersist();
      } catch (error) {
        if (!this.isConnected || generation !== this.generation) return;
        const app = this.closest('agentbot-workspace');
        const retry = () => this.loadTab(tab,true);
        this.notice(this.content,'打开'+(tab.kind === 'terminal'?'终端':'网页')+'失败：'+error.message,retry);
        if (tab.kind === 'terminal' && error.status === 401 && app.sessions && !app.sessions.csrf) {
          const login = element('button','登录工作台');
          login.onclick = () => app.sessions.showLogin(() => {
            if (app.filesPanel !== this || app.dataset.pane !== 'tasks' || this.dataset.view !== 'content' || this.tabs.get(this.activeKey) !== tab) return;
            app.navigate(() => app.selectPane('files')); void retry();
          });
          this.content.append(login);
        }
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
      if (this.navigation.clientHeight > 0) { this.reserveTreeScroll(this.listScrollTop); this.navigation.scrollTop = this.listScrollTop; }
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
        this.toolbar.hidden = true; this.syncFrames(); this.content.replaceChildren(element('div',this.fileApi?'选择一个文件或改动。':'此任务没有可浏览的项目目录。','content-empty')); this.renderTabs(); this.restoreScroll();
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
        if (select.title !== tab.path || row.dataset.kind !== tab.kind) {
          select.replaceChildren(['file','diff'].includes(tab.kind)?fileIcon(tab.path):icon(tab.kind),element('span',this.tabTitle(tab),'tab-name'));
          if (tab.kind === 'diff') { const badge = element('span','±','tab-diff-badge'); badge.setAttribute('aria-hidden','true'); select.append(badge); }
          select.title = tab.path; row.dataset.kind = tab.kind;
        }
        const name = select.querySelector('.tab-name'), title = this.tabTitle(tab); if (name.textContent !== title) name.textContent = title;
        select.setAttribute('aria-label',(tab.kind === 'diff'?'查看改动 ':tab.kind === 'web'?'查看网页 ':tab.kind === 'terminal'?'查看终端 ':tab.kind === 'new'?'':'查看文件 ')+(tab.kind === 'new'?'新标签':tab.kind === 'web' && tab.pageTitle?tab.pageTitle+' · '+tab.path:tab.path));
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
      this.taskPanels = new Map(); this.guestPanel = undefined;
      const initialHref = window.location.href, initialTask = appBase ? this.taskFromUrl(initialHref) : undefined;
      this.guestUrl = root ? apiBase : historyScope;
      const state = window.history.state; this.historyIndex = state?.workspace === historyScope ? state.index : 0;
      this.historyMaximum = state?.workspace === historyScope ? state.maximum ?? state.index : 0;
      this.historyMaximumKnown = state?.workspace !== historyScope || state.maximum !== undefined;
      this.historyGuard = Boolean(state?.workspace === historyScope && state.guarded);
      this.dataset.pane = 'files';
      this.innerHTML = '<header class="workspace-header"><div class="workspace-title"></div><small class="workspace-status">只读工作台</small><nav class="workspace-nav" aria-label="工作台区域"><button data-pane="tasks">任务</button><button data-pane="chat">聊天</button><button data-pane="files" aria-pressed="true">文件</button></nav></header><main class="workspace-layout"><workspace-task-list></workspace-task-list><workspace-chat></workspace-chat></main>';
      this.layout = appBase ? this.globalLayout() : {};
      this.querySelector('workspace-chat').before(this.separator('sidebar','调整任务侧栏宽度'));
      this.querySelector('.workspace-layout').append(this.separator('chat','调整聊天区域宽度'));
      // The signed entry authorizes this project's files, not the task's conversation.
      const files = root && initialTask ? this.createFilesPanel(initialTask,apiBase,root) : this.getGuestPanel();
      this.showFilesPanel(files);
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
          if (pane === 'files' && this.dataset.pane === pane) this.filesPanel.showList();
          else this.selectPane(pane);
        });
      }
      this.addEventListener('workspace-status',this.statusChanged);
      window.addEventListener('popstate',this.historyChanged); window.addEventListener('pagehide',this.persistHistory);
      window.addEventListener('beforeunload',this.persistHistory);
      if (appBase) this.sessions = new window.AgentBotSessionWorkspace(this,appBase);
      // Reload may snapshot its URL before beforeunload saves the final reading position.
      const reload = state?.workspace === historyScope && window.performance?.getEntriesByType('navigation')[0]?.type === 'reload';
      if (root || !initialTask) this.restoreFilesPanel(reload?state.position:undefined,reload?state.url:undefined);
      else {
        const params = new URL(initialHref).searchParams;
        const rememberedPane = state?.workspace === historyScope && state.route?.task === initialTask ? state.route.pane : undefined;
        const pane = params.get('pane') || rememberedPane;
        this.selectPane(['tasks','chat','files'].includes(pane) ? pane : params.has('list') || params.has('entry') ? 'files' : 'chat');
        this.applyLayout();
      }
      this.addEventListener('scroll',this.queuePersist,true);
      if (appBase && !root && !initialTask) this.selectPane('tasks');
      window.addEventListener('hashchange',this.urlChanged);
      if (state?.workspace === historyScope && state.boundary) { this.syncedUrl = window.location.href; this.stepHistory(1,false,true); return; }
      if (state?.workspace !== historyScope && files.tabs.get(files.activeKey)?.kind === 'web') {
        this.historyGuard = true; const initial = this.historyState();
        window.history.replaceState({...initial,index:-1,boundary:true},'',initial.url); window.history.pushState(initial,'',initial.url);
      }
      this.persistHistory();
      if (!this.savedTreeModes.has(files.listMode)) files.revealCurrentFile(true);
    }
    disconnectedCallback() {
      this.removeEventListener('workspace-status',this.statusChanged);
      this.sessions?.dispose();
      this.scrollbars.disconnect();
      this.finishHistoryTraversal();
      window.removeEventListener('resize',this.layoutResize); this.endDrag?.();
      this.removeEventListener('scroll',this.queuePersist,true); window.removeEventListener('hashchange',this.urlChanged); clearTimeout(this.persistTimer);
      window.removeEventListener('popstate',this.historyChanged); window.removeEventListener('pagehide',this.persistHistory); window.removeEventListener('beforeunload',this.persistHistory);
    }
    selectPane(pane) {
      if (pane === this.dataset.pane) return;
      const files = this.filesPanel, scrollers = this.paneScrollers();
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
      files.resizeTabs(); this.sessions?.restorePosition();
    }
    globalLayout() { const saved = stored('agentbot-workspace-layout') || {}; return {
      ...(typeof saved.sidebar === 'number' ? {sidebar:saved.sidebar} : {}),
      ...(typeof saved.sidebarCollapsed === 'boolean' ? {sidebarCollapsed:saved.sidebarCollapsed} : {}),
    }; }
    initTreeStorage(projectRoot, taskId) {
      this.treeStorageKey = taskId ? 'agentbot-workspace-task-tree:'+taskId+':'+projectPath(projectRoot,projectRoot) : 'agentbot-workspace-tree:'+projectPath(projectRoot);
      this.treeStates = {};
      try { const saved = stored(this.treeStorageKey); if (saved?.v === 1) this.treeStates = readTreeState(saved.trees); } catch {}
      this.savedTreeModes = new Set(Object.keys(this.treeStates));
    }
    taskFromUrl(href) {
      const id = new URL(href).searchParams.get('task'); return id && id.length <= 200 && !/[\x00-\x1f\x7f]/u.test(id) ? id : undefined;
    }
    chatPositionFromUrl(href) {
      try { return chatAnchor(JSON.parse(new URL(href).searchParams.get('chat') || 'null')); } catch {}
    }
    savedSessionChat(id) { return chatAnchor(stored('agentbot-workspace-task:'+id)?.chat); }
    rightLayout() { const {sidebar,sidebarCollapsed,...right} = this.layout; return right; }
    createFilesPanel(taskId, fileApi, projectRoot) {
      const files = document.createElement('workspace-files');
      files.taskId = taskId; files.fileApi = fileApi;
      files.projectRoot = taskId && fileApi ? new URL(fileApi).searchParams.get('path') || projectRoot : projectRoot;
      files.hidden = true;
      if (taskId) { files.dataset.taskPanel = 'true'; this.taskPanels.set(taskId,files); }
      this.querySelector('.workspace-layout').append(files);
      return files;
    }
    getGuestPanel() { return this.guestPanel ??= this.createFilesPanel(undefined,root ? apiBase : '',root); }
    removeFilesPanel(files) { this.paneScrollPositions.delete(files.tabBar); files.remove(); }
    showFilesPanel(files) {
      const previous = this.filesPanel;
      if (previous === files) return;
      if (previous?.isConnected) {
        previous.saveScroll(); previous.panelLayout = this.rightLayout();
        previous.hidden = true; previous.setAddressPickerVisible(false); previous.syncFrames();
      }
      this.filesPanel = files;
      this.initTreeStorage(files.projectRoot,files.taskId);
      if (files.panelLayout) this.layout = {...this.globalLayout(),...files.panelLayout};
      files.hidden = false; files.setAddressPickerVisible(true);
      this.statusChanged({target:files,detail:files.lastStatus || {label:'只读',repository:false}});
    }
    restoreFilesPanel(position, href, pane) {
      const files = this.filesPanel;
      this.restoreUrl(false,position,href,false,pane);
      if (files.fileApi && files.listMode !== 'changes') void files.updateChangesCount();
    }
    activateTaskPanel(task, nav, render) {
      const apply = () => {
        const previous = this.filesPanel, fileApi = task.workspace || '';
        let files = this.taskPanels.get(task.id);
        if (files?.fileApi !== fileApi) {
          if (files) this.removeFilesPanel(files);
          files = this.createFilesPanel(task.id,fileApi,task.project.root || '');
        }
        this.taskId = task.id;
        this.dataset.hasTask = 'true';
        this.paneScrollPositions.delete(this.querySelector('.chat-body'));
        this.paneScrollPositions.delete(this.querySelector('workspace-chat textarea'));
        const pane = nav.history ? nav.pane || this.dataset.pane : nav.initial ? this.dataset.pane : 'chat';
        this.showFilesPanel(files);
        if (previous !== files && !files.panelLayout) {
          const saved = stored('agentbot-workspace-task:'+task.id), currentHref = window.location.href;
          let href = nav.initial && this.taskFromUrl(currentHref) === task.id ? currentHref : nav.href;
          if (!href && typeof saved?.href === 'string' && saved.root === files.projectRoot) href = saved.href;
          if (href) {
            try {
              const url = new URL(href,window.location.href);
              if (url.origin !== window.location.origin || (url.pathname !== new URL(historyScope).pathname && url.pathname !== new URL(fileApi).pathname)) href = undefined;
            } catch { href = undefined; }
          }
          const list = nav.initial && previous.listMode === 'changes' ? 'changes' : undefined;
          this.restoreFilesPanel(nav.position,href || this.taskRouteUrl(task.id,list),pane);
          if (!this.savedTreeModes.has(files.listMode)) void files.revealCurrentFile(true);
        } else if (!nav.initial && (!nav.history || !this.restoreUrl(true,nav.position,nav.href,false,pane))) this.selectPane(pane);
        this.querySelector('.workspace-title').textContent = task.project.name+' · Workspace';
        this.querySelector('.workspace-title').title = task.project.root || '无项目';
        if (previous !== files) this.applyLayout();
        render();
      };
      if (nav.history) {
        apply(); this.taskHistoryPending = false; this.historyIndex = nav.index; this.finishHistoryTraversal(); this.persistHistory();
      } else {
        this.taskHistoryPending = false;
        this.navigate(apply,Boolean(nav.initial));
      }
    }
    taskRouteUrl(task, list) {
      const url = new URL(historyScope); url.searchParams.set('task',task); if (list) url.searchParams.set('list',list); return url.href;
    }
    releaseSessionPanels(href) {
      // A history visit to the guest route keeps background panels. Losing the login destroys them.
      if (!href) {
        if (this.taskId) this.persistHistory();
        for (const panel of this.taskPanels.values()) this.removeFilesPanel(panel);
        this.taskPanels.clear();
        if (this.guestPanel) this.removeFilesPanel(this.guestPanel);
        this.guestPanel = undefined;
      }
      this.taskId = undefined; this.dataset.hasTask = 'false'; this.taskHistoryPending = false;
      const guest = this.getGuestPanel(), returning = this.filesPanel !== guest;
      this.showFilesPanel(guest);
      if (href) this.restoreFilesPanel(undefined,href,root ? 'files' : 'tasks');
      else if (returning && !guest.panelLayout) this.restoreFilesPanel(undefined,this.guestUrl,this.dataset.pane);
      this.applyLayout();
      this.querySelector('.workspace-title').textContent = project+' · Workspace'; this.querySelector('.workspace-title').title = root;
    }
    updateSessionStatus(connected,label) {
      this.sessionConnection = label; this.dataset.liveConnection = String(connected);
      this.statusChanged({target:this.filesPanel,detail:this.filesPanel.lastStatus || {label:'只读',repository:false}});
    }
    openChatFile(entry,kind,hash) {
      if (!this.taskId || !this.filesPanel.fileApi) return;
      this.navigate(() => {
        this.selectPane('files');
        if (this.layout.filesCollapsed) { this.layout.filesCollapsed = false; this.applyLayout(); }
        this.filesPanel.openFile(entry,kind,undefined,hash);
      });
    }
    paneScrollers() { return [...this.querySelectorAll('workspace-task-list,.chat-body,workspace-chat textarea'),this.filesPanel.tabBar]; }
    route() {
      const files = this.filesPanel, tab = files.tabs.get(files.activeKey);
      return {task:files.taskId,pane:this.dataset.pane,listMode:files.listMode,view:files.dataset.view,tab:tab?{id:tab.key,path:tab.path,kind:tab.kind,original:tab.original,mode:tab.mode,hash:tab.hash}:null};
    }
    separator(panel, label) {
      const node = element('div',undefined,'workspace-separator'); node.dataset.panel = panel; node.tabIndex = 0;
      node.setAttribute('role','separator'); node.setAttribute('aria-orientation','vertical'); node.setAttribute('aria-label',label);
      const change = delta => {
        const current = panel === 'explorer' ? this.filesPanel.querySelector('.file-explorer').getBoundingClientRect().width : this.querySelector(panel === 'sidebar'?'workspace-task-list':'workspace-chat').getBoundingClientRect().width;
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
      const files = this.filesPanel, scrollers = this.paneScrollers();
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
      const files = this.filesPanel; if (!files) return;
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
        const splitter = (panel === 'explorer' ? files : this).querySelector('.workspace-separator[data-panel='+panel+']'); splitter.setAttribute('aria-valuenow',String(Math.round(size))); splitter.setAttribute('aria-valuemin',String(min)); splitter.setAttribute('aria-valuemax',String(Math.round(max)));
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
      const files = this.filesPanel; files.saveScroll(); const tab = files.tabs.get(files.activeKey);
      const position = {listScrollTop:files.listScrollTop,scrollTop:tab?.scrollTop || 0,scrollLeft:tab?.scrollLeft || 0,chat:this.taskId ? this.sessions?.position() : undefined};
      this.positions.set(this.historyIndex,position); return position;
    }
    historyState() { return {workspace:historyScope,index:this.historyIndex,maximum:this.historyMaximumKnown?this.historyMaximum:undefined,guarded:this.historyGuard,route:this.route(),position:this.rememberPosition(),url:this.stateUrl()}; }
    persistTrees() {
      const files = this.filesPanel;
      for (const [mode,view] of files.navigationViews) {
        if (!view.ready && !view.expanded.size) continue;
        const pages = new Map(view.pages);
        for (const [entry,count] of view.restorePages) pages.set(entry,Math.max(count,pages.get(entry) || 0));
        this.treeStates[mode] = {expanded:[...view.expanded].sort(),pages:[...pages].filter(([,count]) => count > 1),scrollTop:view.scrollTop || 0,query:view.query || '',filterScrollTop:view.filterScrollTop || 0,filterCollapsed:[...(view.filterCollapsed || [])]};
      }
      if (Object.keys(this.treeStates).length) try { window.localStorage?.setItem(this.treeStorageKey,JSON.stringify({v:1,trees:this.treeStates})); } catch {}
    }
    stateUrl() {
      const files = this.filesPanel, route = this.route(), href = window.location.href;
      // A task URL without a signed file panel must wait for the authorized task response.
      if (!route.task && appBase && this.taskFromUrl(href)) return href;
      const url = new URL(this.taskId ? historyScope : this.guestUrl), extra = {v:1}; files.saveScroll();
      if (route.task) {
        url.searchParams.set('task',route.task);
        const chat = this.taskId ? this.sessions?.position() : this.chatPositionFromUrl(href);
        if (chat && !chat.bottom) url.searchParams.set('chat',JSON.stringify(chat));
      }
      if (!this.taskId && route.pane !== 'files') url.searchParams.set('pane',route.pane);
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
        const node = name === 'tabs' ? files.tabBar : this.querySelector(selector); if (!node) continue;
        if (node.clientHeight > 0) this.paneScrollPositions.set(node,{top:Math.max(0,node.scrollTop || 0),left:Math.max(0,node.scrollLeft || 0)});
        const position = this.paneScrollPositions.get(node); if ((!this.taskId || name === 'tabs') && position && (position.top || position.left)) scroll[name] = [position.top,position.left];
      }
      if (Object.keys(scroll).length) extra.scroll = scroll;
      const {sidebar,sidebarCollapsed,...rightLayout} = this.layout;
      if (appBase) put('agentbot-workspace-layout',{sidebar,sidebarCollapsed});
      const layout = this.taskId ? rightLayout : this.layout;
      if (Object.keys(layout).length) extra.layout = layout;
      if (Object.keys(extra).length > 1) url.hash = 'workspace='+encodeURIComponent(JSON.stringify(extra));
      return url.toString();
    }
    queuePersist = () => {
      if (this.restoring || this.navigating || this.taskHistoryPending) return;
      clearTimeout(this.persistTimer); this.persistTimer = setTimeout(() => { if (this.isConnected) this.persistHistory(); },200);
    };
    persistHistory = event => {
      if (this.historyTraversal?.skipping || this.taskHistoryPending) return;
      if (event && window.history.state?.workspace !== historyScope) return;
      clearTimeout(this.persistTimer); const state = this.historyState(), url = state.url;
      this.persistTrees();
      if (this.taskId) put('agentbot-workspace-task:'+this.taskId,{root:this.filesPanel.projectRoot,href:url,chat:state.position.chat});
      if (window.history.state?.workspace !== historyScope || window.history.state.url !== url || window.history.state.index !== this.historyIndex) window.history.replaceState(state,'',url);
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
      const files = this.filesPanel, current = files.tabs.get(files.activeKey), task = files.taskId;
      const available = direction => {
        if (!current) return false;
        if (direction < 0 && this.historyIndex === 0) return current.kind === 'web' && this.historyGuard;
        // Cross-origin frames do not expose their own Back/Forward boundaries.
        if (current.kind === 'web' || direction > 0 && !this.historyMaximumKnown) return true;
        const count = direction < 0 ? this.historyIndex : this.historyMaximum-this.historyIndex;
        let known = 0;
        for (const [index,route] of this.historyRoutes) if (direction < 0 ? index >= 0 && index < this.historyIndex : index > this.historyIndex && index <= this.historyMaximum) {
          known++;
          if (route.task === task && (task || route.pane === 'files') && route.view === 'content' && route.tab && files.tabs.has(route.tab.id)) return true;
        }
        return known < count;
      };
      files.navigationBack.disabled = !available(-1); files.navigationForward.disabled = !available(1);
    }
    goBack() { this.traverseHistory(-1); }
    traverseHistory(direction) {
      const files = this.filesPanel, current = files.tabs.get(files.activeKey);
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
        if (skipping && window.history.state?.workspace === historyScope && window.history.state.index === index) this.stepHistory(-direction,local,true);
        else this.finishHistoryTraversal();
      },250);
      window.history.go(direction);
    }
    restoreUrl(merge, position, href, local = false, pane) {
      this.restoring = true;
      try {
        const files = this.filesPanel;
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
        if (pane) saved.route.pane = pane;
        if (local && files.taskId) saved.route.pane = 'files';
        saved.route.task = files.taskId;
        if (!files.fileApi) saved = {...saved,route:{...saved.route,listMode:'files',view:'list',tab:null},tabs:[],recentTabs:[],trees:{}};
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
          this.layout = {...(appBase ? this.globalLayout() : {}),...saved.layout}; this.applyLayout();
          files.tabs = new Map(saved.tabs.map(tab => [tab.id,Object.assign(files.tabView(tab.id,tab.path,tab.kind,tab.original),tab)])); files.recentTabs = saved.recentTabs || [];
          const trees = {};
          for (const mode of ['files','changes']) {
            const value = this.treeStates[mode] || {}, query = saved.trees[mode]?.query || '';
            trees[mode] = {...value,query,...(query !== (value.query || '')?{filterCollapsed:[],filterScrollTop:0}:{})};
          }
          files.restoreTrees(trees); const view = files.navigationView(files.listMode); files.listScrollTop = (view.query?view.filterScrollTop:view.scrollTop) || 0;
        }
        if (merge) for (const node of this.paneScrollers()) if (node.clientHeight > 0) this.paneScrollPositions.set(node,{top:Math.max(0,node.scrollTop || 0),left:Math.max(0,node.scrollLeft || 0)});
        this.selectPane(saved.route.pane);
        const tree = files.navigationView(saved.route.listMode);
        const active = files.tabs.get(activeKey), target = {...(position || {listScrollTop:(tree?.query?tree.filterScrollTop:tree?.scrollTop) || 0,scrollTop:active?.scrollTop || 0,scrollLeft:active?.scrollLeft || 0})};
        if (merge) { const view = files.navigationView(saved.route.listMode); target.listScrollTop = (view.query?view.filterScrollTop:view.scrollTop) || 0; }
        files.restoreView(saved.route,target);
        if (!merge) for (const [name,selector] of [['tasks','workspace-task-list'],['chat','.chat-body'],['composer','workspace-chat textarea'],['tabs','.file-tabs']]) {
          const node = name === 'tabs' ? files.tabBar : this.querySelector(selector), values = saved.scroll[name];
          if (node && values) { this.paneScrollPositions.set(node,{top:values[0],left:values[1]}); if (node === files.tabBar) files.scrollTabs(values[1]); if (node.clientHeight > 0) { node.scrollTop = values[0]; if (node !== files.tabBar) node.scrollLeft = values[1]; } }
        }
        if (merge) files.revealActiveTab();
        return true;
      }
      finally { this.restoring = false; }
    }
    historyChanged = event => {
      if (event.state?.workspace !== historyScope) { this.finishHistoryTraversal(); return; }
      const traversal = this.historyTraversal, direction = traversal?.direction || Math.sign(event.state.index-this.historyIndex) || -1, local = Boolean(traversal?.local);
      if (event.state.boundary) { this.stepHistory(local?-direction:direction,local,true); return; }
      if (event.state.index === this.historyIndex && window.location.href === this.syncedUrl) { this.finishHistoryTraversal(); this.filesPanel.revealActiveTab(); this.persistHistory(); return; }
      const sameIndex = event.state.index === this.historyIndex; this.rememberPosition();
      clearTimeout(this.persistTimer); this.taskHistoryPending = false;
      const targetTask = appBase ? this.taskFromUrl(window.location.href) : undefined;
      if (appBase && this.sessions?.selecting && this.sessions.target !== targetTask && !local) this.sessions.cancelSelection();
      const position = sameIndex ? undefined : this.positions.get(event.state.index) || event.state.position;
      const panelTask = this.filesPanel.taskId, pane = panelTask ? event.state.route?.pane : undefined;
      if (appBase && !local && targetTask !== panelTask && this.sessions?.csrf) {
        const href = window.location.href, index = event.state.index;
        if (targetTask) { this.taskHistoryPending = true; void this.sessions.choose(targetTask,{history:true,href,index,position,pane:event.state.route?.pane}); }
        else { this.sessions.clearTask(); this.releaseSessionPanels(href); this.historyIndex = index; this.finishHistoryTraversal(); this.persistHistory(); }
        return;
      }
      if ((!local || targetTask === panelTask) && this.restoreUrl(true,position,undefined,local,pane)) {
        if (!local && this.taskId && targetTask === this.taskId) this.sessions?.restoreHistoryPosition(position?.chat || this.chatPositionFromUrl(window.location.href) || {bottom:true});
        this.historyIndex = event.state.index; this.finishHistoryTraversal(); this.persistHistory();
      } else if (local && (direction < 0 && event.state.index <= 0 || direction > 0 && this.historyMaximumKnown && event.state.index >= this.historyMaximum)) this.stepHistory(-direction,local,true);
      else this.stepHistory(direction,local,true);
    };
    urlChanged = () => { if (window.location.href !== this.syncedUrl && window.history.state?.workspace === historyScope) this.historyChanged({state:window.history.state}); };
    statusChanged = event => {
      event.target.lastStatus = event.detail;
      if (event.target !== this.filesPanel) return;
      const status = this.querySelector('.workspace-status'), label = this.sessionConnection || event.detail.label;
      status.replaceChildren(icon(event.detail.repository?'branch':'lock'),element('span',label));
      status.title = this.sessionConnection && event.detail.repository ? label+' · '+event.detail.label : label;
    };
  }
  customElements.define('workspace-task-list',WorkspaceTaskList);
  customElements.define('workspace-chat',WorkspaceChat);
  customElements.define('workspace-files',WorkspaceFiles);
  customElements.define('agentbot-workspace',AgentBotWorkspace);
})();
