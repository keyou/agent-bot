Kaka.define({
  name: "冬青花环",
  type: "object",
  use: "harvest",
  draw: (() => {
    const turn = Math.PI * 2;
    const paths = new Map();
    const fir = `
      M -33 8 C -30 -2 -25 -11 -17 -15
      C -10 -18 -5 -18 0 -22 Q 3 -25 5 -22 Q 7 -19 2 -13
      C 12 -15 20 -20 25 -17 Q 29 -15 20 -7
      C 28 -9 36 -7 39 -3 Q 41 0 37 3 C 32 7 25 9 17 10
      Q 26 15 22 18 C 18 21 7 17 1 16 Q 6 22 1 23
      C -8 24 -20 18 -27 15 Q -32 13 -33 8 Z`;
    const holly = `
      M -2 1 Q 4 -3 7 -10 Q 10 -7 13 -9 Q 18 -14 22 -13
      Q 22 -9 31 -9 Q 33 -9 31 -6 Q 26 0 26 5
      Q 22 3 17 8 Q 14 11 12 11 Q 10 7 6 8 Q 1 8 -2 1 Z`;
    const snowcap = `
      M -14 -12 C -8 -16 -4 -16 0 -20 Q 5 -24 9 -18
      Q 13 -18 16 -16 Q 22 -17 25 -13 Q 27 -10 22 -8
      Q 16 -9 12 -5 Q 8 -3 4 -7 Q 0 -5 -3 -8 Q -12 -6 -14 -12 Z`;
    const sprigs = [
      [-114, 0.97, 0.93, 0, 0.01],
      [-73, 0.91, 0.95, 0, -0.06],
      [-32, 1.02, 1.00, 0, 0.03],
      [8, 0.96, 0.96, 0, -0.025],
      [48, 1.04, 1.00, 0, 0.015],
      [90, 1.00, 1.04, 2.5, 0],
      [131, 1.04, 0.98, 0, -0.02],
      [171, 0.96, 1.01, 0, 0.035],
      [212, 0.99, 1.02, 0, -0.03]
    ];
    const lights = [
      [2, -7, 2, 4.4],
      [3, 12, 4, 4.6],
      [4, 10, 4, 4.8],
      [5, 10, 4, 4.6],
      [6, -5, 3, 4.4],
      [7, -3, 1, 4.5],
      [8, -10, -3, 4.3]
    ];
    const loopLeft = `
      M -6 -8 C -18 -17 -33 -25 -45 -22
      C -55 -21 -60 -12 -56 0 C -53 11 -46 18 -35 17
      C -22 16 -13 9 -5 5 Q -2 -1 -6 -8 Z`;
    const loopRight = `
      M 5 -7 C 18 -17 33 -24 44 -22 C 54 -21 58 -14 54 -3
      C 51 6 48 13 39 14 C 26 16 15 9 5 5 Q 2 0 5 -7 Z`;
    const tailLeft = `
      M -4 0 C -17 4 -26 14 -31 27 C -34 35 -37 40 -41 44
      Q -43 47 -39 47 L -28 44 L -22 54 Q -20 57 -18 53
      C -10 40 -14 28 -3 15 Q 2 8 -4 0 Z`;
    const tailRight = `
      M 4 0 C 16 2 24 13 28 24 C 31 32 34 37 40 40
      Q 43 42 40 44 L 30 43 L 25 51 Q 24 54 21 51
      C 14 44 13 37 11 29 C 10 22 5 16 1 13 Z`;
    const bellBody = `
      M -17 31 C -12 27 -12 20 -9 15 C -7 11 -4 8 1 8
      C 8 8 12 14 13 21 C 14 26 14 29 18 32
      Q 21 34 18 37 C 11 42 -10 42 -17 37 Q -21 34 -17 31 Z`;

    function path(d) {
      if (typeof d !== "string") return d;
      if (!paths.has(d)) paths.set(d, new Path2D(d));
      return paths.get(d);
    }

    function number(value, fallback = 0) {
      return Number.isFinite(value) ? value : fallback;
    }

    function unit(value) {
      return Math.max(0, Math.min(1, value));
    }

    function ease(lo, hi, value) {
      const u = unit((value - lo) / (hi - lo));
      return u * u * (3 - 2 * u);
    }

    function mix(a, b, amount) {
      const from = parseInt(a.slice(1), 16);
      const to = parseInt(b.slice(1), 16);
      const t = unit(amount);
      const channel = shift => {
        const start = (from >> shift) & 255;
        const end = (to >> shift) & 255;
        return Math.round(start + (end - start) * t);
      };
      return `rgb(${channel(16)},${channel(8)},${channel(0)})`;
    }

    return function draw(c, env, r, a) {
      env = env || {};
      r = r || {};
      const time = Math.max(-1e8, Math.min(1e8, number(r.time)));
      const snow = Boolean(env.snow || env.sky === "snow");
      const rain = !snow && Boolean(env.rain || env.sky === "rain");
      const night = Boolean(env.night);
      const sun = !rain && !snow && (env.sun || env.sky === "sun" || !env.sky);
      const wind = unit(number(env.wind)) * (snow ? 0.56 : 1);
      const wear = unit(Math.max(r.stage === "worn" ? 0.65 : r.stage === "used" ? 0.27 : 0, number(r.wear)));
      const dim = (night ? 0.24 : 0) + (rain ? 0.10 : sun ? 0 : 0.045);
      const tone = color => mix(color, "#352d36", dim);
      const mossInk = "#203b29";
      const velvetInk = "#711f2c";
      const brassInk = "#734822";
      const active = r.action === "use";
      const period = 2.38;
      let elapsed = time;
      let power = active ? 1 : 0;

      if (a && a.state) {
        let motion = a.state.wreathChime;
        if (!motion || time < motion.previousTime) {
          motion = { start: time, released: time - period, active, previousTime: time };
          a.state.wreathChime = motion;
        }
        if (active && !motion.active && time - motion.released >= 0.4) motion.start = time;
        if (!active && motion.active) motion.released = time;
        motion.active = active;
        motion.previousTime = time;
        elapsed = time - motion.start;
        if (!active) power = 1 - ease(0, 0.4, time - motion.released);
      }

      const beat = ((elapsed % period) + period) % period;
      const settle = 1 - ease(period - 0.42, period - 0.04, beat);
      const pull = power * ease(0, 0.085, beat) * (1 - ease(0.10, 0.31, beat));
      const damping = snow ? 0.47 : rain ? 0.22 : 0;
      const breeze = Math.sin(time * 1.75);
      const gust = Math.sin(time * 2.4 + 0.6) * wind;

      function spring(delay, amount, frequency, decay) {
        const t = Math.max(0, beat - delay);
        return amount * power * settle *
          Math.sin(turn * frequency * t) * Math.exp(-(decay + damping) * t);
      }

      function gradient(g, stops) {
        for (const [position, color] of stops) g.addColorStop(position, color);
        return g;
      }

      function linear(x0, y0, x1, y1, ...stops) {
        return gradient(c.createLinearGradient(x0, y0, x1, y1), stops);
      }

      function radial(x0, y0, r0, x1, y1, r1, ...stops) {
        return gradient(c.createRadialGradient(x0, y0, r0, x1, y1, r1), stops);
      }

      function shape(d, fill, ink, width = 2.4) {
        const p = path(d);
        if (fill) {
          c.fillStyle = fill;
          c.fill(p);
        }
        if (ink) {
          c.strokeStyle = ink;
          c.lineWidth = width;
          c.stroke(p);
        }
      }

      function oval(x, y, rx, ry, fill, ink, width, angle = 0) {
        const p = new Path2D();
        p.ellipse(x, y, rx, ry, angle, 0, turn);
        shape(p, fill, ink, width);
      }

      function at(x, y, angle, drawPart, sx = 1, sy = 1) {
        c.save();
        c.translate(x, y);
        c.rotate(angle);
        c.scale(sx, sy);
        drawPart();
        c.restore();
      }

      function ring(x, y, rx, ry, fill, ink, width) {
        const p = new Path2D();
        p.moveTo(x + rx, y);
        p.ellipse(x, y, rx, ry, 0, 0, turn);
        p.closePath();
        p.moveTo(x + 62, y + 1);
        p.ellipse(x + 1, y + 1, 61, 55, 0, 0, turn);
        p.closePath();
        c.fillStyle = fill;
        c.fill(p, "evenodd");
        c.strokeStyle = ink;
        c.lineWidth = width;
        c.stroke(p);
        return p;
      }

      const branches = sprigs.map(([degrees, sx, sy, dy, twist], i) => {
        const theta = degrees * Math.PI / 180;
        const nx = Math.cos(theta);
        const ny = Math.sin(theta);
        const flex = (0.008 + wind * 0.039) * Math.sin(time * (1.65 + wind * 1.5) - i * 0.59)
          + spring(0.10 + i * 0.04, 0.031, 1.66, 3);
        return {
          x: 123 + 79 * nx,
          y: 121 + 74 * ny + dy,
          sx,
          sy: sy * (1 - (snow ? 0.025 : 0) + flex * 0.3),
          angle: theta + Math.PI / 2 + twist + flex + (rain ? 0.027 * nx : 0),
          light: unit(0.48 - 0.36 * nx - 0.39 * ny),
          flex
        };
      });

      function onFir(b, drawPart) {
        at(b.x, b.y, b.angle, drawPart, b.sx, b.sy);
      }

      function firPoint(i, x, y) {
        const b = branches[i];
        const co = Math.cos(b.angle);
        const si = Math.sin(b.angle);
        return [
          b.x + x * b.sx * co - y * b.sy * si,
          b.y + x * b.sx * si + y * b.sy * co
        ];
      }

      function drawFir(b, i) {
        onFir(b, () => {
          const co = Math.cos(b.angle);
          const si = Math.sin(b.angle);
          const lx = -0.68 * co - 0.73 * si;
          const ly = 0.68 * si - 0.73 * co;
          const tint = b.light * (1 - dim * 0.8);
          shape(fir, linear(32 * lx, 25 * ly, -36 * lx, -25 * ly,
            [0, mix("#547958", "#a0b77b", tint)],
            [0.42, mix("#35634a", "#628e5b", tint)],
            [0.77, tone("#315b40")],
            [1, tone("#274936")]));
          c.save();
          c.clip(path(fir));
          shape(`
            M -36 8 C -19 3 -11 -2 1 -2 C 16 -2 29 -7 42 -3
            L 43 -26 L -36 -27 Z`,
          linear(-16, -19, 15, 6,
            [0, "rgba(223,236,169,0.03)"],
            [0.72, "rgba(196,221,153,0.15)"],
            [1, "rgba(142,177,117,0.04)"]));
          shape("M -24 9 C -6 1 8 0 27 -2",
            null, "rgba(31,64,42,0.52)", 2.6);
          const sheen = (sun && !night ? 0.24 : 0.17) + b.light * 0.20 + (rain ? 0.13 : 0);
          shape("M -19 5 C -5 -1 7 -2 17 -3",
            null, `rgba(215,235,177,${sheen})`, 1.7);
          shape("M 4 16 Q 14 19 19 17",
            null, "rgba(170,192,147,0.34)", 1.7);

          if (snow && (i === 0 || i === 2 || i === 8 || i === 5)) {
            const paintSnow = () => shape(snowcap, linear(0, -22, 4, -5,
              [0, tone("#fffdf0")],
              [0.59, tone("#e8efe0")],
              [1, tone("#b7c6ad")]),
            tone("#9eb295"), 1.2);
            if (i === 5) at(1, 1, 0, paintSnow, 0.81, -0.8);
            else at(i === 0 ? -8 : 0, 0, 0, paintSnow, i === 8 ? 0.85 : 1, 1);
          }

          if (rain && (i === 1 || i === 3 || i === 5 || i === 7)) {
            const shift = 1.4 + 1.4 * Math.sin(time * 1.9 + 1.7 * i);
            at(12 + shift * si, -5 + shift * co, -b.angle, () => {
              shape("M -1 -4 C 0 -6 2 -4 3 -1 C 6 3 3 6 0 6 C -4 6 -5 2 -3 -1 Z",
                linear(-2, -4, 3, 5,
                  [0, "rgba(227,250,224,0.92)"],
                  [0.55, "rgba(136,197,174,0.52)"],
                  [1, "rgba(50,93,71,0.88)"]),
                "rgba(35,78,59,0.75)", 1.2);
              oval(-1.45, -0.9, 1.15, 1.55, "rgba(241,255,236,0.86)");
            });
          }
          c.restore();
          shape(fir, null, mossInk, 3.35);
        });
      }

      function berry(x, y, radius) {
        oval(x + 1.1, y + 2.2, radius, radius * 0.89, "rgba(29,54,30,0.35)");
        oval(x, y, radius, radius * 0.96, radial(
          x - radius * 0.38, y - radius * 0.42, 0.3, x, y, radius,
          [0, tone("#ffc09c")],
          [0.30, tone("#f97361")],
          [0.68, tone("#e33d43")],
          [1, tone("#9d2837")]), "#7d2533", 2.5);
        oval(x - radius * 0.34, y - radius * 0.37, radius * 0.20, radius * 0.14,
          "rgba(255,236,194,0.68)", null, 0, -0.5);
      }

      function fruit(i, x, y, angle, scale, pair) {
        const [tx, ty] = firPoint(i, x, y);
        at(tx, ty, angle + branches[i].flex, () => {
          at(-2, 1, -0.66, () => {
            shape(holly, linear(1, -13, 21, 11,
              [0, tone("#a9be71")],
              [0.42, tone("#70a050")],
              [1, tone("#336049")]), "#2c5034", 2.6);
            shape("M 4 3 Q 15 0 26 -6", null, "rgba(221,237,166,0.57)", 1.45);
          }, 0.93, 0.91);
          if (!pair) {
            at(1, 1, 2.82, () => {
              shape(holly, linear(26, 6, 0, -10,
                [0, tone("#6f9b52")],
                [1, tone("#3e6b46")]), "#284c32", 2.8);
            }, 0.8, 0.86);
          }
          berry(6, -3, 8.1);
          berry(-6, 0, 7.8);
          if (!pair) berry(2, 8, 8.9);
        }, scale, scale);
      }

      function lamp([i, x, y, radius], order) {
        const since = beat - 0.25 - order * 0.142;
        const pulse = power * ease(0, 0.105, since) * (1 - ease(0.13, 0.43, since));
        const energy = pulse + (night ? 0.18 : 0.025) * (1 - pulse);
        const b = branches[i];
        onFir(b, () => {
          c.save();
          c.clip(path(fir));
          c.globalAlpha *= energy;
          oval(x, y, 15.5, 14, radial(x, y, 1, x, y, 15.5,
            [0, "rgba(255,210,100,0.60)"],
            [0.46, "rgba(249,190,88,0.25)"],
            [1, "rgba(249,190,88,0)"]));
          c.restore();
        });
        const [px, py] = firPoint(i, x, y);
        oval(px + 0.45, py + 1.15, radius + 1.25, radius * 0.93,
          tone("#83653b"), "#53452f", 1.45, 0.16);
        oval(px, py - 0.6, radius, radius * 0.89,
          radial(px - 1.3, py - 2.05, 0.35, px, py - 0.6, radius,
            [0, mix("#dfc690", "#fffbe1", energy)],
            [0.52, mix("#bc995e", "#ffe27e", energy)],
            [1, mix("#916b3b", "#f0ab43", energy)]));
        oval(px - 1, py - 2.0, 1.15, 0.7, "rgba(255,249,218,0.80)");
      }

      function ribbonTail(left, angle, drop) {
        const d = left ? tailLeft : tailRight;
        const side = left ? -1 : 1;
        at(0, 1, angle, () => {
          shape(d, linear(side * 30, 14, -side * 10, 43,
            [0, tone("#ee514a")],
            [0.46, tone("#c93240")],
            [0.78, tone("#ac283a")],
            [1, tone("#84283a")]), velvetInk, 3.7);
          shape(left
            ? "M -7 8 C -19 15 -23 30 -27 39 Q -24 43 -21 48 C -17 37 -18 22 -7 8 Z"
            : "M 7 8 C 17 16 18 33 25 43 Q 26 39 29 39 C 24 28 23 16 7 8 Z",
          linear(0, 11, side * 23, 47,
            [0, "rgba(110,30,49,0.04)"],
            [1, "rgba(110,30,49,0.49)"]));
          shape(left ? "M -30 28 Q -33 38 -38 43" : "M 28 28 Q 31 37 37 40",
            null, "rgba(251,160,125,0.40)", 1.6);
        }, 1, 1 + drop);
      }

      function ribbonLoop(left, angle, squash) {
        const side = left ? -1 : 1;
        at(0, 0, angle, () => {
          shape(left ? loopLeft : loopRight,
            linear(-35, -24, 20, 23,
              [0, tone("#ff8067")],
              [0.33, tone("#f44845")],
              [0.67, mix("#d62b3b", "#a63a42", wear * 0.22 + dim)],
              [1, tone("#9f293b")]), velvetInk, 4.25);
          shape(left ? `
              M -54 0 C -44 1 -35 7 -22 4 Q -11 2 -6 -3
              C -15 7 -27 14 -36 14 C -46 14 -51 9 -54 0 Z` : `
              M 54 -5 C 46 -1 37 6 23 3 Q 13 2 7 -3
              C 15 7 29 12 38 11 C 45 11 51 5 54 -5 Z`,
          linear(side * 51, 0, side * 21, 13,
            [0, tone("#bc2c3c")],
            [0.58, tone("#a02537")],
            [1, tone("#822139")]));
          shape(left ? "M -53 -8 C -51 -19 -40 -21 -29 -17" : "M 18 -13 Q 34 -24 47 -18",
            null, "rgba(255,185,143,0.57)", 2.05);
          shape(left ? "M -48 9 Q -38 18 -22 9" : "M 24 10 Q 42 15 49 6",
            null, "rgba(255,128,115,0.34)", 1.4);
        }, 1 + squash * 0.05, 1 - squash * 0.075);
      }

      function bell(x, y, size, angle, clapper) {
        at(x, y, angle, () => {
          shape("M 1 9 C -4 7 -5 2 -2 0 C 1 -3 5 0 4 3 Q 4 6 1 9",
            null, brassInk, 3.8);
          shape("M -2 4 Q -5 -1 0 -1 Q 4 -1 3 3", null, tone("#eac27a"), 1.9);
          shape(bellBody, linear(-14, 13, 18, 32,
            [0, tone("#fff0b7")],
            [0.28, tone("#f4c466")],
            [0.55, mix("#dda049", "#b88049", wear * 0.36 + dim)],
            [0.79, tone("#b87734")],
            [1, tone("#8a542f")]), brassInk, 3.25);
          shape(`
            M -8 18 C -7 13 -3 10 1 10 Q 5 11 4 13
            C -1 14 -4 18 -4 22 Q -5 26 -8 28 Q -11 29 -10 26 Z`,
          linear(-9, 13, 4, 28,
            [0, "rgba(255,248,199,0.73)"],
            [1, "rgba(255,231,152,0)"]));
          shape("M 10 19 Q 12 27 15 30", null, "rgba(255,207,120,0.54)", 1.55);
          oval(0.15, 34.9, 18.15, 6.05, linear(-8, 30, 9, 40,
            [0, tone("#ffe29a")],
            [0.51, tone("#d79b4c")],
            [1, tone("#98622e")]), brassInk, 2.35, 0.025);
          oval(0.55, 35.8, 14.0, 3.9, linear(0, 32, 0, 40,
            [0, "#69412d"],
            [0.66, "#472d29"],
            [1, "#6a482e"]), null, 0, 0.025);

          at(0, 29.7, clapper, () => {
            shape("M 0 5 L 0 10", null, "#9b6539", 2.6);
            oval(0, 10.4, 4.05, 3.4, linear(-3, 8, 3, 13,
              [0, tone("#ffe1a0")],
              [0.49, tone("#d7974b")],
              [1, tone("#995f34")]), "#684127", 1.5);
          });
          shape("M -15 36 Q -9 41 0 40.5 Q 9 41 15 36.8",
            null, "rgba(253,213,132,0.72)", 1.55);
          if (wear > 0.24) {
            c.save();
            c.globalAlpha *= 0.36 * wear;
            shape("M 9 25 Q 10 26 10 27.5", null, "#ffe5af", 1.42);
            shape("M 12 27.1 L 12.7 28.5", null, "#ffe5af", 1.1);
            c.restore();
          }
        }, size, size);
      }

      c.save();
      c.lineJoin = "round";
      c.lineCap = "round";

      shape(`
        M 110 37 C 106 28 110 17 118 15 C 126 12 134 16 137 22
        C 140 29 136 38 131 42 L 126 37 C 131 32 134 26 130 22
        C 126 18 120 19 117 23 Q 113 27 116 35 Z`,
      linear(111, 14, 137, 40,
        [0, tone("#e4c38b")],
        [0.51, tone("#b08553")],
        [1, tone("#846342")]), "#634b32", 3.5);
      shape("M 112 25 Q 114 17 122 16", null, "rgba(255,230,170,0.68)", 1.5);

      ring(131, 126, 97, 91,
        linear(50, 38, 205, 219,
          [0, tone("#608160")],
          [0.47, tone("#37563e")],
          [0.81, tone("#293f32")],
          [1, tone("#3e503a")]), "#20392a", 4.5);
      const backRim = new Path2D();
      backRim.ellipse(131, 126, 94, 88, 0, -0.30, 1.43);
      shape(backRim, null, "rgba(153,183,137,0.55)", 1.85);

      const front = ring(123, 121, 97, 91,
        linear(52, 37, 190, 207,
          [0, tone("#7b9e69")],
          [0.43, tone("#527c51")],
          [0.71, tone("#3a6548")],
          [1, tone("#31513a")]), mossInk, 3.65);
      const innerRim = new Path2D();
      innerRim.ellipse(124, 122, 63.6, 57.5, 0, 0.20, 2.81);
      shape(innerRim, null, "rgba(169,204,144,0.48)", 1.8);

      for (let i = branches.length - 1; i >= 0; i--) drawFir(branches[i], i);

      c.save();
      c.clip(front, "evenodd");
      oval(122, 57, 54, 25,
        radial(123, 54, 10, 122, 57, 54,
          [0, "rgba(40,39,28,0.38)"],
          [1, "rgba(40,39,28,0)"]));
      c.restore();

      fruit(8, 1, 10, -0.05, 1, false);
      fruit(3, -19, 5, 0.62, 0.94, false);
      fruit(5, -16, 1, 0.16, 0.93, true);
      lights.forEach(lamp);

      const bowY = 51 + 2.7 * pull;
      const ribbonWind = gust * 0.066 + breeze * 0.012;
      at(122, bowY, 0, () => {
        ribbonTail(true, ribbonWind - (rain ? 0.067 : 0) + spring(0.09, 0.115, 1.7, 2.8),
          wear * 0.027 + (rain ? 0.052 : 0));
        ribbonTail(false, -ribbonWind * 0.65 + (rain ? 0.073 : 0) + spring(0.17, -0.13, 1.82, 2.7),
          wear * 0.046 + (rain ? 0.064 : 0));
      });

      bell(142, bowY + 4, 0.87,
        -0.24 - wear * 0.04 + gust * 0.05 + spring(0.15, -0.48, 2.33, 1.96),
        -0.07 + spring(0.221, 0.62, 2.42, 2.1));
      bell(110, bowY + 8.5, 1.04,
        0.13 + breeze * 0.013 + gust * 0.07 + spring(0.036, 0.54, 2.05, 1.85),
        0.10 + spring(0.112, -0.66, 2.15, 2.3));

      at(122, bowY, 0, () => {
        ribbonLoop(true, -ribbonWind * 0.22 + spring(0.032, 0.066, 2.12, 3.8), pull);
        ribbonLoop(false, ribbonWind * 0.28 + spring(0.068, -0.071, 2.24, 3.7), pull * 0.82);
        at(0, 0, -0.075 + pull * 0.063, () => {
          shape(`
            M -12 -10 Q -3 -14 9 -11 C 14 -10 15 -5 14 1
            Q 14 9 9 12 Q -2 15 -11 11 Q -15 9 -15 1 Q -16 -7 -12 -10 Z`,
          linear(-9, -11, 12, 13,
            [0, tone("#ff9d7c")],
            [0.3, tone("#fa5e51")],
            [0.67, tone("#dd3543")],
            [1, tone("#a62539")]), velvetInk, 3.65);
          shape("M -11 -6 Q -7 -10 2 -10", null, "rgba(255,209,165,0.62)", 1.9);
          shape("M 9 -6 Q 7 0 9 6", null, "rgba(124,28,47,0.43)", 1.8);
        }, 1 + 0.055 * pull, 1 - 0.105 * pull);
      });

      c.restore();
    };
  })()
});