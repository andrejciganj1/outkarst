import * as THREE from 'three';
import {
  WORLD_HALF_X,
  WORLD_HALF_Z,
  SPAWN_X,
  SPAWN_Z,
  SANCTUM_X,
  SANCTUM_Z,
  SANCTUM_WIN_RADIUS,
  CELLS_XZ,
  CELLS_Y,
  VOXEL_SIZE,
  CHUNK_WORLD_SIZE,
  LOD1_CELLS_XZ,
  LOD1_CELLS_Y,
  LOD1_VOXEL_SIZE,
  LOD1_CHUNK_SIZE,
  LOD2_CELLS_XZ,
  LOD2_CELLS_Y,
  LOD2_VOXEL_SIZE,
  LOD2_CHUNK_SIZE,
  LOD3_CELLS_XZ,
  LOD3_CELLS_Y,
  LOD3_VOXEL_SIZE,
  LOD3_CHUNK_SIZE,
  getMacroElevation,
  getVerticalityFactor,
  sampleColumnContext,
  sampleWorldDensityWithColumn,
  sampleWorldDensity,
  findTopSurfaceY,
  raymarchWorldDensity,
  estimateApproxSurfaceY,
  buildVolumetricChunkData,
} from './terrainMath.js';

export {
  WORLD_HALF_X,
  WORLD_HALF_Z,
  SANCTUM_WIN_RADIUS,
  CELLS_XZ,
  CELLS_Y,
  VOXEL_SIZE,
  CHUNK_WORLD_SIZE,
  getMacroElevation,
  getVerticalityFactor,
  sampleColumnContext,
  sampleWorldDensityWithColumn,
  sampleWorldDensity,
  findTopSurfaceY,
  raymarchWorldDensity,
};

export const SPAWN_POS = new THREE.Vector3(SPAWN_X, 0, SPAWN_Z);
export const SANCTUM_POS = new THREE.Vector3(SANCTUM_X, 0, SANCTUM_Z);

// Exact nested 2x2 radii:
//   LOD0 (110m): 3x3 LOD1 cells = 6x6 chunks (~330m radius)
//   LOD1 (220m): 5x5 LOD2 cells = 10x10 chunks (~1.1 km radius)
//   LOD2 (440m): 5x5 LOD3 cells = 10x10 chunks (~2.2 km radius)
//   LOD3 (880m): circular radius 10 (~8.8 km radius = 17.6 km diameter of real 3D volumetric terrain!)
const VIEW_RADIUS_LOD1_FOR_LOD0 = 1;
const VIEW_RADIUS_LOD2_FOR_LOD1 = 2;
const VIEW_RADIUS_LOD3_FOR_LOD2 = 2;
const LOD3_VIEW_RADIUS = 10;

