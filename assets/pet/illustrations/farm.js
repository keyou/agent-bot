Kaka.define({
  type: "object",
  name: "丰收农场",
  use: "harvest",

  draw(c, env, r, a) {
    const tau = Math.PI * 2;
    const clamp = (value, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, value));
    const unit = value => Number.isFinite(value) ? clamp(value) : 0;
    const smooth = (lo, hi, value) => {
      const u = clamp((value - lo) / (hi - lo));
      return u * u * (3 - 2 * u);
    };
    const cycle = (value, period) => ((value % period) + period) % period;

    const time = Number.isFinite(r.time) ? Math.max(0, r.time) : 4.2 * unit(r.phase);
    const wind = unit(env.wind);
    const snow = Boolean(env.snow || env.sky === "snow");
    const rain = !snow && Boolean(env.rain || env.sky === "rain");
    const night = Boolean(env.night);
    const overcast = rain || snow || env.sky === "cloud";
    const sun = !night && !overcast && (env.sun || env.sky === "sun");
    const wear = r.stage === "worn" ? 0.66 + 0.34 * unit(r.wear)
      : r.stage === "used" ? 0.20 + 0.30 * unit(r.wear) : 0;

    const ambient = night ? [68, 48, 66] : [117, 94, 93];
    const shade = night ? 0.30 : rain ? 0.13 : overcast ? 0.07 : 0;

    function tone(hex, alpha = 1, light = 0) {
      const rgb = Number.parseInt(hex.slice(1), 16);
      const amount = shade * (1 - light);
      const channel = (shift, index) => {
        const value = (rgb >> shift) & 255;
        return Math.round(value + (ambient[index] - value) * amount);
      };
      return `rgba(${channel(16, 0)},${channel(8, 1)},${channel(0, 2)},${alpha})`;
    }

    function stops(gradient, colors) {
      for (const [at, hex, alpha, light] of colors) {
        gradient.addColorStop(at, tone(hex, alpha, light));
      }
      return gradient;
    }

    function linear(x1, y1, x2, y2, colors) {
      return stops(c.createLinearGradient(x1, y1, x2, y2), colors);
    }

    function radial(x, y, radius, colors) {
      return stops(c.createRadialGradient(x, y, 0, x, y, radius), colors);
    }

    function path(shape) {
      return typeof shape === "string" ? new Path2D(shape) : shape;
    }

    function paint(shape, fill, outline = null, width = 2) {
      const p = path(shape);
      if (fill !== null) {
        c.fillStyle = fill;
        c.fill(p);
      }
      if (outline !== null) {
        c.strokeStyle = outline;
        c.lineWidth = width;
        c.stroke(p);
      }
    }

    function line(shape, hex, width, alpha = 1) {
      paint(shape, null, tone(hex, alpha), width);
    }

    function oval(x, y, rx, ry, fill, outline = null, width = 2, rotation = 0) {
      const p = new Path2D();
      p.ellipse(x, y, rx, ry, rotation, 0, tau);
      paint(p, fill, outline, width);
    }

    const using = r.action === "use";
    const state = a && a.state;
    const previous = state && state.barnMotion;
    const adjacent = previous && time >= previous.time && time - previous.time <= 0.35;
    const changed = adjacent && previous.using !== using;
    const start = changed ? time : adjacent ? previous.start : 0;
    const from = changed ? previous.pose : adjacent ? previous.from : null;
    const beat = cycle(time - start, 4.2);

    function swing(openStart, openEnd, closeStart, closeEnd) {
      return smooth(openStart, openEnd, beat) * (1 - smooth(closeStart, closeEnd, beat));
    }

    const pose = {
      left: using ? swing(0.19, 0.90, 2.99, 3.69) : 0,
      right: using ? swing(0.32, 1.14, 2.78, 3.49) : 0,
      latch: using ? swing(0.01, 0.22, 3.67, 3.99) : 0,
      grain: using ? swing(0.55, 1.28, 2.57, 3.52) : 0,
      nod: using ? swing(0.27, 0.87, 2.85, 4.04) : 0
    };

    const blend = from ? smooth(0, using ? 0.28 : 0.49, time - start) : 1;
    if (blend < 1) {
      for (const key of Object.keys(pose)) {
        pose[key] = from[key] * (1 - blend) + pose[key] * blend;
      }
    }
    if (state) {
      state.barnMotion = { time, using, start, from: blend < 1 ? from : null, pose };
    }

    const front = path(`
      M54 129 L71 91 Q74 85 81 80 L107 61 Q112 57 118 61
      L149 83 Q155 88 159 97 L175 131 L175 207
      Q175 219 164 221 L68 216 Q54 215 54 203 Z
    `);
    const roof = path(`
      M109 57 L147 36 Q153 32 160 37 L193 59 Q199 63 202 69
      L222 105 Q226 112 219 116 L180 136 L149 90 Z
    `);
    const fascia = path(`
      M44 119 L64 83 Q67 78 73 74 L105 54 Q112 49 119 54
      L151 76 Q157 80 161 87 L182 124 Q187 132 179 136
      Q172 139 168 132 L149 96 Q146 91 142 88 L115 69
      Q112 67 109 69 L80 88 Q75 91 72 97 L56 128
      Q52 135 45 130 Q40 127 44 119 Z
    `);

    c.save();
    c.lineCap = "round";
    c.lineJoin = "round";

    paint(`
      M162 121 L202 100 Q212 98 213 108 L213 188
      Q213 197 205 202 L169 220 Q164 223 159 218 Z
    `, linear(163, 120, 224, 202, [
      [0, "#D47A61"], [0.42, "#B35247"], [0.79, "#943D41"], [1, "#79323C"]
    ]), tone("#682F38"), 4.4);

    paint(`
      M173 133 L212 112 L212 125 Q197 130 174 146 Z
    `, linear(196, 118, 200, 143, [
      [0, "#612C37", 0.55], [1, "#6F303A", 0]
    ]));
    line("M208 128 V185 Q208 193 201 197 L186 204", "#F4A08B", 1.7, 0.57);

    paint(front, linear(59, 76, 174, 227, [
      [0, "#F0A083"], [0.38, "#DD765B"], [0.73, "#CA5947"], [1, "#A0403F"]
    ]), tone("#743439"), 4.5);

    c.save();
    c.clip(front);
    paint(front, radial(76, 125, 85, [
      [0, "#FFE6B8", sun ? 0.26 : 0.16], [1, "#FFE6B8", 0]
    ]));
    paint(`
      M54 186 Q54 207 69 208 L160 213 Q170 213 175 204
      V224 H52 Z
    `, linear(108, 192, 108, 222, [
      [0, "#9D413F", 0], [1, "#74313A", 0.50]
    ]));
    line("M51 126 L73 87 L112 61 L150 87 L176 133", "#7E383B", 10, 0.50);
    line("M60 144 V195 Q60 205 65 208", "#FFB693", 2.5, 0.62);
    line("M67 212 Q100 213 124 216 M152 217 Q164 217 169 212", "#F5A18F", 1.7, 0.52);

    if (wear > 0) {
      line("M63 176 Q62 180 63 184 M66 188 L67 190", "#FFC3A1", 2, 0.68 * wear);
      line("M155 210 Q160 211 163 208", "#85343B", 2.1, 0.56 * wear);
      line("M157 212 Q161 212 164 210", "#F5AF96", 1.5, 0.58 * wear);
    }
    c.restore();

    paint(roof, linear(135, 37, 205, 128, [
      [0, "#EB9978"], [0.44, "#CF6955"], [1, "#9B4040"]
    ]), tone("#70333A"), 4.4);

    c.save();
    c.clip(roof);
    paint(`
      M148 86 L196 61 Q201 64 204 70 L226 109 L179 139 Z
    `, linear(169, 75, 201, 118, [
      [0, "#D3765D"], [0.27, "#BF574B"], [1, "#9F4143"]
    ]));
    line("M150 85 L194 63", "#F1A386", 2, sun ? 0.72 : 0.46);
    line("M121 54 L148 39 Q153 36 158 39 L181 54", "#FFD0A7", 2.6, sun ? 0.81 : 0.55);
    line("M200 72 L218 103", "#F6A185", 1.8, 0.54);
    if (wear > 0) {
      line("M188 91 L192 89 M195 88 L196 87", "#F5A38B", 1.8, 0.62 * wear);
    }
    if (rain) {
      const tracks = [[159, 55, 27, 45, 0.06], [182, 67, 22, 37, 0.57]];
      for (const [x, y, dx, dy, offset] of tracks) {
        const u = cycle(time, 1.6) / 1.6;
        const progress = cycle(u + offset, 1);
        const px = x + dx * progress;
        const py = y + dy * progress;
        const gloss = Math.sin(Math.PI * progress);
        line(`M${px - 2} ${py - 4} Q${px - 0.5} ${py - 1} ${px + 1.5} ${py + 3}`,
          "#FFE6CF", 1.8, 0.77 * gloss);
      }
    }
    c.restore();

    paint(`
      M176 125 L220 104 Q223 103 224 107 Q225 112 219 116
      L181 136 L174 134 Z
    `, linear(198, 107, 204, 129, [
      [0, "#FFF0D4"], [0.52, "#E5C4A5"], [1, "#B98B78"]
    ]), tone("#85584E"), 2.8);
    line("M184 126 L219 109", "#FFF5DE", 1.65, 0.71);

    paint(fascia, linear(96, 54, 119, 139, [
      [0, "#FFF8E6"], [0.48, "#FFEDCF"], [0.79, "#F2D7B5"], [1, "#D7A991"]
    ]), tone("#84554B"), 4.25);

    c.save();
    c.clip(fascia);
    line("M47 128 L70 89 L110 62 Q112 60 116 62 L148 84 Q153 87 157 95 L178 133",
      "#C49B81", 4.6, 0.42);
    line("M49 118 L68 85 Q70 81 76 78 L107 58 Q112 55 116 58 L147 79",
      "#FFFCF0", 2.7, sun ? 0.95 : 0.78);
    c.restore();

    if (snow) {
      paint(`
        M108 54 L147 34 Q154 29 163 34 L194 56 Q202 61 206 69
        Q211 76 206 79 Q202 81 197 77 Q193 74 190 80
        Q186 85 179 81 Q175 79 171 82 Q167 85 162 81 L141 67
        Q135 63 130 64 Q124 65 119 60 Q115 56 110 58 Q106 58 108 54 Z
      `, linear(147, 32, 175, 82, [
        [0, "#FFFDF5"], [0.60, "#F6EFEB"], [1, "#DCCDD2"]
      ]), tone("#B49A99"), 2.15);
      line("M126 48 L148 36 Q154 33 159 36 L177 47", "#FFFEF7", 2, 0.92);
    }

    const windowX = 113;
    const windowY = 107;
    oval(windowX, windowY + 1, 19.6, 18.7, tone("#843E39"), tone("#793539"), 2.5);
    oval(windowX, windowY - 1.4, 17.4, 16.9, linear(101, 90, 125, 124, [
      [0, "#FFF4D8"], [0.55, "#F3D9B7"], [1, "#C99B80"]
    ]), tone("#985F4D"), 2.25);

    const glass = new Path2D();
    glass.ellipse(windowX, windowY - 1.2, 12.5, 12.2, 0, 0, tau);
    paint(glass, radial(108, 106, 22, [
      [0, "#A86D43"], [0.64, "#865039"], [1, "#57323A"]
    ]));
    c.save();
    c.clip(glass);
    const level = 109 - 4.1 * pose.grain - 1.2 * unit(r.growth);
    paint(`
      M98 ${level + 2} Q103 ${level - 2} 108 ${level}
      Q113 ${level + 1} 117 ${level - 1} Q122 ${level - 2} 128 ${level + 1}
      V122 H98 Z
    `, linear(109, level - 2, 116, 119, [
      [0, "#FFE28A", 1, 0.58], [0.45, "#F2BE5C", 1, 0.49], [1, "#CF833E", 1, 0.22]
    ]));
    oval(113.5, level + 3.3, 3.4, 1.45, tone("#FFF2B6", 0.88, 0.72), null, 2, -0.39);
    line("M104 103 Q106 98 111 97", "#FFF3D1", 2.1, rain ? 0.49 : 0.78);
    c.restore();
    paint(glass, null, tone("#794D3A"), 2.35);

    c.save();
    c.transform(1, 0.05, 0, 1, 73, 133);

    paint(`
      M0 76 V19 Q0 0 19 0 H63 Q82 0 82 19 V76
      Q82 82 76 82 H6 Q0 82 0 76 Z
    `, linear(5, 0, 76, 83, [
      [0, "#F5C691"], [0.43, "#D99F71"], [1, "#A7684C"]
    ]), tone("#814A37"), 3.2);

    const doorway = path(`
      M5 74 V19 Q5 5 20 5 H62 Q77 5 77 19 V74 Q77 78 73 78 H9 Q5 78 5 74 Z
    `);
    paint(doorway, linear(15, 7, 68, 77, [
      [0, "#573537"], [0.39, "#6B3F36"], [1, "#955A3B"]
    ]), tone("#633832"), 2.8);

    c.save();
    c.clip(doorway);
    paint(`
      M5 77 V19 Q5 5 20 5 H62 Q77 5 77 19 V77 H69
      V23 Q69 12 58 11 H24 Q13 12 13 24 V77 Z
    `, linear(22, 10, 68, 65, [
      [0, "#4B2A30", 0.63], [1, "#DB9C65", 0.22]
    ]));

    const settle = 1.4 * pose.grain * Math.sin(6.2 * cycle(time, tau / 6.2));
    c.translate(0, -4.7 * pose.grain + settle);
    paint(`
      M0 69 Q10 49 23 48 C31 48 35 38 45 37
      C58 35 68 45 81 61 V89 H0 Z
    `, linear(37, 36, 54, 74, [
      [0, "#FFD780"], [0.44, "#E9AC4F"], [1, "#B97636"]
    ]), tone("#9D6336"), 2.2);
    paint(`
      M-2 76 C7 64 15 53 26 52 C37 51 45 59 51 60
      C62 60 71 54 81 65 V91 H-2 Z
    `, linear(20, 53, 41, 84, [
      [0, "#FFDF8D"], [0.58, "#F2BA59"], [1, "#C7833D"]
    ]), tone("#B87837"), 2.15);

    const kernels = [
      [41, 43, -0.44], [51, 43, 0.28], [61, 48, 0.42],
      [17, 63, -0.53], [27, 57, -0.21], [36, 62, 0.36],
      [46, 68, 0.34], [60, 65, -0.30], [69, 63, 0.18]
    ];
    for (const [x, y, tilt] of kernels) {
      oval(x + 0.5, y + 1.1, 4.15, 2.05, tone("#AF7032", 0.50), null, 2, tilt);
      oval(x, y, 3.8, 1.9, tone("#FFDE88"), null, 2, tilt);
    }
    c.restore();

    const leaf = path(`
      M0 72 V20 Q0 7 14 6 H33 Q35.5 6 35.5 8.5 V72
      Q35.5 74.5 33 74.5 H2 Q0 74.5 0 72 Z
    `);

    function door(side, angle) {
      const pivot = side === 1 ? 5 : 77;
      const sine = Math.sin(angle);
      const cosine = Math.cos(angle);
      const axisX = side * cosine - 0.46 * sine;
      const axisY = 0.235 * sine;
      const outside = side * axisX > 0;
      const edge = new Path2D();
      edge.addPath(leaf, { a: axisX, b: axisY, c: 0, d: 1, e: pivot, f: 0 });
      const thickness = Math.abs(side * sine + 0.46 * cosine);
      paint(edge, tone("#A96F4B"), tone("#694332"), 2.1 + 1.9 * thickness);

      if (Math.abs(axisX) < 0.035) return;

      c.save();
      c.transform(axisX, axisY, 0, 1, pivot, 0);
      c.save();
      c.clip(leaf);
      paint(leaf, linear(0, 9, 39, 76, outside ? [
        [0, "#EFC38B"], [0.46, "#CB8F59"], [1, "#A66544"]
      ] : [
        [0, "#D9A06D"], [0.50, "#B97C52"], [1, "#96573E"]
      ]));
      line("M18 9 V71", "#885236", 1.8, 0.56);
      line("M19.8 10 V70", "#F9D5A3", 1.1, 0.43);

      if (outside) {
        const cross = `
          M4 14 Q5 12 7 14 L38 38 V44 L8 68
          Q5 71 3 68 Q2 66 4 64 L32 41 L4 19 Q2 17 4 14 Z
        `;
        paint(cross, linear(8, 13, 30, 70, [
          [0, "#F8DEAD"], [0.45, "#EEC692"], [1, "#D5A170"]
        ]), tone("#A36946"), 1.75);
        line("M7 15 L33 37 M7 65 L31 46", "#FFF0CA", 1.3, 0.65);
        if (wear > 0) {
          line("M10 70 L14 70", "#F9D0A1", 1.75, 0.62 * wear);
        }
      } else {
        paint(`
          M0 17 H33 Q36 17 36 20 V21 Q36 24 33 24 H0 Z
          M0 58 H33 Q36 58 36 61 V62 Q36 65 33 65 H0 Z
        `, linear(0, 18, 34, 66, [
          [0, "#E5B781"], [1, "#BF8458"]
        ]), tone("#936043"), 1.6);
      }
      line("M3 28 V67 M15 9 H30", "#FFE2AF", 1.6, 0.57);
      c.restore();

      if (outside) {
        if (side === 1) {
          c.save();
          c.translate(30, 40.8);
          c.rotate(0.14 - 1.31 * pose.latch);
          paint(`
            M-6 1 Q-6 -3 -2 -4 Q4 -5 9 -1 Q6 3 1 4 Q-5 5 -6 1 Z
          `, linear(-3, -4, 5, 4, [
            [0, "#FFE3A0"], [0.61, "#DEA661"], [1, "#B47646"]
          ]), tone("#855135"), 1.8);
          line("M-1 0 Q3 -2 6 -1", "#FFF1C3", 1.15, 0.91);
          oval(-3.7, 0.5, 1.3, 1.3, tone("#96633F"));
          c.restore();
        } else {
          oval(32.2, 41, 2.8, 3.6, tone("#BA865C"), tone("#825238"), 1.4);
        }
      }
      c.restore();
    }

    door(-1, 2.43 * pose.right);
    door(1, 1.91 * pose.left);

    for (const x of [4.7, 77.3]) {
      for (const y of [24.8, 63.4]) {
        oval(x, y, 2.55, 3.65, tone("#AF7852"), tone("#744836"), 1.65);
        line(`M${x - 0.5} ${y - 1.7} V${y + 0.4}`, "#F3D09C", 1.15, 0.77);
      }
    }

    paint(`
      M5 76 Q20 75 41 76 H76 Q80 76 80 79 Q80 81 76 81 H6
      Q2 81 2 79 Q2 77 5 76 Z
    `, linear(27, 75, 28, 82, [
      [0, "#EEC49A"], [0.48, "#CF996D"], [1, "#9D624B"]
    ]), tone("#8D553E"), 2);
    c.restore();

    const wheatEar = path(`
      M0 2 C-5 1 -9 -3 -9 -8 Q-7 -10 -4 -7
      C-8 -12 -9 -16 -7 -20 Q-5 -21 -2.8 -17
      C-5.2 -23 -3.7 -27 0 -31 C4 -28 5.6 -23 3 -18
      Q6 -22 8 -20 C10 -16 7 -10 4 -7 Q7 -10 9 -9
      C10 -4 6 1 0 2 Z
    `);

    function wheat(x, y, side, stalks) {
      c.save();
      c.translate(x, y);
      const omega = 1.72 + 1.55 * wind;
      const breeze = cycle(time, tau / omega) * omega;
      const load = snow ? 2.05 : rain ? 1.15 : 0;
      const tips = [];

      for (let i = 0; i < stalks.length; i++) {
        const [restX, restY, tilt, size] = stalks[i];
        const wave = Math.sin(breeze - i * 0.59 + side * 0.72);
        const sway = wave * (1.15 + 1.6 * wind + 1.2 * pose.nod);
        const tx = restX + sway + 1.8 * wind + side * load;
        const ty = restY + 0.6 * wave + load;
        const stem = `
          M${(i - 1) * 2.2} 0 C${tx * 0.20} -16 ${tx * 0.55} ${ty * 0.68} ${tx} ${ty}
        `;
        line(stem, "#82582E", 4.7);
        line(stem, "#E5B451", 2.65);
        tips.push([tx, ty, tilt + 0.035 * sway + side * 0.024 * load, size]);
      }

      const leafTip = side * (20 + 1.6 * Math.sin(breeze - 0.95 + side));
      paint(`
        M${side * 1.5} -6 C${side * 2.7} -20 ${side * 9.8} -31 ${leafTip} -31
        Q${side * 17} -25 ${side * 12} -19 Q${side * 8} -15 ${side * 1.5} -6 Z
      `, linear(0, -31, side * 13, -12, [
        [0, "#F2CC72"], [1, "#BA863F"]
      ]), tone("#865B31"), 2.05);

      for (const [tx, ty, tilt, size] of tips) {
        c.save();
        c.translate(tx, ty);
        c.rotate(tilt);
        c.scale(size, size);
        paint(wheatEar, linear(-8, -26, 9, 1, [
          [0, "#FFEC9F"], [0.35, "#F8CF6A"], [0.72, "#E5A947"], [1, "#BA7932"]
        ]), tone("#8B5B30"), 2.55);
        line("M-6 -15 Q-3 -13 0 -9 Q3 -11 6 -15 M-6 -5 Q-3 -4 0 -1 Q3 -2 6 -5",
          "#AD742F", 1.45, 0.68);
        line("M-1.9 -25 Q-0.3 -27 0.6 -26 M-6.2 -17 L-4.8 -15.7",
          "#FFF4BA", 1.8, sun ? 0.89 : 0.72);
        if (snow) {
          paint(`
            M-4.5 -24 Q-4 -28 -1 -30 Q1 -32 3 -29 Q6 -27 5 -24
            Q3 -22 1 -24 Q-1 -24 -2 -22 Q-5 -22 -4.5 -24 Z
          `, tone("#FFF7EE"), tone("#C5AE9F"), 1.5);
        } else if (rain) {
          oval(-3, -15, 1.35, 2.5, tone("#FFF1D4", 0.77), null, 2, -0.42);
        }
        c.restore();
      }

      paint(`
        M-7 -10 Q0 -7.8 7 -10 L6.6 -5 Q0 -2.4 -6.6 -5 Z
      `, linear(-5, -11, 5, -4, [
        [0, "#FFEAC0"], [1, "#CF9967"]
      ]), tone("#8D5D3D"), 1.85);
      line("M-5 -8.5 Q0 -7 4 -8", "#FFF1CC", 1.25, 0.79);
      c.restore();
    }

    wheat(55, 211, -1, [
      [-6, -53, -0.18, 0.87],
      [-21, -53, -0.43, 1],
      [-22, -35, -0.61, 0.71]
    ]);
    wheat(191, 208, 1, [
      [4, -54, 0.14, 0.86],
      [18, -50, 0.32, 1],
      [23, -34, 0.57, 0.76]
    ]);

    c.restore();
  }
});
