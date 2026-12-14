Kaka.define({
  type: "object",
  use: "harvest",
  name: "留种袋",

  draw(c, env = {}, r = {}, a = {}) {
    const number = (value, fallback) => Number.isFinite(value) ? value : fallback;
    const unit = value => Math.max(0, Math.min(1, value));
    const ease = (lo, hi, value) => {
      const u = unit((value - lo) / (hi - lo));
      return u * u * (3 - 2 * u);
    };
    const time = number(r.time, 0);
    const turn = (time % 8) * Math.PI / 4;
    const startingUse = r.action === "use" ? 1 : 0;
    const raining = env.rain || env.sky === "rain" ? 1 : 0;
    const snowing = env.snow || env.sky === "snow" ? 1 : 0;
    const dark = env.night ? 1 : 0;
    const clear = env.sun || env.sky === "sun" || !env.sky ? 1 : 0;
    const distance = number(env.kakaDistance, Math.hypot(number(env.kakaDx, 200), number(env.kakaDy, 0)));
    const visitor = env.hover ? 1 : env.kakaPresent ? 1 - ease(34, 108, distance) : 0;
    const towards = Math.max(-1, Math.min(1, number(env.kakaDx, 0) / 68)) * (r.facing === -1 ? -1 : 1);

    let motion = a.state && a.state.seedSachet;
    if (!motion || time < motion.time || time - motion.time > 0.8) {
      motion = {
        time, pull: startingUse, open: startingUse, sample: startingUse,
        near: visitor, echo: visitor, look: towards * visitor,
        wet: raining, frost: snowing, lamp: dark, sun: clear
      };
      if (a.state) a.state.seedSachet = motion;
    }
    const dt = Math.max(0, Math.min(0.075, number(a.dt, time - motion.time)));
    const follow = (current, target, rate) => current + (target - current) * (1 - Math.exp(-rate * dt));
    motion.time = time;
    motion.pull = follow(motion.pull, startingUse, startingUse ? 17 : 8);
    const mouthTarget = startingUse ? motion.pull : ease(0.05, 0.91, motion.pull);
    motion.open = follow(motion.open, mouthTarget, startingUse ? 11 : 7.5);
    motion.sample = follow(motion.sample, startingUse ? ease(0.19, 0.87, motion.open) : 0, startingUse ? 8.7 : 12);
    motion.near = follow(motion.near, visitor, 9);
    motion.echo = follow(motion.echo, motion.near, 3.1);
    motion.look = follow(motion.look, towards * visitor, 6);
    motion.wet = follow(motion.wet, raining, raining ? 3.2 : 1.4);
    motion.frost = follow(motion.frost, snowing, snowing ? 2.6 : 1.8);
    motion.lamp = follow(motion.lamp, dark, 3.8);
    motion.sun = follow(motion.sun, clear * (1 - Math.max(raining, snowing)), 3.4);

    const wet = motion.wet;
    const frost = motion.frost;
    const night = motion.lamp;
    const sun = motion.sun * (1 - night);
    const startle = unit((motion.near - motion.echo) * 1.9);
    const parentSlip = motion.pull - motion.open;
    const open = unit(motion.open + 0.026 * parentSlip + 0.014 * motion.open * Math.sin(3 * turn));
    const sample = motion.sample;
    const wind = unit(number(env.wind, 0));
    const stiffness = Math.max(frost, (1 - ease(-9, 5, number(env.temperature, 16))) * 0.68);
    const breeze = (0.16 + 0.84 * wind) * (1 - 0.52 * stiffness) * (1 - 0.26 * wet)
      * (Math.sin(2 * turn + 0.3) + 0.34 * Math.sin(5 * turn - 0.7));
    const stageWear = r.stage === "worn" ? 0.76 : r.stage === "used" ? 0.36 : 0.035;
    const wear = stageWear + (r.stage === "used" ? 0.30 : 0.23)
      * (0.68 * unit(number(r.wear, 0)) + 0.32 * unit(number(r.phase, 0)));
    const mending = ease(0.36, 0.79, wear);

    function mix(first, second, amount) {
      const u = unit(amount);
      const f = parseInt(first.slice(1), 16);
      const s = parseInt(second.slice(1), 16);
      const component = shift => Math.round(((f >> shift) & 255) * (1 - u) + ((s >> shift) & 255) * u);
      return "#" + ((component(16) << 16) | (component(8) << 8) | component(0)).toString(16).padStart(6, "0");
    }

    function ink(hex, opacity) {
      const rgb = parseInt(hex.slice(1), 16);
      return `rgba(${rgb >> 16},${(rgb >> 8) & 255},${rgb & 255},${unit(opacity)})`;
    }

    function paper(hex) {
      const age = mix(hex, "#a48268", 0.31 * wear);
      const soaked = mix(age, "#674240", 0.29 * wet);
      return mix(mix(soaked, "#b4b3b6", 0.21 * frost), "#39364d", 0.43 * night);
    }

    function pigment(hex) {
      return mix(mix(hex, "#76969c", 0.14 * frost), "#252941", 0.44 * night);
    }

    const outline = mix("#56332f", "#252235", 0.64 * night);
    const fiberLight = mix("#fff0bf", "#d0cfdf", night * 0.75 + frost * 0.14);
    const fiberDark = mix("#703d31", "#282637", night * 0.65);
    const path = value => typeof value === "string" ? new Path2D(value) : value;

    function paint(value, fill, edge, width = 1) {
      const shape = path(value);
      if (fill) {
        c.fillStyle = fill;
        c.fill(shape);
      }
      if (edge) {
        c.strokeStyle = edge;
        c.lineWidth = width;
        c.stroke(shape);
      }
    }

    function line(value, color, width = 1) {
      paint(value, null, color, width);
    }

    function ellipse(x, y, rx, ry, color, angle = 0) {
      const shape = new Path2D();
      shape.ellipse(x, y, rx, ry, angle, 0, Math.PI * 2);
      paint(shape, color);
    }

    function linear(x1, y1, x2, y2, ...stops) {
      const gradient = c.createLinearGradient(x1, y1, x2, y2);
      for (const [at, color] of stops) gradient.addColorStop(at, color);
      return gradient;
    }

    function radial(x, y, radius, ...stops) {
      const gradient = c.createRadialGradient(x, y, 0, x, y, radius);
      for (const [at, color] of stops) gradient.addColorStop(at, color);
      return gradient;
    }

    function clipped(shape, draw) {
      c.save();
      c.clip(shape);
      draw();
      c.restore();
    }

    function placed(x, y, angle, draw, sx = 1, sy = sx) {
      c.save();
      c.translate(x, y);
      c.rotate(angle);
      c.scale(sx, sy);
      draw();
      c.restore();
    }

    function noise(index) {
      let n = Math.imul(index ^ 0x2c1b3c6d, 0x297a2d39);
      n = Math.imul(n ^ (n >>> 15), 0x1b56c4e9);
      return ((n ^ (n >>> 13)) >>> 0) / 4294967296;
    }

    function fibers(x, y, width, height, count, key, density) {
      const pale = new Path2D();
      const brown = new Path2D();
      for (let i = 0; i < count; i++) {
        const j = key + 5 * i;
        const px = x + width * noise(j);
        const py = y + height * noise(j + 1);
        const length = 0.26 + 2.5 * noise(j + 2) ** 3;
        const tilt = (noise(j + 3) - 0.5) * 1.9;
        const strand = i % 3 ? brown : pale;
        strand.moveTo(px, py);
        strand.quadraticCurveTo(px + tilt * 0.3 + 0.22, py + length * 0.55, px + tilt, py + length);
      }
      line(brown, ink(fiberDark, density * (0.84 + 0.28 * wet)), 0.47);
      line(pale, ink(fiberLight, density * (1.17 - 0.35 * wet)), 0.57);
    }

    const left = 62 - 14 * open;
    const right = 194 + 13 * open;
    const ly = 77 + 2 * open;
    const ry = 75 + 5 * open;
    const rearX1 = left + 24;
    const rearX2 = right - 40;
    const rearY1 = 65 - 28 * open;
    const rearY2 = 61 - 23 * open;
    const frontX1 = left + 33;
    const frontX2 = right - 28;
    const frontY1 = 86 + 24 * open;
    const frontY2 = 91 + 23 * open;
    const start = `M ${left} ${ly}`;
    const back = `C ${rearX1} ${rearY1} ${rearX2} ${rearY2} ${right} ${ry}`;
    const rim = `C ${frontX1} ${frontY1} ${frontX2} ${frontY2} ${right} ${ry}`;
    const reverseRim = `C ${frontX2} ${frontY2} ${frontX1} ${frontY1} ${left} ${ly}`;

    const curlL = 2.6 * breeze - 4.1 * open;
    const curlR = -1.9 * breeze - 4.8 * open + frost;
    const wing = 4 * open;
    const crest = `M ${47 - wing} ${42 + curlL}
      Q ${45 - wing} ${37 + curlL} ${51 - wing} ${36 + curlL}
      C 64 ${34 + curlL} 74 ${23 + curlL} 84 ${24 + curlL}
      Q 88 ${24 + curlL} 91 ${28 + curlL}
      C 98 ${35 + curlL} 106 ${40 + curlL} 115 39
      C 138 35 163 ${36 + curlR} 181 ${26 + curlR}
      Q 188 ${22 + curlR} 192 ${29 + curlR}`;
    const hood = path(`${start}
      C ${left - 6} 65 ${51 - wing} ${54 + curlL} ${47 - wing} ${42 + curlL}
      ${crest.slice(crest.indexOf("Q"))}
      C 197 ${39 + curlR} ${194 + wing} 55 ${right} ${ry}
      C ${rearX2} ${rearY2} ${rearX1} ${rearY1} ${left} ${ly} Z`);
    const mouth = path(`${start} ${back} ${reverseRim} Z`);
    const swell = open * (1.8 + 0.7 * Math.sin(2 * turn));
    const outerRight = `C ${right + 3} 89 ${199 + 3 * open} 105 205 117
      C ${213 + swell} 131 ${219 + swell} 144 ${220 + swell} 159
      C 224 174 216 185 219 197
      C 222 210 210 219 198 221
      C 185 221 178 222.55 159 222.55`;
    const body = path(`${start} ${rim} ${outerRight}
      L 77 222.55 C 61 222.55 47 219 42 212
      C ${36 + wear} 205 42 195 39 184
      C ${32 - swell} 162 39 141 47 126
      C 54 113 ${left - 2} 98 ${left} ${ly} Z`);
    const rollDepth = 16 - 6 * open;
    const roll = path(`${start} ${rim}
      C ${right - 3} ${ry + 5} ${right - 9} ${ry + rollDepth} ${right - 20} ${ry + rollDepth}
      C ${right - 45} ${frontY2 + rollDepth + 4} ${left + 35} ${frontY1 + rollDepth + 2} ${left + 13} ${ly + rollDepth}
      C ${left + 6} ${ly + rollDepth - 1} ${left + 2} ${ly + 9} ${left} ${ly} Z`);

    const knotX = 151 + 13 * motion.pull + 1.4 * breeze;
    const knotY = 105 + 28 * open;
    const claspX = knotX + 11 + 2 * breeze + 4 * parentSlip;
    const claspY = knotY + 11 + 2 * Math.sin(3 * turn - 0.45) * open;
    const claspAngle = -0.37 + 0.18 * breeze - 0.63 * parentSlip + 0.14 * motion.look;
    const amber = night * (0.69 + 0.16 * motion.near + 0.05 * Math.sin(2 * turn + 0.2));

    c.save();
    c.lineCap = "round";
    c.lineJoin = "round";

    // 两边的纸耳曾折外翻来接雨，折痕围成袋口的浅槽。
    paint(hood, linear(74, 26, 173, 78,
      [0, paper("#ffe3a9")], [0.34, paper("#dfaa67")],
      [0.68, paper("#bb7546")], [1, paper("#8e4c36")]), outline, 2.45);
    clipped(hood, () => {
      paint(`M ${43 - wing} ${39 + curlL} C 60 ${39 + curlL} 69 ${33 + curlL} 83 ${26 + curlL}
        Q 91 ${47 + curlL} 111 56 C 92 50 72 53 ${left - 6} 66 Z`,
      linear(59, 32, 90, 66, [0, paper("#ffebba")], [0.58, paper("#efbf7d")], [1, paper("#d39858")]));
      paint(`M 84 ${23 + curlL} Q 99 39 116 41
        C 127 46 138 49 158 50 C 135 52 123 57 115 64
        Q 101 48 84 ${23 + curlL} Z`, ink("#724038", 0.24 + 0.13 * wet));
      paint(`M 115 65 C 138 53 168 ${43 + curlR} 190 ${27 + curlR}
        C 186 ${42 + curlR} 180 52 174 71 Z`,
      linear(169, 28, 156, 69, [0, paper("#e9ae73")], [1, paper("#a86043")]));
      paint(`M 180 52 Q 185 ${38 + curlR} 191 ${31 + curlR}
        Q 199 ${45 + curlR} ${right + 3} 72 L 171 66 Z`,
      linear(181, 53, 197, 62, [0, paper("#91513f")], [1, paper("#c68151")]));
      paint(hood, radial(69, 37 + curlL, 48,
        [0, ink("#ffe5aa", 0.31 + 0.17 * sun)], [1, ink("#ffe5aa", 0)]));
      line(`M ${51 - wing} ${38 + curlL} C 64 ${37 + curlL} 75 ${27 + curlL} 84 ${26 + curlL}
        M 120 40 C 141 36 166 ${36 + curlR} 181 ${29 + curlR}`,
      ink(fiberLight, 0.64 + 0.24 * sun), 1.5);
      line(`M 86 ${29 + curlL} Q 88 46 98 55 M 184 ${33 + curlR} Q 176 48 172 53
        M ${54 - wing} ${45 + curlL} Q 59 55 62 58`, ink(fiberDark, 0.33), 0.95);
      fibers(45, 22, 151, 55, 155, 2000, 0.23);

      if (frost > 0.01) {
        const powder = linear(64, 26 + curlL, 67, 46 + curlL,
          [0, ink("#fff8e7", 0.91 * frost)], [0.57, ink("#e3eeea", 0.86 * frost)],
          [1, ink("#a1b9c1", 0.25 * frost)]);
        paint(`M ${47 - wing} ${38 + curlL} C 61 ${35 + curlL} 73 ${23 + curlL} 84 ${24 + curlL}
          Q 89 ${25 + curlL} 93 ${32 + curlL}
          C 85 ${29 + curlL} 88 ${39 + curlL} 81 ${36 + curlL}
          Q 78 ${34 + curlL} 75 ${38 + curlL}
          C 70 ${42 + curlL} 64 ${38 + curlL} 60 ${42 + curlL}
          Q 52 ${45 + curlL} ${47 - wing} ${38 + curlL} Z`, powder);
        paint(`M 164 ${34 + curlR} Q 175 ${30 + curlR} 183 ${25 + curlR}
          Q 189 ${22 + curlR} 191 ${29 + curlR}
          Q 183 ${29 + curlR} 181 ${35 + curlR}
          Q 175 ${34 + curlR} 171 ${38 + curlR} Z`, ink("#edf3eb", 0.76 * frost));
        for (let i = 0; i < 13; i++) {
          const x = 54 + 36 * noise(3450 + 2 * i);
          const y = 37 + curlL - (x - 54) * 0.21 + 12 * noise(3451 + 2 * i);
          ellipse(x, y, 0.74, 0.54, ink("#f8f2e3", 0.58 * frost));
        }
      }
    });

    paint(mouth, linear(121, 46, 133, 105,
      [0, paper("#633733")], [0.45, mix("#512e32", "#332431", night)],
      [0.78, mix("#342027", "#211a2b", night)], [1, "#3c2328"]));
    clipped(mouth, () => {
      paint(`${start} ${back} Q ${right - 33} ${ry - 6} 161 70
        Q 111 66 82 79 Z`, ink("#e5a15d", 0.19 + 0.09 * sun));
      paint(`${start} Q ${left + 23} 61 ${left + 34} 80
        Q ${left + 40} 91 ${left + 22} 100 Z`, ink("#b77853", 0.33));
      line(`${start} ${back}`, ink("#f2bb85", 0.27 + 0.22 * sun), 1.9);
    });

    const chest = ["#f5b584", "#aa5440", "#693438", "#3c2530"];
    const plum = ["#efb6a0", "#9b5968", "#673649", "#3a2637"];
    const claret = ["#f6bc8c", "#bf694f", "#743c41", "#452732"];
    const honey = ["#ffe2a0", "#d7994f", "#9c5340", "#502b30"];

    function sprout(amount) {
      c.save();
      c.translate(-2, -12);
      c.scale(0.17 + 0.83 * amount, 0.085 + 0.915 * amount);
      const sway = (2.9 * breeze + 2.6 * Math.sin(3 * turn - 0.65) * open) * amount;
      const stem = `M -1 5 C -4 -5 ${-7 + sway * 0.35} -15 ${sway} -28`;
      line(stem, pigment("#3d533f"), 3.9);
      line(`M -1.8 4 C -4.8 -5 ${-7.9 + sway * 0.35} -15 ${sway - 0.9} -27`,
        pigment("#b1b76b"), 1.25);
      placed(sway - 2, -23, -0.13 * breeze - 0.36 * (1 - amount), () => {
        const leaf = path("M 0 1 C -8 1 -18 -3 -22 -13 C -23 -15 -23 -17 -22 -19 C -11 -18 -2 -13 0 1 Z");
        paint(leaf, linear(-19, -18, -3, 1, [0, pigment("#c8ca78")],
          [0.46, pigment("#92ab63")], [1, pigment("#3a7367")]), pigment("#335347"), 1.2);
        line("M -20 -16 Q -9 -11 -1 -1 M -13 -12 Q -15 -9 -16 -9", ink("#eee8a5", 0.58 - 0.24 * night), 0.8);
      });
      placed(sway, -27, 0.12 * breeze + 0.34 * (1 - amount), () => {
        const leaf = path("M 0 1 C 0 -7 8 -16 20 -18 Q 24 -20 25 -17 C 24 -8 19 -2 11 0 Q 6 2 0 1 Z");
        paint(leaf, linear(9, -15, 15, 3, [0, pigment("#d3d589")],
          [0.36, pigment("#aab967")], [0.65, pigment("#699768")],
          [1, pigment("#2f695d")]), pigment("#36594b"), 1.25);
        paint("M 1 0 Q 11 -4 22 -16 Q 17 -5 11 -1 Q 6 1 1 0 Z", ink("#234c4e", 0.25));
        line("M 1 0 Q 11 -5 22 -16 M 9 -6 Q 12 -11 13 -13", ink("#f0e7a1", 0.68 - 0.27 * night), 0.85);
      });
      c.restore();
    }

    function kernel(x, y, scale, angle, colors, index, shoot = -1) {
      placed(x, y, angle, () => {
        if (shoot >= 0) sprout(shoot);
        const hull = path(`M 0 -24 C 5 -25 6 -18 10 -13 C 15 -7 19 0 17 8
          C 15 17 8 22 0 21 C -9 22 -16 16 -17 8
          C -19 -1 -13 -8 -8 -15 C -5 -19 -3 -24 0 -24 Z`);
        const base = colors.map(pigment);
        paint(hull, linear(-14, -17, 16, 16, [0, base[0]], [0.27, base[1]],
          [0.67, base[2]], [1, base[3]]), mix("#4c2c30", "#2c2230", night), 1.6);
        clipped(hull, () => {
          paint("M 1 -23 C 0 -17 -2 -10 3 -3 C 9 7 8 17 1 22 C 12 20 16 9 13 1 C 10 -7 5 -11 1 -23 Z",
            ink(base[3], 0.47));
          paint("M -13 0 C -9 -9 -3 -13 -1 -21 C 1 -17 -1 -13 -3 -9 C -7 -3 -8 3 -12 5 Q -15 5 -13 0 Z",
            linear(-11, -15, -8, 7, [0, ink(base[0], 0.15)], [0.43, ink(base[0], 0.85)], [1, ink(base[0], 0.03)]));
          line("M 0 -22 C -2 -16 -1 -10 3 -3 C 7 4 10 13 2 20", ink("#482737", 0.73), 1.45);
          line("M 1 -20 C 0 -12 4 -8 6 -3 C 9 2 9 7 8 10", ink(base[0], 0.47), 0.72);
          line("M -13 9 Q -11 14 -7 16 M 14 6 Q 14 11 10 15", ink(base[0], 0.31), 1.05);
          line("M -10 -4 Q -8 -8 -6 -10", ink("#fff0c8", 0.19 + 0.38 * sun + 0.26 * wet), 1.22);
          if (amber > 0.01) {
            paint(hull, radial(18, 11, 26, [0, ink("#ffb766", 0.41 * amber)], [1, ink("#ffad68", 0)]));
          }
          for (let i = 0; i < 17; i++) {
            const key = 810 + index * 97 + i * 3;
            ellipse(-13 + 27 * noise(key), -16 + 33 * noise(key + 1),
              0.25 + 0.48 * noise(key + 2), 0.37,
              i % 3 ? ink(base[0], 0.23) : ink(base[3], 0.6), -0.35);
          }
        });
        if (shoot >= 0) {
          line("M -7 -18 L -5 -13 L -1 -12 L 1 -9 L 5 -11", pigment("#5d3a38"), 1.46);
          line("M -6 -16 L -4 -12 L -1 -11 L 1 -8", pigment("#f0b66a"), 0.78);
        }
      }, scale);
    }

    const rock = Math.sin(3 * turn + 0.5);
    kernel(120, 103 - 31 * ease(0.08, 0.98, open) + 1.3 * rock * open, 0.86,
      -0.18 + 0.12 * open + 0.07 * breeze, claret, 0);
    kernel(88 - 8 * open, 105 - 24 * ease(0.12, 0.9, open) - 1.4 * rock * open, 1.03,
      -0.56 + 0.15 * parentSlip + 0.11 * open, chest, 1);
    kernel(164 + 8 * open, 102 - 18 * ease(0.21, 0.97, open) + 1.1 * rock * open, 1.02,
      0.46 - 0.16 * parentSlip + 0.06 * breeze, plum, 2);
    kernel(122 + 14 * sample + 2.2 * rock * sample, 113 - 22 * sample + 0.8 * rock * sample,
      0.83, -0.13 + 0.11 * rock * sample + 0.08 * breeze, honey, 3, sample);

    paint(body, linear(62, 94, 194, 220, [0, paper("#ebbb7c")], [0.28, paper("#f8d29a")],
      [0.52, paper("#e4aa6a")], [0.78, paper("#c4824e")], [1, paper("#9f573e")]),
    outline, 2.8);

    clipped(body, () => {
      paint(body, radial(88, 131, 113, [0, ink("#fff1c3", 0.46 + 0.19 * sun)],
        [0.46, ink("#ffe7b6", 0.15 + 0.09 * sun)], [1, ink("#ffe7b6", 0)]));
      paint(`M ${right} ${ry} ${outerRight}
        L 146 226 Q 169 220 181 203
        C 188 191 182 183 184 173
        C 191 153 172 140 177 121
        Q 181 102 172 91 Z`,
      linear(173, 138, 222, 160, [0, paper("#bb7650")], [0.34, paper("#98583f")],
        [0.72, paper("#bd7d53")], [1, paper("#d29464")]));
      paint(`M ${right} 87 C 199 114 218 134 223 158
        L 225 199 Q 219 218 196 225 L 157 225 C 178 219 194 214 201 203
        Q 206 196 202 184 C 196 171 208 163 205 151 C 204 137 191 124 193 109 Z`,
      linear(189, 147, 223, 167, [0, ink("#6d3b3e", 0.03)], [0.57, ink("#683b3d", 0.26)],
        [1, ink("#663e3d", 0.02)]));
      paint("M 40 174 C 41 190 62 203 81 205 C 118 209 156 209 184 201 C 177 214 164 220 151 224 L 56 225 Q 37 225 38 199 Z",
        linear(95, 200, 102, 225, [0, ink("#754541", 0.04)], [0.55, ink("#784339", 0.29)],
          [1, ink("#633a37", 0.46)]));
      paint("M 37 200 Q 51 210 76 212 C 106 214 147 216 174 210 Q 165 218 147 219 C 110 222 65 220 49 215 Z",
        linear(112, 207, 110, 222, [0, paper("#bc8154")], [0.48, paper("#e9b87e")],
          [0.82, paper("#be8358")], [1, paper("#a46348")]));

      // Le pli porte le sceau. Les ombres s'amincissent au milieu de chaque pliure.
      paint("M 48 112 C 61 120 70 145 85 164 C 97 181 109 179 127 168 C 150 155 165 142 178 123 C 168 146 149 162 127 177 C 104 193 92 186 80 171 C 65 153 62 132 48 112 Z",
        linear(81, 139, 131, 182, [0, ink("#9e5d43", 0.02)],
          [0.54, ink("#905041", 0.19)], [1, ink("#77443c", 0.27)]));
      line("M 56 126 C 66 139 72 156 86 171 C 101 187 113 179 127 171 M 142 162 Q 160 151 169 138",
        ink(fiberLight, 0.56 + 0.17 * sun), 1.35);
      paint("M 39 172 Q 48 179 49 192 C 50 203 60 203 68 209 C 52 206 44 203 42 199 Z",
        ink("#864f40", 0.28));
      paint("M 178 143 C 177 154 184 164 182 178 C 181 189 185 195 180 204 C 192 197 187 188 188 179 C 190 164 188 152 178 143 Z",
        ink("#64393b", 0.24 + 0.15 * wet));
      line("M 178 121 Q 173 132 177 143 M 181 154 Q 187 172 183 179 M 182 194 Q 182 203 175 209",
        ink(fiberLight, 0.38 + 0.22 * sun), 1.22);
      line("M 44 163 Q 44 150 48 144 M 43 203 Q 50 212 68 215 M 83 218 Q 110 220 131 218 M 202 215 Q 215 210 215 201",
        ink(fiberLight, 0.34 + 0.21 * sun), 1.2);
      line("M 47 210 Q 58 218 82 218 M 137 216 Q 153 218 165 214 M 188 209 Q 193 207 196 200",
        ink(fiberDark, 0.39), 0.78);

      fibers(36, 90, 187, 135, 443, 10, 0.16 + 0.11 * wear);
      fibers(40, 186, 47, 31, 61, 3210, 0.27);
      fibers(165, 110, 46, 68, 79, 4020, 0.19);
      if (wear > 0.1) {
        paint(body, radial(65, 207, 40, [0, ink("#60433e", wear * 0.27)], [1, ink("#60433e", 0)]));
        paint(body, radial(197, 163, 38, [0, ink("#79513e", wear * 0.29)], [1, ink("#79513e", 0)]));
        line("M 47 194 Q 53 203 63 203 M 61 201 Q 67 205 81 206 M 173 213 Q 190 211 199 205 M 205 156 L 207 161 L 205 166",
          ink(fiberLight, 0.6 * wear), 1.2);
        line("M 45 197 Q 54 205 61 205 M 49 206 L 54 205 L 60 208 M 176 214 L 185 212 L 191 210",
          ink(fiberDark, 0.56 * wear), 0.88);
      }
      if (mending > 0.01) {
        c.save();
        c.globalAlpha *= mending;
        const patch = path("M 186 175 L 190 174 L 194 171 L 199 172 L 204 177 L 203 182 L 205 189 L 202 193 L 195 196 L 190 195 L 185 192 L 186 186 L 184 182 Z");
        placed(1.2, 1.7, 0, () => paint(patch, ink("#5d3031", 0.46)));
        paint(patch, linear(184, 174, 204, 196, [0, paper("#e4b789")],
          [0.58, paper("#c99065")], [1, paper("#a9664c")]), paper("#9a624b"), 0.82);
        line("M 187 179 L 193 175 M 198 175 L 201 178 M 188 191 L 193 194 L 200 191",
          ink(fiberLight, 0.49), 0.75);
        const sutures = [[186, 180, 192, 182], [185, 186, 192, 188], [190, 192, 196, 193]];
        for (const [x1, y1, x2, y2] of sutures) {
          ellipse(x1, y1, 1.13, 1.25, ink("#593c36", 0.75));
          ellipse(x2, y2, 1.02, 1.17, ink("#593c36", 0.72));
          line(`M ${x1} ${y1} Q ${x1 + 2} ${y1 - 1.3} ${x2} ${y2}`, pigment("#658078"), 1.15);
        }
        c.restore();
      }

      if (wet > 0.01) {
        paint(body, radial(195, 103, 91, [0, ink("#704743", 0.38 * wet)],
          [0.61, ink("#65504a", 0.16 * wet)], [1, ink("#65504a", 0)]));
        paint(body, radial(58, 205, 27, [0, ink("#845445", 0.24 * wet)],
          [0.7, ink("#754948", 0.12 * wet)], [1, ink("#754948", 0)]));
      }
      placed(0, 3.8, 0, () => paint(roll, ink("#592d31", 0.23)));
      placed(0, 1.9, 0, () => paint(roll, ink("#703b32", 0.32)));
    });

    paint(roll, linear(110, 76 + 14 * open, 115, 107 + 19 * open,
      [0, paper("#c58957")], [0.24, paper("#ffdda4")], [0.48, paper("#efd098")],
      [0.77, paper("#d49a60")], [1, paper("#ab6945")]));
    line(`${start} ${rim}`, ink(outline, 0.71), 1.85);
    clipped(roll, () => {
      line(`M ${left + 5} ${ly + 4} C ${frontX1} ${frontY1 + 4}
        ${frontX2 - 3} ${frontY2 + 5} ${right - 5} ${ry + 4}`,
      ink(fiberLight, 0.71 + 0.15 * sun), 1.65);
      line(`M ${left + 20} ${ly + 12} Q ${left + 32} ${frontY1 + 8} ${left + 43} ${frontY1 + 10}
        M ${right - 35} ${frontY2 + 5} Q ${right - 20} ${frontY2 + 3} ${right - 9} ${ry + 8}`,
      ink(fiberDark, 0.31), 0.88);
      fibers(48, 77, 161, 44, 111, 5800, 0.21);
      if (frost > 0.01) {
        line(`M ${left + 7} ${ly + 4} Q ${left + 23} ${ly + 9 + open * 8} ${left + 31} ${ly + 10 + open * 10}
          M ${left + 36} ${ly + 11 + open * 11} L ${left + 41} ${ly + 12 + open * 12}`,
        ink("#edf0e4", 0.71 * frost * (1 - 0.41 * open)), 2.5);
      }
    });

    if (amber > 0.01) {
      clipped(body, () => {
        paint(body, radial(claspX + 6, claspY + 13, 60,
          [0, ink("#ffbb6e", 0.56 * amber)], [0.35, ink("#ff9b53", 0.25 * amber)],
          [0.68, ink("#ffad63", 0.065 * amber)], [1, ink("#ffad63", 0)]));
      });
    }

    function drop(x, y, size, angle, opacity) {
      placed(x, y, angle, () => {
        const bead = path("M -1.1 -3.2 C 0.4 -3.9 2.3 -0.6 2.4 1.2 C 2.3 3.2 0.6 3.8 -0.8 3.2 C -2.7 2.7 -3 0.7 -2.4 -0.8 Z");
        paint(bead, linear(0, -3.8, 0.5, 3.7,
          [0, ink("#493b48", 0.56 * opacity)], [0.55, ink("#8c9492", 0.10 * opacity)],
          [1, ink("#e5e4cb", 0.57 * opacity)]), ink("#564856", 0.22 * opacity), 0.55);
        line("M -1.6 -1.1 L -0.9 -2.2", ink("#fff8df", 0.81 * opacity), 0.75);
      }, size);
    }

    if (wet > 0.01) {
      const drip = 0.5 - 0.5 * Math.cos(2 * turn + 0.8);
      drop(64, 46 + curlL, 0.68, -0.25, wet);
      drop(172, 43 + curlR, 0.54, 0.27, wet);
      drop(62 + 8 * drip, 126 + 14 * drip, 1.02, -0.28, wet * (0.58 + 0.42 * drip));
      drop(54, 142, 0.67, -0.2, wet);
      drop(200, 145 + 6 * drip, 0.83, 0.14, wet);
      drop(197, 156, 0.49, 0.09, wet);
      drop(80, 194, 0.56, 0.32, wet);
    }

    // 防潮蜡印压进斜折里，最下方留有一颗裂壳的种子。
    placed(115, 160 + 1.2 * open, -0.12 + 0.028 * open, () => {
      const wax = path(`M -8 -25 C -1 -27 6 -24 13 -24
        C 19 -25 24 -20 24 -14 C 27 -11 30 -6 28 0
        C 28 6 24 9 25 14 C 26 20 20 23 15 23 C 8 23 4 25 -1 27
        C -8 30 -12 26 -16 24 C -22 22 -27 21 -27 15
        C -31 12 -31 7 -29 2 C -30 -4 -29 -10 -25 -14 C -22 -21 -16 -22 -8 -25 Z`);
      const waxColor = hex => pigment(mix(hex, "#6c7466", wear * 0.33));
      placed(0.9, 2.9, 0, () => paint(wax, ink("#532d31", 0.35), ink("#6f4136", 0.14), 2.3));
      paint(wax, linear(-17, -25, 21, 25, [0, waxColor("#7caf97")],
        [0.31, waxColor("#4e8d7c")], [0.72, waxColor("#356b66")], [1, waxColor("#204b50")]),
      pigment("#264d4b"), 1.65);
      clipped(wax, () => {
        paint("M -27 5 C -21 19 -15 18 -9 23 C 1 27 6 19 14 20 C 20 20 26 13 28 8 L 32 32 L -34 32 Z",
          ink("#173e42", 0.30));
        paint("M -18 -15 C -10 -22 3 -23 13 -18 C 21 -14 24 -6 23 3 C 22 16 8 22 -3 22 C -14 22 -23 13 -23 1 C -24 -5 -23 -10 -18 -15 Z",
          linear(-15, -16, 14, 22, [0, waxColor("#35695f")],
            [0.41, waxColor("#407d70")], [1, waxColor("#539386")]));
        line("M -24 -12 Q -18 -21 -6 -23 M 3 -23 Q 13 -20 18 -21 M -27 1 Q -29 8 -25 12",
          ink("#d2d9ab", 0.57 - 0.26 * night + 0.15 * wet), 1.4);
        line("M -14 20 Q -6 25 2 23 M 8 21 Q 17 21 21 15 M 21 -10 Q 25 -4 23 4",
          ink("#b5c4a1", 0.54 - 0.22 * night), 0.95);
        const impression = path(`M -3 13 C -3 7 -2 2 0 -3
          C -7 -2 -14 -7 -16 -14 C -7 -16 -1 -11 2 -6
          C 5 -13 10 -17 18 -16 C 17 -9 11 -4 4 -2 C 1 4 0 8 0 13 Z
          M -9 14 Q -2 10 6 14 Q 8 16 6 18 Q 0 21 -7 17 Z`);
        placed(0, -0.75, 0, () => paint(impression, waxColor("#21403f")));
        placed(0, 0.65, 0, () => paint(impression,
          linear(-4, -14, 8, 17, [0, waxColor("#264d49")], [0.58, waxColor("#315e53")],
            [1, waxColor("#375e4d")]), ink("#c3cb9a", 0.22 - 0.10 * night), 0.7));
        line("M -13 -13 Q -4 -10 0 -4 M 4 -4 Q 10 -10 15 -14 M -6 15 Q -3 14 0 16",
          ink("#93b890", 0.58 - 0.26 * night), 0.85);
        fibers(-29, -26, 58, 55, 86, 6090, 0.17 + 0.16 * wear);
        if (wear > 0.3) {
          paint("M -22 13 L -17 16 L -16 21 L -22 19 Z M 14 -24 L 19 -23 L 20 -20 L 16 -21 Z",
            ink(paper("#dfad7c"), 0.65 * ease(0.3, 0.89, wear)));
        }
      });
    });

    const jute = mix(paper("#d6ab6d"), "#694c43", 0.21 * wet);
    const juteLight = mix(paper("#f3cf92"), "#95806b", 0.29 * wet);
    const juteDark = mix(paper("#855139"), "#473237", 0.31 * wet);

    function cord(points, size, stitches, contact) {
      const [x0, y0, x1, y1, x2, y2, x3, y3] = points;
      const strand = path(`M ${x0} ${y0} C ${x1} ${y1} ${x2} ${y2} ${x3} ${y3}`);
      if (contact) placed(0, 1.9, 0, () => line(strand, ink("#542e32", 0.36), size + 2.1));
      line(strand, juteDark, size + 1.45);
      line(strand, jute, size);
      placed(-0.25, -0.5, 0, () => line(strand, juteLight, size * 0.36));
      const grooves = new Path2D();
      const strands = new Path2D();
      for (let i = 1; i <= stitches; i++) {
        const t = i / (stitches + 1);
        const v = 1 - t;
        const x = v ** 3 * x0 + 3 * v * v * t * x1 + 3 * v * t * t * x2 + t ** 3 * x3;
        const y = v ** 3 * y0 + 3 * v * v * t * y1 + 3 * v * t * t * y2 + t ** 3 * y3;
        const dx = v * v * (x1 - x0) + 2 * v * t * (x2 - x1) + t * t * (x3 - x2);
        const dy = v * v * (y1 - y0) + 2 * v * t * (y2 - y1) + t * t * (y3 - y2);
        const length = Math.hypot(dx, dy) || 1;
        const tx = dx / length;
        const ty = dy / length;
        const tw = size * 0.45;
        const crossX = -ty * tw + tx * 0.94;
        const crossY = tx * tw + ty * 0.94;
        grooves.moveTo(x - crossX, y - crossY);
        grooves.quadraticCurveTo(x - 0.42 * tx, y - 0.42 * ty, x + crossX, y + crossY);
        strands.moveTo(x - crossX + 0.85 * tx, y - crossY + 0.85 * ty);
        strands.lineTo(x + 0.77 * tx, y + 0.77 * ty);
      }
      line(grooves, ink(juteDark, 0.83), 0.68);
      line(strands, ink(juteLight, 0.79), 0.61);
    }

    const cordLeftX = left - 5;
    const cordRightX = right + 3;
    clipped(body, () => {
      cord([cordLeftX - 4, 96 + 11 * open, 86, 110 + 30 * open, knotX - 25, knotY + 5, knotX, knotY],
        4.2, 23, true);
      cord([knotX, knotY, knotX + 15, knotY - 2, cordRightX - 8, 94 + 23 * open, cordRightX + 4, 90 + 13 * open],
        4.3, 11, true);
      cord([cordLeftX - 4, 102 + 9 * open, 88, 119 + 28 * open, knotX - 22, knotY + 8, knotX + 1, knotY + 1],
        3.7, 22, true);
      cord([knotX - 1, knotY + 1, knotX + 22, knotY + 4, cordRightX - 9, 100 + 23 * open, cordRightX + 5, 96 + 13 * open],
        3.55, 11, true);
    });

    const tailMotion = 4.6 * breeze - 13 * parentSlip + 1.7 * open * Math.sin(3 * turn - 0.8);
    cord([knotX, knotY + 2, knotX - 4, knotY + 13,
      knotX - 16 + tailMotion, knotY + 20, knotX - 15 + tailMotion, knotY + 31 - 6 * open], 3.45, 9, true);
    cord([knotX + 1, knotY, knotX + 7, knotY + 3, claspX - 3, claspY - 4, claspX, claspY + 1],
      3.6, 5, true);
    placed(knotX - 15 + tailMotion, knotY + 30 - 6 * open, 0.23 + 0.05 * tailMotion, () => {
      line("M -1.3 -1 Q -2.6 2 -2.1 5 M 0 -0.7 Q 0.8 3 0 6 M 1 -1 Q 2.4 2.7 3.1 4",
        juteDark, 0.82);
      line("M -1.1 0 Q -1.9 2 -1.4 4 M 0.8 0 Q 1.3 2.6 1 4.3", juteLight, 0.57);
    });
    const tug = 7 * motion.pull + 3 * tailMotion / 5;
    cord([knotX, knotY, knotX - 23 - tug, knotY - 19 + 8 * open,
      knotX - 27 - tug, knotY + 4, knotX - 1, knotY + 2], 3.35, 10, true);
    placed(knotX, knotY, -0.5 + 0.15 * open, () => {
      paint("M -6 -2 Q -2 -6 3 -5 Q 8 -4 7 1 Q 6 5 0 5 Q -5 5 -6 -2 Z",
        linear(-3, -5, 2, 5, [0, juteLight], [0.55, jute], [1, juteDark]), juteDark, 1.15);
      line("M -3 -4 Q -4 -1 0 4 M 0 -4 Q -1 -1 3 3 M 3 -4 Q 3 -1 5 1", juteDark, 0.72);
      line("M -2 -4 Q -2 -1 1 3 M 2 -4 Q 2 -2 4 1", juteLight, 0.72);
    });

    // 琥珀籽扣护着一圈细根，来客靠近时，小木盖沿铆钉翻开。
    placed(claspX, claspY, claspAngle, () => {
      const casing = path(`M -3 0 C 1 -3 5 -1 6 3
        C 6 7 12 10 13 16 C 14 23 7 30 1 31
        C -5 30 -10 25 -10 18 C -11 11 -7 8 -6 4 Q -6 1 -3 0 Z`);
      const window = path(`M 1 6 C 3 5 4 9 7 11 C 12 15 11 21 7 25
        Q 3 29 -1 27 C -7 25 -9 20 -7 15 Q -5 9 1 6 Z`);
      placed(1.1, 2.25, 0, () => paint(casing, ink("#492b32", 0.42), ink("#5b3833", 0.15), 1.8));
      paint(casing, linear(-8, 3, 10, 29, [0, pigment("#9ab59c")],
        [0.32, pigment("#56897b")], [0.7, pigment("#375d57")],
        [1, pigment("#243f44")]), pigment("#2b4546"), 1.6);
      ellipse(0, 2.7, 2.35, 1.62, pigment("#323c42"), -0.12);
      line("M -1.8 2.3 Q -0.4 0.4 1.8 2.1 M -7 14 Q -9 18 -7 21 M 4 28 Q 8 26 10 22",
        ink("#d0d2ac", 0.50 - 0.18 * night), 0.9);
      paint(window, linear(-6, 9, 8, 26,
        [0, mix("#cc8d4f", "#ffc47a", night)], [0.29, mix("#ffe1a3", "#fff1b5", night)],
        [0.64, mix("#d49a5a", "#f6ad55", night)], [1, mix("#975942", "#ad603b", night)]),
      mix("#794d39", "#7c4942", night), 1.05);
      clipped(window, () => {
        paint(window, radial(-1, 14, 13, [0, ink("#fff2b2", 0.88 * amber)],
          [0.55, ink("#ffc273", 0.38 * amber)], [1, ink("#ffa45d", 0)]));
        const root = "M 4 9 C 5 13 3 17 -2 18 C -6 20 -3 25 1 24 C 5 23 4 19 2 20 M 0 17 Q -3 15 -5 16 M -2 19 Q -4 20 -4 23";
        line(root, ink("#804534", 0.72), 0.98);
        placed(0.4, 0.55, 0, () => line(root, ink("#fff1b6", 0.70), 0.56));
        line("M -6 14 Q -5 11 -2 10 M 5 23 L 6 22", ink("#fff5cf", 0.64 + 0.29 * sun), 0.9);
      });

      placed(-4, 7, -0.93 * motion.near - 0.31 * startle - 0.08 * open + 0.04 * breeze, () => {
        const lid = path("M 0 -1 Q 6 0 8 7 C 9 13 5 19 3 21 Q -4 18 -5 11 C -6 5 -4 1 0 -1 Z");
        paint(lid, linear(-4, 1, 6, 22, [0, pigment("#b5c5a2")],
          [0.46, pigment("#709789")], [1, pigment("#3d635c")]), pigment("#324a47"), 1.08);
        line("M -1 3 Q -4 9 -1 15 M 2 7 Q 6 11 3 16", ink("#e0d7a4", 0.42 - 0.18 * night), 0.8);
        line("M 0 5 Q 4 10 2 18", ink("#344f4a", 0.66), 0.85);
      });
      ellipse(-4, 7, 1.45, 1.45, pigment("#654c42"));
      ellipse(-4.25, 6.65, 0.62, 0.52, pigment("#d9b88b"));
    });

    c.restore();
  }
});
