import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three/webgpu';
import { ChunkCollider } from '../src/collision.js';
import { buildCollisionChunks, CHUNK_WORLD_SIZE, findTopSurfaceY } from '../src/terrainMath.js';

globalThis.window ??= { addEventListener() {} };
globalThis.document ??= { pointerLockElement: null };
const { Player } = await import('../src/player.js');
const { climbCost } = await import('../src/climbing.js');

// The real player on real terrain, holding forward (degrees of yaw) until they stand on a ledge or let go
function climb(x, y, z, yaw, { staminaAtGrab = null, maxStamina = 1, locked = false, seconds = 20, onWall = null, onFrame = null } = {}) {
  const cx = Math.floor(x / CHUNK_WORLD_SIZE), cz = Math.floor(z / CHUNK_WORLD_SIZE);
  const rock = buildCollisionChunks(cx - 1, cz - 1, 3)
    .filter((c) => c.positions).map((c) => new ChunkCollider(c.cx, c.cz, c.positions));
  const world = { getCollisionMeshesNear: () => rock.slice(), ensureChunksAround() {} };
  const player = new Player(new THREE.PerspectiveCamera(), world, new THREE.Scene(), { x, y, z, yaw: yaw * Math.PI / 180 });
  player.keys.forward = true;
  player.maxStamina = player.stamina = maxStamina;
  player.canClimb = player.canHook = !locked;
  let climbed = false, top = y, picks = 0, maxPickDistance = 0;
  for (let f = 0; f < seconds * 60; f++) {
    player.update(1 / 60, { onPick: () => picks++ });
    if (player.climber.active) maxPickDistance = Math.max(maxPickDistance, ...player.picks.hands.filter((h) => h.mesh.visible).map((h) => h.mesh.position.distanceTo(player.position)));
    top = Math.max(top, player.position.y);
    onFrame?.(player, rock);
    if (player.climber.active) {
      if (!climbed && staminaAtGrab !== null) player.stamina = staminaAtGrab;
      climbed = true;
      onWall?.(player);
    } else if (climbed && (!onWall || player.isGrounded)) break;
  }
  return { player, climbed, rise: top - y, picks, maxPickDistance };
}

const WALL = [-511, 1443.4, 6747.9, -125]; // 12m high, in the shelves
const STEEP_WALL = [-472.1, 1205.6, 6131.2, -109];

test('holding forward against a wall climbs it and ends standing on the ledge', () => {
  const { player, climbed, rise } = climb(...WALL);
  assert.ok(climbed);
  assert.ok(player.isGrounded, 'should stand on the ledge');
  assert.ok(rise > 9, `rose ${rise.toFixed(1)}m`);
  assert.ok(player.stamina < 0.8, 'climbing costs stamina');
});

test('the picks keep up with the climb and are put away after it', () => {
  const { player, rise, picks, maxPickDistance } = climb(...WALL);
  assert.ok(picks > rise / 2, `${picks} placements over ${rise.toFixed(1)}m`);
  assert.ok(maxPickDistance < 3.5, `a pick was left ${maxPickDistance.toFixed(1)}m away`);
  player.keys.forward = false;
  for (let f = 0; f < 30; f++) player.update(1 / 60);
  assert.ok(player.picks.hands.every((h) => !h.mesh.visible));
});

test('a short stamina bar climbs as far as a full one', () => {
  // Ledges are spaced for CLIMB_RANGE, so anything less would be a trap
  const full = climb(...STEEP_WALL, { staminaAtGrab: 0.2 });
  const short = climb(...STEEP_WALL, { staminaAtGrab: 0.2 * 0.4, maxStamina: 0.4 });
  assert.ok(Math.abs(full.rise - short.rise) < 1, `${full.rise.toFixed(1)}m and ${short.rise.toFixed(1)}m`);
});

test('climbing and the hook do nothing while locked', () => {
  let refused = false;
  const { climbed } = climb(...WALL, { seconds: 4, locked: true, onFrame: (p) => {
    refused ||= p.wallRefused;
    assert.equal(p.fireGrapple(), 'locked');
  } });
  assert.ok(!climbed && refused);
});

test('running out of stamina lets go of the wall', () => {
  const { player, climbed, rise } = climb(...STEEP_WALL, { staminaAtGrab: 0.2 });
  assert.ok(climbed);
  assert.ok(player.staminaExhausted && !player.climber.active);
  assert.ok(rise < 8, `rose ${rise.toFixed(1)}m`);
});

