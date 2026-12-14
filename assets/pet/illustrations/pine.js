Kaka.define({
  type: "plant",
  name: "松树",
  use: "plant",

  draw: (() => {
    const path = d => new Path2D(d);
    const tau = 2 * Math.PI;
    const clamp = x => Math.max(0, Math.min(1, x));
    const finite = (x, fallback) => Number.isFinite(x) ? x : fallback;
    const lerp = (a, b, u) => a + (b - a) * u;
    const smooth = (lo, hi, x) => {
      const u = clamp((x - lo) / (hi - lo));
      return u * u * (3 - 2 * u);
    };

    function mix(from, to, amount) {
      const a = parseInt(from.slice(1), 16);
      const b = parseInt(to.slice(1), 16);
      const red = Math.round(lerp(a >> 16, b >> 16, amount));
      const green = Math.round(lerp((a >> 8) & 255, (b >> 8) & 255, amount));
      const blue = Math.round(lerp(a & 255, b & 255, amount));
      return "#" + (0x1000000 + (red << 16) + (green << 8) + blue).toString(16).slice(1);
    }

    const boughs = [
      {
        pivot: [130, 132],
        light: [86, 137, 76],
        colors: ["#a2b973", "#679658", "#44744e", "#2d5543"],
        ink: "#244434",
        contact: 138,
        body: path(`M128 89
          C139 89 145 108 158 121
          C172 136 187 149 204 156
          C213 160 216 166 210 171
          C205 176 196 177 187 175
          C181 174 180 182 172 185
          C159 191 150 185 141 189
          C132 194 116 194 107 189
          C98 184 91 189 80 185
          C71 182 69 175 62 176
          C53 177 46 173 42 168
          C37 161 47 155 57 149
          C76 138 94 120 110 103
          C118 94 123 89 128 89 Z`),
        facet: path(`M132 104 C144 123 152 145 176 159
          C189 167 204 170 214 161 L224 195 L150 207 L81 195
          C101 186 126 187 138 178 C153 167 136 152 131 144
          C123 130 129 116 132 104 Z`),
        sheen: path(`M49 163 C67 152 87 140 104 122
          C96 139 72 155 58 164 C54 166 50 166 49 163 Z`),
        rim: path(`M207 169 C202 173 195 174 187 172
          C180 170 177 181 169 183 C163 185 158 185 154 185`),
        snow: path(`M47 161 C56 153 72 147 87 133
          C102 119 114 108 128 111 C145 113 157 132 175 143
          C187 151 200 154 207 160 C211 165 204 169 197 168
          C187 168 179 164 172 168 C163 173 157 170 149 168
          C140 166 134 173 124 172 C116 172 112 165 104 167
          C94 169 91 163 82 163 C73 162 71 167 63 166
          C57 164 47 170 46 165 C45 164 45 162 47 161 Z`),
        snowLight: path(`M54 159 C67 153 77 147 87 139
          M137 149 C146 149 153 153 159 154`),
        drops: [[61, 162, 0.16], [194, 163, 0.69]]
      },
      {
        pivot: [129, 91],
        light: [94, 96, 65],
        colors: ["#b0c77c", "#76a268", "#4b8057", "#315b47"],
        ink: "#264735",
        contact: 96,
        body: path(`M128 53 C139 53 141 72 151 85
          C161 99 172 109 184 114 C192 118 193 126 186 130
          C181 134 173 134 166 132 C161 131 158 139 150 142
          C141 145 135 142 128 145 C120 149 109 146 102 141
          C94 136 90 140 82 138 C74 135 72 130 67 128
          C60 124 63 117 71 112 C94 99 106 78 116 62
          C120 56 124 53 128 53 Z`),
        facet: path(`M131 62 C139 81 147 104 167 116
          C178 123 184 123 193 121 L200 151 L124 158 L90 146
          C103 140 127 143 136 132 C143 123 134 113 130 104
          C124 90 127 75 131 62 Z`),
        sheen: path(`M70 119 C88 106 103 93 113 76
          C109 94 91 111 77 120 C74 122 71 122 70 119 Z`),
        rim: path(`M185 127 C178 131 172 131 166 129
          C159 128 157 137 148 139 C143 141 139 140 136 141`),
        snow: path(`M67 118 C81 110 93 101 102 89
          C111 78 120 69 130 72 C143 76 154 95 169 106
          C177 112 186 115 189 120 C191 124 186 128 178 127
          C172 127 166 124 161 128 C154 132 147 130 140 128
          C132 126 126 135 117 133 C111 132 107 127 100 128
          C93 130 92 126 86 125 C79 124 71 128 67 125
          C64 123 64 120 67 118 Z`),
        snowLight: path(`M72 117 C84 111 94 102 102 93
          M143 112 C148 113 153 117 159 119`),
        drops: [[80, 121, 0.42]]
      },
      {
        pivot: [127, 47],
        light: [114, 48, 58],
        colors: ["#bfd189", "#86ae6e", "#568960", "#38644e"],
        ink: "#294b38",
        contact: null,
        body: path(`M125 19 C132 16 136 23 139 33
          C146 53 159 67 170 76 C177 81 177 88 172 92
          C168 95 162 94 156 93 C151 91 149 99 141 102
          C133 105 124 103 117 100 C107 96 101 101 93 97
          C88 95 86 90 81 88 C75 85 77 79 84 74
          C102 61 110 43 117 28 C120 22 122 20 125 19 Z`),
        facet: path(`M129 22 C134 46 140 64 157 78
          C165 84 172 86 179 83 L179 111 L114 112
          C125 105 137 102 138 93 C140 81 127 75 126 61
          C123 49 127 32 129 22 Z`),
        sheen: path(`M84 79 C99 67 112 49 120 29
          C117 50 104 70 91 79 C88 81 86 81 84 79 Z`),
        rim: path(`M171 89 C166 92 161 91 156 90
          C149 89 146 98 137 100 C133 101 129 101 126 100`),
        snow: path(`M83 76 C96 65 108 48 115 31
          C119 21 123 16 129 17 C136 17 138 28 141 37
          C148 53 158 65 168 75 C172 79 172 83 168 85
          C163 88 156 83 151 86 C145 90 138 91 132 86
          C126 82 123 83 117 86 C111 89 107 86 102 84
          C96 81 90 86 85 84 C80 83 80 79 83 76 Z`),
        snowLight: path(`M89 74 C104 61 115 42 121 27`),
        drops: [[154, 78, 0.83]]
      }
    ];

    const standingTrunk = path(`M115 145 C121 140 142 144 148 153
      C145 170 145 194 150 204 C152 211 157 214 155 218
      C152 222 143 220 138 219 C131 223 124 223 116 220
      C111 219 103 222 100 219 C96 216 104 211 108 205
      C113 195 112 172 115 145 Z`);
    const felledTrunk = path(`M115 145 C121 140 142 144 148 153
      C145 169 145 187 148 196 C150 201 139 204 129 204
      C119 204 109 201 111 196 C114 185 112 168 115 145 Z`);
    const trunkRim = path(`M144 178 C143 191 145 202 148 209`);
    const trunkGrain = path(`M121 190 C120 200 119 207 114 212`);
    const trunkCut = path(`M112 198 C118 194 138 194 147 197
      C146 201 139 204 129 204 C121 204 115 202 112 198 Z`);

    const stumpBody = path(`M109 194 C109 188 118 184 129 184
      C140 184 149 188 149 195 C148 201 151 209 156 213
      C160 217 155 221 146 220 C140 219 137 222 131 222
      C124 222 119 219 114 220 C108 221 100 221 98 217
      C96 214 105 210 107 205 C109 202 109 198 109 194 Z`);
    const stumpTop = path(`M110 194 C110 189 118 185 129 185
      C139 185 148 189 148 194 C148 199 139 202 128 202
      C118 202 110 199 110 194 Z`);
    const stumpRing = path(`M116 194 C117 190 129 189 138 192
      C144 194 138 198 129 198 C123 198 120 196 123 194
      C125 193 129 193 132 194`);
    const stumpSnow = path(`M111 191 C113 185 125 182 136 184
      C140 185 143 186 143 188 C142 191 138 188 133 190
      C129 192 124 189 119 192 C115 194 109 194 111 191 Z`);

    const stem = path(`M-6 -3 C-6 2 -2 4 0 9`);
    const coneBody = path(`M0 5 C6 4 10 9 12 15
      C16 20 17 26 14 32 C12 37 6 42 1 44
      C-5 43 -11 39 -14 33 C-18 27 -16 20 -12 15
      C-10 9 -5 5 0 5 Z`);
    const coneCrown = path(`M-11 15 C-9 10 -4 7 0 8
      C5 7 9 10 11 15 C8 18 5 21 1 22 C-4 21 -9 19 -11 15 Z`);
    const coneLeft = path(`M-15 22 C-11 17 -7 17 -3 20
      C-2 24 -4 29 -8 32 C-12 31 -15 28 -15 22 Z`);
    const coneRight = path(`M5 20 C8 17 13 18 15 22
      C16 26 13 31 9 32 C5 30 3 25 5 20 Z`);
    const coneHeel = path(`M-8 34 C-3 30 6 30 11 34
      C9 38 5 41 1 43 C-3 41 -7 38 -8 34 Z`);
    const coneScale = path(`M-8 23 C-4 19 4 19 9 23
      C9 28 5 33 1 35 C-4 33 -8 29 -8 23 Z`);
    const coneGlint = path(`M-5 24 C-3 22 0 22 3 22`);
    const coneRim = path(`M13 25 C14 30 10 36 6 39`);

    const catkin = path(`M0 1 C-4 0 -6 -4 -5 -9
      C-5 -14 -3 -18 0 -19 C4 -19 6 -13 6 -8
      C6 -3 4 0 0 1 Z`);
    const catkinFold = path(`M-3 -9 C-1 -7 2 -7 4 -9`);

    const shootStem = path(`M-3 0 C-4 -12 0 -22 -1 -35
      C-2 -44 -1 -53 2 -59 C6 -61 8 -57 6 -52
      C3 -43 6 -35 5 -27 C5 -18 1 -9 2 0
      C1 2 -2 2 -3 0 Z`);
    const shootLeft = path(`M2 -26 C-7 -43 -20 -53 -32 -52
      C-36 -52 -35 -47 -30 -43 C-27 -40 -23 -39 -19 -37
      C-25 -38 -26 -34 -21 -31 C-13 -25 -6 -24 1 -22 Z`);
    const shootRight = path(`M1 -19 C9 -35 23 -44 36 -42
      C41 -42 39 -38 35 -34 C31 -31 25 -30 21 -29
      C27 -29 27 -25 22 -22 C15 -18 7 -17 1 -16 Z`);
    const shootTip = path(`M1 -38 C-9 -47 -9 -64 0 -78
      C3 -83 6 -81 8 -76 C12 -68 10 -63 8 -59
      C13 -62 15 -57 12 -51 C10 -45 5 -41 1 -38 Z`);
    const shootSnow = path(`M-33 -49 C-31 -54 -23 -52 -15 -48
      C-11 -46 -10 -42 -13 -42 C-17 -41 -19 -45 -23 -44
      C-27 -44 -28 -47 -33 -47 Z`);
    const dew = path(`M0 -4 C1.3 -2.2 3 0 3 1.7
      C3 3.6 1.6 4.4 0 4.4 C-1.9 4.4 -3 3.2 -3 1.7
      C-3 0 -1.3 -2.2 0 -4 Z`);

    const pathStumpFlare = path(`M116 202 C115 209 111 214 106 216`);
    const pathStumpRim = path(`M145 200 C146 208 149 213 153 216`);
    const catkinStalk = path(`M1 3 C1 -2 1 -5 0 -8`);
    const shootLeftRim = path(`M-30 -48 C-22 -48 -12 -43 -6 -37`);
    const shootRightRim = path(`M32 -38 C24 -36 16 -32 11 -27`);
    const shootTipRim = path(`M2 -74 C-2 -65 -3 -57 -1 -51`);

    return function draw(c, env, r, a) {
      env = env || {};
      r = r || {};

      const stage = r.stage || "fruit";
      const action = r.action || "idle";
      const time = finite(r.time, 0);
      const phase = clamp(finite(r.phase, 0));
      const growth = clamp(finite(r.growth, 1));
      const wear = clamp(finite(r.wear, 0));
      const wind = clamp(finite(env.wind, 0));
      const night = Boolean(env.night);
      const snowy = Boolean(env.snow || env.sky === "snow");
      const rainy = !snowy && Boolean(env.rain || env.sky === "rain");
      const sunny = !night && !snowy && !rainy && Boolean(env.sun || env.sky === "sun");
      const cold = 1 - smooth(-8, 5, finite(env.temperature, 12));
      const cycle = (time % 12) * tau / 12;
      const fatigue = clamp(wear * 0.24 + (stage === "fall" ? 0.76 :
        stage === "wilt" ? lerp(0.34, 0.76, smooth(0, 1, phase)) : 0));
      const attentive = env.hover ? 0.85 : env.kakaPresent
        ? 1 - smooth(30, 115, finite(env.kakaDistance, 115)) : 0;
      const facing = r.facing === -1 ? -1 : 1;
      const lean = Math.max(-1, Math.min(1, finite(env.kakaDx, 0) * facing / 80));
      const isFalling = stage === "fall";

      let dropAge = action === "drop" ? ((time % 2.4) + 2.4) % 2.4 : Infinity;
      let bloomAge = action === "bloom" ? ((time % 2.4) + 2.4) % 2.4 : Infinity;

      if (a && a.state) {
        let motion = a.state.pineMotion;
        if (!motion || motion.stage !== stage || time < motion.time) {
          motion = { stage, action: "", time, dropAt: -Infinity, bloomAt: -Infinity };
          a.state.pineMotion = motion;
        }
        if (motion.action !== action) {
          if (action === "drop") motion.dropAt = time;
          if (action === "bloom") motion.bloomAt = time;
          motion.action = action;
        }
        motion.time = time;
        dropAge = time - motion.dropAt;
        bloomAge = time - motion.bloomAt;
      }

      const bloomLift = smooth(0, 0.27, bloomAge) * (1 - smooth(0.36, 1.12, bloomAge));
      const release = 0.18;
      const load = smooth(0, release, dropAge) * (1 - smooth(release, 0.43, dropAge));
      const rebound = dropAge >= release && dropAge < 0.75
        ? Math.sin((dropAge - release) * 18) * (1 - smooth(release, 0.75, dropAge)) : 0;

      function tone(color) {
        if (night) return mix(color, "#403849", 0.33);
        if (rainy) return mix(color, "#4e4d51", 0.15);
        if (snowy) return mix(color, "#dce0d7", 0.07);
        return sunny ? mix(color, "#ffedc4", 0.04) : color;
      }

      function green(color) {
        return tone(mix(color, "#91814d", fatigue * 0.24));
      }

      function linear(x1, y1, x2, y2, ...colors) {
        const g = c.createLinearGradient(x1, y1, x2, y2);
        for (let i = 0; i < colors.length; i++) {
          g.addColorStop(i / (colors.length - 1), colors[i]);
        }
        return g;
      }

      function fill(p, color) {
        c.fillStyle = color;
        c.fill(p);
      }

      function stroke(p, color, width) {
        c.strokeStyle = color;
        c.lineWidth = width;
        c.stroke(p);
      }

      function paint(p, color, ink, width) {
        fill(p, color);
        stroke(p, ink, width);
      }

      function at(x, y, angle, sx, sy, fn) {
        c.save();
        c.translate(x, y);
        c.rotate(angle);
        c.scale(sx, sy);
        try {
          fn();
        } finally {
          c.restore();
        }
      }

      function drawDew(x, y, size, opacity) {
        at(x, y, 0.21, size, size, () => {
          c.globalAlpha *= opacity;
          paint(dew, linear(-2, -4, 3, 4,
            tone("#e0fbeb"), tone("#84bfba"), tone("#477b76")), "#365f58", 0.85);
          c.beginPath();
          c.ellipse(-0.8, -0.4, 0.8, 1.3, 0.35, 0, tau);
          c.fillStyle = "rgba(248,255,244,0.7)";
          c.fill();
        });
      }

      function snowCap(shape, shine, top, bottom) {
        paint(shape, linear(84, top, 155, bottom,
          tone("#fff9e9"), tone("#e6eee4"), tone("#becfc9"), tone("#a8bab9")),
          tone("#627d74"), 2.35);
        if (shine) stroke(shine, night ? "#c8d3ca" : "#fffdf3", 1.8);
      }

      function drawBough(bough) {
        const [lx, ly, radius] = bough.light;
        const [pale, light, mid, dark] = bough.colors.map(green);
        fill(bough.body, linear(lx - 12, ly - 33, lx + 74, ly + 41, pale, light, mid, dark));

        c.save();
        c.clip(bough.body);

        const wash = c.createRadialGradient(lx, ly, 0, lx, ly, radius);
        wash.addColorStop(0, night ? "rgba(247,229,171,0.09)" : "rgba(255,247,195,0.24)");
        wash.addColorStop(0.6, "rgba(251,238,168,0.07)");
        wash.addColorStop(1, "rgba(251,238,168,0)");
        fill(bough.body, wash);

        fill(bough.facet, linear(lx + 29, ly - 16, lx + 90, ly + 38,
          "rgba(43,62,40,0.015)", "rgba(42,49,43,0.13)", "rgba(44,38,49,0.31)"));
        if (bough.contact !== null) {
          fill(bough.body, linear(0, bough.contact, 0, bough.contact + 20,
            "rgba(32,50,34,0.36)", "rgba(36,49,38,0.15)", "rgba(36,49,38,0)"));
        }

        fill(bough.sheen, linear(lx - 29, ly + 11, lx + 15, ly - 35,
          rainy ? "rgba(223,247,218,0.52)" : "rgba(235,243,186,0.4)",
          "rgba(238,245,195,0.17)", "rgba(238,245,195,0.035)"));
        stroke(bough.rim, tone("#77a184"), 1.85);

        if (rainy) {
          for (const [x, y, offset] of bough.drops) {
            const u = (((time / 2.4 + offset) % 1) + 1) % 1;
            const wet = smooth(0, 0.2, u) * (1 - smooth(0.75, 1, u));
            drawDew(x + (x < 128 ? -4 : 4) * u, y + 3 * u, 0.65 + 0.27 * u, wet);
          }
        }
        c.restore();

        stroke(bough.body, tone(bough.ink), 4.4);
        if (snowy) snowCap(bough.snow, bough.snowLight, ly - 30, ly + 31);
      }

      function drawWood(felled) {
        const shape = felled ? felledTrunk : standingTrunk;
        fill(shape, linear(106, 185, 152, 207, tone("#d19960"),
          tone("#aa7348"), tone("#815139"), tone("#633e33")));
        c.save();
        c.clip(shape);
        fill(shape, linear(0, 173, 0, 208, "rgba(59,39,34,0.52)",
          "rgba(59,39,34,0.18)", "rgba(59,39,34,0)"));
        stroke(trunkGrain, tone("#d8a36e"), 2.5);
        stroke(trunkRim, tone("#b27c58"), 1.7);
        c.restore();
        stroke(shape, tone("#543326"), 4.3);
        if (felled) {
          paint(trunkCut, linear(125, 195, 132, 204, tone("#d5a677"), tone("#946348")),
            tone("#634130"), 2.25);
        }
      }

      function drawStump() {
        paint(stumpBody, linear(101, 199, 153, 219, tone("#c89059"),
          tone("#98603e"), tone("#714633")), tone("#533326"), 4.2);
        stroke(pathStumpFlare, tone("#dfa977"), 2.2);
        stroke(pathStumpRim, tone("#b17e60"), 1.6);
        paint(stumpTop, linear(119, 185, 144, 202, tone("#f1cb91"),
          tone("#dfac74"), tone("#c79265")), tone("#79513b"), 2.2);
        stroke(stumpRing, tone("#a87552"), 1.65);
        if (snowy) snowCap(stumpSnow, null, 183, 196);
        if (rainy) drawDew(139, 195, 0.58, 0.8);
      }

      function drawCone(x, y, scale, angle, opacity = 1) {
        if (opacity <= 0 || scale <= 0) return;
        at(x, y, angle, scale * (1 + fatigue * 0.08), scale, () => {
          c.globalAlpha *= opacity;
          fill(coneBody, linear(-13, 10, 14, 40, tone("#ce9258"),
            tone("#a86943"), tone("#794732"), tone("#654130")));
          const seam = tone("#794a33");
          paint(coneHeel, linear(-5, 33, 8, 42, tone("#b67c4e"), tone("#855239")), seam, 1.45);
          paint(coneLeft, linear(-15, 19, -5, 33, tone("#d69b60"), tone("#a36943")), seam, 1.45);
          paint(coneRight, linear(4, 17, 14, 32, tone("#c48954"), tone("#965638")), seam, 1.45);
          paint(coneCrown, linear(-9, 8, 8, 21, tone("#e2ab6b"), tone("#ad6e45")), seam, 1.5);
          paint(coneScale, linear(-7, 20, 7, 34, tone("#edb977"),
            tone("#c48954"), tone("#995c3e")), seam, 1.65);
          stroke(coneRim, tone("#ca8b64"), 1.45);
          stroke(coneGlint, tone(night ? "#e4ad73" : "#f8d59a"), 1.9);
          stroke(coneBody, tone("#593629"), 3.1);
        });
      }

      function drawCatkins(x, y, angle, openness) {
        at(x, y, angle, 1, 1, () => {
          stroke(catkinStalk, tone("#5b773d"), 3.1);
          const buds = [[-6, -2, -0.45, 0.73], [1, -5, 0.04, 1], [7, -1, 0.42, 0.8]];
          for (const [bx, by, tilt, size] of buds) {
            at(bx, by, tilt * openness, size, size * openness, () => {
              paint(catkin, linear(-4, -17, 5, 0, tone("#f8d98a"),
                tone("#d4a058"), tone("#ad7040")), tone("#7c5736"), 2.1);
              stroke(catkinFold, tone("#b77c43"), 1.2);
            });
          }
        });
      }

      function drawShoot(x, y, sx, sy) {
        const flex = Math.sin(cycle * 3 + 0.6) * (0.032 + wind * 0.06) *
          (snowy ? 0.53 : 1);
        at(x, y, flex + lean * attentive * 0.05, sx, sy, () => {
          paint(shootStem, linear(-5, -10, 6, -24, tone("#c5b471"),
            tone("#8e9d54"), tone("#5d7542")), tone("#465434"), 3.1);

          at(0, -24, flex * 0.86 + load * 0.085, 1, 1, () => {
            c.translate(0, 24);
            paint(shootRight, linear(11, -37, 27, -18, tone("#c1d68c"),
              tone("#8db367"), tone("#538551")), tone("#375b3c"), 3.5);
            stroke(shootRightRim, tone("#ccdc99"), 1.6);
          });
          at(0, -25, -flex * 0.67 - bloomLift * 0.13, 1, 1, () => {
            c.translate(0, 25);
            paint(shootLeft, linear(-31, -51, -5, -24, tone("#d1df9c"),
              tone("#a4c574"), tone("#629357")), tone("#3d613c"), 3.5);
            stroke(shootLeftRim, tone("#dfebaa"), 1.65);
            if (snowy) snowCap(shootSnow, null, -53, -42);
            if (rainy) drawDew(-29, -47, 0.68, 0.85);
          });
          at(1, -40, flex * 0.9 - bloomLift * 0.12, 1, 1 + bloomLift * 0.09, () => {
            c.translate(-1, 40);
            paint(shootTip, linear(-5, -79, 9, -40, tone("#e1e9a5"),
              tone("#adcb75"), tone("#6b9c5c")), tone("#43683f"), 3.5);
            stroke(shootTipRim, tone("#eef3bd"), 1.75);
          });
        });
      }

      function poseFor(bough, index) {
        const gust = Math.sin(cycle * 2 - index * 0.55);
        const flutter = Math.sin(cycle * 5 - index * 0.93);
        const suppleness = (snowy ? 0.55 : rainy ? 1.12 : 1) * (1 - cold * 0.16);
        const sway = (gust * (0.85 + 2.9 * wind) + flutter * wind * 0.62) * suppleness;
        const weight = 1 - index * 0.31;
        const bounce = isFalling ? 0 : weight * (4.7 * load - 2.6 * rebound);
        const lift = (isFalling ? 0 : bloomLift * (2.2 + index * 0.65)) + attentive * 0.58;
        return {
          px: bough.pivot[0],
          py: bough.pivot[1],
          x: sway * (0.52 + index * 0.53) + lean * attentive * index * 0.9,
          y: weight * (fatigue * 4.1 + (snowy ? 2.5 : 0)) + bounce - lift,
          angle: sway * (0.006 + index * 0.004) + weight * (load * 0.026 - rebound * 0.019),
          sx: 1 + bloomLift * 0.024 * weight,
          sy: 1 + fatigue * 0.033 * weight
        };
      }

      function transformPoint(pose, x, y) {
        const dx = (x - pose.px) * pose.sx;
        const dy = (y - pose.py) * pose.sy;
        const cos = Math.cos(pose.angle);
        const sin = Math.sin(pose.angle);
        return [pose.px + pose.x + dx * cos - dy * sin,
          pose.py + pose.y + dx * sin + dy * cos];
      }

      function drawTree(felled) {
        drawWood(felled);
        const coneX = 157;
        const coneY = snowy ? 168 : 159;
        const coneSize = 0.91 + growth * 0.09;
        const pendulum = -0.13 + Math.sin(cycle * 3 - 1.3) * (0.08 + wind * 0.12) + load * 0.16;
        const bearsCones = stage !== "flower";
        const releasing = bearsCones && !felled && dropAge >= release && dropAge < 2.08;
        const regrown = releasing ? smooth(1.06, 2.08, dropAge) : 1;
        const poses = boughs.map(poseFor);

        for (let i = 0; i < boughs.length; i++) {
          const bough = boughs[i];
          const pose = poses[i];
          at(pose.px + pose.x, pose.py + pose.y, pose.angle, pose.sx, pose.sy, () => {
            c.translate(-pose.px, -pose.py);
            drawBough(bough);

            if (i === 0 && bearsCones) {
              at(coneX, coneY, 0, 1, 1, () => {
                stroke(stem, tone("#403d2e"), 4.0);
                stroke(stem, tone("#a78053"), 1.9);
              });
              drawCone(coneX, coneY, coneSize * lerp(0.34, 1, regrown),
                pendulum, smooth(0, 0.26, regrown));

              const smallY = snowy ? 173 : 167;
              at(76, smallY, 0.43, 0.66, 0.66, () => stroke(stem, tone("#55442e"), 3.8));
              drawCone(76, smallY, coneSize * (0.68 - fatigue * 0.08),
                0.34 + Math.sin(cycle * 3 - 2.4) * 0.08);
            }

            if (stage === "flower") {
              const opening = 0.66 + 0.34 * smooth(0, 0.8, phase) + bloomLift * 0.17;
              if (i === 0) drawCatkins(84, 169, -0.23 + gustForCatkins, opening);
              if (i === 1) drawCatkins(153, 128, 0.18 + gustForCatkins, opening);
            }
          });
        }

        if (releasing && dropAge < 1.87) {
          const [x, y] = transformPoint(poses[0], coneX, coneY);
          const flight = clamp((dropAge - release) / 0.45);
          const bounce = clamp((dropAge - release - 0.45) / 0.4);
          const roll = 1 - (1 - bounce) * (1 - bounce);
          const pickup = smooth(1.25, 1.87, dropAge);
          const cx = lerp(x, 186, flight) + roll * 9 + pickup * 5;
          const cy = lerp(y, 204, flight * flight) + roll * 2.5 -
            Math.sin(Math.PI * bounce) * 6 * (1 - bounce) - 11 * pickup;
          const angle = lerp(pendulum + poses[0].angle, -1.48, smooth(0, 1, flight)) - roll * 0.16;
          drawCone(cx, cy, coneSize * (1 - pickup * 0.18), angle, 1 - pickup);
        }
      }

      const gustForCatkins = Math.sin(cycle * 3 - 0.8) * (0.035 + wind * 0.045);

      c.save();
      c.lineJoin = "round";
      c.lineCap = "round";
      try {
        if (stage === "root") {
          drawStump();
          const emerge = smooth(0, 0.94, phase);
          drawShoot(159, 221, lerp(0.39, 0.64, emerge), lerp(0.36, 0.68, emerge));
          return;
        }

        if (stage === "sprout") {
          const extend = smooth(0, 1, phase);
          const stumpScale = lerp(0.88, 0.63, extend);
          at(120 - 6 * extend, 224, 0, stumpScale, stumpScale, () => {
            c.translate(-128, -224);
            drawStump();
          });
          drawShoot(lerp(157, 144, extend), 221,
            lerp(0.7, 1.18, extend), lerp(0.76, 1.58, extend));
          return;
        }

        if (isFalling) {
          drawStump();
          const swing = smooth(0.03, 0.74, phase);
          const landing = smooth(0.67, 0.96, phase);
          const settle = Math.sin(landing * tau * 1.2) * (1 - landing) * 0.056;
          const angle = 0.055 + swing * 1.13 + settle;
          const collect = smooth(0.82, 1, phase);
          const reach = Math.sin(angle);
          if (collect < 1) {
            at(129 - 75 * reach - 10 * collect, 199 - 57 * reach * reach - 13 * collect,
              angle, 1 - collect * 0.09, 1 - collect * 0.09, () => {
                c.globalAlpha *= 1 - collect;
                c.translate(-129, -197);
                drawTree(true);
              });
          }
          if (collect > 0) {
            at(159, 221, 0, 1, 1, () => {
              c.globalAlpha *= collect;
              drawShoot(0, 0, 0.39, 0.36);
            });
          }
          return;
        }

        const size = stage === "flower" ? lerp(0.94, 1, smooth(0, 1, phase)) : 1;
        at(129, 224, 0, size, size, () => {
          c.translate(-129, -224);
          drawTree(false);
        });
      } finally {
        c.restore();
      }
    };

    function unused() {}

  })()
});
