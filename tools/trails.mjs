#!/usr/bin/env node
// Finds the three marked trails through the caves (src/caveTrails.js) by searching the finished terrain for walking
// routes from the canyons, past each cave mana, to the spires.
//   npm run trails              says whether the trails in the file are still what the search finds
//   npm run trails -- --write   writes them to the file
import { readFileSync, writeFileSync } from 'node:fs';
import * as THREE from 'three/webgpu';
import { ChunkCollider } from '../src/collision.js';
import {
  buildCollisionChunks, CHUNK_WORLD_SIZE, regionTint, sampleColumnContext, sampleWorldDensityWithColumn, tallCavernAt,
} from '../src/terrainMath.js';

const FILE = new URL('../src/caveTrails.js', import.meta.url);
const HEADER = `// Three ways through the caves, from the canyons to the spires: [x, ground, z] about every 16m. Found by a search over the
// terrain, so they have to be found again when the caves change (npm run trails -- --write; tests/mana.test.mjs checks
// that they stand on the ground). West and east can be walked into, the middle one starts with a drop down a shaft.
`;

// Each trail passes a cave mana: keep these in step with MANA_SITES. drop: the highest step or fall it may take
const TRAILS = [
  { name: 'west', via: [-936, 542.6, 2171], drop: 26, start: () => true, end: () => true },
  { name: 'middle', via: [148, 611.5, 2203], drop: 90, start: (n) => Math.abs(n.x - 50) < 450, end: () => true },
  { name: 'east', via: [872, 616.9, 2333], drop: 26, start: () => true, end: (n) => n.x > 450 },
];
const SPACING = 16; // Metres between markers

// The searched area, as columns of floors on the 5m grid
const GRID = 5, FROM_X = -1500, FROM_Z = 700, WIDE = 600, DEEP = 680;
const HEADROOM = 8;
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

const columns = [], floors = [];
for (let j = 0; j < DEEP; j++) {
  for (let i = 0; i < WIDE; i++) {
    const x = FROM_X + i * GRID, z = FROM_Z + j * GRID;
    const col = sampleColumnContext(x, z);
    const density = (y) => sampleWorldDensityWithColumn(x, col.macroY + y, z, col);
    const column = [];
    const add = (y, sky) => {
      const floor = { i, j, x, z, y: y + col.macroY, sky, weights: col.weights, id: floors.length };
      floors.push(floor);
      column.push(floor);
    };
    let floorY = null;
    for (let y = -150; y <= Math.min(330, col.top + 8); y += GRID) {
      const open = density(y) <= 0;
      if (open && floorY === null) {
        const below = density(y - GRID), here = density(y);
        floorY = y - GRID + GRID * Math.min(1, Math.max(0, below / (below - here)));
      } else if (!open && floorY !== null) {
        if (y - floorY >= HEADROOM) add(floorY, false);
        floorY = null;
      }
    }
    if (floorY !== null) add(floorY, true);
    columns.push(column);
  }
}

// The floor next to this one that is closest in height
function neighbour(floor, [di, dj]) {
  const i = floor.i + di, j = floor.j + dj;
  if (i < 0 || j < 0 || i >= WIDE || j >= DEEP) return null;
  let best = null;
  for (const f of columns[j * WIDE + i]) if (!best || Math.abs(f.y - floor.y) < Math.abs(best.y - floor.y)) best = f;
  return best;
}
for (const f of floors) {
  f.clear = SIDES.every((side) => {
    const next = neighbour(f, side);
    return next && Math.abs(next.y - f.y) < 6;
  });
}
for (const f of floors) f.wide = f.clear && SIDES.every((side) => neighbour(f, side).clear);

// Cheapest way from any of the floors to one that isGoal: wide, level and inside where possible. Costs are sorted by whole metres.
function route(from, isGoal, drop, within = () => true) {
  const cost = new Float64Array(floors.length).fill(1e18), before = new Int32Array(floors.length).fill(-1), queue = [];
  const push = (f, c) => (queue[c | 0] ??= []).push(f);
  for (const f of from) {
    cost[f.id] = 0;
    push(f, 0);
  }
  for (let c = 0; c < queue.length; c++) {
    const level = queue[c] ?? [];
    for (let q = 0; q < level.length; q++) {
      const f = level[q];
      if ((cost[f.id] | 0) !== c) continue; // Reached more cheaply since
      if (isGoal(f)) {
        const way = [];
        for (let id = f.id; id >= 0; id = before[id]) way.push(floors[id]);
        return way.reverse();
      }
      for (const side of SIDES) {
        const next = neighbour(f, side);
        if (!next || !within(next)) continue;
        const flat = Math.hypot(...side) * GRID, up = next.y - f.y;
        if (Math.abs(up) > drop) continue;
        let extra = flat * (next.wide ? 1 : next.clear ? 1.6 : 3);
        if (up > flat * 0.75) extra += up * 12;
        else if (-up > flat * 0.75) extra += -up * 5;
        if (next.sky && next.weights.caves > 0.5) extra *= 1.3;
        const total = cost[f.id] + extra;
        if (total >= cost[next.id]) continue;
        cost[next.id] = total;
        before[next.id] = f.id;
        push(next, total);
      }
    }
  }
  return null;
}
const floorsNear = (x, y, z, r) => floors.filter((f) => Math.hypot(f.x - x, f.z - z) < r && Math.abs(f.y - y) < 6);

