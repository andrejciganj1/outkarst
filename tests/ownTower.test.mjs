import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three/webgpu';
import { solidsBetween } from '../src/collision.js';

globalThis.window ??= { addEventListener() {} };
globalThis.document ??= { pointerLockElement: null };
const { LaserTowerManager } = await import('../src/towers.js');

// Towers without any rock around them: only their own walls, decks and ramps can be in the way
const groups = [];
const world = {
  registerExtraSolids: (meshes, x, z, radius) => groups.push({ meshes, x, z, radiusSq: radius * radius }),
  getExtraSolidsBetween: (from, to) => solidsBetween(groups, from, to),
  collision: { meshesNear: () => [], loadedAlong: () => Infinity, loadedSpan: (_source, _dir, from, to) => [from, to], cx: 0, cz: 0 },
};
const manager = new LaserTowerManager(new THREE.Scene(), world);
const tower = manager.towers[0];
manager.towers = [tower];

// The first wall, deck or ramp on the way from the eye to `at`, in metres, or Infinity
function wallTowards(at) {
  const dir = at.clone().sub(tower.emitterPos);
  const far = dir.length();
  const ray = new THREE.Raycaster(tower.emitterPos, dir.normalize(), 0, far);
  return ray.intersectObjects(groups[0].meshes, false)[0]?.distance ?? Infinity;
}

// Someone standing around the tower at head height
function around(distance, angle) {
  return new THREE.Vector3(tower.x + distance * Math.cos(angle), tower.y + 1.5, tower.z + distance * Math.sin(angle));
}

test('a laser tower neither sees nor shoots through its own ramp and deck', () => {
  let hidden = 0, open = 0;
  for (let distance = 17; distance < 90; distance += 3) {
    for (let angle = 0; angle < 6.28; angle += 0.2) {
      const head = around(distance, angle);
      const wall = wallTowards(head);
      if (wall < Infinity) hidden++; else open++;
      const at = `${distance}m at ${angle.toFixed(1)}`;
      assert.equal(manager._hasLineOfSight(tower.emitterPos, head), wall === Infinity, `sees ${at}`);
      manager._orientBeam(tower, head, 1, 1, 0xffffff, false);
      const length = tower.beamEnd.distanceTo(tower.emitterPos);
      assert.ok(Math.abs(length - Math.min(wall, head.distanceTo(tower.emitterPos))) < 0.01, `the beam goes ${length.toFixed(1)}m, wall at ${wall.toFixed(1)}m, ${at}`);
    }
  }
  assert.ok(hidden > 50 && open > 300, `${hidden} hidden, ${open} open`);
});
