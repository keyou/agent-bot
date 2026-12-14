Kaka.define({
  type: "object",
  name: "灌溉水车",
  use: "harvest",
  draw: (() => {
    const tau = Math.PI * 2;
    const cx = 105;
    const cy = 116;
    const rx = 72;
    const ry = 79;
    const skew = 7;
    const depthX = 14;
    const depthY = 8;
    const tangent = Math.PI / 2 + Math.atan2(
      (depthY + skew * depthX / rx) / ry,
      depthX / rx
    );

    const path = data => new Path2D(data);
    const unit = x => Math.max(0, Math.min(1, x));
    const wrap = x => ((x % tau) + tau) % tau;
    const smooth = (lo, hi, x) => {
      const u = unit((x - lo) / (hi - lo));
      return u * u * (3 - 2 * u);
    };
    const pulse = (a, b, c, d, x) => smooth(a, b, x) * (1 - smooth(c, d, x));

    function rimPoint(x, y, scale, angle) {
      const s = Math.sin(angle);
      const k = Math.cos(angle);
      return [x + scale * rx * k, y + scale * (ry * s - skew * k)];
    }

    function rimArc(p, x, y, scale, from, to, connect = false) {
      const count = Math.max(1, Math.ceil(Math.abs(to - from) / (Math.PI / 2)));
      const step = (to - from) / count;
      const gain = 4 / 3 * Math.tan(step / 4);
      if (connect) p.lineTo(...rimPoint(x, y, scale, from));
      else p.moveTo(...rimPoint(x, y, scale, from));

      for (let i = 0; i < count; i++) {
        const a = from + i * step;
        const b = from + (i + 1) * step;
        const [ax, ay] = rimPoint(x, y, scale, a);
        const [bx, by] = rimPoint(x, y, scale, b);
        p.bezierCurveTo(
          ax - gain * scale * rx * Math.sin(a),
          ay + gain * scale * (ry * Math.cos(a) + skew * Math.sin(a)),
          bx + gain * scale * rx * Math.sin(b),
          by - gain * scale * (ry * Math.cos(b) + skew * Math.sin(b)),
          bx, by
        );
      }
      return p;
    }

    function ring(x, y) {
      const p = rimArc(new Path2D(), x, y, 1, 0, tau);
      p.closePath();
      rimArc(p, x, y, 0.785, 0, tau);
      p.closePath();
      return p;
    }

    function wall(scale, from, to) {
      const p = rimArc(new Path2D(), cx - depthX, cy - depthY, scale, from, to);
      rimArc(p, cx, cy, scale, to, from, true);
      p.closePath();
      return p;
    }

    const frontRing = ring(cx, cy);
    const rearRing = ring(cx - depthX, cy - depthY);
    const outerWall = wall(1, tangent, tangent + Math.PI);
    const innerWall = wall(0.785, tangent - Math.PI, tangent);
    const topBevel = rimArc(new Path2D(), cx, cy, 0.95, -2.83, -0.92);
    const innerBevel = rimArc(new Path2D(), cx, cy, 0.825, 0.21, 2.61);
    const returnLight = rimArc(new Path2D(), cx, cy, 0.967, -0.22, 1.52);

    const rearStand = path(`M 39 209 Q 35 209 38 201
      L 77 112 Q 82 101 91 101 Q 100 101 106 113
      L 149 198 Q 154 208 145 209 L 134 209 Q 130 209 127 203
      L 91 132 L 59 204 Q 57 210 51 210 Z`);
    const frontStand = path(`M 54 213 L 103 126 Q 109 116 119 116
      Q 129 116 136 128 L 184 213 Q 189 221 181 222
      L 167 222 Q 163 222 160 217 L 119 149 L 77 217
      Q 74 222 68 222 L 59 222 Q 50 222 54 213 Z`);
    const intakeBack = path(`M 74 199 C 73 193 86 190 110 191
      C 132 191 149 194 150 200 L 143 209 L 83 211 Z`);
    const intakeWater = path(`M 77 198 C 81 194 96 194 111 194
      C 128 194 144 196 147 200 C 145 205 130 206 109 205
      C 93 205 80 203 77 198 Z`);
    const intakeApron = path(`M 74 199 C 82 202 93 204 110 204
      C 130 204 143 203 150 199 L 145 208 Q 141 214 133 215
      L 92 215 Q 81 215 78 209 Z`);

    const spoke = path(`M 4 -10 C 26 -10 48 -7 66 -9 Q 71 -9 72 -5
      L 72 5 Q 71 9 66 9 C 46 7 26 10 4 11 Z`);
    const bucket = path(`M -16 -6 C -16 -11 -8 -13 1 -13
      C 9 -13 15 -11 18 -8 Q 20 -7 19 -5
      C 16 0 16 7 11 12 Q 8 15 1 15
      C -7 15 -11 12 -14 7 Q -17 0 -16 -6 Z`);
    const mouth = path(`M -14 -6 C -14 -9 -7 -11 1 -11
      C 9 -11 15 -10 17 -7 Q 19 -5 15 -3
      C 9 1 -5 2 -11 -2 Q -15 -4 -14 -6 Z`);

    const trip = path(`M 162 105 Q 160 95 165 87 Q 169 81 176 81
      Q 179 81 180 84 Q 180 87 176 88 Q 170 89 169 96 L 170 104 Z`);
    const brace = path(`M 148 169 Q 146 165 151 160 L 188 126
      Q 193 121 200 123 L 206 125 L 169 167
      Q 162 174 154 173 Z`);
    const trough = path(`M 161 105 Q 160 100 167 99 Q 173 96 183 99
      L 229 109 Q 238 111 238 117 L 234 128 Q 232 134 224 133
      L 175 123 Q 164 121 161 114 Z`);
    const troughWell = path(`M 166 105 Q 168 100 179 102 L 230 113
      Q 235 114 231 119 Q 229 123 223 123 L 173 112 Q 165 110 166 105 Z`);
    const troughWater = path(`M 168 106 Q 174 102 190 107 L 228 115
      Q 233 116 229 119 Q 227 122 222 121 L 175 111 Q 168 110 168 106 Z`);

    const rimSnow = path(`M 48 59 Q 48 55 56 50 Q 61 46 66 43
      Q 73 39 77 40 Q 84 33 94 34 Q 99 34 99 37
      Q 97 40 91 40 Q 84 41 79 44 Q 73 46 70 46
      Q 58 52 52 59 Q 49 62 48 59 Z`);
    const troughSnow = path(`M 163 104 Q 161 101 169 98
      Q 174 95 178 98 Q 182 96 187 100 L 198 102
      Q 200 103 198 105 Q 195 106 190 104 L 175 101
      Q 169 101 166 104 Q 164 106 163 104 Z`);

    return function draw(c, env = {}, r = {}, a = {}) {
      const time = Number.isFinite(r.time) ? Math.max(-1e9, Math.min(1e9, r.time)) : 0;
      const rain = Boolean(env.rain || env.sky === "rain");
      const snow = Boolean(env.snow || env.sky === "snow");
      const night = env.night ? 1 : 0;
      const sun = !night && !rain && !snow && (env.sun || env.sky === "sun");
      const wind = Number.isFinite(env.wind) ? unit(env.wind) : 0;
      const newWear = Number.isFinite(r.wear) ? unit(r.wear) : 0;
      const patina = Math.max(r.stage === "worn" ? 0.78 : r.stage === "used" ? 0.32 : 0, newWear);
      const running = r.action === "use";
      const cruise = snow ? 1.14 : rain ? 1.51 : 1.4;
      const target = running ? cruise : 0;
      const previous = a.state && a.state.irrigationWheel;
      let turn = wrap(2.06 + target * time);
      let speed = target;

      if (previous && time >= previous.time && time - previous.time < 0.75) {
        const elapsed = time - previous.time;
        const response = running ? 4.6 : 3.35;
        const decay = Math.exp(-response * elapsed);
        speed = target + (previous.speed - target) * decay;
        turn = wrap(previous.turn + target * elapsed +
          (previous.speed - target) * (1 - decay) / response);
      }
      if (a.state) a.state.irrigationWheel = { time, turn, speed };

      const power = unit(speed / cruise);
      const angle = Math.PI / 2 - turn;
      const brightness = (sun ? 1.024 : rain ? 0.963 : 1) * (night ? 0.81 : 1);
      const chestnut = "#4e2d29";
      const timberEdge = "#71412d";
      const brassEdge = "#80512f";

      function color(hex) {
        const value = Number.parseInt(hex.slice(1), 16);
        const channel = n => Math.round(Math.max(0, Math.min(255, n)));
        const red = channel((value >> 16) * brightness + 5 * night);
        const green = channel(((value >> 8) & 255) * brightness + 3 * night);
        const blue = channel((value & 255) * (brightness + 0.046 * night) + 8 * night);
        return `rgb(${red},${green},${blue})`;
      }

      function gradient(x1, y1, x2, y2, ...colors) {
        const g = c.createLinearGradient(x1, y1, x2, y2);
        colors.forEach((hex, i) => g.addColorStop(i / (colors.length - 1), color(hex)));
        return g;
      }

      function paint(p, fill, edge, width = 2.4) {
        if (fill) {
          c.fillStyle = fill;
          c.fill(p, "evenodd");
        }
        if (edge) {
          c.strokeStyle = color(edge);
          c.lineWidth = width;
          c.stroke(p);
        }
      }

      function line(p, hex, width, opacity = 1) {
        const saved = c.globalAlpha;
        c.globalAlpha *= opacity;
        paint(typeof p === "string" ? path(p) : p, null, hex, width);
        c.globalAlpha = saved;
      }

      function oval(x, y, ax, ay, fill, edge, width) {
        const p = new Path2D();
        p.ellipse(x, y, ax, ay, 0, 0, tau);
        paint(p, fill, edge, width);
      }

      function clipped(p, drawInside) {
        c.save();
        c.clip(p, "evenodd");
        drawInside();
        c.restore();
      }

      function fade(opacity, drawPart) {
        c.save();
        c.globalAlpha *= opacity;
        drawPart();
        c.restore();
      }

      function pose(theta, clock, liftPower) {
        const travel = wrap(Math.PI / 2 - theta + 0.36) - 0.36;
        const scoop = pulse(-0.35, -0.11, 0.04, 0.32, travel);
        const dump = pulse(1.64, 1.98, 2.19, 2.50, travel);
        const recoil = pulse(2.17, 2.28, 2.57, 2.86, travel) *
          Math.sin((travel - 2.17) * 12);
        const tilt = liftPower * (1.13 * dump - 0.27 * scoop + 0.15 * recoil) +
          (0.023 + 0.041 * wind + 0.022 * liftPower) * Math.sin(clock * 2.4 + theta * 3);
        const x = cx + 69 * Math.cos(theta);
        const y = cy + 78 * Math.sin(theta) - 7 * Math.cos(theta);
        const fill = smooth(-0.20, 0.24, travel) * (1 - smooth(1.87, 2.25, travel));
        return {
          theta, travel, tilt, x, y,
          water: unit(liftPower * fill + (1 - liftPower) * 0.44 * scoop + (rain ? 0.13 : 0)),
          lipX: x + 17.5 * Math.cos(tilt) + 5.4 * Math.sin(tilt),
          lipY: y + 17.5 * Math.sin(tilt) - 5.4 * Math.cos(tilt)
        };
      }

      const cups = Array.from({ length: 6 }, (_, i) => pose(angle + i * tau / 6, time, power));
      const intakeWake = cups.reduce((wake, cup) =>
        Math.max(wake, power * pulse(-0.23, -0.02, 0.13, 0.42, cup.travel)), 0);

      function drawCup(p) {
        c.save();
        c.translate(p.x, p.y);
        c.rotate(p.tilt);
        paint(bucket, gradient(-11, -12, 12, 17, "#f3ba69", "#dc9050", "#a75c36"), timberEdge, 3.25);
        paint(mouth, gradient(-5, -10, 3, 2, "#714031", "#a96940", "#d99459"), timberEdge, 1.65);

        if (p.water > 0.06) {
          clipped(mouth, () => {
            const level = 3.1 - 10 * p.water;
            const slosh = 7.4 * Math.sin(p.tilt) + 0.85 * Math.sin(time * 7 + p.theta);
            const surface = `M -18 ${level + slosh} Q -6 ${level + slosh * 0.25 - 1.2}
              2 ${level - slosh * 0.13} Q 10 ${level - slosh * 0.65 + 0.8} 20 ${level - slosh}`;
            paint(path(`${surface} L 20 8 L -18 8 Z`),
              gradient(0, -10, 2, 5, "#d6f8de", "#96debd", "#4a9b8c"));
            line(surface, "#edffe5", 1.2, 0.8);
          });
        }

        line(`M -13 -8 Q -7 -12 2 -11.4 Q 8 -11.3 11 -10.2`,
          "#ffdfa3", rain ? 1.85 : 1.55, 0.87 - 0.15 * patina);
        line(`M 14 3 Q 13 9 8 12`, "#f1b07d", 1.35, 0.63);
        oval(-7.6, 5.3, 3.15, 3.0,
          gradient(-9, 3, -6, 8, "#ffe5a2", "#bd803f"), brassEdge, 1.2);
        c.restore();
      }

      function floorAt(x) {
        return 107 + 0.22 * (x - 169);
      }

      function drawPour(p) {
        if (power < 0.045 || p.travel < 1.84 || p.travel > 2.26 + speed * 0.48) return null;
        const points = [];
        let impact = null;
        for (let i = 0; i <= 24; i++) {
          const lag = i * 0.02;
          const old = pose(p.theta + speed * lag, time - lag, power);
          const rate = power * pulse(1.84, 1.97, 2.12, 2.26, old.travel);
          if (rate < 0.025) continue;

          const x = old.lipX + (9 + 5 * wind) * lag;
          const y = old.lipY + lag * (11 + 338 * lag);
          const gap = floorAt(x) - y;
          const w = (0.7 + 2.7 * rate) * (1 - 0.5 * lag);
          if (gap <= 0) {
            const before = points[points.length - 1];
            if (before) {
              const fraction = unit(before.gap / (before.gap - gap));
              const hitX = before.x + (x - before.x) * fraction;
              const hitY = floorAt(hitX);
              impact = { x: hitX, y: hitY, rate };
              points.push({ x: hitX, y: hitY, w: w * 0.74, gap: 0 });
            }
            break;
          }
          points.push({ x, y, w, gap });
        }

        if (points.length === 1) {
          const point = points[0];
          oval(point.x, point.y, point.w, point.w * 0.85, color("#bbeed6"));
        } else if (points.length > 1) {
          const stream = new Path2D();
          const shine = new Path2D();
          points.forEach(({ x, y, w }, i) => {
            if (i === 0) {
              stream.moveTo(x - w, y);
              shine.moveTo(x - w * 0.35, y);
            } else {
              stream.lineTo(x - w, y);
              shine.lineTo(x - w * 0.35, y);
            }
          });
          for (let i = points.length - 1; i >= 0; i--) {
            const { x, y, w } = points[i];
            stream.lineTo(x + w, y);
          }
          stream.closePath();
          paint(stream, gradient(172, 74, 199, 115, "#dcf9df", "#a1e3cd", "#5ebbaa"), "#4f9485", 1.0);
          line(shine, "#efffea", 1.15, 0.84);
        }
        return impact;
      }

      c.save();
      c.lineJoin = "round";
      c.lineCap = "round";

      paint(rearStand, gradient(64, 114, 130, 208, "#925938", "#754233", "#573435"), chestnut, 4.1);
      line(`M 45 202 L 82 121`, "#d19668", 2.1, 0.59);
      paint(intakeBack, gradient(85, 190, 123, 212, "#cb8c55", "#855039", "#603835"), chestnut, 3.4);
      paint(intakeWater, gradient(88, 193, 128, 207, "#b1ddbb", "#75b8a0", "#498b7f"));
      clipped(intakeWater, () => {
        const crest = 198.4 + Math.sin(time * 3.3) * 0.55;
        line(`M 81 ${crest} Q 99 ${crest - 2.5} 124 ${crest + 0.8}`,
          "#dcf5d9", 1.45 + intakeWake, 0.48 + 0.43 * intakeWake);
        if (intakeWake > 0.05) {
          line(`M 110 200 Q 126 ${196.4 - intakeWake} 140 201`,
            "#e3fadc", 1.3, 0.8 * intakeWake);
        }
      });

      paint(rearRing, gradient(46, 39, 156, 175, "#bb804a", "#98613f", "#734336"), timberEdge, 4.0);
      paint(outerWall, gradient(34, 41, 124, 179, "#f2bd77", "#cb8a50", "#8e5138"), timberEdge, 3.6);
      paint(innerWall, gradient(57, 72, 154, 177, "#835039", "#a06440", "#dc9c60"), timberEdge, 2.3);

      c.save();
      c.translate(cx, cy);
      c.transform(rx / ry, -skew / ry, 0, 1, 0, 0);
      for (let i = 0; i < 3; i++) {
        const bearing = angle + 0.39 + i * tau / 3;
        const lx = 21 * Math.cos(Math.PI / 4 - bearing);
        const ly = 21 * Math.sin(Math.PI / 4 - bearing);
        c.save();
        c.rotate(bearing);
        paint(spoke, gradient(34 - lx, -ly, 34 + lx, ly, "#f8c981", "#d99b55", "#a96b40"),
          timberEdge, 2.7);
        line(`M 22 -6 Q 43 -4 59 -6`, "#ffe0a2", 1.65, 0.45 + 0.23 * Math.cos(bearing));
        c.restore();
      }
      c.restore();

      paint(frontRing, gradient(56, 33, 164, 192,
        "#ffe0a0", "#efb367", "#d08a48", "#ae643b"), timberEdge, 4.25);
      clipped(frontRing, () => {
        line(topBevel, "#fff1bd", rain ? 3.45 : 2.9, (sun ? 0.88 : 0.75) - 0.2 * patina);
        line(innerBevel, "#f7bd7c", 2.35, 0.75);
        line(returnLight, "#f1aa7c", 1.8, 0.68);
        for (let joint = 0; joint < 3; joint++) {
          const t = angle + 0.78 + joint * tau / 3;
          const [x1, y1] = rimPoint(cx, cy, 0.81, t - 0.014);
          const [x2, y2] = rimPoint(cx, cy, 0.977, t);
          line(`M ${x1} ${y1} L ${x2} ${y2}`, "#9c5d3a", 1.65, 0.64);
        }
        if (patina > 0.45) {
          line(rimArc(new Path2D(), cx, cy, 0.939, angle + 2.10, angle + 2.23),
            "#fce0ab", 2.05, patina * 0.68);
          line(rimArc(new Path2D(), cx, cy, 0.863, angle + 4.21, angle + 4.29),
            "#875038", 1.55, patina * 0.54);
        }
      });

      if (snow) {
        fade(1 - power * 0.83, () => {
          paint(rimSnow, gradient(60, 34, 65, 59, "#fffdf0", "#d0dfd3"), "#9eac9f", 1.3);
        });
      }

      oval(cx, cy, 20, 20.5,
        gradient(93, 98, 118, 135, "#f6cb82", "#be7a44", "#97563a"), timberEdge, 3.0);
      oval(cx + 4, cy + 3, 11, 11.6, color("#93603c"), brassEdge, 2.4);
      paint(trip, gradient(165, 83, 178, 107, "#f8d68b", "#b77b40", "#895335"), brassEdge, 2.8);
      line(`M 166 92 Q 168 85 175 84`, "#ffe8ac", 1.5, 0.87);

      cups.forEach(drawCup);

      paint(intakeApron, gradient(79, 199, 139, 216, "#bc7c4d", "#8f5038", "#683b34"), chestnut, 3.4);
      line(`M 80 203 Q 107 209 142 203`, "#e3a66d", 1.65, 0.76);

      paint(brace, gradient(162, 145, 178, 159, "#aa6848", "#673b34"), chestnut, 3.3);
      line(`M 159 157 L 188 131`, "#dda576", 1.75, 0.63);
      c.save();
      c.translate(-6, -4);
      paint(frontStand, gradient(92, 125, 102, 219, "#85513c", "#5d3533"), chestnut, 3.5);
      c.restore();
      paint(frontStand, gradient(77, 123, 155, 222, "#b37553", "#965338", "#633837"), chestnut, 4.0);
      clipped(frontStand, () => {
        fade(0.61, () => {
          paint(path(`M 119 145 L 134 145 L 183 222 L 156 227 Z`),
            gradient(137, 152, 177, 223, "#713d33", "#97604c", "#b27a5e"));
        });
        line(`M 60 212 L 106 131 Q 111 122 118 122`,
          "#e4a579", rain ? 2.8 : 2.25, 0.79 - 0.15 * patina);
        line(`M 139 150 L 178 216 Q 179 218 175 218`, "#d69676", 2.1, 0.67);
        if (patina > 0.35) {
          line(`M 60 217 Q 64 218 70 217`, "#edb88b", 1.7, patina * 0.63);
        }
      });

      oval(119, 127, 16.5, 16.0,
        gradient(108, 114, 131, 143, "#f5c780", "#be8347", "#905235"), chestnut, 3.4);
      oval(122, 129, 11.7, 11.9,
        gradient(113, 120, 131, 140, "#ffdfa0", "#eab45f", "#a46b37"), brassEdge, 2.5);
      line(`M 113 125 Q 115 120 121 119`, "#fff2bf", 1.55, 0.85 - 0.27 * patina);
      c.save();
      c.translate(122, 129);
      c.rotate(angle + 0.44);
      line(`M -4.9 0.8 L 4.9 0.8`, "#ffe5a5", 2.65, 0.79);
      line(`M -4.6 -0.45 L 4.6 -0.45`, "#8c5730", 2.55);
      c.restore();
      line(`M 129 137 Q 133 135 133 130`, "#f2c97e", 1.45, 0.68);

      paint(trough, gradient(167, 100, 206, 137, "#f7cb85", "#cf9556", "#97563b"), timberEdge, 4.15);
      paint(troughWell, gradient(170, 101, 199, 123, "#976042", "#784737", "#cc9560"), timberEdge, 1.9);

      clipped(troughWell, () => {
        fade(0.64 + 0.36 * power, () => {
          paint(troughWater, gradient(170, 102, 207, 124, "#d4efd1", "#8bceb2", "#4e9b8b"));
        });
        clipped(troughWater, () => {
          if (night) {
            const shimmer = c.createRadialGradient(190, 110, 0, 190, 110, 21);
            shimmer.addColorStop(0, "rgba(205,255,210,0.45)");
            shimmer.addColorStop(1, "rgba(205,255,210,0)");
            c.fillStyle = shimmer;
            c.fill(troughWater);
          }
          for (let i = 0; i < 3; i++) {
            const u = ((time * (0.27 + 0.29 * power) + i / 3) % 1 + 1) % 1;
            const x = 170 + 62 * u;
            const y = floorAt(x) + Math.sin(i * 2.4 + time * 4) * 0.8;
            line(`M ${x - 3} ${y - 0.65} Q ${x + 1} ${y - 0.5} ${x + 5} ${y + 0.9}`,
              "#edffe1", 1.55, Math.sin(Math.PI * u) * (0.31 + 0.46 * power));
          }
        });
      });

      const impacts = cups.map(drawPour);
      clipped(troughWell, () => {
        for (const hit of impacts) {
          if (!hit) continue;
          const size = 3 + 3.5 * hit.rate;
          line(`M ${hit.x - size} ${hit.y + 1}
            Q ${hit.x - 1} ${hit.y - 1.8} ${hit.x + size} ${hit.y + 1.8}`,
          "#eaffdf", 1.65, 0.28 + 0.61 * hit.rate);
        }
      });

      line(`M 165 103 Q 170 98 180 100 L 227 110`, "#ffe1a5", 1.85, 0.88);
      line(`M 167 114 Q 170 117 177 118 L 224 128 Q 230 130 232 125`,
        "#f6bf83", 2.15, 0.8);

      if (rain) {
        const bead = wrap(time * 4.2) / tau;
        fade(Math.sin(Math.PI * bead), () => {
          const x = 184 + 29 * bead;
          const y = 117.9 + (x - 184) * 0.225;
          oval(x, y, 2.25, 1.45, color("#a9dcca"));
          line(`M ${x - 1.0} ${y - 0.4} l 1.0 -0.25`, "#efffea", 0.9, 0.89);
        });
      }

      if (snow) {
        fade(0.92 - 0.25 * power, () => {
          paint(troughSnow, gradient(173, 96, 180, 106, "#fffcef", "#d6e3d5"), "#a2b0a3", 1.25);
        });
      }

      c.restore();
    };
  })()
});
