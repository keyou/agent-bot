import {platform} from '../web/platform/PlatformServices.js';
import { narrowWorkspaceLayout } from '../web/shared/primitives.js';
import { wishButton } from '../web/WorkspaceWishes.js';

(() => {
  const preference = 'agentbot-workspace-status-order';

  window.AgentBotWorkspaceStatusBar = class {
    constructor(app,bar,read,save) {
      this.app = app;
      this.bar = bar;
      this.read = read;
      this.save = save;
      this.nav = app.querySelector('.workspace-nav');
      this.account = app.accountMenu.button;
      const toggle = this.toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'icon-control workspace-status-toggle';
      toggle.append(app.createIcon('ellipsis'));
      toggle.setAttribute('aria-label','工作台状态栏');
      toggle.setAttribute('aria-expanded','false');
      bar.id = 'workspace-status-bar';
      toggle.setAttribute('aria-controls',bar.id);
      bar.setAttribute('role','group');
      bar.setAttribute('aria-label','工作台状态栏');
      bar.classList.add('workspace-status-bar');
      bar.append(app.themeToggle,app.fullscreenToggle,app.querySelector('.toggle-files'));
      this.events = new AbortController();
      const {signal} = this.events;
      app.networkButton.after(wishButton(app, () => {
        this.setOpen(false);
        return this.compact ? this.toggle : this.controls.get('wishes');
      }, signal));
      toggle.addEventListener('click',() => this.setOpen(bar.hidden),{signal});
      window.addEventListener('resize',() => this.layout(),{signal});
      bar.addEventListener('pointerdown',event => this.begin(event),{signal});
      bar.addEventListener('click',event => {
        if (!this.blockClick || !event.detail) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        this.blockClick = false;
      },{capture:true,signal});
      bar.addEventListener('wheel',event => {
        if (this.compact || event.ctrlKey || event.metaKey || event.deltaX || bar.scrollWidth <= bar.clientWidth || event.target.closest('.quota-panel')) return;
        event.preventDefault();
        bar.scrollLeft += event.deltaY;
      },{passive:false,signal});
      window.addEventListener('storage',event => {
        if (event.key === preference || event.key === null) this.refresh();
      },{signal});
      this.layout();
    }
    layout() {
      const compact = !platform.customTitlebar && narrowWorkspaceLayout();
      if (compact === this.compact) return;
      this.end(false);
      this.blockClick = false;
      this.compact = compact;
      this.setOpen(false);
      this.bar.classList.toggle('is-floating',compact);
      if (compact) {
        this.bar.before(this.nav,this.account,this.toggle);
      } else {
        this.toggle.remove();
        this.bar.prepend(this.account);
        this.bar.append(this.nav);
      }
      this.refresh();
    }
    setOpen(open) {
      this.popup?.abort();
      this.toggle.setAttribute('aria-expanded',String(open));
      this.bar.hidden = this.compact && !open;
      this.app.tooltips.dismiss();
      this.app.sessions?.quota?.close();
      const pet = this.app.sessions?.pet;
      if (pet?.menuAnchor && this.bar.contains(pet.menuAnchor)) pet.closeMenu();
      if (!open) return;
      this.popup = new AbortController();
      const {signal} = this.popup;
      const outside = ({target}) => {
        if (this.toggle.contains(target) || this.bar.contains(target) || target.closest?.('.pet-header-menu,.workspace-tooltip')) return;
        this.setOpen(false);
      };
      for (const type of ['pointerdown','focusin']) document.addEventListener(type,outside,{capture:true,signal});
      document.addEventListener('keydown',event => {
        if (event.key !== 'Escape') return;
        this.setOpen(false);
        this.toggle.focus({preventScroll:true});
      },{signal});
    }
    refresh() {
      if (this.drag) {
        this.drag.pending = true;
        return;
      }
      const owner = platform.customTitlebar ? this.app.querySelector('.workspace-header') : this.bar;
      const find = selector => owner.querySelector(selector);
      this.controls = new Map([
        ['account',this.account],
        ['background',find('.pet-background-button')],['weather',find('.pet-sky-button')],['pet',find('.workspace-pet-toggle')],
        ...[...owner.querySelectorAll('.quota-toggle')].map(button => ['quota:'+button.dataset.agent,button]),
        ['network',this.app.networkButton],['wishes',find('.workspace-wishes-toggle')],['panes',this.nav],
        ['theme',find('.toggle-theme')],['fullscreen',find('.toggle-fullscreen')],['files',find('.toggle-files')],
      ]);
      if (platform.customTitlebar) {
        this.desktopLayout?.();
        return;
      }
      const saved = this.read(preference);
      const order = Array.isArray(saved) ? [...new Set(saved.filter(key => typeof key === 'string').map(key => key === 'feedback' ? 'wishes' : key))] : [];
      const network = order.indexOf('network');
      if (network !== -1 && !order.includes('wishes')) order.splice(network+1,0,'wishes');
      // Keep absent controls in the saved order. New Agents join the row as their quotas arrive.
      const defaults = [...this.controls.keys()];
      for (let i=defaults.length-1;i>=0;i--) {
        const key = defaults[i], node = this.controls.get(key);
        if (node && key !== 'panes' && node.dataset.statusKey !== key) node.dataset.statusKey = key;
        if (!order.includes(key)) order.splice(i+1<defaults.length ? order.indexOf(defaults[i+1]) : order.length,0,key);
      }
      this.order = order;
      this.render(order);
    }
    render(order) {
      for (const [key,node] of this.controls) {
        if (!node) continue;
        node.style.order = this.compact && (node === this.nav || node === this.account) ? '' : String(order.indexOf(key)+1);
      }
    }
    begin(event) {
      if (platform.customTitlebar || this.compact || this.drag || event.button !== 0 || event.isPrimary === false) return;
      this.blockClick = false;
      const button = event.target.closest('[data-status-key]');
      if (!button || button.disabled) return;
      const drag = this.drag = {button, pointer:event.pointerId, x:event.clientX, scroll:this.bar.scrollLeft, events:new AbortController()};
      if (event.pointerType === 'touch' && this.bar.scrollWidth > this.bar.clientWidth) drag.holdUntil = event.timeStamp + 250;
      const {signal} = drag.events;
      button.setPointerCapture?.(event.pointerId);
      button.addEventListener('pointermove',move => {
        if (move.pointerId === drag.pointer) this.move(drag,move);
      },{signal});
      button.addEventListener('pointerup',up => {
        if (up.pointerId === drag.pointer) this.end(true);
      },{signal});
      for (const type of ['pointercancel','lostpointercapture']) button.addEventListener(type,() => this.end(false),{signal});
      for (const type of ['blur','resize']) window.addEventListener(type,() => this.end(false),{signal});
      window.addEventListener('keydown',key => {
        if (key.key === 'Escape') this.end(false);
      },{signal});
    }
    move(drag,event) {
      const {button} = drag;
      const dx = event.clientX - drag.x;
      if (!drag.slots) {
        if (!drag.scrolling && Math.abs(dx) < (event.pointerType === 'touch' ? 8 : 5)) return;
        if (drag.scrolling || event.timeStamp < drag.holdUntil) {
          drag.scrolling = true;
          this.bar.scrollLeft = drag.scroll - dx;
          return;
        }
        const slots = [];
        for (const [key,node] of this.controls) {
          const rect = node?.getBoundingClientRect();
          if (rect?.width) slots.push({key,center:rect.left+rect.width/2});
        }
        drag.slots = slots.sort((a,b) => a.center-b.center);
        drag.from = drag.to = slots.findIndex(slot => slot.key === button.dataset.statusKey);
        if (drag.from < 0) return this.end(false);
        drag.left = button.offsetLeft;
        drag.limit = this.bar.scrollWidth - this.bar.clientWidth;
        this.app.tooltips.dismiss();
        this.app.sessions?.quota?.close();
        this.app.sessions?.pet?.closeMenu();
        button.classList.add('is-reordering');
      }
      const {slots,from} = drag;
      if (drag.limit > 0) {
        window.cancelAnimationFrame(drag.frame);
        const bounds = this.bar.getBoundingClientRect();
        const step = event.clientX < bounds.left+16 ? -6 : event.clientX > bounds.right-16 ? 6 : 0;
        const next = Math.max(0,Math.min(drag.limit,this.bar.scrollLeft+step));
        if (next !== this.bar.scrollLeft) {
          this.bar.scrollLeft = next;
          drag.frame = window.requestAnimationFrame(() => this.move(drag,event));
        }
      }
      const center = Math.max(slots[0].center,Math.min(slots.at(-1).center,slots[from].center+dx+this.bar.scrollLeft-drag.scroll));
      let to = 0;
      while (to+1<slots.length && center > (slots[to].center+slots[to+1].center)/2) to++;
      if (to !== drag.to) {
        drag.to = to;
        drag.order = this.order;
        if (to !== from) {
          drag.order = this.order.filter(key => key !== button.dataset.statusKey);
          drag.order.splice(drag.order.indexOf(slots[to].key)+(to>from ? 1 : 0),0,button.dataset.statusKey);
        }
        this.render(drag.order);
      }
      button.style.translate = (drag.left + center - slots[from].center - button.offsetLeft)+'px';
    }
    end(commit) {
      const drag = this.drag;
      if (!drag) return;
      this.drag = undefined;
      drag.events.abort();
      this.blockClick = Boolean(drag.slots || drag.scrolling);
      if (drag.slots) {
        window.cancelAnimationFrame(drag.frame);
        drag.button.classList.remove('is-reordering');
        drag.button.style.removeProperty('translate');
        if (!commit) this.bar.scrollLeft = drag.scroll;
        if (commit && drag.to !== drag.from) this.save(preference,drag.order);
      }
      if (drag.slots || drag.pending) this.refresh();
    }
    dispose() {
      this.end(false);
      this.popup?.abort();
      this.events.abort();
    }
  };
})();
