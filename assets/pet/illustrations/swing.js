Kaka.define({
  name: "牧草晾架",
  type: "object",
  use: "harvest",
  draw: (() => {
    const path = (d) => new Path2D(d);
    const tau = 2 * Math.PI;
    const beamAngle = Math.atan2(16, 155);
    const beamX = Math.cos(beamAngle);
    const beamY = Math.sin(beamAngle);

    const rearLeg = path(`M49 31 C55 28 59 30 61 37
      L94.5 169 C96.5 176 96 179 91 181 L85 183
      C80 184.5 77 182 76 177 L43.8 43 C42.3 37 44 33 49 31 Z`);
    const rearBevel = path(`M55 31 C59 32 61 36 63 43 L98 174
      L93 182 L87 183 C88.8 179.7 88.2 175.7 87 171 L52 33 Z`);
    const frontLeg = path(`M53 31 C59 31 64 36 63 42
      L39 199 C38 205.5 35 208.5 29 208.5 L24 208
      C18 207.5 17 204 18 198.5 L41.4 40 C42.4 34 47 30.7 53 31 Z`);
    const frontBevel = path(`M56 34 C61 36 62 41 60.5 49
      L37.5 196 C36.4 202.5 34.8 206 29 208.5 L42 211 L69 37 Z`);
    const brace = path(`M37 153 C39 150 43 149 47 147 L78 133
      C82.5 131 86.8 132 88.4 136 L90 140
      C91.4 144 87.4 146.8 84 148.2 L46 165.8 C41 168 37.6 167 36.5 163 Z`);
    const braceSnow = path(`M52 144.4 C57 141.1 64.5 139.1 69 136.3
      C73 134.7 76.2 131.2 80.2 131.9 C82.9 132.2 83.2 134.2 80.8 135.6
      C73 138.8 65 142.2 55 146.6 C51.8 147.5 50.1 146 52 144.4 Z`);

    const rail = path(`M3 -12 C37 -12.8 110 -12.8 155 -12.3
      C166 -12.2 168 11.9 155 12.3 C112 13.2 38 13.2 3 12.4
      C-8 12.1 -8.2 -11.3 3 -12 Z`);
    const railTop = path(`M-4 -6 C0 -13 17 -13.8 54 -13.6 L151 -13.6
      C155 -13.4 157 -10 154 -7.6 C119 -6.3 80 -7.6 46 -6.5
      C25 -6 8 -4.7 2 -3.1 C-1 -2.6 -4 -3.6 -4 -6 Z`);
    const railSnow = path(`M8 -11.7 C10 -16.2 19 -17.2 30 -16.3
      C38 -15.7 47 -18.1 58 -17.5 C70 -17 75 -15 88 -16.4
      C102 -17.9 110 -16.3 119 -16 C129 -15.6 139 -17.1 143 -13.5
      C146 -10.2 142 -8.7 137 -8.5 C126 -8.2 120 -9.8 110 -8.7
      C99 -7.4 94 -9.9 83 -8.5 C73 -7.3 65 -9.1 55 -8.3
      C46 -7.3 40 -9.6 31 -8.6 C18 -7.2 5 -7 8 -11.7 Z`);
    const hanger = path(`M-6 -11 C-4 -14 3 -14.1 6 -11.1
      C7.3 -9.6 6 -5.7 6.5 -1.4 C7 3.8 5 7.2 0.3 7.4
      C-4.3 7.6 -6.8 5 -6.2 0.4 C-5.7 -3.9 -7.3 -8.4 -6 -11 Z`);
    const handle = path(`M-3.5 -4.3 C-0.6 -6.6 3 -4.2 6 -4.6
      C10 -5.1 13 -8.1 17.7 -7.2 C22.4 -6.4 24.4 -1.6 22.2 2.1
      C19.6 6.8 14.8 7.5 10.5 5.5 C7.2 3.7 3.7 4.1 0.5 4.9
      C-4.7 6.2 -6.8 -1 -3.5 -4.3 Z`);

    const tuft = [
      ["M", -9, 3], ["C", -5, 0, 5, 0, 8, 4],
      ["C", 8, 13, 7, 20, 11, 28], ["C", 16, 38, 23, 53, 24, 69],
      ["C", 26, 87, 23, 101, 17, 108], ["C", 14, 111, 10, 109, 8, 106],
      ["C", 6, 115, 1, 118, -4, 115], ["C", -8, 113, -9, 109, -10, 105],
      ["C", -14, 110, -20, 107, -23, 101], ["C", -29, 87, -24, 64, -22, 54],
      ["C", -19, 40, -12, 32, -10, 23], ["C", -8, 17, -11, 8, -9, 3], ["Z"]
    ];
    const leftBlade = [
      ["M", -7, 23], ["C", -5, 34, -14, 51, -13, 67],
      ["C", -13, 83, -11, 95, -10, 104], ["C", -13, 109, -19, 107, -22, 102],
      ["C", -29, 88, -24, 67, -21, 55], ["C", -17, 42, -12, 31, -7, 23], ["Z"]
    ];
    const rightBlade = [
      ["M", 4, 22], ["C", 10, 29, 20, 43, 23, 59],
      ["C", 27, 77, 24, 98, 18, 107], ["C", 15, 111, 10, 110, 7, 104],
      ["C", 9, 88, 9, 71, 6, 58], ["C", 3, 44, 2, 33, 4, 22], ["Z"]
    ];
    const middleBlade = [
      ["M", -3, 22], ["C", 2, 31, 9, 40, 11, 54],
      ["C", 16, 74, 14, 96, 8, 110], ["C", 5, 117, -1, 119, -6, 113],
      ["C", -13, 104, -15, 85, -13, 66], ["C", -13, 50, -9, 33, -3, 22], ["Z"]
    ];
    const fold = [
      ["M", -3, 28], ["C", -5, 42, -9, 57, -8, 76],
      ["C", -8, 90, -5, 103, -1, 113], ["C", -7, 111, -11, 100, -12, 88],
      ["C", -14, 69, -11, 45, -3, 28], ["Z"]
    ];
    const band = path(`M-11 15 C-5 13.3 4 13.5 10.5 15
      C13 15.7 13.8 18.5 13 22 L12.2 24.6
      C15.4 25.5 16.1 28.3 14 30 C12.6 31 10 29.4 7 27
      C1 28.7 -6 27.7 -11 26 C-13.6 25 -14.3 17 -11 15 Z`);
    const bundles = [
      { slot: 30, width: 0.89, length: 0.91, color: -0.065, lag: 0.18 },
      { slot: 75, width: -0.98, length: 1.05, color: 0.055, lag: 0.83 },
      { slot: 120, width: 0.86, length: 0.97, color: 0.15, lag: 1.42 }
    ];

    const finite = (value, fallback = 0) => Number.isFinite(value) ? value : fallback;
    const clamp = (value) => Math.max(0, Math.min(1, value));
    const smooth = (value) => value * value * (3 - 2 * value);

    function mix(from, to, fraction) {
      const u = clamp(fraction);
      const start = parseInt(from.slice(1), 16);
      const end = parseInt(to.slice(1), 16);
      let result = 0;
      for (let shift = 16; shift >= 0; shift -= 8) {
        const a = (start >> shift) & 255;
        const b = (end >> shift) & 255;
        result |= Math.round(a + (b - a) * u) << shift;
      }
      return "#" + result.toString(16).padStart(6, "0");
    }

    function linear(c, x1, y1, x2, y2, stops) {
      const gradient = c.createLinearGradient(x1, y1, x2, y2);
      for (const [offset, color] of stops) gradient.addColorStop(offset, color);
      return gradient;
    }

    function paint(c, shape, fill, edge, width = 2.4) {
      if (fill) {
        c.fillStyle = fill;
        c.fill(shape);
      }
      if (edge) {
        c.lineWidth = width;
        c.strokeStyle = edge;
        c.stroke(shape);
      }
    }

    function line(c, d, color, width) {
      paint(c, path(d), null, color, width);
    }

    function oval(c, x, y, rx, ry, fill, edge, width, angle = 0) {
      const shape = new Path2D();
      shape.ellipse(x, y, rx, ry, angle, 0, tau);
      paint(c, shape, fill, edge, width);
    }

    function bentPath(commands, bend) {
      const shape = new Path2D();
      const xAt = (x, y) => x + bend * (y / 112) ** 2;
      for (const [op, x1, y1, x2, y2, x3, y3] of commands) {
        if (op === "M") shape.moveTo(xAt(x1, y1), y1);
        if (op === "C") shape.bezierCurveTo(xAt(x1, y1), y1, xAt(x2, y2), y2, xAt(x3, y3), y3);
        if (op === "Z") shape.closePath();
      }
      return shape;
    }

    function dew(c, x, y, radius, night) {
      const glass = c.createRadialGradient(
        x - radius * 0.33, y - radius * 0.55, 0,
        x, y, radius * 1.5
      );
      glass.addColorStop(0, night ? "#ecefe4db" : "#fff9e5ed");
      glass.addColorStop(0.4, "#a9d3bf60");
      glass.addColorStop(0.78, "#5f8a7660");
      glass.addColorStop(1, "#dae8cb9e");
      oval(c, x, y, radius, radius * 1.13, glass, "#57463562", 0.85, 0.19);
      oval(c, x - radius * 0.27, y - radius * 0.42, radius * 0.28, radius * 0.19,
        "#fff9e5df", null, 0, -0.38);
    }

    return function draw(c, env = {}, r = {}, a) {
      const stage = r.stage === "used" || r.stage === "worn" ? r.stage : "new";
      const phase = smooth(clamp(finite(r.phase)));
      const time = finite(r.time);
      const t = time % (tau * 100);
      const wind = clamp(finite(env.wind));
      const snowy = env.snow || env.sky === "snow";
      const wet = !snowy && (env.rain || env.sky === "rain");
      const night = !!env.night;
      const sunny = !night && !wet && !snowy && (env.sun || env.sky === "sun" || !env.sky);
      const using = r.action === "use" ? 1 : 0;
      const wear = Math.max(clamp(finite(r.wear)) * 0.86,
        stage === "worn" ? 0.56 + phase * 0.38 : stage === "used" ? 0.07 + phase * 0.34 : 0);
      const ripeness = stage === "new" ? 0.07 + 0.26 * phase
        : stage === "used" ? 0.33 + 0.51 * phase : 0.84 + 0.14 * phase;
      let activity = using;
      let curing = 0;

      if (a && a.state) {
        let motion = a.state.hayRack;
        if (!motion || motion.stage !== stage || time < motion.time) {
          motion = { stage, time, activity: using, exposure: 0 };
          a.state.hayRack = motion;
        }
        const elapsed = Math.min(0.12, Math.max(0, time - motion.time));
        const dryingRate = wet ? 0.06 : snowy ? 0.08 : night ? 0.21 : sunny ? 1 : 0.58;
        motion.activity += (using - motion.activity) * (1 - Math.exp(-7 * elapsed));
        motion.exposure = Math.min(40, motion.exposure + elapsed * motion.activity * dryingRate);
        motion.time = time;
        activity = motion.activity;
        curing = 0.75 * (1 - Math.exp(-motion.exposure / 9));
      }

      const gust = 0.68 * Math.sin(t * 1.31 + 0.4) + 0.32 * Math.sin(t * 2.43 - 0.9);
      const crank = (0.54 * activity + 0.026 * wind) * Math.sin(t * 1.48 + 0.55);
      const woodEdge = night ? "#634331" : "#674129";
      const rearEdge = night ? "#60443b" : "#634532";
      const rustEdge = night ? "#663d39" : "#703931";

      function lit(color, dampShade, dampness) {
        const base = wet ? mix(color, dampShade, dampness) : color;
        return night ? mix(base, "#514651", 0.27) : base;
      }

      const wood = (color) => lit(mix(color, "#b98260", wear * 0.15), "#785139", 0.12);
      const rust = (color) => lit(mix(color, "#a76f59", wear * 0.18), "#702e2a", 0.16);
      const ice = (color) => night ? mix(color, "#757286", 0.23) : color;
      const rim = sunny ? "#fff1c3bd" : night ? "#f0dfc3a1" : "#ffe7be98";

      function drawAFrame(dx, dy, front) {
        c.save();
        c.translate(dx, dy);
        if (!front) {
          paint(c, rearLeg, linear(c, 57, 114, 84, 107, [
            [0, wood("#dbac73")], [0.41, wood("#c08a56")], [1, wood("#926045")]
          ]), rearEdge, 4.25);
          c.save();
          c.clip(rearLeg);
          paint(c, rearBevel, wood("#9a654a"));
          paint(c, path(`M42 40 L69 34 L78 71 L50 79 Z`),
            linear(c, 54, 43, 63, 76, [[0, "#6039258c"], [1, "#60392500"]]));
          line(c, "M49 48 C55 78 72 139 80 166 Q81 174 85 178", "#ffe0b273", 2.15);
          line(c, "M89 152 L93 170 Q94 176 91 178", "#edb99a8c", 1.5);
          c.restore();

          paint(c, brace, linear(c, 57, 138, 65, 157, [
            [0, wood("#efd09a")], [0.47, wood("#d9a26a")], [1, wood("#a26a49")]
          ]), rearEdge, 3.15);
          line(c, "M45 153 C56 149 71 142 81 137", "#ffeac086", 1.9);
          oval(c, 81.2, 141.9, 3.25, 2.75, wood("#bf8a5e"), "#895737", 1.35, -0.36);
          if (snowy && dx > 0) {
            paint(c, braceSnow, ice("#f3eede"), "#93908a", 1.2);
          }
        } else {
          paint(c, frontLeg, linear(c, 28, 116, 53, 120, [
            [0, wood("#ffdc9e")], [0.35, wood("#edb974")],
            [0.73, wood("#cd8a4d")], [1, wood("#a06543")]
          ]), woodEdge, 4.35);
          c.save();
          c.clip(frontLeg);
          paint(c, frontBevel, linear(c, 39, 119, 52, 121, [
            [0, wood("#c48955")], [0.65, wood("#a66c48")], [1, wood("#bc8566")]
          ]));
          paint(c, path(`M37 38 L66 36 L61 75 L33 78 Z`),
            linear(c, 48, 42, 49, 75, [[0, "#6e432a95"], [1, "#6e432a00"]]));
          line(c, "M45.8 50 C42.5 71 36 125 30.8 158", rim, 2.45);
          line(c, "M29 170 L24.8 197.7 Q23.8 202.2 27.6 203.8", "#ffeac08e", 2.05);
          line(c, "M46.5 151 L39.4 194 Q38.3 201.5 36.3 203.5", "#f4bb908a", 1.45);
          oval(c, 35.7, 157, 3.9, 4.05, wood("#e6b47a"), "#a5754d", 1.6, 0.18);
          line(c, "M34 156 Q34.6 154.9 36.1 154.8", "#ffdfaaad", 1.25);

          if (wear > 0.1) {
            c.save();
            c.globalAlpha *= wear * 0.72;
            paint(c, path(`M21.4 198 C24.4 196.7 27 197.2 29.6 196
              C30.5 195.6 31.7 196.7 30.8 198 C28.4 200.7 24.6 201.4 21.7 201 Z`),
              wood("#f4d49c"));
            line(c, "M37.1 181.8 Q36.8 184.1 35.8 185.8", wood("#e8b881"), 1.55);
            c.restore();
          }
          c.restore();
        }
        c.restore();
      }

      function drawGrass(spec, index) {
        const lag = spec.lag;
        const hangingY = 9.3 + 3.1 * Math.sin(crank + 0.1 * lag);
        const dry = clamp(ripeness + spec.color + (1 - ripeness) * curing);
        const weight = snowy ? 0.67 : wet ? 0.79 : 1;
        const swing = weight * (
          wind * (0.112 * gust + 0.027 * Math.sin(t * 1.31 - lag))
          + (0.019 + 0.066 * activity) * Math.sin(t * 1.48 + 0.27 - lag)
        );
        const bend = (1.2 + 5.8 * wind + 2.0 * activity) * weight
          * Math.sin(t * 1.31 - lag - 0.67) + 1.8 * wind * gust;
        const turn = 1 + (0.018 + 0.045 * activity) * Math.sin(t * 1.48 - lag - 0.2);
        const leaf = (green, gold, shift = 0) => lit(mix(green, gold, dry + shift), "#4c582d", 0.18);
        const edge = leaf("#3d5030", "#79502d", 0.03);

        c.save();
        c.translate(39 + beamX * spec.slot - beamY * hangingY,
          32 + beamY * spec.slot + beamX * hangingY);
        c.rotate(swing);
        c.scale(spec.width * turn, spec.length * (1 - 0.066 * dry + (wet ? 0.033 : 0)));
        const hull = bentPath(tuft, bend);
        paint(c, hull, linear(c, -17, 17, 17, 110, [
          [0, leaf("#99ad5a", "#d1a051", -0.28)],
          [0.47, leaf("#70873e", "#c28b42")],
          [1, leaf("#4f6838", "#a37138", 0.19)]
        ]));

        c.save();
        c.clip(hull);
        paint(c, bentPath(rightBlade, bend), linear(c, 4, 34, 24, 103, [
          [0, leaf("#9fb358", "#e5bc68", -0.18)],
          [0.54, leaf("#768f40", "#c9974a", 0.05)],
          [1, leaf("#56723a", "#b47b38", 0.20)]
        ]), leaf("#52683a", "#996032"), 2.25);
        paint(c, bentPath(leftBlade, bend), linear(c, -26, 37, -8, 105, [
          [0, leaf("#d0db83", "#f4d68a", -0.17)],
          [0.51, leaf("#9bac53", "#dfb257", 0.05)],
          [1, leaf("#6d853d", "#c48a3f", 0.25)]
        ]), leaf("#607440", "#a96f38"), 2.15);
        paint(c, bentPath(middleBlade, bend), linear(c, -11, 28, 13, 107, [
          [0, leaf("#abbc64", "#deb461", -0.25)],
          [0.54, leaf("#b7c66b", "#efd17c", -0.015)],
          [0.84, leaf("#91a54e", "#dca748", 0.13)],
          [1, leaf("#6f8942", "#be843b", 0.24)]
        ]), leaf("#647b3c", "#af773b"), 2.25);
        paint(c, bentPath(fold, bend), linear(c, -10, 38, -2, 112, [
          [0, leaf("#d8e196", "#ffe3a5", -0.24)],
          [0.58, leaf("#c5d478", "#f8db91", 0.02)],
          [1, leaf("#a7b65d", "#e1b46a", 0.21)]
        ]));
        paint(c, bentPath([
          ["M", 20.2, 68], ["C", 22.2, 82, 20.3, 96, 15.3, 103]
        ], bend), null, night ? "#dcd5a980" : "#f4de9d87", 1.65);
        if (wet) {
          const y = 56 + index * 9;
          dew(c, -8 + bend * (y / 112) ** 2, y, index === 1 ? 2.8 : 2.1, night);
        }
        c.restore();

        paint(c, hull, null, edge, 3.75);
        line(c, "M-5.8 5.5 Q-4.4 10.3 -5.1 15.2", leaf("#cad887", "#edcc7d", -0.25), 2.1);
        paint(c, band, linear(c, -9, 14, 11, 28, [
          [0, rust("#dc916f")], [0.47, rust("#b85f48")], [1, rust("#8b4438")]
        ]), rustEdge, 2.55);
        line(c, "M-9.8 17.9 Q-2 16 7.5 17.8", "#ffd6ab9b", 1.75);
        line(c, "M7.5 18.6 Q10.2 22.4 8.3 26.1", rust("#9c4b3b"), 1.8);
        c.restore();
      }

      function drawRail() {
        c.save();
        c.translate(39, 32);
        c.rotate(beamAngle);
        paint(c, rail, linear(c, 0, -13, 0, 13, [
          [0, wood("#ffe0a8")], [0.35, wood("#edbb7c")],
          [0.68, wood("#d79857")], [1, wood("#a86a40")]
        ]), woodEdge, 4.45);
        c.save();
        c.clip(rail);
        paint(c, railTop, linear(c, 0, -13, 0, -3, [
          [0, wood("#ffe8b5")], [1, wood("#f3c890")]
        ]));
        line(c, "M6 -8.8 C30 -11 93 -10.2 135 -9.8", rim, 2.35);
        line(c, "M10 10 C40 11 117 10.6 145 9.8", "#f6c59066", 1.7);
        if (wear > 0.1) {
          c.save();
          c.globalAlpha *= wear * 0.7;
          line(c, "M59 3.4 Q64.5 2.2 69.5 3.1 M100.7 4.3 Q103 4.6 106 4",
            wood("#ffdfab"), 1.85);
          c.restore();
        }
        if (wet) {
          dew(c, 16, -6.9, 2.35, night);
          dew(c, 92, -6.8, 2.9, night);
          dew(c, 136, -5.5, 1.9, night);
        }
        c.restore();

        oval(c, 155.8, 0, 7.55, 12, linear(c, 151, -10, 161, 10, [
          [0, wood("#f4ce93")], [0.57, wood("#d49c60")], [1, wood("#aa714b")]
        ]), woodEdge, 2.3);
        line(c, "M155.6 -8.4 C151 -7.4 150.8 4.6 154.7 8", "#ffe4b68c", 1.65);
        oval(c, 157.2, 0.6, 4.8, 6.15, wood("#a26c4a"), rearEdge, 1.6);

        if (snowy) {
          paint(c, railSnow, linear(c, 0, -17, 0, -8, [
            [0, ice("#fff7e7")], [0.64, ice("#ecece1")], [1, ice("#c3c8c3")]
          ]), night ? "#a09aa4" : "#96958b", 1.65);
          line(c, "M18 -14.3 C32 -13.6 42 -17.3 57 -15.1", "#fffdf0b8", 1.75);
        }

        for (const spec of bundles) {
          const y = 9.3 + 3.1 * Math.sin(crank + 0.1 * spec.lag);
          c.save();
          c.translate(spec.slot, y);
          paint(c, hanger, linear(c, -6, -10, 7, 6, [
            [0, rust("#cd8a66")], [0.5, rust("#ad5b43")], [1, rust("#82483a")]
          ]), rustEdge, 2.35);
          line(c, "M-2.8 -9.7 Q-0.3 -11.1 2.6 -10.1", "#ffdeae9c", 1.65);
          oval(c, 0.3, 3.2, 2.4, 1.65, "#6d3d2f", null, 0);
          c.restore();
        }

        c.save();
        c.translate(158.5, 0.7);
        c.scale(0.88, 1);
        c.rotate(0.49 + crank);
        paint(c, handle, linear(c, 9, -7, 15, 7, [
          [0, rust("#e49a75")], [0.42, rust("#c57556")], [1, rust("#934a3e")]
        ]), rustEdge, 2.85);
        line(c, "M10.4 -3.8 Q15.7 -6.4 19.1 -3.7", night ? "#f6d6ba9c" : "#ffdcbaa9", 2.15);
        oval(c, 0, 0, 2.75, 2.55, wood("#f1d29b"), rustEdge, 1.25);
        c.restore();
        c.restore();
      }

      c.save();
      c.lineCap = "round";
      c.lineJoin = "round";
      drawAFrame(0, 0, false);
      drawAFrame(139, 13.3, false);
      drawGrass(bundles[0], 0);
      drawGrass(bundles[2], 2);
      drawGrass(bundles[1], 1);
      drawAFrame(0, 0, true);
      drawAFrame(139, 13.3, true);
      drawRail();
      c.restore();
    };
  })()
});
