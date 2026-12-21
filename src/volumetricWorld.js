import * as THREE from 'three/webgpu';
import { uniform, attribute, positionLocal, vec3, length, smoothstep, mix } from 'three/tsl';
import { GPUClipmapTerrain } from './gpuTerrain.js';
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
  sampleWorldDensity,
  findTopSurfaceY,
  raymarchWorldDensity,
};

export const SPAWN_POS = new THREE.Vector3(SPAWN_X, 0, SPAWN_Z);
export const SANCTUM_POS = new THREE.Vector3(SANCTUM_X, 0, SANCTUM_Z);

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

function createCollisionMeshFromData(data, mat) {
  if (!data || !data.positions || data.positions.length === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
  geo.computeBoundingSphere();
  const mesh = new THREE.Mesh(geo, mat);
  mesh.visible = false; // Invisible CPU collision proxy — visual terrain is 100% GPU-resident!
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  mesh.updateMatrixWorld(true);
  return mesh;
}

// =========================================================
// BUILD THE UNIFIED 20 KM WEBGPU VOLUMETRIC WORLD
// =========================================================
export function buildVolumetricWorld(scene, renderer) {
  const rng = createRng(99103);

  // 1. 4-Ring GPU-Resident Clipmap 3D Terrain (0m -> 17.6 km diameter in 4 drawIndirect calls!)
  const terrainMat = new THREE.MeshStandardNodeMaterial({
    vertexColors: true,
    roughness: 0.92,
    metalness: 0.05,
    flatShading: true,
    side: THREE.FrontSide,
  });

  const gpuTerrain = new GPUClipmapTerrain(renderer, scene, terrainMat);

  // 2. Far-Range Continental Horizon Mesh (~8.8km -> 20km) using pure TSL NodeMaterial
  const uPlayerPos = uniform(new THREE.Vector3(SPAWN_POS.x, 0, SPAWN_POS.z));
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

    const dCamMacro = length(positionLocal.xz.sub(uPlayerPos.xz));
    const lodMacroFade = smoothstep(7800.0, 9200.0, dCamMacro);
    const morphedY = mix(attribute('aBaseY', 'float'), positionLocal.y, lodMacroFade);

    const macroMat = new THREE.MeshStandardNodeMaterial({
      vertexColors: true,
      roughness: 0.95,
      metalness: 0.04,
      flatShading: true,
      side: THREE.FrontSide,
    });
    macroMat.positionNode = vec3(positionLocal.x, morphedY, positionLocal.z);

    const macroMesh = new THREE.Mesh(macroGeo, macroMat);
    macroMesh.receiveShadow = false;
    macroMesh.matrixAutoUpdate = false;
    macroMesh.updateMatrix();
    scene.add(macroMesh);
  }

  // 3. Lightweight Invisible 3x3 CPU Collision Proxy Cache (exact mesh collision around player only!)
  const collisionMat = new THREE.MeshBasicMaterial({ visible: false });
  const collisionChunks = new Map(); // "cx,cz" -> { cx, cz, mesh }
  const inFlightCol = new Set();
  const pendingColJobs = [];
  const extraSolidGroups = [];
  let lastColCx = NaN;
  let lastColCz = NaN;

  const colWorkers = [];
  const idleColWorkers = [];
  for (let i = 0; i < 2; i++) {
    const w = new Worker(new URL('./chunkWorker.js', import.meta.url), { type: 'module' });
    w.onmessage = (e) => {
      const { cx, cz, key, positions } = e.data;
      inFlightCol.delete(key);
      if (Math.abs(cx - lastColCx) <= 2 && Math.abs(cz - lastColCz) <= 2 && !collisionChunks.has(key)) {
        const mesh = createCollisionMeshFromData(positions ? { positions } : null, collisionMat);
        collisionChunks.set(key, { cx, cz, mesh });
      }
      if (pendingColJobs.length > 0) {
        const next = pendingColJobs.shift();
        w.postMessage(next);
      } else {
        idleColWorkers.push(w);
      }
    };
    colWorkers.push(w);
    idleColWorkers.push(w);
  }

  function updateCollisionCache(x, z, syncImmediate = false) {
    const curCx = Math.floor(x / CHUNK_WORLD_SIZE);
    const curCz = Math.floor(z / CHUNK_WORLD_SIZE);
    if (!syncImmediate && curCx === lastColCx && curCz === lastColCz) return;
    lastColCx = curCx;
    lastColCz = curCz;

    // Unload far collision chunks (> 2 chunks away)
    for (const [key, rec] of collisionChunks.entries()) {
      if (Math.abs(rec.cx - curCx) > 2 || Math.abs(rec.cz - curCz) > 2) {
        if (rec.mesh) rec.mesh.geometry.dispose();
        collisionChunks.delete(key);
      }
    }

    pendingColJobs.length = 0;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const cx = curCx + dx;
        const cz = curCz + dz;
        const key = `${cx},${cz}`;
        if (collisionChunks.has(key)) continue;

        if (syncImmediate) {
          const data = buildVolumetricChunkData(cx, cz, VOXEL_SIZE, CELLS_XZ, CELLS_Y);
          const mesh = createCollisionMeshFromData(data, collisionMat);
          collisionChunks.set(key, { cx, cz, mesh });
        } else if (!inFlightCol.has(key)) {
          inFlightCol.add(key);
          const job = { lod: 0, cx, cz, key, voxelSize: VOXEL_SIZE, cellsXZ: CELLS_XZ, cellsYBase: CELLS_Y };
          if (idleColWorkers.length > 0) {
            idleColWorkers.pop().postMessage(job);
          } else {
            pendingColJobs.push(job);
          }
        }
      }
    }
  }

  // 4. Fluorescent Green Subterranean Crystals + 3 Pooled Green PointLights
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

  // 5. Speed Surge Buffs (> 10 km from the Arbiter) & High-Jump Launch Pads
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

  // 6. THE SANCTUM & INVERTED OBSIDIAN PYLON AT (0, baseY, -9500)
  const sanctumGroup = new THREE.Group();
  const baseGroundY = getMacroElevation(SANCTUM_POS.x, SANCTUM_POS.z) + 10;
  sanctumGroup.position.set(SANCTUM_POS.x, baseGroundY, SANCTUM_POS.z);

  const obsidianMat = new THREE.MeshStandardMaterial({
    color: 0x151722,
    roughness: 0.45,
    metalness: 0.48,
    flatShading: true,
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
          const rec = collisionChunks.get(`${curCx + dx},${curCz + dz}`);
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
      return true;
    },
    getLoadedChunkCount() {
      return 4;
    },
    getLoadFraction() {
      return 1;
    },
    ensureChunksAround(x, z) {
      uPlayerPos.value.set(x, 0, z);
      gpuTerrain.update(x, z, true);
      updateCollisionCache(x, z, true);
    },
    update(dt, elapsed, playerPos) {
      updateTick++;
      altar.rotation.y = elapsed * 0.7;
      altar.position.y = 6.5 + Math.sin(elapsed * 2.1) * 0.65;
      sanctumLight.intensity = 130 + Math.sin(elapsed * 3.0) * 18;
      invertedPyramid.rotation.y = elapsed * 0.04;

      if (playerPos) {
        const px = playerPos.x;
        const pz = playerPos.z;
        uPlayerPos.value.copy(playerPos);
        gpuTerrain.update(px, pz, false);
        updateCollisionCache(px, pz, false);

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
