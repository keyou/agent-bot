(() => {
  const minReadInterval = 30_000;
  const maxStaleAge = 5 * 60_000;
  const lowQuotaThreshold = 15;
  const make = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  };
  const period = minutes => {
    if (!minutes) return '使用额度';
    if (minutes === 10080) return '每周';
    if (minutes % 1440 === 0) return minutes / 1440 + ' 天';
    if (minutes % 60 === 0) return minutes / 60 + ' 小时';
    return minutes + ' 分钟';
  };
  const resetTime = new Intl.DateTimeFormat('zh-CN',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
  const creditNumber = new Intl.NumberFormat('zh-CN',{maximumFractionDigits:2});
  const balance = value => {
    if (value === 'unlimited') return '不限量';
    const amount = Number(value);
    if (amount === 0) return '0';
    if (Math.abs(amount) < 0.01) return amount > 0 ? '< 0.01' : '> -0.01';
    return creditNumber.format(value);
  };

  window.AgentBotWorkspaceQuota = class {
    constructor(sessions) {
      this.sessions = sessions;
      this.controller = new AbortController();
      const root = this.root = make('div','workspace-quota');
      root.hidden = true;
      const list = this.list = make('div','quota-list');
      const panel = this.panel = make('section','quota-panel');
      panel.hidden = true;
      panel.id = 'quota-details';
      panel.setAttribute('aria-label','订阅额度详情');
      root.append(list,panel);
      sessions.app.querySelector('.workspace-status').append(root);
      this.position = () => {
        if (!this.active) return;
        const edge = this.active.toggle.getBoundingClientRect().right;
        const floating = this.active.toggle.closest('.workspace-status-bar.is-floating,.dt-extras');
        const top = floating && Math.min(floating.getBoundingClientRect().bottom+6,window.innerHeight/2);
        panel.style.top = top ? top+'px' : '';
        panel.style.maxHeight = top ? 'calc(100dvh - '+(top+8)+'px)' : '';
        panel.style.right = Math.max(8,Math.min(window.innerWidth-edge,window.innerWidth-panel.offsetWidth-8))+'px';
      };
      root.parentElement.addEventListener('scroll',this.position,{signal:this.controller.signal});
      window.addEventListener('resize',this.position,{signal:this.controller.signal});
      const enter = () => clearTimeout(this.leaveTimer);
      this.leave = () => {
        if (!this.pinned) this.leaveTimer = setTimeout(() => this.close(),180);
      };
      root.addEventListener('pointerenter',enter);
      root.addEventListener('pointerleave',this.leave);
      panel.addEventListener('pointerenter',enter);
      panel.addEventListener('pointerleave',this.leave);
      this.outside = event => {
        if (!root.contains(event.target) && !panel.contains(event.target) && !this.active?.toggle.contains(event.target)) this.close();
      };
      this.escape = event => { if (event.key === 'Escape') this.close(); };
      this.visibility = () => { if (!document.hidden) void this.poll(); };
      document.addEventListener('visibilitychange',this.visibility);
      void this.poll();
    }
    async poll() {
      const {signal} = this.controller;
      if (signal.aborted || document.hidden || this.loading) return;
      clearTimeout(this.timer);
      if (!this.items) {
        this.loading = true;
        try {
          const {agents} = await this.sessions.fetch('/task-agents',{signal});
          if (signal.aborted) return;
          this.items = agents.map(agent => this.createItem(agent));
        } catch { /* Retry discovery after a temporary connection failure. */ }
        finally { this.loading = false; }
      }
      if (signal.aborted) return;
      for (const item of this.items ?? []) void this.refresh(item);
      this.timer = setTimeout(() => this.poll(),60_000);
    }
    createItem({name,title}) {
      const toggle = make('button','quota-toggle');
      toggle.hidden = true;
      toggle.type = 'button';
      toggle.dataset.agent = name;
      toggle.setAttribute('aria-expanded','false');
      toggle.setAttribute('aria-controls',this.panel.id);
      const item = {name,label:title && title !== name ? title + ' (' + name + ')' : name,toggle};
      toggle.addEventListener('pointerenter',event => {
        if (document.documentElement.hasAttribute('data-toolbar-drag')) return;
        if (event.pointerType !== 'touch' && !this.pinned && !this.sessions.pet?.menuAnchor) this.open(item);
      });
      toggle.addEventListener('pointerleave',() => { if (!this.root.contains(toggle)) this.leave(); });
      toggle.onclick = () => {
        if (this.active === item && this.pinned) return this.close();
        this.pinned = true;
        this.open(item);
      };
      return item;
    }
    async refresh(item) {
      const {signal} = this.controller;
      if (signal.aborted || item.pending || Date.now() < item.nextRead) return;
      item.pending = true;
      let quota;
      try {
        ({quota} = await this.sessions.fetch('/agent-quota',{params:{agent:item.name},signal}));
      } catch { /* A single Agent can be unavailable while others still report usage. */ }
      finally { item.pending = false; }
      if (signal.aborted) return;
      const {toggle} = item;
      const now = Date.now();
      if (!quota?.buckets?.length) {
        // Give the first empty response a normal retry. Back off only for Agents that keep returning no quota.
        const neverReported = item.lastSuccessAt == null && item.nextRead != null;
        item.nextRead = now + (neverReported ? 180_000 : minReadInterval);
        if (item.quota && now - item.lastSuccessAt < maxStaleAge) {
          if (!item.stale) {
            item.stale = true;
            toggle.setAttribute('aria-label',toggle.getAttribute('aria-label') + '（上次查询结果）');
            if (this.active === item) this.details(item);
          }
          return;
        }
        if (this.active === item) this.close();
        item.quota = undefined;
        if (toggle.parentNode) {
          toggle.remove();
          this.root.hidden = !this.items.some(other => other.toggle.isConnected);
          this.sessions.app.statusBar.refresh();
          this.position();
        }
        return;
      }
      item.quota = quota;
      item.stale = false;
      item.lastSuccessAt = now;
      item.nextRead = now + minReadInterval;
      const main = quota.buckets.find(bucket => bucket.windows.length) ?? quota.buckets[0];
      const remaining = main.windows.length ? Math.min(...main.windows.map(w => w.remaining)) : undefined;
      const summary = remaining == null ? '积分余额 ' + balance(main.credits) : '订阅额度剩余 ' + remaining + '%';
      toggle.setAttribute('aria-label',item.label + ' ' + summary);
      toggle.toggleAttribute('data-low',remaining != null && remaining < lowQuotaThreshold);
      toggle.style.setProperty('--remaining',(remaining ?? 0) + '%');
      toggle.textContent = remaining != null ? String(Math.round(remaining)) : main.credits === 'unlimited' ? '∞' : '—';
      if (!toggle.parentNode) {
        const next = this.items.slice(this.items.indexOf(item) + 1).find(other => other.toggle.parentNode === this.list);
        this.list.insertBefore(toggle,next?.toggle ?? null);
        toggle.hidden = false;
        this.root.hidden = false;
        this.sessions.app.statusBar.refresh();
        this.position();
      }
      if (this.active === item) this.details(item);
    }
    details({label,quota:{plan,buckets},stale}) {
      const header = make('header');
      header.append(make('strong',null,label + ' · 订阅额度'));
      if (plan) header.append(make('span','quota-plan',plan.replaceAll('_',' ')));
      this.panel.replaceChildren(header);
      if (stale) this.panel.append(make('small',null,'暂时无法更新，显示上次查询结果'));
      for (const bucket of buckets) {
        const group = make('div','quota-group');
        if (bucket.name && buckets.length > 1) group.append(make('strong',null,bucket.name));
        for (const window of bucket.windows) {
          const row = make('div','quota-window');
          const title = make('div','quota-row');
          title.append(make('span',null,period(window.minutes)),make('strong',null,'剩余 ' + window.remaining + '%'));
          const bar = make('div','quota-meter'), fill = make('div');
          fill.style.width = window.remaining + '%';
          bar.toggleAttribute('data-low',window.remaining < lowQuotaThreshold);
          bar.append(fill);
          row.append(title,bar);
          if (window.resetsAt) row.append(make('small',null,resetTime.format(window.resetsAt) + ' 重置'));
          group.append(row);
        }
        if (bucket.credits != null) {
          const credits = make('div','quota-row');
          credits.append(make('span',null,'积分余额'),make('strong',null,balance(bucket.credits)));
          group.append(credits);
        }
        this.panel.append(group);
      }
    }
    open(item) {
      if (!item.quota) return;
      clearTimeout(this.leaveTimer);
      this.active?.toggle.setAttribute('aria-expanded','false');
      this.active = item;
      const anchor = item.toggle.closest('.dt-tools') || this.root;
      if (this.panel.parentElement !== anchor) anchor.append(this.panel);
      this.details(item);
      this.panel.hidden = false;
      this.position();
      item.toggle.setAttribute('aria-expanded','true');
      document.addEventListener('pointerdown',this.outside,true);
      document.addEventListener('focusin',this.outside,true);
      document.addEventListener('keydown',this.escape,true);
      void this.refresh(item);
    }
    close() {
      clearTimeout(this.leaveTimer);
      this.pinned = false;
      this.panel.hidden = true;
      this.active?.toggle.setAttribute('aria-expanded','false');
      this.active = undefined;
      document.removeEventListener('pointerdown',this.outside,true);
      document.removeEventListener('focusin',this.outside,true);
      document.removeEventListener('keydown',this.escape,true);
    }
    dispose() {
      this.controller.abort();
      clearTimeout(this.timer);
      this.close();
      document.removeEventListener('visibilitychange',this.visibility);
      for (const item of this.items ?? []) item.toggle.remove();
      this.panel.remove();
      this.root.remove();
    }
  };
})();