test('the camera stays out of the rock when climbing into an overhang', () => {
  const ray = new THREE.Raycaster(), chest = new THREE.Vector3(), dir = new THREE.Vector3();
  let frames = 0, through = 0;
  climb(-502.9, 1185.1, 6082.4, -166, { onFrame: ({ climber, position, camera }, rock) => {
    if (!climber.active) return;
    frames++;
    chest.copy(position).y += 0.7;
    dir.copy(camera.position).sub(chest);
    ray.far = dir.length() + 0.3;
    ray.set(chest, dir.normalize());
    if (ray.intersectObjects(rock, false).length > 0) through++;
  } });
  assert.ok(frames > 30, 'should climb');
  assert.equal(through, 0);
});

test('hopping up a wall is not a way around stamina', () => {
  const { player, rise } = climb(...WALL, { staminaAtGrab: 0.5, onWall: (p) => { p.keys.jump = true; } });
  assert.ok(player.stamina < 0.3 && rise < 12, `rose ${rise.toFixed(1)}m with ${player.stamina.toFixed(2)} left`);
});

test('the grappling hook recovers while climbing', () => {
  let frames = 0;
  climb(...WALL, { onWall: (p) => {
    if (frames++ === 0) p.grappleCooldown = 0.4;
    if (frames === 40) assert.equal(p.grappleCooldown, 0);
  } });
  assert.ok(frames >= 40);
});

test('the hook breaks out of canyon rock and sand, and holds elsewhere', () => {
  const fire = (x, y, z, yaw) => {
    const cx = Math.floor(x / CHUNK_WORLD_SIZE), cz = Math.floor(z / CHUNK_WORLD_SIZE);
    const rock = buildCollisionChunks(cx - 1, cz - 1, 3)
      .filter((c) => c.positions).map((c) => new ChunkCollider(c.cx, c.cz, c.positions));
    const world = { getCollisionMeshesNear: () => rock.slice(), ensureChunksAround() {} };
    const player = new Player(new THREE.PerspectiveCamera(), world, new THREE.Scene(), { x, y, z, yaw: yaw * Math.PI / 180 });
    player.pitch = -0.25;
    player.update(1 / 60);
    player.camera.updateMatrixWorld();
    const result = player.fireGrapple();
    for (let f = 0; f < 5; f++) player.update(1 / 60);
    return { player, result };
  };
  const canyon = fire(120, findTopSurfaceY(120, 3870) + 0.5, 3870, 0);
  assert.equal(canyon.result, 'rock');
  assert.ok(!canyon.player.isGrappling && canyon.player.hook.visible);
  for (let f = 0; f < 60; f++) canyon.player.update(1 / 60);
  assert.ok(!canyon.player.hook.visible, 'the rope is put away');
  assert.equal(fire(-700, findTopSurfaceY(-700, -3900) + 0.5, -3900, 180).result, 'sand');
  const start = fire(...WALL.slice(0, 3), WALL[3] + 90);
  assert.equal(start.result, 'holds');
  assert.ok(start.player.isGrappling);
});

test('a wall pushes the player out by the overlap, not several times over', () => {
  const face = (w, h, place) => {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h));
    place(mesh);
    mesh.updateMatrixWorld();
    return mesh;
  };
  const rock = [
    face(40, 40, (m) => { m.rotation.x = -Math.PI / 2; m.position.y = 1000; }),
    face(40, 40, (m) => { m.position.set(0, 1000, 0); }), // Faces +z
  ];
  const world = { getCollisionMeshesNear: () => rock.slice(), ensureChunksAround() {} };
  const player = new Player(new THREE.PerspectiveCamera(), world, new THREE.Scene(), { x: 0, y: 1000, z: 5, yaw: 0 });
  player.position.set(0, 1000, 0.5);
  player.update(1 / 60);
  assert.ok(player.position.z > 0.9 && player.position.z < 1.05, `ended ${player.position.z.toFixed(2)}m from the wall`);
});

test('leaning rock is cheaper to climb than a vertical wall, overhangs dearer', () => {
  assert.equal(climbCost(0), 1);
  assert.ok(climbCost(0.3) < 0.7 && climbCost(0.6) < climbCost(0.3));
  assert.equal(climbCost(-0.1), 1);
  assert.ok(climbCost(-0.5) > 1.5 && climbCost(-0.5) < climbCost(-0.9));
  assert.equal(climbCost(-1), 3);
});
