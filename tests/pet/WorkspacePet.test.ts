import fs from "node:fs";
import { runInNewContext } from "node:vm";
import { parseHTML } from "linkedom";
import { expect, test, vi } from "vitest";
import { survey } from "../../src/pet/City.js";
import { scene } from "../../src/pet/Scene.js";
import { fieldSteps } from "../../src/pet/ActivityPlan.js";

const script = ["workspace-pet-rig", "workspace-pet-stage", "workspace-pet-behavior", "workspace-pet-wardrobe", "workspace-pet-shows",
  "workspace-pet-effects", "workspace-pet-letters", "workspace-pet-games", "workspace-pet-world",
  "workspace-pet-weather", "workspace-pet-garden", "workspace-pet-winter", "physics", "windowsill", "decorations", "routine", "blueprint", "program", "piece", "shelf", "landscape", "city", "habitat", "terrain", "workshop", "panel", "life", "workspace-pet"]
  .map(name => fs.readFileSync(new URL(`../../assets/pet/${name}.js`, import.meta.url), "utf8")).join("\n");

type Position = {x:number;y:number;size:number};
type Season = {
  kind:string;start:number;duration:number;
  point?:{root:number;base:number};ref:{el?:Element};
  surfaces:{el:Element|null;y:number;bins:number[]}[];depth:number;
  flurry?:unknown[]|null;
};
type Step = {id:string;start:number;duration:number;drive?:string;descent?:string;style?:string;food?:string;
  from:{read():Position};to:{read():Position}};
function fixture(reduce = false, companion = false) {
  const { document } = parseHTML('<html><body><main><small class="workspace-status"></small><section></section><figure></figure></main></body></html>');
  const rect = { x:100, y:100, left:100, top:100, right:250, bottom:250, width:150, height:150 };
  const app = document.querySelector("main")!;
  Object.assign(app,{createIcon: () => document.createElement("svg")});
  const chat = app.querySelector("section")!;
  const home = app.querySelector("figure")!;
  home.getBoundingClientRect = chat.getBoundingClientRect = () => ({ ...rect, toJSON: () => rect });
  const session = { app, chat, task:{id:"here"}, choose:vi.fn(),
    fetch:companion?vi.fn(async()=>({})):undefined };
  const store = new Map<string, unknown>();
  const paint = vi.fn();
  const window = Object.assign(new EventTarget(), {
    CanvasRenderingContext2D: true, innerWidth: 800, innerHeight: 600,
    matchMedia: () => Object.assign(new EventTarget(), { matches:reduce }),
    requestAnimationFrame: vi.fn(() => 1), cancelAnimationFrame: vi.fn(),
    getSelection: () => null, getComputedStyle:()=>({color:"#777"}),
  });
  const create = document.createElement.bind(document);
  const noop = () => {};
  const gradient = () => ({ addColorStop:noop });
  Object.defineProperty(document, "createElement", { value:(tag:string) => {
    const el = create(tag);
    if (tag==="canvas") {
      const ctx = new Proxy({createLinearGradient:gradient,createRadialGradient:gradient,measureText:(text:string)=>({width:text.length*12})}, {
        get: (target, prop) => Reflect.get(target,prop) ?? noop,
      });
      Object.defineProperty(el,"getContext",{ value:() => ctx });
    }
    return el;
  } });
  const pet = runInNewContext(script + `
    window.AgentBotPetRig.prototype.draw = paint;
    new window.AgentBotWorkspacePet(session,(k,f)=>store.get(k) ?? f,(k,v)=>store.set(k,v))
  `, { window, document, session, store, paint, setTimeout, clearTimeout, setInterval, clearInterval, performance, AbortController, Date,
    ResizeObserver: class { observe() {} disconnect() {} },
  }) as {
    life:{receive(data:unknown):void;locationChanged():void;next:number;habitat:{backgroundEnabled:boolean;key():void;climb():{steps:{read():Position}[]}|undefined}};
    prefs:{mode:string};syncEffects(prefs:object):void;explore():void;play(name:string,duration:number):void;
    tick(t:number):void; dispose():void; setHome(el:Element|null,sending?:boolean):void;
    activity(data:{type:string;id:string;title:string}):void; settings():void; closeMenu():void;
    route?:{sending:boolean}; action?:{name:string};
    perch?:{kind:string;el?:Element;read():{x:number;y:number;size:number}};
    clock:number; nextPlay:number; typingUntil?:number; position:{x:number;y:number;size:number};
    world:{active:boolean;sky?:Season;visibleSky?:string;plant?:Season;visit?:Season;next:number;
      due():boolean;choose(date:Date):string;clear():void;dirty:boolean;quiet:boolean};
    behavior:{random:()=>number;hunger:number;energy:number;history:string[];select(stage:unknown):string};
    show?:{name:string;start:number;duration:number;port:{x:number;y:number};step:Step;
      sample(pose:{clock:number}):Position|null;
      plan:{steps:{read():Position}[];target?:{key:string;owner:Element;region:string};tool?:Element};
      script:{steps:Step[];suit:{hat:string;body:string}}};
    startShow(name:string):void; restart(status:{phase:string;remainingSeconds:number}):void;
  };
  let seed=12345;
  pet.behavior.random=()=>((seed=(1664525*seed+1013904223)>>>0)/4294967296);
  function click(label:string) {
    [...document.querySelectorAll<HTMLButtonElement>(".pet-menu button")].find(b=>b.textContent===label)!.click();
  }
  const { AgentBotPetBehavior:catalog,AgentBotPetStage:stage } = window as unknown as {
    AgentBotPetBehavior:{keys(group:string):string[];register(group:string,key:string,entry:unknown):void};
    AgentBotPetStage:{
      new(pet:unknown):{preview:{el:Element}[];files:{el:Element}[];shelves:{el?:Element;read():Position|null}[];choose():{kind:string};along(ref:unknown):{read():Position}[]};
      supportsHook(ref:unknown,point:Position):boolean;
      registerSurface(kind:string,selector:string):void
    };
  };
  return { pet, home, document, session, paint, click, store, catalog, stage, window };
}

test("实时场景跟随布局，按文件区分台阶，编辑中不再选用输入框作为新道具",()=>{
  const {pet,session,document}=fixture(false,true);
  try {
    const files=document.createElement("workspace-files");
    files.innerHTML='<div class="file-tab is-active" data-key="secret.ts"></div><div class="content-body"><div id="L19"><span class="line-text">PRIVATE</span></div></div>';
    session.app.append(files);
    const line=files.querySelector<HTMLElement>(".line-text")!;
    const input=document.createElement("div");
    input.className="session-composer";
    session.app.append(input);
    const draft={value:""};
    Object.assign(session,{composer:input,input:draft});
    let top=125;
    const rect=(y:number)=>({x:30,y,left:30,top:y,width:180,height:18,right:210,bottom:y+18,toJSON:()=>({})});
    line.getBoundingClientRect=()=>rect(top);
    for(const node of [files,files.querySelector(".content-body")!,files.querySelector("#L19")!])
      node.getBoundingClientRect=()=>rect(top);
    input.getBoundingClientRect=()=>rect(485);
    const gardener=document.createElement("button");
    gardener.className="workspace-pet";
    Object.assign(document,{
      elementFromPoint:(_x:number,y:number)=>y>450?input:y>=top?line:gardener,
      elementsFromPoint:()=>[gardener,files],
    });
    const terrain=(pet.life as unknown as {terrain:{
      measure(force:boolean):boolean; encode():unknown;
      find(id:number):{read():unknown;row:{ref(x:number):{read():Position}}};
    }}).terrain;
    const scan=()=>{
      terrain.measure(true);
      const view=scene.parse(terrain.encode());
      expect(JSON.stringify(view)).not.toMatch(/secret|PRIVATE|draft/);
      return view;
    };
    const first=scan(), row=first.objects.find(o=>o[1]==="preview"&&o[2]==="edge")!;
    const marker=first.anchors!.find(([id])=>id===row[0])![1];
    const landing=terrain.find(row[0]).row.ref(70);
    const foot=()=>landing.read().y+landing.read().size*.455;
    expect(foot()).toBeCloseTo(top+3);
    expect(row[5]).toBe(Math.round(1000*foot()/600));
    expect(first.shelves).toEqual([]);
    const target=terrain.find(first.objects.find(o=>o[2]==="input")![0]);
    expect(target.read()).toBeTruthy();
    draft.value="draft";
    expect(target.read()).toBeNull();
    top+=70;
    expect(foot()).toBeCloseTo(top+3);
    const moved=scan();
    expect(moved.objects.some(o=>o[2]==="input")).toBe(false);
    expect(moved.objects.find(o=>o[0]===row[0])![5]).toBeGreaterThan(row[5]);
    expect(moved.anchors!.some(([,a])=>a===marker)).toBe(true);
    files.querySelector<HTMLElement>(".file-tab")!.dataset.key="different.ts";
    expect(scan().anchors!.some(([,a])=>a===marker)).toBe(false);
    expect(scan().shelves).toEqual([]);
    files.querySelector<HTMLElement>(".file-tab")!.dataset.key="secret.ts";
    scan();
    expect(scan().shelves).toEqual([]);
    top=-100;
    expect(terrain.find(row[0]).read()).toBeNull();
  }finally{pet.dispose()}
});

test("天气强度即时缩放粒子，关闭再打开可恢复当前的真实天气，只向桌宠服务保存强度",()=>{
  const {pet,document,session,store}=fixture(false,true);
  try {
    pet.world.next=Infinity;
    pet.life.receive({life:{action:"shelter",sky:"rain",weather:{snow:0},food:60,energy:65,until:1234,label:"听雨"}});
    pet.tick(10);
    pet.settings();
    const slider=document.querySelector<HTMLInputElement>(".pet-strength input")!;
    const weather=document.querySelector<HTMLButtonElement>(".pet-sky-button")!;
    const drops=()=>(pet.world.sky as Season & {drops:unknown[]}).drops.length;
    const initial=drops();
    const change=(n:number)=>{
      slider.value=String(n);
      slider.dispatchEvent(new document.defaultView!.Event("input"));
      slider.dispatchEvent(new document.defaultView!.Event("change"));
      pet.clock+=2;
      pet.tick(pet.clock*1000);
    };
    expect(slider.value).toBe("40");
    expect(initial).toBeGreaterThan(0);
    change(25);
    expect(drops()).toBeLessThan(initial);
    expect(session.fetch).toHaveBeenCalledWith("/pet",expect.objectContaining({
      body:expect.objectContaining({op:"save",prefs:{weatherStrength:25}}),
    }));
    weather.click();
    pet.tick(240);
    expect(weather.getAttribute("aria-pressed")).toBe("false");
    expect(slider.value).toBe("0");
    expect(pet.world.sky).toBeFalsy();
    expect(store.has("agentbot-workspace-pet")).toBe(false);
    weather.click();
    pet.tick(360);
    expect(slider.value).toBe("25");
    expect(pet.world.sky?.kind).toBe("rain");
    expect(pet.life.habitat.backgroundEnabled).toBe(true);
    change(0);
    expect(weather.getAttribute("aria-pressed")).toBe("false");
    expect(document.querySelector(".pet-world:not(.pet-habitat)")).toBeNull();
    expect(slider.getAttribute("aria-valuetext")).toBe("关闭");
    change(150);
    expect(weather.getAttribute("aria-pressed")).toBe("true");
    expect(pet.world.sky?.kind).toBe("rain");
    expect(drops()).toBeGreaterThan(initial);
  }finally{pet.dispose()}
});

test("天气按钮悬浮、键盘或长按可调强度，移入滑块保持展开，轻点仍可开关",()=>{
  vi.useFakeTimers();
  const {pet,document,session}=fixture(false,true);
  try {
    pet.life.receive({life:{action:"home",sky:"rain",food:60,energy:65,until:1234,label:"听雨"}});
    const weather=document.querySelector<HTMLButtonElement>(".pet-sky-button")!;
    const card=()=>document.querySelector<HTMLElement>(".pet-weather-menu");
    const event=(name:string,extra={})=>Object.assign(new document.defaultView!.Event(name,{bubbles:true}),extra);
    weather.dispatchEvent(event("pointerenter",{pointerType:"mouse"}));
    vi.advanceTimersByTime(300);
    expect(card()?.querySelector("header")?.textContent).toContain("下雨");
    weather.dispatchEvent(event("pointerleave"));
    card()!.dispatchEvent(event("pointerenter"));
    vi.advanceTimersByTime(300);
    const slider=card()!.querySelector<HTMLInputElement>("input")!;
    slider.dispatchEvent(event("keydown",{key:"ArrowRight"}));
    slider.value="125";
    slider.dispatchEvent(event("input"));
    slider.dispatchEvent(event("change"));
    expect(pet.typingUntil).toBeUndefined();
    expect(session.fetch).toHaveBeenCalledWith("/pet",expect.objectContaining({
      body:expect.objectContaining({op:"save",prefs:{weatherStrength:125}}),
    }));
    expect(card()?.querySelector(".pet-strength-value")?.textContent).toBe("125%");
    card()!.dispatchEvent(event("pointerleave"));
    vi.advanceTimersByTime(300);
    expect(card()).toBeNull();
    weather.dispatchEvent(event("pointerdown",{pointerType:"touch"}));
    vi.advanceTimersByTime(500);
    weather.dispatchEvent(event("pointerup",{pointerType:"touch"}));
    weather.dispatchEvent(event("click",{detail:1}));
    expect(weather.getAttribute("aria-expanded")).toBe("true");
    expect(weather.getAttribute("aria-pressed")).toBe("true");
    pet.closeMenu();
    weather.dispatchEvent(event("keydown",{key:"ArrowDown"}));
    expect(card()?.querySelector<HTMLInputElement>("input")?.value).toBe("125");
    weather.click();
    expect(card()?.querySelector<HTMLInputElement>("input")?.value).toBe("0");
    expect(pet.life.habitat.backgroundEnabled).toBe(true);
  } finally {pet.dispose();vi.useRealTimers()}
});

test("顶栏背景按钮与显示设置同步，切换天气不改变背景",()=>{
  vi.useFakeTimers();
  const {pet,document,session,click}=fixture(false,true);
  try {
    pet.life.receive({life:{action:"home",sky:"rain",food:60,energy:65,until:1234,label:"听雨"}});
    const button=document.querySelector<HTMLButtonElement>(".pet-background-button")!;
    const weather=document.querySelector<HTMLButtonElement>(".pet-sky-button")!;
    const event=(name:string,extra={})=>Object.assign(new document.defaultView!.Event(name,{bubbles:true}),extra);
    const layer=()=>document.querySelector<HTMLElement>(".pet-habitat");
    expect(button.getAttribute("aria-pressed")).toBe("true");
    pet.tick(120);
    expect(Number(layer()?.style.opacity)).toBeCloseTo(0.152);
    button.dispatchEvent(event("pointerenter",{pointerType:"mouse"}));
    vi.advanceTimersByTime(260);
    const slider=document.querySelector<HTMLInputElement>(".pet-background-menu input")!;
    expect(slider.getAttribute("aria-label")).toBe("背景强度");
    expect(slider.value).toBe("20");
    expect(slider.closest("label")?.title).toContain("默认 20%");
    for (const [value,opacity] of [[150,1],[50,0.38]] as const) {
      slider.value=String(value);
      slider.dispatchEvent(event("input"));
      expect(Number(layer()?.style.opacity)).toBeCloseTo(opacity);
    }
    slider.dispatchEvent(event("change"));
    expect(session.fetch).toHaveBeenCalledWith("/pet",expect.objectContaining({
      body:expect.objectContaining({op:"save",prefs:{backgroundStrength:50}}),
    }));
    button.click();
    expect(button.getAttribute("aria-pressed")).toBe("false");
    pet.tick(300);
    expect(layer()).toBeNull();
    expect(pet.world.sky?.kind).toBe("rain");
    button.click();pet.tick(480);
    expect(slider.value).toBe("50");
    expect(layer()?.style.opacity).toBe("0.38");
    button.dispatchEvent(event("pointerleave"));
    weather.dispatchEvent(event("pointerenter",{pointerType:"mouse"}));
    vi.advanceTimersByTime(260);
    expect(document.querySelector(".pet-background-menu")).toBeNull();
    expect(document.querySelector<HTMLInputElement>(".pet-weather-menu input")?.value).toBe("40");
    weather.click();
    expect(layer()?.style.opacity).toBe("0.38");
    pet.settings();click("显示背景");
    expect(button.getAttribute("aria-pressed")).toBe("false");
    button.dispatchEvent(event("keydown",{key:"ArrowDown"}));
    expect(document.querySelector<HTMLInputElement>(".pet-background-menu input")?.value).toBe("0");
    expect(weather.getAttribute("aria-pressed")).toBe("false");
  } finally {pet.dispose();vi.useRealTimers()}
  expect(document.querySelector(".pet-background-button")).toBeNull();
});

test("跨页配置不会打断拖动，连续调整按顺序保存，失败时恢复服务端最新值",async()=>{
  const {pet,document,session}=fixture(false,true);
  const life={action:"home",sky:"rain",food:60,energy:65,until:1234,label:"听雨"};
  const prefs=(revision:number,backgroundStrength:number)=>({
    revision,backgroundStrength,previousBackgroundStrength:backgroundStrength||65,
    weatherStrength:0,previousWeatherStrength:35,
  });
  const event=(name:string)=>new document.defaultView!.Event(name,{bubbles:true});
  const writes:{resolve:(response:object)=>void;reject:(error:Error)=>void}[]=[];
  try {
    await Promise.resolve();
    pet.life.receive({life,prefs:prefs(3,0)});
    const background=document.querySelector<HTMLButtonElement>(".pet-background-button")!;
    background.dispatchEvent(Object.assign(event("keydown"),{key:"ArrowDown"}));
    const slider=document.querySelector<HTMLInputElement>(".pet-background-menu input")!;
    expect(slider.value).toBe("0");
    session.fetch!.mockImplementation((...args:unknown[])=>{
      const options=args[1] as {body:{op:string}};
      if (options.body.op!=="save") return Promise.resolve({});
      return new Promise<object>((resolve,reject)=>writes.push({resolve,reject}));
    });
    const preview=(value:number)=>{
      slider.value=String(value);
      slider.dispatchEvent(event("input"));
    };
    preview(75);
    pet.life.receive({life,prefs:prefs(4,30)});
    expect(slider.value).toBe("75");
    expect(writes).toHaveLength(0);
    slider.dispatchEvent(event("change"));
    preview(90);
    slider.dispatchEvent(event("change"));
    expect(writes).toHaveLength(1);
    writes[0]!.resolve({prefs:prefs(5,75)});
    await vi.waitFor(()=>expect(writes).toHaveLength(2));
    expect(slider.value).toBe("90");
    writes[1]!.resolve({prefs:prefs(6,90)});
    await new Promise(resolve=>setTimeout(resolve,0));
    pet.life.receive({life,prefs:prefs(4,30)});
    expect(slider.value).toBe("90");
    pet.life.receive({life,prefs:prefs(7,60)});
    expect(slider.value).toBe("60");
    background.click();
    expect(slider.value).toBe("0");
    writes[2]!.reject(new Error("offline"));
    await vi.waitFor(()=>expect(slider.value).toBe("60"));
    expect(document.querySelector(".pet-notice")?.textContent).toContain("保存失败");
    expect(document.querySelector(".pet-sky-button")?.getAttribute("aria-pressed")).toBe("false");
  } finally {pet.dispose()}
});

test("背景按当地日出日落推进，跨午夜连续，云雾雨雪改变日月可见度",()=>{
  const {pet,window}=fixture(false,true);
  try {
    const {lighting}=(window as unknown as {AgentBotLandscape:{
      lighting(state:object):{progress:number;night:boolean;warm:number;disc:number;dusk:boolean;storm:boolean};
    }}).AgentBotLandscape;
    const local=(time:string,night:boolean,sky="sun",extra={})=>lighting({
      night,sky,weather:{clock:{time},source:"cache",sunrise:"07:15",sunset:"17:35",...extra},
    });
    expect(local("07:15",false)).toMatchObject({progress:0,dusk:false,warm:1,disc:0});
    expect(local("12:25",false)).toMatchObject({progress:0.5,disc:1,warm:0});
    expect(local("17:25",false).progress).toBeGreaterThan(0.95);
    expect(local("17:35",true)).toMatchObject({night:true,dusk:true,warm:1,disc:0});
    expect(local("00:00",true).progress-local("23:59",true).progress).toBeCloseTo(1/820,5);
    expect(local("00:25",true)).toMatchObject({night:true,progress:0.5,disc:1});
    expect(local("00:25",true,"cloud").disc).toBeGreaterThan(0);
    expect(local("00:25",true,"cloud",{clouds:"overcast"}).disc).toBe(0);
    expect(local("12:25",false,"fog").disc).toBeLessThan(local("12:25",false,"cloud").disc);
    expect(local("08:57",false,"fog",{source:"simulated",fogDensity:0.2}).disc).toBeCloseTo(0.84);
    expect(local("12:25",false,"rain",{storm:true})).toMatchObject({disc:0,storm:true});
    expect(local("00:25",true,"snow").disc).toBe(0);
    expect(lighting({weather:{source:"simulated",clock:{time:"12:30"}}}).progress).toBe(0.5);
    expect(lighting({night:true,weather:{source:"live",clock:{time:"11:30"}}})).toMatchObject({night:true,disc:1});
  } finally {pet.dispose()}
});

