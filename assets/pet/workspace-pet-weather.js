(() => {
  const {Layer,ease}=window.AgentBotPetWorld;
  const {inFloatingPanel,sceneryElementAt}=window.AgentBotPetStage;
  const {sin,cos,min,max,PI,floor}=Math;
  const ice='#c6edff',white='#f6ffff',fadeStart=.69;
  class Weather extends Layer {
    // The temporary Canvas display and the installed SVG trim trace the same cable.
    static garland = {
      wire:'#357067', colors:['#ffc538','#ff6072','#51ffd6','#80b6ff'],
      radius:8, rx:1.55, ry:2.2, speed:3,
      trace(left,right,y,fraction,arc,bulb) {
        const count=Math.ceil((right-left)/62);
        if (count<=0 || !fraction) return;
        const span=(right-left)/count;
        for (let i=0;i<count;i++) {
          const t=min(1,fraction*count-i);
          if (t<=0) break;
          const x=left+i*span;
          // Shorten the quadratic without moving previously installed bulbs.
          arc(x,y,span*t,13*t,26*t*(1-t),i);
          for (let j=0;j<3;j++) {
            const v=(j+.5)/3;
            if (v>t) break;
            bulb(x+span*v,y+2+26*v*(1-v),this.colors[(3*i+j)%this.colors.length],i+j);
          }
        }
      },
    };
    constructor(...args) {
      super(...args);
      this.snow=['snow','christmas'].includes(this.kind);
      this.rain=['rain','storm'].includes(this.kind);
      this.wind=this.range(-1,1);
      this.gust=this.range(0,12);
      this.clouds=Array.from({length:9},(_,i)=>({
        x:(i+this.range(0,.45))/9,y:this.range(.05,.24),width:this.range(185,442),speed:this.range(5,19),
        puffs:Array.from({length:10},(_,j)=>({x:(j-4.5)*.08,r:this.range(.065,.156)*(1.3-.14*Math.abs(j-4.5))})),
      }));
      const prior=this.world.sky;
      if (prior?.snow && !this.snow) this.flurry=prior.drops;
      this.hasSnow=!!prior?.hasSnow;
      this.surfaces=this.hasSnow?prior.surfaces:[];
      this.drops=[];this.splashes=[];this.powder=[];this.boltAt=this.range(3.5,7);
    }
    get windingDown() {return this.world.pet.clock-this.start>=this.duration*fadeStart;}
    measure() {
      const {w,h,pet}=this.world;
      const old=new Map(this.surfaces.map(edge=>[edge.el,edge]));
      // Only reconstruct old snow when opening a page after the snowfall.
      const cover=this.ambient && !this.snow && !this.nextMeasure && !old.size
        ? (pet.life.state.weather?.snow || 0)/100 : 0;
      this.surfaces=[];
      const add=(el,l,r,y,height)=>{
        if (r-l<46 || y<12 || y>h) return;
        const prior=old.get(el);
        const n=min(128,Math.ceil((r-l)/9));
        const phase=prior?.phase??this.range(0,30);
        // A stable, uneven wind line keeps even a long snowfall from forming a flat bar.
        const peaks=prior?.bins.length===n ? prior.peaks : Array.from({length:n},(_,i)=>
          height*(.87+.17*sin(i*.36+phase)+.08*cos(i*.86+phase)+.10*sin(i*.14+phase*2)
            +.08*Math.exp(-Math.abs(i-n*(this.wind<0 ? .18 : .82))*.15)));
        const bins=prior?.bins.length===n ? prior.bins : peaks.map((peak,i)=>
          prior ? prior.bins[floor(i*prior.bins.length/n)] : peak*cover);
        this.surfaces.push({el,l,r,y,height,bins,peaks,phase});
      };
      const selectors='.session-search,.session-composer,.session-message.user,.workspace-terminal-header,.file-toolbar,.session-recent-tasks,.session-chat-header,.file-tab-strip,.session-task-header,.git-graph-header';
      const targets=[...pet.app.querySelectorAll(selectors)];
      for (const el of new Set(targets.slice(0,12).concat(targets.slice(-28)))) {
        if (inFloatingPanel(el)) continue;
        const b=el.getBoundingClientRect();
        const left=max(0,b.left)+8,right=min(w,b.right)-8;
        // The recent list keeps its bottom rule even when its resize handle is hidden.
        const bottomRule=el.classList.contains('session-recent-tasks');
        const y=bottomRule ? b.bottom-1 : b.top+1;
        if (y<12 || y>h || right<=left || !b.height) continue;
        const hit=sceneryElementAt((left+right)/2,bottomRule ? y : y+1);
        if (hit && !el.contains(hit) && !hit.contains(el)) continue;
        add(el,left,right,y,el===pet.session.composer?9:4.8);
      }
      add(null,0,w,h,15);
      this.surfaces.sort((a,b)=>a.y-b.y);
      this.nextMeasure=this.world.pet.clock+1.2;
    }
    resizeDrops() {
      const {w,h,strength}=this.world;
      const base=min(this.rain?360:245,Math.ceil(w*h/(this.rain?3650:4900))+42);
      const count=Math.ceil(base*Math.sqrt(strength));
      while (this.drops.length<count) this.drops.push(this.particle(true));
      this.drops.length=count;
    }
    particle(first=false) {
      const {w,h}=this.world,z=this.range(.23,1);
      return {x:this.range(0,w),y:first?this.range(-h*.3,h):this.range(-42,-4),
        z,phase:this.range(0,PI*2),speed:this.range(.7,1.24)*z,crystal:this.snow && z>.73 && this.brain.random()<.26};
    }
    draw(t,dt) {
      const {w,h,pet,dark}=this.world,c=this.ctx;
      const u=t/this.duration;
      this.breeze=sin(this.gust+t*.32)*.4+sin(t*.09)*.36+this.wind*.66;
      const ground=this.ambient && pet.life.state.weather;
      if (ground?.wind !== undefined) this.breeze *= .35 + min(1.4,ground.wind/25);
      if (this.snow || this.rain || ground?.snow || this.hasSnow || this.flurry) {
        if (!this.surfaces.length || !this.nextMeasure || pet.clock>=this.nextMeasure || this.world.dirty && pet.clock-this.lastMeasure>.12) {
          this.measure();this.lastMeasure=pet.clock;
        }
      }
      if (this.kind==='christmas') this.aurora(t);
      else if (this.kind==='mist') {
        const sky=this.gradient(0,h, dark?'#91bae300':'#8aacd000',dark?'#cbe7ff2a':'#789ec234');
        c.fillStyle=sky;c.fillRect(0,0,w,h);
        for (let i=0;i<12;i++) {
          const x=w*(.5+.65*sin(i*5+t*(.043+.002*i))),y=h*(.44+.05*i+.09*cos(i+t*.21));
          this.at(x,y,.05*sin(i+t*.05),1,.16+.08*cos(i),()=>{
            this.glow(0,0,w*.36+115,dark?'#dbf4ff':'#81aaca',.16*this.boost);
          });
        }
      } else if(this.kind!=='thaw') this.cloudbank(t);
      const fade=ease(u,.81,fadeStart);
      this.drizzle=fade>0;
      if (this.kind==='storm' && fade>.5 && !this.world.quiet) this.lightning(t);
      if (this.snow || ground?.snow || this.hasSnow || this.flurry) {
        const alpha=c.globalAlpha;
        c.globalAlpha=this.snowAlpha;
        const cover=(ground?.snow || 0)/100;
        const previous=this.depth??1;
        this.depth=this.ambient ? (this.snow ? .86+.14*cover : cover) : ease(u,1,.78);
        // Cold weather preserves the pack. Sun and rain erode the loose top first.
        let melt=0;
        if (this.snow) {
          if (!this.ambient) melt=max(0,previous-this.depth)*1.25;
        } else if (!cover || ground.thaw || this.rain) {
          const seconds=this.rain ? 12 : pet.life?.state?.sky==='sun' ? 26 : 55;
          melt=dt/seconds;
        }
        this.drifts(t,melt,cover*(this.rain ? .45 : .7));
        if (this.flurry) {
          if (t>=4) this.flurry=null;
          else this.precipitation(t,dt,ease(t,4,0),this.flurry);
        }
        c.globalAlpha=alpha;
      }
      if (this.rain || this.snow) {
        this.resizeDrops();
        this.precipitation(t,dt,fade);
      }
    }
    cloudbank(t) {
      const {w,h,dark}=this.world,c=this.ctx,high=this.kind==='cloud';
      const storm=this.kind==='storm';
      const color=dark?(storm?'#868cc6':'#a6d4fe'):(storm?'#546cb3':'#638abf');
      const sky=this.gradient(0,min(325,h*.5),color+(storm?'38':'23'),color+'00');
      c.fillStyle=sky;c.fillRect(0,0,w,min(325,h*.5));
      for (const [i,m] of this.clouds.entries()) {
        if (i>2+w/278) break;
        const width=m.width*min(1,w/610+.28);
        const x=((m.x*(w+width)+t*m.speed+15*sin(t*.22+i))%(w+width))-width*.5;
        const y=m.y*min(780,h)*(high?1:.53)+6*cos(t*.25+i);
        // Cache soft volumes. Moving a cloud shouldn't rebuild the gradients.
        if (!m.sprite || m.dark!==dark) {
          const sprite=m.sprite=document.createElement('canvas');
          m.dark=dark;sprite.width=512;sprite.height=240;
          const brush=new window.AgentBotPetRig(sprite),g=brush.ctx;
          g.translate(256,164);
          for (const puff of m.puffs) {
            const px=puff.x*492,r=puff.r*412;
            g.save();g.translate(px,-r*.42);g.scale(1.25,.92);
            brush.glow(0,0,r*1.45,color,.58);
            brush.glow(0,-r*.32,r,dark?'#def5ff':'#93bae3',.55);
            g.restore();
          }
          g.scale(1,.21);brush.glow(0,0,248,color,.78);
        }
        c.save();c.globalAlpha*=(high ? .29 : .22)*this.boost;
        c.drawImage(m.sprite,x-width/2,y-.27*width,width,width*.39);c.restore();
      }
    }
    aurora(t) {
      const {w,h,dark}=this.world,c=this.ctx;
      const y=min(250,h*.37);
      for (let i=0;i<3;i++) {
        const g=c.createLinearGradient(0,0,w,0);
        const colors=dark?['#827bff','#29e8dd','#56ffb8','#89adff','#d587ff']:['#946cde','#219ac0','#31c390','#436fde','#c46baf'];
        colors.forEach((v,j)=>g.addColorStop(j/4,v));
        c.save();
        const alpha=c.globalAlpha*this.boost;
        const wave=x=>y*(.35+.14*sin(x*6+t*.16+i)+.22*cos(4*x-t*.12+i*.4));
        for (let j=0;j<25;j++) {
          c.beginPath();
          for (let k=0;k<=48;k++) c.lineTo(w*k/48,wave(k/48)-j*y/42);
          c.globalAlpha=alpha*(1-j/25)*.038;
          c.lineWidth=y/14;c.strokeStyle=g;c.stroke();
        }
        c.restore();
      }
      const {garland}=Weather;
      for (const edge of this.surfaces) {
        if (edge.y<14 || edge.y>75 || edge.r-edge.l<100) continue;
        const installed=this.world.pet.life?.decorations?.headerLights;
        const left=installed && Math.abs(edge.y-3-installed.y)<10 ? max(edge.l,installed.end) : edge.l;
        if (edge.r-left<20) continue;
        garland.trace(left,edge.r,edge.y-3,1,
          (x,y,w,h,dy)=>this.path([[x,y],[x+w/2,y+h,x+w,y+dy]],garland.wire,1),
          (x,y,color,phase)=>{
            this.glow(x,y,garland.radius,color,.46+.25*sin(garland.speed*t+phase));
            this.dot(x,y,garland.rx,garland.ry,color);
          });
      }
    }
    lightning(t) {
      const {w,h}=this.world;
      if (t>=this.boltAt) {
        const x=this.range(.18,.82)*w,y=this.range(22,65);
        const branches=[];
        const branch=(x,y,length,n,slope)=>{
          const line=[[x,y]];branches.push(line);
          for (let i=1;i<=n;i++) {
            x+=length/n*(slope+this.range(-1.4,1.4));y+=length/n;
            line.push([x,y]);
            if (n>10 && i%5===0) branch(x,y,length*this.range(.11,.25),7,this.range(-1,1));
          }
        };
        branch(x,y,min(335,h*.47),21,this.wind*.35);
        this.bolt={x,y,branches,time:t};
        this.boltAt=t+this.range(10,22);
      }
      if (!this.bolt || t-this.bolt.time>.87) return;
      const {x,y,time,branches}=this.bolt;
      const age=t-time;
      this.ctx.save();
      this.ctx.globalAlpha*=ease(age,0,.08)*ease(age,.86,.11);
      this.glow(x,y,218,'#afabff',.54);
      for (const [i,line] of branches.entries()) {
        this.path(line,'#9b90ff39',i?3:9);
        this.path(line,'#b6ceff',i ? .7 : 2.6);
        if (!i) this.path(line,'#fffaff',1.2);
      }
      this.ctx.restore();
    }
    deposit(edge,j,mass) {
      const {bins,peaks}=edge;
      for (let k=max(0,j-2);k<=min(bins.length-1,j+2);k++) {
        const cap=peaks[k]*this.depth;
        if (cap<=bins[k]) continue;
        const distance=Math.abs(k-j);
        const lee=1+Math.sign(k-j)*.36*this.breeze;
        const amount=mass*(distance===0?2.3:distance===1?1.1:.32)*lee;
        // Fresh powder spreads to either side. A full patch catches less snow.
        bins[k]=min(cap,bins[k]+amount*(1-(bins[k]/cap)**3));
      }
      this.hasSnow=true;
    }
    precipitation(t,dt,fade,flurry) {
      const {w,h,dark,pet}=this.world,c=this.ctx;
      const drops=flurry || this.drops;
      const rain=this.rain && !flurry,speed=rain?494:56,color=dark?(rain?'#8accff':white):(rain?'#4188cf':'#81b5dd');
      const wind=rain?this.breeze*95:this.breeze*34;
      const buildup=this.snow ? (1.05+.95*ease(t,1,38))*fade : 0;
      const {x:px,y:py,size}=pet.position || {};
      const umbrella=rain && !pet.hidden && !pet.life?.visitor && !pet.life?.elsewhere && (pet.show?.step?.id==='watchSky' || ((!pet.action || pet.life?.state?.action==='shelter') && !pet.show && !pet.route && !pet.drag && py>size));
      const hitUmbrella=umbrella?{y:py-size*.68,l:px-size*.4,r:px+size*.4}:null;
      const edges=hitUmbrella?[hitUmbrella,...this.surfaces]:this.surfaces;
      const alpha=c.globalAlpha;
      for (let i=0;i<drops.length;i++) {
        const d=drops[i],{z,phase}=d,prev=d.y;
        d.x+=(wind*z+(rain?0:sin(t*(.76+z*.57)+phase)*17+sin(t*.48+phase*2)*9))*dt;
        d.y+=speed*(.32+d.speed)*(rain?1:1+.12*cos(t*1.65+phase))*dt;
        if (d.x<0) d.x+=w;
        if (d.x>w) d.x-=w;
        let caught=d.y>h;
        for (const edge of edges) {
          if (prev>edge.y || d.y<edge.y-(edge.height || 0)*1.25 || d.x<edge.l || d.x>edge.r) continue;
          const n=edge.bins?.length || 0;
          const j=min(n-1,floor((d.x-edge.l)/(edge.r-edge.l)*n));
          const surface=edge.y-(n?edge.bins[j]:0);
          if (prev>surface || d.y<surface) continue;
          // Front flakes pass a ledge in parallax. Don't let the header catch the whole sky.
          if (edge.el && (z<.37 || this.brain.random()>(edge.y<85 ? .14 : .48))) continue;
          if (fade>0 && rain && this.splashes.length<48) this.splashes.push({x:d.x,y:surface,start:t,z});
          if (buildup) {
            if (d.crystal && n && edge.bins[j]>.8 && this.powder.length<12 && !this.world.quiet)
              this.powder.push({x:d.x,y:surface,start:t,z,wind:this.breeze});
            this.deposit(edge,j,z*buildup);
          }
          caught=true;break;
        }
        if (caught) {
          if (flurry) {drops[i--]=drops[drops.length-1];drops.pop();}
          else drops[i]=this.particle();
          continue;
        }
        if (d.y<0 || fade<=0) continue;
        const {x,y}=d;
        c.globalAlpha=alpha*fade*(rain ? .48 : .88)*z;
        if (rain) {
          c.beginPath();c.moveTo(x,y);c.lineTo(x-wind*z*.025,y-12*z-4);
          c.lineWidth=z*.85+.3;c.strokeStyle=color;c.stroke();
        } else if (d.crystal) {
          this.at(x,y,t*.72+phase,z,z,()=>{
            this.glow(0,0,11,'#9fd7ff',.44);c.beginPath();
            for (let j=0;j<6;j++) {
              c.rotate(PI/3);c.moveTo(0,0);c.lineTo(0,6);c.moveTo(-1.7,4.6);c.lineTo(0,3);c.lineTo(1.7,4.6);
            }
            c.lineWidth=1;c.strokeStyle=dark?ice:'#66a8e6';c.stroke();
          });
        } else this.dot(x,y,1.85*z,1.85*z,color);
      }
      c.globalAlpha=alpha;
      if (!rain) {
        if (this.powder.length) {
          this.powder=this.powder.filter(p=>t-p.start<.38);
          for (const {x,y,start,z,wind} of this.powder) {
            const f=(t-start)/.38;
            c.globalAlpha=alpha*z*(1-f)*fade;
            for (const d of [-1,1]) this.dot(x+(d*8+wind*5)*f,y-f*(1-f)*(16+d*5),1.1,.85,white);
          }
          c.globalAlpha=alpha;
        }
        return;
      }
      this.splashes=this.splashes.filter(drop=>t-drop.start<.44);
      for (const {x,y,start,z} of this.splashes) {
        const f=(t-start)/.44;
        c.globalAlpha=alpha*(1-f)*z;
        this.dot(x,y,1+10*f,1.8*f,null,color,.8);
        for (const d of [-1,1]) this.dot(x+d*f*8,y-f*(1-f)*24,1,1,color);
      }
      c.globalAlpha=alpha;
    }
    drifts(t,melt,cover) {
      const {dark}=this.world,c=this.ctx;
      this.hasSnow=false;
      for (const {bins,l,r,y,phase,height,peaks} of this.surfaces) {
        const dx=(r-l)/bins.length;
        let peak=0,wet=false;
        for (let i=0;i<bins.length;i++) {
          if (melt && bins[i]>peaks[i]*cover) {
            const exposure=this.rain ? 1.3 : 1.08+.16*sin(phase+i*.44);
            bins[i]=max(peaks[i]*cover,bins[i]-height*melt*exposure);
            wet=true;
          }
          peak=max(peak,bins[i]);
        }
        if (!peak) continue;
        this.hasSnow=true;
        c.beginPath();c.moveTo(l,y);
        let prev=0;
        for (let i=0;i<bins.length;i++) {
          const x=l+dx*(i+.5);
          const thick=bins[i]*min(1,(x-l)/9,(r-x)/9);
          if (i) c.quadraticCurveTo(x-dx,y-prev,x-dx*.5,y-(prev+thick)*.5);
          prev=thick;
        }
        c.quadraticCurveTo(r-dx*.5,y-prev,r,y);
        this.paint(this.gradient(y-peak,peak,white,ice,dark?'#88bde5':'#76abd9'));
        if (peak>2) {
          c.strokeStyle=dark?'#f9ffffad':'#ffffffd9';
          c.lineWidth=.75;
          c.stroke();
          if (!wet && !this.world.quiet) {
            for (let i=3;i<bins.length-2;i+=9) {
              const glint=sin(t*1.65+phase+i*3.3);
              if (glint>.91 && bins[i]>2.5) {
                const x=l+(i+.5)*dx,v=y-bins[i]+1,r=(glint-.91)*17;
                this.dot(x,v,r,.5,white);
                this.dot(x,v,.5,r,white);
              }
            }
          }
        }
        if (wet && y<this.world.h) {
          for (let k=0;k<min(3,Math.ceil((r-l)/260));k++) {
            const time=t*.65+phase+k*.61,f=time%1;
            const i=floor(bins.length*(.5+.46*sin(phase+k*5+floor(time))));
            if (bins[i]<.6 || bins[i]<=peaks[i]*cover) continue;
            this.dot(l+(i+.5)*dx,y+26*f*f,1.4*(1-f),2.5*(1-f),dark?ice:'#80afd6');
          }
        }
      }
    }
  }
  window.AgentBotPetWeather=Weather;
})();
