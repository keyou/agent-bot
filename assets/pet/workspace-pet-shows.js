// Draw each pose against the current position of the chosen Workspace elements.
(() => {
  const {sin,cos,PI,min,max,abs}=Math;
  const clamp=(n,a=0,b=1)=>max(a,min(n,b));
  const mix=(a,b,t)=>a+(b-a)*t;
  const phase=(t,a,b)=>clamp((t-a)/(b-a));
  const smooth=t=>t*t*(3-2*t);
  const ramp=(t,a,b)=>smooth(phase(t,a,b));
  const arc=t=>4*t*(1-t);
  const go=(a,b,t,h=0)=>({
    x:mix(a.x,b.x,smooth(t)),y:mix(a.y,b.y,smooth(t))-arc(t)*h,size:mix(a.size,b.size,smooth(t)),
  });
  // The rig stretches around its soles and lifts only the swinging foot.
  function gait(p,cycle,t,run=false) {
    p.stride=sin(cycle);
    p.step=cos(cycle)*arc(t);
    p.squash=(p.squash || 0)+abs(p.step)*(run ? .055 : .03);
  }
  const ink='#10284d',ice='#abfdff',blue='#2487ff',mint='#11e0cd',gold='#ffba36',red='#ff5462',white='#fffdf5';
  const colors=[gold,blue,mint,'#bb89ff',red];
  const warm=[red,'#ff903d',gold,white];
  const Catalog=window.AgentBotPetBehavior;
  class PetShow extends window.AgentBotPetRig {
    constructor({name,start,manual,node,script}) {
      super(document.createElement('canvas'));
      this.name=name;this.start=start;this.manual=manual;
      this.script=script;this.duration=script.duration;this.plan=script.plan;
      this.canvas.className='pet-effects';this.canvas.setAttribute('aria-hidden','true');
      node.before(this.canvas);
    }
    measure(step) {
      const {landing,port,tool,stops,room}=this.plan;
      if(this.plan.object?.type==='button'||this.plan.object?.type==='icon'){
        const el=this.plan.object.el;
        if(el.matches(':hover,:focus-within')||window.AgentBotPetStage.busy(el))return false
      }
      this.end=landing.read();
      if (!this.end) return false;
      this.port=port?.read() || {x:this.end.x,y:this.end.y+this.end.size*.45};
      this.stops=step.id==='cast'?[this.port,...stops.map(ref=>ref.read()).filter(Boolean)]:[];
      if (tool && (step.from.el===tool || step.to.el===tool)) {
        const r=tool.getBoundingClientRect();
        if (!tool.isConnected || !r.width || r.bottom<0 || r.top>window.innerHeight || r.right<0 || r.left>window.innerWidth ||
          tool.matches(':hover,:focus-within') || window.AgentBotPetStage.busy(tool)) return false;
        if (room && this.script.stage.pushRoom(tool)!==room) return false;
        this.object={x:r.left+r.width/2,y:r.top+r.height/2,w:r.width,h:r.height};
      }
      const w=window.innerWidth,h=window.innerHeight;
      if (w!==this.w || h!==this.h) {
        this.w=w;this.h=h;
        const scale=min(window.devicePixelRatio || 1,2,Math.sqrt(3000000/(w*h)));
        const c=this.canvas;
        c.width=Math.round(w*scale);c.height=Math.round(h*scale);
        c.style.width=w+'px';c.style.height=h+'px';
        this.ctx.setTransform(scale,0,0,scale,0,0);
        this.ctx.lineCap=this.ctx.lineJoin='round';
      }
      return true;
    }
    // Only a short gap is jumpable. Longer transfers unfold a powered rotor before lift-off.
    static transfer(a,b,t,p,walk=false) {
      const dx=b.x-a.x,dy=b.y-a.y,span=min(a.size,b.size);
      if (t>=1) {p.air=0;return {...b};}
      if (abs(dy)<5 && (walk || abs(dx)<span*3) && abs(a.size-b.size)<8) {
        const cycle=t*PI*2*max(1,Math.round(abs(dx)/24));
        gait(p,cycle,t);p.air=0;
        return go(a,b,t);
      }
      if (abs(dy)>span*1.85 || abs(dx)>span*3.2) {
        const f=phase(t,.13,.87);
        p.rotor=ramp(t,0,.14)*(1-ramp(t,.86,1));
        p.lean=Math.sign(dx)*.13*arc(f);p.air=p.rotor;
        return go(a,b,f,min(a.y*.26,b.y*.26,36));
      }
      const f=phase(t,.13,.9);
      p.squash=-.11*(arc(phase(t,0,.13))+arc(phase(t,.9,1)));
      p.air=arc(f);p.stride=sin(f*PI*2)*.78;
      return window.KakaPhysics.jump(a,b,f,Math.min(span*.45,Math.max(0,Math.min(a.y,b.y)-span*.46)));
    }
    // Borrow only the visual. The source stays in layout with its original hit target.
    borrow(x,y,angle,scale=1) {
      const {tool}=this.plan;
      if (!this.copy) {
        const copy=this.copy=tool.cloneNode(true);
        const style=window.getComputedStyle(tool);
        copy.setAttribute('aria-hidden','true');copy.removeAttribute('id');
        copy.setAttribute('inert','');copy.setAttribute('data-pet-prop','');
        if (tool.localName==='button') {
          copy.removeAttribute('class');copy.removeAttribute('data-tooltip');
          Object.assign(copy.style,{display:'grid',placeItems:'center',padding:'0',border:style.border,
            borderRadius:style.borderRadius,background:style.backgroundColor,font:style.font});
        }
        Object.assign(copy.style,{position:'fixed',top:'0',left:'0',pointerEvents:'none',zIndex:'10',margin:'0',
          color:style.color,width:this.object.w+'px',height:this.object.h+'px'});
        this.mask=tool.animate([{opacity:0},{opacity:0}],{duration:1,fill:'both'});
        this.canvas.after(copy);
      }
      this.copy.style.transform='translate3d('+(x-this.object.w/2)+'px,'+(y-this.object.h/2)+'px,0) rotate('+angle+'rad) scale('+scale+')';
    }
    giveBack() {
      this.copy?.remove();this.mask?.cancel();this.copy=this.mask=null;
    }
    dispose() {this.giveBack();this.letters?.release();this.effects?.dispose();this.canvas.remove();}
    follow(point,angle=0) {
      this.ctx.translate(point.x,point.y);
      const scale=min(point.size,80)/72;this.ctx.scale(scale,scale);
      // Rotate around the same foot joint as the 200-unit puppet.
      this.ctx.translate(0,32.76);this.ctx.rotate(angle);this.ctx.translate(0,-32.76);
    }
    sparkle(x,y,r,color) {
      this.glow(x,y,2.4*r,color,.4);
      this.path([[x,y-r],[x+r*.22,y-r*.2],[x+r*.8,y],[x+r*.22,y+r*.2],[x,y+r],
        [x-r*.22,y+r*.2],[x-r*.8,y],[x-r*.22,y-r*.2]],null,0,color);
    }
    burst(x,y,t) {
      if (t<=0 || t>=1) return;
      for (let i=0;i<11;i++) {
        const a=i*2.4,d=(24+i%4*9)*t*(2-t);
        this.sparkle(x+cos(a)*d,y+sin(a)*d+22*t*t,arc(t)*(3+i%4),colors[i%5]);
      }
    }
    signal(pt,t) {
      if (t<=0 || t>=1) return;
      const r=9+18*t;
      this.dot(pt.x,pt.y,r,r,'#45c9ff19','#40cbff',2*arc(t));
      this.burst(pt.x,pt.y,t);
    }
    sample(p) {
      const t=p.clock-this.start, c=this.ctx;
      const step=this.script.steps.findLast(s=>s.start<=t) || this.script.steps[0];
      if (!this.measure(step)) return null;
      const a=step.grapple?.a || step.from.read(),b=step.to===step.from?a:step.to.read();
      if (!a || !b) return null;
      const action=Catalog.get('atom',step.id);
      if (step.filters) {
        this.effects ??= new window.AgentBotPetEffects(this.canvas);
        this.effects.use(step.filters);
      } else if (this.effects) {
        this.effects.dispose();this.effects=null;
      }
      if (this.copy && !action.borrow) this.giveBack();
      if (this.letters && !action.letters) {this.letters.release();this.letters=null;}
      if (action.letters) {
        this.letters ??= this.plan.word.borrow();
        if (!this.letters?.update()) return null;
      }
      c.clearRect(0,0,this.w,this.h);
      const u=clamp((t-step.start)/step.duration);
      this.step=step;
      const {hat,body}=this.script.suit;
      p.act=step.id;p.air=0;p.tilt=.045*sin(t*3);p.beat=u;
      p.outfit=step.hat || hat;p.body=body;
      if (p.outfit==='spy' && step.id!=='pose') p.spy=1;
      const frame={a,b,p,u,step,dir:Math.sign(b.x-a.x) || 1};
      c.save();
      const pos=action.render(this,frame);
      if (pos && step.cargo) step.cargo(this,pos,frame);
      c.restore();
      if (step.text && pos) this.caption(pos,step.text,u);
      return pos;
    }
    caption({x,y,size},text,u) {
      const c=this.ctx;c.save();c.font='12px system-ui';c.textBaseline='middle';
      const w=min(this.w-12,c.measureText(text).width+20);
      const left=clamp(x-w*.5,6,this.w-6-w),top=y>size*.62+38 ? y-size*.62-34:y+size*.55+7;
      c.globalAlpha=ramp(u,0,.12)*(1-ramp(u,.85,1));
      this.box(left,top,w,26,11,'#132742f2','#5b9ab9');
      c.fillStyle=white;c.fillText(text,left+10,top+13,w-18);c.restore();
    }
    water(a,p,x,y,beat) {
      if (!(x>0 && x<this.w && y>0 && y<this.h && Math.hypot(x-a.x,y-a.y)<a.size*1.5)) return null;
      const side=x<a.x?-1:1;
      p.act='watering';p.faceLeft=side<0;p.beat=beat;p.lookX=.8;p.lookY=.55;
      // The mouth of the spout is at (48,-19) in the rotated can's frame.
      const can=PetShow.wateringCan(beat), scale=a.size/200;
      const sx=a.x+side*scale*(can.x-100+48*cos(can.angle)+19*sin(can.angle));
      const sy=a.y+scale*(can.y-100+48*sin(can.angle)-19*cos(can.angle));
      for (let i=0;i<17;i++) {
        const t=(beat-.22-i*.029)/.18;
        if (t<0 || t>1) continue;
        this.dot(mix(sx,x+sin(i*4)*3,t),mix(sy,y,t*t)-arc(t)*2,1.1,1.6,'#65dcff','#247ab7',.5);
      }
      return a;
    }
    pose({a,p,step}) {
      if (step.act==='watering') return a.plot ? this.water(a,p,a.plot.x,a.plot.y-2,p.beat) : null;
      p.act=step.act;
      if (this.plan.landing.kind==='plot') {
        p.faceLeft=a.direction<0;
        p.lookX=.86;
        p.lookY=.52;
        if (p.act==='push') p.hands=1;
      }
      if (p.act==='look') p.tilt+=.13;
      else if (p.act==='joy') p.squash=.09*sin(4*PI*p.beat);
      else if (p.act==='sleep') {p.eye=0;p.tilt=.17;}
      return a;
    }
    dress({a,p,u}) {
      if (p.spy) p.spy=ramp(u,0,.85);
      this.burst(a.x,a.y,u);p.squash=-.12*arc(u);return a;
    }
    chew({a,p,u,step}) {
      p.food=step.food;p.bite=(step.index+ramp(u,.36,.57))/step.bites;
      p.lookY=.65;p.tilt=.09*sin(2*PI*u);p.squash=.056*sin(4*PI*u);
      if (u>.42 && u<.63) p.eye=.07;
      return a;
    }
    hand({a,p,step}) {
      const prop=Catalog.get('prop',step.prop);
      p.act=prop.pose || 'carry';p.accessory=prop.draw;
      if (p.act==='music') p.tilt+=.15*sin(p.clock*7);
      if (p.act==='laptop') p.lookY=1;
      return a;
    }
    walk({a,b,p,u,dir,step}) {
      // A pane may have reflowed after the plan was made.
      if (abs(a.y-b.y)>9) return PetShow.transfer(a,b,u,p);
      const run=step.id==='run',k=u*PI*2*max(1,Math.round(abs(b.x-a.x)/(run?45:33)));
      gait(p,k,u,run);p.lean=dir*(run ? .22:.07)*arc(u);
      p.lookX=dir;return go(a,b,u);
    }
    run(frame) {return this.walk(frame);}
    skate({a,b,p,u,dir}) {
      if (abs(a.y-b.y)>9) return PetShow.transfer(a,b,u,p);
      const pos=go(a,b,u);
      p.lean=dir*.23*arc(u);p.lookX=dir;
      const deploy=ramp(u,0,.1)*ramp(u,1,.9),floor=pos.y+pos.size*.455;
      if (deploy>0) {
        pos.y-=9*deploy;
        this.box(pos.x-18,floor-9*deploy,36,4*deploy,2*deploy,gold,ink);
        for (const side of [-12,12]) this.dot(pos.x+side,floor-3*deploy,3*deploy,3*deploy,mint,ink);
      }
      return pos;
    }
    hop({a,b,p,u,dir}) {
      p.lookX=dir;p.lean=dir*.14*arc(u);p.step=sin(u*PI*2);
      return PetShow.transfer(a,b,u,p);
    }
    spring(frame) {
      const {a,p,u}=frame;
      const pos=this.hop(frame);
      const pulse=arc(phase(u,.12,.9));
      pos.y-=min(16,a.y*.17)*pulse;
      if (u<.42) {
        const h=8+18*arc(phase(u,0,.42)),y=a.y+a.size*.46;
        this.path([[a.x-8,y],[a.x+8,y-h*.33],[a.x-8,y-h*.67],[a.x+8,y-h]],mint,2);
        this.box(a.x-11,y-h-2,22,4,2,gold);
      }
      p.squash-=.08*arc(phase(u,0,.13));return pos;
    }
    land({a,p,u,step}) {
      const pos={...a};
      p.squash=-.16*arc(phase(u,0,.42));
      const f=phase(u,.34,1);
      const impact=Catalog.get('impact',step.style);
      const lift=impact.rebound ? (f<.6?arc(f/.6):.36*arc((f-.6)/.4)):arc(f);
      pos.y-=lift*impact.height;
      this.burst(a.x,a.y+a.size*.4,u);return pos;
    }
    flight({a,b,p,u,step,dir}) {
      const up=step.id==='lift',down=step.id==='descend';
      const f=up?phase(u,.2,1):down?phase(u,0,.84):u;
      const pos=go(a,b,f);
      if (step.id==='cruise') pos.y+=arc(f)*this.h*.11;
      if (down && step.descent==='chute') pos.x+=sin(f*3*PI)*arc(f)*step.bend*min(this.w,520);
      const deploy=up?ramp(u,0,.2):down?1-ramp(u,.84,1):1;
      const margin=pos.size*(down && step.descent==='chute'?1.07:.58);
      pos.x=mix(pos.x,clamp(pos.x,margin,this.w-margin),arc(f));
      p.lean=dir*.19*sin(2*PI*f);p.air=deploy;p.lookX=dir*.72;p.lookY=up?-.72:down ? .75:0;
      const gear=(id,amount)=>{
        if (!amount) return;
        this.ctx.save();this.follow(pos,p.lean);
        Catalog.get('air',id).render(this,p,amount,dir,u);
        this.ctx.restore();
      };
      if (down && step.drive!==step.descent) {
        gear(step.drive,1-ramp(u,.06,.21));gear(step.descent,ramp(u,0,.13)*deploy);
      } else gear(step.drive,deploy);
      return pos;
    }
    lift(frame) {return this.flight(frame);}
    cruise(frame) {return this.flight(frame);}
    descend(frame) {return this.flight(frame);}
    rotor(p,amount) {p.rotor=amount;}
    balloon(p,amount) {
      const c=this.ctx;c.scale(amount,amount);
      for (const [i,color] of [mint,red,gold].entries()) {
        const x=(i-1)*32+sin(p.clock*3+i)*6,y=i===1?-98:-77;
        this.path([[0,21],[x,y+20]],'#76aac3',1.4);
        this.dot(x,y,22,27,color,ink,1.5);this.dot(x-8,y-10,5,7,'#ffffffaa');
        this.path([[x,y+26],[x-4,y+32],[x+4,y+32]],null,0,color);
      }
      p.act='carry';
    }
    chute(p,open) {
      p.act='chute';p.step=sin(8*p.clock)*open;
      if (open>0) {
        const c=this.ctx;
        c.translate(0,16);c.scale(open,open);c.translate(0,-16);
        for (const d of [-1,1]) {
          for (const x of [25,73]) this.path([[d*22,16],[d*x,-55]],'#6494bb',1.4);
          this.path([[d*22,16],[d*73,-55]],white,.7);
        }
        const canopy=(r,color)=>this.path([[-r,-54],[-r,-125,r,-125,r,-54],
          [r*.85,-63,r*.64,-56],[0,-80,-r*.64,-56],[-r*.85,-63,-r,-54]],ink,1.7,color);
        canopy(73,this.gradient(-107,53,'#ffca51','#ff6a34',red));
        canopy(48,this.gradient(-107,53,white,'#d3eeff'));
        canopy(24,this.gradient(-107,53,'#62fafa','#05cadb','#0098be'));
        this.path([[-52,-86],[-44,-94,-34,-97]],'#ffefbc',3);
      }
    }
    jet(p,amount) {
      const burn=amount,t=p.clock;
      p.lamp=gold;
      this.ctx.scale(amount,amount);
      for (const d of [-1,1]) {
        const x=d*25;
        this.box(x-8,0,16,32,7,this.gradient(0,32,white,'#85ccfc',blue),ink,2);
        this.box(x-8,24,16,7,2,gold,ink,1.7);
        if (!burn) continue;
        this.glow(x,38,29,gold,burn*.86);
        for (let i=0;i<4;i++) {
          const r=(8-i*1.64)*burn, len=(54-i*11+sin(25*t+d+i)*9)*burn;
          this.path([[x-r,32],[x-r,39,x,32+len],[x+r,39,x+r,32]],null,0,warm[i]);
        }
        for (let i=0;i<7;i++) {
          const k=(i/7+1.65*t)%1;
          this.dot(x+sin(i*8)*k*14,39+97*k,1+k*4,1+k*4,'#84bef654');
        }
      }
    }
    plane(p,fold,dir,t) {
      if (fold>0) {
        const c=this.ctx;
        c.scale(dir*fold,fold);
        const nose=[73,12];
        this.path([[-59,18],nose,[-46,36],[-59,18]],ink,1.6,white);
        this.path([[-46,36],nose,[-20,54],[-46,36]],ink,1.5,'#78bff2');
        this.path([[-20,54],nose,[-12,40],[-20,54]],ink,1.4,blue);
        this.path([[-30,39],nose,[0,49],[-30,39]],ink,1.4,white);
        this.path([[2,42],[20,34]],'#fc805b',2.6);
        for (let i=0;i<3;i++) {
          const x=-58-((t*70+i*21)%50);
          this.path([[x,20+i*8],[x-18,20+i*8]],'#5bafd6af',1.6);
        }
      }
    }
    debug({a,p,u}) {
      const {w,port}=this,base=a,s=a.size,dir=a.x>w*.5?-1:1;
      const t=.9+u*7;
      const equip=ramp(t,.9,1.65)*(1-ramp(t,7.26,7.86));
      p.lookX=dir;p.blaster=dir*equip;
      if (!equip) return a;
      const c=this.ctx;
      for (let i=0;i<3;i++) {
        const dt=t-.44-i*1.76;
        if (dt<.8 || dt>3.44) continue;
        const approach=ramp(dt,.8,2.08), hit=phase(dt,2.68,3.44);
        const x=mix(port.x,base.x+dir*(dir>0?w-base.x:base.x)*(.62+.09*i),approach)+cos(dt*4)*7;
        const y=mix(port.y,max(34,base.y-s*(1.64-i*.61)),approach)+sin(dt*6)*9;
        if (hit) {
          this.burst(x,y,hit);
          c.save();c.globalAlpha=arc(hit);
          this.dot(x,y,13,13,'#08ba95',white,1.5);
          this.path([[x-6,y],[x-2,y+4],[x+6,y-5]],white,3);
          c.restore();continue;
        }
        c.save();c.translate(x,y);c.scale(approach,approach);
        c.rotate(sin(dt*5)*.19);
        for (const d of [-1,1]) {
          for (const b of [-1,0,1])
            this.path([[d*7,b*6],[d*13,b*7],[d*16,b*7+sin(dt*21+b)*3]],'#b94f73',2.5);
          this.path([[d*4,-6],[d*9,-14]],red,2.5);
        }
        this.box(-10,-10,20,21,6,this.gradient(-9,20,'#ff966b',red),ink,1.5);
        for (const d of [-1,1]) this.box(d*4-1.6,-4,3.2,6,1,ink);
        c.restore();
        if (dt<1.47) continue;
        const firing=phase(dt,1.47,2.68);
        p.lookY=clamp((y-a.y)/s,-1,1);
        const angle=p.aim=Math.atan2(y-a.y-s*.29,abs(x-a.x)-s*.22);
        const sway=sin(45*t);
        p.lean=-dir*(.05+.05*sway);
        const mx=a.x+dir*s*(.22+.54*cos(angle)),my=a.y+s*(.29+.54*sin(angle));
        this.sparkle(mx,my,7+sway*3,gold);
        c.font='bold 13px monospace';c.textAlign='center';c.lineWidth=2;
        for (let j=0;j<7;j++) {
          const f=phase(firing,j*.108,j*.108+.35);
          if (!f || f===1) continue;
          const bx=mix(mx,x,f), by=mix(my,y,f)+sin(j*4)*arc(f)*8;
          this.path([[bx-dir*14,by-12*sin(angle)],[bx,by]],'#15cddc99',2);
          c.strokeStyle=ink;c.fillStyle=j%2?gold:ice;
          c.strokeText(String(j%2),bx,by);c.fillText(String(j%2),bx,by);
        }
      }
      return a;
    }
    rim(point,amount) {
      const y=point.y+point.size*.455;
      this.dot(point.x,y,point.size*.64*amount,5*amount,'#0b2649','#32cfe1',1.5);
      this.dot(point.x,y+2,point.size*.45*amount,1.8*amount,'#03132c');
    }
    climb({a,b,p,u}) {
      p.act='climb';p.step=sin(24*PI*u);p.stride=p.step*.45;p.lookY=-.9;
      const pos=go(a,b,u);
      pos.x+=p.step*4*arc(u);
      return pos;
    }
    grapple({a,b,p,u,step}) {
      if (!window.AgentBotPetStage.supportsHook(step.to,b)) return null;
      const plan=step.grapple ??= window.KakaPhysics.grapplePlan({...a},{...b});
      if (!plan) return null;
      const {hit,side,duration}=plan,t=u*duration;
      const dx=b.x-plan.b.x,dy=b.y-plan.b.y;
      // A flying hook cannot steer after a scrolling target. Once caught,
      // move with the ledge, independently of the starting surface.
      if (b.size!==plan.b.size || (!step.latched && Math.hypot(dx,dy)>3)) return null;
      if (t>=hit) step.latched=true;
      const {pos,hand,tip,lift,mantle}=window.KakaPhysics.grapple(plan,t,this.w,this.h);
      const shift=ramp(t,hit,plan.pull);
      const point={x:pos.x+dx*shift,y:pos.y+dy*shift,size:pos.size};
      if (point.x<0 || point.x>this.w || point.y<0 || point.y>this.h) return null;
      p.act='climb';p.squash=0;
      p.air=ramp(lift,0,.1)*(1-mantle);
      p.lean=-side*.17*p.air*ramp(this.h-point.y,point.size*.46,point.size*.64);
      p.step=sin(2*PI*lift*Math.ceil(plan.length/74))*p.air;
      p.stride=p.step*.44;p.lookY=-.9*(1-mantle);p.lookX=side*.65;
      const release=ramp(mantle,.64,1);
      p.grip={side,x:mix((hand.x-pos.x)/pos.size,side*.17,release),
        y:mix((hand.y-pos.y)/pos.size,.3,release)};
      if (mantle>0) return point;
      const hx=hand.x+dx*shift,hy=hand.y+dy*shift;
      const ex=tip.x+(t>=hit?dx:0),ey=tip.y+(t>=hit?dy:0);
      const nodes=window.KakaPhysics.grappleRope(plan,t,this.w,this.h,{hand:{x:hx,y:hy},tip:{x:ex,y:ey}});
      const line=[nodes[0]];
      for (let i=1;i<nodes.length-1;i++) {
        const [x,y]=nodes[i],[nx,ny]=nodes[i+1];
        line.push([x,y,(x+nx)/2,(y+ny)/2]);
      }
      line.push(nodes.at(-1));
      this.path(line,ink,3.7);this.path(line,'#64d5ff',1.8);
      this.signal({x:ex,y:ey},phase(t,hit,hit+.26));
      const scale=ramp(t,0,.08)*(1-ramp(lift,.98,1));
      this.ctx.translate(ex,ey);this.ctx.scale(side*scale,scale);
      const hook=[[0,0],[0,-4],[0,-10,8,-10,8,0]];
      this.path(hook,ink,5);this.path(hook,gold,2.8);
      this.dot(0,0,2.5,2.5,ice,ink,1);
      return point;
    }
    dive({a,b,p,u}) {
      const down=u<.5;
      const r=down?a:b, amount=down?ramp(u,.08,.41):1-ramp(u,.58,.92);
      this.rim(a,ramp(u,0,.09)*(1-ramp(u,.4,.64)));
      this.rim(b,ramp(u,.4,.6)*(1-ramp(u,.9,1)));
      const splash=arc(down?phase(u,.12,.49):phase(u,.51,.91));
      this.effects?.wake(r.x,r.y+r.size*.455,122,p.clock,splash,Math.sign(b.x-a.x) || 1);
      const pos={...r,y:r.y+amount*r.size*1.15-arc(phase(u,.58,.99))*r.size*.32};
      p.clip=clamp((pos.y-r.y+r.size*.045)/(r.size*1.3));
      p.opacity=u>.4 && u<.59 ? 0:1;
      p.lookY=down?1:-.65;p.tilt=Math.sign(b.x-a.x)*.2;
      p.squash=-.17*arc(phase(u,0,.17));
      for (let j=0;j<5;j++) {
        const z=phase(u,.5+j*.053,.77+j*.053);
        if (z>0 && z<1) this.dot(b.x+(j-2)*8,b.y+b.size*.45-z*32,3*arc(z),3*arc(z),'#80edff66',mint);
      }
      return pos;
    }
    pull({a,p,u,step}) {
      const {object:o,plan:{room}}=this,dir=Math.sign(room),push=step.id==='shove';
      const f=smooth(push?1-u:u), delta=room*f;
      p.act='push';p.hands=-dir;p.lookX=-dir;
      p.lean=dir*(push?-1:1)*arc(u)*.21;
      p.stride=sin(delta*.19)*arc(u);p.step=cos(delta*.19)*arc(u);
      this.borrow(o.x+delta,o.y,dir*.09*sin(14*p.clock)*arc(u));
      if (push) this.burst(o.x,o.y,phase(u,.72,1));
      return {...a,x:a.x+delta};
    }
    shove(frame) {return this.pull(frame);}
    juggle({a,p,u,step}) {
      const o=this.object,dir=a.x>o.x?1:-1;
      const finger={x:a.x+dir*a.size*.53,y:a.y+a.size*.02};
      let x=finger.x,y=finger.y,turns=0,scale=1.5;
      if (step.id==='strike') {
        const f=phase(u,.15,1),up=phase(f,0,.55),bounce=phase(f,.55,1);
        const far=this.script.stage.wall(this.plan.tool,o.x,dir,Math.hypot(o.w,o.h)*.75);
        const peak=min(160,o.y-18)*step.height;
        p.kick=-dir*arc(phase(u,0,.32));p.lean=-p.kick*.25;
        x=bounce?mix(far,finger.x,bounce):mix(o.x,far,up);
        y=bounce?mix(o.y,finger.y,bounce)-peak*.58*arc(bounce):o.y-peak*arc(up);
        turns=up+bounce;scale=1+.5*ramp(f,0,.16);
        this.burst(far,o.y,phase(f,.55,.87));
        if (f>.8) p.finger=dir;
      } else if (step.id==='twirl') {
        turns=step.turns*u;p.finger=dir;
        if (step.toss) {y-=arc(u)*min(84,finger.y*.55);p.tilt-=arc(u)*.23;}
      } else {
        x=mix(finger.x,o.x,u);y=mix(finger.y,o.y,u)-min(80,o.y*.44)*arc(u);
        turns=u;scale=1.5-.5*ramp(u,.66,1);
        if (u<.28) p.finger=dir;
      }
      p.lookX=clamp((x-a.x)/56,-1,1);p.lookY=clamp((y-a.y)/64,-1,1);
      this.borrow(x,y,dir*2*PI*turns,scale);this.glow(x,y,22,'#28c5fb',.36);
      return a;
    }
    strike(frame) {return this.juggle(frame);}
    twirl(frame) {return this.juggle(frame);}
    returnIcon(frame) {return this.juggle(frame);}
    scan({a,b,p,u}) {
      const q=this.port,zip=phase(u,.15,.46),emerge=ramp(u,.74,.97);
      p.spy=1;p.lamp=red;p.lookX=Math.sign(q.x-a.x);
      if (u<.58) {
        const pos=go(a,{...q,size:32},zip);
        const f=ramp(u,0,.15);
        this.path([[pos.x,pos.y],[mix(pos.x,q.x,f),mix(pos.y,q.y,f)]],mint,1.8);
        p.air=zip;p.lean=p.lookX*arc(zip)*.23;p.opacity=1-ramp(u,.45,.57);
        return pos;
      }
      this.signal(q,phase(u,.58,.8));
      this.rim(b,ramp(u,.61,.73)*(1-ramp(u,.86,1)));
      p.opacity=emerge;p.clip=(1-emerge)*.82;
      return {...b,y:b.y+b.size*(1-emerge)};
    }
    cast({a,p,u}) {
      const t=u*8, stars=this.stops, f=phase(t,0,6.43)*stars.length;
      const c=this.ctx;
      p.act='wave';p.lamp='#c786ff';
      const origin={x:a.x+a.size*.3,y:a.y+a.size*.14};
      let prev=origin;
      c.save();c.globalAlpha=1-ramp(t,7.08,7.94);
      for (let i=0;i<stars.length && i<f;i++) {
        const next=stars[i], k=clamp(f-i);
        const x=mix(prev.x,next.x,k),y=mix(prev.y,next.y,k);
        c.setLineDash([2,5]);
        this.path([[prev.x,prev.y],[x,y]],'#9382f0',1.6);
        c.setLineDash([]);
        this.sparkle(x,y,9+sin(t*6+i)*3,k===1?gold:mint);
        if (k===1) this.burst(x,y,phase(f-i,1,1.54));
        p.lookX=clamp((x-a.x)/120,-1,1);p.lookY=clamp((y-a.y)/100,-1,1);
        prev=next;
      }
      if (t>6.43) {
        const u=ramp(t,6.43,7.05);
        this.path([[prev.x,prev.y],[mix(prev.x,origin.x,u),mix(prev.y,origin.y,u)]],gold,1.4);
        this.burst(a.x,a.y,phase(t,6.98,7.79));
      }
      c.restore();
      if (t<7.9) this.sparkle(origin.x,origin.y,10+sin(t*5)*3,'#cb87ff');
      return a;
    }
  }
  window.AgentBotPetShow=PetShow;
})();
