import * as T from 'three';
import { SVGLoader } from 'three/addons/loaders/SVGLoader.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import artwork from '../../assets/kaka.svg?raw';
import { mesh, mat, ink, ball, tex, group, plate, line } from './parts.js';

const svg = new DOMParser().parseFromString(artwork, 'image/svg+xml');
const head = svg.getElementById('kaka-head');
const num = (node, key) => Number(node.getAttribute(key));
const unit = 0.02;
const rect = (w) => head.querySelector('rect[width="' + w + '"]');
const elements = (selector) => Array.from(head.querySelectorAll(selector));
const faceRect = rect(92);
const faceTransform = faceRect.getAttribute('transform');
const code = elements('path[stroke="#008aff"], path[stroke="#ff6907"]');
const brows = elements('path[stroke="#102945"]');
const loader = new SVGLoader();
const curves = new Map();

// Read authored path data, not the slight turn baked into the icon's export.
function curve(el) {
  if (!curves.has(el)) {
    const xml = '<svg xmlns="http://www.w3.org/2000/svg"><path d="' + el.getAttribute('d') + '"/></svg>';
    curves.set(el, loader.parse(xml).paths[0].subPaths[0]);
  }
  return curves.get(el);
}
function drawing(parent, el, z, ox = 0, oy = 0) {
  const path = curve(el),
    g = group(parent, -ox, oy, z);
  const fill = el.getAttribute('fill'),
    stroke = el.getAttribute('stroke');
  if (fill && fill !== 'none') {
    const shape = new T.Shape(path.getPoints(32));
    mesh(g, new T.ShapeGeometry(shape), ink(fill, { side: T.DoubleSide }));
  }
  if (stroke && stroke !== 'none') {
    const geometry = SVGLoader.pointsToStroke(
      path.getPoints(30),
      {
        strokeWidth: num(el, 'stroke-width'),
        strokeLineCap: 'round',
        strokeLineJoin: 'round',
        strokeMiterLimit: 4,
      },
      24
    );
    mesh(g, geometry, ink(stroke, { side: T.DoubleSide }), 0, 0, 0.024);
  }
  g.scale.y = -1;
  return g;
}
function gradient(c, el) {
  const node = svg.querySelector(el.getAttribute('fill').slice(4, -1));
  const xy = (k) => num(node, k);
  const grad =
    node.localName === 'linearGradient'
      ? c.createLinearGradient(xy('x1'), xy('y1'), xy('x2'), xy('y2'))
      : c.createRadialGradient(xy('fx'), xy('fy'), 0, xy('cx'), xy('cy'), xy('r'));
  for (const stop of node.children)
    grad.addColorStop(
      num(stop, 'offset'),
      stop.getAttribute('stop-color') + (stop.getAttribute('stop-opacity') === '0' ? '00' : '')
    );
  return grad;
}
function enamel(el, accents = [], accentShadow = false) {
  const w = num(el, 'width'),
    h = num(el, 'height'),
    cx = num(el, 'x') + w / 2,
    cy = num(el, 'y') + h / 2;
  const color = tex(1024, 1024, (c, W, H) => {
    c.scale(W / w, H / h);
    c.translate(w / 2 - cx, h / 2 - cy);
    c.fillStyle = gradient(c, el);
    c.fillRect(cx - w / 2, cy - h / 2, w, h);
    c.lineCap = c.lineJoin = 'round';
    for (const a of accents) {
      if (a.localName === 'ellipse') {
        c.save();
        c.globalAlpha = num(a, 'opacity');
        c.fillStyle = gradient(c, a);
        c.fillRect(cx - w / 2, cy - h / 2, w, h);
        c.restore();
      } else {
        c.strokeStyle = a.getAttribute('stroke');
        c.lineWidth = num(a, 'stroke-width');
        c.stroke(new Path2D(a.getAttribute('d')));
      }
    }
    if (accentShadow) {
      c.lineWidth = 2 * num(el, 'stroke-width');
      c.strokeStyle = el.getAttribute('stroke');
      c.beginPath();
      c.roundRect(cx - w / 2, cy - h / 2, w, h, num(el, 'rx'));
      c.stroke();
    }
  });
  color.repeat.set(1 / (unit * w), 1 / (unit * h));
  color.offset.set(0.5, 0.5);
  return color;
}
function profile(parent, el, z, depth, bevel, material) {
  const part = plate(
    parent,
    material,
    0,
    0,
    z,
    num(el, 'width') * unit,
    num(el, 'height') * unit,
    depth,
    num(el, 'rx') * unit,
    bevel
  );
  const source = part.geometry;
  // Project the SVG in the face plane. ExtrudeGeometry's side UVs would repeat the highlight.
  const { position, uv } = source.attributes;
  for (let i = 0; i < position.count; i++) uv.setXY(i, position.getX(i), position.getY(i));
  source.deleteAttribute('normal');
  part.geometry = mergeVertices(source, 1e-5);
  part.geometry.computeVertexNormals();
  source.dispose();
  return part;
}
function screenMaterial(map, night = false) {
  return new T.MeshPhysicalMaterial({
    map,
    color: 0x2a2a2a,
    emissive: 0xffffff,
    emissiveMap: map,
    emissiveIntensity: night ? 0.827 : 0.951,
    roughness: 0.52,
    clearcoat: 0.04,
    clearcoatRoughness: 0.44,
    specularIntensity: 0.16,
    toneMapped: false,
  });
}
export function display(parent, night) {
  const gloss = elements('path[stroke="#fffdf5"],ellipse[opacity="0.2"]').filter(
    (node) => node.getAttribute('transform') === faceTransform
  );
  const outer = rect(112);
  const shellMap = enamel(outer, elements('path[stroke="#98bbdf"]'));
  const surround = mat(0x62748d, 0.35, 0.29, {
    map: shellMap,
    emissiveMap: shellMap,
    emissive: 0xffffff,
    emissiveIntensity: 0.5,
  });
  const casing = profile(parent, outer, 0.423, 0.438, 0.103, surround);
  const sideMap = enamel(outer);
  const side = mat(0x425579, 0.31, 0.24, {
    map: sideMap,
    emissive: 0xffffff,
    emissiveMap: sideMap,
    emissiveIntensity: 0.39,
  });
  casing.material = [surround, side];
  profile(parent, rect(98), 0.616, 0.098, 0.032, mat(0x071830, 0.34, 0.14));
  const pane = profile(parent, faceRect, 0.654, 0.058, 0.013, screenMaterial(enamel(faceRect, gloss, true), night));
  pane.name = 'kaka-face';
  const expression = group(parent, 0, 0, 0.688);
  expression.scale.setScalar(unit);
  const eyes = [];
  for (const sign of [-1, 1]) {
    const paths = code.filter((node) => node.getAttribute('stroke') === (sign < 0 ? '#008aff' : '#ff6907'));
    const eye = group(expression, sign * 24, 5, 0.1);
    for (const part of paths) drawing(eye, part, 0);
    const brow = group(expression, sign * 24, 19, 0);
    drawing(brow, brows[sign < 0 ? 0 : 1], 0, sign * 24, -19);
    const shut = group(expression, sign * 24, 5, 0.2);
    line(
      shut,
      ink('#102945'),
      [
        [-7, 0, 0],
        [0, -1, 0],
        [7, 0, 0],
      ],
      1.26,
      true,
      true
    );
    eyes.push({ eye, brow, sign, shut });
  }
  drawing(expression, head.querySelector('path[fill="#102945"]'), 0.048);
  const point = head.querySelector('ellipse[fill="#69fcff"]');
  ball(
    expression,
    ink(point.getAttribute('fill')),
    num(point, 'cx'),
    -num(point, 'cy'),
    0.13,
    num(point, 'rx'),
    num(point, 'ry'),
    0.04
  );
  const mouth = rect(42);
  const centerY = num(mouth, 'y') + num(mouth, 'height') / 2;
  drawing(expression, head.querySelector('path[fill="#00bad0"]'), 0.03);
  const lips = profile(parent, mouth, 0.693, 0.018, 0.007, screenMaterial(enamel(mouth, [], true), night));
  lips.position.y = -centerY * unit;
  const dots = elements('ellipse[fill="white"]').map((el) =>
    ball(expression, ink('white'), num(el, 'cx'), -num(el, 'cy'), 0.78, num(el, 'rx'), num(el, 'ry'), 0.12)
  );
  return { expression, eyes, dots };
}

