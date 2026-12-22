import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import * as THREE from 'three/webgpu';
import { ChunkCollider } from '../src/collision.js';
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
// Chunks (-37, -20) and (10, -11) also differed between streaming (built alone) and loading (built 3x3).
test('a chunk has the same collision whether built alone or with its neighbours', () => {
  for (const [cx, cz] of [chunkOf(-263, 5200), [-37, -20], [10, -11]]) {
    const [alone] = buildCollisionChunks(cx, cz);
    const together = buildCollisionChunks(cx - 1, cz - 1, 3)[4];
    assert.equal(together.cx, cx);
    assert.equal(alone.positions.length, together.positions.length, `chunk ${cx},${cz}`);
    const same = alone.positions.every((v, i) => Math.abs(v - together.positions[i]) < 0.01);
    assert.ok(same, `chunk ${cx},${cz}: vertices differ`);
  }
});

test('there is solid ground at the spawn point', () => {
  const y = findTopSurfaceY(SPAWN_X, SPAWN_Z);
  assert.ok(sampleWorldDensity(SPAWN_X, y - 2, SPAWN_Z) > 0);
  assert.ok(sampleWorldDensity(SPAWN_X, y + 2, SPAWN_Z) <= 0);
});

test('findTopSurfaceY lands on the collision mesh, on open floors and in rough rock', () => {
  // Tower sites that used to hover 12m up or sink 7m into the rock, and a spot where the player spawned inside rock
  for (const [x, z] of [[-380, 1850], [240, -5450], [640, 8420], [85, 9720], [540, 4850]]) {
    const cx = Math.floor(x / CHUNK_WORLD_SIZE), cz = Math.floor(z / CHUNK_WORLD_SIZE);
    const [{ positions }] = buildCollisionChunks(cx, cz);
    const collider = new ChunkCollider(cx, cz, positions);
    const ray = new THREE.Raycaster(new THREE.Vector3(x, 5000, z), new THREE.Vector3(0, -1, 0));
    const y = findTopSurfaceY(x, z);
    const error = Math.min(...ray.intersectObject(collider).map((h) => Math.abs(h.point.y - y)));
    assert.ok(error < 1.5, `${x},${z}: ${error.toFixed(1)}m from the nearest floor`);
  }
});
