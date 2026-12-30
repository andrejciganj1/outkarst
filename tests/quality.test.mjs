import assert from 'node:assert/strict';
import { test } from 'node:test';
import { firstStep, frameCost, ResolutionControl, resolutionSteps, savings } from '../src/quality.js';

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

test('sharp screens get extra steps, ordinary ones do not', () => {
  assert.deepEqual(resolutionSteps(1, 1920 * 1080), { steps: [1, 0.8, 0.64, 0.5], start: 0 });
  const laptop = resolutionSteps(2, 1512 * 982);
  assert.equal(laptop.steps[0], 2);
  assert.equal(laptop.steps[laptop.start], 1.25);
  const large = resolutionSteps(2, 2560 * 1440);
  assert.ok(large.steps[0] ** 2 * 2560 * 1440 <= 6.001e6);
  assert.equal(large.steps[large.start], 1.25);
});

// frameTime: ms as a function of the ratio and the frame's number
function play(frameTime, seconds) {
  const { steps, start } = resolutionSteps(2, 1512 * 982);
  let ratio = steps[start], changes = 0, sharp = 0, total = 0;
  const control = new ResolutionControl(steps, (r) => { ratio = r; changes++; }, start);
  for (let i = 0; total < seconds * 1000; i++) {
    const ms = frameTime(ratio, i);
    control.frame(ms);
    total += ms;
    if (ratio > 1.25) sharp += ms;
  }
  return { ratio, changes, sharp: sharp / total };
}

test('a fast GPU ends up at the sharpest step and stays there', () => {
  const { ratio, changes } = play(() => 16.7, 600);
  assert.equal(ratio, 2);
  assert.equal(changes, 2);
});

test('sharpness never costs smoothness for long', () => {
  // Drops to 30 fps; every third frame late; a 120 Hz screen falling to 60
  for (const frameTime of [(r) => (r > 1.25 ? 33.3 : 16.7), (r, i) => (r > 1.25 && i % 3 === 0 ? 33.3 : 16.7), (r) => (r > 1.25 ? 16.7 : 8.3)]) {
    const { ratio, changes, sharp } = play(frameTime, 1200);
    assert.equal(ratio, 1.25);
    assert.ok(changes <= 16, `${changes} changes in 20 minutes`);
    assert.ok(sharp < 0.05, `${(sharp * 100).toFixed(1)}% of the time too slow`);
  }
});

test('a weak GPU starts at a lower step, a fast one at the normal step', () => {
  const steps = { steps: [2, 1.6, 1.25, 1, 0.8, 0.625], start: 2 };
  assert.deepEqual([5, 14, 17, 20, 25, 40, 200].map((ms) => firstStep(steps, ms)), [2, 2, 2, 4, 4, 5, 5]);
});

test('a weak GPU settles at once and climbs back if it turns out to be faster', () => {
  const steps = resolutionSteps(1, 1920 * 1080);
  const applied = [];
  const control = new ResolutionControl(steps.steps, (r) => applied.push(r), steps.start);
  control.begin(firstStep(steps, 45), 45);
  assert.deepEqual(applied, [0.5]);
  run(control, 24, 30); // Still slow, but much better than at the normal step: stay
  assert.deepEqual(applied, [0.5]);
  run(control, 16.7, 120);
  assert.equal(applied.at(-1), 1);
});

test('extras go only at the lowest steps, and detail fades sooner with fewer pixels', () => {
  assert.deepEqual([2, 1.25, 1, 0.8, 0.625].map((r) => savings(r, 1.25)), [
    { spare: false, coarse: 1 }, { spare: false, coarse: 1 }, { spare: false, coarse: 1.25 }, { spare: true, coarse: 1.5625 }, { spare: true, coarse: 2 },
  ]);
});

test('the cost of a frame is measured without the first ones, and briefly on a slow GPU', async () => {
  for (const [ms, most] of [[5, 14], [100, 5]]) {
    let time = 0, waiting = 0, drawn = 0;
    const cost = await frameCost(() => { waiting += drawn++ < 2 ? 500 : ms; }, async () => { time += waiting; waiting = 0; }, () => time);
    assert.equal(cost, ms);
    assert.ok(drawn <= most, `${drawn} frames`);
  }
});
