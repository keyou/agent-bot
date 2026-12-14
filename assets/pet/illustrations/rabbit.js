Kaka.define({
  type: "animal",
  name: "白兔",
  use: "plant",

  draw: (() => {
    const tau = Math.PI * 2;
    const path = (data) => new Path2D(data);
    const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
    const unit = (x) => clamp(x, 0, 1);
    const number = (x, fallback = 0) => Number.isFinite(x) ? x : fallback;
    const mix = (a, b, u) => a + (b - a) * u;
    const wrap = (x, period) => ((x % period) + period) % period;
    const smooth = (lo, hi, x) => {
      const u = unit((x - lo) / (hi - lo));
      return u * u * (3 - 2 * u);
    };

    const body = path(`
      M -44 10 C -48 -10 -36 -29 -17 -35
      C 4 -42 25 -37 39 -25 C 51 -15 56 3 50 20
      C 44 38 26 45 5 45 C -20 45 -39 35 -44 10 Z
    `);
    const leaningBody = path(`
      M -44 10 C -48 -10 -36 -29 -17 -35
      C 4 -42 32 -38 48 -28 C 61 -20 68 -9 67 5
      C 65 24 52 35 36 40 C 25 44 15 45 5 45
      C -20 45 -39 35 -44 10 Z
    `);
    const tail = path(`
      M 13 -9 C 8 -19 -2 -22 -10 -18
      C -19 -20 -28 -13 -28 -4 C -32 5 -25 16 -15 18
      C -3 22 12 15 16 6 C 19 0 17 -5 13 -9 Z
    `);
    const backPaw = path(`
      M -13 -8 C -12 -17 1 -19 8 -12
      C 16 -13 24 -8 24 -1 C 24 5 15 7 6 7
      C -6 8 -15 4 -13 -8 Z
    `);
    const longEar = path(`
      M -13 6 C -17 -7 -20 -28 -17 -48
      C -15 -62 -10 -72 -3 -72 C 7 -73 14 -59 17 -44
      C 21 -27 18 -7 12 6 C 6 14 -8 14 -13 6 Z
    `);
    const longEarHeart = path(`
      M -8 -4 C -13 -17 -14 -38 -10 -54
      C -8 -63 -5 -66 -2 -64 C 4 -62 9 -49 10 -36
      C 12 -23 9 -9 5 -3 C 1 2 -5 2 -8 -4 Z
    `);
    const foldedEarHeart = path(`
      M -8 -4 C -13 -17 -14 -36 -11 -48
      C -9 -55 -4 -58 2 -56 C 9 -54 11 -47 11 -39
      C 13 -26 9 -10 5 -4 C 1 2 -5 2 -8 -4 Z
    `);
    const band = path(`
      M -38 -8 C -22 3 10 8 43 -6 C 47 -7 48 0 46 5
      C 43 16 31 22 11 25 C -10 28 -30 22 -37 14
      C -42 8 -42 -2 -38 -8 Z
    `);
    const scarfEnd = path(`
      M 4 -5 C -6 -3 -21 1 -32 8 C -36 11 -39 17 -38 20
      C -37 23 -31 21 -26 23 C -18 28 -13 23 -5 16
      C 0 11 6 9 9 4 C 10 0 8 -3 4 -5 Z
    `);
    const buckle = path(`
      M -7 -6 C -4 -8 5 -8 8 -6 C 11 -4 11 7 8 10
      C 5 13 -4 13 -7 11 C -11 9 -11 -3 -7 -6 Z
      M -3 -2 C -5 -2 -6 -1 -6 2 C -6 5 -5 7 -3 7
      C -1 8 4 7 5 6 C 6 5 6 0 5 -1 C 4 -3 -1 -3 -3 -2 Z
    `);
    const eyeShape = path(`
      M -8 2 C -9 -6 -5 -12 0 -12 C 6 -13 10 -7 10 0
      C 10 7 7 12 1 12 C -5 13 -8 9 -8 2 Z
    `);
    const noseShape = path(`
      M -6 -2 C -4 -5 4 -5 6 -2 C 8 1 3 5 1 6
      C -1 7 -6 3 -7 1 C -8 0 -7 -1 -6 -2 Z
    `);
    const beadShape = path(`
      M 0 -4.8 C 1.8 -3.7 4 0 3.5 2.2
      C 3 5 -1.8 5.6 -3.2 2.8 C -4.3 1 -2.2 -3.1 0 -4.8 Z
    `);
    const pelletShape = path(`
      M -5 -1 C -4 -4 -1 -5 2 -4 C 5 -4 7 -1 6 2
      C 5 5 0 5 -3 4 C -5 3 -6 1 -5 -1 Z
    `);

    return function draw(c, env = {}, r = {}, a) {
      const t = clamp(number(r.time), 0, 1e9);
      const stage = r.stage || "adult";
      const action = r.action || "idle";
      const young = stage === "young";
      const old = stage === "old";
      const growth = unit(number(r.growth, number(r.phase, 0.45)));
      const walking = action === "walk";
      const jumping = action === "jump" || number(r.hop) > 0.02;
      const moving = walking || jumping;
      const eating = !moving && (action === "eat" || (action === "idle" && r.feeding));
      const asleep = !moving && !eating &&
        (action === "sleep" || stage === "rest" || old);
      const snow = !!env.snow || env.sky === "snow";
      const rain = !snow && (!!env.rain || env.sky === "rain");
      const night = !!env.night;
      const sun = !night && !rain && !snow && (!!env.sun || env.sky === "sun");
      const wind = unit(number(env.wind));
      const cold = unit((10 - number(env.temperature, 19)) / 18);
      const ink = night ? "#42313d" : "#442e34";
      const scarfInk = night ? "#502d3a" : "#632f30";
      const furColors = night ? ["#f8f4f6", "#eee6ed", "#ddd0db", "#b6a4b6"]
        : rain ? ["#fcfbfa", "#f6f0f0", "#e8dee3", "#c6b5c1"]
        : sun ? ["#fffefd", "#fcf7f4", "#f0e5e7", "#d0bec8"]
        : ["#fffdfc", "#fbf5f4", "#ede2e6", "#cdbcc8"];

      const dx = number(env.kakaDx) * (r.facing === -1 ? -1 : 1);
      const dy = number(env.kakaDy);
      const distance = Math.max(0, number(env.kakaDistance, Math.hypot(dx, dy)));
      const interest = !moving && !eating && !asleep && (env.kakaPresent || env.hover)
        ? 1 - smooth(120, 218, distance)
        : 0;

      const tending = moving || eating || asleep ? -1 : wrap(t, young ? 13.2 : 11.7);
      const reach = smooth(6.3, 6.8, tending) * (1 - smooth(8.23, 8.97, tending));
      const lower = smooth(6.94, 7.7, tending) * (1 - smooth(8.14, 8.64, tending));
      const openPin = smooth(6.71, 6.87, tending) * (1 - smooth(7.06, 7.35, tending));
      const pelletAlpha = smooth(6.88, 7.08, tending) * (1 - smooth(7.99, 8.27, tending));
      const release = smooth(7.82, 8.25, tending);

      const speed = old ? 1.55 : young ? 2.3 : 2.08;
      const stride = (walking && !jumping ? 1 : 0) * (old ? 0.73 : 1);
      const cycle = t * tau * speed;
      const air = jumping ? unit(number(r.hop, Math.sin(Math.PI * wrap(t, 0.84) / 0.84))) : 0;
      const squeeze = jumping ? (1 - air) * (0.73 + 0.27 * Math.cos(t * 7.4) ** 2) : 0;
      const breath = Math.sin(t * tau / (asleep ? 3.6 : 2.72));
      const bob = stride * (0.4 - 1.55 * Math.cos(2 * cycle));
      const nibble = eating ? (0.5 + 0.5 * Math.sin(t * tau * (old ? 3.1 : 4.3))) : 0;
      const offered = unit(number(r.offer, 0.5));

      const curiousYaw = clamp(Math.atan2(dx, Math.max(36, distance * 0.54)), -1.08, 1.12);
      const neutralYaw = 0.78 + 0.055 * Math.sin(t * 1.7);
      const wantYaw = moving ? 1.18
        : asleep ? 0.58
        : eating ? 0.96
        : mix(mix(neutralYaw, curiousYaw, interest), 1.03, reach);
      const state = a && a.state;
      const previous = state && state.whiteRabbit;
      const gap = previous ? t - previous.t : 0;
      const continuous = previous && previous.stage === stage && gap > 0 && gap < 0.25;
      const yaw = continuous && !moving && !asleep && previous.asleep === asleep
        ? mix(previous.yaw, wantYaw, 1 - Math.exp(-11 * gap))
        : wantYaw;
      if (state) state.whiteRabbit = { t, stage, yaw, asleep };

      const turn = Math.sin(yaw);
      const size = young ? 0.875 + 0.06 * growth : old ? 0.974 : 1;
      const bodyX = (asleep ? 107 : 109) + stride * 1.8 * Math.sin(cycle) + 3 * air;
      const bodyY = asleep
        ? 184.3 - 1.35 * breath
        : 172 + bob + 0.72 * breath - 4 * air + 4 * squeeze + 3.65 * lower + 1.2 * cold;
      const torsoWidth = asleep ? 1.11 + 0.014 * breath : 1 + 0.082 * squeeze - 0.041 * air;
      const torsoHeight = asleep
        ? 0.77 + 0.018 * breath
        : 0.995 + 0.013 * breath + 0.061 * air - 0.112 * squeeze - 0.075 * lower;
      const headX = (asleep ? 142 : 140) + 8 * (turn - 0.62) +
        3.3 * stride + 3 * air + 5 * lower + (eating ? 3 : 0);
      const headY = asleep
        ? 169.3 - 1.12 * breath
        : 125 + bob + 0.8 * breath - 5.1 * air + 7.5 * squeeze + 10.6 * lower +
          (eating ? 5.8 + 1.6 * nibble : 0) + 1.4 * cold +
          interest * (1 - reach) * clamp(dy / 35, -2.5, 2.5);
      const pitch = asleep ? 0.29
        : eating ? 0.245 + 0.065 * nibble
        : 0.018 + stride * (0.058 + 0.033 * Math.sin(cycle)) +
          0.177 * air + 0.16 * lower + interest * (1 - reach) * clamp(dy / 580, -0.12, 0.13);
      const headWidth = 1 + (young ? 0.046 : 0) + (asleep ? 0.013 : 0) - 0.054 * Math.abs(turn);
      const headHeight = asleep ? 0.854 + 0.012 * breath : 1 + 0.035 * air - 0.021 * squeeze;
      const noseX = 63 * turn + (asleep ? 0 : 0.5 * Math.sin(t * 13.4) ** 5);
      const noseY = 17 + 0.75 * nibble;
      const scarfX = bodyX + 17 + 3 * turn;
      const scarfY = bodyY - 12 + (asleep ? 10 : 0);
      const scarfAngle = asleep ? 0.14 : 0.019 + 0.052 * Math.sin(cycle - 0.65) * stride + 0.06 * air;

      function place(x, y, angle, sx, sy, drawPart) {
        c.save();
        c.translate(x, y);
        c.rotate(angle);
        c.scale(sx, sy);
        drawPart();
        c.restore();
      }

      function locate(originX, originY, angle, sx, sy, x, y) {
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        return {
          x: originX + x * sx * cos - y * sy * sin,
          y: originY + x * sx * sin + y * sy * cos
        };
      }

      function linear(x0, y0, x1, y1, ...colors) {
        const gradient = c.createLinearGradient(x0, y0, x1, y1);
        colors.forEach((color, i) => gradient.addColorStop(i / (colors.length - 1), color));
        return gradient;
      }

      function radial(x, y, radius, ...colors) {
        const gradient = c.createRadialGradient(x, y, 0, x, y, radius);
        colors.forEach((color, i) => gradient.addColorStop(i / (colors.length - 1), color));
        return gradient;
      }

      function cream(x, y, radius, shaded = false) {
        const gradient = c.createRadialGradient(x, y, 1, x + 8, y + 12, radius);
        gradient.addColorStop(0, shaded ? furColors[1] : furColors[0]);
        gradient.addColorStop(0.43, shaded ? furColors[2] : furColors[1]);
        gradient.addColorStop(0.73, shaded ? furColors[3] : furColors[2]);
        gradient.addColorStop(1, shaded ? (night ? "#a38ea2" : "#b7a2af") : furColors[3]);
        return gradient;
      }

      function stroke(shape, color, width) {
        c.strokeStyle = color;
        c.lineWidth = width;
        c.stroke(typeof shape === "string" ? path(shape) : shape);
      }

      function paint(shape, fill, width = 0, detail, edge = ink) {
        c.fillStyle = fill;
        c.fill(shape);
        if (detail) {
          c.save();
          c.clip(shape);
          detail();
          c.restore();
        }
        if (width) stroke(shape, edge, width);
      }

      function oval(x, y, rx, ry, color) {
        const ellipse = new Path2D();
        ellipse.ellipse(x, y, rx, ry, 0, 0, tau);
        paint(ellipse, color);
      }

      function water(x, y, scale, angle) {
        place(x, y, angle, scale, scale, () => {
          paint(beadShape, linear(-2, -4, 2, 4, "#fbffffc4", "#aacccc50", "#8ab0b39c"),
            0.75, null, "#6c939568");
          stroke("M -0.9 -2.6 Q -2.2 -1.4 -2.2 0.1", "#ffffffdd", 1);
        });
      }

      function frost(shape, x0, y0, x1, y1) {
        paint(shape, linear(x0, y0, x1, y1,
          night ? "#f8f1f7" : "#ffffff", "#f5eef3", "#d5c7d5"), 0.85, null, "#aa8ea354");
      }

      function footfall(offset) {
        const phase = cycle + offset;
        return {
          x: stride * Math.sin(phase),
          lift: stride * Math.max(0, Math.cos(phase)) ** 1.35
        };
      }

      function forepaw(sx, sy, px, py, far, toes) {
        const length = Math.hypot(px - sx, py - sy);
        const shoulder = far ? 10.2 : 13;
        const pad = far ? 8 : 9.5;
        const elbow = far ? 3 : 4.6;
        const end = far ? 5.8 : 6.8;
        const curve = `
          M ${-shoulder} -4
          C ${-shoulder - 1} ${length * 0.14}
            ${-pad - elbow - 1} ${length * 0.36} ${-pad - elbow} ${length * 0.55}
          C ${-pad - elbow + 1} ${length * 0.75}
            ${-pad - 1} ${length - 3} ${-pad} ${length + 1}
          C ${-pad + 1} ${length + end + 1}
            ${pad - 2} ${length + end + 2} ${pad} ${length + 1}
          C ${pad + 2} ${length - 3}
            ${pad - 1} ${length - 5} ${pad - 3} ${length * 0.64}
          C ${pad - 5} ${length * 0.39}
            ${shoulder + 2} ${length * 0.18} ${shoulder} -4
        `;
        const mitten = path(`${curve} C ${shoulder - 3} -11 ${-shoulder + 4} -11 ${-shoulder} -4 Z`);

        place(sx, sy, Math.atan2(py - sy, px - sx) - Math.PI / 2, 1, 1, () => {
          const fur = c.createLinearGradient(0, -7, 0, length + end);
          fur.addColorStop(0, far ? (night ? "#a891a5" : "#bdaab7") : "#f4e7e800");
          fur.addColorStop(0.21, far ? (night ? "#b8a4b7" : "#cebcc8") : "#eee0e466");
          fur.addColorStop(0.48, far
            ? (night ? "#d1c0d0" : "#e9dfe3")
            : (night ? "#e8dfe7" : "#fcf5f2"));
          fur.addColorStop(0.75, far
            ? (night ? "#e5dae7" : "#f7efee")
            : (night ? "#f2e9ee" : "#fffaf7"));
          fur.addColorStop(1, night ? "#b19db0" : "#ccbac7");

          paint(mitten, fur, 0, () => {
            c.fillStyle = radial(pad + 1, length * 0.61, pad * 1.8,
              far ? "#60435640" : "#66475837", "#946e8415", "#946e8400");
            c.fillRect(-shoulder - 4, 0, shoulder * 2 + 8, length + end + 2);
            stroke(`M ${-pad + 1} ${length - 1}
              Q ${-pad + 1} ${length + 3} ${-pad * 0.43} ${length + 4}`,
              night ? "#f6e7f092" : "#fffdfab8", 1.6);
            if (toes) {
              stroke(`M ${pad * 0.27} ${length + end - 1.2}
                Q ${pad * 0.12} ${length + 2.6} ${pad * 0.3} ${length + 0.2}`,
                "#86687389", 1.3);
            }
          });

          const edge = c.createLinearGradient(0, 0, 0, Math.max(8, length * 0.83));
          edge.addColorStop(0, far ? "#48333d60" : "#48333d00");
          edge.addColorStop(0.35, far ? "#48333db0" : "#64445052");
          edge.addColorStop(1, ink);
          stroke(curve, edge, far ? 2.65 : 3);
        });
      }

      const farStep = footfall(Math.PI);
      const nearStep = footfall(0);
      const nearHindStep = footfall(Math.PI * 0.84);
      const farHindStep = footfall(-Math.PI * 0.16);
      const fruitAt = locate(headX, headY, pitch, headWidth, headHeight,
        noseX + 13.4 + 2.3 * (1 - offered) - 1.8 * nibble, noseY + 21 - 4.25 * nibble);
      const pinAt = locate(scarfX, scarfY, scarfAngle, 1, 1, 24, 19);

      let nearX = (asleep ? 148 : 146) + 13.7 * nearStep.x + 15 * air - 3 * squeeze;
      let nearY = (asleep ? 211 : 214) - 11 * nearStep.lift - 17 * air;
      let farX = (asleep ? 167 : 164) + 12 * farStep.x + 10 * air;
      let farY = (asleep ? 207 : 208) - 11 * farStep.lift - 13 * air;
      if (eating) {
        nearX = fruitAt.x - 9.6 - 0.8 * (1 - nibble);
        nearY = fruitAt.y + 11.4 + 0.9 * (1 - nibble);
        farX = fruitAt.x + 12.4 - 0.8 * nibble;
        farY = fruitAt.y + 3.9 - 0.55 * nibble;
      } else {
        nearX = mix(nearX, mix(pinAt.x + 5, 181, lower), reach);
        nearY = mix(nearY, mix(pinAt.y + 5, 212, lower), reach);
        farX += 4 * lower;
      }

      function nearForepaw() {
        const shoulderX = bodyX + (eating ? 49 : 31 + 4 * lower);
        const shoulderY = bodyY + (asleep ? 12 : eating ? 13 : 14 - 3 * reach);
        forepaw(shoulderX, shoulderY, nearX, nearY, false, !asleep);
      }

      function drawApple() {
        place(fruitAt.x, fruitAt.y, -0.2 - 0.17 * nibble, 1, 1, () => {
          const bite = 4.4 * smooth(0.38, 0.8, offered);
          const apple = path(`
            M -2 -9 C 2 -9 5 -12 10 -10
            C 17 -8 17 0 13 7 C 10 12 6 14 2 13
            C -1 12 -2 12 -5 13 C -10 13 -14 7 -15 1
            C -16 -4 -14 -9 -10 -10
            Q -8 ${-10 + bite} -6 ${-10 + bite} Q -4 ${-10 + bite} -2 -9 Z
          `);
          stroke("M -2 -8 Q -2 -14 3 -17", "#62513b", 1.85);
          paint(path("M -1 -12 Q 2 -21 12 -18 Q 10 -12 -1 -12 Z"),
            linear(1, -19, 8, -12, night ? "#c0cb8a" : "#dce592", night ? "#627956" : "#789b55"),
            1.35, null, "#47543b");
          paint(apple, radial(-6, -6, 20,
            night ? "#f6c9a5" : "#ffe4b9", night ? "#db8872" : "#f79a70",
            night ? "#b25055" : "#db5b55", night ? "#7d3e4e" : "#9f4351"),
          2.2, () => {
            stroke("M -10 -5 Q -8 -7 -5 -6", "#ffefdbdb", 1.7);
            stroke("M 4 10 Q 9 9 11 5", "#f7b3aa90", 1.3);
          }, "#663740");
        });
      }

      function drawEar(side) {
        const folded = side === -1;
        const back = side * turn > 0;
        const rootX = -10.5 * turn + side * (16 + 9.8 * Math.cos(yaw));
        const rootY = -37.5 - side * 4.6 * turn;
        const lag = folded ? 0.91 : 0.55;
        const gust = wind * (Math.sin(t * 2.45 - lag) * 0.115 + 0.105);
        const followThrough = stride * (0.12 * Math.sin(cycle - lag) - 0.15) -
          0.59 * air + 0.065 * squeeze;
        const tipTremor = asleep ? 0.025 * Math.sin(t * 8.1 - lag) ** 5 : 0;
        const angle = asleep
          ? (folded ? -1.22 : -0.89) + tipTremor + 0.35 * gust + 0.023 * breath
          : (folded ? -0.19 : 0.082) + side * turn * 0.075 + gust + followThrough -
            0.19 * rain - 0.1 * snow - 0.08 * cold - 0.13 * eating -
            0.15 * lower + 0.032 * Math.sin(t * 3.3 - lag);
        const flex = (asleep ? 1.25 : 0.8 + 1.55 * wind + 1.7 * stride) *
          Math.sin(t * (asleep ? 8.1 : 4.6) - lag);
        const earWidth = 0.94 + 0.08 * Math.cos(yaw - side * 0.32);
        const earLength = (folded ? 0.98 : 0.944) * (asleep ? 0.91 : 1);

        place(rootX, rootY, angle, earWidth, earLength, () => {
          const shape = folded ? path(`
            M -13 6 C -18 -9 -20 -33 -17 -49
            C -15 -62 -9 -68 0 -67
            C 9 -67 ${16 + flex} -61 ${21 + flex} -56
            C ${26 + flex} -51 ${31 + flex} -47 ${28 + flex} -43
            C ${26 + flex} -39 ${20 + flex} -39 15 -42
            C 17 -27 17 -8 11 6 C 5 14 -8 14 -13 6 Z
          `) : longEar;
          paint(shape, cream(-10, -53, 70, back), 4.25, () => {
            paint(folded ? foldedEarHeart : longEarHeart,
              linear(-8, -58, 7, -3,
                night ? "#f0b9bb" : "#ffd3c4", night ? "#d997a6" : "#f6aaab",
                night ? "#aa7a98" : "#cb899f"));
            stroke(`M -14 -38 Q -16 -55 -9 ${folded ? -62 : -66}`,
              night ? "#fff2f771" : "#fffdfaaf", 1.9);
            stroke("M 13 -30 Q 14 -14 8 -2", "#fbe8f094", 1.7);
            if (folded) {
              const lip = path(`
                M -3 -65 C 5 -63 9 -57 12 -50
                C ${15 + flex} -44 ${23 + flex} -41 ${28 + flex} -43
                C ${30 + flex} -47 ${24 + flex} -53 ${20 + flex} -57
                C ${13 + flex} -65 6 -68 -3 -65 Z
              `);
              paint(lip, linear(6, -66, 23, -43,
                night ? "#f2e8ef" : "#fffaf8", "#ebdce4", "#c7aabd"));
              stroke(`M 2 -63 C 8 -60 10 -54 13 -50 Q ${18 + flex} -43 ${25 + flex} -43`,
                "#8b677aab", 1.75);
              stroke(`M 7 -64 Q ${15 + flex} -62 ${20 + flex} -55`, "#fff7f4cc", 1.4);
            }
            if (snow) {
              frost(path(`
                M -16 -61 Q -10 -71 -4 -73 Q 1 -74 5 -69
                Q 8 -67 7 -64 Q 6 -61 2 -63 Q -1 -60 -4 -62
                Q -8 -58 -11 -60 Q -14 -58 -16 -61 Z
              `), -10, -72, 3, -60);
            } else if (rain) {
              water(folded ? 8 + flex : -7, folded ? -59 : -54, 0.67, -angle * 0.65);
            }
          });
        });
      }

      function drawEye(side) {
        const angle = yaw + side * 0.61;
        const depth = Math.cos(angle);
        const visibility = smooth(0.035, 0.29, depth);
        if (visibility <= 0) return;

        const x = 55 * Math.sin(angle) + 3.1 * turn;
        const y = -3 + 9.1 * depth + 0.45 * nibble;
        const eyeWidth = Math.max(0.18, depth) ** 0.68;
        const period = young ? 4.36 : 5.28;
        const blinkTime = wrap(t + 1.24 - (side * turn > 0 ? 0.023 : 0), period);
        const blink = smooth(2.07, 2.15, blinkTime) * (1 - smooth(2.18, 2.34, blinkTime));
        const openness = asleep ? 0 : 1 - blink * 0.99 - 0.13 * nibble;
        place(x, y, -0.095 * Math.sin(angle), eyeWidth, 1, () => {
          c.globalAlpha *= visibility;
          if (openness > 0.055) {
            place(0, 0, 0, 1, openness, () => {
              paint(eyeShape, linear(-4, -10, 5, 12, "#231920", "#352124", "#613b39"),
                1.15, null, "#2c1b20");
              oval(-2.7 + 0.8 * turn, -4.7, 2.85, 3.05, "#fffdfa");
            });
          }
          const shut = 1 - smooth(0.045, 0.2, openness);
          if (shut > 0) {
            c.globalAlpha *= shut;
            stroke(asleep ? "M -8 -1 Q -1 6 8 0" : "M -8 1 Q 0 -1 8 1",
              "#52323a", asleep ? 2.65 : 2.25);
          }
        });
      }

      function drawHead() {
        place(headX, headY, pitch, headWidth, headHeight, () => {
          const far = turn < 0 ? -1 : 1;
          drawEar(far);
          drawEar(-far);
          const cheek = 7.1 * turn;
          const silhouette = path(`
            M ${-58 + cheek} 9
            C ${-61 + cheek} -11 -47 -35 -27 -43
            C -8 -51 17 -51 ${32 + cheek * 0.3} -43
            C 48 -34 ${57 + cheek} -15 ${58 + cheek} 1
            C ${66 + cheek} 16 ${60 + cheek} 32 ${44 + cheek} 41
            C ${29 + cheek} 50 ${1 + cheek * 0.65} 53 ${-21 + cheek * 0.65} 48
            C ${-44 + cheek} 45 ${-57 + cheek} 31 ${-58 + cheek} 9 Z
          `);
          paint(silhouette, cream(-28, -33, 107), 4.65, () => {
            place(-22, -24, -0.37, 39, 23, () => {
              oval(0, 0, 1, 1, radial(-0.15, -0.12, 1.2, "#ffffff73", "#fffcfa2b", "#fffcfa00"));
            });
            stroke("M -46 -19 C -38 -33 -23 -41 -9 -42",
              sun ? "#fffefcef" : "#fff9faac", 2.9);
            stroke(`M ${22 + cheek} 44 C ${42 + cheek} 41 ${54 + cheek} 31 ${57 + cheek} 20`,
              night ? "#f6e3f19b" : "#fff0f19b", 2.1);

            for (const side of [far, -far]) {
              const angle = yaw + side * 0.82;
              const depth = Math.cos(angle);
              const visibility = smooth(0.025, 0.42, depth);
              if (visibility <= 0) continue;
              place(54 * Math.sin(angle), 18 + 9.2 * depth,
                -0.16 + 0.16 * turn, 15 * (0.38 + 0.62 * depth), 9.6, () => {
                  c.globalAlpha *= visibility;
                  oval(0, 0, 1, 1, radial(-0.13, -0.12, 1.1,
                    night ? "#dc8e9bbd" : "#f4a090d6", "#efa29789", "#f2b6a000"));
                });
            }

            place(noseX - 2 * turn, noseY + 9, 0, 19 - 3.3 * Math.abs(turn), 14, () => {
              oval(0, 0, 1, 1, radial(-0.12, -0.13, 1.13,
                night ? "#fff4f2cc" : "#fffdf8e5", "#fff8f471", "#fff8f400"));
            });
            drawEye(far);
            drawEye(-far);

            place(noseX, noseY, 0.11 * turn, 1 - 0.24 * Math.abs(turn), 1, () => {
              const mouth = 1.3 * nibble;
              stroke(`M 0 4 Q 0 8 0 ${9 + mouth}
                Q -5 ${15 + mouth} -10 ${10 + mouth}
                M 0 ${9 + mouth} Q 5 ${14 + mouth} 8 ${9 + mouth}`,
                "#865761", 1.65);
              paint(noseShape, linear(-3, -4, 3, 6,
                night ? "#eda8ac" : "#f6b3a7", "#da8a8e", "#ae6578"),
              1.15, null, "#955a6b");
              stroke("M -3 -2 Q -1 -3 1 -2.7", "#fff1eae8", 1.35);
            });

            if (snow) {
              frost(path(`
                M -36 -39 Q -27 -48 -17 -47 Q -10 -48 -4 -44
                Q 1 -41 -3 -39 Q -6 -37 -12 -40 Q -17 -36 -22 -39
                Q -25 -35 -30 -37 Q -34 -35 -36 -39 Z
              `), -27, -47, -19, -37);
            } else if (rain) {
              water(-33, -25, 0.91, -0.26);
              water(-17, -33, 0.52, 0.13);
            }
          });
        });
      }

      c.save();
      c.lineJoin = "round";
      c.lineCap = "round";
      c.translate(128, 224);
      c.scale(size, size);
      c.translate(-128, -224);

      place(bodyX - 45, bodyY + (asleep ? 8 : 12) - 2 * air,
        -0.18 + stride * 0.14 * Math.sin(cycle - 0.78) - 0.22 * air + 0.043 * breath,
        asleep ? 0.92 : 1, 1, () => {
          paint(tail, cream(-19, -12, 43), 4.2, () => {
            stroke("M -24 -4 C -26 -10 -18 -16 -12 -14", "#fffdfab6", 2.05);
            stroke("M -17 14 Q -4 18 7 10", "#fae7efa0", 1.7);
          });
        });

      place(89 + 12 * farHindStep.x + 10 * air, 210 - 8.4 * farHindStep.lift - 14 * air,
        -0.05 - 0.12 * air, 0.96, 1, () => paint(backPaw, cream(-5, -12, 37, true), 3.1));

      forepaw(bodyX + (eating ? 63 : 39), bodyY + (eating ? 5 : 8),
        farX, farY, true, eating);

      place(bodyX, bodyY, -0.07 * air + 0.033 * lower, torsoWidth, torsoHeight, () => {
        paint(eating ? leaningBody : body, cream(-24, -23, eating ? 92 : 83), 4.35, () => {
          c.fillStyle = radial(30, -22, 48, "#66425763", "#956e822d", "#956e8200");
          c.fillRect(-14, -40, 82, 65);
          stroke("M -37 -3 C -34 -17 -20 -28 -9 -30", "#fffcf9b3", 2.45);
          stroke(eating ? "M 7 40 C 29 41 48 33 59 21" : "M 5 40 C 25 41 43 29 47 18",
            "#f9e5edab", 2.05);
        });
      });

      const hipX = bodyX - 21;
      const hipY = bodyY + (asleep ? 12 : 15);
      const heelX = (asleep ? 97 : 105) + 14 * nearHindStep.x + 8 * air - 4 * squeeze;
      const heelY = 216 - 9.8 * nearHindStep.lift - 21 * air;
      const hindLeg = path(`
        M ${hipX - 20} ${hipY - 13}
        C ${hipX - 10} ${hipY - 24} ${hipX + 6} ${hipY - 24} ${hipX + 16} ${hipY - 12}
        C ${hipX + 24} ${hipY - 3} ${heelX - 6} ${heelY - 15} ${heelX + 3} ${heelY - 13}
        C ${heelX + 14} ${heelY - 15} ${heelX + 26} ${heelY - 11} ${heelX + 26} ${heelY - 4}
        C ${heelX + 27} ${heelY + 3} ${heelX + 16} ${heelY + 6} ${heelX + 4} ${heelY + 6}
        C ${heelX - 15} ${heelY + 7} ${hipX - 24} ${heelY + 1} ${hipX - 25} ${hipY + 7}
        C ${hipX - 27} ${hipY - 1} ${hipX - 25} ${hipY - 8} ${hipX - 20} ${hipY - 13} Z
      `);
      paint(hindLeg, cream(hipX - 12, hipY - 14, 59), 2.95, () => {
        stroke(`M ${hipX - 20} ${hipY - 5} Q ${hipX - 15} ${hipY - 16} ${hipX - 5} ${hipY - 16}`,
          "#fffaf7a6", 1.9);
        stroke(`M ${heelX + 18} ${heelY - 6} Q ${heelX + 21} ${heelY - 4} ${heelX + 20} ${heelY - 1}`,
          "#896c7c8e", 1.45);
      });

      const reachingPin = reach > 0.03;
      if (!eating && !reachingPin) nearForepaw();

      place(scarfX, scarfY, scarfAngle, 1, 1, () => {
        place(23, 16, 0.17 * Math.sin(cycle - 1.17) * stride +
          wind * (0.18 * Math.sin(t * 3.3 - 1) + 0.16) + 0.3 * air - 0.11 * breath,
        1, 1, () => {
          paint(scarfEnd, linear(-27, 4, -10, 25,
            night ? "#cf7f73" : "#f49a75", night ? "#a95354" : "#d76249",
            night ? "#743c49" : "#963f40"), 3.15, () => {
            stroke("M -31 12 Q -16 7 -7 3", night ? "#ffd6cb76" : "#ffddc297", 1.5);
          }, scarfInk);
        });
        paint(band, linear(-16, -7, 10, 29,
          night ? "#d48a80" : sun ? "#ffb997" : "#f7aa87",
          night ? "#b65a57" : rain ? "#ca6351" : "#df654a",
          night ? "#823f4a" : "#a7443c"), 3.55, () => {
          stroke("M -35 5 C -20 21 18 21 41 7", night ? "#ffd6c57c" : "#ffe1ce9e", 2);
          stroke("M 1 24 Q 23 22 35 15", "#76374275", 1.7);
        }, scarfInk);
        place(24, 19, -0.36 + 0.075 * breath + 0.67 * openPin, 1, 1, () => {
          oval(1.4, 3, 9.7, 11,
            radial(1.4, 3, 11, "#60303893", "#6b373e45", "#6b373e00"));
          paint(buckle, linear(-8, -7, 8, 12,
            night ? "#f0d5ad" : "#ffedc3", night ? "#c9a06d" : "#dfb477",
            night ? "#9d6e54" : "#bb8554", night ? "#795044" : "#986344"),
          1.65, () => {
            stroke("M -7 -2 Q -7 -6 -2 -6 L 4 -6",
              night ? "#fff1d4ad" : "#fff8ddd9", 1.4);
            stroke("M 7 7 Q 6 10 2 10", "#f9d59eaa", 1.25);
          }, night ? "#573b38" : "#68432e");
          stroke("M -6 2 Q -0.5 1.7 4.5 2.8", "#81563e", 3.15);
          stroke("M -6 1.5 Q -0.5 1.3 4.5 2.4", night ? "#d6ad7b" : "#f0ce94", 1.55);
        });
      });

      if (eating) {
        drawApple();
        nearForepaw();
      }
      drawHead();

      if (pelletAlpha > 0) {
        c.save();
        c.globalAlpha *= pelletAlpha;
        place(nearX + 9.9 + 2.5 * release, Math.min(219, nearY - 3 + 12.2 * release),
          -0.25 + 1.3 * release, 0.82 + 0.18 * lower, 1, () => {
            paint(pelletShape, linear(-4, -4, 4, 5, "#d4a374", "#a1755d", "#674958"),
              1.25, () => stroke("M -3 -1 Q -1 -3 1 -2", "#f1cf9aa6", 1.1), "#4d343b");
          });
        c.restore();
      }

      if (reachingPin) nearForepaw();
      c.restore();
    };
  })()
});