test("生活天气会持续到预报变化，雨转雪后仍有粒子，晴天融雪",()=>{
  const {pet,document}=fixture(false,true);
  try {
    pet.world.next=Infinity;
    const sky=(sky:string,snow=0)=>pet.life.receive({life:{
      action:sky==="rain"?"shelter":"home",sky,weather:{snow},food:60,energy:65,until:1234,label:sky,
    }});
    sky("rain");
    pet.tick(10);
    expect(pet.world.sky?.kind).toBe("rain");
    pet.clock+=250;
    pet.tick(120);
    expect(pet.world.sky?.kind).toBe("rain");
    sky("snow",25);
    pet.tick(240);
    expect(pet.world.sky?.kind).toBe("snow");
    expect((pet.world.sky as Season & {drops:unknown[]}).drops.length).toBeGreaterThan(0);
    sky("sun",10);
    pet.tick(460);
    expect(pet.world.sky?.kind).toBe("thaw");
    sky("sun");
    for(let t=560;t<36560 && pet.world.sky;t+=160) pet.tick(t);
    expect(document.querySelector(".pet-world:not(.pet-habitat)")).toBeNull();
  } finally {pet.dispose()}
});

test("当地的雷雨、低温和炎热午后会改变 kaka 的场景、衣着和动作",()=>{
  const {pet}=fixture(false,true);
  try {
    const life=pet.life as typeof pet.life & {pose():string;outfit(pose:unknown):void};
    const state={sky:"rain",action:"shelter",food:60,energy:65,until:1234,label:"听雨",weather:{storm:true,feels:3,wind:23}};
    life.receive({life:state});
    const coat={act:"coffee",body:""};
    life.outfit(coat);
    expect(coat.body).toBe("padded");
    pet.tick(10);
    expect(pet.world.sky?.kind).toBe("storm");
    life.receive({life:{...state,sky:"snow",weather:{shelter:"snow"}}});
    expect(life.pose()).toBe("coffee");
    life.receive({life:{...state,sky:"sun",weather:{feels:32,shelter:"heat"}}});
    expect(life.pose()).toBe("eat");
    const cooling={act:"eat",food:""};
    life.outfit(cooling);
    expect(cooling.food).toBe("melon");
    life.receive({life:{...state,sky:"sun",action:"tea",weather:{feels:32}}});
    const snack={act:"eat",food:""};
    life.outfit(snack);
    expect(snack.food).toBe("melon");
    life.receive({life:{...state,sky:"sun",action:"music",weather:{feels:20}}});
    expect(life.pose()).toBe("music");
  } finally {pet.dispose()}
});

test("城市的山路和工地不随内容滚动，换任务后旧工地失效，返回原地可以继续", async()=>{
  const {pet,document,session}=fixture(false,true);
  const habitat=pet.life.habitat as typeof pet.life.habitat & {site(kind:string):{landing:{read():Position|null}}};
  const enter=(id:string)=>{
    session.task.id=id;
    pet.life.receive({life:{world:{here:id,home:"here"},action:"home",sky:"sun",food:63,energy:64,until:1234,label:"小屋"},
      local:{id,map:survey(id),works:[{kind:"grass"}],tree:2,next:{kind:"flowers"}}});
  };
  try {
    await Promise.resolve();
    enter("here");
    pet.tick(10);pet.tick(170);
    const summit=()=>habitat.climb()!.steps.at(-1)!.read();
    const peak=summit(), site=habitat.site("flowers").landing;
    const position=site.read();
    session.chat.getBoundingClientRect=()=>({top:110,bottom:570,left:190,right:530,width:340,height:460} as DOMRect);
    habitat.key();pet.tick(320);
    expect(summit()).toEqual(peak);
    expect(site.read()).toEqual(position);
    enter("other");pet.tick(480);
    expect(site.read()).toBeNull();
    expect(summit()).not.toEqual(peak);
    expect(document.querySelector(".workspace-pet")?.hasAttribute("data-elsewhere")).toBe(false);
    enter("here");pet.tick(650);
    expect(summit()).toEqual(peak);
    expect(habitat.site("flowers").landing.read()).toEqual(position);
  } finally {pet.dispose()}
});

test("无地图时背景原地开关，山路随栏宽重新定位，销毁时移除绘制层",()=>{
  const {pet,document,session,click}=fixture(false,true);
  const {habitat}=pet.life;
  let right=456;
  session.chat.getBoundingClientRect=()=>({top:80,bottom:540,left:100,right,width:right-100,height:460} as DOMRect);
  try {
    pet.life.receive({life:{action:"home",sky:"sun",food:63,energy:64,until:1234,label:"小屋"}});
    pet.tick(10);pet.tick(170);
    expect(document.querySelector(".pet-habitat")?.getAttribute("aria-hidden")).toBe("true");
    const route=habitat.climb()!;
    const peak=route.steps.at(-1)!;
    const before=peak.read();
    expect(before.y).toBeLessThan(route.steps[0].read().y);
    right+=67;habitat.key();pet.tick(310);
    expect(peak.read().x).toBeCloseTo(before.x+67);
    document.querySelector<HTMLButtonElement>(".workspace-pet-toggle")!.click();
    click("显示背景");
    pet.tick(420);
    expect(habitat.backgroundEnabled).toBe(false);
    expect(document.querySelector(".pet-habitat")).toBeNull();
  } finally {pet.dispose()}
  expect(document.querySelector(".workspace-pet-toggle")).toBeNull();
  expect(document.querySelector(".pet-sky-button")).toBeNull();
});

test("爪印提示只保留地图和天气，天气开关不切换背景", async () => {
  const {pet,document,click}=fixture(false,true);
  const paw=document.querySelector<HTMLButtonElement & {tooltipNote():string}>(".workspace-pet-toggle")!;
  try {
    await Promise.resolve();
    const map=survey("here");
    const life={action:"camp",food:55,energy:60,until:1234,label:"露营中",sky:"snow"};
    pet.life.receive({life:{...life,weather:{clock:{time:"08:14"},label:"小雪",degrees:0,source:"cache"}},
      local:{id:"here",map,works:[]}});
    const weather=document.querySelector<HTMLButtonElement>(".pet-sky-button")!;
    expect(weather.getAttribute("aria-description")).toContain("08:14 · 小雪 · 0°C · 缓存");
    expect(weather.getAttribute("aria-label")).toBe("天气效果");
    const sky=()=>weather.querySelector("svg")?.innerHTML;
    const snow=sky();
    expect(snow).toBeTruthy();
    expect(paw.dataset.tooltip).toContain("露营中");
    expect(paw.dataset.tooltipDetail).toBe("饱腹 55 · 精力 60 · 体力 90");
    expect(paw.tooltipNote()).toBe(map.name+" · 08:14 · 小雪 · 0°C · 缓存");
    paw.click();
    click("显示背景");
    expect(paw.tooltipNote()).toBe(map.name+" · 08:14 · 小雪 · 0°C · 缓存");
    click("显示背景");
    paw.click();
    weather.click();
    expect(pet.life.habitat.backgroundEnabled).toBe(true);
    expect(weather.getAttribute("aria-pressed")).toBe("false");
    expect(document.querySelector(".pet-background-button")?.getAttribute("aria-description")).toContain("背景 · "+map.name);
    pet.life.receive({life:{...life,sky:"rain"}});
    expect(sky()).not.toBe(snow);
    const rain=sky();
    pet.life.receive({life:{...life,sky:"rain",night:true}});
    expect(sky()).not.toBe(rain);
    expect(paw.tooltipNote()).toContain("下雨 · 模拟天气");
    expect(paw.tooltipNote()).not.toContain("小雪");
    expect(weather.getAttribute("aria-pressed")).toBe("false");
    weather.click();
    expect(pet.life.habitat.backgroundEnabled).toBe(true);
    paw.click();
    click("显示咔咔");
    expect(paw.tooltipNote()).toBe("");
    expect(weather.hidden).toBe(false);
    expect(pet.life.habitat.backgroundEnabled).toBe(true);
  } finally {pet.dispose()}
});

test("生活计划独占自动调度，空档、点击、目标缺失和请求断连不会触发随机表演",()=>{
  const {pet,document,session,paint}=fixture(false,true);
  try {
    const randomShow=vi.spyOn(pet.behavior,"select");
    const state=(action:string)=>pet.life.receive({life:{action,food:55,energy:60,until:1234,label:action}});
    pet.prefs.mode="super";
    pet.world.next=Infinity;
    pet.tick(100);
    pet.explore();
    const target=document.createElement("button");
    session.app.append(target);
    for(const action of ["home","digits","garden","camp","tend","meal","shelter"]) {
      state(action);
      target.click();
      pet.explore();
      pet.explore();
      expect(pet.show).toBeFalsy();
      pet.tick(200);
      if(action==="camp") expect(paint.mock.calls.at(-1)?.[0]).toMatchObject({act:"sleep",tent:true});
      if(action==="tend" || action==="garden") {
        expect(pet.action?.name).not.toBe("watering");
        expect(paint.mock.calls.at(-1)?.[0].act).not.toBe("watering");
      }
    }
    expect(randomShow).not.toHaveBeenCalled();
    pet.startShow("balloon");
    expect(pet.show?.name).toBe("balloon");
  } finally {pet.dispose()}
});

test("the header reports the pet routine and keeps its menu available while the pet is hidden", () => {
  const {pet,document,click}=fixture(false,true);
  const toggle=document.querySelector<HTMLButtonElement>(".workspace-pet-toggle")!;
  try {
    pet.life.receive({life:{action:"camp",food:55,energy:60,until:1234,label:"露营中"}});
    expect(toggle.dataset.tooltip).toContain("露营中");
    toggle.click();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector(".pet-header-menu header")?.textContent).toContain("饱腹 55 · 精力 60");
    const entries = [...document.querySelectorAll(".pet-header-menu button")].map(b => b.textContent);
    expect(entries).toEqual(expect.arrayContaining(["设置", "抛接道具", "随机互动"]));
    for (const retired of ["宠物视角", "小屋", "后花园", "秘密日记", "聊天", "后台任务"]) {
      expect(entries).not.toContain(retired);
    }
    expect(document.querySelector(".pet-menu")?.textContent).not.toContain("宠物视角");
    expect([...document.querySelectorAll(".pet-visibility button")].map(b=>b.textContent)).toEqual([
      "显示咔咔的作品", "显示咔咔", "显示背景", "显示天气", "显示工作台装扮", "显示通行路线",
    ]);
    expect(document.querySelector(".pet-visibility summary")?.textContent).toBe("显示设置");
    expect(document.querySelector('[data-show="decorations"]')?.getAttribute("aria-pressed")).toBe("false");
    click("显示咔咔");
    expect(toggle.dataset.state).toBe("hidden");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector('[data-show="pet"]')?.getAttribute("aria-pressed")).toBe("false");
    expect(document.querySelector<HTMLElement>(".workspace-pet")?.hidden).toBe(true);
    click("显示咔咔");
    expect(toggle.dataset.state).toBe("active");
    toggle.click();
    expect(document.querySelector(".pet-menu")).toBeNull();
  } finally { pet.dispose(); }
  expect(toggle.isConnected).toBe(false);
});

test("工序随目标切换，不在路上挥扫帚，重发状态不重复启程", () => {
  const {pet,document,session,paint,sample}=seasons(true);
  const bar=document.createElement("header");
  bar.className="workspace-header";
  session.app.append(bar);
  bar.getBoundingClientRect=()=>({left:0,right:800,width:800,height:42,top:0,bottom:42} as DOMRect);
  const task=document.createElement("button");
  task.className="session-new-task";
  session.app.append(task);
  task.getBoundingClientRect=()=>({left:150,right:250,width:100,height:32,top:120,bottom:152} as DOMRect);
  const receive=(station:string, op:string)=>pet.life.receive({ life:{
    action:"christmas", sky:"sun", food:80, energy:85, until:500000,
    plan:{station,op,unit:1,stage:3,total:12,spanMs:30000,progress:.3,label:"检查按钮"},
    christmas:{ day:18, job:{kind:"broom", activity:"打扫", id:"tool"} },
  }});
  try {
    pet.typingUntil=Date.now()+90000;
    receive("edge","inspect");
    sample(1);
    sample(4);
    sample(4.1);
    expect(pet.perch?.el).toBe(bar);
    receive("controls","sweep");
    sample(5);
    expect(pet.route).toBeTruthy();
    expect(paint.mock.calls.at(-1)?.[0].act).not.toBe("broom");
    sample(8);
    sample(8.1);
    expect(pet.perch?.el).toBe(task);
    expect(pet.position.x).toBe(200);
    expect(pet.position.y).toBeLessThan(120);
    expect(paint.mock.calls.at(-1)?.[0].act).toBe("broom");
    receive("controls","inspect");
    sample(9);
    expect(pet.route).toBeFalsy();
    expect(paint.mock.calls.at(-1)?.[0].act).toBe("lens");
  } finally { pet.dispose(); }
});

test("挂灯跟随实际线头，顶栏没有空位、输入和切换任务都不会让咔咔回家", () => {
  const {pet,document,session,composer,paint,sample}=seasons(true);
  const bar=document.createElement("header");
  bar.className="workspace-header";
  session.app.append(bar);
  let width=800;
  bar.getBoundingClientRect=()=>({left:0,right:width,width,height:42,top:0,bottom:42} as DOMRect);
  const control=document.createElement("button");
  control.getBoundingClientRect=bar.getBoundingClientRect;
  bar.append(control);
  const base={action:"christmas",sky:"cloud",food:72,energy:81,until:4000};
  const hang=(index:number,progress:number)=>pet.life.receive({prefs:{revision:1,showDecorations:true},life:{...base,christmas:{
    day:18,decorations:{done:index,total:20,parts:{lights:index/8}},
    job:{kind:"bauble",activity:"悬挂顶栏彩灯",id:"lamp",install:{area:"lights",index,progress,total:8}},
  }}});
  const check=(fraction:number)=>{
    expect(pet.perch?.kind).toBe("trim");
    const pose=paint.mock.calls.at(-1)?.[0];
    expect(pose).toMatchObject({act:"festive",bulb:true});
    const {x,y,size}=pet.position;
    const t=fraction*Math.ceil((width-12)/62)%1;
    expect(Math.abs(x+size*pose.grip.x-(6+(width-12)*fraction))).toBeLessThan(1);
    expect(Math.abs(y+size*pose.grip.y-(39+26*t*(1-t)))).toBeLessThan(.5);
  };
  try {
    Object.defineProperty(document,"activeElement",{value:composer,configurable:true});
    pet.typingUntil=Date.now()+90000;
    hang(2,.5);
    sample(10);
    expect(pet.route).toBeTruthy();
    expect(paint.mock.calls.at(-1)?.[0].act).not.toBe("festive");
    sample(13);
    sample(13.1);
    check(2.5/8);
    session.task.id="another";
    pet.life.locationChanged();
    hang(2,.75);
    sample(14);
    check(2.75/8);
    width=390;
    hang(2,.75);
    sample(15);
    check(2.75/8);
    pet.life.receive({life:{...base,christmas:{day:18,decorations:{done:3,total:20,parts:{lights:3/8}},
      job:{kind:"wreath",activity:"装点输入框",install:{area:"composer",index:0,progress:.5,total:4}}}}});
    sample(16);
    expect(pet.route).toBeTruthy();
    sample(19);
    sample(19.1);
    expect(pet.position.x).toBeCloseTo(60+19+(680-38)/8-28*.35,0);
    expect(pet.position.y).toBeGreaterThan(450);
    expect(paint.mock.calls.at(-1)?.[0]).toMatchObject({act:"festive",bulb:true});
    pet.life.receive({life:{...base,action:"home"}});
    sample(20);
    expect(pet.perch?.kind).not.toBe("trim");
  } finally { pet.dispose(); }
});

test("工作台装扮只依附固定边界，换任务复用，关闭、节后与退出时移除", () => {
  const {pet,document,session}=fixture(false,true);
  const bar=document.createElement("header");
  bar.className="workspace-header";
  session.app.append(bar);
  bar.getBoundingClientRect=()=>({left:0,right:800,width:800,height:42,top:0,bottom:42} as DOMRect);
  const base={action:"home",sky:"cloud",food:72,energy:81,until:4000};
  const decorations={done:8,total:20,parts:{lights:1,rails:0,composer:0,buttons:0,sprigs:0,star:0}};
  const life={...base,christmas:{day:18,decorations}};
  const layer=()=>document.querySelector(".pet-trimmings");
  try {
    pet.life.receive({life,prefs:{revision:0}});
    expect(layer()).toBeNull();
    pet.life.receive({life,prefs:{revision:1,showDecorations:true}});
    expect(layer()?.getAttribute("aria-hidden")).toBe("true");
    expect(layer()!.querySelectorAll("ellipse").length).toBeGreaterThan(8);
    const wire=layer()?.firstElementChild;
    session.task.id="another";
    pet.life.locationChanged();
    pet.life.receive({life});
    expect(layer()?.firstElementChild).toBe(wire);
    pet.life.receive({life,prefs:{revision:2,showDecorations:false}});
    expect(layer()).toBeNull();
    pet.life.receive({life,prefs:{revision:3,showDecorations:true}});
    expect(layer()).toBeTruthy();
    pet.life.receive({life:base});
    expect(layer()).toBeNull();
    pet.life.receive({life});
  } finally { pet.dispose(); }
  expect(layer()).toBeNull();
});

test("装修沿用圣诞奇遇的三灯短弧和错峰光晕，续装不挪灯，奇遇不重复挂灯",()=>{
  const {pet,document,session,launch}=seasons(true);
  const bar=document.createElement("header");
  bar.className="workspace-header";
  session.app.append(bar);
  bar.getBoundingClientRect=()=>({left:0,right:800,width:800,height:42,top:0,bottom:42} as DOMRect);
  const install=(lights:number,composer=0,prefs?:{revision:number;showDecorations:boolean})=>pet.life.receive({prefs,life:{
    action:"home",sky:"cloud",food:72,energy:81,until:4000,
    christmas:{day:18,decorations:{done:8*lights+4*composer,total:20,parts:{lights,composer}}},
  }});
  const lamps=()=>[...document.querySelectorAll(".pet-garland ellipse")].map(n=>
    ["cx","cy","rx","ry","fill"].map(k=>k==="fill"?n.getAttribute(k):Number(n.getAttribute(k))));
  try {
    launch("christmas");
    const dot=vi.fn();
    const sky=pet.world.sky as Season & {aurora(t:number):void};
    Object.assign(sky,{surfaces:[{l:6,r:794,y:42}],dot,glow:vi.fn()});
    sky.aurora(0);
    const original=dot.mock.calls.slice();
    expect(original).toHaveLength(3*Math.ceil(788/62));
    install(.5,0,{showDecorations:true,revision:1});
    expect(lamps()).toEqual(original.slice(0,20));
    dot.mockClear();
    sky.aurora(1);
    expect(dot.mock.calls.length).toBeGreaterThan(0);
    expect(dot.mock.calls.every(([x])=>x>400)).toBe(true);
    install(1,1);
    const rows=document.querySelectorAll(".pet-garland");
    expect(rows).toHaveLength(2);
    expect(lamps().slice(0,original.length)).toEqual(original);
    for(const row of rows) {
      const glows=row.querySelectorAll<SVGElement>(".pet-wick");
      expect(glows.length).toBe(row.querySelectorAll("ellipse").length);
      expect(new Set([...glows].map(n=>n.style.animationDelay)).size).toBeGreaterThan(2);
    }
    dot.mockClear();
    sky.aurora(2);
    expect(dot).not.toHaveBeenCalled();
    install(1,1,{showDecorations:false,revision:2});
    sky.aurora(3);
    expect(dot.mock.calls).toEqual(original);
  }finally{pet.dispose();}
});

test("活跃程度和任务提醒按顺序保存到 Profile，接收其他窗口修改",async()=>{
  const {pet,session,click,store}=fixture(false,true);
  try {
    await Promise.resolve();
    let prefs={revision:1,mode:"natural",alerts:true};
    pet.syncEffects(prefs);
    session.fetch!.mockImplementation(async(...args:unknown[])=>{
      const {body}=args[1] as {body:{op:string;prefs:object}};
      if(body.op!=="save") return {};
      prefs={...prefs,...body.prefs,revision:prefs.revision+1};
      return {prefs};
    });
    pet.settings();click("超级活跃");
    pet.settings();click("任务提醒");
    await vi.waitFor(()=>expect(prefs).toMatchObject({mode:"super",alerts:false}));
    expect(store.has("agentbot-workspace-pet")).toBe(false);
    pet.syncEffects({...prefs,revision:4,mode:"quiet",alerts:true});
    expect(pet.prefs).toMatchObject({mode:"quiet",alerts:true});
  } finally {pet.dispose()}
});

