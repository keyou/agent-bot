// Page interactions operate on temporary visuals and live element bounds.
(() => {
  const Catalog = window.AgentBotPetBehavior;
  const { sin, cos, PI, min, max, abs } = Math,
    tau = PI * 2;
  const dark = '#153249',
    wood = '#ae6940',
    cream = '#ffe3a2',
    gold = '#ffb347',
    aqua = '#6af4dc';
  const clamp = (x, l = 0, h = 1) => max(l, min(h, x));
  const mix = (a, b, t) => a + (b - a) * t;
  const arc = (t) => 4 * t * (1 - t);
  const ramp = (x, a, b) => clamp((x - a) / (b - a));
  function draw(c, item, x, y, t, mark, scale = 1) {
    c.save();
    c.translate(x, y);
    c.scale(scale, scale);
    function stroke(pts, color, w = 2, fill) {
      c.beginPath();
      for (const [i, p] of pts.entries()) i ? c.lineTo(...p) : c.moveTo(...p);
      if (fill) {
        c.closePath();
        c.fillStyle = fill;
        c.fill();
      }
      c.strokeStyle = color;
      c.lineWidth = w;
      c.lineJoin = 'round';
      c.lineCap = 'round';
      c.stroke();
    }
    function disk(x, y, r, color) {
      c.fillStyle = color;
      c.beginPath();
      c.arc(x, y, r, 0, tau);
      c.fill();
    }
    function rect(x, y, w, h, color) {
      c.fillStyle = color;
      c.fillRect(x, y, w, h);
    }
    if (item === 'cart') {
      stroke(
        [
          [-16, -5],
          [-19, -13],
          [-9, -12],
          [-5, -9],
          [10, -9],
          [13, -14],
          [19, -10],
          [17, -5],
        ],
        dark,
        1.7,
        '#ec8056',
      );
      rect(8, -9, 9, 2, cream);
      disk(16, -10, 1.6, '#fff4af');
      for (const dx of [-11, 11]) {
        disk(dx, -4, 5, dark);
        disk(dx, -4, 3, '#9cbad5');
        disk(dx + 1.6 * cos(t * 11), -4 + 1.6 * sin(t * 11), 1.2, dark);
      }
    } else if (item === 'farm' || item === 'swing') {
      rect(-11,-18,22,15,'#b7493e');
      for (let j=-9;j<=9;j+=3) rect(j,-16,1,13,'#e7794d');
      stroke([[-14,-16],[-9,-24],[0,-28],[9,-24],[14,-16]],dark,1.3,'#d95746');
      stroke([[-12,-15],[-8,-22],[0,-26],[8,-22],[12,-15]],cream,1.5);
      rect(-3,-21,6,5,cream);
      rect(-2,-20,4,3,'#583542');
      rect(-5,-13,10,10,cream);
      rect(-4,-12,8,9,'#864032');
      for (const d of [-1,1]) {
        stroke([[d*4,-12],[-d*4,-3]],cream,1.2);
        rect(d*11-4,-6,8,5,'#f7bb4d');
        rect(d*11,-6,1,5,wood);
      }
      stroke([[-13,-1],[14,-1]],'#8db849',2.2);
    } else if (item === 'factory') {
      rect(7,-25,5,16,'#587a93');
      rect(6,-26,7,3,'#f48353');
      for (let i=0;i<2;i++) {
        const x=-14+i*12;
        stroke([[x,-10],[x+10,-19],[x+12,-19],[x+12,-10]],dark,1.3,'#60adbc');
      }
      rect(-14,-12,28,12,'#437183');
      for (let i=0;i<3;i++) rect(-12+i*4,-10,3,5,'#ffcf78');
      cog(c,6,-8,t,7);
    } else if (item === 'pump' || item === 'bridge') {
      stroke([[-7,-1],[0,-15],[7,-1]],wood,3);
      stroke([[-16,-1],[16,-1]],'#54bbe1',3);
      stroke([[14,-3],[14,-23],[4,-23],[4,-21]],'#7e979c',3);
      disk(4,-20+(t*13)%10,1.5,'#a7efff');
      c.translate(-2,-12);
      c.rotate(t*.82);
      disk(0,0,11,wood);
      disk(0,0,9,'#64c9dc');
      for (let i=0;i<8;i++) {
        c.rotate(PI/4);
        rect(-1,-11,2,11,wood);
        rect(-3,-12,6,3,'#ffb760');
      }
      disk(0,0,3,cream);
    } else if (item === 'mill') {
      stroke(
        [
          [-7, 0],
          [-4, -20],
          [4, -20],
          [7, 0],
        ],
        wood,
        1.6,
        cream,
      );
      rect(-2, -6, 4, 6, wood);
      c.translate(0, -20);
      c.rotate(t * 0.85);
      for (let i = 0; i < 4; i++) {
        c.rotate(PI / 2);
        stroke(
          [
            [0, 0],
            [0, -13],
            [4, -12],
            [3, -5],
          ],
          dark,
          1,
          i % 2 ? '#f5ae67' : '#a0e4cd',
        );
      }
      disk(0, 0, 2.4, wood);
    } else if (item === 'lantern') {
      stroke(
        [
          [-6, 0],
          [-6, -20],
          [-2, -24],
          [4, -21],
          [4, -15],
        ],
        wood,
      );
      c.shadowBlur = 10 + 4 * sin(t * 2);
      c.shadowColor = gold;
      rect(0, -16, 8, 11, cream);
      c.shadowBlur = 0;
      rect(-1, -17, 10, 2, wood);
      rect(-1, -7, 10, 2, wood);
    } else if (item === 'tent') {
      stroke(
        [
          [-15, 0],
          [0, -20],
          [17, 0],
        ],
        wood,
        1.7,
        '#fabe73',
      );
      stroke(
        [
          [-10, 0],
          [0, -16],
          [5, 0],
        ],
        wood,
        1.1,
        dark,
      );
      disk(8, -6, 1.8, gold);
    } else {
      const age = mark?.growth?.light ?? (mark ? clamp((Date.now() - mark.at) / 3600000, 0, 24) : 0);
      const dry = mark?.growth?.water === 0;
      const seed = mark?.anchor ?? mark?.slot ?? 0;
      const height = 7 + min(13, age * 2 + (mark?.watered ? 3 : 0)) + (mark?.watered ? seed % 6 : 0),
        dx = (dry ? 5 : 1.6) * sin(t * 1.7 + (seed % 17));
      disk(0, -1, 3.4, '#705139');
      stroke(
        [
          [0, 0],
          [dx, -height],
        ],
        '#33885e',
        2.2,
      );
      stroke(
        [
          [-5, -7],
          [0, -3],
          [5, -6],
        ],
        dry ? '#cca160' : '#76c14f',
        3.2,
      );
      if (height > 12) {
        const colors = ['#ff7699', '#ffc64d', '#af92fd', '#ff9461'];
        disk(dx, -height, 7.4, '#913d61');
        for (let j = 0; j < 6; j++)
          disk(dx + cos((tau * j) / 6) * 4, -height + sin((tau * j) / 6) * 4, 3.2, colors[seed % 4]);
        disk(dx, -height, 3.5, '#984a38');
        disk(dx, -height - 0.5, 2.7, '#fff2a5');
      }
    }
    c.restore();
  }
  window.KakaProps = { draw };
  function part(c, kind, x, y, k, spin) {
    c.save();
    c.translate(x, y);
    c.scale(k, k);
    c.rotate(spin);
    c.lineCap = c.lineJoin = 'round';
    c.beginPath();
    c.arc(0, 0, 10, 0, tau);
    c.fillStyle = dark;
    c.fill();
    c.strokeStyle = cream;
    c.lineWidth = 1.5;
    c.stroke();
    c.beginPath();
    if (kind === 'wheel') {
      c.arc(0, 0, 6, 0, tau);
      for (let i = 0; i < 3; i++) {
        c.moveTo(0, 0);
        c.lineTo(6 * cos((i * tau) / 3), 6 * sin((i * tau) / 3));
      }
    } else if (kind === 'cord') {
      for (const dx of [-3, 0, 3]) {
        c.moveTo(dx + 3, 0);
        c.ellipse(dx, 0, 3, 5, 0, 0, tau);
      }
    } else if (kind === 'hook') {
      c.moveTo(-3, -6);
      c.lineTo(1, -6);
      c.lineTo(1, 2);
      c.arc(-2, 2, 3, 0, PI);
    } else if (kind === 'light') {
      for (let i = 0; i < 8; i++) {
        const a = (tau * i) / 8,
          r = i % 2 ? 2 : 7;
        c.lineTo(r * cos(a), r * sin(a));
      }
      c.closePath();
      c.fillStyle = gold;
      c.fill();
    } else {
      c.rotate(-0.74);
      const h = kind === 'rod' ? 1 : 3;
      c.rect(-6, -h, 12, 2 * h);
      c.fillStyle = wood;
      c.fill();
    }
    c.stroke();
    c.restore();
  }
  function approach(o, op) {
    const r = o.read();
    if (!r) return;
    const upper = o.type === 'input',
      rail = o.type === 'rail' || o.type === 'scroll';
    const direction = r.left + r.width / 2 > window.innerWidth / 2 ? 1 : -1;
    if (o.row) return o.row.ref(op === 'ride' ? o.row.a + 13 : o.row.b - 34);
    return {
      kind: 'workbench',
      el: o.el,
      read() {
        const r = o.read();
        if (!r) return null;
        const size = 36;
        const x = upper
          ? r.left + r.width * 0.32
          : rail
            ? r.left - direction * 18
            : r.left + r.width * 0.5 - direction * 32;
        const y = upper
          ? r.top - 16
          : rail
            ? r.top + r.height * 0.55
            : op === 'bump'
              ? r.bottom + 48
              : r.top + r.height * 0.5 - 8;
        return { x: clamp(x, 20, window.innerWidth - 20), y: clamp(y, 20, window.innerHeight - 21), size };
      },
    };
  }
  function tool(scene, cue, o, r, a, u, p) {
    const cx = r.left + r.width / 2,
      cy = r.top + r.height / 2;
    const dir = cx >= a.x ? 1 : -1,
      t = sin(PI * u),
      k = ramp(u, 0, 0.2) * ramp(u, 1, 0.82);
    p.faceLeft = dir < 0;
    p.lookX = 0.85;
    p.act = 'push';
    p.hands = 1;
    let x = cx,
      y = cy,
      angle = 0,
      scale = 1;
    const center = clamp(cx, 22, scene.w - 22);
    const room = center > scene.w / 2 ? -1 : 1;
    switch (cue.op) {
      case 'push':
        x += dir * t * min(38, dir > 0 ? scene.w - cx - 12 : cx - 12);
        p.lean = 0.26 * t;
        break;
      case 'twirl':
        angle = u * tau * 3;
        x = mix(cx, a.x + dir * 12, k);
        y = mix(cy, a.y - 24, k);
        p.act = 'salute';
        break;
      case 'roll':
        x += room * 95 * t;
        angle = room * 10 * t;
        p.step = sin(u * 25);
        p.stride = 0.8;
        break;
      case 'stretch':
        scale = 1 + 0.5 * sin(PI * u * 5) * t;
        angle = sin(u * 30) * 0.13 * t;
        break;
      case 'bounce':
        scale = 1 - 0.26 * abs(sin(u * PI * 3)) * t;
        break;
      case 'take': {
        const lift = ramp(u, .15, .9);
        x = mix(cx, a.x - dir*a.size*.25, lift);
        y = mix(cy, a.y + a.size*.25, lift) - 16*arc(lift);
        scale = 1 - lift;
        p.act = 'carry';
        break;
      }
      default:
        x = mix(cx, a.x + dir * 9, k);
        y = mix(cy, a.y, k);
        scale = 1 - k * 0.5;
        p.act = 'box';
    }
    paintProp(scene, o, x, y, angle, scale);
    if (cue.op === 'take') return a;
    return { ...a, x: cue.op === 'roll' ? a.x + room * t * 76 : a.x + (x - cx) * 0.42 };
  }
  const atom = (key, fn, props = {}) => Catalog.register('atom', key, { cost: 0.008, render: fn, ...props });
  function cog(c,x,y,t,r) {
    c.save();
    c.translate(x,y);
    c.rotate(t);
    c.fillStyle=gold;
    for (let i=0;i<8;i++) {
      c.rotate(PI/4);
      c.fillRect(-r*.21,-r,r*.42,r*.5);
    }
    c.beginPath();c.arc(0,0,r*.76,0,tau);c.fill();
    c.fillStyle=dark;c.beginPath();c.arc(0,0,r*.35,0,tau);c.fill();
    c.restore();
  }
  function produce(scene, x, y, scale, item = scene.plan.cue.job) {
    const { kind, crop } = item;
    const c = scene.ctx;
    c.save();
    c.translate(x, y);
    c.scale(scale, scale);
    if (kind === 'seed') {
      scene.path([[-4,-6],[4,-6],[3,-3],[9,6,-9,6,-3,-3],[-4,-6]], '#975b2c', 1, '#ffca71');
      scene.path([[-3,-3],[3,-3]], '#bc632c', 1.6);
      scene.dot(0,1,1.7,2.2,'#599648');
    } else if (kind === 'gear') {
      cog(c,0,0,0,7);
    } else if (kind === 'fodder') {
      scene.path([[-5,-4],[5,-4],[6,5],[-6,5],[-5,-4]],wood,1,'#f4bd64');
      scene.dot(0,0,2.7,2.7,'#699249');
    } else if (kind === 'wood' || kind === 'board' || item.op === 'build') {
      for (const y of [-3, 2]) {
        scene.path([[-5,y],[5,y]], '#a2643e', 5);
        scene.dot(5,y,2,2,'#ffcc87','#84462a',.6);
      }
      scene.path([[0,-5],[0,5]], gold, 1.5);
    } else if (kind === 'stone') {
      scene.path([[-6,3],[-4,-3],[0,-5],[4,-3],[6,2],[2,4],[-6,3]], '#45536a', 1, '#96a9bb');
      scene.path([[-3,-2],[0,-4],[3,-2]], '#dceeff', 1.4);
    } else if (kind === 'grass' || kind === 'herb') {
      for (let i = -2; i <= 2; i++)
        scene.path([[0, 5], [i * 1.5, -4, i * 3, -6 + abs(i)]], i % 2 ? '#5db956' : '#c4ee76', 2);
      scene.path([[-2, 2], [2, 2]], gold, 2);
      if (kind === 'herb') for (const x of [-3,0,3]) scene.dot(x, -6+abs(x)*.6, 2,2, '#ff91b8');
    } else {
      const color = crop === 'pumpkin' ? '#ffb63c' : crop === 'radish' ? '#ff7492' : '#ff6455';
      if (crop === 'radish') scene.path([[0, 2], [0, 6, 3, 7]], '#fff8db', 1.6);
      scene.dot(0, 0, 4.6, 4.4, color, '#874241', 0.75);
      scene.dot(-1.6, -1.8, 1.2, 0.8, '#fff8c2');
      scene.path([[0, -3], [0, -7, 4, -6]], '#9ae55d', 2.1);
    }
    c.restore();
  }
  // Replay the completed furrows while working the next one. The live target
  // must still exist, including on the last frame before the server receipt.
  atom('fieldWork', (scene, { a, p, u, step }) => {
    const { plot, cue } = scene.plan, soil = plot.target();
    if (!soil) return null;
    const { op, unit } = step, d = plot.dir, bed = cue.job.op === 'sow';
    const stride = bed ? min(17, (soil.width || 30) / 3) : 4;
    const row = unit || (op === 'tidy' || step.review ? 4 : 0);
    const x = soil.x + (row-2)*stride*d, y = soil.y + 10;
    const hand = a.x+d*13;
    p.act = op === 'inspect' ? 'lens' : 'carry';
    p.faceLeft = d < 0;
    p.lookX = d;
    p.lookY = .75;
    p.lean = d * (.06 + .11*arc(u));
    if (bed) for (let i=1; i<=3; i++) {
      const xx = soil.x+(i-2)*stride*d;
      if (i>row) break;
      const dug = i===row && op==='dig' ? ramp(u,0,.8) : 1;
      scene.dot(xx,y,stride*.61*dug,3*dug,i<row?'#794833':'#b87147');
      if (i<row || op==='water') for (const side of [-1,1]) {
        const height = i<row ? 1 : ramp(u,.5,1);
        scene.path([[xx,y],[xx,y-5*height,xx+side*4*height,y-6*height]],'#97dc70',2.2);
      }
    }
    if (op==='dig') {
      const tip = y-9+10*abs(sin(u*PI*3));
      scene.path([[hand,a.y+2],[x,tip]],wood,2.5);
      scene.path([[x-3,tip-1],[x+3,tip+1]],'#e4f8fe',3);
    } else if (op==='sow') {
      for (let i=0; i<3; i++) {
        const t = ramp(u,.18*i,.52+.18*i);
        scene.dot(mix(hand,x+i*2-2,t),mix(a.y+4,y,t)-10*arc(t),1.5,1.1,cream);
      }
    } else if (op==='water') return scene.water(a,p,x,y,u);
    else if (op==='pick') {
      const t=ramp(u,.16,.85);
      produce(scene,mix(x,hand,t),mix(y-10,a.y+4,t)-14*arc(t),min(1,u*6,6*(1-u)));
    } else if (op==='tidy' || op==='fetch') {
      const t=op==='tidy' ? u : 1-u;
      scene.path([[hand,a.y+8],[hand+d*6,a.y-8+15*t]],cream,2);
      scene.dot(hand+d*6,a.y-8+15*t,3,2,'#83caea');
      scene.path([[hand-5,a.y+8],[hand+5,a.y+8]],wood,6);
    }
    return a;
  });
  atom('sowPlot', (scene, { a, p, u }) => {
    const { plot } = scene.plan, soil = plot.target();
    if (!soil) return null;
    p.act = 'carry';
    p.faceLeft = plot.dir < 0;
    p.lookX = plot.dir;
    p.lookY = 0.6;
    p.lean = plot.dir * 0.13 * arc(u);
    const x = soil.x, y = soil.y + 10;
    const field = soil.width > 36;
    const step = field ? soil.width / 5 : 5;
    const edge = field ? 2 : 1;
    scene.dot(x, y, (field ? soil.width / 2 - 2 : 10) * ramp(u, 0, 0.24), 3, '#a26b43');
    for (let i = -edge; i <= edge; i++) {
      const dx = x + i * step;
      const k = ramp(u, 0.17 + i * 0.05, 0.42 + i * 0.05);
      if (k < 1) scene.dot(mix(a.x + plot.dir * 13, dx, k), a.y + k * 11 - 8 * arc(k), 1.7, 1.2, cream);
      const h = ramp(u, 0.72 + i * 0.04, 1);
      if (h && (field || !i)) for (const d of [-1, 1])
        scene.path([[dx, y], [dx, y - 6 * h, dx + d * 5 * h, y - 6 * h]], '#9ee470', 2.5);
    }
    return u<0.48 ? a : scene.water(a,p,x,y,(u-0.48)/0.52);
  });
  atom('waterPlot', (scene, { a, p, u }) => {
    const plant = scene.plan.plot.target();
    return plant && scene.water(a, p, plant.x, plant.y + 10, u);
  });
  atom('packGoods', (scene, { a, p, u }) => {
    const { plot, cue } = scene.plan, source = plot.target();
    if (!source) return null;
    const t = ramp(u,.12,.88);
    p.act = 'carry';
    p.faceLeft = plot.dir < 0;
    p.lean = plot.dir*.16*arc(t);
    const raw = cue.job.trail !== undefined || cue.job.kind === 'wood';
    produce(scene, mix(source.x,a.x-plot.dir*9,t),
      mix(source.y+(raw ? 9 : 0),a.y+9,t)-18*arc(t),ramp(u,0,.25)*ramp(u,.94,.68));
    return a;
  });
  // The exact icon or word never leaves this browser. On another page the
  // same parcel has a material illustration instead.
  atom('unload', (scene, { a, p, step, u }) => {
    const { plot } = scene.plan, door = plot.target();
    if (!door) return null;
    const { item, remaining } = step;
    const image = scene.script.stage.pet.life.imprints.pictures.get(item.at);
    const t = ramp(u,.1,.84), d = plot.dir;
    p.load = remaining - Number(u > .7);
    p.faceLeft = d < 0;
    p.act = 'push';
    p.hands = 1;
    p.lookX = d;
    p.lean = d*.19*arc(t);
    const x = mix(a.x+d*10,door.x,t), y = mix(a.y+6,door.y,t)-13*arc(t);
    const scale = ramp(u,0,.22)*ramp(u,.86,.65);
    if (scene.parcel !== step) {
      scene.giveBack();
      scene.parcel = step;
      if (image?.svg) {
        const icon = scene.copy = image.svg.cloneNode(true);
        icon.removeAttribute('id');
        icon.setAttribute('aria-hidden','true');
        icon.setAttribute('data-pet-prop','');
        icon.setAttribute('inert','');
        Object.assign(icon.style,{position:'fixed',top:'0',left:'0',pointerEvents:'none',zIndex:'10',
          color:image.color,width:'15px',height:'15px',margin:'0'});
        scene.canvas.after(icon);
      }
    }
    if (scene.copy) scene.copy.style.transform = 'translate3d('+(x-7.5)+'px,'+(y-7.5)+'px,0) scale('+scale+')';
    else if (image?.text || item.type === 'mark') {
      const c = scene.ctx;
      c.save();c.translate(x,y);c.scale(scale,scale);
      scene.box(-11,-7,22,14,4,cream,wood,1);
      c.font='bold 10px system-ui';c.textBaseline='middle';c.textAlign='center';c.fillStyle=dark;
      c.fillText(image?.text || (item.kind==='digits' ? '123' : '★'),0,0,19);
      c.restore();
    } else if (item.type === 'part') part(scene.ctx,item.kind,x,y,.72*scale,t*.35);
    else produce(scene,x,y,scale,item);
    if (u>.7) {
      const glint = ramp(u,.7,1);
      scene.glow(door.x,door.y,12,gold,.6*arc(glint));
      scene.sparkle(door.x-4,door.y-11*glint,4*arc(glint),cream);
    }
    return a;
  }, {borrow:true});
  atom('pickFood', (scene, { a, p, u }) => {
    const { plot, cue } = scene.plan, source = plot.target();
    if (!source) return null;
    const k = ramp(u, 0.22, 0.85);
    p.act = 'carry';
    p.faceLeft = plot.dir < 0;
    p.lookX = plot.dir;
    p.lean = plot.dir * 0.22 * arc(u);
    const y = source.y + (cue.job.kind === 'plant' ? -4 : 7);
    produce(scene, mix(source.x, a.x + plot.dir * 15, k), mix(y, a.y + 6, k) - 9 * arc(k), min(1, u * 5));
    return a;
  });
  atom('offerFood', (scene, { a, p, u }) => {
    const { destination: animal } = scene.plan, friend = animal.target();
    if (!friend) return null;
    const k = ramp(u, 0, 0.43);
    p.act = u < 0.75 ? 'carry' : 'joy';
    p.lookX = animal.dir;
    p.faceLeft = animal.dir < 0;
    p.lean = animal.dir * 0.12 * arc(u);
    const x = mix(a.x + animal.dir * 15, friend.x - animal.dir * 7, k);
    const y = mix(a.y + 6, friend.y + 3, k) + 1.1 * sin(u * 40);
    scene.plan.offering = { x, y, progress: u };
    produce(scene, x, y, ramp(u, 0.78, 0.43));
    if (u > 0.66) {
      const t = ramp(u, 0.66, 1), x = friend.x - animal.dir * 11, y = friend.y - 3 - 9 * t;
      scene.ctx.globalAlpha *= arc(t);
      scene.path([[x, y + 4], [x - 10, y - 3, x - 3, y - 7, x, y - 3],
        [x + 3, y - 7, x + 10, y - 3, x, y + 4]], '#ffd2dc', 0.7, '#ff6891');
    }
    return a;
  });
  atom('putAway', (scene, { a, p, u }) => {
    const { destination, cue } = scene.plan, slot = destination.target();
    if (!slot) return null;
    const k = ramp(u,0,.52);
    p.act = u < .55 ? 'carry' : cue.op === 'build' ? 'work' : 'joy';
    p.faceLeft = destination.dir < 0;
    p.lookX = destination.dir;
    p.lean = destination.dir * .15 * arc(u);
    produce(scene,mix(a.x+destination.dir*15,slot.x,k),mix(a.y+5,slot.y+3,k)-9*arc(k),1-k*k);
    if (cue.op === 'build' && u > .35) {
      const t = ramp(u,.35,1);
      const x = slot.x, y = slot.y + 10;
      if (cue.job.kind !== 'build') {
        const c = scene.ctx;
        c.save();
        c.beginPath();c.rect(x-17,y-31*t,34,31*t);c.clip();
        draw(c,cue.job.kind,x,y,u*4,null,.9);
        c.restore();
      } else {
        for (let i=0; i<4; i++) {
          const half = 10*ramp(t,i*.16,i*.16+.16);
          if (half) scene.path([[x-half,y-i*4],[x+half,y-i*4]], i%2 ? '#b6693e' : '#e3a867',3.8);
        }
        if (t > .7) scene.path([[x-12,y-11],[x,y-11-ramp(t,.7,1)*9],[x+12,y-11]],'#af5238',3);
      }
    }
    if (u>.55) for (const dx of [-9,0,9]) {
      const t = ramp(u,.55,1);
      scene.dot(slot.x+dx,slot.y-9*t,arc(t)*1.4,arc(t)*2.2,gold);
    }
    return a;
  });
  // The borrowed fragment stays in layout. Swing about the hand, with the
  // hammer's striking face meeting the centre of the live glyph or icon.
  function prospect(scene, { a, p, u }) {
    const { plot, cue } = scene.plan, d = plot.dir;
    const box = plot.target()?.box;
    if (!box) return null;
    const x = box.left + box.width / 2, y = box.top + box.height / 2;
    const hx = a.x + 10 * d, hy = a.y + 5;
    const reach = Math.hypot(x - hx, y - hy);
    if (reach > 52 || (x - hx) * d < 8) return null;
    const c = scene.ctx, hit = .43;
    const swing = ramp(u, .26, hit) ** 2;
    const lift = ramp(u, .54, .72);
    const fall = ramp(u, hit, .7);
    const restore = ramp(u, .88, 1);
    p.faceLeft = d < 0;
    p.act = 'push'; p.hands = 1; p.lookX = d; p.lookY = .7;
    p.lean = d * (.19 * swing * (1 - lift) - .1 * arc(ramp(u, 0, .3)));
    p.squash = -.1 * arc(ramp(u, .39, .56));
    // A suspended frame that skips the swing cannot earn a discovery.
    if (u < hit) scene.armed = true;
    if (scene.armed && u >= hit && u < .68) scene.struck = cue.job.trail;
    const showing = scene.struck !== undefined;
    const intact = !showing || restore > 0;
    const size = !showing ? 1 : restore + .25 * arc(restore);
    if (scene.letters) {
      const { glyphs, color, font, x: left } = scene.letters;
      c.save();
      c.fillStyle = color; c.font = font; c.textAlign = 'center'; c.textBaseline = 'middle';
      glyphs.forEach((g, i) => {
        const t = intact ? 0 : fall;
        if (t >= 1) return;
        c.save();
        c.translate(left + g.x + (i - (glyphs.length - 1) / 2) * 8 * t,
          y + 38 * t * t - (28 + i % 3 * 8) * t);
        c.rotate(t * (i % 2 ? -3 : 3));
        c.scale(intact ? size : 1 - t, intact ? size : 1 - t);
        c.fillText(g.char, 0, 0);
        c.restore();
      });
      c.restore();
    } else {
      const t = intact ? 0 : fall;
      scene.borrow(x + d * 12 * t, y - 38 * t + 52 * t * t, d * 4 * t, intact ? size : 1 - t);
    }
    if (showing && fall < 1) {
      for (let i = 0; i < 10; i++) {
        const angle = i * 2.4, r = 20 + i % 4 * 5;
        scene.dot(x + cos(angle) * fall * r, y + sin(angle) * fall * r - 14 * arc(fall) + 12 * fall * fall,
          2.2 * (1 - fall), 1.7 * (1 - fall), i % 2 ? cream : '#93b5d2');
      }
      scene.sparkle(x, y, 10 * arc(ramp(fall, 0, .48)), gold);
    }
    if (showing && cue.job.prospect.found && u > .48 && u < .96) {
      const t = ramp(u, .48, .68), scale = (t + .25 * arc(t)) * (1 - ramp(u, .86, .96));
      c.save(); c.translate(x, y - 4 * t); c.scale(scale, scale);
      scene.glow(0, 0, 19, aqua, .48);
      scene.path([[-10,6],[-8,-2],[-2,-5],[6,-4],[11,6],[-10,6]],dark,1,'#637896');
      scene.path([[-8,2],[-3,-1],[0,2],[6,-2]],gold,2);
      scene.path([[-4,-2],[-3,-8],[1,-12],[5,-7],[3,-1],[0,2],[-4,-2]],dark,1,aqua);
      scene.path([[-3,-7],[1,-10],[0,-2]],'#edffff',1.5);
      scene.sparkle(6,-9,2 + 2 * arc(t),cream);
      c.restore();
    }
    if (u < .77) {
      const angle = Math.atan2(y - hy, (x - hx) * d) - (1 - swing) * (1.38 + .8 * arc(ramp(u, 0, .31))) - lift * 1.45;
      c.save(); c.translate(hx,hy); c.scale(d,1); c.rotate(angle);
      c.globalAlpha = 1 - ramp(u, .66, .77);
      scene.path([[-3,0],[reach-5,0]],dark,4);
      scene.path([[-3,0],[reach-5,0]],'#e69d54',2.4);
      scene.box(reach-10,-7,10,14,2,'#55cad0',dark,1.3);
      for (const dy of [-8,5]) scene.box(reach-11,dy,12,3,1,'#baf5fa',dark,1);
      scene.dot(0,0,3,3,cream,dark,1);
      c.restore();
    }
    return a;
  }
  atom('strikeText', prospect, { letters: true });
  atom('strikeIcon', prospect, { borrow: true });
  // Keep tools in the gap between the hands and the live surface. Each work
  // period has a wind-up, contact, recoil and a pause to inspect the result.
  atom('production', (scene, { a, p, step, u }) => {
    const { plot, cue } = scene.plan, spot = plot.target();
    if (!spot) return null;
    const { kind, phase } = cue.job, d = plot.dir;
    const cycle = (u * step.strokes) % 1;
    const strike = ramp(cycle,.12,.36) ** 2 * ramp(cycle,.75,.41);
    const chip = ramp(cycle,.34,.68);
    const c=scene.ctx;
    p.faceLeft=d<0;
    p.hands=1;p.act='push';p.lookX=d;p.lookY=.5;
    p.lean=d*(.03+.15*strike);p.squash=-.04*strike;
    c.translate(a.x, a.y);
    c.scale(d,1);
    const mine=kind==='stone', tree=kind==='wood', cutting=tree||kind==='board';
    const x=tree ? (spot.x-a.x)*d : mine ? 32 : 21;
    const y=tree ? spot.y-a.y+14 : mine ? 15 : 10;
    if (!tree) scene.dot(x,y,9,1.7,'#183a475c');
    if (tree) {
      scene.path([[x-1.5,y-2],[x+1.5,y-2]],cream,1);
    } else if (mine) {
      scene.path([[x-8,y],[x-6,y-7],[x-1,y-12],[x+5,y-10],[x+9,y],[x-8,y]],dark,1,'#8a9eb9');
      scene.path([[x-6,y-6],[x,y-8],[x+2,y-3],[x+6,y-7]],'#d5f6fe',1.3);
      for(let i=0;i<=phase;i++) scene.dot(x-4+i*4,y-3-i%2*3,1.5,1.5,gold);
    } else if (cutting) {
      scene.path([[x-6,y-4],[x+6,y-4]],wood,7);
      scene.dot(x+6,y-4,3.1,3.5,cream,'#9e582d',.8);
      scene.dot(x+6,y-4,1.4,1.6,wood);
    } else {
      for (let i=-3;i<=3;i++) scene.path([[x,y-2],[x+i*2,y-10-abs(i)]],i%2?'#62b647':'#cce672',2);
      scene.path([[x-8,y-7],[x+8,y-7],[x+5,y],[x-5,y]],wood,1,'#de965a');
    }
    if (cutting) {
      const dx=sin(u*step.strokes*tau)*4;
      const edge=y-(tree?2:9);
      scene.path([[11+dx,2],[x+7+dx,edge-2],[x+6+dx,edge+1],[13+dx,6]],dark,.9,'#dce6ed');
      scene.path([[10+dx,3],[14+dx,4]],'#df843d',4);
    } else {
      const headX=mix(10,x-3,strike),headY=mix(-12,y-(mine?11:10),strike);
      scene.path([[10,6],[headX,headY]],wood,3);
      scene.path([[10,5],[headX,headY]],cream,1);
      if (mine) scene.path([[headX-2,headY-6],[headX+4,headY-1,headX,headY+5]],'#c2d9e8',3);
      else scene.path([[headX,headY-3],[headX,headY+3]],'#a5bbc8',5);
    }
    if (chip>0 && chip<1) for(let i=0;i<4;i++){
      scene.dot(x-3+(i-1.5)*chip*6,y-(tree?2:8)-(6+i*2)*arc(chip)+chip*6,
        1.3*arc(chip),1.7*arc(chip),cutting?cream:i%2?gold:'#beefff');
    }
    return a;
  });
  Catalog.register('skill', 'pasture', {
    site: ({ cue, plot, destination }) => ({
      cue, plot, destination, landing: destination || plot,
      object: plot.rock, word: plot.rock?.word, tool: plot.rock?.type === 'icon' ? plot.rock.el : undefined,
    }),
    compose(s) {
      const { plot, destination, cue } = s.plan;
      s.suit.hat = ['shift','build'].includes(cue.op) ? 'builder' : 'explorer';
      if (cue.steps?.length) {
        const home = s.stage.pet.life.shelf.farmTarget(cue.job, 'home');
        for (const part of cue.steps) {
          s.move(part.op === 'fetch' && home ? home : plot);
          if (s.cancelled) return;
          s.add('fieldWork', part.seconds, { ...part, review: part === cue.steps.at(-2) });
        }
        return;
      }
      s.move(plot);
      if (s.cancelled) return;
      if (cue.op === 'unload') {
        const parcels = cue.job.items.flatMap(item => Array(item.count).fill(item));
        parcels.forEach((item,i) => s.add('unload',1.05,{item,remaining:parcels.length-i}));
        return;
      }
      if (cue.op === 'shift') {
        if (cue.job.prospect) {
          s.add('pose', 1.35, { act: 'lens' });
          s.add(plot.rock.word ? 'strikeText' : 'strikeIcon', 2.8);
          return;
        }
        const {phase,step} = cue.job;
        const check = ['lens','sketch','box'][phase];
        s.add('pose',2.5,{act:check});
        for (let i=0;i<3;i++) {
          s.add('production',s.range(8,10),{strokes:5+((step+i+phase)%4)});
          s.add('pose',s.range(1.6,2.6),{act:i===2?'box':check});
        }
        if (!destination) {
          if ((cue.job.trail !== undefined || cue.job.plant) && step === cue.job.total) s.add('packGoods',1.6);
          return;
        }
      } else if (cue.op === 'forage' || cue.op === 'harvest') {
        if (cue.op === 'forage') s.add('pose',1.2,{act:'lens'});
        return s.add('packGoods',1.6);
      } else if (!destination) {
        s.add('pose',2.4,{act:'lens'});
        return s.add(cue.op === 'water' ? 'waterPlot' : 'sowPlot', cue.op === 'water' ? 5 : 8);
      }
      s.add('pose', 2.5, {act:'lens'});
      s.add('pickFood', cue.op === 'feed' ? 5 : 2.5);
      const first = s.steps.length;
      s.move(destination);
      if (s.cancelled) return;
      for (const step of s.steps.slice(first)) {
        step.cargo = (scene, pos, { dir }) => produce(scene, pos.x + dir * 15, pos.y + 6, 1);
      }
      if (cue.job.op === 'feed') s.add('offerFood', 8);
      else s.add('putAway', cue.op === 'build' ? 16 : 1.5);
    },
  });
  // Each interaction owns one visual copy from grip through release. Registration
  // declares hand state so a motion cannot strand a borrowed glyph or control.
  function paintProp(scene, o, x, y, angle, scale) {
    if (o.word && scene.letters) {
      const c = scene.ctx;
      c.save();
      c.translate(x, y);
      c.scale(scale, scale);
      c.rotate(angle);
      c.font = scene.letters.font;
      c.fillStyle = scene.letters.color;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText(o.word.parts.map((g) => g.segment).join(''), 0, 0);
      c.restore();
    } else if (scene.object) scene.borrow(x, y, angle, scale);
  }

  const grip = (a, r, op) => {
    const size = a.size;
    const scale = min(1.4, (op === 'surf' ? size * 1.25 : size * 0.94) / max(r.width, r.height, 1));
    const height = r.height * scale;
    const foot = a.y + size * 0.455;
    const board = op === 'surf';
    return {
      x: a.x,
      y: board ? foot - height / 2 : max(height / 2 + 3, a.y - size * 0.48 - height / 2),
      lift: board ? height : 0,
      scale,
    };
  };

  function manipulate(scene, { a, p, u, step }) {
    const { object: o } = scene.plan;
    const r = o.read();
    if (!r) return null;
    const world = window.KakaPhysics;
    const { mode, phase } = step;
    const hand = grip(a, r, mode);
    const cx = r.left + r.width / 2,
      cy = r.top + r.height / 2;
    const dir = a.x < scene.w * 0.5 ? 1 : -1;
    const k = u * u * (3 - 2 * u);
    const pos = { ...a };
    let x = hand.x,
      y = hand.y,
      scale = hand.scale,
      angle = 0;
    p.act = 'carry';
    p.faceLeft = dir < 0;
    p.hands = 1;
    p.lookY = -0.55;
    if (phase === 'grip' || phase === 'release') {
      const h = phase === 'grip' ? k : 1 - k;
      if (phase === 'release') scene.returnFrom ??= scene.lastProp;
      const prev = (phase === 'release' && scene.returnFrom) || hand;
      x = mix(cx, prev.x, h);
      y = mix(cy, prev.y, h);
      angle = (prev.angle || 0) * h;
      scale = mix(1, prev.scale, h);
      pos.y -= hand.lift * h;
      p.squash = -0.08 * arc(u);
      p.lookX = clamp((x - a.x) / 25, -1, 1);
      p.lookY = clamp((y - a.y) / 25, -1, 1);
      if (phase === 'release' && mode === 'throw') {
        // Recall the bouncing prop on a visible tether before returning it.
        scene.path(
          [
            [a.x, a.y],
            [x, y],
          ],
          '#63bcda',
          1.25 * arc(u),
        );
        scene.sparkle(x, y, 5 * arc(u), gold);
      }
    } else if (mode === 'throw') {
      const life = scene.script.stage.pet.life;
      const field = world.field(life, scene.w, scene.h);
      const body = (scene.projectile ??= {
        x,
        y,
        vx: dir * step.speed,
        vy: -Math.sqrt(2 * field.gravity * clamp(y * 0.75, 16, 112)),
        drag: 1,
        radius: clamp((r.height * scale) / 2, 4, 15),
        time: 0,
      });
      const t = u * step.duration;
      world.advance(body, max(0, t - body.time), field, (hit) => {
        body.impact = { ...hit, at: t };
      });
      body.time = t;
      x = body.x;
      y = body.y;
      angle = dir * t * 6;
      p.act = 'wave';
      p.lookY = clamp((y - a.y) / 50, -1, 1);
      p.faceLeft = x < a.x;
      if (body.impact) scene.burst(body.impact.x, body.impact.y, (t - body.impact.at) / 0.29);
    } else {
      // Keep the borrowed object attached to the feet or hands along the
      // entire out-and-back journey, even while the source element moves.
      const z = sin(PI * u) ** 2;
      const dist = step.distance;
      const sign = u < 0.5 ? dir : -dir;
      pos.x = x = clamp(a.x + dir * z * dist, 22, scene.w - 22);
      pos.y -= hand.lift;
      p.faceLeft = sign < 0;
      if (mode === 'surf') {
        p.lean = dir * 0.22 * sin(tau * u);
        p.act = 'look';
        p.lookY = 0.25;
        angle = -0.09 * dir * sin(tau * u);
        scene.path(
          [
            [x - sign * 10, y],
            [x - sign * 28 * z, y + 2],
          ],
          aqua,
          1.5 * z,
        );
      } else {
        p.step = sin(u * step.cycles * tau) * arc(u);
        p.stride = p.step * 0.86;
        p.lean = sign * 0.08 * z;
        y -= abs(p.step) * 2;
        pos.y -= abs(p.step) * 2;
        angle = 0.08 * p.stride;
      }
    }
    paintProp(scene, o, x, y, angle, scale);
    scene.lastProp = { x, y, angle, scale };
    return pos;
  }
  for (const variant of ['Glyph', 'Control']) {
    for (const phase of ['grip', 'use', 'release']) {
      atom(phase + variant, manipulate, {
        letters: variant === 'Glyph',
        borrow: variant === 'Control',
        requires: phase === 'grip' ? 'free' : 'holding',
        leaves: phase === 'release' ? 'free' : 'holding',
      });
    }
  }

  function borrowSequence(s, o, mode) {
    const variant = o.word ? 'Glyph' : 'Control';
    const speed = s.range(92, 158),
      distance = s.range(46, 100);
    const duration = mode === 'throw' ? 1.32 : (2 * distance) / (mode === 'surf' ? 102 : 63);
    const add = (phase, seconds) =>
      s.add(phase + variant, seconds, {
        phase,
        mode,
        speed,
        distance,
        cycles: Math.ceil(distance / 14),
      });
    add('grip', 0.48);
    add('use', duration);
    add('release', mode === 'throw' ? 0.72 : 0.48);
  }

  atom('ferry', (scene, { a, b, p, u }) => {
    const t = ramp(u, 0.1, 0.9);
    p.rotor = min(ramp(u, 0, 0.11), ramp(u, 1, 0.89));
    p.air = p.rotor;
    p.act = 'look';
    p.lean = 0.15 * Math.sign(b.x - a.x) * sin(PI * t);
    return {
      x: mix(a.x, b.x, t),
      y: mix(a.y, b.y, t) - min(24, a.y * 0.25, b.y * 0.25) * arc(t),
      size: mix(a.size, b.size, t),
    };
  });
  function animate(scene, { a, b, p, u }) {
    const { cue, object: o } = scene.plan;
    const r = o.read();
    if (!r) return null;
    const op = cue.op,
      c = scene.ctx,
      t = p.clock,
      f = sin(u * PI),
      cx = r.left + r.width / 2,
      cy = r.top + r.height / 2;
    const pos = { ...a },
      dir = cx >= a.x ? 1 : -1;
    const hand = a.x + dir * 11,
      foot = a.y + a.size * 0.455;
    p.faceLeft = dir < 0;
    p.lookX = 0.7;
    p.lookY = 0.2;
    p.act = 'look';
    if (
      ['twirl', 'roll', 'push', 'stretch', 'bounce', 'take'].includes(op) &&
      (scene.object || scene.letters)
    ) {
      Object.assign(pos, tool(scene, cue, o, r, a, u, p));
    }
    if (o.row && cue.placed === 'mill' && op === 'twirl') {
      p.act = 'wave';
      p.faceLeft = false;
      draw(c, 'mill', a.x + 20, foot, t + u * 14.78, null, 1 + 0.2 * f);
    } else if (op === 'build') {
      p.act = 'work';
      p.lean = 0.14 * sin(t * 8);
      for (let i = 0; i < 3; i++) {
        const v = ramp(u, i * 0.15, i * 0.15 + 0.48);
        if (v < 1)
          scene.dot(
            mix(hand, a.x + 20, v),
            mix(a.y, foot - 4, v) - 18 * arc(v),
            3,
            3,
            [aqua, cream, gold][i],
            dark,
            1,
          );
      }
      draw(c, cue.design, a.x + 20, foot, t, null, ramp(u, 0.16, 0.85));
      scene.burst(a.x + 20, foot - 12, ramp(u, 0.76, 1));
    } else if (op === 'ride') {
      pos.x = mix(a.x, b.x, u);
      pos.y = mix(a.y, b.y, u) - 7 * f + f * sin(u * 38);
      p.lean = 0.14 * f;
      p.act = 'carry';
      draw(c, 'cart', pos.x, foot, t, null, min(1, 5 * f));
    } else if (op === 'help') {
      p.act = 'wave';
      const k = min(1, 4 * f);
      const dx = dir * 40 * f;
      if (!scene.helper) {
        const canvas = document.createElement('canvas');
        scene.helper = new window.AgentBotPetRig(canvas);
        scene.helper.resize(28);
      }
      scene.helper.draw({
        ...p,
        act: u < 0.6 ? 'wave' : 'carry',
        faceLeft: !p.faceLeft,
        opacity: 0.72,
        beat: (u * 2) % 1,
        lamp: '#c893ff',
      });
      c.save();
      c.globalAlpha = k * 0.8;
      c.drawImage(scene.helper.canvas, a.x + dx - 22, foot - 35 - abs(sin(12 * u)) * 6, 45, 45);
      c.restore();
      draw(c, 'bloom', a.x + dx * 0.5, foot, t, null, k);
      scene.burst(a.x + dx, foot - 17, ramp(u, 0.68, 1));
    } else if (op === 'camp') {
      p.tent = true;
      p.act = 'sleep';
      p.eye = ramp(u, 1, 0.91) < 0.5 ? 1 : 0;
    } else if (op === 'swing' || op === 'slide' || op === 'climb') {
      const top = max(15, r.top + 6),
        bottom = min(scene.h - 25, r.bottom - 12),
        pivot = clamp(cx, 18, scene.w - 18);
      if (op === 'swing') {
        const angle = 0.65 * sin(u * tau * 2) * f,
          rope = min(84, abs(a.y - top));
        pos.x = clamp(a.x + rope * sin(angle), 18, scene.w - 18);
        pos.y -= rope * (1 - cos(angle));
        p.lean = -angle;
      } else {
        const k = sin(u * PI);
        pos.y = mix(a.y, op === 'slide' ? bottom : top + 17, k);
        p.step = sin(u * 42);
        p.stride = 0.8;
      }
      scene.path(
        [
          [pivot, top],
          [pos.x, pos.y],
        ],
        dark,
        3,
      );
      scene.path(
        [
          [pivot, top],
          [pos.x, pos.y],
        ],
        cream,
        1.4,
      );
      scene.dot(pivot, top, 3, 3, gold);
      p.act = 'climb';
    } else if (op === 'hide') {
      const z = ramp(u, 0.05, 0.35) * ramp(u, 1, 0.67);
      // The source remains above the character only where their silhouettes meet.
      const input = o.type === 'input';
      const peek = sin(PI * ramp(u, 0.35, 0.67));
      const scale = clamp(min(r.width, r.height) * 1.06, 15, a.size);
      pos.size = mix(a.size, scale, z);
      pos.x = mix(a.x, input ? r.left + r.width * (0.32 + 0.33 * peek) : cx, z);
      pos.y = mix(a.y, r.top + pos.size * (0.46 - 0.58 * peek), z);
      p.behind = { left: r.left, top: r.top, right: r.right, bottom: r.bottom, radius: o.word ? 1 : 5 };
      p.air = z;
      p.tilt = 0.18 * sin(t * 4);
    } else if (op === 'fish') {
      p.act = 'carry';
      const lineX = hand + 36,
        water = r.top + 13;
      scene.path(
        [
          [hand, a.y],
          [lineX, a.y - 19],
        ],
        wood,
        2,
      );
      scene.path(
        [
          [lineX, a.y - 19],
          [lineX, water],
        ],
        cream,
        1,
      );
      scene.dot(lineX, water, 9 + sin(t * 4) * 2, 2, null, aqua, 1);
      const fishX = lineX - 46 + u * 88;
      scene.dot(fishX, water - abs(sin(PI * u * 2)) * f * 12, 6, 3, gold);
      scene.dot(fishX + 3, water - abs(sin(PI * u * 2)) * f * 12, 1, 1, dark);
    } else if (op === 'take' && (scene.object || scene.letters)) {
      if (u > .8) scene.burst(a.x-dir*9,a.y+8,ramp(u,.8,1));
    } else if (op === 'take') {
      const v = ramp(u, 0.15, 0.92);
      p.act = 'box';
      const x = mix(clamp(cx, a.x - 48, a.x + 48), hand, v);
      const y = mix(clamp(cy, a.y - 32, a.y + 20), a.y, v) - min(42, a.y - 14) * arc(v);
      part(c, cue.part, x, y, min(1, v * 6, (1 - v) * 6), arc(v) * 0.45);
      if (v > 0.79) scene.burst(hand, a.y, ramp(v, 0.79, 1));
    } else if (op === 'bounce') {
      const z = abs(sin(u * PI * 3));
      pos.x = mix(a.x, o.type === 'input' ? a.x : cx, f);
      pos.y = mix(a.y, max(18, r.top - 17), f) - z * min(41, max(0, a.y - 22));
      p.air = z;
      p.stride = 0.7 * sin(u * 20);
    } else if (op === 'magnify') {
      p.act = 'lens';
      const lx = mix(hand, cx, f),
        ly = mix(a.y, cy, f);
      scene.path(
        [
          [lx - 13, ly + 14],
          [lx, ly],
        ],
        wood,
        3,
      );
      scene.dot(lx, ly, 10, 10, '#68dffc44', gold, 2);
    } else if (['freeze', 'melt', 'glow'].includes(op)) {
      const hue = op === 'freeze' ? '#b9ebff' : op === 'melt' ? '#74cce7' : '#ffda84';
      p.act = 'salute';
      const tx = cue.placed === 'lantern' ? a.x + 20 : clamp(cx, hand - 75, hand + 75),
        ty = cue.placed === 'lantern' ? foot - 14 : clamp(cy, a.y - 64, a.y + 64);
      for (let i = 0; i < 9; i++) {
        const a = t + (i * tau) / 9,
          d = 18 * f;
        scene.sparkle(tx + cos(a) * d, ty + sin(a) * d + (op === 'melt' ? f * i * 3 : 0), 3 * f, hue);
      }
      scene.dot(tx, ty, 11 * f, 11 * f, hue + '44', hue, 1);
    } else if (op === 'rest') {
      p.act = 'coffee';
      p.tilt = 0.12 * sin(t * 2);
    } else if (op === 'follow') {
      p.act = 'wave';
      p.lookX = clamp((cx - a.x) / 80, -1, 1);
      p.lookY = clamp((cy - a.y) / 80, -1, 1);
      pos.x += p.lookX * f * 17;
    }
    return pos;
  }
  atom('playProp', animate, { borrow: true });
  atom('playGlyph', animate, { letters: true });
  const handheld = ['throw', 'surf', 'carry'];
  const borrowable = [...handheld, 'twirl', 'roll', 'push', 'stretch', 'bounce', 'take'];
  Catalog.register('skill', 'workshop', {
    site: (stage) => {
      const { object, cue } = stage;
      const borrow = borrowable.includes(cue.op) && ['button', 'icon'].includes(object.type);
      return {
        object,
        cue,
        tool: borrow ? object.el : null,
        word: object.word,
        landing: approach(object, cue.op),
      };
    },
    compose: (s) => {
      const { object: o, landing, cue } = s.plan;
      const gear = {
        mine: 'builder',
        build: 'builder',
        climb: 'climber',
        slide: 'climber',
        plant: 'explorer',
        water: 'explorer',
        surf: 'player',
        throw: 'player',
      };
      if (gear[cue.op]) s.suit.hat = gear[cue.op];
      if (!landing?.read()) {
        s.cancelled = true;
        return;
      }
      if (o.word && ['mine', 'bump', 'spell'].includes(cue.op)) {
        const r = o.read(),
          half = o.word.parts.length * 11,
          cx = r.left + r.width / 2;
        const enoughSpace =
          cue.op === 'bump'
            ? r.bottom < window.innerHeight - 86 &&
              r.top > 55 &&
              r.left > 24 &&
              r.right < window.innerWidth - 24
            : cue.op === 'mine'
              ? cx > half + 65 && cx < window.innerWidth - half - 65 && r.top > 52
              : r.top > 44 && max(r.left, window.innerWidth - r.right) > 92;
        if (enoughSpace) {
          Catalog.get('goal', cue.op === 'spell' ? 'magic' : cue.op).compose(s);
          s.plan.landing = s.here;
          return;
        }
      }
      s.move(landing);
      if (s.cancelled) return;
      const op = cue.op,
        dir = landing.read().x > window.innerWidth / 2 ? -1 : 1;
      if (handheld.includes(op)) {
        borrowSequence(s, o, op);
        return;
      }
      if (op === 'mine') {
        const count = o.word.parts.length;
        const block = {
          dir,
          side: 17,
          count,
          ore: { edge: '#865338', face: '#ba8657', light: '#ffe383' },
          spin: 0.7,
        };
        s.add('voxelize', 0.58, block);
        for (let i = 0; i < count; i++) s.add('hammer', 0.55, { ...block, index: i });
        s.add('rebuild', 0.72, block);
      } else if (op === 'bump') {
        for (let i = 0; i < min(o.word.parts.length, 3); i++) s.add('bump', 0.8, { index: i, tint: gold });
      } else if (op === 'spell') s.add('reels', 2.9, { dir, cycles: 2, filters: ['merge', 'aurora'] });
      else {
        const which = borrowable.includes(op) && o.word ? 'playGlyph' : 'playProp';
        const to = op === 'ride' && o.row ? o.row.ref(o.row.b - 14) : landing;
        s.add(
          which,
          ['build', 'camp', 'fish', 'help'].includes(op)
            ? 4.3
            : op === 'ride'
              ? clamp((o.row.b - o.row.a) / 100, 1, 5)
              : 2.65,
          { to },
        );
        s.plan.landing = to;
      }
      if (['build', 'help'].includes(op)) s.add('pose', 0.88, { act: 'joy' });
    },
  });
})();
