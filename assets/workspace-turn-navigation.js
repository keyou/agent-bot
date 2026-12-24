import { narrowWorkspaceLayout } from '../web/shared/primitives.js';

const time = new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const dayLabel = stamp => {
  if (!stamp) return '其他';
  const date = new Date(stamp), today = new Date();
  if (date.toDateString() === today.toDateString()) return '今天';
  today.setDate(today.getDate()-1);
  if (date.toDateString() === today.toDateString()) return '昨天';
  return date.toLocaleDateString('zh-CN',{year:'numeric',month:'short',day:'numeric'});
};
const clamp = (n,min,max) => Math.max(min,Math.min(max,n));
const turnHoverDelay = 50;
function tickOffset(distance,step) {
  if (Math.abs(distance) >= 13) return 0;
  const spread = clamp(25-step,0,15);
  return Math.tanh(distance*.8)*spread*(1+Math.cos(distance*Math.PI/13))/2;
}
const promptLabel = item => item.text || (item.images ? '图片' : item.files ? '附件' : '未记录提问');
function replyLabel(item) {
  const outcome = item.status === 'cancelled' ? '已停止' : item.status === 'failed' ? '执行失败' : '';
  if (item.completedAt) return (outcome || '回答时间')+' · '+dayLabel(item.completedAt)+' '+time.format(item.completedAt);
  if (outcome) return outcome;
  if (item.status === 'unknown') return '回答状态待确认';
  if (item.status && item.status !== 'completed') return '正在处理';
  return item.answer ? '回答时间未记录' : '暂无回答';
}
const replySummary = item => item.answer?.replace(/\s+/gu,' ').trim() || '暂无回答摘要';
const listPath = 'M8 5h13M8 12h13M8 19h13M3 5h.5M3 12h.5M3 19h.5';

