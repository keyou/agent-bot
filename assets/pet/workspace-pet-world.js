// The pet conducts a scene, then leaves. The sky, garden and visitors share its clock
// but have independent lifetimes. No timers, input targets or extra animation loops.
(() => {
  const {sin,cos,PI,min,max}=Math;
  const clamp=n=>max(0,min(1,n));
  const ease=(t,a,b)=>{const u=clamp((t-a)/(b-a));return u*u*(3-2*u);};
  const catalog=window.AgentBotPetBehavior;
  const entries=[
    ['christmas','圣诞奇遇','santa'],['fir','点亮圣诞树','santa'],['deer','驯鹿来访','santa'],
    ['snow','漫天飞雪','wizard'],['rain','云间细雨','explorer'],['storm','远方雷雨','wizard'],
    ['cloud','流云漫游','pilot'],['mist','晨雾弥漫','wizard'],['flower','种一簇花','leaf'],['tree','种一棵果树','leaf'],
  ];
  const planting=id=>['flower','tree','fir','christmas'].includes(id);
  const rainy=id=>id==='rain'||id==='storm';
  function occupied(x,y) {
    const el=document.elementFromPoint?.(x,y);
    return el && !el.closest('.workspace-pet') && el.closest(
      'textarea,input,button,a,summary,dialog,p,h1,h2,h3,li,svg,img,.session-message,.session-usage,.session-prompt-queue,'+
      '.session-composer,.line,.workspace-terminal,.markdown-body,.session-task,.session-turn-content,.file-toolbar,.session-chat-header,.file-tab-strip');
  }
  // A plot is a strip of space above a UI boundary. The gardener stands to one side.
  function plot(el,top,f,dir) {
    return {el,kind:'garden',read(){
      const w=window.innerWidth,h=window.innerHeight;
      if (el && !el.isConnected) return null;
      const r=el?.getBoundingClientRect() || {left:0,right:w,bottom:h,top:0};
      const l=max(0,r.left),right=min(w,r.right),width=right-l;
      const y=(top?r.top:min(h,r.bottom))-2;
      if (width<122 || y<104 || y>h || (!top && y-r.top<90)) return null;
      const scale=min(1,width/236,h/530);
      const x=l+92*scale+(width-184*scale)*f;
      return {x:x+dir*69*scale,y:y-22*scale,size:48*scale,root:x,base:y,scale};
    }};
  }
  function freeSpace(pt) {
    if (!document.elementFromPoint) return 1;
    let empty=0;
    for (const [dx,dy] of [[0,25],[0,70],[0,116],[-39,39],[39,39],[64,24],[-64,24]]) {
      if (!occupied(pt.root+dx*pt.scale,pt.base-dy*pt.scale)) empty++;
    }
    return empty/7;
  }
  function site(pet) {
    const {composer,left}=pet.session,files=pet.app.filesPanel;
    const panels=window.AgentBotPetStage.floatingBounds(pet.app);
    let best=-1,landing;
    for (const el of [composer,left,files?.content,files?.navigation]) {
      if (!el || window.AgentBotPetStage.inFloatingPanel(el)) continue;
      for (const f of [.05,.95,.5]) {
        const ref=plot(el,el===composer,f,f<.5?1:-1),pt=ref.read();
        if (!pt || behindPanel(panels,pt)) continue;
        const score=freeSpace(pt)+pet.behavior.random()*.22+pt.scale*.1;
        if (score>best) {best=score;landing=ref;}
      }
    }
    if (!landing && panels.length) {
      for (const f of [.9,.1,.5]) {
        const ref=plot(null,false,f,f<.5?1:-1),pt=ref.read();
        if (pt && !behindPanel(panels,pt)) return {landing:ref};
      }
    }
    return {landing:landing || plot(null,false,.9,-1)};
  }
  function behindPanel(panels,pt) {
    return window.AgentBotPetStage.coveredByPanel(panels,pt.root,pt.base-75*pt.scale,150*pt.scale,160*pt.scale);
  }
  class World {
    constructor(pet) {this.pet=pet;this.dirty=true;}
    get strength() {return this.pet.effectValues.weatherStrength/100;}
    get visibleSky() {
      const sky=this.sky;
      if (!sky || sky.ambient || !this.strength) return this.pet.life?.state?.sky;
      return sky.snow?'snow':sky.rain?'rain':sky.kind==='mist'?'fog':sky.kind;
    }
    get active() {return Boolean(this.sky || this.plant || this.visit);}
    get moving() {return Boolean(((this.strength && this.sky && !this.sky.ambient) || this.visit?.flying) && !this.quiet);}
    schedule() {
      const {clock,prefs,behavior}=this.pet;
      this.mode=prefs.mode;
      const gap=prefs.mode==='super'?155:prefs.mode==='lively'?235:340;
      this.next=clock+behavior.range(.65,1.35)*gap*(this.last?1:.52);
    }
    due() {
      const pet=this.pet;
      return !this.plant && !this.visit && (!this.sky || this.sky.ambient) && pet.clock>=this.next && !pet.quiet && pet.prefs.seasons!==false
        && !pet.resizing && !pet.node.matches(':hover') && window.innerHeight>=220;
    }
    choose(date=new Date()) {
      const season=date.getMonth()===11;
      const hour=this.pet.life?.state?.weather?.clock?.hour ?? date.getHours();
      const winter=season || date.getMonth()<2;
      const pool=season?['christmas','christmas','fir','deer','rain','cloud','tree','flower']
        :['cloud','rain','deer','tree','flower','tree','flower'];
      if (winter) pool.push('snow','snow');
      else if (hour>=12 && hour<20) pool.push('storm');
      if (season && date.getDate()>=20 && date.getDate()<=26) pool.push('christmas','fir','christmas','deer');
      if (hour>=5 && hour<9) pool.push('mist','mist');
      if (hour<10) pool.push('flower');
      if (hour>=18) pool.push(season?'christmas':'cloud');
      return this.pet.behavior.pick(pool.filter(k=>k!==this.last));
    }
    syncSky() {
      const {pet,sky}=this, state=pet.life?.state;
      const visible=this.strength>0 && state && (this.dismissed===undefined || state.forecastAt!==this.dismissed) && !pet.quiet && pet.prefs.seasons!==false;
      if (sky && !sky.ambient) {
        // If it is still snowing outside, let the same flakes and drifts carry on after the spell.
        if (!visible || sky.kind!=='snow' || state.sky!=='snow' || !sky.windingDown) return;
        sky.ambient=true;
        sky.duration=Infinity;
      }
      const residual=state?.weather?.snow || sky?.hasSnow || sky?.snow || sky?.flurry;
      const kind=visible && (state.weather?.storm ? 'storm' : {rain:'rain',snow:'snow',cloud:'cloud',fog:'mist'}[state.sky] || (residual?'thaw':null));
      if(!kind) {if(sky){this.sky=null;if(!this.active)this.clear();} return;}
      if(sky?.kind===kind) return;
      this.mount();
      const next=new window.AgentBotPetWeather(this,kind,null,Infinity);
      next.ambient=true;
      this.sky=next;
      this.dirty=true;
      this.canvas.dataset.scene=kind;
    }
    mount() {
      const {pet}=this;
      if (!this.canvas) {
        const c=this.canvas=document.createElement('canvas');
        this.room=null;
        this.w=this.h=0;
        c.className='pet-world';c.setAttribute('aria-hidden','true');
        document.body.prepend(c);this.ctx=c.getContext('2d');
      }
    }
    launch(id,ref) {
      const {pet}=this,brain=pet.behavior;
      const lasting=pet.life?.shelf && (planting(id) || id==='deer');
      if (lasting) {
        pet.life.shelf.grow(({flower:'flowers',tree:'plant',christmas:'fir'})[id]||id,ref);
        if(id!=='christmas'){
          this.last=id;
          this.schedule();
          return;
        }
      }
      this.mount();
      this.last=id;this.dirty=true;
      const make=(Class,kind,lo,hi)=>new Class(this,kind,ref,brain.range(lo,hi));
      if (!lasting && planting(id)) this.plant=make(window.AgentBotPetGarden,id==='christmas'?'fir':id,150,265);
      if (id==='christmas' || id==='deer') this.visit=make(window.AgentBotPetWinter,id,90,158);
      if (id==='christmas' || (!planting(id) && id!=='deer'))
        this.sky=make(window.AgentBotPetWeather,id,74,139);
      this.canvas.dataset.scene=id;
    }
    dismiss() {
      if (this.sky?.ambient) this.dismissed=this.pet.life?.state?.forecastAt;
      this.clear();
    }
    resetScene() {
      if (!this.sky?.ambient) return this.clear();
      this.plant=this.visit=null;
      this.dirty=true;
      this.lastDraw=undefined;
    }
    clear() {
      if (!this.canvas) return;
      this.canvas.remove();
      this.plant=this.visit=this.sky=this.canvas=this.ctx=null;
      this.lastDraw=undefined;
      this.schedule();
    }
    tick() {
      this.syncSky();
      if (!this.active) return;
      const {pet,ctx:c}=this,t=pet.clock;
      for (const slot of ['sky','plant','visit']) {
        const layer=this[slot];
        if (layer && t-layer.start>=layer.duration) this[slot]=null;
      }
      if (!this.active) {this.clear();return;}
      const hidden=!this.strength && !this.plant && !this.visit;
      if (this.canvas.hidden!==hidden) this.canvas.hidden=hidden;
      if (hidden) return;
      // Throttle redraws during interaction without changing the chosen effect strength.
      const interacting=pet.typingUntil>Date.now() || !!pet.resizing || !!window.AgentBotPetStage.pageSelection();
      const interval=interacting ? .12 : this.moving ? 1/32 : this.strength && (this.sky?.rain || this.sky?.snow || this.sky?.flurry) ? 1/25 : 1/12;
      if (t-this.lastDraw<interval && this.w===window.innerWidth && this.h===window.innerHeight) return;
      const dt=min(.2,t-(this.lastDraw??t));
      this.lastDraw=t;
      const w=window.innerWidth,h=window.innerHeight;
      if (!w || !h) return;
      const scale=min(2,window.devicePixelRatio || 1,Math.sqrt(2500000/(w*h)));
      if (w!==this.w || h!==this.h || scale!==this.scale) {
        this.w=w;this.h=h;this.scale=scale;
        this.canvas.width=Math.ceil(w*scale);this.canvas.height=Math.ceil(h*scale);
        c.setTransform(scale,0,0,scale,0,0);c.lineJoin=c.lineCap='round';
        this.dirty=true;
      }
      this.dark=document.documentElement.dataset.workspaceTheme==='dark';
      const inspect=this.checkAt===undefined || t>=this.checkAt || this.dirty && t>=this.checkAt-.66;
      if (inspect) this.checkAt=t+.8;
      const room=pet.life?.panel?.root;
      if (room!==this.room || room && inspect) {
        this.room=room;
        const inset=room ? Math.max(0,h-room.getBoundingClientRect().top) : 0;
        this.canvas.style.clipPath=inset ? 'inset(0 0 '+inset+'px)' : '';
      }
      this.quiet=interacting || !!document.querySelector('dialog[open]:not(.session-image-dialog)') || pet.notices.size>0;
      c.clearRect(0,0,w,h);
      for (const layer of [this.sky,this.plant,this.visit]) {
        if (!layer) continue;
        if (layer===this.sky && !this.strength) continue;
        const time=t-layer.start;
        c.save();
        const incoming=layer.ambient ? 1 : ease(time,0,1.25);
        const outgoing=layer.ambient ? 1 : ease(time,layer.duration,layer.duration-6);
        if (layer===this.sky) {
          const strength=this.strength*outgoing;
          // Only temporary effects fade. Ambient weather uses the slider from the first frame.
          layer.snowAlpha=min(1,strength);
          const density=layer.ambient && layer.kind==='mist' ? pet.life.state.weather?.fogDensity ?? 1 : 1;
          const alpha=strength*incoming*(layer.ambient && !layer.snow ? .76 : 1)*density;
          layer.boost=max(1,alpha);
          c.globalAlpha=min(1,alpha);
        } else {
          c.globalAlpha=incoming*outgoing;
          let point=layer.ref.read();
          if (!point && inspect) {
            const previous=layer.ref;
            layer.ref=site(pet).landing;
            if (this.visit?.ref===previous) this.visit.ref=layer.ref;
            point=layer.ref.read();
          }
          if (!point || (layer===this.plant && behindPanel(window.AgentBotPetStage.floatingBounds(pet.app),point))) {
            c.restore();continue;
          }
          if (inspect) layer.room=freeSpace(point);
          layer.point=point;
          const mouse=pet.mouse;
          const near=mouse?.until>Date.now() && Math.abs(mouse.x-point.root)<100 && Math.abs(mouse.y-point.base+70)<84;
          layer.opacity+=(min(near ? .14 : 1,layer.room<.85 ? .25 : 1)-layer.opacity)*min(1,dt*6);
        }
        layer.draw(time,dt);
        c.restore();
      }
      this.dirty=false;
    }
    react(p) {
      const pet=this.pet;
      if (pet.drag || pet.show || pet.route || pet.quiet) return;
      const shelter=pet.life?.state?.action==='shelter' && this.visibleSky==='rain';
      if ((shelter || (this.sky?.rain && this.sky.drizzle && p.act==='idle')) && pet.position.y>pet.position.size) p.accessory=umbrella;
      if (pet.action || pet.typingUntil>Date.now()) return;
      const target=this.visit?.watch || this.plant?.point;
      if (target && !(pet.focus?.until>Date.now()) && !(pet.mouse?.until>Date.now()) && p.act==='idle') {
        p.lookX=clamp(((target.root??target.x)-pet.position.x)/110+.5)*2-1;
        p.lookY=-.6;
      }
    }
  }
  // Shared drawing helpers and one random source per pet. Generate variation once,
  // rather than re-rolling shapes every frame.
  class Layer extends window.AgentBotPetRig {
    constructor(world,kind,ref,duration) {
      super(world.canvas);
      this.world=world;this.kind=kind;this.ref=ref;this.duration=duration;
      this.brain=world.pet.behavior;this.start=world.pet.clock;this.opacity=1;this.room=1;
    }
    range(a,b) {return this.brain.range(a,b);}
    star(x,y,r,color,n=4) {
      const points=[];
      for (let i=0;i<=n*2;i++) {
        const a=i*PI/n-PI/2,d=i%2?r*(n===4 ? .27 : .5):r;
        points.push([x+cos(a)*d,y+sin(a)*d]);
      }
      this.path(points,null,0,color);
    }
    at(x,y,angle,sx,sy,fn) {
      const c=this.ctx;c.save();c.translate(x,y);c.rotate(angle);c.scale(sx,sy);fn();c.restore();
    }
  }
  function umbrella(p) {
    const c=this.ctx;c.save();c.translate(157,153);c.rotate(.045*sin(p.clock*1.4));
    this.path([[0,-194],[0,9],[0,27,-15,21],[-21,19,-19,12]],'#754453',8);
    this.path([[0,-194],[0,9],[0,27,-15,21],[-21,19,-19,12]],'#ffcd71',4);
    c.translate(-54,-201);
    this.path([[-86,58],[-68,-19,64,-19,93,58],[69,45,46,58],[21,45,0,58],[-22,46,-43,58],[-64,45,-86,58]],'#662845',3,'#ff546b');
    this.path([[-43,58],[-38,22,-14,4,0,2],[41,10,43,46,46,58],[21,45,0,58],[-22,46,-43,58]],null,0,'#ffae52');
    this.path([[0,2],[5,22,0,58],[-21,46,-43,58],[-36,15,0,2]],null,0,'#ff7665');
    this.path([[-62,32],[-53,19,-33,13]],'#fff3cf',4);this.dot(1,1,6,6,'#ffda64');c.restore();
  }
  catalog.register('hat','santa',{draw(){
    this.path([[38,30],[56,-48,116,-45,164,9],[146,4,131,-2],[146,24],[38,30]],'#782334',4,'#ef3452');
    this.box(32,18,126,24,12,'#fff7df','#8e4656',3);
    this.dot(163,9,14,14,'#fff7df','#8e4656',3);
  }});
  catalog.register('atom','summon',{cost:.003,render(scene,{a,p,u,step}){
    const {pet}=scene.script.stage,{kind,from}=step;
    const plantingNow=planting(kind),dir=Math.sign(a.root-a.x);
    p.act='look';p.lookX=dir*.86;p.lookY=plantingNow ? .65 : -.84;
    p.tilt=dir*.23*sin(PI*u);p.finger=dir;
    const x=a.x+dir*a.size*.54,y=a.y+a.size*.23;
    const f=ease(u,.12,.62),endY=plantingNow?a.base:a.y-min(116,a.y*.6);
    const px=x+(a.root-x)*f,py=y+(endY-y)*f-64*f*(1-f);
    const color=plantingNow?'#ffcf58':'#78eaff';
    scene.glow(px,py,24,color,.6);
    scene.sparkle(px,py,6+sin(u*12)*2,color);
    scene.burst(a.root,endY,ease(u,.59,1));
    if (!step.launched && u>=.6) {step.launched=true;pet.world.launch(kind,from);}
    return a;
  }});
  catalog.register('atom','watchSky',{cost:0,render(scene,{a,p,u,step}){
    const world=scene.script.stage.pet.world;
    p.act='look';p.lookY=planting(step.kind) ? .48-u : -.8;
    p.lookX=Math.sign(a.root-a.x)*(.65+.25*sin(u*9));p.tilt=.12*sin(u*6);
    if (rainy(step.kind)) p.accessory=umbrella;
    if (world.visit?.watch) p.lookX=clamp((world.visit.watch.x-a.x)/120+.5)*2-1;
    return a;
  }});
  for (const [kind,label,hat] of entries) catalog.register('environment',kind,{
    label,hat,site:stage=>site(stage.pet),
    compose(s) {
      s.move(s.plan.landing);
      s.add('summon',s.range(1.8,2.55),{kind});
      s.add('watchSky',s.range(5,9),{kind});
    },
  });
  window.AgentBotPetWorld=Object.assign(World,{Layer,ease,occupied});
})();
