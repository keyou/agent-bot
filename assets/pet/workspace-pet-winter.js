(() => {
  const {Layer,ease}=window.AgentBotPetWorld;
  const {sin,cos,PI,min,max,abs}=Math;
  const cream='#fff3d7',red='#ea3650',wine='#88263e',gold='#ffca55',ink='#482535';
  class Winter extends Layer {
    constructor(...args) {
      super(...args);
      this.side=this.brain.pick([-1,1]);
      this.speed=this.range(13,19);
      this.phase=this.range(0,6.28);
      this.flying=this.kind==='christmas';
      this.delay=this.flying?this.speed*.76:0;
      this.coat=this.brain.pick(['#bf6234','#b35833','#af603b']);
    }
    draw(t) {
      const {root,base,scale,x}=this.point,c=this.ctx;
      const time=t-this.delay;
      this.watch=null;
      if (this.kind==='christmas') {
        const back=t-this.duration+this.speed+3;
        this.flying=back>0 || t<this.speed+2;
        if (this.flying) this.fly(back>0?back:t-2,back>0?-this.side:this.side);
        if (this.world.plant?.ref===this.ref) this.deliver(t);
      }
      if (time<=0) return;
      const inside=this.world.plant && Math.abs(this.world.plant.point?.root-root)<110;
      const side=x<root?1:-1;
      const arrive=ease(time,0,3.6),leave=ease(t,this.duration-10,this.duration-2);
      const stride=(1-arrive)+leave;
      const cycle=sin(time*.28+this.phase);
      const dx=side*(inside?66:28+cycle*23+stride*11)*scale;
      const forward=leave>0?side:inside || stride?-side:side*Math.tanh(14*cos(time*.28+this.phase));
      const grazing=inside?ease(sin(time*.81+this.phase),.3,1):0;
      const size=scale*(inside ? .87 : 1.13);
      const y=base-abs(sin(time*5))*stride*4;
      c.globalAlpha*=this.opacity*arrive*(1-leave);
      this.at(root+dx,y,0,forward*size,size,()=>{
        this.dot(0,-1,22,2.3,'#12254c33');
        this.reindeer(time,inside?stride:max(stride,.75*abs(cos(time*.28+this.phase))),grazing);
      });
      if (!this.watch) this.watch={x:root+dx,y:y-39*size};
    }
    deliver(t) {
      const {root,scale,base,x}=this.point,{w,h,plant}=this.world;
      const target=root+31*scale*Math.sign(x-root);
      // Release above the actual destination, even if the user resized the pane en route.
      if (!this.parcel) {
        if (t<2 || this.watch && this.side*(this.watch.x-target)<0) return;
        this.parcel={time:t,x:this.watch?.x??target,y:min(base-70,this.watch?.y??h*.2)};
      }
      const p=this.parcel,age=t-p.time,f=ease(age,0,4.8);
      const sway=sin(5*PI*f)*sin(PI*f),px=p.x+(target-p.x)*f+sway*21;
      const py=p.y+(base-p.y)*f;
      this.ctx.save();this.ctx.globalAlpha*=this.opacity*ease(age,0,.22);
      this.at(px,py,.18*sway,scale,scale,()=>{
        if (f<1) {
          const open=ease(age,0,.58)*ease(f,1,.92);
          this.at(0,-17,0,open,open,()=>{
            for (const d of [-1,1]) this.path([[d*7,1],[d*20,-26]],cream,1);
            this.path([[-21,-26],[-18,-49,18,-49,21,-26],[9,-29,0,-24],[-9,-29,-21,-26]],wine,1,red);
            this.path([[-8,-26],[-6,-49,6,-49,8,-26],[0,-23,-8,-26]],null,0,cream);
          });
        }
        plant.gift('#367de0','#ffe796');
        if (age>4.6 && age<6.2) for (let i=0;i<10;i++) {
          const k=(age-4.6)/1.6;
          this.star(cos(i*4)*32*k,-8-k*33*abs(sin(i*4)),3*sin(k*PI),gold);
        }
      });
      this.ctx.restore();
    }
    reindeer(t,run,nod) {
      const coat=this.coat;
      const wave=sin(t*9);
      for (const d of [-1,1]) for (const j of [-1,1]) {
        const stride=wave*d*j*run;
        const x=11*d+j*1.7;
        const foot=x+stride*9+run*d*3,y=-2-run*(1+cos(t*9)*d*j)*2.7;
        this.path([[x,-20],[x+stride*6,-11],[foot,y]],j===-1?'#6f3440':coat,4.2);
        this.path([[foot-1,y],[foot+1,y]],ink,4);
      }
      this.path([[-14,-24],[-26,-36,-25,-19,-15,-19]],'#934133',1,cream);
      this.dot(0,-20,17.5,9.6,this.gradient(-30,18,'#efa954',coat),'#73352b',1);
      this.path([[-10,-16],[-4,-12,12,-15],[2,-7,-10,-16]],null,0,cream);
      for (const [x,y] of [[-10,-23],[-5,-25],[-2,-21]]) this.dot(x,y,1.4,1.3,cream);
      this.at(10,-23,nod*.76+sin(t*2)*.045,1,1,()=>{
        this.path([[0,0],[7,-14]],coat,12);
        this.path([[5,0],[11,-12]],cream,4);
        this.path([[1,-6],[-11+run*-5,-8+sin(t*6)*2],[-19,-5]],red,4);
        this.path([[-2,-8],[10,-3]],'#b61939',5);
        this.dot(9,-1,2.8,2.8,gold,'#b2651c',.6);
        for (const d of [-1,1]) {
          const x=7+5*d;
          const horn=[[x,-21],[x+7*d,-29,x+6*d,-36]];
          this.path(horn,'#874125',3.4);this.path(horn,gold,1.8);
          this.path([[x+4*d,-28],[x+10*d,-30],[x+12*d,-33]],gold,2.3);
          this.path([[x+5*d,-31],[x+d,-34]],gold,2);
          this.path([[x,-17],[x+15*d,-29,x+13*d,-15,x,-15]],'#763130',1,coat);
          this.path([[x,-17],[x+7*d,-19]],'#ffa78e',1.8);
        }
        this.dot(8,-16,10.4,9.3,this.gradient(-26,18,'#f9bc6a',coat),'#89422c',.9);
        this.dot(14,-12,7.4,5.6,cream);
        const blink=cos(t*2.8)>.985 ? .24 : 1;
        this.dot(9,-17,2.1,2.56*blink,ink);
        if (blink===1) this.dot(9.6,-18,.77,.77,'white');
        this.dot(4,-13,2.5,1.3,'#ff9480');
        this.glow(20,-13,8,'#ff4438',.55+.2*wave);
        this.dot(20,-13,3.25,2.8,'#ff323f',wine,.6);this.dot(21,-14,1,.6,cream);
      });
    }
    fly(t,dir) {
      if (t<0) return;
      const {w,h}=this.world;
      const u=min(1,t/this.speed),s=min(1.12,w/690+.21,h/520);
      const margin=180*s;
      const x=-margin+(w+2*margin)*(dir===1?u:1-u);
      const y=min(196,h*.27)+min(54,h*.072)*sin(u*PI*2+this.phase)+9*sin(t*2);
      this.watch={x,y};
      this.at(x,y,.13*cos(u*PI*2+this.phase)*dir,s*dir,s,()=>{
        for (let i=0;i<39;i++) {
          const f=(i*.618+t*.57)%1;
          const px=-35-185*f,py=5+f*(sin(i*37+t*1.35)*19+24*f);
          const color=i%3===0?'#91eeff':gold;
          this.glow(px,py,6*(1-f),color,.44);this.star(px,py,(1-f)*3,color);
        }
        for (let i=0;i<2;i++) {
          const x=84+i*61,y=-6-i*8+sin(t*6+i*3)*4;
          this.path([[i?79:32,-17],[x-37,-11,x+10,y-21]],gold,1.45);
          this.at(x,y,-.14,1,1,()=>this.reindeer(t+i*.23,1,0));
        }
        this.at(0,sin(t*5)*1.4,0,1,1,()=>this.sleigh(t));
      });
    }
    sleigh(t) {
      this.dot(-21,-27,15,19,this.gradient(-48,32,'#c68542','#864028'),ink,1);
      this.path([[-26,-41],[-32,-52],[-21,-50],[-13,-53],[-17,-40]],ink,1,'#a65f33');
      this.path([[-26,-42],[-17,-42]],gold,2);
      this.box(-6,-36,28,24,7,red,wine,1.2);
      this.path([[-2,-21],[20,-21]],ink,5);this.box(8,-25,7,7,1,gold);
      this.at(1,-29,-.6+sin(t*5)*.42,1,1,()=>{
        this.path([[0,0],[-10,-13]],red,8);this.path([[-12,-10],[-7,-14]],cream,4);
        this.dot(-13,-17,4.6,5.3,'#11675c',ink,1);this.dot(-9,-15,2,2,'#258173');
      });
      this.dot(8,-42,14,14,cream,wine,1);
      this.dot(9,-43,11,9,'#ffb788');
      this.path([[-4,-41],[-11,-30,4,-24,10,-23],[20,-25,25,-37,20,-42],[17,-37,7,-37,-4,-41]],'#ebcdab',1,'#fffef1');
      for (const d of [-1,1]) {
        this.dot(11+d*5,-44,1.25,1.75,ink);
        this.dot(11+d*8,-41,2,1.5,'#ff866b');
        this.dot(11+d*3,-38,4.6,2.6,cream);
      }
      this.dot(11,-40,2.9,2.2,'#ff7f61');
      this.path([[-6,-50],[-3,-76,19,-60,25,-61],[20,-55,19,-49]],wine,1,red);
      this.box(-6,-54,28,6.6,3,cream);this.dot(26,-61,4.4,4.4,cream);
      this.path([[-20,-12],[-23,-3],[20,-3],[17,-12]],gold,2.7);
      this.path([[-36,-27],[-10,-9,26,-11,32,-22],[47,-24,28,-6],[23,-6,-17,-6],[-33,-6,-36,-27]],wine,1.6,
        this.gradient(-24,18,'#ff5c42','#bc1740'));
      this.path([[-37,-27],[-12,-10,24,-11,32,-22]],gold,2);
      this.path([[-34,-3],[26,-3],[47,-4,38,-14,34,-10]],gold,2.5);
      this.star(4,-11,4,cream,5);
    }
  }
  window.AgentBotPetWinter=Winter;
})();
