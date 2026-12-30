import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sectorCovered, sectorSpheres, sectorsPerSide, tilesNearestFirst } from '../src/sectors.js';
import { getMacroElevation, TERRAIN_CFG } from '../src/terrainMath.js';

test('everything in a sector lies inside its sphere, for all rings', () => {
  const { LOCAL_Y_MIN, LOCAL_Y_SPAN } = TERRAIN_CFG;
  for (const [voxel, g, sector] of [[5, 128, 128], [10, 192, 32], [25, 160, 32], [60, 160, 32], [140, 128, 32]]) {
    for (const [cx, cz] of [[0, 7500], [-3000, 3000], [1500, 1000], [0, -7300], [4000, -3000]]) {
      const x0 = cx - (g / 2) * voxel, z0 = cz - (g / 2) * voxel, n = sectorsPerSide(g, sector), size = sector * voxel;
      sectorSpheres(x0, z0, voxel, g, sector).forEach((s, i) => {
        for (let k = 0; k < 169; k++) {
          const x = x0 + (i % n) * size - voxel + ((k % 13) / 12) * (size + 2 * voxel);
          const z = z0 + Math.floor(i / n) * size - voxel + (Math.floor(k / 13) / 12) * (size + 2 * voxel);
          const macro = getMacroElevation(x, z);
          for (const y of [macro + LOCAL_Y_MIN, macro + LOCAL_Y_MIN + LOCAL_Y_SPAN]) {
            const out = Math.hypot(x - s.x, y - s.y, z - s.z) - s.radius;
            assert.ok(out <= 0, `voxel ${voxel}, sector ${i} at ${cx}, ${cz}: ${out.toFixed(0)}m outside`);
          }
        }
      });
    }
  }
});

test('only sectors that lie wholly in the hole are left out', () => {
  // Same rule as the vertex shader: a cell is covered when it lies strictly between the ends
  const g = 160, sector = 32, n = sectorsPerSide(g, sector);
  for (const hole of [{ x: 31, y: 97, z: 31.5, w: 128 }, { x: 32, y: 128, z: 0, w: 160 }, { x: 1, y: 0, z: 1, w: 0 }]) {
    for (let i = 0; i < n * n; i++) {
      let all = true;
      for (let c = 0; c < sector ** 2; c++) {
        const x = (i % n) * sector + (c % sector), z = Math.floor(i / n) * sector + Math.floor(c / sector);
        if (!(x > hole.x && x < hole.y && z > hole.z && z < hole.w)) { all = false; break; }
      }
      assert.equal(sectorCovered(i, g, sector, hole), all, `sector ${i}`);
    }
  }
});

test('tiles cover each sector once, those next to the player first', () => {
  const [ring0] = tilesNearestFirst(128, 128, 32);
  assert.equal(new Set(ring0.map(String)).size, 16);
  assert.deepEqual(ring0.slice(0, 4).map(String).sort(), ['32,32', '32,64', '64,32', '64,64']);
  assert.deepEqual(tilesNearestFirst(192, 32, 32)[7], [[32, 32]]);
});
