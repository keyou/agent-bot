import {platform} from '../web/platform/PlatformServices.js';
import { workspaceClient } from "../web/client/WorkspaceClient.js";
import { SidebarBrowser } from "../web/client/SidebarBrowser.js";
import { connectionDetails, requestBars } from "../web/transport/ConnectionState.js";
import { ConnectionNotice } from '../web/ConnectionNotice.js';
import { richHtml } from "../web/rendering/rich-content.js";
import { narrowWorkspaceLayout as narrowFileLayout, workspaceFindPattern, workspaceFindOccurrences, workspacePromptQuoteTextLimit, workspaceFindRows, workspacePreviewRowHeight } from "../web/shared/primitives.js";
import { taskSearchFilters, WorkspaceProjectSearchUI } from "./workspace-search.js";
import { createIcon, fileIcon } from "../web/shared/file-icons.js";
import { FilePreview } from "./file-preview.js";
import { mountMarkdownStream } from "./markdown-stream.js";
import { WorkspacePagedComparison, WorkspaceComparison } from "./workspace-comparison.js";
import { WorkspaceMarkdownDiff } from "./workspace-markdown-diff.js";
import { WorkspaceAccountMenu } from "../web/WorkspaceAccountMenu.js";
import { WorkspaceInstall } from "../web/WorkspaceInstall.js";
import { measureResize } from "./workspace-performance.js";
(() => {
  // A proxy may forward its upstream Host. Keep signed file requests on the page origin.
  const workspaceFileApi = value => {
    if (!value) return '';
    const url = new URL(value,window.location.href);
    return window.location.origin + url.pathname + url.search;
  };
  const apiBase = workspaceFileApi(document.body.dataset.workspaceUrl);
  const project = document.body.dataset.project;
  const root = document.body.dataset.root || '';
  const workspacePageTitle = document.title;
  const workspaceRevision = document.body.dataset.workspaceRevision;
  const workspaceInstance = document.body.dataset.workspaceInstance;
  const workspaceScript = document.getElementById('workspace-script')?.getAttribute('src');
  const appBase = document.body.dataset.workspaceApp;
  const installReminder = appBase && window.isSecureContext && window.top === window ? new WorkspaceInstall() : undefined;
  const applePlatform = /^(?:Mac|iPhone|iPad|iPod)/iu.test(navigator.userAgentData?.platform || navigator.platform || '');
  const historyScope = workspaceClient.pageUrl(appBase || apiBase).href;
  const isWindowsRoot = base => /^[a-z]:/iu.test(base) || base.startsWith(String.fromCharCode(92));
  const projectPath = (value, base = root) => isWindowsRoot(base) ? value?.replaceAll('\\','/').toLowerCase() : value;
  const stored = key => { try { return JSON.parse(window.localStorage?.getItem(key) || 'null'); } catch { return null; } };
  const chatOffset = value => Number.isSafeInteger(value) && Math.abs(value) < 10_000_000;
  const chatAnchor = value => {
    if (value?.bottom === true) return {bottom:true};
    if (chatOffset(value?.top) && value.top >= 0) return {top:value.top};
    if (typeof value?.turn !== 'string' || value.turn.length > 200 || !chatOffset(value.offset)) return;
    const anchor = {turn:value.turn,offset:value.offset}, target = value.target;
    if (typeof target?.row === 'string' && target.row.length <= 512 && chatOffset(target.offset)) {
      const part = Number.isSafeInteger(target.part) && target.part >= 0 && target.part < 4096 ? target.part : undefined;
      anchor.target = {row:target.row,offset:target.offset,part};
    }
    return anchor;
  };
  const put = (key,value) => { try { window.localStorage?.setItem(key,JSON.stringify(value)); } catch {} };
  const themeKey = 'agentbot-workspace-theme';
  const previewFontKey = 'agentbot-workspace-preview-font-size';
  const previewWrapKey = 'agentbot-workspace-preview-wrap';
  const defaultPreviewFontSize = 12, minPreviewFontSize = 8, maxPreviewFontSize = 28;
  const taskSidebarKey = 'agentbot-workspace-medium-task-sidebar';
  const taskSidebarWidthKey = 'agentbot-workspace-medium-task-sidebar-width';
  const lastPaneKey = 'agentbot-workspace-narrow-pane';
  const workspacePanes = ['tasks','chat','files'];
  const treeCacheKey = 'agentbot-workspace-directory-cache-v1', treeCacheAge = 30 * 60_000;
  const conserveData = () => {
    const network = window.navigator?.connection;
    return Boolean(network?.saveData || network?.type === 'cellular' || ['slow-2g','2g','3g'].includes(network?.effectiveType)
      || window.matchMedia?.('(pointer: coarse)').matches);
  };
  class DirectoryCache {
    constructor() {
      this.pages = new Map(); this.size = 0;
      try {
        const saved = window.sessionStorage?.getItem(treeCacheKey);
        if (saved && saved.length <= 600_000) for (const [key,item] of JSON.parse(saved)) {
          if (item?.at > Date.now()-treeCacheAge && Array.isArray(item.data?.entries)) this.set(key,item.data,item.at,item.etag);
        }
      } catch {}
    }
    get(key) {
      const item = this.pages.get(key); if (!item || item.at <= Date.now()-treeCacheAge) return;
      this.pages.delete(key); this.pages.set(key,item); return item;
    }
    set(key,data,at = Date.now(),etag) {
      const size = JSON.stringify([key,{data,at,etag}]).length;
      if (size > 200_000) return;
      this.size += size - (this.pages.get(key)?.size || 0);
      this.pages.delete(key); this.pages.set(key,{data,at,etag,size});
      while (this.pages.size > 160 || this.size > 550_000) {
        const first = this.pages.keys().next().value; this.size -= this.pages.get(first).size; this.pages.delete(first);
      }
    }
    persist() {
      try { window.sessionStorage?.setItem(treeCacheKey,JSON.stringify([...this.pages].map(([key,{data,at,etag}]) => [key,{data,at,etag}]))); } catch {}
    }
    clear() { this.pages.clear(); this.size = 0; this.persist(); }
  }
  const choice = (value, values, fallback) => {
    if (value === undefined || value === null) return fallback;
    if (!values.includes(value)) throw new Error('页面状态中的选项无效。'); return value;
  };
  const offset = value => {
    if (value === undefined) return 0;
    if (!Number.isFinite(value) || value < 0) throw new Error('页面状态中的位置无效。'); return value;
  };
  const absoluteFilePath = value => /^[\\/]|^[a-z]:/iu.test(value);
  const relativePath = (value, empty = false) => {
    if (typeof value !== 'string' || (!empty && !value) || value.includes('\0') || absoluteFilePath(value) || value.split(/[\\/]/u).includes('..')) throw new Error('页面状态中的路径无效。'); return value;
  };
  const tabKinds = ['file','diff','new','web','terminal'];
  const localDirectoryPrefix = 'local-';
  const isLocalDirectory = id => id?.startsWith(localDirectoryPrefix);
  const previewSource = (kind,value) => appBase && ['file','diff'].includes(kind) && /^(?:local-)?[a-f0-9]{32}$/u.test(value || '') ? value : undefined;
  const previewKey = (kind,path,source,commit) => (source ? source+':' : '')+kind+':'+(commit ? commit+':' : '')+path;
  const fileKind = kind => kind === 'file' || kind === 'diff';
  const defaultRangePreview = (tab,listMode) => listMode === 'changes' && tab.kind === 'diff' && tab.mode === 'all' && !tab.commit;
  const documentKey = (kind,path,source,commit) => previewKey(fileKind(kind)?'file':kind,path,source,commit);
  const previewRequest = tab => tab.commit || tab.rangePreview || tab.mode !== 'all' ? 'diff' : tab.kind;
  const markdownFile = tab => tab.mode === 'all' && /\.(?:md|markdown|mdown|mkd|mkdn)$/iu.test(tab.path);
  // Diff links default to source. An explicit false keeps the rendered view across history and reloads.
  const renderedMarkdown = tab => markdownFile(tab) && (tab.kind === 'diff' ? tab.sourceView === false : !tab.sourceView);
  const previewCacheKey = tab => {
    if (renderedMarkdown(tab)) return 'markdown';
    if (tab.kind === 'file' && !tab.sourceView && (tab.commit || tab.rangePreview)) return false;
    return previewRequest(tab) === 'diff' ? 'diff' : Boolean(tab.sourceView);
  };
  const commitReference = (kind,mode,value) => {
    if (value == null) return;
    if (!fileKind(kind) || mode !== 'all' || typeof value !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(value))
      throw new Error('提交标识无效。');
    return value;
  };
  const diffModes = ['all','staged','unstaged','recorded'];
  const diffScrollKey = tab => tab.mode === 'recorded' ? tab.patch : tab.mode;
  const sourceLine = tab => {
    if (tab.preview?.diffWindow) return tab.preview.comparison.lineOf(tab.hash?.slice(1)) ?? tab.preview.diffWindow.center;
    if (tab.kind !== 'file' && !renderedMarkdown(tab)) return;
    const line = Number(/^#L([1-9]\d*)$/u.exec(tab.hash || '')?.[1]);
    return Number.isSafeInteger(line) ? line : undefined;
  };
  const sourceRangeContains = (range,line = 1) => !range || range.start <= Math.min(line,range.total) && Math.min(line,range.total) <= range.end;
  const previewContains = (preview,line) => preview?.stream && line
    ? [...preview.stream.live].some(slot => sourceRangeContains(slot.page,line))
    : sourceRangeContains(preview?.sourceRange ?? preview?.markdownPage,line);
  const sourceTrackLimit = 16_000_000;
  const sourceTrackInset = 8;
  const sourceWindowBounds = range => [range.contextStart ?? range.start,range.contextEnd ?? range.end];
  const sourceWindowGeometry = (range,lineHeight,rows) => {
    // Keep the scrollbar mapped to the whole file while rendering rows at their normal height.
    const [first,last] = sourceWindowBounds(range);
    const trackHeight = Math.min(sourceTrackLimit,range.total*lineHeight);
    const windowHeight = (last-first+1)*lineHeight;
    // Only the mounted window can wrap. Measure its endpoints and binary-search
    // the visible line so scrolling never needs a layout read for every row.
    const origin = rows?.[0]?.getBoundingClientRect().top;
    const measured = rows?.length === last-first+1 && rows.at(-1).getBoundingClientRect().bottom-origin;
    const layout = measured && rows[0].closest('.workspace-code-layout')?.getBoundingClientRect();
    const start = layout ? origin-layout.top : Math.min((first-1)*trackHeight/range.total,trackHeight-windowHeight)+sourceTrackInset;
    const end = start+(measured || windowHeight);
    const trackEnd = layout ? layout.height-sourceTrackInset : sourceTrackInset+trackHeight;
    const leading = first > 1 ? (start-sourceTrackInset)/(first-1) : lineHeight;
    const trailing = last < range.total ? (trackEnd-end)/(range.total-last) : lineHeight;
    return {
      first,last,
      lineAt(y) {
        if (y < start) return first+(y-start)/(leading || lineHeight);
        if (y >= end) return last+1+(y-end)/(trailing || lineHeight);
        if (!measured) return first+(y-start)/lineHeight;
        const point = origin+y-start;
        let low = 0, high = rows.length-1;
        while (low < high) {
          const mid = (low+high) >>> 1;
          if (rows[mid].getBoundingClientRect().bottom <= point) low = mid+1;
          else high = mid;
        }
        const rect = rows[low].getBoundingClientRect();
        return first+low+(point-rect.top)/rect.height;
      },
      yAt(line) {
        if (line < first) return start+(line-first)*leading;
        if (line >= last+1) return end+(line-last-1)*trailing;
        if (!measured) return start+(line-first)*lineHeight;
        const index = Math.floor(line), rect = rows[index-first].getBoundingClientRect();
        return start+rect.top-origin+(line-index)*rect.height;
      },
    };
  };
  const patchReference = (kind,mode,value) => {
    if (value == null && mode !== 'recorded') return;
    if (!appBase || !fileKind(kind) || typeof value !== 'string' || value.length > 4096) throw new Error('补丁标识无效。');
    const ref = JSON.parse(value);
    const id = part => typeof part === 'string' && part.length > 0 && part.length <= 200 && !/[\x00-\x1f\x7f]/u.test(part);
    if (!Array.isArray(ref) || !(ref.length === 3 || ref.length === 4 && /^app_[a-f0-9]{64}$/u.test(ref[3])) || !id(ref[0]) || !id(ref[1])
      || typeof ref[2] !== 'string' || !/^[a-f0-9]{32}$/u.test(ref[2])) throw new Error('补丁标识无效。');
    return JSON.stringify(ref);
  };
  const homeAddress = value => /^~(?:[\\/]|$)/u.test(value);
  const localAddress = value => homeAddress(value) || /^(?:file:|[a-z]:[\\/]|\\\\|\/(?!\/))/iu.test(value);
  const unquotePath = value => value.trim().replace(/^"(.+)"$/u,'$1');
  const hostPath = (value,base) => localAddress(value) ? value
    : (base || '~').replace(/[\\/]+$/u,'')+'/'+value.replaceAll('\\','/');
  const hostParts = (value,base) => {
    const path = hostPath(value,base);
    const split = Math.max(path.lastIndexOf('/'),path.lastIndexOf('\\'))+1;
    return path === '~' ? {address:path,query:''} : {address:path.slice(0,split),query:path.slice(split)};
  };
  const webAddress = value => {
    const url = new URL(value);
    if (!['http:','https:'].includes(url.protocol) || url.username || url.password || url.origin === window.location.origin || value.length > 4096) throw new Error('仅支持不含账号密码的外部 HTTP / HTTPS 网址。');
    return url.toString();
  };
  const addressTarget = value => {
    if (/^https?:/iu.test(value)) return webAddress(value);
    if (homeAddress(value)) throw new Error('请登录工作台后打开主机用户目录中的文件。');
    if (!value.startsWith('//') && /^file:|^[a-z]:[\\/]|^[\\/]/iu.test(value)) throw new Error('未找到对应的项目文件，请输入 HTTP / HTTPS 网址。');
    const authority = value.replace(/^\/\//u,'').split(/[/?#]/u)[0], host = authority.replace(/:[0-9]+$/u,'');
    const local = /^localhost$|[.]localhost$|^\[[a-f0-9:]+\]$|^[0-9]+(?:[.][0-9]+){3}$/iu.test(host);
    return webAddress((local?'http://':'https://')+value.replace(/^\/\//u,''));
  };
  const parseAddressLine = value => {
    const suffix = /:(\d+)$/u.exec(value);
    if (!suffix) return;
    const line = Number(suffix[1]);
    if (Number.isSafeInteger(line) && line > 0) return {path:value.slice(0,suffix.index),hash:'#L'+line};
  };
  const fileAddress = (value, root) => {
    if (homeAddress(value)) return;
    const windowsRoot = isWindowsRoot(root);
    if (/^https?:|^\/\/|^\[[a-f0-9:]+\](?::[0-9]+)?(?:[/?#]|$)/iu.test(value)) return;
    const hashIndex = value.indexOf('#'), line = hashIndex < 0 && !value.startsWith(':') ? parseAddressLine(value) : undefined;
    if (!line && /^[^\s/\\:@]+:[0-9]+(?:[/?#]|$)/u.test(value)) return;
    let path = line?.path ?? (hashIndex < 0 ? value : value.slice(0,hashIndex));
    if (/^[a-z][a-z0-9+.-]*:/iu.test(path) && !/^file:|^[a-z]:[\\/]/iu.test(path)) throw new Error('仅支持项目文件或 HTTP / HTTPS 网址。');
    const suffix = value.slice(path.length), hash = line?.hash ?? (suffix || undefined);
    if (/^file:/iu.test(path)) { const url = new URL(path); if (url.host && url.host !== 'localhost') throw new Error('仅支持项目内的本地文件。'); path = decodeURIComponent(url.pathname).replace(/^\/([a-z]:)/iu,'$1'); }
    path = path.replaceAll('\\','/'); const base = root.replaceAll('\\','/').replace(/\/$/u,'');
    if (/^[a-z]:|^\//iu.test(path)) {
      if (!projectPath(path,root).startsWith(projectPath(base,root)+'/')) throw new Error('文件必须位于当前项目目录内。'); path = path.slice(base.length+1);
    }
    relativePath(path,true); if (windowsRoot && /[<>:"|?*]/u.test(path)) return; const trailing = path.endsWith('/'); path = path.split('/').filter(part => part && part !== '.').join('/'); if (trailing && path) path += '/';
    const literal = suffix && !/^file:/iu.test(value) && (!windowsRoot || !/[<>:"|?*]/u.test(path+suffix)) ? path+suffix : undefined;
    return {path,hash,literal,query:line ? path : literal || path};
  };
  const tabPath = (value, kind, patch) => {
    if (patch && typeof value === 'string' && absoluteFilePath(value)) {
      if (value.length > 4096 || value.includes('\0')) throw new Error('补丁文件路径无效。');
      return value;
    }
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
      const searchOptions = {};
      for (const key of ['content','expanded','matchCase','wholeWord','regex','browsing']) if (value.searchOptions?.[key] === true) searchOptions[key] = true;
      for (const key of ['include','exclude']) if (typeof value.searchOptions?.[key] === 'string') searchOptions[key] = value.searchOptions[key].slice(0,1024);
      trees[mode] = {searchOptions,expanded:(value.expanded || []).map(item => relativePath(item)),pages,scrollTop:offset(value.scrollTop),query:value.query || '',filterScrollTop:offset(value.filterScrollTop),filterCollapsed:(value.filterCollapsed || []).map(item => relativePath(item))};
    }
    return trees;
  };
  const readUrlState = (href = window.location.href, resolveId) => {
    const url = new URL(href), params = url.searchParams;
    const retiredDirectoryTab = params.get('kind') === 'directory';
    const entry = retiredDirectoryTab ? null : params.get('entry'), kind = retiredDirectoryTab ? 'file' : choice(params.get('kind'),tabKinds,'file');
    const mode = choice(params.get('mode'),diffModes,'all');
    const patch = patchReference(kind,mode,params.get('patch'));
    const route = {pane:choice(params.get('pane'),workspacePanes,'files'),listMode:choice(params.get('list'),['files','changes'],'files'),view:retiredDirectoryTab?'list':choice(params.get('view'),['list','content'],entry?'content':'list'),tab:entry?{id:params.has('tab')?tabId(params.get('tab')):undefined,path:tabPath(entry,kind,patch),kind,mode,patch,original:params.has('original')?relativePath(params.get('original')):undefined}:null};
    if (route.tab) {
      route.tab.source = previewSource(kind,params.get('sourceDir'));
      route.tab.commit = commitReference(kind,mode,params.get('commit'));
      if (route.tab.commit) relativePath(route.tab.path);
    }
    if (fileKind(route.tab?.kind)) {
      if (params.get('source') === '1') route.tab.sourceView = true;
      else if (params.get('source') === '0' && kind === 'diff' && markdownFile(route.tab)) route.tab.sourceView = false;
    }
    let extra = {v:1}; const encoded = url.hash.startsWith('#workspace=');
    if (encoded) {
      extra = JSON.parse(decodeURIComponent(url.hash.slice(11)));
      if (!extra || typeof extra !== 'object' || Array.isArray(extra) || extra.v !== 1) throw new Error('链接中的页面状态格式无效。');
    }
    const tabs = [], retiredTabs = new Set();
    if (extra.tabs !== undefined) {
      if (!Array.isArray(extra.tabs)) throw new Error('链接中的文件标签无效。');
      for (const value of extra.tabs) {
        if (!value || typeof value !== 'object') throw new Error('链接中的文件标签无效。');
        if (value.kind === 'directory') { retiredTabs.add(value.id); retiredTabs.add(previewKey(value.kind,value.path)); continue; }
        const kind = choice(value.kind,tabKinds,'file');
        const mode = choice(value.mode,diffModes,'all'), patch = patchReference(kind,mode,value.patch);
        const path = tabPath(value.path,kind,patch);
        const source = previewSource(kind,value.source), commit = commitReference(kind,mode,value.commit);
        if (commit) relativePath(path);
        const tab = {id:value.id===undefined?resolveId?.(kind,path,source,commit) || instanceId():tabId(value.id),path,kind,source,mode,patch,commit,original:value.original===undefined?undefined:relativePath(value.original),scrollTop:offset(value.scrollTop),scrollLeft:offset(value.scrollLeft),hash:undefined,requestedHash:undefined};
        if (value.pinned === true) tab.pinned = true;
        if (kind === 'new' && value.automaticLaunch === true && !tab.pinned) tab.automaticLaunch = true;
        if (typeof value.rangePreview === 'boolean') tab.rangePreview = value.rangePreview;
        if (fileKind(kind) && value.sourceView === true) tab.sourceView = true;
        else if (kind === 'diff' && value.sourceView === false && markdownFile(tab)) tab.sourceView = false;
        for (const key of ['hash','requestedHash']) if (value[key] !== undefined) { if (typeof value[key] !== 'string' || !value[key].startsWith('#')) throw new Error('链接中的文件锚点无效。'); tab[key] = value[key]; }
        tabs.push(tab);
      }
    }
    if (route.tab) {
      let active = tabs.find(tab => route.tab.id?tab.id===route.tab.id:tab.path === route.tab.path && tab.kind === route.tab.kind && tab.source === route.tab.source && tab.commit === route.tab.commit);
      if (!active) { active = {...route.tab,id:route.tab.id || resolveId?.(kind,route.tab.path,route.tab.source,route.tab.commit) || instanceId(),scrollTop:0,scrollLeft:0}; tabs.push(active); }
      Object.assign(active,route.tab,{id:active.id,sourceView:route.tab.sourceView}); route.tab.id = active.id;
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
    for (const key of ['sidebarCollapsed','chatCollapsed','filesCollapsed','explorerCollapsed']) if (extra.layout?.[key] !== undefined) { if (typeof extra.layout[key] !== 'boolean') throw new Error('面板折叠状态无效。'); layout[key] = extra.layout[key]; }
    const recentTabs = extra.recentTabs ?? [], keys = new Map(tabs.flatMap(tab => [[tab.id,tab.id],[previewKey(tab.kind,tab.path,tab.source,tab.commit),tab.id],
      ...(tab.patch ? [['recorded:'+tab.patch,tab.id]] : [])]));
    if (new Set(tabs.map(tab => tab.id)).size !== tabs.length) throw new Error('链接中的标签标识重复。');
    if (!Array.isArray(recentTabs) || recentTabs.some(key => typeof key !== 'string' || !keys.has(key) && !retiredTabs.has(key))) throw new Error('链接中的标签浏览顺序无效。');
    const diffTabs = new Map();
    const diffKey = tab => documentKey(tab.kind,projectPath(tab.path),tab.source,tab.commit);
    for (const tab of tabs) {
      if (!fileKind(tab.kind)) continue;
      tab.rangePreview ??= defaultRangePreview(tab,route.listMode);
      const key = diffKey(tab), previous = diffTabs.get(key);
      if (!previous || tab.id === route.tab?.id) {
        tab.patch ??= previous?.patch;
        tab.pinned ||= previous?.pinned;
        diffTabs.set(key,tab);
      } else {
        previous.patch ??= tab.patch;
        previous.pinned ||= tab.pinned;
      }
    }
    if (fileKind(route.tab?.kind)) route.tab.patch = diffTabs.get(diffKey(route.tab))?.patch;
    const ids = new Map(tabs.map(tab => [tab.id,fileKind(tab.kind)?diffTabs.get(diffKey(tab)).id:tab.id]));
    const openList = route.view === 'list' && (params.has('list') || params.has('view') || retiredDirectoryTab);
    return {route,openList,tabs:tabs.filter(tab => ids.get(tab.id)===tab.id),trees,treeDirectory:previewSource('file',extra.treeDirectory),scroll,layout,
      recentTabs:[...new Set(recentTabs.filter(key => keys.has(key)).map(key => ids.get(keys.get(key))))]};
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
    annotation: '<path d="M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9l-5 4v-4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z"/><path d="M9 10h6m-3-3v6"/>',
    quote: '<path fill="currentColor" stroke="none" d="M10 6c-3.6.6-6 3.7-6 7.1V17a1 1 0 0 0 1 1h4a1 1 0 0 0 1-1v-4H7.25C7.54 11.24 8.54 10.15 10 9.6V6Zm10 0c-3.6.6-6 3.7-6 7.1V17a1 1 0 0 0 1 1h4a1 1 0 0 0 1-1v-4h-2.75c.29-1.76 1.29-2.85 2.75-3.4V6Z"/>',
    tree: '<rect x="3" y="2" width="6" height="5" rx="1"/><path d="M6 7v13h6M6 12h6"/><rect x="12" y="9" width="9" height="6" rx="1"/><rect x="12" y="17" width="9" height="6" rx="1"/>',
    list: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
    zoomIn: '<circle cx="10" cy="10" r="6"/><path d="m14.5 14.5 5 5M7 10h6m-3-3v6"/>',
    zoomOut: '<circle cx="10" cy="10" r="6"/><path d="m14.5 14.5 5 5M7 10h6"/>',
    file: '<path d="M14 2H5a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V9Z M14 2v7h7M8 13h8M8 17h8"/>',
    code: '<path d="m8 6-6 6 6 6m8-12 6 6-6 6m-3-14-2 16"/>',
    preview: '<path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6-10-6-10-6Z"/><circle cx="12" cy="12" r="2.5"/>',
    activity: '<path d="M2 12h5l3-9 4 18 3-9h5"/>',
    bell: '<path d="M5 10a7 7 0 0 1 14 0c0 5 2 5 2 7H3c0-2 2-2 2-7Zm5 10a2.5 2.5 0 0 0 4 0"/>',
    openFile: '<path d="M9 11v9a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1V9l-6-6h-2M16 3v6h6"/><path d="M3 10V6a2 2 0 0 1 2-2h7m-3-3 3 3-3 3"/>',
    diff: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M7 8h6M10 5v6M11 16h6"/>',
    highlighter: '<path d="m6 11 8.5-8.5a1.5 1.5 0 0 1 2.1 0l4.9 4.9a1.5 1.5 0 0 1 0 2.1L13 18h-3l-4-4zM6 11l7 7"/><path d="m6 14-4 4 5 2 3-3z" fill="currentColor" stroke="none"/><path d="M3 21h18"/>',
    unfold: '<path d="M6 9l6-6 6 6M6 15l6 6 6-6"/>',
    fold: '<path d="M6 4l6 6 6-6M6 20l6-6 6 6"/>',
    index: '<rect x="4" y="4" width="16" height="5" rx="1"/><path d="M4 13h16M4 18h16"/>',
    hourglass: '<path d="M6 3h12M6 21h12M7 3v3c0 2 1 3 3 4l2 2 2-2c2-1 3-2 3-4V3M7 21v-3c0-2 1-3 3-4l2-2 2 2c2 1 3 2 3 4v3"/>',
    draft: '<path d="M11 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7l4 4v3m-4-7v4h4M7 11h3m-3 4h2m3 6 1-4 6.5-6.5 3 3L16 20Z"/>',
    circle: '<circle cx="12" cy="12" r="7"/>',
    warning: '<path d="M12 3 2 20h20L12 3Zm0 6v5m0 3h.01"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
    help: '<circle cx="12" cy="12" r="9"/><path d="M9 9a3 3 0 1 1 5 2.2c-1 .8-2 1.3-2 2.8m0 3h.01"/>',
    archive: '<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9m-9 4h4"/>',
    refresh: '<path d="M20 7a8 8 0 1 0 1 9M20 2v5h-5"/>',
    back: '<path d="m14 5-7 7 7 7"/>',
    forward: '<path d="m10 5 7 7-7 7"/>',
    chevronUp: '<path d="m5 15 7-7 7 7"/>',
    chevronDown: '<path d="m5 9 7 7 7-7"/>',
    up: '<path d="M12 20V4m-6 6 6-6 6 6"/>',
    down: '<path d="M12 4v16m-6-6 6 6 6-6"/>',
    close: '<path d="m6 6 12 12M6 18 18 6"/>',
    closeRight: '<rect x="3" y="5" width="8" height="14" rx="1.5"/><path d="m15 9 6 6m0-6-6 6"/>',
    closeOthers: '<rect x="9" y="5" width="6" height="14" rx="1.5"/><path d="m1.5 10 4 4m0-4-4 4m17-4 4 4m0-4-4 4"/>',
    pin: '<path d="M9 3h6m-1 0v5l3 4v2H7v-2l3-4V3m2 11v7"/>',
    unpin: '<path d="m3 3 18 18M9 3h6m-1 0v5l3 4m-8-2-2 2v2h7m-2 0v7"/>',
    moreTabs: '<path d="m7 10 5 5 5-5"/>',
    ellipsis: '<g fill="currentColor" stroke="none"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></g>',
    check: '<path d="m5 12 4 4L19 6"/>',
    download: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>',
    archive: '<path d="M5 3h14v18H5zM10 3v3h3v3h-3v3h3v3h-3v3h3v-3"/>',
    video: '<rect x="2.5" y="4.5" width="19" height="15" rx="3"/><path fill="currentColor" stroke="none" d="M10 8.5v7l6-3.5z"/>',
    copy: '<path d="M9 9h11v12H9zM15 9V4H4v12h5"/>',
    wrap: '<path d="M3 5h18M3 10h14a4 4 0 0 1 0 8h-5m3-3-3 3 3 3M3 18h4"/>',
    share: '<path d="M12 15V3m-4 4 4-4 4 4M8 10H5a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-9a1 1 0 0 0-1-1h-3"/>',
    send: '<path d="m22 2-7 20-4-9-9-4Z M22 2 11 13"/>',
    lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V6a4 4 0 0 1 8 0v4M12 14v3"/>',
    branch: '<circle cx="6" cy="4" r="2"/><circle cx="6" cy="20" r="2"/><circle cx="18" cy="6" r="2"/><path d="M6 6v12M18 8a10 10 0 0 1-12 9"/>',
    network: '<path d="M2 8a15 15 0 0 1 20 0"/><path d="M5.5 11.5a10 10 0 0 1 13 0"/><path d="M9 15a5 5 0 0 1 6 0"/><circle cx="12" cy="18.5" r="1.25" fill="currentColor" stroke="none"/>',
    paw: '<ellipse cx="9" cy="5.5" rx="1.65" ry="2.5"/><ellipse cx="15" cy="5.5" rx="1.65" ry="2.5"/><ellipse cx="4" cy="10" rx="1.65" ry="2.3" transform="rotate(-24 4 10)"/><ellipse cx="20" cy="10" rx="1.65" ry="2.3" transform="rotate(24 20 10)"/><path d="M12 11c-2.6 0-3.5 2.4-5.4 4.3-3 3.2-.6 6.9 3.1 5.4a6.5 6.5 0 0 1 4.6 0c3.7 1.5 6.1-2.2 3.1-5.4C15.5 13.4 14.6 11 12 11Z"/>',
    plus: '<path d="M12 4v16M4 12h16"/>',
    new: '<rect x="3" y="3" width="18" height="18" rx="2.5"/><path d="M3 8h18M7 5.5h.01M10 5.5h.01"/>',
    sidebar: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/>',
    explorer: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M15 3v18"/>',
    expandFiles: '<path d="M3 12h18M7 8l-4 4 4 4m10-8 4 4-4 4"/>',
    restoreFiles: '<path d="M3 12h6m6 0h6M6 8l4 4-4 4m12-8-4 4 4 4"/>',
    fullscreen: '<path d="M9 3H3v6m12-6h6v6M3 15v6h6m12-6v6h-6"/>',
    exitFullscreen: '<path d="M3 9h6V3m12 6h-6V3M9 21v-6H3m12 6v-6h6"/>',
    web: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a17 17 0 0 1 0 18 17 17 0 0 1 0-18Z"/>',
    terminal: '<rect x="2" y="3" width="20" height="18" rx="2"/><path d="m6 8 4 4-4 4M13 16h5"/>',
    bottomPanel: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 14h18"/>',
    pencil: '<path d="m14 6 4 4M4 20l4.5-1 11-11a2.8 2.8 0 0 0-4-4l-11 11Z"/>',
    trash: '<path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 3v7m4-7v7"/>',
    plug: '<path d="M9 3v5m6-5v5M6 8h12v3a6 6 0 0 1-12 0Zm6 9v4"/>',
    tool: '<path d="M14 6l4 4 3-3a6 6 0 0 1-7 8l-5 5a2.8 2.8 0 1 1-4-4l5-5a6 6 0 0 1 8-7Z"/>',
    external: '<path d="M14 3h7v7M21 3 10 14M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5"/>',
    locate: '<circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>',
    searchFile: '<path d="M13 3H5v18h7M13 3v6h6l-6-6Z"/><circle cx="15" cy="15" r="4"/><path d="m18 18 3 3"/>',
    searchText: '<path d="M3 5h17M3 10h7M3 15h4M3 20h7"/><circle cx="15" cy="14" r="4.5"/><path d="m18 17 4 4"/>',
    searchStop: '<rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor" stroke="none"/>',
    search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4.5 4.5"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>',
    moon: '<path d="M21 14a9 9 0 0 1-11-11 9 9 0 1 0 11 11Z"/>',
  };
  const icon = name => createIcon(name,icons);
  const iconControl = (tag, name, label, className = '') => {
    const node = element(tag,undefined,'icon-control '+className); node.append(icon(name));
    node.dataset.tooltip = label; node.setAttribute('aria-label',label); return node;
  };
  const addNoticeClose = (notice, focus, dismiss) => {
    const close = iconControl('button','close','关闭提醒','workspace-notice-close');
    close.type = 'button';
    close.onclick = () => {
      const focused = document.activeElement === close;
      notice.hidden = true; dismiss?.();
      if (focused) focus?.focus({preventScroll:true});
    };
    notice.classList.add('workspace-dismissible-notice'); notice.append(close);
  };
  const selectionElement = node => node.nodeType === 1 ? node : node.parentElement;
  const addressPathSelection = breadcrumbs => {
    const selection = window.getSelection?.();
    if (!selection?.rangeCount || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    if (breadcrumbs.contains(range.commonAncestorContainer)) return range;
  };
  const sameRange = (a,b) => a.startContainer === b.startContainer && a.endContainer === b.endContainer
    && a.startOffset === b.startOffset && a.endOffset === b.endOffset;
  const annotationAnchor = (range,root,kind) => {
    const prefix = document.createRange(); prefix.selectNodeContents(root);
    prefix.setEnd(range.startContainer,range.startOffset);
    return {kind,start:prefix.toString().length,text:range.toString()};
  };
  const textRange = (root,start,end) => {
    const range = document.createRange(), nodes = document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
    let offset = 0, node, started = false;
    while ((node = nodes.nextNode())) {
      const next = offset+node.length;
      if (!started && start < next) { range.setStart(node,start-offset); started = true; }
      if (started && end <= next) { range.setEnd(node,end-offset); return range; }
      offset = next;
    }
  };
  const findAnnotationOffset = (text,anchor) => {
    if (Number.isSafeInteger(anchor.start) && anchor.start >= 0 && text.startsWith(anchor.text,anchor.start)) return anchor.start;
    const start = text.indexOf(anchor.text);
    if (start >= 0 && start === text.lastIndexOf(anchor.text)) return start;
  };
  const lineSpan = (first,last) => first === last ? String(first) : `${first}–${last}`;
  const codeText = '.line-text,.diff-text';
  const codeGutter = '.line-number,.diff-number';
  const previewCaretBlock = 'p,pre,h1,h2,h3,h4,h5,h6,li,td,th,blockquote';
  const previewNonText = '[hidden],button,input,select,textarea,summary,svg,.diff-marker,workspace-markdown-rail';
  const previewTextEdge = (root,end) => {
    const markdown = root.closest('.markdown-body');
    const text = document.createTreeWalker(root,NodeFilter.SHOW_TEXT,{acceptNode:node =>
      node.length && !node.parentElement.closest(previewNonText) && (!markdown || node.data.trim() || node.parentElement.closest('pre'))
        ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT});
    const node = end ? text.lastChild() : text.firstChild();
    return [node ?? root,end && node ? node.length : 0];
  };
  const previewKeyMotion = ({key,ctrlKey,altKey,metaKey}) => {
    if (applePlatform ? ctrlKey || altKey && metaKey : altKey || metaKey) return;
    const word = applePlatform ? altKey : ctrlKey;
    const horizontal = key === 'ArrowLeft' || key === 'ArrowRight';
    const forward = key === 'ArrowRight' || key === 'ArrowDown' || key === 'End';
    if (key === 'Home' || key === 'End') return {forward,unit:ctrlKey || metaKey ? 'documentboundary' : 'lineboundary'};
    if (horizontal) return {forward,unit:metaKey ? 'lineboundary' : word ? 'word' : 'character',direction:forward ? 'right' : 'left'};
    if (key === 'ArrowUp' || key === 'ArrowDown') return {forward,unit:metaKey ? 'documentboundary' : word ? 'paragraph' : 'line'};
  };
  const trimDoubleClickSelection = (scope,preview = false) => {
    const selection = window.getSelection();
    if (selection?.rangeCount !== 1 || selection.isCollapsed) return;
    const selected = selection.getRangeAt(0), root = selected.commonAncestorContainer;
    if (!scope.contains(root)) return;
    const text = selected.toString();
    if (!/^\S+[\t\p{Zs}]+$/u.test(text)) return;
    const range = preview ? selected.cloneRange() : selected;
    const length = text.trimEnd().length;
    // Syntax highlighting can put the word and its trailing spaces in different spans.
    if (root.nodeType === 3) range.setEnd(root,range.startOffset+length);
    else {
      const {start} = annotationAnchor(range,root);
      const word = textRange(root,start,start+length);
      if (!word) return;
      range.setEnd(word.endContainer,word.endOffset);
    }
    return {range,root};
  };
  const codeScrollRegion = '.workspace-code-layout,.workspace-code-scroll';
  const workspacePanePanels = {tasks:'workspace-task-list',chat:'workspace-chat',files:'workspace-files'};
  const taskRow = 'button.session-task[data-session-task]';
  const clearControlSelection = selector => {
    const selection = window.getSelection?.();
    if (!selection?.rangeCount || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    if (selectionElement(range.commonAncestorContainer)?.closest(selector)) selection.removeAllRanges();
  };
  const paneSwipeControls = 'input,textarea,select,[contenteditable]:not([contenteditable=false]),[draggable=true],dialog,[role=menu],[role=listbox],'
    +'.session-composer,.session-prompt-queue,.workspace-separator,.workspace-terminal-divider,.git-graph-divider,.session-recent-divider,'+codeGutter;
  const paneSwipeMaxSlope = Math.tan(50 * Math.PI / 180);
  const withinPaneSwipeAngle = (dx,dy) => Math.abs(dy) <= Math.abs(dx)*paneSwipeMaxSlope;
  const canScrollWithSwipe = (node,direction) => {
    const width = node.clientWidth, max = node.scrollWidth-width;
    if (!width || max <= 1) return false;
    const style = window.getComputedStyle(node);
    if (!['auto','scroll'].includes(style.overflowX)) return false;
    const left = style.direction === 'rtl' ? max+node.scrollLeft : node.scrollLeft;
    return direction > 0 ? left > 1 : left < max-1;
  };
  const filePreviewScroll = content => {
    const layout = content.querySelector(':scope > .workspace-code-layout');
    if (narrowFileLayout() && layout?.classList.contains('workspace-paged-comparison')) return content;
    return (narrowFileLayout() ? layout : layout?.querySelector(':scope > .workspace-code-scroll')) ?? content;
  };
  const previewWordCharacter = /[A-Za-z0-9_$]/u;
  const previewMatchHighlight = 'workspace-preview-match';
  const previewCurrentHighlight = 'workspace-preview-current';
  const previewBracketHighlight = 'workspace-preview-bracket-pair';
  const nearbySearchHighlight = 'workspace-preview-search-match';
  const workspaceFindWorkerUrl = document.currentScript?.src && new URL('workspace-find-worker.js',document.currentScript.src);
  const runWorkspaceRegex = (request,signal) => new Promise((resolve,reject) => {
    if (signal.aborted) { reject(signal.reason); return; }
    const worker = new Worker(workspaceFindWorkerUrl);
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort',cancel);
      worker.terminate();
    };
    const cancel = () => { cleanup(); reject(signal.reason); };
    const timeout = () => { cleanup(); reject(new Error('正则搜索超时，请简化表达式。')); };
    const timer = setTimeout(timeout,3000);
    signal.addEventListener('abort',cancel,{once:true});
    worker.onmessage = event => { cleanup(); resolve(event.data); };
    worker.onerror = () => { cleanup(); reject(new Error('无法运行正则搜索。')); };
    worker.postMessage(request);
  });
  const previewCaretOffset = (root,caret) => {
    if (!root.contains(caret.startContainer)) return;
    const prefix = document.createRange(); prefix.selectNodeContents(root);
    prefix.setEnd(caret.startContainer,caret.startOffset);
    return prefix.toString().length;
  };
  const previewWordAt = (root,offset,x,y) => {
    const text = root.textContent;
    let start = offset, end = offset;
    while (start > 0 && previewWordCharacter.test(text[start-1])) start--;
    while (end < text.length && previewWordCharacter.test(text[end])) end++;
    const word = text.slice(start,end);
    if (!/[A-Za-z]/u.test(word)) return;
    if (start < offset && offset < end) return word;
    const range = textRange(root,start,end);
    const codeRow = root.matches(codeText);
    if (range && [...range.getClientRects()].some(rect => x >= rect.left && x <= rect.right && (codeRow || y >= rect.top && y <= rect.bottom))) return word;
  };
  // CSS Highlights follow font metrics, whereas native code selections fill the line box.
  // Measure text fragments before updating any rows, including soft-wrapped matches.
  const addCodeWord = (rows,text,range,current) => {
    const host = text.matches('.diff-text') ? text : text.parentElement;
    let row = rows.get(host);
    if (!row) {
      const bounds = host.getBoundingClientRect();
      if (!bounds.height) return;
      const height = parseFloat(getComputedStyle(host).lineHeight) || bounds.height;
      row = {host,bounds,height,layers:[]};
      rows.set(host,row);
    }
    const {bounds,height,layers} = row;
    const fill = current ? 'var(--preview-selection-fill)' : 'var(--preview-word-fill)';
    const snap = Math.round;
    for (const rect of range.getClientRects()) {
      if (!rect.width || !rect.height) continue;
      const line = Math.max(0,Math.floor((rect.top+rect.height/2-bounds.top)/height));
      // Snap both edges independently, as the browser does for a native selection.
      const left = snap(rect.left), top = snap(bounds.top+line*height);
      const width = snap(rect.left+rect.width)-left, size = snap(bounds.top+(line+1)*height)-top;
      layers.push(`linear-gradient(${fill},${fill}) ${left-snap(bounds.left)}px ${top-snap(bounds.top)}px / ${width}px ${size}px no-repeat`);
    }
    return row;
  };
  const setCodeWords = (host,name,background) => {
    host.classList.toggle(name,Boolean(background));
    if (background) host.style.setProperty('--'+name,background);
    else host.style.removeProperty('--'+name);
  };
  function* nearbyPreviewBlocks(children,top,bottom) {
    // Folded rows have zero rectangles and would break the binary search.
    if (children[0]?.matches('.line,.workspace-code-page')) children = [...children].filter(row => !row.hidden);
    let first = 0, end = children.length;
    while (first < end) {
      const middle = (first+end) >>> 1;
      if (children[middle].getBoundingClientRect().bottom <= top) first = middle+1;
      else end = middle;
    }
    for (let index = first; index < children.length; index++) {
      const node = children[index];
      if (node.localName === 'workspace-markdown-rail') continue;
      if (node.getBoundingClientRect().top >= bottom) break;
      if (node.matches('.workspace-code-page,markdown-stream,[data-md-line]')) yield* nearbyPreviewBlocks(node.children,top,bottom);
      else yield node;
    }
  }
  class WorkspacePreviewMatches {
    constructor(files) {
      this.files = files;
      this.rows = new Map();
      this.resize = new ResizeObserver(this.queue);
      this.resize.observe(files.content);
    }
    queue = () => {
      if (!window.CSS?.highlights || typeof Highlight !== 'function' || this.frame !== undefined) return;
      if (this.files.closest('agentbot-workspace')?.endDrag) return;
      if (!this.word && !this.highlight && !this.rows.size && !this.files.fileFind.nearbySearch && !this.files.hasPreviewSelection()) return;
      this.frame = window.requestAnimationFrame(() => { this.frame = undefined; this.paint(); });
    };
    clear() {
      this.paintRows(new Map());
      this.clearHighlights();
    }
    paintRows(rows) {
      for (const host of this.rows.keys()) if (!rows.has(host)) setCodeWords(host,'preview-words','');
      for (const [host,row] of rows) {
        row.background = row.layers.join(',');
        if (this.rows.get(host)?.background !== row.background) setCodeWords(host,'preview-words',row.background);
      }
      this.rows = rows;
    }
    clearHighlights() {
      if (this.highlight && CSS.highlights.get(this.highlightName) === this.highlight) CSS.highlights.delete(this.highlightName);
      this.highlight = undefined;
      this.setCurrent();
    }
    setCurrent(range) {
      if (range) {
        this.current = new Highlight(range);
        CSS.highlights.set(previewCurrentHighlight,this.current);
      } else if (this.current) {
        if (CSS.highlights.get(previewCurrentHighlight) === this.current) CSS.highlights.delete(previewCurrentHighlight);
        this.current = undefined;
      }
    }
    disconnect() {
      this.resize.disconnect();
      if (this.frame !== undefined) window.cancelAnimationFrame(this.frame);
      this.regexPaint?.abort();
      this.clear();
    }
    async paint() {
      this.regexPaint?.abort();
      this.regexPaint = undefined;
      const files = this.files, content = files.content, tab = files.tabs.get(files.activeKey);
      if (files.closest('agentbot-workspace')?.endDrag) return;
      const search = files.fileFind.nearbySearch;
      if (!['file','diff'].includes(tab?.kind) || files.renderedKey !== tab.key || !content.clientHeight
        || (!search && content.classList.contains('workspace-line-selection'))) { this.clear(); return; }
      const selection = window.getSelection();
      // A press inside an existing selection moves the caret before the browser clears the old range.
      const selected = !files.previewCaret && files.hasPreviewSelection()
        ? (files.previewWordRange() ?? selection).toString().replace(/\r\n?/gu,'\n') : '';
      const word = search || selected ? undefined : this.word;
      const query = search?.query || selected || word;
      if (!query || !search && !query.trim()) { this.clear(); return; }

      const height = content.clientHeight, top = content.getBoundingClientRect().top-height, bottom = top+3*height;
      const code = tab.preview?.code?.firstElementChild, markdown = content.querySelector(':scope > .markdown-body');
      const rows = code?.firstElementChild?.matches('.line,.workspace-code-page');
      const targets = rows ? [...nearbyPreviewBlocks(code.children,top,bottom)].map(row => row.querySelector(codeText)).filter(Boolean)
        : code ? [code] : markdown ? nearbyPreviewBlocks(markdown.children,top,bottom) : [];
      const segments = [];
      let length = 0;
      for (const node of targets) {
        const text = node.textContent;
        segments.push({node,text,offset:length}); length += text.length+1;
      }
      const text = segments.map(segment => segment.text).join('\n');
      const bands = new Map(), highlight = new Highlight(); highlight.priority = -1;
      const caret = word && files.previewCaret?.range;
      let current;
      let matches;
      if (search?.options.regex) {
        const controller = this.regexPaint = new AbortController();
        try {
          // Coalesce scroll and resize events before searching newly visible text.
          await new Promise(resolve => setTimeout(resolve,80));
          if (controller.signal.aborted) return;
          matches = await runWorkspaceRegex({text,query,options:search.options},controller.signal);
          if (controller.signal.aborted || files.fileFind.nearbySearch !== search || files.closest('agentbot-workspace')?.endDrag) return;
        } catch {
          if (!controller.signal.aborted) this.clear();
          return;
        }
      } else {
        const pattern = workspaceFindPattern(query,search?.options ?? {matchCase:true});
        matches = workspaceFindOccurrences(text,pattern);
      }
      let first = 0;
      for (const {index:start,value} of matches) {
        const end = start+value.length;
        if (word && (previewWordCharacter.test(text[start-1] ?? '') || previewWordCharacter.test(text[end] ?? ''))) continue;
        while (segments[first].offset+segments[first].text.length <= start) first++;
        for (let index = first; index < segments.length && segments[index].offset < end; index++) {
          const {node,text,offset} = segments[index];
          const from = Math.max(0,start-offset), to = Math.min(text.length,end-offset);
          if (from >= to) continue;
          const range = textRange(node,from,to);
          if (!range) continue;
          if (!rows) {
            const rect = range.getBoundingClientRect();
            if (rect.bottom <= top || rect.top >= bottom) continue;
          }
          if (caret && !current && node.contains(caret.startContainer) && range.isPointInRange(caret.startContainer,caret.startOffset)) current = range;
          if (rows && !search) addCodeWord(bands,node,range,current === range);
          else highlight.add(range);
        }
      }
      const name = search ? nearbySearchHighlight : previewMatchHighlight;
      this.paintRows(bands);
      if (!highlight.size || name !== this.highlightName) this.clearHighlights();
      if (!highlight.size) return;
      this.highlight = highlight; this.highlightName = name;
      CSS.highlights.set(name,highlight);
      this.setCurrent(current);
    }
  }
  const codePreviewChunkSize = 64;
  const annotationRoot = preview => preview.classList.contains('workspace-chunked-code') ? preview.firstElementChild : preview;
  const restoreAnnotationRange = (preview,anchor) => {
    if (!preview || typeof anchor?.text !== 'string' || !anchor.text || anchor.text.length > 100_000) return;
    const root = annotationRoot(preview);
    if (anchor.codeOnly || !preview.parentElement?.classList.contains('workspace-code-scroll')) {
      const start = findAnnotationOffset(root.textContent,anchor);
      if (start !== undefined) return textRange(root,start,start+anchor.text.length);
      return;
    }

    // Older draft offsets included the line numbers that used to be inside each code row.
    let oldText = '', codeOffset = 0;
    const rows = [];
    for (const line of root.querySelectorAll('.line')) {
      const numbers = line.gutterLine.textContent, text = line.textContent;
      const start = oldText.length+numbers.length;
      rows.push({start,end:start+text.length,codeOffset});
      oldText += numbers+text; codeOffset += text.length;
    }
    const start = findAnnotationOffset(oldText,anchor);
    if (start === undefined) return;
    const codePosition = offset => {
      const row = rows.find(row => offset <= row.end);
      return row.codeOffset+Math.max(0,offset-row.start);
    };
    return textRange(root,codePosition(start),codePosition(start+anchor.text.length));
  };
  const previewCodeLine = target => {
    const row = target.closest('pre.code .line');
    return row?.codeLine ?? row;
  };
  const splitCodeGutter = (pre,range) => {
    const code = pre?.firstElementChild;
    if (!code?.matches('code') || !code.querySelector(codeGutter) && !pre.matches('.workspace-source-window.git-diff')) return;
    const gutter = pre.cloneNode(false), gutterCode = element('code');
    gutter.classList.add('workspace-code-gutter'); gutter.removeAttribute('aria-label'); gutter.append(gutterCode);
    for (const line of code.children) {
      const row = element('span',undefined,'line');
      for (const change of ['diff-addition','diff-replacement','diff-deletion']) if (line.classList.contains(change)) row.classList.add(change);
      row.append(...[...line.children].filter(node => node.matches(codeGutter)));
      row.codeLine = line; line.gutterLine = row; gutterCode.append(row);
    }
    const layout = element('div',undefined,'workspace-code-layout'), scroll = element('div',undefined,'workspace-code-scroll');
    layout.style.setProperty('--code-rows',String(code.childElementCount+1));
    if (range) {
      layout.classList.add('workspace-windowed-code');
      const [first,last] = sourceWindowBounds(range);
      const spacer = count => count ? 'minmax(1px,'+count+'fr)' : '0px';
      layout.style.setProperty('--rows-before',spacer(first-1));
      layout.style.setProperty('--rows-after',spacer(range.total-last));
      layout.style.setProperty('--source-total-lines',String(range.total));
      layout.style.setProperty('--source-track-limit',sourceTrackLimit+'px');
    }
    pre.replaceWith(layout); scroll.append(pre); layout.append(scroll,gutter);
    return gutter;
  };
  const chunkCodePreview = pre => {
    const code = pre?.firstElementChild;
    if (!code?.matches('code') || code.childElementCount <= 512) return;
    const rows = [...code.children];
    if (!rows.every(row => row.classList.contains('line'))) return;

    // Size the horizontal scroll area from plain text, including lines outside the viewport.
    if (!pre.classList.contains('workspace-code-gutter')) {
      const width = element('span',rows.map(row => row.lastElementChild?.textContent ?? row.textContent).join('\n'),'workspace-code-width');
      width.setAttribute('aria-hidden','true'); pre.append(width);
    }
    pre.classList.add('workspace-chunked-code');
    const pages = document.createDocumentFragment();
    for (let start = 0; start < rows.length; start += codePreviewChunkSize) {
      const lines = rows.slice(start,start+codePreviewChunkSize);
      const page = element('span',undefined,'workspace-code-page');
      page.style.setProperty('--preview-row-count',String(lines.length));
      page.append(...lines); pages.append(page);
    }
    code.replaceChildren(pages);
  };
  const selectedNodeRange = (source,range) => {
    const portion = range.cloneRange(); portion.selectNodeContents(source);
    if (source.contains(range.startContainer)) portion.setStart(range.startContainer,range.startOffset);
    if (source.contains(range.endContainer)) portion.setEnd(range.endContainer,range.endOffset);
    return portion;
  };
  const annotationCodeRows = (preview,range) => {
    const selected = [];
    for (const source of preview.querySelectorAll(codeText)) {
      if (source.parentElement.hidden || !range.intersectsNode(source)) continue;
      const portion = selectedNodeRange(source,range);
      selected.push({source,range:portion,text:portion.toString()});
    }
    const first = selected.findIndex(row => row.text);
    if (first < 0) return [];
    if (range.startContainer === selected[0].source && range.endContainer === selected.at(-1).source) return selected;
    return selected.slice(first,selected.findLastIndex(row => row.text)+1);
  };
  const coversCodeRows = rows => rows.every(row => row.text === row.source.textContent);
  const annotationFocusRect = ({range,backward,codeRows},minLeft,maxRight) => {
    const edge = (backward ? codeRows?.[0] : codeRows?.at(-1))?.range ?? range;
    const caret = edge.cloneRange();
    caret.collapse(backward);
    const focus = caret.getBoundingClientRect();
    const fragments = [...edge.getClientRects()].filter(rect => rect.width && rect.height);
    const fragment = backward ? fragments[0] : fragments.at(-1);
    const onLine = (rect,anchor) => rect.top < anchor.bottom && rect.bottom > anchor.top;
    const anchor = focus.height && fragment && onLine(fragment,focus) ? focus : fragment;
    if (!anchor) return;
    const visible = fragments.filter(rect => rect.left < maxRight && rect.right > minLeft && onLine(rect,anchor));
    if (visible.length) return {right:Math.max(...visible.map(rect => rect.right)),top:anchor.top,bottom:anchor.bottom};
  };
  const annotationPath = (directory,entry) => {
    if (/^[\\/]|^[a-z]:[\\/]/iu.test(entry)) return entry;
    const path = directory.replace(/[\\/]$/u,'')+'/'+entry;
    return isWindowsRoot(directory) ? path.replaceAll('/','\\') : path;
  };
  const annotationEntry = (address,root) => {
    if (!root) return;
    const windows = isWindowsRoot(root);
    const path = windows ? address.replaceAll('\\','/') : address;
    const prefix = (windows ? root.replaceAll('\\','/') : root).replace(/\/$/u,'')+'/';
    if (projectPath(path,root).startsWith(projectPath(prefix,root))) return relativePath(path.slice(prefix.length));
  };
  const fileReference = (directory,path,original) => {
    if (!path || !directory && !absoluteFilePath(path)) return;
    return {path:annotationPath(directory,path),originalPath:original && (directory || absoluteFilePath(original)) ? annotationPath(directory,original) : undefined};
  };
  const previewFileLocation = (target,{path,originalPath}) => {
    const gutter = target.closest(codeGutter), gutterLine = gutter?.textContent.trim();
    const codeRow = previewCodeLine(target);
    const row = /^([LD])([1-9]\d*)$/u.exec(codeRow?.id ?? '');
    const clickedNumber = /^[1-9]\d*$/u.test(gutterLine ?? '');
    const original = clickedNumber ? gutter.matches('.diff-number:first-child') : row?.[1] === 'D';
    const line = clickedNumber ? gutterLine : original && codeRow.dataset.oldLine || row?.[2] || target.closest('.markdown-body [data-source-start]')?.dataset.sourceStart;
    return {path:original && originalPath || path,line:/^[1-9]\d*$/u.test(line ?? '') ? line : undefined};
  };
  const directoryReference = (directory,entry) => {
    const reference = fileReference(directory,entry);
    if (reference) return {...reference,directory:true};
  };
  const directoryAddressKey = (address,base = address) => projectPath(address,base).replace(/\/+$/u,'');
  const treeRowAncestorsOpen = node => {
    const row = node.matches('summary') ? node.parentElement : node;
    for (let parent = row.parentElement?.closest('details'); parent; parent = parent.parentElement?.closest('details')) if (!parent.open) return false;
    return true;
  };
  const coversMarkdownBlocks = (range,start,end) => {
    const edge = range.cloneRange();
    edge.selectNodeContents(start); edge.setEnd(range.startContainer,range.startOffset);
    if (edge.toString()) return false;
    edge.selectNodeContents(end); edge.setStart(range.endContainer,range.endOffset);
    return !edge.toString();
  };
  const annotationQuote = ({range,codeRows,selectedText,directory,tab,gutterRow}) => {
    let quote, line, originalLine, wholeLines;
    if (codeRows) {
      const rows = codeRows.map(({source}) => source.parentElement);
      quote = codeRows.map(row => row.text).join('\n');
      wholeLines = coversCodeRows(codeRows);
      const current = rows.map(row => /^L(\d+)$/u.exec(row.id)?.[1]).filter(Boolean);
      if (current.length) line = lineSpan(current[0],current.at(-1));
      if (rows.some(row => row.classList.contains('diff-deletion'))) {
        const original = rows.map(row => row.dataset.oldLine || (row.gutterLine ?? row).querySelector('.diff-number')?.textContent).filter(Boolean);
        originalLine = lineSpan(original[0],original.at(-1));
      }
    } else {
      const start = selectionElement(range.startContainer)?.closest('[data-source-start]');
      const end = selectionElement(range.endContainer)?.closest('[data-source-end]');
      if (!start || !end) return;
      line = lineSpan(start.dataset.sourceStart,end.dataset.sourceEnd);
      quote = selectedText;
      wholeLines = coversMarkdownBlocks(range,start,end);
    }
    if ((!quote.trim() && !gutterRow) || !line && !originalLine) return;
    return {path:annotationPath(directory,tab.path),line,originalLine,quote,
      ...(wholeLines ? {wholeLines:true} : {}),
      ...(originalLine && tab.original ? {originalPath:annotationPath(directory,tab.original)} : {})};
  };
  const draftDiffSource = (tab,directory) => tab?.kind === 'diff' || tab?.commit || tab?.mode === 'recorded' ? {
    kind:'diff',commit:tab.commit,patch:tab.mode === 'recorded' ? tab.patch : undefined,
    originalPath:tab.original && annotationPath(directory,tab.original),
  } : undefined;
  const draftSelectionAnchor = ({range,preview,anchorKind,tab,directory}) => {
    const anchor = {...annotationAnchor(range,annotationRoot(preview),anchorKind),...draftDiffSource(tab,directory)};
    if (preview.parentElement?.classList.contains('workspace-code-scroll')) anchor.codeOnly = true;
    return anchor;
  };
  const adjacentPreviewCodeRow = (row,forward = true) => {
    const sibling = forward ? 'nextElementSibling' : 'previousElementSibling';
    return row?.[sibling] ?? (row?.parentElement?.classList.contains('workspace-code-page')
      ? row.parentElement[sibling]?.[forward ? 'firstElementChild' : 'lastElementChild'] : undefined);
  };
  const previewBracketPairs = {'(':')',')':'(','{':'}','}':'{','[':']',']':'[','<':'>','>':'<'};
  const previewOpeningBrackets = '([{<';
  const previewBracketCache = new WeakMap();
  const previewBracketTokens = source => {
    const cached = previewBracketCache.get(source);
    if (cached) return cached;
    const text = source.textContent, tokens = [];
    if (/[()[\]{}<>;]/u.test(text)) {
      const walker = document.createTreeWalker(source,NodeFilter.SHOW_TEXT);
      let offset = 0;
      for (let node; (node = walker.nextNode()); offset += node.length) {
        const token = node.parentElement.closest('.hljs-comment,.hljs-quote,.hljs-string,.hljs-regexp,.hljs-subst');
        const header = token?.matches('.hljs-meta .hljs-string') && /^<[^<>]*>$/u.test(token.textContent);
        const string = !header && token?.classList.contains('hljs-string') ? token : undefined;
        if (token && !string && !token.classList.contains('hljs-subst') && !header) continue;
        for (const match of node.data.matchAll(/[()[\]{}<>;]/gu)) {
          const character = match[0], position = offset+match.index;
          const before = text[position-1], after = text[position+1];
          if (header && !'<>'.includes(character)) continue;
          if (character === '<' && (before === '<' || after === '<' || after === '=')) continue;
          if (character === '>' && (before === '=' || before === '-' || after === '=')) continue;
          if ('<>'.includes(character) && before && after && /\s/u.test(before) && /\s/u.test(after)) continue;
          tokens.push({character,offset:position,string});
        }
      }
    }
    previewBracketCache.set(source,tokens);
    return tokens;
  };
  const matchingPreviewBracket = (source,row,anchor) => {
    const forward = previewOpeningBrackets.includes(anchor.character), step = forward ? 1 : -1;
    const angle = '<>'.includes(anchor.character);
    const expected = [previewBracketPairs[anchor.character]];
    const diff = source.matches('.diff-text'), original = row?.classList.contains('diff-deletion');
    const number = candidate => original ? Number(candidate.dataset.oldLine) : Number(/^L(\d+)$/u.exec(candidate.id)?.[1]);
    let line = diff ? number(row) : undefined;
    for (let current = row, text = source; text || current; current = adjacentPreviewCodeRow(current,forward)) {
      if (current !== row) {
        text = current.querySelector(codeText);
        if (!text) continue;
        if (diff) {
          const next = number(current);
          if (!next) continue;
          if (next !== line+step) return;
          line = next;
        }
      }
      const tokens = previewBracketTokens(text);
      for (let i = forward ? 0 : tokens.length-1; i >= 0 && i < tokens.length; i += step) {
        const {character,offset,string} = tokens[i];
        if (string !== anchor.string || current === row && (offset-anchor.offset)*step <= 0) continue;
        if (character === ';') {
          if (angle && expected.length === 1) return;
          continue;
        }
        if ('<>'.includes(character) && (!angle || !'<>'.includes(expected.at(-1)))) continue;
        if (previewOpeningBrackets.includes(character) === forward) expected.push(previewBracketPairs[character]);
        else if (expected.pop() !== character) return;
        else if (!expected.length) return textRange(text,offset,offset+1);
      }
      if (!current || anchor.string) return;
      text = undefined;
    }
  };
  const previewBracketRanges = (source,row,offset,x) => {
    const text = source.textContent;
    if (!Object.hasOwn(previewBracketPairs,text[offset]) && !Object.hasOwn(previewBracketPairs,text[offset-1])) return;
    const candidates = previewBracketTokens(source).filter(token => token.character !== ';' && (token.offset === offset || token.offset === offset-1));
    const at = candidates.map(token => ({token,range:textRange(source,token.offset,token.offset+1)}));
    if (at.length === 2 && x >= at[1].range.getBoundingClientRect().left) at.reverse();
    for (const {token,range} of at) {
      const match = matchingPreviewBracket(source,row,token);
      if (match) return [range,match];
    }
  };
  function referenceCodeRows(preview,{anchor,line,originalLine,quote}) {
    const id = anchor?.row || (originalLine ? 'D'+originalLine.split('–')[0] : line && 'L'+line.split('–')[0]);
    if (!/^[LD]\d+$/u.test(id ?? '')) return;
    let row = preview.querySelector('#'+id);
    if (!row && !anchor?.row && id.startsWith('D')) row = preview.querySelector(`.line[data-old-line="${id.slice(1)}"]`);
    const parts = quote.split('\n'), rows = [];
    for (const [index,part] of parts.entries()) {
      let source;
      while (row && (row.hidden || !(source = row.querySelector(codeText)))) row = adjacentPreviewCodeRow(row);
      if (!source) return [];
      const text = source.textContent, first = index === 0, last = index === parts.length-1;
      const start = first && last ? findAnnotationOffset(text,{text:part,start:anchor?.column}) : first ? text.length-part.length : 0;
      if (start === undefined || start < 0 || !text.startsWith(part,start) || !first && !last && text !== part) return [];
      const range = part && textRange(source,start,start+part.length);
      if (range) rows.push({source,range,text:part});
      row = adjacentPreviewCodeRow(row);
    }
    return rows;
  }
  class WorkspaceAnnotations {
    constructor(app) {
      this.app = app;
      this.draftMarks = [];
      this.visibleMarks = [];
      this.offerSize = new ResizeObserver(this.refresh);
      const selectionActions = this.selectionActions = element('div',undefined,'workspace-selection-actions');
      selectionActions.hidden = true; selectionActions.setAttribute('role','group'); selectionActions.setAttribute('aria-label','选区操作');
      const button = this.button = iconControl('button','annotation','添加批注','workspace-annotation');
      button.type = 'button';
      button.setAttribute('aria-keyshortcuts','Enter');
      button.onpointerdown = event => event.preventDefault();
      button.onclick = () => { if (!selectionActions.hidden) this.open(this.offer); };
      const quote = iconControl('button','quote','引用该选区','workspace-add-reference');
      quote.type = 'button'; quote.onpointerdown = event => event.preventDefault();
      quote.onclick = () => this.addReference(this.selectionReference(this.offer),this.offer?.task);
      selectionActions.append(button,quote);
      const menu = this.referenceMenu = element('div',undefined,'workspace-reference-menu');
      menu.hidden = true; menu.setAttribute('role','menu'); menu.setAttribute('aria-label','操作菜单');
      menu.onkeydown = this.referenceMenuKeys;
      menu.onfocusout = event => { if (!menu.contains(event.relatedTarget)) this.closeReferenceMenu(); };
      const referenceStatus = this.referenceStatus = element('div',undefined,'workspace-reference-status');
      referenceStatus.hidden = true; referenceStatus.setAttribute('role','status');
      const note = this.note = element('button',undefined,'workspace-annotation-note');
      note.type = 'button'; note.hidden = true; note.setAttribute('aria-description','点击编辑批注');
      note.onclick = () => this.openNote();
      const markActions = this.markActions = element('div',undefined,'workspace-draft-mark-actions'); markActions.hidden = true;
      const removeReference = this.removeReference = iconControl('button','close','取消引用','workspace-reference-remove');
      removeReference.hidden = true; removeReference.onpointerdown = event => event.preventDefault();
      removeReference.onclick = () => this.cancelReference();
      markActions.append(note,removeReference);
      const form = this.form = element('form',undefined,'workspace-annotation-editor');
      form.hidden = true; form.setAttribute('aria-label','添加批注');
      const field = element('div',undefined,'workspace-annotation-field');
      this.editorMirror = window.CSS?.supports('field-sizing','content') ? undefined : field;
      const input = this.input = element('textarea'); input.rows = 1; input.maxLength = workspacePromptQuoteTextLimit;
      input.placeholder = '写批注…'; input.setAttribute('aria-label','批注内容');
      const actions = this.actions = element('div',undefined,'workspace-annotation-actions');
      const cancel = this.cancelButton = iconControl('button','close','取消批注'); cancel.type = 'button';
      cancel.onpointerdown = event => event.preventDefault();
      cancel.onclick = () => this.remove();
      const submit = this.submit = iconControl('button','check','添加到聊天'); submit.type = 'submit';
      const status = this.status = element('small'); status.setAttribute('role','status');
      const measure = this.measure = element('span',undefined,'workspace-annotation-measure'); measure.setAttribute('aria-hidden','true');
      field.append(input); actions.append(cancel,submit); form.append(field,actions,status,measure);
      input.oninput = () => { this.status.textContent = ''; this.grow(); };
      input.onkeydown = event => {
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.cancel(); }
        if (event.key !== 'Enter') return;
        event.preventDefault(); event.stopPropagation();
        if (event.shiftKey || event.ctrlKey || event.metaKey) {
          if (input.value.length - (input.selectionEnd-input.selectionStart) < input.maxLength) {
            input.setRangeText('\n',input.selectionStart,input.selectionEnd,'end'); this.grow();
          }
        } else this.commit();
      };
      form.onsubmit = event => { event.preventDefault(); this.commit(); };
      form.addEventListener('focusout',event => {
        if (!form.contains(event.relatedTarget)) this.saveOnBlur();
      });
      app.append(selectionActions,markActions,form,menu,referenceStatus);
      this.listeners = new AbortController(); const {signal} = this.listeners;
      document.addEventListener('selectionchange',this.selectionChanged,{signal});
      document.addEventListener('pointerdown',this.beginSelection,{capture:true,signal});
      app.addEventListener('mousedown',event => {
        if (this.pointer?.pointerType !== 'mouse' || event.detail !== 2 || event.button !== 0
            || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        const {target} = event;
        const scope = target.closest('.session-turn-content,.session-outbox,.content-body');
        if (!scope || target.closest('input,textarea,select,button,[contenteditable],'+codeGutter)) return;
        const click = this.wordClick = {scope};
        // Changing the native range while held breaks word-wise dragging in Chromium.
        // Paint a trimmed copy before the first frame and commit it on release.
        window.requestAnimationFrame(() => {
          if (this.wordClick !== click) return;
          if (!window.CSS?.highlights || typeof Highlight !== 'function') this.commitWordClick();
          else this.paintWordClick(click);
        });
      },{signal});
      document.addEventListener('copy',this.commitWordClick,{signal});
      window.addEventListener('pointerup',this.endSelection,{signal});
      window.addEventListener('pointercancel',this.endSelection,{signal});
      window.addEventListener('blur',this.endSelection,{signal});
      document.addEventListener('keydown',this.selectionKeyDown,{signal});
      document.addEventListener('keyup',this.finishKeyboardSelection,{signal});
      app.addEventListener('pointermove',this.inspectOffer,{signal});
      app.addEventListener('pointerleave',event => {
        if (event.pointerType !== 'mouse') return;
        this.offerPointer = undefined; this.setOfferHover(false); this.hideMarkActions();
      },{signal});
      app.addEventListener('click',this.tapDraftMark,{capture:true,signal});
      app.addEventListener('contextmenu',this.referenceContext,{signal});
      app.addEventListener('scroll',event => {
        if (event.target === this.input || event.target === app.sessions?.attachments) return;
        if (this.referenceTrigger && event.target.contains?.(this.referenceTrigger)) this.closeReferenceMenu();
        if (event.target !== this.note) this.hideMarkActions();
        this.refresh();
      },{capture:true,signal});
      window.addEventListener('resize',this.hideMarkActions,{signal});
      window.addEventListener('resize',() => this.closeReferenceMenu(),{signal});
      window.addEventListener('resize',this.refresh,{signal});
      window.visualViewport?.addEventListener('resize',this.refresh,{signal});
      window.visualViewport?.addEventListener('scroll',this.refresh,{signal});
      if (window.CSS?.highlights && typeof MutationObserver === 'function') {
        this.observer = new MutationObserver(records => {
          const preview = this.app.filesPanel?.content, chat = this.app.sessions?.body;
          if (this.draftMarks.length && records.some(({target}) => preview?.contains(target) || chat?.contains(target))) this.paintDrafts();
        });
        this.observer.observe(app,{subtree:true,childList:true,characterData:true});
      }
    }
    hideOffer() {
      if (!this.offer && this.selectionActions.hidden) return;
      clearTimeout(this.offerTimer); this.offerSize.disconnect(); this.offer = undefined;
      this.offerHovered = false; this.selectionActions.hidden = true;
    }
    beginSelection = event => {
      this.clearWordClick();
      if (this.referenceMenu.contains(event.target) || this.app.tooltips?.tip.contains(event.target)) return;
      this.closeReferenceMenu();
      if (event.button !== 0 || this.selectionActions.contains(event.target) || this.markActions.contains(event.target) || this.form.contains(event.target)) return;
      clearTimeout(this.settleTimer); this.touchSettling = event.pointerType === 'touch'; this.offerPointer = undefined;
      this.pointer = event; this.dismissedRange = undefined; this.hideOffer(); this.hideMarkActions();
    };
    wordDrag(event) {
      return Math.hypot(event.clientX-this.pointer.clientX,event.clientY-this.pointer.clientY) >= 3;
    }
    wordPreview(scope) {
      const click = this.wordClick;
      if (click?.scope !== scope) return;
      // selectionchange can run before the frame that paints the word.
      return click.preview ??= trimDoubleClickSelection(scope,true);
    }
    paintWordClick(click) {
      const word = this.wordPreview(click.scope);
      if (!word) return;
      const mask = selectionElement(word.root);
      const text = mask.closest('.content-body pre.code :is(.line-text,.diff-text)');
      const row = text && addCodeWord(new Map(),text,word.range,true);
      if (row?.layers.length) {
        click.host = row.host;
        setCodeWords(row.host,'preview-held-word',row.layers.join(','));
      } else this.highlight('workspace-word-click',[word.range]);
      click.mask = mask;
      mask.classList.add('workspace-word-held');
    }
    commitWordClick = () => {
      if (!this.wordClick) return;
      trimDoubleClickSelection(this.wordClick.scope);
      this.clearWordClick();
    };
    clearWordClick() {
      const click = this.wordClick;
      if (click?.mask) {
        click.mask.classList.remove('workspace-word-held');
        if (click.host) setCodeWords(click.host,'preview-held-word','');
        else this.highlight('workspace-word-click',[]);
      }
      this.wordClick = undefined;
    }
    endSelection = event => {
      if (event.type !== 'blur' && this.pointer?.pointerId !== event.pointerId) return;
      if (this.wordClick && event.type === 'pointerup' && !this.wordDrag(event)) this.commitWordClick();
      else this.clearWordClick();
      this.pointer = undefined;
      if (event.type === 'blur') {
        clearTimeout(this.settleTimer); this.keyboard = this.touchSettling = false;
        this.offerPointer = undefined;
        this.hideOffer(); this.hideMarkActions(); this.closeReferenceMenu(); this.saveOnBlur();
        return;
      }
      if (event.pointerType === 'mouse') this.offerPointer = event;
      this.selectionChanged();
    };
    selectionKeyDown = event => {
      if (event.key === 'Enter') {
        if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat
          || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey
          || this.entry || this.pointer !== undefined || this.keyboard || !this.referenceMenu.hidden
          || this.app.querySelector('dialog[open]')) return;
        const target = event.target;
        if (target?.closest?.('input,textarea,select,[contenteditable]:not([contenteditable=false])')) return;
        const selected = this.selection() ?? (this.offer?.gutterRow ? this.offer : undefined);
        if (!selected?.content.clientHeight) return;
        if (target !== document.body && target !== document.documentElement && !selected.content.contains(target)) return;
        const control = target?.closest?.('button,a[href],summary,[role=button]');
        if (control && !selected.range.intersectsNode(control)) return;
        if (this.open({...selected,range:selected.range.cloneRange(),selectedText:selected.range.toString()})) {
          event.preventDefault(); event.stopPropagation();
        }
        return;
      }
      if (event.key === 'Escape') this.hideMarkActions();
      if (!event.shiftKey || !['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End','PageUp','PageDown'].includes(event.key)
        || event.target.closest?.('textarea,input,[contenteditable=true]')) return;
      this.keyboard = true; this.dismissedRange = undefined; this.hideOffer();
    };
    finishKeyboardSelection = event => {
      if (event.key !== 'Shift' || !this.keyboard) return;
      this.keyboard = false; this.selectionChanged();
    };
    selectionChanged = () => {
      if (this.entry || this.pointer !== undefined || this.keyboard || this.app.tooltips?.isSelecting()) return;
      if (this.offer?.gutterRow && window.getSelection()?.isCollapsed !== false) return;
      if (!this.touchSettling && !window.matchMedia?.('(pointer:coarse)').matches) { this.offerSelection(); return; }
      this.hideOffer(); clearTimeout(this.settleTimer);
      this.settleTimer = setTimeout(() => { this.touchSettling = false; this.offerSelection(); },210);
    };
    offerSelection() {
      if (this.entry) return;
      const selected = this.selection();
      if (selected && (this.offer && selected.backward === this.offer.backward && sameRange(selected.range,this.offer.range)
        || this.dismissedRange && sameRange(selected.range,this.dismissedRange))) return;
      this.hideOffer();
      this.dismissedRange = undefined;
      if (!selected) return;
      this.showOffer(selected);
      if (this.offerPointer && this.pointerInSelection(this.offerPointer,selected.range,selected.content)) this.setOfferHover(true);
      else this.dismissOfferAfter(3000);
    }
    showOffer(selected) {
      this.offer = {...selected,range:selected.range.cloneRange(),selectedText:selected.selectedText ?? window.getSelection().toString()};
      this.offerSize.observe(selected.content);
      this.refresh();
    }
    offerPreviewLine(row,files) {
      this.hideOffer(); this.hideMarkActions();
      if (this.entry) return;
      const task = this.app.sessions?.annotationTask(), tab = files.tabs.get(files.activeKey);
      const source = row.querySelector(codeText);
      const directory = files.previewRoot(tab?.source);
      if (!task || !tab || !source || (!directory && !absoluteFilePath(tab.path))) return;
      const text = source.textContent;
      const range = document.createRange(); range.selectNodeContents(source);
      this.showOffer({range,backward:false,content:files.content,preview:row.closest('pre.code'),anchorKind:tab.kind,
        tab,directory,task,selectedText:text,codeRows:[{source,range,text}],gutterRow:row});
      if (this.offerPointer?.target && previewCodeLine(this.offerPointer.target) === row) this.setOfferHover(true);
      else this.dismissOfferAfter(3000);
    }
    dismissOfferAfter(delay) {
      clearTimeout(this.offerTimer);
      this.offerTimer = setTimeout(() => { this.dismissedRange = this.offer?.range; this.hideOffer(); },delay);
    }
    setOfferHover(hovered) {
      if (!this.offer || this.offerHovered === hovered) return;
      this.offerHovered = hovered;
      if (hovered) clearTimeout(this.offerTimer);
      else this.dismissOfferAfter(5000);
    }
    pointerInSelection({target,clientX:x,clientY:y},range,content) {
      if (!target || content && !content.contains(target)) return false;
      const source = target.closest?.('pre.code') ? target.closest(codeText) : target;
      if (!source || !range.intersectsNode(source)) return false;
      return [...selectedNodeRange(source,range).getClientRects()].some(rect => rect.width && rect.height
        && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom);
    }
    pointerInOffer(point) {
      const tooltips = this.app.tooltips;
      if (tooltips?.visible && this.selectionActions.contains(tooltips.visible)
        && (tooltips.isSelecting() || tooltips.tip.contains(point.target))) return true;
      return point.target && (this.selectionActions.contains(point.target)
        || this.offer.gutterRow && previewCodeLine(point.target) === this.offer.gutterRow
        || this.pointerInSelection(point,this.offer.range,this.offer.content));
    }
    inspectOffer = event => {
      if (this.wordClick && event.pointerId === this.pointer.pointerId && this.wordDrag(event)) this.clearWordClick();
      if (event.pointerType !== 'mouse' || event.buttons) return;
      this.offerPointer = event;
      if (!this.entry && this.pointer === undefined && !this.keyboard && !this.touchSettling && this.referenceMenu.hidden) {
        if (this.offer) {
          this.setOfferHover(Boolean(this.pointerInOffer(event)));
        } else {
          const selection = window.getSelection?.();
          if (selection?.rangeCount && !selection.isCollapsed && this.pointerInSelection(event,selection.getRangeAt(0))) {
            const selected = this.selection();
            if (selected) { this.showOffer(selected); this.setOfferHover(true); }
          }
        }
      }
      if (this.offerHovered) this.hideMarkActions(); else this.inspectMarkActions(event);
    };
    draftMarkAt(event) {
      if (this.entry || this.pointer !== undefined || !this.visibleMarks.length) return;
      const {clientX:x,clientY:y,target} = event, source = target.closest?.(codeText);
      let note, reference, anchor;
      for (const mark of this.visibleMarks) {
        if (mark.isReference ? reference : note) continue;
        if (!mark.content.contains(target)) continue;
        const range = mark.codeRows ? mark.codeRows.find(row => row.source === source)?.range : mark.range;
        if (!range?.intersectsNode(target)) continue;
        const rect = [...range.getClientRects()].find(rect => rect.width && x >= rect.left && x <= rect.right
          && y >= rect.top && y <= rect.bottom+3);
        if (!rect) continue;
        if (mark.isReference) reference = mark; else note = mark;
        anchor ??= {left:x-10,top:rect.top,bottom:rect.bottom};
        if (note && reference) break;
      }
      if (anchor) return {note,reference,anchor};
    }
    showMarkActions({note,reference,anchor}) {
      this.noteMark = note; this.referenceMark = reference;
      this.note.hidden = !note; this.removeReference.hidden = !reference;
      this.note.textContent = note?.note || '';
      this.position(this.markActions,note ?? reference,false,anchor);
    }
    hideMarkActions = () => {
      clearTimeout(this.markTimer); this.markTimer = undefined;
      this.noteMark = this.referenceMark = undefined;
      if (!this.markActions.hidden) this.markActions.hidden = true;
      this.note.hidden = this.removeReference.hidden = true;
    };
    inspectMarkActions = event => {
      if (event.pointerType !== 'mouse' || event.buttons) return;
      if (this.markActions.contains(event.target)) {
        clearTimeout(this.markTimer); this.markTimer = undefined; return;
      }
      const hit = this.draftMarkAt(event);
      if (hit) {
        clearTimeout(this.markTimer); this.markTimer = undefined;
        if (this.markActions.hidden || this.noteMark?.id !== hit.note?.id || this.referenceMark?.id !== hit.reference?.id) this.showMarkActions(hit);
      } else if (!this.markActions.hidden && !this.markTimer) this.markTimer = setTimeout(this.hideMarkActions,220);
    };
    tapDraftMark = event => {
      if (event.pointerType !== 'touch' || this.markActions.contains(event.target) || window.getSelection()?.isCollapsed === false) return;
      const hit = this.draftMarkAt(event);
      if (!hit) return;
      event.preventDefault(); event.stopPropagation();
      this.showMarkActions(hit);
    };
    cancelReference() {
      const sessions = this.app.sessions, mark = this.referenceMark;
      if (!mark || sessions?.annotationTask() !== this.draftTask) return;
      const focused = document.activeElement === this.removeReference;
      sessions.removeImage(this.draftTask,mark.id,{focus:false}); this.hideMarkActions();
      if (focused) mark.content.focus({preventScroll:true});
      this.showReferenceStatus(undefined,'已取消引用');
    }
    selectionReference(selected) {
      if (!selected) return;
      const quote = selected.selectedText ?? window.getSelection()?.toString();
      if (typeof quote !== 'string' || (!quote.trim() && !selected.gutterRow)) return;
      const anchor = draftSelectionAnchor(selected);
      if (selected.label) return {label:selected.label,turn:selected.turn,quote,anchor};
      const {tab,directory} = selected;
      const first = selected.codeRows?.[0];
      if (first?.source.parentElement.id) {
        anchor.row = first.source.parentElement.id;
        anchor.column = annotationAnchor(first.range,first.source,anchor.kind).start;
      }
      const source = annotationQuote({...selected,selectedText:quote}) ?? {...fileReference(directory,tab.path),quote};
      return {...source,quote:quote.trim() ? source.quote : undefined,anchor};
    }
    addReference(reference,task) {
      if (!reference || !task) { this.showReferenceStatus('无法添加这个引用。'); return; }
      this.hideOffer();
      const error = this.app.sessions.addReference(reference,task);
      const selection = !error && reference.anchor?.text && window.getSelection();
      if (selection?.rangeCount && selection.getRangeAt(0).toString() === reference.anchor.text) selection.removeAllRanges?.();
      this.showReferenceStatus(error,this.app.sessions.sentPromptEdit ? '已添加引用到正在编辑的消息' : undefined);
    }
    showReferenceStatus(error,success = '已添加引用到草稿') {
      clearTimeout(this.referenceTimer);
      this.referenceStatus.textContent = error || success;
      this.referenceStatus.hidden = false;
      this.referenceTimer = setTimeout(() => { this.referenceStatus.hidden = true; },2500);
    }
    async copyFileLocation(path,line) {
      try {
        await window.agentBotMarkdown.copy(line ? `${path}:${line}` : path);
        this.showReferenceStatus(undefined,line ? '已复制文件路径和行号' : '已复制文件路径');
      } catch { this.showReferenceStatus('复制失败。'); }
    }
    referenceActions(reference,task,selection) {
      const label = reference.files ? '引用 '+reference.files.length+' 个文件'
        : reference.sessionId ? '引用该会话' : reference.commitId ? '引用该提交' : reference.url ? '引用该网页'
        : selection ? '引用该选区' : reference.directory ? '引用该路径' : '引用该文件';
      return [
        ['quote',label,() => this.addReference(reference,task)],
        ['annotation','添加批注',point => {
          if (!task || task !== this.app.sessions?.annotationTask()) { this.showReferenceStatus('当前任务已切换或无法输入消息。'); return; }
          this.openEditor({...(selection ?? {content:this.app,point}),task,annotation:reference});
        }],
      ];
    }
    referenceContext = event => {
      const task = this.app.sessions?.annotationTask();
      const files = this.app.filesPanel, target = event.target;
      if (!files?.contains(target) || this.entry) return;
      const fileRow = target.closest('.file-navigation [data-file-path]'), tabRow = target.closest('.file-tab');
      const contextTab = files.tabs.get(tabRow?.dataset.key);
      const directoryRow = target.closest('.file-navigation details:is([data-directory],[data-filter-directory]) > summary');
      const directoryControl = target.closest('[data-reference-directory]');
      const inPreview = !files.hidden && files.renderedKey === files.activeKey && files.content.contains(target);
      if (!task && !inPreview && !contextTab && !directoryRow && !fileRow) return;
      let reference, trigger, location, revealEntry, selection;
      if (fileRow && !fileRow.disabled) {
        revealEntry = fileRow.dataset.filePath;
        const root = files.previewRoot(files.explorerDirectory);
        const sources = files.contextFileRows(fileRow).map(row => fileReference(root,row.dataset.filePath,row.dataset.originalPath));
        if (sources.length && sources.every(Boolean)) reference = sources.length === 1 ? sources[0] : {files:sources};
        trigger = fileRow;
      } else if (directoryRow) {
        const {directory,filterDirectory} = directoryRow.parentElement.dataset;
        revealEntry = directory ?? filterDirectory;
        reference = directoryReference(files.treeRoot,revealEntry);
        trigger = directoryRow;
      } else if (directoryControl) {
        reference = directoryReference(undefined,directoryControl.dataset.referenceDirectory);
        trigger = directoryControl;
      } else if (tabRow || inPreview) {
        const tab = files.tabs.get(tabRow?.dataset.key ?? files.activeKey);
        if (tab?.kind === 'web') reference = {url:tab.path,label:tab.pageTitle};
        else if (['file','diff'].includes(tab?.kind)) {
          const directory = files.previewRoot(tab.source);
          reference = fileReference(directory,tab.path,tab.original);
          if (reference) reference.anchor = draftDiffSource(tab,directory);
          if (inPreview && reference) {
            location = previewFileLocation(target,reference);
            const selected = this.selection();
            const excerpt = selected?.tab === tab && this.selectionReference(selected);
            if (excerpt) { reference = excerpt; selection = selected; }
          }
        }
        trigger = tabRow?.querySelector('[role=tab]') ?? files.content;
      }
      const items = task && reference ? this.referenceActions(reference,task,selection) : [];
      const sessions = this.app.sessions;
      if (revealEntry && sessions?.csrf && sessions.fileManager && files.treeApi) {
        const url = new URL(files.treeApi), workspace = url.pathname + url.search;
        items.push(['folder',sessions.fileManager,async () => {
          try {
            const result = await sessions.fetch('/reveal',{body:{workspace,entry:revealEntry}});
            if (result.fallback) this.showReferenceStatus(undefined,'原路径已不存在，已打开上级目录');
          } catch (error) { this.showReferenceStatus(error.message); }
        }]);
      }
      if (directoryRow) {
        const path = directoryRow.parentElement.dataset.directory;
        if (path) {
          items.push(['searchText','在此目录中搜索',() => files.projectSearch.scope(path,false)]);
          items.push(['close','排除此目录',() => files.projectSearch.scope(path,true)]);
        }
      }
      if (contextTab) {
        const pinned = files.pinnedTabs.has(contextTab.key);
        const label = files.chinese ? (pinned ? '取消固定' : '固定') : (pinned ? 'Unpin' : 'Pin');
        items.push([pinned?'unpin':'pin',label,() => files.setTabPinned(contextTab.key,!pinned,trigger)]);
        const rows = [...files.tabBar.querySelectorAll('.file-tab')];
        const close = targets => targets.length ? () => files.closeTabRows(targets,contextTab) : undefined;
        items.push(['closeRight',files.chinese?'关闭右侧标签页':'Close Tabs to the Right',close(pinned ? rows : rows.slice(rows.indexOf(tabRow)+1))]);
        items.push(['closeOthers',files.chinese?'关闭其他标签页':'Close Other Tabs',close(rows.filter(row => row !== tabRow))]);
      }
      if (location) {
        items.push(['copy','复制文件路径',() => void this.copyFileLocation(location.path)]);
        if (location.line) items.push(['copy','复制文件路径和行号',() => void this.copyFileLocation(location.path,location.line)]);
      }
      if (inPreview && files.hasCodePreview()) {
        items.push(['wrap',files.wrap ? '关闭自动换行' : '开启自动换行',() => files.toggleWrap(),'Alt+Z']);
      }
      if (items.length) this.showReferenceMenu(event,trigger,items);
    };
    showReferenceMenu(event,trigger,actions) {
      event.preventDefault();
      if (narrowFileLayout() && trigger.matches(taskRow)) clearControlSelection(taskRow);
      this.closeReferenceMenu(); this.hideOffer(); this.hideMarkActions();
      const menu = this.referenceMenu;
      const items = actions.map(([name,label,action,shortcut]) => {
        const button = element('button'); button.type = 'button'; button.setAttribute('role','menuitem');
        button.append(typeof name === 'string' ? icon(name) : name,element('span',label));
        if (shortcut) button.append(element(action ? 'kbd' : 'small',shortcut));
        if (action) button.onclick = () => { this.closeReferenceMenu(true); action(point); };
        else button.disabled = true;
        return button;
      });
      menu.replaceChildren(...items);
      this.referenceTrigger = trigger;
      menu.hidden = false;
      const origin = trigger.getBoundingClientRect(), {width,height} = menu.getBoundingClientRect();
      const viewport = window.visualViewport, left = viewport?.offsetLeft ?? 0, top = viewport?.offsetTop ?? 0;
      const right = left+(viewport?.width || document.documentElement.clientWidth), bottom = top+(viewport?.height || document.documentElement.clientHeight);
      const point = event.clientX || event.clientY ? {x:event.clientX,y:event.clientY} : {x:origin.left,y:origin.bottom};
      menu.style.left = `${Math.max(left+4,Math.min(point.x,right-width-4))}px`;
      menu.style.top = `${Math.max(top+4,Math.min(point.y,bottom-height-4))}px`;
      items[0].focus({preventScroll:true});
    }
    closeReferenceMenu(restoreFocus = false) {
      if (this.referenceMenu.hidden) return;
      if (narrowFileLayout()) clearControlSelection('.workspace-reference-menu');
      const trigger = this.referenceTrigger;
      this.referenceTrigger = undefined; this.referenceMenu.hidden = true;
      if (restoreFocus && trigger?.isConnected) trigger.focus({preventScroll:true});
      if (trigger && this.app.taskSidebar?.contains(trigger)) this.app.deferTaskPreviewClose();
      if (trigger && this.app.filesPanel?.explorerPane.contains(trigger)) this.app.filesPanel.deferExplorerPreviewClose();
    }
    referenceMenuKeys = event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.closeReferenceMenu(true); return; }
      if (!['ArrowUp','ArrowDown','Home','End'].includes(event.key)) return;
      event.preventDefault();
      const items = [...this.referenceMenu.children].filter(item => !item.disabled), current = items.indexOf(event.target);
      const index = event.key === 'Home' ? 0 : event.key === 'End' ? items.length-1
        : (current + (event.key === 'ArrowDown' ? 1 : items.length-1)) % items.length;
      items[index].focus({preventScroll:true});
    };
    selection() {
      const sessions = this.app.sessions, task = sessions?.annotationTask(), selection = window.getSelection?.();
      if (!selection?.rangeCount || selection.isCollapsed || !task) return;
      const range = selection.getRangeAt(0);
      const backward = selection.focusNode === range.startContainer && selection.focusOffset === range.startOffset;
      const start = selectionElement(range.startContainer), end = selectionElement(range.endContainer);
      const chat = sessions?.body;
      if (chat?.contains(range.commonAncestorContainer) && start?.closest('.session-turn-content,.session-outbox') && end?.closest('.session-turn-content,.session-outbox')) {
        const label = start.closest('.session-message')?.getAttribute('aria-label') || (start.closest('[data-tool]') ? '工具输出' : '对话记录');
        const scope = selectionElement(range.commonAncestorContainer)?.closest('.session-turn-content,.session-outbox');
        const turns = [...new Set([start,end].map(node => node.closest('[data-turn]')?.dataset.turn).filter(Boolean))];
        return {range,backward,content:chat,preview:scope || chat,anchorKind:scope?.classList.contains('session-turn-content') ? 'turn' : scope ? 'outbox' : 'chat',
          task,label:'聊天 · '+label,turn:turns.join(' → ') || undefined};
      }
      const files = this.app.filesPanel, tab = files?.tabs.get(files.activeKey);
      if (!files || files.hidden || files.renderedKey !== tab?.key || !['file','diff'].includes(tab?.kind)) return;
      const content = files.content, directory = files.previewRoot(tab.source);
      if ((!directory && !absoluteFilePath(tab.path)) || !content.contains(range.commonAncestorContainer)) return;
      const preview = start?.closest('pre.code,.markdown-body');
      if (!preview || end?.closest('pre.code,.markdown-body') !== preview) return;
      const codeRows = preview.matches('.code') ? annotationCodeRows(preview,range) : undefined;
      if (codeRows?.length === 0) return;
      return {range,backward,codeRows,content,preview,anchorKind:tab.kind,tab,directory,task};
    }
    open(selected) {
      if (!selected || this.entry) return false;
      const {label,turn,selectedText,task,content,range,codeRows,tab,gutterRow} = selected;
      const annotation = label ? {label,turn,quote:selectedText} : annotationQuote(selected);
      if (!annotation || (!annotation.quote.trim() && !gutterRow)) return false;
      const anchor = draftSelectionAnchor(selected);
      this.openEditor({annotation:{...annotation,anchor},task,content,range,codeRows,tab,gutterRow});
      return true;
    }
    openNote() {
      const selected = this.visibleMarks.find(mark => mark.id === this.noteMark?.id);
      const task = this.app.sessions?.annotationTask();
      if (!selected || this.entry || this.markActions.hidden || this.note.hidden || !task || task !== this.draftTask) return;
      this.openEditor({...selected,task});
    }
    openEditor(entry) {
      this.entry = entry;
      this.editorWidth = 220;
      this.input.value = entry.note ?? '';
      this.input.placeholder = entry.annotation?.files ? '给 '+entry.annotation.files.length+' 个文件添加批注…' : '写批注…';
      this.form.setAttribute('aria-label',entry.id ? '编辑批注' : '添加批注');
      const action = entry.id ? '保存批注' : '添加到聊天';
      this.submit.setAttribute('aria-label',action); this.submit.dataset.tooltip = action;
      if (entry.codeRows) this.app.filesPanel.renderPreviewLine();
      this.highlight('workspace-annotation-selection',entry.codeRows?.map(row => row.range) ?? (entry.range ? [entry.range] : []));
      this.hideMarkActions();
      this.hideOffer(); this.form.hidden = false;
      this.grow(); this.input.focus({preventScroll:true});
    }
    grow() {
      const value = this.input.value;
      if (this.measure.textContent !== value) this.measure.textContent = value;
      if (this.editorMirror && this.editorMirror.dataset.value !== value) this.editorMirror.dataset.value = value;
      this.submit.disabled = !value.trim();
      this.refresh();
    }
    saveOnBlur() {
      if (!this.entry) return;
      if (this.input.value.trim()) this.commit(); else this.cancel();
    }
    commit() {
      const note = this.input.value.trim(), entry = this.entry;
      if (!entry || !note) return;
      const annotation = entry.id ? undefined : {...entry.annotation,note};
      if (annotation?.quote?.length > 100_000) { this.finish('选中的文字过长，请缩小选区后再添加批注。'); return; }
      const sessions = this.app.sessions;
      const error = entry.id ? sessions.editAnnotation(entry.id,note,entry.task) : sessions.addAnnotation(annotation,entry.task);
      this.finish(error);
    }
    remove() {
      const entry = this.entry;
      if (!entry) return;
      if (!entry.id) { this.cancel(); return; }
      this.finish(this.app.sessions.removeAnnotation(entry.id,entry.task));
    }
    finish(error) {
      if (!error) {
        const selection = window.getSelection();
        if (selection?.rangeCount && this.entry?.range && sameRange(selection.getRangeAt(0),this.entry.range)) selection.removeAllRanges();
        this.cancel(); return;
      }
      this.status.textContent = error; this.grow();
    }
    cancel() {
      const entry = this.entry;
      if (entry) this.dismissedRange = entry.range;
      this.entry = undefined;
      this.form.hidden = true; this.input.value = this.status.textContent = '';
      this.hideOffer(); this.hideMarkActions(); this.closeReferenceMenu(); this.highlight('workspace-annotation-selection',[]);
      if (entry?.codeRows) this.app.filesPanel.renderPreviewLine();
    }
    highlight(name,ranges) {
      if (!window.CSS?.highlights || typeof Highlight !== 'function') return;
      if (ranges.length) CSS.highlights.set(name,new Highlight(...ranges)); else CSS.highlights.delete(name);
    }
    updateDrafts(task,attachments) {
      if (task !== this.draftTask) this.hideMarkActions();
      this.draftTask = task;
      this.draftMarks = attachments.flatMap(({id,annotation,reference}) => {
        if (annotation?.anchor && annotation.quote !== undefined) return [{...annotation,id}];
        if (reference?.quote && (reference.anchor?.text || reference.path || reference.turn)) return [{...reference,id,isReference:true}];
        return [];
      });
      this.paintDrafts();
    }
    paintDrafts() {
      if (!window.CSS?.highlights) return;
      const files = this.app.filesPanel, tab = files?.tabs.get(files.activeKey), sessions = this.app.sessions;
      const file = files?.renderedKey === tab?.key && ['file','diff'].includes(tab?.kind)
        ? fileReference(files.previewRoot(tab.source),tab.path)?.path : undefined;
      const annotations = [], references = [], visible = [];
      for (const item of [...this.draftMarks].reverse()) {
        const {path,turn,anchor,isReference} = item;
        const kind = anchor?.kind ?? (path ? (item.originalLine ? 'diff' : 'file') : 'turn');
        let root;
        if (path) {
          if (!file || projectPath(file,file) !== projectPath(path,file) || tab.kind !== kind && !tab.preview?.comparison) continue;
          if (isReference && (anchor?.commit !== tab.commit || anchor?.patch && (tab.mode !== 'recorded' || tab.patch !== anchor.patch))) continue;
          const range = tab.preview?.sourceRange;
          if (range && item.line && !tab.preview.diffWindow) {
            const [first,last = first] = item.line.split('–').map(Number);
            if (first < (range.contextStart ?? range.start) || last > (range.contextEnd ?? range.end)) continue;
          }
          root = files.content.querySelector('pre.code:not(.workspace-code-gutter),.markdown-body');
        } else if (kind === 'turn') root = sessions?.turnNodes.get(turn)?.content;
        else root = kind === 'outbox' ? sessions?.outbox : sessions?.body;
        if (!root) continue;
        const code = path && root.matches('.code');
        let codeRows = code && isReference ? referenceCodeRows(root,item) : undefined;
        const range = codeRows ? codeRows[0]?.range : restoreAnnotationRange(root,anchor?.text ? anchor : {text:item.quote,codeOnly:true});
        if (!range) continue;
        if (code && !codeRows) codeRows = annotationCodeRows(root,range);
        if (codeRows?.length === 0) continue;
        visible.push({...item,range,codeRows,content:path ? files.content : sessions.body,tab:path ? tab : undefined});
        const ranges = isReference ? references : annotations;
        for (const part of codeRows?.map(row => row.range) ?? [range]) ranges.push(part);
      }
      this.visibleMarks = visible;
      const stillVisible = previous => !previous || visible.some(mark => mark.id === previous.id && mark.note === previous.note
        && mark.tab === previous.tab && mark.content.contains(previous.range.startContainer));
      if (!stillVisible(this.noteMark) || !stillVisible(this.referenceMark)) this.hideMarkActions();
      this.highlight('workspace-annotation-draft',annotations);
      this.highlight('workspace-reference-draft',references);
    }
    hasDraft() { return Boolean(this.entry); }
    refresh = () => {
      const mark = this.noteMark ?? this.referenceMark;
      if (mark && (!mark.content.isConnected || !mark.content.clientHeight)) this.hideMarkActions();
      const entry = this.entry;
      if (entry) {
        this.form.hidden = !entry.content.isConnected || !entry.content.clientHeight
          || Boolean(entry.tab && this.app.filesPanel.tabs.get(this.app.filesPanel.activeKey) !== entry.tab);
        if (!this.form.hidden) this.position(this.form,entry,true);
      } else if (this.offer) {
        this.position(this.selectionActions,this.offer,false);
        if (this.offerHovered && this.offerPointer && document.elementFromPoint) {
          const {clientX,clientY} = this.offerPointer;
          this.setOfferHover(Boolean(this.pointerInOffer({clientX,clientY,target:document.elementFromPoint(clientX,clientY)})));
        }
      }
    };
    position(node,selection,editing,anchor) {
      const {content,range,codeRows,gutterRow} = selection, bounds = content.getBoundingClientRect();
      const viewport = window.visualViewport, gap = 5;
      const margin = selection.point ? gap : 0;
      const leftEdge = viewport?.offsetLeft || 0, topEdge = viewport?.offsetTop || 0;
      const rightEdge = leftEdge+(viewport?.width || document.documentElement.clientWidth);
      const bottomEdge = topEdge+(viewport?.height || document.documentElement.clientHeight);
      const first = codeRows?.[0], last = codeRows?.at(-1);
      const contentLeft = bounds.left+content.clientLeft, contentTop = bounds.top+content.clientTop;
      let minLeft = Math.max(contentLeft,leftEdge+margin), maxRight = Math.min(contentLeft+content.clientWidth,rightEdge-margin);
      if (editing && first) {
        const scroll = first.source.closest('.workspace-code-scroll');
        const padding = parseFloat(window.getComputedStyle?.(first.source)?.paddingInlineStart) || 0;
        const gutterEdge = scroll?.getBoundingClientRect().left ?? minLeft;
        minLeft = Math.max(minLeft+gap,gutterEdge+gap,first.source.getBoundingClientRect().left+padding);
        maxRight -= gap;
      }
      const minTop = Math.max(contentTop,topEdge+margin), maxBottom = Math.min(contentTop+content.clientHeight,bottomEdge-margin);
      if (maxRight <= minLeft || maxBottom <= minTop) { node.hidden = true; return; }
      const lineStart = !editing && last && coversCodeRows(codeRows);
      let rect;
      if (selection.point) {
        const {x,y} = selection.point;
        rect = {left:x,top:y,bottom:y};
      } else if (gutterRow) {
        const {left} = last.source.getBoundingClientRect(), {top,bottom} = gutterRow.getBoundingClientRect();
        rect = {left,top,bottom};
        if (!editing && (bottom <= minTop || top >= maxBottom)) { node.hidden = true; return; }
      } else if (!editing) {
        rect = anchor ?? (lineStart ? last.source.getBoundingClientRect() : annotationFocusRect(selection,minLeft,maxRight));
        if (!rect || rect.bottom <= minTop || rect.top >= maxBottom || !anchor && lineStart && (rect.right <= minLeft || rect.left >= maxRight)) {
          node.hidden = true; return;
        }
      } else if (first) {
        const left = first === last ? first.range.getBoundingClientRect().left : minLeft;
        rect = {left,top:first.source.parentElement.getBoundingClientRect().top,bottom:last.source.parentElement.getBoundingClientRect().bottom};
      } else rect = range.getBoundingClientRect();
      node.hidden = false;
      if (anchor) node.style.maxWidth = `${Math.max(1,Math.min(360,maxRight-minLeft-2*gap))}px`;
      if (editing) {
        const available = Math.min(420,maxRight-minLeft);
        if (this.editorWidth < available) {
          // Leave room for fractional glyph widths and for the next few keystrokes.
          const required = Math.ceil(this.measure.getBoundingClientRect().width)+this.actions.offsetWidth+26;
          if (required > this.editorWidth) this.editorWidth = required+24;
        }
        const width = `${Math.min(available,this.editorWidth)}px`;
        if (node.style.width !== width) node.style.width = width;
      }
      const {width,height} = node.getBoundingClientRect();
      if (!editing && (width > maxRight-minLeft || height > maxBottom-minTop)) { node.hidden = true; return; }
      const alignRight = !editing && !anchor && !lineStart;
      const inset = editing || alignRight ? 0 : Math.min(gap,(maxRight-minLeft-width)/2);
      const left = Math.max(minLeft+inset,Math.min(alignRight ? rect.right-width : rect.left,maxRight-width-inset));
      const after = rect.bottom+gap, before = rect.top-height-gap;
      const top = after+height <= maxBottom || before < minTop ? after : before;
      node.style.left = `${left}px`;
      node.style.top = `${Math.max(minTop,Math.min(top,maxBottom-height))}px`;
    }
    disconnect() {
      this.clearWordClick();
      this.listeners.abort(); this.observer?.disconnect(); clearTimeout(this.settleTimer); this.cancel();
      this.highlight('workspace-annotation-draft',[]);
      this.highlight('workspace-reference-draft',[]);
      clearTimeout(this.referenceTimer);
      this.selectionActions.remove(); this.markActions.remove(); this.form.remove(); this.referenceMenu.remove(); this.referenceStatus.remove();
    }
  }
  const toolIcons = {
    command:'terminal',execute:'terminal',repl:'terminal',read:'file',edit:'pencil',write:'pencil',file_change:'diff',
    delete:'trash',move:'forward',search:'search',web_search:'search',fetch:'web',mcp:'plug',
    image_view:'file-image',image_generation:'file-image',think:'chat',switch_mode:'branch',hourglass:'hourglass',
  };
  const gitStatus = (item, comparingCommits) => {
    const index = item.index || ' ', worktree = item.worktree || ' '; if (index === ' ' && worktree === ' ') return;
    const names = {M:'修改',A:'新增',D:'删除',R:'重命名',C:'复制',T:'类型变化'};
    const labels = item.conflict ? ['冲突'] : item.untracked ? ['未跟踪'] : comparingCommits ? ['提交间改动 · '+(names[worktree] || worktree)]
      : [index !== ' ' ? '已暂存 · '+(names[index] || index) : '',worktree !== ' ' ? '未暂存 · '+(names[worktree] || worktree) : ''].filter(Boolean);
    const status = element('span',item.conflict?'!':item.untracked?'U':index === 'D' || worktree === 'D'?'D':index !== ' '?index:worktree,'change-status');
    status.dataset.tooltip = labels.join(' / '); status.setAttribute('aria-hidden','true'); status.dataset.kind = item.conflict?'conflict':item.untracked?'untracked':index === 'D' || worktree === 'D'?'deleted':'changed'; return status;
  };
  const lineStats = item => {
    const stats = element('span',undefined,'tree-line-stats');
    if (Number.isSafeInteger(item.additions) && Number.isSafeInteger(item.deletions)) {
      stats.append(element('span','+'+item.additions,'line-additions'),element('span','−'+item.deletions,'line-deletions'));
      stats.dataset.tooltip = (item.directory?'目录累计':'')+'增加 '+item.additions+' 行，删除 '+item.deletions+' 行'+(item.lineStatsIncomplete?'（部分文件无可用行数，仅累计已统计文本文件）':'');
    } else { stats.textContent = '—'; stats.dataset.tooltip = '无可用文本行数统计（二进制、超过 2 MiB、读取超时或失败）。'; }
    stats.setAttribute('aria-hidden','true'); return stats;
  };
  const directoryGitStatus = (summary,item) => {
    if (item.ignored) { summary.classList.add('is-git-ignored'); summary.setAttribute('aria-label',item.name+'，Git 已忽略'); }
    if (!item.changes) return;
    const count = element('span',String(item.changes),'directory-git-status count-badge'), label = '目录内 '+item.changes+' 个文件有 Git 变更', stats = lineStats(item), metadata = element('span',undefined,'tree-git-meta');
    count.dataset.tooltip = label; count.setAttribute('aria-hidden','true'); metadata.append(stats,count); summary.append(metadata); summary.setAttribute('aria-label',item.name+(item.ignored?'，Git 已忽略':'')+'，'+label+'，'+stats.dataset.tooltip);
  };
  const tabStripSelector = '.file-tabs,.explorer-directory-tabs,.workspace-panel-tabs';
  const horizontalStripSelector = tabStripSelector+',.session-draft-images';
  const chatScrollRegion = '.session-chat-body';
  const wheelScale = (mode,size) => mode === 1 ? 16 : mode === 2 ? size : 1;
  function scrollStripWheel(event,apply) {
    if (!event.cancelable || event.defaultPrevented || event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
    const strip = event.currentTarget, before = strip.scrollLeft, width = strip.clientWidth;
    const left = Math.max(0,Math.min(strip.scrollWidth-width,before+event.deltaY*wheelScale(event.deltaMode,width)));
    if (left === before) return;
    if (typeof apply === 'function') apply(left); else strip.scrollLeft = left;
    if (strip.scrollLeft !== before) event.preventDefault();
  }
  const pinnedTabWidth = 32;
  class WorkspaceScrollbars {
    scrollStrip = scrollStripWheel;
    constructor(host) {
      this.host = host; this.hovered = new Set(); this.recent = new Map(); this.entries = new Map(); this.targets = new WeakMap();
      this.layer = element('div',undefined,'workspace-scrollbars'); this.layer.setAttribute('aria-hidden','true'); host.append(this.layer);
      this.layer.addEventListener('pointerdown',this.startDrag); this.layer.addEventListener('pointermove',this.moveDrag);
      this.layer.addEventListener('pointerup',this.endDrag); this.layer.addEventListener('pointercancel',this.endDrag); this.layer.addEventListener('lostpointercapture',this.endDrag);
      this.layer.addEventListener('wheel',this.wheel,{passive:false});
      host.addEventListener('pointerover',this.pointer); host.addEventListener('pointerout',this.pointer);
      host.addEventListener('wheel',this.chatScrollInput,{passive:true}); host.addEventListener('keydown',this.chatScrollInput);
      host.addEventListener('touchmove',this.chatScrollInput,{passive:true}); host.addEventListener('scrollend',this.chatScrollEnded,true);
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
      const reader = horizontal && node.matches(codeScrollRegion) ? node.closest('.content-body') : undefined;
      const code = !horizontal && node.matches('.content-body') ? filePreviewScroll(node) : undefined;
      const corner = axes[horizontal?'vertical':'horizontal'] || (reader && reader.scrollHeight > reader.clientHeight+1)
        || (code && code !== node && code.scrollWidth > code.clientWidth+1);
      const length = Math.max(0,size-4-(corner?12:0));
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
      event.preventDefault(); if (!onThumb) this.applyDrag(this.dragging,coordinate,bounds.port,geometry); this.queue();
    };
    moveDrag = event => {
      const drag = this.dragging; if (!drag || event.pointerId !== drag.pointerId) return;
      drag.coordinate = drag.axis === 'x'?event.clientX:event.clientY;
      event.preventDefault(); this.queue();
    };
    applyDrag({node,axis,grab},coordinate,port,geometry) {
      const horizontal = axis === 'x', start = port[horizontal?'left':'top']+2;
      const ratio = Math.max(0,Math.min(1,(coordinate-start-grab)/geometry.travel));
      node[horizontal?'scrollLeft':'scrollTop'] = ratio*geometry.max;
      geometry.position = ratio*geometry.travel;
    }
    endDrag = event => {
      const drag = this.dragging; if (!drag || event && event.pointerId !== drag.pointerId) return;
      if (event?.type === 'pointerup' && drag.coordinate !== undefined) {
        const {node,axis,coordinate} = drag, axes = this.axes(node), bounds = axes && this.bounds(node);
        if (bounds && axes[axis === 'x'?'horizontal':'vertical']) {
          const geometry = this.geometry(node,axis,axes);
          if (geometry.travel > 0) this.applyDrag(drag,coordinate,bounds.port,geometry);
        }
      }
      this.dragging = undefined; drag.track.classList.remove('is-dragging'); this.host.classList.remove('is-scrollbar-dragging');
      if (drag.track.hasPointerCapture(drag.pointerId)) drag.track.releasePointerCapture(drag.pointerId);
      this.recent.set(drag.node,Date.now()+900); this.queue();
    };
    wheel = event => {
      const target = this.targets.get(event.target.closest('.scrollbar-track')); if (!target || event.ctrlKey) return;
      let x = event.deltaX, y = event.deltaY;
      if (target.node.matches(horizontalStripSelector) && Math.abs(y) > Math.abs(x) || event.shiftKey && x === 0) { x = y; y = 0; }
      let moved = false;
      for (const [axis,delta] of [['x',x],['y',y]]) {
        if (!delta) continue;
        const horizontal = axis === 'x', property = horizontal?'scrollLeft':'scrollTop';
        for (let node = target.node; node && this.host.contains(node); node = node.parentElement) {
          const axes = this.axes(node); if (!axes?.[horizontal?'horizontal':'vertical']) continue;
          const size = horizontal?node.clientWidth:node.clientHeight, maximum = (horizontal?node.scrollWidth:node.scrollHeight)-size;
          const before = node[property], scale = wheelScale(event.deltaMode,size);
          node[property] = Math.max(0,Math.min(maximum,before+delta*scale)); if (node[property] === before) continue;
          moved = true; this.recent.set(node,Date.now()+900); break;
        }
      }
      if (moved) { event.preventDefault(); this.queue(); }
    };
    chatScrollInput = event => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      const node = event.target.closest?.(chatScrollRegion);
      if (!node) return;
      if (event.type === 'wheel' && !event.deltaX && !event.deltaY) return;
      if (event.type === 'touchmove' && event.touches?.length !== 1) return;
      if (event.type === 'keydown' && (event.target !== node || !['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','PageUp','PageDown','Home','End',' '].includes(event.key))) return;
      // A scroll event can also come from a script or the browser clamping the position on resize.
      this.chatScrollIntent = {node,until:Date.now()+500,touch:event.type === 'touchmove',height:node.clientHeight,content:node.scrollHeight};
    };
    chatScrollEnded = event => this.clearChatScrollIntent(event.target);
    clearChatScrollIntent(node) {
      if (this.chatScrollIntent?.node === node) this.chatScrollIntent = undefined;
    }
    resetChatScroll(node) {
      if (this.dragging?.node === node) this.endDrag();
      this.clearChatScrollIntent(node);
      if (this.recent.delete(node)) this.queue();
    }
    scrolled = event => {
      const node = event.target;
      if (node.nodeType === 1) {
        const now = Date.now(), intent = this.chatScrollIntent;
        if (!node.matches(chatScrollRegion)) this.recent.set(node,now+900);
        else if (intent?.node === node && intent.until > now && intent.height === node.clientHeight && intent.content === node.scrollHeight) {
          this.recent.set(node,now+900);
          if (intent.touch) intent.until = now+200;
        }
      }
      this.queue();
    };
    queue = () => {
      if (!this.host.isConnected || this.host.dataset.paneSwipe || this.host.endDrag || this.frame !== undefined) return;
      this.frame = window.requestAnimationFrame(() => { this.frame = undefined; this.render(); });
    };
    axes(node) {
      if (this.host.filesPanel?.hasAttribute('data-explorer-preview') && node.closest('.file-main')) return;
      if (!this.host.contains(node) || !(node.clientWidth > 0 && node.clientHeight > 0) || node.matches('.address-options,.git-graph-branch-list')) return;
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
      if (this.host.endDrag) return;
      const now = Date.now(); clearTimeout(this.timer);
      for (const [node,until] of this.recent) if (until <= now || !this.host.contains(node)) this.recent.delete(node);
      for (const node of this.hovered) if (!this.host.contains(node)) this.hovered.delete(node);
      const measured = [];
      const drag = this.dragging;
      let dragEntry;
      for (const node of new Set([...this.hovered,...this.recent.keys(),...(drag?[drag.node]:[])])) {
        const axes = this.axes(node), bounds = axes && this.bounds(node);
        if (!axes) this.recent.delete(node);
        if (!bounds) continue;
        const entry = {
          node,bounds,
          horizontal:axes.horizontal ? this.geometry(node,'x',axes) : undefined,
          vertical:axes.vertical ? this.geometry(node,'y',axes) : undefined,
        };
        measured.push(entry);
        if (node === drag?.node) dragEntry = entry;
      }
      // Reuse the frame's measurements for both the drag and its overlay.
      if (drag) {
        const geometry = dragEntry?.[drag.axis === 'x'?'horizontal':'vertical'];
        if (!geometry || geometry.travel <= 0) this.endDrag();
        else if (drag.coordinate !== undefined) {
          this.applyDrag(drag,drag.coordinate,dragEntry.bounds.port,geometry);
          drag.coordinate = undefined;
        }
      }
      const visible = new Set();
      for (const {node,bounds,horizontal,vertical} of measured) {
        const {port,clip} = bounds; let entry = this.entries.get(node);
        if (!entry) {
          const box = element('div',undefined,'workspace-scrollbar'), x = element('span',undefined,'scrollbar-x'), y = element('span',undefined,'scrollbar-y');
          const trackX = element('div',undefined,'scrollbar-track scrollbar-track-x'), trackY = element('div',undefined,'scrollbar-track scrollbar-track-y');
          box.dataset.region = node.matches(tabStripSelector) ? 'tabs' : node.classList.contains('session-draft-images') ? 'attachments'
            : node.classList.contains('content-body') ? 'content' : node.matches(codeScrollRegion) ? 'code'
            : node.classList.contains('file-navigation') ? 'tree' : node.matches(chatScrollRegion) ? 'chat' : 'other';
          box.append(trackX,trackY,x,y); this.layer.append(box); entry = {box,x,y,trackX,trackY}; this.entries.set(node,entry);
          this.targets.set(trackX,{node,axis:'x'}); this.targets.set(trackY,{node,axis:'y'});
        }
        visible.add(node);
        Object.assign(entry.box.style,{left:clip.left+'px',top:clip.top+'px',width:clip.right-clip.left+'px',height:clip.bottom-clip.top+'px'});
        if (entry.x.hidden !== !horizontal) entry.x.hidden = entry.trackX.hidden = !horizontal;
        if (entry.y.hidden !== !vertical) entry.y.hidden = entry.trackY.hidden = !vertical;
        if (horizontal) {
          const region = entry.box.dataset.region, tabs = region === 'tabs', strip = tabs || region === 'attachments';
          const bottom = region === 'code' ? clip.bottom : port.bottom;
          const trackHeight = strip ? 6 : 12, trackTop = tabs ? port.top : bottom-trackHeight;
          const top = tabs ? port.top+1 : bottom-(strip ? 3 : 5);
          const left = port.left-clip.left+2;
          Object.assign(entry.x.style,{left:left+horizontal.position+'px',top:top-clip.top+'px',width:horizontal.thumb+'px'});
          Object.assign(entry.trackX.style,{left:left+'px',top:trackTop-clip.top+'px',width:horizontal.length+'px',height:trackHeight+'px'});
        }
        if (vertical) {
          Object.assign(entry.y.style,{left:port.right-clip.left-5+'px',top:port.top-clip.top+2+vertical.position+'px',height:vertical.thumb+'px'});
          Object.assign(entry.trackY.style,{left:port.right-clip.left-12+'px',top:port.top-clip.top+2+'px',width:'12px',height:vertical.length+'px'});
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
      this.host.removeEventListener('wheel',this.chatScrollInput); this.host.removeEventListener('keydown',this.chatScrollInput);
      this.host.removeEventListener('touchmove',this.chatScrollInput); this.host.removeEventListener('scrollend',this.chatScrollEnded,true);
      this.host.removeEventListener('scroll',this.scrolled,true); this.host.removeEventListener('load',this.queue,true); window.removeEventListener('resize',this.queue);
      this.chatScrollIntent = undefined;
      this.hovered.clear(); this.recent.clear(); this.entries.clear();
    }
  }
  const tooltipControls = '[data-tooltip], [data-tooltip-shortcut], [data-tooltip-overflow]';
  const tooltipHoverDelay = node => node ? node.tooltipHoverDelay ?? 400 : 0;
  function tooltipShortcut(value) {
    const shortcuts = (value || '').split(/\s+/u).filter(Boolean);
    const preferred = applePlatform ? 'Meta' : 'Control', alternate = applePlatform ? 'Control' : 'Meta';
    const keys = {Escape:'Esc',ArrowLeft:'←',ArrowRight:'→',ArrowUp:'↑',ArrowDown:'↓',
      ...(applePlatform ? {Control:'⌃',Meta:'⌘',Alt:'⌥',Shift:'⇧'} : {Control:'Ctrl'})};
    return shortcuts.map(shortcut => shortcut.split('+')).filter(parts => !parts.includes(alternate)
      || !shortcuts.includes(parts.map(key => key === alternate ? preferred : key).join('+')))
      .map(parts => parts.map(key => keys[key] || key).join(applePlatform ? '' : '+')).join(' / ');
  }
  const buttonShortcuts = ':is(button,a,[role=button]):is([aria-keyshortcuts],[data-tooltip-shortcut],[data-tooltip-detail-shortcut])';
  const shortcutModifier = applePlatform ? 'Meta' : 'Control';
  class WorkspaceTooltips {
    constructor(host) {
      this.host = host;
      const tip = this.tip = element('div',undefined,'workspace-tooltip');
      tip.id = 'workspace-tooltip-'+instanceId(); tip.setAttribute('role','tooltip'); tip.hidden = true;
      this.topLayer = typeof tip.showPopover === 'function';
      if (this.topLayer) tip.setAttribute('popover','manual');
      this.label = element('span'); this.detail = element('small',undefined,'workspace-tooltip-detail');
      this.shortcut = element('kbd'); this.detailShortcut = element('kbd',undefined,'workspace-tooltip-detail-shortcut');
      this.note = element('small',undefined,'workspace-tooltip-note');
      tip.append(this.label,this.shortcut,this.detail,this.detailShortcut,this.note); host.append(tip);
      const hints = this.hints = element('div',undefined,'workspace-shortcut-hints');
      hints.hidden = true; hints.setAttribute('aria-hidden','true');
      if (this.topLayer) hints.setAttribute('popover','manual');
      host.append(hints);
      this.events = new AbortController();
      const {signal} = this.events;
      for (const type of ['pointerover','pointerout']) host.addEventListener(type,this.pointer,{capture:true,signal});
      host.addEventListener('focusin',this.focus,{signal}); host.addEventListener('focusout',this.blur,{signal});
      host.addEventListener('pointerdown',this.pointerDown,{capture:true,signal});
      window.addEventListener('pointermove',this.pointerMove,{signal});
      for (const type of ['pointerup','pointercancel']) window.addEventListener(type,this.pointerUp,{signal});
      document.addEventListener('selectionchange',this.selectionChanged,{signal});
      host.addEventListener('scroll',this.scroll,{capture:true,signal});
      host.addEventListener('click',this.click,{signal});
      window.addEventListener('resize',() => { this.dismiss(); this.queueHints(); },{signal});
      window.addEventListener('blur',() => { this.dismiss(); this.hideHints(); },{signal});
      document.addEventListener('visibilitychange',() => { if (document.hidden) this.hideHints(); },{signal});
      window.addEventListener('keydown',this.key,{capture:true,signal});
      window.addEventListener('keyup',event => { if (event.key === shortcutModifier) this.hideHints(); },{capture:true,signal});
      this.size = new ResizeObserver(this.render);
      this.changes = new window.MutationObserver(records => {
        if (!records.some(record => !tip.contains(record.target) && !hints.contains(record.target))) return;
        if (this.visible) this.render();
        this.queueHints();
      });
      this.changes.observe(host,{subtree:true,childList:true,attributes:true,attributeFilter:['aria-label','aria-keyshortcuts','data-tooltip','data-tooltip-detail','data-tooltip-shortcut','data-tooltip-detail-shortcut','data-tooltip-overflow','data-pane','data-view','open','hidden']});
    }
    control(node) {
      if (!node) return;
      if (this.tip.contains(node)) return this.tip;
      const control = node.closest?.(tooltipControls), nativeTitle = node.closest?.('[title]');
      if (control && this.host.contains(control) && !(nativeTitle && control.contains(nativeTitle))) return control;
    }
    hasSelection() {
      const selection = window.getSelection?.();
      return Boolean(this.visible && selection?.anchorNode && !selection.isCollapsed && this.tip.contains(selection.anchorNode));
    }
    isSelecting() { return Boolean(this.selectionGesture) || this.hasSelection(); }
    pauseAutoHide() { clearTimeout(this.timer); clearTimeout(this.autoHide); }
    pointerDown = event => {
      if (!this.tip.contains(event.target)) { this.dismiss(); return; }
      this.pauseAutoHide();
      if (event.button === 0) this.selectionGesture = event;
    };
    pointerMove = event => {
      if (this.selectionGesture && this.selectionGesture.pointerId === event.pointerId) this.selectionGesture = event;
    };
    pointerUp = event => {
      if (!this.selectionGesture || this.selectionGesture.pointerId !== event.pointerId) return;
      this.keepSelectionInTip();
      this.selectionGesture = undefined;
      this.resumeAfterSelection();
    };
    keepSelectionInTip() {
      const point = this.selectionGesture;
      if (!point) return;
      const selection = window.getSelection?.();
      if (!selection?.anchorNode || selection.isCollapsed
        || !this.tip.contains(selection.anchorNode) || this.tip.contains(selection.focusNode)) return;
      const {left,right,top,bottom} = this.tip.getBoundingClientRect();
      const x = Math.max(left+2,Math.min(right-2,point.clientX));
      const y = Math.max(top+2,Math.min(bottom-2,point.clientY));
      const caret = document.caretPositionFromPoint?.(x,y);
      const range = caret ? undefined : document.caretRangeFromPoint?.(x,y);
      const node = caret?.offsetNode ?? range?.startContainer;
      if (node && this.tip.contains(node)) selection.extend(node,caret?.offset ?? range.startOffset);
      else {
        const after = point.clientY >= bottom || point.clientY > top && point.clientX >= right;
        selection.extend(this.tip,after ? this.tip.childNodes.length : 0);
      }
    }
    selectionChanged = () => {
      this.keepSelectionInTip();
      const selected = this.hasSelection();
      if (selected) this.pauseAutoHide();
      else if (this.textSelected) this.resumeAfterSelection();
      this.textSelected = selected;
    };
    resumeAfterSelection() {
      if (!this.visible || this.pointed === this.tip || this.isSelecting()) return;
      clearTimeout(this.timer);
      if (this.pointed === this.visible || this.focused === this.visible) this.startAutoHide();
      else this.timer = setTimeout(this.dismiss,140);
    }
    pointer = event => {
      if (event.pointerType === 'touch') return;
      const node = this.control(event.type === 'pointerout' ? event.relatedTarget : event.target);
      if (node === this.pointed) return;
      const wasOverTip = this.pointed === this.tip;
      this.pointed = node;
      if (node === this.tip || this.isSelecting()) {
        this.pauseAutoHide(); return;
      }
      const target = node || this.focused;
      if (target && target === this.visible) {
        clearTimeout(this.timer);
        if (wasOverTip) this.startAutoHide();
      } else if (target) this.schedule(target,tooltipHoverDelay(node));
      else { clearTimeout(this.timer); this.timer = setTimeout(this.dismiss,140); }
    };
    focus = event => {
      const node = this.control(event.target);
      if (node && node !== this.tip && !node.hasAttribute('data-tooltip-hover-only') && node.matches(':focus-visible')) {
        this.focused = node; this.schedule(node,0);
      }
    };
    blur = event => {
      if (this.focused !== event.target) return;
      this.focused = undefined;
      if (this.pointed === this.tip || this.isSelecting()) return;
      if (this.pointed) this.schedule(this.pointed,tooltipHoverDelay(this.pointed));
      else this.dismiss();
    };
    click = event => {
      const node = this.control(event.target);
      if (node === this.tip || this.hasSelection()) return;
      if (node?.matches(':is([data-annotation-tooltip],[data-tooltip-on-click]):not([data-tooltip-hover-only])')) {
        this.focused = node; this.schedule(node,0);
      } else this.dismiss();
    };
    key = event => {
      if (event.key === 'Escape') this.dismiss();
      if (event.key !== shortcutModifier || event.altKey || event.shiftKey || (applePlatform ? event.ctrlKey : event.metaKey)) {
        this.hideHints(); return;
      }
      if (event.repeat || this.holdTimer !== undefined || !this.hints.hidden) return;
      this.holdTimer = setTimeout(() => {
        this.holdTimer = undefined;
        if (this.isSelecting()) return;
        this.showHints();
      },500);
    };
    scroll = event => {
      const target = this.visible || this.focused;
      if (target && event.target.contains(target)) this.dismiss();
      this.queueHints();
    };
    schedule(node,delay) {
      if (!this.hints.hidden) return;
      this.hide(); this.timer = setTimeout(() => {
        this.visible = node;
        if (node.tooltipRefreshMs) {
          // Keep unrelated layout and mutation callbacks from refreshing live readings.
          this.timedDetail = node.tooltipDetail();
          this.detailTimer = window.setInterval(() => {
            const detail = node.tooltipDetail();
            if (detail === this.timedDetail) return;
            this.timedDetail = detail;
            this.render();
          },node.tooltipRefreshMs);
        }
        this.render();
        if (this.visible) {
          this.size.observe(node);
          this.startAutoHide();
        }
      },delay);
    }
    startAutoHide() {
      clearTimeout(this.autoHide);
      this.autoHide = setTimeout(this.dismiss,5000);
    }
    render = () => {
      const node = this.visible;
      if (!node) return;
      if (!this.host.contains(node) || !node.matches(tooltipControls) || !node.getClientRects().length) { this.dismiss(); return; }
      const label = (node.dataset.tooltip || node.getAttribute('aria-label') || node.textContent).trim();
      if (!label) { this.dismiss(); return; }
      const shortcut = node.dataset.tooltipShortcut || tooltipShortcut(node.getAttribute('aria-keyshortcuts'));
      const detail = this.timedDetail ?? (node.tooltipDetail?.() || node.dataset.tooltipDetail || ''), detailShortcut = detail ? tooltipShortcut(node.dataset.tooltipDetailShortcut) : '';
      const note = node.tooltipNote?.() || '';
      const overflow = node.dataset.tooltipOverflow;
      if (!shortcut && !detail && !note && overflow !== undefined) {
        const targets = overflow ? [...node.querySelectorAll(overflow)] : [node];
        if (!targets.some(target => target.scrollWidth > target.clientWidth || target.scrollHeight > target.clientHeight)) {
          this.dismiss(); return;
        }
      }
      if (this.label.textContent !== label) this.label.textContent = label;
      if (this.detail.textContent !== detail) this.detail.textContent = detail;
      if (this.note.textContent !== note) this.note.textContent = note;
      this.tip.toggleAttribute('data-annotation',node.hasAttribute('data-annotation-tooltip'));
      this.tip.toggleAttribute('data-commit',node.hasAttribute('data-commit-tooltip'));
      const directory = node.matches('.session-turn-choice') && node.closest('.session-turn-directory');
      this.tip.toggleAttribute('data-turn-answer',Boolean(directory));
      this.tip.toggleAttribute('data-restart-prompt',node.hasAttribute('data-restart-prompt-tooltip'));
      this.tip.toggleAttribute('data-connection',node.hasAttribute('data-connection-tooltip'));
      this.detail.toggleAttribute('hidden',!detail);
      this.note.toggleAttribute('hidden',!note);
      if (this.shortcut.textContent !== shortcut) this.shortcut.textContent = shortcut;
      this.shortcut.toggleAttribute('hidden',!shortcut);
      if (this.detailShortcut.textContent !== detailShortcut) this.detailShortcut.textContent = detailShortcut;
      this.detailShortcut.toggleAttribute('hidden',!detailShortcut);
      this.tip.toggleAttribute('data-detail-shortcut',Boolean(detailShortcut));
      if (this.tip.hidden) {
        const dialog = this.topLayer && node.closest('dialog[open]');
        if (dialog) dialog.append(this.tip);
        this.tip.hidden = false;
        if (this.topLayer) this.tip.showPopover();
      }
      if (shortcut || detail || note || node.dataset.tooltip && label !== node.getAttribute('aria-label') && label !== node.textContent.trim()) {
        const ids = (node.getAttribute('aria-describedby') || '').split(/\s+/u).filter(Boolean);
        if (!ids.includes(this.tip.id)) node.setAttribute('aria-describedby',[...ids,this.tip.id].join(' '));
      }
      const anchor = node.getBoundingClientRect();
      const options = (directory || node.closest('.git-diff-range'))?.getBoundingClientRect();
      const rightSpace = options && window.innerWidth-options.right;
      if (directory) {
        const space = Math.floor(Math.max(options.left,rightSpace))-15;
        this.tip.style.setProperty('--turn-answer-width',(space >= 180 ? Math.min(320,space) : 320)+'px');
      }
      const bubble = this.tip.getBoundingClientRect();
      const right = directory && rightSpace >= options.left && rightSpace >= bubble.width+15;
      const beside = right || options && options.left >= bubble.width+15;
      const left = right ? options.right+7 : beside ? options.left-bubble.width-7
        : Math.max(8,Math.min(window.innerWidth-bubble.width-8,anchor.left+(anchor.width-bubble.width)/2));
      const bounds = directory && options.top < bubble.height+15 && window.innerHeight-options.bottom < bubble.height+15
        ? anchor : options || anchor;
      const above = bounds.top-bubble.height-7, below = bounds.bottom+7;
      const preferredTop = beside ? anchor.top : options && below+bubble.height <= window.innerHeight-8 ? below : above >= 8 ? above : anchor.bottom+7;
      const top = Math.max(8,Math.min(window.innerHeight-bubble.height-8,preferredTop));
      this.tip.toggleAttribute('data-beside',Boolean(beside));
      this.tip.toggleAttribute('data-beside-right',Boolean(right));
      this.tip.toggleAttribute('data-above',!beside && top+bubble.height <= anchor.top);
      if (this.tip.style.left !== left+'px') this.tip.style.left = left+'px';
      if (this.tip.style.top !== top+'px') this.tip.style.top = top+'px';
    };
    dismiss = () => { this.focused = undefined; this.hide(); };
    hide() {
      this.pauseAutoHide();
      if (this.detailTimer !== undefined) {
        window.clearInterval(this.detailTimer);
        this.detailTimer = this.timedDetail = undefined;
      }
      this.selectionGesture = undefined; this.textSelected = false;
      const node = this.visible;
      if (!node) return;
      if (this.topLayer && this.tip.matches(':popover-open')) this.tip.hidePopover();
      this.visible = undefined; this.size.disconnect(); this.tip.hidden = true;
      if (this.tip.parentElement !== this.host) this.host.append(this.tip);
      const ids = (node.getAttribute('aria-describedby') || '').split(/\s+/u).filter(id => id && id !== this.tip.id);
      if (ids.length) node.setAttribute('aria-describedby',ids.join(' '));
      else node.removeAttribute('aria-describedby');
    }
    showHints() {
      this.dismiss();
      this.hints.hidden = false;
      if (this.topLayer && !this.hints.matches(':popover-open')) this.hints.showPopover();
      this.renderHints();
    }
    hideHints() {
      clearTimeout(this.holdTimer); this.holdTimer = undefined;
      if (this.hints.hidden) return;
      if (this.hintFrame !== undefined) window.cancelAnimationFrame(this.hintFrame);
      this.hintFrame = undefined;
      if (this.topLayer && this.hints.matches(':popover-open')) this.hints.hidePopover();
      this.hints.hidden = true; this.hints.replaceChildren();
    }
    queueHints() {
      if (this.hints.hidden || this.hintFrame !== undefined) return;
      this.hintFrame = window.requestAnimationFrame(() => {
        this.hintFrame = undefined; this.renderHints();
      });
    }
    renderHints() {
      const dialogs = window.CSS?.supports('selector(:modal)') ? [...this.host.querySelectorAll('dialog:modal')] : [];
      const dialog = dialogs.findLast(node => node.contains(document.activeElement)) ?? dialogs.at(-1);
      const width = window.innerWidth, height = window.innerHeight, placed = [];
      const shortcuts = [];
      for (const node of (dialog || this.host).querySelectorAll(buttonShortcuts)) {
        if (!node.matches(tooltipControls)) continue;
        const keys = [node.dataset.tooltipShortcut || tooltipShortcut(node.getAttribute('aria-keyshortcuts')),
          tooltipShortcut(node.dataset.tooltipDetailShortcut)].filter(Boolean);
        if (!keys.length || !node.getClientRects().length) continue;
        const rect = node.getBoundingClientRect(), x = rect.left+rect.width/2, y = rect.top+rect.height/2;
        if (x < 0 || y < 0 || x >= width || y >= height) continue;
        if (document.elementFromPoint && !node.contains(document.elementFromPoint(x,y))) continue;
        const hint = element('span',undefined,'workspace-shortcut-hint');
        hint.append(...keys.map(key => element('kbd',key)));
        shortcuts.push({hint,rect,x});
      }
      this.hints.replaceChildren(...shortcuts.map(({hint})=>hint));
      const measured = shortcuts.map(({hint,rect,x})=>({hint,rect,x,width:hint.offsetWidth,height:hint.offsetHeight}));
      for (const {hint,rect,x,width:hintWidth,height:hintHeight} of measured) {
        const left = Math.max(4,Math.min(width-hintWidth-4,x-hintWidth/2));
        const above = rect.top-hintHeight-4, below = rect.bottom+4;
        const fits = y => y >= 4 && y+hintHeight <= height-4 && !placed.some(box =>
          left < box.right && left+hintWidth > box.left && y < box.bottom && y+hintHeight > box.top);
        const top = fits(above) ? above : fits(below) ? below : Math.max(4,Math.min(height-hintHeight-4,below));
        hint.style.left = `${left}px`; hint.style.top = `${top}px`;
        placed.push({left,top,right:left+hintWidth,bottom:top+hintHeight});
      }
    }
    disconnect() { this.dismiss(); this.hideHints(); this.changes.disconnect(); this.events.abort(); this.tip.remove(); this.hints.remove(); }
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
  const commandPaletteFileLimit = 40;
  const recentCommandLimit = 5, recentCommandKey = 'agentbot-workspace-recent-commands';
  const commandPrefix = /^[>＞]/u;
  const taskSearchPrefix = /^[@＠]/u;
  const paletteHint = '搜索文件 · @ 任务与对话 · > 命令';
  const paletteShortcuts = {files:'P',commands:'Shift+P'};
  const normalizeCommandText = text => text.normalize('NFKC').trim().toLowerCase();
  class WorkspaceCommandPalette {
    constructor(app) {
      this.app = app;
      this.chinese = /^zh(?:[-_]|$)/iu.test(navigator.language || document.documentElement.lang);
      this.applePlatform = applePlatform;
      this.recentCommandIds = [];
      const dialog = this.dialog = element('dialog',undefined,'workspace-command-palette');
      const close = this.closeButton = iconControl('button','close','关闭命令面板','command-palette-close');
      close.setAttribute('aria-keyshortcuts','Escape'); close.onclick = () => this.close();
      const search = element('div',undefined,'command-palette-search');
      const input = this.input = element('input');
      input.placeholder = paletteHint; input.maxLength = 160; input.autocomplete = 'off'; input.spellcheck = false;
      input.setAttribute('autofocus','');
      input.setAttribute('role','combobox'); input.setAttribute('aria-label','搜索文件'); input.setAttribute('aria-autocomplete','list');
      const body = this.body = element('div',undefined,'command-palette-body');
      const results = this.results = element('div',undefined,'command-palette-results'); results.setAttribute('role','listbox');
      const notice = this.notice = element('div',undefined,'command-palette-notice'); notice.setAttribute('role','status');
      dialog.id = 'command-palette-'+instanceId(); results.id = dialog.id+'-results';
      const shortcuts = Object.values(paletteShortcuts).flatMap(keys => ['Control+'+keys,'Meta+'+keys]);
      dialog.setAttribute('aria-keyshortcuts',shortcuts.join(' ')); input.setAttribute('aria-controls',results.id);
      this.taskFilters = taskSearchFilters(() => {
        this.app.sessions?.updateTaskSearchFilters(this.taskFilters.params());
        this.updateQuery();
        input.focus({preventScroll:true});
      });
      search.append(input,close);
      body.append(results,notice); dialog.append(search,body);
      dialog.addEventListener('cancel',event => { event.preventDefault(); this.close(); });
      dialog.onpointerdown = event => { this.onBackdrop = event.target === dialog; };
      dialog.onclick = event => { if (this.onBackdrop && event.target === dialog) this.close(); };
      window.visualViewport?.addEventListener('resize',this.updateViewport);
      input.oninput = event => { if (!event.isComposing) this.updateQuery(); };
      input.oncompositionstart = () => { clearTimeout(this.timer); this.search?.abort(); };
      input.oncompositionend = () => this.updateQuery();
      input.onkeydown = this.onInputKey;
      app.append(dialog);
      window.addEventListener('keydown',this.onShortcut,true);
    }
    onShortcut = event => {
      if (event.isComposing || event.keyCode === 229) return;
      if (this.dialog.open && event.key === 'Escape') {
        const modal = event.target?.closest?.('dialog[open]');
        if (modal && modal !== this.dialog) return;
        event.preventDefault(); event.stopPropagation();
        this.close();
        return;
      }
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key?.toLowerCase() !== 'p') return;
      event.preventDefault(); event.stopPropagation();
      if (!event.repeat) this.open(event.shiftKey ? 'commands' : 'overview');
    };
    open(mode = 'files') {
      const opening = !this.dialog.open, commands = commandPrefix.test(this.input.value.trimStart());
      const reset = opening || (mode === 'commands' ? !commands : commands || this.mode !== mode);
      if (reset) {
        this.mode = mode === 'overview' ? 'overview' : 'files';
        this.input.value = mode === 'commands' ? '>' : ''; this.onBackdrop = false;
      }
      if (opening) {
        const focused = document.activeElement;
        this.focusWithoutRing = focused?.matches(':not(:focus-visible),[data-palette-hide-focus-ring]') ? focused : undefined;
        this.dialog.showModal();
        this.updateViewport();
      }
      if (reset) this.updateQuery();
      this.input.focus({preventScroll:true});
      if (reset && mode === 'commands') this.input.setSelectionRange?.(1,1);
    }
    close() {
      clearTimeout(this.timer); this.search?.abort(); this.search = undefined;
      if (!this.dialog.open) return;
      const focused = this.focusWithoutRing;
      this.focusWithoutRing = undefined;
      this.dialog.close();
      if (!focused || focused !== document.activeElement || !focused.matches(':focus-visible')) return;
      focused.setAttribute('data-palette-hide-focus-ring','');
      const controller = new AbortController();
      const clear = () => { focused.removeAttribute('data-palette-hide-focus-ring'); controller.abort(); };
      focused.addEventListener('blur',clear,{signal:controller.signal});
      focused.addEventListener('keydown',event => {
        if (!event.ctrlKey && !event.metaKey && !event.altKey && event.key !== 'Shift') clear();
      },{signal:controller.signal});
    }
    disconnect() {
      window.removeEventListener('keydown',this.onShortcut,true);
      window.visualViewport?.removeEventListener('resize',this.updateViewport);
      this.close();
    }
    updateViewport = () => {
      if (this.dialog.open && window.visualViewport) this.dialog.style.setProperty('--palette-viewport',`${window.visualViewport.height}px`);
    };
    commands() {
      const {filesPanel:files,sessions,themeToggle} = this.app;
      const commands = [{id:'find-file',zh:'查找文件',en:'Go to File',common:true,shortcut:paletteShortcuts.files,run:() => this.open()}];
      const add = (id,zh,en,action,common = false) => commands.push({id,zh,en,run:() => { this.close(); action(); },common});
      add('new-tab','新建标签','New Tab',() => this.showFiles(panel => panel.openNew()),true);
      if (files.directoryPanel && !files.directoryPending) add('open-folder','打开目录','Open Folder',() => this.showFiles(panel => {
        panel.showList(); panel.showDirectoryChooser(true,true);
      },true),true);
      if (files.treeApi && !files.choosingDirectory) {
        const showList = mode => this.showFiles(panel => { panel.selectList(mode); panel.showList(); },true);
        add('files','查看项目文件','Show File Explorer',() => showList('files'));
        add('git-changes','查看未提交改动','View Git Changes',() => showList('changes'),true);
        add('refresh-files','刷新文件','Refresh Files',() => files.refreshFiles());
      }
      if (!files.locateButton.disabled) add('reveal-file','定位当前文件','Reveal Active File in Explorer',
        () => this.showFiles(panel => { void panel.revealCurrentFile(); },true));
      if (sessions?.csrf) add('new-task','新建任务','New Task',() => sessions.openNewTask(),true);
      if (sessions?.pet?.life) add('pet-settings','kaka 设置','Pet settings',()=>sessions.pet.life.panel.open());
      if (sessions?.pet) add('workspace-pet',sessions.pet.hidden ? '显示 AgentBot 宠物' : 'AgentBot 宠物设置',
        sessions.pet.hidden ? 'Show AgentBot Pet' : 'AgentBot Pet Settings',() => sessions.pet.settings());
      if (sessions) {
        add('tasks','打开任务列表','Show Tasks',() => this.app.navigate(() => {
          this.app.selectPane('tasks');
          if (this.app.layout.sidebarCollapsed) { this.app.layout.sidebarCollapsed = false; this.app.applyLayout(); }
        }));
        add('chat','打开聊天','Show Chat',() => this.app.navigate(() => this.app.selectPane('chat')));
      }
      const dark = document.documentElement.dataset.workspaceTheme === 'dark';
      add('color-theme',themeToggle.getAttribute('aria-label'),dark ? 'Switch to Light Theme' : 'Switch to Dark Theme',() => themeToggle.click(),true);
      return commands;
    }
    readRecentCommands() {
      const saved = stored(recentCommandKey);
      return Array.isArray(saved) ? saved.filter(id => typeof id === 'string').slice(0,recentCommandLimit) : this.recentCommandIds;
    }
    searchCommands(query) {
      const commands = this.commands(), byId = new Map(commands.map(command => [command.id,command]));
      const recent = [...new Set(this.readRecentCommands())].map(id => byId.get(id)).filter(Boolean);
      const words = normalizeCommandText(query).split(/\s+/u);
      const matches = command => {
        const text = normalizeCommandText(command.en+' '+(this.chinese ? command.zh : ''));
        return words.every(word => text.includes(word));
      };
      const all = commands.filter(matches);
      const primary = query ? [...new Set([...recent,...commands.filter(command => command.common)])].filter(matches) : recent;
      const primaryLabel = query ? (this.chinese ? '常用命令' : 'Common Commands') : (this.chinese ? '最近使用' : 'Recently Used');
      const allLabel = query ? (this.chinese ? '全局命令' : 'Global Commands') : (this.chinese ? '所有命令' : 'All Commands');
      this.render([
        {items:primary,label:primaryLabel,className:'command-palette-primary'},
        {items:all,label:allLabel,className:'command-palette-all'},
      ],all.length ? '' : (this.chinese ? '没有匹配的命令' : 'No matching commands'),true);
    }
    describeMode(commands,tasks) {
      const {time,scopes} = this.taskFilters;
      if (tasks && !time.parentNode) {
        this.taskFilters.restore(this.app.sessions?.taskFilters?.params());
        this.closeButton.before(time,scopes);
      }
      if (!tasks && time.parentNode) { time.remove(); scopes.remove(); }
      const overview = this.mode === 'overview';
      const dialogLabel = tasks ? '搜索任务与对话' : overview ? '命令面板' : '打开文件';
      this.dialog.setAttribute('aria-label',commands ? (this.chinese ? '搜索命令' : 'Search Commands') : dialogLabel);
      this.results.setAttribute('aria-label',commands ? (this.chinese ? '命令列表' : 'Commands') : tasks ? '匹配任务与对话' : (overview ? '常用命令与文件' : '匹配文件'));
      const searchLabel = commands ? (this.chinese ? '搜索命令' : 'Search commands') : tasks ? dialogLabel : '搜索文件';
      this.input.setAttribute('aria-label',searchLabel);
      this.input.placeholder = commands || tasks ? searchLabel : paletteHint;
      const closeLabel = commands && !this.chinese ? 'Close command palette' : '关闭命令面板';
      this.closeButton.dataset.tooltip = closeLabel; this.closeButton.setAttribute('aria-label',closeLabel);
      this.dialog.lang = commands && !this.chinese ? 'en' : document.documentElement.lang;
    }
    updateQuery() {
      clearTimeout(this.timer); this.search?.abort();
      this.keyboardSelection = false;
      const input = this.input.value.trim(), commands = commandPrefix.test(input);
      const tasks = taskSearchPrefix.test(input);
      this.describeMode(commands,tasks);
      if (commands) { this.searchCommands(input.slice(1).trim()); return; }
      if (tasks) {
        const sessions = this.app.sessions, q = input.slice(1).trim();
        if (!sessions?.csrf) { this.render([],'请先连接工作台。'); return; }
        const search = this.search = new AbortController();
        const keyword = q.toLowerCase();
        const scope = JSON.stringify(this.taskFilters.params());
        const cached = scope === this.lastTaskScope ? this.items || [] : [];
        this.lastTaskScope = scope;
        this.renderMatches(cached.filter(({task,preview}) => task && [task.title,task.project.name,preview]
          .some(text => text?.toLowerCase().includes(keyword))),'正在搜索…');
        this.timer = setTimeout(() => this.searchTasks(sessions,q,search.signal),q ? 160 : 0);
        return;
      }
      const files = this.app.filesPanel, query = input.replaceAll('\\','/');
      if (!query) {
        const recent = files.readRecentFiles();
        if (this.mode === 'overview') {
          const common = this.commands().filter(command => command.common);
          common.splice(1,0,{zh:'显示并运行命令',shortcut:paletteShortcuts.commands,run:() => this.open('commands')});
          if (this.app.sessions?.csrf) common.splice(1,0,{zh:'搜索任务、项目、提问或回答',prefix:'@',run:() => {
            this.input.value = '@'; this.updateQuery(); this.input.focus({preventScroll:true});
          }});
          this.render([{items:common,label:'常用命令',className:'command-palette-commands'},
            {items:recent,label:'最近打开的文件',className:'command-palette-recent'}],recent.length ? '' : '没有最近打开的文件');
        } else this.renderFiles(recent,recent.length ? '' : '没有最近打开的文件');
        return;
      }
      const sources = [...new Set([files.explorerDirectory || undefined,undefined,...(files.directoryPanel?.tabs || []).map(tab => tab.id)])]
        .filter(source => files.previewApi(source));
      if (!sources.length) { this.renderFiles([],'请先打开一个项目或目录。'); return; }
      const keyword = query.toLowerCase();
      this.renderMatches((this.items || []).filter(item => item.path?.toLowerCase().includes(keyword)),'正在搜索…');
      const search = this.search = new AbortController();
      this.timer = setTimeout(() => this.searchFiles(files,sources,query,search),160);
    }
    async searchTasks(sessions,q,signal,previous = []) {
      const show = (result,pending) => {
        if (signal.aborted || this.app.sessions !== sessions || !sessions.csrf) return;
        const items = previous.concat(result.items.map(task => ({task,preview:sessions.matchPreview(task.match),run:() => {
          this.close(); void sessions.chooseResult(task);
        }})));
        const status = sessions.searchStatus(result);
        if (!pending && result.more) {
          const page = items.slice();
          items.push({zh:'更多匹配',run:() => this.searchTasks(sessions,q,signal,page)});
        }
        this.renderMatches(items,status || (pending ? '正在搜索…' : !items.length ? '没有匹配的任务或对话' : ''));
        if (!pending && (result.indexing || result.syncing)) {
          clearTimeout(this.timer);
          this.timer = setTimeout(() => this.searchTasks(sessions,q,signal),1500);
        }
      };
      try {
        const params = {view:'search',q,...this.taskFilters.params(),offset:previous.length || undefined};
        const result = await sessions.fetch('/tasks',{params,signal,onResults:q && !previous.length ? data => show(data,true) : undefined});
        show(result,false);
      } catch {
        if (!signal.aborted && this.app.sessions === sessions) this.render([],'暂时无法搜索任务，请稍后重试。');
      }
    }
    async searchFiles(files,sources,query,search) {
      const pages = [];
      let failed = 0, truncated = false, remaining = sources.length;
      const normalized = query.toLowerCase();
      const rank = item => {
        const path = item.path.toLowerCase(), name = path.split('/').at(-1);
        return name === normalized || path === normalized ? 0 : name.startsWith(normalized) ? 1 : name.includes(normalized) ? 2 : 3;
      };
      for (let start = 0; start < sources.length && !search.signal.aborted; start += 3) {
        await Promise.all(sources.slice(start,start+3).map(async (source,index) => {
          try {
            const result = await files.request('address',{query},undefined,undefined,undefined,files.previewApi(source),search.signal);
            pages[start+index] = result.entries.map(entry => ({path:entry.path,source,kind:'file'}));
            truncated ||= result.truncated;
          } catch { failed++; }
          if (search.signal.aborted || this.app.filesPanel !== files) return;
          remaining--;
          const items = pages.flat().sort((a,b) => rank(a)-rank(b));
          const incomplete = truncated || failed || items.length > commandPaletteFileLimit;
          if (remaining) this.renderMatches(items.slice(0,commandPaletteFileLimit),'正在搜索…');
          else if (failed === sources.length) this.renderFiles([],'暂时无法搜索文件，请修改查询后重试。');
          else if (!items.length) this.renderFiles([],incomplete ? '没有匹配的文件，请输入更具体的路径。' : '没有匹配的文件');
          else this.renderMatches(items.slice(0,commandPaletteFileLimit),incomplete ? '结果可能不完整，请输入更具体的文件名或路径。' : '');
        }));
      }
    }
    renderMatches(items,status) {
      const previous = this.items?.[this.index], scroll = this.body.scrollTop;
      this.render([{items}],status);
      if (!previous) return;
      const index = items.findIndex(item => previous.task ? item.task?.id === previous.task.id &&
        item.task.match?.turn === previous.task.match?.turn && item.task.match?.row === previous.task.match?.row
        : previous.path === item.path && previous.source === item.source);
      this.body.scrollTop = scroll;
      if (index >= 0 && this.keyboardSelection) this.select(index,true);
    }
    renderFiles(items,status) { this.render([{items}],status); }
    render(sections,status,localizeCommands = false) {
      this.items = sections.flatMap(section => section.items);
      this.options = []; this.results.replaceChildren(); this.body.scrollTop = 0;
      const hasItems = this.items.length > 0;
      this.results.hidden = !hasItems;
      this.notice.hidden = !status;
      this.notice.textContent = status;
      this.input.setAttribute('aria-expanded',String(hasItems));
      for (const {items,label,className} of sections) {
        if (!items.length) continue;
        let group = this.results;
        if (label) {
          group = element('div',undefined,className); this.results.append(group);
          group.setAttribute('role','group'); group.setAttribute('aria-label',label);
        }
        for (const item of items) {
          const option = this.renderOption(item,this.options.length,localizeCommands);
          this.options.push(option); group.append(option);
        }
      }
      this.select(hasItems ? 0 : -1);
    }
    renderOption(item,index,localized) {
      const option = element('button',undefined,'command-palette-option');
      option.type = 'button'; option.tabIndex = -1; option.setAttribute('role','option'); option.id = this.results.id+'-'+index;
      if (item.task) {
        const task = item.task, label = element('span',undefined,'command-palette-task');
        const heading = element('span',undefined,'command-palette-label');
        heading.append(element('span',task.title || '未命名任务','command-palette-name'),
          element('span',task.project.name,'command-palette-path'));
        label.append(heading);
        if (item.preview) label.append(element('span',item.preview,'command-palette-path'));
        option.append(icon(item.preview ? 'chat' : 'tasks'),label);
      } else if (item.run) {
        const label = element('span',undefined,'command-palette-command-label');
        const name = localized && !this.chinese ? item.en : item.zh;
        label.append(element('span',name,'command-palette-command-name'));
        if (localized && this.chinese) {
          const translation = element('span',item.en,'command-palette-translation'); translation.lang = 'en';
          label.append(translation);
        }
        option.append(label);
        if (item.prefix) option.append(element('kbd',item.prefix,'command-palette-shortcut'));
        if (item.shortcut) {
          const keys = this.applePlatform ? ('⌘'+item.shortcut).replace('⌘Shift+','⇧⌘') : 'Ctrl+'+item.shortcut;
          const badge = element('kbd',keys,'command-palette-shortcut'); badge.setAttribute('aria-hidden','true');
          option.setAttribute('aria-keyshortcuts',(this.applePlatform ? 'Meta+' : 'Control+')+item.shortcut);
          option.append(badge);
        }
      } else {
        const files = this.app.filesPanel;
        const parts = item.path.split('/'), name = parts.pop();
        const root = files.previewRoot(item.source), scope = files.directoryPanel?.tabs.length || item.source
          ? root?.split(/[\\/]/u).filter(Boolean).at(-1) : undefined;
        const path = [scope,...parts].filter(Boolean).join('/');
        option.dataset.tooltip = root ? root+' · '+item.path : item.path;
        const label = element('span',undefined,'command-palette-label');
        label.append(element('span',name,'command-palette-name'));
        if (path) label.append(element('span',path,'command-palette-path'));
        option.append(fileIcon(item.path),label);
        if (item.kind === 'diff') option.append(element('span','改动','command-palette-kind'));
      }
      option.onpointerdown = event => { if (event.button === 0 && event.pointerType !== 'touch') event.preventDefault(); };
      option.onpointerenter = event => { if (event.pointerType !== 'touch') this.select(index); };
      option.onclick = () => this.accept(index);
      return option;
    }
    select(index,scroll = false) {
      this.index = index;
      for (const [position,option] of this.options.entries()) option.setAttribute('aria-selected',String(position === index));
      const option = this.options[index];
      if (option) {
        this.input.setAttribute('aria-activedescendant',option.id);
        if (scroll) option.scrollIntoView({block:'nearest'});
      } else this.input.removeAttribute('aria-activedescendant');
    }
    onInputKey = event => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Enter') { event.preventDefault(); this.accept(this.index); }
      else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && this.items.length) {
        event.preventDefault();
        this.keyboardSelection = true;
        const direction = event.key === 'ArrowDown' ? 1 : -1;
        this.select((this.index+direction+this.items.length)%this.items.length,true);
      }
    };
    accept(index) {
      const item = this.items[index];
      if (!item) return;
      if (item.run) {
        if (item.id) {
          this.recentCommandIds = [...new Set([item.id,...this.readRecentCommands()])].slice(0,recentCommandLimit);
          put(recentCommandKey,this.recentCommandIds);
        }
        item.run(); return;
      }
      this.close();
      this.showFiles(files => files.openFile(item.path,item.kind,item.original,undefined,undefined,item.source));
      this.app.filesPanel.content.focus({preventScroll:true});
    }
    showFiles(action, showExplorer = false) {
      this.app.navigate(() => {
        this.app.selectPane('files');
        const layout = this.app.layout;
        if (showExplorer && layout.explorerCollapsed) {
          layout.explorerCollapsed = false;
          this.app.applyLayout();
        }
        action(this.app.filesPanel);
      });
    }
  }
  const fileFindHistoryKey = 'agentbot-workspace-file-find-history';
  const fileFindQueryLimit = 1024, fileFindHistoryLimit = 50;
  const validFileFindQuery = value => typeof value === 'string' && value.length > 0
    && value.length <= fileFindQueryLimit && !/[\r\n\x00]/u.test(value);
  const readFileFindHistory = () => {
    const saved = stored(fileFindHistoryKey);
    return Array.isArray(saved) ? saved.slice(0,fileFindHistoryLimit).filter(validFileFindQuery) : [];
  };
  class WorkspaceFindBar {
    constructor(subject,regex) {
      const form = this.form = element('form',undefined,'workspace-file-find');
      form.hidden = true; form.setAttribute('role','search'); form.setAttribute('aria-label','查找'+subject+'内容');
      const field = element('div',undefined,'workspace-file-find-field');
      const input = this.input = element('input'); input.type = 'text'; input.maxLength = fileFindQueryLimit;
      input.placeholder = '在'+subject+'中查找'; input.setAttribute('aria-label',input.placeholder);
      input.setAttribute('aria-keyshortcuts',applePlatform?'Meta+F':'Control+F');
      this.options = {};
      const modes = element('div',undefined,'workspace-file-find-modes');
      modes.setAttribute('role','group'); modes.setAttribute('aria-label','查找选项');
      for (const [option,label,tooltip] of [['matchCase','Aa','区分大小写'],['wholeWord','ab','全词匹配'],['regex','.*','使用正则表达式']]) {
        if (option === 'regex' && !regex) continue;
        const button = element('button',label,'workspace-file-find-mode');
        button.type = 'button'; button.setAttribute('aria-label',tooltip); button.dataset.tooltip = tooltip;
        button.setAttribute('aria-pressed','false');
        button.onclick = () => {
          const pressed = this.options[option] = !this.options[option];
          button.setAttribute('aria-pressed',String(pressed));
          this.query(false);
          this.input.focus({preventScroll:true});
        };
        modes.append(button);
      }
      field.append(input,modes);
      const counter = this.counter = element('output',undefined,'workspace-file-find-count');
      counter.setAttribute('role','status'); counter.setAttribute('aria-atomic','true');
      this.previous = iconControl('button','chevronUp','上一项匹配');
      this.next = iconControl('button','chevronDown','下一项匹配');
      const close = iconControl('button','close','关闭'+subject+'查找');
      this.previous.onclick = () => this.step(-1);
      this.next.onclick = () => this.step(1);
      close.onclick = () => this.close(true);
      form.append(field,counter,this.previous,this.next,close);
      form.onsubmit = event => event.preventDefault();
    }
  }
  class WorkspaceChatFind extends WorkspaceFindBar {
    constructor(navigation,reading) {
      super('当前任务',false);
      this.navigation = navigation;
      this.session = navigation.session;
      this.form.classList.add('session-chat-find');
      this.input.maxLength = 256;
      this.input.oncompositionstart = () => this.cancel();
      this.input.oninput = event => { if (!event.isComposing) this.query(); };
      this.input.oncompositionend = () => this.query();
      reading.append(this.form);
      window.addEventListener('keydown',this.handleKey);
    }
    dispose() {
      this.close();
      window.removeEventListener('keydown',this.handleKey);
    }
    handleKey = event => {
      const s = this.session, target = event.target;
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || !target?.nodeType) return;
      // Clicking the scrollable transcript releases focus to body after text selection.
      const selection = window.getSelection?.();
      const unfocused = target === document.body || target === document.documentElement;
      if (!s.chat.contains(target) && !(unfocused && (s.chat.matches(':hover') ||
        s.body.contains(selection?.anchorNode) || window.innerWidth <= 950 && s.app.dataset.pane === 'chat'))) return;
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key?.toLowerCase() === 'f') {
        if (!s.task || s.newDraft || s.selecting || s.app.querySelector('dialog[open]')) return;
        event.preventDefault();
        if (event.repeat) return;
        if (this.form.hidden) this.returnFocus = target;
        this.navigation.close();
        this.form.hidden = false;
        const selected = selection && !selection.isCollapsed && s.body.contains(selection.anchorNode)
          && s.body.contains(selection.focusNode) ? selection.toString().trim() : '';
        if (selected && selected.length <= this.input.maxLength && !/[\r\n]/u.test(selected)) this.input.value = selected;
        this.input.focus({preventScroll:true}); this.input.select?.();
        this.query();
      } else if (!this.form.hidden && event.key === 'Escape') {
        event.preventDefault(); this.close(true);
      } else if (target === this.input && event.key === 'Enter') {
        event.preventDefault();
        if (this.failed) this.query(); else this.step(event.shiftKey ? -1 : 1);
      }
    };
    clearHighlight() {
      window.CSS?.highlights?.delete('workspace-chat-find');
      window.CSS?.highlights?.delete('workspace-chat-others');
      this.fallback?.classList.remove('session-chat-find-target');
      this.fallback = undefined;
    }
    cancel() {
      clearTimeout(this.timer);
      this.request?.abort(); this.jump?.abort();
      this.clearHighlight();
      this.matches = []; this.total = this.cursor = 0;
      this.failed = this.loading = false;
    }
    close(focus = false) {
      if (this.form.hidden) return;
      this.cancel();
      this.form.hidden = true; this.input.value = '';
      this.form.removeAttribute('data-bottom');
      if (focus && this.returnFocus?.isConnected) this.returnFocus.focus?.({preventScroll:true});
      this.returnFocus = undefined;
    }
    update() {
      this.previous.disabled = this.next.disabled = this.total < 2;
      this.counter.textContent = this.failed ? '查找失败' : this.total
        ? (this.total-this.cursor)+' / '+this.total+(this.loading ? '+' : '')
        : this.loading ? '查找中…' : this.input.value ? '无匹配' : '0 / 0';
      this.counter.dataset.tooltip = this.failed || this.counter.textContent;
      this.form.toggleAttribute('data-error',Boolean(this.failed));
    }
    query() {
      this.cancel();
      const find = this.input.value;
      this.loading = Boolean(find);
      this.update();
      if (!find) return;
      const params = {task:this.session.task.id,find,matchCase:this.options.matchCase ? 1 : undefined,
        wholeWord:this.options.wholeWord ? 1 : undefined};
      this.pattern = workspaceFindPattern(find,this.options);
      this.request = new AbortController();
      this.timer = setTimeout(() => this.search(params,this.request.signal),160);
    }
    async search(params,signal) {
      const seen = new Set();
      try {
        do {
          const {matches,before} = await this.session.fetch('/task-prompts',{params,signal});
          if (signal.aborted) return;
          if (before && seen.has(before)) throw new Error('对话已更新，请重试');
          seen.add(before); params.before = before;
          const first = !this.total && matches.length;
          // Pages arrive newest first. Keep the selected occurrence fixed as older pages arrive.
          for (const match of matches) {
            this.total += match.count;
            this.matches.push({...match,end:this.total});
          }
          this.loading = Boolean(before);
          if (first) { this.cursor = matches[0].count-1; void this.reveal(); }
          this.update();
        } while (params.before && !signal.aborted);
      } catch (error) {
        if (signal.aborted) return;
        this.failed = error.message; this.loading = false; this.update();
      }
    }
    step(delta) {
      if (!this.total) return;
      this.cursor = (this.cursor-delta+this.total)%this.total;
      this.update(); void this.reveal();
    }
    async reveal() {
      this.jump?.abort(); this.clearHighlight();
      const {signal} = this.jump = new AbortController();
      const s = this.session, nav = this.navigation;
      const {turn,row,end} = this.matches.find(item => this.cursor < item.end);
      const origin = nav.origin || s.position(true) || {bottom:true};
      const offset = -Math.round(s.body.clientHeight*.3);
      const position = {turn,offset,target:{row,offset}};
      const arrived = await nav.go(position,signal);
      if (signal.aborted) return;
      nav.origin = origin; nav.back.hidden = false;
      const node = s.turnNodes.get(turn)?.rows.get(row)?.node;
      const root = node?.querySelector(row === 'answer' ? '.markdown-body' : '.session-message-text');
      if (!arrived || !root) {
        this.failed = '无法定位消息，按回车重新查找'; this.update(); return;
      }
      let active, index = 0;
      const others = [];
      for (const match of root.textContent.matchAll(this.pattern)) {
        const current = index++ === end-this.cursor-1;
        if (!current && others.length >= 100) { if (active) break; continue; }
        const range = textRange(root,match.index,match.index+match[0].length);
        if (current) active = range;
        else if (range) others.push(range);
      }
      if (active && window.CSS?.highlights && typeof Highlight === 'function') {
        CSS.highlights.set('workspace-chat-find',new Highlight(active));
        CSS.highlights.set('workspace-chat-others',new Highlight(...others));
      } else {
        this.fallback = root; root.classList.add('session-chat-find-target');
      }
      if (!active) return;
      const rect = active.getBoundingClientRect(), bounds = node.getBoundingClientRect();
      position.target.offset += Math.round(rect.top-bounds.top);
      s.pendingPosition = position; s.restorePosition();
      // Scroll can be clamped at either end of a short conversation.
      const hit = active.getBoundingClientRect(), bar = this.form.getBoundingClientRect();
      if (hit.bottom > bar.top && hit.top < bar.bottom && hit.right > bar.left && hit.left < bar.right)
        this.form.toggleAttribute('data-bottom');
      const scroller = selectionElement(active.startContainer)?.closest('pre,.table-scroll');
      if (scroller && scroller.scrollWidth > scroller.clientWidth) {
        const view = scroller.getBoundingClientRect();
        if (rect.left < view.left || rect.right > view.right) scroller.scrollLeft += rect.left-view.left-24;
      }
      s.app.queuePersist();
    }
  }
  class WorkspaceFileFind extends WorkspaceFindBar {
    constructor(files) {
      super('文件',true);
      this.files = files;
      const excerpt = this.excerpt = element('div',undefined,'workspace-file-find-excerpt'); excerpt.hidden = true;
      this.form.append(excerpt); files.content.after(this.form);
      this.input.oninput = () => { this.historyNavigation = undefined; this.query(); };
      files.content.parentElement.addEventListener('keydown',event => this.handleKey(event));
    }
    get activeTab() { return this.files.tabs.get(this.files.activeKey); }
    get nearbySearch() { return this.state?.tab === this.activeTab ? this.state : undefined; }
    focusedOrigin() {
      const {content,previewCaret,previewLine} = this.files, selection = window.getSelection?.();
      const selected = selection?.rangeCount && selection.getRangeAt(0);
      const range = selected && content.contains(selected.startContainer) ? selected : previewCaret?.range ?? this.selectionRange;
      const node = range && content.contains(range.startContainer) ? selectionElement(range.startContainer) : undefined;
      const row = node && previewCodeLine(node);
      const focus = row ?? (previewLine && content.contains(previewLine) ? previewLine : undefined);
      const view = content.getBoundingClientRect();
      const rect = (node && range.getBoundingClientRect?.()) ?? focus?.getBoundingClientRect();
      if (rect && view.height && (rect.bottom <= view.top || rect.top >= view.bottom || rect.right < view.left || rect.left >= view.right)) return;
      const block = node?.closest('.markdown-body [data-source-start]');
      if (block) return {line:Number(block.dataset.sourceStart),column:0};
      const root = row?.querySelector(codeText) ?? node?.closest('pre.code > code');
      const column = root && Number.isInteger(range.startOffset) ? previewCaretOffset(root,range) ?? 0 : 0;
      if (focus?.id && /^[LD]\d+$/u.test(focus.id)) return {id:focus.id,line:Number(focus.id.slice(1)),column,after:Boolean(root)};
      if (root) return {line:1,column,after:true};
    }
    viewportOrigin(backward = false) {
      const {content} = this.files, preview = this.tab.preview, range = preview?.sourceRange;
      if (!content.clientHeight) return;
      const root = preview?.code?.firstElementChild ?? content.querySelector('.markdown-body');
      if (!root) return;
      // Ignore rows where only the space above or below the text is visible.
      const inset = Math.min(content.clientHeight/2,parseFloat(window.getComputedStyle?.(root).lineHeight)/2 || 0);
      const column = backward ? Number.MAX_SAFE_INTEGER : 0;
      if (range) {
        const y = content.scrollTop+(backward ? content.clientHeight-inset : inset);
        const line = Math.floor(this.files.sourceGeometry(range).lineAt(y));
        if (preview.diffWindow) {
          const row = preview.comparison.rows.find(row => row.previewIndex+1 >= line);
          if (row) return {id:row.id,line:Number(row.id.slice(1)),column};
        }
        return {line:Math.max(1,Math.min(range.total,line)),column};
      }
      const view = content.getBoundingClientRect();
      const visible = nearbyPreviewBlocks(root.children,view.top+inset,view.bottom-inset);
      const row = backward ? [...visible].at(-1) : visible.next().value;
      if (row?.dataset.sourceStart) return {line:Number(backward ? row.dataset.sourceEnd : row.dataset.sourceStart),column};
      if (row && /^[LD]\d+$/u.test(row.id)) return {id:row.id,line:Number(row.id.slice(1)),column};
    }
    selectedQuery() {
      this.selectionRange = undefined;
      const selection = window.getSelection?.(), content = this.files.content;
      if (!selection?.rangeCount || selection.isCollapsed) return;
      const range = selection.getRangeAt(0), {startContainer,endContainer} = range;
      if (!content.contains(startContainer) || !content.contains(endContainer)) return;
      const start = selectionElement(startContainer)?.closest('pre.code .line');
      const end = selectionElement(endContainer)?.closest('pre.code .line');
      if (start !== end) return;
      const text = selection.toString();
      if (!validFileFindQuery(text)) return;
      this.selectionRange = range.cloneRange?.() ?? range;
      return text;
    }
    handleKey(event) {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.key?.toLowerCase() === 'f' && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
        const tab = this.activeTab;
        if (!['file','diff'].includes(tab?.kind) || !this.files.hasTextPreview()) return;
        event.preventDefault(); event.stopPropagation();
        const fromPreview = !this.form.contains(event.target);
        const selected = fromPreview && this.selectedQuery();
        if (this.form.hidden) {
          this.tab = tab; this.form.hidden = false; this.update('0 / 0');
        }
        if (selected) {
          this.input.value = this.options.regex ? workspaceFindPattern(selected,{}).source : selected;
          this.historyNavigation = undefined; this.query(true,true);
        } else if (fromPreview && this.input.value) {
          this.query(false,true);
        }
        this.input.focus({preventScroll:true}); this.input.select?.();
      } else if (!this.form.hidden && event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation(); this.close(true);
      } else if (event.target === this.input && event.key === 'Enter') {
        event.preventDefault(); this.step(event.shiftKey ? -1 : 1);
      } else if (event.target === this.input && ['ArrowUp','ArrowDown'].includes(event.key)
        && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
        event.preventDefault(); event.stopPropagation(); this.stepHistory(event.key === 'ArrowUp' ? 1 : -1);
      }
    }
    stepHistory(direction) {
      const draft = this.input.value;
      const history = this.historyNavigation ??= {draft,items:readFileFindHistory().filter(item => item !== draft),index:-1};
      const index = Math.max(-1,Math.min(history.items.length-1,history.index+direction));
      if (index === history.index) return;
      history.index = index;
      this.input.value = history.items[index] ?? history.draft;
      this.query(false);
    }
    close(focus = false) {
      if (this.form.hidden) return;
      this.form.hidden = true; this.input.value = ''; this.tab = this.selectionRange = undefined;
      this.input.removeAttribute('aria-invalid');
      this.horizontalReveal = undefined;
      this.form.removeAttribute('data-bottom');
      this.historyNavigation = undefined;
      this.reset();
      if (focus) this.files.content.focus({preventScroll:true});
    }
    reset() {
      clearTimeout(this.timer);
      this.clearPulse();
      this.state?.controller?.abort(); this.state = undefined;
      this.paint();
    }
    query(remember = true, nearby = false) {
      this.reset();
      const query = this.input.value;
      this.input.removeAttribute('aria-invalid');
      if (!query) { this.update('0 / 0'); return; }
      const options = {...this.options};
      if (options.regex) {
        try { workspaceFindPattern(query,options); }
        catch { this.input.setAttribute('aria-invalid','true'); this.update('正则无效'); return; }
      }
      const state = this.state = {tab:this.tab,query,options,nearby,pages:[],busy:true,previewRevision:this.previewRevision(this.tab)};
      this.files.previewMatches.queue();
      this.update('搜索中…');
      this.timer = setTimeout(() => {
        if (remember && validFileFindQuery(query)) {
          const history = readFileFindHistory().filter(item => item !== query);
          put(fileFindHistoryKey,[query,...history].slice(0,fileFindHistoryLimit));
        }
        state.origin = this.focusedOrigin() ?? this.viewportOrigin();
        this.initialOrigin = undefined;
        void this.go(state,0,{jump:!nearby,origin:state.origin});
      },150);
    }
    update(text) {
      if (this.counter.textContent !== text) {
        this.counter.textContent = text; this.counter.dataset.tooltip = text;
      }
      this.previous.disabled = this.next.disabled = !this.canStep();
    }
    searchesPreview(tab) { return tab.kind === 'diff' || Boolean(tab.preview?.comparison || tab.preview?.commitMarkdown); }
    previewRevision(tab) { return tab.preview?.diffWindow?.revision ?? (this.searchesPreview(tab) ? tab.preview : tab.preview?.fileRevision); }
    refresh(tab) {
      const state = this.state, revision = this.previewRevision(tab);
      if (!state || state.tab !== tab || state.busy || !revision || revision === state.previewRevision) return;
      state.previewRevision = revision;
      if (revision === state.resultsRevision) return;
      state.pages.length = 0;
      void this.go(state,state.index ?? 0,{jump:false,origin:state.index === undefined ? state.origin : undefined});
    }
    step(direction) {
      const state = this.state;
      if (!this.canStep() || state.tab.kind === 'diff' && !this.files.hasTextPreview()) return;
      const content = this.files.content;
      if (Math.abs(content.scrollTop-state.scrollTop) > 1) {
        const hit = state.match && this.row(state.match)?.getBoundingClientRect(), view = content.getBoundingClientRect();
        if (!hit || hit.bottom <= view.top || hit.top >= view.bottom) {
          const backward = direction < 0, origin = this.viewportOrigin(backward);
          if (origin) { void this.go(state,0,{origin,backward,pulse:true}); return; }
        }
      }
      const index = state.index === undefined
        ? state.firstIndex + (direction < 0 ? -1 : state.skipSelected ? 1 : 0)
        : state.index+direction;
      void this.go(state,(index+state.total)%state.total,{pulse:true});
    }
    canStep() {
      const state = this.state;
      return !state?.busy && (state?.total > 1 || state?.total === 1 && state.index === undefined);
    }
    previewPage(preview,query,options,page,origin,signal) {
      const code = preview?.code?.firstElementChild, markdown = preview?.commitMarkdown;
      // A rendered revision must search the visible document, never the working tree.
      const targets = markdown ? [...markdown.querySelectorAll(':scope > :not(markdown-stream), :scope > markdown-stream > [data-md-line] > *')].filter(node => node.localName !== 'workspace-markdown-rail')
        : code?.parentElement.classList.contains('git-diff') ? [...code.querySelectorAll('.diff-text')] : code ? [code] : [];
      if (markdown && origin) origin = {...origin,id:'L'+origin.line};
      const rows = targets.map(target => ({
        id:markdown ? 'L'+target.dataset.sourceStart : target === code ? origin?.id : target.parentElement.id,
        text:target.textContent,
      }));
      const targetMatches = result => ({...result,matches:result.matches.map(({row,column,value}) => ({target:targets[row],column,value}))});
      return options.regex ? runWorkspaceRegex({rows,query,options,page,origin},signal).then(targetMatches)
        : targetMatches(workspaceFindRows(rows,query,options,page,origin));
    }
    async go(state,index,options) {
      const {jump = true,pulse = false,origin} = options;
      if (jump) this.clearPulse();
      const {tab,query,options:searchOptions,pages} = state;
      const inPreview = this.searchesPreview(tab);
      const previewAtStart = tab.preview;
      const controller = state.controller = new AbortController();
      const current = () => this.state === state && this.activeTab === tab && state.controller === controller;
      state.busy = true; this.update(jump ? '搜索中…' : this.counter.textContent);
      try {
        const page = state.pageSize ? Math.floor(index/state.pageSize) : 0;
        // The first window can start at the caret, between ordinary result page boundaries.
        let results = !origin && pages.find(item => index >= item.start && index < item.start+item.matches.length);
        if (!results) {
          if (inPreview && !previewAtStart?.diffWindow) {
            const found = this.previewPage(tab.preview,query,searchOptions,page,origin,controller.signal);
            results = searchOptions.regex ? await found : found;
          } else {
            const params = {entry:tab.path,find:query,page,line:origin?.line,findColumn:origin?.column,
              findCase:searchOptions.matchCase?'1':undefined,findWord:searchOptions.wholeWord?'1':undefined,findRegex:searchOptions.regex?'1':undefined};
            if (previewAtStart?.diffWindow) Object.assign(params,this.files.diffWindowParams(tab,undefined,origin?.id));
            results = await this.files.request(inPreview?'diff':'find',params,controller,undefined,undefined,this.files.previewApi(tab.source));
          }
          if (!current()) return;
          if (inPreview && tab.preview !== previewAtStart) return await this.go(state,index,options);
          const revision = inPreview ? this.previewRevision(tab) : results.fileRevision;
          if (revision !== state.resultsRevision) pages.length = 0;
          state.resultsRevision = revision;
          if (pages.length >= 3) pages.shift();
          pages.push(results);
        }
        state.pageSize = results.pageSize; state.total = results.total;
        if (origin) index = results.focusIndex ?? 0;
        const match = results.matches[index-results.start];
        const atFocus = origin?.after && match && match.column <= origin.column && origin.column < match.column+match.value.length
          && (inPreview ? match.id ? match.id === origin.id : match.target === tab.preview.code?.firstElementChild || match.target.parentElement.id === origin.id : match.line === origin.line);
        if (!jump && state.nearby && state.index === undefined) {
          state.firstIndex = index;
          state.skipSelected = atFocus;
          state.scrollTop = this.files.content.scrollTop;
          this.update(`0 / ${state.total}`); return;
        }
        if (jump && (atFocus || options.backward) && state.total > 1) {
          const direction = options.backward ? -1 : 1;
          return await this.go(state,(index+direction+state.total)%state.total,{jump,pulse});
        }
        if (!match) {
          if (index && state.total) { pages.length = 0; return await this.go(state,0,{jump,pulse}); }
          state.match = undefined; this.paint(); this.update('0 / 0'); return;
        }
        const preview = tab.preview, row = this.row(match);
        if (jump && match.id && !row && preview?.diffWindow) {
          state.match = undefined;
          await this.files.revealDiffRow(tab,match.id,controller);
          if (!current()) return;
        } else if (jump && !inPreview && !row && (!preview?.sourceRange || match.line <= preview.sourceRange.total)) {
          state.match = undefined;
          await this.files.revealFileFind(tab,match.line,controller);
          if (!current()) return;
        }
        if (jump && match.target) tab.preview?.comparison?.reveal(match.target.parentElement);
        state.index = index; state.match = match;
        const range = this.paint(), target = this.row(match);
        this.update(`${index+1} / ${state.total}`);
        if (!jump) return;
        if (preview?.markdownDiff) {
          const fold = (range?.startContainer.parentElement ?? target)?.closest('.markdown-removal');
          if (fold) fold.open = true;
        }
        this.revealMatch(target,range);
        state.scrollTop = this.files.content.scrollTop;
        if (pulse) this.pulseMatch(range);
        this.files.saveScroll(); this.files.queuePersist();
      } catch (error) {
        if (current() && (jump || state.nearby)) { state.total = 0; state.match = undefined; this.paint(); this.update(error.message); }
      } finally {
        if (current()) {
          state.busy = false; this.update(this.counter.textContent); this.files.queueSourceWindow(); this.refresh(tab);
          if (tab.stale) void this.files.refreshLivePreview(tab);
        }
      }
    }
    revealMatch(target,range) {
      const {content,previewScroll} = this.files;
      const scrollLeft = previewScroll.scrollLeft;
      const previous = this.horizontalReveal;
      const preferred = previous && previous.last === scrollLeft ? previous.preferred : scrollLeft;
      const matchBounds = range?.getBoundingClientRect?.();
      const hit = matchBounds?.height ? matchBounds : target?.getBoundingClientRect();
      const view = content.getBoundingClientRect();
      if (!hit?.height || !content.clientHeight) {
        target?.scrollIntoView({block:'center',inline:'nearest'});
        if (previewScroll.scrollLeft !== scrollLeft) previewScroll.scrollLeft = scrollLeft;
      } else if (hit.top < view.top || hit.bottom > view.bottom) {
        content.scrollTop += hit.top+hit.height/2-view.top-content.clientHeight/2;
      }
      let result = range?.getBoundingClientRect?.();
      if (!result?.height) return;
      const viewport = previewScroll.getBoundingClientRect();
      const left = viewport.left + previewScroll.clientLeft;
      const right = left + previewScroll.clientWidth;
      const startDelta = result.left - left, endDelta = result.right - right;
      if ((startDelta < 0 && endDelta < 0) || (endDelta > 0 && startDelta > 0)) {
        // A wide match can move the viewport. Reuse the user's original offset when it can show the next hit.
        const preferredDelta = preferred - scrollLeft;
        if (startDelta >= preferredDelta && endDelta <= preferredDelta) {
          previewScroll.scrollLeft = preferred;
        } else if (startDelta < 0) {
          previewScroll.scrollLeft += Math.floor(Math.max(startDelta,endDelta));
        } else {
          previewScroll.scrollLeft += Math.ceil(Math.min(startDelta,endDelta));
        }
        result = range.getBoundingClientRect();
      }
      this.horizontalReveal = {preferred,last:previewScroll.scrollLeft};
      const bar = this.form.getBoundingClientRect();
      if (result.left < bar.right && result.right > bar.left && result.top < bar.bottom && result.bottom > bar.top) {
        this.form.toggleAttribute('data-bottom');
      }
    }
    clearPulse() {
      this.pulse?.remove(); this.pulse = undefined;
    }
    pulseMatch(range) {
      if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
      if (!this.excerpt.hidden) {
        this.excerpt.querySelector('mark')?.classList.add('workspace-file-find-pulse');
        return;
      }
      const hit = range?.getBoundingClientRect?.();
      if (!hit?.width || !hit.height) return;
      // Keep the ring in the same scroll region without touching syntax or selection nodes.
      const host = range.startContainer.parentElement.closest('.workspace-code-scroll') ?? this.files.content;
      const box = host.getBoundingClientRect();
      const ring = this.pulse = element('span',undefined,'workspace-file-find-pulse');
      ring.setAttribute('aria-hidden','true');
      Object.assign(ring.style,{
        left:`${hit.left-box.left+host.scrollLeft-host.clientLeft}px`,
        top:`${hit.top-box.top+host.scrollTop-host.clientTop}px`,
        width:`${hit.width}px`,height:`${hit.height}px`,
      });
      const finish = () => { if (this.pulse === ring) this.clearPulse(); };
      ring.addEventListener('animationend',finish);
      ring.addEventListener('animationcancel',finish);
      host.append(ring);
    }
    row(match) {
      if (match.id) return this.files.content.querySelector('pre.code #'+match.id+' .diff-text');
      if (match.target) return this.files.content.contains(match.target) ? match.target : undefined;
      return this.files.content.querySelector(`pre.code #L${match.line} .line-text`);
    }
    paint() {
      if (window.CSS?.highlights) CSS.highlights.delete('workspace-file-find');
      this.files.previewMatches?.queue();
      this.excerpt.hidden = true;
      const match = this.state?.match;
      if (!match) return;
      const row = this.row(match);
      if (row?.textContent.startsWith(match.value,match.column)) {
        if (!window.CSS?.highlights || typeof Highlight !== 'function') return;
        const range = textRange(row,match.column,match.column+match.value.length);
        if (range) CSS.highlights.set('workspace-file-find',new Highlight(range));
        return range;
      }
      if (match.target) return;
      const code = element('code');
      code.append(match.prefix,element('mark',match.value),match.suffix);
      this.excerpt.replaceChildren(element('small',`第 ${match.line} 行 · 第 ${match.column+1} 列`),code);
      this.excerpt.hidden = false;
    }
  }

  const gitGraphLaneWidth = 12;
  const gitGraphWidth = lanes => lanes*gitGraphLaneWidth+6+'px';
  const commitMonthDay = new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit'});
  const commitDate = new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit'});
  const commitDateTime = new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'});
  const commitRelativeTime = new Intl.RelativeTimeFormat('zh-CN');
  const diffRanges = new Map();
  const diffSides = [['start','起点'],['end','终点']];
  function graphBranch(saved,range) {
    const ref = saved?.branch;
    if (typeof ref === 'string' && ref.length <= 1024 && /^(?:HEAD|all|refs\/(?:heads|remotes)\/[^\x00-\x20\x7f]+)$/u.test(ref)) return ref;
    return range?.id ? 'all' : 'HEAD';
  }
  function diffRange(start,end) {
    return {start,end,id:start && end ? start.id+'..'+end.id : undefined};
  }
  function storedEndpoint(commit) {
    if (/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(commit?.id) && Array.isArray(commit.refs)
      && commit.refs.every(ref => typeof ref?.name === 'string')) return commit;
  }
  function markGraphRange(title,state) {
    const id = title.commit.id, {range,members} = state;
    if (id === range?.start?.id) title.dataset.diffSide = 'start';
    else if (id === range?.end?.id) title.dataset.diffSide = 'end';
    else delete title.dataset.diffSide;
    const member = !!members?.has(id);
    title.toggleAttribute('data-diff-member',member);
    if (member) title.setAttribute('aria-description','在当前 Diff 范围内');
    else title.removeAttribute('aria-description');
  }
  const commitTitle = commit => commit.subject || '（无提交说明）';
  const commitRefs = commit => commit.refs.map(ref => ref.name).join('，');
  const commitTime = commit => Number.isFinite(commit.timestamp) && Math.abs(commit.timestamp) <= 8.64e12 ? commit.timestamp*1000 : undefined;
  function compactCommitTime(commit) {
    const time = commitTime(commit);
    if (time === undefined) return '';
    const now = Date.now();
    const seconds = (time-now)/1000, elapsed = Math.abs(seconds);
    if (elapsed < 60) return '刚刚';
    if (elapsed < 3600) return commitRelativeTime.format(Math.trunc(seconds/60),'minute');
    if (elapsed < 86400) return commitRelativeTime.format(Math.trunc(seconds/3600),'hour');
    if (elapsed < 7*86400) return commitRelativeTime.format(Math.trunc(seconds/86400),'day');
    const anniversary = new Date(now);
    anniversary.setFullYear(anniversary.getFullYear()+Math.sign(seconds));
    const dateFormat = Math.abs(time-now) < Math.abs(anniversary.getTime()-now) ? commitMonthDay : commitDate;
    return dateFormat.format(time);
  }
  function commitTooltip(node,commit) {
    const time = commitTime(commit), refs = commitRefs(commit);
    node.dataset.commitTooltip = '';
    node.dataset.tooltip = commitTitle(commit);
    node.dataset.tooltipDetail = ['作者 '+(commit.author || '未知作者'),time !== undefined && '提交时间 '+commitDateTime.format(time),
      '提交 '+commit.id.slice(0,8),commit.defaultBranch && '默认分支 '+commit.defaultBranch,
      refs && '分支或标签 '+refs].filter(Boolean).join('\n');
  }
  function gitCommitDetails(row) {
    const details = element('span',undefined,'git-commit-details');
    const labels = element('span',undefined,'git-commit-labels');
    const subject = element('span',undefined,'git-commit-title');
    const author = element('span',undefined,'git-commit-author');
    const ref = element('span',undefined,'git-commit-ref');
    const time = element('span',undefined,'git-commit-time');
    labels.append(subject,ref,author,time);
    details.append(labels); row.append(details);
    return {subject,ref,author,time};
  }
  function commitBranch(commit,branch) {
    if (branch?.startsWith('refs/')) {
      const kind = branch.startsWith('refs/remotes/') ? 'remote' : 'branch';
      const name = branch.replace(/^refs\/(?:heads|remotes)\//u,'');
      const selected = commit.refs.find(ref => ref.kind === kind && ref.name === name);
      if (selected) return selected;
    }
    return commit.refs.find(ref => ref.head && ref.kind === 'branch')
      ?? commit.refs.find(ref => ref.kind === 'branch') ?? commit.refs.find(ref => ref.kind === 'remote');
  }
  function drawGitCommitDetails(row,details,commit,branch) {
    details.subject.textContent = commitTitle(commit);
    details.author.textContent = commit.author || '未知作者';
    const ref = commitBranch(commit,branch) ?? commit.refs[0];
    details.ref.hidden = !ref;
    details.ref.textContent = ref?.name ?? '';
    details.ref.dataset.kind = ref?.kind ?? '';
    details.time.textContent = compactCommitTime(commit);
    commitTooltip(row,commit);
  }
  function gitGraphTrack(before,commit,nextColor) {
    const lanes = before.slice();
    let column = lanes.findIndex(lane => lane.id === commit.id);
    const incoming = column >= 0;
    if (!incoming) {
      column = lanes.length;
      lanes.push({id:commit.id,color:nextColor()});
    }
    const node = lanes[column], first = commit.parents[0];
    if (first && !lanes.some(lane => lane.id === first)) lanes[column] = {id:first,color:node.color};
    else lanes.splice(column,1);
    for (const id of commit.parents.slice(1)) {
      if (!lanes.some(lane => lane.id === id)) lanes.push({id,color:nextColor()});
    }
    const middle = .5;
    const edges = [];
    if (incoming) edges.push([column,0,column,middle,node.color]);
    for (let index = 0; index < before.length; index++) {
      const lane = before[index];
      if (lane.id === commit.id) continue;
      const target = lanes.indexOf(lane);
      if (target >= 0) edges.push([index,0,target,1,lane.color]);
    }
    for (const id of commit.parents) {
      const target = lanes.findIndex(lane => lane.id === id);
      edges.push([column,middle,target,1,lanes[target].color]);
    }
    return {lanes,column,color:node.color,edges,width:Math.max(column+1,before.length,lanes.length)};
  }

  function gitGraphMark(type,column,color) {
    const node = element('span',undefined,'git-graph-'+type);
    node.style.left = column*gitGraphLaneWidth+8.5+'px';
    node.dataset.color = color;
    return node;
  }

  function drawGitGraphTrack(graph,track,commit) {
    const links = track.edges.map(([from,y,to,end,color]) => {
      const line = gitGraphMark('edge',from,color);
      line.style.top = y*100+'%';
      line.style.setProperty('--graph-dx',(to-from)*gitGraphLaneWidth+'px');
      line.style.setProperty('--graph-dy',(end-y)*100+'cqh');
      return line;
    });
    const dot = gitGraphMark('node',track.column,track.color);
    if (commit.refs.some(ref => ref.head)) dot.classList.add('is-head');
    if (commit.parents.length > 1) dot.classList.add('is-merge');
    if (commit.defaultBranch) dot.classList.add('is-default-branch');
    graph.replaceChildren(...links,dot);
  }

  class WorkspaceGitGraph {
    constructor(files) {
      this.files = files;
      this.divider = element('div',undefined,'git-graph-divider');
      this.divider.setAttribute('role','separator');
      this.divider.setAttribute('aria-orientation','horizontal');
      this.divider.setAttribute('aria-label','调整 Graph 高度');
      this.divider.tabIndex = 0;
      this.panel = element('section',undefined,'workspace-git-graph');
      const header = element('div',undefined,'git-graph-header');
      this.toggle = element('button',undefined,'git-graph-toggle');
      this.toggle.append(icon('moreTabs'),element('span','Graph'));
      this.branchButton = iconControl('button','branch','选择分支','git-graph-branch');
      this.branchLabel = element('span','当前分支','git-graph-branch-label');
      this.branchLabel.dataset.tooltipOverflow = '';
      this.branchOptions = element('div',undefined,'git-graph-branches');
      this.branchOptions.id = 'git-graph-branches-'+instanceId();
      this.branchOptions.hidden = true;
      this.branchOptions.setAttribute('role','dialog');
      this.branchOptions.setAttribute('aria-label','选择 Graph 分支');
      this.branchButton.setAttribute('aria-controls',this.branchOptions.id);
      this.branchButton.setAttribute('aria-haspopup','dialog');
      this.branchButton.setAttribute('aria-expanded','false');
      this.branchList = element('div',undefined,'git-graph-branch-list');
      this.branchList.id = this.branchOptions.id+'-list';
      this.branchList.setAttribute('role','listbox');
      this.branchList.setAttribute('aria-label','分支');
      const field = element('div',undefined,'git-graph-branch-search');
      const search = this.branchSearch = element('input');
      search.placeholder = '搜索分支'; search.autocomplete = 'off'; search.spellcheck = false;
      search.setAttribute('role','combobox'); search.setAttribute('aria-label','搜索分支');
      search.setAttribute('aria-controls',this.branchList.id); search.setAttribute('aria-autocomplete','list');
      search.setAttribute('aria-expanded','true');
      search.oninput = () => this.filterBranches();
      const clear = iconControl('button','close','清除搜索','git-graph-branch-clear');
      clear.onclick = () => { search.value = ''; this.filterBranches(); search.focus({preventScroll:true}); };
      field.append(icon('search'),search,clear);
      this.noBranches = this.message('没有匹配的分支');
      this.noBranches.setAttribute('role','status'); this.noBranches.hidden = true;
      this.branchOptions.append(field,this.branchList,this.noBranches);
      this.fileViewButton = iconControl('button','list','按目录显示提交文件','git-graph-file-view');
      this.body = element('div',undefined,'git-graph-scroll');
      this.body.id = 'git-graph-'+instanceId();
      this.body.tabIndex = 0;
      this.body.setAttribute('role','region'); this.body.setAttribute('aria-label','Git 提交记录');
      this.toggle.setAttribute('aria-controls',this.body.id);
      this.fileViewButton.setAttribute('aria-controls',this.body.id);
      this.quotedCommit = element('div',undefined,'git-graph-quoted-commit');
      this.list = element('div',undefined,'git-graph-list'); this.body.append(this.quotedCommit,this.list);
      header.append(this.toggle,this.branchButton,this.branchLabel,this.fileViewButton,this.branchOptions);
      this.panel.append(header,this.body,this.divider);
      files.explorerPane.append(this.panel);
      this.toggle.onclick = () => {
        if (!this.state) return;
        this.state.open = !this.state.open;
        this.store(); this.sync();
      };
      header.onclick = event => {
        if (event.target.closest?.('button,.git-graph-branches')) return;
        const selection = this.branchLabel.contains(event.target) && window.getSelection();
        if (selection && !selection.isCollapsed && selection.containsNode(this.branchLabel,true)) return;
        this.toggle.click();
      };
      this.fileViewButton.onclick = () => {
        const state = this.state;
        if (!state?.open) return;
        state.tree = !state.tree;
        this.store(); this.updateFileView();
        for (const row of state.rows.values()) if (row.details.open) row.renderFiles();
        state.quoted?.renderFiles();
      };
      this.branchButton.onclick = () => this.branchOptions.hidden ? this.openBranches() : this.closeBranches(true);
      this.branchButton.onkeydown = event => {
        if (event.key !== 'ArrowDown') return;
        event.preventDefault();
        if (this.branchOptions.hidden) this.openBranches();
        else this.branchSearch.focus({preventScroll:true});
      };
      this.branchOptions.onkeydown = event => this.branchKeys(event);
      this.branchOptions.onfocusout = event => {
        if (event.relatedTarget && !this.branchOptions.contains(event.relatedTarget)
          && !this.branchButton.contains(event.relatedTarget)) this.closeBranches();
      };
      this.divider.onkeydown = event => {
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
        event.preventDefault();
        this.resize(this.panel.offsetHeight+(event.key === 'ArrowUp' ? 24 : -24));
        this.store();
      };
      this.divider.onpointerdown = event => {
        if (event.button !== 0 || this.drag) return;
        this.drag = {id:event.pointerId,y:event.clientY,height:this.panel.offsetHeight};
        this.divider.setPointerCapture(event.pointerId);
        event.preventDefault();
      };
      this.divider.onpointermove = event => {
        if (event.pointerId !== this.drag?.id) return;
        this.resize(this.drag.height+this.drag.y-event.clientY);
      };
      this.divider.onlostpointercapture = () => {
        if (!this.drag) return;
        this.drag = undefined;
        this.store();
      };
      this.sync();
    }
    updateBranchLabel() {
      const state = this.state, current = state?.currentBranch || '当前分支';
      const name = state?.branch === 'all' ? '全部分支' : state?.branch.startsWith('refs/')
        ? state.branch.replace(/^refs\/(?:heads|remotes)\//u,'') : current;
      if (this.branchLabel.textContent !== name) this.branchLabel.textContent = name;
      const label = '选择分支 · '+name;
      this.branchButton.setAttribute('aria-label',label);
      this.branchButton.dataset.tooltip = label;
    }
    updateCurrentBranch(branch) {
      if (!this.state || !branch || this.state.currentBranch === branch) return;
      this.state.currentBranch = branch;
      this.updateBranchLabel();
    }
    openBranches() {
      if (!this.state || this.panel.hidden) return;
      this.state.open = true;
      this.store(); this.sync();
      const {top,bottom} = this.branchButton.parentElement.getBoundingClientRect();
      const below = top < 200 && window.innerHeight-bottom > top;
      this.branchOptions.toggleAttribute('data-below',below);
      this.branchOptions.style.maxHeight = Math.min(240,Math.max(0,(below ? window.innerHeight-bottom : top)-6))+'px';
      this.branchOptions.style.height = '';
      this.branchSearch.value = '';
      this.branchOptions.hidden = false;
      this.branchButton.setAttribute('aria-expanded','true');
      document.addEventListener('pointerdown',this.outsideBranches,true);
      this.renderBranches();
      this.branchSearch.focus({preventScroll:true});
    }
    closeBranches(focus = false) {
      if (this.branchOptions.hidden) return;
      document.removeEventListener('pointerdown',this.outsideBranches,true);
      this.branchOptions.hidden = true;
      this.setActiveBranch();
      this.branchButton.setAttribute('aria-expanded','false');
      if (focus) this.branchButton.focus({preventScroll:true});
    }
    outsideBranches = event => {
      if (!this.branchButton.contains(event.target) && !this.branchOptions.contains(event.target)
        && !event.target.closest?.('.workspace-tooltip')) this.closeBranches();
    };
    branchKeys(event) {
      if (event.isComposing) return;
      if (event.key === 'Escape') { event.stopPropagation(); event.preventDefault(); this.closeBranches(true); return; }
      if (event.target !== this.branchSearch) return;
      if (event.key === 'Enter') {
        event.preventDefault(); event.stopPropagation(); this.activeBranch?.click(); return;
      }
      if (!['ArrowUp','ArrowDown','Home','End'].includes(event.key)) return;
      if (this.branchSearch.value && ['Home','End'].includes(event.key)) return;
      const options = [...this.branchList.querySelectorAll('[role=option]:not([hidden])')], index = options.indexOf(this.activeBranch);
      const target = event.key === 'Home' ? 0 : event.key === 'End' ? options.length-1
        : Math.max(0,Math.min(options.length-1,index+(event.key === 'ArrowUp'?-1:1)));
      event.preventDefault(); this.setActiveBranch(options[target]);
    }
    setActiveBranch(item) {
      this.activeBranch?.removeAttribute('data-active');
      this.activeBranch = item;
      if (!item) { this.branchSearch.removeAttribute('aria-activedescendant'); return; }
      item.setAttribute('data-active','');
      this.branchSearch.setAttribute('aria-activedescendant',item.id);
      item.scrollIntoView({block:'nearest'});
    }
    filterBranches(preferred) {
      if (!this.state?.branches) return;
      const query = this.branchSearch.value.trim().toLowerCase();
      // Keep the input still when the popup opens upward and the list shrinks.
      if (query && !this.branchOptions.style.height && !this.branchOptions.hasAttribute('data-below'))
        this.branchOptions.style.height = this.branchOptions.offsetHeight+'px';
      const desired = preferred ?? (query ? undefined : this.state.branch);
      let first, active;
      for (const item of this.branchList.children) {
        const hidden = !item.searchName.includes(query);
        if (item.hidden !== hidden) item.hidden = hidden;
        if (hidden) continue;
        first ??= item;
        if (item.dataset.branch === desired) active = item;
      }
      this.noBranches.hidden = !!first;
      this.setActiveBranch(active || first);
    }
    renderBranches() {
      if (this.branchOptions.hidden) return;
      const state = this.state;
      if (!state.branches) {
        this.noBranches.hidden = true;
        this.branchList.replaceChildren(this.message('正在读取分支…'));
        return;
      }
      const current = state.currentBranch ? '当前分支 · '+state.currentBranch : '当前分支';
      const choices = [{ref:'HEAD',name:current},{ref:'all',name:'全部分支'},...state.branches.filter(({ref}) =>
        ref !== 'refs/heads/'+state.currentBranch || ref === state.branch)];
      const focused = this.activeBranch?.dataset.branch;
      const options = choices.map(({ref,name},index) => {
        const item = element('button',name,'git-graph-branch-option');
        item.id = this.branchList.id+'-'+index; item.tabIndex = -1; item.searchName = name.toLowerCase();
        item.dataset.branch = ref; item.dataset.tooltipOverflow = '';
        item.setAttribute('role','option');
        item.setAttribute('aria-selected',String(ref === state.branch));
        item.onclick = () => this.selectBranch(ref);
        return item;
      });
      this.branchList.replaceChildren(...options);
      this.filterBranches(focused);
    }
    selectBranch(branch) {
      const state = this.state;
      this.closeBranches(true);
      if (!state || branch === state.branch) return;
      state.controller.abort();
      this.state = {...state,branch,controller:new AbortController(),commits:[],rows:new Map(),page:0,more:false,dirty:true,pending:false,
        quoted:undefined,loaded:false,members:state.rangePending || state.rangeError ? undefined : state.members,
        rangePending:undefined,rangeError:undefined};
      this.store();
      this.quotedCommit.replaceChildren();
      this.body.scrollTop = 0;
      this.sync();
    }
    revealCommit({commitId,title,author,committedAt}) {
      const row = this.openCommitRow({commitId,title,author,committedAt});
      if (!row) return;
      void row.load();
      row.title.scrollIntoView({block:'nearest'});
    }
    openCommitRow({commitId,title,author,committedAt}) {
      const state = this.state;
      if (!state || this.panel.hidden) return;
      state.open = true; this.store(); this.sync();
      let row = state.rows.get(commitId) || (state.quoted?.details.dataset.commit === commitId ? state.quoted : undefined);
      if (row !== state.quoted) { this.quotedCommit.replaceChildren(); state.quoted = undefined; }
      if (!row) {
        const commit = {id:commitId,subject:title,author,timestamp:Date.parse(committedAt)/1000,parents:[],refs:[]};
        row = state.quoted = this.commitRow(state,commit);
        this.draw(row,gitGraphTrack([],commit,() => 0),commit);
        this.quotedCommit.append(row.details);
        if (!state.pending && !state.commits.length) this.list.replaceChildren();
      }
      row.details.open = true;
      return row;
    }
    async findCommitFile(tab) {
      const row = this.openCommitRow({commitId:tab.commit,title:'提交 '+tab.commit.slice(0,8)});
      if (!row) return;
      await row.load();
      const files = [...row.details.querySelectorAll('[data-commit-file-path]')];
      return files.find(file => this.files.pathKey(file.dataset.commitFilePath) === this.files.pathKey(tab.path));
    }
    updateCurrentFile(tab) {
      for (const button of this.body.querySelectorAll('[data-commit-file-path]')) {
        const active = tab?.commit === button.closest('[data-commit]')?.dataset.commit
          && this.files.pathKey(button.dataset.commitFilePath) === this.files.pathKey(tab?.path);
        button.classList.toggle('is-current-file',active);
        if (active) button.setAttribute('aria-current','true'); else button.removeAttribute('aria-current');
      }
    }
    resize(height) {
      const max = Math.floor(this.files.explorerPane.clientHeight*.8);
      this.state.height = Math.max(Math.min(90,max),Math.min(Math.round(height),max));
      this.panel.style.setProperty('--graph-height',this.state.height+'px');
    }
    store() {
      const {key,open,height,tree,branch} = this.state;
      put(key,{open,height,tree,branch});
    }
    updateFileView() {
      const tree = this.state?.tree === true, button = this.fileViewButton;
      button.hidden = !this.state?.open;
      button.dataset.tooltip = tree ? '按完整路径平铺提交文件' : '按目录显示提交文件';
      const pressed = String(tree);
      if (button.getAttribute('aria-pressed') !== pressed) {
        button.setAttribute('aria-pressed',pressed);
        button.replaceChildren(icon(tree?'tree':'list'));
      }
    }
    sync() {
      const {treeApi:api,treeRoot:root,explorerDirectory:source} = this.files;
      this.panel.hidden = !api;
      if (this.state?.api !== api) {
        this.closeBranches();
        this.state?.controller.abort(); this.state = undefined;
        this.drag = undefined; this.quotedCommit.replaceChildren(); this.list.replaceChildren(); this.body.scrollTop = 0;
        if (api) {
          const prefix = 'agentbot-workspace-git-graph:', key = prefix+projectPath(root,root);
          const saved = stored(key) ?? (key !== prefix+root ? stored(prefix+root) : undefined);
          const range = this.files.rangeFor(source);
          this.state = {api,source,key,open:saved?.open === true,tree:saved?.tree === true,height:Number.isFinite(saved?.height)?Math.max(50,saved.height):236,
            branch:graphBranch(saved,range),range,controller:new AbortController(),commits:[],rows:new Map(),page:0,dirty:true};
        }
      }
      const open = !!this.state?.open;
      this.toggle.setAttribute('aria-expanded',String(open));
      this.body.hidden = !open; this.divider.hidden = this.panel.hidden || !open;
      this.panel.classList.toggle('is-open',open);
      if (this.panel.hidden || !open) this.closeBranches();
      this.updateBranchLabel();
      this.updateFileView();
      if (this.state) this.panel.style.setProperty('--graph-height',this.state.height+'px');
      if (!this.panel.hidden && open && this.state.dirty && !this.state.pending) void this.load(this.state,0);
      if (open) void this.loadRange();
    }
    refresh() {
      if (!this.state) return;
      this.state.dirty = true;
      this.sync();
    }
    message(text,retry) {
      const row = element('div',text,'git-graph-message');
      if (retry) {
        const button = element('button','重试'); button.onclick = retry; row.append(button);
      }
      return row;
    }
    async load(state,page) {
      if (state.pending) return;
      state.pending = true;
      if (page === 0) state.dirty = false;
      const more = this.list.querySelector('.git-graph-more');
      if (more) more.disabled = true;
      if (!state.commits.length) this.list.replaceChildren(this.message('正在读取提交记录…'));
      try {
        const data = await this.files.request('git-graph',{page,branch:state.branch},undefined,undefined,undefined,state.api,state.controller.signal);
        if (state !== this.state) return;
        state.currentBranch = data.currentBranch || state.currentBranch;
        state.branches = data.branches || [];
        if (data.selectedBranch && data.selectedBranch !== state.branch) {
          state.branch = data.selectedBranch; state.commits = []; state.rows.clear(); state.page = 0;
          this.store();
          this.body.scrollTop = 0;
          if (page !== 0) { state.dirty = true; return; }
        }
        this.updateBranchLabel(); this.renderBranches();
        if (page === 0) {
          const prefix = state.commits.slice(0,data.commits.length);
          if (state.page > 0 && data.more && prefix.every((commit,index) => commit.id === data.commits[index].id)) {
            state.commits.splice(0,prefix.length,...data.commits);
          } else {
            state.commits = data.commits;
            state.page = page;
            state.more = data.more;
          }
        } else {
          const existing = new Set(state.commits.map(commit => commit.id));
          state.commits.push(...data.commits.filter(commit => !existing.has(commit.id)));
          state.page = page; state.more = data.more;
        }
        this.render(state,data.notice);
      } catch (error) {
        if (state !== this.state || state.controller.signal.aborted) return;
        const notice = this.message('读取提交记录失败。'+error.message,() => void this.load(state,page));
        if (!this.branchOptions.hidden && !state.branches)
          this.branchList.replaceChildren(this.message('读取分支失败。',() => { this.branchSearch.focus(); this.renderBranches(); void this.load(state,0); }));
        if (state.commits.length) {
          this.list.querySelector('.git-graph-error')?.remove();
          notice.classList.add('git-graph-error'); this.list.append(notice);
        } else this.list.replaceChildren(notice);
      } finally {
        state.pending = false;
        if (more) more.disabled = false;
        if (state === this.state && state.dirty) this.sync();
      }
    }
    async loadRange() {
      const state = this.state;
      if (!state?.open || !state.range?.id || state.members) return;
      const pending = state.rangePending = new AbortController();
      const members = state.members = new Set();
      const signal = state.controller.signal;
      try {
        for (let page = 0; ; page++) {
          const data = await this.files.request('git-range',{baseline:state.range.id,page},pending,undefined,undefined,state.api,signal);
          if (signal.aborted || state !== this.state || state.members !== members) return;
          for (const id of data.ids) members.add(id);
          for (const row of state.rows.values()) markGraphRange(row.title,state);
          if (state.quoted) markGraphRange(state.quoted.title,state);
          if (!data.more) break;
        }
      } catch (error) {
        if (signal.aborted || state !== this.state || state.members !== members) return;
        const notice = this.message('读取比较范围失败。'+error.message,() => {
          notice.remove(); state.rangeError = state.members = undefined; void this.loadRange();
        });
        state.rangeError = notice;
        this.list.prepend(notice);
      } finally {
        if (state.rangePending === pending) state.rangePending = undefined;
      }
    }
    syncRange(range) {
      const state = this.state;
      if (!state || state.range === range) return;
      state.rangePending?.abort();
      state.rangeError?.remove();
      state.rangeError = state.members = undefined;
      state.range = range;
      if (state.quoted) markGraphRange(state.quoted.title,state);
      for (const [id,row] of state.rows) {
        markGraphRange(row.title,state);
        if (row.details.hasAttribute('data-detached') && !row.title.dataset.diffSide) {
          row.details.remove(); state.rows.delete(id);
        }
      }
      if (state.loaded && [range.start,range.end].some(commit => commit && !state.rows.has(commit.id)
        && state.quoted?.details.dataset.commit !== commit.id)) this.render(state,state.notice);
      void this.loadRange();
    }
    render(state,notice) {
      state.loaded = true; state.notice = notice;
      let lanes = [], color = 0, movedQuote;
      const rows = new Map(), nodes = [];
      if (state.rangeError) nodes.push(state.rangeError);
      const more = element('button','加载更多提交','git-graph-more');
      more.onclick = () => void this.load(state,state.page+1);
      const append = (commit,track,detached) => {
        const quoted = state.quoted?.details.dataset.commit === commit.id ? state.quoted : undefined;
        const row = state.rows.get(commit.id) || quoted || this.commitRow(state,commit);
        if (quoted) { state.quoted = undefined; movedQuote = row.title; }
        row.details.toggleAttribute('data-detached',detached);
        rows.set(commit.id,row); nodes.push(row.details);
        this.draw(row,track,commit);
        if (detached) row.title.dataset.tooltipDetail += '\n此提交不在当前已加载的分支记录中';
      };
      // Keep off-page or cross-branch endpoints separate from the actual ancestry lanes.
      for (const commit of [state.range?.start,state.range?.end]) {
        if (!commit || state.commits.some(item => item.id === commit.id) || rows.has(commit.id)) continue;
        const isolated = {...commit,parents:[]};
        append(isolated,gitGraphTrack([],isolated,() => 0),true);
      }
      for (const commit of state.commits) {
        const track = gitGraphTrack(lanes,commit,() => color++ % 6);
        lanes = track.lanes;
        append(commit,track,false);
      }
      if (!state.commits.length && !state.quoted) nodes.push(this.message(notice || '暂无提交记录。'));
      if (state.more) nodes.push(more);
      state.rows = rows;
      if (!this.files.diffRangeBar.hidden) this.files.syncDiffRange();
      const retained = new Set(nodes);
      for (const child of [...this.list.children]) if (!retained.has(child)) child.remove();
      nodes.forEach((node,index) => {
        const next = this.list.children[index];
        if (next !== node) this.list.insertBefore(node,next ?? null);
      });
      movedQuote?.scrollIntoView({block:'nearest'});
    }
    commitRow(state,commit) {
      const details = element('details',undefined,'git-graph-commit');
      details.dataset.commit = commit.id;
      const title = element('summary',undefined,'git-graph-subject git-commit-row');
      const graph = element('span',undefined,'git-graph-track'); graph.setAttribute('aria-hidden','true');
      title.append(graph);
      const commitDetails = gitCommitDetails(title);
      title.oncontextmenu = event => {
        const app = this.files.closest('agentbot-workspace'), task = app.sessions?.annotationTask();
        const actions = diffSides.map(([side,label]) => {
          const marker = element('span',undefined,'git-diff-marker');
          marker.setAttribute('aria-hidden','true');
          marker.dataset.diffSide = side;
          const selected = title.dataset.diffSide === side;
          return [marker,(selected?'取消':'设为')+' Diff '+label,() => this.files.markDiffCommit(side,selected?undefined:title.commit)];
        });
        if (task) {
          const entry = title.commit, timestamp = commitTime(entry);
          actions.push(...app.annotations.referenceActions({commitId:entry.id,repository:this.files.treeRoot,title:commitTitle(entry),
            author:entry.author,committedAt:timestamp === undefined ? undefined : new Date(timestamp).toISOString(),refs:commitRefs(entry)},task));
        }
        app.annotations.showReferenceMenu(event,title,actions);
      };
      const content = element('div',undefined,'git-graph-files');
      const continuation = element('span',undefined,'git-graph-continuation'); continuation.setAttribute('aria-hidden','true');
      const files = element('div'); content.append(continuation,files);
      let changes, renderedMode, pending;
      const collapsed = new Set();
      const renderFiles = () => {
        if (!changes || renderedMode === state.tree) return;
        if (renderedMode) {
          collapsed.clear();
          for (const folder of files.querySelectorAll('.git-graph-folder:not([open])')) collapsed.add(folder.dataset.path);
        }
        renderedMode = state.tree;
        if (!changes.length) { files.replaceChildren(this.message('此目录没有提交改动。')); return; }
        const list = document.createDocumentFragment();
        const openDiff = file => this.files.openFile(file.path,'diff',file.original,undefined,undefined,state.source || undefined,undefined,commit.id);
        if (state.tree) this.renderFileTree(list,changes,collapsed,openDiff);
        else for (const file of changes) list.append(this.commitFileButton(file,file.path,openDiff));
        files.replaceChildren(list);
        this.files.updateCurrentFile();
      };
      const loadFiles = async () => {
        files.replaceChildren(this.message('正在读取修改文件…'));
        try {
          const data = await this.files.request('commit-files',{commit:commit.id},undefined,undefined,undefined,state.api,state.controller.signal);
          if (state !== this.state) return;
          changes = data.files;
          renderFiles();
        } catch (error) {
          if (state === this.state && !state.controller.signal.aborted) files.replaceChildren(this.message('读取提交文件失败。'+error.message,load));
        } finally { pending = undefined; }
      };
      const load = () => {
        if (changes) { renderFiles(); return; }
        if (!state.controller.signal.aborted) return pending ??= loadFiles();
      };
      details.addEventListener('toggle',() => { if (details.open) void load(); });
      details.append(title,content);
      return {details,title,commitDetails,graph,continuation,renderFiles,load};
    }
    commitFileButton(file,label,openDiff) {
      const button = element('button',undefined,'git-graph-file');
      button.dataset.commitFilePath = file.path;
      const status = element('span',file.status,'git-graph-file-status');
      status.dataset.gitStatus = file.status;
      button.append(fileIcon(file.path),element('span',label,'git-graph-file-name'),status);
      button.dataset.tooltip = file.original ? file.original+' → '+file.path : file.path;
      if (!file.original && label === file.path) button.dataset.tooltipOverflow = '.git-graph-file-name';
      button.onclick = () => openDiff(file);
      return button;
    }
    renderFileTree(root,files,collapsed,openDiff) {
      const folders = new Map();
      const entries = files.map(file => {
        const segments = file.path.split('/'), name = segments.pop();
        let parent = root, path = '';
        for (const segment of segments) {
          path = path ? path+'/'+segment : segment;
          let children = folders.get(path);
          if (!children) {
            const group = element('details',undefined,'git-graph-folder');
            group.dataset.path = path;
            group.open = !collapsed.has(path);
            const summary = element('summary',undefined,'git-graph-folder-row');
            summary.append(icon('moreTabs'),icon('folder'),element('span',segment,'git-graph-file-name'));
            summary.dataset.tooltip = path;
            children = element('div');
            group.append(summary,children); parent.append(group);
            folders.set(path,children);
          }
          parent = children;
        }
        return {file,name,parent};
      });
      for (const {file,name,parent} of entries) parent.append(this.commitFileButton(file,name,openDiff));
    }
    draw(row,track,commit) {
      row.details.style.setProperty('--graph-track-width',gitGraphWidth(track.width));
      drawGitGraphTrack(row.graph,track,commit);
      row.continuation.replaceChildren(...track.lanes.map((lane,index) => gitGraphMark('carry',index,lane.color)));
      row.title.commit = commit;
      drawGitCommitDetails(row.title,row.commitDetails,commit,this.state.branch);
      markGraphRange(row.title,this.state);
    }
  }

  class WorkspaceFiles extends HTMLElement {
    connectedCallback() {
      this.dataset.noProject = String(!this.fileApi && !appBase);
      this.dataset.noPrimary = String(!this.fileApi);
      this.controllers = new Set(); this.tabs = new Map(); this.pinnedTabs = new Set(); this.views = new Map(); this.resolvedDirectories = new Map(); this.activeKey = undefined; this.recentTabs = [];
      this.visits = []; this.visitIndex = -1;
      this.chinese = /^zh(?:[-_]|$)/iu.test(navigator.language || document.documentElement.lang);
      this.renderedKey = undefined;
      this.dataset.view = 'list'; this.listScrollTop = 0;
      this.generation = 0; this.navigationGeneration = 0; this.navigationSequence = 0; this.listMode = 'files';
      this.innerHTML = '<div class="file-tabs" role="tablist" aria-label="已打开文件"></div><div class="content-toolbar" hidden></div><div class="file-layout"><section class="file-main"><div class="content-body" role="region" aria-label="文件内容" tabindex="0"><div class="content-empty">从右侧文件树选择文件，或在改动列表中查看 Git 变更。</div></div></section><aside class="file-explorer" aria-label="文件浏览"><div class="file-toolbar"><div class="file-list-switch" role="group" aria-label="文件浏览方式"><button data-list="files" aria-pressed="true">文件</button><button data-list="changes" aria-pressed="false">未提交</button></div></div><nav class="file-navigation" aria-label="项目文件"></nav></aside></div>';
      this.navigation = this.querySelector('.file-navigation'); this.tabBar = this.querySelector('.file-tabs');
      const strip = this.tabStrip = element('div',undefined,'file-tab-strip'); this.tabBar.before(strip);
      const pinned = this.pinnedTabBar = element('div',undefined,'file-pinned-tabs');
      pinned.setAttribute('role','tablist'); pinned.setAttribute('aria-label',this.chinese?'固定的标签':'Pinned tabs');
      pinned.style.setProperty('--pinned-tab-width',pinnedTabWidth+'px');
      this.pinnedTabsMore = iconControl('button','moreTabs',this.chinese?'更多固定标签':'More pinned tabs','pinned-tabs-more');
      this.pinnedTabsMore.setAttribute('aria-haspopup','menu');
      this.pinnedTabsMore.onclick = event => this.openPinnedTabsMenu(event);
      pinned.append(this.pinnedTabsMore); strip.append(pinned,this.tabBar);
      const actions = this.tabActions = element('div',undefined,'tab-actions'), add = iconControl('button','plus','新标签','new-tab');
      add.onclick = () => this.openNew(); actions.append(add); strip.append(actions);
      this.explorerToggle = iconControl('button','explorer','折叠文件列表','toggle-explorer');
      this.explorerToggle.onclick = () => {
        const tab = this.tabs.get(this.activeKey);
        if (tab?.kind === 'new') this.navigate(() => this.setLauncherExplorer(tab,this.explorerToggle.getAttribute('aria-pressed') !== 'true'));
        else this.closest('agentbot-workspace').togglePanel('explorer');
      };
      const mobileAdd = iconControl('button','plus','新标签','mobile-new-tab'); mobileAdd.onclick = () => this.openNew(); this.querySelector('.file-toolbar').append(mobileAdd);
      const main = this.querySelector('.file-main');
      this.installTerminalPanel(main);
      this.frameLayer = element('div',undefined,'workspace-frame-layer'); this.frameLayer.hidden = true;
      main.append(this.frameLayer);
      this.explorerPane = this.querySelector('.file-explorer');
      this.explorerToggle.onpointerenter = event => {
        if (event.pointerType !== 'mouse' || narrowFileLayout() || this.explorerToggle.getAttribute('aria-pressed') !== 'false') return;
        clearTimeout(this.explorerPreviewTimer);
        if (this.hasAttribute('data-explorer-preview')) return;
        this.setAttribute('data-explorer-preview','');
        this.explorerToggle.setAttribute('aria-expanded','true');
        this.restoreTreeScroll();
        this.centerTreeTarget();
      };
      this.explorerPane.onpointerenter = () => clearTimeout(this.explorerPreviewTimer);
      this.explorerToggle.onpointerleave = this.explorerPane.onpointerleave = this.explorerPane.onfocusout = () => this.deferExplorerPreviewClose();
      this.explorerPane.onanimationend = event => {
        if (event.target === this.explorerPane) this.closest('agentbot-workspace')?.scrollbars.queue();
      };
      this.gitGraph = new WorkspaceGitGraph(this);
      this.explorerSplitter = this.closest('agentbot-workspace').separator('explorer','调整文件列表宽度');
      this.explorerPane.before(this.explorerSplitter);
      const searchBox = element('div',undefined,'file-search'), search = element('input'); search.type = 'search'; search.placeholder = '过滤文件 / 路径'; search.maxLength = 160; search.setAttribute('aria-label','过滤文件');
      searchBox.append(search); this.querySelector('.file-toolbar').after(searchBox); this.search = search;
      this.diffRangeBar = element('div',undefined,'git-diff-range');
      this.diffRangeBar.hidden = true;
      searchBox.append(this.diffRangeBar);
      const scroll = left => this.scrollTabs(left);
      this.tabBar.addEventListener('wheel',event => scrollStripWheel(event,scroll),{passive:false});
      this.tabBar.addEventListener('scroll',() => this.rememberTabsScroll());
      this.tabResize = new ResizeObserver(() => this.resizeTabs()); this.tabResize.observe(this.tabBar);
      this.toolbar = this.querySelector('.content-toolbar'); this.content = this.querySelector('.content-body');
      this.content.toggleAttribute('data-wrap',this.closest('agentbot-workspace')?.profileDisplay?.previewWrap ?? (stored(previewWrapKey) === true));
      this.previewNotice = element('p',undefined,'workspace-preview-notice');
      window.addEventListener('message',this.bindHtmlLinks);
      this.previewNotice.hidden = true; this.previewNotice.setAttribute('role','status'); this.content.before(this.previewNotice);
      this.fileFind = new WorkspaceFileFind(this);
      this.sourceStatus = element('div',undefined,'workspace-source-status');
      this.sourceStatus.hidden = true; this.sourceStatus.setAttribute('role','status'); this.content.after(this.sourceStatus);
      this.bracketMarks = element('div',undefined,'workspace-preview-bracket-marks');
      this.bracketMarks.hidden = true; this.bracketMarks.setAttribute('aria-hidden','true'); this.content.after(this.bracketMarks);
      this.revealToast = element('div',undefined,'workspace-reveal-toast');
      this.revealToast.hidden = true; this.revealToast.setAttribute('role','status'); this.content.after(this.revealToast);
      this.previewMatches = new WorkspacePreviewMatches(this);
      this.navigationBack = iconControl('button','back','后退','navigation-back mobile-back'); this.navigationBack.onclick = () => this.traverseVisits(-1);
      this.navigationForward = iconControl('button','forward','前进','navigation-forward'); this.navigationForward.onclick = () => this.traverseVisits(1);
      this.content.addEventListener('scroll',event => {
        const vertical = event.target === this.content;
        if (!vertical && event.target !== this.previewScroll) return;
        if (vertical) this.updateDiffNavigation();
        const tab = this.tabs.get(this.activeKey);
        if (tab && this.renderedKey === tab.key && this.content.clientHeight) {
          tab.scrollTop = this.content.scrollTop;
          tab.scrollLeft = this.previewScroll.scrollLeft;
        }
        if (vertical) { this.queueSourceWindow(); this.previewMatches.queue(); }
        this.queuePreviewBracketPosition();
      },true);
      let narrow = narrowFileLayout();
      this.diffResize = () => {
        const mode = narrowFileLayout(), tab = this.tabs.get(this.activeKey);
        if (mode !== narrow && tab && this.renderedKey === tab.key && this.content.clientHeight) {
          this.previewScroll.scrollLeft = tab.scrollLeft;
        }
        narrow = mode;
        this.updateDiffNavigation(); this.queueSourceWindow();
        this.queuePreviewBracketPosition();
      };
      window.addEventListener('resize',this.diffResize);
      this.caretResize = new ResizeObserver(() => this.positionPreviewCaret());
      this.previewSelectionChanged = event => {
        if (!this.previewHasSelection && event.target?.matches?.('textarea,input')) return;
        const selected = this.hasPreviewSelection(), wasSelected = this.previewHasSelection;
        this.previewHasSelection = selected;
        const tab = this.tabs.get(this.activeKey);
        if (selected && tab && this.renderedKey === tab.key) {
          this.clearPreviewCaret();
          const node = window.getSelection().focusNode;
          const focus = node && previewCodeLine(selectionElement(node));
          tab.focusedLine = focus?.id ? '#'+focus.id : '';
          this.paintPreviewSelection();
        } else if (wasSelected) {
          if (tab && this.renderedKey === tab.key) this.restoreHash(tab);
          this.queueSourceWindow();
          if (tab?.stale) void this.refreshLivePreview(tab);
        }
        if (selected || wasSelected) this.previewMatches.queue();
      };
      document.addEventListener('selectionchange',this.previewSelectionChanged);
      document.addEventListener('copy',this.copyPreviewWord);
      this.content.addEventListener('keydown',this.movePreviewCaret);
      this.content.addEventListener('pointerdown',this.beginPreviewLineSelection);
      this.content.addEventListener('mousedown',event => {
        if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        if (!event.target.closest('a,'+codeGutter)) this.placePreviewCaret(event,true);
      });
      this.content.onclick = event => {
        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        const gutter = event.target.closest(codeGutter), row = gutter && previewCodeLine(gutter);
        if (row?.id && this.renderedKey === this.activeKey) {
          event.preventDefault();
          if (!this.ignorePreviewLineClick || event.detail === 0) {
            this.highlightPreviewLine(row);
            this.closest('agentbot-workspace').annotations?.offerPreviewLine(row,this);
          }
          return;
        }
        const link = event.target.closest('a');
        if (!link) {
          if (event.detail === 1 && this.previewCaret) return;
          // Chromium collapses an existing selection after dispatching a click inside it.
          if (event.detail === 1 && this.hasPreviewSelection()) {
            window.requestAnimationFrame(() => {
              if (this.content.contains(event.target) && document.activeElement === this.content
                  && window.getSelection()?.isCollapsed && !this.previewCaret) this.placePreviewCaret(event);
            });
          } else this.placePreviewCaret(event);
          return;
        }
        this.clearPreviewCaret();
        if (link.dataset.workspaceEntry !== undefined) {
          event.preventDefault();
          const entry = link.dataset.workspaceEntry, hash = new URL(link.href,window.location.href).hash;
          if (localAddress(entry)) void this.closest('agentbot-workspace').openChatLocalFile(this,entry,hash);
          else this.openFile(entry,'file',undefined,hash,undefined,this.tabs.get(this.activeKey)?.source,undefined,link.dataset.workspaceCommit);
        }
        else if (link.getAttribute('href')?.startsWith('#')) {
          event.preventDefault(); this.navigate(() => { const tab = this.tabs.get(this.activeKey); tab.hash = tab.requestedHash = link.getAttribute('href'); this.restoreHash(tab); });
        }
      };
      this.content.ondblclick = event => {
        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || this.renderedKey !== this.activeKey) return;
        const gutter = event.target.closest(codeGutter), row = gutter && previewCodeLine(gutter);
        if (!row?.id || this.ignorePreviewLineClick) return;
        event.preventDefault();
        this.selectPreviewLines(row,row);
        this.closest('agentbot-workspace').annotations?.selectionChanged();
      };
      this.projectSearch = new WorkspaceProjectSearchUI(this,searchBox,{element,icon,iconControl,fileIcon,textRange});
      this.navigationViews = new Map([['files',this.createNavigationView(this.navigation)]]);
      this.addEventListener('click',this.keepTreeRow,true);
      this.addEventListener('mousedown',this.startTreeToggle,true);
      this.addEventListener('keydown',this.clearTreePointerFocus,true);
      this.addEventListener('scroll',this.trimTreeScroll,true);
      this.toolbar.onfocusout = () => Promise.resolve().then(() => {
        const tab = this.tabs.get(this.activeKey);
        if (tab?.stale) void this.refreshLivePreview(tab);
      });
      const filesButton = this.querySelector('[data-list=files]'), changesButton = this.querySelector('[data-list=changes]');
      filesButton.replaceChildren(icon('tree')); filesButton.classList.add('icon-control'); filesButton.dataset.tooltip = '项目文件'; filesButton.setAttribute('aria-label','项目文件');
      const count = element('span',undefined,'count-badge'); count.hidden = true; count.setAttribute('aria-hidden','true');
      changesButton.replaceChildren(icon('diff'),count); changesButton.classList.add('icon-control'); changesButton.dataset.tooltip = '未提交改动'; changesButton.setAttribute('aria-label','未提交改动');
      this.locateButton = iconControl('button','locate','在列表中定位当前文件','locate-current-file');
      this.querySelector('.file-toolbar').append(this.locateButton); this.locateButton.onclick = () => this.revealCurrentFile();
      this.revealMessage = element('div',undefined,'reveal-message'); this.revealMessage.hidden = true; this.revealMessage.setAttribute('role','status'); this.navigation.before(this.revealMessage);
      if (this.taskId && appBase) this.createDirectoryPanel();
      for (const button of this.querySelectorAll('[data-list]')) {
        button.onclick = event => {
          if (button.dataset.list === this.listMode && this.navigationView(this.listMode).activeQuery) this.projectSearch.browse(true,event.detail === 0);
          else this.selectList(button.dataset.list);
        };
      }
      this.renderTabs();
      if (!this.fileApi) {
        this.content.replaceChildren(element('div','此任务没有主项目目录。','content-empty'));
        this.notice(this.navigation,'在新标签中输入路径或选择任务目录。');
      }
    }
    copyPreviewWord = event => {
      const word = this.previewMatches.word, caret = this.previewCaret;
      if (!word || !caret?.text || event.defaultPrevented || !event.clipboardData
          || document.activeElement !== this.content || !this.content.contains(caret.line)
          || this.fileFind.nearbySearch || !window.getSelection()?.isCollapsed) return;
      event.clipboardData.setData('text/plain',word);
      event.preventDefault();
    };
    hasPreviewSelection() {
      const selection = window.getSelection?.();
      return Boolean(selection?.rangeCount && !selection.isCollapsed && this.content.contains(selection.getRangeAt(0).commonAncestorContainer));
    }
    previewWordRange() {
      return this.closest('agentbot-workspace')?.annotations?.wordPreview(this.content)?.range;
    }
    paintPreviewSelection() {
      const range = this.previewWordRange() ?? window.getSelection().getRangeAt(0);
      const row = previewCodeLine(selectionElement(range.commonAncestorContainer));
      const whole = row && range.toString() === row.querySelector(codeText)?.textContent;
      this.paintPreviewLine(whole ? row : undefined);
    }
    paintPreviewLine(row) {
      this.previewLine = row;
      this.renderPreviewLine();
    }
    renderPreviewLine() {
      // Focusing the editor can collapse the native selection. Keep the quoted range authoritative until it closes.
      const rows = this.closest('agentbot-workspace')?.annotations?.entry?.codeRows;
      const editing = rows && this.content.contains(rows[0].source);
      let line = this.previewLine;
      if (editing) line = rows.length === 1 && coversCodeRows(rows) ? rows[0].source.parentElement : undefined;
      this.content.classList.toggle('workspace-line-selection',Boolean(line && (editing || !this.previewCaret && this.hasPreviewSelection())));
      if (this.highlightedPreviewLine === line) return;
      this.highlightedPreviewLine?.classList.remove('workspace-anchor');
      this.highlightedPreviewLine?.gutterLine?.classList.remove('workspace-anchor');
      line?.classList.add('workspace-anchor');
      line?.gutterLine?.classList.add('workspace-anchor');
      this.highlightedPreviewLine = line;
    }
    highlightPreviewLine(row) {
      this.clearPreviewCaret();
      if (this.hasPreviewSelection()) window.getSelection()?.removeAllRanges();
      this.navigate(() => {
        const tab = this.tabs.get(this.activeKey);
        if (!tab) return;
        tab.hash = '#'+row.id;
        tab.requestedHash = tab.focusedLine = undefined;
        this.restoreHash(tab);
      });
    }
    beginPreviewLineSelection = event => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      this.ignorePreviewLineClick = false;
      const gutter = event.target.closest(codeGutter), row = gutter && previewCodeLine(gutter);
      if (!row?.id || this.renderedKey !== this.activeKey || this.previewLineDrag) return;
      event.preventDefault();
      this.clearPreviewCaret();
      this.content.focus({preventScroll:true});
      window.getSelection()?.removeAllRanges();
      const controller = new AbortController(), {signal} = controller;
      const drag = this.previewLineDrag = {row,preview:row.closest('pre.code'),x:event.clientX,y:event.clientY,startY:event.clientY,controller,id:event.pointerId};
      window.addEventListener('pointermove',event => {
        if (event.pointerId !== drag.id) return;
        drag.y = event.clientY;
        if (!this.ignorePreviewLineClick && Math.abs(drag.y-drag.startY) < 3) return;
        this.ignorePreviewLineClick = true;
        this.extendPreviewLineSelection(drag);
      },{signal});
      const finish = event => { if (event.pointerId === drag.id) this.endPreviewLineSelection(); };
      window.addEventListener('pointerup',finish,{signal});
      window.addEventListener('pointercancel',finish,{signal});
      window.addEventListener('blur',this.endPreviewLineSelection,{signal});
      gutter.setPointerCapture?.(event.pointerId);
    };
    extendPreviewLineSelection(drag) {
      if (!drag.row.isConnected || this.renderedKey !== this.activeKey) { this.endPreviewLineSelection(); return; }
      const bounds = this.content.getBoundingClientRect(), top = bounds.top+this.content.clientTop;
      const bottom = top+this.content.clientHeight, y = Math.max(top+1,Math.min(bottom-1,drag.y));
      const left = bounds.left+this.content.clientLeft, x = Math.max(left+1,Math.min(left+this.content.clientWidth-1,drag.x));
      const scroll = this.content.scrollTop;
      const edge = Math.min(20,this.content.clientHeight/4);
      const distance = drag.y < top+edge ? drag.y-top-edge : Math.max(0,drag.y-bottom+edge);
      if (distance) this.content.scrollTop += Math.max(-18,Math.min(18,distance/2));
      const target = document.elementFromPoint(x,y), row = target && previewCodeLine(target);
      if (row?.id && row.closest('pre.code') === drag.preview && row !== drag.current) {
        drag.current = row; this.selectPreviewLines(drag.row,row);
      }
      if (scroll !== this.content.scrollTop && drag.frame === undefined) drag.frame = window.requestAnimationFrame(() => {
        drag.frame = undefined; this.extendPreviewLineSelection(drag);
      });
    }
    endPreviewLineSelection = () => {
      const drag = this.previewLineDrag;
      if (!drag) return;
      this.previewLineDrag = undefined; drag.controller.abort();
      if (drag.frame !== undefined) window.cancelAnimationFrame(drag.frame);
    };
    selectPreviewLines(anchor,focus) {
      const first = anchor.querySelector(codeText), last = focus.querySelector(codeText), selection = window.getSelection();
      if (!first || !last || !selection) return;
      const backward = Boolean(anchor.compareDocumentPosition(focus) & window.Node.DOCUMENT_POSITION_PRECEDING);
      selection.setBaseAndExtent(first,backward ? first.childNodes.length : 0,last,backward ? 0 : last.childNodes.length);
    }
    previewSelectionEdge(scope,end) {
      if (scope.matches('pre.code')) {
        const rows = scope.querySelectorAll('.line:not([hidden])');
        const row = end ? rows[rows.length-1] : rows[0];
        scope = row?.querySelector(codeText) ?? row ?? scope;
      }
      return previewTextEdge(scope,end);
    }
    movePreviewCaret = event => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.target !== this.content) return;
      const motion = previewKeyMotion(event), tab = this.tabs.get(this.activeKey), selection = window.getSelection();
      const scope = tab?.preview?.markdown ?? tab?.preview?.code;
      if (!motion || !selection?.modify || !scope || !this.content.contains(scope) || this.renderedKey !== tab.key) return;
      event.preventDefault();
      const {forward,unit} = motion, extend = event.shiftKey;
      const caret = this.previewCaret?.range;
      let initialized = false;
      if (selection.isCollapsed && caret && scope.contains(caret.startContainer)) {
        if (selection.focusNode !== caret.startContainer || selection.focusOffset !== caret.startOffset) {
          selection.collapse(caret.startContainer,caret.startOffset);
        }
      } else if (!scope.contains(selection.anchorNode) || !scope.contains(selection.focusNode)) {
        const {top,bottom} = this.content.getBoundingClientRect();
        const blocks = scope.matches('pre.code') ? scope.firstElementChild : scope;
        const row = this.previewLine && scope.contains(this.previewLine) && !this.previewLine.hidden ? this.previewLine
          : blocks && nearbyPreviewBlocks(blocks.children,top,bottom).next().value;
        selection.collapse(...(row ? previewTextEdge(row.querySelector(codeText) ?? row,false) : this.previewSelectionEdge(scope,false)));
        initialized = true;
      }
      if (unit === 'documentboundary') {
        const range = tab.preview.sourceRange;
        if (!extend && range && (forward ? range.contextEnd ?? range.end : range.contextStart ?? range.start) !== (forward ? range.total : 1)) {
          if (!event.repeat || !this.sourceLoad) void this.loadPreviewCaretEdge(tab,forward);
          return;
        }
        selection[extend ? 'extend' : 'collapse'](...this.previewSelectionEdge(scope,forward));
      } else if (!initialized || extend || unit === 'lineboundary') {
        selection.modify(extend ? 'extend' : 'move',motion.direction ?? (forward ? 'forward' : 'backward'),unit);
        if (!scope.contains(selection.focusNode)) selection[extend ? 'extend' : 'collapse'](...this.previewSelectionEdge(scope,forward));
      }
      this.syncKeyboardPreviewCaret(selection);
    };
    syncKeyboardPreviewCaret(selection,reveal = true) {
      const range = document.createRange(); range.setStart(selection.focusNode,selection.focusOffset); range.collapse(true);
      const node = selectionElement(range.startContainer), codeLine = node.closest('pre.code .line');
      const text = codeLine?.querySelector(codeText);
      const line = codeLine ?? node.closest(previewCaretBlock) ?? node.closest('.markdown-body');
      const hit = range.getBoundingClientRect(), rect = hit.height ? hit : (text ?? line)?.getBoundingClientRect();
      if (reveal && rect?.height) {
        const view = this.content.getBoundingClientRect(), scroller = this.previewScroll, horizontal = scroller.getBoundingClientRect();
        if (rect.top < view.top) this.content.scrollTop += rect.top-view.top;
        else if (rect.bottom > view.bottom) this.content.scrollTop += rect.bottom-view.bottom;
        const x = hit.height ? hit.left : rect.left;
        if (x < horizontal.left) scroller.scrollLeft += x-horizontal.left;
        else if (x+2 > horizontal.right) scroller.scrollLeft += x+2-horizontal.right;
      }
      this.clearPreviewCaret();
      if (selection.isCollapsed && line) this.setPreviewCaret(line,range,text,text ?? node.closest('code') ?? line,rect?.left,rect?.top);
    }
    placePreviewCaret(event, onPress = false) {
      this.clearPreviewCaret();
      const selection = window.getSelection();
      if (!selection || (!onPress && !selection.isCollapsed) || event.detail > 1 || this.renderedKey !== this.activeKey
        || event.target.closest('button,input,select,textarea,summary,img,svg,.diff-number')) return;
      const codeLine = event.target.closest('.code .line'), pre = event.target.closest('pre.code'), markdown = event.target.closest('.markdown-body');
      if (!pre && !markdown) return;
      const {clientX:x,clientY:y} = event;
      const point = document.caretPositionFromPoint?.(x,y);
      const range = document.createRange();
      if (point) { range.setStart(point.offsetNode,point.offset); range.collapse(true); }
      else {
        const hit = document.caretRangeFromPoint?.(x,y);
        if (hit) { range.setStart(hit.startContainer,hit.startOffset); range.collapse(true); }
      }
      const text = codeLine?.querySelector('.line-text,.diff-text');
      if (text && !text.contains(range.startContainer)) {
        range.selectNodeContents(text);
        range.collapse(x <= text.getBoundingClientRect().left);
      }
      const line = codeLine ?? pre ?? selectionElement(range.startContainer)?.closest(previewCaretBlock);
      if (!line || (!text && (!(pre ?? markdown)?.contains(line) || !line.contains(event.target)))) return;
      // Let the browser position the native selection on mousedown so dragging and double-clicking still work.
      if (!onPress) {
        this.content.focus({preventScroll:true});
        selection.removeAllRanges(); selection.addRange(range);
      }
      this.setPreviewCaret(line,range,text,text ?? event.target.closest('code') ?? line,x,y);
    }
    setPreviewCaret(line,range,text,root,x,y) {
      const tab = this.tabs.get(this.activeKey), codeLine = line.matches('.code .line') ? line : undefined;
      if (tab) tab.focusedLine = codeLine?.id ? '#'+codeLine.id : '';
      this.previewCaret = {line,range,text};
      const offset = previewCaretOffset(root,range);
      if (offset !== undefined) {
        const pair = window.CSS?.highlights && typeof Highlight === 'function' && root.closest('pre,code')
          ? previewBracketRanges(root,text ? codeLine : undefined,offset,x) : undefined;
        if (pair) {
          this.bracketHighlight = new Highlight(...pair);
          this.bracketHighlight.priority = 1;
          CSS.highlights.set(previewBracketHighlight,this.bracketHighlight);
          this.bracketMarks.replaceChildren(...pair.map(range => {
            const mark = element('span',undefined,'workspace-preview-bracket-mark');
            mark.dataset.bracket = range.toString();
            return mark;
          }));
          this.bracketMarks.hidden = false;
          this.caretResize.observe(this.content);
        } else this.previewMatches.word = previewWordAt(root,offset,x,y);
      }
      this.paintPreviewLine(codeLine);
      this.previewMatches.queue();
      line.classList.add('preview-caret-line');
      this.positionPreviewCaret();
      this.caretResize.observe(line);
    }
    positionPreviewCaret() {
      const caret = this.previewCaret;
      if (!caret || this.closest('agentbot-workspace')?.endDrag) return;
      const {line,range,text} = caret, bounds = line.getBoundingClientRect();
      if (!this.content.contains(line) || !bounds.height) { this.clearPreviewCaret(); return; }
      const hit = range.getBoundingClientRect();
      const rect = hit.height ? hit : text?.getBoundingClientRect();
      if (!rect?.height) { this.clearPreviewCaret(); return; }
      const single = text && !this.wrap;
      const height = single ? bounds.height : Math.max(rect.height,parseFloat(getComputedStyle(line).lineHeight) || 0);
      const center = single ? bounds.top+bounds.height/2 : rect.top+rect.height/2;
      const y = center-bounds.top-line.clientTop+line.scrollTop;
      const caretHeight = Math.round(height*.86);
      const left = !hit.height && range.startOffset > 0 ? rect.right : rect.left;
      line.style.setProperty('--preview-caret-x',`${left-bounds.left-line.clientLeft+line.scrollLeft}px`);
      line.style.setProperty('--preview-caret-y',`${y-caretHeight/2}px`);
      line.style.setProperty('--preview-caret-height',`${caretHeight}px`);
      if (!text) {
        line.style.setProperty('--preview-band-y',`${y-height/2}px`);
        line.style.setProperty('--preview-band-height',`${height}px`);
      }
      this.positionPreviewBrackets();
    }
    queuePreviewBracketPosition() {
      if (!this.bracketHighlight || this.bracketFrame !== undefined) return;
      this.bracketFrame = window.requestAnimationFrame(() => {
        this.bracketFrame = undefined;
        this.positionPreviewBrackets();
      });
    }
    positionPreviewBrackets() {
      if (!this.bracketHighlight || this.closest('agentbot-workspace')?.endDrag) return;
      const layer = this.bracketMarks, main = layer.parentElement.getBoundingClientRect();
      const area = this.content.getBoundingClientRect(), scroller = this.previewScroll;
      const code = scroller === this.content ? area : scroller.getBoundingClientRect();
      const left = Math.max(area.left,code.left), right = Math.min(area.right,code.right);
      const marks = [...this.bracketHighlight].map(range => {
        const parent = selectionElement(range.startContainer);
        const page = parent.closest('.workspace-code-page')?.getBoundingClientRect();
        if (page && (page.bottom <= area.top || page.top >= area.bottom)) return;
        const rect = range.getBoundingClientRect();
        if (!rect.width || rect.bottom <= area.top || rect.top >= area.bottom) return;
        const font = getComputedStyle(parent);
        const band = this.wrap ? rect : parent.closest('pre.code .line')?.getBoundingClientRect() ?? rect;
        return {x:(rect.left+rect.right)/2-left,y:band.top+band.height/2-area.top,
          height:rect.height,fontSize:font.fontSize,fontFamily:font.fontFamily,fontStyle:font.fontStyle};
      });
      Object.assign(layer.style,{left:`${left-main.left}px`,top:`${area.top-main.top}px`,width:`${Math.max(0,right-left)}px`,height:`${area.height}px`});
      for (const [index,mark] of [...layer.children].entries()) {
        const position = marks[index];
        if (position) Object.assign(mark.style,{left:`${position.x}px`,top:`${position.y}px`,lineHeight:`${position.height}px`,
          fontSize:position.fontSize,fontFamily:position.fontFamily,fontStyle:position.fontStyle});
        mark.style.visibility = position ? '' : 'hidden';
      }
    }
    clearPreviewCaret(preserveWord = false) {
      if (!preserveWord) this.previewMatches.word = undefined;
      if (this.bracketHighlight) {
        if (CSS.highlights.get(previewBracketHighlight) === this.bracketHighlight) CSS.highlights.delete(previewBracketHighlight);
        this.bracketHighlight = undefined;
        this.bracketMarks.hidden = true; this.bracketMarks.replaceChildren();
        if (this.bracketFrame !== undefined) window.cancelAnimationFrame(this.bracketFrame);
        this.bracketFrame = undefined;
      }
      this.previewMatches.queue();
      const caret = this.previewCaret;
      if (!caret) return;
      this.previewCaret = undefined;
      this.caretResize.disconnect();
      caret.line.classList.remove('preview-caret-line');
      for (const property of ['--preview-caret-x','--preview-caret-y','--preview-caret-height','--preview-band-y','--preview-band-height']) caret.line.style.removeProperty(property);
    }
    directoryApi(directory) {
      const url = new URL(appBase+'/directory',window.location.href);
      if (isLocalDirectory(directory)) url.searchParams.set('local',directory.slice(localDirectoryPrefix.length));
      else { url.searchParams.set('task',this.taskId); url.searchParams.set('directory',directory); }
      return url.href;
    }
    previewApi(source) { return source ? this.directoryApi(source) : this.fileApi; }
    previewRoot(source) {
      return source ? (this.directoryPanel?.directories.find(item => item.id === source)
        ?? this.taskDirectories?.find(item => item.id === source) ?? this.resolvedDirectories.get(source))?.path : this.projectRoot;
    }
    get recentFileStorageKey() {
      return 'agentbot-workspace-recent-files:'+JSON.stringify([this.taskId || '',projectPath(this.projectRoot,this.projectRoot)]);
    }
    readRecentFiles() {
      const history = this.recentFiles ?? stored(this.recentFileStorageKey);
      const entries = Array.isArray(history) ? history : [...this.recentTabs].reverse().map(key => this.tabs.get(key));
      const valid = [];
      for (const item of entries.slice(0,commandPaletteFileLimit)) {
        if (!item || item.mode === 'recorded' || !['file','diff'].includes(item.kind) || (item.source && (!previewSource(item.kind,item.source) || !this.previewRoot(item.source)))
          || !this.previewApi(item.source)) continue;
        try {
          valid.push({path:relativePath(item.path),kind:item.kind,source:item.source,original:item.original === undefined?undefined:relativePath(item.original)});
        } catch {}
      }
      return valid;
    }
    rememberRecentFile({path,kind,source,original}) {
      const root = this.previewRoot(source), key = projectPath(path,root);
      const previous = this.readRecentFiles();
      this.recentFiles = [{path,kind,source,original},...previous.filter(item => item.source !== source || projectPath(item.path,root) !== key)].slice(0,commandPaletteFileLimit);
      put(this.recentFileStorageKey,this.recentFiles);
    }
    get treeApi() { return this.previewApi(this.explorerDirectory); }
    get treeRoot() { return this.directoryPanel?.tabs.find(tab => tab.id === this.explorerDirectory)?.path || this.projectRoot; }
    rangeKey(source) {
      const root = this.previewRoot(source);
      return root ? 'agentbot-workspace-diff-range:'+projectPath(root,root) : undefined;
    }
    rangeFor(source) {
      const key = this.rangeKey(source);
      if (!key) return;
      if (!diffRanges.has(key)) {
        const saved = stored(key);
        diffRanges.set(key,diffRange(storedEndpoint(saved?.start),storedEndpoint(saved?.end)));
      }
      return diffRanges.get(key);
    }
    previewRange(tab) {
      if (!tab.rangePreview || tab.commit || tab.mode !== 'all') return;
      const range = this.rangeFor(tab.source);
      return range?.id ? range : undefined;
    }
    previewBaseline(tab) {
      if (tab?.mode !== 'all' || tab.commit) return;
      return this.previewRange(tab)?.id ?? (tab.kind === 'diff' && tab.followBaseline ? 'HEAD' : undefined);
    }
    syncDiffRange() {
      const bar = this.diffRangeBar, range = this.rangeFor(this.explorerDirectory);
      bar.hidden = this.listMode !== 'changes' || !(range?.start || range?.end);
      if (bar.hidden) { bar.rangeSignature = undefined; bar.replaceChildren(); return; }
      const endpoints = diffSides.map(([side,label]) => {
        const saved = range[side];
        return {side,label,commit:this.gitGraph.state?.rows.get(saved?.id)?.title.commit ?? saved};
      });
      const selectedBranch = this.gitGraph.state?.branch;
      const signature = JSON.stringify([selectedBranch,...endpoints.map(({commit}) => [commit?.id,commit?.refs,commit?.defaultBranch])]);
      if (bar.rangeSignature === signature) return;
      bar.rangeSignature = signature;
      bar.replaceChildren();
      for (const {side,label,commit} of endpoints) {
        if (side === 'end') bar.append(element('span','→','git-diff-arrow'));
        const node = element('span',undefined,'git-diff-endpoint');
        if (commit) {
          node.dataset.diffSide = side;
          node.tabIndex = 0;
          const branch = commitBranch(commit,selectedBranch);
          node.append(element('span',commit.id.slice(0,8),'git-diff-hash'));
          if (branch) node.append(element('span',branch.name,'git-diff-branch'));
          commitTooltip(node,commit);
          node.dataset.tooltip = label+(side === 'start'?'（不含）':'（含）')+' · '+node.dataset.tooltip;
          node.setAttribute('aria-label',[label,commit.id.slice(0,8),branch?.name].filter(Boolean).join(' '));
        } else {
          node.textContent = '待选'+label;
          node.dataset.tooltip = '在 Graph 中右键点击提交，设为 Diff '+label;
        }
        bar.append(node);
      }
      const clear = iconControl('button','close','清除比较范围，显示未提交改动','git-diff-range-clear');
      clear.onclick = () => this.setDiffRange(diffRange());
      bar.append(clear);
    }
    markDiffCommit(side,commit) {
      const {start,end} = this.rangeFor(this.explorerDirectory) ?? {};
      const other = side === 'start' ? end : start;
      const keep = other?.id === commit?.id ? undefined : other;
      this.setDiffRange(side === 'start' ? diffRange(commit,keep) : diffRange(keep,commit));
    }
    setDiffRange(range) {
      const source = this.explorerDirectory, key = this.rangeKey(source);
      if (!key) return;
      diffRanges.set(key,range);
      put(key,range.start || range.end ? {start:range.start,end:range.end} : null);
      this.applyDiffRange(range,true);
    }
    applyDiffRange(range,showChanges) {
      const previous = this.gitGraph.state?.range, key = this.rangeKey(this.explorerDirectory);
      this.gitGraph.syncRange(range);
      this.syncDiffRange();
      if (previous?.id === range.id) return;
      this.saveScroll();
      this.summaryRequest = this.changesSummary = undefined;
      if (showChanges || this.listMode === 'changes') this.projectSearch.cancel();
      const view = this.navigationView('changes');
      view.filterQuery = undefined;
      view.filterNode?.replaceChildren();
      view.scrollTop = view.filterScrollTop = 0;
      void this.loadNavigation('changes');
      if (showChanges && this.listMode !== 'changes') this.selectList('changes');
      const active = this.tabs.get(this.activeKey);
      for (const views of this.views.values()) for (const tab of views.values()) {
        if ((tab.kind !== 'diff' && !tab.rangePreview) || this.rangeKey(tab.source) !== key || tab.commit || tab.mode === 'recorded') continue;
        if (!tab.rangePreview && (!showChanges || !range.id)) continue;
        tab.followBaseline = true;
        tab.rangePreview = !!range.id;
        tab.original = undefined;
        tab.diffScroll = undefined;
        this.setDiffMode(tab,'all');
        if (tab === active) void this.loadTab(tab,true);
      }
    }
    createDirectoryPanel() {
      this.directoryStrip = element('div',undefined,'explorer-directory-tabs');
      const strip = this.directoryStrip;
      strip.hidden = true; strip.setAttribute('role','group'); strip.setAttribute('aria-label','目录标签');
      strip.addEventListener('wheel',scrollStripWheel,{passive:false});
      this.addDirectory = iconControl('button','plus','添加目录','add-explorer-directory');
      this.addDirectory.hidden = true; this.addDirectory.onclick = () => this.showDirectoryChooser(true,true);
      this.locateButton.before(this.directoryStrip,this.addDirectory);
      this.directoryChooser = element('section',undefined,'explorer-directory-chooser');
      this.directoryChooser.hidden = true; this.directoryChooser.setAttribute('aria-label','选择目录');
      const form = element('form',undefined,'explorer-directory-form');
      this.directoryPicker = this.createExplorerAddress(form);
      this.directorySubmit = element('button','打开'); this.directorySubmit.type = 'submit';
      form.append(this.directorySubmit);
      this.directoryError = element('div',undefined,'explorer-directory-error'); this.directoryError.setAttribute('role','status'); this.directoryError.hidden = true;
      this.directoryChoices = element('div',undefined,'explorer-directory-choices');
      this.directoryChooser.append(form,this.directoryError,element('h3','任务关联目录'),this.directoryChoices);
      this.directoryChooser.onkeydown = event => {
        if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing && this.treeApi && !this.directoryPending) {
          event.preventDefault(); this.showDirectoryChooser(false); this.restoreScroll(); this.addDirectory.focus();
        }
      };
      this.revealMessage.before(this.directoryChooser);
    }
    showDirectoryChooser(show, focus = false) {
      if (!this.directoryPanel) return;
      const entering = show && !this.choosingDirectory;
      this.choosingDirectory = show;
      this.directoryChooser.hidden = !show; this.directoryError.hidden = true;
      this.dataset.directoryChooser = String(show);
      for (const button of this.querySelectorAll('.file-list-switch button')) button.disabled = show;
      this.renderDirectoryPanel();
      if (!show) this.directoryPicker.dismiss();
      else if (entering || focus) this.directoryPicker.reset(focus);
    }
    renderDirectoryPanel() {
      if (!this.directoryPanel) return;
      const {tabs,directories} = this.directoryPanel, strip = this.directoryStrip, left = strip.scrollLeft;
      const directoryCount = tabs.length + (this.fileApi ? 1 : 0);
      strip.hidden = directoryCount < 2 && !this.choosingDirectory && this.locatedDirectory !== '';
      this.addDirectory.hidden = Boolean(this.choosingDirectory); strip.replaceChildren();
      this.addDirectory.disabled = Boolean(this.directoryPending);
      this.directorySubmit.disabled = Boolean(this.directoryPending);
      if (strip.hidden) return;
      const appendTab = (directory, selected, action, close) => {
        const row = element('div',undefined,'explorer-directory-tab');
        const button = element('button',directory.name); button.type = 'button';
        if (directory.path) button.dataset.referenceDirectory = directory.path;
        if (directory.path && directory.path !== directory.name) button.dataset.tooltip = directory.path;
        button.setAttribute('aria-pressed',String(selected)); button.disabled = Boolean(this.directoryPending); button.onclick = action;
        row.append(button);
        if (close) {
          const dismiss = iconControl('button','close','关闭 '+directory.name,'close-explorer-directory');
          dismiss.disabled = Boolean(this.directoryPending); dismiss.onclick = close; row.append(dismiss);
        }
        row.classList.toggle('is-active',selected); strip.append(row);
      };
      const activate = directory => {
        if (directory === this.explorerDirectory) { this.showDirectoryChooser(false); this.restoreScroll(); }
        else void this.directoryAction('activate',{directory});
      };
      if (this.fileApi) appendTab({name:this.projectRoot.split(/[\\/]/u).filter(Boolean).at(-1) || '主目录',path:this.projectRoot},
        !this.choosingDirectory && !this.explorerDirectory,() => activate(null));
      for (const tab of tabs) appendTab(tab,!this.choosingDirectory && tab.id === this.explorerDirectory,
        () => activate(tab.id),() => this.directoryAction('close',{directory:tab.id}));
      if (this.choosingDirectory) appendTab({name:'选择目录'},true,() => this.directoryPicker.edit(),
        this.treeApi ? () => { this.showDirectoryChooser(false); this.restoreScroll(); } : undefined);
      strip.scrollLeft = left;
      const active = strip.querySelector('.is-active');
      if (active && active.offsetLeft+active.offsetWidth > strip.scrollLeft+strip.clientWidth) strip.scrollLeft = active.offsetLeft+active.offsetWidth-strip.clientWidth;
      else if (active && active.offsetLeft < strip.scrollLeft) strip.scrollLeft = active.offsetLeft;
      if (!this.choosingDirectory) return;
      const choices = new Map([...directories,...(this.taskDirectories || [])].map(item => [item.id,item]));
      this.directoryChoices.replaceChildren();
      for (const directory of choices.values()) {
        if (!directory.path || projectPath(directory.path,this.projectRoot) === projectPath(this.projectRoot,this.projectRoot)) continue;
        const button = element('button',undefined,'launch-directory'); button.type = 'button';
        button.dataset.referenceDirectory = directory.path;
        button.dataset.tooltip = directory.path; button.dataset.tooltipOverflow = '.launch-directory-path';
        const label = element('span',undefined,'launch-directory-label');
        label.append(element('strong',directory.name),element('span',directory.path,'launch-directory-path'));
        button.append(icon('folder'),label);
        if (tabs.some(tab => tab.id === directory.id)) button.append(element('span','已打开','explorer-directory-open'));
        button.disabled = Boolean(this.directoryPending); button.onclick = () => this.directoryAction('open-recorded',{directory:directory.id});
        this.directoryChoices.append(button);
      }
      if (!this.directoryChoices.childElementCount) this.directoryChoices.append(element('p','暂无关联目录，可输入路径打开。'));
    }
    setDirectoryPanel(panel) {
      if (!panel || !this.directoryStrip) return;
      const app = this.closest('agentbot-workspace');
      const changed = (this.explorerDirectory || null) !== panel.active;
      if (changed && app?.filesPanel === this) { this.saveScroll(); app.persistTrees(); }
      this.directoryPanel = panel;
      if (changed) this.switchExplorerDirectory(panel.active);
      else this.explorerDirectory = panel.active;
      if (!this.treeApi) this.showDirectoryChooser(true);
      else this.renderDirectoryPanel();
    }
    async directoryAction(action,params,quiet = false) {
      if (this.directoryPending) return false;
      const app = this.closest('agentbot-workspace');
      this.directoryPending = true; this.directoryError.hidden = true; this.renderDirectoryPanel();
      try {
        const {preview,...panel} = await app.sessions.fetch('/directory-panel',{body:{task:this.taskId,action,...params}});
        if (!this.isConnected) return false;
        this.setDirectoryPanel(panel);
        if (action === 'open-path') this.directoryPicker.input.value = '';
        if (action !== 'close' || !this.treeApi) this.showDirectoryChooser(!this.treeApi);
        if (preview) this.openFile(preview.entry,'file',undefined,preview.hash,this.activeKey,preview.source);
        this.restoreScroll(); this.queuePersist();
        return true;
      } catch (error) {
        if (!this.isConnected || quiet) return false;
        if (this.choosingDirectory) { this.directoryError.hidden = false; this.directoryError.textContent = error.message; }
        else { this.revealMessage.hidden = false; this.notice(this.revealMessage,error.message); }
        return false;
      } finally {
        this.directoryPending = false;
        if (this.isConnected) this.renderDirectoryPanel();
      }
    }
    switchExplorerDirectory(directory) {
      const app = this.closest('agentbot-workspace'), mode = this.listMode;
      this.explorerDirectory = directory;
      this.dataset.noPrimary = String(!this.treeApi);
      this.projectSearch.cancel();
      clearTimeout(this.syncTimer); this.syncTimer = undefined; this.fileChanges = undefined;
      clearTimeout(this.warmTimer); this.warmTimer = undefined;
      this.liveReady = false; this.usedDirectoryCache = false; this.summaryRequest = this.changesSummary = undefined;
      this.revealing = this.pendingFilterTarget = this.pendingTreeTarget = undefined;
      this.locatedDirectory = undefined;
      this.locateButton.removeAttribute('aria-busy'); this.revealMessage.hidden = true;
      this.clearRevealToast();
      for (const view of this.navigationViews.values()) {
        view.generation = ++this.navigationSequence;
        for (const observer of view.observers) observer.disconnect();
      }
      const node = this.navigation.cloneNode(false); this.showNavigation(node);
      this.navigationViews = new Map([[mode,this.createNavigationView(node)]]);
      this.listScrollTop = 0; this.search.value = ''; this.applyChangesMetadata({totalChanges:0});
      if (!this.activeKey && this.directoryPanel) this.showExplorerEmpty();
      if (app?.filesPanel !== this) return;
      app.initTreeStorage(this.treeRoot,this.taskId);
      this.restoreTrees(app.treeStates);
      const view = this.navigationView(mode);
      this.listScrollTop = view.listScrollTop;
      this.selectList(mode,false);
      if (this.treeApi && mode !== 'changes') void this.updateChangesCount();
      this.updateCurrentFile();
      app.watchFiles(this);
    }
    showExplorerEmpty() {
      this.content.replaceChildren(element('div',this.treeApi?'选择一个文件或改动。':'此任务没有可浏览的目录。','content-empty'));
    }
    disconnectedCallback() {
      this.closeExplorerPreview();
      this.clearRevealToast();
      this.gitGraph.state?.controller.abort();
      this.gitGraph.closeBranches();
      this.cancelSourceWindow();
      this.fileFind.close();
      document.removeEventListener('selectionchange',this.previewSelectionChanged);
      document.removeEventListener('copy',this.copyPreviewWord);
      this.endPreviewLineSelection();
      this.clearPreviewCaret();
      this.previewMatches.disconnect();
      this.removeEventListener('click',this.keepTreeRow,true);
      this.removeEventListener('mousedown',this.startTreeToggle,true);
      this.removeEventListener('keydown',this.clearTreePointerFocus,true);
      this.removeEventListener('scroll',this.trimTreeScroll,true);
      this.directoryPicker?.dismiss();
      this.disposeAddressPicker(); window.removeEventListener('resize',this.diffResize);
      window.removeEventListener('keydown',this.terminalPanelShortcut);
      window.removeEventListener('message',this.bindHtmlLinks);
      this.htmlLinks?.close();
      this.endTerminalResize?.();
      this.terminalPanelSize.disconnect();
      for (const tab of this.panelTabs.values()) tab.controller?.abort();
      this.projectSearch.destroy();
      this.tabResize.disconnect();
      for (const controller of this.controllers) controller.abort();
      this.controllers.clear();
      for (const view of this.navigationViews.values()) for (const observer of view.observers) observer.disconnect();
      for (const key of this.views.keys()) this.closeViews(key);
      this.tabs.clear(); this.pinnedTabs.clear();
      clearTimeout(this.syncTimer); clearTimeout(this.warmTimer);
    }
    navigate(action, replace = false) {
      const app = this.closest('agentbot-workspace');
      if (app?.filesPanel === this) app.navigate(action,replace);
    }
    queuePersist() { const app = this.closest('agentbot-workspace'); if (app?.filesPanel === this) app.queuePersist(); }
    pathKey(value) { return projectPath(value,this.treeRoot); }
    visibleFileRows(scope) {
      return [...scope.querySelectorAll('[data-file-path]')].filter(row => !row.disabled &&
        !row.closest('details[data-directory]:not([open]),details[data-filter-directory]:not([open])'));
    }
    clearFileSelection() {
      const scope = this.fileSelection?.scope;
      if (!scope) return;
      if (scope.classList.contains('has-file-selection')) {
        for (const row of scope.querySelectorAll('[data-file-path][aria-pressed]')) row.removeAttribute('aria-pressed');
        scope.classList.remove('has-file-selection');
      }
      this.fileSelection = undefined;
    }
    selectFileRow(row,event) {
      const scope = row.closest('.navigation-tree,.project-results');
      if (!scope) return false;
      const path = row.dataset.filePath, toggle = event.ctrlKey || event.metaKey;
      if (!toggle && !event.shiftKey) {
        const text = window.getSelection();
        if (event.detail > 0 && text && !text.isCollapsed && text.containsNode(row,true)) return true;
        this.clearFileSelection();
        this.fileSelection = {scope,anchor:path,paths:new Set([path])};
        return false;
      }
      event.preventDefault();
      if (scope !== this.fileSelection?.scope) this.clearFileSelection();
      const selection = this.fileSelection ??= {scope,paths:new Set()};
      if (event.shiftKey) {
        const rows = this.visibleFileRows(scope);
        const to = rows.indexOf(row);
        if (to < 0) return true;
        const anchor = rows.find(item => item.dataset.filePath === selection.anchor)
          || rows.find(item => item.classList.contains('is-current-file')) || row;
        selection.anchor = anchor.dataset.filePath;
        const from = rows.indexOf(anchor);
        if (!toggle) selection.paths.clear();
        for (let i = Math.min(from,to); i <= Math.max(from,to); i++) selection.paths.add(rows[i].dataset.filePath);
      } else {
        selection.anchor = path;
        if (!selection.paths.delete(path)) selection.paths.add(path);
      }
      this.paintFileSelection();
      row.focus({preventScroll:true});
      return true;
    }
    paintFileSelection() {
      const {scope,paths} = this.fileSelection;
      if (!scope.isConnected) { this.clearFileSelection(); return; }
      scope.classList.toggle('has-file-selection',paths.size > 0);
      for (const row of scope.querySelectorAll('[data-file-path]')) {
        if (paths.has(row.dataset.filePath)) row.setAttribute('aria-pressed','true');
        else row.removeAttribute('aria-pressed');
      }
    }
    contextFileRows(row) {
      const selection = this.fileSelection;
      if (!selection?.scope.contains(row) || !selection.paths.has(row.dataset.filePath)) {
        this.clearFileSelection();
        return [row];
      }
      if (selection.paths.size === 1) return [row];
      return this.visibleFileRows(selection.scope).filter(item => selection.paths.has(item.dataset.filePath));
    }
    startTreeToggle = event => {
      if (event.button !== 0) return;
      if ((event.shiftKey || event.ctrlKey || event.metaKey) && event.target.closest('.file-navigation [data-file-path]')) {
        event.preventDefault();
        return;
      }
      const summary = event.target.closest('summary'); if (!summary || !this.navigation.contains(summary)) return;
      this.clearTreePointerFocus(); summary.classList.add('is-pointer-focused');
      summary.focus({preventScroll:true}); event.preventDefault();
    };
    clearTreePointerFocus = event => {
      if (event?.key === 'Escape' && event.target.closest('.file-navigation') && this.fileSelection) {
        this.clearFileSelection();
        event.preventDefault(); event.stopPropagation();
        return;
      }
      if (event && !['Tab','Enter',' ','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
      for (const summary of this.navigation.querySelectorAll('summary.is-pointer-focused')) summary.classList.remove('is-pointer-focused');
    };
    keepTreeRow = event => {
      if (event.target.matches('.file-navigation,.navigation-tree,.project-results')) this.clearFileSelection();
      const summary = event.target.closest('summary'); if (!summary || !this.navigation.contains(summary)) return;
      this.reserveTreeScroll(this.navigation.scrollTop);
    };
    trimTreeScroll = event => {
      if (event.target !== this.navigation) return;
      this.reserveTreeScroll(this.navigation.scrollTop);
      if (this.liveReady) this.resumeDirtyDirectories();
    };
    reserveTreeScroll(top) {
      const navigation = this.navigation; if (!navigation.clientHeight) return;
      const tree = navigation.querySelector(':scope > .navigation-tree');
      if (tree) tree.style.minHeight = top > 0 ? 'calc(100% + '+top+'px)' : '';
    }
    createNavigationView(node) {
      const search = this.projectSearch;
      return {
        node,scrollTop:0,pending:0,ready:false,expanded:new Set(),pages:new Map(),restorePages:new Map(),observers:new Set(),directories:new Map(),
        get query() { return search.query; },
        get activeQuery() { return search.options.browsing ? '' : search.query; },
        get resultsNode() { return this.filterNode ??= this.node.cloneNode(false); },
        get listScrollTop() { return (this.activeQuery ? this.filterScrollTop : this.scrollTop) || 0; }
      };
    }
    navigationView(mode) {
      let view = this.navigationViews.get(mode);
      if (!view) { view = this.createNavigationView(this.navigation.cloneNode(false)); this.navigationViews.set(mode,view); }
      return view;
    }
    restoreTrees(trees,selectedMode = this.listMode) {
      const selected = trees[selectedMode];
      this.projectSearch.query = selected?.query || '';
      this.projectSearch.options = {...selected?.searchOptions};
      this.projectSearch.waitForEnter = false;
      for (const mode of ['files','changes']) {
        const saved = trees[mode], view = this.navigationViews.get(mode) || (saved ? this.navigationView(mode) : undefined); if (!view) continue;
        const expanded = new Set(saved?.expanded || []);
        const changed = [...view.expanded].some(path => !expanded.has(path)) || [...expanded].some(path => !view.expanded.has(path));
        const pages = new Map(conserveData() ? [] : saved?.pages || []), needsPages = [...pages].some(([entry,count]) => count > (view.pages.get(entry) || 0));
        view.expanded = expanded; view.restorePages = pages; view.scrollTop = saved?.scrollTop || 0;
        const results = saved?.query === view.query ? saved : undefined;
        view.filterQuery = undefined;
        view.filterScrollTop = results?.filterScrollTop || 0; view.filterCollapsed = new Set(results?.filterCollapsed || []);
        for (const details of view.node.querySelectorAll('details[data-directory]')) details.open = expanded.has(details.dataset.directory);
        for (const details of view.filterNode?.querySelectorAll('details[data-filter-directory]') || []) details.open = !view.filterCollapsed.has(details.dataset.filterDirectory);
        if (view.ready && (changed || needsPages)) this.loadNavigation(mode);
      }
    }
    showNavigation(node) {
      const visible = this.outgoingTree?.node || this.navigation;
      if (visible !== node) { this.clearFileSelection(); visible.replaceWith(node); }
      this.outgoingTree = undefined;
      this.navigation = node;
    }
    selectList(mode, record = true) {
      const apply = () => {
        if (mode === this.listMode) {
          this.gitGraph.sync();
          this.syncDiffRange();
          const view = this.navigationView(mode), node = view.activeQuery ? view.resultsNode : view.node;
          if (this.navigation !== node) this.showNavigation(node);
          this.projectSearch.sync(); this.search.value = view.query || ''; if (view.activeQuery && view.filterQuery !== view.query) this.filterNavigation(mode);
          if (this.treeApi && !view.ready && !view.pending) this.loadNavigation(mode);
          return;
        }
        this.saveScroll(); const previous = this.navigationViews.get(this.listMode);
        if (!previous.activeQuery) previous.scrollTop = this.listScrollTop;
        this.projectSearch.cancel();
        const view = this.navigationView(mode);
        const node = view.activeQuery ? view.resultsNode : view.node;
        if (this.treeApi && !view.activeQuery && !view.ready && previous.ready && this.navigation === previous.node) {
          this.outgoingTree = previous;
          this.navigation = node;
        } else this.showNavigation(node);
        this.listMode = mode; this.projectSearch.sync(); this.search.value = view.query || '';
        this.gitGraph.sync();
        this.syncDiffRange();
        if (view.activeQuery && view.filterQuery !== view.query) void this.projectSearch.run(mode,false,previous);
        else if (view.activeQuery) this.projectSearch.restorePaths(node,previous);
        this.navigationGeneration = view.generation; this.listScrollTop = view.listScrollTop;
        if (!this.hasAttribute('data-explorer-preview')) this.dataset.view = 'list';
        for (const button of this.querySelectorAll('[data-list]')) button.setAttribute('aria-pressed',String(button.dataset.list === mode));
        if (this.treeApi && !view.ready && !view.pending) this.loadNavigation(); this.restoreScroll(); this.syncFrames();
        if (view.needsSync) this.queueFileSync({reset:true});
        this.updateCurrentFile();
      };
      if (record) this.navigate(apply); else apply();
    }
    async request(api, params = {}, controller = new AbortController(), conditional, onEtag, base = this.fileApi, signal) {
      if (!base) throw new Error('此任务没有可浏览的项目目录。');
      const url = new URL(base); url.searchParams.set('api',api);
      for (const [key,value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(key,String(value));
      this.controllers.add(controller);
      const abort = () => controller.abort();
      if (signal?.aborted) abort(); else signal?.addEventListener('abort',abort,{once:true});
      const timer = api === 'find' ? undefined : setTimeout(() => controller.abort(),15000);
      try {
        const response = await workspaceClient.fetch(url,{signal:controller.signal,credentials:'same-origin',cache:'no-store',
          ...(conditional?.etag?{headers:{'if-none-match':conditional.etag}}:{})});
        if (response.status === 304 && conditional) { onEtag?.(conditional.etag); return conditional.data; }
        let data;
        try { data = await response.json(); }
        catch { throw new Error('服务器返回无效 JSON（HTTP '+response.status+'）'); }
        if (!response.ok) throw Object.assign(new Error(data.error || '读取失败（HTTP '+response.status+'）'),{status:response.status});
        onEtag?.(response.headers?.get('etag') || undefined);
        return data;
      } catch (error) {
        if (error.name === 'AbortError') throw new Error('读取超时，请重试。');
        if (error.name === 'TypeError') throw new Error('网络不可用：'+error.message);
        throw error;
      } finally { clearTimeout(timer); signal?.removeEventListener('abort',abort); this.controllers.delete(controller); }
    }
    requestTree(api, params, controller, conditional, onEtag) {
      const baseline = ['changes','changes-summary'].includes(api) ? this.rangeFor(this.explorerDirectory)?.id : undefined;
      return this.request(api,baseline?{...params,baseline}:params,controller,conditional,onEtag,this.treeApi);
    }
    notice(container, text, retry) {
      const message = element('div',text,'navigation-message'+(retry?' error':'')); container.replaceChildren(message);
      const preview = container === this.content, reveal = container === this.revealMessage;
      if (retry) {
        const button = iconControl('button','refresh','重试'); button.onclick = retry;
        (preview || reveal ? message : container).append(button);
      }
      if (preview || reveal) addNoticeClose(message,preview ? this.content : this.locateButton,
        reveal ? () => { container.hidden = true; } : undefined);
    }
    async updateChangesCount() {
      if (conserveData()) { await this.updateChangesSummary(); return; }
      const view = this.navigationView('changes');
      try {
        const cached = this.cachedDirectory('changes','',0);
        const data = cached?.data || await this.requestTree('changes',{prefetch:1});
        if (this.navigationViews.get('changes') !== view) return;
        if (cached) this.recheckCachedDirectory(cached,'');
        if (!this.isConnected || view.ready || view.pending) return;
        if (!cached && Array.isArray(data.preloaded)) {
          const app = this.closest('agentbot-workspace');
          app.directoryCache.set(this.directoryKey('changes','',0),data); app.scheduleCacheSave();
        }
        this.applyChangesMetadata(data);
      } catch (error) {
        if (this.isConnected && this.navigationViews.get('changes') === view && !view.ready && !view.pending) this.showChangesCountError(error);
      }
    }
    updateChangesSummary() {
      if (this.summaryRequest) return this.summaryRequest;
      let etag;
      const pending = this.requestTree('changes-summary',{},undefined,this.changesSummary,value => { etag = value; })
        .then(data => {
          if (this.summaryRequest === pending && this.isConnected && this.listMode !== 'changes') {
            this.changesSummary = {data,etag}; this.applyChangesMetadata(data);
          }
        }).catch(error => { if (this.summaryRequest === pending && this.isConnected && !this.changesSummary && this.listMode !== 'changes') this.showChangesCountError(error); })
        .finally(() => { if (this.summaryRequest === pending) this.summaryRequest = undefined; });
      this.summaryRequest = pending;
      return pending;
    }
    directoryKey(mode,entry,page) {
      const baseline = mode === 'changes' ? this.rangeFor(this.explorerDirectory)?.id : undefined;
      return JSON.stringify([this.treeApi,mode,entry,page,...(baseline?[baseline]:[])]);
    }
    cachedDirectory(mode,entry,page) {
      return this.closest('agentbot-workspace').directoryCache.get(this.directoryKey(mode,entry,page));
    }
    recheckCachedDirectory(cached,entry) {
      if (!this.liveReady) { this.usedDirectoryCache = true; return; }
      if (cached.at < (this.lastFileChange || 0) || Date.now()-cached.at > 15_000) this.queueFileSync(entry?{paths:[entry]}:{reset:true});
    }
    fetchDirectory(mode,entry,page,force = false) {
      const key = this.directoryKey(mode,entry,page), app = this.closest('agentbot-workspace');
      this.directoryReads ??= new Map();
      if (!force && this.directoryReads.has(key)) return this.directoryReads.get(key);
      let etag;
      const lean = conserveData(), cached = this.cachedDirectory(mode,entry,page);
      const conditional = lean && cached?.data.preloaded ? undefined : cached;
      const pending = this.requestTree(mode === 'changes'?'changes':'tree',
        {entry,page,prefetch:!lean && !entry && page === 0?1:undefined,refresh:force?1:undefined},undefined,conditional,value => { etag = value; })
        .then(data => {
          if (this.directoryReads.get(key) === pending && this.isConnected && data.page === page && Array.isArray(data.entries)) {
            app.directoryCache.set(key,data,Date.now(),etag); app.scheduleCacheSave();
          }
          return data;
        }).finally(() => { if (this.directoryReads.get(key) === pending) this.directoryReads.delete(key); });
      this.directoryReads.set(key,pending);
      return pending;
    }
    showChangesCountError(error) {
      const button = this.querySelector('[data-list=changes]');
      const count = button.querySelector('.count-badge'); count.textContent = '!'; count.hidden = false;
      button.dataset.tooltip = '读取未提交改动失败：'+error.message; button.setAttribute('aria-label',button.dataset.tooltip);
    }
    applyChangesMetadata(data) {
      const button = this.querySelector('[data-list=changes]'), count = button.querySelector('.count-badge');
      count.textContent = String(data.totalChanges); count.hidden = data.totalChanges === 0;
      const label = this.rangeFor(this.explorerDirectory)?.id ? '提交间改动' : '未提交改动';
      button.dataset.tooltip = label+'，'+data.totalChanges+' 个'+(data.notice?' · '+data.notice:''); button.setAttribute('aria-label',button.dataset.tooltip);
      this.gitGraph.updateCurrentBranch(data.branch);
      this.dispatchEvent(new CustomEvent('workspace-status',{bubbles:true,detail:{label:data.branch || data.notice || '只读工作台',repository:data.repository === true}}));
    }
    cacheMetadata(view, data) {
      if (!Array.isArray(data.preloaded)) { view.preloaded = view.directoryCache = undefined; return; }
      view.preloaded = data.preloaded; view.directoryCache = new Map([['',[]]]);
      for (const item of data.preloaded) {
        const parent = item.path.includes('/')?item.path.slice(0,item.path.lastIndexOf('/')):'';
        if (!view.directoryCache.has(parent)) view.directoryCache.set(parent,[]); view.directoryCache.get(parent).push(item);
        if (item.directory && !view.directoryCache.has(item.path)) view.directoryCache.set(item.path,[]);
      }
      for (const [entry,items] of view.directoryCache) view.directoryCache.set(entry,{...data,preloaded:undefined,entries:items.sort((a,b) => Number(b.directory)-Number(a.directory) || a.name.localeCompare(b.name,undefined,{numeric:true})),total:items.length,page:0,totalPages:1});
    }
    createFileButton(item, mode, button = element('button')) {
      const changed = mode === 'changes';
      button.className = changed ? 'change-file' : 'tree-file';
      button.dataset.filePath = item.path;
      if (item.originalPath) button.dataset.originalPath = item.originalPath;
      else delete button.dataset.originalPath;
      const name = element('span',item.name,changed?'tree-file-name change-name':'tree-file-name');
      button.replaceChildren(button.firstElementChild || fileIcon(item.path),name);
      const title = item.originalPath ? item.originalPath+' → '+item.path : item.path;
      button.dataset.tooltip = item.error || title; button.disabled = item.blocked;
      if (!item.error && !item.originalPath) button.dataset.tooltipOverflow = ':scope > span:first-of-type';
      if (item.ignored) { button.classList.add('is-git-ignored'); button.setAttribute('aria-label',title+' · Git 已忽略'); }
      const status = gitStatus(item,changed && this.rangeFor(this.explorerDirectory)?.id);
      if (status) {
        name.dataset.gitStatus = status.textContent;
        const stats = lineStats(item), metadata = element('span',undefined,'tree-git-meta');
        metadata.append(stats,status); button.setAttribute('aria-label',title+' · '+status.dataset.tooltip+' · '+stats.dataset.tooltip); button.append(metadata);
      }
      button.onclick = event => {
        if (this.selectFileRow(button,event)) return;
        this.openListFile(item.path,mode,item.originalPath,undefined,this.activeKey);
      }; return button;
    }
    updateCurrentFile() {
      if (this.fileSelection?.scope.classList.contains('has-file-selection')) this.paintFileSelection();
      const tab = this.tabs.get(this.activeKey);
      const hasFile = tab && ['file','diff'].includes(tab.kind) && !absoluteFilePath(tab.path);
      const path = hasFile && tab.source === (this.explorerDirectory || undefined) ? tab.path : undefined;
      const currentPath = this.pathKey(path);
      this.locateButton.disabled = !hasFile || this.revealing || (!path && !this.previewRoot(tab.source));
      for (const [mode,view] of this.navigationViews) for (const node of [view.node,view.filterNode]) if (node) {
        const directory = mode === 'files' ? this.pathKey(this.locatedDirectory) : undefined;
        for (const button of node.querySelectorAll('[data-file-path]')) {
          const active = directory === undefined && this.pathKey(button.dataset.filePath) === currentPath;
          button.classList.toggle('is-current-file',active);
          if (active) button.setAttribute('aria-current','true'); else button.removeAttribute('aria-current');
        }
        for (const details of node.querySelectorAll('details[data-directory],details[data-filter-directory]')) {
          const entry = this.pathKey(details.dataset.directory ?? details.dataset.filterDirectory);
          const summary = details.firstElementChild, selected = directory === entry;
          summary.classList.toggle('is-current-file',selected);
          if (selected) summary.setAttribute('aria-current','true'); else summary.removeAttribute('aria-current');
          details.classList.toggle('is-current-path',Boolean((directory ?? currentPath)?.startsWith(entry+'/')));
        }
      }
      this.gitGraph.updateCurrentFile(path ? tab : undefined);
    }
    async revealCurrentFile(keepView = false, replacePending = false, switchDirectory = !keepView) {
      const tab = this.tabs.get(this.activeKey);
      if ((this.revealing && !replacePending) || !tab || absoluteFilePath(tab.path) || !['file','diff'].includes(tab.kind)) return;
      if (!keepView) { this.clearRevealToast(); this.clearLocatedDirectory(); }
      if (tab.source !== (this.explorerDirectory || undefined)) {
        if (!switchDirectory || !this.directoryPanel || isLocalDirectory(tab.source) || !this.previewRoot(tab.source)) {
          if (!keepView) this.showRevealFailure(tab,'文件所在的目录未在列表中打开。');
          return;
        }
        const open = tab.source && !this.directoryPanel.tabs.some(directory => directory.id === tab.source);
        const selected = await this.directoryAction(open?'open-recorded':'activate',{directory:tab.source || null},!keepView);
        if (!selected && !keepView && this.tabs.get(this.activeKey) === tab && this.isConnected) this.showRevealFailure(tab,'无法打开文件所在的目录。');
        if (!selected || this.hidden || this.tabs.get(this.activeKey) !== tab) return;
        if (keepView) this.navigate(() => this.prepareAddressFile(),true);
      }
      let mode = this.listMode;
      if (keepView && this.navigationView(mode).activeQuery) { this.pendingFilterTarget = {key:tab.key,mode,path:tab.path,query:this.navigationView(mode).query}; this.revealFilteredFile(); return; }
      const reveal = this.revealing = {}, directory = this.explorerDirectory, app = this.closest('agentbot-workspace');
      const pane = app.dataset.pane, presentation = this.dataset.view, filter = this.navigationView(mode).activeQuery;
      this.locateButton.setAttribute('aria-busy','true'); this.updateCurrentFile();
      const current = () => this.isConnected && this.revealing === reveal && this.tabs.get(this.activeKey) === tab
        && this.explorerDirectory === directory && this.listMode === mode && app.dataset.pane === pane
        && this.dataset.view === presentation && this.navigationView(mode).activeQuery === filter;
      try {
        const modes = keepView ? [mode] : [mode,mode === 'files'?'changes':'files'];
        let failure;
        for (const candidate of modes) {
          const view = this.navigationView(candidate);
          try {
            if (!keepView && view.failures?.size) await this.loadNavigation(candidate,true);
            else if (!view.ready && !view.pending) void this.loadNavigation(candidate);
            await view.loading;
            if (!current()) return;
            const generation = view.generation;
            const target = await this.findTreeEntry(view,tab.path,() => current() && view.generation === generation);
            if (!current() || view.generation !== generation || target === null) return;
            if (!target) continue;
            if (!keepView) this.showLocatedList(candidate);
            this.updateCurrentFile();
            this.pendingTreeTarget = {key:tab.key,mode:candidate,node:target}; this.centerTreeTarget();
            if (!keepView) target.focus({preventScroll:true});
            this.saveScroll(); this.queuePersist();
            return;
          } catch (error) { failure ??= error.message; }
        }
        if (keepView || !current()) return;
        if (tab.commit) {
          this.showLocatedList(mode);
          const target = await this.gitGraph.findCommitFile(tab);
          if (!this.isConnected || this.revealing !== reveal || this.tabs.get(this.activeKey) !== tab || this.listMode !== mode || app.dataset.pane !== 'files') return;
          if (target && this.gitGraph.body.contains(target)) {
            for (let parent = target.closest('details'); parent; parent = parent.parentElement.closest('details')) parent.open = true;
            const body = this.gitGraph.body, row = target.getBoundingClientRect();
            body.scrollTop += row.top-body.getBoundingClientRect().top-(body.clientHeight-row.height)/2;
            this.updateCurrentFile(); target.focus({preventScroll:true});
            return;
          }
        }
        this.showRevealFailure(tab,failure || '文件不在当前目录的文件或 Diff 列表中。');
      } finally {
        if (this.revealing === reveal) {
          this.revealing = undefined;
          if (this.isConnected) { this.locateButton.removeAttribute('aria-busy'); this.updateCurrentFile(); }
        }
      }
    }
    async findTreeEntry(view,path,current,directory = false) {
      const find = async (container,key) => {
        let previous;
        while (current()) {
          const pending = container?.loading;
          if (previous !== pending) { await pending; previous = pending; continue; }
          const rows = [...(container?.children ?? [])];
          const match = rows.find(node => this.pathKey(node.dataset.directory ?? node.dataset.filePath) === key);
          if (match) return match;
          const continuation = rows.find(node => node.classList.contains('navigation-continuation'));
          if (!continuation) {
            const error = container?.querySelector('.navigation-message.error');
            if (error) throw new Error(error.firstChild?.textContent || error.textContent);
            return;
          }
          const loaded = continuation.loadNext();
          if (!loaded) return;
          await loaded;
        }
      };
      const key = this.pathKey(path), parts = key.split('/');
      let container = view.node.firstElementChild;
      for (let index = 1; index < parts.length; index++) {
        const directory = await find(container,parts.slice(0,index).join('/'));
        if (!directory?.dataset.directory || !current()) return;
        if (directory.firstElementChild.hasAttribute('aria-disabled')) throw new Error(directory.textContent);
        view.expanded.add(directory.dataset.directory); directory.open = true;
        await directory.loadChildren();
        if (!directory.open) return null;
        if (!current()) return;
        container = directory.lastElementChild;
      }
      const target = await find(container,key);
      if (!target?.dataset[directory?'directory':'filePath'] || !current()) return;
      const row = directory ? target.firstElementChild : target;
      if (!treeRowAncestorsOpen(row)) return null;
      if (target.disabled || target.blocked) throw new Error(row.dataset.tooltip);
      return row;
    }
    showLocatedList(mode) {
      const app = this.closest('agentbot-workspace');
      this.navigate(() => {
        const presentation = this.dataset.view;
        this.selectList(mode,false);
        this.projectSearch.browse(true,false);
        app.selectPane('files');
        if (narrowFileLayout() || this.dataset.specialTab === 'true') this.showList();
        else this.dataset.view = presentation;
        if (app.panelCollapsed('explorer')) { app.setPanelCollapsed('explorer',false); app.applyLayout(); }
      });
    }
    clearLocatedDirectory() {
      if (this.locatedDirectory === undefined) return;
      this.locatedDirectory = this.pendingTreeTarget = undefined;
      this.renderDirectoryPanel(); this.updateCurrentFile();
    }
    clearRevealToast() {
      clearTimeout(this.revealToastTimer);
      this.revealToastTimer = undefined;
      this.revealToast.hidden = true;
      this.revealToast.replaceChildren();
    }
    showRevealFailure(tab,message) {
      if (narrowFileLayout() && this.dataset.view !== 'content') {
        this.navigate(() => { this.saveScroll(); this.dataset.view = 'content'; this.restoreScroll(); this.syncFrames(); });
      }
      this.clearRevealToast();
      const suffix = (tab.hash || '').replace(/^#L(\d+)$/u,':$1');
      const label = element('strong','定位失败'), location = element('span',tab.path+suffix,'workspace-reveal-location');
      this.revealToast.append(label,location,element('span',message));
      this.revealToast.hidden = false;
      this.revealToastTimer = setTimeout(() => this.clearRevealToast(),3000);
    }
    centerTreeTarget() {
      const target = this.pendingTreeTarget; if (!target) return;
      if (target.key !== this.activeKey || target.mode !== this.listMode || !this.navigation.contains(target.node)) { this.pendingTreeTarget = undefined; return; }
      if (this.navigation.clientHeight <= 0) return;
      if (!treeRowAncestorsOpen(target.node)) { this.pendingTreeTarget = undefined; return; }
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
    setFilter(query,immediate = false,scope = false) {
      const view = this.navigationView(this.listMode);
      this.clearFileSelection();
      if (!view.activeQuery) this.saveScroll();
      this.projectSearch.cancel();
      const options = this.projectSearch.options, content = options.content;
      if (options.browsing) { options.browsing = false; this.projectSearch.sync(); }
      this.projectSearch.query = content && query.trim() ? query : query.trim();
      this.projectSearch.waitForEnter = content && view.query.length === 1 && !immediate;
      for (const list of this.navigationViews.values()) {
        list.filterQuery = undefined;
        list.filterScrollTop = 0; list.filterCollapsed = new Set();
      }
      if (!view.query) {
        this.showNavigation(view.node);
        this.navigation.scrollTop = view.scrollTop; this.listScrollTop = view.scrollTop;
        if (this.liveReady) this.resumeDirtyDirectories();
      } else {
        const node = view.resultsNode;
        this.showNavigation(node);
        node.scrollTop = this.listScrollTop = 0;
        if (immediate || this.projectSearch.waitForEnter) void this.filterNavigation(this.listMode);
        else {
          node.replaceChildren(this.projectSearch.resultBar(this.listMode,element('span','正在搜索…')));
          this.searchTimer = setTimeout(() => this.filterNavigation(this.listMode),content || scope ? 400 : 120);
        }
      }
      this.queuePersist();
    }
    filterNavigation(mode,background = false) { return this.projectSearch.run(mode,background); }
    refreshFiles() {
      this.saveScroll();
      void this.loadNavigation(this.listMode,true);
      const tab = this.tabs.get(this.activeKey);
      if (tab) void this.loadTab(tab,true);
    }
    async loadNavigation(mode = this.listMode, refresh = false) {
      const view = this.navigationView(mode);
      if (refresh && view.ready) { await this.refreshTree(mode,{reset:true},true); return; }
      const generation = ++this.navigationSequence;
      if (mode === this.listMode) this.navigationGeneration = generation;
      for (const details of view.node.querySelectorAll('details[data-directory]')) {
        if (details.open) view.expanded.add(details.dataset.directory); else view.expanded.delete(details.dataset.directory);
      }
      for (const observer of view.observers) observer.disconnect(); view.observers.clear();
      if (!view.restorePages.size) view.restorePages = new Map(view.pages); view.pages.clear();
      view.generation = generation; view.ready = false;
      view.preloaded = view.directoryCache = undefined; view.directories.clear(); view.failures = new Set();
      view.node.setAttribute('aria-label',mode === 'changes'?(this.rangeFor(this.explorerDirectory)?.id?'提交间改动目录树':'未提交改动目录树'):'项目文件');
      const list = element('div',undefined,'navigation-tree'); view.node.replaceChildren(list);
      view.loading = this.loadDirectory(list,'',0,generation,mode,false,refresh); await view.loading;
      if (this.isConnected && generation === view.generation) {
        view.ready = true;
        if (view.activeQuery && view.filterQuery !== view.query && !this.searchController) this.filterNavigation(mode);
        if (this.navigation === view.node) { this.listScrollTop = view.scrollTop; this.restoreScroll(); }
        this.warmDirectories();
      }
    }
    expandSingleDirectory(container) {
      let parent = container.closest('details');
      while (parent) { if (!parent.open) return; parent = parent.parentElement.closest('details'); }
      return container.expandSingle?.();
    }
    loadDirectory(container,entry,page,generation,mode,expandChain = false,force = false) {
      const pending = this.readDirectory(container,entry,page,generation,mode,expandChain,force);
      container.loading = pending; return pending;
    }
    async readDirectory(container,entry,page,generation,mode,expandChain,force) {
      const view = this.navigationView(mode), rootPage = !entry && page === 0;
      const directory = container.directoryState ??= {container,entry,records:[],rows:new Map(),pending:0};
      view.directories.set(entry,directory); view.pending++; directory.pending++;
      const current = () => this.isConnected && generation === view.generation && view.directories.get(entry) === directory;
      let loading;
      const timer = setTimeout(() => {
        if (!current() || directory.rows.size) return;
        loading = element('div','正在读取…','navigation-message'); loading.setAttribute('role','status'); container.append(loading);
      },250);
      try {
        const preloaded = !force && page === 0 && view.directoryCache?.get(entry);
        const cached = !force && !preloaded && this.cachedDirectory(mode,entry,page);
        const data = preloaded || cached?.data || await this.fetchDirectory(mode,entry,page,force);
        if (!current()) return;
        if (data.page !== page) throw new Error('目录内容发生变化，请刷新后重试。');
        if (cached) this.recheckCachedDirectory(cached,entry);
        if (rootPage) this.cacheMetadata(view,data);
        directory.records[page] = rootPage && view.directoryCache ? view.directoryCache.get('') : data;
        view.failures.delete(entry);
        const next = page+1, restore = next < data.totalPages && next < (view.restorePages.get(entry) || 1)
          && (!conserveData() || Boolean(this.cachedDirectory(mode,entry,next)));
        if (!restore) {
          if (next < (view.restorePages.get(entry) || 1)) view.clampRestoredScroll = true;
          view.restorePages.delete(entry);
        }
        const loads = this.renderDirectory(view,directory,mode,expandChain);
        if (rootPage && this.outgoingTree && this.navigation === view.node) this.showNavigation(view.node);
        if (restore) loads.push(this.loadDirectory(container,entry,next,generation,mode));
        if (expandChain) loads.push(this.expandSingleDirectory(container));
        await Promise.all(loads);
        this.updateCurrentFile(); this.queuePersist();
      } catch (error) {
        if (current()) {
          if (mode === 'changes' && rootPage && !directory.records.length) this.showChangesCountError(error);
          this.directoryFailure(view,directory,error,() => this.loadDirectory(container,entry,page,generation,mode,expandChain,true));
          if (rootPage && this.outgoingTree && this.navigation === view.node) this.showNavigation(view.node);
        }
      } finally { clearTimeout(timer); loading?.remove(); view.pending--; directory.pending--; }
    }
    directoryFailure(view,directory,error,retry) {
      directory.failure?.remove(); view.failures.add(directory.entry);
      directory.failure = element('div',undefined,'directory-failure'); directory.container.append(directory.failure);
      this.notice(directory.failure,'读取目录失败：'+error.message,() => { directory.failure.remove(); retry(); });
    }
    forgetDirectory(view,container) {
      const directory = container.directoryState; if (!directory) return;
      if (directory.observer) { directory.observer.disconnect(); view.observers.delete(directory.observer); }
      view.directories.delete(directory.entry); view.pages.delete(directory.entry); view.failures.delete(directory.entry);
      for (const row of directory.rows.values()) if (row.dataset.directory) this.forgetDirectory(view,row.lastElementChild);
    }
    renderDirectory(view,directory,mode,expandChain = false) {
      const {container,entry,records} = directory, data = records.at(-1), first = records[0];
      const generation = view.generation, loads = [], rows = new Map();
      const active = document.activeElement, top = view.node.scrollTop;
      let focus;
      if (!entry && mode === 'changes') this.applyChangesMetadata(first);
      if (!entry) view.gitError = first.gitError;
      const messages = [];
      if (!entry && first.gitError) messages.push(element('div','读取 Git 信息失败：'+first.gitError,'navigation-message error'));
      const empty = this.rangeFor(this.explorerDirectory)?.id ? '两个提交之间没有文件改动。' : '没有尚未提交的改动。';
      if (!first.total) messages.push(element('div',first.notice || (mode === 'changes'?empty:'空目录'),'navigation-message'));
      container.expandSingle = undefined;
      for (const item of records.flatMap(page => page.entries)) {
        if (rows.has(item.path)) continue;
        const old = directory.rows.get(item.path), signature = JSON.stringify(item);
        let row;
        if (item.directory) {
          row = old?.dataset.directory ? old : this.createDirectoryRow(view,item.path,mode,generation);
          if (row.signature !== signature) {
            const summary = row.firstElementChild;
            summary.replaceChildren(element('span',item.name,'tree-directory-name')); summary.classList.remove('is-git-ignored'); summary.removeAttribute('aria-label'); directoryGitStatus(summary,item);
            summary.toggleAttribute('aria-disabled',Boolean(item.blocked));
            if (item.blocked) { this.forgetDirectory(view,row.lastElementChild); row.lastElementChild.directoryState = undefined; this.notice(row.lastElementChild,item.error); }
            else if (row.blocked) row.lastElementChild.replaceChildren();
            row.blocked = item.blocked; row.signature = signature;
          }
          if (!old && view.expanded.has(item.path)) row.open = true;
          if (!item.blocked && first.total === 1) container.expandSingle = () => {
            row.open = true; view.expanded.add(item.path); return row.loadChildren(true);
          };
          if (row.open && !item.blocked && !row.lastElementChild.directoryState) {
            if (!conserveData() || expandChain || view.directoryCache?.has(item.path) || this.cachedDirectory(mode,item.path,0)) loads.push(() => row.loadChildren(expandChain));
            else if (!row.openObserver) {
              const observer = row.openObserver = new IntersectionObserver(entries => {
                if (!entries.some(value => value.isIntersecting) || !row.open || this.navigation !== view.node) return;
                observer.disconnect(); view.observers.delete(observer); row.openObserver = undefined; row.loadChildren();
              },{root:view.node});
              view.observers.add(observer); observer.observe(row.firstElementChild);
            }
          }
        } else {
          row = old?.signature === signature ? old : this.createFileButton(item,mode);
          row.signature = signature;
          if (old && old !== row && old === active) focus = row;
        }
        rows.set(item.path,row);
      }
      for (const [key,row] of directory.rows) if (rows.get(key) !== row && row.dataset.directory) {
        if (row.openObserver) { row.openObserver.disconnect(); view.observers.delete(row.openObserver); }
        this.forgetDirectory(view,row.lastElementChild);
      }
      directory.rows = rows;
      view.pages.set(entry,records.length);
      if (directory.observer) { directory.observer.disconnect(); view.observers.delete(directory.observer); directory.observer = undefined; }
      if (records.length < data.totalPages && records.length >= (view.restorePages.get(entry) || 1)) {
        const continuation = element('div',Math.min(records.length*100,data.total)+'/'+data.total+' · 向下滚动加载','navigation-message navigation-continuation');
        continuation.setAttribute('role','status');
        const observer = directory.observer = new IntersectionObserver(entries => {
          if (!entries.some(item => item.isIntersecting) || this.navigation !== view.node || view.node.clientHeight <= 0) return;
          for (let parent = continuation.parentElement?.closest('details'); parent; parent = parent.parentElement.closest('details')) if (!parent.open) return;
          continuation.loadNext();
        },{root:view.node,rootMargin:conserveData()?'0px':'120px 0px'});
        continuation.loadNext = () => {
          if (continuation.loading) return continuation.loading;
          if (!this.isConnected || !container.contains(continuation) || generation !== view.generation) return;
          observer.disconnect(); view.observers.delete(observer); continuation.remove();
          return continuation.loading = this.loadDirectory(container,entry,records.length,generation,mode);
        };
        view.observers.add(observer); observer.observe(continuation); messages.push(continuation);
      }
      directory.failure = undefined;
      const nodes = [...rows.values(),...messages], keep = new Set(nodes);
      for (const child of [...container.children]) if (!keep.has(child)) child.remove();
      let next = container.firstElementChild;
      for (const node of nodes) { if (node !== next) container.insertBefore(node,next); next = node.nextElementSibling; }
      if (view.node === this.navigation && view.node.clientHeight > 0) { this.reserveTreeScroll(top); view.node.scrollTop = top; }
      (focus || (active && container.contains(active) && document.activeElement !== active ? active : undefined))?.focus({preventScroll:true});
      return loads.map(load => load());
    }
    createDirectoryRow(view,entry,mode,generation) {
      const details = element('details'), summary = element('summary'), children = element('div');
      details.dataset.directory = entry; summary.dataset.tooltip = entry; summary.dataset.tooltipOverflow = ':scope > span:first-of-type'; details.append(summary,children);
      details.loadChildren = (chain = false) => {
        if (generation !== view.generation || details.blocked) return;
        if (details.openObserver) { details.openObserver.disconnect(); view.observers.delete(details.openObserver); details.openObserver = undefined; }
        if (!children.directoryState) return this.loadDirectory(children,entry,0,generation,mode,chain);
        if (children.directoryState.dirty) this.queueFileSync({paths:[entry]});
        if (chain && !children.directoryState.pending) return this.expandSingleDirectory(children);
        return children.loading;
      };
      details.addEventListener('toggle',() => {
        if (generation !== view.generation || !view.node.contains(details)) return;
        const changed = view.expanded.has(entry) !== details.open;
        if (details.open) {
          view.expanded.add(entry);
          if (changed || !details.openObserver) details.loadChildren(changed);
        } else view.expanded.delete(entry);
        const app = this.closest('agentbot-workspace');
        if (changed && app?.filesPanel === this && !app.restoring) app.persistHistory(); else this.queuePersist();
      });
      const warm = () => this.warmDirectory(mode,entry);
      summary.addEventListener('pointerenter',warm); summary.addEventListener('focus',warm);
      return details;
    }
    warmDirectory(mode,entry) {
      const view = this.navigationView(mode);
      if (conserveData() || !this.liveReady || this.hidden || !this.isConnected || view.directoryCache || this.cachedDirectory(mode,entry,0)) return;
      if (this.directoryReads?.has(this.directoryKey(mode,entry,0)) || (this.warming || 0) >= 3) return;
      this.warming = (this.warming || 0)+1;
      void this.fetchDirectory(mode,entry,0).catch(() => {}).finally(() => { this.warming--; });
    }
    warmDirectories() {
      if (conserveData() || !this.liveReady || this.hidden || this.warmTimer) return;
      this.warmTimer = setTimeout(() => {
        this.warmTimer = undefined;
        if (this.hidden || !this.isConnected || !this.liveReady || document.hidden || this.navigation.clientHeight <= 0) return;
        this.warmChildren(this.navigationView(this.listMode),this.listMode);
      },220);
    }
    warmChildren(view,mode) {
      if (view.directoryCache || this.warmedMode === mode) return;
      const root = view.directories.get(''); if (!root?.records.length) return;
      this.warmedMode = mode;
      for (const row of [...root.rows.values()].filter(row => row.dataset.directory && !row.blocked && !row.open).slice(0,3)) this.warmDirectory(mode,row.dataset.directory);
    }
    directoryVisible(view,directory) {
      if (!directory.entry) return true;
      if (this.navigation !== view.node || view.node.clientHeight <= 0) return false;
      for (let parent = directory.container.closest('details'); parent; parent = parent.parentElement.closest('details')) if (!parent.open) return false;
      const region = directory.container.parentElement.getBoundingClientRect(), viewport = view.node.getBoundingClientRect();
      return region.bottom >= viewport.top && region.top <= viewport.bottom;
    }
    pageVisible(view,directory,page) {
      const entries = directory.records[page].entries, first = directory.rows.get(entries[0]?.path), last = directory.rows.get(entries.at(-1)?.path);
      if (!first || !last) return false;
      const viewport = view.node.getBoundingClientRect();
      return first.getBoundingClientRect().top <= viewport.bottom && last.getBoundingClientRect().bottom >= viewport.top;
    }
    resumeDirtyDirectories() {
      const view = this.navigationView(this.listMode);
      const paths = [];
      for (const directory of view.directories.values()) {
        // Avoid forcing layout after scroll writes when no directory needs a refresh.
        if (!directory.dirty && !directory.dirtyPages?.size) continue;
        if (!this.directoryVisible(view,directory)) continue;
        if (directory.dirty || [...directory.dirtyPages].some(page => this.pageVisible(view,directory,page))) paths.push(directory.entry);
      }
      if (paths.length || view.needsSync) this.queueFileSync(view.needsSync?{reset:true}:{paths});
    }
    queueFileSync(change) {
      const queued = this.fileChanges ??= {paths:new Set(),git:false,reset:false};
      queued.git ||= Boolean(change.git); queued.reset ||= Boolean(change.reset);
      for (const entry of change.paths || []) { if (queued.paths.size >= 64) { queued.reset = true; queued.paths.clear(); break; } queued.paths.add(entry); }
      if (this.syncTimer || this.syncingFiles || this.hidden || !this.isConnected || document.hidden) return;
      const delay = conserveData() ? Math.max(350,2000-(Date.now()-(this.lastFileSync || 0))) : 350;
      this.syncTimer = setTimeout(async () => {
        this.syncTimer = undefined;
        if (this.hidden || !this.isConnected || document.hidden) return;
        const update = this.fileChanges, nav = this.navigationViews;
        this.fileChanges = undefined; this.syncingFiles = true; this.lastFileSync = Date.now();
        try {
          const mode = this.listMode;
          this.navigationView(mode === 'files'?'changes':'files').needsSync = true;
          if (this.navigation.clientHeight > 0) {
            await this.refreshTree(mode,update);
            if (nav === this.navigationViews && !this.hidden && this.isConnected && this.listMode === 'files') await this.updateChangesSummary();
          } else this.navigationView(mode).needsSync = true;
          if (nav !== this.navigationViews || this.hidden || !this.isConnected) return;
          this.updateChangedPreviews(update);
          this.warmDirectories();
        } finally {
          this.syncingFiles = false;
          if (this.fileChanges) this.queueFileSync({});
        }
      },delay);
    }
    async refreshTree(mode,change,manual = false) {
      const view = this.navigationView(mode);
      if (view.refreshing) { if (!manual) await view.refreshing; else { await view.refreshing; if (this.isConnected && this.navigationViews.get(mode) === view) return this.refreshTree(mode,change,true); } return; }
      const work = async () => {
        if (!view.ready && view.loading) await view.loading;
        if (!this.isConnected || this.navigationViews.get(mode) !== view) return;
        const generation = view.generation;
        const current = () => this.isConnected && view.generation === generation;
        const root = view.directories.get(''), lean = !manual && conserveData();
        let rootData;
        try {
          rootData = await this.fetchDirectory(mode,'',0,manual);
          if (!current()) return;
          if (!root) { if (mode === 'changes') this.applyChangesMetadata(rootData); view.needsSync = false; return; }
          this.cacheMetadata(view,rootData);
        } catch (error) {
          if (current() && root) this.directoryFailure(view,root,error,() => this.refreshTree(mode,change,true));
          else if (current() && mode === 'changes' && !this.querySelector('[data-list=changes] .count-badge').textContent) this.showChangesCountError(error);
          return;
        }
        const matches = entry => change.reset || change.git || mode === 'changes' || !entry || [...change.paths].some(value => {
          const key = this.pathKey(value), folder = this.pathKey(entry);
          return key === folder || key.startsWith(folder+'/') || folder.startsWith(key+'/');
        });
        const directories = [...view.directories.values()].filter(directory => {
          if (!directory.dirty && !matches(directory.entry)) return false;
          if (!manual && !this.directoryVisible(view,directory)) { directory.dirty = true; return false; }
          return true;
        });
        const refresh = async directory => {
          const {entry,container} = directory;
          if (directory.pending) await container.loading;
          if (!current() || view.directories.get(entry) !== directory) return;
          try {
            const full = view.directoryCache?.get(entry);
            if (view.directoryCache && !full) return;
            const first = full || (!entry ? rootData : await this.fetchDirectory(mode,entry,0));
            const records = [first], count = Math.min(first.totalPages,Math.max(directory.records.length,view.restorePages.get(entry) || 1));
            directory.dirtyPages = new Set();
            for (let page = 1; page < count; page++) {
              if (!current() || view.directories.get(entry) !== directory) return;
              const previous = directory.records[page];
              if (!manual && previous && !this.pageVisible(view,directory,page)) {
                records.push(previous); directory.dirtyPages.add(page); continue;
              }
              const data = await this.fetchDirectory(mode,entry,page);
              if (data.page !== page) break;
              records.push(data);
            }
            if (!current() || view.directories.get(entry) !== directory) return;
            directory.dirty = false;
            const unchanged = !directory.failure && directory.records.length === records.length && records.every((data,index) => data === directory.records[index]);
            if (!unchanged) {
              directory.records = records; view.failures.delete(entry); view.restorePages.delete(entry);
              await Promise.all(this.renderDirectory(view,directory,mode));
            }
          } catch (error) {
            if (current() && view.directories.get(entry) === directory && error.status !== 404) this.directoryFailure(view,directory,error,() => this.refreshTree(mode,change,true));
          }
        };
        if (root) await refresh(root);
        let next = 1;
        await Promise.all(Array.from({length:Math.min(lean?1:3,directories.length-1)},async () => {
          while (current() && next < directories.length) await refresh(directories[next++]);
        }));
        if (!current()) return;
        view.needsSync = false;
        if (view.activeQuery) { view.searchRefresh = manual; void this.filterNavigation(mode,!manual); }
        this.updateCurrentFile(); this.queuePersist();
      };
      view.refreshing = work();
      try { await view.refreshing; } finally { view.refreshing = undefined; }
    }
    updateChangedPreviews(change) {
      if (change.git || change.reset) this.gitGraph.refresh();
      const matches = tab => change.reset || change.git || [...change.paths].some(value => {
        const key = this.pathKey(value), entry = this.pathKey(tab.path);
        return entry === key || entry.startsWith(key+'/');
      });
      const revision = {};
      for (const views of this.views.values()) for (const tab of views.values()) {
        if (tab.commit || tab.mode === 'recorded' || !fileKind(tab.kind) || tab.source !== (this.explorerDirectory || undefined)
          || this.previewRange(tab) || !matches(tab)) continue;
        tab.stale = revision;
        tab.filePreviews?.clear();
      }
      const tab = this.tabs.get(this.activeKey);
      if (tab?.stale) void this.refreshLivePreview(tab);
    }
    async refreshLivePreview(tab) {
      const visible = () => this.isConnected && !this.hidden && !document.hidden && this.content.clientHeight > 0
        && !this.previewLineDrag && !this.hasPreviewSelection();
      if (tab.mode === 'recorded' || this.previewRange(tab) || !visible() || !tab.preview || this.loadingTab || this.sourceLoad || this.livePreview
        || this.fileFind.state?.busy || this.toolbar.contains(document.activeElement)) return;
      const generation = this.generation, revision = tab.stale, preview = tab.preview;
      this.livePreview = true;
      const current = () => visible() && generation === this.generation && tab.stale === revision && this.tabs.get(this.activeKey) === tab;
      const hint = this.previewNotice;
      try {
        let etag;
        const params = preview.diffWindow ? this.diffWindowParams(tab,preview.diffWindow.center) : this.previewParams(tab,preview.sourceRange?.start ?? preview.markdownPage?.start ?? sourceLine(tab));
        const data = await this.request(previewRequest(tab),{...params,diffRevision:undefined},undefined,
          {etag:preview.etag,data:preview}, value => { etag = value; },this.previewApi(tab.source));
        if (!current() || this.toolbar.contains(document.activeElement)) return;
        if ((data === preview || richHtml(data.document ?? data) === preview.html) && (!preview.baseline || data.original === preview.original) && JSON.stringify(data.change) === JSON.stringify(preview.change)
          && data.diffWindow?.revision === preview.diffWindow?.revision && JSON.stringify(data.sourceRange) === JSON.stringify(preview.sourceRange)
          && data.gitError === preview.gitError && data.canViewFile === preview.canViewFile
          && data.markdownDeleted === preview.markdownDeleted && JSON.stringify(data.markdownChanges) === JSON.stringify(preview.markdownChanges)
          && (data.canTogglePreview === true) === preview.canTogglePreview) {
          preview.etag = etag; preview.fileRevision = data.fileRevision; tab.stale = undefined;
          this.fileFind.refresh(tab);
          this.showPreviewNotice(hint,tab,data.gitError ? '读取 Git 状态失败：'+data.gitError : '','toolbar');
        } else { this.saveScroll(); await this.loadTab(tab,true,{...data,etag}); }
      } catch (error) {
        if (current()) this.showPreviewNotice(hint,tab,
          error.status === 404 ? '该文件已移动或删除，下方保留上一次预览。' : '预览暂未更新：'+error.message,'toolbar');
      } finally {
        this.livePreview = false;
        const active = this.tabs.get(this.activeKey);
        if (active?.stale && active.stale !== revision) void this.refreshLivePreview(active);
      }
    }
    activateTab(key) {
      this.closeExplorerPreview();
      this.clearLocatedDirectory();
      if (key !== this.activeKey) { this.cancelSourceWindow(); this.endPreviewLineSelection(); this.clearPreviewCaret(); this.paintPreviewLine(); this.clearRevealToast(); }
      this.activeKey = key; this.recentTabs = this.recentTabs.filter(current => current !== key && this.tabs.has(current));
      if (key) this.recentTabs.push(key);
    }
    tabView(key, path, kind, original, source, patch, commit) {
      let views = this.views.get(key); if (!views) { views = new Map(); this.views.set(key,views); }
      const viewKey = documentKey(kind,path,source,commit); let tab = views.get(viewKey);
      if (!tab) { tab = {key,path,kind,original,source,patch,commit,mode:patch?'recorded':'all',scrollTop:0,scrollLeft:0}; views.set(viewKey,tab); }
      return tab;
    }
    showTab(tab,hash) {
      this.projectSearch.clearHighlight();
      if (hash) {
        tab.hash = tab.requestedHash = hash;
        tab.revealDeletion = hash.startsWith('#D') ? hash : undefined;
      }
      if (this.tabs.get(tab.key) !== tab) this.renderedKey = undefined;
      this.tabs.set(tab.key,tab); this.activateTab(tab.key); this.dataset.view = 'content';
      this.renderTabs(); this.restoreScroll(); this.loadTab(tab);
    }
    closeViews(key) {
      for (const tab of this.views.get(key)?.values() || []) {
        tab.browser?.close(); tab.browser = undefined;
        tab.titleController?.abort(); tab.archive?.cancel(); tab.frame?.remove(); tab.frame = tab.preview = undefined;
      }
      this.views.delete(key); this.pinnedTabs.delete(key);
    }
    setDiffMode(tab,mode,patch = tab.patch) {
      tab.mode = mode; tab.patch = patch;
      tab.filePreviews = tab.foldOverrides = undefined;
      tab.foldDefault = tab.diffOpen = tab.diffOverrides = tab.diffReveals = undefined;
      tab.preview = tab.stale = tab.hash = tab.requestedHash = tab.focusedLine = undefined;
      [tab.scrollTop,tab.scrollLeft] = tab.diffScroll?.get(diffScrollKey(tab)) ?? [0,0];
      if (tab.key === this.activeKey) this.renderedKey = undefined;
    }
    toggleFileView(tab) {
      this.navigate(() => {
        this.saveScroll();
        if (tab.kind === 'diff' && markdownFile(tab)) {
          tab.sourceView = !tab.sourceView;
        } else {
          tab.kind = 'file';
          tab.sourceView = tab.sourceView ? undefined : true;
        }
        this.renderTabs();
        [tab.scrollTop,tab.scrollLeft] = tab.fileScroll?.get(Boolean(tab.sourceView)) ?? [0,0];
        tab.requestedHash = tab.hash;
        this.renderedKey = undefined;
        this.loadTab(tab);
      });
    }
    openListFile(path,mode,original,hash,replaceKey,search) {
      const source = this.explorerDirectory || undefined, changes = mode === 'changes';
      const rangePreview = changes && !!this.rangeFor(source)?.id;
      this.openFile(path,changes?'diff':'file',original,hash,replaceKey,source,undefined,undefined,{search,rangePreview});
    }
    openFile(path, kind, original, hash, replaceKey, source, patch, commit, {search,rangePreview = false} = {}) {
      this.navigate(() => {
        this.saveScroll(); this.dataset.view = 'content';
        const root = this.previewRoot(source);
        let tab = [...this.tabs.values()].find(tab => (tab.kind === kind || fileKind(tab.kind) && fileKind(kind))
          && tab.source === source && tab.commit === commit && projectPath(tab.path,root) === projectPath(path,root));
        const prepare = tab => {
          if (Boolean(tab.rangePreview) !== rangePreview) {
            tab.original = original;
            this.setDiffMode(tab,'all');
          }
          tab.rangePreview = rangePreview;
          tab.followBaseline = false;
          if (tab.kind !== kind && !hash) tab.foldDefault = kind === 'diff';
          if (!search?.temporary) tab.temporary = false;
          tab.searchMatch = search?.match;
          if (search?.match) {
            if (tab.mode !== 'all') this.setDiffMode(tab,'all');
            if (kind === 'file') tab.sourceView = true;
          }
        };
        if (tab && ['file','diff'].includes(kind)) {
          prepare(tab);
          tab.kind = kind;
          if (kind === 'diff' && tab.preview?.canTogglePreview) tab.sourceView = true;
          if (original !== undefined && (!patch || tab.original === undefined)) tab.original = original;
          if (patch) {
            if (tab.patch !== patch || tab.mode !== 'recorded') this.setDiffMode(tab,'recorded',patch);
            else tab.preview = undefined;
          }
          this.showTab(tab,hash); this.revealActiveTab(); return;
        }
        const temporary = search && [...this.tabs.values()].find(item => item.temporary && !this.pinnedTabs.has(item.key));
        if (temporary) {
          const replacement = this.tabView(temporary.key,path,kind,original,source,patch,commit);
          replacement.temporary = search.temporary; prepare(replacement);
          this.views.get(temporary.key)?.delete(documentKey(temporary.kind,temporary.path,temporary.source,temporary.commit));
          this.showTab(replacement,hash); this.revealActiveTab(); return;
        }
        if (!replaceKey && kind !== 'new' && this.tabs.size === 1 && this.tabs.get(this.activeKey)?.automaticLaunch) replaceKey = this.activeKey;
        const replace = replaceKey === this.activeKey && this.tabs.get(replaceKey)?.kind === 'new';
        if (!tab || replace) {
          tab ??= this.tabView(replace?replaceKey:kind==='new'?path:instanceId(),path,kind,original,source,patch,commit);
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
        tab.kind = kind;
        if (search) tab.temporary = search.temporary;
        if (fileKind(kind)) prepare(tab);
        if (kind === 'terminal' && replace) tab.startTerminal = true;
        this.showTab(tab,hash);
      });
    }
    openNew() { this.openFile(instanceId(),'new'); }
    ensureLaunchTab(openList,restore = true) {
      if (this.tabs.size) {
        if (restore && !this.tabs.has(this.activeKey)) {
          const key = this.recentTabs.findLast(key => this.tabs.has(key));
          this.showTab(this.tabs.get(key) ?? [...this.tabs.values()].at(-1));
        }
        return;
      }
      const key = instanceId(), tab = this.tabView(key,key,'new');
      tab.automaticLaunch = true;
      this.showTab(tab);
      if (openList) this.showList();
    }
    previewLaunchTab() {
      if (this.tabs.has(this.activeKey) || !(appBase || this.fileApi)) return;
      const view = this.dataset.view, retained = this.tabs.size > 0, recentTabs = this.recentTabs;
      this.ensureLaunchTab();
      const key = this.activeKey;
      return () => {
        if (!retained) { this.tabs.delete(key); this.closeViews(key); }
        this.recentTabs = recentTabs;
        this.dataset.view = view; this.restoreTab(null); this.syncFrames();
      };
    }
    prepareAddressFile() {
      if (this.choosingDirectory && this.treeApi) this.showDirectoryChooser(false);
      this.selectList('files');
      this.projectSearch.browse(true,false);
    }
    addressSource(tab) { return tab?.kind === 'new' ? this.explorerDirectory || undefined : tab?.source; }
    navigateAddress(path, kind, tabKey, hash, source) {
      this.navigate(() => {
        const current = this.tabs.get(tabKey);
        if (kind === 'file') {
          if (source === (this.explorerDirectory || undefined)) this.prepareAddressFile();
          const root = this.previewRoot(source);
          const existing = [...this.tabs.values()].find(tab => fileKind(tab.kind) && !tab.commit && tab.source === source && projectPath(tab.path,root) === projectPath(path,root));
          if (existing) { current.draft = existing.draft = undefined; this.openFile(path,kind,undefined,hash,undefined,source); return; }
        }
        this.saveScroll(); const tab = this.tabView(tabKey,path,kind,undefined,source); current.draft = tab.draft = undefined;
        tab.kind = kind;
        if (kind === 'file') tab.hash = tab.requestedHash = hash;
        this.showTab(tab);
      });
      if (kind === 'file') void this.revealCurrentFile(true,true,true);
    }
    async resolveLocalDirectory(address,signal,locateDirectory) {
      const {entry,hash,...directory} = await this.closest('agentbot-workspace').sessions.fetch('/directory',{body:{address,task:this.taskId,locateDirectory},signal});
      const source = this.taskId ? directory.id : localDirectoryPrefix+directory.id;
      this.resolvedDirectories.set(source,directory);
      const primary = this.fileApi && projectPath(this.projectRoot,directory.path) === projectPath(directory.path,directory.path);
      return {directory:directory.id,source:primary?undefined:source,entry,hash};
    }
    async revealQuotedDirectory(address,active) {
      if (!localAddress(address)) {
        const root = this.previewRoot() || this.treeRoot;
        if (!root) throw new Error('此任务没有可浏览的项目目录。');
        address = annotationPath(root,relativePath(address));
      }
      const sources = new Set([undefined,this.explorerDirectory || undefined,...this.resolvedDirectories.keys(),
        ...(this.directoryPanel?.directories ?? []).map(item => item.id),...(this.taskDirectories ?? []).map(item => item.id)]);
      const matches = [];
      for (const source of sources) {
        const root = this.previewRoot(source);
        if (!root || !this.previewApi(source)) continue;
        const key = directoryAddressKey(address,root), base = directoryAddressKey(root);
        if (key === base) matches.push({source,entry:'',length:base.length});
        else if (key.startsWith(base+'/')) matches.push({source,entry:relativePath(key.slice(base.length+1)),length:base.length});
      }
      matches.sort((a,b) => b.length-a.length);
      const {source,entry = ''} = matches.find(match => match.entry) ?? matches[0] ?? await this.resolveLocalDirectory(address,undefined,true);
      if (!active()) return;
      if (source !== (this.explorerDirectory || undefined)) {
        const open = source && !this.directoryPanel?.tabs.some(directory => directory.id === source);
        const action = open ? 'open-recorded' : 'activate';
        if (!this.directoryPanel || !await this.directoryAction(action,{directory:source || null},true)) throw new Error('无法打开引用所在的目录。');
      }
      if (!active()) return;
      const view = this.navigationView('files');
      if (!view.ready && !view.pending) void this.loadNavigation('files');
      await view.loading;
      if (!active()) return;
      const generation = view.generation, current = () => active() && this.navigationViews.get('files') === view && view.generation === generation;
      const target = entry ? await this.findTreeEntry(view,entry,current,true) : undefined;
      if (!current() || target === null) return;
      if (entry && !target) throw new Error('文件列表中找不到引用的目录。');
      if (this.choosingDirectory) this.showDirectoryChooser(false);
      this.showLocatedList('files');
      this.locatedDirectory = entry; this.renderDirectoryPanel(); this.updateCurrentFile();
      if (target) {
        this.pendingTreeTarget = {key:this.activeKey,mode:'files',node:target}; this.centerTreeTarget();
        target.focus({preventScroll:true});
      } else this.directoryStrip?.querySelector('.is-active button')?.focus({preventScroll:true});
      this.saveScroll(); this.queuePersist();
    }
    async openDirectoryInTree(directory) {
      if (!this.directoryStrip) throw new Error('请先打开任务，再到文件列表添加目录。');
      if (!await this.directoryAction('open-recorded',{directory})) return;
      const app = this.closest('agentbot-workspace');
      if (app?.filesPanel !== this) return;
      this.navigate(() => {
        const tab = this.tabs.get(this.activeKey);
        if (tab) tab.draft = undefined;
        app.selectPane('files');
        app.layout.explorerCollapsed = false;
        this.prepareAddressFile(); this.showList(); this.updateAddress(); app.applyLayout();
      });
    }
    async openAddress(value, source, tabKey, selectedPath) {
      const current = this.tabs.get(tabKey), picker = this.addressPicker; if (!current || tabKey !== this.activeKey || !picker) return;
      current.draft = value;
      picker.lookupController?.abort(); const submission = picker.submission = (picker.submission || 0)+1;
      const pane = this.closest('agentbot-workspace').dataset.pane, view = this.dataset.view;
      const active = () => this.addressPicker === picker && picker.submission === submission && picker.input.isConnected && picker.input.value === value && this.activeKey === tabKey && this.tabs.get(tabKey) === current && this.dataset.view === view && this.closest('agentbot-workspace').dataset.pane === pane;
      this.hideAddressSuggestions(picker);
      try {
        const input = unquotePath(value); if (!input) throw new Error('请输入本地文件、目录路径或 HTTP / HTTPS 网址。');

        const scope = this.addressSource(current), api = this.previewApi(scope);
        const base = this.previewRoot(scope);
        if (['file','diff'].includes(current.kind)) {
          const line = parseAddressLine(input);
          const sameFile = line && (!line.path || projectPath(line.path.replaceAll('\\','/'),base) === projectPath(current.path,base));
          const hash = input.startsWith('#') ? input : sameFile ? line.hash : undefined;
          if (hash) { this.navigate(() => {
            current.draft = undefined;
            current.hash = current.requestedHash = hash;
            this.restoreHash(current);
          }); return; }
        }
        if (input.startsWith('#') && current.kind === 'web') { this.navigateAddress(webAddress(new URL(input,current.path).toString()),'web',tabKey); return; }
        const local = localAddress(input) || /^\.{1,2}(?:[\\/]|$)/u.test(input);
        const canOpenLocal = Boolean(local && appBase);
        let target;
        try { if (api && base) target = fileAddress(input,base); }
        catch (error) { if (!canOpenLocal) throw error; }
        if (selectedPath !== undefined) { this.navigateAddress(selectedPath,'file',tabKey,projectPath(target?.path,base) === projectPath(selectedPath,base)?target?.hash:undefined,scope); return; }
        if (target) {
          picker.lookupController = new AbortController(); picker.input.setAttribute('aria-busy','true');
          let entry = target.path; if (target.literal) try { entry = relativePath(target.literal); } catch {}
          let data = await this.request('address',{entry},picker.lookupController,undefined,undefined,api), hash = entry === target.path?target.hash:undefined;
          if (!active()) return;
          if (data.exact === undefined && entry !== target.path) {
            data = await this.request('address',{entry:target.path},picker.lookupController,undefined,undefined,api); hash = target.hash;
            if (!active()) return;
          }
          if (data.exact !== undefined) { this.navigateAddress(data.exact,'file',tabKey,hash,scope); return; }
        }
        if (canOpenLocal) {
          if (!active()) return;
          const sessions = this.closest('agentbot-workspace').sessions;
          picker.lookupController = new AbortController(); picker.input.setAttribute('aria-busy','true');
          await sessions?.sessionCheck;
          if (!active()) return;
          if (!sessions?.csrf) throw Object.assign(new Error('登录工作台后即可打开外部路径。'),{login:true});
          const {directory,entry,source,hash} = await this.resolveLocalDirectory(hostPath(input,base),picker.lookupController.signal);
          if (!active()) return;
          if (entry) this.navigateAddress(entry,'file',tabKey,hash,source);
          else await this.openDirectoryInTree(directory);
          return;
        }
        if (active()) this.navigateAddress(addressTarget(input),'web',tabKey);
      } catch (error) {
        if (active()) {
          source.textContent = error.message; source.hidden = false; source.classList.add('workspace-address-error');
          if (error.login) {
            const login = element('button','登录'); login.type = 'button';
            login.onclick = () => {
              const app = this.closest('agentbot-workspace');
              app.sessions.showLogin(() => app.navigate(() => app.selectPane('files')));
            };
            source.append(' ',login);
          }
          addNoticeClose(source,picker.input);
        }
      }
      finally { if (this.addressPicker === picker && picker.submission === submission) picker.input.removeAttribute('aria-busy'); }
    }
    cancelAddressRequest(picker) {
      picker.sequence++; clearTimeout(picker.timer); picker.controller?.abort(); picker.items = []; picker.index = -1;
    }
    hideAddressSuggestions(picker = this.addressPicker) {
      if (!picker) return;
      this.cancelAddressRequest(picker);
      picker.matches = undefined;
      picker.list.hidden = true;
      for (const control of [picker.input,picker.breadcrumbs]) if (control) {
        control.setAttribute('aria-expanded','false'); control.removeAttribute('aria-activedescendant'); control.removeAttribute('aria-busy');
      }
    }
    dismissAddress(picker) {
      this.hideAddressSuggestions(picker);
      if (!picker.fileAddress) return;
      picker.lookupController?.abort(); picker.submission = (picker.submission || 0)+1;
      picker.browse = undefined; picker.editing = false; picker.tab.draft = undefined;
      if (this.addressPicker === picker && this.tabs.get(picker.key) === picker.tab) this.updateAddress();
    }
    setAddressPickerVisible(visible) {
      if (!visible) this.directoryPicker?.dismiss();
      const picker = this.addressPicker; if (!picker) return;
      if (visible) document.addEventListener('pointerdown',picker.outside,true);
      else {
        this.dismissAddress(picker);
        if (!picker.fileAddress) { picker.submission = (picker.submission || 0)+1; picker.lookupController?.abort(); }
        document.removeEventListener('pointerdown',picker.outside,true);
      }
    }
    disposeAddressPicker() { this.setAddressPickerVisible(false); this.addressPicker = undefined; }
    selectAddressOption(picker, index) {
      picker.index = index;
      const options = [...picker.list.querySelectorAll('[role=option]')];
      for (const [position,option] of options.entries()) option.setAttribute('aria-selected',String(position === index));
      const control = picker.browse ? picker.breadcrumbs : picker.input;
      if (options[index]) { control.setAttribute('aria-activedescendant',options[index].id); options[index].scrollIntoView({block:'nearest'}); }
      else control.removeAttribute('aria-activedescendant');
    }
    moveAddressOption(picker,direction) {
      const count = picker.items.length;
      if (count) this.selectAddressOption(picker,picker.index < 0 ? direction > 0?0:count-1 : (picker.index+direction+count)%count);
    }
    showAddressOptions(picker,items,message,choose,labels = {}) {
      const control = picker.browse ? picker.breadcrumbs : picker.input;
      const selected = picker.items[picker.index]?.path;
      const list = picker.list;
      const existing = new Map(Array.from(list.children,row => [row.dataset.key,row]));
      for (const [index,item] of items.entries()) {
        const text = labels.short ? item.name : item.path;
        const key = JSON.stringify([item.path,item.directory,text]);
        let option = existing.get(key);
        if (!option) {
          option = element('button',undefined,'address-option'); option.type = 'button'; option.tabIndex = -1;
          option.dataset.key = key; option.setAttribute('role','option');
          if (item.path) { option.dataset.tooltip = item.path; option.dataset.tooltipOverflow = ':scope > span'; }
          option.append(item.directory ? icon('folder') : item.more ? icon('down') : fileIcon(item.path),element('span',text));
          option.onpointerdown = event => { if (event.button === 0) event.preventDefault(); };
        }
        option.id = list.id+'-'+index;
        option.setAttribute('aria-selected','false');
        if (item.path === labels.current && item.path !== undefined) option.setAttribute('aria-current','true');
        else option.removeAttribute('aria-current');
        option.onclick = () => { if (option.isConnected && !picker.list.hidden) choose(item); };
        if (list.children[index] !== option) list.insertBefore(option,list.children[index] || null);
      }
      while (list.children.length > items.length) list.lastElementChild.remove();
      if (message) { const status = element('div',message,'address-options-status'+(labels.error?' error':'')); status.setAttribute('role','status'); list.append(status); }
      picker.items = items; picker.choose = choose; picker.index = -1;
      list.hidden = false; control.setAttribute('aria-expanded','true');
      control.removeAttribute('aria-busy'); control.removeAttribute('aria-activedescendant');
      if (selected) this.selectAddressOption(picker,items.findIndex(item => item.path === selected));
    }
    matchAddress(picker,{scope,query,load,choose,short = false,direction,preloaded}) {
      this.cancelAddressRequest(picker);
      const sequence = picker.sequence, value = picker.value = picker.input.value;
      const active = () => picker.sequence === sequence && picker.input.isConnected && picker.input.value === value;
      const needle = query.toLowerCase();
      const show = (items,truncated,more) => {
        const message = truncated ? '还有更多匹配，请继续输入路径。' : items.length ? ''
          : short ? '没有匹配的文件或目录。' : '没有匹配的文件；按回车打开输入地址。';
        this.showAddressOptions(picker,more ? [...items,{more:true,name:'加载更多'}] : items,message,item => {
          if (!active()) return;
          if (item.more) void read(more,items);
          else choose(item);
        },{short});
        if (direction && items.length) { this.selectAddressOption(picker,direction > 0?0:items.length-1); direction = 0; }
      };
      const read = async (page = 0,previous = []) => {
        if (!active() || picker.loading === sequence) return;
        picker.loading = sequence;
        picker.controller = new AbortController();
        try {
          const data = await load(picker.controller,page);
          if (!active()) return;
          const more = page+1 < data.totalPages ? page+1 : 0;
          const items = previous.concat(data.entries);
          picker.matches = {scope,needle,items,complete:!more && !data.truncated};
          show(items,data.truncated,more);
          if (page && items.length > previous.length) this.selectAddressOption(picker,previous.length);
        } catch (error) {
          if (active()) this.showAddressOptions(picker,[],'读取匹配文件失败：'+error.message,undefined,{error:true});
        } finally { if (active()) picker.loading = undefined; }
      };
      picker.input.removeAttribute('aria-activedescendant');
      picker.input.removeAttribute('aria-busy');
      if (preloaded) {
        const matches = preloaded.filter(item => !item.directory && !item.blocked && item.path.toLowerCase().includes(needle)).sort((a,b) => a.path.localeCompare(b.path,undefined,{numeric:true}));
        show(matches.slice(0,20),matches.length > 20); return;
      }
      // Reuse visible matches while we fetch a broader query or complete a partial page.
      const cache = picker.matches;
      if (cache?.scope === scope) {
        const complete = cache.complete && needle.startsWith(cache.needle);
        const matches = cache.items.filter(item => (short ? item.name : item.path).toLowerCase().includes(needle));
        if (complete || matches.length) show(matches,false);
        if (complete) return;
      }
      picker.input.setAttribute('aria-busy','true');
      picker.timer = setTimeout(read,100);
    }
    hostEntries(address,page,query,signal) {
      return this.closest('agentbot-workspace').sessions.fetch('/project-directories',{
        body:{address,page,includeFiles:true,query:query || undefined},signal,
      });
    }
    matchHostAddress(picker,value,base,direction,choose) {
      const {address,query} = hostParts(value,base);
      this.matchAddress(picker,{scope:'host:'+address,query,short:true,direction,choose,
        load:(controller,page) => this.hostEntries(address,page,query,controller.signal)});
    }
    suggestAddress(picker, direction) {
      const value = picker.input.value, input = unquotePath(value);
      const tab = this.tabs.get(picker.key), source = this.addressSource(tab), root = this.previewRoot(source), api = this.previewApi(source);
      if (appBase && !/^file:/iu.test(input) && (localAddress(input) || /^\.{1,2}(?:[\\/]|$)/u.test(input))) {
        this.matchHostAddress(picker,input,root,direction,item => {
          const separator = item.path.includes('\\') ? '\\' : '/';
          const path = item.directory ? item.path.replace(/[\\/]+$/u,'')+separator : item.path;
          picker.input.value = tab.draft = path;
          if (item.directory) this.suggestAddress(picker);
          else void this.openAddress(path,picker.hint,picker.key);
        });
        return;
      }
      let query;
      try {
        if (api && root && input && !input.startsWith('#')) query = fileAddress(input,root)?.query;
        if (!query) return this.hideAddressSuggestions(picker);
        relativePath(query);
      } catch { return this.hideAddressSuggestions(picker); }
      if (query.length > 160) {
        this.hideAddressSuggestions(picker);
        this.showAddressOptions(picker,[],'路径较长，请输入完整路径后按回车。'); return;
      }
      const preloaded = api === this.treeApi ? this.navigationViews.get('files')?.preloaded : undefined;
      this.matchAddress(picker,{scope:api,query,direction,preloaded,
        choose:item => this.openAddress(value,picker.hint,picker.key,item.path),
        load:controller => this.request('address',{entry:query,query},controller,undefined,undefined,api)});
    }
    beginAddressBrowse(picker,directory) {
      // Keep the last page painted while its actions are invalidated by the new browse state.
      this.cancelAddressRequest(picker);
      picker.browse = {...directory,items:[],page:0};
      picker.breadcrumbs.removeAttribute('aria-activedescendant');
      picker.breadcrumbs.focus({preventScroll:true});
      return picker.browse;
    }
    browseAddress(picker,entry,path,current) {
      this.beginAddressBrowse(picker,{entry,path,current,source:picker.tab.source});
      this.updateAddress();
      void this.loadAddressDirectory(picker);
    }
    loadAddressDirectory(picker) {
      const browse = picker.browse;
      const api = this.previewApi(browse.source), active = () => this.addressPicker === picker && picker.input.isConnected
        && this.tabs.get(this.activeKey) === picker.tab && picker.browse === browse;
      const load = controller => this.request('tree',{entry:browse.entry,page:browse.page},controller,undefined,undefined,api);
      return this.loadAddressPage(picker,active,load,item => {
        if (item.directory) { this.browseAddress(picker,item.path,item.path); return; }
        this.dismissAddress(picker);
        this.navigateAddress(item.path,'file',picker.key,undefined,browse.source);
      },'此目录没有可打开的文件或目录。');
    }
    async loadAddressPage(picker,active,load,open,emptyMessage) {
      const browse = picker.browse;
      if (browse.loading) return;
      const choose = item => {
        if (!active()) return;
        if (item.more) void this.loadAddressPage(picker,active,load,open,emptyMessage);
        else open(item);
      };
      const show = (more,message,error) => this.showAddressOptions(picker,
        more ? [...browse.items,{more:true,name:'加载更多'}] : browse.items,
        message,choose,{short:true,current:browse.current,error});
      browse.loading = true;
      picker.controller = new AbortController(); picker.breadcrumbs.setAttribute('aria-busy','true');
      try {
        const data = await load(picker.controller);
        if (!active()) return;
        const scroll = picker.list.scrollTop, count = browse.items.length;
        browse.items.push(...data.entries.filter(item => !item.blocked));
        const more = ++browse.page < data.totalPages;
        show(more,browse.items.length || more ? '' : emptyMessage);
        if (browse.page === 1) picker.list.scrollTop = 0;
        else {
          picker.list.scrollTop = scroll;
          if (browse.items.length > count) this.selectAddressOption(picker,count);
        }
      } catch (error) {
        if (active()) show(true,'读取目录失败：'+error.message,true);
      } finally { browse.loading = false; }
    }
    editAddress(picker) {
      if (this.addressPicker !== picker || !picker.input.isConnected) return;
      this.hideAddressSuggestions(picker);
      picker.browse = undefined; picker.editing = true;
      picker.input.hidden = false;
      picker.input.focus({preventScroll:true});
      this.updateAddress();
      picker.input.select();
    }
    renderAddressPath(picker,tab,suffix) {
      const breadcrumbs = picker.breadcrumbs;
      breadcrumbs.hidden = picker.editing; picker.input.hidden = !picker.editing;
      if (picker.editing) return;
      const directory = picker.browse?.path, path = directory ?? tab.path;
      if (directory) suffix = '/';
      if (breadcrumbs.dataset.path === path && breadcrumbs.dataset.suffix === suffix) return;
      breadcrumbs.dataset.path = path; breadcrumbs.dataset.suffix = suffix;
      this.renderAddressSegments(picker,path.replaceAll('\\','/'),suffix,(parent,current) => {
        if (this.addressPicker === picker) this.browseAddress(picker,parent,picker.browse?.path,current);
      });
    }
    renderAddressSegments(picker,path,suffix,choose) {
      const {breadcrumbs} = picker;
      // Keep the drive or UNC share intact. Its parent is the root itself.
      const root = path.match(/^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+[\\/]?|~(?:[\\/]|$)|\/)/iu)?.[0] || '';
      const segments = root ? [{name:root,parent:root,current:root}] : [];
      for (const match of path.slice(root.length).matchAll(/[^\\/]+/gu)) {
        const start = root.length+match.index, parent = segments.at(-1)?.current || '';
        segments.push({name:match[0],parent,current:path.slice(0,start+match[0].length),divider:path.slice(parent.length,start)});
      }
      breadcrumbs.replaceChildren();
      for (const [index,{name,parent,current,divider}] of segments.entries()) {
        if (divider) breadcrumbs.append(element('span',divider,'address-path-divider'));
        const crumb = element('button',name+(index === segments.length-1 ? suffix : ''),'address-path-segment');
        crumb.type = 'button'; crumb.setAttribute('aria-haspopup','listbox'); crumb.setAttribute('aria-controls',picker.list.id);
        crumb.dataset.tooltip = current; crumb.dataset.tooltipOverflow = '';
        crumb.onclick = event => {
          if (event.detail && addressPathSelection(breadcrumbs)) return;
          if (crumb.isConnected) choose(parent,current);
        };
        breadcrumbs.append(crumb);
      }
      breadcrumbs.scrollLeft = breadcrumbs.scrollWidth;
    }
    tabTitle(tab) { return tab.kind === 'new'?'新标签':tab.kind === 'terminal'?'Terminal':tab.kind === 'web'?tab.pageTitle || tab.path:tab.path.split(/[\\/]/u).pop(); }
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
      const player = this.tabs.get(this.renderedKey)?.preview?.player;
      if (player && !player.paused && (this.renderedKey !== this.activeKey || this.hidden || this.dataset.view !== 'content'
        || !this.content.clientHeight)) player.pause();
      if (this.fileFind.tab && (this.fileFind.tab !== current || this.dataset.view !== 'content' || this.hidden)) this.fileFind.close();
      const fileTab = current?.kind === 'file' || current?.kind === 'diff', launcher = current?.kind === 'new';
      if (!fileTab) this.previewNotice.hidden = true;
      const launcherExplorer = launcher && Boolean(current.explorerExpanded);
      this.dataset.fileTab = String(fileTab);
      this.dataset.launcherExplorer = String(launcherExplorer);
      if (fileTab || launcher) {
        const app = this.closest('agentbot-workspace');
        const expanded = launcher ? launcherExplorer || this.dataset.view === 'list' : !app.panelCollapsed('explorer');
        const visible = !this.hidden && (window.innerWidth > 950 ? !app.panelCollapsed('files') : app.dataset.pane === 'files');
        if (expanded || !visible || narrowFileLayout()) this.closeExplorerPreview();
        const label = expanded ? '折叠文件列表' : '展开文件列表';
        this.explorerToggle.dataset.tooltip = label;
        this.explorerToggle.setAttribute('aria-label',label);
        this.explorerToggle.setAttribute('aria-pressed',String(expanded));
        this.explorerToggle.setAttribute('aria-expanded',String(expanded || this.hasAttribute('data-explorer-preview')));
      } else {
        this.closeExplorerPreview();
        this.explorerToggle.remove();
      }
      this.dataset.specialTab = String(Boolean(current && ['new','web','terminal'].includes(current.kind)));
      this.frameLayer.hidden = !framed; this.content.hidden = framed;
      for (const views of this.views.values()) for (const tab of views.values()) if (tab.frame) {
        tab.frame.hidden = tab.frame !== current?.frame;
        tab.browser?.sync(!this.hidden && this.dataset.view === 'content' && !tab.frame.hidden);
        if (tab.kind === 'terminal') {
          this.syncTerminalFrame(tab,!this.hidden && this.dataset.view === 'content' && !tab.frame.hidden);
        }
      }
      this.syncTerminalPanel(fileTab || launcher);
      this.previewMatches.queue();
    }
    syncTerminalFrame(terminal,shown) {
      const frame = terminal.frame;
      if (!frame || this.dataset.paneSwipePanel === 'incoming') return;
      const visible = shown && frame.clientHeight > 0;
      const start = visible && terminal.frameReady && terminal.startTerminal === true;
      const scrollbar = this.closest('agentbot-workspace')?.terminalScrollbarColor;
      frame.contentWindow?.postMessage({type:'agentbot-workspace-visibility',visible,start,scrollbar},window.location.origin);
      if (start) terminal.startTerminal = false;
    }
    terminalPanelShortcut = event => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || !event.ctrlKey
        || event.shiftKey || event.altKey || event.metaKey || (event.code !== 'Backquote' && event.key !== '`')) return;
      const toggle = this.terminalPanelButton;
      if (this.hidden || this.toolbar.hidden || !toggle.isConnected || toggle.disabled || document.querySelector('dialog[open]')
        || (narrowFileLayout() && this.dataset.view !== 'content') || this.closest('agentbot-workspace')?.filesPanel !== this) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      if (!this.terminalPanelBody.hidden && this.terminalPanel.contains(document.activeElement)) toggle.focus({preventScroll:true});
      toggle.click();
    };
    installTerminalPanel(main) {
      const panel = this.terminalPanel = element('section',undefined,'workspace-terminal-panel');
      panel.id = 'workspace-terminal-panel-'+instanceId(); panel.hidden = true; panel.setAttribute('aria-label','底部面板');
      const body = this.terminalPanelBody = element('div',undefined,'workspace-terminal-body');
      body.id = panel.id+'-body';
      const header = element('header',undefined,'workspace-terminal-header');
      const collapse = this.terminalPanelCollapse = iconControl('button','moreTabs','折叠底部面板','workspace-terminal-collapse');
      collapse.setAttribute('aria-controls',body.id);
      const tabs = this.panelTabStrip = element('div',undefined,'workspace-panel-tabs');
      tabs.setAttribute('role','tablist'); tabs.setAttribute('aria-label','底部面板标签');
      tabs.addEventListener('wheel',scrollStripWheel,{passive:false});
      const add = this.panelAddTab = iconControl('button','plus','新建终端','workspace-panel-add');
      const close = this.terminalPanelClose = iconControl('button','close','关闭底部面板并结束栏内所有终端','workspace-terminal-close');
      close.setAttribute('aria-controls',panel.id);
      header.append(collapse,tabs,add,close);
      const divider = this.terminalPanelDivider = element('div',undefined,'workspace-terminal-divider');
      divider.tabIndex = 0; divider.setAttribute('role','separator'); divider.setAttribute('aria-orientation','horizontal');
      divider.setAttribute('aria-controls',body.id); divider.setAttribute('aria-label','调整底部终端高度');
      panel.append(divider,header,body); main.append(panel);
      this.panelTabs = new Map(); this.panelTabNumber = 0; this.activePanelTab = undefined;
      this.terminalPanelOpen = false; this.terminalPanelCollapsed = false;
      const toggle = this.terminalPanelButton = iconControl('button','bottomPanel','打开底部面板','toggle-terminal-panel');
      toggle.setAttribute('aria-controls',panel.id);
      toggle.setAttribute('aria-keyshortcuts','Control+`');
      window.addEventListener('keydown',this.terminalPanelShortcut);
      toggle.onclick = () => {
        if (this.closingTerminalPanel) return;
        this.terminalPanelOpen = !this.terminalPanelOpen || this.terminalPanelCollapsed;
        this.terminalPanelCollapsed = false;
        if (this.terminalPanelOpen && !this.panelTabs.size) this.addPanelTerminal();
        else this.updateTerminalPanel();
      };
      collapse.onclick = () => {
        if (!this.panelTabs.size) { this.addPanelTerminal(); return; }
        this.terminalPanelCollapsed = !this.terminalPanelCollapsed; this.updateTerminalPanel();
      };
      add.onclick = () => this.addPanelTerminal()?.button.focus({preventScroll:true});
      close.onclick = () => this.closeTerminalPanel();
      tabs.onkeydown = event => {
        if (event.target.getAttribute('role') !== 'tab' || !['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
        const list = [...this.panelTabs.values()], index = list.findIndex(tab => tab.button === event.target);
        if (index === -1) return;
        event.preventDefault();
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? list.length-1
          : (list.length+index+(event.key === 'ArrowRight' ? 1 : -1))%list.length;
        this.selectPanelTab(list[next]); list[next].button.focus({preventScroll:true});
      };
      const bounds = () => {
        const height = main.clientHeight, headerHeight = header.offsetHeight;
        return {min:Math.max(headerHeight,Math.min(120,Math.round(height*.55))),max:Math.max(headerHeight,Math.round(height*.72))};
      };
      const describe = (height,{min,max}) => {
        divider.setAttribute('aria-valuemin',String(min)); divider.setAttribute('aria-valuemax',String(max));
        divider.setAttribute('aria-valuenow',String(height));
      };
      this.terminalPanelSize = new ResizeObserver(() => {
        if (!divider.hidden && panel.offsetHeight) describe(panel.offsetHeight,bounds());
      });
      this.terminalPanelSize.observe(panel);
      const resize = (height,range) => {
        const size = Math.round(Math.max(range.min,Math.min(height,range.max)));
        panel.style.setProperty('--terminal-panel-height',size+'px');
      };
      divider.onkeydown = event => {
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
        event.preventDefault(); resize(panel.offsetHeight+(event.key === 'ArrowUp'?24:-24),bounds());
        this.updateDiffNavigation(); this.queueSourceWindow();
      };
      divider.onpointerdown = event => {
        if (event.button !== 0 || this.endTerminalResize) return;
        const {pointerId,clientY:startY} = event, startHeight = panel.offsetHeight, range = bounds();
        divider.setPointerCapture(pointerId); event.preventDefault();
        this.classList.add('is-terminal-resizing'); divider.classList.add('is-dragging');
        let frame, pendingY;
        const apply = y => resize(startHeight+startY-y,range);
        const move = next => {
          if (next.pointerId !== pointerId) return;
          pendingY = next.clientY;
          if (frame === undefined) frame = window.requestAnimationFrame(() => {
            frame = undefined; apply(pendingY);
          });
        };
        const end = next => {
          if (next && next.pointerId !== pointerId) return;
          this.endTerminalResize = undefined;
          window.removeEventListener('pointermove',move);
          window.removeEventListener('pointerup',end); window.removeEventListener('pointercancel',end);
          divider.removeEventListener('lostpointercapture',end);
          if (frame !== undefined) window.cancelAnimationFrame(frame);
          if (next?.type === 'pointerup' && (pendingY !== undefined || next.clientY !== startY)) apply(next.clientY);
          this.classList.remove('is-terminal-resizing'); divider.classList.remove('is-dragging');
          if (divider.hasPointerCapture(pointerId)) divider.releasePointerCapture(pointerId);
          if (this.isConnected) { this.updateDiffNavigation(); this.queueSourceWindow(); }
        };
        this.endTerminalResize = end;
        window.addEventListener('pointermove',move);
        window.addEventListener('pointerup',end); window.addEventListener('pointercancel',end);
        divider.addEventListener('lostpointercapture',end);
      };
    }
    updateTerminalPanel() {
      this.saveScroll(); this.syncFrames();
      this.updateDiffNavigation(); this.queueSourceWindow();
    }
    addPanelTerminal() {
      if (!this.fileApi || this.closingTerminalPanel) return;
      const path = instanceId(), title = '终端 '+(++this.panelTabNumber);
      const row = element('div',undefined,'workspace-panel-tab');
      const button = element('button',undefined,'workspace-panel-tab-label');
      const close = iconControl('button','close','关闭'+title+'标签','workspace-panel-tab-close');
      const content = element('div',undefined,'workspace-panel-tab-content');
      const id = 'workspace-panel-tab-'+path;
      button.type = 'button'; button.id = id; button.setAttribute('role','tab'); button.setAttribute('aria-controls',id+'-content');
      button.append(icon('terminal'),element('span',title));
      content.id = id+'-content'; content.setAttribute('role','tabpanel'); content.setAttribute('aria-labelledby',id);
      const tab = {kind:'terminal',path,title,row,button,close,content,startTerminal:true};
      button.onclick = () => this.selectPanelTab(tab);
      close.onclick = () => this.closeTerminalTab(tab,close,() => this.closePanelTab(tab));
      row.append(button,close); this.panelTabStrip.append(row); this.terminalPanelBody.append(content);
      this.panelTabs.set(path,tab); this.selectPanelTab(tab);
      return tab;
    }
    selectPanelTab(tab) {
      this.activePanelTab = tab; this.terminalPanelOpen = true; this.terminalPanelCollapsed = false;
      this.updateTerminalPanel(); tab.button.scrollIntoView({block:'nearest',inline:'nearest'});
    }
    closePanelTab(tab) {
      if (!this.panelTabs.has(tab.path)) return;
      const tabs = [...this.panelTabs.values()], index = tabs.indexOf(tab);
      tab.controller?.abort(); this.panelTabs.delete(tab.path);
      tab.content.remove(); tab.row.remove();
      if (this.activePanelTab === tab) this.activePanelTab = tabs[index+1] || tabs[index-1];
      if (!this.activePanelTab) {
        this.terminalPanelOpen = this.terminalPanelCollapsed = false;
        this.terminalPanelClose.dataset.tooltip = this.terminalPanelClose.getAttribute('aria-label');
      }
      this.updateTerminalPanel();
      if (!this.closingTerminalPanel) (this.activePanelTab?.button || this.terminalPanelButton).focus({preventScroll:true});
    }
    async closeTerminalPanel() {
      if (this.closingTerminalPanel || !this.panelTabs.size) return;
      const close = this.terminalPanelClose;
      this.closingTerminalPanel = close.disabled = this.panelAddTab.disabled = true;
      try {
        const tabs = [...this.panelTabs.values()];
        await Promise.all(tabs.map(tab => this.closeTerminalTab(tab,tab.close,() => this.closePanelTab(tab))));
      } finally {
        this.closingTerminalPanel = close.disabled = this.panelAddTab.disabled = false;
        if (this.panelTabs.size) close.dataset.tooltip = '有终端关闭失败，点击重试';
        this.updateTerminalPanel();
        if (document.activeElement === document.body || this.terminalPanel.contains(document.activeElement)) {
          (this.terminalPanel.hidden ? this.terminalPanelButton : close).focus({preventScroll:true});
        }
      }
    }
    closeTerminalTab(tab,button,remove) {
      if (tab.closing) return tab.closing;
      const close = tab.frame?.contentWindow?.agentbotCloseWorkspaceTerminal;
      if (!close) { remove(); return; }
      button.disabled = true; button.dataset.tooltip = button.getAttribute('aria-label');
      tab.closing = close().then(remove,error => {
        button.dataset.tooltip = '关闭终端失败：'+error.message;
      }).finally(() => { tab.closing = undefined; button.disabled = false; });
      return tab.closing;
    }
    syncTerminalPanel(supported) {
      // Switching explorer lists only hides the preview in the single-pane layout.
      const previewVisible = this.dataset.view === 'content' || !narrowFileLayout();
      const open = Boolean(supported && previewVisible && this.terminalPanelOpen && this.fileApi);
      const expanded = open && !this.terminalPanelCollapsed;
      this.terminalPanel.hidden = !open;
      this.terminalPanelBody.hidden = this.terminalPanelDivider.hidden = !expanded;
      this.terminalPanel.classList.toggle('is-collapsed',!expanded);
      this.terminalPanelCollapse.setAttribute('aria-expanded',String(expanded));
      const collapseLabel = expanded ? '折叠底部面板' : '展开底部面板';
      this.terminalPanelCollapse.dataset.tooltip = collapseLabel; this.terminalPanelCollapse.setAttribute('aria-label',collapseLabel);
      if (!expanded || this.hidden) this.endTerminalResize?.();
      const label = !this.fileApi ? '当前预览没有可用的终端目录' : expanded ? '隐藏底部面板' : open ? '展开底部面板' : '打开底部面板';
      const button = this.terminalPanelButton;
      button.disabled = !this.fileApi;
      button.dataset.tooltip = label; button.setAttribute('aria-label',label); button.setAttribute('aria-pressed',String(expanded));
      for (const tab of this.panelTabs.values()) {
        const selected = tab === this.activePanelTab;
        const visible = selected && expanded && !this.closingTerminalPanel && !this.hidden && this.dataset.paneSwipePanel !== 'incoming';
        tab.button.setAttribute('aria-selected',String(selected)); tab.button.tabIndex = selected ? 0 : -1;
        tab.content.hidden = !selected;
        if (tab.kind !== 'terminal') continue;
        if (visible && !tab.frame && !tab.controller && !tab.error) void this.loadPanelTerminal(tab);
        this.syncTerminalFrame(tab,visible);
      }
    }
    async terminalFrame(terminal,controller) {
      const app = this.closest('agentbot-workspace'), api = this.fileApi;
      await app.sessions?.sessionCheck;
      if (controller.signal.aborted) return;
      const {url:address} = await this.request('terminal',{instance:terminal.path},controller,undefined,undefined,api);
      if (controller.signal.aborted) return;
      const url = workspaceClient.url(address), terminalBase = workspaceClient.url(api).pathname.replace(/\/workspace(?:\/[^/]*)?$/u,'/terminal/');
      if (url.origin !== window.location.origin || url.username || url.password || !url.pathname.startsWith(terminalBase)
        || !/^[A-Za-z0-9_-]{8}$/u.test(url.pathname.slice(terminalBase.length)) || url.search || url.hash) throw new Error('终端服务返回了无效地址。');
      const frame = element('iframe',undefined,'workspace-frame workspace-terminal-frame');
      frame.title = terminal.title || 'Terminal'; frame.referrerPolicy = 'no-referrer';
      frame.addEventListener('load',() => {
        // Terminal keystrokes stay in the iframe. Capture the panel shortcut before xterm handles it.
        if (this.terminalPanelBody.contains(frame)) frame.contentDocument?.addEventListener('keydown',this.terminalPanelShortcut,true);
        terminal.frameReady = true; this.syncFrames();
      });
      frame.src = url.href;
      return frame;
    }
    terminalFailure(container,error,retry,isCurrent) {
      const app = this.closest('agentbot-workspace');
      this.notice(container,'打开终端失败：'+error.message,retry);
      if (error.status === 401 && app.sessions && !app.sessions.csrf) {
        const login = element('button','登录工作台');
        login.onclick = () => app.sessions.showLogin(() => {
          if (app.filesPanel !== this || !isCurrent()) return;
          app.navigate(() => app.selectPane('files')); void retry();
        });
        container.append(login);
      }
    }
    async loadPanelTerminal(tab) {
      const controller = tab.controller = new AbortController();
      const loading = element('div','正在连接终端…','workspace-terminal-loading');
      loading.setAttribute('role','status'); tab.content.replaceChildren(loading);
      try {
        const frame = await this.terminalFrame(tab,controller);
        if (!frame || !this.isConnected || controller.signal.aborted) return;
        tab.frame = frame;
        tab.content.replaceChildren(frame); this.syncFrames();
      } catch (error) {
        if (!this.isConnected || controller.signal.aborted) return;
        tab.error = true;
        this.terminalFailure(tab.content,error,() => {
          tab.error = false; this.syncFrames();
        },() => this.activePanelTab === tab && !this.terminalPanelBody.hidden);
      } finally {
        tab.controller = undefined;
      }
    }
    createAddressPicker(label,placeholder,optionsLabel) {
      const address = element('div',undefined,'workspace-address'), field = element('div',undefined,'workspace-address-field'), input = element('input'), list = element('div',undefined,'address-options');
      list.id = 'workspace-address-options-'+instanceId(); list.setAttribute('role','listbox'); list.setAttribute('aria-label',optionsLabel); list.hidden = true;
      input.placeholder = placeholder; input.setAttribute('aria-label',label); input.maxLength = 4096; input.autocomplete = 'off'; input.spellcheck = false;
      input.setAttribute('role','combobox'); input.setAttribute('aria-autocomplete','list'); input.setAttribute('aria-controls',list.id); input.setAttribute('aria-expanded','false');
      return {address,input,list,field,sequence:0,items:[],index:-1,editing:false};
    }
    attachAddressBreadcrumbs(picker,label,edit,dismiss) {
      const {field,list} = picker;
      const breadcrumbs = picker.breadcrumbs = element('div',undefined,'address-breadcrumbs');
      breadcrumbs.tabIndex = -1; breadcrumbs.setAttribute('role','combobox'); breadcrumbs.setAttribute('aria-label',label);
      breadcrumbs.setAttribute('aria-controls',list.id); breadcrumbs.setAttribute('aria-expanded','false');
      breadcrumbs.onpointerdown = event => {
        if (event.target === breadcrumbs && event.button === 0 && !event.shiftKey && addressPathSelection(breadcrumbs)) {
          window.getSelection().removeAllRanges();
        }
      };
      breadcrumbs.onclick = event => {
        if (event.target === breadcrumbs && !addressPathSelection(breadcrumbs)) edit();
      };
      breadcrumbs.ondblclick = () => edit();
      breadcrumbs.addEventListener('copy',event => {
        const range = addressPathSelection(breadcrumbs);
        if (!range || !event.clipboardData) return;
        event.clipboardData.setData('text/plain',range.toString());
        event.preventDefault();
      });
      breadcrumbs.addEventListener('wheel',event => {
        if (event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
        const left = breadcrumbs.scrollLeft;
        breadcrumbs.scrollLeft += event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? breadcrumbs.clientWidth : 1);
        if (breadcrumbs.scrollLeft !== left) event.preventDefault();
      },{passive:false});
      breadcrumbs.onkeydown = event => {
        if (event.key === 'F2') { event.preventDefault(); edit(); }
        else if (picker.browse && event.key === 'Escape') { event.preventDefault(); dismiss(); }
        else if (picker.browse && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
          event.preventDefault(); this.moveAddressOption(picker,event.key === 'ArrowDown' ? 1 : -1);
        } else if (picker.browse && event.target === breadcrumbs && event.key === 'Enter' && picker.items[picker.index]) {
          event.preventDefault(); picker.choose(picker.items[picker.index]);
        }
      };
      field.append(breadcrumbs);
    }
    bindAddressInput(picker,{active,changed,suggest,submit,escape}) {
      const {input,list} = picker;
      input.oninput = changed;
      input.addEventListener('compositionstart',() => { picker.composing = true; changed(); });
      input.addEventListener('compositionend',event => { picker.composing = false; changed(event); });
      input.onkeydown = event => {
        if (!active() || picker.composing || event.isComposing) return;
        if (event.key === 'Escape') {
          event.preventDefault(); escape();
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          const direction = event.key === 'ArrowDown' ? 1 : -1;
          if (list.hidden || !picker.items.length) suggest(direction);
          else this.moveAddressOption(picker,direction);
        } else if (event.key === 'Enter') {
          event.preventDefault();
          const item = !list.hidden && picker.value === input.value && picker.items[picker.index];
          if (item) picker.choose(item);
          else submit();
        }
      };
    }
    createExplorerAddress(form) {
      const picker = this.createAddressPicker('文件或目录路径','文件或目录路径','匹配的文件和目录');
      const {field,input,list} = picker;
      const pencil = iconControl('button','pencil','编辑路径','edit-directory-path');
      pencil.type = 'button';
      const dismiss = () => {
        this.hideAddressSuggestions(picker);
        picker.browse = undefined;
      };
      const render = path => {
        input.value = path;
        input.hidden = !!path;
        pencil.hidden = picker.breadcrumbs.hidden = !path;
        if (path) this.renderAddressSegments(picker,path,'',browse);
      };
      const edit = () => {
        dismiss();
        picker.breadcrumbs.hidden = pencil.hidden = true;
        input.hidden = false;
        input.focus({preventScroll:true}); input.select();
      };
      const open = address => {
        if (!address || this.directoryPending) return;
        dismiss();
        void this.directoryAction('open-path',{address});
      };
      const choose = item => {
        this.directoryError.hidden = true;
        if (!item.directory) { open(item.path); return; }
        picker.base = item.path;
        render(item.path);
        browse(item.path);
      };
      const browse = (parent,current) => {
        const state = this.beginAddressBrowse(picker,{current});
        const active = () => this.choosingDirectory && input.isConnected && picker.browse === state;
        void this.loadAddressPage(picker,active,controller => this.hostEntries(parent,state.page,'',controller.signal),
          choose,'此目录没有可打开的文件或目录。');
      };
      const typed = () => unquotePath(input.value);
      const submit = () => { if (typed()) open(hostPath(typed(),picker.base)); };
      const suggest = direction => {
        this.directoryError.hidden = true;
        this.matchHostAddress(picker,typed(),picker.base,direction,choose);
      };
      this.attachAddressBreadcrumbs(picker,'浏览文件或目录路径',edit,dismiss);
      const {breadcrumbs} = picker;
      breadcrumbs.tabIndex = 0;
      breadcrumbs.addEventListener('keydown',event => {
        if (event.defaultPrevented || event.target !== breadcrumbs) return;
        if (event.key === 'Enter') { event.preventDefault(); submit(); }
        else if (event.key?.length === 1 && !event.altKey && !event.metaKey && !event.ctrlKey) edit();
      });
      breadcrumbs.addEventListener('paste',event => {
        const value = event.clipboardData?.getData('text/plain');
        if (value) { event.preventDefault(); edit(); input.value = value; suggest(); }
      });
      pencil.onclick = edit;
      field.append(input,pencil,list); form.append(field);
      field.addEventListener('focusout',event => {
        if (field.contains(event.relatedTarget)) return;
        dismiss();
        if (!input.hidden && typed()) render(hostPath(typed(),picker.base));
      });
      this.bindAddressInput(picker,{
        active:() => this.choosingDirectory && input.isConnected, suggest,submit,
        changed:event => { if (picker.composing || event?.isComposing) dismiss(); else suggest(); },
        escape:() => { dismiss(); render(picker.base); breadcrumbs.focus({preventScroll:true}); },
      });
      form.onsubmit = event => { event.preventDefault(); if (!picker.composing) submit(); };
      const reset = focus => {
        dismiss();
        picker.base = this.treeRoot || '~';
        render(picker.base);
        if (focus) breadcrumbs.focus({preventScroll:true});
      };
      return {input,edit,dismiss,reset};
    }
    createProjectAddress(loadDirectories,onChange) {
      const picker = this.createAddressPicker('目录路径','输入主机上的绝对目录路径','选择项目目录');
      const {address,field,input,list} = picker;
      field.append(input);
      input.id = list.id+'-path';
      let beforeEdit = '';
      const dismiss = () => {
        this.hideAddressSuggestions(picker);
        picker.browse = undefined;
      };
      const edit = () => {
        dismiss();
        beforeEdit = input.value;
        picker.breadcrumbs.hidden = true; input.hidden = false;
        input.focus({preventScroll:true}); input.select();
      };
      const browse = (parent,current) => {
        const state = this.beginAddressBrowse(picker,{current});
        const active = () => input.isConnected && picker.browse === state;
        const load = controller => loadDirectories(parent,state.page,controller.signal);
        void this.loadAddressPage(picker,active,load,item => {
          renderPath(item.path);
          browse(item.path);
        },'此目录没有子目录。');
      };
      const renderPath = path => {
        beforeEdit = input.value = path;
        input.hidden = /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+|\/)/iu.test(path);
        picker.breadcrumbs.hidden = !input.hidden;
        if (input.hidden) this.renderAddressSegments(picker,path,'',browse);
        onChange();
      };
      const setPath = path => { dismiss(); renderPath(path); };
      this.attachAddressBreadcrumbs(picker,'浏览项目目录',edit,dismiss);
      picker.breadcrumbs.hidden = true;
      field.append(list); address.append(field);
      field.addEventListener('focusout',event => {
        if (field.contains(event.relatedTarget)) return;
        if (input.hidden) dismiss();
        else setPath(input.value.trim().replace(/^"(.+)"$/u,'$1'));
      });
      input.oninput = onChange;
      input.addEventListener('keydown',event => {
        if (event.key !== 'Escape' || event.isComposing || !beforeEdit) return;
        event.preventDefault(); setPath(beforeEdit); picker.breadcrumbs.focus({preventScroll:true});
      });
      return {address,input,setPath,dismiss};
    }
    renderAddress(tab, hint) {
      this.disposeAddressPicker();
      const picker = this.addressPicker = this.createAddressPicker('文件路径或网页地址','文件、目录或 https://…','匹配的项目文件');
      const {address,input,list,field} = picker;
      this.addressInput = input;
      const fileAddress = ['file','diff'].includes(tab.kind);
      Object.assign(picker,{hint,tab,fileAddress,key:tab.key});
      const active = () => input.isConnected && this.addressPicker === picker && this.activeKey === tab.key;
      picker.outside = event => { if (!field.contains(event.target)) this.dismissAddress(picker); }; if (!this.hidden) this.setAddressPickerVisible(true);
      const changed = event => { if (!active()) return; picker.lookupController?.abort(); picker.submission = (picker.submission || 0)+1; this.tabs.get(tab.key).draft = input.value; if (picker.composing || event?.isComposing) this.hideAddressSuggestions(picker); else this.suggestAddress(picker); };
      this.bindAddressInput(picker,{
        active,changed,suggest:direction => this.suggestAddress(picker,direction),
        submit:() => this.openAddress(input.value,hint,tab.key),
        escape:() => { picker.lookupController?.abort(); picker.submission = (picker.submission || 0)+1; this.hideAddressSuggestions(picker); },
      });
      input.onfocus = () => { if (active() && !picker.composing) this.suggestAddress(picker); };
      field.addEventListener('focusout',event => { if (!field.contains(event.relatedTarget)) this.dismissAddress(picker); });
      field.append(input);
      if (fileAddress && !absoluteFilePath(tab.path) && this.previewApi(tab.source)) {
        this.attachAddressBreadcrumbs(picker,'浏览文件路径',() => this.editAddress(picker),() => this.dismissAddress(picker));
      }
      field.append(list);
      if (fileAddress || tab.kind === 'web') {
        const actions = element('div',undefined,'address-field-actions');
        if (fileAddress) {
          const zoom = picker.zoom = iconControl('button','zoomIn','恢复预览缩放','reset-preview-zoom');
          zoom.onclick = () => {
            this.hideAddressSuggestions(picker);
            this.closest('agentbot-workspace').setPreviewFontSize(defaultPreviewFontSize);
            this.content.focus({preventScroll:true});
          };
          actions.append(zoom); this.updatePreviewZoom();
        }
        const refresh = picker.refresh = iconControl('button','refresh','刷新视图','refresh-address');
        refresh.type = 'button';
        refresh.onclick = event => {
          if (!active()) return;
          const refocus = event.detail === 0 && document.activeElement === refresh;
          this.dismissAddress(picker);
          this.saveScroll();
          tab.filePreviews?.clear();
          void this.loadTab(tab,true);
          if (refocus && !refresh.isConnected) this.addressPicker?.refresh?.focus({preventScroll:true});
        };
        actions.append(refresh); field.append(actions);
      }
      address.append(this.navigationBack,this.navigationForward,field);
      const app = this.closest('agentbot-workspace');
      const expand = picker.expand = iconControl('button','expandFiles','展开文件区','toggle-file-expansion');
      expand.type = 'button'; expand.onclick = () => app.togglePanel('chat');
      address.append(expand);
      this.updateFileExpansion(app.panelCollapsed('chat'));
      this.toolbar.append(address); this.updateAddress(); return input;
    }
    updateFileExpansion(expanded) {
      const button = this.addressPicker?.expand;
      if (!button || button.getAttribute('aria-pressed') === String(expanded)) return;
      const label = expanded ? '恢复聊天栏' : '展开文件区';
      button.replaceChildren(icon(expanded ? 'restoreFiles' : 'expandFiles'));
      button.dataset.tooltip = label; button.setAttribute('aria-label',label); button.setAttribute('aria-pressed',String(expanded));
    }
    appendLayoutControls(actions) {
      actions.append(this.terminalPanelButton);
      const expand = this.addressPicker?.expand;
      if (expand) actions.append(expand);
      actions.append(this.explorerToggle);
    }
    closeExplorerPreview() {
      if (!this.hasAttribute('data-explorer-preview')) return;
      clearTimeout(this.explorerPreviewTimer);
      this.saveTreeScroll();
      this.removeAttribute('data-explorer-preview');
      this.explorerToggle.setAttribute('aria-expanded','false');
      this.closest('agentbot-workspace')?.scrollbars.queue();
    }
    deferExplorerPreviewClose() {
      if (!this.hasAttribute('data-explorer-preview')) return;
      clearTimeout(this.explorerPreviewTimer);
      this.explorerPreviewTimer = setTimeout(() => {
        const app = this.closest('agentbot-workspace'), hovered = app?.scrollbars.hovered, focused = document.activeElement;
        if (hovered?.has(this.explorerToggle) || hovered?.has(this.explorerPane) || this.explorerPane.contains(app?.annotations?.referenceTrigger ?? null)) return;
        if (this.explorerPane.contains(focused) && focused.matches('input,textarea,select,[contenteditable=true]')) return;
        this.closeExplorerPreview();
      },150);
    }
    setLauncherExplorer(tab,expanded) {
      this.saveScroll();
      tab.explorerExpanded = expanded;
      this.dataset.view = 'content';
      this.syncFrames(); this.restoreScroll();
    }
    hasTextPreview() {
      return this.renderedKey === this.activeKey && Boolean(this.content.querySelector('pre.code,.markdown-body'));
    }
    hasCodePreview() {
      const code = this.tabs.get(this.activeKey)?.preview?.code;
      return this.renderedKey === this.activeKey && code && this.content.contains(code);
    }
    get wrap() { return this.content.hasAttribute('data-wrap'); }
    toggleWrap() {
      if (!this.hasCodePreview()) return;
      this.setWrap(!this.wrap);
      const app = this.closest('agentbot-workspace');
      if (app.profileDisplay) app.saveDisplay({previewWrap:this.wrap});
      else put(previewWrapKey,this.wrap);
    }
    setWrap(enabled) {
      if (this.wrap === enabled) return;
      const anchor = this.previewReadingAnchor();
      this.content.toggleAttribute('data-wrap',enabled);
      this.restorePreviewReadingAnchor(anchor);
      this.positionPreviewCaret();
      this.previewMatches.queue();
      this.updateDiffNavigation();
      this.queueSourceWindow();
      this.closest('agentbot-workspace').annotations?.refresh();
    }
    updatePreviewZoom() {
      const button = this.addressPicker?.zoom;
      if (!button) return;
      const size = this.closest('agentbot-workspace').previewFontSize ?? defaultPreviewFontSize;
      button.hidden = size === defaultPreviewFontSize || !this.hasTextPreview();
      if (button.hidden) return;
      const percent = Math.round(size/defaultPreviewFontSize*100), glyph = size > defaultPreviewFontSize ? 'zoomIn' : 'zoomOut';
      if (button.dataset.zoomIcon !== glyph) { button.dataset.zoomIcon = glyph; button.replaceChildren(icon(glyph)); }
      button.dataset.tooltip = `预览缩放 ${percent}%`;
      button.setAttribute('aria-label',`预览缩放 ${percent}%，点击恢复 100%`);
    }
    updateAddress() {
      const tab = this.tabs.get(this.activeKey); if (!this.addressInput || !tab) return;
      const suffix = (tab.hash || '').replace(/^#L(\d+)$/u,':$1');
      this.addressInput.value = tab.draft ?? (['file','diff'].includes(tab.kind)?tab.path+suffix:tab.kind==='web'?tab.browser?.url ?? tab.path:'');
      const picker = this.addressPicker;
      if (picker?.tab === tab && picker.breadcrumbs) this.renderAddressPath(picker,tab,suffix);
    }
    setTaskDirectories(directories = []) {
      if (JSON.stringify(this.taskDirectories) === JSON.stringify(directories)) return;
      this.taskDirectories = directories;
      if (this.choosingDirectory) this.renderDirectoryPanel();
      this.renderTabs();
      const current = this.tabs.get(this.activeKey);
      if (current?.kind === 'new' && current.launch) this.renderTaskDirectories(current);
    }
    renderTaskDirectories(tab) {
      tab.launch.querySelector('.launch-directories')?.remove();
      if (!this.taskDirectories?.length) return;
      const section = element('section',undefined,'launch-directories'), list = element('ul');
      section.append(element('h3','任务目录'),list);
      for (const directory of this.taskDirectories) {
        const row = element('li'), button = element('button',undefined,'launch-directory');
        button.dataset.referenceDirectory = directory.path;
        const label = element('span',undefined,'launch-directory-label');
        label.append(element('strong',directory.name),element('span',directory.path,'launch-directory-path'));
        button.append(icon('folder'),label);
        button.dataset.tooltip = directory.path; button.dataset.tooltipOverflow = '.launch-directory-path';
        button.onclick = () => void this.openDirectoryInTree(directory.id);
        row.append(button); list.append(row);
      }
      tab.launch.append(section);
    }
    async loadSpecialTab(tab, forceRefresh, generation, controller) {
      if (tab.kind === 'terminal') {
        this.disposeAddressPicker(); this.toolbar.replaceChildren(); this.toolbar.hidden = true;
        const current = () => this.isConnected && generation === this.generation && this.tabs.get(this.activeKey) === tab;
        try {
          if (!tab.frame) {
            this.content.replaceChildren();
            const frame = await this.terminalFrame(tab,controller);
            if (!frame || !current()) return;
            tab.frame = frame; this.frameLayer.append(frame);
          } else if (forceRefresh) {
            tab.frameReady = false; tab.frame.src = tab.frame.src;
          }
          this.renderedKey = tab.key; this.syncFrames(); this.queuePersist();
        } catch (error) {
          if (current()) this.terminalFailure(this.content,error,() => this.loadTab(tab,true),
            () => this.dataset.view === 'content' && this.tabs.get(this.activeKey) === tab);
        }
        return;
      }
      this.toolbar.hidden = false; this.toolbar.replaceChildren();
      const browser = tab.kind === 'web' && platform.browser;
      const hint = element('p',tab.kind === 'web' && !browser?'网页仍可能受网站嵌入策略、第三方 Cookie 或混合内容限制，可在新窗口打开。':appBase?'输入文件、目录路径或 HTTP / HTTPS 网址。':'输入项目内文件路径或 HTTP / HTTPS 网址。','launch-hint'), input = this.renderAddress(tab,hint);
      const actions = element('div',undefined,'workspace-view-actions'); this.toolbar.append(actions);
      const list = iconControl('button','tree','返回文件列表','mobile-list'); list.onclick = () => this.showList(); actions.append(list);
      if (tab.kind === 'new') {
        this.appendLayoutControls(actions);
        if (!tab.launch) {
          const launch = element('div',undefined,'workspace-launchpad'), actions = element('div',undefined,'launch-actions');
          for (const [kind,label] of [['file','打开文件'],['web','打开网页'],['terminal','打开 Terminal']]) {
            const button = element('button'); button.append(icon(kind),element('span',label)); button.dataset.launch = kind;
            if (!this.fileApi && (kind === 'terminal' || kind === 'file' && !appBase)) button.disabled = true;
            actions.append(button);
          }
          launch.append(element('h2','新标签'),actions); tab.launch = launch;
        }
        for (const button of tab.launch.querySelectorAll('[data-launch]')) button.onclick = () => {
          const kind = button.dataset.launch;
          if (kind === 'terminal') { this.openFile(tab.path,'terminal',undefined,undefined,tab.key); return; }
          if (kind === 'file') {
            const compact = narrowFileLayout();
            this.navigate(() => {
              this.selectList('files',false);
              if (!this.treeApi) this.showDirectoryChooser(true);
              if (compact) this.showList();
              else this.setLauncherExplorer(tab,true);
            });
            if (compact) return;
          }
          input.placeholder = kind === 'file' ? (appBase?'文件或目录路径':'项目内完整文件路径') : '网址（自动补齐协议）';
          input.focus(); this.suggestAddress(this.addressPicker);
        };
        tab.launch.querySelector('.launch-hint')?.remove(); tab.launch.append(hint); this.renderTaskDirectories(tab);
        this.content.replaceChildren(tab.launch); this.renderedKey = tab.key; this.syncFrames(); return;
      }
      try {
        const external = iconControl('a','external',browser?'在系统浏览器中打开':'新窗口打开');
        external.href = tab.path; external.target = '_blank'; external.rel = 'noopener noreferrer'; actions.append(external);
        if (browser) {
          if (!tab.browser) {
            tab.browser = new SidebarBrowser(this,tab,webAddress(tab.path));
            tab.frame = tab.browser.slot;
            this.frameLayer.append(tab.frame);
          }
          tab.browser.attach(external,forceRefresh);
          this.renderedKey = tab.key; this.syncFrames(); this.queuePersist();
          return;
        }
        if (!tab.frame) {
          this.content.replaceChildren(element('div','正在打开…','content-empty')); this.syncFrames();
          if (!this.isConnected || generation !== this.generation || !this.tabs.has(tab.key)) return;
          const url = new URL(webAddress(tab.path));
          const frame = element('iframe',undefined,'workspace-frame'); frame.title = this.tabTitle(tab); frame.referrerPolicy = 'strict-origin-when-cross-origin';
          frame.setAttribute('sandbox','allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals allow-pointer-lock allow-orientation-lock allow-presentation allow-storage-access-by-user-activation');
          frame.setAttribute('allow','autoplay; fullscreen; encrypted-media; picture-in-picture; clipboard-write; storage-access');
          frame.addEventListener('load',() => { tab.frameReady = true; this.syncFrames(); });
          frame.src = url.toString(); tab.frame = frame; this.frameLayer.append(frame);
        } else if (forceRefresh) tab.frame.src = tab.frame.src;
        this.loadWebTitle(tab,forceRefresh);
        const label = element('span','无法内嵌时在新窗口打开','frame-hint'); label.dataset.tooltip = hint.textContent; actions.append(label);
        this.renderedKey = tab.key; this.syncFrames(); this.queuePersist();
      } catch (error) {
        if (!this.isConnected || generation !== this.generation) return;
        this.notice(this.content,'打开网页失败：'+error.message,() => this.loadTab(tab,true));
      }
    }
    get previewScroll() {
      return filePreviewScroll(this.content);
    }
    previewReadingAnchor() {
      const content = this.content;
      if (!(content.scrollTop > 0) || this.renderedKey !== this.activeKey) return;
      const preview = this.tabs.get(this.activeKey)?.preview;
      const root = preview?.markdown ?? preview?.code?.firstElementChild;
      if (!root || !content.contains(root)) return;
      const view = content.getBoundingClientRect();
      const node = nearbyPreviewBlocks(root.children,view.top,view.bottom).next().value;
      if (node) return {node,offset:node.getBoundingClientRect().top-view.top};
    }
    restorePreviewReadingAnchor(anchor) {
      if (!anchor || !this.content.contains(anchor.node)) return;
      const {top,height} = anchor.node.getBoundingClientRect();
      const offset = anchor.offset+height <= 0 ? 0 : anchor.offset;
      const shift = top-this.content.getBoundingClientRect().top-offset;
      if (shift) this.content.scrollTop += shift;
    }
    saveScroll() {
      const previous = this.tabs.get(this.activeKey);
      if (previous && this.renderedKey === this.activeKey && this.content.clientHeight > 0) {
        previous.scrollTop = this.content.scrollTop; previous.scrollLeft = this.previewScroll.scrollLeft;
        if (fileKind(previous.kind)) {
          (previous.diffScroll ??= new Map()).set(diffScrollKey(previous),[previous.scrollTop,previous.scrollLeft]);
        }
        if (previous.preview?.canTogglePreview) {
          (previous.fileScroll ??= new Map()).set(Boolean(previous.sourceView),[previous.scrollTop,previous.scrollLeft]);
        }
      }
      this.saveTreeScroll();
    }
    saveTreeScroll() {
      if (this.outgoingTree) {
        this.outgoingTree.scrollTop = this.outgoingTree.node.scrollTop;
        return;
      }
      if (this.projectSearch.pendingResults?.node === this.navigation) {
        this.projectSearch.pendingResults.previous.filterScrollTop = this.navigation.scrollTop;
        return;
      }
      const view = this.navigationViews.get(this.listMode);
      if (view.ready && this.navigation.clientHeight > 0) {
        if (view.activeQuery) this.listScrollTop = view.filterScrollTop = this.navigation.scrollTop;
        else this.listScrollTop = view.scrollTop = this.navigation.scrollTop;
      }
    }
    restoreTreeScroll() {
      if (this.projectSearch.pendingResults?.node === this.navigation) return;
      if (this.navigation.clientHeight > 0) {
        const view = this.navigationView(this.listMode);
        if (view.clampRestoredScroll && this.navigation === view.node) {
          view.clampRestoredScroll = false;
          this.reserveTreeScroll(0);
          this.listScrollTop = Math.min(this.listScrollTop,Math.max(0,this.navigation.scrollHeight-this.navigation.clientHeight));
        }
        this.reserveTreeScroll(this.listScrollTop); this.navigation.scrollTop = this.listScrollTop;
        if (this.liveReady) this.resumeDirtyDirectories();
      }
    }
    restoreScroll(previewAnchor) {
      const current = this.tabs.get(this.activeKey);
      if (current && this.content.clientHeight > 0) {
        this.content.scrollTop = current.scrollTop;
        this.previewScroll.scrollLeft = current.scrollLeft;
        this.restorePreviewReadingAnchor(previewAnchor);
      }
      this.restoreTreeScroll();
      if (current && this.renderedKey === this.activeKey) {
        this.restoreHash(current);
        if (current.stale) void this.refreshLivePreview(current);
      }
      this.centerTreeTarget();
      this.updateDiffNavigation();
      this.queueSourceWindow();
    }
    bindHtmlLinks = event => {
      if (event.data !== 'agentbot-workspace-html-links' || event.origin !== 'null' || event.ports?.length !== 1) return;
      const tab = this.tabs.get(this.activeKey), frame = tab?.preview?.htmlFrame;
      if (!frame || !frame.contentWindow || event.source !== frame.contentWindow || this.htmlLinks) return;
      const port = this.htmlLinks = event.ports[0];
      // Resolve media only against this mounted document. Never fetch a URL supplied by the frame.
      const pending = [], endpoint = new URL(frame.src,window.location.href);
      let active = 0, budget = 512;
      const current = () => this.htmlLinks === port && frame.isConnected && this.tabs.get(this.activeKey) === tab
        && tab.preview?.htmlFrame === frame && this.renderedKey === tab.key;
      const next = async () => {
        if (!pending.length || active >= 4 || !current()) return;
        const {id,ref,kind} = pending.shift();
        active++;
        let url;
        try {
          const target = new URL(endpoint);
          target.searchParams.set('htmlAsset',ref);
          target.searchParams.set('htmlKind',kind);
          const response = await fetch(target,{credentials:'same-origin',redirect:'error'});
          if (response.ok) {
            const {data} = await response.json();
            if (typeof data === 'string' && /^data:(?:(?:image|video|audio)\/[\w.+-]+|text\/vtt);base64,/u.test(data)) url = data;
          }
        } catch { /* A missing resource should not interrupt the preview. */ }
        active--;
        if (current()) port.postMessage({id,url});
        next();
      };
      port.onmessage = ({data:href}) => {
        if (!current()) return;
        if (typeof href === 'object' && href) {
          if (endpoint.origin !== window.location.origin || endpoint.searchParams.get('api') !== 'render-html'
            || !Number.isSafeInteger(href.id) || !['image','media'].includes(href.kind)
            || typeof href.ref !== 'string' || !href.ref || href.ref.length > 8192) return;
          if (budget <= 0 || pending.length >= 128) { port.postMessage({id:href.id}); return; }
          budget--;
          pending.push(href);
          next();
          return;
        }
        if (this.hidden || this.dataset.view !== 'content' || typeof href !== 'string'
          || !href || href.length > 16384 || /[\x00-\x1f\x7f]/u.test(href)) return;
        try { this.openHtmlLink(tab,href); }
        catch (error) { this.showPreviewNotice(this.previewNotice,tab,error.message,'toolbar'); }
      };
    };
    openHtmlLink(tab,href) {
      if (/^(?:https?:|\/\/)/iu.test(href)) {
        this.openFile(webAddress(new URL(href,window.location.href).href),'web');
        return;
      }
      const root = this.previewRoot(tab.source), windows = isWindowsRoot(root);
      const base = new URL('file:///');
      const file = annotationPath(root,tab.path);
      base.pathname = (windows ? file.replaceAll('\\','/') : file).replaceAll('%','%25');
      const url = new URL(windows && /^[a-z]:[\\/]/iu.test(href) ? 'file:///'+href : href,base);
      if (url.protocol !== 'file:' || url.host || /%2f|%5c/iu.test(url.pathname)) throw new Error('不支持此链接。');
      let address = decodeURIComponent(url.pathname);
      if (windows) address = address.replace(/^\/([a-z]:)/iu,'$1').replaceAll('/','\\');
      // A guide and its examples can be registered under overlapping directory roots.
      const key = projectPath(address,root);
      for (const open of this.tabs.values()) {
        if (open.kind !== 'file' || open.commit || open.source === tab.source) continue;
        const directory = this.previewRoot(open.source);
        if (directory && projectPath(annotationPath(directory,open.path),root) === key) {
          this.openFile(open.path,'file',undefined,url.hash,undefined,open.source);
          return;
        }
      }
      const entry = annotationEntry(address,root);
      if (entry) { this.openFile(entry,'file',undefined,url.hash,undefined,tab.source); return; }
      const app = this.closest('agentbot-workspace');
      if (!app.sessions?.csrf) throw new Error('此链接指向项目外的文件，请登录工作台后打开。');
      void app.openChatLocalFile(this,address,url.hash);
    }
    restoreHash(tab) {
      this.updateAddress();
      const frame = tab.preview?.htmlFrame;
      if (frame && tab.requestedHash) {
        this.syncHtmlAnchor(frame,tab.requestedHash);
        tab.requestedHash = undefined;
        return;
      }
      if (tab.requestedHash) {
        this.clearPreviewCaret(); tab.focusedLine = undefined;
        if (this.hasPreviewSelection()) window.getSelection()?.removeAllRanges();
      }
      if (tab.preview?.diffWindow && tab.revealDeletion === tab.requestedHash && tab.revealDeletion) {
        const id = tab.revealDeletion.slice(1), block = tab.preview.comparison.deletion(id);
        tab.revealDeletion = undefined;
        if (block && !block.visible) {
          (tab.diffReveals ??= new Set()).add(block.old);
          void this.loadTab(tab,true); return;
        }
      }
      const line = sourceLine(tab);
      if (tab.requestedHash && (!previewContains(tab.preview,line)
        || this.loadingTab?.key === tab.key && tab.preview?.sourceRange && !tab.preview.diffWindow && this.loadingTab.line !== line)) {
        this.paintPreviewLine();
        void this.loadTab(tab); return;
      }
      const hash = tab.focusedLine ?? tab.hash;
      let id; try { if (hash) id = decodeURIComponent(hash.slice(1)); } catch { /* Ignore invalid anchors. */ }
      let target = id && document.getElementById(id);
      if (target && !this.content.contains(target)) target = [...this.content.querySelectorAll('[id]')].find(node => node.id === id);
      const anchorLine = /^([LD])([1-9]\d*)$/u.exec(id);
      if (!target && anchorLine) {
        const [,side,number] = anchorLine;
        if (side === 'D') target = this.content.querySelector(`pre.git-diff .line[data-old-line="${number}"]`);
        if (side === 'L' && (tab.kind === 'file' || renderedMarkdown(tab))) target = [...this.content.querySelectorAll('.markdown-body [data-source-start][data-source-end]')]
          .findLast(node => Number(node.dataset.sourceStart) <= Number(number) && Number(number) <= Number(node.dataset.sourceEnd));
      }
      // Follow a link to deleted text without unfolding blocks during ordinary change navigation.
      if (tab.revealDeletion && tab.revealDeletion === hash && target) {
        tab.revealDeletion = undefined;
        tab.preview?.comparison?.reveal?.(target);
      }
      if (!target && tab.preview?.diffWindow) target = tab.preview.comparison.deletion(id)?.mark;
      const anchor = target?.comparisonGroup ? tab.preview.comparison.anchor(target) : target;
      if (this.hasPreviewSelection()) this.paintPreviewSelection();
      else this.paintPreviewLine(anchor || undefined);
      if (target && tab.requestedHash && this.content.clientHeight > 0) {
        const block = tab.preview?.diffWindow ? this.diffBlocks.find(item => item.id === id) : this.diffBlocks.includes(target) ? target : undefined;
        if (block) this.content.scrollTop = this.diffBlockScrollTops([block])[0];
        else {
          const scroller = this.previewScroll, left = scroller.scrollLeft;
          anchor.scrollIntoView({block:anchorLine ? 'center' : 'start'});
          if (scroller.scrollLeft !== left) scroller.scrollLeft = left;
        }
        this.saveScroll();
      }
      if (this.content.clientHeight > 0) tab.requestedHash = undefined;
    }
    showList() {
      this.navigate(() => { this.saveScroll(); this.dataset.view = 'list'; this.restoreScroll(); this.syncFrames(); });
    }
    diffBlockScrollTops(blocks) {
      const {scrollTop,scrollHeight,clientHeight} = this.content;
      const origin = scrollTop-this.content.getBoundingClientRect().top-clientHeight/2;
      const preview = this.tabs.get(this.activeKey)?.preview;
      if (preview?.diffWindow) {
        const geometry = this.sourceGeometry(preview.sourceRange);
        return blocks.map(block => Math.max(0,Math.min(scrollHeight-clientHeight,
          geometry.yAt(block.previewIndex+1+(block.hidden ? 0 : .5))-clientHeight/2)));
      }
      const code = blocks[0]?.closest('pre.code'), chunked = code?.classList.contains('workspace-chunked-code');
      const lineHeight = parseFloat(code && window.getComputedStyle?.(code).lineHeight) || 20;
      const start = code && code.getBoundingClientRect().top+8;
      const pageTops = new Map();
      return blocks.map(block => {
        let center;
        if (this.wrap && code) {
          const target = preview?.comparison?.anchor(block) ?? block;
          const {top,bottom} = target.getBoundingClientRect();
          center = block.hidden ? top : (top+bottom)/2;
        } else if (block.previewIndex !== undefined) {
          center = start+(block.previewIndex+(block.hidden?0:.5))*lineHeight;
        } else if (chunked) {
          // Reading a skipped row's bounds can make the browser lay out its whole section.
          const page = block.parentElement;
          if (!pageTops.has(page)) pageTops.set(page,page.getBoundingClientRect().top);
          center = pageTops.get(page)+([...page.children].indexOf(block)+.5)*lineHeight;
        } else {
          const {top,bottom} = block.getBoundingClientRect(); center = (top+bottom)/2;
        }
        return Math.min(Math.max(0,origin+center),Math.max(0,scrollHeight-clientHeight));
      });
    }
    updateDiffNavigation() {
      if (!this.diffControls || this.content.clientHeight === 0) return;
      const tab = this.tabs.get(this.activeKey), blocks = tab && this.renderedKey === tab.key ? this.diffBlocks : [];
      if (!blocks.length) { this.diffControls.previous.disabled = this.diffControls.next.disabled = true; return {blocks,previous:-1,next:-1}; }
      const top = this.content.scrollTop, positions = this.diffBlockScrollTops(blocks);
      let previous = -1, next = -1;
      for (let index = 0; index < positions.length; index++) {
        if (positions[index] < top-1) previous = index;
        if (next < 0 && positions[index] > top+1) next = index;
      }
      const selected = blocks.findIndex(block => '#'+block.id === tab?.hash);
      if (selected >= 0 && Math.abs(top-positions[selected]) <= 1) { previous = selected-1; next = selected+1 < blocks.length ? selected+1 : -1; }
      else if (selected < 0 && top <= 1 && !tab?.hash) next = 0;
      this.diffControls.previous.disabled = previous < 0; this.diffControls.next.disabled = next < 0;
      return {blocks,previous,next};
    }
    jumpDiff(direction) {
      const state = this.updateDiffNavigation(), target = state?.blocks[state[direction]]; if (!target) return;
      this.navigate(() => {
        const tab = this.tabs.get(this.activeKey), left = this.previewScroll.scrollLeft;
        tab.hash = tab.requestedHash = '#'+target.id; this.restoreHash(tab); this.previewScroll.scrollLeft = left;
        this.saveScroll(); this.updateDiffNavigation();
      });
    }
    rememberVisit(tab,push) {
      if (!this.tabs.size) { this.visits.length = 0; this.visitIndex = -1; }
      if (!tab) return;
      const current = this.tabs.get(tab.id);
      const visit = {tab,scrollTop:current.scrollTop,scrollLeft:current.scrollLeft,rangePreview:current.rangePreview};
      if (this.visitIndex < 0 || push && !this.sameVisit(this.visitIndex,tab)) {
        this.visitIndex++;
        this.visits.length = this.visitIndex;
      }
      this.visits[this.visitIndex] = visit;
    }
    sameVisit(index,tab) {
      const previous = this.visits[index]?.tab;
      return previous?.id === tab.id && Object.keys(tab).every(key => tab[key] === previous[key]);
    }
    nextVisit(direction) {
      const current = this.visits[this.visitIndex];
      if (!current || !this.tabs.has(this.activeKey)) return -1;
      for (let i = this.visitIndex+direction; i >= 0 && i < this.visits.length; i += direction) {
        const tab = this.visits[i].tab;
        if (!tab.automaticLaunch && this.tabs.has(tab.id) && !this.sameVisit(i,current.tab)) return i;
      }
      return -1;
    }
    updateNavigation() {
      const browser = this.tabs.get(this.activeKey)?.browser;
      this.navigationBack.disabled = !browser?.back && this.nextVisit(-1) < 0;
      this.navigationForward.disabled = !browser?.forward && this.nextVisit(1) < 0;
    }
    traverseVisits(direction) {
      const browser = this.tabs.get(this.activeKey)?.browser;
      if (direction < 0 ? browser?.back : browser?.forward) return browser.send(direction < 0 ? 'back' : 'forward');
      // Browser history also contains other tasks and iframe navigations, including cross-origin pages.
      const index = this.nextVisit(direction);
      if (index < 0) return;
      this.navigate(() => {
        this.visitIndex = index;
        const {tab,...position} = this.visits[index];
        this.mergeTab({...tab,...position});
        this.restoreTab(tab);
        this.revealActiveTab();
      },true);
    }
    mergeTab(tab) {
      const {id,scrollTop,scrollLeft,requestedHash: _request,...target} = tab;
      const previous = this.tabs.get(id);
      const view = this.tabView(id,tab.path,tab.kind,tab.original,tab.source,tab.patch,tab.commit);
      const scopeChanged = fileKind(tab.kind) && diffScrollKey(view) !== diffScrollKey(tab);
      const sourceChanged = fileKind(tab.kind) && view.sourceView !== tab.sourceView;
      const sameFile = this.activeKey === id && previous === view && fileKind(tab.kind);
      const jump = sameFile && (scopeChanged || sourceChanged || previous.hash !== tab.hash) || !scopeChanged && !sourceChanged && view.requestedHash === tab.hash;
      if (scopeChanged) [view.scrollTop,view.scrollLeft] = view.diffScroll?.get(diffScrollKey(tab)) ?? [scrollTop,scrollLeft];
      if (sourceChanged) [view.scrollTop,view.scrollLeft] = view.fileScroll?.get(Boolean(tab.sourceView)) ?? [scrollTop,scrollLeft];
      if (jump && !tab.hash && view.preview?.sourceRange) [view.scrollTop,view.scrollLeft] = [scrollTop,scrollLeft];
      if (this.activeKey === id && (previous !== view || previous.mode !== tab.mode || sourceChanged
        || previous.kind !== tab.kind || previous.original !== tab.original || previous.patch !== tab.patch)) this.renderedKey = undefined;
      this.tabs.set(id,Object.assign(view,target,{sourceView:tab.sourceView,requestedHash:jump ? tab.hash : undefined}));
    }
    restoreView(route, listScrollTop) {
      this.selectList(route.listMode); this.dataset.view = route.view;
      this.listScrollTop = listScrollTop;
      this.restoreTab(route.tab);
    }
    restoreTab(target) {
      this.deferredPreview = undefined;
      if (target) {
        const key = target.id, tab = this.tabs.get(key);
        const retained = this.activeKey === key && tab?.mode === target.mode && this.renderedKey === key
          && tab.preview?.baseline === this.previewBaseline(tab);
        if (tab.mode !== target.mode) this.renderedKey = undefined;
        tab.mode = target.mode; tab.hash = target.hash;
        this.activateTab(key);
        this.renderTabs();
        this.restoreScroll();
        if (!retained) {
          if (fileKind(tab.kind) && this.closest('agentbot-workspace').pauseFileUpdates()) this.deferredPreview = tab;
          else this.loadTab(tab);
        }
      } else {
        this.cancelSourceWindow();
        this.tabController?.abort(); this.generation++; this.activeKey = this.renderedKey = this.loadingTab = undefined;
        this.diffBlocks = []; this.diffControls = undefined;
        this.disposeAddressPicker(); this.toolbar.replaceChildren(); this.toolbar.hidden = true;
        this.showExplorerEmpty(); this.renderTabs(); this.restoreScroll();
      }
    }
    tabIcon(tab) { return ['file','diff'].includes(tab.kind)?fileIcon(tab.path):icon(tab.kind); }
    selectTab(key) { this.navigate(() => { this.saveScroll(); this.showTab(this.tabs.get(key)); }); }
    closeTabRows(rows,keep) {
      if (keep && this.tabs.get(keep.key) !== keep) return;
      const ready = [];
      for (const row of rows) {
        const tab = this.tabs.get(row.dataset.key);
        if (!tab || tab === keep || this.pinnedTabs.has(tab.key)) continue;
        if (tab.kind === 'terminal') {
          this.closeTerminalTab(tab,row.querySelector('.close-tab'),() => this.removeTabs([tab],keep));
        } else ready.push(tab);
      }
      if (ready.length) this.removeTabs(ready,keep);
    }
    removeTabs(tabs,keep) {
      if (!tabs.every(tab => this.tabs.get(tab.key) === tab)) return;
      this.navigate(() => {
        const keys = [...this.tabs.keys()], index = keys.indexOf(this.activeKey);
        this.saveScroll();
        for (const tab of tabs) { this.tabs.delete(tab.key); this.closeViews(tab.key); }
        this.recentTabs = this.recentTabs.filter(key => this.tabs.has(key));
        if (!this.tabs.size) {
          const app = this.closest('agentbot-workspace');
          this.activateTab(undefined);
          this.dataset.view = 'list'; this.restoreTab(null);
          app.setPanelCollapsed('files',true);
          if (app.panelCollapsed('chat')) app.setPanelCollapsed('chat',false);
          if (app.dataset.pane === 'files') app.selectPane('chat');
          app.applyLayout();
          return;
        }
        if (index >= 0 && !this.tabs.has(this.activeKey)) {
          const fallback = this.tabs.has(keep?.key) ? keep.key : this.recentTabs.at(-1);
          this.activateTab(fallback || keys[index-1] || keys[index+1]);
          const next = this.tabs.get(this.activeKey);
          if (!next) { this.dataset.view = 'list'; this.restoreTab(null); return; }
          this.tabController?.abort();
          this.restoreScroll(); this.loadTab(next);
        }
        this.renderTabs();
      },true);
    }
    setTabPinned(key,pinned,trigger) {
      if (!this.tabs.has(key) || pinned === this.pinnedTabs.has(key)) return;
      this.navigate(() => {
        if (pinned) {
          const tab = this.tabs.get(key);
          tab.temporary = false; tab.automaticLaunch = undefined;
        }
        if (pinned) this.pinnedTabs.add(key); else this.pinnedTabs.delete(key);
        this.renderTabs();
        (trigger.closest('.file-tab').hidden ? this.pinnedTabsMore : trigger).focus({preventScroll:true});
      },true);
    }
    resizePinnedTabs() {
      const rows = [...this.pinnedTabBar.querySelectorAll('.file-tab')], width = this.tabStrip.clientWidth;
      this.pinnedTabBar.hidden = !rows.length;
      const regularWidth = this.tabs.size > rows.length ? 64 : 0;
      const capacity = width > 0 ? Math.max(2,Math.floor((width-this.tabActions.offsetWidth-regularWidth-1)/pinnedTabWidth)) : rows.length;
      const overflow = rows.length > capacity, visible = rows.slice(0,overflow?capacity-1:capacity);
      const active = rows.find(row => row.dataset.key === this.activeKey);
      if (overflow && visible.length && active && !visible.includes(active)) visible[visible.length-1] = active;
      this.pinnedTabsMore.hidden = !overflow;
      for (const row of rows) {
        const hidden = !visible.includes(row);
        if (row.hidden === hidden) continue;
        if (hidden && row.contains(document.activeElement)) this.pinnedTabsMore.focus({preventScroll:true});
        row.hidden = hidden;
      }
    }
    openPinnedTabsMenu(event) {
      const actions = [...this.pinnedTabBar.querySelectorAll('.file-tab[hidden]')].map(row => {
        const tab = this.tabs.get(row.dataset.key), select = row.querySelector('[role=tab]');
        return [this.tabIcon(tab),this.tabTitle(tab),() => {
          this.selectTab(tab.key);
          if (!row.hidden) select.focus({preventScroll:true});
        }];
      });
      if (actions.length) this.closest('agentbot-workspace').annotations.showReferenceMenu(event,this.pinnedTabsMore,actions);
    }
    renderTabs() {
      const left = this.rememberTabsScroll(), rows = new Map([...this.tabStrip.querySelectorAll('.file-tab')].map(row => [row.dataset.key,row]));
      this.tabBar.querySelector('.file-tabs-placeholder')?.remove();
      for (const [key,row] of rows) if (!this.tabs.has(key)) row.remove();
      let activeRow, addedActive = this.revealTabKey === this.activeKey, index = 0, pinnedIndex = 0;
      this.revealTabKey = undefined;
      for (const tab of this.tabs.values()) {
        const pinned = this.pinnedTabs.has(tab.key);
        let row = rows.get(tab.key);
        if (!row) {
          row = element('div',undefined,'file-tab'); row.dataset.key = tab.key;
          const select = element('button'), close = iconControl('button','close','关闭 '+this.tabTitle(tab)+(tab.kind === 'diff'?' 改动':''),'close-tab');
          select.setAttribute('role','tab'); row.append(select,close);
          if (tab.key === this.activeKey) addedActive = true;
        }
        const select = row.querySelector('[role=tab]'), close = row.querySelector('.close-tab');
        if (select.dataset.tabPath !== tab.path || row.dataset.kind !== tab.kind || row.dataset.commit !== (tab.commit || '')) {
          select.replaceChildren(this.tabIcon(tab),element('span',this.tabTitle(tab),'tab-name'));
          if (tab.kind === 'diff' || tab.commit) { const badge = element('span',tab.commit?.slice(0,8) || '±','tab-diff-badge'); badge.setAttribute('aria-hidden','true'); select.append(badge); }
          select.dataset.tabPath = tab.path; row.dataset.kind = tab.kind; row.dataset.commit = tab.commit || '';
        }
        const name = select.querySelector('.tab-name'), title = this.tabTitle(tab); if (name.textContent !== title) name.textContent = title;
        name.hidden = close.hidden = pinned;
        if (tab.kind === 'diff' || tab.commit) select.querySelector('.tab-diff-badge').hidden = pinned;
        const source = tab.source ? this.previewRoot(tab.source) : undefined;
        const location = tab.commit ? tab.path+' · '+tab.commit : tab.path;
        const fullPath = source ? source+' · '+location : ['file','diff','web'].includes(tab.kind) ? location : undefined;
        if (pinned || fullPath && fullPath !== title) { select.dataset.tooltip = fullPath || title; delete select.dataset.tooltipOverflow; }
        else { delete select.dataset.tooltip; select.dataset.tooltipOverflow = '.tab-name'; }
        select.setAttribute('aria-label',(tab.kind === 'diff'?'查看改动 ':tab.kind === 'web'?'查看网页 ':tab.kind === 'terminal'?'查看终端 ':tab.kind === 'new'?'':'查看文件 ')+(tab.kind === 'new'?'新标签':tab.kind === 'web' && tab.pageTitle?tab.pageTitle+' · '+tab.path:location));
        const label = '关闭 '+title+(tab.kind === 'diff'?' 改动':'');
        if (close.getAttribute('aria-label') !== label) { close.dataset.tooltip = label; close.setAttribute('aria-label',label); }
        row.classList.toggle('search-preview',!!tab.temporary);
        select.ondblclick = () => { if (tab.temporary) { tab.temporary = false; this.renderTabs(); } };
        select.onclick = () => this.selectTab(tab.key);
        close.onclick = () => this.closeTabRows([row]);
        const rail = pinned ? this.pinnedTabBar : this.tabBar, position = pinned ? pinnedIndex++ : index++;
        if (rail.children[position] !== row) rail.insertBefore(row,rail.children[position] || null);
        if (!pinned) row.hidden = false;
        row.classList.toggle('is-active',tab.key === this.activeKey);
        row.querySelector('[role=tab]').setAttribute('aria-selected',String(tab.key === this.activeKey));
        if (!pinned && tab.key === this.activeKey) activeRow = row;
      }
      this.resizePinnedTabs();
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
    resizeTabs() { this.resizePinnedTabs(); this.scrollTabs(this.rememberTabsScroll()); }
    loadRecordedDiff(tab,signal) {
      const [turn,tool,patch,child] = JSON.parse(tab.patch);
      return this.closest('agentbot-workspace').sessions.fetch('/tool',{params:{task:child ?? this.taskId,turn,tool,patch},signal});
    }
    previewParams(tab,line) {
      const baseline = this.previewBaseline(tab);
      return {entry:tab.path,mode:tab.mode,original:baseline?undefined:tab.original,commit:tab.commit,baseline,
        compare:previewRequest(tab) === 'file'?'1':undefined,source:tab.sourceView?'1':undefined,line,
        markdownDiff:renderedMarkdown(tab)?'1':undefined,diffStyle:renderedMarkdown(tab)?'file':tab.kind,
        diffOpen:tab.foldDefault === undefined ? undefined : tab.foldDefault ? '1' : '0',
        diffTarget:tab.kind === 'diff' && /^#[LD]\d+$/u.test(tab.hash) ? tab.hash.slice(1) : undefined};
    }
    diffWindowParams(tab,diffRow,diffTarget) {
      const open = tab.diffOpen ?? tab.foldDefault ?? (tab.kind === 'diff');
      const exceptions = new Map(tab.diffOverrides);
      for (const old of tab.diffReveals ?? []) exceptions.set(old,true);
      const folds = [...exceptions].filter(([,value]) => value !== open).map(([old]) => old);
      return {...this.previewParams(tab),diffRow,diffTarget,diffRevision:tab.preview.diffWindow.revision,
        diffOpen:open?'1':'0',diffFolds:folds.join(',') || undefined};
    }
    async revealDiffRow(tab,id,controller) {
      const previous = tab.preview, block = previous.comparison.deletion(id);
      if (block && !block.visible) (tab.diffReveals ??= new Set()).add(block.old);
      this.cancelSourceWindow();
      const data = await this.request('diff',this.diffWindowParams(tab,undefined,id),controller,undefined,undefined,this.previewApi(tab.source));
      if (controller.signal.aborted || this.activeKey !== tab.key || tab.preview !== previous) return;
      this.mountSourceWindow(tab,this.createFilePreview(tab,{...data,change:previous.change}),this.previewScroll.scrollLeft);
    }
    async changeDiffWindow(tab,block) {
      const previous = tab.preview, comparison = previous.comparison;
      const geometry = this.sourceGeometry(previous.sourceRange), top = this.content.scrollTop;
      const row = comparison.rows.find(row => row.previewIndex+1 >= geometry.lineAt(top));
      const target = block ? 'D'+block.old : top > 0 ? row?.id : undefined;
      const offset = target && top > 0 ? Math.max(0,geometry.yAt(comparison.lineOf(target))-top) : undefined;
      this.cancelSourceWindow();
      const controller = this.sourceLoad = new AbortController();
      try {
        const data = await this.request('diff',this.diffWindowParams(tab,target ? undefined : 1,target),controller,undefined,undefined,this.previewApi(tab.source));
        if (this.sourceLoad !== controller || this.activeKey !== tab.key || tab.preview !== previous) return;
        const preview = this.createFilePreview(tab,{...data,change:previous.change});
        this.mountSourceWindow(tab,preview,this.previewScroll.scrollLeft);
        if (preview.diffWindow && offset !== undefined) {
          this.content.scrollTop = this.sourceGeometry(preview.sourceRange).yAt(preview.comparison.lineOf(target))-offset;
        }
        this.saveScroll(); this.updateDiffNavigation(); this.queuePersist();
      } catch (error) {
        if (!controller.signal.aborted) this.showSourceStatus('读取 Diff 失败：'+error.message);
      } finally {
        if (this.sourceLoad === controller) { this.sourceLoad = undefined; this.queueSourceWindow(); }
      }
    }
    async revealFileFind(tab,line,controller) {
      const generation = this.generation;
      let etag;
      const data = await this.request('file',{...this.previewParams(tab,line),source:'1'},controller,undefined,
        value => { etag = value; },this.previewApi(tab.source));
      if (controller.signal.aborted || generation !== this.generation || this.tabs.get(this.activeKey) !== tab) return;
      if (tab.preview?.canTogglePreview && !tab.sourceView) {
        this.saveScroll(); tab.sourceView = true;
        await this.loadTab(tab,true,{...data,etag});
      } else {
        this.cancelSourceWindow();
        this.mountSourceWindow(tab,this.createFilePreview(tab,data,etag),this.previewScroll.scrollLeft);
      }
    }
    createFilePreview(tab,data,etag) {
      const html = richHtml(data.document ?? data);
      const staging = element('div'); staging.innerHTML = html;
      const player = staging.querySelector(':scope > .workspace-video video');
      tab.archive?.cancel();
      const markdownPage = data.document?.page;
      tab.archive = FilePreview.mount(staging);
      const code = staging.querySelector(':scope > pre.code'), sourceRange = data.sourceRange;
      // A line break gives the browser a caret position on an empty row without adding copied text.
      for (const text of code?.querySelectorAll('.line-text:empty,.diff-text:empty') ?? []) text.append(element('br'));
      const notices = staging.querySelectorAll(':scope > .workspace-notice');
      let sourceNotice;
      if (code && sourceRange) {
        const [first,last] = sourceWindowBounds(sourceRange);
        code.classList.add('workspace-source-window');
        code.style.setProperty('--source-track-limit',sourceTrackLimit+'px');
        code.style.setProperty('--source-total-lines',String(sourceRange.total));
        code.style.setProperty('--source-lines-before',String(first-1));
        code.style.setProperty('--source-window-lines',String(last-first+1));
        sourceNotice = [...notices].map(node => node.textContent).join(' ');
        for (const notice of notices) notice.remove();
      } else for (const notice of notices) this.preparePreviewNotice(notice,tab,'body');
      const gutter = splitCodeGutter(code,sourceRange);
      const compare = gutter && code.matches('.git-diff') && (data.diffWindow || code.querySelector('.diff-text'));
      if (compare) tab.foldDefault ??= tab.kind === 'diff';
      const blocks = compare ? [] : [...staging.querySelectorAll('.git-diff .diff-addition,.git-diff .diff-deletion')]
        .filter(block => !block.previousElementSibling?.matches('.diff-addition,.diff-deletion'));
      chunkCodePreview(code);
      chunkCodePreview(gutter);
      const comparison = data.diffWindow && gutter ? new WorkspacePagedComparison(code,gutter,data,tab,block => void this.changeDiffWindow(tab,block)) : compare
        ? new WorkspaceComparison(code,gutter,tab,(group,action) => this.reflowComparison(tab,group,action)) : undefined;
      const baseline = this.previewBaseline(tab);
      const markdown = staging.querySelector(':scope > .markdown-body');
      const commitMarkdown = tab.commit || tab.rangePreview || data.markdownChanges ? markdown : undefined;
      const refreshDiff = () => {
        if (this.tabs.get(this.activeKey) !== tab || tab.preview?.markdownDiff !== markdownDiff || !this.diffControls) return;
        this.syncComparisonControls(tab); this.updateDiffNavigation();
      };
      const streaming = markdown && (markdownPage?.next || markdownPage?.previous);
      const markdownDiff = markdown && data.markdownChanges && (streaming ? WorkspaceMarkdownDiff.stream(markdown)
        : new WorkspaceMarkdownDiff(markdown,data.markdownChanges,data.markdownDeleted,refreshDiff));
      let stream;
      if (streaming) {
        const api = this.previewApi(tab.source), kind = previewRequest(tab), params = this.previewParams(tab);
        const revision = data.fileRevision;
        stream = mountMarkdownStream(markdown,markdownPage,{
          scroller:this.content, render:richHtml,
          load:async (line,controller) => {
            const chunk = await this.request(kind,{...params,line},controller,undefined,undefined,api);
            if (revision && revision !== chunk.fileRevision) throw new Error('文件已变化，请刷新预览');
            return chunk;
          },
          decorate:markdownDiff && ((slot,chunk) => {
            slot.diff = new WorkspaceMarkdownDiff(slot,chunk.markdownChanges ?? [],chunk.markdownDeleted,refreshDiff);
          }),
          changed:stream => {
            if (markdownDiff) {
              markdownDiff.sync(stream);
              refreshDiff();
            }
            this.previewMatches.queue();
          }
        },data);
        markdownDiff?.sync(stream);
      }
      return {kind:tab.kind,comparison,commitMarkdown,diffWindow:data.diffWindow,mode:tab.mode,original:tab.original,baseline,patch:tab.mode === 'recorded'?tab.patch:undefined,sourceView:tab.sourceView,etag,html,
        markdown,markdownPage,stream,markdownDiff,markdownChanges:data.markdownChanges,markdownDeleted:data.markdownDeleted,
        htmlFrame:staging.querySelector(':scope > iframe.html-preview'),
        nodes:[...staging.childNodes],code,player,binary:!!staging.querySelector(':scope > :is(.workspace-media,.file-archive,.file-unavailable,.workspace-pdf)'),diffBlocks:markdownDiff?.blocks ?? blocks,sourceRange,sourceNotice,canViewFile:data.canViewFile,canTogglePreview:data.canTogglePreview === true,
        change:data.change,gitError:data.gitError,fileRevision:data.fileRevision};
    }
    syncHtmlAnchor(frame,hash) {
      const src = frame.getAttribute('src');
      if (!src) return;
      const url = new URL(src,window.location.href);
      url.hash = hash || '';
      if (frame.src !== url.href) frame.src = url.href;
    }
    mountFilePreview(tab,preview,preserveWord = false) {
      this.htmlLinks?.close();
      this.htmlLinks = undefined;
      if (preview.htmlFrame) this.syncHtmlAnchor(preview.htmlFrame,tab.hash);
      preview.comparison?.apply?.(tab);
      this.clearPreviewCaret(preserveWord);
      this.paintPreviewLine();
      this.content.replaceChildren(...preview.nodes);
      tab.preview = preview;
      if (tab.mode === 'all') {
        const cache = tab.filePreviews ??= new Map();
        cache.set(previewCacheKey(tab),preview);
        if (preview.comparison) {
          cache.set('diff',preview);
          cache.set(Boolean(tab.sourceView),preview);
        }
      }
      this.showSourceStatus(preview.sourceNotice);
      if (this.fileFind.tab === tab) { this.fileFind.paint(); this.fileFind.refresh(tab); }
    }
    mountSourceWindow(tab,preview,left,preserveWord = false) {
      if (left && preview.code) {
        const width = tab.preview?.code?.parentElement?.clientWidth ?? this.previewScroll.clientWidth;
        preview.code.style.minInlineSize = 'max(100%,'+(width+left)+'px)';
      }
      this.mountFilePreview(tab,preview,preserveWord);
      if (preview.diffWindow) this.syncComparisonControls(tab);
      this.previewScroll.scrollLeft = left;
    }
    async loadPreviewCaretEdge(tab,end) {
      const previous = tab.preview, line = end ? previous.sourceRange.total : 1;
      this.cancelSourceWindow();
      const controller = this.sourceLoad = new AbortController();
      const selection = window.getSelection(), {focusNode,focusOffset,anchorNode,anchorOffset} = selection;
      try {
        let etag;
        const params = previous.diffWindow ? this.diffWindowParams(tab,line) : {...this.previewParams(tab,line),compare:undefined};
        const data = await this.request(previous.diffWindow?'diff':'file',params,controller,undefined,value => { etag = value; },this.previewApi(tab.source));
        if (this.sourceLoad !== controller || tab.preview !== previous || this.activeKey !== tab.key || document.activeElement !== this.content
          || selection.focusNode !== focusNode || selection.focusOffset !== focusOffset || selection.anchorNode !== anchorNode || selection.anchorOffset !== anchorOffset) return;
        const preview = this.createFilePreview(tab,previous.diffWindow ? {...data,change:previous.change} : data,etag);
        if (!preview.code) return;
        this.mountSourceWindow(tab,preview,this.previewScroll.scrollLeft);
        this.content.scrollTop = end ? this.content.scrollHeight : 0;
        selection.collapse(...this.previewSelectionEdge(preview.code,end));
        this.syncKeyboardPreviewCaret(selection);
        this.saveScroll(); this.queuePersist();
      } catch (error) {
        if (this.sourceLoad === controller && !controller.signal.aborted) this.showSourceStatus('无法跳转到预览边界：'+error.message);
      } finally {
        if (this.sourceLoad === controller) this.sourceLoad = undefined;
      }
    }
    preparePreviewNotice(notice,tab,area) {
      const key = JSON.stringify([diffScrollKey(tab),Boolean(tab.sourceView),area,notice.textContent]);
      const hidden = tab.dismissedNotices?.has(key) ?? false;
      if (notice.hidden !== hidden) notice.hidden = hidden;
      const previous = notice.querySelector(':scope > .workspace-notice-close');
      if (previous && notice.noticeTab === tab && notice.noticeKey === key) return;
      previous?.remove();
      notice.noticeTab = tab; notice.noticeKey = key;
      addNoticeClose(notice,this.content,() => (tab.dismissedNotices ??= new Set()).add(key));
    }
    showPreviewNotice(notice,tab,text,area) {
      notice.classList.remove('workspace-address-error');
      if (notice.textContent !== text) notice.textContent = text;
      if (text && tab) this.preparePreviewNotice(notice,tab,area);
      else if (!notice.hidden) notice.hidden = true;
    }
    showSourceStatus(message) {
      this.showPreviewNotice(this.sourceStatus,this.tabs.get(this.activeKey),message || '','source');
    }
    cancelSourceWindow() {
      this.sourceLoad?.abort();
      this.sourceLoad = undefined;
      this.sourceReady = undefined;
      if (this.sourceFrame !== undefined) window.cancelAnimationFrame(this.sourceFrame);
      this.sourceFrame = undefined;
      this.sourceTop = undefined;
      this.sourceDirection = 1;
      this.showSourceStatus();
    }
    queueSourceWindow() {
      const tab = this.tabs.get(this.activeKey);
      if (!tab?.preview?.sourceRange || this.renderedKey !== tab.key || this.sourceFrame !== undefined) return;
      this.sourceFrame = window.requestAnimationFrame(() => {
        this.sourceFrame = undefined;
        void this.updateSourceWindow(tab);
      });
    }
    sourceGeometry(range) {
      const fontSize = this.closest('agentbot-workspace').previewFontSize ?? defaultPreviewFontSize;
      const preview = this.tabs.get(this.activeKey)?.preview;
      const rows = this.wrap && preview?.sourceRange === range && preview.code?.isConnected
        ? preview.comparison?.rows ?? (preview.wrapRows ??= [...preview.code.querySelectorAll('.line')]) : undefined;
      return sourceWindowGeometry(range,workspacePreviewRowHeight*fontSize/defaultPreviewFontSize,rows);
    }
    async updateSourceWindow(tab) {
      const previous = tab.preview, range = previous?.sourceRange, height = this.content.clientHeight;
      if (!range || this.activeKey !== tab.key || this.renderedKey !== tab.key || !height || this.loadingTab
        || this.sourceLoad || this.livePreview || this.fileFind.state?.busy || this.previewLineDrag || this.hasPreviewSelection()
        || this.closest('agentbot-workspace')?.endDrag) return;
      const geometry = this.sourceGeometry(range), top = this.content.scrollTop;
      const firstVisible = geometry.lineAt(top), lastVisible = geometry.lineAt(top+height);
      const center = Math.min(range.total+.5,geometry.lineAt(top+height/2));
      const margin = Math.max(64,Math.min(256,2*(lastVisible-firstVisible)));
      if (this.sourceTop !== undefined && Math.abs(top-this.sourceTop) > 1) this.sourceDirection = top > this.sourceTop ? 1 : -1;
      this.sourceTop = top;
      const outside = center < geometry.first && range.previous || center > geometry.last && range.next;
      const line = outside ? Math.max(1,Math.min(range.total,Math.floor(center)))
        : this.sourceDirection < 0 ? (firstVisible < geometry.first+margin ? range.previous : undefined)
        : (lastVisible > geometry.last-margin ? range.next : undefined);
      if (line === undefined || sourceRangeContains(range,line)) return;

      const controller = this.sourceLoad = new AbortController();
      if (outside) this.showSourceStatus(previous.diffWindow ? '正在读取 Diff…' : '正在读取第 '+line+' 行附近的源码…');
      let retry = false;
      try {
        const ready = this.sourceReady?.previous === previous && sourceRangeContains(this.sourceReady.data.sourceRange,line) ? this.sourceReady : undefined;
        let etag = ready?.etag;
        const params = previous.diffWindow ? this.diffWindowParams(tab,line) : {...this.previewParams(tab,line),compare:undefined};
        const data = ready?.data ?? await this.request(previous.diffWindow?'diff':'file',params,controller,undefined,value => { etag = value; },this.previewApi(tab.source));
        if (this.sourceLoad !== controller || tab.preview !== previous || this.activeKey !== tab.key || this.renderedKey !== tab.key) return;
        this.sourceReady = {previous,data,etag};
        if (!this.content.clientHeight || this.previewLineDrag || this.hasPreviewSelection() || this.closest('agentbot-workspace')?.endDrag) {
          this.showSourceStatus(previous.sourceNotice);
          return;
        }
        const scroll = this.content.scrollTop, viewportHeight = this.content.clientHeight, left = this.previewScroll.scrollLeft;
        const atBottom = scroll+viewportHeight >= this.content.scrollHeight-1;
        const viewportMiddle = viewportHeight/2, current = this.sourceGeometry(range);
        const logicalCenter = Math.min(range.total+.5,current.lineAt(scroll+viewportMiddle));
        const replacement = data.sourceRange && this.sourceGeometry(data.sourceRange);
        if (replacement) {
          const centerFits = logicalCenter >= replacement.first && logicalCenter <= replacement.last+1;
          const viewportFits = Math.max(1,current.lineAt(scroll)) >= replacement.first
            && Math.min(range.total+1,current.lineAt(scroll+viewportHeight)) <= replacement.last+1;
          const currentCenterVisible = logicalCenter >= current.first && logicalCenter <= current.last+1;
          if (!centerFits || currentCenterVisible && !viewportFits) {
            if (currentCenterVisible) this.showSourceStatus(previous.sourceNotice);
            retry = Math.abs(scroll-top) > 1;
            return;
          }
        }

        const caret = document.activeElement === this.content && this.previewCaret;
        const column = caret?.text && previewCaretOffset(caret.text,caret.range);
        const preview = this.createFilePreview(tab,previous.diffWindow ? {...data,change:previous.change} : data,etag);
        this.sourceReady = undefined;
        this.mountSourceWindow(tab,preview,left,true);
        if (replacement) {
          const geometry = this.wrap ? this.sourceGeometry(data.sourceRange) : replacement;
          if (this.wrap && scroll <= 0 && geometry.first === 1) this.content.scrollTop = 0;
          else if (this.wrap && atBottom && geometry.last === data.sourceRange.total) this.content.scrollTop = this.content.scrollHeight;
          else this.content.scrollTop = geometry.yAt(logicalCenter)-viewportMiddle;
        }
        this.sourceTop = this.content.scrollTop;
        this.restoreHash(tab);
        if (column !== undefined && caret?.line.id) {
          const text = preview.code?.querySelector('#'+caret.line.id)?.querySelector(codeText);
          if (text && !text.closest('[hidden]')) {
            const selection = window.getSelection(), point = textRange(text,column,column);
            selection.collapse(...(point ? [point.startContainer,point.startOffset] : previewTextEdge(text,true)));
            this.syncKeyboardPreviewCaret(selection,false);
          }
        }
        this.queuePersist();
        retry = Boolean(replacement);
      } catch (error) {
        if (this.sourceLoad === controller && !controller.signal.aborted) this.showSourceStatus((previous.diffWindow?'暂时无法读取更多 Diff。':'暂时无法读取更多源码。')+error.message);
      } finally {
        if (this.sourceLoad === controller) {
          this.sourceLoad = undefined;
          if (retry) this.queueSourceWindow();
          if (tab.stale) void this.refreshLivePreview(tab);
        }
      }
    }
    reflowComparison(tab,group,action) {
      const comparison = tab.preview.comparison, content = this.content;
      const top = content.getBoundingClientRect().top, start = comparison.code.getBoundingClientRect().top+8;
      const height = parseFloat(window.getComputedStyle?.(comparison.code).lineHeight) || 20;
      const index = Math.max(0,Math.floor((top-start)/height));
      const row = group?.before[0] ?? (this.wrap
        ? nearbyPreviewBlocks(comparison.code.firstElementChild.children,top,top+content.clientHeight).next().value
        : comparison.rows.find(item => !item.hidden && item.previewIndex >= index));
      const rowTop = target => group ? group.mark.getBoundingClientRect().top
        : this.wrap ? target.getBoundingClientRect().top : start+(target.previewIndex ?? row.previewIndex)*height;
      const offset = row && rowTop(row)-top;
      const left = this.previewScroll.scrollLeft;
      this.clearPreviewCaret();
      action();
      if (row) {
        const current = rowTop(comparison.anchor(row));
        const inset = row.hidden && (!group || offset < 10) ? 3*height : offset;
        content.scrollTop += current-top-inset;
      }
      this.previewScroll.scrollLeft = left;
      this.syncComparisonControls(tab);
      this.saveScroll(); this.updateDiffNavigation(); this.previewMatches.queue(); this.queuePersist();
    }
    setPreviewStyle(tab,kind) {
      if (tab.kind === kind) return;
      this.navigate(() => {
        this.saveScroll();
        // Highlighting changes presentation only. The opener owns the comparison scope.
        tab.kind = kind;
        const rendered = tab.preview?.markdown && markdownFile(tab);
        if (rendered) tab.sourceView = kind === 'diff' ? false : undefined;
        this.renderTabs();
        if (tab.preview?.comparison || tab.preview?.markdownDiff) {
          this.syncComparisonControls(tab);
        } else if (tab.preview?.baseline !== this.previewBaseline(tab)) {
          void this.loadTab(tab,true);
        } else {
          if (!rendered && kind === 'diff' && tab.preview?.canTogglePreview) tab.sourceView = true;
          this.loadTab(tab);
        }
      });
    }
    syncComparisonControls(tab) {
      const {highlight,fold,previous,next} = this.diffControls;
      const comparison = tab.preview?.comparison ?? tab.preview?.markdownDiff;
      if (comparison) {
        comparison.layout.dataset.style = tab.kind;
        this.diffBlocks = comparison.blocks ?? comparison.groups.map(group => group.after[0] ?? group.first);
      }
      const visible = !tab.preview?.binary && Boolean(comparison || tab.preview?.change || tab.kind === 'diff' || tab.mode !== 'all' || tab.commit || tab.rangePreview || tab.patch);
      previous.hidden = next.hidden = highlight.hidden = !visible;
      highlight.setAttribute('aria-pressed',String(tab.kind === 'diff'));
      highlight.dataset.tooltip = tab.kind === 'diff' ? '关闭 Diff 高亮' : '高亮 Diff';
      highlight.setAttribute('aria-label',highlight.dataset.tooltip);
      fold.hidden = !comparison?.folds.length;
      if (!fold.hidden) {
        const label = comparison.anyOpen?'折叠全部删除行':'展开全部删除行';
        fold.dataset.tooltip = label; fold.setAttribute('aria-label',label);
        fold.replaceChildren(icon(comparison.anyOpen?'fold':'unfold'));
      }
    }
    renderPreviewToolbar(tab, selectedBase) {
      const mode = JSON.stringify([tab.mode,tab.patch,selectedBase?.id,this.listMode]);
      if (!this.toolbar.hidden && this.addressPicker?.tab === tab && this.diffControls?.toolbarMode === mode
        && this.toolbar.contains(this.terminalPanelButton)) return;
      this.diffControls = undefined;
      this.toolbar.hidden = false; this.toolbar.replaceChildren();
      this.previewNotice.hidden = true; this.renderAddress(tab,this.previewNotice);
      const actions = element('div',undefined,'workspace-view-actions'); this.toolbar.append(actions);
      const list = iconControl('button','tree',this.listMode === 'changes'?'返回改动列表':'返回文件列表','mobile-list');
      list.onclick = () => this.showList();
      actions.append(list);
      const highlight = iconControl('button','highlighter','高亮 Diff','diff-highlight');
      highlight.onclick = () => this.setPreviewStyle(tab,tab.kind === 'diff' ? 'file' : 'diff');
      const previous = iconControl('button','up','上一处改动','diff-previous'), next = iconControl('button','down','下一处改动','diff-next');
      const fold = iconControl('button','unfold','展开全部删除行','diff-fold');
      fold.onclick = () => (tab.preview?.comparison ?? tab.preview?.markdownDiff)?.toggle();
      previous.disabled = next.disabled = true; previous.onclick = () => this.jumpDiff('previous'); next.onclick = () => this.jumpDiff('next');
      this.diffControls = {previous,next,highlight,fold,toolbarMode:mode};
      const display = element('div',undefined,'diff-toolbar-group'), navigation = element('div',undefined,'diff-toolbar-group');
      display.append(highlight,fold); navigation.append(previous,next);
      actions.append(display,navigation);
      if (tab.commit) {
        const commit = element('span',tab.commit.slice(0,8),'git-preview-commit');
        commit.dataset.tooltip = '提交 '+tab.commit;
        actions.append(commit);
      } else if (!selectedBase) {
        const scopes = [];
        if (!absoluteFilePath(tab.path) && this.previewApi(tab.source)) {
          scopes.push(['all','全部改动'],['staged','已暂存'],['unstaged','未暂存']);
        }
        if (tab.patch) scopes.push(['recorded','本次修改']);
        if (scopes.length > 1) {
          highlight.dataset.tooltipDetail = '右键选择比较范围 · '+scopes.find(([mode]) => mode === tab.mode)[1];
          highlight.oncontextmenu = event => {
            const items = scopes.map(([mode,label]) => [mode === tab.mode?'check':'diff',label,() => {
              if (tab.key !== this.activeKey || tab.mode === mode) return;
              this.navigate(() => { this.saveScroll(); this.setDiffMode(tab,mode); this.loadTab(tab,true); });
            }]);
            this.closest('agentbot-workspace').annotations.showReferenceMenu(event,highlight,items);
          };
        }
      }
      this.syncComparisonControls(tab);
      this.appendLayoutControls(actions);
    }
    async loadTab(tab, forceRefresh = false, liveData) {
      this.deferredPreview = undefined;
      const selectedBase = this.previewRange(tab);
      if (tab.rangePreview && !selectedBase) tab.rangePreview = false;
      const baseline = this.previewBaseline(tab);
      const line = tab.requestedHash ? sourceLine(tab) : tab.preview?.diffWindow?.center ?? tab.preview?.sourceRange?.start ?? tab.preview?.markdownPage?.start ?? sourceLine(tab);
      if (!forceRefresh && this.loadingTab?.key === tab.key && this.loadingTab.path === tab.path && this.loadingTab.kind === tab.kind && this.loadingTab.mode === tab.mode && this.loadingTab.baseline === baseline && this.loadingTab.original === tab.original && this.loadingTab.source === tab.source && this.loadingTab.patch === tab.patch && this.loadingTab.sourceView === tab.sourceView && this.loadingTab.line === line && !this.tabController.signal.aborted) return;
      this.cancelSourceWindow();
      const generation = ++this.generation, revision = tab.stale;
      this.tabController?.abort(); const controller = new AbortController(); this.tabController = controller;
      this.syncFrames();
      if (['new','web','terminal'].includes(tab.kind)) { this.loadingTab = undefined; this.diffBlocks = []; this.diffControls = undefined; await this.loadSpecialTab(tab,forceRefresh,generation,controller); return; }
      const recorded = tab.mode === 'recorded';
      const candidate = tab.filePreviews?.get(previewCacheKey(tab)) ?? tab.preview;
      const cached = !forceRefresh && candidate?.mode === tab.mode && candidate.baseline === baseline && candidate.original === tab.original
        && (!candidate.diffWindow || candidate.kind === tab.kind)
        && (candidate.comparison || candidate.markdownDiff || candidate.kind === tab.kind || tab.mode !== 'all' || tab.commit)
        && (candidate.sourceView === tab.sourceView || candidate.markdownDiff && renderedMarkdown(tab)) && (!recorded || candidate.patch === tab.patch)
        && (candidate.stream && !tab.requestedHash || previewContains(candidate,line)) ? candidate : undefined;
      const focusFirstDiff = tab.kind === 'diff' && !tab.preview && !tab.hash && tab.scrollTop === 0;
      this.loadingTab = cached ? undefined : {key:tab.key,path:tab.path,kind:tab.kind,mode:tab.mode,baseline,original:tab.original,source:tab.source,patch:tab.patch,sourceView:tab.sourceView,line};
      this.diffBlocks = [];
      if (!cached && this.renderedKey !== tab.key) tab.preview = undefined;
      this.renderPreviewToolbar(tab,selectedBase);
      const layoutActions = this.terminalPanelButton;
      const retained = this.renderedKey === tab.key;
      if (!retained && !cached) { this.renderedKey = undefined; this.content.replaceChildren(element('div','正在读取…','content-empty')); }
      try {
        if (tab.source && !this.previewRoot(tab.source)) {
          const sessions = this.closest('agentbot-workspace').sessions;
          await sessions.sessionCheck;
          if (controller.signal.aborted) return;
          const scope = Object.fromEntries(new URL(this.previewApi(tab.source)).searchParams);
          const directory = await sessions.fetch('/directory',{params:{...scope,info:1},signal:controller.signal});
          if (controller.signal.aborted) return;
          this.resolvedDirectories.set(tab.source,directory); this.renderTabs();
        }
        let etag = liveData?.etag;
        const windowed = !renderedMarkdown(tab) && tab.preview?.diffWindow && tab.preview.baseline === baseline && tab.preview.mode === tab.mode;
        const params = windowed ? this.diffWindowParams(tab,line,tab.requestedHash?.slice(1)) : this.previewParams(tab,line);
        if (forceRefresh) params.diffRevision = undefined;
        const data = liveData || cached || await (recorded ? this.loadRecordedDiff(tab,controller.signal)
          : this.request(previewRequest(tab),params,controller,undefined,value => { etag = value; },this.previewApi(tab.source)));
        if (!this.isConnected || generation !== this.generation || !this.tabs.has(tab.key)) return;
        const visible = retained && this.content.clientHeight > 0;
        if (cached && retained && tab.preview === cached) cached.comparison?.apply?.(tab,visible && this.content.scrollTop > 0);
        const top = visible ? this.content.scrollTop : tab.scrollTop, left = visible ? this.previewScroll.scrollLeft : tab.scrollLeft;
        if (cached) {
          if (!retained || tab.preview !== cached) this.mountFilePreview(tab,cached);
          else this.showSourceStatus(cached.sourceNotice);
        } else {
          if (baseline || data.change) tab.original = data.original ?? data.change?.originalPath;
          if (data.canTogglePreview && tab.kind === 'diff') tab.sourceView = !renderedMarkdown(tab);
          this.mountFilePreview(tab,this.createFilePreview(tab,data,etag),Boolean(liveData));
          if (tab.stale === revision) tab.stale = undefined;
        }
        this.renderedKey = tab.key;
        this.updatePreviewZoom();
        if (!forceRefresh && !recorded && !tab.commit) this.rememberRecentFile(tab);
        this.diffBlocks = tab.preview.diffBlocks;
        this.syncComparisonControls(tab);
        this.toolbar.querySelector('.toggle-file-preview')?.remove();
        if (data.canTogglePreview) {
          const toggle = iconControl('button',tab.sourceView?'preview':'code',tab.sourceView?'切换到预览模式':'查看原文件','toggle-file-preview');
          toggle.onclick = () => this.toggleFileView(tab);
          layoutActions.before(toggle);
        }
        this.content.scrollTop = top; this.previewScroll.scrollLeft = left;
        if (focusFirstDiff && this.diffBlocks.length) tab.hash = tab.requestedHash = '#'+this.diffBlocks[0].id;
        window.agentBotDiagrams?.scan();
        this.restoreHash(tab); this.projectSearch.reveal(tab); this.updateDiffNavigation(); this.queuePersist();
        this.showPreviewNotice(this.previewNotice,tab,data.gitError ? '读取 Git 状态失败：'+data.gitError : '','toolbar');
      } catch (error) {
        if (this.isConnected && generation === this.generation) {
          this.renderedKey = undefined;
          this.updatePreviewZoom();
          this.updateDiffNavigation();
          this.previewNotice.hidden = true;
          this.notice(this.content,'读取'+(tab.kind === 'diff'?' Diff':'文件')+'失败：'+error.message,() => this.loadTab(tab,true));
        }
      } finally {
        if (generation === this.generation) {
          this.loadingTab = undefined;
          this.queueSourceWindow();
          if (!liveData && tab.stale && tab.preview) void this.refreshLivePreview(tab);
        }
      }
    }
  }
  class AgentBotWorkspace extends HTMLElement {
    conserveData() { return narrowFileLayout() || conserveData(); }
    pauseFileUpdates() {
      return this.conserveData() && (document.hidden || window.innerWidth <= 950 && this.dataset.pane !== 'files');
    }
    syncFileSubscription() {
      if (this.pauseFileUpdates()) this.stopFileEvents();
      else if (!this.fileStream && this.filesPanel) this.watchFiles(this.filesPanel);
    }
    createIcon(name) { return icon(name); }
    createChatFind(navigation,reading) { return new WorkspaceChatFind(navigation,reading); }
    toolIcon(kind) {
      const glyph = icon(Object.hasOwn(toolIcons,kind) ? toolIcons[kind] : 'tool');
      glyph.classList.add('session-tool-icon');
      return glyph;
    }
    connectedCallback() {
      this.positions = new Map(); this.paneScrollPositions = new Map(); this.navigating = this.restoring = false;
      this.taskPanels = new Map(); this.guestPanel = undefined;
      this.directoryCache = new DirectoryCache(); this.fileRevision = 0;
      const initialHref = window.location.href, initialUrl = new URL(initialHref);
      const initialTask = appBase ? this.taskFromUrl(initialHref) : undefined;
      this.guestUrl = root ? apiBase : historyScope;
      const state = window.history.state; this.historyIndex = state?.workspace === historyScope ? state.index : 0;
      this.layoutWidth = window.innerWidth;
      const params = initialUrl.searchParams, requestedPane = params.get('pane');
      const historyPane = state?.workspace === historyScope && state.route?.task === initialTask ? state.route?.pane : undefined;
      const bareEntry = !params.has('entry') && !params.has('view') && !initialUrl.hash;
      const lastPane = appBase && this.layoutWidth <= 950 && bareEntry ? stored(lastPaneKey) : undefined;
      const rememberedPane = !params.has('pane')
        ? [historyPane,lastPane].find(pane => workspacePanes.includes(pane)) : undefined;
      const defaultPane = root || params.has('entry') || params.has('view') ? 'files'
        : !initialTask ? 'tasks' : params.has('list') ? 'files' : 'chat';
      const entryPane = this.homePane(initialUrl) ?? (workspacePanes.includes(requestedPane) ? requestedPane : rememberedPane ?? defaultPane);
      const initialPane = this.mainPane(entryPane);
      this.dataset.pane = initialPane;
      this.taskSidebarPinned = stored(taskSidebarKey) === true;
      if (entryPane !== initialPane) this.setTaskSidebarPinned(true);
      this.dataset.taskSidebar = 'closed';
      this.taskSidebarWidth = stored(taskSidebarWidthKey);
      this.innerHTML = '<header class="workspace-header"><div class="workspace-title"></div><small class="workspace-status">只读工作台</small><nav class="workspace-nav" aria-label="工作台区域"><button data-pane="tasks">任务</button><button data-pane="chat">聊天</button><button data-pane="files" aria-pressed="true">文件</button></nav></header><main class="workspace-layout"><workspace-task-list></workspace-task-list><workspace-chat></workspace-chat></main>';
      this.layout = appBase ? this.globalLayout() : {};
      this.taskSplitter = this.separator('sidebar','调整任务侧栏宽度');
      this.querySelector('workspace-chat').before(this.taskSplitter);
      this.chatSplitter = this.separator('chat','调整聊天区域宽度');
      const layout = this.querySelector('.workspace-layout');
      this.panelSizing = this.createPanelSizing(layout);
      layout.append(this.chatSplitter);
      layout.addEventListener('touchstart',this.startPaneSwipe,{passive:true});
      layout.addEventListener('touchmove',this.movePaneSwipe,{passive:false});
      layout.addEventListener('touchend',this.finishPaneSwipe,{passive:false});
      layout.addEventListener('touchcancel',() => { if (!this.paneSwipe?.animations) this.cancelPaneSwipe(); });
      layout.addEventListener('contextmenu',this.cancelPaneSwipe);
      // The signed entry authorizes this project's files, not the task's conversation.
      const files = root && initialTask ? this.createFilesPanel(initialTask,apiBase,root) : this.getGuestPanel();
      this.showFilesPanel(files);
      const collapse = this.taskToggle = iconControl('button','sidebar','折叠任务侧栏','toggle-sidebar');
      this.taskSidebar = this.querySelector('workspace-task-list');
      this.bindTaskLongPress(this.taskSidebar);
      this.taskSidebar.id = 'workspace-task-sidebar'; collapse.setAttribute('aria-controls',this.taskSidebar.id);
      collapse.onclick = () => this.toggleTaskSidebar();
      collapse.onpointerenter = event => {
        if (event.pointerType === 'mouse') this.setTaskPreview(true);
      };
      this.taskSidebar.onpointerenter = this.taskSplitter.onpointerenter = () => clearTimeout(this.taskPreviewTimer);
      collapse.onpointerleave = this.taskSidebar.onpointerleave = this.taskSplitter.onpointerleave = () => this.deferTaskPreviewClose();
      this.taskSplitter.onfocusout = () => this.deferTaskPreviewClose();
      this.taskSidebar.onfocusout = () => {
        if (!this.taskSidebar.matches(':hover') && !collapse.matches(':hover')) this.deferTaskPreviewClose();
      };
      window.addEventListener('keydown',this.dismissPanelPreview);
      this.querySelector('.workspace-header').prepend(collapse);
      const collapseFiles = iconControl('button','explorer','折叠文件工作区','toggle-files'); collapseFiles.onclick = () => this.togglePanel('files'); this.querySelector('.workspace-header').append(collapseFiles);
      this.themeToggle = iconControl('button','moon','切换到深色模式','toggle-theme');
      this.themeToggle.type = 'button';
      collapseFiles.before(this.themeToggle);
      this.installFullscreenToggle();
      window.visualViewport?.addEventListener('resize',this.syncVisibleViewport);
      window.visualViewport?.addEventListener('scroll',this.syncVisibleViewport);
      window.navigator?.virtualKeyboard?.addEventListener('geometrychange',this.syncVisibleViewport);
      this.systemTheme = window.matchMedia?.('(prefers-color-scheme: dark)');
      this.themePreference = stored(themeKey);
      this.themeToggle.onclick = () => this.setThemePreference(document.documentElement.dataset.workspaceTheme === 'dark' ? 'light' : 'dark');
      this.systemTheme?.addEventListener?.('change',this.applyTheme);
      window.addEventListener('storage',this.syncPreferences);
      window.addEventListener('keydown',this.previewTextShortcut);
      this.applyPreviewFontSize(stored(previewFontKey));
      this.applyTheme();
      window.addEventListener('resize',this.layoutResize);
      this.scrollbars = new WorkspaceScrollbars(this);
      this.scrollbars.layer.addEventListener('pointerout',() => {
        this.deferTaskPreviewClose();
        this.filesPanel?.deferExplorerPreviewClose();
      });
      this.tooltips = new WorkspaceTooltips(this);
      this.commandPalette = new WorkspaceCommandPalette(this);
      const search = iconControl('button','search','打开命令面板','open-command-palette');
      search.type = 'button'; search.setAttribute('aria-haspopup','dialog'); search.setAttribute('aria-controls',this.commandPalette.dialog.id);
      search.setAttribute('aria-keyshortcuts','Control+P Meta+P');
      search.onclick = () => this.commandPalette.open('overview');
      collapse.after(search);
      this.updateProjectHeading(project,root);
      const status = this.querySelector('.workspace-status');
      if (appBase) {
        this.connectionNotice = new ConnectionNotice({retry:() => this.sessions?.reconnect(),recovery:error => workspaceClient.recovery(error,{online:window.navigator?.onLine !== false})});
        this.querySelector('.workspace-header').after(this.connectionNotice.element);
        this.networkButton = iconControl('button','network','正在连接工作台','workspace-network');
        this.networkButton.type = 'button';
        this.networkButton.dataset.tooltipOnClick = '';
        this.networkButton.dataset.connectionTooltip = '';
        this.networkButton.tooltipRefreshMs = 1000;
        this.networkButton.tooltipDetail = () => connectionDetails(workspaceClient.connection.value);
        this.connectionChanged = workspaceClient.connection.subscribe(({lastRequest}) => {
          if (this.networkButton.dataset.quality !== 'good' || !lastRequest || lastRequest === this.lastNetworkRequest) return;
          this.lastNetworkRequest = lastRequest;
          this.sampleNetworkDelay(lastRequest.ms);
        });
        status.replaceChildren(this.networkButton);
        this.accountMenu = new WorkspaceAccountMenu(this,status);
        this.statusBar = new window.AgentBotWorkspaceStatusBar(this,status,stored,put);
      } else status.replaceChildren(icon('lock'),element('span','只读'));
      for (const button of this.querySelectorAll('[data-pane]')) {
        const pane = button.dataset.pane, label = {tasks:'任务',chat:'聊天',files:'文件与改动列表'}[pane];
        button.replaceChildren(icon(pane === 'files'?'folder':pane)); button.classList.add('icon-control'); button.dataset.tooltip = label; button.setAttribute('aria-label',label);
        button.setAttribute('aria-pressed',String(pane === initialPane));
        button.onclick = () => this.navigate(() => {
          if (pane === 'files' && this.dataset.pane === pane) this.filesPanel.showList();
          else this.selectPane(pane);
        });
      }
      this.addEventListener('workspace-status',this.statusChanged);
      this.saveDirectoryCache = () => { this.directoryCache.persist(); this.stopFileEvents(); };
      this.resumeFileSync = () => {
        this.syncFileSubscription();
        if (!document.hidden && this.filesPanel?.fileChanges) this.filesPanel.queueFileSync({});
      };
      this.resumeFileEvents = () => { if (this.filesPanel) this.watchFiles(this.filesPanel); };
      this.handleTerminalShortcut = event => {
        if (event.origin !== window.location.origin || event.data?.type !== 'agentbot-workspace-open-file-search') return;
        const files = this.filesPanel, tab = files?.tabs.get(files.activeKey);
        if (!files || files.hidden) return;
        const frame = tab?.kind === 'terminal' && files.dataset.view === 'content' ? tab.frame
          : !files.terminalPanelBody.hidden ? files.activePanelTab?.frame : undefined;
        if (!frame || event.source !== frame.contentWindow) return;
        this.commandPalette.open(event.data.commands === true ? 'commands' : 'overview');
      };
      if (appBase) window.addEventListener('message',this.handleTerminalShortcut);
      document.addEventListener('visibilitychange',this.resumeFileSync);
      document.addEventListener('visibilitychange',this.checkWorkspaceVersion);
      window.addEventListener('online',this.checkWorkspaceVersion);
      this.scheduleWorkspaceVersionCheck();
      window.addEventListener('pagehide',this.saveDirectoryCache); window.addEventListener('pageshow',this.resumeFileEvents);
      window.addEventListener('popstate',this.historyChanged); window.addEventListener('pagehide',this.persistHistory);
      window.addEventListener('beforeunload',this.persistHistory);
      if (appBase) this.sessions = new window.AgentBotSessionWorkspace(this,appBase);
      this.annotations = new WorkspaceAnnotations(this);
      // Reload may snapshot its URL before beforeunload saves the final reading position.
      const reload = state?.workspace === historyScope && window.performance?.getEntriesByType('navigation')[0]?.type === 'reload';
      if (root || !initialTask) this.restoreFilesPanel(reload?state.position:undefined,reload?state.url:undefined,
        appBase && !params.has('pane') ? initialPane : undefined);
      else {
        this.layout.filesCollapsed = true;
        this.applyLayout();
      }
      this.addEventListener('scroll',this.queuePersist,true);
      window.addEventListener('hashchange',this.urlChanged);
      if (state?.workspace === historyScope && state.boundary) { this.syncedUrl = window.location.href; this.stepHistory(1); return; }
      this.persistHistory();
      if (!this.savedTreeModes.has(files.listMode)) {
        files.revealCurrentFile(true);
      }
    }
    disconnectedCallback() {
      this.cancelPaneSwipe();
      this.statusBar?.dispose();
      this.accountMenu?.dispose();
      installReminder?.connect(null);
      this.connectionChanged?.();
      this.resetNetworkSamples();
      this.connectionNotice?.dispose();
      this.removeEventListener('workspace-status',this.statusChanged);
      this.sessions?.dispose(); this.stopFileEvents();
      this.annotations?.disconnect();
      this.commandPalette.disconnect();
      this.systemTheme?.removeEventListener?.('change',this.applyTheme);
      for (const event of ['fullscreenchange','webkitfullscreenchange']) document.removeEventListener(event,this.updateFullscreenButton);
      window.visualViewport?.removeEventListener('resize',this.syncVisibleViewport);
      window.visualViewport?.removeEventListener('scroll',this.syncVisibleViewport);
      window.navigator?.virtualKeyboard?.removeEventListener('geometrychange',this.syncVisibleViewport);
      window.removeEventListener('storage',this.syncPreferences);
      window.removeEventListener('keydown',this.previewTextShortcut);
      clearTimeout(this.cacheSaveTimer); this.directoryCache.persist();
      document.removeEventListener('visibilitychange',this.resumeFileSync);
      document.removeEventListener('visibilitychange',this.checkWorkspaceVersion);
      window.removeEventListener('online',this.checkWorkspaceVersion);
      clearTimeout(this.workspaceVersionTimer); this.workspaceVersionRequest?.abort();
      window.removeEventListener('pagehide',this.saveDirectoryCache); window.removeEventListener('pageshow',this.resumeFileEvents);
      if (appBase) window.removeEventListener('message',this.handleTerminalShortcut);
      this.scrollbars.disconnect(); this.tooltips.disconnect();
      this.finishHistoryTraversal();
      window.removeEventListener('resize',this.layoutResize); this.endDrag?.();
      if (this.panelSizing) {
        const {sheet} = this.panelSizing;
        document.adoptedStyleSheets = document.adoptedStyleSheets.filter(entry => entry !== sheet);
        this.panelSizing = undefined;
      }
      window.removeEventListener('keydown',this.dismissPanelPreview); clearTimeout(this.taskPreviewTimer);
      this.removeEventListener('scroll',this.queuePersist,true); window.removeEventListener('hashchange',this.urlChanged); clearTimeout(this.persistTimer);
      window.removeEventListener('popstate',this.historyChanged); window.removeEventListener('pagehide',this.persistHistory); window.removeEventListener('beforeunload',this.persistHistory);
    }
    applyTheme = () => {
      const dark = this.themePreference === 'dark' || (this.themePreference !== 'light' && this.systemTheme?.matches);
      const theme = dark ? 'dark' : 'light', previousTheme = document.documentElement.dataset.workspaceTheme;
      document.documentElement.dataset.workspaceTheme = theme;
      this.terminalScrollbarColor = window.getComputedStyle?.(document.documentElement)?.getPropertyValue?.('--scrollbar')?.trim();
      const label = dark ? '切换到浅色模式' : '切换到深色模式';
      this.themeToggle.replaceChildren(icon(dark ? 'sun' : 'moon'));
      this.themeToggle.dataset.tooltip = label;
      this.themeToggle.setAttribute('aria-label',label);
      if (theme !== previousTheme) {
        this.filesPanel?.syncFrames();
        window.agentBotDiagrams?.scan();
      }
    };
    installFullscreenToggle() {
      const page = document.documentElement;
      const enter = page.requestFullscreen || page.webkitRequestFullscreen, exit = document.exitFullscreen || document.webkitExitFullscreen;
      const button = this.fullscreenToggle = iconControl('button','fullscreen','进入全屏','toggle-fullscreen');
      button.type = 'button';
      button.disabled = !enter || !exit || (document.fullscreenEnabled ?? document.webkitFullscreenEnabled) === false;
      this.themeToggle.after(button);
      this.updateFullscreenButton();
      if (button.disabled) return;
      for (const event of ['fullscreenchange','webkitfullscreenchange']) document.addEventListener(event,this.updateFullscreenButton);
      button.onclick = async () => {
        try {
          if (document.fullscreenElement || document.webkitFullscreenElement) await exit.call(document);
          else await enter.call(page);
        } catch { button.dataset.tooltip = '浏览器未能切换全屏'; }
      };
    }
    syncVisibleViewport = () => {
      // Some fullscreen browsers pan to the caret without resizing the layout viewport.
      const view = window.visualViewport;
      if (!view) return;
      const height = window.innerHeight;
      const mobile = window.innerWidth <= 950 || window.matchMedia?.('(pointer: coarse)').matches;
      const keyboard = window.navigator?.virtualKeyboard?.boundingRect;
      const top = Math.max(0,Math.min(view.offsetTop,height-view.height));
      const bottom = Math.min(height,top+view.height,keyboard?.height ? keyboard.top : height);
      const fit = mobile && view.scale === 1 && bottom > top && bottom-top < height-1;
      this.style.maxHeight = fit ? bottom+'px' : '';
      this.style.paddingTop = fit && top ? top+'px' : '';
      if (fit) this.style.setProperty('--workspace-visible-height',(bottom-top)+'px');
      else this.style.removeProperty('--workspace-visible-height');
    };
    updateFullscreenButton = () => {
      this.syncVisibleViewport();
      const button = this.fullscreenToggle, active = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
      const label = button.disabled ? '此浏览器不支持网页全屏' : active ? '退出全屏' : '进入全屏';
      button.replaceChildren(icon(active ? 'exitFullscreen' : 'fullscreen'));
      button.dataset.tooltip = label; button.setAttribute('aria-label',label); button.setAttribute('aria-pressed',String(active));
    };
    connectDisplay(settings) {
      if (!settings) return;
      // Import legacy browser preferences once, without overwriting a profile edited elsewhere.
      const theme = stored(themeKey), font = stored(previewFontKey), wrap = stored(previewWrapKey);
      const legacy = {};
      if (['light','dark'].includes(theme)) legacy.theme = theme;
      if (Number.isInteger(font) && font >= minPreviewFontSize && font <= maxPreviewFontSize) legacy.previewFontSize = font;
      if (typeof wrap === 'boolean') legacy.previewWrap = wrap;
      this.receiveDisplay(settings);
      if (Object.keys(legacy).length) this.saveDisplay(legacy,true);
    }
    receiveDisplay(settings) {
      if (!settings || this.displayWrite) return;
      this.profileDisplay = settings;
      this.themePreference = settings.theme === 'system' ? null : settings.theme ?? null;
      this.applyTheme();
      this.applyPreviewFontSize(settings.previewFontSize);
      this.filesPanel?.setWrap(settings.previewWrap === true);
    }
    saveDisplay(preferences,initialize = false) {
      const grant = this.sessions.csrf;
      const write = this.displayWrite = Promise.resolve(this.displayWrite).then(async () => {
        if (grant !== this.sessions.csrf) return;
        try {
          const saved = await this.sessions.fetch('/display-settings',{body:{preferences,initialize}});
          if (grant !== this.sessions.csrf) return;
          this.profileDisplay = saved;
          if (initialize) {
            try { for (const key of [themeKey,previewFontKey,previewWrapKey]) window.localStorage.removeItem(key); } catch {}
          }
        } catch {
          if (grant === this.sessions.csrf) this.sessions.setChatError('工作台显示设置未保存，请重试。');
        }
      }).finally(() => {
        if (this.displayWrite !== write) return;
        this.displayWrite = undefined;
        if (grant === this.sessions.csrf) this.receiveDisplay(this.profileDisplay);
      });
    }
    setThemePreference(value) {
      this.themePreference = ['light','dark'].includes(value) ? value : null;
      if (this.profileDisplay) this.saveDisplay({theme:this.themePreference ?? 'system'});
      else put(themeKey,this.themePreference);
      this.applyTheme();
    }
    syncPreferences = event => {
      if (this.profileDisplay) return;
      if (event.key === themeKey || event.key === null) {
        this.themePreference = stored(themeKey);
        this.applyTheme();
      }
      if (event.key === previewFontKey || event.key === null) this.applyPreviewFontSize(stored(previewFontKey));
      if (event.key === previewWrapKey || event.key === null) this.filesPanel?.setWrap(stored(previewWrapKey) === true);
    };
    applyPreviewFontSize(size) {
      if (!Number.isInteger(size) || size < minPreviewFontSize || size > maxPreviewFontSize) size = defaultPreviewFontSize;
      const previous = this.previewFontSize;
      if (previous === size) return;
      const files = this.filesPanel, content = files?.content;
      const top = content?.querySelector('pre.code') ? content.scrollTop : 0;
      this.previewFontSize = size;
      this.style.setProperty('--workspace-preview-font-size',`${size}px`);
      this.style.setProperty('--workspace-preview-zoom',String(size/defaultPreviewFontSize));
      if (previous && top > 0) content.scrollTop = top*size/previous;
      files?.updatePreviewZoom();
      files?.updateDiffNavigation();
      files?.previewMatches.queue();
      this.annotations?.refresh();
    }
    setPreviewFontSize(size) {
      this.applyPreviewFontSize(size);
      if (this.profileDisplay) this.saveDisplay({previewFontSize:this.previewFontSize});
      else put(previewFontKey,size);
    }
    previewTextShortcut = event => {
      if (event.defaultPrevented || event.isComposing) return;
      const wrap = event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
        && (event.code === 'KeyZ' || event.key?.toLowerCase() === 'z');
      const delta = !event.altKey && (event.ctrlKey || event.metaKey)
        ? event.key === '-' ? -1 : event.key === '+' || event.key === '=' ? 1 : 0 : 0;
      if (!wrap && !delta) return;
      const files = this.filesPanel, content = files?.content, target = event.target;
      if (!content?.clientHeight || !(wrap ? files.hasCodePreview() : files.hasTextPreview())) return;
      if (target?.closest?.('input,textarea,select,[contenteditable]:not([contenteditable=false])') || this.querySelector('dialog[open]')) return;
      const hover = (target === document.body || target === document.documentElement) && content.matches(':hover');
      if (target?.closest?.('workspace-files') !== files && !hover) return;
      event.preventDefault();
      if (wrap) {
        if (!event.repeat) files.toggleWrap();
        return;
      }
      const size = this.previewFontSize + delta;
      if (size < minPreviewFontSize || size > maxPreviewFontSize) return;
      this.setPreviewFontSize(size);
    };
    bindTaskLongPress(list) {
      let press;
      const reset = () => { clearTimeout(press?.timer); press = undefined; };
      list.addEventListener('touchstart',event => {
        reset();
        if (!narrowFileLayout() || event.touches.length !== 1 || event.defaultPrevented) return;
        const row = event.target.closest(taskRow);
        if (!row) return;
        const {clientX,clientY} = event.touches[0];
        press = {row,clientX,clientY};
        // Some touch browsers don't dispatch contextmenu when text selection is disabled.
        press.timer = setTimeout(() => {
          if (!row.isConnected || document.hidden || !narrowFileLayout()) return;
          row.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX,clientY}));
        },500);
      },{passive:true});
      list.addEventListener('touchmove',event => {
        if (!press || press.opened || press.moved) return;
        const touch = event.touches[0];
        if (touch && Math.max(Math.abs(touch.clientX-press.clientX),Math.abs(touch.clientY-press.clientY)) < 6) return;
        clearTimeout(press.timer);
        press.moved = true;
      },{passive:true});
      list.addEventListener('contextmenu',event => {
        if (!press?.row.contains(event.target)) return;
        clearTimeout(press.timer);
        if (press.opened || press.moved) { event.preventDefault(); event.stopPropagation(); return; }
        press.opened = true;
      },{capture:true});
      list.addEventListener('touchend',event => {
        if (press?.opened && event.cancelable) event.preventDefault();
        reset();
      },{passive:false});
      list.addEventListener('touchcancel',reset);
    }
    cancelPaneSwipe = () => {
      const swipe = this.paneSwipe;
      this.paneSwipe = undefined;
      if (!swipe?.incoming) return;
      if (swipe.frame !== undefined) window.cancelAnimationFrame(swipe.frame);
      for (const animation of swipe.animations ?? []) animation.cancel();
      for (const panel of [swipe.panel,swipe.incoming]) {
        delete panel.dataset.paneSwipePanel;
        panel.style.removeProperty('transform');
      }
      swipe.incoming.removeAttribute('inert');
      delete this.dataset.paneSwipe;
      swipe.restoreFiles?.();
      this.scrollbars.queue();
    };
    startPaneSwipe = event => {
      const settle = this.paneSwipe?.finish;
      if (settle) settle();
      else this.cancelPaneSwipe();
      if (!narrowFileLayout() || event.touches.length !== 1 || event.defaultPrevented || window.visualViewport?.scale > 1
        || this.querySelector('dialog[open]')) return;
      if (this.taskSidebar.contains(event.target)) {
        if (this.annotations?.referenceTrigger?.matches(taskRow)) this.annotations.closeReferenceMenu();
        clearControlSelection(taskRow);
      }
      if (this.querySelector('.workspace-reference-menu:not([hidden])') || window.getSelection?.()?.isCollapsed === false) return;
      const {identifier,clientX:x,clientY:y} = event.touches[0];
      // Leave the screen edges to the browser and system navigation gestures.
      if (x < 24 || x > window.innerWidth-24) return;
      // Moving panes ignore pointer events. Hit-test again after completing the previous swipe.
      const target = settle ? document.elementFromPoint?.(x,y) ?? event.target : event.target;
      const pane = this.dataset.pane, panel = target.closest?.(workspacePanePanels[pane]);
      if (!panel || target.closest(paneSwipeControls) || (this.mediumLayout() && (this.taskSidebarPinned || this.dataset.taskSidebar === 'preview'))) return;
      this.paneSwipe = {identifier,x,y,target,pane,panel,startedAt:event.timeStamp};
    };
    movePaneSwipe = event => {
      const swipe = this.paneSwipe;
      if (!swipe) return;
      const touch = event.touches[0];
      if (swipe.animations) return;
      if (event.touches.length !== 1 || touch.identifier !== swipe.identifier || event.defaultPrevented
        || this.dataset.pane !== swipe.pane || window.getSelection?.()?.isCollapsed === false) { this.cancelPaneSwipe(); return; }
      if (!swipe.direction) {
        const dx = touch.clientX-swipe.x, dy = touch.clientY-swipe.y;
        if (Math.max(Math.abs(dx),Math.abs(dy)) < 6) return;
        if (!event.cancelable || !withinPaneSwipeAngle(dx,dy)) { this.cancelPaneSwipe(); return; }
        const direction = Math.sign(dx), next = workspacePanes[workspacePanes.indexOf(swipe.pane)-direction];
        if (!next) { this.cancelPaneSwipe(); return; }
        // Decide once so reaching a scroll boundary mid-gesture never switches panes.
        for (let node = swipe.target; node && node !== swipe.panel.parentElement; node = node.parentElement) {
          if (canScrollWithSwipe(node,direction)) { this.cancelPaneSwipe(); return; }
        }
        Object.assign(swipe,{direction,next});
        this.previewPaneSwipe(swipe,touch.clientX);
      }
      if (event.cancelable) event.preventDefault();
      if (!swipe.incoming) return;
      swipe.offset = this.paneSwipeOffset(swipe,touch.clientX);
      if (swipe.frame === undefined) swipe.frame = window.requestAnimationFrame(() => {
        swipe.frame = undefined;
        this.paintPaneSwipe(swipe);
      });
    };
    previewPaneSwipe(swipe,x) {
      if (swipe.next === 'tasks' && this.mediumLayout()) return;
      if (typeof swipe.panel.animate !== 'function' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
      const layout = swipe.panel.parentElement;
      const incoming = swipe.next === 'files' ? this.filesPanel : layout.querySelector(workspacePanePanels[swipe.next]);
      if (!incoming || incoming.hidden) return;
      const width = layout.clientWidth || window.innerWidth;
      Object.assign(swipe,{incoming,width});
      // Prepare the same view that selection will show, before exposing the incoming pane.
      if (swipe.next === 'files') swipe.restoreFiles = incoming.previewLaunchTab();
      swipe.offset = this.paneSwipeOffset(swipe,x);
      swipe.panel.dataset.paneSwipePanel = 'outgoing'; incoming.dataset.paneSwipePanel = 'incoming';
      incoming.setAttribute('inert',''); this.dataset.paneSwipe = 'dragging';
      this.paintPaneSwipe(swipe);
      this.tooltips.dismiss();
      this.restorePaneScrollers(this.paneScrollers().filter(node => incoming.contains(node)));
      if (swipe.next === 'files') { this.filesPanel.restoreScroll(); this.filesPanel.resizeTabs(); }
      if (swipe.next === 'chat') this.sessions?.restorePosition();
    }
    paneSwipeOffset({x,width,direction},position) {
      return direction*Math.min(width,Math.max(0,direction*(position-x)));
    }
    paintPaneSwipe({panel,incoming,offset,direction,width}) {
      panel.style.transform = `translate3d(${offset}px,0,0)`;
      incoming.style.transform = `translate3d(${offset-direction*width}px,0,0)`;
    }
    finishPaneSwipe = event => {
      const swipe = this.paneSwipe;
      if (!swipe || swipe.animations) return;
      const touch = event.changedTouches?.[0];
      if (!swipe.next || touch?.identifier !== swipe.identifier || event.touches.length || event.defaultPrevented
        || !narrowFileLayout() || !swipe.panel.isConnected || this.dataset.pane !== swipe.pane || window.getSelection?.()?.isCollapsed === false) {
        this.cancelPaneSwipe(); return;
      }
      const dx = swipe.direction*(touch.clientX-swipe.x), dy = Math.abs(touch.clientY-swipe.y);
      const elapsed = event.timeStamp-swipe.startedAt;
      const flick = dx >= 40 && elapsed > 0 && dx/elapsed >= .4;
      const commit = withinPaneSwipeAngle(dx,dy) && (flick || dx >= Math.max(48,Math.min(78,window.innerWidth*.13)));
      if (commit && event.cancelable) event.preventDefault();
      const finish = () => {
        if (this.paneSwipe !== swipe) return;
        this.cancelPaneSwipe();
        if (commit) this.navigate(() => this.selectPane(swipe.next));
      };
      if (!swipe.incoming || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { finish(); return; }
      if (swipe.frame !== undefined) { window.cancelAnimationFrame(swipe.frame); swipe.frame = undefined; }
      swipe.offset = this.paneSwipeOffset(swipe,touch.clientX);
      this.paintPaneSwipe(swipe);
      const end = commit ? swipe.direction*swipe.width : 0, distance = Math.abs(end-swipe.offset);
      if (distance < 1) { finish(); return; }
      this.dataset.paneSwipe = 'settling';
      swipe.finish = finish;
      const timing = {duration:Math.round(120+140*distance/swipe.width),easing:'cubic-bezier(.22,.72,.25,1)',fill:'forwards'};
      swipe.animations = [swipe.panel,swipe.incoming].map((panel,index) => {
        const start = index ? swipe.direction*swipe.width : 0;
        return panel.animate([{transform:`translate3d(${swipe.offset-start}px,0,0)`},
          {transform:`translate3d(${end-start}px,0,0)`}],timing);
      });
      void Promise.all(swipe.animations.map(animation => animation.finished)).then(finish,() => {
        if (this.paneSwipe === swipe) this.cancelPaneSwipe();
      });
    };
    mainPane(pane) {
      // A task link opens the sidebar alongside the current pane at medium widths.
      if (pane !== 'tasks' || !this.mediumLayout()) return pane;
      if (this.dataset.pane === 'chat' || this.dataset.pane === 'files') return this.dataset.pane;
      return this.layout?.chatCollapsed ? 'files' : 'chat';
    }
    selectPane(requestedPane) {
      this.cancelPaneSwipe();
      this.setTaskPreview(false);
      const pane = this.mainPane(requestedPane);
      if (pane !== requestedPane && !this.taskSidebarPinned) {
        this.setTaskSidebarPinned(true);
        this.applyLayout();
      }
      if (!this.restoring && (pane === 'files' || pane === 'chat' && window.innerWidth > 950) && this.panelCollapsed(pane)) {
        this.setPanelCollapsed(pane,false);
        this.applyLayout();
      }
      if (pane === this.dataset.pane) {
        if (!this.restoring && pane === 'files') this.ensureFileLaunchTab();
        return;
      }
      const files = this.filesPanel, scrollers = this.paneScrollers();
      files.saveScroll();
      if (!this.restoring) for (const node of scrollers) if (node.clientHeight > 0) this.paneScrollPositions.set(node,{top:Math.max(0,node.scrollTop || 0),left:Math.max(0,node.scrollLeft || 0)});
      this.dataset.pane = pane;
      if (!this.restoring && pane === 'files') this.ensureFileLaunchTab();
      this.syncFileSubscription();
      files.syncFrames();
      for (const button of this.querySelectorAll('[data-pane]')) button.setAttribute('aria-pressed',String(button.dataset.pane === pane));
      this.updateTaskSidebarButton();
      files.restoreScroll();
      this.restorePaneScrollers(scrollers);
      files.resizeTabs(); this.sessions?.restorePosition(); this.annotations?.refresh();
      if (pane === 'chat') this.sessions?.suggestions.restore();
    }
    restorePaneScrollers(scrollers) {
      const files = this.filesPanel;
      for (const node of scrollers) {
        const position = this.paneScrollPositions.get(node);
        if (position && node.clientHeight > 0) { node.scrollTop = position.top; if (node === files.tabBar) files.scrollTabs(position.left); else node.scrollLeft = position.left; }
      }
    }
    globalLayout() { const saved = stored('agentbot-workspace-layout') || {}; return {
      explorerCollapsed:true,
      ...(typeof saved.sidebar === 'number' ? {sidebar:saved.sidebar} : {}),
      ...(typeof saved.sidebarCollapsed === 'boolean' ? {sidebarCollapsed:saved.sidebarCollapsed} : {}),
    }; }
    initTreeStorage(projectRoot, taskId) {
      this.treeStorageKey = taskId ? 'agentbot-workspace-task-tree:'+taskId+':'+projectPath(projectRoot,projectRoot) : 'agentbot-workspace-tree:'+projectPath(projectRoot);
      this.treeStates = {};
      try { const saved = stored(this.treeStorageKey); if (saved?.v === 1) this.treeStates = readTreeState(saved.trees); } catch {}
      this.savedTreeModes = new Set(Object.keys(this.treeStates));
    }
    homePane(url = new URL(window.location.href)) {
      // History adds pane and layout state even when no task or file has been opened.
      const params = url.searchParams, pane = params.get('pane');
      if (!appBase || this.taskFromUrl(url.href)
        || params.has('entry') || params.has('view') || params.has('list') || pane === 'files') return;
      return pane === 'tasks' ? 'tasks' : 'chat';
    }
    taskFromUrl(href) {
      const id = new URL(href).searchParams.get('task'); return id && id.length <= 200 && !/[\x00-\x1f\x7f]/u.test(id) ? id : undefined;
    }
    chatPositionFromUrl(href) {
      try { return chatAnchor(JSON.parse(new URL(href).searchParams.get('chat') || 'null')); } catch {}
    }
    savedSessionChat(id) { return chatAnchor(stored('agentbot-workspace-task:'+id)?.chat); }
    rightLayout() { const {sidebar,sidebarCollapsed,...right} = this.layout; return right; }
    panelCollapsed(panel) {
      const draft = this.sessions?.newDraft;
      if (draft && panel === 'files') return draft.filesCollapsed !== false;
      if (draft && panel === 'chat') return Boolean(draft.chatCollapsed);
      return Boolean(this.layout[panel+'Collapsed']);
    }
    setPanelCollapsed(panel,collapsed) {
      const draft = this.sessions?.newDraft;
      const key = panel+'Collapsed';
      if (draft && (panel === 'files' || panel === 'chat')) {
        draft[key] = collapsed;
        if (panel === 'files') this.sessions.saveNewTaskDraft();
      } else this.layout[key] = collapsed;
    }
    ensureFileLaunchTab(openList) {
      const visible = window.innerWidth > 950 ? !this.panelCollapsed('files') : this.dataset.pane === 'files';
      if (visible && (appBase || this.filesPanel.fileApi)) this.filesPanel.ensureLaunchTab(openList,!this.restoring);
    }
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
      this.cancelPaneSwipe();
      this.commandPalette?.close();
      if (previous?.isConnected) {
        previous.saveScroll(); previous.panelLayout = this.rightLayout();
        this.persistTrees();
        previous.liveReady = false;
        previous.hidden = true; previous.setAddressPickerVisible(false); previous.syncFrames();
      }
      this.filesPanel = files;
      this.initTreeStorage(files.treeRoot,files.taskId);
      if (files.panelLayout) this.layout = {...this.globalLayout(),...files.panelLayout};
      files.hidden = false; files.setAddressPickerVisible(true); files.updatePreviewZoom();
      if (files.panelLayout && files.gitGraph.state) {
        const state = files.gitGraph.state, range = files.rangeFor(files.explorerDirectory);
        const saved = stored(state.key);
        if (saved?.branch) files.gitGraph.selectBranch(graphBranch(saved,range));
        if (range && state.range !== range) files.applyDiffRange(range,false);
      }
      this.statusChanged({target:files,detail:files.lastStatus || {label:'只读',repository:false}});
      this.watchFiles(files);
    }
    scheduleCacheSave() {
      if (this.cacheSaveTimer) return;
      this.cacheSaveTimer = setTimeout(() => { this.cacheSaveTimer = undefined; this.directoryCache.persist(); },350);
    }
    stopFileEvents() {
      this.fileStream?.close(); this.fileStream = undefined;
      clearTimeout(this.filePoll); this.filePoll = undefined;
      this.watchedFiles = undefined; this.fileStreamReady = false;
    }
    watchFiles(files) {
      if (this.pauseFileUpdates()) { files.syncOnResume = true; this.stopFileEvents(); return; }
      const pending = files.deferredPreview;
      if (pending && files.tabs.get(files.activeKey) === pending) void files.loadTab(pending);
      if (this.watchedFiles === files.treeApi) { if (this.fileStreamReady) this.filesConnected(files); return; }
      this.stopFileEvents();
      if (!files.treeApi) return;
      const api = this.watchedFiles = files.treeApi, url = new URL(api); url.searchParams.set('api','events');
      const stream = this.fileStream = workspaceClient.events(url);
      const fallback = () => {
        if (this.fileStream !== stream) return;
        if (!document.hidden) this.filesPanel?.queueFileSync({reset:true});
        if (stream.readyState === 2) { this.stopFileEvents(); this.watchFiles(this.filesPanel); }
        else this.filePoll = setTimeout(fallback,15_000);
      };
      this.filePoll = setTimeout(fallback,15_000);
      stream.addEventListener('ready',() => {
        if (this.fileStream !== stream) return;
        clearTimeout(this.filePoll); this.filePoll = undefined;
        this.fileStreamReady = true; this.filesConnected(this.filesPanel);
      });
      stream.addEventListener('change',event => {
        if (this.fileStream !== stream) return;
        try {
          const change = JSON.parse(event.data); this.filesPanel.liveRevision = ++this.fileRevision;
          this.filesPanel.lastFileChange = Date.now(); this.filesPanel.queueFileSync(change);
        } catch {}
      });
      stream.onerror = () => {
        if (this.fileStream !== stream) return;
        this.fileStreamReady = false;
        this.scheduleWorkspaceVersionCheck(2000);
        if (!this.filePoll) this.filePoll = setTimeout(fallback,5000);
      };
    }
    filesConnected(files) {
      if (!files?.isConnected) return;
      const resumed = files.liveRevision !== undefined && (!files.liveReady || files.liveRevision !== this.fileRevision);
      const reconnected = files.liveReady;
      files.liveReady = true; files.liveRevision = this.fileRevision;
      if (resumed || reconnected || files.syncOnResume || files.usedDirectoryCache || files.fileChanges) {
        files.syncOnResume = false;
        files.usedDirectoryCache = false; files.lastFileChange = Date.now(); files.queueFileSync({reset:true});
      }
      files.warmDirectories();
    }
    restoreFilesPanel(position, href, pane) {
      const files = this.filesPanel;
      this.restoreUrl(false,position,href,pane);
      if (files.treeApi && files.listMode !== 'changes') void files.updateChangesCount();
    }
    activateTaskPanel(task, nav, render) {
      const apply = () => {
        const previous = this.filesPanel, fileApi = workspaceFileApi(task.workspace);
        let files = this.taskPanels.get(task.id);
        if (files?.fileApi !== fileApi) {
          if (files) this.removeFilesPanel(files);
          files = this.createFilesPanel(task.id,fileApi,task.project.root || '');
        }
        this.taskId = task.id;
        this.dataset.hasTask = 'true';
        files.setTaskDirectories(task.directories);
        this.paneScrollPositions.delete(this.querySelector('.chat-body'));
        this.paneScrollPositions.delete(this.querySelector('workspace-chat textarea'));
        const pane = nav.history ? nav.pane || this.dataset.pane : nav.initial ? this.dataset.pane : 'chat';
        this.showFilesPanel(files);
        files.setDirectoryPanel(task.directoryPanel);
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
        } else if (!nav.initial && (!nav.history || !this.restoreUrl(true,nav.position,nav.href,pane))) this.selectPane(pane);
        if (typeof nav.sentDraft?.filesCollapsed === 'boolean') this.layout.filesCollapsed = nav.sentDraft.filesCollapsed;
        this.updateProjectHeading(task.project.name,task.project.root);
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
        this.taskPanels.clear(); this.directoryCache.clear();
        if (this.guestPanel) this.removeFilesPanel(this.guestPanel);
        this.guestPanel = undefined;
      }
      this.taskId = undefined; this.dataset.hasTask = 'false'; this.taskHistoryPending = false;
      this.updateTaskTitle();
      const guest = this.getGuestPanel(), returning = this.filesPanel !== guest;
      this.showFilesPanel(guest);
      if (href) {
        const homePane = this.homePane(new URL(href));
        this.restoreFilesPanel(undefined,href,homePane ?? (root ? 'files' : 'tasks'));
        if (homePane) this.sessions.openNewTask(undefined,{showChat:false});
      } else if (returning && !guest.panelLayout) this.restoreFilesPanel(undefined,this.guestUrl,this.dataset.pane);
      this.applyLayout();
      this.updateProjectHeading(project,root);
    }
    updateProjectHeading(name, directory) {
      const heading = this.querySelector('.workspace-title');
      heading.textContent = platform.context ? name : name+' · Workspace';
      if (directory) heading.dataset.tooltip = directory;
      else delete heading.dataset.tooltip;
    }
    updateTaskTitle(task) {
      const title = task ? [task.title,task.promptPreview,task.project.root && task.project.name,'AgentBot Workspace'].filter(Boolean).join(' · ') : workspacePageTitle;
      if (document.title !== title) document.title = title;
    }
    updateSessionStatus(quality,label) {
      installReminder?.connect(quality === 'good' ? this : null);
      if (quality === 'good') {
        this.connectionNotice?.hide();
        if (this.networkButton.dataset.quality === 'good') return;
      }
      this.resetNetworkSamples();
      this.lastNetworkRequest = workspaceClient.connection.value.lastRequest;
      this.updateNetworkSignal(quality,label,this.lastNetworkRequest?.ms);
    }
    resetNetworkSamples() {
      clearTimeout(this.networkSampleTimer);
      this.networkSamples = undefined;
    }
    sampleNetworkDelay(ms) {
      if (!this.networkSamples) {
        this.networkSamples = [];
        this.networkSampleTimer = setTimeout(() => {
          const samples = this.networkSamples.sort((a,b) => a-b);
          this.networkSamples = undefined;
          const mid = Math.floor(samples.length/2);
          const median = samples.length % 2 ? samples[mid] : (samples[mid-1]+samples[mid])/2;
          this.updateNetworkSignal('good',undefined,median);
        },2000);
      }
      if (this.networkSamples.length === 64) this.networkSamples.shift();
      this.networkSamples.push(ms);
    }
    updateNetworkSignal(quality,label,ms) {
      const button = this.networkButton;
      const bars = quality === 'good' ? requestBars(ms) : quality === 'weak' ? 1 : 0;
      if (quality === 'good') label = bars ? '已连接，连接质量'+['','较差','一般','良好','优秀'][bars] : '已连接，暂无延迟数据';
      if (button.dataset.quality === quality && button.dataset.bars === String(bars) && button.dataset.tooltip === label) return;
      this.dataset.liveConnection = String(quality === 'good' || quality === 'weak');
      button.dataset.quality = quality;
      button.dataset.bars = String(bars);
      button.dataset.tooltip = label;
      button.setAttribute('aria-label',label);
    }
    scheduleWorkspaceVersionCheck(delay = 30_000) {
      if (!workspaceClient.features.hostAssets) return;
      if (!workspaceRevision || !workspaceScript || this.reloadingWorkspace || !this.isConnected) return;
      const due = Date.now()+delay;
      if (this.workspaceVersionTimer !== undefined && this.workspaceVersionDue <= due) return;
      clearTimeout(this.workspaceVersionTimer);
      this.workspaceVersionDue = due;
      this.workspaceVersionTimer = setTimeout(() => {
        this.workspaceVersionTimer = undefined;
        void this.checkWorkspaceVersion();
      },delay);
    }
    checkWorkspaceVersion = async () => {
      if (document.hidden || this.workspaceVersionRequest || this.reloadingWorkspace || !this.isConnected || !workspaceRevision || !workspaceScript) return;
      const controller = this.workspaceVersionRequest = new AbortController();
      const timeout = setTimeout(() => controller.abort(),5000);
      let delay = 30_000;
      try {
        const response = await workspaceClient.fetch(new URL(workspaceScript,window.location.href),{method:'HEAD',cache:'no-store',signal:controller.signal});
        if (response.ok && !controller.signal.aborted) this.reloadWorkspaceIfUpdated(response.headers?.get('X-AgentBot-Workspace-Revision'),
          response.headers?.get('X-AgentBot-Workspace-Instance'));
        else delay = 5000;
      } catch { delay = 5000; }
      finally {
        clearTimeout(timeout); this.workspaceVersionRequest = undefined;
        this.scheduleWorkspaceVersionCheck(this.workspaceUpdatePending ? 3000 : delay);
      }
    };
    reloadWorkspaceIfUpdated(revision,instance) {
      if (!workspaceClient.features.hostAssets) return false;
      if (this.reloadingWorkspace) return true;
      if (!this.isConnected || !workspaceRevision) return false;
      const updated = /^[a-f0-9]{64}$/u.test(revision || '') && revision !== workspaceRevision;
      const restarted = workspaceInstance && /^[a-f0-9]{32}$/u.test(instance || '') && instance !== workspaceInstance;
      this.workspaceUpdatePending ||= Boolean(updated || restarted);
      if (!this.workspaceUpdatePending) return false;
      if (this.sessions?.hasUnstoredDraft()) {
        this.scheduleWorkspaceVersionCheck(3000);
        return false;
      }
      this.reloadingWorkspace = true;
      this.persistHistory();
      window.location.reload();
      return true;
    }
    chatDiffUrl({entry,source,original}) {
      const url = new URL(this.taskRouteUrl(this.taskId));
      url.searchParams.set('entry',entry);
      url.searchParams.set('kind','diff');
      if (source) url.searchParams.set('sourceDir',source);
      if (original) url.searchParams.set('original',original);
      return url.href;
    }
    openChatFile(entry,kind,hash,source,original,patch) {
      const files = this.filesPanel;
      if (!this.taskId && !this.sessions?.newDraft) return;
      if (kind === 'file' && localAddress(entry)) { void this.openChatLocalFile(files,entry,hash); return; }
      this.chatFileJump = undefined;
      if (!patch && (!files.previewApi(source) || source && !files.previewRoot(source))) return;
      this.navigate(() => {
        this.selectPane('files');
        files.openFile(entry,kind,original,hash,undefined,source,patch);
      });
    }
    openQuoteFile({path,line,originalLine,originalPath,anchor,directory}) {
      if (directory) { void this.openChatLocalFile(this.filesPanel,path,undefined,'directory'); return; }
      const number = Number((originalLine || line)?.split('–')[0]);
      const hash = Number.isSafeInteger(number) && number > 0 ? '#'+(originalLine?'D':'L')+number : undefined;
      const kind = originalLine || anchor?.kind === 'diff' ? 'diff' : 'file';
      const original = originalPath || anchor?.originalPath;
      if (localAddress(path)) void this.openChatLocalFile(this.filesPanel,path,hash,kind,original,anchor?.patch,anchor?.commit);
      else this.openChatFile(path,kind,hash,undefined,original,anchor?.patch);
    }
    openQuoteWeb(url) {
      try {
        const address = webAddress(url);
        this.navigate(() => {
          this.selectPane('files');
          this.filesPanel.openFile(address,'web');
        });
      } catch (error) { this.sessions.setChatError(error.message); }
    }
    async openQuoteCommit(source) {
      const files = this.filesPanel, repository = source.repository;
      if (!files.treeRoot || projectPath(files.treeRoot,repository) !== projectPath(repository,repository)) {
        if (!files.directoryStrip) { this.sessions.setChatError('请先打开提交所在的任务。'); return; }
        if (!await files.directoryAction('open-path',{address:repository}) || files !== this.filesPanel) return;
      }
      this.navigate(() => {
        this.selectPane('files'); this.setPanelCollapsed('explorer',false);
        files.gitGraph.sync();
        if (narrowFileLayout() || files.dataset.specialTab === 'true') files.showList();
        this.applyLayout(); files.gitGraph.revealCommit(source);
      });
    }
    async openChatLocalFile(files,address,hash,kind = 'file',originalPath,patch,commit) {
      const sessions = this.sessions, task = this.taskId, draft = sessions?.newDraft;
      if (!sessions) return;
      const jump = this.chatFileJump = {};
      const active = () => this.isConnected && this.filesPanel === files && this.taskId === task && sessions.newDraft === draft && this.chatFileJump === jump;
      try {
        await sessions.sessionCheck;
        if (!active()) return;
        if (!sessions.csrf) { sessions.showLogin(() => { if (active()) void this.openChatLocalFile(files,address,hash,kind,originalPath,patch,commit); }); return; }
        if (kind === 'directory') { await files.revealQuotedDirectory(address,active); return; }
        // A deleted file can still be opened as a Diff through a known task directory.
        const scoped = kind === 'diff' && [undefined,...files.resolvedDirectories.keys(),...(files.taskDirectories ?? []).map(item => item.id)]
          .map(source => ({source,root:files.previewRoot(source)}))
          .sort((a,b) => (b.root?.length ?? 0)-(a.root?.length ?? 0))
          .find(({root}) => annotationEntry(address,root));
        const {directory,entry,source} = scoped ? {entry:annotationEntry(address,scoped.root),source:scoped.source} : await files.resolveLocalDirectory(address);
        if (!active()) return;
        if (!entry) { if (directory) await files.openDirectoryInTree(directory); return; }
        const original = originalPath && annotationEntry(originalPath,files.previewRoot(source));
        this.navigate(() => {
          this.selectPane('files');
          files.openFile(entry,kind,original,hash,undefined,source,patch,commit);
        });
      } catch (error) {
        if (active()) sessions.setChatError(error.message);
      }
    }
    paneScrollers() { return [...this.querySelectorAll('workspace-task-list,.chat-body,workspace-chat textarea'),this.filesPanel.tabBar]; }
    mediumLayout() { return window.innerWidth > 650 && window.innerWidth <= 950; }
    canPreviewTaskSidebar() {
      return this.mediumLayout() ? !this.taskSidebarPinned
        : window.innerWidth > 950 && Boolean(this.layout.sidebarCollapsed);
    }
    layoutResize = () => {
      this.syncVisibleViewport();
      const previousWidth = this.layoutWidth, pane = this.dataset.pane;
      this.layoutWidth = window.innerWidth;
      if (previousWidth !== this.layoutWidth || !narrowFileLayout()) this.cancelPaneSwipe();
      const widening = previousWidth > 650 && previousWidth <= 950 && this.layoutWidth > 950;
      const reveal = widening && (pane === 'chat' || pane === 'files') && this.panelCollapsed(pane);
      if (reveal) this.setPanelCollapsed(pane,false);
      if (pane === 'tasks' && this.mediumLayout()) this.selectPane(pane);
      else if (previousWidth > 950 && this.mediumLayout()) {
        if (this.panelCollapsed('chat')) this.selectPane('files');
        else if (pane !== 'chat' && (this.taskId || this.sessions?.newDraft)) this.selectPane('chat');
      }
      this.applyLayout();
      this.syncFileSubscription();
      if (reveal || pane !== this.dataset.pane) this.queuePersist();
    };
    applyTaskSidebarWidth(requested) {
      const width = this.querySelector('.workspace-layout').clientWidth || window.innerWidth;
      const medium = this.mediumLayout(), min = medium ? 180 : 140;
      const max = Math.max(min,Math.min(400,width-(medium ? 321 : 600)));
      const saved = requested ?? (medium ? this.taskSidebarWidth : this.layout.sidebar);
      const preferred = Number.isFinite(saved) ? saved : medium ? Math.max(220,Math.min(280,width*.3)) : width*.16;
      const size = Math.round(Math.max(min,Math.min(preferred,max)));
      const sidebarStyle = this.panelSizing?.sidebar;
      if (sidebarStyle) sidebarStyle.setProperty('--task-sidebar-width',size+'px');
      else {
        this.taskSidebar.style.setProperty('--task-sidebar-width',size+'px');
        this.taskSplitter.style.setProperty('--task-sidebar-width',size+'px');
      }
      this.taskSplitter.setAttribute('aria-valuemin',String(min));
      this.taskSplitter.setAttribute('aria-valuemax',String(max));
      this.taskSplitter.setAttribute('aria-valuenow',String(size));
      return size;
    }
    setTaskPreview(open) {
      clearTimeout(this.taskPreviewTimer);
      const state = this.dataset.taskSidebar;
      if ((open && !this.canPreviewTaskSidebar()) || open === (state === 'preview')) return;
      if (open) this.cancelPaneSwipe();
      this.dataset.taskSidebar = open ? 'preview' : 'closed';
      if (!open) {
        if (this.taskSplitter.classList.contains('is-dragging')) this.endDrag?.();
        if (this.taskSidebar.contains(document.activeElement) || this.taskSplitter === document.activeElement) {
          this.taskToggle.focus({preventScroll:true});
        }
      }
      this.updateTaskSidebarButton();
    }
    deferTaskPreviewClose() {
      if (this.dataset.taskSidebar !== 'preview' || this.taskSplitter.classList.contains('is-dragging')) return;
      clearTimeout(this.taskPreviewTimer);
      this.taskPreviewTimer = setTimeout(() => {
        const hovered = this.scrollbars.hovered, focused = document.activeElement;
        if (!this.taskSidebar.contains(focused) && !this.taskSidebar.contains(this.annotations?.referenceTrigger ?? null)
          && focused !== this.taskSplitter && !hovered.has(this.taskSidebar)
          && !hovered.has(this.taskSplitter) && !hovered.has(this.taskToggle)) this.setTaskPreview(false);
      },150);
    }
    dismissPanelPreview = event => {
      if (event.defaultPrevented || event.isComposing || event.key !== 'Escape') return;
      const files = this.filesPanel;
      if (files?.hasAttribute('data-explorer-preview')) {
        event.preventDefault();
        if (files.explorerPane.contains(document.activeElement)) files.explorerToggle.focus({preventScroll:true});
        files.closeExplorerPreview();
      } else if (this.dataset.taskSidebar === 'preview') {
        event.preventDefault(); this.setTaskPreview(false);
      }
    };
    setTaskSidebarPinned(pinned) {
      this.taskSidebarPinned = pinned;
      put(taskSidebarKey,pinned);
    }
    toggleTaskSidebar() {
      if (!this.mediumLayout()) { this.togglePanel('sidebar'); return; }
      clearTimeout(this.taskPreviewTimer);
      this.changeLayout(() => this.setTaskSidebarPinned(!this.taskSidebarPinned));
    }
    updateTaskSidebarButton() {
      const medium = this.mediumLayout();
      const overlay = this.canPreviewTaskSidebar(), preview = overlay && this.dataset.taskSidebar === 'preview';
      const pinned = medium ? this.taskSidebarPinned : !this.layout.sidebarCollapsed;
      this.toggleAttribute('data-task-overlay',overlay);
      const state = preview ? 'preview' : medium && this.taskSidebarPinned ? 'pinned' : 'closed';
      if (this.dataset.taskSidebar !== state) this.dataset.taskSidebar = state;
      const taskLabel = medium ? (pinned ? '收起任务侧栏' : '固定任务侧栏')
        : pinned ? '折叠任务侧栏' : preview ? '固定任务侧栏' : '展开任务侧栏';
      this.taskToggle.dataset.tooltip = taskLabel; this.taskToggle.setAttribute('aria-label',taskLabel);
      this.taskToggle.setAttribute('aria-expanded',String(pinned || preview));
      this.taskToggle.setAttribute('aria-pressed',String(pinned));
    }
    route() {
      const files = this.filesPanel, tab = files.tabs.get(files.activeKey);
      return {task:files.taskId,pane:this.dataset.pane,listMode:files.listMode,view:files.dataset.view,tab:tab?{id:tab.key,path:tab.path,kind:tab.kind,original:tab.original,mode:tab.mode,patch:tab.patch,commit:tab.commit,hash:tab.hash,source:tab.source,sourceView:tab.sourceView,before:tab.before,automaticLaunch:tab.automaticLaunch}:null};
    }
    separator(panel, label) {
      const node = element('div',undefined,'workspace-separator'); node.dataset.panel = panel; node.tabIndex = 0;
      node.setAttribute('role','separator'); node.setAttribute('aria-orientation','vertical'); node.setAttribute('aria-label',label);
      node.dataset.tooltipShortcut = '← / →'; node.setAttribute('aria-keyshortcuts','ArrowLeft ArrowRight');
      const taskResizeMode = () => panel === 'sidebar' && (this.mediumLayout() ? 'medium' : this.canPreviewTaskSidebar() ? 'wide' : undefined);
      const width = () => (panel === 'explorer' ? this.filesPanel.querySelector('.file-explorer')
        : this.querySelector(panel === 'sidebar'?'workspace-task-list':'workspace-chat')).getBoundingClientRect().width;
      const change = delta => {
        this.layout[panel] = width() + (panel === 'explorer'?-delta:delta); this.applyLayout(); this.queuePersist();
      };
      const resizeTaskSidebar = (size,mode) => {
        const resized = this.applyTaskSidebarWidth(size);
        if (mode === 'medium') this.taskSidebarWidth = resized;
        else this.layout.sidebar = resized;
      };
      const storeTaskWidth = mode => {
        if (mode === 'medium') put(taskSidebarWidthKey,this.taskSidebarWidth);
        else this.persistHistory();
      };
      node.onkeydown = event => {
        if (!['ArrowLeft','ArrowRight'].includes(event.key)) return;
        event.preventDefault();
        const delta = event.key === 'ArrowRight' ? 16 : -16;
        const mode = taskResizeMode();
        if (mode) {
          resizeTaskSidebar(width()+delta,mode);
          storeTaskWidth(mode);
        } else change(delta);
      };
      node.onpointerdown = event => {
        if (event.button !== 0) return;
        event.preventDefault(); this.endDrag?.(); node.setPointerCapture(event.pointerId);
        const timing = measureResize(panel,event.timeStamp);
        const resizeTasks = taskResizeMode(), startWidth = width(), startX = event.clientX, pointerId = event.pointerId;
        const resizeChat = panel === 'chat', minWidth = Number(node.getAttribute('aria-valuemin')), maxWidth = Number(node.getAttribute('aria-valuemax'));
        const shield = resizeChat ? element('div',undefined,'workspace-resize-shield') : undefined;
        const fileWidth = resizeChat ? this.filesPanel.clientWidth : 0;
        const layoutWidth = resizeChat ? this.querySelector('.workspace-layout').clientWidth || window.innerWidth : undefined;
        const sessions = resizeChat && this.sessions?.task && !this.sessions.newDraft ? this.sessions : undefined;
        const chatBody = sessions?.body;
        let position = sessions?.position();
        if (resizeTasks) clearTimeout(this.taskPreviewTimer);
        let frame, pendingX, pendingTime, chatWidth = startWidth;
        if (shield) { shield.setAttribute('aria-hidden','true'); this.append(shield); }
        else this.classList.add('is-resizing');
        this.setAttribute('data-panel-resizing','');
        node.classList.add('is-dragging');
        const resize = () => {
          const delta = pendingX-startX; pendingX = undefined;
          if (resizeChat) {
            const nextWidth = Math.max(minWidth,Math.min(startWidth+delta,maxWidth));
            if (nextWidth === chatWidth || this.panelCollapsed('chat') || this.panelCollapsed('files')) return;
            chatWidth = this.layout.chat = nextWidth;
            if (position && sessions.body === chatBody) sessions.pendingPosition ||= position;
            position = undefined;
            this.applyLayout({sizingOnly:true,layoutWidth,fileWidth:fileWidth > 0 ? fileWidth+startWidth-chatWidth : undefined});
          } else if (resizeTasks) resizeTaskSidebar(startWidth+delta,resizeTasks);
          else {
            this.layout[panel] = startWidth+(panel === 'explorer'?-delta:delta);
            this.applyLayout({sizingOnly:true});
          }
        };
        const move = next => {
          if (next.pointerId !== pointerId) return;
          if (resizeTasks !== taskResizeMode()) { end(next); return; }
          pendingX = next.clientX;
          if (frame !== undefined) return;
          pendingTime = next.timeStamp;
          frame = window.requestAnimationFrame(() => {
            frame = undefined;
            if (resizeTasks !== taskResizeMode()) return end();
            timing?.frame(pendingTime);
            resize();
            timing?.applied();
          });
        };
        const cancelResize = () => end();
        // A coalesced release can dispatch lost capture just before pointerup.
        const lostCapture = next => end(next,resizeChat && next.buttons === 0);
        const end = (next,released = next?.type === 'pointerup') => {
          if (next && next.pointerId !== pointerId) return;
          if (frame !== undefined) window.cancelAnimationFrame(frame);
          if (released && resizeChat && Number.isFinite(next.clientX)) pendingX = next.clientX;
          if (released && pendingX !== undefined && resizeTasks === taskResizeMode()) resize();
          if (shield) shield.remove();
          else this.classList.remove('is-resizing');
          this.removeAttribute('data-panel-resizing');
          node.classList.remove('is-dragging');
          window.removeEventListener('pointermove',move); window.removeEventListener('pointerup',end); window.removeEventListener('pointercancel',end);
          node.removeEventListener('lostpointercapture',lostCapture);
          if (resizeChat) window.removeEventListener('resize',cancelResize);
          if (node.hasPointerCapture?.(pointerId)) node.releasePointerCapture(pointerId);
          this.endDrag = undefined;
          timing?.end(released,next?.timeStamp);
          if (!this.isConnected) return;
          this.filesPanel?.queueSourceWindow();
          if (resizeTasks) { storeTaskWidth(resizeTasks); this.deferTaskPreviewClose(); }
          else this.persistHistory();
          // These overlays write inline styles. Refresh their geometry once after the columns settle.
          window.requestAnimationFrame(() => {
            if (!this.isConnected || this.endDrag) return;
            this.filesPanel?.positionPreviewCaret();
            this.filesPanel?.previewMatches.queue();
            this.scrollbars.queue();
          });
        };
        this.endDrag = end; window.addEventListener('pointermove',move); window.addEventListener('pointerup',end); window.addEventListener('pointercancel',end);
        node.addEventListener('lostpointercapture',lostCapture);
        if (resizeChat) window.addEventListener('resize',cancelResize);
      };
      return node;
    }
    togglePanel(panel) {
      this.changeLayout(() => {
        const collapsed = !this.panelCollapsed(panel);
        this.setPanelCollapsed(panel,collapsed);
        if (panel === 'chat' && collapsed) {
          if (this.panelCollapsed('files')) this.setPanelCollapsed('files',false);
          this.selectPane('files');
        } else if (panel === 'files' && collapsed && this.panelCollapsed('chat')) {
          this.setPanelCollapsed('chat',false);
          this.selectPane('chat');
        }
      });
    }
    changeLayout(change) {
      this.cancelPaneSwipe();
      const files = this.filesPanel, scrollers = this.paneScrollers();
      const previewAnchor = files.previewReadingAnchor();
      files.saveScroll();
      for (const node of scrollers) if (node.clientHeight > 0) this.paneScrollPositions.set(node,{top:Math.max(0,node.scrollTop || 0),left:Math.max(0,node.scrollLeft || 0)});
      change(); this.applyLayout(); files.restoreScroll(previewAnchor);
      for (const node of scrollers) {
        const position = this.paneScrollPositions.get(node);
        if (position && node.clientHeight > 0) { node.scrollTop = position.top; if (node === files.tabBar) files.scrollTabs(position.left); else node.scrollLeft = position.left; }
      }
      this.persistHistory();
    }
    createPanelSizing(layout) {
      if (!document.adoptedStyleSheets || typeof window.CSSStyleSheet?.prototype?.replaceSync !== 'function') return;
      const key = instanceId(), selector = '.workspace-layout[data-panel-sizing="'+key+'"]';
      const sheet = new window.CSSStyleSheet();
      sheet.replaceSync([
        selector+'{}',
        selector+' > workspace-files > .file-layout > .file-explorer {}',
        selector+' > :is(workspace-task-list,.workspace-separator[data-panel=sidebar]) {}',
      ].join('\n'));
      layout.dataset.panelSizing = key;
      document.adoptedStyleSheets = [...document.adoptedStyleSheets,sheet];
      return {sheet,grid:sheet.cssRules[0].style,explorer:sheet.cssRules[1].style,sidebar:sheet.cssRules[2].style};
    }
    applyLayout({sizingOnly = false, layoutWidth, fileWidth} = {}) {
      const files = this.filesPanel; if (!files) return;
      const grid = this.querySelector('.workspace-layout');
      if (!sizingOnly) files.rememberTabsScroll();
      const clamp = (value,min,max) => Math.max(min,Math.min(value,max));
      const width = layoutWidth ?? (grid.clientWidth || window.innerWidth);
      const sidebar = this.layout.sidebarCollapsed ? 0 : clamp(this.layout.sidebar ?? width*.16,140,Math.min(400,Math.max(140,width-600)));
      const chat = clamp(this.layout.chat ?? (width-sidebar)*.4,200,Math.max(200,width-sidebar-402));
      if (this.layout.filesCollapsed && this.layout.chatCollapsed) this.layout.chatCollapsed = false;
      const filesCollapsed = this.panelCollapsed('files'), chatCollapsed = this.panelCollapsed('chat') && !filesCollapsed;
      const wide = window.innerWidth > 950;
      const taskTracks = this.layout.sidebarCollapsed ? '0 0' : `${sidebar}px 1px`;
      const contentTracks = filesCollapsed ? 'minmax(0,1fr) 0 0' : chatCollapsed ? '0 0 minmax(0,1fr)' : `${chat}px 1px minmax(0,1fr)`;
      const tracks = wide ? `${taskTracks} ${contentTracks}` : '';
      // Changing an inline style can invalidate page-wide [style] rules added by browser extensions.
      if (this.panelSizing) this.panelSizing.grid.setProperty('grid-template-columns',tracks,'important');
      else grid.style.gridTemplateColumns = tracks;
      if (!sizingOnly) {
        this.dataset.sidebarCollapsed = String(Boolean(this.layout.sidebarCollapsed)); this.dataset.filesCollapsed = String(filesCollapsed); files.dataset.explorerCollapsed = String(Boolean(this.layout.explorerCollapsed));
        this.dataset.chatCollapsed = String(chatCollapsed);
        files.updateFileExpansion(chatCollapsed);
      }
      const available = (fileWidth ?? files.clientWidth) || Math.max(400,width-sidebar-(chatCollapsed ? 0 : chat)-2), explorer = clamp(this.layout.explorer ?? available*.32,120,Math.max(120,Math.min(600,available-161)));
      const splitFiles = wide || window.innerWidth > 650 && window.innerHeight > 500;
      const explorerWidth = splitFiles ? explorer+'px' : '';
      if (this.panelSizing) this.panelSizing.explorer.setProperty('width',explorerWidth,'important');
      else files.explorerPane.style.width = explorerWidth;
      for (const [panel,splitter,size,min,max] of [['sidebar',this.taskSplitter,sidebar,140,400],['chat',this.chatSplitter,chat,200,Math.max(200,width-sidebar-402)],['explorer',files.explorerSplitter,explorer,120,Math.max(120,available-161)]]) {
        splitter.setAttribute('aria-valuenow',String(Math.round(size))); splitter.setAttribute('aria-valuemin',String(min)); splitter.setAttribute('aria-valuemax',String(Math.round(max)));
        if (this.layout[panel] !== undefined && (panel === 'explorer'?window.innerWidth>650:window.innerWidth>950) && !this.layout[panel+'Collapsed']) this.layout[panel] = size;
      }
      if (sizingOnly) return;
      const fileToggle = this.querySelector('.toggle-files');
      fileToggle.dataset.tooltip = (filesCollapsed?'展开':'折叠')+'文件工作区';
      fileToggle.setAttribute('aria-label',fileToggle.dataset.tooltip);
      fileToggle.setAttribute('aria-pressed',String(!filesCollapsed));
      const taskOverlay = this.canPreviewTaskSidebar();
      if (this.mediumLayout() || taskOverlay) this.applyTaskSidebarWidth();
      if (!taskOverlay) this.setTaskPreview(false);
      this.updateTaskSidebarButton();
      if (!this.restoring) this.ensureFileLaunchTab();
      files.syncFrames();
      files.resizeTabs();
    }
    rememberPosition() {
      const files = this.filesPanel; files.saveScroll();
      const position = {listScrollTop:files.listScrollTop,treeDirectory:files.explorerDirectory || undefined,chat:this.taskId ? this.sessions?.position() : undefined};
      this.positions.set(this.historyIndex,position); return position;
    }
    historyState(push = false) {
      const route = this.route(), position = this.rememberPosition(), files = this.filesPanel;
      files.rememberVisit(route.tab,push);
      if (appBase && window.innerWidth <= 950 && !document.hidden) put(lastPaneKey,route.pane);
      return {workspace:historyScope,index:this.historyIndex,visitIndex:files.visitIndex,route,position,url:this.stateUrl()};
    }
    persistTrees() {
      const files = this.filesPanel;
      for (const [mode,view] of files.navigationViews) {
        if (!view.ready && !view.expanded.size) continue;
        const pages = new Map(view.pages);
        for (const [entry,count] of view.restorePages) pages.set(entry,Math.max(count,pages.get(entry) || 0));
        this.treeStates[mode] = {searchOptions:files.projectSearch.options,expanded:[...view.expanded].sort(),pages:[...pages].filter(([,count]) => count > 1),scrollTop:view.scrollTop || 0,query:view.query || '',filterScrollTop:view.filterScrollTop || 0,filterCollapsed:[...(view.filterCollapsed || [])]};
      }
      if (Object.keys(this.treeStates).length) try { window.localStorage?.setItem(this.treeStorageKey,JSON.stringify({v:1,trees:this.treeStates})); } catch {}
    }
    stateUrl() {
      const files = this.filesPanel, route = this.route(), href = window.location.href;
      // A task URL without a signed file panel must wait for the authorized task response.
      if (!route.task && appBase && this.taskFromUrl(href)) return href;
      const landing = appBase && !route.task && !route.tab && route.listMode === 'files' && route.view === 'list';
      const home = landing && route.pane === 'chat';
      const url = new URL(this.taskId || home ? historyScope : this.guestUrl), extra = {v:1}; files.saveScroll();
      if (route.task) {
        url.searchParams.set('task',route.task);
        const chat = this.taskId ? this.sessions?.position() : this.chatPositionFromUrl(href);
        if (chat && !chat.bottom) url.searchParams.set('chat',JSON.stringify(chat));
      }
      // A background tab still sets entry, even if session renewal clears the task's history state.
      const savePane = route.task ? window.innerWidth <= 950 : route.pane !== (landing ? 'chat' : 'files');
      if (savePane) url.searchParams.set('pane',route.pane);
      if (route.listMode !== 'files') url.searchParams.set('list',route.listMode);
      if (route.tab) {
        url.searchParams.set('entry',route.tab.path);
        url.searchParams.set('tab',route.tab.id);
        if (route.tab.kind !== 'file') url.searchParams.set('kind',route.tab.kind);
        if (route.tab.mode !== 'all') url.searchParams.set('mode',route.tab.mode);
        if (route.tab.patch) url.searchParams.set('patch',route.tab.patch);
        if (route.tab.commit) url.searchParams.set('commit',route.tab.commit);
        if (route.tab.original) url.searchParams.set('original',route.tab.original);
        if (route.tab.source) url.searchParams.set('sourceDir',route.tab.source);
        if (route.tab.sourceView !== undefined) url.searchParams.set('source',route.tab.sourceView?'1':'0');
        if (route.view !== 'content') url.searchParams.set('view',route.view);
      } else if (route.view !== 'list') url.searchParams.set('view',route.view);
      const tabs = [...files.tabs.values()].map(tab => {
        const value = {id:tab.key,path:tab.path};
        if (files.pinnedTabs.has(tab.key)) value.pinned = true;
        if (tab.automaticLaunch) value.automaticLaunch = true;
        if (tab.kind !== 'file') value.kind = tab.kind;
        if (fileKind(tab.kind) && !!tab.rangePreview !== defaultRangePreview(tab,route.listMode)) value.rangePreview = !!tab.rangePreview;
        if (tab.mode !== 'all') value.mode = tab.mode;
        if (tab.patch) value.patch = tab.patch;
        if (tab.commit) value.commit = tab.commit;
        if (tab.original) value.original = tab.original;
        if (tab.source) value.source = tab.source;
        if (tab.sourceView !== undefined) value.sourceView = tab.sourceView;
        if (tab.scrollTop > 0) value.scrollTop = tab.scrollTop;
        if (tab.scrollLeft > 0) value.scrollLeft = tab.scrollLeft;
        if (tab.hash) value.hash = tab.hash;
        if (tab.requestedHash) value.requestedHash = tab.requestedHash;
        return value;
      });
      if (tabs.length !== (route.tab?1:0) || tabs.some(tab => tab.pinned || tab.automaticLaunch || tab.scrollTop || tab.scrollLeft || tab.hash || tab.requestedHash || tab.rangePreview !== undefined)) extra.tabs = tabs;
      if (files.recentTabs.length > 1) extra.recentTabs = files.recentTabs;
      const trees = {};
      if (files.explorerDirectory) extra.treeDirectory = files.explorerDirectory;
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
      return workspaceClient.pageUrl(url).href;
    }
    queuePersist = event => {
      if (this.restoring || this.navigating || this.taskHistoryPending || this.paneSwipe?.restoreFiles
        || event?.type === 'scroll' && event.target === this.sessions?.attachments) return;
      clearTimeout(this.persistTimer); this.persistTimer = setTimeout(() => { if (this.isConnected) this.persistHistory(); },200);
    };
    persistHistory = event => {
      if (this.historyTraversal || this.taskHistoryPending || this.paneSwipe?.restoreFiles) return;
      if (event && window.history.state?.workspace !== historyScope) return;
      clearTimeout(this.persistTimer); const state = this.historyState(), url = state.url;
      this.persistTrees();
      if (this.taskId && !this.sessions?.task?.ephemeral)
        put('agentbot-workspace-task:'+this.taskId,{root:this.filesPanel.projectRoot,href:url,chat:state.position.chat});
      const current = window.history.state;
      // Save the local trail for reload without copying the whole trail into every history entry.
      if (event?.type === 'pagehide' || event?.type === 'beforeunload') state.visits = this.filesPanel.visits;
      if (state.visits || current?.workspace !== historyScope || current.url !== url || current.index !== this.historyIndex
        || current.visitIndex !== state.visitIndex || current.route?.task !== state.route.task || current.route?.pane !== state.route.pane) {
        window.history.replaceState(state,'',url);
      }
      this.syncedUrl = url; this.filesPanel.updateNavigation();
    };
    navigate(action, replace = false) {
      this.cancelPaneSwipe();
      if (this.navigating || this.restoring) { action(); return; }
      this.finishHistoryTraversal();
      const before = JSON.stringify(this.route()); this.persistHistory();
      this.navigating = true; try { action(); } finally { this.navigating = false; }
      const changed = before !== JSON.stringify(this.route());
      if (changed && !replace) {
        this.historyIndex++;
        const state = this.historyState(true), url = state.url; window.history.pushState(state,'',url); this.syncedUrl = url;
        this.filesPanel.updateNavigation();
      }
      else this.persistHistory();
    }
    finishHistoryTraversal() { clearTimeout(this.historyTimer); this.historyTraversal = undefined; }
    stepHistory(direction) {
      clearTimeout(this.historyTimer); const index = window.history.state?.index, traversal = this.historyTraversal = {direction};
      // Only native Back/Forward skips closed tabs in the browser's own history.
      this.historyTimer = setTimeout(() => {
        if (this.historyTraversal !== traversal) return;
        if (window.history.state?.workspace === historyScope && window.history.state.index === index) this.stepHistory(-direction);
        else this.finishHistoryTraversal();
      },250);
      window.history.go(direction);
    }
    restoreUrl(merge, position, href, pane) {
      this.restoring = true;
      try {
        const files = this.filesPanel;
        const resolveId = (kind,path,source,commit) => {
          const view = documentKey(kind,path,source,commit);
          if (files.views.get(files.activeKey)?.has(view)) return files.activeKey;
          for (const [key,views] of files.views) if (files.tabs.has(key) && views.has(view)) return key;
        };
        let saved;
        try { saved = readUrlState(href,merge?resolveId:undefined); }
        catch (error) {
          const notice = element('div','无法还原链接中的页面状态：'+error.message,'workspace-notice');
          notice.setAttribute('role','status'); addNoticeClose(notice); this.querySelector('.workspace-layout').before(notice);
          saved = {route:{pane:'files',listMode:'files',view:'list',tab:null},tabs:[],trees:{},scroll:{}};
        }
        if (pane) saved.route.pane = pane;
        saved.route.task = files.taskId;
        if (!files.fileApi) {
          const allowed = tab => appBase && (['new','web'].includes(tab.kind)
            || tab.patch && files.taskId
            || tab.source && (files.taskId || isLocalDirectory(tab.source)));
          const tab = saved.route.tab;
          saved = {...saved,route:{...saved.route,listMode:files.treeApi?saved.route.listMode:'files',...(tab && allowed(tab)?{}:{view:'list',tab:null})},tabs:saved.tabs.filter(allowed)};
        } else if (!files.taskId && saved.tabs.some(tab => tab.source)) {
          saved.tabs = saved.tabs.filter(tab => !tab.source || isLocalDirectory(tab.source));
          if (saved.route.tab?.source && !isLocalDirectory(saved.route.tab.source)) { saved.route.tab = null; saved.route.view = 'list'; }
        }
        const activeKey = saved.route.tab?.id;
        if (merge && saved.route.tab && !files.tabs.has(activeKey)) return false;
        if (merge) {
          const tab = saved.tabs.find(tab => tab.id === activeKey);
          if (tab) files.mergeTab(tab);
        } else {
          this.layout = {...(appBase ? this.globalLayout() : {}),...saved.layout};
          if (this.sessions?.homePaneOnLogin) this.layout.filesCollapsed = true;
          if (files.taskId && this.layout.filesCollapsed === undefined) {
            const previous = stored('agentbot-workspace-task:'+files.taskId);
            let wasOpen = false;
            if (typeof previous?.href === 'string' && previous.root === files.projectRoot) {
              try {
                const {layout} = readUrlState(previous.href);
                wasOpen = layout.filesCollapsed === false || layout.chatCollapsed === true;
              } catch { /* Ignore an invalid saved task URL. */ }
            }
            this.layout.filesCollapsed = saved.route.pane !== 'files' && !saved.layout.chatCollapsed && !wasOpen;
          }
          this.applyLayout();
          files.tabs = new Map(saved.tabs.map(tab => [tab.id,Object.assign(files.tabView(tab.id,tab.path,tab.kind,tab.original,tab.source,tab.patch,tab.commit),tab)])); files.recentTabs = (saved.recentTabs || []).filter(key => files.tabs.has(key));
          files.pinnedTabs = new Set(saved.tabs.filter(tab => tab.pinned).map(tab => tab.id));
          const trees = {};
          for (const mode of ['files','changes']) {
            const value = this.treeStates[mode] || {};
            const query = saved.treeDirectory === (files.explorerDirectory || undefined) && saved.trees[mode] ? saved.trees[mode].query : value.query || '';
            trees[mode] = {...value,query,...(query !== (value.query || '') ?
              {filterCollapsed:[],filterScrollTop:0,searchOptions:{...value.searchOptions,browsing:false}} : {})};
          }
          files.restoreTrees(trees,saved.route.listMode); files.listScrollTop = files.navigationView(files.listMode).listScrollTop;
        }
        if (merge) for (const node of this.paneScrollers()) if (node.clientHeight > 0) this.paneScrollPositions.set(node,{top:Math.max(0,node.scrollTop || 0),left:Math.max(0,node.scrollLeft || 0)});
        this.selectPane(saved.route.pane);
        const tree = files.navigationView(saved.route.listMode);
        const listScrollTop = !merge && position?.treeDirectory === (files.explorerDirectory || undefined) ? position?.listScrollTop : undefined;
        files.restoreView(saved.route,listScrollTop ?? tree.listScrollTop);
        this.ensureFileLaunchTab(saved.openList);
        const state = window.history.state;
        if (state?.workspace === historyScope && state.route?.task === files.taskId && Number.isInteger(state.visitIndex)) {
          const tab = this.route().tab;
          if (!files.visits.length && tab && state.visits?.[state.visitIndex]?.tab?.id === tab.id
            && Array.isArray(state.visits) && state.visits.every(entry => entry?.tab?.id)) files.visits = state.visits.slice();
          if (tab && files.sameVisit(state.visitIndex,tab)) files.visitIndex = state.visitIndex;
        }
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
      this.cancelPaneSwipe();
      if (event.state?.workspace !== historyScope) { this.finishHistoryTraversal(); return; }
      const direction = this.historyTraversal?.direction || Math.sign(event.state.index-this.historyIndex) || -1;
      if (event.state.boundary) { this.stepHistory(direction); return; }
      if (event.state.index === this.historyIndex && window.location.href === this.syncedUrl) { this.finishHistoryTraversal(); this.filesPanel.revealActiveTab(); this.persistHistory(); return; }
      const sameIndex = event.state.index === this.historyIndex; this.rememberPosition();
      clearTimeout(this.persistTimer); this.taskHistoryPending = false;
      const targetTask = appBase ? this.taskFromUrl(window.location.href) : undefined;
      const panelTask = this.filesPanel.taskId, pane = panelTask ? event.state.route?.pane : undefined;
      // A phone's list entry predates the selection. Reveal it without reopening its old task or file tabs.
      if (appBase && this.sessions?.csrf && !this.sessions.newDraft && direction < 0 && narrowFileLayout()
        && this.dataset.pane === 'chat' && pane === 'tasks' && targetTask !== panelTask) {
        if (this.sessions.selecting && this.sessions.target !== panelTask) this.sessions.cancelSelection();
        this.selectPane('tasks');
        this.historyIndex = event.state.index; this.finishHistoryTraversal(); this.persistHistory();
        return;
      }
      if (appBase && this.sessions?.selecting && this.sessions.target !== targetTask) this.sessions.cancelSelection();
      const position = sameIndex ? undefined : this.positions.get(event.state.index) || event.state.position;
      if (appBase && targetTask !== panelTask && this.sessions?.csrf) {
        const href = window.location.href, index = event.state.index;
        if (targetTask) { this.taskHistoryPending = true; void this.sessions.choose(targetTask,{history:true,href,index,position,pane:event.state.route?.pane}); }
        else { this.sessions.clearTask(); this.releaseSessionPanels(href); this.historyIndex = index; this.finishHistoryTraversal(); this.persistHistory(); }
        return;
      }
      if (this.restoreUrl(true,position,undefined,pane)) {
        if (this.taskId && targetTask === this.taskId) this.sessions?.restoreHistoryPosition(position?.chat || this.chatPositionFromUrl(window.location.href) || {bottom:true});
        this.historyIndex = event.state.index; this.finishHistoryTraversal(); this.persistHistory();
      } else this.stepHistory(direction);
    };
    urlChanged = () => { if (window.location.href !== this.syncedUrl && window.history.state?.workspace === historyScope) this.historyChanged({state:window.history.state}); };
    statusChanged = event => {
      event.target.lastStatus = event.detail;
      if (event.target !== this.filesPanel || appBase) return;
      this.querySelector('.workspace-status').replaceChildren(icon(event.detail.repository?'branch':'lock'),element('span',event.detail.label));
    };
  }
  customElements.define('workspace-task-list',WorkspaceTaskList);
  customElements.define('workspace-chat',WorkspaceChat);
  customElements.define('workspace-files',WorkspaceFiles);
  customElements.define('agentbot-workspace',AgentBotWorkspace);
})();
