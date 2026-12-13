(() => {
  const {Layer,ease}=window.AgentBotPetWorld;
  const {sin,cos,PI,min,max}=Math;
  const gold='#ffd060',cream='#fff5bd',pine='#0d594d';
  const palettes=[['#eb497c','#ff98ac','#fff5d7'],['#f3703d','#ffb855','#fff09c'],['#9069fa','#d4a2ff','#fff8f5']];
  class Garden extends Layer {
    constructor(...args) {
      super(...args);
      this.palette=this.brain.pick(palettes);
      this.bend=this.range(-7,7);
      this.speed=this.range(.85,1.25);
      const tree=this.kind==='tree';
      this.branches=Array.from({length:tree?16:9},(_,i)=>{
        const f=i/(tree?15:8);
        const spread=Math.sin(.55+f*2.48);
        const x=tree?(i%2?1:-1)*this.range(29,58)*spread:(f-.5)*104;
        return {x,y:tree?-this.range(56,72)-f*63:-this.range(30,80)+Math.abs(x)*.26,
          fork:tree?-29-f*45:0,bend:this.range(-16,16),
          r:this.range(6.8,11.4),phase:this.range(0,6.28),delay:this.range(0,.085),fruit:i%3===0 || i%7===3};
      });
      this.tiers=Array.from({length:5},(_,i)=>({
        i,w:54-i*8+this.range(-3,3),y:-25-i*20,bulbs:Array.from({length:9-i},(_,j)=>({
          f:(j+.5)/(9-i),color:this.brain.pick(['#ff6882','#7dfffd','#ffa641','#fff6ac','#a997ff']),phase:this.range(0,PI*2),
        })),
      }));
    }
    draw(t) {
      const {root,base,scale}=this.point,c=this.ctx;
      const wind=this.world.sky?.breeze || 0;
      c.globalAlpha*=this.opacity;
      c.translate(root,base);c.scale(scale,scale);
      this.dot(0,-1,43,3,'#0a273630');
      const f=t/this.duration;
      this.at(0,0,0,ease(t,0,2)*ease(f,1,.95),1,()=>{
        this.path([[-38,0],[-24,-1,-20,-5],[-4,-11,9,-6],[27,-7,37,0]],null,0,this.gradient(-8,8,'#9e633b','#50344a'));
        for (const side of [-1,1]) {
          for (let i=0;i<6;i++) {
            const x=side*(i*3+11),y=-8-4*sin(i*7.8+side+wind+t*.3);
            this.path([[x,0],[x+side*3,y,x+side*(6+sin(i)*4),y-1],[x+side*3,-5,x+side*2,0]],null,0,i%2?'#389966':'#97ce73');
          }
        }
      });
      this.at(0,0,.012*sin(t*1.46)+.035*wind,1,1,()=>{
        if (this.kind==='fir') this.fir(t);
        else this.grow(t,f);
      });
      if (this.kind==='fir') {
        for (const d of [-1,1]) {
          const visit=this.world.visit;
          if (visit?.kind==='christmas' && visit.ref===this.ref && d===Math.sign(this.point.x-root)) continue;
          const amount=ease(t,13+d,15+d);
          this.at(31*d,0,0,amount,amount,()=>this.gift(d<0?'#de3354':'#437dcd',d<0?gold:'#6df3df'));
        }
      }
      if (this.world.sky?.snow) {
        const a=ease(t,3,26)*this.world.sky.depth;
        this.dot(0,-1,55*a,3.6*a,'#d3f2ff');
      }
    }
    gift(box,ribbon) {
      this.box(-10,-15,20,15,2,box,'#442446',.8);this.box(-11,-18,22,5,1,box,'#733046',.8);
      this.box(-2,-18,4,18,1,ribbon);
      for (const d of [-1,1]) this.path([[0,-18],[d*4,-27,d*11,-20],[d*7,-17,0,-18]],ribbon,1.8);
    }
    fir(t) {
      const c=this.ctx;
      const size=ease(t,0,10);
      c.scale(.08+.92*size,.08+.92*size);
      this.box(-6,-80,12,80,2,'#965336');
      for (const {i,w,y,bulbs} of this.tiers) {
        const a=ease(t,i*1.25,4+i*1.25);
        if (!a) continue;
        this.at(sin(i+t*.62)*1.3,y,0,a,a,()=>{
          this.path([[0,-39],[-.36*w,-20,-w*.74,-9,-w,-2],[-w*.78,1,-w*.6,0],[-w*.87,8],[-w*.6,10,-w*.25,6],
            [-w*.32,11],[0,8,w*.25,5],[w*.2,10],[w*.69,8,w*.86,2],[w*.67,-1],[w*1.03,-2],[w*.56,-12,w*.23,-27,0,-39]],
            pine,1,this.gradient(-34,45,'#65dbad','#138c78','#06594f'));
          for (const d of [-1,1]) {
            this.path([[0,-39],[d*w*.34,-24,d*w*.63,-14,d*w,-2],[d*w*.72,-4,d*w*.54,-11],
              [d*w*.62,-6],[d*w*.25,-13,0,-29]],null,0,'#e5faff');
            for (let j=0;j<5;j++) {
              const x=d*(.11+j*.14)*w;
              this.path([[x,-14+j*1.5],[x+d*3,-7+j*1.5,x+d*7,-5+j*1.5]],'#8ceead62',1.45);
            }
          }
          c.globalAlpha*=ease(t,7+i*.65,9+i*.65);
          this.path([[-w*.8,-7],[0,7,w*.8,-7]],'#ffcb55',1.1);
          for (const {f,color,phase} of bulbs) {
            const x=(f-.5)*w*1.6,y=-7+28*(1-f)*f;
            this.glow(x,y,9,color,.64+.26*sin(3*t+phase));
            this.dot(x,y+1,2.1,2.4,color);this.dot(x-.45,y,1,1,'#fffbe4');
          }
          const x=w*.36*(i%2?-1:1);
          this.dot(x,-10,4,4,i%2?'#f0415c':'#ffbe39','#752b52',.65);
          this.dot(x-1,-11,1.4,1.4,'#fff4c3');
        });
      }
      const lit=ease(t,8.6,11.6);
      this.glow(0,-144,40,gold,lit*(.52+.16*sin(t*3)));
      this.star(0,-144,13*lit,gold,5);this.star(0,-144,7*lit,'#fffadb',5);
      for (let i=0;i<12;i++) {
        const f=(t*.086+i*.381)%1;
        this.star(sin(i*3.61+t*.64)*(60-43*f),-24-125*f,lit*2.7*sin(PI*f),cream);
      }
    }
    grow(t,u) {
      const tree=this.kind==='tree',c=this.ctx;
      // The trunk sprouts first. Branch tips carry their own leaves, buds and fruit.
      const height=(.12*ease(t,0,4)+.88*ease(u,0,.26))*ease(u,.99,.88);
      if (tree) {
        const y=-91*height;
        this.path([[-7,0],[-2,y*.31,this.bend,y*.72,0,y],[2,y],[this.bend+6,y*.5,4,y*.31,8,0]],'#6e4036',1,
          this.gradient(y,-y||1,'#a96e42','#713e39'));
        this.path([[-3,-2],[0,y*.56,this.bend*.5+1,y*.74]],'#e5aa62',1.2);
      }
      for (const [i,b] of this.branches.entries()) {
        const delay=b.delay+(tree?i*.004:0);
        const grown=ease(u,delay,.23+delay)*ease(u,.97,.84+delay*.34);
        const ax=tree?0:b.x*.31,ay=b.fork*height;
        const sway=sin(t*this.speed+b.phase)*1.45+(this.world.sky?.breeze||0)*3;
        const x=ax+(b.x-ax+sway)*grown,y=ay+(b.y-ay)*grown;
        if (grown<=0) continue;
        const control=(x+ax)*.46+b.bend*grown,cy=ay+(y-ay)*(tree ? .48 : .08);
        const dry=ease(u,.63+delay,.82+delay);
        this.path([[ax,ay],[control,cy,x,y]],tree?'#99613d':dry>.5?'#a27544':'#25815b',tree?2.2:1.6);
        const leaves=ease(u,delay,.14+delay);
        for (let j=0;j<(tree?6:3);j++) {
          const f=.47+j*(tree ? .103 : .18);
          const lx=ax*(1-f)**2+2*control*f*(1-f)+f*f*x,ly=ay*(1-f)**2+2*cy*f*(1-f)+f*f*y;
          const side=(i+j)%2?1:-1;
          const drop=ease(u,.72+delay+j*.01,.79+delay+j*.01);
          if (drop===1) continue;
          const size=leaves*(1-drop*.5);
          const color=dry>(.12+.13*j)?(j%2?'#ffad42':'#dd6340'):['#59c482','#28986e','#99d75b'][j%3];
          this.at(lx+drop*11*sin(drop*6+i),ly*(1-drop)+drop*-2,side*(.5+j*.18+2*drop)+sway*.06,size,size,()=>{
            c.globalAlpha*=1-drop;
            this.path([[0,0],[-9,-6,-3,-14,0,-16],[5,-13,8,-4,0,0]],'#297e5555',.7,color);
            this.path([[0,0],[0,-10]],'#fff7b873',.8);
          });
        }
        const bloom=ease(u,.19+delay,.3+delay);
        if (!bloom) continue;
        const fall=ease(u,.46+delay,.55+delay);
        if (fall<1) for (let j=0;j<6;j++) {
          const a=j*PI/3+b.phase,drop=ease(fall,j*.055,.7+j*.055);
          const r=b.r*bloom;
          this.at(x+cos(a)*r*.58+sin(i+j+drop*6)*22*drop,y+(sin(a)*r*.58-y*drop*drop)-4*drop,a+drop*PI*2,1,1,()=>{
            c.globalAlpha*=1-drop;
            this.dot(0,0,r*.61,r*.4,j%2?this.palette[0]:this.palette[1]);
            this.dot(r*.24,-r*.1,r*.19,r*.12,'#ffffff60');
          });
        }
        this.dot(x,y,3.6*bloom*(1-fall),3.6*bloom*(1-fall),cream,'#dc9129',fall<1 ? .7 : 0);
        if (!b.fruit) continue;
        const drop=ease(u,.64+delay,.69+delay);
        const ripe=ease(u,.47+delay,.57+delay)*ease(u,.8+delay,.72+delay);
        if (ripe<=0) continue;
        const r=(tree?6:3.8)*ripe;
        const bounce=ease(u,.69+delay,.72+delay);
        const fy=y+(-r-y)*drop*drop-9*sin(bounce*PI);
        const fx=x+Math.sign(x)*drop*11;
        this.dot(fx,fy,r,r,drop?'#e9813e':this.gradient(fy-r,2*r,'#ffb74b','#f4424e','#ac2744'));
        this.dot(fx-r*.38,fy-r*.34,r*.25,r*.25,'#fff3cb');
        this.path([[fx,fy-r*.83],[fx+1,fy-r*1.44]],'#6b4128',1.3);
      }
    }
  }
  window.AgentBotPetGarden=Garden;
})();
