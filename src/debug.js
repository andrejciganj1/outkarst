// Debug/verification handle, loaded only with ?debug=1 (see tools/verify.mjs).
// Exposes live game state as window.__outkarst plus a CPU <-> GPU terrain parity check.
import { frameCost } from './quality.js';
import { buildCollisionChunks, CHUNK_WORLD_SIZE, VOXEL_SIZE } from './terrainMath.js';

// Copies a clipmap ring's emitted vertices back from the GPU (debug only: the game itself never reads back).
async function readRingPositions(gpuTerrain, ringIndex) {
  const { device } = gpuTerrain;
  const ring = gpuTerrain.rings[ringIndex];

  const read = async (src, size) => {
    const staging = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const enc = device.createCommandEncoder();
    enc.copyBufferToBuffer(src, 0, staging, 0, size);
    device.queue.submit([enc.finish()]);
    await staging.mapAsync(GPUMapMode.READ);
    const copy = staging.getMappedRange().slice(0);
    staging.destroy();
    return copy;
  };

  let count = 0; // The sectors follow each other without gaps
  for (const { drawBuf } of ring.sectors) count += new Uint32Array(await read(drawBuf, 16))[0];
  if (count === 0) return new Float32Array(0);
  return new Float32Array(await read(ring.posGpuBuf, count * 16));
}

