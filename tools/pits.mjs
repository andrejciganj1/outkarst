#!/usr/bin/env node
// Looks for pits: places a player can fall into but cannot climb out of.
//   npm run pits [-- --squares=<n>] [--seed=<n>] [--from=<z>] [--to=<z>] [--within=<x>]   (metres, default the whole map)
// Samples 550m squares of the collision mesh and follows its surface: walk on gentle slopes, climb steep ones on one
// stamina bar (constants from src/climbing.js), drop anywhere. Hopping and the hook are ignored; body width too.
import { isMainThread, parentPort, Worker } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { climbCost, CLIMB_RANGE, WALKABLE_Y } from '../src/climbing.js';
import { buildCollisionChunks, CHUNK_WORLD_SIZE } from '../src/terrainMath.js';

const KNOWN_PITS = 26; // In the default sample, all where the hook still holds. Needs exits in the terrain (see ROADMAP.md). More than this fails.
const CHUNKS = 5;
const SIZE = CHUNKS * CHUNK_WORLD_SIZE;
const CELL = 2.5;
const EDGE = 6; // Metres from the square's border that count as "got away"
const MIN_AREA = 3; // m2; smaller scraps of floor are ignored

function searchSquare([cx, cz]) {
  const originX = cx * CHUNK_WORLD_SIZE, originZ = cz * CHUNK_WORLD_SIZE;
  const arrays = buildCollisionChunks(cx, cz, CHUNKS).filter((c) => c.positions).map((c) => c.positions);
  const count = arrays.reduce((n, p) => n + p.length / 9, 0);
  const pos = new Float32Array(count * 9);
  arrays.reduce((offset, p) => { pos.set(p, offset); return offset + p.length; }, 0);

  // Triangle centres, normals, areas, and neighbours across shared edges
  const centre = new Float32Array(count * 3), normal = new Float32Array(count * 3), area = new Float32Array(count);
  const neighbours = Array.from({ length: count }, () => []);
  const vertexIds = new Map(), edges = new Map();
  for (let t = 0; t < count; t++) {
    const p = pos.subarray(t * 9, t * 9 + 9);
    const ux = p[3] - p[0], uy = p[4] - p[1], uz = p[5] - p[2], vx = p[6] - p[0], vy = p[7] - p[1], vz = p[8] - p[2];
    const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const length = Math.hypot(...n) || 1e-9;
    area[t] = length / 2;
    const ids = [];
    for (let k = 0; k < 3; k++) {
      normal[t * 3 + k] = n[k] / length;
      centre[t * 3 + k] = (p[k] + p[3 + k] + p[6 + k]) / 3;
      const key = `${Math.round(p[k * 3] * 20)},${Math.round(p[k * 3 + 1] * 20)},${Math.round(p[k * 3 + 2] * 20)}`;
      if (!vertexIds.has(key)) vertexIds.set(key, vertexIds.size);
      ids.push(vertexIds.get(key));
    }
    for (let k = 0; k < 3; k++) {
      const a = Math.min(ids[k], ids[(k + 1) % 3]), b = Math.max(ids[k], ids[(k + 1) % 3]);
      const key = a * 4e6 + b;
      const others = edges.get(key) ?? [];
      for (const o of others) { neighbours[o].push(t); neighbours[t].push(o); }
      edges.set(key, [...others, t]);
    }
  }
  const slope = (t) => normal[t * 3 + 1];
  const walkable = (t) => slope(t) > WALKABLE_Y;
  const atEdge = (t) => {
    const x = centre[t * 3] - originX, z = centre[t * 3 + 2] - originZ;
    return x < EDGE || z < EDGE || x > SIZE - EDGE || z > SIZE - EDGE;
  };

  // Connected walkable ground becomes one area
  const parent = Int32Array.from({ length: count }, (_, i) => i);
  const areaOf = (t) => { while (parent[t] !== t) t = parent[t] = parent[parent[t]]; return t; };
  const width = Math.ceil(SIZE / CELL) + 4;
  const cells = Array.from({ length: width * width }, () => []);
  const cellAt = (v) => Math.max(0, Math.min(width - 1, Math.floor(v / CELL) + 2));
  for (let t = 0; t < count; t++) {
    if (walkable(t)) for (const o of neighbours[t]) if (walkable(o)) parent[areaOf(t)] = areaOf(o);
    if (slope(t) <= 0.05) continue;
    const xs = [0, 3, 6].map((k) => pos[t * 9 + k] - originX), zs = [2, 5, 8].map((k) => pos[t * 9 + k] - originZ);
    for (let z = cellAt(Math.min(...zs)); z <= cellAt(Math.max(...zs)); z++) {
      for (let x = cellAt(Math.min(...xs)); x <= cellAt(Math.max(...xs)); x++) cells[z * width + x].push(t);
    }
  }

  const floorBelow = (x, y, z) => {
    let best = -1, bestY = -Infinity;
    for (const t of cells[cellAt(z - originZ) * width + cellAt(x - originX)]) {
      const [ax, ay, az, bx, by, bz, qx, qy, qz] = pos.subarray(t * 9, t * 9 + 9);
      const d = (bz - qz) * (ax - qx) + (qx - bx) * (az - qz);
      const u = ((bz - qz) * (x - qx) + (qx - bx) * (z - qz)) / d, v = ((qz - az) * (x - qx) + (ax - qx) * (z - qz)) / d;
      if (!(u >= -0.001 && v >= -0.001 && u + v <= 1.001)) continue;
      const h = u * ay + v * by + (1 - u - v) * qy;
      if (h < y && h > bestY) { bestY = h; best = t; }
    }
    return best;
  };
  // The area reached by letting go at triangle t; steep faces slide the player further down
  const landings = new Map();
  const landing = (t) => {
    if (landings.has(t)) return landings.get(t);
    let result = -1;
    let x = centre[t * 3] + normal[t * 3] * 1.3, y = centre[t * 3 + 1] + 1, z = centre[t * 3 + 2] + normal[t * 3 + 2] * 1.3;
    for (let k = 0; k < 25; k++) {
      const f = floorBelow(x, y, z);
      if (f < 0) break;
      if (walkable(f)) { result = areaOf(f); break; }
      x += normal[f * 3] * 1.5;
      z += normal[f * 3 + 2] * 1.5;
      y = centre[f * 3 + 1] + 2;
    }
    landings.set(t, result);
    return result;
  };

  const areas = new Map();
  for (let t = 0; t < count; t++) {
    if (!walkable(t)) continue;
    const id = areaOf(t);
    if (!areas.has(id)) areas.set(id, { size: 0, free: false, rim: new Set(), exits: new Set() });
    const a = areas.get(id);
    a.size += area[t];
    a.free ||= atEdge(t);
    for (const o of neighbours[t]) if (!walkable(o)) a.rim.add(o);
  }

  // Everywhere one can get to from each area with one bar of stamina (Dijkstra over the steep triangles)
  for (const a of areas.values()) {
    const cost = new Map(), queue = [];
    const factor = (t) => climbCost(slope(t));
    const push = (t, c) => { if (c <= CLIMB_RANGE && c < (cost.get(t) ?? Infinity)) { cost.set(t, c); queue.push([c, t]); } };
    for (const t of a.rim) {
      if (landing(t) >= 0) a.exits.add(landing(t));
      push(t, 2 * factor(t));
    }
    while (queue.length) {
      let next = 0;
      for (let k = 1; k < queue.length; k++) if (queue[k][0] < queue[next][0]) next = k;
      const [c, t] = queue[next];
      queue[next] = queue.at(-1);
      queue.pop();
      if (c > cost.get(t)) continue;
      if (atEdge(t)) a.free = true;
      if (landing(t) >= 0) a.exits.add(landing(t));
      for (const o of neighbours[t]) {
        if (walkable(o)) a.exits.add(areaOf(o));
        else push(o, c + factor(o) * Math.hypot(...[0, 1, 2].map((k) => centre[o * 3 + k] - centre[t * 3 + k])));
      }
    }
  }

  const spread = (start, next) => {
    const seen = new Set(), queue = [...start];
    while (queue.length) {
      const id = queue.pop();
      if (seen.has(id)) continue;
      seen.add(id);
      queue.push(...next(id));
    }
    return seen;
  };
  const cameFrom = new Map();
  for (const [id, a] of areas) for (const e of a.exits) cameFrom.set(e, [...(cameFrom.get(e) ?? []), id]);
  const free = spread([...areas].filter(([, a]) => a.free).map(([id]) => id), (id) => cameFrom.get(id) ?? []);
  const reachable = spread(free, (id) => areas.get(id).exits); // Sealed chambers nobody can enter do not count
  return [...reachable].filter((id) => !free.has(id) && areas.get(id).size > MIN_AREA).map((id) => {
    const [x, y, z] = centre.subarray(id * 3, id * 3 + 3);
    return { size: Math.round(areas.get(id).size), x: Math.round(x), y: Math.ceil(y + 1), z: Math.round(z) };
  });
}

