Kaka.define({
  type: "object",
  name: "探矿晶簇",
  use: "harvest",

  draw: (() => {
    // 老矿灯改成了测脉仪。量盘里的釉线沿用了旧矿井的剖面，右边保留了一枚琥珀铅锤。
    const TAU = Math.PI * 2;
    const paths = new Map();
    const path = (d) => {
      if (!paths.has(d)) paths.set(d, new Path2D(d));
      return paths.get(d);
    };
    const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
    const finite = (v, fallback = 0) => Number.isFinite(v) ? v : fallback;
    const fract = (v) => v - Math.floor(v);
    const smooth = (lo, hi, v) => {
      const u = clamp((v - lo) / (hi - lo));
      return u * u * (3 - 2 * u);
    };
    const pulse = (x, a, b, d, e) => smooth(a, b, x) * (1 - smooth(d, e, x));
    const ink = (rgb, opacity) => `rgba(${rgb},${clamp(opacity)})`;

    function linear(c, x, y, ex, ey, ...colors) {
      const g = c.createLinearGradient(x, y, ex, ey);
      colors.forEach((color, i) => g.addColorStop(i / (colors.length - 1), color));
      return g;
    }

    function paint(c, shape, fill, edge, width = 1) {
      const p = typeof shape === "string" ? path(shape) : shape;
      if (fill) {
        c.fillStyle = fill;
        c.fill(p);
      }
      if (edge) {
        c.strokeStyle = edge;
        c.lineWidth = width;
        c.stroke(p);
      }
    }

    function line(c, d, color, width = 1) {
      paint(c, d, null, color, width);
    }

    function oval(c, x, y, rx, ry, fill, edge, width = 1, angle = 0) {
      const p = new Path2D();
      p.ellipse(x, y, rx, ry, angle, 0, TAU);
      paint(c, p, fill, edge, width);
    }

    function clipped(c, shape, draw) {
      c.save();
      c.clip(typeof shape === "string" ? path(shape) : shape);
      draw();
      c.restore();
    }

    function bloom(c, x, y, radius, rgb, amount) {
      const g = c.createRadialGradient(x, y, 0, x, y, radius);
      g.addColorStop(0, ink(rgb, amount));
      g.addColorStop(0.36, ink(rgb, amount * 0.43));
      g.addColorStop(1, ink(rgb, 0));
      c.fillStyle = g;
      c.fillRect(x - radius, y - radius, radius * 2, radius * 2);
    }

    function hash(n) {
      let x = Math.imul(n ^ (n >>> 13), 0x5bd1e995);
      x = Math.imul(x ^ (x >>> 15), 0x27d4eb2d);
      return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
    }

    function grain(x, y, w, h, count, seed, scale) {
      const shadow = new Path2D();
      const light = new Path2D();
      for (let i = 0; i < count; i++) {
        const k = seed + i * 17;
        const px = x + w * hash(k);
        const py = y + h * hash(k + 5);
        const rx = scale * (0.22 + 1.15 * hash(k + 8));
        const ry = rx * (0.3 + 0.34 * hash(k + 13));
        const p = i % 3 ? shadow : light;
        p.moveTo(px + rx * 2, py);
        p.ellipse(px, py, rx, ry, -0.3 + hash(k + 11) * 0.6, 0, TAU);
        p.closePath();
      }
      return [shadow, light];
    }

    const crystals = [
      {
        shell: "M146 149 L150 112 L156 87 L173 65 L189 56 L204 67 L197 91 L186 108 L184 133 L168 156 Z",
        box: [145, 56, 60, 101], pivot: [161, 148], weight: -0.91, delay: 0.09,
        facets: [
          ["M156 87 L173 65 L189 56 L185 77 L166 100 Z", 168, 62, 181, 111,
            "#f6d8ed", "#ba91dc", "#6a58a1"],
          ["M166 100 L185 77 L180 103 L168 139 L160 155 L146 149 L150 112 L156 87 Z",
            160, 85, 182, 148, "#d5c4f9", "#9776ca", "#575c9d", "#303959"],
          ["M189 56 L204 67 L187 84 L185 77 Z", 186, 59, 200, 79,
            "#fbe3f0", "#e0afeb", "#af79bb"],
          ["M185 77 L187 84 L204 67 L197 91 L186 108 L184 133 L168 156 L160 155 L168 139 L180 103 Z",
            198, 73, 173, 148, "#b885c4", "#563e85", "#72559e", "#302747"],
          ["M173 113 L185 101 L181 121 L171 135 L166 147 Z", 173, 108, 179, 147,
            "#c28cc45c", "#5c5adf00"]
        ],
        edges: "M154 94 L173 65 L188 57 M189 58 L185 77 L180 103 M180 106 L168 139",
        cracks: "M159 113 L171 104 L179 105 L185 98 M172 104 L174 96 M159 136 L164 129 L170 127",
        vein: "M156 151 L163 135 L164 124 L175 115 L178 98 L184 84 L189 64 M175 115 L190 105",
        flaw: "M194 91 L197 90 L186 108 L185 115 L182 107 Z",
        cap: "M169 70 Q172 64 177 62 L188 54 Q192 53 196 59 L203 66 Q202 68 198 66 L191 64 L187 68 L181 65 L176 70 Z"
      },
      {
        shell: "M34 86 L49 82 L70 93 L75 109 L105 143 L96 160 L71 161 L57 145 L43 129 L38 112 Z",
        box: [33, 82, 73, 80], pivot: [81, 149], weight: 0.71, delay: 0.035,
        facets: [
          ["M34 86 L49 82 L70 93 L58 105 L46 105 Z", 41, 81, 62, 107,
            "#dfedff", "#7dc9ee", "#7481c9"],
          ["M34 86 L46 105 L56 123 L81 158 L71 161 L57 145 L43 129 L38 112 Z",
            36, 100, 77, 157, "#9cc0ea", "#6179b4", "#42558c", "#233b63"],
          ["M46 105 L58 105 L70 93 L75 109 L105 143 L96 160 L81 158 L56 123 Z",
            51, 106, 92, 155, "#83d4f4", "#378daa", "#5651a4", "#253458"],
          ["M59 113 L69 108 L79 127 L102 145 L91 155 L75 138 Z", 61, 115, 96, 146,
            "#b3f0ffb0", "#9e8ee93d", "#8cecf900"],
          ["M43 123 L51 126 L60 143 L56 142 Z", 45, 120, 61, 145,
            "#283b615e", "#d0bde55e"]
        ],
        edges: "M36 87 L49 83 L62 90 M37 89 L46 105 L56 123 M58 106 L69 94 M57 125 L77 152",
        cracks: "M44 119 L52 119 L61 125 L67 124 L77 132 M61 125 L59 118 M63 144 L71 142 L76 147",
        vein: "M89 153 L75 141 L71 129 L61 123 L55 110 L43 91 M71 129 L76 121",
        flaw: "M40 116 L43 119 L48 119 L44 126 L43 129 Z",
        cap: "M33 85 Q39 81 46 80 Q52 79 57 84 L66 90 Q63 93 58 90 L52 89 L47 93 L42 88 L37 89 Q32 88 33 85 Z"
      },
      {
        shell: "M98 17 L115 23 L143 52 L139 67 L153 141 L129 157 L99 154 L79 140 L85 107 L80 69 L85 53 Z",
        box: [79, 17, 75, 141], pivot: [118, 147], weight: 1, delay: 0,
        facets: [
          ["M98 17 L115 23 L143 52 L117 60 L104 49 Z", 98, 19, 133, 63,
            "#f2eaff", "#a9b7f5", "#7d71c7"],
          ["M98 17 L104 49 L89 76 L80 69 L85 53 Z", 94, 22, 100, 75,
            "#e9f7ff", "#98d7f6", "#6863ae"],
          ["M80 69 L89 76 L96 101 L94 121 L99 154 L79 140 L85 107 Z",
            79, 69, 100, 148, "#86a6e5", "#55599c", "#454583", "#292848"],
          ["M104 49 L117 60 L115 108 L125 154 L99 154 L94 121 L96 101 L89 76 Z",
            96, 54, 121, 154, "#d5e7ff", "#63b8f4", "#6479cf", "#383b8a", "#364164"],
          ["M117 60 L143 52 L139 67 L153 141 L129 157 L125 154 L115 108 Z",
            121, 56, 147, 151, "#a59de3", "#5951aa", "#35296d", "#4f548a"],
          ["M121 73 L139 67 L141 86 L128 104 L117 109 Z", 127, 66, 133, 107,
            "#d7c4fd62", "#7cbcf715", "#38224f28"],
          ["M95 102 L109 85 L112 94 L101 119 L103 138 L98 132 Z",
            99, 94, 109, 136, "#d7f5ff83", "#aee8ff19", "#7ec2e800"],
          ["M121 124 L130 118 L149 120 L153 141 L132 146 Z", 144, 122, 131, 149,
            "#8994ea00", "#b489eb52", "#83b7f87a"]
        ],
        edges: "M86 53 L98 18 L114 24 L137 47 M99 21 L104 49 L89 76 L95 96 M105 50 L117 60 L140 53 M117 62 L115 97 M116 111 L124 148",
        cracks: "M84 94 L94 98 L102 94 L107 96 L114 89 L128 85 L138 75 M103 94 L101 86 L108 76 M115 130 L129 124 L134 114 L145 109 M129 124 L137 127 M94 134 L85 129",
        vein: "M125 146 L117 134 L117 119 L105 107 L107 91 L101 76 L106 60 L101 45 L100 23 M105 107 L98 117 L89 118 M107 91 L121 79 L128 76",
        flaw: "M138 91 L143 89 L148 114 L143 110 L140 104 L135 102 Z M81 97 L89 102 L85 108 L80 122 L83 108 Z",
        cap: "M85 49 Q89 35 96 20 Q98 14 103 17 L114 21 Q122 26 125 33 Q119 32 115 29 L109 28 L105 33 L102 27 L98 30 L94 41 L90 43 L88 50 Z"
      },
      {
        shell: "M87 120 L95 98 L111 105 L116 122 L134 148 L120 165 L98 161 L91 145 Z",
        box: [86, 98, 49, 68], pivot: [109, 155], weight: -0.47, delay: 0.14,
        facets: [
          ["M87 120 L95 98 L111 105 L103 124 L93 129 Z", 94, 102, 105, 131,
            "#e4dafa", "#9aa9ee", "#7861b0"],
          ["M93 129 L103 124 L111 105 L116 122 L134 148 L120 165 L107 153 Z",
            102, 119, 125, 162, "#c2a4ec", "#9560b1", "#534580", "#333253"],
          ["M87 120 L93 129 L107 153 L120 165 L98 161 L91 145 Z", 88, 122, 113, 161,
            "#7c99d2", "#595795", "#2d385f"],
          ["M105 134 L115 127 L126 143 L115 144 Z", 108, 132, 125, 143,
            "#f1caf67d", "#9e8be300"]
        ],
        edges: "M88 119 L95 99 L109 105 M110 107 L103 124 L95 128 M104 126 L112 142",
        cracks: "M92 138 L99 138 L108 135 L116 135 L120 131 M108 135 L110 130",
        vein: "M118 158 L111 146 L111 138 L102 128 L100 118 L96 105",
        flaw: "M126 136 L132 145 L127 146 L123 140 Z",
        cap: "M91 108 Q93 97 96 97 Q103 97 111 104 L114 108 Q110 109 106 106 L102 107 L98 103 L95 108 Z"
      }
    ];

    crystals.forEach((shard, i) => {
      const [x, y, w, h] = shard.box;
      shard.grain = grain(x, y, w, h, 91, 400 + 211 * i, 0.86);
      shard.bands = new Path2D();
      for (let b = 0; b < 12; b++) {
        const by = y + h * (0.3 + 0.059 * b);
        const bx = x + w * hash(528 + 31 * i + 17 * b) * 0.77;
        const length = 7 + hash(235 + i + 19 * b) * 23;
        shard.bands.moveTo(bx, by);
        shard.bands.quadraticCurveTo(bx + length * 0.43, by - length * 0.22, bx + length, by - length * 0.62);
      }
    });

    const hull = "M26 174 Q26 165 41 158 L65 147 Q76 142 90 141 L150 135 Q170 135 192 144 L214 153 Q226 158 229 168 L230 188 Q229 201 213 207 L185 214 Q127 221 63 215 L45 211 Q28 207 27 192 Z";
    const deck = "M26 174 Q26 165 41 158 L65 147 Q76 142 90 141 L150 135 Q170 135 192 144 L214 153 Q226 158 229 168 Q231 176 213 183 L192 188 Q130 200 69 190 Q39 186 26 177 Z";
    const enamel = "M32 183 Q50 191 70 194 Q122 203 186 192 L216 185 Q222 183 226 180 L226 190 Q223 198 210 202 L184 208 Q124 217 63 210 L46 207 Q34 203 33 195 Z";
    const matrix = "M43 163 L50 147 L63 144 L75 132 L94 136 L113 130 L134 130 L146 133 L157 126 L177 132 L188 145 L201 151 L199 164 L176 176 L144 184 L93 182 L62 174 Z";
    const rockLip = "M43 163 L61 157 L76 161 L91 153 L105 161 L122 154 L138 162 L156 154 L171 156 L186 146 L201 151 L199 164 L176 176 L144 184 L93 182 L62 174 Z";
    const brassGrain = grain(26, 144, 205, 74, 420, 4903, 1.2);
    const rockGrain = grain(43, 129, 158, 53, 234, 3601, 1.35);

    function screw(c, x, y, r, angle) {
      c.save();
      c.translate(x, y);
      c.rotate(angle);
      oval(c, 0, 0.8, r + 1.1, r + 0.8, "#281c22a0");
      oval(c, 0, 0, r, r, linear(c, 0, -r, 0, r, "#fff1b1", "#c89156", "#70422e"), "#4d322b", 0.75);
      line(c, `M${0} ${0}`, "#00000000", 1);
      const slot = new Path2D();
      slot.moveTo(-r * 0.53, -0.27);
      slot.lineTo(r * 0.53, -0.27);
      line(c, slot, "#4c3231", 0.94);
      slot.moveTo(-r * 0.42, 0.54);
      slot.lineTo(r * 0.43, 0.54);
      const gleam = new Path2D();
      gleam.arc(0, 0, r * 0.76, 3.64, 5.15);
      line(c, gleam, "#ffe8b5a0", 0.58);
      c.restore();
    }

    function drawBase(c, s) {
      const sole = linear(c, 0, 197, 0, 224, "#684732", "#bf884e", "#553431", "#3c292e");
      paint(c, "M41 198 L71 201 L71 212 Q70 221 63 223 L44 223 Q38 222 37 218 L38 207 Z",
        sole, "#332730", 1.65);
      paint(c, "M180 203 L211 196 L213 211 Q211 220 204 223 L183 223 Q178 222 178 218 Z",
        sole, "#332730", 1.65);
      line(c, "M40 215 Q45 220 63 218 M181 215 Q188 219 205 215", "#e7b77578", 1.1);

      paint(c, hull, linear(c, 0, 158, 5, 222, "#f9d694", "#d79a57", "#8e593d", "#bc804f", "#4b2c30"), "#352934", 2.2);
      paint(c, enamel, linear(c, 32, 180, 47, 221, "#182c37", "#275153", "#45706a", "#292e3a"), "#5a382c", 1.05);
      clipped(c, enamel, () => {
        bloom(c, 62, 193, 61, "129,200,178", 0.22 * (1 - 0.5 * s.night));
        line(c, "M37 191 Q94 213 181 200 L222 190 M37 194 Q94 216 181 203 L220 193", "#9ab5a45e", 0.75);
        const flutes = new Path2D();
        for (let i = 0; i < 19; i++) {
          const x = 43 + i * 3.25;
          const y = 196 + 0.16 * (x - 43) - 0.0012 * (x - 43) ** 2;
          flutes.moveTo(x, y);
          flutes.quadraticCurveTo(x - 1.4, y + 2.15, x + 0.2, y + 5.7);
        }
        line(c, flutes, "#b2cdb548", 0.85);
      });

      paint(c, deck, linear(c, 25, 145, 212, 201, "#f5d693", "#dcb070", "#ae753f", "#cb9b61", "#855139"), "#674032", 1.35);
      line(c, "M28 174 Q32 181 60 186 Q113 199 187 185 L214 179 Q224 175 227 169",
        linear(c, 26, 174, 228, 176, "#bc875b", "#ffebaf", "#d5a369", "#ffe2a6", "#9a5e3d"), 2.15);
      line(c, "M35 164 L70 150 Q90 145 108 144 M191 148 L212 156 Q222 160 225 166", "#ffe5ae9a", 1.15);
      line(c, "M34 201 Q38 207 58 211 Q116 222 186 211 L213 205", "#f2b97995", 1.05);
      clipped(c, hull, () => {
        paint(c, brassGrain[0], ink("57,33,37", 0.15 + s.age * 0.19));
        paint(c, brassGrain[1], ink("255,235,182", 0.23 - 0.08 * s.age));
        c.save();
        c.globalAlpha *= s.age;
        paint(c, "M28 174 Q44 168 51 170 L61 177 L78 177 L86 184 L71 188 L56 185 L45 185 L34 181 Z M183 153 L195 154 L205 162 L221 164 L228 171 L214 171 L205 166 L195 166 Z", "#4f715f69");
        paint(c, "M29 192 Q34 200 44 202 L60 207 L74 205 L88 210 L100 211 L92 216 L65 215 L43 210 L30 204 Z M191 204 L202 198 L214 200 L223 192 L227 197 L214 207 L196 211 Z", "#34574e9e");
        bloom(c, 48, 206, 22, "74,127,105", 0.54);
        line(c, "M36 198 L39 200 L47 202 M49 207 L55 208 M70 212 L85 212 L89 214 M192 208 L205 205 M213 181 L219 178 M51 163 L58 160 L65 160",
          "#f1c48791", 0.95);
        line(c, "M36 199 L39 201 L47 203 M70 213 L85 213 L89 215 M51 164 L58 161 L65 161",
          "#45332eb2", 0.8);
        c.restore();
        c.fillStyle = ink("33,38,67", 0.23 * s.night + 0.083 * s.wet);
        c.fillRect(24, 134, 209, 88);
        bloom(c, 190, 175, 38, "255,161,63", s.warm * 0.43);
        bloom(c, 97, 172, 32, "126,199,255", s.charge * 0.17);
      });
      clipped(c, deck, () => {
        oval(c, 123, 163, 82, 17,
          linear(c, 0, 151, 4, 181, "#3726340a", "#33212ccb", "#62403234"), null, 1, 0.01);
        line(c, "M29 174 Q45 184 73 187 M181 185 L215 177 Q224 173 225 169",
          ink("230,251,255", 0.53 * s.wet), 1.75);
      });
      screw(c, 45, 171.7, 3.65, -0.32);
      screw(c, 217, 168.8, 3.45, 0.38);
      screw(c, 52, 204, 2.8, 0.45);
      screw(c, 206, 199, 2.6, -0.56);
    }

    function drawRock(c, s, front) {
      const shape = front ? rockLip : matrix;
      paint(c, shape,
        linear(c, 55, 135, 127, 181, "#838194", "#585368", "#36394e", "#4e4655", "#26283d"), "#302a3f", 1.45);
      clipped(c, shape, () => {
        paint(c, "M49 149 L75 132 L94 136 L101 147 L84 154 L68 150 L61 157 L43 163 Z M105 141 L114 129 L133 128 L148 138 L139 151 L118 151 Z M150 137 L157 126 L177 132 L189 146 L171 156 L156 151 Z", "#aaa1a670");
        paint(c, "M43 163 L61 157 L76 161 L91 153 L105 161 L95 171 L83 171 L74 167 L61 169 Z M105 161 L122 154 L138 162 L156 154 L170 157 L151 170 L132 174 L127 167 Z M171 156 L186 146 L201 151 L191 160 L179 165 Z", "#aba3b367");
        paint(c, "M48 167 L66 166 L80 177 L98 172 L114 177 L128 174 L145 179 L165 169 L180 169 L173 179 L144 184 L94 183 L62 175 Z", "#23273f86");
        line(c, "M53 151 L62 148 L74 149 L87 140 M44 163 L61 157 L68 159 M76 162 L90 154 L101 159 M104 165 L118 158 L126 157 L136 163 M140 168 L151 162 L169 157 M174 154 L186 147 L196 151", "#ddd1da66", 1.12);
        line(c, "M53 159 L68 156 L77 158 L87 153 L97 155 M78 172 L89 169 L100 170 L109 166 M161 174 L164 167 L174 162 L183 162 L193 156", "#b391b07a", 0.8);
        line(c, "M60 166 L69 172 M88 159 L85 165 L90 169 M126 157 L127 166 L133 169 M165 158 L160 163 L161 167 M185 152 L188 157", "#26263aa8", 1);
        paint(c, rockGrain[0], ink("23,24,46", 0.31 + 0.17 * s.wet));
        paint(c, rockGrain[1], ink("219,207,236", 0.22));
        if (front) {
          paint(c, "M69 162 L74 157 L81 160 L79 166 L74 169 Z", "#7779af", "#3d3d63", 0.7);
          paint(c, "M69 162 L74 157 L81 160 L74 163 Z", "#c5caed");
          paint(c, "M165 162 L169 157 L177 157 L172 165 L166 167 Z", "#635c88", "#363049", 0.7);
          paint(c, "M165 162 L169 157 L177 157 L171 161 Z", "#cab1d1");
        }
        bloom(c, 114, 148, 38, "151,163,253", 0.13 + s.charge * 0.24);
        bloom(c, 195, 150, 26, "255,175,91", s.warm * 0.38);
      });
    }

    function drawShard(c, s, shard) {
      const [x, y, w, h] = shard.box;
      const [px, py] = shard.pivot;
      const beat = s.angle - 0.45 - TAU * shard.delay;
      const flex = shard.weight * (
        0.004 * Math.sin(s.angle) +
        s.drive * (0.027 * Math.sin(beat) + 0.009 * Math.sin(2 * beat)) +
        0.008 * s.wind * Math.sin(s.angle + shard.weight)
      );
      c.save();
      c.translate(px, py - s.drive * (1.1 + 1.65 * s.lift) * Math.abs(shard.weight));
      c.rotate(flex * (1 - 0.34 * s.snow));
      c.translate(-px, -py);

      paint(c, shard.shell, "#383856", "#272739", 2.5);
      clipped(c, shard.shell, () => {
        for (const [d, x0, y0, x1, y1, ...colors] of shard.facets) {
          paint(c, d, linear(c, x0, y0, x1, y1, ...colors));
        }
        bloom(c, x + w * 0.42, y + h * 0.52, w * 0.62, "116,194,255", 0.14 + s.sun * 0.13);
        line(c, shard.bands, ink("212,227,255", 0.16 + s.age * 0.12), 0.6);
        paint(c, shard.grain[0], ink("33,29,77", 0.13 + s.age * 0.15));
        paint(c, shard.grain[1], ink("241,235,255", 0.28 + s.age * 0.06));
        line(c, shard.cracks, ink("39,28,75", 0.24 + s.age * 0.28), 1.5);
        line(c, shard.cracks, linear(c, x, y, x + w, y + h, "#977cb326", "#e6e4fc63", "#5ebae47f", "#dcbcd159"), 0.56);
        paint(c, shard.flaw, linear(c, x, y + h * 0.46, x + w, y + h * 0.83,
          ink("200,205,221", s.age * 0.46), ink("95,107,134", s.age * 0.77), ink("208,188,205", s.age * 0.62)));
        bloom(c, x + w * 0.25, y + h * 0.82, w * 0.8, "186,181,219", 0.21 * s.age);
        c.fillStyle = ink("32,32,66", s.night * 0.31 + s.wet * 0.16);
        c.fillRect(x, y, w, h);
        bloom(c, x + w * 0.68, y + h * 0.91, h * 0.51, "158,169,255", s.charge * 0.48);
        bloom(c, x + w + 7, y + h, w * 0.78, "255,180,102", s.warm * 0.47);

        const start = 0.22 + shard.delay;
        const travel = smooth(start, 0.76 + shard.delay, s.cycle);
        const streak = s.drive * pulse(s.cycle, start, start + 0.12, 0.72 + shard.delay, 0.85 + shard.delay);
        const head = y + h * (1.03 - 1.13 * travel);
        const ribbon = linear(c, x, head - 11, x + 4, head + 27,
          "#bafaff00", ink("152,222,255", streak * 0.1), ink("196,255,251", streak * 0.45),
          ink("143,153,255", streak * 0.16), "#a07dff00");
        c.fillStyle = ribbon;
        c.fillRect(x, head - 11, w, 38);
        line(c, shard.vein, ink("162,208,255", 0.18 + s.approach * 0.21), 1);
        line(c, shard.vein, ribbon, 5);
        line(c, shard.vein, linear(c, 0, head - 8, 0, head + 15,
          "#d5faff00", ink("222,255,243", streak * 0.97), "#bdfaff00"), 1.22);
        line(c, shard.edges, linear(c, x + 2, y, x + w, y + h,
          ink("241,247,255", 0.8 + 0.2 * s.sun),
          ink("179,215,255", 0.53 + s.wet * 0.35),
          ink("211,187,255", 0.27 + s.charge * 0.25)), 1.3);

        if (s.wet > 0.003) {
          for (let i = 0; i < 4; i++) {
            const u = fract(s.cycle + i * 0.238 + shard.delay);
            const v = u * u;
            const dx = x + w * (0.18 + 0.17 * i + 0.08 * v);
            const dy = y + h * (0.28 + 0.65 * v);
            const a = s.wet * pulse(u, 0, 0.13, 0.84, 1);
            oval(c, dx + 0.34, dy + 0.88, 1.2, 3.1, ink("23,48,77", a * 0.55), null, 1, -0.13);
            oval(c, dx, dy, 0.8, 2.15, ink("164,228,251", a * 0.43), null, 1, -0.13);
            oval(c, dx - 0.31, dy - 0.94, 0.4, 0.7, ink("241,253,255", a * 0.93));
          }
        }
        if (s.snow > 0.003) {
          c.save();
          c.globalAlpha *= s.snow * s.cold * 0.64;
          paint(c, shard.bands, null, "#dcefff", 0.7);
          paint(c, shard.grain[1], "#eaf6ff");
          bloom(c, x + w * 0.44, y + 17, 31, "224,244,255", 0.47);
          c.restore();
        }
      });

      if (s.snow > 0.003) {
        c.save();
        c.globalAlpha *= s.snow;
        paint(c, shard.cap, linear(c, x, y, x + w * 0.6, y + 30,
          "#fffffb", "#deedff", "#a4b6de", "#bcd2f0"), "#61739e71", 0.85);
        c.restore();
      }
      c.restore();
    }

    function drawCoil(c, s) {
      paint(c, "M37 171 Q33 164 36 157 C38 151 47 146 53 137 L57 140 C52 149 42 153 41 159 Q39 165 44 170 Z",
        linear(c, 34, 142, 54, 169, "#9a5139", "#e9a270", "#63382e"), "#492d30", 1);
      line(c, "M37 163 C35 154 47 149 53 141", "#ffd29994", 1.05);

      c.save();
      c.translate(52, 168);
      c.rotate(-0.171);
      oval(c, 30, 10, 39, 9, "#271d2d68");
      paint(c, "M-6 8 Q2 5 10 8 L52 8 L64 16 L59 20 L8 20 L-6 16 Z",
        linear(c, 0, 7, 0, 21, "#ae794b", "#70503b", "#c19660"), "#49322e", 1);
      paint(c, "M1 -10 L62 -10 Q69 -10 70 0 Q70 10 62 10 L1 10 Z",
        linear(c, 0, -10, 0, 10, "#bb8a58", "#563e39", "#342b33"), "#3d2b32", 1.4);
      oval(c, 62, 0, 7.1, 15.6, linear(c, 0, -15, 0, 15, "#f7d58c", "#94592f", "#573834"), "#4c3030", 1.3);
      paint(c, "M1 -13 L59 -13 C65 -9 65 9 59 13 L1 13 C-4 10 -5 -11 1 -13 Z",
        linear(c, 0, -14, 0, 14, "#7a3f30", "#4c2a30", "#653735", "#341f2d"), "#412731", 0.8);

      const chargeHead = 8 + 47 * smooth(0.015, 0.39, s.cycle);
      const chargeLevel = s.drive * pulse(s.cycle, 0, 0.13, 0.34, 0.52);
      for (let i = 0; i < 9; i++) {
        const x = 7 + 6.02 * i;
        const b = new Path2D();
        b.moveTo(x + 1, -12.9);
        b.bezierCurveTo(x - 6.5, -11.5, x - 6, 11.9, x + 0.15, 13);
        line(c, b, "#402836", 6.25);
        line(c, b, linear(c, 0, -14, 0, 14, "#f2ac73", "#ad553b", "#d57c52", "#8c443b", "#62333a"), 4.45);
        const glint = new Path2D();
        glint.moveTo(x + 0.3, -12);
        glint.bezierCurveTo(x - 2.1, -10.9, x - 3, -7.9, x - 3.1, -4.7);
        line(c, glint, ink("255,221,164", 0.64 + s.sun * 0.24), 1.05);
        const strength = chargeLevel * Math.exp(-((x - chargeHead) ** 2) / 89);
        line(c, b, linear(c, 0, -14, 0, 14,
          ink("255,245,174", strength), ink("255,158,86", 0.92 * strength), ink("224,91,91", 0.34 * strength)), 2.75);
      }

      oval(c, 1, 0, 7.5, 15.25,
        linear(c, 0, -15, 0, 15, "#efd7a0", "#b67b4d", "#613828", "#c38e5b"), "#452e30", 1.35);
      oval(c, 0.3, 0, 4.8, 10.9, linear(c, 0, -10, 0, 11, "#46656c", "#233743", "#48817b"), "#50322c", 0.9);
      const pin = -s.drive * (1.4 + 5.4 * s.press);
      paint(c, "M-8 -2 L1 -2 Q3 0 1 2.1 L-8 2.1 Z",
        linear(c, 0, -2, 0, 3, "#fae4ac", "#bd8751", "#5d372b"), "#49332f", 0.55);
      oval(c, -6.5 + pin, 0, 3.3, 4.5, linear(c, 0, -5, 0, 5, "#f2bc82", "#864d39", "#5f3933"), "#533330", 0.8);
      const guide = new Path2D();
      guide.moveTo(-7.5 + pin, -3.2);
      guide.quadraticCurveTo(-5.5 + pin, -3.7, -4.4 + pin, -2.6);
      line(c, guide, "#ffe7b89e", 0.85);
      if (s.snow > 0.003) {
        paint(c, "M9 -12 Q15 -17 21 -14 Q26 -16 30 -13 Q27 -11 23 -11 L20 -9 L17 -12 L13 -10 Z",
          ink("226,242,255", s.snow * 0.9));
        paint(c, "M42 -13 Q46 -16 52 -14 L58 -12 L55 -11 L51 -12 L46 -10 Z",
          ink("225,237,255", s.snow * 0.85));
      }
      c.restore();
    }

    function drawBow(c, s) {
      c.save();
      c.translate(201, 168);
      c.rotate(-0.05 - s.drive * (0.057 + 0.075 * s.lift) + 0.031 * s.wind * Math.sin(s.angle - 0.6));
      const bow = "M-5 7 C11 11 26 4 31 -10 C36 -23 31 -40 23 -50 C18 -57 12 -58 6 -54 L8 -47 C13 -51 17 -49 21 -43 C28 -33 28 -20 22 -10 C17 -2 6 1 -3 -1 Z";
      paint(c, bow, linear(c, 8, -53, 29, 7, "#ffdda0", "#a46b41", "#e7ad65", "#814833", "#673c34"), "#4b3031", 1.65);
      line(c, "M8 -53 C17 -58 22 -48 25 -44 C32 -33 33 -21 28 -11 C23 0 14 4 5 5",
        linear(c, 10, -55, 30, -4, "#fff0ba", "#b57b51", "#ffe1a1", "#997456"), 1.32);
      clipped(c, bow, () => {
        bloom(c, 13, -26, 27, "255,175,83", 0.53 * s.warm);
        line(c, "M28 -36 Q32 -28 32 -20 M28 -16 L24 -8 M14 3 L1 6",
          ink("199,244,243", s.wet * 0.57), 1.23);
        line(c, "M20 -4 Q16 1 9 2 M27 -11 Q26 -7 24 -5",
          ink("91,145,117", s.age * 0.85), 2.5);
      });
      screw(c, 0, 3, 3.5, 0.7);
      screw(c, 9, -51, 2.9, -0.25);

      c.translate(9, -49.7);
      c.rotate(0.06 + 0.29 * s.approach * s.side +
        (0.057 + 0.13 * s.drive + 0.085 * s.wind) * Math.sin(s.angle - 1.7) * (1 - s.snow * 0.55) +
        s.drive * 0.058 * Math.sin(2 * s.angle - 1.9));
      line(c, "M0 0 L0 15.5", "#452c31", 2.8);
      line(c, "M-0.48 1 L-0.48 15", "#ffe1a3aa", 0.8);
      const drop = "M0 12 L5 16 L8 25 L4 32 L0 38 L-5 32 L-8 25 L-5 17 Z";
      paint(c, drop, linear(c, -5, 18, 5, 36, "#f8c372", "#9d5636", "#5e3437"), "#482b30", 1.45);
      paint(c, "M0 16 L4 19 L6 25 L0 34 L-6 25 L-4 20 Z",
        linear(c, -5, 20, 5, 31, "#513337", "#533e56", "#242b48"), "#bd8256", 0.8);
      clipped(c, "M0 16 L4 19 L6 25 L0 34 L-6 25 L-4 20 Z", () => {
        bloom(c, 0, 25, 10, "255,176,63", 0.3 + 0.62 * s.warm);
        paint(c, "M0 18 L3.7 23 L2 29 L0 32 L-3.4 25 Z",
          linear(c, 0, 18, 1, 32, "#ffecad", "#e9a54e", "#a24d3e"));
        paint(c, "M0 18 L0.7 24 L-3.4 25 Z", "#fff6d2");
      });

      const open = 0.15 + 1.65 * s.approach;
      for (const direction of [-1, 1]) {
        c.save();
        c.translate(direction * 4.7, 22.8);
        c.scale(direction, 1);
        c.rotate(open * 0.89);
        paint(c, "M0 -4 Q-4 -4 -4.6 0 Q-4.5 4 -1 7 L1 2 Z",
          linear(c, -3, -3, 1, 6, "#e6bc87", "#a86d50", "#583f46"), "#674339", 0.62);
        line(c, "M-3.6 0 Q-3.3 -2.5 -1 -3.1", "#ffe2a3d2", 0.72);
        c.restore();
      }
      line(c, "M-5.2 30.2 L0 37 L4.7 30.2", "#e5b47796", 0.83);
      c.restore();
    }

    const disc = new Path2D();
    disc.arc(0, 0, 26.7, 0, TAU);

    function dialArc(c, radius, a, b, color, width) {
      const p = new Path2D();
      p.arc(0, 1, radius, a - Math.PI / 2, b - Math.PI / 2);
      line(c, p, color, width);
    }

    function drawDial(c, s) {
      c.save();
      c.translate(151, 181.5);
      c.rotate(-0.082);
      c.scale(1.065, 0.91);
      oval(c, 3, 7, 37, 34.8, "#2c21336f");
      oval(c, 2, 5, 34, 34, linear(c, 0, -29, 0, 39, "#ab7848", "#674336", "#3c2a32", "#965c41"), "#3b2a30", 1.65);
      oval(c, 0, 0, 34, 34,
        linear(c, -23, -31, 20, 35, "#f2d694", "#bb8248", "#e4ad61", "#985d3b", "#573b34", "#ce985b"), "#422d32", 1.7);
      oval(c, 0, 0, 30.8, 30.8,
        linear(c, -19, -24, 23, 26, "#b28d58", "#f9d797", "#724731", "#ffdda0"), "#6f4834", 0.9);
      oval(c, 0, 0, 28.2, 28.2,
        linear(c, 0, -27, 0, 28, "#2b2939", "#503f40", "#172e3c", "#b89464"), "#4b3432", 0.95);
      clipped(c, disc, () => {
        paint(c, disc, linear(c, -13, -25, 15, 25, "#4d8e8e", "#35656d", "#26495a", "#192e46", "#232e4b"));
        paint(c, "M-28 7 Q-22 4 -16 8 L-8 10 L-1 8 L6 10 L13 6 L18 7 L26 0 L29 29 H-29 Z", "#1e334d");
        paint(c, "M-27 10 Q-20 7 -13 14 Q-6 17 2 13 L10 14 L17 9 L22 10 L30 6 L30 29 L-28 29 Z", "#28515e");
        paint(c, "M-27 16 L-20 13 Q-15 14 -9 19 L2 18 L8 19 L16 13 L22 14 L30 10 L29 30 H-29 Z", "#213e52");
        line(c, "M-26 9 Q-20 6 -15 10 L-8 13 L1 10 L9 12 L16 7 L22 8 L28 3 M-26 16 L-20 13 Q-15 14 -9 19 L2 18 L8 19 L16 13 L22 14 L28 11 M-19 21 L-13 20 L-6 24 Q1 25 6 22 L13 23 L21 17",
          "#82c4b482", 0.89);
        line(c, "M-23 19 L-14 17 L-4 22 L3 20 L11 20 L18 16 L23 17 L29 14", "#e3c18c80", 0.78);
        bloom(c, 11, -10, 24, "255,183,85", 0.32 * s.warm);
        bloom(c, s.needle * 9, -14, 22, "123,245,233", 0.28 * s.charge);

        dialArc(c, 22.05, -1.24, 1.24, "#182f3e", 4.6);
        dialArc(c, 22.05, -1.24, 0.48, "#a2d0ba", 2.22);
        dialArc(c, 22.05, 0.54, 0.86, "#e3c788", 2.22);
        dialArc(c, 22.05, 0.92, 1.24, "#e0a779", 2.22);
        dialArc(c, 24.34, -1.24, 1.24, "#d4e9d67d", 0.7);
        const ticks = new Path2D();
        for (let i = 0; i < 11; i++) {
          const angle = -1.23 + i * 0.246;
          const inner = i % 2 ? 19.1 : 17.45;
          ticks.moveTo(Math.sin(angle) * inner, 1 - Math.cos(angle) * inner);
          ticks.lineTo(Math.sin(angle) * 20.3, 1 - Math.cos(angle) * 20.3);
        }
        line(c, ticks, "#e8e5bdce", 0.92);
        paint(c, "M-6 15 L-2 12 L4 13 L7 17 L3 21 L-3 20 Z", "#162b40", "#a4b19972", 0.8);
        paint(c, "M-3 16 L-0.6 13.8 L3.1 15.4 L2.1 18.5 L-1.3 19.2 Z",
          linear(c, -1, 14, 2, 20, "#ffdb8c", "#b07b5b", "#66678b"));
        if (s.approach > 0.015) bloom(c, 0, 16, 8, "255,218,133", 0.48 * s.approach);

        c.save();
        c.translate(0, 1);
        c.rotate(s.needle);
        paint(c, "M0.8 -20 L5.2 -6 L2.4 -2 L3.3 8 L-2.3 9 L-2.7 -2 L-4 -7 Z", "#16293995");
        paint(c, "M0 -21.5 L4.2 -7 Q3.7 -4 1.8 -2 L2.4 7 L0 9 L-2.4 7 L-1.8 -2 Q-3.7 -4 -4.2 -7 Z",
          linear(c, -4, -15, 4, 6, "#ffeabb", "#ffd083", "#dd9256", "#8f5240"), "#523a38", 0.83);
        paint(c, "M0 -20 L0 -3 L-2 -5 L-3.2 -7 Z", "#fff3bd");
        line(c, "M0 3 L0 6", "#ffdd9fa9", 0.8);
        c.restore();

        oval(c, 0, 1, 4.5, 4.5, linear(c, 0, -3.5, 0, 5.5, "#f7dca0", "#c0834e", "#69513d"), "#47352d", 0.9);
        oval(c, -0.85, -0.2, 1.2, 0.8, "#fff0bba9");
        paint(c, "M-25 -12 Q-13 -29 11 -25 Q0 -22 -5 -18 Q-14 -10 -25 -7 Z",
          linear(c, -19, -22, -11, -8, ink("229,252,243", 0.27 + 0.21 * s.sun), "#bce7ef00"));
        line(c, "M-24 -10 Q-19 -20 -9 -23", "#e3f6ed8c", 1.1);
        line(c, "M15 19 Q22 14 24 7", ink("219,248,248", 0.25 + 0.41 * s.wet), 0.85);
      });

      dialArc(c, 32.68, -1.64, -0.15, "#ffe5ad9d", 0.95);
      dialArc(c, 32.6, 1.53, 2.64, "#f1af656a", 1.08);
      screw(c, -29.9, 8.4, 2.25, 0.83);
      screw(c, 30.3, 7, 2.2, -0.7);
      if (s.snow > 0.003) {
        paint(c, "M-30 -15 Q-26 -24 -18 -29 Q-11 -35 -1 -34 L5 -33 Q3 -31 -3 -31 L-10 -30 L-14 -26 L-21 -25 L-25 -19 Z",
          linear(c, -18, -33, -14, -20, ink("245,252,255", s.snow), ink("159,188,222", s.snow * 0.82)));
      }
      c.restore();
    }

    function frontWeather(c, s) {
      clipped(c, deck, () => {
        if (s.snow > 0.003) {
          const g = linear(c, 0, 156, 0, 187, ink("247,253,255", s.snow), ink("219,234,251", s.snow), ink("151,176,216", s.snow));
          paint(c, "M27 172 Q29 167 35 165 L44 164 L44 167 L39 169 L36 173 L32 174 L31 177 Z M184 144 L198 146 L211 153 Q220 157 224 161 L222 164 L215 160 L208 160 L204 155 L194 154 L191 150 L184 149 Z M200 180 Q207 177 212 178 L217 175 L223 175 L221 179 L214 183 L208 182 L205 185 L198 185 Z", g);
        }
        if (s.wet > 0.003) {
          const beads = [[36, 174, 2.1], [58, 181, 1.45], [84, 186, 2.0], [193, 181, 1.8], [214, 162, 1.25], [207, 174, 2.55]];
          beads.forEach(([x, y, rx], i) => {
            const a = s.wet * (0.65 + 0.32 * Math.sin(s.angle + i * 1.81) ** 2);
            oval(c, x, y + 0.65, rx + 0.45, 1.26, ink("64,44,44", a * 0.57));
            oval(c, x, y, rx, 0.91, ink("137,177,189", a * 0.53));
            oval(c, x - rx * 0.36, y - 0.49, rx * 0.39, 0.38, ink("255,249,219", a));
          });
        }
      });
    }

    return function draw(c, env = {}, r = {}, a = {}) {
      const t = finite(r.time);
      const cycle = fract(t / 3.6);
      const angle = TAU * cycle;
      const dt = clamp(finite(a.dt, 1 / 60), 0, 0.12);
      const state = a.state || {};
      const blend = (key, goal, speed) => {
        const old = finite(state[key], goal);
        const next = old + (goal - old) * -Math.expm1(-speed * dt);
        state[key] = next;
        return next;
      };

      const wear = clamp(finite(r.wear));
      const stageWear = r.stage === "worn" ? 0.73 : r.stage === "used" ? 0.36 : 0.015;
      const rain = env.rain || env.sky === "rain";
      const snowing = env.snow || env.sky === "snow";
      const cold = 1 - smooth(-6, 5, finite(env.temperature, snowing ? -3 : 14));
      const distance = finite(env.kakaDistance, Math.hypot(finite(env.kakaDx), finite(env.kakaDy)));
      const near = env.kakaPresent ? 1 - smooth(25, 118, distance) : env.hover ? 0.79 : 0;
      const s = {
        cycle,
        angle,
        age: blend("surfaceAge", clamp(stageWear + 0.26 * wear), 3.2),
        wet: blend("surfaceWater", rain ? 1 : snowing ? 0.07 : 0, rain ? 3.6 : 1.05),
        snow: blend("surfaceSnow", snowing ? 0.81 + 0.19 * cold : 0, snowing ? 2.3 : 1.12),
        sun: blend("sunLight", !rain && !snowing && (env.sun || env.sky === "sun") && !env.night ? 1 : 0, 2.8),
        night: blend("nightLight", env.night ? 1 : 0, 2.65),
        wind: blend("bowWind", clamp(finite(env.wind)), 4.2),
        drive: blend("motorPower", r.action === "use" ? 1 : 0, r.action === "use" ? 6.8 : 4.4),
        approach: blend("nearField", near, near > finite(state.nearField) ? 4.7 : 3.1),
        side: blend("localSide", clamp(finite(env.kakaDx) * (r.facing === -1 ? -1 : 1) / 67, -1, 1), 4.5),
        cold
      };
      s.press = pulse(cycle, 0.018, 0.125, 0.24, 0.47);
      s.lift = pulse(cycle, 0.09, 0.37, 0.66, 0.97);
      s.charge = clamp(0.075 + 0.27 * s.approach + s.drive * (0.19 + 0.54 * pulse(cycle, 0.14, 0.42, 0.67, 0.99)));
      s.warm = clamp(0.1 + s.night * (0.67 + 0.065 * Math.sin(angle - 0.6)) + 0.2 * s.approach + 0.18 * s.drive * s.lift);
      const lock = pulse(cycle, 0.24, 0.55, 0.71, 0.98);
      const catchMotion = pulse(cycle, 0.49, 0.59, 0.71, 0.88) * Math.sin(angle * 5 - 0.7);
      s.needle = clamp(
        -0.99 + 0.055 * Math.sin(angle - 0.4) + s.approach * (0.52 + 0.3 * s.side) +
        s.drive * (0.19 - s.press * 0.2 + 1.65 * lock + 0.12 * catchMotion) -
        0.09 * s.snow * lock, -1.25, 1.24
      );

      c.save();
      c.lineJoin = "round";
      c.lineCap = "round";
      drawBase(c, s);
      drawRock(c, s, false);
      for (const shard of crystals) drawShard(c, s, shard);
      drawRock(c, s, true);
      frontWeather(c, s);
      drawCoil(c, s);
      drawBow(c, s);
      drawDial(c, s);
      c.restore();
    };
  })()
});
