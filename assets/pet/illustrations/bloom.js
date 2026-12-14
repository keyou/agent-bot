Kaka.define({
  use: "plant",
  type: "plant",
  name: "小花",

  draw(c, env = {}, r = {}, a) {
    const PI = Math.PI;
    const TAU = 2 * PI;
    const sin = Math.sin;
    const cos = Math.cos;
    const finite = (value, fallback) => Number.isFinite(value) ? value : fallback;
    const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
    const unit = (x, fallback = 0) => clamp(finite(x, fallback), 0, 1);
    const mix = (x, y, u) => x + (y - x) * u;
    const fract = x => x - Math.floor(x);
    const smooth = (lo, hi, x) => {
      const u = clamp((x - lo) / (hi - lo), 0, 1);
      return u * u * (3 - 2 * u);
    };
    const noise = i => {
      let n = Math.imul(i + 713, 0x45d9f3b);
      n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
      return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
    };

    const t = finite(r.time, 0);
    const beat = TAU * fract(t / 12);
    const stage = r.stage || "flower";
    const phase = unit(r.phase, stage === "fruit" ? 0.82 : 1);
    const rooting = stage === "root";
    const sprouting = stage === "sprout";
    const flowering = stage === "flower";
    const falling = stage === "fall";
    const wilt = falling ? 1 : stage === "wilt" ? smooth(0, 1, phase) : 0;
    const fruit = stage === "fruit" ? smooth(0, 0.95, phase) : wilt > 0 || stage === "wilt" ? 1 : 0;
    const dryness = clamp(wilt * 0.93 + unit(r.wear) * 0.07, 0, 1);
    const growth = unit(r.growth, 0.6);
    const action = r.action || "idle";

    const rainTarget = +(!!env.rain || env.sky === "rain");
    const snowTarget = +(!!env.snow || env.sky === "snow");
    const sunTarget = +(!!env.sun || env.sky === "sun") * (1 - rainTarget) * (1 - snowTarget);
    const dx = finite(env.kakaDx, 0);
    const dy = finite(env.kakaDy, 0);
    const distance = finite(env.kakaDistance, Math.hypot(dx, dy));
    const close = env.kakaPresent ? 1 - smooth(35, 110, distance) : 0;
    const interest = Math.max(close, env.hover ? 0.42 : 0);
    const towards = close * clamp(dx / 72, -1, 1) * (r.facing === -1 ? -1 : 1);
    const state = a && a.state;
    let m = state && state.tidalDaisy;
    if (!m || t < m.last - 0.1) {
      m = {
        rain: rainTarget, snow: snowTarget, sun: sunTarget, dark: +!!env.night,
        interest, towards, action, actionAt: t, last: t
      };
      if (state) state.tidalDaisy = m;
    }
    const dt = clamp(finite(a && a.dt, 1 / 60), 0, 0.12);
    const approach = (x, target, rate) => mix(x, target, 1 - Math.exp(-dt * rate));
    m.rain = approach(m.rain, rainTarget, 2.8);
    m.snow = approach(m.snow, snowTarget, 1.65);
    m.sun = approach(m.sun, sunTarget, 3.1);
    m.dark = approach(m.dark, +!!env.night, 3.3);
    m.interest = approach(m.interest, interest, 4.2);
    m.towards = approach(m.towards, towards, 3.5);
    if (m.action !== action) {
      m.action = action;
      m.actionAt = t;
    }
    m.last = t;

    const wet = m.rain * (1 - 0.8 * m.snow);
    const snow = m.snow;
    const dark = m.dark;
    const sun = m.sun * (1 - dark);
    const attention = m.interest * (1 - 0.84 * wilt);
    const wind = unit(env.wind);
    const seconds = state ? Math.max(0, t - m.actionAt) : 1.9 * fract(t / 1.9);
    const bloom = action === "bloom"
      ? smooth(0, 0.32, seconds) * (1 - smooth(0.64, 1.78, seconds)) : 0;
    const shake = action === "drop"
      ? (1 - smooth(0.16, 1.16, seconds)) * sin(seconds * 18) : 0;
    const gust = delay => wind * (
      0.55 * sin(3 * beat - delay) +
      0.29 * sin(5 * beat - 1.5 - delay * 1.43) +
      0.16 * sin(9 * beat + 0.8 - delay * 1.9)
    );

    function pigment(fresh, faded, dusk, age = dryness, shade = dark) {
      function channel(shift) {
        const day = mix((fresh >>> shift) & 255, (faded >>> shift) & 255, age);
        return Math.round(mix(day, (dusk >>> shift) & 255, shade));
      }
      return `rgb(${channel(16)},${channel(8)},${channel(0)})`;
    }

    const path = d => new Path2D(d);
    function paint(p, color, edge, width = 1) {
      if (color) {
        c.fillStyle = color;
        c.fill(p);
      }
      if (edge) {
        c.strokeStyle = edge;
        c.lineWidth = width;
        c.stroke(p);
      }
    }
    const fill = (d, color, edge, width) => paint(path(d), color, edge, width);
    const line = (d, color, width) => paint(path(d), null, color, width);
    function oval(x, y, rx, ry, color, rotation = 0) {
      const p = new Path2D();
      p.ellipse(x, y, rx, ry, rotation, 0, TAU);
      paint(p, color);
    }
    function stops(gradient, entries) {
      for (const [position, color] of entries) gradient.addColorStop(position, color);
      return gradient;
    }
    const linear = (x0, y0, x1, y1, entries) =>
      stops(c.createLinearGradient(x0, y0, x1, y1), entries);
    const radial = (x, y, radius, entries, ox = 0, oy = 0) =>
      stops(c.createRadialGradient(x, y, 0, x + ox, y + oy, radius), entries);

    const baseX = 123;
    const baseY = 222;
    const emergence = smooth(0.42, 1, phase);
    const shoot = smooth(0, 1, phase);
    let height = 134;
    let leafSize = 1;
    if (rooting) {
      height = 34 * emergence;
      leafSize = 0.26 * emergence;
    } else if (sprouting) {
      height = mix(34, 110, shoot);
      leafSize = mix(0.26, 0.73, shoot);
    } else if (flowering) {
      height = mix(110, 134, smooth(0, 0.89, phase));
      leafSize = mix(0.73, 1, smooth(0, 0.83, phase));
    } else {
      height -= 1.8 * fruit + 17 * wilt - (falling ? 2.8 * smooth(0.3, 1, phase) : 0);
    }

    const reach = smooth(0, 118, height);
    const adultGust = gust(0);
    const headX = baseX + reach * (
      9 + 18 * wilt + 10.7 * adultGust + 1.5 * sin(2 * beat) +
      3.5 * snow + 4.4 * m.towards + 2.6 * shake
    );
    const headY = baseY - height + reach * (
      0.9 * sin(2 * beat - 0.6) + 4.7 * snow + 1.8 * wet +
      1.55 * Math.abs(adultGust) + 1.35 * bloom * sin(seconds * 8) + (0.6 - growth)
    );
    const tilt = reach * (
      -0.075 + 0.15 * adultGust + 0.033 * sin(3 * beat - 0.3) +
      0.18 * wilt + 0.055 * snow + 0.061 * m.towards + 0.043 * shake
    );
    const faceX = 1 - Math.abs(m.towards) * 0.068;
    const faceY = 0.905 - 0.021 * sin(2 * beat) - 0.038 * wilt + 0.009 * bloom;
    const stemX1 = baseX - 9 * reach;
    const stemY1 = mix(baseY, headY, 0.26);
    const stemX2 = headX + 18 * reach - 5 * snow * reach;
    const stemY2 = mix(baseY, headY, 0.71);

    function stemPoint(u, across = 0) {
      const v = 1 - u;
      const vx = 3 * (v * v * (stemX1 - baseX) + 2 * v * u * (stemX2 - stemX1) +
        u * u * (headX - stemX2));
      const vy = 3 * (v * v * (stemY1 - baseY) + 2 * v * u * (stemY2 - stemY1) +
        u * u * (headY - stemY2));
      const length = Math.hypot(vx, vy) || 1;
      const w = mix(1, mix(4.25, 3.1, u) + 0.64 * sin(PI * u), reach);
      return [
        v * v * v * baseX + 3 * v * v * u * stemX1 +
          3 * v * u * u * stemX2 + u * u * u * headX - across * w * vy / length,
        v * v * v * baseY + 3 * v * v * u * stemY1 +
          3 * v * u * u * stemY2 + u * u * u * headY + across * w * vx / length
      ];
    }

    function stemRibbon(left, right) {
      const p = new Path2D();
      p.moveTo(...stemPoint(0, left));
      for (let i = 1; i <= 24; i++) p.lineTo(...stemPoint(i / 24, left));
      for (let i = 24; i >= 0; i--) p.lineTo(...stemPoint(i / 24, right));
      p.closePath();
      return p;
    }

    function drawSeed() {
      const visible = rooting ? 1 : sprouting ? 1 - smooth(0.08, 0.69, phase) : 0;
      if (visible <= 0) return;
      const split = rooting ? smooth(0.18, 0.86, phase) : 1;
      const rootColor = linear(0, 204, 0, 224, [
        [0, pigment(0x8d593f, 0x8d593f, 0x614653)],
        [0.62, pigment(0xe9b87f, 0xe9b87f, 0xb47c70)],
        [1, pigment(0xffe0a6, 0xffe0a6, 0xccab86)]
      ]);
      c.save();
      c.globalAlpha *= visible;
      if (split > 0) {
        c.save();
        c.translate(baseX, 223);
        c.scale(0.34 + 0.66 * split, 1);
        c.translate(-baseX, -223);
        fill("M122 207 C119 212 118 216 111 217 C106 217 104 222 98 222 C102 223 106 221 110 220 C119 220 123 214 125 208 Z", rootColor);
        fill("M126 208 C130 213 133 216 139 217 C145 218 145 222 151 223 C147 220 146 216 141 216 C134 215 132 211 129 207 Z", rootColor);
        line("M115 217 Q111 219 112 222 M134 215 Q136 218 134 221 M107 219 Q104 218 101 219", rootColor, 0.78);
        c.restore();
      }

      c.translate(baseX - 1, mix(200, 207, rooting ? emergence : 1));
      c.rotate(-0.21 + 0.2 * split);
      c.scale(mix(1.07, 0.77, split), mix(1.07, 0.72, split));
      const shell = path("M-17 3 C-20 -5 -14 -13 -10 -17 C-5 -22 1 -24 5 -20 C9 -16 11 -13 15 -11 C21 -5 18 5 13 11 C8 17 -4 18 -10 13 C-15 11 -18 7 -17 3 Z");
      paint(shell, radial(-7, -12, 32, [
        [0, pigment(0xffdeb0, 0xf0c18e, 0xd69a7a)],
        [0.32, pigment(0xd99368, 0xce8561, 0xad6a65)],
        [0.7, pigment(0x9f5352, 0x9f5352, 0x724559)],
        [1, pigment(0x503044, 0x503044, 0x352b48)]
      ], 4, 5), pigment(0x613a42, 0x613a42, 0x392d4a), 0.9);
      c.save();
      c.clip(shell);
      fill("M-20 8 C-5 14 5 -1 9 -21 L24 -22 L24 21 L-21 21 Z",
        linear(-9, -5, 10, 13, [[0, "#ffe2b800"], [1, "#48254193"]]));
      for (let i = 0; i < 9; i++) {
        const x = -17 + i * 3.7;
        line(`M${x} 13 Q${x + 8} -2 ${x + 4} -21`,
          i % 2 ? "#ffe1a63e" : "#642d4339", i % 2 ? 0.8 : 1.05);
      }
      c.restore();
      if (split > 0.02) {
        const gap = 3.8 * split;
        fill(`M2 -20 C${5 + gap} -14 ${1 + gap} -9 ${5 + gap} -6 Q4 2 -2 6 Q3 -4 1 -9 Q4 -15 2 -20 Z`,
          radial(3, -14, 23, [[0, "#ecf2a0"], [0.35, "#9bba65"], [1, "#44394b"]]));
        line("M2 -19 Q5 -14 1 -8 Q5 -2 -2 6", "#fff1b28a", 0.85);
      }
      line("M-14 -3 Q-11 -13 -3 -18", "#fff2c281", 1.2);
      c.restore();
    }

    function drawStem() {
      if (height < 0.8) return;
      const stem = stemRibbon(-1, 1);
      paint(stem, linear(baseX, headY, baseX + 20, baseY, [
        [0, pigment(0x779151, 0x938457, 0x44635e)],
        [0.33, pigment(0x417c56, 0x707343, 0x294f55)],
        [0.8, pigment(0x315f4c, 0x5b583b, 0x233f4a)],
        [1, pigment(0x654d39, 0x68483f, 0x423542)]
      ]), pigment(0x294536, 0x514531, 0x223341), 0.62);
      paint(stemRibbon(-0.73, -0.25), linear(baseX, headY, baseX, baseY, [
        [0, pigment(0xe3c989, 0xc7a571, 0x8c8061)],
        [0.49, pigment(0xa9bd76, 0xb8a76c, 0x5c8c72)],
        [0.9, pigment(0x829464, 0x8a7750, 0x426c63)],
        [1, "#bc9c5700"]
      ]));
      paint(stemRibbon(0.28, 0.97), linear(baseX, headY, baseX, baseY, [
        [0, "#3121397c"], [0.4, "#172f3047"], [1, "#36223051"]
      ]));
      if (reach > 0.63) {
        fill("M121.2 223.8 Q117.8 219 119.9 213.7 Q121.3 217.9 123.4 218.6 Q125 217.9 127.1 215 Q127.5 220.8 124.8 223.3 Z",
          linear(119, 215, 127, 224, [
            [0, pigment(0xa78753, 0xaa8860, 0x747052)], [1, pigment(0x4f4c3a, 0x614838, 0x392f41)]
          ]));
        line("M120.6 217.2 Q121.1 221 122.5 222.7", "#e9c48567", 0.78);
      }
    }

    function water(x, y, width, length, opacity, turn = 0) {
      if (opacity <= 0) return;
      c.save();
      c.globalAlpha *= opacity;
      c.translate(x, y);
      c.rotate(turn);
      c.scale(width, length);
      oval(0.11, 0.49, 1.08, 0.54, "#172d3e65", -0.12);
      fill("M0 -1.17 C0.33 -0.72 0.95 -0.31 1 0.18 C1.06 0.72 0.53 1.04 -0.07 1.01 C-0.75 1 -1.06 0.65 -0.98 0.13 C-0.9 -0.44 -0.27 -0.66 0 -1.17 Z",
        radial(-0.33, -0.55, 1.73, [
          [0, "#fcfff6ef"], [0.2, "#cfebe1ac"], [0.46, "#6599a53d"],
          [0.71, "#295b6c8a"], [1, "#b6f3e5e2"]
        ], 0.16, 0.24), "#bfded176", 0.12);
      line("M-0.67 0.18 Q-0.56 -0.28 -0.25 -0.39", "#fffff1de", 0.18);
      line("M0.26 0.73 Q0.49 0.68 0.62 0.45", "#ddfff2b2", 0.12);
      c.restore();
    }

    function snowMaterial(x, y, bottom) {
      return linear(x, y, x + 2, bottom, [
        [0, pigment(0xfffbef, 0xfffbef, 0xcedbe8, 0)],
        [0.48, pigment(0xe4f2eb, 0xe4f2eb, 0xa2becd, 0)],
        [1, pigment(0x9ebdca, 0x9ebdca, 0x648598, 0)]
      ]);
    }

    function drawLeaf(side, u) {
      if (leafSize < 0.014) return;
      const [x, y] = stemPoint(u);
      const left = side < 0;
      const lag = gust(left ? 0.8 : 1.23);
      const scale = leafSize * (left ? 0.99 : 0.96) * (0.975 + 0.045 * growth);
      const turn = (left ? -0.105 : 0.075) + lag * (left ? 0.102 : -0.12) +
        0.028 * sin(4 * beat + side) + 0.22 * snow + 0.23 * wilt + 0.045 * wet;
      c.save();
      c.translate(x, y);
      c.scale(side, 1);
      c.rotate(turn);
      c.scale(scale, scale * (1 - 0.22 * wilt + 0.075 * lag));

      const blade = path(left
        ? "M0 0 C12 -2 16 -11 27 -17 C42 -29 59 -28 73 -24 C80 -22 88 -22 96 -27 C94 -23 93 -19 91 -16 Q90 -13 89 -12 L89 -9 C85 -3 80 -2 76 1 L73 1 Q70 5 64 6 C50 13 35 10 23 7 C13 4 8 1 0 2 Z"
        : "M0 0 C10 -3 14 -8 23 -15 C40 -31 67 -27 84 -29 Q91 -29 98 -34 Q95 -27 91 -24 L92 -22 Q87 -19 85 -15 L85 -13 Q80 -8 76 -6 L75 -4 C67 2 59 8 47 10 C29 14 19 6 0 2 Z");

      paint(blade, linear(38, -29, 57, 13, [
        [0, pigment(0xaabe75, 0xbea36c, 0x738e7b)],
        [0.24, pigment(0x689a64, 0x9d8a57, 0x456f65)],
        [0.55, pigment(0x32775e, 0x776c47, 0x285651)],
        [0.78, pigment(0x3e8a72, 0x8b714d, 0x336668)],
        [1, pigment(0x215155, 0x664b41, 0x203c51)]
      ]), pigment(0x2b594b, 0x62513f, 0x233f4a), 1.05);

      const tipY = left ? -27 : -34;
      const crest = left ? "C27 0 63 -7 96 -27" : "C29 -1 60 -9 98 -34";
      c.save();
      c.clip(blade);
      fill(`M0 1 ${crest} L101 26 L-5 23 Z`, linear(24, -19, 50, 15, [
        [0, "#183943b2"], [0.51, "#123f4c77"],
        [0.79, "#b7edbe24"], [1, "#142f4984"]
      ]));
      oval(43, -22, 65, 31, radial(29, -25, 59, [
        [0, `rgba(251,244,177,${0.13 + 0.20 * sun + 0.13 * dark})`],
        [0.5, "#d7ee9a20"], [1, "#d7ee9a00"]
      ]));
      for (let i = 0; i < 6; i++) {
        const v = i / 5;
        const vx = 23 + i * 10.1;
        const vy = -1 - 15 * v * v - 3 * v;
        const endX = vx + mix(12, 18, v);
        const upper = mix(-16, tipY - 0.5, v) - 4 * sin(PI * v);
        const lower = mix(9, tipY + 12, v);
        line(`M${vx} ${vy} Q${vx + 6} ${vy - 8} ${endX} ${upper}`,
          pigment(0x9bc288, 0xb89a69, 0x689280), 0.71);
        line(`M${vx + 0.5} ${vy + 1} Q${vx + 9} ${vy + 5} ${endX - 1} ${lower}`,
          "#b7ddb466", 0.66);
        line(`M${vx + 6} ${vy - 7} q2 -5 7 -8 M${vx + 7} ${vy + 3} q6 1 9 4`,
          "#d7d99b37", 0.53);
      }
      for (let i = 0; i < 37; i++) {
        const px = 14 + 81 * noise(i * 4 + 81 + side);
        const py = -35 + 49 * noise(i * 4 + 82 + side);
        oval(px, py, 0.22 + noise(i + 408) * 0.53, 0.32,
          i % 3 ? "#e2ecab3a" : "#183f463f", -0.21);
      }
      line(`M0 2 ${crest}`, "#17373093", 3.3);
      line(`M0 1 ${crest}`, linear(0, 0, 96, tipY, [
        [0, pigment(0x77905c, 0x9a8054, 0x5a7867)],
        [0.49, pigment(0xc1cf87, 0xc5a571, 0x87aa8c)],
        [1, pigment(0x91ae82, 0xae9166, 0x66988e)]
      ]), 1.56);
      if (wet > 0.01) {
        line("M20 -10 Q38 -25 59 -24 M47 3 Q61 2 74 -5",
          `rgba(209,255,238,${0.33 * wet})`, 1.35);
      }
      c.restore();

      if (left) {
        fill("M67 -0.5 Q86 -11 96 -27 C93 -18 91 -10 85 -5 Q77 1 67 -0.5 Z",
          linear(80, -21, 86, -1, [
            [0, pigment(0x8db385, 0xad9468, 0x7ca8a2)], [1, "#32756000"]
          ]));
        line("M77 -4 Q89 -12 94 -22", "#c2e1b488", 0.79);
      }
      line(left ? "M23 -14 C39 -25 54 -27 70 -24" : "M24 -16 C39 -29 57 -27 71 -28",
        `rgba(250,245,192,${0.32 + 0.26 * sun})`, 1);
      if (snow > 0.018) {
        c.save();
        c.globalAlpha *= snow * 0.95;
        const edgeY = left ? -24 : -28;
        fill(`M24 -15 C32 -22 37 -24 44 -25 C51 ${edgeY - 5} 59 ${edgeY - 5} 64 ${edgeY - 2}
          C72 ${edgeY - 4} 77 ${edgeY - 1} 82 ${edgeY} C78 ${edgeY + 3} 72 ${edgeY + 2} 67 ${edgeY + 4}
          Q61 ${edgeY + 7} 55 ${edgeY + 4} C49 ${edgeY + 3} 49 -17 43 -19 Q32 -18 24 -15 Z`,
          snowMaterial(48, -32, -16), "#4f78814c", 0.68);
        oval(53, edgeY + 8, 1.3, 0.82, "#d4ede5");
        oval(72, edgeY + 5, 0.94, 0.62, "#deefeb");
        c.restore();
      }

      const bead = fract(t * 0.52 + (left ? 0.12 : 0.57));
      const slide = Math.pow(clamp(bead / 0.84, 0, 1), 1.65);
      water(30 + 62 * slide, mix(-5.3, tipY + 3, slide * slide * 0.45 + slide * 0.55) +
        11 * smooth(0.84, 1, bead), 1.65 + slide * 0.6, 1.92 + slide * 0.88,
      wet * (1 - smooth(0.89, 1, bead)) * smooth(0, 0.15, bead), 0.14);
      water(left ? 52 : 47, -17, 2.5, 1.84, wet * 0.81, -0.62);
      c.restore();
    }

    function headSpace() {
      c.translate(headX, headY);
      c.rotate(tilt);
      c.scale(faceX, faceY);
    }

    function drawBud(opacity) {
      if (opacity <= 0.002) return;
      c.save();
      c.globalAlpha *= opacity;
      headSpace();
      const size = sprouting ? mix(0.53, 1, smooth(0.34, 0.92, phase)) : 1;
      c.scale(size * (1 + 0.08 * bloom), size);
      const bud = path("M-3 16 C-13 16 -23 7 -23 -5 C-23 -13 -14 -18 -10 -23 C-6 -26 -7 -30 -2 -31 C4 -30 5 -24 11 -23 C19 -20 25 -12 23 -4 C24 4 13 16 -3 16 Z");
      paint(bud, radial(-10, -21, 39, [
        [0, pigment(0xffdbb0, 0xe9ba91, 0xf0ad8a)],
        [0.3, pigment(0xf5a093, 0xcd977c, 0xbb6a7f)],
        [0.67, pigment(0xdb5f72, 0xab675c, 0x813d64)],
        [1, pigment(0x7b3652, 0x764959, 0x472b51)]
      ], 4, 6), pigment(0xa05061, 0x895d56, 0x593553), 0.8);
      c.save();
      c.clip(bud);
      fill("M-4 14 C-15 -2 3 -13 -2 -31 C7 -26 5 -23 13 -21 C7 -16 10 -8 -4 14 Z",
        linear(-4, -29, 8, 12, [[0, "#fff1cdcf"], [0.55, "#ffc0a159"], [1, "#8d3f6500"]]));
      for (let i = 0; i < 5; i++) {
        const x = -16 + i * 6.9;
        line(`M${x} 10 Q${x - 8} -8 ${x + 3} -22`, "#ffe8ca61", 0.72);
      }
      c.restore();
      const green = linear(-20, -17, 12, 17, [
        [0, pigment(0xc5c17a, 0xa89a66, 0x8e9f75)],
        [0.42, pigment(0x6e935a, 0x8c784c, 0x567960)],
        [1, pigment(0x305c4c, 0x675639, 0x274451)]
      ]);
      fill("M1 17 C-10 18 -22 11 -25 0 Q-26 -7 -27 -12 C-18 -8 -15 3 -8 7 Q-11 -4 -10 -12 C-3 -7 -3 4 1 10 C8 8 15 -4 23 -10 C21 3 20 12 10 16 Z",
        green, "#2d574d92", 0.84);
      line("M-23 -6 Q-19 6 -10 10 M20 -5 Q15 8 8 11", "#e3dc9c94", 0.78);
      if (snow > 0.01) {
        c.save();
        c.globalAlpha *= snow * 0.76;
        fill("M-15 -19 Q-11 -24 -8 -25 Q-7 -31 -3 -32 Q1 -33 4 -29 Q7 -26 9 -24 Q5 -22 1 -25 Q-4 -25 -6 -22 Q-10 -19 -15 -19 Z",
          snowMaterial(-7, -33, -20));
        c.restore();
      }
      water(13, -5, 1.82, 2.35, wet * 0.73, -0.3);
      c.restore();
    }

    // 花瓣像被潮水磨薄的贝壳，花心的两弯花柱替它留住一滴蜜。
    const angles = [-1.60, -1.16, -0.71, -0.26, 0.17, 0.61, 1.06, 1.53, 1.99, 2.43, 2.87, 3.33, 3.78, 4.23];
    const lengths = [0.98, 1.016, 1.043, 0.992, 1.065, 0.994, 0.96, 0.918, 0.962, 1.032, 1.05, 1.014, 1.028, 0.969];
    const widths = [0.90, 1.04, 0.99, 0.93, 1.03, 0.95, 1.04, 0.92, 0.98, 0.93, 1.03, 0.97, 1.04, 0.95];
    const order = [0, 13, 1, 12, 2, 11, 3, 10, 4, 9, 5, 8, 6, 7];
    const release = [0.80, 0.47, 0.21, 0.10, 0.57, 0.34, 0.02, 0.14, 0.38, 0.24, 0.63, 0.51, 0.70, 0.88];
    const opening = flowering ? clamp(phase + 0.17 * bloom, 0, 1) : 1;
    const diskOpen = smooth(0.09, 0.64, opening);

    function drawCalyx() {
      c.save();
      headSpace();
      const green = linear(-21, -14, 27, 30, [
        [0, pigment(0xa9a567, 0xa8955c, 0x728472)],
        [0.57, pigment(0x527b55, 0x827348, 0x375f56)],
        [1, pigment(0x294844, 0x58433a, 0x28394d)]
      ]);
      for (let i = 0; i < 7; i++) {
        c.save();
        c.rotate(i * TAU / 7 + 0.25);
        c.scale(1 - 0.07 * (i % 3), 1);
        fill("M10 -8 Q22 -10 34 -4 Q39 -2 43 -6 C41 1 33 9 26 10 Q16 15 10 8 Z",
          green, "#344641a4", 0.82);
        line("M21 2 Q32 2 40 -3", "#d5d59562", 0.77);
        c.restore();
      }
      c.restore();
    }

    function drawPetal(i, airborne) {
      const fly = falling && phase > release[i];
      if (fly !== airborne) return;
      const variation = noise(33 + i);
      const open = smooth(0.025 + 0.133 * variation, 0.67 + 0.22 * variation, opening);
      const opacity = smooth(0.045, 0.42, open);
      if (opacity <= 0.002) return;

      const angle = angles[i];
      const wave = gust(0.47 + 0.14 * (1 + sin(angle)));
      const airy = sin(4 * beat - angle * 1.7);
      const lean = angle + cos(angle) * (0.24 * wilt + 0.11 * snow) +
        0.037 * wave + 0.029 * airy + 0.07 * shake * cos(angle) +
        (1 - open) * (0.37 + 0.15 * variation);
      const length = lengths[i] * mix(0.23, 1, open) *
        (1 - wilt * (0.18 + 0.14 * variation) - 0.018 * wet) * (1 + 0.016 * bloom * airy);
      const width = widths[i] * mix(0.39, 1, open) *
        (1 - wilt * (0.17 + 0.18 * variation));
      const curl = (variation - 0.5) * 6 + 2.45 * wave + airy * (0.8 + 1.4 * wind) +
        cos(angle) * (8 * wilt + 3 * wet) + 8 * (1 - open);
      const lip = 2.35 * (noise(i + 95) - 0.5);
      const light = clamp(0.46 - 0.29 * cos(angle) - 0.26 * sin(angle), 0, 1);
      const sw = smooth(0.4, 1, light);
      const pivot = 17 + 31 * length;
      let flyX = 0;
      let flyY = 0;
      let tumble = 0;
      let roll = 1;
      let flightScale = 1;
      let fade = 1;
      if (fly) {
        const u = clamp((phase - release[i]) / (0.32 + 0.13 * variation), 0, 1);
        if (u >= 1) return;
        const hx = faceX * pivot * cos(lean);
        const hy = faceY * pivot * sin(lean);
        const px = headX + cos(tilt) * hx - sin(tilt) * hy;
        const py = headY + sin(tilt) * hx + cos(tilt) * hy;
        const drift = (cos(angle) * 26 + 23 * adultGust) * u +
          sin(PI * 2.15 * u) * u * (11 + 17 * variation);
        flyX = clamp(px + drift, 35, 221) - px;
        flyY = (202 + 8 * variation - py) * (0.49 * u + 0.51 * u * u);
        tumble = (0.8 + 2.7 * variation) * u * (i % 2 ? 1 : -1) + 0.46 * sin(TAU * u);
        roll = 0.19 + 0.81 * Math.abs(cos((5.2 + variation) * u));
        flightScale = 1 - 0.26 * u;
        fade = 1 - smooth(0.76, 1, u);
      }

      c.save();
      c.globalAlpha *= fade * opacity;
      c.translate(flyX, flyY);
      headSpace();
      c.rotate(lean);
      c.translate(pivot, 0);
      c.rotate(tumble);
      c.scale(length * flightScale, width * roll * flightScale);
      c.translate(-48, 0);

      const blade = path(`M16 -4
        C27 -6 37 ${-11 + curl * 0.2} 49 ${-13 + curl * 0.53}
        C58 ${-15 + curl * 0.75} 69 ${-16 + curl * 0.91} 74 ${-10 + curl + lip}
        C77 ${-8 + curl + lip} 78 ${-5 + curl} 75.9 ${-2.5 + curl}
        C74.4 ${-0.4 + curl} 78.2 ${-0.5 + curl} 76.7 ${2.4 + curl}
        C76 ${5.9 + curl} 71 ${7.7 + curl - lip} 69 ${9.4 + curl - lip}
        C65 ${13 + curl * 0.82} 55 ${14.6 + curl * 0.64} 46 ${10.2 + curl * 0.46}
        C33 ${6.9 + curl * 0.16} 25 5 16 5 Z`);

      const pink = pigment(0xf38886, 0xb87869, 0x9f5675, dryness, dark * (0.83 - 0.17 * sw));
      const rim = pigment(0xffbe9f, 0xc59578, 0xb47a92, dryness, dark * 0.84);
      paint(blade, linear(16, 4, 78, -2 + curl, [
        [0, pigment(0x843652, 0x794454, 0x583551)],
        [0.21, pigment(0xc04d6b, 0x9a5e60, 0x763c63)],
        [0.49, pigment(0xea6d77, 0xad6a63, 0x984765)],
        [0.76, pink],
        [1, rim]
      ]), pigment(0xb85866, 0x966859, 0x65395d), 0.84);

      c.save();
      c.clip(blade);
      fill(`M17 1 C35 1 53 ${0.3 + curl * 0.67} 76 ${-3.2 + curl}
        L82 26 L14 24 Z`, linear(46, -2 + curl * 0.45, 46, 14 + curl * 0.58, [
        [0, "#9e365424"],
        [0.5, `rgba(107,41,76,${0.20 + 0.12 * wet + 0.08 * wilt})`],
        [1, "#842e5940"]
      ]));
      fill(`M24 -3 C38 -6 52 ${-13 + curl * 0.66} 65 ${-11 + curl}
        Q69 ${-9 + curl} 73 ${-5 + curl} C52 ${-9 + curl * 0.48} 40 1 24 -3 Z`,
        linear(26, -6, 73, -9 + curl, [[0, "#ffe9c000"], [0.64, "#ffe9c052"], [1, "#fff0d493"]]));

      oval(68, -4 + curl, 30, 21, radial(72, -8 + curl, 26, [
        [0, `rgba(255,232,185,${(0.19 + 0.37 * sw + 0.17 * sun) * (1 - 0.62 * wilt)})`],
        [0.5, "#ffd0a63e"], [1, "#ffd0a600"]
      ]));
      oval(23, 1, 26, 17, radial(16, 0, 29, [
        [0, `rgba(255,179,82,${0.29 * dark * (1 - 0.66 * wilt)})`],
        [0.45, `rgba(255,168,103,${0.15 * dark})`], [1, "#ffd19400"]
      ]));
      for (let j = 0; j < 6; j++) {
        const s = j - 2.5;
        const xEnd = 61 + 11 * noise(i * 20 + j + 39);
        line(`M${20 + j * 0.55} ${s * 0.66}
          C36 ${s * 1.77} 51 ${s * 3.2 + curl * 0.63} ${xEnd} ${s * 3.76 + curl * 0.93}`,
        j % 3 === 0 ? "#a74c713e" : "#ffe4bc63", j % 3 === 0 ? 0.65 : 0.52);
      }
      for (let j = 0; j < 15; j++) {
        const x = 31 + 45 * noise(i * 41 + j * 2 + 229);
        const y = (noise(i * 41 + j * 2 + 230) - 0.5) * 23 + (x - 25) * curl / 54;
        oval(x, y, 0.33 + 0.52 * noise(j + i * 6 + 72), 0.25 + 0.15 * noise(j + 910),
          j % 3 ? "#ffe6c15c" : "#af496851", 0.12);
      }
      fill(`M56 ${-14 + curl * 0.7} C68 ${-17 + curl} 76 ${-12 + curl} 78 ${-7 + curl}
        C76 ${-4 + curl} 77 ${0.4 + curl} 77 ${3 + curl}
        C74 ${0.4 + curl} 74 ${-2.1 + curl} 72 ${-5 + curl}
        Q69 ${-11 + curl} 56 ${-14 + curl * 0.7} Z`,
      linear(66, -15 + curl, 72, 3 + curl, [
        [0, "#fff1d7c1"], [0.65, "#ffd7b963"], [1, "#d7637513"]
      ]));
      line(`M46 ${-12 + curl * 0.48} Q63 ${-17 + curl * 0.86} 72 ${-10 + curl + lip * 0.4}`,
        `rgba(255,239,207,${(0.39 + 0.39 * light + 0.15 * sun) * (1 - 0.36 * wilt)})`, 0.94);
      line(`M58 ${12.2 + curl * 0.72} Q67 ${11.4 + curl * 0.83} 73 ${5.6 + curl}`,
        "#ffc6ae85", 0.69);
      if (wilt > 0.25) {
        line(`M61 ${-9 + curl} q5 4 8 2 M66 ${5.6 + curl} l4 -3.7 l2 -0.8`,
          `rgba(98,56,63,${0.42 * wilt})`, 0.74);
      }
      c.restore();

      if (!fly && snow > 0.02 && (i === 0 || i === 1 || i === 12 || i === 13)) {
        c.save();
        c.globalAlpha *= snow * (i === 1 || i === 12 ? 0.69 : 0.94);
        const y = curl * 0.91;
        fill(`M55 ${y - 12} Q58 ${y - 17} 63 ${y - 16} Q67 ${y - 18} 71 ${y - 14}
          Q77 ${y - 12} 75 ${y - 7} Q71 ${y - 7} 68 ${y - 10}
          Q65 ${y - 10} 63 ${y - 9} Q60 ${y - 12} 55 ${y - 12} Z`,
        snowMaterial(66, y - 18, y - 7), "#987f913b", 0.55);
        oval(62.8, y - 7.2, 0.9, 0.54, "#f1f6ee");
        c.restore();
      }
      if (!fly && wet > 0.015 && (i === 2 || i === 6 || i === 8)) {
        const u = fract(t * 0.45 + i * 0.19);
        const v = Math.pow(u, 1.65);
        line(`M43 ${-3 + curl * 0.38} Q58 ${-3 + curl * 0.67} 71 ${curl - 1}`,
          `rgba(255,233,222,${0.31 * wet})`, 1.04);
        water(40 + 34 * v, mix(-4, curl, v), 1.8, 2.55,
          wet * smooth(0, 0.14, u) * (1 - smooth(0.86, 1, u)), 1.18);
      }
      c.restore();
    }

    function drawNectar() {
      const reveal = attention * (1 - fruit);
      const life = (1 - fruit) * (1 - 0.9 * wilt);
      if (life < 0.012) return;
      const tremble = sin(5 * beat + 0.6) * (0.55 + 0.7 * wind);
      c.save();
      c.globalAlpha *= life;
      c.translate(-1.7, 1);
      c.rotate(-0.27 + reveal * 0.19 + m.towards * 0.18);
      fill("M-11 4 C-13 -2 -7 -10 0 -10 C9 -9 11 -4 9 2 C7 9 -8 12 -11 4 Z",
        radial(0, -5, 13, [[0, "#8d443877"], [0.56, "#9c4c42a8"], [1, "#713e4d00"]]));
      line(`M-10 2 C-12 -4 -7 ${-8 - 3 * reveal} -3 ${-9 - 5 * reveal} Q0 ${-10 - 4 * reveal} 2 ${-8 - tremble}`,
        pigment(0xb7663a, 0x98643d, 0xaf6551), 2.18);
      line(`M-9 1 C-10 -4 -6 ${-7 - 3 * reveal} -3 ${-8 - 5 * reveal} L-1 ${-8 - 4 * reveal}`,
        "#ffd78baa", 0.84);
      line(`M4 8 C10 7 ${11 + 3 * reveal} 0 ${8 + 3 * reveal} -3`,
        pigment(0xc1743b, 0xa56b4a, 0xce8b59), 1.6);
      oval(2, -8 - tremble, 1.6, 1.22, pigment(0xffd378, 0xeec77c, 0xf9b979));
      oval(8 + 3 * reveal, -3, 1.59, 1.15, pigment(0xffdc85, 0xdeb575, 0xffc481));
      c.translate(0.9 + 1.4 * reveal, 2 - 3.9 * reveal);
      c.scale(1 + 0.52 * reveal, 1 + 0.46 * reveal);
      fill("M-4 3 C-5 0 -2 -2 0 -3 C2 -4 3 -6 4 -6 C6 -4 6 0 4 3 C2 6 -2 6 -4 3 Z",
        radial(-0.9, -1.3, 7.8, [
          [0, "#fff5bfe8"], [0.27, "#fff1a8c3"], [0.56, "#ed8f416d"],
          [0.78, "#a94f3bb1"], [1, "#fbed9fdc"]
        ], 0.8, 0.75), "#ffd784b0", 0.62);
      line("M-2.8 1.2 Q-2.3 -0.4 0.1 -1.45", "#fff8d5ed", 0.88);
      line("M0.15 4.2 Q2.1 3.95 3.4 2.1", "#ffedade1", 0.58);
      c.restore();
    }

    function drawPod() {
      if (fruit <= 0.002) return;
      const openingShell = falling ? smooth(0.48, 0.98, phase) : 0;
      const light = dark * (1 - 0.45 * wilt);
      c.save();
      c.globalAlpha *= smooth(0, 0.47, fruit);
      c.translate(2.8, 1.4);
      c.rotate(-0.27 + 0.058 * sin(3 * beat - 1) * wind + 0.075 * wilt);
      const size = mix(0.38, 1, fruit);
      c.scale(size, size);
      oval(0, 7, 23, 18, radial(0, 6, 22, [[0, "#542b3b9b"], [0.62, "#773c4a77"], [1, "#6d364400"]]));
      fill("M-13 10 Q-17 7 -19 2 C-13 3 -8 5 -4 10 Q2 13 5 7 C12 8 17 4 19 1 Q19 12 8 15 Q-5 19 -13 10 Z",
        linear(-12, 3, 10, 16, [
          [0, pigment(0xbbab65, 0xa78a5e, 0x927c58)],
          [1, pigment(0x737445, 0x72603f, 0x4f534a)]
        ]), "#734d405e", 0.78);

      for (const side of [-1, 1]) {
        c.save();
        c.translate(side * 2.75 * openingShell, 0);
        c.rotate(side * 0.29 * openingShell);
        c.scale(side, 1);
        const valve = path("M0 13 C-7 12 -4 6 -1 1 C-4 -4 -1 -14 5 -19 Q8 -22 9 -21 C11 -18 10 -15 14 -12 C19 -6 18 1 14 6 Q10 13 0 13 Z");
        paint(valve, radial(side === -1 ? 7 : 4, -12, 31, [
          [0, pigment(0xffe9a5, 0xe9bd7c, 0xffdb84, dryness, light)],
          [0.33, pigment(0xe9b459, 0xba895b, 0xe59650, dryness, light)],
          [0.67, pigment(0xc87942, 0x9b604e, 0xb65844, dryness, light)],
          [1, pigment(0x854342, 0x74444a, 0x6d3852)]
        ], 1, 2), "#81503eab", 0.94);
        c.save();
        c.clip(valve);
        fill("M5 -17 Q16 -12 14 -2 Q12 8 1 9 Q7 1 5 -7 Q3 -12 5 -17 Z",
          linear(4, -15, 10, 10, [[0, "#fff3bd94"], [0.46, "#ffe78e12"], [1, "#f3b34a94"]]));
        for (let j = 0; j < 3; j++) {
          const x = 7.8 + 2.1 * sin(j * 1.4);
          const y = -9 + 5.3 * j;
          oval(x, y, 2.05, 3.04, side < 0 ? "#a2563f9c" : "#894632b0", 0.24);
          line(`M${x - 1.2} ${y - 1} q0.2 -1.4 1.3 -2`, "#ffe6a496", 0.64);
        }
        line("M3 9 Q16 5 15 -5", "#ffdb8a98", 1);
        line("M4 -17 Q8 -20 8 -16", "#fff3beaf", 0.9);
        c.restore();
        c.restore();
      }
      fill("M-3 12 Q-6 4 -4 -2 C-5 -11 -1 -17 2 -18 Q5 -18 4 -14 C3 -9 10 -3 8 3 Q6 10 1 14 Z",
        linear(-3, -11, 9, 10, [
          [0, pigment(0xffde8e, 0xd8b17e, 0xffc577)],
          [0.3, pigment(0xe7ab60, 0xbd965f, 0xe5995c)],
          [0.7, pigment(0xf6c46e, 0xac7756, 0xc27a51)],
          [1, pigment(0xa85740, 0x895849, 0x954d4a)]
        ]), "#904d446f", 0.66);
      line("M-1.7 6 Q-2.4 1 -1.1 -4 Q-2 -10 0.6 -14", "#fff1bdbd", 0.96);
      if (openingShell > 0.01) {
        c.save();
        c.globalAlpha *= openingShell;
        fill("M1 -14 C1 -9 5 -7 5 -1 Q5 8 -1 10 Q1 6 1 1 C0 -3 -2 -8 1 -14 Z",
          linear(0, -13, 4, 9, [[0, "#784347"], [0.48, "#563345"], [1, "#b37e59"]]));
        oval(2.6, 1.4, 1.08, 2.91, "#d3955e", 0.16);
        c.restore();
      }
      water(-10, 2, 1.36, 1.82, wet * 0.74, -0.52);
      c.restore();
    }

    function drawDisk() {
      if (diskOpen <= 0.002) return;
      c.save();
      headSpace();
      c.globalAlpha *= diskOpen;
      c.scale(mix(0.65, 1, diskOpen), mix(0.75, 1, diskOpen));
      const bowl = path("M-28 -2 C-28 -13 -18 -23 -7 -25 C6 -28 19 -23 25 -15 C32 -8 31 5 25 14 C20 22 7 27 -4 26 C-16 26 -29 15 -28 -2 Z");
      oval(1, 4, 32, 27.8, radial(1, 4, 33, [
        [0, "#55233f92"], [0.76, "#60273982"], [1, "#60273900"]
      ]));
      paint(bowl, radial(-9, -12, 42, [
        [0, pigment(0xffe39b, 0xe8b678, 0xffd681)],
        [0.33, pigment(0xeebb59, 0xd09b5c, 0xf1b45f)],
        [0.57, pigment(0xe69948, 0xae7650, 0xd98345)],
        [0.8, pigment(0xb66b3c, 0x915940, 0xa95842)],
        [1, pigment(0x833e3f, 0x703f3d, 0x6f3b4b)]
      ], 4, 4), pigment(0x9f5840, 0x8e6047, 0x81464a), 0.99);

      c.save();
      c.clip(bowl);
      oval(-1, -4, 24, 20, radial(-8, -8, 23, [
        [0, "#fff0ae1b"], [0.45, "#eeb75042"], [0.8, "#9c4d3124"], [1, "#93433700"]
      ]));
      line("M-25 0 C-23 -13 -14 -22 0 -23 C9 -24 15 -21 20 -17", "#ffe7aab4", 1.22);
      line("M10 23 Q25 18 28 6", "#f3a66093", 1.1);
      const glow = (0.92 + 0.08 * sin(2 * beat - 0.8)) * dark;
      if (glow > 0.01) {
        oval(-2, -4, 29, 25, radial(-3, -7, 29, [
          [0, `rgba(255,230,143,${0.32 * glow})`],
          [0.43, `rgba(255,174,69,${0.19 * glow})`], [1, "#ffaa6000"]
        ]));
      }

      const floretShadow = pigment(0x9e522e, 0x90573b, 0x9c493d);
      const floretBody = pigment(0xd58940, 0xb88449, 0xcf8447);
      const floretLip = pigment(0xffdf86, 0xdfb372, 0xffca73);
      const floretLight = pigment(0xffedb3, 0xebc88a, 0xffe4a4);
      for (let i = 54; i >= 0; i--) {
        const angle = 2.3999632297 * i + 0.65;
        const radius = 5.7 + 18.1 * Math.sqrt((i + 0.6) / 55);
        const edge = 0.86 + 0.25 * noise(i + 611);
        c.save();
        c.translate(radius * cos(angle), 0.91 * radius * sin(angle));
        c.rotate(angle * 0.66 + 0.5);
        c.scale(edge, edge);
        oval(0.29, 0.79, 2.05, 1.65, floretShadow, 0.27);
        fill("M-1.8 -0.3 Q-1.45 -2.02 -0.49 -1.63 Q0.32 -2.22 1.02 -1.45 Q2 -1.32 1.81 -0.2 Q1.49 1.36 0.24 1.49 Q-1.24 1.33 -1.8 -0.3 Z",
          i % 4 === 0 ? floretBody : floretLip);
        oval(0.37, -0.11, 0.81, 0.62, floretBody, -0.23);
        if (i % 3 !== 0) {
          line("M-1.19 -0.72 Q-0.88 -1.38 -0.29 -1.27", floretLight, 0.58);
        }
        c.restore();
      }
      c.restore();
      drawNectar();
      drawPod();
      c.restore();
    }

    c.save();
    c.lineCap = "round";
    c.lineJoin = "round";
    drawSeed();
    drawStem();
    drawLeaf(-1, mix(0.78, 0.32, smooth(23, 118, height)));
    drawLeaf(1, mix(0.91, 0.53, smooth(24, 120, height)));

    if (rooting || sprouting) {
      if (sprouting) drawBud(smooth(0.28, 0.84, phase));
    } else {
      if (falling) {
        for (const i of order) if (i % 2) drawPetal(i, true);
      }
      if (opening > 0.09) {
        c.save();
        c.globalAlpha *= smooth(0.09, 0.48, opening);
        drawCalyx();
        for (const i of order) drawPetal(i, false);
        c.restore();
        drawDisk();
      }
      if (flowering) drawBud(1 - smooth(0.24, 0.68, opening));
      if (falling) {
        for (const i of order) if (i % 2 === 0) drawPetal(i, true);
      }
    }
    c.restore();
  }
});
