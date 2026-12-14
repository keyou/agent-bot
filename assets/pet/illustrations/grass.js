Kaka.define({
  type: "plant",
  name: "小草甸",
  use: "plant",

  draw(c, env, r, a) {
    const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
    const unit = x => clamp(x, 0, 1);
    const number = (x, fallback) => Number.isFinite(x) ? x : fallback;
    const mix = (x, y, u) => x + (y - x) * u;
    const smooth = (lo, hi, x) => {
      const u = unit((x - lo) / (hi - lo));
      return u * u * (3 - 2 * u);
    };
    const pulse = (lo, peak, hi, x) =>
      smooth(lo, peak, x) * (1 - smooth(peak, hi, x));

    const stage = r.stage || "fruit";
    const action = r.action || "idle";
    const phase = unit(number(r.phase, 0));
    const time = number(r.time, 0);
    const facing = r.facing === -1 ? -1 : 1;
    const rain = env.rain || env.sky === "rain";
    const snow = env.snow || env.sky === "snow";
    const sun = env.sun || env.sky === "sun";
    const night = !!env.night;
    const wind = unit(number(env.wind, 0.12));
    const beat = (time % 7.2) * (2 * Math.PI / 7.2);
    const response = env.hover ? 0.85 : env.kakaPresent
      ? 1 - smooth(22, 112, number(env.kakaDistance, 80))
      : 0;
    const gaze = facing * response * clamp(number(env.kakaDx, 0) / 48, -1, 1);

    let elapsed = phase * 2.7;
    if (a && a.state) {
      let motion = a.state.meadowMotion;
      if (!motion || motion.action !== action || motion.stage !== stage || time < motion.start) {
        motion = { action, stage, start: time };
        a.state.meadowMotion = motion;
      }
      elapsed = time - motion.start;
    }
    const bloom = action === "bloom" ? (elapsed % 2.7) / 2.7 : -1;
    const drop = action === "drop" ? (elapsed % 2.7) / 2.7 : -1;
    const wilt = stage === "wilt";
    const fall = stage === "fall";
    const sprout = stage === "sprout";
    const flower = stage === "flower";
    const maturity = flower ? mix(0.28, 0.76, smooth(0, 1, phase)) : 1;
    const dryness = unit(
      (fall ? mix(0.78, 0.96, phase) : wilt ? mix(0.26, 0.75, phase) : 0) +
      0.07 * unit(number(r.wear, 0))
    );
    const droop = fall ? mix(0.76, 1, phase) : wilt ? mix(0.23, 0.73, phase) : 0;
    const growth = 0.98 + 0.03 * unit(number(r.growth, 0.7));
    const foliage = growth * (sprout ? mix(0.46, 0.73, smooth(0, 1, phase))
      : flower ? mix(0.87, 0.99, smooth(0, 1, phase)) : 1);

    const rgb = hex => {
      const value = parseInt(hex.slice(1), 16);
      return [value >> 16, (value >> 8) & 255, value & 255];
    };
    const blend = (from, to, u) => from.map((channel, i) => mix(channel, to[i], u));
    const dusk = rgb("#41394a");
    const wetTone = rgb("#455d43");
    const lit = (channels, opacity) => {
      if (rain && !snow) channels = blend(channels, wetTone, 0.065);
      if (night) channels = blend(channels, dusk, 0.27);
      return `rgba(${channels.map(Math.round).join(",")},${opacity})`;
    };
    const solid = (hex, opacity = 1) => lit(rgb(hex), opacity);
    const green = (fresh, dry, opacity = 1) =>
      lit(blend(rgb(fresh), rgb(dry), dryness), opacity);
    const gold = (bud, ripe, dry, opacity = 1) =>
      lit(blend(blend(rgb(bud), rgb(ripe), maturity), rgb(dry), dryness), opacity);

    function gradient(x0, y0, x1, y1, stops) {
      const g = c.createLinearGradient(x0, y0, x1, y1);
      for (const [offset, color] of stops) g.addColorStop(offset, color);
      return g;
    }

    function paint(path, fill, stroke, width) {
      if (fill) {
        c.fillStyle = fill;
        c.fill(path);
      }
      if (stroke) {
        c.strokeStyle = stroke;
        c.lineWidth = width;
        c.stroke(path);
      }
    }

    function spline(points, closed = false) {
      const path = new Path2D();
      const count = points.length;
      const get = i => points[closed ? (i + count) % count : clamp(i, 0, count - 1)];
      path.moveTo(points[0].x, points[0].y);
      for (let i = 0; i < count - (closed ? 0 : 1); i++) {
        const a0 = get(i - 1);
        const a1 = get(i);
        const a2 = get(i + 1);
        const a3 = get(i + 2);
        path.bezierCurveTo(
          a1.x + (a2.x - a0.x) / 6, a1.y + (a2.y - a0.y) / 6,
          a2.x - (a3.x - a1.x) / 6, a2.y - (a3.y - a1.y) / 6,
          a2.x, a2.y
        );
      }
      if (closed) path.closePath();
      return path;
    }

    const clusters = [
      {
        x: 56, lean: -12, stem: 48, ear: 0.84,
        back: [
          { x: -5, y: 215, reach: -29, height: 60, width: 12, bow: 4, tone: 0, young: true },
          { x: 2, y: 216, reach: 26, height: 61, width: 11, bow: -5, tone: 1 }
        ],
        front: [
          { x: 2, y: 220, reach: 38, height: 31, width: 11, bow: -5, tone: 0, young: true },
          { x: -2, y: 221.7, reach: -35, height: 36, width: 14, bow: 1, tone: 2, catchSeed: true }
        ]
      },
      {
        x: 127, lean: 9, stem: 46, ear: 1,
        back: [
          { x: -4, y: 215, reach: -28, height: 64, width: 12, bow: 3, tone: 0, young: true },
          { x: 3, y: 216, reach: 24, height: 66, width: 14, bow: -5, tone: 1 }
        ],
        front: [
          { x: -1, y: 221.1, reach: -42, height: 43, width: 15, bow: 2, tone: 1 },
          { x: 3, y: 221.8, reach: 40, height: 41, width: 16, bow: -3, tone: 2, young: true, catchSeed: true }
        ]
      },
      {
        x: 197, lean: 12, stem: 43, ear: 0.88,
        back: [
          { x: -3, y: 216, reach: -22, height: 62, width: 11, bow: 3, tone: 0, young: true },
          { x: 4, y: 215, reach: 28, height: 58, width: 12, bow: -2, tone: 1 }
        ],
        front: [
          { x: -2, y: 220, reach: -39, height: 30, width: 11, bow: 4, tone: 0 },
          { x: 2, y: 221.6, reach: 36, height: 36, width: 14, bow: -2, tone: 1, young: true, catchSeed: true }
        ]
      }
    ];

    const leaves = [
      ["#cde197", "#94ba66", "#679b50", "#4a7442"],
      ["#e0eea5", "#afd578", "#7cb651", "#4e803e"],
      ["#eef4b1", "#c4df7c", "#8cbc52", "#52843e"]
    ];
    const parchment = ["#e7d298", "#baab6d", "#8e884e", "#655e3d"];
    const samples = [0, 0.09, 0.19, 0.32, 0.46, 0.60, 0.73, 0.84, 0.94, 1];

    function releaseFor(index) {
      if (fall) return (0.22 + phase * 1.06 - [0.20, 0.02, 0.38][index]) / 0.62;
      return index === 1 && drop >= 0 ? (drop - 0.20) / 0.52 : -1;
    }

    function makeBlade(spec, tuft, index, layer, front) {
      const lag = index * 0.83 + layer * 0.62 + (front ? 0.48 : 0);
      const bow = facing * (
        0.6 + 2.8 * wind + (0.45 + 1.3 * wind) * Math.sin(beat + lag)
      );
      const flick = facing * (1.25 + 2.5 * wind) * Math.sin(beat + lag - 1.1);
      const open = pulse(0.03, 0.28, 0.65, bloom - index * 0.09 - layer * 0.03);
      const catchDip = spec.catchSeed ? pulse(0.34, 0.46, 0.64, releaseFor(index)) : 0;
      const cold = snow ? 0.11 : rain ? 0.045 : 0;
      const x = tuft.x + spec.x;
      const y = sprout ? mix(221.2, spec.y, phase) : spec.y;
      const size = foliage * (1 + 0.09 * open);
      const h = spec.height * size * (1 - 0.36 * droop - cold - (night ? 0.045 : 0)) +
        Math.sin(beat + lag - 0.5) * 1.0 * foliage - 3.5 * catchDip;
      const reach = spec.reach * size * (1 + 0.10 * droop);
      const tipX = clamp(x + reach + (bow - flick) * foliage + gaze * 2.3, 18.5, 237.5);
      const x1 = x + reach * 0.13 + spec.bow * size + bow * 0.25;
      const y1 = y - h * 0.43;
      const x2 = mix(x, tipX, 0.70) + spec.bow * size * 0.26 + flick * 0.23;
      const y2 = y - h * (front ? (spec.catchSeed ? 1.13 : 1.04) : 0.82);
      const tipY = y - h;

      function point(u, across = 0) {
        const v = 1 - u;
        const qx = v * v * v * x + 3 * v * v * u * x1 + 3 * v * u * u * x2 + u * u * u * tipX;
        const qy = v * v * v * y + 3 * v * v * u * y1 + 3 * v * u * u * y2 + u * u * u * tipY;
        const dx = v * v * (x1 - x) + 2 * v * u * (x2 - x1) + u * u * (tipX - x2);
        const dy = v * v * (y1 - y) + 2 * v * u * (y2 - y1) + u * u * (tipY - y2);
        const length = Math.max(0.01, Math.hypot(dx, dy));
        const radius = spec.width * size * (1 - 0.17 * droop) *
          Math.pow(Math.max(0, Math.sin(Math.PI * u)), 0.83) * (0.73 + 0.52 * u);
        return { x: qx - dy / length * radius * across, y: qy + dx / length * radius * across };
      }

      const farSide = samples.slice(1, -1).reverse().map(u => point(u, 1));
      const path = spline(samples.map(u => point(u, -1)).concat(farSide), true);
      return { spec, point, farSide, path, front, x, y, index, lag };
    }

    function drawDew(x, y, size, opacity) {
      const dropPath = new Path2D();
      dropPath.ellipse(x, y, size, size * 0.81, -0.28, 0, 2 * Math.PI);
      paint(dropPath, gradient(x - size, y - size, x + size, y + size, [
        [0, solid("#efffcf", 0.84 * opacity)],
        [0.44, solid("#b1e0b9", 0.33 * opacity)],
        [0.78, solid("#3d8468", 0.55 * opacity)],
        [1, solid("#c4eee0", 0.91 * opacity)]
      ]), solid("#396b50", 0.55 * opacity), 1.05);
      const shine = new Path2D();
      shine.ellipse(x - size * 0.28, y - size * 0.32, size * 0.36, size * 0.17, -0.38, 0, 2 * Math.PI);
      paint(shine, solid("#fbffdf", 0.95 * opacity));
    }

    function drawBlade(blade) {
      const { spec, point, farSide, path, front, x, y, index, lag } = blade;
      const top = point(0.81);
      const palette = leaves[spec.tone];
      const surface = gradient(top.x - 17, top.y - 14, x + 11, y + 4, [
        [0, green(palette[0], parchment[0])],
        [0.35, green(palette[1], parchment[1])],
        [0.72, green(palette[2], parchment[2])],
        [1, green(palette[3], parchment[3])]
      ]);
      const edge = green(front ? "#355337" : "#42613a", "#5a5037");
      paint(path, surface);

      c.save();
      c.clip(path);
      const ridge = point(0.55, -0.14);
      const flank = point(0.55, 1);
      const fold = spline(samples.map(u => point(u, -0.19 + 0.08 * Math.sin(Math.PI * u)))
        .concat(farSide), true);
      paint(fold, gradient(ridge.x, ridge.y, flank.x, flank.y, [
        [0, green("#547540", "#73563d", 0)],
        [0.70, green("#406e40", "#6e513f", 0.20)],
        [1, green("#455b47", "#68503e", 0.46)]
      ]));

      const heel = c.createRadialGradient(x + 1, y + 1, 0, x + 1, y + 1, front ? 22 : 16);
      heel.addColorStop(0, green("#314e32", "#534232", 0.68));
      heel.addColorStop(1, green("#314e32", "#534232", 0));
      paint(path, heel);

      const line = [0.37, 0.49, 0.63, 0.75, 0.85].map(u => point(u, -0.74));
      paint(spline(line), null, gradient(line[0].x, line[0].y, line[4].x, line[4].y, [
        [0, green("#f6ffce", "#fff1c8", 0)],
        [0.49, green("#f6ffce", "#fff1c8", sun && !night ? 0.79 : 0.62)],
        [1, green("#f6ffce", "#fff1c8", 0)]
      ]), (front ? 1.9 : 1.45) * (sprout ? 0.77 : 1));

      if (front && spec.width >= 14) {
        const rim = [0.24, 0.38, 0.52, 0.65, 0.75].map(u => point(u, 0.86));
        paint(spline(rim), null, gradient(rim[0].x, rim[0].y, rim[4].x, rim[4].y, [
          [0, green("#d8ec98", "#f2cf92", 0)],
          [0.58, green("#d8ec98", "#f2cf92", 0.53)],
          [1, green("#d8ec98", "#f2cf92", 0)]
        ]), 1.7);
      }

      if (snow && spec.catchSeed) {
        const side = spec.reach > 0 ? -1 : 1;
        const snowTop = point(0.75, 0.9 * side);
        const snowFoot = point(0.54, 0.22 * side);
        const cap = spline([
          point(0.49, 0.72 * side), point(0.60, 1.02 * side),
          point(0.75, 1.00 * side), point(0.86, 0.93 * side),
          point(0.91, 0.54 * side), point(0.80, 0.19 * side),
          point(0.72, 0.32 * side), point(0.63, 0.10 * side),
          point(0.56, 0.41 * side)
        ], true);
        paint(cap, gradient(snowTop.x, snowTop.y - 3, snowFoot.x, snowFoot.y + 3, [
          [0, solid("#fffdf0")],
          [0.53, solid("#f3f3e6")],
          [1, solid("#b8c3b9")]
        ]), solid("#829b82", 0.8), 1.5);
      } else if (spec.catchSeed && (rain || night || (index === 1 && response > 0.1))) {
        const bead = point(rain ? 0.61 + 0.12 * Math.sin(beat + lag) : 0.69, -0.15);
        drawDew(bead.x, bead.y, (index === 1 ? 4.5 : 3.2) * (sprout ? 0.7 : 1),
          rain ? 0.98 : night ? 0.74 : response);
      }

      c.restore();
      paint(path, null, edge, (front ? 4.0 : 3.1) * (sprout ? 0.77 : 1));
    }

    const earPath = new Path2D(`
      M -1 0
      C -7.8 -0.7 -12.7 -6.6 -12.4 -12.1
      C -12.3 -13.9 -11.3 -14.8 -9.6 -14.7
      C -13.7 -18.7 -13.1 -23.8 -11 -25.4
      C -10.1 -26.1 -9.1 -26.2 -8.0 -25.7
      C -10.3 -30.4 -8.6 -35.8 -5.4 -36.1
      C -4.7 -36.2 -4.2 -36.0 -3.8 -35.7
      C -4.0 -39.9 -1.4 -44.4 0.9 -44.2
      C 3.9 -44.0 7.0 -39.5 6.3 -34.9
      C 9.6 -35.6 11.6 -31.6 10.4 -27.5
      C 14.1 -26.8 14.7 -21.9 12.1 -17.6
      C 12.8 -14.6 10.8 -12.4 8.6 -10.8
      C 7.7 -5.6 3.7 -0.2 -1 0 Z
    `);
    const earFold = new Path2D(`
      M 0.9 -44.2
      C 4.9 -39.2 1.5 -33.4 4.0 -28.4
      C 6.6 -21.8 3.0 -19.4 4.5 -13.6
      C 6.1 -7.3 1.6 -2.6 -1 0
      L 18 4 L 19 -46 Z
    `);
    const seams = new Path2D(`
      M -9.6 -14.7 C -6.2 -14.3 -3.1 -12.2 -1.1 -9.2
      M -8 -25.7 C -5.6 -25.3 -2.3 -23.0 -0.8 -19.8
      M 11.4 -18.2 C 7.5 -17.5 4.6 -16.2 2.6 -13.6
      M 10.2 -27.7 C 6.7 -27.0 4.1 -25.2 2.5 -22.7
    `);
    const earLight = new Path2D(`
      M -6.0 -29.0 C -6.5 -31.7 -6.1 -33.3 -4.8 -34.2
      M -9.0 -19.6 C -9.9 -21.6 -9.6 -23.2 -8.6 -23.6
    `);
    const seedPath = new Path2D(`
      M -1.3 -8.8
      C 0.5 -10.5 5.4 -5.2 6.0 -0.7
      C 6.7 3.9 4.0 7.8 -0.3 8.3
      C -4.1 8.7 -6.1 6.0 -6.1 2.5
      C -6.1 -2.1 -3.7 -6.6 -1.3 -8.8 Z
    `);
    const seedLight = new Path2D("M -3.2 1.4 C -3.6 -0.5 -2.7 -3.7 -1.0 -5.3");
    const seedSeam = new Path2D("M 1.0 5.4 C 3.3 3.8 3.7 0.1 1.8 -3.3");

    function drawSeed(x, y, angle, size, opacity = 1, hull = false) {
      if (size <= 0.02 || opacity <= 0) return;
      c.save();
      c.translate(x, y);
      c.rotate(angle);
      c.scale(size, size);
      c.globalAlpha *= opacity;
      paint(seedPath, gradient(-5, -7, 6, 8, [
        [0, gold("#faf2b6", "#fff2b1", "#ead5a5")],
        [0.48, gold("#ded182", "#ecc36d", "#c69c60")],
        [1, gold("#a78e48", "#ba8445", "#9b714d")]
      ]), gold("#776b37", "#895e38", "#72513a"), hull ? 2.7 : 2.2);
      paint(seedLight, null, solid("#fff7d5", 0.79), 1.5);
      if (hull) paint(seedSeam, null, solid("#936c45", 0.82), 1.5);
      c.restore();
    }

    function makeEar(tuft, index) {
      const lag = 0.75 + index * 0.85;
      const open = pulse(0.03, 0.31, 0.71, bloom - index * 0.095);
      const load = index === 1 ? pulse(0.03, 0.18, 0.30, drop) : 0;
      const rebound = index === 1 ? pulse(0.20, 0.30, 0.46, drop) : 0;
      const breath = Math.sin(beat + lag);
      const height = tuft.stem * (flower ? mix(0.80, 0.97, phase) : 1) *
        (1 - 0.28 * droop - (snow ? 0.07 : 0)) + 4 * open - 5 * load + 2 * rebound;
      const rootX = tuft.x - (index === 1 ? 3 : 0);
      const rootY = 220.5;
      const lean = tuft.lean * (1 + 0.48 * droop) +
        facing * (1 + wind * 4) * breath + gaze * 3.6 - 4 * load + 4 * rebound;
      const x = rootX + lean;
      const y = rootY - height - response * 1.5 + Math.sin(beat + lag - 0.6) * 0.8;
      const angle = clamp(
        lean * 0.020 + Math.sin(beat + lag - 0.8) * (0.04 + wind * 0.075) +
        Math.sign(tuft.lean) * droop * 0.30 + 0.11 * rebound,
        -0.78, 0.80
      );
      const size = tuft.ear * (flower ? mix(0.77, 0.96, smooth(0, 1, phase)) : 1);
      const shrink = fall ? smooth(0.28, 1, phase) : 0;
      const sx = size * (1 + 0.15 * open - 0.30 * shrink - 0.09 * droop);
      const sy = size * (1 + 0.06 * open - 0.24 * shrink - 0.12 * droop);
      return { index, rootX, rootY, x, y, angle, sx, sy, release: releaseFor(index) };
    }

    function drawStalk(ear) {
      const path = new Path2D();
      path.moveTo(ear.rootX, ear.rootY);
      path.bezierCurveTo(
        ear.rootX - 1, mix(ear.rootY, ear.y, 0.36),
        mix(ear.rootX, ear.x, 0.53), ear.y + (ear.rootY - ear.y) * 0.40,
        ear.x, ear.y + 1
      );
      paint(path, null, green("#49613a", "#66563b"), 5.2);
      paint(path, null, gradient(ear.x, ear.y, ear.rootX, ear.rootY, [
        [0, green("#cad382", "#c6a773")],
        [1, green("#7e9d58", "#82724b")]
      ]), 2.6);
    }

    function drawEar(ear) {
      c.save();
      c.translate(ear.x, ear.y);
      c.rotate(ear.angle);
      c.scale(ear.sx, ear.sy);

      paint(earPath, gradient(-11, -36, 14, -4, [
        [0, gold("#f1eeaf", "#fff2af", "#e7cd96")],
        [0.46, gold("#d8d286", "#efc76c", "#cfa66b")],
        [0.76, gold("#bdb167", "#dba453", "#b68a58")],
        [1, gold("#9e9254", "#b47c43", "#95704c")]
      ]));
      c.save();
      c.clip(earPath);
      paint(earFold, gradient(2, -30, 13, -12, [
        [0, gold("#977f45", "#ab773e", "#95704f", 0.04)],
        [1, gold("#8c773f", "#aa6a3b", "#885f49", 0.46)]
      ]));
      paint(seams, null, gold("#9a8b4c", "#aa763e", "#8b674a", 0.73), 2.05);
      paint(earLight, null, gold("#fff6d2", "#fff6cd", "#fae4b7", 0.82), 1.65);
      c.restore();
      paint(earPath, null, gold("#6d653a", "#845b34", "#71543c"), 3.9);

      const attached = ear.release < 0 ? 1 : fall ? 0 : smooth(0.77, 0.97, drop);
      if (attached > 0) {
        drawSeed(8.5, -9.1, 0.44, attached * 0.96, smooth(0, 0.25, attached));
      }
      c.restore();
    }

    function shedSeed(ear, catcher, tuft) {
      if (ear.release < 0 || !catcher) return;
      const u = unit(ear.release);
      const opacity = fall ? 1 : 1 - smooth(0.71, 0.86, drop);
      if (opacity <= 0) return;
      const dx = 8.5 * ear.sx;
      const dy = -9.1 * ear.sy;
      const originX = ear.x + dx * Math.cos(ear.angle) - dy * Math.sin(ear.angle);
      const originY = ear.y + dx * Math.sin(ear.angle) + dy * Math.cos(ear.angle);
      const fromAngle = ear.angle + 0.44;
      const side = Math.sign(catcher.spec.reach);
      let x;
      let y;
      let angle;

      if (u < 0.40) {
        const v = u / 0.40;
        const pocket = catcher.point(0.53, -0.08);
        x = mix(originX, pocket.x, smooth(0, 1, v)) + 4 * side * Math.sin(Math.PI * v);
        y = mix(originY, pocket.y - 5, v * v) - 5 * Math.sin(Math.PI * v);
        angle = mix(fromAngle, side * 0.95, smooth(0, 1, v));
      } else if (u < 0.72) {
        const v = smooth(0.40, 0.72, u);
        const slide = catcher.point(mix(0.53, 0.87, v), -0.08);
        x = slide.x;
        y = slide.y - 5 - 2.7 * Math.sin(Math.PI * v);
        angle = side * mix(0.95, 1.20, v);
      } else {
        const v = unit((u - 0.72) / 0.28);
        const lip = catcher.point(0.87, -0.08);
        x = mix(lip.x, tuft.x + side * (ear.index === 1 ? 32 : 24), smooth(0, 1, v));
        y = mix(lip.y - 5, 217, v * (2 - v)) - 4.5 * Math.sin(2 * Math.PI * v) * (1 - v);
        angle = side * (1.20 + 0.42 * Math.sin(Math.PI * v));
      }

      const size = mix(0.96 * Math.sqrt(ear.sx * ear.sy), 0.63, smooth(0.02, 1, u));
      drawSeed(x, Math.min(217, y), angle, size, opacity);
    }

    function drawGerm(tuft, index) {
      const x = tuft.x;
      const shift = index === 1 ? 0 : index === 0 ? -1 : 1;
      const progress = smooth(0, 1, phase);
      const y = 210 - 4 * progress + 0.5 * Math.sin(beat + index);
      const side = index === 0 ? -1 : 1;
      const root = new Path2D();
      root.moveTo(x + 2 * side, y + 2);
      root.bezierCurveTo(x + 6 * side, y + 6, x + 4 * side, 219, x - 3 * side, 220);
      root.quadraticCurveTo(x - 8 * side, 220.8, x - (7 + 4 * progress) * side, 221.7);
      paint(root, null, solid("#82684a"), 4.25);
      paint(root, null, solid("#ebd8a8"), 2.12);

      const shoot = new Path2D();
      const tipX = x + side * (7 + 6 * progress) + 1.1 * Math.sin(beat + index * 0.8);
      const tipY = y - 6 - 8 * progress;
      shoot.moveTo(x - 1, y + 1);
      shoot.bezierCurveTo(x - 4 * side, tipY + 5, tipX - 4 * side, tipY - 3, tipX, tipY);
      shoot.bezierCurveTo(tipX + 1.3 * side, tipY + 1, tipX - 3 * side, y - 2, x - 1, y + 1);
      shoot.closePath();
      paint(shoot, gradient(tipX, tipY, x - 2, y + 1, [
        [0, solid("#d7e998")], [1, solid("#6b9e53")]
      ]), solid("#486742"), 2.5);
      drawSeed(x, y + 1, -1.17 + shift * 0.23, 0.92 + 0.10 * progress, 1, true);
    }

    c.save();
    try {
      c.lineCap = "round";
      c.lineJoin = "round";

      if (stage === "root") {
        clusters.forEach(drawGerm);
        return;
      }

      const posed = clusters.map((tuft, index) => {
        const build = (specs, front) => specs
          .map((spec, layer) => !sprout || spec.young ? makeBlade(spec, tuft, index, layer, front) : null)
          .filter(Boolean);
        return {
          tuft,
          back: build(tuft.back, false),
          front: build(tuft.front, true),
          ear: sprout ? null : makeEar(tuft, index)
        };
      });
      const order = [posed[0], posed[2], posed[1]];

      if (sprout) {
        for (const group of order) {
          drawSeed(group.tuft.x - 3, 217, -1.17, 0.65, mix(0.95, 0.33, phase), true);
        }
      }
      for (const group of order) for (const blade of group.back) drawBlade(blade);
      for (const group of order) if (group.ear) drawStalk(group.ear);
      for (const group of order) if (group.ear) drawEar(group.ear);
      for (const group of order) for (const blade of group.front) drawBlade(blade);
      for (const group of order) {
        if (group.ear) shedSeed(group.ear, group.front.find(blade => blade.spec.catchSeed), group.tuft);
      }
    } finally {
      c.restore();
    }
  }
});
