import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three/webgpu';

globalThis.window ??= { addEventListener() {} };
globalThis.document ??= { pointerLockElement: null };
const { Player } = await import('../src/player.js');
const { LaserTowerManager } = await import('../src/towers.js');
const { BoltTowerManager } = await import('../src/boltTowers.js');
const { ARENAS, buildArena, CENTER } = await import('../src/studio/arena.js');
const { getMacroElevation } = await import('../src/terrainMath.js');

const DT = 1 / 60;

function enter(arena, spawn = {}) {
  const world = buildArena(arena), scene = new THREE.Scene();
  const lasers = new LaserTowerManager(scene, world, world.lasers), bolts = new BoltTowerManager(scene, world, world.bolts);
  const player = new Player(new THREE.PerspectiveCamera(), world, scene, { ...world.spawn, ...spawn });
  const seen = { fired: 0, hits: 0 };
  let elapsed = 0;
  const run = (seconds, move = () => {}) => {
    for (let t = 0; t < seconds; t += DT) {
      move(player, t);
      player.update(DT);
      world.keepInside(player.position);
      elapsed += DT;
      lasers.update(DT, elapsed, player, { onLaserFire: () => seen.fired++, onLaserHitPlayer: () => seen.hits++ });
      bolts.update(DT, elapsed, player, { onFire: () => seen.fired++, onHit: () => seen.hits++ });
    }
    return seen;
  };
  return { world, player, lasers, bolts, run };
}

test('the arenas float where the terrain has no say', () => {
  for (const { radius } of ARENAS) {
    for (let a = 0; a < 6; a += 0.2) {
      const x = CENTER.x + Math.cos(a) * (radius + 40), z = CENTER.z + Math.sin(a) * (radius + 40);
      assert.ok(CENTER.y - 20 - getMacroElevation(x, z) > 455);
    }
  }
});

test('in every arena the towers hit someone who waits at the start', () => {
  for (const arena of ARENAS) {
    const { run, player } = enter(arena);
    const { fired, hits } = run(18);
    assert.ok(player.isGrounded && Math.abs(player.position.y - CENTER.y) < 4, `${arena.name}: stands on the ground`);
    assert.ok(fired > 0 && hits > 0, `${arena.name}: ${fired} shots, ${hits} hits`);
  }
});

test('the rocks are cover', () => {
  for (const arena of ARENAS.slice(0, 4)) {
    const [[, tx, tz]] = arena.towers, [x, z, half] = arena.rocks[0]; // Right behind the first rock
    const away = Math.hypot(x - tx, z - tz), out = half + 2.5;
    const spot = { x: CENTER.x + x + ((x - tx) / away) * out, z: CENTER.z + z + ((z - tz) / away) * out, y: CENTER.y + 3 };
    const { run } = enter(arena, spot);
    assert.equal(run(12).hits, 0, arena.name);
  }
});

test('each tower can be walked up and disabled', () => {
  for (const arena of ARENAS) {
    const { player, lasers, bolts, run } = enter(arena);
    for (const tower of [...lasers.towers, ...bolts.towers]) {
      const R = 9.1, flights = Math.round((tower.platformY - tower.y - 0.9) / 6);
      const corners = [[-R, R], [R, R], [R, -R], [-R, -R], [-R, R]].slice(0, flights + 1);
      const deck = corners.at(-1).map((v) => v * 0.55);
      player.reset({ x: tower.x - 42, y: CENTER.y + 3, z: tower.z + R, yaw: 0 });
      for (const [x, z] of [...corners, deck]) {
        run(9, ({ position, keys }) => {
          const dx = tower.x + x - position.x, dz = tower.z + z - position.z;
          keys.forward = Math.hypot(dx, dz) > 0.6;
          player.yaw = Math.atan2(-dx, -dz);
        });
      }
      const manager = tower.kind ? bolts : lasers;
      assert.equal(manager.nearbyDisableTower, tower, `${arena.name}: ${tower.kind ?? 'laser'} at ${(player.position.y - tower.platformY).toFixed(1)}m from the deck`);
      assert.ok(manager.disableNearbyTower());
      tower.disabled = false;
    }
  }
});

test('nobody gets out over the rim', () => {
  const { player, run, world } = enter(ARENAS[0]);
  for (const angle of [0, 1.3, 2.9, 4.4]) {
    player.reset({ ...world.spawn, x: CENTER.x + Math.sin(angle) * -132, z: CENTER.z + Math.cos(angle) * -132, y: CENTER.y + 50, yaw: angle });
    run(4, ({ keys }) => { keys.forward = keys.sprint = true; });
    assert.ok(player.position.y > CENTER.y - 3, `fell out at ${angle}`);
  }
});
