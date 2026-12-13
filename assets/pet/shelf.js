(() => {
  const { min, max, round, abs } = Math;
  // Only automatic placement needs a shortlist of gaps on the toolbars.
  const rails = {
    top: '.workspace-header',
    chat: '.session-chat-header',
    tasks: '.session-task-header',
    composer: '.session-composer-actions',
    files: '.file-toolbar',
    terminal: '.workspace-terminal-header',
  };
  const { title, paint, air, state } = window.KakaPiece;
  const size = 36;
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
  const visible = (el) => el?.clientWidth && el.clientHeight && !el.closest('[hidden],[inert]') &&
    el.checkVisibility?.({ visibilityProperty: true }) !== false;
  const visibleSurface = (app, selector) => Array.from(app.querySelectorAll(selector)).find(visible);
  const hash = (s) => {
    let n = 2166136261;
    for (const c of s) n = Math.imul(n ^ c.charCodeAt(0), 16777619);
    return n & 2147483647;
  };
  const overlays = '.workspace-pet,.pet-piece,.pet-effects,.pet-storage';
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
  function ports(app) {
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
    return result;
  }
  // The deepest matching pane owns the point, including when it scrolls offscreen.
  function portAt(ports, x, y) {
    const hit = underneath(x, y);
    return hit && ports.find((port) => port.el.contains(hit));
  }
  const overlaps = (a, x, y) => abs(a.x - x) < size + 1 && abs(a.y - y) < size + 1;
  // A full-width paragraph or line box often contains a large blank right margin.
  // Inspect only runs touched by the proposed footprint, never the entire document.
  function blank(port, x, y) {
    const { box, el } = port;
    const pad = 18;
    const half = min(17, box.height / 2 - 1);
    if (
      x - pad < max(0, box.left) ||
      y - half < max(0, box.top) ||
      x + pad > min(window.innerWidth, box.right) ||
      y + half > min(window.innerHeight, box.bottom)
    )
      return false;
    const seen = new Set();
    for (const dy of [0, 1 - half, half - 1])
      for (const dx of [0, 1 - pad, pad - 1]) {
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
  function surfaceSpot(port, x, y, mount) {
    const { box, el, name } = port;
    const height = min(34, box.height - 2);
    // Let the cursor reach the edges of a short toolbar without clipping the art.
    if (box.height < 2 * size)
      y = max(box.top + height / 2, min(box.bottom - height / 2, y));
    if (!blank(port, x, y)) return;
    mount ??= [
      name,
      round(((x - box.left) * precision) / box.width),
      round(((y - box.top) * precision) / box.height),
    ];
    return { el, x, y, height, mount };
  }
  function scrollSpot(port, x, y, mount) {
    if (!blank(port, x, y)) return;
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
    return { el: port.el, x, y, mount, height: size };
  }
  function resolve(ports, mount) {
    const [name, x, y, scope, turn, offset] = mount;
    const port = ports.find((p) => p.name === name && p.scope === scope);
    if (!port) return;
    if (port.fixed) {
      const { box } = port;
      const left = round(box.left + (x * box.width) / precision);
      const top = round(box.top + (y * box.height) / precision);
      if (portAt(ports, left, top) !== port) return;
      return surfaceSpot(port, left, top, mount);
    }
    let top = port.top + y;
    if (turn) {
      const row = Array.from(port.el.querySelectorAll('[data-turn]')).find(
        (el) => hash(el.dataset.turn) === turn,
      );
      if (!row) return;
      top = row.getBoundingClientRect().top + offset;
    }
    return scrollSpot(port, round(port.left + x), round(top), mount);
  }

  const sameSlot = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  function vacancies(app) {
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
          const mount = [name, round((1000 * (x - r.left)) / r.width)];
          slots.push({ el, x, y, height, mount });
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
  // Bind the nearest vacancy once per new document. Scrolling must keep that binding.
  function nearby(item, ports, placed, cache) {
    const [name, x, y] = item.mount;
    const port = ports.find((p) => p.name === name);
    const key = [item.id, item.at, item.mount, port?.scope].join(':');
    const saved = cache.get(key);
    if (saved) return resolve(ports, saved);
    const [u, v] = item.point || [];
    const px = u == null ? (port?.left ?? 0) + x : round(u * window.innerWidth / precision);
    const py = v == null ? (port?.top ?? 0) + y : round(v * window.innerHeight / precision);
    const { box } = port || {};
    if (!box) return;
    const cx = max(box.left + 18, min(px, box.right - 18));
    const cy = max(box.top + 18, min(py, box.bottom - 18));
    for (const [dx, dy] of offsets) {
      const tx = round(cx + dx), ty = round(cy + dy);
      if ([...placed.values()].some((p) => overlaps(p, tx, ty))) continue;
      if (portAt(ports, tx, ty) !== port) continue;
      const point = port.fixed ? surfaceSpot(port, tx, ty) : scrollSpot(port, tx, ty);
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
          Number(b.moved) - Number(a.moved) ||
          Number(pair.has(b)) - Number(pair.has(a)) ||
          Number(!!b.mount) - Number(!!a.mount) ||
          Number(a.type === 'animal') - Number(b.type === 'animal') ||
          Number(previous.has(b.id)) - Number(previous.has(a.id)) ||
          b.at - a.at,
      );
    for (const item of live) {
      let spot;
      if (item.mount?.length > 2 || anchored.has(item.id)) {
        const changed = item.nearby || (['code','navigation'].includes(item.mount?.[0]) &&
          !ports.some((p) => p.name === item.mount[0] && p.scope === item.mount[3]));
        const point = changed ? nearby(item, ports, placed, cache) :
          item.mount ? resolve(ports, item.mount) : anchored.get(item.id);
        if (point && ![...placed.values()].some((a) => overlaps(a, point.x, point.y))) {
          placed.set(item.id, point);
          for (const slot of free) if (overlaps(slot, point.x, point.y)) free.delete(slot);
          continue;
        }
        continue;
      }
      const assigned = item.mount || cache.get('rail:' + item.id);
      if (assigned) {
        const [name, u] = assigned;
        for (const slot of free) {
          if (slot.mount[0] !== name) continue;
          if (!spot || abs(slot.mount[1] - u) < abs(spot.mount[1] - u)) spot = slot;
        }
        if (!spot) continue;
      }
      if (!spot && !item.moved) {
        const cached = previous.get(item.id);
        if (cached) spot = slots.find((p) => free.has(p) && sameSlot(p.mount, cached.mount));
        if (!spot && item.type === 'animal') {
          // Prefer the middle of an uninterrupted path after stationary pieces have settled.
          let best = -1;
          for (const p of free) {
            const left = slots.some((q) => q.el === p.el && q.x === p.x - 38 && free.has(q));
            const right = slots.some((q) => q.el === p.el && q.x === p.x + 38 && free.has(q));
            const score = Number(left) + Number(right);
            if (score > best) {
              best = score;
              spot = p;
            }
            if (best === 2) break;
          }
        }
        if (!spot && item.kind === 'build') spot = slots.find((p) => free.has(p) && p.mount[0] !== 'top');
        spot ||= free.values().next().value;
      }
      if (!spot) continue;
      if (!assigned) cache.set('rail:' + item.id, spot.mount);
      free.delete(spot);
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
  function center(el, slot) {
    el.style.left = slot.x + 'px';
    el.style.top = slot.y + 'px';
    el.style.height = slot.height + 'px';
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
      this.free = new Set();
      const { signal } = this.pet.abort;
      const schedule = () => {
        if (this.frame || signal.aborted) return;
        this.frame = window.requestAnimationFrame(() => {
          this.frame = null;
          this.refresh();
        });
      };
      this.resize = new ResizeObserver(schedule);
      if (window.MutationObserver) {
        const visibility = ['data-pane','data-sidebar-collapsed','data-files-collapsed',
          'data-chat-collapsed','data-explorer-collapsed','data-terminal-collapsed','data-sidebar-peek'];
        const observe = new window.MutationObserver((records) => {
          if (records.some((r) => visibility.includes(r.attributeName))) return schedule();
          if (
            this.follows &&
            records.some((r) =>
              (r.target.parentElement || r.target).closest?.(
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
      window.addEventListener('blur', () => this.cancel(), { signal });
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
      this.cancel();
      this.close();
      for (const button of this.buttons.values()) button.remove();
      this.buttons.clear();
      this.placed.clear();
      this.bindings.clear();
      this.free.clear();
      this.slots = [];
      this.items = [];
      this.city = null;
      this.all = null;
      this.life.sill.node?.removeAttribute('data-count');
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
      this.items = local.exhibits || [];
      const active = new Set(this.items.filter((p) => p.remaining && !p.mount).map((p) => 'rail:' + p.id));
      for (const key of this.bindings.keys())
        if (key.startsWith('rail:') && !active.has(key)) this.bindings.delete(key);
      this.redraw = true;
      this.refresh();
      if (reload) this.loadAll();
    }
    refresh() {
      if (this.city === null || this.city !== this.life.city || this.pet.hidden) return this.clear();
      if (this.drag) return;
      const app = this.pet.app;
      const slots = vacancies(app);
      const scroll = ports(app);
      const anchored = new Map();
      for (const item of this.items) {
        const mark =
          item.remaining &&
          !item.moved &&
          !item.mount &&
          item.kind !== 'bed' &&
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
      const { placed, free } = layout(this.items, slots, scroll, anchored, this.placed, this.bindings);
      this.follows =
        anchored.size > 0 ||
        this.items.some((item) => item.remaining && item.mount?.length > 2 && item.mount[0] !== 'top');
      this.scroll = scroll;
      this.slots = [...slots, ...[...placed.values()].filter((s) => s.mount.length > 2)];
      this.placed = placed;
      this.free = free;
      // Observe the bars and their immediate controls, never every line of chat or code.
      const watch = new Set([app]);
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
          button.remove();
          this.buttons.delete(id);
        }
      for (const item of this.items) {
        const slot = placed.get(item.id);
        if (!slot) continue;
        let b = this.buttons.get(item.id);
        const fresh = !b;
        if (!b) {
          b = node('button', 'pet-piece', document.body);
          b.type = 'button';
          b.dataset.piece = item.id;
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
            if (!e.detail) this.save(item.id, null);
          };
          this.buttons.set(item.id, b);
        }
        if (item.type === 'animal') {
          b.motion ||= { dir: 1, dx: 0 };
          if (!this.canWalk(slot, b.motion.dx, item.id) || this.pet.quiet) {
            b.motion.dx = 0;
            b.motion.walking = false;
          }
          b.classList.toggle('is-passing', this.passing(slot, b.motion.dx, item.id));
          center(b, { ...slot, x: slot.x + b.motion.dx });
        } else center(b, slot);
        if (this.redraw || fresh)
          paint(b.firstChild, this.life, item, this.pet.quiet ? 0 : this.pet.clock, b.motion);
      }
      const home = this.life.sill.node;
      if (home) {
        const count = this.items.filter((item) => !item.remaining).length;
        if (count) home.dataset.count = String(count);
        else home.removeAttribute('data-count');
      }
      this.redraw = false;
      if (this.drawer) this.contents();
    }
    toggle() {
      if (this.drawer) return this.close();
      this.refresh();
      this.drawer = node('section', 'pet-storage', document.body);
      this.drawer.setAttribute('aria-label', '咔咔的家');
      this.life.sill.node.setAttribute('aria-expanded', 'true');
      this.contents();
      this.loadAll();
      this.drawer.querySelector('button')?.focus({ preventScroll: true });
    }
    close() {
      if (!this.drawer) return;
      this.drawer.remove();
      this.drawer = null;
      this.all = null;
      this.life.sill.node?.setAttribute('aria-expanded', 'false');
    }
    async loadAll() {
      const panel = this.drawer;
      try {
        const data = await this.life.request({ op: 'collection' });
        if (this.drawer !== panel || data.version < this.version) return;
        if (data.version > this.version) this.life.resume();
        this.all = data.items;
      } catch {
        if (this.drawer !== panel) return;
        this.all = [];
        this.drawer.dataset.error = 'true';
      }
      if (!this.drag) this.contents();
    }
    contents() {
      const panel = this.drawer;
      const r = this.life.sill.node.getBoundingClientRect();
      panel.style.right =
        max(6, min(window.innerWidth - panel.offsetWidth - 6, window.innerWidth - r.right)) + 'px';
      panel.style.top = r.bottom + 6 + 'px';
      const available = new Map(this.all?.map((item) => [item.id, item]));
      for (const item of this.items) available.set(item.id, item);
      const stored = [...available.values()].sort(
        (a, b) => Number(!!a.remaining) - Number(!!b.remaining) || b.at - a.at,
      );
      const weather = air(this.life);
      const stock = this.life.state?.stock || [];
      const stamina = Math.round(this.life.state?.stamina ?? 90);
      const atelier = this.life.atelier;
      const key = JSON.stringify([
        this.version,
        stamina,
        atelier?.enabled && [atelier.detail, atelier.step, atelier.elapsed, atelier.used],
        stock.map(({kind, count, remaining}) => [kind, count, Math.ceil(remaining / 60000)]),
        !!this.free.size,
        !!this.all,
        ...stored.map((item) => [item.id, state(item, weather, this.pet.clock)]),
      ]);
      if (panel.dataset.key === key) return;
      panel.dataset.key = key;
      const scroll = panel.querySelector('div')?.scrollTop || 0;
      const focus = document.activeElement?.dataset?.id;
      panel.replaceChildren();
      const head = node('header', '', panel);
      node('strong', '', head).textContent = '咔咔的家';
      node('span', '', head).textContent = '体力 ' + stamina + ' / 100';
      const close = node('button', '', head);
      close.type = 'button';
      close.textContent = '×';
      close.setAttribute('aria-label', '关闭收纳');
      close.onclick = () => {
        this.close();
        this.life.sill.node.focus({ preventScroll: true });
      };
      const supplies = node('section', 'pet-stock', panel);
      node('strong', '', supplies).textContent = '储物间';
      if (!stock.length) node('small', '', supplies).textContent = '还没带回物资';
      for (const lot of stock) {
        const row = node('span', '', supplies);
        row.textContent = lot.name + ' × ' + lot.count;
        const t = Math.ceil(lot.remaining / 60000);
        row.title = '最早一批还可用 ' + (t >= 60 ? Math.floor(t / 60) + ' 小时 ' : '') + (t % 60) + ' 分钟';
      }
      if (atelier?.enabled) {
        const work = node('section','pet-atelier',panel);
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
      const note = node('p', '', panel);
      note.textContent = panel.dataset.error
        ? '暂时只能查看当前任务的作品。'
        : !stored.length
          ? this.all
            ? '作品会在一天后回家，也可以拖回这里。'
            : '正在整理作品…'
          : this.free.size
            ? '作品 ' + stored.length + ' · 点击或拖到空白处摆放'
            : '作品 ' + stored.length + ' · 拖到工作台空白处摆放';
      const grid = node('div', '', panel);
      for (const item of stored) {
        const b = node('button', '', grid);
        b.type = 'button';
        b.dataset.id = item.id;
        b.dataset.stored = String(!item.remaining);
        paint(node('canvas', '', b), this.life, item, 0, null, true);
        node('span', '', b).textContent = title(item);
        node('small', '', b).textContent = state(item, weather, this.pet.clock);
        b.title =
          title(item) +
          ' · ' +
          (item.remaining ? '重新放置' : '从家里取出');
        b.onpointerdown = (e) => this.begin(e, item.id, true);
        b.onclick = () => {
          this.refresh();
          const slot = this.free.values().next().value || this.placed.get(item.id);
          if (slot) this.save(item.id, slot.mount, true);
        };
        if (item.id === focus) b.focus({ preventScroll: true });
      }
      grid.scrollTop = scroll;
    }
    async grow(kind, ref) {
      const city = this.life.city;
      if (this.life.visitor || this.pet.hidden) return;
      this.refresh();
      const near = ref?.read?.();
      const target =
        Number.isFinite(near?.root) && Number.isFinite(near?.base)
          ? this.dropAt(round(near.root), round(near.base - 18))
          : null;
      try {
        const data = await this.life.request({ op: 'nature', kind, target: target?.mount });
        if (!this.pet.abort.signal.aborted && city === this.life.city) this.life.receive(data);
      } catch {
        if (!this.pet.abort.signal.aborted) this.life.resume();
      }
    }
    async save(id, target, restart = false) {
      if (this.pending || this.city !== this.life.city) return;
      this.pending = true;
      const city = this.city;
      try {
        const slot = target && target.length > 2 && resolve(this.scroll, target);
        const point = slot ? [round(slot.x * precision / window.innerWidth), round(slot.y * precision / window.innerHeight)] : undefined;
        const data = await this.life.request({ op: 'arrange', id, target, point, restart, version: this.version });
        if (this.pet.abort.signal.aborted || this.life.city !== city || data.local?.id !== city) return;
        this.life.receive(data);
        this.life.terrain.invalidate();
        this.close();
      } catch (err) {
        if (!this.pet.abort.signal.aborted && this.life.city === city) {
          this.pet.notices.set(null, { title: err.message, label: '', lamp: '#f5bb64' });
          this.pet.showNotices();
          this.life.resume();
        }
      } finally {
        this.pending = false;
      }
    }
    clearSpace(row) {
      const port = this.scroll?.find((p) => !p.fixed && p.el.contains(row.el));
      if (!port) return;
      const x = round(row.b - 15),
        y = round(row.y - 20);
      if ([...this.placed.values()].some((slot) => overlaps(slot, x, y))) return;
      return scrollSpot(port, x, y);
    }
    pasture(mounts) {
      if (!this.city || this.drawer || this.drag || this.pending || this.version == null) return;
      const weather = air(this.life);
      const visible = [];
      for (const item of this.items) {
        const slot = this.placed.get(item.id);
        if (!slot) continue;
        if (item.type === 'animal') {
          const motion = this.buttons.get(item.id)?.motion;
          if (!motion || this.passing(slot, motion.dx, item.id) ||
              ['熟睡', '打盹'].includes(state(item, weather, this.pet.clock))) continue;
        } else if (!item.ready) continue;
        visible.push(item.id);
      }
      // Leave a space for a visitor when the first crop ripens.
      const reserve = this.items.some((i) => i.type === 'animal' && this.placed.has(i.id)) ? 0 : 1;
      const slots = [...this.free];
      const room = slots.find((s) => slots.some((q) => s.el === q.el && q.x === s.x - 38));
      const gap = this.free.size > reserve ? (room || slots[0]).mount :
        mounts.find(([, mount, used]) => !used && mount.length === 6)?.[1];
      const home = this.life.sill.node?.getBoundingClientRect();
      return { visible: visible.slice(0, 64), revision: this.version, gap,
        home: !!home?.width, indoors: !!(weather.rain || weather.snow) };
    }
    farmTarget(job, id) {
      const item = this.items.find((i) => i.id === id);
      const trail = id === 'trail' && this.life.terrain.find(job.trail);
      const read = () => {
        if (this.drag || this.drawer || this.pending || this.version !== job.revision ||
            this.life.city !== job.city || ((job.op !== 'feed' || job.plant) &&
            ['rain', 'snow'].includes(this.pet.world.visibleSky))) return null;
        if (id === 'home') {
          const box = this.life.sill.node?.getBoundingClientRect();
          return box?.width ? { x: box.left + min(22,box.width/2), y: box.top + box.height/2 } : null;
        }
        if (id === 'trail') {
          const box = trail?.read();
          if (!box || box.top < 0 || box.top > window.innerHeight - 10) return null;
          return { x: max(18,min(box.left + box.width/2,window.innerWidth - 18)), y:max(20,box.top-10) };
        }
        if (id) {
          const slot = this.placed.get(id);
          const b = this.buttons.get(id);
          if (!slot || !b || !item || b.matches(':hover,:focus') ||
              (id === job.plant ? !item.ready : !b.motion || item.full || item.wear >= 0.62)) return null;
          return { x: slot.x + (b.motion?.dx || 0), y: slot.y };
        }
        if (job.gap.length === 2) return [...this.free].find((slot) => sameSlot(slot.mount, job.gap));
        const slot = resolve(this.scroll, job.gap);
        if (slot && ![...this.placed.values()].some((p) => overlaps(p, slot.x, slot.y))) return slot;
      };
      const target = read();
      if (!target) return;
      const room = (x) => [...this.free].some((p) => abs(p.x - x) < 16 && abs(p.y - target.y) < 4);
      const dir = target.x < 57 || (id !== 'home' && !room(target.x - 38) && room(target.x + 38)) ? -1 : 1;
      return {
        kind: 'shelf', dir, target: read,
        read: () => {
          const spot = read();
          return spot && { x: spot.x - dir * 32, y: max(18, spot.y - 2), size: 34 };
        },
      };
    }
    dropAt(x, y, id, available = ports(this.pet.app)) {
      const port = portAt(available, x, y);
      if (!port) return;
      const spot = port.fixed ? surfaceSpot(port, x, y) : scrollSpot(port, x, y);
      if (!spot) return;
      for (const [key, box] of this.placed)
        if (key !== id && overlaps(box, spot.x, spot.y)) return;
      return spot;
    }
    begin(e, id, fromStorage = false) {
      if (e.button !== 0 || this.drag || this.pending || e.isPrimary === false) return;
      this.refresh();
      const original = fromStorage ? e.currentTarget : this.buttons.get(id);
      if (!original || !original.isConnected) return;
      const b = fromStorage ? node('span', 'pet-piece', document.body) : original;
      if (fromStorage) {
        paint(
          node('canvas', '', b),
          this.life,
          this.items.find((item) => item.id === id) || this.all.find((item) => item.id === id),
          0,
          null,
          true,
        );
        b.hidden = true;
      } else this.close();
      e.preventDefault();
      e.stopPropagation();
      const events = new AbortController(),
        pid = e.pointerId;
      const drag = (this.drag = { b, original, pid, events });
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
          if (Math.hypot(x - e.clientX, y - e.clientY) < 4) return;
          drag.active = true;
          if (fromStorage) {
            b.hidden = false;
            this.drawer.style.opacity = '0';
            this.drawer.style.pointerEvents = 'none';
            original.onclick = null;
          }
          home?.classList.add('is-receiving');
          b.classList.add('is-carrying');
        }
        const box = home?.getBoundingClientRect();
        drag.home = box?.width > 0 && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
        home?.classList.toggle('is-drop', !!drag.home);
        // Hit-test the live DOM on every move, remeasure the panes on release.
        drag.target = drag.home ? null : this.dropAt(round(x), round(y), id, this.scroll);
        center(b, drag.target || { x, y, height: size });
        b.classList.toggle('is-blocked', !drag.home && !drag.target);
      };
      on('pointermove', move);
      on('pointerup', (p) => {
        move(p);
        const { active, home: store } = drag;
        this.cancel();
        this.refresh();
        if (store && !fromStorage) this.save(id, null);
        else if (active && !store) {
          const spot = this.dropAt(round(p.clientX), round(p.clientY), id, this.scroll);
          if (spot) this.save(id, spot.mount, fromStorage);
        }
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
    cancel() {
      const d = this.drag;
      if (!d) return;
      this.drag = null;
      d.events.abort();
      if (d.original.hasPointerCapture?.(d.pid)) d.original.releasePointerCapture(d.pid);
      if (d.original !== d.b) {
        d.b.remove();
        if (d.active) this.close();
      }
      d.b.classList.remove('is-carrying', 'is-blocked');
      this.life.sill.node?.classList.remove('is-receiving', 'is-drop');
      const origin = this.placed.get(d.b.dataset.piece);
      if (origin) center(d.b, origin);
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
      const rest = ['熟睡', '打盹', '躲雨'].includes(phase);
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
      const able = item.art && !rest && item.wear < 0.18 && !weather.cold && !weather.hot;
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
      const speed = rest ? 28 : (weather.cold ? 10 : 23) * (1 - item.wear);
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
      if (this.drag || t - this.painted < 0.08 || this.pet.quiet || !this.buttons.size) return;
      const dt = max(0, min(0.18, t - (this.painted ?? t)));
      this.painted = t;
      const weather = air(this.life);
      for (const item of this.items) {
        const b = this.buttons.get(item.id);
        if (!b) continue;
        const show = this.pet.show, job = show?.directive?.job;
        if (b.motion) {
          this.walk(item, b, weather, t, dt);
          const step = show?.step;
          const bite = job?.animal === item.id && step?.id === 'offerFood'
            ? (t - show.start - step.start) / step.duration : 0;
          b.motion.eating = bite > 0.34 && bite < 0.9;
        }
        const picked = job?.plant === item.id && (show.step?.cargo || show.step?.id === 'offerFood' ||
          (show.step?.id === 'pickFood' && t - show.start - show.step.start > 0.55));
        if (item.art || b.motion || item.type === 'plant' || ['mill', 'swing', 'lantern'].includes(item.kind))
          paint(b.firstChild, this.life, picked ? { ...item, progress: 0, regrowing: true } : item, t, b.motion);
      }
    }
  }
  window.KakaShelf = Shelf;
  window.KakaShelf.layout = layout;
  window.KakaShelf.vacancies = vacancies;
})();
