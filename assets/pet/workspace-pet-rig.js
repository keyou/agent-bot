// Vector puppet. The 200-unit design square leaves room around the canvas for props and motion.
(() => {
  const tau = Math.PI*2, navy = '#0b203c', ink = '#102945', ice = '#69fcff', teal = '#00bad0';
  const {sin,cos,abs,max} = Math;
  class PetRig {
    static beginOverlayFrame({canvas,ctx,w,h}) {
      // A restored 2D context loses its transform even if the viewport never resized.
      ctx.setTransform(canvas.width/w,0,0,canvas.height/h,0,0);
      ctx.lineJoin=ctx.lineCap='round';
      ctx.clearRect(0,0,w,h);
    }
    static wateringCan(beat) {
      const tilt=sin(Math.PI*beat);
      return {x:112,y:161-12*tilt,angle:.56*tilt};
    }
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
    }
    resize(size) {
      const px = Math.round(1.6*size*Math.min(3,Math.max(2,window.devicePixelRatio || 1)));
      if (this.canvas.width !== px) this.canvas.width = this.canvas.height = px;
    }
    gradient(y,h,...colors) {
      const g = this.ctx.createLinearGradient(0,y,0,y+h);
      colors.forEach((c,i) => g.addColorStop(i/(colors.length-1),c));
      return g;
    }
    paint(fill,stroke,width) {
      const c = this.ctx;
      if (fill) { c.fillStyle = fill; c.fill(); }
      if (stroke) { c.strokeStyle = stroke; c.lineWidth = width; c.stroke(); }
    }
    dot(x,y,rx,ry,color,stroke,width=1) {
      const c = this.ctx;
      c.beginPath(); c.ellipse(x,y,rx,ry,0,0,tau);
      this.paint(color,stroke,width);
    }
    box(x,y,w,h,r,color,stroke,width=1) {
      const c = this.ctx;
      c.beginPath(); c.roundRect(x,y,w,h,r);
      this.paint(color,stroke,width);
    }
    path(points,stroke,width,color) {
      const c = this.ctx;
      c.beginPath(); c.moveTo(...points[0]);
      for (const pt of points.slice(1)) {
        if (pt.length === 2) c.lineTo(...pt);
        else if (pt.length === 4) c.quadraticCurveTo(...pt);
        else c.bezierCurveTo(...pt);
      }
      this.paint(color,stroke,width);
    }
    glow(x,y,r,color,opacity) {
      const c = this.ctx, g = c.createRadialGradient(x,y,0,x,y,r);
      g.addColorStop(0,color); g.addColorStop(1,color+'00');
      c.save(); c.globalAlpha *= opacity; this.dot(x,y,r,r,g); c.restore();
    }
    ball(x,y,r) {
      const g = this.ctx.createRadialGradient(x-r*.32,y-r*.53,0,x,y,r);
      g.addColorStop(0,'#e2ffff'); g.addColorStop(.34,'#29deec'); g.addColorStop(1,'#00728f');
      this.dot(x,y,r,r,g,navy,2.7);
    }
    ear(side,yaw,lamp,light) {
      const c = this.ctx, depth = -side*yaw;
      c.save();
      c.translate(100+side*60+yaw*3,88+depth*3); c.scale(side*(1+.3*depth),1);
      this.box(-11,-32,17,26,5,this.gradient(-32,26,'#294b76',navy),navy,2);
      this.box(-9,-19,22,38,9,this.gradient(-19,38,'#90aace','#18305a','#071932','#224465'),navy,2.5);
      this.dot(12,0,6,16,this.gradient(-15,30,'#9badc4','#283e5f','#0c213e'),navy,2);
      this.dot(13,0,3.8,11,lamp,'#b2edff',1);
      this.glow(12,0,25,lamp,light*.68);
      this.path([[4,-18],[8,-9,8,9,4,18]],lamp,3.5);
      this.path([[4,-16],[6,-10,6,-4]],'#edffff',1.1);
      c.restore();
    }
    face(p,yaw) {
      const c = this.ctx, {eye,lookX,lookY,clock,act,beat} = p;
      c.save(); c.translate(100+13*yaw,92+5*lookY); c.scale(1-.11*abs(yaw),1-.037*abs(lookY));
      this.box(-49,-50,98,100,32,'#071830','#5283b4',1.4);
      this.box(-46,-47,92,94,29,this.gradient(-47,94,'#fffdf3','#ffefdc','#f3dac2'),'#d0aa98',1.2);
      this.path([[-40,-28],[-34,-44,-15,-44],[16,-44],[35,-44,40,-28]],'#fffdf5',3.2);
      const worried = act === 'sad' || act === 'ask';
      for (const d of [-1,1]) {
        const x = d*24+lookX*4, y = -5+lookY*4;
        this.glow(x,10,13,'#ff8d67',act==='joy' ? .55 : .2);
        const brow = y-14+(1-eye)*4-(act === 'ask' && d>0 ? 5:0);
        this.path([[x-7,brow+(worried ? -d*3:0)],[x,brow-2,x+7,brow+(worried ? d*3:0)]],ink,3.4);
        c.save(); c.translate(x,y); c.scale(1,eye);
        if (act==='joy' || act==='wave') this.path([[-8,1],[0,-10,8,1]],d<0?'#0786ef':'#ff6806',3.5);
        else if (d<0) {
          this.path([[-7,-6],[-1,0],[-7,6]],'#008aff',3.7);
          this.path([[0,6],[8,6]],'#008aff',3.7);
        } else {
          for (const a of [-1,1]) this.path([[a*5,-5],[a*10,0],[a*5,5]],'#ff6907',3.4);
          this.path([[0,-3.4],[0,3.4]],'#ff6907',2.6); this.path([[-2.6,0],[2.6,0]],'#ff6907',2.6);
        }
        c.restore();
        if (eye<.26) this.path([[x-7,y],[x,y+2,x+7,y]],ink,2.6);
      }
      this.path([[-4,9],[4,9],[0,15],[-4,9]],navy,2,ink); this.dot(0,11,1.8,1.8,ice);
      this.path([[8,36],[14,40],[14,34]],teal,2,teal);
      this.box(-21,19,42,17,6,this.gradient(19,17,'#4ce8e9','#00c5cf','#02a5bf'),'#00b2c5',1.3);
      for (const i of [-1,0,1]) this.dot(i*10,27.5,2.5,2.5+(act==='work' ? sin(clock*7+i)*1.6:0),'white');
      if (p.spy) {
        c.save(); c.translate(0,-58*(1-p.spy)); c.globalAlpha=p.spy;
        this.path([[-48,-16],[48,-16]],navy,6);
        for (const d of [-1,1]) {
          const x=d*23;
          this.box(x-19,-16,38,26,10,this.gradient(-16,26,'#334f81','#050b1e'),navy,3);
          this.path([[x-12,-2],[x-6,-10]],'#96f5ff',2.7);
          this.path([[x-5,-3],[x,-10]],'#5697c9',1.7);
        }
        c.restore();
      }
      c.restore();
      if (act==='boot' && beat<.48) this.glow(100,90,67,ice,.42);
    }
    head(p) {
      const c = this.ctx, {lamp,light,lookY,tilt} = p, yaw = .22+p.lookX*.82;
      c.save(); c.translate(100+yaw*4,146+lookY*2); c.rotate(tilt); c.translate(-100,-146);
      const band = [[39,78],[39,-6,161,-6,161,78]];
      this.path(band,navy,14);
      this.path(band,this.gradient(11,60,'#566f9b','#1d375e',navy),10);
      this.path([[42,75],[42,3,158,3,158,75]],lamp,4);
      this.path([[58,29],[77,3,123,3,142,29]],'#c0dcff',1.2);
      this.ear(yaw>0 ? 1:-1,yaw,lamp,light);
      this.box(44,37,112,110,37,this.gradient(37,110,'#749ed1','#203c64','#061731','#153960'),navy,2.5);
      this.path([[50,68],[55,38,86,39],[115,39],[137,39,146,51]],'#98bbdf',1.8);
      this.face(p,yaw);
      this.ear(yaw>0 ? -1:1,yaw,lamp,light);
      if (p.outfit && !p.rotor) window.AgentBotPetBehavior.get('hat',p.outfit)?.draw.call(this,p,yaw);
      if (p.rotor) {
        c.save();c.translate(100,13);c.scale(p.rotor,p.rotor);
        this.path([[0,0],[0,-37]],navy,9);
        this.dot(0,-37,98,10,'#83fbff4d','#52e9f0',2);
        const angle=p.clock*32;
        for (const d of [-1,1]) this.path([[0,-37],[d*cos(angle)*95,-37+d*sin(angle)*10]],'#ffb72c',9);
        this.dot(0,-36,11,10,'#ff7441',navy,3);c.restore();
      }
      c.restore();
    }
    glove(x,y,d,point) {
      const c=this.ctx;
      c.save();c.translate(x,y);c.scale(d,1);
      this.dot(0,0,13,13,'#44dfea',navy,3);
      const fingers=point ? [[-7,-25],[3,-10],[12,-7],[-14,0]]:[[2,-19],[12,-16],[17,-6],[-10,-9]];
      for (const [ex,ey] of fingers) {
        this.path([[ex*.48,0],[ex,ey]],navy,9);
        this.path([[ex*.48,0],[ex,ey]],ice,5);
      }
      c.restore();
    }
    body(p) {
      const {clock,act,beat,stride,step,air} = p;
      const c = this.ctx;
      if (p.load) {
        c.save();
        c.translate(0, -Math.abs(step)*5);
        this.box(25,128,56,48,10,this.gradient(128,48,'#eb9b44','#ae552d'),navy,4);
        this.box(22,126,58,22,7,'#ffce73',navy,3);
        this.box(44,140,12,15,3,'#ffeaaf','#834328',2);
        for (let i=0;i<4;i++) this.dot(33+12*i,164,4,4,i<p.load?'#fff8ac':'#804125');
        c.restore();
      }
      for (const d of [-1,1]) {
        const kick=max(0,d*(p.kick || 0));
        const x = 100+d*(13+stride*13+kick*54), y = 184-max(0,d*step)*10-air*(d<0?7:3)-kick*22;
        this.path([[100+d*9,168],[x,y]],navy,10);
        this.dot(x,y,9.7,6.8,this.gradient(y-7,14,'#5384af','#071c37'),navy,2);
        this.dot(x+2,y+2,5.7,3.6,teal);
      }
      this.box(93,137,14,17,3,navy);
      this.box(82,148,36,29,11,this.gradient(147,30,'#466991','#0e2846'),navy,2);
      this.box(88,150,24,24,8,this.gradient(150,24,'#028fa3','#37e9f4','#0290a1'),navy,1.5);
      if (p.body) window.AgentBotPetBehavior.get('body',p.body)?.draw.call(this,p);
      if (p.spy) {
        c.save();c.globalAlpha=p.spy;
        this.box(77,147,46,31,8,'#09152e','#48628b',2);
        this.path([[85,147],[100,172],[115,147]],null,0,'white');
        for (const d of [-1,1]) this.path([[100,155],[100+d*13,148],[100+d*13,162]],null,0,'#ff3354');
        this.dot(100,155,5,5,'#c51239');c.restore();
      }
      for (const d of [-1,1]) {
        const wave = (act==='wave' && d>0) || act==='joy' || (act==='ask' && d<0);
        const reach = wave ? 1 : act==='carry' || act==='climb' ? .85 : air*.7;
        let x = 100+d*(28+reach*34)+stride*7, y = 161-reach*(33+sin(clock*15)*9)-d*step*8;
        if (act==='work' || act==='laptop') { x = 100+d*21; y = 172+sin(clock*20+d)*4; }
        if (act==='festive') { x=130+d*24; y=157+sin(clock*4+d)*9; }
        if (act==='salute' && d>0) { x=161; y=beat<.8?107:144; }
        if (act==='coffee' && d>0) {x=133;y=168-24*sin(Math.PI*beat);}
        if (act==='lens' && d>0) {x=132;y=145;}
        if (act==='climb') y+=d*step*15;
        if (p.grip?.side===d) { x=100+p.grip.x*200; y=100+p.grip.y*200; }
        if (act==='chute') {x=100+d*62;y=144;}
        if (act==='push') { x=100+(p.hands || 1)*72; y=147+d*12; }
        if (p.finger===d) {x=100+d*109;y=146;}
        this.path([[100+d*14,157],[100+d*23,162,x,y]],navy,8);
        if (p.finger===d || p.hands || act==='climb' || act==='stairs') this.glove(x,y,p.hands || d,p.finger===d);
        else this.ball(x,y,7.4);
      }
    }
    prop(p) {
      const c = this.ctx, {clock:t,act,beat:b} = p;
      const gold = '#ffb334', paper = '#f2ffff';
      if (p.accessory) p.accessory.call(this,p);
      if (p.bulb) {
        const x=100+p.grip.x*200, y=100+p.grip.y*200;
        this.path([[x,y],[x,y+14]],navy,5);
        this.glow(x,y+17,38,gold,.7+.25*sin(t*3));
        this.dot(x,y+17,10,13,gold,navy,2);
        this.dot(x-2,y+14,4,5,paper);
      }
      if (p.craft) {
        const taste=p.tasting ? Math.pow((1-cos(t*2))*.5,2) : 0;
        const lift=sin(t*3)*5-36*taste;
        c.save();c.translate(145-37*taste,156+lift);c.rotate(sin(t*2)*.09-.14*taste);
        c.drawImage(p.craft,-46,-46,92,92);
        const y=6+sin(t*(p.stitch?6:3))*12;
        if (p.stitch) {
          this.path([[-12,12],[-38,33,-49,y]],'#ffd963',3);
          this.path([[-51,y],[-27,y-8]],'#ecf6ff',3);
        }
        this.ball(-41,y,9);this.ball(35,12,9);
        c.restore();
      }
      else if (p.food) window.AgentBotPetSnack.call(this,p);
      else if (p.blaster) {
        c.save();c.translate(100+Math.sign(p.blaster)*44,158);
        c.scale(p.blaster,abs(p.blaster));c.rotate(p.aim || 0);
        this.box(-24,-19,86,38,14,this.gradient(-19,38,'#a9ebff','#3592fc','#2a39af'),navy,4);
        this.box(46,-12,59,24,8,this.gradient(-12,24,paper,'#31eafe','#0e70d0'),navy,4);
        this.box(88,-17,17,34,6,gold,navy,4);
        this.path([[-1,-6],[6,0],[-1,6],[17,6]],ice,4);
        this.ball(-14,14,10);c.restore();
      } else if (act==='sketch') {
        c.save();c.translate(99,167);c.rotate(-.12);
        this.box(-42,-24,84,47,5,'#fff3c6',navy,3);
        this.dot(-22,-11,6,6,gold);
        const x=-33+66*b,y=4+9*sin(b*14);
        const points=Array.from({length:1+Math.floor(b*36)},(_,i)=>[-33+66*i/36,4+9*sin(i*14/36)]);
        this.path([...points,[x,y]],'#219787',4);
        this.path([[x,y],[x+28,y-31]],navy,10);
        this.path([[x+4,y-4],[x+29,y-32]],gold,6);
        this.ball(x+20,y-17,9);c.restore();
      } else if (act==='watering') {
        const can=PetRig.wateringCan(b);
        c.save();c.translate(can.x,can.y);c.rotate(can.angle);
        this.dot(-18,0,15,14,null,'#f4c450',6);
        this.path([[12,6],[44,-18]],navy,14);
        this.path([[12,6],[44,-18]],gold,9);
        this.path([[42,-26],[54,-12]],navy,7);
        this.box(-19,-17,44,35,8,'#ffb538',navy,3);
        this.path([[-13,-10],[18,-10]],'#ffe4a4',4);
        c.restore();
      } else if (act==='laptop' || act==='work') {
        this.box(60,181,81,8,4,'#b0ccea',navy,2);
        this.box(65,146,70,39,6,this.gradient(146,39,'#72abd4','#254474'),navy,2.5);
        this.path([[88,160],[94,165],[88,170]],ice,3);
        this.path([[99,170],[110,170]],ice,3);
      } else if (act==='coffee') {
        c.save(); c.translate(113,167-24*sin(Math.PI*b));
        this.dot(16,0,9,9,'#126687',paper,4);
        this.box(-16,-12,32,29,6,paper,navy,2);
        this.dot(0,-10,13,3,'#9a512d');
        this.path([[-5,1],[0,6],[6,0]],'#ff8669',5);
        for (const d of [-1,1]) this.path([[d*6,-19],[d*5+sin(t*4)*6,-26,d*6,-33]],'#91d5eb',2.6);
        c.restore();
      } else if (act==='lens') {
        const x = 126+sin(t*2)*10;
        this.path([[128,160],[x+12,108]],navy,9);
        this.dot(x,89,25,25,'#6be8ff5a',ink,6);
        this.path([[x-18,88],[x-16,76,x-6,73]],'white',3);
      } else if (act==='box') {
        this.box(42,139,116,51,4,'#d48f53',navy,2);
        this.box(38,133,124,17,3,'#f5bf78',navy,2);
        this.box(90,134,20,33,1,'#ffe0a2');
        this.path([[55,180],[75,180]],'#754321',3);
      } else if (act==='music') {
        for (const d of [-1,1]) {
          const x = 100+d*87, y=43+sin(t*5+d)*10;
          this.dot(x,y,7,5,gold);
          this.path([[x+5,y],[x+5,y-24],[x+15,y-20]],gold,4);
        }
      } else if (act==='broom') {
        c.save(); c.translate(136,157); c.rotate(sin(t*6)*.5-.34);
        this.path([[0,-46],[0,16]],'#ba732f',5);
        this.path([[-7,10],[-18,35],[18,35],[7,10],[-7,10]],navy,2,gold);
        this.box(-10,11,20,5,2,teal); c.restore();
      } else if (act==='fish') {
        const y=169-60*(1-cos(t*2))/2;
        this.path([[129,163],[171,53,205,92]],'#cc8846',5);
        this.path([[205,92],[205,y]],'#70adc8',2);
        for (const d of [-1,0,1]) this.path([[192,y+d*6],[218,y+d*6]],navy,2);
        this.dot(205,y,9,12,'#ff6942',navy,2); this.dot(205,y-9,6,5,ink);
        this.path([[205,y-4],[205,y+10]],navy,2);
      } else if (act==='sleep' || act==='wake' && b<.35) {
        this.box(46,157,108,34,14,this.gradient(157,34,'#d5efff','#789ae0'),navy,2);
        for (let i=0;i<2;i++) {
          const x=169+i*17,y=36-i*24+sin(3*t+i)*5;
          this.path([[x,y],[x+12,y],[x,y+13],[x+12,y+13]],'#76bcf4',4);
        }
      } else if (act==='sad' || act==='ask') {
        this.dot(167,35,18,18,act==='sad'?'#f55557':gold,navy,2);
        this.path([[167,25],[167,36]],paper,4); this.dot(167,43,2.3,2.3,paper);
      } else if (act==='restart') {
        this.path([[43,51],[47,-14,153,-14,157,51]],'#a45f0e',2,gold);
        this.box(86,2,28,47,8,'#ffcf5b','#d98214',2);
        this.box(34,42,132,14,7,gold,'#b15f0b',2);
        this.box(60,130,80,48,9,navy,gold,4);
        c.fillStyle=paper; c.font='bold 35px system-ui'; c.textAlign='center'; c.fillText(String(p.seconds),100,166,70);
      }
    }
    draw(p) {
      const c = this.ctx, scale = this.canvas.width/320;
      c.setTransform(scale,0,0,scale,60*scale,60*scale);
      c.clearRect(-60,-60,320,320);
      if (p.faceLeft) { c.translate(200,0); c.scale(-1,1); }
      c.lineCap = c.lineJoin = 'round';
      c.save();
      const pivotX=p.grip?100+p.grip.x*200:100,pivotY=p.grip?100+p.grip.y*200:191;
      c.translate(pivotX,pivotY); c.rotate(p.lean); c.scale(1-p.squash*.5,1+p.squash); c.translate(-pivotX,-pivotY);
      if (p.act==='box') {
        c.beginPath(); c.rect(-60,-60,320,199); c.clip();
        c.translate(0,32+37*sin(p.clock*3));
      }
      if (p.tent) {
        this.path([[-37,194],[89,-28],[184,-28],[247,194]],'#623b35',5,'#df774b');
        this.path([[-37,194],[89,-28],[213,194]],'#623b35',5,'#ffcb7b');
        this.path([[-15,194],[89,8],[191,194]],'#623b35',3,'#423951');
      }
      this.body(p);
      this.head(p);
      if (p.act==='salute') this.ball(161,p.beat<.8?107:144,9);
      c.restore();
      this.prop(p);
      if (p.act==='joy' || p.act==='warp') {
        for (let i=0;i<12;i++) {
          const a=tau*i/12, r = p.act==='joy' ? 60+85*p.beat:145-90*p.beat;
          const x = 100+cos(a)*r, y=94+sin(a)*r*.85;
          const w=8*sin(Math.PI*p.beat);
          c.save(); c.translate(x,y); c.rotate(p.clock*3+i);
          c.fillStyle=['#ffd163','#20e8e1','#6facff'][i%3]; c.fillRect(-w*.46,-w,w*.92,w*2); c.restore();
        }
      }
    }
  }
  window.AgentBotPetRig = PetRig;
})();
