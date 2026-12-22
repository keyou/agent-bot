import * as T from 'three';
import { pi, group, mat, ink, box, ball, cylinder, ring, plate } from './parts.js';
import { display, band, chest, earLamp } from './design.js';

const { sin, exp, pow } = Math;
const pulse = (x, w) => exp(-pow(x / w, 2));
export function createKaka(parent, { typing = false } = {}) {
  const root = group(parent),
    suit = group(root, 0, -0.85, 0),
    neck = group(root, 0, -0.45, 0.02),
    head = group(neck, 0, 1, 0);
  const graphite = mat(0x0c2548, 0.31, 0.16),
    seam = mat(0x061932, 0.43, 0.12);
  const shell = mat(0x18355e, 0.32, 0.31);
  const rubber = mat(0x0b203c, 0.54, 0.05);
  const light = mat(0x00bac4, 0.26, 0.09, { emissive: 0x12eff9, emissiveIntensity: 0.8 });
  const glove = new T.MeshPhysicalMaterial({
    color: 0x00bbc7,
    metalness: 0.12,
    roughness: 0.26,
    clearcoat: 0.36,
    clearcoatRoughness: 0.32,
  });
  box(head, shell, 0, 0, -0.104, 2.285, 2.246, 1.39, 0.677);
  const { expression, eyes, dots } = display(head, typing);
  band(head, light);

  for (const sign of [-1, 1]) {
    const cup = group(head, sign * 1.18, 0.08, 0.043);
    cup.rotation.y = sign < 0 ? pi + 0.185 : -0.185;
    const disc = (m, x, r, h) => {
      const f = cylinder(cup, m, x, 0, 0, r, h);
      f.rotation.z = -pi / 2;
      return f;
    };
    const hoop = (m, x, r, t) => {
      const f = ring(cup, m, x, 0, 0, r, t);
      f.rotation.y = pi / 2;
      return f;
    };
    box(cup, graphite, -0.035, 0.392, 0, 0.316, 0.515, 0.414, 0.097);
    box(cup, shell, -0.04, 0.409, 0, 0.273, 0.458, 0.439, 0.09);
    disc(rubber, -0.044, 0.4, 0.197);
    hoop(rubber, -0.036, 0.314, 0.084);
    disc(graphite, 0.052, 0.395, 0.17);
    hoop(shell, 0.068, 0.329, 0.067);
    // The luminous gasket wraps the sidewall. The domed diffuser is visible head-on.
    earLamp(cup, light);
    disc(shell, 0.166, 0.375, 0.103);
    hoop(graphite, 0.204, 0.32, 0.036);
    ball(cup, graphite, 0.228, 0, 0, 0.117, 0.33, 0.33);
    hoop(ink(0xb2edff), 0.317, 0.222, 0.013);
    ball(cup, light, 0.304, 0, 0, 0.087, 0.219, 0.219);
  }
  box(suit, shell, 0, -0.03, -0.01, 0.76, 0.705, 0.677, 0.23);
  plate(suit, graphite, 0, -0.047, 0.331, 0.524, 0.524, 0.055, 0.183, 0.021);
  chest(suit);
  cylinder(suit, rubber, 0, 0.346, 0, 0.31, 0.18);
  const arms = [],
    feet = [];
  for (const s of [-1, 1]) {
    const arm = group(suit, s * 0.337, 0.069, 0.025);
    ball(arm, graphite, 0, 0, 0, 0.151);
    const fore = group(arm, 0, typing ? -0.514 : -0.37, 0);
    cylinder(arm, shell, 0, typing ? -0.26 : -0.189, 0, 0.147, typing ? 0.462 : 0.313, 0.131);
    cylinder(arm, graphite, 0, typing ? -0.37 : -0.25, 0, 0.148, 0.048);
    ball(fore, rubber, 0, 0, 0, 0.133);
    cylinder(fore, graphite, 0, typing ? -0.24 : -0.145, 0, 0.132, typing ? 0.422 : 0.236, 0.145);
    cylinder(fore, seam, 0, typing ? -0.403 : -0.241, 0, 0.15, 0.058);
    const wrist = group(fore, 0, typing ? -0.517 : -0.355, 0);
    ball(wrist, glove, 0, -0.03, 0, 0.163, 0.175, 0.155);

    arms.push({ arm, fore, wrist, s });
    const leg = group(suit, 0.26 * s, -0.252, 0.06);
    leg.scale.setScalar(0.91);
    leg.rotation.x = -1.31;
    leg.rotation.z = 0.083 * s;
    cylinder(leg, graphite, 0, -0.31, 0, 0.164, 0.535);
    const toe = group(leg, 0, -0.602, 0);
    toe.rotation.x = typing ? 0.19 : 0.92;
    box(toe, shell, 0, 0, 0, 0.46, 0.383, 0.586, 0.17);
    box(toe, rubber, 0, -0.146, 0.02, 0.44, 0.129, 0.564, 0.062);
    ball(toe, glove, 0, -0.174, 0.214, 0.132, 0.045, 0.082);
    feet.push({ leg, s });
  }
  function animate(t, gaze, attention) {
    const beat = sin(t * 2.28),
      nod = sin(t * 1.25),
      wave = pulse(((t + 1.43) % 8) - 2.3, 1.28);
    const focus = attention.password;
    neck.rotation.x = -0.18 + 0.043 * beat + 0.077 * nod + gaze.y * 0.12 + 0.14 * focus + (typing ? 0.14 : -0.02);
    neck.rotation.y = 0.043 + 0.103 * sin(t * 0.86) + gaze.x * 0.17 + (typing ? 0.027 : 0);
    neck.rotation.z = 0.04 * nod + wave * 0.095;
    neck.position.y = -0.447 + 0.025 * beat;
    suit.position.y = -0.85 + 0.018 * beat;
    light.emissiveIntensity = 0.72 + 0.18 * sin(t * 2.2);
    expression.position.x = 0.025 * gaze.x;
    expression.position.y = -0.028 * gaze.y;
    for (const { eye, brow, sign, shut } of eyes) {
      const q = t % 7.45;
      const blink = Math.max(
        pulse(q - 2.02, 0.086),
        pulse(q - 5.32, 0.077),
        pulse(q - 5.61, 0.068),
        !typing && sign > 0 ? pulse(q - 0.71, 0.156) : 0,
        focus
      );
      eye.scale.y = 1 - 0.98 * blink;
      eye.visible = blink < 0.8;
      shut.visible = !eye.visible;
      brow.position.y = 19 + 0.82 * sin(t * 1.86 + sign * 0.4) - 2 * blink + 1.1 * wave;
      brow.rotation.z = sign * (-0.05 + 0.11 * beat);
    }
    dots.forEach((dot, i) => (dot.position.y = -27.5 + 1.45 * pulse((t % 2.8) - 0.45 - i * 0.19, 0.14)));
    for (const { arm, fore, wrist, s } of arms) {
      if (!typing) {
        arm.rotation.set(-0.38, 0, s * (1.07 + 0.054 * nod));
        fore.rotation.set(-0.76, 0, -0.29 * s);
        if (s > 0) {
          arm.rotation.z = 1.05 + 0.51 * wave;
          fore.rotation.set(-0.68, 0, 0.45 + wave * (0.34 + 0.28 * sin(t * 10)) + 0.09 * beat);
          wrist.rotation.z = 0.25 + wave * 0.36 * sin(t * 10);
        }
      } else {
        const tap = Math.max(0, sin(t * 8.4 + s * 1.47)) * (0.55 + 0.45 * nod);
        arm.rotation.set(-1.03, 0.11 * s, s * 0.21);
        fore.rotation.set(-0.46 - 0.23 * tap, 0, -s * 0.449);
        wrist.rotation.x = -0.15 + 0.22 * tap;
      }
    }
    for (const { leg, s } of feet) leg.rotation.x = (typing ? -0.26 : -1.53) + 0.067 * sin(2.3 * t + s * 1.45);
  }
  return { root, animate };
}