// The index is chronological. A follow-up has its own stop but shares its parent's turn number.
export class TurnNavigation {
  constructor(session,reading,footer,{make,button,iconButton,activeTurn,headerNumbers}) {
    this.session = session;
    this.make = make;
    this.button = button;
    this.activeTurn = activeTurn;
    this.numbers = headerNumbers;
    const trigger = this.trigger = iconButton('对话导航',listPath,'session-turn-trigger',() => this.menu.hidden ? this.open() : this.close());
    trigger.setAttribute('aria-expanded','false');
    trigger.setAttribute('aria-haspopup','dialog');
    this.label = make('span');
    trigger.append(this.label);
    session.chatTurns.append(trigger);
    const rail = this.rail = make('div','session-turn-rail');
    rail.setAttribute('aria-hidden','true');
    rail.onpointerenter = rail.onpointermove = event => {
      if (event.pointerType === 'touch') return;
      clearTimeout(this.leaveTimer);
      if (this.nearbySearch) return;
      if (this.hoverY == null) {
        const {clientX:x,clientY:y} = event;
        const pending = this.pendingHover;
        // Ignore small hand movements, but restart the dwell when scanning along the rail.
        if (pending && Math.hypot(x-pending.x,y-pending.y) <= 5) {
          pending.latestY = y;
          return;
        }
        this.cancelHover();
        this.pendingHover = {x,y,latestY:y,timer:setTimeout(() => this.activateHover(),turnHoverDelay)};
        return;
      }
      if (this.wheelOrigin && Math.abs(event.clientY-this.hoverY) < 8) return;
      this.wheelOrigin = undefined;
      this.hoverY = event.clientY;
      if (!this.hoverFrame) this.hoverFrame = window.requestAnimationFrame(() => {
        this.hoverFrame = undefined;
        this.showRailPreview();
      });
    };
    rail.onpointercancel = () => this.hidePreview();
    rail.onclick = async event => {
      if (this.nearbySearch) {
        if (this.shown) void this.jump(this.shown);
        return;
      }
      const task = this.task;
      if (this.hoverFrame) this.showRailPreview();
      const fraction = this.lens ? this.lens.index/Math.max(1,this.length-1) : this.fraction(event.clientY ?? this.pendingHover?.latestY);
      this.cancelHover();
      await this.load();
      if (this.disposed || this.task !== task) return;
      const item = this.nearest(fraction);
      if (item) void this.jump(item);
      else if (this.error) this.open();
    };
    this.preview = make('aside','session-turn-preview');
    this.preview.hidden = rail.hidden = true;
    const nearby = this.nearby = make('aside','session-turn-nearby');
    nearby.hidden = true;
    nearby.setAttribute('aria-label','附近的提问');
    const find = make('label','session-turn-find');
    const query = this.nearbyInput = make('input');
    query.type = 'search';
    query.placeholder = '搜索提问';
    query.setAttribute('aria-label','搜索当前会话的提问');
    query.oninput = () => this.filterNearby();
    query.onkeydown = event => this.onNearbyKey(event);
    this.matchCount = make('span');
    this.matchCount.setAttribute('aria-live','polite');
    find.append(session.app.createIcon('search'),query,this.matchCount);
    this.neighbors = make('div','session-turn-neighbors');
    this.answer = make('p');
    const controls = make('div','session-turn-steps');
    this.previous = iconButton('跳到上一条提问','M6 15l6-6 6 6','session-turn-step',() => this.step(-1,true));
    this.next = iconButton('跳到下一条提问','M6 9l6 6 6-6','session-turn-step',() => this.step(1,true));
    controls.append(make('span',null,'滚轮逐条预览 · 点击跳转'),this.previous,this.next);
    nearby.append(find,this.neighbors,this.answer,controls);
    reading.append(rail,this.preview,nearby);
    nearby.onpointerenter = () => clearTimeout(this.leaveTimer);
    nearby.onpointerleave = rail.onpointerleave = () => {
      if (nearby.hidden) return this.hidePreview();
      clearTimeout(this.leaveTimer);
      this.leaveTimer = setTimeout(() => {
        if (document.activeElement !== query) this.hidePreview();
      },180);
    };
    query.onblur = () => {
      if (!nearby.matches(':hover') && !rail.matches(':hover')) this.hidePreview();
    };
    for (const node of [rail,nearby]) node.addEventListener('wheel',event => this.onWheel(event),{passive:false});
    this.resize = new ResizeObserver(() => this.draw());
    this.resize.observe(rail);
    const back = this.back = iconButton('返回原位置','M9 5l-6 6 6 6M3 11h12a6 6 0 0 1 6 6v2','session-turn-return',() => this.returnToOrigin());
    back.append('返回原位置');
    back.hidden = true;
    footer.append(back);

    const menu = this.menu = make('section','session-turn-directory');
    menu.hidden = true;
    menu.setAttribute('role','dialog');
    menu.setAttribute('aria-label','对话导航');
    const bar = make('div','session-turn-search');
    const input = this.input = make('input');
    input.type = 'search';
    input.placeholder = '搜索提问或输入 #轮次';
    input.setAttribute('aria-label','搜索提问或轮次');
    input.oninput = () => this.filter();
    bar.append(input,iconButton('关闭对话导航','M6 6l12 12M18 6L6 18','session-turn-close',() => this.close(true)));
    this.list = make('div','session-turn-list');
    this.list.onscroll = () => {
      if (this.list.scrollTop + this.list.clientHeight + 140 >= this.list.scrollHeight) this.appendResults();
    };
    menu.append(bar,this.list);
    menu.onkeydown = event => this.onKey(event);
    session.chat.append(menu);
    this.outside = event => {
      const tips = session.app.tooltips;
      if (tips?.visible && menu.contains(tips.visible) && tips.tip.contains(event.target)) return;
      if (!menu.contains(event.target) && !trigger.contains(event.target)) this.close();
    };
    this.sync();
  }

  dispose() {
    this.close();
    this.resize.disconnect();
    this.controller?.abort();
    if (this.frame) window.cancelAnimationFrame(this.frame);
    this.disposed = true;
  }