test("显示设置独立控制各层显示，跨页面同步且恢复原作品和效果强度",async()=>{
  const {pet,document,session,click}=fixture(false,true);
  try {
    await Promise.resolve();
    const bar=document.createElement("header");
    bar.className="workspace-header";
    session.app.append(bar);
    Object.defineProperties(bar,{clientWidth:{value:800},clientHeight:{value:42}});
    bar.getBoundingClientRect=()=>({left:0,right:800,width:800,height:42,top:0,bottom:42} as DOMRect);
    const life={action:"home",sky:"rain",food:72,energy:81,until:4000};
    const bloom={id:"c".repeat(24),type:"plant",kind:"bloom",progress:.6,wear:0,at:1,remaining:7200000,mount:["top",650]};
    const local={id:"here",revision:4,exhibits:[bloom]};
    let prefs={revision:1,hidePet:false,hidePieces:false,showRoutes:false,showDecorations:true,weatherStrength:85,previousWeatherStrength:85,
      backgroundStrength:60,previousBackgroundStrength:60};
    session.fetch!.mockImplementation(async(...args:unknown[])=>{
      const {body}=args[1] as {body:{op:string;prefs:object}};
      if(body.op!=="save") return {};
      prefs={...prefs,...body.prefs,revision:prefs.revision+1};
      return {prefs};
    });
    const piece=()=>document.querySelector(".pet-piece");
    const visible=()=>[...document.querySelectorAll<HTMLElement>(".pet-visibility button[aria-pressed=true]")].map(b=>b.dataset.show);
    pet.life.receive({life,local,prefs});
    pet.tick(100);
    expect(piece()).toBeTruthy();
    document.querySelector<HTMLButtonElement>(".workspace-pet-toggle")!.click();
    expect(visible()).toEqual(["pieces","pet","background","weather","decorations"]);
    click("显示咔咔");
    pet.tick(200);
    expect(piece()).toBeTruthy();
    expect(visible()).toEqual(["pieces","background","weather","decorations"]);
    click("显示咔咔的作品");
    click("显示背景");
    click("显示天气");
    click("显示工作台装扮");
    click("显示通行路线");
    await new Promise(resolve=>setTimeout(resolve,0));
    pet.life.receive({life,local,prefs});
    pet.tick(300);
    expect(prefs).toMatchObject({hidePieces:true,hidePet:true,backgroundStrength:0,weatherStrength:0,showDecorations:false,showRoutes:true});
    expect(visible()).toEqual(["routes"]);
    expect(piece()).toBeNull();
    click("显示天气");
    click("显示背景");
    click("显示咔咔的作品");
    await new Promise(resolve=>setTimeout(resolve,0));
    pet.tick(400);
    expect(prefs).toMatchObject({hidePieces:false,hidePet:true,backgroundStrength:60,weatherStrength:85});
    expect(piece()).toBeTruthy();
    pet.life.receive({life,local,prefs:{...prefs,revision:prefs.revision+1,hidePieces:true,hidePet:false,showRoutes:false}});
    expect(piece()).toBeNull();
    expect(visible()).toEqual(["pet","background","weather"]);
    expect(document.querySelector<HTMLElement>(".workspace-pet")?.hidden).toBe(false);
    session.fetch!.mockRejectedValueOnce(new Error("offline"));
    click("显示咔咔");
    await vi.waitFor(()=>expect(visible()).toEqual(["pet","background","weather"]));
    expect(document.querySelector(".pet-notice")?.textContent).toContain("保存失败");
    expect(document.querySelector<HTMLElement>(".workspace-pet")?.hidden).toBe(false);
  } finally {pet.dispose()}
});

test("defer background surveys while editing and sending, then refresh the dirty scene",()=>{
  const {pet,session}=fixture(false,true);
  const {terrain,habitat}=pet.life as unknown as {
    terrain:{measure():boolean;dirty:boolean};
    habitat:{tick():void;key():void;layout():unknown};
  };
  try {
    pet.life.receive({life:{action:"home",food:72,energy:81,sky:"sun",until:4000},prefs:{revision:1,backgroundStrength:60}});
    habitat.tick();
    const measure=vi.spyOn(terrain,"measure");
    const layout=vi.spyOn(habitat,"layout");
    habitat.key();
    pet.typingUntil=Date.now()+2600;
    pet.clock+=1;
    habitat.tick();
    pet.typingUntil=0;
    const sendMotions=new Set([() => {}]);
    Object.assign(session,{sendMotions});
    pet.clock+=1;
    habitat.tick();
    expect(measure).not.toHaveBeenCalled();
    expect(layout).not.toHaveBeenCalled();
    expect(terrain.dirty).toBe(true);
    sendMotions.clear();
    habitat.tick();
    expect(measure).toHaveBeenCalledTimes(1);
    expect(layout).toHaveBeenCalledTimes(1);
  } finally {pet.dispose()}
});

test("默认隐藏登山虚线、地块连线和行走路线，仍能规划路线，开关即时生效",()=>{
  const {pet,document}=fixture(false,true);
  const habitat=pet.life.habitat as typeof pet.life.habitat & {tick():void};
  const life={action:"home",food:72,energy:81,sky:"sun",until:4000,world:{home:"here",here:"here"}};
  const local={id:"here",map:survey("here"),works:[{kind:"grass"}],tree:2,next:{kind:"flowers"}};
  try {
    pet.life.receive({life,local,prefs:{revision:0}});
    habitat.tick();
    const ctx=document.querySelector<HTMLCanvasElement>(".pet-habitat")!.getContext("2d")!;
    const dash=vi.fn();
    ctx.setLineDash=dash;
    const read=vi.fn(()=>({x:100,y:100,size:32}));
    Object.assign(pet,{show:{plan:{legs:[{a:{read},b:{read},mode:"hop"}]}}});
    pet.clock+=2;
    habitat.tick();
    expect(dash).toHaveBeenCalledWith([1,12,5,21]); // river
    expect(dash).not.toHaveBeenCalledWith([3,5]);
    expect(dash).not.toHaveBeenCalledWith([2,6]);
    expect(read).not.toHaveBeenCalled();
    expect(habitat.climb()!.steps.length).toBeGreaterThan(0);
    pet.life.receive({life,local,prefs:{revision:1,showRoutes:true}});
    habitat.tick();
    expect(dash).toHaveBeenCalledWith([3,5]);
    expect(dash).toHaveBeenCalledWith([2,6]);
    expect(read).toHaveBeenCalledTimes(2);
    dash.mockClear();
    pet.life.receive({life,local,prefs:{revision:2,showRoutes:false}});
    habitat.tick();
    expect(dash).not.toHaveBeenCalledWith([3,5]);
    expect(dash).not.toHaveBeenCalledWith([2,6]);
    expect(document.querySelector(".pet-foreground")).toBeNull();
  } finally {
    pet.show=undefined;
    pet.dispose();
  }
});

test("通行路线使用独立前景，背景关闭时仍能显示并随行程结束消失",()=>{
  const {pet,document}=fixture(false,true);
  const habitat=pet.life.habitat as typeof pet.life.habitat & {tick():void};
  try {
    const life={action:"home",food:72,energy:81,sky:"sun",until:4000};
    pet.life.receive({life,prefs:{revision:1,backgroundStrength:0,showRoutes:true}});
    const read=vi.fn(()=>({x:100,y:100,size:32}));
    Object.assign(pet,{show:{plan:{legs:[{a:{read},b:{read},mode:"hop"}]}}});
    habitat.tick();
    expect(read).toHaveBeenCalledTimes(2);
    expect(document.querySelector(".pet-habitat")).toBeNull();
    expect(document.querySelector(".pet-foreground")).not.toBeNull();
    Object.assign(pet,{show:null});
    habitat.tick();
    expect(document.querySelector(".pet-foreground")).toBeNull();
  } finally {pet.dispose()}
});

test("the pet changes its entrance, keeps one puppet across a send and cleans up on logout", () => {
  const { pet, home, document } = fixture();
  try {
    pet.setHome(home); pet.tick(100);
    const entrance = pet.action!.name;
    pet.setHome(null,true); pet.tick(200);
    expect(pet.route?.sending).toBe(true);
    pet.setHome(home); pet.tick(300);
    expect(pet.action!.name).not.toBe(entrance);
    expect(document.querySelectorAll(".workspace-pet")).toHaveLength(1);
  } finally { pet.dispose(); }
  expect(document.querySelector(".workspace-pet")).toBeNull();
});

test("current turns react silently, other notices merge by task and open the requested task", () => {
  const { pet, document, session } = fixture();
  try {
    pet.tick(100);
    pet.activity({type:"turn_completed",id:"here",title:"Current"});
    expect(pet.action?.name).toBe("joy");
    expect(document.querySelector(".pet-bubble")).toBeNull();
    pet.activity({type:"turn_started",id:"other",title:"Other"});
    pet.activity({type:"turn_completed",id:"other",title:"Other"});
    pet.activity({type:"turn_failed",id:"third",title:"Third"});
    const rows = document.querySelectorAll<HTMLButtonElement>(".pet-notice");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain("完成啦");
    rows[1]!.click();
    expect(session.choose).toHaveBeenCalledWith("third");
    expect(document.querySelector(".pet-bubble")).toBeNull();
  } finally { pet.dispose(); }
});

test.each(["tasks","status","chat","files"])("切换任务保留公共区域的落点和动作，其余区域回小屋 · %s",async region=>{
  const {pet,session,document,home}=fixture(false,true);
  try {
    await Promise.resolve();
    const rect=(left:number,top:number,width:number,height:number)=>()=>
      ({left,top,width,height,right:left+width,bottom:top+height} as DOMRect);
    const header=document.createElement("header"),left=document.createElement("workspace-task-list");
    header.className="workspace-header";
    header.getBoundingClientRect=rect(0,0,800,42);
    header.append(document.querySelector(".workspace-status")!);
    left.getBoundingClientRect=rect(0,42,200,558);
    session.app.prepend(header,left);
    Object.assign(session,{left,composer:home});
    const house=document.querySelector<HTMLElement>(".pet-sill")!;
    house.getBoundingClientRect=rect(456,2,140,38);
    const enter=()=>pet.life.receive({life:{world:{here:session.task.id},action:"home",food:70,energy:80,until:5000}});
    enter();pet.tick(100);
    const door={x:476,y:21,size:40};
    expect(pet.position).toEqual(door);
    const point={x:region==="tasks"?90:region==="files"?730:320,y:region==="status"?20:280,size:34};
    const fixed=region==="tasks" || region==="status";
    const perch={kind:"platform",el:region==="tasks"?left:region==="status"?header:session.chat,read:()=>point};
    pet.perch=perch;
    pet.play("music",5);pet.tick(200);
    const action=pet.action;
    session.task.id="other";
    pet.life.locationChanged();
    pet.tick(300);
    expect(document.querySelector(".workspace-pet")?.hasAttribute("data-elsewhere")).toBe(false);
    expect(pet.position).toEqual(fixed?point:door);
    enter();pet.tick(400);
    expect(pet.position).toEqual(fixed?point:door);
    if(fixed) {
      expect(pet.perch).toBe(perch);
      expect(pet.action).toBe(action);
    } else {
      expect(pet.perch).toBeFalsy();
      expect(pet.action).toBeFalsy();
    }
  } finally {pet.dispose()}
});

test.each(["nap","camp","sleep","elsewhere"])("咔咔休息或不在当前页面时，任务动态在顶部居中 · %s",async mode=>{
  const {pet,session,home,document}=fixture(false,true);
  try {
    await Promise.resolve();
    Object.assign(session,{composer:home});
    const toggle=document.querySelector<HTMLElement>(".workspace-pet-toggle")!;
    toggle.getBoundingClientRect=()=>({...home.getBoundingClientRect(),left:580,right:610,width:30,top:5,bottom:35,height:30});
    pet.life.receive({life:{action:mode==="nap" || mode==="camp" ? mode : "home",
      world:{here:mode==="elsewhere" ? "other":"here",home:"here"},food:60,energy:78,until:1234}});
    pet.perch={kind:"platform",read:()=>({x:240,y:270,size:36})};
    pet.tick(100);
    if (mode==="sleep") pet.play("sleep",45);
    pet.activity({type:"turn_started",id:"other",title:"构建检查"});
    const bubble=document.querySelector<HTMLElement>(".pet-bubble")!;
    Object.defineProperties(bubble,{offsetWidth:{value:200},offsetHeight:{value:46}});
    pet.tick(200);
    expect(bubble.style.left).toBe("300px");
    expect(bubble.style.top).toBe("42px");
    expect(bubble.textContent).toContain("开始执行了");
    pet.activity({type:"turn_completed",id:"other",title:"构建检查"});
    expect(bubble.textContent).toContain("完成啦");
    expect(bubble.style.top).toBe("42px");
    if (["sleep","nap","camp"].includes(mode))
      expect(document.querySelector<HTMLElement>(".workspace-pet")!.dataset.pose).toBe("sleep");
  } finally {pet.dispose();}
});

test.each([false,true])("提醒跟随咔咔头顶，靠近页头时移到顶部中间，离家旅行 %s",away=>{
  const {pet,document}=fixture(false,true);
  try {
    pet.life.receive({life:{action:"home",away,world:{here:"here",home:away?"other":"here"},food:60,energy:78,until:1234}});
    const p={x:262,y:260,size:42};
    pet.perch={kind:"platform",read:()=>p};
    pet.tick(100);
    pet.activity({type:"turn_started",id:"other",title:"构建检查"});
    const bubble=document.querySelector<HTMLElement>(".pet-bubble")!;
    Object.defineProperties(bubble,{offsetWidth:{value:200},offsetHeight:{value:46}});
    pet.tick(200);
    expect(bubble.style.left).toBe("162px");
    expect(bubble.style.top).toBe("186px");
    p.x=190;p.y=60;
    pet.tick(300);
    expect(bubble.style.left).toBe("300px");
    expect(bubble.style.top).toBe("7px");
  } finally {pet.dispose()}
});

test("多条任务提醒随草稿区增高而上移，输入框旁边的空位仍可用",()=>{
  const {pet,session,home,document}=fixture();
  try {
    let top=480,left=30;
    Object.assign(session,{composer:home});
    home.getBoundingClientRect=()=>({x:left,y:top,left,top,bottom:590,right:780,width:780-left,height:590-top,toJSON:()=>({})});
    pet.perch={kind:"shelf",read:()=>({x:180,y:540,size:40})};
    pet.tick(100);
    pet.activity({type:"turn_started",id:"one",title:"开始"});
    const bubble=document.querySelector<HTMLElement>(".pet-bubble")!;
    Object.defineProperties(bubble,{offsetWidth:{value:240},offsetHeight:{value:120}});
    pet.activity({type:"turn_completed",id:"two",title:"完成"});
    const bottom=()=>parseFloat(bubble.style.top)+bubble.offsetHeight;
    expect(bottom()).toBeLessThanOrEqual(top-7);
    top=220;
    pet.tick(200);
    expect(bottom()).toBeLessThanOrEqual(top-7);
    top=100;
    pet.tick(300);
    expect(bubble.style.getPropertyValue("--pet-notice-space")).toBe("86px");
    left=400;
    pet.tick(400);
    expect(bottom()).toBeGreaterThan(top);
    expect(parseFloat(bubble.style.left)+bubble.offsetWidth).toBeLessThan(left);
  } finally {pet.dispose();}
});

test("reduced motion skips entrances and travel, and a hidden pet can be restored", () => {
  const { pet, home, document, paint } = fixture(true);
  try {
    pet.setHome(home); pet.tick(100);
    expect(paint).toHaveBeenCalledWith(expect.objectContaining({act:"idle",eye:1,tilt:0}));
    pet.setHome(null,true); pet.tick(200);
    expect(pet.route).toBeFalsy();
    pet.settings();
    expect(document.querySelector(".pet-menu")?.textContent).not.toContain("点播表演");
    pet.startShow("chute");
    expect(pet.show).toBeFalsy();
    const hide = [...document.querySelectorAll<HTMLButtonElement>(".pet-menu button")].find(b=>b.textContent==="隐藏宠物")!;
    hide.click();
    expect(document.querySelector<HTMLElement>(".workspace-pet")?.hidden).toBe(true);
    pet.settings();
    expect(document.querySelector<HTMLElement>(".workspace-pet")?.hidden).toBe(false);
  } finally { pet.dispose(); }
});

test("super mode persists and rotates through available shows, starting from the previous landing", () => {
  const { pet, home, document, click, store } = fixture();
  try {
    pet.setHome(home); pet.tick(100); pet.settings(); click("超级活跃");
    expect(store.get("agentbot-workspace-pet")).toMatchObject({mode:"super"});
    const played = new Set<string>();
    let previous = pet.position.x;
    for (let n=0; n<25; n++) {
      pet.clock=pet.nextPlay; pet.tick(200);
      const {name,start,duration} = pet.show!;
      expect(pet.behavior.history).not.toContain(name);
      expect(pet.show!.script.steps[0]!.from.read().x).toBe(previous);
      played.add(name);
      expect(document.querySelectorAll(".pet-effects")).toHaveLength(1);
      expect(document.querySelector(".workspace-pet")?.hasAttribute("data-travel")).toBe(true);
      for (let i=1; i<60; i++) {
        pet.clock=start+duration*i/60; pet.tick(200);
        expect(Object.values(pet.position).every(Number.isFinite)).toBe(true);
      }
      pet.clock=start+duration+.01; pet.tick(200);
      expect(pet.show).toBeFalsy();
      expect(document.querySelector(".pet-effects")).toBeNull();
      expect(pet.position).toEqual(pet.perch!.read());
      expect(pet.position.x).not.toBe(previous);
      previous=pet.position.x;
      pet.tick(300);
      expect(pet.position.x).toBe(previous);
    }
    expect(played.size).toBeGreaterThanOrEqual(8);
  } finally { pet.dispose(); }
});

test("task and wrapped message ledges follow the top of the first line, including inline runs", () => {
  const {pet,document,session,stage:Stage}=fixture(false,true);
  try {
    const card=document.createElement("button");
    card.className="session-task";
    card.innerHTML='<span class="session-task-title">任务标题</span><span>任务副标题</span>';
    const message=document.createElement("p");
    message.className="session-message-text";
    message.textContent="聊天正文";
    session.app.append(card,message);
    const title=card.querySelector<HTMLElement>(".session-task-title")!;
    const rect=(top:number,left:number,width:number,height=16)=>
      ({top,left,width,height,x:left,y:top,right:left+width,bottom:top+height,toJSON:()=>({})});
    card.getBoundingClientRect=()=>rect(120,18,300,60);
    title.getBoundingClientRect=()=>rect(128,40,100);
    message.getBoundingClientRect=()=>rect(218,40,200,64);
    Object.assign(document,{
      elementFromPoint:(_x:number,y:number)=>y<180?title:message,
      createRange:()=>({
        el:title,
        selectNodeContents(el:HTMLElement){this.el=el;},
        getClientRects(){
          return this.el===message?[rect(220,40,42),rect(219,82,68),rect(244,40,37)]:[this.el.getBoundingClientRect()];
        },
      }),
    });
    const terrain=(pet.life as unknown as {terrain:{
      measure(force:boolean):boolean;rows:{el:Element;y:number;b:number;ref(x:number):unknown}[]
    }}).terrain;
    terrain.measure(true);
    expect(terrain.rows.find(r=>r.el===card)).toMatchObject({y:131,b:136});
    const row=terrain.rows.find(r=>r.el===message)!;
    expect(row).toMatchObject({y:222,b:146});
    const [across]=new Stage(pet).along(row.ref(48));
    const stop=across!.read();
    expect(stop.x).toBeLessThan(row.b);
    expect(stop.y+stop.size*.455).toBeCloseTo(row.y);
  } finally {pet.dispose()}
});

test("工具标题、操作图标和结束时间各自贴着内容落脚，滚动和换行时跟随原元素", () => {
  const {pet,document,session,stage:Stage}=fixture(false,true);
  try {
    const panel=document.createElement("div");
    panel.innerHTML='<details class="session-execution"><summary><span class="session-execution-title-viewport">'+
      '<span class="session-execution-title">工具执行</span></span><span class="session-execution-badge">· 1 项工具</span></summary></details>'+
      '<div class="session-answer-actions"><button class="session-answer-action"><svg></svg></button>'+
      '<button class="session-answer-action"><svg></svg></button>'+
      '<span class="session-answer-timing"><span>结束 12:32</span><span>耗时 01:59</span></span></div>';
    session.app.append(panel);
    const summary=panel.querySelector("summary")!;
    const actions=panel.querySelector(".session-answer-actions")!;
    const timing=panel.querySelector(".session-answer-timing")!;
    for(const el of panel.querySelectorAll("summary,button")) {
      const matches=el.matches.bind(el);
      Object.assign(el,{matches:(selector:string)=>!selector.includes(":focus-within") && matches(selector)});
    }
    let scroll=0,wrap=0;
    const box=(left:number,y:number,width:number,height:number)=>{
      const top=y-scroll;
      return {left,top,width,height,right:left+width,bottom:top+height,x:left,y:top,toJSON:()=>({})};
    };
    summary.getBoundingClientRect=()=>box(40,120,160,36);
    summary.querySelector(".session-execution-title")!.getBoundingClientRect=()=>box(60,130,60,15);
    summary.querySelector(".session-execution-badge")!.getBoundingClientRect=()=>box(127,130,50,15);
    actions.getBoundingClientRect=()=>box(40,250,670,36+wrap);
    actions.querySelectorAll("svg").forEach((icon,i)=>{icon.getBoundingClientRect=()=>box(50+i*40,260+i*2,16,16-i*4)});
    timing.getBoundingClientRect=()=>box(600,261+wrap,110,14);
    Array.from(timing.children).forEach((label,i)=>{label.getBoundingClientRect=()=>box(600+i*55,261+wrap,55,14)});
    Object.assign(document,{
      elementFromPoint:(x:number,y:number)=>y<185?summary:x<500?actions:timing,
      createRange:()=>({
        el:summary as Element, selectNodeContents(el:Element){this.el=el;},
        getBoundingClientRect(){return this.el.getBoundingClientRect()},
      }),
    });
    const {terrain}=pet.life as unknown as {terrain:{
      measure(force:boolean):boolean;rows:{el:Element;a:number;b:number;ref(x:number):{read():Position}}[]
    }};
    terrain.measure(true);
    const stage=new Stage(pet);
    const check=(el:Element,top:number)=>{
      const row=terrain.rows.find(row=>row.el===el)!;
      const target=row.ref(row.a);
      const ledge=stage.shelves.find(s=>s.el===el)!;
      return (dy=0)=>{
        for(const point of [target.read(),ledge.read()!])
          expect(point.y+point.size*.455).toBeCloseTo(top+dy);
      };
    };
    const title=check(summary,133.5),icons=check(actions,262),time=check(timing,263.5);
    title();icons();time();
    expect(terrain.rows.find(r=>r.el===actions)!.b).toBeLessThan(110);
    expect(terrain.rows.find(r=>r.el===timing)!.a).toBeGreaterThanOrEqual(600);
    scroll=21;wrap=28;
    title(-21);icons(-21);time(7);
  } finally {pet.dispose()}
});

