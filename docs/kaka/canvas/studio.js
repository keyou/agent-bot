// The preview owns the stage, clock and controls. Artwork lives in the three verbatim responses.
(() => {
  const $ = id => document.getElementById(id);
  const world = $('world'), c = world.getContext('2d');
  const conditions = {
    sun:   ['晴天', .23, 24, 10, '#283e4f', '#526a71', '#274051'],
    wind:  ['起风', 1,   16, 15, '#1d3748', '#447774', '#173e48'],
    rain:  ['雨天', .63, 12, 17, '#1d2a43', '#415976', '#203849'],
    snow:  ['下雪', .42, -4,  9, '#4f6483', '#91a6be', '#536884'],
    night: ['夜晚', .15,  8, 22, '#0c142c', '#233356', '#101f39']
  };
  const actions = { idle:'休息', walk:'走路', jump:'跳跃', eat:'进食', sleep:'睡觉' };
  const stages = {
    animal: [['young','幼年',0],['adult','成年',.23],['old','老年',.76],['rest','蜷睡',.91]],
    plant: [['root','扎根',0],['sprout','发芽',.09],['flower','开花',.30],['fruit','结果',.51],['wilt','枯萎',.77],['fall','掉落',.89]],
    object: [['new','全新',0],['used','运转',.30],['worn','风化',.81]]
  };
  const clamp = x => Math.max(0,Math.min(1,x));
  const items = Object.keys(stages).map((type,i) => {
    const name = Kaka.designs.get(type).name;
    const section = document.createElement('section');
    section.innerHTML = '<div class="sample"><div><canvas width="72" height="72"></canvas></div><div><canvas width="72" height="72"></canvas></div></div><div><b></b><small></small></div>';
    section.querySelector('b').textContent = name;
    $('mini').append(section);
    const surface = document.createElement('canvas');
    surface.width = surface.height = 512;
    const ctx = surface.getContext('2d');
    ctx.setTransform(2,0,0,2,0,0);
    return {
      type, name, x:204+356*i, surface, ctx, draw:Kaka.create(type,ctx),
      samples:[...section.querySelectorAll('canvas')].map(el=>el.getContext('2d')),
      label:section.querySelector('small')
    };
  });
  let sky='sun', action='idle', age=.475, playing=false, paused=false, now=0;
  let pointer, actionStart=0, lastTime, walk=0, direction=1;
  let palette = conditions.sun.slice(4).map(rgb);
  function rgb(color) { return color.match(/[a-f\d]{2}/gi).map(x=>parseInt(x,16)); }
  function controls(id,labels,select) {
    for (const [key,text] of Object.entries(labels)) {
      const el=document.createElement('button');
      el.dataset.value=key;
      el.textContent=text;
      el.onclick=()=>{ select(key); refresh(); };
      $(id).append(el);
    }
  }
  controls('weather',Object.fromEntries(Object.entries(conditions).map(([k,v])=>[k,v[0]])),v=>sky=v);
  controls('action',actions,v=>{ action=v; actionStart=now; paused=false; });
  function refresh() {
    for(const [id,value] of [['weather',sky],['action',action]]) {
      for(const b of $(id).children)b.setAttribute('aria-pressed',b.dataset.value===value);
    }
    $('pause').setAttribute('aria-label',paused?'继续':'暂停');
    $('pause').innerHTML='<svg viewBox="0 0 24 24"><path d="'+(paused?'M6 4L19 12L6 20Z':'M8 5V19M16 5V19')+'"/></svg>';
    $('life').textContent=playing?'停止演示':'播放生命周期';
    $('life').setAttribute('aria-pressed',playing);
    paint(0);
  }
  $('age').oninput=()=>{ playing=false; age=+$('age').value/1000; refresh(); };
  $('life').onclick=()=>{
    playing=!playing;
    if(playing){ age=0; action='idle'; paused=false; }
    refresh();
  };
  $('pause').onclick=()=>{paused=!paused;refresh();};
  function coords(event){
    const rect=world.getBoundingClientRect();
    return {x:(event.clientX-rect.left)*1120/rect.width, y:(event.clientY-rect.top)*450/rect.height};
  }
  world.onpointermove=e=>{ if(e.pointerType==='mouse')pointer=coords(e); };
  world.onpointerleave=()=>pointer=undefined;
  world.onclick=e=>{
    const {x}=coords(e);
    if(x<382){ action='eat';actionStart=now; }
    else if(x<738){ age=[.05,.22,.475,.67,.84,.964].find(t=>t>age+.001)??.05;playing=false; }
    else sky=sky==='wind'?'sun':'wind';
    paused=false;refresh();
  };
  function stageInfo(type){
    const timeline=stages[type];
    const i=timeline.findLastIndex(([, ,p])=>p<=age);
    const [stage,label,start]=timeline[i];
    return {stage,label,phase:clamp((age-start)/((timeline[i+1]?.[2]??1)-start))};
  }
  function paint(dt) {
    const [,wind,temperature,hour,...colors]=conditions[sky];
    const night=sky==='night', rain=sky==='rain', snow=sky==='snow';
    c.setTransform(world.width/1120,0,0,world.height/450,0,0);
    const g=c.createLinearGradient(0,0,0,450);
    for(let i=0;i<3;i++){
      const target=rgb(colors[i]);
      const color=palette[i].map((v,j)=>v+(target[j]-v)*(dt?1-Math.exp(-dt*3.4):paused?1:0));
      palette[i]=color;
      g.addColorStop([0,.7,1][i],'rgb('+color.join(',')+')');
    }
    c.fillStyle=g;c.fillRect(0,0,1120,450);
    const elapsed=now-actionStart;
    if(action==='walk'){
      walk+=dt*direction*59;
      if(Math.abs(walk)>=51){ walk=51*direction;direction*=-1; }
    }else if(pointer && Math.abs(pointer.x-(204+walk))>27){
      direction=Math.sign(pointer.x-(204+walk));
    }
    const progress=clamp(((elapsed%1.68)-.22)/.78);
    const hop=action==='jump'?4*progress*(1-progress):0;
    for (const item of items) {
      const {type,surface,ctx}=item;
      const {stage,label,phase}=stageInfo(type);
      const animal=type==='animal', plant=type==='plant';
      const mode=animal?action:plant?(stage==='flower'?'bloom':stage==='fall'?'drop':'idle'):'use';
      const feeding=animal&&mode==='eat';
      const x=item.x+(animal?walk:0),y=354-(animal?hop*65:0);
      const visitor=pointer??(feeding?{x:x+direction*76,y:y-87}:undefined);
      const dx=visitor?visitor.x-x:0,dy=visitor?visitor.y-(y-112):0;
      const distance=visitor?Math.hypot(dx,dy):Infinity;
      const env={
        sky:night||sky==='wind'?'cloud':sky, night,rain,snow,sun:sky==='sun',wind,temperature,hour,minute:0,
        x,y,terrain:'grass',hover:!!pointer&&distance<115,kakaPresent:!!visitor,kakaDx:dx,kakaDy:dy,kakaDistance:distance,
        kakaX:visitor?.x,kakaY:visitor?.y,kakaState:feeding?'feed':!visitor?'away':distance<115?'approach':'walk'
      };
      const req={
        time:now,stage,phase,age:age*(animal?48:24),growth:clamp(age/.31),wear:age,action:mode,
        hop:animal?hop:0,feeding,food:'fruit',offer:feeding?(elapsed%2.4)/2.4:0,facing:animal?direction:1
      };
      ctx.clearRect(0,0,256,256);
      item.draw(env,req);
      const size=(animal?292:320)*(animal ? .72+.28*clamp(age/.23) : 1);
      const radius=(animal?110:plant?65:130)*(animal?1-.28*hop:1);
      c.save(); c.translate(x,355); c.scale(radius,13);
      const shadow=c.createRadialGradient(0,0,0,0,0,1);
      shadow.addColorStop(0,'#07132480');shadow.addColorStop(1,'#06142100');
      c.fillStyle=shadow;c.fillRect(-1,-1,2,2);c.restore();
      c.save();c.translate(x,y);c.scale(req.facing,1);
      c.drawImage(surface,-size/2,-size*224/256,size,size);c.restore();
      for (const sample of item.samples) {
        sample.clearRect(0,0,72,72);
        sample.save();sample.translate(36,36);sample.scale(req.facing,1);
        sample.drawImage(surface,-36,-36,72,72);sample.restore();
      }
      const caption=label+(animal?' · '+(stage==='rest'&&action==='idle'?actions.sleep:actions[action]):'');
      if(item.label.textContent!==caption)item.label.textContent=caption;
    }
    if(+$('age').value!==Math.round(age*1000))$('age').value=Math.round(age*1000);
    const stamp=Math.round(age*100)+'%';
    if($('status').textContent!==stamp)$('status').textContent=stamp;
  }
  const manual=new URLSearchParams(location.search).has('manual');
  function frame(stamp) {
    const dt=Math.min(.1,(stamp-(lastTime??stamp))/1000);
    if(!paused && !document.hidden && (lastTime===undefined||dt>=1/35)){
      now+=dt;
      if(playing) {
        age=clamp(age+dt/24);
        if(age>=1){ playing=false;refresh(); }
      }
      paint(dt);
      lastTime=stamp;
    } else if(paused||document.hidden)lastTime=stamp;
    requestAnimationFrame(frame);
  }
  if(manual)window.previewFrame=(seconds,weather,move,progress)=>{
    if(action!==move)actionStart=seconds;
    const dt=Math.max(0,Math.min(.1,seconds-now));
    now=seconds;age=progress;sky=weather;action=move;
    paint(dt);
  };
  refresh();
  if(!manual)requestAnimationFrame(frame);
})();
