import * as T from 'three';
import { add, pi, group, ball, plate, box, label, mat, ink, ring, line, decal, tex } from './parts.js';
import { createKaka } from './kaka.js';
const { sin, cos } = Math;

function consoleGlass(parent, side) {
  const root = group(parent);
  const display = tex(720, 436, (c, w, h) => {
    c.beginPath();
    c.roundRect(3, 3, w - 6, h - 6, 38);
    c.fillStyle = '#091322da';
    c.fill();
    c.lineWidth = 4;
    c.strokeStyle = '#9ae9ffee';
    c.stroke();
    const title = side < 0 ? '~/workspace' : 'main';
    c.fillStyle = '#e9fdff';
    c.font = '600 42px Consolas,monospace';
    c.fillText(title, 50, 79);
    for (let i = 0; i < 3; i++) {
      c.beginPath();
      c.arc(640 - i * 33, 60, 9, 0, 2 * pi);
      c.fillStyle = i ? '#659de2' : '#24e4bb';
      c.fill();
    }
    for (let l = 0; l < 6; l++) {
      let x = 48 + [0, 1, 2, 2, 1, 0][l] * 39;
      for (let n = 0; n < 3; n++) {
        c.fillStyle = ['#398ffc', '#17e7ec', '#ff9d61', '#9fbdff'][(l * 2 + n) % 4];
        const size = 48 + ((l * 23 + side * 9 + 47 + n * 49) % 116);
        c.beginPath();
        c.roundRect(x, 130 + l * 45, size, 16, 8);
        c.fill();
        x += size + 26;
      }
    }
  });
  decal(root, 0, 0, 0, 1.47, 0.89, display, 0.92);
  return root;
}
export function orbit(root) {
  const pod = group(root);
  const bot = createKaka(pod, { typing: true });
  const laptop = group(pod, 0.04, -1.21, 1.18);
  const metal = mat(0x7386ac, 0.22, 0.64),
    edge = mat(0x162030, 0.28, 0.68);
  const turquoise = ink(0x4ef5ff);
  box(laptop, metal, 0, -0.033, 0, 2.45, 0.116, 1.55, 0.054);
  box(laptop, edge, 0, 0.029, 0, 2.343, 0.031, 1.332, 0.013);
  const kbd = tex(720, 326, (c, w, h) => {
    c.fillStyle = '#0d1729';
    c.fillRect(0, 0, w, h);
    for (let i = 0; i < 60; i++) {
      c.beginPath();
      c.roundRect(10 + 58 * (i % 12), 12 + 59 * Math.floor(i / 12), 46, 46, 5);
      c.lineWidth = 3;
      c.strokeStyle = '#55c6ff';
      c.stroke();
    }
  });
  const keys = decal(laptop, 0, 0.05, 0, 2.26, 1.263, kbd);
  keys.rotation.x = -pi / 2;
  const lid = group(laptop, 0, 0.03, 0.743);
  lid.rotation.x = 0.306;
  plate(lid, edge, 0, 0.711, 0, 2.45, 1.453, 0.099, 0.121, 0.025);
  plate(lid, metal, 0, 0.711, 0.038, 2.442, 1.438, 0.063, 0.121, 0.016);
  line(
    lid,
    turquoise,
    [
      [-0.145, 0.816, 0.074],
      [-0.029, 0.712, 0.074],
      [-0.145, 0.608, 0.074],
    ],
    0.028
  );
  line(
    lid,
    turquoise,
    [
      [0.018, 0.61, 0.074],
      [0.152, 0.61, 0.074],
    ],
    0.028
  );
  box(laptop, turquoise, 0.718, 0.018, 0.777, 0.481, 0.014, 0.012, 0);
  label(lid, 'K A K A', 0.82, 0.19, 0.072, 0.439, 0.078, '#d3e5ff', 600);
  const light = add(laptop, new T.PointLight(0x25eaff, 4.1, 3.78), 0, 0.73, 0.06);
  const panels = [consoleGlass(root, -1), consoleGlass(root, 1)];
  const orbitals = [];
  for (const i of [0, 1]) {
    const g = group(root, 0, -0.348, -0.25);
    g.rotation.set(1.466 + i * 0.14, 0, 0.46);
    g.rotation.order = 'ZXY';
    g.rotation.z = 0.324 - i * 0.189;
    const radius = 2.97 + 0.28 * i;
    ring(g, ink(0xa5e8ff, { transparent: true, opacity: 0.44 - 0.16 * i }), 0, 0, 0, radius, 0.0041);
    const sat = ball(g, ink(i ? 0xff9657 : 0xbefaff), 0, 0, 0, 0.041);
    orbitals.push({ g, radius, sat });
  }
  const stars = [];
  for (let i = 0; i < 74; i++) {
    const x = 10 * Math.sin(214.66 * i),
      y = 4.29 * Math.cos(i * 54.83) - 0.3;
    stars.push(ball(root, ink(0xb7f4ff, { transparent: true }), x, y, -3.76, 0.006 + (i % 4) * 0.003));
  }
  return {
    up: 0.285,
    height: 5.36,
    width: 6.96,
    action(t, g, a) {
      bot.animate(t, g, a);
      pod.position.set(0.045 * cos(t * 1.24), 0.11 * sin(t * 1.45), 0.076 * cos(t * 0.55));
      pod.rotation.set(-0.024 + 0.045 * sin(t * 1.34), -0.496 + 0.075 * sin(t * 0.84), -0.083 + 0.058 * cos(t * 1.43));
      laptop.rotation.set(0.04 + 0.038 * sin(t * 1.22), -0.109, 0.02);
      laptop.position.set(0.05, -1.25 + 0.012 * cos(2.6 * t), 1.216);
      laptop.scale.setScalar(0.855);
      lid.rotation.x = 0.393 + 0.039 * sin(t * 1.62);
      light.intensity = 0.81 + 0.25 * sin(t * 5.127);
      panels.forEach((p, i) => {
        const s = i ? 1 : -1;
        p.position.set(s * (2.269 + 0.12 * sin(t + i)), (i ? 0.94 : 0.306) + 0.14 * sin(t * 1.73 + i * 2), -0.61);
        p.rotation.set(-0.14, -s * 0.425 + 0.14 * sin(t), 0.09 * s + 0.055 * cos(t * 1.29 + i));
        p.scale.setScalar(i ? 0.8 : 0.96);
      });
      orbitals.forEach(({ radius, sat }, i) => {
        const f = t * 0.264 + i * 2.501 + 0.079;
        sat.position.set(radius * cos(f), radius * sin(f), 0);
      });
      stars.forEach((s, i) => (s.material.opacity = 0.57 + 0.38 * sin(i * 8.73 + t * 1.51)));
    },
  };
}
