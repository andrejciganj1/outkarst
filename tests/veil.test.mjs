import assert from 'node:assert/strict';
import { test } from 'node:test';
import { glimpse, veilAt } from '../src/veil.js';
import { REACH } from '../src/sight.js';
import { SPAWN_X, SPAWN_Z, SANCTUM_X, SANCTUM_Z } from '../src/terrainMath.js';

test('whoever the Arbiter can see has no cloud in front of him', () => {
  for (let dist = 0; dist <= REACH; dist += 50) assert.equal(veilAt(dist), 0, `${dist}m away`);
});

test('beyond his reach the bank closes, and at the start of the map it is whole', () => {
  assert.ok(veilAt(REACH + 700) > 0.3);
  assert.equal(veilAt(REACH + 1500), 1);
  assert.equal(veilAt(Math.hypot(SPAWN_X - SANCTUM_X, SPAWN_Z - SANCTUM_Z)), 1);
});

test('he shows for some seconds now and then, not most of the time', () => {
  let open = 0, longestWait = 0, wait = 0;
  for (let t = 0; t < 3600; t++) {
    const shows = glimpse(t) > 0.5;
    open += shows;
    wait = shows ? 0 : wait + 1;
    longestWait = Math.max(longestWait, wait);
  }
  assert.ok(open / 3600 > 0.08 && open / 3600 < 0.3, `${open / 36}%`);
  assert.ok(longestWait < 60, `${longestWait}s`);
});
