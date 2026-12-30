import * as THREE from 'three/webgpu';
import { buildCollisionChunks, CELLS_XZ, CHUNK_WORLD_SIZE, raymarchWorldDensity, VOXEL_SIZE } from './terrainMath.js';

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _hit = new THREE.Vector3();

// Collision chunk whose triangles are bucketed into its 22x22 voxel columns. Player rays are short, so each one
// tests a few dozen triangles instead of the whole chunk (5k-15k). Hits match THREE.Mesh with a FrontSide material.
export class ChunkCollider extends THREE.Object3D {
  constructor(cx, cz, positions) {
    super();
    this.isTerrain = true;
    this.positions = positions;
    this.originX = cx * CHUNK_WORLD_SIZE;
    this.originZ = cz * CHUNK_WORLD_SIZE;
    this.matrixAutoUpdate = false;

    const triCount = positions.length / 9;
    this._stamp = new Uint32Array(triCount);
    this._query = 0;

    // Counting sort of triangles into columns: cellStart[c]..cellStart[c + 1] indexes into cellTris.
    // Border quads stick out of the chunk by up to a voxel; clamping keeps them in the edge columns.
    const spans = new Uint8Array(triCount * 4);
    const cellStart = new Uint32Array(CELLS_XZ * CELLS_XZ + 1);
    for (let t = 0; t < triCount; t++) {
      const p = t * 9;
      const s = t * 4;
      spans[s] = this._cellX(Math.min(positions[p], positions[p + 3], positions[p + 6]));
      spans[s + 1] = this._cellX(Math.max(positions[p], positions[p + 3], positions[p + 6]));
      spans[s + 2] = this._cellZ(Math.min(positions[p + 2], positions[p + 5], positions[p + 8]));
      spans[s + 3] = this._cellZ(Math.max(positions[p + 2], positions[p + 5], positions[p + 8]));
      for (let z = spans[s + 2]; z <= spans[s + 3]; z++) {
        for (let x = spans[s]; x <= spans[s + 1]; x++) cellStart[z * CELLS_XZ + x + 1]++;
      }
    }
    for (let i = 1; i < cellStart.length; i++) cellStart[i] += cellStart[i - 1];
    const cursor = cellStart.slice();
    const cellTris = new Uint32Array(cellStart[cellStart.length - 1]);
    for (let t = 0; t < triCount; t++) {
      const s = t * 4;
      for (let z = spans[s + 2]; z <= spans[s + 3]; z++) {
        for (let x = spans[s]; x <= spans[s + 1]; x++) cellTris[cursor[z * CELLS_XZ + x]++] = t;
      }
    }
    this.cellStart = cellStart;
    this.cellTris = cellTris;
  }

  _cellX(x) {
    return Math.max(0, Math.min(CELLS_XZ - 1, Math.floor((x - this.originX) / VOXEL_SIZE)));
  }

  _cellZ(z) {
    return Math.max(0, Math.min(CELLS_XZ - 1, Math.floor((z - this.originZ) / VOXEL_SIZE)));
  }