  sync() {
    if (this.disposed) return;
    const s = this.session, task = s.newDraft ? undefined : s.task;
    const changed = task?.id !== this.task;
    if (changed || !task) {
      this.close();
      this.forgetOrigin();
      this.task = task?.id;
    }
    const last = s.turns?.at(-1);
    const running = this.activeTurn(s.headStatus);
    const count = task?.metrics?.turnCount;
    // Loading a window of older turns must not invalidate the directory.
    if (changed || this.head !== s.head) this.followup = undefined;
    this.head = s.head;
    if (last?.id === this.head && last) this.followup = last.timeline?.findLast(item => item.kind === 'user')?.id;
    const key = [task?.id,this.head,count,running,this.followup].join('|');
    if (this.key !== key) {
      if (!this.nearby.hidden) {
        if (this.nearbySearch || document.activeElement === this.nearbyInput) {
          // A live turn can finish while the user is typing. Keep the field mounted across the refresh.
          this.searchAnchor = this.shown?.index ?? this.nearbySearch?.origin ?? this.searchAnchor ?? 0;
          this.nearbySearch = this.shown = undefined;
          this.neighbors.replaceChildren();
          this.matchCount.textContent = '';
          this.answer.textContent = '正在读取提问…';
          this.previous.disabled = this.next.disabled = true;
        } else this.hidePreview();
      }
      this.key = key;
      this.controller?.abort();
      this.total = this.loading = this.items = this.error = this.byTurn = undefined;
      this.running = running;
      if (!this.menu.hidden || this.hoverY != null) void this.load();
    }
    const size = task ? (this.total ?? count ?? s.turns?.length ?? 0) : 0;
    const partial = task && this.total == null && count == null && s.more;
    const text = this.numbers.format(size)+(partial ? '+ 轮' : ' 轮');
    if (text !== this.label.textContent) this.label.textContent = text;
    s.chatTurns.hidden = !task || (!size && count == null);
    this.trigger.disabled = !size;
    const length = this.items?.length ?? size;
    this.rail.hidden = length < 2 && !partial;
    if (this.length !== length || this.drawnKey !== key) {
      this.length = length;
      this.rail.style.setProperty('--rail-height',Math.max(28,(length-1)*16)+'px');
      this.drawnKey = key;
      this.draw();
    }
  }

  load() {
    if (this.items || !this.task || this.disposed) return;
    if (this.loading) return this.loading;
    const controller = this.controller = new AbortController();
    this.error = undefined;
    this.loading = this.readPages(controller.signal).catch(error => {
      if (controller.signal.aborted) return;
      this.error = error.message || '暂时无法读取对话';
    }).finally(() => {
      if (controller.signal.aborted) return;
      this.loading = undefined;
      this.sync();
      if (!this.menu.hidden) { this.filter(); this.onScroll(); }
      this.showRailPreview();
    });
    return this.loading;
  }

  async readPages(signal) {
    const turns = [], seen = new Set();
    for (;;) {
      const before = turns.at(-1)?.id;
      const page = await this.session.fetch('/task-prompts',{params:{task:this.task,before},signal});
      if (signal.aborted) return;
      for (const turn of page.turns) {
        if (seen.has(turn.id)) throw new Error('对话已更新，请重试');
        seen.add(turn.id);
        turns.push(turn);
      }
      if (!page.more) break;
      if (!page.turns.length) throw new Error('无法读取更早的提问');
    }
    this.byTurn = new Map();
    this.total = turns.length;
    this.items = turns.reverse().flatMap((turn,i) => {
      const group = turn.prompts.map(prompt => ({
        ...prompt,turn:turn.id,number:i+1,answer:turn.answer,status:turn.status,completedAt:turn.completedAt,
        stamp:prompt.startedAt || turn.startedAt,
      }));
      this.byTurn.set(turn.id,group);
      return group;
    });
    this.items.forEach((item,i) => { item.index = i; });
  }

  draw() {
    this.lens = undefined;
    if (this.rail.hidden || !this.rail.clientHeight) {
      if (this.hoverY != null || this.pendingHover) this.hidePreview();
      return;
    }
    const count = Math.min(Math.max(2,this.length),Math.max(2,Math.floor(this.rail.clientHeight/7)));
    this.ticks = Array.from({length:count},(_,i) => {
      const tick = this.make('i');
      tick.style.top = i/(count-1)*100+'%';
      if (i === count-1 && this.running) tick.className = 'running';
      return tick;
    });
    this.rail.replaceChildren(...this.ticks);
    this.showRailPreview();
    this.onScroll();
  }