test("走路、跑步和短距离移动时，支撑脚一直贴着字顶", () => {
  const { pet, window } = fixture();
  try {
    type Pose = { step: number; stride: number; squash: number };
    const { AgentBotPetShow: show } = window as unknown as {
      AgentBotPetShow: {
        transfer(a:Position,b:Position,t:number,p:Pose):Position;
        prototype: { walk(frame:{a:Position;b:Position;p:Pose;u:number;dir:number;step:{id:string}}):Position };
      };
    };
    const a={x:80,y:160,size:34}, b={...a,x:150};
    for (const id of ["walk","run","transfer"]) {
      let lifted=false;
      for (let i=0;i<=24;i++) {
        const u=i/24,p={step:0,stride:0,squash:0};
        const pos=id==="transfer" ? show.transfer(a,b,u,p) : show.prototype.walk({a,b,p,u,dir:1,step:{id}});
        expect(pos.y).toBeCloseTo(a.y);
        if (Math.abs(p.step)>.5) lifted=true;
      }
      expect(lifted).toBe(true);
    }
  } finally {pet.dispose();}
});

test("task names are live steps that move with the list, even after landing", () => {
  const { pet, session, document, home, paint } = fixture();
  try {
    let shift=0;
    const rows=[150,202,254,306].map(top=>{
      const title=document.createElement("span");
      title.className="session-task-title";
      title.textContent="Workspace 优化";
      title.getBoundingClientRect=()=>({...home.getBoundingClientRect(),top:top+shift,bottom:top+shift+18,height:18});
      session.app.append(title);
      return title;
    });
    pet.tick(100);pet.startShow("stairs");pet.tick(200);
    const {start,duration,plan}=pet.show!;
    const steps=plan.steps.map(step=>step.read());
    for (const step of steps)
      expect(rows.some(row=>Math.abs(row.getBoundingClientRect().top+3-(step.y+step.size*.455))<.01)).toBe(true);
    expect(paint).toHaveBeenLastCalledWith(expect.objectContaining({outfit:"climber"}));
    expect(steps!.length).toBeGreaterThanOrEqual(3);
    shift=14;pet.tick(300);
    expect(pet.show!.plan.steps[1]!.read().y).toBeCloseTo(steps![1]!.y+14);
    pet.clock=start+duration+.01;pet.tick(400);
    expect(rows).toContain(pet.perch?.el);
    const landed=pet.position.y;
    shift=22;pet.tick(500);
    expect(pet.position.y).toBeCloseTo(landed+8);
    const vanished=pet.perch!.el!;
    vanished.remove(); pet.tick(600);
    expect(pet.perch?.el?.isConnected).toBe(true);
    expect(pet.perch?.el).not.toBe(vanished);
    expect(pet.route).toBeTruthy();
  } finally { pet.dispose(); }
});

function fileFixture() {
  const f=fixture(),{home,session,document}=f;
  const rect=(left:number,top:number,width:number,height:number)=>({
    ...home.getBoundingClientRect(),left,top,width,height,bottom:top+height,right:left+width,
  });
  const content=document.createElement("div"),navigation=document.createElement("nav");
  content.className="content-body";navigation.className="file-navigation";
  content.getBoundingClientRect=()=>rect(300,110,280,300);
  navigation.getBoundingClientRect=()=>rect(580,110,210,300);
  session.app.append(content,navigation);
  Object.assign(session.app,{filesPanel:{content,navigation}});
  Object.assign(session,{composer:home});
  for(let i=0;i<9;i++) {
    const row=document.createElement("span"),item=document.createElement(i===0?"summary":"button");
    row.className="line";row.id="L"+(10000+i);
    row.innerHTML='<a class="line-number">1</a><span class="'+(i%2?"diff-text":"line-text")+'">return result</span>';
    if(i) item.className=i%2?"tree-file":"change-file";
    item.innerHTML='<span class="'+(i?"tree-file-name":"tree-directory-name")+'">index.ts</span>';
    content.append(row);navigation.append(item);
    row.lastElementChild!.getBoundingClientRect=()=>rect(330,120+32*i-content.scrollTop,245,18);
    item.firstElementChild!.getBoundingClientRect=()=>rect(620,120+32*i-navigation.scrollTop,140,18);
  }
  content.scrollTop=navigation.scrollTop=0;
  const hit=vi.fn((x:number,y:number)=>{
    if (x<300) return home;
    const pane=x>=580?navigation:content;
    return pane.children[Math.floor((y-110+pane.scrollTop)/32)]?.lastElementChild ?? pane;
  });
  Object.assign(document,{
    elementFromPoint:hit,
    createRange:()=>({
      startContainer:null as Element|null,
      selectNodeContents(el:Element){this.startContainer=el;},
      getBoundingClientRect(){
        const r=this.startContainer!.getBoundingClientRect();
        return rect(r.left,r.top,70,18);
      },
    }),
  });
  f.pet.tick(1);
  return {...f,content,navigation,hit};
}

test("file trips sample visible code, Diff and clickable tree labels and follow their rows", () => {
  const {pet,stage:Stage,content,navigation,hit}=fileFixture();
  try {
    const stage=new Stage(pet);
    expect(hit.mock.calls.length).toBeLessThan(110);
    expect(new Set(stage.preview.map(ref=>ref.el.className))).toEqual(new Set(["line-text","diff-text"]));
    expect(new Set(stage.files.map(ref=>ref.el.parentElement?.className))).toEqual(new Set(["","tree-file","change-file"]));
    for (const [kind,pane] of [["preview",content],["files",navigation]] as const) {
      pet.startShow(kind);
      const {start,duration,plan,script}=pet.show!;
      expect(plan.steps.length).toBeGreaterThanOrEqual(3);
      expect(script.steps.some(step=>step.id==="hand")).toBe(true);
      for(const ref of plan.steps) {
        const {x}=ref.read();
        expect(x).toBeGreaterThan(pane.getBoundingClientRect().left+100);
        expect(x).toBeLessThan(pane.getBoundingClientRect().right);
      }
      pet.clock=start+duration+.01;pet.tick(1);
      expect(pet.perch?.kind).toBe(kind);
      const y=pet.position.y;
      pane.scrollTop+=4;pet.tick(1);
      expect(pet.position.y).toBeCloseTo(y-4);
    }
    navigation.replaceChildren();
    pet.tick(1);
    expect(pet.perch?.kind).toBe("preview");
    content.remove();pet.tick(1);
    expect(pet.perch?.kind).toBe("input");
  } finally {pet.dispose();}
});

test("rapid file scrolling defers replacing a missing perch and a click ends the file show", () => {
  const {pet,document,content,hit}=fileFixture();
  const now=vi.spyOn(Date,"now").mockReturnValue(1000);
  try {
    pet.startShow("preview");
    content.dispatchEvent(new document.defaultView!.Event("pointerdown",{bubbles:true}));
    expect(pet.show).toBeFalsy();
    pet.startShow("preview");
    pet.clock=pet.show!.start+pet.show!.duration+.01;pet.tick(1);
    const original=pet.perch;
    content.scrollTop=500;
    content.dispatchEvent(new document.defaultView!.Event("scroll",{bubbles:true}));
    hit.mockClear();
    for (let t=10;t<100;t+=10) pet.tick(t);
    expect(pet.perch).toBe(original);
    expect(hit).not.toHaveBeenCalled();
    expect(document.querySelector(".workspace-pet")?.hasAttribute("data-travel")).toBe(true);
    now.mockReturnValue(1200);pet.tick(200);
    expect(pet.perch).not.toBe(original);
    expect(pet.perch?.kind).toBe("files");
  } finally {now.mockRestore();pet.dispose();}
});

test("both file regions get turns despite a long chat and a file click cues the preview in super mode", () => {
  const {pet,stage:Stage,document,session,home,click,navigation}=fileFixture();
  try {
    for (let i=0;i<50;i++) {
      const row=document.createElement("div");
      row.className="session-search";row.getBoundingClientRect=home.getBoundingClientRect;
      session.app.append(row);
    }
    const stage=new Stage(pet);
    const choices=Array.from({length:180},()=>stage.choose().kind);
    for(const kind of ["preview","files"]) expect(choices.filter(k=>k===kind).length).toBeGreaterThan(30);
    for(const mode of ["自然","超级活跃"]) {
      pet.settings();click(mode);
      const names=Array.from({length:120},()=>pet.behavior.select(stage));
      expect(names).toContain("preview");expect(names).toContain("files");
    }
    navigation.querySelector<HTMLElement>(".tree-file")!.click();
    pet.clock+=1;pet.tick(1);
    expect(pet.show?.name).toBe("preview");
  } finally {pet.dispose();}
});

test("a long crossing deploys equipment and a dive uses the composer rim as a clipping plane", () => {
  const { pet, session, home, paint } = fixture();
  try {
    Object.assign(session,{composer:home});
    pet.setHome(home);pet.tick(50);
    pet.startShow("chute");pet.clock+=.74;pet.tick(100);
    const flight=pet.show!.script.steps.filter(step=>step.drive);
    expect(flight.map(step=>step.id)).toEqual(["lift","cruise","descend"]);
    expect(flight.at(-1)!.descent).toBe("chute");
    expect(new Set(flight.map(step=>step.drive)).size).toBe(1);
    pet.startShow("tunnel");
    const dive=pet.show!.script.steps.find(step=>step.id==="dive")!;
    pet.clock=pet.show!.start+dive.start+dive.duration*.5;pet.tick(150);
    expect(paint).toHaveBeenLastCalledWith(expect.objectContaining({outfit:"diver",opacity:0}));
    pet.clock=pet.show!.start+pet.show!.duration+.01;pet.tick(200);
    expect(pet.perch?.kind).toBe("input");
    expect(pet.position.y+pet.position.size*.455).toBeCloseTo(100);
  } finally { pet.dispose(); }
});

test("manual shows respect Escape, notifications, safe restart and disposal", () => {
  const { pet, document, click } = fixture();
  try {
    pet.tick(100); pet.settings(); click("云端跳伞");
    expect(pet.show?.name).toBe("chute");
    const esc=Object.assign(new document.defaultView!.Event("keydown",{bubbles:true}),{key:"Escape"});
    document.body.dispatchEvent(esc);
    expect(pet.show).toBeFalsy();
    pet.startShow("bugs");
    pet.activity({type:"turn_completed",id:"another",title:"完成"});
    expect(pet.show).toBeFalsy();
    expect(document.querySelector(".pet-bubble")).toBeTruthy();
    pet.settings(); click("飞钩攀岩");
    pet.restart({phase:"countdown",remainingSeconds:4});
    expect(pet.show).toBeFalsy();
    pet.restart({phase:"idle",remainingSeconds:0});
    pet.startShow("spy");
    expect(document.querySelector(".pet-effects")).toBeTruthy();
  } finally { pet.dispose(); }
  expect(document.querySelector(".pet-effects")).toBeNull();
});

function seasons(companion=false) {
  const api=fixture(false,companion);
  const {pet,session,home,document}=api;
  const composer=document.createElement("section");
  let top=470;
  composer.className="session-composer";
  composer.getBoundingClientRect=()=>({...home.getBoundingClientRect(),left:60,right:740,width:680,top,bottom:top+58,height:58});
  session.app.append(composer);
  Object.assign(session,{composer});
  pet.tick(100);
  const sample=(clock:number)=>{
    pet.clock=clock;
    pet.nextPlay=clock+3600;
    pet.tick(100);
  };
  const launch=(id:string)=>{
    pet.startShow(id);
    const show=pet.show!;
    const spell=show.script.steps.find(step=>step.id==="summon")!;
    sample(show.start+spell.start+spell.duration*.77);
    const layer=document.querySelector<HTMLCanvasElement>(".pet-world")!;
    expect(layer.getAttribute("aria-hidden")).toBe("true");
    expect(layer.width).toBe(800);
    expect(layer.height).toBe(600);
    sample(show.start+show.duration+.1);
    expect(pet.show).toBeFalsy();
    expect(document.querySelector(".pet-effects")).toBeNull();
    expect(pet.world.active).toBe(true);
    return layer;
  };
  return {...api,composer,sample,launch,move:(y:number)=>{top=y;}};
}

test("悬浮任务栏遮住输入框中心时仍保留湖面，文件列表固定后才参与地形布局",()=>{
  const {pet,document,composer,session}=seasons(true);
  const {app}=session;
  const tasks=document.createElement("workspace-task-list");
  const files=document.createElement("workspace-files");
  files.innerHTML='<aside class="file-explorer"><nav class="file-navigation"></nav></aside>';
  const navigation=files.querySelector<HTMLElement>("nav")!;
  app.append(tasks,files);
  Object.assign(app,{filesPanel:{navigation}});
  tasks.getBoundingClientRect=()=>({left:0,right:400,top:40,bottom:600,width:400,height:560} as DOMRect);
  navigation.getBoundingClientRect=()=>({left:610,right:800,top:140,bottom:600,width:190,height:460} as DOMRect);
  const stack=(x:number,y:number)=>[
    ...(x>=610 ? [navigation] : []),...(x<=400 ? [tasks] : []),y>=470?composer:session.chat,
  ];
  Object.assign(document,{elementFromPoint:(x:number,y:number)=>stack(x,y)[0],elementsFromPoint:stack});
  const habitat=pet.life.habitat as typeof pet.life.habitat & {
    layout():{lake?:{el:Element};forest?:{el:Element};tasks?:{el:Element}};
  };
  const measure=()=>{pet.clock+=1;habitat.key();return habitat.layout();};
  try {
    app.setAttribute("data-task-overlay","");
    files.setAttribute("data-explorer-preview","");
    const floating=measure();
    expect(floating.lake?.el).toBe(composer);
    expect(floating.tasks).toBeUndefined();
    expect(floating.forest).toBeUndefined();
    files.removeAttribute("data-explorer-preview");
    app.removeAttribute("data-task-overlay");
    composer.getBoundingClientRect=()=>({left:410,right:600,top:470,bottom:528,width:190,height:58} as DOMRect);
    const pinned=measure();
    expect(pinned.tasks?.el).toBe(tasks);
    expect(pinned.forest?.el).toBe(navigation);
    expect(pinned.lake?.el).toBe(composer);
  } finally {pet.dispose();}
});

test("浮层从滑入开始就避开整棵树，固定文件列表后只恢复原来的地图",()=>{
  const {pet,document,session,window}=fixture(false,true);
  const {app}=session;
  const tasks=document.createElement("workspace-task-list");
  const files=document.createElement("workspace-files");
  files.innerHTML='<aside class="file-explorer"><nav class="file-navigation"></nav></aside>';
  const pane=files.querySelector("aside")!, navigation=pane.querySelector("nav")!;
  Object.assign(app,{taskSidebar:tasks,filesPanel:files});
  Object.assign(files,{explorerPane:pane,navigation});
  app.append(tasks,files);
  const rect=(left:number,right:number,top=100)=>({left,right,top,bottom:600,width:right-left,height:600-top} as DOMRect);
  app.getBoundingClientRect=files.getBoundingClientRect=()=>rect(0,800,40);
  tasks.getBoundingClientRect=()=>rect(-190,0,40);
  pane.getBoundingClientRect=()=>rect(800,990);
  navigation.getBoundingClientRect=()=>rect(610,800,170);
  const {AgentBotLandscape}=window as unknown as {AgentBotLandscape:{prototype:{
    oval(x:number,y:number,w:number,h:number,color:string):void;
  }}};
  const ovals=vi.spyOn(AgentBotLandscape.prototype,"oval");
  const trees=()=>{
    ovals.mockClear();
    pet.life.habitat.key();
    pet.clock+=1;
    pet.tick(100);
    return ovals.mock.calls.filter(call=>call[4]==="#21455265").length;
  };
  try {
    const map={...survey("here"),peak:[500,270],width:160,woods:[[120,480,40],[750,500,40],[950,510,40]]};
    pet.life.receive({life:{world:{here:"here",home:"here"},action:"home",sky:"sun",food:63,energy:64,until:1234,label:"小屋"},
      local:{id:"here",map,works:[]}});
    navigation.hidden=true;
    expect(trees()).toBe(7);
    navigation.hidden=false;
    files.setAttribute("data-explorer-preview","");
    expect(trees()).toBe(5);
    app.dataset.taskSidebar="preview";
    app.setAttribute("data-task-overlay","");
    expect(trees()).toBe(4);
    app.dataset.taskSidebar="closed";
    files.removeAttribute("data-explorer-preview");
    expect(trees()).toBe(7);
  } finally {pet.dispose();}
});

test("Esc 在侧栏展开或收起时均不关闭背景和日常天气",()=>{
  const {pet,session,document}=fixture(false,true);
  const files=document.createElement("workspace-files");
  Object.assign(session.app,{filesPanel:files});
  const escape=()=>document.dispatchEvent(Object.assign(new document.defaultView!.Event("keydown"),{key:"Escape"}));
  try {
    pet.life.receive({life:{action:"home",sky:"rain",food:63,energy:64,until:1234,label:"小屋"}});
    pet.tick(100);
    session.app.dataset.taskSidebar="preview";
    escape();
    expect(pet.life.habitat.backgroundEnabled).toBe(true);
    session.app.dataset.taskSidebar="closed";
    files.setAttribute("data-explorer-preview","");
    escape();
    expect(pet.life.habitat.backgroundEnabled).toBe(true);
    files.removeAttribute("data-explorer-preview");
    escape();
    expect(pet.life.habitat.backgroundEnabled).toBe(true);
    expect(pet.world.sky?.kind).toBe("rain");
    expect(session.fetch).not.toHaveBeenCalledWith("/pet",expect.objectContaining({body:expect.objectContaining({op:"save"})}));
  } finally {pet.dispose();}
});

test("输入、拖选正文、调整栏宽、对话框和任务提醒均保持用户设置的背景和天气强度",()=>{
  const {pet,document,composer,window,sample}=seasons(true);
  try {
    const input=document.createElement("textarea");
    composer.append(input);
    const {AgentBotLandscape}=window as unknown as {AgentBotLandscape:{prototype:{sky(w:number,h:number):void}}};
    const sky=AgentBotLandscape.prototype.sky;
    const opacity:number[]=[];
    AgentBotLandscape.prototype.sky=function(this:{c:CanvasRenderingContext2D},w,h) {
      opacity.push(this.c.globalAlpha);
      sky.call(this,w,h);
    };
    pet.life.receive({
      life:{action:"home",sky:"snow",weather:{snow:50},food:60,energy:65,until:1234,label:"看雪"},
      prefs:{revision:1,backgroundStrength:65,weatherStrength:75},
    });
    const draw=()=>{
      const before=opacity.length;
      sample(pet.clock+2);
      expect(opacity.length).toBeGreaterThan(before);
      return [opacity.at(-1),Number(document.querySelector<HTMLCanvasElement>(".pet-habitat")?.style.opacity),
        (pet.world.sky as Season & {snowAlpha:number}).snowAlpha];
    };
    const normal=draw();
    expect(normal).toEqual([1,expect.closeTo(0.494,4),0.75]);
    Object.defineProperty(document,"activeElement",{value:input,configurable:true});
    input.dispatchEvent(new document.defaultView!.Event("input",{bubbles:true}));
    expect(pet.typingUntil).toBeGreaterThan(Date.now());
    expect(draw()).toEqual(normal);
    Object.assign(window,{getSelection:()=>({isCollapsed:false})});
    expect(draw()).toEqual(normal);
    Object.defineProperty(document,"activeElement",{value:document.body});
    pet.typingUntil=0;
    expect(draw()).toEqual(normal);
    Object.assign(window,{getSelection:()=>null});
    expect(draw()).toEqual(normal);
    Object.assign(pet,{resizing:composer});
    expect(draw()).toEqual(normal);
    Object.assign(pet,{resizing:null});
    const dialog=document.createElement("dialog");
    dialog.setAttribute("open","");
    document.body.append(dialog);
    expect(draw()).toEqual(normal);
    dialog.remove();
    pet.activity({type:"turn_completed",id:"other",title:"构建检查"});
    expect(document.querySelector(".pet-notice")).toBeTruthy();
    expect(draw()).toEqual(normal);
  } finally {pet.dispose();}
});

test("常驻天气保留各自的柔化效果，任务切换不重建背景和天气",()=>{
  const {pet,session,document,window,sample}=seasons(true);
  try {
    const {AgentBotPetWeather}=window as unknown as {AgentBotPetWeather:{prototype:{draw():void}}};
    const opacity:number[]=[];
    AgentBotPetWeather.prototype.draw=function(this:{ctx:CanvasRenderingContext2D}) {
      opacity.push(this.ctx.globalAlpha);
    };
    for (const [sky,alpha] of [["cloud",.57],["rain",.57],["fog",.114],["snow",.75]] as const) {
      pet.life.receive({
        life:{action:"home",sky,weather:{fogDensity:0.2},food:60,energy:65,until:1234,label:sky},
        prefs:{revision:1,backgroundStrength:65,weatherStrength:75},
      });
      opacity.length=0;
      sample(pet.clock+.2);
      sample(pet.clock+2);
      expect(opacity).toEqual([expect.closeTo(alpha,4),expect.closeTo(alpha,4)]);
    }
    const background=document.querySelector(".pet-habitat");
    const snow=pet.world.sky;
    expect(background).toBeTruthy();
    expect(snow?.kind).toBe("snow");
    session.task.id="other";
    pet.life.locationChanged();
    sample(pet.clock+.2);
    expect(document.querySelector(".pet-habitat")).toBe(background);
    expect(pet.world.sky).toBe(snow);
    expect(opacity.at(-1)).toBe(.75);
  } finally {pet.dispose();}
});

