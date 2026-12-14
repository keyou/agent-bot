Kaka.define({
  name: "风车",
  type: "object",
  use: "harvest",
  draw: (() => {
    const cocoa = "#50392f";
    const chestnut = "#482e27";
    const roofEdge = "#592e2b";
    const wingEdge = "#634523";
    const archEdge = "#603329";
    const tau = Math.PI * 2;
    const unit = n => Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0;
    const wrap = (n, period) => ((n % period) + period) % period;

    function smooth(lo, hi, n) {
      const u = unit((n - lo) / (hi - lo));
      return u * u * (3 - 2 * u);
    }

    function ease(from, to, dt, delay) {
      return from + (to - from) * -Math.expm1(-dt / delay);
    }

    function mix(from, to, u) {
      const first = parseInt(from.slice(1), 16);
      const last = parseInt(to.slice(1), 16);
      const amount = unit(u);
      const channel = shift => {
        const start = (first >> shift) & 255;
        const end = (last >> shift) & 255;
        return Math.round(start + (end - start) * amount).toString(16).padStart(2, "0");
      };
      return `#${channel(16)}${channel(8)}${channel(0)}`;
    }

    const tower = new Path2D(`M119 72
      C139 65 175 64 195 72 C200 83 198 107 204 133
      C208 153 216 173 219 193 C225 211 205 221.7 173 221.7
      H151 C126 221.7 103 217 96 207 C89 196 97 179 103 160
      C110 140 115 116 117 94 Q117 81 119 72 Z`);
    const towerFlank = new Path2D(`M170 73
      C178 111 178 139 189 164 C201 190 197 208 182 222
      L230 225 L225 69 Z`);
    const foot = new Path2D(`M92 192
      C104 204 129 210 159 210 C188 210 211 203 222 193
      L233 226 H85 Z`);
    const eaves = new Path2D(`M119 60
      C131 54 148 54 165 54 C187 54 207 58 216 63
      Q222 67 218 73 C212 80 188 83 160 82
      C140 82 124 78 118 72 Q113 67 119 60 Z`);
    const roof = new Path2D(`M120 60
      C130 55 136 44 144 35 C149 29 153 25 157 25
      C163 25 169 37 178 44 C188 53 199 58 213 63
      Q216 66 211 69 C200 75 179 77 159 77
      C140 77 125 73 119 68 Q115 64 120 60 Z`);
    const roofFacet = new Path2D(`M156 25
      C163 43 166 57 179 66 Q187 72 206 73
      L224 67 L185 31 Z`);
    const snowCap = new Path2D(`M129 54
      C137 42 148 24 157 23 C166 23 170 38 181 46
      C176 47 172 44 168 45 C163 47 160 43 156 42
      C150 40 148 48 142 47 Q136 47 129 54 Z`);
    const mount = new Path2D(`M84 99
      C96 94 108 89 116 89 C127 89 135 97 136 108
      C137 119 130 126 120 130 L94 140
      C81 145 67 136 64 125 C60 113 70 105 84 99 Z`);
    const wing = new Path2D(`M13 -3
      Q14 -6 19 -6 L27 -7 Q30 -7 31 -11 Q33 -16 38 -17
      C45 -18 53 -17 57 -15 Q63 -13 63 -7 L62 6
      Q61 13 56 14 C49 16 41 16 35 14 Q30 13 28 9
      L15 6 Q11 5 12 1 Z`);
    const sail = new Path2D(`M36 -11
      C41 -14 50 -14 55 -11 Q59 -9 58 -4 L57 5
      Q57 9 52 10 C46 11 41 11 37 10 Q33 9 33 5
      L33 -6 Q33 -9 36 -11 Z`);
    const sailFrost = new Path2D(`M37 -15
      C45 -18 53 -17 58 -14 Q62 -12 63 -8
      Q59 -9 56 -8 C52 -7 49 -11 45 -10 Q40 -10 37 -15 Z`);
    const frame = new Path2D(`M123 193 L124 170
      C125 152 137 139 155 138 C174 137 190 150 190 168 L189 192
      C189 201 181 205 169 207 C153 210 135 207 128 202
      Q122 199 123 193 Z`);
    const glass = new Path2D(`M129 193 L130 170
      C131 154 141 144 155 143 C172 142 185 153 185 168 L184 191
      C184 198 177 201 167 202 C151 204 137 202 131 198 Q128 196 129 193 Z`);
    const roller = new Path2D(`M140 155
      C146 152 161 152 169 154 Q175 157 170 161
      C163 164 147 164 141 162 Q136 159 140 155 Z`);
    const lip = new Path2D(`M132 195
      C143 200 164 201 178 194 Q181 193 182 196
      C179 202 168 205 156 205 C145 205 135 203 131 199 Q129 197 132 195 Z`);
    const grain = new Path2D(`M-3.8 .2
      C-2.7 -2.4 1.8 -2.8 3.8 -.7 C2.7 1.7 -.8 2.7 -3.8 .2 Z`);

    const kernels = [
      [133, 10, .42, .78], [138, 5, -.62, .88], [140, 15, .26, .86],
      [145, 1, -.32, .94], [147, 11, .37, 1.02], [151, 19, -.63, .89],
      [154, 5, .64, 1.1], [158, 13, -.48, .98], [161, .1, -.29, 1.03],
      [165, 8, .27, 1.02], [170, 16, .47, .93], [173, 5, -.52, .85],
      [178, 11, .16, .81]
    ];
    const wheat = ["#ffe7a4", "#f9c467", "#dc9540", "#ffd680"];

    return function draw(c, env = {}, r = {}, a) {
      const t = Number.isFinite(r.time) ? Math.max(0, Math.min(1e9, r.time)) : 0;
      const wind = unit(env.wind);
      const gust = wind * (.84 + .11 * Math.sin(t * 1.65) + .05 * Math.sin(t * 3.2 + .7));
      const working = r.action === "use";
      const snow = env.snow || env.sky === "snow" ? 1 : 0;
      const rain = !snow && (env.rain || env.sky === "rain") ? 1 : 0;
      const night = env.night ? 1 : 0;
      const speed = (.32 + 1.53 * gust + (working ? 1.69 : 0)) * (1 - .23 * snow - .09 * rain);
      const batchSeconds = 5.6;
      const state = a && a.state;
      let motion = state && state.windmill;

      if (!motion) {
        motion = {
          time: t, angle: wrap(t * speed - .58, tau), speed,
          drive: working ? 1 : 0, batch: working ? wrap(t, batchSeconds) : 0,
          roller: working ? wrap(t * 1.8, 1) : 0, snow, rain, night
        };
        if (state) state.windmill = motion;
      } else {
        const elapsed = Number.isFinite(a.dt) ? a.dt : t - motion.time;
        const dt = Math.max(0, Math.min(.12, elapsed));
        const previousSpeed = motion.speed;
        motion.speed = ease(previousSpeed, speed, dt, .73);
        motion.angle = wrap(motion.angle + dt * (previousSpeed + motion.speed) / 2, tau);
        motion.drive = ease(motion.drive, working ? 1 : 0, dt, working ? .26 : .44);
        motion.batch = working || motion.drive > .015
          ? wrap(motion.batch + dt * (working ? 1 : motion.drive), batchSeconds)
          : 0;
        motion.roller = wrap(motion.roller + dt * motion.drive * (1.32 + .22 * motion.speed), 1);
        motion.snow = ease(motion.snow, snow, dt, 1.05);
        motion.rain = ease(motion.rain, rain, dt, .70);
        motion.night = ease(motion.night, night, dt, .80);
        motion.time = t;
      }

      const age = unit((r.stage === "worn" ? .73 : r.stage === "used" ? .32 : 0) + .25 * unit(r.wear));
      const dim = unit(.86 * motion.night + .13 * Math.max(motion.rain, motion.snow, env.sky === "cloud" ? 1 : 0));
      const enamel = (day, old, dark) => mix(mix(day, old, age), dark, dim);
      const power = motion.drive;
      const batch = motion.batch / batchSeconds;
      const flow = power * (1 - smooth(.55, .71, batch) + smooth(.94, 1, batch));
      const load = power * smooth(.035, .65, batch) * (1 - smooth(.78, .94, batch));
      const gate = power * smooth(.73, .82, batch) * (1 - smooth(.90, .99, batch));
      const fillY = 183.5 - 21.5 * load + .58 * flow * Math.sin(batch * 18 * tau);
      const tilt = gate * 5.6;
      const cx = 76.8 + .95 * gust * Math.sin(t * 1.8) + .33 * power * Math.sin(motion.angle * 4 - .6);
      const cy = 119 + .43 * gust * Math.sin(t * 2.2 + .6) + .21 * power * Math.sin(motion.angle * 4);

      function linear(x0, y0, x1, y1, stops) {
        const g = c.createLinearGradient(x0, y0, x1, y1);
        for (const [at, color] of stops) g.addColorStop(at, color);
        return g;
      }

      function halo(x, y, radius, inner, outer) {
        const g = c.createRadialGradient(x, y, 0, x, y, radius);
        g.addColorStop(0, inner);
        g.addColorStop(1, outer);
        return g;
      }

      function paint(path, fill, edge, width = 2.4) {
        if (fill) {
          c.fillStyle = fill;
          c.fill(path);
        }
        if (edge) {
          c.strokeStyle = edge;
          c.lineWidth = width;
          c.stroke(path);
        }
      }

      function line(d, color, width) {
        paint(new Path2D(d), null, color, width);
      }

      function oval(x, y, rx, ry, fill, edge, width = 2.4) {
        const path = new Path2D();
        path.ellipse(x, y, rx, ry, 0, 0, tau);
        paint(path, fill, edge, width);
      }

      c.save();
      c.lineCap = "round";
      c.lineJoin = "round";

      paint(tower, linear(111, 117, 217, 160, [
        [0, enamel("#fff3d9", "#f1e2c9", "#cfbcb5")],
        [.27, enamel("#fffbed", "#f8eed8", "#ded0c5")],
        [.64, enamel("#f3e9d8", "#e8dccb", "#baaaa9")],
        [1, enamel("#c1a993", "#b4a295", "#806d7b")]
      ]));
      c.save();
      c.clip(tower);
      paint(towerFlank, linear(174, 103, 218, 152, [
        [0, "#80677700"], [.65, "#8b6f7827"], [1, "#76606f57"]
      ]));
      paint(tower, linear(142, 76, 142, 109, [[0, "#583c366d"], [1, "#583c3600"]]));
      paint(tower, halo(120, 116, 38, "#64463945", "#64463900"));
      paint(tower, halo(158, 176, 58, `rgba(255,190,96,${.08 + .27 * motion.night})`, "#ffbe6000"));
      paint(foot, linear(144, 197, 158, 224, [
        [0, enamel("#97705a", "#8c6b59", "#79616a")],
        [.56, enamel("#644536", "#60463b", "#513d45")],
        [1, enamel("#3a2824", "#3d2e28", "#352730")]
      ]));
      line("M99 199 C107 204 116 206 127 208 M182 208 Q205 205 216 198", "#f0cda18c", 2.2);
      line("M163 218 Q196 217 208 210", "#dcb396a5", 1.55);
      line("M194 102 C196 133 209 164 214 187 Q216 193 211 196", "#fff0d298", 2.25);
      if (age > .2) {
        c.save();
        c.globalAlpha *= age;
        line("M199 158 Q202 162 203 168 M197 164 L198 167", "#fff4db8b", 1.65);
        c.restore();
      }
      if (motion.rain > .015) {
        c.save();
        c.globalAlpha *= motion.rain;
        line("M189 108 C190 126 196 144 199 157", "#fff7e779", 1.65);
        for (let i = 0; i < 3; i++) {
          const u = wrap(t * (.49 + i * .044) + i * .32, 1);
          const x = 188 + i * 5.2 + u * u * 6;
          const y = 111 + i * 12 + 44 * u;
          c.save();
          c.globalAlpha *= Math.sin(Math.PI * u);
          oval(x + .6, y + .9, 1.75, 3.4, "#82747e70");
          oval(x, y, 1.6, 3.2, "#dcf4eca0");
          oval(x - .48, y - 1.2, .58, .9, "#fffdf2db");
          c.restore();
        }
        c.restore();
      }
      c.restore();
      paint(tower, null, cocoa, 4.6);

      paint(frame, linear(130, 143, 183, 204, [
        [0, enamel("#d69373", "#ba8368", "#ad7975")],
        [.30, enamel("#ad644c", "#9f644f", "#8b5556")],
        [.70, enamel("#824638", "#7c493b", "#633f45")],
        [1, enamel("#592f2a", "#56342b", "#422d37")]
      ]), archEdge, 3.6);
      line("M128 164 C132 151 140 144 152 141", "#ffe3bcb6", 1.9);
      paint(glass, linear(143, 145, 167, 204, [
        [0, "#49322f"], [.50, "#735039"], [1, "#aa724a"]
      ]));
      c.save();
      c.clip(glass);
      paint(glass, halo(155, 174, 37, `rgba(255,196,102,${.17 + .45 * motion.night + .12 * power})`, "#ffc46600"));
      paint(roller, linear(151, 152, 156, 164, [
        [0, "#aa8b75"], [.48, "#715447"], [1, "#46302e"]
      ]), "#4b3029", 1.7);
      c.save();
      c.clip(roller);
      for (let i = 0; i < 3; i++) {
        const u = wrap(motion.roller + i / 3, 1);
        const y = 153.7 + 9 * u;
        c.save();
        c.globalAlpha *= .74 * Math.sin(Math.PI * u);
        line(`M139 ${y} Q155 ${y + 2} 172 ${y - .55}`, "#e0b99c", 1.4);
        c.restore();
      }
      c.restore();

      const pile = new Path2D();
      pile.moveTo(127, fillY + 5 - tilt);
      pile.bezierCurveTo(138, fillY + 5 - tilt, 147, fillY - 5, 157, fillY - 3);
      pile.bezierCurveTo(168, fillY - 1, 174, fillY + 3 + tilt, 188, fillY + 2 + tilt);
      pile.lineTo(188, 210);
      pile.lineTo(127, 210);
      pile.closePath();
      paint(pile, linear(145, fillY - 3, 160, fillY + 23, [
        [0, "#ffe596"], [.31, "#f9c161"], [.66, "#e49a42"], [1, "#ab5d33"]
      ]));
      c.save();
      c.clip(pile);
      kernels.forEach(([x, y, angle, size], i) => {
        c.save();
        c.translate(x + gate * (2 + i % 3), fillY + y + tilt * (x - 156) / 26);
        c.rotate(angle + gate * .24);
        c.scale(size, size);
        const color = wheat[i % wheat.length];
        paint(grain, linear(0, -2, 1, 2, [
          [0, mix(color, "#fff9d9", .40)], [1, mix(color, "#a25930", .25)]
        ]));
        if (i % 3 !== 0) line("M-1.9 .65 Q-.1 .2 1.65 -.62", "#a45d329e", .85);
        c.restore();
      });
      c.restore();

      if (flow > .015) {
        for (let i = 0; i < 6; i++) {
          const u = wrap(batch * (12 + i % 2 * 2) + i * .173, 1);
          const y = 161.7 + Math.max(2.5, fillY - 160) * u * u;
          const x = 146.5 + i * 2.4 + (i - 2.5) * 3.3 * u * u;
          const size = .44 + .15 * u;
          c.save();
          c.globalAlpha *= flow * Math.sin(Math.PI * u);
          c.translate(x, y);
          c.rotate(.82 + i * .22 + u * 3.7);
          c.scale(size, size);
          paint(grain, wheat[i % wheat.length]);
          c.restore();
        }
      }

      paint(glass, linear(131, 146, 184, 199, [
        [0, "#fff6e262"], [.31, "#fff4db0e"], [.69, "#ffefcc00"], [1, "#ffd79f3f"]
      ]));
      paint(new Path2D(`M129 177
        C130 161 139 147 156 144 C148 152 146 174 129 182 Z`), "#fff7df29");
      line("M133 172 C134 162 139 152 147 149", "#fffaf0c8", 2);
      line("M176 191 Q180 188 180 182", "#fff4c285", 1.55);
      c.restore();
      paint(glass, null, "#65382f", 1.9);

      c.save();
      c.translate(155, 198 + .55 * load + 1.8 * gate + .28 * flow * Math.sin(batch * 17 * tau));
      c.rotate(.052 * gate);
      c.translate(-155, -198);
      paint(lip, linear(154, 195, 155, 206, [
        [0, "#fff1c1"], [.47, "#dfa55c"], [1, "#8c5435"]
      ]), "#654739", 1.8);
      line("M135 198 Q152 204 173 198", "#ffe6aab5", 1.45);
      c.restore();

      paint(mount, linear(87, 94, 122, 134, [
        [0, enamel("#b39577", "#a38770", "#91807e")],
        [.42, enamel("#836049", "#7b5d4b", "#6f5457")],
        [.71, enamel("#5f4237", "#5c4338", "#4d3940")],
        [1, enamel("#3b2925", "#3b2b28", "#35262c")]
      ]), cocoa, 4.25);
      line("M98 100 Q117 88 128 100", "#ffe7c19e", 2.15);
      line("M112 129 Q126 125 131 115", "#dcad8ea1", 1.8);
      oval(cx + 4.5, cy - .8, 22, 21, linear(cx - 11, cy - 18, cx + 16, cy + 19, [
        [0, enamel("#b4977a", "#a78d74", "#91817f")],
        [.47, enamel("#825d46", "#795745", "#684b50")],
        [1, enamel("#432c26", "#412f28", "#39282e")]
      ]), chestnut, 2.8);

      const angles = Array.from({ length: 4 }, (_, i) => {
        const angle = motion.angle + i * tau / 4;
        return angle + (.012 + .018 * gust) * Math.sin(angle + t * 2.1 - i * .34);
      });
      const honey = enamel("#dfa65b", "#c99a60", "#a17b6b");
      const brightHoney = enamel("#ffdb90", "#ebc684", "#cdb08d");
      const sailLight = enamel("#fffae6", "#f6eed6", "#e8ddcf");
      const sailShade = enamel("#e7c87d", "#d8bf89", "#b49a80");

      function drawWing(i, back) {
        const angle = angles[i];
        const flex = Math.sin(angle - 1.15 + t * 1.7);
        const lx = Math.cos(-2.35 - angle);
        const ly = Math.sin(-2.35 - angle);
        c.save();
        c.translate(cx + (back ? 2.55 : 0), cy + (back ? 1.85 : 0));
        c.transform(.947 - .014 * gust * Math.sin(t * 1.8), -.048, .082, .887, 0, 0);
        c.rotate(angle);
        c.scale(1 + flex * (.007 + .009 * gust), 1 + flex * (.023 + .013 * power));
        if (back) {
          paint(wing, linear(23, -15, 56, 17, [
            [0, enamel("#bb8a59", "#ad835b", "#8e7065")],
            [.55, enamel("#a36f43", "#986d48", "#79574f")],
            [1, enamel("#6a4632", "#664834", "#533842")]
          ]), wingEdge, 4.25);
        } else {
          paint(wing, linear(41 + 34 * lx, 32 * ly, 41 - 34 * lx, -32 * ly, [
            [0, brightHoney], [.39, honey], [1, enamel("#ae743a", "#9f7448", "#6e4e4c")]
          ]));
          c.save();
          c.clip(wing);
          paint(wing, halo(13, 1, 23, "#603e2c75", "#603e2c00"));
          paint(sail, linear(45 + 18 * lx, 16 * ly, 45 - 18 * lx, -16 * ly, [
            [0, sailLight], [.46, enamel("#f5e7b9", "#e9d9b0", "#d6c3a7")], [1, sailShade]
          ]), "#a8753d9f", 1.7);
          const rimLight = .51 + .19 * (.5 + .5 * lx) - .12 * age - .09 * dim;
          line("M33 -10 C35 -15 48 -16 55 -13 Q59 -12 60 -8",
            `rgba(255,248,222,${rimLight})`, 1.95);
          line("M38 12 Q50 14 57 10", "#ffe8b68f", 1.45);

          if (motion.snow > .015) {
            c.save();
            c.globalAlpha *= motion.snow * (.87 - .22 * gust);
            paint(sailFrost, linear(48, -17, 51, -8, [
              [0, mix("#fffdf8", "#eee8e9", dim)], [1, mix("#d9d8d5", "#c0b5c0", dim)]
            ]));
            c.restore();
          }
          if (motion.rain > .015 && i % 2 === 0) {
            const u = wrap(t * .55 + motion.angle / tau + i * .27, 1);
            const x = 34 + 24 * u;
            const y = -3 + 5 * u;
            c.save();
            c.globalAlpha *= motion.rain * Math.sin(Math.PI * u);
            oval(x, y + .7, 2.85, 1.8, "#7964696a");
            oval(x - .5, y, 2.1, 1.35, "#e6faf1bc");
            c.restore();
          }
          c.restore();
          paint(wing, null, wingEdge, 4.2);
        }
        c.restore();
      }

      angles.forEach((_, i) => drawWing(i, true));
      angles.forEach((_, i) => drawWing(i, false));

      c.save();
      c.translate(cx, cy);
      c.transform(.973, -.045, .09, .966, 0, 0);
      oval(1.15, 1.4, 17.1, 17.1, linear(-11, -16, 13, 18, [
        [0, enamel("#a9846d", "#947561", "#8b716e")],
        [.46, enamel("#714a38", "#6b493b", "#5d4146")],
        [1, enamel("#3e2622", "#402a24", "#35242c")]
      ]), chestnut, 4.2);
      line("M-12 -6 Q-9 -14 1 -14.5", "#f3d5b1ab", 1.8);
      line("M9 13 Q13 11 15 6", "#d6a18e9b", 1.45);
      oval(0, 0, 10.55, 10.55, linear(-7, -8, 6, 11, [
        [0, mix("#fff0d0", "#ffe1c6", motion.night)],
        [.34, mix("#f6bb8b", "#e8a37d", motion.night)],
        [.67, mix("#c86c51", "#bc6455", motion.night)],
        [1, mix("#8a4337", "#713848", motion.night)]
      ]), "#65382f", 2.15);
      c.save();
      c.rotate(motion.angle);
      line("M-3.15 0 H3.15", "#793c3299", 1.8);
      c.restore();
      line("M-7 -3.5 Q-6.2 -6.1 -3.2 -7", "#fff0cce0", 1.7);
      c.restore();

      paint(eaves, linear(142, 57, 176, 84, [
        [0, enamel("#9d755f", "#916d58", "#80646b")],
        [.47, enamel("#6b4a3b", "#654a3e", "#553e48")],
        [1, enamel("#3d2a25", "#402d27", "#362630")]
      ]), chestnut, 4.45);
      line("M121 71 C136 80 185 84 210 74", "#dfba9ca1", 1.85);

      paint(roof, linear(132, 35, 200, 79, [
        [0, enamel("#ffc58f", "#eca782", "#c88a77")],
        [.30, enamel("#ed825e", "#db805f", "#ad625d")],
        [.66, enamel("#c65948", "#bd624f", "#894d55")],
        [1, enamel("#903c37", "#904b43", "#633942")]
      ]));
      c.save();
      c.clip(roof);
      paint(roofFacet, linear(161, 39, 205, 70, [
        [0, "#733a4100"], [.64, "#7f3e4634"], [1, "#7139405b"]
      ]));
      line("M150 33 C143 40 138 53 125 61", "#fff0cba5", 2.45 - .55 * age);
      line("M176 72 Q198 70 207 66", "#ffc9aa84", 1.65);
      if (motion.rain > .015) {
        c.save();
        c.globalAlpha *= motion.rain;
        const u = wrap(t * .62, 1);
        line("M170 42 Q180 54 195 60", "#fff5e779", 1.9);
        c.globalAlpha *= Math.sin(Math.PI * u);
        oval(174 + u * 23, 47 + 15 * u - 2 * u * u, 2.65, 1.65, "#fff8efc7");
        c.restore();
      }
      if (motion.snow > .015) {
        c.save();
        c.globalAlpha *= motion.snow;
        paint(snowCap, linear(151, 28, 158, 49, [
          [0, mix("#fffefa", "#f1eae8", dim)], [.62, "#efebe6"], [1, "#cdc3cb"]
        ]));
        c.restore();
      }
      c.restore();
      paint(roof, null, roofEdge, 4.35);

      oval(157, 20.5, 7.1, 7.7, linear(152, 14, 162, 27, [
        [0, enamel("#ffe2b7", "#f4cca0", "#e0ab98")],
        [.43, enamel("#ee976b", "#dc8d67", "#b67067")],
        [1, enamel("#a94e42", "#a95849", "#713d49")]
      ]), roofEdge, 3.6);
      oval(154.5, 17.5, 1.65, 1.1, "#fff2d8d9");

      c.restore();
    };
  })()
});
