Kaka.define({
  name: "齿轮加工厂",
  type: "object",
  use: "harvest",
  draw: (() => {
    const tau = Math.PI * 2;
    const paths = new Map();
    let wheels;

    const clamp = n => Math.max(0, Math.min(1, n));
    const finite = (n, fallback = 0) => Number.isFinite(n) ? n : fallback;
    const wrap = (n, period) => ((n % period) + period) % period;
    const smooth = (lo, hi, n) => {
      const u = clamp((n - lo) / (hi - lo));
      return u * u * (3 - 2 * u);
    };

    function path(d) {
      if (typeof d !== "string") return d;
      if (!paths.has(d)) paths.set(d, new Path2D(d));
      return paths.get(d);
    }

    function mix(from, to, amount) {
      const x = parseInt(from.slice(1), 16);
      const y = parseInt(to.slice(1), 16);
      let hex = "#";
      for (const shift of [16, 8, 0]) {
        const lo = (x >> shift) & 255;
        const hi = (y >> shift) & 255;
        hex += Math.round(lo + (hi - lo) * amount).toString(16).padStart(2, "0");
      }
      return hex;
    }

    function placed(p, x, y, angle = 0) {
      const result = new Path2D();
      const cs = Math.cos(angle);
      const sn = Math.sin(angle);
      result.addPath(p, { a: cs, b: sn, c: -sn, d: cs, e: x, f: y });
      return result;
    }

    function teeth(count, pitch, addendum, clearance) {
      const p = new Path2D();
      const step = tau / count;
      const tip = pitch + addendum;
      const root = pitch - clearance;
      p.moveTo(root * Math.cos(-step / 2), root * Math.sin(-step / 2));
      for (let i = 0; i < count; i++) {
        const m = i * step;
        const at = (r, f) => [r * Math.cos(m + f * step), r * Math.sin(m + f * step)];
        p.arc(0, 0, root, m - step * 0.5, m - step * 0.35);
        p.quadraticCurveTo(...at(root, -0.3), ...at(root + 0.75, -0.27));
        p.lineTo(...at(tip - 0.9, -0.18));
        p.quadraticCurveTo(...at(tip, -0.16), ...at(tip, -0.115));
        p.arc(0, 0, tip, m - step * 0.115, m + step * 0.115);
        p.quadraticCurveTo(...at(tip, 0.16), ...at(tip - 0.9, 0.18));
        p.lineTo(...at(root + 0.75, 0.27));
        p.quadraticCurveTo(...at(root, 0.3), ...at(root, 0.35));
        p.arc(0, 0, root, m + step * 0.35, m + step * 0.5);
      }
      p.closePath();
      return p;
    }

    function spokes(inner, outer) {
      const p = new Path2D();
      for (let i = 0; i < 3; i++) {
        const m = i * tau / 3 + 0.27;
        const at = (r, d) => [r * Math.cos(m + d), r * Math.sin(m + d)];
        p.moveTo(...at(inner + 1.8, -0.7));
        p.quadraticCurveTo(...at(outer - 0.4, -0.87), ...at(outer, -0.62));
        p.arc(0, 0, outer, m - 0.62, m + 0.62);
        p.quadraticCurveTo(...at(outer - 0.2, 0.88), ...at(inner + 2, 0.72));
        p.quadraticCurveTo(...at(inner, 0.68), ...at(inner, 0.5));
        p.arc(0, 0, inner, m + 0.5, m - 0.5, true);
        p.quadraticCurveTo(...at(inner, -0.66), ...at(inner + 1.8, -0.7));
        p.closePath();
      }
      return p;
    }

    function wheel(count, radius, inner, outer) {
      const outline = teeth(count, radius, 4.1, 5.65);
      const openings = spokes(inner, outer);
      const face = new Path2D(outline);
      face.addPath(openings);
      return { outline, openings, face };
    }

    const large = { x: 51, y: 56 };
    const small = { x: 109, y: 70 };
    const axis = Math.atan2(small.y - large.y, small.x - large.x);
    const pitch = Math.hypot(small.x - large.x, small.y - large.y) / 20;

    function movement(time, running, state) {
      const period = 4.6;
      const idleRate = tau / 20;
      const runRate = tau * 2 / period;
      const target = running ? 1 : 0;
      let m = state && state.gearFactory;
      const dt = m ? time - m.time : 0;

      if (!m || dt < 0 || dt > 0.5) {
        m = {
          time,
          power: target,
          cycle: running ? wrap(time, period) / period : 0,
          turn: running ? wrap(time, period) * runRate : wrap(time, 40) * idleRate
        };
        if (state) state.gearFactory = m;
      } else if (dt > 0) {
        const response = running ? 6 : 3.6;
        const blend = -Math.expm1(-response * dt);
        const mean = target + (m.power - target) * blend / (response * dt);
        m.power = clamp(m.power + (target - m.power) * blend);
        m.cycle = wrap(m.cycle + mean * dt / period, 1);
        m.turn = wrap(m.turn + (idleRate + (runRate - idleRate) * mean) * dt, tau * 2);
        m.time = time;
      }
      return m;
    }

    return function draw(c, env, r, a) {
      if (!wheels) {
        wheels = [
          wheel(12, pitch * 12, 12.7, 24.8),
          wheel(8, pitch * 8, 7.7, 14.5),
          teeth(7, 8.6, 1.7, 1.8)
        ];
      }

      const time = finite(r.time);
      const rain = env.rain || env.sky === "rain";
      const snow = env.snow || env.sky === "snow";
      const night = Boolean(env.night);
      const cloud = env.sky === "cloud";
      const wind = clamp(finite(env.wind));
      const cold = clamp((14 - finite(env.temperature, 17)) / 20);
      const stagePhase = clamp(finite(r.phase));
      const wear = clamp(
        (r.stage === "worn" ? 0.68 + 0.15 * stagePhase : r.stage === "used" ? 0.28 + 0.1 * stagePhase : 0) +
        0.17 * clamp(finite(r.wear))
      );
      const m = movement(time, r.action === "use", a && a.state);
      const cycle = m.cycle;
      const power = m.power;
      const turn = m.turn + 0.045 * power * Math.sin(tau * cycle);
      const vent = power * (smooth(0.37, 0.44, cycle) - smooth(0.55, 0.67, cycle));
      const lamp = clamp(0.16 + 0.69 * power + 0.13 * vent + (env.hover ? 0.09 : 0));
      const shade = night ? 0.32 : rain || snow ? 0.08 : cloud ? 0.04 : 0;
      const lit = color => mix(color, "#493c4b", shade);
      const roof = color => lit(mix(color, "#643e34", rain ? 0.14 : 0));

      function gradient(x1, y1, x2, y2, ...colors) {
        const g = c.createLinearGradient(x1, y1, x2, y2);
        colors.forEach((color, i) => g.addColorStop(i / (colors.length - 1), color));
        return g;
      }

      function paint(d, fill, edge, width = 2, rule = "nonzero") {
        const p = path(d);
        if (fill) {
          c.fillStyle = fill;
          c.fill(p, rule);
        }
        if (edge) {
          c.lineWidth = width;
          c.strokeStyle = edge;
          c.stroke(p);
        }
      }

      function oval(x, y, rx, ry, fill, edge, width = 2) {
        const p = new Path2D();
        p.ellipse(x, y, rx, ry, 0, 0, tau);
        paint(p, fill, edge, width);
      }

      function arc(x, y, radius, start, end, color, width) {
        const p = new Path2D();
        p.arc(x, y, radius, start, end);
        paint(p, null, color, width);
      }

      function inside(d, render) {
        c.save();
        c.clip(path(d));
        render();
        c.restore();
      }

      const shell = `M34 105 Q34 98 41 94 L74 77 Q79 74 86 75
        L219 87 Q229 88 229 99 V191 Q229 200 222 204 L191 219
        Q185 222 176 221 L47 209 Q34 208 34 196 Z`;
      const lowerRoof = `M20 93 Q20 89 26 86 L63 65 Q67 62 74 63
        L229 78 Q236 79 236 84 V90 Q236 96 230 99 L199 116
        Q195 119 190 119 L28 103 Q20 102 20 97 Z`;
      const lowerSlope = `M20 93 Q20 89 26 86 L63 65 Q67 62 74 63
        L229 78 Q236 79 236 84 Q236 87 230 90 L198 108
        Q194 111 188 110 L28 95 Q22 95 20 93 Z`;
      const upperRoof = `M47 67 Q47 63 52 59 L75 37 Q80 33 87 34
        L215 46 Q223 47 223 52 V62 Q223 69 217 74 L201 87
        Q196 92 189 91 L55 79 Q47 78 47 72 Z`;
      const upperSlope = `M47 67 Q47 63 52 59 L75 37 Q80 33 87 34
        L215 46 Q223 47 223 52 Q223 56 218 60 L200 76
        Q195 80 189 79 L55 67 Q50 67 47 67 Z`;
      const caseEdge = "#715045";
      const roofEdge = "#593529";

      c.save();
      c.lineJoin = "round";
      c.lineCap = "round";

      paint(shell, gradient(44, 99, 165, 229,
        lit("#fff7e2"), lit("#f4e6cc"), lit(mix("#e3cbae", "#dbc0aa", wear * 0.45))));
      inside(shell, () => {
        paint(`M178 102 L234 77 V206 L184 229 V133 Q184 109 178 102 Z`,
          gradient(180, 128, 230, 176, lit("#d9bea4"), lit("#eedabf"), lit("#ae8d7d")));
        paint(`M28 96 L191 110 L233 86 V104 L190 128 L28 111 Z`,
          gradient(0, 101, 0, 121, "rgba(99,57,46,0.32)", "rgba(99,57,46,0)"));
        paint(`M42 200 Q44 204 52 205 L175 217 Q182 218 188 215 L221 199`,
          null, lit("#f3ddbe"), 2.3);
        paint(`M187 125 Q189 129 189 136 V205`, null, "rgba(255,235,203,0.34)", 1.9);
        paint("M39 124 V183", null, lit("#fff4dc"), 2.7);
      });
      paint(shell, null, caseEdge, 4.4);

      c.save();
      c.transform(1, 0.093, 0, 1, 36, 98);
      const bezel = `M6 36 Q6 11 32 11 H115 Q143 11 143 37 V77
        Q143 103 117 103 H32 Q6 103 6 78 Z`;
      const bay = `M10 36 Q10 15 33 15 H115 Q139 15 139 37 V77
        Q139 99 116 99 H32 Q10 99 10 78 Z`;

      paint(bezel, gradient(20, 12, 113, 111, lit("#c9a688"), lit("#e8cfaa"), lit("#fff0d4")),
        "#a1816b", 1.8);
      paint(bay, gradient(34, 12, 114, 106, lit("#4d302a"), lit("#66463b"), lit("#8b6450")),
        "#654236", 2.1);

      inside(bay, () => {
        paint(`M13 45 V35 Q13 18 34 18 H115 Q127 18 133 26`,
          null, "rgba(43,24,25,0.28)", 4);
        paint(`M17 88 Q22 96 35 96 H114 Q130 96 134 86`,
          null, "rgba(255,220,159,0.22)", 1.7);

        const gears = [
          { geometry: wheels[0], x: large.x, y: large.y, r: pitch * 12, angle: axis + turn, hub: 10.2 },
          { geometry: wheels[1], x: small.x, y: small.y, r: pitch * 8,
            angle: axis + Math.PI + Math.PI / 8 - turn * 1.5, hub: 6.1 }
        ];

        for (const g of gears) {
          paint(placed(g.geometry.outline, g.x + 1.5, g.y + 3.2, g.angle), "rgba(43,24,24,0.41)");
          paint(placed(g.geometry.face, g.x + 1.1, g.y + 2.1, g.angle), lit("#9f622d"), null, 0, "evenodd");
        }

        for (const g of gears) {
          const { x, y, angle, hub, geometry } = g;
          const big = geometry === wheels[0];
          const metal = gradient(x - g.r, y - g.r, x + g.r * 0.8, y + g.r,
            lit(big ? "#ffebaa" : "#ffdf91"), lit(big ? "#e9b756" : "#d9a24a"),
            lit("#ae7035"), lit("#e4b16d"));

          paint(placed(geometry.face, x, y, angle), metal, null, 0, "evenodd");
          paint(placed(geometry.outline, x, y, angle), null, "#795026", big ? 2.15 : 1.85);
          paint(placed(geometry.openings, x, y, angle), null,
            gradient(x, y - g.r, x, y + g.r, lit("#8c582c"), lit("#ffe2a1")), big ? 2 : 1.45);
          arc(x, y, g.r - (big ? 7.7 : 6.6), 3.72, 5, lit("#ffe8a7"), big ? 1.75 : 1.4);
          arc(x, y, g.r - (big ? 7.7 : 6.6), 0.65, 1.48, lit("#c98a4d"), 1.3);

          oval(x, y + 0.8, hub + 1, hub + 0.65, lit("#976031"));
          oval(x, y, hub, hub - 0.35, gradient(x - hub, y - hub, x + hub, y + hub,
            lit("#fff1bf"), lit("#dca34f"), lit("#a46231")), "#80512b", 1.7);
          paint(placed(path(big ? "M-4.2 0 H4.2" : "M-2.2 0 H2.2"), x, y, angle + 0.55),
            null, lit("#8e5d38"), big ? 1.8 : 1.45);
        }

        if (night || power > 0.05) {
          const glow = c.createRadialGradient(113, 31, 1, 113, 31, 13);
          glow.addColorStop(0, `rgba(174,224,134,${lamp * (night ? 0.37 : 0.2)})`);
          glow.addColorStop(1, "rgba(174,224,134,0)");
          oval(113, 31, 13, 13, glow);
        }
        paint("M110 27 H116 A4 4 0 0 1 116 35 H110 A4 4 0 0 1 110 27 Z",
          gradient(108, 26, 118, 35, lit("#423c2e"), lit("#aa8050")), "#432e27", 1.6);
        oval(113, 30.7, 4.2, 2.3, gradient(113, 28, 113, 33,
          mix("#779066", "#ecffbb", lamp), mix("#4b6452", "#94c16e", lamp)));
      });

      if (wear > 0.2) {
        c.save();
        c.globalAlpha *= wear * 0.48;
        paint("M17 106 Q23 108 34 108 M129 10 Q135 12 138 16",
          null, "#af8b73", 1.45);
        c.restore();
      }
      c.restore();

      c.save();
      c.transform(0.76, -0.38, 0, 1, 185, 116);
      const intake = `M15 32 Q15 26 21 26 H38 Q44 26 44 32 V44
        Q44 50 38 50 H21 Q15 50 15 44 Z`;
      const outlet = `M15 64 Q15 58 21 58 H39 Q45 58 45 64 V79
        Q45 85 38 85 H22 Q15 85 15 79 Z`;
      paint(`M10 31 Q10 21 20 21 H39 Q50 21 50 32 V79
        Q50 90 39 90 H20 Q10 90 10 80 Z`,
        gradient(10, 34, 55, 87, lit("#f2ddbb"), lit("#c29c7f"), lit("#e9cdb0")),
        "#a27b64", 2.3);
      paint(intake, gradient(18, 26, 42, 51, lit("#503328"), lit("#895b3e")), "#75503b", 1.8);
      paint(outlet, gradient(18, 58, 43, 83, lit("#59392c"), lit("#81553b")), "#75503b", 1.8);

      const travel = 29 * smooth(0.09, 0.41, cycle);
      inside(intake, () => {
        for (const offset of [travel, travel - 29]) {
          c.save();
          c.translate(0, offset);
          paint("M18 34 L22 30 H38 Q41 30 41 33 V43 L37 47 H20 Q18 47 18 44 Z",
            gradient(18, 30, 39, 48, lit("#ffe5ad"), lit("#dea168"), lit("#b77749")), "#835536", 1.65);
          paint("M22 33 H37 Q39 33 39 36 V41 Q38 43 35 43 H23 Q21 43 21 41 V36 Q21 34 22 33 Z",
            gradient(23, 33, 36, 43, lit("#fff0c5"), lit("#e6b781")));
          paint("M25 38 Q30 35 35 38", null, lit("#b68051"), 1.15);
          c.restore();
        }
        paint("M16 46 Q19 49 23 49 H39 Q42 49 44 46",
          null, "rgba(255,209,147,0.48)", 2.1);
      });

      const take = smooth(0.095, 0.23, cycle);
      const deliver = smooth(0.56, 0.74, cycle);
      const settle = smooth(0.68, 0.76, cycle) - smooth(0.76, 0.88, cycle);
      const productY = 73 + 25 * (take - deliver) - 2.8 * settle;
      inside(outlet, () => {
        const product = placed(wheels[2], 30.5, productY, 0.2 + 1.11 * (take - deliver));
        paint(product, gradient(21, productY - 9, 39, productY + 9,
          lit("#ffe3aa"), lit("#dfac73"), lit("#bb7a4b")), "#865333", 1.65);
        oval(30.5, productY, 2.5, 2.4, lit("#815238"), lit("#edc48d"), 1.15);
      });
      c.save();
      c.translate(0, 1.65 * settle * power);
      paint(`M13 78 Q14 77 17 78 Q29 81 43 78 Q47 77 47 81
        Q47 86 42 88 H21 Q14 87 13 83 Z`,
        gradient(15, 76, 41, 91, roof("#cd9464"), roof("#875135")), "#704732", 2.05);
      paint("M18 81 Q29 84 42 81", null, lit("#e6b177"), 1.45);
      c.restore();
      c.restore();

      paint(lowerRoof, gradient(29, 89, 219, 117,
        roof("#b77c52"), roof("#925937"), roof("#754330")), roofEdge, 4.45);
      paint(lowerSlope, gradient(45, 61, 170, 117,
        roof("#e2b187"), roof("#bc8154"), roof("#9c603f")));
      inside(lowerSlope, () => {
        paint("M42 72 L194 82 L224 66 L220 79 L194 100 L50 85 Z",
          gradient(0, 76, 0, 101, "rgba(80,39,31,0.42)", "rgba(80,39,31,0)"));
        paint("M26 91 L186 107 Q192 108 198 105 L229 87",
          null, roof("#ecc198"), 2.4);
      });
      paint("M195 111 L225 94", null, lit("#a36a51"), 1.65);

      paint(upperRoof, gradient(51, 63, 200, 93,
        roof("#b97d52"), roof("#9c603d"), roof("#754730")), roofEdge, 4.4);
      paint(upperSlope, gradient(64, 38, 164, 86,
        roof("#edbb8d"), roof("#cd9566"), roof("#a66a48")));
      inside(upperSlope, () => {
        paint("M53 63 L76 41 Q81 37 88 38 L208 49",
          null, roof("#f4cc9f"), 2.05);
        paint("M54 65 L190 77 Q195 77 200 74 L217 60",
          null, roof("#e4b58a"), 2.35);
      });
      paint("M198 82 L218 66", null, lit("#b78060"), 1.6);

      if (rain && !snow) {
        inside(upperSlope, () => {
          c.save();
          c.globalAlpha *= night ? 0.52 : 0.75;
          paint("M61 59 L79 42 Q83 39 90 40 L136 44", null, "#ffe0bb", 1.65);
          for (let i = 0; i < 3; i++) {
            const slide = wrap(wrap(time, 8) * 0.5 + i * 0.33, 1);
            const x = 100 + i * 43 - slide * 14;
            const y = 45 + i * 4 + slide * 19;
            c.save();
            c.globalAlpha *= Math.sin(Math.PI * slide);
            oval(x, y, 1.1, 2.5, "#ffe3c5");
            c.restore();
          }
          c.restore();
        });
        const bead = 0.55 + 0.4 * Math.sin(tau * wrap(time, 2.3) / 2.3);
        oval(185, 117.8 + bead, 1.7, 1.7 + bead,
          gradient(183, 117, 187, 122, "#fff0d3", "#9a796d"), "#805943", 0.9);
      }

      if (snow) {
        const powder = gradient(59, 40, 167, 101, lit("#fffaf0"), lit("#eee7e0"), lit("#cfc2c3"));
        inside(lowerSlope, () => {
          paint(`M24 88 Q37 87 47 91 Q59 90 70 94 Q86 94 104 98
            Q112 100 123 99 L143 106 L25 99 Z`, powder);
        });
        inside(upperSlope, () => {
          paint(`M49 64 L77 36 L145 40 Q139 45 129 46 Q119 45 112 50
            Q102 55 88 53 Q80 54 75 59 Q67 64 60 67 Z`, powder);
          paint(`M169 74 Q184 72 192 69 Q205 67 218 57 L221 60
            L201 81 L176 81 Q172 79 169 74 Z`, powder);
        });
        paint("M32 92 Q41 91 49 94 M66 53 Q76 47 82 43", null, lit("#fff9ed"), 1.75);
      }

      if (wear > 0.54) {
        c.save();
        c.globalAlpha *= 0.43 * wear;
        paint("M61 73 L75 74 M91 75 L98 76 M205 105 L214 100", null, "#e4bb97", 1.45);
        c.restore();
      }

      oval(163, 65.5, 19, 6.1, "rgba(81,41,34,0.25)");
      paint(`M148 44 C149 39 175 39 177 45 V62 C177 71 148 72 148 62 Z`,
        gradient(148, 47, 178, 62, roof("#bc855e"), roof("#965a3c"), roof("#693f30"), roof("#a97055")),
        roofEdge, 2.7);
      paint("M152 51 V61 Q153 64 158 65", null, roof("#d8a37c"), 1.5);

      const lift = 1.35 * vent;
      c.save();
      c.translate(0, -lift);
      paint(`M145 41 C146 33 178 32 180 41 V47
        C179 56 145 57 145 47 Z`,
        gradient(145, 40, 179, 52, roof("#d39e75"), roof("#9d6147"), roof("#784638")),
        roofEdge, 3.05);
      oval(162.5, 41, 17.25, 7.25, gradient(151, 34, 172, 47,
        roof("#f1c09a"), roof("#c28b63"), roof("#9a5f46")), "#774835", 1.9);
      oval(162.5, 41.25, 11.6, 4.5, gradient(163, 37, 163, 46,
        lit("#4c2d29"), lit("#81503d")), "#77503e", 1.55);
      paint("M148 39 Q152 35 161 35", null, lit("#f7d0ac"), 1.55);
      if (snow) {
        paint(`M145.8 39.2 Q149 33 159 33.1 Q160 34.6 156 36.1
          Q152 36 150 39.9 Q148 41.5 145.8 39.2 Z`, lit("#f8eee7"));
      }
      c.restore();

      const vapor = `M-7.4 3.4 C-11 2.6 -10.9 -1.5 -7.7 -2.5
        C-7.4 -6 -2.1 -7.7 0.9 -5.7 C4.6 -7.6 8.4 -5.4 8 -2.4
        C11.4 -0.7 10.3 3.3 6.6 4.1 C2.8 5.8 -4.7 5.9 -7.4 3.4 Z`;
      for (let i = 0; i < 3; i++) {
        const start = 0.402 + i * 0.078;
        const u = (cycle - start) / (0.28 + 0.07 * cold);
        if (u <= 0 || u >= 1 || power < 0.015) continue;
        const scale = 0.35 + (0.73 + 0.15 * cold) * Math.sqrt(u);
        const opacity = smooth(0, 0.18, u) * (1 - smooth(0.46, 1, u));
        const sway = (wind * 18 + (rain ? 3 : 0)) * u * u;
        const x = 162.5 + sway + (i - 0.8) * 5.7 * u + Math.sin(3.8 * u + i) * 1.8 * u;
        const y = 40.6 - lift - (18 + cold * 2) * u;
        c.save();
        c.globalAlpha *= opacity * power * (0.71 + cold * 0.17);
        c.translate(x, y);
        c.rotate(0.075 + 0.26 * wind * u);
        c.scale(scale * (1 + 0.25 * wind * u), scale * (0.82 + 0.14 * u));
        paint(vapor, gradient(-4, -6, 4, 6,
          night ? "#f0e4df" : "#fff9ee", "#ebdbd1", night ? "#aa97a7" : "#c5b1ad"),
          night ? "#c9b4b8" : "#af9791", 1.2);
        c.restore();
      }

      c.restore();
    };
  })()
});
