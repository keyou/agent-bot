// Keep references to surfaces, not their screen coordinates. Only the selected surfaces
// need to be read while a show is playing.
(() => {
  const {min,max,abs,hypot}=Math;
  const distance=(a,b)=>hypot(a.x-b.x,a.y-b.y);
  const visible=(el,x,y)=>{
    if (x<1 || x>=window.innerWidth || y<1 || y>=window.innerHeight) return false;
    const top=document.elementFromPoint?.(x,y);
    return !top || el.contains(top) || top.contains(el) || top.closest('.workspace-pet,.pet-menu,.pet-bubble');
  };
  function blocked(x,y) {
    const hit=document.elementFromPoint?.(x,y);
    return Boolean(hit?.closest('input,textarea,select,[contenteditable=true],a,button:not(.session-task,.workspace-pet),.session-task-controls,.session-task-header,.workspace-header,.session-chat-header,dialog'));
  }
  // Range rectangles include the font's space above the ink. Approximate the
  // cap line from the live run height without measuring glyphs on every frame.
  function textFloor(r) {
    return r.top+min(6,Math.round(r.height/6));
  }
  // The controls and the timing label share a flex row, but the space
  // between them is not a platform. Measure each group on its own line.
  const chatRows='.session-answer-actions,.session-answer-timing,.session-execution>summary,.session-tool>summary,.session-thinking-heading';
  function chatLine(el) {
    const box=el.getBoundingClientRect();
    if (!box.width || !box.height || box.bottom<0 || box.top>window.innerHeight) return null;
    const parts=el.matches('.session-answer-actions') ? el.querySelectorAll('.session-answer-action svg') :
      el.matches('.session-answer-timing') ? el.children :
      el.querySelectorAll('svg,.session-execution-title,.session-execution-badge');
    const range=document.createRange();
    let line;
    for (const part of parts) {
      const icon=part.localName==='svg';
      if (!icon && !part.textContent.trim()) continue;
      const bounds=part.getBoundingClientRect();
      if (!bounds.width || !bounds.height) continue;
      range.selectNodeContents(part);
      const r=range.getBoundingClientRect?.() ?? bounds;
      const left=max(box.left,bounds.left,r.left),right=min(box.right,bounds.right,r.right);
      const top=icon?r.top:textFloor(r)+.5,bottom=min(bounds.bottom,r.bottom);
      if (right<=left || top>=bottom) continue;
      if (!line) line={left,right,top,bottom};
      else if (top<line.bottom && bottom>line.top) {
        line.left=min(line.left,left);line.right=max(line.right,right);
        // Touch even the shorter icons. A taller neighbour must not lift the whole row.
        line.top=max(line.top,top);line.bottom=max(line.bottom,bottom);
      }
    }
    return line && {...line,width:line.right-line.left,height:line.bottom-line.top};
  }
  function lineRects(el) {
    const box=el.getBoundingClientRect();
    if (!box.width || box.bottom<0 || box.top>window.innerHeight) return [];
    if (!document.createRange) return [box];
    const range=document.createRange();
    range.selectNodeContents(el);
    if (!range.getClientRects) return [box];
    const lines=[];
    for (const part of range.getClientRects()) {
      if (part.width<1 || part.height<5 || part.height>46) continue;
      const left=max(box.left,part.left),right=min(box.right,part.right);
      if (right<=left) continue;
      const prev=lines.at(-1);
      if (prev && abs(part.top-prev.top)<5) {
        prev.left=min(prev.left,left);prev.right=max(prev.right,right);
        if (part.top<prev.top) {prev.top=part.top;prev.height=part.height;}
      } else lines.push({left,right,top:part.top,height:part.height});
    }
    return lines;
  }
  function ledge(el,kind,fraction,size,index=0) {
    return {el,kind,index,hookEdge:kind==='text'||kind==='chatLine'?'text':'top',read(lines){
      if (!el.isConnected) return null;
      const r=kind==='text'?(lines || lineRects(el))[index]:kind==='chatLine'?chatLine(el):el.getBoundingClientRect();
      if (!r || r.right-r.left<12) return null;
      const x=r.left+(r.right-r.left)*fraction;
      const y=(kind==='text'?textFloor(r):r.top)-size*.455;
      if (x<size*.46 || x>window.innerWidth-size*.46 || y<size*.48 || y>window.innerHeight-size*.45) return null;
      if (blocked(x,y) || blocked(x,y-size*.3)) return null;
      return visible(el,x,r.top+min(6,r.height*.5)) ? {x,y,size}:null;
    }};
  }
  function center(el) {
    return {el,read(){
      if (!el.isConnected) return null;
      const r=el.getBoundingClientRect(), x=r.left+min(32,r.width*.5), y=r.top+r.height*.5;
      return r.width && r.height && visible(el,x,y) ? {x,y}:null;
    }};
  }
  const floor=fraction=>({kind:'floor',read:()=>({x:window.innerWidth*fraction,y:window.innerHeight-22,size:46})});
  // File rows are controls or selectable code. Use the whitespace after the actual
  // label, never the gutter, status badges or the full width of a flex cell.
  function fileSpot(pane,el,kind) {
    const range=document.createRange();
    range.selectNodeContents(el);
    const listing=kind==='files',size=listing?28:32;
    const row=el.closest(listing?'summary,button':'.line') || el;
    return {kind,el,pane,read(){
      if (!el.isConnected || !pane.contains(el) || range.startContainer!==el) return null;
      const bounds=pane.getBoundingClientRect(),cell=el.getBoundingClientRect();
      const text=range.getBoundingClientRect();
      if (!text.width || !text.height || !cell.width || text.height>42) return null;
      const left=max(bounds.left,0),right=min(bounds.right,window.innerWidth);
      const x=text.right+size*.64,mid=text.top+text.height*.5;
      const y=listing?mid:textFloor(text)-size*.455;
      if (x-size*.5<left || x+size*.5>right-6 || (listing && x+size*.5>cell.right) ||
          y-size*.5<max(bounds.top,0) || y+size*.5>min(bounds.bottom,window.innerHeight)) return null;
      return visible(row,max(left+1,text.right-2),mid) && visible(row,x,mid)?{x,y,size}:null;
    }};
  }
  // Probe a bounded number of screen positions, including after a deep scroll.
  // A source window can contain thousands of rows and only a few are on screen.
  function fileRows(pane,kind,points) {
    const refs=[];
    if (!pane?.isConnected || !document.elementFromPoint || !document.createRange) return refs;
    const box=pane.getBoundingClientRect(),top=max(0,box.top),bottom=min(window.innerHeight,box.bottom);
    if (box.width<52 || bottom-top<30) return refs;
    const x=box.left+box.width*.6,seen=new Set(),listing=kind==='files';
    for (let y=top+14;y<bottom;y+=max(16,(bottom-top)/32)) {
      const hit=document.elementFromPoint(x,y);
      if (!hit || !pane.contains(hit)) continue;
      const el=listing
        ? hit.closest('summary,.tree-file,.change-file')?.querySelector('.tree-file-name,.tree-directory-name')
        : hit.closest('.line')?.querySelector('.line-text,.diff-text') ||
          hit.closest('.markdown-body :is(p,h1,h2,h3,h4,li)');
      if (!el || seen.has(el)) continue;
      seen.add(el);
      const ref=fileSpot(pane,el,kind);
      const pt=ref.read();
      if (pt) {points.set(ref,pt);refs.push(ref);}
    }
    return refs;
  }
  function area(ref) {
    if (ref.pane) return ref.kind;
    if (ref.el?.closest('.workspace-header')) return 'header';
    if (ref.el?.closest('.file-navigation,.git-graph-commit')) return 'files';
    if (ref.el?.closest('.content-body')) return 'preview';
    if (ref.el?.closest('.file-tab')) return 'tabs';
    if (ref.el?.closest('.session-composer,.session-composer-actions')) return 'composer';
    if (ref.el?.closest('.session-task,.session-project,workspace-task-list')) return 'tasks';
    if (ref.el?.closest('workspace-files')) return 'tools';
    return 'chat';
  }
  // Short steps may cross text, but prefer a clear patch when stopping to play or rest.
  function clearAbove(ref) {
    const p=ref.read();
    if (!p) return false;
    const glyph=document.elementFromPoint?.(p.x,p.y)?.closest('.session-project-title,.session-task-title,.session-task-subtitle-text,.markdown-body p,.session-message-text');
    return !glyph || !lineRects(glyph).some(r=>r.right>p.x-p.size*.4 && r.left<p.x+p.size*.4 &&
      textFloor(r)<p.y+p.size*.42 && r.top+r.height>p.y-p.size*.48);
  }
  // Exclusions protect private or busy UI. New panels do not have to register
  // their controls or text. The inventory lives for one planning pass only.
  const excluded='[hidden],[inert],[contenteditable],[disabled],[aria-disabled=true],input,textarea,select,dialog,script,style,template,iframe,canvas,[role=textbox],[role=dialog],[role=menu],[role=tooltip],.xterm,.workspace-pet,.pet-room,.pet-sill,.pet-piece,.pet-storage,.pet-menu,.pet-bubble,.session-pending-output,.line-number,.diff-sign';
  const control='button,a,summary,[role=button],[role=tab]';
  const glyph=/^(?:\p{Extended_Pictographic}|\p{Symbol}|[+×−])\uFE0F?$/u;
  function busy(el) {
    const button=el.closest(control);
    return !!(el.closest(excluded) || button?.matches(':hover,:focus-within,:disabled'));
  }
  // Large feeds and file views may have thousands of siblings. Find the direct
  // children under the viewport rather than measuring every offscreen child.
  function children(el,r) {
    if (el.childNodes.length<=64 || !document.elementFromPoint) return el.childNodes;
    const rows=new Set(),top=max(0,r.top),bottom=min(window.innerHeight,r.bottom);
    for (let y=top+6;y<bottom;y+=max(14,(bottom-top)/36)) {
      const hit=document.elementFromPoint(r.left+r.width*.48,y);
      if (!hit || hit===el || !el.contains(hit)) continue;
      let row=hit;
      while (row.parentElement!==el) row=row.parentElement;
      rows.add(row);
    }
    return rows.size?rows:Array.from(el.childNodes).slice(0,64);
  }
  function discover(pet) {
    const text=new Map(),art=[],buttons=[],ports=[],rails=[],queue=[pet.app];
    const {session}=pet;
    const writing=session.input?.value || session.composing || session.composer?.hasAttribute('data-attachments-selected');
    // Breadth first so a deep code pane cannot starve the rest of the page.
    for (let i=0;i<queue.length && i<1600;i++) {
      const el=queue[i];
      if (el.matches(excluded) || (writing && el===session.composer)) continue;
      const r=el.getBoundingClientRect();
      if (el!==pet.app) {
        if (r.width && r.height) {
          if (r.bottom<0 || r.right<0 || r.top>window.innerHeight || r.left>window.innerWidth) continue;
        } else if (el.checkVisibility && window.getComputedStyle(el).display!=='contents') continue;
      }
      if (el.matches('[role=separator]') && r.width>0 && r.width<=24 && r.height>130) rails.push(el);
      if (el.matches(control) && r.width>=16 && r.width<=160 && r.height>=16 && r.height<=60 && !busy(el)) ports.push(el);
      if (el.localName==='button' && r.width<=90 && r.height<=48) buttons.push(el);
      if (el.localName==='svg' || el.localName==='img' || (!el.childElementCount && glyph.test(el.textContent.trim()))) {
        if (r.width>=10 && r.width<=44 && r.height>=10 && r.height<=44 &&
          r.left>=4 && r.right<=window.innerWidth-4 && r.top>=4 && r.bottom<=window.innerHeight-5) art.push(el);
        continue;
      }
      for (const node of children(el,r)) {
        if (node.nodeType===1) queue.push(node);
        if (node.nodeType!==3 || !node.data.slice(0,256).trim()) continue;
        const region=area({el});
        if (!text.has(region)) text.set(region,[]);
        text.get(region).push(node);
      }
    }
    return {text,art,buttons,ports,rails};
  }
  const surfaces=new Map();
  // Temporary sidebars should not move the scenery attached to the underlying panes.
  const floatingPanels='[data-task-overlay] workspace-task-list,[data-task-overlay] .workspace-separator[data-panel=sidebar],workspace-files[data-explorer-preview] .file-explorer';
  class PetStage {
    static readWorkspace(pet,read) {
      const preview=pet.session?.imageViewer;
      return preview ? preview.readWorkspace(read) : read();
    }
    static textFloor = textFloor;
    static chatLine = chatLine;
    static chatRows = chatRows;
    static inFloatingPanel(el) {
      return !!el?.closest(floatingPanels);
    }
    static floatingBounds(app) {
      const panels=[];
      // Use the final footprint even while the panel is sliding into view.
      const add=(el,rightAligned)=>{
        if (!el?.isConnected) return;
        const {top,bottom,width}=el.getBoundingClientRect();
        if (!width || bottom<=top) return;
        const host=el.parentElement.getBoundingClientRect();
        const left=rightAligned ? host.right-width : host.left;
        panels.push({el,left,right:left+width,top,bottom});
      };
      if (app.dataset?.taskSidebar==='preview') add(app.taskSidebar,false);
      const files=app.filesPanel;
      if (files?.hasAttribute?.('data-explorer-preview')) add(files.explorerPane,true);
      return panels;
    }
    static coveredByPanel(panels,x,y,width,height) {
      return panels.some(p=>x+width/2>p.left && x-width/2<p.right && y+height/2>p.top && y-height/2<p.bottom);
    }
    static sceneryElementAt(x,y) {
      const hit=document.elementFromPoint?.(x,y);
      if (!PetStage.inFloatingPanel(hit)) return hit;
      return document.elementsFromPoint?.(x,y).find(el=>!PetStage.inFloatingPanel(el));
    }
    static isEditor(el) {
      return el?.isContentEditable || el?.matches?.('textarea,input,[contenteditable=true]');
    }
    static pageSelection() {
      const selection=window.getSelection();
      return selection?.isCollapsed===false && !PetStage.isEditor(document.activeElement) ? selection : null;
    }
    // Walkable space includes clearings and margins. Only a visible lip or
    // a character directly under the hook can take its weight.
    static supportsHook(ref,point) {
      const {el,hookEdge}=ref;
      if (!hookEdge || !point || !el?.isConnected) return false;
      const {x,size}=point, y=point.y+size*.455;
      const r=el.getBoundingClientRect();
      if (!r.height || x<r.left || x>=r.right || x<1 || x>=window.innerWidth ||
          y<1 || y>=window.innerHeight) return false;
      const probe=y+(hookEdge==='bottom'?-1:1);
      if (document.elementFromPoint) {
        let hit=document.elementFromPoint(x,probe);
        if (hit?.closest('.workspace-pet')) hit=document.elementsFromPoint?.(x,probe)
          .find(node=>!node.closest('.workspace-pet'));
        if (!hit || !el.contains(hit)) return false;
      }
      if (hookEdge!=='text') {
        if (abs(y-r[hookEdge])>1) return false;
        const style=window.getComputedStyle(el);
        const border=hookEdge==='top'?style.borderTopWidth:style.borderBottomWidth;
        return parseFloat(border)>0 || !style.backgroundColor ||
          !['transparent','rgba(0, 0, 0, 0)'].includes(style.backgroundColor) ||
          el.matches('svg,img,input,textarea');
      }
      const caret=document.caretPositionFromPoint?.(x,probe) ?? document.caretRangeFromPoint?.(x,probe);
      const node=caret?.offsetNode ?? caret?.startContainer;
      if (node?.nodeType!==3 || !el.contains(node)) return false;
      const offset=caret.offset ?? caret.startOffset, range=document.createRange();
      for (const i of [offset,offset-1]) {
        if (!node.data[i]?.trim()) continue;
        range.setStart(node,i);range.setEnd(node,i+1);
        const glyph=range.getBoundingClientRect();
        if (glyph.width && x>=glyph.left && x<=glyph.right && abs(textFloor(glyph)-y)<=3) return true;
      }
      return false;
    }
    static hookPlan(from,ref,to=ref.read()) {
      const plan=window.KakaPhysics.grapplePlan(from,to);
      return plan && PetStage.supportsHook(ref,to) ? plan : null;
    }
    static discover(pet) {return discover(pet);}
    static region(el) {return area({el});}
    static registerSurface(kind,selector,{size=39,limit=36}={}) {
      if (surfaces.has(kind)) throw new Error('Duplicate pet surface '+kind);
      surfaces.set(kind,{selector,size,limit});
    }
    constructor(pet) {
      const random=pet.behavior.random;
      this.pet=pet;
      const app=pet.app;
      const all=selector=>[...app.querySelectorAll(selector)];
      const present=ref=>ref.read();
      this.shelves=[];
      this.runs=[];
      this.scene=discover(pet);
      for (const [region,nodes] of this.scene.text) {
        if (region==='preview' || region==='files') continue;
        const elements=new Set(nodes.map(node=>node.parentElement));
        const rows=[];
        for (const el of elements) {
          if (el.closest('button:not(.session-task),a,summary,.session-answer-actions,.session-thinking-heading') || el.childNodes.length>24) continue;
          const lines=lineRects(el);
          for (let i=0;i<lines.length && rows.length<28;i++) {
            const line=lines[i];
            if (line.right-line.left<18 || line.top<32 || line.top>window.innerHeight) continue;
            const ref=ledge(el,'text',.55+random()*.31,36,i), point=ref.read(lines);
            if (point) rows.push({ref,point});
          }
          if (rows.length>=28) break;
        }
        rows.sort((a,b)=>b.point.y-a.point.y);
        this.shelves.push(...rows.map(row=>row.ref));
        // Form connected flights of steps. Don't bridge the gap between two panes.
        for (const row of rows) {
          const path=[row];
          while (path.length<7) {
            const a=path.at(-1).point;
            const next=rows.find(({point:b})=>a.y-b.y>=14 && a.y-b.y<82 && abs(a.x-b.x)<124);
            if (!next) break;
            path.push(next);
          }
          if (path.length>1) this.runs.push(path.map(r=>r.ref));
        }
      }
      const box=pet.session.composer;
      this.holes=box ? [.12,.34,.61,.86].map(f=>ledge(box,'input',f,48)).filter(present):[];
      const files=app.filesPanel;
      this.filePoints=new Map();
      this.preview=fileRows(files?.content,'preview',this.filePoints);
      this.files=fileRows(files?.navigation,'files',this.filePoints);
      this.shelves.push(...this.holes,...this.preview,...this.files);
      for (const [kind,{selector,size,limit}] of surfaces) {
        for (const el of all(selector).slice(-limit)) {
          const shelf=ledge(el,kind,.18+random()*.64,size);
          if (present(shelf)) this.shelves.push(shelf);
        }
      }
      this.rails=this.scene.rails.filter(el=>{
        const r=el.getBoundingClientRect();
        return visible(el,r.left+r.width*.5,r.top+43) && visible(el,r.left+r.width*.5,r.bottom-44);
      });
      this.ports=this.scene.ports.map(center).filter(present);
    }
    get buttons() {
      return this.movable ??= this.scene.buttons.filter(el=>this.canBorrow(el)).map(el=>this.iconTarget(el));
    }
    get artwork() {
      return this.sprites ??= this.scene.art.filter(el=>this.canBorrow(el)).map(el=>this.iconTarget(el));
    }
    canBorrow(el) {
      if (!el.isConnected || !el.animate || busy(el) || el.matches(':hover,:focus-within') ||
        el.querySelector('[id],foreignObject,input,textarea,select,script,iframe,video,audio') ||
        (el.localName==='img' && (!el.complete || !el.naturalWidth))) return false;
      const style=window.getComputedStyle(el);
      return style.opacity!=='0' && style.visibility!=='hidden' &&
        (!el.checkVisibility || el.checkVisibility({opacityProperty:true,visibilityProperty:true})) && !!center(el).read();
    }
    iconTarget(tool) {
      const owner=tool.closest(control) || tool;
      const icon=tool.localName==='button'?tool.querySelector('svg,img') || tool:tool;
      const key=icon.dataset.type || icon.querySelector('path')?.getAttribute('d') ||
        icon.getAttribute('src')?.slice(-64) || icon.textContent.trim().slice(0,24) || owner.getAttribute('aria-label') || icon.getAttribute('class');
      return {kind:'icon',owner,region:area({el:tool}),key,tool,rect:tool.getBoundingClientRect()};
    }
    static busy(el) {return busy(el);}
    pushRoom(el) {
      const row=el.parentElement, r=el.getBoundingClientRect();
      const bounds=row.getBoundingClientRect();
      let left=max(0,bounds.left),right=min(window.innerWidth,bounds.right);
      for (const child of row.children) {
        if (child===el) continue;
        const b=child.getBoundingClientRect();
        if (!b.width || b.bottom<=r.top || b.top>=r.bottom) continue;
        if (b.left>=r.right) right=min(right,b.left);
        if (b.right<=r.left) left=max(left,b.right);
      }
      // Approach from the free side, pull the button out, then push it back.
      const room=right-r.right>r.left-left ? right-r.right : left-r.left;
      return abs(room)>64 ? Math.sign(room)*min(96,abs(room)-46):0;
    }
    // Live rails are also useful as entrances when the visible file pane changes.
    rail() {
      const el=this.pet.behavior.pick(this.rails);
      const edge=top=>({el,kind:'rail',read(){
        if (!el.isConnected) return null;
        const r=el.getBoundingClientRect(),x=(r.left+r.right)*.5,y=top?r.top+43:r.bottom-44;
        return r.height>130 && visible(el,x,y)?{x,y,size:47}:null;
      }});
      return {steps:[edge(false),edge(true)]};
    }
    along(ref) {
      if (!ref.el || !ref.kind || ref.kind==='rail' || ref.pane) return [];
      const a=ref.read();
      if (!a) return [];
      return [.11,.86].map(f=>ref.along?.(f) ?? ledge(ref.el,ref.kind,f,a.size,ref.index))
        .filter(edge=>{
          const b=edge.read();
          return b && abs(a.x-b.x)>65 && abs(a.y-b.y)<4 && clearAbove(edge);
        });
    }
    // Contact with a real rail reflects the borrowed icon. Re-measure if the pane moves.
    wall(el,x,dir,radius) {
      const rail=el.closest('.session-chat-body,.session-turn,.session-composer,.session-welcome,.file-navigation,.content-toolbar,.file-toolbar,.file-tab-strip');
      const box=rail?.getBoundingClientRect();
      const edge=dir>0?min(window.innerWidth,box?.right ?? Infinity)-radius:max(0,box?.left ?? 0)+radius;
      return dir*(edge-x)>48?edge:dir>0?window.innerWidth-radius:radius;
    }
    nearest() {
      let closest,best=Infinity;
      for (const ref of this.shelves) {
        const point=this.filePoints.get(ref) || ref.read();
        if (!point) continue;
        const d=distance(point,this.pet.position);
        if (d<best) {closest={ref,distance:d};best=d;}
      }
      return closest;
    }
    choose(list=this.shelves) {
      const {position,recent=[]}=this.pet;
      const clear=list.filter(ref=>ref.pane || clearAbove(ref));
      const usable=clear.length?clear:list;
      const fresh=usable.filter(ref=>!recent.includes(ref.el));
      const choices=fresh.length?fresh:usable;
      const far=choices.filter(ref=>distance(this.filePoints.get(ref) || ref.read() || position,position)>70);
      const pool=far.length?far:choices;
      if (!pool.length) return floor(position.x>window.innerWidth/2 ? .18:.82);
      if (!this.preview.length && !this.files.length) return this.pet.behavior.pick(pool);
      const regions=new Map();
      for (const ref of pool) {
        const key=area(ref);
        if (!regions.has(key)) regions.set(key,[]);
        regions.get(key).push(ref);
      }
      if (regions.size>1 && this.pet.perch) regions.delete(area(this.pet.perch));
      return this.pet.behavior.pick(this.pet.behavior.pick([...regions.values()]));
    }
    fileTrip(kind) {
      const rows=this[kind],brain=this.pet.behavior;
      // Prefer a run of short jumps over launching a flight at each indentation change.
      const paths=rows.map((row,i)=>{
        const path=[row];
        for (const ref of rows.slice(i+1,i+6)) {
          const last=this.filePoints.get(path.at(-1)),next=this.filePoints.get(ref);
          if (next.y-last.y>=last.size*1.9) break;
          if (abs(next.x-last.x)<last.size*3) path.push(ref);
        }
        return path;
      });
      const runs=paths.filter(path=>path.length>=3);
      const steps=brain.pick(runs.length?runs:paths).slice(0,3+Math.floor(brain.random()*4));
      if (brain.random()<.5) steps.reverse();
      return {steps,landing:steps.at(-1)};
    }
    staircase() {
      const long=this.runs.filter(path=>path.length>=3);
      const path=this.pet.behavior.pick(long.length?long:this.runs);
      const steps=path.slice(0,3+Math.floor(this.pet.behavior.random()*5));
      const top=steps.at(-1);
      if (!clearAbove(top)) {
        const side=this.along(top)[0];
        return {steps,landing:side || this.choose()};
      }
      return {steps,landing:top};
    }
    passage() {
      const first=this.pet.behavior.pick(this.holes),other=this.holes.filter(ref=>ref!==first);
      const landing=this.choose(other);
      const middle=this.pet.behavior.pick(other.filter(ref=>ref!==landing)) || landing;
      const steps=this.pet.behavior.random()<.5?[first,middle,first,landing]:[first,middle,first,middle,first,landing];
      return {landing,steps};
    }
    low() {
      return {landing:this.choose(this.shelves.filter(ref=>ref.read()?.y>window.innerHeight*.45))};
    }
    push(tool) {
      const room=this.pushRoom(tool);
      const contact={el:tool,read(){
        const point=center(tool).read();
        if (!point) return null;
        const {x,y}=point;
        return {x:x+Math.sign(room)*25,y:y-10,size:41};
      }};
      return {tool,room,contact};
    }
    hookLanding(from,preferred) {
      const reachable=ref=>PetStage.hookPlan(from,ref);
      if (this.focus && preferred) {
        const lip=ledge(preferred,'edge',.5,36);
        if (reachable(lip)) return lip;
      }
      const options=this.shelves.filter(reachable);
      return options.length ? this.choose(options) : null;
    }
    plan(site,target) {
      const pin=target && center(target);
      const port=pin?.read()?pin:this.pet.behavior.pick(this.ports);
      const stops=[],ports=this.ports.filter(ref=>ref.el!==port?.el);
      while (ports.length && stops.length<4) stops.push(...ports.splice(Math.floor(this.pet.behavior.random()*ports.length),1));
      const plan={steps:[],port,stops,...site?.(this)};
      if (target?.closest('.file-tab') && this.preview.length) plan.landing ??= this.choose(this.preview);
      plan.landing ??= this.choose();
      return plan;
    }
  }
  PetStage.registerSurface('chatLine',chatRows,{size:34,limit:70});
  PetStage.registerSurface('edge','.session-message.user,.session-project>summary,.session-search',{limit:70});
  PetStage.registerSurface('terminal','.workspace-terminal-header');
  PetStage.registerSurface('tabs','.file-tab-strip');
  window.AgentBotPetStage=PetStage;
})();
