import { EYE, watcherReach } from './sight.js';
import { findTopSurfaceY, raymarchWorldDensity, sampleColumnContext, sampleWorldDensityWithColumn, VOXEL_SIZE } from './terrainMath.js';

// The minimap's shadows, in square tiles. Neither the land nor the Arbiter moves, so a tile never changes.
export const TILE_CELLS = 16;
export const CELL = 10; // Metres
export const TILE = TILE_CELLS * CELL;
const HEAD = 1.5; // Metres above the ground: what has to be hidden
const ROOF = 8; // Metres between the floor and the top of the rock from which there is something to stand under
export const LIT = 1, IN_REACH = 2;

// The rock as seen from above. findTopSurfaceY gives the lowest floor instead, which is below arches and in caves
export function highestSurfaceY(x, z) {
  const col = sampleColumnContext(x, z);
  const solid = (ly) => sampleWorldDensityWithColumn(x, col.macroY + ly, z, col) > 0;
  let hi = Math.min(460, col.top + VOXEL_SIZE);
  let lo = hi;
  while (lo > -160 && !solid(lo)) {
    hi = lo;
    lo -= VOXEL_SIZE;
  }
  for (let k = 0; k < 4; k++) {
    const mid = (lo + hi) / 2;
    if (solid(mid)) lo = mid;
    else hi = mid;
  }
  return col.macroY + hi;
}

// Does the ray from o along dir pass through a tower's shaft?
function hitsShaft(o, dir, { x, z, half, bottom, top }) {
  let from = 0, to = Infinity;
  for (const [p, d, lo, hi] of [[o.x, dir.x, x - half, x + half], [o.y, dir.y, bottom, top], [o.z, dir.z, z - half, z + half]]) {
    if (Math.abs(d) < 1e-9) {
      if (p < lo || p > hi) return false;
      continue;
    }
    const a = (lo - p) / d, b = (hi - p) / d;
    from = Math.max(from, Math.min(a, b));
    to = Math.min(to, Math.max(a, b));
  }
  return from < to;
}

// Can the Arbiter see someone standing at (x, y, z)? The same rule as Watcher, from raw density instead of the collision mesh
export function sightFlags(x, y, z, shafts = []) {
  const o = { x, y: y + HEAD, z };
  const dir = { x: EYE.x - x, y: EYE.y - o.y, z: EYE.z - z };
  const flags = Math.hypot(dir.x, dir.z) <= watcherReach(x, y, z) ? IN_REACH : 0;
  const dist = Math.hypot(dir.x, dir.y, dir.z);
  dir.x /= dist;
  dir.y /= dist;
  dir.z /= dist;
  const far = dist - 260;
  const near = Math.min(200, far);
  const hidden = shafts.some((shaft) => hitsShaft(o, dir, shaft))
    || raymarchWorldDensity(o, dir, 4, near, null, 5) >= 0
    || raymarchWorldDensity(o, dir, near, far) >= 0;
  return hidden ? flags : flags | LIT;
}

// Per cell: the top of the rock and the floor below it, with flags for each, and how light the slope is on the map (0..255)
export function buildShadowTile(tx, tz, shafts = []) {
  const n = TILE_CELLS;
  const heights = new Float32Array((n + 1) * (n + 1));
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i <= n; i++) heights[j * (n + 1) + i] = highestSurfaceY(tx * TILE + (i + 0.5) * CELL, tz * TILE + (j + 0.5) * CELL);
  }
  const top = new Float32Array(n * n);
  const topFlags = new Uint8Array(n * n), floorFlags = new Uint8Array(n * n), relief = new Uint8Array(n * n);
  let roofed = false;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const c = j * n + i, h = j * (n + 1) + i;
      const x = tx * TILE + (i + 0.5) * CELL, z = tz * TILE + (j + 0.5) * CELL;
      const y = top[c] = heights[h];
      topFlags[c] = floorFlags[c] = sightFlags(x, y, z, shafts);
      const floor = findTopSurfaceY(x, z);
      if (y - floor > ROOF) {
        roofed = true;
        floorFlags[c] = sightFlags(x, floor, z, shafts);
      }
      // Light from the north-west, as on paper maps
      const dx = (heights[h + 1] - y) / CELL, dz = (heights[h + n + 1] - y) / CELL;
      relief[c] = Math.max(0, Math.min(1, (0.5 * dx + 0.5 * dz + 0.7) / Math.hypot(dx, dz, 1))) * 255;
    }
  }
  return { tx, tz, top, topFlags, floorFlags, relief, roofed };
}
