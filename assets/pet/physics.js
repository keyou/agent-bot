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

  // The hook catches the lip under the destination's feet. The other end
  // of the line is the centre of the climbing glove, not the sprite origin.
  const reach = 0.38, wrist = 0.065, sole = 0.455;
  function grapplePlan(a, b) {
    if (!a || !b) return null;
    const side = Math.sign(b.x - a.x) || 1;
    const anchor = { x: b.x, y: b.y + sole * b.size };
    const hand = { x: a.x + side * reach * a.size, y: a.y + wrist * a.size };
    const dx = hand.x - anchor.x, rise = hand.y - anchor.y;
    const length = Math.hypot(dx, rise);
    if (rise < Math.max(22, a.size * 0.5, Math.abs(dx) * 0.35) ||
        Math.hypot(b.x - a.x, b.y - a.y) > 815 || anchor.y < 12) return null;
    // Solve the outgoing ballistic arc so the tip arrives on the downward leg.
    const lift = Math.min(anchor.y - 10, clamp(length * 0.09, 7, 44));
    const vy = -Math.sqrt(2 * gravity * (rise + lift));
    const hit = (Math.sqrt(2 * gravity * lift) - vy) / gravity;
    const pull = hit + 0.2 + length / 2400;
    // Smooth winch acceleration, with braking slower than free fall.
    const reel = 0.48 + Math.sqrt(6 * length / gravity) + length / 670;
    return { a, b, anchor, hand, side, length, vy, hit, pull, reel, duration: pull + reel + 0.38 };
  }

  function grapple(plan, seconds, width, height) {
    const { a, b, anchor, hand, side, length, vy, hit, pull, reel, duration } = plan;
    const t = clamp(seconds, 0, duration);
    if (t < pull) {
      const flight = Math.min(t, hit);
      const tip = t >= hit ? anchor : {
        x: hand.x + (anchor.x - hand.x) * flight / hit,
        y: hand.y + vy * flight + gravity * flight ** 2 / 2,
      };
      return { pos: a, hand, tip, lift: 0, mantle: 0 };
    }
    const smooth = (u) => u * u * (3 - 2 * u);
    const u = Math.min(1, (t - pull) / reel);
    const lift = smooth(u);
    const size = a.size + (b.size - a.size) * lift;
    // Integrate the tangential component of gravity in fixed ticks. The
    // braked spool absorbs spin-up from reeling in. Sample by elapsed time
    // so throttled tabs and fast displays take the same path.
    const swing = plan.swing ??= [{ angle: Math.atan2(hand.x - anchor.x, hand.y - anchor.y), spool: 1 }];
    const ticks = u * reel * 120;
    while (swing.length <= Math.ceil(ticks)) {
      const i = swing.length - 1;
      const { angle, spool } = swing[i];
      const r = Math.max(8, length * spool * (1 - smooth(i / (120 * reel))));
      const w = Math.sqrt(gravity / r) / 120;
      const speed = (angle - swing[Math.max(0, i - 1)].angle) * (1 - 1.25 * w);
      const next = angle + speed - w * w * Math.sin(angle);
      // Floor contact unloads the rope. Take up that slack instead of
      // forcing the body sideways to maintain the nominal radius.
      const k = smooth(Math.min(1, (i + 1) / (120 * reel)));
      const floor = height - (sole - wrist) * (a.size + (b.size - a.size) * k) - anchor.y;
      const drop = length * (1 - k) * Math.cos(next);
      swing.push({ angle: next, spool: drop > 0 ? clamp(floor / drop, 0, spool) : spool });
    }
    const lo = swing[Math.floor(ticks)], hi = swing[Math.ceil(ticks)];
    const angle = lo.angle + (hi.angle - lo.angle) * (ticks % 1);
    const radius = length * (1 - lift) * (lo.spool + (hi.spool - lo.spool) * (ticks % 1));
    const grip = { x: anchor.x + radius * Math.sin(angle), y: anchor.y + radius * Math.cos(angle) };
    const mantle = smooth(clamp((t - pull - reel) / (duration - pull - reel), 0, 1));
    const pos = {
      x: clamp(grip.x - side * size * reach * (1 - mantle), size * 0.4, width - size * 0.4),
      y: grip.y - size * (wrist + (sole - wrist) * mantle),
      size,
    };
    return { pos, hand: grip, tip: anchor, lift, mantle };
  }

  // A light cable pays out freely during the throw. Verlet particles retain
  // momentum as the hook slows or catches. A segment can pull, never push.
  function ropeStep(rope, frame, t, plan, height) {
    const { hand, tip } = frame;
    const nodes = rope.nodes, count = nodes.length - 1;
    const span = Math.hypot(hand.x - tip.x, hand.y - tip.y);
    if (t <= plan.hit) rope.paid = Math.max(rope.paid, span * 1.022);
    const loose = clamp((plan.pull - t) / (plan.pull - plan.hit), 0, 1);
    // The winch preloads the cable as it takes the weight of the climber.
    const limit = (span * (1 - 0.012 * (1 - loose)) + Math.max(0, rope.paid - span) * loose) / count;
    const head = nodes[0], tail = nodes[count];
    for (let i = 1; i < count; i++) {
      const n = nodes[i], k = i / count;
      // Transport along the moving chord before integrating the free motion.
      const x = n.x + (hand.x - head.x) * (1 - k) + (tip.x - tail.x) * k;
      const y = n.y + (hand.y - head.y) * (1 - k) + (tip.y - tail.y) * k;
      n.x = x + (n.x - n.px) * 0.96;
      n.y = Math.min(height, y + (n.y - n.py) * 0.96 + gravity / 120 ** 2);
      n.px = x;
      n.py = y;
    }
    nodes[0] = hand;
    nodes[count] = tip;
    for (let pass = 0; pass < 12; pass++) {
      for (let j = 0; j < count; j++) {
        const i = pass % 2 ? count - 1 - j : j;
        const a = nodes[i], b = nodes[i + 1];
        const dx = b.x - a.x, dy = b.y - a.y;
        const length = Math.hypot(dx, dy);
        if (length <= limit) continue;
        const stretch = (1 - limit / length) * (i === 0 || i === count - 1 ? 1 : 0.5);
        if (i > 0) { a.x += dx * stretch; a.y += dy * stretch; }
        if (i < count - 1) { b.x -= dx * stretch; b.y -= dy * stretch; }
      }
    }
  }

  function grappleRope(plan, seconds, width, height, frame) {
    const ticks = Math.floor(seconds * 120);
    if (!plan.rope || plan.rope.tick > ticks) {
      const { x, y } = plan.hand;
      plan.rope = { tick: 0, paid: 0, nodes: Array.from({ length: 13 }, () => ({ x, y, px: x, py: y })) };
    }
    const rope = plan.rope;
    while (rope.tick < ticks) {
      const t = ++rope.tick / 120;
      ropeStep(rope, grapple(plan, t, width, height), t, plan, height);
    }
    const start = rope.nodes[0], end = rope.nodes.at(-1);
    return rope.nodes.map((n, i) => {
      const k = i / (rope.nodes.length - 1);
      return [
        n.x + (frame.hand.x - start.x) * (1 - k) + (frame.tip.x - end.x) * k,
        n.y + (frame.hand.y - start.y) * (1 - k) + (frame.tip.y - end.y) * k,
      ];
    });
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
  window.KakaPhysics = { field, advance, jump, grapplePlan, grapple, grappleRope, occlusion };
})();
