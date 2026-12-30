import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three/webgpu';

globalThis.window ??= { addEventListener() {} };
globalThis.document ??= { pointerLockElement: null };
const { Player } = await import('../src/player.js');

function sprinter() {
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(4000, 4000).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial());
  ground.updateMatrixWorld();
  const world = { getCollisionMeshesNear: () => [ground], ensureChunksAround() {} };
  const player = new Player(new THREE.PerspectiveCamera(), world, new THREE.Scene(), { x: 0, y: 0, z: 0 });
  player.maxStamina = player.stamina = 0.4; // The bar at the start of the game
  player.keys.forward = player.keys.sprint = true;
  return player;
}

// Regression: with the bar nearly empty, sprint went on and off every frame, and the speed and the view with it
for (const fps of [144, 60, 30, 20]) {
  test(`holding Shift with an empty bar does not flicker between sprint and walk at ${fps} fps`, () => {
    const player = sprinter();
    let flips = 0, before = true;
    for (let f = 0; f < 10 * fps; f++) {
      player.update(1 / fps);
      if (player.isSprinting !== before) flips++;
      before = player.isSprinting;
    }
    assert.ok(flips >= 1 && flips <= 6, `${flips} changes in 10s`);
  });
}

test('letting go of Shift makes the next sprint possible before the bar is full', () => {
  const player = sprinter();
  for (let f = 0; f < 300 && !player.staminaExhausted; f++) player.update(1 / 60);
  assert.ok(player.staminaExhausted, 'sprinting empties the bar');
  player.keys.sprint = false;
  while (player.staminaExhausted) player.update(1 / 60);
  assert.ok(player.stamina < 0.2);
  player.keys.sprint = true;
  player.update(1 / 60);
  assert.ok(player.isSprinting);
});
