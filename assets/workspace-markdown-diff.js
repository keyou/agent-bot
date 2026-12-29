// Keep every stripe in the article's gutter, including rows in indented lists
// and horizontally scrolling tables. The rail scrolls with the document.
customElements.define('workspace-markdown-rail',class extends HTMLElement {
  tracks = [];
  connectedCallback() {
    this.resize = new ResizeObserver(() => this.layout());
    this.resize.observe(this.parentElement);
  }
  disconnectedCallback() { this.resize.disconnect(); }

  track(node,color,button,replacement) {
    const band = document.createElement('span');
    band.dataset.color = color;
    band.setAttribute('aria-hidden','true');
    this.append(band);
    if (button) this.append(button);
    this.tracks.push({node,band,button,replacement});
  }

  layout() {
    if (!this.isConnected) return;
    const origin = this.getBoundingClientRect().top;
    const bounds = new Map();
    for (const {node} of this.tracks) {
      const {top,bottom} = node.getBoundingClientRect();
      // A parent item ends where its nested list starts.
      const nested = node.matches('li') && node.querySelector(':scope > :is(ul,ol)');
      const end = nested ? nested.getBoundingClientRect().top : bottom;
      bounds.set(node,{top,end});
    }
    const place = (element,first,last = first) => {
      element.style.top = (first.top-origin)+'px';
      element.style.height = Math.max(0,last.end-first.top)+'px';
    };
    for (const {node,band,button,replacement} of this.tracks) {
      const row = bounds.get(node);
      place(band,row);
      if (button) {
        if (replacement && !node.open) place(button,bounds.get(replacement.first),bounds.get(replacement.last));
        else place(button,row);
      }
    }
  }
});

// Markdown source lines can share one rendered block, or have no visible text at all.
class WorkspaceMarkdownDiff {
  static stream(article) {
    article.classList.add('markdown-diff');
    return {
      layout:article, blocks:[], folds:[],
      sync(stream) {
        const active = [...stream.live].sort((a,b) => a.page.start-b.page.start);
        this.blocks = active.flatMap(slot => slot.diff?.blocks ?? []);
        this.folds = active.flatMap(slot => slot.diff?.folds ?? []);
      },
      get anyOpen() { return this.folds.some(fold => fold.open); },
      toggle() {
        const open = !this.anyOpen;
        for (const fold of this.folds) fold.open = open;
      }
    };
  }

  constructor(article,changes,deleted,refresh) {
    this.blocks = [];
    this.folds = [];
    this.refresh = refresh;
    this.layout = article;
    this.rail = document.createElement('workspace-markdown-rail');
    article.classList.add('markdown-diff');
    if (deleted) {
      const fold = this.removal('已删除文件','D1');
      const previous = document.createElement('div');
      previous.append(...article.childNodes);
      fold.append(previous);
      fold.open = true;
      article.append(fold,this.rail);
      this.blocks.push(fold);
      return;
    }

    // Descendants overwrite their parents, so a changed list item or row does
    // not tint the entire list or table.
    const rows = [];
    for (const block of article.querySelectorAll('[data-source-start][data-source-end]')) {
      if (block.matches('ul,ol,thead,tbody,blockquote') || block.matches('li') && block.firstElementChild?.matches('p')) continue;
      const row = block.matches('table') ? block.querySelector('tr') : block;
      for (let i = Number(block.dataset.sourceStart); i <= Number(block.dataset.sourceEnd); i++) rows[i] = row;
    }
    const following = [];
    const firstChange = changes[0]?.line ?? rows.length;
    for (let i = rows.length-1; i >= firstChange; i--) following[i] = rows[i] ?? following[i+1];
    for (const {line,added,old,removed,previous} of changes) {
      let first, last;
      for (let i = line; i < line+added && i < rows.length; i++) {
        const block = rows[i];
        if (!block) continue;
        first ??= block;
        last = block;
        if (block.dataset.change !== 'edit') block.dataset.change = removed ? 'edit' : 'insert';
      }
      const target = first ?? following[line];
      if (removed) {
        const range = removed === 1 ? old : old+'–'+(old+removed-1);
        const label = (added ? '修改前的内容' : '已删除的内容')+' · 原第 '+range+' 行';
        const fold = this.removal(label,'D'+old,first && {first,last});
        const text = document.createElement('pre');
        text.className = 'markdown-previous';
        text.textContent = previous ?? '删除内容较长，请切换到源码查看。';
        fold.append(text);
        this.insert(article,target,fold);
        this.blocks.push(fold);
      } else if (first) {
        if (!first.id) {
          first.id = 'L'+line;
          this.blocks.push(first);
        }
      } else {
        const spacer = document.createElement('div');
        spacer.className = 'markdown-insert-note';
        spacer.dataset.change = 'insert';
        spacer.dataset.tooltip = '新增 '+added+' 行源码';
        spacer.id = 'L'+line;
        this.insert(article,target,spacer);
        this.blocks.push(spacer);
      }
    }
    for (const block of article.querySelectorAll('[data-change]')) this.rail.track(block,block.dataset.change);
    article.append(this.rail);
  }

  insert(article,target,node) {
    if (!target) { article.append(node); return; }
    if (target.matches('li')) {
      const item = document.createElement('li');
      item.className = 'markdown-diff-placeholder';
      item.setAttribute('role','presentation');
      item.append(node);
      target.before(item);
      return;
    }
    if (target.matches('tr')) {
      const row = document.createElement('tr'), cell = document.createElement('td');
      row.className = 'markdown-diff-placeholder';
      cell.colSpan = Math.max(1,target.children.length);
      cell.append(node);
      row.append(cell);
      target.before(row);
      return;
    }
    target.before(node);
  }

  removal(label,id,replacement) {
    const fold = document.createElement('details'), summary = document.createElement('summary');
    fold.className = 'markdown-removal';
    fold.id = id;
    summary.hidden = true;
    fold.append(summary);
    if (replacement) fold.classList.add('has-replacement');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'comparison-fold';
    button.setAttribute('aria-controls',id);
    button.dataset.tooltip = '';
    button.onclick = () => { fold.open = !fold.open; };
    const sync = () => {
      button.setAttribute('aria-expanded',String(Boolean(fold.open)));
      button.setAttribute('aria-label',(fold.open ? '折叠' : '展开')+label);
    };
    sync();
    this.rail.track(fold,'remove',button,replacement);
    fold.addEventListener('toggle',() => {
      sync();
      if (!this.pending) this.pending = window.requestAnimationFrame(() => {
        this.pending = undefined;
        this.rail.layout();
        this.refresh();
      });
    });
    this.folds.push(fold);
    return fold;
  }

  get anyOpen() { return this.folds.some(fold => fold.open); }
  toggle() {
    const open = !this.anyOpen;
    for (const fold of this.folds) fold.open = open;
  }
}

export { WorkspaceMarkdownDiff };
