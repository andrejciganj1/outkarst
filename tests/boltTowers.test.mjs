import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three/webgpu';
import { CollisionCache } from '../src/collision.js';
import { MANA_SITES } from '../src/mana.js';

globalThis.window ??= { addEventListener() {} };
globalThis.document ??= { pointerLockElement: null };
const { BOLT_TOWERS, BoltTowerManager, FORK, SPIRE } = await import('../src/boltTowers.js');
const { LaserTowerManager } = await import('../src/towers.js');

const DT = 1 / 60;

// One tower over a flat plain, and a player 200m away. move(player, time) sets the velocity
function duel(kind, { move = () => {}, sees = () => true, seconds = 14, distance = 200 } = {}) {
  const world = {
    registerExtraSolids() {}, getExtraSolidsBetween: () => [], collision: new CollisionCache(() => ({ postMessage() {} })),
  };
  const manager = new BoltTowerManager(new THREE.Scene(), world, [{ id: 'q', kind, x: 140, z: 4086 }]);
  const [tower] = manager.towers;
  const ground = tower.y;
  let time = 0;
  manager._sees = manager._canSee = () => sees(time);
  manager.bolts._freeAlong = (bolt, max) => {
    const free = bolt.dir.y < 0 ? (bolt.pos.y - ground) / -bolt.dir.y : Infinity;
    return free < max ? Math.max(0, free) : Infinity;
  };
  const position = new THREE.Vector3(140 + distance, ground, 4086), velocity = new THREE.Vector3();
  const player = { position, velocity, getVisibilityPoint: () => position.clone().setY(ground + 1.5) };
  const result = { fired: 0, hits: 0, manager, tower, player };
  for (; time < seconds; time += DT) {
    move(player, time, manager);
    position.addScaledVector(velocity, DT);
    manager.update(DT, time, player, { onFire: () => result.fired++, onHit: () => result.hits++ });
    if (result.hits) break;
  }
  return result;
}

const nearestShard = ({ list }, position) => Math.min(Infinity, ...list.filter((b) => b.homing).map((b) => b.pos.distanceTo(position)));

test('every kind of tower hits someone who stands still', () => {
  for (const kind of ['hydra', 'spire', 'fork']) {
    const { fired, hits } = duel(kind);
    assert.ok(fired > 0 && hits === 1, `${kind}: ${fired} shots, ${hits} hits`);
  }
});

test('changing direction every second makes the bolts of a hydra miss', () => {
  let hits = 0;
  for (let run = 0; run < 20; run++) hits += duel('hydra', { move: ({ velocity }, t) => velocity.set(0, 0, Math.floor(t) % 2 ? 15 : -15), seconds: 5.5 }).hits;
  assert.ok(hits <= 3, `${hits} of 20 volleys hit`);
});

test('shards start out away from the player, then come round to them', () => {
  const start = new Map(), closest = new Map();
  let widest = 0;
  duel('spire', {
    seconds: 9,
    move: ({ position }, t, { bolts }) => {
      for (const bolt of bolts.list.filter((b) => b.homing)) {
        const angle = bolt.dir.angleTo(position.clone().sub(bolt.pos));
        if (!start.has(bolt)) start.set(bolt, angle);
        widest = Math.max(widest, Math.abs(bolt.pos.z - position.z)); // The player is straight along x from the tower
        closest.set(bolt, Math.min(closest.get(bolt) ?? Infinity, angle));
      }
    },
  });
  assert.equal(start.size, 3);
  for (const angle of start.values()) assert.ok(angle > 1, `starts ${angle.toFixed(2)} rad off the player`);
  for (const angle of closest.values()) assert.ok(angle < 0.1, `only comes within ${angle.toFixed(2)} rad`);
  assert.ok(widest > 30 && widest < 65, `swings out ${widest.toFixed(0)}m`);
});

test('turning round when a shard is near makes it miss, at a walk too', () => {
  for (const speed of [8, 15]) {
    let way = 1, turned = false;
    const { fired, hits } = duel('spire', {
      seconds: 13,
      move: ({ position, velocity }, t, { bolts }) => {
        const near = nearestShard(bolts, position);
        if (near < 45 && !turned) { way = -way; turned = true; }
        if (near > 70) turned = false;
        velocity.set(0, 0, speed * way);
      },
    });
    assert.ok(fired >= 3);
    assert.equal(hits, 0, `at ${speed} m/s`);
  }
});

