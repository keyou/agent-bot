Kaka.define({
  type: "object",
  name: "林间木屋",
  use: "harvest",

  draw(c, env, r, a) {
    const state = a && a.state ? a.state : {};
    const cabin = state.forestCabin || (state.forestCabin = { paths: new Map() });
    const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
    const unit = (v, fallback = 0) => Number.isFinite(v) ? clamp(v) : fallback;
    const smooth = (lo, hi, v) => {
      const q = clamp((v - lo) / (hi - lo));
      return q * q * (3 - 2 * q);
    };
    const fract = v => v - Math.floor(v);

    const using = r.action === "use";
    const snow = !!env.snow || env.sky === "snow";
    const rain = !snow && (!!env.rain || env.sky === "rain");
    const night = !!env.night;
    const wind = unit(env.wind);
    const cold = Number.isFinite(env.temperature)
      ? 1 - smooth(-5, 14, env.temperature)
      : Number(snow);
    const stageWear = r.stage === "worn" ? 0.68 : r.stage === "used" ? 0.23 : 0;
    const wear = Math.max(unit(r.wear), stageWear * (0.94 + 0.06 * unit(r.phase)));
    const t = Number.isFinite(r.time)
      ? clamp(r.time, -1e8, 1e8)
      : (cabin.motion ? cabin.motion.time : 0) + (a ? unit(a.dt) : 0);
    const goal = Number(using);
    let motion = cabin.motion;
    if (!motion || t < motion.time || t - motion.time > 0.8) {
      motion = cabin.motion = {
        time: t,
        latch: goal,
        left: { value: goal, velocity: 0 },
        right: { value: goal, velocity: 0 },
        heat: goal,
        draft: goal
      };
    }

    const dt = clamp(t - motion.time, 0, 0.15);
    motion.time = t;
    const approach = (v, target, rate) => target + (v - target) * Math.exp(-rate * dt);

    function swing(leaf, target, damping, frequency) {
      const displacement = leaf.value - target;
      const momentum = (leaf.velocity + damping * displacement) / frequency;
      const angle = frequency * dt;
      const cosine = Math.cos(angle);
      const sine = Math.sin(angle);
      const decay = Math.exp(-damping * dt);
      const wave = displacement * cosine + momentum * sine;
      leaf.value = target + decay * wave;
      leaf.velocity = decay * (frequency * (momentum * cosine - displacement * sine) - damping * wave);
    }

    motion.latch = approach(motion.latch, goal, using ? 12 : 7);
    swing(motion.left, using ? smooth(0.16, 0.76, motion.latch) : 0, 6.6, 10.2);
    swing(motion.right, using ? smooth(0.39, 0.92, motion.latch) : 0, 7.6, 11.5);
    motion.heat = approach(motion.heat, using ? smooth(0.18, 0.76, motion.left.value) : 0, using ? 3.8 : 2.2);
    motion.draft = approach(motion.draft, smooth(0.28, 0.82, motion.heat), using ? 1.9 : 1.3);
    const heat = unit(motion.heat);
    const gust = wind * (0.66 * Math.sin(2.2 * t) + 0.34 * Math.sin(3.7 * t + 0.8));
    const lightLoss = night ? 0.37 : rain ? 0.14 : snow ? 0.065 : env.sky === "cloud" ? 0.09 : 0;

    function tint(day, dim = "#59434c", fade = 0) {
      const from = Number.parseInt(day.slice(1), 16);
      const to = Number.parseInt(dim.slice(1), 16);
      const amount = clamp(lightLoss + fade * (1 - lightLoss));
      const channel = shift => Math.round(((from >> shift) & 255) * (1 - amount) + ((to >> shift) & 255) * amount);
      return `rgb(${channel(16)}, ${channel(8)}, ${channel(0)})`;
    }

    function path(svg) {
      let result = cabin.paths.get(svg);
      if (!result) {
        result = new Path2D(svg);
        cabin.paths.set(svg, result);
      }
      return result;
    }

    function paint(svg, fill, stroke, width = 2.4) {
      const p = path(svg);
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

    function oval(x, y, rx, ry, fill, stroke, width = 1.6) {
      c.beginPath();
      c.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
      c.fillStyle = fill;
      c.fill();
      if (stroke) {
        c.strokeStyle = stroke;
        c.lineWidth = width;
        c.stroke();
      }
    }

    function linear(x0, y0, x1, y1, ...colors) {
      const g = c.createLinearGradient(x0, y0, x1, y1);
      colors.forEach((color, i) => g.addColorStop(i / (colors.length - 1), color));
      return g;
    }

    function radial(x, y, radius, ...colors) {
      const g = c.createRadialGradient(x, y, 0, x, y, radius);
      colors.forEach((color, i) => g.addColorStop(i / (colors.length - 1), color));
      return g;
    }

    const woodInk = tint("#683f2b", "#4d3436");
    const clayInk = tint("#71392f", "#54353c");
    const creamInk = tint("#896147", "#63474c");
    const ridgeWear = 0.13 * wear;
    const tiles = (hex, dim = "#81504b") => tint(hex, dim, ridgeWear);
    const snowFill = () => linear(147, 25, 169, 70,
      tint("#fffdf4", "#bcaeb6"), tint("#eee5df", "#9d8b9d"));

    const body = `
      M 36 132 L 86 75 Q 93 68 100 77 L 151 125
      L 215 108 Q 223 106 222 116 L 219 185
      Q 219 194 210 198 L 154 220 Q 149 222 142 221
      L 47 210 Q 36 209 36 199 Z`;
    const roof = `
      M 18 125 C 41 112 60 84 79 64 Q 85 57 91 56
      C 112 48 143 40 162 36 C 172 33 178 37 186 44
      C 206 62 215 90 235 103 Q 241 107 238 114
      Q 236 119 230 121 C 208 131 183 143 159 152
      Q 153 157 144 153 C 121 146 101 112 91 92
      Q 87 85 83 91 C 67 110 47 135 28 141
      Q 18 145 15 138 Q 12 132 18 125 Z`;
    const fascia = `
      M 18 125 C 41 112 60 84 79 64 Q 85 57 91 56
      C 98 57 103 66 108 73 C 125 94 137 124 158 136
      Q 168 144 159 152 Q 153 157 144 153
      C 121 146 101 112 91 92 Q 87 85 83 91
      C 67 110 47 135 28 141 Q 18 145 15 138 Q 12 132 18 125 Z`;

    c.save();
    c.transform(0.96, 0, 0, 1, 5, 0);
    c.lineCap = "round";
    c.lineJoin = "round";

    paint(body, linear(157, 131, 224, 204,
      tint("#dca465"), tint("#bc804b"), tint("#976448"), tint("#885847")));
    c.save();
    c.clip(path(body));
    paint(`M 29 61 H 153 C 149 111 147 163 150 200
      Q 152 215 146 225 L 28 219 Z`,
      linear(43, 112, 143, 219,
        tint("#f7d795"), tint("#edbd78"), tint("#dba064", "#9a745b", 0.09 * wear)));
    paint(`M 32 117 Q 59 96 87 70 L 157 135 L 226 107 L 226 134
      L 155 163 Q 121 153 87 104 Q 59 139 31 153 Z`,
      linear(0, 108, 0, 161, "rgba(105,47,36,0.42)", "rgba(105,47,36,0)"));
    paint(`M 36 151 C 73 155 111 159 150 163 Q 183 152 222 136
      M 36 173 C 75 177 110 181 150 185 Q 183 173 221 159
      M 36 195 C 75 199 113 203 150 207 Q 183 195 220 181`,
      null, "rgba(112,60,41,0.41)", 2.15);
    paint(`M 39 154 L 147 166 M 39 176 L 147 188 M 40 198 L 146 210
      M 153 188 Q 185 176 217 164`, null, "rgba(255,229,178,0.24)", 1.65);
    paint(`M 150 146 Q 147 175 150 205 Q 151 213 148 218`,
      null, "rgba(124,68,44,0.44)", 2.7);
    paint(`M 145 155 Q 143 181 145 203
      M 214 157 L 213 184 Q 212 191 206 194
      M 48 206 L 135 217`, null, tint("#e4ad77", "#a78184"), 1.9);
    c.restore();
    paint(body, null, woodInk, 4.4);

    c.save();
    c.transform(1, -0.375, 0, 1, 168, 155);
    paint(`M 0 51 V 20 C 0 7 8 0 21 0 C 34 0 42 7 42 20 V 51
      Q 42 56 37 56 H 5 Q 0 56 0 51 Z`,
      linear(1, 2, 41, 54, tint("#dbad72"), tint("#b37a4b"), tint("#996146")),
      woodInk, 3);
    paint(`M 5 50 V 21 C 5 10 11 5 21 5 C 31 5 37 11 37 21 V 50
      Q 37 52 35 52 H 7 Q 5 52 5 50 Z`,
      linear(5, 7, 37, 52, tint("#b87948"), tint("#a76843"), tint("#7b493a")),
      tint("#794831", "#53343b"), 2.2);
    paint(`M 21 8 V 50`, null, "rgba(100,51,35,0.50)", 1.7);
    paint(`M 9 45 V 22 Q 9 13 15 10 M 7 54 H 35`,
      null, "rgba(255,217,155,0.40)", 1.7);
    oval(30.5, 35, 4.4, 5, tint("#8c533a"), tint("#714431"), 1.4);
    oval(29.5, 33.5, 3, 3.4,
      linear(27, 30, 33, 38, tint("#ffdd98"), tint("#ca8d4a")));
    c.restore();

    c.save();
    c.transform(1, 0.10, 0, 1, 53, 121);
    const windowFrame = `
      M 0 57 V 30 C 0 11 15 0 37 0 C 59 0 74 11 74 30
      V 57 Q 74 64 67 64 H 7 Q 0 64 0 57 Z`;
    const windowWell = `
      M 8 55 V 31 C 8 15 19 7 37 7 C 55 7 66 15 66 31
      V 55 Q 66 58 62 58 H 12 Q 8 58 8 55 Z`;

    paint(windowFrame, linear(3, 3, 68, 61,
      tint("#fff4da", "#c8a99c"), tint("#f3ddba", "#ad8b85"), tint("#c79e78", "#927078")),
      creamInk, 3.2);
    paint(windowWell, linear(11, 10, 58, 59, "#392c2b", "#4d332b", "#63362a"),
      tint("#78503a", "#563b3d"), 2.4);
    c.save();
    c.clip(path(windowWell));
    const glow = 0.08 + 0.79 * heat + (night ? 0.12 : 0);
    paint(windowWell, radial(34, 48, 43,
      `rgba(255,160,65,${glow})`, `rgba(232,104,48,${0.38 * glow})`, "rgba(229,95,41,0)"));
    paint(`M 15 58 V 43 Q 15 26 34 25 Q 53 25 54 43 V 58 Z`,
      null, `rgba(244,166,105,${0.14 + heat * 0.36})`, 2.7);
    oval(34, 54, 17, 3.4, `rgba(255,147,56,${0.16 + heat * 0.62})`);

    if (heat > 0.012) {
      const flicker = Math.sin(t * 8.8) * 0.55 + Math.sin(t * 13.7 + 0.5) * 0.45;
      c.save();
      c.globalAlpha *= smooth(0.012, 0.24, heat);
      c.translate(34, 54);
      c.transform(1, 0, 0.085 * flicker, 1, 0, 0);
      c.scale(0.82 + 0.18 * heat, (0.30 + 0.70 * heat) * (1 + 0.10 * flicker));
      paint(`M -11 -5 C -16 -14 -8 -18 -7 -24
        Q -3 -23 -2 -18 C 4 -21 1 -29 5 -34
        C 7 -24 15 -21 14 -10 Q 13 1 1 1 Q -7 1 -11 -5 Z`,
        linear(0, -34, 0, 1, "#ffcd67", "#ffad48", "#e3642f"));
      paint(`M -5 -3 Q -10 -9 -4 -14 Q -1 -12 0 -9
        Q 6 -12 5 -20 Q 12 -14 8 -5 Q 6 0 1 0 Q -3 0 -5 -3 Z`,
        linear(0, -20, 0, 0, "#ffdd80", "#fff3bc"));
      c.restore();
    }
    paint(`M 25 56 Q 32 54 43 55`, null, `rgba(255,208,124,${0.21 + 0.63 * heat})`, 2.2);
    c.restore();

    paint(`M -3 59 Q -3 57 1 57 H 73 Q 77 57 77 61
      V 65 Q 77 69 73 69 H 1 Q -3 69 -3 65 Z`,
      linear(0, 57, 0, 68, tint("#fff0d1"), tint("#e8c29b"), tint("#bd8d68")),
      creamInk, 2.7);
    paint(`M 3 60 H 70`, null, "rgba(255,247,215,0.61)", 1.7);

    const paneFrame = `M 0 48 V 24 C 0 11 10 2 27 1 Q 29 1 29 4
      V 48 Q 29 51 26 51 H 3 Q 0 51 0 48 Z`;
    const glass = `M 4 45 V 24 C 4 14 12 7 23 6 Q 25 6 25 9
      V 45 Q 25 47 23 47 H 6 Q 4 47 4 45 Z`;

    function casement(right, movement) {
      const travel = clamp(movement, 0, 1.11);
      const weatherLimit = snow ? 0.91 : rain ? 0.95 : 1;
      const angle = (right ? 1.76 : 1.37) * travel * weatherLimit
        + gust * 0.032 * smooth(0.42, 0.94, travel);
      const depth = Math.sin(angle);
      const across = (right ? -1 : 1) * Math.cos(angle) - 0.62 * depth;
      const safeAcross = Math.abs(across) < 0.025 ? (across >= 0 ? 0.025 : -0.025) : across;
      const hinge = right ? 66 : 8;
      const down = 0.37 * depth;

      c.save();
      c.transform(safeAcross, down, 0, 1, hinge - 1.8 * depth, 7 + 0.85 * depth);
      paint(paneFrame, tint("#b68b66", "#8f6b70"), tint("#8c6048", "#654647"), 2);
      c.restore();

      c.save();
      c.transform(safeAcross, down, 0, 1, hinge, 7);
      paint(paneFrame, linear(2, 3, 26, 50,
        tint("#fff3d7", "#c3a89d"), tint("#ecd6b5", "#9d7e80")),
        tint("#8e654a", "#6b4d51"), 2.1);
      paint(glass, linear(5, 8, 24, 47,
        tint("#a0b0a2", "#62616b"),
        tint("#6e8179", "#494752"),
        heat > 0.35 ? "#8b6144" : tint("#56665f", "#413f4b")));
      c.save();
      c.clip(path(glass));
      paint(`M 0 24 L 30 9 L 30 17 L 0 32 Z`, "rgba(248,247,211,0.18)");
      paint(`M 6 21 Q 9 14 17 12`, null, "rgba(255,249,220,0.39)", 1.7);
      c.restore();
      paint(`M 3 32 H 26`, null, tint("#ebd5b6", "#a58a86"), 3);
      if (!right) {
        c.save();
        c.translate(26.5, 34.5);
        c.rotate(-0.9 * motion.latch);
        paint(`M -1 -2 Q 2 -4 4 -1 Q 5 2 1 4 Q -2 3 -2 1 Z`,
          linear(-2, -3, 4, 4, tint("#f6cc83"), tint("#b67844")), woodInk, 1.35);
        paint(`M -1 -1 Q 1 -2 3 -1`, null, "rgba(255,229,167,0.7)", 0.9);
        c.restore();
      }
      c.restore();
    }

    casement(true, motion.right.value);
    casement(false, motion.left.value);
    paint(`M 7 22 V 27 M 7 49 V 53 M 67 22 V 27 M 67 49 V 53`,
      null, tint("#a77a55", "#7b5b60"), 2.4);

    paint(`M 13 68 H 64 L 61 76 Q 60 80 55 81 H 22 Q 17 81 16 77 Z`,
      linear(17, 68, 60, 81, tiles("#d58061"), tiles("#a54c3c")), clayInk, 2.35);

    function flower(x, length, lean, size, offset) {
      const bend = lean + gust * 0.19 + (0.045 + 0.045 * heat) * Math.sin(t * 2.5 + offset);
      c.save();
      c.translate(x, 69);
      c.rotate(bend);
      c.scale(size, size);
      c.save();
      c.scale(1, length / 17);
      paint(`M 0 1 C -2 -6 1 -11 0 -16`, null, tint("#51643a", "#414838"), 2.2);
      paint(`M 0 -5 Q -7 -4 -10 -10 Q -4 -11 0 -5 Z`,
        tint("#7f9454", "#536444"), tint("#52623a", "#42473a"), 1.15);
      paint(`M 0 -8 Q 3 -15 9 -13 Q 7 -8 0 -8 Z`,
        tint("#9da65f", "#5e6c4c"), tint("#5b6d40", "#46503d"), 1.15);
      c.restore();
      c.translate(0, -length);
      paint(`M -3 -3 C -6 -5 -2 -8 0 -5 C 3 -8 6 -5 4 -2
        C 8 -1 6 3 3 3 C 1 7 -3 5 -3 3 C -7 4 -8 0 -3 -3 Z`,
        linear(-4, -5, 3, 5, tint("#fff6ce", "#d4bead"), tint("#e9c279", "#aa886e")),
        tint("#ad814d", "#80645a"), 1.15);
      oval(0.4, 0, 2, 1.7, tint("#d89a40", "#ac794d"));
      c.restore();
    }

    flower(42, 13.5, -0.28, 0.84, 0.9);
    flower(55, 18.5, 0.15, 1, 2.6);
    paint(`M 10 66 Q 10 64 14 64 H 62 Q 66 64 66 67 L 65 70
      Q 64 72 61 72 H 15 Q 11 72 10 69 Z`,
      linear(0, 64, 0, 72, tiles("#e59b76"), tiles("#bb644d")), clayInk, 2.1);
    paint(`M 15 66 H 60`, null, "rgba(255,218,172,0.45)", 1.35);

    if (snow) {
      paint(`M 0 60 Q 6 55 12 60 Q 16 57 20 60 Q 23 62 19 64
        H 3 Q -1 64 0 60 Z`, tint("#fbf5e9", "#beb1bd"), tint("#c6aea6", "#988594"), 1.45);
    }
    c.restore();

    paint(roof, linear(100, 40, 182, 146,
      tiles("#f4a285"), tiles("#dc795b"), tiles("#c15d45"), tiles("#a2483d")));
    c.save();
    c.clip(path(roof));
    paint(roof, radial(122, 48, 97, "rgba(255,212,166,0.30)", "rgba(255,196,158,0)"));
    paint(`M 101 75 C 130 65 165 57 193 51 L 202 63
      C 172 67 137 78 111 87 Z`,
      linear(0, 56, 3, 87, "rgba(130,57,47,0)", "rgba(139,58,47,0.26)"));
    paint(`M 110 85 C 139 75 170 66 199 60`, null, "rgba(125,55,46,0.51)", 2.4);
    paint(`M 113 88 C 139 79 173 69 200 63`, null, "rgba(255,185,146,0.49)", 1.8);

    paint(`M 121 101 C 154 94 187 81 211 78 L 222 91
      C 196 97 161 111 130 115 Z`,
      linear(0, 85, 0, 114, "rgba(128,51,44,0)", "rgba(128,51,44,0.32)"));
    paint(`M 129 110 C 160 103 194 89 217 86`, null, "rgba(120,49,44,0.53)", 2.55);
    paint(`M 132 113 C 160 107 197 92 219 89`, null, "rgba(255,176,135,0.40)", 1.8);
    paint(`M 120 50 Q 130 55 137 76 M 132 82 Q 145 91 150 104
      M 197 94 Q 203 108 214 114`, null, "rgba(115,49,43,0.43)", 2.25);
    paint(`M 147 128 Q 158 141 174 134 C 197 125 223 114 239 105
      L 244 123 L 164 159 Z`,
      linear(156, 132, 163, 148, tiles("#d58264"), tiles("#a45043"), tiles("#8a403b")));
    paint(`M 163 137 C 185 132 218 115 233 110`, null, "rgba(255,185,146,0.56)", 2.1);

    paint(fascia, linear(35, 80, 127, 150,
      tiles("#f4aa87"), tiles("#dc795d"), tiles("#b35544"), tiles("#93433b")));
    paint(`M 17 137 Q 23 140 29 136 C 48 128 68 104 83 86
      Q 87 81 92 88 C 106 112 124 141 146 149 Q 154 153 161 148`,
      null, "rgba(117,51,45,0.35)", 3.1);
    paint(`M 23 127 C 46 114 64 86 82 68 Q 89 60 95 65
      C 110 78 123 106 138 122`,
      null, tint("#f4b090", "#b98181"), 2.45);
    paint(`M 144 129 Q 151 136 158 139`, null, tint("#df987f", "#a17982"), 2);

    if (wear > 0.18) {
      c.save();
      c.globalAlpha *= wear * 0.54;
      paint(`M 27 135 Q 32 132 37 129 M 144 145 Q 150 149 155 148
        M 175 134 L 185 130`, null, tint("#f0ba98", "#bc9289"), 2);
      c.restore();
    }

    if (rain) {
      c.save();
      c.strokeStyle = "rgba(255,225,206,0.48)";
      c.lineWidth = 2;
      for (let i = 0; i < 3; i++) {
        const u = fract(t * (0.57 + 0.08 * i) + 0.32 * i);
        const x = 108 + 17 * i + 26 * u;
        const y = 68 - 4 * i + 43 * u;
        c.globalAlpha = smooth(0, 0.19, u) * (1 - smooth(0.83, 1, u));
        c.beginPath();
        c.moveTo(x, y);
        c.quadraticCurveTo(x + 1, y + 3, x + 4, y + 7);
        c.stroke();
      }
      c.restore();
    }
    c.restore();
    paint(roof, null, clayInk, 4.6);

    if (snow) {
      const snowEdge = tint("#b49591", "#8f788a");
      paint(`M 78 64 C 84 56 89 53 99 49 C 119 43 140 38 152 35
        Q 161 33 165 37 C 153 42 146 43 142 49 Q 139 54 133 52
        Q 127 50 120 55 Q 112 60 105 59 Q 100 59 97 64
        Q 94 68 89 65 Q 84 63 80 67 Q 76 68 78 64 Z`,
        snowFill(), snowEdge, 2);
      paint(`M 193 125 Q 201 118 209 117 Q 218 110 225 111
        Q 230 108 234 110 Q 238 112 232 116 L 205 128
        Q 196 132 193 128 Z`,
        linear(197, 115, 206, 131, tint("#fffaf0", "#cdbfc5"), tint("#e2d3d0", "#a291a1")),
        snowEdge, 1.9);
    }

    paint(`M 151 87 Q 158 82 170 81 L 193 74 Q 203 72 207 78
      Q 211 83 203 87 L 173 99 Q 164 101 154 95 Q 149 92 151 87 Z`,
      linear(151, 83, 201, 97, tiles("#aa5140"), tiles("#8a4036")),
      tint("#864132", "#694348"), 2.3);

    const stack = `M 155 38 L 178 41 L 203 32 L 200 77
      Q 200 83 194 86 L 182 91 Q 178 93 173 91 L 162 88 Q 156 86 156 80 Z`;
    paint(stack, linear(154, 42, 198, 89,
      tiles("#de8b6c"), tiles("#b96b53"), tiles("#955345")));
    paint(`M 178 42 L 203 33 L 200 77 Q 200 83 194 86
      L 182 91 Q 179 92 178 91 Q 180 68 178 42 Z`,
      linear(178, 42, 202, 88, tiles("#b56853"), tiles("#9b5447"), tiles("#86463f")));
    paint(`M 157 64 L 178 69 L 201 60`, null, tint("#96513e", "#74454b"), 2.25);
    paint(`M 161 68 L 175 71 M 161 54 L 162 78 Q 162 82 166 83
      M 183 87 L 195 82`, null, tint("#d69072", "#a57478"), 1.8);
    paint(stack, null, clayInk, 3.8);

    const cap = `M 153 27 L 178 19 Q 184 17 190 18 L 205 21
      Q 211 22 211 27 V 34 Q 211 38 206 40 L 183 48
      Q 179 50 174 49 L 153 45 Q 149 44 149 39 V 33 Q 149 29 153 27 Z`;
    paint(cap, linear(152, 27, 205, 48,
      tiles("#df9272"), tiles("#bd7157"), tiles("#9b5145")));
    paint(`M 153 27 L 178 19 Q 184 17 190 18 L 205 21
      Q 211 22 211 27 Q 211 30 205 32 L 182 40 Q 178 42 173 41
      L 153 37 Q 149 36 149 33 Q 149 29 153 27 Z`,
      linear(158, 21, 191, 41, tiles("#f2b094"), tiles("#d88768"), tiles("#bd6a53")));
    paint(`M 152 36 L 173 40 Q 178 42 183 40 L 206 32`,
      null, tint("#efab88", "#ad7d7d"), 2);
    paint(cap, null, clayInk, 4.35);

    const flue = `M 161 29 L 179 23 Q 183 22 188 23 L 199 25
      Q 204 26 199 29 L 182 35 Q 178 36 174 35 L 161 33 Q 157 32 161 29 Z`;
    paint(flue, linear(0, 23, 0, 36, "#4b2b28", "#633b2d"), clayInk, 2);
    if (heat > 0.025 || night) {
      const flueGlow = 0.08 * Number(night) + heat * 0.49;
      paint(flue, radial(179, 37, 16,
        `rgba(255,147,75,${flueGlow})`, "rgba(255,145,74,0)"));
    }
    if (snow) {
      paint(`M 151 28 Q 154 23 161 23 L 173 19 Q 177 18 180 20
        Q 182 22 177 24 L 166 27 Q 160 28 157 32 Q 151 35 151 28 Z`,
        snowFill(), tint("#bd9d97", "#917b8e"), 1.8);
    }
    if (rain) {
      oval(159, 36, 2.7, 1.05, "rgba(255,221,203,0.55)");
      paint(`M 204 32 L 208 30`, null, "rgba(255,230,216,0.66)", 1.5);
    }

    const draft = unit(motion.draft);
    if (draft > 0.013) {
      for (let i = 2; i >= 0; i--) {
        const u = fract(t * (0.52 + 0.08 * wind) + i / 3);
        const x = 179 + u * (6 + 22 * wind) + 4.2 * u * Math.sin(5.2 * u + t * 1.55);
        const y = 30.4 - 16.6 * u;
        const opacity = draft * (0.56 + 0.22 * cold)
          * smooth(0.015, 0.23, u) * (1 - smooth(0.53, 1, u));
        c.save();
        c.translate(x, y);
        c.rotate(-0.18 - wind * 0.13);
        c.scale(0.52 + (0.77 + 0.23 * wind) * u, 0.62 + 0.48 * u);
        c.globalAlpha *= opacity;
        paint(`M -8 2 C -5 2 -5 -2 -1 -2 Q 2 -5 7 -3
          C 11 -2 10 1 7 2 Q 3 4 0 3 Q -6 5 -8 2 Z`,
          linear(0, -4, 0, 5,
            "rgba(222,206,196,0.24)", night ? "rgba(204,178,176,0.87)" : "rgba(172,146,141,0.91)",
            "rgba(173,139,136,0.14)"));
        c.restore();
      }
    }

    c.restore();
  }
});
