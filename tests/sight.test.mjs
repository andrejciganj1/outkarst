import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three/webgpu';
import { CollisionCache, rockBetween, solidsBetween } from '../src/collision.js';
import { buildShadowTile, CELL, highestSurfaceY, IN_REACH, LIT, sightFlags, TILE, TILE_CELLS } from '../src/shadowTile.js';

globalThis.window ??= { addEventListener() {} };
globalThis.document ??= { pointerLockElement: null };
const { LaserTowerManager } = await import('../src/towers.js');
const { EYE_POS, Watcher } = await import('../src/watcher.js');

const groups = [];
const { towers } = new LaserTowerManager(new THREE.Scene(), {
  registerExtraSolids: (meshes, x, z, radius) => groups.push({ meshes, x, z, radiusSq: radius * radius }),
});
const shafts = towers.map((t) => t.shaft);

function arbiterSees(x, y, z, solids) {
  const collision = new CollisionCache(() => ({ postMessage() {} }));
  collision.loadNow(x, z);
  const world = { collision, getExtraSolidsBetween: (from, to) => solidsBetween(solids, from, to) };
  const watcher = { world, _tmpVec1: new THREE.Vector3(), _tmpVec2: new THREE.Vector3(), _losRaycaster: new THREE.Raycaster() };
  return Watcher.prototype._checkLineOfSight.call(watcher, new THREE.Vector3(x, y + 1.5, z));
}

// Regression: only towers within 100m of the player counted as cover, but this one's shadow is longer
test('a tower hides the player from the Arbiter 118m behind it', () => {
  const at = [-709.7, 426.7, -4143.8];
  assert.equal(arbiterSees(...at, []), true, 'nothing else hides this place');
  assert.equal(arbiterSees(...at, groups), false);
  assert.equal(sightFlags(...at), LIT | IN_REACH);
  assert.equal(sightFlags(...at, shafts), IN_REACH);
});

test('the minimap shows the shadows that hide the player', () => {
  for (const [x0, z0] of [[0, 4500], [100, 600], [0, -1700], [-709, -4143], [300, -6300]]) {
    const collision = new CollisionCache(() => ({ postMessage() {} }));
    collision.loadNow(x0, z0);
    const tx = Math.floor(x0 / TILE), tz = Math.floor(z0 / TILE);
    const tile = buildShadowTile(tx, tz);
    const down = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3(0, -1, 0));
    let wrong = 0, seen = 0;
    for (let c = 0; c < tile.top.length; c++) {
      const x = tx * TILE + ((c % TILE_CELLS) + 0.5) * CELL, z = tz * TILE + (Math.floor(c / TILE_CELLS) + 0.5) * CELL;
      down.ray.origin.set(x, highestSurfaceY(x, z) + 20, z);
      const ground = down.intersectObjects(collision.meshesNear(x, z), false).sort((a, b) => a.distance - b.distance)[0]?.point;
      if (!ground) continue;
      seen++;
      ground.y += 1.5;
      if (rockBetween(collision, EYE_POS, ground, 260) === Boolean(tile.topFlags[c] & LIT)) wrong++;
    }
    assert.ok(seen > 200, `only ${seen} cells had ground at ${x0},${z0}`);
    assert.ok(wrong / seen < 0.05, `${wrong} of ${seen} cells wrong at ${x0},${z0}`);
  }
});

// Decided by the owner: no height rule, he starts seeing the player where the spires begin
test('the Arbiter sees nobody before the spires', () => {
  assert.equal(sightFlags(-2.7, 1187.8, 4957.8) & IN_REACH, 0, 'a high canyon peak');
  assert.equal(sightFlags(0, 700, 1400) & IN_REACH, 0);
  assert.equal(sightFlags(0, 700, 1300) & IN_REACH, IN_REACH);
});