test('a shard explodes where it lands: near is deadly, further away or behind rock is not', () => {
  const land = (x, wall = false) => {
    const { manager: { bolts }, tower } = duel('spire', { seconds: 0 });
    const y = tower.y, feet = new THREE.Vector3(x, y, 0), head = new THREE.Vector3(x, y + 1.5, 0);
    const toGround = bolts._freeAlong;
    // The wall stands 0.6m from where it lands, between there and the player
    bolts._freeAlong = (bolt, max) => (wall && bolt.dir.x > 0 && (0.6 - bolt.pos.x) / bolt.dir.x < max ? (0.6 - bolt.pos.x) / bolt.dir.x : toGround(bolt, max));
    bolts.launch({ from: new THREE.Vector3(0, y + 10, 0), dir: new THREE.Vector3(0, -1, 0), speed: 38, life: 3, turnRate: 0.001, blast: SPIRE.blast });
    let hits = 0, explosions = 0;
    for (let i = 0; i < 60; i++) bolts.update(DT, head, { feet, canSee: () => false, onHit: () => hits++, onImpact: (_, explodes) => { explosions += explodes; } });
    assert.equal(explosions, 1);
    assert.equal(bolts.list.length, 0);
    return hits;
  };
  assert.equal(land(2.7), 1);
  assert.equal(land(3.3), 0);
  assert.equal(land(2.7, true), 0);
});

test('a shard that loses sight of the player flies on straight', () => {
  const { fired, hits, manager } = duel('spire', {
    sees: (t) => t < 3.2, seconds: 8, move: ({ velocity }, t) => velocity.set(0, 0, t < 3.2 ? 0 : 15),
  });
  assert.ok(fired >= 3);
  assert.equal(hits, 0);
  assert.ok(manager.bolts.list.every((bolt) => !bolt.homing));
});

test('the beam of a fork never catches someone who keeps walking, whichever way they go', () => {
  for (const distance of [200, 400]) for (let k = 0; k < 8; k++) { // From far off the beam comes in low, all along the way to the tower
    const angle = (k / 8) * Math.PI * 2;
    const { fired, hits } = duel('fork', { distance, move: ({ velocity }) => velocity.set(Math.cos(angle) * 8, 0, Math.sin(angle) * 8), seconds: 18 });
    assert.ok(fired >= 1 || distance > 200);
    assert.equal(hits, 0, `walking at ${k * 45} degrees, ${distance}m away`);
  }
});

test('the beam of a fork follows without end, and stops for whoever gets out of its sight', () => {
  const circle = ({ velocity }, t) => velocity.set(Math.cos(t * 0.1) * 8, 0, Math.sin(t * 0.1) * 8);
  const long = duel('fork', { move: circle, seconds: 45 });
  assert.deepEqual([long.fired, long.hits, long.tower.state], [1, 0, 'FIRING']);
  const hidden = duel('fork', { move: circle, seconds: FORK.charge + 4, sees: (t) => t < FORK.charge + 1 });
  assert.equal(hidden.hits, 0);
  assert.notEqual(hidden.tower.state, 'FIRING');
  assert.equal(hidden.tower.sweep.mesh.visible, false);
});

test('the beam of a fork leaves a line on the ground, which goes away', () => {
  const seconds = FORK.charge + 8;
  const { manager, tower } = duel('fork', { move: ({ velocity }) => velocity.set(0, 0, 8), seconds });
  const pieces = manager.scorch.pieces(seconds);
  assert.ok(manager.scorch.smoke.mesh.visible, 'smokes');
  assert.ok(pieces.length > 10, `${pieces.length} pieces`);
  for (let i = 1; i < pieces.length; i++) assert.ok(Math.hypot(pieces[i].a.x - pieces[i - 1].b.x, pieces[i].a.z - pieces[i - 1].b.z) < 0.01, 'in one line');
  for (const { a } of pieces) assert.ok(Math.abs(a.y - tower.y) < 0.01, 'on the ground');
  for (const { b, sideB } of pieces) assert.ok(sideB.length() > 1 && Math.abs(sideB.y) < 0.01 && Math.abs(sideB.x) > Math.abs(sideB.z), `flat, across the way it went, at ${b.z}`);
  assert.ok(manager.scorch.mesh.visible);
  manager.scorch.update(0, seconds + 11);
  assert.equal(manager.scorch.mesh.visible, false);
  manager.scorch.update(0, seconds);
  manager.reset();
  assert.equal(manager.scorch.pieces(seconds).length, 0);
});

