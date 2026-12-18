// The visual scenery has no authority over collisions. Each interval is attached
// to a live device-independent DOM rectangle and can disappear between steps.
(() => {
  const Stage = window.AgentBotPetStage;
  const { min, max, abs, hypot, round } = Math;
  const bound = (n, l, h) => max(l, min(n, h));
  const near = (p, x) => bound(x, p.a + 4, p.b - 4);
  const distance = (p, x, y) => hypot(near(p, x) - x, p.y - y);
  function shape(el, r) {
    const control = el.closest('button,[role=button],summary,a') || el;
    const name = [
      control.getAttribute('aria-label'),
      control.dataset.tooltip,
      el.dataset.type,
      el.classList?.value,
    ]
      .join(' ')
      .slice(0, 120);
    for (const [pattern, value] of [
      [/搜索|查找|search/i, 'lens'],
      [/沙漏|hourglass/i, 'hourglass'],
      [/定时|时钟|clock/i, 'clock'],
      [/齿轮|设置|settings|gear/i, 'cog'],
      [/文件夹|目录|folder/i, 'folder'],
      [/日间|浅色|sun/i, 'sun'],
      [/夜间|深色|moon/i, 'moon'],
      [/分支|branch/i, 'branch'],
      [/新建|添加|plus/i, 'plus'],
      [/附件|clip/i, 'clip'],
      [/关闭|close/i, 'cross'],
      [/连接|wifi/i, 'wind'],
    ])
      if (pattern.test(name)) return value;
    if (
      el.querySelector('circle,ellipse') ||
      parseFloat(window.getComputedStyle(el).borderRadius) >= min(r.width, r.height) * 0.47
    )
      return 'ring';
    return r.width > r.height * 3 ? 'bar' : 'box';
  }
  function visible(el, r) {
    if (
      !el?.isConnected ||
      !r?.width ||
      r.height <= 0 ||
      r.top >= window.innerHeight ||
      r.bottom <= 0 ||
      r.left >= window.innerWidth ||
      r.right <= 0
    )
      return false;
    const hit = document.elementFromPoint(
      bound((r.left + r.right) / 2, 1, window.innerWidth - 1),
      bound((r.top + r.bottom) / 2, 1, window.innerHeight - 1),
    );
    return (
      hit && (el.contains(hit) || hit.contains(el) || hit.closest('.workspace-pet,.pet-menu,.pet-bubble,.pet-piece'))
    );
  }
  function workspaceAt(x, y) {
    const hit = document.elementFromPoint(x, y);
    const overlay = '.workspace-pet,.pet-menu,.pet-bubble,.pet-piece';
    if (!hit?.closest(overlay)) return hit;
    // The gardener can still be standing on the plot when the receipt arrives.
    return document.elementsFromPoint?.(x, y).find((el) => !el.closest(overlay));
  }
  // Reattach ledges after reflow without transmitting text or paths.
  function anchor(el, area, slot) {
    const owner = el.closest('[data-session-task],[data-turn],[data-file-path],[data-directory],[id^=L]');
    const fields = owner?.dataset;
    const line = owner?.id?.startsWith('L') ? owner.id : '';
    const file =
      area === 'preview'
        ? el.closest('workspace-files')?.querySelector('.file-tab.is-active')?.dataset.key
        : '';
    const identity = [
      area,
      el.classList[0],
      fields?.sessionTask,
      fields?.turn,
      fields?.filePath,
      fields?.directory,
      line,
      file,
      slot,
    ];
    let h = 2166136261;
    for (const ch of identity.join('|')) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
    return h & 2147483647;
  }
  function connect(rows) {
    const edges = [],
      groups = rows.map((_, i) => i);
    const pairs = [];
    for (const [i, p] of rows.entries())
      for (let j = i + 1; j < rows.length; j++) {
        const q = rows[j],
          dx = max(0, p.a - q.b, q.a - p.b) + 8,
          dy = abs(q.y - p.y);
        const method = dy < 4 && dx < 12 ? 'walk' : dx < 130 && dy < 84 ? 'hop' : 'rope';
        pairs.push({ i, j, method, cost: hypot(dx, dy) + (method === 'rope' ? 135 : 0) });
      }
    for (const e of pairs.sort((a, b) => a.cost - b.cost)) {
      const { i, j, method, cost } = e,
        g = groups[i],
        h = groups[j];
      if (g === h && (cost > 125 || edges.length >= 55)) continue;
      edges.push([rows[i], rows[j], method, cost]);
      if (g !== h) for (let k = 0; k < groups.length; k++) if (groups[k] === h) groups[k] = g;
    }
    return edges;
  }
  function route(rows, links, start, finish) {
    const closest = (p) =>
      rows.reduce((best, r) =>
        distance(r, p.x, p.y + p.size * 0.455) < distance(best, p.x, p.y + p.size * 0.455) ? r : best,
      );
    const first = closest(start),
      last = closest(finish);
    const open = new Set(rows),
      cost = new Map([[first, 0]]),
      prev = new Map(),
      at = new Map([[first, start.x]]);
    while (open.size) {
      let p,
        best = Infinity;
      for (const r of open)
        if (cost.get(r) < best) {
          best = cost.get(r);
          p = r;
        }
      if (!p || p === last) break;
      open.delete(p);
      for (const [a, b, method, weight] of links) {
        const q = a === p ? b : b === p ? a : null;
        if (!open.has(q)) continue;
        const left = max(q.a, p.a) + 4,
          right = min(q.b, p.b) - 4;
        const mid =
          left < right ? bound(at.get(p) * 0.36 + finish.x * 0.64, left, right) : (left + right) * 0.5;
        const from = near(p, mid),
          to = near(q, mid);
        const score = best + weight + abs(at.get(p) - from) * 0.58 + 32;
        if (score < (cost.get(q) ?? Infinity)) {
          cost.set(q, score);
          prev.set(q, { p, q, method, from, to });
          at.set(q, to);
        }
      }
    }
    const path = [];
    for (let q = last; q !== first;) {
      const e = prev.get(q);
      if (!e) return [];
      path.unshift(e);
      q = e.p;
    }
    return path;
  }
  class Terrain {
    constructor(life) {
      this.life = life;
      this.pet = life.pet;
      this.handles = new WeakMap();
      this.serial = 0;
      this.dirty = true;
      this.objects = new Map();
      this.rows = [];
      this.links = [];
      this.stale = 0;
      const signal = this.pet.abort.signal;
      this.invalidate = () => {
        this.dirty = true;
        this.life.habitat.dirty = true;
      };
      this.scroll = () => {
        this.stale = Date.now() + 165;
        this.invalidate();
      };
      document.addEventListener('scroll', this.scroll, { capture: true, passive: true, signal });
      window.addEventListener('resize', this.scroll, { signal });
      if (window.MutationObserver) {
        this.watch = new window.MutationObserver((records) => {
          this.invalidate();
          if (records.some((r) => r.attributeName === 'data-task-sidebar' || r.attributeName === 'data-explorer-preview'))
            this.pet.invalidate();
        });
        this.watch.observe(this.pet.app, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true,
          attributeFilter: [
            'open',
            'hidden',
            'data-pane',
            'data-view',
            'data-explorer-collapsed',
            'data-explorer-preview',
            'data-task-sidebar',
            'data-sidebar-collapsed',
          ],
        });
        signal.addEventListener('abort', () => this.watch.disconnect(), { once: true });
      }
    }
    reset() {
      this.vein = undefined;
      this.snapshots = [];
      this.checked = 0;
      this.rows = [];
      this.links = [];
      this.objects.clear();
      this.handles = new WeakMap();
      this.invalidate();
    }
    id(node, key) {
      if (!this.handles.has(node)) this.handles.set(node, new Map());
      const cache = this.handles.get(node);
      if (!cache.has(key)) cache.set(key, ++this.serial);
      return cache.get(key);
    }
    measure(force = false) {
      return Stage.readWorkspace(this.pet, () => this.measureWorkspace(force));
    }
    measureWorkspace(force) {
      const now = Date.now(),
        pet = this.pet,
        w = window.innerWidth,
        h = window.innerHeight;
      if (!document.elementFromPoint || w < 120 || h < 96 || pet.resizing || now < this.stale) return false;
      if (!force && now - this.checked < (this.dirty ? 450 : 4200)) return true;
      this.dirty = false;
      this.checked = now;
      const sample = this.life.shop?.count || 0;
      const scene = Stage.discover(pet),
        stage = { scene, pet, sample };
      const words = Stage.words(stage);
      const candidates = [],
        elements = new Set();
      const candidate = (el, type, form, read, extra = {}) => {
        const rect = read();
        if (!visible(el, rect)) return;
        const area = Stage.region(el),
          id = this.id(
            extra.word?.node || el,
            [type, form, extra.word?.parts[0]?.index, extra.word?.key].join('-'),
          );
        const object = {
          id,
          area,
          type,
          shape: form,
          el,
          rect,
          ...extra,
          read: () => {
            if (
              type === 'input' &&
              pet.show?.plan.object !== object &&
              (pet.session.composing || pet.session.input?.value || el.contains(document.activeElement))
            )
              return null;
            if (!el.isConnected || el.closest('[hidden],dialog,[inert],.xterm,[contenteditable]'))
              return null;
            const r = read();
            return visible(el, r) ? r : null;
          },
        };
        candidates.push(object);
        return object;
      };
      const regular = (el, type, form) => candidate(el, type, form, () => el.getBoundingClientRect());
      // Share the current work sites and unobstructed gaps with the planner.
      const shelf = this.life.shelf;
      if (shelf.city && !shelf.drag) shelf.refresh(true);
      const mounts = [];
      for (const slot of shelf.slots) {
        if (mounts.length >= 12) break;
        const used = [...shelf.placed].find(([, value]) => value === slot)?.[0];
        if (!used && !shelf.free.has(slot)) continue;
        const el = used ? shelf.buttons.get(used) : slot.el;
        const item = used && shelf.items.find(i => i.id === used);
        if (!el || (used && (!item || item.kind === 'bed' || item.index === undefined))) continue;
        if (item?.kind === 'bloom' && window.KakaPiece.opacity(item) < 1) continue;
        const read = () => {
          if (shelf.drag) return null;
          const now = used ? shelf.placed.get(used) : shelf.openSlot(slot);
          if (!now || now.el !== slot.el) return null;
          return { left:now.x-17, top:now.y-15, right:now.x+17, bottom:now.y+15, width:34, height:30 };
        };
        const o = candidate(el, 'open', 'flat', read);
        if (!o) continue;
        o.id = this.id(slot.el, 'shelf-' + (used || slot.mount.join('-')));
        o.row = {
          a:slot.x-17, b:slot.x+17, y:slot.y+15,
          ref: () => ({el, kind:'workbench', read: () => {
            const r = read();
            return r && {x:r.left - 4, y:max(18,r.bottom-16), size:34};
          }}),
        };
        mounts.push([o.id, slot.mount, item?.sourceId ?? used ?? null]);
      }
      this.mounts = mounts;
      const rows = [];
      const surface = (el, top = false) => {
        if (!el || elements.has(el) || rows.length >= 42) return;
        elements.add(el);
        const text = el.matches(
          '.line-text,.diff-text,.tree-file-name,.tree-directory-name,.markdown-body :is(p,h1,h2,h3,li,pre),.session-message-text',
        );
        const title =
          el.matches('.session-task,.session-project>summary') &&
          el.querySelector('.session-task-title,.session-project-title');
        const chatLine = el.matches(Stage.chatRows);
        const card = chatLine || el.matches('.session-task,summary,.file-tab');
        const floor = (r) => (text || title ? Stage.textFloor(r) : top || card ? r.top : r.bottom);
        let span;
        if ((text || title) && document.createRange) {
          span = document.createRange();
          span.selectNodeContents(title || el);
        }
        const get = () => {
          if (chatLine) return Stage.chatLine(el);
          const box = (title || el).getBoundingClientRect();
          if (!box.width || box.top >= h || box.bottom < 32) return null;
          if (!span?.getClientRects) return box;
          // Inline code, emphasis and links can split the first visible line into several runs.
          let line;
          for (const part of span.getClientRects()) {
            if (!part.width || part.height < 5 || part.height > 64 || part.top < 39) continue;
            if (part.top >= window.innerHeight || (line && part.top >= line.bottom)) break;
            const left = max(box.left, part.left, 0),
              right = min(box.right, part.right, window.innerWidth);
            if (right <= left) continue;
            if (!line) {
              if (
                !visible(el, {
                  left,
                  right,
                  width: right - left,
                  top: part.top,
                  bottom: part.bottom,
                  height: part.height,
                })
              )
                continue;
              line = { left, right, top: part.top, bottom: part.bottom };
            } else {
              line.left = min(line.left, left);
              line.right = max(line.right, right);
              if (part.top < line.top) {
                line.top = part.top;
                line.bottom = part.bottom;
              }
            }
          }
          return line && { ...line, width: line.right - line.left, height: line.bottom - line.top };
        };
        const r = get();
        if (!visible(el, r) || r.width < 26) return;
        const y = floor(r),
          a = max(14, r.left + 3),
          b = min(w - 14, r.right - 4);
        if (
          y < 35 ||
          y > h - 4 ||
          b - a < 20 ||
          rows.some((p) => abs(p.y - y) < (title ? 24 : 44) && a < p.b && p.a < b)
        )
          return;
        const o = candidate(el, 'edge', text ? 'soft' : 'flat', get);
        if (!o) return;
        const key = anchor(el, o.area, '');
        const occurrence = rows.filter((p) => p.key === key).length;
        const row = {
          ...o,
          key,
          anchor: anchor(el, o.area, occurrence),
          y,
          a,
          b,
          top,
          text: text || !!title,
          ref: (along, size = 34) => {
            const fraction = (near(row, along) - a) / (b - a);
            return {
              el,
              kind: 'platform',
              platform: o.id,
              hookEdge: row.text || chatLine ? 'text' : top || card ? 'top' : 'bottom',
              // A stroll must use the same line, even when its container is much wider.
              along: (f) => row.ref(a + (b - a) * f, size),
              read() {
                const box = o.read();
                if (!box) return null;
                const l = max(14, box.left + 3),
                  right = min(window.innerWidth - 14, box.right - 4);
                const foot = floor(box);
                if (right - l < 15 || foot < 32 || foot > window.innerHeight - 2) return null;
                return { x: l + (right - l) * fraction, y: foot - size * 0.455, size };
              },
            };
          },
        };
        o.row = row;
        rows.push(row);
      };
      const composer = pet.session.composer;
      if (composer) {
        surface(composer, true);
        if (!pet.session.composing && !pet.session.input?.value && !composer.contains(document.activeElement))
          regular(composer, 'input', 'box');
      }
      const banner = pet.app.querySelector('.workspace-header');
      if (banner) surface(banner);
      for (const bar of pet.app.querySelectorAll(
        '.file-tab-strip,.session-chat-header,.session-task-header,.workspace-terminal-header',
      ))
        surface(bar);
      for (const rail of scene.rails) regular(rail, 'rail', 'bar');
      for (const pane of pet.app.querySelectorAll(
        '.session-groups,.session-chat-body,.file-navigation,.content-body,.code',
      )) {
        if (pane.scrollHeight <= pane.clientHeight + 6 || !pane.clientHeight) continue;
        candidate(pane, 'scroll', 'bar', () => {
          const r = pane.getBoundingClientRect(),
            x = r.right - 12;
          return { left: x, right: x + 7, width: 7, top: r.top, height: r.height, bottom: r.bottom };
        });
      }
      const regions = [...scene.text.values()];
      for (let i = 0; i < 48; i++)
        for (const nodes of regions) {
          const node = nodes[i];
          if (!node) continue;
          const owner = node.parentElement?.closest(
            '.session-task,.session-project>summary,.tree-file-name,.tree-directory-name,.line-text,.diff-text,.session-message-text,.markdown-body :is(p,li,h1,h2,h3,pre),.session-answer-timing,.session-thinking-heading,.file-tab,summary',
          );
          if (owner) surface(owner);
        }
      for (const icon of scene.art) {
        if (icon.closest('.session-answer-action')) surface(icon.closest('.session-answer-actions'));
      }
      // Re-test clearings on approach in case messages arrived in the meantime.
      for (const pane of pet.app.querySelectorAll(
        '.session-chat-body,.file-navigation,.content-body,.session-groups',
      )) {
        if (rows.length >= 42 || pane.clientHeight < 155) continue;
        for (const fraction of [0.77, 0.45]) {
          const read = () => {
            const r = pane.getBoundingClientRect(),
              x = round((r.left + r.right) / 2),
              y = round(r.top + r.height * fraction);
            if (r.width < 158 || x < 78 || x > w - 78 || y < 85 || y > h - 24) return null;
            for (const dy of [-38, -20, -4])
              for (const dx of [-60, 0, 60]) {
                const hit = workspaceAt(x + dx, y + dy);
                if (
                  !hit ||
                  !(hit === pane || pane.contains(hit)) ||
                  hit.closest(
                    'button,a,canvas,input,textarea,.session-turn,.markdown-body,.file-tab,.tree-row,.line-text,.diff-text,[role=button]',
                  ) ||
                  (hit.childElementCount === 0 && hit.textContent.trim())
                )
                  return null;
              }
            return { left: x - 68, right: x + 68, top: y - 42, bottom: y, height: 42, width: 136 };
          };
          const rect = read();
          if (!rect || rows.some((p) => abs(p.y - rect.bottom) < 60 && p.a < rect.right && p.b > rect.left))
            continue;
          const o = candidate(pane, 'open', 'flat', read);
          if (!o) continue;
          const row = {
            ...o,
            a: rect.left,
            b: rect.right,
            y: rect.bottom,
            anchor: anchor(pane, o.area, 'clearing'),
            ref(x, size = 34) {
              const offset = near(row, x) - rect.left;
              return {
                kind: 'platform',
                platform: o.id,
                el: pane,
                read() {
                  const box = o.read();
                  return box ? { x: box.left + offset, y: box.bottom - size * 0.455, size } : null;
                },
              };
            },
          };
          o.row = row;
          rows.push(row);
          break;
        }
      }
      for (const el of [...scene.art, ...scene.buttons]) {
        if (
          candidates.length >= 220 ||
          el.closest('.workspace-pet-toggle,.pet-effect-button,.pet-sill,.pet-piece,[data-pet-prop]') ||
          !Stage.prototype.canBorrow(el)
        )
          continue;
        const r = el.getBoundingClientRect();
        regular(el, el.localName === 'button' ? 'button' : 'icon', shape(el, r));
      }
      for (const word of [...words.digits, ...words.words]) {
        const number = /^\d+$/.test(word.key);
        const form = number
          ? 'spark'
          : /[oO〇口]/.test(word.key)
            ? 'ring'
            : /[iIl一丨]/.test(word.key)
              ? 'bar'
              : /[ujUV]/.test(word.key)
                ? 'hook'
                : 'box';
        candidate(word.el, number ? 'digit' : 'text', form, word.read, { word });
      }
      const mouse = pet.mouse;
      if (mouse?.until > now && mouse.y > 40)
        candidate(pet.app, 'cursor', 'spark', () => {
          const p = pet.mouse;
          if (!p || !Number.isFinite(p.x)) return null;
          return { left: p.x, top: p.y, width: 3, height: 3, right: p.x + 3, bottom: p.y + 3 };
        });
      const selection = Stage.pageSelection();
      if (
        selection?.rangeCount &&
        pet.app.contains(selection.anchorNode) &&
        !selection.anchorNode?.parentElement?.closest('input,textarea,[contenteditable],.xterm,.pet-room')
      )
        candidate(pet.app, 'selection', 'soft', () =>
          selection.rangeCount && !selection.isCollapsed
            ? selection.getRangeAt(0).getBoundingClientRect()
            : null,
        );
      // Round-robin across kinds and panes, not the DOM order of a long conversation.
      const groups = new Map();
      for (const o of candidates)
        if (!o.row) {
          const k = o.area + o.type;
          if (!groups.has(k)) groups.set(k, []);
          groups.get(k).push(o);
        }
      for (const group of groups.values()) {
        group.push(...group.splice(0, sample % group.length));
        const shapes = new Set(),
          rest = [];
        const first = group.filter((o) => {
          if (shapes.has(o.shape)) {
            rest.push(o);
            return false;
          }
          shapes.add(o.shape);
          return true;
        });
        group.splice(0, group.length, ...first, ...rest);
      }
      const list = candidates.filter((o) => o.row);
      const reserved = new Set(this.life.cue?.targets);
      if (this.vein !== undefined) reserved.add(this.vein);
      for (const id of reserved) {
        if (list.some((o) => o.id === id)) continue;
        const target = candidates.find((o) => o.id === id) || this.find(id);
        if (target?.read()) list.push(target);
      }
      while (list.length < 72 && groups.size) {
        for (const [k, q] of groups) {
          const o = q.shift();
          if (!reserved.has(o.id)) list.push(o);
          if (!q.length) groups.delete(k);
          if (list.length >= 72) break;
        }
      }
      this.objects = new Map(list.map((o) => [o.id, o]));
      this.rows = rows;
      this.links = connect(rows);
      if (shelf.city && !shelf.drag) {
        for (const row of rows) {
          if (mounts.length >= 16) break;
          if (!row.text && row.type !== 'open') continue;
          const slot = shelf.clearSpace(row);
          if (slot) mounts.push([row.id,slot.mount,null]);
        }
      }
      return true;
    }
    encode() {
      return Stage.readWorkspace(this.pet, () => this.encodeWorkspace());
    }
    encodeWorkspace() {
      if (!this.measure()) return;
      this.snapshots = [
        this.objects,
        ...(this.snapshots || []).filter((items) => items !== this.objects),
      ].slice(0, 4);
      const w = window.innerWidth,
        h = window.innerHeight,
        p = this.pet.position;
      const scale = (n, extent) => round(bound(n / extent, 0, 1) * 1000);
      return {
        size: [min(16384, w), min(16384, h)],
        feet: [scale(p?.x ?? w / 2, w), scale(p ? p.y + p.size * 0.455 : h, h)],
        objects: [...this.objects.values()].filter(o => o.row || !this.life.imprints?.marked(o)).map((o) => {
          const r = o.rect;
          return [
            o.id,
            o.area,
            o.type,
            o.shape,
            scale(r.left, w),
            scale(o.row?.y ?? r.top, h),
            scale(r.width, w),
            o.row ? 1 : scale(r.height, h),
          ];
        }),
        shelves: this.mounts || [],
        pasture: this.life.shelf.pasture(this.mounts || []),
        anchors: this.rows.map((p) => [p.id, p.anchor]),
        links: this.links.map(([a, b, method]) => [a.id, b.id, method]),
      };
    }
    find(id) {
      return this.objects.get(id) || this.snapshots?.find((items) => items.has(id))?.get(id);
    }
    follow(s, to) {
      const start = s.here.read(),
        finish = to.read();
      if (!start || !finish || !this.rows.length) return false;
      const path = route(this.rows, this.links, start, finish);
      const legs = [];
      const move = (ref, force) => {
        const a = s.here.read(),
          b = ref.read();
        if (!a || !b) {
          s.cancelled = true;
          return;
        }
        const dx = abs(a.x - b.x),
          dy = b.y - a.y,
          d = hypot(dx, dy);
        if (d < 1 && s.here === ref) return;
        if (
          abs(dy) < 4 &&
          ref.platform &&
          this.rows.some((r) => r.id === ref.platform && a.x >= r.a - 3 && a.x <= r.b + 3)
        )
          force = 'walk';
        let mode =
          force || (abs(dy) < 4 && s.here.platform === ref.platform && ref.platform ? 'walk' : 'hop');
        if (mode === 'hop' && (dx > 132 || abs(dy) > 86)) mode = 'rope';
        const start = s.duration;
        if (mode === 'walk' && dx > 100) mode = dx > 250 ? 'skate' : 'run';
        window.AgentBotPetBehavior.get('motion', mode).compose(s, ref, { distance: d, from: a, to: b });
        legs.push({ a: s.steps.find((step) => step.start === start)?.from, b: ref, mode });
      };
      for (const e of path) {
        if (s.cancelled) break;
        move(e.p.ref(e.from), s.here.platform === e.p.id ? 'walk' : undefined);
        move(e.q.ref(e.to), e.method);
      }
      if (!s.cancelled) move(to);
      s.plan.legs = (s.plan.legs || []).concat(legs);
      return true;
    }
    draw(art, now) {
      const c = art.c;
      c.save();
      for (const o of this.objects.values())
        if (!o.row && ['icon', 'digit', 'rail', 'input'].includes(o.type)) {
          const { right, top } = o.rect;
          c.globalAlpha = 0.76;
          const d = 2.2 + Math.sin(now * 2 + o.id) * 0.6;
          c.fillStyle = '#ffcd71';
          c.fillRect(right - 1 - d, top + 2, 2 * d, 1);
          c.fillRect(right - 1, top + 2 - d, 1, 2 * d);
        }
      c.restore();
    }
    drawRoute(art, route) {
      const c = art.c;
      c.save();
      c.globalAlpha = 0.8;
      c.strokeStyle = art.dark ? '#ffdc8c' : '#a87343';
      c.lineWidth = 1.4;
      c.setLineDash([3, 5]);
      for (const l of route) {
        const a = l.a?.read(),
          b = l.b.read();
        if (!a || !b) continue;
        const y = a.y + 0.455 * a.size,
          end = b.y + 0.455 * b.size;
        c.beginPath();
        c.moveTo(a.x, y);
        if (l.mode === 'hop') c.quadraticCurveTo((a.x + b.x) / 2, min(y, end) - 34, b.x, end);
        else c.lineTo(b.x, end);
        c.stroke();
      }
      c.restore();
    }
  }
  window.KakaTerrain = Terrain;
})();
