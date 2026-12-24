import assert from 'node:assert/strict';
import { test } from 'node:test';
import { glimpse, veilAt } from '../src/veil.js';
import { REACH_HIGH, REACH_LOW, watcherReach } from '../src/watcher.js';
import { bowlRise, SPAWN_X, SPAWN_Z } from '../src/terrainMath.js';

const over = (height, dist) => {
  const reach = watcherReach(0, bowlRise(0, -7500 + dist) + height, -7500 + dist);
  return { reach, ...veilAt(dist, reach, REACH_LOW) };
};

test('whoever the Arbiter can see has no cloud in front of him', () => {
  for (let height = 0; height <= 1000; height += 20) {
    for (let dist = 0; dist <= 15000; dist += 100) {
      const { reach, amount, height: rises } = over(height, dist);
      if (dist <= reach) assert.equal(amount * rises, 0, `${height}m up, ${dist}m away`);
    }
  }
});

test('beyond his reach the bank closes, and at the start of the map it is whole', () => {
  assert.ok(over(200, REACH_LOW + 1500).amount * over(200, REACH_LOW + 1500).height > 0.99);
  for (const height of [0, 400, 800]) {
    const { amount, height: rises } = over(height, Math.hypot(SPAWN_X, SPAWN_Z + 7500));
    assert.ok(amount * rises > 0.99, `${height}m up`);
  }
  assert.ok(REACH_HIGH < SPAWN_Z + 7500);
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