// How many ramps of the tall caverns can be walked from the floor to the gallery
function checkRamps() {
  const blocked = [];
  let count = 0;
  for (let j = 4; j < 45; j++) {
    for (let i = -14; i < 14; i++) {
      const tall = tallCavernAt(i, j);
      if (!tall) continue;
      const col = sampleColumnContext(tall.x, tall.z), storey = col.cave.upper - col.cave.floor;
      if (storey < 35) continue;
      const place = (turn, r) => [tall.x + Math.cos((tall.turn + turn) * Math.PI * 2) * r, tall.z + Math.sin((tall.turn + turn) * Math.PI * 2) * r];
      const [ax, az] = place(0.12, 36), [bx, bz] = place(0.03, 50), ground = col.macroY + col.cave.floor;
      const from = floorsNear(ax, ground, az, 8);
      if (!from.length) continue;
      count++;
      const atTop = (f) => Math.hypot(f.x - bx, f.z - bz) < 9 && Math.abs(f.y - ground - storey) < 7;
      if (!route(from, atTop, 6, (f) => Math.hypot(f.x - tall.x, f.z - tall.z) < 62)) blocked.push(`${tall.x | 0},${tall.z | 0}`);
    }
  }
  console.log(`tall caverns: ${count - blocked.length} of ${count} ramps can be walked${blocked.length ? `; not ${blocked.join('  ')}` : ''}`);
}

const chunks = new Map();
function rockAround(x, z) {
  const cx = Math.floor(x / CHUNK_WORLD_SIZE), cz = Math.floor(z / CHUNK_WORLD_SIZE), key = `${cx},${cz}`;
  if (!chunks.has(key)) {
    chunks.set(key, buildCollisionChunks(cx, cz, 1).filter((c) => c.positions).map((c) => new ChunkCollider(c.cx, c.cz, c.positions)));
  }
  return chunks.get(key);
}

// Smoothed, except at drops, then a marker every SPACING metres on the collision mesh, in and just before the caves
function markers(way) {
  const points = way.map((f) => [f.x, +f.y.toFixed(1), f.z]);
  const smooth = points.map((p, k) => {
    if (points.slice(Math.max(0, k - 4), k + 5).some((q, m, near) => m && Math.abs(q[1] - near[m - 1][1]) > 8)) return p;
    const near = points.slice(Math.max(0, k - 3), k + 4);
    return [near.reduce((s, q) => s + q[0], 0) / near.length, p[1], near.reduce((s, q) => s + q[2], 0) / near.length];
  });
  const inCaves = smooth.map((p) => regionTint(p[0], p[2]).caves > 0.3);
  const line = [];
  let last = null;
  for (const p of smooth.slice(Math.max(0, inCaves.indexOf(true) - 10), inCaves.lastIndexOf(true) + 7)) {
    if (last && Math.hypot(p[0] - last[0], p[1] - last[1], p[2] - last[2]) < SPACING) continue;
    const down = new THREE.Raycaster(new THREE.Vector3(p[0], p[1] + 4, p[2]), new THREE.Vector3(0, -1, 0));
    const [hit] = down.intersectObjects(rockAround(p[0], p[2]), false);
    if (!hit || Math.abs(hit.point.y - p[1]) > 4) continue;
    last = [p[0], hit.point.y, p[2]];
    line.push(last.map((v) => Math.round(v * 10) / 10));
  }
  return line;
}

checkRamps();
const trails = TRAILS.map(({ name, via, drop, start, end }) => {
  const mana = floorsNear(...via, 6);
  const toCanyons = route(mana, (f) => f.sky && f.weights.warm > 0.9 && f.wide && start(f), drop);
  const toSpires = route(mana, (f) => f.sky && f.weights.spires > 0.9 && f.wide && end(f), drop);
  if (!toCanyons || !toSpires) {
    console.error(`${name}: no way from the mana to the ${toCanyons ? 'spires' : 'canyons'}`);
    process.exit(1);
  }
  const line = markers([...toCanyons.reverse(), ...toSpires.slice(1)]);
  const gaps = line.slice(1).map((p, k) => Math.hypot(p[0] - line[k][0], p[1] - line[k][1], p[2] - line[k][2]));
  console.log(`${name}: ${line.length} markers, longest gap ${Math.max(...gaps).toFixed(0)}m, from ${line[0].join(', ')} to ${line.at(-1).join(', ')}`);
  return line;
});

const list = trails.map((line) => `  [${line.map((p) => `[${p.join(', ')}]`).join(', ').replace(/(.{100,125}?\]), /g, '$1,\n    ')}],`).join('\n');
const text = `${HEADER}export const CAVE_TRAILS = [\n${list}\n];\n`;
const body = (s) => s.slice(s.indexOf('export'));
const same = body(readFileSync(FILE, 'utf8')) === body(text);
if (process.argv.includes('--write')) {
  writeFileSync(FILE, text);
  console.log(same ? 'src/caveTrails.js: trails unchanged' : 'src/caveTrails.js: written. Walk them once before a release.');
} else {
  console.log(same ? 'src/caveTrails.js is up to date' : 'src/caveTrails.js is out of date: npm run trails -- --write');
  if (!same) process.exitCode = 1;
}
