function comparisonFold(gutter, toggle) {
  const mark = document.createElement('span'), button = document.createElement('button');
  mark.className = 'comparison-mark';
  button.type = 'button';
  button.className = 'comparison-fold';
  mark.append(button); gutter.append(mark);
  button.onclick = event => { event.stopPropagation(); toggle(); };
  return {mark,button};
}

function positionFold({mark,button},start,end,open,visibleRows) {
  const label = (open?'收起':'展开')+' '+(end-start+1)+' 行删除代码 · 修改前第 '+start+(end === start?'':'–'+end)+' 行';
  button.dataset.tooltip = label;
  button.setAttribute('aria-label',label);
  button.setAttribute('aria-expanded',String(open));
  mark.style.setProperty('--fold-rows',String(visibleRows));
}

function trackFoldHover(layout) {
  let active;
  const show = button => {
    if (active === button) return;
    active?.classList.remove('block-hover');
    active = button;
    active?.classList.add('block-hover');
  };
  layout.addEventListener('pointerover',event => {
    if (event.pointerType === 'touch') return;
    const row = event.target.closest('.line');
    show((row?.codeLine ?? row)?.foldButton);
  });
  layout.addEventListener('pointerleave',() => show());
}

// Both views use the same ordered Git rows. Expanded rows keep their own
// version's line numbers in the shared gutter.
class WorkspaceComparison {
  constructor(code,gutter,tab,onChange) {
    this.code = code;
    this.gutter = gutter;
    this.layout = gutter.parentElement;
    this.rows = [...code.querySelectorAll('.line')];
    this.groups = [];
    this.onChange = onChange;
    this.layout.classList.add('workspace-comparison');
    let group;
    for (const row of this.rows) {
      row.querySelector('.diff-marker')?.remove();
      const side = row.classList.contains('diff-deletion') ? 'before'
        : row.classList.contains('diff-addition') ? 'after' : undefined;
      if (!side) { group = undefined; continue; }
      if (!group) {
        group = {first:row,before:[],after:[]};
        const target = group;
        Object.assign(group,comparisonFold(gutter,() => this.toggle(target)));
        this.groups.push(group);
      }
      group[side].push(row);
      row.comparisonGroup = group;
      row.foldButton = group.button;
    }
    this.foldOverrides = tab.foldOverrides ??= new Map();
    this.folds = this.groups.filter(group => group.before.length);
    if (this.folds.length) trackFoldHover(this.layout);
    for (const group of this.groups) {
      group.mark.hidden = !group.before.length;
      if (group.before.length) group.key = group.before[0].id+'-'+group.before.at(-1).id;
      for (const row of group.before) row.dataset.change = row.gutterLine.dataset.change = 'remove';
      for (const row of group.after) row.dataset.change = row.gutterLine.dataset.change = group.before.length ? 'edit' : 'insert';
    }
    this.apply(tab);
  }
  apply(tab, preservePosition = false) {
    const initial = tab.foldDefault ?? (tab.kind === 'diff');
    if (this.foldDefault === initial) return;
    let changed = this.foldDefault === undefined;
    this.foldDefault = initial;
    for (const group of this.folds) {
      const open = this.foldOverrides.get(group.key) ?? initial;
      changed ||= group.open !== open;
      group.open = open;
    }
    if (!changed) return;
    if (preservePosition) this.onChange(undefined,() => this.arrange());
    else this.arrange();
  }
  arrange() {
    const first = new Map();
    this.anyOpen = false;
    for (const group of this.folds) {
      const items = group.before, open = group.open;
      first.set(items[0],group);
      this.anyOpen ||= open;
      for (const row of items) row.hidden = row.gutterLine.hidden = !open;
      positionFold(group,Number(items[0].id.slice(1)),Number(items.at(-1).id.slice(1)),open,open ? items.length : 0);
    }
    let index = 0, page, count = 0;
    const finish = () => {
      if (!page) return;
      for (const section of [page,page.firstElementChild.gutterLine.parentElement]) {
        section.hidden = count === 0;
        section.style.setProperty('--preview-row-count',String(count));
      }
    };
    for (const row of this.rows) {
      if (row.parentElement !== page && row.parentElement.classList.contains('workspace-code-page')) {
        finish(); page = row.parentElement; count = 0;
      }
      const group = first.get(row);
      if (group) group.mark.style.setProperty('--fold-start',String(index));
      row.previewIndex = index;
      if (!row.hidden) { index++; count++; }
    }
    finish();
  }
  toggle(group, remember = true) {
    this.onChange(group,() => {
      const open = group ? !group.open : !this.anyOpen;
      for (const item of group?[group]:this.folds) {
        item.open = open;
        if (remember) this.foldOverrides.set(item.key,open);
      }
      this.arrange();
    });
  }
  reveal(row) {
    if (row?.hidden && row.comparisonGroup) this.toggle(row.comparisonGroup,false);
  }
  anchor(row) {
    if (!row.hidden) return row;
    return row.comparisonGroup.after[0] ?? row.comparisonGroup.mark;
  }
}