  raycast(raycaster, intersects) {
    const { origin, direction } = raycaster.ray;
    const { near, far } = raycaster;

    // Vertical rays (floor and ceiling checks) stay in one column, and far may be Infinity
    if (Math.abs(direction.x) < 1e-9 && Math.abs(direction.z) < 1e-9) {
      this._testCell(this._cellZ(origin.z) * CELLS_XZ + this._cellX(origin.x), ++this._query, raycaster, intersects);
      return;
    }

    // Clip the ray to the chunk's XZ bounds, grown by one voxel for the overhanging border quads
    let t0 = near;
    let t1 = far;
    for (const [o, d, min] of [[origin.x, direction.x, this.originX], [origin.z, direction.z, this.originZ]]) {
      const lo = min - VOXEL_SIZE;
      const hi = min + CHUNK_WORLD_SIZE + VOXEL_SIZE;
      if (Math.abs(d) < 1e-9) {
        if (o < lo || o > hi) return;
      } else {
        const a = (lo - o) / d;
        const b = (hi - o) / d;
        t0 = Math.max(t0, Math.min(a, b));
        t1 = Math.min(t1, Math.max(a, b));
      }
    }
    if (t0 > t1) return;

    // Walk the ray in voxel-sized steps, visiting every column its XZ bounding box touches
    const query = ++this._query;
    const horiz = Math.hypot(direction.x, direction.z);
    const steps = Math.max(1, Math.ceil(((t1 - t0) * horiz) / VOXEL_SIZE));
    const dt = (t1 - t0) / steps;
    for (let i = 0; i < steps; i++) {
      const ta = t0 + i * dt;
      const tb = ta + dt;
      const xa = this._cellX(origin.x + direction.x * ta), xb = this._cellX(origin.x + direction.x * tb);
      const za = this._cellZ(origin.z + direction.z * ta), zb = this._cellZ(origin.z + direction.z * tb);
      for (let z = Math.min(za, zb); z <= Math.max(za, zb); z++) {
        for (let x = Math.min(xa, xb); x <= Math.max(xa, xb); x++) {
          this._testCell(z * CELLS_XZ + x, query, raycaster, intersects);
        }
      }
    }
  }

  _testCell(cell, query, raycaster, intersects) {
    const { ray, near, far } = raycaster;
    for (let i = this.cellStart[cell]; i < this.cellStart[cell + 1]; i++) {
      const t = this.cellTris[i];
      if (this._stamp[t] === query) continue;
      this._stamp[t] = query;
      _a.fromArray(this.positions, t * 9);
      _b.fromArray(this.positions, t * 9 + 3);
      _c.fromArray(this.positions, t * 9 + 6);
      if (!ray.intersectTriangle(_a, _b, _c, true, _hit)) continue;
      const distance = ray.origin.distanceTo(_hit);
      if (distance < near || distance > far) continue;
      const normal = THREE.Triangle.getNormal(_a, _b, _c, new THREE.Vector3());
      intersects.push({ distance, point: _hit.clone(), object: this, face: { normal } });
    }
  }
}

const _sight = new THREE.Raycaster();
const _toTarget = new THREE.Vector3();

// Does rock hide the target (the player's head) from the source (the Arbiter, a tower)? Around the target this asks the
// collision mesh, which is the rock being drawn. The raw density, used further away, is off by a few metres near edges.
// skip: metres next to the source to ignore.
export function rockBetween(collision, source, target, skip) {
  const dir = _toTarget.copy(target).sub(source);
  let far = dir.length();
  dir.divideScalar(far);
  far -= 1.2;
  if (far <= skip) return false;
  // As far as the mesh is certain to reach. Chunks still streaming in elsewhere do not matter.
  const reach = Math.min(far - skip, collision.loadedAlong(target, dir));
  if (reach > 0) {
    _sight.set(target, dir.clone().negate());
    _sight.near = 0.05;
    _sight.far = reach;
    if (_sight.intersectObjects(collision.meshesNear(target.x, target.z), false).length > 0) return true;
    far -= reach;
  }
  // Finer steps just beyond the mesh, where most cover is: long ones jump over edges
  const fine = Math.max(skip, far - 200);
  return raymarchWorldDensity(source, dir, fine, far, null, 5) >= 0 || raymarchWorldDensity(source, dir, skip, fine) >= 0;
}

// Meshes of the towers and pylons that a line of sight may cross, however far from either end they stand.
// groups: { meshes, x, z, radiusSq }
export function solidsBetween(groups, from, to) {
  const list = [];
  const abx = to.x - from.x, abz = to.z - from.z;
  const lengthSq = abx * abx + abz * abz || 1;
  for (const { meshes, x, z, radiusSq } of groups) {
    const t = Math.max(0, Math.min(1, ((x - from.x) * abx + (z - from.z) * abz) / lengthSq));
    const dx = from.x + abx * t - x, dz = from.z + abz * t - z;
    if (dx * dx + dz * dz <= radiusSq) list.push(...meshes);
  }
  return list;
}