if (isMainThread) {
  const option = (name, fallback) => Number(process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1] ?? fallback);
  const squares = option('squares', 60), startSeed = option('seed', 8);
  const within = option('within', 45 * CHUNK_WORLD_SIZE) / CHUNK_WORLD_SIZE; // Metres to either side of the route
  const from = option('from', 7040) / CHUNK_WORLD_SIZE, to = option('to', -7040) / CHUNK_WORLD_SIZE;
  if (![squares, startSeed].every((n) => Number.isInteger(n) && n > 0)) {
    console.error('--squares and --seed must be positive integers');
    process.exit(2);
  }
  let seed = startSeed;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const jobs = Array.from({ length: squares }, (_, i) => [
    Math.round((random() - 0.5) * 2 * within), Math.round(from - ((i + random()) / squares) * (from - to)),
  ]);
  const found = [];
  const workers = Math.max(1, Math.min(6, availableParallelism() - 2));
  await Promise.all(Array.from({ length: workers }, () => new Promise((resolve, reject) => {
    const worker = new Worker(fileURLToPath(import.meta.url));
    const next = () => {
      const job = jobs.shift();
      if (job) worker.postMessage(job);
      else { worker.terminate(); resolve(); }
    };
    worker.on('message', (pits) => { if (pits.length) found.push(pits); next(); });
    worker.on('error', reject);
    next();
  })));
  const pits = found.flat().sort((a, b) => b.size - a.size);
  console.log(`${squares} squares: ${pits.length} pits in ${found.length} squares`);
  for (const p of pits.slice(0, 10)) console.log(`  ${p.size} m2 at ?pos=${p.x},${p.y},${p.z}`);
  const isDefault = squares === 60 && startSeed === 8 && within === 45 && from === 64 && to === -64;
  if (isDefault && pits.length > KNOWN_PITS) {
    console.log(`FAIL: more than the ${KNOWN_PITS} known pits`);
    process.exit(1);
  }
} else {
  parentPort.on('message', (square) => parentPort.postMessage(searchSquare(square)));
}
