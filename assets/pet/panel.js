(() => {
  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const button = (text, click, cls) => {
    const b = el('button', cls, text);
    b.type = 'button';
    b.onclick = click;
    return b;
  };
  const weather = { sun: '晴朗', rain: '小雨', snow: '飘雪', cloud: '多云', fog: '薄雾' };
  class PetPanel {
    constructor(life) {
      this.life = life;
    }
    get visible() {
      return !!this.root?.isConnected;
    }
    close() {
      if (!this.root) return;
      const pet = this.life.pet;
      this.root.remove();
      this.root = null;
      if (!pet.abort.signal.aborted) {
        pet.updateHeader();
        pet.invalidate();
        if (this.previous?.isConnected) this.previous.focus({ preventScroll: true });
      }
    }
    async open() {
      if (this.visible) return;
      const pet = this.life.pet,
        app = pet.app;
      pet.clearNotices();
      this.previous = document.activeElement;
      const d = (this.root = el('section', 'pet-room'));
      d.setAttribute('aria-label', 'kaka 设置');
      const head = el('header');
      const close = button('×', () => this.close(), 'pet-room-close');
      close.setAttribute('aria-label', '关闭 kaka 设置');
      head.append(el('strong', '', 'kaka 设置'), close);
      this.content = el('div', 'pet-inside');
      this.note = el('div', 'pet-note');
      this.note.setAttribute('role', 'status');
      d.append(head, this.content, this.note);
      d.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Escape' && !e.isComposing) this.close();
      });
      app.append(d);
      this.life.sill.render();
      close.focus({ preventScroll: true });
      this.content.textContent = '正在读取设置…';
      try {
        const data = await this.life.request({ op: 'open' });
        if (!d.isConnected || d !== this.root) return;
        this.life.pet.syncEffects(data.prefs);
        this.content.replaceChildren();
        const group = el('div', 'pet-settings');
        this.weatherSettings(group);
        if (data.atelier) this.studio(group, data);
        const row = el('label', 'pet-line');
        const input = el('input');
        input.type = 'checkbox';
        input.checked = data.prefs.awareness;
        input.name = 'awareness';
        input.onchange = async () => {
          input.disabled = true;
          this.note.textContent = '';
          try {
            const saved = await this.life.request({ op: 'save', prefs: { awareness: input.checked } });
            if (d.isConnected) this.life.receive(saved);
          } catch (e) {
            input.checked = !input.checked;
            if (d.isConnected) this.note.textContent = e.message;
          } finally {
            input.disabled = false;
          }
        };
        row.append('感知我的工作节奏', input);
        group.append(
          row,
          el('small', '', '在本机统计工作时长和对话次数，让 kaka 适时打招呼。关闭会清除这些统计。'),
        );
        this.content.append(group);
        this.updateWeather(data);
      } catch (e) {
        if (d.isConnected) this.content.textContent = e.message;
      }
    }
    studio(group, { atelier, artists = [], prefs }) {
      const row = el('label', 'pet-line');
      const input = el('input');
      input.type = 'checkbox';
      input.name = 'creations';
      input.checked = atelier.enabled;
      input.disabled = !atelier.agent;
      const status = this.studioStatus = el('small','pet-studio-info');
      input.onchange = async () => {
        input.disabled = true;
        input.dataset.saving = '';
        this.note.textContent = '';
        try {
          const saved = await this.life.request({ op:'save', prefs:{ creations: input.checked } });
          this.life.receive(saved);
        } catch (e) {
          input.checked = !input.checked;
          this.note.textContent = e.message;
        } finally {
          delete input.dataset.saving;
          input.disabled = false;
        }
      };
      row.append('用 App Server 创作新制品',input);
      group.append(row);
      this.syncArtist = null;
      if (artists.length) this.artistPicker(group, artists, prefs);
      group.append(el('small','',artists.length
        ? '每天最多 5 次临时任务，会消耗模型额度。作品由浏览器在独立环境中试画，天气与位置由工作台本地提供。'
        : '配置支持临时任务的 App Server 后即可开启。'),status);
    }
    artistPicker(group, artists, prefs) {
      const box = el('div', 'pet-artist');
      const field = (name, text) => {
        const label = el('label', '', text);
        const select = el('select');
        select.name = name;
        label.append(select);
        box.append(label);
        return select;
      };
      const option = (select, value, text) => {
        const node = el('option', '', text);
        node.value = value;
        select.append(node);
        return node;
      };
      const agent = field('creationAgent', 'Agent');
      const model = field('creationModel', '创作模型');
      const error = el('small', 'pet-catalog-error');
      group.append(box, error);
      const fallback = artists[0];
      option(agent, '', '跟随默认 · ' + fallback.label);
      for (const a of artists) option(agent, a.id, a.label);
      let current, revision = -1, request = 0, saving = false, listedAgent;
      const load = async () => {
        const serial = ++request;
        listedAgent = undefined;
        const selected = current?.agent ? artists.find(a => a.id === current.agent) : fallback;
        agent.parentElement.hidden = artists.length === 1 && !!selected;
        agent.querySelector('[data-missing]')?.remove();
        if (!selected) option(agent, current.agent, current.agent + '（不可用）').dataset.missing = '';
        agent.value = current?.agent || '';
        error.replaceChildren();
        model.replaceChildren();
        model.disabled = true;
        if (!selected) {
          option(model, '', '请重新选择 Agent');
          return;
        }
        const placeholder = '跟随默认' + (selected.defaultModel ? ' · ' + selected.defaultModel : '');
        option(model, '', current?.model || '正在读取模型…');
        let models = [];
        try {
          const data = await this.life.request({ op: 'models', agent: selected.id });
          models = data.models || [];
        } catch {
          // Keep the saved selection and allow resetting it even when discovery fails.
        }
        if (serial !== request || !box.isConnected) return;
        model.replaceChildren();
        option(model, '', placeholder);
        for (const m of models) option(model, m.id, m.label);
        if (current?.model && !models.some(m => m.id === current.model))
          option(model, current.model, current.model + '（未列出）');
        model.value = current?.model || '';
        model.disabled = saving || (!models.length && !current?.model);
        if (models.length) listedAgent = selected.id;
        if (!models.length) {
          error.append('暂时没有可选模型。', button('重新读取', load, 'pet-link'));
        }
      };
      this.syncArtist = (next) => {
        if (!next || saving || next.revision < revision) return;
        revision = next.revision;
        const choice = next.creation ?? null;
        if (current !== undefined && choice?.agent === current?.agent && choice?.model === current?.model) return;
        current = choice;
        if (listedAgent === (choice?.agent || fallback.id) &&
            Array.from(model.options).some(o => o.value === (choice?.model || ''))) {
          agent.value = choice?.agent || '';
          model.value = choice?.model || '';
          model.disabled = false;
        } else load();
      };
      const save = async (choice) => {
        saving = true;
        agent.disabled = model.disabled = true;
        this.note.textContent = '';
        try {
          const data = await this.life.request({ op: 'save', prefs: { creation: choice } });
          saving = false;
          if (box.isConnected) this.syncArtist(data.prefs);
          this.life.receive(data);
        } catch (e) {
          if (box.isConnected) {
            this.note.textContent = e.message;
            load();
          }
        } finally {
          saving = false;
          agent.disabled = false;
        }
      };
      agent.onchange = () => save(agent.value ? { agent: agent.value } : null);
      model.onchange = () => save(model.value
        ? { agent: agent.value || fallback.id, model: model.value }
        : agent.value ? { agent: agent.value } : null);
      this.syncArtist(prefs);
    }
    updateWeather(data) {
      const wip = data.atelier;
      if (wip && this.studioStatus?.isConnected) {
        const toggle = this.content.querySelector('[name="creations"]');
        this.syncArtist?.(data.prefs);
        if (toggle && !toggle.hasAttribute('data-saving')) {
          toggle.disabled = !wip.agent;
          toggle.checked = wip.enabled;
        }
        this.studioStatus.textContent = wip.enabled ?
          wip.detail + (wip.busy ? ' · ' + wip.elapsed + 's · ' + wip.workingWith + '（更改下次生效）' : '') + ' · 今日已用 ' + wip.used + ' / ' + wip.limit : '';
      }
      const s = data.life,
        w = s.weather,
        place = data.climate;
      if (!w?.clock || !this.visible) return;
      const real = w.degrees !== undefined;
      const sky = real
        ? w.label + ' ' + w.degrees + '°C' + (w.source === 'cache' ? '（缓存）' : '')
        : '模拟 · ' + weather[s.sky];
      const set = (node, value) => {
        if (node && node.textContent !== value) node.textContent = value;
      };
      const box = this.climateBox;
      if (!box?.isConnected) return;
      set(box.querySelector('strong'), w.clock.period + ' ' + w.clock.time + ' · ' + sky);
      set(box.querySelector('.pet-place'), place?.name || '跟随工作台时区');
      box.querySelector('input').placeholder = place ? '更换城市' : '输入城市名查看天气';
      const details = [
        real && '体感 ' + w.feels + '°C',
        real && '风速 ' + w.wind + ' km/h',
        w.sunrise && '日出 ' + w.sunrise,
        w.sunset && '日落 ' + w.sunset,
        real && w.updated + ' 更新',
        place?.failed ? '同步失败，稍后自动重试' : place && !real && '正在同步天气…',
      ];
      set(box.querySelector('.pet-conditions'), details.filter(Boolean).join(' · '));
      box.querySelector('.pet-disconnect').hidden = !place;
    }
    weatherSettings(group) {
      const box = (this.climateBox = el('section', 'pet-climate'));
      const head = el('div', 'pet-line');
      const disconnect = button('关闭当地天气', () => change(null), 'pet-link pet-disconnect');
      head.append(el('strong'), disconnect);
      const place = el('div', 'pet-place');
      const form = el('form'),
        input = el('input'),
        results = el('div', 'pet-cities');
      results.setAttribute('aria-live', 'polite');
      input.type = 'search';
      input.autocomplete = 'off';
      input.maxLength = 64;
      input.setAttribute('aria-label', '天气城市');
      const search = el('button', '', '查找');
      search.type = 'submit';
      const locate = button('使用定位', () =>
        request('正在定位…', async () => {
          const { coords } = await new Promise((resolve, reject) =>
            navigator.geolocation.getCurrentPosition(
              resolve,
              () => reject(new Error('无法定位，请手动查找城市。')),
              { timeout: 10000, maximumAge: 300000, enableHighAccuracy: false },
            ),
          );
          const round = (v) => Math.round(v * 10) / 10;
          if (box.isConnected)
            await save({
              name: '当前位置',
              latitude: round(coords.latitude),
              longitude: round(coords.longitude),
            });
        }),
      );
      locate.hidden = !window.isSecureContext || !navigator.geolocation;
      const request = async (message, run) => {
        if (box.hasAttribute('aria-busy')) return;
        box.setAttribute('aria-busy', 'true');
        results.textContent = message;
        for (const control of [input, search, locate, disconnect]) control.disabled = true;
        try {
          await run();
        } catch (error) {
          results.textContent = error.message || '暂时无法同步天气。';
        } finally {
          box.removeAttribute('aria-busy');
          for (const control of [input, search, locate, disconnect]) control.disabled = false;
        }
      };
      const save = async (location) => {
        const data = await this.life.request({ op: 'climate', location });
        if (!box.isConnected) return;
        this.life.receive(data);
        input.value = '';
        results.replaceChildren();
      };
      const change = (location) =>
        request(location ? '正在同步当地天气…' : '正在关闭…', () => save(location));
      form.onsubmit = (event) => {
        event.preventDefault();
        const name = input.value.trim();
        if (!/^[\p{L}\p{M} .’'-]{2,64}$/u.test(name)) {
          results.textContent = '请输入至少两个字的城市名。';
          return;
        }
        request('正在查找城市…', async () => {
          const { cities } = await this.life.request({ op: 'cities', name });
          results.textContent = cities.length ? '选择城市后立即生效' : '没有找到，试试附近的城市或英文名。';
          for (const city of cities) results.append(button(city.name, () => change(city)));
        });
      };
      input.oninput = () => results.replaceChildren();
      form.append(input, search, locate);
      const info = el('small');
      const credit = el('a', '', 'Open-Meteo');
      credit.href = 'https://open-meteo.com/';
      credit.target = '_blank';
      credit.rel = 'noopener noreferrer';
      info.append(
        '查找会向 ',
        credit,
        ' 发送城市名。选定后所有窗口共用当地时间，约每 20 分钟按 0.1° 精度同步天气。',
      );
      box.append(
        head,
        place,
        el('small', 'pet-conditions'),
        form,
        results,
        info,
        this.life.pet.effectControl('weather'),
      );
      group.append(box);
    }
  }
  window.AgentBotPetPanel = PetPanel;
})();
