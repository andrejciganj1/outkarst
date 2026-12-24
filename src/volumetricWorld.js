import * as THREE from 'three/webgpu';
import {
  uniform,
  attribute,
  positionLocal,
  vec3,
  length,
  smoothstep,
  mix,
  normalFlat,
} from 'three/tsl';
import { GPUClipmapTerrain } from './gpuTerrain.js';
import { createTerrainMaterial, layeredHorizon } from './terrainMaterial.js';
import { addHaze } from './haze.js';
import { caveCrystals, crystalColor, setCrystalLight } from './crystals.js';
import { CollisionCache } from './collision.js';
import { SpeedSurges } from './surge.js';
import {
  WORLD_HALF_X,
  SPAWN_X,
  SPAWN_Z,
  SANCTUM_X,
  SANCTUM_Z,
  SANCTUM_WIN_RADIUS,
  bowlRise,
  getMacroElevation,
  sampleColumnContext,
  sampleWorldDensityWithColumn,
  findTopSurfaceY,
  raymarchWorldDensity,
  estimateApproxSurfaceY,
  regionTint,
} from './terrainMath.js';

export {
  WORLD_HALF_X,
  SANCTUM_WIN_RADIUS,
  getMacroElevation,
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
const _cSand = new THREE.Color(0xa39a8c);
const _cAsh = new THREE.Color(0x262832);
// Like bone and gold in shadeColor (gpuTerrain.js)
const _cBone = new THREE.Color().setRGB(0.32, 0.25, 0.16);
const _cLime = new THREE.Color().setRGB(0.15, 0.19, 0.17);
const _cGold = new THREE.Color().setRGB(0.29, 0.14, 0.07);

// =========================================================
// BUILD THE UNIFIED 15 KM WEBGPU VOLUMETRIC WORLD
// =========================================================
export function buildVolumetricWorld(scene, renderer) {
  const rng = createRng(99103);

  // 1. 5-Ring GPU-Resident Clipmap 3D Terrain (0m -> 17.8 km diameter in 5 drawIndirect calls!)
  const uPlayerPos = uniform(new THREE.Vector3(SPAWN_POS.x, 0, SPAWN_POS.z));

  const terrainMat = createTerrainMaterial();
  const inCaves = caveCrystals();
  const gpuTerrain = new GPUClipmapTerrain(renderer, scene, terrainMat, inCaves);

  // 2. Far-Range Continental Horizon Mesh (beyond ~7.8 km) using pure TSL NodeMaterial
  {
    const macroGeo = new THREE.PlaneGeometry(14800, 19200, 180, 228);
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

      const yNorm = Math.max(0, Math.min(1, (approxY - bowlRise(x, z)) / 1020));
      const relief = Math.max(0, Math.min(1, (approxY - macroY) / 160));
      cTmp.lerpColors(_cDeep, _cFloor, Math.min(1, yNorm * 0.72 + relief * 0.35));
      const { warm, caves, spires, arches, crater, dunes } = regionTint(x, z);
      cTmp.lerp(_cWarm, 0.45 * warm).lerp(_cLime, 0.8 * caves).lerp(_cAsh, 0.50 * crater).lerp(_cSand, 0.7 * dunes)
        .lerp(_cBone, 0.8 * spires).lerp(_cGold, 0.8 * arches);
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
      roughness: 0.95,
      metalness: 0.04,
      flatShading: true,
      side: THREE.FrontSide,
    });
    macroMat.colorNode = layeredHorizon(attribute('color', 'vec3'), attribute('normal', 'vec3').y);
    addHaze(macroMat);
    macroMat.positionNode = vec3(positionLocal.x, morphedY, positionLocal.z);

    const macroMesh = new THREE.Mesh(macroGeo, macroMat);
    macroMesh.receiveShadow = false;
    macroMesh.matrixAutoUpdate = false;
    macroMesh.updateMatrix();
    scene.add(macroMesh);
  }

  // 3. Invisible CPU collision proxy (exact mesh collision around the player only)
  const collision = new CollisionCache();
  const extraSolidGroups = [];

  // 4. Glowing crystals (1 InstancedMesh). Those in the caves light the terrain by themselves (crystals.js), the
  // others with 3 pooled PointLights.
  const crystalLightAnchors = [];
  const greenCrystalMat = new THREE.MeshStandardNodeMaterial({
    color: 0x06180c, // Dark: its own light stands right next to it and would bleach it
    roughness: 0.18,
    flatShading: true,
  });
  greenCrystalMat.emissiveNode = crystalColor().mul(normalFlat.dot(vec3(0.5, 0.35, 0.75)).mul(0.5).add(0.5).pow(2).mul(0.5).add(0.06)); // Facets differ
  const sharedCrystalGeo = new THREE.ConeGeometry(0.95, 4.2, 5);
  const OUTSIDE = 85;
  const CRYSTAL_CLUSTERS = OUTSIDE + inCaves.length;
  const crystalInstMesh = new THREE.InstancedMesh(sharedCrystalGeo, greenCrystalMat, CRYSTAL_CLUSTERS * 3);
  crystalInstMesh.frustumCulled = false;
  const _instDummy = new THREE.Object3D();

  const plantCrystal = (i, x, y, z, size = 1) => {
    for (let k = 0; k < 3; k++) {
      // ConeGeometry height=4.2 (half=2.1) -> center at y + 0.6 embeds base ~1.5m cleanly into rock!
      _instDummy.position.set(x + (k - 1) * 0.85 * size, y + 0.6 * size, z + (k === 1 ? 0.45 : -0.25) * size);
      _instDummy.rotation.set((k - 1) * 0.26, k * 1.1, (1 - k) * 0.22);
      _instDummy.scale.setScalar(size);
      _instDummy.updateMatrix();
      crystalInstMesh.setMatrixAt(i * 3 + k, _instDummy.matrix);
    }
  };
  inCaves.forEach((c, i) => plantCrystal(OUTSIDE + i, c.x, c.y, c.z, c.size));
  for (let i = 0; i < OUTSIDE; i++) {
    const cx = (rng() - 0.5) * 4600;
    const cz = -6800 + (i / (OUTSIDE - 1)) * 14100;
    const col = sampleColumnContext(cx, cz);
    if (col.weights.caves > 0.4) { // Has its own; the light of these would shine through the roof
      plantCrystal(i, cx, -1e4, cz);
      continue;
    }
    const macroY = col.macroY;
    let floorY = null;
    const lyStart = col.karstFloor + 2;
    const lyEnd = Math.min(col.top - 8, col.karstFloor + 140);
    for (let ly = lyStart; ly < lyEnd; ly += 2.5) {
      if (
        sampleWorldDensityWithColumn(cx, macroY + ly, cz, col) <= 0 &&
        sampleWorldDensityWithColumn(cx, macroY + ly - 2.5, cz, col) > 0 &&
        sampleWorldDensityWithColumn(cx, macroY + ly - 6.0, cz, col) > 0
      ) {
        // Refine exact floor height via 4-step bisection so crystals never float!
        let lo = ly - 2.5;
        let hi = ly;
        for (let b = 0; b < 4; b++) {
          const mid = (lo + hi) * 0.5;
          if (sampleWorldDensityWithColumn(cx, macroY + mid, cz, col) > 0) lo = mid;
          else hi = mid;
        }
        floorY = macroY + lo;
        break;
      }
    }
    if (floorY === null) {
      floorY = findTopSurfaceY(cx, cz);
    }
    plantCrystal(i, cx, floorY, cz);
    crystalLightAnchors.push({ x: cx, y: floorY + 2.6, z: cz });
  }
  crystalInstMesh.instanceMatrix.needsUpdate = true;
  scene.add(crystalInstMesh);

  const pooledCrystalLights = [];
  for (let i = 0; i < 3; i++) {
    const pl = new THREE.PointLight(0x38ff7a, 130, 85, 1.35);
    pl.visible = false;
    scene.add(pl);
    pooledCrystalLights.push(pl);
  }

  // 5. Instanced Speed Surge Buffs (out of the Arbiter's reach, except on some high ground)
  const speedBuffs = [];

  const BUFF_COUNT = 90;
  for (let i = 0; i < BUFF_COUNT; i++) {
    const bz = i === 0 ? SPAWN_Z - 50 : 200 + (i / (BUFF_COUNT - 1)) * 7100;
    const bx = i === 0 ? 14 : (rng() - 0.5) * 4200;
    const by = findTopSurfaceY(bx, bz);
    speedBuffs.push({ index: i, x: bx, baseY: by + 2.2, z: bz, cooldown: 0 });
  }
  const surges = new SpeedSurges(scene, speedBuffs);

  // 6. THE SANCTUM: six pylons and an altar, right beneath the Arbiter
  const sanctumGroup = new THREE.Group();
  const baseGroundY = getMacroElevation(SANCTUM_POS.x, SANCTUM_POS.z) + 10;
  sanctumGroup.position.set(SANCTUM_POS.x, baseGroundY, SANCTUM_POS.z);

  const obsidianMat = addHaze(new THREE.MeshStandardNodeMaterial({
    color: 0x151722,
    roughness: 0.45,
    metalness: 0.48,
    flatShading: true,
  }));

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
  extraSolidGroups.push({ meshes: sanctumPylons, x: SANCTUM_POS.x, z: SANCTUM_POS.z, radius: 90, radiusSq: 90 * 90 });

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
    terrainMat,
    gpuTerrain,
    collision,
    speedBuffs,
    altar,
    sanctumLight,
    registerExtraSolids(meshes, x = 0, z = 0, radius = 65) {
      extraSolidGroups.push({ meshes, x, z, radius, radiusSq: radius * radius });
    },
    getExtraSolidsNear(x, z, padRadius = 0) {
      const list = [];
      for (let i = 0; i < extraSolidGroups.length; i++) {
        const g = extraSolidGroups[i];
        const dx = x - g.x;
        const dz = z - g.z;
        const r = g.radius + padRadius;
        if (dx * dx + dz * dz <= r * r) {
          const ms = g.meshes;
          for (let j = 0; j < ms.length; j++) list.push(ms[j]);
        }
      }
      return list;
    },
    getCollisionMeshesNear(x, z) {
      const list = collision.meshesNear(x, z);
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
    ensureChunksAround(x, z) {
      uPlayerPos.value.set(x, 0, z);
      gpuTerrain.update(x, z);
      collision.loadNow(x, z);
    },
    update(dt, elapsed, playerPos) {
      updateTick++;
      altar.rotation.y = elapsed * 0.7;
      altar.position.y = 6.5 + Math.sin(elapsed * 2.1) * 0.65;
      sanctumLight.intensity = 130 + Math.sin(elapsed * 3.0) * 18;

      if (playerPos) {
        const px = playerPos.x;
        const pz = playerPos.z;
        uPlayerPos.value.copy(playerPos);
        gpuTerrain.update(px, pz);
        collision.update(px, pz);

        if (updateTick % 5 === 1) {
          const near = (c) => Math.hypot(c.x - px, c.y - playerPos.y, c.z - pz);
          const { nearestCrystals } = terrainMat.userData;
          const closest = inCaves.filter((c) => Math.abs(c.x - px) < 200 && Math.abs(c.z - pz) < 200).sort((a, b) => near(a) - near(b));
          nearestCrystals.forEach((v, i) => { if (closest[i]) v.set(closest[i].x, closest[i].y + 6, closest[i].z); else v.set(0, -1e4, 0); });
        }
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
              setCrystalLight(pl.color, a.z);
            } else {
              pl.visible = false;
            }
          }
        }
        for (let i = 0; i < pooledCrystalLights.length; i++) {
          const pl = pooledCrystalLights[i];
          if (pl.visible) pl.intensity = 135 + Math.sin(elapsed * 2.8 + i * 2.1) * 18;
        }

        surges.update(dt, elapsed);
      }
    },
  };
}
