// Filters only see one small transparent sheet behind the sharp puppet and lettering.
(() => {
  const catalog=window.AgentBotPetBehavior;
  let sequence=0;
  function svg(parent,name,attrs) {
    const node=document.createElementNS('http://www.w3.org/2000/svg',name);
    for (const [key,value] of Object.entries(attrs)) node.setAttribute(key,String(value));
    parent.append(node);
    return node;
  }
  catalog.register('filter','merge',{build(filter) {
    svg(filter,'feGaussianBlur',{stdDeviation:2.8});
    svg(filter,'feColorMatrix',{type:'matrix',values:'1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 17 -6.8'});
  }});
  catalog.register('filter','ripple',{build(filter) {
    svg(filter,'feTurbulence',{type:'fractalNoise',baseFrequency:'.028 .052',numOctaves:2,seed:8,result:'ripples'});
    svg(filter,'feDisplacementMap',{in:'SourceGraphic',in2:'ripples',scale:14,xChannelSelector:'R',yChannelSelector:'G'});
  }});
  catalog.register('filter','lagoon',{css:'saturate(1.24) drop-shadow(0 2px 4px #0097db75)'});
  catalog.register('filter','aurora',{css:'hue-rotate(51deg) saturate(1.35) drop-shadow(0 0 5px #9570ff99)'});
  catalog.register('filter','ember',{css:'hue-rotate(144deg) brightness(1.1) drop-shadow(0 1px 4px #ff635977)'});

  function drop(c,x,y,r,color) {
    if (r<=0) return;
    c.fillStyle=color;c.beginPath();c.arc(x,y,r,0,Math.PI*2);c.fill();
  }
  class PetEffects {
    static liquid(script,colors=['lagoon','lagoon','aurora']) {
      const shape=script.choose([['merge'],['merge','ripple'],['ripple','merge']]);
      return [...shape,script.choose(colors)];
    }
    static drop=drop;
    // Break the animated surface into crests. The merge filter welds nearby drops back to the wave.
    wake(x,y,span,t,amount,dir) {
      const {min,sin,cos}=Math;
      const width=min(span,268),blue='#2388ff',aqua='#47ede4';
      this.paint(x-width/2-14,y-57,width+28,88,c=>{
        for (let d=-width/2;d<width/2;d+=3) {
          const k=amount*(1-(d*2/width)**2),v=dir*d;
          const crest=Math.exp(-((v+24)**2)/450);
          const dy=k*(sin(v*.085+t*10)*2.9+cos(v*.21+t*7)*1.3-crest*7);
          drop(c,x+d,y+dy,k*(5+crest*4),blue);
          drop(c,x+d,y+dy-k*3.2,k*(3.5+crest*3),aqua);
        }
        for (let j=0;j<12;j++) {
          const f=(j/12+t*.68)%1;
          drop(c,x-dir*(20+f*(26+j*4)),y-4*f*(1-f)*(19+j*2),amount*(5-f*2),j%2?blue:aqua);
        }
      });
    }
    constructor(canvas) {
      this.sheet=document.createElement('canvas');
      this.sheet.className='pet-filter-layer';
      this.sheet.setAttribute('aria-hidden','true');
      canvas.before(this.sheet);
      this.ctx=this.sheet.getContext('2d');
    }
    use(stack) {
      if (stack===this.stack) return;
      this.stack=stack;
      this.defs?.remove();this.defs=null;
      this.sheet.style.filter=stack.map(key=>{
        const effect=catalog.get('filter',key);
        if (effect.css) return effect.css;
        if (!this.defs) {
          this.defs=document.createElementNS('http://www.w3.org/2000/svg','svg');
          this.defs.setAttribute('width','0');this.defs.setAttribute('height','0');
          this.defs.setAttribute('aria-hidden','true');this.defs.style.position='fixed';
          this.sheet.before(this.defs);
        }
        const id='pet-effect-'+(++sequence);
        const filter=svg(this.defs,'filter',{id,x:'-8%',y:'-15%',width:'116%',height:'130%','color-interpolation-filters':'sRGB'});
        effect.build(filter);
        return 'url("#'+id+'")';
      }).join(' ');
    }
    paint(left,top,width,height,draw) {
      const x=Math.floor(left),y=Math.floor(top),w=Math.ceil(width),h=Math.ceil(height);
      const sheet=this.sheet,c=this.ctx;
      if (sheet.width!==w) sheet.width=w;
      if (sheet.height!==h) sheet.height=h;
      sheet.style.transform='translate3d('+x+'px,'+y+'px,0)';
      c.clearRect(0,0,w,h);
      c.save();c.translate(-x,-y);
      try {draw(c);} finally {c.restore();}
    }
    dispose() {this.sheet.remove();this.defs?.remove();}
  }
  window.AgentBotPetEffects=PetEffects;
})();
