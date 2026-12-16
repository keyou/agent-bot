(function () {
  'use strict';
  const min = Math.min, max = Math.max, sin = Math.sin, cos = Math.cos;
  const ink = '#352638', cream = '#fff2be', gold = '#ffd162', red = '#e54747', pine = '#17836a';
  const poses = { inspect:'lens', check:'lens', note:'sketch', play:'music', wear:'joy', sweep:'broom', sip:'coffee' };
  const zones = {
    bench:['.session-chat-header','.session-task-header','.workspace-header'],
    supply:['.session-task-header','.file-tab-strip','.workspace-header'],
    kitchen:['.workspace-header','.session-chat-header'],
    tree:['.session-chat-header','.workspace-header'],
    sleigh:['.session-task-header','.workspace-header'],
    plot:['.workspace-header'],
  };
  function bounds(el) {
    if (!el || el.hidden || !el.isConnected) return;
    const r = el.getBoundingClientRect();
    if (r.width && r.height && r.bottom > 0 && r.right > 0 && r.top < window.innerHeight && r.left < window.innerWidth) return r;
  }
  // Resolve a station from the live layout. No coordinates or DOM identities
  // are persisted: the same step can resume in a different window.
  function locate(life, plan) {
    const { pet, shelf, sill } = life, { station } = plan;
    const bar = pet.app.querySelector('.workspace-header');
    const size = window.innerWidth < 740 ? 30 : 40;
    const home = { el:sill.node, read:() => sill.spot() };
    if (station === 'home') return home;
    if (station === 'tree' || station === 'sleigh') {
      const kind = station === 'tree' ? 'yuleTree' : 'sleigh';
      const piece = shelf.items.find(x => x.kind === kind && bounds(shelf.buttons.get(x.id)));
      if (piece) {
        const el = shelf.buttons.get(piece.id);
        return { el, read:() => {
          const r = bounds(el);
          if (r) return pet.bound({ x:r.left - size*.56, y:r.bottom-size*.48, size });
        } };
      }
    }
    if (station === 'edge' || station === 'desk' || station === 'controls') {
      const buttons = [pet.session.send, pet.app.querySelector('.session-new-task'),
        ...(bar?.querySelectorAll('button') || [])].filter(bounds);
      const i = (plan.unit || 1)-1;
      const button = buttons[i % buttons.length];
      const desk = [pet.session.composer, pet.app.querySelector('.file-tab-strip'), bar].find(bounds);
      const el = station === 'controls' ? button || desk : station === 'desk' ? desk : bar;
      if (bounds(el)) return { el, read:() => {
        const r = bounds(el);
        if (!r) return;
        const x = station === 'controls' ? r.left+r.width*.5 :
          r.left + r.width*(.12+.76*i/max(1,(plan.units || 1)-1));
        if (r.top < size && station === 'controls') {
          const offset = x < window.innerWidth/2 ? 1 : -1;
          return pet.bound({ x:x+offset*min(r.width/2,20), y:r.bottom-12, size:24 });
        }
        const y = r.top > size ? r.top - size*.46 : r.bottom - size*.46;
        return pet.bound({ x, y, size });
      } };
    }
    for (const selector of zones[station] || []) {
      const el = pet.app.querySelector(selector);
      if (!bounds(el)) continue;
      const read = () => {
        if (!bounds(el)) return;
        const slots = pet.freeSlots(selector, size);
        const slot = slots[station === 'kitchen' ? slots.length-1 : 0];
        if (slot && station==='plot') slot.x += ((plan.plot ?? 1)-1)*4;
        return slot;
      };
      const pos = read();
      if (pos) {
        let stamp = pet.clock;
        let cached = pos;
        return { el, read:() => {
          if (pet.clock - stamp > .4) { stamp = pet.clock; cached = read(); }
          return cached;
        } };
      }
    }
    return home;
  }

  // Props are shared by operations, independent of what commissioned the work.
  function paint(p) {
    const { op, station, unit = 1, progress:u, stage, total, kind, motion:t, canvas } = p.process;
    const c = this.ctx, wave = sin(t), lift = (1+wave)*.5;
    const path = (pts,color=ink,w=4,fill) => this.path(pts,color,w,fill);
    const dot = (x,y,r,color) => this.dot(x,y,r,r,color,ink,2);
    const box = (x,y,w,h,color,r=4) => this.box(x,y,w,h,r,color,ink,3);
    const parcel = (x,y,k) => {
      box(x,y,29,22,k%2 ? red : pine);
      path([[x+14,y],[x+14,y+20]],gold,5);
      path([[x,y+6],[x+28,y+6]],gold,3);
    };
    const finished = (x,y,size) => {
      if (canvas) c.drawImage(canvas,x-size/2,y-size/2,size,size);
      else if (p.process.dish) {
        this.dot(x,y+10,40,12,'#e2fcff',ink,3);
        this.dot(x,y+3,25,12,cream,ink,2);
        for(let i=-1;i<=1;i++) dot(x+14*i,y-4,6,[red,gold,pine][i+1]);
      }
      else if (p.process.action === 'draw') {
        box(x-36,y-24,72,50,cream);
        dot(x+16,y-11,8,gold);
        path([[x-30,y+15],[x-7,y-12],[x+7,y+6],[x+15,y],[x+30,y+15]],pine,4);
      }
      else parcel(x-14,y-8,1);
    };
    c.save();
    c.translate(146,158);
    if (station === 'plot') {
      box(-39,14,95,22,'#975238');
      for (let i=0; i<3; i++) {
        const x = i*29-20;
        this.dot(x,14,14,6,'#5c3525');
        const field = p.process.field;
        const sprout = field==='harvest' ? stage===2 || (op==='pick' && i>=unit-1) :
          field==='water' || stage===total-1 && field!=='clear' ||
          stage>2 && (i<unit-1 || i===unit-1 && op==='water');
        if (sprout) {
          for (const d of [-1,1]) path([[x,15],[x+d*4,-6,x+d*14,0],[x+d*8,14,x,15]],pine,2,'#a6eb69');
          if (op === 'pick') dot(x,2,7,red);
        }
      }
      const x = (unit-1)*29-20;
      if (op === 'dig' || op === 'sweep') {
        path([[-28,-14],[x,6+lift*13]],cream,6);
        path([[x-8,3+lift*13],[x+9,9+lift*13]],ink,8);
        for (let i=0;i<3;i++) dot(x+10+i*5,14-lift*(10+i*4),3,'#bc8051');
      } else if (op === 'water') {
        box(-45,-32,32,28,'#49bed6');
        path([[-17,-18],[x,-25]],'#70d6e6',7);
        for (let i=0;i<4;i++) this.dot(x+sin(i)*6,-22+((t*.2+i*.25)%1)*35,2,4,'#91edff');
      } else if (op === 'sow' || op === 'pick') {
        dot(x,12-33*lift,op==='pick'?8:4,op==='pick'?red:cream);
      }
    } else if (op==='carry' && p.process.dish) {
      finished(0,-8+wave*3,80);
      box(-39,23+wave*3,84,6,gold,3);
    } else if ((op==='fetch' || op==='carry') && kind==='sleigh' && stage>1) {
      parcel(-25,2+wave*2,1);
      parcel(5,2+wave*2,2);
    } else if (op==='fetch' || op==='carry' || op==='tidy') {
      c.translate(0,3*wave);
      for (let i=0; i<3; i++) {
        const y= -14-i*7+(op==='tidy'?18*lift:0);
        path([[-20+i*14,6],[-34+i*29,y]],'#a76035',8);
        dot(-34+i*29,y,7,i%2?cream:pine);
      }
      box(-36,-7,75,39,'#bc703f',8);
      path([[-31,-8],[-27,-58,28,-58,33,-8]],gold,5);
      for(let i=0;i<3;i++) path([[-30,i*9+3],[33,i*9+3]],'#f6ba6d',3);
    } else if (op==='heat' || op==='stir' || op==='cool') {
      if (op==='heat') {
        box(-39,11,78,26,ink);
        for(let i=-2;i<=2;i++) this.dot(i*12,22,5,7+4*sin(t+i),'#ff9b32');
      }
      path([[-41,-10],[-33,32,33,32,41,-10]],ink,3,'#cb5342');
      this.dot(0,-10,41,11,cream,ink,3);
      if (op==='stir') path([[wave*24,-11+4*cos(t)],[wave*30+8,-53+5*cos(t)]],'#945132',8);
      else for(let i=0;i<3;i++) {
        const h=(t*.08+i/3)%1, x=(i-1)*18;
        path([[x,-17-h*30],[x+13,-24-h*30,x,-34-h*30]],'rgba(255,250,221,'+(1-h)+')',4);
      }
    } else if (op==='load' || op==='hang') {
      if (kind==='stocking') {
        finished(0,1,82);
        dot(wave*8,-41+lift*12,7,gold);
      } else if (op==='load') {
        path([[-20,27],[52,27],[64,27,65,16]],gold,6);
        box(-23,12,79,12,'#a6343b');
      } else {
        if (!p.process.sitePiece && station==='tree') {
          for (let i=0;i<3;i++) {
            const w=45-i*10, y=26-i*24;
            path([[-w,y],[0,y-58],[w,y],[-w,y]],ink,2,i%2?'#239d6b':pine);
          }
        }
        path([[-35,-24],[8,4,53,-24]],pine,9);
      }
      for(let i=0;kind!=='stocking' && i<unit;i++) {
        const dy=i===unit-1 ? -24*(1-u)+3*wave : 0;
        if(op==='hang') dot(-24+32*i,dy-Math.abs(1-i)*10,10,i%2?gold:red);
        else parcel(i===2?0:i*32-18,-10-(i===2?24:0)+dy,i);
      }
    } else if (op==='pack' || op==='serve' || op==='eat' || op==='wear' || op==='finish' || (op==='inspect' && stage>=total-2 && canvas)) {
      finished(-lift*(op==='eat'?35:4),-lift*(op==='eat'?35:6),91);
      if(op==='finish') path([[-35,-36],[wave*24,-10]],cream,5);
    } else {
      const cloth=kind==='stocking' || kind==='coat', shade=cloth ? red : '#df9a5c';
      const height=14+min(3,unit)*7;
      box(-35,18-height,78,height,shade,cloth?10:3);
      if (op==='measure') {
        path([[-33,-10],[40,-10]],gold,10);
        for (let i=0;i<8;i++) path([[i*9-29,-14],[i*9-29,-10]],ink,2);
      } else if(op==='cut') {
        const x=wave*19;
        for (const d of [-1,1]) {
          path([[x-19,d*10-16],[x+20,-16-d*lift*12]],cream,5);
          dot(x-21,d*10-16,7,red);
        }
      } else if(op==='stitch') {
        for(let i=0;i<8*u;i++) path([[-32+8*i,2],[-28+8*i,2]],cream,3);
        const x=-32+64*u;
        path([[x,6],[x+5,-12-lift*21]],'#f4fbff',4);
        path([[x,-8-lift*21],[x-22,-48,-36,-8]],gold,3);
      } else if (op==='tie') {
        path([[3,18],[3,-16]],gold,8);
        for(const d of [-1,1]) path([[3,-11],[d*(22+lift*10),-42,d*37,-6,3,-11]],gold,5);
      } else if(op==='fold' || op==='fit' && kind==='parcel') {
        path([[-35,-8],[-35+lift*32,-37+lift*24],[5,-8]],ink,3,cream);
      } else {
        const y=-42+lift*24;
        path([[-27,-42],[18,y]],'#734525',7);
        box(8,y-12,23,24,'#acc7d6');
      }
    }
    c.restore();
  }

  class Routine {
    constructor(life) { this.life = life; }
    sync() {
      const { pet, state } = this.life;
      this.received = pet.clock;
      if (!state.plan && pet.perch?.kind === 'routine') {
        pet.perch = null;
        pet.nextPlay = pet.clock;
      }
    }
    get active() {
      const { state, pet, elsewhere, visitor, cue, atelier } = this.life;
      return state?.plan && !state.christmas?.job?.install && !visitor && !elsewhere && !pet.large &&
        !pet.hidden && !atelier?.busy && !cue;
    }
    settle() {
      const { state, pet } = this.life, step = state.plan;
      const segment = ['controls','edge','desk'].includes(step.station) ? step.unit : undefined;
      const key = [state.until, step.station, segment, step.plot].join('/');
      if (pet.perch?.workKey === key || !pet.position) return;
      const ref = locate(this.life, step), spot = ref.read();
      if (!spot) return;
      const d = Math.hypot(spot.x-pet.position.x, spot.y-pet.position.y);
      pet.travel(null, max(.65,min(2.4,d/430)));
      if(d < 3) pet.route = null;
      pet.perch = { ...ref, kind:'routine', workKey:key };
      pet.suit = null;
    }
    pose() {
      const { state, pet } = this.life;
      if (pet.perch?.kind !== 'routine') return 'idle';
      const s=state.plan;
      if (s.op==='eat' && !state.christmas?.job) return 'eat';
      return s.station==='plot' || (s.op==='inspect' && s.stage>=s.total-2 && state.christmas?.job)
        ? 'festive' : poses[s.op] || 'festive';
    }
    dress(p) {
      const { state, pet, sill } = this.life, job = state.christmas?.job, plan=state.plan;
      if(job || plan.station==='kitchen') p.outfit = plan.station==='kitchen' ? 'chef' : 'yuletide';
      else if (plan.station==='bench') p.outfit = 'builder';
      const u = min(1, plan.progress+max(0,pet.clock-this.received)*1000/plan.spanMs);
      const motion = (plan.stage+u)*6.283185*(3+Math.floor(plan.spanMs/4200));
      p.lookX=.6+.22*sin(motion*.5);
      p.lookY=.72+.14*cos(motion);
      p.lean=.065+.042*sin(motion);
      p.beat=(motion/(2*Math.PI))%1;
      if (p.act==='eat') p.food=state.action==='tea' ? 'cookie' : 'rice';
      if (p.act !== 'festive' && !(pet.route && plan.op==='carry')) return;
      p.process = { ...plan, progress:u, motion, kind:job?.kind, canvas:job && sill.canvas,
        action:state.action, dish:job?.dish && !job.making || ['meal','tea','cook'].includes(state.action),
        sitePiece:pet.perch.el?.classList?.contains('pet-piece') };
      const reach = ['stitch','cut','tie','fold','measure'].includes(plan.op);
      p.grip = { side:1, x:.27+(reach ? .1 : .025)*sin(motion), y:.25+.056*cos(motion) };
      p.accessory = paint;
    }
  }
  window.KakaRoutine = Routine;
})();
