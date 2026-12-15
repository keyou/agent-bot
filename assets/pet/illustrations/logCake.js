Kaka.define({
  type: "object",
  name: "圣诞树桩蛋糕",
  use: "harvest",
  draw: (() => {
    const path = data => new Path2D(data);

    const end = path(`
      M 0 -62 C 27 -62 46 -37 46 -3
      C 46 30 28 62 0 62 C -27 62 -46 36 -46 2
      C -46 -33 -28 -62 0 -62 Z
    `);
    const backArc = path(`
      M 0 62 C -27 62 -46 36 -46 2 C -46 -33 -28 -62 0 -62
    `);
    const sponge = path(`
      M -1 -54 C 23 -55 38 -34 38 -4
      C 39 24 23 53 0 54 C -22 54 -39 34 -39 4
      C -40 -26 -25 -53 -1 -54 Z
    `);
    const spiral = path(`
      M -24 -45 C -4 -55 25 -42 29 -18
      C 35 9 20 39 -2 40 C -22 41 -33 23 -28 2
      C -24 -17 -12 -29 1 -26 C 16 -23 22 -8 17 5
      C 13 17 4 22 -4 17 C -11 13 -12 5 -8 0
      C -6 -3 -3 -5 0 -4
    `);
    const spiralGlints = path(`
      M 7 -44 C 17 -39 24 -29 26 -18
      M 14 25 C 9 31 3 34 -3 34
      M -23 0 C -20 -10 -14 -17 -8 -19
      M 11 3 C 9 9 5 12 1 12
    `);
    const endFrosting = path(`
      M -32 -43 C -26 -54 -13 -64 0 -64
      C 15 -65 26 -56 34 -42 C 29 -45 24 -44 20 -42
      C 13 -38 11 -48 5 -48 C -2 -48 -3 -43 -9 -43
      C -15 -43 -17 -48 -22 -47 C -27 -47 -28 -44 -32 -43 Z
    `);
    const rimLight = path(`
      M 41 10 C 39 29 29 44 17 52 C 12 55 7 57 2 57
      M -39 -7 C -39 -17 -36 -26 -32 -32
    `);

    const leafShape = path(`
      M 0 0 C 3 -5 5 -9 9 -12 Q 13 -8 18 -10
      Q 23 -11 25 -15 Q 29 -10 34 -10
      C 41 -11 44 -5 49 -1 Q 45 1 41 6 Q 38 10 31 10
      Q 27 9 24 13 Q 20 9 15 9 Q 10 11 8 12 C 5 8 2 5 0 0 Z
    `);
    const leafFold = path(`
      M 1 0 C 14 -4 31 -2 49 -1 Q 45 1 41 6 Q 38 10 31 10
      Q 27 9 24 13 Q 20 9 15 9 Q 10 11 8 12 C 5 8 2 5 1 0 Z
    `);
    const leafVein = path(`M 4 0 C 16 -4 30 -3 43 -1`);
    const leafShine = path(`M 12 -7 C 16 -6 20 -8 23 -10 M 29 -7 Q 34 -6 38 -7`);

    const stem = path(`
      M -5 -18 C -3 -20 5 -20 7 -16
      C 5 -9 6 -5 8 0 C 10 6 -8 8 -8 2 C -7 -4 -5 -10 -5 -18 Z
    `);
    const mushroomCap = path(`
      M -19 -15 C -18 -24 -11 -34 -2 -35
      C 8 -37 18 -28 21 -18 C 24 -10 10 -7 1 -8
      C -9 -8 -21 -10 -19 -15 Z
    `);
    const mushroomLip = path(`
      M -17 -14 C -10 -18 12 -19 20 -15
      C 18 -10 9 -8 1 -8 C -7 -8 -15 -10 -17 -14 Z
    `);
    const mushroomShine = path(`M -13 -23 C -10 -28 -5 -31 1 -31`);

    const crumbPores = [
      [-25, -30, 1.6], [-34, -2, 1.3], [-30, 19, 1.5],
      [-18, 37, 1.75], [-13, 45, 1.3], [4, 48, 1.6],
      [18, 34, 1.7], [30, 13, 1.4], [20, -34, 1.45],
      [1, -37, 1.25], [6, 26, 1.25]
    ];
    const sugarGrains = [
      [-27, -37, 1.9], [-20, -34, 1.35], [-16, -39, 1.65],
      [11, -39, 1.5], [17, -35, 1.95], [23, -38, 1.25]
    ];

    const clamp = value => Math.max(0, Math.min(1, value));
    const ease = (start, finish, value) => {
      const u = clamp((value - start) / (finish - start));
      return u * u * (3 - 2 * u);
    };

    return function draw(c, env = {}, r = {}, a) {
      const used = r.stage === "used";
      const last = r.stage === "worn";
      const whole = !used && !last;
      const length = last ? 53 : used ? 87 : 112;
      const sliceDepth = last ? 15 : used ? 20 : 23;
      const frontX = last ? 141.5 : used ? 157.5 : 169.5;
      const frontY = 160.35;
      const angle = 0.255;

      const time = Number.isFinite(r.time) ? r.time : 0;
      const wave = (period, offset = 0) => Math.sin(2 * Math.PI * (time % period / period + offset));
      const wind = Number.isFinite(env.wind) ? clamp(env.wind) : 0;
      const wear = Number.isFinite(r.wear) ? clamp(r.wear) : 0;
      const warmth = Number.isFinite(env.temperature) ? ease(19, 33, env.temperature) : 0;
      const snow = Boolean(env.snow || env.sky === "snow");
      const rain = !snow && Boolean(env.rain || env.sky === "rain");
      const sun = !rain && !snow && Boolean(env.sun || env.sky === "sun");
      const night = Boolean(env.night);

      const duration = 2.48;
      const requested = r.action === "use";
      let seconds = requested ? (time % duration + duration) % duration : 0;
      if (a && a.state) {
        let motion = a.state.cakeSlice;
        if (!motion || time < motion.lastTime) {
          motion = { active: false, start: time, lastTime: time };
          a.state.cakeSlice = motion;
        }
        if (motion.active && time - motion.start >= duration) motion.active = false;
        if (requested && !motion.active) {
          motion.start = time;
          motion.active = true;
        }
        motion.lastTime = time;
        seconds = motion.active ? time - motion.start : 0;
      }

      const press = ease(0.035, 0.21, seconds) * (1 - ease(0.26, 0.54, seconds));
      const separation = ease(0.32, 0.98, seconds) * (1 - ease(1.38, 2.17, seconds));
      const rise = separation * (0.36 + 0.64 * ease(0.46, 0.94, seconds));
      const returnTilt = ease(1.46, 1.83, seconds) * (1 - ease(1.86, 2.18, seconds));
      const rebound = ease(2.02, 2.18, seconds) * (1 - ease(2.18, 2.42, seconds));
      const sugar = ease(0.82, 1.24, seconds) * (1 - ease(2.16, 2.45, seconds));
      const settlingSugar = ease(0.89, 1.26, seconds);
      const drape = 1.8 * warmth + 1.25 * press + 0.9 * rebound + 0.38 * wave(4.7);

      const tint = night ? [121, 95, 120] : snow ? [236, 222, 233] : rain ? [165, 145, 151] : [255, 236, 210];
      const tintAmount = night ? 0.19 : snow ? 0.095 : rain ? 0.105 : sun ? 0.04 : 0.025;
      const palette = new Map();
      function tone(hex) {
        if (!palette.has(hex)) {
          const value = Number.parseInt(hex.slice(1), 16);
          const channels = [value >> 16, (value >> 8) & 255, value & 255];
          const rgb = channels.map((channel, i) => Math.round(channel + (tint[i] - channel) * tintAmount));
          palette.set(hex, `rgb(${rgb.join(",")})`);
        }
        return palette.get(hex);
      }

      function linear(x1, y1, x2, y2, stops) {
        const gradient = c.createLinearGradient(x1, y1, x2, y2);
        for (const [at, hex] of stops) gradient.addColorStop(at, tone(hex));
        return gradient;
      }

      function radial(x1, y1, x2, y2, radius, stops) {
        const gradient = c.createRadialGradient(x1, y1, 0, x2, y2, radius);
        for (const [at, hex] of stops) gradient.addColorStop(at, tone(hex));
        return gradient;
      }

      function paint(shape, fill, stroke, width) {
        if (fill) {
          c.fillStyle = fill;
          c.fill(shape);
        }
        if (stroke) {
          c.strokeStyle = stroke;
          c.lineWidth = width;
          c.stroke(shape);
        }
      }

      function oval(x, y, rx, ry, fill, stroke = null, width = 0, rotation = 0) {
        const shape = new Path2D();
        shape.ellipse(x, y, rx, ry, rotation, 0, 2 * Math.PI);
        paint(shape, fill, stroke, width);
      }

      function bead(x, y, size) {
        oval(x, y + size * 0.28, size, size * 0.62, "#65435328");
        oval(x, y, size * 0.89, size * 0.69, "#dce9e559", "#7f8c835c", 0.85, -0.22);
        oval(x - size * 0.29, y - size * 0.28, size * 0.29, size * 0.15, tone("#fff9ec"));
      }

      const x = fraction => -length - 47 + (length + 61) * fraction;
      const icing = path(`
        M ${x(0)} -78 H 55 V -38
        C 25 -38 ${x(0.92)} -40 ${x(0.83)} -34
        C ${x(0.75)} -30 ${x(0.76)} ${-17 + drape} ${x(0.67)} ${-17 + drape}
        C ${x(0.60)} ${-17 + drape} ${x(0.60)} -29 ${x(0.54)} -31
        C ${x(0.45)} -34 ${x(0.43)} ${-25 + drape} ${x(0.33)} ${-24 + drape}
        C ${x(0.25)} ${-24 + drape} ${x(0.25)} -33 ${x(0.17)} -33
        C ${x(0.10)} -32 ${x(0.06)} -27 ${x(0)} -32 Z
      `);
      const upperBark = path(`
        M ${x(0.035)} -2
        C ${x(0.19)} 3 ${x(0.29)} -10 ${x(0.46)} -7
        C ${x(0.62)} -4 ${x(0.71)} -12 ${x(0.86)} -10
        Q ${x(0.96)} -8 24 -10 L 24 7
        C ${x(0.82)} 12 ${x(0.70)} 4 ${x(0.54)} 9
        C ${x(0.37)} 15 ${x(0.30)} 8 ${x(0.20)} 13
        C ${x(0.11)} 17 ${x(0.055)} 9 ${x(0.035)} -2 Z
      `);
      const lowerBark = path(`
        M ${x(0.095)} 25
        C ${x(0.24)} 35 ${x(0.35)} 18 ${x(0.51)} 22
        C ${x(0.68)} 28 ${x(0.82)} 15 23 17 L 23 33
        C ${x(0.83)} 32 ${x(0.68)} 44 ${x(0.53)} 39
        C ${x(0.40)} 37 ${x(0.29)} 49 ${x(0.18)} 42
        Q ${x(0.12)} 37 ${x(0.095)} 25 Z
      `);
      const icingLight = path(`
        M ${x(0.12)} -48 C ${x(0.24)} -59 ${x(0.34)} -53 ${x(0.46)} -54
        C ${x(0.62)} -55 ${x(0.70)} -61 ${x(0.83)} -56
      `);
      const barkLight = path(`
        M ${x(0.10)} -1 C ${x(0.23)} -1 ${x(0.29)} -8 ${x(0.41)} -5
        M ${x(0.16)} 29 C ${x(0.27)} 32 ${x(0.35)} 22 ${x(0.45)} 23
        M ${x(0.23)} 50 C ${x(0.35)} 56 ${x(0.47)} 46 ${x(0.60)} 48
      `);

      const chocolateEdge = tone("#4c2d31");
      const frostingFill = linear(-length * 0.65, -66, -length * 0.46, -13, [
        [0, "#fffaf0"], [0.39, "#fff2dc"], [0.73, "#f1daca"], [1, "#c99e98"]
      ]);
      const shellFill = linear(-length - 3, -48, -length * 0.72, 65, [
        [0, "#b27a56"], [0.37, "#906043"], [0.73, "#654036"], [0.91, "#533332"], [1, "#755051"]
      ]);
      const upperGlaze = linear(0, -11, 0, 15, [
        [0, "#b37b54"], [0.39, "#965f43"], [0.82, "#784736"], [1, "#603a33"]
      ]);
      const lowerGlaze = linear(0, 17, 0, 45, [
        [0, "#ab7052"], [0.38, "#8c543e"], [0.84, "#724437"], [1, "#5d3733"]
      ]);

      function drawFace(front, freshCut, powder) {
        c.save();
        c.translate(front, 0);
        paint(end, linear(-30, -53, 35, 53, [
          [0, "#b57e56"], [0.30, "#925a3f"], [0.71, "#683c32"], [1, "#563339"]
        ]));
        c.save();
        c.clip(end);

        paint(sponge, radial(-19, -35, 1, 4, 61, [
          [0, freshCut ? "#d89663" : "#cc8b5f"],
          [0.45, "#b26d46"], [0.82, "#965336"], [1, "#784135"]
        ]), tone("#703d33"), 2.1);

        c.save();
        c.clip(sponge);
        for (const [i, [px, py, radius]] of crumbPores.entries()) {
          oval(px, py, radius, radius * 0.75, i % 3 ? "#68372f68" : "#efb28199");
        }
        paint(spiral, null, "#663a2b62", 15.6);
        paint(spiral, null, linear(-26, -41, 26, 43, [
          [0, "#fff7e1"], [0.38, "#fff1d6"], [0.79, "#f4dab9"], [1, "#d9aa91"]
        ]), 11.7);
        paint(spiralGlints, null, tone("#fff8e8"), 1.65);

        if (powder > 0) {
          c.save();
          c.globalAlpha *= powder;
          for (const [i, [px, py, radius]] of sugarGrains.entries()) {
            const drift = settlingSugar * (3 + (i % 3) * 2.2);
            oval(px + (i - 2.5) * settlingSugar * 0.46, py - 6 + drift,
              radius, radius * 0.73, tone(i % 2 ? "#fbe8cd" : "#fff8ea"), null, 0, -0.35);
          }
          c.restore();
        }
        c.restore();

        paint(rimLight, null, tone(night ? "#b5857b" : "#ba856f"), 2.05);
        paint(endFrosting, linear(-15, -62, 13, -40, [
          [0, "#fffaf1"], [0.47, "#fff0da"], [1, "#ddbaa8"]
        ]), tone("#a57765"), 2.0);
        paint(path(`M -19 -53 C -11 -59 4 -61 15 -55`), null, tone("#fffdf3"), sun ? 2.45 : 1.85);
        c.restore();

        paint(end, null, chocolateEdge, 2.65);
        c.restore();
      }

      function drawSection(front, back, movingSlice, freshCut, powder, showIncision) {
        const outside = path(`
          M ${back} -62 H ${front} C ${front + 27} -62 ${front + 46} -37 ${front + 46} -3
          C ${front + 46} 30 ${front + 28} 62 ${front} 62 H ${back}
          C ${back - 27} 62 ${back - 46} 36 ${back - 46} 2
          C ${back - 46} -33 ${back - 28} -62 ${back} -62 Z
        `);
        paint(outside, shellFill);

        c.save();
        c.clip(outside);
        paint(upperBark, upperGlaze, tone("#724337"), 2.05);
        paint(lowerBark, lowerGlaze, tone("#623b33"), 2.15);
        paint(barkLight, null, night ? "#e3ab935e" : "#e0a68069", 2.0);
        paint(path(`
          M ${x(0.29)} 3 C ${x(0.33)} 2 ${x(0.34)} -3 ${x(0.36)} -5
          M ${x(0.68)} 33 Q ${x(0.72)} 28 ${x(0.77)} 27
        `), null, tone("#633b30"), 2.15);
        paint(path(`
          M ${x(0.14)} 46 C ${x(0.24)} 58 ${x(0.39)} 59 ${x(0.58)} 58
          Q ${x(0.73)} 57 ${x(0.84)} 53
        `), null, tone("#a27265"), 1.65);

        paint(icing, frostingFill, tone("#805444"), 3.15);
        c.save();
        c.clip(icing);
        const sheen = night ? 0.74 : rain ? 0.94 : sun ? 1 : 0.83;
        c.globalAlpha *= sheen * (1 - wear * 0.12);
        paint(icingLight, null, tone("#fffdf5"), rain ? 3.0 : 2.35);

        if (snow) {
          paint(path(`
            M ${x(0.07)} -59 C ${x(0.23)} -70 ${x(0.34)} -62 ${x(0.48)} -64
            C ${x(0.63)} -67 ${x(0.78)} -65 ${x(0.93)} -58
            Q ${x(0.86)} -54 ${x(0.74)} -57 C ${x(0.59)} -56 ${x(0.49)} -57 ${x(0.40)} -57
            C ${x(0.29)} -58 ${x(0.18)} -52 ${x(0.07)} -59 Z
          `), linear(0, -68, 0, -53, [[0, "#fffdf9"], [1, "#ece0df"]]));
        } else if (rain) {
          bead(x(0.27), -43, 3.35 + 0.24 * wave(2.8));
          bead(x(0.48), -42, 2.55);
          bead(x(0.61), -48, 2.85 + 0.18 * wave(3.1, 0.35));
        }
        c.restore();

        for (const [fraction, yy, size] of [
          [0.19, -27, 1.7], [0.24, -25, 1.1], [0.30, -21, 1.4],
          [0.51, -27, 1.1], [0.61, -18, 1.7], [0.68, -13, 1.2]
        ]) {
          oval(x(fraction), yy + drape * 0.35, size, size * 0.67,
            tone("#f3e1ca"), null, 0, -0.24);
        }

        if (showIncision && press > 0) {
          c.save();
          c.globalAlpha *= 0.63 * press;
          c.translate(-sliceDepth, 0);
          paint(backArc, null, tone("#6a3d36"), 2.1);
          c.restore();
        }
        c.restore();

        if (movingSlice) {
          paint(path(`
            M ${back} -62 H 0 C 27 -62 46 -37 46 -3 C 46 30 28 62 0 62 H ${back}
          `), null, chocolateEdge, 4.35);
          c.save();
          c.globalAlpha *= ease(0, 0.26, separation);
          c.translate(back, 0);
          paint(backArc, null, chocolateEdge, 4.35);
          c.restore();
        } else {
          paint(outside, null, chocolateEdge, 4.35);
        }

        drawFace(front, freshCut, powder);
      }

      function mushroom(px, py, scale, lean) {
        c.save();
        c.translate(px, py);
        c.rotate(lean);
        c.scale(scale, scale);
        paint(stem, linear(-7, -6, 8, 2, [
          [0, "#fff3d7"], [0.50, "#e6c7a1"], [1, "#b98172"]
        ]), tone("#7c524a"), 2.35);
        paint(mushroomCap, radial(-9, -29, 3, -17, 23, [
          [0, "#eab57b"], [0.36, "#c88955"], [0.78, "#a16545"], [1, "#804837"]
        ]), tone("#6f4537"), 3.1);
        paint(mushroomLip, linear(0, -18, 0, -8, [
          [0, "#dca877"], [0.64, "#efcd9f"], [1, "#b77b64"]
        ]), tone("#8b5741"), 1.8);
        paint(mushroomShine, null, tone("#f9d7a5"), 1.8);
        oval(2, -29, 1.35, 0.9, tone("#fff0cf"));
        if (snow) {
          paint(path(`
            M -13 -25 C -11 -30 -7 -33 -2 -33 Q 4 -34 8 -29
            C 4 -30 0 -27 -4 -28 Q -10 -25 -13 -25 Z
          `), tone("#fff5e9"));
        }
        c.restore();
      }

      function leaf(px, py, angle, scale) {
        c.save();
        c.translate(px, py);
        c.rotate(angle);
        c.scale(scale, scale);
        paint(leafShape, linear(8, -13, 30, 13, [
          [0, "#9daf60"], [0.33, "#638f4d"], [0.72, "#427349"], [1, "#2b533d"]
        ]), tone("#294936"), 3.25);
        paint(leafFold, linear(10, 0, 28, 14, [
          [0, "#5d8e50"], [1, "#2e5b43"]
        ]));
        paint(leafVein, null, tone("#aec27c"), 1.65);
        paint(leafShine, null, tone("#b6ce8b"), 1.35);
        if (snow) {
          paint(path(`
            M 10 -9 Q 16 -7 23 -11 Q 26 -13 28 -9
            Q 32 -8 36 -8 Q 33 -5 28 -6 Q 22 -7 19 -5 Q 13 -4 10 -9 Z
          `), tone("#fff6e9"));
        } else if (rain) {
          bead(22, -5, 2.4);
        }
        c.restore();
      }

      function berry(px, py, radius) {
        c.save();
        c.translate(px, py);
        oval(0, 0, radius, radius * 0.94, radial(-radius * 0.38, -radius * 0.42,
          radius * 0.18, radius * 0.19, radius * 1.12, [
            [0, "#ffb2a0"], [0.31, "#ee675a"], [0.68, "#c93642"], [1, "#8c263b"]
          ]), tone("#792d37"), 2.5);
        oval(-radius * 0.31, -radius * 0.40, radius * 0.28, radius * 0.145,
          tone(night ? "#ffe3c1" : "#fff0d8"), null, 0, -0.46);
        paint(path(`
          M ${radius * 0.33} ${radius * 0.67} Q ${radius * 0.60} ${radius * 0.62}
          ${radius * 0.73} ${radius * 0.33}
        `), null, tone("#ed7e77"), 1.15);
        c.restore();
      }

      function garnish() {
        const nod = (0.012 + wind * 0.047) * wave(3.7) - 0.10 * press + 0.09 * rebound;
        const reach = env.hover ? 0.064 : 0;
        c.save();
        c.translate(-length * 0.65 - 8, -58.5);
        const mushroomX = last ? -21 : -30;
        oval(mushroomX + 1, 6, last ? 8 : 10, 3.2, "#88574b55", null, 0, -0.10);
        oval(8, 0.7, last ? 10 : 13, 3.25, "#7750394e");
        if (whole) {
          oval(-44, 11, 5.8, 2.15, "#88574b4d");
          mushroom(-44, 10, 0.52, -0.18 - nod * 0.31);
        }
        mushroom(mushroomX, last ? 5 : 3, last ? 0.80 : 0.94, -0.10 + nod * 0.29);

        const leafScale = last ? 0.73 : 1;
        const droop = snow ? 0.12 : rain ? 0.055 : 0;
        leaf(3, -4, -1.94 - nod - reach * 0.5 + droop, 0.77 * leafScale);
        leaf(7, -2, -0.56 + nod + droop - reach, 0.92 * leafScale);
        if (whole) berry(16, -14 + 0.6 * wave(3.7, 0.14), 7.9);
        berry(1, -10 + 2.0 * press - 0.8 * rebound, last ? 6.8 : 8.35);
        berry(last ? 11 : 13, -5 + 1.05 * press + 0.5 * wave(3.7, 0.29), last ? 6.6 : 8.0);
        c.restore();
      }

      c.save();
      c.lineJoin = "round";
      c.lineCap = "round";

      c.save();
      c.translate(frontX, frontY);
      c.rotate(angle);
      if (separation > 0) {
        drawSection(-sliceDepth, -length, false, true, 0.12 + 0.36 * sugar, false);
      } else {
        drawSection(0, -length, false, false, sugar, true);
      }
      garnish();
      c.restore();

      if (separation > 0) {
        c.save();
        c.translate(frontX + 36 * separation, frontY - 13.2 * rise);
        c.rotate(angle + separation * (0.078 - 0.126 * returnTilt));
        c.scale(1 - 0.23 * separation, 1);
        drawSection(0, -sliceDepth, true, false, sugar, false);
        c.restore();
      }

      c.restore();
    };
  })()
});