  onScroll() {
    if (this.disposed || this.frame || this.rail.hidden || narrowWorkspaceLayout() && this.menu.hidden) return;
    this.frame = window.requestAnimationFrame(() => {
      this.frame = undefined;
      const {body,turns,turnNodes} = this.session;
      if (!body.clientHeight || !turns.length || this.rail.hidden) return;
      let index = this.length-1;
      if (!this.session.atBottom()) {
        const y = body.getBoundingClientRect().top + body.clientHeight*.2 + 2;
        let low = 0, high = turns.length;
        while (low+1 < high) {
          const mid = (low+high) >> 1;
          const node = turnNodes.get(turns[mid].id)?.node;
          if (node && node.getBoundingClientRect().top <= y) low = mid;
          else high = mid;
        }
        const id = turns[low].id, group = this.byTurn?.get(id);
        const current = group?.findLast(item => turnNodes.get(id)?.rows.get(item.row)?.node.getBoundingClientRect().top <= y);
        index = current?.index ?? group?.[0]?.index ?? Math.max(0,this.length-turns.length+low);
      }
      if (this.current !== index && !this.menu.hidden) {
        this.list.querySelector('[aria-current]')?.removeAttribute('aria-current');
        this.list.querySelector('[data-stop="'+index+'"]')?.setAttribute('aria-current','true');
      }
      this.current = index;
      if (!this.ticks?.length || narrowWorkspaceLayout()) return;
      const tick = this.tickAt(index/Math.max(1,this.length-1));
      if (tick !== this.active) {
        this.active?.classList.remove('current');
        this.active = tick;
        tick.classList.add('current');
      }
    });
  }

  fraction(y) {
    const bounds = this.rail.getBoundingClientRect();
    return clamp((y-bounds.top)/bounds.height,0,1);
  }
  tickAt(fraction) { return this.ticks[Math.round(fraction*(this.ticks.length-1))]; }
  nearest(fraction) { return this.items?.[Math.round(fraction*(this.items.length-1))]; }

  cancelHover() {
    clearTimeout(this.pendingHover?.timer);
    this.pendingHover = undefined;
  }
  activateHover() {
    if (!this.pendingHover) return;
    this.hoverY = this.pendingHover.latestY;
    this.cancelHover();
    if (this.items) this.showRailPreview();
    else void this.load();
  }
  hidePreview() {
    this.cancelHover();
    clearTimeout(this.pressTimer);
    clearTimeout(this.leaveTimer);
    this.wheelOrigin = this.wheelAt = this.scanStart = this.pendingJump = undefined;
    this.nearby.hidden = true;
    this.nearbySearch = this.searchAnchor = undefined;
    this.nearbyInput.value = this.matchCount.textContent = '';
    this.neighbors.replaceChildren();
    if (this.hoverFrame) window.cancelAnimationFrame(this.hoverFrame);
    this.hoverFrame = this.lens = undefined;
    this.hoverY = this.shown = undefined;
    this.preview.hidden = true;
    this.hoverTick?.classList.remove('hovered');
    this.rail.classList.remove('magnified');
    this.rail.style.removeProperty('--preview-y');
    for (const tick of this.expanded || []) tick.style.removeProperty('transform');
    this.expanded = undefined;
  }

  railFocus(y,height) {
    const last = this.ticks.length-1, step = height/last;
    const offset = distance => tickOffset(distance,step);
    const fraction = clamp(y/height,0,1);
    const previous = this.lens;
    const delta = previous ? y-previous.center : Infinity;
    let index = Math.round(fraction*(this.length-1));
    let center = this.length > this.ticks.length ? fraction*height : index*step;
    // Allow fine motion locally, then resume scanning the full range on long sweeps.
    this.scanStart ??= y;
    if (previous && Math.abs(y-this.scanStart) < 40 && Math.abs(delta) <= 2*step+offset(2)+step/2) {
      // Hit-test the expanded gaps before moving the magnification to the next stop.
      const distance = Math.abs(delta);
      const steps = distance < (step+offset(1))/2 ? 0 : distance < (3*step+offset(1)+offset(2))/2 ? 1 : 2;
      const next = previous.index+Math.sign(delta)*steps;
      if (next >= 0 && next < this.length) {
        index = next;
        center = clamp(previous.center+Math.sign(delta)*(steps*step+offset(steps)),0,height);
      }
    } else this.scanStart = y;
    if (y <= 1) { index = 0; center = 0; }
    if (y >= height-1) { index = this.length-1; center = height; }
    this.paintFocus(index,center,height);
  }