test('rock in the way of the beam of a fork protects the player behind it', () => {
  const { hits, tower } = duel('fork', { seconds: FORK.charge + 6, move: (_, t, { bolts }) => { bolts._freeAlong = () => 100; } });
  assert.equal(hits, 0);
  assert.ok(tower.sweep.end.distanceTo(tower.emitterPos) < 100.1);
});

// Regression: the beam went through its own ramp when it crept past the foot of the tower
test('the beam of a fork stops at its own ramp and deck, and leaves the ball freely', () => {
  let solids = [];
  const world = {
    registerExtraSolids: (meshes) => { solids = meshes; }, getExtraSolidsBetween: () => solids, collision: new CollisionCache(() => ({ postMessage() {} })),
  };
  const [tower] = new BoltTowerManager(new THREE.Scene(), world, [{ id: 'q', kind: 'fork', x: 140, z: 4086 }]).towers;
  const from = tower.emitterPos;
  const free = (x, y, z) => {
    const dir = new THREE.Vector3(tower.x + x, tower.y + y, tower.z + z).sub(from);
    const distance = dir.length();
    return tower.free(from, dir.normalize(), distance + 2) / distance;
  };
  assert.ok(free(5, 18, 5) < 1.05, 'the deck');
  assert.ok(free(12, 0, 0) < 0.9, 'the ground behind the ramp');
  for (let a = 0; a < 24; a++) { // Someone it can aim at is always further out than its own walls reach
    const angle = (a / 24) * Math.PI * 2;
    assert.ok(free(Math.cos(angle) * 60, 10, Math.sin(angle) * 60) > 0.5, `cut off at ${a * 15} degrees`);
  }
});

test('disabling a tower stops it and its shards, and is saved', () => {
  const { manager, tower, player } = duel('spire', { seconds: 3 });
  assert.ok(manager.bolts.list.some((bolt) => bolt.homing));
  player.position.set(tower.x + 6, tower.platformY - 0.9, tower.z);
  manager.update(DT, 3, player);
  assert.equal(manager.nearbyDisableTower, tower);
  assert.ok(manager.disableNearbyTower());
  manager.update(DT, 3, player);
  assert.ok(manager.bolts.list.every((bolt) => !bolt.homing));
  assert.deepEqual(manager.getSaveState(), ['q']);
  manager.reset();
  assert.deepEqual(manager.getSaveState(), []);
  manager.loadSaveState(['t0', 'q']); // Saves hold the laser towers in the same list
  assert.ok(tower.disabled);
  assert.equal(manager.bolts.list.length, 0);
});

// Regression: a hydra shot people on its own ramp, so it could hardly be disabled
test('a tower does not shoot at someone on its ramp, and is disabled from anywhere on the deck', () => {
  for (const kind of ['hydra', 'spire', 'fork']) {
    const { fired, manager, tower, player } = duel(kind, { move: ({ position }, t) => { if (t < 0.5) position.x = 140 - 36; } });
    assert.equal(fired, 0, kind);
    for (const [x, z] of [[7, 7], [-7, 7], [7, -7], [0, 7]]) {
      player.position.set(tower.x + x, tower.platformY - 0.9, tower.z + z);
      manager.update(DT, 20, player);
      assert.equal(manager.nearbyDisableTower, tower, `${kind} at ${x},${z}`);
    }
    player.position.set(tower.x - 11, tower.y + 2, tower.z + 9);
    manager.update(DT, 20, player);
    assert.equal(manager.nearbyDisableTower, null, `${kind} from the ground`);
  }
});

test('towers have their own ids and keep clear of each other and of mana', () => {
  const { towers } = new LaserTowerManager(new THREE.Scene(), { registerExtraSolids() {} });
  const all = [...towers, ...BOLT_TOWERS];
  assert.equal(new Set(all.map((t) => t.id)).size, all.length);
  for (const t of BOLT_TOWERS) {
    for (const o of [...all, ...MANA_SITES]) if (o.id !== t.id) assert.ok(Math.hypot(o.x - t.x, o.z - t.z) > 90, `${t.id} is too close to ${o.id}`);
  }
});
