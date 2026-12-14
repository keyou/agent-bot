Kaka.define({
  type: "object",
  name: "林间木屋",
  use: "harvest",

  draw(c, env = {}, r = {}, a) {
    const PI = Math.PI;
    const TAU = 2 * PI;
    const clamp = x => Math.max(0, Math.min(1, x));
    const lerp = (x, y, u) => x + (y - x) * u;
    const fract = x => x - Math.floor(x);
    const finite = (x, fallback = 0) => Number.isFinite(x) ? x : fallback;
    const noise = i => fract(Math.sin(i * 127.1 + 19.7) * 43758.5453);
    const ease = (lo, hi, x) => {
      const u = clamp((x - lo) / (hi - lo));
      return u * u * (3 - 2 * u);
    };
    const pulse = (lo, mid, hi, x) => ease(lo, mid, x) * (1 - ease(mid, hi, x));

    const t = finite(r.time);
    const using = r.action === "use";
    const rain = !!env.rain || env.sky === "rain";
    const snow = !!env.snow || env.sky === "snow";
    const sun = !rain && !snow && (!!env.sun || env.sky === "sun" || !env.sky);
    const windTarget = clamp(finite(env.wind));
    const wearInput = clamp(finite(r.wear));
    const wearTarget = r.stage === "worn" ? .85 + .15 * wearInput
      : r.stage === "used" ? .39 + .23 * wearInput
      : r.stage === "new" ? .14 * wearInput : wearInput;
    const memory = a?.state || {};
    const distance = finite(env.kakaDistance,
      Math.hypot(finite(env.kakaDx, 1000), finite(env.kakaDy, 1000)));
    const close = !!env.kakaPresent && distance < (memory.cabin?.close ? 94 : 77);
    const state = memory.cabin || (memory.cabin = {
      time: t, wet: +rain, frost: +snow, light: +sun, dark: +!!env.night,
      wind: windTarget, wear: wearTarget, work: using ? .78 : 0,
      clock: using ? .52 : 0, close, visit: close ? .07 : 2, attention: +close
    });
    const elapsed = t - state.time;
    const dt = Math.min(.12, Math.max(0, finite(a?.dt, elapsed > 0 ? elapsed : 1 / 60)));
    const follow = (key, target, rate) => {
      state[key] = lerp(state[key], target, 1 - Math.exp(-rate * dt));
    };
    state.time = t;
    state.visit = close && !state.close ? 0 : Math.min(3, state.visit + dt);
    state.close = close;
    follow("attention", +close, 6);
    follow("wet", +rain, 2.5);
    follow("frost", +snow, 1.55);
    follow("light", +sun, 2.1);
    follow("dark", +!!env.night, 2.6);
    follow("wind", windTarget, 2.9);
    follow("wear", wearTarget, 3.0);
    follow("work", +using, using ? 5.4 : 4.1);
    state.clock = state.work > .012 ? state.clock + dt : 0;

    const { wet, frost, light, dark, wind, wear, work } = state;
    const operation = ease(.04, .93, work);
    const cycle = fract(state.clock / 3.15);
    const scoop = pulse(.06, .24, .43, cycle);
    const settle = pulse(.51, .65, .92, cycle);
    const lidAngle = operation * (1.53 + .045 * Math.sin(TAU * cycle) + .07 * scoop);
    const flame = .93 + .045 * Math.sin(t * 3.4) + .025 * Math.sin(t * 7.1 + 1.2);
    const cold = ease(3, 17, 12 - finite(env.temperature, 13));

    function mix(from, to, u) {
      const p = parseInt(from.slice(1), 16);
      const q = parseInt(to.slice(1), 16);
      const red = Math.round(lerp(p >> 16, q >> 16, u));
      const green = Math.round(lerp((p >> 8) & 255, (q >> 8) & 255, u));
      const blue = Math.round(lerp(p & 255, q & 255, u));
      return "#" + ((red << 16) | (green << 8) | blue).toString(16).padStart(6, "0");
    }

    const colors = new Map();
    function pigment(hex) {
      if (!colors.has(hex)) {
        const aged = mix(hex, "#766766", wear * .19);
        const damp = mix(aged, "#443847", wet * .21);
        const shaded = mix(damp, "#292a46", dark * .43);
        colors.set(hex, mix(shaded, "#737e99", frost * .055));
      }
      return colors.get(hex);
    }
    const snowTint = (day, night) => mix(day, night, dark);
    const path = shape => typeof shape === "string" ? new Path2D(shape) : shape;

    function layer(draw) {
      c.save();
      try {
        draw();
      } finally {
        c.restore();
      }
    }

    function opacity(alpha, draw) {
      if (alpha <= .002) return;
      layer(() => {
        c.globalAlpha *= clamp(alpha);
        draw();
      });
    }

    function inside(shape, draw) {
      layer(() => {
        c.clip(path(shape));
        draw();
      });
    }

    function trace(shape, fill, stroke, width = 1) {
      const p = path(shape);
      if (fill) {
        c.fillStyle = fill;
        c.fill(p);
      }
      if (stroke) {
        c.strokeStyle = stroke;
        c.lineWidth = width;
        c.stroke(p);
      }
    }

    const line = (shape, ink, width = 1) => trace(shape, null, ink, width);

    function oval(x, y, rx, ry, fill, stroke, width = 1, rotation = 0) {
      const p = new Path2D();
      p.ellipse(x, y, rx, ry, rotation, 0, TAU);
      trace(p, fill, stroke, width);
    }

    function stops(gradient, shades) {
      for (let i = 0; i < shades.length; i++) {
        gradient.addColorStop(i / (shades.length - 1), shades[i]);
      }
      return gradient;
    }

    const linear = (x, y, xx, yy, ...shades) =>
      stops(c.createLinearGradient(x, y, xx, yy), shades);
    const timber = (x, y, xx, yy, ...shades) =>
      stops(c.createLinearGradient(x, y, xx, yy), shades.map(pigment));
    const radial = (x, y, radius, ...shades) =>
      stops(c.createRadialGradient(x, y, 0, x, y, radius), shades);

    function flecks(x, y, w, h, count, salt, highlight, shadow) {
      for (let i = 0; i < count; i++) {
        const k = salt + i * 5;
        const px = x + w * noise(k);
        const py = y + h * noise(k + 1);
        const size = .25 + .62 * noise(k + 2);
        oval(px, py, size * (1 + noise(k + 3)), size * .47,
          i % 3 === 0 ? highlight : shadow, null, 0, -.26 + .52 * noise(k + 4));
      }
    }

    const frontWall = "M38 126 C54 109 75 75 90 58 C111 80 133 113 149 134 L150 215 Q146 222 132 222 L53 222 Q43 222 39 217Z";
    const sideWall = "M147 130 C167 128 194 119 214 110 L211 196 Q208 202 194 207 L149 222 L146 216Z";
    const roofPlane = "M89 45 C111 40 142 32 161 30 Q164 30 167 33 C187 48 206 104 231 115 Q235 118 231 122 C210 131 182 143 154 148 L151 142 C129 112 103 63 89 45Z";
    const fascia = "M23 128 C35 127 42 111 53 95 C66 76 79 53 87 44 Q92 38 98 48 C113 71 128 106 147 126 Q158 139 167 137 Q171 137 169 143 C165 151 153 154 142 145 C124 130 106 91 90 62 C78 77 63 104 49 122 C40 135 33 142 25 140 Q18 138 20 133Z";

    function drawLogs(x, y, width, count, gap, side) {
      const lightWood = side
        ? ["#b67c56", "#ae7451", "#bf875b", "#a46c4f"]
        : ["#e9b17a", "#dc9c69", "#efbb7e", "#d59264"];
      for (let i = 0; i < count; i++) {
        const yy = y + i * gap;
        const right = x + width;
        const wave = (noise(i + 41) - .5) * 2.2;
        const top = `M${x} ${yy} C${x + width * .34} ${yy - 1.1} ${x + width * .68} ${yy + wave} ${right} ${yy + .2}`;
        trace(`${top} L${right} ${yy + gap} Q${x + width * .51} ${yy + gap + .9} ${x} ${yy + gap}Z`,
          timber(x, yy - 2, x + 8, yy + gap,
            side ? "#694b42" : "#8b5948", lightWood[i % 4],
            side ? "#9a624a" : "#c5875b", side ? "#684540" : "#955e48"));
        line(`M${x + 4} ${yy + 3} Q${x + width * .46} ${yy + 2 + wave} ${right - 5} ${yy + 3.3}`,
          side ? "rgba(255,214,158,.19)" : "rgba(255,232,181,.41)", .66);
        for (let j = 0; j < 4; j++) {
          const k = (side ? 410 : 80) + i * 23 + j * 4;
          const gx = x + 5 + noise(k) * (width - 29);
          const gy = yy + 4.6 + noise(k + 1) * (gap - 6);
          const length = 8 + 17 * noise(k + 2);
          line(`M${gx} ${gy} q${length * .4} ${noise(k + 3) * 2 - 1.1} ${length} -.25`,
            j === 1 ? "rgba(255,234,192,.23)" : "rgba(89,48,38,.22)",
            j === 0 ? .73 : .48);
        }
      }
    }

    function knot(x, y, tilt) {
      layer(() => {
        c.translate(x, y);
        c.rotate(tilt);
        trace("M-7 1 C-4 -1 -3 -3 0 -2.8 C4 -3.1 3 .6 7 1 C3 1.7 1 3.8 -1 2.7 C-4 1.6 -5 1.7 -7 1Z",
          "rgba(107,55,39,.25)");
        line("M-8 2 C-4 2 -3 -1.9 .4 -1.8 C3 -1.6 2.8 1.3 -.9 1.6 C-2 1.5 -2 .5 -.5 .2",
          "rgba(90,48,37,.51)", .6);
        line("M-4 2.8 Q0 4 4 2", "rgba(255,216,164,.43)", .55);
      });
    }

    function drawWalls() {
      trace(sideWall, timber(149, 147, 213, 205, "#ad7252", "#915d49", "#674642"),
        pigment("#4b3438"), 2.1);
      inside(sideWall, () => {
        layer(() => {
          c.translate(144, 132);
          c.transform(1, -.29, 0, 1, 0, 0);
          drawLogs(0, 0, 73, 8, 11.8, true);
          knot(57, 56, .04);
        });
        trace(sideWall, linear(177, 124, 182, 174, "rgba(49,26,39,.72)",
          "rgba(65,33,39,.24)", "rgba(65,33,39,0)"));
        line("M211 126 Q209 156 209 188", "rgba(249,191,127,.36)", 1.05);
      });

      trace(frontWall, timber(41, 86, 147, 213, "#fce1a8", "#deb582", "#ac7659"),
        pigment("#4a3033"), 2);
      inside(frontWall, () => {
        flecks(44, 68, 103, 69, 57, 190, "rgba(255,241,203,.49)", "rgba(119,77,59,.16)");
        drawLogs(36, 135.5, 116, 7, 11.6, false);
        knot(54, 148, -.09);
        knot(136, 204, .1);
        knot(108, 146, -.11);
        trace(frontWall, radial(87, 127, 122, `rgba(255,224,161,${.14 * light})`,
          "rgba(255,215,151,0)"));
        trace(frontWall, linear(38, 171, 153, 170, "rgba(123,63,51,.27)",
          "rgba(91,48,42,0)", "rgba(69,37,46,.29)"));
        trace("M35 127 Q66 127 89 129 Q122 128 151 131 L153 141 Q98 137 36 140Z",
          timber(41, 128, 42, 140, "#68423e", "#ac7252", "#6d493f"));
        line("M43 135 Q75 132 93 134 Q124 132 146 136", "rgba(249,190,125,.50)", .9);
        opacity(wear, () => {
          line("M58 118 l7 -2 3 2 3 -.8 m-6 -1.2 l2 -3.5 M119 118 l5 3 -1.2 3.8 4.2 2",
            "rgba(101,73,61,.52)", .67);
          line("M43 161 q7 1 13 -.8 l6 .5 M121 201 l9 -2 5 .8 6 -1.6",
            "rgba(94,53,43,.45)", .85);
        });
        opacity(.7 * dark * flame, () => {
          trace(frontWall, radial(93, 106, 36, "rgba(255,185,83,.61)", "rgba(234,128,54,0)"));
          trace(frontWall, radial(124, 165, 32, "rgba(255,161,73,.57)", "rgba(234,128,54,0)"));
        });
      });

      for (let i = 0; i < 6; i++) {
        const y = 144 + 11.45 * i;
        const x = (i % 2 === 0 ? 40 : 42) + i * .11;
        layer(() => {
          c.translate(x, y);
          trace("M-3.8 -4.2 Q1.5 -6 5.0 -2.8 Q7 0 4.6 3.7 Q.8 6 -4.5 3.8 Q-7 -.1 -3.8 -4.2Z",
            timber(-5, -4, 4, 5, "#f5c68c", "#be8056", "#784b42"),
            pigment("#714b42"), .88);
          line("M-3 2 C-5 -.4 -2.5 -3.1 .6 -2.9 C3.8 -2.6 3.7 1.2 1.3 2.1 C-1.2 3 -2.2 1.1 -1.3 -.2 Q-.6 -1.5 1 -.8",
            "rgba(111,61,48,.51)", .64);
          line("M-4 -2.4 Q-1.7 -4.3 2 -3.9", "rgba(255,226,169,.56)", .56);
        });

        const end = 147 + (i % 2 === 0 ? .8 : 2.1);
        trace(`M${end - 3} ${y - 3.8} q7 -3.5 8.5 .5 l-.3 5.7 q-1.5 2.5 -8.5 1.1Z`,
          timber(end - 3, y - 5, end + 2, y + 5, "#dd9e6d", "#a9684f", "#74483e"),
          pigment("#66443c"), .72);
        line(`M${end + 1} ${y - 2.5} q3.4 -.7 2.5 2.9`,
          "rgba(245,194,132,.46)", .72);
      }
    }

    function drawFooting() {
      const sideStone = "M148 208 Q179 200 211 188 L211 197 Q208 202 193 207 L150 222Z";
      const frontStone = "M39 208 Q67 207 88 208 L149 209 L149 216 Q147 222 134 222 L49 222 Q41 222 39 217Z";
      trace(sideStone, timber(150, 206, 205, 205, "#8c817d", "#6e656b", "#574953"),
        pigment("#4b3b42"), 1.5);
      inside(sideStone, () => {
        line("M149 209 Q175 202 211 189", "rgba(245,197,153,.35)", 1.25);
        line("M164 205 l-1.3 10 M182 199 l2.9 10 M198 193 l-1.1 10",
          pigment("#52444c"), 1.3);
        flecks(150, 190, 61, 29, 32, 641, "rgba(255,233,203,.24)", "rgba(51,39,49,.28)");
      });
      trace(frontStone, timber(56, 206, 57, 222, "#b1a394", "#867a7b", "#62555f"),
        pigment("#504044"), 1.4);
      inside(frontStone, () => {
        line("M40 210 Q82 207 146 211", "rgba(255,225,185,.52)", 1.1);
        line("M53 209 l3 4 -1 8 M76 209 l-2 6 3 6 M105 209 l2 4 -1 9 M128 211 l-1 5 2 5",
          pigment("#66575c"), 1.1);
        flecks(41, 208, 106, 14, 40, 803, "rgba(255,232,204,.33)", "rgba(55,40,49,.24)");
        opacity(wear * .9, () => {
          trace("M101 219 q3 -4 7 -2 q3 -3 7 0 q4 -1 6 4 l-19 1Z",
            pigment("#727f55"));
          flecks(102, 216, 18, 5, 15, 1130, "rgba(218,219,143,.45)", "rgba(44,66,48,.34)");
        });
      });
    }

    function drawOculus() {
      const rim = "M92 86 C103 85 113 93 114 104 C116 116 108 125 96 127 C84 129 74 122 72 111 C70 98 79 88 92 86Z";
      const glass = "M93 92 C102 91 109 98 109 106 C110 114 104 121 95 122 C86 123 79 118 78 110 C77 101 84 93 93 92Z";
      layer(() => {
        c.translate(1.3, 2.5);
        trace(rim, "rgba(76,43,40,.39)", "rgba(93,58,43,.19)", 3.3);
      });
      trace(rim, timber(79, 89, 110, 124, "#a6c8a5", "#639c89", "#3d766e", "#284b4e"),
        pigment("#30454a"), 1.65);
      line("M74 105 C75 96 82 89 92 88 Q102 87 108 93", "rgba(233,241,193,.65)", 1);
      line("M79 119 Q88 128 100 124 Q108 121 112 113", "rgba(177,192,152,.38)", .9);

      const paneTop = mix(pigment("#294554"), "#5a3547", dark);
      const paneMiddle = mix(pigment("#528789"), "#c77a49", dark);
      const paneBase = mix(pigment("#a7c9ac"), "#f6b85e", dark * flame);
      inside(glass, () => {
        trace(glass, linear(82, 91, 102, 123, paneTop, paneMiddle, paneBase));
        opacity(1 - .88 * dark, () => {
          trace("M72 122 L84 106 l-1.3 4.5 6 -3 -1 4.6 5.2 -2.4 5.5 14Z",
            "rgba(28,71,70,.32)");
          trace("M76 109 Q91 94 108 94 l2 3 Q93 100 80 115Z", "rgba(217,244,222,.42)");
          line("M81 116 Q91 106 100 102", "rgba(237,252,230,.36)", .66);
        });
        opacity(dark, () => {
          trace(glass, radial(94, 116, 13, "rgba(255,220,130,.79)", "rgba(255,166,67,0)"));
          trace("M90 120 Q88 116 92 113 Q94 111 95 108 Q98 113 97 117 L96 121Z",
            "rgba(255,221,140,.69)");
          line("M79 118 Q91 114 108 117", "rgba(113,57,53,.35)", 1.4);
        });
        line("M92 91 C90 98 92 101 94 106 C97 110 98 116 96 124 M76 110 C83 111 90 108 94 106 C99 103 104 102 111 103",
          pigment("#345c59"), 2.16);
        line("M92 92 C91 98 93 102 94 105 M95 107 Q99 113 97 122 M79 109 Q87 109 92 107 M96 105 Q103 102 109 103",
          mix(pigment("#98b49a"), "#aa754c", dark), .72);
        opacity(wet + frost * .37, () => {
          line("M82 100 q-2 5 .5 9 M103 96 q2 4 1 8 M87 115 l.7 3",
            "rgba(222,241,235,.44)", .67);
        });
      });
      trace(glass, null, pigment("#263e43"), 1.35);
      oval(94.25, 106.4, 1.55, 1.45, pigment("#c39562"), pigment("#566353"), .6, -.3);
      opacity(wear * .86, () => {
        line("M75 109 l1.3 4.5 1.8 2 M105 119 l2.2 -2.2 M85 89 l4 -.9",
          "rgba(235,209,155,.61)", .83);
      });
    }

    function drawDoor() {
      const frame = "M49 213 L49 169 C48 155 58 145 72 145 C86 143 99 151 101 165 L102 213 Q81 217 49 213Z";
      const door = "M55 212 L54 169 C54 158 62 151 73 151 C85 149 94 155 95 166 L96 212Z";
      layer(() => {
        c.translate(1.5, 1.8);
        trace(frame, "rgba(52,31,40,.43)", "rgba(54,31,40,.21)", 2.8);
      });
      trace(frame, timber(54, 150, 97, 214, "#d9a675", "#a26549", "#674441"),
        pigment("#624236"), 1.4);
      line("M51 189 L51 170 C50 156 60 148 71 147 C84 145 93 151 96 156",
        "rgba(255,222,168,.65)", 1.08);
      inside(door, () => {
        trace(door, timber(58, 157, 99, 210, "#6fa592", "#4c8a7c", "#2c6262", "#305255"));
        for (let i = 0; i < 4; i++) {
          const x = 60 + 8.3 * i;
          line(`M${x} 153 q${i % 2 ? -.8 : 1.5} 23 .8 36 l-.55 24`,
            "rgba(21,58,58,.62)", .9);
          line(`M${x + 1.25} 158 q${i % 2 ? -.9 : 1.3} 22 .66 38 l-.5 14`,
            "rgba(201,231,188,.23)", .63);
          line(`M${x + 4.3} ${163 + 3 * i} q-1.25 8 .65 15`,
            "rgba(213,229,187,.20)", .59);
        }
        trace("M54 201 Q72 202 96 198 L97 206 Q74 209 54 209Z",
          timber(65, 198, 65, 208, "#7aa78b", "#507e72", "#325b58"), pigment("#376360"), .75);
        line("M57 202 Q75 205 94 200", "rgba(213,232,186,.35)", .7);
        trace(door, linear(57, 152, 67, 177, "rgba(34,43,48,.43)", "rgba(34,43,48,0)"));
        opacity(wear, () => {
          line("M56 204 l2.5 -2 1.5 1.8 M72 210 q5.5 -2 8.5 -.8 M94 193 l-1.8 -4.7 1.5 -1.9",
            "rgba(216,196,147,.55)", .9);
          flecks(55, 199, 42, 14, 26, 570, "rgba(225,220,175,.42)", "rgba(36,53,51,.31)");
        });
      });
      trace(door, null, pigment("#353e3f"), 1.5);

      for (const y of [171, 195]) {
        trace(`M52 ${y - 1.8} q7 -1.6 13 .8 q1.7 1.4 -.5 2.6 q-4.6 -.7 -12.8 .5Z`,
          timber(55, y - 2, 56, y + 3, "#b7a080", "#716d62", "#454951"),
          pigment("#454b4b"), .6);
        oval(62.5, y, .94, .9, pigment("#bba57e"));
      }

      // 门环是一只木雕啄木鸟，听见来客就敲两下门。
      const knock = state.attention * (
        pulse(.12, .32, .46, state.visit) + .85 * pulse(.48, .63, .83, state.visit)
      );
      trace("M80 179 Q84 175 88 178 L93 183 L93 190 Q90 193 86 190 L81 186Z",
        timber(82, 178, 93, 190, "#a79a73", "#675d52", "#423e45"), pigment("#3f4d49"), .65);
      oval(91.5, 187.5, 1.6, 1.2, pigment("#d0a069"), pigment("#624e48"), .62);
      layer(() => {
        c.translate(85, 181);
        c.rotate(-.17 + .63 * knock);
        trace("M-6 4.8 Q-5 .6 -2 -.7 C-2.1 -3.4 -.1 -5.7 2.9 -5.2 Q5.4 -4.8 5.7 -2.7 L9.5 -1.7 L5.1 -.3 Q3.7 1.5 1.1 2.1 L-2.8 5.3Z",
          timber(-2, -5, 3, 5, "#f6cc8c", "#bd8056", "#7d5247"), pigment("#53483e"), .7);
        trace("M-5.1 4.1 Q-4.3 -.3 .7 -.6 Q.6 1.1 -1.1 2.3 L-3.3 4.2Z", pigment("#945b52"));
        line("M.5 -4.4 Q2 -5.6 3.9 -4.4", pigment("#cb735f"), .87);
        oval(3.5, -3.1, .63, .63, pigment("#42363d"));
      });

      trace("M51 212 Q74 210 98 211 L106 217 L104 221 Q76 226 48 222 L47 217Z",
        timber(50, 212, 55, 224, "#c2ada1", "#918180", "#635862"),
        pigment("#514146"), 1.45);
      trace("M52 213 Q74 212 97 212 L102 217 Q73 221 49 217Z",
        timber(58, 212, 89, 220, "#cdbbad", "#a38e86", "#938482"));
      line("M48.5 217.7 Q73 222 103.4 217.6", "rgba(252,218,189,.53)", .85);
      line("M59 219 l1.5 -2.1 -3 -1 M94 221 l-2.1 -2.4",
        "rgba(84,65,69,.45)", .72);
      opacity(frost * .82, () => {
        trace("M49 216 Q52 212 57 214 Q60 215 65 215 L64 217 Q53 219 49 216Z",
          snowTint("#e9edeb", "#a1aec1"));
      });
    }

    function leaf(length, width, upper, lower) {
      trace(`M0 0 C${width * .97} ${-length * .21} ${width * .71} ${-length * .67} 0 ${-length} C${-width * .42} ${-length * .73} ${-width * .96} ${-length * .34} 0 0Z`,
        timber(-width, -length, width, -.5, upper, lower), pigment("#3f5d4c"), .53);
      line(`M0 -.8 Q${width * .13} ${-length * .48} 0 ${-length * .82}`,
        `rgba(225,235,177,${.34 + wet * .25})`, .5);
    }

    function drawFlowerWindow() {
      const frame = "M107 182 L107 160 C107 151 114 148 123 148 C133 147 139 152 140 160 L140 181Z";
      const glass = "M111 178 L111 160 C111 154 116 152 123 152 C130 151.5 135 155 136 160 L136 177Z";
      layer(() => {
        c.translate(1.2, 2);
        trace(frame, "rgba(75,44,46,.46)", "rgba(75,44,46,.25)", 2.4);
      });
      trace(frame, timber(106, 151, 141, 181, "#cb9d70", "#8f6251", "#613f40"),
        pigment("#5d4140"), 1);
      trace(glass, linear(113, 152, 135, 176,
        mix(pigment("#38585e"), "#6b4348", dark),
        mix(pigment("#699491"), "#d9944f", dark),
        mix(pigment("#a7b499"), "#ffd07c", dark * flame)),
        pigment("#3c514e"), 1.05);
      inside(glass, () => {
        line("M112 173 l20 -19 M118 177 l17 -16",
          `rgba(227,249,222,${.31 * (1 - dark)})`, 1.3);
        line("M122 152 l1 24 M111 163 q11 1 25 -.5",
          mix(pigment("#537671"), "#946744", dark), 1.4);
      });
      line("M106 181 Q124 182 141 178", pigment("#d5a175"), 2.5);

      trace("M107 188 Q123 184 146 185 L144 195 Q126 202 110 197Z", "rgba(60,36,42,.34)");
      trace("M104 185 Q124 182 145 184 L146 190 Q124 193 104 190Z",
        timber(116, 183, 117, 191, "#975a46", "#533c3f"));
      const flowers = [
        [109, 11, -.35, "#e9af80"],
        [117, 18, -.17, "#df8a72"],
        [123, 13, .06, null],
        [131, 21, .18, "#f2ca97"],
        [137, 16, .31, "#e2997c"],
        [142, 10, .42, null]
      ];
      for (let i = 0; i < flowers.length; i++) {
        const [x, h, tilt, shade] = flowers[i];
        layer(() => {
          c.translate(x, 188);
          c.rotate(tilt + .065 * Math.sin(t * 1.85 + i * .68)
            + wind * (.13 + .12 * Math.sin(t * 2.8 - i * .48)) + frost * .17);
          line(`M0 0 Q-1 ${-h * .5} .7 ${-h}`, pigment("#486549"), 1.3);
          line(`M.55 -1 Q-.6 ${-h * .55} .9 ${-h}`, "rgba(188,211,142,.44)", .52);
          layer(() => {
            c.translate(0, -h * .34);
            c.rotate(i % 2 ? .84 : -.93);
            leaf(7.4, 3.1, "#a0b875", "#588059");
          });
          layer(() => {
            c.translate(0, -h * .58);
            c.rotate(i % 2 ? -.68 : .72);
            leaf(5.6, 2.6, "#b1c18a", "#577d58");
          });
          if (shade) {
            c.translate(.7, -h);
            c.rotate(.26 * Math.sin(t * 1.85 + i * .68 - .6) - .32 + wet * .18);
            trace("M0 -2.8 C2.1 -3 4 -1.9 4.4 .4 Q5 2.1 4 3.4 Q2.6 4.4 1.4 3.3 Q.4 4 -1 3.2 Q-2.8 3.4 -2.9 1.7 C-2.4 .2 -2.4 -1.9 0 -2.8Z",
              timber(-2, -2.9, 4.5, 4.2, "#fae2b5", shade, "#ae5f59"),
              pigment("#8a5a54"), .56);
            line("M-.5 3 Q.5 1 .4 -.8 M2.2 3 Q2.8 1.8 1.9 .5",
              "rgba(137,67,65,.46)", .55);
            trace("M-1.6 -2.2 Q0 -3.8 2.4 -1.8 L.7 -.8Z", pigment("#729064"));
            oval(1.5, 3.7, .68, .65, pigment("#e8b968"));
            opacity(wet * .82, () => oval(3.9, 3.8, .54, .85, "rgba(221,239,236,.73)"));
          }
        });
      }
      trace("M104 187 Q123 190 146 185 L144 195 Q124 201 107 197Z",
        timber(108, 186, 109, 199, "#e2a674", "#a76c53", "#704740"),
        pigment("#714b41"), .94);
      line("M105 188 Q124 190 145 186", "rgba(255,226,174,.67)", .9);
      line("M108 193 Q122 195 141 190 M112 195 Q123 196 136 193",
        "rgba(90,52,46,.42)", .63);
      oval(110, 193.6, .88, .8, pigment("#5c5149"));
      oval(140.2, 191.5, .88, .8, pigment("#5c5149"));
      opacity(frost * .9, () => {
        trace("M104 187 Q105 184 110 185 Q114 187 119 187 L120 188.5 Q111 190 104 188Z",
          snowTint("#f2f3e6", "#b0bdd0"));
        trace("M137 186 Q142 183 146 185 L145 187 Q141 189 137 187Z",
          snowTint("#e6eced", "#a1afc5"));
      });
    }

    function acorn(x, y, rotation, size) {
      layer(() => {
        c.translate(x, y);
        c.rotate(rotation);
        c.scale(size, size);
        trace("M-2.1 -.8 Q-.9 -2 1.8 -1.4 C3.1 .4 1.4 2.8 -.3 3.4 Q-2.6 2.3 -2.1 -.8Z",
          timber(-1.8, -1, 2, 2.8, "#f5d28a", "#ce9358", "#a46149"), pigment("#8f6148"), .49);
        trace("M-2.55 -.7 Q-2.7 -2.2 -.7 -2.85 Q1.7 -3.1 2.4 -1.8 L2.55 -.6 Q.2 .35 -2.55 -.7Z",
          timber(-2, -2.7, 1, -.3, "#bd9b68", "#856b50", "#694d45"));
        line("M-.6 -2.6 l.4 -1.34", pigment("#80694d"), .65);
        line("M-1.15 .22 q-.3 1 .3 1.83", "rgba(255,230,165,.62)", .62);
      });
    }

    // 橡果形料窗掀起后，铜斗把烘好的种子送进窗下的编篓。
    function drawHarvestHatch() {
      layer(() => {
        c.translate(155, 151);
        c.transform(1, -.297, 0, 1, 0, 0);
        const frame = "M4 19 C3 6 12 -2 24 -3 C38 -4 48 4 48 18 L47 37 Q42 47 26 54 Q12 49 5 40Z";
        const mouth = "M8 19 C8 8 15 2 25 2 C35 1 43 8 43 18 L42 35 Q37 44 26 49 Q14 44 9 37Z";
        const lid = "M8 17 C8 7 15 2 25 1.4 C35 .8 43 7 43 17 L42 32 Q38 42 26 48 Q14 44 9 35Z";

        layer(() => {
          c.translate(1.8, 2.4);
          trace(frame, "rgba(51,30,39,.43)", "rgba(55,33,36,.21)", 2.6);
        });
        trace(frame, timber(8, -2, 43, 49, "#c09c71", "#8f654e", "#694840", "#543a40"),
          pigment("#563e3e"), 1.3);
        line("M5.7 20 C5.4 7.6 14 -.3 25 -.6 Q35 -1.1 41 4.5",
          "rgba(251,208,149,.50)", .98);
        inside(mouth, () => {
          trace(mouth, linear(13, 4, 38, 45, pigment("#372b33"), pigment("#594037"),
            mix(pigment("#785440"), "#b5774b", dark * operation)));
          for (const x of [13, 22, 31, 39]) {
            line(`M${x} 5 q-1 18 .65 40`, "rgba(28,23,34,.46)", 1.2);
            line(`M${x + 1.2} 8 l.7 34`, "rgba(234,168,111,.22)", .65);
          }
          trace(mouth, radial(25, 28, 23,
            `rgba(255,172,83,${operation * (.16 + .53 * dark) * flame})`, "rgba(244,119,55,0)"));
          trace("M14 11 Q24 8 36 11 L33 22 Q32 28 27 30 L24 30 Q19 27 17 22Z",
            timber(16, 10, 34, 28, "#e0b076", "#b87853", "#795044"), pigment("#623f3b"), 1);
          line("M15 12 Q24 10 35 12 M18 16 Q24 14 32 15",
            "rgba(255,225,169,.55)", .75);
          layer(() => {
            c.translate(26, 26);
            c.rotate(operation * (.7 * scoop - .11));
            trace("M-9 -4 Q-7 -6 -4 -3 Q1 .7 8 -1 L7 2 Q1 7 -7 3 L-9 1Z",
              timber(-6, -4, 5, 4, "#db9969", "#ad674e", "#704741"), pigment("#633d3b"), .8);
            line("M-7 -2 Q.9 3.7 7.3 .2", "rgba(255,216,150,.62)", .7);
            oval(-7.4, -.4, 1.7, 1.7, pigment("#d5ac75"), pigment("#745448"), .6);
          });
          trace("M9 37 Q26 42 42 35 L42 38 Q31 47 26 48 Q13 44 9 39Z",
            pigment("#9e6d50"));
        });
        trace(mouth, null, pigment("#463235"), 1.02);

        const drawer = operation * (3.6 + 1.5 * settle);
        const tilt = operation * (.035 * Math.sin(TAU * cycle) - .018 * settle);
        layer(() => {
          c.translate(drawer, operation * 1.4);
          c.translate(27, 46);
          c.rotate(tilt);
          c.translate(-27, -46);
          trace("M8 47 L13 47 L17 62 L13 64Z M42 46 L48 45 L45 59 L40 61Z",
            pigment("#795543"), pigment("#5b423d"), .65);
          trace("M6 46 C15 40 38 39 48 44 Q52 46 51 49 C40 55 19 56 7 50Z",
            timber(12, 42, 44, 53, "#c49a66", "#8c6247", "#59413c"), pigment("#65483c"), .96);
          trace("M10 47 Q25 41 47 45 Q48 47 45 48 Q28 53 12 50Z",
            pigment("#4d3937"));
          for (let i = 0; i < 5; i++) {
            acorn(15 + 6.2 * i, 47.2 - (i % 2) * 1.45,
              -.8 + .37 * i + .08 * operation * settle, .53 + .12 * (i % 3));
          }
          const basket = "M7 48 C17 52 38 51 51 47 Q50 54 46 59 C39 64 24 66 15 62 Q9 58 7 48Z";
          trace(basket, timber(11, 49, 45, 62, "#dcaa71", "#ad7b53", "#86573e", "#724c3f"),
            pigment("#63453d"), .96);
          inside(basket, () => {
            for (let i = 0; i < 5; i++) {
              const y = 49.8 + i * 2.65;
              line(`M8 ${y} Q27 ${y + 7} 50 ${y - 2.45}`, "rgba(94,53,34,.61)", .87);
              line(`M8 ${y + .8} Q27 ${y + 7.8} 50 ${y - 1.6}`, "rgba(255,216,151,.55)", .72);
              for (let j = 0; j < 9; j++) {
                const x = 11 + 4.65 * j + (i % 2) * 1.75;
                const k = (x - 10) / 41;
                const yy = y + 11.3 * k * (1 - k) - .8 * k;
                line(`M${x} ${yy - .9} q1.25 .9 .62 2.05`,
                  "rgba(110,69,46,.6)", .82);
              }
            }
            trace(basket, linear(11, 50, 49, 62, "rgba(255,223,158,.16)",
              "rgba(88,36,39,0)", "rgba(59,34,43,.37)"));
          });
          line("M7 47.9 C18 52 39 51.5 50 46.7", pigment("#b28255"), 2.35);
          line("M8 47.5 C20 51 39 50.2 49.5 46.5", "rgba(250,212,150,.63)", .71);
        });

        for (let i = 0; i < 4; i++) {
          const q = (cycle - .26 - .068 * i) / .32;
          if (q > 0 && q < 1) {
            const x = 23.5 + i * 1.57 + q * (5 + i * .81);
            const y = 27 + 22 * q * q;
            opacity(operation * ease(0, .18, q) * (1 - ease(.86, 1, q)), () => {
              acorn(x, y, i * .67 + q * 2.45, .61 + .06 * (i % 3));
            });
          }
        }

        layer(() => {
          const out = Math.sin(lidAngle);
          c.transform(1, 0, .43 * out, Math.cos(lidAngle) + .24 * out, 0, 0);
          trace(lid, timber(10, 3, 41, 44, "#a2bc89", "#6d9b77", "#478476", "#315d59"),
            pigment("#334f49"), 1.49);
          inside(lid, () => {
            trace("M6 18 Q10 1 25 0 Q41 -.8 45 17 Q27 25 6 18Z",
              timber(14, 3, 37, 23, "#d4a576", "#ad7f58", "#80584b"),
              pigment("#81594a"), .85);
            for (let row = 0; row < 3; row++) {
              for (let j = 0; j < 6; j++) {
                const x = 7 + j * 7.4 + (row % 2) * 3.6;
                const y = 6 + row * 5.2 + .008 * (x - 25) ** 2;
                line(`M${x} ${y} q3.2 5.3 7 0`, "rgba(98,62,48,.56)", .73);
                line(`M${x + 1.2} ${y + .25} q2.25 3.1 4.1 .2`, "rgba(255,218,160,.47)", .55);
              }
            }
            line("M24 21 Q22 34 26 46 M24 31 Q17 28 12 26 M24 37 Q34 33 39 28 M25 42 Q18 39 15 36",
              pigment("#3f6d60"), 1.17);
            line("M25 22 Q23.5 34 27 44 M24 34 Q33 31 38 27",
              "rgba(211,230,165,.48)", .75);
            flecks(9, 20, 33, 26, 20, 946, "rgba(224,230,177,.31)", "rgba(47,79,61,.22)");
            opacity(wet, () => {
              line("M11 20 Q13 29 17 33 M35 22 Q33 29 30 31",
                "rgba(220,241,219,.42)", .7);
            });
            opacity(wear, () => {
              line("M10 31 l2.3 5 1.7 .8 M33 41 l4.1 -3.8", "rgba(218,200,146,.64)", .72);
            });
          });
          line("M10 16 C11 7 16 4 25 3.6 Q34 2.9 39 9",
            "rgba(250,226,174,.63)", .85);
          trace("M23.9 39.8 q2.2 -2.3 4.4 -.55 l.2 2.3 q-2.1 2.4 -4.3 .45Z",
            pigment("#d8a975"), pigment("#72594b"), .67);
        });

        for (const x of [15, 34]) {
          trace(`M${x - 2.4} 1 q2.5 -1.5 5 -.1 l-.2 4.1 q-2.4 1 -4.6 -.1Z`,
            timber(x, 0, x + .7, 5, "#d9bd88", "#957353", "#655344"),
            pigment("#5d483f"), .68);
          oval(x, 2.1, .78, .71, pigment("#e7c791"));
        }
      });
    }

    function cubic(p0, p1, p2, p3, u) {
      const k = 1 - u;
      return k * k * k * p0 + 3 * k * k * u * p1 + 3 * k * u * u * p2 + u * u * u * p3;
    }

    function roofPoint(u, v) {
      const leftX = cubic(89, 103, 129, 153, v);
      const leftY = cubic(45, 63, 112, 145, v);
      const rightX = cubic(162, 186, 206, 232, v);
      const rightY = cubic(30, 44, 105, 117, v);
      return [lerp(leftX, rightX, u) + Math.sin(u * PI) * v,
        lerp(leftY, rightY, u) - 1.7 * Math.sin(u * PI) * Math.sin(v * PI * .8)];
    }

    function tiles() {
      if (memory.roofTiles) return memory.roofTiles;
      const result = [];
      const coord = (u, v) => roofPoint(u, v).map(n => n.toFixed(2)).join(" ");
      for (let row = 7; row >= 0; row--) {
        for (let col = -1; col <= 6; col++) {
          const id = 510 + row * 47 + col * 7;
          const u = (col + (row % 2) * .46) / 6 + (noise(id) - .5) * .017;
          const v = row / 8 - .042 + (noise(id + 1) - .5) * .014;
          const foot = (row + 1) / 8 + .049 + (noise(id + 2) - .5) * .025;
          const w = .163 + noise(id + 3) * .019;
          const p = (x, y) => coord(u + w * x, y);
          const shape = `M${p(.02, v)}
            Q${p(.58, v - .022)} ${p(.97, v)}
            C${p(1.02, v + .062)} ${p(1.03, foot - .043)} ${p(.93, foot - .024)}
            Q${p(.61, foot + .033)} ${p(.17, foot + .003)}
            Q${p(-.025, foot - .006)} ${p(.005, foot - .033)}
            Q${p(-.035, v + .048)} ${p(.02, v)}Z`;
          const lip = `M${p(.11, foot - .004)} Q${p(.56, foot + .021)} ${p(.91, foot - .023)}`;
          const ridge = `M${p(.27, v + .047)} Q${p(.25, v + .083)} ${p(.33, foot - .035)}`;
          const nick = `M${p(.65, foot - .002)} l.8 -.95 1.5 .14`;
          const start = roofPoint(u + .24 * w, v + .007);
          const end = roofPoint(u + .75 * w, foot);
          result.push({
            shape: path(shape), lip: path(lip), ridge: path(ridge), nick: path(nick),
            start, end, shade: Math.floor(noise(id + 4) * 5), marked: noise(id + 5)
          });
        }
      }
      memory.roofTiles = result;
      return result;
    }

    function drawRoof() {
      trace(roofPlane, timber(104, 39, 205, 142, "#d98a60", "#a85647", "#643a44"),
        pigment("#542f38"), 2.15);

      inside(roofPlane, () => {
        const tileColors = [
          ["#efae7b", "#cc7256", "#9a4e43"],
          ["#f7ba80", "#d17e58", "#ad5541"],
          ["#d88a66", "#b25e51", "#90443f"],
          ["#e9a276", "#c46a51", "#a75345"],
          ["#df9470", "#bf7060", "#914a45"]
        ];
        for (const tile of tiles()) {
          const [x, y] = tile.start;
          const [xx, yy] = tile.end;
          const [top, center, edge] = tileColors[tile.shade];
          trace(tile.shape, timber(x - 1, y, xx + 1, yy, top, center, edge, "#713d42"),
            "rgba(84,42,43,.64)", .67);
          line(tile.lip, `rgba(255,194,139,${.29 + .16 * light + .19 * wet})`, .75);
          if (tile.marked > .34) {
            line(tile.ridge, `rgba(255,218,171,${.13 + .13 * light + .2 * wet})`,
              .62 + .26 * wet);
          }
          if (tile.marked > .67 && wear > .14) {
            line(tile.nick, `rgba(251,206,165,${.62 * wear})`, .81);
          }
        }
        flecks(95, 33, 136, 107, 159, 1557, "rgba(255,229,185,.27)", "rgba(103,48,46,.18)");
        trace(roofPlane, radial(125, 63, 72, `rgba(255,211,152,${.21 * light})`,
          "rgba(255,201,152,0)"));
        trace(roofPlane, linear(210, 141, 179, 67, "rgba(85,38,53,.35)",
          "rgba(115,54,50,.08)", "rgba(99,44,50,0)"));

        opacity(wet * .76, () => {
          for (let i = 0; i < 13; i++) {
            const k = 312 + i * 9;
            const u = .06 + .89 * noise(k);
            const q = fract(t * (.63 + .17 * noise(k + 1)) + noise(k + 2));
            const v = .10 + .85 * q;
            const [x, y] = roofPoint(u, v);
            const [xx, yy] = roofPoint(u, v + .067);
            opacity(pulse(0, .43, 1, q), () => {
              line(`M${x} ${y} Q${lerp(x, xx, .44) - .35} ${lerp(y, yy, .55)} ${xx} ${yy}`,
                "rgba(227,220,218,.60)", .64);
              oval(xx, yy, .7, .5, "rgba(242,229,216,.60)");
            });
          }
        });
        opacity(wear * .81, () => {
          trace("M182 128 q6 -2 9 -4 q3 -2 7 -.2 q4 -1 6 -4 q3 -1 5 .5 l-2 3 q-13 7 -25 8Z",
            pigment("#787b55"));
          flecks(183, 121, 25, 9, 24, 1701, "rgba(207,213,145,.40)", "rgba(61,74,52,.33)");
        });

        const flueShadow = "M160 62 Q179 60 195 66 C206 72 218 85 224 96 Q209 97 193 89 L169 77Z";
        trace(flueShadow, linear(180, 64, 211, 94, "rgba(57,32,44,.59)",
          "rgba(60,33,46,.29)", "rgba(68,36,48,0)"));
      });

      trace("M151 141 C179 138 214 123 231 116 Q234 117 232 122 C212 132 179 146 153 149Z",
        timber(169, 135, 171, 149, "#c17855", "#945643", "#633b3d"),
        pigment("#6f4040"), 1.12);
      line("M154 143 Q188 136 230 119", "rgba(250,185,127,.57)", 1);
      line("M163 147 Q185 142 212 130", "rgba(68,39,45,.56)", .93);
      trace("M90 44 C113 39 138 33 157 29 Q164 27 168 33 L170 37 Q164 35 157 36 Q123 40 98 50Z",
        timber(109, 34, 114, 49, "#f6ba83", "#ce805e", "#a85c49", "#6e4143"),
        pigment("#88493f"), .96);
      for (let i = 0; i < 5; i++) {
        const x = 102 + 12.4 * i;
        const y = 42.2 - 2.71 * i;
        line(`M${x} ${y} q3 -.6 4 4`, "rgba(128,59,48,.61)", 1);
        line(`M${x + 1} ${y - .48} l5.3 -1.2`, "rgba(255,221,170,.54)", .85);
      }

      opacity(frost, () => {
        const drift = "M91 43 C112 38 136 33 157 28 Q165 25 175 35 C183 43 189 54 196 65 Q198 71 193 71 Q189 71 185 67 Q180 63 178 68 Q174 75 167 73 Q162 70 157 72 Q151 74 146 71 Q142 69 139 75 Q135 82 129 80 Q125 79 124 72 Q124 67 119 67 Q112 69 107 60 L99 50Z";
        trace(drift, null, "rgba(118,119,136,.29)", 2.2);
        trace(drift, linear(127, 33, 155, 80,
          snowTint("#fff7e7", "#c3c9d8"), snowTint("#f1f2ec", "#acb8cf"),
          snowTint("#d5e1e6", "#8899b7"), snowTint("#c3d3df", "#7384a2")));
        line("M102 44 Q131 38 153 32 Q167 28 175 38", "rgba(255,253,241,.79)", 1.15);
        inside(drift, () => {
          flecks(98, 30, 98, 48, 59, 1930, "rgba(255,254,250,.52)", "rgba(115,143,168,.24)");
          line("M135 56 q7 -8 15 -6 M170 52 q9 1 13 8 M126 70 q3 2 7 -.3",
            "rgba(126,155,177,.31)", .86);
        });
        trace("M191 130 Q198 125 202 126 Q208 127 213 122 Q218 119 222 120 Q226 117 231 116 Q231 119 228 121 Q217 127 208 129 Q204 131 202 130 Q197 133 193 133Z",
          linear(204, 119, 206, 134, snowTint("#eef0eb", "#b0bdd0"),
            snowTint("#bdcede", "#778da9")));
      });

      trace(fascia, timber(61, 77, 78, 143, "#e8ab77", "#c58a5c", "#98604a", "#794a42"),
        pigment("#59383b"), 2.05);
      inside(fascia, () => {
        trace("M20 137 Q36 138 48 117 C65 94 76 70 90 53 C106 81 126 127 145 139 Q157 150 170 140 L172 151 L17 157Z",
          timber(76, 71, 112, 149, "#b77b57", "#855344", "#603c3c"));
        line("M22 130 C37 128 46 106 59 89 C71 71 82 49 89 45 Q93 43 97 50 C116 80 132 117 151 132 Q160 141 167 139",
          "rgba(255,218,166,.71)", 1.22);
        line("M32 135 C48 128 69 80 88 55 Q90 52 92 56 C102 73 104 80 110 89",
          "rgba(250,190,132,.36)", .77);
        line("M113 94 C123 114 134 135 147 143 Q157 150 164 145",
          "rgba(235,161,110,.50)", .79);
        line("M36 131 q3 -4 6 -6 M64 93 q7 -8 10 -15 M138 138 q5 4 10 5",
          "rgba(85,47,44,.45)", .78);
        for (const [x, y] of [[28, 135], [157, 144]]) {
          oval(x, y, 2.5, 1.65, pigment("#a77759"), pigment("#69443d"), .75, -.23);
          oval(x - .2, y - .35, .83, .58, pigment("#e1ac7b"));
        }
      });
      opacity(frost * .91, () => {
        trace("M24 128 Q33 123 37 116 Q45 101 53 93 Q61 84 66 72 Q74 59 83 47 Q89 38 95 44 Q101 48 105 59 Q101 61 98 56 Q95 50 90 49 Q83 55 76 65 Q70 77 64 82 Q61 91 54 97 Q48 107 44 110 Q41 120 34 125 Q28 132 24 130Z",
          linear(67, 50, 46, 122, snowTint("#f9f7eb", "#becadc"),
            snowTint("#cddce4", "#8fa4be")));
        trace("M146 129 Q152 131 157 135 Q162 136 167 136 Q171 138 166 141 Q161 144 153 140Z",
          snowTint("#e7eeec", "#a0b2c9"));
      });

      opacity(wet * (1 - .69 * frost), () => {
        const drips = [[28, 139], [156, 149], [228, 123]];
        for (let i = 0; i < drips.length; i++) {
          const [x, y] = drips[i];
          const q = fract(t * (1.03 + .13 * i) + .39 * i);
          const fall = ease(.51, 1, q);
          opacity(1 - ease(.85, 1, q), () => {
            oval(x + fall * wind * 2.8, y + 1 + fall * 11,
              .65 + .21 * q, 1.03 + .83 * fall, "rgba(204,224,226,.66)");
            oval(x - .2 + fall * wind * 2.8, y + .7 + fall * 11,
              .28, .52, "rgba(253,240,218,.72)");
          });
        }
      });
    }

    function drawChimney() {
      const left = "M165 31 L186 36 L185 73 Q174 75 164 68Z";
      const right = "M186 36 L201 30 L199 67 Q192 72 185 73Z";
      trace("M158 69 Q167 66 179 68 L198 65 L203 68 Q199 74 185 77 Q169 77 158 72Z",
        timber(164, 66, 192, 76, "#a87c6a", "#745255", "#533842"),
        pigment("#69464a"), .93);
      trace(left, timber(166, 34, 187, 72, "#b59a8c", "#a07d76", "#755764"),
        pigment("#5a454d"), 1.19);
      trace(right, timber(186, 35, 201, 68, "#8f787b", "#765f6b", "#594a60"),
        pigment("#50444f"), 1.1);

      inside(left, () => {
        for (let i = 0; i < 4; i++) {
          const y = 36 + i * 9.2;
          trace(`M164 ${y + .65} Q175 ${y - .7} 188 ${y + 5.8} L187 ${y + 7.7} Q175 ${y + 3.4} 163 ${y + 2.1}Z`,
            "rgba(185,155,141,.45)");
          line(`M164 ${y} Q176 ${y + .1} 188 ${y + 5}`,
            "rgba(88,62,67,.62)", 1);
          const x = i % 2 === 0 ? 171.2 : 178;
          line(`M${x} ${y + 2} q-1.15 4 0 8.2`, "rgba(88,62,67,.57)", .93);
          line(`M${x + 1} ${y + 2.8} q-.65 2 0 5.7`, "rgba(230,198,166,.42)", .6);
        }
        trace(left, linear(168, 33, 169, 49, "rgba(46,33,43,.52)", "rgba(46,33,43,0)"));
        flecks(165, 36, 22, 38, 48, 2461, "rgba(255,224,186,.35)", "rgba(67,49,63,.31)");
      });
      inside(right, () => {
        for (let i = 0; i < 4; i++) {
          const y = 41.3 + i * 8.7;
          line(`M184 ${y} Q192 ${y - 1.3} 201 ${y - 6.7}`,
            "rgba(64,49,63,.62)", 1.12);
          line(`M186 ${y + .85} Q192 ${y - .5} 200 ${y - 5.7}`,
            "rgba(215,183,161,.32)", .66);
          const x = i % 2 === 0 ? 195 : 190;
          line(`M${x} ${y - 2} l-.25 6.4`, "rgba(64,49,63,.51)", .88);
        }
        flecks(185, 34, 16, 40, 26, 2304, "rgba(252,214,185,.26)", "rgba(54,38,55,.25)");
      });
      line("M165.5 40 L165 65 Q175 71 183 70", "rgba(239,198,160,.42)", .81);
      opacity(wear, () => {
        line("M179 50 l-2.7 3 .8 2.5 -2 2 M198 61 l-2.1 .9 -.35 2.6",
          "rgba(74,52,59,.63)", .76);
        trace("M163 69 Q164 65 167 66 Q171 64 172 68 Q177 67 179 71 Q177 74 173 73 L164 71Z",
          pigment("#787d57"));
        flecks(164, 67, 13, 5, 14, 2860, "rgba(221,219,142,.45)", "rgba(71,81,51,.42)");
      });

      const cap = "M160 29 Q160 26 165 25 L184 21 Q188 20 191 22 L203 26 Q207 27 206 31 L204 34 L187 40 Q184 41 180 39 L162 34Z";
      trace(cap, timber(163, 24, 198, 39, "#ceb09b", "#a18987", "#785e6c", "#584759"),
        pigment("#604a53"), 1.3);
      const capTop = "M161 28 Q161 26 166 25 L184 21 Q188 21 191 22 L204 27 Q207 28 203 30 L187 35 Q184 36 180 34 L163 31Z";
      trace(capTop, timber(166, 23, 202, 32, "#dfc1a4", "#ac9290", "#8d7280"));
      line("M162 29 Q171 32 184 35 Q188 36 204 29", "rgba(242,208,174,.67)", .94);
      line("M163 33 L183 38 Q186 39 202 33", "rgba(64,47,60,.49)", .7);
      opacity(frost, () => {
        trace("M160 28 Q159 24 164 23 Q173 21 179 21 Q183 18 189 20 Q194 21 196 23 Q204 23 205 27 Q204 30 200 30 Q197 33 194 31 Q188 31 184 33 Q178 32 176 30 Q167 32 160 28Z",
          linear(171, 20, 185, 34, snowTint("#fffbef", "#c7cfdf"),
            snowTint("#dee7ed", "#97abc5"), snowTint("#bacdda", "#7d91ac")));
        line("M163 25 Q171 22 179 22 M191 22 Q199 24 202 25",
          "rgba(255,254,243,.66)", .7);
      });
      oval(183.6, 27.3, 11.35, 3.3, pigment("#47343f"), pigment("#9d827f"), .78, -.088);
      oval(184, 26.9, 8.5, 1.94, mix(pigment("#352c38"), "#6f4345", dark * work),
        null, 0, -.08);
    }

    function drawSmoke() {
      const intensity = clamp(.89 * work + .13 * dark + .09 * frost * dark);
      opacity(intensity, () => {
        for (let i = 2; i >= 0; i--) {
          const q = fract(t / 2.86 + i / 3 + .17);
          const x = 184 + (7.8 + 14 * wind) * q
            + Math.sin(q * 7.5 + i * 1.23) * 2.9 * q;
          const y = 28 - (15.2 + 1.15 * cold + .68 * frost) * q;
          const w = 2.8 + (5.5 + .9 * wet) * q;
          const h = 1.2 + 1.26 * q;
          const mist = `M${x - w * .68} ${y + h * .76}
            C${x - w * 1.02} ${y - h * .66} ${x - w * .35} ${y - h * 1.26} ${x + w * .07} ${y - h * .88}
            C${x + w * .41} ${y - h * .7} ${x + w * .72} ${y - h * 1.1} ${x + w} ${y - h * .72}
            C${x + w * .78} ${y + h * .46} ${x + w * .31} ${y + h * .78} ${x - w * .06} ${y + h * .44}
            Q${x - w * .42} ${y + h * .12} ${x - w * .68} ${y + h * .76}Z`;
          opacity(ease(.045, .25, q) * (1 - ease(.41, .99, q)), () => {
            trace(mist, linear(x, y - h, x, y + h,
              mix("#f7ebd8", "#efc6a9", dark * (1 - q)),
              "rgba(195,195,199,.75)", "rgba(157,151,166,.23)"));
            line(`M${x - w * .59} ${y + h * .24} q${w * .19} ${-h} ${w * .57} ${-h * .61}
              t${w * .62} ${-h * .03}`, "rgba(255,244,223,.48)", .64);
          });
        }
      });
    }

    layer(() => {
      c.lineCap = "round";
      c.lineJoin = "round";
      drawWalls();
      drawFooting();
      drawOculus();
      drawDoor();
      drawFlowerWindow();
      drawHarvestHatch();
      drawRoof();
      drawChimney();
      drawSmoke();
    });
  }
});