function createRng(seed) {
  let s = seed >>> 0;
  return () => {
    s += 0x6d2b79f5;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const _cFloor = new THREE.Color(0x69707d);
const _cWarm = new THREE.Color(0x8a5b42);
const _cDeep = new THREE.Color(0x212d38);
const _cAsh = new THREE.Color(0x262832);

function createGeoFromData(data) {
  if (!data || !data.positions || data.positions.length === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
  geo.computeVertexNormals();
  return geo;
}

// =========================================================
// BUILD THE UNIFIED 20 KM 4-TIER VOLUMETRIC WORLD
// =========================================================
export function buildVolumetricWorld(scene) {
  const rng = createRng(99103);

  const terrainMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.92,
    metalness: 0.05,
    flatShading: true,
    side: THREE.FrontSide,
    shadowSide: THREE.DoubleSide,
  });

  // 1. Far-Range Continental Horizon Mesh (~8.8km -> 20km):
  //    Inside the active 8.8km 3D volumetric zone, vertices stay below bedrock (macroY - 24);
  //    beyond 7.8km -> 9.2km they smoothly rise to approximate ridge height out to 20km!
  const macroUniforms = {
    uPlayerPos: { value: new THREE.Vector3(SPAWN_POS.x, 0, SPAWN_POS.z) },
  };
  {
    const macroGeo = new THREE.PlaneGeometry(14800, 23600, 180, 280);
    macroGeo.rotateX(-Math.PI / 2);
    const pos = macroGeo.attributes.position;
    const cols = new Float32Array(pos.count * 3);
    const baseYs = new Float32Array(pos.count);
    const cTmp = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const macroY = getMacroElevation(x, z);
      const approxY = estimateApproxSurfaceY(x, z);
      baseYs[i] = macroY - 175;
      pos.setY(i, approxY);

      const yNorm = Math.max(0, Math.min(1, approxY / 1020));
      const relief = Math.max(0, Math.min(1, (approxY - macroY) / 160));
      cTmp.lerpColors(_cDeep, _cFloor, Math.min(1, yNorm * 0.72 + relief * 0.35));
      if (z > 1500 && z < 6800) cTmp.lerp(_cWarm, 0.45);
      else if (z < -4000) cTmp.lerp(_cAsh, 0.50);
      cols[i * 3] = cTmp.r;
      cols[i * 3 + 1] = cTmp.g;
      cols[i * 3 + 2] = cTmp.b;
    }
    macroGeo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    macroGeo.setAttribute('aBaseY', new THREE.BufferAttribute(baseYs, 1));
    macroGeo.computeVertexNormals();

    const macroMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.95,
      metalness: 0.04,
      flatShading: true,
      side: THREE.FrontSide,
    });
    macroMat.onBeforeCompile = (shader) => {
      shader.uniforms.uPlayerPos = macroUniforms.uPlayerPos;
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           attribute float aBaseY;
           uniform vec3 uPlayerPos;`
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
           float dCamMacro = length(transformed.xz - uPlayerPos.xz);
           float lodMacroFade = smoothstep(7800.0, 9200.0, dCamMacro);
           transformed.y = mix(aBaseY, transformed.y, lodMacroFade);`
        );
    };
    const macroMesh = new THREE.Mesh(macroGeo, macroMat);
    macroMesh.matrixAutoUpdate = false;
    macroMesh.updateMatrix();
    scene.add(macroMesh);
  }

  // 2. 4-Tier Parallel Web Worker 3D Volumetric Chunk Manager (0m -> 8.8 km radius = 17.6 km diameter!)
  const lodMaps = [new Map(), new Map(), new Map(), new Map()]; // 0..3: "cx,cz" -> { cx, cz, mesh }
  const chunks = lodMaps[0];
  const lod1Chunks = lodMaps[1];
  const lod2Chunks = lodMaps[2];
  const lod3Chunks = lodMaps[3];
  const inFlight = new Set(); // "lod:cx,cz"
  const pendingJobs = [];     // sorted job queue for idle workers
  const extraSolidGroups = [];

  let activeBounds = {
    minCx: 0, maxCx: -1, minCz: 0, maxCz: -1,
    minLx: 0, maxLx: -1, minLz: 0, maxLz: -1,
    minMx: 0, maxMx: -1, minMz: 0, maxMz: -1,
    curNx: 0, curNz: 0,
  };
  let lastStreamCx = NaN;
  let lastStreamCz = NaN;
  let totalTargetChunks = 0;

  function isLod1CoveredByLod0(lx, lz) {
    return (
      chunks.has(`${lx * 2},${lz * 2}`) &&
      chunks.has(`${lx * 2 + 1},${lz * 2}`) &&
      chunks.has(`${lx * 2},${lz * 2 + 1}`) &&
      chunks.has(`${lx * 2 + 1},${lz * 2 + 1}`)
    );
  }

  function isLod1CellLoaded(lx, lz) {
    return lod1Chunks.has(`${lx},${lz}`) || isLod1CoveredByLod0(lx, lz);
  }

  function isLod2CoveredByLod1(mx, mz) {
    return (
      isLod1CellLoaded(mx * 2, mz * 2) &&
      isLod1CellLoaded(mx * 2 + 1, mz * 2) &&
      isLod1CellLoaded(mx * 2, mz * 2 + 1) &&
      isLod1CellLoaded(mx * 2 + 1, mz * 2 + 1)
    );
  }

  function isLod2CellLoaded(mx, mz) {
    return lod2Chunks.has(`${mx},${mz}`) || isLod2CoveredByLod1(mx, mz);
  }

  function isLod3CoveredByLod2(nx, nz) {
    return (
      isLod2CellLoaded(nx * 2, nz * 2) &&
      isLod2CellLoaded(nx * 2 + 1, nz * 2) &&
      isLod2CellLoaded(nx * 2, nz * 2 + 1) &&
      isLod2CellLoaded(nx * 2 + 1, nz * 2 + 1)
    );
  }

  function isJobInBounds(lod, cx, cz) {
    const b = activeBounds;
    if (lod === 0) return cx >= b.minCx && cx <= b.maxCx && cz >= b.minCz && cz <= b.maxCz;
    if (lod === 1) return cx >= b.minLx && cx <= b.maxLx && cz >= b.minLz && cz <= b.maxLz;
    if (lod === 2) return cx >= b.minMx && cx <= b.maxMx && cz >= b.minMz && cz <= b.maxMz;
    return Math.abs(cx - b.curNx) <= LOD3_VIEW_RADIUS + 1 && Math.abs(cz - b.curNz) <= LOD3_VIEW_RADIUS + 1;
  }

  function updateParentVisibility(lod, cx, cz) {
    if (lod === 0) {
      const lx = Math.floor(cx / 2), lz = Math.floor(cz / 2);
      const r1 = lod1Chunks.get(`${lx},${lz}`);
      if (r1?.mesh && isLod1CoveredByLod0(lx, lz)) r1.mesh.visible = false;
      const mx = Math.floor(lx / 2), mz = Math.floor(lz / 2);
      const r2 = lod2Chunks.get(`${mx},${mz}`);
      if (r2?.mesh && isLod2CoveredByLod1(mx, mz)) r2.mesh.visible = false;
      const nx = Math.floor(mx / 2), nz = Math.floor(mz / 2);
      const r3 = lod3Chunks.get(`${nx},${nz}`);
      if (r3?.mesh && isLod3CoveredByLod2(nx, nz)) r3.mesh.visible = false;
    } else if (lod === 1) {
      const mx = Math.floor(cx / 2), mz = Math.floor(cz / 2);
      const r2 = lod2Chunks.get(`${mx},${mz}`);
      if (r2?.mesh && isLod2CoveredByLod1(mx, mz)) r2.mesh.visible = false;
      const nx = Math.floor(mx / 2), nz = Math.floor(mz / 2);
      const r3 = lod3Chunks.get(`${nx},${nz}`);
      if (r3?.mesh && isLod3CoveredByLod2(nx, nz)) r3.mesh.visible = false;
    } else if (lod === 2) {
      const nx = Math.floor(cx / 2), nz = Math.floor(cz / 2);
      const r3 = lod3Chunks.get(`${nx},${nz}`);
      if (r3?.mesh && isLod3CoveredByLod2(nx, nz)) r3.mesh.visible = false;
    }
  }

  function installChunkMesh(lod, cx, cz, key, data) {
    const map = lodMaps[lod];
    if (map.has(key) || !isJobInBounds(lod, cx, cz)) return;

    const geo = createGeoFromData(data);
    let mesh = null;
    if (geo) {
      mesh = new THREE.Mesh(geo, terrainMat);
      mesh.castShadow = lod === 0;
      mesh.receiveShadow = lod <= 1; // LOD2/LOD3 are >1.1km away (outside 165m shadow frustum!)
      if (lod === 1) mesh.visible = !isLod1CoveredByLod0(cx, cz);
      else if (lod === 2) mesh.visible = !isLod2CoveredByLod1(cx, cz);
      else if (lod === 3) mesh.visible = !isLod3CoveredByLod2(cx, cz);
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      scene.add(mesh);
    }
    map.set(key, { cx, cz, mesh });
    updateParentVisibility(lod, cx, cz);
  }

  // Web Worker Pool (2..4 background threads -> zero main-thread stutter & ~3x faster 17.6km load!)
  const workerCount = Math.min(4, Math.max(2, (navigator.hardwareConcurrency || 4) - 1));
  const workers = [];
  const idleWorkers = [];

  function dispatchNextJob(worker) {
    while (pendingJobs.length > 0) {
      const job = pendingJobs.shift();
      const jobTag = `${job.lod}:${job.key}`;
      if (lodMaps[job.lod].has(job.key) || !isJobInBounds(job.lod, job.cx, job.cz)) {
        inFlight.delete(jobTag);
        continue;
      }
      worker.postMessage(job);
      return;
    }
    idleWorkers.push(worker);
  }

  for (let i = 0; i < workerCount; i++) {
    const w = new Worker(new URL('./chunkWorker.js', import.meta.url), { type: 'module' });
    w.onmessage = (e) => {
      const { lod, cx, cz, key, positions, colors } = e.data;
      inFlight.delete(`${lod}:${key}`);
      installChunkMesh(lod, cx, cz, key, positions ? { positions, colors } : null);
      dispatchNextJob(w);
    };
    workers.push(w);
    idleWorkers.push(w);
  }

  function viewPriority(dx, dz, lookX, lookZ) {
    const dist = Math.hypot(dx, dz) || 0.001;
    const dot = (dx * lookX + dz * lookZ) / dist;
    const dirWeight = dot > 0 ? 1.0 - dot * 0.65 : 1.0 - dot * 0.35;
    return dist * dirWeight;
  }

  function streamChunks(camX, camZ, lookX = 0, lookZ = -1, forceRescan = false) {
    const curCx = Math.floor(camX / CHUNK_WORLD_SIZE);
    const curCz = Math.floor(camZ / CHUNK_WORLD_SIZE);

    if (!forceRescan && curCx === lastStreamCx && curCz === lastStreamCz) {
      return;
    }
    lastStreamCx = curCx;
    lastStreamCz = curCz;

    const curLx = Math.floor(camX / LOD1_CHUNK_SIZE);
    const curLz = Math.floor(camZ / LOD1_CHUNK_SIZE);
    const curMx = Math.floor(camX / LOD2_CHUNK_SIZE);
    const curMz = Math.floor(camZ / LOD2_CHUNK_SIZE);
    const curNx = Math.floor(camX / LOD3_CHUNK_SIZE);
    const curNz = Math.floor(camZ / LOD3_CHUNK_SIZE);

    const minCx = (curLx - VIEW_RADIUS_LOD1_FOR_LOD0) * 2;
    const maxCx = (curLx + VIEW_RADIUS_LOD1_FOR_LOD0) * 2 + 1;
    const minCz = (curLz - VIEW_RADIUS_LOD1_FOR_LOD0) * 2;
    const maxCz = (curLz + VIEW_RADIUS_LOD1_FOR_LOD0) * 2 + 1;

    const minLx = (curMx - VIEW_RADIUS_LOD2_FOR_LOD1) * 2;
    const maxLx = (curMx + VIEW_RADIUS_LOD2_FOR_LOD1) * 2 + 1;
    const minLz = (curMz - VIEW_RADIUS_LOD2_FOR_LOD1) * 2;
    const maxLz = (curMz + VIEW_RADIUS_LOD2_FOR_LOD1) * 2 + 1;

    const minMx = (curNx - VIEW_RADIUS_LOD3_FOR_LOD2) * 2;
    const maxMx = (curNx + VIEW_RADIUS_LOD3_FOR_LOD2) * 2 + 1;
    const minMz = (curNz - VIEW_RADIUS_LOD3_FOR_LOD2) * 2;
    const maxMz = (curNz + VIEW_RADIUS_LOD3_FOR_LOD2) * 2 + 1;

    activeBounds = { minCx, maxCx, minCz, maxCz, minLx, maxLx, minLz, maxLz, minMx, maxMx, minMz, maxMz, curNx, curNz };

    // Unload out-of-range chunks & refresh parent visibility across all 4 tiers
    for (const [key, rec] of chunks.entries()) {
      if (rec.cx < minCx || rec.cx > maxCx || rec.cz < minCz || rec.cz > maxCz) {
        if (rec.mesh) { scene.remove(rec.mesh); rec.mesh.geometry.dispose(); }
        chunks.delete(key);
      }
    }
    for (const [key, rec] of lod1Chunks.entries()) {
      if (rec.cx < minLx || rec.cx > maxLx || rec.cz < minLz || rec.cz > maxLz) {
        if (rec.mesh) { scene.remove(rec.mesh); rec.mesh.geometry.dispose(); }
        lod1Chunks.delete(key);
      } else if (rec.mesh) {
        rec.mesh.visible = !isLod1CoveredByLod0(rec.cx, rec.cz);
      }
    }
    for (const [key, rec] of lod2Chunks.entries()) {
      if (rec.cx < minMx || rec.cx > maxMx || rec.cz < minMz || rec.cz > maxMz) {
        if (rec.mesh) { scene.remove(rec.mesh); rec.mesh.geometry.dispose(); }
        lod2Chunks.delete(key);
      } else if (rec.mesh) {
        rec.mesh.visible = !isLod2CoveredByLod1(rec.cx, rec.cz);
      }
    }
    for (const [key, rec] of lod3Chunks.entries()) {
      if (Math.abs(rec.cx - curNx) > LOD3_VIEW_RADIUS + 1 || Math.abs(rec.cz - curNz) > LOD3_VIEW_RADIUS + 1) {
        if (rec.mesh) { scene.remove(rec.mesh); rec.mesh.geometry.dispose(); }
        lod3Chunks.delete(key);
      } else if (rec.mesh) {
        rec.mesh.visible = !isLod3CoveredByLod2(rec.cx, rec.cz);
      }
    }

    // Rebuild prioritized pending queue (LOD0 -> LOD1 -> LOD2 -> LOD3, view-direction weighted)
    pendingJobs.length = 0;
    let targetCount = 0;

    const queueJob = (lod, cx, cz, voxelSize, cellsXZ, cellsYBase, prio) => {
      targetCount++;
      const key = `${cx},${cz}`;
      const tag = `${lod}:${key}`;
      if (lodMaps[lod].has(key) || inFlight.has(tag)) return;
      inFlight.add(tag);
      pendingJobs.push({ lod, cx, cz, key, voxelSize, cellsXZ, cellsYBase, prio });
    };

    // LOD0 (priority band 0)
    for (let cz = minCz; cz <= maxCz; cz++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        queueJob(0, cx, cz, VOXEL_SIZE, CELLS_XZ, CELLS_Y, viewPriority(cx - curCx, cz - curCz, lookX, lookZ));
      }
    }
    // LOD1 (priority band 100)
    for (let lz = minLz; lz <= maxLz; lz++) {
      for (let lx = minLx; lx <= maxLx; lx++) {
        if (!isLod1CoveredByLod0(lx, lz)) {
          queueJob(1, lx, lz, LOD1_VOXEL_SIZE, LOD1_CELLS_XZ, LOD1_CELLS_Y, 100 + viewPriority(lx - curLx, lz - curLz, lookX, lookZ));
        }
      }
    }
    // LOD2 (priority band 200)
    for (let mz = minMz; mz <= maxMz; mz++) {
      for (let mx = minMx; mx <= maxMx; mx++) {
        if (!isLod2CoveredByLod1(mx, mz)) {
          queueJob(2, mx, mz, LOD2_VOXEL_SIZE, LOD2_CELLS_XZ, LOD2_CELLS_Y, 200 + viewPriority(mx - curMx, mz - curMz, lookX, lookZ));
        }
      }
    }
    // LOD3 (priority band 300 — circular 8.8 km radius = 17.6 km diameter!)
    for (let dz = -LOD3_VIEW_RADIUS; dz <= LOD3_VIEW_RADIUS; dz++) {
      for (let dx = -LOD3_VIEW_RADIUS; dx <= LOD3_VIEW_RADIUS; dx++) {
        if (dx * dx + dz * dz > LOD3_VIEW_RADIUS * LOD3_VIEW_RADIUS + 4) continue;
        const nx = curNx + dx;
        const nz = curNz + dz;
        if (!isLod3CoveredByLod2(nx, nz)) {
          queueJob(3, nx, nz, LOD3_VOXEL_SIZE, LOD3_CELLS_XZ, LOD3_CELLS_Y, 300 + viewPriority(dx, dz, lookX, lookZ));
        }
      }
    }

    totalTargetChunks = Math.max(1, targetCount);
    pendingJobs.sort((a, b) => a.prio - b.prio);

    while (idleWorkers.length > 0 && pendingJobs.length > 0) {
      dispatchNextJob(idleWorkers.pop());
    }
  }

  // Synchronously ensure immediate 3x3 LOD0 chunks exist for instant collision on spawn/load
  function ensureImmediateCollisionChunks(x, z) {
    const curCx = Math.floor(x / CHUNK_WORLD_SIZE);
    const curCz = Math.floor(z / CHUNK_WORLD_SIZE);
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const cx = curCx + dx;
        const cz = curCz + dz;
        const key = `${cx},${cz}`;
        if (!chunks.has(key)) {
          const data = buildVolumetricChunkData(cx, cz, VOXEL_SIZE, CELLS_XZ, CELLS_Y);
          installChunkMesh(0, cx, cz, key, data);
        }
      }
    }
  }

  // 3. Fluorescent Green Subterranean Crystals + 3 Pooled Green PointLights
  const crystalLightAnchors = [];
  const greenCrystalMat = new THREE.MeshStandardMaterial({
    color: 0x4dff88,
    emissive: 0x1ee85c,
    emissiveIntensity: 2.1,
    roughness: 0.18,
    flatShading: true,
  });
  const sharedCrystalGeo = new THREE.ConeGeometry(0.95, 4.2, 5);
  const crystalMeshes = [];

  for (let i = 0; i < 85; i++) {
    const cx = (rng() - 0.5) * 4600;
    const cz = -8600 + (i / 84) * 18800;
    const col = sampleColumnContext(cx, cz);
    const macroY = col.macroY;
    let cy = macroY + col.karstFloor + 12;
    const lyStart = col.karstFloor + 10;
    const lyEnd = Math.min(col.localCeiling - 12, col.karstFloor + 140);
    for (let ly = lyStart; ly < lyEnd; ly += 8) {
      if (
        sampleWorldDensityWithColumn(cx, macroY + ly, cz, col, false) <= 0 &&
        sampleWorldDensityWithColumn(cx, macroY + ly - 6, cz, col, false) > 0
      ) {
        cy = macroY + ly - 2;
        break;
      }
    }
    const cluster = new THREE.Group();
    cluster.position.set(cx, cy, cz);
    for (let k = 0; k < 3; k++) {
      const shard = new THREE.Mesh(sharedCrystalGeo, greenCrystalMat);
      shard.position.set((k - 1) * 0.9, 1.5, (k === 1 ? 0.5 : -0.3));
      shard.rotation.set((k - 1) * 0.28, k * 1.1, (1 - k) * 0.25);
      cluster.add(shard);
    }
    scene.add(cluster);
    crystalMeshes.push({ obj: cluster, x: cx, z: cz });
    crystalLightAnchors.push({ x: cx, y: cy + 2.5, z: cz });
  }

  const pooledCrystalLights = [];
  for (let i = 0; i < 3; i++) {
    const pl = new THREE.PointLight(0x38ff7a, 130, 85, 1.35);
    pl.visible = false;
    scene.add(pl);
    pooledCrystalLights.push(pl);
  }

  // 4. Speed Surge Buffs (> 10 km from the Arbiter) & High-Jump Launch Pads
  const speedBuffs = [];
  const jumpPads = [];
  const mapFeatures = { buffs: [], jumpPads: [] };

  const speedBuffMat = new THREE.MeshStandardMaterial({
    color: 0xffe46b,
    emissive: 0xffb82e,
    emissiveIntensity: 2.2,
    roughness: 0.15,
    flatShading: true,
  });
  const sharedBuffGeo = new THREE.OctahedronGeometry(1.6, 0);

  for (let i = 0; i < 36; i++) {
    const bz = i === 0 ? 10410 : 650 + (i / 35) * 9600;
    const bx = i === 0 ? 14 : (rng() - 0.5) * 4200;
    const by = findTopSurfaceY(bx, bz);
    const orb = new THREE.Mesh(sharedBuffGeo, speedBuffMat);
    orb.position.set(bx, by + 2.2, bz);
    scene.add(orb);
    speedBuffs.push({ mesh: orb, x: bx, baseY: by + 2.2, z: bz, cooldown: 0, phase: rng() * Math.PI * 2 });
    mapFeatures.buffs.push({ x: bx, z: bz });
  }

  const padBaseMat = new THREE.MeshStandardMaterial({ color: 0x221d30, roughness: 0.65, metalness: 0.45, flatShading: true });
  const padGlowMat = new THREE.MeshStandardMaterial({ color: 0xc27dff, emissive: 0x9b4dff, emissiveIntensity: 2.3, roughness: 0.2, flatShading: true });
  const sharedPadBaseGeo = new THREE.CylinderGeometry(3.4, 4.0, 0.9, 8);
  const sharedPadRingGeo = new THREE.TorusGeometry(2.3, 0.26, 6, 16);
  sharedPadRingGeo.rotateX(Math.PI / 2);

  for (let i = 0; i < 44; i++) {
    const jz = i === 0 ? 10445 : -8400 + (i / 43) * 18600;
    const jx = i === 0 ? -18 : (rng() - 0.5) * 4400;
    const jy = findTopSurfaceY(jx, jz) + 0.3;
    const padGroup = new THREE.Group();
    padGroup.position.set(jx, jy, jz);
    padGroup.add(new THREE.Mesh(sharedPadBaseGeo, padBaseMat));
    const ring = new THREE.Mesh(sharedPadRingGeo, padGlowMat);
    ring.position.y = 0.65;
    padGroup.add(ring);
    scene.add(padGroup);
    jumpPads.push({ group: padGroup, ring, x: jx, y: jy, z: jz, cooldown: 0, phase: rng() * Math.PI * 2 });
    mapFeatures.jumpPads.push({ x: jx, z: jz });
  }

  // 5. THE SANCTUM & INVERTED OBSIDIAN PYLON AT (0, baseY, -9500)
  const sanctumGroup = new THREE.Group();
  const baseGroundY = getMacroElevation(SANCTUM_POS.x, SANCTUM_POS.z) + 10;
  sanctumGroup.position.set(SANCTUM_POS.x, baseGroundY, SANCTUM_POS.z);

  const obsidianMat = new THREE.MeshStandardMaterial({
    color: 0x151722,
    roughness: 0.45,
    metalness: 0.48,
    flatShading: true,
    shadowSide: THREE.DoubleSide,
  });

  const sanctumPylons = [];
  const pylonGeo = new THREE.BoxGeometry(18, 120, 18);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const pMesh = new THREE.Mesh(pylonGeo, obsidianMat);
    pMesh.position.set(Math.cos(a) * 52, 55, Math.sin(a) * 52);
    pMesh.rotation.y = a;
    pMesh.castShadow = true;
    pMesh.receiveShadow = true;
    sanctumGroup.add(pMesh);
    sanctumPylons.push(pMesh);
  }
  extraSolidGroups.push({ meshes: sanctumPylons, x: SANCTUM_POS.x, z: SANCTUM_POS.z, radiusSq: 90 * 90 });

  const invertedPyramid = new THREE.Mesh(new THREE.ConeGeometry(160, 1250, 4), obsidianMat);
  invertedPyramid.rotation.x = Math.PI;
  invertedPyramid.position.y = 920;
  sanctumGroup.add(invertedPyramid);

  const altar = new THREE.Mesh(
    new THREE.OctahedronGeometry(5.0, 0),
    new THREE.MeshStandardMaterial({ color: 0x8ee4ff, emissive: 0x3ec6ff, emissiveIntensity: 2.0, roughness: 0.2, flatShading: true })
  );
  altar.position.y = 6.5;
  sanctumGroup.add(altar);

  const sanctumLight = new THREE.PointLight(0x6ad8ff, 140, 140, 1.4);
  sanctumLight.position.y = 14;
  sanctumGroup.add(sanctumLight);

  const ringGeo = new THREE.RingGeometry(SANCTUM_WIN_RADIUS - 1.2, SANCTUM_WIN_RADIUS, 40);
  ringGeo.rotateX(-Math.PI / 2);
  const sanctumRing = new THREE.Mesh(
    ringGeo,
    new THREE.MeshBasicMaterial({ color: 0x6ad8ff, transparent: true, opacity: 0.45, side: THREE.DoubleSide })
  );
  sanctumRing.position.y = 0.25;
  sanctumGroup.add(sanctumRing);
  scene.add(sanctumGroup);
  sanctumGroup.updateMatrixWorld(true);

  SPAWN_POS.y = findTopSurfaceY(SPAWN_POS.x, SPAWN_POS.z);
  SANCTUM_POS.y = baseGroundY;

  let updateTick = 0;
  const _bestCrystalD = [0, 0, 0];
  const _bestCrystalA = [null, null, null];

  return {
    speedBuffs,
    jumpPads,
    mapFeatures,
    altar,
    sanctumLight,
    registerExtraSolids(meshes, x = 0, z = 0, radius = 65) {
      extraSolidGroups.push({ meshes, x, z, radiusSq: radius * radius });
    },
    getCollisionMeshesNear(x, z) {
      const curCx = Math.floor(x / CHUNK_WORLD_SIZE);
      const curCz = Math.floor(z / CHUNK_WORLD_SIZE);
      const list = [];
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const rec = chunks.get(`${curCx + dx},${curCz + dz}`);
          if (rec?.mesh) list.push(rec.mesh);
        }
      }
      for (let i = 0; i < extraSolidGroups.length; i++) {
        const g = extraSolidGroups[i];
        const dx = x - g.x;
        const dz = z - g.z;
        if (dx * dx + dz * dz <= g.radiusSq) {
          const ms = g.meshes;
          for (let j = 0; j < ms.length; j++) list.push(ms[j]);
        }
      }
      return list;
    },
    isAllChunksReady() {
      return pendingJobs.length === 0 && inFlight.size === 0 && totalTargetChunks > 0;
    },
    getLoadedChunkCount() {
      return chunks.size + lod1Chunks.size + lod2Chunks.size + lod3Chunks.size;
    },
    getLoadFraction() {
      if (totalTargetChunks <= 0) return 0;
      return Math.min(1, this.getLoadedChunkCount() / totalTargetChunks);
    },
    ensureChunksAround(x, z) {
      macroUniforms.uPlayerPos.value.set(x, 0, z);
      streamChunks(x, z, 0, -1, true);
      ensureImmediateCollisionChunks(x, z);
    },
    update(dt, elapsed, playerPos, lookX = 0, lookZ = -1) {
      updateTick++;
      altar.rotation.y = elapsed * 0.7;
      altar.position.y = 6.5 + Math.sin(elapsed * 2.1) * 0.65;
      sanctumLight.intensity = 130 + Math.sin(elapsed * 3.0) * 18;
      invertedPyramid.rotation.y = elapsed * 0.04;

      if (playerPos) {
        const px = playerPos.x;
        const pz = playerPos.z;
        macroUniforms.uPlayerPos.value.copy(playerPos);
        streamChunks(px, pz, lookX, lookZ, false);

        if (updateTick % 5 === 0) {
          const maxD2 = 220 * 220;
          _bestCrystalD[0] = maxD2; _bestCrystalA[0] = null;
          _bestCrystalD[1] = maxD2; _bestCrystalA[1] = null;
          _bestCrystalD[2] = maxD2; _bestCrystalA[2] = null;
          for (let i = 0; i < crystalLightAnchors.length; i++) {
            const a = crystalLightAnchors[i];
            const dx = px - a.x;
            const dz = pz - a.z;
            const d2 = dx * dx + dz * dz;
            if (d2 < _bestCrystalD[2]) {
              if (d2 < _bestCrystalD[0]) {
                _bestCrystalD[2] = _bestCrystalD[1]; _bestCrystalA[2] = _bestCrystalA[1];
                _bestCrystalD[1] = _bestCrystalD[0]; _bestCrystalA[1] = _bestCrystalA[0];
                _bestCrystalD[0] = d2; _bestCrystalA[0] = a;
              } else if (d2 < _bestCrystalD[1]) {
                _bestCrystalD[2] = _bestCrystalD[1]; _bestCrystalA[2] = _bestCrystalA[1];
                _bestCrystalD[1] = d2; _bestCrystalA[1] = a;
              } else {
                _bestCrystalD[2] = d2; _bestCrystalA[2] = a;
              }
            }
          }
          for (let i = 0; i < pooledCrystalLights.length; i++) {
            const pl = pooledCrystalLights[i];
            const a = _bestCrystalA[i];
            if (a) {
              pl.visible = true;
              pl.position.set(a.x, a.y, a.z);
            } else {
              pl.visible = false;
            }
          }
          const cMaxD2 = 900 * 900;
          for (let i = 0; i < crystalMeshes.length; i++) {
            const cm = crystalMeshes[i];
            const dx = px - cm.x;
            const dz = pz - cm.z;
            cm.obj.visible = dx * dx + dz * dz < cMaxD2;
          }
        }
        for (let i = 0; i < pooledCrystalLights.length; i++) {
          const pl = pooledCrystalLights[i];
          if (pl.visible) pl.intensity = 135 + Math.sin(elapsed * 2.8 + i * 2.1) * 18;
        }

        const buffMaxD2 = 1400 * 1400;
        for (let i = 0; i < speedBuffs.length; i++) {
          const b = speedBuffs[i];
          if (b.cooldown > 0) {
            b.cooldown = Math.max(0, b.cooldown - dt);
            b.mesh.visible = false;
            continue;
          }
          const dx = px - b.x;
          const dz = pz - b.z;
          const vis = dx * dx + dz * dz < buffMaxD2;
          b.mesh.visible = vis;
          if (vis) {
            b.mesh.rotation.y = elapsed * 2.2 + b.phase;
            b.mesh.position.y = b.baseY + Math.sin(elapsed * 3.1 + b.phase) * 0.45;
          }
        }

        const padMaxD2 = 1500 * 1500;
        for (let i = 0; i < jumpPads.length; i++) {
          const jp = jumpPads[i];
          if (jp.cooldown > 0) jp.cooldown = Math.max(0, jp.cooldown - dt);
          const dx = px - jp.x;
          const dz = pz - jp.z;
          const vis = dx * dx + dz * dz < padMaxD2;
          jp.group.visible = vis;
          if (vis) {
            jp.ring.position.y = 0.65 + Math.sin(elapsed * 4.2 + jp.phase) * 0.35;
            jp.ring.rotation.y = elapsed * 1.4;
          }
        }
      }
    },
  };
}
