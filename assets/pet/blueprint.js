(() => {
  // Only validated drawing tuples enter this renderer. Coordinates are in a 36px cell.
  const { sin, cos, PI } = Math;
  function draw(c, [form, color, x, y, w, h, angle]) {
    c.save();
    c.translate(x, y);
    c.rotate((angle * PI) / 180);
    c.scale(w / 2, h / 2);
    c.beginPath();
    if (form === 'oval') c.arc(0, 0, 1, 0, 2 * PI);
    else if (form === 'box') c.rect(-1, -1, 2, 2);
    else if (form === 'leaf') {
      c.moveTo(0, -1);
      c.bezierCurveTo(1.33, -0.42, 1.33, 0.42, 0, 1);
      c.bezierCurveTo(-1.33, 0.42, -1.33, -0.42, 0, -1);
    } else {
      const tip = form === 'triangle';
      c.moveTo(0, -1);
      c.lineTo(1, tip ? 1 : 0);
      if (!tip) c.lineTo(0, 1);
      c.lineTo(-1, tip ? 1 : 0);
    }
    c.closePath();
    c.fillStyle = color;
    c.fill();
    c.restore();
  }
  function stage(item, phase, motion, preview) {
    const age = item.progress,
      wear = item.wear;
    if (item.type === 'animal') {
      if (preview) return ['adult', 'idle'];
      if (!motion?.walking && ['熟睡', '打盹'].includes(phase)) return ['rest', 'sleep'];
      return [
        age < 1 ? 'young' : wear > 0.18 ? 'old' : 'adult',
        motion?.eating ? 'eat' : motion?.hop > 0 ? 'jump' : motion?.walking ? 'walk' : 'idle',
      ];
    }
    if (item.type === 'plant') {
      if (preview) return ['fruit', 'idle'];
      if (wear >= 0.72) return ['fall', 'drop'];
      if (wear >= 0.12) return ['wilt', 'idle'];
      if (age < 0.16 && !item.regrowing) return ['root', 'idle'];
      if (age < 0.56) return ['sprout', 'idle'];
      if (age < 1) return ['flower', 'bloom'];
      return ['fruit', 'idle'];
    }
    return [preview || wear < 0.15 ? 'new' : wear < 0.65 ? 'used' : 'worn', 'idle'];
  }
  function accent(a, effect, t) {
    const p = (t * 0.72) % 1;
    if (effect === 'drip') {
      for (const x of [6, 16, 29]) a.oval(x, 2 + ((x * 0.1 + p) % 1) * 28, 0.85, 1.7, '#7dceff');
    } else if (effect === 'frost') {
      a.oval(18, 31, 13, 1.7, '#d3edff');
      for (const x of [6, 21, 30])
        a.oval(x + sin(t + x) * 2, 3 + ((x * 0.2 + p) % 1) * 22, 1.3, 1.3, '#f3fbff');
    } else if (effect === 'shade') {
      a.oval(17, 31, 14, 1.5, '#404c9866');
      a.oval(6 + sin(t), 11 + cos(t), 1, 0.95, '#ffe584');
    } else if (effect === 'dew') {
      for (const x of [8, 28]) a.oval(x, 16 + sin(t + x), 1.3, 1.6, '#99e8fe');
    } else if (effect === 'flutter') {
      a.line('#92cebe', 1.3, 3 + 8 * p, 15, 7 + 8 * p, 14, 9 + 8 * p, 13);
      a.line('#92cebe', 1.3, 23 + 5 * p, 8, 29 + 5 * p, 7);
    } else if (effect) {
      const x = 28,
        y = 7 + sin(t * 2),
        r = 1.6 + sin(t * 3);
      const color = effect === 'spark' ? '#ffd368' : '#fff5bb';
      a.line(color, 1.3, x - r, y, x + r, y);
      a.line(color, 1.3, x, y - r, x, y + r);
    }
  }
  function render(a, item, weather, t, motion, phase, preview, life) {
    const c = a.c,
      b = item.art;
    const [frame, pose] = stage(item, phase, motion, preview);
    const using =
      b.type === 'object' &&
      !preview &&
      (b.use === 'shelter' ? weather.rain || weather.snow : weather.harvesting);
    const action = using ? 'use' : pose;
    if (b.version === 2) {
      const hop = action === 'jump' ? motion.hop : 0;
      a.oval(18, 31, 12 - hop * 3, 1.9, '#304d7152');
      c.save();
      if (motion?.dir < 0) {
        c.translate(36, 0);
        c.scale(-1, 1);
      }
      c.translate(0, -5 * hop);
      if (b.type === 'animal') {
        // Reserve space above the ears for the full jump, keeping feet at y=31.
        c.translate(18, 31);
        c.scale(0.82, 0.82);
        c.translate(-18, -31);
      }
      window.KakaProgram.paint(c, life, item, t, motion, frame, action, weather, preview || !!motion?.previewWeather);
      c.restore();
      return;
    }
    const [part, dx, dy, angle, ms] = b.actions[action];
    const sky = weather.snow
      ? 'snow'
      : weather.rain
        ? 'rain'
        : weather.wind > 0.48
          ? 'wind'
          : weather.night
            ? 'night'
            : weather.sun
              ? 'sun'
              : null;
    const [target, tilt, fx] = b.weather[sky] || [];
    const wave = (t * 2000 * PI) / ms;
    const u = action === 'drop' ? ((t * 1000) / ms) % 1 : action === 'jump' ? motion.hop : sin(wave);
    const ids = b.stages[frame];
    const hop = action === 'jump' ? motion.hop : 0;
    a.oval(18, 31, 12 - hop * 3, 1.9, '#304d7152');
    c.save();
    c.translate(18, 31);
    if (motion?.dir < 0) c.scale(-1, 1);
    if (hop) {
      // The ground shadow stays put. Move every part on the same ballistic arc.
      c.translate(dx * hop * 0.3, -hop * Math.min(5.5, 3 + Math.abs(dy)));
      c.rotate((Math.max(-8, Math.min(8, angle)) * PI * hop) / 180);
    }
    if (action === 'walk') c.translate(0, -Math.abs(u) * 1.2);
    if (action === 'sleep') c.scale(1, 0.98 + u * 0.023);
    if (action === 'eat') {
      c.translate(0, 0.6 * u);
      c.rotate(0.055 * (1 + u));
    }
    if (action === 'use') c.scale(1, 1 + 0.045 * u);
    if (action === 'bloom') c.rotate(0.05 * u);
    c.translate(-18, -31);
    const local = !hop && ids.includes(part);
    if (!local && !hop) c.translate(dx * u * 0.2, dy * u * 0.2);
    for (const id of ids) {
      const layer = b.layers[id];
      c.save();
      const moving = local && part === id;
      const responding = target === id;
      if (moving || responding) {
        const [, , x, y] = layer[0];
        const nod = moving ? angle * u : 0;
        const lean = responding ? tilt * (0.6 + 0.35 * sin(2 * t)) : 0;
        c.translate(x + (moving ? dx * u : 0), y + (moving ? dy * u : 0));
        c.rotate(((nod + lean) * PI) / 180);
        c.translate(-x, -y);
      }
      for (const primitive of layer) draw(c, primitive);
      c.restore();
    }
    c.restore();
    accent(a, fx, t);
    if (action === 'sleep') {
      const y = 6 + sin(t * 2);
      a.line(a.dark ? '#a4d5fc' : '#45668b', 1.25, 5, y, 9, y, 5, y + 4, 9, y + 4);
    }
  }
  window.KakaDrawing = { render, stage, draw };
})();
