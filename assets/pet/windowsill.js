(() => {
  // Only geometry and colours from the local palette belong in the SVG.
  const cottage =
    '<path fill="#975842" d="M33 6h6v14h-6z"/><path fill="#92513b" d="M32 5h8v3h-8z"/>' +
    '<path fill="#ffdf9f" d="M11 18 25 7l15 12v17H11z"/><path fill="#df955d" d="M25 10 40 19v17H29V22Z"/>' +
    '<path fill="#9f5238" d="M5 20 25 3l21 17-3 3L25 9 8 23Z"/>' +
    '<path stroke="#ffb462" stroke-width="2.7" stroke-linejoin="round" fill="#f57749" d="M5 19 25 3l21 16h-6L25 8 11 19Z"/>' +
    '<path fill="#884836" d="M24 36V25a5 5 0 0 1 10 0v11Z"/><circle cx="31" cy="30" r="1" fill="#ffe58d"/>' +
    '<rect class="sill-window" x="14" y="22" width="8" height="9" rx="2" stroke="#bb7b45" stroke-width="1.6" fill="#fff3b3"/>' +
    '<path stroke="#bc804a" d="M18 22v9m-4-4h8"/><path fill="#81bd76" d="M4 36q-1-10 5-5 4-6 7 5m21 0q2-10 6-6 7-3 6 6"/>';
  const art = {
    lantern:
      '<path d="M0 0v-24q0-5 5-5t5 5v3" stroke="#b19469" stroke-width="2.8" fill="none"/><rect class="sill-glow" x="5" y="-21" width="10" height="13" rx="3" fill="#ffe283"/><path d="M4-20h12M5-8h10" stroke-width="2.8" stroke="#be794c"/>',
    bouquet:
      '<path d="M6-2v-20m0 17-6-12m6 13 7-12" stroke="#72ac75" stroke-width="2.5"/><circle cx="6" cy="-21" r="4.7" fill="#ffb6a0"/><circle cx="-1" cy="-16" r="4" fill="#ffdf84"/><circle cx="13" cy="-16" r="4.5" fill="#ee8291"/><path fill="#59b5b0" d="M1 0h10q4-5 0-11H1Q-3-5 1 0Z"/>',
    letter:
      '<g transform="rotate(-12 7 -8)"><rect x="-4" y="-16" width="22" height="15" rx="2" fill="#fff0cf"/><path d="M-3-15 7-7l10-8" fill="#f5d19d" stroke="#c48d67" stroke-width="1.4"/><circle cx="7" cy="-8" r="2.3" fill="#e16a55"/></g>',
  };
  const garland = `<path d="M5 20 25 3l21 17" fill="none" stroke="#f4fcff" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"/>
    <path d="M9 20Q25 11 42 20" stroke="#166146" fill="none" stroke-width="3.5"/>
    <g fill="#ff4856"><circle cx="14" cy="18" r="2"/><circle cx="34" cy="17" r="2"/></g>
    <g fill="#ffdf69" class="sill-glow"><circle cx="9" cy="20" r="1.6"/><circle cx="20" cy="16" r="1.8"/><circle cx="40" cy="19" r="1.6"/></g>
    <circle cx="29" cy="24" r="4" stroke="#147354" fill="none" stroke-width="2.8"/>
    <path fill="#ec4057" d="M25 18l4 1 4-1v4l-4-1-4 1Z"/>
    <path d="M3 36q5-4 12-1t18 0q9-3 23 0l23 1q-32 5-76 0" fill="#e5f6fc"/>
    <path fill="#176556" d="M56 4L46 18h4l-7 8h5l-8 9h32l-8-9h5l-7-8h4Z"/>
    <path fill="#60bc8d" d="M56 5 46 18l9-3-12 11 12-3-15 12 16-4Z"/>
    <path d="M50 17q7 5 12 0m-15 7q9 6 18 0" stroke="#ffcd5e" fill="none" stroke-width="1.5"/>
    <path class="sill-glow" fill="#ffdf69" d="m56 0 2 4 4 .5-3.5 3 .8 4.5L56 10l-4 2 1-4.5-3-3 4-.5Z"/>
    <g fill="#ff5862"><circle cx="53" cy="17" r="1.9"/><circle cx="60" cy="23" r="2"/><circle cx="49" cy="30" r="2.3"/></g>
    <path fill="#d83e44" d="M59 27h12v10H59Z"/><path d="M65 27v10m-6-7h12" stroke="#ffda77" stroke-width="2"/>`;
  function picture(kept, work, festive) {
    const works =
      kept && Object.hasOwn(art, kept.gift)
        ? '<g transform="translate(73 36)">' + art[kept.gift] + '</g>'
        : '';
    return (
      '<svg viewBox="0 0 110 42" aria-hidden="true"><path fill="#729783" d="M1 36q28-4 54-2t52 2q-5 3-48 3T1 36"/>' +
      '<path d="M12 34q-4-16 4-10 3-7 7 10" fill="#85c890"/>' +
      cottage +
      (festive ? garland : '<g transform="translate(41 14) scale(.62)"><path fill="#89c85e" d="M30 25q-15 0-15-12 11-1 15 9 2-14 16-14-1 12-16 17"/><path fill="#e89459" d="M19 23h23l-4 13H23z"/></g>') +
      works +
      (work?.done?.length
        ? '<g transform="translate(96 35)"><path d="M-7-3l1-10 14-2 1 12" fill="#fff4d5"/><path d="M-10-7h21L9 1H-8Z" fill="#ca8856"/><path d="M-9-5h19" stroke="#edb476" stroke-width="2"/><path d="M4-9l5-9" stroke="#e78576" stroke-width="3"/></g>'
        : '') +
      '</svg>'
    );
  }

  class Windowsill {
    constructor(life) {
      this.life = life;
      const pet = life.pet,
        header = pet.headerButton?.parentElement;
      if (!header) return;
      const button = (this.node = document.createElement('button'));
      button.type = 'button';
      button.className = 'pet-sill';
      button.hidden = true;
      button.onclick = async () => {
        life.shelf.toggle();
        const gift = life.state?.gifts?.[0];
        if (!gift || gift.at <= pet.read('agentbot-pet-read', 0)) return;
        if (button.disabled) return;
        button.disabled = true;
        try {
          const data = await life.request({ op: 'keep', at: gift.at });
          pet.save('agentbot-pet-read', gift.at);
          life.receive(data);
          this.render();
        } catch {
          // Leave the gift unopened for a retry.
        } finally {
          button.disabled = false;
        }
      };
      this.scene = document.createElement('span');
      this.words = document.createElement('span');
      button.append(this.scene, this.words);
      const slot = document.createElement('span');
      slot.className = 'pet-sill-slot';
      slot.append(button);
      if (header.closest('.workspace-header')) header.before(slot);
      else header.prepend(slot);
      pet.abort.signal.addEventListener('abort', () => slot.remove(), { once: true });
    }
    render() {
      const { pet, state: s } = this.life;
      if (!this.node) return;
      const newest = s?.gifts?.[0];
      const display = s?.kept || newest;
      this.node.hidden = !s;
      if (this.node.hidden) return;
      const surprise = newest && newest.at > pet.read('agentbot-pet-read', 0);
      const idea = s.wish;
      const job = s.christmas?.job;
      const label = this.life.atelier?.busy ? this.life.creationLabel : pet.show?.directive || job ? this.life.activityLabel : surprise
        ? '给你留了「' + newest.title + '」'
        : s.action === 'make' && idea
          ? '在做「' + idea.title + '」'
          : this.life.activityLabel;
      const detail = surprise
        ? newest.note
        : display
          ? '窗台上的「' + display.title + '」'
          : idea?.why || s.reason;
      this.words.textContent = s.plan && !pet.show && !this.life.visitor && !this.life.atelier?.busy
        ? s.plan.label + (s.plan.unit ? ' ' + s.plan.unit + '/' + s.plan.units : '') : label;
      this.node.dataset.tooltip = '咔咔的家 · ' + label;
      const kit = this.life.shop;
      const next = kit?.remaining?.length ? '还缺' + kit.remaining.join('、') : '材料已备齐';
      this.node.dataset.tooltipDetail = [
        s.plan && !pet.show?.directive ? s.plan.label + (s.plan.unit ? ' · 第 ' + s.plan.unit + ' 组' : '') +
          ' · 工序 ' + s.plan.stage + '/' + s.plan.total : job && job.step + ' · ' + job.half + '/2',
        s.plan?.needs?.length && '用料 · ' + s.plan.needs.join('、') + ' · 今日备用材料剩余 ' + s.plan.reserve + ' 份',
        this.life.atelier?.enabled && this.life.creationDetail,
        surprise ? detail : '拖到这里收起作品，点击查看收纳',
        kit?.facility && '下一项工程 · ' + kit.facility +
          (kit.suppliesNeeded.length ? ' · 还缺' + kit.suppliesNeeded.join('、') : ' · 材料已备齐'),
        !surprise && kit?.projectName && kit.projectName + ' · ' + next,
        s.pack && '随身背包 ' + s.pack.used + '/' + s.pack.capacity +
          (s.pack.used ? ' · ' + s.pack.items.map(i => i.name + ' × ' + i.count).join('、') : ''),
        !surprise && kit?.parts?.length && '零件箱 · ' + kit.parts.join('、'),
      ].filter(Boolean).join('\n');
      this.node.setAttribute('aria-label', '咔咔的家，' + label + (surprise ? '，收下礼物' : '，查看收纳'));
      this.node.setAttribute('aria-expanded', String(!!this.life.shelf?.drawer));
      this.node.toggleAttribute('data-letter', !!surprise);
      this.node.toggleAttribute('data-festive', !!s.christmas);
      const svg = picture(display, idea, s.christmas);
      if (svg !== this.art) {
        this.scene.innerHTML = svg;
        this.art = svg;
      }
      if (this.tool?.id !== job?.id) {
        if (this.canvas) {
          window.KakaCanvas?.reset(this.canvas);
          this.canvas.remove();
          this.canvas = null;
        }
        this.tool = null;
        if (job) {
          this.tool = { ...job, type: 'object', at: s.at, remaining: 86400000, progress: 1, wear: 0,
            art: { version: 3, key: job.kind } };
          this.canvas = document.createElement('canvas');
          this.canvas.hidden = true;
          this.node.prepend(this.canvas);
          this.painted = -Infinity;
        }
      }
    }
    cottage() {
      const icon = this.scene.firstElementChild.cloneNode(true);
      icon.setAttribute('viewBox', '0 0 72 42');
      return icon;
    }
    tick(t) {
      if (!this.tool || !this.canvas?.isConnected || !window.KakaCanvas || t - this.painted < .1) return;
      const { pet } = this.life;
      const copy = this.life.shelf.drawer?.querySelector('.pet-advent canvas');
      if (!copy && (pet.hidden || this.life.visitor || pet.quiet)) return;
      this.painted = t;
      const weather = window.KakaPiece.air(this.life);
      window.KakaPiece.paint(this.canvas, this.life, this.tool, t, {previewWeather: { ...weather, harvesting: true }});
      if (copy) {
        const ctx = copy.getContext('2d');
        ctx.globalCompositeOperation = 'copy';
        ctx.drawImage(this.canvas, 0, 0, copy.width, copy.height);
      }
    }
    spot() {
      if (!this.node || this.node.hidden) return null;
      const r = this.node.getBoundingClientRect();
      if (!r.width || !r.height || r.bottom <= 0 || r.right <= 0 || r.left >= window.innerWidth) return null;
      const slot = r.width < 90 ? 30 : 40;
      const hat = this.life.state?.christmas?.job;
      const cooking = hat?.dish && hat.making;
      return { x: r.left + slot / 2, y: r.top + r.height / 2 + (cooking ? 2 : 0), size: cooking ? slot * .85 : slot };
    }
    settle() {
      const { pet, state, elsewhere } = this.life;
      if (
        !state ||
        this.life.visitor ||
        pet.show ||
        pet.large ||
        pet.quiet ||
        pet.hidden ||
        pet.drag ||
        elsewhere ||
        this.life.walking
      )
        return;
      if (
        !this.node || (state.action === 'shelter' && state.sky === 'rain') ||
        !['nap', 'make', 'garden', 'tend', 'draw', 'home', 'camp', 'cook', 'meal', 'music', 'tea', 'shelter', 'christmas'].includes(
          state.action,
        )
      )
        return;
      if (!pet.perch && !pet.dock && !pet.onHome) return;
      return this.flyTo(this.node, () => this.spot());
    }
    flyTo(el, read) {
      const { pet } = this.life;
      if (pet.perch?.el === el || !pet.position) return;
      const spot = read();
      if (!spot) return;
      const { x, y } = pet.position;
      pet.travel(null, Math.max(0.7, Math.min(2.2, Math.hypot(spot.x - x, spot.y - y) / 520)));
      pet.perch = { el, read, kind: 'sill' };
      pet.nextPlay = pet.clock + (pet.route?.duration || 0) + 0.2;
      pet.suit = null;
      return true;
    }
  }
  window.AgentBotPetWindowsill = Windowsill;
})();