test("普通降雪从落点铺开，长时间下雪也保留起伏，积雪在转晴后逐渐融化",()=>{
  const {pet,composer,sample,document}=seasons(true);
  const change=(sky:string,snow=0,thaw=false)=>pet.life.receive({life:{
    action:"home",sky,weather:{snow,thaw},food:60,energy:65,until:1234,label:sky,
  }});
  const advance=(seconds:number)=>{
    for(let i=0;i<seconds*10;i++) sample(pet.clock+.1);
  };
  const pile=()=>pet.world.sky!.surfaces.find(s=>s.el===composer)!.bins;
  const total=()=>pile().reduce((sum,d)=>sum+d,0);
  try {
    change("snow");
    advance(2);
    expect(pile()).toContain(0);
    advance(36);
    const fresh=total();
    expect(fresh/pile().length).toBeGreaterThan(2);
    advance(120);
    expect(total()).toBeGreaterThan(fresh);
    expect(Math.max(...pile())-Math.min(...pile())).toBeGreaterThan(2);
    expect(Math.max(...pile())).toBeLessThan(12);
    const packed=pile().slice();
    change("cloud",60);
    advance(2);
    expect(pet.world.sky?.flurry?.length).toBeGreaterThan(0);
    expect(pile()).toEqual(packed);
    change("sun",0,true);
    advance(1);
    expect(pet.world.sky?.kind).toBe("thaw");
    expect(total()).toBeLessThan(packed.reduce((sum,d)=>sum+d,0));
    advance(17);
    expect(pile()).toContain(0);
    expect(total()).toBeGreaterThan(0);
    advance(16);
    expect(pet.world.active).toBe(false);
    expect(document.querySelector(".pet-world:not(.pet-habitat)")).toBeNull();
    change("snow");
    advance(36);
    change("rain",0,true);
    advance(1);
    expect(pet.world.sky?.flurry?.length).toBeGreaterThan(0);
    expect(total()).toBeGreaterThan(0);
    advance(13);
    expect(pet.world.sky?.flurry).toBeFalsy();
    expect(total()).toBe(0);
    expect(pet.world.sky?.kind).toBe("rain");
  } finally {pet.dispose()}
});

test("漫天飞雪结束时当地仍在下雪，保留落雪和积雪",()=>{
  const {pet,sample,launch}=seasons(true);
  try {
    pet.life.receive({life:{action:"shelter",sky:"snow",weather:{snow:20},food:60,energy:65,until:1234,label:"看雪"}});
    launch("snow");
    const sky=pet.world.sky!;
    const end=sky.start+sky.duration;
    expect(Number.isFinite(end)).toBe(true);
    for(let i=0;i<80;i++) sample(pet.clock+.1);
    const ground=()=>sky.surfaces.find(s=>!s.el)!.bins;
    const before=ground().slice();
    expect(before.some(d=>d>0)).toBe(true);
    sample(end+1);
    expect(pet.world.sky).toBe(sky);
    expect(sky.duration).toBe(Infinity);
    expect(ground().every((h,i)=>h>=before[i])).toBe(true);
  } finally {pet.dispose()}
});

test("任务栏积雪跟随最近使用的底部分隔线，不落在项目标题上",()=>{
  const {pet,launch,sample,document,session}=seasons();
  try {
    const tasks=document.createElement("workspace-task-list");
    tasks.innerHTML='<section class="session-recent-tasks"><div class="session-recent-divider"></div></section>'+
      '<details class="session-project"><summary>Project</summary></details>';
    session.app.append(tasks);
    const recent=tasks.querySelector("section")!,title=tasks.querySelector("summary")!;
    let bottom=248;
    recent.getBoundingClientRect=()=>({left:0,right:260,top:90,bottom,height:bottom-90} as DOMRect);
    title.getBoundingClientRect=()=>({left:0,right:260,top:bottom+5,bottom:bottom+33,height:28} as DOMRect);
    launch("snow");
    const edge=()=>pet.world.sky!.surfaces.find(s=>s.el===recent);
    expect(pet.world.sky!.surfaces.some(s=>s.el===title)).toBe(false);
    expect(edge()?.y).toBe(247);
    const bins=edge()!.bins;
    bottom=172;
    sample(pet.clock+2);
    expect(edge()?.y).toBe(171);
    expect(edge()?.bins).toBe(bins);
    bottom=90;
    sample(pet.clock+2);
    expect(edge()).toBeUndefined();
  } finally {pet.dispose();}
});

test("前景画布在窗口尺寸不变时恢复绘图状态，积雪和演出仍对齐工作台",()=>{
  const {pet,document,window,sample}=seasons();
  try {
    Object.assign(window,{innerWidth:1909,innerHeight:911,devicePixelRatio:2});
    pet.startShow("snow");
    const show=pet.show!,spell=show.script.steps.find(step=>step.id==="summon")!;
    sample(show.start+spell.start+spell.duration*.77);
    const layers=[".pet-world",".pet-effects"].map(selector=>{
      const canvas=document.querySelector<HTMLCanvasElement>(selector)!;
      const ctx=canvas.getContext("2d")!;
      // A restored context starts with the identity transform even at the same pixel size.
      let x=1,y=1;
      const clear=vi.fn();
      Object.assign(ctx,{
        lineCap:"butt",lineJoin:"miter",
        setTransform(a:number,_b:number,_c:number,d:number){x=a;y=d;},
        clearRect(left:number,top:number,w:number,h:number){clear(left,top,w*x,h*y);},
      });
      return {canvas,ctx,clear};
    });
    sample(pet.clock+.1);
    for (const {canvas,ctx,clear} of layers) {
      expect(clear).toHaveBeenCalledWith(0,0,canvas.width,canvas.height);
      expect([ctx.lineCap,ctx.lineJoin]).toEqual(["round","round"]);
    }
  } finally {pet.dispose();}
});

test("snow lands on visible UI edges, follows the composer, melts and releases the sky",()=>{
  const {pet,launch,composer,move,sample,window,document,session}=seasons();
  try {
    const header=document.createElement("header");
    header.className="workspace-header";
    header.getBoundingClientRect=()=>({top:0,bottom:42,height:42,width:800} as DOMRect);
    session.app.prepend(header);
    const layer=launch("snow");
    const {world}=pet,sky=world.sky!;
    expect(world.visibleSky).toBe("snow");
    expect(layer.style.clipPath || "").toBe("");
    const edge=()=>sky.surfaces.find(s=>s.el===composer)!;
    expect(edge().y).toBe(471);
    const tasks=document.createElement("workspace-task-list");
    session.app.append(tasks);
    session.app.setAttribute("data-task-overlay","");
    Object.assign(document,{elementFromPoint:()=>tasks,elementsFromPoint:()=>[tasks,composer]});
    sample(pet.clock+2);
    expect(edge().y).toBe(471);
    for(let i=0;i<140;i++) sample(pet.clock+.14);
    expect(edge().bins.some(height=>height>0)).toBe(true);
    move(385);window.innerWidth=412;
    sample(pet.clock+2);
    expect(edge().y).toBe(386);
    expect(layer.width).toBe(412);
    expect(sky.depth).toBe(1);
    sample(sky.start+sky.duration*.92);
    expect(sky.depth).toBeLessThan(.5);
    sample(sky.start+sky.duration+1);
    expect(document.querySelector(".pet-world")).toBeNull();
    expect(world.next).toBeGreaterThan(pet.clock);
    expect(world.active).toBe(false);
    expect(world.visibleSky).toBeUndefined();
  } finally {pet.dispose();}
});

test("the garden and visitors follow a live plot and survive the casting animation and a change of weather",()=>{
  const {pet,launch,composer,move,sample,document}=seasons();
  try {
    const layer=launch("christmas");
    const {world}=pet,plant=world.plant!,visit=world.visit!;
    expect(plant.kind).toBe("fir");
    expect(visit.kind).toBe("christmas");
    expect(plant.ref.el).toBe(composer);
    expect(plant.point?.base).toBe(468);
    move(400);sample(pet.clock+2);
    expect(plant.point?.base).toBe(398);
    expect(launch("rain")).toBe(layer);
    expect(world.sky?.kind).toBe("rain");
    expect(world.plant).toBe(plant);
    expect(world.visit).toBe(visit);
    composer.remove();sample(pet.clock+4);
    expect(plant.ref.el).not.toBe(composer);
    expect(plant.point?.base).toBe(598);
    document.body.dispatchEvent(new document.defaultView!.Event("input",{bubbles:true}));
    sample(pet.clock+1);
    expect(world.quiet).toBe(true);
    document.body.dispatchEvent(Object.assign(new document.defaultView!.Event("keydown",{bubbles:true}),{key:"Escape"}));
    expect(world.active).toBe(false);
    expect(layer.isConnected).toBe(false);
  } finally {pet.dispose();}
});

test("environment programs have a separate cooldown, menu and drawing lifetime, and respect motion settings",()=>{
  const {pet,document,click,catalog,launch,sample}=seasons();
  const reduced=fixture(true);
  try {
    const {world}=pet;
    reduced.pet.tick(100);reduced.pet.settings();
    expect(reduced.document.querySelector(".pet-menu")?.textContent).not.toContain("四季与圣诞");
    reduced.pet.startShow("snow");
    expect(reduced.pet.show).toBeFalsy();
    expect(world.due()).toBe(false);
    sample(world.next+1);expect(world.due()).toBe(true);
    pet.settings();click("自动出现");
    sample(world.next+1);expect(world.due()).toBe(false);
    const choices=(month:number,hour:number)=>Array.from({length:100},()=>world.choose(new Date(2026,month,24,hour)));
    expect(choices(6,7)).toContain("mist");
    expect(choices(6,14)).not.toContain("mist");
    expect(choices(6,14)).not.toContain("snow");
    const holiday=choices(11,0);
    expect(holiday).not.toContain("mist");
    expect(holiday.filter(id=>id==="christmas").length).toBeGreaterThan(8);
    for(const kind of catalog.keys("environment")) {
      expect(catalog.keys("goal")).not.toContain(kind);
      launch(kind);
      const main=world.plant || world.sky || world.visit!;
      for (const f of [.17,.41,.52,.69,.82,.97]) sample(main.start+main.duration*f);
      expect(document.querySelectorAll(".pet-world")).toHaveLength(1);
      world.clear();
    }
    launch("storm");pet.restart({phase:"countdown",remainingSeconds:3});
    expect(world.active).toBe(false);
    pet.restart({phase:"idle",remainingSeconds:0});
    launch("cloud");pet.settings();click("隐藏宠物");
    expect(world.active).toBe(false);
  } finally {pet.dispose();reduced.pet.dispose();}
  expect(document.querySelector(".pet-world")).toBeNull();
});

test("only super mode connects the hook to the selected file tab after layout settles", () => {
  const { pet, document, session, click, home } = fixture();
  const tab=document.createElement("div");
  tab.className="file-tab";
  const button=document.createElement("button");
  button.setAttribute("role","tab");tab.append(button);session.app.append(tab);
  try {
    pet.tick(100);button.click();pet.clock+=1;pet.tick(200);
    expect(pet.show).toBeFalsy();
    pet.settings();click("超级活跃");button.click();
    button.getBoundingClientRect=home.getBoundingClientRect;
    pet.clock+=1;pet.tick(300);
    expect(pet.show).toMatchObject({name:"hook",port:{x:132,y:175}});
  } finally { pet.dispose(); }
});

test("飞钩只挂当前一段的台沿，挂牢后跟随落点，不随起点滚动", () => {
  const { pet, home, session } = fixture();
  try {
    Object.assign(session,{composer:home});
    pet.tick(1);
    pet.position={x:245,y:520,size:48};
    pet.startShow("hook");
    const show=pet.show!;
    const step=show.script.steps.find(s=>s.id==="grapple")!;
    const ledge=step.to.read();
    const sample=(u:number)=>show.sample({clock:show.start+step.start+u*step.duration});
    const line=vi.fn();
    Object.assign(show,{path:line});
    const airborne=sample(.6)!;
    expect(line.mock.calls[0]![0].at(-1)).toEqual([ledge.x,ledge.y+ledge.size*.455]);
    step.from={read:()=>{throw new Error("left the source ledge")}};
    const rect=home.getBoundingClientRect();
    home.getBoundingClientRect=()=>({...rect,top:rect.top+19,bottom:rect.bottom+19});
    expect(sample(.6)!.y).toBeCloseTo(airborne.y+19);
    expect(sample(.9999)!.y).toBeCloseTo(ledge.y+19);
    home.remove();
    expect(sample(.7)).toBeNull();
  } finally { pet.dispose(); }
});

test("飞钩只扣住文字本身，跳过同一行的空格和尾部空白", () => {
  const {stage,home,document,pet}=fixture();
  try {
    home.textContent="a b";
    const ref={el:home,hookEdge:"text"};
    let offset=0;
    Object.assign(document,{
      elementFromPoint:()=>home,
      caretPositionFromPoint:()=>({offsetNode:home.firstChild,offset}),
      createRange:()=>{
        let left=0;
        return {
          setStart:(_:Node,i:number)=>{left=100+i*10},
          setEnd:()=>{},
          getBoundingClientRect:()=>({left,right:left+10,top:110,height:18,width:10}),
        };
      },
    });
    const at=(x:number)=>stage.supportsHook(ref,{x,y:113-36*.455,size:36});
    expect(at(105)).toBe(true);
    offset=1;
    expect(at(115)).toBe(false);
    offset=3;
    expect(at(125)).toBe(true);
    expect(at(175)).toBe(false);
  } finally {pet.dispose()}
});

test("空地不能挂钩，飞钩到达前台沿移走或被遮挡则取消", () => {
  const {pet,session,document,home}=fixture();
  try {
    pet.tick(1);
    pet.position={x:245,y:520,size:48};
    pet.startShow("hook");
    expect(pet.show?.script.steps.some(s=>s.id==="grapple")).toBe(false);
    Object.assign(session,{composer:home});
    for (const change of ["empty","scroll","cover"]) {
      pet.startShow("hook");
      const show=pet.show!;
      const step=show.script.steps.find(s=>s.id==="grapple")!;
      const sample=(u:number)=>show.sample({clock:show.start+step.start+u*step.duration});
      expect(sample(.05)).toBeTruthy();
      const point=step.to.read();
      if (change==="empty") step.to={read:()=>point};
      if (change==="scroll") {
        const r=home.getBoundingClientRect();
        home.getBoundingClientRect=()=>({...r,top:r.top+30,bottom:r.bottom+30});
      }
      if (change==="cover") Object.assign(document,{elementFromPoint:()=>session.chat});
      expect(sample(.5)).toBeNull();
    }
  } finally {pet.dispose()}
});

test("pet compositions vary while every flight has support and every step connects", () => {
  const { pet, home, session, catalog } = fixture();
  try {
    Object.assign(session,{composer:home});
    pet.tick(1);
    const styles=new Set<string>(), foods=new Set<string>(), drives=new Set<string>(), outfits=new Set<string>();
    const routes=new Set<string>();
    const goals=["chute","balloon","snack","pocket","rest","plane","jet","run"];
    for (let i=0;i<160;i++) {
      const name=goals[i%goals.length]!;
      pet.startShow(name);
      const {start,duration,script:{steps,suit}}=pet.show!;
      if (name==="pocket") routes.add(steps.map(s=>s.id).join(" "));
      outfits.add(suit.body);
      expect(catalog.keys("hat")).toContain(suit.hat);
      for (const [j,step] of steps.entries()) {
        if (j) expect(steps[j-1]!.to).toBe(step.from);
        if (step.food) foods.add(step.food);
        if (step.style) styles.add(step.style);
        if (step.id==="lift") {
          drives.add(step.drive!);
          expect(steps[j+1]).toMatchObject({id:"cruise",drive:step.drive});
          expect(steps[j+2]).toMatchObject({id:"descend",drive:step.drive});
          expect(catalog.keys("air")).toContain(steps[j+2]!.descent);
          expect(steps[j+3]!.id).toBe("land");
        }
        pet.clock=start+step.start+step.duration*.5;pet.tick(1);
        expect(Object.values(pet.position).every(Number.isFinite)).toBe(true);
      }
      const {energy,hunger}=pet.behavior;
      pet.clock=start+duration+.01;pet.tick(1);
      if (name==="rest") expect(pet.behavior.energy).toBeGreaterThanOrEqual(energy);
      if (name==="snack") expect(pet.behavior.hunger).toBeLessThanOrEqual(hunger);
      expect(pet.position).toEqual(pet.perch!.read());
    }
    pet.startShow("snow");
    expect(pet.show!.script.suit.body).toBe("padded");
    outfits.add(pet.show!.script.suit.body);
    expect(foods).toEqual(new Set(catalog.keys("food")));
    expect(outfits).toEqual(new Set(catalog.keys("body")));
    expect(styles).toEqual(new Set(catalog.keys("impact")));
    expect(drives).toEqual(new Set(["jet","rotor","plane","balloon"]));
    expect(routes.size).toBeGreaterThan(4);
  } finally { pet.dispose(); }
});

test("pet extensions register a live surface, action and goal independently and reject impossible chains", () => {
  const {pet,home,stage,catalog,document}=fixture();
  try {
    stage.registerSurface("desk",".demo-desk");
    type Ref={kind:string;read():Position};
    type Script={plan:{landing:Ref};move(to:Ref):void;add(id:string,duration:number):void};
    const render=vi.fn((_:unknown,{a}:{a:Position})=>a);
    catalog.register("atom","checkDesk",{render});
    catalog.register("goal","inspect",{
      label:"巡查",when:({shelves}:{shelves:Ref[]})=>shelves.some(ref=>ref.kind==="desk"),
      compose:(s:Script)=>{s.move(s.plan.landing);s.add("checkDesk",1);},
    });
    pet.tick(1);pet.startShow("inspect");
    expect(pet.show).toBeFalsy();
    home.className="demo-desk";
    pet.startShow("inspect");
    const {start,duration,script:{steps}}=pet.show!;
    pet.clock=start+steps.find(s=>s.id==="checkDesk")!.start+.3;pet.tick(1);
    expect(render).toHaveBeenCalledOnce();
    pet.clock=start+duration+.01;pet.tick(1);
    expect(pet.perch?.kind).toBe("desk");
    expect(()=>catalog.register("atom","checkDesk",{render})).toThrow(/Duplicate/);
    for (const id of ["lift","cruise","returnIcon","shove"]) {
      catalog.register("goal",id,{label:id,compose:(s:Script)=>s.add(id,1)});
      expect(()=>pet.startShow(id)).toThrow(/Cannot|Missing support/);
    }
    expect(document.querySelector(".pet-effects")).toBeNull();
  } finally { pet.dispose(); }
});

test("icon games share recent controls and artwork across the reply and composer", () => {
  const {pet,session,document,home}=fixture();
  const composer=document.createElement("section");
  composer.className="session-composer session-composer-actions";
  session.app.append(composer);
  const seen:string[]=[],regions=new Set<string>();
  try {
    for (let i=0;i<10;i++) {
      const button=document.createElement("button"),icon=document.createElement("svg");
      if (i<5) button.className="session-answer-action";
      icon.dataset.type="glyph"+(i%8);
      (i<5?session.chat:composer).append(button);
      button.append(icon);
      for (const el of [button,icon]) Object.assign(el,{matches:()=>false});
      Object.assign(icon,{animate:vi.fn(),getBoundingClientRect:()=>({
        ...home.getBoundingClientRect(),left:100+30*i,right:118+30*i,top:200,bottom:218,width:18,height:18,
      })});
    }
    pet.tick(1);
    for (let i=0;i<32;i++) {
      pet.startShow(["kick","yoYo","trampoline","melt"][i%4]!);
      const {key,region}=pet.show!.plan.target!;
      expect(seen.slice(-5)).not.toContain(key);
      seen.push(key);regions.add(region);
    }
    expect(regions).toEqual(new Set(["chat","composer"]));
    expect(new Set(seen).size).toBe(8);
  } finally {pet.dispose();}
});

test("an unregistered icon gains and loses interactions as it moves and is occluded", () => {
  const {pet,session,document,home}=fixture();
  const zone=document.createElement("aside"),icon=document.createElement("svg");
  const button=document.createElement("button");
  let top=9,covered=false;
  Object.assign(button,{matches:()=>false});
  Object.assign(icon,{matches:()=>false,animate:()=>({cancel:vi.fn()}),getBoundingClientRect:()=>({
    ...home.getBoundingClientRect(),left:320,right:338,top,bottom:top+18,width:18,height:18,
  })});
  Object.assign(document,{elementFromPoint:()=>covered?home:button});
  try {
    pet.tick(1);pet.startShow("swing");expect(pet.show).toBeFalsy();
    session.app.append(zone);zone.append(button);button.append(icon);
    pet.startShow("swing");expect(pet.show?.plan.tool).toBe(icon);
    pet.startShow("fishing");expect(pet.show).toBeFalsy();
    top=221;
    for (const id of ["fishing","trampoline","swing","yoYo","melt","kick"]) {
      pet.startShow(id);
      expect(pet.show?.plan.tool).toBe(icon);
    }
    top=518;
    pet.startShow("swing");expect(pet.show).toBeFalsy();
    pet.startShow("fishing");
    const {start,script:{steps}}=pet.show!;
    const step=steps.find(s=>s.id==="fishing")!;
    pet.clock=start+step.start+.48*step.duration;pet.tick(1);
    const y=pet.position.y;top-=32;pet.tick(2);
    expect(pet.position.y).toBeCloseTo(y-32);
    covered=true;pet.tick(3);
    expect(pet.show).toBeFalsy();
    expect(document.querySelector("[data-pet-prop]")).toBeNull();
    pet.startShow("fishing");expect(pet.show).toBeFalsy();
  } finally {pet.dispose();}
});

test("the swing uses high controls and returns the icon on hover", () => {
  const {pet,document,home}=fixture();
  home.className="workspace-header";
  const button=document.createElement("button"),icon=document.createElement("svg");
  icon.className="workspace-icon";button.append(icon);home.append(button);
  let hovered=false;
  const cancel=vi.fn();
  Object.assign(button,{matches:()=>hovered});
  Object.assign(icon,{matches:()=>false,animate:()=>({cancel}),getBoundingClientRect:()=>({
    ...home.getBoundingClientRect(),left:20,right:38,top:10,bottom:28,width:18,height:18,
  })});
  try {
    pet.tick(1);pet.startShow("kick");expect(pet.show).toBeFalsy();
    pet.startShow("swing");
    const {start,script:{steps}}=pet.show!;
    const step=steps.find(s=>s.id==="swing")!;
    pet.clock=start+step.start+.4*step.duration;pet.tick(1);
    expect(document.querySelector("[data-pet-prop][inert]")).toBeTruthy();
    expect(pet.position.x).toBeGreaterThanOrEqual(27);
    hovered=true;pet.tick(2);
    expect(cancel).toHaveBeenCalledOnce();
    expect(document.querySelector("[data-pet-prop]")).toBeNull();
    pet.startShow("swing");expect(pet.show).toBeFalsy();
  } finally {pet.dispose();}
});

