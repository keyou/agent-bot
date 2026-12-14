Kaka.define({
  type: "object",
  name: "留种袋",
  use: "harvest",

  draw(c, env, r, a) {
    env = env || {};
    r = r || {};

    const clamp = (x, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
    const number = (x, fallback = 0) => Number.isFinite(x) ? x : fallback;

    function smooth(lo, hi, x) {
      const u = clamp((x - lo) / (hi - lo));
      return u * u * (3 - 2 * u);
    }

    function mix(a, b, amount) {
      const from = parseInt(a.slice(1), 16);
      const to = parseInt(b.slice(1), 16);
      const weight = clamp(amount);
      let color = "#";
      for (const shift of [16, 8, 0]) {
        const start = (from >> shift) & 255;
        const end = (to >> shift) & 255;
        color += Math.round(start + (end - start) * weight).toString(16).padStart(2, "0");
      }
      return color;
    }

    const snow = env.snow || env.sky === "snow";
    const rain = !snow && (env.rain || env.sky === "rain");
    const night = !!env.night;
    const cloud = env.sky === "cloud";
    const sun = !night && !rain && !snow && (env.sun || env.sky === "sun");
    const wind = clamp(number(env.wind));
    const hour = clamp(number(env.hour, 12) + number(env.minute) / 60, 0, 24);
    const lowSun = sun ? smooth(4, 6, Math.abs(hour - 12)) : 0;
    const wear = clamp(
      (r.stage === "worn" ? 0.72 : r.stage === "used" ? 0.29 : 0) +
      0.26 * clamp(number(r.wear))
    );

    function tone(color) {
      if (night) return mix(color, "#4b3746", 0.30);
      if (rain || snow || cloud) {
        return mix(color, snow ? "#bcb1ad" : "#a68b7f", rain ? 0.14 : 0.09);
      }
      return mix(color, "#efa765", lowSun * 0.13);
    }

    const time = number(r.time);
    const period = 5.6;
    const turn = ((time % period) + period) % period / period;
    const beat = Math.PI * 2 * turn;
    const phase = (turn + 0.555) % 1;
    const request = r.action === "use" ? 1 : 0;
    let activity = request;

    if (a && a.state) {
      const previous = a.state.seedBagMotion;
      if (previous && previous.stage === r.stage && time > previous.time && time - previous.time < 0.25) {
        const dt = clamp(number(a.dt, time - previous.time), 0.001, 0.08);
        activity = request + (previous.activity - request) * Math.exp(-12 * dt);
      } else if (previous && previous.stage === r.stage && time === previous.time) {
        activity = previous.activity;
      }
      a.state.seedBagMotion = { stage: r.stage, time, activity };
    }

    function gesture(start, raised, lower, end) {
      return activity * smooth(start, raised, phase) * (1 - smooth(lower, end, phase));
    }

    const slack = gesture(0.055, 0.235, 0.895, 0.985);
    const swing = gesture(0.155, 0.377, 0.795, 0.945) * (rain ? 0.96 : 1);
    const mouth = gesture(0.225, 0.417, 0.79, 0.925) * (rain ? 0.83 : snow ? 0.91 : 1);
    const firstSeed = gesture(0.317, 0.465, 0.765, 0.875);
    const secondSeed = gesture(0.344, 0.484, 0.754, 0.868);
    const thirdSeed = gesture(0.367, 0.496, 0.748, 0.863);
    const smallSeed = gesture(0.348, 0.493, 0.75, 0.854);
    const shoot = gesture(0.389, 0.538, 0.715, 0.821) * (rain ? 0.81 : snow ? 0.9 : 1);
    const settle = 0.8 * Math.sin(beat) + 1.6 * (slack - mouth) +
      1.5 * Math.sin(18 * phase) * mouth * (1 - smooth(0.44, 0.57, phase));
    const bend = (0.7 + wind * (1.3 + 1.8 * mouth)) * Math.sin(2 * beat + 0.65);
    const sway = Math.sin(2 * beat - 0.86);
    const chestnut = tone("#69452f");
    const seam = tone("#8b583b");

    const path = data => new Path2D(data);
    const point = (x, y) => `${x} ${y}`;

    function linear(x1, y1, x2, y2, stops) {
      const gradient = c.createLinearGradient(x1, y1, x2, y2);
      for (const [position, color] of stops) gradient.addColorStop(position, color);
      return gradient;
    }

    function radial(x, y, radius, center, edge) {
      const gradient = c.createRadialGradient(x, y, 0, x, y, radius);
      gradient.addColorStop(0, center);
      gradient.addColorStop(1, edge);
      return gradient;
    }

    function line(shape, color, width) {
      c.strokeStyle = color;
      c.lineWidth = width;
      c.stroke(typeof shape === "string" ? path(shape) : shape);
    }

    function paint(shape, color, edge, width = 1) {
      c.fillStyle = color;
      c.fill(shape);
      if (edge) line(shape, edge, width);
    }

    function clipped(shape, draw) {
      c.save();
      c.clip(shape);
      draw();
      c.restore();
    }

    const ax = 55 - 12 * mouth + bend;
    const ay = 94 + 7 * mouth + settle;
    const bx = 178 + 11 * mouth + bend;
    const by = 103 + 5 * mouth + settle;
    const dx = 65 - 9 * mouth + bend;
    const dy = 82 - 19 * mouth + settle;
    const ex = 194 + 10 * mouth + bend;
    const ey = 87 - 18 * mouth + settle;
    const A = point(ax, ay);
    const B = point(bx, by);
    const D = point(dx, dy);
    const E = point(ex, ey);
    const J = "178 218";
    const nearLeft = point(ax + 13, ay - 1);
    const nearMidLeft = point(83 + bend, 111 + 11 * mouth + settle);
    const nearMid = point(108 + bend, 111 + 12 * mouth + settle);
    const nearMidRight = point(133 + bend, 112 + 12 * mouth + settle);
    const nearRight = point(bx - 14, by + 5);
    const near = `C ${nearLeft} ${nearMidLeft} ${nearMid} C ${nearMidRight} ${nearRight} ${B}`;
    const nearReverse = `C ${nearRight} ${nearMidRight} ${nearMid} C ${nearMidLeft} ${nearLeft} ${A}`;
    const farLeft = point(dx + 26, dy - 10);
    const farRight = point(ex - 29, ey - 11);
    const far = `C ${farLeft} ${farRight} ${E}`;
    const sideUpper = point(bx + 10, by - 12);
    const sideRear = point(ex - 4, ey + 14);
    const sideFoldTop = point(bx + 3, by + 18);
    const sideFoldMid = point(182 + 4 * mouth, 138);
    const sideFoldBend = point(189 + 3 * mouth, 159);
    const sideFoldLower = point(198 + 2 * mouth, 182);
    const sideFoldFoot = point(203 + 2 * mouth, 201);
    const side = path(`
      M ${B} C ${sideUpper} ${sideRear} ${E}
      C ${ex + 7} ${ey + 10} ${203 + 8 * mouth} 111 ${207 + 5 * mouth} 134
      C ${212 + 4 * mouth} 153 ${223 + 2 * mouth} 175 220 190
      C 218 207 201 215 ${J}
      Q 188 215 194 210 C ${sideFoldFoot} ${sideFoldLower} ${sideFoldBend}
      C ${sideFoldMid} ${sideFoldTop} ${B} Z
    `);
    const front = path(`
      M ${A} ${near}
      C ${sideFoldTop} ${sideFoldMid} ${sideFoldBend}
      C ${sideFoldLower} ${sideFoldFoot} 194 210 Q 188 215 ${J}
      C 165 222 145 222 127 222 C 103 222 78 222 62 217
      C 45 212 34 201 35 184
      C 36 156 49 130 ${ax - 4} ${ay + 20} Q ${ax - 3} ${ay + 6} ${A} Z
    `);
    const pocket = path(`
      M ${A} Q ${ax + 2} ${dy + 5} ${D} ${far}
      C ${sideRear} ${sideUpper} ${B} ${nearReverse} Z
    `);

    const hx = 61 - 4 * mouth + bend * 1.35;
    const hy = 22 + 8 * mouth + wear * 3 + settle * 0.5;
    const ix = 189 + 4 * mouth + bend * 0.75;
    const iy = 38 + 6 * mouth + wear * 3 + settle * 0.7;
    const hingeAngle = 1.74 * swing;
    const lidView = Math.cos(hingeAngle);
    const lidSweep = Math.sin(hingeAngle) * (0.052 + wind * sway * 0.018);

    function foldPoint(u, v) {
      const along = u / 128;
      return [hx + (ix - hx) * along + v * lidSweep, hy + (iy - hy) * along + v * lidView];
    }

    const L = (u, v) => point(...foldPoint(u, v));
    const crown = `C ${L(26, -6)} ${L(91, -5)} ${L(128, 0)}`;
    const back = path(`
      M ${L(0, 0)} ${crown}
      C ${ix + 7} ${iy + 8} ${ex - 2} ${ey - 9} ${E}
      C ${farRight} ${farLeft} ${D}
      C ${dx - 2} ${dy - 11} ${hx - 9} ${hy + 12} ${L(0, 0)} Z
    `);
    const lid = path(`
      M ${L(0, 0)} ${crown}
      C ${L(136, 8)} ${L(139, 41)} ${L(135, 60)}
      Q ${L(134, 65)} ${L(130, 67)}
      C ${L(111, 77)} ${L(94, 91)} ${L(79, 96)}
      Q ${L(70, 101)} ${L(61, 97)}
      C ${L(38, 89)} ${L(11, 75)} ${L(-7, 65)}
      Q ${L(-11, 62)} ${L(-10, 56)}
      C ${L(-9, 36)} ${L(-7, 12)} ${L(0, 0)} Z
    `);

    function drop(x, y, size, angle) {
      c.save();
      c.translate(x, y);
      c.rotate(angle);
      c.scale(size, size);
      paint(
        path("M 0 -5 C 1.5 -4 4 -1 4 1.5 C 4 4 -0.5 5 -2.6 3.4 C -5 1.7 -2.2 -2.7 0 -5 Z"),
        linear(-2, -4, 2, 4, [[0, "#edf4dcdb"], [0.5, "#d6edde57"], [1, "#557c787e"]]),
        "#67534373", 1
      );
      line("M -1.5 -1.8 Q -2.6 -0.1 -2.3 1.1", "#fff7dfdf", 1.15);
      c.restore();
    }

    function drawLid() {
      if (lidView > 0.19) {
        clipped(front, () => {
          c.save();
          c.translate(1.5, 4.6);
          c.globalAlpha *= 0.23 * lidView;
          paint(lid, tone("#5e352c"), tone("#734436"), 4);
          c.restore();
        });
      }

      const sideUp = lidView >= 0;
      const light = sideUp ? "#ffe6b7" : "#e3bc87";
      const middle = sideUp ? "#eab77c" : "#b47b52";
      const dark = sideUp ? "#b97c4e" : "#875338";
      paint(lid, linear(hx + 14, hy - 12, ix - 10, hy + 102 * lidView, [
        [0, tone(light)], [0.58, tone(middle)], [1, tone(dark)]
      ]));

      clipped(lid, () => {
        paint(lid, radial(hx + 19, hy + 13, 99,
          night ? "#f6c58b46" : sun ? "#fff1c997" : "#fff0c975", "#ffe1ac00"));
        paint(path(`
          M ${L(-10, 56)} Q ${L(19, 76)} ${L(61, 92)}
          Q ${L(70, 95)} ${L(78, 91)}
          C ${L(104, 81)} ${L(124, 65)} ${L(137, 57)}
          L ${L(141, 91)} L ${L(70, 108)} L ${L(-17, 74)} Z
        `), sideUp ? "#8a4d352d" : "#ffda9e58");

        if (lidView > 0.16) {
          c.save();
          c.globalAlpha *= smooth(0.16, 0.55, lidView);
          line(`M ${L(65, 87)} Q ${L(75, 90)} ${L(83, 84)}`, tone("#ffe1a6"), 3.2);
          line(`M ${L(65, 85)} Q ${L(75, 88)} ${L(83, 82)}`, tone("#955e3c"), 2.2);
          c.restore();
        }

        if (rain && lidView > 0.24) {
          drop(...foldPoint(28, 26 + 3 * sway), 0.83, 0.18);
          drop(...foldPoint(100, 43 - 4 * sway), 0.66, -0.12);
        }

        if (snow) {
          paint(path(`
            M ${hx - 3} ${hy - 4}
            C ${hx + 8} ${hy - 8} ${hx + 25} ${hy - 6} ${hx + 42} ${hy - 3}
            Q ${hx + 45} ${hy + 4} ${hx + 35} ${hy + 5}
            Q ${hx + 23} ${hy + 5} ${hx + 17} ${hy + 9}
            Q ${hx + 11} ${hy + 8} ${hx + 5} ${hy + 10}
            Q ${hx - 2} ${hy + 8} ${hx - 3} ${hy - 4} Z
          `), linear(hx, hy, hx + 15, hy + 11, [
            [0, tone("#fffaec")], [1, tone("#cec4bf")]
          ]));
        }
      });

      line(lid, chestnut, 4.2);
      line(`M ${L(4, 3)} C ${L(24, -1)} ${L(59, -3)} ${L(78, 1)}`,
        tone(sideUp ? "#fff0c5" : "#ddaf79"), 2.4);
      if (lidView > 0.34) {
        line(`M ${L(-7, 51)} C ${L(-6, 38)} ${L(-4, 20)} ${L(1, 10)}`,
          "#fff0c385", 2.0);
      }
    }

    function drawSeed(x, y, angle, size, pale, split) {
      c.save();
      c.translate(x, y);
      c.rotate(angle);
      c.scale(size, size);
      const shell = path(`
        M 3 -26 C 8 -29 12 -24 15 -17
        C 22 -5 21 8 14 15 C 6 23 -9 21 -16 12
        C -24 1 -16 -15 3 -26 Z
      `);

      paint(shell, linear(-15, -20, 16, 18, [
        [0, tone(pale ? "#f2be79" : "#e7a36a")],
        [0.32, tone(pale ? "#ce8b48" : "#bd713e")],
        [0.69, tone(pale ? "#9c572c" : "#8c492d")],
        [1, tone("#60352b")]
      ]), tone("#563328"), 3.5);

      clipped(shell, () => {
        paint(path(`
          M 5 -25 C 1 -17 -9 -10 -10 0 C -15 10 -9 16 -3 20
          C -24 15 -24 -3 -10 -17 Z
        `), linear(-16, -13, 2, 14, [[0, "#ffdfa378"], [1, "#ffc28200"]]));
        line("M -12 -6 Q -8 -15 0 -19", night ? "#f7d5968f" : "#ffe0a9c7", 2.6);
        line("M 16 5 Q 14 14 5 16", tone("#d19b69"), 1.7);
        if (split) {
          line("M 3 -25 Q 5 -17 11 -14 L 8 -9", tone("#f0bd7a"), 4);
          line("M 4 -25 Q 6 -18 12 -15 L 9 -10", tone("#5a352a"), 2.15);
        } else {
          line("M 8 -20 C 11 -12 10 -4 5 2", tone("#8a4b2e"), 1.85);
        }
      });
      c.restore();
    }

    function drawShoot(x, y) {
      if (shoot <= 0.015) return;
      const size = 0.18 + 0.82 * shoot;
      c.save();
      c.translate(x, y);
      c.rotate(0.036 + (0.057 + wind * 0.105) * sway + (rain ? 0.09 : 0));
      c.scale(0.82 + 0.18 * size, size);
      c.globalAlpha *= smooth(0.015, 0.18, shoot);

      const stem = "M 0 4 C -3 -12 -2 -22 2 -34 C 4 -42 9 -49 12 -55";
      const moss = tone("#46522d");
      line(stem, moss, 6.05);
      line(stem, linear(-4, -43, 7, -12, [[0, tone("#c9dd75")], [1, tone("#8a9d4c")]]), 2.9);

      const left = path(`
        M 3 -34 C -11 -32 -26 -42 -28 -55
        Q -29 -59 -24 -60 C -11 -62 2 -51 3 -34 Z
      `);
      const right = path(`
        M 7 -44 C 3 -56 14 -68 28 -72
        Q 34 -74 34 -68 C 35 -54 23 -43 7 -44 Z
      `);
      paint(left, linear(-25, -59, 2, -34, [
        [0, tone("#d4e68b")], [0.5, tone("#a5bd59")], [1, tone("#687c3a")]
      ]), moss, 3.3);
      paint(right, linear(17, -72, 29, -44, [
        [0, tone("#e1ed92")], [0.47, tone("#aabd5c")], [1, tone("#71823e")]
      ]), moss, 3.45);

      line("M -21 -54 Q -12 -49 -3 -39", tone("#dce79b"), 1.65);
      line("M 12 -49 Q 19 -61 27 -65", tone("#e6edaa"), 1.85);
      if (night || rain) {
        clipped(right, () => {
          paint(right, radial(26, -64, 12, "#f4ffc66c", "#f4ffc600"));
        });
      }
      c.restore();
    }

    c.save();
    c.lineJoin = "round";
    c.lineCap = "round";

    paint(side, linear(231, 116, 175, 182, [
      [0, tone("#dfa772")], [0.37, tone("#b57b50")],
      [0.73, tone("#986142")], [1, tone("#754a3b")]
    ]));
    clipped(side, () => {
      paint(path(`
        M ${ex} ${ey} C ${ex + 3} ${ey + 22} 204 141 207 159
        Q 213 195 178 218 C 200 197 190 175 184 151 L ${B} Z
      `), linear(179, 149, 212, 159, [
        [0, "#64403558"], [0.74, "#72463a49"], [1, "#edb48128"]
      ]));
      line(`M ${ex + 5} ${ey + 14} C 207 127 211 151 215 172 Q 222 194 206 204`,
        night ? "#c99a7dbf" : "#ebbd8baf", 2.45);
      line("M 203 151 C 207 171 213 190 201 201", "#f2bf8f6d", 2);
    });
    line(side, chestnut, 4.2);

    paint(back, linear(hx, hy, ex, ey + 10, [
      [0, tone("#d9aa75")], [0.48, tone("#c38d60")], [1, tone("#946040")]
    ]), chestnut, 4.0);
    if (lidView <= 0) drawLid();

    paint(pocket, linear(106, dy - 7, 139, by + 35, [
      [0, tone("#996544")], [0.39, tone("#73482f")], [1, tone("#4f3029")]
    ]), chestnut, 3.65);
    clipped(pocket, () => {
      line(`M ${ax + 4} ${ay} Q ${dx + 1} ${dy + 9} ${point(dx + 2, dy + 3)}
        C ${dx + 30} ${dy - 6} ${ex - 25} ${ey - 8} ${ex - 3} ${ey + 3}`,
        tone("#e8b982"), 2.65);
      line(`M ${ex - 6} ${ey + 8} Q ${ex - 14} ${ey + 21} ${bx + 5} ${by - 2}`,
        tone("#ad7951"), 2.3);
    });

    if (firstSeed > 0.01) {
      drawSeed(94 - 3 * firstSeed + bend, 147 - 51 * firstSeed + 1.4 * firstSeed * sway,
        -0.41 - 0.15 * firstSeed, 0.91, true, false);
    }
    if (secondSeed > 0.01) {
      drawSeed(158 + 4 * secondSeed + bend, 147 - 48 * secondSeed - 1.8 * secondSeed * sway,
        0.34 + 0.12 * secondSeed, 1, false, false);
    }
    if (thirdSeed > 0.01) {
      drawSeed(75 - 5 * thirdSeed + bend, 151 - 39 * thirdSeed - thirdSeed * sway,
        -0.67 + 0.13 * thirdSeed * sway, 0.79, false, false);
    }
    if (smallSeed > 0.01) {
      const x = 129 + bend - 1.3 * sway * smallSeed;
      const y = 150 - 44 * smallSeed + 1.6 * sway * smallSeed;
      drawShoot(x + 8, y - 15);
      drawSeed(x, y, 0.17 + 0.07 * sway, 0.96, true, true);
    }

    const paper = linear(65, 111, 172, 225, [
      [0, tone(mix("#ffdfab", "#d6b58a", wear * 0.3))],
      [0.39, tone("#efbd82")],
      [0.73, tone(mix("#d9a170", "#be8a63", wear * 0.3))],
      [1, tone("#a66d50")]
    ]);
    paint(front, paper);

    clipped(front, () => {
      paint(front, radial(72, 145, 125,
        night ? "#ffe2aa61" : sun ? "#fff2ccaf" : "#fff1c99a", "#ffe6b900"));
      paint(front, radial(196, 216, 75, "#76515a47", "#76515a00"));

      paint(path(`
        M 32 180 C 42 202 64 208 96 212 C 132 218 167 215 193 205
        L 209 230 L 33 231 Z
      `), linear(92, 203, 98, 224, [
        [0, "#9c62430c"], [0.55, "#955d4236"], [1, "#78463663"]
      ]));
      line("M 47 198 C 55 206 67 209 84 211", "#ffdfad82", 2.25);
      line("M 158 216 Q 178 215 190 206", "#f6c79785", 2.15);
      line(`M ${ax - 1} ${ay + 29} C 48 141 41 158 40 177`,
        night ? "#e3b68a93" : "#ffe7bba4", 2.35);

      const lip = path(`
        M ${A} ${near}
        C ${bx - 10} ${by + 10} 142 ${122 + 12 * mouth + settle} 109 ${119 + 12 * mouth + settle}
        C 85 ${118 + 10 * mouth + settle} ${ax + 10} ${ay + 5} ${A} Z
      `);
      paint(lip, linear(90, ay, 111, ay + 32, [
        [0, tone("#ffe8ba")], [0.57, tone("#f6cd99")], [1, tone("#b98154")]
      ]));
      line(`M ${ax + 6} ${ay + 2}
        C ${ax + 18} ${ay + 3} 86 ${113 + 11 * mouth + settle} 110 ${114 + 12 * mouth + settle}
        Q 143 ${115 + 12 * mouth + settle} ${bx - 9} ${by + 4}`,
        tone("#ffe8b6"), 2.55);

      if (wear > 0.16) {
        c.save();
        c.globalAlpha *= smooth(0.16, 0.85, wear) * 0.68;
        paint(path("M 52 188 Q 64 201 83 202 Q 70 208 58 200 Q 53 196 52 188 Z"),
          linear(55, 187, 77, 205, [[0, "#f8d6a583"], [1, "#fff0c231"]]));
        line("M 168 194 Q 178 191 181 186", "#8a5b4369", 1.9);
        line("M 169 196 Q 176 194 180 191", "#ffdfa56d", 1.6);
        c.restore();
      }

      if (rain) {
        drop(63, 144 + 5 * sway, 0.95, -0.12);
        drop(166, 161 - 3 * sway, 0.64, 0.25);
      } else if (snow && mouth > 0.1) {
        paint(path(`
          M ${ax - 3} ${ay - 2}
          Q ${ax + 11} ${ay - 5} ${ax + 29} ${ay + 7}
          Q ${ax + 24} ${ay + 13} ${ax + 15} ${ay + 9}
          Q ${ax + 7} ${ay + 10} ${ax - 3} ${ay + 5} Z
        `), linear(ax, ay, ax + 16, ay + 10, [
          [0, tone("#fff9e9")], [1, tone("#ded2c5")]
        ]));
      }
    });
    line(front, chestnut, 4.25);

    c.save();
    c.translate(112 + 0.42 * bend, 169 + 0.44 * settle);
    c.rotate(-0.095);
    c.scale(0.9, 0.86);
    const stamp = path(`
      M -3 17 C -3 10 -4 2 -7 -3
      C -19 -3 -25 -12 -24 -22 C -14 -24 -4 -16 -2 -8
      C 1 -19 11 -26 23 -27 C 24 -15 17 -6 5 -3
      C 2 4 3 12 3 17 Q 0 20 -3 17 Z
    `);
    c.save();
    c.translate(0.35, 2.05);
    paint(stamp, tone("#f7d49a"), tone("#f8d9a4"), 2.7);
    c.restore();
    paint(stamp, linear(-9, -22, 11, 17, [
      [0, tone("#ac754b")], [0.38, tone("#c88d58")], [1, tone("#dfac73")]
    ]), tone("#b47c51"), 1.7);
    line("M 3 -5 Q 8 -15 17 -21 M -7 -6 Q -12 -13 -18 -17", "#efd19b72", 1.5);
    c.restore();

    if (lidView > 0) drawLid();

    const leftCordX = ax + 1.7;
    const leftCordY = ay + 16;
    const rightCordX = 199 + 5 * mouth + bend * 0.66;
    const rightCordY = 113 + 5 * mouth + 0.6 * settle;
    const knotX = 135 + 41 * slack + 0.6 * bend + 2 * slack * sway;
    const knotY = 115 + 32 * slack + 0.75 * settle + 2.8 * slack * Math.sin(beat - 0.8);
    const cord = path(`
      M ${leftCordX} ${leftCordY}
      C ${leftCordX + 18} ${leftCordY - 1 + 7 * slack}
        ${knotX - 27} ${knotY + 4 * slack} ${knotX} ${knotY}
      C ${knotX + 14} ${knotY + 6 * slack + 1}
        ${rightCordX - 9} ${rightCordY + 7 * slack + 2} ${rightCordX} ${rightCordY}
    `);

    function hemp(shape, width, light) {
      line(shape, tone("#744826"), width);
      line(shape, tone("#bd8c53"), width - 2.2);
      c.save();
      c.translate(-0.25, -0.75);
      line(shape, tone(light), Math.max(1.1, width * 0.24));
      c.restore();
    }

    line(`M ${leftCordX} ${leftCordY - 2} l -1 4
      M ${rightCordX} ${rightCordY - 2} l 1 3`, seam, 5.9);
    hemp(cord, 6.2, "#f3cc88");

    c.save();
    c.translate(knotX, knotY);
    c.rotate(-0.14 + slack * (0.56 + (0.13 + 0.18 * wind) * sway));
    const tail = path(`
      M 1 1 C 9 7 3 14 ${8 + 7 * slack} ${22 + 3 * slack}
      M -2 2 C -6 7 -7 13 ${-13 + 4 * slack} ${15 + 5 * slack}
    `);
    const loop = path(`
      M 1 1 C -7 -2 -12 ${-13 - 5 * slack} -20 ${-12 - 7 * slack}
      C -29 ${-12 - 5 * slack} -25 -2 -15 0
      Q -5 3 1 1
    `);
    hemp(tail, 5.25, "#dab174");
    hemp(loop, 5.55, "#f1cb89");
    paint(path("M -7 -2 C -6 -7 1 -7 5 -4 C 10 -1 7 5 1 6 C -3 7 -9 4 -7 -2 Z"),
      linear(-5, -5, 5, 5, [[0, tone("#f6d69b")], [0.53, tone("#cd9d62")], [1, tone("#986238")]]),
      tone("#744826"), 2.45);
    line("M -3 -4 Q 1 -2 2 3", tone("#f7dca2"), 1.6);
    c.restore();

    c.restore();
  }
});
