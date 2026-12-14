Kaka.define({
  type: "animal",
  name: "白兔",
  use: "plant",

  draw: (() => {
    const TAU = 2 * Math.PI;
    const P = d => new Path2D(d);
    const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
    const unit = x => clamp(x, 0, 1);
    const mix = (x, y, u) => x + (y - x) * u;
    const num = (x, fallback = 0) => Number.isFinite(x) ? x : fallback;
    const fract = x => x - Math.floor(x);
    const ease = (lo, hi, x) => {
      const u = unit((x - lo) / (hi - lo));
      return u * u * (3 - 2 * u);
    };
    const pulse = (lo, peak, hi, x) => ease(lo, peak, x) * (1 - ease(peak, hi, x));
    const stateKey = Symbol("白兔");

    function tint(a, b, u) {
      const channel = i => Math.round(mix((a >>> i) & 255, (b >>> i) & 255, u));
      return `rgb(${channel(16)},${channel(8)},${channel(0)})`;
    }

    function grain(seed, i) {
      let n = Math.imul(seed + 7, 0x9e3779b1) ^ Math.imul(i + 31, 0x85ebca6b);
      n = Math.imul(n ^ (n >>> 16), 0x7feb352d);
      n = Math.imul(n ^ (n >>> 15), 0x846ca68b);
      return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
    }

    const art = {
      tail: P(`M 8 6 C 4 15 -8 19 -17 16 Q -24 18 -30 12
        Q -37 13 -39 7 Q -46 5 -43 -1 Q -48 -6 -42 -11 Q -45 -17 -39 -20
        Q -36 -27 -29 -26 C -23 -32 -16 -29 -12 -28 Q -7 -30 -3 -24
        C 9 -23 14 -3 8 6 Z`),
      thigh: P(`M -28 6 C -32 -8 -24 -22 -11 -25 C 0 -29 15 -25 22 -17
        C 29 -10 29 0 22 7 Q 16 14 23 18 Q 25 20 24 23
        C 17 29 -4 29 -14 25 Q -21 24 -24 19 Q -29 15 -28 6 Z`),
      hind: P(`M -13 -5 C -14 -11 -8 -14 -1 -13 C 6 -13 14 -12 17 -7
        C 20 -3 19 1 14 1.7 Q 11 2.9 8 1.8 Q 5 3.1 1 1.9
        Q -3 3 -7 1.6 C -11 1.4 -14 -1 -13 -5 Z`),
      paw: P(`M -10 -5 C -12 -10 -8 -15 -1 -15 C 6 -16 11 -11 12 -6
        C 14 -1 11 2 7 2 Q 4 3.3 1 2 Q -2 3.4 -5 2 Q -11 2 -10 -5 Z`),
      upright: P(`M -8 7 C -16 1 -15 -14 -12 -29 C -9 -44 -9 -56 -2 -65
        C 3 -73 11 -76 16 -71 C 24 -66 24 -52 22 -41
        C 20 -26 14 -15 9 -5 Q 2 13 -8 7 Z`),
      uprightPink: P(`M -5 0 C -11 -6 -10 -18 -7 -29 C -3 -42 -5 -54 2 -63
        C 6 -69 12 -70 15 -65 C 20 -58 18 -45 15 -34
        C 11 -22 6 -9 0 0 Q -3 4 -5 0 Z`),
      bent: P(`M -10 9 C -19 3 -17 -10 -20 -25 C -23 -38 -32 -47 -37 -57
        C -44 -68 -41 -76 -33 -77 C -24 -80 -16 -74 -13 -65
        C -9 -53 -11 -46 -6 -33 C -1 -21 8 -10 7 0 Q 5 14 -10 9 Z`),
      bentPink: P(`M -9 2 C -15 -5 -13 -15 -17 -28 C -21 -40 -29 -48 -33 -59
        C -37 -68 -34 -73 -29 -71 C -23 -69 -20 -61 -19 -54
        C -18 -43 -14 -34 -9 -25 C -4 -16 1 -7 -2 0 Q -4 5 -9 2 Z`),
      fold: P(`M -38 -59 C -43 -69 -40 -76 -33 -77 C -24 -80 -17 -73 -14 -67
        C -20 -70 -24 -66 -24 -61 C -24 -55 -29 -54 -33 -57 Q -35 -60 -38 -59 Z`),
      eye: P(`M -10.8 -1.3 C -10.8 -8.6 -6.2 -12.4 -0.5 -12.4
        C 6.8 -12.7 11 -7.6 11 -0.4 C 11 7.4 6.5 12 0.2 12.2
        C -6.8 12.4 -11 7.3 -10.8 -1.3 Z`),
      ribbon: P(`M 3 -4 C -6 -8 -16 -5 -26 1 Q -37 8 -48 7
        Q -45 12 -40 13 Q -43 17 -45 19 C -36 20 -30 16 -24 13
        C -15 8 -7 10 1 8 Q 7 4 3 -4 Z`),
      collar: P(`M -31 -5 C -18 -4 -6 2 10 1 C 25 1 32 -5 39 -4
        C 44 -1 40 8 34 12 C 20 21 -3 22 -20 15
        C -29 12 -35 4 -31 -5 Z`),
      knot: P(`M -8 -4 C -5 -8 5 -7 8 -3 C 10 1 7 7 3 8
        C -3 9 -9 6 -10 2 Q -11 -1 -8 -4 Z`),
      bell: P(`M -5 6 C -10 8 -10 13 -11 18 C -12 23 -15 25 -14 28
        C -12 32 11 33 14 28 C 15 26 12 23 11 18 C 10 12 9 8 5 6 Q 0 3 -5 6 Z`),
      rim: P(`M -13.7 27.1 C -12.9 24.7 -5.6 24.2 0 24.3
        C 6 24.2 12.7 25 13.9 27.2 C 15 30.5 7.6 32.7 0 32.5
        C -7.8 32.5 -15.3 30.4 -13.7 27.1 Z`),
      cap: P(`M -7 9 C -11 7 -8 4 -5 3 Q -2 3 0 0
        Q 2 3 5 3 C 9 4 11 7 7 9 Q 4 10 2 8 Q 0 11 -3 8 Q -5 10 -7 9 Z`)
    };
    const bentCrown = [[-44, -68], [-41, -76], [-33, -77], [-24, -80], [-16, -74], [-13, -65], [-9, -53]];
    const uprightCrown = [[-12, -44], [-9, -56], [-2, -65], [3, -73], [11, -76], [16, -71], [24, -66]];

    return function draw(c, env = {}, r = {}, a) {
      const t = clamp(num(r.time), -1e8, 1e8);
      const stage = r.stage;
      const action = r.action;
      const travelling = action === "walk" || action === "jump";
      const jumping = action === "jump";
      const sleeping = action === "sleep" || stage === "rest";
      const feeding = action === "eat" || Boolean(r.feeding);
      const wind = unit(num(env.wind));
      const cold = 1 - ease(-4, 13, num(env.temperature, 18));
      const rain = env.rain || env.sky === "rain";
      const snow = env.snow || env.sky === "snow";
      const sun = env.sun || env.sky === "sun" || !env.sky;
      // 本地 +X 始终在前。只把访客坐标换算到兔子的局部坐标。
      const dx = num(env.kakaDx) * (r.facing === -1 ? -1 : 1);
      const dy = num(env.kakaDy);
      const distance = Math.max(0, num(env.kakaDistance, Math.hypot(dx, dy)));
      const attention = env.kakaPresent ? 1 - ease(39, 112, distance) : env.hover ? 0.74 : 0;
      const state = a && a.state;
      const prev = state && state[stateKey];
      const elapsed = prev ? t - prev.t : 0;
      const live = Boolean(prev && elapsed >= 0 && elapsed < 0.75);
      const dt = clamp(num(a && a.dt, live ? elapsed : 1 / 60), 0, 0.09);
      const blend = live && dt > 0;
      const follow = (before, next, rate) => blend ? mix(before, next, 1 - Math.exp(-dt * rate)) : next;
      const wasNear = live && prev.near;
      const near = !travelling && Boolean(env.hover || (env.kakaPresent && distance < (wasNear ? 101 : 84)));
      const arrived = near && !wasNear;
      const arrivedAt = travelling ? null : arrived ? t : live ? prev.arrivedAt : null;
      const arrivalSide = arrived ? (dx < -5 ? -1 : 1) : live ? prev.arrivalSide : 1;
      const sinceArrival = arrivedAt === null ? 10 : t - arrivedAt;
      const phase = unit(num(r.phase, 0.5));
      const offer = r.feeding ? ease(0, 0.64, num(r.offer, 1)) : 1;
      const goals = {
        rest: sleeping ? 1 : 0, young: stage === "young" ? 1 : 0, old: stage === "old" ? 1 : 0,
        walk: action === "walk" ? 1 : 0, eat: feeding ? 1 : 0, jump: jumping ? 1 : 0,
        tuck: jumping ? Math.max(unit(num(r.hop)), 0.87 * Math.sin(Math.PI * phase)) : 0,
        push: jumping ? pulse(0.11, 0.3, 0.57, phase) : 0,
        crouch: jumping ? pulse(0, 0.12, 0.32, phase) : 0,
        land: jumping ? pulse(0.67, 0.88, 1, phase) : 0,
        wet: rain ? 1 : 0, frost: snow ? 1 : 0, dark: env.night ? 1 : 0,
        cloud: sun && !rain && !snow ? 0 : 1,
        interest: travelling ? 0 : attention
      };
      const v = {};
      for (const key of Object.keys(goals)) {
        const rate = key === "rest" ? 5.4 : key === "wet" || key === "frost" ? 3.1
          : key === "cloud" || key === "dark" ? 4.3
          : key === "tuck" || key === "push" || key === "crouch" || key === "land" ? 20 : 10;
        v[key] = follow(live ? prev.v[key] : goals[key], goals[key], rate);
      }

      const { rest, young, old, wet, frost, dark, cloud, tuck, push, crouch, land } = v;
      const walk = v.walk * (1 - rest) * (1 - v.jump);
      const eat = v.eat * (1 - rest) * (1 - 0.72 * tuck);
      const curiosity = v.interest * (1 - 0.94 * rest);
      const gaitRate = 1.84 + 0.17 * young - 0.19 * old;
      const breathRate = 0.57 + 0.065 * young - 0.26 * rest;
      const gaitPhase = fract(live ? prev.gaitPhase + elapsed * gaitRate : t * gaitRate);
      const breathPhase = fract(live ? prev.breathPhase + elapsed * breathRate : t * breathRate);
      const gait = TAU * gaitPhase;
      const breath = Math.sin(TAU * breathPhase) * (1 - 0.64 * walk);
      const breeze = wind * (0.58 * Math.sin(t * 2.1) + 0.42 * Math.sin(t * 3.4 + 1.15));
      const chew = eat * (0.5 + 0.5 * Math.sin(t * 24 - 0.5)) ** 2.3;
      const sniff = (0.16 + 0.84 * curiosity) * (1 - rest) * (1 - eat)
        * (0.5 + 0.5 * Math.sin(t * 11.9 + 0.3)) ** 5;
      const blinkClock = 5.4 * fract((t + 0.34) / 5.4);
      const closed = unit(Math.max(rest, chew * 0.2,
        pulse(1.91, 1.99, 2.12, blinkClock), pulse(4.84, 4.92, 5.08, blinkClock)));
      const listening = (1 - 0.82 * rest)
        * (pulse(0, 0.16, 0.68, sinceArrival) - 0.18 * pulse(0.44, 0.59, 0.86, sinceArrival));
      const ringTime = unit((sinceArrival - 0.235) / 1.08);
      const ring = 0.22 * arrivalSide * (1 - 0.74 * rest) * Math.sin(2 * TAU * ringTime)
        * Math.exp(-1.75 * ringTime) * ease(0, 0.105, ringTime) * (1 - ease(0.8, 1, ringTime));

      const scan = 0.17 + 0.56 * Math.sin(t * 0.91 + 0.28) + 0.09 * Math.sin(t * 1.82 - 0.38);
      const guestYaw = clamp(Math.atan2(dx, 36) * 1.19, -1.08, 1.13);
      const guestPitch = clamp(dy / 100, -0.125, 0.18);
      let yawGoal = mix(scan, guestYaw, attention);
      let pitchGoal = 0.029 + 0.035 * Math.sin(t * 1.31) + guestPitch * attention;
      let tiltGoal = -0.033 * Math.sin(t * 0.91 + 0.62) * (1 - attention)
        + attention * (0.056 + 0.07 * guestYaw);
      if (sleeping) {
        yawGoal = 0.31;
        pitchGoal = 0.13;
        tiltGoal = 0.095;
      } else if (travelling) {
        yawGoal = jumping ? 1.19 + 0.18 * push + 0.035 * tuck : 1.08 + 0.105 * Math.sin(gait - 0.55);
        pitchGoal = jumping ? 0.088 + 0.085 * land : 0.115 + 0.022 * Math.sin(2 * gait - 0.7);
        tiltGoal = 0;
      } else if (feeding) {
        yawGoal = 0.61 + 0.12 * (1 - offer);
        pitchGoal = 0.22 + 0.042 * chew;
        tiltGoal = 0.018;
      }

      const yaw = follow(live ? prev.yaw : yawGoal, yawGoal, travelling ? 13.5 : 7.8);
      const pitch = follow(live ? prev.pitch : pitchGoal, pitchGoal, 10.5);
      const tilt = follow(live ? prev.tilt : tiltGoal, tiltGoal, 7.1);
      const earYaw = follow(live ? prev.earYaw : yaw, yaw, 5.4);
      const earPitch = follow(live ? prev.earPitch : pitch, pitch, 5.9);
      if (state) state[stateKey] = {
        t, v, near, arrivedAt, arrivalSide, gaitPhase, breathPhase, yaw, pitch, tilt, earYaw, earPitch
      };

      const sine = Math.sin(yaw);
      const cosine = Math.cos(yaw);
      const sinPitch = Math.sin(pitch);
      const cosPitch = Math.cos(pitch);
      const turn = Math.abs(sine);
      const scale = 1 - 0.114 * young;
      const bob = breath * (0.92 + 0.67 * rest) - 2.22 * walk * Math.cos(2 * gait)
        + 5.2 * crouch + 5.8 * land - 2.2 * tuck;
      const headX = 149 + 2.9 * rest + 2.5 * push - 2.05 * young + 1.65 * sine;
      const headY = 121 + 0.62 * bob + 0.72 * breath + 27.4 * rest + 2.1 * old
        - 1.4 * tuck + 2.5 * eat + 1.35 * chew;
      const wide = 1 + 0.021 * young + 0.05 * rest + 0.026 * (crouch + land);
      const tall = 1 + 0.043 * young - 0.145 * rest - 0.035 * (crouch + land) + 0.02 * push;
      const cosTilt = Math.cos(tilt);
      const sinTilt = Math.sin(tilt);

      // 五官投影在同一张脸上。转过轮廓的远眼随表面法线收窄、隐没。
      function project(x, y, z) {
        const depth = z * cosine - x * sine;
        return { x: x * cosine + z * sine, y: y * cosPitch + depth * sinPitch, depth };
      }

      function world(x, y) {
        return {
          x: headX + x * wide * cosTilt - y * tall * sinTilt,
          y: headY + x * wide * sinTilt + y * tall * cosTilt
        };
      }

      const eyeHeight = -3 + 2.05 * young + 0.55 * old + 1.3 * travelGaze();
      function travelGaze() {
        return unit(walk + v.jump * (1 - rest));
      }

      const eyes = [-1, 1].map(side => {
        const p = project(side * (27.3 + 0.45 * young), eyeHeight, 53);
        const plane = cosPitch * (0.887 * cosine - side * 0.463 * sine);
        const width = 0.15 + 0.85 * unit((plane + 0.035) / 0.935) ** 0.75;
        const size = 1.017 + 0.066 * young - 0.105 * (1 - width);
        return { ...p, width, size, visibility: ease(-0.045, 0.245, plane) };
      });
      const nose = project(4.2, 16.2 + 1.65 * young - 0.92 * sniff, 67);
      const mouth = world(nose.x, nose.y + 8);
      const eyeBottom = Math.max(...eyes.map(e => e.visibility > 0.035
        ? world(e.x, e.y).y + 13.2 * e.size * tall : -256));
      const fruitX = clamp(mouth.x + 5.8 + 16 * (1 - offer), 145, 215);
      const fruitY = Math.min(198, Math.max(mouth.y + 13.7 + 11 * (1 - offer) - 1.75 * chew, eyeBottom + 25));

      const cool = unit(0.56 * dark + 0.37 * wet + 0.42 * frost + 0.18 * cloud);
      const cream = tint(0xfffdf5, 0xf4f8ff, cool);
      const ivory = tint(0xf8f1eb, 0xe5ecfa, cool);
      const down = tint(0xe5d9e4, 0xc7d2e8, cool);
      const shade = tint(0xb2a1bb, 0x93a1bc, cool);
      const edge = tint(0xa092a9, 0x7787a3, cool);
      const deepEdge = tint(0x85758d, 0x65738f, cool);
      const petal = tint(0xffd9d1, 0xf4c8da, cool);
      const pink = tint(0xeda5ad, 0xcc94b0, unit(cool + 0.11 * old));
      const pinkDeep = tint(0xaf647f, 0x875a85, cool);
      const clothAge = old * (0.76 + 0.24 * unit(num(r.wear, 0.25)));

      function at(x, y, radians, fn, sx = 1, sy = sx) {
        c.save();
        c.translate(x, y);
        c.rotate(radians);
        c.scale(sx, sy);
        fn();
        c.restore();
      }

      function clip(path, fn) {
        c.save();
        c.clip(path);
        fn();
        c.restore();
      }

      function alpha(value, fn) {
        if (value <= 0) return;
        c.save();
        c.globalAlpha *= unit(value);
        fn();
        c.restore();
      }

      function stops(g, colors) {
        colors.forEach((color, i) => g.addColorStop(
          Array.isArray(color) ? color[0] : i / (colors.length - 1),
          Array.isArray(color) ? color[1] : color
        ));
        return g;
      }

      function linear(x, y, ex, ey, ...colors) {
        return stops(c.createLinearGradient(x, y, ex, ey), colors);
      }

      function glow(x, y, radius, ...colors) {
        c.fillStyle = stops(c.createRadialGradient(x, y, 0, x, y, radius), colors);
        c.fillRect(x - radius, y - radius, 2 * radius, 2 * radius);
      }

      function paint(shape, fill, stroke, width = 1) {
        const path = typeof shape === "string" ? P(shape) : shape;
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

      function line(shape, stroke, width = 1) {
        paint(shape, null, stroke, width);
      }

      function oval(x, y, rx, ry, fill, angle = 0) {
        const path = new Path2D();
        path.ellipse(x, y, rx, ry, angle, 0, TAU);
        paint(path, fill);
      }

      function fibers(mask, x, y, w, h, count, seed, flow, arc, weight) {
        clip(mask, () => {
          const bright = new Path2D();
          const dim = new Path2D();
          for (let i = 0; i < count; i++) {
            const u = grain(seed, 4 * i);
            const d = grain(seed, 4 * i + 1);
            const len = 1.15 + 4.1 * grain(seed, 4 * i + 2);
            const angle = flow + arc * (u - 0.5) + 0.45 * (d - 0.5)
              + 0.54 * (grain(seed, 4 * i + 3) - 0.5);
            const px = x + u * w;
            const py = y + d * h;
            const sx = Math.cos(angle) * len;
            const sy = Math.sin(angle) * len;
            const p = i % 3 ? bright : dim;
            p.moveTo(px, py);
            p.quadraticCurveTo(px + 0.49 * sx - 0.16 * sy, py + 0.49 * sy + 0.16 * sx, px + sx, py + sy);
          }
          alpha(weight, () => {
            line(dim, "#78678970", 0.62);
            line(bright, "#fffdf4cf", 0.75);
          });
        });
      }

      function bead(x, y, size) {
        at(x, y, -0.23, () => {
          paint(`M 0 -3.8 C -0.9 -1.7 -2.4 0 -2.3 1.3 C -2.2 4.1 2.4 4.3 2.5 1.4 C 2.6 0 1 -1.5 0 -3.8 Z`,
            linear(-1, -3, 1, 4, "#f6ffffc9", "#83a8c350", "#e5faffdc"), "#6b839884", 0.45);
          line(`M -1.5 0.4 Q -2 2 -0.6 2.6`, "#ffffffdc", 0.54);
        }, size);
      }

      function snowDust(seed, x, y, span, bow) {
        alpha(frost * 0.86, () => {
          for (let i = 0; i < 11; i++) {
            const u = (i + 0.52 * grain(seed, i)) / 11;
            const px = x + span * u;
            const py = y + bow * (2 * u - 1) ** 2 + 1.8 * grain(seed + 1, i);
            const size = 0.54 + 1.52 * grain(seed + 2, i);
            oval(px, py + 0.72, size * 1.2, size * 0.67, "#829ab07a", -0.2);
            oval(px, py, size * 1.17, size * 0.65, i % 4 ? "#f8fcff" : "#cfebfa", -0.2);
          }
        });
      }

      function drawTail() {
        const angle = 0.05 * Math.sin(t * 2.5 - 0.6) + 0.13 * walk * Math.sin(gait - 1.4)
          - 0.22 * push + 0.13 * land + 0.14 * rest + 0.069 * breeze;
        at(77 + 8 * young - 6 * rest, 179 + 0.61 * bob + 2 * rest + 4 * young, angle, () => {
          paint(art.tail, linear(-35, -29, 6, 19, cream, ivory, down, shade), edge, 1.22);
          clip(art.tail, () => {
            glow(-33, -15, 26, "#fffcf4b3", "#fffaf038", "#fffaf000");
            glow(4, 6, 25, "#675d887d", "#8a779a45", "#8a779a00");
            glow(-33, 14, 18, "#bbd1e79a", "#b6cbe544", "#b6cbe500");
            snowDust(14, -40, -27, 34, 10);
          });
          line(`M -38 -11 Q -34 -17 -28 -14 M -29 -22 Q -24 -27 -17 -24
            M -39 4 Q -35 9 -29 6 M -20 -16 Q -14 -19 -9 -14`, "#fffdf2d5", 1.14);
          line(`M -31 1 Q -25 -4 -20 0 M -25 10 Q -20 15 -14 11 M -16 -9 Q -10 -10 -6 -6`,
            "#a18daa8f", 0.8);
          fibers(art.tail, -43, -28, 48, 42, 69, 17, 0.58, 1.6, 0.47);
        }, 1 - 0.094 * young + 0.05 * rest, 1 - 0.087 * young);
      }

      function step(offset, stride, height) {
        const angle = gait + offset;
        const swing = Math.max(0, Math.cos(angle));
        return { x: Math.sin(angle) * stride * walk * (1 - 0.15 * young), y: swing * swing * height * walk };
      }

      function paw(x, y, angle, hind, far, sx, sy) {
        at(x, y, angle, () => {
          paint(hind ? art.hind : art.paw,
            linear(-8, -14, 8, 3, far ? shade : down, far ? down : cream, ivory, far ? shade : down),
            far ? deepEdge : edge, far ? 0.99 : 1.08);
          line(hind
            ? `M 6 -3.5 Q 8 -2.4 8.1 0.6 M 12 -4 Q 14 -2.8 14.2 -0.1`
            : `M -2 -3.5 Q 0.6 -2.3 0.8 0.7 M 4.6 -4.1 Q 7.1 -2.8 7.4 0.4`, "#947e99a6", 0.79);
          line(hind ? `M -6 -7 Q 0 -11 7 -8.5` : `M -6.2 -6.5 Q -5.6 -10.2 -0.9 -10.8`, "#fffdf4cb", 0.98);
        }, sx, sy);
      }

      function arm(x, y, px, py, far) {
        const vx = px - x;
        const vy = py - 7.3 - y;
        const length = Math.hypot(vx, vy);
        const bend = 0.53 * length;
        at(x, y, Math.atan2(-vx, vy), () => {
          paint(`M -9 -6 C -13 -2 -13 ${bend - 4} -10 ${bend}
            Q -9 ${bend + 3} -8 ${bend + 5}
            C -7 ${length - 5} -7 ${length + 3} -1 ${length + 3}
            C 6 ${length + 3} 8 ${length + 1} 8 ${length - 4}
            C 8 ${bend + 3} 11 ${bend + 2} 10 ${bend}
            C 13 ${bend - 8} 9 -7 4 -8 Q -5 -9 -9 -6 Z`,
            linear(-12, 2, 10, 0.65 * length, far ? shade : down, far ? down : cream, ivory, shade));
          line(`M -10 ${bend - 3} Q -9 ${bend + 2} -7 ${length - 2}
            M 10 ${bend - 2} Q 9 ${bend + 4} 8 ${length - 4}`, "#9e8ba59f", 0.88);
        }, (far ? 0.85 : 1) * (1 - 0.065 * young), 1);
      }

      function body() {
        const back = 156 + 6.5 * young + 7 * rest;
        const rump = 65 + 10 * young - 5 * rest;
        const belly = 216 - Math.max(0, bob) * 0.51;
        const path = P(`M 145 ${148 + 5 * young + 12 * rest}
          C 168 ${145 + 9 * young + 11 * rest} 185 ${158 + 5 * rest} 187 180
          C 193 196 181 ${belly - 5} 166 ${belly - 1}
          C 149 ${belly + 4} 119 ${belly + 2} 107 ${belly}
          Q 96 ${belly + 1} ${91 + 5 * young} ${belly - 2} Q ${80 + 8 * young} ${belly - 1} ${77 + 9 * young} ${belly - 7}
          C ${rump - 5} 201 ${rump - 7} 177 ${rump} ${back + 7}
          C ${rump + 8} ${back - 3} ${rump + 20} ${back - 8} 100 ${back - 6}
          Q 108 ${back - 8} 114 ${back - 7} C 127 ${back - 12} 139 ${back - 9} 145 ${148 + 5 * young + 12 * rest} Z`);
        at(0, bob, 0, () => {
          paint(path, linear(87, 149, 170, 220, cream, ivory, down, shade), edge, 1.33);
          clip(path, () => {
            glow(152, 166 + 12 * rest, 51, "#705b8285", "#927e9e5a", "#927e9e00");
            glow(81 + 9 * young, 171, 35, "#fff8e9b7", "#fff8e943", "#fff8e900");
            glow(91, 209, 32, "#b8d5eea0", "#bfcee44f", "#bfcee400");
            glow(154, 218, 28, "#77658775", "#8d7c9b51", "#8d7c9b00");
            alpha(dark * 0.86, () => glow(148, 196 + 12 * rest, 29, "#ffe4aebd", "#ffc38355", "#ffc38300"));
            snowDust(29, rump + 4, back - 8, 35, 9);
          });
          fibers(path, 59, 153, 122, 65, 99, 31, 0.88, 1.85, 0.37 + 0.13 * wet);
        });
      }

      function thigh(stride) {
        at(99 + 6 * young - 4 * rest + 0.26 * stride.x,
          190 + 0.49 * bob + 2 * young + 1.4 * rest - 0.51 * stride.y - 10 * tuck,
          -0.044 * stride.x - 0.16 * push + 0.087 * rest, () => {
            paint(art.thigh, linear(-22, -22, 24, 28, cream, ivory, down, shade));
            clip(art.thigh, () => {
              glow(-13, -11, 29, "#fffff5ae", "#fff9ee4c", "#fff9ee00");
              glow(19, 19, 19, "#82708f7b", "#9682a341", "#9682a300");
              glow(-18, 22, 21, "#bbd8ec8e", "#bad6eb36", "#bad6eb00");
            });
            line(`M -23 -10 Q -16 -23 -2 -23 M -25 -4 l -0.4 4`, "#fffdf3cd", 1.24);
            line(`M 17 -19 C 29 -12 29 2 21 8 Q 16 14 20 17`, "#a087a8a0", 1.08);
            line(`M -18 16 Q -14 20 -9 19 M 1 -11 Q 6 -12 9 -9`, "#fffdf1aa", 0.92);
            fibers(art.thigh, -27, -25, 51, 52, 87, 45, 1.08, 2.24, 0.47);
          }, 1 - 0.16 * young + 0.065 * rest + 0.036 * (unit(num(r.growth, 0.75)) - 0.75),
          0.94 + 0.036 * breath - 0.11 * young - 0.06 * rest);
      }

      function bell(angle) {
        at(9.5, 12, angle, () => {
          line(`M -3 4 C -6 1 -3 -3 0 -3 C 4 -3 6 1 3 4`, "#315562", 2.05);
          line(`M -3.7 0.8 Q -3.6 -2.2 0 -2.2`, "#c4dfcfaa", 0.76);
          paint(art.bell, linear(-12, 8, 11, 28, "#e3eecc", "#b8c6aa", "#c19b83", "#826675"), "#55727a", 1.16);
          clip(art.bell, () => {
            glow(-3, 16, 18, "#f9f1c9ce", "#e0d9ac77", "#e0d9ac00");
            alpha(dark * (0.91 + 0.07 * Math.sin(t * 3.35)) + 0.1 * curiosity, () => {
              glow(0, 21, 17, "#ffeab9f0", "#ffbc7fbc", "#e29a6e00");
            });
            at(0, 12, -0.62 * angle + 0.11 * ring, () => {
              line(`M 0 -3 Q -1 4 0 11`, "#755c55b3", 0.9);
              paint(`M -2.8 13 C -4.2 10.2 -0.5 8.3 2.4 9.4 C 5 12 2.8 16 0 16 Q -2.2 15.9 -2.8 13 Z`,
                linear(-2, 9, 3, 16, "#ebbb80", "#a87059", "#745467"));
              line(`M -1.7 12.5 Q -0.9 10.5 1.1 10.3`, "#ffe5aecc", 0.71);
              const sprout = ease(0.2, 0.92, curiosity);
              alpha(sprout, () => at(0, 11, 0.12 * Math.sin(t * 3.8), () => {
                line(`M 0 1 Q -3 -3 0 -9`, "#57775b", 0.82);
                paint(`M -1 -4 Q -6 -4 -7 -8 Q -2 -10 -1 -4 Z M -1 -6 Q 1 -12 6 -11 Q 6 -7 -1 -6 Z`,
                  linear(-4, -11, 3, -4, "#dce6a2", "#91b579", "#52906d"));
              }, 0.51 + 0.49 * sprout));
            });
          });
          paint(art.rim, linear(0, 24, 0, 33, "#867666", "#705971", "#ad8993"), "#654f69", 0.73);
          line(`M -12 27.1 C -7 24.9 6 24.8 11.9 27 M -8 30.4 Q 0 32.2 8.8 30`, "#ffe1b4bb", 0.9);
          oval(-0.6 - Math.sin(angle) * 2.7, 28.7, 2.65, 1.55, "#d4a379");
          line(`M -7 11 C -9 16 -8.3 20 -11.2 24 M 8.7 16 Q 9.7 22 11.3 24`, "#f2fff1c5", 1.03);
          paint(art.cap, linear(-7, 2, 7, 10, "#a5cabe", "#578c82", "#315e68"), "#355c66", 0.94);
          line(`M -6 6.8 Q -3 4.1 -0.6 4.8 M 2 5 Q 4.6 4.7 6.4 6.1`, "#d2e9d4a8", 0.73);
          alpha(wet * 0.81, () => bead(7.8, 14.4, 0.61));
        }, 1 - 0.13 * rest - 0.08 * young);
      }

      function scarf() {
        at(137 + 4 * rest + 1.4 * young, 167 + 0.56 * bob + 12.5 * rest + 2.4 * old,
          0.021 + 0.11 * rest + 0.032 * Math.sin(gait - 0.81) * walk, () => {
            at(-23, 3, 0.11 + 0.19 * push - 0.22 * breeze + 0.11 * walk * Math.sin(gait - 1.36)
              + 0.15 * rest - 0.08 * wet, () => {
                paint(art.ribbon, linear(-28, -5, -24, 18,
                  tint(0xa1cfc1, 0xb8c3a7, clothAge), tint(0x5e9f96, 0x829e90, clothAge),
                  "#347980", "#285f6e"), "#376873", 1.07);
                paint(`M -4 4 C -17 4 -28 13 -45 19 C -36 20 -30 16 -24 13 C -15 8 -7 10 1 8 Z`,
                  linear(-34, 18, -7, 5, "#285b68", "#407f81", "#84b2a2"));
                line(`M -43 8.3 Q -33 9.3 -21 2 M -42 17.5 Q -35 17 -27 12`, "#badcc8b6", 0.83);
                alpha(clothAge, () => {
                  clip(art.ribbon, () => {
                    glow(-30, 8, 14, "#ddd4a97e", "#b6c69b4f", "#b6c69b00");
                    paint(`M -33.5 9.4 L -26 5.8 L -23.6 7.1 L -24.1 11.4 L -31.6 14.3 Z`,
                      linear(-33, 7, -25, 14, "#a1b3a0", "#769d91", "#567e80"), "#466a70a6", 0.58);
                    line(`M -32.1 10 l 1.5 -0.7 m 1.3 -0.7 l 1.7 -0.85
                      M -31 13 l 1.5 -0.65 m 1.35 -0.5 l 1.65 -0.7`, "#ece1c4e3", 0.73);
                  });
                  line(`M -45.5 7.6 l -2.1 -1.4 M -44.7 18.8 l -2.2 1.05
                    M -42.6 19.3 l -1.6 1.35 M -40.1 18.8 l -1.2 1.7`, "#b6ccb7d6", 0.64);
                });
              }, 1 - 0.13 * young - 0.064 * rest, 1);

            paint(art.collar, linear(-7, -6, 12, 22, "#245868", "#438887",
              tint(0x87baaa, 0xa4b79d, clothAge), tint(0x4a9090, 0x628783, clothAge), "#2a6574"), "#336876", 1.18);
            clip(art.collar, () => {
              paint(`M -33 0 C -16 6 0 16 22 12 Q 33 10 41 5 L 42 16 L -32 25 Z`,
                linear(0, 9, 0, 22, "#2b616721", "#24586391"));
              line(`M -23 5 Q -8 12 7 13.4 Q 25 14.8 37 6.8`, "#d1e7d0bc", 1.14);
              line(`M -17 9.5 l 2 0.84 m 2.9 1.1 l 2.1 0.75 m 2.9 0.9 l 2 0.57 m 3 0.65 l 2.1 0.35
                m 3 0.4 l 2.1 0.2 m 3 0.1 l 2.1 -0.05 m 3 -0.15 l 2 -0.27 m 3 -0.4 l 2.1 -0.47
                m 2.8 -0.8 l 2 -0.67 m 2.6 -1.05 l 1.8 -0.88`, "#e0ecd6d4", 0.67);
              alpha(dark * 0.71, () => glow(10, 23, 21, "#ffce9a9d", "#ffda9748", "#ffda9700"));
            });
            at(-24, 4, -0.19, () => {
              paint(art.knot, linear(-6, -6, 6, 9, "#c0d9c6", "#77b0a3", "#3f8287", "#2b5e69"), "#39686f", 0.9);
              line(`M -7 -0.6 Q -3 -3.2 3 -2.2 M -5.4 3.9 Q -2 1.9 2 3.4`, "#ebefdbb0", 0.8);
            });
            bell(-0.075 + 0.13 * breeze + 0.21 * walk * Math.sin(gait - 1.17)
              - 0.17 * push + 0.185 * land + 0.06 * sine + ring);
          }, 1 - 0.055 * young, 1 - 0.045 * young);
      }

      function ear(bent) {
        const side = bent ? -1 : 1;
        const rootU = side * (bent ? 28.5 + young : 23.1 + young);
        const rootV = bent ? -30.6 : -32.2;
        const rootZ = bent ? 1.6 : 5.1;
        const root = project(rootU, rootV, rootZ);
        const tipLag = (rootU * Math.cos(earYaw) + rootZ * Math.sin(earYaw) - root.x) * 0.0135;
        const angle = (bent ? -0.041 : 0.031) + (bent ? -1.07 : -1.36) * rest
          - (bent ? 0.256 : 0.32) * old + (bent ? 0.064 : 0.02) * young
          + 0.105 * breeze * (1 - rest) + 0.105 * walk * Math.sin(gait - (bent ? 1.1 : 1.75))
          + 0.098 * Math.sin(earYaw) + tipLag + 0.15 * (earPitch - pitch)
          - 0.11 * wet - 0.073 * frost - 0.24 * push + 0.105 * land + 0.038 * sniff
          + (bent ? 0.165 * arrivalSide * listening : 0);
        const width = 1 + 0.018 * young - 0.13 * ease(0.12, 0.94, side * sine);
        let length = 1 + 0.112 * young - 0.041 * old - 0.031 * rest - 0.02 * frost;
        const rootY = world(root.x, root.y).y;
        const upperLimit = 224 + (9.2 - 224) / scale;
        const earXDown = wide * sinTilt * Math.cos(angle) + tall * cosTilt * Math.sin(angle);
        const earYDown = tall * cosTilt * Math.cos(angle) - wide * sinTilt * Math.sin(angle);
        for (const [px, py] of bent ? bentCrown : uprightCrown) {
          const rise = -py * earYDown;
          if (rise > 0) length = Math.min(length, Math.max(0.78, (rootY + px * width * earXDown - upperLimit) / rise));
        }

        at(root.x, root.y, angle, () => {
          const shell = bent ? art.bent : art.upright;
          const inset = bent ? art.bentPink : art.uprightPink;
          paint(shell, linear(bent ? -43 : -12, -68, bent ? 7 : 22, -9,
            cream, ivory, down, shade), edge, 1.23);
          paint(inset, linear(bent ? -32 : 4, -66, bent ? -8 : 10, -7, petal, pink, pink, pinkDeep),
            "#b7799290", 0.78);
          clip(inset, () => {
            glow(bent ? -28 : 8, -55, 22, "#ffecd6be", "#ffcfbe5a", "#ffcfbe00");
            glow(bent ? -20 : -4, -16, 26, "#985b7e78", "#b1748f49", "#b1748f00");
            line(bent
              ? `M -30 -62 C -28 -54 -24 -46 -20 -39 Q -15 -31 -12 -21
                M -30 -52 Q -27 -51 -24 -46 M -23 -38 Q -19 -37 -16 -31`
              : `M 8 -63 C 3 -54 5 -45 1 -34 Q -3 -23 -5 -13
                M 12 -55 Q 7 -54 5 -50 M 10 -43 Q 6 -41 4 -36`, "#ffe7d5b4", 1.12);
          });
          if (bent) {
            paint(art.fold, linear(-41, -74, -24, -54, cream, "#fff6ed", ivory, "#d0bacb"), "#a88aa4", 0.97);
            line(`M -39 -67 C -40 -73 -36 -76 -30 -76 Q -25 -75 -22 -72
              M -34 -49 Q -25 -37 -23 -27`, "#fffdf5df", 1.24);
            line(`M -37 -59 Q -34 -60 -32 -57 Q -29 -54 -26 -56`, "#9c758b8f", 0.74);
          } else {
            line(`M -7 -45 C -6 -57 -1 -67 7 -71 M -10 -30 l -1.8 8`, "#fffdf3d6", 1.22);
            line(`M 19 -56 Q 21 -45 16 -35`, "#ffedf397", 0.81);
          }
          fibers(shell, bent ? -41 : -13, -73, bent ? 46 : 34, 79, 51, bent ? 61 : 62,
            bent ? 1.11 : 1.78, 0.39, 0.3 + 0.16 * wet);
          clip(shell, () => {
            alpha(wet * 0.96, () => {
              const runoff = fract(t * 0.43 + (bent ? 0.12 : 0.51));
              bead(bent ? -34 : 10, bent ? -69 : -66, 0.77);
              bead(bent ? -27 : 15, bent ? -63 : -59, 0.53);
              alpha(pulse(0, 0.39, 1, runoff), () => {
                bead(bent ? mix(-29, -16, runoff) : mix(12, 6, runoff), mix(-54, -31, runoff), 0.57);
              });
            });
            snowDust(bent ? 41 : 42, bent ? -39 : -2, bent ? -75 : -72, 23, 7.5);
          });
        }, width, length);
      }

      function eye(e) {
        const open = 1 - closed;
        alpha(e.visibility, () => at(e.x + sine * 0.55 * e.width, e.y, 0, () => {
          alpha(ease(0.08, 0.36, open), () => at(0, 0, 0, () => {
            paint(art.eye, linear(-4, -13, 3, 13, [0, "#3d282b"], [0.53, "#302027"],
              [1, tint(0x5d3737, 0x70433a, dark)]));
            oval(-3.2 + 0.68 * sine, -4.6 + 1.1 * sinPitch, 2.76, 2.83,
              tint(0xfffdf6, 0xfff4de, dark * 0.63), 0.13);
          }, 1 + 0.042 * closed, 0.15 + 0.85 * open));
          alpha(1 - ease(0.11, 0.4, open), () => {
            line(`M -9 0.1 C -6 3.8 -2.3 5 1.1 4.8 Q 6 4.4 9 0.6`, "#765361", 1.95);
          });
        }, e.size * e.width, e.size));
      }

      function muzzle() {
        at(nose.x, nose.y, 0, () => {
          const jaw = 2.3 * chew;
          const left = 6.35 - 2.3 * Math.max(0, -sine);
          const right = 6.15 - 2.3 * Math.max(0, sine);
          const smile = 0.52 * curiosity - 0.4 * rest;
          const opening = P(`M ${-left * 0.68} 6.6 Q -2 8.4 0 6.7 Q 2.4 8.4 ${right * 0.68} 6.5
            C 4.1 ${9.6 + jaw} 2.6 ${12.1 + jaw} 0 ${12.3 + jaw}
            C -2.5 ${12.3 + jaw} -4.1 ${9.7 + jaw} ${-left * 0.68} 6.6 Z`);
          alpha(ease(0.1, 0.61, chew), () => {
            paint(opening, linear(0, 6.5, 0, 14.7, "#674451", "#9e6470", "#d0929b"));
            clip(opening, () => {
              paint(`M -2.75 6.8 L 2.7 6.8 L 2.55 9.5 Q 1.25 10.6 0.15 9.95 Q -1.15 10.7 -2.57 9.65 Z`,
                linear(0, 7, 0, 11, "#fffdfa", "#ead7ce"));
              line(`M 0.11 8.35 L 0.11 10`, "#bb9ca2a6", 0.49);
            });
          });
          line(`M 0 2.6 Q 0.2 5.1 0 6.7 C -1.7 9.2 ${-left + 1.2} ${9.6 + 0.44 * jaw} ${-left} ${7.1 - smile}
            M 0 6.7 C 1.7 9.2 ${right - 1.2} ${9.5 + 0.44 * jaw} ${right} ${7.1 - smile}`, "#8b6073", 1.36);
          paint(`M -4.65 -0.8 C -4.25 -2.6 -1.8 -2.8 0 -2.6
            C 2.1 -2.9 4.5 -2.5 4.7 -0.9 C 4.45 0.5 1.48 3.18 0 3.3
            C -1.56 3.24 -4.6 0.64 -4.65 -0.8 Z`,
            linear(-1.2, -2.8, 1.7, 3.4, "#e6a2a8", "#ca8596", "#a96581"), "#a36e83", 0.65);
          line(`M -2.65 -1.17 Q -1.55 -1.95 -0.2 -1.56`, "#ffe0d3ea", 0.73);
        }, 1 - 0.27 * turn, 1 - 0.08 * turn);
      }

      function cheek(side) {
        const p = project(side * (46 + young), 20 + 1.25 * young, 39.5);
        const normal = cosPitch * (0.64 * cosine - side * 0.69 * sine);
        const weight = ease(-0.16, 0.45, normal);
        alpha(weight, () => at(p.x, p.y, side * 0.07, () => {
          glow(0, 0, 17.5, "#e899a58c", "#edacb454", "#edacb400");
          oval(side * 1.7, 0.9, 0.74, 0.58, "#c4849c6e");
          oval(-side * 1.35, 3, 0.6, 0.47, "#c4849c67");
          line(`M ${4 * side} 1.8 q ${4.5 * side} -0.74 ${7 * side} 0.1
            M ${4.7 * side} 4 q ${2.8 * side} 0.5 ${4.9 * side} 1.8`, "#c296a77a", 0.61);
        }, 0.8 + 0.46 * unit(normal), 0.77));
      }

      function head() {
        const crown = 6.3 * sine;
        const jaw = 8.9 * sine;
        const templeL = 69 - 9.4 * turn + 3.5 * sine;
        const templeR = 69 - 9.4 * turn - 3.5 * sine;
        const cheekL = 73 - 4.6 * turn - 5.7 * sine + 2.6 * young;
        const cheekR = 74 - 4.6 * turn + 5.7 * sine + 2.6 * young;
        const lipY = nose.y - 1.2;
        const chinY = 52 + 3.1 * young + 4 * pitch;
        const path = P(`M ${crown - 13} -46.7
          Q ${crown - 6} -51 ${crown + 3} -50 Q ${crown + 1.6} -48 ${crown + 2} -47.4
          C ${crown + 20} -51 ${templeR - 25} -47 ${templeR - 16} -40
          C ${templeR - 2} -31 ${templeR + 1} -20 ${templeR + 1.7} -8
          C ${templeR + 3} -1 ${cheekR - 0.1} ${lipY - 10} ${cheekR} ${lipY + 0.4}
          C ${cheekR + 1.3} ${lipY + 13} ${cheekR - 7} 41 ${cheekR - 21} 46
          Q ${jaw + 24} ${chinY + 2.3} ${jaw + 9} ${chinY}
          Q ${jaw - 2} ${chinY + 2.2} ${jaw - 15} ${chinY - 0.5}
          Q ${-cheekL + 22} ${chinY + 1} ${-cheekL + 12} 44
          Q ${-cheekL + 4} 41 ${-cheekL + 3} 34
          Q ${-cheekL - 2} 32 ${-cheekL + 0.3} 28
          C ${-cheekL - 4} 22 ${-cheekL - 1} 10 ${-templeL + 0.8} 2
          C ${-templeL - 3} -13 ${-templeL + 4} -31 ${-templeL + 19} -40
          Q ${-templeL + 33} -49 ${crown - 13} -46.7 Z`);

        at(headX, headY, tilt, () => {
          ear(sine < 0);
          ear(sine >= 0);
          paint(path, linear(-34, -43, 31, 54,
            [0, cream], [0.38, tint(0xfffaf1, 0xf3f5fb, cool)], [0.66, ivory], [0.87, down], [1, shade]), edge, 1.35);
          clip(path, () => {
            glow(-25 + 8 * sine, -20, 52, "#fffdf5cf", "#fffdf357", "#fffdf300");
            glow(-cheekL + 4, 19, 30, "#b2a2c25b", "#b6a6c337", "#b6a6c300");
            glow(cheekR - 7, 37, 27, "#b1a6c04d", "#c0afc530", "#c0afc500");
            glow(-29 + jaw, 49, 27, "#bad4eb95", "#c3d3e642", "#c3d3e600");
            glow(nose.x - 4 * sine, nose.y + 9, 25, "#fff9eae0", "#fff5e952", "#fff5e900");
            alpha((1 - 0.47 * cloud) * (1 - 0.56 * dark), () => {
              glow(22 + crown, -31, 32, "#fff4d576", "#fff4d529", "#fff4d500");
            });
            alpha(dark * 0.58, () => glow(-4, 54, 28, "#ffd79aa5", "#ffca9858", "#ffca9800"));
            snowDust(89, crown - 50, -45, 94, 15);
            cheek(-1);
            cheek(1);
          });

          line(`M ${-templeL + 5} -10 C ${-templeL + 8} -29 ${-templeL + 21} -40 ${crown - 21} -43
            M ${crown - 9} -44.5 Q ${crown + 1} -47 ${crown + 11} -45
            M ${crown + 18} -45 Q ${templeR - 24} -44 ${templeR - 18} -40`, "#fffef4dc", 1.34);
          line(`M ${-cheekL + 6} 30 Q ${-cheekL + 8} 38 ${-cheekL + 15} 41
            M ${-cheekL + 16} 43 Q ${-cheekL + 22} 47 ${-cheekL + 29} 46`, "#fffdf5b0", 1.24);
          line(`M ${crown - 36} -28 q 5 -7 11 -7 M ${crown - 24} -34 q 5 -4 10 -4
            M ${crown - 7} -40 q 5 -3 10 -2`, "#bfafc286", 0.77);
          fibers(path, -cheekL, -25, 35, 70, 74, 90, 0.85, 1.8, 0.45 + 0.14 * wet);
          fibers(path, crown - 46, -47, 91, 23, 49, 91, 0.05, 1.42, 0.34);
          fibers(path, jaw - 55, 36, 111, 20, 51, 92, 0.45, 2.04, 0.34);
          alpha(old * 0.85, () => {
            line(`M ${crown - 44} -22 q 5 -10 13 -11 m -9 13 q 5 -6 10 -7
              M ${-cheekL + 17} 37 q 6 6 14 5 m -11 -1 q 6 5 13 4`, "#fcf6edd9", 1.35);
          });

          clip(path, () => {
            eye(eyes[0]);
            eye(eyes[1]);
            muzzle();
            alpha(wet * 0.94, () => {
              bead(crown - 9, -37, 0.63);
              bead(crown + 1.8, -41, 0.46);
            });
          });
        }, wide, tall);
      }

      function fruit() {
        alpha(ease(0.035, 0.56, eat), () => {
          const purple = /berry|grape|莓|葡萄/i.test(typeof r.food === "string" ? r.food : "");
          const notch = (r.feeding ? ease(0.3, 0.9, num(r.offer, 0.7)) : 0.7) * (0.84 + 0.16 * chew);
          const biteEdge = `Q ${12 - 6 * notch} ${-12 + 8 * notch} ${12 - 5 * notch} ${-7 + 5.6 * notch}
            Q ${14 - 3.5 * notch} ${-6 + 6 * notch} 14.5 -3.5`;
          at(fruitX, fruitY, -0.19 + 0.23 * offer + 0.09 * chew - 0.06 * sine, () => {
            const skin = P(`M -4 -11.4 C 0 -13 3 -12 7 -11 ${biteEdge}
              C 18 2 14.7 11 8 14 C 1 18 -7.6 14.7 -12 11 C -18 5 -17 -3 -13 -8 Q -9 -13 -4 -11.4 Z`);
            paint(skin, linear(-13, -11, 14, 14,
              purple ? "#f4c0bd" : "#ffda9d", purple ? "#df8eaa" : "#f2a076",
              purple ? "#ae567e" : "#d87368", purple ? "#734169" : "#89485e"), "#8c5064", 0.96);
            clip(skin, () => {
              glow(-9, -5, 14, "#fff4cb9e", "#ffddb141", "#ffddb100");
              glow(7, 13, 15, "#8656749d", "#9b617345", "#9b617300");
              for (let i = 0; i < 22; i++) {
                const size = 0.27 + 0.41 * grain(143, i);
                oval(mix(-16, 16, grain(141, i)), mix(-11, 15, grain(142, i)),
                  size, 0.74 * size, i % 3 ? "#ffe2ab84" : "#9f4f676f");
              }
            });
            alpha(notch, () => {
              paint(`M 7 -11 ${biteEdge} C 9.5 0.8 4 -1.5 3.5 -5.5 Q 2.9 -8.6 7 -11 Z`,
                linear(4, -10, 12, 0, "#fff2c6", "#f6c997", "#d88977"), "#ad5a6689", 0.65);
            });
            line(`M -4 -11.5 Q -4.4 -15.8 -0.9 -17.9`, "#536257", 1.4);
            paint(`M -4 -13.2 C -10.8 -13.9 -13.8 -16.3 -15 -19 C -9.6 -20.9 -5.2 -18.4 -4 -13.2 Z`,
              linear(-14, -20, -4, -13, "#d1e1a6", "#90b187", "#508b76"), "#557f70", 0.7);
            line(`M -12.6 -18.3 Q -8.8 -17.8 -5.7 -14.8 M -12.7 -5.4 Q -10.6 -9.4 -6.4 -9.3`,
              "#fff5c5c0", 0.79);
            alpha(wet * 0.77, () => bead(-10.4, -5.4, 0.52));
          }, (0.82 + 0.18 * eat) * (1 - 0.047 * young));
        });
      }

      const hf = step(Math.PI + 0.35, 8.7, 10.2);
      const hn = step(0.35, 9.4, 11.3);
      const ff = step(0, 8.6, 12.3);
      const fn = step(Math.PI, 9.2, 13.4);
      const farX = mix(185.2 + ff.x + 10 * rest + 6.9 * land - 6.7 * tuck - 3.2 * young, fruitX + 11.5, eat);
      const nearX = mix(161.5 + fn.x + 16 * rest + 8.2 * land - 5 * tuck - 2.9 * young, fruitX - 10.4, eat);
      const farY = mix(220.6 - ff.y - 5.6 * rest - 26 * tuck, fruitY + 11.8, eat);
      const nearY = mix(220.95 - fn.y - 1.45 * rest - 29 * tuck, fruitY + 12.9, eat);

      c.save();
      try {
        c.lineCap = "round";
        c.lineJoin = "round";
        c.setLineDash([]);
        c.translate(128, 224);
        c.scale(scale, scale);
        c.translate(-128, -224);

        drawTail();
        paw(94 + hf.x + 7 * young - 6 * rest + 9 * tuck - 10 * push, 220.5 - hf.y - 23 * tuck,
          0.3 * tuck - 0.29 * push, true, true, 0.88 - 0.06 * young, 0.9);
        arm(171 - 3 * young + 4 * rest, 182 + 0.63 * bob + 9 * rest, farX, farY, true);

        body();
        paw(114 + hn.x + 4.5 * young - 5 * rest + 7 * tuck - 12 * push, 221.22 - hn.y - 20 * tuck,
          0.28 * tuck - 0.34 * push + 0.011 * hn.y * Math.sin(gait + 0.6),
          true, false, 1.025 - 0.09 * young, 1 - 0.043 * young);
        thigh(hn);
        arm(156.4 + 5.5 * rest - 2.8 * young, 183 + 0.7 * bob + 7 * rest - 1.7 * cold * frost, nearX, nearY, false);

        scarf();
        head();
        paw(farX, farY, mix(0.185 * tuck, 0.35, eat), false, true, 0.87 - 0.041 * young, 0.87 - 0.031 * young);
        fruit();
        paw(nearX, nearY, mix(-0.25 * tuck + 0.01 * fn.y * Math.sin(gait + Math.PI), -0.43 + 0.05 * chew, eat),
          false, false, 1 + 0.095 * rest - 0.042 * young - 0.059 * eat, 1 - 0.17 * rest - 0.041 * young - 0.051 * eat);
      } finally {
        c.restore();
      }
    };
  })()
});
