// Debug/verification handle, loaded only with ?debug=1 (see tools/verify.mjs).
// Exposes live game state as window.__outkarst plus a CPU <-> GPU terrain parity check.
import { buildCollisionChunks, CHUNK_WORLD_SIZE, VOXEL_SIZE } from './terrainMath.js';

// Copies a clipmap ring's emitted vertices back from the GPU (debug only: the game itself never reads back).
async function readRingPositions(gpuTerrain, ringIndex) {
  const { device, backend } = gpuTerrain;
  const ring = gpuTerrain.rings[ringIndex];
  const posBuf = backend.get(ring.mesh.geometry.attributes.position).buffer;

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

  const count = new Uint32Array(await read(ring.indGpuBuf, 16))[0];
  if (count === 0) return new Float32Array(0);
  return new Float32Array(await read(posBuf, count * 16));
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

// Compares the 3x3 CPU collision chunks around (x, z) with the GPU Ring 0 mesh the player sees.
//   cpuOnly = collision with nothing drawn (invisible walls/floors)
//   gpuOnly = drawn terrain with no collision (fall-through)
async function terrainParity(world, x, z, tolerance = 0.5) {
  const gpu = await readRingPositions(world.gpuTerrain, 0);
  const cx0 = Math.floor(x / CHUNK_WORLD_SIZE), cz0 = Math.floor(z / CHUNK_WORLD_SIZE);
  const parts = buildCollisionChunks(cx0 - 1, cz0 - 1, 3).map((c) => c.positions).filter(Boolean);
  const cpu = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of parts) { cpu.set(p, off); off += p.length; }

  // Stay one voxel inside the outer border, where only one side has emitted geometry
  const box = {
    minX: (cx0 - 1) * CHUNK_WORLD_SIZE + VOXEL_SIZE, maxX: (cx0 + 2) * CHUNK_WORLD_SIZE - VOXEL_SIZE,
    minZ: (cz0 - 1) * CHUNK_WORLD_SIZE + VOXEL_SIZE, maxZ: (cz0 + 2) * CHUNK_WORLD_SIZE - VOXEL_SIZE,
  };
  const c = bucketVertices(cpu, 3, box);
  const g = bucketVertices(gpu, 4, box);
  const cpuOnly = unmatched(c, g, tolerance);
  const gpuOnly = unmatched(g, c, tolerance);
  const pct = (n, d) => +((100 * n) / Math.max(1, d)).toFixed(3);
  return {
    cpuVerts: c.unique.length,
    gpuVerts: g.unique.length,
    cpuOnlyPct: pct(cpuOnly.length, c.unique.length),
    gpuOnlyPct: pct(gpuOnly.length, g.unique.length),
    cpuOnlySample: cpuOnly.slice(0, 5).map((v) => v.map((n) => +n.toFixed(1))),
    gpuOnlySample: gpuOnly.slice(0, 5).map((v) => v.map((n) => +n.toFixed(1))),
  };
}

// Median/p95 of main-thread work per frame and of frame intervals, sampled over n frames.
function frameStats(perf, n = 120) {
  perf.cpuMs.length = 0;
  perf.frameMs.length = 0;
  return new Promise((resolve) => {
    const poll = () => {
      if (perf.cpuMs.length < n) return setTimeout(poll, 50);
      const q = (arr, p) => +[...arr].sort((a, b) => a - b)[Math.floor(arr.length * p)].toFixed(2);
      resolve({
        cpuMedianMs: q(perf.cpuMs, 0.5), cpuP95Ms: q(perf.cpuMs, 0.95),
        frameMedianMs: q(perf.frameMs, 0.5), frameP95Ms: q(perf.frameMs, 0.95),
      });
    };
    poll();
  });
}

export function installDebugHandle(refs) {
  // Assign onto refs (not a spread) so live getters such as gameState keep working
  window.__outkarst = Object.assign(refs, {
    parity: (tolerance) => terrainParity(refs.world, refs.player.position.x, refs.player.position.z, tolerance),
    frameStats: (n) => frameStats(refs.perf, n),
  });
}
