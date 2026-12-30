import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three/webgpu';
import { ChunkCollider, CollisionCache } from '../src/collision.js';
import { buildCollisionChunks, CHUNK_WORLD_SIZE } from '../src/terrainMath.js';

function seededRandom(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

test('ChunkCollider returns the same nearest hit as a plain THREE.Mesh', () => {
  const cx = -3, cz = 47;
  const [{ positions }] = buildCollisionChunks(cx, cz);
  const geo = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.computeBoundingBox();
  const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial());
  const collider = new ChunkCollider(cx, cz, positions);
  const { min, max } = geo.boundingBox;
  const rnd = seededRandom(1);
  const rc = new THREE.Raycaster();
  let hitCount = 0;
  for (let i = 0; i < 1500; i++) {
    // Origins reach outside the chunk; a third of the rays are vertical, as in the floor and ceiling checks
    const pad = 20;
    const origin = new THREE.Vector3(
      min.x - pad + rnd() * (max.x - min.x + 2 * pad),
      min.y + rnd() * (max.y - min.y),
      min.z - pad + rnd() * (max.z - min.z + 2 * pad)
    );
    const dir = i % 3 === 0
      ? new THREE.Vector3(0, i % 2 ? 1 : -1, 0)
      : new THREE.Vector3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).normalize();
    rc.set(origin, dir);
    rc.near = 0.02;
    rc.far = [Infinity, 10, 85][i % 3];
    const [expected] = rc.intersectObject(mesh, false);
    const [actual] = rc.intersectObject(collider, false);
    assert.equal(actual === undefined, expected === undefined, `ray ${i}: hit/miss differs`);
    if (!expected) continue;
    hitCount++;
    assert.ok(Math.abs(actual.distance - expected.distance) < 1e-6, `ray ${i}: distance differs`);
    // Rays through a shared edge may report either triangle, so normals are only compared for facing
    assert.ok(actual.face.normal.dot(dir) <= 0, `ray ${i}: normal faces away`);
  }
  assert.ok(hitCount > 100, `only ${hitCount} rays hit; the comparison is not meaningful`);
});

// Worker stand-in whose jobs finish only when the test says so
function fakeWorkers() {
  const jobs = [];
  const create = () => {
    const w = { postMessage: (job) => jobs.push({ w, job }) };
    return w;
  };
  const finish = () => {
    const { w, job } = jobs.shift();
    w.onmessage({ data: { ...job, positions: new Float32Array(9) } });
  };
  return { create, jobs, finish, finishAll: () => { while (jobs.length) finish(); } };
}

const at = (chunk) => (chunk + 0.5) * CHUNK_WORLD_SIZE;

// Regression: chunks still queued when the player changed chunk stayed marked as in flight, so they were never
// requested again and the ground there was missing for the rest of the session.
test('chunks dropped from the queue are requested again', () => {
  const workers = fakeWorkers();
  const cache = new CollisionCache(workers.create);
  cache.update(at(0), at(0)); // 3 jobs start, 6 wait
  cache.update(at(5), at(0)); // the 6 waiting are dropped
  cache.update(at(0), at(0));
  workers.finishAll();
  assert.equal(cache.meshesNear(at(0), at(0)).length, 9);
});

test('a failed chunk does not block the queue and is retried on the next chunk change', () => {
  const workers = fakeWorkers();
  const cache = new CollisionCache(workers.create);
  const { error } = console;
  console.error = () => {};
  cache.update(at(0), at(0));
  workers.jobs.shift().w.onerror({ message: 'boom' });
  console.error = error;
  workers.finishAll();
  assert.equal(cache.meshesNear(at(0), at(0)).length, 8);
  cache.update(at(0), at(1));
  cache.update(at(0), at(0));
  workers.finishAll();
  assert.equal(cache.meshesNear(at(0), at(0)).length, 9);
});

test('loadNow fills all nine chunks synchronously', () => {
  const cache = new CollisionCache(fakeWorkers().create);
  cache.loadNow(-40, 10460);
  assert.equal(cache.meshesNear(-40, 10460).length, 9);
});

test('prepared places are ready at once, and what the player needs now is built first', () => {
  const workers = fakeWorkers();
  const cache = new CollisionCache(workers.create);
  cache.update(at(0), at(0));
  cache.prepare([{ x: at(20), z: at(5) }, { x: at(1), z: at(0) }]);
  const order = [];
  while (workers.jobs.length) { order.push(workers.jobs[0].job.cx); workers.finish(); }
  assert.ok(order.slice(0, 9).every((cx) => Math.abs(cx) <= 1), `built in the order ${order}`);
  assert.equal(order.length, 9 + 9 + 3, 'chunks shared between places are built once');
  const { mesh } = cache.ahead.get('20,5');
  cache.loadNow(at(20), at(5));
  assert.equal(cache.chunks.get('20,5').mesh, mesh, 'built again');
  assert.equal(cache.meshesNear(at(20), at(5)).length, 9);
});

test('a jump before the chunks are ready still finds the ground', () => {
  const workers = fakeWorkers();
  const cache = new CollisionCache(workers.create);
  cache.prepare([{ x: -40, z: 7500 }]);
  workers.finish();
  cache.loadNow(-40, 7500);
  assert.equal(cache.meshesNear(-40, 7500).length, 9);
  workers.finishAll(); // Late results change nothing
  assert.equal(cache.meshesNear(-40, 7500).length, 9);
});

test('a chunk that fails while preparing is not tried for ever', () => {
  const workers = fakeWorkers();
  const cache = new CollisionCache(workers.create, 1);
  const { error } = console;
  console.error = () => {};
  cache.prepare([{ x: at(3), z: at(3) }]);
  let tries = 0;
  while (workers.jobs.length && tries < 50) { tries++; workers.jobs.shift().w.onerror({ message: 'boom' }); }
  console.error = error;
  assert.equal(tries, 9);
});
