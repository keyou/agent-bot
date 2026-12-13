// Positions are CSS pixels, velocities are pixels/second. Surfaces are one-way:
// the earliest crossing wins even when a frame spans several thin text rows.
(() => {
  const gravity = 920;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  function field(life, width, height) {
    const weather = life?.state?.weather;
    const snow = life?.state?.sky === 'snow' || weather?.snow > 0;
    return {
      width,
      height,
      gravity,
      wind: clamp(weather?.wind || 0, 0, 60) * 1.4,
      friction: snow ? 1.1 : 3.8,
      restitution: snow ? 0.24 : 0.58,
      floors: life?.terrain?.rows ?? [],
    };
  }
  // Integrate with a bounded fixed step. A supported body falls when its floor
  // moves away or its centre of mass crosses the edge.
  function advance(body, seconds, world, hit) {
    const { width, height, floors, friction, restitution, wind } = world;
    const r = body.radius;
    const step = 1 / 120;
    body.remaining = (body.remaining || 0) + seconds;
    while (body.remaining + 1e-10 >= step) {
      body.remaining -= step;
      const x = body.x,
        y = body.y;
      body.vx += wind * (body.drag ?? 0) * step;
      body.vy += world.gravity * step;
      body.x += body.vx * step;
      body.y += body.vy * step;
      if (body.x < r || body.x > width - r) {
        body.x = clamp(body.x, r, width - r);
        body.vx *= -restitution;
      }
      if (body.y < r && body.vy < 0) {
        body.y = r;
        body.vy *= -restitution;
      }
      if (body.vy <= 0) continue;
      let floor = height;
      let id = 'bottom';
      for (const row of floors) {
        if (row.y >= floor || row.y < y + r - 0.001 || row.y > body.y + r) continue;
        const crossing = x + ((body.x - x) * (row.y - r - y)) / (body.y - y);
        if (crossing < row.a || crossing > row.b) continue;
        floor = row.y;
        id = row.id;
      }
      if (body.y + r < floor) {
        body.support = null;
        continue;
      }
      const speed = body.vy;
      body.y = floor - r;
      if (speed > 60 && hit) hit({ x: body.x, y: floor, id, speed });
      body.vy = speed * restitution > 48 ? -speed * restitution : 0;
      body.support = body.vy ? null : id;
      body.vx *= Math.exp(-friction * step);
    }
    return body;
  }

  // Choose the launch impulse from the live landing height. Both legs use the
  // same gravity, even for jumps between ledges at different heights.
  function jump(a, b, u, lift) {
    const peak = Math.min(a.y, b.y) - lift;
    const up = Math.sqrt((2 * (a.y - peak)) / gravity);
    const down = Math.sqrt((2 * (b.y - peak)) / gravity);
    const t = (up + down) * u;
    return {
      x: a.x + (b.x - a.x) * u,
      y: peak + (gravity * (t - up) ** 2) / 2,
      size: a.size + (b.size - a.size) * u,
    };
  }

  // Cut a temporary hole only in kaka's own sprite. No z-index or layout
  // changes to the application, including when a control has a transparent fill.
  function occlusion(box, x, y, size) {
    const pad = size * 0.3;
    const left = x - size / 2,
      top = y - size / 2;
    const l = Math.max(-pad, box.left - left),
      t = Math.max(-pad, box.top - top);
    const r = Math.min(size + pad, box.right - left),
      b = Math.min(size + pad, box.bottom - top);
    if (l >= r || t >= b) return '';
    const d = Math.min(box.radius || 0, (r - l) / 2, (b - t) / 2);
    const outer = 'M' + -pad + ' ' + -pad + 'H' + (size + pad) + 'V' + (size + pad) + 'H' + -pad + 'Z';
    const hole =
      'M' +
      (l + d) +
      ' ' +
      t +
      'H' +
      (r - d) +
      'Q' +
      r +
      ' ' +
      t +
      ' ' +
      r +
      ' ' +
      (t + d) +
      'V' +
      (b - d) +
      'Q' +
      r +
      ' ' +
      b +
      ' ' +
      (r - d) +
      ' ' +
      b +
      'H' +
      (l + d) +
      'Q' +
      l +
      ' ' +
      b +
      ' ' +
      l +
      ' ' +
      (b - d) +
      'V' +
      (t + d) +
      'Q' +
      l +
      ' ' +
      t +
      ' ' +
      (l + d) +
      ' ' +
      t +
      'Z';
    return 'path(evenodd, "' + outer + hole + '")';
  }
  window.KakaPhysics = { field, advance, jump, occlusion };
})();