export function chest(parent) {
  const node = svg.querySelector('#kaka-body rect[width="24"]');
  const glow = enamel(node);
  const badge = profile(
    parent,
    node,
    0.36,
    0.053,
    0.017,
    mat(0x88a7b1, 0.26, 0.13, { map: glow, emissive: 0xffffff, emissiveMap: glow, emissiveIntensity: 0.42 })
  );
  badge.position.y = -0.047;
}
export function earLamp(cup, light) {
  const path = curve(head.querySelector('path[stroke="#13eef6"][stroke-width="3.5"]'));
  const band = [];
  for (let i = 0; i <= 96; i++) {
    const t = (i * 2 * Math.PI) / 96;
    const p = path.getPoint((1 - Math.cos(t)) * 0.5);
    band.push([p.x * unit - 0.019, 0.394 * Math.cos(t), 0.394 * Math.sin(t)]);
  }
  line(cup, light, band, 0.034, false, true);
  line(
    cup,
    ink(0xe4ffff),
    band.slice(7, 19).map(([x, y, z]) => [x - 0.006, y * 1.086, z * 1.086]),
    0.011,
    true,
    true
  );
}
export function band(parent, light) {
  const parts = elements('path').slice(0, 4);
  const enamel = mat(0x25446e, 0.31, 0.26);
  const edge = mat(0x0b203c, 0.29, 0.15);
  for (const [i, el] of parts.entries()) {
    const depth = [-0.12, -0.046, 0.014, 0.019][i];
    const pts = curve(el)
      .getPoints(56)
      .map((p) => [(p.x - 100) * unit, (92 - p.y) * unit, depth]);
    line(parent, [edge, enamel, light, ink('#c0dcff')][i], pts, (num(el, 'stroke-width') * unit) / 2, false, true);
  }
}
