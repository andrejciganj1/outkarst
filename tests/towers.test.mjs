import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three/webgpu';
import { ChunkCollider } from '../src/collision.js';
import { buildCollisionChunks, CHUNK_WORLD_SIZE } from '../src/terrainMath.js';

globalThis.window ??= { addEventListener() {} };
globalThis.document ??= { pointerLockElement: null };
const { Player } = await import('../src/player.js');
const { LaserTowerManager } = await import('../src/towers.js');
const { BoltTowerManager } = await import('../src/boltTowers.js');

// Regression: a deck over the last flight used to stop everyone just below the top, on every tower
test('every tower can be walked up, from the ground to the top', () => {
  const solids = [];
  const world = { registerExtraSolids: (meshes) => solids.push(meshes) };
  const towers = [...new LaserTowerManager(new THREE.Scene(), world).towers, ...new BoltTowerManager(new THREE.Scene(), world).towers];
  const R = 9.1; // Middle of the ramp
  const paths = {
    laser: [[-R - 10, R], [-R, R], [R, R], [R, -R], [-R, -R], [-R, R], [0, 0]],
    hydra: [[-R - 10, R], [-R, R], [R, R], [5.5, 3], [5.5, -5.5], [-5.5, -5.5]], // Up, and around the necks
    fork: [[-R - 10, R], [-R, R], [R, R], [R, -R], [-R, -R], [-5.6, -5.6], [5.6, -5.6], [5.6, 5.6]], // Up, and around the pillar
    spire: [[-R - 10, R], [-R, R], [R, R], [R, -R], [3, -5.8], [-5.8, -5.8]],
  };
  const ray = new THREE.Raycaster();
  towers.forEach((tower, i) => {
    const { x, y, z } = tower;
    const path = paths[tower.kind ?? 'laser'];
    const cx = Math.floor(x / CHUNK_WORLD_SIZE), cz = Math.floor(z / CHUNK_WORLD_SIZE);
    const rock = buildCollisionChunks(cx - 1, cz - 1, 3)
      .filter((c) => c.positions).map((c) => new ChunkCollider(c.cx, c.cz, c.positions));
    const world = { getCollisionMeshesNear: () => [...rock, ...solids[i]], ensureChunksAround() {} };
    ray.set(new THREE.Vector3(x - 48, y + 60, z + R), new THREE.Vector3(0, -1, 0));
    const floor = ray.intersectObjects(rock, false).map((h) => h.point.y).reduce((a, b) => (Math.abs(a - y) < Math.abs(b - y) ? a : b));
    const player = new Player(new THREE.PerspectiveCamera(), world, new THREE.Scene(), { x: x - 48, y: floor + 0.2, z: z + R, yaw: 0 });
    player.keys.forward = true;
    let next = 0;
    for (let f = 0; f < 40 * 60 && next < path.length; f++) {
      const dx = x + path[next][0] - player.position.x, dz = z + path[next][1] - player.position.z;
      if (Math.hypot(dx, dz) < 1.6) { next++; continue; }
      player.yaw = Math.atan2(-dx, -dz);
      player.update(1 / 60);
    }
    assert.equal(next, path.length, `${tower.id}: stuck before point ${next}`);
    assert.ok(player.position.y >= tower.platformY - 2.5, `${tower.id}: not on top`);
  });
});