// Buckets unique vertices inside the XZ box by 5m cell so nearest-vertex lookups stay local.
function bucketVertices(array, stride, box) {
  const cells = new Map();
  const seen = new Set();
  const unique = [];
  for (let i = 0; i < array.length; i += stride) {
    const x = array[i], y = array[i + 1], z = array[i + 2];
    if (x < box.minX || x > box.maxX || z < box.minZ || z > box.maxZ) continue;
    const id = `${x.toFixed(2)},${y.toFixed(2)},${z.toFixed(2)}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const v = [x, y, z];
    unique.push(v);
    const key = `${Math.floor(x / VOXEL_SIZE)},${Math.floor(y / VOXEL_SIZE)},${Math.floor(z / VOXEL_SIZE)}`;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(v);
  }
  return { cells, unique };
}

function unmatched(from, to, tolerance) {
  const misses = [];
  for (const v of from.unique) {
    const cx = Math.floor(v[0] / VOXEL_SIZE), cy = Math.floor(v[1] / VOXEL_SIZE), cz = Math.floor(v[2] / VOXEL_SIZE);
    let best = Infinity;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      for (const o of to.cells.get(`${cx + dx},${cy + dy},${cz + dz}`) ?? []) {
        best = Math.min(best, Math.hypot(v[0] - o[0], v[1] - o[1], v[2] - o[2]));
      }
    }
    if (best > tolerance) misses.push(v);
  }
  return misses;
}

// Compares CPU collision triangles with the GPU Ring 0 mesh the player sees, inside an XZ box.
//   cpuOnly = collision with nothing drawn (invisible walls/floors)
//   gpuOnly = drawn terrain with no collision (fall-through)
async function compareWithGpu(world, positionArrays, box, tolerance = 0.5) {
  const gpu = await readRingPositions(world.gpuTerrain, 0);
  const cpu = new Float32Array(positionArrays.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of positionArrays) { cpu.set(p, off); off += p.length; }
  const c = bucketVertices(cpu, 3, box);
  const g = bucketVertices(gpu, 4, box);
  const cpuOnly = unmatched(c, g, tolerance);
  const gpuOnly = unmatched(g, c, tolerance);
  const pct = (n, d) => +((100 * n) / Math.max(1, d)).toFixed(3);
  return {
    cpuVerts: c.unique.length,
    gpuVerts: g.unique.length,
    missed: Math.max(cpuOnly.length, gpuOnly.length),
    cpuOnlyPct: pct(cpuOnly.length, c.unique.length),
    gpuOnlyPct: pct(gpuOnly.length, g.unique.length),
    cpuOnlySample: cpuOnly.slice(0, 5).map((v) => v.map((n) => +n.toFixed(1))),
    gpuOnlySample: gpuOnly.slice(0, 5).map((v) => v.map((n) => +n.toFixed(1))),
  };
}

// n x n chunks from (cx, cz), minus one voxel at the outer border, where only one side has emitted geometry
function chunkBox(cx, cz, n) {
  return {
    minX: cx * CHUNK_WORLD_SIZE + VOXEL_SIZE, maxX: (cx + n) * CHUNK_WORLD_SIZE - VOXEL_SIZE,
    minZ: cz * CHUNK_WORLD_SIZE + VOXEL_SIZE, maxZ: (cz + n) * CHUNK_WORLD_SIZE - VOXEL_SIZE,
  };
}

// Checks the chunks the player is colliding with right now, not freshly built ones
function liveParity({ world, player }, tolerance) {
  const { x, z } = player.position;
  const live = world.collision.meshesNear(x, z).map((m) => m.positions);
  const cx = Math.floor(x / CHUNK_WORLD_SIZE), cz = Math.floor(z / CHUNK_WORLD_SIZE);
  return compareWithGpu(world, live, chunkBox(cx - 1, cz - 1, 3), tolerance);
}

// Places where collision and visible terrain once disagreed; always surveyed first
const PAST_MISMATCHES = [
  [-2889, -7598], [4085, 4355], [4244, 3701], [-4015, -2145], [-3245, -6545], [1580, -1153],
  [5485, 838], [5420, 695], [-2980, 7400], [5319, -2460], [-5649, 6180], [3811, -4097], [-261, -3722], [1867, -8351],
];

// Compares one worker-style chunk at each of n places: past mismatches, then seeded random ones across the world
// Places are numbered so that long surveys can run in batches (from..to).
async function survey(world, from, to, seed) {
  const random = (i) => {
    let h = Math.imul(i + 1, 374761393) + Math.imul(seed, 668265263);
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
    h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
    return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
  };
  const { update } = world;
  world.update = () => {}; // keep the game loop from moving the terrain back between steps
  const places = [];
  try {
    for (let i = from; i < to; i++) {
      const [x, z] = PAST_MISMATCHES[i] ?? [(random(2 * i) - 0.5) * 11600, -8000 + random(2 * i + 1) * 15700];
      const cx = Math.floor(x / CHUNK_WORLD_SIZE), cz = Math.floor(z / CHUNK_WORLD_SIZE);
      world.gpuTerrain.update(x, z);
      const [{ positions }] = buildCollisionChunks(cx, cz);
      const r = await compareWithGpu(world, positions ? [positions] : [], chunkBox(cx, cz, 1));
      places.push({ x: Math.round(x), z: Math.round(z), pct: Math.max(r.cpuOnlyPct, r.gpuOnlyPct), missed: r.missed });
    }
  } finally {
    world.update = update;
  }
  return places;
}

// Median/p95 of main-thread work per frame and of frame intervals, sampled over n frames.
function frameStats(perf, n = 120) {
  perf.cpuMs.length = 0;
  perf.frameMs.length = 0;
  const deadline = performance.now() + 15_000;
  return new Promise((resolve, reject) => {
    const poll = () => {
      if (perf.cpuMs.length < n) {
        if (performance.now() > deadline) return reject(new Error(`game loop stalled: ${perf.cpuMs.length}/${n} frames in 15s`));
        return setTimeout(poll, 50);
      }
      const q = (arr, p) => +[...arr].sort((a, b) => a - b)[Math.floor(arr.length * p)].toFixed(2);
      resolve({
        cpuMedianMs: q(perf.cpuMs, 0.5), cpuP95Ms: q(perf.cpuMs, 0.95),
        frameMedianMs: q(perf.frameMs, 0.5), frameP95Ms: q(perf.frameMs, 0.95),
      });
    };
    poll();
  });
}

// GPU time, not tied to the screen's refresh rate: ms per frame at shares of the normal resolution, and of the steps in
// which a ring is rebuilt while walking (each has to fit into a frame along with the picture).
async function gpuCost({ renderer, softGlow, scene, camera, world, setSharpness }, shares = [1, 0.5]) {
  const { queue } = renderer.backend.device, { gpuTerrain } = world;
  const done = () => queue.onSubmittedWorkDone();
  const draw = () => {
    renderer._nodes.nodeFrame.update();
    if (softGlow) softGlow.render(); else renderer.render(scene, camera);
  };
  const round = (ms) => +ms.toFixed(2);
  const frameMs = {}, rebuildMs = [];
  for (const share of shares) {
    setSharpness(share);
    frameMs[share] = round(await frameCost(draw, done));
  }
  setSharpness(1);
  const { update } = world;
  world.update = () => {}; // Or the game loop would start a rebuild of its own in between
  try {
    for (const ring of gpuTerrain.rings.slice(0, 2)) {
      const steps = [];
      const job = gpuTerrain._rebuild(ring, ring.centerX, ring.centerZ);
      for (let ended = false; !ended;) {
        await done();
        const start = performance.now();
        ended = job.next().done;
        await done();
        steps.push(performance.now() - start);
      }
      rebuildMs.push({ steps: steps.length, slowest: round(Math.max(...steps)), total: round(steps.reduce((a, b) => a + b)) });
    }
  } finally {
    world.update = update;
  }
  return { frameMs, rebuildMs };
}

export function installDebugHandle(refs) {
  // Assign onto refs (not a spread) so live getters such as gameState keep working
  window.__outkarst = Object.assign(refs, {
    parity: (tolerance) => liveParity(refs, tolerance),
    survey: (from, to, seed) => survey(refs.world, from, to, seed),
    gpuCost: (shares) => gpuCost(refs, shares),
    frameStats: (n) => frameStats(refs.perf, n),
  });
}
