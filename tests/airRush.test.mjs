import test from 'node:test';
import assert from 'node:assert/strict';
import { airRush } from '../src/airRush.js';

const after = (metres) => airRush(Math.sqrt(2 * 22 * metres));

test('a jump makes no wind, and longer falls make more', () => {
  assert.equal(airRush(8.8), 0);
  assert.ok(after(10) > 0.05 && after(10) < 0.25);
  assert.ok(after(30) > after(10));
  assert.ok(after(100) > 0.6);
  assert.equal(after(350), 1);
});