test("pet icon borrowing is inert and cancelled on interruption or removal", () => {
  const {pet,session,document,home}=fixture();
  const row=document.createElement("div"),icon=document.createElement("svg");
  row.className="session-answer-action";row.append(icon);session.app.append(row);
  const cancel=vi.fn(),click=vi.fn();
  icon.addEventListener("click",click);
  for (const el of [row,icon]) Object.assign(el,{matches:()=>false});
  Object.assign(icon,{animate:()=>({cancel}),getBoundingClientRect:()=>({...home.getBoundingClientRect(),width:18,height:18})});
  try {
    pet.tick(10);
    for (const event of ["interrupt","remove"]) {
      pet.startShow("kick");
      const {start,script:{steps}}=pet.show!;
      pet.clock=start+steps.find(s=>s.id==="twirl")!.start+.2;pet.tick(10);
      expect(document.querySelector("[data-pet-prop]")?.hasAttribute("inert")).toBe(true);
      if (event==="interrupt") pet.restart({phase:"countdown",remainingSeconds:4});
      else {icon.remove();pet.tick(20);}
      expect(document.querySelector("[data-pet-prop],.pet-effects")).toBeNull();
      pet.restart({phase:"idle",remainingSeconds:0});
    }
    expect(cancel).toHaveBeenCalledTimes(2);
    expect(click).not.toHaveBeenCalled();
  } finally { pet.dispose(); }
});

function textFixture(companion = false) {
  const f=fixture(false, companion),{session,document,home,window}=f;
  const line=document.createElement("p");
  line.className="session-message-text";
  line.textContent="今天我们来玩跳高";
  session.app.append(line);
  let top=200;
  line.getBoundingClientRect=()=>({...home.getBoundingClientRect(),top,bottom:top+18,height:18,left:260,right:372,width:112});
  const highlights=new Map([["selection",{}]]);
  Object.assign(window,{CSS:{highlights},Highlight:class {},getComputedStyle:()=>({fontSize:"14px",fontFamily:"sans-serif",fontWeight:"400"})});
  Object.assign(document,{
    elementFromPoint:()=>line.firstElementChild ?? line,
    createRange:()=>({
      startContainer:null as Node|null,startOffset:0,endOffset:0,
      selectNodeContents(){},
      setStart(node:Node,offset:number){this.startContainer=node;this.startOffset=offset;},
      setEnd(_:Node,offset:number){this.endOffset=offset;},
      getBoundingClientRect(){
        const r=line.getBoundingClientRect();
        const left=r.left+14*(this.startOffset%16),right=left+14*(this.endOffset-this.startOffset);
        return {...r,left,right,width:right-left};
      },
    }),
  });
  return {...f,line,highlights,move:(y:number)=>{top=y;}};
}

test("text games rotate nested glyphs in the visible turn even far back in chat history", () => {
  const {session,pet,line,document}=textFixture();
  line.removeAttribute("class");
  Object.assign(session,{body:session.chat});
  const turn=document.createElement("article");
  turn.className="session-turn";session.chat.append(turn);turn.append(line);
  line.innerHTML="<strong>甲乙丙丁戊己庚辛"+" ".repeat(256)+"新的目标。</strong>";
  for (let i=0;i<80;i++) {
    const offscreen=document.createElement("p");
    offscreen.className="session-message-text";offscreen.textContent="后面的聊天";
    session.chat.append(offscreen);
  }
  try {
    pet.tick(1);pet.startShow("mine");
    expect(pet.show?.plan.target?.key).toMatch(/^[甲乙丙丁戊己庚辛]{3,6}$/);
    pet.startShow("bump");
    expect(pet.show?.plan.target?.key).toMatch(/新的目|的目标/);
    expect(pet.show?.plan.target?.owner).toBe(line);
    line.firstElementChild!.textContent="山川湖海星辰日月草木飞鸟云雾风雨河流沙漠";
    const excerpts=new Set<string>();
    for (let i=0;i<6;i++) {
      pet.startShow("mine");
      excerpts.add(pet.show!.plan.target!.key);
    }
    expect(excerpts.size).toBe(6);
    line.firstElementChild!.setAttribute("contenteditable","true");
    pet.startShow("ram");
    expect(pet.show).toBeFalsy();
  } finally {pet.dispose();}
});

test("输入法选字不会打断敲字动作，选中正文仍会归还文字",()=>{
  const {pet,document,window,highlights,home}=textFixture();
  try {
    pet.tick(1);
    pet.startShow("mine");
    const show=pet.show!;
    const step=show.script.steps.find(s=>s.id==="hammer")!;
    pet.clock=show.start+step.start+.3*step.duration;pet.tick(1);
    const mask=highlights.get("workspace-pet-letters");
    expect(mask).toBeTruthy();
    const input=document.createElement("textarea");
    home.append(input);
    Object.defineProperty(document,"activeElement",{value:input,configurable:true});
    Object.assign(window,{getSelection:()=>({isCollapsed:false,rangeCount:1})});
    pet.clock+=.05;pet.tick(1);
    expect(pet.show).toBe(show);
    expect(highlights.get("workspace-pet-letters")).toBe(mask);
    Object.defineProperty(document,"activeElement",{value:document.body});
    pet.clock+=.05;pet.tick(1);
    expect(pet.show).toBeFalsy();
    expect(highlights.has("workspace-pet-letters")).toBe(false);
  } finally {pet.dispose();}
});

test("helmet contact tracks live glyphs and releases its own mask on interruption or text replacement", () => {
  const {pet,document,line,highlights,move}=textFixture();
  const original=line.firstChild;
  let top=200;
  try {
    pet.tick(1);
    for (const [game,action] of [["bump","bump"],["ram","scatter"],["mine","hammer"],["magic","reels"]] as const) {
      if (game==="magic") {line.className="session-project-count";line.textContent="125";}
      pet.startShow(game);
      const {start,script:{steps}}=pet.show!;
      const step=steps.find(s=>s.id===action)!;
      pet.clock=start+step.start+.42*step.duration;pet.tick(1);
      expect(highlights.has("workspace-pet-letters")).toBe(true);
      if (game==="bump") {
        expect(pet.position.y).toBeCloseTo(top+18+44*.435);
        top+=34;move(top);pet.tick(1);
        expect(pet.position.y).toBeCloseTo(top+18+44*.435);
      }
      if (game==="magic") {
        expect(document.querySelector(".pet-filter-layer")).toBeTruthy();
        expect(line.textContent).toBe("125");
        line.textContent="126";pet.tick(1);
        expect(pet.show).toBeFalsy();
        expect(line.textContent).toBe("126");
      } else {
        expect(line.firstChild).toBe(original);
        pet.restart({phase:"countdown",remainingSeconds:3});
        pet.restart({phase:"idle",remainingSeconds:0});
      }
      expect([...highlights.keys()]).toEqual(["selection"]);
      expect(document.querySelector(".pet-filter-layer,filter")).toBeNull();
    }
  } finally {pet.dispose();}
});

