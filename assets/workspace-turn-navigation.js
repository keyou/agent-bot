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
const turnSuffix = (item,compact = false) => (item.row !== 'prompt' ? ' · 追加' : '')+
  (!compact && item.stamp ? ' · '+time.format(item.stamp) : '');
const turnLabel = item => '#'+item.number+turnSuffix(item);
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
const bookmarkPath = 'M6 4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v17l-6-4-6 4z';

// The index is chronological. A follow-up has its own stop but shares its parent's turn number.
export class TurnNavigation {
  constructor(session,reading,footer,{make,button,iconButton,activeTurn,headerNumbers,read,save}) {
    this.session = session;
    this.make = make;
    this.button = button;
    this.iconButton = iconButton;
    this.read = read;
    this.save = save;
    this.activeTurn = activeTurn;
    this.numbers = headerNumbers;
    this.find = session.app.createChatFind(this,reading);
    const trigger = this.trigger = iconButton('对话导航',listPath,'session-turn-trigger',() => this.menu.inert ? this.open() : this.close());
    trigger.setAttribute('aria-expanded','false');
    trigger.setAttribute('aria-haspopup','dialog');
    this.label = make('span');
    trigger.append(this.label);
    session.chatTurns.append(trigger);
    const rail = this.rail = make('div','session-turn-rail');
    rail.setAttribute('aria-hidden','true');
    // A jump can move the rail under a stationary pointer and emit another pointerenter.
    rail.onpointermove = event => {
      if (event.pointerType === 'touch' || event.buttons) return;
      this.cancelLeave();
      if (this.nearbySearch) return;
      if (this.hoverY == null) {
        // Wait once on entry. Motion during that wait only changes the target.
        this.pendingHover ??= {timer:setTimeout(() => this.activateHover(),turnHoverDelay)};
        this.pendingHover.latestY = event.clientY;
        return;
      }
      const origin = this.wheelOrigin;
      if (origin?.pointerY != null) {
        // Measure drift from the last wheel event, not the moving peak or each tiny pointer step.
        const tolerance = event.timeStamp-this.wheelAt < 180 ? 18 : 12;
        if (Math.abs(event.clientY-origin.pointerY) <= Math.min(tolerance,origin.height/4)) return;
      } else if (event.clientY === this.hoverY || origin && Math.abs(event.clientY-this.hoverY) < 3) return;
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
      const selected = this.items?.[this.lens?.index];
      const fraction = selected ? undefined : this.fraction(event.clientY ?? this.pendingHover?.latestY);
      this.cancelHover();
      await this.load();
      if (this.disposed || this.task !== task) return;
      const item = selected ?? this.nearest(fraction);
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
    const detail = make('div','session-turn-detail');
    this.detailHead = make('div','session-turn-detail-head');
    this.detailPrompt = make('div','session-turn-original');
    this.answer = make('p','session-turn-reply');
    detail.append(this.detailHead,this.detailPrompt,this.answer);
    const controls = make('div','session-turn-steps');
    this.previous = iconButton('跳到上一条提问','M6 15l6-6 6 6','session-turn-step',() => this.step(-1,true));
    this.next = iconButton('跳到下一条提问','M6 9l6 6 6-6','session-turn-step',() => this.step(1,true));
    controls.append(make('span',null,'滚轮逐条预览 · 点击跳转'),this.previous,this.next);
    nearby.append(find,this.neighbors,detail,controls);
    reading.append(rail,this.preview,nearby);
    nearby.onpointerenter = rail.onpointerenter = () => this.cancelLeave();
    nearby.onpointerleave = rail.onpointerleave = () => {
      if (nearby.hidden) return this.hidePreview();
      if (this.leaveTimer != null) return;
      this.leaveTimer = setTimeout(() => {
        this.leaveTimer = undefined;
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
    // The directory becomes inert immediately, but stays visible during its exit.
    menu.inert = true;
    menu.hidden = true;
    menu.setAttribute('role','dialog');
    menu.setAttribute('aria-label','对话导航');
    const bar = make('div','session-turn-search');
    const input = this.input = make('input');
    input.type = 'search';
    input.placeholder = '搜索提问或输入 #轮次';
    input.setAttribute('aria-label','搜索提问或轮次');
    input.oninput = () => this.filter();
    const marked = this.markFilter = iconButton('只看已标记的轮次',bookmarkPath,'session-turn-close session-turn-mark-filter',() => {
      marked.setAttribute('aria-pressed',String(marked.getAttribute('aria-pressed') !== 'true'));
      this.filter();
    });
    marked.dataset.tooltip = '只看已标记的轮次';
    bar.append(input,marked,iconButton('关闭对话导航','M6 6l12 12M18 6L6 18','session-turn-close',() => this.close(true)));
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
    this.find.dispose();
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
      this.find.close();
      this.close();
      this.forgetOrigin();
      this.task = task?.id;
      this.markKey = task && !task.ephemeral ? 'agentbot-workspace-turn-marks:'+s.storageBase+':'+task.id : undefined;
      const saved = this.markKey ? this.read(this.markKey,[]) : s.temporaryTurnMarks?.get(task?.id);
      this.marks = new Set(Array.isArray(saved) ? saved.filter(id => typeof id === 'string') : []);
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
          this.showDetail(undefined,'正在读取提问…');
          this.previous.disabled = this.next.disabled = true;
        } else this.hidePreview();
      }
      this.key = key;
      if (!this.find.form.hidden) this.find.query();
      this.controller?.abort();
      this.total = this.loading = this.items = this.error = this.byTurn = undefined;
      this.running = running;
      if (!this.menu.inert || this.hoverY != null || this.marks.size) void this.load();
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
      this.paintMarks();
      if (!this.menu.inert) { this.filter(); this.onScroll(); }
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

  markButton(turn,className = '') {
    const mark = this.iconButton('标记此轮',bookmarkPath,'session-turn-mark '+className,() => {
      const id = mark.dataset.turnMark;
      if (this.marks.has(id)) this.marks.delete(id);
      else this.marks.add(id);
      if (this.markKey) {
        if (!this.save(this.markKey,[...this.marks])) this.session.setChatError('浏览器无法保存轮次标记，刷新后可能丢失。');
      } else {
        this.session.temporaryTurnMarks ??= new Map();
        this.session.temporaryTurnMarks.set(this.task,[...this.marks]);
      }
      for (const control of this.session.chat.querySelectorAll('[data-turn-mark]')) {
        if (control.dataset.turnMark === id) this.updateMark(control,id);
      }
      if (this.items) this.paintMarks();
      else if (this.marks.size) void this.load();
      if (!this.menu.inert && this.markFilter.getAttribute('aria-pressed') === 'true') this.filter();
    });
    this.updateMark(mark,turn);
    return mark;
  }
  updateMark(button,turn) {
    const marked = this.marks.has(turn);
    button.dataset.turnMark = turn;
    button.dataset.tooltip = marked ? '取消标记' : '标记此轮';
    button.setAttribute('aria-label',button.dataset.tooltip);
    button.setAttribute('aria-pressed',String(marked));
  }
  paintMarks() {
    for (const row of this.neighbors.children) {
      row.classList.toggle('marked',this.marks.has(this.items?.[row.dataset.index]?.turn));
    }
    for (const tick of this.markedTicks?.keys() || []) tick.classList.remove('marked');
    this.markedTicks = new Map();
    if (!this.ticks?.length) return;
    for (const id of this.marks) {
      const item = this.byTurn?.get(id)?.[0];
      if (!item) continue;
      const tick = this.tickAt(item.index/Math.max(1,this.length-1));
      if (!this.markedTicks.has(tick)) this.markedTicks.set(tick,[]);
      this.markedTicks.get(tick).push(item);
      tick.classList.add('marked');
    }
    this.focusMark();
  }
  focusMark() {
    const item = this.items?.[this.lens?.index];
    const origin = item && this.marks.has(item.turn) ? this.byTurn.get(item.turn)[0] : undefined;
    const tick = origin && this.tickAt(origin.index/Math.max(1,this.length-1));
    if (this.focusedMark === tick) return;
    this.focusedMark?.classList.remove('focused-mark');
    this.focusedMark = tick;
    tick?.classList.add('focused-mark');
    this.rail.classList.toggle('marked-focus',Boolean(tick));
  }
  draw() {
    this.lens = undefined;
    this.panelGeometry = undefined;
    if (this.rail.hidden || !this.rail.clientHeight) {
      if (this.hoverY != null || this.pendingHover) this.hidePreview();
      if (this.ticks) {
        this.rail.replaceChildren();
        this.ticks = this.active = undefined;
      }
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
    this.paintMarks();
    this.showRailPreview();
    this.onScroll();
  }

  onScroll() {
    if (this.disposed || this.frame || this.rail.hidden || !this.ticks && this.menu.inert) return;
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
      if (this.current !== index && !this.menu.inert) {
        this.list.querySelector('[aria-current]')?.removeAttribute('aria-current');
        this.list.querySelector('[data-stop="'+index+'"]')?.setAttribute('aria-current','true');
      }
      this.current = index;
      if (!this.ticks?.length) return;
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
  nearest(fraction) {
    const position = fraction*(this.length-1);
    if (fraction === 0 || fraction === 1) return this.items?.[position];
    // A single tick may represent several prompts. Entering a bookmark targets the marked turn.
    const marked = this.markedTicks?.size && this.markedTicks.get(this.tickAt(fraction));
    if (marked) return marked.reduce((a,b) => Math.abs(a.index-position) <= Math.abs(b.index-position) ? a : b);
    return this.items?.[Math.round(position)];
  }

  cancelHover() {
    clearTimeout(this.pendingHover?.timer);
    this.pendingHover = undefined;
  }
  activateHover() {
    if (!this.pendingHover) return;
    this.hoverY = this.pendingHover.latestY;
    this.cancelHover();
    this.showRailPreview();
    if (!this.items) void this.load();
  }
  cancelLeave() {
    clearTimeout(this.leaveTimer);
    this.leaveTimer = undefined;
  }
  hidePreview() {
    this.cancelHover();
    clearTimeout(this.detailTimer);
    this.detailRow = undefined;
    clearTimeout(this.pressTimer);
    this.cancelLeave();
    this.wheelOrigin = this.wheelAt = this.scanStart = this.pendingJump = undefined;
    this.nearby.hidden = true;
    this.panelGeometry = undefined;
    this.nearbySearch = this.searchAnchor = undefined;
    this.nearbyInput.value = this.matchCount.textContent = '';
    this.neighbors.replaceChildren();
    if (this.hoverFrame) window.cancelAnimationFrame(this.hoverFrame);
    this.hoverFrame = this.lens = undefined;
    this.focusMark();
    this.hoverY = this.shown = undefined;
    this.preview.hidden = true;
    this.hoverTick?.classList.remove('hovered');
    this.hoverTick = undefined;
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
    const delta = previous ? y-previous.snap : Infinity;
    let index = this.nearest(fraction)?.index ?? Math.round(fraction*(this.length-1));
    let center = this.length > this.ticks.length ? fraction*height : index*step;
    // Allow fine motion locally, then resume scanning the full range on long sweeps.
    this.scanStart ??= y;
    // A physical bookmark takes precedence over a nearby expanded stop during a slow scan.
    if (previous && !this.marks.has(this.items?.[index]?.turn) && Math.abs(y-this.scanStart) < 40 && Math.abs(delta) <= 2*step+offset(2)+step/2) {
      // Hit-test the expanded gaps before moving the magnification to the next stop.
      const distance = Math.abs(delta);
      const steps = distance < (step+offset(1))/2 ? 0 : distance < (3*step+offset(1)+offset(2))/2 ? 1 : 2;
      const next = previous.index+Math.sign(delta)*steps;
      if (next >= 0 && next < this.length) {
        index = next;
        center = clamp(previous.snap+Math.sign(delta)*(steps*step+offset(steps)),0,height);
      }
    } else this.scanStart = y;
    if (y <= 1) { index = 0; center = 0; }
    if (y >= height-1) { index = this.length-1; center = height; }
    // Keep fine-grained hit testing independent from the cursor's visual position.
    this.paintFocus(index,clamp(y,0,height),height,center);
  }

  paintFocus(index,center,height,snap = center) {
    const last = this.ticks.length-1, step = height/last, slot = Math.round(center/step);
    this.lens = {index,center,height,snap};
    this.focusMark();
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
      tick.style.transform = 'translateY('+(top-i*step)+'px) scale('+(1+scale*2.8)+','+(1+scale*.85)+')';
      expanded.add(tick);
    }
    for (const tick of this.expanded || []) if (!expanded.has(tick)) tick.style.removeProperty('transform');
    this.expanded = expanded;
  }
  showRailPreview() {
    if (this.hoverY == null || !this.ticks?.length || this.rail.hidden) return;
    const bounds = this.rail.getBoundingClientRect();
    if (!bounds.height) return;
    if (this.searchAnchor != null) {
      if (!this.items && !this.error) return;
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
    // Both the peak and the popover stay anchored to the end tick during overshoot.
    this.hoverY = clamp(this.hoverY,bounds.top,bounds.top+bounds.height);
    this.railFocus(this.hoverY-bounds.top,bounds.height);
    const item = this.items?.[this.lens.index];
    if (item && (item !== this.shown || this.detailRow?.dataset.index !== String(item.index))) this.showNearby(item);
    else if (item && !this.wheelOrigin) this.positionNearby();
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
    const pointerY = event.currentTarget === this.rail ? event.clientY ?? this.hoverY : undefined;
    if (this.loading) await this.loading;
    this.step(Math.sign(event.deltaY),false,pointerY);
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
  step(direction,jump,pointerY) {
    if (!this.lens) return;
    const search = this.nearbySearch;
    const item = search ? search.matches[search.cursor+direction] : this.items?.[this.lens.index+direction];
    if (!item) return;
    if (this.hoverFrame) window.cancelAnimationFrame(this.hoverFrame);
    this.hoverFrame = undefined;
    if (search) {
      search.cursor += direction;
      this.showMatch(this.lens.height);
    } else this.stepAlongRail(item,pointerY);
    if (jump) {
      if (this.jumping) this.pendingJump = item;
      else void this.jump(item,true);
    }
  }
  stepAlongRail(item,pointerY) {
    // Expand the first few steps even when many prompts share a tick. Preserve both endpoints.
    const origin = this.wheelOrigin ??= {...this.lens};
    origin.pointerY = pointerY;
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
    let selected;
    for (let i=0;i<count;i++) {
      const entry = items[start+i];
      let row = rows[i];
      if (!row) {
        row = this.button('',() => this.jump(this.items[row.dataset.index]),'session-turn-neighbor');
        // Crossing other rows on the way to the bookmark must not retarget the button.
        row.onpointerenter = row.onpointermove = () => {
          clearTimeout(this.detailTimer);
          if (row !== this.detailRow) this.detailTimer = setTimeout(() => this.showDetail(row),turnHoverDelay);
        };
        row.onpointerleave = () => clearTimeout(this.detailTimer);
        this.neighbors.append(row);
      }
      if (row.dataset.index !== String(entry.index)) {
        row.dataset.index = entry.index;
        row.classList.toggle('marked',this.marks.has(entry.turn));
        const label = this.make('span');
        this.fillPrompt(label,entry,search?.query,6);
        row.replaceChildren(this.summary(entry,{compact:true}),label);
      }
      if (entry === item) {
        selected = row;
        row.setAttribute('aria-current','true');
      } else row.removeAttribute('aria-current');
    }
    this.shown = item;
    this.showDetail(selected,this.error || '没有匹配的提问');
    this.previous.disabled = !cursor;
    this.next.disabled = !item || cursor === items.length-1;
    // Follow deliberate pointer scans, but keep the panel and its buttons anchored during stepping.
    if (panel.hidden || !keepTop && !this.wheelOrigin) {
      panel.hidden = false;
      this.positionNearby();
    }
  }

  showDetail(row,emptyText) {
    clearTimeout(this.detailTimer);
    this.detailRow?.classList.remove('previewed');
    this.detailRow = row;
    const item = row && this.items[row.dataset.index];
    this.detailHead.hidden = this.answer.hidden = !item;
    this.detailPrompt.replaceChildren();
    if (!item) {
      this.detailHead.replaceChildren();
      this.detailPrompt.textContent = emptyText;
      this.answer.textContent = '';
      return;
    }
    row.classList.add('previewed');
    if (!this.detailHead.firstElementChild) {
      this.detailMark = this.markButton(item.turn);
      this.detailHead.append(this.make('span','session-turn-info'),this.detailMark);
    } else this.updateMark(this.detailMark,item.turn);
    this.detailHead.firstElementChild.textContent = turnLabel(item);
    this.fillPrompt(this.detailPrompt,item,this.nearbySearch?.query,18);
    this.answer.textContent = item.answer ? replySummary(item) : '暂无回答';
  }

  positionNearby() {
    const panel = this.nearby;
    if (!this.panelGeometry) {
      const rect = panel.parentElement.getBoundingClientRect();
      const first = this.neighbors.firstElementChild?.getBoundingClientRect();
      this.panelGeometry = {top:rect.top,limit:rect.height-panel.offsetHeight-4,
        inset:first ? first.top-panel.getBoundingClientRect().top : panel.offsetHeight/2,step:first?.height || 0};
    }
    const {top,limit,inset,step} = this.panelGeometry;
    const index = this.shown?.index ?? 0;
    const start = clamp(index-2,0,Math.max(0,this.length-5));
    panel.style.top = clamp(this.hoverY-top-inset-(index-start+.5)*step,4,limit)+'px';
  }

  fillPrompt(label,item,query,leading = 14) {
    const text = promptLabel(item);
    const lower = query && text.toLowerCase();
    const at = query ? lower.indexOf(query) : -1;
    if (at < 0) {
      label.textContent = text.slice(0,240);
      return;
    }
    let start = at <= leading+4 ? 0 : at-leading;
    // Keep a late match in view even when the original prompt contains blank lines.
    if (label === this.detailPrompt) start = Math.max(start,text.lastIndexOf('\n',at-1)+1);
    if (start) label.append('…');
    const end = at+query.length+160;
    for (let hit=at;hit !== -1 && hit < end;hit=lower.indexOf(query,start)) {
      const stop = hit+query.length;
      label.append(text.slice(start,hit),this.make('mark',null,text.slice(hit,stop)));
      start = stop;
    }
    label.append(text.slice(start,end));
  }

  attachmentIcon() {
    const icon = this.session.app.createIcon('file');
    icon.innerHTML = '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m3 19 5-5 3 3 5-6 5 6"/>';
    return icon;
  }
  summary(item,{compact = false,bookmark = false} = {}) {
    const meta = this.make('span','session-turn-info');
    if (bookmark) {
      const mark = this.markButton(item.turn);
      mark.append(String(item.number));
      meta.append(mark,turnSuffix(item));
    } else meta.append('#'+item.number+turnSuffix(item,compact));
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
    this.find.close();
    if (!this.task || this.trigger.disabled) return;
    this.hidePreview();
    this.exit = undefined;
    this.menu.hidden = false;
    this.trigger.setAttribute('aria-expanded','true');
    const bounds = this.session.chat.getBoundingClientRect();
    const target = this.trigger.getBoundingClientRect();
    this.menu.style.setProperty('--directory-left',clamp(target.left-bounds.left-16,8,bounds.width-this.menu.offsetWidth-8)+'px');
    this.menu.inert = false;
    this.input.value = '';
    this.markFilter.setAttribute('aria-pressed','false');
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
    if (this.menu.inert) return;
    this.menu.inert = true;
    this.trigger.setAttribute('aria-expanded','false');
    this.results = this.selected = this.held = undefined;
    if (focus) this.trigger.focus({preventScroll:true});
    const exit = this.exit = this.menu.getAnimations?.().find(animation => animation.transitionProperty === 'transform');
    const clear = () => {
      if (this.exit !== exit) return;
      this.exit = undefined;
      this.menu.hidden = true;
      this.list.replaceChildren();
    };
    if (exit) exit.finished.then(clear,clear);
    else clear();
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
    const loading = !this.items && !this.error;
    this.list.setAttribute('aria-busy',String(loading));
    if (loading) this.list.style.setProperty('--loading-turns',String(this.length));
    this.query = this.input.value.trim().toLowerCase();
    const number = /^#(\d+)$/u.exec(this.query);
    const markedOnly = this.markFilter.getAttribute('aria-pressed') === 'true';
    this.results = (this.items || []).filter(item => (!markedOnly || this.marks.has(item.turn)) && (number
      ? item.number === Number(number[1]) && item.row === 'prompt'
      : !this.query || promptLabel(item).toLowerCase().includes(this.query))).reverse();
    if (!this.results.length) {
      const message = this.error || (!this.items ? '正在读取提问…' : markedOnly && !this.query ? '暂无已标记的轮次' : '没有匹配的提问');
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
      row.append(label);
      row.setAttribute('aria-label',turnLabel(item)+' '+label.textContent);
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
      const entry = this.make('div','session-turn-entry');
      entry.append(row,this.summary(item,{bookmark:true}));
      this.list.append(entry);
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
  async go(position,signal) {
    const s = this.session, task = this.task;
    this.jumping = true;
    try {
      if (position.bottom ? s.hasNewer() || s.task.external : position.turn && !s.turnNodes.has(position.turn)) {
        await s.refreshConversation(true,{anchor:position.turn ?? null,position,navigation:true,signal});
      }
      if (signal?.aborted || this.disposed || this.task !== task || s.selecting || s.newDraft) return false;
      if (position.turn && !s.turnNodes.has(position.turn)) {
        if (!signal && s.chatError.hidden) s.setChatError('未找到这条提问，请重新打开对话导航。');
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
