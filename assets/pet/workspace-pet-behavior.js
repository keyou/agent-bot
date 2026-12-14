// Registry entries describe capabilities. A program contains references to page surfaces,
// never captured screen coordinates (except the puppet's initial position).
(() => {
  const {abs,min,max,hypot}=Math;
  const clamp=(x,a=0,b=1)=>max(a,min(b,x));
  const tables=new Map();
  function register(group,key,definition) {
    if (!tables.has(group)) tables.set(group,new Map());
    const table=tables.get(group);
    if (table.has(key)) throw new Error('Duplicate pet '+group+' '+key);
    table.set(key,definition);
  }
  const get=(group,key)=>tables.get(group)?.get(key);
  const keys=group=>[...(tables.get(group)?.keys() || [])];
  class Behavior {
    constructor(random=Math.random) {
      this.random=random;
      this.energy=.8;this.hunger=.28;this.history=[];
      this.targets=new Map();
      this.lastUsed=new WeakMap();
    }
    pick(items) {return items[Math.floor(this.random()*items.length)];}
    range(a,b) {return a+(b-a)*this.random();}
    options(group,ctx) {
      return keys(group).filter(id=>!get(group,id).when || get(group,id).when(ctx));
    }
    // Different games can borrow the same object. Remember both the physical row
    // and its visible motif (e.g. all the identical TS badges in a directory).
    novelty({kind,owner,key}) {
      const {turn=0,recent=[]}=this.targets.get(kind) || {};
      const age=turn-(this.lastUsed.get(owner)?.[kind] ?? -Infinity);
      const match=recent.findIndex(item=>item.key===key);
      return (min(age,5)*2+(match<0?5:min(match,5)))/15;
    }
    // A game tied to one specific prop (like fishing for the + button) can
    // otherwise defeat the cooldown even if another game just used that prop.
    interest(choices) {
      const best=max(0,...choices.map(choice=>this.novelty(choice)));
      return .05+.95*best**3;
    }
    target(choices) {
      const recent=this.targets.get(choices[0].kind)?.recent || [];
      let best=-1,options=[];
      for (const choice of choices) {
        const score=this.novelty(choice);
        if (score>best) {best=score;options=[];}
        if (score===best) options.push(choice);
      }
      const regions=new Map();
      for (const item of options) {
        if (!regions.has(item.region)) regions.set(item.region,[]);
        regions.get(item.region).push(item);
      }
      if (regions.size>1) regions.delete(recent[0]?.region);
      const group=this.pick([...regions.values()]);
      const fresh=group.filter(choice=>!recent.some(item=>item.key===choice.key));
      return this.pick(fresh.length?fresh:group);
    }
    remember({kind,owner,region,key}) {
      const {turn=0,recent=[]}=this.targets.get(kind) || {};
      this.lastUsed.set(owner,{...this.lastUsed.get(owner),[kind]:turn+1});
      this.targets.set(kind,{turn:turn+1,recent:[{region,key},...recent.slice(0,15)]});
    }
    select(stage,attention) {
      if (attention?.isConnected) {
        const r=attention.getBoundingClientRect();
        stage.focus={x:r.left+r.width/2,y:r.top+r.height/2};
      }
      const available=keys('goal').filter(id=>{
        const goal=get('goal',id);
        return (stage.pet.prefs.mode==='super' || goal.gentle) && (!goal.when || goal.when(stage));
      });
      const cooldown=this.history.slice(0,min(5,Math.floor(available.length/2)));
      const pool=available.filter(id=>!cooldown.includes(id));
      if (stage.focus && !pool.some(id=>get('goal',id).nearby?.(stage))) {
        if (stage.pet.app.filesPanel?.navigation?.contains(attention) && pool.includes('preview')) return 'preview';
        if (pool.includes('hook')) return 'hook';
      }
      const lastFamily=get('goal',this.history[0])?.family;
      const weights=pool.map(id=>{
        const goal=get('goal',id);
        const bias=goal.weight?.(this,stage) ?? 1;
        return bias*(lastFamily && goal.family===lastFamily ? .23:1)*(this.role?.likes.includes(id)?1.4:1);
      });
      let r=this.random()*weights.reduce((a,b)=>a+b,0);
      return pool.find((_,i)=>(r-=weights[i])<=0) || pool[0];
    }
    build(name,stage,from,target) {
      if (!this.role || this.roleTurns>=3) {
        const preferred=stage.pet.life?.state?.role;
        const roles=keys('role').filter(id=>id!==this.role?.id);
        if(roles.includes(preferred))roles.push(preferred,preferred);
        const id=this.pick(roles);
        this.role={id,...get('role',id)};this.roleTurns=0;
      }
      const environment=get('environment',name);
      const goal=environment || (stage.call && get('skill',name)) || get('goal',name);
      const plan=stage.plan(goal.site,target);
      const script=new Script(this,stage,plan,from);
      const hat=goal.hat || this.pick(this.role.hats);
      const body=name==='snow' || stage.pet.life?.state?.sky==='snow' ? 'padded' : this.pick(this.role.bodies);
      script.suit={hat,body};
      // Pick incidental actions separately from the goal. Each rule starts and ends
      // on a surface, so it cannot interrupt a flight or leave an icon in hand.
      const side=(phase,chance)=>{
        if (this.random()>=chance) return;
        const id=this.pick(this.options('extra',{phase,script,name}));
        if (id) get('extra',id).compose(script);
      };
      if (!environment && !stage.intent) side('before',.28);
      goal.compose(script);
      if (stage.intent==='digits' || stage.intent==='icons') {
        const at=script.here.read();
        if (!at) return null;
        // Leave room for a tent or umbrella above the next resting spot.
        const distance=p=>hypot(p.x-at.x,p.y-at.y);
        const [free]=stage.pet.perches().filter(p=>p.y>p.size*1.25).sort((a,b)=>distance(a)-distance(b));
        if (!free) return null;
        const wish=stage.pet.life?.state?.goal?.name;
        if (wish) script.steps.at(-1).text='给「'+wish+'」找点材料。';
        plan.landing={kind:'shelf',read:()=>free};
        script.move(plan.landing);
        script.add('pose',2.6,{act:'box',text:name==='stamp'?'收好这枚图标印章。':'又拓下了一组数字。'});
      }
      if (!script.done) script.move(plan.landing);
      if(stage.call && !get('skill',name))script.add('pose',1.8,{act:'look'});
      if (script.cancelled) return null;
      if (environment || stage.intent) return script;
      side('after',.46);
      const close=this.pick(goal.after || ['wave','salute','look','joy','look']);
      const speak=this.random()<.36 && !stage.pet.quiet && stage.pet.prefs.mode!=='natural';
      const lines=this.role.voice[script.tone || goal.tone || 'play'];
      const text=speak?this.pick(lines.filter(line=>line!==this.lastLine)):null;
      if (text) this.lastLine=text;
      script.add('pose',text?2.1:this.range(.72,1.5),{act:close,text});
      return script;
    }
    finish(name,script) {
      this.history=[name,...this.history].slice(0,5);this.roleTurns++;
      const cost=script.steps.reduce((sum,step)=>sum+(get('atom',step.id).cost ?? .008)*step.duration,0);
      this.energy=clamp(this.energy-cost+(script.rest || 0));
      this.hunger=clamp(this.hunger+cost*.75+.04-(script.meal || 0));
    }
  }
  class Script {
    constructor(brain,stage,plan,from) {
      this.brain=brain;this.stage=stage;this.plan=plan;
      const perch=stage.pet.perch,point=perch?.read();
      this.here=point && hypot(point.x-from.x,point.y-from.y)<2?perch:{read:()=>from};
      this.steps=[];this.duration=0;this.state='free';
    }
    get done() {return this.here===this.plan.landing;}
    choose(list) {return this.brain.pick(list);}
    range(lo,hi) {return this.brain.range(lo,hi);}
    add(id,duration,options={}) {
      const def=get('atom',id);
      if (!def || !Number.isFinite(duration) || !(duration>0)) throw new Error('Invalid pet action '+id);
      if (this.state!==(def.requires || 'free')) throw new Error('Cannot '+id+' from '+this.state);
      const step={from:this.here,to:this.here,...options,id,start:this.duration,duration};
      if (def.check && !def.check(step)) throw new Error('Missing support for '+id);
      this.state=def.leaves || 'free';
      this.steps.push(step);this.here=step.to;
      this.duration+=duration;
    }
    move(to,forced) {
      if (this.here===to) return;
      if (!forced && this.stage.intent && this.stage.pet.life?.terrain?.follow(this,to)) return;
      const a=this.here.read(),b=to.read();
      if (!a || !b) {this.cancelled=true;return;}
      const dx=b.x-a.x,dy=b.y-a.y,distance=hypot(dx,dy),unit=min(a.size,b.size);
      const line=abs(dy)<4 && this.here.el && this.here.el===to.el && this.here.index===to.index;
      const ctx={dx,dy,distance,unit,line,from:a,to:b,target:to};
      let method=forced || this.choose(this.brain.options('motion',ctx));
      if (this.stage.intent && method==='air') method='rope';
      get('motion',method).compose(this,to,ctx);
    }
    fly(to,{distance},gear,landing) {
      const endpoint=to.read();
      const options=this.brain.options('air',{gear,endpoint});
      const drive=gear || this.choose(options);
      const descent=landing || this.choose(this.brain.options('descent',{drive,endpoint}));
      const lift=this.range(.14,.29),bend=this.range(-.22,.22);
      // A change of equipment happens at altitude, with both props out during handover.
      const origin=this.here;
      const waypoint=f=>({kind:'air',read:()=>{
        const a=origin.read(),b=to.read();
        if (!a || !b) return null;
        const w=window.innerWidth,h=window.innerHeight,size=clamp(min(w,h)*.129,46,74);
        const x=a.x+(b.x-a.x)*f+bend*w;
        const clearance=drive==='balloon'?1.85:descent==='chute'?1.59:.96;
        return {x:clamp(x,size*1.24,w-size*1.24),y:clamp(min(a.y,b.y,h*lift),size*clearance,h*.45),size};
      }});
      const high=waypoint(.19),low=waypoint(.83);
      const duration=clamp(distance/420,1,2.65);
      this.add('lift',this.range(1.07,1.71),{to:high,drive});
      this.add('cruise',duration,{to:low,drive,bend});
      this.add('descend',descent==='chute'?this.range(2.4,3.8):this.range(1.27,2),{to,drive,descent,bend});
      this.settle();
    }
    settle() {
      const style=this.choose(this.brain.options('impact',this.here));
      this.add('land',get('impact',style).duration,{style});
    }
  }
  const atom=(id,cost,options)=>register('atom',id,{cost,render:(scene,frame)=>scene[id](frame),...options});
  for (const id of ['pose','land','chew','dress','hand','dive','scan','debug','cast']) atom(id,.006);
  for (const id of ['walk','run','skate','hop','spring','grapple','climb']) atom(id,.021);
  const powered=step=>Boolean(get('air',step.drive));
  atom('lift',.03,{leaves:'air',check:powered});
  atom('cruise',.021,{requires:'air',leaves:'air',check:powered});
  atom('descend',.016,{requires:'air',check:step=>powered(step) && get('descent',step.descent)});
  atom('pull',.02,{leaves:'button',borrow:true});
  atom('shove',.02,{requires:'button',borrow:true});
  atom('strike',.02,{leaves:'icon',borrow:true});
  atom('twirl',.01,{requires:'icon',leaves:'icon',borrow:true});
  atom('returnIcon',.01,{requires:'icon',borrow:true});
  for (const id of ['walk','run','skate']) register('motion',id,{
    when:({line,distance})=>Boolean(line && (id!=='skate' || distance>120)),
    compose:(s,to,{distance})=>s.add(id,clamp(distance/({walk:85,run:190,skate:285})[id],.52,3.7),{to}),
  });
  for (const id of ['hop','spring']) register('motion',id,{
    when:({dx,dy,unit})=>abs(dx)<unit*3.35 && abs(dy)<unit*1.96,
    compose:(s,to,{distance})=>s.add(id,clamp(.32+distance/225,.46,.96),{to}),
  });
  register('motion','air',{
    when:({line,dx,dy,unit})=>!line && (abs(dx)>=unit*3.35 || abs(dy)>=unit*1.96),
    compose:(s,to,ctx)=>s.fly(to,ctx),
  });
  register('motion','rope',{
    when:({from,to,target})=>!!window.AgentBotPetStage.hookPlan(from,target,to),
    compose:(s,to,ctx)=>{
      const plan=window.AgentBotPetStage.hookPlan(ctx.from,to,ctx.to);
      if (!plan) {
        s.add('ferry',clamp(ctx.distance/205,.8,4.5),{to});
        return;
      }
      s.add('grapple',plan.duration,{to});
      s.settle();
    },
  });
  for (const id of ['jet','plane','balloon','rotor']) {
    register('air',id,{render:(scene,...args)=>scene[id](...args)});
    register('descent',id,{when:({drive,endpoint})=>drive===id ||
      (endpoint.y>window.innerHeight*.52 && (id==='rotor' || id==='plane'))});
    register('motion',id,{when:()=>false,compose:(s,to,ctx)=>s.fly(to,ctx,id)});
  }
  register('air','chute',{when:()=>false,render:(scene,...args)=>scene.chute(...args)});
  register('descent','chute',{when:({endpoint})=>endpoint.y>window.innerHeight*.43});
  register('motion','chute',{when:()=>false,compose:(s,to,ctx)=>s.fly(to,ctx,s.choose(['rotor','jet','balloon']),'chute')});
  register('impact','crouch',{duration:.31,height:0});
  register('impact','hop',{duration:.57,height:9});
  register('impact','bounce',{duration:.69,height:6,rebound:true});
  register('extra','stretch',{when:({phase})=>phase==='before',compose:s=>{
    s.add('pose',s.range(.4,.85),{act:s.choose(['salute','wave','look'])});
  }});
  register('extra','stroll',{when:({script:s})=>s.stage.along(s.here).length>0,compose:s=>{
    const next=s.choose(s.stage.along(s.here));
    const finished=s.done;
    s.move(next);
    if (finished) s.plan.landing=next;
  }});
  register('extra','souvenir',{when:({phase,name})=>phase==='after' && !['rest','snack','pocket'].includes(name),
    compose:s=>s.add('hand',s.range(1.65,3.2),{prop:s.choose(keys('prop'))})});
  register('extra','nibble',{when:({phase,script:s})=>phase==='after' && !s.meal && !s.rest && s.brain.hunger>.48,
    compose:s=>{
      s.add('chew',.94,{food:s.choose(keys('food')),index:0,bites:1});
      s.meal=.28;s.tone='eat';
    }});
  // Keep stationary stops on the actual perch reached by the previous leg.
  for (const [id,acts] of Object.entries({
    pack:['box','salute'], inspect:['lens','look','lens'], sketch:['sketch','joy']
  })) register('skill',id,{
    hat:'explorer',
    compose:s=>{
      s.plan.landing=s.here;
      if(!s.here.kind)s.here.kind='shelf';
      for(const act of acts)s.add('pose',act==='sketch'?4:act==='joy'||act==='salute'?1.3:2.4,{act});
    }
  });
  for(const id of ['grass','flowers','plant','build','magic']) register('skill',id,{
    hat:'explorer',
    when:stage=>!!stage.pet.life.habitat.site(id),
    site:stage=>stage.pet.life.habitat.site(id),
    compose:s=>{
      if (s.plan.landing.kind!=='plot') {s.cancelled=true;return;}
      s.move(s.plan.landing);
      s.add('pose',1.6,{act:'box'});
      s.add('pose',4,{act:id==='build'?'push':id==='magic'?'salute':'watering'});
      s.add('pose',1.5,{act:'joy'});
    }
  });
  register('skill','summit',{
    hat:'climber',
    when:stage=>!!stage.pet.life?.habitat.climb(),
    site:stage=>stage.pet.life.habitat.climb(),
    compose:s=>{
      const [foot,...path]=s.plan.steps;
      s.move(foot);
      s.add('pose',1.3,{act:'look'});
      for(const [i,to] of path.entries()){
        s.add('climb',s.range(1.1,1.7),{to});
        if(i===3)s.add('pose',1.3,{act:'look'});
      }
      s.add('pose',2.2,{act:'joy'});
    }
  });
  register('skill','scout',{
    hat:'explorer',
    compose:s=>{
      s.add('pose',1.1,{act:'look'});
      s.move(s.plan.landing);
      s.add('pose',2.6,{act:'lens'});
    }
  });
  register('skill','return',{
    hat:'explorer',
    compose:s=>{
      const pet=s.stage.pet;
      s.plan.landing={kind:'shelf',read:()=>pet.base()};
      s.move(s.plan.landing);
      s.add('pose',2.2,{act:'box'});
      s.add('pose',1.4,{act:'wave'});
    }
  });
  const goal=(id,label,compose,extra={})=>register('goal',id,{label,compose,...extra});
  // Each rule gets a live inventory and describes the space it needs. Share
  // the feasible pairs between menu, scoring and planning for this pass only.
  function interaction(id,{label,hat,family,source,accept,plan,compose,weight=1}) {
    const matches=new WeakMap();
    const options=stage=>{
      if (!matches.has(stage)) {
        const all=source(stage).filter(target=>accept(target,stage));
        const near=stage.focus?all.filter(({rect:r})=>hypot(r.left+r.width/2-stage.focus.x,r.top+r.height/2-stage.focus.y)<220):[];
        matches.set(stage,{choices:near.length?near:all,nearby:!!near.length});
      }
      return matches.get(stage);
    };
    goal(id,label,compose,{hat,family,when:stage=>options(stage).choices.length>0,
      nearby:stage=>options(stage).nearby,
      weight:(brain,stage)=>weight*brain.interest(options(stage).choices)*(options(stage).nearby?5:1),
      site:stage=>{
        const target=stage.pet.behavior.target(options(stage).choices);
        return {target,...plan(target,stage)};
      }});
  }
  for (const [kind,label,hat] of [['preview','代码跳格子','climber'],['files','文件巡游','explorer']]) {
    goal(kind,label,s=>{
      const steps=s.plan.steps;
      const inspect=s.choose(steps);
      for (const step of steps) {
        s.move(step);
        if (step===inspect) s.add('hand',s.range(.86,1.45),{prop:'lens'});
        else if (s.brain.random()<.45) s.add('pose',s.range(.15,.35),{act:'look'});
      }
    },{gentle:true,hat,when:stage=>stage[kind].length>0,site:stage=>stage.fileTrip(kind),
      weight:(_,stage)=>stage.pet.perch?.kind===kind ? .6 : stage.pet.prefs.mode==='super'?6:2});
  }
  goal('stairs','文字登山',s=>{
    for (const step of s.plan.steps) {
      s.move(step);
      if (s.brain.random()<.58) s.add('pose',s.range(.16,.45),{act:'look'});
    }
  },{hat:'climber',when:stage=>stage.runs.length>0,site:stage=>stage.staircase()});
  goal('rail','沿栏攀爬',s=>{
    const [foot,top]=s.plan.steps;
    s.move(foot);
    s.add('climb',s.range(2.4,4.2),{to:top});
  },{gentle:true,hat:'climber',when:stage=>stage.rails.length>0,site:stage=>stage.rail()});
  goal('hide','捉迷藏',s=>{
    const [entry,exit]=s.plan.steps;
    s.move(entry);
    s.add('dive',s.range(1.45,2.4),{to:exit});
  },{gentle:true,when:stage=>stage.ports.length>=2,site:stage=>{
    const portal=ref=>({el:ref.el,read(){
      const pt=ref.read();
      return pt && {x:pt.x,y:pt.y-10,size:27};
    }});
    const entry=stage.pet.behavior.pick(stage.ports);
    const exit=stage.pet.behavior.pick(stage.ports.filter(ref=>ref!==entry));
    return {steps:[portal(entry),portal(exit)]};
  }});
  goal('run','沿边兜风',s=>{
    const [entry]=s.plan.steps;
    s.move(entry);
    s.move(s.plan.landing,s.choose(['walk','run','skate']));
  },{gentle:true,when:stage=>stage.holes.length>=2,site:stage=>{
    const a=stage.holes[0],b=stage.holes.at(-1);
    return stage.pet.behavior.random()<.5?{steps:[a],landing:b}:{steps:[b],landing:a};
  }});
  goal('tunnel','输入框潜水',s=>{
    const [entry,...holes]=s.plan.steps;
    s.move(entry);
    s.add('dress',.46,{hat:'diver'});
    const filters=window.AgentBotPetEffects.liquid(s);
    for (const to of holes) {
      s.add('dive',s.range(1.28,2.08),{to,hat:'diver',filters});
      if (s.brain.random()<.4) s.add('pose',.46,{act:'wave',hat:'diver'});
    }
  },{when:stage=>stage.holes.length>1,site:stage=>stage.passage()});
  goal('chute','云端跳伞',s=>s.move(s.plan.landing,'chute'),{site:stage=>stage.low()});
  goal('hook','飞钩攀岩',s=>{
    s.plan.landing=s.stage.hookLanding(s.here.read(),s.plan.port?.el) || s.plan.landing;
    s.move(s.plan.landing,'rope');
  },{hat:'climber'});
  goal('jet','火箭背包',s=>{
    if (s.plan.pad && s.plan.pad!==s.plan.landing) s.move(s.plan.pad);
    s.move(s.plan.landing,'jet');
  },{site:stage=>({pad:stage.shelves.find(ref=>ref.kind==='terminal')})});
  goal('plane','纸飞机快递',s=>s.move(s.plan.landing,'plane'));
  goal('balloon','气球旅行',s=>s.move(s.plan.landing,'balloon'));
  goal('bugs','像素 Bug 大作战',s=>{s.move(s.plan.landing);s.add('debug',7.5);},{site:stage=>stage.low()});
  goal('spy','特工潜入',s=>{
    s.add('dress',.63,{hat:'spy'});
    s.add('scan',s.range(2.4,3.5),{to:s.plan.steps[0] || s.plan.landing,hat:'spy'});
    s.move(s.plan.landing);
  },{hat:'spy',site:stage=>({landing:stage.choose(stage.holes.length?stage.holes:stage.shelves),
    steps:stage.holes.length?[stage.pet.behavior.pick(stage.holes)]:[]})});
  goal('stars','星座魔法师',s=>{s.move(s.plan.landing);s.add('cast',s.range(5,7));},{hat:'wizard'});
  goal('snack','点心时间',s=>{
    s.move(s.plan.landing);
    const food=s.choose(keys('food')),bites=s.choose([2,3,4]);
    for (let i=0;i<bites;i++) s.add('chew',s.range(.6,.95),{food,index:i,bites});
    s.meal=.78;
  },{gentle:true,hat:'chef',tone:'eat',weight:b=>.45+8*b.hunger**3,after:['joy','salute']});
  goal('rest','休息一下',s=>{
    s.move(s.plan.landing);
    s.add('pose',s.range(2.2,4),{act:'sleep'});s.rest=.72;
  },{gentle:true,tone:'rest',weight:b=>.38+8*(1-b.energy)**3,after:['wake']});
  goal('pocket','神奇口袋',s=>{
    s.move(s.plan.landing);
    const prop=s.choose(keys('prop'));
    s.add('hand',s.range(2.6,4.6),{prop});
  },{gentle:true});
  for (const key of ['laptop','broom','music','lens','box','fish','coffee']) register('prop',key,{pose:key});
  register('role','ranger',{hats:['climber','explorer','plain'],bodies:['field','copper'],likes:['stairs','hook','tunnel','surf','fishing'],
    voice:{play:['下一站，山顶！','这里风景真好。','再往前一点！'],eat:['补充体力！','分你一半。'],rest:['听，风声。','在这里歇会儿。']}});
  register('role','inventor',{hats:['builder','plain','pilot'],bodies:['steel','copper'],likes:['jet','push','bugs','mine','trampoline'],
    voice:{play:['咔哒，正合适。','测试成功！','落点刚刚好。'],eat:['能量 +1','脆度，满分。'],rest:['低功耗片刻。','充个电。']}});
  register('role','dreamer',{hats:['wizard','plain','leaf'],bodies:['berry','field'],likes:['balloon','plane','stars','magic','melt'],
    voice:{play:['星星落在这儿了。','云很软。','嗨，地球人！'],eat:['像一小块月亮。','甜甜的。'],rest:['去梦里转转。','枕着星光。']}});
  register('role','mischief',{hats:['player','leaf','pilot'],bodies:['berry','steel'],likes:['kick','pocket','spy','bump','ram','yoYo'],
    voice:{play:['被你发现了！','铛铛！','我没碰哦。'],eat:['就一小口。','真香！'],rest:['我只闭一只眼。','呼噜……']}});
  window.AgentBotPetBehavior=Object.assign(Behavior,{register,get,keys,interaction});
})();
