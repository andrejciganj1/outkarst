import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three/webgpu';

globalThis.window ??= { addEventListener() {} };
globalThis.document ??= { pointerLockElement: null };
const { Player } = await import('../src/player.js');
const { LaserTowerManager } = await import('../src/towers.js');

const manager = new LaserTowerManager(new THREE.Scene(), { registerExtraSolids() {} });
const tower = manager.towers[0];
manager.towers = [tower];

// One shot at a player with the real movement, on a plane through the foot of the tower that rises by `slope` along x.
// The keys are `before` until `react` seconds after the lock, then `after`. Yaw 0 looks along -z, across the line of fire.
function shot({ before = [], after = before, react = 0.25, distance = 300, yaw = 0, slope = 0, fps = 60 }) {
  const { x, y, z } = tower;
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(4000, 4000).rotateX(-Math.PI / 2).rotateZ(Math.atan(slope)));
  floor.position.set(x, y, z);
  floor.updateMatrixWorld();
  manager._hasLineOfSight = () => true;
  manager._clipBeamEnd = (from, to, end) => {
    const dir = to.clone().sub(from).normalize();
    const fall = slope * dir.x - dir.y;
    end.copy(from).addScaledVector(dir, fall > 0 ? Math.min(1350, (from.y - y) / fall) : 1350);
  };
  manager.reset();
  const world = { getCollisionMeshesNear: () => [floor], ensureChunksAround() {} };
  const player = new Player(new THREE.PerspectiveCamera(), world, new THREE.Scene(), { x: x + distance, y: y + slope * distance + 0.05, z, yaw });
  const press = (keys) => { for (const key in player.keys) player.keys[key] = keys.includes(key); };
  const dt = 1 / fps;
  let hit = false, locked = 0;
  press(before);
  for (let i = 0; i < fps / 2; i++) player.update(dt); // Up to speed before it notices
  for (let i = 0; i < fps * 3 && tower.state !== 'COOLDOWN'; i++) {
    if (tower.state === 'LOCKED_AIM' && (locked += dt) >= react) press(after);
    player.update(dt);
    manager.update(dt, i * dt, player, { onLaserHitPlayer: () => { hit = true; } });
  }
  assert.equal(tower.state, 'COOLDOWN', 'it fired');
  return hit;
}

const RUN = ['forward', 'sprint'];
const everywhere = (check) => {
  for (const distance of [60, 300, 900]) for (const fps of [30, 60, 144]) check({ distance, fps });
};

test('a laser hits whoever stands still or keeps going, hopping or not', () => {
  everywhere((at) => {
    for (const before of [[], ['forward'], RUN, ['forward', 'crouch'], [...RUN, 'jump']]) {
      for (const yaw of [0, 0.8, Math.PI / 2, -Math.PI / 2]) {
        assert.ok(shot({ ...at, before, yaw }), `missed: ${before} yaw ${yaw} ${JSON.stringify(at)}`);
      }
    }
  });
});

test('a laser also hits on a slope, uphill and downhill', () => {
  for (const yaw of [0.8, -0.8, Math.PI / 2, -Math.PI / 2]) {
    assert.ok(shot({ before: RUN, yaw, slope: 0.08 }), `missed at yaw ${yaw}`);
  }
});

test('a change of direction after the lock makes a laser miss', () => {
  everywhere((at) => {
    assert.ok(!shot({ ...at, before: RUN, after: ['backward', 'sprint'] }), `reversing a sprint ${JSON.stringify(at)}`);
    assert.ok(!shot({ ...at, before: RUN, after: [] }), `stopping a sprint ${JSON.stringify(at)}`);
    assert.ok(!shot({ ...at, before: ['forward'], after: ['backward'] }), `reversing a walk ${JSON.stringify(at)}`);
    assert.ok(!shot({ ...at, after: RUN }), `sprinting off from standing ${JSON.stringify(at)}`);
    assert.ok(!shot({ ...at, before: RUN, after: ['right', 'sprint'], yaw: Math.PI / 2 }), `turning off a run at it ${JSON.stringify(at)}`);
  });
});

test('between shots the eye stays on the player, or on where they went out of sight', () => {
  const { x, y, z } = tower, dt = 1 / 60;
  const head = new THREE.Vector3(), position = new THREE.Vector3(), look = new THREE.Vector3();
  const player = { position, velocity: new THREE.Vector3(), isGrounded: true, getVisibilityPoint: () => head };
  const off = (at) => look.set(0, 0, 1).applyQuaternion(tower.gaze).angleTo(at.clone().sub(tower.emitterPos));
  for (const hides of [false, true]) {
    let seen = true, shots = 0, last = '', worst = 0, starts = [];
    const corner = new THREE.Vector3();
    manager._hasLineOfSight = () => seen;
    manager._clipBeamEnd = (_from, to, end) => end.copy(to);
    manager.reset();
    for (let i = 0; i < 60 * 6.5; i++) {
      const a = i * dt * 0.05; // Walks around the tower at 300m
      position.set(x + 300 * Math.cos(a), y, z + 300 * Math.sin(a));
      head.copy(position).setY(y + 1.5);
      manager.update(dt, i * dt, player, { onLaserFire: () => { shots++; starts.push(i * dt); } });
      if (last === 'FIRING' && tower.state === 'COOLDOWN' && hides) { seen = false; corner.copy(head); }
      last = tower.state;
      if (shots && (!hides || tower.state === 'COOLDOWN')) worst = Math.max(worst, off(hides ? corner : head));
    }
    assert.ok(worst < 0.06, `looked ${worst.toFixed(2)} rad away${hides ? ' from the corner' : ''}`);
    if (hides) assert.ok(shots === 1 && off(corner) > 0.2, 'goes back to sweeping the land');
    else assert.ok(shots === 2 && Math.abs(starts[1] - starts[0] - 3.35) < 0.12, `shots at ${starts}`);
  }
});
