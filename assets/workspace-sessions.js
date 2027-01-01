import {platform} from '../web/platform/PlatformServices.js';
import { bindDesktop, displayTarget, desktopActivity, desktopRecent } from "../web/client/ExecutionTargets.js";
import { Bot, createElement, ListChevronsDownUp, ListChevronsUpDown, LockOpen } from "lucide";
import { richHtml } from "../web/rendering/rich-content.js";
import { highlightRecordedPatch } from "../src/rendering/Diff.js";
import { workspaceClient } from "../web/client/WorkspaceClient.js";
import {TaskClient} from '../web/client/TaskClient.js';
import { taskSearchFilters } from "./workspace-search.js";
import { connectionError } from '../web/protocol/ProtocolError.js';
import { workspaceLoginUrl } from '../web/client/WorkspaceLogin.js';
import { reconnectDelay, retryAfterMs } from '../src/protocol/RetryPolicy.js';
import { ATTACHMENT_LIMIT_MESSAGE, MAX_ATTACHMENT_BYTES, WORKSPACE_UPLOAD_TIMEOUT_MS } from '../src/protocol/WorkspaceAttachments.js';
import { narrowWorkspaceLayout, workspaceHighlightedLines, workspacePatchHunkHeader, workspacePngHeaderBytes, workspacePngDisplaySize, workspacePromptAnnotationInstruction, workspacePromptQuoteTextLength, workspacePromptQuoteTextLimit, workspaceApplyTailEdit } from "../web/shared/primitives.js";
import { WorkspaceImagePreview } from "./workspace-image-preview.js";
import { FilePreview } from "./file-preview.js";
import { FileUpload } from "./workspace-file-upload.js";
import { TurnNavigation } from "./workspace-turn-navigation.js";
import { DraftSuggestions } from "./workspace-suggestions.js";
import { ComposerCommands, promptSkills, validSkill, hasInlineSkill, inlineSkillText } from "./workspace-composer.js";
import { measureSwitch } from "./workspace-performance.js";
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
  const temporaryTask = id => id?.startsWith('sess_tmp_');
  const projectName = root => root.split(/[\\/]/u).filter(Boolean).at(-1) || root;
  const projectKey = root => /^(?:[a-z]:[\\/]|\\\\)/iu.test(root)
    ? root.replaceAll('\\','/').replace(/\/+$/u,'').toLowerCase() : root.replace(/\/+$/u,'') || '/';
  const draftProjectChoices = (projects,draft) => {
    const choices = new Map();
    const include = (root,name) => {
      if (!root || choices.has(projectKey(root))) return;
      const parents = root.replace(/[\\/]+$/u,'').split(/[\\/]/u);
      parents.pop();
      choices.set(projectKey(root),{root,label:name || projectName(root),parents});
    };
    for (const {group} of projects.values()) include(group?.root,group?.name);
    include(draft.directory);
    for (const root of draft.additionalDirectories || []) include(root);
    // Only extend labels that still collide at the current depth.
    let pending = [...choices.values()];
    while (pending.length) {
      const counts = new Map();
      for (const {label} of pending) counts.set(label,(counts.get(label) || 0)+1);
      pending = pending.filter(item => counts.get(item.label) > 1 && item.parents.length);
      for (const item of pending) item.label = item.parents.pop()+'/'+item.label;
    }
    return choices;
  };
  const temporaryHelp = '仅在本次 Agent Bot 运行期间保留对话，服务重启后清除。项目中的文件改动会保留。';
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
  const scheduleStatuses = {draft:'未启用',enabled:'已启用',paused:'已暂停',completed:'已完成',deleted:'已删除'};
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
  const scheduleRule = (type,value) => {
    const nominal = new Date(value+'Z'), minute = nominal.getUTCMinutes(), hour = nominal.getUTCHours(), day = nominal.getUTCDate();
    const rules = {hourly:'* * * *',daily:`${hour} * * *`,weekdays:`${hour} * * 1-5`,weekly:`${hour} * * ${nominal.getUTCDay()}`,
      monthly:`${hour} ${day} * *`,yearly:`${hour} ${day} ${nominal.getUTCMonth()+1} *`};
    return rules[type] && `${minute} ${rules[type]}`;
  };
  const scheduleTimes = [[5,'5 分钟后'],[15,'15 分钟后'],[30,'半小时后'],[60,'1 小时后'],[120,'2 小时后'],[0,'指定时间']];
  const scheduleTitle = value => Array.from(value).slice(0,20).join('');
  const scheduleRemaining = ms => {
    if (ms <= 0) return '已到执行时间';
    if (ms < 60_000) return `还有 ${Math.ceil(ms/1000)} 秒`;
    const minutes = Math.ceil(ms/60_000), hours = Math.floor(minutes/60);
    if (hours >= 24) return `还有 ${Math.floor(hours/24)} 天`+(hours%24 ? ` ${hours%24} 小时` : '');
    if (hours) return `还有 ${hours} 小时`+(minutes%60 ? ` ${minutes%60} 分钟` : '');
    return `还有 ${minutes} 分钟`;
  };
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
  const localDay = date => Date.UTC(date.getFullYear(),date.getMonth(),date.getDate()) / 86400000;
  const welcomeGreeting = now => {
    const hour = now.getHours();
    const greetings = hour < 5 ? ['夜深了，记得歇一歇','这么晚了，慢慢来就好','夜深了，我陪您理理思路']
      : hour < 11 ? ['早上好，新的一天开始啦','早上好，今天想试试什么？','早安，很高兴见到您']
      : hour < 14 ? ['中午好，记得好好吃饭','午安，休息一会儿也好','中午好，今天过得怎么样？']
      : hour < 18 ? ['下午好，我们一起想想办法','下午好，今天有什么新想法？','下午好，很高兴见到您']
      : ['晚上好，今天辛苦了','晚上好，今天过得怎么样？','晚上好，今晚我们慢慢来'];
    return greetings[localDay(now) % greetings.length];
  };
  const createWelcome = () => {
    const welcome = make('section','session-welcome'), group = make('div','session-welcome-content');
    const art = make('div','session-welcome-art'), logo = make('img');
    art.setAttribute('aria-hidden','true');
    logo.alt = ''; logo.draggable = false; logo.decoding = 'async';
    logo.onerror = () => { if (!art.hasAttribute('data-alive')) art.hidden = true; };
    const fallback = () => {
      if (logo.src) return;
      logo.src = document.body.dataset.workspaceLogo;
    };
    art.append(logo,make('i'),make('i'),make('i'));
    const title = make('h3',null,welcomeGreeting(new Date())), note = make('p'), facts = make('ul');
    group.append(art,title,note,facts);
    welcome.append(group);
    return {welcome,title,note,facts,art,fallback};
  };
  const updateWelcome = (app,{title,note,facts},stats) => {
    facts.replaceChildren(); note.replaceChildren(); delete note.dataset.tooltip;
    const fact = (icon,...parts) => {
      const item = make('li'), label = make('span');
      label.append(...parts.map(part => typeof part === 'number'
        ? make('strong',null,headerNumbers.format(part)) : part));
      item.append(app.createIcon(icon),label);
      facts.append(item);
    };
    const now = new Date(), first = new Date(stats?.firstTaskAt);
    title.textContent = welcomeGreeting(now);
    if (!Number.isSafeInteger(stats?.taskCount)) {
      note.textContent = '我是 AgentBot，一个小想法也值得聊聊。';
    } else if (!stats.taskCount) {
      note.textContent = '我是 AgentBot，很高兴认识您。想一起做点什么？';
    } else {
      const days = localDay(now) - localDay(first) + 1;
      if (days > 0) {
        note.append('今天是 AgentBot 陪伴您的',make('strong',null,'第 '+headerNumbers.format(days)+' 天'));
        note.dataset.tooltip = '第一次创建任务 · '+first.toLocaleDateString('zh-CN');
      } else note.textContent = '很高兴今天也能和您一起工作。';
      if (stats.turnCount) {
        const companions = stats.agentCount > 1 ? ['和',stats.agentCount,'位 Agent '] : ['我们'];
        fact('chat',...companions,'聊了',stats.turnCount,'轮');
      }
      if (stats.projectCount) fact('folder','探索了',stats.projectCount,'个项目');
      fact('tasks','即将开启第',stats.taskCount + 1,'个任务');
    }
  };
  const noImages = [];
  const imageTypes = ['image/png','image/jpeg','image/gif','image/webp'];
  const imageTypesByExtension = {png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',gif:'image/gif',webp:'image/webp'};
  const draftClipboardType = 'application/x-agentbot-workspace-draft';
  const draftClipboardText = 'application/x-agentbot-workspace-text';
  const draftClipboardId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u;
  const quoteLimitMessage = '文字附件合计不能超过 20,000 字符。';
  const chatImageSizeLimit = 256;
  const chatAnchorParts = '.session-message-text,.session-prompt-quote,.session-message-images > *,.session-message-files,.markdown-body > *';
  const bindChatDiagrams = root => {
    // Bind after the live patch, which clones new blocks and preserves existing diagrams.
    for (const block of root.querySelectorAll('[data-diagram]')) {
      const toolbar = block.querySelector('.diagram-toolbar');
      if (toolbar.querySelector('[data-diagram-copy]')) continue;
      let reset;
      const copy = button('复制',async () => {
        try {
          await window.agentBotMarkdown.copy(block.querySelector('.diagram-source code').textContent);
          copy.textContent = '已复制';
        } catch { copy.textContent = '复制失败'; }
        clearTimeout(reset);
        reset = setTimeout(() => { copy.textContent = '复制'; },1800);
      });
      copy.dataset.diagramCopy = '';
      copy.dataset.tooltip = '复制源码';
      copy.setAttribute('aria-live','polite');
      toolbar.append(copy);
      window.agentBotDiagrams.refresh(block);
    }
  };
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
  const effortNames = {none:'无',minimal:'极低',low:'低',medium:'中',high:'高',xhigh:'极高',max:'最高',ultra:'超高'};
  const effortLabel = (value,separator = ' - ') => Object.hasOwn(effortNames,value) ? effortNames[value]+separator+value : value;
  const supportedReasoningEffort = (levels,...values) => values.find(value=>levels?.some(item=>item.value === value));
  const modelReasoningEffort = (model,...values) => supportedReasoningEffort(model?.supportedReasoningEfforts,...values,model?.defaultReasoningEffort);
  const cloneReasoningEffort = (model,thinking) => modelReasoningEffort(model,thinking) ?? model?.supportedReasoningEfforts?.[0]?.value;
  const settingsModel = (catalog,model) => catalog?.models?.find(item=>item.id === (model || catalog.model))
    ?? (!model ? catalog?.models?.find(item=>item.isDefault) : undefined);
  const contextOption = (model,context) => model?.contextOptions?.find(option => context ? option.modelBackendVariant === context : option.id === 'standard');
  const contextualModel = (model,context) => {
    const option = contextOption(model,context);
    return model && {...model,supportedReasoningEfforts:option?.supportedReasoningEfforts ?? model.supportedReasoningEfforts,
      defaultReasoningEffort:option?.defaultReasoningEffort ?? model.defaultReasoningEffort};
  };
  const contextSize = tokens => tokens >= 1_000_000 ? tokens / 1_000_000 + 'M' : tokens / 1_000 + 'K';
  const composerModel = (catalog,task) => !task.provider || task.provider === catalog?.provider ? contextualModel(settingsModel(catalog,task.model),task.context) : undefined;
  const taskSettingsEffort = data => data.thinking || supportedReasoningEffort(data.reasoningOptions,settingsModel(data,data.model)?.defaultReasoningEffort);
  const applyTaskSetting = (data,{setting,value,preview}) => {
    if (preview) return preview;
    if (setting === 'provider') return {...data,loading:true};
    const next = {...data,[setting]:value};
    if (setting === 'model' || setting === 'context') {
      const model = settingsModel(next,next.model);
      if (setting === 'model') next.context = contextOption(model)?.modelBackendVariant;
      const selected = contextualModel(model,next.context);
      next.reasoningOptions = selected?.supportedReasoningEfforts ?? [];
      next.thinking = modelReasoningEffort(selected,data.thinking) ?? next.reasoningOptions[0]?.value;
    }
    return next;
  };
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
    const data = /^data:image\/png;base64,/iu.exec(src);
    if (data) {
      try {
        const prefix = atob(src.slice(data[0].length,data[0].length+Math.ceil(workspacePngHeaderBytes/3)*4));
        return workspacePngDisplaySize(new DataView(Uint8Array.from(prefix,char => char.charCodeAt(0)).buffer));
      } catch { return; }
    }
  };
  const annotationLocation = item => [item.line && `第 ${item.line} 行`,item.originalLine && `变更前第 ${item.originalLine} 行`].filter(Boolean).join(' · ');
  const fileLineSource = item => Boolean(item.path && (item.line || item.originalLine));
  const fileLocationTitle = (path,line) => (path.split(/[\\/]/u).filter(Boolean).at(-1) || path)+(line ? ':'+line : '');
  const sourceTitle = item => {
    if (item.files) return fileLocationTitle(item.files[0].path)+' 等 '+item.files.length+' 个文件';
    if (!item.path) return item.title || item.label;
    if (!item.originalLine) return fileLocationTitle(item.path,item.line);
    const original = fileLocationTitle(item.originalPath || item.path,item.originalLine)+'（变更前）';
    return item.line ? fileLocationTitle(item.path,item.line)+' · '+original : original;
  };
  const attachmentPrompt = (text,attachments) => text.trim() || (attachments.some(item => item.annotation)
    ? workspacePromptAnnotationInstruction : attachments.some(item => item.reference) ? '请查看所附引用。' : '');
  const queueCommandText = text => {
    const command = /^\s*\/([a-z]+)(?=\s|$)/iu.exec(text);
    if (command && 'queue'.startsWith(command[1].toLowerCase())) return text.slice(command[0].length).trimStart();
  };
  const queueShortcuts = 'Control+Enter Meta+Enter Alt+Enter';
  const validAnnotationNote = note => typeof note === 'string' && Boolean(note.trim());
  const quoteDetails = source => source.files ? source.files.map(quoteDetails).join('\n') : source.path
    ? [source.path,annotationLocation(source),source.originalPath && '变更前的文件：'+source.originalPath].filter(Boolean).join(' · ')
    : source.sessionId ? '会话 ID '+source.sessionId
      : source.commitId ? [source.repository,source.commitId.slice(0,8),source.author,source.committedAt,source.refs].filter(Boolean).join(' · ')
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
  const attachmentName = item => item.skill ? '$'+item.skill.name : item.file?.name || item.name || sourceTitle(item.annotation || item.reference || {});
  const packDraftAttachment = ({id,file,src,annotation,reference,skill}) => ({id,file,preview:Boolean(src),annotation,reference,skill});
  const unpackDraftAttachments = attachments => (attachments || []).map(({id,file,preview,annotation,reference,skill}) => skill
    ? {id,skill} : annotation || reference ? {id,annotation,reference} : preview ? draftAttachment(file,{id}) : {id,file});
  const draftPreview = text => {
    if (typeof text !== 'string') return '';
    const compact = text.replace(/\s+/gu,' ').trim();
    const prefix = /^.{1,48}/u.exec(compact)?.[0] ?? '';
    return prefix === compact ? compact : prefix.trimEnd()+'…';
  };
  const attachmentDraftPreview = items => draftPreview(items.map(item => attachmentName(item) || '附件').join('、'));
  const stashParams = (task,draft) => draft ? {draft:1,task:draft.sourceTask,ephemeral:draft.ephemeral ? 1 : undefined} : {task};
  const encodeStash = async entry => ({
    action:'save',id:entry.id,text:entry.text,files:attachmentDraftPreview(entry.attachments),
    attachments:await Promise.all(entry.attachments.map(async item => item.file
      ? {name:item.file.name || 'file',type:item.file.type || '',preview:item.preview,data:await readAttachment(item.file)}
      : item.skill ? {skill:item.skill} : {quote:promptQuotes([item])[0],anchor:(item.annotation || item.reference).anchor})),
  });
  const decodeStash = entry => entry.attachments.map(item => {
    if (item.skill) return {id:uuid(),skill:item.skill};
    if (item.quote) {
      const attachment = draftQuote(item.quote);
      if (item.anchor) (attachment.annotation || attachment.reference).anchor = item.anchor;
      return attachment;
    }
    let bytes;
    if (Uint8Array.fromBase64) bytes = Uint8Array.fromBase64(item.data);
    else {
      const data = atob(item.data);
      bytes = new Uint8Array(data.length);
      for (let i = 0; i < data.length; i++) bytes[i] = data.charCodeAt(i);
    }
    return {id:uuid(),preview:item.preview,file:new File([bytes],item.name,{type:item.type})};
  });
  const attachmentBytes = item => item.file?.size ?? 0;
  const isFileAttachment = item => item.file && !item.src && !item.annotation && !item.reference;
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
    // Keep file data first so progress tracking never has to re-encode image payloads.
    const skills = promptSkills(attachments);
    return {...(files.length?{files}:{}),...(images.length?{images}:{}),...(quotes.length?{quotes}:{}),...(skills.length?{skills}:{})};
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
  const taskStatusIcons = {starting:'hourglass',running:'hourglass',tool_running:'hourglass',waiting_for_approval:'lock',
    completed:'check',failed:'warning',cancelled:'stop',unknown:'help',closed:'archive'};
  const taskPulseStart = row => row.querySelector('.session-dot')?.getAnimations?.()[0]?.startTime;
  const restoreTaskPulse = (row,start) => {
    if (start == null) return;
    for (const pulse of row.querySelector('.session-dot').getAnimations({subtree:true})) pulse.startTime = start;
  };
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
  const outputBody = message => message?.querySelector('.markdown-body,.session-message-text');
  class WorkspaceOutputReveal {
    jobs = new Map();
    motion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    get enabled() {
      return Boolean(window.CSS?.highlights && typeof Highlight === 'function' && !this.motion?.matches && !document.hidden);
    }
    update(message,before) {
      const root = outputBody(message), text = root?.textContent ?? '';
      const previous = this.jobs.get(message);
      const offset = previous && text.startsWith(before) ? previous.offset : before.length;
      const suffix = text.slice(offset);
      if (!suffix.trim()) { this.finish(message); return; }
      const offsets = [offset];
      let position = offset;
      for (const symbol of suffix) { position += symbol.length; offsets.push(position); }
      const parts = [], nodes = document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
      position = 0;
      for (let node; (node = nodes.nextNode());) {
        const end = position+node.length;
        if (end > offset) parts.push({node,start:position,end});
        position = end;
      }
      this.jobs.set(message,{root,parts,offsets,offset,start:performance.now(),step:Math.min(10,460/(offsets.length-1))});
      this.frame ??= window.requestAnimationFrame(this.paint);
    }
    range({root,parts},start,end) {
      if (start >= end) return;
      const partAt = offset => {
        let low = 0, high = parts.length-1;
        while (low < high) {
          const middle = (low+high) >>> 1;
          if (parts[middle].end < offset) low = middle+1;
          else high = middle;
        }
        return parts[low];
      };
      const first = partAt(start), last = partAt(end);
      if (!first || !last || !root.contains(first.node) || !root.contains(last.node)
        || start-first.start > first.node.length || end-last.start > last.node.length) return;
      const range = document.createRange();
      range.setStart(first.node,start-first.start); range.setEnd(last.node,end-last.start);
      return range;
    }
    paint = time => {
      this.frame = undefined;
      if (!this.enabled) { this.clear(); return; }
      const hidden = new Highlight(), fading = new Highlight();
      for (const [message,job] of this.jobs) {
        const {offsets,start,step} = job, last = offsets.length-1;
        const offsetAt = time => offsets[Math.max(0,Math.min(last,Math.floor((time-start)/step)+1))];
        const solid = offsetAt(time-65);
        if (!message.isConnected || solid === offsets[last]) { this.jobs.delete(message); continue; }
        job.offset = offsetAt(time);
        const tail = this.range(job,job.offset,offsets[last]), edge = this.range(job,solid,job.offset);
        if (tail) hidden.add(tail);
        if (edge) fading.add(edge);
      }
      for (const [name,ranges] of [['workspace-output-hidden',hidden],['workspace-output-fading',fading]]) {
        if (ranges.size) CSS.highlights.set(name,ranges); else CSS.highlights.delete(name);
      }
      if (this.jobs.size) this.frame = window.requestAnimationFrame(this.paint);
    };
    finish(message) { if (this.jobs.delete(message) && !this.jobs.size) this.clear(); }
    clear() {
      if (this.frame !== undefined) window.cancelAnimationFrame(this.frame);
      this.frame = undefined; this.jobs.clear();
      window.CSS?.highlights?.delete('workspace-output-hidden');
      window.CSS?.highlights?.delete('workspace-output-fading');
    }
  }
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
      this.app = app; this.base = base; this.tasksApi = new TaskClient(workspaceClient,base);
      // Keep the pre-rename storage namespace, including IndexedDB attachments in open tabs.
      this.storageBase = base.replace(/\/workspace$/u,'/workspace-app');
      this.suggestions = new DraftSuggestions(this);
      this.completions = new ComposerCommands(this);
      this.seenReplies = new Map();
      this.pendingReplyReads = new Map();
      this.left = app.querySelector('workspace-task-list'); this.chat = app.querySelector('workspace-chat');
      this.page = uuid(); this.generation = this.connectionEpoch = 0;
      const groups = read('agentbot-workspace-groups',[]);
      this.openGroups = new Set(Array.isArray(groups) ? groups.filter(item => typeof item === 'string') : []); this.projects = new Map();
      this.recentTasksOpenKey = 'agentbot-workspace-recent-tasks-open:'+this.storageBase;
      this.taskSearchKey = 'agentbot-workspace-task-search:'+this.storageBase;
      this.creatingChatGroups = new Set();
      this.archivingTasks = new Set();
      this.releasingTasks = new Set();
      this.drafts = new Map(); this.imageDrafts = new Map(); this.operations = new Map(); this.pendingSettings = new Set(); this.taskSettingsCache = new Map(); this.heading = make('h2','pane-heading','任务');
      this.draftFiles = new window.AgentBotWorkspaceDraftFiles(this.storageBase,uuid);
      this.stashes = new Map(); this.stashRecords = new Map();
      this.stashJobs = new Map(); this.stashErrors = new Map();
      this.clipboardPastes = new Map();
      this.fileRecords = new Set(); this.fileLoads = new Map(); this.loadingDraftFiles = new Set();
      this.taskPages = new Map();
      this.chatImageSizeKey = 'agentbot-workspace-chat-image-sizes:'+this.storageBase;
      const imageSizes = read(this.chatImageSizeKey,[],'sessionStorage');
      this.chatImageSizes = new Map(Array.isArray(imageSizes) ? imageSizes.slice(-chatImageSizeLimit).filter(Array.isArray) : []);
      this.chatImageHandoffs = new Map();
      this.outputReveal = new WorkspaceOutputReveal();
      this.syncChatImageDpr();
      window.addEventListener('resize',this.syncChatImageDpr);
      this.newDraftKey = 'agentbot-workspace-new-draft:'+(platform.drafts ? 'desktop' : this.storageBase);
      const savedDraft = read(this.newDraftKey,null,'sessionStorage');
      this.parkedDrafts = new Map();
      this.draftAttachmentPreviews = new Map();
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
      // Keep layout measurable for scroll restoration without painting an empty
      // shell between the old document and the freshly authorized task.
      if (window.performance?.getEntriesByType?.('navigation')[0]?.type === 'reload' && app.taskFromUrl(window.location.href)) {
        app.style.visibility = 'hidden';
        this.reloadPaintTimer = setTimeout(() => {
          if (this.task) return this.revealReload();
          this.reloadNotice = make('div','workspace-reloading','正在恢复工作台…');
          this.reloadNotice.setAttribute('role','status');
          app.after(this.reloadNotice);
        },700);
      }
      this.locked('正在检查工作台会话…','checking'); void this.session();
      this.offline = () => { if (this.csrf) this.disconnected('网络已断开',undefined,'浏览器已离线，请检查当前设备的网络连接。'); };
      this.online = () => { if (this.csrf && !this.stream) this.connect(); };
      this.visibility = () => {
        if (document.hidden) this.suggestions.pause();
        this.suggestions.prediction.update();
        if (this.csrf && (this.suspended || document.hidden && this.app.conserveData())) this.connect();
        if (!document.hidden) { this.refreshStashes(); this.readVisibleReply(); this.suggestions.restore(); }
      };
      document.addEventListener('visibilitychange',this.visibility);
      this.replyFocus = () => this.readVisibleReply();
      window.addEventListener('focus',this.replyFocus);
      window.addEventListener('offline',this.offline); window.addEventListener('online',this.online);
    }
    async fetch(route, options = {}) {
      const {body,signal} = options;
      const timeoutMs = options.timeout ?? (body?.images?.length || body?.files?.length ? WORKSPACE_UPLOAD_TIMEOUT_MS : 15_000);
      const controller = new AbortController(), timeout = timeoutMs === 0 ? undefined :
        setTimeout(() => controller.abort(new DOMException('工作台请求超时','TimeoutError')), timeoutMs);
      const abort = () => controller.abort(); if (signal?.aborted) abort(); else signal?.addEventListener('abort',abort,{once:true});
      try {
        const {response,data} = await this.tasksApi.request(route,options,controller.signal,this.csrf);
        const reloading = (route === '/session' || response.status === 401)
          && this.app.reloadWorkspaceIfUpdated(response.headers?.get('X-AgentBot-Workspace-Revision'),response.headers?.get('X-AgentBot-Workspace-Instance'));
        if (!response.ok) {
          if (route === '/login') throw connectionError(response.status,response.headers,data.code);
          if (response.status === 401 && route !== '/login' && this.csrf && !reloading) this.expire(connectionError(401));
          throw Object.assign(new Error(data.error || `请求失败（HTTP ${response.status}）`),{status:response.status,retryAfterMs:retryAfterMs(response.headers.get('retry-after'))});
        }
        return reloading ? {...data,reloading:true} : data;
      } finally { clearTimeout(timeout); signal?.removeEventListener('abort',abort); }
    }
    session(note) {
      return this.sessionCheck ??= this.checkSession(note).finally(() => { this.sessionCheck = undefined; });
    }
    async checkSession(note) {
      clearTimeout(this.sessionRetry);
      try {
        const task = this.app.taskFromUrl(window.location.href) || undefined;
        // Overlap the read-only draft lookup with authentication, but restore only after authorization.
        const files = task && !temporaryTask(task) && !this.fileLoads.has(task) ? this.readDraftFiles(task) : undefined;
        // Cloud pages negotiate before mounting. Local pages need the device offer before restoring drafts.
        let [data] = await Promise.all([
          this.fetch('/session',{params:{task}}), workspaceClient.protocol ?? workspaceClient.negotiate(this.base),
        ]);
        if (this.disposed || data.reloading) return;
        if (!data.csrf && data.auth === 'automatic') {
          data = await this.fetch('/login',{params:{task},body:{}});
          if (this.disposed || data.reloading) return;
        }
        if (data.csrf) {
          if (files && task === this.app.taskFromUrl(window.location.href)) void this.restoreDraftFiles(task,files);
          this.unlock(data);
        } else if (data.available) this.locked(note || '请通过本机地址或云端设备列表连接工作台。','retry');
        else this.locked('任务和聊天暂不可用。',undefined,data.hint);
      } catch (error) {
        if (!this.disposed) {
          const recovery = this.connectionFailed(error);
          if (recovery.retryable) this.sessionRetry = setTimeout(() => { void this.session(note); },reconnectDelay(this.sessionFailures = (this.sessionFailures || 0)+1,error.retryAfterMs));
        }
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
    connectionFailed(error) {
      const recovery = workspaceClient.recovery(error,{online:window.navigator?.onLine !== false});
      this.connectionFailure = recovery.retryable ? undefined : error;
      clearTimeout(this.sessionRetry);
      this.retryNotBefore = Date.now()+(error.retryAfterMs || 0);
      this.locked(recovery.title,'recovery',recovery.reason,recovery);
      this.app.connectionNotice.show({error});
      return recovery;
    }
    revealReload() {
      if (this.reloadPaintTimer === undefined) return;
      clearTimeout(this.reloadPaintTimer);
      this.reloadPaintTimer = undefined;
      this.reloadNotice?.remove();
      this.reloadNotice = undefined;
      this.app.style.removeProperty('visibility');
      if (this.focusAfterReload && document.activeElement === document.body) this.focusComposer();
      this.focusAfterReload = false;
    }
    locked(message, mode, hint, recovery) {
      if (mode !== 'checking') this.revealReload();
      this.suggestions.clear();
      this.suggestions.prediction.clear();
      if (mode === 'checking') this.app.updateSessionStatus('pending','正在连接工作台');
      else if (mode === 'retry' || mode === 'recovery') this.app.updateSessionStatus('offline',message);
      else this.app.updateSessionStatus('idle','未登录工作台');
      this.quota?.dispose(); this.quota = undefined;
      this.pet?.dispose(); this.pet = undefined;
      this.hideWelcome();
      if (mode === 'checking') this.homePaneOnLogin = this.app.homePane();
      clearTimeout(this.safeRestartHoverTimer);
      this.planEvents?.abort();
      this.clearChatMotion();
      this.timelineObserver?.disconnect(); this.closeSettingsMenu();
      this.scheduleDialog?.close();
      this.clearImageInteractions();
      const box = make('div','session-empty'); box.append(make('strong',null,message));
      if (hint) box.append(make('p',null,hint));
      this.left.replaceChildren(this.heading,box);
      this.turnNavigation?.dispose();
      this.chat.replaceChildren(make('h2','pane-heading','聊天'));
      const view = make('div','chat-body session-chat-body session-empty');
      if (mode === 'checking') view.append(make('span',null,message));
      else if (recovery) view.append(make('strong',null,message),make('p',null,hint));
      else view.append(make('strong',null,'在工作台继续任务'),make('p',null,'登录后查看 App Server 任务、执行过程与对话。文件链接保留原有只读权限。'));
      this.chat.append(view);
      if (recovery) {
        for (const target of [box,view]) {
          const actions = make('div','session-recovery-actions');
          for (const [index,action] of recovery.actions.entries()) {
            const control = button(action.label,() => {
              if (action.id === 'retry') void this.reconnect();
              else if (action.id === 'refresh') window.location.reload();
              else window.location.assign(action.href ?? (action.id === 'login' ? workspaceLoginUrl(window.location.href) : '/#workspace'));
            },index === 0 ? 'session-primary' : 'session-quiet');
            control.dataset.recoveryAction = action.id; actions.append(control);
          }
          target.append(actions);
        }
        return;
      }
      if (mode === 'retry') {
        const action = button('立即重连',() => this.reconnect(),'session-primary');
        box.append(action);
        view.append(button('前往任务栏',() => this.app.navigate(() => { this.app.selectPane('tasks'); action.focus({preventScroll:true}); }),'session-mobile-login'));
        return;
      }
    }
    unlock({csrf,fileManager,serverStashes,suggestionSettings,openingSuggestion,taskListSettings,displaySettings,canManageNetwork,softwareUpdate}) {
      this.app.accountMenu?.updates?.receive(softwareUpdate);
      this.canManageNetwork = canManageNetwork === true;
      this.connectionFailure = undefined;
      this.sessionFailures = 0;
      this.csrf = csrf;
      this.app.connectDisplay(displaySettings);
      const {prediction,...recommendation} = suggestionSettings ?? {enabled:false};
      this.suggestions.settings = recommendation;
      this.suggestions.prediction.configure(prediction);
      this.showTaskSubtitles = taskListSettings?.showSubtitles !== false;
      this.serverStashes = serverStashes;
      this.fileManager = fileManager;
      this.quota ??= new window.AgentBotWorkspaceQuota(this);
      bindDesktop(this);
      this.renderSidebar(); this.renderChat(Boolean(this.app.taskFromUrl(window.location.href))); this.connect();
      this.pet?.dispose();
      this.pet = new window.AgentBotWorkspacePet(this,read,save);
      this.app.statusBar.refresh();
      const afterLogin = this.afterLogin; this.afterLogin = undefined; afterLogin?.();
      const groups = this.loadGroups();
      const href = window.location.href, task = this.app.taskFromUrl(href);
      if (task && !this.task && openingSuggestion?.task === task) this.suggestions.opening = openingSuggestion;
      const selection = task ? this.choose(task,{initial:true,href}) : undefined;
      if (this.reloadPaintTimer !== undefined) {
        const ready = this.left.offsetWidth ? [selection,groups] : [selection];
        void Promise.allSettled(ready).then(() => this.revealReload());
      }
      const resume = this.resumeNewDraft;
      this.resumeNewDraft = undefined;
      const homePane = this.homePaneOnLogin;
      this.homePaneOnLogin = undefined;
      if (homePane && !task && !afterLogin) {
        this.openNewTask(resume,{showChat:homePane === 'chat' && this.app.dataset.pane === 'tasks'});
      } else if (resume && resume.sourceTask === task) {
        void Promise.resolve(selection).then(() => {
          if (!this.disposed && this.csrf === csrf && !this.newDraft && this.parkedDrafts.get(resume.sourceTask) === resume) {
            this.openNewTask(resume,{showChat:false});
          }
        });
      }
    }
    expire(error) {
      if (!this.csrf) return;
      this.closeSentPromptEdit();
      this.agentClone = undefined;
      this.app.annotations?.cancel();
      this.csrf = undefined; this.stream?.close(); this.stream = undefined; clearTimeout(this.watchdog); clearTimeout(this.slowHeartbeat); this.connected = false;
      this.composerModelCatalog?.controller.abort(); this.composerModelCatalog = undefined;
      this.seenReplies.clear(); this.pendingReplyReads.clear();
      this.safeRestartStatus = undefined;
      clearTimeout(this.executionTimer); this.executionTimer = undefined; this.updateHead();
      if (this.newDraft) {
        this.parkedDrafts.set(this.newDraft.sourceTask,this.newDraft);
        this.resumeNewDraft = this.newDraft; this.newDraft = undefined;
      }
      this.saveNewTaskDraft();
      this.selection?.abort(); this.groupRequest?.abort(); clearTimeout(this.catalogueTimer); this.resetNewer(); this.generation++;
      this.taskPages.clear();
      this.setRemovedHistory();
      this.app.releaseSessionPanels(); this.task = undefined; this.headPlan = []; this.projects.clear();
      this.parkedTaskView = undefined;
      this.selecting = false; this.refreshing = undefined; this.app.dataset.taskPending = 'false';
      if (error) { this.connectionFailed(error); return; }
      this.locked('正在检查工作台会话…','checking');
      void this.session('登录已过期，请重新进入。');
    }
    cancelSelection() {
      this.selection?.abort(); this.generation++; this.selecting = false; this.target = this.task?.id;
      this.app.dataset.taskPending = 'false'; this.taskLoading.hidden = true; this.setChatError(''); this.updateComposer();
      if (this.connected && this.task) void this.refreshConversation(true);
      else void this.loadNewer();
    }
    clearTask() {
      this.closeSentPromptEdit();
      this.agentClone = undefined;
      this.app.annotations?.cancel();
      this.leaveDraft();
      this.selection?.abort(); this.resetNewer(); this.generation++; this.target = undefined; this.selecting = false; this.refreshing = undefined;
      this.app.dataset.taskPending = 'false'; this.task = undefined; this.updateHead(); this.turns = []; this.headPlan = [];
      this.lastPosition = this.pendingPosition = this.restoredPosition = undefined;
      this.renderChat(); this.updateSelected();
      if (this.connected) void this.fetch('/focus',{body:{page:this.page,generation:this.generation}}).catch(() => {});
    }
    dispose() {
      this.focusAfterReload = false;
      this.revealReload();
      this.turnNavigation?.dispose();
      clearTimeout(this.sessionRetry);
      this.quota?.dispose(); this.quota = undefined;
      this.pet?.dispose(); this.pet = undefined;
      this.hideWelcome();
      this.clearChatMotion();
      this.setRemovedHistory();
      this.timelineObserver?.disconnect(); this.turnVisibility?.disconnect(); this.turnVisibilityEvents?.abort();
      this.subagentVisibility?.disconnect();
      this.planEvents?.abort();
      this.composerModelCatalog?.controller.abort();
      this.closeSettingsMenu(); this.resetImageDrafts(); this.resetOutboxes(); this.clearImageInteractions();
      this.chatImageResolution?.removeEventListener?.('change',this.syncChatImageDpr);
      window.removeEventListener('resize',this.syncChatImageDpr);
      this.scheduleDialog?.close();
      this.draftFiles.dispose();
      this.suggestions.dispose();
      this.completions.dispose();
      clearTimeout(this.catalogueTimer);
      this.disposed = true; this.stream?.close(); this.selection?.abort(); this.groupRequest?.abort(); this.resetNewer(); clearTimeout(this.searchTimer); clearTimeout(this.watchdog);
      clearTimeout(this.executionTimer); clearTimeout(this.safeRestartHoverTimer); clearTimeout(this.slowHeartbeat);
      window.removeEventListener('offline',this.offline); window.removeEventListener('online',this.online);
      window.removeEventListener('focus',this.replyFocus);
      document.removeEventListener('visibilitychange',this.visibility);
    }
    disconnected(label, error, reason) {
      if (this.connectionFailure) return;
      const recovery = workspaceClient.recovery(error);
      if (!recovery.retryable) {
        if (this.csrf) this.expire(error);
        else this.connectionFailed(error);
        return;
      }
      clearTimeout(this.slowHeartbeat);
      this.connected = false;
      this.app.updateSessionStatus('offline',label);
      this.retryNotBefore = Date.now()+(error?.retryAfterMs || 0);
      this.app.connectionNotice.show({error,reason});
    }
    async reconnect() {
      if (this.disposed || this.connectionFailure || this.manualReconnect || this.retryNotBefore > Date.now() || this.manualRetryAt > Date.now()) return;
      this.manualReconnect = true; this.manualRetryAt = Date.now()+1000;
      try {
        if (!this.csrf) { await this.session(); return; }
        if (this.stream?.reconnect && !this.stream.closed) this.stream.reconnect({manual:true});
        else {
          if (!this.disposed) this.connect();
        }
      } catch (error) { this.disconnected('工作台连接失败',error); }
      finally { this.manualReconnect = false; }
    }
    connect() {
      this.stream?.close(); clearTimeout(this.watchdog); clearTimeout(this.slowHeartbeat); this.connected = false;
      this.stream = undefined;
      this.suspended = document.hidden && this.app.conserveData();
      if (this.suspended || this.disposed) return;
      const stream = this.stream = this.tasksApi.subscribe(this.page);
      let baseline;
      const watch = () => {
        if (this.stream !== stream || !this.csrf) return;
        clearTimeout(this.watchdog);
        this.watchdog = setTimeout(() => { this.disconnected('连接已断开，正在重连',undefined,'超过 36 秒未收到工作台心跳，连接可能已中断。'); this.connect(); },36_000);
        if (this.connected) {
          workspaceClient.connection.update({lastHeartbeatAt:Date.now()});
          this.app.updateSessionStatus('good');
          // Heartbeats normally arrive every 15s. Allow jitter before warning, then let the watchdog reconnect.
          clearTimeout(this.slowHeartbeat);
          this.slowHeartbeat = setTimeout(() => this.app.updateSessionStatus('weak','连接质量较低，心跳延迟'),22_500);
        }
        const today = new Date(), day = today.toDateString();
        if (day !== this.taskDatesDay) {
          this.taskDatesDay = day;
          for (const time of this.groupList.querySelectorAll('.session-task-time')) time.textContent = taskDateLabel(new Date(time.getAttribute('datetime')),today);
        }
      };
      watch(); stream.addEventListener('heartbeat',watch); stream.addEventListener('open',watch);
      const refreshLogin = () => {
        if (this.stream !== stream) return;
        if (platform.refreshAccount) void platform.refreshAccount().catch(() => {});
        else void this.app.accountMenu?.localLogin?.refresh();
      };
      stream.addEventListener('device-login',refreshLogin);
      stream.addEventListener('display-settings',event => {
        if (this.stream !== stream) return;
        try { this.app.receiveDisplay(JSON.parse(event.data)); } catch { /* Reconcile on reconnect. */ }
      });
      stream.addEventListener('draft-suggestion-settings',event => {
        if (this.stream !== stream || this.suggestions.editing) return;
        try {
          this.suggestions.settings = JSON.parse(event.data);
          this.suggestions.clear();
        } catch { /* Reconcile on reconnect. */ }
      });
      stream.addEventListener('input-prediction-settings',event => {
        if (this.stream !== stream || this.suggestions.prediction.editing) return;
        try {
          this.suggestions.prediction.configure(JSON.parse(event.data));
          this.suggestions.prediction.update();
        } catch { /* Reconcile on reconnect. */ }
      });
      stream.addEventListener('task-list-settings',event => {
        if (this.stream !== stream) return;
        try { this.applyTaskListSettings(JSON.parse(event.data)); } catch { /* Reconcile on reconnect. */ }
      });
      stream.addEventListener('sync',event => {
        if (this.stream !== stream) return;
        // Host grants are recreated after restart. Refresh CSRF before focus or other writes.
        if (stream.session?.csrf) this.csrf = stream.session.csrf;
        baseline = undefined;
        try {
          const version = JSON.parse(event.data);
          if (version?.csrf) this.csrf = version.csrf;
          this.app.accountMenu?.updates?.receive(version?.softwareUpdate);
          if (this.app.reloadWorkspaceIfUpdated(version?.revision,version?.instance)) return;
          this.applyTaskListSettings(version?.taskListSettings);
          this.app.receiveDisplay(version?.displaySettings);
          if (version?.suggestionSettings && !this.suggestions.editing) {
            const {prediction,...recommendation} = version.suggestionSettings;
            this.suggestions.settings = recommendation;
          }
          if (version?.predictionSettings && !this.suggestions.prediction.editing) this.suggestions.prediction.configure(version.predictionSettings);
          this.setSafeRestartStatus(version?.safeRestart);
        } catch { /* A later sync will refresh restart metadata. */ }
        const wasConnected = this.everConnected; this.connected = this.everConnected = true; this.connectionEpoch++;
        this.suggestions.prediction.update();
        watch();
        refreshLogin();
        if (wasConnected) this.refreshStashes();
        if (wasConnected) this.pet?.reconnect();
        if (!this.selecting && this.task) void this.refreshConversation(true);
        if (wasConnected) this.refreshTaskViews();
      });
      stream.addEventListener('tasks',() => { if (this.stream === stream) this.refreshTaskViews(); });
      stream.addEventListener('task-activity',event => {
        if (this.stream !== stream || !this.csrf) return;
        let activity;
        try { activity = JSON.parse(event.data); } catch { return; }
        desktopActivity(this,activity);
        this.pet?.activity(activity);
        if (activity.type === 'turn_completed') this.suggestions.completed(activity.id,activity.turnId);
        if (activity.type === 'turn_started') {
          this.taskPages.delete(activity.id);
          if (this.task?.id === activity.id) this.suggestions.clear();
        }
      });
      stream.addEventListener('software-update',event => {
        if (this.stream === stream) this.app.accountMenu?.updates?.receive(JSON.parse(event.data));
      });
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
          // Advance on receipt, even when painting is deferred behind a history request.
          if (data.patch) {
            if (!baseline || baseline.version !== data.base || baseline.generation !== data.generation
              || baseline.taskId !== data.taskId) { this.connect(); return; }
            try { data.value = workspaceApplyTailEdit(JSON.parse(baseline.json),data.patch); }
            catch { this.connect(); return; }
          }
          const {queued,queuedPrompts,...snapshot} = data.value || {};
          baseline = data.value && {version:data.version,generation:data.generation,taskId:data.taskId,json:JSON.stringify(snapshot)};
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
        clearTimeout(this.watchdog);
        if (stream.failure?.retryable === false) {
          clearTimeout(this.watchdog); clearTimeout(this.slowHeartbeat);
          this.disconnected(stream.failure.message,stream.failure);
          return;
        }
        this.disconnected('连接已断开，正在重连',stream.failure);
        this.app.scheduleWorkspaceVersionCheck(2000);
      };
    }
    renderSidebar() {
      this.taskOrders = new Map();
      const bar = make('div','session-task-header'), heading = make('h2',null,'任务');
      const create = button('新建任务',() => this.openNewTask(),'session-new-task');
      const controls = make('div','session-task-controls'), field = this.search = make('input');
      this.parkedTaskView = undefined;
      this.showingResults = false;
      const filters = this.taskFilters = taskSearchFilters(() => {
        this.updateTaskSearchFilters();
        field.focus({preventScroll:true});
      });
      filters.restore(read(this.taskSearchKey,{}));
      const inputBox = make('div','session-search-field');
      const resume = this.resumeTaskSearch = button('',() => this.browseTasks(false),'project-search-resume');
      this.savedTaskQuery = make('span');
      resume.append(this.app.createIcon('search'),this.savedTaskQuery,make('span',null,'返回结果'));
      resume.hidden = true;
      const results = this.taskSearchBar = make('div','search-results-bar session-search-bar');
      const browse = button('',() => this.browseTasks(true),'project-search-browse');
      browse.setAttribute('aria-label','返回任务列表');
      browse.dataset.tooltip = '暂时查看任务列表，保留搜索结果';
      browse.append(this.app.createIcon('tasks'),make('span',null,'任务列表'));
      this.taskMatchCount = make('span');
      const expand = (open,name,title) => {
        const action = button('',() => this.changeSearchDepth(open),'session-search-fold');
        action.append(this.app.createIcon(name));
        action.dataset.tooltip = title;
        action.setAttribute('aria-label',title);
        return action;
      };
      results.append(filters.time,this.taskMatchCount,expand(false,'fold','折叠一层'),expand(true,'unfold','展开一层'),browse);
      results.hidden = true;
      field.type = 'search'; field.placeholder = '搜索任务或项目'; field.setAttribute('aria-label',field.placeholder); field.maxLength = 160;
      const filter = this.filter = make('select'); filter.setAttribute('aria-label','任务筛选');
      for (const [value,title] of [['open','未归档'],['archived','已归档']]) { const o = make('option',null,title); o.value = value; filter.append(o); }
      this.listNote = make('div','session-list-note'); this.listNote.setAttribute('role','status');
      this.taskActionError = make('div','session-list-note session-error session-archive-error'); this.taskActionError.setAttribute('role','alert');
      this.groupList = make('div','session-groups');
      this.projectList = make('div','session-projects');
      const recent = make('section','session-recent-tasks'), recentRows = make('div','session-task-rows');
      const showAllRecent = () => {
        this.recentView.showAll = true;
        void this.loadGroups(true);
      };
      const recentMore = button('查看更多',showAllRecent,'session-more session-recent-more');
      const setRecentOpen = open => {
        recentToggle.setAttribute('aria-expanded',String(open));
        recentRows.hidden = !open;
        divider.hidden = !open;
        recentMore.hidden = !open || !this.recentView.hasMore;
      };
      const recentToggle = button('最近使用',() => {
        const open = recentRows.hidden;
        setRecentOpen(open); save(this.recentTasksOpenKey,open);
      },'session-recent-toggle');
      const recentHeading = make('div','session-recent-heading');
      this.subtitleToggle = button('',() => void this.toggleTaskSubtitles(),'session-subtitle-toggle');
      recentHeading.append(recentToggle,this.subtitleToggle);
      this.applyTaskListSettings({showSubtitles:this.showTaskSubtitles});
      recentRows.id = 'workspace-recent-tasks';
      recentToggle.setAttribute('aria-controls',recentRows.id);
      recentMore.setAttribute('aria-controls',recentRows.id);
      recent.setAttribute('aria-label','最近使用'); recent.hidden = true;
      this.recentView = {node:recent,rows:recentRows,more:recentMore,toggle:recentToggle,items:[]};
      const divider = this.recentTaskDivider(this.recentView,showAllRecent);
      recentRows.append(recentMore); recent.append(recentHeading,recentRows,divider);
      setRecentOpen(read(this.recentTasksOpenKey,true) !== false);
      this.groupList.append(recent,this.projectList);
      const scheduleSearch = () => {
        clearTimeout(this.searchTimer);
        if (!field.value.trim()) {
          if (this.showingResults) this.switchTaskView(false);
          return;
        }
        if (this.showingResults) this.groupRequest?.abort();
        this.searchTimer = setTimeout(() => void this.loadGroups(),220);
      };
      field.oninput = event => { if (!event.isComposing) scheduleSearch(); };
      field.addEventListener('compositionstart',() => { clearTimeout(this.searchTimer); if (this.showingResults) this.groupRequest?.abort(); });
      field.addEventListener('compositionend',scheduleSearch);
      filter.onchange = () => { clearTimeout(this.searchTimer); void this.loadGroups(); };
      bar.append(heading,filter,create);
      inputBox.append(field,filters.scopes,resume);
      controls.append(bar,inputBox);
      if (this.desktop) controls.append(this.desktop.targets);
      this.left.replaceChildren(controls,results,this.taskActionError,this.listNote,this.groupList);
    }
    applyTaskListSettings(settings) {
      if (typeof settings?.showSubtitles !== 'boolean') return;
      const visible = this.showTaskSubtitles = settings.showSubtitles;
      this.groupList.toggleAttribute('data-hide-subtitles',!visible && !this.showingResults);
      const toggle = this.subtitleToggle;
      const label = visible ? '紧凑模式' : '正常模式';
      if (toggle.dataset.tooltip === label) return;
      labelButton(toggle,'切换到'+label);
      toggle.dataset.tooltip = label;
      const icon = visible ? ListChevronsDownUp : ListChevronsUpDown;
      toggle.replaceChildren(createElement(icon,{width:18,height:18,'stroke-width':1.8,'aria-hidden':'true'}));
    }
    async toggleTaskSubtitles() {
      const toggle = this.subtitleToggle, previous = this.showTaskSubtitles;
      if (toggle.disabled) return;
      const settings = {showSubtitles:!previous};
      this.taskActionError.textContent = '';
      toggle.disabled = true;
      this.applyTaskListSettings(settings);
      try {
        await this.fetch('/task-list-settings',{body:settings});
      } catch {
        if (this.disposed || this.subtitleToggle !== toggle) return;
        this.applyTaskListSettings({showSubtitles:previous});
        this.taskActionError.textContent = '未能保存任务显示设置，请重试。';
      } finally { toggle.disabled = false; }
    }
    updateTaskSearchFilters(settings) {
      if (!this.taskFilters) return;
      if (settings) this.taskFilters.restore(settings);
      save(this.taskSearchKey,this.taskFilters.params());
      clearTimeout(this.searchTimer);
      if (this.search.value.trim()) void this.loadGroups();
      else if (this.parkedTaskView) this.parkedTaskView.stale = true;
    }
    changeSearchDepth(open) {
      const projects = [...this.projects.values()];
      const hits = [...this.projectList.querySelectorAll('.session-search-hits')];
      // Manual toggles can leave projects at different depths. Use the visible
      // levels to choose the next step, and keep it for incoming search batches.
      if (open && projects.some(({node}) => !node.open)) {
        this.searchDepth = 1;
        for (const {node,rows} of projects) {
          if (node.open) continue;
          for (const group of rows.querySelectorAll('.session-search-hits')) group.open = false;
          node.open = true;
        }
      } else if (!open && !hits.some(group => group.open && group.closest('.session-project').open)) {
        this.searchDepth = 0;
        for (const {node} of projects) node.open = false;
      } else {
        this.searchDepth = open ? 2 : 1;
        for (const group of hits) group.open = open;
      }
    }
    refreshTaskViews() {
      if (this.parkedTaskView) this.parkedTaskView.stale = true;
      void this.loadGroups(true);
    }
    // Park the complete view, not just its query: keep row nodes, pagination,
    // scroll offsets and manual folds while browsing the other view.
    switchTaskView(searching,keepSearch = false) {
      clearTimeout(this.searchTimer);
      clearTimeout(this.catalogueTimer);
      this.groupRequest?.abort();
      const saved = this.parkedTaskView;
      this.parkedTaskView = searching || keepSearch ? {
        node:this.projectList,projects:this.projects,scroll:this.projectList.scrollTop,
        after:this.projectAfter,more:this.groupMore,note:[...this.listNote.childNodes],
        recentScroll:this.recentView.rows.scrollTop,
        stale:this.groupPending || this.groupRefresh || Boolean(this.catalogueTimer) ||
          (this.showingResults && this.lastSearchQuery !== this.savedTaskQuery.textContent.trim()) ||
          [...this.projects.values()].some(view => view.loading),
      } : undefined;
      this.groupRequest = this.catalogueTimer = undefined;
      this.groupPending = this.groupRefresh = false;
      this.showingResults = searching;
      this.groupList.toggleAttribute('data-hide-subtitles',!this.showTaskSubtitles && !searching);
      this.taskSearchBar.hidden = !searching;
      this.filter.hidden = searching;
      this.recentView.node.hidden = searching || !this.recentView.items.length;
      const list = saved?.node ?? make('div','session-projects');
      this.projectList.replaceWith(list);
      this.projectList = list;
      this.projects = saved?.projects ?? new Map();
      this.projectAfter = saved?.after;
      this.groupMore = saved?.more;
      this.listNote.replaceChildren(...(saved?.note ?? []));
      if (!saved) return;
      if (!searching) this.recentView.rows.scrollTop = saved.recentScroll;
      this.projectList.scrollTop = saved.scroll;
      this.updateSelected();
      if (saved.stale) void this.loadGroups(true);
    }
    browseTasks(showList) {
      const field = this.search, resume = this.resumeTaskSearch;
      if (showList) {
        this.savedTaskQuery.textContent = field.value;
        resume.dataset.tooltip = '返回搜索结果 · '+field.value;
        resume.setAttribute('aria-label',resume.dataset.tooltip);
        field.value = '';
      } else field.value = this.savedTaskQuery.textContent;
      resume.hidden = !showList;
      field.hidden = this.taskFilters.scopes.hidden = showList;
      this.switchTaskView(!showList,true);
      (showList ? resume : field).focus({preventScroll:true});
    }
    recentTaskDivider(view,showAllRecent) {
      const {rows} = view, key = 'agentbot-workspace-recent-size:'+this.storageBase;
      const divider = make('div','session-recent-divider');
      divider.tabIndex = 0;
      divider.setAttribute('role','separator');
      divider.setAttribute('aria-orientation','horizontal');
      divider.setAttribute('aria-label','调整最近使用列表高度');
      divider.setAttribute('aria-controls',rows.id);
      const saved = read(key);
      if (Number.isSafeInteger(saved?.height) && saved.height > 0) {
        rows.style.height = saved.height+'px';
        view.showAll = saved.showAll === true;
      }
      const updateValue = () => {
        const height = rows.offsetHeight;
        divider.setAttribute('aria-valuenow',String(Math.round(100*height/Math.max(1,height+this.projectList.offsetHeight))));
      };
      // Flex layout reserves space for the projects below, including in short windows.
      const resize = height => { rows.style.height = Math.max(50,Math.round(height))+'px'; };
      const commit = () => {
        const height = rows.offsetHeight;
        if (!height) return;
        rows.style.height = height+'px';
        const expand = view.hasMore && !view.showAll && rows.scrollHeight <= height;
        save(key,{height,showAll:expand || view.showAll === true});
        updateValue();
        if (expand) showAllRecent();
      };
      divider.onfocus = updateValue;
      divider.onkeydown = event => {
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
        event.preventDefault();
        resize(rows.offsetHeight+(event.key === 'ArrowUp' ? -24 : 24));
        commit();
      };
      let drag;
      divider.onpointerdown = event => {
        if (event.button !== 0 || drag) return;
        event.preventDefault();
        divider.setPointerCapture(event.pointerId);
        drag = {id:event.pointerId,y:event.clientY,height:rows.offsetHeight,previous:rows.style.height};
        divider.classList.add('is-dragging');
      };
      divider.onpointermove = event => {
        if (!drag || event.pointerId !== drag.id) return;
        resize(drag.height+event.clientY-drag.y);
      };
      divider.onpointerup = divider.onpointercancel = divider.onlostpointercapture = event => {
        if (!drag || event.pointerId !== drag.id) return;
        const {height,previous} = drag;
        drag = undefined;
        divider.classList.remove('is-dragging');
        if (event.type === 'pointerup' && rows.offsetHeight !== height) commit();
        else rows.style.height = previous;
      };
      return divider;
    }
    createDialog(caption,parent) {
      const dialog = make('dialog','session-form-dialog'), header = make('header');
      const title = make('h2',null,caption); title.id = 'session-dialog-'+uuid();
      const close = iconButton('关闭','M6 6l12 12M18 6 6 18','session-dialog-close',() => dialog.close());
      dialog.setAttribute('aria-labelledby',title.id); header.append(title,close); dialog.append(header);
      const onBackdrop = event => {
        if (event.target !== dialog) return false;
        const {left,right,top,bottom} = dialog.getBoundingClientRect();
        return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom;
      };
      let pressedOutside = false;
      dialog.addEventListener('pointerdown',event => { pressedOutside = event.button === 0 && onBackdrop(event); },true);
      dialog.onpointercancel = () => { pressedOutside = false; };
      dialog.onclick = event => {
        if (pressedOutside && onBackdrop(event)) dialog.close();
        pressedOutside = false;
      };
      parent.append(dialog); return dialog;
    }
    dialogField(form,name,field) {
      const label = make('label','session-dialog-field'); label.append(make('span',null,name),field); form.append(label);
    }
    annotationTask() { return this.csrf && !this.attach?.disabled ? this.newDraft?.id ?? this.task?.id : undefined; }
    addAnnotation(item,task) {
      if (!task || task !== this.annotationTask()) return '当前任务已切换或无法输入消息。';
      if (!validAnnotationNote(item?.note)) return '批注内容无效。';
      const {quote} = item;
      if (quote !== undefined && typeof quote !== 'string') return '批注内容无效。';
      if (!quote?.trim() && (fileLineSource(item) ? !item.wholeLines : quote !== undefined)) return '批注内容无效。';
      if (quote?.length > 100_000) return '选中的文字过长，请缩小选区后再添加批注。';
      return this.addSource(item,task,item.note);
    }
    addReference(item,task) {
      if (!task || task !== this.annotationTask()) return '当前任务已切换或无法输入消息。';
      if (!item || item.quote !== undefined && (typeof item.quote !== 'string' || !item.quote.trim())) return '引用内容无效。';
      if (item.quote?.length > 100_000) return '选中的文字过长，请缩小选区后再添加引用。';
      return this.addSource(item,task);
    }
    addSource(item,task,note) {
      let reference;
      if (item.url !== undefined) {
        let url;
        if (typeof item.url !== 'string' || item.url.length > 4096) return '引用网址无效。';
        try { url = new URL(item.url); } catch { return '引用网址无效。'; }
        if (!['http:','https:'].includes(url.protocol) || url.username || url.password) return '引用网址无效。';
        reference = {url:url.href,label:typeof item.label === 'string' && item.label.trim().slice(0,160) || url.hostname};
      } else if (item.files !== undefined) {
        if (!Array.isArray(item.files) || item.files.length < 2 || item.files.some(file =>
          !file || !validFileSource(file) || !/^[\\/]|^[a-z]:[\\/]/iu.test(file.path))) return '引用文件路径无效。';
        reference = {files:item.files.map(({path,originalPath}) => ({path,originalPath}))};
      } else if (item.path !== undefined) {
        const relativeLineNote = note && fileLineSource(item);
        if (!validFileSource(item) || !relativeLineNote && !/^[\\/]|^[a-z]:[\\/]/iu.test(item.path)) return '引用文件路径无效。';
        const {path,line,originalLine,originalPath,quote} = item;
        reference = {path,line,originalLine,originalPath,quote,...(item.directory === true ? {directory:true} : {}),
          ...(item.wholeLines === true ? {wholeLines:true} : {}),
          ...(['file','diff'].includes(item.anchor?.kind) ? {anchor:item.anchor} : {})};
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
        reference = {label,turn,quote,...(['turn','outbox','chat'].includes(item.anchor?.kind) ? {anchor:item.anchor} : {})};
      }
      return this.addDraftQuote(task,note ? {annotation:{...reference,note}} : {reference});
    }
    addDraftQuote(task,item) {
      const edit = this.sentPromptEdit;
      if (edit?.task === task && edit.form.isConnected) {
        if (edit.input.readOnly) return '正在重发消息，请稍后再添加附件。';
        if (exceedsQuoteLimit([...edit.items,item])) return quoteLimitMessage;
        edit.replace([...edit.items,{id:uuid(),...item}]);
        return;
      }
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
      let clock;
      dialog.onclose = () => { clearTimeout(clock); dialog.remove(); };
      const history = make('div','session-schedule-history'); history.setAttribute('aria-label','本会话的定时任务');
      const feedback = make('p','session-schedule-feedback'); feedback.setAttribute('role','status');
      const area = make('div'); dialog.append(area,feedback,history);
      const updateTimes = () => {
        clearTimeout(clock);
        if (!current()) return;
        const now = Date.now();
        let wait = 60_000-now%60_000;
        area.firstElementChild?.updateTimeHint?.();
        for (const node of history.querySelectorAll('[data-schedule-at]')) {
          const remaining = Number(node.dataset.scheduleAt)-now;
          setText(node,scheduleRemaining(remaining));
          const step = remaining <= 60_000 ? 1000 : 60_000;
          if (remaining > 0) wait = Math.min(wait,remaining%step || step);
        }
        clock = setTimeout(updateTimes,wait);
      };
      let offset = 0, version = 0;
      const load = async (more = false) => {
        const loading = ++version;
        if (!more) { offset = 0; history.replaceChildren(make('p','session-muted','正在读取定时任务…')); }
        try {
          const data = await this.fetch('/schedules',{params:{task,offset}});
          if (!current() || version !== loading) return;
          this.applyScheduleSummary(task,data.summary);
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
          updateTimes();
        } catch (error) { if (current() && version === loading) history.replaceChildren(make('p','session-error',error.message),button('重试',() => void load(),'session-more')); }
      };
      let usedDraft = false, draftForm;
      const edit = job => {
        feedback.textContent = '';
        dialog.scrollTop = 0;
        setText(dialog.querySelector('h2'),job ? '编辑定时任务' : '定时任务');
        history.hidden = Boolean(job);
        if (!job && usedDraft) { area.replaceChildren(); return; }
        if (!job && !(prompt || attachments.length)) {
          area.replaceChildren(make('p','session-schedule-feedback','在聊天框输入消息或添加附件后可创建定时任务。')); return;
        }
        if (!job && draftForm) {
          area.replaceChildren(draftForm);
          draftForm.updateTimeHint();
          return;
        }
        const form = this.scheduleForm(job,prompt,attachments,current,async (schedule,request) => {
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
        },() => edit());
        if (!job) draftForm = form;
        area.replaceChildren(form);
      };
      edit();
      dialog.showModal(); void load();
    }
    scheduleRow(job,current,onEdit,onAction) {
      const task = this.task.id, grant = this.csrf;
      const row = make('details','session-schedule-row'), summary = make('summary');
      const time = job.nextRunAt ?? (job.at ? Date.parse(job.at) : undefined);
      const dateLabel = value => new Intl.DateTimeFormat('zh-CN',{dateStyle:'short',timeStyle:'short',timeZone:job.timeZone}).format(value);
      const details = [scheduleStatuses[job.status] || job.status,scheduleFrequency(job.cron),time === undefined ? '' : dateLabel(time)].filter(Boolean);
      const unread = make('span','session-schedule-unread','未查看的失败'); unread.hidden = !job.unreadFailure;
      const heading = make('span','session-schedule-heading');
      heading.append(make('span','session-schedule-prompt',scheduleTitle(job.name || job.prompt || '定时任务')));
      if (job.status === 'enabled' && Number.isFinite(time)) {
        const countdown = make('time','session-schedule-countdown');
        countdown.dateTime = new Date(time).toISOString();
        countdown.dataset.scheduleAt = String(time);
        heading.append(countdown);
      }
      summary.append(heading,make('small','session-muted',details.join(' · ')),unread);
      row.append(summary);
      if (job.prompt) row.append(make('p','session-schedule-preview',job.prompt));
      const names = [...(job.images ? [`${job.images} 张图片`] : []),...(job.files || []),...(job.quotes ? [`${job.quotes} 条引用或批注`] : []),...(job.skills || []).map(name => '$'+name)];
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
      if (job.status === 'enabled') actions.append(runAction('暂停','pause'));
      if (job.status === 'paused') actions.append(runAction('恢复','resume'));
      if (job.status !== 'draft') actions.append(runAction('立即执行','run'));
      const remove = runAction('确认删除','delete'); remove.hidden = true;
      const ask = button('删除',() => { remove.hidden = !remove.hidden; },'session-quiet');
      actions.append(ask,remove);
      const runs = make('details','session-schedule-runs'), runsTitle = make('summary',null,'最近运行');
      runs.append(runsTitle);
      const log = make('ul'); runs.append(log);
      const viewing = () => current() && row.isConnected && row.open && runs.open;
      let runRequest = 0;
      const loadRuns = async () => {
        if (!viewing()) return;
        const request = ++runRequest;
        let rendered = false;
        log.replaceChildren(make('li','session-muted','正在读取…'));
        try {
          const data = await this.fetch('/schedules/runs',{params:{task,job:job.id}});
          if (!viewing() || request !== runRequest) return;
          log.replaceChildren(...data.runs.map(run => make('li',run.status === 'failed' ? 'session-error' : null,
            [dateLabel(run.scheduledFor),scheduleRunStatuses[run.status],run.detail].filter(Boolean).join(' · '))));
          if (!data.runs.length) log.append(make('li','session-muted','暂无运行记录。'));
          rendered = true;
          if (!data.unread?.length || document.hidden) return;
          const result = await this.fetch('/schedules/runs/viewed',{body:{task,job:job.id,runs:data.unread}});
          if (this.csrf !== grant) return;
          this.applyScheduleSummary(task,result.summary);
          unread.hidden = !result.remaining;
          if (viewing() && request === runRequest && result.remaining) {
            const item = make('li');
            item.append(button('查看更多失败记录',() => void loadRuns(),'session-more'));
            log.append(item);
          }
        } catch (error) {
          if (!viewing() || request !== runRequest) return;
          if (rendered) feedback.textContent = error.message;
          else log.replaceChildren(make('li','session-error',error.message));
        }
      };
      runs.ontoggle = () => { if (runs.open) void loadRuns(); };
      row.append(actions,feedback,runs); return row;
    }
    applyScheduleSummary(task,summary) {
      if (!summary || this.task?.id !== task) return;
      this.task.scheduleSummary = summary;
      this.renderScheduleState();
    }
    renderScheduleState() {
      const summary = !this.newDraft && !this.selecting && this.task?.scheduleSummary;
      const count = summary?.count || 0, failed = Boolean(summary?.unreadFailure);
      const state = failed ? 'failed' : count ? 'scheduled' : '';
      if (this.schedule.dataset.state !== state) this.schedule.dataset.state = state;
      labelButton(this.schedule,'定时任务'+(count ? ` · ${count} 个已启用` : '')+(failed ? ' · 有未查看的失败' : ''));
    }
    scheduleForm(job,prompt,attachments,current,saveSchedule,cancel) {
      const form = make('form','session-schedule-form'), fields = make('div','session-schedule-fields');
      const name = make('input'), frequency = make('select'), date = make('input'), cron = make('input'), timeZone = make('input'), end = make('input');
      timeZone.value = job?.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone; timeZone.required = true;
      date.type = end.type = 'datetime-local';
      const initialTime = job?.at ?? job?.startsAt ?? job?.nextRunAt;
      if (initialTime !== undefined) date.value = localDateTime(new Date(initialTime),timeZone.value);
      if (job?.endsAt) end.value = localDateTime(new Date(job.endsAt),timeZone.value);
      const initialFrequency = !job?.cron ? 'once' :
        scheduleOptions.find(([type]) => date.value && scheduleRule(type,date.value) === job.cron)?.[0] || 'cron';
      if (initialFrequency === 'cron' && !job.startsAt) date.value = '';
      name.placeholder = '定时任务';
      name.value = scheduleTitle(job?.name || prompt.split('\n')[0] || (attachments[0] && attachmentName(attachments[0])) || '');
      name.oninput = name.oncompositionend = event => {
        if (!event.isComposing && name.value.length > 20) {
          const value = scheduleTitle(name.value);
          if (name.value !== value) name.value = value;
        }
      };
      for (const [value,label] of scheduleOptions) {
        const option = make('option',null,label); option.value = value; option.selected = value === initialFrequency; frequency.append(option);
      }
      cron.value = job?.cron || ''; cron.maxLength = 120; cron.placeholder = '0 9 * * 1-5';
      if (job) {
        const info = [scheduleStatuses[job.status] || job.status];
        if (job.at) info.push('原执行时间 '+date.value.replace('T',' '));
        else if (job.nextRunAt) info.push('下次执行 '+localDateTime(job.nextRunAt,timeZone.value).replace('T',' '));
        form.append(make('div','session-muted',info.join(' · ')));
      }
      let message;
      fields.classList.add('session-schedule-basics');
      form.append(fields); this.dialogField(fields,'名称',name); this.dialogField(fields,'频率',frequency);
      const timing = make('div','session-schedule-timing'), caption = make('div','session-schedule-caption');
      const zoneLabel = make('span','session-muted'), presets = make('div','session-schedule-presets');
      presets.setAttribute('role','group'); presets.setAttribute('aria-label','执行时间');
      caption.append(make('span',null,'执行时间'),zoneLabel); timing.append(caption,presets); form.append(timing);
      const timeRow = make('div','session-schedule-time'), stepper = make('div','session-schedule-stepper');
      const hoursInput = make('input'), unit = make('span'), hint = make('span','session-error');
      hoursInput.type = 'number'; hoursInput.inputMode = 'numeric'; hoursInput.step = '1';
      hoursInput.setAttribute('aria-label','延迟小时数');
      // A fixed date stays put as time passes. Relative delays start when the user saves.
      let exact = Boolean(job?.cron || (job?.at && Date.parse(job.at) > Date.now())), delay = 5*60;
      let fixedTime = initialTime;
      const readTime = (field,original) => {
        const zone = timeZone.value.trim();
        if (original !== undefined && localDateTime(new Date(original),zone) === field.value) return new Date(original);
        return scheduleDate(field.value,zone);
      };
      const executionTime = delay => {
        if (!Number.isInteger(delay) || delay < 1) throw new Error('请输入正整数小时数。');
        const time = new Date(Date.now()+delay*60_000);
        if (!Number.isFinite(time.getTime()) || time.getUTCFullYear() > 9999) throw new Error('执行时间超出范围。');
        return time;
      };
      const adjust = step => {
        if (step < 0 && minus.disabled) return;
        if (exact && date.value) {
          try {
            const shifted = new Date(readTime(date,fixedTime).getTime()+step*3_600_000);
            if (shifted.getUTCFullYear() > 9999) throw new Error('执行时间超出范围。');
            date.value = localDateTime(shifted,timeZone.value.trim());
            fixedTime = shifted;
          } catch (error) { setText(hint,error.message); return; }
        } else {
          exact = false;
          delay += step*60;
        }
        form.updateTimeHint();
      };
      const minus = iconButton('减少 1 小时','M5 12h14',null,() => adjust(-1));
      const plus = iconButton('增加 1 小时','M5 12h14M12 5v14',null,() => adjust(1));
      const value = make('label'); value.append(hoursInput,unit);
      stepper.append(minus,value,plus); timeRow.append(stepper); this.dialogField(timeRow,'指定时间',date);
      form.append(timeRow,hint); this.dialogField(form,'Cron 表达式（五段）',cron);
      if (job) {
        message = make('textarea'); message.rows = 3; message.maxLength = 24_000; message.value = job.prompt || '';
        this.dialogField(form,'Prompt',message);
      } else if (prompt) form.append(make('p','session-schedule-preview',prompt));
      const names = job ? [...(job.images ? [`${job.images} 张图片`] : []),...(job.files || []),...(job.quotes ? [`${job.quotes} 条引用或批注`] : []),...(job.skills || []).map(name => '$'+name)]
        : attachments.map(attachmentName);
      if (names.length) form.append(make('div','session-muted session-schedule-attachments',names.join(' · ')));
      const advanced = make('details','session-schedule-advanced'), settings = make('div','session-schedule-fields');
      advanced.append(make('summary',null,'高级设置'),settings);
      const maxDelay = make('input'), catchUp = make('input');
      for (const [input,min,value] of [[maxDelay,1,job?.maxDelayMinutes ?? 60],[catchUp,0,job?.catchUpMinutes ?? 0]]) {
        input.type = 'number'; input.min = String(min); input.max = '10080'; input.value = String(value); input.required = true;
      }
      this.dialogField(settings,'时区（IANA）',timeZone); this.dialogField(settings,'结束时间（可选）',end);
      this.dialogField(settings,'最长等待（分钟）',maxDelay); this.dialogField(settings,'补跑窗口（分钟，0 为跳过）',catchUp);
      form.append(advanced);
      form.updateTimeHint = () => {
        setText(hint,'');
        if (hoursInput.disabled) return;
        try {
          if (exact) {
            delay = date.value ? Math.ceil((readTime(date,fixedTime).getTime()-Date.now())/60_000) : 0;
            if (date.value && delay <= 0) setText(hint,'请选择未来的执行时间。');
          } else {
            const next = delay ? localDateTime(executionTime(delay),timeZone.value.trim()) : '';
            if (date.value !== next) date.value = next;
          }
        } catch (error) {
          if (exact) delay = 0;
          else date.value = '';
          setText(hint,error instanceof RangeError ? '请检查时区' : error.message);
        }
        const hours = delay > 0 ? String(Math.floor(delay/60)) : '';
        if (hoursInput.value !== hours) hoursInput.value = hours;
        const minutes = delay > 0 ? delay%60 : 0;
        hoursInput.min = minutes ? '0' : '1';
        setText(unit,minutes ? `小时 ${minutes} 分钟后` : '小时后');
        minus.disabled = delay <= 60;
        for (const preset of presets.children) {
          const minutes = Number(preset.dataset.minutes);
          preset.setAttribute('aria-pressed',String(minutes ? !exact && minutes === delay : exact));
        }
      };
      const syncFields = () => {
        const once = frequency.value === 'once', custom = frequency.value === 'cron';
        timing.hidden = hoursInput.disabled = stepper.hidden = !once;
        setText(zoneLabel,timeZone.value.trim());
        date.required = !custom;
        const label = date.parentElement.firstElementChild;
        label.hidden = once;
        label.textContent = `${once ? '指定时间' : '开始时间'}（${timeZone.value.trim()}）`;
        date.setAttribute('aria-label',label.textContent);
        cron.required = custom; cron.parentElement.hidden = !custom; end.parentElement.hidden = once;
        form.updateTimeHint();
      };
      for (const [minutes,label] of scheduleTimes) {
        const preset = button(label,() => {
          exact = !minutes;
          if (minutes) delay = minutes;
          form.updateTimeHint();
          if (exact) date.focus();
        });
        preset.dataset.minutes = String(minutes); presets.append(preset);
      }
      hoursInput.oninput = () => {
        if (hoursInput.value && !/^\d+$/u.test(hoursInput.value)) {
          form.updateTimeHint();
          return;
        }
        exact = false;
        delay = Number(hoursInput.value)*60;
        form.updateTimeHint();
      };
      hoursInput.onkeydown = event => {
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
        event.preventDefault(); adjust(event.key === 'ArrowUp' ? 1 : -1);
      };
      date.oninput = date.onchange = () => { exact = true; form.updateTimeHint(); };
      frequency.onchange = timeZone.oninput = syncFields; syncFields();
      const actions = make('div','session-schedule-actions'), feedback = make('div','session-muted'); feedback.setAttribute('role','status');
      const submit = button(job?.status === 'draft' || job?.status === 'completed' ? '保存并启用' : job ? '保存设置' : '创建定时任务',undefined,'session-primary'); submit.type = 'submit';
      if (job) actions.append(button('取消编辑',cancel,'session-quiet'));
      actions.append(submit); form.append(actions,feedback);
      let sent, request, relativeTime;
      form.onsubmit = async event => {
        event.preventDefault(); if (!current() || submit.disabled) return;
        const timeZoneName = timeZone.value.trim(), type = frequency.value;
        try {
          if (!timeZoneName) throw new Error('请输入时区。');
          const relative = type === 'once' && !exact;
          const start = !relative && date.value ? readTime(date,fixedTime) : undefined;
          const timing = {};
          if (type === 'once' && !relative) {
            if (!start || start.getTime() <= Date.now()) throw new Error('请选择未来的执行时间。');
            timing.at = start.toISOString();
          } else if (type !== 'once') {
            timing.cron = type === 'cron' ? cron.value.trim() : scheduleRule(type,date.value);
            const inferred = job?.cron && !job.startsAt && start?.getTime() === job.nextRunAt;
            if (start && !inferred) timing.startsAt = start.toISOString();
            if (end.value) timing.endsAt = readTime(end,job?.endsAt).toISOString();
          }
          const schedule = { name:scheduleTitle(name.value.trim()) || '定时任务',prompt:message ? message.value.trim() : prompt,timeZone:timeZoneName,
            maxDelayMinutes:Number(maxDelay.value),catchUpMinutes:Number(catchUp.value),...timing };
          // Retries of a relative schedule must reuse both the request ID and its absolute time.
          const next = JSON.stringify([schedule,relative ? delay : 0]);
          if (sent !== next) {
            if (relative) relativeTime = executionTime(delay).toISOString();
            sent = next; request = uuid();
          }
          if (relative) schedule.at = relativeTime;
          submit.disabled = true; feedback.textContent = '';
          await saveSchedule(schedule,request);
        } catch (error) { if (current()) feedback.textContent = error.message; }
        finally { submit.disabled = false; }
      };
      return form;
    }
    focusComposer(fallback) {
      const available = !narrowWorkspaceLayout() && !this.composer.hidden && !this.input.disabled && this.input.checkVisibility?.() !== false;
      (available ? this.input : fallback)?.focus({preventScroll:true});
    }
    dismissComposerKeyboard() {
      if (narrowWorkspaceLayout() && document.activeElement === this.input) this.input.blur();
    }
    openNewTask(restored,{showChat = true} = {}) {
      if (!this.csrf) return;
      this.agentClone = undefined;
      this.clearChatMotion();
      this.app.annotations?.cancel();
      if (this.selecting) this.cancelSelection();
      this.completions.close();
      const task = this.task, resume = this.newDraft || restored || this.parkedDrafts.get(task?.id);
      this.newDraft = resume || {
        id:uuid(),request:uuid(),text:'',sourceTask:task?.id,directory:task?.project.root || this.app.filesPanel?.projectRoot || undefined,
        agent:task?.agent,provider:task?.provider,model:task?.model,context:task?.context,thinking:task?.thinking,permissions:task?.permissions,
      };
      const draft = this.newDraft;
      this.parkedDrafts.delete(draft.sourceTask);
      if (resume) void this.restoreDraftFiles(draft.id);
      this.refreshStashes();
      this.setChatError('');
      this.input.value = draft.text; this.noticeImages(''); this.updateDraftView();
      if (showChat) {
        this.app.navigate(() => { this.app.selectPane('chat'); this.app.applyLayout(); });
      } else this.app.applyLayout();
      if (showChat || !document.activeElement || document.activeElement === document.body) this.focusComposer();
      if (draft.agents) return;
      const grant = this.csrf;
      void this.fetch('/task-agents').then(data => {
        if (this.csrf !== grant || (this.newDraft !== draft && this.parkedDrafts.get(draft.sourceTask) !== draft)) return;
        draft.agents = data.agents.filter(agent => !draft.ephemeral || agent.capabilities?.temporary !== false);
        if (!draft.agents.some(agent=>agent.name === draft.agent)) {
          const agent = draft.agents.find(item=>item.name === data.defaultAgent) ?? draft.agents[0];
          Object.assign(draft,{agent:agent?.name,provider:undefined,model:undefined,context:undefined,thinking:undefined,permissions:undefined,request:uuid()});
        }
        if (this.newDraft === draft) { this.updateDraftView(); if (!draft.agent) this.setChatError(draft.ephemeral ? '未配置支持临时任务的 Agent。' : '未配置支持 Workspace 的 Agent。'); }
      }).catch(error => { if (this.newDraft === draft && this.csrf === grant) this.setChatError(error.message); });
    }
    leaveDraft(discard = false) {
      const draft = this.newDraft;
      if (!draft) return;
      this.app.annotations?.cancel();
      draft.text = this.input.value; this.newDraft = undefined;
      if (discard) { this.clipboardPastes.delete(draft.id); this.stashes.delete(draft.id); this.replaceImages(draft.id,[]); }
      else this.parkedDrafts.set(draft.sourceTask,draft);
      this.closeSettingsMenu();
      this.input.value = this.task ? this.draft(this.task.id) : '';
      this.noticeImages(''); this.setChatError(''); this.updateDraftView();
      this.app.applyLayout();
    }
    saveNewTaskDraft() {
      const drafts = [...this.parkedDrafts.values()].filter(draft => !draft.ephemeral);
      if (this.newDraft && !this.newDraft.ephemeral) drafts.push(this.newDraft);
      if (drafts.length) {
        this.newDraftSaved = save(this.newDraftKey,{active:(this.newDraft ?? this.resumeNewDraft)?.id,
          drafts:drafts.map(({id,request,text,sourceTask,directory,additionalDirectories,agent,provider,model,context,thinking,permissions,creationTitle,directoryPrompt,filesCollapsed,transferred,createdId}) =>
            ({id,request,text,sourceTask,directory,additionalDirectories,agent,provider,model,context,thinking,permissions,creationTitle,directoryPrompt,filesCollapsed,transferred,createdId}))},'sessionStorage');
      } else if (this.newDraftSaved) {
        this.newDraftSaved = false;
        save(this.newDraftKey,null,'sessionStorage');
      }
      platform.drafts?.changed();
    }
    hideWelcome() {
      if (this.welcome) this.pet?.setHome(null,Boolean(this.newDraft?.sending));
      clearTimeout(this.welcomeTimer);
      this.welcomeRequest?.abort(); this.welcomeRequest = undefined;
      this.welcome?.remove(); this.welcome = undefined;
    }
    showWelcome() {
      if (this.welcome) return;
      const content = createWelcome();
      this.welcome = content.welcome;
      this.body.after(this.welcome);
      if (this.pet?.node) this.pet.setHome(content.art,false,content.fallback);
      else content.fallback();
      const controller = this.welcomeRequest = new AbortController();
      const refresh = async () => {
        // Greetings are optional and must never block the composer.
        const stats = await this.fetch('/home-stats',{signal:controller.signal,timeout:3500}).catch(() => undefined);
        if (controller.signal.aborted) return;
        updateWelcome(this.app,content,stats);
        const now = new Date(), next = new Date(now);
        next.setHours(now.getHours()+1,0,0,0);
        this.welcomeTimer = setTimeout(refresh,next-now);
      };
      void refresh();
    }
    updateDraftView() {
      const draft = this.newDraft, submission = draft?.sending;
      this.saveNewTaskDraft();
      this.chat.toggleAttribute('data-draft',Boolean(draft));
      this.body.hidden = Boolean(draft && !submission);
      if (draft && !submission) this.showWelcome(); else this.hideWelcome();
      this.composer.hidden = Boolean(submission);
      this.draftPreview.hidden = !submission;
      if (!submission) this.draftPreview.replaceChildren();
      else if (!this.draftPreview.firstElementChild) {
        submission.prompt = this.outgoingRow(submission.message,undefined,false);
        this.draftPreview.append(submission.prompt.node,this.pendingOutput(submission.label));
      } else setText(this.draftPreview.lastElementChild,submission.label);
      this.updatePlan(this.headPlan);
      this.draftTools.hidden = !draft;
      this.draftTools.replaceChildren();
      if (draft) {
        const extra = draft.additionalDirectories || [];
        const group = make('div','session-draft-directory');
        const project = button('',() => this.openDraftProject(draft),'session-draft-project');
        const name = draft.directory ? draftProjectChoices(this.projects,draft).get(projectKey(draft.directory)).label : '选择项目目录';
        project.setAttribute('aria-haspopup','dialog');
        project.append(this.app.createIcon('folder'),make('span','session-project-name',name));
        if (draft.directory) project.dataset.tooltip = draft.directory;
        if (extra.length) {
          project.append(make('span','session-project-extra',' +'+extra.length));
          project.dataset.tooltipDetail = '附加目录\n'+extra.join('\n');
        }
        project.append(this.app.createIcon('chevronDown'));
        project.disabled = Boolean(draft.sending);
        group.append(project);
        if (draft.directory) {
          const clear = iconButton('清除项目','M6 6l12 12M18 6 6 18','session-clear-project',() => {
            draft.directory = draft.additionalDirectories = undefined; draft.request = uuid(); this.updateDraftView();
          });
          clear.disabled = project.disabled; group.append(clear);
        }
        const temporary = button('临时任务',() => {
          if (this.serverStashes) {
            if (this.stashes.get(draft.id)?.some(entry => !entry.saved)) {
              this.noticeImages('请等待暂存草稿保存完成，或先取回草稿。'); return;
            }
            this.stashes.delete(draft.id);
          }
          draft.ephemeral = !draft.ephemeral;
          draft.request = uuid();
          temporary.setAttribute('aria-pressed',String(draft.ephemeral));
          this.saveNewTaskDraft();
          void this.persistDraftFiles(draft.id);
          this.refreshStashes();
          this.updateComposer();
          this.renderChatHeader();
        },'session-draft-temporary');
        const toggle = make('span','session-temporary-switch');
        toggle.setAttribute('aria-hidden','true');
        temporary.append(toggle);
        temporary.dataset.tooltip = temporaryHelp;
        temporary.setAttribute('aria-description',temporaryHelp);
        temporary.setAttribute('aria-pressed',String(Boolean(draft.ephemeral)));
        temporary.disabled = project.disabled;
        const cancel = button('取消草稿',() => this.leaveDraft(true),'session-quiet'); cancel.disabled = project.disabled;
        this.draftTools.append(group,temporary,cancel);
      }
      displayTarget(this,draft);
      this.renderChatHeader(); this.updateComposer();
    }
    openDraftProject(draft) {
      if (draft.sending) return;
      const dialog = this.createDialog('选择项目目录',this.chat);
      dialog.classList.add('session-project-dialog');
      const form = make('form'), pathRow = make('div','session-project-path');
      const selected = new Map(), choices = draftProjectChoices(this.projects,draft);
      for (const root of [draft.directory,...(draft.additionalDirectories || [])]) {
        if (root) selected.set(projectKey(root),root);
      }
      const add = iconButton('添加目录','M12 5v14M5 12h14','session-project-add',() => addPath());
      add.dataset.tooltip = '添加目录';
      const pathValue = () => input.value.trim().replace(/^"(.+)"$/u,'$1');
      const updateAdd = () => { add.disabled = !pathValue() || selected.has(projectKey(pathValue())); };
      const {address,input,setPath,dismiss} = this.app.filesPanel.createProjectAddress(
        (address,page,signal) => this.fetch('/project-directories',{body:{address,page},signal}),updateAdd);
      pathRow.append(address,add);
      const projects = make('div','session-project-choices');
      const count = make('span','session-project-count-label');
      count.setAttribute('aria-live','polite');
      dialog.querySelector('h2').after(count);
      const applySelection = () => {
        if (this.newDraft !== draft || draft.sending) return;
        const [directory,...extra] = selected.values();
        draft.directory = directory; draft.additionalDirectories = extra.length ? extra : undefined;
        draft.request = uuid(); this.setChatError(''); this.updateDraftView();
      };
      const refresh = () => {
        const primary = selected.keys().next().value;
        for (const [key,{choice,mark}] of choices) {
          const active = selected.has(key), main = key === primary;
          choice.setAttribute('aria-pressed',String(active));
          mark.hidden = !active; mark.textContent = main ? '主' : active ? '✓' : '';
          mark.classList.toggle('primary',main);
          choice.dataset.tooltipDetail = main
            ? '主目录，任务默认在这里执行。'+(selected.size > 1 ? '点击取消，由下一个已选目录接替。' : '再次点击取消选择。')
            : active ? '附加目录，点击取消选择。' : '点击选择，最先选中的目录为主目录。';
        }
        count.textContent = selected.size ? '已选 '+selected.size : '可多选';
        updateAdd();
      };
      for (const [key,item] of choices) {
        const {root,label} = item;
        const choice = button('',() => {
          if (selected.delete(key)) {
            if (pathValue() && projectKey(pathValue()) === key) setPath(selected.values().next().value || '');
          } else {
            selected.set(key,root);
            if (!pathValue()) setPath(root);
          }
          refresh(); applySelection();
        });
        const mark = make('span','session-project-mark');
        choice.dataset.tooltip = root;
        choice.append(make('span','session-project-name',label),mark);
        item.choice = choice; item.mark = mark; projects.append(choice);
      }
      const addPath = () => {
        const root = pathValue();
        if (!root || selected.has(projectKey(root))) return;
        selected.set(projectKey(root),root);
        applySelection(); dialog.close();
      };
      input.onkeydown = event => {
        if (event.key === 'Enter' && !event.isComposing && input.value.trim()) { event.preventDefault(); addPath(); }
      };
      form.append(pathRow,projects); dialog.append(form);
      refresh();
      form.onsubmit = event => { event.preventDefault(); addPath(); };
      dialog.addEventListener('close',() => {
        dismiss(); dialog.remove();
        if (this.newDraft === draft && document.activeElement === document.body) {
          this.draftTools.querySelector('.session-draft-project')?.focus({preventScroll:true});
        }
      },{once:true});
      dialog.showModal(); setPath(draft.directory || '');
      if (!input.hidden) input.focus();
    }
    listParams() {
      const q = this.search.value.trim();
      return q ? {q,...this.taskFilters.params()} : {q,archived:this.filter.value === 'archived'?'1':undefined};
    }
    async loadGroups(refresh = false, more = false) {
      if (!this.csrf || this.disposed) return;
      const params = this.listParams();
      if (Boolean(params.q) !== this.showingResults) {
        this.switchTaskView(Boolean(params.q));
        if (!params.q && this.groupPending) return;
        refresh = !params.q;
        more = false;
      }
      if (refresh && this.groupPending) { this.groupRefresh = true; return; }
      clearTimeout(this.catalogueTimer);
      this.catalogueTimer = undefined;
      this.groupRequest?.abort(); const controller = this.groupRequest = new AbortController();
      this.groupPending = true;
      const last = more ? this.projectAfter : undefined;
      if (params.q && !refresh && !more) {
        this.lastSearchQuery = params.q;
        this.taskMatchCount.textContent = '';
        this.searchDepth = 2;
      }
      if (!refresh) this.listNote.replaceChildren(make('span',null,params.q?'正在搜索…':'正在加载项目…'));
      try {
        let partial = false;
        const showResults = data => {
          if (controller.signal.aborted || !this.csrf) return;
          if (!partial) {
            this.projectList.replaceChildren(); this.projects.clear();
            partial = true;
          }
          for (const [index,group] of data.groups.entries()) {
            let view = this.projects.get(group.id);
            if (!view) { view = this.createGroup(group); this.projects.set(group.id,view); }
            const before = this.projectList.children[index];
            if (before !== view.node) this.projectList.insertBefore(view.node,before);
            view.streaming = true;
            view.count.textContent = String(group.count);
            view.items = group.items;
            this.renderTaskRows(view,view.items);
          }
        };
        const readPage = after => this.fetch('/tasks',{params:{...params,after,recent:this.recentView.showAll ? 'all' : undefined},
          signal:controller.signal,onResults:params.q && !refresh && !more ? showResults : undefined});
        const data = await readPage(last);
        while (refresh && data.more && data.groups.length && data.groups.length < this.projects.size) {
          const page = await readPage(data.groups.at(-1).id);
          if (!page.groups.length) break;
          data.groups.push(...page.groups);
          data.more = page.more;
        }
        if (controller.signal.aborted || !this.csrf) return;
        this.projectAfter = data.groups.at(-1)?.id;
        this.listNote.replaceChildren();
        if (!params.q) this.renderRecentTaskRows(data.recent ?? [],Boolean(data.recentMore));
        if (!refresh && !more && !partial) { this.projectList.replaceChildren(); this.projects.clear(); }
        const ids = new Set(data.groups.map(group => group.id));
        if (refresh || partial) for (const [id,view] of this.projects) if (!ids.has(id)) { view.node.remove(); this.projects.delete(id); }
        for (const [index,group] of data.groups.entries()) {
          let view = this.projects.get(group.id);
          if (!view) { view = this.createGroup(group); this.projects.set(group.id,view); }
          const before = this.projectList.children[index];
          if (params.q && !more && before !== view.node) this.projectList.insertBefore(view.node,before);
          const wasStreaming = view.streaming;
          view.streaming = false;
          view.title.textContent = group.name; view.count.textContent = String(group.count);
          view.summary.dataset.tooltip = group.root || group.name;
          if (params.q && group.items && view.pages === 1) {
            const signature = JSON.stringify([group.items,group.count]);
            if (!wasStreaming && signature === view.signature) continue;
            view.signature = signature;
            view.items = group.items;
            view.after = group.items.at(-1)?.id;
            this.renderTaskRows(view,view.items);
            if (group.count > group.items.length) view.rows.append(button('更多任务',() => this.loadGroup(view,true),'session-more'));
          } else if (view.node.open) void this.loadGroup(view,false,refresh || partial);
        }
        this.groupMore?.remove();
        if (params.q) this.taskMatchCount.textContent = data.taskCount == null ? '' : data.taskCount+' 个任务';
        if (data.more) { this.groupMore = button('更多项目',() => this.loadGroups(false,true),'session-more'); this.projectList.append(this.groupMore); }
        if (data.syncing || data.indexing) {
          this.listNote.textContent = this.searchStatus(data);
          this.catalogueTimer = setTimeout(() => void this.loadGroups(true),1500);
        } else if (data.partial) {
          this.listNote.textContent = this.searchStatus(data);
        } else if (data.unavailableAgents?.length) {
          this.listNote.textContent = data.unavailableAgents.join('、')+' 的会话暂未完整同步，稍后自动重试。';
        } else if (!this.projects.size) this.listNote.textContent = params.q ? '没有匹配的任务。' : '暂无'+(params.archived?'已归档':'未归档')+'任务。';
      } catch (error) {
        if (!controller.signal.aborted && this.csrf) this.listNote.replaceChildren(make('span','session-error',refresh?'任务列表暂未更新。':error.message),button('重试',() => this.loadGroups(),'session-quiet'));
      } finally {
        if (this.groupRequest === controller) {
          this.groupPending = false;
          if (this.groupRefresh) { this.groupRefresh = false; void this.loadGroups(true); }
        }
      }
    }
    stableProjectTaskOrder(view,items,params) {
      if (params.q) return items;
      // Retain the order of surviving rows, leaving new arrivals in their server-ranked slots.
      const key = JSON.stringify([params.archived,view.group?.id]);
      const previous = this.taskOrders.get(key);
      if (previous?.length) {
        const incoming = new Map(items.map(item => [item.id,item]));
        const retained = previous.filter(id => incoming.has(id));
        const known = new Set(retained);
        let index = 0;
        items = items.map(item => known.has(item.id) ? incoming.get(retained[index++]) : item);
      }
      this.taskOrders.set(key,items.map(item => item.id));
      return items;
    }
    renderRecentTaskRows(items,hasMore) {
      desktopRecent(items);
      const view = this.recentView;
      if (this.taskRename?.view === view && this.taskRename.row.isConnected) return;
      const signature = JSON.stringify([items,hasMore]);
      if (view.signature === signature) return;
      const active = document.activeElement;
      const focused = active && view.rows.contains(active) ? active.dataset.sessionTask : undefined;
      const previous = view.items, scroll = view.rows.scrollTop;
      view.items = items; view.signature = signature; view.hasMore = hasMore;
      const rows = this.renderTaskRows(view,items);
      if (scroll) view.rows.scrollTop = scroll;
      view.node.hidden = !items.length;
      view.more.hidden = view.rows.hidden || !hasMore;
      if (active === view.more) {
        if (view.node.hidden) this.search.focus({preventScroll:true});
        else if (!view.more.hidden) view.more.focus({preventScroll:true});
        else {
          const known = new Set(previous.map(item => item.id));
          const next = rows.find(row => !known.has(row.dataset.sessionTask));
          (next ?? view.toggle).focus({preventScroll:true});
          if (next) view.rows.scrollTop = next.getBoundingClientRect().bottom - view.rows.firstElementChild.getBoundingClientRect().top - view.rows.clientHeight;
        }
      }
      if (focused) {
        const replacement = [...view.rows.querySelectorAll('button[data-session-task]'), ...this.groupList.querySelectorAll('button[data-session-task]')]
          .find(node => node.dataset.sessionTask === focused && !node.closest('[hidden],details:not([open])'));
        (replacement ?? this.search).focus({preventScroll:true});
      }
    }
    createGroup(group) {
      const node = make('details','session-project'), summary = make('summary'), title = make('span','session-project-title',group.name), count = make('span','session-project-count'), rows = make('div','session-task-rows');
      const view = {node,summary,title,count,rows,group,items:[],pages:1,sequence:0};
      summary.append(title,count); node.append(summary,rows); this.projectList.append(node);
      const searching = this.showingResults;
      node.open = searching ? this.searchDepth >= 1 :
        this.openGroups.has(group.id) || this.task?.project.id === group.id || this.projects.size === 0;
      node.ontoggle = () => {
        if (searching || !node.isConnected) return;
        if (node.open) { this.openGroups.add(group.id); void this.loadGroup(view,false,Boolean(view.signature)); }
        else this.openGroups.delete(group.id);
        if (!this.search.value) save('agentbot-workspace-groups',[...this.openGroups].slice(-100));
      };
      return view;
    }
    async loadGroup(view, more = false, refresh = false) {
      if (!this.csrf || view.streaming) return;
      if (this.taskRename?.view === view && this.taskRename.row.isConnected) return;
      if (view.loading) { if (refresh) view.refresh = true; return; }
      view.loading = true; view.refresh = false;
      const sequence = ++view.sequence, params = this.listParams();
      if (!refresh && !more) view.rows.replaceChildren(make('div','session-list-note','加载任务…'));
      try {
        const readPage = after => this.fetch('/tasks',{params:{...params,project:view.group.id,after}});
        let {items,more:hasMore} = await readPage(more ? view.after : undefined);
        const current = () => view.node.isConnected && sequence === view.sequence && Boolean(this.csrf);
        const pages = refresh ? view.pages : 1;
        for (let page = 1; page < pages && current() && hasMore && items.length; page++) {
          const next = await readPage(items.at(-1).id);
          const merged = [...new Map([...items,...next.items].map(item => [item.id,item])).values()];
          if (merged.length === items.length) break;
          items = merged; hasMore = next.more;
        }
        if (!current() || this.taskRename?.view === view && this.taskRename.row.isConnected) return;
        const selected = this.task;
        const external = selected?.external && items.find(item => item.external && item.id === selected.id);
        if (external && (external.updatedAt !== selected.updatedAt || external.status !== selected.status
          || external.promptPreview != null && external.promptPreview !== selected.promptPreview)) {
          this.taskPages.delete(selected.id);
          void this.refreshConversation(false,{anchor:null});
        }
        // Pagination follows the server's order even when the visible last task differs.
        view.after = items.at(-1)?.id;
        if (more) {
          items = [...new Map([...view.items,...items].map(item => [item.id,item])).values()];
          if (items.length > view.items.length) view.pages++;
        } else if (!refresh) view.pages = 1;
        items = this.stableProjectTaskOrder(view,items,params);
        const signature = JSON.stringify([items,hasMore]);
        if (signature !== view.signature) {
          const active = document.activeElement;
          const focused = active && view.rows.contains(active) ? active.dataset.sessionTask : undefined;
          view.items = items; view.signature = signature;
          this.renderTaskRows(view,items);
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
    renderTaskRows(view,items) {
      // Keep running dots connected so live updates and reordering preserve their animation.
      const ids = new Set(items.map(item => item.id)), existing = new Map();
      for (const row of [...view.rows.children]) {
        if (row === view.more) continue;
        if (ids.has(row.dataset.sessionTask)) existing.set(row.dataset.sessionTask,row);
        else row.remove();
      }
      let next = view.rows.firstElementChild;
      return items.map(item => {
        let row = existing.get(item.id);
        if (row) row.updateTask(item);
        else row = this.taskButton(item,view);
        if (row !== next) {
          if (!row.isConnected) view.rows.insertBefore(row,next);
          else if (typeof view.rows.moveBefore === 'function') view.rows.moveBefore(row,next);
          else {
            const start = taskPulseStart(row);
            view.rows.insertBefore(row,next);
            restoreTaskPulse(row,start);
          }
        }
        next = row.nextElementSibling;
        if (item.matches?.length > 1) {
          const group = make('details','session-search-hits');
          const summary = make('summary','',item.matches.length+' 条匹配');
          group.append(summary);
          const populate = () => {
            if (!group.open || group.childElementCount > 1) return;
            let count = 0;
            const more = button('更多匹配',() => append(),'session-more');
            const append = () => {
              more.remove();
              for (const match of item.matches.slice(count,count+20)) {
                const text = this.matchPreview(match);
                const hit = button(text,event => this.chooseResult({...item,match},event?.timeStamp),'session-search-hit');
                hit.title = text;
                group.append(hit);
                count++;
              }
              if (count < item.matches.length) group.append(more);
            };
            append();
          };
          group.open = row.expandedHits ?? (this.searchDepth === 2);
          group.ontoggle = () => { row.expandedHits = group.open; populate(); };
          view.rows.insertBefore(group,next);
          populate();
        }
        return row;
      });
    }
    searchStatus(result) {
      if (result.indexing) {
        const {done,total} = result.indexing;
        return '正在索引历史对话'+(total ? '（'+done+'/'+total+'）' : '…');
      }
      if (result.syncing) return '正在同步 App Server 会话…';
      if (result.partial || result.unavailableAgents?.length) return '部分历史对话暂不可用。';
      return '';
    }
    matchPreview(match) {
      return match ? (match.subagents ? '子代理 · ' : '')+(match.row === 'answer' ? '回答：' : '提问：')+match.excerpt : '';
    }
    chooseResult(item,inputTime) {
      const match = item.match;
      if (match?.subagents?.length) return this.chooseSubagentResult(item.id,match,inputTime);
      if (!match?.turn) return this.choose(item.id,{inputTime});
      return this.choose(item.id,{inputTime,position:{chat:{turn:match.turn,offset:0,target:{row:match.row,offset:0}}}});
    }
    async chooseSubagentResult(task,match,inputTime) {
      const position = {chat:{turn:match.parentTurn,offset:0,target:{row:'activity:'+match.subagents[0],offset:0}}};
      await this.choose(task,{inputTime,position});
      const generation = this.generation;
      const current = () => this.task?.id === task && this.generation === generation && !this.disposed;
      let entries = this.turnNodes, parent;
      for (const id of match.subagents) {
        const find = () => [...entries.values()].find(entry => entry.rows.has('activity:'+id));
        let entry = find();
        while (!entry && current() && (parent ? !parent.more.hidden : this.more)) {
          const size = entries.size;
          if (parent) await this.loadSubagent(parent,parent.first);
          else await this.loadOlder();
          if (size === entries.size) break;
          entry = find();
        }
        if (!entry || !current()) return;
        if (!parent) this.revealChatTurn(entry.node);
        parent = entry.rows.get('activity:'+id);
        parent.node.open = true;
        parent.summary.scrollIntoView({block:'nearest'});
        await this.loadSubagent(parent);
        entries = parent.entries;
      }
      while (current() && !entries.has(match.turn) && !parent.more.hidden) {
        const first = parent.first;
        await this.loadSubagent(parent,first);
        if (first === parent.first) break;
      }
      if (!current()) return;
      const target = entries.get(match.turn)?.rows.get(match.row)?.node;
      if (!target) return;
      if (target.localName === 'details') target.open = true;
      this.pendingPosition = this.restoredPosition = undefined;
      target.scrollIntoView({block:'center'});
    }
    taskButton(item,view) {
      const node = button('',event => this.chooseResult(item,event?.timeStamp),'session-task'), title = make('span','session-task-title');
      const dot = make('span','session-dot'); dot.setAttribute('aria-hidden','true');
      const details = make('span','session-task-details'), line = make('span','session-task-line');
      const subtitle = make('span','session-task-subtitle'), subtitleText = make('span','session-task-subtitle-text');
      subtitle.append(subtitleText);
      let subtitleIconName, label, time, updatedLabel;
      line.append(title);
      details.append(line,subtitle);
      node.append(dot,details); node.dataset.sessionTask = item.id;
      node.dataset.tooltipOverflow = '.session-task-title';
      node.updateTask = next => {
        item = next;
        label = item.title || '未命名任务';
        setText(title,label);
        title.toggleAttribute('data-temporary',Boolean(item.ephemeral));
        const updated = new Date(item.updatedAt);
        if (item.updatedAt && Number.isFinite(updated.getTime())) {
          if (!time) { time = make('time','session-task-time'); line.append(time); }
          setText(time,taskDateLabel(updated));
          const iso = updated.toISOString();
          if (time.getAttribute('datetime') !== iso) time.setAttribute('datetime',iso);
          updatedLabel = '更新于 '+taskFullDate.format(updated)+' '+taskClock.format(updated);
        } else {
          time?.remove(); time = undefined;
          updatedLabel = undefined;
        }
        node.updateTaskSubtitle();
      };
      node.updateTaskSubtitle = () => {
        const current = this.task?.id === item.id ? this.task : undefined;
        const state = current?.status ?? item.status;
        const reply = current?.latestReply !== undefined ? current.latestReply : item.latestReply;
        const unread = this.hasUnreadReply(item.id,reply,Math.max(current?.readReplyAt ?? 0,item.readReplyAt ?? 0));
        const progressState = current && state !== 'closed' && !taskProgress[state] && taskProgress[this.headStatus]
          ? this.headStatus : state;
        if (dot.dataset.status !== progressState) dot.dataset.status = progressState;
        dot.toggleAttribute('data-unread',unread && !['starting','running','tool_running'].includes(progressState));
        const prompt = current?.promptPreview === undefined ? item.promptPreview : current.promptPreview;
        const progress = (current ?? item).taskNotification && prompt ? undefined : taskProgress[progressState];
        const queued = this.taskHasQueuedPrompts(item.id,current) ?? item.hasQueuedPrompts;
        const draft = !current && !progress && !queued ? this.taskDraftPreview(item.id) : '';
        const text = item.match ? this.matchPreview(item.match) : progress ? (prompt ? progress+'：'+prompt : progress) : draft ? '草稿：'+draft : prompt || status(state);
        const iconName = item.match ? undefined : progress ? taskStatusIcons[progressState] : draft ? 'draft' : prompt ? undefined : taskStatusIcons[state] ?? 'circle';
        if (subtitleIconName !== iconName) {
          if (subtitleIconName) subtitle.firstElementChild.remove();
          if (iconName) {
            const icon = this.app.createIcon(iconName);
            if (iconName === 'hourglass') icon.classList.add('session-task-hourglass');
            subtitle.prepend(icon);
          }
          subtitleIconName = iconName;
        }
        setText(subtitleText,text);
        subtitleText.hidden = Boolean(item.matches?.length > 1);
        labelButton(node,[label,unread ? '有未读回复' : null,text,!progress && (draft || prompt) ? status(state) : null,item.agent,item.external?(item.codexChat?'外部会话':'外部会话（只读）'):null,updatedLabel].filter(Boolean).join(' · '));
      };
      node.updateTask(item);
      node.oncontextmenu = event => {
        const task = this.annotationTask(), annotations = this.app.annotations;
        const actions = annotations.referenceActions({sessionId:item.remoteId ?? item.id,title:label},task);
        if (!item.external) actions.push(['pencil','重命名',() => this.beginTaskRename(item,view,node)]);
        const current = this.task?.id === item.id ? this.task : undefined;
        const {id,releaseThread,releaseBlocked} = item;
        if ((releaseThread || releaseBlocked === 'busy') && (current?.status ?? item.status) !== 'closed') {
          const queued = this.taskHasQueuedPrompts(id,current) ?? item.hasQueuedPrompts;
          const progress = taskProgress[current?.status ?? item.status];
          const reason = this.releasingTasks.has(id) ? '正在释放…'
            : progress || (releaseBlocked === 'busy' ? '正在执行' : queued ? '消息排队中' : undefined);
          actions.push([createElement(LockOpen,{class:'workspace-icon','aria-hidden':'true'}),'释放会话',
            reason ? undefined : () => void this.releaseTask(id,releaseThread),reason]);
        }
        if (!item.external && item.status !== 'closed') actions.push(['archive','归档',() => void this.archiveTask(item.id)]);
        annotations.showReferenceMenu(event,node,actions);
      };
      if (item.id === this.task?.id) node.setAttribute('aria-current','true'); return node;
    }
    hasUnreadReply(task,reply,readAt = 0) {
      return Boolean(reply && reply.completedAt > Math.max(readAt,this.seenReplies.get(task) ?? 0,
        this.pendingReplyReads.get(task)?.completedAt ?? 0));
    }
    readVisibleReply() {
      const task = this.task, reply = task?.latestReply, body = this.body;
      if (!this.csrf || this.newDraft || document.hidden || document.hasFocus?.() === false || this.chat.hasAttribute('inert') || !body?.clientHeight
        || !this.hasUnreadReply(task?.id,reply,task?.readReplyAt)) return;
      const turn = this.turnNodes.get(reply.id), answer = turn?.rows.get('answer')?.node;
      if (!answer?.isConnected || turn.node.parentElement !== this.timeline || turn.node.hasAttribute('hidden')) return;
      const bounds = answer.getBoundingClientRect(), viewport = body.getBoundingClientRect();
      const height = Math.min(bounds.bottom,viewport.bottom,window.innerHeight) - Math.max(bounds.top,viewport.top,0);
      const width = Math.min(bounds.right,viewport.right,window.innerWidth) - Math.max(bounds.left,viewport.left,0);
      if (width <= 0 || bounds.height <= 0 || height < Math.min(24,bounds.height,body.clientHeight)) return;
      void this.markReplyRead(task.id,reply);
    }
    async markReplyRead(task,reply) {
      const grant = this.csrf;
      this.pendingReplyReads.set(task,reply);
      this.updateTaskSubtitle(task);
      try {
        const {readReplyAt} = await this.fetch('/task-reply/read',{body:{task,turn:reply.id}});
        if (this.csrf === grant && !this.disposed && Number.isFinite(readReplyAt))
          this.seenReplies.set(task,Math.max(this.seenReplies.get(task) ?? 0,readReplyAt));
      } catch { /* Restore the unread indicator so viewing or reconnecting can retry. */ }
      finally {
        if (this.pendingReplyReads.get(task) === reply) {
          this.pendingReplyReads.delete(task);
          if (!this.disposed) this.updateTaskSubtitle(task);
        }
      }
    }
    updateTaskSubtitle(id) {
      for (const row of this.groupList?.querySelectorAll('[data-session-task]') || []) {
        if (row.dataset.sessionTask === id) row.updateTaskSubtitle?.();
      }
    }
    taskHasQueuedPrompts(id,task) {
      if ([...this.messages(id).values()].some(message => queuedMessage(message) && !message.error)) return true;
      if (task?.queued !== undefined || task?.queuedPrompts !== undefined) return Boolean(task.queued || task.queuedPrompts?.length);
    }
    taskDraftPreview(id) {
      const text = draftPreview(this.draft(id));
      if (text) return text;
      const cached = this.draftAttachmentPreviews.get(id);
      if (!temporaryTask(id) && !this.draftAttachmentPreviews.has(id)) {
        const loading = this.draftFiles.read(id).catch(() => undefined).then(record => {
          if (this.disposed || this.draftAttachmentPreviews.get(id) !== loading) return;
          this.updateDraftAttachmentPreview(id,record?.draft ?? noImages);
        });
        this.draftAttachmentPreviews.set(id,loading);
      }
      return typeof cached === 'string' ? cached : '';
    }
    updateDraftAttachmentPreview(id,items) {
      const previous = this.draftAttachmentPreviews.get(id), preview = attachmentDraftPreview(items);
      this.draftAttachmentPreviews.set(id,preview);
      if ((typeof previous === 'string' ? previous : '') !== preview) this.updateTaskSubtitle(id);
    }
    async releaseTask(task,thread) {
      const grant = this.csrf;
      if (!grant || this.releasingTasks.has(task)) return;
      this.releasingTasks.add(task);
      try {
        await this.fetch('/chat-access',{body:{task,action:'release',thread},timeout:30_000});
        if (this.disposed || this.csrf !== grant) return;
        this.app.annotations.showReferenceStatus(undefined,'会话已释放，可在 Codex 中接手');
        if (this.task?.id === task) void this.checkChatAccess();
      } catch (error) {
        if (!this.disposed && this.csrf === grant) this.app.annotations.showReferenceStatus(error.status ? error.message : '无法确认释放结果，请重试。');
      } finally {
        this.releasingTasks.delete(task);
        if (!this.disposed && this.csrf === grant) void this.loadGroups(true);
      }
    }
    async archiveTask(task) {
      const grant = this.csrf;
      if (!grant || this.archivingTasks.has(task)) return;
      this.archivingTasks.add(task);
      this.taskActionError.textContent = '';
      try {
        await this.fetch('/task-archive',{body:{task},timeout:60_000});
        if (this.disposed || this.csrf !== grant) return;
        this.taskPages.delete(task);
        if (this.task?.id === task) {
          this.task.status = 'closed';
          if (!this.newDraft) {
            this.pendingPosition = this.position();
            this.renderConversation();
            void this.refreshConversation(true);
          }
        }
        void this.loadGroups(true);
      } catch (error) {
        if (!this.disposed && this.csrf === grant) {
          const message = error.status ? error.message : '无法确认归档结果，请重试。';
          this.taskActionError.textContent = message;
        }
      } finally { this.archivingTasks.delete(task); }
    }
    beginTaskRename(item,view,node) {
      if (!node.isConnected || this.taskRename?.saving) return;
      if (this.taskRename) this.finishTaskRename(this.taskRename);
      const row = make('div','session-task session-task-editing');
      row.dataset.sessionTask = item.id;
      if (item.id === this.task?.id) row.setAttribute('aria-current','true');
      const start = taskPulseStart(node);
      row.append(...node.childNodes); node.replaceWith(row);
      restoreTaskPulse(row,start);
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
        const saved = await this.fetch('/task-title',{body:{task:edit.item.id,title},timeout:60_000});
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
      const start = taskPulseStart(edit.row);
      const node = this.taskButton(edit.item,edit.view);
      edit.row.replaceWith(node);
      restoreTaskPulse(node,start);
      if (focused) node.focus({preventScroll:true});
      if (edit.view.loading) edit.view.sequence++;
      if (edit.view === this.recentView || this.recentView.items.some(item => item.id === edit.item.id)) void this.loadGroups(true);
      else void this.loadGroup(edit.view,false,true);
    }
    updateSelected() {
      for (const node of this.groupList?.querySelectorAll('[data-session-task]') || []) {
        const selected = node.dataset.sessionTask === this.task?.id;
        if (selected === node.hasAttribute('aria-current')) continue;
        if (selected) node.setAttribute('aria-current','true'); else node.removeAttribute('aria-current');
        node.updateTaskSubtitle?.();
      }
    }
    async choose(taskId, nav = {}) {
      if (this.newDraft && this.newDraft !== nav.sentDraft) this.leaveDraft();
      if (!this.csrf || !taskId) return;
      if (this.task?.id === taskId && !nav.history && !nav.position?.chat?.turn && !this.selecting) {
        const fromList = narrowWorkspaceLayout() && this.app.dataset.pane === 'tasks';
        this.app.navigate(() => this.app.selectPane('chat'),!fromList);
        this.focusComposer();
        this.suggestions.restore();
        return;
      }
      if (this.task?.id !== taskId) { this.closeSentPromptEdit(); this.agentClone = undefined; this.app.annotations?.cancel(); }
      this.selection?.abort(); this.resetNewer(); const controller = this.selection = new AbortController();
      const timing = measureSwitch(nav,controller.signal,this.turns?.length ?? 0,Boolean(this.older?.disabled));
      this.closeSettingsMenu();
      if (this.scheduleDialog?.open) this.scheduleDialog.close();
      const generation = ++this.generation; this.target = taskId; this.selecting = true; this.bufferedTail = undefined; this.refreshing = undefined;
      this.app.dataset.taskPending = 'true';
      const position = nav.position?.chat || (nav.href ? this.app.chatPositionFromUrl(nav.href) : this.app.savedSessionChat(taskId));
      const anchor = position?.turn;
      const cached = this.taskPages.get(taskId);
      const warm = !nav.sentDraft && cached?.anchor === anchor && cached?.expires > Date.now() ? cached.data : undefined;
      const current = () => !controller.signal.aborted && this.csrf && generation === this.generation;
      let snapshot, opened = false, rendered = false;
      this.taskLoading.hidden = true;
      const loading = !warm && !nav.sentDraft && setTimeout(() => {
        if (current() && this.selecting) this.taskLoading.hidden = false;
      },300);
      const draftFiles = this.restoreDraftFiles(taskId);
      this.syncStashes(taskId,undefined,{refresh:true});
      this.updateComposer();
      const origin = nav.initial ? document.body : document.activeElement;
      const show = data => {
        // Keep focus if the user moved to another control while the task was loading.
        const active = document.activeElement;
        const focus = !active || active === document.body || active === origin || active.dataset?.sessionTask === taskId;
        this.app.activateTaskPanel(data.task,nav,() => {
          // The first send is already in flight. Move the same row into the new
          // task so its animation survives both the switch and acknowledgement.
          const sent = nav.sentDraft && this.newDraft === nav.sentDraft;
          const prompt = sent && nav.sentDraft.sending?.prompt;
          if (!prompt) this.clearChatMotion();
          if (sent) this.leaveDraft(true);
          if (this.task?.id !== data.task.id) this.app.scrollbars.resetChatScroll(this.body);
          this.imageViewer?.close({restoreFocus:false});
          this.fileDialog?.close();
          this.imageNotice.hidden = true;
          this.task = {...data.task}; this.updateHead(data.head,data.headStatus,data.execution);
          this.navigationWindow = Boolean(data.anchored && !data.task.external);
          this.pet?.life?.locationChanged();
          this.setPlanOpen(false); this.updatePlan(data.plan);
          this.setRemovedHistory();
          this.turns = [...data.turns]; this.more = data.more; this.turnVisibility?.disconnect(); this.subagentVisibility?.disconnect(); this.turnNodes.clear(); this.timeline.replaceChildren();
          this.setRemovedHistory(data.removedHistory);
          this.clearChatImageHandoffs();
          this.older.disabled = false; this.older.textContent = '加载更早的对话';
          this.restoredPosition = undefined; this.pendingPosition = position || {bottom:true};
          this.input.value = this.draft(taskId); this.checkOperation(taskId,false);
          this.outboxRows = new Map(); this.outbox.replaceChildren();
          if (prompt) {
            const entry = this.createTurnEntry(true);
            entry.rows.set('prompt',prompt);
            this.outboxRows.set(nav.sentDraft.request,entry);
          }
          this.setChatError('');
          this.renderConversation(); this.updateSelected(); this.checkRestoredMessages(taskId);
          const project = this.projects.get(this.task.project.id);
          if (project && !project.node.open) project.node.open = true;
        });
        if (this.reloadNotice) this.revealReload();
        if (focus && this.reloadPaintTimer !== undefined) this.focusAfterReload = true;
        else if (focus) this.focusComposer();
        opened = true;
      };
      void draftFiles.then(() => {
        if (!current()) return;
        if (!opened && this.suggestions.opening) this.suggestions.update();
        if (!opened || this.task?.id !== taskId || ![...this.messages(taskId).values()].some(message => message.restored)) return;
        this.redraw(); this.checkRestoredMessages(taskId);
      });
      try {
        if (warm) { this.suggestions.loadPage(warm); show(warm); }
        timing?.request(Boolean(warm));
        const data = await this.loadTask(taskId,generation,anchor,controller.signal,true,timing?.headers);
        if (!current()) return;
        timing?.response(data);
        snapshot = data;
        this.rememberTaskPage(taskId,anchor,data);
        this.suggestions.loadPage(data);
        if (!opened) show(data);
        else {
          const position = this.position();
          this.task = {...data.task};
          this.updateHead(data.head,data.headStatus,data.execution); this.updatePlan(data.plan);
          this.navigationWindow = Boolean(data.anchored && !data.task.external);
          this.turns = [...data.turns]; this.more = data.more; this.setRemovedHistory(data.removedHistory);
          const files = this.app.filesPanel;
          files.setTaskDirectories(this.task.directories);
          if (JSON.stringify(files.directoryPanel) !== JSON.stringify(this.task.directoryPanel)) files.setDirectoryPanel(this.task.directoryPanel);
          this.pendingPosition = position; this.renderConversation();
        }
        rendered = true;
      } catch (error) {
        if (!controller.signal.aborted && this.csrf) {
          if (nav.initial) this.revealReload();
          if (nav.sentDraft && this.newDraft === nav.sentDraft) this.leaveDraft(true);
          if (error.status === 404 && (nav.initial || nav.history)) {
            const home = workspaceClient.pageUrl(this.base).href;
            this.clearTask();
            window.history.replaceState(null,'',home);
            this.app.releaseSessionPanels(home);
            if (nav.history) this.app.finishHistoryTraversal();
            this.app.persistHistory();
            this.setChatError(temporaryTask(taskId) ? '临时任务已结束，对话记录已清除。' : '原任务已不可用，已打开新建任务页。');
            return;
          }
          const message = `无法打开任务：${error.status ? error.message : '连接失败，请重试。'}`;
          const retry = () => this.choose(taskId,nav);
          this.setChatError(message,false,retry);
          if (this.app.dataset.pane === 'tasks') this.listNote.replaceChildren(make('span','session-error',message),button('重试',retry,'session-quiet'));
          if (nav.history) this.app.finishHistoryTraversal();
        }
      } finally {
        clearTimeout(loading);
        if (generation === this.generation) {
          if (!snapshot && (warm || this.suggestions.opening)) this.suggestions.clear();
          this.selecting = false; this.app.dataset.taskPending = 'false'; this.taskLoading.hidden = true;
          this.updateComposer(); this.restorePosition();
          if (snapshot?.task.codexChat) void this.checkChatAccess();
          if (!snapshot) this.target = this.task?.id;
          if (this.connected && this.task && (!snapshot || snapshot.epoch !== this.connectionEpoch)) void this.refreshConversation(true);
          else { this.drainTail(snapshot); void this.loadNewer(); }
          timing?.complete(rendered,Boolean(this.chatBodyHeight));
          if (snapshot?.more && !this.navigationWindow && !this.app.conserveData()) setTimeout(() => {
            if (current() && this.task?.id === taskId && !this.navigationWindow && !document.hidden) void this.loadOlder(true);
          },400);
        }
      }
    }
    rememberTaskPage(task,anchor,data) {
      this.taskPages.delete(task);
      this.taskPages.set(task,{anchor,data,expires:Date.now()+60_000});
      if (this.taskPages.size > 6) this.taskPages.delete(this.taskPages.keys().next().value);
    }
    async loadTask(task,generation,anchor,signal,initial,onHeaders) {
      if (this.connected) {
        const epoch = this.connectionEpoch;
        try { return {...await this.fetch('/focus',{body:{page:this.page,task,generation,anchor,initial},signal,onHeaders}),epoch}; }
        catch (error) { if (error.status !== 409) throw error; }
      }
      return this.fetch('/task',{params:{task,anchor,initial:initial ? 1 : undefined},signal,onHeaders});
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
      const completed = head && status === 'completed' && (head !== this.head || activeTurn(this.headStatus));
      this.head = head; this.headStatus = status; this.execution = execution;
      if (completed && this.task) this.suggestions.completed(this.task.id,head);
    }
    applyTail(data) {
      if (!this.task) return;
      if (!data) { this.resetNewer(); this.updateHead(); this.updatePlan(); this.setChatError('此任务已不可用。'); this.task.status = 'closed'; this.updateComposer(); return; }
      const wasClosed = this.task.status === 'closed';
      if (this.task.external && data.task.codexChat && !data.task.external) {
        delete this.task.external;
        this.taskPages.delete(this.task.id);
      }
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
        if (previousHead === next.id && wasClosed === (this.task.status === 'closed')
          && this.turnNodes.get(next.id)?.node.parentElement === this.timeline && !this.outboxes.get(this.task.id)?.size
          && !this.outboxRows.size && !this.chatImageHandoffs.size) {
          this.pendingPosition ||= this.position();
          this.renderTurn(next,undefined,undefined,true);
          this.renderExecutionStatus();
          this.restorePosition();
        } else this.redraw({liveTurn:next.id});
        if (!promoted && previousHead && previousHead !== next.id) void this.refreshConversation(false);
      } else if (next && (data.parent === last?.id || !last && !data.parent)) {
        this.turns.push(next); this.redraw({liveTurn:next.id});
      } else if (!last || !next) {
        if (last || next) void this.refreshConversation(false);
      } else if (this.navigationWindow && !this.newDraft && this.queueRows.size &&
        (this.queuedSource(next.promptRequestId,next.prompt) ||
          next.timeline.some(item => item.kind === 'user' && this.queuedSource(item.requestId,item.text)))) {
        // A dispatch can arrive while the reader is pages away from the head.
        // Paint the delivered turn now, then fill in the history around it.
        this.resetNewer();
        this.turns = [next]; this.more = true;
        this.pendingPosition = {bottom:true};
        this.renderConversation();
        void this.refreshConversation(true,{anchor:null});
      } else void this.loadNewer();
      if (this.newerFailed && this.head && !this.hasNewer()) { this.newerFailed = false; this.setChatError(''); }
      this.updateComposer(); this.renderChatHeader();
    }
    hasNewer() { return Boolean(this.head && this.turns.length && this.turns.at(-1).id !== this.head); }
    resetNewer(keepWindow = false) {
      this.newerRequest?.abort(); this.newerRequest = undefined; this.newerFailed = false;
      if (!keepWindow) this.navigationWindow = false;
    }
    async loadNewer() {
      if (!this.csrf || !this.task || this.selecting || this.refreshing || this.newerRequest || this.newerFailed || !this.hasNewer()) return;
      // An explicit history jump only needs enough following turns to fill the reading area.
      if (this.navigationWindow && (!this.body.clientHeight || this.body.scrollHeight-this.body.scrollTop > 2*this.body.clientHeight)) return;
      const task = this.task.id, after = this.turns.at(-1).id, epoch = this.connectionEpoch;
      const controller = this.newerRequest = new AbortController();
      let snapshot, resetBranch = false;
      try {
        const data = await this.fetch('/task',{params:{task,after,initial:this.navigationWindow ? 1 : undefined,page:this.connected?this.page:undefined},signal:controller.signal});
        if (this.newerRequest !== controller) return;
        if (data.turns.length === 0 && data.head !== after) throw new Error('未能继续读取对话。');
        snapshot = data.version === undefined ? undefined : {...data,epoch};
        this.pendingPosition = this.position();
        this.turns.push(...data.turns);
        if (data.head === this.turns.at(-1)?.id) this.navigationWindow = false;
        this.updateHead(data.head,data.headStatus,data.execution); this.task = data.task; this.updatePlan(data.plan);
        this.suggestions.refreshPage(data);
        this.setRemovedHistory(data.removedHistory);
        this.app.filesPanel.setTaskDirectories(this.task.directories);
        this.setChatError(''); this.renderConversation();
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
    async refreshConversation(refocus, {anchor = this.turns.at(-1)?.id, position: requestedPosition, navigation = this.navigationWindow, signal} = {}) {
      const task = this.task?.id;
      if (!task || this.selecting || this.refreshing && !refocus) return;
      this.resetNewer(true);
      const generation = this.generation, refresh = this.refreshing = {following:anchor === null && requestedPosition?.bottom};
      if (refresh.following) this.jump.hidden = this.atBottom();
      let snapshot, updated = false;
      const startPosition = requestedPosition || this.position();
      try {
        // Don't lay out another page of older turns in the middle of a send.
        const sendingLatest = refocus && anchor === null && startPosition?.bottom && this.sendMotions?.size;
        const compact = navigation || Boolean(sendingLatest) || refocus && this.app.conserveData() && anchor === this.turns.at(-1)?.id;
        const data = await this.loadTask(task,generation,anchor ?? undefined,signal,compact || undefined);
        if (signal?.aborted || generation !== this.generation || refresh !== this.refreshing || this.selecting) return;
        snapshot = data;
        const position = requestedPosition || this.position() || startPosition;
        const first = data.turns[0]?.id, overlap = this.turns.findIndex(turn => turn.id === first);
        const keepEarlier = overlap > 0 && !(navigation && requestedPosition);
        this.turns = keepEarlier ? [...this.turns.slice(0,overlap),...data.turns] : data.turns;
        this.more = keepEarlier ? this.more : data.more;
        this.navigationWindow = Boolean(navigation && anchor && !data.task.external && data.head && data.head !== this.turns.at(-1)?.id);
        this.updateHead(data.head,data.headStatus,data.execution); this.task = data.task; this.updatePlan(data.plan);
        this.suggestions.refreshPage(data);
        this.setRemovedHistory(data.removedHistory);
        this.app.filesPanel.setTaskDirectories(this.task.directories);
        this.pendingPosition = position; this.setChatError(''); this.renderConversation(); updated = true;
      } catch (error) {
        if (!signal?.aborted && refresh === this.refreshing && generation === this.generation && this.csrf) {
          this.setChatError('对话更新失败：'+error.message,false,() => this.refreshConversation(true,{anchor,position:requestedPosition,navigation}));
        }
      }
      finally {
        if (this.refreshing === refresh) {
          this.refreshing = undefined;
          if (!updated && refresh.following) this.jump.hidden = this.atBottom();
          this.drainTail(snapshot);
          if (updated) void this.loadNewer();
        }
      }
    }
    renderChat(openingTask = false) {
      this.turnNavigation?.dispose();
      this.clearChatMotion();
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
      this.taskLoading = make('span','session-task-loading','正在打开任务…');
      this.taskLoading.hidden = true; this.taskLoading.setAttribute('role','status');
      this.chatHeader.append(this.chatTitle,group,createGroup,this.chatMeta,this.taskLoading);
      this.chatMeta.tabIndex = 0; this.chatMeta.setAttribute('role','group'); this.chatMeta.setAttribute('aria-label','任务信息');
      this.chatState = make('span','session-state'); this.chatAgent = make('span','session-agent');
      this.chatTurns = make('span','session-turn-count'); this.chatTokens = make('span','session-token-usage');
      this.chatStorage = make('span','session-storage-size'); this.chatStorage.hidden = true;
      this.chatMeta.append(this.chatState,this.chatAgent,this.chatTurns,this.chatTokens,this.chatStorage);
      const restart = this.safeRestartBar = make('section','session-safe-restart');
      restart.id = 'workspace-restart-'+this.page; restart.tabIndex = -1; restart.setAttribute('role','status');
      const restartHeading = make('header','session-safe-restart-heading');
      this.restartNow = button('立即重启',() => void this.runRestartAction(),'session-restart-now');
      this.restartNow.dataset.tooltip = '暂停所有任务并重启，重启后自动继续';
      restartHeading.append(this.app.createIcon('hourglass'),make('strong',null,'安全重启'),this.restartNow);
      const restartToggle = this.safeRestartToggle = button('',() => {
        const open = !this.safeRestartPinned;
        this.setSafeRestartOpen(open,open);
        if (open) restart.focus({preventScroll:true});
      },'session-safe-restart-trigger');
      const restartValue = this.safeRestartValue = make('span','session-safe-restart-value');
      restartValue.setAttribute('aria-hidden','true');
      restartToggle.append(this.app.createIcon('hourglass'),make('span',null,'安全重启'),restartValue);
      restartToggle.setAttribute('aria-controls',restart.id);
      this.setSafeRestartOpen(false);
      const deferRestartClose = () => {
        if (this.safeRestartPinned || restartToggle.getAttribute('aria-expanded') !== 'true') return;
        clearTimeout(this.safeRestartHoverTimer);
        this.safeRestartHoverTimer = setTimeout(() => {
          if (!restart.isConnected || this.disposed || restart.contains(document.activeElement)
            || restart.matches(':hover') || restartToggle.matches(':hover')) return;
          const tooltips = this.app.tooltips;
          if (tooltips?.visible && restart.contains(tooltips.visible) && tooltips.tip.matches(':hover')) {
            tooltips.tip.addEventListener('pointerleave',deferRestartClose,{once:true});
            return;
          }
          this.setSafeRestartOpen(false);
        },250);
      };
      restartToggle.onpointerenter = event => {
        if (event.pointerType !== 'touch' && !this.safeRestartPinned) this.setSafeRestartOpen(true);
      };
      restart.onpointerenter = () => clearTimeout(this.safeRestartHoverTimer);
      restart.onpointerleave = restartToggle.onpointerleave = deferRestartClose;
      restart.onfocusout = deferRestartClose;
      restart.onkeydown = restartToggle.onkeydown = event => {
        if (event.key !== 'Escape' || restartToggle.getAttribute('aria-expanded') !== 'true') return;
        event.preventDefault(); event.stopPropagation();
        this.setSafeRestartOpen(false); restartToggle.focus({preventScroll:true});
      };
      this.chat.onpointerdown = event => {
        if (this.chat.hasAttribute('data-restart-open') && !restart.contains(event.target) && !restartToggle.contains(event.target)) this.setSafeRestartOpen(false);
      };
      this.safeRestartReason = make('p','session-safe-restart-reason');
      this.safeRestartLead = make('p','session-safe-restart-summary');
      this.safeRestartTaskList = make('ul','session-safe-restart-details');
      this.safeRestartTail = make('p','session-safe-restart-tail');
      this.safeRestartError = make('p','session-restart-error');
      this.safeRestartError.setAttribute('role','alert');
      this.safeRestartTaskSignature = undefined;
      restart.append(restartHeading,this.safeRestartReason,this.safeRestartLead,this.safeRestartTaskList,this.safeRestartTail,this.safeRestartError);
      this.chatHeader.append(restartToggle); this.renderSafeRestartStatus();
      this.chatError = make('div','session-chat-error'); this.chatError.setAttribute('role','status'); this.chatError.hidden = true;
      const body = this.body = make('div','chat-body session-chat-body');
      body.setAttribute('role','region'); body.setAttribute('aria-label','对话记录');
      // Browsers can put scroll containers in the Tab order even without a tabindex.
      body.tabIndex = -1;
      body.onfocus = () => requestAnimationFrame(() => {
        // Let the pointer start a text selection before releasing the scroller's focus.
        if (document.activeElement === body) body.blur();
      });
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
      this.planButton.dataset.tooltip = '';
      this.planPanel.onkeydown = this.planButton.onkeydown = event => {
        if (event.key !== 'Escape' || this.planButton.getAttribute('aria-expanded') !== 'true') return;
        event.preventDefault(); event.stopPropagation();
        this.setPlanOpen(false); this.planButton.focus({preventScroll:true});
      };
      this.setPlanOpen(false); this.planSignature = undefined; this.updatePlan(this.headPlan);
      const rail = make('div','session-chat-rail');
      rail.append(restart,this.planPanel); reading.append(body,rail);
      this.older = button('加载更早的对话',() => this.loadOlder(),'session-more session-older'); this.older.hidden = true;
      this.setRemovedHistory();
      this.timeline = make('div','session-timeline'); this.turnNodes = new Map();
      this.subagentVisibility?.disconnect(); this.subagentVisibility = undefined;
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
          if (this.navigationWindow) void this.loadNewer();
        };
        // Follow each keyboard resize before paint, after checking for a real scroll.
        if (body.clientHeight === this.chatBodyHeight || this.lastPosition?.bottom) restore();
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
      if (!openingTask) this.timeline.append(make('div','session-empty','从左侧选择一个任务，查看对话并继续工作。'));
      const history = make('div','session-chat-history');
      history.append(this.older,this.timeline,this.outbox);
      this.body.append(history,this.draftPreview);
      body.addEventListener('click', event => {
        if (this.previewChatImage(event)) return;
        // Acknowledgement patches the outbox row in place. Use the current
        // attachment URL and release the draft File as soon as it is saved.
        const attachment = event.target.closest?.('.session-message-files .session-file-preview-link');
        if (attachment) {
          const {attachmentUrl:url,attachmentRequest,attachmentId} = attachment.dataset;
          const file = !url && this.messages(this.newDraft?.id ?? this.task?.id).get(attachmentRequest)
            ?.images.find(item => item.id === attachmentId)?.file;
          if (url || file) this.openFileDialog({name:attachment.textContent,url,file});
          return;
        }
        const link = event.target.closest?.('[data-chat-file]');
        if (!link || !plainLinkClick(event)) return;
        event.preventDefault();
        const href = link.getAttribute('href');
        const hash = href ? new URL(href,window.location.href).hash : undefined;
        this.app.openChatFile(link.dataset.chatFile,'file',hash || undefined);
      });
      body.addEventListener('keydown',event => {
        if (event.key === 'Enter' || event.key === ' ') this.previewChatImage(event);
      });
      this.jump = iconButton('回到最新','M12 4v16m-6-6 6 6 6-6','session-jump',() => this.jumpToBottom());
      this.jump.dataset.tooltip = '';
      this.jump.hidden = true;
      body.onscroll = () => {
        if (this.body !== body || !this.task || this.newDraft || !body.clientHeight) return;
        const upward = body.scrollTop < this.readingScrollTop;
        this.captureReadingScroll();
        this.turnNavigation?.onScroll();
        this.readVisibleReply();
        const atBottom = this.atBottom();
        if (this.jump.hidden !== atBottom) this.jump.hidden = atBottom;
        if (upward && !atBottom && body.scrollTop < body.clientHeight / 2 && (this.navigationWindow || this.app.conserveData())) void this.loadOlder(true);
        if (!upward && this.navigationWindow) void this.loadNewer();
      };
      const form = this.composer = make('form','session-composer'), field = make('div','session-composer-field');
      this.composerMirror = window.CSS?.supports('field-sizing','content') ? undefined : field;
      this.input = make('textarea'); this.input.rows = 2; this.input.maxLength = 24_000; this.input.setAttribute('aria-label','发送给 Agent 的消息');
      const input = this.input;
      field.append(input);
      this.suggestions.mount(input);
      let beforeEdit;
      this.input.onbeforeinput = () => { beforeEdit = this.position(true); };
      this.input.oninput = () => {
        const position = beforeEdit; beforeEdit = undefined;
        this.completions.inputChanged();
        if (this.newDraft) { this.newDraft.text = this.input.value; this.saveNewTaskDraft(); }
        else if (this.task) this.setDraft(this.task.id,this.input.value);
        this.updateComposer();
        this.keepComposerPosition(position);
      };
      this.input.onkeydown = event => {
        if (event.isComposing || this.composing || event.keyCode === 229) return;
        if (this.completions.keydown(event)) return;
        if (this.suggestions.keydown(event)) return;
        if (event.key !== 'Enter' || event.shiftKey) return;
        event.preventDefault();
        this.submit(event.ctrlKey || event.metaKey || event.altKey ? 'queue' : 'send');
      };
      this.input.setAttribute('aria-keyshortcuts','Enter Shift+Enter Tab Space Escape '+queueShortcuts);
      this.input.addEventListener('compositionstart',() => { this.composing = true; this.completions.update(); this.suggestions.update(); this.suggestions.prediction.pause(); });
      this.input.addEventListener('compositionend',() => { this.composing = false; input.dispatchEvent(new window.Event('input',{bubbles:true})); });
      this.opNote = make('div','session-operation'); this.opNote.setAttribute('role','status'); this.opNote.hidden = true;
      const actions = make('div','session-composer-actions');
      const picker = make('input'); picker.type = 'file'; picker.multiple = true; picker.hidden = true;
      picker.onchange = () => { this.addAttachments(picker.files); picker.value = ''; };
      this.attach = iconButton('添加附件','M12 5v14M5 12h14','session-attach',() => {
        this.completions.close();
        const view = this.openComposerMenu(this.attach,'添加到消息',this.annotationTask(),this.newDraft);
        if (!view) return;
        view.showNote('');
        view.choices.append(button('添加文件或图片',() => { this.closeSettingsMenu(); picker.click(); },'session-settings-option'),
          button('选择技能',() => this.completions.open('skills'),'session-settings-option'));
      });
      this.attach.setAttribute('aria-haspopup','dialog');
      this.stash = iconButton('暂存草稿','M12 3v10m-4-4 4 4 4-4M6 7H5L2.5 14v5a1.5 1.5 0 0 0 1.5 1.5h16a1.5 1.5 0 0 0 1.5-1.5v-5L19 7h-1M3 14h5l1.5 3h5l1.5-3h5',
        'session-stash',() => this.stashDraft());
      this.stashBadge = make('span','session-stash-count');
      this.stashBadge.setAttribute('aria-hidden','true');
      this.stash.append(this.stashBadge);
      form.append(picker);
      form.addEventListener('paste',event => {
        if (event.defaultPrevented || this.attach.disabled) return;
        const files = clipboardFiles(event.clipboardData);
        if (files.length) {
          event.preventDefault(); this.addAttachments(files); return;
        }
        const id = event.clipboardData?.getData?.(draftClipboardType);
        if (event.target === input && id && draftClipboardId.test(id)) {
          if (event.clipboardData.types?.includes(draftClipboardText)) {
            event.preventDefault(); input.setRangeText(event.clipboardData.getData(draftClipboardText),input.selectionStart,input.selectionEnd,'end');
            input.dispatchEvent(new window.Event('input',{bubbles:true}));
          }
          this.pasteDraftAttachments(this.annotationTask(),id);
        }
      });
      this.chat.ondragover = event => {
        if (!event.dataTransfer?.types.includes('Files')) return;
        event.preventDefault(); event.dataTransfer.dropEffect = this.attach.disabled ? 'none' : 'copy';
        form.toggleAttribute('data-drop',!this.attach.disabled);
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
      this.bindPromptSelection(form,input,this.attachments,() => this.images(this.annotationTask()),items => {
        const task = this.annotationTask();
        this.replaceImages(task,this.images(task).filter(item => !items.includes(item) || item.skill && hasInlineSkill(input.value,item.skill)));
      });
      this.imageNotice = make('div','session-image-notice session-error'); this.imageNotice.setAttribute('role','status'); this.imageNotice.hidden = true;
      this.draftStorageNote = make('div','session-image-notice session-error','草稿附件暂未保存，刷新可能会丢失。');
      this.draftStorageNote.setAttribute('role','status'); this.draftStorageNote.hidden = true;
      const dialog = this.imageDialog = make('dialog','session-image-dialog'); dialog.setAttribute('aria-label','图片预览');
      const dismiss = iconButton('关闭图片预览','M6 6l12 12M18 6 6 18','session-image-dismiss',null);
      dismiss.autofocus = true; dismiss.setAttribute('aria-keyshortcuts','Escape');
      dialog.append(make('div','session-image-shade'),dismiss);
      this.imageViewer = new WorkspaceImagePreview(dialog,fallback => this.focusComposer(fallback));
      dialog.addEventListener('close',() => this.pet?.invalidate());
      dialog.addEventListener('load',({target}) => {
        if (target !== this.imageViewer.image) return;
        this.applyChatImagePixels(target,[target.naturalWidth,target.naturalHeight]);
        this.imageViewer.ready();
      },true);
      dialog.addEventListener('error',({target}) => {
        if (target !== this.imageViewer.image) return;
        this.imageViewer.close();
        if (target.hasAttribute('data-chat-image')) this.showChatImageError(target);
      },true);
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
      this.stash.setAttribute('aria-controls',menu.id);
      this.stash.setAttribute('aria-expanded','false');
      settings.append(this.modelButton,this.thinkingButton);
      const trailing = make('div','session-composer-trailing'), controls = make('div','session-composer-controls');
      controls.append(this.stop,this.schedule,this.send); trailing.append(settings,controls); actions.append(this.attach,this.stash,trailing);
      form.append(this.attachments,field,actions,menu);
      this.completions.mount(form,input);
      this.draftTools = make('div','session-new-draft-tools'); this.draftTools.hidden = true;
      this.executionBar = make('div','session-run-status'); this.executionBar.hidden = true; this.executionBar.tabIndex = 0;
      this.executionBar.setAttribute('role','group'); this.executionBar.setAttribute('aria-label','本轮执行信息');
      const duration = make('span','session-run-duration');
      this.elapsedTime = make('time'); duration.append(this.elapsedTime);
      this.executionModel = make('span','session-run-model'); this.executionThinking = make('span','session-run-thinking');
      this.executionSpeed = make('span','session-run-speed'); this.executionSpeed.hidden = true;
      this.executionSpeed.dataset.tooltip = '本轮平均输出速度（估算）';
      this.executionSpeed.dataset.tooltipDetail = '按模型上报的输出 token 计算，扣除已知的排队、工具执行和审批等待时间。';
      this.executionTokens = make('span','session-run-tokens'); this.executionTokens.hidden = true;
      this.executionBar.append(duration,this.executionModel,this.executionThinking,this.executionSpeed,this.executionTokens);
      this.queueList = make('ol','session-prompt-queue'); this.queueList.setAttribute('aria-label','已排队的消息');
      this.queueRows = new Map(); this.queueEdit = undefined;
      this.agentClonePanel = make('div','session-composer session-agent-clone-confirm'); this.agentClonePanel.hidden = true;
      const lock = this.chatLockPanel = make('div','session-composer session-chat-lock');
      lock.hidden = true;
      const icon = make('span','session-chat-lock-icon');
      icon.innerHTML = '<svg class="workspace-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="5" y="10" width="14" height="11" rx="2.5"/><path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3"/></svg>';
      const description = make('div','session-chat-lock-description');
      description.setAttribute('role','status');
      const writerInfo = make('div','session-chat-writer-info');
      this.chatWriters = make('span','session-chat-writers');
      this.chatEndWriter = button('结束进程并接手',() => void this.checkChatAccess('end-writer'),'session-end-writer');
      this.chatEndWriter.dataset.tooltip = '结束外部进程并接手当前会话';
      writerInfo.append(this.chatWriters,this.chatEndWriter);
      this.chatLockNote = make('span');
      description.append(make('strong',null,'此会话已在其他应用中打开'),writerInfo,this.chatLockNote);
      const lockActions = make('div','session-chat-lock-actions');
      this.chatRetry = button('重试',() => void this.checkChatAccess('retry'),'session-quiet');
      this.chatFork = button('创建分支',() => void this.forkChat(),'session-quiet');
      this.chatFork.dataset.tooltip = '从最近已完成的轮次创建新会话';
      lockActions.append(this.chatRetry,this.chatFork);
      lock.append(icon,description,lockActions);
      const footer = make('div','session-chat-footer'); footer.append(this.jump,this.planButton,this.opNote,this.imageNotice,this.draftStorageNote,this.draftTools,this.executionBar,this.queueList,form,this.agentClonePanel,lock);
      this.chat.replaceChildren(this.chatHeader,this.chatError,reading,footer,dialog);
      this.turnNavigation = new TurnNavigation(this,reading,footer,{make,button,iconButton,activeTurn,headerNumbers,read,save});
      this.pet?.observe();
      this.updateComposer();
    }
    bindSendLongPress(send,narrow) {
      const holdMs = 1000;
      let press;
      const dismissAfterRelease = () => {
        if (!press?.queued) return;
        press.queued = false;
        if (press.generation === this.generation && !this.newDraft && !this.input.value) this.dismissComposerKeyboard();
      };
      send.onpointerdown = event => {
        if (!event.isPrimary || event.button !== 0) return;
        clearTimeout(press?.timer); press = undefined;
        if (!narrow?.matches || send.disabled) return;
        // Moving focus to Send dismisses the soft keyboard and moves the button under the finger.
        if (document.activeElement === this.input) event.preventDefault();
        if (!this.task || this.newDraft) return;
        const {pointerId,clientX,clientY} = event;
        const current = press = {pointerId,clientX,clientY,down:true,generation:this.generation};
        current.timer = setTimeout(() => {
          if (press !== current || !current.down || current.suppressClick) return;
          current.suppressClick = true;
          if (!this.disposed && current.generation === this.generation && !this.newDraft
            && this.send === send && !send.disabled && send.getClientRects().length && !document.hidden && narrow.matches) {
            current.queued = this.submit('queue',true);
          }
        },holdMs);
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
        if (event.type === 'pointerup') dismissAfterRelease();
      };
      send.onpointercancel = event => {
        if (!press || press.pointerId !== event.pointerId) return;
        clearTimeout(press.timer); press = undefined;
      };
      send.oncontextmenu = event => { if (press?.down) event.preventDefault(); };
      // Dismissing the keyboard can put a queue control under the synthetic click.
      send.addEventListener('touchend',event => {
        if (press?.suppressClick && event.cancelable) event.preventDefault();
        dismissAfterRelease();
      },{passive:false});
      send.onclick = event => {
        if (event.detail > 0 && press?.suppressClick) return event.preventDefault();
        if (send === this.send && this.input.hasAttribute('data-suggestion')) {
          event.preventDefault();
          this.submit('suggestion');
        }
      };
    }
    setPlanOpen(open) {
      this.planEvents?.abort(); this.planEvents = undefined;
      this.chat.toggleAttribute('data-plan-open',open);
      this.planButton.setAttribute('aria-expanded',String(open));
      if (!open) return;
      const {signal} = this.planEvents = new AbortController();
      const outside = event => {
        if (!this.planPanel.contains(event.target) && !this.planButton.contains(event.target)) this.setPlanOpen(false);
      };
      document.addEventListener('pointerdown',outside,{capture:true,signal});
      document.addEventListener('focusin',outside,{signal});
    }
    updatePlan(plan = []) {
      this.headPlan = plan;
      if (!this.planPanel) return;
      const hidden = !this.task || !plan.length || Boolean(this.newDraft);
      this.planPanel.hidden = this.planButton.hidden = hidden;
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
      const anchor = preferred === 'thinking' ? this.thinkingButton : this.modelButton;
      const title = preferred === 'thinking' ? '选择思考强度' : draft ? '模型设置' : '选择模型';
      return this.openComposerMenu(anchor,title,task,draft);
    }
    openComposerMenu(anchor,title,task,draft) {
      const grant = this.csrf;
      if (this.settingsMenuState?.anchor === anchor) { this.closeSettingsMenu(true,true); return; }
      this.closeSettingsMenu(false,true);
      const menu = this.settingsMenu;
      const view = this.settingsMenuState = {task,draft,anchor,menu,events:new AbortController()};
      const current = () => this.settingsMenuState === view && menu.isConnected && this.csrf === grant
        && (draft ? this.newDraft === draft : this.task?.id === task);
      menu.classList.toggle('session-stash-picker',anchor === this.stash);
      menu.classList.toggle('session-attach-picker',anchor === this.attach);
      return this.bindSettingsMenu(view,title,current,focus => this.closeSettingsMenu(focus,true));
    }
    bindSettingsMenu(view,title,current,close) {
      const {menu,anchor} = view;
      const choices = make('div','session-settings-options');
      const note = make('div','session-dialog-status','正在读取…'); note.setAttribute('role','status');
      menu.replaceChildren(choices,note);
      menu.setAttribute('aria-label',title);
      menu.hidden = false; anchor.setAttribute('aria-expanded','true'); menu.focus({preventScroll:true});
      const outside = event => {
        if (menu === this.settingsMenu && anchor !== this.stash && (this.modelButton.contains(event.target) || this.thinkingButton.contains(event.target))) return;
        if (!menu.contains(event.target) && !anchor.contains(event.target)) close(false,true);
      };
      const {signal} = view.events;
      document.addEventListener('pointerdown',outside,{signal}); document.addEventListener('focusin',outside,{signal});
      document.addEventListener('keydown',event => {
        if (event.key === 'Escape') { event.preventDefault(); close(true,false); return; }
        if (!menu.contains(event.target)) return;
        const option = event.target.closest('.session-settings-option');
        if (event.key === 'Enter' && option) { event.preventDefault(); option.click(); return; }
        if (!['ArrowDown','ArrowUp','Home','End'].includes(event.key)) return;
        const options = [...menu.querySelectorAll('button:not(:disabled)')].filter(choice => !choice.closest('[hidden]'));
        if (!options.length) return;
        event.preventDefault();
        const index = options.indexOf(document.activeElement), last = options.length-1;
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? last : event.key === 'ArrowDown'
          ? (index+1)%options.length : index <= 0 ? last : index-1;
        options[next].focus();
      },{signal});
      const showNote = (text,error = false) => {
        note.textContent = text; note.hidden = !text; note.classList.toggle('session-error',error);
      };
      return Object.assign(view,{menu,choices,showNote,current,signal});
    }
    settingsOption(label,active,pick) {
      const option = button('',pick,'session-settings-option');
      option.setAttribute('aria-pressed',String(active));
      option.append(make('span',null,label));
      if (active) { const mark = make('span','session-settings-check','✓'); mark.setAttribute('aria-hidden','true'); option.append(mark); }
      return option;
    }
    settingsOptions(container,items,selected,pick) {
      container.replaceChildren(...items.map(([value,label]) => this.settingsOption(label,value === selected,() => pick(value))));
      return container.querySelector('[aria-pressed=true]') || container.firstElementChild;
    }
    modelOptions(container,models,selected,context,pick,pickContext,expandedModel) {
      container.replaceChildren();
      let focused;
      for (const model of models) {
        const active = model.id === selected, options = pickContext && model.contextOptions;
        const row = button('',() => pick(model.id),'session-settings-option session-model-option');
        row.dataset.model = model.id;
        row.setAttribute('aria-pressed',String(active));
        row.append(make(model.unavailable ? 's' : 'span','session-model-name',model.displayName || model.id));
        if (model.unavailable) {
          row.title = '模型不可用';
          row.append(make('span','session-model-load','不可用'));
        }
        if (Number.isFinite(model.loadPercent)) {
          const load = make('span','session-model-load','负载 '+Math.round(model.loadPercent)+'%');
          row.append(load);
        }
        const mark = make('span','session-settings-check',active ? '✓' : ''); mark.setAttribute('aria-hidden','true'); row.append(mark);
        container.append(row);
        if (options?.length > 1) row.setAttribute('aria-expanded',String(active && expandedModel === model.id));
        if (active) {
          focused = row;
          if (options?.length > 1 && expandedModel === model.id) {
            const nested = make('div','session-model-context');
            nested.dataset.setting = 'context';
            nested.setAttribute('role','group'); nested.setAttribute('aria-label','上下文大小');
            const controls = make('div','session-model-context-options');
            for (const option of options) {
              const label = option.id === 'standard' ? '标准' : 'Max';
              const choice = button('',() => pickContext(option.modelBackendVariant),'session-settings-option session-model-context-choice');
              choice.setAttribute('aria-pressed',String(contextOption(model,context)?.modelBackendVariant === option.modelBackendVariant));
              choice.setAttribute('aria-label',label+' · '+contextSize(option.contextWindow));
              choice.append(make('span',null,label),make('span','session-model-context-size',contextSize(option.contextWindow)));
              controls.append(choice);
            }
            nested.append(make('span','session-model-context-label','上下文'),controls);
            container.append(nested);
          }
        }
      }
      return focused || container.firstElementChild;
    }
    taskSettingsEntry(task,grant) {
      let entry = this.taskSettingsCache.get(task);
      if (entry?.grant !== grant) {
        entry = {task,grant,changes:[],version:0};
        this.taskSettingsCache.set(task,entry);
      }
      for (const [id,cached] of this.taskSettingsCache) {
        if (this.taskSettingsCache.size <= 16) break;
        if (cached !== entry && !cached.saving) this.taskSettingsCache.delete(id);
      }
      return entry;
    }
    async refreshTaskSettings(entry) {
      if (entry.loading || entry.saving) return;
      const {task,grant,version} = entry;
      entry.loading = true;
      try {
        const data = await this.fetch('/task-settings',{params:{task},timeout:60_000});
        if (this.csrf !== grant || this.disposed || entry.version !== version) return;
        entry.confirmed = entry.data = data; entry.error = undefined;
      } catch (error) {
        if (this.csrf !== grant || this.disposed || entry.version !== version) return;
        entry.error = error.message;
      } finally {
        entry.loading = false;
        if (this.csrf === grant && !this.disposed && entry.version === version) entry.changed?.();
      }
    }
    queueTaskSetting(entry,change) {
      entry.version++; entry.error = undefined;
      entry.changes.push(change); entry.data = applyTaskSetting(entry.data,change);
      this.pendingSettings.add(entry.task); this.updateComposer();
      if (!entry.saving) void this.saveTaskSettings(entry);
    }
    async saveTaskSettings(entry) {
      const {task,grant} = entry;
      const active = () => this.csrf === grant && !this.disposed;
      entry.saving = true;
      try {
        while (entry.changes.length && active()) {
          const {setting,value,selection} = entry.changes[0];
          const data = await this.fetch('/task-settings',{body:{task,setting,value,selection},timeout:60_000});
          if (!active()) return;
          entry.confirmed = data; entry.changes.shift();
          entry.data = entry.changes.reduce(applyTaskSetting,data);
          if (!data.pending && this.task?.id === task) {
            Object.assign(this.task,{model:data.model,context:data.context,provider:data.provider,thinking:data.thinking}); this.renderChatHeader();
          }
        }
      } catch (error) {
        entry.changes.length = 0; entry.data = entry.confirmed; entry.error = error.message;
        if (active() && this.task?.id === task && !entry.changed) this.setChatError('设置未保存：'+error.message);
      } finally {
        entry.saving = false; this.pendingSettings.delete(task);
        if (active()) {
          if (this.task?.id === task) this.updateComposer();
          entry.changed?.();
        }
      }
    }
    async openPermissions() {
      const draft = this.newDraft, task = draft ?? this.task;
      if (!task || this.attach.disabled) return;
      this.completions.close();
      const view = this.openComposerMenu(this.modelButton,'权限模式',task.id,draft);
      if (!view) return;
      try {
        const data = await this.fetch(draft ? '/draft-settings' : '/task-settings',
          {params:draft ? {agent:draft.agent,provider:draft.provider} : {task:task.id},timeout:60_000});
        if (!view.current()) return;
        const selected = draft?.permissions ?? data.permissions ?? 'auto';
        view.showNote('');
        this.settingsOptions(view.choices,[['auto','自动执行 · auto'],['confirm','执行前确认 · confirm']],selected,async value => {
          if (!view.current() || this.pendingSettings.has(task.id)) return;
          if (draft) {
            draft.permissions = value; draft.request = uuid(); this.saveNewTaskDraft();
            this.closeSettingsMenu(); this.input.focus({preventScroll:true}); return;
          }
          this.pendingSettings.add(task.id); this.updateComposer(); view.showNote('正在保存…');
          try {
            const result = await this.fetch('/task-settings',{body:{task:task.id,setting:'permissions',value},timeout:60_000});
            if (view.current()) {
              task.permissions = result.permissions;
              this.taskSettingsCache.delete(task.id); this.closeSettingsMenu(); this.input.focus({preventScroll:true});
            }
          } catch (error) { if (view.current()) view.showNote(error.message,true); }
          finally { this.pendingSettings.delete(task.id); this.updateComposer(); }
        });
        view.choices.querySelector('[aria-pressed=true]')?.focus({preventScroll:true});
      } catch (error) { if (view.current()) view.showNote(error.message,true); }
    }
    async composerTaskAction(action) {
      if (this.newDraft) { this.setChatError(action === 'new' ? '已经在新任务草稿中。' : '请先发送消息，再创建分支。'); return; }
      const source = this.task?.id, grant = this.csrf;
      if (!source || this.pendingTurnActions.has(source)) return;
      const text = this.input.value, original = this.images(source), attachments = original.map(packDraftAttachment);
      if (action === 'new') {
        const parked = this.parkedDrafts.get(source);
        const combined = [parked?.text,text].filter(Boolean).join('\n\n');
        if (combined.length > 24_000) { this.setChatError('请先处理已有的新任务草稿，合并后的消息过长。'); return; }
        if (parked) {
          await this.restoreDraftFiles(parked.id);
          if (this.csrf !== grant || this.disposed || this.task?.id !== source || this.newDraft || this.input.value !== text
            || this.images(source).length !== original.length || this.images(source).some((item,index) => item !== original[index])) return;
        }
        this.openNewTask();
        this.input.value = this.newDraft.text = combined;
        this.addDraftAttachments(this.newDraft.id,attachments);
        this.setDraft(source,''); this.replaceImages(source,[]);
        this.saveNewTaskDraft(); this.updateComposer(); this.input.focus({preventScroll:true}); return;
      }
      this.pendingTurnActions.add(source);
      this.setChatError('正在创建分支…');
      try {
        const result = await this.fetch(this.task.external ? '/chat-access' : '/task-fork',
          {body:this.task.external ? {task:source,action:'fork'} : {task:source},timeout:300_000});
        if (this.csrf !== grant || this.disposed) return;
        this.setDraft(result.id,text); this.addDraftAttachments(result.id,attachments);
        if (this.draft(source) === text) this.setDraft(source,'');
        this.replaceImages(source,this.images(source).filter(item => !original.includes(item)));
        if (this.task?.id === source && !this.newDraft) await this.choose(result.id);
        void this.loadGroups(true);
      } catch (error) { if (this.task?.id === source && this.csrf === grant) this.setChatError(error.message); }
      finally { this.pendingTurnActions.delete(source); }
    }
    openTaskSettings(preferred) {
      this.completions.close();
      if (this.newDraft) { this.openDraftSettings(this.newDraft,preferred); return; }
      const task = this.task?.id, grant = this.csrf;
      if (!task || !grant || this.selecting || this.task.status === 'closed') return;
      if (preferred === 'thinking' && this.settingsMenuState?.hasClone?.()) { this.closeSettingsMenu(true,true); return; }
      const view = this.openSettingsMenu(preferred,task);
      if (!view) return;
      const {menu,choices,current,showNote,signal} = view;
      const navigation = make('div','session-settings-navigation'); navigation.hidden = true; menu.prepend(navigation);
      const entry = this.taskSettingsEntry(task,grant);
      let state = entry.data, submenu, target, targetRequest, expandedModel, original, catalogRequest, chosenEffort;
      view.hasClone = () => Boolean(target);
      view.onClose = dismissed => {
        entry.changed = undefined;
        catalogRequest?.abort();
        if (dismissed && target && this.task?.id === task && this.task.status !== 'closed' && !this.newDraft && this.csrf === grant) {
          this.beginAgentClone(target);
          return true;
        }
        targetRequest?.abort();
        if (dismissed && !target && original && this.task?.id === task && this.csrf === grant && !this.newDraft
          && this.task.status !== 'closed') {
          const selection = {model:state.model,context:state.context,thinking:state.thinking};
          const effortChanged = taskSettingsEffort(original) !== taskSettingsEffort(state);
          const contextChanged = original.context !== state.context;
          if (state.provider !== original.provider) {
            this.queueTaskSetting(entry,{setting:'provider',value:state.provider,
              selection:state.loading ? undefined : selection,preview:state});
          } else if (state.model !== original.model || contextChanged && effortChanged) {
            this.queueTaskSetting(entry,{setting:'model',value:state.model,preview:state,
              selection:state.context || effortChanged ? selection : undefined});
          } else if (contextChanged) {
            this.queueTaskSetting(entry,{setting:'context',value:state.context});
          } else if (effortChanged) {
            this.queueTaskSetting(entry,{setting:'thinking',value:state.thinking});
          }
        }
        return false;
      };
      const render = (error,focusSetting) => {
        const data = target ?? state;
        const agents = (state.agents || []).map(item => [item.name,item.title || item.name]);
        const providers = (data.providers || []).map(item => [item.id,item.displayName || item.id]);
        const models = preferred === 'model';
        const cloneModel = target && contextualModel(target.models.find(item=>item.id === target.model),target.context);
        const effort = target ? cloneReasoningEffort(cloneModel,target.thinking) : taskSettingsEffort(data);
        const levels = target ? cloneModel?.supportedReasoningEfforts : data.reasoningOptions;
        const efforts = (levels ?? []).map(item=>[item.value,effortLabel(item.value,' · ')]);
        const sections = models ? [
          {key:'agent',label:'Agent',items:agents,selected:data.agent},
          {key:'provider',label:'Provider',items:providers,selected:data.provider},
        ].filter(section => !this.task?.ephemeral && section.items.length > 1) : [];
        if (models && efforts.length) sections.push({key:'thinking',label:'思考强度',items:efforts,selected:effort});
        const section = sections.find(section => section.key === submenu);
        submenu = section?.key;
        navigation.replaceChildren();
        menu.setAttribute('aria-label',section ? '选择 '+section.label : models ? '模型设置' : '选择思考强度');
        const items = section?.items ?? (models ? data.models.map(item=>[item.id,item.displayName || item.id])
          : efforts);
        const group = make('div'); group.dataset.setting = section?.key ?? preferred;
        choices.replaceChildren(group);
        const pick = value => {
          if (!current()) return;
          if (entry.saving && section && section.key !== 'thinking') return;
          if (!section) {
            if (models) expandedModel = expandedModel === value ? undefined : value;
            if (!target) { void saveSetting(preferred,value); return; }
            if (target.model !== value) { target.model = value; target.context = contextOption(target.models.find(item=>item.id === value))?.modelBackendVariant; }
            render(); return;
          }
          if (section.key === 'thinking') {
            if (!target) { void saveSetting('thinking',value); return; }
            target.thinking = value; back(); return;
          }
          if (value === section.selected) { back(); return; }
          if (section.key === 'provider') {
            if (target) void loadTarget(target,value);
            else void previewProvider(value);
            return;
          }
          targetRequest?.abort();
          catalogRequest?.abort();
          if (original) { state = original; original = chosenEffort = undefined; }
          if (value === state.agent) { target = undefined; back(); return; }
          target = {task,request:uuid(),agent:value,title:items.find(([id]) => id === value)?.[1] || value,models:[],providers:[]};
          void loadTarget(target);
        };
        const selectedOption = models && !section
          ? this.modelOptions(group,data.models,data.model,data.context,pick,value => {
            if (!current()) return;
            if (target) { target.context = value; render(); }
            else void saveSetting('context',value);
          },expandedModel) : this.settingsOptions(group,items,section ? section.selected : effort,pick);
        let focused;
        if (section) navigation.append(this.settingsBack(section.label,back));
        else for (const {key,label,items,selected} of sections) {
          const row = this.settingsSubmenu(key,label,items.find(([id]) => id === selected)?.[1] || selected || '默认',
            () => { submenu = key; render(); });
          row.disabled = entry.saving && key !== 'thinking';
          navigation.append(row);
          if (key === focusSetting) focused = row;
        }
        navigation.hidden = !navigation.firstElementChild;
        showNote(error || (data.loading ? '正在读取…' : data.warning || (data.pending ? '当前轮次完成后生效。'
          : items.length ? '' : data.useAgentDefault ? '创建会话后可查看模型选项。'
          : models ? '没有可选模型。' : '当前模型不支持切换思考强度。')),Boolean(error));
        if (entry.changes.some(change => change.setting === 'provider')) for (const choice of menu.querySelectorAll('button')) choice.disabled = true;
        focused ??= selectedOption;
        (focused || navigation.firstElementChild || menu).focus({preventScroll:true});
        focused?.scrollIntoView({block:'nearest'});
      };
      const back = () => {
        const setting = submenu; submenu = undefined; render(undefined,setting);
      };
      const previewProvider = async provider => {
        catalogRequest?.abort();
        original ??= state;
        expandedModel = undefined;
        if (provider === original.provider) { state = original; chosenEffort = undefined; back(); return; }
        const request = catalogRequest = new AbortController();
        state = {...original,provider,loading:true,models:[],model:undefined,thinking:undefined,context:undefined,reasoningOptions:[]};
        back();
        try {
          const data = await this.fetch('/draft-settings',{params:{agent:original.agent,provider},signal:request.signal,timeout:60_000});
          if (!current() || request.signal.aborted) return;
          const model = data.models.find(item=>item.id === original.model) ?? data.models.find(item=>item.isDefault) ?? data.models[0];
          if (data.provider !== provider || !model) throw new Error(data.warning || '此 Provider 暂无可选模型。');
          state = applyTaskSetting({...original,provider,models:data.models,warning:data.warning,
            thinking:chosenEffort ?? original.thinking},{setting:'model',value:model.id});
          render();
        } catch (error) {
          if (!current() || request.signal.aborted) return;
          state = original; render(error.message);
        }
      };
      const loadTarget = async (selection,provider) => {
        targetRequest?.abort();
        const controller = targetRequest = new AbortController();
        const previous = {provider:selection.provider,model:selection.model,models:selection.models,context:selection.context};
        const active = () => !controller.signal.aborted && (current() && target === selection || this.agentClone === selection);
        Object.assign(selection,{loading:true,provider,model:undefined,context:undefined,models:[],warning:undefined,useAgentDefault:false});
        back();
        try {
          const data = await this.fetch('/draft-settings',{params:{agent:selection.agent,provider},signal:controller.signal,timeout:60_000});
          if (!active()) return;
          const model = data.models.find(item=>item.id === data.model) ?? data.models.find(item=>item.isDefault) ?? data.models[0];
          Object.assign(selection,{provider:data.provider,providers:data.providers,models:data.models,model:model?.id,
            context:contextOption(model)?.modelBackendVariant,thinking:data.thinking,warning:data.warning,loading:false,
            useAgentDefault:data.useAgentDefault});
        } catch (error) {
          if (!active()) return;
          Object.assign(selection,previous,{loading:false,warning:error.message});
        }
        if (current()) render();
        else this.updateAgentCloneOptions(selection);
      };
      menu.addEventListener('keydown',event => {
        const entry = event.target.closest('[data-settings-submenu]');
        if (submenu ? event.key === 'ArrowLeft' || event.key === 'Escape' : entry && event.key === 'ArrowRight') {
          event.preventDefault(); event.stopPropagation();
          if (submenu) back(); else entry.click();
        }
      },{signal});
      const saveSetting = (setting,value) => {
        if (!current() || !value || entry.changes.some(change => change.setting === 'provider')) return;
        if (setting === 'thinking') chosenEffort = value;
        if (value !== (setting === 'thinking' ? taskSettingsEffort(state) : state[setting])) {
          original ??= state;
          // Never inherit an intermediate model's automatic fallback effort.
          const thinking = chosenEffort ?? original.thinking;
          state = setting === 'model' && value === original.model && state.provider === original.provider
            ? original : applyTaskSetting({...state,thinking},{setting,value});
        }
        if (preferred === 'thinking') this.closeSettingsMenu(true,true);
        else back();
      };
      entry.changed = () => {
        if (!current() || original) return;
        state = entry.data;
        if (state) render(entry.error); else showNote(entry.error || '正在读取…',Boolean(entry.error));
      };
      if (state) render(entry.error);
      void this.refreshTaskSettings(entry);
    }
    settingsBack(label,back) {
      const control = button(label,back,'session-settings-option session-settings-back');
      control.setAttribute('aria-label','返回 · '+label);
      return control;
    }
    settingsSubmenu(setting,label,value,open) {
      const row = button('',open,'session-settings-option session-settings-submenu');
      row.dataset.settingsSubmenu = setting;
      row.append(make('span',null,label),make('span','session-settings-submenu-value',value));
      return row;
    }
    beginAgentClone(clone) {
      const position = this.position(true);
      this.app.annotations?.cancel(); this.agentClone = clone;
      const panel = this.agentClonePanel;
      panel.setAttribute('role','group');
      const content = make('div','session-agent-clone-description');
      const title = make('strong',null,'使用 '+clone.title+' 创建新任务');
      title.id = 'session-agent-clone-'+this.page;
      panel.setAttribute('aria-labelledby',title.id);
      content.append(title,make('span',null,'新任务会继承当前任务的上下文。'));
      const controls = make('div','session-agent-clone-options');
      const actions = make('div','session-agent-clone-actions');
      const cancel = button('取消',() => {
        if (this.agentClone !== clone || clone.sending) return;
        const position = this.position(true);
        this.agentClone = undefined; this.updateComposer(); this.keepComposerPosition(position); this.modelButton.focus({preventScroll:true});
      },'session-quiet');
      const confirm = button('创建任务',() => void this.confirmAgentClone(clone),'session-confirm-submit');
      const note = make('div','session-dialog-status'); note.setAttribute('role','status');
      Object.assign(clone,{cancel,confirm,note,controls});
      actions.append(cancel,confirm); panel.replaceChildren(content,controls,actions,note);
      this.updateAgentCloneOptions(clone);
      this.updateComposer(); this.keepComposerPosition(position);
      cancel.focus({preventScroll:true});
    }
    updateAgentCloneOptions(clone) {
      const position = this.position(true);
      const {controls,note,confirm} = clone;
      controls.replaceChildren(); controls.hidden = !clone.model;
      const model = contextualModel(clone.models.find(item => item.id === clone.model),clone.context);
      const provider = clone.providers.find(item => item.id === clone.provider);
      clone.thinking = cloneReasoningEffort(model,clone.thinking);
      if (model) controls.append(
        make('span','session-agent-clone-model',[provider?.displayName || clone.provider,model.displayName || model.id].filter(Boolean).join(' · ')),
        make('span','session-agent-clone-thinking','思考强度 · '+(effortLabel(clone.thinking) ?? '默认')),
      );
      confirm.disabled = clone.loading || !model && !clone.useAgentDefault;
      note.textContent = clone.loading ? '正在读取模型…' : clone.warning || (model ? ''
        : clone.useAgentDefault ? '将使用 Agent 默认模型，创建后可查看模型选项。' : '没有可选模型。');
      note.classList.toggle('session-error',!clone.loading && confirm.disabled);
      note.hidden = !note.textContent;
      this.keepComposerPosition(position);
    }
    async confirmAgentClone(clone) {
      const grant = this.csrf;
      const {task,request,agent,provider,model,context,thinking,cancel,confirm,note} = clone;
      const current = () => this.csrf === grant && this.task?.id === task && this.agentClone === clone && !this.newDraft && !this.disposed;
      if (!grant || !current() || this.selecting || clone.sending || confirm.disabled || this.task.status === 'closed') return;
      clone.sending = cancel.disabled = confirm.disabled = true;
      note.classList.remove('session-error'); note.textContent = '正在创建任务…'; note.hidden = false;
      try {
        const {id,warning} = await this.fetch('/task-clone',{body:{task,request,agent,provider,model,context,thinking},timeout:300_000});
        if (this.csrf === grant && !this.disposed) void this.loadGroups(true);
        if (current()) {
          await this.choose(id);
          if (warning && this.task?.id === id) this.setChatError(warning);
        }
      } catch (error) {
        if (current()) {
          note.textContent = error.status ? error.message : '暂未确认创建结果，可以重试。';
          note.classList.add('session-error');
        }
      } finally { clone.sending = cancel.disabled = confirm.disabled = false; }
    }
    closeSettingsMenu(focus = false,dismissed = false) {
      const view = this.settingsMenuState; if (!view) return;
      this.settingsMenuState = undefined; view.events.abort();
      this.settingsMenu.hidden = true; view.anchor.setAttribute('aria-expanded','false');
      const replaced = view.onClose?.(dismissed);
      if (focus && !replaced && !view.anchor.disabled) view.anchor.focus({preventScroll:true});
    }
    renderSuggestionSettings(dialog,addPage) {
      this.suggestions.renderSettings(dialog,value => Object.hasOwn(effortNames,value) ? effortNames[value] : value,addPage);
    }
    readComposerModelCatalog(agent,provider,refresh = false) {
      const previous = this.composerModelCatalog, grant = this.csrf;
      const same = previous && previous.grant === grant && previous.agent === agent
        && (previous.provider === provider || !previous.provider && previous.data?.provider === provider);
      if (same && (!refresh || !previous.settled)) return previous;
      previous?.controller.abort();
      const controller = new AbortController();
      const entry = this.composerModelCatalog = {agent,provider,grant,controller,data:same ? previous.data : undefined};
      entry.result = this.fetch('/draft-settings',{params:{agent,provider},signal:controller.signal,timeout:60_000})
        .then(data => {
          entry.data = data;
          if (this.composerModelCatalog === entry && this.csrf === grant && !this.disposed) this.updateComposer();
          return data;
        }).finally(() => { entry.settled = true; });
      void entry.result.catch(() => {});
      return entry;
    }
    openDraftSettings(source,preferred) {
      if (!source.agents?.length || !source.agent || source.sending) return;
      const view = this.openSettingsMenu(preferred,source.id,source);
      if (!view) return;
      const draft = {...source};
      view.onClose = dismissed => {
        if (!dismissed || this.newDraft !== source || source.sending) return;
        for (const key of ['agent','provider','model','context','thinking','defaultModel','request']) source[key] = draft[key];
        this.saveNewTaskDraft(); this.updateComposer();
      };
      this.mountDraftModelPicker(view,draft,preferred,() => { draft.request = uuid(); });
    }
    mountDraftModelPicker(view,draft,preferred,save,readPreferences) {
      let chosenEffort = draft.thinking;
      const {menu,choices,current,showNote,signal} = view;
      const thinkingOnly = preferred === 'thinking';
      const navigation = make('div','session-settings-navigation'); menu.prepend(navigation);
      let catalog, submenu, loading, expandedModel;
      const agents = draft.agents.map(item=>[item.name,item.title || item.name]);
      const back = () => {
        const setting = submenu; submenu = undefined; render(setting);
      };
      const render = (focusSetting = document.activeElement?.dataset.settingsSubmenu) => {
        const providers = catalog?.providers ?? [];
        const sections = thinkingOnly ? [] : [
          {setting:'agent',label:'Agent',items:agents,selected:draft.agent},
          {setting:'provider',label:'Provider',items:providers.map(item=>[item.id,item.displayName || item.id]),selected:catalog?.provider},
        ].filter(section=>section.items.length > 1 || section.setting === 'provider' && catalog?.responses ||
          section.setting === 'agent' && view.nativeAgent);
        const selected = readPreferences ? settingsModel(catalog,draft.model) : composerModel(catalog,draft);
        const levels = selected?.supportedReasoningEfforts ?? [];
        const effort = readPreferences ? draft.thinking ?? '' : modelReasoningEffort(selected,draft.thinking,catalog?.thinking);
        const efforts = levels.map(item=>[item.value,effortLabel(item.value,' · ')]);
        if (readPreferences && levels.length) efforts.unshift(['',catalog.responses ? '接口默认' : '最低可用']);
        if (!thinkingOnly && efforts.length) sections.push({setting:'thinking',label:'思考强度',items:efforts,selected:effort});
        const section = sections.find(item=>item.setting === submenu);
        submenu = section?.setting;
        const setting = submenu || (thinkingOnly ? 'thinking' : 'model');
        const label = section?.label ?? (thinkingOnly ? '思考强度' : '模型');
        const items = section?.items ?? (thinkingOnly ? efforts : (catalog?.models ?? []).map(item=>[item.id,item.displayName || item.id]));
        const chosen = section ? section.selected : thinkingOnly ? effort : draft.follow ? undefined : selected?.id;
        const pick = value => {
          if (!current()) return;
          if (setting === 'thinking') {
            chosenEffort = value;
            if (value !== chosen || draft.follow) { draft.thinking = value || undefined; save(); }
            if (thinkingOnly) this.closeSettingsMenu(true,true); else back();
            return;
          }
          if (section) {
            if (value === chosen) { back(); return; }
            if (setting === 'agent' && value === view.nativeAgent) chosenEffort = undefined;
            Object.assign(draft,{provider:undefined,model:undefined,context:undefined,thinking:readPreferences ? chosenEffort : undefined,
              ...(setting === 'agent' ? {permissions:undefined} : {}),defaultModel:undefined,[setting]:value});
            expandedModel = undefined;
            catalog = setting === 'provider' ? {providers,provider:value,models:[]} : undefined;
            save(); showNote('正在读取…'); back(); void load();
            return;
          }
          expandedModel = expandedModel === value ? undefined : value;
          if (value !== chosen) {
            if (draft.provider && draft.provider !== catalog.provider) draft.provider = catalog.provider;
            draft.model = value;
            const model = settingsModel(catalog,value);
            if (!readPreferences) draft.context = contextOption(model)?.modelBackendVariant;
            draft.thinking = supportedReasoningEffort((readPreferences ? model : composerModel(catalog,draft))?.supportedReasoningEfforts,chosenEffort);
            save();
          }
          render();
        };
        menu.setAttribute('aria-label',section ? '选择 '+label : thinkingOnly ? '选择思考强度' : '模型设置');
        const group = make('div'); group.dataset.setting = setting;
        group.setAttribute('role','group'); group.setAttribute('aria-label',label);
        choices.replaceChildren(group);
        const option = setting === 'model' ? this.modelOptions(group,catalog?.models ?? [],chosen,draft.context,pick,readPreferences ? undefined : value => {
          if (!current()) return;
          draft.context = value;
          draft.model = chosen;
          const model = composerModel(catalog,draft);
          draft.thinking = supportedReasoningEffort(model?.supportedReasoningEfforts,chosenEffort);
          save(); render();
        },expandedModel) : this.settingsOptions(group,items,chosen,pick);
        navigation.replaceChildren();
        let focused;
        if (!section && readPreferences) {
          const row = this.settingsOption('跟随当前任务',draft.follow,() => {
            if (!current() || draft.follow) return;
            loading = undefined;
            Object.assign(draft,view.follow,{follow:true,thinking:undefined});
            chosenEffort = catalog = undefined;
            save(true); showNote('正在读取…'); render(); void load();
          });
          navigation.append(row);
          if (draft.follow) focused = row;
        }
        if (section) {
          navigation.append(this.settingsBack(label,back));
        } else for (const entry of sections) {
          const row = this.settingsSubmenu(entry.setting,entry.label,entry.items.find(([value]) => value === entry.selected)?.[1] || '默认',
            () => { submenu = entry.setting; render(); });
          navigation.append(row);
          if (entry.setting === focusSetting) focused = row;
        }
        navigation.hidden = !navigation.firstElementChild;
        focused ??= option;
        (focused || navigation.firstElementChild || menu).focus({preventScroll:true});
        focused?.scrollIntoView({block:'nearest'});
      };
      menu.addEventListener('keydown',event => {
        const entry = event.target.closest('[data-settings-submenu]');
        if (submenu ? event.key === 'ArrowLeft' || event.key === 'Escape' : entry && event.key === 'ArrowRight') {
          event.preventDefault(); event.stopPropagation();
          if (submenu) back(); else entry.click();
        }
      },{signal});
      const load = async () => {
        const requestedProvider = draft.provider;
        const pending = loading = readPreferences ? readPreferences(draft.agent,requestedProvider)
          : this.readComposerModelCatalog(draft.agent,requestedProvider,true).result;
        try {
          const data = await pending;
          if (!current() || loading !== pending) return;
          const providers = data.providers ?? [], unavailable = requestedProvider && data.provider !== requestedProvider;
          if (readPreferences) {
            const model = settingsModel(data,draft.model) ?? settingsModel(data) ?? data.models.find(item => !item.unavailable);
            const missing = draft.model && draft.model !== model?.id;
            catalog = data;
            draft.provider = data.provider;
            draft.model = model?.id;
            draft.thinking = supportedReasoningEffort(model?.supportedReasoningEfforts,chosenEffort);
            showNote(unavailable || missing ? '原模型不可用，请重新选择。' : data.warning || (!model ? '没有可选模型。' : ''));
            if (!submenu) render();
            return;
          }
          const {provider:oldProvider,model:oldModel,thinking:oldThinking,context:oldContext} = draft;
          const task = this.task;
          const inherited = task && task.id === draft.sourceTask && task.agent === draft.agent && task.provider === draft.provider
            && task.model === draft.model && task.context === draft.context && task.thinking === draft.thinking;
          if (!inherited) {
            if (unavailable) Object.assign(draft,{provider:undefined,model:undefined,context:undefined,thinking:undefined});
            if (providers.length === 1) draft.provider = data.provider;
            if (data.models.length && draft.model && !data.models.some(item=>item.id === draft.model)) draft.model = undefined;
          }
          const selected = composerModel(data,draft);
          if (draft.context && !contextOption(selected,draft.context)) draft.context = contextOption(selected)?.modelBackendVariant;
          if (!inherited && selected && draft.thinking && !selected.supportedReasoningEfforts.some(item=>item.value === draft.thinking)) draft.thinking = undefined;
          draft.defaultModel = data.model;
          if (oldProvider !== draft.provider || oldModel !== draft.model || oldThinking !== draft.thinking || oldContext !== draft.context) save();
          else this.updateComposer();
          const empty = thinkingOnly ? !selected?.supportedReasoningEfforts.length : !data.models.length;
          catalog = data;
          showNote(unavailable ? '之前选择的 Provider 已不可用。' : data.warning
            || (empty ? thinkingOnly ? '当前模型不支持切换思考强度。'
              : data.useAgentDefault
                ? '首条消息使用 Agent 默认模型，创建会话后可查看可用选项。' : '没有可选模型。' : ''));
          if (submenu !== 'agent') render();
        } catch (error) {
          if (current() && loading === pending) showNote(error.message,true);
        }
      };
      render();
      void load();
      return load;
    }
    setChatError(message, retry = false, action) {
      if (!this.chatError?.isConnected) return;
      this.chatError.replaceChildren(make('span',null,message)); this.chatError.hidden = !message;
      if (retry || action) this.chatError.append(button('重试',action || (() => this.refreshConversation(true)),'session-quiet'));
    }
    renderChatHeader() {
      const task = this.task, draft = Boolean(this.newDraft);
      setText(this.chatTitle,draft ? this.newDraft.ephemeral ? '临时任务 · 重启后清除' : '新建任务' : task ? task.title || '未命名任务' : '聊天');
      this.chatMeta.hidden = draft || !task;
      this.turnNavigation?.sync();
      this.renderChatGroup(draft ? undefined : task);
      if (draft) return;
      this.app.updateTaskTitle(task);
      if (!task) return;
      const {totalTokens,storageSize} = task.metrics ?? {};
      const items = [
        [this.chatState,task.ephemeralEnded ? '临时任务已结束' : this.chatStatus(task)],
        [this.chatAgent,task.agent],
        [this.chatTokens,Number.isSafeInteger(totalTokens) ? headerTokens.format(totalTokens)+' tokens' : ''],
        [this.chatStorage,storageSize ? '磁盘 '+storageSize : ''],
      ];
      for (const [node,text] of items) {
        setText(node,text || ''); node.hidden = !text;
      }
      this.chatState.dataset.status = task.status;
    }
    chatStatus(task) {
      const origin = task.external ? (task.codexChat ? '外部会话 · ' : '外部会话 · 只读 · ') : task.ephemeral ? '临时任务 · ' : '';
      return origin + (task.codexChat && this.chatLock?.task === task.id ? '已占用' : status(task.status));
    }
    renderChatGroup(task) {
      const group = task?.feishuGroup, link = this.chatGroup, create = this.chatGroupCreate, before = link.dataset.groupId;
      const creating = this.creatingChatGroups.has(task?.id);
      create.hidden = !task || Boolean(task.external) || task.ephemeral || Boolean(group) || task.status === 'closed';
      create.disabled = creating;
      const createLabel = creating ? '正在创建飞书群' : '创建并打开飞书群';
      labelButton(create,createLabel);
      if (create.dataset.tooltip !== createLabel) create.dataset.tooltip = createLabel;
      if (link.hidden !== !group) link.hidden = !group;
      if (!group) { delete link.dataset.groupId; link.removeAttribute('href'); return; }
      if (before !== group.id) link.dataset.groupId = group.id;
      if (link.getAttribute('href') !== group.url) link.href = group.url;
      const privateChat = group.chatType === 'p2p';
      const openLabel = privateChat ? '打开机器人私聊' : '打开飞书群';
      const label = group.name ? openLabel+' · '+group.name : openLabel;
      labelButton(link,label);
      if (link.dataset.tooltip !== (group.name || openLabel)) link.dataset.tooltip = group.name || openLabel;
      const detail = (privateChat ? '会话 ID ' : '群 ID ')+group.id;
      if (link.dataset.tooltipDetail !== detail) link.dataset.tooltipDetail = detail;
      if (!privateChat && !group.name && before !== group.id) {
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
      const task = this.task, grant = this.csrf, generation = this.generation;
      if (!grant || !task || this.newDraft || this.selecting || task.feishuGroup || task.status === 'closed' || this.creatingChatGroups.has(task.id)) return;
      const current = () => !this.disposed && this.csrf === grant && !this.newDraft && this.task?.id === task.id;
      const focused = document.activeElement === this.chatGroupCreate;
      this.creatingChatGroups.add(task.id); this.renderChatGroup(task); this.setChatError('');
      let created;
      try {
        const {group} = await this.fetch('/task-feishu-group',{body:{task:task.id},timeout:60_000});
        if (current()) created = this.task.feishuGroup = group;
      } catch (error) {
        if (current()) this.setChatError(error.message);
      } finally {
        this.creatingChatGroups.delete(task.id);
        if (current()) {
          this.renderChatGroup(this.task);
          if (focused && !this.chatGroup.hidden && (document.activeElement === this.chatGroupCreate || document.activeElement === document.body))
            this.chatGroup.focus({preventScroll:true});
          if (created?.url && generation === this.generation) this.chatGroup.click();
        }
      }
    }
    renderConversation() {
      this.renderChatHeader(); this.redraw({restoreScroll:false}); this.updateComposer();
      this.older.hidden = !this.more;
      this.restorePosition();
    }
    setRemovedHistory(history = []) {
      const task = this.task?.id, previous = this.removedHistory, groups = new Map();
      for (const info of history) {
        if (!task || !info.count) continue;
        const group = previous?.get(info.revision);
        groups.set(info.revision,group?.task === task && group.info.count === info.count && group.info.anchor === info.anchor
          ? group : this.createRemovedHistory(task,info));
      }
      this.removedHistory = groups;
      for (const [revision,group] of previous || []) {
        if (group === groups.get(revision)) continue;
        group.request?.abort(); group.node.remove();
        for (const node of group.turns.children) {
          if (node.dataset.turn) { this.turnVisibility?.unobserve(node); this.turnNodes.delete(node.dataset.turn); }
        }
      }
    }
    createRemovedHistory(task,info) {
      const node = make('details','session-removed-history'), summary = make('summary',null,`重置移除的轮次 · ${info.count}`);
      const turns = make('div','session-removed-turns'), notice = make('div','session-muted');
      notice.setAttribute('role','status');
      const group = {info,task,node,turns,notice};
      group.more = button('加载更多轮次',() => this.loadRemovedHistory(group),'session-more');
      group.more.hidden = true;
      node.append(summary,turns,notice,group.more);
      this.bindExecutionSummary(node,summary);
      node.ontoggle = () => { if (node.open && !group.loaded && group.more.hidden) void this.loadRemovedHistory(group); };
      return group;
    }
    positionRemovedHistory() {
      const last = new Map();
      for (const {node,info} of this.removedHistory.values()) {
        const anchor = last.get(info.anchor) || this.turnNodes.get(info.anchor)?.node;
        // The anchor may be on an older page, or inside a later reset's history.
        const parent = anchor?.parentElement || (!info.anchor && !this.more ? this.timeline : null);
        if (!parent) { node.remove(); continue; }
        const next = anchor ? anchor.nextSibling : parent.firstChild;
        if (next !== node) parent.insertBefore(node,next);
        last.set(info.anchor,node);
      }
    }
    async loadRemovedHistory(group) {
      const active = () => this.removedHistory.get(group.info.revision) === group && this.task?.id === group.task;
      if (group.request || !active()) return;
      const request = group.request = new AbortController();
      const current = () => active() && !request.signal.aborted;
      group.more.disabled = true; group.notice.textContent = '正在读取轮次…';
      try {
        const data = await this.fetch('/reset-history',{params:{task:group.task,revision:group.info.revision,after:group.next},signal:request.signal});
        if (!current()) return;
        group.turns.append(...data.turns.map(turn => this.renderTurn(turn)));
        this.positionRemovedHistory();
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
    redraw({restoreScroll = true,liveTurn} = {}) {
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
        this.timeline.replaceChildren(...(this.removedHistory.size || messages.size ? []
          : [make('div','session-empty','还没有对话。发送一条消息，开始新的轮次。')]));
        this.turnVisibility?.disconnect();
        for (const [id,entry] of this.turnNodes) if (!entry.turn?.removed) this.turnNodes.delete(id);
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
          const node = this.renderTurn(turn,messages.get(turn.promptRequestId),pendingSteers,turn.id === liveTurn);
          let next = previous ? previous.nextSibling : this.timeline.firstChild;
          while (next?.classList?.contains('session-removed-history')) next = next.nextSibling;
          if (node !== next) {
            if (typeof this.timeline.moveBefore === 'function' && node.isConnected) this.timeline.moveBefore(node,next);
            else this.timeline.insertBefore(node,next);
          }
          previous = node;
        }
      }
      this.positionRemovedHistory();
      this.renderOutbox(messages,matched);
      for (const image of removed) if (!this.chatImageHandoffs.has(image.src)) revokeAttachment(image);
      for (const [src,handoff] of this.chatImageHandoffs) {
        if (!handoff.image.isConnected && ![...this.turnNodes.values()].some(entry => entry.searchIndex && entry.content.contains(handoff.image))) {
          this.releaseChatImageHandoff(src);
        }
      }
      this.renderExecutionStatus();
      this.pendingPosition = position;
      if (restoreScroll) this.restorePosition();
    }
    createTurnEntry(separateTurn) {
      const content = make('div','session-turn-content');
      if (!separateTurn) return {node:content,content,rows:new Map()};
      const node = make('article','session-turn'), meta = make('div','session-turn-meta');
      meta.hidden = true; node.append(content);
      return {node,content,meta,rows:new Map()};
    }
    renderTurn(turn,op,steers,live = false,child) {
      const entries = child?.entries ?? this.turnNodes;
      let entry = entries.get(turn.id);
      if (!entry) {
        const outgoing = child || turn.removed ? undefined : this.outboxRows.get(turn.promptRequestId);
        entry = outgoing?.meta ? outgoing : this.createTurnEntry(true);
        entries.set(turn.id,entry);
        if (child) {
          entry.node.className = 'session-subagent-turn';
          entry.node.dataset.childTurn = turn.id;
        } else {
          entry.node.dataset.turn = turn.id;
          if (!turn.removed) this.turnVisibility?.observe(entry.node);
        }
      }
      const error = op?.error, closed = this.task.status === 'closed';
      const editable = !child && this.task.capabilities?.reset !== false && !this.task.external && !this.task.ephemeral && !closed && !turn.removed && Boolean(this.head);
      const active = !child && !closed && turn.id === this.head && !turn.final && (turn.status === 'starting' || turn.status === 'running' || turn.status === 'tool_running');
      const steerState = steers && JSON.stringify(steers.map(([id,message]) => [id,message.error,message.stale,message.accepted,message.restored]));
      const forkSource = !child && this.task.forkSource?.turn === turn.id ? this.task.forkSource : undefined;
      const capabilities = this.task.capabilities;
      const forkable = capabilities?.fork !== false && (!capabilities?.forkLatestOnly
        || (!closed && turn.id === this.head && turn.status === 'completed'));
      if (entry.turn === turn && entry.error === error && entry.closed === closed && entry.active === active && entry.steerState === steerState && entry.editable === editable && entry.forkSource === forkSource && entry.forkable === forkable) return entry.node;
      const signature = JSON.stringify([turn,error,closed,active,steerState,editable,forkSource,forkable]);
      Object.assign(entry,{turn,error,closed,active,steerState,editable,forkSource,forkable});
      if (entry.signature === signature) return entry.node;
      entry.signature = signature;
      entry.node.classList.toggle('session-fork-point',Boolean(forkSource));
      setText(entry.meta,[['completed','starting','running','tool_running'].includes(turn.status) ? null : status(turn.status),turn.summary?'仅有摘要':null,turn.delivered === false?'飞书待投递':null].filter(Boolean).join(' · '));
      entry.meta.hidden = !entry.meta.textContent;
      const rows = new Map(), usedGroups = new Set();
      const lastItem = live && !turn.answer ? turn.timeline.findLast(item => item.kind !== 'system') : undefined;
      const revealing = live && (turn.answer ? 'answer' : lastItem?.kind === 'assistant' ? 'activity:'+lastItem.id : undefined);
      const visibleTools = turn.compact ? new Set(turn.timeline.flatMap(item => item.kind === 'execution' ? item.tools.map(tool => tool.id) : [])) : undefined;
      const groupsByTool = new Map();
      for (const existing of entry.rows.values()) {
        for (const toolId of existing.rows?.keys() || []) groupsByTool.set(toolId,existing);
      }
      const place = (key, value, build) => {
        const old = entry.rows.get(key), signature = JSON.stringify(value);
        rows.set(key,old?.signature === signature ? old : {signature,node:build()});
      };
      const message = (key, role, text, images, answer, note, outgoing, files, request, startedAt, quotes, editText, messageId, skills) => {
        if (child && role === 'user') {
          place(key,[text,images],() => {
            const prompt = this.disclosure('session-tool session-subagent-prompt',key === 'prompt' ? '任务指令' : '追加指令');
            this.setExecutionIcon(prompt,'think');
            prompt.body.append(this.messageNode(role,text,images?.map(src => src && workspaceClient.resource(src))));
            return prompt.node;
          });
          return;
        }
        const previous = entry.rows.get(key) ?? this.outboxRows.get(request)?.rows.get('prompt');
        startedAt ??= previous?.startedAt;
        const edit = editable && !outgoing?.error && editText !== undefined
          ? {turn:turn.id,message:messageId,text:editText} : undefined;
        const signature = JSON.stringify([role,text,images,answer,note,outgoing?.error,outgoing?.error && this.task.status,files,startedAt,quotes,edit,skills]);
        if (previous?.signature === signature) { rows.set(key,previous); return; }
        if (this.sentPromptEdit && previous?.node.contains(this.sentPromptEdit.form)) { rows.set(key,previous); return; }
        const animate = key === revealing && this.outputReveal.enabled && !this.newDraft && this.body.clientHeight;
        const before = animate ? outputBody(previous?.node)?.textContent ?? '' : undefined;
        if (before === undefined) this.outputReveal.finish(previous?.node);
        const imageUrls = images?.map(src => src && workspaceClient.resource(src));
        const node = this.messageNode(role,text,imageUrls,answer,note,outgoing,files,startedAt,quotes,edit,skills);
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
        } else {
          rows.set(key,{signature,node,startedAt});
          if (!previous && role === 'user' && turn.id === this.head) this.animateIncomingPrompt(node,request,text);
        }
        if (edit) {
          // Live updates clone newly added controls. Bind to the row that survived the patch.
          const row = rows.get(key).node, control = row.querySelector('.session-edit-sent-message');
          control.onclick = () => this.openSentPromptEdit(row,row.querySelector('.session-message.user'),control,{...edit,head:this.head,images:imageUrls,files,quotes,skills});
        }
        if (richHtml(answer).includes('data-diagram')) bindChatDiagrams(rows.get(key).node);
        if (before !== undefined) this.outputReveal.update(rows.get(key).node,before);
      };
      let awaitingOutput = !turn.answer;
      if (turn.prompt || turn.promptImages?.length || turn.promptFiles?.length || turn.promptQuotes?.length || turn.promptSkills?.length)
        message('prompt','user',turn.prompt,turn.promptImages,undefined,undefined,op,turn.promptFiles,turn.promptRequestId,turn.startedAt,turn.promptQuotes,turn.editText,undefined,turn.promptSkills);
      for (const item of turn.timeline) {
        if (active && item.kind === 'system' && item.id === turn.modelQueue?.id) continue;
        const key = item.kind === 'user' && item.requestId ? 'steer:'+item.requestId : 'activity:'+item.id;
        if (item.kind === 'subagent') {
          if (!child?.path.includes(item.id)) rows.set(key,this.subagentGroup(turn,item,entry.rows.get(key),child));
        }
        else if (item.kind === 'execution') {
          const exact = entry.rows.get(key);
          const old = exact && !usedGroups.has(exact) ? exact
            : item.tools.map(tool => groupsByTool.get(tool.id)).find(group => group && !usedGroups.has(group));
          const group = this.executionGroup(turn,item,old,visibleTools);
          usedGroups.add(group); rows.set(key,group);
        }
        else if (item.kind === 'reasoning') rows.set(key,this.thinkingSummary(item,entry.rows.get(key)));
        else if (item.kind === 'user') message(key,'user',item.text,item.images,undefined,undefined,undefined,item.files,item.requestId,item.startedAt,item.quotes,item.editText,item.id,item.skills);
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
        const queue = turn.modelQueue;
        place('pending-output',queue ?? label,() => {
          if (!queue) return this.pendingOutput(label);
          const node = this.pendingOutput(queue.label+' · 已等待 ');
          const time = make('time',null,executionClock(Math.max(0,Math.floor((Date.now()-queue.startedAt)/1000))));
          time.dataset.queueStart = queue.startedAt;
          node.append(time); return node;
        });
      }
      if (turn.hasDetails) rows.set('overview',this.executionOverview(turn,entry.rows.get('overview')));
      if (turn.compact) place('compact',true,() => make('p','session-muted session-compact','此轮的部分活动记录已不可用。'));
      if (turn.answer) message('answer','assistant',undefined,undefined,turn.answer);
      if (turn.error) place('error',turn.error,() => make('p','session-error session-turn-error',turn.error));
      if (turn.status === 'waiting_for_approval' && turn.approval)
        place('approval',turn.approval,() => this.approvalNode(turn));
      const answerActions = Boolean(turn.final && turn.answerExport);
      if (!child && (answerActions || turn.completedAt != null || turn.durationMs != null || turn.usage?.length)) {
        place('answer-actions',[turn.status,turn.previewUrl,closed,answerActions,turn.removed,forkable],
          () => this.answerActions(turn,closed,answerActions,forkable));
        const actions = rows.get('answer-actions');
        const metadata = JSON.stringify([turn.completedAt,turn.durationMs,turn.usage]);
        if (actions.metadata !== metadata) {
          this.updateAnswerMetadata(actions.node.querySelector('.session-answer-timing'),turn);
          actions.metadata = metadata;
        }
      }
      if (!rows.size) place('waiting',true,() => make('div','session-muted','正在等待 Agent 的输出…'));
      rows.set('meta',entry.rows.get('meta') ?? {node:entry.meta});
      if (forkSource) place('fork-source',forkSource,() => this.forkSourceNode(forkSource));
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
    forkSourceNode(source) {
      const row = make('div','session-fork-source');
      const title = source.task
        ? button(source.title,() => void this.choose(source.task,{position:{chat:{turn:source.turn,offset:0}}}),'session-fork-title')
        : make('span','session-fork-title',source.title);
      title.dataset.tooltip = source.title;
      if (source.task) title.setAttribute('aria-label','打开来源会话 ' + source.title);
      row.append(this.app.createIcon('branch'),make('span',null,'分支来自'),title);
      return row;
    }
    answerActions(turn,closed,showActions,forkable) {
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
        if (action === 'fork' && !forkable) continue;
        if ((action === 'reset' || action === 'fork') && (turn.removed || this.task.ephemeral || this.task.external || this.task.capabilities?.[action] === false)) continue;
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
          share.href = workspaceClient.resource(turn.previewUrl);
          share.target = '_blank'; share.rel = 'noopener noreferrer';
        } else { share.type = 'button'; share.disabled = true; }
        share.dataset.answerAction = 'share'; share.dataset.tooltip = '分享 · 打开 Turn Preview';
        labelButton(share,share.dataset.tooltip);
        share.append(this.app.createIcon('share'));
        row.append(share,this.turnNavigation.markButton(turn.id,'session-answer-action'),feedback);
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
            this.taskPages.delete(task);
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
    quoteJump(source,quote) {
      if (source.path) return () => this.app.openQuoteFile(source);
      if (source.turn) return () => void this.jumpToQuoteTurn(source.turn.split(' → ')[0],quote);
      if (source.sessionId) return () => void this.choose(source.sessionId);
      if (source.url) return () => this.app.openQuoteWeb(source.url);
      if (source.commitId) return () => void this.app.openQuoteCommit(source);
    }
    messageNode(role,text,images,answer,note,outgoing,files,startedAt,quotes,edit,skills) {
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
          if (item.displaySize) void item.displaySize.then(size => this.applyChatImageSize(image,size));
        }
        node.append(attachments);
      }
      if (skills?.length) {
        const list = make('div','session-message-skills');
        for (const skill of skills) {
          const label = make('span','session-message-skill','$'+skill.name); label.dataset.tooltip = skill.path; list.append(label);
        }
        node.append(list);
      }
      const promptText = text || (role === 'user' && quotes?.some(item => item.kind === 'annotation')
        ? workspacePromptAnnotationInstruction : '');
      if (promptText) node.append(make('div','session-message-text',promptText));
      for (const {source,quote,note} of quotes || []) {
        const block = make('blockquote','session-prompt-quote');
        for (const entry of source.files || [source]) {
          if (block.childElementCount) block.append(' · ');
          const label = entry.directory ? entry.path : sourceTitle(entry);
          const jump = this.quoteJump(entry,quote);
          const title = jump ? button(label,jump,'session-quote-title session-quote-jump') : make('span','session-quote-title',label);
          title.dataset.tooltip = note ? '批注来源' : '引用来源';
          title.dataset.tooltipDetail = quoteDetails(entry);
          title.dataset.tooltipHoverOnly = '';
          block.append(title);
          if (quote && !source.files && quote !== label && !fileLineSource(entry)) block.append(make('span','session-quote-text',quote));
        }
        if (note) block.append(make('span','session-quote-note',note));
        node.append(block);
      }
      if (files?.length) {
        const list = make('ul','session-message-files');
        for (const [index,file] of files.entries()) {
          const item = make('li');
          const preview = (file.url || file.id && outgoing) && FilePreview.kind(file.name);
          const label = preview ? button('',null,'session-file-preview-link')
            : make(file.url?'a':'span');
          label.classList.add('session-message-file');
          label.append(this.app.createIcon(preview || 'file'),make('span',null,file.name));
          if (preview) {
            if (file.url) label.dataset.attachmentUrl = file.url;
            else { label.dataset.attachmentRequest = outgoing.payload.request; label.dataset.attachmentId = file.id; }
            labelButton(label,(preview === 'video' ? '预览视频 ' : '预览压缩包 ')+file.name);
          } else if (file.url) label.href = file.url;
          item.append(label);
          outgoing?.upload?.attach(item,file.name,index);
          list.append(item);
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
      const meta = make('div','session-prompt-meta');
      if (Number.isFinite(startedAt) && startedAt > 0) meta.append(chatTime(startedAt,'session-prompt-time'));
      if (edit) {
        const control = iconButton('编辑消息','M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L9 17l-4 1 1-4Z','session-answer-action session-edit-sent-message',null);
        control.dataset.tooltip = ''; meta.append(control);
      }
      if (meta.childElementCount) row.append(meta);
      return row;
    }
    bindPromptSelection(form,input,strip,attachments,onCut) {
      const clear = () => form.removeAttribute('data-attachments-selected');
      const full = () => input.selectionStart === 0 && input.selectionEnd === input.value.length;
      const selectAll = () => {
        input.focus({preventScroll:true});
        input.select();
        form.setAttribute('data-attachments-selected','');
      };
      input.setAttribute('aria-keyshortcuts',((input.getAttribute('aria-keyshortcuts') || '')+' Control+A Meta+A').trim());
      for (const type of ['blur','input','paste','pointerdown']) input.addEventListener(type,clear);
      let draggingAll = false;
      input.addEventListener('selectionchange',() => {
        if (full()) return;
        // The browser can keep adjusting the native range while the mouse is held.
        if (draggingAll) input.select();
        else clear();
      });
      input.addEventListener('keydown',event => {
        if (event.isComposing || event.keyCode === 229 || input === this.input && this.composing) return;
        if (event.key?.toLowerCase() !== 'a' || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey
          || !attachments().length) return;
        event.preventDefault(); selectAll();
      });
      // Keep native text selection until a mouse drag crosses into the other part of the prompt.
      form.addEventListener('pointerdown',event => {
        if (event.pointerType !== 'mouse' || event.button !== 0 || !attachments().length) return;
        const fromStrip = strip.contains(event.target);
        if (event.target !== input && (!fromStrip || event.target.closest('.session-image-remove'))) return;
        const boundary = fromStrip ? input.getBoundingClientRect().top : strip.getBoundingClientRect().bottom;
        const move = next => {
          if (next.pointerId !== event.pointerId || draggingAll) return;
          const crossed = fromStrip ? next.clientY >= boundary : next.clientY <= boundary;
          if (!crossed && !(fromStrip && !input.value && Math.abs(next.clientX-event.clientX) >= 5)) return;
          if (!form.isConnected || !attachments().length) return;
          draggingAll = true;
          form.setPointerCapture?.(event.pointerId);
          selectAll();
        };
        const finish = end => {
          if (end.type !== 'blur' && end.pointerId !== event.pointerId) return;
          window.removeEventListener('pointermove',move,true);
          window.removeEventListener('pointerup',finish,true);
          window.removeEventListener('pointercancel',finish,true);
          window.removeEventListener('blur',finish);
          if (draggingAll && end.type === 'pointerup' && form.isConnected && attachments().length && !full()) selectAll();
          draggingAll = false;
        };
        window.addEventListener('pointermove',move,true);
        window.addEventListener('pointerup',finish,true);
        window.addEventListener('pointercancel',finish,true);
        window.addEventListener('blur',finish);
      });
      for (const type of ['copy','cut']) input.addEventListener(type,event => {
        if (event.defaultPrevented || !event.clipboardData || type === 'cut' && (input.readOnly || input.disabled)) return;
        if ((this.newDraft ?? this.task)?.ephemeral) return;
        const text = input.value.slice(input.selectionStart,input.selectionEnd);
        const items = form.hasAttribute('data-attachments-selected') && full() ? attachments()
          : attachments().filter(item => item.skill && hasInlineSkill(text,item.skill));
        if (!items.length) return;
        const id = uuid();
        // Only the token crosses the clipboard. Resolve previously sent files on paste.
        const content = inlineSkillText(text,items);
        event.clipboardData.setData('text/plain',content);
        if (items.some(item => item.skill)) event.clipboardData.setData(draftClipboardText,content);
        event.clipboardData.setData(draftClipboardType,id);
        event.preventDefault();
        this.draftFiles.writeClipboard(id,items.map(item => item.imageIndex !== undefined || item.fileIndex !== undefined
          ? {download:item.src || item.url,name:item.name,preview:item.imageIndex !== undefined} : packDraftAttachment(item)));
        if (type === 'cut') {
          input.setRangeText('',input.selectionStart,input.selectionEnd,'end');
          onCut?.(items); input.dispatchEvent(new window.Event('input',{bubbles:true}));
        }
      });
    }
    openSentPromptEdit(row,bubble,control,prompt) {
      if (!this.task || this.task.status === 'closed' || !prompt.head || this.selecting || this.pendingTurnActions.has(this.task.id)
        || !this.turns.some(turn => turn.id === prompt.turn) || this.sentPromptEdit?.saving) return;
      this.closeSentPromptEdit();
      const form = make('form','session-queue-edit-form session-sent-prompt-edit'), input = make('textarea');
      input.rows = 3; input.maxLength = 24_000; input.value = prompt.text; input.setAttribute('aria-label','编辑已发送的消息');
      const actions = make('div','session-queue-edit-actions'), note = make('small','session-queue-edit-note'); note.setAttribute('role','status');
      const cancel = button('取消',() => this.closeSentPromptEdit(true),'session-queue-edit-close');
      const interrupt = activeTurn(this.headStatus) || this.task.status === 'running';
      const send = make('button','session-queue-save',interrupt ? '停止并重发' : '发送'); send.type = 'submit';
      if (interrupt) send.title = '停止当前轮次，回到这条消息之前并重新执行。不会撤销本地文件改动。';
      const items = [
        ...(prompt.images || []).map((src,imageIndex) => ({id:uuid(),imageIndex,src,name:src ? '图片 '+(imageIndex+1) : '图片不可用'})),
        ...(prompt.files || []).map(({name,url},fileIndex) => ({id:uuid(),fileIndex,name,url})),
        ...(prompt.quotes || []).map(draftQuote),
        ...(prompt.skills || []).map(skill => ({id:uuid(),skill})),
      ];
      input.value = inlineSkillText(input.value,items);
      const edit = this.sentPromptEdit = {row,bubble,control,form,input,note,cancel,send,prompt,items,interrupt,task:this.task.id};
      actions.append(note,cancel,send); form.append(input,actions); bubble.hidden = control.hidden = true;
      row.prepend(form);
      this.setupSentPromptAttachments(edit,actions);
      input.oninput = event => {
        if (!event.isComposing) {
          const keep = edit.items.filter(item => !item.skill || hasInlineSkill(input.value,item.skill));
          if (keep.length !== edit.items.length) edit.replace(keep);
        }
        edit.update();
      };
      input.addEventListener('compositionend',() => input.dispatchEvent(new window.Event('input',{bubbles:true})));
      input.onkeydown = event => {
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key === 'Escape') { event.stopPropagation(); this.closeSentPromptEdit(true); }
        else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void this.saveSentPromptEdit(edit); }
      };
      form.onsubmit = event => { event.preventDefault(); void this.saveSentPromptEdit(edit); };
      input.focus();
    }
    setupSentPromptAttachments(edit,actions) {
      const {form,input,note,send,items} = edit;
      const strip = make('div','session-draft-images');
      strip.setAttribute('role','group'); strip.setAttribute('aria-label','编辑消息附件');
      this.bindPromptSelection(form,input,strip,() => edit.items,items => {
        edit.replace(edit.items.filter(item => !items.includes(item) || item.skill && hasInlineSkill(input.value,item.skill)));
      });
      strip.addEventListener('wheel',this.app.scrollbars.scrollStrip,{passive:false});
      const picker = make('input'); picker.type = 'file'; picker.multiple = true; picker.hidden = true;
      const attach = iconButton('添加附件','M12 5v14M5 12h14','session-attach',() => picker.click());
      attach.dataset.tooltip = '';
      const annotation = make('textarea','session-edit-annotation');
      annotation.hidden = true; annotation.rows = 2; annotation.maxLength = workspacePromptQuoteTextLimit;
      annotation.setAttribute('aria-label','编辑批注'); annotation.placeholder = '批注内容';
      edit.update = () => {
        attach.disabled = annotation.readOnly = input.readOnly;
        for (const remove of strip.querySelectorAll('.session-image-remove')) remove.disabled = input.readOnly;
        send.disabled = Boolean(edit.saving || edit.unknown || edit.pasting) || !input.value.trim() && !edit.items.length
          || edit.items.some(item => item.annotation && !validAnnotationNote(item.annotation.note));
      };
      edit.replace = next => {
        if (input.readOnly || this.sentPromptEdit !== edit) return;
        const added = next.length > edit.items.length;
        for (const item of edit.items) if (item.file && !next.includes(item)) revokeAttachment(item);
        if (!next.includes(edit.editing)) { edit.editing = undefined; annotation.hidden = true; }
        edit.items = next; edit.changed = true; edit.payload = undefined; setText(note,'');
        const text = inlineSkillText(input.value,next);
        if (input.value !== text) input.value = text;
        this.renderAttachmentStrip(edit.task,strip,next,edit);
        if (added) strip.scrollLeft = strip.scrollWidth;
        edit.update();
      };
      edit.remove = item => {
        edit.replace(edit.items.filter(other => other !== item));
        input.focus({preventScroll:true});
      };
      edit.editNote = (item,label) => {
        if (input.readOnly) return;
        strip.querySelector('[aria-expanded=true]')?.setAttribute('aria-expanded','false');
        if (edit.editing === item) {
          edit.editing = undefined; annotation.hidden = true;
          return;
        }
        label.setAttribute('aria-expanded','true');
        edit.editing = item; annotation.hidden = false; annotation.value = item.annotation.note;
        annotation.setAttribute('aria-label','编辑批注 · '+attachmentName(item));
        annotation.focus();
      };
      annotation.oninput = () => {
        edit.editing.annotation = {...edit.editing.annotation,note:annotation.value};
        edit.changed = true; edit.payload = undefined; edit.update();
      };
      const add = items => {
        if (input.readOnly || this.sentPromptEdit !== edit) return;
        const {added,notice} = this.appendAttachments(edit.items,items);
        if (added.length > edit.items.length) edit.replace(added);
        setText(note,notice);
      };
      const addFiles = files => add(Array.from(files,file => ({file,preview:true})));
      picker.onchange = () => { addFiles(picker.files); picker.value = ''; };
      input.addEventListener('paste',async event => {
        if (input.readOnly || event.defaultPrevented) return;
        const files = clipboardFiles(event.clipboardData);
        if (files.length) { event.preventDefault(); addFiles(files); return; }
        const id = event.clipboardData?.getData?.(draftClipboardType);
        if (!id || !draftClipboardId.test(id)) return;
        if (event.clipboardData.types?.includes(draftClipboardText)) {
          event.preventDefault(); input.setRangeText(event.clipboardData.getData(draftClipboardText),input.selectionStart,input.selectionEnd,'end');
          input.dispatchEvent(new window.Event('input',{bubbles:true}));
        }
        edit.pasting = (edit.pasting || 0)+1; edit.update();
        try {
          const pasted = await this.readClipboardAttachments(id);
          if (pasted?.length) add(pasted);
          else setText(note,'剪贴板附件不可用，请重新复制。');
        } finally { edit.pasting--; edit.update(); }
      });
      form.ondragover = event => {
        if (!event.dataTransfer?.types.includes('Files')) return;
        event.preventDefault(); event.stopPropagation(); this.composer.removeAttribute('data-drop');
        event.dataTransfer.dropEffect = input.readOnly ? 'none' : 'copy';
        form.toggleAttribute('data-drop',!input.readOnly);
      };
      form.ondragleave = event => { if (!form.contains(event.relatedTarget)) form.removeAttribute('data-drop'); };
      form.ondrop = event => {
        if (!event.dataTransfer?.files.length) return;
        event.preventDefault(); event.stopPropagation(); form.removeAttribute('data-drop'); addFiles(event.dataTransfer.files);
      };
      actions.prepend(attach); form.prepend(strip); input.after(annotation); form.append(picker);
      this.renderAttachmentStrip(edit.task,strip,items,edit); edit.update();
    }
    closeSentPromptEdit(restoreFocus = false) {
      const edit = this.sentPromptEdit;
      if (!edit || edit.saving) return;
      this.sentPromptEdit = undefined;
      for (const item of edit.items) if (item.file) revokeAttachment(item);
      edit.form.remove(); edit.bubble.hidden = edit.control.hidden = false;
      if (restoreFocus) edit.control.focus({preventScroll:true});
    }
    async saveSentPromptEdit(edit) {
      if (edit.saving || edit.send.disabled || this.selecting || this.task?.id !== edit.task || this.pendingTurnActions.has(edit.task)) return;
      if (!edit.retryUncertain && (edit.prompt.head !== this.head || this.task.status === 'starting'
        || (!edit.interrupt && (activeTurn(this.headStatus) || this.task.status === 'running')))) {
        setText(edit.note,'任务的对话已变化，请刷新后重新编辑。'); return;
      }
      const {task,prompt,input,note,cancel,send} = edit, generation = this.generation;
      const current = () => !this.disposed && this.csrf && generation === this.generation && this.task?.id === task;
      this.pendingTurnActions.add(task);
      edit.saving = input.readOnly = cancel.disabled = true;
      edit.update();
      setText(note,edit.interrupt ? '正在停止并重发…' : '正在发送…'); this.setChatError('');
      try {
        if (!edit.payload || edit.payload.text !== input.value.trim()) {
          let attachments;
          if (edit.changed) {
            try {
              attachments = {
                keepImages:edit.items.filter(item => item.imageIndex !== undefined).map(item => item.imageIndex),
                keepFiles:edit.items.filter(item => item.fileIndex !== undefined).map(item => item.fileIndex),
                ...await encodeAttachments(edit.items),
              };
            } catch (error) { setText(note,error.message); return; }
            if (!current()) return;
          }
          edit.payload = {task,turn:prompt.turn,message:prompt.message,head:prompt.head,request:uuid(),text:input.value.trim(),attachments};
        }
        const upload = edit.payload.attachments?.files?.length ? new FileUpload() : undefined;
        upload?.attach(note,'文件');
        this.editSend = {request:edit.payload.request,origin:this.sendOrigin(false,input)};
        const result = await this.fetch('/prompt-edit',{body:edit.payload,timeout:WORKSPACE_UPLOAD_TIMEOUT_MS,upload})
          .finally(() => upload?.finish());
        if (!current()) return;
        if (result.status === 'accepted') {
          edit.saving = false; this.closeSentPromptEdit(); this.taskPages.delete(task);
          await this.refreshConversation(true,{anchor:null,position:{bottom:true}});
        } else if (result.status === 'failed') {
          edit.retryUncertain = Boolean(result.reset);
          const message = result.message || '未能重发消息。';
          setText(note,message);
          if (!edit.form.isConnected) this.setChatError(message,false,() => this.saveSentPromptEdit(edit));
        } else if (result.status === 'pending') {
          edit.retryUncertain = true;
          setText(note,'重发仍在处理，再次点击可核实同一请求。');
        } else {
          edit.unknown = true;
          const message = result.message || '重发结果待核实，请刷新对话。';
          setText(note,message);
          if (!edit.form.isConnected) this.setChatError(message);
        }
      } catch (error) {
        if (current()) {
          const message = error.status ? error.message : '未能确认重发结果。重试会核查同一条请求。';
          setText(note,message);
          if (!error.status) edit.retryUncertain = true;
          if (!edit.form.isConnected) this.setChatError(message,false,() => this.saveSentPromptEdit(edit));
        }
      } finally {
        if (this.editSend?.request === edit.payload?.request) this.editSend = undefined;
        this.pendingTurnActions.delete(task);
        edit.saving = cancel.disabled = false;
        input.readOnly = Boolean(edit.unknown || edit.retryUncertain);
        edit.update();
        if ((!current() || !edit.form.isConnected) && this.sentPromptEdit === edit) this.closeSentPromptEdit();
      }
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
        undefined,undefined,message,message.images.filter(isFileAttachment)
          .map(image=>({name:image.file.name,id:image.id})),message.startedAt,promptQuotes(message.images),undefined,promptSkills(message.images));
    }
    outgoingRow(message,previous,closed = this.task.status === 'closed') {
      const signature = JSON.stringify([message.error,message.error && message.stale,closed]);
      return previous?.signature === signature ? previous : {signature,node:this.outgoingNode(message),startedAt:message.startedAt};
    }
    renderOutbox(messages,matched = new Set()) {
      const entries = new Map();
      for (const [id,message] of messages) {
        if (matched.has(id) || this.task.status !== 'closed' && queuedMessage(message)) continue;
        const entry = this.outboxRows.get(id) ?? this.createTurnEntry(message.payload.action !== 'steer');
        const rows = new Map();
        rows.set('prompt',this.outgoingRow(message,entry.rows.get('prompt')));
        if (!entry.rows.has('prompt') && message.payload.action === 'queue' && message.accepted)
          this.animateIncomingPrompt(rows.get('prompt').node,id);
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
      const rich = make('div','markdown-body'); rich.innerHTML = richHtml(data);
      for (const code of rich.querySelectorAll('pre:not(.text-diagram)>code')) numberChatCode(code,code.classList.contains('language-diff'));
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
          const slot = this.imageViewer.image === current ? this.imageViewer.origin : current;
          slot.replaceWith(replacement);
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
      this.openImage(image);
      return true;
    }
    openImage(image) {
      // A native dialog also restores the control that was focused before it opened.
      this.dismissComposerKeyboard();
      this.applyChatImagePixels(image,[image.naturalWidth,image.naturalHeight]);
      this.imageViewer.show(image);
    }
    openFileDialog(file) {
      this.fileDialog?.close();
      const dialog = this.fileDialog = FilePreview.open(this.app,file);
      dialog.addEventListener('close',() => {
        if (this.fileDialog === dialog) this.fileDialog = undefined;
      },{once:true});
    }
    keepExecutionTitle(summary, change) {
      const body = this.body, title = summary?.getBoundingClientRect();
      const viewport = body?.getBoundingClientRect();
      if (!this.task || !body?.clientHeight || !title || title.bottom <= viewport.top || title.top >= viewport.bottom) {
        change(); return;
      }
      change();
      const shift = summary.getBoundingClientRect().top-title.top;
      if (shift) this.setChatScrollTop(body.scrollTop+shift);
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
    approvalNode(turn) {
      const section = make('section','session-waiting'), approval = turn.approval;
      section.setAttribute('aria-label','需要确认'); section.append(make('strong',null,approval.title));
      if (approval.reason) section.append(make('p',null,approval.reason));
      if (approval.command) section.append(make('pre',null,approval.command));
      const controls = make('div','session-answer-actions'), note = make('p'); note.setAttribute('role','status');
      const task = this.task.id;
      for (const option of approval.options) {
        const button = make('button','session-answer-action',option.label); button.type = 'button';
        button.onclick = async () => {
          for (const item of controls.children) item.disabled = true;
          note.textContent = '正在提交确认…';
          try {
            await this.fetch('/approval',{body:{task,turn:turn.id,request:approval.id,decision:option.id}});
            note.textContent = '已提交，等待任务继续。';
          } catch (error) { note.textContent = error.message + ' 请等待状态更新或刷新任务后核实。'; }
        };
        controls.append(button);
      }
      section.append(controls,note); return section;
    }
    thinkingSummary(item,existing) {
      let row = existing;
      if (!row) {
        const node = make('section','session-thinking'), label = make('span','session-execution-title');
        node.setAttribute('aria-label','思考摘要');
        row = {node,label,viewport:this.rollingTitle(label),icon:this.app.toolIcon('think')};
      }
      const html = richHtml(item.detail);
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
        if (html.includes('data-diagram')) bindChatDiagrams(row.body);
        row.detailHtml = html;
      }
      return row;
    }
    subagentGroup(turn,item,existing,parent) {
      if (existing) {
        setText(existing.label,item.title);
        existing.active = activeTurn(turn.status);
        return existing;
      }
      const group = this.disclosure('session-execution session-subagent',item.title);
      const {node,summary,body} = group;
      node.dataset.subagent = item.id;
      const icon = createElement(Bot,{width:14,height:14,'stroke-width':1.8,'aria-hidden':'true'});
      icon.classList.add('session-tool-icon');
      summary.prepend(icon);
      summary.title = '子代理 · '+item.title;
      group.entries = new Map();
      group.path = [...(parent?.path ?? []),item.id];
      group.active = activeTurn(turn.status);
      group.item = item;
      group.more = button('加载更早的执行记录',() => this.loadSubagent(group,group.first),'session-more');
      group.more.hidden = true;
      group.note = make('div','session-muted');
      group.content = make('div','session-subagent-content');
      body.append(group.more,group.content,group.note);
      this.subagentBadge(group,item);
      const storageKey = 'agentbot-workspace-open-subagents';
      const saved = () => {
        const ids = read(storageKey,[],'sessionStorage');
        return new Set(Array.isArray(ids) ? ids : []);
      };
      node.open = saved().has(item.id);
      node.ontoggle = () => {
        const ids = saved();
        if (node.open) ids.add(item.id); else ids.delete(item.id);
        save(storageKey,[...ids].slice(-100),'sessionStorage');
        if (node.open && group.visible !== false) void this.loadSubagent(group);
        else if (group.loadingFull) group.controller?.abort();
      };
      // Don't issue a thread read for every offscreen turn in a long history.
      if (typeof IntersectionObserver === 'function') {
        this.subagentVisibility ??= new IntersectionObserver(entries => {
          for (const {target,isIntersecting} of entries) {
            const row = target.subagentGroup;
            row.visible = isIntersecting;
            if (isIntersecting && !row.loaded) void this.loadSubagent(row);
            if (!isIntersecting) { clearTimeout(row.timer); row.loaded = false; }
          }
        },{root:this.body});
        node.subagentGroup = group;
        this.subagentVisibility.observe(node);
      } else queueMicrotask(() => this.loadSubagent(group));
      return group;
    }
    subagentBadge(group,progress) {
      const state = progress.status || group.item.status;
      group.state = state;
      const end = progress.completedAt ?? (state === 'running' ? Date.now() : undefined);
      const elapsed = end && group.item.startedAt && end >= group.item.startedAt
        ? executionClock(Math.floor((end-group.item.startedAt)/1000)) : '';
      group.badge.dataset.status = state;
      setText(group.badge,[status(state),group.count && group.count+' 项工具',elapsed].filter(Boolean).join(' · '));
    }
    loadSubagent(group,before) {
      if (group.loadingFull && group.node.open && !before && !group.controller.signal.aborted) return group.pending;
      return group.pending = this.fetchSubagent(group,before);
    }
    async fetchSubagent(group,before) {
      const {node,item,summary,entries} = group, full = node.open;
      if (!node.isConnected || this.disposed) return;
      clearTimeout(group.timer);
      group.controller?.abort();
      const controller = group.controller = new AbortController();
      const current = () => !controller.signal.aborted && node.isConnected && this.body.contains(node);
      group.loadingFull = full;
      group.more.disabled = true;
      if (full && !entries.size) setText(group.note,'正在读取…');
      try {
        const data = await this.fetch('/subagent',{params:{task:item.id,before,summary:full ? undefined : 1},signal:controller.signal});
        if (!current()) return;
        group.loaded = group.visible !== false;
        if (!full) {
          this.subagentBadge(group,data);
          return;
        }
        this.keepExecutionTitle(summary,() => {
          group.note.replaceChildren();
          const turns = data.turns;
          const latest = turns.at(-1);
          if (!group.first || before) {
            group.first = turns[0]?.id;
            group.more.hidden = !data.more;
          }
          const newNodes = [];
          for (const turn of turns) {
            const child = this.renderTurn({...turn,childTask:item.id},undefined,undefined,false,group);
            if (!child.parentNode) newNodes.push(child);
          }
          if (before) group.content.prepend(...newNodes);
          else group.content.append(...newNodes);
          if (!entries.size) setText(group.note,'暂无执行记录');
          group.count = group.more.hidden && [...entries.values()].reduce((count,{turn}) =>
            count + turn.timeline.reduce((n,row) => n+(row.tools?.length || 0),0),0);
          if (!before && latest) this.subagentBadge(group,latest);
        });
      } catch (error) {
        if (current() && full) group.note.replaceChildren(make('span','session-error',error.message),
          button('重试',() => this.loadSubagent(group,before),'session-quiet'));
      } finally {
        if (group.controller === controller) {
          group.loadingFull = false;
          group.more.disabled = false;
          if (node.isConnected && group.visible !== false && (group.active || group.state === 'running')) {
            const refresh = () => {
              if (!node.isConnected || this.disposed || group.visible === false) return;
              if (document.hidden) group.timer = setTimeout(refresh,2500);
              else void this.loadSubagent(group);
            };
            group.timer = setTimeout(refresh,2500);
          }
        }
      }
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
      let images = 0;
      for (const row of rows.values()) images += row.request.tool.imageCount || 0;
      setText(group.badge,rows.size ? `· ${rows.size} 项工具` + (images ? ` · ${images} 张图片` : '') : '');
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
      row.request = {route:'/tool',params:{...(turn.childTask && {task:turn.childTask}),turn:turn.id,tool:tool.id},tool,revision:`${turn.id}:${tool.status}:${tool.completedAt}:${tool.status === 'running' ? turn.status : ''}`};
      return row;
    }
    executionOverview(turn,existing) {
      const row = existing || this.disclosure('session-execution','文件变更');
      this.setExecutionIcon(row,'file_change');
      setText(row.badge,turn.fileChangeCount ? ` · ${turn.fileChangeCount}` : '');
      row.request = {route:'/detail',params:{...(turn.childTask && {task:turn.childTask}),turn:turn.id},revision:turn.detailRevision || turn.status};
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
          const highlighted = highlightRecordedPatch(file.patch, file.patchPath ?? file.name, file.patchOriginalPath ?? file.name);
          if (highlighted) code.innerHTML = highlighted;
          else code.textContent = file.patch;
          numberChatCode(code,true);
          patch.append(code); preview.append(patch);
          if (tool && file.patchId) {
            const ref = JSON.stringify([tool.turn,tool.tool,file.patchId,...(tool.task ? [tool.task] : [])]);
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
      const previews = (image ? [image] : first.images || []).map(image => {
        const preview = make('div','session-tool-image');
        if (image.src) {
          const picture = make('img'); picture.alt = image.path.split(/[\\/]/u).at(-1) || '工具图片'; picture.decoding = 'async'; picture.src = workspaceClient.resource(image.src);
          this.prepareChatImage(picture); preview.append(picture);
        } else preview.append(make('span','session-image-unavailable','图片不可用'));
        return preview;
      });
      const timing = timeTool(request.tool);
      const footer = timing ? make('div','session-tool-footer',timing) : undefined;
      const offsets = this.turnNodes.get(request.params.turn)?.scrollOffsets;
      const [left,top] = (!body.isConnected && offsets?.get(previous)) || [previous?.scrollLeft || 0,previous?.scrollTop || 0];
      const hadFocus = document.activeElement === previous;
      body.replaceChildren(...(files?[files]:[]),texts,...previews,...(empty?[empty]:[]),more,issue,...(footer?[footer]:[]));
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
    async loadOlder(background = false) {
      if (!this.task || this.selecting || this.refreshing || !this.more || !this.turns.length || this.older.disabled) return;
      const generation = this.generation, task = this.task.id, before = this.turns[0].id, older = this.older;
      const current = () => !this.disposed && generation === this.generation && !this.refreshing && this.turns[0]?.id === before;
      older.disabled = true;
      if (!background) older.textContent = '正在加载…';
      try {
        const signal = this.selection?.signal;
        const data = await this.fetch('/task',{params:{task,before,initial:this.navigationWindow ? 1 : undefined},signal:signal?.aborted ? undefined : signal});
        if (!current()) return;
        this.pendingPosition = this.position(); this.turns = [...new Map([...data.turns,...this.turns].map(turn => [turn.id,turn])).values()]; this.more = data.more;
        this.renderConversation();
      } catch (error) { if (current() && !background) this.setChatError('历史读取失败：'+error.message,false,() => error.status === 409 ? this.refreshConversation(false) : this.loadOlder()); }
      finally {
        if (generation === this.generation) { older.disabled = false; older.textContent = '加载更早的对话'; }
      }
    }
    restoreHistoryPosition(position) {
      if (position.bottom && this.navigationWindow && this.hasNewer()) this.jumpToBottom();
      else if (position.turn && !this.turnNodes.has(position.turn)) void this.refreshConversation(true,{anchor:position.turn,position,navigation:true});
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
        // A leave notification from before a send can arrive after the jump.
        if (this.sendMotions?.size && target.getBoundingClientRect().bottom > this.body.getBoundingClientRect().top) continue;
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
      for (const diagram of turn.content.querySelectorAll('[data-diagram]')) window.agentBotDiagrams.refresh(diagram);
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
      if (this.newDraft) this.leaveDraft();
      this.app.navigate(() => this.app.selectPane('chat'));
      const jump = this.quoteTurnJump = {};
      if (!this.turnNodes.has(turn)) await this.refreshConversation(true,{anchor:turn,position:{turn,offset:0},navigation:true});
      if (this.quoteTurnJump !== jump || this.task?.id !== task || this.selecting || this.newDraft) return;
      const target = this.turnNodes.get(turn);
      if (!target) { this.setChatError('找不到原文所在的轮次。'); return; }
      if (target.turn.removed) {
        for (let group = target.node.closest('.session-removed-history'); group; group = group.parentElement.closest('.session-removed-history')) group.open = true;
      }
      const position = {turn,offset:0};
      for (const [row,{node}] of target.rows) {
        const part = [...node.querySelectorAll(chatAnchorParts)].findIndex(element => quote && element.textContent.includes(quote));
        if (part >= 0) { position.target = {row,part,offset:0}; break; }
      }
      this.pendingPosition = position; this.restorePosition(); this.app.queuePersist();
    }
    jumpToBottom() {
      this.turnNavigation?.forgetOrigin();
      if (this.navigationWindow && this.hasNewer()) {
        void this.refreshConversation(true,{anchor:null,position:{bottom:true}});
        return;
      }
      this.pendingPosition = {bottom:true}; this.restorePosition();
      this.jump.hidden = true;
      this.app.queuePersist();
    }
    setChatScrollTop(top) {
      this.app.scrollbars.clearChatScrollIntent(this.body);
      this.body.scrollTop = top;
    }
    atBottom() {
      if (this.navigationWindow && this.hasNewer() && !this.refreshing?.following) return false;
      const {scrollHeight,scrollTop,clientHeight} = this.body;
      if (scrollHeight-scrollTop-clientHeight <= 2) return true;
      // Input and scroll events can see the smaller viewport before ResizeObserver repins it.
      return this.chatBodyHeight > clientHeight && this.lastPosition?.bottom === true
        && Math.abs(scrollTop-this.readingScrollTop) <= 2;
    }
    captureReadingScroll() {
      if (this.pendingPosition || this.readingScrollTop === undefined) return false;
      const {scrollTop,scrollHeight,clientHeight} = this.body;
      // A resize can clamp the previous offset before the scroll event is delivered.
      const previous = Math.min(this.readingScrollTop,Math.max(0,scrollHeight-clientHeight));
      if (Math.abs(scrollTop-previous) < .5) return false;
      // At 2x, layout can move scrollTop by half a CSS pixel while still pinned.
      if (this.lastPosition?.bottom && this.atBottom()) return false;
      this.finishSendMotions();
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
    *visibleChatTurns(parent) {
      for (const node of parent.children) {
        if (node.dataset.turn) yield node;
        else if (node.open && node.classList.contains('session-removed-history')) {
          yield* this.visibleChatTurns(node.querySelector('.session-removed-turns'));
        }
      }
    }
    visibleChatPosition() {
      const top = this.body.getBoundingClientRect().top;
      for (const node of this.visibleChatTurns(this.timeline)) {
        const turn = node.dataset.turn;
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
      this.turnNavigation?.onScroll();
      this.chatBodyHeight = this.body?.clientHeight;
      if (!this.chatBodyHeight) return;
      if (!this.pendingPosition) {
        this.readingScrollTop ??= this.body.scrollTop;
        this.jump.hidden = this.atBottom();
        this.readVisibleReply();
        return;
      }
      const position = this.pendingPosition; this.pendingPosition = undefined;
      let turn = position.turn && this.turnNodes.get(position.turn);
      if (turn?.turn?.removed && turn.node.closest('.session-removed-history:not([open])')) turn = undefined;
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
      if (Math.abs(top-this.body.scrollTop) >= .5) this.setChatScrollTop(top);
      // A short history page or unloaded image can temporarily clamp scrollTop.
      this.readingScrollTop = this.body.scrollTop;
      this.lastPosition = node || position.top !== undefined ? position : {bottom:true};
      this.restoredPosition = {top:this.readingScrollTop,anchor:this.lastPosition};
      this.jump.hidden = this.atBottom();
      this.readVisibleReply();
    }
    images(id) { return this.imageDrafts.get(id) || noImages; }
    readDraftFiles(task) {
      return Promise.all([this.draftFiles.read(task),this.draftFiles.readStashes(task)]).catch(() => []);
    }
    restoreDraftFiles(task,prefetched) {
      if (temporaryTask(task)) return Promise.resolve();
      const loading = this.fileLoads.get(task);
      if (loading) return loading;
      this.loadingDraftFiles.add(task);
      const load = (prefetched ?? this.readDraftFiles(task)).then(([record,stashes]) => {
        if (this.disposed || this.fileLoads.get(task) !== load) return;
        if (stashes?.length && !this.stashes.has(task)) {
          if (stashes.some(entry => !entry.id)) {
            // Keep legacy entries idempotent if the page reloads before the server acknowledges them.
            for (const entry of stashes) entry.id ??= uuid();
            void this.draftFiles.write([[this.draftFiles.stashKey(task),stashes]]);
          }
          this.stashes.set(task,stashes);
          this.stashRecords.set(task,stashes);
        }
        if (!record) return;
        this.fileRecords.add(task);
        if (record.draft?.length && !this.imageDrafts.has(task)) this.imageDrafts.set(task,unpackDraftAttachments(record.draft));
        this.updateDraftAttachmentPreview(task,this.images(task));
        const messages = this.messages(task);
        for (const [payload,error,attachments,startedAt] of record.outbox || []) {
          if (!messages.has(payload.request)) messages.set(payload.request,{payload,error,startedAt,images:unpackDraftAttachments(attachments),restored:true});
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
      const records = [];
      for (const task of new Set(tasks)) {
        this.updateDraftAttachmentPreview(task,this.images(task));
        const temporary = temporaryTask(task) || (this.newDraft?.id === task && this.newDraft.ephemeral)
          || [...this.parkedDrafts.values()].some(draft => draft.id === task && draft.ephemeral);
        // Keep only uploads awaiting server acknowledgement in this tab.
        const stashes = temporary ? undefined : this.stashes.get(task), key = this.draftFiles.stashKey(task);
        if (stashes !== this.stashRecords.get(task) || this.draftFiles.failed.has(key)) {
          const pending = stashes?.filter(entry => !entry.saved);
          records.push([key,pending?.length ? pending : null]);
          if (stashes) this.stashRecords.set(task,stashes);
          else this.stashRecords.delete(task);
        }
        if (temporary) {
          if (this.fileRecords.delete(task)) records.push([task,null]);
          continue;
        }
        const draft = this.images(task).map(packDraftAttachment);
        const outbox = [...this.messages(task).values()].filter(message => !message.accepted && message.images.length)
          .map(message => [message.payload,message.error,message.images.map(packDraftAttachment),message.startedAt]);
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
      const stashFailed = this.draftFiles.failed.has(this.draftFiles.stashKey(task));
      const error = this.stashErrors.get(task);
      this.draftStorageNote.hidden = !error && !stashFailed && !this.draftFiles.failed.has(task);
      if (error) setText(this.draftStorageNote,error);
      else if (!this.draftStorageNote.hidden) setText(this.draftStorageNote,stashFailed
        ? '暂存区尚未保存到本地，刷新可能会丢失。' : '草稿附件暂未保存，刷新可能会丢失。');
    }
    resetImageDrafts() {
      this.stashes.clear(); this.stashRecords.clear();
      this.stashJobs.clear(); this.stashErrors.clear();
      for (const images of this.imageDrafts.values()) for (const image of images) revokeAttachment(image);
      this.imageDrafts.clear();
      this.draftAttachmentPreviews.clear();
    }
    clearImageInteractions() {
      this.imageViewer?.close({restoreFocus:false});
      this.fileDialog?.close();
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
      const task = this.annotationTask();
      if (task && files?.length) return this.addDraftAttachments(task,Array.from(files,file => ({file,preview:true})));
    }
    async readClipboardAttachments(id) {
      const items = await this.draftFiles.readClipboard(id);
      if (!items?.some(item => 'download' in item)) return items;
      try {
        return await Promise.all(items.map(async item => {
          if (!('download' in item)) return item;
          const url = new URL(item.download,window.location.href);
          if (url.origin !== window.location.origin || url.pathname !== this.base+(item.preview ? '/image' : '/attachment')) {
            throw new Error('剪贴板附件不可用。');
          }
          const response = await workspaceClient.fetch(url,{cache:'no-store',credentials:'same-origin',redirect:'error'});
          if (!response.ok) throw new Error('剪贴板附件不可用。');
          const blob = await response.blob();
          return {file:new File([blob],item.name,{type:blob.type}),preview:item.preview};
        }));
      } catch { return undefined; }
    }
    pasteDraftAttachments(task,id) {
      if (!task) return;
      const grant = this.csrf, previous = this.clipboardPastes.get(task), read = this.readClipboardAttachments(id);
      const paste = Promise.resolve(previous).then(async () => {
        const items = await read;
        if (this.disposed || this.csrf !== grant || !this.clipboardPastes.has(task)) return;
        if (items?.length) this.addDraftAttachments(task,items);
        else if (this.annotationTask() === task) this.noticeImages('剪贴板附件不可用，请重新复制。');
      }).finally(() => {
        if (this.clipboardPastes.get(task) !== paste) return;
        this.clipboardPastes.delete(task);
        if (!this.disposed && this.annotationTask() === task) this.updateComposer();
      });
      this.clipboardPastes.set(task,paste);
      this.updateComposer();
    }
    appendAttachments(images,items) {
      const added = [...images];
      let total = images.reduce((size,image) => size+attachmentBytes(image),0);
      let quoteLength = draftQuoteTextLength(images);
      const issues = new Set();
      for (const {file,preview,annotation,reference,skill} of items) {
        if (skill) {
          if (!validSkill(skill)) { issues.add('技能引用无效，请重新选择。'); continue; }
          if (added.some(item => item.skill?.path === skill.path)) continue;
          if (promptSkills(added).length >= 64) { issues.add('每条消息最多选择 64 个技能。'); continue; }
          added.push({id:uuid(),skill:{name:skill.name,path:skill.path}});
        } else if (file) {
          if (total+file.size > MAX_ATTACHMENT_BYTES) {
            issues.add(ATTACHMENT_LIMIT_MESSAGE); continue;
          }
          total += file.size;
          added.push(preview ? draftAttachment(file) : {id:uuid(),file});
        } else {
          const quote = {annotation,reference}, length = draftQuoteTextLength([quote]);
          if (quoteLength+length > workspacePromptQuoteTextLimit) { issues.add(quoteLimitMessage); continue; }
          quoteLength += length; added.push({id:uuid(),...quote});
        }
      }
      return {added,notice:[...issues].join(' ')};
    }
    addDraftAttachments(task,items) {
      const active = (this.newDraft?.id ?? this.task?.id) === task;
      const position = active && this.position(true), images = this.images(task);
      const {added,notice} = this.appendAttachments(images,items);
      if (added.length !== images.length) this.replaceImages(task,added);
      if (active) {
        this.noticeImages(notice); this.updateComposer(); this.keepComposerPosition(position);
        if (added.length > images.length) this.attachments.scrollLeft = this.attachments.scrollWidth;
      }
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
            hasAttachments:Boolean(message.images.length),pending:true,upload:message.upload,error:message.error,request:message.payload.request});
        }
      } else this.displayedQueue = undefined;
      if (this.queueEdit && (this.queueEdit.task !== task?.id || this.newDraft || task.status === 'closed')) this.queueEdit = undefined;
      const edit = this.queueEdit, operation = task && this.operation(task.id);
      const sendingPrompt = this.sendingFromQueue.get(task?.id);
      const sending = Boolean(sendingPrompt) || operation?.action === 'sendQueued' && ['pending','unknown'].includes(operation.status);
      const blocked = Boolean(restoring) || this.selecting || sending;
      const visiblePrompts = prompts.map(({id,text,hasAttachments,pending,upload,error,revision,dispatching}) =>
        [id,text,hasAttachments,pending,Boolean(upload),error,revision,dispatching]);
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
        prompt.upload?.attach(row.modify,'文件');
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
      const row = this.queueRows.get(prompt);
      if (row) row.immediateRequest = request;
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
      if (!task || !grant || !cached || cached.dispatching || this.newDraft || this.attach.disabled || this.restoringFromQueue.has(task)) return;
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
            const response = await workspaceClient.fetch(url,{cache:'no-store',credentials:'same-origin',signal:controller.signal});
            if (!response.ok) throw new Error('无法恢复排队消息中的附件。');
            const blob = await response.blob();
            return new File([blob],name,{type:blob.type});
          }));
          if (!current()) return;
          const previous = this.images(task), full = merge(queued.text);
          const useFullText = full !== optimistic && this.draft(task) === optimistic;
          if (useFullText && full.length > 24_000) throw new Error(tooLong);
          if (quotes.length && draftQuoteTextLength(previous) && exceedsQuoteLimit([...previous,...quotes])) throw new Error(quoteLimitMessage);
          if (files.reduce((total,file)=>total+file.size,0)
            + previous.reduce((total,item)=>total+attachmentBytes(item),0) > MAX_ATTACHMENT_BYTES) {
            throw new Error('请先处理已有附件，合并后的消息超出附件大小限制。');
          }
          const position = visible() && this.position(true);
          if (useFullText) { optimistic = full; write(full); }
          const skills = (queued.skills || []).filter(skill => !previous.some(item => item.skill?.path === skill.path));
          if (promptSkills(previous).length+skills.length > 64) throw new Error('请先处理已有技能，合并后超过 64 个技能。');
          restored = [...files.map(file => draftAttachment(file)),...quotes,...skills.map(skill => ({id:uuid(),skill}))];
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
      if (this.renderedDraftTask !== task || !all.length) this.composer.removeAttribute('data-attachments-selected');
      if (this.renderedDraftImages === all && this.renderedDraftTask === task && this.attachments.childElementCount === all.filter(item => !item.skill).length) return;
      this.renderedDraftImages = all; this.renderedDraftTask = task;
      this.app.annotations?.updateDrafts(task,all);
      this.renderAttachmentStrip(task,this.attachments,all);
    }
    renderAttachmentStrip(task,strip,all,edit) {
      const existing = new Map([...strip.children].map(node => [node.dataset.image,node]));
      const nodes = all.filter(item => !item.skill).map((image,index) => {
        const name = attachmentName(image) || `附件 ${index+1}`;
        if (existing.has(image.id)) return existing.get(image.id);
        const tile = make('div','session-image-tile'); tile.dataset.image = image.id;
        const remove = iconButton('移除 '+name,'M6 6l12 12M18 6 6 18','session-image-remove',
          () => edit ? edit.remove(image) : this.removeImage(task,image.id));
        if (!image.src) {
          tile.classList.add('session-file-tile');
          const {annotation,reference} = image;
          const source = annotation || reference;
          const jump = source && this.quoteJump(source.files?.[0] ?? source,source.quote);
          const preview = (image.file || image.url) && FilePreview.kind(name);
          const label = button('',null,'session-file-label');
          let focusedOnPress;
          label.onpointerdown = () => { focusedOnPress = tile.contains(document.activeElement); };
          label.onclick = event => {
            label.focus({preventScroll:true});
            if ((edit || preview) && window.innerWidth <= 650 && event.detail > 0 && !focusedOnPress) return;
            if (edit && annotation) edit.editNote(image,label);
            else if (preview) this.openFileDialog({name,file:image.file,url:image.url});
            else jump?.();
          };
          if (jump || edit && annotation) label.dataset.tooltipHoverOnly = '';
          if (annotation || reference) {
            labelButton(label,(annotation ? '批注' : '引用')+' · '+name);
            label.append(this.app.createIcon(annotation ? 'annotation' : 'quote'),make('span',null,name));
          } else {
            label.classList.add('session-file-attachment');
            label.append(this.app.createIcon(preview || 'file'),make('span',null,name));
            labelButton(label,(preview === 'video' ? '预览视频 ' : preview ? '预览压缩包 ' : '文件 · ')+name);
            label.dataset.tooltip = name;
          }
          if (annotation) {
            if (edit) label.setAttribute('aria-expanded','false');
            else if (annotation.files) label.oncontextmenu = event => {
              this.app.annotations.showReferenceMenu(event,label,[['pencil','编辑批注',point => {
                if (this.annotationTask() !== task) return;
                const current = this.images(task).find(item => item.id === image.id)?.annotation;
                if (current) this.app.annotations.openEditor({id:image.id,task,annotation:current,note:current.note,point,content:this.app});
              }]]);
            };
            const excerpt = !fileLineSource(annotation) && annotation.quote?.trim().replace(/\s+/gu,' ');
            const details = excerpt ? `原文 · ${excerpt.length > 150 ? excerpt.slice(0,150)+'…' : excerpt}` : quoteDetails(annotation);
            label.classList.add('session-annotation-label');
            label.dataset.tooltip = name; label.dataset.annotationTooltip = '';
            label.tooltipDetail = () => {
              const current = edit ? image.annotation : this.images(task).find(item => item.id === image.id)?.annotation;
              return current ? `${details}\n批注 · ${current.note}` : '';
            };
          }
          if (reference) {
            const details = reference.files || fileLineSource(reference) ? [quoteDetails(reference)] : [reference.path || reference.url || ((reference.sessionId || reference.commitId) && quoteDetails(reference)),
              reference.quote?.trim().replace(/\s+/gu,' ').slice(0,160)].filter(Boolean);
            if (details.length) {
              label.dataset.tooltip = name;
              if (!jump) label.dataset.tooltipOnClick = '';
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
          this.openImage(thumbnail);
        },'session-image-open');
        open.onpointerdown = () => { focusedOnPress = tile.contains(document.activeElement); };
        labelButton(open,'预览 '+name);
        const thumbnail = make('img'); thumbnail.draggable = false; thumbnail.alt = name; thumbnail.src = image.src;
        if (image.displaySize) void image.displaySize.then(size => this.applyChatImageSize(thumbnail,size));
        thumbnail.onerror = () => {
          if (edit) {
            if (!edit.items.includes(image)) return;
            if (image.file) {
              edit.replace(edit.items.map(item => item === image ? {id:uuid(),file:image.file} : item));
              setText(edit.note,'此图片无法预览，已作为文件添加。');
            } else open.textContent = '图片不可用';
            return;
          }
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
      for (const node of nodes) if (node.parentElement !== strip) strip.append(node);
      strip.hidden = !nodes.length;
    }
    draft(id) { return this.drafts.get(id) ?? read('agentbot-workspace-draft:'+id,'','sessionStorage'); }
    setDraft(id,text) {
      this.drafts.set(id,text);
      if (!temporaryTask(id)) {
        save('agentbot-workspace-draft:'+id,text,'sessionStorage');
        platform.drafts?.changed();
      }
      this.updateTaskSubtitle(id);
    }
    refreshStashes() {
      const draft = this.newDraft, task = draft?.id ?? this.task?.id;
      if (task && this.csrf && !draft?.sending) this.syncStashes(task,draft,{refresh:true});
    }
    syncStashes(task,draft,{refresh = false,remove} = {}) {
      if (!this.serverStashes) return;
      const grant = this.csrf, params = stashParams(task,draft);
      const current = () => !this.disposed && grant === this.csrf && (!draft || Boolean(params.ephemeral) === Boolean(draft.ephemeral));
      // Serialize mutations for one task. Sending messages and opening other tasks never wait for this list.
      const previous = this.stashJobs.get(task);
      const job = Promise.resolve(previous).then(async () => {
        await this.fileLoads.get(task);
        if (!current()) return;
        if (remove) await this.fetch('/stashes',{params,body:{action:'remove',id:remove}});
        const pending = (this.stashes.get(task) || []).filter(entry => !entry.saved).reverse();
        let saveError;
        for (const entry of pending) {
          if (!current() || !this.stashes.get(task)?.includes(entry)) continue;
          let body;
          try {
            body = await encodeStash(entry);
            if (!current()) return;
            await this.fetch('/stashes',{params,body,timeout:WORKSPACE_UPLOAD_TIMEOUT_MS});
          } catch (error) {
            saveError = error;
            continue;
          }
          if (!current()) return;
          entry.saved = true;
          if (this.stashes.get(task)?.includes(entry)) {
            this.stashes.set(task,this.stashes.get(task).map(item => item === entry
              ? {id:entry.id,text:draftPreview(entry.text),files:body.files,saved:true} : item));
            void this.persistDraftFiles(task);
          }
        }
        if ((refresh || previous) && current() && this.stashJobs.get(task) === job) {
          const {entries} = await this.fetch('/stashes',{params});
          if (!current() || this.stashJobs.get(task) !== job) return;
          const local = (this.stashes.get(task) || []).filter(entry => !entry.saved);
          const pendingIds = new Set(local.map(entry => entry.id));
          const list = [...local,...entries.filter(entry => !pendingIds.has(entry.id)).map(entry => ({...entry,saved:true}))];
          if (list.length) this.stashes.set(task,list);
          else this.stashes.delete(task);
        }
        if (saveError) throw saveError;
        if (current()) this.stashErrors.delete(task);
      }).catch(error => {
        if (!current()) return;
        const action = remove ? '草稿已取回，服务端暂存记录未能移除' :
          this.stashes.get(task)?.some(entry => !entry.saved) ? '草稿尚未保存到服务端' : '无法读取暂存区';
        this.stashErrors.set(task,action+'。'+error.message);
      }).finally(() => {
        if (this.stashJobs.get(task) !== job) return;
        this.stashJobs.delete(task);
        if (current() && task === this.annotationTask() && this.composer?.isConnected) this.updateComposer();
      });
      this.stashJobs.set(task,job);
    }
    async takeStash(task,id,view) {
      const ready = () => view.current() && !this.stash.disabled && !this.input.value.trim() && !this.images(task).length;
      const entry = this.stashes.get(task)?.find(item => item.id === id);
      if (!entry || !ready() || view.restoring) return;
      view.restoring = true;
      try {
        let {text,attachments} = entry;
        if (!attachments) {
          view.showNote('正在取回草稿…');
          const data = await this.fetch('/stashes',{params:{...stashParams(task,this.newDraft),id},timeout:WORKSPACE_UPLOAD_TIMEOUT_MS});
          if (!ready()) return;
          text = data.text;
          attachments = decodeStash(data);
        }
        const restored = unpackDraftAttachments(attachments);
        const remaining = (this.stashes.get(task) || []).filter(item => item.id !== id);
        if (remaining.length) this.stashes.set(task,remaining);
        else this.stashes.delete(task);
        this.closeSettingsMenu();
        this.replaceComposerDraft(task,text,restored);
        this.syncStashes(task,this.newDraft,{remove:id});
      } catch (error) {
        if (!view.current()) return;
        if (error.status === 404) { this.closeSettingsMenu(); this.noticeImages(error.message); this.refreshStashes(); }
        else view.showNote(error.message);
      } finally { view.restoring = false; }
    }
    updateStash(task,blocked) {
      const count = this.stashes.get(task)?.length ?? 0;
      const hasDraft = Boolean(this.input.value.trim() || this.images(task).length);
      this.stash.disabled = blocked || (!hasDraft && !count);
      const browse = !hasDraft && count > 0;
      if (this.settingsMenuState?.anchor === this.stash && (!browse || blocked)) this.closeSettingsMenu();
      if (this.stash.count === count && this.stash.browse === browse) return;
      this.stash.count = count; this.stash.browse = browse;
      this.stashBadge.hidden = !count;
      setText(this.stashBadge,count ? String(count) : '');
      if (browse) this.stash.setAttribute('aria-haspopup','dialog');
      else this.stash.removeAttribute('aria-haspopup');
      const label = (browse ? '取回暂存草稿' : '暂存草稿')+(count ? ' · 已暂存 '+count+' 条' : '');
      labelButton(this.stash,label);
      this.stash.dataset.tooltip = label;
    }
    stashDraft() {
      const task = this.annotationTask();
      if (!task || this.stash.disabled || this.composing) return;
      const text = this.input.value, images = this.images(task);
      const entries = this.stashes.get(task) || [];
      if (!text.trim() && !images.length) {
        this.stashMotion?.cancel();
        const view = this.openComposerMenu(this.stash,'暂存区',task,this.newDraft);
        if (!view) return;
        view.showNote('');
        view.onClose = () => view.menu.replaceChildren();
        const header = make('div','session-stash-heading');
        header.append(make('strong',null,'暂存区'),make('span',null,'点击取回'));
        view.menu.prepend(header);
        for (const entry of entries) {
          const option = button('',() => this.takeStash(task,entry.id,view),'session-settings-option session-stash-option');
          if (entry.text.trim()) option.append(make('span',null,draftPreview(entry.text)));
          const files = entry.files ?? attachmentDraftPreview(entry.attachments);
          if (files) option.append(make('span','session-stash-files',files));
          view.choices.append(option);
        }
        view.choices.firstElementChild?.focus({preventScroll:true});
        return;
      }
      const source = this.stash.animate && !document.hidden && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
        ? (images.length ? this.attachments : this.input).getBoundingClientRect() : undefined;
      const entry = {id:uuid(),text,attachments:images.map(packDraftAttachment)};
      this.stashes.set(task,[entry,...entries]);
      this.replaceComposerDraft(task,'',[]);
      this.syncStashes(task,this.newDraft);
      if (source?.width) this.animateStash(source,entry);
    }
    replaceComposerDraft(task,text,images) {
      const position = this.position(true);
      this.input.value = text;
      if (this.newDraft) { this.newDraft.text = text; this.saveNewTaskDraft(); }
      else this.setDraft(task,text);
      this.replaceImages(task,images);
      this.noticeImages(''); this.updateComposer(); this.keepComposerPosition(position);
      this.input.focus({preventScroll:true});
    }
    animateStash(source,entry) {
      this.stashMotion?.cancel();
      const ghost = make('span','session-stash-flight',draftPreview(entry.text) || attachmentDraftPreview(entry.attachments));
      ghost.setAttribute('aria-hidden','true');
      this.composer.append(ghost);
      const target = this.stash.getBoundingClientRect(), bounds = ghost.getBoundingClientRect();
      const x = target.left + target.width/2 - bounds.left - bounds.width/2;
      const y = target.top + target.height/2 - bounds.top - bounds.height/2;
      const from = source.top + 6 - bounds.top;
      const motion = this.stashMotion = ghost.animate([
        {transform:'translateY('+from+'px) scale(1)',opacity:.9},
        {transform:'translate('+x*.25+'px,'+(from-9)+'px) scale(.82) rotate(-3deg)',opacity:1,offset:.32},
        {transform:'translate('+x*.8+'px,'+((from-9)*.4+y*.6)+'px) scale(.3) rotate(-2deg)',opacity:.95,offset:.77},
        {transform:'translate('+x+'px,'+y+'px) scale(.06)',opacity:0},
      ],{duration:390,easing:'cubic-bezier(.32,.04,.43,1)'});
      motion.onfinish = motion.oncancel = () => {
        ghost.remove();
        if (this.stashMotion === motion) this.stashMotion = undefined;
      };
      this.stash.firstElementChild.animate([
        {transform:'none'},{transform:'translateY(2px) scale(.88)'},{transform:'translateY(-1px) scale(1.08)'},{transform:'none'},
      ],{delay:225,duration:260,easing:'ease-out'});
      this.stashBadge.animate([{transform:'scale(.55)',opacity:0},{transform:'scale(1.18)',opacity:1},{transform:'scale(1)',opacity:1}],
        {delay:260,duration:230,easing:'ease-out',fill:'backwards'});
    }
    hasUnstoredDraft() {
      const drafts = [...this.parkedDrafts.values(),this.newDraft].filter(Boolean);
      const queueEdit = this.queueEdit;
      return Boolean(drafts.some(draft => draft.sending || (!draft.ephemeral && !this.newDraftSaved)) || this.agentClone?.sending || this.composing || this.restoringFromQueue.size
        || queueEdit?.revision && queueEdit.input.value !== queueEdit.original
        || this.app.annotations?.hasDraft() || this.draftFiles.hasUnstored());
    }
    messages(task) { return this.outboxes.get(task) || new Map(); }
    saveOutboxes() {
      const entries = [...this.outboxes].filter(([task]) => !temporaryTask(task)).map(([task,messages]) => [task,[...messages].flatMap(([id,message]) =>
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
      this.operations.set(id,op);
      if (!temporaryTask(id)) save('agentbot-workspace-operation:'+id,op,'sessionStorage');
      if (this.task?.id === id) this.updateComposer();
    }
    setSafeRestartStatus(status) {
      if (status?.scheduleId !== this.safeRestartStatus?.scheduleId) {
        this.restartAction = undefined;
        setText(this.safeRestartError,'');
      }
      this.safeRestartStatus = status;
      this.pet?.restart(status);
      this.renderSafeRestartStatus();
    }
    setSafeRestartOpen(open,pinned = false) {
      clearTimeout(this.safeRestartHoverTimer);
      this.safeRestartPinned = pinned;
      this.chat.toggleAttribute('data-restart-open',open);
      this.safeRestartToggle.setAttribute('aria-expanded',String(open));
    }
    async runRestartAction(task) {
      const status = this.safeRestartStatus;
      if (!status?.scheduleId || status.phase === 'restarting' || this.restartAction) return;
      if (task ? task.noResume : status.activeTerminals || status.tasks.some(item => item.noResume)) {
        const warning = task ? '此任务重启后无法自动继续。仍要暂停吗？'
          : '将暂停所有任务并重启。临时任务、终端和不支持续跑的任务无法自动恢复。继续吗？';
        if (!window.confirm(warning)) return;
      }
      const body = this.restartAction = {scheduleId:status.scheduleId,...(task ? {task:task.id,turnId:task.turnId ?? null} : {})};
      setText(this.safeRestartError,'');
      this.renderSafeRestartStatus();
      try {
        const result = await this.fetch(task ? '/safe-restart/pause' : '/safe-restart/force',{body,timeout:60000});
        if (this.restartAction === body && this.safeRestartStatus === status) this.setSafeRestartStatus(result.status);
      } catch (error) {
        if (this.restartAction === body) setText(this.safeRestartError,error.message || '操作未完成，请重试。');
      } finally {
        if (this.restartAction === body) {
          this.restartAction = undefined;
          this.renderSafeRestartStatus();
        }
      }
    }
    renderSafeRestartStatus() {
      const status = this.safeRestartStatus;
      this.safeRestartBar.hidden = this.safeRestartToggle.hidden = !status;
      setText(this.safeRestartReason,status?.reason?.trim() || '');
      if (!status) {
        this.setSafeRestartOpen(false);
        this.safeRestartTaskList.replaceChildren(); this.safeRestartTaskSignature = undefined;
        return;
      }
      const {phase,tasks,activeTerminals,pendingInboundMessages,remainingSeconds} = status;
      const controls = Boolean(status.scheduleId) && phase !== 'restarting';
      this.restartNow.hidden = !controls;
      this.restartNow.disabled = Boolean(this.restartAction);
      setText(this.restartNow,this.restartAction && !this.restartAction.task ? '正在重启…' : '立即重启');
      const countdown = phase === 'countdown' && Number.isFinite(remainingSeconds) ? remainingSeconds+' 秒' : '';
      setText(this.safeRestartValue,'· '+(countdown || tasks.length));
      const lead = [
        phase === 'restarting' && '正在重启',
        tasks.length && (phase === 'waiting_delivery' ? tasks.length+' 个任务待投递回复' : '等待 '+tasks.length+' 个任务'),
      ].filter(Boolean).join(' · ');
      const tail = [
        status.pausedCount && '已暂停 '+status.pausedCount+' 个任务',
        activeTerminals && '等待 '+activeTerminals+' 个终端',
        pendingInboundMessages && '正在处理 '+pendingInboundMessages+' 条消息',
        phase === 'countdown' && (countdown ? '空闲确认中 '+countdown : '空闲确认中'),
      ].filter(Boolean).join(' · ');
      const summary = lead || tail || '正在检查阻塞项';
      setText(this.safeRestartLead,summary);
      setText(this.safeRestartTail,lead ? tail : '');
      labelButton(this.safeRestartToggle,'安全重启 · '+[summary,lead && tail].filter(Boolean).join(' · '));
      const signature = JSON.stringify([tasks,controls,this.restartAction]);
      if (this.safeRestartTaskSignature === signature) return;
      this.safeRestartTaskSignature = signature;
      this.safeRestartTaskList.replaceChildren(...tasks.map(task => this.safeRestartTask(task,controls)));
    }
    safeRestartTask(task,controls) {
      const title = task.title?.replace(/\s+/gu,' ').trim() || '未命名任务 '+task.id.slice(-8);
      const row = make('li','session-safe-restart-task');
      const node = make('span','session-safe-restart-title',title);
      row.append(node);
      if (controls) {
        const pause = iconButton('暂停任务 '+title,'M8 5v14M16 5v14','session-restart-pause',() => void this.runRestartAction(task));
        pause.dataset.tooltip = task.noResume ? '暂停任务，重启后无法自动继续' : '暂停任务，重启后自动继续';
        pause.disabled = Boolean(this.restartAction);
        if (this.restartAction?.task === task.id) pause.setAttribute('aria-busy','true');
        row.append(pause);
      }
      node.dataset.tooltipOverflow = '';
      if (!task.running) return row;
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
      return row;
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
      const model = execution?.model || '', thinking = execution?.thinking || '';
      const rate = execution?.outputTokensPerSecond;
      const speed = Number.isFinite(rate) && rate > 0 ? (rate < 1 ? '<1' : Math.round(rate))+' tokens/s' : '';
      const tokens = execution?.tokenUsage?.replace(' tokens · ',' · ') || '';
      this.executionModel.hidden = !model;
      this.executionThinking.hidden = !thinking;
      this.executionSpeed.hidden = !speed;
      this.executionTokens.hidden = !tokens;
      setText(this.executionModel,model);
      setText(this.executionThinking,thinking);
      setText(this.executionSpeed,speed);
      setText(this.executionTokens,tokens);
      this.updateElapsedTime();
    }
    updateElapsedTime() {
      clearTimeout(this.executionTimer); this.executionTimer = undefined;
      if (this.executionBar.hidden || this.disposed) return;
      const waiting = this.timeline?.querySelector('time[data-queue-start]');
      if (waiting) waiting.textContent = executionClock(Math.max(0,Math.floor((Date.now()-Number(waiting.dataset.queueStart))/1000)));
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
    async checkChatAccess(action = 'check') {
      const task = this.task?.id, generation = this.generation;
      if (!this.task?.codexChat || this.selecting || this.newDraft) return;
      const lock = this.chatLock?.task === task ? this.chatLock : undefined;
      const ending = action === 'end-writer', manual = ending || action === 'retry';
      if (lock?.busy || manual && !lock) return;
      if (ending && (!lock.writerRevision || lock.writers?.length !== 1)) return;
      const check = this.chatAccessCheck = {};
      const current = () => !this.disposed && this.chatAccessCheck === check && generation === this.generation && this.task?.id === task;
      if (manual) { this.chatLock = {...lock,busy:action}; this.updateComposer(); }
      try {
        const request = ending ? {body:{task,action,revision:lock.writerRevision}} : {params:{task}};
        const {occupied,writers,writerRevision} = await this.fetch('/chat-access',{...request,signal:this.selection?.signal,timeout:ending ? 120_000 : 30_000});
        if (!current() || (action === 'blocked' && !occupied)) return;
        const note = ending ? '未能接手，原会话仍被其他应用占用。' : manual ? '会话仍被占用，请稍后重试。' : undefined;
        this.chatLock = occupied ? {task,writers,writerRevision,note} : undefined;
        this.updateComposer(); this.renderChatHeader();
        if (manual && !occupied) {
          await this.refreshConversation(true,{anchor:null});
          if (current() && !this.newDraft) this.focusComposer();
        }
      } catch (error) {
        if (!current() || !manual || !this.chatLock) return;
        this.chatLock = {task,note:error.message || '检查失败，请重试。'}; this.updateComposer();
      }
    }
    async forkChat() {
      const task = this.task?.id, generation = this.generation;
      if (!task || task !== this.chatLock?.task || this.chatLock.busy || this.selecting || this.newDraft) return;
      this.chatAccessCheck = undefined;
      const lock = this.chatLock = {...this.chatLock,busy:'fork'};
      const current = () => !this.disposed && this.chatLock === lock && generation === this.generation && this.task?.id === task;
      this.updateComposer();
      try {
        const {id} = await this.fetch('/chat-access',{body:{task,action:'fork'},timeout:300_000});
        if (!this.disposed) void this.loadGroups(true);
        if (!current() || this.newDraft) return;
        this.setDraft(id,this.draft(task));
        const images = this.images(task).map(item => item.src ? draftAttachment(item.file,{id:item.id}) : {...item});
        if (images.length) this.replaceImages(id,images);
        await this.choose(id);
      } catch (error) {
        if (current()) lock.note = error.message || '创建分支失败，请重试。';
      } finally {
        lock.busy = undefined;
        if (current()) this.updateComposer();
      }
    }
    setComposerPlaceholder(suggestion) {
      if (!this.input) return;
      const task = this.newDraft ?? this.task;
      const placeholder = suggestion ?? (task?.ephemeralEnded ? '临时对话已结束，请新建任务' :
        task?.status === 'closed' ? '任务已归档' : !task ? '选择任务后继续' : '输入消息…');
      if (this.input.placeholder !== placeholder) this.input.placeholder = placeholder;
      this.input.toggleAttribute('data-suggestion',Boolean(suggestion));
      const mirror = this.input.value || suggestion || '';
      if (this.composerMirror && this.composerMirror.dataset.value !== mirror) this.composerMirror.dataset.value = mirror;
      if (this.send) this.updateSendButton();
    }
    updateSendButton() {
      const draft = this.newDraft, task = draft ?? this.task, queuedText = queueCommandText(this.input.value);
      const suggestion = this.suggestions.sendableText();
      this.send.disabled = this.attach.disabled || this.completions.blocked || this.clipboardPastes.has(task?.id) || this.restoringFromQueue.has(task?.id)
        || this.pendingSettings.has(task?.id) || Boolean(draft && !draft.agent)
        || !((queuedText ?? this.input.value).trim() || this.images(task?.id).length || suggestion);
      labelButton(this.send,suggestion ? '发送推荐' : !draft && queuedText !== undefined ? '排队发送'
        : !draft && activeTurn(this.headStatus) && this.head ? '追加到当前轮次' : '发送');
      if (suggestion) this.send.removeAttribute('aria-keyshortcuts');
      else if (!this.send.hasAttribute('aria-keyshortcuts')) this.send.setAttribute('aria-keyshortcuts','Enter');
      const shortcut = !suggestion && !draft && task && task.status !== 'closed' ? queueShortcuts : '';
      if (this.send.dataset.tooltipDetailShortcut !== shortcut) this.send.dataset.tooltipDetailShortcut = shortcut;
    }
    updateComposer() {
      const draft = this.newDraft, task = draft ?? this.task, running = !draft && activeTurn(this.headStatus), archived = task?.status === 'closed';
      const readOnly = task?.external && !task.codexChat;
      const lock = !draft && !archived && task?.codexChat && this.chatLock?.task === task.id && this.chatLock;
      const cloning = Boolean(!lock && !draft && !archived && this.agentClone && this.agentClone.task === task?.id);
      this.chatLockPanel.hidden = !lock;
      if (lock) {
        const writers = lock.writers?.map(({name,pid}) => name+' · PID '+pid).join('、');
        setText(this.chatWriters,writers || '');
        setText(this.chatLockNote,lock.note || (writers ? '' : '请先在其他应用中关闭此会话。'));
        this.chatEndWriter.hidden = !lock.writerRevision || lock.writers?.length !== 1;
        this.chatRetry.disabled = this.chatFork.disabled = this.chatEndWriter.disabled = this.selecting || Boolean(lock.busy);
        setText(this.chatRetry,lock.busy === 'retry' ? '检查中…' : '重试');
        setText(this.chatFork,lock.busy === 'fork' ? '创建中…' : '创建分支');
        setText(this.chatEndWriter,lock.busy === 'end-writer' ? '正在接手…' : '结束进程并接手');
      }
      this.composer.hidden = Boolean(readOnly || lock || cloning || draft?.sending);
      this.agentClonePanel.hidden = !cloning;
      const active = this.task;
      const rowSignature = active && JSON.stringify([active.id,active.status,this.headStatus,active.promptPreview,active.taskNotification,active.latestReply,active.readReplyAt,
        this.taskHasQueuedPrompts(active.id,active)]);
      if (rowSignature !== this.taskRowSignature) {
        this.taskRowSignature = rowSignature;
        if (active) this.updateTaskSubtitle(active.id);
      }
      const restoring = this.restoringFromQueue.get(task?.id);
      const op = !draft && task && this.operation(task.id), unavailable = !task || Boolean(readOnly || lock || task.ephemeralEnded || archived || cloning || draft?.sending);
      const blocked = unavailable || this.selecting;
      const loadingAttachments = this.loadingDraftFiles.has(task?.id);
      this.renderExecutionStatus();
      this.input.disabled = unavailable || this.selecting && this.target !== active?.id;
      this.attach.disabled = blocked || loadingAttachments;
      const savingSettings = this.pendingSettings.has(task?.id);
      const settings = this.settingsMenuState;
      if (settings && (blocked || settings.draft !== draft || settings.task !== task?.id)) this.closeSettingsMenu();
      const selection = savingSettings ? this.taskSettingsCache.get(task?.id)?.data : task;
      this.modelButton.disabled = this.thinkingButton.disabled = blocked || Boolean(selection?.loading) || Boolean(draft && !draft.agents?.length);
      const agentOption = draft?.agents?.find(item => item.name === draft.agent);
      const capabilities = draft ? agentOption?.capabilities : task?.capabilities;
      this.modelButton.firstElementChild.textContent = selection?.model || draft?.defaultModel ||
        (capabilities?.modelSelection === false ? agentOption?.title || task?.agent || '模型' : '模型');
      this.thinkingButton.hidden = capabilities?.reasoningEffort === false;
      let thinking = selection?.thinking;
      if (!thinking && !this.thinkingButton.disabled && task?.agent && this.csrf) {
        const catalog = this.readComposerModelCatalog(task.agent,task.provider).data;
        thinking = modelReasoningEffort(composerModel(catalog,task),draft ? catalog?.thinking : undefined);
      }
      this.thinkingButton.firstElementChild.textContent = thinking || '思考强度';
      const pastingAttachments = this.clipboardPastes.has(task?.id);
      this.updateStash(task?.id,this.attach.disabled || pastingAttachments || Boolean(restoring));
      this.completions.restoreSkills();
      this.renderDraftImages(task?.id);
      this.completions.update();
      this.suggestions.update();
      this.suggestions.prediction.update();
      this.schedule.hidden = Boolean(draft || task?.ephemeral || task?.external);
      this.schedule.disabled = this.attach.disabled || pastingAttachments || Boolean(restoring);
      this.renderScheduleState();
      this.stop.hidden = !running || archived || Boolean(task?.external);
      this.stop.disabled = blocked || op?.action === 'stop' && ['pending','unknown'].includes(op.status);
      this.renderPromptQueue();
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
    clearChatMotion() {
      this.stashMotion?.cancel();
      this.editSend = undefined;
      this.finishSendMotions();
      this.outputReveal.clear();
    }
    canMoveMessages() {
      return this.timeline.animate && !document.hidden && (this.body.clientHeight || this.newDraft && this.composer.clientHeight)
        && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    }
    finishSendMotions() {
      for (const finish of this.sendMotions || []) finish();
    }
    trackSendMotion(animations) {
      const active = this.sendMotions ??= new Set();
      const finish = () => {
        if (!active.delete(finish)) return;
        animations[0].onfinish = animations[0].oncancel = null;
        for (const animation of animations) animation.cancel();
        if (!active.size) {
          this.body.removeAttribute('data-sending');
          this.body.style.removeProperty('--send-overlap');
        }
      };
      active.add(finish);
      animations[0].onfinish = animations[0].oncancel = finish;
    }
    animateEnqueue(origin,request) {
      const row = this.queueRows.get('workspace:'+request);
      if (!row) return;
      const list = this.queueList;
      list.scrollTop = list.scrollHeight;
      if (!origin) return;
      const label = row.label.getBoundingClientRect(), bounds = list.getBoundingClientRect();
      const rise = Math.max(0,origin.y-label.top);
      const shift = origin.queue ? Math.max(0,origin.queue.top-bounds.top) : rise;
      const timing = {duration:270,easing:'cubic-bezier(.22,.7,.25,1)'};
      const animations = [
        row.node.animate([{opacity:.6,backgroundColor:'var(--session-selection)'},{opacity:1,offset:.65},{backgroundColor:'transparent'}],timing),
        row.label.animate([{transform:'translate('+(origin.x-label.left)+'px,'+Math.max(0,rise-shift)+'px)'},{transform:'none'}],timing),
      ];
      // Keep the moving row above the composer until it reaches the queue.
      if (shift) animations.push(list.animate([{transform:'translateY('+shift+'px)',zIndex:1},{transform:'none',zIndex:1}],timing));
      this.trackSendMotion(animations);
    }
    queuedSource(request,text) {
      if (!this.queueRows.size || this.selecting || this.newDraft || this.displayedQueue?.task !== this.task.id) return;
      // Workspace and scheduled prompts retain the original request even when sent manually.
      if (request) {
        return this.queueRows.get('workspace:'+request) ?? this.queueRows.get('schedule_run_'+request)
          ?? [...this.queueRows.values()].find(row => row.immediateRequest === request);
      } else if (text) {
        const local = this.displayedQueue.prompts.find(prompt => prompt.text === text.slice(0,180)
          && !prompt.id.startsWith('workspace:') && (prompt.dispatching || !this.task.queuedPrompts?.some(item => item.id === prompt.id)));
        if (local) return this.queueRows.get(local.id);
      }
    }
    animateIncomingPrompt(node,request,text) {
      const edit = request && this.editSend?.request === request ? this.editSend : undefined;
      const source = this.queuedSource(request,text);
      if (!edit && !source?.label?.isConnected) return;
      const origin = edit ? edit.origin : this.sendOrigin(false,source.label);
      if (edit) this.editSend = undefined;
      const task = this.task.id;
      // Wait for the same render to remove the queue row and settle the footer before measuring the bubble.
      Promise.resolve().then(() => {
        if (this.disposed || this.task?.id !== task || this.newDraft || this.selecting) return;
        this.followSend(origin,node);
      });
    }
    sendOrigin(queued,source = this.composer) {
      if (!this.canMoveMessages()) return;
      const fromEditor = source === this.composer;
      const bounds = (fromEditor ? this.input : source).getBoundingClientRect();
      const origin = {x:bounds.left,y:bounds.top};
      if (fromEditor) {
        origin.x += 12; origin.y += 9;
        if (queued) return {...origin,queue:!this.queueList.hidden && this.queueList.getBoundingClientRect()};
        // Text can rewrap in the narrower bubble. Keep the same part of a scrolled draft in view.
        const range = this.input.scrollHeight-this.input.clientHeight;
        origin.editor = {height:bounds.height-12,scroll:range > 0 ? Math.max(0,Math.min(1,this.input.scrollTop/range)) : 0};
        if (!this.attachments.hidden) {
          const strip = this.attachments.getBoundingClientRect();
          origin.editor.stripHeight = strip.height;
          if (!this.input.value) { origin.x = strip.left; origin.y = strip.top; }
        }
      } else if (this.queueList.contains(source)) {
        const list = this.queueList.getBoundingClientRect();
        origin.y = Math.max(list.top,Math.min(bounds.top,list.bottom-bounds.height));
      }
      // Only slide the previous content when it was already pinned. A jump
      // through history must never become part of the bubble's travel.
      const pinned = !this.newDraft && (this.atBottom() || this.lastPosition?.bottom && this.readingScrollTop === this.body.scrollTop);
      if (pinned) origin.top = this.timeline.getBoundingClientRect().top;
      origin.idle = this.executionBar.hidden;
      return origin;
    }
    outgoingPrompt({turn,request}) {
      return this.turnNodes.get(turn)?.rows.get('steer:'+request)?.node ?? this.outboxRows.get(request)?.rows.get('prompt')?.node;
    }
    followSend(origin,row) {
      // Restore only the last screenful of parked turns before the first frame.
      // Read the old boxes together, before reconnecting any of their contents.
      if (this.turnVisibility && (origin?.top === undefined || this.turnNodes.get(this.head)?.searchIndex)) {
        const top = this.timeline.getBoundingClientRect().bottom - this.body.clientHeight;
        const parked = [];
        for (let node = this.timeline.lastElementChild; node; node = node.previousElementSibling) {
          if (node.getAttribute('hidden') === 'until-found') parked.push(node);
          if (node.getBoundingClientRect().top <= top) break;
        }
        for (const node of parked) this.revealChatTurn(node);
      }
      if (this.pendingPosition || !this.atBottom()) {
        this.pendingPosition = {bottom:true};
        this.restorePosition();
      }
      this.turnNavigation?.forgetOrigin();
      if (this.navigationWindow && this.hasNewer() && !this.refreshing?.following)
        void this.refreshConversation(true,{anchor:null,position:{bottom:true}});
      if (origin) this.animateSend(origin,row);
    }
    animateSend(origin,row) {
      if (!row?.isConnected) return;
      // Keep the real scroll position pinned while the previous layout slides into place.
      const shift = origin.top === undefined ? 0 : Math.max(0,origin.top-this.timeline.getBoundingClientRect().top);
      const bubble = row.querySelector('.session-message.user');
      if (!bubble) return;
      const target = bubble.getBoundingClientRect();
      const text = origin.editor && bubble.querySelector('.session-message-text')?.getBoundingClientRect();
      const overflow = text ? Math.max(0,text.height-origin.editor.height) : 0;
      const hiddenTop = overflow ? overflow*origin.editor.scroll : 0;
      const x = origin.x-(text?.left ?? target.left+10);
      const rise = origin.y-(text?.top ?? target.top+8)-hiddenTop;
      // Reveal the compact draft at its final layout size. Images precede the text;
      // quotes and files follow it. Clipping keeps the text's flight independent of both.
      const stripHeight = origin.editor?.stripHeight;
      let clipTop = hiddenTop, clipBottom = overflow-hiddenTop;
      if (stripHeight) {
        const before = text ? Math.max(0,text.top-target.top-8) : 0;
        const extra = Math.max(0,target.height-16-(text?.height ?? 0)-stripHeight);
        const above = Math.min(extra,Math.max(0,before-stripHeight));
        clipTop += above;
        clipBottom += extra-above;
      }
      const clipped = clipTop > 0 || clipBottom > 0;
      const distance = Math.max(shift,Math.abs(rise),clipTop+clipBottom);
      const duration = Math.min(600,320+Math.round(Math.max(0,distance-280)*.4));
      const timing = {duration,easing:duration === 320 ? 'cubic-bezier(.3,.08,.25,1)' : 'cubic-bezier(.32,.06,.45,1)'};
      if (!origin.editor && !shift && rise <= 0) {
        this.trackSendMotion([bubble.animate([{opacity:.35,transform:'translateY(16px)'},{opacity:1,transform:'none'}],timing)]);
        return;
      }
      const animations = [];
      const history = this.timeline.parentElement;
      // Let the bubble cross the composer edge without changing the scroll range.
      const overlap = this.chat.getBoundingClientRect().bottom-this.body.parentElement.getBoundingClientRect().bottom;
      this.body.style.setProperty('--send-overlap',overlap+'px');
      this.body.setAttribute('data-sending','');
      if (shift) for (const node of history.children) {
        // Overlapping sends add to the in-flight history offset.
        if (!node.hidden) animations.push(node.animate([
          {transform:'translateY('+shift+'px)',composite:'add'},{transform:'none',composite:'add'},
        ],timing));
      }
      // Use the same progress for both axes and the history offset so the text travels in a straight line.
      animations.push(bubble.animate([
        {transform:'translate('+x+'px,'+(-shift)+'px)',backgroundColor:'transparent',
          ...(clipped ? {clipPath:'inset('+clipTop+'px 0 '+clipBottom+'px)'} : {})},
        {transform:'none',backgroundColor:'var(--surface-message)',...(clipped ? {clipPath:'inset(0)'} : {})},
      ],timing));
      animations.push(row.animate([
        {transform:'translateY('+rise+'px)',pointerEvents:'none'},{transform:'none',pointerEvents:'none'},
      ],timing));
      for (const node of [row.querySelector('.session-prompt-meta'),origin.idle && this.executionBar]) {
        if (node) animations.push(node.animate([{opacity:0},{opacity:0,offset:.45},{opacity:1}],{...timing,easing:'linear'}));
      }
      this.trackSendMotion(animations);
    }
    submit(action,longPress = false) {
      if (!this.csrf || this.selecting || this.disposed) return;
      const task = this.task?.id;
      if (action === 'stop') { if (task && !this.stop.disabled && !this.stop.hidden) void this.submitStop(task); return; }
      if (this.attach.disabled) return;
      if (action !== 'suggestion' && this.completions.beforeSubmit()) return;
      if (this.send.disabled) return;
      const queuedText = queueCommandText(this.input.value);
      const images = this.images(this.newDraft?.id ?? task);
      // Only an explicit button click may send a placeholder. Enter still requires a draft.
      const text = action === 'suggestion' ? this.suggestions.sendableText() : queuedText ?? this.input.value;
      if (text === undefined || !text.trim() && !images.length) return;
      if (exceedsQuoteLimit(images)) { this.noticeImages(quoteLimitMessage); return; }
      if (this.newDraft) {
        void this.submitDraft(this.newDraft,text);
        return;
      }
      if (!task) return;
      const suggestionReceipt = action === 'suggestion' ? this.suggestions.pending.receipt : undefined;
      if (action === 'suggestion') { this.suggestions.clear(); action = 'send'; }
      else if (queuedText !== undefined) action = 'queue';
      else if (action === 'queue' && !longPress && !this.shouldQueuePrompt()) action = 'send';
      if (action === 'send' && this.task.capabilities?.steer === false && activeTurn(this.headStatus)) action = 'queue';
      const origin = this.sendOrigin(action === 'queue');
      const request = uuid();
      const position = action === 'queue' ? this.position() : {bottom:true};
      const turn = action === 'send' && !this.task.external && activeTurn(this.headStatus) ? this.head : undefined;
      const message = {payload:{task,request,text:text.trim(),...(turn ? {action:'steer',turn} : {action})},images,agent:this.task.agent,startedAt:Date.now()};
      if (suggestionReceipt) message.suggestionReceipt = suggestionReceipt;
      const messages = this.messages(task);
      messages.set(request,message); this.outboxes.set(task,messages);
      this.input.value = ''; this.setDraft(task,''); this.imageDrafts.delete(task); this.noticeImages('');
      this.updateComposer(); this.pendingPosition = position;
      void this.sendMessage(message);
      if (action === 'queue') this.animateEnqueue(origin,request);
      else this.followSend(origin,this.outgoingPrompt(message.payload));
      if (!longPress) this.dismissComposerKeyboard();
      this.app.queuePersist();
      return true;
    }
    restoreUnsentMessage(message) {
      const {task,request,text} = message.payload, messages = this.outboxes.get(task);
      if (this.task?.id !== task || this.attach.disabled || this.newDraft || messages?.get(request) !== message) return;
      if (this.input.value || this.images(task).length) { this.setChatError('请先处理输入框中已有的草稿。'); return; }
      messages.delete(request);
      if (!messages.size) this.outboxes.delete(task);
      this.replaceImages(task,message.images);
      this.input.value = text; this.setDraft(task,text); this.setChatError('');
      this.updateComposer(); this.updateOutbox(task); this.input.focus();
    }
    async submitDraft(draft,prompt) {
      if (draft.sending || this.newDraft !== draft) return;
      const origin = this.sendOrigin(false);
      const grant = this.csrf, images = this.images(draft.id), text = prompt.trim();
      const request = draft.request, snapshot = {...draft};
      if (draft.transferred && !confirm('将这条消息发送到 '+platform.context.target.name+' · '+platform.context.target.detail+'？')) return;
      const message = {payload:{request:draft.request,action:'send',text},images,agent:draft.agent,startedAt:Date.now()};
      if (images.some(isFileAttachment)) message.upload = new FileUpload();
      const submission = draft.sending = {message,label:'正在创建任务'};
      this.dismissComposerKeyboard();
      this.setChatError(''); this.updateDraftView(); this.setChatScrollTop(this.body.scrollHeight);
      if (origin) this.animateSend(origin,this.draftPreview.firstElementChild);
      try {
        const encoded = await encodeAttachments(images);
        if (this.stashes.get(draft.id)?.some(entry => !entry.saved)) await this.stashJobs.get(draft.id);
        if (this.csrf !== grant) return;
        // Reuse the original request when retrying a draft created by an older page.
        const directoryPrompt = draft.ephemeral || draft.directory || draft.creationTitle !== undefined
          ? undefined : (draft.directoryPrompt ??= attachmentPrompt(text,images).slice(0,200));
        const creation = {request,title:snapshot.creationTitle,directoryPrompt,
          stashIds:this.serverStashes ? this.stashes.get(draft.id)?.filter(entry => entry.saved).map(entry => entry.id) : undefined,
          ...(snapshot.ephemeral ? {ephemeral:true} : {}),
          sourceTask:snapshot.sourceTask,agent:snapshot.agent,directory:snapshot.directory,additionalDirectories:snapshot.additionalDirectories,
          provider:snapshot.provider,model:snapshot.model,context:snapshot.context,thinking:snapshot.thinking,permissions:snapshot.permissions};
        let result;
        try {
          result = snapshot.createdId ? {id:snapshot.createdId} : await this.fetch('/tasks',{body:creation,timeout:60_000});
        } catch (error) {
          if (this.csrf !== grant || error.status >= 400 && error.status < 500 && error.status !== 408) throw error;
          if (!workspaceClient.capabilityIssue('task-creation-query')) {
            result = await this.fetch('/task-creation',{params:{request,ephemeral:snapshot.ephemeral?1:0}}).catch(()=>undefined);
          }
          if (!result?.id) throw new Error('暂未确认任务创建结果，请检查当前设备任务列表后再重试。');
        }
        draft.createdId = result.id;
        this.saveNewTaskDraft();
        await this.restoreDraftFiles(result.id);
        if (this.csrf !== grant) return;
        message.payload.task = result.id; message.encoded = encoded;
        submission.label = '正在发送';
        if (this.newDraft === draft) this.updateDraftView();
        const messages = this.messages(result.id);
        messages.set(request,message); this.outboxes.set(result.id,messages);
        this.imageDrafts.delete(draft.id);
        const stashes = this.stashes.get(draft.id);
        if (stashes) {
          this.stashes.set(result.id,[...stashes,...(this.stashes.get(result.id) || [])]);
          this.stashes.delete(draft.id);
        }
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
      const resending = retry && !queuedMessage(message);
      const origin = resending && this.sendOrigin(false,this.outgoingPrompt(payload));
      message.error = undefined; message.restored = false;
      if (images.some(isFileAttachment)) message.upload ??= new FileUpload();
      const saved = this.updateOutbox(task,retry ? undefined : message);
      if (resending) this.followSend(origin,this.outgoingPrompt(payload));
      if (saved) await saved;
      let encoded;
      try { encoded = message.encoded ?? (images.length ? await encodeAttachments(images) : undefined); }
      catch (error) { if (current()) this.failMessage(message,error.message); return; }
      if (!current()) return;
      if (this.csrf !== grant) { this.failMessage(message,'会话已过期，登录后可重试。'); return; }
      try {
        const result = await this.fetch('/operation',{params:retry?{retry:1}:undefined,body:encoded?{...payload,...encoded}:payload,upload:message.upload});
        if (current()) this.handleMessage(message,result);
      } catch (error) {
        if (!current()) return;
        const rejected = error.status >= 400 && error.status < 500 && error.status !== 408 || error.status === 503 && error.message.includes('未提交');
        this.failMessage(message,rejected ? error.message : '暂未确认送达，点击重试。');
        if (!rejected && this.csrf === grant) void this.checkMessage(message,attempt);
      }
    }
    updateOutbox(task,localSend) {
      this.saveOutboxes();
      if (this.task?.id === task) {
        const messages = this.messages(task);
        // One new standalone prompt (or its receipt) only changes the outbox.
        // followSend pins the initial scroll; a receipt doesn't move the reader.
        if (localSend?.payload.action === 'send' && !queuedMessage(localSend) && messages.size === 1
          && this.task.status !== 'closed' && (!localSend.accepted || this.outboxRows.get(localSend.payload.request)?.rows.has('pending-output'))) {
          if (!this.turns.length) this.timeline.querySelector('.session-empty')?.remove();
          this.renderOutbox(messages);
        } else {
          this.redraw(); this.renderPromptQueue();
        }
      }
      this.updateTaskSubtitle(task);
      return this.persistDraftFiles(task);
    }
    failMessage(message,error) {
      message.upload?.finish(); message.upload = undefined;
      message.error = error; this.updateOutbox(message.payload.task);
    }
    handleMessage(message,result) {
      message.upload?.finish(); message.upload = undefined;
      const {task} = message.payload;
      if (result.occupied && result.status === 'failed' && this.task?.id === task && this.task.codexChat && !this.newDraft) {
        this.chatAccessCheck = undefined;
        this.chatLock = {task}; this.renderChatHeader();
        void this.checkChatAccess('blocked');
        if (!this.input.value && !this.images(task).length) {
          this.removeMessage(task,message.payload.request);
          this.input.value = message.payload.text; this.setDraft(task,this.input.value);
          this.replaceImages(task,message.images);
          this.redraw(); this.updateComposer();
        } else { this.failMessage(message,result.message); this.updateComposer(); }
        return;
      }
      message.stale = result.status === 'stale';
      if (result.status === 'accepted') {
        if (!message.accepted) this.completions.sent(message.images,message.agent ?? (this.task?.id === task ? this.task.agent : undefined));
        message.accepted = true; message.queued = Boolean(result.queued); message.error = undefined;
        if (message.suggestionReceipt) this.suggestions.reportAcceptance(message.suggestionReceipt);
        this.updateOutbox(task,message);
        if (this.task?.id === task && (this.task.external || !this.connected)) void this.refreshConversation(true,{anchor:null});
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
import { workspaceFeishuLogo } from "../web/shared/primitives.js";
