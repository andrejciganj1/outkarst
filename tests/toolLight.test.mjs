import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three/webgpu';
import { caveCrystals } from '../src/crystals.js';
import { findTopSurfaceY, sampleColumnContext } from '../src/terrainMath.js';
import { CaveProbe, ToolLight } from '../src/toolLight.js';

const crystals = caveCrystals();
const eye = (x, y, z) => new THREE.Vector3(x, y, z);
const roof = (x, z) => { const col = sampleColumnContext(x, z); return col.macroY + col.top; };
const lookFrom = (at) => { const probe = new CaveProbe(crystals); probe.update(1 / 60, at); return probe; };

test('outside the caves tools have full daylight, at no cost', () => {
  const probe = lookFrom(eye(-40, findTopSurfaceY(-40, 7500) + 1.7, 7500));
  assert.deepEqual([probe.day, probe.sun, probe.glow], [1, 1, 0]);
});

test('on top of the cave plateau it is day, in the caverns below it is dark but for the crystals', () => {
  const inside = crystals.filter((c) => c.size === 1).slice(0, 40).map((c) => lookFrom(eye(c.x + 7, c.y + 3, c.z)));
  const dark = inside.filter((p) => p.day < 0.35).length, lit = inside.filter((p) => p.glow > 0.3).length;
  assert.ok(dark > 30, `${dark} of 40 caverns are dark`);
  assert.ok(lit > 30, `${lit} of 40 see their crystal`);
  const above = crystals.filter((c) => c.size === 1).slice(0, 40).map((c) => lookFrom(eye(c.x, roof(c.x, c.z) + 8, c.z)));
  assert.ok(above.filter((p) => p.day > 0.8).length > 30);
});

test('walking in darkens gradually, and a load at once', () => {
  const c = crystals.find((o) => lookFrom(eye(o.x + 7, o.y + 3, o.z)).day < 0.2);
  const probe = lookFrom(eye(-40, 700, 7500));
  probe.update(1 / 60, eye(c.x + 7, c.y + 3, c.z));
  const there = probe.day;
  assert.ok(there < 0.2);
  probe.day = 1;
  probe.update(1 / 60, eye(c.x + 7, c.y + 3, c.z));
  assert.ok(probe.day > 0.8, 'jumps');
  for (let i = 0; i < 120; i++) probe.update(1 / 60, eye(c.x + 7, c.y + 3, c.z));
  assert.ok(Math.abs(probe.day - there) < 0.02);
});

test('chips are never brighter than outside, and the flashlight shows them', () => {
  const c = crystals.find((o) => lookFrom(eye(o.x + 7, o.y + 3, o.z)).day < 0.2);
  const light = new ToolLight([]);
  light.update(1 / 60, eye(c.x + 7, c.y + 3, c.z), false);
  assert.ok(light.level.g < 0.4);
  light.update(1 / 60, eye(c.x + 7, c.y + 3, c.z), true);
  assert.ok(light.level.g > 0.7 && light.level.g <= 1);
});
