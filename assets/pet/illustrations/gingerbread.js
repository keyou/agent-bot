Kaka.define({
  type: "object",
  name: "姜饼小屋",
  use: "harvest",
  draw: (() => {
    const paths = new Map();
    const frontWall = `M 2 112 Q 2 106 8 99 L 60 49 Q 66 43 73 49
      L 129 101 Q 135 107 135 116 L 135 204 Q 135 214 127 214
      H 13 Q 2 214 2 203 Z`;
    const sideWall = `M 130 112 L 189 85 Q 195 82 195 90 V 180
      Q 195 186 188 189 L 132 213 Q 127 215 124 211 Z`;
    const roof = `M 62 36 L 118 11 Q 125 7 132 13 L 202 77
      Q 209 83 205 89 L 151 115 Q 145 118 140 114 L 62 46 Q 56 41 62 36 Z`;
    const gableIcing = `M -14 106 L 59 35 Q 66 29 73 35 L 147 105
      Q 153 111 147 116 Q 143 119 137 114 L 127 105
      C 127 112 122 116 117 112 C 113 109 115 101 111 93 L 95 78
      C 94 85 88 88 83 83 C 80 80 81 72 78 63 L 69 54 Q 66 51 63 54
      L 49 67 C 48 75 48 81 42 85 C 37 88 33 85 34 81 L 16 98
      C 15 107 10 115 4 116 Q -2 117 -3 110 L -8 115
      Q -14 120 -17 113 Q -19 110 -14 106 Z`;
    const sideIcing = `M 139 107 L 198 79 Q 204 76 207 81 Q 211 87 204 91
      L 201 93 C 201 99 198 103 194 103 Q 189 103 190 98 L 181 102
      C 181 109 177 114 172 114 Q 166 114 167 109 L 155 115
      Q 153 123 146 123 Q 138 123 138 116 Z`;
    const cane = `M -5 0 V -43 C -5 -54 1 -62 11 -62
      C 20 -62 25 -56 25 -47 C 25 -44 23 -42 20 -42
      C 17 -42 15 -44 15 -47 Q 15 -52 11 -52
      C 7 -52 5 -48 5 -43 V 0 Q 5 6 0 6 Q -5 6 -5 0 Z`;
    const heart = `M 31 59 C 27 57 12 47 10 37 C 8 26 21 20 31 30
      C 41 20 54 26 52 37 C 50 47 35 57 31 59 Z`;
    const jamb = `M -3 71 V 29 C -3 10 11 -2 31 -2 C 51 -2 65 10 65 29
      V 72 Q 65 82 55 82 H 7 Q -3 82 -3 71 Z`;
    const opening = `M 2 72 V 29 C 2 13 14 3 31 3 C 48 3 60 13 60 29
      V 72 Q 60 77 55 77 H 7 Q 2 77 2 72 Z`;
    const star = `M -3 -10 Q 0 -16 3 -10 L 5 -6 L 12 -5 Q 17 -4 13 0
      L 8 4 L 9 10 Q 10 15 6 13 L 0 10 L -6 13 Q -10 15 -9 10
      L -8 4 L -13 0 Q -17 -4 -12 -5 L -5 -6 Z`;

    function path(source) {
      if (!paths.has(source)) paths.set(source, new Path2D(source));
      return paths.get(source);
    }

    const clamp = value => Math.max(0, Math.min(1, value));
    const number = (value, fallback = 0) => Number.isFinite(value) ? value : fallback;

    function ease(from, to, value) {
      const u = clamp((value - from) / (to - from));
      return u * u * (3 - 2 * u);
    }

    function mix(from, to, amount) {
      const a = parseInt(from.slice(1), 16);
      const b = parseInt(to.slice(1), 16);
      const channel = shift => Math.round(
        ((a >> shift) & 255) * (1 - amount) + ((b >> shift) & 255) * amount
      );
      const rgb = channel(16) * 65536 + channel(8) * 256 + channel(0);
      return "#" + rgb.toString(16).padStart(6, "0");
    }

    function doorPanel(across, down, dx, dy) {
      const panel = new Path2D();
      const x = u => dx + across * u;
      const y = (u, v) => dy + down * u + v;
      panel.moveTo(x(2), y(2, 72));
      panel.lineTo(x(2), y(2, 29));
      panel.bezierCurveTo(x(2), y(2, 13), x(14), y(14, 3), x(31), y(31, 3));
      panel.bezierCurveTo(x(48), y(48, 3), x(60), y(60, 13), x(60), y(60, 29));
      panel.lineTo(x(60), y(60, 72));
      panel.quadraticCurveTo(x(60), y(60, 77), x(55), y(55, 77));
      panel.lineTo(x(7), y(7, 77));
      panel.quadraticCurveTo(x(2), y(2, 77), x(2), y(2, 72));
      panel.closePath();
      return panel;
    }

    return function draw(c, env, r, a) {
      const t = number(r.time);
      const phase = clamp(number(r.phase));
      const wear = clamp(number(r.wear));
      const patina = r.stage === "worn" ? 0.73 + 0.25 * Math.max(phase, wear)
        : r.stage === "used" ? 0.31 + 0.23 * Math.max(phase, wear) : 0.13 * wear;
      const rain = env.rain || env.sky === "rain";
      const snow = env.snow || env.sky === "snow";
      const wind = clamp(number(env.wind));
      const night = !!env.night;
      const dusk = night ? 0.78 : rain ? 0.29 : snow ? 0.18 : env.sky === "cloud" ? 0.12 : 0;
      const tone = (day, dim) => mix(day, dim, dusk);
      const crust = tone("#6e3828", "#653d37");
      const sugarEdge = tone("#9e6850", "#805b53");
      const lamp = clamp(0.58 + (night ? 0.24 : 0) + (env.hover ? 0.06 : 0)
        + 0.046 * Math.sin(t * 3.4) + 0.026 * Math.sin(t * 7.3 + 0.6));

      const period = 3.24;
      const cycle = time => ((time % period) + period) % period;
      const using = r.action === "use";
      let beat = cycle(t);
      let sinceStop = 1;
      if (a && a.state) {
        let motion = a.state.gingerbreadHatch;
        if (!motion || t < motion.last) {
          motion = { active: false, start: t, stop: t - 1, held: 0, last: t };
          a.state.gingerbreadHatch = motion;
        }
        if (using !== motion.active) {
          if (using) {
            motion.start = t;
          } else {
            motion.held = cycle(t - motion.start);
            motion.stop = t;
          }
          motion.active = using;
        }
        beat = using ? cycle(t - motion.start) : motion.held;
        sinceStop = Math.max(0, t - motion.stop);
        motion.last = t;
      }

      const doorRelease = using ? 1 : 1 - ease(0.16, 0.55, sinceStop);
      const shelfRelease = using ? 1 : 1 - ease(0, 0.22, sinceStop);
      const open = ease(0.15, 0.75, beat) * (1 - ease(2.13, 2.72, beat));
      const hingeSpring = 0.05 * ease(0.58, 0.77, beat) * (1 - ease(0.8, 1.16, beat))
        * Math.sin((beat - 0.61) * 19);
      const rebound = 0.077 * ease(2.72, 2.79, beat) * (1 - ease(2.81, 3.02, beat));
      const angle = Math.max(0, (1.52 * open + hingeSpring + rebound) * doorRelease);
      const latch = ease(0.02, 0.14, beat) * (1 - ease(0.34, 0.53, beat)) * doorRelease;
      const serve = ease(0.73, 1.21, beat) * (1 - ease(1.81, 2.12, beat)) * shelfRelease;
      const cookieSettle = 2.8 * ease(0.98, 1.17, beat) * (1 - ease(1.21, 1.55, beat))
        * Math.sin((beat - 1.03) * 14) * shelfRelease;

      function paint(shape, fill, stroke = null, width = 2.4) {
        const p = typeof shape === "string" ? path(shape) : shape;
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

      function linear(x1, y1, x2, y2, ...colors) {
        const gradient = c.createLinearGradient(x1, y1, x2, y2);
        colors.forEach((color, i) => gradient.addColorStop(i / (colors.length - 1), color));
        return gradient;
      }

      function radial(x, y, radius, center, rim) {
        const gradient = c.createRadialGradient(x, y, 0, x, y, radius);
        gradient.addColorStop(0, center);
        gradient.addColorStop(1, rim);
        return gradient;
      }

      function oval(x, y, rx, ry, fill, rotation = 0) {
        const p = new Path2D();
        p.ellipse(x, y, rx, ry, rotation, 0, Math.PI * 2);
        paint(p, fill);
      }

      function candy(x, mirror) {
        c.save();
        c.translate(x, 198);
        c.scale(mirror, 1);
        c.save();
        c.translate(1.4 * mirror, 2.3);
        paint(cane, "#66312651", "#66312634", 3.5);
        c.restore();

        paint(cane, linear(-5 * mirror, -40, 6 * mirror, -37,
          tone("#fffbeb", "#fff0d8"), tone("#f6dec3", "#d8b299"),
          tone("#cda18b", "#aa776c")), tone("#783b32", "#673c39"), 2.8);
        c.save();
        c.clip(path(cane));
        paint(`M -8 -5 L 8 -14 V -6 L -8 3 Z
          M -8 -22 L 8 -31 V -23 L -8 -14 Z
          M -8 -40 L 8 -49 V -41 L -8 -32 Z
          M -2 -64 L 6 -65 L 12 -50 L 5 -49 Z
          M 17 -63 L 24 -58 L 14 -47 L 9 -52 Z
          M 16 -47 L 27 -50 V -43 L 16 -39 Z`,
          linear(-6 * mirror, -39, 24 * mirror, -31,
            tone("#e66a5e", "#c95b54"), tone("#c63d40", "#a9363c"),
            tone("#a6323b", "#882e39")));
        paint("M -2 -44 Q -2 -53 4 -56 M -2 -34 V -12",
          null, tone("#fffafa8a".slice(0, 7), "#ffe6ce") + "89", 1.65);
        c.restore();
        paint(cane, null, tone("#783b32", "#673c39"), 2.65);
        c.restore();
      }

      c.save();
      c.lineCap = "round";
      c.lineJoin = "round";
      c.transform(1, 0.058, 0, 1, 36, 0);

      paint(sideWall, linear(141, 109, 195, 194,
        tone("#ca824b", "#9e654a"), tone("#b7693f", "#89503e"),
        tone("#925039", "#6e4139")), crust, 4.4);
      c.save();
      c.clip(path(sideWall));
      paint(`M 133 193 Q 154 192 193 169 L 197 189 L 132 216 Z`,
        linear(162, 182, 166, 210, "#69392a00", "#69362d70"));
      paint("M 191 107 V 174 Q 191 181 185 184 L 145 203",
        null, tone("#e9a96d", "#c5876f") + "9a", 2.15);
      c.restore();

      paint(frontWall, linear(15, 65, 126, 218,
        tone("#f4bc80", "#cb916b"), tone("#dc9156", "#af704e"),
        tone("#bc6e40", "#8b513d")), crust, 4.45);
      c.save();
      c.clip(path(frontWall));
      paint(frontWall, radial(38, 111, 116, tone("#ffe8af", "#ffc692") + "80", "#ffdc9b00"));
      paint(`M 2 104 L 65 41 L 136 107 V 124 L 66 65 L 0 123 Z`, "#86462e45");
      paint(`M 0 195 Q 4 205 15 206 H 120 Q 130 205 136 199 V 217 H 0 Z`,
        linear(0, 196, 0, 217, "#7b3b2a00", "#74382b82"));
      paint("M 7 124 V 189 M 13 208 Q 27 210 47 209 M 89 210 H 122",
        null, tone("#ffce91", "#dfac82") + "a5", 2.05);
      c.globalAlpha *= 0.35 + 0.62 * patina;
      oval(28, 119, 2.2, 1.65, "#a45b3d", -0.36);
      oval(104, 127, 1.7, 1.35, "#99553b", 0.23);
      oval(56, 113, 1.55, 1.15, "#aa6241");
      paint("M 46 207 Q 51 209 57 208 M 26 120 L 28 121",
        null, "#ffdbab", 1.8);
      c.restore();
      paint("M 134 122 V 199", null, tone("#a35e3b", "#805144"), 2.5);

      c.save();
      c.transform(1, -0.4667, 0, 1, 135, 117);
      const windowFrame = `M 12 54 V 37 C 12 25 19 17 30 17 C 41 17 48 25 48 37
        V 55 Q 48 64 40 64 H 20 Q 12 64 12 54 Z`;
      const glass = `M 17 54 V 37 C 17 28 22 22 30 22 C 38 22 43 28 43 37
        V 54 Q 43 59 39 59 H 21 Q 17 59 17 54 Z`;
      paint(windowFrame, linear(16, 19, 42, 64,
        tone("#e6f6ce", "#cad5b2"), tone("#9ed9b2", "#8bb399"),
        tone("#52a286", "#507e70")), tone("#694331", "#65433c"), 3.1);
      paint(glass, linear(24, 24, 36, 58,
        tone("#4b9e83", "#2d7664"), tone("#78c4a0", "#559f80"),
        mix("#83b287", "#ffd183", lamp)), "#386b57", 1.9);
      c.save();
      c.clip(path(glass));
      paint(glass, radial(29, 53, 21, mix("#d9edaa", "#ffe5a3", lamp) + "f5", "#ffdb8900"));
      paint("M 29 23 V 59 M 17 41 H 43", null,
        tone("#e4f3cd", "#c5dec0"), 2.65);
      paint("M 21 35 Q 22 29 26 28", null, "#fcfff0c7", 1.95);
      c.restore();
      paint("M 16 33 Q 19 24 25 22 M 31 62 H 39 Q 45 62 46 56",
        null, tone("#f6ffdd", "#c2e9d1") + "a5", 1.7);
      c.restore();

      candy(14, 1);
      candy(120, -1);

      c.save();
      c.translate(36, 123);
      paint(jamb, linear(3, 5, 58, 82,
        tone("#b8794d", "#9b664a"), tone("#905035", "#754436"),
        tone("#bd754b", "#935b46")), crust, 3.35);
      paint(opening, linear(18, 4, 41, 78, "#623127", "#4e2b27", "#ad633c"), "#6a392b", 2.7);
      c.save();
      c.clip(path(opening));
      paint(opening, radial(35, 49, 46, mix("#d9874d", "#ffc57d", lamp) + "e6", "#d77b3900"));
      paint(`M 3 29 Q 4 11 25 5 Q 13 12 12 30 V 63 L 23 72 L 2 77 Z`,
        linear(2, 28, 18, 31, "#542923a8", "#713b2858"));
      paint(`M 10 69 Q 30 65 54 65 L 61 78 H 4 Z`,
        linear(20, 63, 23, 78, "#d68c4d", "#975135"));
      paint("M 43 12 Q 54 18 55 32 V 53", null, "#f9b97774", 2.3);
      c.restore();

      if (serve > 0.001) {
        const left = 14 - 10 * serve;
        const right = 54 - 10 * serve;
        const lip = 65 + 15 * serve;
        const shelf = new Path2D(`M 18 58 Q 20 56 24 56 H 50 Q 54 56 55 60
          L ${right + 1} ${lip - 5} Q ${right + 1} ${lip} ${right - 5} ${lip}
          H ${left + 5} Q ${left} ${lip} ${left} ${lip - 4} Z`);
        c.save();
        c.globalAlpha *= ease(0, 0.2, serve);
        c.save();
        c.translate(0, 3.4);
        paint(shelf, "#b46a3d", "#77402f", 2.7);
        c.restore();
        paint(shelf, linear(17, 57, 43, lip, "#edb477", "#d58a51", "#f2b571"), "#874630", 2.4);
        paint(new Path2D(`M ${left + 6} ${lip - 2.8} H ${right - 6}`), null, "#ffe2abbd", 1.6);

        c.save();
        c.globalAlpha *= ease(0.17, 0.47, serve);
        c.translate(34 - 10 * serve, 61 + 5.5 * serve - cookieSettle);
        c.rotate(-0.13 + 0.045 * cookieSettle);
        oval(1, 7, 13, 4.7, "#78402a62");
        c.scale(1, 0.82);
        c.save();
        c.translate(0.7, 2.8);
        paint(star, "#c4793a", "#904a2e", 2.4);
        c.restore();
        paint(star, linear(-7, -10, 8, 13, "#fff0bd", "#ffd080", "#eaa55a"), "#a45a35", 2.25);
        paint("M -10 -2 L -5 -3 Q -3 -4 0 -11", null, "#fff9dd", 1.8);
        c.restore();
        c.restore();
      }

      const across = Math.cos(angle) - 0.57 * Math.sin(angle);
      const down = 0.31 * Math.sin(angle);
      const depthX = 5 * (Math.sin(angle) + 0.57 * Math.cos(angle));
      const depthY = -1.55 * Math.cos(angle);
      const edge = tone("#8c4d33", "#76463b");
      const back = across < 0;
      const faceX = back ? depthX : 0;
      const faceY = back ? depthY : 0;

      for (let i = 0; i <= 4; i++) {
        const depth = i / 4;
        paint(doorPanel(across, down, depth * depthX, depth * depthY), edge, edge, 2.35);
      }

      const face = doorPanel(across, down, faceX, faceY);
      paint(face, back
        ? linear(-26, 14, 5, 79, tone("#df9d65", "#be825b"), tone("#ad633b", "#8e533c"))
        : linear(4, 8, 55, 78, tone("#efaf6c", "#c38b62"), tone("#d08649", "#a86a47"),
          tone("#b96739", "#884c37")), crust, 2.85);

      if (Math.abs(across) > 0.055) {
        c.save();
        c.clip(face);
        c.translate(faceX, faceY);
        c.transform(across, down, 0, 1, 0, 0);
        paint("M 7 29 C 8 16 17 9 29 8 M 11 72 H 50",
          null, tone("#ffd491", "#e1a777") + "b1", 2.05);

        if (back) {
          paint(heart, null, tone("#9c5638", "#7e493a"), 2.7);
          paint("M 32 61 Q 42 55 47 49", null, "#ffd4919b", 1.7);
        } else {
          c.save();
          c.translate(31, 40 - 3.6 * latch);
          c.rotate(-0.095 * latch);
          c.translate(-31, -40);
          c.save();
          c.translate(0.8, 2.6);
          paint(heart, "#7c3b3068");
          c.restore();
          paint(heart, linear(18, 24, 41, 62,
            tone("#fffbed", "#fff0d8"), tone("#ffebcb", "#eac8a9"),
            tone("#e2ae96", "#bd8e7d")), sugarEdge, 2.2);
          paint("M 14 33 Q 17 26 24 28 M 35 31 Q 40 26 45 29",
            null, "#fffdf0d9", 1.85);
          c.restore();
        }
        c.restore();
      }

      for (const y of [31, 60]) {
        c.save();
        c.translate(1.4, y);
        paint("M -3 -4 Q -3 -6 0 -6 Q 3 -6 3 -3 V 4 Q 3 6 0 6 Q -3 6 -3 4 Z",
          linear(-3, 0, 3, 1, tone("#e4a26a", "#b88260"), tone("#ad6442", "#8b5541")),
          crust, 1.9);
        c.restore();
      }
      c.restore();

      const roofBend = 0.009 * wind * Math.sin(t * 2.8)
        + 0.011 * doorRelease * ease(2.65, 2.75, beat) * (1 - ease(2.76, 3.04, beat))
        * Math.sin((beat - 2.66) * 23);
      c.save();
      c.transform(1, 0, roofBend, 1 + roofBend * 0.48, -113 * roofBend, -54.24 * roofBend);
      paint(roof, linear(87, 22, 163, 110,
        tone("#eab37c", "#b9805c"), tone("#d18851", "#a16347"),
        tone("#ac5c3a", "#78473a")), crust, 4.5);

      c.save();
      c.clip(path(roof));
      paint(roof, radial(106, 34, 80, tone("#ffe2a7", "#efb482") + "6b", "#ffcf8900"));
      paint("M 74 35 L 119 15 Q 125 12 130 17 L 193 75",
        null, tone("#ffdf9f", "#e1a987") + "c1", 2.45);
      paint("M 100 70 Q 123 58 159 43", null, tone("#a95836", "#7d493b") + "62", 2.3);
      paint("M 103 72 Q 126 61 150 50", null, tone("#ffd18d", "#dca47e") + "93", 1.7);
      c.save();
      c.globalAlpha *= patina * 0.72;
      paint("M 170 65 Q 173 65 177 69 M 182 71 L 185 74", null, "#ffe2b6", 1.8);
      c.restore();

      if (snow) {
        paint(`M 58 34 L 119 7 Q 127 4 135 12 L 161 36
          C 168 43 164 48 157 45 C 151 42 149 37 144 38
          C 139 39 143 46 136 48 C 129 50 124 43 118 44
          C 111 45 115 54 107 55 Q 102 56 97 54 Q 91 52 85 57 Z`,
          linear(109, 13, 127, 52, tone("#fffdf5", "#f5ece4"),
            tone("#f4f2ed", "#dfd4d4"), tone("#cabfc3", "#b5a4ad")), "#ad9290", 2.1);
        paint("M 87 31 L 120 15 Q 125 13 129 17", null, "#fffef8d9", 2.2);
      } else if (rain) {
        paint(roof, linear(105, 20, 162, 79, "#fff6df32", "#ffedcc00", "#e0c6b54b"));
        for (let i = 0; i < 3; i++) {
          const u = ((t * (0.34 + i * 0.05) + i * 0.37) % 1 + 1) % 1;
          const x = 88 + i * 14 + u * 42;
          const y = 35 - i * 6 + u * 40;
          c.save();
          c.globalAlpha *= Math.sin(Math.PI * u) * 0.8;
          oval(x, y, 5, 1.38, "#fff7e6c7", 0.73);
          c.restore();
        }
      }
      c.restore();

      paint(sideIcing, linear(163, 86, 177, 121,
        tone("#fff6de", "#eee0cb"), tone("#f4dfc4", "#d8baa3"),
        tone("#d2a289", "#ab8278")), sugarEdge, 3.3);
      paint("M 158 105 Q 179 96 200 85", null, "#fffdf0c5", 2.15);
      paint(gableIcing, linear(44, 41, 91, 122,
        tone("#fffdf1", "#fcf0db"), tone("#fff0d6", "#e8cfb8"),
        tone("#e0af94", "#bc8f7f")), sugarEdge, 3.7);
      paint("M -10 108 L 60 40 Q 66 35 72 41 L 139 105",
        null, tone("#fffef7", "#fff4e1"), 2.25);
      paint("M 5 111 Q 9 110 12 104 M 118 108 Q 121 111 123 108",
        null, tone("#fff7df", "#f5dbc5") + "b7", 1.55);

      if (rain && !snow) {
        for (const [x, y, offset] of [[4, 115, 0.31], [173, 112.5, 0.77]]) {
          const u = 0.5 + 0.5 * Math.sin(t * 3.5 + offset * 7);
          const height = 2.7 + 4.1 * u;
          const sway = wind * Math.sin(t * 3.2 + offset);
          c.save();
          c.translate(x, y);
          paint(new Path2D(`M -1.1 -0.6 C -1.2 1 ${sway - 3} ${height - 1}
            ${sway - 1.1} ${height} C ${sway + 1} ${height + 1.3}
            ${sway + 3} ${height - 1.2} 1.1 -0.6 Z`),
            linear(-2, 0, 2, height, "#fef6dc99", "#acd1cbdd", "#648a8599"),
            "#7f918784", 1.1);
          c.restore();
        }
      }
      c.restore();
      c.restore();
    };
  })()
});