// Distance from the source to the first rock along dir, or -1. Uses the collision mesh wherever it is loaded, like
// rockBetween, so a beam stops at the rock being drawn.
export function rockAlong(collision, source, dir, skip, max) {
  const span = collision.loadedSpan(source, dir, skip, max);
  if (!span) return raymarchWorldDensity(source, dir, skip, max);
  const before = raymarchWorldDensity(source, dir, skip, span[0]);
  if (before >= 0) return before;
  _sight.set(source, dir);
  _sight.near = span[0];
  _sight.far = span[1];
  const x = (collision.cx + 0.5) * CHUNK_WORLD_SIZE, z = (collision.cz + 0.5) * CHUNK_WORLD_SIZE;
  const hit = _sight.intersectObjects(collision.meshesNear(x, z), false)[0];
  return hit ? hit.distance : raymarchWorldDensity(source, dir, span[1], max);
}

const createChunkWorker = () => new Worker(new URL('./chunkWorker.js', import.meta.url), { type: 'module' });

// Keeps the 3x3 collision chunks around the player loaded, streaming new ones from Web Workers.
export class CollisionCache {
  // Three workers: walking straight into a new chunk needs three chunks (~0.6s each) before the player gets there
  constructor(createWorker = createChunkWorker, workerCount = 3) {
    this.chunks = new Map(); // "cx,cz" -> { cx, cz, mesh } (mesh is null for an empty chunk)
    this.inFlight = new Set(); // keys a worker is building right now
    this.pending = []; // wanted chunks not yet handed to a worker; replaced whenever the player changes chunk
    this.ahead = new Map(); // key -> chunk, or null until built: around places the player may jump to (prepare)
    this.cx = NaN;
    this.cz = NaN;
    this.idle = [];
    for (let i = 0; i < workerCount; i++) this._addWorker(createWorker());
  }

  _addWorker(worker) {
    worker.onmessage = ({ data }) => {
      this.inFlight.delete(worker.jobKey);
      this._store(data);
      this._release(worker);
    };
    worker.onerror = (e) => {
      // The chunk stays missing until the player next changes chunk, which requests it again
      console.error(`[CollisionCache] chunk ${worker.jobKey} failed: ${e.message}`);
      if (this.ahead.get(worker.jobKey) === null) this.ahead.delete(worker.jobKey); // loadNow builds it if it is needed
      this.inFlight.delete(worker.jobKey);
      this._release(worker);
    };
    this.idle.push(worker);
  }

  _release(worker) {
    this.idle.push(worker);
    this._pump();
  }

  _pump() {
    while (this.idle.length > 0) {
      const job = this.pending.shift() ?? this._nextAhead(); // What the player needs now comes first
      if (!job) return;
      const worker = this.idle.pop();
      worker.jobKey = `${job.cx},${job.cz}`;
      this.inFlight.add(worker.jobKey);
      worker.postMessage(job);
    }
  }

  _inRange(cx, cz) {
    return Math.abs(cx - this.cx) <= 2 && Math.abs(cz - this.cz) <= 2;
  }

  _store({ cx, cz, positions }) {
    const key = `${cx},${cz}`;
    const here = this._inRange(cx, cz) && !this.chunks.has(key), later = this.ahead.get(key) === null;
    if (!here && !later) return;
    const chunk = { cx, cz, mesh: positions ? new ChunkCollider(cx, cz, positions) : null };
    if (here) this.chunks.set(key, chunk);
    if (later) this.ahead.set(key, chunk);
  }

  _nextAhead() {
    for (const [key, chunk] of this.ahead) {
      if (chunk || this.inFlight.has(key)) continue;
      const [cx, cz] = key.split(',').map(Number);
      return { cx, cz };
    }
    return null;
  }

