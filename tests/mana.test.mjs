import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three/webgpu';
import { MANA_FOR_CLIMBING, MANA_FOR_FULL, MANA_FOR_HOOK, MANA_SITES, ManaField, maxStaminaFor, pointerPlace, START_STAMINA } from '../src/mana.js';
import { CAVE_TRAILS } from '../src/caveTrails.js';
import { ChunkCollider } from '../src/collision.js';
import { buildCollisionChunks, CHUNK_WORLD_SIZE, regionTint } from '../src/terrainMath.js';

test('three mana in every kind of terrain, each on open ground', () => {
  const counts = {};
  const ray = new THREE.Raycaster();
  for (const { id, region, x, y, z } of MANA_SITES) {
    counts[region] = (counts[region] ?? 0) + 1;
    assert.ok(regionTint(x, z)[region] > 0.85, `${id} is not in ${region}`);
    const cx = Math.floor(x / CHUNK_WORLD_SIZE), cz = Math.floor(z / CHUNK_WORLD_SIZE);
    const rock = buildCollisionChunks(cx, cz, 1).filter((c) => c.positions).map((c) => new ChunkCollider(c.cx, c.cz, c.positions));
    ray.set(new THREE.Vector3(x, y + 5, z), new THREE.Vector3(0, -1, 0));
    const floor = ray.intersectObjects(rock, false)[0]?.point.y;
    assert.ok(Math.abs(floor - y) < 1.5, `${id}: ground at ${floor}, not ${y}`);
  }
  assert.deepEqual(counts, { shelves: 3, warm: 3, caves: 3, spires: 3, arches: 3, dunes: 3, crater: 3 });
});

test('the trails through the caves lie on the ground and lead to the cave mana', () => {
  const ray = new THREE.Raycaster();
  for (const trail of CAVE_TRAILS) {
    for (let k = 0; k < trail.length; k += 12) {
      const [x, y, z] = trail[k];
      const cx = Math.floor(x / CHUNK_WORLD_SIZE), cz = Math.floor(z / CHUNK_WORLD_SIZE);
      const rock = buildCollisionChunks(cx, cz, 1).filter((c) => c.positions).map((c) => new ChunkCollider(c.cx, c.cz, c.positions));
      ray.set(new THREE.Vector3(x, y + 4, z), new THREE.Vector3(0, -1, 0));
      const floor = ray.intersectObjects(rock, false)[0]?.point.y;
      assert.ok(Math.abs(floor - y) < 1, `ground at ${floor}, not ${y}, at ${x}, ${z}`);
    }
  }
  for (const { id, region, x, y, z } of MANA_SITES) {
    if (region !== 'caves') continue;
    assert.ok(CAVE_TRAILS.flat().some((p) => Math.hypot(p[0] - x, p[1] - y, p[2] - z) < 20), `${id} is not on a trail`);
  }
});

test('collecting mana raises the stamina bar up to a full one, and is saved', () => {
  const player = { position: new THREE.Vector3(0, 0, 0), stamina: 1, maxStamina: 1 };
  const mana = new ManaField(new THREE.Scene(), player);
  assert.equal(player.maxStamina, START_STAMINA);
  assert.equal(player.stamina, START_STAMINA);
  for (let n = 1; n <= MANA_SITES.length; n++) {
    const site = mana.nearest ?? mana.orbs.find((orb) => !orb.taken);
    player.position.set(site.x, site.y, site.z);
    player.stamina = 0;
    mana.update(1 / 60, 0);
    assert.equal(mana.count, n);
    assert.equal(player.stamina, player.maxStamina);
    assert.equal(player.maxStamina, maxStaminaFor(n));
    assert.equal(player.canClimb, n >= MANA_FOR_CLIMBING);
    assert.equal(player.canHook, n >= MANA_FOR_HOOK);
    assert.equal(mana.last.id, site.id);
    assert.equal(mana.nearest === null, n >= MANA_FOR_FULL);
    if (n === 5) {
      const saved = mana.getSaveState();
      mana.reset();
      assert.ok(mana.count === 0 && mana.last === null && !player.canClimb && !player.canHook);
      mana.loadSaveState(saved);
      assert.ok(mana.count === 5 && mana.last.id === site.id && player.canHook);
    }
  }
  assert.equal(player.maxStamina, 1);
});

test('a save from before mana keeps climbing and the hook', () => {
  const player = { position: new THREE.Vector3(), stamina: 1, maxStamina: 1 };
  new ManaField(new THREE.Scene(), player).loadSaveState(undefined);
  assert.ok(player.canClimb && player.canHook);
});

test('the pointer sits on what is in view and at the edge otherwise', () => {
  const camera = new THREE.PerspectiveCamera(64, 16 / 9, 0.1, 100); // Looks along -z
  camera.updateMatrixWorld();
  const at = (x, y, z) => pointerPlace(new THREE.Vector3(x, y, z), camera);
  const ahead = at(0, 0, -50);
  assert.ok(!ahead.outside && ahead.x === 0.5 && ahead.y === 0.5);
  assert.ok(at(50, 0, -10).outside && at(50, 0, -10).x > 0.8);
  assert.ok(at(-50, 0, -10).x < 0.2);
  for (const p of [at(20, 0, 30), at(-20, 0, 30), at(0, 0, 30)]) assert.ok(p.outside && p.y > 0.75 && p.x >= 0 && p.x <= 1);
  assert.ok(at(20, 0, 30).x > 0.5 && at(-20, 0, 30).x < 0.5);
});