  paintFocus(index,center,height) {
    const last = this.ticks.length-1, step = height/last, slot = Math.round(center/step);
    this.lens = {index,center,height};
    this.rail.classList.add('magnified');
    this.rail.style.setProperty('--preview-y',center+'px');
    if (this.hoverTick !== this.ticks[slot]) {
      this.hoverTick?.classList.remove('hovered');
      this.hoverTick = this.ticks[slot];
      this.hoverTick.classList.add('hovered');
    }
    const expanded = new Set();
    for (let i = Math.max(0,slot-12); i <= Math.min(last,slot+12); i++) {
      const tick = this.ticks[i], top = i*step+tickOffset(i-slot,step)+(center-slot*step)*Math.max(0,1-Math.abs(i-slot)/12);
      const amount = Math.max(0,1-Math.abs(top-center)/60);
      const scale = amount*amount*(3-2*amount);
      const width = tick.classList.contains('running') ? 1+scale*.6 : 1+scale*2.8;
      tick.style.transform = 'translateY('+(top-i*step)+'px) scale('+width+','+(1+scale*.85)+')';
      expanded.add(tick);
    }
    for (const tick of this.expanded || []) if (!expanded.has(tick)) tick.style.removeProperty('transform');
    this.expanded = expanded;
  }
  showRailPreview() {
    if (this.hoverY == null || !this.ticks?.length || this.rail.hidden || !this.items && !this.error) return;
    const bounds = this.rail.getBoundingClientRect();
    if (!bounds.height) return;
    if (this.searchAnchor != null) {
      const index = this.searchAnchor;
      this.searchAnchor = undefined;
      if (this.items?.length) this.filterNearby(Math.min(index,this.items.length-1),bounds.height);
      else this.showNearby(undefined,true);
      return;
    }
    if (this.nearbySearch) {
      this.showMatch(bounds.height);
      return;
    }
    this.railFocus(this.hoverY-bounds.top,bounds.height);
    const item = this.items?.[this.lens.index];
    if (item && item !== this.shown) this.showNearby(item);
    else if (this.error && this.nearby.hidden) this.showNearby();
  }

