import * as THREE from 'three';

export const WORLD_HALF_X = 6800;
export const WORLD_HALF_Z = 11200;
export const SPAWN_POS = new THREE.Vector3(0, 0, 10500);
export const SANCTUM_POS = new THREE.Vector3(0, 0, -9500); // 20.0 km expedition!
export const SANCTUM_WIN_RADIUS = 34;

// Chunk parameters for 3-tier streaming 3D volumetric terrain (exact 2x2 power-of-two hierarchy -> ZERO overlap!)
export const CELLS_XZ = 22;
export const CELLS_Y = 44;
export const VOXEL_SIZE = 5.0; // LOD0: 110m x 220m+ x 110m (5m voxels, full detail + collision)
export const CHUNK_WORLD_SIZE = CELLS_XZ * VOXEL_SIZE; // 110m
const VIEW_RADIUS_LOD1_FOR_LOD0 = 1; // 3x3 LOD1 cells = 6x6 LOD0 chunks (~330m radius)

// LOD1: Mid-range coarse 3D volumetric chunks (2x2 LOD0 footprint -> ~1.1 km radius)
const LOD1_CELLS_XZ = 11;
const LOD1_CELLS_Y = 12;
const LOD1_VOXEL_SIZE = 20.0; // 11 * 20 = 220m (exact 2x CHUNK_WORLD_SIZE)
const LOD1_CHUNK_SIZE = LOD1_CELLS_XZ * LOD1_VOXEL_SIZE; // 220m
const VIEW_RADIUS_LOD2_FOR_LOD1 = 2; // 5x5 LOD2 cells = 10x10 LOD1 chunks (~1.1 km radius)

// LOD2: Far-range mega-cavern & cliff 3D volumetric chunks (2x2 LOD1 footprint -> ~3.5 km radius = 7 km diameter!)
const LOD2_CELLS_XZ = 11;
const LOD2_CELLS_Y = 6;
const LOD2_VOXEL_SIZE = 40.0; // 11 * 40 = 440m (exact 2x LOD1_CHUNK_SIZE)
const LOD2_CHUNK_SIZE = LOD2_CELLS_XZ * LOD2_VOXEL_SIZE; // 440m
const LOD2_VIEW_RADIUS = 8; // Circular ~3.5 km radius so you see the far end of huge half-caverns & canyons!

// Tuned 3D volumetric parameters (from Terrain Lab "HUNTED WORLD" preset)
const SEED = 42;
const CFG_WORMHOLES = 0.36;
const CFG_STRATA = 0.16;
const CFG_GYROID = 0.92;
const CFG_CAVE_SCALE = 1.60;
const CFG_TERRACE = 0.45;
const CFG_OPEN_BASINS = 0.65;
const CFG_HIGH_BRIDGES = 0.80;

