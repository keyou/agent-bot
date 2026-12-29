(() => {
  const { min, max, round, abs } = Math;
  const { inFloatingPanel, floatingBounds, coveredByPanel } = window.AgentBotPetStage;
  const rails = {
    top: '.workspace-header',
    chat: '.session-chat-header',
    tasks: '.session-task-header',
    composer: '.session-composer-actions',
    files: '.file-toolbar',
    terminal: '.workspace-terminal-header',
  };
  const { title, paint, preview, air, state, footprint, fieldWidth, timber } = window.KakaPiece;
  const benefits = {
    grass: '喂养与制饲料', bed: '蔬菜口粮', plant: '水果口粮', pine: '采伐木材', fir: '采伐木材',
    bloom: '采收花草', flowers: '采收花草', herb: '采收花草',
    swing: '制饲料多 1 份', bridge: '浇水加速 4 分', pump: '灌溉促生长', snowman: '融水助长',
    mill: '采收多 1 份', farm: '采收多 1 份', bouquet: '授粉助收', harvest: '采收多 1 份',
    cart: '运输多 1 份', factory: '加工多 1 份', lantern: '夜工省体力', magic: '探矿更准',
    tent: '完工回 1 体力', letter: '果蔬采收留种', shelter: '避雨更耐饥', build: '避雨更耐饥',
  };
  const use = item => item.art?.use || ({ sleigh: 'cart', yuleTree: 'lantern' })[item.kind] || item.kind;
  const benefit = item => item.type === 'animal' ? '喂养后施肥' : benefits[use(item)];
  const details = {
    swing: '每批饲料多做 1 份', bridge: '每次浇水额外推进 4 分钟的生长',
    pump: '白天不寒冷时加快生长', snowman: '每次浇水额外推进 2 分钟的生长',
    cart: '采收、伐木或采矿时每趟多带 1 份物资', factory: '在加工坊里每批多产 1 份',
    lantern: '夜间加工的体力消耗减半', magic: '每次勘探发现矿脉的概率翻倍',
    tent: '每完成一批采集或加工恢复 1 点体力', letter: '每次采收水果或蔬菜时留 1 颗种子入库',
    build: '坏天气下喂食，动物多饱 30 分钟', mill: '采收多 1 份，同类增产效果不叠加',
  };
  function description(item) {
    const kind = use(item);
    if (item.type === 'animal') return '喂食后为一株生长中的植物施肥，加速 5 分钟';
    if (['bouquet', 'farm', 'harvest'].includes(kind)) return details.mill;
    if (kind === 'shelter') return details.build;
    return details[kind] || benefit(item);
  }
  function remainingTime(ms) {
    const minutes = Math.ceil(ms / 60000);
    const h = Math.floor(minutes / 60), m = minutes % 60;
    return [h && h + ' 小时', m && m + ' 分钟'].filter(Boolean).join(' ');
  }
  function condition(item, life, motion) {
    if (!item.remaining) return '已收纳';
    if (item.incubating && item.hatchIn > 0) return '孵化中 · ' + remainingTime(item.hatchIn) + '后破壳';
    const phase = state(item, air(life), life.pet.clock);
    if (item.type === 'animal') {
      if (motion?.eating) return '进食中';
      const age = item.progress < 1 ? '幼年' : item.wear > 0.18 ? '老年' : '成年';
      const activity = phase === '幼年' || phase === '散步' ? (motion?.walking ? '散步' : '休息') : phase;
      return age + ' · ' + activity;
    }
    if (item.type === 'plant') {
      if (item.ready) return timber(item) ? '可采伐' : '可采收';
      if (item.progress < 1 && !item.wear) {
        const growth = (item.regrowing ? '再生中 ' : '生长中 ') + Math.floor(item.progress * 100) + '%';
        return phase === '生长中' || phase === '再生中' ? growth : growth + ' · ' + phase;
      }
    }
    return phase;
  }
  const size = 36;
  const holdToDragMs = 350;
  const panes = {
    messages: '.session-chat-body',
    code: '.content-body',
    navigation: '.file-navigation',
    projects: '.session-projects',
    recent: '.session-recent-tasks > .session-task-rows',
  };
  const surfaces = {
    ...rails,
    tabs: '.file-tab-strip',
    taskPane: 'workspace-task-list',
    chatPane: 'workspace-chat',
    filePane: 'workspace-files',
  };
  const precision = 1_000_000;
  const visible = (el) => el?.clientWidth && el.clientHeight && !el.closest('[hidden],[inert]') && !inFloatingPanel(el) &&
    el.checkVisibility?.({ visibilityProperty: true }) !== false;
  const visibleSurface = (app, selector) => Array.from(app.querySelectorAll(selector)).find(visible);
  const hash = (s) => {
    let n = 2166136261;
    for (const c of s) n = Math.imul(n ^ c.charCodeAt(0), 16777619);
    return n & 2147483647;
  };
  const overlays = '.workspace-pet,.pet-piece,.pet-effects,.pet-storage,.workspace-tooltip';
  function underneath(x, y) {
    const hit = document.elementFromPoint?.(x, y);
    return hit?.closest(overlays)
      ? document.elementsFromPoint(x, y).find((node) => !node.closest(overlays))
      : hit;
  }
  function paneInfo(el, name) {
    const box = el.getBoundingClientRect();
    const files = el.closest('workspace-files');
    const scope =
      name === 'code'
        ? files?.activeKey || files?.querySelector('.file-tab.is-active')?.dataset.key
        : name === 'navigation'
          ? files?.querySelector('.file-toolbar [aria-pressed=true]')?.getAttribute('aria-label')
          : '';
    let scrollX = el.scrollLeft || 0;
    if (name === 'code')
      for (const inner of el.querySelectorAll('.workspace-code-scroll,.workspace-code-layout'))
        scrollX += inner.scrollLeft || 0;
    return {
      el,
      name,
      box,
      scope: hash(scope || ''),
      left: box.left - scrollX,
      top: box.top - (el.scrollTop || 0),
    };
  }
  function ports(app, panels = floatingBounds(app)) {
    const result = [];
    for (const [name, selector] of Object.entries(panes)) {
      const el =
        (name === 'code'
          ? app.filesPanel?.content
          : name === 'navigation'
            ? app.filesPanel?.navigation
            : name === 'messages'
              ? app.sessions?.body
              : null) || app.querySelector(selector);
      if (visible(el) && el.clientHeight > size && el.clientWidth > size) result.push(paneInfo(el, name));
    }
    for (const [name, selector] of Object.entries(surfaces)) {
      const el = visibleSurface(app, selector);
      if (el && el.clientWidth >= size && el.clientHeight >= 28)
        result.push({ name, el, box: el.getBoundingClientRect(), fixed: true });
    }
    for (const port of result) port.panels = panels;
    return result;
  }
  // The deepest matching pane owns the point, including when it scrolls offscreen.
  function portAt(ports, x, y) {
    const hit = underneath(x, y);
    return hit && ports.find((port) => port.el.contains(hit));
  }
  const overlaps = (a, x, y, width = size) =>
    2 * abs(a.x - x) < (a.width || size) + width + 2 && abs(a.y - y) < size + 1;
  // A full-width paragraph or line box often contains a large blank right margin.
  // Inspect only runs touched by the proposed footprint, never the entire document.
  function blank(port, x, y, width = size) {
    const { box, el } = port;
    if (coveredByPanel(port.panels, x, y, width, size)) return false;
    const pad = width / 2;
    const half = min(17, box.height / 2 - 1);
    if (
      x - pad < max(0, box.left) ||
      y - half < max(0, box.top) ||
      x + pad > min(window.innerWidth, box.right) ||
      y + half > min(window.innerHeight, box.bottom)
    )
      return false;
    const seen = new Set();
    const columns = width === size ? [0, -17, 17] : [0, 1-pad, pad-1, -34, 34, -17, 17];
    for (const dy of [0, 1 - half, half - 1])
      for (const dx of columns) {
        const hit = underneath(x + dx, y + dy);
        if (!hit || !el.contains(hit)) return false;
        if (seen.has(hit)) continue;
        if (
          hit.closest(
            'button,a,input,textarea,select,[contenteditable],[role=button],[role=tab],[role=separator],dialog,[role=menu],img,svg,iframe,canvas,video,summary,.line-number,.diff-number,.diff-marker,.workspace-code-gutter,.session-message.user,.session-task,.tree-file,.change-file,.xterm,.workspace-separator,.workspace-status-bar',
          )
        )
          return false;
        seen.add(hit);
        const run = hit.closest('.line,.markdown-body :is(p,li,h1,h2,h3,h4,th,td),.session-message-text');
        const spans = run
          ? [run.querySelector('.line-text,.diff-text') || run]
          : Array.from(hit.childNodes).filter((n) => n.nodeType === 3 && n.textContent.trim());
        for (const span of spans) {
          const range = document.createRange();
          range.selectNodeContents(span);
          for (const r of range.getClientRects())
            if (r.width && r.right > x - pad && r.left < x + pad && r.bottom > y - half && r.top < y + half)
              return false;
        }
      }
    return true;
  }
  function surfaceSpot(port, x, y, mount, width = size) {
    const { box, el, name } = port;
    const height = min(34, box.height - 2);
    // Let the cursor reach the edges of a short toolbar without clipping the art.
    if (box.height < 2 * size)
      y = max(box.top + height / 2, min(box.bottom - height / 2, y));
    if (!blank(port, x, y, width)) return;
    mount ??= [
      name,
      round(((x - box.left) * precision) / box.width),
      round(((y - box.top) * precision) / box.height),
    ];
    return { el, x, y, height, mount, width };
  }
  function scrollSpot(port, x, y, mount, width = size) {
    if (!blank(port, x, y, width)) return;
    if (!mount) {
      const turn =
        port.name === 'messages' &&
        document
          .elementsFromPoint(x, y)
          .find((el) => port.el.contains(el))
          ?.closest('[data-turn]');
      const ref = turn ? hash(turn.dataset.turn) : 0;
      mount = [
        port.name,
        max(0, round(x - port.left)),
        max(0, round(y - port.top)),
        port.scope,
        ref,
        turn ? max(0, round(y - turn.getBoundingClientRect().top)) : 0,
      ];
    }
    return { el: port.el, x, y, mount, height: size, width };
  }
  function resolve(ports, mount, width = size) {
    const [name, x, y, scope, turn, offset] = mount;
    const port = ports.find((p) => p.name === name && p.scope === scope);
    if (!port) return;
    if (port.fixed) {
      const { box } = port;
      const left = round(box.left + (x * box.width) / precision);
      const top = round(box.top + (y * box.height) / precision);
      if (portAt(ports, left, top) !== port) return;
      return surfaceSpot(port, left, top, mount, width);
    }
    let top = port.top + y;
    if (turn) {
      const row = Array.from(port.el.querySelectorAll('[data-turn]')).find(
        (el) => hash(el.dataset.turn) === turn,
      );
      if (!row) return;
      top = row.getBoundingClientRect().top + offset;
    }
    return scrollSpot(port, round(port.left + x), round(top), mount, width);
  }

  const sameSlot = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  function vacancies(app, panels = floatingBounds(app)) {
    const slots = [];
    for (const [name, selector] of Object.entries(rails)) {
      const el = visibleSurface(app, selector);
      if (
        !el ||
        el.closest('[hidden],[inert],.session-chat-body,.session-groups,.file-navigation,.content-body')
      )
        continue;
      const r = el.getBoundingClientRect();
      if (r.width < size || r.height < 30 || r.top < 0 || r.bottom > window.innerHeight + 1) continue;
      // The toolbar may contain overflowing tabs or a horizontal status scroller.
      // Reserve the entire client box, including the apparently empty end.
      const occupied = Array.from(el.children, (child) => child.getBoundingClientRect())
        .filter((b) => b.width && b.height && b.bottom > r.top && b.top < r.bottom)
        .sort((a, b) => a.left - b.left);
      const y = round(r.top + r.height / 2);
      let start = max(3, r.left + 5);
      for (const b of [...occupied, { left: r.right, right: r.right }]) {
        const end = min(b.left - 4, window.innerWidth - 3);
        const count = Math.floor((end - start) / (size + 2));
        for (let i = 0; i < count; i++) {
          const x = round((start + end + (2 * i - count + 1) * (size + 2)) / 2);
          const height = min(34, Math.floor(r.height - 2));
          if (coveredByPanel(panels, x, y, size, height)) continue;
          const mount = [name, round((1000 * (x - r.left)) / r.width)];
          const field = i > 0 && i < count - 1 && !coveredByPanel(panels, x, y, fieldWidth, height);
          slots.push({ el, x, y, height, mount, field });
        }
        start = max(start, b.right + (name === 'top' ? 16 : 5));
      }
    }
    // Spread automatic placements across regions before filling any single toolbar.
    const rank = new Map();
    const order = new Map();
    for (const slot of slots) {
      const name = slot.mount[0],
        index = rank.get(name) || 0;
      order.set(slot, index);
      rank.set(name, index + 1);
    }
    return slots.sort((a, b) => order.get(a) - order.get(b));
  }
  // Probe a bounded number of visible margins. Never walk the rows of a long file.
  function openings(ports, occupied) {
    const result = [];
    if (!document.elementFromPoint) return result;
    for (const port of ports) {
      if (port.fixed && port.name !== 'tabs') continue;
      const r = port.box;
      const left = max(0, r.left) + 12, right = min(window.innerWidth, r.right) - 14;
      const bottom = min(r.bottom, window.innerHeight), top = max(0, r.top);
      if (right - left < size || bottom - top < size) continue;
      const points = [];
      const samples = port.fixed ? [[0.72, 0.5], [0.43, 0.5], [0.94, 0.5], [0.2, 0.5]] :
        [[1, 0.92], [0.08, 0.76], [0.54, 0.58], [1, 0.24], [0.35, 0.08],
          [0.42, 0.92], [1, 0.52], [0, 0.35], [1, 0.76], [0.7, 0.4], [1, 0.08]];
      for (const [u, v] of samples) {
        if (points.length === 3) break;
        const y = round(top + 18 + (bottom - top - size) * v);
        const x = round((left + right) / 2 + (u - 0.5) * max(0, right - left - fieldWidth));
        if (points.some(p => overlaps(p, x, y, fieldWidth)) || occupied.some(p => overlaps(p, x, y))) continue;
        const locate = port.fixed ? surfaceSpot : scrollSpot;
        const field = locate(port, x, y, undefined, fieldWidth);
        const slot = field || locate(port, x, y);
        if (!slot) continue;
        slot.width = size;
        slot.field = !!field;
        points.push(slot);
      }
      result.push(...points);
    }
    return result;
  }
  const regions = { messages:'chat', composer:'chat', projects:'tasks', recent:'tasks', navigation:'files' };
  const region = (name) => regions[name] || name;
  const fits = (slot, placed, width) => width === size ||
    (slot.field && ![...placed.values()].some(p => overlaps(p, slot.x, slot.y, width)));
  function availableSpot(free, placed, width, item = {}) {
    const usage = new Map();
    for (const p of placed.values()) {
      const area = region(p.mount[0]);
      usage.set(area, (usage.get(area) || 0) + 1);
    }
    let best, score = Infinity;
    for (const slot of free) {
      if (!fits(slot, placed, width)) continue;
      const name = slot.mount[0];
      const cost = (usage.get(region(name)) || 0) * 10 +
        (slot.mount.length === 6 ? 0 : name === 'tabs' ? 1 : 2) +
        (name === 'top' && item.kind === 'build' ? 3 : 0) +
        (item.type === 'animal' && !slot.field ? 3 : 0);
      if (cost < score) {
        best = slot;
        score = cost;
      }
    }
    return best;
  }
  // Bind the nearest vacancy once per new document. Scrolling must keep that binding.
  function nearby(item, ports, placed, cache, width) {
    const [name, x, y] = item.mount;
    const port = ports.find((p) => p.name === name);
    const key = [item.id, item.at, item.mount, port?.scope].join(':');
    const saved = cache.get(key);
    if (saved) return resolve(ports, saved, width);
    const [u, v] = item.point || [];
    const px = u == null ? (port?.left ?? 0) + x : round(u * window.innerWidth / precision);
    const py = v == null ? (port?.top ?? 0) + y : round(v * window.innerHeight / precision);
    const { box } = port || {};
    if (!box) return;
    const cx = max(box.left + width/2, min(px, box.right - width/2));
    const cy = max(box.top + 18, min(py, box.bottom - 18));
    for (const [dx, dy] of offsets) {
      const tx = round(cx + dx), ty = round(cy + dy);
      if ([...placed.values()].some((p) => overlaps(p, tx, ty, width))) continue;
      if (portAt(ports, tx, ty) !== port) continue;
      const point = port.fixed ? surfaceSpot(port, tx, ty, undefined, width) : scrollSpot(port, tx, ty, undefined, width);
      if (!point) continue;
      if (cache.size >= 128) cache.delete(cache.keys().next().value);
      cache.set(key, point.mount);
      return point;
    }
  }
  const offsets = [[0, 0]];
  for (const r of [20, 40, 76, 114, 152])
    for (const [x, y] of [[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,1],[1,-1],[-1,-1]])
      offsets.push([x*r, y*r]);
  function layout(items, slots, ports = [], anchored = new Map(), previous = new Map(), cache = new Map()) {
    const placed = new Map(),
      free = new Set(slots);
    // Keep a feeding pair on crowded toolbars without displacing a manual placement.
    const pair = new Set();
    if (items.length > slots.length && items.some((i) => i.remaining && i.type === 'animal')) {
      const active = items.filter((i) => i.remaining && !i.moved && !(i.mount?.length > 2));
      const animal = active.find((i) => i.type === 'animal' && i.wear < 0.62);
      const food = active.find((i) => i.ready) || active.find((i) => ['grass', 'plant', 'bed'].includes(i.kind));
      if (animal) pair.add(animal);
      if (food && slots.length > 1) pair.add(food);
    }
    const live = items
      .filter((item) => item.remaining > 0)
      .sort(
        (a, b) =>
          Number(!!a.nearby) - Number(!!b.nearby) ||
          Number(!!b.moved) - Number(!!a.moved) ||
          Number(pair.has(b)) - Number(pair.has(a)) ||
          Number(!!b.mount) - Number(!!a.mount) ||
          Number(cache.has('auto:' + b.id)) - Number(cache.has('auto:' + a.id)) ||
          footprint(b) - footprint(a) ||
          Number(a.type === 'animal') - Number(b.type === 'animal') ||
          Number(previous.has(b.id)) - Number(previous.has(a.id)) ||
          b.at - a.at,
      );
    for (const item of live) {
      let spot;
      const width = footprint(item);
      const assigned = item.mount || cache.get('auto:' + item.id);
      if (assigned?.length > 2) {
        const changed = item.nearby || (['code','navigation'].includes(assigned[0]) &&
          !ports.some((p) => p.name === assigned[0] && p.scope === assigned[3]));
        spot = changed ? nearby({ ...item, mount: assigned }, ports, placed, cache, width) :
          resolve(ports, assigned, width);
      } else if (assigned) {
        const [name, u] = assigned;
        for (const slot of free) {
          if (slot.mount[0] !== name || !fits(slot, placed, width)) continue;
          if (!spot || abs(slot.mount[1] - u) < abs(spot.mount[1] - u)) spot = slot;
        }
      } else if (anchored.has(item.id)) {
        spot = anchored.get(item.id);
      } else if (!item.moved) {
        spot = availableSpot(free, placed, width, item);
        if (spot) cache.set('auto:' + item.id, spot.mount);
      }
      if (!spot || [...placed.values()].some(p => overlaps(p, spot.x, spot.y, width))) continue;
      spot.width = width;
      for (const other of free) if (overlaps(other, spot.x, spot.y, width)) free.delete(other);
      placed.set(item.id, spot);
    }
    return { placed, free };
  }
  function node(tag, cls, parent) {
    const el = document.createElement(tag);
    el.className = cls;
    parent.append(el);
    return el;
  }
  function byDay(items) {
    const days = new Map();
    for (const item of items) {
      const date = item.createdDay || new Date(item.at || 0).toISOString().slice(0, 10);
      if (!days.has(date)) days.set(date, { groups: new Map(), count: 0 });
      const day = days.get(date);
      // Generated designs have content-based ids. Equal names need not mean equal artwork.
      const key = item.kind === 'creation' ? item.id : JSON.stringify([item.kind, item.crop, title(item)]);
      let group = day.groups.get(key);
      if (!group) {
        group = { item, count: 0, stored: 0 };
        day.groups.set(key, group);
      }
      day.count++;
      group.count++;
      if (!item.remaining) {
        group.stored++;
        if (group.item.remaining) group.item = item;
      }
    }
    return [...days].sort(([a], [b]) => b.localeCompare(a));
  }
  function elapsed(ms) {
    const seconds = Math.floor(ms / 1000);
    if (!seconds) return '不足 1 秒';
    const h = Math.floor(seconds / 3600), m = Math.floor(seconds / 60) % 60, s = seconds % 60;
    return [h && h + ' 小时', m && m + ' 分', (!h && s) && s + ' 秒'].filter(Boolean).join(' ');
  }
  function dayHeading(parent, date, today, total, existing) {
    const heading = existing || node('h3', 'pet-day', parent);
    heading.dataset.date = date;
    const [year, month, day] = date.split('-');
    const ago = (Date.parse(today) - Date.parse(date)) / 86400000;
    const prefix = ago === 0 ? '今天 · ' : ago === 1 ? '昨天 · ' : '';
    const stamp = heading.firstChild || node('time', '', heading);
    stamp.dateTime = date;
    stamp.textContent = prefix + (year === today?.slice(0, 4) ? '' : year + '年') + Number(month) + '月' + Number(day) + '日';
    const amount = heading.querySelector('span') || node('span', '', heading);
    amount.textContent = total;
    return heading;
  }
  function center(el, slot) {
    el.style.left = slot.x + 'px';
    el.style.top = slot.y + 'px';
    el.style.height = slot.height + 'px';
    el.style.width = (slot.width || size) + 'px';
  }
  class Shelf {
    constructor(life) {
      this.life = life;
      this.pet = life.pet;
      this.buttons = new Map();
      this.items = [];
      this.slots = [];
      this.placed = new Map();
      this.bindings = new Map();
      this.seenPorts = new Set();
      this.free = new Set();
      const { signal } = this.pet.abort;
      const schedule = () => {
        if (this.frame || signal.aborted || this.pet.piecesHidden) return;
        this.frame = window.requestAnimationFrame(() => {
          this.frame = null;
          // Measure the settled chat, not every intermediate position of a moving message.
          if (this.pet.session.sendMotions?.size) return schedule();
          this.refresh();
        });
      };
      this.resize = new ResizeObserver(schedule);
      if (window.MutationObserver) {
        const visibility = ['data-pane','data-sidebar-collapsed','data-files-collapsed',
          'data-chat-collapsed','data-explorer-collapsed','data-terminal-collapsed','data-task-sidebar','data-explorer-preview'];
        const observe = new window.MutationObserver((records) => {
          if (records.some((r) => visibility.includes(r.attributeName))) return schedule();
          if (
            this.follows &&
            records.some((r) =>
              (r.target.nodeType === 1 ? r.target : r.target.parentElement)?.closest(
                'workspace-chat,workspace-files,workspace-task-list',
              ),
            )
          )
            schedule();
        });
        observe.observe(this.pet.app, {
          subtree: true,
          childList: true,
          characterData: true,
          attributes: true,
          attributeFilter: ['hidden', ...visibility, 'data-view', 'aria-selected', 'data-key'],
        });
        signal.addEventListener('abort', () => observe.disconnect(), { once: true });
      }
      document.addEventListener(
        'scroll',
        () => {
          if (this.follows) schedule();
        },
        { capture: true, passive: true, signal },
      );
      window.addEventListener('resize', schedule, { signal });
      window.addEventListener('blur', () => {
        this.stopPreview();
        this.cancel();
      }, { signal });
      document.addEventListener(
        'pointerdown',
        (e) => {
          if (this.drawer && !this.drawer.contains(e.target) && !life.sill.node?.contains(e.target))
            this.close();
        },
        { signal, capture: true },
      );
      document.addEventListener(
        'keydown',
        (e) => {
          if (e.key !== 'Escape' || (!this.drag && !this.drawer)) return;
          e.preventDefault();
          e.stopPropagation();
          this.cancel();
          this.close();
          life.sill.node?.focus({ preventScroll: true });
        },
        { signal, capture: true },
      );
      signal.addEventListener(
        'abort',
        () => {
          if (this.frame) window.cancelAnimationFrame(this.frame);
          this.resize.disconnect();
          this.clear();
        },
        { once: true },
      );
    }
    clear() {
      this.unmount();
      this.close();
      this.bindings.clear();
      this.seenPorts.clear();
      this.pending = null;
      this.items = [];
      this.city = null;
      this.all = null;
      this.life.sill.node?.removeAttribute('data-count');
    }
    unmount() {
      this.cancel();
      this.resize.disconnect();
      this.tracked = null;
      for (const button of this.buttons.values()) {
        window.KakaCanvas?.reset(button.firstChild);
        button.remove();
      }
      this.buttons.clear();
      this.placed.clear();
      this.free.clear();
      this.slots = [];
      this.follows = false;
    }
    receive(local) {
      if (this.city !== this.life.city) this.clear();
      if (!local || local.id !== this.life.city || (this.city !== null && local.revision < this.version))
        return;
      const reload =
        this.drawer &&
        !this.drag &&
        (this.version !== local.revision ||
          this.items.some((i) => i.remaining && !local.exhibits?.some((p) => p.id === i.id && p.remaining)));
      this.city = local.id;
      this.version = local.revision;
      this.activityRevision = local.activityRevision;
      this.items = local.exhibits || [];
      const active = new Set(this.items.filter((p) => p.remaining && !p.mount).map((p) => 'auto:' + p.id));
      for (const key of this.bindings.keys())
        if (key.startsWith('auto:') && !active.has(key)) this.bindings.delete(key);
      this.redraw = true;
      this.refresh([...active].some(key => !this.bindings.has(key)));
      if (reload && this.drawer) {
        if (this.drawer.dataset.tab === 'works') this.loadAll();
        else this.reloadWorks = true;
      }
    }
    // Keep an unconfirmed drop above the last server snapshot, including during
    // scroll, resize and a poll started before the pointer was released.
    layoutItems() {
      const move = this.pending;
      if (!move || move.version !== this.version) return this.items;
      const items = this.items.filter(item => item.id !== move.id);
      if (move.target) {
        const item = this.items.find(item => item.id === move.id) || move.source;
        items.push({ ...item, mount: move.target, moved: true, nearby: false, remaining: item.remaining || 3600000 });
      }
      return items;
    }
    refresh(survey = false) {
      return window.AgentBotPetStage.readWorkspace(this.pet, () => this.placeItems(survey));
    }
    placeItems(survey) {
      if (this.city === null || this.city !== this.life.city) return this.clear();
      if (this.pet.piecesHidden) {
        this.unmount();
        this.updateHome();
        return;
      }
      if (this.drag) return;
      const items = this.layoutItems();
      const app = this.pet.app;
      const panels = floatingBounds(app);
      const slots = vacancies(app, panels);
      const scroll = ports(app, panels);
      // The file pane can finish opening after the first layout. Only rebalance
      // provisional pieces on crowded, visible surfaces the first time a pane appears.
      if (scroll.some(p => !this.seenPorts.has(p.name))) {
        const visible = new Map(scroll.map(p => [p.name, p]));
        const used = new Set();
        for (const [key, mount] of this.bindings) {
          const port = visible.get(mount[0]);
          if (!key.startsWith('auto:') || !port) continue;
          const area = region(mount[0]);
          if (used.has(area) || (!port.fixed && mount[1] > port.box.width)) this.bindings.delete(key);
          else used.add(area);
        }
        for (const name of visible.keys()) this.seenPorts.add(name);
        survey = true;
      }
      const anchored = new Map();
      for (const item of items) {
        const mark =
          item.remaining &&
          !item.moved &&
          !item.mount &&
          footprint(item) === size &&
          this.life.shop?.sites?.[item.index];
        if (
          !mark ||
          !['chat', 'preview'].includes(mark.area) ||
          mark.type !== 'edge' ||
          mark.shape !== 'soft'
        )
          continue;
        const row = this.life.terrain.rows.find((r) => r.area === mark.area && r.anchor === mark.anchor);
        const r = row?.read();
        const port = scroll.find((p) => !p.fixed && p.el.contains(row?.el || null));
        anchored.set(
          item.id,
          r &&
            port &&
            (scrollSpot(port, round(r.right - 18), round(r.top - 23)) ||
              scrollSpot(port, round(r.right + 24), round(r.top + 9))),
        );
      }
      if (survey) {
        const occupied = items.flatMap(i => {
          const p = this.placed.get(i.id);
          return p && (i.mount || this.bindings.has('auto:' + i.id)) ? [p] : [];
        });
        slots.unshift(...openings(scroll, occupied));
      }
      const { placed, free } = layout(items, slots, scroll, anchored, this.placed, this.bindings);
      this.follows = anchored.size > 0 || items.some((item) => {
        const mount = item.mount || this.bindings.get('auto:' + item.id);
        return item.remaining && mount?.length > 2 && mount[0] !== 'top';
      });
      this.scroll = scroll;
      this.slots = [...slots.filter(s => s.mount.length === 2 || free.has(s)),
        ...[...placed.values()].filter(s => s.mount.length > 2)];
      this.placed = placed;
      this.free = free;
      // Observe the bars and their immediate controls, never every line of chat or code.
      const watch = new Set([app]);
      for (const panel of panels) watch.add(panel.el);
      for (const port of scroll) {
        watch.add(port.el);
        if (port.fixed && (port.name in rails || port.name === 'tabs'))
          for (const child of port.el.children) watch.add(child);
      }
      for (const el of this.tracked || []) if (!watch.has(el)) this.resize.unobserve?.(el);
      for (const el of watch) if (!this.tracked?.has(el)) this.resize.observe(el);
      this.tracked = watch;
      for (const [id, button] of this.buttons)
        if (!placed.has(id)) {
          window.KakaCanvas?.reset(button.firstChild);
          button.remove();
          this.buttons.delete(id);
        }
      for (const item of items) {
        const slot = placed.get(item.id);
        if (!slot) continue;
        let b = this.buttons.get(item.id);
        const fresh = !b;
        if (!b) {
          b = node('button', 'pet-piece', app);
          b.type = 'button';
          b.dataset.piece = item.id;
          this.pieceTooltip(b, item);
          b.setAttribute('aria-label', title(item) + '，拖到空位或咔咔的家，按回车收起');
          node('canvas', '', b).setAttribute('aria-hidden', 'true');
          b.onpointerdown = (e) => this.begin(e, item.id);
          b.addEventListener(
            'wheel',
            (e) => {
              const box = this.placed.get(item.id);
              if (box?.mount.length !== 6 || e.ctrlKey) return;
              e.preventDefault();
              const factor = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? box.el.clientHeight : 1;
              box.el.scrollBy(e.deltaX * factor, e.deltaY * factor);
            },
            { passive: false },
          );
          b.onclick = (e) => {
            if (!e.detail) this.save(item, null);
          };
          this.buttons.set(item.id, b);
        }
        if (item.type === 'animal' && !item.incubating) {
          b.motion ||= { dir: 1, dx: 0 };
          if (!this.canWalk(slot, b.motion.dx, item.id) || this.pet.quiet) {
            b.motion.dx = 0;
            b.motion.walking = false;
          }
          b.classList.toggle('is-passing', this.passing(slot, b.motion.dx, item.id));
          center(b, { ...slot, x: slot.x + b.motion.dx });
        } else {
          if (b.motion) {
            delete b.motion;
            b.classList.remove('is-passing');
          }
          center(b, slot);
        }
        if (this.redraw || fresh)
          paint(b.firstChild, this.life, item, this.pet.quiet ? 0 : this.pet.clock, b.motion);
      }
      this.redraw = false;
      this.updateHome();
    }
    updateHome() {
      const home = this.life.sill.node;
      if (home) {
        const count = this.items.filter((item) => !item.remaining).length;
        if (count) home.dataset.count = String(count);
        else home.removeAttribute('data-count');
      }
      if (this.drawer) this.contents();
    }
    openSlot(slot) {
      const current = slot.mount.length === 2
        ? [...this.free].find(s => sameSlot(s.mount, slot.mount))
        : resolve(this.scroll, slot.mount);
      if (current?.el === slot.el && ![...this.placed.values()].some(p => overlaps(p, current.x, current.y)))
        return current;
    }
    toggle() {
      if (this.drawer) return this.close();
      this.refresh(true);
      const panel = this.drawer = node('section', 'pet-storage', this.pet.app);
      panel.setAttribute('aria-label', '咔咔的家');
      const head = node('header', '', panel);
      node('strong', '', head).textContent = '咔咔的家';
      node('span', '', head);
      const close = node('button', '', head);
      close.type = 'button';
      close.textContent = '×';
      close.setAttribute('aria-label', '关闭咔咔的家');
      close.onclick = () => {
        this.close();
        this.life.sill.node.focus({ preventScroll: true });
      };
      const tabs = node('nav', 'pet-home-tabs', panel);
      tabs.setAttribute('role', 'tablist');
      tabs.setAttribute('aria-label', '咔咔的家');
      const views = ['works', 'achievements'];
      const select = key => {
        clearInterval(this.activityTimer);
        this.stopPreview();
        panel.dataset.tab = key;
        for (const tab of tabs.children) {
          const active = tab.dataset.view === key;
          tab.setAttribute('aria-selected', String(active));
          tab.tabIndex = active ? 0 : -1;
          panel.querySelector('#pet-' + tab.dataset.view).hidden = !active;
        }
        this.contents();
        if (key === 'achievements') this.activityTimer = setInterval(() => {
          if (this.liveTime?.show !== this.pet.show) this.contents();
          else this.updateElapsed();
        }, 1000);
        if (key === 'works' && this.reloadWorks) this.loadAll();
        tabs.querySelector('[aria-selected=true]').focus({ preventScroll: true });
      };
      for (const key of views) {
        const tab = node('button', '', tabs);
        tab.type = 'button';
        tab.dataset.view = key;
        tab.id = 'pet-tab-' + key;
        tab.textContent = key === 'works' ? '作品' : '每日活动';
        tab.setAttribute('role', 'tab');
        tab.setAttribute('aria-controls', 'pet-' + key);
        tab.onclick = () => select(key);
        tab.onkeydown = e => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
          e.preventDefault();
          e.stopPropagation();
          select(e.key === 'Home' ? views[0] : e.key === 'End' ? views[1] : views[1 - views.indexOf(key)]);
        };
        const view = node('section', 'pet-home-view', panel);
        view.id = 'pet-' + key;
        view.setAttribute('role', 'tabpanel');
        view.setAttribute('aria-labelledby', tab.id);
        if (key === 'achievements') view.tabIndex = 0;
      }
      this.life.sill.node.setAttribute('aria-expanded', 'true');
      select('works');
      this.loadAll();
    }
    close() {
      if (!this.drawer) return;
      this.cardObserver?.disconnect();
      this.cardObserver = null;
      clearInterval(this.activityTimer);
      this.liveTime = null;
      this.stopPreview();
      if (this.drag) this.cancel();
      this.drawer.remove();
      this.drawer = null;
      this.reloadWorks = false;
      this.history = null;
      this.all = null;
      this.life.sill.node?.setAttribute('aria-expanded', 'false');
    }
    async loadAll() {
      const panel = this.drawer;
      this.reloadWorks = false;
      const token = this.loading = {};
      try {
        const data = await this.life.request({ op: 'collection' });
        if (this.drawer !== panel || this.loading !== token || data.version < this.version) return;
        if (data.version > this.version) this.life.resume();
        this.all = data.items;
        delete panel.dataset.error;
      } catch {
        if (this.drawer !== panel || this.loading !== token) return;
        this.all ||= [];
        this.drawer.dataset.error = 'true';
      }
      if (!this.drag) this.contents();
    }
    updateElapsed() {
      const live = this.liveTime;
      if (!live || !live.el.isConnected) return;
      const text = live.prefix + elapsed(live.ms + performance.now() - live.at);
      if (live.el.textContent !== text) live.el.textContent = text;
    }
    async achievements(view, today) {
      if (this.history?.pending) return;
      const revision = this.activityRevision;
      if (!this.history || (this.history.failedAt ?? this.history.revision) < revision ||
          (!this.history.error && this.history.today !== today)) {
        const previous = this.history;
        this.history = { pending: true };
        if (!view.childNodes.length) node('p', '', view).textContent = '正在整理每日活动…';
        try {
          const data = await this.life.request({ op: 'achievements', after: previous?.revision });
          if (!this.drawer?.contains(view)) return;
          const days = previous?.days || new Map();
          for (const row of data.rows) {
            if (!days.has(row.date)) days.set(row.date, new Map());
            days.get(row.date).set(row.activity, row);
          }
          this.history = { days, today, current: data.current, at: performance.now(), revision: data.revision };
        } catch {
          if (!this.drawer?.contains(view)) return;
          this.history = { ...previous, failedAt: revision, error: true };
        }
      }
      const { current, error } = this.history;
      const show = this.pet.show;
      const cue = show?.directive;
      const creating = this.life.atelier?.busy;
      const action = creating ? 'AI 创作' : cue?.activity;
      const key = [this.history.revision, today, error, current?.activity, action, cue?.id, cue?.index].join('/');
      if (view.dataset.key === key) return this.updateElapsed();
      view.dataset.key = key;
      this.liveTime = null;
      const days = new Map(this.history.days);
      const at = performance.now();
      const include = (date, activity, ms, live) => {
        const entries = new Map(days.get(date));
        const prior = entries.get(activity);
        entries.set(activity, {
          activity, live, count: (prior?.count || 0) + 1,
          durationMs: (prior?.durationMs || 0) + Math.max(0, ms), untimed: prior?.untimed || 0,
        });
        days.set(date, entries);
      };
      if (current) {
        // While a job is on screen, pause the underlying routine. Only a
        // successful receipt turns this provisional activity into history.
        const busy = creating ? this.life.atelier.elapsed * 1000 : action ? (this.pet.clock - show.start) * 1000 : 0;
        if (current.activity !== action)
          include(current.date, current.activity, current.durationMs + at - this.history.at - busy, !action);
        if (action) include(current.date, action, busy, true);
      }
      const scroll = view.scrollTop;
      view.replaceChildren();
      if (error) {
        const note = node('p', '', view);
        note.textContent = '暂时无法更新每日活动。';
        const retry = node('button', '', note);
        retry.textContent = '重试';
        retry.type = 'button';
        retry.onclick = () => {
          this.history = null;
          this.contents();
        };
      }
      if (!error && !days.has(today)) {
        node('p', 'pet-day-empty', view).textContent = '今天还没有活动记录。';
      }
      for (const date of [...days.keys()].sort().reverse()) {
        const entries = [...days.get(date).values()].sort((a, b) => Number(!!b.live) - Number(!!a.live) ||
          b.count - a.count || b.durationMs - a.durationMs);
        const total = entries.reduce((sum, item) => sum + item.count, 0);
        dayHeading(view, date, today, total + ' 次');
        const list = node('ul', 'pet-day-list', view);
        for (const { activity, count, durationMs, untimed, live } of entries) {
          const row = node('li', '', list);
          node('span', '', row).textContent = activity;
          node('strong', '', row).textContent = count ? count + ' 次' : '未完成';
          const time = node('small', '', row);
          const prefix = untimed ? '已计时 ' : '总时长 ';
          if (untimed) time.title = '有 ' + untimed + ' 次旧记录未计时';
          if (live) {
            row.dataset.active = 'true';
            this.liveTime = { el: time, prefix: '进行中 · ' + (untimed ? '已计时 ' : ''), ms: durationMs, at, show };
            this.updateElapsed();
          } else {
            time.textContent = durationMs == null || (untimed && untimed === count && !durationMs)
              ? '未计时' : durationMs === 0 ? '仅计次数' : prefix + elapsed(durationMs);
          }
        }
      }
      view.scrollTop = scroll;
    }
    contents() {
      const panel = this.drawer;
      const r = this.life.sill.node.getBoundingClientRect();
      const width = panel.offsetWidth;
      panel.style.left = max(8, min(window.innerWidth - width - 8, (r.left + r.right - width) / 2)) + 'px';
      panel.style.top = r.bottom + 6 + 'px';
      panel.style.maxHeight = 'min(600px, calc(100dvh - ' + (r.bottom + 14) + 'px))';
      const today = this.life.state?.weather?.clock?.date || this.life.state?.daily?.date;
      const stamina = Math.round(this.life.state?.stamina ?? 90);
      const energy = panel.querySelector('header span');
      const value = '体力 ' + stamina + ' / 100';
      if (energy.textContent !== value) energy.textContent = value;
      const season = this.life.state?.christmas;
      let banner = panel.querySelector('.pet-advent');
      if (!season) banner?.remove();
      else {
        if (!banner) {
          banner = node('aside', 'pet-advent', panel);
          panel.querySelector('.pet-home-tabs').before(banner);
          const art = node('canvas', '', banner);
          banner.append(this.life.sill.cottage());
          art.width = art.height = 72;
          art.setAttribute('aria-hidden', 'true');
          node('strong', '', banner);
          node('span', '', banner);
          node('small', '', banner);
        }
        const { day, count, job } = season;
        const title = day === 25 ? '圣诞快乐' : day === 24 ? '平安夜' : '圣诞工坊';
        banner.querySelector('canvas').hidden = !job;
        banner.querySelector('svg').toggleAttribute('hidden', !!job);
        banner.querySelector('strong').textContent = title;
        const plan = this.life.state.plan;
        banner.querySelector('span').textContent = job && plan
          ? job.activity + ' · ' + plan.label + ' (' + plan.stage + '/' + plan.total + ')'
          : job ? job.activity + ' · ' + job.step + ' (' + job.half + '/2)'
          : day < 25 ? '距离圣诞节还有 ' + (25 - day) + ' 天' : '窗台上的灯，今晚为你亮着';
        const trim = season.decorations;
        banner.querySelector('small').textContent = trim && this.life.pet.effectValues.showDecorations
          ? '工作台装扮 ' + trim.done + '/' + trim.total
          : count ? '今日完成 ' + count + ' 项' : '12 月 ' + day + ' 日';
      }
      if (panel.dataset.tab === 'achievements') {
        this.achievements(panel.querySelector('#pet-achievements'), today);
        return;
      }
      const works = panel.querySelector('#pet-works');
      const available = new Map(this.all?.map((item) => [item.id, item]));
      for (const item of this.items) available.set(item.id, item);
      const stored = [...available.values()].sort(
        (a, b) => Number(!!a.remaining) - Number(!!b.remaining) || b.at - a.at,
      );
      const weather = air(this.life);
      const stock = this.life.state?.stock || [];
      const pack = this.life.state?.pack;
      const parts = [...(this.life.shop?.parts || [])];
      if (this.life.state?.icons) parts.push('图标印章 × ' + this.life.state.icons);
      if (this.life.state?.digits) parts.push('数字拓印 × ' + this.life.state.digits);
      const atelier = this.life.atelier;
      let grid = works.querySelector('div');
      const gallery = JSON.stringify([this.version, !!this.all, today,
        ...stored.map(item => [item.id, item.createdDay, state(item, weather, this.pet.clock)])]);
      const key = JSON.stringify([
        panel.dataset.error,
        pack, parts,
        atelier?.enabled && [atelier.detail, atelier.step, atelier.elapsed, atelier.used],
        stock.map(({kind, count, remaining}) => [kind, count, Math.ceil(remaining / 60000)]),
        !!this.free.size,
      ]);
      if (panel.dataset.key === key && grid?.dataset.key === gallery) return;
      panel.dataset.key = key;
      const info = works.querySelector('.pet-inventory') || node('section', 'pet-inventory', works);
      info.replaceChildren();
      if (pack) {
        const carried = node('section', 'pet-stock', info);
        node('strong', '', carried).textContent = '随身背包 ' + pack.used + ' / ' + pack.capacity;
        if (!pack.used) node('small', '', carried).textContent = '空背包';
        for (const item of pack.items) node('span', '', carried).textContent = item.name + ' × ' + item.count;
      }
      const supplies = node('section', 'pet-stock', info);
      node('strong', '', supplies).textContent = '储物间';
      if (!stock.length) node('small', '', supplies).textContent = '还没带回物资';
      for (const lot of stock) {
        const row = node('span', '', supplies);
        row.textContent = lot.name + ' × ' + lot.count;
        const t = Math.ceil(lot.remaining / 60000);
        row.title = '最早一批还可用 ' + (t >= 60 ? Math.floor(t / 60) + ' 小时 ' : '') + (t % 60) + ' 分钟';
      }
      if (parts.length) {
        const bin = node('section', 'pet-stock', info);
        node('strong', '', bin).textContent = '零件与拓印';
        for (const part of parts) node('span', '', bin).textContent = part;
      }
      if (atelier?.enabled) {
        const work = node('section','pet-atelier',info);
        work.setAttribute('role','status');
        node('strong','',work).textContent = atelier.busy ? this.life.creationLabel : atelier.detail;
        node('small','',work).textContent = this.life.creationDetail;
        if (atelier.busy) {
          const meter = node('progress','',work);
          meter.max = atelier.steps;
          meter.value = atelier.step - 1;
          meter.setAttribute('aria-label',atelier.detail);
        }
        work.title = '所需物资 · ' + atelier.recipe.join('、');
      }
      const note = node('p', '', info);
      const coarse = window.matchMedia?.('(pointer: coarse)').matches;
      note.textContent = panel.dataset.error
        ? '暂时只能查看当前任务的作品。'
        : !stored.length
          ? this.all
            ? '动物在 48 小时后回家，其他作品在 24 小时后回家。'
            : '正在整理作品…'
          : this.free.size
            ? '作品 ' + stored.length + (coarse ? ' · 轻点摆放，长按拖动' : ' · 点击或拖到空白处摆放')
            : '作品 ' + stored.length + (coarse ? ' · 长按拖到工作台空白处摆放' : ' · 拖到工作台空白处摆放');
      if (this.pet.piecesHidden) note.textContent = '作品已隐藏，可在「显示设置」中勾选「显示咔咔的作品」';
      if (stored.length && !coarse && !this.pet.reduced.matches && !this.pet.paused)
        note.textContent += ' · 悬停预览生命周期';
      if (!grid) {
        grid = node('div', '', works);
        // Keep native momentum scrolling until a long press takes ownership of the touch.
        grid.addEventListener('touchmove', (e) => {
          if (this.drag?.held && e.touches.length === 1 && e.cancelable) e.preventDefault();
        }, { passive: false });
      }
      // Stock and job updates must not detach the playing canvas or reset the scroll position.
      if (grid.dataset.key === gallery) return;
      grid.dataset.key = gallery;
      const cards = new Map([...grid.children].map(b => [b.dataset.id || b.dataset.date, b]));
      let index = 0;
      for (const [date, day] of byDay(stored)) {
        const heading = dayHeading(grid, date, today, day.count + ' 件', cards.get(date));
        cards.delete(date);
        if (grid.children[index] !== heading) grid.insertBefore(heading, grid.children[index]);
        index++;
        for (const group of day.groups.values()) {
          this.card(grid, index++, group, cards);
        }
      }
      for (const b of cards.values()) {
        if (this.reel?.button === b) this.stopPreview();
        this.cardObserver?.unobserve(b);
        window.KakaCanvas?.reset(b.firstChild);
        b.remove();
      }
    }
    pieceTooltip(button, source, group) {
      const ai = source.kind === 'creation' || source.art?.key;
      const label = title(source) + (ai ? ' · AI 创作' : '');
      if (button.dataset.tooltip !== label) button.dataset.tooltip = label;
      // The gallery animates a simulated lifecycle. Always describe the real piece.
      const current = () => this.items.find(p => p.id === source.id) || source;
      button.tooltipDetail = () => {
        if (group?.count > 1)
          return '摆放中 ' + (group.count - group.stored) + ' 件 · 已收纳 ' + group.stored + ' 件';
        return condition(current(), this.life, this.buttons.get(source.id)?.motion);
      };
      button.tooltipNote = () => {
        const item = current();
        const time = item.remaining && !(group?.count > 1) && remainingTime(item.remaining) + '后收纳';
        return [time, description(item)].filter(Boolean).join('\n');
      };
    }
    card(grid, index, group, cards) {
      const { item, count, stored } = group;
      const b = cards.get(item.id) || node('button', '', grid);
      cards.delete(item.id);
      if (grid.children[index] !== b) grid.insertBefore(b, grid.children[index]);
      if (!b.firstChild) {
        b.type = 'button';
        b.dataset.id = item.id;
        node('canvas', '', b);
        node('span', '', b).textContent = title(item);
        node('small', '', b);
        const purpose = benefit(item);
        if (purpose) node('em', 'pet-piece-benefit', b).textContent = purpose;
        if (item.kind === 'creation' || item.art?.key) {
          const badge = node('strong', 'pet-creation-badge', b);
          badge.textContent = 'AI';
          badge.setAttribute('aria-hidden', 'true');
          b.setAttribute('aria-description', 'AI 创作');
        }
      }
      b.dataset.stored = String(!item.remaining);
      this.pieceTooltip(b, item, group);
      let badge = b.querySelector('.pet-piece-count');
      if (count > 1) {
        badge ||= node('strong', 'pet-piece-count', b);
        badge.textContent = '×' + count;
        badge.dataset.storedCount = stored < count ? String(stored) : '';
        badge.setAttribute('aria-label', '共 ' + count + ' 件，已收纳 ' + stored + ' 件');
      } else badge?.remove();
      if (this.reel?.button === b) this.reel.item = item;
      else this.thumbnail(b, item, true);
      b.onpointerenter = e => {
        if (e.pointerType === 'mouse' || e.pointerType === 'pen') this.startPreview(b, item);
      };
      b.onpointerleave = b.onpointercancel = () => {
        if (this.reel?.button === b) this.stopPreview();
      };
      b.onpointerdown = (e) => this.begin(e, item.id, true);
      b.onclick = () => {
        if (this.pet.piecesHidden) return;
        this.refresh(true);
        const slot = availableSpot(this.free, this.placed, footprint(item), item) || this.placed.get(item.id);
        if (slot) this.save(item, slot.mount, true);
      };
    }
    thumbnail(b, item, defer = false) {
      // Don't fetch a year's worth of JS or start workers for offscreen cards.
      if (defer && item.art?.version === 3 && window.IntersectionObserver) {
        this.cardObserver ||= new IntersectionObserver(entries => {
          for (const { target, isIntersecting } of entries) {
            if (!isIntersecting || !target.isConnected) continue;
            this.cardObserver?.unobserve(target);
            if (this.reel?.button !== target) target.drawThumbnail?.();
          }
        }, { rootMargin: '120px' });
        b.drawThumbnail = () => paint(b.firstChild, this.life, item, 0, null, true);
        this.cardObserver.observe(b);
      } else paint(b.firstChild, this.life, item, 0, null, true);
      const stored = Number(b.querySelector('.pet-piece-count')?.dataset.storedCount);
      b.querySelector('small').textContent = stored ? '已收纳 ' + stored + ' 件' : state(item, air(this.life), this.pet.clock);
    }
    startPreview(button, item) {
      if (this.drag || this.pet.reduced.matches || this.pet.paused || this.reel?.button === button) return;
      this.stopPreview();
      if (item.art?.version === 3) window.KakaCanvas.remember(button.firstChild);
      button.dataset.preview = 'true';
      this.reel = { button, item, label: button.querySelector('small'), start: this.pet.clock, painted: -Infinity };
      this.pet.invalidate();
      this.playPreview(this.pet.clock);
    }
    playPreview(t) {
      const reel = this.reel;
      if (this.pet.reduced.matches || this.pet.paused) return this.stopPreview();
      if (t - reel.painted < 1 / 30) return;
      reel.painted = t;
      const frame = preview(reel.button.firstChild, this.life, reel.item, t - reel.start);
      if (reel.label.textContent !== frame.label) reel.label.textContent = frame.label;
      reel.button.style.setProperty('--played', frame.fraction);
    }
    stopPreview() {
      if (!this.reel) return;
      const { button, item } = this.reel;
      this.reel = null;
      delete button.dataset.preview;
      button.style.removeProperty('--played');
      this.thumbnail(button, item);
    }
    async grow(kind, ref) {
      const city = this.life.city;
      if (this.life.visitor || this.pet.hidden || this.pet.piecesHidden) return;
      this.refresh();
      const near = ref?.read?.();
      const target =
        Number.isFinite(near?.root) && Number.isFinite(near?.base)
          ? this.dropAt(round(near.root), round(near.base - 18))
          : null;
      try {
        const durationMs = this.pet.show && Math.round(Math.max(0, this.pet.clock - this.pet.show.start) * 1000);
        const data = await this.life.request({ op: 'nature', kind, target: target?.mount, durationMs: durationMs || 0 });
        if (!this.pet.abort.signal.aborted && city === this.life.city) this.life.receive(data);
      } catch {
        if (!this.pet.abort.signal.aborted) this.life.resume();
      }
    }
    async save(source, target, restart = false) {
      if (this.pending || this.city !== this.life.city) return;
      const { id } = source;
      const move = this.pending = { id, source, target, version: this.version };
      const city = this.city;
      try {
        const button = this.buttons.get(id);
        if (button?.motion) button.motion.dx = 0;
        this.refresh();
        const slot = target && target.length > 2 && resolve(this.scroll, target);
        const point = slot ? [round(slot.x * precision / window.innerWidth), round(slot.y * precision / window.innerHeight)] : undefined;
        const data = await this.life.request({ op: 'arrange', id, target, point, restart, version: this.version });
        if (this.pending !== move || this.pet.abort.signal.aborted || this.life.city !== city || data.local?.id !== city) return;
        this.life.receive(data);
        this.life.terrain.invalidate();
        this.close();
      } catch (err) {
        if (this.pending === move && !this.pet.abort.signal.aborted && this.life.city === city) {
          this.pet.notices.set(null, { title: err.message, label: '', lamp: '#f5bb64' });
          this.pet.showNotices();
          this.life.resume();
        }
      } finally {
        if (this.pending === move) {
          this.pending = null;
          if (this.version === move.version) this.refresh();
        }
      }
    }
    clearSpace(row) {
      if (this.pet.piecesHidden) return;
      const port = this.scroll?.find((p) => !p.fixed && p.el.contains(row.el));
      if (!port) return;
      const x = round(row.b - 15),
        y = round(row.y - 20);
      if ([...this.placed.values()].some((slot) => overlaps(slot, x, y))) return;
      return scrollSpot(port, x, y);
    }
    visibleTarget(item, slot, b) {
      return b?.isConnected && !b.hidden && slot.el.isConnected && window.KakaPiece.opacity(item) === 1 &&
        (!document.elementFromPoint || document.elementFromPoint(slot.x, slot.y) === b);
    }
    pasture(mounts) {
      if (!this.city || this.pet.piecesHidden || this.drawer || this.drag || this.pending || this.version == null) return;
      const weather = air(this.life);
      const visible = [];
      for (const item of this.items) {
        const slot = this.placed.get(item.id);
        if (!slot) continue;
        if (item.type === 'animal') {
          const motion = this.buttons.get(item.id)?.motion;
          const phase = state(item, weather, this.pet.clock);
          if (!motion || this.passing(slot, motion.dx, item.id) ||
              phase === '熟睡' || (phase === '打盹' && !weather.shelter)) continue;
        } else if (item.type !== 'plant' && item.kind !== 'factory') continue;
        else if ((!item.ready || timber(item)) && !this.visibleTarget(item, slot, this.buttons.get(item.id))) continue;
        visible.push(item.id);
      }
      // Leave a space for a visitor when the first crop ripens.
      const reserve = this.items.some((i) => i.type === 'animal' && this.placed.has(i.id)) ? 0 : 1;
      const gap = this.free.size > reserve ? availableSpot(this.free, this.placed, size)?.mount :
        mounts.find(([, mount, used]) => !used && mount.length === 6)?.[1];
      const field = availableSpot(this.free, this.placed, fieldWidth)?.mount ?? null;
      const home = this.life.sill.node?.getBoundingClientRect();
      return { shifts: true, visible: visible.slice(0, 64), revision: this.version, gap, field,
        home: !!home?.width, indoors: weather.shelter };
    }
    farmTarget(job, id) {
      const logging = job.kind === 'wood' && (job.op === 'shift' || job.op === 'harvest');
      if (logging && (!job.plant || id !== job.plant)) return;
      const trail = id === 'trail' && this.life.terrain.find(job.trail);
      if (job.prospect && (!trail || trail.type !== job.prospect.type || this.life.imprints.marked(trail) ||
          (trail.type === 'text' ? !trail.word : !window.AgentBotPetStage.prototype.canBorrow(trail.el)))) return;
      const row = trail?.row;
      const foothold = row?.ref((row.a + row.b) / 2);
      const read = () => {
        if (this.drag || this.drawer || this.pending || this.version !== job.revision ||
            this.life.city !== job.city || (job.op !== 'unload' && (job.op !== 'feed' || job.plant) &&
            ['rain', 'snow'].includes(this.pet.world.visibleSky))) return null;
        if (id === 'door') {
          const svg = this.life.sill.scene?.querySelector('svg');
          const box = svg?.getBoundingClientRect();
          if (!box?.width || !box.height || !svg.isConnected) return null;
          const scale = min(box.width / 110, box.height / 42);
          return { x: box.left + box.width/2 - 26*scale, y: box.top + box.height/2 + 8*scale };
        }
        if (id === 'home') {
          const box = this.life.sill.node?.getBoundingClientRect();
          return box?.width ? { x: box.left + min(22,box.width/2), y: box.top + box.height/2 } : null;
        }
        if (id === 'trail') {
          const box = trail?.read();
          if (!box || box.top < 0 || box.top > window.innerHeight - 10) return null;
          if (job.prospect) {
            if (box.left < 0 || box.right > window.innerWidth || box.top < 38 ||
                box.bottom > window.innerHeight || this.life.imprints.marked(trail)) return null;
            return { x: box.left + box.width / 2, y: box.top - 13.5, box };
          }
          const top = foothold?.read();
          if (foothold && !top) return null;
          return { x: max(18,min(box.left + box.width/2,window.innerWidth - 18)),
            y:max(20,top ? top.y + top.size*.455 - 13.5 : box.top-13.5) };
        }
        if (id) {
          const item = this.items.find((i) => i.id === id);
          const slot = this.placed.get(id);
          const b = this.buttons.get(id);
          if (!slot || !b?.isConnected || !item || b.matches(':hover,:focus')) return null;
          if (logging) {
            if (!timber(item) || !item.ready || !this.visibleTarget(item, slot, b)) return null;
          } else if (job.op === 'water' || job.station === id) {
            if (item.kind !== (job.station === id ? 'factory' : job.kind ?? 'bloom') ||
                !this.visibleTarget(item, slot, b)) return null;
          } else if (id === job.plant ? !item.ready : !b.motion || item.full || item.wear >= 0.62) return null;
          return { x: slot.x + (b.motion?.dx || 0), y: slot.y };
        }
        const width = footprint(job);
        if (job.gap.length === 2) {
          const slot = [...this.free].find(s => sameSlot(s.mount, job.gap));
          if (slot && fits(slot, this.placed, width)) return { ...slot, width };
          return;
        }
        const slot = resolve(this.scroll, job.gap, width);
        if (slot && ![...this.placed.values()].some((p) => overlaps(p, slot.x, slot.y, width))) return slot;
      };
      const target = read();
      if (!target) return;
      const room = (x) => [...this.free].some((p) => abs(p.x - x) < 16 && abs(p.y - target.y) < 4);
      const occupied = x => [...this.placed.values()].some(p => abs(p.x-x) < 29 && abs(p.y-target.y) < 28);
      const right = target.x + 32, left = target.x - 32;
      const dir = target.x < 57 || (id !== 'home' && id !== 'door' && right < window.innerWidth - 17 &&
        ((!occupied(right) && occupied(left)) || (!room(target.x - 38) && room(target.x + 38)))) ? -1 : 1;
      return {
        kind: 'shelf', dir, target: read,
        ...(job.prospect ? { rock: trail, el: trail.el } : {}),
        read: () => {
          const spot = read();
          return spot && { x: max(17,min(spot.x - dir * (id === 'door' ? 39 : 32),window.innerWidth-17)),
            y: max(18, spot.y - (id === 'door' ? 7 : 2)), size: 34 };
        },
      };
    }
    dropAt(x, y, id, available = ports(this.pet.app)) {
      const port = portAt(available, x, y);
      if (!port) return;
      const width = footprint(this.items.find(i => i.id === id) || this.all?.find(i => i.id === id));
      const spot = port.fixed ? surfaceSpot(port, x, y, undefined, width) : scrollSpot(port, x, y, undefined, width);
      if (!spot) return;
      for (const [key, box] of this.placed)
        if (key !== id && overlaps(box, spot.x, spot.y, width)) return;
      return spot;
    }
    begin(e, id, fromStorage = false) {
      if (this.pet.piecesHidden || e.button !== 0 || this.drag || this.pending || e.isPrimary === false) return;
      this.stopPreview();
      const touch = fromStorage && e.pointerType === 'touch';
      if (!touch) this.refresh();
      const original = fromStorage ? e.currentTarget : this.buttons.get(id);
      if (!original || !original.isConnected) return;
      if (!fromStorage) this.close();
      if (!touch) e.preventDefault();
      e.stopPropagation();
      const events = new AbortController(),
        pid = e.pointerId;
      const item = this.items.find(i => i.id === id) || this.all?.find(i => i.id === id);
      const drag = (this.drag = { original, pid, events });
      if (touch) {
        drag.hold = setTimeout(() => { drag.held = true; }, holdToDragMs);
      }
      const home = this.life.sill.node;
      original.setPointerCapture?.(pid);
      const on = (type, fn) =>
        original.addEventListener(
          type,
          (p) => {
            if (p.pointerId === pid && drag === this.drag) fn(p);
          },
          { signal: events.signal },
        );
      const move = (p) => {
        const x = p.clientX,
          y = p.clientY;
        if (!drag.active) {
          if (Math.hypot(x - e.clientX, y - e.clientY) < (touch ? 8 : 4)) return;
          if (touch && !drag.held) {
            this.cancel();
            return;
          }
          drag.active = true;
          drag.b = original;
          if (fromStorage) {
            drag.b = node('span', 'pet-piece', document.body);
            const canvas = node('canvas', '', drag.b);
            if (footprint(item) > size) paint(canvas, this.life, { ...item, remaining: 3600000 }, 0);
            else {
              const source = original.querySelector('canvas');
              canvas.width = source.width;
              canvas.height = source.height;
              canvas.getContext('2d').drawImage(source, 0, 0);
            }
            this.drawer.style.opacity = '0';
            this.drawer.style.pointerEvents = 'none';
            drag.click = original.onclick;
            original.onclick = null;
          }
          home?.classList.add('is-receiving');
          drag.b.classList.add('is-carrying');
        }
        const box = home?.getBoundingClientRect();
        drag.home = box?.width > 0 && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
        home?.classList.toggle('is-drop', !!drag.home);
        // Hit-test the live DOM on every move, remeasure the panes on release.
        drag.target = drag.home ? null : this.dropAt(round(x), round(y), id, p.type === 'pointerup' ? undefined : this.scroll);
        center(drag.b, drag.target || { x, y, height: size, width: footprint(item) });
        drag.b.classList.toggle('is-blocked', !drag.home && !drag.target);
      };
      on('pointermove', move);
      on('pointerup', (p) => {
        move(p);
        if (this.drag !== drag) return;
        const { home: store, target } = drag;
        this.cancel(true);
        if (store && !fromStorage) this.save(item, null);
        else if (target) this.save(item, target.mount, fromStorage);
        else this.refresh();
      });
      on('pointercancel', () => {
        this.cancel();
        this.refresh();
      });
      on('lostpointercapture', () => {
        this.cancel();
        this.refresh();
      });
    }
    cancel(released = false) {
      const d = this.drag;
      if (!d) return;
      this.drag = null;
      clearTimeout(d.hold);
      d.events.abort();
      if (d.original.hasPointerCapture?.(d.pid)) d.original.releasePointerCapture(d.pid);
      if (!d.active) return;
      if (d.original !== d.b) {
        d.b.remove();
        if (this.drawer) {
          if (released) this.close();
          else {
            this.drawer.style.opacity = '';
            this.drawer.style.pointerEvents = '';
            d.original.onclick = d.click;
          }
        }
      }
      d.b.classList.remove('is-carrying', 'is-blocked');
      this.life.sill.node?.classList.remove('is-receiving', 'is-drop');
      const origin = this.placed.get(d.b.dataset.piece);
      if (!released && origin) center(d.b, origin);
    }
    // An animal can pass in front of a creation, but can't settle on top of it.
    passing(slot, dx, id) {
      for (const [other, point] of this.placed) {
        if (other !== id && !this.buttons.get(other)?.motion && overlaps(point, slot.x + dx, slot.y))
          return true;
      }
      return false;
    }
    canWalk(slot, dx, id) {
      if (!dx) return true;
      const x = slot.x + dx;
      for (const [other, point] of this.placed) {
        const animal = this.buttons.get(other)?.motion;
        if (other === id || !animal) continue;
        if (overlaps(point, x, slot.y) || overlaps(point, x - animal.dx, slot.y))
          return false;
      }
      if (slot.mount.length > 2) {
        const port = this.scroll.find((p) => p.el === slot.el);
        return !!port && (!port.fixed || portAt(this.scroll, x, slot.y) === port) && blank(port, x, slot.y);
      }
      return this.slots.some((p) => p.el === slot.el && p.y === slot.y && abs(p.x - x) <= 19);
    }
    walk(item, b, weather, t, dt) {
      const m = b.motion,
        slot = this.placed.get(item.id);
      const phase = state(item, weather, t);
      const rest = ['熟睡', '打盹', '躲雨', '歇脚'].includes(phase);
      const crossing = this.passing(slot, m.dx, item.id);
      const intent = m.intent;
      m.walking = false;
      m.hop = 0;
      if (weather.waiting === item.id && !crossing) {
        const delta = this.pet.position?.x - (slot.x + m.dx);
        m.dir = Math.sign(delta) || -(this.pet.show?.plan.destination?.dir || 1);
        return;
      }
      if (!crossing && (rest || b.matches(':hover,:focus') || this.drawer)) return;
      if (!crossing && intent?.face) m.dir = intent.face;
      const able = item.art && !rest && item.wear < 0.18 && !weather.shelter && !weather.snow && !weather.cold && !weather.hot;
      if (able && intent?.jump && t >= (m.nextHop || 0)) {
        m.jumped = t;
        m.nextHop = t + 3;
      }
      if (able) {
        const phase = m.jumped !== undefined && t < m.nextHop
          ? (t-m.jumped)/0.72
          : ((t + item.at % 11) % 8) * 1000 / (item.art.actions?.jump[4] || 720);
        if (phase < 1) m.hop = 4*phase*(1-phase);
      }
      if (!crossing) {
        if (intent?.walk === 0 || (intent?.walk === undefined && Math.sin(t * 0.92 + (item.at % 7)) < -0.71)) return;
        if (intent?.walk) m.dir = intent.walk;
      }
      if (rest) m.dir = -Math.sign(m.dx);
      const speed = rest ? 28 : (weather.shelter || weather.snow ? 6 : weather.cold ? 10 : 23) * (1 - item.wear);
      const dx = m.dx + m.dir * Math.min(speed * dt, rest ? abs(m.dx) : Infinity);
      if (abs(dx) > 133 || !this.canWalk(slot, dx, item.id)) {
        m.dir *= -1;
        return;
      }
      m.dx = dx;
      const passing = this.passing(slot, dx, item.id);
      m.walking = !rest || passing;
      b.classList.toggle('is-passing', passing);
      b.style.left = slot.x + dx + 'px';
    }
    tick(t) {
      if (this.reel) this.playPreview(t);
      if (this.drag || t - this.painted < 0.08 || this.pet.quiet || !this.buttons.size) return;
      const dt = max(0, min(0.18, t - (this.painted ?? t)));
      this.painted = t;
      const weather = air(this.life);
      for (const item of this.items) {
        const b = this.buttons.get(item.id);
        if (!b) continue;
        const show = this.pet.show, job = show?.directive?.job;
        if (b.motion && this.pending?.id !== item.id) {
          this.walk(item, b, weather, t, dt);
          const step = show?.step;
          const bite = job?.animal === item.id && step?.id === 'offerFood'
            ? (t - show.start - step.start) / step.duration : 0;
          b.motion.eating = bite > 0.34 && bite < 0.9;
        }
        const picked = job?.plant === item.id && (show.step?.cargo || show.step?.id === 'offerFood' ||
          (show.step?.id === 'pickFood' && t - show.start - show.step.start > 0.55));
        if (job?.plant === item.id && job.kind === 'wood' && show.step?.id === 'packGoods') {
          const u = (t - show.start - show.step.start) / show.step.duration;
          paint(b.firstChild, this.life, item, t, { fall: min(1, max(0, u * 2)) });
        } else if (item.art || b.motion || item.incubating || item.type === 'plant' || ['mill', 'pump', 'factory', 'swing', 'lantern'].includes(item.kind))
          paint(b.firstChild, this.life, picked ? { ...item, progress: 0, regrowing: true } : item, t, b.motion);
      }
    }
  }
  window.KakaShelf = Shelf;
  window.KakaShelf.layout = layout;
  window.KakaShelf.vacancies = vacancies;
})();
