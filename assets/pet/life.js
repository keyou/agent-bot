(() => {
  const activities = {
    icons: ['stamp'],
    digits: ['trace'],
  };
  const resting = ['camp', 'nap'];
  // The source stays in the layout. Only this window knows which glyphs or
  // icon were lifted. The shared save contains material IDs and counts.
  class Imprints {
    constructor(signal) {
      this.sources = new Map();
      this.pictures = new Map();
      const restore = () => { if (this.sources.size) this.clear(); };
      for (const event of ['pointermove', 'mousemove', 'pointerdown', 'touchstart', 'wheel', 'keydown', 'click', 'beforeinput', 'focusin'])
        document.addEventListener(event, restore, { signal, passive: true, capture: true });
      signal.addEventListener('abort', restore, { once: true });
    }
    clear() {
      for (const undo of this.sources.values()) undo();
    }
    marked(o) {
      return this.sources.has(o.word?.node || o.el) || !!o.el?.closest?.('[data-kaka-imprint]');
    }
    take(show) {
      const { word, tool } = show.plan;
      const source = word?.node || tool;
      if (!source?.isConnected || this.sources.has(source)) return;
      let image, restore;
      if (word?.span && window.CSS?.highlights && window.Highlight) {
        const registry = window.CSS.highlights;
        const mask = registry.get('kaka-imprint') || new window.Highlight();
        mask.add(word.span);
        registry.set('kaka-imprint',mask);
        image = { text: word.parts.map(p => p.segment).join('') };
        restore = () => {
          mask.delete(word.span);
          if (!mask.size && registry.get('kaka-imprint') === mask) registry.delete('kaka-imprint');
        };
      } else if (tool && !tool.matches(':hover,:focus-within') && !window.AgentBotPetStage.busy(tool)) {
        const svg = tool.localName === 'svg' ? tool : tool.querySelector('svg');
        if (svg) image = { svg: svg.cloneNode(true), color: window.getComputedStyle(svg).color };
        else if (tool.textContent) image = { text: tool.textContent.trim().slice(0,6) };
        tool.setAttribute('data-kaka-imprint','');
        restore = () => tool.removeAttribute('data-kaka-imprint');
      } else return;
      const undo = () => {
        if (this.sources.get(source) !== undo) return;
        restore();
        this.sources.delete(source);
      };
      this.sources.set(source, undo);
      return { undo, image };
    }
    reconcile(pack) {
      for (const [source, undo] of this.sources) if (!source.isConnected) undo();
      for (const key of this.pictures.keys()) if (!pack?.items.some(item => item.at === key)) this.pictures.delete(key);
    }
  }
  class PetLife {
    constructor(pet) {
      this.pet = pet;
      this.panel = new window.AgentBotPetPanel(this);
      this.sill = new window.AgentBotPetWindowsill(this);
      this.decorations = new window.KakaDecorations(this);
      this.routine = new window.KakaRoutine(this);
      this.shelf = new window.KakaShelf(this);
      this.habitat = new window.AgentBotHabitat(this);
      this.terrain = new window.KakaTerrain(this);
      // A refresh keeps this page's identity. A new tab can inherit a copy
      // of sessionStorage, so never reuse its ID on a normal navigation.
      const pageKey = 'agentbot-pet-page';
      const reload = window.performance?.getEntriesByType?.('navigation')[0]?.type === 'reload';
      const previous = reload && pet.read(pageKey, '', 'sessionStorage');
      this.page = previous && /^[0-9-]{8,64}$/.test(previous)
        ? previous : window.crypto?.getRandomValues?.(new Uint32Array(4)).join('-');
      if (this.page) pet.save(pageKey, this.page, 'sessionStorage');
      this.claim = true;
      this.activeAt = Date.now();
      this.serial = 0;
      this.visitor = !!this.page;
      this.retry = 5500;
      if (this.page) pet.node.toggleAttribute('data-elsewhere', true);
      this.next = 0;
      const signal = pet.abort.signal;
      this.imprints = new Imprints(signal);
      this.revision = 0;
      this.currentCity = this.city;
      window.addEventListener(
        'focus',
        () => {
          if (document.hidden || this.pet.hidden) return;
          clearTimeout(this.focusTimer);
          this.focusTimer = setTimeout(() => this.summon(), 450);
        },
        { signal },
      );
      const mark = () => {
        if (this.visitor && Date.now() - this.activeAt > 8000) this.summon();
        this.activeAt = Date.now();
      };
      if (this.page && window.BroadcastChannel) {
        this.channel = new window.BroadcastChannel('agentbot-pet-presence-v1');
        this.channel.onmessage = (event) => {
          if (event.data === 'moved' && !this.visitor) this.resume();
          if (event.data === 'vacant' && this.visitor && !document.hidden && document.hasFocus())
            this.summon();
        };
      }
      window.addEventListener('pagehide', () => this.vacate(), { signal });
      for (const event of ['pointerdown', 'keydown', 'wheel'])
        document.addEventListener(event, mark, { signal, passive: true, capture: true });
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(this.timer);
          clearTimeout(this.focusTimer);
          clearTimeout(this.expiry);
          this.channel?.close();
          this.panel.close();
        },
        { once: true },
      );
    }
    get city() {
      return this.pet.session.newDraft ? undefined : this.pet.session.task?.id;
    }
    get deferSurvey() {
      const { pet } = this;
      return pet.typingUntil > Date.now() || pet.session.composing || !!pet.session.sendMotions?.size;
    }
    get pace() {
      return this.pet.quiet || this.pet.hidden
        ? 0
        : this.pet.prefs.mode === 'super'
          ? 3
          : this.pet.prefs.mode === 'lively'
            ? 2
            : 1;
    }
    summon() {
      if (this.pet.abort.signal.aborted || document.hidden || this.pet.hidden) return;
      this.activeAt = Date.now();
      this.claim = true;
      this.reported = undefined;
      this.resume();
    }
    vacate() {
      clearTimeout(this.timer);
      if (!this.page || this.visitor) return;
      this.setResident(false);
      this.request({ op: 'release' })
        .then(() => this.channel?.postMessage('vacant'))
        .catch(() => {
          /* lease expires */
        });
    }
    setResident(yes, ttl) {
      clearTimeout(this.expiry);
      if (yes) {
        this.expiry = setTimeout(() => this.setResident(false), Math.max(1, ttl || 12000));
        if (this.visitor) this.channel?.postMessage('moved');
      } else {
        this.imprints.clear();
        this.cue = null;
        this.pet.endShow();
        this.pet.clearNotices();
        this.reported = undefined;
      }
      this.visitor = !yes;
      this.pet.node.toggleAttribute('data-elsewhere', !yes || !!this.elsewhere);
      this.pet.syncArt();
    }
    locationChanged(received = false) {
      if (this.currentCity !== this.city) {
        this.entering = true;
        this.imprints.clear();
        this.currentCity = this.city;
        this.revision++;
        this.reported = undefined;
        this.terrain.reset();
        this.shelf.clear();
        this.cue = null;
        this.shop = null;
        if (this.local?.id !== this.city) this.local = undefined;
        const pet = this.pet;
        pet.switchTask();
        pet.world.resetScene();
        this.habitat.resetScene();
        this.next = 0;
        pet.invalidate();
      }
      // The previous task's snapshot is still current until the new city's first response.
      if (received) this.entering = false;
      const elsewhere = !!(!this.entering && this.city && this.state?.world?.here && this.city !== this.state.world.here);
      if (elsewhere && !this.elsewhere) this.pet.endShow();
      if (!elsewhere && this.elsewhere) this.pet.nextPlay = this.pet.clock + 1;
      this.elsewhere = elsewhere;
      this.pet.node.toggleAttribute('data-elsewhere', elsewhere || this.visitor);
      this.sill.render();
      this.habitat.key();
      if (this.city !== this.reported && !this.visitor) this.resume();
    }
    request(body) {
      body = { ...body, city: this.city, page: this.page };
      return this.pet.session.fetch('/pet', { body, signal: this.pet.abort.signal, timeout: 65000 });
    }
    resume() {
      clearTimeout(this.timer);
      if (document.hidden) {
        this.vacate();
        return;
      }
      if (!this.pending) this.poll();
    }
    async poll() {
      const pet = this.pet;
      this.pending = true;
      const city = this.city,
        revision = this.revision;
      const enter = !!city && city !== this.reported && !document.hidden;
      const focus = document.hasFocus?.() !== false;
      const claim = this.claim;
      this.claim = false;
      const serial = ++this.serial;
      const sent = Date.now();
      try {
        const data = await this.request({
          op: 'tick',
          zone: window.Intl?.DateTimeFormat().resolvedOptions().timeZone,
          focus,
          claim,
          pace: this.pace,
          scene:
            this.page &&
            this.pace &&
            (!city || this.shelf.city === city) &&
            (!this.visitor || focus) &&
            !pet.resizing &&
            !this.atelier?.busy && !this.cue && !this.shelf.drag && !this.shelf.drawer &&
            !this.submitting &&
            !this.panel.visible &&
            !pet.show &&
            !pet.menu &&
            !this.deferSurvey
              ? this.terrain.encode()
              : undefined,
          enter,
          active: document.hasFocus?.() !== false && Date.now() - this.activeAt < 60000,
        });
        if (pet.abort.signal.aborted) return;
        if (city !== this.city || revision !== this.revision || this.serial !== serial) return;
        if (document.hidden) {
          if (data.presence?.resident) this.request({ op: 'release' }).catch(() => {});
          return;
        }
        if (data.presence) {
          this.retry = data.presence.retry;
          this.setResident(data.presence.resident, data.presence.ttl - (Date.now() - sent));
          if (data.proof && data.presence.resident) void window.KakaCanvas.verify(this, data.proof);
        }
        if (enter && data.local?.id === city && !this.visitor) this.reported = city;
        if (data.life) {
          this.receive(data);
          if (this.visitor) return;
        }
        if (
          data.greeting &&
          !pet.hidden &&
          !pet.quiet &&
          !pet.notices.size &&
          !this.panel.visible &&
          !pet.busy() &&
          pet.prefs.alerts
        ) {
          pet.notices.set(null, { title: data.greeting, label: '', lamp: '#f5bb64' });
          pet.showNotices();
        }
      } catch {
        /* Keep the last pose during a brief disconnect. Never invent replacement errands. */
      } finally {
        this.pending = false;
        if (!pet.abort.signal.aborted && !document.hidden)
          this.timer = setTimeout(
            () => this.poll(),
            city !== this.city || revision !== this.revision || this.claim ||
              (enter && this.reported === city && this.shelf.city === city && !this.visitor)
              ? 80
              : this.page
                ? this.retry
                : 30000,
          );
      }
    }
    receive(data) {
      const s = data.life;
      if (!s || (data.local && data.local.id !== this.city)) return;
      if (data.local && data.local.revision < this.local?.revision) return;
      if (data.atelier) {
        const { pet } = this;
        if (data.atelier.busy && !this.atelier?.busy && !this.visitor) {
          if (pet.show && !pet.show.manual) pet.endShow();
          pet.action = null;
          pet.nextPlay = pet.clock + 1;
        }
        this.atelier = data.atelier;
        if (this.atelier.busy) pet.node.dataset.creating = this.creationLabel;
        else delete pet.node.dataset.creating;
      }
      if (data.workshop) {
        if (data.workshop.count !== this.shop?.count) this.habitat.changed = true;
        this.shop = data.workshop;
      }
      if (s.action === 'work' || (s.action === 'christmas' && !this.pet.show?.manual)) {
        this.cue = null;
        if (this.pet.show) this.pet.endShow();
      } else if (!this.visitor && ('cue' in data || data.presence)) {
        const old = this.cue;
        this.cue = data.cue;
        if (this.pet.show?.directive && (old?.id !== data.cue?.id || old?.index !== data.cue?.index))
          this.pet.endShow();
        if (this.cue && !this.pet.show) this.pet.nextPlay = this.pet.clock + 0.35;
      }
      if (
        s.until !== this.state?.until ||
        this.state?.action !== s.action ||
        this.state?.outing?.index !== s.outing?.index
      ) {
        const pet = this.pet;
        if (pet.show?.script.stage.intent && !pet.show.manual && !pet.show.directive) {
          pet.endShow();
          pet.perch = null;
          pet.invalidate();
        }
        if (pet.action?.routine) pet.action = null;
        this.next = 0;
        pet.nextPlay = pet.clock + 1;
      }
      if (this.state?.world?.home !== s.world?.home) this.pet.nextPlay = this.pet.clock + 1;
      if (this.pet.perch?.kind === 'bank' && s.action !== this.state?.action) {
        this.pet.perch = null;
        this.pet.invalidate();
      }
      this.state = s;
      this.routine.sync();
      this.imprints.reconcile(s.pack);
      this.pet.syncEffects(data.prefs);
      this.decorations.update();
      this.panel.updateWeather(data);
      if (data.local) this.local = data.local;
      this.locationChanged(true);
      this.shelf.receive(data.local || data.shelf);
      this.pet.updateHeader();
      if (this.habitat.backgroundEnabled || this.pet.quiet || this.pet.hidden) this.pet.invalidate();
      this.pet.node.setAttribute('aria-label', 'kaka · ' + s.label + '，右键打开设置');
      this.pet.node.title = 'kaka · ' + this.activityLabel + ' · ' + (this.atelier?.busy ? this.creationDetail : s.reason);
      this.pet.node.dataset.routine = s.action;
      this.pet.behavior.hunger = 1 - s.food / 100;
      this.pet.behavior.energy = s.energy / 100;
    }
    async pat() {
      if (!this.state || Date.now() - (this.lastPat || 0) < 60000) return;
      this.lastPat = Date.now();
      try {
        this.receive(await this.request({ op: 'care', action: 'pat' }));
      } catch {
        /* Local gesture still plays. */
      }
    }
    get walking() {
      const route = this.state?.outing;
      return !!route?.calls[route.index];
    }
    get resting() {
      return resting.includes(this.state?.action);
    }
    get creationLabel() {
      const work = this.atelier;
      return work.detail + ' · ' + work.elapsed + 's';
    }
    get creationDetail() {
      const w = this.atelier;
      return (w.busy ? '步骤 ' + w.step + ' / ' + w.steps : '完成 ' + w.made + ' 件') +
        ' · 今日已用 ' + w.used + ' / ' + w.limit;
    }
    get activityLabel() {
      if (this.visitor) return '正在别的窗口玩耍';
      if (this.atelier?.busy) return this.creationLabel;
      if (this.pet.show?.directive) return this.pet.show.directive.label;
      const step = this.pet.show?.journeyStep;
      if (step) {
        const title = window.AgentBotPetBehavior.get('goal', step.actual)?.label;
        if (title && this.state.outing?.calls[step.index] !== step.actual) return title;
      }
      return this.state?.outing?.label || this.state?.label;
    }
    async playWith(verb) {
      const revision = this.revision;
      try {
        this.pet.endShow();
        if (this.submitting) await this.receipt;
        if (revision !== this.revision || this.visitor) return;
        this.terrain.measure(true);
        const scene = this.terrain.encode();
        if (!scene) throw new Error('等页面停稳，再试一次吧。');
        ++this.serial;
        const data = await this.request({ op: 'play', scene, verb });
        if (revision !== this.revision || this.pet.abort.signal.aborted) return;
        this.receive(data);
        this.next = 0;
        this.pet.nextPlay = this.pet.clock;
        this.pet.invalidate();
      } catch (e) {
        if (this.pet.abort.signal.aborted) return;
        this.pet.notices.set(null, { title: e.message, label: '', lamp: '#f5bb64' });
        this.pet.showNotices();
      }
    }
    async report(cue, ok, imprint, struck, durationMs, pickupMs) {
      if (
        this.visitor ||
        this.pet.abort.signal.aborted ||
        this.cue?.id !== cue.id ||
        this.cue.index !== cue.index
      )
        return;
      if (ok && cue.job) {
        this.shelf.refresh();
        const { plant, animal, gap, station } = cue.job;
        if ((cue.job.prospect && struck !== cue.job.trail) ||
            (cue.job.kind === 'wood' && !this.shelf.farmTarget(cue.job, plant)) ||
            (plant && !this.shelf.placed.has(plant)) || (animal && !this.shelf.placed.has(animal)) ||
            (station && !this.shelf.placed.has(station)) ||
            (gap && !this.shelf.farmTarget(cue.job))) ok = false;
      }
      this.cue = null;
      const serial = ++this.serial,
        revision = this.revision;
      this.submitting = true;
      try {
        const result = await (this.receipt = this.request({
          op: 'played',
          id: cue.id,
          index: cue.index,
          ok,
          struck: ok ? struck : undefined,
          durationMs: ok ? durationMs : undefined,
          pickupMs,
          pace: this.pace,
        }));
        if (this.serial === serial && revision === this.revision && !this.pet.abort.signal.aborted) {
          this.receive(result);
          if (result.applied && cue.job?.kind === 'stone') {
            if (cue.job.prospect?.found) this.terrain.vein = struck;
            if (cue.job.step === cue.job.total) this.terrain.vein = undefined;
          }
          if (result.applied && cue.op === 'take' && cue.partName) {
            this.habitat.gain(cue.partName);
            const item = result.life?.pack?.items.at(-1);
            if (item && imprint?.image) this.imprints.pictures.set(item.at,imprint.image);
          }
          this.pet.updateHeader();
          this.pet.invalidate();
          return result.applied;
        }
      } catch {
        /* Next heartbeat reconciles the receipt. */
      } finally {
        this.submitting = false;
      }
    }
    enact() {
      const pet = this.pet,
        cue = this.cue;
      if (cue.job || cue.op === 'water' || cue.op === 'plant') {
        this.shelf.refresh();
        const job = cue.job ?? {
          op: cue.op === 'plant' ? 'sow' : 'water', plant: cue.plant, gap: cue.gap,
          revision: this.shelf.version, city: this.city,
        };
        if ((job.op === 'water' && !job.plant) || (job.op === 'sow' && !job.gap) ||
            (job.kind === 'wood' && !job.plant)) return this.report(cue, false);
        const source = job.op === 'unload' ? 'door' :
          job.op === 'shift' ? (job.plant || (job.trail !== undefined ? 'trail' : job.station || 'home')) :
          job.op === 'forage' ? 'trail' : job.op === 'build' ||
          (job.op === 'feed' && !job.plant) ? 'home' : job.plant;
        const plot = this.shelf.farmTarget(job, source);
        const dest = job.op === 'feed' ? job.animal : job.op === 'build' ? undefined : 'home';
        const stationary = ['sow','water','forage','harvest','unload'].includes(job.op) ||
          (job.op === 'shift' && (job.plant || job.trail !== undefined)) ||
          (job.op === 'shift' && (source === 'home' || job.step !== job.total));
        const destination = !stationary && this.shelf.farmTarget(job, dest);
        if (!plot || (!stationary && !destination)) return this.report(cue, false);
        const stage = new window.AgentBotPetStage(pet);
        Object.assign(stage, { call: 'pasture', intent: 'pasture', plot, destination, cue: { ...cue, job } });
        return this.perform(stage);
      }
      const object = this.terrain.find(cue.target);
      if (
        !object ||
        object.type !== cue.kind ||
        object.area !== cue.area ||
        object.shape !== cue.shape ||
        !object.read() ||
        (['icon', 'button'].includes(object.type) && !window.AgentBotPetStage.prototype.canBorrow(object.el))
      ) {
        this.report(cue, false);
        return;
      }
      const stage = new window.AgentBotPetStage(pet);
      Object.assign(stage, { call: 'workshop', intent: 'workshop', object, cue });
      this.perform(stage);
    }
    perform(stage) {
      const { pet, cue } = stage;
      pet.startShow(stage.call, false, stage);
      if (!pet.show) {
        this.report(cue, false);
        return;
      }
      pet.show.directive = cue;
      pet.node.title = 'kaka · ' + cue.label;
      pet.updateHeader();
    }
    async invite(destination) {
      try {
        this.receive(await this.request({ op: 'explore', destination }));
        this.pet.nextPlay = this.pet.clock;
        this.pet.invalidate();
      } catch (e) {
        if (this.pet.abort.signal.aborted) return;
        this.pet.notices.set(null, { title: e.message, label: '', lamp: '#f5bb64' });
        this.pet.showNotices();
      }
    }
    walk() {
      if (this.checking || (this.state.world?.here && this.state.world.here !== this.city)) return;
      const pet = this.pet,
        { index, until, calls } = this.state.outing;
      const stage = new window.AgentBotPetStage(pet);
      stage.intent = this.state.action;
      const registry = window.AgentBotPetBehavior;
      const feasible = (id) => {
        const g = registry.get('skill', id) || registry.get('goal', id);
        return g && (!g.when || g.when(stage));
      };
      const paths = ['stairs', 'files', 'preview', 'rail'].filter((id) => id !== this.last && feasible(id));
      const actual = feasible(calls[index]) ? calls[index] : pet.behavior.pick(paths) || 'scout';
      stage.call = actual;
      pet.startShow(actual, false, stage);
      if (pet.show) {
        pet.show.journeyStep = { op: 'step', index, until, actual };
        pet.updateHeader();
        pet.node.title = this.activityLabel + ' · ' + this.state.reason;
      }
    }
    async completed(show) {
      const durationMs = Math.min(240000, Math.round(show.duration * 1000));
      if (show.directive) {
        const imprint = show.directive.op === 'take' ? this.imprints.take(show) : undefined;
        const pickup = show.directive.job?.op === 'feed' && show.script.steps.find(s => s.id === 'pickFood');
        const pickupMs = pickup ? Math.round((pickup.start + pickup.duration) * 1000) : undefined;
        if (!(await this.report(show.directive, true, imprint, show.struck, durationMs, pickupMs))) imprint?.undo();
        return;
      }
      if (show.journeyStep) {
        this.checking = true;
        this.last = show.journeyStep.actual;
        try {
          const data = await this.request({ ...show.journeyStep, durationMs });
          if (!this.pet.abort.signal.aborted && this.state.outing?.until === show.journeyStep.until) {
            this.receive(data);
          }
        } catch {
          this.next = this.pet.clock + 5;
        } finally {
          this.checking = false;
        }
        return;
      }
      if (show.episode) {
        this.outing = show.episode;
        this.pet.save('agentbot-pet-outing', show.episode, 'sessionStorage');
      }
      const { action, until } = show.errand || {};
      if (!action) {
        if (!this.visitor && this.page && durationMs > 0 && !['tree', 'flower', 'deer', 'fir'].includes(show.name)) {
          this.showSequence = (this.showSequence || 0) + 1;
          await this.request({ op: 'show', name: show.name, durationMs, sequence: this.showSequence })
            .catch(() => {}); // A missed performance must not replay after a page change.
        }
        return;
      }
      const imprint = this.imprints.take(show);
      let credited = false;
      try {
        const revision = this.revision;
        const result = await this.request({ op: 'collect', action, until });
        if (revision !== this.revision || this.pet.abort.signal.aborted) return;
        this.receive(result);
        if (result.applied) {
          credited = true;
          const item = result.life?.pack?.items.at(-1);
          if (item && imprint?.image) this.imprints.pictures.set(item.at,imprint.image);
          this.habitat.gain(action === 'digits' ? '数字拓印' : '图标印章');
        }
      } catch {
        /* Reconcile with the next heartbeat. */
      } finally {
        if (!credited) imprint?.undo();
      }
    }
    outfit(p) {
      const pet = this.pet,
        s = this.state;
      if (!s || pet.drag || pet.quiet || pet.seconds !== undefined) return;
      if (s.sky === 'snow' || s.weather?.feels <= 7 || ['christmas', 'snow'].includes(pet.world.sky?.kind))
        p.body = 'padded';
      else if (p.body === 'padded' && pet.show?.name !== 'snow') p.body = undefined;
      if (
        !pet.show &&
        !pet.route &&
        !p.outfit &&
        !this.resting &&
        !s.night &&
        s.sky === 'sun' &&
        s.weather?.feels >= 30
      )
        p.outfit = 'explorer';
      if (!pet.action && !pet.show && !pet.route) p.beat = (pet.clock / 5) % 1;
      if (this.routine.active && !pet.show && !pet.action && pet.perch?.kind === 'routine' &&
          (!pet.route || s.plan.op === 'carry'))
        return this.routine.dress(p);
      const job = s.christmas?.job;
      if (s.christmas && !this.resting && !pet.show && !pet.route && (job || s.christmas.day >= 24)) {
        p.outfit = job?.dish && job.making ? 'chef' : 'yuletide';
        p.body = 'padded';
        if (p.act === 'festive' && job) {
          const tip = this.decorations.target?.tip;
          if (job.install && tip) {
            const { x, y, size } = pet.position;
            const side = Math.sign(tip.x - x);
            p.grip = { side, x: (tip.x - x) / size, y: (tip.y - y) / size };
            p.bulb = (!s.plan || s.plan.op === 'hang') && ['lights','composer'].includes(job.install.area);
            p.lookX = side * .9;
            p.lookY = 1;
            p.lean = side * (.12 + .08 * Math.sin(pet.clock * 3));
            return;
          }
          p.craft = this.sill.canvas;
          p.tasting = job.dish && !job.making;
          p.lookX = .6;
          p.lookY = .85;
          p.tilt = .09 * Math.sin(pet.clock * 3);
          p.stitch = job.kind === 'stocking' || job.kind === 'coat';
          p.lean = .04 * Math.sin(pet.clock * (p.stitch ? 6 : 3));
        }
      }
      if (p.act === 'eat') {
        p.food = s.yard?.crops.some((c) => c.count) && !s.away ? 'rice' : 'cookie';
        if (s.action === 'tea' || s.weather?.shelter === 'heat') p.food = 'melon';
        p.beat = (p.beat * 3) % 1;
        p.bite = p.beat;
      }
      if (s.action === 'camp' && p.act === 'sleep') p.tent = true;
      if (s.action === 'snowman' && p.act === 'push') {
        p.hands = 1;
        p.lookX = 0.95;
        p.lookY = 0.56;
        p.lean = 0.14 + 0.08 * Math.sin(pet.clock * 4);
      }
    }
    pose() {
      if (!this.state || this.pet.quiet || this.pet.route || this.pet.drag) return;
      if (this.atelier?.busy) return this.atelier.step > 2 ? 'work' : 'sketch';
      if (this.resting) return 'sleep';
      if (this.routine.active) return this.routine.pose();
      const job = this.state.christmas?.job;
      if (job) {
        if (job.install) {
          if (this.pet.perch?.kind !== 'trim') return 'idle';
          return this.state.plan?.op === 'inspect' ? 'lens' : this.state.plan?.op === 'measure' ? 'sketch' : 'festive';
        }
        if (!job.making && job.kind === 'broom') return 'broom';
        if (!job.making && job.kind === 'chimes') return 'music';
        if (!job.making && job.kind === 'coat') return 'joy';
        return 'festive';
      }
      if (this.walking) return 'look';
      return (
        {
          make: 'work',
          work: 'box',
          duty: 'look',
          draw: 'sketch',
          craft: 'work',
          cook: 'work',
          shelter: this.state.weather?.shelter === 'heat' ? 'eat' : 'coffee',
          tea: this.state.weather?.feels >= 30 ? 'eat' : 'coffee',
          music: 'music',
          snowman:
            this.habitat.job === this.state.until && this.pet.clock - this.habitat.start >= 17
              ? 'look'
              : 'push',
          meal: 'eat',
          tend: 'look',
          garden: 'look',
          icons: 'lens',
          digits: 'lens',
        }[this.state.action] || 'idle'
      );
    }
    explore() {
      const pet = this.pet,
        s = this.state;
      if (!s || s.action === 'work' || this.elsewhere || this.visitor || this.submitting || this.atelier?.busy) return;
      if (this.routine.active) return this.routine.settle();
      if (s.action === 'christmas') {
        this.next = pet.clock + 2;
        pet.nextPlay = this.next;
        if (!this.decorations.settle()) this.sill.settle();
        return;
      }
      // A temporary weather effect can arrive between server updates. Keep
      // feeding appointments, but let optional trips wait until it clears.
      const sheltered = window.KakaPiece.air(this).shelter;
      if (sheltered && !['feed','unload'].includes(this.cue?.job?.op) && !['shelter', 'snowman'].includes(s.action)) {
        this.sill.settle();
        return;
      }
      if (
        this.cue &&
        !this.panel.visible &&
        (this.cue.job || ['duty', 'home', 'visit'].includes(s.action)) &&
        Date.now() >= this.terrain.stale
      )
        return this.enact();
      if (pet.clock < this.next) return;
      if (this.habitat.settle() || this.sill.settle() || this.resting) return;
      if (
        ['shelter', 'snowman'].includes(s.action) &&
        pet.perch?.kind !== 'bank' &&
        !pet.large &&
        !this.panel.visible
      ) {
        pet.nextPlay = pet.clock + 2;
        return;
      }
      if (this.walking) return this.walk();
      // A chapter may span hundreds of animation frames and several page visits.
      // Play one excursion per chapter; a page click only changes where the eyes look.
      const key = 'agentbot-pet-outing';
      const episode = s.action + '-' + s.until;
      const brain = pet.behavior;
      this.next =
        pet.clock +
        brain.range(
          ...(pet.prefs.mode === 'super' ? [22, 46] : pet.prefs.mode === 'lively' ? [48, 100] : [95, 180]),
        );
      const done = this.outing === episode || pet.read(key, '', 'sessionStorage') === episode;
      let pool = s.pack?.used ? null : activities[s.action];
      if (s.action === 'garden' && pet.world.due()) pool = ['flower'];
      if (!done && pool) {
        const stage = new window.AgentBotPetStage(pet);
        stage.intent = s.action;
        const feasible = pool.filter((id) => {
          const goal =
            window.AgentBotPetBehavior.get('goal', id) || window.AgentBotPetBehavior.get('environment', id);
          return goal && (!goal.when || goal.when(stage));
        });
        if (feasible.length) {
          const options = feasible.filter((id) => id !== this.last);
          this.last = brain.pick(options.length ? options : feasible);
          pet.startShow(this.last, false, stage);
          if (pet.show) {
            pet.show.episode = episode;
            if (['digits', 'icons'].includes(s.action))
              pet.show.errand = { action: s.action, until: s.until };
            return;
          }
        }
      }
      const tasks = {
        shelter: [s.weather?.shelter === 'heat' ? 'eat' : 'coffee'],
        tea: [s.weather?.feels >= 30 ? 'eat' : 'coffee'],
        music: ['music'],
        visit: ['wave', 'coffee'],
        make: ['work', 'box'],
        draw: ['sketch'],
        craft: ['laptop', 'work'],
        home: ['box', 'broom'],
        cook: ['work'],
        meal: ['eat'],
        icons: ['lens'],
        digits: ['lens'],
      };
      const poses = tasks[s.action];
      if (poses) {
        pet.play(brain.pick(poses), brain.range(4, 8));
        pet.action.routine = true;
      }
    }
  }
  window.AgentBotPetLife = PetLife;
})();
