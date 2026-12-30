import { getMacroElevation, TERRAIN_CFG } from './terrainMath.js';

// Each ring of the terrain is drawn in square sectors, so that those outside the view (or a shadow map) can be skipped.
// g: cells per side of the ring; sector: cells per side of a sector (RING_CONFIGS in gpuTerrain.js).
export const sectorsPerSide = (g, sector) => g / sector;

const SAMPLES = 2; // Steps between known heights along a sector's side; the margin covers the land between them

// Spheres that surely hold everything a ring draws in each sector, row by row: { x, y, z, radius }
export function sectorSpheres(originX, originZ, voxelSize, g, sector) {
  const n = sectorsPerSide(g, sector), size = sector * voxelSize;
  const side = n * SAMPLES + 1, step = size / SAMPLES;
  const heights = new Float32Array(side * side);
  for (let j = 0; j < side; j++) {
    for (let i = 0; i < side; i++) heights[j * side + i] = getMacroElevation(originX + i * step, originZ + j * step);
  }
  const spheres = [];
  for (let row = 0; row < n; row++) {
    for (let column = 0; column < n; column++) {
      let low = Infinity, high = -Infinity;
      for (let j = 0; j <= SAMPLES; j++) {
        for (let i = 0; i <= SAMPLES; i++) {
          const h = heights[(row * SAMPLES + j) * side + column * SAMPLES + i];
          low = Math.min(low, h);
          high = Math.max(high, h);
        }
      }
      const margin = 40 + (high - low) * 0.5 + step * 0.06;
      low += TERRAIN_CFG.LOCAL_Y_MIN - margin;
      high += TERRAIN_CFG.LOCAL_Y_MIN + TERRAIN_CFG.LOCAL_Y_SPAN + margin;
      const half = size / 2 + voxelSize; // Quads reach up to a cell beyond their sector
      spheres.push({
        x: originX + (column + 0.5) * size, y: (low + high) / 2, z: originZ + (row + 0.5) * size,
        radius: Math.hypot(half, half, (high - low) / 2),
      });
    }
  }
  return spheres;
}

// Is every cell of a sector drawn by the finer ring instead? hole: min x, max x, min z, max z, in cells (both ends excluded)
export function sectorCovered(index, g, sector, hole) {
  const n = sectorsPerSide(g, sector);
  const x = (index % n) * sector, z = Math.floor(index / n) * sector, last = sector - 1;
  return x > hole.x && x + last < hole.y && z > hole.z && z + last < hole.w;
}

// The first cell [x, z] of each tile of a ring, sector by sector, those next to the middle of the ring first
export function tilesNearestFirst(g, sector, tile) {
  const n = sectorsPerSide(g, sector), per = sector / tile;
  const away = ([x, z]) => Math.hypot(x + tile / 2 - g / 2, z + tile / 2 - g / 2);
  return Array.from({ length: n * n }, (_, i) => Array.from({ length: per * per }, (_, k) => [
    (i % n) * sector + (k % per) * tile, Math.floor(i / n) * sector + Math.floor(k / per) * tile,
  ]).sort((a, b) => away(a) - away(b)));
}

// Metres along the ground from a point to the square of a sector: center and size as in sectorSpheres
export function sectorDistance(center, size, x, z) {
  return Math.hypot(Math.max(0, Math.abs(center.x - x) - size / 2), Math.max(0, Math.abs(center.z - z) - size / 2));
}

// Order in which three.js draws what is not see-through: as usual, but sectors (userData.away, in metres) nearest first.
// Rock that is hidden behind what was drawn before it costs no shading then. Apple's graphics chips do without, most
// others need it.
export function nearestFirst(a, b) {
  return a.groupOrder - b.groupOrder || a.renderOrder - b.renderOrder || a.material.id - b.material.id
    || (a.object.userData.away ?? 0) - (b.object.userData.away ?? 0) || a.z - b.z || a.id - b.id;
}
