Kaka.define({
  // 更新：花苞随进度抽长开瓣，结实时逐瓣卷落；根须扎入带苔藓、草叶和碎石的小撮泥土，六阶段首尾相接。
  type: "plant",
  name: "绡珀灯兰",
  use: "plant",

  draw(c, env = {}, r = {}, a = {}) {
    const tau = Math.PI * 2;
    const { sin, cos, exp, hypot, abs, min, max } = Math;
    const finite = (value, fallback) => Number.isFinite(value) ? value : fallback;
    const unit = value => max(0, min(1, value));
    const mix = (from, to, u) => (1 - u) * from + u * to;
    const ramp = (from, to, value) => unit((value - from) / (to - from));

    function ease(from, to, value) {
      const u = ramp(from, to, value);
      return u * u * (3 - 2 * u);
    }

    function cycle(value, period) {
      return ((value % period) + period) % period / period;
    }

    function grain(index) {
      const bits = Math.imul(index + 731, 0x45d9f3b);
      return ((Math.imul(bits ^ (bits >>> 16), 0x45d9f3b) >>> 8) & 65535) / 65535;
    }

    function tint(from, to, weight) {
      const lo = parseInt(from.slice(1), 16);
      const hi = parseInt(to.slice(1), 16);
      const rgb = [];
      for (const shift of [16, 8, 0]) {
        rgb.push(Math.round(mix((lo >>> shift) & 255, (hi >>> shift) & 255, weight)));
      }
      return `rgb(${rgb.join(",")})`;
    }

    const time = finite(r.time, 0);
    const phase = unit(finite(r.phase, 0));
    const stage = r.stage || "flower";
    const action = r.action || "idle";
    const growth = unit(finite(r.growth, 1));
    const wear = unit(finite(r.wear, 0));
    const weather = [
      Number(Boolean(env.rain || env.sky === "rain")),
      Number(Boolean(env.snow || env.sky === "snow")),
      Number(Boolean(env.night)),
      unit(finite(env.wind, 0)),
      Number(Boolean(env.sun || env.sky === "sun" || !env.sky))
    ];

    let air = weather;
    let bloomTime = action === "bloom" ? cycle(time, 3.2) * 3.2 : Infinity;
    let dropTime = action === "drop" ? cycle(time, 3.6) * 3.6 : Infinity;

    if (a.state) {
      let pose = a.state.silkAmberOrchid;
      if (!pose || time < pose.time - 0.001 || !Array.isArray(pose.air)) {
        pose = {
          time,
          air: weather.slice(),
          action: "",
          bloomAt: -Infinity,
          dropAt: -Infinity
        };
        a.state.silkAmberOrchid = pose;
      }

      if (action !== pose.action) {
        if (action === "bloom") pose.bloomAt = time;
        if (action === "drop") pose.dropAt = time;
        pose.action = action;
      }

      const dt = max(0, min(0.16, finite(a.dt, time - pose.time)));
      const blend = 1 - exp(-5.5 * dt);
      for (let i = 0; i < weather.length; i++) {
        pose.air[i] = mix(pose.air[i], weather[i], blend);
      }
      pose.time = time;
      air = pose.air;
      bloomTime = time - pose.bloomAt;
      dropTime = time - pose.dropAt;
    }

    const [rain, snow, night, wind, sun] = air;
    const daylight = sun * (1 - night) * (1 - 0.66 * rain);
    const clock = tau * cycle(time, 8);
    const breeze = wind * (
      0.55 * sin(2 * clock - 0.55) +
      0.30 * sin(4 * clock + 0.7) +
      0.15 * sin(7 * clock + 1.3)
    );
    const bloomLift = ease(0.16, 0.78, bloomTime) * (1 - ease(0.88, 2.65, bloomTime));
    const charge = ease(0, 0.12, bloomTime) * (1 - ease(0.12, 0.33, bloomTime));
    const dropBeat = ramp(0, 1.2, dropTime);
    const recoil = sin(4.5 * Math.PI * dropBeat) *
      ease(0, 0.075, dropBeat) * (1 - dropBeat) ** 2;
    const littleLight = 0.93 + 0.07 * sin(2 * clock + 0.8);

    const seedling = { reach: 0.065, roots: 0.16, soil: 0.34, husk: 1, seedY: 192 };
    const rooted = { reach: 0.19, roots: 0.92, soil: 0.74, husk: 0.83, seedY: 197 };
    const mature = { reach: 1, roots: 1, soil: 1, husk: 0.43, seedY: 200 };

    function baseBetween(from, to, u) {
      return {
        reach: mix(from.reach, to.reach, u),
        roots: mix(from.roots, to.roots, u),
        soil: mix(from.soil, to.soil, u),
        husk: mix(from.husk, to.husk, u),
        seedY: mix(from.seedY, to.seedY, u)
      };
    }

    let base = mature;
    let bud = 1;
    let opened = 1;
    let shedding = 0;
    let fruit = 0;
    let daughter = 0;
    let dry = 0;
    const fall = stage === "fall" ? phase : 0;
    const renewal = ease(0.68, 1, fall);

    switch (stage) {
      case "root":
        base = baseBetween(seedling, rooted, ease(0, 1, phase));
        base.reach = mix(seedling.reach, rooted.reach, ease(0.29, 1, phase));
        base.roots = mix(seedling.roots, rooted.roots, ease(0.05, 0.96, phase));
        bud = 0;
        opened = 0;
        break;
      case "sprout":
        base = baseBetween(rooted, mature, ease(0, 0.93, phase));
        bud = ease(0.42, 0.97, phase);
        opened = 0;
        break;
      case "flower":
        opened = ease(0.015, 0.86, phase);
        break;
      case "fruit":
        shedding = phase;
        fruit = ease(0.24, 0.94, phase);
        daughter = ease(0.23, 0.88, phase);
        break;
      case "wilt":
        shedding = 1;
        fruit = 1;
        daughter = 1;
        dry = ease(0, 0.96, phase);
        break;
      case "fall":
        base = baseBetween(mature, seedling, renewal);
        bud = 1 - renewal;
        opened = 1 - renewal;
        shedding = 1;
        fruit = 1 - ease(0.83, 0.993, fall);
        daughter = 1 - ease(0.68, 0.87, fall);
        dry = 1 - renewal;
        break;
    }

    const { reach, roots, soil, husk, seedY } = base;
    const mainFall = ramp(0.19, 0.79, fall);
    const sideFall = ramp(0.075, 0.60, fall);
    const unloading = ease(0, 0.35, mainFall) * (1 - renewal);
    const canopy = 0.945 + 0.055 * growth;
    const leafDry = unit(dry * 0.92 + wear * 0.17);
    const actionOnBud = ease(0.77, 1, bud) * (1 - shedding);
    const open = unit(opened + actionOnBud * (0.59 * bloomLift - 0.11 * charge));
    const remainingCup = 1 - ease(0.08, 0.58, shedding);

    function path(value) {
      return typeof value === "string" ? new Path2D(value) : value;
    }

    function paint(value, fill, stroke, width = 1) {
      const shape = path(value);
      if (fill) {
        c.fillStyle = fill;
        c.fill(shape);
      }
      if (stroke) {
        c.strokeStyle = stroke;
        c.lineWidth = width;
        c.stroke(shape);
      }
      return shape;
    }

    function linear(x0, y0, x1, y1, stops) {
      const gradient = c.createLinearGradient(x0, y0, x1, y1);
      for (const [offset, color] of stops) gradient.addColorStop(offset, color);
      return gradient;
    }

    function radial(x, y, radius, stops, focalX = x, focalY = y) {
      const gradient = c.createRadialGradient(focalX, focalY, 0, x, y, radius);
      for (const [offset, color] of stops) gradient.addColorStop(offset, color);
      return gradient;
    }

    function oval(x, y, rx, ry, fill, angle = 0, stroke = null, width = 1) {
      const shape = new Path2D();
      shape.ellipse(x, y, rx, ry, angle, 0, tau);
      paint(shape, fill, stroke, width);
    }

    function local(x, y, angle, sx, sy, draw) {
      c.save();
      c.translate(x, y);
      c.rotate(angle);
      c.scale(sx, sy);
      draw();
      c.restore();
    }

    function opacity(alpha, draw) {
      if (alpha <= 0.002) return;
      c.save();
      c.globalAlpha *= unit(alpha);
      draw();
      c.restore();
    }

    function inside(shape, draw) {
      c.save();
      c.clip(path(shape));
      draw();
      c.restore();
    }

    function cubic(p0, p1, p2, p3) {
      return u => {
        const v = 1 - u;
        const w0 = v * v * v;
        const w1 = 3 * v * v * u;
        const w2 = 3 * v * u * u;
        const w3 = u * u * u;
        return [
          w0 * p0[0] + w1 * p1[0] + w2 * p2[0] + w3 * p3[0],
          w0 * p0[1] + w1 * p1[1] + w2 * p2[1] + w3 * p3[1]
        ];
      };
    }

    function tangent(curve, u) {
      const before = curve(max(0, u - 0.004));
      const after = curve(min(1, u + 0.004));
      const x = after[0] - before[0];
      const y = after[1] - before[1];
      const length = hypot(x, y) || 1;
      return [x / length, y / length];
    }

    function tube(curve, end, startWidth, endWidth, fill, edge, glint, steps = 18) {
      const upper = [];
      const lower = [];
      const sheen = new Path2D();

      for (let i = 0; i <= steps; i++) {
        const v = i / steps;
        const u = end * v;
        const [x, y] = curve(u);
        const [dx, dy] = tangent(curve, u);
        const width = mix(startWidth, endWidth, v) * (1 + 0.09 * sin(v * Math.PI));
        upper.push([x + dy * width, y - dx * width]);
        lower.push([x - dy * width, y + dx * width]);
        const shine = [x + dy * width * 0.56, y - dx * width * 0.56];
        if (i === 0) sheen.moveTo(...shine);
        else sheen.lineTo(...shine);
      }

      const silhouette = new Path2D();
      silhouette.moveTo(...upper[0]);
      for (let i = 1; i < upper.length; i++) silhouette.lineTo(...upper[i]);
      for (let i = lower.length - 1; i >= 0; i--) silhouette.lineTo(...lower[i]);
      silhouette.closePath();
      paint(silhouette, fill, edge, 0.9);
      inside(silhouette, () => paint(sheen, null, glint, min(1.25, startWidth * 0.52)));
      return silhouette;
    }

    function water(x, y, size, angle) {
      local(x, y, angle, size, size, () => {
        paint(
          "M 0 -3.7 C .8 -2.3 2.4 -.8 2.4 .9 C 2.2 3.8 -2.4 3.8 -2.6 1 C -2.7 -.6 -1.1 -2.1 0 -3.7 Z",
          radial(0.1, 0.7, 3.7, [[0, "#a4ece220"], [0.58, "#a7fff681"], [1, "#16374cdb"]]),
          "#18344897", 0.54
        );
        paint("M -1.6 1.5 Q -.6 2.8 1.3 1.9", null, "#dcffeeae", 0.55);
        oval(-0.9, -0.57, 0.60, 0.39, "#fffff5", -0.55);
      });
    }

    function powder(shape, x, y, width, amount) {
      opacity(amount, () => {
        paint(shape, linear(x, y - 7, x + width * 0.05, y + 6, [
          [0, "#fffdf1"], [0.38, "#eefbfb"], [0.72, "#bfdce8"], [1, "#7f9dbf"]
        ]), "#536c8c6e", 0.67);

        inside(shape, () => {
          const flecks = new Path2D();
          for (let i = 0; i < 16; i++) {
            const fx = x + width * grain(i + 193);
            const fy = y - 5 + 10 * grain(i + 701);
            flecks.moveTo(fx + 0.57, fy);
            flecks.arc(fx, fy, 0.57, 0, tau);
          }
          paint(flecks, "#ffffffad");
        });
      });
    }

    const earthShape = path(
      "M -43 -5 Q -44 -8 -39 -10 Q -37 -14 -32 -13 Q -28 -19 -22 -18 " +
      "Q -16 -24 -9 -22 Q -3 -25 2 -23 Q 10 -26 17 -21 Q 24 -21 27 -16 " +
      "Q 33 -17 36 -12 Q 44 -11 45 -6 Q 42 -2 36 -3 Q 31 -.9 25 -2.4 " +
      "Q 18 -1.1 10 -2 Q 4 -.55 -3 -1.55 Q -8 -.9 -14 -2.4 " +
      "Q -23 -.75 -28 -2.7 Q -37 -1.3 -43 -5 Z"
    );
    const earthFace = path(
      "M -46 -6 Q -39 -11 -34 -9 Q -29 -14 -24 -12 Q -19 -15 -14 -13 " +
      "Q -8 -17 -3 -15 Q 3 -20 8 -16 Q 12 -18 17 -14 Q 22 -15 26 -11 " +
      "Q 33 -14 37 -9 Q 44 -12 48 -6 L 49 1 L -48 1 Z"
    );

    function atEarth(draw) {
      local(119, 223.8, 0, mix(0.61, 1, soil), mix(0.68, 1, soil), draw);
    }

    function stone(x, y, size, angle, dark) {
      local(x, y, angle, size, size, () => {
        const rock = paint("M -5 1 L -3.8 -2.8 Q -2.5 -4 .3 -3.7 L 3.5 -2.4 L 5 0 L 3.1 2.2 L -1.8 2.7 Z",
          linear(-3, -3, 4, 2, [
            [0, dark ? "#c8ba9d" : "#e3d1aa"], [0.49, "#a39d89"], [1, "#605966"]
          ]), "#463645", 0.72);
        inside(rock, () => {
          paint("M -4.2 -2.2 L .4 -2.3 L 2.4 -0.5 L 5 0 L 3.1 2.2 L -.8 2.8 L -.5 .1 Z", "#706b789b");
          paint("M -3.7 -2.5 L .3 -3.4 L 3.4 -2.1", null, "#fff1cca4", 0.72);
          paint("M -.4 .3 L 2.3 -.4 L 3.4 .5", null, "#e1cfaa72", 0.59);
        });
      });
    }

    function moss(x, y, size, seed) {
      local(x, y, 0, size, size, () => {
        const cap = paint(
          "M -10 1 Q -11 -2 -7 -3 Q -7 -6 -3 -4.8 Q 0 -8 3 -4.7 Q 6 -6 8 -2.5 " +
          "Q 12 -2.7 11 .2 Q 8 3 4 1.5 Q 0 4 -4 2 Q -8 3 -10 1 Z",
          linear(-2, -7, 1, 3, [
            [0, tint("#b9bc6b", "#859d74", night * 0.73)], [0.37, "#829758"],
            [0.73, "#557249"], [1, "#3e5248"]
          ]), "#424942", 0.84
        );
        inside(cap, () => {
          for (let j = 0; j < 18; j++) {
            const px = -10 + 22 * grain(seed + j);
            const py = -7 + 10 * grain(seed + j + 951);
            const radius = 0.35 + 0.65 * grain(j + 1196);
            oval(px, py, radius * 1.2, radius, j % 4 === 0 ? "#253f447a" : "#e6d98891", -0.2);
          }
          opacity(rain * 0.66, () => {
            paint("M -8 -2 Q -5 -5 -2 -4 Q 1 -6 4 -4 Q 7 -4 8 -2", null, "#ddf7afac", 1.2);
          });
        });
      });
    }

    function grass(x, y, scale, direction, seed) {
      for (let i = 0; i < 3; i++) {
        const h = (5.4 + grain(seed + i) * 6.8) * scale;
        const w = (0.85 + 0.45 * grain(seed + i + 83)) * scale;
        const bend = direction * (i * 2.3 - 1.6) + (2.7 * breeze + 0.7 * sin(3 * clock + seed)) -
          direction * snow * 2.8;
        const start = x + (i - 1) * 1.7;
        const tip = start + bend * scale;
        const top = y - h * (1 - 0.26 * snow);
        paint(`M ${start - w} ${y} C ${start - 1.4 * w} ${y - h * 0.48} ${tip - w} ${top + h * 0.12} ${tip} ${top}
          C ${tip - w * 0.18} ${top + h * 0.42} ${start + w * 1.1} ${y - h * 0.29} ${start + w} ${y} Z`,
          linear(tip, top, start, y, [[0, "#d2cf8b"], [0.47, "#83a46d"], [1, "#426458"]]),
          "#394a47b8", 0.53);
        paint(`M ${start} ${y - 0.8} Q ${start - w * 0.35} ${y - h * 0.58} ${tip} ${top + 0.65}`,
          null, "#e1dba591", 0.49);
      }
    }

    function grainsInEarth(seed, number) {
      for (let i = 0; i < number; i++) {
        const x = -44 + 89 * grain(seed + i);
        const y = -24 + 24 * grain(seed + i + 371);
        const size = 0.31 + 1.20 * grain(seed + i + 530);
        oval(x, y, size, size * 0.51, i % 3 === 0 ? "#382837a1" : "#ddad7b79", (grain(seed + i + 87) - 0.5) * 1.2);
      }
    }

    function paintEarthBack() {
      atEarth(() => {
        grass(22, -17, mix(0.54, 0.92, soil), 1, 316);
        grass(-29, -13.8, mix(0.38, 0.73, soil), -1, 801);
        paint(earthShape, linear(-15, -25, 9, -1, [
          [0, "#8e7559"], [0.28, "#775743"], [0.69, "#5c403d"], [1, "#3b303a"]
        ]), "#3e303d", 1.03);
        inside(earthShape, () => {
          paint("M -44 -7 Q -28 -18 -18 -17 Q -9 -23 0 -19 Q 12 -24 22 -18 Q 35 -13 44 -7",
            null, "#c2996a8a", 1.65);
          grainsInEarth(207, 60);
          opacity(rain * 0.73, () => {
            paint(earthShape, radial(8, -10, 39, [[0, "#262d3daf"], [0.7, "#3d2b4273"], [1, "#48344700"]]));
          });
        });
        moss(-24, -16.6, mix(0.48, 0.72, soil), 516);
        moss(19, -18.7, mix(0.46, 0.77, soil), 953);
        stone(-34.5, -10.5, 0.79, -0.23, true);
        powder("M 13 -20 Q 16 -23 21 -22 Q 24 -23 27 -19 Q 30 -19 31 -16 Q 26 -15 23 -17 Q 17 -15 13 -20 Z",
          13, -19, 18, snow * 0.83);
      });
    }

    const rootRoutes = [
      [[-3, -28], [-11, -23], [-28, -20], [-37, -8]],
      [[-4, -26], [-11, -21], [-16, -15], [-25, -7]],
      [[-2, -25], [-5, -21], [-10, -14], [-11, -7]],
      [[1, -26], [3, -21], [-1, -12], [-1, -6]],
      [[4, -27], [8, -24], [22, -18], [27, -7]],
      [[5, -25], [12, -22], [28, -20], [37, -8]],
      [[3, -25], [7, -20], [12, -13], [14, -7]]
    ];

    function paintRoots() {
      atEarth(() => {
        const wood = linear(-10, -28, 9, -6, [
          [0, "#4c3b46"], [0.33, "#876456"], [0.68, "#b4855e"], [1, "#d2b78a"]
        ]);

        for (let i = 0; i < rootRoutes.length; i++) {
          const curve = cubic(...rootRoutes[i]);
          const extension = unit(roots * 1.13 - i * (1 - roots) * 0.079);
          if (extension < 0.015) continue;
          tube(curve, extension, i === 2 || i === 3 ? 2.35 : 1.89, 0.16,
            wood, "#654248", "#ffd7a089", 15);

          const hair = ease(0.32, 0.70, extension);
          if (hair > 0.002) {
            const fork = curve(extension * 0.66);
            const direction = i < 4 ? -1 : 1;
            const thread = cubic(fork,
              [fork[0] + direction * 3, fork[1] + 0.6],
              [fork[0] + direction * 6, fork[1] + 3],
              [fork[0] + direction * (7 + i % 3 * 1.3), min(-6, fork[1] + 5.5)]);
            tube(thread, hair, 0.75, 0.1, wood, "#684748", "#efc698a1", 8);
          }
        }
      });
    }

    function paintEarthFront() {
      atEarth(() => {
        inside(earthShape, () => {
          paint(earthFace, linear(-8, -18, 2, 1, [
            [0, "#9a7452"], [0.21, "#825e48"], [0.62, "#61423e"], [1, "#3e3039"]
          ]), "#583d40", 0.87);
          inside(earthFace, () => {
            grainsInEarth(703, 67);
            paint("M -43 -6 Q -33 -8 -27 -6 Q -19 -9 -13 -8 M 6 -5 Q 13 -9 20 -6 Q 26 -8 35 -6",
              null, "#372b3987", 0.97);
            opacity(rain * 0.70, () => {
              paint(earthFace, radial(-7, -14, 49, [[0, "#c6a78c45"], [0.40, "#59425623"], [1, "#251f34af"]]));
            });
          });
          const mouths = [[-32, -10], [-23, -12.5], [-11, -14], [1, -17], [20, -14], [33, -12]];
          for (let i = 0; i < mouths.length; i++) {
            const [x, y] = mouths[i];
            opacity(ease(0.45 + (i % 3) * 0.09, 0.83, roots), () => {
              oval(x, y - 0.05, 1.65, 0.63, "#44303a9c", i < 3 ? -0.34 : 0.30);
              paint(`M ${x - 1.5} ${y + 0.65} Q ${x} ${y + 1.0} ${x + 1.4} ${y + 0.32}`,
                null, "#d5a57682", 0.58);
            });
          }
        });

        stone(29.4, -7.4, 0.95, 0.16, false);
        stone(-17.2, -5.2, 0.51, -0.31, false);
        stone(37, -6, 0.42, 0.32, true);
        moss(-31, -9.2, mix(0.48, 0.72, soil), 873);
        moss(12.7, -11.8, mix(0.48, 0.66, soil), 1204);
        moss(-3, -7, mix(0.44, 0.66, soil), 1519);
        grass(-27, -9.5, mix(0.40, 0.77, soil), -1, 221);
        grass(12.8, -11.5, mix(0.37, 0.62, soil), 1, 350);
        powder("M -38 -10 Q -35 -14 -32 -13 Q -28 -16 -25 -13 Q -20 -13 -21 -10 Q -25 -8 -29 -10 Q -34 -8 -38 -10 Z",
          -38, -12, 17, snow * 0.89);
      });
    }

    function paintHusk() {
      local(119, seedY, -0.09, husk, husk, () => {
        const coat = paint(
          "M -25 1 C -25 -13 -12 -23 2 -27 C 12 -29 24 -20 28 -11 C 32 0 19 13 6 16 C -7 20 -23 14 -25 1 Z",
          linear(-13, -22, 13, 15, [
            [0, "#d2c793"], [0.26, "#9f9f72"], [0.47, "#58776a"], [0.73, "#415258"], [1, "#4e3042"]
          ]), "#352937", 1.6
        );

        inside(coat, () => {
          paint("M -30 2 C -15 -7 -20 -17 -1 -27 C -13 -11 -1 -9 -13 9 Q -20 16 -26 13 Z", "#2956528c");
          paint("M 5 -27 C 1 -20 -1 -17 0 -11 C 2 -6 -7 -2 -4 4 C -1 10 7 9 10 8 C 4 12 -4 11 -8 6 C -13 0 -3 -7 -4 -12 C -5 -19 -1 -23 5 -27 Z",
            "#48313c");
          paint("M 6 -26 C 0 -20 0 -16 2 -11 C 4 -6 -5 -2 -3 4 Q 0 8 6 8", null,
            linear(0, -24, 0, 8, [[0, "#fff4b8"], [0.48, "#ffc77c"], [1, "#a45a52"]]), 2);
          for (let i = 0; i < 7; i++) {
            const x = -18 + i * 6.2;
            paint(`M ${x} 9 C ${x + 6} 3 ${x - 2} -6 ${x + 11} -21`, null,
              i % 2 === 0 ? "#e0ca955e" : "#233e4a8e", 0.84);
          }
          paint("M -19 -5 C -19 -15 -9 -22 -1 -24 M 10 -25 Q 20 -22 23 -17", null, "#fff2c7ac", 1.29);
          for (let i = 0; i < 26; i++) {
            const x = -24 + grain(i + 11) * 51;
            const y = -22 + grain(i + 519) * 36;
            oval(x, y, 0.36 + grain(i + 61) * 0.58, 0.35, i % 3 === 0 ? "#ffeac48c" : "#362f46a1", -0.45);
          }
        });

        powder("M -16 -17 Q -11 -24 -6 -23 Q -2 -27 4 -26 Q 9 -29 14 -24 Q 20 -24 23 -18 Q 19 -17 15 -19 Q 9 -18 7 -21 Q 2 -18 -1 -20 Q -8 -17 -16 -17 Z",
          -16, -22, 39, snow * 0.78);
      });
    }

    const lean = 2.5 * sin(clock) + 11 * breeze + 3.1 * snow + 8.5 * dry + 4.5 * recoil;
    const topY = 83 + 0.8 * cos(clock) + 7.5 * snow + 17 * dry - 7 * unloading +
      2.8 * fruit * (1 - unloading) + 2.2 * charge;
    const spine = cubic(
      [119, 204.5],
      [95 + 0.16 * lean, 182],
      [146 + 0.55 * lean, 125 + 5 * dry],
      [135 + lean, topY]
    );
    const [headX, headY] = spine(reach);
    const [headDX] = tangent(spine, reach);
    const headAngle = 0.08 + 0.21 * headDX + 0.14 * breeze + 0.36 * dry -
      0.13 * unloading + 0.14 * recoil;

    const leafShape = path(
      "M -2 0 C 9 -6 12 -17 27 -23 C 39 -29 48 -21 58 -24 C 70 -27 77 -18 84 -22 " +
      "C 85 -16 78 -10 82 -6 Q 86 -1 92 2 C 84 3 82 7 76 9 C 70 12 68 8 63 13 " +
      "C 56 22 43 23 34 19 C 16 17 9 7 -2 0 Z"
    );
    const leafSpine = cubic([0, 0], [26, -2], [56, 8], [90, 2]);
    const upperVeinEnds = [-17, -23, -24, -21, -22, -20, -16];
    const lowerVeinEnds = [12, 17, 20, 20, 18, 14, 9];

    function leafBlade(index, side) {
      paint(leafShape, linear(26, -24, 42, 24, [
        [0, "#255b5b"], [0.19, tint("#71bc91", "#34716c", night)], [0.43, "#42937e"],
        [0.54, "#216963"], [0.77, "#174e57"], [1, "#293148"]
      ]), "#263342", 1.55);

      inside(leafShape, () => {
        opacity(leafDry * 0.93, () => {
          paint(leafShape, linear(47, -26, 39, 22, [
            [0, "#a77759"], [0.24, "#c89368"], [0.49, "#926653"], [0.73, "#67474c"], [1, "#452f3d"]
          ]));
        });
        paint("M -2 0 C 20 -21 27 -20 43 -14 C 55 -9 68 -17 84 -22 C 77 -14 66 -5 50 -3 C 26 -1 13 -5 -2 0 Z",
          linear(36, -22, 46, 5, [[0, "#d5ffc673"], [0.59, "#acdca540"], [1, "#b7ffe300"]]));
        paint("M -4 1 C 25 -2 34 4 54 5 C 71 5 78 1 92 2 C 80 8 65 12 49 13 C 28 12 12 4 -4 1 Z",
          linear(48, 1, 48, 14, [[0, "#102f39a0"], [1, "#162e3e00"]]));
        paint("M 61 7 C 74 3 76 -10 84 -22 C 85 -16 78 -10 82 -6 Q 86 -1 92 2 Q 78 9 74 8 Z",
          linear(78, -14, 80, 9, [[0, "#dbe3ab"], [0.37, "#81c1a2"], [0.74, "#37686a"], [1, "#713f59"]]),
          "#284f57ac", 0.68);

        for (let j = 0; j < 7; j++) {
          const from = 10 + 9.25 * j;
          const y = leafSpine(from / 90)[1];
          const upper = upperVeinEnds[j];
          const lower = lowerVeinEnds[j];
          const offset = 10 + 2 * sin(index + j);
          paint(`M ${from} ${y + 0.8} C ${from + 1} ${y - 5} ${from + offset - 6} ${upper + 6} ${from + offset} ${upper}
                 M ${from + 2} ${y + 1} C ${from + 5} ${y + 2} ${from + offset - 1} ${lower - 6} ${from + offset + 2} ${lower}`,
            null, "#12333d95", 1.53);
          paint(`M ${from} ${y} C ${from + 2} ${y - 5.5} ${from + offset - 6} ${upper + 5} ${from + offset} ${upper - 0.7}
                 M ${from + 2} ${y} C ${from + 6} ${y + 2} ${from + offset} ${lower - 6} ${from + offset + 2} ${lower - 0.5}`,
            null, leafDry > 0.5 ? "#f7c49990" : "#b1e0a488", 0.73);
          paint(`M ${from + 4} ${y - 7} q -2 -4 -1 -7 M ${from + 7} ${y - 11} q 6 -1 9 -4
                 M ${from + 8} ${y + 5} q 5 0 8 3`, null, "#cfedb14f", 0.53);
        }

        for (let k = 0; k < 30; k++) {
          const x = 8 + 76 * grain(300 * index + k);
          const y = -28 + 52 * grain(300 * index + k + 112);
          const radius = 0.31 + 0.53 * grain(k + 815);
          oval(x, y, radius * 1.65, radius, k % 4 === 0 ? "#21434d9e" : "#e1f2bc5b", -0.37);
        }

        paint("M -1 0 C 26 -2 56 8 90 2", null, "#113c48c5", 2.55);
        paint("M 0 -.5 C 26 -3 56 7 90 1.5", null,
          linear(0, 0, 92, 0, [[0, "#ccad7e"], [0.52, "#a7d4a6"], [0.83, "#d4e3ad"], [1, "#e8cb9c"]]), 1.07);

        opacity((daylight * 0.40 + rain * 0.37) * (1 - 0.42 * leafDry), () => {
          const x = side > 0 ? 25 : 43;
          oval(x, -9, 29, 11, radial(x, -9, 28, [[0, "#d6ffeea5"], [0.39, "#8ceac16e"], [1, "#a0fff100"]]), 0.12);
        });
        opacity(night * (index > 2 ? 0.36 : 0.10), () => {
          paint(leafShape, radial(24, -25, 48, [[0, "#ffd177ad"], [0.48, "#ffb96651"], [1, "#ff9f5600"]]));
        });
        opacity(rain * (1 - snow * 0.87), () => {
          for (let j = 0; j < 2; j++) {
            const roll = cycle(time + index * 0.47 + j * 1.41, 3.05);
            const [x, y] = leafSpine(0.19 + 0.79 * roll ** 1.55);
            opacity(ease(0, 0.14, roll) * (1 - ease(0.86, 1, roll)), () => {
              water(x, y - 2 + j * 5, 0.69 + j * 0.22, -1.05);
            });
          }
        });
      });

      paint("M 5 -4 C 14 -13 20 -23 33 -24 C 42 -26 52 -21 58 -24 C 68 -26 77 -19 82 -21", null,
        tint("#ccebc3", "#ffcc9f", leafDry) + "", 1.05);
      paint("M 30 18 Q 47 25 60 15 M 76 9 Q 83 6 90 2", null, "#a99ab38c", 0.76);

      powder("M 12 -13 Q 17 -19 22 -20 Q 26 -26 33 -24 Q 39 -28 45 -23 Q 51 -25 56 -21 Q 62 -22 65 -18 Q 60 -15 54 -17 " +
        "Q 48 -14 43 -18 Q 35 -15 30 -18 Q 25 -16 22 -17 Q 15 -12 12 -13 Z",
        12, -21, 53, snow * (index === 1 ? 0.58 : index === 0 ? 0.79 : 0.98));
    }

    const leafNodes = [
      [0.142, -1, 10, -15, 0.50, 0.25, true],
      [0.235,  1, 12, -15, 0.57, 0.15, false],
      [0.405, -1, 19, -10, 0.93, -0.18, false],
      [0.552,  1, 17, -10, 0.94, 0.04, true],
      [0.725,  1, 13, -12, 0.59, -0.55, false]
    ];

    function paintLeaves(inFront) {
      for (let i = 0; i < leafNodes.length; i++) {
        const [node, side, length, rise, size, angle, front] = leafNodes[i];
        if (front !== inFront) continue;
        const grown = ease(node, node + 0.20, reach);
        if (grown < 0.004) continue;
        const [x, y] = spine(node);
        const lag = sin(3 * clock - 0.91 * i);
        const loaded = 0.20 * snow + 0.40 * dry;
        const bend = 0.11 * breeze + 0.036 * lag + 0.09 * recoil;
        const dx = (side * length * (0.52 + 0.48 * grown) + 1.5 * breeze) * grown;
        const dy = (rise + 4.5 * loaded) * grown;
        const twig = cubic([x, y], [x + dx * 0.42, y + 2 * grown],
          [x + dx * 0.76, y + dy - 4 * grown], [x + dx, y + dy]);
        const sap = linear(x, y, x + dx, y + dy, [
          [0, "#193b43"], [0.44, tint("#629a75", "#a67959", leafDry)], [1, "#44695a"]
        ]);
        tube(twig, 1, 2.48 * grown ** 0.58, 0.48 * grown, sap, "#263840", "#d9d3a592", 12);

        const bladeSize = size * canopy * grown ** 0.72 * (1 - 0.045 * dry);
        const bladeAngle = angle + loaded + side * bend - 0.55 * (1 - grown);
        local(x + dx, y + dy, 0, side, 1, () => {
          local(0, 0, bladeAngle, bladeSize, bladeSize * mix(0.57, 1, grown) * (1 - 0.30 * dry), () => {
            leafBlade(i, side);
          });
        });
      }
    }

    function paintStem() {
      const color = linear(107, 199, headX + 5, max(50, headY - 8), [
        [0, "#424143"], [0.22, "#417662"], [0.54, "#5a9979"],
        [0.82, tint("#83b087", "#39726c", night)], [1, "#497168"]
      ]);
      const glow = linear(113, 199, headX, headY - 3, [
        [0, "#d6ad7c8c"], [0.43, "#c1ebbb91"], [1, "#fff1bdcc"]
      ]);
      const stemShape = tube(spine, reach, mix(3.9, 5.1, reach), mix(0.66, 2.35, ease(0.42, 0.74, reach)),
        color, "#20353e", glow, 25);

      inside(stemShape, () => {
        opacity(leafDry * 0.93, () => {
          paint(stemShape, linear(106, 205, 147, 90, [
            [0, "#62504b"], [0.34, "#816647bd"], [0.73, "#af8761"], [1, "#8f6153"]
          ]));
        });
        for (let i = 0; i < 19; i++) {
          const u = reach * (i + 0.45) / 19;
          const [x, y] = spine(u);
          const [dx, dy] = tangent(spine, u);
          const ridge = new Path2D();
          ridge.moveTo(x + dy * 3.9, y - dx * 3.9);
          ridge.quadraticCurveTo(x - dx * 1.1, y - dy * 1.1, x - dy * 4.8, y + dx * 4.8);
          paint(ridge, null, i % 3 === 0 ? "#edc79787" : "#23384468", i % 3 === 0 ? 1.0 : 0.58);
        }
      });

      const [x, y] = spine(0.659);
      local(x, y, 0.28, 1, 1, () => {
        powder("M -4 0 Q -4 -4 -1 -5 Q 0 -7 2 -4 Q 4 -3 3 1 L 2 6 Q 1 9 -1 7 Q -2 3 -4 0 Z",
          -4, -2, 8, snow * 0.79 * ease(0.66, 0.75, reach));
      });
    }

    const bractShape = path("M -7 7 C -17 -1 -14 -13 -8 -22 C -2 -30 7 -31 8 -43 C 17 -35 15 -25 10 -16 C 9 -7 3 2 -7 7 Z");

    function bract(angle, sx, sy, dryness) {
      local(0, 0, angle, sx, sy, () => {
        paint(bractShape, linear(-10, -29, 12, 3, [
          [0, tint("#a0c197", "#d39c71", dryness)], [0.37, tint("#397a72", "#9e634e", dryness)],
          [0.73, tint("#26545c", "#72434a", dryness)], [1, "#402c45"]
        ]), "#382e42", 1.35);
        paint("M -7 5 C -10 -9 -4 -17 3 -24 Q 10 -32 8 -42 M -7 -3 Q -1 -7 7 -13",
          null, "#e3d5a3ab", 0.84);
        paint("M 9 -40 Q 14 -31 8 -19", null, "#e8bbab93", 0.76);
      });
    }

    function calyx(spread, loaded) {
      const clasp = 1 - ease(0.05, 0.72, spread);
      bract(mix(-1.17, -0.39, clasp) + 0.29 * loaded, -0.76, mix(0.94, 0.59, clasp), dry);
      bract(mix(1.20, 0.42, clasp) - 0.26 * loaded, 0.78, mix(1.02, 0.63, clasp), dry);
      bract(-0.24 - 0.41 * spread, 0.62, mix(0.84, 0.60, clasp), dry);
      bract(0.59 + 0.17 * spread, -0.68, mix(0.67, 0.63, clasp), dry);
      paint("M -12 2 C -14 -3 -9 -10 1 -10 C 10 -12 17 -5 13 1 C 10 6 5 11 0 12 Q -7 10 -12 2 Z",
        linear(-7, -10, 6, 12, [[0, "#d2bd87"], [0.28, "#65896e"], [0.60, "#34565a"], [1, "#352c42"]]),
        "#392e42", 1.18);
      paint("M -11 -1 Q -5 2 0 9 Q 4 4 12 0", null, "#dbbb8d89", 0.94);
    }

    const petalShape = path(
      "M -5 7 C -17 1 -22 -10 -27 -22 C -32 -31 -26 -40 -19 -44 Q -14 -47 -14 -55 " +
      "C -6 -49 1 -52 5 -48 C 14 -53 22 -50 28 -61 C 33 -50 28 -40 26 -34 " +
      "C 31 -27 21 -15 13 -8 C 8 0 2 5 -5 7 Z"
    );
    const silkColors = ["#e999a8", "#e998bc", "#ffd0b9", "#eaa2ba", "#fcb9a8"];

    function petal(index, front, curl = 0) {
      const silk = silkColors[index % silkColors.length];
      paint(petalShape, linear(12, -53, -13, 6, [
        [0, tint("#fff1d3", "#f6ddb3", curl)], [0.18, tint(silk, "#d59b91", curl)],
        [0.45, tint(front ? "#d66994" : "#ba6a9c", "#ae6478", curl)],
        [0.72, front ? "#a44374" : "#9d407b"], [1, "#59284e"]
      ]), front ? "#6a3255" : "#5e325b", 1.43);

      inside(petalShape, () => {
        paint("M -5 8 C -22 -2 -26 -22 -30 -30 C -16 -31 -18 -45 -14 -55 C -5 -47 -7 -36 -13 -30 C -18 -20 -9 -8 -5 8 Z",
          linear(-27, -41, -5, 7, [[0, "#fff4e2a6"], [0.34, "#efaecb6e"], [0.73, "#61295077"], [1, "#3d254366"]]));
        paint("M -6 6 C 4 -10 6 -22 16 -32 C 24 -41 27 -43 28 -61 C 33 -50 27 -38 27 -35 " +
          "C 31 -26 22 -17 15 -10 C 8 -1 1 1 -6 6 Z",
          linear(26, -53, -1, 5, [[0, "#fff5d2ed"], [0.26, "#fcc6b5bd"], [0.57, "#a1417486"], [1, "#601e5f00"]]));
        paint("M -4 -1 C 0 -15 13 -19 17 -31 C 22 -42 21 -45 24 -49 C 20 -32 28 -30 15 -17 Q 8 -7 -4 -1 Z",
          "#ffd4bb48");
        opacity(1 - 0.47 * curl, () => {
          paint(petalShape, radial(-5, -10, front ? 36 : 44, [
            [0, night > 0.58 ? "#ffe8a4f1" : "#ffd592b3"], [0.24, "#ffc48496"],
            [0.57, "#ffa07b5e"], [1, "#f681a800"]
          ], -7, -5));
        });
        opacity(daylight * 0.46, () => {
          paint(petalShape, radial(-6, -32, 34, [[0, "#fff7db94"], [0.53, "#ffd6bc49"], [1, "#ffd2c200"]]));
        });

        for (let j = 0; j < 9; j++) {
          const ex = -26 + j * 6.39;
          const ey = -38 - 13 * sin(Math.PI * (j + 0.8) / 11);
          const sx = -7 + j * 1.4;
          paint(`M ${sx} ${4 - j * 0.24} C ${sx - 7 + j * 0.66} -12 ${ex - 5} ${ey + 12} ${ex} ${ey}`,
            null, j % 3 === 0 ? "#762d605f" : "#ffdfc366", j % 3 === 0 ? 0.70 : 0.61);
        }
        paint("M -6 4 C -13 -11 -10 -19 -5 -28 C -1 -36 7 -37 9 -46 M -1 -5 C 4 -13 9 -15 12 -25",
          null, "#ffdbbfc0", 1.06);

        for (let j = 0; j < 27; j++) {
          const seed = 81 * index + j;
          const x = -30 + 60 * grain(seed + 201);
          const y = -58 + 64 * grain(seed + 649);
          const radius = 0.27 + 0.62 * grain(seed + 1012);
          oval(x, y, radius, radius * 0.52, j % 5 === 0 ? "#7d36686e" : "#fff1cc83", -0.83);
        }

        opacity(rain * (1 - 0.84 * snow), () => {
          const bead = cycle(time + index * 0.37, 2.70);
          const travel = front ? bead * bead : 1 - bead * bead;
          const x = mix(1, 22, travel) + 2.3 * sin(Math.PI * travel);
          const y = mix(-15, -47, travel);
          opacity(ease(0, 0.13, bead) * (1 - ease(0.87, 1, bead)), () => {
            water(x, y, 0.76, front ? 2.47 : -0.45);
          });
        });
      });

      paint("M -27 -29 Q -30 -37 -20 -44 Q -15 -47 -14 -54 M -10 -53 Q -3 -49 5 -48 Q 11 -52 18 -53 Q 24 -55 28 -60",
        null, "#fff0d4d6", 1.25);
      paint("M 28 -58 C 31 -48 27 -41 25 -34 M 27 -32 C 28 -26 20 -17 15 -12",
        null, "#ffe4c7ad", 0.99);
      paint("M -25 -21 Q -19 -5 -8 4", null, "#f5accb85", 0.82);

      if (!front && (index === 1 || index === 2 || index === 3)) {
        powder("M -15 -48 Q -13 -51 -14 -54 Q -8 -50 -4 -51 Q 1 -53 6 -49 Q 12 -54 17 -53 Q 24 -54 27 -59 " +
          "Q 29 -54 25 -51 Q 22 -47 17 -49 Q 12 -45 7 -48 Q 3 -44 -2 -47 Q -9 -46 -15 -48 Z",
          -15, -50, 43, snow * 0.91 * (1 - curl));
      }
    }

    const rearPetals = [
      [-1.23, 0.96, -1.00, 0.01, 0.17],
      [-0.74, 1.00, -0.91, 0.16, 0.29],
      [-0.15, 1.00,  0.87, 0.05, 0.35],
      [ 0.45, 0.97,  0.92, 0.24, 0.25],
      [ 1.04, 0.99,  1.03, 0.12, 0.20]
    ];
    const nearPetals = [
      [-1.83, 0.94, -0.91, 0.19, 0.05],
      [ 1.64, 0.93,  0.89, 0.11, 0.11],
      [ 2.21, 0.69,  0.84, 0.29, 0.025],
      [-2.72, 0.65, -0.78, 0.24, 0.13],
      [ 2.99, 0.51,  0.64, 0.34, 0.075]
    ];

    function placePetal(spec, index, front, spread, lengthened) {
      const [angle, tall, breadth, delay, fallsAt] = spec;
      const past = ramp(fallsAt, fallsAt + 0.57, shedding);
      if (past >= 1) return;

      const opening = ease(delay * 0.68, 0.78 + delay * 0.48, spread);
      const curl = ease(0, 0.37, past);
      const flight = ramp(0.31, 1, past);
      const turn = sin(Math.PI * flight);
      const direction = Math.sign(angle);
      const settle = 1 - ease(0.77, 1, flight);
      const flutter = (0.038 + 0.094 * wind) * sin(3 * clock + index * 0.71) *
        (0.30 + 0.70 * opening) * (1 - 0.46 * snow);
      const folded = angle * (front ? 0.12 : 0.24);
      const hinge = mix(folded, angle, opening) + flutter +
        Math.sign(breadth) * (0.11 * snow + 0.11 * bloomLift * actionOnBud - 0.08 * charge * actionOnBud) +
        direction * (0.80 * curl + 4.3 * flight) + 0.30 * turn * sin(2 * tau * flight + index);
      const width = breadth * mix(0.23, 1, lengthened) * mix(0.31, 1, opening) *
        (1 - 0.56 * curl) * (1 - 0.55 * turn * abs(sin(tau * flight + index))) * settle;
      const length = tall * mix(0.34, 1, lengthened) * mix(front ? 0.52 : 0.65, 1, opening) *
        (1 - 0.41 * curl) * settle;
      const x = direction * ((8 + (index % 4) * 5.2) * flight + 4.7 * turn) + 8 * turn * breeze;
      const y = (front ? mix(0, 4, opening) : -1) - 12 * (1 - lengthened) +
        4 * curl + (49 + (index % 5) * 6.0) * flight ** 1.4 - 5 * turn;

      local(x, y, hinge, width, length, () => {
        c.transform(1, 0, direction * 0.17 * curl, 1, 0, 0);
        petal(index, front, curl);
      });
    }

    function stamens(spread) {
      const exposed = ease(0.17, 0.70, spread) * remainingCup;
      if (exposed <= 0.002) return;

      local(0, 2.8 * (1 - exposed), 0.12 * (1 - remainingCup), exposed ** 0.63, exposed ** 0.88, () => {
        paint("M -23 -2 C -21 -14 -7 -19 8 -17 C 21 -15 29 -8 25 0 C 19 12 -10 14 -23 -2 Z",
          radial(0, -3, 28, [[0, "#fff1b9"], [0.35, "#ffcf86"], [0.67, "#d97269"], [1, "#7e345f"]], -4, -5),
          "#893c609c", 0.94);
        paint("M -24 -1 Q -12 11 1 9 Q 17 9 25 -1", null, "#ffe7b897", 1.12);

        for (let j = 0; j < 15; j++) {
          const u = j / 14;
          const x = mix(-23, 23, u);
          const baseY = 1 + 6.6 * sin(Math.PI * u);
          const height = 8 + 12 * sin(Math.PI * u) + 5 * grain(j + 22);
          const drift = 1.2 * sin(3 * clock - j * 0.61) + 2.2 * breeze;
          const endX = x + drift;
          const endY = baseY - height * mix(0.46, 1, remainingCup);
          const curve = `M ${x * 0.51} ${baseY} Q ${x * 0.82 + drift} ${endY + 6} ${endX} ${endY}`;
          paint(curve, null, "#6f364e8c", 1.65);
          paint(curve, null, j % 3 === 0 ? "#fff1b1" : "#f9bb71", 0.79);
          local(endX, endY, x * 0.023 + 0.26, 1, 1, () => {
            paint("M -1.7 2 C -3 -1 -1 -4.8 1 -4.4 C 3.9 -3 3 1.9 .4 2.7 Q -.7 3 -1.7 2 Z",
              linear(-2, -4, 2, 2, [[0, "#fff7ba"], [0.47, "#f7c16b"], [1, "#d37260"]]), "#a35c5bb4", 0.65);
            oval(-0.76, -2.69, 0.47, 0.83, "#fffcdc", 0.36);
          });
        }

        local(1.5 * breeze, -1.5, 0.07 * sin(clock) + (1 - remainingCup) * 0.32, 1, 1, () => {
          paint("M -4 4 C -1 -6 -8 -10 -8 -18 C -9 -25 -5 -29 0 -32 C -1 -24 4 -26 4 -19 C 5 -27 10 -28 13 -27 " +
            "C 11 -21 9 -17 5 -13 C 1 -8 1 -1 2 4 Z",
            linear(-8, -28, 7, 3, [[0, "#fff9ce"], [0.35, "#ffd777"], [0.66, "#e49259"], [1, "#a44b54"]]),
            "#994e5a", 0.93);
          paint("M -4 1 C -2 -7 -6 -13 -5 -21 Q -5 -25 -2 -28 M 1 -11 Q 8 -19 11 -24",
            null, "#fff3c2", 0.92);
          oval(-0.2, -31, 1.35, 1.92, "#fff7cf", 0.39);
          oval(12.2, -27.1, 1.53, 1.1, "#ffeaa8", -0.42);
        });
      });
    }

    function flower(spread) {
      const lengthened = ease(0.09, 1, bud);
      const throat = ease(0.12, 0.64, spread) * remainingCup;
      const glowSize = mix(0.18, 1, max(lengthened * 0.53, spread)) * mix(0.4, 1, remainingCup);
      opacity(night * littleLight * (0.20 + spread * 0.80) * remainingCup, () => {
        local(0, -4, 0, glowSize, glowSize, () => {
          oval(0, -13, 43, 44, radial(0, -12, 44, [[0, "#ffca7960"], [0.58, "#f7946730"], [1, "#f88b6500"]]));
        });
      });

      for (let i = 0; i < rearPetals.length; i++) placePetal(rearPetals[i], i, false, spread, lengthened);

      if (throat > 0.002) {
        local(0, 1.5 * (1 - throat), 0, throat ** 0.65, throat, () => {
          paint("M -32 2 C -25 -14 -8 -22 10 -19 C 24 -17 36 -6 33 4 C 25 21 -18 22 -32 2 Z",
            radial(1, -3, 35, [[0, "#fabb83"], [0.47, "#ad4d73"], [1, "#643256"]], -4, -6),
            "#703456b6", 1);
        });
      }

      for (let i = 0; i < nearPetals.length; i++) placePetal(nearPetals[i], i + 5, true, spread, lengthened);
      stamens(spread);

      const clasp = (1 - ease(0.08, 0.64, spread)) * remainingCup;
      if (clasp > 0.002) {
        local(-1.5, 1.2, 0, 1, 1, () => {
          bract(mix(-1.63, -0.14, clasp), -0.71 * clasp ** 0.60, 0.72 * clasp ** 0.48, dry);
        });
        local(2.0, 1.1, 0, 1, 1, () => {
          bract(mix(1.66, 0.34, clasp), 0.63 * clasp ** 0.60, 0.65 * clasp ** 0.48, dry);
        });
      }

      if (throat > 0.002) {
        local(0, 0, 0, throat ** 0.65, throat, () => {
          paint("M -27 9 C -22 14 -16 15 -10 14 M 17 16 Q 23 16 29 11", null, "#ffe2b9a6", 1.16);
        });
      }
    }

    const fruitSkin = path(
      "M -4 -37 C 6 -41 15 -34 22 -32 C 32 -32 41 -20 41 -7 C 44 7 38 20 28 25 " +
      "C 21 31 13 31 6 33 C -2 35 -10 31 -16 31 C -29 29 -38 22 -41 10 " +
      "C -46 -4 -40 -20 -29 -28 C -23 -35 -13 -39 -4 -37 Z"
    );

    function berry(ripe, dust, aura) {
      opacity(night * littleLight * (0.45 + 0.55 * ripe) * aura, () => {
        oval(1, 0, 53, 51, radial(1, 0, 51, [
          [0, "#ffd17398"], [0.53, "#ffb85e4d"], [0.80, "#f38d5c1d"], [1, "#ff995500"]
        ], -4, -4));
      });

      paint(fruitSkin, radial(3, 1, 52, [
        [0, tint("#ffe8a4", "#fff5bf", night)], [0.27, tint("#f9e4a0", "#ffd47e", ripe)],
        [0.55, tint("#ffae64", "#e89a58", dry)], [0.76, "#d86c65"], [0.92, "#a65071"], [1, "#663b5b"]
      ], -9, -9), "#633552", 1.69);

      inside(fruitSkin, () => {
        paint("M -40 -17 C -29 -31 -21 -36 -8 -37 C -21 -30 -24 -19 -20 -6 C -15 10 -17 23 -10 34 C -23 32 -39 26 -43 6 Z",
          linear(-37, -17, -10, 32, [[0, "#ffe8a276"], [0.47, "#c858765d"], [1, "#962f685e"]]));
        paint("M 6 -40 C 34 -32 46 -19 44 0 C 41 22 30 29 8 35 Q 29 20 30 4 C 32 -11 23 -26 6 -40 Z",
          linear(18, -37, 31, 28, [[0, "#ffedb3a4"], [0.45, "#ffcd9873"], [0.78, "#b5466562"], [1, "#692e5744"]]));
        paint("M -43 4 C -25 28 -6 21 2 31 C 16 22 31 22 42 7 C 37 35 18 39 2 37 C -20 40 -44 24 -43 4 Z",
          "#7a355b56");
        paint(fruitSkin, radial(2, 7, 31, [[0, "#fff6bba1"], [0.34, "#ffdc8288"], [0.68, "#ffc26655"], [1, "#ffc56800"]], -3, 1));
        opacity((1 - ripe) * 0.43, () => {
          paint(fruitSkin, radial(-17, -24, 52, [[0, "#d3f5be9e"], [0.56, "#9dbc8b6f"], [1, "#c2dc8900"]]));
        });

        const ribs = [
          "M -6 -36 C -38 -25 -37 9 -24 22 Q -17 31 -15 31",
          "M 1 -37 C -19 -27 -22 -10 -19 5 C -16 23 -9 30 -3 33",
          "M 8 -36 C 15 -18 18 -6 15 9 Q 12 27 5 33",
          "M 13 -33 C 31 -23 35 -11 32 6 C 29 20 20 27 12 31",
          "M 23 -30 C 42 -18 40 7 32 17"
        ];
        const ribColor = linear(-10, -35, 16, 30, [[0, "#81395581"], [0.33, "#ffe8af9b"], [0.62, "#ffe29da3"], [1, "#ae52666b"]]);
        for (let j = 0; j < ribs.length; j++) paint(ribs[j], null, ribColor, j === 1 ? 1.42 : 0.88);

        for (let j = 0; j < 5; j++) {
          const x = -13 + j * 6.4;
          const y = -2 + (1 - abs(j - 2) / 2) * 11;
          const curl = 4 * sin(0.7 * j - 1.4);
          paint(`M ${x * 0.48} -29 Q ${x + curl} -11 ${x} ${y - 1}`, null, "#fff0b67b", 0.75);
          local(x, y, 0.14 * (j - 2), 0.75 + (4 - abs(j - 2)) * 0.065, 1, () => {
            paint("M 0 -4 C 3 -3 3.3 1.2 1.1 4 C -1.4 5.6 -3.2 2.1 -2.2 .5 Q -.5 -1.9 0 -4 Z",
              linear(-2, -4, 2, 4, [[0, "#fff8cb"], [0.54, "#f6be69"], [1, "#c26963"]]), "#ad62627d", 0.6);
            oval(-0.63, -0.48, 0.54, 0.97, "#fffad1", 0.14);
          });
        }

        for (let j = 0; j < 52; j++) {
          const x = -42 + 84 * grain(j + 231);
          const y = -35 + 68 * grain(j + 1267);
          if (y < -11 || y > 18 || abs(x) > 23) {
            const size = 0.32 + grain(j + 296) * 0.73;
            oval(x, y, size, size * 0.68, j % 3 ? "#ffedb387" : "#aa4e6c7b", 0.32);
          }
        }

        paint("M -32 -15 C -30 -25 -20 -32 -9 -33 C -14 -29 -18 -24 -24 -20 Q -29 -16 -32 -15 Z",
          linear(-22, -32, -22, -13, [[0, "#fffce7e0"], [0.54, "#fff4cd9d"], [1, "#fff2c90a"]]));
        paint("M -34 -10 Q -35 -7 -35 -2 M 31 14 Q 25 23 16 25", null, "#fff2cdae", 1.35);
        paint("M -26 -26 Q -22 -29 -18 -30", null, "#fffef3", 1.12);

        opacity(rain * (1 - snow * 0.75), () => {
          const roll = cycle(time + 0.43, 3.1);
          opacity(ease(0, 0.14, roll) * (1 - ease(0.85, 1, roll)), () => {
            water(-30, 3 + 11 * roll ** 1.8, 1.05, 0.18);
          });
          water(27, -5, 0.72, -0.28);
        });
      });

      paint("M -38 -12 Q -34 -26 -21 -32 Q -12 -38 -4 -37 M 18 -33 Q 28 -32 33 -26 " +
        "M 34 18 Q 28 27 14 30 M -37 15 Q -32 23 -25 25", null, "#ffd9b7c5", 1.24);
      paint("M -13 -34 C -12 -41 -8 -37 -8 -43 Q -3 -41 -2 -36 C 2 -43 4 -42 8 -44 Q 6 -39 11 -35 " +
        "C 6 -33 3 -36 0 -33 Q -7 -32 -13 -34 Z",
        linear(-4, -42, -1, -32, [[0, "#d9c38f"], [0.41, "#7f9276"], [1, "#62485a"]]), "#67404f", 0.96);
      paint("M -10 -36 Q -8 -37 -8 -41 M 0 -35 Q 2 -39 6 -42", null, "#f7d7a09c", 0.86);

      powder("M -24 -30 Q -23 -34 -18 -35 Q -15 -39 -9 -38 Q -7 -41 -1 -39 Q 3 -42 8 -39 " +
        "Q 13 -40 18 -35 Q 24 -36 27 -31 Q 25 -28 19 -31 Q 13 -29 9 -33 Q 4 -31 1 -34 " +
        "Q -5 -31 -9 -34 Q -14 -30 -18 -32 Q -21 -29 -24 -30 Z",
        -24, -36, 51, snow * dust);
    }

    function sideBud(spread) {
      bract(-0.51, -0.60, 0.76, dry);
      bract(0.58, 0.56, 0.72, dry);

      const shell = paint("M -7 7 C -16 2 -23 -8 -19 -21 C -14 -35 -3 -35 3 -49 C 7 -40 15 -35 17 -29 " +
        "C 24 -17 19 -5 8 3 C 3 7 -1 8 -7 7 Z",
        linear(-17, -35, 16, -2, [[0, "#fff0c4"], [0.27, "#e7adad"], [0.47, "#c97b95"], [0.73, "#834568"], [1, "#4a3655"]]),
        "#5a3b55", 1.39);

      inside(shell, () => {
        paint("M -11 4 C -19 -14 -10 -29 0 -42 C -4 -30 -3 -19 -7 -11 Q -10 -3 -5 7 Z", "#ebd6a881");
        paint("M 1 7 C 12 -12 10 -23 3 -29 Q -1 -36 3 -49 C 5 -38 15 -32 17 -21 Q 21 -4 1 7 Z", "#f9b2b962");
        paint("M -8 3 C -12 -10 -9 -19 -2 -29 Q 5 -37 3 -47 M 1 5 C 12 -11 9 -19 5 -26", null, "#ffeac6b6", 1.07);
        opacity(night * littleLight, () => {
          paint(shell, radial(1, -12, 29, [[0, "#ffdf8caf"], [0.53, "#ffb37d80"], [1, "#ffb17500"]]));
        });
        opacity(rain * (1 - snow), () => {
          const slip = cycle(time + 0.79, 2.8);
          opacity(ease(0, 0.14, slip) * (1 - ease(0.82, 1, slip)), () => {
            water(8 + 3 * slip, -31 + 36 * slip ** 1.45, 1.2, -0.22);
          });
        });
      });

      bract(-1.12, -0.60, 0.55 + 0.10 * spread, dry);
    }

    const sideGrown = ease(0.55, 0.95, reach);
    const [forkX, forkY] = spine(0.55);
    const budX = forkX + (-51 + 2.5 * breeze) * sideGrown;
    const budY = forkY + (-35 + 7 * snow + 12 * dry) * sideGrown;
    const budTilt = -0.37 + 0.12 * sin(clock - 0.8) + 0.21 * breeze + 0.24 * dry + recoil * 0.25;
    const sideSize = (0.41 + 0.08 * daughter) * canopy * sideGrown ** 0.74;

    function paintSideTwig() {
      if (sideGrown < 0.005) return;
      const twig = cubic([forkX, forkY], [forkX - 19 * sideGrown, forkY - sideGrown],
        [budX + 12 * sideGrown, budY + 18 * sideGrown], [budX, budY]);
      tube(twig, 1, 2.63 * sideGrown ** 0.55, 0.64 * sideGrown, linear(forkX, forkY, budX, budY, [
        [0, "#2b494a"], [0.45, tint("#558d77", "#927053", dry)], [1, "#a9b68d"]
      ]), "#2c3943", "#f3cfa788", 14);
    }

    function paintSideTop() {
      if (sideGrown < 0.012) return;
      const shell = 1 - ease(0.04, 0.39, shedding);
      const collar = ease(0.08, 0.38, shedding);
      if (collar > 0.002) {
        local(budX, budY, budTilt, sideSize * collar, sideSize * collar, () => calyx(0.50, 0.88));
      }
      if (shell > 0.002) {
        local(budX, budY, budTilt - 0.53 * (1 - shell), sideSize * shell ** 0.68, sideSize * shell, () => sideBud(open));
      }
      if (daughter <= 0.002) return;

      const launched = ramp(0.21, 1.55, dropTime) * ease(0.44, 0.96, daughter);
      const u = mix(launched, 1, sideFall);
      const rest = ease(0.78, 1, u);
      const settledOnFall = ease(0.39, 0.58, fall) * (1 - ease(0.64, 0.87, fall));
      const detach = max(1 - rest, settledOnFall);
      const size = 0.93 * sideSize * daughter ** 0.77 * detach;
      const tilt = budTilt * (1 - u) + sin(tau * u) * 0.43;
      const x = mix(budX, 94 + 3.2 * breeze, u) + 5 * sin(Math.PI * u) * (breeze - 0.56);
      const landing = 223.7 - size * (35.2 + 43 * abs(sin(tilt)));
      const y = mix(budY - 9 * daughter, landing, u ** 1.48);
      if (size > 0.002) {
        local(x, y, tilt, size, size, () => berry(daughter, 0.80 * (1 - u), 1 - ease(0.57, 0.94, u)));
      }

      const regrow = ease(1.82, 2.96, dropTime) * launched * (1 - sideFall);
      if (regrow > 0.002) {
        const replacement = sideSize * 0.93 * daughter ** 0.77 * regrow;
        local(budX, budY - 9 * regrow, budTilt, replacement, replacement, () => berry(daughter * regrow, 0.80, 1));
      }
    }

    function loosePetal(x, y, angle, size, flip) {
      if (size < 0.003) return;
      local(x, y, angle, size * flip, size, () => {
        paint("M -8 6 C -14 0 -10 -7 -5 -8 Q 1 -8 3 -12 C 5 -9 8 -11 11 -13 C 13 -4 9 1 3 4 Q -2 10 -8 6 Z",
          linear(-4, -12, 3, 8, [[0, "#ffe2bb"], [0.37, "#daa790"], [0.70, "#ac6378"], [1, "#713e60"]]),
          "#76495d", 0.87);
        paint("M -8 5 Q -6 -2 0 -4 Q 6 -6 10 -12 M -2 2 Q 1 2 5 -1", null, "#ffe4b6b0", 0.75);
      });
    }

    c.save();
    c.lineCap = "round";
    c.lineJoin = "round";

    paintEarthBack();
    paintRoots();
    paintSideTwig();
    paintLeaves(false);
    paintStem();
    paintHusk();
    paintEarthFront();
    paintLeaves(true);
    paintSideTop();

    if (bud > 0.002) {
      const crown = canopy * bud ** 0.70;
      local(headX, headY, headAngle, crown, crown, () => {
        calyx(mix(open, 0.50, ease(0.14, 0.83, shedding)), 0.88 * fruit * (1 - unloading));
        if (shedding < 0.93) flower(open);

        const scar = max(unloading, renewal * unloading);
        if (scar > 0.002) {
          local(0, -6, 0, scar ** 0.54, scar ** 0.54, () => {
            paint("M -10 2 C -10 -3 0 -7 8 -4 Q 15 -2 11 3 C 7 9 -6 10 -10 2 Z",
              linear(-2, -6, 3, 9, [[0, "#dba885"], [0.49, "#a6735c"], [1, "#573749"]]),
              "#5e3e4b", 0.98);
            oval(1, 0, 4.3, 1.9, "#563147", -0.15, "#f0b78d", 0.65);
          });
        }
      });
    }

    if (fruit > 0.002) {
      const size = canopy * 1.03 * fruit ** 0.75 * (1 - 0.055 * dry);
      const tilt = headAngle * (1 - mainFall) + 0.41 * sin(tau * mainFall) * (1 - mainFall);
      const stemOffset = 15 * fruit ** 0.72;
      const attachedX = headX + stemOffset * sin(headAngle);
      const attachedY = headY - stemOffset * cos(headAngle);
      const x = mix(attachedX, 184, mainFall) + 10 * sin(Math.PI * mainFall) * (0.52 + breeze);
      const landing = 223.8 - size * (35.2 + 43 * abs(sin(tilt)));
      const y = mix(attachedY, landing, mainFall ** 1.66);
      const ripe = max(fruit, ease(0, 0.14, fall));
      local(x, y, tilt, size, size, () => berry(ripe, 1 - mainFall, 1 - ease(0.57, 0.94, mainFall)));

      const cup = ease(0.06, 0.53, fruit) * (1 - ease(0, 0.27, mainFall));
      if (cup > 0.002) {
        local(headX, headY, headAngle, canopy * cup ** 0.56, canopy * cup ** 0.56, () => {
          bract(-1.49, -0.46, 0.55, dry);
          bract(1.64, 0.45, 0.50, dry);
          paint("M -14 3 Q -8 4 -2 9 Q 2 11 8 6 Q 12 4 15 2 Q 8 12 1 13 Q -7 11 -14 3 Z",
            linear(-6, 3, 4, 13, [[0, "#87a684"], [0.56, "#5d6d62"], [1, "#473446"]]), "#483c49", 0.86);
        });
      }
    }

    const springPetals = open * bud * remainingCup;
    for (let i = 0; i < 3; i++) {
      const paper = ramp(0.01 + i * 0.13, 0.73 + i * 0.092, fall);
      const spring = ramp(0.16 + i * 0.12, 1.62 + i * 0.13, dropTime);
      const u = max(paper, spring * springPetals);
      const life = u * (1 - ease(0.81, 1, u));
      if (life <= 0.002) continue;
      const direction = i === 1 ? 1 : -1;
      const curved = sin(Math.PI * u);
      const drift = direction * (19 + i * 10) * u + curved * (10 * breeze + 4 * sin(tau * u + i));
      const x = headX + direction * (18 + 5 * i) + drift;
      const y = mix(headY + (i - 1) * 8, 207 + 1.6 * i, u ** 1.37) - 8 * curved;
      const rotation = direction * (0.28 + 5.7 * u) + 0.68 * sin(tau * u + i) * curved;
      const flip = 0.86 * cos(tau * u * 1.28 + 0.64 * i);
      const width = flip < 0 ? min(-0.065, flip) : max(0.065, flip);
      const residue = paper > spring * springPetals ? 1 - renewal : springPetals;
      const size = (0.61 + 0.10 * i) * ease(0, 0.12, u) * (1 - ease(0.81, 1, u)) * residue;
      loosePetal(x, y, rotation, size, width);
    }

    c.restore();
  }
});