// =========================================================
// FAST DETERMINISTIC 2D & 3D NOISE PRIMITIVES
// =========================================================
function createRng(seed) {
  let s = seed >>> 0;
  return () => {
    s += 0x6d2b79f5;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(ix, iz) {
  const n = Math.sin(ix * 127.1 + iz * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

function noise2D(x, z) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

function fbm2(x, z, octaves = 3) {
  let v = 0, amp = 0.5, freq = 1;
  for (let i = 0; i < octaves; i++) {
    v += amp * (noise2D(x * freq, z * freq) * 2 - 1);
    freq *= 2.04;
    amp *= 0.48;
  }
  return v;
}

function hash3(ix, iy, iz, seed) {
  const n = Math.sin(ix * 127.1 + iy * 311.7 + iz * 74.7 + seed * 19.19) * 43758.5453123;
  return n - Math.floor(n);
}

function noise3D(x, y, z, seed) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const uz = fz * fz * (3 - 2 * fz);

  const n000 = hash3(ix, iy, iz, seed);
  const n100 = hash3(ix + 1, iy, iz, seed);
  const n010 = hash3(ix, iy + 1, iz, seed);
  const n110 = hash3(ix + 1, iy + 1, iz, seed);
  const n001 = hash3(ix, iy, iz + 1, seed);
  const n101 = hash3(ix + 1, iy, iz + 1, seed);
  const n011 = hash3(ix, iy + 1, iz + 1, seed);
  const n111 = hash3(ix + 1, iy + 1, iz + 1, seed);

  const nx00 = n000 + (n100 - n000) * ux;
  const nx10 = n010 + (n110 - n010) * ux;
  const nx01 = n001 + (n101 - n001) * ux;
  const nx11 = n011 + (n111 - n011) * ux;

  const nxy0 = nx00 + (nx10 - nx00) * uy;
  const nxy1 = nx01 + (nx11 - nx01) * uy;
  return (nxy0 + (nxy1 - nxy0) * uz) * 2 - 1;
}

function fbm3(x, y, z, seed, octaves = 2) {
  let val = 0, amp = 0.55, freq = 1.0;
  for (let i = 0; i < octaves; i++) {
    val += amp * noise3D(x * freq, y * freq, z * freq, seed + i * 7.3);
    freq *= 2.03;
    amp *= 0.48;
  }
  return val;
}

function gyroid(x, y, z) {
  return (
    Math.sin(x) * Math.cos(y) +
    Math.sin(y) * Math.cos(z) +
    Math.sin(z) * Math.cos(x)
  );
}

function smoothstep(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

// =========================================================
// 1. CONTINENTAL MACRO ELEVATION FIELD (UP TO ~1 KM VERTICAL RELIEF!)
//    Applies our 3D volumetric generator over a wildly non-flat continent!
// =========================================================
export function getMacroElevation(x, z) {
  const rSanctum = Math.hypot(x - SANCTUM_POS.x, z - SANCTUM_POS.z);

  // Kilometer-scale continental plates, deep abyssal basins & soaring mountain highlands (0m .. ~950m!)
  const continent = fbm2(x * 0.00014 + 3.1, z * 0.00014 - 1.7, 3); // [-1, 1]
  const ridges = Math.abs(fbm2(x * 0.00024 - 5.2, z * 0.00024 + 4.4, 2));
  const plates = fbm2(x * 0.00038 + 9.8, z * 0.00038 + 2.1, 2);

  // Ranges roughly from ~60m in deep continental basins up to ~920m on massive highland plateaus!
  let macro = 380 + continent * 340 + ridges * 240 + plates * 130;

  // Dramatic Southern Highland Overlook around Spawn (0, 10500) -> soaring ~780m plateau overlooking the continent!
  const dSpawn = Math.hypot(x - SPAWN_POS.x, z - SPAWN_POS.z);
  const spawnBlend = 1 - smoothstep(260, 1350, dSpawn);
  macro = macro * (1 - spawnBlend) + 780 * spawnBlend;

  // Smoothly descend toward the sunken Obsidian Sanctum floor (y = 20m) at (0, -9500)
  const sanctumBlend = smoothstep(420, 2600, rSanctum);
  macro = 20 * (1 - sanctumBlend) + macro * sanctumBlend;

  return Math.max(10, macro);
}

/**
 * Verticality factor (0.28 near the Arbiter -> 1.35 in the outer 20km frontier):
 * Less verticality as the player gets closer to the Arbiter so the final approach
 * becomes stark, exposed, and tense!
 */
export function getVerticalityFactor(x, z) {
  const rSanctum = Math.hypot(x - SANCTUM_POS.x, z - SANCTUM_POS.z);
  // 0..1.5km: very flat/exposed (0.25..0.45), 1.5..8.5km: ramps up to full 1.32 wild verticality!
  const t = smoothstep(550, 8800, rSanctum);
  return 0.24 + t * 1.08;
}

// =========================================================
// 2. UNIFIED 3D VOLUMETRIC DENSITY FIELD (density > 0 = SOLID)
//    Evaluated in localY = (y - macroElev) so the entire 3D Swiss-cheese /
//    Gyroid / Bridge / Open-Basin generator drapes seamlessly over the 1km-relief continent!
// =========================================================
// Precomputes all Y-independent fields once per (x, z) column (~3x faster chunk meshing!)
function sampleColumnContext(x, z) {
  const macroY = getMacroElevation(x, z);
  const rSanctum = Math.hypot(x - SANCTUM_POS.x, z - SANCTUM_POS.z);
  if (rSanctum < 190) {
    return { macroY, inSanctum: true };
  }

  const vert = getVerticalityFactor(x, z);
  const proximityCalm = smoothstep(220, 6200, rSanctum);
  const strataPhase = fbm3(x * 0.005, 0, z * 0.005, SEED + 51, 2) * 1.2;

  // Vertical skylight shafts
  const shaftN1 = noise3D(x * 0.009, 0.5, z * 0.009, SEED + 307);
  const shaftN2 = noise3D(x * 0.009 + 14.2, 0.5, z * 0.009 - 9.8, SEED + 409);
  const shaftDist = Math.hypot(shaftN1, shaftN2);
  const shaftCarve = shaftDist < 0.22 ? (1 - shaftDist / 0.22) * 2.1 : 0;

  // Macro Open Basins
  const basinNoise = fbm3(x * 0.0017, 0.25, z * 0.0017, SEED + 613, 2);
  const threshold = 0.55 - CFG_OPEN_BASINS * 0.72;
  const rawOpen = Math.max(0, Math.min(1, (basinNoise - threshold) / 0.42));
  const openMask = rawOpen * rawOpen * (3 - 2 * rawOpen);
  const valleyFloor = openMask > 0.001 ? 22 + fbm3(x * 0.006, 0.0, z * 0.006, SEED + 701, 2) * 14 : 22;

  // High-Altitude Sky-Bridge webs (only evaluated if bridges can exist in this column)
  let hasBridge = false;
  let bWeb1 = 0, bWeb2 = 0, deckY1 = 112, deckY2 = 158, basinSuppress = 0;
  if (proximityCalm > 0.25 && openMask < 0.55) {
    bWeb1 = 1.0 - Math.abs(fbm3(x * 0.0052, 0.1, z * 0.0052, SEED + 809, 2));
    bWeb2 = 1.0 - Math.abs(fbm3(x * 0.0046 + 19.3, 0.4, z * 0.0046 - 11.7, SEED + 919, 2));
    if (bWeb1 > 0.82 || bWeb2 > 0.84) {
      hasBridge = true;
      deckY1 = 112 + noise3D(x * 0.004, 0, z * 0.004, SEED + 823) * 16;
      deckY2 = 158 + noise3D(x * 0.004, 1, z * 0.004, SEED + 941) * 16;
      basinSuppress = 1.0 - smoothstep(0.15, 0.55, openMask);
    }
  }

  return {
    macroY,
    inSanctum: false,
    vert,
    proximityCalm,
    strataPhase,
    shaftCarve,
    openMask,
    valleyFloor,
    hasBridge,
    bWeb1,
    bWeb2,
    deckY1,
    deckY2,
    basinSuppress,
  };
}

function sampleWorldDensityWithColumn(x, y, z, col, includeFineDetails = true) {
  const localY = y - col.macroY; // 0 = continental bedrock floor, 0..210 = 3D vertical complex!
  if (localY <= -2) return 2.5;
  if (localY >= 210) return -1.8;
  if (col.inSanctum) return (10 - localY) * 0.15;

  const { vert, proximityCalm, strataPhase, shaftCarve, openMask, valleyFloor } = col;
  const yNorm = localY / 210;
  const baseSlope = (0.62 - yNorm * (1.02 / Math.max(0.24, vert))) * 1.48;

  const scale = 0.011 / CFG_CAVE_SCALE;

  // 3D warped rock mass
  const warpX = fbm3(x * 0.0055, localY * 0.0055, z * 0.0055, SEED + 3.1, 2) * 32 * proximityCalm;
  const warpZ = fbm3(x * 0.0055 + 17, localY * 0.0055, z * 0.0055 - 11, SEED + 9.4, 2) * 32 * proximityCalm;
  const wx = x + warpX;
  const wz = z + warpZ;

  const macroRock = fbm3(wx * 0.0065, localY * 0.0022, wz * 0.0065, SEED, 2) * (0.45 + 0.72 * proximityCalm);

  // Subtle BLAME! horizontal strata
  const levelFreq = (Math.PI * 2) / 36;
  const rawStrata = Math.cos(localY * levelFreq + strataPhase);
  const sharpStrata = Math.sign(rawStrata) * Math.pow(Math.abs(rawStrata), 1.0 - CFG_TERRACE * 0.55);
  const strataTerm = sharpStrata * 0.52 * CFG_STRATA * proximityCalm;

  let d = baseSlope + macroRock + strataTerm;

  // Interconnected 3D Gyroid Labyrinth (tapers at upper peaks so cliffs stay grounded)
  const upperCaveTaper = 1.0 - smoothstep(85, 145, localY) * 0.70;
  const gScale = 0.028 / CFG_CAVE_SCALE;
  const g1 = gyroid(wx * gScale, localY * gScale * 1.15, wz * gScale);
  const lowTunnelBoost = 1.0 + Math.max(0, 1.0 - localY / 95) * 0.45;
  const gyroidCarve = (0.58 - Math.abs(g1)) * 1.15 * CFG_GYROID * lowTunnelBoost * upperCaveTaper * (0.35 + 0.65 * proximityCalm);
  d -= Math.max(0, gyroidCarve);

  // Natural sloping cliff ramps connecting levels organically (LOD0 only — sub-voxel on coarse LOD1/LOD2)
  if (includeFineDetails && localY > 18 && localY < 175 && proximityCalm > 0.2) {
    const rampWave = Math.sin(localY * 0.075 + x * 0.022 + z * 0.018 + SEED * 0.5);
    if (rampWave > 0.72) {
      const rampBoost = (rampWave - 0.72) / 0.28;
      const nearSurface = Math.exp(-d * d * 1.8);
      d += rampBoost * nearSurface * 0.75 * proximityCalm;
    }
  }

  // Swiss-Cheese 3D Wormholes (extra-connected in lower levels, tapered at upper peaks)
  const wA = fbm3(x * scale, localY * scale * 0.9, z * scale, SEED + 101, 2);
  const wB = fbm3(x * scale + 31.4, localY * scale * 0.9 - 12.7, z * scale + 19.2, SEED + 211, 2);
  const wormDist = Math.hypot(wA, wB);
  const lowBoost = localY < 80 ? 1.25 : 1.0;
  const tunnelRadius = (0.24 + CFG_WORMHOLES * 0.26) * lowBoost * (0.45 + 0.55 * upperCaveTaper);
  if (wormDist < tunnelRadius) {
    d -= (1 - wormDist / tunnelRadius) * 2.3 * (0.35 + 0.65 * upperCaveTaper);
  }

  if (shaftCarve > 0) d -= shaftCarve;

  if (openMask > 0.001) {
    const openAirTarget = (valleyFloor - localY) * 0.068;
    d = d * (1 - openMask * 0.88) + openAirTarget * (openMask * 0.88);
  }

  // High-altitude sky-bridges (LOD0 only — prevents 20m/40m coarse LODs from aliasing thin bridges into floating shards!)
  if (includeFineDetails && col.hasBridge && localY > 80 && localY < 190) {
    const band1 = Math.exp(-Math.pow((localY - col.deckY1) / 11.5, 2));
    const band2 = Math.exp(-Math.pow((localY - col.deckY2) / 10.5, 2));
    const ribbon1 = Math.max(0, (col.bWeb1 - 0.82) / 0.18) * band1;
    const ribbon2 = Math.max(0, (col.bWeb2 - 0.84) / 0.16) * band2;
    const bridgeSolid = Math.max(ribbon1, ribbon2) * 2.1 * CFG_HIGH_BRIDGES * proximityCalm * col.basinSuppress;
    if (bridgeSolid > 0.01) {
      d = Math.max(d, bridgeSolid - 0.45);
    }
  }

  // Smooth continental bedrock floor ramp (no hard step discontinuity -> zero waffle artifacts on slopes!)
  d = Math.max(d, (8.0 - localY) * 0.35);

  return d;
}

export function sampleWorldDensity(x, y, z) {
  return sampleWorldDensityWithColumn(x, y, z, sampleColumnContext(x, z));
}

/**
 * Finds the highest solid surface Y at (x, z) by scanning down through the 3D density field.
 * Used for spawning the player, Laser Towers, Jump Pads, and Speed Buffs cleanly on top of rock!
 */
export function findTopSurfaceY(x, z) {
  const col = sampleColumnContext(x, z);
  const macroY = col.macroY;
  // Scan with includeFineDetails=false + require solid thickness below so towers, buffs & jump pads
  // NEVER spawn on pruned thin bridges or erased floating rock blobs!
  for (let ly = 205; ly >= 6; ly -= 3.5) {
    const yTest = macroY + ly;
    if (
      sampleWorldDensityWithColumn(x, yTest, z, col, false) > 0 &&
      sampleWorldDensityWithColumn(x, yTest - 6.0, z, col, false) > 0
    ) {
      // Verify it isn't a disconnected floating blob (must have solid support down to bedrock)
      let grounded = true;
      for (let sy = yTest - 10; sy >= macroY + 8; sy -= 12) {
        if (sampleWorldDensityWithColumn(x, sy, z, col, false) <= 0) {
          grounded = false;
          break;
        }
      }
      if (!grounded) continue;

      // Refine upward by 0.7m steps
      let y = yTest;
      while (sampleWorldDensityWithColumn(x, y + 0.7, z, col, false) > 0 && y < macroY + 210) {
        y += 0.7;
      }
      return y + 0.35;
    }
  }
  return macroY + 12;
}

/**
 * Ultra-fast true 3D volumetric raymarch (checks overhangs, natural bridges, caves, AND hills!).
 * Uses adaptive sky-skipping above the continental ceiling (~65% fewer evaluations!).
 * Returns hit distance along `dir` where density > 0, or -1 if clear.
 */
export function raymarchWorldDensity(origin, dir, nearDist, farDist, outPoint = null) {
  const step = 14;
  let prevT = nearDist;
  for (let t = nearDist; t <= farDist; ) {
    const px = origin.x + dir.x * t;
    const py = origin.y + dir.y * t;
    const pz = origin.z + dir.z * t;
    const macroY = getMacroElevation(px, pz);
    // Fast skip when well above the 3D terrain ceiling (e.g. high sky portion of Arbiter beam)
    if (py - macroY >= 212) {
      prevT = t;
      t += 44;
      continue;
    }
    if (sampleWorldDensity(px, py, pz) > 0) {
      // Binary refine for ~1m accuracy
      let lo = prevT;
      let hi = t;
      for (let k = 0; k < 4; k++) {
        const mid = (lo + hi) * 0.5;
        if (sampleWorldDensity(origin.x + dir.x * mid, origin.y + dir.y * mid, origin.z + dir.z * mid) > 0) {
          hi = mid;
        } else {
          lo = mid;
        }
      }
      if (outPoint) {
        outPoint.set(origin.x + dir.x * hi, origin.y + dir.y * hi, origin.z + dir.z * hi);
      }
      return hi;
    }
    prevT = t;
    t += step;
  }
  return -1;
}

// =========================================================
// 3. NAIVE SURFACE NETS 3D VOLUMETRIC CHUNK MESHER
// =========================================================
const CUBE_EDGES = [
  [0, 1], [2, 3], [4, 5], [6, 7],
  [0, 2], [1, 3], [4, 6], [5, 7],
  [0, 4], [1, 5], [2, 6], [3, 7],
];
const CORNER_OFFSETS = [
  [0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0],
  [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1],
];

const _cFloor = new THREE.Color(0x69707d);
const _cWall = new THREE.Color(0x3a3f4c);
const _cUnder = new THREE.Color(0x1e222e);
const _cWarm = new THREE.Color(0x8a5b42);
const _cDeep = new THREE.Color(0x212d38);
const _cAsh = new THREE.Color(0x262832);
const _tmpCol = new THREE.Color();

/**
 * Fast approximate surface elevation for the far-range 20 km horizon mesh (1.5km -> 20km).
 * Mirrors the macro rock height, verticality taper, and open basins from sampleWorldDensity
 * in O(1) noise calls without scanning 3D voxels.
 */
function estimateApproxSurfaceY(x, z) {
  const macroY = getMacroElevation(x, z);
  const rSanctum = Math.hypot(x - SANCTUM_POS.x, z - SANCTUM_POS.z);
  if (rSanctum < 220) return macroY + 10;

  const vert = getVerticalityFactor(x, z);
  const proximityCalm = smoothstep(220, 6200, rSanctum);

  // Approximate top-of-rock height from baseSlope + macroRock
  const rockN = fbm3(x * 0.0065, 0.35, z * 0.0065, SEED, 2);
  const baseTop = Math.min(185, 210 * (0.62 / (1.02 / Math.max(0.24, vert))));
  let approxLocalY = Math.max(12, Math.min(198, baseTop + rockN * 68 * proximityCalm));

  // Carve the same 300m-700m Open Basins so distant valleys match 1:1
  const basinNoise = fbm3(x * 0.0017, 0.25, z * 0.0017, SEED + 613, 2);
  const threshold = 0.55 - CFG_OPEN_BASINS * 0.72;
  const rawOpen = Math.max(0, Math.min(1, (basinNoise - threshold) / 0.42));
  const openMask = rawOpen * rawOpen * (3 - 2 * rawOpen);
  if (openMask > 0.001) {
    const valleyFloor = 22 + fbm3(x * 0.006, 0.0, z * 0.006, SEED + 701, 2) * 14;
    approxLocalY = approxLocalY * (1 - openMask * 0.88) + valleyFloor * (openMask * 0.88);
  }

  return macroY + approxLocalY;
}

// Reusable growable scratch buffers for chunk meshing (eliminates ~90% of GC allocations!)
let _gridBuf = new Float32Array(0);
let _colMacroBuf = new Float32Array(0);
let _visitedBuf = new Uint8Array(0);
let _bfsBuf = new Int32Array(0);
let _vertIdxBuf = new Int32Array(0);
const _cornerVals = new Float32Array(8);

function buildVolumetricChunkGeo(cx, cz, voxelSize = VOXEL_SIZE, cellsXZ = CELLS_XZ, cellsYBase = CELLS_Y) {
  const chunkSize = cellsXZ * voxelSize;
  const originX = cx * chunkSize;
  const originZ = cz * chunkSize;

  // Snap baseMacroY to an EXACT global multiple of voxelSize so adjacent chunks share
  // identical Y-voxel planes (100% watertight seamless stitching with zero open paper edges!)
  const m0 = getMacroElevation(originX, originZ);
  const m1 = getMacroElevation(originX + chunkSize, originZ);
  const m2 = getMacroElevation(originX, originZ + chunkSize);
  const m3 = getMacroElevation(originX + chunkSize, originZ + chunkSize);
  const minMacro = Math.min(m0, m1, m2, m3);
  const maxMacro = Math.max(m0, m1, m2, m3);
  const baseMacroY = Math.floor((minMacro - 10) / voxelSize) * voxelSize;
  const localCellsY = Math.max(cellsYBase, Math.ceil((maxMacro + 225 - baseMacroY) / voxelSize));

  const sx = cellsXZ + 2;
  const sy = localCellsY + 2;
  const sz = cellsXZ + 2;
  const totalVoxels = sx * sy * sz;

  if (_gridBuf.length < totalVoxels) {
    _gridBuf = new Float32Array(totalVoxels);
    _visitedBuf = new Uint8Array(totalVoxels);
    _bfsBuf = new Int32Array(totalVoxels);
  }
  if (_colMacroBuf.length < sx * sz) {
    _colMacroBuf = new Float32Array(sx * sz);
  }
  const grid = _gridBuf;
  const colMacroY = _colMacroBuf;
  const strideZ = sx * sy;
  const strideY = sx;
  const includeFineDetails = voxelSize < 15;

  // Sample column-major (iz, ix) -> iy so Y-independent column noise is computed ONCE per column (~3x faster!)
  for (let iz = 0; iz < sz; iz++) {
    const wz = originZ + (iz - 1) * voxelSize;
    const zOff = iz * strideZ;
    for (let ix = 0; ix < sx; ix++) {
      const wx = originX + (ix - 1) * voxelSize;
      const col = sampleColumnContext(wx, wz);
      colMacroY[iz * sx + ix] = col.macroY;
      for (let iy = 0; iy < sy; iy++) {
        const wy = baseMacroY + (iy - 1) * voxelSize;
        grid[zOff + iy * strideY + ix] = sampleWorldDensityWithColumn(wx, wy, wz, col, includeFineDetails);
      }
    }
  }

  // 3D Thin-Sheet / Knife-Edge Pruner (runs on ALL LODs so distant LOD1/LOD2 never show paper-thin crescents!)
  {
    const toCarve = [];
    const isSolidAt = (ix, iy, iz) => {
      if (ix >= 0 && ix < sx && iy >= 0 && iy < sy && iz >= 0 && iz < sz) {
        return grid[iz * strideZ + iy * strideY + ix] > 0;
      }
      const wx = originX + (ix - 1) * voxelSize;
      const wy = baseMacroY + (iy - 1) * voxelSize;
      const wz = originZ + (iz - 1) * voxelSize;
      return sampleWorldDensityWithColumn(wx, wy, wz, sampleColumnContext(wx, wz), includeFineDetails) > 0;
    };

    for (let iz = 0; iz < sz; iz++) {
      const zOff = iz * strideZ;
      for (let iy = 1; iy < sy; iy++) {
        const wy = baseMacroY + (iy - 1) * voxelSize;
        const yzOff = zOff + iy * strideY;
        for (let ix = 0; ix < sx; ix++) {
          // Never prune continental bedrock floor
          if (wy <= colMacroY[iz * sx + ix] + Math.max(12, voxelSize * 1.1)) continue;
          const idx = yzOff + ix;
          if (grid[idx] <= 0) continue;

          const thinY = !isSolidAt(ix, iy - 1, iz) && !isSolidAt(ix, iy + 1, iz);
          const thinX = !isSolidAt(ix - 1, iy, iz) && !isSolidAt(ix + 1, iy, iz);
          const thinZ = !isSolidAt(ix, iy, iz - 1) && !isSolidAt(ix, iy, iz + 1);
          if (thinY || thinX || thinZ) {
            toCarve.push(idx);
          }
        }
      }
    }
    for (let i = 0; i < toCarve.length; i++) {
      grid[toCarve[i]] = -0.45;
    }
  }

  // 3D Connected-Component Grounding Pass: remove floating rock islands disconnected from continental bedrock!
  {
    const visited = _visitedBuf;
    visited.fill(0, 0, totalVoxels);
    const bfsQueue = _bfsBuf;
    let qHead = 0;
    let qTail = 0;

    // 1. Seed BFS from true sloped continental bedrock (wy <= macroY + margin) across the entire chunk
    const bedrockMargin = Math.max(14, voxelSize * 1.15);
    for (let iz = 0; iz < sz; iz++) {
      const zOff = iz * strideZ;
      for (let ix = 0; ix < sx; ix++) {
        const maxBedrockY = colMacroY[iz * sx + ix] + bedrockMargin;
        for (let iy = 0; iy < sy; iy++) {
          const wy = baseMacroY + (iy - 1) * voxelSize;
          if (wy > maxBedrockY) break;
          const idx = zOff + iy * strideY + ix;
          if (grid[idx] > 0 && !visited[idx]) {
            visited[idx] = 1;
            bfsQueue[qTail++] = idx;
          }
        }
      }
    }

    while (qHead < qTail) {
      const cur = bfsQueue[qHead++];
      const iz = Math.floor(cur / strideZ);
      const rem = cur - iz * strideZ;
      const iy = Math.floor(rem / strideY);
      const ix = rem - iy * strideY;

      if (ix > 0) { const n = cur - 1; if (grid[n] > 0 && !visited[n]) { visited[n] = 1; bfsQueue[qTail++] = n; } }
      if (ix + 1 < sx) { const n = cur + 1; if (grid[n] > 0 && !visited[n]) { visited[n] = 1; bfsQueue[qTail++] = n; } }
      if (iy > 0) { const n = cur - strideY; if (grid[n] > 0 && !visited[n]) { visited[n] = 1; bfsQueue[qTail++] = n; } }
      if (iy + 1 < sy) { const n = cur + strideY; if (grid[n] > 0 && !visited[n]) { visited[n] = 1; bfsQueue[qTail++] = n; } }
      if (iz > 0) { const n = cur - strideZ; if (grid[n] > 0 && !visited[n]) { visited[n] = 1; bfsQueue[qTail++] = n; } }
      if (iz + 1 < sz) { const n = cur + strideZ; if (grid[n] > 0 && !visited[n]) { visited[n] = 1; bfsQueue[qTail++] = n; } }
    }

    // Helper: check if a point (wx, wy, wz) has a solid vertical support column down to bedrock
    const hasSupportBelow = (wx, wy, wz) => {
      const floorY = getMacroElevation(wx, wz) + 8;
      for (let y = wy; y >= floorY; y -= 10) {
        if (sampleWorldDensity(wx, y, wz) <= 0) return false;
      }
      return true;
    };

    // 2. Inspect any remaining ungrounded solid components:
    //    - On coarse LOD1/LOD2 (220m/440m wide chunks), erase ALL ungrounded blobs (100% eliminates distant floaters!)
    //    - On LOD0 (110m chunks), keep only real border-crossing bridges verified to have cliff support past the seam!
    const minSideAnchorVoxels = 110;
    for (let idx = 0; idx < totalVoxels; idx++) {
      if (grid[idx] <= 0 || visited[idx]) continue;

      if (!includeFineDetails) {
        // Fast wipe for LOD1 & LOD2 ungrounded voxels
        grid[idx] = -0.8;
        continue;
      }

      let cHead = 0;
      let cTail = 0;
      visited[idx] = 2;
      bfsQueue[cTail++] = idx;
      let touchesSideMask = 0;
      let bSumX = 0, bSumY = 0, bSumZ = 0, bCount = 0;

      while (cHead < cTail) {
        const cur = bfsQueue[cHead++];
        const iz = Math.floor(cur / strideZ);
        const rem = cur - iz * strideZ;
        const iy = Math.floor(rem / strideY);
        const ix = rem - iy * strideY;

        let onSide = false;
        if (ix === 0) { touchesSideMask |= 1; onSide = true; }
        if (ix === sx - 1) { touchesSideMask |= 2; onSide = true; }
        if (iz === 0) { touchesSideMask |= 4; onSide = true; }
        if (iz === sz - 1) { touchesSideMask |= 8; onSide = true; }
        if (onSide) {
          bSumX += originX + (ix - 1) * voxelSize;
          bSumY += baseMacroY + (iy - 1) * voxelSize;
          bSumZ += originZ + (iz - 1) * voxelSize;
          bCount++;
        }

        if (ix > 0) { const n = cur - 1; if (grid[n] > 0 && !visited[n]) { visited[n] = 2; bfsQueue[cTail++] = n; } }
        if (ix + 1 < sx) { const n = cur + 1; if (grid[n] > 0 && !visited[n]) { visited[n] = 2; bfsQueue[cTail++] = n; } }
        if (iy > 0) { const n = cur - strideY; if (grid[n] > 0 && !visited[n]) { visited[n] = 2; bfsQueue[cTail++] = n; } }
        if (iy + 1 < sy) { const n = cur + strideY; if (grid[n] > 0 && !visited[n]) { visited[n] = 2; bfsQueue[cTail++] = n; } }
        if (iz > 0) { const n = cur - strideZ; if (grid[n] > 0 && !visited[n]) { visited[n] = 2; bfsQueue[cTail++] = n; } }
        if (iz + 1 < sz) { const n = cur + strideZ; if (grid[n] > 0 && !visited[n]) { visited[n] = 2; bfsQueue[cTail++] = n; } }
      }

      let anchored = false;
      if (touchesSideMask !== 0 && cTail >= minSideAnchorVoxels && bCount > 0) {
        const bx = bSumX / bCount;
        const by = bSumY / bCount;
        const bz = bSumZ / bCount;
        // Probe outward past the touched chunk border(s) to verify real cliff support down to bedrock!
        const dirX = ((touchesSideMask & 2) ? 1 : 0) - ((touchesSideMask & 1) ? 1 : 0);
        const dirZ = ((touchesSideMask & 8) ? 1 : 0) - ((touchesSideMask & 4) ? 1 : 0);
        for (const dist of [12, 26, 42]) {
          if (hasSupportBelow(bx + dirX * dist, by, bz + dirZ * dist)) {
            anchored = true;
            break;
          }
        }
      }

      if (!anchored) {
        for (let k = 0; k < cTail; k++) {
          grid[bfsQueue[k]] = -0.8;
        }
      }
    }
  }

  const cX = sx - 1;
  const cY = sy - 1;
  const cZ = sz - 1;
  const totalCells = cX * cY * cZ;
  if (_vertIdxBuf.length < totalCells) {
    _vertIdxBuf = new Int32Array(totalCells);
  }
  const vertIndex = _vertIdxBuf;
  vertIndex.fill(-1, 0, totalCells);
  const cStrideZ = cX * cY;
  const cStrideY = cX;

  const verts = [];
  const cornerVals = _cornerVals;

  for (let iz = 0; iz < cZ; iz++) {
    const zOff = iz * strideZ;
    const czOff = iz * cStrideZ;
    for (let iy = 0; iy < cY; iy++) {
      const yzOff = zOff + iy * strideY;
      const cyzOff = czOff + iy * cStrideY;
      for (let ix = 0; ix < cX; ix++) {
        const idx = yzOff + ix;
        const v0 = grid[idx];
        const v1 = grid[idx + 1];
        const v2 = grid[idx + strideY];
        const v3 = grid[idx + strideY + 1];
        const v4 = grid[idx + strideZ];
        const v5 = grid[idx + strideZ + 1];
        const v6 = grid[idx + strideZ + strideY];
        const v7 = grid[idx + strideZ + strideY + 1];

        let mask = 0;
        if (v0 > 0) mask |= 1;
        if (v1 > 0) mask |= 2;
        if (v2 > 0) mask |= 4;
        if (v3 > 0) mask |= 8;
        if (v4 > 0) mask |= 16;
        if (v5 > 0) mask |= 32;
        if (v6 > 0) mask |= 64;
        if (v7 > 0) mask |= 128;

        if (mask === 0 || mask === 255) continue;

        cornerVals[0] = v0; cornerVals[1] = v1; cornerVals[2] = v2; cornerVals[3] = v3;
        cornerVals[4] = v4; cornerVals[5] = v5; cornerVals[6] = v6; cornerVals[7] = v7;

        let sumX = 0, sumY = 0, sumZ = 0, crossings = 0;
        for (let e = 0; e < 12; e++) {
          const a = CUBE_EDGES[e][0];
          const b = CUBE_EDGES[e][1];
          const va = cornerVals[a];
          const vb = cornerVals[b];
          if ((va > 0) === (vb > 0)) continue;
          const t = Math.max(0.001, Math.min(0.999, va / (va - vb)));
          const ca = CORNER_OFFSETS[a];
          const cb = CORNER_OFFSETS[b];
          sumX += ca[0] + (cb[0] - ca[0]) * t;
          sumY += ca[1] + (cb[1] - ca[1]) * t;
          sumZ += ca[2] + (cb[2] - ca[2]) * t;
          crossings++;
        }

        if (crossings > 0) {
          const invC = 1 / crossings;
          vertIndex[cyzOff + ix] = verts.length / 3;
          verts.push(
            originX + (ix - 1 + sumX * invC) * voxelSize,
            baseMacroY + (iy - 1 + sumY * invC) * voxelSize,
            originZ + (iz - 1 + sumZ * invC) * voxelSize
          );
        }
      }
    }
  }

  if (verts.length === 0) return null;

  const positions = [];
  const colors = [];

  const emitTri = (i0, i1, i2) => {
    const ax = verts[i0 * 3], ay = verts[i0 * 3 + 1], az = verts[i0 * 3 + 2];
    const bx = verts[i1 * 3], by = verts[i1 * 3 + 1], bz = verts[i1 * 3 + 2];
    const cxP = verts[i2 * 3], cyP = verts[i2 * 3 + 1], czP = verts[i2 * 3 + 2];

    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cxP - ax, e2y = cyP - ay, e2z = czP - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz) || 1;
    const nY = ny / len;

    const avgY = (ay + by + cyP) / 3;
    const avgZ = (az + bz + czP) / 3;
    const yNorm = Math.max(0, Math.min(1, avgY / 950));
    const strata = 0.88 + 0.14 * Math.sin(avgY * 0.18);

    if (nY > 0.55) {
      _tmpCol.lerpColors(_cDeep, _cFloor, Math.min(1, yNorm * 1.1 + 0.3));
      if (avgZ > 1500 && avgZ < 6800) _tmpCol.lerp(_cWarm, 0.52);
      else if (avgZ < -4000) _tmpCol.lerp(_cAsh, 0.55);
    } else if (nY < -0.35) {
      _tmpCol.copy(_cUnder);
    } else {
      _tmpCol.lerpColors(_cDeep, _cWall, yNorm).multiplyScalar(strata);
      if (avgZ > 1500 && avgZ < 6800) _tmpCol.lerp(_cWarm, 0.35);
    }

    positions.push(ax, ay, az, bx, by, bz, cxP, cyP, czP);
    colors.push(
      _tmpCol.r, _tmpCol.g, _tmpCol.b,
      _tmpCol.r, _tmpCol.g, _tmpCol.b,
      _tmpCol.r, _tmpCol.g, _tmpCol.b
    );
  };

  const emitQuad = (a, b, c, d, flip) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (!flip) {
      emitTri(a, b, c);
      emitTri(a, c, d);
    } else {
      emitTri(a, c, b);
      emitTri(a, d, c);
    }
  };

  for (let iz = 1; iz <= cellsXZ; iz++) {
    for (let iy = 1; iy <= localCellsY; iy++) {
      for (let ix = 1; ix <= cellsXZ; ix++) {
        const gIdx = iz * strideZ + iy * strideY + ix;
        const solid0 = grid[gIdx] > 0;

        if (solid0 !== (grid[gIdx + 1] > 0)) {
          emitQuad(
            vertIndex[(iz - 1) * cStrideZ + (iy - 1) * cStrideY + ix],
            vertIndex[(iz - 1) * cStrideZ + iy * cStrideY + ix],
            vertIndex[iz * cStrideZ + iy * cStrideY + ix],
            vertIndex[iz * cStrideZ + (iy - 1) * cStrideY + ix],
            !solid0
          );
        }
        if (solid0 !== (grid[gIdx + strideY] > 0)) {
          emitQuad(
            vertIndex[(iz - 1) * cStrideZ + iy * cStrideY + (ix - 1)],
            vertIndex[iz * cStrideZ + iy * cStrideY + (ix - 1)],
            vertIndex[iz * cStrideZ + iy * cStrideY + ix],
            vertIndex[(iz - 1) * cStrideZ + iy * cStrideY + ix],
            !solid0
          );
        }
        if (solid0 !== (grid[gIdx + strideZ] > 0)) {
          emitQuad(
            vertIndex[iz * cStrideZ + (iy - 1) * cStrideY + (ix - 1)],
            vertIndex[iz * cStrideZ + (iy - 1) * cStrideY + ix],
            vertIndex[iz * cStrideZ + iy * cStrideY + ix],
            vertIndex[iz * cStrideZ + iy * cStrideY + (ix - 1)],
            !solid0
          );
        }
      }
    }
  }

  if (positions.length === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return geo;
}

// =========================================================
// 4. BUILD THE UNIFIED 20 KM VOLUMETRIC WORLD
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

  // 1. Far-Range Continental Horizon Mesh (~1.5km -> 20km):
  //    Approximates the real 3D ridges, plateaus, and open basins draped over the 1km continent.
  //    Inside the active 3D volumetric LOD0/LOD1 zone (<1.25km), vertices smoothly sink to bedrock
  //    (macroY - 24) so the horizon mesh NEVER pokes through local caves or tunnels!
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
      baseYs[i] = macroY - 24;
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
           float lodMacroFade = smoothstep(2850.0, 3650.0, dCamMacro);
           transformed.y = mix(aBaseY, transformed.y, lodMacroFade);`
        );
    };
    const macroMesh = new THREE.Mesh(macroGeo, macroMat);
    macroMesh.matrixAutoUpdate = false;
    macroMesh.updateMatrix();
    scene.add(macroMesh);
  }

  // 2. 3-Tier Streaming 3D Volumetric Chunk Manager (zero-allocation entries + idle early-out!):
  //    LOD0 (5m voxels -> ~330m), LOD1 (20m voxels -> ~1.1km), LOD2 (40m voxels -> ~3.5km = 7km diameter!)
  const chunks = new Map();     // LOD0 "cx,cz" -> { cx, cz, mesh }
  const lod1Chunks = new Map(); // LOD1 "lx,lz" -> { lx, lz, mesh }
  const lod2Chunks = new Map(); // LOD2 "mx,mz" -> { mx, mz, mesh }
  const extraSolidGroups = [];  // Spatial collision groups: { meshes, x, z, radiusSq }
  let lastStreamCx = NaN;
  let lastStreamCz = NaN;
  let allChunksReady = false;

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

  // View-direction priority score: chunks in front of camera load ~3x sooner than chunks behind!
  function viewPriority(dx, dz, lookX, lookZ) {
    const dist = Math.hypot(dx, dz) || 0.001;
    const dot = (dx * lookX + dz * lookZ) / dist; // -1 (behind) .. +1 (dead ahead)
    const dirWeight = dot > 0 ? 1.0 - dot * 0.65 : 1.0 - dot * 0.35;
    return dist * dirWeight;
  }

  function streamChunks(camX, camZ, timeBudgetMs = 5.5, lookX = 0, lookZ = -1) {
    const curCx = Math.floor(camX / CHUNK_WORLD_SIZE);
    const curCz = Math.floor(camZ / CHUNK_WORLD_SIZE);

    // Zero-cost early-out when player is in the same chunk and all 3 LOD tiers are completely loaded!
    if (allChunksReady && curCx === lastStreamCx && curCz === lastStreamCz) {
      return;
    }
    const movedChunk = curCx !== lastStreamCx || curCz !== lastStreamCz;
    lastStreamCx = curCx;
    lastStreamCz = curCz;

    const tStart = performance.now();
    const curLx = Math.floor(camX / LOD1_CHUNK_SIZE);
    const curLz = Math.floor(camZ / LOD1_CHUNK_SIZE);
    const curMx = Math.floor(camX / LOD2_CHUNK_SIZE);
    const curMz = Math.floor(camZ / LOD2_CHUNK_SIZE);

    // Exact power-of-two nested footprints (ZERO overlap between LOD0, LOD1, LOD2!)
    const minCx = (curLx - VIEW_RADIUS_LOD1_FOR_LOD0) * 2;
    const maxCx = (curLx + VIEW_RADIUS_LOD1_FOR_LOD0) * 2 + 1;
    const minCz = (curLz - VIEW_RADIUS_LOD1_FOR_LOD0) * 2;
    const maxCz = (curLz + VIEW_RADIUS_LOD1_FOR_LOD0) * 2 + 1;

    const minLx = (curMx - VIEW_RADIUS_LOD2_FOR_LOD1) * 2;
    const maxLx = (curMx + VIEW_RADIUS_LOD2_FOR_LOD1) * 2 + 1;
    const minLz = (curMz - VIEW_RADIUS_LOD2_FOR_LOD1) * 2;
    const maxLz = (curMz + VIEW_RADIUS_LOD2_FOR_LOD1) * 2 + 1;

    // --- Unload out-of-range chunks (zero string splitting!) ---
    if (movedChunk) {
      for (const [key, rec] of chunks.entries()) {
        if (rec.cx < minCx || rec.cx > maxCx || rec.cz < minCz || rec.cz > maxCz) {
          if (rec.mesh) { scene.remove(rec.mesh); rec.mesh.geometry.dispose(); }
          chunks.delete(key);
        }
      }
      for (const [key, rec] of lod1Chunks.entries()) {
        if (rec.lx < minLx || rec.lx > maxLx || rec.lz < minLz || rec.lz > maxLz) {
          if (rec.mesh) { scene.remove(rec.mesh); rec.mesh.geometry.dispose(); }
          lod1Chunks.delete(key);
        } else if (rec.mesh) {
          rec.mesh.visible = !isLod1CoveredByLod0(rec.lx, rec.lz);
        }
      }
      for (const [key, rec] of lod2Chunks.entries()) {
        if (Math.abs(rec.mx - curMx) > LOD2_VIEW_RADIUS + 1 || Math.abs(rec.mz - curMz) > LOD2_VIEW_RADIUS + 1) {
          if (rec.mesh) { scene.remove(rec.mesh); rec.mesh.geometry.dispose(); }
          lod2Chunks.delete(key);
        } else if (rec.mesh) {
          rec.mesh.visible = !isLod2CoveredByLod1(rec.mx, rec.mz);
        }
      }
    }

    // --- 1. Build missing LOD0 chunks (highest priority, nearest & in view first) ---
    const need0 = [];
    for (let cz = minCz; cz <= maxCz; cz++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const key = `${cx},${cz}`;
        if (!chunks.has(key)) {
          need0.push({ cx, cz, key, prio: viewPriority(cx - curCx, cz - curCz, lookX, lookZ) });
        }
      }
    }
    need0.sort((a, b) => a.prio - b.prio);
    for (let i = 0; i < need0.length; i++) {
      if (i > 0 && performance.now() - tStart >= timeBudgetMs) {
        allChunksReady = false;
        return;
      }
      const item = need0[i];
      const geo = buildVolumetricChunkGeo(item.cx, item.cz, VOXEL_SIZE, CELLS_XZ, CELLS_Y);
      let mesh = null;
      if (geo) {
        mesh = new THREE.Mesh(geo, terrainMat);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.matrixAutoUpdate = false;
        mesh.updateMatrix();
        scene.add(mesh);
      }
      chunks.set(item.key, { cx: item.cx, cz: item.cz, mesh });

      const pLx = Math.floor(item.cx / 2);
      const pLz = Math.floor(item.cz / 2);
      const pL1 = lod1Chunks.get(`${pLx},${pLz}`);
      if (pL1?.mesh && isLod1CoveredByLod0(pLx, pLz)) pL1.mesh.visible = false;
      const pMx = Math.floor(pLx / 2);
      const pMz = Math.floor(pLz / 2);
      const pL2 = lod2Chunks.get(`${pMx},${pMz}`);
      if (pL2?.mesh && isLod2CoveredByLod1(pMx, pMz)) pL2.mesh.visible = false;
    }

    // --- 2. Build missing LOD1 chunks (~330m -> ~1.1km, skip if covered by LOD0) ---
    const need1 = [];
    for (let lz = minLz; lz <= maxLz; lz++) {
      for (let lx = minLx; lx <= maxLx; lx++) {
        const key = `${lx},${lz}`;
        if (!lod1Chunks.has(key) && !isLod1CoveredByLod0(lx, lz)) {
          need1.push({ lx, lz, key, prio: viewPriority(lx - curLx, lz - curLz, lookX, lookZ) });
        }
      }
    }
    need1.sort((a, b) => a.prio - b.prio);
    for (let i = 0; i < need1.length; i++) {
      if (performance.now() - tStart >= timeBudgetMs) {
        allChunksReady = false;
        return;
      }
      const item = need1[i];
      const geo = buildVolumetricChunkGeo(item.lx, item.lz, LOD1_VOXEL_SIZE, LOD1_CELLS_XZ, LOD1_CELLS_Y);
      let mesh = null;
      if (geo) {
        mesh = new THREE.Mesh(geo, terrainMat);
        mesh.castShadow = false;
        mesh.receiveShadow = true;
        mesh.visible = !isLod1CoveredByLod0(item.lx, item.lz);
        mesh.matrixAutoUpdate = false;
        mesh.updateMatrix();
        scene.add(mesh);
      }
      lod1Chunks.set(item.key, { lx: item.lx, lz: item.lz, mesh });

      const pMx = Math.floor(item.lx / 2);
      const pMz = Math.floor(item.lz / 2);
      const pL2 = lod2Chunks.get(`${pMx},${pMz}`);
      if (pL2?.mesh && isLod2CoveredByLod1(pMx, pMz)) pL2.mesh.visible = false;
    }

    // --- 3. Build missing LOD2 chunks (~1.1km -> ~3.5km, far half-caverns & mega-cliffs!) ---
    const need2 = [];
    for (let dz = -LOD2_VIEW_RADIUS; dz <= LOD2_VIEW_RADIUS; dz++) {
      for (let dx = -LOD2_VIEW_RADIUS; dx <= LOD2_VIEW_RADIUS; dx++) {
        if (dx * dx + dz * dz > LOD2_VIEW_RADIUS * LOD2_VIEW_RADIUS + 4) continue;
        const mx = curMx + dx;
        const mz = curMz + dz;
        const key = `${mx},${mz}`;
        if (!lod2Chunks.has(key) && !isLod2CoveredByLod1(mx, mz)) {
          need2.push({ mx, mz, key, prio: viewPriority(dx, dz, lookX, lookZ) });
        }
      }
    }
    need2.sort((a, b) => a.prio - b.prio);
    for (let i = 0; i < need2.length; i++) {
      if (performance.now() - tStart >= timeBudgetMs) {
        allChunksReady = false;
        return;
      }
      const item = need2[i];
      const geo = buildVolumetricChunkGeo(item.mx, item.mz, LOD2_VOXEL_SIZE, LOD2_CELLS_XZ, LOD2_CELLS_Y);
      let mesh = null;
      if (geo) {
        mesh = new THREE.Mesh(geo, terrainMat);
        mesh.castShadow = false;
        mesh.receiveShadow = false; // Beyond 1.1km (outside 165m shadow frustum) -> skips PCF shadow sampling!
        mesh.visible = !isLod2CoveredByLod1(item.mx, item.mz);
        mesh.matrixAutoUpdate = false;
        mesh.updateMatrix();
        scene.add(mesh);
      }
      lod2Chunks.set(item.key, { mx: item.mx, mz: item.mz, mesh });
    }

    allChunksReady = true;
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
    const macroY = getMacroElevation(cx, cz);
    // Find an interior air pocket below an overhang if possible, else surface
    let cy = macroY + 18;
    for (let ly = 18; ly < 110; ly += 8) {
      if (sampleWorldDensity(cx, macroY + ly, cz) <= 0 && sampleWorldDensity(cx, macroY + ly - 5, cz) > 0) {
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
  //    Original sci-fi brutalist monolith (replaces the old twin-horned tower!)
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

  // 6 hexagonal obsidian sanctuary pylons framing the sheltered Sanctum altar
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

  // Colossal Floating Inverted Obsidian Pyramid hovering above the Sanctum!
  const invertedPyramid = new THREE.Mesh(new THREE.ConeGeometry(160, 1250, 4), obsidianMat);
  invertedPyramid.rotation.x = Math.PI; // Inverted apex pointing down toward the Sanctum!
  invertedPyramid.position.y = 920;
  sanctumGroup.add(invertedPyramid);

  // Sanctum altar crystal & cyan sanctuary ring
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

  // Compute exact Spawn Y on top of the 3D volumetric plateau (chunks pre-built smoothly during loading screen!)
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
      // Spatial filter: only include tower/sanctum meshes when player is actually near them (10x faster raycasts!)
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
      return allChunksReady;
    },
    getLoadedChunkCount() {
      return chunks.size + lod1Chunks.size + lod2Chunks.size;
    },
    ensureChunksAround(x, z, timeBudgetMs = 45) {
      macroUniforms.uPlayerPos.value.set(x, 0, z);
      streamChunks(x, z, timeBudgetMs, 0, -1);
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
        // Time-budgeted (5.5ms/frame) 3-tier streaming prioritized in camera look direction!
        streamChunks(px, pz, 5.5, lookX, lookZ);

        // Pool the 3 fluorescent green PointLights every 5th frame (zero allocations!)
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
          // Distance-cull crystals every 5th frame using squared distance (no Math.hypot!)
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
