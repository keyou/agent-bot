Kaka.define({
  type: "plant",
  name: "果树",
  use: "plant",
  draw: (() => {
    const path = d => new Path2D(d);
    const tau = Math.PI * 2;
    const clamp = n => Math.max(0, Math.min(1, n));
    const smooth = (a, b, n) => {
      const u = clamp((n - a) / (b - a));
      return u * u * (3 - 2 * u);
    };
    const lerp = (a, b, u) => a + (b - a) * u;
    const finite = (n, fallback) => Number.isFinite(n) ? n : fallback;
    const grain = n => {
      const v = Math.sin(n * 127.1 + 37.7) * 43758.5453;
      return v - Math.floor(v);
    };
    const mix = (a, b, u) => {
      const x = parseInt(a.slice(1), 16);
      const y = parseInt(b.slice(1), 16);
      const ch = k => Math.round(lerp((x >> k) & 255, (y >> k) & 255, u));
      return `rgb(${ch(16)},${ch(8)},${ch(0)})`;
    };

    const boughs = [
      { x: 122, y: 173, side: -1, bark: path("M126 181 C111 174 100 171 92 159 C84 148 82 139 69 133 C58 129 51 123 47 112 C55 121 63 121 72 124 C73 114 66 106 63 100 C73 105 78 113 81 127 C93 133 96 149 107 155 C115 161 123 163 131 169 Z"), seam: path("M121 173 C98 161 100 148 84 136 C77 131 66 128 59 124"), twigs: path("M70 116 Q55 107 53 93 Q56 96 58 100 M91 142 Q97 127 90 112 Q88 107 90 101 M94 127 Q100 121 102 116") },
      { x: 124, y: 146, side: 0, bark: path("M120 154 C110 137 114 124 121 109 C127 95 128 82 123 71 C131 76 135 84 134 95 C140 90 144 82 151 80 C146 86 145 94 133 102 C131 119 119 126 132 147 Z"), seam: path("M122 143 C115 120 137 101 128 81"), twigs: path("M120 119 Q108 109 107 94 Q107 88 103 84 M134 99 Q147 95 154 90 M128 84 Q131 72 127 63") },
      { x: 156, y: 166, side: 1, bark: path("M149 169 C162 158 166 140 182 132 C195 125 206 128 217 112 C215 126 206 132 196 135 C206 137 213 134 219 130 C216 138 204 143 188 140 C175 145 169 166 155 175 Z"), seam: path("M158 164 C169 151 173 136 191 135 Q205 133 211 124"), twigs: path("M179 139 Q180 123 189 117 Q195 112 196 105 M191 117 Q187 110 189 104 M207 132 Q217 126 224 128") }
    ];
    const trunk = path("M87 223 C96 217 109 219 115 207 C120 195 115 189 123 176 C131 163 123 155 118 148 C111 138 112 127 118 117 C117 133 125 141 134 147 C147 157 161 144 166 137 C175 127 186 125 196 115 C194 125 184 130 179 140 C172 154 167 164 154 172 C141 179 135 182 135 198 C135 213 149 219 164 222 C153 226 140 220 126 222 C112 222 98 225 87 223 Z M137 169 C145 168 156 162 162 153 C152 159 144 159 137 154 C135 160 138 164 137 169 Z");
    const trunkLight = path("M96 221 C114 215 121 209 121 194 C121 179 137 174 132 158 C131 152 124 147 122 140 C136 153 142 161 136 173 C129 187 127 195 129 204 C132 214 143 219 151 222 C133 215 129 221 119 217 C114 215 106 222 96 221 Z");
    const grainLines = [
      "M103 221 C121 217 117 207 123 200 C126 196 127 189 127 184",
      "M115 220 C130 216 119 207 128 202",
      "M144 220 C134 214 131 205 133 198",
      "M123 176 C127 169 127 163 124 157",
      "M130 176 C135 168 134 163 132 159",
      "M145 174 C162 167 168 152 174 143",
      "M154 159 C167 153 173 134 184 129",
      "M136 151 Q149 158 161 147"
    ].map(path);
    const knot = path("M131 177 C133 182 129 185 128 190 C127 196 120 196 120 190 C120 185 125 182 131 177 Z");
    const knotRing = path("M128 181 C130 186 125 188 125 192 C121 191 123 186 128 181 Z");

    const crowns = [
      [0, 70, 90, -34, "M-46 9 C-53 1-48-9-39-13 C-40-23-28-30-19-27 C-17-37-3-39 5-33 C16-39 28-32 29-23 C42-25 50-14 47-4 C54 5 48 16 37 19 C31 29 19 30 10 25 C2 32-12 30-18 24 C-32 28-43 20-46 9Z",
        [[-29,-14,22,12,-2.54],[-16,-21,21,12,-1.99],[9,-22,24,12,-.68],[25,-7,21,10,-.26],[-29,5,17,9,2.78]]],
      [1, 129, 67, -40, "M-47 11 C-53 3-48-8-38-12 C-38-24-28-31-17-29 C-13-39 0-45 11-37 C18-40 30-34 31-26 C43-25 48-15 44-6 C54 2 48 16 38 19 C30 28 17 31 9 25 C-3 35-14 31-22 25 C-33 28-43 22-47 11Z",
        [[-29,-12,22,11,-2.47],[-10,-24,19,10,-1.69],[5,-23,22,11,-1.08],[18,-18,22,11,-.61],[24,2,21,11,.11]]],
      [2, 178, 86, -34, "M-44 5 C-49-5-43-14-34-18 C-34-28-23-34-14-29 C-6-40 11-37 17-29 C29-33 40-26 41-17 C51-13 55-3 48 6 C52 17 43 27 32 25 C26 34 12 32 5 27 C-6 35-18 30-24 24 C-37 25-46 16-44 5Z",
        [[-13,-18,23,11,-1.4],[8,-20,22,11,-.81],[24,-12,19,11,-.36],[30,2,19,10,.18]]],
      [0, 63, 124, -29, "M-41 4 C-46-6-36-17-28-19 C-24-27-13-29-5-25 C4-34 16-32 22-26 C36-28 45-21 45-11 C57-4 53 8 43 13 C41 23 28 31 18 25 C7 36-8 30-13 23 C-25 27-35 21-35 14 C-42 13-45 8-41 4Z",
        [[-27,-6,22,13,-2.77],[-18,-15,21,11,-2.12],[2,-18,23,12,-1.13],[24,-10,21,12,-.51],[-17,14,20,11,2.94],[18,17,24,13,.57]]],
      [1, 119, 105, -32, "M-38 6 C-45-1-39-13-30-16 C-29-26-18-30-10-26 C0-36 13-34 19-27 C31-30 44-24 44-15 C53-12 57-1 51 5 C58 17 47 25 38 24 C32 34 19 38 9 30 C0 37-13 35-20 26 C-30 29-39 19-38 6Z",
        [[-24,-15,22,12,-2.41],[-7,-19,22,12,-1.76],[13,-18,25,13,-.89],[29,-10,19,10,-.38],[-21,11,18,10,2.99],[9,19,21,12,1.03]]],
      [2, 191, 121, -27, "M-42 4 C-48-6-41-17-31-17 C-29-26-18-30-10-24 C-1-33 11-33 17-26 C27-29 39-23 39-14 C48-9 48 1 42 8 C47 17 37 27 27 25 C20 33 8 32 0 27 C-9 36-22 30-27 23 C-38 24-44 15-42 4Z",
        [[-22,-13,21,12,-2.38],[-3,-17,23,13,-1.29],[15,-17,23,12,-.73],[26,-5,21,11,-.24],[17,16,22,12,.65],[-19,19,21,12,1.72]]]
    ].map(([branch, x, y, top, d, leaves]) => ({ branch, x, y, top, edge: path(d), leaves }));

    const leaf = path("M0 0 C4-2 7-7 11-7 L13-8 14-7 Q18-8 20-6 L22-6 23-4 Q26-3 28-2 C25 0 25 2 23 2 L22 4 20 4 Q17 7 14 6 L12 7 Q5 6 0 0Z");
    const leafFold = path("M0 0 C8 1 18-2 28-2 C23 2 21 4 17 5 C9 10 4 4 0 0Z");
    const leafVeins = path("M1 0 Q14 1 26-2 M7 0 Q8-3 12-5 M12 0 Q15-4 18-5 M18-1 L22-4 M9 0 Q11 3 15 4 M15 0 L21 2");
    const leafRim = path("M4-3 Q8-7 12-7 M15-7 Q20-7 23-4");
    const apple = path("M0-12 C-5-13-9-17-14-12 C-21-5-16 6-12 12 C-8 18-4 17 0 16 C5 18 9 17 13 12 C19 4 20-8 14-12 C8-17 5-13 0-12Z");
    const appleDimple = path("M-9-12 Q-4-10 0-11 Q4-11 10-13 Q6-8 0-8 Q-5-8-9-12Z");
    const appleGlint = path("M-13-6 C-12-11-7-12-4-9 C-9-9-11-5-12-2 Q-14-2-13-6Z");
    const appleRim = path("M15 3 C14 10 9 15 5 15");
    const stem = path("M0-10 Q-1-16 3-23");
    const petal = path("M0 2 C-4-1-6-6-8-11 C-10-16-7-21-3-20 C-1-20 0-18 2-20 C7-22 11-16 9-11 C8-5 4-1 0 2Z");
    const petalFold = path("M0 1 C3-5 7-12 7-17 Q10-14 8-10 Q5-3 0 1Z");
    const petalVeins = path("M0-2 Q-4-9-4-15 M1-3 Q0-11 2-15 M2-3 Q5-8 6-12");
    const bud = path("M0 4 C-5 1-8-5-4-10 C-1-14 5-13 7-8 C8-3 4 2 0 4Z");
    const dropShape = path("M0-4 C1-2 3 0 3 2 C3 5-3 5-3 2 C-3 0-1-2 0-4Z");
    const pip = path("M106 205 C103 195 110 185 123 181 C129 179 138 176 141 180 C149 190 146 207 137 213 C125 220 111 217 106 205Z");
    const pipSeam = path("M140 181 Q133 188 125 190 Q116 198 117 211");
    const rootPaths = [
      "M124 208 C119 214 112 211 106 217 Q100 222 89 222",
      "M129 211 C138 220 145 214 153 219 Q160 224 170 223",
      "M125 212 Q123 220 114 223",
      "M137 214 Q140 221 149 223",
      "M106 217 Q100 216 97 218 M154 220 Q158 217 164 219"
    ].map(path);
    const sites = [
      [1,128,56,.84,-.16], [0,53,90,.75,-.21], [2,178,76,.78,.17],
      [3,45,119,.85,-.21], [3,80,135,1.01,.12], [4,109,100,.93,-.12],
      [4,147,117,.99,.19], [5,194,108,.83,.16], [5,179,145,1.08,-.12],
      [5,215,130,.68,.15]
    ];

    return function draw(c, env = {}, r = {}, a = {}) {
      const t = finite(r.time, 0);
      const phase = clamp(finite(r.phase, 1));
      const stage = r.stage || "fruit";
      const action = r.action || "idle";
      const dt = Math.max(0, Math.min(.1, finite(a.dt, 1 / 60)));
      const memory = a.state && (a.state.appleTree ||= {});
      const near = (env.kakaPresent && finite(env.kakaDistance, Infinity) < 90) || env.hover;
      function signal(key, target, speed) {
        if (!memory) return target;
        const old = finite(memory[key], target);
        return memory[key] = lerp(old, target, 1 - Math.exp(-dt * speed));
      }
      const night = signal("night", +!!env.night, 3);
      const wet = signal("wet", +(env.rain === true || env.sky === "rain"), 4);
      const snow = signal("snow", +(env.snow === true || env.sky === "snow"), 2);
      const sun = signal("sun", +(env.sun === true || env.sky === "sun" || !env.sky), 4) * (1 - night);
      const regard = signal("regard", +!!near, 4);
      const wind = signal("wind", clamp(finite(env.wind, 0)), 4);
      const bloom = signal("bloom", +(action === "bloom"), 4);
      const dropping = signal("drop", +(action === "drop"), 6);
      if (memory && (memory.action !== action || t < memory.start)) {
        memory.action = action;
        if (action === "drop" || !Number.isFinite(memory.start) || t < memory.start) memory.start = t;
      }
      const elapsed = memory ? Math.max(0, t - finite(memory.start, t)) : (t % 3 + 3) % 3;
      const release = clamp((elapsed - .16) / 1.1);
      const wave = t % 12 * tau / 12;
      const gust = .59 * Math.sin(wave * 3) + .28 * Math.sin(wave * 5 - .7) + .13 * Math.sin(wave * 11 + .8);
      const juvenile = stage === "sprout" ? smooth(.06, .98, phase) : 1;
      const seedling = stage === "root" ? 1 : stage === "sprout" ? 1 - smooth(.10, .58, phase) : 0;
      const tree = stage === "root" ? 0 : stage === "sprout" ? smooth(0, .40, phase) : 1;
      const dry = stage === "wilt" ? smooth(.02, .94, phase) : +(stage === "fall");
      const ripe = stage === "fruit" ? smooth(.05, .89, phase) : (stage === "wilt" || stage === "fall" ? 1 : 0);
      const weight = clamp(finite(r.growth, 1));
      const size = lerp(.38, .978 + weight * .022, juvenile);
      const sag = (ripe * .05 + snow * .058 + dry * .046) * juvenile;
      const recoil = dropping * Math.sin(23 * Math.max(0, elapsed - .15)) * Math.exp(-5 * Math.max(0, elapsed - .15));
      const angles = boughs.map(({ side }, i) => side * sag
        + (.009 + .040 * wind) * (.66 * Math.sin(wave * 3 - i * .77) + .34 * gust)
        + recoil * (i === 2 ? .047 : .013));

      function gradient(x1, y1, x2, y2, ...colors) {
        const g = c.createLinearGradient(x1, y1, x2, y2);
        colors.forEach((color, i) => g.addColorStop(i / (colors.length - 1), color));
        return g;
      }
      function radial(x, y, radius, ...colors) {
        const g = c.createRadialGradient(x, y, 0, x, y, radius);
        colors.forEach((color, i) => g.addColorStop(i / (colors.length - 1), color));
        return g;
      }
      function paint(p, fill, stroke, width = 1, rule = "nonzero") {
        if (fill) {
          c.fillStyle = fill;
          c.fill(p, rule);
        }
        if (stroke) {
          c.strokeStyle = stroke;
          c.lineWidth = width;
          c.stroke(p);
        }
      }
      function dot(x, y, rx, ry, color, angle = 0) {
        const p = new Path2D();
        p.ellipse(x, y, rx, ry, angle, 0, tau);
        paint(p, color);
      }
      function at(x, y, angle, sx, sy, fn) {
        c.save();
        c.translate(x, y);
        c.rotate(angle);
        c.scale(sx, sy);
        fn();
        c.restore();
      }
      function alpha(amount, fn) {
        if (amount <= .002) return;
        c.save();
        c.globalAlpha *= clamp(amount);
        fn();
        c.restore();
      }
      function branch(i, fn) {
        const b = boughs[i];
        const scale = i === 1 ? lerp(.77, 1, juvenile) : lerp(.42, 1, juvenile);
        at(b.x, b.y, angles[i], scale, scale, () => {
          c.translate(-b.x, -b.y);
          fn();
        });
      }
      function water(x, y, size, angle, opacity) {
        alpha(opacity, () => at(x, y, angle, size, size, () => {
          paint(dropShape, gradient(-2,-3,2,4,"#c4f7ef80","#7bb8c346","#173f62ab"), "#dbffff83", .41);
          dot(-.9, .1, .54, 1.03, "#effff9da", -.23);
          dot(.9, 2.7, .66, .42, "#bffceac4");
        }));
      }
      function blade(x, y, l, w, angle, shade, old, seed, bead = false) {
        at(x, y, angle, l / 28, w / 15, () => {
          const light = old > .5 ? "#d0a45e" : shade ? "#9abe5b" : "#c4d981";
          const middle = old > .5 ? "#a6673e" : shade ? "#528c55" : "#659f57";
          const edge = old > .5 ? "#633e38" : "#204b42";
          paint(leaf, gradient(1,-8,19,7,mix(light,"#365b65",night),mix(middle,"#21444b",night),mix(edge,"#152e3e",night)), edge, .72);
          paint(leafFold, gradient(3,0,14,7,"#15433339","#234a4040","#112e3d99"));
          paint(leafVeins, null, old > .5 ? "#ffd68a9b" : "#e3edac8a", .62);
          paint(leafRim, null, "#f2fcb9aa", .79);
          dot(11, -3, 1.1, .48, "#f0f5ba61", -.35);
          if (bead && wet > .01) {
            const u = ((t / 1.9 + grain(seed)) % 1 + 1) % 1;
            water(lerp(6, 30, u * u), lerp(-2.8, 1.5, u), lerp(.5, .69, u), .6, wet * smooth(0,.17,u) * (1 - smooth(.85,1,u)));
          }
        });
      }

      function drawCrown(o, i) {
        const loss = stage === "fall" ? smooth(.05 + i * .026, .71 + i * .026, phase) : 0;
        const leafiness = juvenile * (1 - .24 * dry) * (1 - loss);
        if (leafiness < .011) return;
        const autumn = dry * .88;
        const top = mix(i < 3 ? "#8db960" : "#a3c669", "#bc8a4f", autumn);
        const mid = mix(i < 3 ? "#397d59" : "#559451", "#8f633e", autumn);
        const low = mix("#204c48", "#553c39", autumn);
        const settle = .018 * Math.sin(wave * 7 + i) * (1 + wind);
        branch(o.branch, () => alpha(smooth(0,.45,leafiness), () => {
          const s = lerp(.35, 1, leafiness);
          at(o.x, o.y + 2.4 * dry, settle, s, s * (1 - .08 * dry), () => {
            paint(o.edge, gradient(-21,-32,12,29,top,mid,low), "#234d44", 1.7);
            c.save();
            c.clip(o.edge);
            paint(o.edge, radial(-13,-22,49,"#eff8a26b","#aada691e","#b5ed7900"));
            alpha(sun * .7, () => paint(o.edge, radial(-23,-19,39,"#fff7be7c","#fff3a800")));
            paint(o.edge, gradient(-5,-22,12,32,"#141c4900","#17405230","#102d43a8"));
            alpha(night, () => paint(o.edge, gradient(0,-34,13,29,"#214b758e","#132a4ab4")));
            alpha(wet * .55, () => paint(o.edge, gradient(-16,-28,6,29,"#9cdace7a","#071f34a1")));
            for (let j = 0; j < 13; j++) {
              const k = 46 * i + j;
              const x = grain(k) * 78 - 39;
              const y = grain(k + 611) * 56 - 29;
              const p = new Path2D();
              p.moveTo(x - 5, y + 2);
              p.bezierCurveTo(x - 1, y - 5, x + 5, y - 5, x + 10, y - 2);
              p.bezierCurveTo(x + 6, y - 2, x + 2, y, x - 5, y + 2);
              paint(p, j % 3 ? "#c8e2a42b" : "#112f423c");
              dot(x + 2, y - 4, .7, .37, "#e6e5b438", -.25);
            }
            c.restore();
            o.leaves.forEach(([x,y,l,w,angle], j) => {
              const curl = wind * Math.sin(wave * 9 - i * .61 - j * .63) * .065;
              blade(x,y,l,w * (1 - .27 * dry),angle + curl + dry * .21, j % 3, dry, i * 11 + j, j === 1 || j === 4);
            });
            alpha(snow * .93, () => {
              const h = o.top;
              const cap = path(`M-56 -48 H46 L41 ${h+12} Q34 ${h+21} 25 ${h+15} Q19 ${h+13} 12 ${h+22} Q8 ${h+28} 1 ${h+23} Q-5 ${h+17} -13 ${h+24} Q-21 ${h+29} -28 ${h+22} Q-36 ${h+26} -49 ${h+20}Z`);
              c.save();
              c.clip(o.edge);
              paint(cap, gradient(-6,h,0,h+26,mix("#fffdf0","#789dbd",night),mix("#e4f2f3","#547b9b",night),mix("#9fc5d4","#395976",night)));
              c.restore();
            });
          });
        }));
      }

      function blossom(open, id) {
        const disk = .24 + .76 * open;
        dot(1, 3, 13 * disk, 9 * disk, "#22384856", .08);
        at(0, 0, -.19 + id * .38, 1, .86, () => {
          for (let j = 0; j < 5; j++) {
            const v = grain(id * 6 + j);
            at(0, 0, j * tau / 5 + .14 * v, .78 + .18 * v, disk * (.87 + .15 * v), () => {
              paint(petal, gradient(-5,-19,4,3,mix("#fff9e9","#ffddba",night),mix("#f9d4de","#ce91af",night),mix("#b96184","#783f76",night)), "#824f6b8c", .75);
              paint(petalFold, gradient(6,-16,1,1,"#fff8f180","#b752884b"));
              paint(petalVeins, null, "#fff4e67a", .58);
            });
          }
          dot(0, .5, 5.25, 4.7, radial(-1,-1,7,"#fff3a1","#d9a457","#85455c"));
          const threads = new Path2D();
          const pollen = new Path2D();
          for (let j = 0; j < 10; j++) {
            const angle = j * tau / 10 + .23;
            const d = (3.7 + 2.7 * grain(80 + id * 11 + j)) * (.73 + .27 * open);
            const x = Math.cos(angle) * d, y = Math.sin(angle) * d;
            threads.moveTo(x * .28, y * .28);
            threads.quadraticCurveTo(x * .58 - .8, y * .6, x, y);
            pollen.moveTo(x + .85, y);
            pollen.ellipse(x, y, .85, .58, angle, 0, tau);
          }
          paint(threads, null, "#794952", .62);
          paint(pollen, mix("#ffdf8e","#ffe8a8",night));
          dot(-.4, .3, 1.25, 1.07, "#d4e3a5");
        });
      }

      function pome(maturity, old, id, attached) {
        const red = smooth(.08,.88,maturity);
        if (attached) {
          paint(stem, null, "#453c36", 2.5);
          paint(stem, null, "#b5ab6b", .79);
          blade(2,-19,13,6,-.64 + .26 * old,1,old,id);
          dot(2,0,17,16,"#18353d3d");
        }
        const blush = mix("#b5cf73", "#ff9b69", red);
        const skin = mix("#619245", "#dd4b49", red);
        const shade = mix("#335c47", "#7e294b", red);
        paint(apple, gradient(-12,-13,12,19,blush,skin,mix(shade,"#553343",night * .68)), "#572d42", 1.1);
        c.save();
        c.clip(apple);
        paint(apple, radial(-8,-8,27,"#fff3bfa1","#ff825b36","#6b234100"));
        paint(apple, gradient(8,-12,-2,16,"#652d4f00","#69174436","#3b1d4a82"));
        alpha(night * .85, () => paint(apple, radial(-3,-5,29,"#ffd08ca9","#ff803c42","#9b3a2600")));
        alpha(old * .63, () => paint(apple, gradient(-4,-12,8,15,"#c68f4f66","#5c382e7b")));
        for (let j = 0; j < 16; j++) {
          const k = 19 * id + j;
          dot(grain(k + 233) * 31 - 16, grain(k + 533) * 28 - 13, .38 + grain(k) * .41, .38, j % 3 ? "#ffe4ad87" : "#873b4e6b", -.48);
        }
        c.restore();
        paint(appleDimple, "#6530328f");
        alpha(.53 + .33 * sun + .14 * wet, () => paint(appleGlint, "#fff3cdb9"));
        paint(appleRim, null, "#ffa899a2", .91);
        if (attached && wet > .02) {
          const u = ((t * .62 + grain(id + 34)) % 1 + 1) % 1;
          water(lerp(10,13,u), lerp(-8,10,u*u), .44, -.14, wet * Math.sin(Math.PI * u));
        }
      }

      function drawSeed() {
        const up = stage === "root" ? phase : 1;
        const shoot = smooth(.27,1,up);
        alpha(seedling, () => {
          at(126,223,0,lerp(.49,1,up),lerp(.56,1,up), () => {
            c.translate(-126,-223);
            rootPaths.forEach((p,j) => {
              paint(p,null,"#47383a",j < 2 ? 3.7 : 2);
              paint(p,null,j < 2 ? "#bb946b" : "#d2ae7d",j < 2 ? 2.1 : 1.1);
            });
          });
          alpha(shoot, () => at(127,190,0,1,lerp(.09,1,shoot), () => {
            const bend = .8 + wind * gust * 2;
            const stemPath = path(`M0 1 C-6 -13 ${5+bend} -21 ${bend-1} -39`);
            paint(stemPath,null,"#33594a",4.2);
            paint(stemPath,null,"#b8cb81",1.7);
            blade(bend-1,-36,24,13,-2.6+gust*.09,0,0,14,true);
            blade(bend-1,-39,21,11,-.83+gust*.12,1,0,15);
          }));
          paint(pip,gradient(110,181,142,216,mix("#f4cd8e","#a18677",night),"#ae6849","#522f3c"),"#4a3136",1.45);
          paint(pipSeam,null,"#f1c58cae",1.34);
          paint(path("M117 185 C115 190 107 194 109 202 Q110 190 117 185Z"),"#ffe3a38e");
          dot(121,205,5,2.3,"#ad684c62",.12);
        });
      }

      function drawSites() {
        sites.forEach(([b,x,y,s,angle], i) => branch(crowns[b].branch, () => {
          const pulse = Math.sin(wave * 7 - i * .73);
          const sway = angle + pulse * (.035 + .055 * wind);
          const opening = stage === "flower" ? smooth(.037 * (i % 5), .68 + .024 * (i % 5), phase) : 1;
          const flowers = stage === "flower" ? 1 : stage === "fruit" ? 1-smooth(.03,.44,phase+i*.008) : 0;
          const open = clamp(opening * (.91 + .09 * bloom) + .17 * bloom);
          const survivor = i === 4 || i === 8;
          const off = stage === "fall" ? clamp((phase - (i === 4 ? .10 : .31)) / .51) : i === 8 ? release * smooth(.035,.25,dropping) : 0;
          const color = Math.max(.12, ripe - .12 * grain(i));
          const fruit = stage === "fruit" ? smooth(.035 + i*.007,.61,phase)
            : stage === "wilt" ? (survivor ? 1 : 1-smooth(.15+i*.022,.83,phase))
            : stage === "fall" && survivor ? 1 : 0;
          const body = s * lerp(.41,1,color) * (1 - .18 * dry) * lerp(.92,1,weight);
          alpha(flowers, () => at(x,y-3,sway,s,s,() => {
            alpha(night * (.62 + .16 * regard), () => dot(0,0,25,23,radial(0,0,25,"#ffbf726b","#ffb46729","#ffb46700")));
            alpha(1 - smooth(.04,.41,open), () => paint(bud,gradient(-4,-11,5,4,"#ffe1df","#db839e","#6d4869"),"#684859",.8));
            alpha(smooth(.02,.38,open), () => blossom(open,i));
          }));
          alpha(fruit * (1 - smooth(.73,1,off)), () => {
            const side = i % 2 ? 1 : -1;
            const fx = x + (side * 14 + gust * 8) * off * off;
            const fy = lerp(y,207,Math.pow(off,1.64));
            at(fx,fy-14*body,sway + side * off * 2.7,body,body,() => {
              c.translate(0,14);
              alpha(night * (.70 + .16 * regard) * (1-off), () => dot(0,0,28,26,radial(0,-3,28,"#ffba7a69","#fc9b5340","#fc9b5300")));
              pome(color,dry,i,off < .025);
            });
          });
          const shed = stage === "fall" ? clamp((phase - .03 - i*.046) / .53)
            : stage === "flower" && (i === 2 || i === 5 || i === 7) ? clamp(release - i * .015) : 0;
          alpha(smooth(0,.06,shed) * (1 - smooth(.74,1,shed)) * (stage === "fall" ? 1 : dropping), () => {
            const z = i % 2 ? -1 : 1;
            const px = x + z * 12 * Math.sin(shed * 4.5) + wind * shed * 10;
            const py = lerp(y+10,211,Math.pow(shed,1.45));
            if (stage === "fall") blade(px,py,12+i%3*2,6+2*Math.abs(Math.cos(shed*10)),z*shed*7,0,1,i);
            else at(px,py,z*shed*7,.31 + .16 * Math.abs(Math.cos(shed*12)),.39,() => paint(petal,gradient(-4,-16,6,0,"#fff1eb","#dc92ab"),"#b56a885c",.8));
          });
        }));
      }

      c.save();
      c.lineJoin = "round";
      c.lineCap = "round";
      drawSeed();
      alpha(tree, () => {
        c.translate(128,224);
        c.scale(size,size);
        c.transform(1,0,-(.009 + .023 * wind) * gust,1,0,0);
        c.translate(-128,-224);

        crowns.slice(0,3).forEach(drawCrown);
        boughs.forEach((b,i) => branch(i, () => {
          paint(b.twigs,null,mix("#594238","#303443",night),2.6);
          paint(b.twigs,null,"#ce9c6c8e",.88);
          paint(b.bark,gradient(106,100,136,177,mix("#bb9366","#695365",night),mix("#8a5e47","#4f424e",night),mix("#57393b","#313144",night)),"#443438",1.25);
          paint(b.seam,null,"#edb88477",1.25);
          alpha(snow * dry, () => paint(b.seam,null,mix("#e9f4f1","#759cba",night),2.25));
        }));
        paint(trunk,gradient(102,174,155,191,mix("#dbad74","#837071",night),mix("#ad7550","#655061",night),mix("#6d473d","#403746",night),mix("#966748","#605066",night)),"#493439",1.22,"evenodd");
        c.save();
        c.clip(trunk,"evenodd");
        paint(trunkLight,gradient(112,182,143,201,"#f8d196c4","#d19a6491","#c1875430"));
        paint(trunk,radial(147,154,25,"#382c406e","#402e4000"),null,1,"evenodd");
        grainLines.forEach((p,j) => paint(p,null,j%3 ? "#603d3c82" : "#ffe2a891",j%3 ? .86 : 1.19));
        for (let i=0; i<37; i++) {
          const x = lerp(109,145,grain(i + 63));
          const y = lerp(150,221,grain(i + 48));
          dot(x,y,.39 + .43 * grain(i),.59 + grain(i),i%2 ? "#ffe0a967" : "#5e3b4358",.24);
        }
        paint(knot,"#633d40","#e4b47a",1);
        paint(knotRing,gradient(122,183,131,191,"#321f32","#a26b55"),"#bf8a63",.67);
        c.restore();
        alpha(regard * smooth(.43,.92,juvenile) * (1-.63*dry), () => {
          const reach = smooth(.10,.87,regard);
          blade(124,191,8+8*reach,7,-2.45-.61*reach+.05*Math.sin(wave*6),0,0,94,true);
          blade(124,191,5+6*reach,5,-1.22+.63*reach,1,0,95);
        });

        crowns.slice(3).forEach((o,i) => drawCrown(o,i+3));
        if (stage === "sprout") {
          alpha(1 - smooth(.47,.90,juvenile), () => {
            branch(1, () => {
              blade(128,88,42,22,-2.10 + wind * gust * .11,0,0,61,true);
              blade(128,88,44,23,-.57 - .12 * bloom,1,0,62,true);
              at(126,70,.13,.69,.69,()=>paint(bud,gradient(-5,-11,6,5,"#efe3b0","#a9bc77","#427955"),"#3f6450",.85));
            });
            branch(0, () => blade(79,127,37,20,-2.68,1,0,63,true));
            branch(2, () => blade(180,134,38,20,-.35,0,0,64,true));
          });
        }
        drawSites();
      });
      c.restore();
    };
  })()
});