test("liquid and color filters compose on a bounded sheet and clean up at the end of surfing", () => {
  const {pet,session,home,document,catalog}=fixture();
  Object.assign(session,{composer:home});
  try {
    pet.tick(1);pet.startShow("surf");
    const {start,duration,script:{steps}}=pet.show!;
    const step=steps.find(s=>s.id==="surf")!;
    expect(catalog.keys("filter")).toEqual(expect.arrayContaining(["merge","ripple","lagoon","aurora","ember"]));
    for (const u of [.24,.47,.88]) {
      pet.clock=start+step.start+step.duration*u;pet.tick(1);
      const layer=document.querySelector<HTMLCanvasElement>(".pet-filter-layer")!;
      expect(layer.style.filter).toMatch(/url\(.*pet-effect-.*drop-shadow/);
      expect(layer.width).toBeLessThan(300);
      expect(document.querySelectorAll("feGaussianBlur")).toHaveLength(1);
      expect(home.style.filter).toBeFalsy();
    }
    pet.clock=start+duration+.1;pet.tick(1);
    expect(document.querySelector(".pet-filter-layer,filter")).toBeNull();
  } finally {pet.dispose();}
});

test("composer games skip a busy composer but finish in place through typing, IME selection and editor scrolling", () => {
  const {pet,session,home,document,window}=fixture();
  const input=document.createElement("textarea"),button=document.createElement("button");
  const icon=document.createElement("svg"),cancel=vi.fn(),click=vi.fn();
  button.className="session-attach";
  button.append(icon);home.append(input,button);
  button.addEventListener("click",click);
  Object.assign(session,{input,composer:home,body:session.chat});
  Object.assign(button,{matches:()=>false});
  Object.assign(icon,{matches:()=>false,animate:()=>({cancel}),getBoundingClientRect:()=>({
    ...home.getBoundingClientRect(),top:190,bottom:208,left:112,right:130,width:18,height:18,
  })});
  try {
    pet.tick(1);
    input.value="keep this draft";
    pet.startShow("fishing");
    expect(pet.show).toBeFalsy();
    input.value="";
    for (const id of ["fishing","melt","yoYo","trampoline"]) {
      pet.startShow(id);
      const show=pet.show!;
      const {start,script:{steps}}=show;
      const step=steps.find(s=>s.id===id)!;
      pet.clock=start+step.start+step.duration*.5;pet.tick(1);
      const prop=document.querySelector("[data-pet-prop][inert]");
      expect(prop).toBeTruthy();
      expect(button.firstElementChild).toBe(icon);
      const event=(name:string)=>new document.defaultView!.Event(name,{bubbles:true});
      input.dispatchEvent(event("pointerdown"));
      Object.defineProperty(document,"activeElement",{value:input,configurable:true});
      input.dispatchEvent(Object.assign(event("keydown"),{key:"a"}));
      input.value="正在输入";
      input.dispatchEvent(event("input"));
      Object.assign(window,{getSelection:()=>({isCollapsed:false,rangeCount:1})});
      document.dispatchEvent(event("selectionchange"));
      input.dispatchEvent(Object.assign(event("keydown"),{key:"Escape",isComposing:true}));
      input.dispatchEvent(event("scroll"));
      session.chat.dispatchEvent(event("scroll"));
      pet.clock+=.1;pet.tick(1);
      expect(pet.show).toBe(show);
      expect(show.start).toBe(start);
      expect(document.querySelector("[data-pet-prop]")).toBe(prop);
      pet.clock=start+show.duration+.01;pet.tick(1);
      expect(document.querySelector("[data-pet-prop],.pet-effects,.pet-filter-layer,filter")).toBeNull();
      expect(pet.show).toBeFalsy();
      expect(input.value).toBe("正在输入");
      input.value="";
      Object.defineProperty(document,"activeElement",{value:document.body,configurable:true});
      Object.assign(window,{getSelection:()=>null});
    }
    expect(click).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledTimes(4);
  } finally {pet.dispose();}
});

test("在输入框边钓鱼时开始编辑草稿，动作继续到结束并上报成功",async()=>{
  const {pet,session,home,document}=fixture(false,true);
  try {
    await Promise.resolve();
    const input=document.createElement("textarea");
    home.className="session-composer";
    home.append(input);
    Object.assign(session,{composer:home,input});
    Object.assign(document,{elementFromPoint:()=>input});
    pet.tick(1);
    const {terrain}=pet.life as unknown as {terrain:{measure(force:boolean):void;encode():unknown}};
    terrain.measure(true);
    const [target,area,kind,shape]=scene.parse(terrain.encode()).objects.find(o=>o[2]==="input")!;
    const cue={id:"pond",index:0,op:"fish",label:"钓鱼",target,area,kind,shape};
    pet.life.receive({life:{action:"home",sky:"sun",food:72,energy:81,until:4000},cue});
    pet.explore();
    const show=pet.show!;
    const step=show.script.steps.at(-1)!;
    pet.clock=show.start+step.start+step.duration*.3;pet.tick(1);
    Object.assign(session,{composing:true});
    input.value="草稿";
    input.dispatchEvent(new document.defaultView!.Event("input",{bubbles:true}));
    pet.clock+=.3;pet.tick(1);
    expect(pet.show).toBe(show);
    pet.clock=show.start+show.duration+.01;pet.tick(1);
    expect(session.fetch).toHaveBeenCalledWith("/pet",expect.objectContaining({
      body:expect.objectContaining({op:"played",id:"pond",ok:true,durationMs:Math.round(show.duration*1000)}),
    }));
  } finally {pet.dispose();}
});

test("键入草稿不会把正在睡觉的咔咔叫醒",()=>{
  const {pet,home,document}=fixture();
  try {
    const input=document.createElement("textarea");
    home.append(input);
    pet.tick(1);
    pet.play("sleep",45);
    const sleeping=pet.action;
    input.dispatchEvent(Object.assign(new document.defaultView!.Event("keydown",{bubbles:true}),{key:"a"}));
    pet.clock+=1;pet.tick(1);
    expect(pet.action).toBe(sleeping);
    expect(pet.action?.name).toBe("sleep");
  } finally {pet.dispose();}
});

test("顶栏窗台跨任务保留礼物，城市里的小树不替换作品，作品名只显示为文本",async()=>{
  const {pet,session,document}=fixture(false,true);
  try {
    await Promise.resolve();
    const sill=document.querySelector<HTMLButtonElement>(".pet-sill")!;
    const life={world:{home:"here",here:"here"},action:"home",food:60,energy:77,label:"收拾",until:42,
      gifts:[{at:42,title:"<em>纸月亮</em>",gift:"letter",note:"风景"}]};
    session.task.id="";
    pet.life.receive({life});
    expect(sill.hidden).toBe(false);
    session.task.id="here";
    pet.life.receive({life});
    expect(sill.hidden).toBe(false);
    expect(sill.textContent).toContain("<em>纸月亮</em>");
    const slot=sill.closest<HTMLElement>(".pet-sill-slot")!;
    const requests=session.fetch!.mock.calls.length;
    slot.click();
    expect(sill.getAttribute("aria-expanded")).toBe("false");
    expect(session.fetch).toHaveBeenCalledTimes(requests);
    expect(sill.querySelector("em")).toBeNull();
    session.task.id="away";
    pet.life.receive({life,local:{id:"away",tree:3}});
    expect(sill.textContent).toContain("纸月亮");
    pet.life.receive({life,local:{id:"away",tree:0}});
    expect(sill.hidden).toBe(false);
  } finally {pet.dispose()}
  expect(document.querySelector(".pet-sill")).toBeNull();
  expect(document.querySelector(".pet-sill-slot")).toBeNull();
});

type PieceButton = HTMLButtonElement & { tooltipDetail(): string; tooltipNote(): string };

test("工作台物件悬停显示当前状态、用途和剩余时间，原位更新无需请求", () => {
  const { document, session, pet } = fixture(false, true);
  try {
    const bar = document.createElement("header");
    bar.className = "workspace-header";
    session.app.append(bar);
    Object.defineProperties(bar, { clientWidth: { value: 800 }, clientHeight: { value: 42 } });
    bar.getBoundingClientRect = () => ({ left: 0, right: 800, width: 800, height: 42, top: 0, bottom: 42 } as DOMRect);
    const receive = (changes = {}) => pet.life.receive({
      life: { action: "home", sky: "sun", food: 63, energy: 64, until: 1234, label: "小屋" },
      local: { id: "here", revision: 1, exhibits: [
        { id: "flower", kind: "bloom", type: "plant", mount: ["top", 300], progress: 0.45, remaining: 5400000, ...changes },
        { id: "egg", kind: "rabbit", type: "animal", mount: ["top", 500], incubating: true, hatchIn: 1200000, remaining: 160000000 },
        { id: "mill", kind: "mill", type: "object", mount: ["top", 700], wear: 0.5, remaining: 3600000 },
      ] },
    });
    receive();
    const piece = (id: string) => session.app.querySelector<PieceButton>(`.pet-piece[data-piece="${id}"]`)!;
    const flower = piece("flower");
    expect(flower.dataset.tooltip).toBe("小花");
    expect(flower.tooltipDetail()).toBe("生长中 45%");
    expect(flower.tooltipNote()).toBe("1 小时 30 分钟后收纳\n采收花草");
    expect(piece("egg").tooltipDetail()).toContain("20 分钟后破壳");
    expect(piece("mill").tooltipDetail()).toBe("渐旧");
    expect(piece("mill").tooltipNote()).toContain("采收多 1 份");
    receive({ ready: true, progress: 1, remaining: 34000 });
    expect(piece("flower")).toBe(flower);
    const requests = session.fetch!.mock.calls.length;
    expect(flower.tooltipDetail()).toBe("可采收");
    expect(flower.tooltipNote()).toContain("1 分钟后收纳");
    expect(session.fetch).toHaveBeenCalledTimes(requests);
  } finally { pet.dispose(); }
});

test("家中同日同款合并，优先取已收纳的作品，每日活动按需读取并保留作品面板", async () => {
  const { document, pet, session } = fixture(false, true);
  try {
    const today = "2026-12-14", yesterday = "2026-12-13";
    const flower = { type: "plant", kind: "flowers", at: 1, remaining: 0, createdDay: today };
    const exhibits = [
      { ...flower, id: "old", createdDay: yesterday, at: 100 },
      { ...flower, id: "placed", remaining: 5000 },
      { ...flower, id: "stored" },
      { ...flower, id: "tomato", kind: "bed", crop: "tomato" },
      { ...flower, id: "radish", kind: "bed", crop: "radish" },
    ];
    const receive = (activityRevision: number) => pet.life.receive({
      life: { action: "home", sky: "sun", food: 63, energy: 64, until: 1234, label: "小屋", daily: { date: today } },
      local: { id: "here", revision: 1, exhibits, activityRevision },
    });
    receive(2);
    const { shelf } = pet.life as unknown as { shelf: { toggle(): void } };
    const data = (count: number) => ({
      revision: count, current: { date: today, activity: count === 2 ? "清点物资" : "巡视工作台", count: 1, durationMs: 12000 },
      rows: [{ date: today, activity: "浇水", count, durationMs: 65000 }],
    });
    session.fetch!.mockResolvedValueOnce({ items: exhibits, version: 1 }).mockResolvedValueOnce(data(2));
    shelf.toggle();
    await new Promise<void>(resolve => setImmediate(resolve));
    const panel = document.querySelector<HTMLElement>(".pet-storage")!;
    const works = panel.querySelector<HTMLElement>("#pet-works")!;
    const history = panel.querySelector<HTMLElement>("#pet-achievements")!;
    expect([...works.querySelectorAll(".pet-day")].map(el => el.getAttribute("data-date"))).toEqual([today, yesterday]);
    expect(works.querySelectorAll("[data-id]")).toHaveLength(4);
    const b = works.querySelector<PieceButton>("[data-id=stored]")!;
    expect(b.querySelector(".pet-piece-count")?.textContent).toBe("×2");
    expect(b.tooltipDetail()).toBe("摆放中 1 件 · 已收纳 1 件");
    b.onpointerenter!({ pointerType: "mouse" } as PointerEvent);
    const [gallery, daily] = panel.querySelectorAll<HTMLButtonElement>("[role=tab]");
    daily.click();
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(daily.getAttribute("aria-selected")).toBe("true");
    expect(works.hidden).toBe(true);
    expect(b.hasAttribute("data-preview")).toBe(false);
    expect(history.textContent).toContain("浇水2 次");
    expect(daily.textContent).toBe("每日活动");
    expect(history.textContent).toContain("总时长 1 分 5 秒");
    expect(history.textContent).toContain("清点物资1 次进行中 · 12 秒");
    const requests = () => (session.fetch!.mock.calls as unknown as [string, { body: { op: string } }][])
      .filter(([, opts]) => opts.body.op === "achievements").length;
    expect(requests()).toBe(1);
    receive(2);
    expect(requests()).toBe(1);
    session.fetch!.mockResolvedValueOnce(data(3));
    receive(3);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(history.textContent).toContain("浇水3 次");
    const busy = { start: pet.clock - 2, directive: { activity: "播种", id: "sow", index: 0 } };
    Object.assign(pet, { show: busy });
    (shelf as unknown as { contents(): void }).contents();
    expect(history.querySelectorAll("[data-active]")).toHaveLength(1);
    expect(history.querySelector("[data-active]")?.textContent).toContain("播种1 次进行中 · 2 秒");
    pet.show = undefined;
    expect(requests()).toBe(2);
    gallery.click();
    expect(history.hidden).toBe(true);
    expect(works.querySelector("[data-id=stored]")).toBe(b);
  } finally { pet.dispose(); }
});

test("家中已收纳和摆放中的 AI 作品保留来源标识，普通作品不标记", () => {
  const { document, pet } = fixture(false, true);
  try {
    const flower = { type: "plant", title: "星星花", at: 1, remaining: 0 };
    pet.life.receive({
      life: { action: "home", sky: "sun", food: 63, energy: 64, until: 1234, label: "小屋" },
      atelier: { enabled: false },
      local: { id: "here", revision: 1, exhibits: [
        { ...flower, id: "stored", kind: "creation" },
        { ...flower, id: "placed", kind: "creation", remaining: 30000 },
        { ...flower, id: "builtin", kind: "flowers" },
      ] },
    });
    (pet.life as unknown as { shelf: { toggle(): void } }).shelf.toggle();
    const card = (id: string) => document.querySelector<HTMLButtonElement>(`.pet-storage [data-id="${id}"]`)!;
    for (const id of ["stored", "placed"]) {
      expect(card(id).querySelector(".pet-creation-badge")?.textContent).toBe("AI");
      expect(card(id).getAttribute("aria-description")).toBe("AI 创作");
      expect(card(id).dataset.tooltip).toBe("星星花 · AI 创作");
      expect(card(id).hasAttribute("title")).toBe(false);
    }
    expect(card("builtin").querySelector(".pet-creation-badge")).toBeNull();
    expect(card("builtin").dataset.tooltip).toBe("星星花");
    expect(card("builtin").querySelector(".pet-piece-benefit")?.textContent).toBe("采收花草");
  } finally { pet.dispose(); }
});

test("家中悬停只快进一件作品，库存刷新、移开和拖动都保留真实状态", () => {
  const { document, pet, session } = fixture(false, true);
  try {
    const animal = Object.freeze({ kind: "rabbit", type: "animal", id: "bunny", at: 1, remaining: 0 });
    const plant = Object.freeze({ kind: "bed", type: "plant", id: "crop", at: 2, remaining: 3600000,
      progress: 1, wear: 0.9, ready: false });
    const receive = (stamina: number) => pet.life.receive({
      life: { action: "home", sky: "snow", stamina, food: 63, energy: 64, until: 1234, label: "小屋" },
      local: { id: "here", revision: 1, exhibits: [animal, plant] },
    });
    receive(90);
    const { shelf } = pet.life as unknown as { shelf: { toggle(): void; tick(t: number): void } };
    shelf.toggle();
    const card = (id: string) => document.querySelector<HTMLButtonElement>(`.pet-storage [data-id="${id}"]`)!;
    const bunny = card("bunny") as PieceButton, crop = card("crop");
    const enter = (button: HTMLButtonElement, pointerType = "mouse") =>
      button.onpointerenter!({ pointerType } as PointerEvent);
    const label = (button: HTMLButtonElement, t: number) => {
      shelf.tick(pet.clock + t);
      return button.querySelector("small")!.textContent;
    };
    enter(bunny, "touch");
    expect(label(bunny, 0)).toBe("已收纳");
    enter(bunny);
    expect(label(bunny, 0)).toBe("孵化中");
    expect(label(bunny, 1.5)).toBe("学步");
    receive(87);
    expect(card("bunny")).toBe(bunny);
    const requests = session.fetch!.mock.calls.length;
    expect(label(bunny, 2.6)).toBe("跳跃");
    expect(label(bunny, 3.4)).toBe("进食");
    expect(bunny.tooltipDetail()).toBe("已收纳");
    expect(label(bunny, 5.4)).toBe("熟睡");
    expect(label(bunny, 6.1)).toBe("孵化中");
    enter(crop);
    expect(bunny.querySelector("small")!.textContent).toBe("已收纳");
    expect(label(crop, 3.3)).toBe("可采收");
    crop.onpointerleave!({} as PointerEvent);
    expect(label(crop, 4)).toBe("枯萎中");
    expect(document.querySelector("[data-preview]")).toBeNull();
    expect(session.fetch).toHaveBeenCalledTimes(requests);
    enter(bunny);
    bunny.onpointerdown!({ button: 0, currentTarget: bunny, pointerType: "mouse", pointerId: 1,
      preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as PointerEvent);
    expect(label(bunny, 2)).toBe("已收纳");
    expect(bunny.dataset.tooltip).toBe("白兔");
  } finally { pet.dispose(); }
});

test("减少动态效果时，咔咔的家保留静态缩略图和真实状态", () => {
  const { pet, document } = fixture(true, true);
  try {
    pet.life.receive({
      life: { action: "home", sky: "sun", food: 63, energy: 64, until: 1234, label: "小屋" },
      local: { id: "here", revision: 1, exhibits: [{ id: "tree", kind: "fir", type: "plant", at: 1, remaining: 0 }] },
    });
    const { shelf } = pet.life as unknown as { shelf: { toggle(): void } };
    shelf.toggle();
    const card = document.querySelector<HTMLButtonElement>(".pet-storage [data-id=tree]")!;
    card.onpointerenter!({ pointerType: "mouse" } as PointerEvent);
    expect(card.hasAttribute("data-preview")).toBe(false);
    expect(card.querySelector("small")?.textContent).toBe("已收纳");
  } finally { pet.dispose(); }
});

test("AI 作品预演覆盖各阶段和使用动作，与工作台实例隔离", () => {
  const { document, pet, window } = fixture(false, true);
  try {
    const { KakaProgram } = window as unknown as { KakaProgram: { paint(...args: unknown[]): void } };
    const draw = vi.spyOn(KakaProgram, "paint").mockImplementation(() => {});
    const exhibits = ["plant", "animal", "object"].map(type => ({
      id: type, type, kind: "creation", title: type, at: 1, remaining: 0,
      art: { version: 2, type, use: type === "object" ? "shelter" : type },
    }));
    pet.life.receive({
      life: { action: "home", sky: "sun", food: 63, energy: 64, until: 1234, label: "小屋" },
      local: { id: "here", revision: 1, exhibits },
    });
    const { shelf } = pet.life as unknown as { shelf: { toggle(): void; tick(t: number): void } };
    shelf.toggle();
    const play = (type: string) => {
      const button = document.querySelector<HTMLButtonElement>(`.pet-storage [data-id="${type}"]`)!;
      button.onpointerenter!({ pointerType: "mouse" } as PointerEvent);
      draw.mockClear();
      for (let step = 1; step < 60; step++) shelf.tick(pet.clock + step / 10);
      expect(draw.mock.calls.every(args => args[8] === true)).toBe(true);
      const values = (i: number) => [...new Set(draw.mock.calls.map(args => args[i]))];
      return { stages: values(5), actions: values(6) };
    };
    expect(play("plant")).toEqual({ stages: ["root", "sprout", "flower", "fruit", "wilt", "fall"],
      actions: ["idle", "bloom", "drop"] });
    expect(play("animal")).toEqual({ stages: ["young", "adult", "old", "rest"],
      actions: expect.arrayContaining(["walk", "jump", "eat", "sleep"]) });
    expect(play("object")).toEqual({ stages: ["new", "used", "worn"], actions: ["idle", "use"] });
    shelf.toggle();
    draw.mockClear();
    shelf.tick(pet.clock + 7);
    expect(draw).not.toHaveBeenCalled();
  } finally { pet.dispose(); }
});

test("咔咔的家允许直接滑动，长按才能拖走作品，取消手势后保留菜单", () => {
  vi.useFakeTimers();
  const {document,pet}=fixture(false,true);
  try {
    pet.life.receive({life:{action:"home",sky:"sun",food:63,energy:64,until:1234,label:"小屋"},
      local:{id:"here",revision:1,exhibits:[{id:"flower",kind:"flowers",type:"plant",at:1,remaining:0}]}});
    const shelf = (pet.life as unknown as {shelf:{toggle():void;save():void;drag?:unknown}}).shelf;
    const save = vi.spyOn(shelf,"save");
    shelf.toggle();
    const panel = document.querySelector<HTMLElement>(".pet-storage")!;
    const button = panel.querySelector<HTMLButtonElement>("button[data-id=flower]")!;
    const down = (pointerType="touch") => {
      const preventDefault = vi.fn();
      button.onpointerdown!({button:0,currentTarget:button,pointerType,pointerId:7,
        clientX:100,clientY:160,preventDefault,stopPropagation:vi.fn()} as unknown as PointerEvent);
      return preventDefault;
    };
    const fire = (name:string,clientY=110) => {
      const event=Object.assign(new document.defaultView!.Event(name,{bubbles:true,cancelable:true}),
        {pointerId:7,clientX:100,clientY,touches:[{}]});
      button.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(down()).not.toHaveBeenCalled();
    fire("pointermove");
    expect(fire("touchmove")).toBe(false);
    fire("pointercancel");
    vi.advanceTimersByTime(500);
    expect(shelf.drag).toBeFalsy();
    expect(panel.isConnected).toBe(true);
    expect(document.querySelector(".pet-piece.is-carrying")).toBeNull();
    down();
    fire("pointermove",157);
    vi.advanceTimersByTime(400);
    fire("pointermove");
    expect(fire("touchmove")).toBe(true);
    expect(document.querySelector(".pet-piece.is-carrying")).toBeTruthy();
    fire("pointercancel");
    expect(panel.isConnected).toBe(true);
    expect(panel.style.opacity).toBe("");
    expect(button.onclick).toBeTruthy();
    expect(down("mouse")).toHaveBeenCalled();
    fire("pointermove");
    expect(document.querySelector(".pet-piece.is-carrying")).toBeTruthy();
    fire("lostpointercapture");
    expect(panel.isConnected).toBe(true);
    expect(save).not.toHaveBeenCalled();
  } finally { pet.dispose();vi.useRealTimers(); }
});

test("拖放立即停在落点，刷新和旧快照不回跳，保存失败时恢复，收纳立即生效",async()=>{
  const {document,session,pet}=fixture(false,true);
  const bar=document.createElement("header");
  bar.className="workspace-header";
  session.app.append(bar);
  Object.defineProperties(bar,{clientWidth:{value:800},clientHeight:{value:42}});
  bar.getBoundingClientRect=()=>({left:0,right:800,width:800,height:42,top:0,bottom:42} as DOMRect);
  Object.assign(document,{elementFromPoint:()=>bar});
  const api=pet.life as typeof pet.life & {
    request(cmd:unknown):Promise<unknown>; resume():void;
    shelf:{refresh():void;placed:Map<string,Position>};
  };
  const snapshot=(revision:number,mount?:unknown)=>({
    life:{action:"home",sky:"sun",food:63,energy:64,until:1234,label:"小屋"},
    local:{id:"here",revision,exhibits:mount?[{id:"tree",kind:"yuleTree",type:"object",at:1,remaining:3600000,mount,moved:true}]:[]},
  });
  try {
    const original=snapshot(1,["top",250000,500000]);
    api.receive(original);
    const request=vi.spyOn(api,"request");
    vi.spyOn(api,"resume").mockImplementation(()=>{});
    const tree=document.querySelector<HTMLButtonElement>(".pet-piece")!;
    const drag=(from:number,to:number)=>{
      tree.onpointerdown!({button:0,pointerId:1,clientX:from,clientY:21,
        preventDefault:vi.fn(),stopPropagation:vi.fn()} as unknown as PointerEvent);
      for(const type of ["pointermove","pointerup"])
        tree.dispatchEvent(Object.assign(new document.defaultView!.Event(type),{pointerId:1,clientX:to,clientY:21}));
    };
    const check=(x:number)=>{
      expect(tree.isConnected).toBe(true);
      expect(tree.style.left).toBe(x+"px");
      expect(api.shelf.placed.get("tree")?.x).toBe(x);
    };
    const settle=()=>new Promise<void>(resolve=>setImmediate(resolve));
    request.mockResolvedValueOnce(snapshot(2,["top",600000,500000]));
    drag(200,480);
    check(480);
    api.receive(original);
    api.shelf.refresh();
    check(480);
    await settle();
    check(480);
    request.mockRejectedValueOnce(new Error("作品发生了变化"));
    drag(480,610);
    check(610);
    await settle();
    check(480);
    drag(480,1);
    check(480);
    expect(request).toHaveBeenCalledTimes(2);
    document.querySelector<HTMLElement>(".pet-sill")!.getBoundingClientRect=()=>
      ({left:640,right:720,width:80,height:42,top:0,bottom:42} as DOMRect);
    request.mockResolvedValueOnce(snapshot(3));
    drag(480,690);
    expect(tree.isConnected).toBe(false);
    await settle();
    expect(document.querySelector(".pet-piece")).toBeNull();
  } finally {pet.dispose()}
});

test("手动摆放不吸附到工具栏格子，保留相对坐标并避开控件和其他作品",()=>{
  const {document,session,pet}=fixture(false,true);
  try {
    const bar=document.createElement("header");
    bar.className="workspace-header";
    session.app.append(bar.cloneNode(),bar);
    let width=800,blocked=false;
    Object.defineProperties(bar,{clientWidth:{get:()=>width},clientHeight:{value:42}});
    bar.getBoundingClientRect=()=>({left:0,right:width,width,height:42,top:0,bottom:42} as DOMRect);
    const control=document.createElement("button");
    bar.append(control);
    Object.defineProperty(document,"elementFromPoint",{value:()=>blocked?control:bar});
    const {shelf}=pet.life as unknown as {shelf:{
      dropAt(x:number,y:number,id?:string):{mount:unknown}|undefined;
      refresh():void;
      placed:Map<string,Position>;
    }};
    const mount=shelf.dropAt(273,23)!.mount;
    expect(mount).toEqual(["top",341250,547619]);
    expect(shelf.dropAt(275,20)?.mount).toEqual(["top",343750,476190]);
    const item={id:"house",kind:"build",mount,remaining:6000,moved:true,at:1};
    pet.life.receive({life:{action:"home",sky:"sun",food:63,energy:64,until:1234,label:"小屋"},
      local:{id:"here",revision:1,exhibits:[item]}});
    expect(shelf.placed.get("house")).toMatchObject({x:273,y:23});
    expect(shelf.dropAt(275,20)).toBeUndefined();
    expect(shelf.dropAt(275,20,"house")).toBeDefined();
    width=600;shelf.refresh();
    expect(shelf.placed.get("house")).toMatchObject({x:205,y:23});
    blocked=true;shelf.refresh();
    expect(shelf.placed.has("house")).toBe(false);
    expect(shelf.dropAt(205,23)).toBeUndefined();
    blocked=false;shelf.refresh();
    expect(shelf.placed.get("house")).toMatchObject({x:205,y:23});
  } finally {pet.dispose()}
});

test("图片浮窗不影响前景布局、心跳更新和动画推进",()=>{
  const {document,session,pet,paint}=fixture(false,true);
  try {
    const bar=document.createElement("header");
    bar.className="workspace-header";
    session.app.append(bar);
    Object.defineProperties(bar,{clientWidth:{value:800},clientHeight:{value:42}});
    bar.getBoundingClientRect=()=>({left:0,right:800,width:800,height:42,top:0,bottom:42} as DOMRect);
    const dialog={open:false};
    let measuring=false;
    Object.assign(session,{imageDialog:dialog,imageViewer:{readWorkspace(read:()=>unknown) {
      const previous=measuring;
      measuring=true;
      try {return read()} finally {measuring=previous}
    }}});
    const modal=document.createElement("dialog");
    const hit=vi.fn(()=>dialog.open&&!measuring?modal:bar);
    Object.assign(document,{elementFromPoint:hit,elementsFromPoint:()=>[hit()]});
    const shelf=(pet.life as unknown as {shelf:{
      refresh(survey?:boolean):void;tick(t:number):void;
      placed:Map<string,Position>;buttons:Map<string,HTMLElement>;
    }}).shelf;
    const data=(revision:number,x:number)=>({
      life:{action:"home",sky:"sun",food:63,energy:64,until:1234,label:"小屋"},
      local:{id:"here",revision,exhibits:[{
        id:"house",kind:"build",type:"object",at:1,remaining:60000,
        mount:["top",x,500000],moved:true,
      }]},
    });
    pet.life.receive(data(1,350000));
    const piece=shelf.buttons.get("house")!;
    expect(piece.isConnected).toBe(true);
    expect(shelf.placed.get("house")?.x).toBe(280);
    dialog.open=true;
    hit.mockClear();
    // Observers and heartbeat receipts refresh independently of the pet animation loop.
    shelf.refresh(true);
    pet.life.receive(data(2,600000));
    shelf.refresh();
    shelf.tick(1);
    expect(hit).toHaveBeenCalled();
    expect(piece.isConnected).toBe(true);
    expect(shelf.buttons.get("house")).toBe(piece);
    expect(shelf.placed.get("house")?.x).toBe(480);
    expect(piece.style.left).toBe("480px");
    pet.tick(1000);
    const clock=pet.clock;
    paint.mockClear();
    pet.tick(1100);
    expect(pet.clock).toBeGreaterThan(clock);
    expect(paint).toHaveBeenCalled();
    expect(measuring).toBe(false);
    dialog.open=false;
    shelf.refresh();
    expect(shelf.buttons.get("house")).toBe(piece);
  } finally {pet.dispose()}
});

test("折叠栏目时固定和自动选址的作品跟着隐藏，重新展开回到同一栏",()=>{
  const {document,session,pet}=fixture(false,true);
  try {
    const bars = ["workspace-header", "session-task-header"].map((cls,i)=>{
      const el=document.createElement("header");
      el.className=cls;
      session.app.append(el);
      Object.defineProperties(el,{clientWidth:{value:800},clientHeight:{value:42}});
      el.getBoundingClientRect=()=>({left:0,right:800,width:800,height:42,top:i*42,bottom:(i+1)*42} as DOMRect);
      return el;
    });
    const shelf=(pet.life as unknown as {shelf:{refresh():void;placed:Map<string,Position>}}).shelf;
    const exhibits=[["top",300],["tasks",700],["tasks",200]].map((mount,i)=>({
      id:String(i),kind:"grass",remaining:80000,at:1,mount,moved:i===1,
    }));
    pet.life.receive({life:{action:"home",sky:"sun",food:63,energy:64,until:1234,label:"小屋"},
      local:{id:"here",revision:1,exhibits}});
    const first=[...shelf.placed.values()].map(p=>[p.x,p.y]);
    expect(first).toHaveLength(3);
    bars[1].hidden=true;shelf.refresh();
    expect([...shelf.placed.keys()]).toEqual(["0"]);
    bars[1].hidden=false;shelf.refresh();
    expect([...shelf.placed.values()].map(p=>[p.x,p.y])).toEqual(first);
  } finally {pet.dispose()}
});
test("自动选址分散到正文、文件预览和文件树，整片菜地保留空位并随内容隐藏和恢复", () => {
  const { document, session, pet } = fixture(false, true);
  try {
    const panes = ["session-chat-body", "content-body", "file-navigation"].map((cls, i) => {
      const el = document.createElement("div");
      el.className = cls;
      session.app.append(el);
      Object.defineProperties(el, { clientWidth: { value: 240 }, clientHeight: { value: 400 } });
      el.getBoundingClientRect = () => ({
        left: i * 250, right: i * 250 + 240, width: 240, top: 100, bottom: 500, height: 400,
      } as DOMRect);
      return el;
    });
    const obstacle = document.createElement("button");
    panes[1].append(obstacle);
    let blocked = false;
    const hit = (x: number) => blocked && x > 455 ? obstacle : panes[Math.floor(x / 250)];
    Object.assign(document, { elementFromPoint: hit, elementsFromPoint: (x: number) => [hit(x)] });
    const { shelf } = pet.life as unknown as { shelf: {
      placed: Map<string, { mount: unknown[]; x: number; y: number; width: number }>;
      buttons: Map<string, HTMLElement>;
      refresh(survey?: boolean): void;
      pasture(mounts: unknown[]): { field: unknown[] | null };
      dropAt(x: number, y: number, id?: string): unknown;
    }};
    const exhibits = ["grass", "bed", "flowers"].map((kind, i) => ({
      id: kind, kind, type: "plant", remaining: 8000000, at: 5 - i, progress: 1, wear: 0,
    }));
    pet.life.receive({life:{action:"home", sky:"sun", food:63, energy:64, until:1234, label:"小屋"},
      local:{id:"here", revision:1, exhibits}});
    expect([...shelf.placed.values()].map(p => p.mount[0])).toEqual(["messages", "code", "navigation"]);
    const bed = shelf.placed.get("bed")!;
    expect(bed.width).toBeGreaterThan(90);
    expect(shelf.buttons.get("bed")!.querySelector("canvas")!.width).toBe(bed.width);
    expect(shelf.placed.get("flowers")!.width).toBe(36);
    expect(shelf.dropAt(bed.x - 50, bed.y)).toBeUndefined();
    expect(shelf.dropAt(bed.x, bed.y, "bed")).toBeDefined();
    const files=document.createElement("workspace-files"), pane=document.createElement("aside");
    pane.className="file-explorer";
    session.app.append(files);
    files.append(pane);
    pane.append(panes[2]);
    Object.assign(session.app,{filesPanel:files});
    Object.assign(files,{explorerPane:pane,navigation:panes[2]});
    files.getBoundingClientRect=()=>({left:250,right:740,top:100,bottom:500,width:490,height:400} as DOMRect);
    pane.getBoundingClientRect=()=>({left:740,right:1140,top:100,bottom:500,width:400,height:400} as DOMRect);
    const flowers=shelf.placed.get("flowers")!;
    files.setAttribute("data-explorer-preview","");
    shelf.refresh(true);
    expect([...shelf.placed.keys()]).toEqual(["grass"]);
    expect(shelf.dropAt(bed.x,bed.y,"bed")).toBeUndefined();
    files.removeAttribute("data-explorer-preview");
    shelf.refresh();
    expect(shelf.placed.get("bed")?.mount).toEqual(bed.mount);
    expect(shelf.placed.get("flowers")?.mount).toEqual(flowers.mount);
    blocked = true;
    shelf.refresh();
    expect(shelf.placed.has("bed")).toBe(false);
    expect(shelf.dropAt(bed.x, bed.y, "bed")).toBeUndefined();
    blocked = false;
    shelf.refresh();
    expect(shelf.placed.get("bed")?.mount).toEqual(bed.mount);
    panes[1].scrollTop = 400;
    shelf.refresh();
    expect(shelf.placed.has("bed")).toBe(false);
    panes[1].scrollTop = 0;
    panes[1].hidden = true;
    shelf.refresh();
    expect(shelf.placed.has("bed")).toBe(false);
    panes[1].hidden = false;
    shelf.refresh(true);
    expect(shelf.placed.get("bed")?.mount).toEqual(bed.mount);
    expect(shelf.pasture([]).field).toBeTruthy();
  } finally { pet.dispose(); }
});

test("探险到站才回报，打断后重走，缺失地形会换路，跨城暂停",async()=>{
  const {pet,session}=fixture(false,true);
  try {
    await Promise.resolve();
    pet.tick(100);
    const status=(index:number,here="here")=>pet.life.receive({life:{
      action:"play",food:65,energy:65,label:"短途旅行",until:1000,
      world:{here},outing:{calls:["pack","files","sketch","return"],index,until:1000,label:"上路"},
    }});
    status(0);
    pet.explore();
    expect(pet.show?.name).toBe("pack");
    pet.settings();
    expect(pet.show).toBeFalsy();
    expect(session.fetch).not.toHaveBeenCalledWith("/pet",expect.objectContaining({body:expect.objectContaining({op:"step"})}));
    pet.closeMenu();
    status(0);
    pet.explore();
    expect(pet.show?.name).toBe("pack");
    pet.clock=pet.show!.start+pet.show!.duration;
    pet.tick(300);
    await new Promise(resolve=>setTimeout(resolve,0));
    expect(session.fetch).toHaveBeenCalledWith("/pet",expect.objectContaining({body:expect.objectContaining({op:"step",index:0,actual:"pack"})}));
    status(1,"elsewhere");
    pet.explore();
    expect(pet.show).toBeFalsy();
    status(1);
    pet.explore();
    expect(pet.show?.name).toBe("scout");
    expect(pet.show?.script.steps.some(s=>["grapple","hop","spring","walk","run","skate","ferry"].includes(s.id))).toBe(true);
  } finally {pet.dispose()}
});

test.each(["pointermove","pointerdown","keydown","touchstart","wheel"])("采集后保留原节点和淡影，%s 恢复所有图标和文字", async event => {
  const { pet, document, session, window } = fixture(false, true);
  try {
    await Promise.resolve();
    const imprints = (pet.life as unknown as { imprints: { take(show: unknown): { undo(): void } } }).imprints;
    const tool = document.createElement("button");
    tool.innerHTML = "<svg></svg>";
    Object.assign(tool, { matches: () => false });
    const paragraph = document.createElement("p");
    paragraph.textContent = "123";
    session.chat.append(tool, paragraph);
    const highlights = new Map<string, Set<unknown>>();
    Object.assign(window, { CSS: { highlights }, Highlight: Set });
    const word = { node:paragraph.firstChild, span:{}, parts:[{segment:"123"}] };
    imprints.take({plan:{tool}});
    imprints.take({plan:{word}});
    expect(tool.hasAttribute("data-kaka-imprint")).toBe(true);
    expect(highlights.get("kaka-imprint")?.size).toBe(1);
    expect(tool.disabled).toBe(false);
    tool.dispatchEvent(new document.defaultView!.Event(event, { bubbles: true }));
    expect(tool.hasAttribute("data-kaka-imprint")).toBe(false);
    expect(highlights.size).toBe(0);
    expect(paragraph.firstChild).toBe(word.node);
    expect(paragraph.textContent).toBe("123");
  } finally {
    pet.dispose();
  }
});

test.each(["中文", "A", "icon", "changed", "skipped"])("探矿挥锤只临时敲开实际目标，未命中不提交 · %s", async kind => {
  const { pet, line, session, document, highlights } = textFixture(true);
  const icon = kind === "icon", cancel = vi.fn();
  const type = icon ? "icon" : "text";
  try {
    await Promise.resolve();
    if (icon) {
      const svg = document.createElement("svg");
      line.replaceChildren(svg);
      Object.assign(svg, {
        matches: () => false, animate: () => ({ cancel }),
        getBoundingClientRect: () => ({ ...line.getBoundingClientRect(), right:278, width:18 }),
      });
    } else line.textContent = kind;
    const original = line.firstChild;
    pet.tick(100);
    const life = { action: "duty", sky: "sun", food: 72, energy: 81, until: 4000 };
    const local = { id: "here", revision: 4, exhibits: [] };
    pet.life.receive({ life, local });
    const terrain = (pet.life as unknown as {terrain:{ measure(force:boolean):boolean; encode():unknown }}).terrain;
    terrain.measure(true);
    const trail = scene.parse(terrain.encode()).objects.find(o => o[2] === type)![0];
    const job = { op:"shift", kind:"stone", step:1, phase:0, total:18, trail, city:"here", revision:4,
      prospect: { type, found:true } };
    pet.life.receive({ life, local, cue: {id:"probe",index:0,op:"shift",job,label:"寻找矿脉"} });
    pet.explore();
    const show = pet.show!;
    const swing = show.script.steps.find(step => step.id === (icon ? "strikeIcon" : "strikeText"))!;
    expect(show.script.steps.some(step => step.id === "production")).toBe(false);
    const frame = (t:number) => show.sample({ clock:show.start + swing.start + t * swing.duration });
    if (kind !== "skipped") {
      expect(frame(.2)).toBeTruthy();
      expect(icon ? !!document.querySelector("[data-pet-prop]") : highlights.has("workspace-pet-letters")).toBe(true);
      expect(frame(.46)).toBeTruthy();
      expect(frame(.73)).toBeTruthy();
      expect(line.firstChild).toBe(original);
    }
    if (kind === "changed") line.textContent = "替换";
    pet.clock = show.start + show.duration + .01;
    pet.tick(150);
    const ok = !["skipped", "changed"].includes(kind);
    expect(session.fetch).toHaveBeenCalledWith("/pet", expect.objectContaining({
      body: expect.objectContaining({ op:"played", id:"probe", ok, struck: ok ? trail : undefined }),
    }));
    expect(highlights.has("workspace-pet-letters")).toBe(false);
    expect(document.querySelector("[data-pet-prop]")).toBeNull();
    if (icon) expect(cancel).toHaveBeenCalledOnce();
  } finally {
    pet.dispose();
  }
});

test("进入清点时收起旧动画，待执行的指令和手动点播都不能抢占清点", async () => {
  const { pet } = fixture(false, true);
  try {
    await Promise.resolve();
    pet.tick(100);
    const life = { action: "duty", sky: "sun", food: 72, energy: 81, until: 4000 };
    pet.life.receive({ life });
    pet.startShow("balloon");
    expect(pet.show).toBeTruthy();
    const cue = { id: "old", index: 0, op: "sow", job: { op: "sow" }, label: "播种" };
    pet.life.receive({ life: { ...life, action: "work" }, cue });
    expect(pet.show).toBeFalsy();
    pet.explore();
    pet.startShow("tree");
    expect(pet.show).toBeFalsy();
    pet.life.receive({ life });
    pet.startShow("balloon");
    expect(pet.show).toBeTruthy();
  } finally {
    pet.dispose();
  }
});

test("采石要在真实落脚点连续工作，地形消失就停止且不结算", async () => {
  const { pet, session } = fixture(false, true);
  try {
    await Promise.resolve();
    pet.tick(100);
    let visible = true;
    const row = { a: 80, b: 220, ref: () => ({ read: () => visible ? { x: 150, y: 180, size: 34 } : null }) };
    const terrain = (pet.life as unknown as { terrain: object }).terrain;
    Object.assign(terrain, { find: () => ({ read: () => ({ left: 80, top: 196, width: 140 }), row }) });
    const job = { op: "shift", kind: "stone", step: 7, phase: 1, total: 18, trail: 1, city: "here", revision: 4 };
    const cue = { id: "mine", index: 0, op: "shift", job, label: "林间木屋 · 开凿矿石 7/18" };
    pet.life.receive({
      life: { action: "duty", sky: "sun", food: 72, energy: 81, until: 4000 },
      local: { id: "here", revision: 4, exhibits: [] },
      cue,
    });
    pet.explore();
    const show = pet.show!;
    const rounds = show.script.steps.filter((step) => step.id === "production");
    expect(rounds).toHaveLength(3);
    expect(show.duration).toBeGreaterThan(31);
    const pose = { clock: show.start + rounds[1].start + 3 };
    expect(show.sample(pose)).toBeTruthy();
    expect(pose).toMatchObject({ act: "push" });
    visible = false;
    pet.clock = pose.clock;
    pet.tick(140);
    expect(pet.show).toBeFalsy();
    expect(session.fetch).toHaveBeenCalledWith("/pet", expect.objectContaining({
      body: expect.objectContaining({ op: "played", id: "mine", ok: false }),
    }));
  } finally {
    pet.dispose();
  }
});

test.each(["trail", "fruit", "young", "removed", "covered", "stored", "receipt"])(
  "伐木必须持续对准一棵成熟可见的松树，失去目标不结算 · %s", async change => {
    const { pet, document, session } = fixture(false, true);
    try {
      await Promise.resolve();
      const bar = document.createElement("header");
      bar.className = "workspace-header";
      session.app.append(bar);
      Object.defineProperties(bar, { clientWidth: { value: 800 }, clientHeight: { value: 42 } });
      bar.getBoundingClientRect = () => ({ left: 0, right: 800, width: 800, height: 42, top: 0, bottom: 42 } as DOMRect);
      const life = { action: "duty", sky: "sun", food: 72, energy: 81, until: 4000 };
      const plant = "c".repeat(24);
      const tree = { id: plant, kind: change === "fruit" ? "plant" : "pine", type: "plant", ready: change !== "young",
        progress: change === "young" ? 0.6 : 1, wear: 0, at: 1, remaining: 7200000, mount: ["top", 650] };
      const local = { id: "here", revision: 4, exhibits: [tree] };
      const job = { op: "shift", kind: "wood", step: 15, phase: 2, total: 15, city: "here", revision: 4,
        ...(change === "trail" ? { trail: 1 } : { plant }) };
      const cue = { id: "timber", index: 0, op: "shift", job, label: "伐木" };
      pet.tick(100);
      pet.life.receive({ life, local, cue });
      const button = document.querySelector(".pet-piece")!;
      Object.assign(button, { matches: () => false });
      let covered = false;
      Object.assign(document, { elementFromPoint: () => covered ? session.chat : button });
      pet.explore();
      if (!["trail", "young", "fruit"].includes(change)) {
        const show = pet.show!;
        expect(show.script.steps.at(-1)?.id).toBe("packGoods");
        const step = show.script.steps.find(s => s.id === "production")!;
        const pose = { clock: show.start + step.start + 3 };
        const position = show.sample(pose)!;
        expect(position.x + 32).toBeCloseTo(parseFloat((button as HTMLElement).style.left));
        expect(pose).toMatchObject({ act: "push", faceLeft: false });
        if (change === "removed") button.remove();
        if (change === "stored") pet.life.receive({ life, local: { ...local, revision: 5, exhibits: [] } });
        if (change === "covered" || change === "receipt") covered = true;
        if (change === "receipt") {
          await (pet.life as unknown as { report(cue: unknown, ok: boolean): Promise<void> }).report(cue, true);
        } else {
          pet.clock = pose.clock;
          pet.tick(140);
        }
      }
      if (change !== "receipt") expect(pet.show).toBeFalsy();
      expect(session.fetch).toHaveBeenCalledWith("/pet", expect.objectContaining({
        body: expect.objectContaining({ op: "played", id: "timber", ok: false }),
      }));
    } finally { pet.dispose(); }
  },
);

test("工序脚本在同一株幼苗分三次浇水，目标消失时收工也不能提交成功", async () => {
  const {pet,document,session}=fixture(false,true);
  try {
    await Promise.resolve();
    const bar=document.createElement("header");
    bar.className="workspace-header";
    session.app.append(bar);
    Object.defineProperties(bar,{clientWidth:{value:800},clientHeight:{value:42}});
    bar.getBoundingClientRect=()=>({left:0,right:800,width:800,height:42,top:0,bottom:42} as DOMRect);
    const plant="c".repeat(24);
    const life={action:"home",sky:"sun",food:72,energy:81,until:4000};
    const local={id:"here",revision:4,exhibits:[{id:plant,type:"plant",kind:"bloom",progress:.6,wear:0,at:1,remaining:7200000,mount:["top",650]}]};
    const cue={id:"water",index:0,op:"water",label:"给花浇水",steps:fieldSteps("water"),
      job:{plant,op:"water",kind:"bloom",city:"here",revision:4}};
    pet.tick(100);
    pet.life.receive({life,local,cue});
    const button=document.querySelector(".pet-piece")!;
    Object.assign(button,{matches:()=>false});
    pet.explore();
    const show=pet.show!;
    expect(show.duration).toBeGreaterThan(20);
    expect(show.duration).toBeLessThan(90);
    const work=show.script.steps.filter(x=>x.id==="fieldWork");
    expect(work).toHaveLength(7);
    for (const step of work.slice(2,5)) {
      const pose={clock:show.start+step.start+step.duration*.5};
      expect(show.sample(pose)).toBeTruthy();
      expect(pose).toMatchObject({act:"watering"});
    }
    button.remove();
    pet.clock=show.start+show.duration;
    pet.tick(140);
    expect(session.fetch).toHaveBeenCalledWith("/pet", expect.objectContaining({
      body:expect.objectContaining({op:"played",id:"water",ok:false}),
    }));
  } finally {pet.dispose();}
});

test.each(["removed","covered","moved","missing","faded"])("咔咔只朝任务指定的可见花盆浇水，失去目标时不结算 · %s", async (change) => {
  const {pet,document,session}=fixture(false,true);
  try {
    await Promise.resolve();
    const bar=document.createElement("header");
    bar.className="workspace-header";
    session.app.append(bar);
    Object.defineProperties(bar,{clientWidth:{value:800},clientHeight:{value:42}});
    bar.getBoundingClientRect=()=>({left:0,right:800,width:800,height:42,top:0,bottom:42} as DOMRect);
    const life={action:"home",sky:"sun",food:72,energy:81,until:4000};
    const plant="c".repeat(24);
    const bloom={id:plant,type:"plant",kind:"bloom",progress:.6,wear:0,at:1,remaining:7200000,mount:["top",650]};
    const local={id:"here",revision:4,exhibits:[bloom]};
    const cue={id:"water",index:0,op:"water",label:"给花浇水",plant:change==="missing"?"lost":plant};
    pet.tick(100);
    pet.life.receive({life,local,cue});
    const button=document.querySelector(".pet-piece")!;
    Object.assign(button,{matches:()=>false});
    pet.explore();
    if (change!=="missing") {
      const show=pet.show!;
      const step=show.script.steps.at(-1)!;
      expect(step.id).toBe("waterPlot");
      const dots=vi.fn();
      Object.assign(show,{dot:dots});
      const pose={clock:show.start+step.start+step.duration*.5};
      const position=show.sample(pose)!;
      expect(pose).toMatchObject({act:"watering",faceLeft:false});
      expect(dots.mock.calls.length).toBeGreaterThan(2);
      for(const [x,y] of dots.mock.calls) {
        expect(x).toBeGreaterThan(position.x+8);
        expect(x).toBeLessThanOrEqual(position.x+35);
        expect(y).toBeGreaterThan(position.y);
      }
      if(change==="covered") Object.assign(document,{elementFromPoint:()=>session.chat});
      if(change==="removed") button.remove();
      if(change==="faded") pet.life.receive({life,local:{...local,exhibits:[{...bloom,remaining:400000}]}});
      if(change==="moved") pet.life.receive({life,local:{...local,revision:5,exhibits:[{...bloom,mount:["top",400]}]}});
      pet.clock=pose.clock;
      pet.tick(140);
    }
    expect(pet.show).toBeFalsy();
    expect(session.fetch).toHaveBeenCalledWith("/pet", expect.objectContaining({
      body:expect.objectContaining({op:"played",id:"water",ok:false}),
    }));
  } finally {pet.dispose()}
});

test("咔咔到成熟菜盆采摘后把食物送到动物旁边，目标丢失则取消", async () => {
  const { pet, document, session } = fixture(false, true);
  try {
    await Promise.resolve();
    const bar = document.createElement("header");
    bar.className = "workspace-header";
    session.app.append(bar);
    Object.defineProperties(bar, { clientWidth: { value: 800 }, clientHeight: { value: 42 } });
    bar.getBoundingClientRect = () => ({left:0,right:800,width:800,height:42,top:0,bottom:42} as DOMRect);
    const animal = "a".repeat(24), plant = "b".repeat(24);
    const life = { action: "garden", sky: "sun", food: 64, energy: 71, until: 4000, label: "照料植物" };
    const exhibits = [
      { id:plant, type:"plant", kind:"bed", ready:true, progress:1, mount:["top",200] },
      { id:animal, type:"animal", kind:"rabbit", progress:1, mount:["top",800] },
    ].map(item => ({...item, at:1, wear:0, remaining:3600000}));
    const local = { id:"here", revision:2, exhibits };
    const job = {op:"feed", kind:"bed", crop:"radish", animal, plant, revision:2, city:"here"};
    const cue = {id:"meal", index:0, label:"采收蔬菜喂白兔", job};
    pet.tick(100);
    pet.life.receive({life, local, cue});
    for (const button of document.querySelectorAll(".pet-piece")) Object.assign(button, { matches: () => false });
    pet.explore();
    const steps = pet.show!.script.steps;
    expect(steps.map(s => s.id)).toContain("pickFood");
    expect(steps.at(-1)?.id).toBe("offerFood");
    expect(steps.findIndex(s=>s.id==="pickFood")).toBeLessThan(steps.length-2);
    for (const step of steps) {
      pet.clock = pet.show!.start + step.start + step.duration * 0.55;
      pet.tick(110);
    }
    pet.life.receive({life,local:{...local,exhibits:exhibits.slice(0,1)}});
    pet.tick(140);
    expect(pet.show).toBeFalsy();
    expect(session.fetch).toHaveBeenCalledWith("/pet", expect.objectContaining({
      body:expect.objectContaining({op:"played",id:"meal",ok:false}),
    }));
  } finally {pet.dispose()}
});

test("雪天的动物错开时间打盹，短暂慢走，接到投喂时醒来，放晴后恢复活动", () => {
  const {window, pet, document} = fixture();
  try {
    const {KakaPiece:piece, KakaShelf} = window as unknown as {
      KakaPiece: {
        air(life:object):object;
        state(item:object,weather:object,t:number):string;
      };
      KakaShelf: {prototype:{walk(item:object,b:HTMLElement,weather:object,t:number,dt:number):void}};
    };
    const item = {type:"animal", id:"0001", at:0, wear:0, remaining:50000, art:{}};
    const b = Object.assign(document.createElement("button"), {
      motion:{dx:0, dir:1, walking:false, hop:0, intent:{walk:1, jump:true}},
    });
    vi.spyOn(b, "matches").mockReturnValue(false);
    const shelf = {
      placed:new Map([[item.id,{x:200}]]), passing:()=>false, canWalk:()=>true, pet:{position:{x:90}},
    };
    const snow = piece.air({state:{sky:"sun"},pet:{world:{visibleSky:"snow"}}});
    const move = (weather:object,t:number) => KakaShelf.prototype.walk.call(shelf,item,b,weather,t,.1);
    expect(piece.state(item,snow,0)).toBe("打盹");
    expect(piece.state({...item,id:"0037"},snow,0)).toBe("取暖");
    let walking=0;
    for(let i=0;i<600;i++) {
      move(snow,i/10);
      if(b.motion.walking) walking++;
      expect(b.motion.hop).toBe(0);
    }
    expect(walking).toBe(80);
    expect(b.motion.dx).toBeCloseTo(48);
    const wind = piece.air({state:{sky:"sun",weather:{shelter:"wind"}},pet:{}});
    expect(piece.state(item,wind,0)).toBe("打盹");
    move(wind,52);
    expect(b.motion).toMatchObject({walking:false,hop:0});
    move({...snow,waiting:item.id},60);
    expect(b.motion).toMatchObject({walking:false,dir:-1});
    move({},61);
    expect(b.motion.walking).toBe(true);
    move({},61.3);
    expect(b.motion.hop).toBeGreaterThan(0);
  } finally {pet.dispose()}
});

test("动物能穿过作品，避开真实控件和其他动物，在空位休息", () => {
  const { window, pet, document } = fixture();
  try {
    type Motion = { dx: number; dir: number; walking: boolean };
    type Slot = { x: number; y: number; el: HTMLElement; mount: [string, number] };
    type Walk = {
      placed: Map<string, Slot>;
      slots: Slot[];
      buttons: Map<string, { motion?: Motion }>;
      canWalk(slot: Slot, dx: number, id: string): boolean;
      walk(item: object, button: HTMLElement, weather: object, t: number, dt: number): void;
    };
    const api = window as unknown as { KakaShelf: { prototype: Walk } };
    const shelf: Walk = Object.create(api.KakaShelf.prototype);
    const el = document.createElement("header");
    const at = (x: number): Slot => ({ el, x, y: 20, mount: ["top", x] });
    const origin = at(100);
    shelf.slots = [origin, at(138), at(176), at(214)];
    shelf.placed = new Map([["deer", origin], ["build", at(138)]]);
    const deer = Object.assign(document.createElement("button"), {
      motion: { dx: 0, dir: 1, walking: false },
    });
    vi.spyOn(deer, "matches").mockReturnValue(false);
    shelf.buttons = new Map<string, { motion?: Motion }>([["deer",deer],["build",{}]]);
    const item = { type: "animal", id: "deer", remaining: 50000, at: 0, wear: 0 };
    expect(shelf.canWalk(origin, 38, "deer")).toBe(true);
    expect(shelf.canWalk(origin, -30, "deer")).toBe(false);
    for (let i=0;i<17;i++) shelf.walk(item,deer,{},1,.1);
    expect(deer.classList.contains("is-passing")).toBe(true);
    expect(deer.motion.dx).toBeGreaterThan(38);
    for (let i=0;i<17;i++) shelf.walk(item,deer,{},1,.1);
    expect(deer.motion.dx).toBeGreaterThan(75);
    expect(deer.classList.contains("is-passing")).toBe(false);
    deer.motion.dx=40;
    for (let i=0;i<19;i++) shelf.walk(item,deer,{rain:true},1,.1);
    expect(deer.motion.walking).toBe(false);
    expect(deer.motion.dx).toBeLessThanOrEqual(1);
    shelf.placed.set("rabbit",at(176));
    shelf.buttons.set("rabbit",{motion:{dx:0,dir:-1,walking:false}});
    expect(shelf.canWalk(origin,76,"deer")).toBe(false);
  } finally {
    pet.dispose();
  }
});
