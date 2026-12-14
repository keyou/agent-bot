Kaka.define({
  type: "plant",
  use: "plant",
  name: "萝卜",
  draw: (() => {
    const path = d => new Path2D(d);
    const tau = 2 * Math.PI;
    const stages = ["root", "sprout", "flower", "fruit", "wilt", "fall"];

    // 横径、根身、子叶、真叶、花薹、花冠、角果、干枯、脱落
    const growth = [
      [.20, .24, .04, .00, .00, .00, .00, .00, .00],
      [.32, .36, .55, .09, .00, .00, .00, .00, .00],
      [.65, .69, .87, .82, .29, .15, .00, .00, .00],
      [.88, .86, .54, 1.00, 1.00, 1.00, .00, .00, .00],
      [1.00, 1.00, .39, 1.00, .91, .88, 1.00, .05, .00],
      [.91, .92, .27, .91, .68, .30, 1.00, .88, .14],
      [.84, .86, .21, .74, .54, .16, .84, 1.00, 1.00]
    ];

    // 叶的角度、长度、宽度，末尾的叶叠在萝卜肩上。
    const crowns = [
      { x: 58, size: .77, skew: .019, seed: 13, shoot: 5, fan: -1,
        leaves: [[-.70, .71, .78], [-.23, .72, .61], [.48, .62, .70], [-1.10, .45, .58]] },
      { x: 197, size: .83, skew: -.026, seed: 38, shoot: -7, fan: 1,
        leaves: [[.66, .64, .76], [.16, .68, .63], [-.64, .57, .72], [.61, .62, .63]] },
      { x: 126, size: 1, skew: -.049, seed: 61, shoot: 2, fan: -1,
        leaves: [[-.73, .60, .81], [-.17, .61, .75], [.62, .59, .79], [-1.09, .49, .73], [1.07, .43, .68]] }
    ];

    const art = {
      bulb: path(`M -5 -65 C -15 -66 -30 -61 -37 -51 C -44 -42 -44 -28 -37 -19
        C -31 -10 -21 -7 -12 -5 C -6 -4 -2 -4 3 -1.7
        C 7 -4 11 -4.4 17 -6 C 29 -9 39 -17 41 -29
        C 46 -44 37 -56 26 -60 C 16 -65 7 -63 -5 -65 Z`),
      blush: path(`M -48 -70 H 47 V -28 C 40 -24 34 -27 29 -25
        C 24 -22 22 -17 15 -19 C 10 -20 6 -24 .5 -21.6
        C -6 -19 -9 -23 -15 -23 C -21 -25 -24 -20 -30 -23
        C -34 -26 -40 -24 -48 -29 Z`),
      skin: path(`M -49 -72 H 48 V -34 C 40 -27 35 -30 29 -27
        C 22 -23 21 -20 15 -22 C 9 -23 6 -27 .4 -24
        C -5 -21 -9 -26 -15 -25 C -22 -27 -24 -23 -29 -26
        C -35 -29 -39 -27 -49 -32 Z`),
      sweep: path(`M -37 -43 C -31 -57 -17 -61 -4 -60 C -15 -57 -25 -51 -28 -43
        C -32 -36 -31 -30 -28 -25 C -36 -29 -40 -35 -37 -43 Z`),
      leaf: path(`M -1.7 2 C -1.1 -7 -2.8 -15 -7 -21
        C -10 -25 -17 -25 -19 -30 C -21 -34 -13 -33 -14 -37
        C -16 -41 -23 -41 -24 -47 C -25 -51 -19 -53 -21 -57
        C -24 -63 -19 -69 -13 -72 C -7 -76 1 -74 8 -80
        C 10 -73 20 -71 22 -63 C 24 -57 18 -53 20 -49
        C 26 -44 22 -38 16 -35 C 11 -32 8 -31 10 -27
        C 9 -22 4 -22 3 -16 C 1 -8 2 -3 2.3 2 Z`),
      leafPlane: path(`M .2 -12 C -1.6 -29 -7 -44 2 -62 C 6 -70 7 -75 8 -80
        C 1 -74 -7 -76 -13 -72 C -20 -68 -23 -63 -21 -57 C -19 -53 -25 -51 -24 -47
        C -23 -41 -16 -41 -14 -37 C -13 -33 -21 -34 -19 -30
        C -17 -25 -10 -25 -7 -21 C -4 -17 -2 -13 .2 -12 Z`),
      cup: path(`M -1.6 2 C -2 -9 -8 -17 -13 -25 C -22 -38 -23 -51 -15 -61
        C -8 -69 4 -67 11 -77 C 17 -72 22 -64 20 -56 C 19 -52 23 -46 19 -40
        C 16 -34 11 -29 6 -24 C 3 -15 4 -7 2.1 2 Z`),
      fold: path(`M -19 -45 C -17 -52 -7 -57 4 -61 C 15 -65 23 -73 13 -80
        C 24 -79 30 -71 26 -64 C 23 -57 14 -54 6 -52
        C -4 -49 -12 -43 -14 -34 C -17 -37 -18 -40 -19 -45 Z`),
      hollow: path(`M -16 -45 C -11 -53 2 -55 12 -60 C 21 -65 24 -71 19 -76
        C 25 -72 26 -67 22 -63 C 17 -57 9 -55 3 -53 C -6 -50 -12 -47 -16 -45 Z`),
      midrib: path(`M 0 1 C .2 -10 -2.4 -20 -2.6 -31 C -5 -48 3 -61 7.8 -78`),
      veins: path(`M -2 -28 Q -7 -33 -16 -33 M -3 -34 Q 2 -37 16 -41
        M -3 -41 Q -8 -48 -19 -49 M -2 -47 Q 7 -52 17 -59
        M 0 -54 Q -5 -61 -15 -64 M 3 -62 Q 11 -66 15 -68
        M -2.5 -21 Q 1 -25 6 -27`),
      veinlets: path(`M -7 -32 Q -10 -36 -13 -36 M -9 -44 Q -14 -44 -17 -43
        M -10 -46 Q -12 -51 -15 -53 M 7 -52 Q 11 -51 15 -52
        M 5 -50 Q 8 -55 9 -58 M -7 -59 Q -9 -65 -11 -67
        M 4 -36 Q 7 -40 9 -43 M 8 -38 Q 12 -38 15 -37
        M -1 -67 Q -6 -69 -8 -69`),
      frost: path(`M -22 -55 C -20 -60 -24 -63 -20 -67 C -17 -71 -13 -72 -9 -73
        C -5 -76 -2 -72 2 -76 C 4 -78 7 -78 8 -80 C 11 -77 16 -75 18 -71
        C 17 -68 13 -69 10 -68 C 7 -65 3 -67 0 -65 C -5 -61 -8 -64 -12 -61
        C -16 -62 -18 -54 -22 -55 Z`),
      cotyledon: path(`M 0 1 C -.5 -5 -2 -10 -3 -15 C -10 -16 -17 -21 -18 -29
        C -20 -39 -10 -45 -4 -40 C -2 -38 -1 -39 1 -42 C 7 -47 16 -41 18 -35
        C 20 -27 13 -18 5 -16 C 2 -13 2 -5 2 1 Z`),
      petal: path(`M -1.1 2.1 C -2.5 -1.4 -7.7 -4.1 -9.1 -8.7
        C -11.2 -13.1 -8.3 -17.1 -4.3 -16.8 C -2 -16.7 -.9 -15.3 .5 -16
        C 4.3 -18.4 8.6 -16.7 10.1 -13.3 C 11.7 -8.2 6.1 -3.4 2.4 -.8
        L 1.2 2 Z`),
      petalRim: path(`M -8.5 -9.2 C -10.7 -13 -7.5 -16.6 -4.3 -16.2
        C -1.8 -16.1 -.7 -14.8 1 -15.4 C 3.6 -17.4 7.1 -16.6 8.6 -14.4`),
      pod: path(`M -1.9 2 C -1.7 -.3 -3.2 -2.2 -4.4 -4.8 C -6.3 -8 -4.5 -11 -4.8 -13
        C -6.1 -16.6 -3.5 -19 -2.9 -21.4 C -2.9 -24.7 .8 -27.8 3.4 -32
        C 2.4 -27.1 5.3 -25.7 5 -22.7 C 6.4 -19.5 3.9 -17.5 4.9 -15
        C 6.6 -11.8 4 -9.6 3.9 -7 C 3.9 -4.3 1.2 -1.6 .7 2 Z`),
      podFlap: path(`M 0 1 C 3 -4 1 -7 5 -11 C 8 -15 6 -21 5 -24
        C 9 -20 10 -16 8 -12 C 8 -8 6 -3 0 1 Z`)
    };

    const clamp = v => Math.max(0, Math.min(1, v));
    const mix = (a, b, u) => a + (b - a) * u;
    const finite = (v, fallback) => Number.isFinite(v) ? v : fallback;
    const ease = (a, b, x) => {
      const u = clamp((x - a) / (b - a));
      return u * u * (3 - 2 * u);
    };
    const fract = x => x - Math.floor(x);
    const grain = i => fract(Math.sin(i * 12.9898 + 78.233) * 43758.5453);

    function tint(hex, alpha) {
      return hex + Math.round(255 * clamp(alpha)).toString(16).padStart(2, "0");
    }

    function blend(a, b, u) {
      const aa = parseInt(a.slice(1), 16);
      const bb = parseInt(b.slice(1), 16);
      const red = Math.round(mix(aa >> 16, bb >> 16, u));
      const green = Math.round(mix((aa >> 8) & 255, (bb >> 8) & 255, u));
      const blue = Math.round(mix(aa & 255, bb & 255, u));
      return "#" + ((red << 16) | (green << 8) | blue).toString(16).padStart(6, "0");
    }

    return function draw(c, env = {}, r = {}, a) {
      const index = stages.indexOf(r.stage);
      const stage = index < 0 ? 3 : index;
      const phase = clamp(finite(r.phase, .8));
      const t = Math.max(-1e8, Math.min(1e8, finite(r.time, 0)));
      const state = a && a.state;
      const dt = Math.max(0, Math.min(.1, finite(a && a.dt, 1 / 60)));
      const u = ease(0, 1, phase);
      const [girth, depth, young, foliage, bolt, bloom, fruit, dry, shed] =
        growth[stage].map((v, i) => mix(v, growth[stage + 1][i], u));
      const wear = clamp(finite(r.wear, 0));
      const wind = clamp(finite(env.wind, .12));
      const wetTarget = +(env.sky === "rain" || !!env.rain);
      const snowTarget = +(env.sky === "snow" || !!env.snow);
      const nightTarget = +!!env.night;
      const sunTarget = +(env.sky === "sun" || !!env.sun || !env.sky && !wetTarget && !snowTarget);
      const distance = finite(env.kakaDistance, Math.hypot(
        finite(env.kakaDx, 1e4), finite(env.kakaDy, 1e4)
      ));
      const near = !!env.hover || !!env.kakaPresent && distance < 89;
      const action = r.action || "idle";

      let wet = wetTarget;
      let frost = snowTarget;
      let night = nightTarget;
      let sun = sunTarget;
      let actionAge = phase * 1.45;
      let greeting = near ? .45 + .34 * Math.sin(t * 2.8) : 0;
      let thaw = 0;
      if (state) {
        let motion = state.radishGarden;
        if (!motion || t < motion.last) {
          motion = state.radishGarden = {
            wet, frost, night, sun, last: t, near: false, armed: true,
            greetAt: t - 10, thawAt: t - 10, skySnow: snowTarget,
            action, actionAt: t
          };
        }
        const respond = (from, to, rate) => mix(from, to, 1 - Math.exp(-rate * dt));
        motion.wet = wet = respond(motion.wet, wetTarget, 3.2);
        motion.frost = frost = respond(motion.frost, snowTarget, 2.1);
        motion.night = night = respond(motion.night, nightTarget, 3.8);
        motion.sun = sun = respond(motion.sun, sunTarget, 3.7);
        if (near && motion.armed) {
          motion.greetAt = t;
          motion.armed = false;
        }
        if (!near && (distance > 101 || !env.kakaPresent) && t - motion.greetAt > 1.25) {
          motion.armed = true;
        }
        if (motion.skySnow && !snowTarget) motion.thawAt = t;
        if (motion.action !== action) {
          motion.action = action;
          motion.actionAt = t;
        }
        greeting = ease(0, .18, t - motion.greetAt) * (1 - ease(.76, 1.42, t - motion.greetAt));
        thaw = ease(.02, .21, t - motion.thawAt) * (1 - ease(.74, 1.30, t - motion.thawAt));
        actionAge = Math.max(0, t - motion.actionAt);
        motion.skySnow = snowTarget;
        motion.last = t;
      }

      const opening = action === "bloom" ? ease(.04, .63, actionAge) : 0;
      const unfurl = action === "bloom" ?
        Math.sin(actionAge * 10) * Math.exp(-4.9 * actionAge) * ease(0, .13, actionAge) : 0;
      const recoil = action === "drop" ?
        Math.sin(actionAge * 19) * Math.exp(-3.3 * actionAge) * ease(0, .12, actionAge) : 0;
      const aging = clamp(dry * .91 + wear * .17);
      const gloss = .42 + .36 * sun + .29 * wet;
      const glow = night * (.87 + .10 * Math.sin(t * 1.65));
      const tone = (day, dusk, old, amount = aging) =>
        blend(blend(day, old, clamp(amount)), dusk, night * .79);

      function linear(x1, y1, x2, y2, stops) {
        const g = c.createLinearGradient(x1, y1, x2, y2);
        for (const [position, color] of stops) g.addColorStop(position, color);
        return g;
      }

      function radial(x, y, radius, stops) {
        const g = c.createRadialGradient(x, y, 0, x, y, radius);
        for (const [position, color] of stops) g.addColorStop(position, color);
        return g;
      }

      function paint(shape, fill, stroke, width = 1) {
        const p = typeof shape === "string" ? path(shape) : shape;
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

      function oval(x, y, rx, ry, fill, angle = 0) {
        c.beginPath();
        c.ellipse(x, y, rx, ry, angle, 0, tau);
        c.fillStyle = fill;
        c.fill();
      }

      function gust(seed, lag = 0) {
        const clock = t - lag;
        const pulse = Math.pow(.5 + .5 * Math.sin(clock * 1.75 + .44), 3);
        return .16 * Math.sin(clock * 1.63 + seed)
          + wind * (.96 * pulse + .33 * Math.sin(clock * 3.48 + seed) - .29);
      }

      function bead(x, y, size, opacity, angle = 0) {
        if (opacity < .015 || size < .08) return;
        c.save();
        c.translate(x, y);
        c.rotate(angle);
        c.scale(size, size);
        c.globalAlpha *= clamp(opacity);
        oval(.52, .88, 2.55, 2.32, "#143c44" + "58");
        paint(`M -.3 -2.9 C .8 -2.8 2.5 -.7 2.6 .6 C 2.7 2.4 .8 3.4 -.7 2.9
          C -2.4 2.6 -2.9 1.3 -2.5 .2 C -2.2 -.9 -1.3 -2.4 -.3 -2.9 Z`,
        radial(-.9, -1.3, 5, [[0, "#effff8db"], [.26, "#b5e9dca8"],
          [.58, "#458c988c"], [.88, "#143b5999"], [1, "#c1f4dcdf"]]), "#183f555e", .51);
        paint("M -1.8 1.2 Q -.7 2.9 1 2.2", null, "#c9ffecda", .55);
        oval(-.95, -.95, .61, .41, "#fffff0ef", -.35);
        if (night > .05) oval(1.03, .6, .68, .84, tint("#ffc581", glow * .75), .39);
        c.restore();
      }

      function roots(p) {
        const slender = mix(1.05, .42, ease(.20, .68, girth));
        const spread = mix(.49, 1, ease(0, .4, girth));
        const hairColor = tone("#ad7e72", "#826574", "#926951");
        const silk = tone("#f6dfb6", "#c9a998", "#e1bf8a");
        c.save();
        c.translate(p.x + 1.5, 223.6);
        c.scale(p.size * spread, 1);
        paint(`M -9 -12 C -11 -5 -3 -4 -9 -2.4 Q -14 -1 -24 -.55
          M 5 -11 C 7 -7 3 -5 11 -3.2 Q 18 -.3 25 -.5
          M -1 -9 Q 1 -5 -.7 -3.4 Q -3 -1.1 2 0
          M 12 -2.8 Q 12 -4.6 16 -5.7 M -9 -2.4 Q -15 -3.4 -17 -4.9`,
        null, tint(hairColor, .88), slender + .43);
        paint(`M -9 -11 Q -13 -6 -8 -4 Q -5 -2.2 -17 -1.3
          M 5 -8 Q 4 -4 12 -3 Q 16 -1.5 21 -1.2 M -.6 -5.4 Q 1 -3 -.4 -2`, null,
        tint(silk, .83), slender * .65);
        c.restore();
      }

      function radish(p) {
        const edge = tone("#672c4a", "#492a48", "#6d4241");
        const red = tone(p.seed === 38 ? "#e84659" : "#dc3156", "#96344f", "#a95245");
        const redLight = tone("#fc827e", "#d4585a", "#d18663");
        const burgundy = tone("#842248", "#52213e", "#703e3e");
        const cream = tone("#fff4d6", "#e3c1aa", "#dcc39a");
        const bone = tone("#d7afac", "#96758c", "#ad897c");
        const wine = tone("#b82653", "#73273f", "#90504b");
        c.save();
        c.translate(p.x, 224);
        c.scale(p.rx, p.ry);
        c.transform(1, 0, p.skew, 1, 0, 0);

        paint(art.bulb, linear(-24, -43, 32, -5, [
          [0, cream], [.48, cream], [.7, tone("#f2d3bf", "#ccb0a8", "#c6a482")],
          [.9, bone], [1, tone("#95627b", "#725474", "#8c635e")]
        ]));
        c.save();
        c.clip(art.bulb);
        paint(art.blush, linear(0, -36, 0, -16, [
          [0, wine], [.63, tone("#ed9495", "#b4677a", "#bf7a67")], [1, tint(redLight, .1)]
        ]));
        paint(art.skin, linear(-35, -61, 33, -24, [
          [0, redLight], [.29, red], [.60, wine], [.87, burgundy], [1, edge]
        ]));
        paint(art.bulb, radial(-17, -44, 57, [
          [0, tint("#ffcfa4", .32 * gloss)], [.42, tint("#ff887c", .13 * gloss)],
          [.76, "#79314a00"], [1, tint("#552546", .31)]
        ]));
        paint(art.bulb, radial(30, -26, 30, [
          [0, tint("#e995a0", .35 * (1 - night * .4))], [.54, "#db8aa125"], [1, "#db8aa100"]
        ]));

        if (night > .02) {
          paint(art.bulb, radial(-15, -39, 36, [[0, tint("#ffc381", .44 * glow)],
            [.43, tint("#fb8a62", .32 * glow)], [.75, tint("#de564b", .14 * glow)], [1, "#de564b00"]]));
        }
        paint(art.sweep, linear(-35, -50, -12, -31, [
          [0, tint("#ffe0c3", gloss * .70)], [.39, tint("#ffa7a4", gloss * .38)], [1, "#ffb7af00"]
        ]));
        paint("M -35.8 -46.5 C -32.1 -53.6 -25.6 -57.5 -20.5 -58.3", null,
          tint("#fff4d2", gloss * .67), 1.28);
        paint("M 34 -43 C 40 -34 36 -23 30 -18 M 18 -9.4 Q 11 -6.2 6 -5.8", null,
          tint(night > .55 ? "#d9a5b4" : "#ffbbbf", .44), 1.21);

        if (girth > .32) {
          paint("M -34 -23 Q -28 -15 -19 -13 M -16 -12 Q -10 -10 -5 -9.5 M 4 -10.5 Q 14 -10 21 -14",
            null, tint("#b97a86", .37), .61);
          paint("M -35 -38 C -32 -34 -29 -32 -23 -31 M -12 -35 Q -6 -33 1 -34 M 22 -37 Q 29 -40 32 -44",
            null, tint("#78244c", .25 + aging * .20), .65);
          paint("M -34 -24.2 Q -26 -17 -20 -16.4 M -12 -24 Q -5 -20 1 -22.8 M 18 -23 Q 22 -23 25 -26",
            null, tint("#ffd7af", .30 + .08 * sun), .63);
          for (let i = 0; i < 38; i++) {
            const n = p.seed * 67 + i * 4;
            const x = mix(-35, 40, grain(n));
            const y = mix(-62, -8, grain(n + 1));
            const rad = .23 + .57 * grain(n + 2);
            oval(x, y, rad * 1.26, rad * .61,
              y < -24 ? tint(i % 3 === 0 ? "#742443" : "#ffd8b0", .14 + .20 * grain(n + 3))
                : tint("#aa6876", .18 + .17 * grain(n + 3)), -.28 + .54 * grain(n));
          }
          paint("M -22 -22 q 2 0 4 1 M 6 -21 q 3 1 4 .8 M -24 -43 q 1.4 1 3 1",
            null, tint("#fff0d7", .38), .69);
        }

        const socket = radial(-1.6, -64, 19, [[0, "#55273ee8"], [.35, "#672b46a9"], [1, "#61263a00"]]);
        oval(-1.7, -62.6, 19, 7.2, socket, .04);
        paint("M -14 -60 Q -8 -63 -5 -62 M 5 -60.5 Q 11 -60.3 15 -58.8", null,
          tint("#ffb69b", .43), 1.32);
        if (frost > .035) {
          c.save();
          c.globalAlpha *= frost * .88;
          paint(`M -39 -50 C -31 -61 -18 -65 -9 -64 Q -11 -61 -15 -60
            C -21 -61 -23 -55 -28 -56 Q -34 -55 -36 -51 Z`,
          linear(0, -64, 0, -51, [[0, "#fffbed"], [1, "#adc2c4"]]));
          c.restore();
        }
        c.restore();

        paint(art.bulb, null, edge, 1.22);
        paint("M -37 -49 C -41 -42 -41 -33 -38 -27 M -28 -13 Q -22 -9 -15 -7.8",
          null, tint("#ffe2c4", .57 * gloss), .97);
        paint("M 2 -2.6 C 6 -2.9 10 -.7 16 -.85 M -8 -5.1 Q -12 -3.8 -16 -3.6", null,
          tone("#bf948b", "#a78b94", "#b58f73"), .8);
        if (wet > .04 && girth > .56) {
          const slide = fract(t * .41 + p.seed * .019);
          bead(24 + 2 * Math.sin(Math.PI * slide), -48 + 19 * slide * slide, .64,
            wet * ease(.06, .19, slide) * (1 - ease(.75, .96, slide)), .19);
        }
        c.restore();
      }

      function cotyledons(p) {
        if (young < .06) return;
        const size = young * p.size;
        for (let side = -1; side <= 1; side += 2) {
          c.save();
          c.translate(p.cx + side * 2.1, p.cy + .1);
          c.rotate(side * (.65 + .14 * dry) + .12 * gust(p.seed + side, .13));
          c.scale((.47 + .42 * young) * p.size, Math.max(.06, size));
          c.globalAlpha *= ease(.045, .25, young);
          paint(art.cotyledon, linear(-14, -41, 14, -10, [
            [0, tone("#d6e692", "#a4b487", "#d1b579")],
            [.4, tone("#8eba66", "#5e9579", "#a49c60")],
            [.76, tone("#54916b", "#47746b", "#7b784f")],
            [1, tone("#315e4d", "#375754", "#6a5940")]
          ]), tone("#3e7050", "#355155", "#756245"), 1.07);
          paint("M .9 -1 Q -.8 -17 .2 -35 M -.1 -22 Q -5 -26 -12 -28 M 0 -25 Q 7 -27 12 -33",
            null, tint("#e3e6a2", .52), .83);
          paint("M -14 -32 C -14 -37 -9 -40 -6 -38", null, tint("#f0efb3", gloss * .86), 1.31);
          c.restore();
        }
        if (girth < .41) {
          const envelope = 1 - ease(.25, .41, girth);
          c.save();
          c.translate(p.cx, p.cy + 4);
          c.scale(p.size, p.size);
          c.globalAlpha *= envelope;
          paint(`M -8.5 .5 C -11 -3 -6 -8 -2 -7 C 1 -6 .8 -2 3 -.8
            C 5 -2 5 -5 8 -5 C 11 -2 9 3 4 5 C 0 6 -5 5 -8.5 .5 Z`,
          linear(-8, -8, 8, 6, [[0, "#d89380"], [.33, "#ad574f"], [1, "#633745"]]),
          "#683b45", .82);
          paint("M -7 -1.7 Q -5.5 -5.3 -2 -5.7 M 4 -.1 Q 6 -1.6 7.2 -3.2", null, "#f3ce94", .88);
          c.restore();
        }
      }

      function blade(p, i) {
        const [angle, length, width] = p.leaves[i];
        const front = i >= 3;
        const cup = p.seed === 38 && i === 3;
        const seed = p.seed + i * 9.37;
        const fade = shed * (i === 1 ? .74 : i === 2 ? .44 : .09);
        const growthAmount = ease(.055 + (i % 3) * .041, .66 + (i % 3) * .07, foliage);
        if (growthAmount < .015) return;
        const droop = (frost * .25 + dry * (.30 + .07 * i) + recoil * .13) * Math.sign(angle);
        const move = gust(seed, .05 * i + (front ? .09 : 0));
        const turn = angle + droop + .15 * move + front * .11 * unfurl;
        const stretch = (front && cup ? 1 + .07 * greeting : 1) *
          Math.max(.2, growthAmount * (1 - .23 * dry - .35 * fade));
        const sizeX = width * p.size * Math.max(.21, growthAmount * (1 - .40 * fade)) *
          (1 - .13 * Math.abs(move) + .065 * Math.sin(t * 2.05 + seed));
        const sizeY = length * p.size * stretch;
        const mature = foliage > .35;
        const silhouette = cup ? art.cup : art.leaf;
        const localDry = clamp(aging * (.89 + .20 * grain(seed)));
        const greenEdge = tone("#255846", "#29494b", "#665338", localDry);
        const green = tone(front ? "#50a06c" : "#377f65", "#376867", "#8b7d47", localDry);
        const greenLight = tone("#bbd983", "#7da68b", "#c7a66a", localDry);
        const greenDark = tone("#265e53", "#24434d", "#615c3b", localDry);
        c.save();
        c.translate(p.cx + (i - 1.5) * .84, p.cy - (front ? .8 : 2.3));
        c.rotate(turn + (cup ? -.15 * greeting - .10 * thaw : 0));
        c.scale(sizeX, sizeY);
        c.transform(1, 0, .088 * move + .06 * unfurl, 1, 0, 0);
        c.globalAlpha *= 1 - fade * .77;
        paint(silhouette, linear(-22, -49, 22, -41, [
          [0, greenEdge], [.20, green], [.40, greenLight],
          [.52, green], [.84, greenDark], [1, greenEdge]
        ]), greenEdge, 1.47);

        c.save();
        c.clip(silhouette);
        if (!cup) paint(art.leafPlane, linear(-12, -72, 8, -11, [
          [0, tint(greenLight, .84)], [.60, tint(green, .65)], [1, tint(greenDark, .89)]
        ]));
        paint(silhouette, radial(-11, -60, 42, [[0, tint("#e2efad", (.38 + .12 * sun) * (1 - night * .8))],
          [.48, tint("#c8e697", .12)], [1, "#c8e69700"]]));
        paint(silhouette, linear(0, -43, 2, 1, [[0, "#183e3b00"],
          [.73, tint(greenDark, .48)], [1, tint("#573f46", .79)]]));
        if (night > .04) {
          paint(silhouette, radial(-4, -19, 26, [[0, tint("#ffc48d", glow * .32)],
            [.55, tint("#dfa272", glow * .12)], [1, "#dfa27200"]]));
        }
        if (mature) {
          paint(art.veins, null, tint(greenDark, .80), 1.72);
          c.save();
          c.translate(-.63, -.64);
          paint(art.veins, null, tint(greenLight, .64), .82);
          paint(art.veinlets, null, tint(greenLight, .34), .58);
          c.restore();
          for (let j = 0; j < 16; j++) {
            const n = seed * 31 + j * 4;
            const x = mix(-22, 22, grain(n));
            const y = mix(-73, -22, grain(n + 1));
            oval(x, y, .24 + .45 * grain(n + 2), .23 + .26 * grain(n + 3),
              tint(j % 3 ? greenLight : greenDark, .26), -.4);
          }
          paint("M -20 -57 C -17 -56 -15 -53 -12 -51 M -17 -65 Q -14 -67 -9 -69 M 20 -60 Q 18 -57 16 -56",
            null, tint(greenLight, gloss * .64), 1.15);
        }
        paint(art.midrib, null, tint(greenDark, .75), 3.9);
        paint(art.midrib, null, linear(-4, -71, 0, 2, [
          [0, tint(greenLight, .58)], [.63, tint(greenLight, .88)],
          [1, tone("#bb8188", "#9b6c72", "#a27756", localDry)]
        ]), 1.91);
        if (localDry > .34) {
          paint("M -22 -57 Q -17 -55 -14 -49 M 14 -37 Q 12 -39 7 -41 M 16 -68 Q 12 -65 10 -63",
            null, tint("#c8875c", localDry * .78), 1.9);
          paint("M -14 -58 l -4 -2 M 10 -53 l 6 -3 M -6 -31 l -5 -4", null,
            tint("#5b4839", localDry * .61), .81);
        }
        if (frost > .028 && !cup) {
          c.save();
          c.globalAlpha *= frost * (.82 + .14 * grain(seed));
          paint(art.frost, linear(0, -79, 0, -55, [
            [0, "#fdfbf1"], [.56, "#e5ece4"], [1, "#adc6c9"]
          ]));
          paint("M -15 -67 Q -10 -68 -6 -70 M -1 -73 Q 4 -74 7 -77", null, "#fffdf3c4", 1.5);
          c.restore();
        }
        if (wet > .035 && mature && !cup) {
          const roll = fract(t * (.48 + .21 * grain(seed)) + grain(seed + 1));
          const y = -67 + 45 * Math.pow(roll, 1.65);
          const x = 4 - 8 * ease(-67, -39, y) + 4 * ease(-37, -22, y);
          bead(x, y, 1.04, wet * ease(0, .10, roll) * (1 - ease(.83, 1, roll)), -.10);
        }
        c.restore();

        if (cup) {
          // Laid over its own blade, the waxy lip holds a single travelling bead.
          paint(art.fold, linear(-12, -71, 12, -41, [
            [0, greenDark], [.36, tone("#659d86", "#4d7c7d", "#94855d", localDry)],
            [.65, tone("#d1e3ad", "#94b0a4", "#d4b88c", localDry)], [1, green]
          ]), greenEdge, 1.16);
          paint(art.hollow, linear(0, -75, 0, -45, [
            [0, greenEdge], [.54, "#21444a"], [1, tone("#477f71", "#456b76", "#746146", localDry)]
          ]));
          paint("M -16 -43 C -9 -53 8 -52 21 -62 Q 29 -70 18 -77", null,
            tint(greenLight, .92), 1.28);
          paint("M -13 -42 Q -6 -48 1 -49 M 8 -52 Q 15 -54 19 -57", null,
            tint("#efd1a8", gloss * .85), .95);
          if (frost > .04) {
            c.save();
            c.globalAlpha *= frost;
            paint(`M 13 -80 Q 22 -82 26 -74 Q 29 -70 26 -66
              Q 23 -67 23 -70 Q 22 -74 19 -73 Q 17 -77 13 -80 Z`,
              linear(17, -80, 24, -65, [[0, "#fffbed"], [1, "#bbd4d3"]]));
            c.restore();
          }
          const gift = Math.max(greeting, thaw);
          const spill = fract(t * .54 + .18);
          const travel = gift > .03 ? ease(.68, 1.36, actionAge) : spill;
          const pour = gift > .03 ? .42 + .53 * (1 - gift) : travel;
          bead(18 - 30 * pour, -66 + 20 * pour + 3 * pour * pour, 1.22 + .26 * gift,
            Math.max(gift, wet * ease(.04, .14, spill) * (1 - ease(.85, 1, spill))), -.46);
        }
        c.restore();
      }

      function tipBud(x, y, size, angle, amount) {
        if (amount < .02) return;
        c.save();
        c.translate(x, y);
        c.rotate(angle);
        c.scale(size, size);
        c.globalAlpha *= amount;
        paint(`M 0 4 C -5 2 -6 -3 -4 -7 Q -2 -11 1 -11
          C 4 -10 6 -7 5 -3 C 5 0 3 2 0 4 Z`, linear(-5, -8, 5, 1, [
          [0, tone("#fff3d5", "#ffe2b1", "#c6a27a")],
          [.49, tone("#e6b6c4", "#c191a5", "#a68165")], [1, tone("#b67891", "#774b68", "#866048")]
        ]), tone("#6e536a", "#5d4862", "#725945"), .85);
        paint("M -.4 5 Q -4 3 -4 -3 Q -1 .4 .1 1 Q 3 -1 4.7 -5 Q 5 2 -.4 5 Z",
          linear(-4, -4, 4, 4, [[0, "#acc27d"], [1, tone("#427757", "#3f6261", "#777455")]]));
        paint("M -2.3 -6.6 Q -1.2 -8.7 .7 -8.9", null, "#fff2d8bf", .73);
        c.restore();
      }

      function petal(edge, rim, middle, throat, detailed) {
        paint(art.petal, linear(-4, -18, 4, 2, [
          [0, rim], [.29, middle], [.66, throat], [.92, middle], [1, throat]
        ]), edge, .94);
        paint(art.petal, radial(-4.9, -12.3, 14, [
          [0, tint("#ffffeb", .58 - .17 * night)], [.52, tint("#fff3df", .25)], [1, "#fff0d000"]
        ]));
        if (glow > .02) {
          paint(art.petal, radial(.1, -.6, 12, [[0, tint("#ffcf79", .78 * glow)],
            [.57, tint("#ff9572", .31 * glow)], [1, "#ff957200"]]));
        }
        paint(art.petalRim, null, tint(rim, .91), 1.03);
        if (detailed) {
          paint("M .1 -.4 C -1.5 -6.7 -.3 -9.8 -3.3 -14 M .6 -1.4 Q 5.7 -8.9 5 -12.5 M -1.8 -4.1 Q -5 -7.2 -6.1 -11.2",
            null, tint(edge, .43), .53);
          paint("M -.1 -3.2 Q 1 -6.9 .7 -9.1 M -5.7 -13.7 Q -4.7 -14.3 -3.7 -13.7",
            null, tint("#fff8dd", .76), .62);
        }
      }

      function blossom(x, y, size, angle, spread, opacity, seed) {
        if (opacity < .025 || size < .04) return;
        const open = clamp(spread);
        tipBud(x, y, size * .85, angle, opacity * (1 - ease(.12, .62, open)));
        if (open < .105) return;
        const petalAlpha = opacity * ease(.09, .48, open);
        const rim = tone("#fff9e5", "#ffefcb", "#dfc298", dry);
        const ivory = tone("#fff0dd", "#ebd1c1", "#d0ac8f", dry);
        const shade = tone("#dab1bb", "#bc879c", "#b38c75", dry);
        const outline = tone("#966f8c", "#8f667f", "#9c775d", dry);
        c.save();
        c.translate(x, y);
        c.rotate(angle);
        c.scale(size, size * (.76 + .17 * open));
        c.globalAlpha *= petalAlpha;
        paint("M -5 2 Q -6 -5 0 -5 Q 5 -5 6 0 Q 3 5 0 5 Z", "#65866b");
        for (let k = 0; k < 4; k++) {
          c.save();
          const twist = .07 * Math.sin(t * 2.81 + k * 1.6 + seed) * (.30 + wind);
          c.rotate(k * Math.PI / 2 + .11 * Math.sin(seed + k * 3.7) + twist);
          const reach = mix(.30, 1, open) * (.86 + .22 * grain(seed + k));
          c.scale(.55 + .35 * open + .12 * grain(seed + k + 5), reach);
          petal(outline, rim, k === 0 ? ivory : blend(ivory, shade, .21), shade, size > .37);
          if (k === 2 && wet > .10) {
            const q = fract(t * .62 + seed * .047);
            bead(.2 + q * 1.3, -13 + 9 * q * q, .44, wet * Math.sin(Math.PI * q));
          }
          c.restore();
        }
        oval(.5, .72, 4.6, 3.3, tint("#795253", .38));
        oval(0, -.1, 3.9, 3.07, radial(-1, -.97, 5, [
          [0, tone("#fff1b0", "#fff2aa", "#dfbf86", dry)],
          [.55, tone("#d3ad57", "#f4bd64", "#9c824f", dry)], [1, "#806d42"]
        ]));
        if (open > .48) {
          for (let k = 0; k < 6; k++) {
            const w = k * tau / 6 + .15;
            const tx = Math.cos(w) * (k % 3 ? 3.6 : 2.7);
            const ty = Math.sin(w) * 2.9 - .43;
            paint(`M 0 1.25 Q ${tx * .56} ${ty * .35 - .2} ${tx} ${ty}`,
              null, tone("#fff1ab", "#ffe6a0", "#c9ae72", dry), .74);
            oval(tx, ty, 1.02, .66, k % 2 ? "#e7af61" : "#ffdf83", w);
            oval(tx - .18, ty - .22, .33, .23, "#fff3be");
          }
          oval(.03, -.26, .82, .83, tone("#8b9c4b", "#c29350", "#85704a", dry));
        }
        c.restore();
      }

      function pod(x, y, size, angle, opacity, split) {
        if (size < .025 || opacity < .025) return;
        c.save();
        c.translate(x, y);
        c.rotate(angle);
        c.scale(size, size);
        c.globalAlpha *= opacity;
        const husk = tone("#b5c278", "#afad75", "#bd985f");
        const huskLight = tone("#e9df99", "#edc881", "#edd29b");
        const podEdge = tone("#4e644d", "#6d4653", "#73553b");
        if (split > .04) {
          c.save();
          c.rotate(-.62 * split);
          paint(art.podFlap, linear(0, -21, 8, -18, [[0, podEdge], [.53, huskLight], [1, husk]]),
            podEdge, .88);
          c.restore();
        }
        paint(art.pod, linear(-5, -17, 5, -15, [
          [0, podEdge], [.22, husk], [.47, huskLight],
          [.72, tone("#ad8f77", "#af6b68", "#a57655")], [1, podEdge]
        ]), podEdge, 1.22);
        c.save();
        c.clip(art.pod);
        if (split > .05) {
          paint(`M -.9 .1 C -1.8 -6 -3 -9 -1.8 -13 C -.7 -16 -2.1 -19 -.1 -22
            Q .3 -25 2.4 -27 Q 1 -24 2 -23 C 1 -19 2 -18 .9 -14 C .4 -11 1 -7 -.9 .1 Z`,
            tint("#654b41", split * .86));
        }
        for (let j = 0; j < 3; j++) {
          const py = -8.2 - j * 6.4;
          const px = -.8 + j * .53;
          if (glow > .02) paint(art.pod, radial(px, py, 6.7, [
            [0, tint("#ffd58a", glow * .9)], [.44, tint("#efae69", glow * .62)], [1, "#efa96b00"]
          ]));
          oval(px + .3, py + .4, 1.8, 2.19, tint("#6f5744", .19 + split * .37), .25);
          oval(px, py - .1, 1.28, 1.64, tint(huskLight, .48 + glow * .27), .24);
          paint(`M ${px - 1.9} ${py - .05} q -.2 -1.4 1.2 -2`, null, tint("#fff0b5", .64), .57);
        }
        c.restore();
        paint("M -.9 .5 C .1 -6 -1.9 -9 .2 -14 C -.7 -17 2.1 -22 2.5 -28",
          null, tint("#f4d49a", .70 - split * .29), .63);
        paint("M 2.3 -26 Q 2.8 -29 3.3 -31", null, tint("#fff1ab", .78), .72);
        c.restore();
      }

      function stems(p) {
        if (bolt < .045) return [];
        const isCenter = p.seed === 61;
        const flexibility = gust(p.seed, .19);
        const flex = (4 + 7 * wind) * flexibility;
        const h = bolt * ((isCenter ? 42 : 32 + 6 * p.size) - 6 * frost - 4 * dry);
        const x = p.cx + (p.shoot + flex + 7 * dry * p.fan) * bolt;
        const y = p.cy - h + recoil * 2.9 * bolt;
        const bush = isCenter ? 1 : .81;
        const swing = .13 * gust(p.seed, .32) + .24 * dry * p.fan;
        const end = { x, y, size: isCenter ? .80 : .66, turn: swing + (isCenter ? -.25 : p.fan * .20), j: 0 };
        const left = { x: x - 17 * bolt * bush, y: y + 12 * bolt,
          size: isCenter ? .57 : .48, turn: swing - .53, j: 1 };
        const right = { x: x + 19 * bolt * bush, y: y + 8 * bolt,
          size: isCenter ? .60 : .47, turn: swing + .48, j: 2 };
        const nodes = isCenter ? [left, right, end] : [p.fan === -1 ? left : right, end];
        const stalk = tone("#477e5c", "#385b59", "#82734e");
        const stalkLight = tone("#bec88a", "#9dac88", "#b8a274");
        const stemShape = `M ${p.cx - 2.4} ${p.cy + 3}
          C ${p.cx - 3} ${p.cy - h * .43} ${x - 6} ${y + h * .32} ${x - .8} ${y - 1}
          L ${x + 1.05} ${y -.6}
          C ${x - 1.1} ${y + h * .36} ${p.cx + 1.3} ${p.cy - h * .39} ${p.cx + 2} ${p.cy + 2} Z`;
        c.save();
        c.globalAlpha *= ease(.045, .20, bolt);
        for (const n of nodes) {
          if (n.j === 0) continue;
          const join = mix(x, p.cx, .46);
          const joinY = y + h * .54;
          const fork = `M ${join} ${joinY} Q ${n.x - 1.8} ${n.y + 13 * bolt} ${n.x} ${n.y}`;
          paint(fork, null, stalk, 2.05 * p.size);
          c.save();
          c.translate(-.44, -.27);
          paint(fork, null, tint(stalkLight, .70), .84 * p.size);
          c.restore();
        }
        paint(stemShape, linear(p.cx - 4, p.cy, p.cx + 4, p.cy - 2, [
          [0, stalkLight], [.50, stalk], [1, tone("#2b5b50", "#354955", "#615540")]
        ]));
        if (frost > .035) {
          paint(`M ${x - 4} ${y + h * .28} Q ${x - 2} ${y + h * .10} ${x} ${y + .3}`,
            null, tint("#e9f1e8", frost * .83), 1.4);
        }

        for (const n of nodes) {
          const late = p.seed === 38 && n.j === 2 || isCenter && n.j === 1;
          const convert = late ? ease(.26, .95, fruit) * .17 : ease(.02, n.j === 0 ? .79 : .94, fruit);
          const openness = clamp(bloom + opening * .31 + unfurl * .23
            - (n.j === 0 ? .01 : .11) - dry * .08);
          const flowerSize = n.size * (.49 + .51 * ease(.14, .83, bolt));
          const loss = shed * (n.j === 0 ? .92 : .72);
          const nod = recoil * (.13 + n.j * .04);
          if (convert < .98 && loss < .99) {
            blossom(n.x, n.y, flowerSize, n.turn + nod,
              openness, (1 - convert) * (1 - loss), p.seed + 4 * n.j);
          }
          if (convert > .026) {
            const split = ease(.22, 1, dry) * (.37 + .59 * shed);
            pod(n.x, n.y, n.size * (.32 + .40 * convert) * (1 - .28 * loss),
              n.turn + nod + (n.j === 0 ? .15 : .23), convert * (1 - .42 * loss), split);
          }
        }
        c.restore();
        return nodes;
      }

      function fallen(nodes) {
        const doDrop = action === "drop" && stage !== 5 && actionAge < 1.45;
        if (stage !== 5 && !doDrop) return;
        const timer = stage === 5 ? phase : actionAge / 1.45;
        for (let k = 0; k < nodes.length; k++) {
          const n = nodes[k];
          const delay = (stage === 5 ? .095 : .07) * k;
          const v = (timer - delay) / (.65 + .07 * k);
          if (!n || v <= 0 || v >= 1) continue;
          const opacity = ease(0, .075, v) * (1 - ease(.82, 1, v));
          const sign = k % 2 ? -1 : 1;
          const flutter = Math.sin(v * 10.5 + k);
          const x = n.x + v * (sign * 14 + wind * 9) + 6.5 * Math.sin(v * 7.2) * sign;
          const y = Math.min(218, n.y + 2 + (216 - n.y) * v * v);
          c.save();
          c.translate(x, y);
          c.rotate(n.turn + v * sign * 4.7 + .38 * flutter);
          c.globalAlpha *= opacity;
          if (k === 2 && fruit > .50) {
            pod(0, 0, .30, 0, .93, .84);
          } else {
            c.scale(.35 + .14 * Math.abs(flutter), .39 + .045 * k);
            petal("#a68190", "#fff0d9", "#e7c9bc", "#c898a0", true);
          }
          c.restore();
        }
      }

      const plants = crowns.map(p => {
        const sizeChange = p.seed === 38 ? .99 : p.seed === 13 ? 1.035 : 1;
        const rx = p.size * girth * sizeChange;
        const ry = p.size * depth;
        return { ...p, rx, ry, cx: p.x - 62.3 * p.skew * rx, cy: 224 - 62.3 * ry };
      });

      c.save();
      c.lineCap = "round";
      c.lineJoin = "round";

      for (const p of plants) {
        roots(p);
        for (let i = 0; i < 3; i++) blade(p, i);
      }
      for (const p of plants) radish(p);
      const branches = plants.map(p => {
        cotyledons(p);
        return stems(p);
      });
      for (const p of plants) {
        for (let i = 3; i < p.leaves.length; i++) blade(p, i);
      }
      fallen(bolt > .37 ? [
        branches[2][0], branches[0][branches[0].length - 1], branches[1][branches[1].length - 1]
      ] : []);
      c.restore();
    };
  })()
});