// A window contains only visible rows. Keep navigation and folds in whole-file coordinates.
class WorkspacePagedComparison {
  constructor(code,gutter,data,tab,onChange) {
    this.code = code;
    this.tab = tab;
    this.onChange = onChange;
    this.layout = gutter.parentElement;
    this.layout.classList.add('workspace-comparison','workspace-paged-comparison');
    this.rows = [...code.querySelectorAll('.line')];
    const {contextStart:first,contextEnd:last,total} = data.sourceRange;
    let index = first-1;
    for (const row of this.rows) {
      row.previewIndex = index++;
      row.querySelector('.diff-marker')?.remove();
      const kind = row.classList.contains('diff-deletion') ? 'remove' : row.classList.contains('diff-replacement') ? 'edit'
        : row.classList.contains('diff-addition') ? 'insert' : undefined;
      if (kind) row.dataset.change = row.gutterLine.dataset.change = kind;
    }
    this.blocks = data.diffWindow.blocks.map(([old,removed,line,added,start,visible]) => {
      const id = visible || !added ? 'D'+old : 'L'+line;
      const block = {old,removed,line,added,id,visible,previewIndex:start-1,hidden:!visible && !added};
      if (removed && (visible ? start+visible > first : start >= first) && (start <= last || start === total+1 && last === total)) {
        Object.assign(block,comparisonFold(gutter,() => this.toggle(block)));
        const top = Math.max(start,first);
        const end = Math.min(start+visible+added,last+1);
        for (let i = top; i < end; i++) this.rows[i-first].foldButton = block.button;
        block.mark.style.setProperty('--fold-start',String(top-first));
        positionFold(block,old,old+removed-1,Boolean(visible),Math.max(0,Math.min(start+visible,last+1)-top));
      }
      return block;
    });
    this.folds = this.blocks.filter(block => block.removed);
    if (this.folds.length) trackFoldHover(this.layout);
    this.anyOpen = this.folds.some(block => block.visible);
  }
  deletion(id) {
    if (!id?.startsWith('D')) return;
    const number = Number(id.slice(1));
    return this.folds.find(block => number >= block.old && number < block.old+block.removed);
  }
  lineOf(id) {
    if (!/^[LD]\d+$/u.test(id)) return;
    const number = Number(id.slice(1)), old = id.startsWith('D');
    let offset = 0;
    for (const block of this.blocks) {
      if ((old ? block.old : block.line) > number) break;
      if (old && number < block.old+block.removed) return block.previewIndex+1+(block.visible ? number-block.old : 0);
      offset = block.previewIndex+1+block.visible+(old ? block.added-block.old-block.removed : -block.line);
    }
    return number+offset;
  }
  toggle(block) {
    const tab = this.tab;
    if (block) {
      (tab.diffOverrides ??= new Map()).set(block.old,!block.visible);
      tab.diffReveals?.delete(block.old);
    } else {
      tab.diffOpen = !this.anyOpen;
      tab.diffOverrides = tab.diffReveals = undefined;
    }
    this.onChange(block);
  }
}

export { comparisonFold, positionFold, trackFoldHover, WorkspaceComparison, WorkspacePagedComparison };
