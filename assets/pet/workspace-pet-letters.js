// Borrow glyphs with a CSS highlight. Keep the original text nodes, selection and layout intact.
(() => {
  const {min,max,abs,sin,cos,PI}=Math;
  const catalog=window.AgentBotPetBehavior;
  const name='workspace-pet-letters';
  const cache=new WeakMap();
  const segmenter=typeof Intl.Segmenter==='function'?new Intl.Segmenter(undefined,{granularity:'grapheme'}):null;
  const ink='#10284d',gold='#ffbd43',mint='#44f1db',violet='#ae8bff',white='#fffff8';
  const mix=(a,b,u)=>a+(b-a)*u;
  const phase=(u,a=0,b=1)=>min(1,max(0,(u-a)/(b-a)));
  const smooth=t=>t*t*(3-2*t);
  const arc=t=>4*t*(1-t);
  const box=(node,start,end)=>{
    const range=document.createRange();
    range.setStart(node,start);range.setEnd(node,end);
    return range;
  };
  function wordAt(node,parts) {
    const el=node.parentElement,start=parts[0].index,last=parts.at(-1),end=last.index+last.segment.length;
    const text=node.data.slice(start,end);
    const span=box(node,start,end);
    const read=()=>{
      if (!el.isConnected || node.parentElement!==el || window.AgentBotPetStage.busy(el) || node.data.slice(start,end)!==text ||
        span.startContainer!==node || span.startOffset!==start || span.endOffset!==end) return null;
      const r=span.getBoundingClientRect();
      if (r.width<5 || r.height<8 || r.height>36 || r.left<4 || r.right>window.innerWidth-4 ||
        r.top<32 || r.bottom>window.innerHeight-30) return null;
      const y=r.top+r.height/2;
      for (const x of [r.left+1,r.right-1]) {
        const hit=document.elementFromPoint(x,y);
        if (!el.contains(hit) && !hit?.closest('.workspace-pet,.pet-menu')) return null;
      }
      return r;
    };
    function borrow() {
      const rect=read();
      if (!rect || window.getSelection()?.isCollapsed===false) return null;
      const style=window.getComputedStyle(el);
      const font=style.fontWeight+' '+style.fontSize+' '+style.fontFamily;
      const glyphs=parts.map(({segment,index})=>{
        const r=box(node,index,index+segment.length).getBoundingClientRect();
        return {char:segment,x:r.left-rect.left+r.width/2,w:r.width};
      });
      const registry=window.CSS.highlights,mask=new window.Highlight(span);
      registry.set(name,mask);
      return {glyphs,font,color:style.color,px:parseFloat(style.fontSize),
        update(){
          const r=read();
          if (!r || abs(r.width-rect.width)>.5 || abs(r.height-rect.height)>.5 ||
            registry.get(name)!==mask || window.getSelection()?.isCollapsed===false) return false;
          this.x=r.left;this.y=r.top+r.height/2;this.rect=r;
          return true;
        },
        release(){if (registry.get(name)===mask) registry.delete(name);},
      };
    }
    return {el,node,read,borrow,parts};
  }
  function runs(node,turn) {
    const found=[];
    const windows=max(1,Math.ceil(node.data.length/256));
    const offset=min((turn%windows)*256,max(0,node.data.length-256));
    let chunk=[],last='';
    for (const {segment,index} of segmenter.segment(node.data.slice(offset,offset+256))) {
      const kind=/^\p{Letter}\p{Mark}*$/u.test(segment)?'words':/^[0-9]$/.test(segment)?'digits':'';
      if (kind!==last) {chunk=[];last=kind;}
      if (!kind) continue;
      chunk.push({segment,index:index+offset});
      if (chunk.length===(kind==='words'?2:1)) found.push({kind,chunk});
    }
    return found;
  }
  // Spread range reads across the current viewport. A sparse panel can
  // contribute multiple fragments from a single paragraph.
  function candidates(stage) {
    if (cache.has(stage)) return cache.get(stage);
    const result={words:[],digits:[]};
    cache.set(stage,result);
    if (!segmenter || !window.Highlight || !window.CSS?.highlights || !document.elementFromPoint) return result;
    const turn=stage.sample ?? stage.pet.behavior.targets.get('text')?.turn ?? 0;
    for (const [region,nodes] of stage.scene.text) {
      let budget=16;
      const perRow=nodes.length<=6?3:1;
      for (let i=0;i<min(nodes.length,40) && budget>0;i++) {
        const node=nodes[(i+turn*5)%nodes.length],el=node.parentElement;
        if (!el || window.AgentBotPetStage.busy(el)) continue;
        const chunks=runs(node,turn),seen=new Set();
        for (let j=0;j<min(4,chunks.length*perRow) && budget>0;j++) {
          const {kind,chunk}=chunks[(turn+i+j)%chunks.length];
          const len=min(chunk.length,kind==='digits'?6:3+(turn+i+j)%4);
          const shift=Math.floor(j/chunks.length)*Math.ceil(chunk.length/perRow);
          const start=(turn*7+i+shift)%(chunk.length-len+1);
          const parts=chunk.slice(start,start+len),key=parts.map(part=>part.segment).join('').toLowerCase();
          if (seen.has(key)) continue;
          const word=wordAt(node,parts),rect=word.read();
          budget--;
          if (!rect || rect.height>parseFloat(window.getComputedStyle(el).fontSize)*1.65) continue;
          seen.add(key);
          const owner=el.closest('.line,p,button,li,summary,tr') || el;
          result[kind].push({...word,rect,key,owner,region,kind:'text'});
          if (seen.size>=perRow) break;
        }
      }
    }
    return result;
  }
  window.AgentBotPetStage.words = candidates;
  function glyph(scene,g,x,y,scale=1,turn=0,color=scene.letters.color) {
    const c=scene.ctx;c.save();c.translate(x,y);c.rotate(turn);c.scale(scale,scale);
    c.font=scene.letters.font;c.textBaseline='middle';c.textAlign='center';
    c.fillStyle=color;c.fillText(g.char,0,.5);c.restore();
  }
  const anchor=(word,locate)=>({el:word.el,read(){
    const r=word.read();
    if (!r) return null;
    const pt=locate(r);
    return pt.x>pt.size*.4 && pt.x<window.innerWidth-pt.size*.4 && pt.y>pt.size*.45 && pt.y<window.innerHeight-pt.size*.44?pt:null;
  }});
  const align=(word,i)=>{
    const {index,segment}=word.parts[i];
    const range=box(word.node,index,index+segment.length);
    return anchor(word,r=>{
      const g=range.getBoundingClientRect();
      return {x:g.left+g.width*.5,y:r.bottom+53,size:44};
    });
  };
  function drawFloor(scene,lo,hi,y) {
    scene.box(lo,y,hi-lo,6,3,ink,mint,1.3);
    for (let x=lo+8;x<hi-4;x+=10) scene.path([[x,y+2],[x-2,y+4]],'#42cccf',1.4);
  }
  // One jump per chosen glyph, with the helmet meeting the lower edge at the impact frame.
  function bump(scene,{a,b,u,p,step}) {
    const {x,y,glyphs,rect}=scene.letters;
    const take=phase(u,.16,.42),fall=phase(u,.42,.8),hit=phase(u,.42,.96);
    const top=rect.bottom+a.size*.435;
    const pos={x:mix(a.x,b.x,smooth(phase(u,.8,1))),y:mix(a.y,top,1-(1-take)**2-fall**2),size:a.size};
    p.air=1-(1-take)**2-fall**2;
    p.squash=-.18*arc(phase(u,0,.16))-.14*arc(phase(u,.8,.94));
    p.tilt=0;p.lookY=-1;p.act='carry';p.step=sin(u*2*PI);
    drawFloor(scene,rect.left-16,rect.right+16,a.y+a.size*.455);
    for (const [i,g] of glyphs.entries()) {
      const d=abs(step.index-i),wave=phase(u,.42+d*.045,.89+d*.02);
      const k=d<3?arc(wave):0;
      const h=d===0?min(39,rect.top-16):d===1?8:3;
      const gx=x+g.x,gy=y-h*k;
      if (!d && k) scene.glow(gx,gy,21,gold,k*.55);
      glyph(scene,g,gx,gy,1+(d ? .08:.48)*k,k*sin(i*8)*.19,!d && k>.1?step.tint:undefined);
    }
    if (hit>0 && hit<1) {
      scene.burst(a.x,rect.bottom,hit);
      const h=min(67,rect.top-9);
      scene.sparkle(a.x+sin(hit*PI)*10,rect.top-h*arc(hit),arc(hit)*9,gold);
    }
    return pos;
  }
  function scatter(scene,{a,b,p,u,step}) {
    const {glyphs,x,y}=scene.letters,dir=step.dir;
    const run=phase(u,.1,.65);
    const pos={x:mix(a.x,b.x,run),y:a.y,size:a.size};
    p.step=sin(10*PI*run);p.stride=p.step;p.lean=dir*arc(run)*.34;p.lookX=dir;
    p.squash=-.13*arc(phase(u,0,.1));pos.y-=abs(p.step)*3;
    for (const [i,g] of glyphs.entries()) {
      const cx=x+g.x,impact=.1+.55*(cx-a.x-dir*17)/(b.x-a.x);
      const t=phase(u,impact,impact+.41),fly=arc(t);
      const rank=i-(glyphs.length-1)/2;
      const dx=min(scene.w-cx-14,max(14-cx,dir*12+rank*max(7,25-g.w)));
      const h=min(y-20,step.height*(.95-.08*abs(rank)));
      glyph(scene,g,cx+dx*fly,y-h*fly,1+fly*.38,fly*(rank*.18+dir*.28));
      if (t>0 && t<.3) scene.sparkle(cx,y,7*arc(t/.3),gold);
    }
    return pos;
  }
  const minerals=[
    {face:'#f49c47',light:'#ffe599',edge:'#995237'},
    {face:'#5fe3ee',light:'#d6faff',edge:'#187997'},
    {face:'#c4a5ff',light:'#fceaff',edge:'#6b499e'},
  ];
  function cube(scene,cx,cy,side,g,u,crack,ore) {
    const c=scene.ctx;
    c.save();c.globalAlpha=u;c.translate(cx,cy);c.scale(side/20,side/20);
    scene.box(-10,-8,20,18,1,ore.edge,ink,1.2);
    scene.path([[-10,-8],[-6,-12],[13,-12],[10,-8],[-10,-8]],ink,1,ore.light);
    scene.path([[10,-8],[13,-12],[13,6],[10,10]],ink,1,ore.edge);
    scene.box(-9,-7,18,15,1,ore.face);
    scene.path([[-8,2],[-8,-6],[1,-6]],ore.light,2);
    if (crack) scene.path([[-1,-8],[3,-3],[-4,2],[0,8]],'#632d32',1.5);
    c.restore();
    glyph(scene,g,cx,cy,mix(1,side*.68/scene.letters.px,u),0,u>.5?ink:undefined);
  }
  function hammer(scene,x,y,dir,t) {
    const c=scene.ctx;
    c.save();c.translate(x,y);c.scale(dir,1);
    c.rotate(-.6-arc(phase(t,0,.42))*.62+2.02*smooth(phase(t,.37,.57))*(1-smooth(phase(t,.57,.98))));
    scene.box(-3,-26,6,31,1,'#f99c46',ink,1.7);
    scene.box(-9,-30,19,12,2,'#43dfda',ink,1.6);
    for (const d of [-1,1]) scene.box(d*10-3,-32,6,16,1,'#80fcff',ink,1.6);
    scene.path([[-6,-28],[6,-28]],white,1.6);
    c.scale(.32,.32);scene.glove(0,0,1,false);
    c.restore();
  }
  function blocks(scene,{a,b,p,u,step}) {
    const {glyphs,x,y,rect}=scene.letters;
    const {dir,side,ore}=step,smash=step.id==='hammer',restore=step.id==='rebuild';
    const pos={x:mix(a.x,b.x,smooth(phase(u,.74,1))),y:a.y,size:a.size};
    p.lookX=dir;p.lookY=.63;p.hands=dir;p.act='push';
    p.lean=smash?dir*.18*sin(2*PI*(u-.36)):0;
    const start=x+rect.width*.5-(glyphs.length-1)*side*.5;
    for (const [i,g] of glyphs.entries()) {
      const order=dir===1?i:glyphs.length-i-1;
      const target=start+i*side;
      if (smash && order<step.index) continue;
      if (smash && order===step.index && u>=.57) {
        const t=phase(u,.57,1);
        for (let j=0;j<10;j++) {
          const dx=sin(j*13+step.spin)*t*38,dy=41*t*t-(25+(j%5)*9)*t,r=(1-t)*5;
          scene.box(target+dx,y+dy,r,r,.5,[ore.face,ore.edge,ore.light][j%3]);
        }
        if (t<1) scene.sparkle(target,y-19*t,arc(t)*8,gold);
        continue;
      }
      const k=smash?1:smooth(phase(u,.025*order,.78+.025*order));
      const f=restore?1-k:k;
      const cx=mix(x+g.x,target,f),cy=y-arc(k)*(restore?18:6);
      if (restore) scene.ctx.globalAlpha=phase(k,0,.2);
      cube(scene,cx,cy,side,g,f,smash && order===step.index && u>.44,ore);
      scene.ctx.globalAlpha=1;
    }
    if (smash) hammer(scene,pos.x+dir*17,pos.y+9,dir,u);
    if (restore && u<.65) scene.burst(rect.left+rect.width*.5,y,u/.65);
    return pos;
  }
  function spell(scene,{a,p,u,step}) {
    const {glyphs,x,y,rect,font,px}=scene.letters,dir=step.dir,c=scene.ctx;
    const amount=smooth(phase(u,0,.18))*(1-smooth(phase(u,.84,1)));
    const tip={x:a.x+dir*(21+13*amount),y:a.y-12+sin(u*6*PI)*5};
    p.act='push';p.hands=dir;p.lookX=dir;p.lean=.12*dir*amount;
    scene.path([[a.x+dir*15,a.y+12],[tip.x,tip.y]],ink,5);
    scene.path([[a.x+dir*15,a.y+12],[tip.x,tip.y]],'#bf8cff',2.5);
    scene.glow(tip.x,tip.y,22,violet,.7);scene.sparkle(tip.x,tip.y,8,gold);
    const h=max(px+3,rect.height);
    scene.effects.paint(x-46,y-40,rect.width+92,80,layer=>{
      layer.fillStyle='#56ccff';
      for (let j=0;j<7;j++) {
        const angle=(u*1.6+j/7)*PI*2;
        layer.beginPath();
        layer.arc(x+rect.width*.5+cos(angle)*(rect.width*.5+9),y+sin(angle)*h*.66,5*amount,0,2*PI);
        layer.fill();
      }
    });
    c.save();c.globalAlpha=amount;
    scene.box(x-5,y-h*.5-2,rect.width+10,h+4,5,'#211938',violet,1.4);
    c.restore();
    for (const [i,g] of glyphs.entries()) {
      const t=phase(u,.15+i*.024,.66+i*.036),v=1-(1-t)**2;
      const reel=(step.cycles+i)*10*v,offset=reel%1,gx=x+g.x;
      if (t>0 && t<1) {
        const spark=phase(t,.65,1);
        scene.sparkle(gx,y-h*.65,arc(spark)*5,mint);
        c.save();c.beginPath();c.rect(gx-g.w/2-.25,y-h*.5,g.w+.5,h);c.clip();
        c.font=font;c.textBaseline='middle';c.textAlign='center';c.fillStyle=white;
        for (let j=0;j<=1;j++) c.fillText(String((Number(g.char)+Math.floor(reel)+j)%10),gx,y+(j-offset)*h,g.w);
        c.restore();
      } else glyph(scene,g,gx,y,1,0,amount>.5?mint:undefined);
    }
    if (amount>0) {
      for (let j=0;j<9;j++) {
        const t=(u*2+j/9)%1;
        const gx=mix(tip.x,x+rect.width*t,t),gy=mix(tip.y,y,t)-sin(t*PI)*21;
        scene.sparkle(gx,gy,arc(t)*amount*3,j%2?mint:gold);
      }
    }
    return a;
  }

  const letters=(id,render)=>catalog.register('atom',id,{letters:true,cost:.012,render});
  letters('bump',bump);letters('scatter',scatter);letters('reels',spell);
  for (const id of ['voxelize','hammer','rebuild']) letters(id,blocks);
  function game(id,label,hat,accept,compose,source=stage=>candidates(stage).words) {
    catalog.interaction(id,{label,hat,compose,family:'text',weight:2.6,source,
      accept:word=>accept(word.rect,word.parts.length),plan:word=>({word})});
  }
  game('bump','跳起来顶字','player',r=>r.bottom<window.innerHeight-86 && r.top>55 && r.left>24 && r.right<window.innerWidth-24,s=>{
    const word=s.plan.word,n=word.parts.length;
    const count=min(n,s.choose([2,3,4])),start=Math.floor(s.brain.random()*(n-count+1));
    const jumps=Array.from({length:count},(_,i)=>({index:i+start,spot:align(word,i+start)}));
    if (s.brain.random()<.5) jumps.reverse();
    s.move(jumps[0].spot);
    for (const [i,{index,spot}] of jumps.entries()) {
      s.add('bump',s.range(.79,1.02),{index,to:jumps[i+1]?.spot || spot,tint:s.choose([mint,gold,violet])});
    }
  });
  game('ram','撞飞文字','builder',r=>r.left>64 && r.right<window.innerWidth-64 && r.top>66,s=>{
    const word=s.plan.word,dir=s.choose([-1,1]);
    const edge=d=>anchor(word,r=>({x:d===1?r.right+35:r.left-35,y:r.bottom-17,size:42}));
    s.move(edge(-dir));
    s.add('scatter',s.range(1.8,2.42),{to:edge(dir),dir,height:s.range(51,86)});
  });
  game('mine','方块敲敲乐','builder',(r,n)=>{
    const half=n*11,cx=r.left+r.width/2;
    return cx>half+65 && cx<window.innerWidth-half-65 && r.top>52;
  },s=>{
    const word=s.plan.word,dir=s.choose([-1,1]),side=s.choose([20,22]),count=word.parts.length;
    const spots=Array.from({length:count},(_,i)=>anchor(word,r=>({
      x:r.left+r.width*.5+dir*((i-(count-1)*.5)*side-39),y:r.top+r.height*.5-16,size:46,
    })));
    s.move(spots[0]);
    const block={dir,side,ore:s.choose(minerals)};
    s.add('voxelize',.56,block);
    for (let i=0;i<count;i++) s.add('hammer',s.range(.6,.84),{...block,to:spots[i+1] || spots[i],index:i,spin:s.range(0,2*PI)});
    s.add('rebuild',.96,block);
  });
  game('trace','拓印数字','explorer',r=>r.top>44 && max(r.left,window.innerWidth-r.right)>92,s=>{
    const word=s.plan.word;
    const spot=anchor(word,r=>({x:r.left>window.innerWidth-r.right?r.left-48:r.right+48,y:r.top+r.height/2,size:48}));
    s.move(spot);
    s.add('hand',2,{prop:'lens'});
  },stage=>candidates(stage).digits);
  game('magic','数字魔法','wizard',r=>r.top>44 && max(r.left,window.innerWidth-r.right)>92,s=>{
    const word=s.plan.word,r=word.rect,dir=r.left>window.innerWidth-r.right?1:-1;
    s.move(anchor(word,r=>({x:dir===1?r.left-58:r.right+58,y:r.top+r.height*.5,size:49})));
    s.add('reels',s.range(2.7,3.9),{dir,cycles:s.choose([1,2,3]),filters:['merge','aurora']});
  },stage=>candidates(stage).digits);
})();
