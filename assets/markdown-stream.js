export function mountMarkdownStream(root, page, options, initial) {
  if (!page?.previous && !page?.next) return;
  if (!customElements.get('markdown-stream')) defineStream();
  const stream = document.createElement('markdown-stream');
  stream.options = options;
  stream.total = page.total;
  stream.scroller = options.scroller ?? document.scrollingElement;
  const first = stream.slotFor(page.start);
  first.append(...root.childNodes);
  stream.append(first);
  stream.attach(first,page,initial);
  root.append(stream);
  return stream;
}

// A slot keeps only its measured height and source position when it leaves the
// window. In particular, don't cache a parsed document or detached DOM per slot.
function defineStream() {
  customElements.define('markdown-stream', class extends HTMLElement {
    live = new Set();
    pending = new Map();

    connectedCallback() {
      if (!this.options) return;
      const root = this.options.scroller ?? null;
      this.sizes = new ResizeObserver(entries => {
        for (const {target,contentRect} of entries) {
          if (!this.live.has(target) || !contentRect.height) continue;
          this.measure(target,contentRect.height);
        }
      });
      this.near = new IntersectionObserver(entries => {
        if (!this.isConnected || !this.getClientRects().length) return;
        for (const {target,isIntersecting} of entries) {
          if (isIntersecting) void this.fill(target);
          else {
            this.pending.get(target)?.abort();
            this.pending.delete(target);
          }
        }
      },{root,rootMargin:'1600px 0px'});
      this.far = new IntersectionObserver(entries => {
        if (!this.isConnected || !this.getClientRects().length) return;
        for (const {target,isIntersecting} of entries) {
          if (!isIntersecting && this.live.has(target)) this.release(target);
        }
      },{root,rootMargin:'3600px 0px'});
      for (const slot of this.children) {
        this.near.observe(slot);
        if (this.live.has(slot)) this.watch(slot);
      }
    }

    disconnectedCallback() {
      this.near?.disconnect();
      this.far?.disconnect();
      this.sizes?.disconnect();
      for (const request of this.pending.values()) request.abort();
      this.pending.clear();
    }

    slotFor(line) {
      const slot = document.createElement('div');
      slot.dataset.mdLine = String(line);
      return slot;
    }

    attach(slot,page,data) {
      slot.page = page;
      this.live.add(slot);
      this.options.decorate?.(slot,data);
      if (page.previous && !slot.previousElementSibling) {
        const previous = this.slotFor(page.previous);
        slot.before(previous);
        this.near?.observe(previous);
      }
      if (page.next && !slot.nextElementSibling) {
        const next = this.slotFor(page.next);
        slot.after(next);
        this.near?.observe(next);
      }
    }

    watch(slot) {
      this.far.observe(slot);
      this.sizes.observe(slot);
    }

    measure(slot,height) {
      const previous = slot.measured;
      slot.measured = height;
      if (previous === height && slot.blocks) return;
      const origin = slot.getBoundingClientRect().top;
      const inset = (this.options.scroller?.getBoundingClientRect().top ?? 0) - origin;
      if (previous !== undefined && previous !== height && inset > 0) {
        // A late image can grow inside the segment being read. Keep the first
        // visible block fixed, not just the top of the segment.
        const anchor = slot.blocks?.find(block => block.bottom > inset && block.node.parentNode === slot);
        const shift = anchor ? anchor.node.getBoundingClientRect().top - origin - anchor.top
          : previous <= inset + 1 ? height - previous : 0;
        if (shift) this.scroller.scrollTop += shift;
      }
      // Read geometry only on resize, never on scroll. Source rows are fixed height.
      slot.blocks = this.parentElement.matches('code') ? [] : Array.from(slot.children,node => {
        const {top,bottom} = node.getBoundingClientRect();
        return {node,top:top-origin,bottom:bottom-origin};
      });
    }

    release(slot) {
      const height = slot.getBoundingClientRect().height;
      if (!height) return;
      this.far.unobserve(slot);
      this.sizes.unobserve(slot);
      this.live.delete(slot);
      slot.style.height = height + 'px';
      slot.measured = height;
      slot.replaceChildren();
      slot.blocks = undefined;
      slot.diff = undefined;
      this.options.changed?.(this);
    }

    async fill(slot) {
      if (this.live.has(slot) || this.pending.has(slot) || slot.firstChild) return;
      const controller = new AbortController();
      this.pending.set(slot,controller);
      const line = Number(slot.dataset.mdLine);
      try {
        const data = await this.options.load(line,controller);
        if (controller.signal.aborted || !this.isConnected) return;
        const page = data.document.page;
        if (page?.start !== line || page.total !== this.total) throw new Error('文件已变化，请刷新预览');
        const template = document.createElement('template');
        template.innerHTML = this.options.render(data.document);
        const body = template.content.querySelector(data.document.kind === 'source' ? 'pre.code > code' : '.markdown-body');
        const before = slot.getBoundingClientRect();
        const following = !slot.previousElementSibling && !slot.page && slot.nextElementSibling;
        const oldTop = following && following.getBoundingClientRect().top;
        slot.measured = before.height;
        slot.style.height = '';
        slot.replaceChildren(...body.childNodes);
        this.attach(slot,page,data);
        const height = slot.getBoundingClientRect().height;
        if (following) {
          // The first backward fetch extends the known range, not a measured gap.
          this.scroller.scrollTop += following.getBoundingClientRect().top - oldTop;
          slot.measured = height;
        } else this.measure(slot,height);
        this.watch(slot);
        this.options.changed?.(this);
        if (slot.querySelector('[data-diagram]')) window.agentBotDiagrams?.scan();
      } catch (error) {
        if (controller.signal.aborted) return;
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'markdown-stream-retry';
        retry.textContent = '加载失败，点击重试';
        retry.title = error.message;
        retry.onclick = () => { retry.remove(); void this.fill(slot); };
        slot.replaceChildren(retry);
      } finally {
        if (this.pending.get(slot) === controller) this.pending.delete(slot);
      }
    }
  });
}
