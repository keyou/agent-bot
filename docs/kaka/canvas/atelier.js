// Kaka Canvas preview. The original functions are registered and called directly.
const Kaka = (() => {
  const designs = new Map(), cache = new Map();
  function path(d) {
    if (typeof d !== 'string') return d;
    if (cache.has(d)) return cache.get(d);
    const p = new Path2D(d);
    if (cache.size < 420) cache.set(d, p);
    return p;
  }
  function tools(c) {
    function paint(p, f, s, w=1) {
      if (f) { c.fillStyle=f; c.fill(p); }
      if (s && w>0) { c.strokeStyle=s; c.lineWidth=w; c.stroke(p); }
    }
    const oval=(x,y,rx,ry,fill,stroke,w,rot=0)=>{
      const p=new Path2D(); p.ellipse(x,y,rx,ry,rot,0,2*Math.PI); paint(p,fill,stroke,w);
    };
    const grad=(g,colors)=>{
      colors.forEach((color,i)=>g.addColorStop(i/Math.max(1,colors.length-1),color)); return g;
    };
    const radial=(x,y,r,...colors)=>grad(c.createRadialGradient(x,y,0,x,y,r),colors);
    return {
      oval, path,
      p:(d,f,s,w)=>paint(path(d),f,s,w),
      line:(d,s,w)=>paint(path(d),null,s,w),
      linear:(x,y,u,v,...colors)=>grad(c.createLinearGradient(x,y,u,v),colors),
      radial,
      glow:(x,y,r,color)=>oval(x,y,r,r,radial(x,y,r,color,/^#[0-9a-f]{6,8}$/i.test(color)?color.slice(0,7)+'00':'transparent')),
      at:(x,y,angle,fn,sx=1,sy=sx)=>{
        c.save(); c.translate(x,y); c.rotate(angle); c.scale(sx,sy); fn(); c.restore();
      },
      alpha:(a,fn)=>{ c.save(); c.globalAlpha*=Math.min(1,Math.max(0,a)); fn(); c.restore(); },
      clip:(d,fn)=>{ c.save(); c.clip(path(d)); fn(); c.restore(); },
      noise:i=>{ const x=Math.sin(i*27.138+2.91)*9712.15;return x-Math.floor(x); },
      smooth:(lo,hi,x)=>{const v=Math.min(1,Math.max(0,(x-lo)/(hi-lo)));return v*v*(3-2*v);},
    };
  }
  function create(type,ctx) {
    const art=designs.get(type), state={}, helpers=tools(ctx);
    let prev={}, last;
    const changes={};
    return (env,req)=>{
      const time=req.time, dt=Math.max(0,Math.min(.1,time-(last??time)));
      last=time;
      const intent={};
      const events={weather:env.sky,wind:env.wind,night:env.night,stage:req.stage,action:req.action,
        feeding:req.feeding,hover:env.hover,arrival:env.kakaPresent,kakaState:env.kakaState,
        kakaPosition:[env.kakaX,env.kakaY].join(','),terrain:env.terrain};
      for (const [k,v] of Object.entries(events)) if(prev[k]!==v) { if(k==='arrival' && !v) delete changes[k]; else changes[k]=time; }
      prev=events;
      const api={...helpers, state, dt, sense:k=>env[k],near:(kind,r)=>(env[kind+'Distance']??Infinity)<r,
        on:(event,duration,fn)=>{const u=(time-changes[event])/duration; if(u>=0 && u<=1)fn(u);},
        face:dx=>{if(dx)intent.facing=Math.sign(dx);},
        walk:dx=>{if(Number.isFinite(dx))intent.walk=Math.max(-1,Math.min(1,dx));},
        jump:()=>{intent.jump=true;}
      };
      ctx.save();ctx.lineJoin='round';ctx.lineCap='round';
      try { art.draw(ctx,env,req,api); } finally {ctx.restore();}
      return intent;
    };
  }
  return {define:design=>designs.set(design.type,design),designs,create,tools};
})();
