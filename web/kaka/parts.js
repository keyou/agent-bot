import * as T from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

export const pi = Math.PI;
const v = (x, y, z) => new T.Vector3(x, y, z);
export function add(parent, obj, x = 0, y = 0, z = 0) {
  parent.add(obj);
  obj.position.set(x, y, z);
  return obj;
}
export const group = (parent, ...p) => add(parent, new T.Group(), ...p);
export const mat = (color, roughness = 0.34, metalness = 0.07, extra = {}) =>
  new T.MeshStandardMaterial({ color, metalness, roughness, ...extra });
export const ink = (color, extra = {}) => new T.MeshBasicMaterial({ color, toneMapped: false, ...extra });
export function mesh(parent, geo, material, ...p) {
  const m = new T.Mesh(geo, material);
  m.castShadow = m.receiveShadow = !material.isMeshBasicMaterial;
  return add(parent, m, ...p);
}
export const box = (p, m, x, y, z, w, h, d, r = 0.04) =>
  mesh(p, r ? new RoundedBoxGeometry(w, h, d, 4, r) : new T.BoxGeometry(w, h, d), m, x, y, z);
export function ball(p, m, x, y, z, rx, ry = rx, rz = rx) {
  const b = mesh(p, new T.SphereGeometry(1, rx < 0.02 ? 8 : 32, rx < 0.02 ? 6 : 20), m, x, y, z);
  b.scale.set(rx, ry, rz);
  return b;
}
export function cylinder(p, m, x, y, z, r, h, r2 = r) {
  return mesh(p, new T.CylinderGeometry(r, r2, h, 64), m, x, y, z);
}
export const ring = (p, m, x, y, z, r, t, arc = 2 * pi) => mesh(p, new T.TorusGeometry(r, t, 12, 80, arc), m, x, y, z);
export function line(p, m, coords, r, end = true, curve = false) {
  const points = coords.map((pt) => v(...pt));
  if (curve) {
    mesh(p, new T.TubeGeometry(new T.CatmullRomCurve3(points), Math.max(18, points.length * 3), r, 14, false), m);
  } else
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1],
        b = points[i],
        mid = a.clone().lerp(b, 0.5);
      const l = mesh(p, new T.CylinderGeometry(r, r, b.distanceTo(a), 16), m, ...mid.toArray());
      l.quaternion.setFromUnitVectors(v(0, 1, 0), b.clone().sub(a).normalize());
    }
  if (end)
    points.forEach((pt, i) => {
      if (!curve || i === 0 || i === points.length - 1) ball(p, m, ...pt.toArray(), r);
    });
}
export function plate(p, m, x, y, z, w, h, d, r, bevel = 0.012) {
  const s = new T.Shape(),
    a = w / 2 - r,
    b = h / 2 - r,
    R = r - bevel;
  for (let i = 0; i < 4; i++)
    s.absarc([a, -a, -a, a][i], [b, b, -b, -b][i], R, (i * pi) / 2, ((i + 1) * pi) / 2, false);
  const geo = new T.ExtrudeGeometry(s, {
    depth: d - 2 * bevel,
    bevelSegments: 6,
    curveSegments: 14,
    bevelSize: bevel,
    bevelThickness: bevel,
  });
  geo.translate(0, 0, -d / 2 + bevel);
  return mesh(p, geo, m, x, y, z);
}
export function tex(w, h, draw) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  draw(canvas.getContext('2d'), w, h);
  const t = new T.CanvasTexture(canvas);
  t.colorSpace = T.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}
export function decal(p, x, y, z, w, h, map, opacity = 1) {
  return mesh(
    p,
    new T.PlaneGeometry(w, h),
    ink(0xffffff, { map, transparent: true, opacity, depthWrite: false }),
    x,
    y,
    z
  );
}
export function label(p, string, x, y, z, w, h, color = '#243756', weight = 600) {
  const map = tex(768, Math.round((768 * h) / w), (c, W, H) => {
    c.fillStyle = color;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.font = weight + ' ' + Math.round(H * 0.87) + 'px "Segoe UI", Arial, sans-serif';
    c.fillText(string, W / 2, H * 0.47, W * 0.96);
  });
  return decal(p, x, y, z, w, h, map);
}
export function contact(p, x, y, z, w, d, opacity) {
  const ao = tex(256, 256, (c) => {
    const g = c.createRadialGradient(128, 128, 0, 128, 128, 128);
    g.addColorStop(0, '#06152a');
    g.addColorStop(0.34, '#06152aae');
    g.addColorStop(0.75, '#06152a29');
    g.addColorStop(1, '#06152a00');
    c.fillStyle = g;
    c.fillRect(0, 0, 256, 256);
  });
  const a = decal(p, x, y, z, w, d, ao, opacity);
  a.rotation.x = -pi / 2;
  return a;
}
