(() => {
  const { min, max, round } = Math;
  function visible(el) {
    if (!el?.isConnected || el.hidden) return;
    const box = el.getBoundingClientRect();
    const left = max(0, box.left),
      right = min(window.innerWidth, box.right),
      top = max(box.top, 0),
      bottom = min(window.innerHeight, box.bottom);
    if (right - left < 40 || bottom - top < 14) return;
    const hit = document.elementFromPoint?.((left + right) / 2, (top + bottom) / 2);
    if (hit && !el.contains(hit) && !hit.closest('.workspace-pet,.pet-bubble,.pet-menu')) return;
    return { el, left, right, top, bottom, width: right - left, height: bottom - top };
  }

  // Sample the viewport, never walk the whole task history or the whole file.
  function rows(area, selector, fraction) {
    if (!area || !document.elementFromPoint) return [];
    const points = [],
      seen = new Set();
    for (let y = area.top + 9; y < area.bottom; y += max(15, area.height / 46)) {
      const el = document.elementFromPoint(area.left + area.width * fraction, y)?.closest(selector);
      if (!el || !area.el.contains(el) || seen.has(el)) continue;
      seen.add(el);
      const r = el.getBoundingClientRect();
      if (r.top >= area.top && r.bottom <= area.bottom && r.height > 0) points.push(r);
    }
    return points;
  }

  function ridge(area, anchors) {
    if (!area || area.height < 190 || area.width < 112) return;
    const { right, top, width, height } = area;
    const h = min(height * 0.46, 274),
      w = min(width * 0.77, 226, h * 1.04);
    const low = top + height * 0.24,
      high = area.bottom - h - 12;
    const shelf = anchors.findLast((r) => r.bottom > low && r.bottom + 35 < high);
    const x = right - w * 0.34 - 9,
      y = round(shelf ? shelf.bottom + 33 : (low + high) * 0.5);
    const path = [
      [-0.53, 1],
      [-0.33, 0.81],
      [-0.42, 0.68],
      [-0.19, 0.53],
      [-0.26, 0.41],
      [-0.09, 0.28],
      [-0.14, 0.19],
      [0, 0],
    ];
    return { el: area.el, w, h, x, y, path: path.map(([dx, dy]) => ({ x: x + dx * w, y: y + dy * h })) };
  }

  function measure(pet, map) {
    const { app, session } = pet,
      files = app.filesPanel;
    const tasks = visible(session.left) || visible(app.querySelector('workspace-task-list'));
    const chat = visible(session.chat) || visible(app.querySelector('.session-chat-pane'));
    const code = visible(files?.content),
      forest = visible(files?.navigation);
    const lake = visible(session.composer);
    const islands = rows(chat, '.session-message.user', 0.86);
    const room = app.querySelector('.pet-room');
    const height = room?.getBoundingClientRect().top || window.innerHeight;
    const city = map && new window.AgentBotCity(map, app, height);
    const taskRows = city ? [] : rows(tasks, '.session-task', 0.38);
    const taskPeak = ridge(tasks, taskRows);
    const clear =
      taskPeak && !taskRows.some((r) => r.bottom > taskPeak.y - 30 && r.top < taskPeak.y + taskPeak.h);
    const mountain = city
      ? city.mountain
      : clear
        ? taskPeak
        : ridge(code, rows(code, '.line', 0.3)) || ridge(chat, islands) || taskPeak || ridge(forest, []);
    if (!city && mountain && !clear) {
      const { x, y, h, w } = mountain;
      mountain.busy =
        mountain === taskPeak ||
        [0, 0.25, 0.5, 0.75, 0.96].some((f) => {
          const px = x - w * 0.23 * f,
            py = y + h * f;
          const cell = document.elementFromPoint?.(px, py);
          if (
            cell?.closest(
              '.session-message,.markdown-body,.session-welcome,.session-answer-actions,.session-composer,.session-task',
            )
          )
            return true;
          const line = cell?.closest('.line')?.querySelector('.line-text,.diff-text');
          if (!line || !document.createRange) return false;
          const run = document.createRange();
          run.selectNodeContents(line);
          return run.getBoundingClientRect().right > px - w * 0.26;
        });
    }
    const shore =
      lake && lake.top > 100
        ? { x: lake.left + lake.width * 0.24, y: lake.top - 1, el: lake.el }
        : (forest || code || tasks || chat) && {
            x: (forest || code || tasks || chat).left + 76,
            y: (forest || code || tasks || chat).bottom - 10,
            el: (forest || code || tasks || chat).el,
          };
    return {
      tasks,
      chat,
      code,
      forest,
      lake,
      city,
      mountain,
      shore,
      height,
      room: room && { el: room },
    };
  }

  const glyphs = { sun: '晴', cloud: '多云', rain: '下雨', snow: '下雪', fog: '薄雾' };
  const landscapeIcon = '<svg aria-hidden="true" viewBox="0 0 28 28">' +
    '<circle cx="20.5" cy="7.5" r="3.2" fill="#ffbd58"/>' +
    '<path fill="#649cdc" d="M1 23 10.5 5Q11 4 12 5L22 23Z"/>' +
    '<path fill="#e2f5ff" d="m7 12 3.5-7Q11 4 12 5l4 7-3.5-1-1.5 2-1.5-2Z"/>' +
    '<path fill="#42b697" d="m10 23 8-11q1-1.4 2 0l7 11Z"/></svg>';
  class Habitat {
    constructor(life) {
      this.life = life;
      const pet = life.pet,
        signal = pet.abort.signal;
      this.key = () => {
        this.dirty = true;
        this.life.terrain?.invalidate();
        if (pet.quiet && this.enabled) pet.invalidate();
      };
      this.observer = new ResizeObserver(this.key);
      this.observer.observe(pet.app);
      this.tracked = new Set();
      document.addEventListener('scroll', this.key, { capture: true, passive: true, signal });
      document.addEventListener(
        'keydown',
        (e) => {
          if (
            this.enabled &&
            e.key === 'Escape' &&
            !e.defaultPrevented &&
            !pet.menu &&
            !life.panel.visible &&
            !document.querySelector('dialog[open]')
          )
            this.toggle();
        },
        { signal },
      );
      this.buttons = new Map();
      if (pet.headerButton) for (const kind of ['background', 'weather']) {
        const button = document.createElement('button');
        this.buttons.set(kind, button);
        button.className = 'pet-effect-button ' + (kind === 'weather' ? 'pet-sky-button' : 'pet-background-button');
        button.hidden = true;
        button.type = 'button';
        if (kind === 'background') button.innerHTML = landscapeIcon;
        pet.headerButton.before(button);
        pet.bindEffectButton(button, kind);
      }
      signal.addEventListener(
        'abort',
        () => {
          this.observer.disconnect();
          this.clear();
          for (const button of this.buttons.values()) button.remove();
        },
        { once: true },
      );
    }
    get enabled() {
      return !!this.life.state && !this.life.pet.hidden && this.life.pet.effectValues.backgroundStrength > 0;
    }
    update() {
      const { pet } = this.life;
      if (pet.hidden || pet.paused || document.hidden) this.clear();
      this.dirty = true;
      this.updateButtons();
    }
    updateButtons() {
      const { pet, state } = this.life;
      for (const [kind, button] of this.buttons) {
        button.hidden = pet.hidden || !state;
        if (button.hidden) {
          if (pet.menuAnchor === button) pet.closeMenu();
          continue;
        }
        const strength = pet.effectValues[kind + 'Strength'];
        button.setAttribute('aria-pressed', String(strength > 0));
        const summary = this.summary(kind);
        button.setAttribute('aria-description', summary + '，' + (strength ? strength + '%' : '已关闭') + '，按下方向键调整强度');
        if (pet.menuAnchor === button) pet.menu.querySelector('header').textContent = summary;
        if (kind === 'weather') {
          const icon = window.AgentBotLandscape.icon(state);
          if (this.icon !== icon) button.innerHTML = this.icon = icon;
        }
      }
    }
    summary(kind) {
      if (kind === 'weather') return this.weatherSummary();
      return ['宠物视角', this.life.local?.map?.name].filter(Boolean).join(' · ');
    }
    updateOpacity() {
      if (!this.canvas) return;
      // Preserve the original scenery at 100%, with headroom up to fully opaque at 150%.
      const n = this.life.pet.effectValues.backgroundStrength / 100;
      this.canvas.style.opacity = String(n <= 1 ? n * 0.76 : 0.76 + (n - 1) * 0.48);
    }
    weatherSummary() {
      const s = this.life.state;
      const w = s.weather;
      return [
        w?.clock?.time,
        w?.label || glyphs[s.sky] || '晴',
        w?.degrees === undefined ? '模拟天气' : w.degrees + '°C',
        w?.source === 'cache' ? '缓存' : '',
      ]
        .filter(Boolean)
        .join(' · ');
    }
    tooltipNote() {
      const { pet, state, local } = this.life;
      if (pet.hidden || !state) return '';
      const conditions = [local?.map?.name, this.weatherSummary()].filter(Boolean).join(' · ');
      const hint = this.enabled ? '宠物视角已开启 · 按 Esc 回到工作台' : '选择「宠物视角」看看 kaka 眼里的工作台';
      return conditions + '\n' + hint;
    }
    toggle() {
      const pet = this.life.pet;
      if (pet.hidden) return;
      pet.toggleEffect('background');
    }
    clear() {
      this.pickup = null;
      this.front?.remove();
      this.front = null;
      this.canvas?.remove();
      this.canvas = null;
      this.scene = null;
      this.dirty = true;
    }
    layout() {
      const { pet } = this.life;
      if (!this.scene || (this.dirty && pet.clock - this.checked >= (pet.quiet ? 0 : 0.053))) {
        this.scene = measure(pet, this.life.local?.map);
        this.checked = pet.clock;
        this.dirty = false;
        this.changed = true;
        const tracked = new Set(
          Object.values(this.scene)
            .map((v) => v?.el)
            .filter(Boolean),
        );
        for (const el of this.tracked) if (!tracked.has(el)) this.observer.unobserve?.(el);
        for (const el of tracked) if (!this.tracked.has(el)) this.observer.observe(el);
        this.tracked = tracked;
      }
      return this.scene;
    }
    site(kind) {
      const id = this.life.city;
      const el = this.life.pet.app;
      const read = () => {
        if (this.life.city !== id || this.life.local?.id !== id || !el.isConnected) return null;
        const city = this.layout().city;
        const plot = city?.plots.find((p) => p.kind === kind);
        if (!plot) return null;
        const size = min(46, city.unit * 49);
        const direction = plot.x < window.innerWidth / 2 ? -1 : 1;
        return { x: plot.x - direction * size * 0.76, y: plot.y - size * 0.46, size, direction, plot };
      };
      if (read()) return { landing: { el, kind: 'plot', read } };
    }
    climb() {
      this.dirty = true;
      const hill = this.layout().mountain;
      if (!hill) return;
      const steps = hill.path.map((_, i) => ({
        el: hill.el,
        kind: 'summit',
        read: () => {
          const m = this.layout().mountain;
          if (!m || hill.el !== m.el || !hill.el.isConnected) return null;
          const size = min(39, m.w * 0.25);
          return { ...m.path[i], y: m.path[i].y - size * 0.44, size };
        },
      }));
      return { steps, landing: steps.at(-1) };
    }
    settle() {
      const { pet, state: s } = this.life;
      if (!['snowman', 'shelter'].includes(s.action) || pet.large || this.life.panel.visible) return false;
      if (s.action === 'shelter' && s.sky !== 'rain') return false;
      const el = this.layout().shore?.el;
      if (!el || pet.perch?.kind === 'bank') return false;
      const read = () => {
        if (this.life.state.action !== s.action) return null;
        const bank = this.layout().shore;
        return bank && bank.el === el
          ? { x: bank.x - (s.action === 'snowman' ? 29 : 35), y: bank.y - 21, size: 48 }
          : null;
      };
      if (this.life.sill.flyTo(el, read)) {
        pet.perch.kind = 'bank';
        return true;
      }
    }
    gain(name) {
      const { pet } = this.life;
      if (!pet.position || pet.quiet || pet.hidden || this.life.visitor) return;
      this.pickup = { ...pet.position, name, start: pet.clock };
      this.changed = true;
      pet.invalidate();
    }
    tick() {
      const { state: s, pet, elsewhere } = this.life;
      if (this.pickup && (pet.quiet || pet.clock - this.pickup.start >= 2 || this.life.visitor)) {
        this.pickup = null;
        this.changed = true;
      }
      const hiking = pet.show?.name === 'summit' || pet.perch?.kind === 'summit';
      const building = s?.action === 'snowman' && !elsewhere;
      const local = this.life.local;
      const ambient = !pet.quiet && pet.prefs.seasons !== false;
      const snow = building && ambient;
      const sky = pet.world.visibleSky ?? s?.sky;
      const storm = pet.world.strength && pet.world.sky && !pet.world.sky.ambient
        ? pet.world.sky.kind === 'storm' : s?.weather?.storm;
      const rainbow = ambient && pet.world.strength > 0 && s?.weather?.rainbow && sky === 'sun' && !s.night;
      const work = pet.show?.plan?.landing?.kind === 'plot' && pet.show.name;
      const active =
        this.enabled ||
        work ||
        snow ||
        hiking ||
        this.pickup ||
        rainbow;
      if (!active || pet.hidden || document.hidden || (pet.paused && !this.enabled)) {
        if (this.canvas) this.clear();
        return;
      }
      const w = window.innerWidth,
        h = window.innerHeight;
      if (!w || !h) return;
      const now = pet.clock;
      if (
        this.enabled &&
        this.life.terrain?.dirty &&
        !pet.resizing &&
        Date.now() >= this.life.terrain.stale
      )
        this.life.terrain.measure();
      if (now - this.checked > 1.2 || this.width !== w || this.height !== h) this.dirty = true;
      const scene = this.layout();
      if (
        !this.enabled &&
        !work &&
        !hiking &&
        !this.pickup &&
        !scene.shore &&
        !rainbow
      ) {
        this.clear();
        return;
      }
      const busy =
        pet.typingUntil > Date.now() || pet.resizing || window.getSelection()?.isCollapsed === false;
      if (
        building &&
        !pet.route &&
        (pet.perch?.kind === 'bank' || pet.large || this.life.panel.visible) &&
        this.job !== s.until
      ) {
        this.job = s.until;
        this.start = now;
      }
      const progress =
        building && !pet.quiet ? (this.job === s.until ? min(1, (now - this.start) / 17) : 0) : 1;
      const mode = [
        this.enabled,
        sky,
        s?.night,
        s?.weather?.clock?.time,
        s?.weather?.clouds,
        storm,
        !!hiking,
        !!snow,
        !!rainbow,
        !!busy,
        document.documentElement.dataset.workspaceTheme,
      ].join('/');
      const moving =
        this.pickup ||
        work ||
        (building && progress > 0 && progress < 1 && !pet.quiet) ||
        (this.enabled && !pet.quiet && pet.show?.plan.legs);
      if (!this.changed && this.canvas && this.mode === mode && now - this.drawn < (moving ? 0.08 : 1))
        return;
      this.mode = mode;
      this.drawn = now;
      this.changed = false;
      const scale = min(window.devicePixelRatio || 1, 2, Math.sqrt(3500000 / (w * h)));
      const bottom = scene.room ? max(0, h - scene.height) : 0;
      this.width = w;
      this.height = h;
      const layer = (key, cls) => {
        let canvas = this[key];
        if (!canvas) {
          canvas = this[key] = document.createElement('canvas');
          canvas.className = 'pet-world ' + cls;
          if (key === 'canvas') this.updateOpacity();
          canvas.setAttribute('aria-hidden', 'true');
          document.body.prepend(canvas);
        }
        canvas.dataset.view = this.enabled ? 'pet' : 'ambient';
        canvas.style.clipPath = bottom ? 'inset(0 0 ' + bottom + 'px)' : '';
        if (canvas.width !== Math.ceil(w * scale) || canvas.height !== Math.ceil(h * scale)) {
          canvas.width = Math.ceil(w * scale);
          canvas.height = Math.ceil(h * scale);
        }
        const ctx = canvas.getContext('2d');
        ctx.setTransform(scale, 0, 0, scale, 0, 0);
        ctx.clearRect(0, 0, w, h);
        ctx.globalAlpha = busy ? 0.32 : 1;
        return new window.AgentBotLandscape(ctx, { ...s, sky, storm }, pet.quiet ? 0 : now);
      };
      const art = layer('canvas', 'pet-habitat');
      // A second canvas exists only while a foreground effect is visible.
      const front = work || snow || this.pickup || rainbow ? layer('front', 'pet-foreground') : null;
      if (!front && this.front) {
        this.front.remove();
        this.front = null;
      }
      if (this.enabled) {
        const trees = (scene.trees ??= rows(scene.forest, 'summary,.tree-file,.change-file', 0.44));
        art.sky(w, scene.height);
        scene.city?.ground(art);
        art.draw(scene, trees);
        if (!busy && Date.now() >= this.life.terrain.stale) this.life.terrain.draw(art, art.t);
      }
      if ((this.enabled || hiking) && scene.mountain) art.peak(scene.mountain);
      if (scene.city && local) {
        const pose = work && pet.show.script.steps.find((step) => step.id === 'pose' && step.act !== 'box');
        const made = pose ? min(1, max(0, (now - pet.show.start - pose.start) / pose.duration)) : 0;
        scene.city.draw(art, local, this.enabled, work, made, front);
      }
      if (rainbow) front.rainbow(scene.lake || scene.chat || scene.code);
      if (snow && scene.shore) front.snowman(scene.shore, progress, 1);
      if (this.pickup) {
        const { x, y, size, start, name } = this.pickup;
        const age = now - start;
        front.c.globalAlpha *= min(1, age * 7, (2 - age) * 2.5);
        const above = y - size / 2 - 14;
        const ty = above < 72 ? y + size / 2 + 27 : above;
        front.label(x, ty - 13 * (1 - Math.exp(-3 * age)), name + ' +1', '#faaf3a');
      }
    }
  }
  window.AgentBotHabitat = Habitat;
})();
