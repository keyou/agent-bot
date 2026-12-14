Kaka.define({
  type: "plant",
  name: "萝卜",
  use: "plant",
  draw: (() => {
    const bulb = new Path2D(`
      M -4 -4 C -14 -6 -26 -10 -36 -3
      C -47 4 -49 17 -42 29
      C -35 41 -18 47 -2 46
      C 16 46 34 39 41 27
      C 49 14 44 1 34 -5
      C 23 -12 8 -6 -4 -4 Z
    `);
    const ivory = new Path2D(`
      M -55 21 C -43 21 -34 23 -24 26
      C -6 33 13 33 29 27 Q 44 22 54 16
      L 56 57 L -55 57 Z
    `);
    const colourEdge = new Path2D(`
      M -51 21 C -40 21 -34 22 -24 25
      C -6 32 13 32 29 26 Q 42 22 50 17
    `);
    const shoulderGlint = new Path2D(`
      M -36 10 C -34 4 -26 0 -17 0
      C -12 0 -11 3 -16 4 C -24 5 -29 7 -33 11
      C -35 13 -37 13 -36 10 Z
    `);
    const bellyRim = new Path2D(`M 4 42 C 18 41 30 35 36 28`);
    const crownShadow = new Path2D(`
      M -16 -6 C -10 -8 9 -8 16 -5
      C 16 -1 9 3 1 3 C -7 3 -13 1 -16 -6 Z
    `);

    const blade = new Path2D(`
      M 0 -9 C -6 -13 -12 -17 -11 -23
      C -16 -25 -18 -31 -14 -35
      C -17 -41 -11 -49 -4 -51
      C 0 -53 3 -54 5 -52
      C 13 -49 17 -42 14 -36
      C 17 -32 15 -26 10 -24
      C 11 -18 6 -13 0 -9 Z
    `);
    const foldedBlade = new Path2D(`
      M 0 -9 C -1 -20 3 -28 4 -38 Q 5 -48 4 -55
      L 24 -55 L 24 -8 Z
    `);
    const midrib = new Path2D(`M 0 -10 C -1 -21 4 -31 4 -46`);
    const bladeRim = new Path2D(`M -13 -35 C -14 -41 -10 -46 -5 -48`);
    const petiole = new Path2D(`M 0 1.5 Q -2.4 -6.8 0 -14`);
    const snowCap = new Path2D(`
      M -12 -42 C -10 -48 -5 -52 0 -53
      C 5 -55 10 -51 12 -46
      C 9 -46 7 -42 4 -43
      C 1 -43 -1 -46 -4 -44 Q -9 -40 -12 -42 Z
    `);
    const bead = new Path2D(`
      M -0.7 -4.4 C 0.4 -4.6 3.1 -1.1 3.1 1.1
      C 3.1 4.8 -3.6 5.1 -3.5 1.3 C -3.5 -0.7 -1.7 -3.8 -0.7 -4.4 Z
    `);
    const corolla = new Path2D(`
      M -3 -4 C -8 -6 -8 -13 -4 -15 C 2 -18 8 -14 7 -9 Q 7 -6 5 -4
      C 9 -8 16 -8 17 -3 C 19 3 13 7 7 5 Q 5 5 4 4
      C 8 8 8 15 3 16 C -3 18 -8 14 -7 9 Q -7 6 -5 4
      C -9 8 -15 7 -17 3 C -19 -3 -14 -8 -9 -7 Q -5 -7 -3 -4 Z
    `);
    const petalFolds = new Path2D(`M -1 -1 Q 1 -4 1 -8 M -5 3 Q -3 1 -1 1 M 2 2 Q 4 4 4 7`);
    const petalGlint = new Path2D(`M -6 -10 Q -5 -14 -1 -14 M -14 -2 Q -13 -5 -10 -5`);

    const plants = [
      {
        x: 199, ground: 215, size: 0.78, offset: 2.6, curl: -1, lean: 0.07,
        bloom: { x: -7, height: 50, size: 0.72, angle: -0.24 },
        leaves: [
          { x: -3, angle: -0.65, width: 0.83, length: 0.89 },
          { x: 4, angle: 0.94, width: 0.98, length: 0.99, bead: true, fall: 0.14 }
        ]
      },
      {
        x: 57, ground: 217, size: 0.83, offset: 0.8, curl: -0.82, lean: -0.08,
        bloom: { x: 18, height: 47, size: 0.65, angle: 0.21 },
        leaves: [
          { x: 3, angle: 0.28, width: 0.84, length: 1.01 },
          { x: -4, angle: -0.96, width: 1, length: 0.96, bead: true, fall: 0.21 }
        ]
      },
      {
        x: 129, ground: 224, size: 1, offset: 0, curl: 1, lean: -0.015,
        bloom: { x: -13, height: 49, size: 0.72, angle: -0.16 },
        leaves: [
          { x: 3, angle: 0.31, width: 0.84, length: 1.02 },
          { x: -5, angle: -0.89, width: 0.94, length: 0.92 },
          { x: 4, angle: 0.87, width: 1.04, length: 0.94, bead: true, fall: 0.05 }
        ]
      }
    ];

    const stages = ["root", "sprout", "flower", "fruit", "wilt", "fall"];
    const forms = [
      { bulb: 0.22, leaf: 0.12, tail: 19, red: 0.16, flower: 0, dry: 0 },
      { bulb: 0.30, leaf: 0.32, tail: 16, red: 0.28, flower: 0, dry: 0 },
      { bulb: 0.55, leaf: 0.83, tail: 12, red: 0.59, flower: 0.18, dry: 0 },
      { bulb: 0.93, leaf: 1, tail: 8, red: 1, flower: 1, dry: 0 },
      { bulb: 1, leaf: 1, tail: 8, red: 1, flower: 0.94, dry: 0 },
      { bulb: 0.96, leaf: 0.89, tail: 8.8, red: 0.96, flower: 0.49, dry: 0.84 },
      { bulb: 0.91, leaf: 0.81, tail: 9.4, red: 0.87, flower: 0.28, dry: 1 }
    ];

    const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
    const unit = (value, fallback = 0) => Number.isFinite(value) ? clamp(value, 0, 1) : fallback;
    const lerp = (start, end, progress) => start + (end - start) * progress;
    const ease = (start, end, value) => {
      const progress = unit((value - start) / (end - start));
      return progress * progress * (3 - 2 * progress);
    };
    const pulse = (start, peak, release, end, value) =>
      ease(start, peak, value) * (1 - ease(release, end, value));

    function mix(from, to, amount) {
      const first = parseInt(from.slice(1), 16);
      const second = parseInt(to.slice(1), 16);
      const progress = unit(amount);
      const channel = shift => Math.round(lerp((first >> shift) & 255, (second >> shift) & 255, progress));
      return "#" + ((channel(16) << 16) | (channel(8) << 8) | channel(0)).toString(16).padStart(6, "0");
    }

    return function draw(c, env = {}, r = {}, a = {}) {
      const time = Number.isFinite(r.time) ? r.time : 0;
      const beat = (time % 6.8) * 2 * Math.PI / 6.8;
      const index = stages.indexOf(r.stage);
      const stage = index < 0 ? 3 : index;
      const phase = unit(r.phase, stage === 3 ? 0.72 : 0);
      const current = forms[stage];
      const next = forms[stage + 1];
      const progress = ease(0, 1, phase);
      const form = key => lerp(current[key], next[key], progress);
      const maturity = lerp(0.97, 1, unit(r.growth, 1));
      const dry = unit(form("dry") + 0.13 * unit(r.wear));
      const rain = Boolean(env.rain || env.sky === "rain");
      const snow = Boolean(env.snow || env.sky === "snow");
      const sun = Boolean(env.sun || env.sky === "sun") && !env.night && !rain && !snow;
      const night = Boolean(env.night);
      const wind = unit(env.wind);
      const cold = Number.isFinite(env.temperature) ? 1 - ease(-6, 9, env.temperature) : 0;
      const dx = Number.isFinite(env.kakaDx) ? env.kakaDx : 0;
      const dy = Number.isFinite(env.kakaDy) ? env.kakaDy : 0;
      const distance = Number.isFinite(env.kakaDistance) ? env.kakaDistance : Math.hypot(dx, dy);
      const alert = env.hover ? 1 : env.kakaPresent ? 1 - ease(28, 120, distance) : 0;
      const toward = alert * clamp(dx / 72, -1, 1) * (r.facing === -1 ? -1 : 1);

      const action = r.action || "idle";
      let actionPhase = phase;
      if (a && a.state) {
        const motion = a.state.radishMotion;
        if (!motion || motion.action !== action || time < motion.start) {
          a.state.radishMotion = { action, start: time };
        }
        actionPhase = unit((time - a.state.radishMotion.start) / (action === "drop" ? 1.08 : 1.24));
      }

      const opening = action === "bloom" ? pulse(0, 0.40, 0.55, 1, actionPhase) : 0;
      const canDrop = action === "drop" && stage >= 2;
      const tug = canDrop ? pulse(0, 0.16, 0.20, 0.35, actionPhase) : 0;
      const release = canDrop ? pulse(0.16, 0.36, 0.39, 0.62, actionPhase) : 0;
      const landing = canDrop ? pulse(0.49, 0.64, 0.67, 0.87, actionPhase) : 0;
      const recoil = canDrop ? pulse(0.36, 0.57, 0.61, 0.98, actionPhase) : 0;

      const lit = (hex, depth = 0.25) => night ? mix(hex, "#34263C", depth) : hex;

      function gradient(x0, y0, x1, y1, stops) {
        const fill = c.createLinearGradient(x0, y0, x1, y1);
        for (const [at, color] of stops) fill.addColorStop(at, color);
        return fill;
      }

      function paint(path, fill, stroke, width = 1) {
        if (fill) {
          c.fillStyle = fill;
          c.fill(path);
        }
        if (stroke) {
          c.strokeStyle = stroke;
          c.lineWidth = width;
          c.stroke(path);
        }
      }

      function oval(x, y, width, height, fill, stroke, lineWidth) {
        const path = new Path2D();
        path.ellipse(x, y, width, height, 0, 0, Math.PI * 2);
        paint(path, fill, stroke, lineWidth);
      }

      function drawTail(plant, fleshX, fleshY, reach, lifted) {
        const x = 4 * fleshX;
        const y = 42 * fleshY;
        const end = reach - 1.05;
        const length = end - y;
        const curl = plant.curl * (8 + 4 * fleshX) + 5 * lifted;
        const tip = x + curl;
        const width = 1.5 + 2.8 * fleshX;
        const tail = new Path2D(`
          M ${x - width} ${y}
          C ${x - width} ${y + length * 0.48}
            ${tip - curl * 0.56} ${end - 1.3} ${tip} ${end}
          C ${tip - curl * 0.22} ${end - length * 0.28}
            ${x + width * 0.78} ${end - length * 0.42} ${x + width} ${y}
          Z
        `);
        if (stage < 2) {
          const alpha = stage === 1 ? 1 - progress : 1;
          const fork = new Path2D(`
            M ${x + curl * 0.40} ${y + length * 0.53}
            Q ${x - 3} ${y + length * 0.62} ${x - 6} ${y + length * 0.86}
          `);
          c.save();
          c.globalAlpha *= alpha;
          paint(fork, null, lit("#8D665B"), 3.2);
          paint(fork, null, lit("#EBD2AC"), 1.65);
          c.restore();
        }
        paint(tail, gradient(x - 2, y, tip, end, [
          [0, lit("#FFF1D4")],
          [0.59, lit("#DCC09F")],
          [1, lit("#CBA78E")]
        ]), lit("#896154", 0.13), 1.9);
      }

      function drawBulb(plant, fleshX, fleshY, reach, lifted, roll) {
        const red = form("red");
        const skin = (young, ripe) => lit(mix(young, ripe, red));
        const outline = gradient(-18, -5, 16, 48, [
          [0, skin("#7D483B", "#6D273E")],
          [0.54, skin("#884938", "#81283F")],
          [0.74, lit("#875345", 0.16)],
          [1, lit("#896558", 0.15)]
        ]);

        c.save();
        c.transform(1, 0, plant.lean + 0.21 * roll, 1, 0, 0);
        drawTail(plant, fleshX, fleshY, reach, lifted);
        c.scale(fleshX, fleshY);

        paint(bulb, gradient(-37, -18, 39, 43, [
          [0, skin("#FCD8AB", "#FFADB0")],
          [0.28, skin("#EAAA83", "#F57585")],
          [0.56, skin("#C87B61", "#DE4462")],
          [0.82, skin("#A9584F", "#B93155")],
          [1, skin("#8D494B", "#922C4E")]
        ]));

        c.save();
        c.clip(bulb);
        const blush = c.createRadialGradient(-26, 3, 2, -25, 4, 48);
        blush.addColorStop(0, sun ? "#FFD4B480" : night ? "#FFD8C337" : "#FFC6AE59");
        blush.addColorStop(0.63, "#FFAE9825");
        blush.addColorStop(1, "#FFAE9800");
        c.fillStyle = blush;
        c.fillRect(-50, -12, 102, 60);
        paint(ivory, gradient(-31, 22, 34, 46, [
          [0, lit("#FFF3D9")],
          [0.45, lit("#FAE6CB")],
          [0.80, lit("#E4C9B7")],
          [1, lit("#C6A4A2")]
        ]));
        paint(colourEdge, null, gradient(-40, 21, 34, 29, [
          [0, "#FFD3AA65"],
          [0.55, "#FFD6B779"],
          [1, "#FFD6B710"]
        ]), 1.65);
        paint(crownShadow, gradient(0, -7, 1, 4, [
          [0, "#6C243A00"],
          [0.43, "#6C243A7A"],
          [1, "#6C243A00"]
        ]));
        paint(shoulderGlint, gradient(-29, -1, -22, 13, [
          [0, sun || rain ? "#FFF7E2DC" : "#FFF3DFC0"],
          [1, "#FFE7C518"]
        ]));
        paint(bellyRim, null, night ? "#FFE0BA72" : "#FFF0D8A2", 2.05);
        c.restore();

        paint(bulb, null, outline, 4.15);
        c.restore();
      }

      function drawLeaf(plant, leaf, position, amount, flutter, settle) {
        const side = Math.sign(leaf.angle);
        const lag = beat * 2 - position * 0.72 - plant.offset;
        const frostLoad = (snow ? 0.14 : rain ? 0.075 : 0) + cold * 0.045 + (night ? 0.08 : 0);
        const spring = Math.sin(lag) * (0.024 + 0.087 * wind);
        const attachedAngle = leaf.angle * (0.65 + 0.35 * amount)
          + side * (0.58 * dry + frostLoad + 0.13 * opening - 0.055 * alert)
          + spring + 0.08 * toward - side * 0.11 * flutter;
        const spill = settle * settle;
        const angle = lerp(attachedAngle, side * 1.55, settle)
          + side * 0.24 * Math.sin(Math.PI * settle);
        const width = leaf.width * amount * (1 - 0.18 * dry - 0.09 * settle);
        const length = leaf.length * amount * (1 - 0.28 * settle + 0.04 * opening);
        const amber = unit(dry * (position === 0 ? 0.64 : 0.85) + 0.16 * settle);
        const greens = (live, faded) => lit(mix(live, faded, amber));

        c.save();
        c.translate(leaf.x * Math.sqrt(amount) + side * (8 * settle + 4 * Math.sin(Math.PI * settle)),
          -1.4 + 29 * spill);
        c.rotate(angle);
        c.scale(width, length);

        paint(petiole, null, greens("#345A39", "#79603A"), 6.15);
        paint(petiole, null, greens("#95B55A", "#C2A05C"), 3.05);

        c.translate(0, -10);
        c.transform(1, 0, (0.014 + wind * 0.048) * Math.sin(lag - 0.92)
          + side * (0.08 * flutter + 0.028 * dry), 1, 0, 0);
        c.translate(0, 10);

        paint(blade, gradient(-15, -48, 13, -12, [
          [0, greens(sun ? "#BCE27A" : "#AED371", "#D4B67A")],
          [0.35, greens("#82BE62", "#B99B5F")],
          [0.72, greens(rain ? "#478653" : "#559950", "#8C8547")],
          [1, greens("#346745", "#695833")]
        ]));

        c.save();
        c.clip(blade);
        paint(foldedBlade, gradient(1, -46, 15, -16, [
          [0, "#304C3409"],
          [0.42, "#2C58352E"],
          [1, "#223D354F"]
        ]));
        paint(midrib, null, gradient(1, -48, 0, -10, [
          [0, greens("#C7E690", "#D9BE82")],
          [0.63, greens("#9EC46F", "#C7AC6E")],
          [1, greens("#709A54", "#8F7446")]
        ]), 1.9);
        paint(bladeRim, null, night ? "#D4EEAD77" : "#F0FFBC83", 1.75);

        if (leaf.bead && rain && !snow && amount > 0.55 && settle < 0.12) {
          const slip = ((time * 0.39 + plant.offset * 0.24) % 1 + 1) % 1;
          c.save();
          c.globalAlpha *= pulse(0, 0.13, 0.77, 1, slip);
          c.translate(-4 + 2 * slip, -41 + 23 * slip * slip);
          paint(bead, gradient(-2, -4, 2, 4, [
            [0, "#EDFFF0BC"],
            [0.53, "#B6E9D65F"],
            [1, "#5B918899"]
          ]), "#386653A3", 1.2);
          oval(-1.25, -1.55, 0.95, 1.25, "#F5FFF4E6");
          c.restore();
        }
        c.restore();

        paint(blade, null, greens("#315839", "#644D38"), 3.75);
        if (leaf.bead && snow && amount > 0.52 && settle < 0.34) {
          c.save();
          c.globalAlpha *= (1 - ease(0.10, 0.34, settle)) * ease(0.52, 0.70, amount);
          paint(snowCap, gradient(-9, -53, 8, -42, [
            [0, lit("#FCF7E9", 0.15)],
            [0.56, lit("#E9EDE1", 0.18)],
            [1, lit("#BACDC1", 0.2)]
          ]), lit("#748675"), 1.8);
          c.restore();
        }
        c.restore();
      }

      function flowerPose(plant, amount, flutter) {
        const open = form("flower");
        const nod = Math.sin(2 * beat - plant.offset - 0.95) * (1.05 + 1.7 * wind);
        const reach = (0.22 + 0.78 * ease(0, 0.69, open)) * amount;
        return {
          x: plant.bloom.x * reach + (nod + 3 * toward) * reach + 9 * dry * plant.curl,
          y: -plant.bloom.height * reach * (1 - 0.36 * dry - (snow ? 0.065 : 0))
            - 2.4 * opening + 2.8 * flutter,
          open: unit(open * (night ? 0.70 : rain ? 0.85 : 1) + 0.34 * opening),
          alpha: ease(0, 0.17, open),
          nod
        };
      }

      function drawFlowerStem(plant, flower) {
        if (flower.alpha <= 0) return;
        const stem = new Path2D(`
          M ${-plant.curl * 1.8} -0.5
          Q ${flower.x * 0.14 - 2} ${flower.y * 0.62} ${flower.x} ${flower.y + 1}
        `);
        c.save();
        c.globalAlpha *= flower.alpha;
        paint(stem, null, lit(mix("#3F683C", "#70553A", dry)), 4.25);
        paint(stem, null, lit(mix("#9ABA64", "#B79961", dry)), 2.1);
        c.restore();
      }

      function drawFlowerHead(plant, flower) {
        if (flower.alpha <= 0) return;
        const size = plant.bloom.size * (0.57 + 0.43 * ease(0.16, 0.83, flower.open));
        const cream = (fresh, faded) => lit(mix(fresh, faded, dry * 0.72), 0.15);
        c.save();
        c.globalAlpha *= flower.alpha;
        c.translate(flower.x, flower.y);
        c.rotate(plant.bloom.angle + 0.034 * flower.nod + 0.25 * dry * plant.curl);
        c.scale(size * (0.72 + 0.28 * flower.open), size * (0.69 + 0.16 * flower.open));

        paint(corolla, gradient(-13, -12, 12, 13, [
          [0, cream("#FFFDF0", "#F5DEBB")],
          [0.51, cream("#FFF6E4", "#E8CFAB")],
          [0.78, cream("#EDDDD7", "#D6B597")],
          [1, cream("#CCADB4", "#B68D7B")]
        ]), cream("#8A6C69", "#815D48"), 3.05);
        paint(petalFolds, null, cream("#D5BDB8", "#B5947D"), 1.8);
        paint(petalGlint, null, "#FFFBEBD3", 1.55);
        oval(0, 0.25, 4.5, 3.75, gradient(-3, -3, 4, 4, [
          [0, cream(night ? "#FFF0A8" : "#FDE28B", "#E9BE73")],
          [1, cream("#CF954B", "#B17C43")]
        ]), cream("#9C7246", "#95673F"), 1.5);
        oval(-1.15, -0.9, 1.2, 0.72, night ? "#FFF2BA" : "#FFF3BE");
        c.restore();
      }

      c.save();
      c.lineJoin = "round";
      c.lineCap = "round";

      for (const plant of plants) {
        const strength = plant.offset === 0 ? 1 : 0.20;
        const lifted = strength * release;
        const roll = strength * recoil * plant.curl;
        const compression = strength * landing;
        const flesh = form("bulb") * maturity;
        const fleshX = flesh * (1 + 0.068 * compression - 0.026 * strength * tug);
        const fleshY = flesh * (1 - 0.08 * compression + 0.029 * strength * tug);
        const reach = 45.8 * fleshY + form("tail");
        const amount = form("leaf") * maturity;
        const flutter = strength * (0.54 * recoil - 0.28 * tug);

        c.save();
        c.translate(plant.x + 5.6 * roll,
          plant.ground - plant.size * reach - 7.5 * lifted - 2.0 * strength * tug);
        c.scale(plant.size, plant.size);
        drawBulb(plant, fleshX, fleshY, reach, lifted, roll);

        const flower = flowerPose(plant, amount, flutter);
        drawFlowerStem(plant, flower);
        for (let i = 0; i < plant.leaves.length; i += 1) {
          const leaf = plant.leaves[i];
          const settle = stage === 5 && leaf.fall !== undefined ? ease(leaf.fall, leaf.fall + 0.66, phase) : 0;
          if (settle > 0) {
            const stub = new Path2D(`M ${leaf.x} 0 Q ${leaf.x - 1.5} -3 ${leaf.x + 0.4} -6`);
            c.save();
            c.globalAlpha *= ease(0, 0.13, settle);
            paint(stub, null, lit("#73513B"), 3.5);
            paint(stub, null, lit("#C5A370"), 1.55);
            c.restore();
          }
          drawLeaf(plant, leaf, i, amount, flutter, settle);
        }
        drawFlowerHead(plant, flower);
        c.restore();
      }
      c.restore();
    };
  })()
});
