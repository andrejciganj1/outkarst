import { bowlRise, SANCTUM_X, SANCTUM_Z } from './terrainMath.js';

// What the Arbiter can see, without three.js, so that the shadow map worker can use it too
export const EYE = { x: SANCTUM_X, y: 1920, z: SANCTUM_Z };

// How far away it can see someone standing at (x, y, z). High ground is seen from further: the tallest canyon peaks are
// within reach, the canyons below them are not. Heights are above the bowl the land lies in.
export const REACH_LOW = 7600, REACH_HIGH = 12800, HIGH_FROM = 600, HIGH_TO = 740;
export function watcherReach(x, y, z) {
  const t = Math.max(0, Math.min(1, (y - bowlRise(x, z) - HIGH_FROM) / (HIGH_TO - HIGH_FROM)));
  return REACH_LOW + (REACH_HIGH - REACH_LOW) * t * t * (3 - 2 * t);
}
