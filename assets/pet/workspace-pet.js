(() => {
  const clamp = (n,min=0,max=1) => Math.max(min,Math.min(max,n));
  const random = (lo,hi) => lo+Math.random()*(hi-lo);
  const pick = (items,except) => {
    const choices = items.filter(x=>x!==except);
    return choices[Math.floor(Math.random()*choices.length)] ?? items[0];
  };
  const visible = el => {
    const r = el?.getBoundingClientRect();
    return r?.width && r.height && r.bottom>0 && r.top<window.innerHeight && r.right>0 && r.left<window.innerWidth ? r : null;
  };
  const ease = t => t*t*(3-2*t);
  const mix = (a,b,t) => a+(b-a)*t;
  const arc = t => 4*t*(1-t);
  const entrances = ['drop','slide','peek','warp','wake','side','boot'];
  const mood = {
    turn_started:['开始执行了','salute','#38efad'],
    turn_completed:['完成啦','joy','#4daaff'],
    turn_failed:['执行失败了','sad','#ff5b68'],
    turn_cancelled:['已停止','wave','#89bded'],
    approval_requested:['需要您确认','ask','#ffbc3d'],
  };
  const settingsKey = 'agentbot-workspace-pet';
  const activityDefaults = {mode:'natural',alerts:true,seasons:true};
  const effects = {
    pieces: {name:'咔咔的作品',key:'hidePieces',initial:false,inverted:true},
    pet: {name:'咔咔',key:'hidePet',initial:false,inverted:true},
    routes: {name:'通行路线',key:'showRoutes',initial:false},
    decorations: {name:'工作台装扮',key:'showDecorations',initial:false},
    weather: {name:'天气效果',key:'weatherStrength',last:'previousWeatherStrength',initial:40},
    background: {name:'背景',key:'backgroundStrength',last:'previousBackgroundStrength',initial:20},
  };
  const make = (tag,cls,label) => {
    const node = document.createElement(tag);
    node.className = cls;
    if (label) node.textContent = label;
    return node;
  };
  class WorkspacePet {
    constructor(session,read,save) {
      this.session=session;
      this.app=session.app;
      this.save=save;
      this.read=read;
      const previous=read(settingsKey,{}) ?? {};
      this.prefs={...activityDefaults,...previous};
      this.effectValues={};
      this.effectWrites=new Map();
      this.effectInputs=new Map();
      for (const {key,last,initial} of Object.values(effects)) {
        // Old browser records also included implicit defaults. Never upload those as user choices.
        delete this.prefs[key];
        this.effectValues[key]=initial;
        if (last) {
          delete this.prefs[last];
          this.effectValues[last]=initial;
        }
      }
      // Respect an older browser's choice until the profile has an explicit preference.
      this.effectValues.hidePet=!!this.prefs.hidden;
      this.savedEffects={...this.effectValues,revision:-1};
      this.running=new Set();
      this.behavior=new window.AgentBotPetBehavior();
      this.notices=new Map();
      this.clock=0;
      this.lookX=this.lookY=0;
      this.blinkAt=1.9;
      this.lastInput=Date.now();
      this.entranceKey='agentbot-pet-entrance';
      this.abort=new AbortController();
      const canvas=make('canvas','pet-puppet');
      if (!window.CanvasRenderingContext2D || !canvas.getContext?.('2d')) return;
      this.rig=new window.AgentBotPetRig(canvas);
      this.reduced=window.matchMedia('(prefers-reduced-motion: reduce)');
      this.world=new window.AgentBotPetWorld(this);
      const node=this.node=make('button','workspace-pet');
      node.type='button';
      node.setAttribute('aria-label','AgentBot 宠物，点击互动，右键打开设置');
      node.setAttribute('aria-haspopup','true');
      canvas.setAttribute('aria-hidden','true');
      this.shadow=make('span','pet-shadow');
      node.append(this.shadow,canvas);
      node.hidden=true;
      document.body.append(node);
      const on=(target,event,fn,options={})=>target.addEventListener(event,fn,{...options,signal:this.abort.signal});
      const {isEditor,pageSelection}=window.AgentBotPetStage;
      const writingDraft=()=>document.activeElement===session.input && this.typingUntil>Date.now();
      const status=this.app.querySelector('.workspace-status');
      if (status) {
        const button=this.headerButton=make('button','icon-control workspace-pet-toggle');
        button.type='button';
        button.setAttribute('aria-expanded','false');
        button.tooltipNote=()=>this.life?.habitat.tooltipNote();
        button.append(this.app.createIcon('paw'));
        status.append(button);
        on(button,'click',()=>this.menuAnchor===button ? this.closeMenu() : this.settings(button));
        on(window,'resize',()=>{if (this.menuAnchor) this.place(this.menu);});
      }
      on(node,'contextmenu',e=>{e.preventDefault();this.settings();});
      on(node,'pointerdown',e=>this.grab(e));
      on(node,'lostpointercapture',()=>this.release());
      on(node,'click',e=>{
        if (!e.detail || !this.dragged) this.touch();
        this.dragged=false;
      });
      on(document,'pointerdown',e=>{
        if (this.imagePreviewOpen || e.target.closest?.('[data-chat-image],.session-image-open')) return;
        if (this.menu && !this.menu.contains(e.target) && !node.contains(e.target) && !this.menuAnchor?.contains(e.target)) this.closeMenu();
        if (node.contains(e.target)) return;
        this.lastInput=Date.now();
        this.resizing=e.target.closest('.workspace-separator,.workspace-terminal-divider');
        if (isEditor(e.target)) return;
        if (this.resizing || this.show?.letters || this.show?.copy || this.show?.plan.landing.pane?.contains(e.target)) this.endShow();
        if (this.resizing && !this.quiet && !this.large) this.play('push',2);
        this.attend(e.clientX,e.clientY,2600);
      },{capture:true,passive:true});
      on(document,'click',e=>{
        if (this.life || this.prefs.mode!=='super' || this.hidden || this.quiet || this.menu || this.show?.manual) return;
        const target=e.target.closest('button,a,summary,[role=button],[role=tab]');
        if (!target || !this.app.contains(target) || target.closest('dialog,[inert],[contenteditable],.xterm')) return;
        // The click is a location of interest, not a command to play a fixed show.
        this.cue={target,until:this.clock+11};
        if (!this.show) this.nextPlay=this.clock+.55;
      },{capture:true,passive:true});
      on(document,'pointermove',e=>this.pointer(e),{passive:true,capture:true});
      const up=()=>{this.resizing=null;this.release();};
      on(document,'pointerup',up,{capture:true});
      on(document,'pointercancel',up,{capture:true});
      on(document,'focusin',e=>{
        if (this.imagePreviewOpen) return;
        if (node.contains(e.target) || this.menu?.contains(e.target)) return;
        if (this.menuAnchor && !this.menuAnchor.contains(e.target)) this.closeMenu();
        const r=visible(e.target);
        if (r) this.attend(r.left+r.width*.5,r.top+r.height*.5,2400);
      });
      on(document,'selectionchange',()=>{
        if (this.imagePreviewOpen) return;
        const selection=pageSelection();
        if (!selection?.rangeCount || this.quiet) return;
        this.endShow();
        clearTimeout(this.selectionTimer);
        this.selectionTimer=setTimeout(()=>{
          if (!selection.rangeCount || pageSelection()!==selection) return;
          const r=selection.getRangeAt(0).getBoundingClientRect();
          this.attend(r.left+r.width*.5,r.top+r.height*.5,3000);
        },140);
      });
      on(document,'keydown',e=>{
        if (e.isComposing || this.imagePreviewOpen) return;
        if (this.menu && e.key==='Escape') {
          e.preventDefault(); e.stopPropagation();
          const active=this.menu.querySelector('.pet-activities details[open]');
          if (active) {
            active.open=false;
            active.querySelector('summary').focus({preventScroll:true});
            return;
          }
          const anchor=this.menuAnchor || node;
          this.closeMenu(); anchor.focus({preventScroll:true}); return;
        }
        if (e.target===node && (e.key==='ContextMenu' || e.key==='F10' && e.shiftKey)) {
          e.preventDefault();this.settings();return;
        }
        this.lastInput=Date.now();
        if (e.key==='Escape' && (this.show || this.world.active)) {
          this.endShow();
          this.world.resetScene();
          this.nextPlay=Math.max(this.nextPlay,this.clock+15);
        }
        if (e.target.closest?.('.pet-strength')) return;
        if (isEditor(e.target)) this.typingUntil=Date.now()+2600;
      },{capture:true});
      on(document,'input',e=>{
        if (e.target.closest?.('.pet-strength')) return;
        this.typingUntil=Date.now()+2600;
      },{capture:true});
      on(window,'resize',this.invalidate);
      on(window,'blur',up);
      on(document,'scroll',e=>{
        if (isEditor(e.target)) return;
        this.world.dirty=true;
        // A growing draft scrolls the transcript to preserve its reading position.
        if (e.target===session.body && writingDraft()) return;
        if (this.perch?.pane?.contains(e.target)) this.fileScrollUntil=Date.now()+150;
        if (this.show?.letters || this.show?.copy) this.endShow();
        if (this.perch || this.home?.closest('.session-welcome')===e.target) this.invalidate();
        if (!this.large && !this.route?.sending && (this.route || this.dock) && !this.drag) this.cancelTrip();
      },{capture:true,passive:true});
      on(document,'visibilitychange',this.resume);
      on(this.reduced,'change',this.resume);
      this.observer=new ResizeObserver(entries=>{
        if (entries.some(entry=>entry.target===this.session.recentView?.node)) {
          if (this.world.sky) this.world.sky.nextMeasure=0;
          if (entries.length===1) return;
        }
        if (!this.route?.sending && !this.drag && !writingDraft()) this.dock=this.route=null;
        this.invalidate();
      });
      this.observe();
      if (window.AgentBotPetLife && session.fetch) {
        this.life=new window.AgentBotPetLife(this);
        const legacy={};
        if (['quiet','natural','lively','super'].includes(previous.mode)) legacy.mode=previous.mode;
        if (typeof previous.alerts==='boolean') legacy.alerts=previous.alerts;
        if (typeof previous.seasons==='boolean') legacy.seasons=previous.seasons;
        if (Object.keys(legacy).length) this.saveActivity(legacy,true);
      }
      this.resume();
    }
    get hidden() { return this.effectValues.hidePet; }
    get imagePreviewOpen() { return this.session.imageDialog?.open === true; }
    get piecesHidden() { return this.effectValues.hidePieces; }
    get paused() { return this.prefs.until>Date.now() || Boolean(this.untilTask); }
    get quiet() { return this.reduced.matches || this.paused || this.prefs.mode==='quiet'; }
    observe() {
      if (!this.observer) return;
      this.observer.disconnect();
      const {chat,left,composer,jump,planButton}=this.session;
      for (const el of [this.app,chat,left,this.session.recentView?.node,composer,composer?.parentElement,jump,planButton,this.home,this.home?.parentElement,
        this.life?.sill.node,this.headerButton?.parentElement]) {
        if (el) this.observer.observe(el);
      }
    }
    dispose() {
      this.abort.abort();
      this.world?.clear();
      this.endShow();
      this.observer?.disconnect();
      this.stop();
      this.closeMenu();
      this.clearNotices();
      clearTimeout(this.longPress);
      clearTimeout(this.selectionTimer);
      clearTimeout(this.pauseTimer);
      this.headerButton?.remove();
      this.node?.remove();
    }
    stop() {
      clearTimeout(this.timer);
      window.cancelAnimationFrame(this.frame);
      this.frame=this.timer=undefined;
      this.lastFrame=0;
    }
    resume=()=>{
      this.endShow();
      this.stop();
      if (!this.node) return;
      if ((this.hidden && !this.life) || this.quiet) this.world.clear();
      if (this.world.mode!==this.prefs.mode) this.world.schedule();
      this.action=this.route=this.dock=null;
      if (this.quiet || this.hidden) this.perch=null;
      this.lastInput=Date.now();
      this.schedulePlay();
      this.node.hidden=this.hidden;
      this.updateHeader();
      clearTimeout(this.pauseTimer);
      if (this.prefs.until>Date.now()) this.pauseTimer=setTimeout(()=>this.updateHeader(),this.prefs.until-Date.now());
      this.life?.resume();
      this.syncArt();
      if ((this.hidden && !this.life) || document.hidden) {
        this.closeMenu();this.clearNotices();return;
      }
      this.invalidate();
    };
    invalidate=()=>{
      this.dirty=true;
      if (!this.node || (this.hidden && !this.life) || document.hidden || this.frame || this.abort.signal.aborted) return;
      clearTimeout(this.timer);
      this.frame=window.requestAnimationFrame(this.tick);
    };
    syncArt() {
      if (!this.home) return;
      this.home.toggleAttribute('data-alive',!this.hidden&&!this.life?.visitor);
      if (this.hidden) this.fallback?.();
      else this.home.hidden=false;
    }
    sharedArea(point) {
      if (!point) return;
      const header=this.app.querySelector('.workspace-header') || this.headerButton?.parentElement;
      for (const area of [header,this.session.left]) {
        const r=visible(area);
        if (r && point.x>=r.left && point.x<r.right && point.y>=r.top && point.y<r.bottom) return area;
      }
    }
    switchTask() {
      if (this.perch?.kind==='trim' && this.life?.decorations.target) return;
      const moving=this.show || this.route || this.drag;
      const point=moving ? this.position : this.anchor || this.position;
      const area=this.sharedArea(point);
      this.nextPlay=Math.max(this.nextPlay,this.clock+2);
      if (area && !this.large) {
        if (this.drag || this.route?.body) return;
        if (this.show && !this.show.directive && !this.show.journeyStep && !this.show.errand &&
            this.sharedArea(this.show.plan.landing.read())===area) return;
        if (!this.show && !this.route && !this.dock && !this.perch) return;
        if (!this.show && this.perch?.el && area.contains(this.perch.el) && this.perch.read()) return;
        // A task-specific interaction cannot finish against a new task's objects.
        // Keep the resting point on the surviving panel even if the old target is gone.
        this.endShow();
        this.route=this.dock=null;
        this.perch={kind:'shelf',el:area,read:()=>this.sharedArea(point)===area ? point : null};
        return;
      }
      this.endShow();
      this.action=this.drag=this.perch=this.dock=this.route=this.suit=null;
      this.fileScrollUntil=0;
    }
    setHome(art,sending=false,fallback) {
      if (!this.node) return;
      const keepSpot=!art && !this.large && this.sharedArea(this.position);
      const from = (this.large || this.perch) && this.position;
      this.life?.locationChanged();
      this.home?.removeAttribute('data-alive');
      this.home=art;
      this.fallback=fallback;
      this.syncArt();
      this.closeMenu();
      this.observe();
      if (keepSpot) {
        this.onHome=false;
        this.invalidate();
        return;
      }
      this.endShow();
      this.drag=this.action=this.route=this.dock=this.perch=null;
      this.large=this.onHome=false;
      if (from && sending && !this.quiet) this.route={from,sending:true,start:this.clock,duration:.92};
      this.invalidate();
    }
    reconnect() {
      // A turn can end during a disconnect. Don't leave the robot working or muted indefinitely.
      this.running.clear();
      this.untilTask=null;
      this.resume();
    }
    schedulePlay() {
      if(this.life?.walking){
        this.nextPlay=this.clock+(this.prefs.mode==='super' ? .45 : this.prefs.mode==='lively' ? 1 : 2);
        return;
      }
      const mode=this.prefs.mode;
      this.nextPlay=this.clock+(mode==='super' ? random(2.5,5) : mode==='lively' ? random(9,24) : random(30,90));
    }
    startShow(name,manual=true,liveStage) {
      if (this.life?.state?.action==='work') return;
      if (!this.position || this.drag || this.paused || this.hidden || this.life?.visitor || this.reduced.matches || this.seconds!==undefined) return;
      const Show=window.AgentBotPetShow;
      const cue=!manual && this.cue?.until>this.clock ? this.cue : null;
      this.endShow();
      const stage=liveStage || new window.AgentBotPetStage(this);
      name ||= this.behavior.select(stage,cue?.target);
      const goal=(stage.call && window.AgentBotPetBehavior.get('skill',name)) || window.AgentBotPetBehavior.get('goal',name) || window.AgentBotPetBehavior.get('environment',name);
      if (!goal || (goal.when && !goal.when(stage))) {this.schedulePlay();return;}
      const script=this.behavior.build(name,stage,this.position,cue?.target);
      if (!script) {this.schedulePlay();return;}
      this.route=this.action=this.dock=null;
      this.show=new Show({name,manual,start:this.clock,node:this.node,script});
      if (script.plan.target) this.behavior.remember(script.plan.target);
      this.invalidate();
    }
    endShow() {
      this.cue=null;
      if (!this.show) return;
      if(this.show.directive && !this.show.finished)this.life?.report(this.show.directive,false);
      this.show.dispose();
      this.node.style.clipPath='';
      this.show=null;
      this.schedulePlay();
      this.invalidate();
    }
    play(name,duration=1.6) {
      this.action={name,start:this.clock,duration};
      this.invalidate();
    }
    touch() {
      if (this.menu) {this.closeMenu();return;}
      if (this.reduced.matches || this.paused) {this.settings();return;}
      this.life?.pat();
      const act=this.action?.name==='sleep'?'wake':pick(['joy','wave','salute','music','box'],this.action?.name);
      this.play(act,act==='box' || act==='music' ? 3.5:1.6);
    }
    attend(x,y,ms) {
      this.focus={x,y,until:Date.now()+ms};
    }
    pointer(e) {
      if (this.imagePreviewOpen) return;
      const x=e.clientX,y=e.clientY;
      if (this.drag && e.pointerId===this.drag.id) {
        const d=this.drag;
        if (Math.hypot(x-d.x,y-d.y)>5) {
          this.dragged=true; clearTimeout(this.longPress);
        }
        if (this.dragged) {
          d.speed=(x-d.lastX)/Math.max(8,e.timeStamp-d.lastTime);
          d.lastX=x; d.lastTime=e.timeStamp;
          this.position=this.bound({x:x-d.dx,y:y-d.dy,size:d.size});
          this.invalidate();
        }
        return;
      }
      if (this.quiet || this.hidden) return;
      const now=Date.now(), prev=this.mouse;
      this.lastInput=now;
      this.mouse={x,y,until:now+3200,at:now};
      if (this.action?.name==='sleep') return;
      if (prev && this.position && !this.show && !this.route && !this.action && now-prev.at<75
        && Math.hypot(x-prev.x,y-prev.y)>45 && Math.hypot(x-this.position.x,y-this.position.y)<this.position.size*.85)
        this.play('startle',.72);
    }
    grab(e) {
      if (e.button!==0 || !e.isPrimary) return;
      this.dragged=false;
      if (e.pointerType==='touch') this.longPress=setTimeout(()=>{this.dragged=true;this.settings();},560);
      if (this.large || this.show || !this.position) return;
      e.preventDefault();
      this.node.setPointerCapture(e.pointerId);
      const {x,y,size}=this.position;
      this.drag={id:e.pointerId,x:e.clientX,y:e.clientY,dx:e.clientX-x,dy:e.clientY-y,size,
        lastX:e.clientX,lastTime:e.timeStamp,speed:0};
    }
    release() {
      clearTimeout(this.longPress);
      if (!this.drag) return;
      const drag=this.drag;
      this.drag=null;
      if (!this.dragged) return;
      if (this.drop(drag.speed)) return;
      const guess=this.position.x+clamp(drag.speed,-2,2)*38;
      const distance=p=>Math.hypot(p.x-guess,p.y-this.position.y);
      const [end]=this.perches().sort((a,b)=>distance(a)-distance(b));
      const stage=new window.AgentBotPetStage(this);
      let best=distance(end),perch;
      for (const ref of stage.shelves) {
        const point=ref.read();
        if (point && distance(point)<best) {best=distance(point);perch=ref;}
      }
      this.travel(perch?null:end,.54);
      this.perch=perch;
    }
    drop(speed=0) {
      const terrain=this.life?.terrain;
      if (!this.position || this.quiet || this.large || this.life?.visitor ||
          this.life?.panel.visible || this.menu || !terrain?.measure(true) || !terrain.rows.length) return false;
      const {x,y,size}=this.position;
      this.perch=this.dock=this.action=null;
      this.route={body:{ x,y,size,radius:size*.455,vx:clamp(speed*310,-480,480),vy:0 },start:this.clock};
      this.invalidate();
      return true;
    }
    fall(p,trip) {
      const physics=window.KakaPhysics;
      const field=physics.field(this.life,window.innerWidth,window.innerHeight);
      field.restitution=.16;
      field.friction=15;
      const body=physics.advance(trip.body,this.dt,field,()=>{
        trip.impact=this.clock;
      });
      const {x,y,size,vx,vy,support}=body;
      p.air=clamp(Math.abs(vy)/200);
      p.tilt=clamp(vx/800,-.34,.34);
      p.act='look';
      p.lookY=clamp(vy/160,-1,1);
      if (trip.impact!==undefined) p.squash=-.1*arc(clamp((this.clock-trip.impact)/.22));
      if ((support!=null && Math.abs(vx)<15) || this.clock-trip.start>4) {
        const row=field.floors.find(r=>r.id===support);
        const ref=row?.ref(x,size);
        const target=ref?.read();
        this.route=null;
        if (target && Math.abs(target.y-y)<4) {
          this.perch=ref;
          this.anchor=target;
          this.nextPlay=Math.max(this.nextPlay,this.clock+1.8);
          return target;
        }
        this.position=this.bound({x,y,size});
        this.relocate();
      }
      return this.bound({x,y,size});
    }
    bound(p) {
      const m=p.size/2+3;
      return {...p,x:clamp(p.x,m,window.innerWidth-m),y:clamp(p.y,m,window.innerHeight-m)};
    }
    // Positions are measured only for layout changes or the start of a trip, never on every frame.
    base() {
      const size=window.innerWidth<=740 ? 30 : 40;
      return this.life?.sill.spot() || this.freeSlots('.workspace-header',size)[0]
        || {x:window.innerWidth/2,y:size/2+2,size};
    }
    freeSlots(selector,size,nearX) {
      const el=this.app.querySelector(selector), r=visible(el);
      if (!r || r.width<140) return [];
      const children=[...el.children].map(visible).filter(Boolean).sort((a,b)=>a.left-b.left);
      const slots=[];
      let left=r.left;
      for (const child of [...children,{left:r.right}]) {
        if (child.left-left>Math.min(size,r.height)+12)
          slots.push({x:nearX===undefined ? (child.left+left)/2 : clamp(nearX,left+size/2+3,child.left-size/2-3),
            y:r.bottom-r.height*.48,size:Math.min(size,r.height*1.03)});
        left=Math.max(left,child.right);
      }
      return slots;
    }
    perches() {
      const origin=this.base(), {size}=origin;
      const spots=[origin], composer=visible(this.session.composer);
      if (composer && !visible(this.session.jump) && !visible(this.session.planButton)) {
        const y=(visible(this.session.composer.parentElement)?.top ?? composer.top)-size*.44;
        for (const ratio of [.1,.48,.86]) spots.push(this.bound({x:composer.left+composer.width*ratio,y,size}));
      }
      if (window.innerWidth<600) return spots;
      const rails=['.session-chat-header','.workspace-terminal-header','.file-tab-strip','.session-task-header','.workspace-header'];
      for (const selector of rails) spots.push(...this.freeSlots(selector,size));
      return spots;
    }
    travel(end,duration) {
      this.action=null;
      this.perch=null;
      this.dock=end;
      this.route=this.reduced.matches ? null : {from:this.position,start:this.clock,duration};
      this.invalidate();
    }
    cancelTrip() {
      this.dock=this.route=null;
      this.invalidate();
    }
    relocate() {
      this.perch=null;
      if (this.quiet) {this.layout();return;}
      const near=new window.AgentBotPetStage(this).nearest();
      this.travel(null,near?clamp(near.distance/480,.5,2.25):1);
      this.perch=near?.ref;
      this.layout();
    }
    explore(forced=false) {
      this.schedulePlay();
      if (this.life?.state?.action==='work') return;
      if (this.drag || this.route || this.show || this.reduced.matches || this.seconds!==undefined || !this.position) return;
      if (!forced && (this.quiet || this.menu || this.notices.size || this.typingUntil>Date.now()
        || (window.AgentBotPetStage.pageSelection() && this.life?.cue?.kind!=='selection') || document.querySelector('dialog[open]'))) return;
      if (!forced && this.life) return this.life.explore();
      if (!forced && !this.cue && this.world.due()) {this.startShow(this.world.choose(),false);return;}
      if (!forced && Date.now()-this.lastInput>180000) {this.play('sleep',45);return;}
      const files=this.app.filesPanel;
      const browsing=visible(files?.content) || visible(files?.navigation);
      if (this.prefs.mode!=='super' && ((this.large && !browsing) || Math.random()<(browsing ? .24:.58))) {
        const catalog=window.AgentBotPetBehavior;
        const props=catalog.keys('prop').map(id=>catalog.get('prop',id).pose).filter(Boolean);
        this.lastTrick=pick(props,this.lastTrick);
        this.play(this.lastTrick,random(4,8));
      } else this.startShow(null,forced);
    }
    layout() {
      this.world.dirty=true;
      const r=visible(this.home);
      if (r && !this.onHome && !this.quiet) {
        const entrance=pick(entrances,this.read(this.entranceKey,'','sessionStorage'));
        this.save(this.entranceKey,entrance,'sessionStorage');
        this.entryRim=visible(this.session.composer)?.top;
        this.play(entrance,entrance==='wake'?1.58:1.12);
      }
      if (Boolean(r)!==this.onHome) {
        this.endShow();
        this.route=this.dock=null;
        if (!r) this.action=null;
        this.onHome=Boolean(r);
      }
      this.large=this.onHome && !this.perch && !this.dock;
      if (this.large) this.anchor={x:r.left+r.width*.5,y:r.top+r.height*.5,size:r.width};
      else if (!this.drag) {
        const next=this.dock || this.perch?.read() || this.base();
        const trip=this.route;
        // The header can finish laying out while the welcome animation is in flight.
        if (trip?.sending && this.anchor && Math.hypot(this.anchor.x-next.x,this.anchor.y-next.y)>8) {
          const remaining=Math.max(.24,trip.duration-(this.clock-trip.start));
          Object.assign(trip,{from:this.position,start:this.clock,duration:remaining});
        }
        this.anchor=next;
      }
      this.dirty=false;
    }
    motion(p) {
      if (this.route.body) return this.fall(p,this.route);
      const trip=this.route, a=trip.from, z=this.anchor;
      const t=clamp((this.clock-trip.start)/trip.duration);
      p.lookX=Math.sign(z.x-a.x)*.89;
      const point=window.AgentBotPetShow.transfer(a,z,t,p);
      if (t===1) this.route=null;
      return point;
    }
    pose() {
      const clock=this.clock, now=Date.now(), still=this.reduced.matches || this.paused;
      if (this.action && clock>=this.action.start+this.action.duration) this.action=null;
      const scrolling=this.perch?.pane && now<this.fileScrollUntil;
      if (!this.quiet && !this.show && !this.action && !this.route && !this.drag && this.seconds===undefined) {
        // Installation is scheduled work, independent of the idle/typing timer.
        if (this.life?.decorations.target) {
          if (this.perch?.kind!=='trim') this.life.decorations.settle();
        } else if (this.life?.routine.active) this.life.routine.settle();
        else if (!scrolling && clock>=this.nextPlay) this.explore();
      }
      if (this.perch && !this.show && !this.drag) {
        const next=this.perch.read();
        if (next) this.anchor=next;
        // Once its row scrolls away, wait for the list to settle before sampling a new one.
        else if (scrolling) this.anchor=this.position;
        else if (!this.drop()) this.relocate();
      }
      const act=this.dragged && this.drag?'carry':this.seconds!==undefined && !this.paused?'restart':
        this.action?.name || this.life?.pose() || (this.busy() && !this.quiet && clock%12<5?'work':'idle');
      const beat=this.action ? clamp((clock-this.action.start)/this.action.duration):0;
      const sleepy=act==='sleep' || act==='wake' && beat<.34;
      const target=this.typingUntil>now?{x:this.anchor.x,y:window.innerHeight+120}
        :this.focus?.until>now ? this.focus : this.mouse?.until>now ? this.mouse : null;
      const relative=this.position || this.anchor;
      const aim=target && !sleepy && !this.quiet;
      const tx=aim?clamp((target.x-relative.x)/210,-1,1):.65*Math.sin(clock*.94)*Math.cos(clock*.47);
      const ty=aim?clamp((target.y-relative.y)/180,-1,1):.24*Math.cos(clock*1.32);
      const blend=1-Math.exp(-9*this.dt);
      this.lookX=mix(this.lookX,still?0:tx,blend);
      this.lookY=mix(this.lookY,still?0:ty,blend);
      if (clock>this.blinkAt+.22) this.blinkAt=clock+(Math.random()<.12 ? .14:random(2.2,5.7));
      const eye=still?1:sleepy || (act==='boot' && beat<.4)?0:clamp(Math.abs(clock-this.blinkAt-.1)/.092);
      const lamp=act==='restart'?'#ffbf40':this.lampUntil>clock?this.lamp:
        this.session.headStatus==='waiting_for_approval'?'#ffbc3d':this.busy()?'#38efad':'#13eef6';
      const p={clock,act,beat,seconds:this.seconds,eye,lamp,light:still ? .3 : .58+.36*Math.sin(clock*(this.lampUntil>clock?15:3.1)),
        lookX:this.lookX,lookY:this.lookY,tilt:still?0:this.lookX*.105+.036*Math.sin(clock*1.7),
        squash:still?0:.014*Math.sin(clock*2.4),lean:0,stride:0,step:0,air:0,clip:0,opacity:1};
      let point=this.drag ? this.position : this.route ? this.motion(p) : {...this.anchor};
      if (this.perch && this.suit && !this.quiet && this.seconds===undefined) {
        p.body=this.suit.body;p.outfit=this.suit.hat;
      }
      if (this.show) {
        point=this.show.sample(p);
        if (!point) {
          this.endShow();
          point=this.position;
          this.relocate();
        } else if (clock-this.show.start>=this.show.duration) {
          const cue=this.cue;
          this.perch=this.show.plan.landing;
          this.suit=this.show.script.suit;
          this.behavior.finish(this.show.name,this.show.script);
          this.show.finished=true;
          this.life?.completed(this.show);
          this.recent=[this.perch.el,...(this.recent || [])].slice(0,3);
          if (this.perch.kind==='shelf') {
            this.perch=null;
            this.dock=point;
          }
          this.anchor=point;
          this.large=false;
          const leaveDoor=this.show.directive?.op==='unload';
          this.endShow();
          // Step away from the door so the house stays clickable.
          if (leaveDoor) this.travel(null,1.1);
          if (cue?.until>clock+.75) {this.cue=cue;this.nextPlay=clock+.75;}
        }
      } else if (!still && !this.route && !this.drag) {
        const u=ease(clamp(beat*1.55)), wave=Math.sin(beat*Math.PI), lift=arc(clamp(beat*1.42));
        if (this.large) point.y-=2.6*(1-Math.cos(clock*1.55));
        if (act==='drop' || act==='slide' || act==='side') {
          if (act==='drop') {
            point.y-=Math.min(170,this.anchor.y)*((1-u)-.06*Math.sin(beat*14)*wave);
            p.squash=-.17*arc(clamp((beat-.53)/.23));
          } else {
            const direction=act==='side'?-1:1;
            point.x+=direction*Math.min(224,window.innerWidth*.4)*(1-u);
            p.lean=direction*.32*Math.sin(beat*Math.PI*2)*wave;
            p.step=Math.sin(beat*25)*(1-u);p.stride=Math.cos(beat*25)*(1-u);
            if (act==='side') p.tilt+=.3*(1-u);
          }
          p.opacity=clamp(beat*6);
        } else if (act==='peek') {
          const rim=this.entryRim || this.anchor.y+this.anchor.size*.5;
          point.y=mix(rim+.55*point.size,this.anchor.y,u)-wave*9;
          p.clip=clamp((point.y+point.size*.5-rim)/(point.size*1.3));p.tilt-=wave*.16;
        } else if (act==='warp') {
          p.opacity=u;point.size*=.35+.65*u;
        } else if (act==='boot') {
          p.opacity=clamp(beat*5);p.light=beat<.4?0:.9;p.tilt-=.15*(1-u);
        } else if (act==='joy' || act==='startle') {
          const room=Math.max(0,point.y-point.size*.5);
          p.air=lift;point.y-=Math.min(point.size*.28,room)*lift;p.squash=.055*Math.sin(beat*12);
        } else if (act==='music') {
          p.tilt+=.18*Math.sin(7*clock);p.squash+=.04*Math.sin(14*clock);
        } else if (sleepy) {
          p.tilt=.17;p.squash=-.09;
        } else if (act==='wake') p.tilt-=.2*Math.sin(beat*13)*wave;
        else if (act==='sad' || act==='ask') p.tilt+=.23;
        else if (act==='work' || act==='laptop') {p.lookY=1;p.tilt=.05*Math.sin(clock*4);}
      }
      if (this.drag) {p.step=Math.sin(clock*11);p.lean=clamp(-this.drag.speed*.14,-.26,.26);}
      this.position=point;
      return p;
    }
    busy() {
      return this.running.size || ['starting','running','tool_running'].includes(this.session.headStatus);
    }
    tick=timestamp=>{
      window.AgentBotPetStage.readWorkspace(this,()=>this.drawFrame(timestamp));
    };
    drawFrame(timestamp) {
      this.frame=undefined;
      this.dt=this.lastFrame?clamp((timestamp-this.lastFrame)/1000,0,.18):.05;
      this.lastFrame=timestamp;
      this.clock+=this.dt;
      const layoutChanged=this.dirty;
      if (layoutChanged && !this.hidden) this.layout();
      const p=this.hidden ? null : this.pose();
      this.currentPose=p?.act;
      this.life?.habitat.tick();
      this.life?.shelf.tick(this.clock);
      this.life?.sill.tick(this.clock);
      this.world.tick();
      if (p) this.drawPet(p);
      if (this.bubble && (layoutChanged || !this.bubble.matches(':hover') && !this.bubble.contains(document.activeElement))) this.placeNotice();
      if (this.menu && !this.menuAnchor && !this.menu.matches(':hover')) this.place(this.menu);
      if (this.frame) return;
      if (this.reduced.matches || this.paused) {
        if (this.prefs.until>Date.now()) this.timer=setTimeout(this.resume,Math.min(3600000,this.prefs.until-Date.now()));
        return;
      }
      if (this.hidden && !this.world.active && !this.life?.habitat.backgroundEnabled && !this.life?.shelf.buttons.size && !this.life?.shelf.reel) return;
      // Long stationary jobs can run for hours. Keep full frame rate for travel.
      const atBench=this.show?.directive?.op==='shift' &&
        (this.show.step?.id==='production' || this.show.step?.id==='pose');
      if (this.show && !atBench) {this.frame=window.requestAnimationFrame(this.tick);return;}
      const fast=!this.hidden && (this.drag || this.route || this.action || Math.abs(this.blinkAt-this.clock)<.28
        || this.mouse?.until>Date.now());
      this.timer=setTimeout(()=>{
        this.timer=undefined; this.frame=window.requestAnimationFrame(this.tick);
      },atBench?24:fast || this.world.moving?16:55);
    }
    drawPet(p) {
      const node=this.node, {x,y,size}=this.position;
      p.load ??= this.life?.state?.pack?.used;
      this.world.react(p);
      this.life?.outfit(p);
      const px=window.devicePixelRatio || 1;
      const snap=n=>Math.round(n*px)/px;
      if (this.lastSize!==size || this.lastRatio!==px) {
        node.style.width=node.style.height=size+'px';
        this.rig.resize(size);this.lastSize=size;this.lastRatio=px;
      }
      node.style.transform='translate3d('+snap(x-size*.5)+'px,'+snap(y-size*.5)+'px,0)';
      node.style.opacity=String(p.opacity);
      node.style.clipPath=p.behind?window.KakaPhysics.occlusion(p.behind,x,y,size):
        p.clip?'inset(-30% -30% '+(p.clip*130)+'% -30%)':'';
      this.shadow.style.opacity=String((1-p.air)*.4);
      node.toggleAttribute('data-installing',this.perch?.kind==='trim' || this.perch?.kind==='routine');
      node.toggleAttribute('data-travel',Boolean(this.show || this.route || (this.perch?.pane && Date.now()<this.fileScrollUntil)) ||
        (entrances.includes(p.act) && p.beat<.7));
      if (node.dataset.pose!==p.act) node.dataset.pose=p.act;
      if (this.life?.atelier?.busy) {
        const side=x<65?'left':x>window.innerWidth-65?'right':'center';
        if(node.dataset.side!==side)node.dataset.side=side;
        node.toggleAttribute('data-below',y<size*.55+28);
      }
      this.rig.draw(p);
    }
    restart(status) {
      this.seconds=status?.phase==='countdown'?status.remainingSeconds:undefined;
      if (this.seconds!==undefined) {this.endShow();this.world?.clear();}
      this.invalidate();
    }
    activity(data) {
      if (!data?.id || !this.node) return;
      const {id,type}=data;
      const end=['turn_completed','turn_failed','turn_cancelled'].includes(type);
      if (end) {
        this.running.delete(id);
        if (this.untilTask===id) {this.untilTask=null;this.resume();}
      } else if (type==='turn_started' || type==='approval_resolved') this.running.add(id);
      if (type==='approval_resolved' || type==='turn_started') {
        if (this.notices.delete(id)) this.showNotices();
      }
      const state=mood[type];
      if (!state || this.hidden || this.life?.visitor || this.paused || !this.prefs.alerts || document.hidden) return;
      this.endShow();
      const [label,act,lamp]=state;
      this.lamp=lamp;this.lampUntil=this.clock+3;
      if (!this.quiet && !this.drag && !this.route && !this.sleeping) this.play(act,2.2);
      else this.invalidate();
      if (this.session.task?.id===id && !this.session.newDraft && visible(this.session.chat)) return;
      this.notices.set(id,{title:data.title || '未命名任务',label,lamp});
      this.showNotices();
    }
    clearNotices() {
      clearTimeout(this.noticeTimer);
      this.bubble?.remove();this.bubble=null;
      this.notices.clear();
    }
    showNotices() {
      if (!this.notices.size) {this.clearNotices();return;}
      let bubble=this.bubble;
      if (!bubble) {
        bubble=this.bubble=make('section','pet-bubble');
        bubble.setAttribute('aria-live','polite');
        bubble.setAttribute('aria-label','任务动态');
        bubble.onpointerenter=bubble.onfocusin=()=>clearTimeout(this.noticeTimer);
        bubble.onpointerleave=bubble.onfocusout=()=>this.expireNotices();
        document.body.append(bubble);
      }
      bubble.replaceChildren();
      const close=make('button','pet-dismiss','×');
      close.type='button'; close.setAttribute('aria-label','关闭任务提醒');
      close.onclick=()=>this.clearNotices();
      bubble.append(close);
      for (const [id,{title,label,lamp}] of this.notices) {
        const task=make('button','pet-notice');
        task.type='button';
        task.style.setProperty('--pet-lamp',lamp);
        task.append(make('span','',title),make('strong','',label));
        task.onclick=()=>{this.clearNotices();if(id!==null)void this.session.choose(id);};
        bubble.append(task);
      }
      this.placeNotice();
      this.expireNotices();
    }
    get sleeping() {
      return this.action?.name==='sleep' || this.life?.resting;
    }
    placeNotice() {
      const el=this.bubble, point=this.position || this.anchor;
      const header=visible(this.app.querySelector('.workspace-header')) || visible(this.headerButton);
      const gap=7, w=el.offsetWidth;
      const top=(header?.bottom || 0)+gap;
      // "Away" means visiting another city, which can still be the visible task.
      const awake=point && !this.hidden && !this.sleeping && !this.node.hasAttribute('data-elsewhere');
      const above=awake ? point.y-point.size*.5-gap : 0;
      const composer=visible(this.session.composer);
      const available=left=>{
        const overlaps=composer && left+w>composer.left-gap && left<composer.right+gap;
        return (overlaps ? composer.top : window.innerHeight)-gap;
      };
      let left=(window.innerWidth-w)/2, bottom=available(left), y=top;
      if (above>top) {
        const x=clamp(point.x-w/2,gap,window.innerWidth-w-gap);
        const limit=available(x);
        el.style.setProperty('--pet-notice-space',Math.max(0,limit-top)+'px');
        const height=el.offsetHeight;
        if (Math.min(above,limit)-top>=height) {
          left=x;
          bottom=limit;
          y=Math.min(above,limit)-height;
        }
      }
      el.style.setProperty('--pet-notice-space',Math.max(0,bottom-top)+'px');
      el.style.left=Math.round(left)+'px';
      el.style.top=Math.round(y)+'px';
    }
    expireNotices() {
      clearTimeout(this.noticeTimer);
      this.noticeTimer=setTimeout(()=>{
        if (!this.bubble?.matches(':hover') && !this.bubble?.contains(document.activeElement)) this.clearNotices();
      },6500);
    }
    updateHeader() {
      this.life?.habitat.update();
      const button=this.headerButton;
      if (!button) return;
      const life=this.life?.state;
      this.life?.sill?.render();
      const state=this.hidden?'hidden':this.paused?'paused':this.quiet?'quiet':life?.away?'away':'active';
      const label={hidden:'已隐藏',paused:'已暂停',quiet:'安静陪伴',away:'旅行中',active:'陪伴中'}[state];
      const trip=life?.outing;
      const cue=this.show?.directive;
      const progress=cue?.total>1?' · '+(cue.index+1)+'/'+cue.total:trip && trip.index<trip.calls.length?' · '+(trip.index+1)+'/'+trip.calls.length:'';
      const title='kaka · '+(['active','away'].includes(state) && life?.label ? this.life.activityLabel+progress : label);
      const detail=life ? '饱腹 '+Math.round(life.food)+' · 精力 '+Math.round(life.energy)+' · 体力 '+Math.round(life.stamina ?? 90) : '';
      button.dataset.state=state;
      button.dataset.tooltip=title;
      button.dataset.tooltipDetail=this.hidden?'':detail;
      button.setAttribute('aria-label',title+'，打开宠物菜单');
      if (this.menuStatus) {
        this.menuStatus.textContent=title;
        if (detail) this.menuStatus.append(make('span','',detail));
      }
    }
    place(el) {
      if (el===this.menu && this.menuAnchor) {
        const anchor=this.menuAnchor.getBoundingClientRect();
        el.style.maxHeight=Math.max(100,window.innerHeight-anchor.bottom-14)+'px';
        el.style.left=Math.round(clamp(anchor.right-el.offsetWidth,7,window.innerWidth-el.offsetWidth-7))+'px';
        el.style.top=Math.round(anchor.bottom+7)+'px';
        return;
      }
      if (!this.position) return;
      const {x,y,size}=this.anchor || this.position, w=el.offsetWidth,h=el.offsetHeight;
      const gap=size*.5+8;
      if (this.menu===el && (this.large || h>Math.max(y,window.innerHeight-y)-gap-7)
        && Math.max(x,window.innerWidth-x)>gap+w+7) {
        el.style.left=Math.round(x>window.innerWidth/2 ? x-gap-w:x+gap)+'px';
        el.style.top=Math.round(clamp(y-size*.5,7,window.innerHeight-h-7))+'px';
        return;
      }
      const left=clamp(x-w*.5,7,window.innerWidth-w-7);
      const above=y-size*.5-h-7;
      el.style.left=Math.round(left)+'px';
      el.style.top=Math.round(clamp(above>=7?above:y+size*.5+7,7,window.innerHeight-h-7))+'px';
    }
    closeMenu() {
      clearTimeout(this.effectTimer);
      this.menuAnchor?.setAttribute('aria-expanded','false');
      this.menuAnchor=this.menuStatus=null;
      this.menu?.remove();this.menu=null;
    }
    bindEffectButton(button,kind) {
      const {name}=effects[kind];
      button.setAttribute('aria-label',name);
      let touch, held=false, keyboard=false;
      const cancel=()=>clearTimeout(this.effectTimer);
      const leave=e=>{
        if(e.pointerType==='touch' || e.buttons) return;
        cancel();
        const panel=this.menu;
        if(panel?.classList.contains('pet-effect-menu') && !(keyboard && this.menuAnchor===button))
          this.effectTimer=setTimeout(()=>{if(this.menu===panel) this.closeMenu();},240);
      };
      const open=(focus=false)=>{
        cancel();
        if (button.hidden || button.classList.contains('is-reordering')) return;
        keyboard=focus;
        if (this.menuAnchor!==button) {
          this.closeMenu();
          this.session.quota?.close();
          const panel=this.menu=make('section','pet-menu pet-header-menu pet-effect-menu pet-'+kind+'-menu');
          panel.setAttribute('aria-label',name);
          this.menuAnchor=button;
          button.setAttribute('aria-expanded','true');
          panel.append(make('header','',this.life.habitat.summary(kind)),this.effectControl(kind));
          panel.addEventListener('pointerenter',cancel);
          panel.addEventListener('pointerdown',()=>{keyboard=false;});
          panel.addEventListener('pointerleave',leave);
          document.body.append(panel);
          this.place(panel);
        }
        if(focus) this.menu.querySelector('input').focus({preventScroll:true});
      };
      button.setAttribute('aria-expanded','false');
      button.addEventListener('pointerenter',e=>{
        if (e.pointerType==='touch' || e.buttons) return;
        if(this.menu && !this.menu.classList.contains('pet-effect-menu')) return;
        cancel();
        if(this.menuAnchor!==button) this.effectTimer=setTimeout(()=>open(),240);
      });
      button.addEventListener('pointerleave',leave);
      button.addEventListener('pointerdown',e=>{
        cancel();
        held=false;
        if (e.pointerType!=='touch') return;
        touch=e;
        this.effectTimer=setTimeout(()=>{held=true;open();},460);
      });
      const release=()=>{if(touch) cancel();touch=null;};
      button.addEventListener('pointermove',e=>{
        if(touch && Math.hypot(e.clientX-touch.clientX,e.clientY-touch.clientY)>7) release();
      });
      button.addEventListener('pointerup',release);
      button.addEventListener('pointercancel',release);
      button.addEventListener('click',e=>{
        if (!held || !e.detail) this.toggleEffect(kind);
        held=false;
      });
      button.addEventListener('keydown',e=>{
        if (e.key==='ArrowDown') {e.preventDefault();open(true);}
      });
      button.addEventListener('contextmenu',e=>{
        e.preventDefault();
        if(e.pointerType==='touch') held=true;
        open(true);
      });
      button.parentElement.addEventListener('scroll',()=>{
        cancel();
        if (this.menuAnchor===button) this.closeMenu();
      },{signal:this.abort.signal});
    }
    toggleEffect(kind) {
      const {key,last}=effects[kind];
      const value=this.effectValues[key];
      this.applyEffect(kind,last ? (value ? 0 : this.effectValues[last]) : !value);
      this.saveEffect(kind);
    }
    syncEffects(prefs) {
      if (prefs?.revision>this.savedEffects.revision) this.savedEffects={...this.savedEffects,...prefs};
      if (!this.activityWrite && this.savedEffects.revision>=0) {
        const before=this.prefs.mode;
        for (const [key,value] of Object.entries(activityDefaults)) this.prefs[key]=this.savedEffects[key] ?? value;
        if (before!==this.prefs.mode) this.resume();
      }
      for (const [kind,{key,last}] of Object.entries(effects)) {
        if (this.effectWrites.has(kind) || this.effectInputs.get(kind)?.isConnected) continue;
        if (last) this.effectValues[last]=this.savedEffects[last];
        const value=this.savedEffects[key];
        if (value!==this.effectValues[key]) this.applyEffect(kind,value);
      }
    }
    saveActivity(prefs,initialize=false) {
      const write=this.activityWrite=Promise.resolve(this.activityWrite).then(async()=>{
        if (this.abort.signal.aborted) return;
        try {
          const data=await this.life.request({op:'save',prefs,initialize});
          if (!data?.prefs || this.abort.signal.aborted) return;
          if (initialize) this.save(settingsKey,{until:this.prefs.until});
          this.syncEffects(data.prefs);
        } catch {
          if (this.abort.signal.aborted) return;
          this.notices.set(null,{title:'咔咔设置保存失败，请重试',label:'',lamp:'#f5bb64'});
          this.showNotices();
        }
      }).finally(()=>{
        if (this.activityWrite!==write || this.abort.signal.aborted) return;
        this.activityWrite=undefined;
        this.syncEffects();
      });
    }
    saveEffect(kind) {
      this.effectInputs.delete(kind);
      const {key,last,name}=effects[kind];
      const value=this.effectValues[key];
      if (last && value) this.effectValues[last]=value;
      if (!this.life) {
        if (kind==='pet') {this.prefs.hidden=value;this.save(settingsKey,this.prefs);}
        return;
      }
      // Serialize changes to each setting without blocking the other switches.
      const send=()=>this.life.request({op:'save',prefs:{[key]:value}});
      const pending=this.effectWrites.get(kind);
      const request=pending ? pending.then(send) : send();
      const finish=(data)=>{
        if (this.abort.signal.aborted) return;
        const latest=this.effectWrites.get(kind)===write;
        if (latest) this.effectWrites.delete(kind);
        this.syncEffects(data?.prefs);
        if (kind==='decorations' && latest) this.life.resume();
        if (latest && !data) {
          this.notices.set(null,{title:name+(last?'强度':'显示设置')+'保存失败，已恢复上次设置',label:'',lamp:'#f5bb64'});
          this.showNotices();
        }
      };
      const write=request.then(finish,()=>finish());
      this.effectWrites.set(kind,write);
    }
    applyEffect(kind,value) {
      const {key}=effects[kind];
      const before=this.effectValues[key];
      this.effectValues[key]=value;
      if (kind==='pet') {
        if (value) {
          this.endShow();
          this.clearNotices();
          this.life?.imprints.clear();
          this.drag=this.route=this.perch=this.dock=this.action=null;
          if (!this.life) this.world.clear();
        }
        this.node.hidden=value;
        this.syncArt();
        this.updateHeader();
        const visibility=this.menu?.querySelector('.pet-visibility');
        if (visibility) {
          if (this.menuAnchor) this.settings(this.menuAnchor,visibility.open);
          else this.closeMenu();
        }
      } else if (kind==='pieces') {
        this.life.shelf.refresh(true);
        this.life.terrain.dirty=true;
      } else if (kind==='decorations') {
        this.life.decorations.update();
      } else if (kind==='routes') {
        this.life.habitat.changed=true;
      } else if (kind==='weather') {
        if (value && !before) this.world.dismissed=undefined;
        this.world.lastDraw=undefined;
        this.life?.habitat.updateButtons();
      } else {
        this.life.habitat.updateOpacity();
        if (!!value!==!!before) this.updateHeader();
        else this.life.habitat.updateButtons();
      }
      this.updateVisibilityMenu();
      for (const row of document.querySelectorAll('.pet-strength[data-effect="'+kind+'"]')) this.paintEffectControl(row);
      this.invalidate();
    }
    paintEffectControl(row) {
      const n=this.effectValues[effects[row.dataset.effect].key];
      const text=n?n+'%':'关闭';
      const slider=row.querySelector('input');
      slider.value=n;
      slider.setAttribute('aria-valuetext',text);
      row.querySelector('.pet-strength-value').textContent=text;
    }
    effectControl(kind) {
      const {name,initial}=effects[kind];
      const row=make('label','pet-strength');
      row.dataset.effect=kind;
      const title=make('span','',name+'强度'), input=make('input',''), value=make('span','pet-strength-value');
      input.type='range';input.min='0';input.max='150';input.step='5';
      input.setAttribute('aria-label',name+'强度');
      row.append(title,input,value);
      row.title='默认 '+initial+'%，调到 0 可关闭'+name+'。设置保存在咔咔的服务端存档中。';
      this.paintEffectControl(row);
      input.oninput=()=>{
        this.effectInputs.set(kind,input);
        this.applyEffect(kind,Number(input.value));
      };
      input.onchange=()=>this.saveEffect(kind);
      return row;
    }
    updateVisibilityMenu() {
      if (!this.menu) return;
      for (const button of this.menu.querySelectorAll('[data-show]')) {
        const {key,inverted}=effects[button.dataset.show];
        const value=this.effectValues[key];
        button.setAttribute('aria-pressed',String(inverted ? !value : !!value));
      }
    }
    settings(anchor,keepVisibility=false) {
      if (this.hidden && !anchor) {this.toggleEffect('pet');return;}
      if (!this.node) return;
      this.closeMenu();this.clearNotices();
      this.endShow();
      if (this.route) this.cancelTrip();
      const menu=this.menu=make('section','pet-menu pet-controls');
      menu.setAttribute('aria-label','AgentBot 宠物设置');
      if (anchor) {
        this.menuAnchor=anchor;
        anchor.setAttribute('aria-expanded','true');
        menu.classList.add('pet-header-menu');
      }
      const item=(parent,text,fn,checked,icon)=>{
        const btn=make('button','',text);btn.type='button';
        if (icon) btn.prepend(this.app.createIcon(icon));
        if (checked!==undefined) btn.setAttribute('aria-pressed',String(checked));
        btn.onclick=()=>{this.closeMenu();fn();};
        parent.append(btn);return btn;
      };
      const sub=(parent,label,icon,value)=>{
        const details=make('details',''), summary=make('summary','',label);
        summary.prepend(this.app.createIcon(icon));
        if (value) summary.append(make('span','pet-current',value));
        details.append(summary);parent.append(details);
        details.ontoggle=()=>{
          if (!menu.isConnected) return;
          if (details.open) for (const other of menu.querySelectorAll('details[open]')) if (other!==details) other.open=false;
          if (parent.classList.contains('pet-activities')) menu.scrollTop=0;
          this.place(menu);
        };
        return details;
      };
      const change=values=>{
        Object.assign(this.prefs,values);
        if (!this.life) this.save(settingsKey,this.prefs);
        else if ('until' in values) this.save(settingsKey,{until:values.until});
        else this.saveActivity(values);
        this.resume();
      };
      const available=!this.paused && !this.hidden && !this.reduced.matches;
      const header=make('header','pet-status');
      if (this.headerButton) {
        this.menuStatus=make('div','pet-status-text');
        header.append(this.menuStatus);
        this.updateHeader();
      }
      if (!this.hidden && this.life?.visitor) item(header,'叫 kaka 过来',()=>this.life.summon());
      else if (available && !this.large) item(header,this.onHome?'回到首页中央':'回家',()=>this.travel(null,.84));
      if (header.childElementCount) menu.append(header);

      const controls=make('div','pet-group');
      menu.append(controls);
      if (this.life) {
        const visibility=sub(controls,'显示设置','preview');
        visibility.className='pet-visibility';
        visibility.open=keepVisibility;
        for (const kind of ['pieces','pet','background','weather','decorations','routes']) {
          const button=make('button','','显示'+(kind==='weather'?'天气':effects[kind].name));
          button.type='button';
          button.dataset.show=kind;
          button.onclick=()=>this.toggleEffect(kind);
          visibility.append(button);
        }
        this.updateVisibilityMenu();
      }
      const modes={quiet:'安静',natural:'自然',lively:'调皮',super:'超级活跃'};
      const mode=sub(controls,'活跃程度','activity',modes[this.prefs.mode]);
      for (const [key,label] of Object.entries(modes))
        item(mode,label,()=>change({mode:key}),this.prefs.mode===key);
      if (this.paused) item(controls,'恢复活动',()=>{this.untilTask=null;change({until:0});},undefined,'sun');
      else {
        const pause=sub(controls,'安静一会儿','moon');
        for (const [label,minutes] of [['15 分钟',15],['1 小时',60]])
          item(pause,label,()=>change({until:Date.now()+60000*minutes}));
        if (this.session.task && ['starting','running','tool_running','waiting_for_approval'].includes(this.session.headStatus))
          item(pause,'直到当前任务结束',()=>{this.untilTask=this.session.task.id;this.resume();});
      }

      if (available && !this.life?.visitor) {
        const play=make('div','pet-group pet-activities');
        menu.append(play);
        const together=sub(play,'和 kaka 一起玩','paw');
        item(together,'随机互动',()=>this.explore(true));
        if (this.life && !this.quiet && !this.life.elsewhere) {
          if (!this.life.walking && !this.life.panel.visible && this.life.city) {
            item(together,'一起去探险',()=>this.life.invite());
            if(this.life.local?.next)item(together,'一起'+this.life.local.next.label,()=>this.life.invite('project'));
            if(this.life.habitat.climb())item(together,'一起去登山',()=>this.life.invite('summit'));
          }
          if (this.life.terrain) {
            const toys=make('div','pet-programs');
            together.append(toys);
            const verbs={take:'收集材料',build:'动手组装',ride:'试开丰收货车',fish:'湖边钓鱼',plant:'种一朵花',water:'给小花浇水',mine:'敲文字',roll:'滚动图标',throw:'抛接道具',carry:'举起道具',surf:'借道具滑行',swing:'荡秋千',spell:'数字魔法',hide:'捉迷藏',bounce:'踩弹簧',glow:'点亮星光',help:'召唤分身'};
            for(const [v,title] of Object.entries(verbs)){
              if(!this.life.city&&['build','plant','water'].includes(v))continue;
              if(v==='water'&&!this.life.shop?.sites.some(p=>p.item==='bloom')||v==='take'&&!this.life.shop?.remaining.length)continue;
              if(v==='help'&&!this.life.shop?.helper||v==='ride'&&!this.life.shop?.made.includes('cart')||v==='build'&&this.life.shop?.remaining.length)continue;
              item(toys,title,()=>this.life.playWith(v));
            }
          }
        }
        if (this.seconds===undefined) {
          const shows=make('div','pet-programs');
          sub(play,'点播表演','video').append(shows);
          const stage=new window.AgentBotPetStage(this);
          for (const key of this.behavior.options('goal',stage))
            item(shows,window.AgentBotPetBehavior.get('goal',key).label,()=>this.startShow(key));
          const season=sub(play,'四季与圣诞','sun');
          season.append(this.effectControl('weather'));
          const scenes=make('div','pet-programs');
          season.append(scenes);
          for (const key of this.behavior.options('environment',stage))
            item(scenes,window.AgentBotPetBehavior.get('environment',key).label,()=>this.startShow(key));
          item(season,'自动出现',()=>change({seasons:this.prefs.seasons===false}),this.prefs.seasons!==false);
          if (this.world.active) item(season,'收起场景',()=>this.world.dismiss());
        }
      }

      const options=make('div','pet-group');
      menu.append(options);
      item(options,'任务提醒',()=>change({alerts:!this.prefs.alerts}),this.prefs.alerts,'bell');
      if (this.life) item(options,'设置',()=>this.life.panel.open(),undefined,'file-config');
      else item(options,'隐藏宠物',()=>this.toggleEffect('pet'),undefined,'preview');
      if (this.reduced.matches) menu.append(make('small','','减少动态效果已开启'));
      document.body.append(menu);this.place(menu);
      menu.querySelector(keepVisibility?'[data-show="pet"]':'summary')?.focus({preventScroll:true});
    }
  }
  window.AgentBotWorkspacePet=WorkspacePet;
})();
