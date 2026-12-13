// Page props for the pet. Only animate copies of button artwork, never the actual controls.
(() => {
  const {min,max,abs,sin,cos,PI}=Math;
  const catalog=window.AgentBotPetBehavior;
  const phase=(t,a=0,b=1)=>min(1,max(0,(t-a)/(b-a)));
  const smooth=t=>t*t*(3-2*t);
  const mix=(a,b,t)=>a+(b-a)*t;
  const arc=t=>4*t*(1-t);
  const dark='#10284d',aqua='#47ede4',gold='#ffb634',blue='#2388ff',white='#e5fffc';
  // The same geometry rule works for any visible icon, including ones added
  // after the page loaded. Reapply it at the live position during playback.
  function approaches(r,locate) {
    const x=r.left+r.width/2,y=r.top+r.height/2;
    return [-1,1].filter(dir=>{
      const p=locate(x,y,dir,r);
      return p && p.x>=p.size*.52 && p.x<=window.innerWidth-p.size*.52 &&
        p.y>=p.size*.52 && p.y<=window.innerHeight-p.size*.52;
    });
  }
  function toy(id,label,hat,locate,compose,weight=2.25) {
    catalog.interaction(id,{label,hat,family:'icon',weight,source:stage=>stage.artwork,
      accept:({rect})=>approaches(rect,locate).length>0,
      plan:({tool,rect},stage)=>{
        const dir=stage.pet.behavior.pick(approaches(rect,locate));
        const contact={el:tool,read(){
          const r=tool.getBoundingClientRect();
          if (!tool.isConnected || !r.width || !r.height || !approaches(r,locate).includes(dir)) return null;
          const x=r.left+r.width/2,y=r.top+r.height/2;
          const hit=document.elementFromPoint?.(x,y);
          if (hit && !tool.contains(hit) && !hit.contains(tool) && !hit.closest('.workspace-pet,.pet-menu')) return null;
          return locate(x,y,dir,r);
        }};
        return {tool,contact,dir};
      },
      compose:s=>{s.move(s.plan.contact);compose(s);}});
  }
  const {drop,liquid}=window.AgentBotPetEffects;
  function surf(scene,{a,b,p,u,dir}) {
    const k=smooth(phase(u,0,.14))*(1-smooth(phase(u,.86,1)));
    const t=phase(u,.1,.9),x=mix(a.x,b.x,smooth(t)),y=mix(a.y,b.y,t);
    const water=y+a.size*.455;
    scene.effects.wake(x,water,min(abs(b.x-a.x)*.55,x*2-6,(scene.w-x)*2-6),p.clock,k,dir);
    const lift=k*(7+sin(t*6*PI)*3)+arc(phase(t,.42,.7))*23;
    const pos={x,y:y-lift,size:a.size};
    p.act='carry';p.lookX=dir;p.lean=dir*k*(.22+.12*sin(t*6*PI));p.air=k;
    const c=scene.ctx;c.save();c.translate(x,water-lift);c.scale(dir*k,k);c.rotate(-.12+sin(t*5*PI)*.17);
    scene.path([[-33,0],[12,0],[21,-1,34,-6],[31,10,-23,7],[-33,0]],dark,2,gold);
    scene.path([[-18,2],[15,2]],white,1.5);c.restore();
    return pos;
  }
  function fishing(scene,{a,p,u}) {
    const o=scene.object,c=scene.ctx,dir=o.x<a.x?-1:1;
    const reel=smooth(phase(u,.17,.55))*(1-smooth(phase(u,.66,.94)));
    const hand={x:a.x+dir*17,y:a.y+11};
    const tip={x:hand.x+dir*(27+13*reel),y:hand.y-15-reel*28};
    const x=mix(o.x,tip.x+dir*8,reel)+sin(u*PI*10)*reel*6,y=mix(o.y,tip.y+21,reel);
    p.lookX=dir;p.lookY=1-1.5*reel;p.act='push';p.hands=dir;p.lean=-dir*reel*.18;
    scene.path([[hand.x,hand.y],[tip.x-dir*10,tip.y-3,tip.x,tip.y]],dark,5);
    scene.path([[hand.x,hand.y],[tip.x-dir*10,tip.y-3,tip.x,tip.y]],gold,2);
    const line=phase(u,0,.17)*(1-phase(u,.94,1));
    scene.path([[tip.x,tip.y],[mix(tip.x,x,line),mix(tip.y,y-6,line)]],'#52bddb',1.5);
    if (u>=.17 && u<.94) scene.borrow(x,y,PI*2*reel,1+.55*reel);
    else if (scene.copy) scene.giveBack();
    const rim=a.y+a.size*.455,impact=phase(u,.37,.55),splash=phase(u,.65,.91);
    const deck=arc(phase(u,0,1))**.3;
    scene.box(a.x-24*deck,rim,48*deck,5,2,gold,dark,1.5);
    for (const offset of [-16,16]) scene.path([[a.x+offset*deck,rim+5],[a.x+offset*deck,o.y+5]],dark,3*deck);
    scene.effects.wake(o.x,o.y+5,min(140,2*o.x-4,2*(scene.w-o.x)-4),p.clock,arc(impact)+arc(splash),dir);
    if (reel>.8) {
      c.save();c.globalAlpha=(reel-.8)*5;
      scene.sparkle(x+16,y-11,5,gold);scene.sparkle(x-13,y+12,3,aqua);c.restore();
    }
    return a;
  }
  function trampoline(scene,{a,p,u,step}) {
    const o=scene.object,compress=arc(phase(u,0,.23))+.75*arc(phase(u,.82,1));
    const jump=arc(phase(u,.16,.85)),height=min(a.y-42,step.height);
    p.air=jump;p.squash=-compress*.22;p.stride=jump*.95;p.step=sin(u*PI*2);
    p.lookY=sin((u-.5)*PI)*.9;p.act='joy';p.lean=jump*sin(u*PI*2)*.29;
    scene.borrow(o.x,o.y+compress*3,0);
    scene.copy.style.transform+=' scale('+(1+compress*.6)+','+(1-compress*.35)+')';
    scene.box(o.x-19-compress*4,o.y-o.h/2+compress*5,38+compress*8,3,1.5,aqua,dark,1);
    scene.burst(o.x,o.y-o.h/2,phase(u,.14,.64));
    return {...a,y:a.y-height*jump+compress*5};
  }
  function yoYo(scene,{a,p,u,step}) {
    const o=scene.object,d=-scene.plan.dir;
    const k=smooth(phase(u,0,.2))*(1-smooth(phase(u,.8,1)));
    const hand={x:a.x+d*22,y:a.y+1},swing=PI*2*step.turns*phase(u,.2,.8);
    const x=mix(o.x,hand.x+d*(17+cos(swing)*18),k);
    const y=mix(o.y,hand.y-12-sin(swing)*min(32,scene.h-hand.y-8),k);
    p.finger=d;p.lookX=d;p.lookY=(y-a.y)/50;p.tilt+=cos(swing)*.08;
    scene.path([[hand.x,hand.y],[(hand.x+x)/2,y+arc(k)*14,x,y]],'#4bc7ce',1.4);
    scene.dot(x,y,13*k,13*k,'#34cab326',aqua,1);
    scene.borrow(x,y,swing*2,1+k*.35);
    return a;
  }
  function melt(scene,{a,p,u,step}) {
    const o=scene.object,dir=-scene.plan.dir;
    const dissolve=smooth(phase(u,.03,.29))*(1-smooth(phase(u,.73,.98)));
    const cycle=phase(u,.2,.82),spread=arc(cycle);
    const x=mix(o.x,a.x+dir*28,spread),y=o.y-(46+11*sin(cycle*PI*4))*spread;
    p.act='push';p.hands=dir;p.lookX=dir;p.lookY=-spread;p.tilt+=sin(PI*cycle*4)*.12;
    scene.borrow(o.x,o.y,PI*2*dissolve,1+dissolve*.35);
    scene.copy.style.opacity=String(1-dissolve);
    scene.effects.paint(o.x-98,o.y-130,196,167,c=>{
      const glass=c.createLinearGradient(x-9,y-13,x+7,y+14);
      glass.addColorStop(0,white);glass.addColorStop(.22,aqua);
      glass.addColorStop(.7,blue);glass.addColorStop(1,'#14bbff');
      drop(c,x,y,dissolve*15,glass);
      for (let i=0;i<step.drops;i++) {
        const angle=PI*2*(i/step.drops+cycle);
        const r=spread*(22+12*sin(cycle*PI*6+i));
        const dx=x+dir*cos(angle)*r,dy=y+sin(angle)*r;
        drop(c,dx,dy,7.5*dissolve,i%2?aqua:blue);
        drop(c,dx-2,dy-2,3*dissolve,white);
      }
      drop(c,x-5,y-5,4*dissolve,white);
    });
    return a;
  }

  // The upper toolbar has no space for a throw. Suspend the borrowed icon below
  // its socket, keeping both ends of the arc inside the current viewport.
  function swing(scene,{a,p,u,step}) {
    const o=scene.object,open=smooth(phase(u,0,.16))*(1-smooth(phase(u,.84,1)));
    const t=phase(u,.13,.87),wave=sin(2*PI*t*step.turns)*sin(PI*t)*scene.plan.dir;
    const reach=min(88,wave>0?scene.w-a.x-27:a.x-27);
    const x=a.x+wave*reach,y=o.y+mix(118,Math.sqrt(118**2-(x-o.x)**2),open);
    const seatX=mix(o.x,x,open),seatY=mix(o.y,y,open);
    const angle=-Math.asin((x-o.x)/118)*open;
    p.act='carry';p.lean=angle*.5;p.air=open;p.lookX=wave;p.lookY=-.58;
    p.stride=sin(PI*2*step.turns*t)*.75;p.step=wave;
    scene.dot(o.x,o.y,3*open,3*open,gold);
    for (const d of [-1,1]) {
      const line=[[o.x,o.y],[seatX+d*16*open*cos(angle),seatY+d*16*open*sin(angle)]];
      scene.path(line,dark,3);scene.path(line,aqua,1.3);
    }
    const c=scene.ctx;
    c.save();c.translate(seatX,seatY);c.rotate(angle);c.scale(open,open);
    scene.box(-18,-3,36,6,3,gold,dark,1.5);
    for (const d of [-1,1]) scene.dot(d*16,0,2,2,aqua);
    c.restore();
    scene.borrow(seatX-8*open*sin(angle),seatY+8*open*cos(angle),angle,1+.43*open);
    return {...a,x,y:y-20};
  }
  for (const [id,render] of Object.entries({surf,fishing,trampoline,yoYo,melt,swing}))
    catalog.register('atom',id,{render,cost:.015,borrow:id!=='surf'});
  toy('kick','图标杂技','player',(x,y,dir)=>y>48 && ({x:x+dir*24,y:y-16,size:49}),s=>{
    s.add('strike',s.range(1.51,2.28),{height:s.range(.56,.9)});
    for (let i=s.choose([1,1,2,3]);i>0;i--)
      s.add('twirl',s.range(.86,1.54),{turns:s.choose([1,2,3]),toss:i>1});
    s.add('returnIcon',s.range(.9,1.35));
  },1);
  catalog.interaction('push',{label:'大力搬运工',hat:'builder',family:'icon',source:stage=>stage.buttons,
    accept:({rect,tool},stage)=>rect.top>32 && !!stage.pushRoom(tool),
    plan:({tool},stage)=>stage.push(tool),
    compose:s=>{
      s.move(s.plan.contact);
      s.add('pull',s.range(1,1.72));
      s.add('shove',s.range(1.12,2.06));
    }});
  toy('stamp','拓印图标','explorer',(x,y,dir)=>({x:x+dir*48,y:y-14,size:48}),s=>{
    s.add('hand',2,{prop:'lens'});
  },0);
  toy('swing','图标秋千','pilot',(x,y)=>y<window.innerHeight-165 &&
    ({x:min(window.innerWidth-34,max(34,x)),y:y+98,size:46}),s=>{
    const turns=s.choose([2,3]);
    s.add('swing',turns*1.38+1.2,{turns});
  });
  toy('fishing','图标垂钓','explorer',(x,y,dir)=>y>139 && x>18 && x<window.innerWidth-18 &&
    ({x:x+dir*72,y:y-65,size:46}),s=>{
    s.add('fishing',s.range(3.4,4.1),{filters:liquid(s)});
  });
  toy('trampoline','按钮蹦床','player',(x,y,dir,r)=>r.top>106 && ({x,y:r.top-22,size:48}),s=>{
    for(let i=s.choose([2,3,4]);i>0;i--) s.add('trampoline',s.range(.8,1.09),{height:s.range(44,104)});
  });
  toy('yoYo','图标悠悠球','player',(x,y,dir)=>y>76 && x>20 && x<window.innerWidth-20 &&
    ({x:x+dir*52,y:y-15,size:46}),s=>{
    s.add('yoYo',s.range(3.1,4.3),{turns:s.choose([2,3,4])});
  });
  toy('melt','水滴魔术','wizard',(x,y,dir)=>y>115 && x>25 && x<window.innerWidth-25 &&
    ({x:x+dir*52,y:y-15,size:46}),s=>{
    s.add('melt',s.range(3.3,4.6),{drops:s.choose([4,5,6]),filters:liquid(s,['lagoon','ember','aurora'])});
  });
  catalog.register('goal','surf',{label:'输入框冲浪',hat:'diver',weight:()=>3,
    when:stage=>stage.holes.length>=2 && !stage.pet.session.composing,
    site:stage=>{
      const [a,b]=[stage.holes[0],stage.holes.at(-1)];
      return stage.pet.behavior.random()<.5?{steps:[a],landing:b}:{steps:[b],landing:a};
    },
    compose:s=>{
      s.move(s.plan.steps[0]);
      const filters=liquid(s);
      for(let i=s.choose([1,3]);i>0;i--) s.add('surf',s.range(1.75,2.9),{to:i%2?s.plan.landing:s.plan.steps[0],filters});
    }});
})();
