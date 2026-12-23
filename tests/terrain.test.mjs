import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import * as THREE from 'three/webgpu';
import { ChunkCollider, CollisionCache, rockAlong, rockBetween } from '../src/collision.js';
import { CLIMB_RANGE } from '../src/climbing.js';
import {
  buildCollisionChunks, CANYON, CHUNK_WORLD_SIZE, findTopSurfaceY, sampleWorldDensity, SPAWN_X, SPAWN_Z,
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
  assert.equal(hash.digest('hex').slice(0, 16), '7e32c394ac35f026');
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
  // Tower sites in each kind of terrain
  for (const [x, z] of [[-380, 1030], [240, -4456], [610, 5971], [150, 6830], [501, 3239]]) {
    const cx = Math.floor(x / CHUNK_WORLD_SIZE), cz = Math.floor(z / CHUNK_WORLD_SIZE);
    const [{ positions }] = buildCollisionChunks(cx, cz);
    const collider = new ChunkCollider(cx, cz, positions);
    const ray = new THREE.Raycaster(new THREE.Vector3(x, 5000, z), new THREE.Vector3(0, -1, 0));
    const y = findTopSurfaceY(x, z);
    const error = Math.min(...ray.intersectObject(collider).map((h) => Math.abs(h.point.y - y)));
    assert.ok(error < 1.5, `${x},${z}: ${error.toFixed(1)}m from the nearest floor`);
  }
});

test('canyon walls have a ledge within reach of one stamina bar', () => {
  assert.ok(CANYON.LEDGE_HEIGHT <= CLIMB_RANGE - 5);
});

// Regression: rock drawn right in front of the player did not hide them, because only the raw density was asked
test('drawn rock hides the player from the Arbiter', () => {
  const cache = new CollisionCache(null, 0);
  cache.loadNow(54.9, -5696.6);
  const eye = new THREE.Vector3(0, 1920, -7500);
  for (const y of [358.7, 359.5, 360.4]) {
    assert.ok(rockBetween(cache, eye, new THREE.Vector3(54.9, y, -5696.6), 260), `height ${y}`);
  }
  // Chunks away from the Arbiter may still be streaming in
  const [cx, cz] = chunkOf(54.9, -5696.6);
  for (let dx = -1; dx <= 1; dx++) cache.chunks.delete(`${cx + dx},${cz + 1}`);
  assert.ok(rockBetween(cache, eye, new THREE.Vector3(54.9, 360.4, -5696.6), 260), 'with chunks behind missing');
  assert.ok(!rockBetween(cache, eye, new THREE.Vector3(54.9, 460, -5696.6), 260), 'high above the ground');
});

// Regression: towers saw the player by the mesh but stopped the beam by raw density, so aimed shots ended in clear air
test('a laser reaches a player the tower can see', () => {
  for (const [tx, tz, x, y, z] of [[1126, 2164, 1453.9, 648.9, 1880], [-430, -6560, -495, 148.8, -6669.7]]) {
    const cache = new CollisionCache(() => ({ postMessage() {} }));
    cache.loadNow(x, z);
    const eye = new THREE.Vector3(x, y, z);
    let seen = 0;
    for (let h = 40; h <= 80; h += 5) {
      const from = new THREE.Vector3(tx, findTopSurfaceY(tx, tz) + h, tz);
      if (rockBetween(cache, from, eye, 14)) continue;
      seen++;
      const dist = from.distanceTo(eye);
      const hit = rockAlong(cache, from, eye.clone().sub(from).normalize(), 14, dist);
      assert.ok(hit < 0 || hit > dist - 1.3, `tower ${tx}, height ${h}: beam stops ${dist - hit}m short`);
    }
    assert.ok(seen > 0, `tower ${tx} sees the player from some height`);
  }
});