  async onWheel(event) {
    if (event.ctrlKey || event.metaKey || !event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    event.preventDefault();
    event.stopPropagation();
    const now = event.timeStamp;
    if (!this.wheelAt || now-this.wheelAt > 160 || this.wheelDelta*event.deltaY < 0) this.wheelDelta = 0;
    this.wheelAt = now;
    this.wheelDelta += event.deltaY;
    if (!event.deltaMode && Math.abs(this.wheelDelta) < 36) return;
    this.wheelDelta = 0;
    this.activateHover();
    if (this.loading) await this.loading;
    this.step(Math.sign(event.deltaY),false);
  }

  filterNearby(origin = this.nearbySearch?.origin ?? this.lens?.index,height = this.lens?.height) {
    if (!this.items?.length || origin == null || !height) return;
    const query = this.nearbyInput.value.trim().toLowerCase();
    this.neighbors.replaceChildren();
    this.wheelOrigin = undefined;
    if (!query) {
      this.nearbySearch = undefined;
      this.matchCount.textContent = '';
      this.focusNearby(this.items[origin],height);
      return;
    }
    const matches = this.items.filter(item => item.text?.toLowerCase().includes(query));
    let cursor = 0;
    for (let i=1;i<matches.length;i++) {
      if (Math.abs(matches[i].index-origin) < Math.abs(matches[cursor].index-origin)) cursor = i;
    }
    this.nearbySearch = {query,matches,cursor,origin};
    this.showMatch(height);
  }
  showMatch(height) {
    const {matches,cursor} = this.nearbySearch;
    this.matchCount.textContent = matches.length ? (cursor+1)+' / '+matches.length : '0 / 0';
    this.focusNearby(matches[cursor],height);
  }
  focusNearby(item,height) {
    const index = item?.index ?? this.nearbySearch.origin;
    this.paintFocus(index,index/Math.max(1,this.length-1)*height,height);
    this.showNearby(item,true);
  }
  onNearbyKey(event) {
    if (event.isComposing) return;
    if (event.key === 'Escape') {
      if (this.nearbyInput.value) {
        this.nearbyInput.value = '';
        this.filterNearby();
      } else this.hidePreview();
    } else if (event.key === 'Enter') {
      if (this.shown) void this.jump(this.shown);
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      this.step(event.key === 'ArrowUp' ? -1 : 1,false);
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }
  step(direction,jump) {
    if (!this.lens) return;
    const search = this.nearbySearch;
    const item = search ? search.matches[search.cursor+direction] : this.items?.[this.lens.index+direction];
    if (!item) return;
    if (this.hoverFrame) window.cancelAnimationFrame(this.hoverFrame);
    this.hoverFrame = undefined;
    if (search) {
      search.cursor += direction;
      this.showMatch(this.lens.height);
    } else this.stepAlongRail(item);
    if (jump) {
      if (this.jumping) this.pendingJump = item;
      else void this.jump(item,true);
    }
  }
  stepAlongRail(item) {
    // Expand the first few steps even when many prompts share a tick. Preserve both endpoints.
    const origin = this.wheelOrigin ??= this.lens;
    const delta = item.index-origin.index;
    const distance = Math.abs(delta);
    const space = delta < 0 ? origin.center : origin.height-origin.center;
    const count = delta < 0 ? origin.index : this.items.length-1-origin.index;
    const fraction = distance/Math.max(1,count);
    const extra = Math.min(18,space/2)*Math.tanh(distance*.7)*(1-fraction);
    this.paintFocus(item.index,origin.center+Math.sign(delta)*(space*fraction+extra),origin.height);
    this.showNearby(item);
  }

  showNearby(item,keepTop = false) {
    const panel = this.nearby;
    const search = this.nearbySearch, items = search?.matches ?? this.items;
    const cursor = search?.cursor ?? item?.index;
    const start = item ? clamp(cursor-2,0,Math.max(0,items.length-5)) : 0;
    // Keep the hit targets still while the wheel changes the five visible prompts.
    const rows = this.neighbors.children;
    const count = item ? Math.min(5,items.length) : 0;
    for (let i=0;i<count;i++) {
      const entry = items[start+i];
      let row = rows[i];
      if (!row) {
        row = this.button('',() => this.jump(this.items[row.dataset.index]),'session-turn-neighbor');
        row.onpointerenter = () => { this.answer.textContent = this.items[row.dataset.index].answer || '暂无回答'; };
        row.onpointerleave = () => { this.answer.textContent = this.shown?.answer || '暂无回答'; };
        this.neighbors.append(row);
      }
      if (row.dataset.index !== String(entry.index)) {
        row.dataset.index = entry.index;
        const label = this.make('span');
        this.fillPrompt(label,entry,search?.query,6);
        row.replaceChildren(this.summary(entry),label);
      }
      if (entry === item) row.setAttribute('aria-current','true');
      else row.removeAttribute('aria-current');
    }
    this.shown = item;
    this.answer.textContent = this.error || (search && !item ? '没有匹配的提问' : item?.answer || '暂无回答');
    this.previous.disabled = !cursor;
    this.next.disabled = !item || cursor === items.length-1;
    // Follow deliberate pointer scans, but keep the panel and its buttons anchored during stepping.
    if (panel.hidden || !keepTop && !this.wheelOrigin) {
      panel.hidden = false;
      const rect = panel.parentElement.getBoundingClientRect();
      const selected = item && this.neighbors.children[cursor-start].getBoundingClientRect();
      const center = selected ? selected.top+selected.height/2-panel.getBoundingClientRect().top : panel.offsetHeight/2;
      panel.style.top = clamp(this.hoverY-rect.top-center,4,rect.height-panel.offsetHeight-4)+'px';
    }
  }

  fillPrompt(label,item,query,leading = 14) {
    const text = promptLabel(item);
    const at = query ? text.toLowerCase().indexOf(query) : -1;
    if (at < 0) label.textContent = text.slice(0,240);
    else {
      const start = at <= leading+4 ? 0 : at-leading, stop = at+query.length;
      label.append((start ? '…' : '') + text.slice(start,at),this.make('mark',null,text.slice(at,stop)),text.slice(stop,stop+160));
    }
  }

  attachmentIcon() {
    const icon = this.session.app.createIcon('file');
    icon.innerHTML = '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m3 19 5-5 3 3 5-6 5 6"/>';
    return icon;
  }
  summary(item) {
    const meta = this.make('span','session-turn-info','#'+item.number);
    if (item.row !== 'prompt') meta.append(' · 追加');
    if (item.stamp) meta.append(' · '+time.format(item.stamp));
    if (item.images) meta.append(this.attachmentIcon());
    if (item.files) meta.append(this.session.app.createIcon('file'));
    return meta;
  }
  showPreview(item,y) {
    const preview = this.preview;
    if (!preview.hidden && this.shown === item && item) return;
    this.shown = item;
    preview.hidden = false;
    if (!item) preview.textContent = this.error || '正在读取提问…';
    else {
      const meta = this.summary(item);
      if (item.stamp) meta.prepend(dayLabel(item.stamp)+' · ');
      preview.replaceChildren(meta,this.make('strong',null,promptLabel(item)));
      preview.append(this.make('span','session-turn-info',replyLabel(item)),this.make('p',null,replySummary(item)));
    }
    const rect = preview.parentElement.getBoundingClientRect();
    preview.style.top = clamp(y-rect.top-preview.offsetHeight/2,4,rect.height-preview.offsetHeight-4)+'px';
  }

  open() {
    if (!this.task || this.trigger.disabled) return;
    this.hidePreview();
    this.menu.hidden = false;
    this.trigger.setAttribute('aria-expanded','true');
    const bounds = this.session.chat.getBoundingClientRect();
    const target = this.trigger.getBoundingClientRect();
    this.menu.style.setProperty('--directory-left',clamp(target.left-bounds.left-16,8,bounds.width-this.menu.offsetWidth-8)+'px');
    this.input.value = '';
    this.filter();
    this.onScroll();
    document.addEventListener('pointerdown',this.outside,true);
    document.addEventListener('keydown',this.escape,true);
    if (!narrowWorkspaceLayout()) this.input.focus({preventScroll:true});
    void this.load();
  }
  escape = event => {
    if (event.key === 'Escape' && !event.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      this.close(true);
    }
  };
  close(focus = false) {
    document.removeEventListener('pointerdown',this.outside,true);
    document.removeEventListener('keydown',this.escape,true);
    this.hidePreview();
    this.menu.hidden = true;
    this.trigger.setAttribute('aria-expanded','false');
    this.list.replaceChildren();
    this.results = this.selected = this.held = undefined;
    if (focus) this.trigger.focus({preventScroll:true});
  }
  onKey(event) {
    if (event.isComposing || !this.results?.length) return;
    if (event.key === 'Enter' && event.target === this.input) {
      event.preventDefault();
      void this.jump(this.results[this.cursor]);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      this.select(clamp(this.cursor+(event.key === 'ArrowDown' ? 1 : -1),0,this.results.length-1));
      this.input.focus({preventScroll:true});
    }
  }
  filter() {
    this.hidePreview();
    this.list.replaceChildren();
    this.list.scrollTop = 0;
    this.selected = this.lastDay = undefined;
    this.rendered = 0;
    this.query = this.input.value.trim().toLowerCase();
    const number = /^#(\d+)$/u.exec(this.query);
    this.results = (this.items || []).filter(item => number
      ? item.number === Number(number[1]) && item.row === 'prompt'
      : !this.query || promptLabel(item).toLowerCase().includes(this.query)).reverse();
    if (!this.results.length) {
      const message = this.error || (this.items ? '没有匹配的提问' : '正在读取提问…');
      this.list.append(this.make('div','session-turn-empty',message));
      if (this.error) this.list.append(this.button('重试',() => { void this.load(); this.filter(); },'session-quiet'));
      return;
    }
    this.appendResults();
    this.select(0);
  }
  appendResults() {
    if (!this.results) return;
    const end = Math.min(this.results.length,this.rendered+60);
    while (this.rendered < end) {
      const i = this.rendered++, item = this.results[i], day = dayLabel(item.stamp);
      if (day !== this.lastDay) {
        this.list.append(this.make('h3',null,day));
        this.lastDay = day;
      }
      const row = this.button('',event => {
        if (this.held === row && event.detail) { this.held = undefined; return; }
        void this.jump(item);
      },'session-turn-choice');
      row.dataset.index = i;
      row.dataset.stop = item.index;
      row.dataset.tooltip = replyLabel(item);
      row.tooltipHoverDelay = turnHoverDelay;
      row.tooltipDetail = () => replySummary(item);
      if (item.index === this.current) row.setAttribute('aria-current','true');
      const label = this.make('span','session-turn-text');
      this.fillPrompt(label,item,this.query);
      row.append(label,this.summary(item));
      row.onpointerdown = event => {
        this.held = undefined;
        if (event.pointerType !== 'touch') return;
        this.pressTimer = setTimeout(() => {
          this.held = row;
          this.showPreview(item,this.menu.getBoundingClientRect().top-108);
        },420);
      };
      row.onpointerup = row.onpointercancel = row.onpointerleave = () => this.hidePreview();
      row.oncontextmenu = event => event.preventDefault();
      this.list.append(row);
    }
  }
  select(i) {
    if (i >= this.rendered) this.appendResults();
    this.cursor = i;
    this.selected?.classList.remove('selected');
    this.selected = this.list.querySelector('[data-index="'+i+'"]');
    this.selected.classList.add('selected');
    if (i === 0) this.list.scrollTop = 0;
    else {
      const rect = this.selected.getBoundingClientRect(), list = this.list.getBoundingClientRect();
      if (rect.top < list.top) this.list.scrollTop += rect.top-list.top;
      else if (rect.bottom > list.bottom) this.list.scrollTop += rect.bottom-list.bottom;
    }
  }

  forgetOrigin() {
    this.origin = undefined;
    this.back.hidden = true;
  }
  async jump(item,keepPreview = false) {
    const s = this.session;
    if (!this.task || s.selecting || this.jumping) return;
    if (!keepPreview) this.close();
    const origin = this.origin || s.position(true) || {bottom:true};
    const offset = -Math.round(s.body.clientHeight*.2);
    const position = {turn:item.turn,offset,target:{row:item.row,offset}};
    const arrived = await this.go(position);
    if (this.pendingJump) {
      const next = this.pendingJump;
      this.pendingJump = undefined;
      if (arrived) this.origin = origin;
      return this.jump(next,true);
    }
    if (!arrived) return;
    this.origin = origin;
    this.back.hidden = false;
    const row = s.turnNodes.get(item.turn)?.rows.get(item.row)?.node;
    if (!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      row?.querySelector('.session-message')?.animate?.([
        {outline:'2px solid var(--accent)',outlineOffset:'3px'},
        {outline:'2px solid transparent',outlineOffset:'6px'},
      ],{duration:720,easing:'ease-out'});
    }
  }
  async returnToOrigin() {
    if (this.origin && !this.jumping && await this.go(this.origin)) this.forgetOrigin();
  }
  async go(position) {
    const s = this.session, task = this.task;
    this.jumping = true;
    try {
      if (position.bottom ? s.hasNewer() || s.task.external : position.turn && !s.turnNodes.has(position.turn)) {
        await s.refreshConversation(true,{anchor:position.turn ?? null,position,navigation:true});
      }
      if (this.disposed || this.task !== task || s.selecting || s.newDraft) return false;
      if (position.turn && !s.turnNodes.has(position.turn)) {
        if (s.chatError.hidden) s.setChatError('未找到这条提问，请重新打开对话导航。');
        return false;
      }
      s.pendingPosition = position;
      s.restorePosition();
      if (s.navigationWindow) void s.loadNewer();
      s.app.queuePersist();
      return true;
    } finally {
      this.jumping = false;
    }
  }
}
