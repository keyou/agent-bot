import { ArrowDownWideNarrow, ArrowLeft, ChevronDown, CircleCheck, ImagePlus, MessageSquare, Pencil, Plus, RefreshCw, Search, Send, Sparkles, ThumbsDown, ThumbsUp, X, createElement } from 'lucide';
import './workspace-wishes.css';

const MB = 1024 * 1024;
const stages = { plan: '安排上了', making: '正在实现', later: '再等等吧', done: '如愿以偿' };
const shapes = { ArrowDownWideNarrow, ArrowLeft, ChevronDown, CircleCheck, ImagePlus, MessageSquare, Pencil, Plus, RefreshCw, Search, Send, Sparkles, ThumbsDown, ThumbsUp, X };
const icon = (shape, size = 16) => createElement(shape, { width: size, height: size, 'stroke-width': 1.8, 'aria-hidden': 'true' });
const escape = text => String(text ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
const imageSrc = url => typeof url === 'string' && url.startsWith('data:image/jpeg;base64,') ? escape(url) : '';
const bytes = url => (url.length - 23) * 3 / 4 - (url.endsWith('==') ? 2 : url.endsWith('=') ? 1 : 0);
const size = images => images.reduce((sum, url) => sum + bytes(url), 0);

async function compress(file, imageLimit) {
  const source = new Image(), url = URL.createObjectURL(file);
  try {
    source.src = url;
    await source.decode();
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    const edge = Math.max(source.naturalWidth, source.naturalHeight);
    if (!edge || !context) throw new Error();
    let scale = Math.min(1, 2880 / edge);
    for (const quality of [0.9, 0.82, 0.78, 0.76]) {
      canvas.width = Math.max(1, Math.round(source.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(source.naturalHeight * scale));
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(source, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (!blob?.size || blob.type !== 'image/jpeg') throw new Error();
      if (blob.size <= imageLimit) return blob;
      scale *= Math.min(0.9, Math.sqrt(imageLimit / blob.size));
    }
    throw new Error();
  } finally { URL.revokeObjectURL(url); }
}

function dataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}


function markup(node, html) {
  node.innerHTML = html;
  for (const el of node.querySelectorAll('i[data-icon]')) el.replaceWith(icon(shapes[el.dataset.icon], Number(el.dataset.size) || 16));
}
function action(key, label, shape, text = '', css = '') {
  return `<button type="button" class="${css}" data-do="${key}" aria-label="${label}" title="${label}">${shape ? `<i data-icon="${shape}"></i>` : ''}${text}</button>`;
}
const login = action('login', '登录', '', '登录', 'ww-primary');
const date = time => new Date(time).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
function ago(time) {
  const minutes = Math.floor((Date.now() - time)/60000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return minutes + ' 分钟前';
  if (minutes < 1440) return Math.floor(minutes/60) + ' 小时前';
  return minutes < 43200 ? Math.floor(minutes/1440) + ' 天前' : date(time);
}
function votes(item) {
  return [1, -1].map(v => {
    const label = v > 0 ? '点赞' : '点踩';
    return `<button type="button" data-do="${v > 0 ? 'up' : 'down'}" aria-label="${label}" aria-pressed="${item.vote === v}"
      ${item.mine || item.stage === 'done' ? 'disabled' : ''} title="${item.mine ? '自己的愿望' : label}"><i data-icon="${v > 0 ? 'ThumbsUp' : 'ThumbsDown'}"></i>${Number(v > 0 ? item.up : item.down)}</button>`;
  }).join('');
}
function thumbs(images) {
  return `<div class="ww-gallery">${images.map((image, index) => `<button type="button" data-do="preview" data-index="${index}"><img alt="配图 ${index+1}" src="${imageSrc(image)}"></button>`).join('')}</div>`;
}
function ownerActions(item) {
  return (item.stage === 'fresh' ? action('edit','编辑','Pencil','编辑') + action('withdraw','撤回','','撤回','ww-red') : '')
    + action('complete','已实现','CircleCheck','已实现','ww-primary');
}
function card(item, detail = false) {
  const logo = `<img alt="" src="${escape(document.body.dataset.workspaceLogo)}">`;
  const body = item.body ? `<p class="ww-body">${escape(item.body)}</p>` : '';
  return `<article data-id="${escape(item.id)}" class="${detail ? 'ww-detail' : 'ww-row'}">
    <div class="ww-title">${item.unread ? '<b class="ww-dot" aria-label="未读"></b>' : ''}
    ${detail ? `<strong>${escape(item.title)}</strong>` : `<button type="button" data-do="detail">${escape(item.title)}</button>`}
    ${Object.hasOwn(stages,item.stage) ? `<span class="ww-${item.stage}">${stages[item.stage]}</span>` : ''}</div>
    ${detail ? body + thumbs(item.images) : `<div class="ww-excerpt">${body}${thumbs(item.thumbnails.slice(0,1))}</div>`}
    <div class="ww-meta"><div class="ww-votes">${votes(item)}</div>
    ${!detail && item.replyCount ? action('responses','Kaka 的回应','',logo + 'Kaka 的回应','ww-responses') : ''}
    ${!detail ? action('discuss','评论','MessageSquare',String(item.commentCount || '评论')) : ''}
    <time>${item.stage === 'done' ? `${item.version ? escape(item.version) + ' · ' : ''}${date(item.completed)} 实现` : ago(item.time)}</time></div>
    ${detail ? item.replies.map(r => `<div class="ww-reply"><strong>${logo}Kaka 的回应</strong><small>${date(r.time) + (r.edited ? ' · 已编辑' : '')}</small><p>${escape(r.text)}</p></div>`).join('') : ''}
    ${detail && item.mine && item.stage !== 'done' ? `<div class="ww-actions">${ownerActions(item)}</div>` : ''}
    ${detail ? '<div class="ww-discussion"></div>' : ''}
  </article>`;
}

export function wishButton(app, beforeOpen, signal) {
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'icon-control workspace-wishes-toggle';
  trigger.dataset.tooltip = '许愿墙';
  trigger.setAttribute('aria-label', '许愿墙');
  trigger.setAttribute('aria-haspopup', 'dialog');
  trigger.setAttribute('aria-expanded', 'false');
  const star = icon(Sparkles, 19);
  star.classList.add('workspace-icon');
  trigger.append(star);
  const panel = document.createElement('aside');
  panel.setAttribute('aria-label', '许愿墙');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('popover', 'manual');
  panel.className = 'ww-panel';
  panel.hidden = true;
  app.append(panel);
  const account = app.accountMenu;
  const signedIn = () => account.localLogin ? !!account.deviceLoginState?.signedIn : !!account.account;
  const request = body => app.sessions.fetch('/wishes', { body, signal });
  const find = selector => panel.querySelector(selector);
  const list = { tab: 'open', search: '', sort: 'hot' };
  let anchor, view, draft, detail, viewer, debounce, paging, epoch = 0, offset = 0, scroll = 0;
  let completedCount, noticeId, mutating = false, rows = [], unreadEpoch = 0;
  function unread(value) {
    unreadEpoch++;
    trigger.classList.toggle('ww-unread', !!value);
    find('[data-tab="mine"]')?.classList.toggle('ww-unread', !!value);
  }
  async function poll() {
    if (!signedIn()) return unread(false);
    if (document.hidden || !app.sessions?.csrf) return;
    const id = ++unreadEpoch;
    try {
      const state = await request({ op:'unread' });
      if (id === unreadEpoch) unread(state.hasUnread);
    } catch { /* Keep notifications on transient connection failures. */ }
  }
  function position() {
    if (panel.hidden) return;
    const box = anchor.getBoundingClientRect(), center = box.x + box.width/2;
    const top = box.bottom + 9, width = panel.offsetWidth;
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, center - width/2));
    panel.style.left = left + 'px';
    panel.style.top = top + 'px';
    panel.style.setProperty('--ww-tip', Math.max(15,Math.min(width-18, center-left-5)) + 'px');
    panel.style.setProperty('--ww-height', Math.max(0, window.innerHeight-top-10) + 'px');
  }
  function close() {
    clearTimeout(debounce);
    paging?.disconnect();
    epoch++;
    panel.hidePopover?.();
    panel.hidden = true;
    trigger.setAttribute('aria-expanded','false');
    viewer?.close();
  }
  function notice(message, error = false) {
    clearTimeout(noticeId);
    const el = find('.ww-note');
    if (!el) return;
    el.textContent = message;
    el.classList.toggle('ww-red',error);
    noticeId = setTimeout(() => { el.textContent = ''; }, 4500);
  }

  function syncDraft() {
    if (draft && !draft.id && !draft.busy && !draft.title.trim() && !draft.body.trim() && !draft.images.length) {
      draft = undefined;
    }
    const button = find('[data-do="create"]');
    if (!button) return;
    const label = draft ? '继续许愿' : '许个愿';
    button.title = label;
    button.setAttribute('aria-label',label);
    button.querySelector('span').textContent = label;
  }
  function screen(next, title, body) {
    clearTimeout(debounce);
    paging?.disconnect();
    view = next;
    epoch++;
    const home = next === 'list';
    markup(panel, `<header>${home ? '<i data-icon="Sparkles" data-size="20"></i>' : action('back','返回','ArrowLeft','返回')}
      <h2>${title}</h2>${home ? action('create','许个愿','Plus','<span></span>','ww-primary') : ''}
      ${action('close','关闭','X')}</header>${body}<div class="ww-note" role="status"></div>`);
    if (next !== 'form') syncDraft();
    position();
  }
  function needLogin() {
    return `<div class="ww-empty">登录后就能许愿、投票和查看自己的愿望。${account.localLogin && account.deviceLoginState?.enabled !== false ? login : ''}</div>`;
  }
  function home(restore = false) {
    if (!restore) scroll = 0;
    screen('list','许愿墙',`<nav class="ww-tabs" aria-label="愿望分类">${Object.entries({open:'大家的愿望',done:'已实现',mine:'我的愿望'}).map(([key,label]) =>
      `<button type="button" data-tab="${key}" aria-pressed="${list.tab === key}">${label}</button>`).join('')}</nav>
      <div class="ww-filter"><label><i data-icon="Search"></i><input type="search" maxlength="200" aria-label="搜索愿望" placeholder="搜索愿望" value="${escape(list.search)}"></label>
      ${list.tab === 'done' ? '' : `<div class="ww-sort"><i data-icon="ArrowDownWideNarrow"></i><select aria-label="排列方式"><option value="hot">最热门</option><option value="new">最新许愿</option><option value="recent">最近回应</option></select><i data-icon="ChevronDown" data-size="13"></i></div>`}
      </div><section class="ww-scroll" aria-live="polite"></section>`);
    find('[data-tab="mine"]').classList.toggle('ww-unread',trigger.classList.contains('ww-unread'));
    if (find('select')) {
      find('select').value = list.sort;
      find('select').onchange = e => { list.sort = e.target.value; load(); };
    }
    find('input').oninput = e => {
      list.search = e.target.value;
      epoch++;
      paging?.disconnect();
      clearTimeout(debounce);
      debounce = setTimeout(() => load(),250);
    };
    if (restore && rows.length) paint(scroll);
    else load();
  }
  function paint(top) {
    find('[data-tab="done"]').textContent = '已实现' + (completedCount ? ' ' + completedCount : '');
    const box = find('.ww-scroll');
    markup(box,rows.length ? rows.map(w => card(w)).join('') + (offset ? '<div class="ww-more">加载更多…</div>' : '')
      : `<div class="ww-empty">${list.search ? '没有找到相关愿望' : list.tab === 'done' ? '还没有实现的愿望' : '还没有愿望，许一个吧。'}</div>`);
    box.scrollTop = top;
    if (offset && rows.length) {
      paging = new IntersectionObserver(entries => {
        if (entries[0]?.isIntersecting && box.contains(entries[0].target)) void load(true);
      },{root:box,rootMargin:'120px'});
      paging.observe(find('.ww-more'));
    }
  }
  async function load(more = false) {
    const id = ++epoch, box = find('.ww-scroll');
    paging?.disconnect();
    if (!more) {
      rows = []; offset = 0;
      if (list.tab === 'mine' && !signedIn()) return markup(box,needLogin());
      markup(box,'<div class="ww-empty">正在加载愿望…</div>');
    }
    try {
      const data = await request({op:'list', ...list, offset});
      if (epoch !== id) return;
      unread(data.hasUnread);
      offset = data.items.length && offset + data.items.length < data.total ? offset + data.items.length : 0;
      rows = [...new Map([...rows,...data.items].map(w => [w.id,w])).values()];
      completedCount = data.completed;
      paint(more ? box.scrollTop : 0);
    } catch (e) {
      if (epoch === id && (!more || find('.ww-more'))) markup(more ? find('.ww-more') : box, `<div class="ww-empty">${escape(e.message)}${action(more ? 'more' : 'refresh','重试','RefreshCw','重试')}</div>`);
    }
  }
  async function openDetail(id, target) {
    if (view === 'list') scroll = find('.ww-scroll').scrollTop;
    screen('detail','愿望详情','<section class="ww-scroll"><div class="ww-empty">正在加载愿望…</div></section>');
    const current = epoch;
    try {
      const data = await request({op:'detail',id});
      if (epoch !== current) return;
      unread(data.hasUnread);
      detail = data.item;
      const entry = rows.find(row => row.id === id);
      if (entry) Object.assign(entry,{unread:0,commentCount:detail.commentCount});
      markup(find('section'),card(detail,true));
      discussion(detail,data.comments);
      if (target === 'responses') find('.ww-reply')?.scrollIntoView({block:'nearest'});
      if (target === 'discuss') {
        find('.ww-discussion').scrollIntoView({block:'start'});
        find('.ww-discussion textarea')?.focus({preventScroll:true});
      }
    } catch (e) {
      if (epoch === current) find('section').textContent = e.message;
    }
  }

  function discussion(item,page) {
    const box = find('.ww-discussion');
    markup(box,`<h3></h3>${signedIn() ? `<form class="ww-comment-form">
      <textarea aria-label="评论内容" maxlength="4000" rows="2" placeholder="写下想法或粘贴图片，评论将匿名公开"></textarea>
      <input hidden type="file" accept="image/*" multiple>
      <div class="ww-pics"></div>
      <button type="submit" class="ww-primary" aria-label="发送评论"><i data-icon="Send" data-size="14"></i>发送</button>
      </form>` : `<div class="ww-hint">登录后可参与讨论。${account.localLogin && account.deviceLoginState?.enabled !== false ? login : ''}</div>`}
      <div class="ww-comments"></div>${action('comments','查看更多评论','','查看更多评论')}`);
    const more = box.querySelector('[data-do=comments]'), comments = box.querySelector('.ww-comments');
    const seen = new Set();
    let offset = 0;
    function show(result) {
      const entry = rows.find(row => row.id === item.id);
      if (entry) entry.commentCount = result.total;
      box.querySelector('h3').textContent = '评论' + (result.total ? ' ' + result.total : '');
      if (!offset) { comments.replaceChildren(); seen.clear(); }
      for (const row of result.items) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        const el = document.createElement('div');
        el.dataset.comment = row.id;
        markup(el,`<time>${ago(row.time)}</time>${row.body ? `<p>${escape(row.body)}</p>` : ''}${thumbs(row.thumbnails)}`);
        comments.append(el);
      }
      offset += result.items.length;
      more.hidden = offset >= result.total;
    }
    show(page);
    more.onclick = async () => {
      const start = offset;
      more.disabled = true;
      try {
        const result = await request({op:'comments',id:item.id,offset});
        if (box.isConnected && start === offset) show(result);
      } catch (e) { if (box.isConnected) notice(e.message,true); }
      finally { more.disabled = false; }
    };
    const form = box.querySelector('form');
    if (!form) return;
    const text = form.querySelector('textarea'), submit = form.querySelector('[type=submit]');
    const data = {images:[]};
    function update() {
      submit.disabled = !text.value.trim() && !data.images.length || !!data.busy || text.disabled;
    }
    const render = pictureEditor(form,data,update);
    text.oninput = update;
    form.onsubmit = async e => {
      e.preventDefault();
      if (mutating || submit.disabled || !signedIn()) return;
      mutating = text.disabled = true;
      render();
      try {
        const result = await request({op:'comment',id:item.id,body:text.value.trim(),images:data.images});
        if (!form.isConnected) return;
        offset = 0;
        show(result);
        text.value = '';
        data.images = [];
        notice('评论已发布');
      } catch (err) { if (form.isConnected) notice(err.message,true); }
      finally { mutating = text.disabled = false; render(); }
    };
    render();
  }

  function compose(edit = false) {
    if (view === 'list') scroll = find('.ww-scroll').scrollTop;
    if (edit) draft = {id:detail.id,title:detail.title,body:detail.body,images:[...detail.images]};
    const data = draft ??= {title:'',body:'',images:[]};
    screen('form',data.id ? '编辑愿望' : '许个愿',`<form class="ww-scroll">
      <label>愿望<input name="title" required maxlength="60" placeholder="希望 Agent Bot 能…" value="${escape(data.title)}"></label>
      <div class="ww-similar"></div>
      <label>补充说明<textarea name="body" rows="5" maxlength="4000" placeholder="说说你遇到的场景，或粘贴图片（选填）">${escape(data.body)}</textarea></label>
      <input hidden type="file" accept="image/*" multiple>
      <div class="ww-pics"></div>
      <p class="ww-hint">愿望和配图将匿名公开，请先遮住隐私信息。</p>
      <footer>${action('discard',data.id ? '取消编辑' : '清空草稿','',data.id ? '取消编辑' : '清空草稿')}<div class="ww-submit"></div></footer></form>`);
    const form = find('form');
    const render = pictureEditor(form,data,() => {
      markup(find('.ww-submit'),signedIn() ? `<button class="ww-primary" type="submit" ${!data.title.trim() || data.busy || mutating ? 'disabled' : ''}>${data.id ? '保存' : '许下愿望'}</button>` : `登录后发布 ${login}`);
    },() => {
      if (draft !== data) return;
      if (view !== 'form') syncDraft();
      else if (!panel.hidden) compose();
    });
    form.elements.title.oninput = e => {
      data.title = e.target.value;
      const title = data.title.trim();
      const submit = find('[type=submit]');
      if (submit) submit.disabled = !title || !!data.busy || mutating;
      const similar = find('.ww-similar');
      similar.replaceChildren();
      clearTimeout(debounce);
      if (title.length >= 2) debounce = setTimeout(async () => {
        try {
          const result = await request({op:'list',tab:'open',search:title,sort:'hot',offset:0});
          if (title !== data.title.trim()) return;
          const matches = result.items.filter(w => w.id !== data.id).slice(0,2);
          if (matches.length) markup(similar,'相似愿望' + matches.map(w =>
            `<button type="button" data-do="similar" data-id="${escape(w.id)}">${escape(w.title)}</button>`).join(''));
        } catch { /* Suggestions are optional. */ }
      },400);
    };
    form.elements.body.oninput = e => { data.body = e.target.value; };
    form.onsubmit = async e => {
      e.preventDefault();
      if (!signedIn() || !data.title.trim() || data.busy || mutating) return;
      mutating = true;
      render();
      const {id,title,body,images} = data;
      try {
        await request({...(id ? {op:'edit',id} : {op:'create'}),title,body,images});
        if (draft === data) draft = undefined;
        if (view === 'list') syncDraft();
        if (!panel.hidden && form.isConnected) {
          list.tab = 'mine'; list.search = ''; list.sort = 'new';
          home();
          notice(id ? '愿望已更新' : '愿望已送达');
        }
      } catch (e) { if (form.isConnected) notice(e.message,true); }
      finally { mutating = false; render(); }
    };
    render();
    form.elements.title.focus();
  }

  function pictureEditor(form,data,update,onDetached) {
    const picker = form.querySelector('[type=file]'), pics = form.querySelector('.ww-pics');
    const comment = form.classList.contains('ww-comment-form');
    let replacement;
    function render() {
      if (!form.isConnected) return;
      markup(pics,`<div class="ww-gallery">${data.images.map((url,i) =>
        `<div data-index="${i}">${thumbs([url])}${action('remove','移除图片','X')}${action('replace','替换图片','','替换')}</div>`).join('')}</div>
        <div class="ww-meta">${data.images.length < 3 ? action('add','添加图片','ImagePlus',comment ? '' : '添加图片') : ''}<span>${data.busy ? '压缩中…' : `${data.images.length} / 3 张 · ${(size(data.images)/MB).toFixed(2)} / 5 MB`}</span></div>`);
      update();
      for (const b of pics.querySelectorAll('button')) b.disabled = !!data.busy || mutating;
    }
    async function add(files, index) {
      if (data.busy || mutating || !files.length) return;
      if (files.length > (index == null ? 3-data.images.length : 1)) return notice('最多添加 3 张图片，替换时请选择 1 张。',true);
      data.busy = true;
      render();
      try {
        const images = [...data.images];
        if (index != null) images.splice(index,1);
        const budget = (5*MB-size(images))/files.length;
        for (const file of files) {
          if (!file.type.startsWith('image/') || budget < 1024) throw new Error();
          const url = await dataUrl(await compress(file,budget));
          images.splice(index ?? images.length,0,url);
        }
        if (size(images) > 5*MB) throw new Error();
        data.images = images;
      } catch {
        if (form.isConnected) notice('无法压缩图片，请检查文件或换小一点的图片，合计不超过 5 MB。',true);
      } finally {
        data.busy = false;
        if (form.isConnected) render();
        else onDetached?.();
      }
    }
    pics.onclick = e => {
      const key = e.target.closest('button')?.dataset.do;
      const index = Number(e.target.closest('.ww-gallery > div')?.dataset.index);
      if (key === 'remove') { data.images.splice(index,1); render(); }
      if (key === 'replace' || key === 'add') {
        replacement = key === 'replace' ? index : undefined;
        picker.multiple = key === 'add';
        picker.click();
      }
      if (key === 'preview') { e.stopPropagation(); preview(data.images[index]); }
    };
    picker.onchange = () => { void add([...picker.files],replacement); picker.value = ''; };
    form.onpaste = e => {
      const files = [...e.clipboardData.files];
      if (files.length) { e.preventDefault(); e.stopPropagation(); void add(files); }
    };
    form.ondragover = e => { e.preventDefault(); e.stopPropagation(); };
    form.ondrop = e => { e.preventDefault(); e.stopPropagation(); void add([...e.dataTransfer.files]); };
    return render;
  }
  function preview(url) {
    viewer = document.createElement('dialog');
    viewer.className = 'ww-preview';
    viewer.setAttribute('aria-label','查看配图');
    markup(viewer,`<img src="${imageSrc(url)}" alt="愿望配图">${action('close','关闭','X')}`);
    viewer.onclick = () => viewer.close();
    viewer.onclose = e => e.target.remove();
    app.append(viewer);
    viewer.showModal();
  }

  panel.onclick = async e => {
    const button = e.target.closest('button'), key = button?.dataset.do;
    if (key === 'close') { close(); anchor.focus(); return; }
    if (mutating) return;
    if (button?.dataset.tab) { list.tab = button.dataset.tab; list.search = ''; home(); return; }
    if (key === 'login') return account.localLogin?.change('login');
    if (key === 'refresh' || key === 'more') return load(key === 'more');
    if (key === 'edit' && draft && draft.id !== detail.id) return notice('还有一份草稿，请先返回处理。');
    if (key === 'create' || key === 'edit') return compose(key === 'edit' && !draft);
    if (key === 'discard') draft = undefined;
    if (key === 'back' || key === 'discard') return home(true);
    if (key === 'similar') return openDetail(button.dataset.id);
    const article = e.target.closest('article'), id = article?.dataset.id;
    if (!id) return;
    if (key === 'detail' || key === 'discuss' || key === 'responses' || (!button && view === 'list')) return openDetail(id,key);
    const entry = rows.find(row => row.id === id);
    const item = view === 'detail' ? detail : entry;
    const writing = key === 'up' || key === 'down' || key === 'confirm' || key === 'complete';
    if (writing) mutating = true;
    try {
      if (key === 'preview') {
        const position = Number(button.dataset.index);
        const commentId = button.closest('[data-comment]')?.dataset.comment;
        const url = (!commentId && item.images?.[position]) || (await request({op:'image',id,position,commentId})).image;
        if (article.isConnected && !panel.hidden) preview(url);
      }
      if (key === 'up' || key === 'down') {
        if (!signedIn()) {
          markup(find('.ww-note'),needLogin());
          return;
        }
        const value = key === 'up' ? 1 : -1;
        const result = await request({op:'vote',id,value:value === item.vote ? 0 : value});
        Object.assign(item,result);
        if (entry) Object.assign(entry,result);
        markup(article.querySelector('.ww-votes'),votes(item));
      }
      if (key === 'withdraw') markup(find('.ww-actions'),`确定撤回这个愿望？${action('cancel','取消','','取消')}${action('confirm','确认撤回','','确认撤回','ww-red')}`);
      if (key === 'cancel') markup(find('.ww-actions'),ownerActions(item));
      if (key === 'confirm' || key === 'complete') {
        const result = await request({op:key === 'complete' ? 'complete' : 'withdraw',id});
        unread(result.hasUnread);
        if (draft?.id === id) draft = undefined;
        if (article.isConnected && !panel.hidden) {
          home();
          if (key === 'complete') notice('愿望已标记为「已实现」');
        }
      }
    } catch (e) { notice(e.message,true); }
    finally { if (writing) mutating = false; }
  };
  trigger.onclick = () => {
    if (!panel.hidden) return close();
    anchor = beforeOpen() || trigger;
    panel.hidden = false;
    panel.showPopover?.();
    trigger.setAttribute('aria-expanded','true');
    home();
  };
  function dismissOutside(e) {
    if (panel.hidden || viewer?.open) return;
    const path = e.composedPath();
    if (!path.includes(panel) && !path.includes(trigger)) close();
  }
  for (const type of ['pointerdown','click']) window.addEventListener(type,dismissOutside,{signal,capture:true});
  // Clicks in embedded previews and terminals stay inside their own document.
  window.addEventListener('blur', () => {
    if (panel.hidden || viewer?.open) return;
    setTimeout(() => {
      if (!panel.hidden && !viewer?.open && document.activeElement?.tagName === 'IFRAME') close();
    },0);
  },{signal});
  document.addEventListener('keydown', e => {
    if (!panel.hidden && !viewer?.open && e.key === 'Escape') {
      e.stopPropagation();
      close();
      anchor.focus();
    }
  },{signal,capture:true});
  panel.addEventListener('keydown',e => e.stopPropagation());
  window.addEventListener('resize',position,{signal});
  window.addEventListener('focus',poll,{signal});
  document.addEventListener('visibilitychange',poll,{signal});
  let wasSignedIn = signedIn();
  app.addEventListener('workspace-device-login', () => {
    const current = signedIn();
    if (current === wasSignedIn) return;
    wasSignedIn = current;
    if (!current) { draft = detail = undefined; rows = []; close(); }
    else if (!panel.hidden) view === 'form' ? compose() : home();
    void poll();
  }, {signal});
  const timer = window.setInterval(poll,60000);
  const initial = setTimeout(poll,1500);
  signal.addEventListener('abort',() => {
    clearTimeout(initial);
    window.clearInterval(timer);
    clearTimeout(noticeId);
    close();
    panel.remove();
  },{once:true});
  return trigger;
}
