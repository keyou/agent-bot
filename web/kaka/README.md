# Kaka in 3D

The reusable character is [kaka.js](./kaka.js). It is a Three.js rig, not a
picture of the home page. Use it inside a browser scene with lighting:

```js
import { createKaka } from './kaka/kaka.js';

const kaka = createKaka(scene, { typing: true });
kaka.root.position.set(0, 0, 0);

// In the scene's frame loop, before rendering:
kaka.animate(elapsedSeconds, { x: 0, y: 0 }, { password: 0 });
```

- Omit `typing` for the seated, waving pose. Gaze coordinates range from -1
  to 1, with positive Y pointing down. Ease `password` from 0 to 1 to close
  the eyes. Only focus state is needed, never the field value.
- [design.js](./design.js) reads [the original SVG](../../assets/kaka.svg)
  via Rsbuild's raw import. The 112/98/92-unit head layers, the paths for the
  eyes and brows, the mouth and the chest panel depend on the SVG's IDs,
  sizes and paint attributes. Check both poses after re-exporting the SVG.
- [studio.js](./studio.js) is the light keyboard scene (A).
  [orbit.js](./orbit.js) is the dark orbital scene (C); the Earth backdrop
  lives in [cloud.css](../cloud.css), outside the transparent canvas.
- To reuse the complete scene, call `mountKaka(stage)` from
  [renderer.js](./renderer.js) with a sized, empty element. Call the returned
  cleanup function on unmount. It follows the root `data-workspace-theme`.
  [cloud.js](../cloud.js) loads it only for guests with motion enabled.
  `studio.webp` and `orbit.webp` provide the same poses without WebGL.

Run `npm run build:web` and open the signed-out CloudServer home page.
Check light and dark, a narrow viewport, password focus, and reduced motion.
