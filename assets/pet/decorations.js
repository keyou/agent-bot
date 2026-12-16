// Permanent holiday trim is drawn only on the edges of fixed Workspace chrome.
// Each page measures its own layout. The server supplies the common stitch count.
(() => {
  const ns = 'http://www.w3.org/2000/svg';
  const el = (parent, type, attrs) => {
    const n = document.createElementNS(ns, type);
    for (const [key, value] of Object.entries(attrs)) n.setAttribute(key, value);
    parent.append(n);
    return n;
  };
  const at = (parent,x,y,angle=0,scale=1) => el(parent,'g',{
    transform:'translate('+x+' '+y+') rotate('+angle+') scale('+scale+')',
  });
  const path = (parent, d, fill, stroke, width=1) =>
    el(parent,'path', {d, fill, ...(stroke && {stroke,'stroke-width':width,'stroke-linecap':'round'})});
  const dot = (parent,cx,cy,r,fill,opacity=1) => el(parent,'circle',{cx,cy,r,fill,opacity});
  const {garland}=window.AgentBotPetWeather;
  function holly(g) {
    for (const sign of [-1,1]) {
      const leaf = el(g,'g',{transform:'scale('+sign+' 1)'});
      path(leaf,'M0 0 Q4 -5 7 -3 L8 -5 Q11 -2 16 -3 Q13 0 12 2 L10 1 Q7 5 0 0','#23775c');
      path(leaf,'M1 0 Q8 -2 13 -2','none','#68bf89',.85);
    }
    dot(g,-2,-1,2.2,'#a62936');
    dot(g,2,-1,2.1,'#e94d4b');
    dot(g,0,2,2.2,'#cf3241');
    dot(g,1.5,-1.7,.75,'#ffb585');
  }
  function bow(g) {
    path(g,'M0 1L-3 8L-5 6L-8 7L-3 0 M0 1L3 8L5 6L8 7L3 0','#a4243a');
    path(g,'M0 0 Q-9 -9 -9 -3 Q-10 4 0 1 Q10 4 9 -3 Q9 -9 0 0','#db3c41','#992535',.65);
    path(g,'M-7 -3L-3 -1 M3 -1L7 -3','none','#ff9372');
    dot(g,0,0,2.4,'#efac48');
    dot(g,-.5,-.6,1.05,'#fff7bc');
  }
  function star(g) {
    dot(g,0,0,10,'#ffb144',.12);
    path(g,'M0 -7 L2 -2.2 L7 -2 L3 1.6 L4.2 6 L0 3.5 L-4.2 6 L-3 1.6 L-7 -2 L-2 -2.2 Z','#ffc65a','#a0682b',.6);
    path(g,'M0 -6L0 0L-6 -1.7L-2 -1.7Z M0 0L6 -1.7L2.4 1.4L3.7 5Z','#fff2ae');
  }
  function bell(g) {
    path(g,'M-5 5C-2 2 -6 -3 0 -4C6 -3 2 2 5 5Z','#f3b94c','#9d642b',.75);
    path(g,'M-2 1 Q-2 -2 0 -2','none','#fff7c5',1.3);
    dot(g,0,6,1.4,'#ba762b');
    bow(at(g,0,-4,0,.62));
  }
  function ornament(g,style) {
    if(style===0) return star(g);
    if(style===1) return bell(g);
    if(style===2) {
      const cane='M-3 6L0 -3C2 -9 9 -5 5 0';
      path(g,cane,'none','#993c35',4);
      path(g,cane,'none','#fff3dc',3);
      path(g,cane,'none','#d94345',3).setAttribute('stroke-dasharray','2.7 3');
      return;
    }
    if(style===3) {
      for(let i=0;i<3;i++) {
        path(at(g,0,0,60*i),'M0 -7V7 M-2 -5L0 -3L2 -5 M-2 5L0 3L2 5','none','#77bcc2',1.45);
      }
      dot(g,0,0,1.65,'#f6fffa');
      return;
    }
    el(g,'rect',{x:-1.8,y:-6,width:3.6,height:3,rx:.75,fill:'#d2a14b'});
    const glass=style===4 ? ['#962639','#db4454'] : ['#15605a','#2c9882'];
    dot(g,0,1,5.45,glass[0]);
    dot(g,-.65,.25,4.65,glass[1]);
    path(g,'M-5 1Q0 4 5 1','none','#ffe191',1.4);
    dot(g,-2,-1.6,1.15,'#fff2c1');
  }
  function gradients(svg) {
    const defs=el(svg,'defs',{});
    for (const color of garland.colors) {
      const glow=el(defs,'radialGradient',{id:'kaka-light-'+color.slice(1)});
      el(glow,'stop',{offset:0,'stop-color':'#fffbe4'});
      el(glow,'stop',{offset:.25,'stop-color':color,'stop-opacity':.75});
      el(glow,'stop',{offset:1,'stop-color':color,'stop-opacity':0});
    }
  }
  function lights(g,left,right,y,fraction,anchor) {
    // Keep each light in phase when the layout changes or a new section is hung.
    const period=2*Math.PI/garland.speed;
    const time=(document.timeline?.currentTime??0)/1000;
    const row=el(g,'g',{class:'pet-garland'});
    row.style.setProperty('--kaka-period',period+'s');
    let tip={x:left,y};
    garland.trace(left,right,y,fraction,(x,y,w,h,dy,i)=>{
      path(row,'M'+x+' '+y+' q'+w/2+' '+h+' '+w+' '+dy,'none',garland.wire);
      tip={x:x+w,y:y+dy};
      if (i && i%2===0) anchor(x,i/2);
    },(cx,cy,color,phase)=>{
      el(row,'ellipse',{cx,cy,rx:garland.rx,ry:garland.ry,fill:color});
      const glow=dot(row,cx,cy,garland.radius,'url(#kaka-light-'+color.slice(1)+')',.46);
      glow.setAttribute('class','pet-wick');
      glow.style.animationDelay=-((time+phase/garland.speed)%period)+'s';
    });
    return tip;
  }
  function header(g,left,right,y,fraction,leaves,stars) {
    const motifs=[4,1,2,5,3,0,1,3,5,2,0,4];
    return lights(g,left,right,y,fraction,(x,i)=>{
      if(x<=left+(right-left)*leaves) {
        if(i%3===1) holly(at(g,x,y-1,-4,.84));
        if(i%3===0) bow(at(g,x,y-1,6,.82));
        if(i%3===2) dot(g,x,y,2.2,'#bd9348');
        if(stars) ornament(at(g,x,y+(i%3===2?4:5.9),i%2?9:-7,.73),motifs[i%motifs.length]);
      }
    });
  }
  function bough(parent,x,y,flip,length) {
    const g=at(parent,x,y);
    const stem=el(g,'g',{transform:flip?'scale(-1 1)':'scale(1)'});
    path(stem,'M0 0q'+(length/2)+' 2 '+length+' 0','none','#437650',1.2);
    for(let j=0;j<length-6;j+=4) {
      const leaflet=at(stem,j,Math.sin(j/length*Math.PI),Math.sin(j*7)*8,1-j/length*.52);
      path(leaflet,'M0 0L10 -4L6 0L11 3Z',j%12?'#237355':'#42956e');
      path(leaflet,'M1 0L10 -1M2 0L7 3','none','#7bb98a',.85);
      if(j%20===4) dot(leaflet,7,0,2.2,j%40===4?'#ef604e':'#ffcc5b');
    }
  }
  function pine(g,x,y,w,progress) {
    const end=w*progress;
    const tip=lights(g,x,x+w,y-3,progress,(a,i)=>{
      if(i%2===1) holly(at(g,a,y,-3,.8));
      else ornament(at(g,a,y+1,0,.7),i===2?0:4);
    });
    const len=Math.min(w*.24,58);
    bough(g,x,y,false,Math.min(len,end));
    bow(at(g,x,y,0,.9));
    if(progress>=1) {
      bough(g,x+w,y,true,len);
      bow(at(g,x+w,y,0,.9));
    }
    return tip;
  }
  // The hand follows the cut end of the actual curve, including its sag.
  function mount(tip,bar) {
    // Stay on the same wire even over a packed toolbar. Approach from the
    // nearest gap between icons without covering the centre of a button.
    const controls=bar ? [...bar.querySelectorAll('button')].map(visible).filter(r=>
      r && r.top<tip.y && r.bottom>tip.y-28 && r.left<tip.x+22 && r.right>tip.x-22) : [];
    const size=controls.length ? 18 : 28;
    const offset=controls.length ? 10 : size*.35;
    const left=tip.x-offset,right=tip.x+offset;
    const clearance=x=>Math.min(x,window.innerWidth-x,...controls.map(r=>Math.abs(x-r.left-r.width/2)));
    const x=left<size/2 || (right<=window.innerWidth-size/2 && controls.length && clearance(right)>clearance(left)) ? right : left;
    return {x,y:tip.y-size*.43,size,tip};
  }
  const visible = node => {
    const r=node?.getBoundingClientRect();
    return r?.width && r.height && r.right>0 && r.bottom>0 && r.left<window.innerWidth &&
      r.top<window.innerHeight && window.getComputedStyle(node).visibility!=='hidden' ? r : null;
  };
  class Decorations {
    constructor(life) {
      this.life=life;
      this.pet=life.pet;
      this.schedule=()=>{
        if (!this.frame && this.svg) this.frame=window.requestAnimationFrame(()=>{
          this.frame=0;
          this.update();
        });
      };
      const signal=this.pet.abort.signal;
      window.addEventListener('resize',this.schedule,{signal});
      signal.addEventListener('abort',()=>this.clear(),{once:true});
    }
    clear() {
      this.observer?.disconnect();
      this.observer=null;
      if (this.frame) window.cancelAnimationFrame(this.frame);
      this.frame=0;
      this.svg?.remove();
      this.svg=this.key=this.target=this.headerLights=null;
      if (this.pet.perch?.kind==='trim') {
        this.pet.perch=null;
        if (!this.pet.abort.signal.aborted) this.pet.invalidate();
      }
    }
    update() {
      const {pet}=this;
      const season=this.life.state?.christmas;
      const trim=season?.decorations;
      const doing=season?.job?.install;
      if (!pet.effectValues.showDecorations || !trim || (!trim.done && !doing)) {
        if (this.svg) this.clear();
        return;
      }
      // Each file tab can own a splitter. A hidden tab often comes first.
      const elements=[pet.app.querySelector('.workspace-header'),pet.session.composer,
        pet.app.querySelector('.session-new-task'),pet.session.send,
        ...pet.app.querySelectorAll('.workspace-separator')];
      const [bar,draft,create,send,...dividers]=elements.map(visible);
      if (!bar) return this.clear();
      const parts={...trim.parts};
      if (doing) {
        const width=doing.area==='composer' ? draft?.width : bar.width;
        const steps=['lights','sprigs','composer'].includes(doing.area) ? Math.ceil((width||8)/doing.total) : 8;
        parts[doing.area]=(doing.index+Math.floor(doing.progress*steps)/steps)/doing.total;
      }
      // Ignore live text updates and scroll events. Only re-draw when a fixed
      // edge moves or the next group of bulbs has actually been attached.
      const key=JSON.stringify([parts,doing?.area,bar,draft,dividers,create,send]);
      if (this.key===key) return;
      this.key=key;
      if (!this.svg) {
        this.svg=el(document.body,'svg',{'aria-hidden':'true',class:'pet-trimmings',focusable:'false'});
        if (window.ResizeObserver) this.observer=new window.ResizeObserver(this.schedule);
      }
      if (this.observer) {
        this.observer.disconnect();
        for (const node of elements) if (node) this.observer.observe(node);
        for (const node of pet.app.querySelectorAll('.session-task-pane,.session-chat-pane')) this.observer.observe(node);
      }
      const g=el(this.svg,'g',{'data-installed':trim.done});
      gradients(g);
      const y=Math.round(bar.bottom)-3;
      const begin=Math.max(6,bar.left+6), end=Math.min(window.innerWidth-6,bar.right-6);
      this.headerLights={y,end:begin+parts.lights*(end-begin)};
      const tip=header(g,begin,end,y,parts.lights,parts.sprigs,parts.star);
      let target;
      if (doing && ['lights','sprigs','star'].includes(doing.area)) {
        const site=doing.area==='lights' ? tip : {x:doing.area==='star' ? end-3 : begin+parts.sprigs*(end-begin),y};
        target=mount(site,elements[0]);
      }
      if (draft && (parts.composer || doing?.area==='composer')) {
        const x=draft.left+19,w=draft.width-38;
        if(w>0) {
          const site=parts.composer ? pine(g,x,draft.top,w,parts.composer) : {x,y:draft.top-3};
          if(doing?.area==='composer') target=mount(site);
        }
      }
      const rails=dividers.filter(r=>r && r.height>120 && r.width<12);
      for (const [i,r] of rails.entries()) {
        const x=r.left+r.width/2;
        const start=Math.max(r.top,y+9)+3;
        const height=Math.min(r.bottom,window.innerHeight)-start-14;
        if (height<=0) continue;
        const bottom=start+height*parts.rails;
        if (parts.rails) {
          path(g,'M'+x+' '+start+' V'+bottom,'none','#c69555',.8);
          const count=Math.max(2,Math.round(height/152));
          for(let n=0;n<count;n++) {
            const u=(n+.22+i*.13+.12*Math.sin(n*7+i))/count;
            if (u>parts.rails) break;
            const top=start+u*height;
            dot(g,x,top-8,1.65,'#daac63');
            dot(g,x,top+11,1.3,'#d2a45c');
            if((n+i*2)%3===1) holly(at(g,x,top+1,90,.86));
            else ornament(at(g,x,top,0,.84),[1,4,3,2,0,5][(n+i*3)%6]);
          }
        }
        if(doing?.area==='rails' && i===doing.index%rails.length)
          target={x,y:bottom,size:24};
      }
      if (doing?.area==='buttons') {
        const r=doing.index===0 ? create : send;
        if(r) target={x:r.left-16,y:r.top+8,size:24};
      }
      if (parts.buttons>=.5 && create) {
        const cap=at(g,create.right-6,create.top+1);
        path(cap,'M-18 0Q-14 -4 -9 -2Q-3 -6 3 -2L5 0Q2 2 1 0L-4 1Q-6 4 -8 1Z','#e5f5ff','#99b7ca',.6);
        bow(at(cap,4,2,18,.73));
      }
      if (parts.buttons>=1 && send) holly(at(g,send.right-6,send.top+4,35,.68));
      if (parts.star) star(at(g,end-3,y+3,0,.83));
      this.svg.replaceChildren(g);
      this.target=target;
      if(pet.perch?.kind==='trim') {
        // A new work site needs a trip. Progress along the same wire does not.
        if (!target || pet.perch.area!==doing?.area) pet.perch=null;
        pet.invalidate();
      }
    }
    settle() {
      const {pet}=this;
      if (!this.target || !this.svg || pet.quiet || pet.hidden || this.life.visitor || this.life.elsewhere ||
          this.life.submitting || this.life.atelier?.busy ||
          !this.life.state?.christmas?.job?.install) return false;
      if (pet.perch?.kind!=='trim') {
        this.life.sill.flyTo(this.svg,()=>this.target);
        if (pet.perch?.el===this.svg) {
          pet.perch.kind='trim';
          pet.perch.area=this.life.state.christmas.job.install.area;
        }
      }
      return true;
    }
  }
  window.KakaDecorations=Decorations;
})();