  // Builds the chunks around places the player may jump to (restart, load) in the workers, so that loadNow finds them
  // ready. Replaces the places given before. places: { x, z }
  prepare(places) {
    const before = this.ahead;
    this.ahead = new Map();
    for (const { x, z } of places) {
      const cx = Math.floor(x / CHUNK_WORLD_SIZE), cz = Math.floor(z / CHUNK_WORLD_SIZE);
      for (let i = 0; i < 9; i++) {
        const key = `${cx + (i % 3) - 1},${cz + Math.floor(i / 3) - 1}`;
        this.ahead.set(key, before.get(key) ?? this.chunks.get(key) ?? null);
      }
    }
    this._pump();
  }

  _takePrepared() {
    for (const { cx, cz } of this._missing()) {
      const chunk = this.ahead.get(`${cx},${cz}`);
      if (chunk) this.chunks.set(`${cx},${cz}`, chunk);
    }
  }

  _moveTo(x, z) {
    this.cx = Math.floor(x / CHUNK_WORLD_SIZE);
    this.cz = Math.floor(z / CHUNK_WORLD_SIZE);
    for (const [key, rec] of this.chunks) {
      if (!this._inRange(rec.cx, rec.cz)) this.chunks.delete(key);
    }
  }

  _missing() {
    const list = [];
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const cx = this.cx + dx;
        const cz = this.cz + dz;
        if (!this.chunks.has(`${cx},${cz}`)) list.push({ cx, cz });
      }
    }
    return list;
  }

  // Per-frame: streams in whatever is missing when the player enters a new chunk
  update(x, z) {
    if (Math.floor(x / CHUNK_WORLD_SIZE) === this.cx && Math.floor(z / CHUNK_WORLD_SIZE) === this.cz) return;
    this._moveTo(x, z);
    this._takePrepared();
    this.pending = this._missing().filter((c) => !this.inFlight.has(`${c.cx},${c.cz}`));
    this._pump();
  }

  // Blocks until all 9 chunks exist (spawn, restart, load); at once if they were prepared
  loadNow(x, z) {
    this._moveTo(x, z);
    this.pending = [];
    this._takePrepared();
    if (this._missing().length === 0) return;
    for (const chunk of buildCollisionChunks(this.cx - 1, this.cz - 1, 3)) this._store(chunk);
  }

  // How far one can go from the target against dir before entering a chunk that is not loaded (one chunk at most)
  loadedAlong(target, dir) {
    const max = CHUNK_WORLD_SIZE / Math.max(0.2, Math.hypot(dir.x, dir.z));
    const steps = Math.ceil(CHUNK_WORLD_SIZE / VOXEL_SIZE);
    for (let i = 0; i <= steps; i++) {
      const t = (i / steps) * max;
      const cx = Math.floor((target.x - dir.x * t) / CHUNK_WORLD_SIZE);
      const cz = Math.floor((target.z - dir.z * t) / CHUNK_WORLD_SIZE);
      if (!this.chunks.has(`${cx},${cz}`)) return (Math.max(0, i - 1) / steps) * max;
    }
    return max;
  }

  // The part [from, to] of a ray that crosses the 3x3 loaded chunks, or null
  loadedSpan(source, dir, from, to) {
    if (Number.isNaN(this.cx) || this._missing().length > 0) return null;
    for (const [o, d, c] of [[source.x, dir.x, this.cx], [source.z, dir.z, this.cz]]) {
      const lo = (c - 1) * CHUNK_WORLD_SIZE, hi = (c + 2) * CHUNK_WORLD_SIZE;
      if (Math.abs(d) < 1e-9) {
        if (o < lo || o > hi) return null;
      } else {
        const a = (lo - o) / d, b = (hi - o) / d;
        from = Math.max(from, Math.min(a, b));
        to = Math.min(to, Math.max(a, b));
      }
    }
    return from < to ? [from, to] : null;
  }

  meshesNear(x, z) {
    const cx = Math.floor(x / CHUNK_WORLD_SIZE);
    const cz = Math.floor(z / CHUNK_WORLD_SIZE);
    const list = [];
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const mesh = this.chunks.get(`${cx + dx},${cz + dz}`)?.mesh;
        if (mesh) list.push(mesh);
      }
    }
    return list;
  }
}
