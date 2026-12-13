import type { Life } from "./Life.js";
import { grow } from "./Decor.js";
import { conditions } from "./Weather.js";

// Growth is measured in hours of daylight with available water. Wall time
// cannot advance a plant twice. Old plots are initialized on their first step.
export interface Growth {
  light: number;
  water: number;
  checked: number;
}
const hour = 3600000;
export function cultivate(life: Life, at: number) {
  const weather = conditions(life, at);
  const frozen = life.sky === "snow" || (weather.degrees ?? 18) <= 0;
  grow(life, at, weather.night, frozen, (weather.feels ?? 18) > 30);
  const rain = life.sky === "rain" || weather.thaw;
  const light = weather.night || frozen ? 0 : life.sky === "sun" ? 1 : 0.6;
  for (const place of life.world.places) {
    if (!place.sites) continue;
    for (const site of place.sites) {
      if (site.item !== "bloom" || site.at >= at) continue;
      const plant = (site.growth ??= {
        light: Math.min(8, (at - site.at) / hour),
        water: site.watered ? 10 : 4,
        checked: at,
      });
      if (plant.checked >= at) continue;
      // Long absences use the same bounded catch-up as the life clock.
      const dt = Math.min(1, (at - plant.checked) / hour);
      plant.checked = at;
      if (rain) plant.water = 12;
      if (frozen) continue;
      plant.light = Math.min(12, plant.light + Math.min(plant.water, dt) * light);
      plant.water = Math.max(0, plant.water - dt * (light ? ((weather.feels ?? 18) > 30 ? 1.5 : 1) : 0.2));
    }
  }
}
