(() => {
  const script = document.currentScript?.src;
  const instances = new WeakMap(), libraries = new WeakMap(), thumbnails = new WeakMap();
  const clamp = n => Math.min(1, Math.max(0, n));
  let ready;

  // A static document with its own CSP owns the blob workers. It never gets
  // session credentials, DOM nodes, or access to the parent document.
  function room() {
    if (!ready) {
      ready = new Promise((resolve, reject) => {
        const frame = document.createElement('iframe');
        frame.hidden = true;
        frame.setAttribute('sandbox', 'allow-scripts');
        frame.setAttribute('aria-hidden', 'true');
        frame.src = new URL('kaka-canvas.html', script);
        const timeout = setTimeout(() => {
          frame.remove();
          ready = undefined;
          reject(Error('Canvas host unavailable'));
        }, 10000);
        frame.onload = () => {
          clearTimeout(timeout);
          resolve(frame.contentWindow);
        };
        document.body.append(frame);
      });
    }
    return ready;
  }

  async function open(source) {
    const target = await room();
    const { port1, port2 } = new MessageChannel();
    target.postMessage(source, '*', [port2]);
    let active = true, pending;
    function close() {
      if (!active) return;
      active = false;
      pending?.({ result: 'failed' });
      port1.postMessage(null);
      port1.close();
    }
    return {
      close,
      send(input, wait) {
        return new Promise(resolve => {
          const stop = setTimeout(() => {
            pending({ result: 'slow' });
            close();
          }, wait);
          pending = data => {
            clearTimeout(stop);
            pending = undefined;
            resolve(data);
          };
          port1.onmessage = ({ data }) => pending?.(data);
          port1.postMessage(input);
        });
      },
    };
  }

  // Validate the same draw function, with independent stage and action inputs.
  const stages = {
    animal: ['young', 'adult', 'old', 'rest'],
    plant: ['root', 'sprout', 'flower', 'fruit', 'wilt', 'fall'],
    object: ['new', 'used', 'worn'],
  };
  function samples(type) {
    const list = [];
    const animal = type === 'animal';
    for (const [i, stage] of stages[type].entries()) {
      for (const [j, sky] of ['sun', 'rain', 'snow', 'cloud', 'sun', 'cloud'].entries()) {
        const phase = (j + 0.5) / 6;
        const action = animal ? ['idle','walk','jump','eat','eat','sleep'][j]
          : type === 'object' ? (j % 2 ? 'use' : 'idle')
          : stage === 'flower' ? 'bloom' : stage === 'fall' ? 'drop' : 'idle';
        const feed = action === 'eat', facing = j % 2 ? -1 : 1;
        const progress = (i + phase) / stages[type].length;
        const env = {
          sky, sun: sky === 'sun', rain: sky === 'rain', snow: sky === 'snow', night: j === 5,
          hour: j === 5 ? 22 : 10, minute: 30, temperature: sky === 'snow' ? -5 : 20,
          wind: j === 3 ? 1 : 0.4, x: 300, y: 140, terrain: 'meadow', hover: feed,
          kakaPresent: !!j, kakaX: 300 + facing * 60, kakaY: 140, kakaDx: facing * 60, kakaDy: 0,
          kakaDistance: j ? 60 : Infinity, kakaState: feed ? 'feed' : j ? 'approach' : 'away',
        };
        const r = { time: list.length * 0.19, stage, phase, action, age: progress * (animal ? 48 : 24),
          growth: clamp(progress * 3), wear: clamp(progress * 3 - 2), hop: action === 'jump' ? 1 : 0,
          feeding: feed, offer: feed ? phase : 0, food: feed ? 'fruit' : '', facing };
        list.push({ env, r });
      }
    }
    return list;
  }
  async function check(design) {
    let worker;
    try {
      worker = await open(design.source);
      const { result } = await worker.send({ type: design.type, frames: samples(design.type) }, 10000);
      return ['ok','empty','clipped','slow','unsupported'].includes(result) ? result : 'failed';
    } catch {
      return 'unsupported';
    } finally {
      worker?.close();
    }
  }

  async function verify(life, id) {
    if (life.checking === id) return;
    life.checking = id;
    try {
      const { design } = await life.request({ op: 'proof', id });
      if (!design) return;
      const result = await check(design);
      if (!document.hidden && life.checking === id && !life.visitor)
        await life.request({ op: 'proof', id, result });
    } catch {
      // The resident can reclaim the pending proof on the next heartbeat.
    } finally {
      if (life.checking === id) life.checking = null;
    }
  }

  function phaseOf({stage, growth, wear, age}) {
    switch (stage) {
      case 'young': return growth;
      case 'adult': return clamp((age - 12) / (20 + 16 * 0.18));
      case 'old': return clamp((wear - 0.18) / 0.44);
      case 'rest': return clamp((wear - 0.62) / 0.38);
      case 'root': return clamp(growth / 0.16);
      case 'sprout': return clamp((growth - 0.16) / 0.4);
      case 'flower': return clamp((growth - 0.56) / 0.44);
      case 'fruit': return clamp((age - 2) / (14 + 8 * 0.12));
      case 'wilt': return clamp((wear - 0.12) / 0.6);
      case 'fall': return clamp((wear - 0.72) / 0.28);
      case 'new': return clamp(age / (8 + 16 * 0.15));
      case 'used': return clamp((wear - 0.15) / 0.5);
      case 'worn': return clamp((wear - 0.65) / 0.35);
    }
  }

  function snapshot(life, item, t, motion, stage, action, weather, thumbnail) {
    const preview = !!motion?.previewWeather;
    const { env, request: r } = window.KakaProgram.snapshot(life, item, t, motion, stage, action, weather, thumbnail || preview);
    if (thumbnail) {
      Object.assign(r, { age: item.type === 'animal' ? 18 : 3, growth: 1, wear: 0 });
      Object.assign(env, { sun: true, night: false, wind: 0.3 });
    }
    env.sky = env.snow ? 'snow' : env.rain ? 'rain' : env.sun ? 'sun' : 'cloud';
    if (!env.kakaPresent) env.kakaDistance = Infinity;
    if (item.art?.key && !thumbnail && !preview) {
      // Give copies independent idle rhythms without changing their growth clocks.
      r.time += (parseInt(item.id.slice(-4), 16) || 0) / 4096;
      const job = life.pet.show?.directive?.job;
      if (item.type === 'object' && (env.hover || env.kakaDistance < 38 || working(item.kind, job))) r.action = 'use';
    }
    if (preview && action === 'eat') {
      Object.assign(r, { feeding: true, offer: clamp((t - 3.02) / 0.98), food: 'fruit' });
      Object.assign(env, { kakaPresent: true, kakaDx: 48, kakaDistance: 48, kakaX: 48, kakaState: 'feed' });
    }
    r.phase = thumbnail ? 0.55 : phaseOf(r);
    return { type: item.type, env, r };
  }

  function working(kind, job) {
    if (!job) return false;
    const picking = job.op === 'harvest' || (job.op === 'feed' && job.plant);
    switch (kind) {
      case 'pump':
      case 'snowman':
      case 'bridge': return job.op === 'water';
      case 'swing': return job.op === 'shift' && job.kind === 'fodder';
      case 'cart': return picking || job.op === 'unload';
      case 'magic': return !!job.prospect;
      case 'farm':
      case 'mill': return picking;
      case 'letter': return picking && (job.kind === 'bed' || job.kind === 'plant');
      case 'build': return job.op === 'feed';
      case 'tent': return job.op === 'shift' && job.step === job.total;
      case 'factory':
      case 'lantern': return job.op === 'shift';
      default: return false;
    }
  }

  function designFor(life, {id, art}) {
    let library = libraries.get(life);
    if (!library) libraries.set(life, library = new Map());
    // Copies share source, never motion, age or worker state.
    const key = art.key || id;
    if (!library.has(key)) {
      if (library.size >= 64) library.delete(library.keys().next().value);
      const source = life.request({ op: 'artwork', id }).then(({design}) => {
        if (design?.version !== 3 || !design.source) throw Error('Missing artwork');
        return design.source;
      }).catch(error => {
        library.delete(key);
        throw error;
      });
      library.set(key, source);
    }
    return library.get(key);
  }

  function show(canvas, bitmap, { type, r }, opacity, fall) {
    const ctx = canvas.getContext('2d');
    const hop = r.action === 'jump' ? r.hop : 0;
    const width = 36 * canvas.width / canvas.height;
    const scale = canvas.height / 36;
    ctx.save();
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, width, 36);
    ctx.globalAlpha = opacity;
    ctx.fillStyle = '#304d7152';
    ctx.beginPath();
    ctx.ellipse(width / 2, 31, width > 36 ? width / 2 - 3 : 12 - hop * 3, 1.8, 0, 0, Math.PI * 2);
    ctx.fill();
    const size = type === 'animal' ? 30 : 35;
    ctx.translate(width / 2, 31 - 5 * hop);
    if (fall) {
      ctx.rotate(fall * 0.9);
      ctx.scale(1 - fall, 1 - fall);
    }
    ctx.scale(r.facing, 1);
    ctx.imageSmoothingQuality = 'high';
    const draw = (x, y, s) => ctx.drawImage(bitmap, x - s / 2, y - s * 224 / 256, s, s);
    if (width > 36) {
      // A bed consists of three staggered clumps sharing one harvest clock.
      draw(-32, -0.5, 37);
      ctx.scale(-1, 1);
      draw(-32, 0, 38);
      draw(1, 1, 40);
    } else draw(0, 0, size);
    ctx.restore();
  }

  async function run(slot, canvas, life) {
    slot.busy = true;
    clearTimeout(slot.expiry);
    try {
      if (!slot.worker) slot.worker = await open(await designFor(life, slot.item));
      while (slot.next && instances.get(canvas) === slot && canvas.isConnected) {
        const frame = slot.next;
        slot.next = null;
        const { bitmap, intent } = await slot.worker.send(frame.input, 2500);
        if (!bitmap) throw Error('Canvas failed');
        try {
          if (instances.get(canvas) !== slot || slot.next?.thumbnail) continue;
          const { r } = frame.input;
          show(canvas, bitmap, frame.input, frame.opacity, frame.motion?.fall);
          if (frame.motion && !r.preview) {
            const sign = x => Number.isFinite(x) ? Math.sign(x) : undefined;
            frame.motion.intent = { face: sign(intent?.facing), walk: sign(intent?.walk), jump: intent?.jump === true };
          }
        } finally { bitmap.close(); }
      }
    } catch {
      slot.retry = Date.now() + 60000;
      slot.failed = true;
      if (instances.get(canvas) === slot && canvas.isConnected && slot.thumbnail) {
        // A stationary card has no subsequent animation tick to draw its fallback.
        window.KakaPiece.paint(canvas, life, slot.item, 0, null, true);
      }
    } finally {
      slot.busy = false;
      function release() {
        slot.worker?.close();
        slot.worker = null;
      }
      if (slot.failed || !canvas.isConnected || slot.thumbnail || instances.get(canvas) !== slot) release();
      else slot.expiry = setTimeout(release, 3000);
    }
  }

  // Limit simultaneous cold starts when opening a large collection.
  const queue = [];
  let loading = 0;
  function drain() {
    while (queue.length && loading < 3) {
      const task = queue.shift();
      loading++;
      task().finally(() => { loading--; drain(); });
    }
  }
  function reset(canvas) {
    const slot = instances.get(canvas);
    if (!slot) return;
    instances.delete(canvas);
    clearTimeout(slot.expiry);
    slot.worker?.close();
  }
  // Keep only hovered cards. Copy premultiplied pixels without a CPU readback.
  function remember(canvas) {
    if (thumbnails.has(canvas)) return;
    const slot = instances.get(canvas);
    if (!slot?.thumbnail || slot.busy || slot.failed) return;
    const copy = new OffscreenCanvas(canvas.width, canvas.height);
    copy.getContext('2d').drawImage(canvas, 0, 0);
    thumbnails.set(canvas, { id: slot.id, copy });
  }
  function paint(canvas, life, item, t, motion, weather, state, thumbnail) {
    let slot = instances.get(canvas);
    if (thumbnail) {
      if (slot?.id === item.id && slot.thumbnail && !slot.failed) return true;
      const saved = thumbnails.get(canvas);
      if (saved?.id === item.id) {
        reset(canvas);
        const ctx = canvas.getContext('2d');
        ctx.save();
        ctx.resetTransform();
        ctx.globalCompositeOperation = 'copy';
        ctx.drawImage(saved.copy, 0, 0);
        ctx.restore();
        thumbnails.delete(canvas);
        instances.set(canvas, { id: item.id, thumbnail: true });
        return true;
      }
    }
    if (!slot || slot.id !== item.id) {
      reset(canvas);
      slot = { id: item.id };
      instances.set(canvas, slot);
    }
    if (slot.failed && Date.now() < slot.retry) return false;
    slot.failed = false;
    slot.item = item;
    const [stage, pose] = window.KakaDrawing.stage(item, state, motion, thumbnail);
    const using = weather.harvesting && (!item.art.key || motion?.previewWeather);
    const action = item.type === 'object' && using && !thumbnail ? 'use' : pose;
    const input = snapshot(life, item, t, motion, stage, action, weather, thumbnail);
    slot.thumbnail = thumbnail;
    slot.next = { input, motion, thumbnail, opacity: thumbnail ? 1 : window.KakaPiece.opacity(item) };
    if (!slot.busy) {
      if (thumbnail) {
        slot.busy = true;
        queue.push(async () => {
          if (!canvas.isConnected || instances.get(canvas) !== slot) { slot.busy = slot.thumbnail = false; return; }
          await run(slot, canvas, life);
        });
        queueMicrotask(drain);
      } else void run(slot, canvas, life);
    }
    return true;
  }
  window.KakaCanvas = { paint, reset, remember, check, verify, phaseOf, snapshot };
})();
