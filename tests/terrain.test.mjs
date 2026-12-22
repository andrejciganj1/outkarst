import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import {
  buildCollisionChunks, CHUNK_WORLD_SIZE, findTopSurfaceY, sampleWorldDensity, SPAWN_X, SPAWN_Z,
} from '../src/terrainMath.js';

const chunkOf = (x, z) => [Math.floor(x / CHUNK_WORLD_SIZE), Math.floor(z / CHUNK_WORLD_SIZE)];

// Saves store absolute coordinates and towers sit at fixed spots, so an accidental change to the world buries
// players. If the change is deliberate: update this hash, bump SAVE_KEY in main.js and re-run `npm run verify`.
test('the world is unchanged', () => {
  const hash = createHash('sha256');
  for (let i = 0; i < 3000; i++) {
    const x = ((i * 7919) % 10000) - 5000;
    const z = ((i * 104729) % 20000) - 10000;
    const y = (i * 37) % 1100;
    hash.update(`${Math.round(sampleWorldDensity(x, y, z) * 1000)},`);
  }
  assert.equal(hash.digest('hex').slice(0, 16), '6952dc920b4a1e70');
});

// Regression: grounding used to look at one chunk only, so cliffs anchored next door were drawn but not solid.
test('a chunk has the same collision whether built alone or with its neighbours', () => {
  for (const [x, z] of [[-263, 5200], [600, -4600]]) {
    const [cx, cz] = chunkOf(x, z);
    const [alone] = buildCollisionChunks(cx, cz);
    const together = buildCollisionChunks(cx - 1, cz - 1, 3)[4];
    assert.equal(together.cx, cx);
    assert.equal(alone.positions.length, together.positions.length);
  }
});

test('there is solid ground at the spawn point', () => {
  const y = findTopSurfaceY(SPAWN_X, SPAWN_Z);
  assert.ok(sampleWorldDensity(SPAWN_X, y - 2, SPAWN_Z) > 0);
  assert.ok(sampleWorldDensity(SPAWN_X, y + 2, SPAWN_Z) <= 0);
});
