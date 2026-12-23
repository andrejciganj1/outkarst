import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ResolutionControl } from '../src/quality.js';

const run = (control, ms, seconds) => { for (let t = 0; t < seconds * 1000; t += ms) control.frame(ms); };

test('resolution drops when frames are slow and comes back when they are fast', () => {
  const applied = [];
  const control = new ResolutionControl([1.25, 1, 0.8], (r) => applied.push(r));
  run(control, 16.7, 60);
  assert.deepEqual(applied, []);
  run(control, 40, 8);
  run(control, 30, 30);
  assert.deepEqual(applied, [1, 0.8]);
  run(control, 16.7, 60);
  assert.deepEqual(applied, [1, 0.8, 1, 1.25]);
});

test('resolution does not flip back and forth on a GPU that cannot hold the higher step', () => {
  let changes = 0, ratio = 1.25;
  const control = new ResolutionControl([1.25, 1], (r) => { changes++; ratio = r; });
  for (let t = 0; t < 600_000;) { const ms = ratio > 1 ? 30 : 16.7; control.frame(ms); t += ms; }
  assert.ok(changes <= 12, `${changes} changes in 10 minutes`);
});

test('resolution comes back when lowering it does not help, as with a frame limit', () => {
  const applied = [];
  const control = new ResolutionControl([1.25, 1, 0.8], (r) => applied.push(r));
  run(control, 33.3, 300);
  assert.deepEqual(applied, [1, 0.8, 1.25]);
});

test('a hidden tab does not count as slow frames', () => {
  const control = new ResolutionControl([1.25, 1], () => assert.fail('changed'));
  for (let i = 0; i < 1000; i++) control.frame(i % 2 ? 1000 : 16.7);
});
