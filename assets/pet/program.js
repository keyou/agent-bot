(() => {
  const memory = new WeakMap();
  const zones = {
    top: 'roof',
    tasks: 'hill',
    recent: 'hill',
    projects: 'hill',
    taskPane: 'hill',
    composer: 'field',
    messages: 'meadow',
    chat: 'meadow',
    chatPane: 'meadow',
    code: 'cliff',
    terminal: 'cliff',
    navigation: 'forest',
    files: 'forest',
    filePane: 'forest',
    tabs: 'bridge',
  };
  const { sin, cos, abs, PI, hypot, max, min } = Math;
  const clamp = (v, a, b) => min(max(v, a), b);
  const missing = 1e6;
  function snapshot(life, item, t, motion, stage, action, weather, preview) {
    const { pet, state, shelf } = life;
    const w = state.weather || {},
      clock = w.clock || {};
    const slot = !preview && shelf?.placed?.get(item.id);
    const surface = slot?.mount?.[0] || 'home';
    const x = (slot?.x || 0) + (motion?.dx || 0),
      y = (slot?.y || 0) - (motion?.hop || 0) * 5;
    const width = window.innerWidth || 0,
      height = window.innerHeight || 0;
    const pos = !preview && !life.visitor && !life.elsewhere && !pet.hidden && pet.position;
    const show = pos && pet.show,
      job = show?.directive?.job || (pos && life.cue?.job);
    const feeding = !!job && job.animal === item.id;
    const offer = show?.step?.id === 'offerFood' && show.plan?.offering;
    const dx = pos ? pos.x - x : 0,
      dy = pos ? pos.y - y : 0;
    const moving = !!(pos && (pet.drag || pet.route));
    const env = {
      sky: weather.sky ?? pet.world?.visibleSky ?? state.sky ?? 'cloud',
      rain: !!weather.rain,
      snow: !!weather.snow,
      sun: !!weather.sun,
      wind: weather.wind || 0,
      night: !!weather.night,
      temperature: w.degrees ?? w.feels ?? 20,
      windSpeed: w.wind || 0,
      clock: clock.time || '',
      date: clock.date || '',
      hour: clock.hour ?? (Number(clock.time?.slice(0, 2)) || 0),
      minute: Number(clock.time?.slice(3, 5)) || 0,
      surface,
      terrain: zones[surface] || 'town',
      x,
      y,
      width,
      height,
      edge: max(0, min(x, width - x, y, height - y)),
      hover: !!(slot && shelf.buttons.get(item.id)?.matches(':hover')),
      kakaPresent: !!pos,
      kakaX: pos?.x ?? 0,
      kakaY: pos?.y ?? 0,
      kakaDx: dx,
      kakaDy: dy,
      kakaDistance: pos ? hypot(dx, dy) : missing,
      kakaSide: !pos ? 'away' : abs(dx) < 1 ? 'center' : dx < 0 ? 'left' : 'right',
      kakaState: !pos
        ? 'away'
        : job?.animal
          ? offer
            ? 'feed'
            : 'approach'
          : life.atelier?.busy
            ? 'create'
            : job?.op || (moving ? 'walk' : state.action || 'idle'),
      kakaPose: pos ? pet.currentPose || pet.node?.dataset.pose || 'idle' : 'away',
      kakaEnergy: state.energy ?? 0,
      kakaStamina: state.stamina ?? 0,
      kakaFood: state.food ?? 0,
      kakaMoving: moving,
      foodDx: offer ? offer.x - x : 0,
      foodDy: offer ? offer.y - y : 0,
      foodDistance: offer ? hypot(offer.x - x, offer.y - y) : missing,
      animalDistance: missing,
      plantDistance: missing,
      objectDistance: missing,
      animalDx: 0,
      animalDy: 0,
      plantDx: 0,
      plantDy: 0,
      objectDx: 0,
      objectDy: 0,
    };
    const neighbors = [];
    if (slot)
      for (const other of shelf.items) {
        if (other.id === item.id) continue;
        const p = shelf.placed.get(other.id);
        if (!p) continue;
        const m = shelf.buttons.get(other.id)?.motion;
        const ax = p.x + (m?.dx || 0) - x,
          ay = p.y - (m?.hop || 0) * 5 - y;
        const dist = hypot(ax, ay),
          kind = other.type;
        if (dist < 96) neighbors.push(other.id);
        if (dist < env[kind + 'Distance']) {
          env[kind + 'Distance'] = dist;
          env[kind + 'Dx'] = ax;
          env[kind + 'Dy'] = ay;
        }
      }
    env.crowded = neighbors.length >= 2;
    const hours = item.type === 'animal' ? 48 : 24;
    const request = {
      time: t,
      stage,
      action,
      growth: item.progress ?? 0,
      wear: item.wear ?? 0,
      full: !!item.full,
      ready: !!item.ready,
      hop: motion?.hop || 0,
      preview: !!preview,
      age: clamp(hours - (item.remaining ?? hours * 3600000) / 3600000, 0, hours),
      feeding,
      offer: feeding && offer ? offer.progress : 0,
      food: feeding ? job.kind || '' : '',
      facing: motion?.dir < 0 ? -1 : 1,
    };
    return { env, request, neighbors: neighbors.sort().join('|') };
  }
  // Edges belong to the placed instance, even when the server replaces its snapshot.
  function observe(canvas, item, data) {
    const { env: e, request: r, neighbors } = data,
      now = r.time;
    let h = memory.get(canvas);
    if (!h || h.id !== item.id || h.time > now) {
      h = { id: item.id, starts: new Map(), hooks: new Map() };
      memory.set(canvas, h);
    }
    const moved = !!h.last && e.kakaPresent && h.present && hypot(e.kakaX - h.x, e.kakaY - h.y) > 0.5;
    e.kakaMoving ||= moved;
    const near = e.kakaDistance < (h.near ? 110 : 80);
    const sample = {
      weather: [e.sky, e.rain, e.snow, e.sun, Math.round(e.wind * 5), e.temperature].join('/'),
      hour: e.hour,
      night: e.night,
      terrain: e.surface,
      position: [Math.round(e.x), Math.round(e.y)].join('/'),
      neighbors,
      hover: e.hover,
      action: r.action,
      stage: r.stage,
      kakaPosition: [e.kakaPresent, e.kakaX, e.kakaY].join('/'),
      kakaState: [e.kakaState, e.kakaPose, e.kakaMoving, e.kakaFood, e.kakaEnergy, e.kakaStamina].join('/'),
      feeding: r.feeding ? (r.offer >= 0.78 ? 'done' : r.offer > 0 ? 'offering' : 'approach') : 'off',
    };
    if (h.last) {
      for (const key in sample) if (sample[key] !== h.last[key]) h.starts.set(key, now);
      if (near !== h.near) {
        h.starts.delete(near ? 'departure' : 'arrival');
        h.starts.set(near ? 'arrival' : 'departure', now);
      }
    }
    Object.assign(h, { last: sample, near, time: now, x: e.kakaX, y: e.kakaY, present: e.kakaPresent });
    return h;
  }
  const num = (v) => (Number.isFinite(+v) ? clamp(+v, -1e8, 1e8) : 0);
  function evaluator({ env, request }, slots) {
    function value(term) {
      if (!Array.isArray(term)) return term;
      const [op, u, v, w] = term;
      switch (op) {
        case 'env':
          return env[u];
        case 'request':
          return request[u];
        case 'get':
          return slots[u];
        case 'sense':
          return env[u];
        case 'near':
          return env[u + 'Distance'] < missing && env[u + 'Distance'] <= num(value(v));
        case '?':
          return value(u) ? value(v) : value(w);
        case '&&':
          return value(u) && value(v);
        case '||':
          return value(u) || value(v);
        case 'unary!':
          return !value(u);
      }
      const left = value(u),
        right = value(v);
      if (op === '===' || op === '==') return left === right;
      if (op === '!==' || op === '!=') return left !== right;
      const a = num(left),
        b = num(right);
      switch (op) {
        case 'unary+':
          return a;
        case 'unary-':
          return -a;
        case '+':
          return a + b;
        case '-':
          return a - b;
        case '*':
          return a * b;
        case '/':
          return b ? a / b : 0;
        case '%':
          return b ? a % b : 0;
        case '<':
          return a < b;
        case '>':
          return a > b;
        case '<=':
          return a <= b;
        case '>=':
          return a >= b;
        case 'sin':
          return sin(a);
        case 'cos':
          return cos(a);
        case 'abs':
          return abs(a);
        case 'sqrt':
          return Math.sqrt(max(0, a));
        case 'round':
          return Math.round(a);
        case 'floor':
          return Math.floor(a);
        case 'min':
          return min(a, b);
        case 'max':
          return max(a, b);
        case 'clamp':
          return clamp(a, b, num(value(w)));
        case 'mix':
          return a + (b - a) * num(value(w));
      }
      const phase = (request.time / max(0.08, abs(a))) % 1;
      const cycle = sin(phase * 2 * PI);
      switch (op) {
        case 'wave':
          return sin(phase * 2 * PI + b);
        case 'pulse':
          return 0.5 + 0.5 * cycle;
        case 'sway':
          return b * cycle;
        case 'bounce':
          return abs(cycle);
        case 'blink':
          return phase > 0.955 ? 1 : 0;
        case 'step':
          return phase < 0.5 ? 1 : -1;
      }
    }
    return value;
  }
  function stroke(c, op, args, intent) {
    const [raw, ...rest] = args;
    const [a, b, d, e, f, g, j] = rest.map((i) => clamp(num(i), -128, 128));
    const n = num(raw);
    switch (op) {
      case 'face':
        intent.face = Math.sign(n);
        return;
      case 'walk':
        intent.walk = Math.sign(n);
        return;
      case 'jump':
        intent.jump = true;
        return;
      case 'save':
        c.save();
        return;
      case 'restore':
        c.restore();
        return;
      case 'move':
        c.translate(clamp(n, -128, 128), a);
        return;
      case 'rotate':
        c.translate(a, b);
        c.rotate((n * PI) / 180);
        c.translate(-a, -b);
        return;
      case 'scale':
        c.translate(b, d);
        c.scale(clamp(n, -3, 3), clamp(a, -3, 3));
        c.translate(-b, -d);
        return;
      case 'fade':
        c.globalAlpha *= clamp(n, 0, 1);
        return;
    }
    if (typeof raw !== 'string' || !/^#(?:[a-f\d]{3,4}|[a-f\d]{6}|[a-f\d]{8})$/i.test(raw)) return;
    if (op === 'line' || op === 'curve') {
      c.beginPath();
      c.lineWidth = clamp(a, 0.1, 12);
      c.lineCap = 'round';
      c.strokeStyle = raw;
      c.moveTo(b, d);
      if (op === 'line') c.lineTo(e, f);
      else c.quadraticCurveTo(e, f, g, j);
      c.stroke();
      return;
    }
    if (op === 'star' || op === 'dot' || op === 'glow') {
      if (d <= 0) return;
      c.fillStyle = raw;
      c.beginPath();
      if (op === 'star') {
        for (let i = 0; i < 8; i++) {
          const rad = (i * PI) / 4,
            r = i % 2 ? d * 0.32 : d;
          c.lineTo(a + cos(rad) * r, b + sin(rad) * r);
        }
        c.closePath();
      } else {
        if (op === 'glow') {
          const gradient = c.createRadialGradient(a, b, 0, a, b, d);
          gradient.addColorStop(0, raw);
          gradient.addColorStop(1, 'transparent');
          c.fillStyle = gradient;
        }
        c.arc(a, b, d, 0, PI * 2);
      }
      c.fill();
      return;
    }
    if (d > 0 && e > 0) window.KakaDrawing.draw(c, [op, raw, a, b, d, e, num(rest[4])]);
  }
  function paint(c, life, item, t, motion, stage, action, weather, preview) {
    const data = snapshot(life, item, t, motion, stage, action, weather, preview);
    const history = observe(c.canvas, item, data);
    const slots = [],
      intent = {},
      value = evaluator(data, slots);
    const code = item.art.program;
    for (let pc = 0; pc < code.length;) {
      const ins = code[pc++],
        [op, k, v, end, index] = ins;
      if (op === 'set') slots[k] = value(v);
      else if (op === 'goto') pc = k;
      else if (op === 'unless') {
        if (!value(k)) pc = v;
      } else if (op === 'on') {
        const event = history.starts.get(k);
        let start = history.hooks.get(pc);
        // A moving target may send a sample every frame. Finish the current reaction first.
        if (event !== undefined && (start === undefined || (event > start && t - start >= v))) {
          start = event;
          history.hooks.set(pc, start);
        }
        if (start === undefined || event === undefined || t - start >= v) pc = end;
        else slots[index] = (t - start) / v;
      } else stroke(c, op, ins.slice(1).map(value), intent);
    }
    if (motion && !preview) motion.intent = intent;
  }
  window.KakaProgram = { snapshot, paint };
})();
