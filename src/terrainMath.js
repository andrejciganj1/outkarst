// Pure-JS 3D Volumetric Terrain Field & Naive Surface Nets Mesher (zero Three.js imports -> runs in Web Workers!)

export const WORLD_HALF_X = 6800;
export const WORLD_HALF_Z = 11200;
export const SPAWN_X = -40;
export const SPAWN_Z = 10460;
export const SANCTUM_X = 0;
export const SANCTUM_Z = -9500; // 20.0 km expedition!
export const SANCTUM_WIN_RADIUS = 34;

// CPU LOD0 Collision Proxy Grid (matches GPU Ring 0 5m isotropic voxels!)
export const CELLS_XZ = 22;
export const CELLS_Y = 44;
export const VOXEL_SIZE = 5.0;
export const CHUNK_WORLD_SIZE = CELLS_XZ * VOXEL_SIZE; // 110m

// Tuned 4-layer 3D volumetric parameters (from WebGPU Compute Terrain Lab)
const SEED = 42;
const CFG_WORMHOLES = 0.36;
const CFG_STRATA = 0.22;
const CFG_GYROID = 0.92;
const CFG_CAVE_SCALE = 1.60;
const CFG_TERRACE = 0.45;
const CFG_OPEN_BASINS = 0.65;
const CFG_HIGH_BRIDGES = 0.80;
const CFG_MID_RELIEF = 1.50;   // Layer 2A: Mid-scale massif peaks (top)
const CFG_KARST_DEPTH = 1.40;  // Layer 2B: Variable karst carving depth (floor)
const CFG_RUGGED_VAR = 1.50;   // Layer 2C: Large-scale smooth <-> rugged zones
const CFG_VERT_MULT = 1.20;    // Verticality multiplier

// 100% bit-exact 32-bit integer hash (identical between CPU JS and GPU WGSL f32!)
function hashU32(h) {
  h = h >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return (h & 0x00ffffff) / 16777216.0;
}

function hash2(ix, iz) {
  const h = (Math.imul(ix | 0, 374761393) + Math.imul(iz | 0, 668265263)) >>> 0;
  return hashU32(h);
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
  const s = Math.round(seed * 100) | 0;
  const h = (Math.imul(ix | 0, 374761393) + Math.imul(iy | 0, 668265263) + Math.imul(iz | 0, 2147483647) + Math.imul(s, 1274126177)) >>> 0;
  return hashU32(h);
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

export function getMacroElevation(x, z) {
  const rSanctum = Math.hypot(x - SANCTUM_X, z - SANCTUM_Z);

  const continent = fbm2(x * 0.00014 + 3.1, z * 0.00014 - 1.7, 3);
  const ridges = Math.abs(fbm2(x * 0.00024 - 5.2, z * 0.00024 + 4.4, 2));
  const plates = fbm2(x * 0.00038 + 9.8, z * 0.00038 + 2.1, 2);

  let macro = 380 + continent * 340 + ridges * 240 + plates * 130;

  const dSpawn = Math.hypot(x - SPAWN_X, z - SPAWN_Z);
  const spawnBlend = 1 - smoothstep(260, 1350, dSpawn);
  macro = macro * (1 - spawnBlend) + 780 * spawnBlend;

  const sanctumBlend = smoothstep(420, 2600, rSanctum);
  macro = 20 * (1 - sanctumBlend) + macro * sanctumBlend;

  return Math.max(10, macro);
}

export function getVerticalityFactor(x, z) {
  const rSanctum = Math.hypot(x - SANCTUM_X, z - SANCTUM_Z);
  const t = smoothstep(550, 8800, rSanctum);
  return 0.24 + t * 1.08;
}

// Layer 2A: Mid-Scale Massif / Peak Envelope (~350m-1.4km scale)
function getMidScaleCeiling(x, z, proximityCalm) {
  const ridge1 = 1.0 - Math.abs(fbm2(x * 0.00085 + 7.1, z * 0.00085 - 4.3, 3));
  const massif = Math.pow(Math.max(0, Math.min(1, ridge1)), 1.85);
  const crag = Math.pow(Math.max(0, Math.min(1, fbm2(x * 0.0021 - 2.4, z * 0.0021 + 8.9, 2) * 0.5 + 0.5)), 1.45);
  const pocket = smoothstep(-0.45, 0.55, fbm2(x * 0.00055 - 11.2, z * 0.00055 + 3.7, 2));

  const diverseCeiling = 55.0 + (massif * 235.0 + crag * 125.0) * (0.35 + 0.65 * pocket);
  const blended = 210.0 + (diverseCeiling - 210.0) * CFG_MID_RELIEF;
  const tapered = 95.0 + (blended - 95.0) * (0.25 + 0.75 * proximityCalm);
  return Math.max(48.0, Math.min(435.0, tapered));
}

// Layer 2B: Karst Depth Surface (~350m-1.3km scale — shallow shelves vs plunging -155m karst chasms!)
function getKarstFloor(x, z, localCeiling, proximityCalm) {
  const broad = smoothstep(-0.38, 0.48, fbm2(x * 0.00072 + 15.3, z * 0.00072 - 8.2, 3));
  const chasm = Math.pow(Math.max(0, Math.min(1, fbm2(x * 0.0020 - 9.1, z * 0.0020 + 6.4, 2) * 0.5 + 0.5)), 1.65);
  const deepMask = Math.max(0, Math.min(1, broad * 0.65 + chasm * 0.55));

  const shallowFloor = Math.max(12.0, localCeiling - 42.0);
  const deepFloor = -155.0 * proximityCalm;
  const variedFloor = shallowFloor + (deepFloor - shallowFloor) * deepMask;
  const raw = 8.0 + (variedFloor - 8.0) * CFG_KARST_DEPTH;
  return Math.max(-155.0, Math.min(localCeiling - 36.0, raw));
}

// Layer 2C: Large-Scale Smooth <-> Rugged Biome Modulation (~1.2km-3.5km scale)
function getRuggedness(x, z) {
  const macroReg = fbm2(x * 0.00042 - 6.7, z * 0.00042 + 12.4, 2);
  const subReg = fbm2(x * 0.00095 + 3.8, z * 0.00095 - 7.1, 2);
  const raw = smoothstep(-0.55, 0.55, macroReg * 0.72 + subReg * 0.28);
  const varied = 0.14 + (1.30 - 0.14) * raw;
  return Math.max(0.08, 1.0 + (varied - 1.0) * CFG_RUGGED_VAR);
}

export function sampleColumnContext(x, z) {
  const macroY = getMacroElevation(x, z);
  const rSanctum = Math.hypot(x - SANCTUM_X, z - SANCTUM_Z);
  if (rSanctum < 190) {
    return { macroY, inSanctum: true, localCeiling: 30, karstFloor: 0 };
  }

  const vert = getVerticalityFactor(x, z) * CFG_VERT_MULT;
  const proximityCalm = smoothstep(220, 6200, rSanctum);
  const localCeiling = getMidScaleCeiling(x, z, proximityCalm);
  const karstFloor = getKarstFloor(x, z, localCeiling, proximityCalm);
  const rugged = getRuggedness(x, z);
  const strataPhase = fbm3(x * 0.005, 0, z * 0.005, SEED + 51, 2) * 1.2;

  const shaftN1 = noise3D(x * 0.009, 0.5, z * 0.009, SEED + 307);
  const shaftN2 = noise3D(x * 0.009 + 14.2, 0.5, z * 0.009 - 9.8, SEED + 409);
  const shaftDist = Math.hypot(shaftN1, shaftN2);
  const shaftCarve = shaftDist < 0.22 ? (1 - shaftDist / 0.22) * 2.1 : 0;

  const basinNoise = fbm3(x * 0.0017, 0.25, z * 0.0017, SEED + 613, 2);
  const threshold = 0.55 - CFG_OPEN_BASINS * 0.72;
  const rawOpen = Math.max(0, Math.min(1, (basinNoise - threshold) / 0.42));
  const openMask = rawOpen * rawOpen * (3 - 2 * rawOpen);
  const valleyFloor = openMask > 0.001
    ? karstFloor + 18 + fbm3(x * 0.006, 0.0, z * 0.006, SEED + 701, 2) * 14
    : karstFloor + 18;

  let hasBridge = false;
  let bWeb1 = 0, bWeb2 = 0, deckY1 = 112, deckY2 = 158, basinSuppress = 0;
  if (proximityCalm > 0.25 && openMask < 0.55) {
    bWeb1 = 1.0 - Math.abs(fbm3(x * 0.0052, 0.1, z * 0.0052, SEED + 809, 2));
    bWeb2 = 1.0 - Math.abs(fbm3(x * 0.0046 + 19.3, 0.4, z * 0.0046 - 11.7, SEED + 919, 2));
    if (bWeb1 > 0.82 || bWeb2 > 0.84) {
      hasBridge = true;
      const slab = Math.max(40, localCeiling - karstFloor);
      deckY1 = karstFloor + slab * 0.52 + noise3D(x * 0.004, 0, z * 0.004, SEED + 823) * 16;
      deckY2 = karstFloor + slab * 0.76 + noise3D(x * 0.004, 1, z * 0.004, SEED + 941) * 16;
      basinSuppress = 1.0 - smoothstep(0.15, 0.55, openMask);
    }
  }

  return {
    macroY,
    inSanctum: false,
    vert,
    proximityCalm,
    localCeiling,
    karstFloor,
    rugged,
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

export function sampleWorldDensityWithColumn(x, y, z, col, includeFineDetails = true) {
  const localY = y - col.macroY;
  if (col.inSanctum) return (10 - localY) * 0.15;
  if (localY <= col.karstFloor - 18) return 2.5;
  if (localY >= col.localCeiling + 22) return -1.8;

  const { vert, proximityCalm, localCeiling, karstFloor, rugged, strataPhase, shaftCarve, openMask, valleyFloor } = col;
  const slabThickness = Math.max(35, localCeiling - karstFloor);
  const depthFrac = Math.max(0, Math.min(1.2, (localY - karstFloor) / slabThickness));
  const baseSlope = (0.68 - depthFrac * (1.02 / Math.max(0.24, vert))) * 1.48;

  const scale = 0.011 / CFG_CAVE_SCALE;

  const warpAmp = (5.0 + 30.0 * rugged) * proximityCalm;
  const warpX = fbm3(x * 0.0055, localY * 0.0055, z * 0.0055, SEED + 3.1, 2) * warpAmp;
  const warpZ = fbm3(x * 0.0055 + 17, localY * 0.0055, z * 0.0055 - 11, SEED + 9.4, 2) * warpAmp;
  const wx = x + warpX;
  const wz = z + warpZ;

  const macroRock = fbm3(wx * 0.0065, localY * 0.0022, wz * 0.0065, SEED, 2) * (0.28 + 0.76 * rugged * proximityCalm);
  const fineCrag = rugged > 0.35
    ? noise3D(wx * 0.018, localY * 0.018, wz * 0.018, SEED + 157) * 0.28 * (rugged - 0.35) * proximityCalm
    : 0;

  const levelFreq = (Math.PI * 2) / 36;
  const rawStrata = Math.cos(localY * levelFreq + strataPhase);
  const sharpStrata = Math.sign(rawStrata) * Math.pow(Math.abs(rawStrata), 1.0 - CFG_TERRACE * 0.55);
  const strataTerm = sharpStrata * 0.52 * CFG_STRATA * rugged * proximityCalm;

  let d = baseSlope + macroRock + fineCrag + strataTerm;

  const upperCaveTaper = 1.0 - smoothstep(0.50, 0.88, depthFrac) * 0.72;
  const gScale = 0.028 / CFG_CAVE_SCALE;
  const g1 = gyroid(wx * gScale, localY * gScale * 1.15, wz * gScale);
  const lowTunnelBoost = 1.0 + Math.max(0, 1.0 - depthFrac * 1.6) * 0.50;
  const gyroidCarve = (0.58 - Math.abs(g1)) * 1.15 * CFG_GYROID * lowTunnelBoost * upperCaveTaper * (0.35 + 0.65 * proximityCalm) * (0.55 + 0.48 * rugged);
  d -= Math.max(0, gyroidCarve);

  if (includeFineDetails && depthFrac > 0.12 && depthFrac < 0.85 && proximityCalm > 0.2) {
    const rampWave = Math.sin(localY * 0.075 + x * 0.022 + z * 0.018 + SEED * 0.5);
    if (rampWave > 0.72) {
      const rampBoost = (rampWave - 0.72) / 0.28;
      const nearSurface = Math.exp(-d * d * 1.8);
      d += rampBoost * nearSurface * 0.75 * proximityCalm;
    }
  }

  const wA = fbm3(x * scale, localY * scale * 0.9, z * scale, SEED + 101, 2);
  const wB = fbm3(x * scale + 31.4, localY * scale * 0.9 - 12.7, z * scale + 19.2, SEED + 211, 2);
  const wormDist = Math.hypot(wA, wB);
  const lowBoost = depthFrac < 0.45 ? 1.25 : 1.0;
  const tunnelRadius = (0.24 + CFG_WORMHOLES * 0.26) * lowBoost * (0.45 + 0.55 * upperCaveTaper);
  if (wormDist < tunnelRadius) {
    d -= (1 - wormDist / tunnelRadius) * 2.3 * (0.35 + 0.65 * upperCaveTaper);
  }

  if (shaftCarve > 0) d -= shaftCarve;

  if (openMask > 0.001) {
    const openAirTarget = (valleyFloor - localY) * 0.068;
    d = d * (1 - openMask * 0.88) + openAirTarget * (openMask * 0.88);
  }

  if (includeFineDetails && col.hasBridge && depthFrac > 0.40 && depthFrac < 0.90) {
    const band1 = Math.exp(-Math.pow((localY - col.deckY1) / 15.0, 2));
    const band2 = Math.exp(-Math.pow((localY - col.deckY2) / 14.0, 2));
    const ribbon1 = Math.max(0, (col.bWeb1 - 0.85) / 0.15) * band1;
    const ribbon2 = Math.max(0, (col.bWeb2 - 0.86) / 0.14) * band2;
    const bridgeSolid = Math.max(ribbon1, ribbon2) * 2.4 * CFG_HIGH_BRIDGES * proximityCalm * col.basinSuppress;
    if (bridgeSolid > 0.02) {
      d = Math.max(d, bridgeSolid - 0.35);
    }
  }

  d = Math.max(d, (karstFloor - localY) * 0.32);
  return d;
}

export function sampleWorldDensity(x, y, z) {
  return sampleWorldDensityWithColumn(x, y, z, sampleColumnContext(x, z));
}

export function findTopSurfaceY(x, z) {
  const col = sampleColumnContext(x, z);
  const macroY = col.macroY;
  const startLy = col.localCeiling + 12;
  const endLy = col.karstFloor + 6;
  for (let ly = startLy; ly >= endLy; ly -= 3.5) {
    const yTest = macroY + ly;
    if (
      sampleWorldDensityWithColumn(x, yTest, z, col, false) > 0 &&
      sampleWorldDensityWithColumn(x, yTest - 6.0, z, col, false) > 0
    ) {
      let grounded = true;
      const floorCheckY = macroY + col.karstFloor + 8;
      for (let sy = yTest - 10; sy >= floorCheckY; sy -= 12) {
        if (sampleWorldDensityWithColumn(x, sy, z, col, false) <= 0) {
          grounded = false;
          break;
        }
      }
      if (!grounded) continue;

      let y = yTest;
      const maxY = macroY + col.localCeiling + 20;
      while (sampleWorldDensityWithColumn(x, y + 0.7, z, col, false) > 0 && y < maxY) {
        y += 0.7;
      }
      return y + 0.35;
    }
  }
  return macroY + col.karstFloor + 12;
}

export function raymarchWorldDensity(origin, dir, nearDist, farDist, outPoint = null) {
  const step = 14;
  let prevT = nearDist;
  for (let t = nearDist; t <= farDist; ) {
    const px = origin.x + dir.x * t;
    const py = origin.y + dir.y * t;
    const pz = origin.z + dir.z * t;
    const macroY = getMacroElevation(px, pz);
    if (py - macroY >= 455) {
      prevT = t;
      t += 48;
      continue;
    }
    if (sampleWorldDensity(px, py, pz) > 0) {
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

export function estimateApproxSurfaceY(x, z) {
  const macroY = getMacroElevation(x, z);
  const rSanctum = Math.hypot(x - SANCTUM_X, z - SANCTUM_Z);
  if (rSanctum < 220) return macroY + 10;

  const vert = getVerticalityFactor(x, z) * CFG_VERT_MULT;
  const proximityCalm = smoothstep(220, 6200, rSanctum);
  const localCeiling = getMidScaleCeiling(x, z, proximityCalm);
  const karstFloor = getKarstFloor(x, z, localCeiling, proximityCalm);
  const rugged = getRuggedness(x, z);

  const rockN = fbm3(x * 0.0065, 0.35, z * 0.0065, SEED, 2);
  const slab = Math.max(35, localCeiling - karstFloor);
  const baseFrac = Math.min(0.95, 0.68 / (1.02 / Math.max(0.24, vert)));
  let approxLocalY = karstFloor + Math.max(10, Math.min(slab, slab * baseFrac + rockN * 68 * rugged * proximityCalm));

  const basinNoise = fbm3(x * 0.0017, 0.25, z * 0.0017, SEED + 613, 2);
  const threshold = 0.55 - CFG_OPEN_BASINS * 0.72;
  const rawOpen = Math.max(0, Math.min(1, (basinNoise - threshold) / 0.42));
  const openMask = rawOpen * rawOpen * (3 - 2 * rawOpen);
  if (openMask > 0.001) {
    const valleyFloor = karstFloor + 18 + fbm3(x * 0.006, 0.0, z * 0.006, SEED + 701, 2) * 14;
    approxLocalY = approxLocalY * (1 - openMask * 0.88) + valleyFloor * (openMask * 0.88);
  }

  return macroY + approxLocalY;
}

// =========================================================
// NAIVE SURFACE NETS 3D VOLUMETRIC CHUNK MESHER (PURE TYPED ARRAYS)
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

function srgbToLin(c) {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}
function hexToLinRGB(hex) {
  return [
    srgbToLin(((hex >> 16) & 255) / 255),
    srgbToLin(((hex >> 8) & 255) / 255),
    srgbToLin((hex & 255) / 255),
  ];
}

const C_FLOOR = hexToLinRGB(0x69707d);
const C_WALL  = hexToLinRGB(0x3a3f4c);
const C_UNDER = hexToLinRGB(0x1e222e);
const C_WARM  = hexToLinRGB(0x8a5b42);
const C_DEEP  = hexToLinRGB(0x212d38);
const C_ASH   = hexToLinRGB(0x262832);

let _gridBuf = new Float32Array(0);
let _colMacroBuf = new Float32Array(0);
let _visitedBuf = new Uint8Array(0);
let _bfsBuf = new Int32Array(0);
let _vertIdxBuf = new Int32Array(0);
const _cornerVals = new Float32Array(8);

export function buildVolumetricChunkData(cx, cz, voxelSize = VOXEL_SIZE, cellsXZ = CELLS_XZ, cellsYBase = CELLS_Y, collisionOnly = false) {
  const chunkSize = cellsXZ * voxelSize;
  const originX = cx * chunkSize;
  const originZ = cz * chunkSize;

  const sx = cellsXZ + 2;
  const sz = cellsXZ + 2;
  const colCount = sx * sz;
  const cols = new Array(colCount);

  // Precompute ALL (ix, iz) columns FIRST so vertical bounds are 100% exact across the entire chunk
  let minFloor = Infinity;
  let maxTop = -Infinity;
  for (let iz = 0; iz < sz; iz++) {
    const wz = originZ + (iz - 1) * voxelSize;
    const row = iz * sx;
    for (let ix = 0; ix < sx; ix++) {
      const wx = originX + (ix - 1) * voxelSize;
      const col = sampleColumnContext(wx, wz);
      cols[row + ix] = col;
      const fY = collisionOnly ? col.karstFloor : col.macroY + col.karstFloor;
      const tY = collisionOnly ? col.localCeiling : col.macroY + col.localCeiling;
      if (fY < minFloor) minFloor = fY;
      if (tY > maxTop) maxTop = tY;
    }
  }

  // When collisionOnly (main WebGPU game), align localY to GPU Ring 0's exact (-165 + k * 5.0) terrain-following lattice!
  const baseMacroY = collisionOnly
    ? -165.0 + Math.floor((minFloor - 20.0 + 165.0) / voxelSize) * voxelSize
    : Math.floor((minFloor - 24) / voxelSize) * voxelSize;
  const localCellsY = Math.max(cellsYBase, Math.ceil((maxTop + 36 - baseMacroY) / voxelSize));
  const sy = localCellsY + 2;
  const totalVoxels = sx * sy * sz;

  if (_gridBuf.length < totalVoxels) {
    _gridBuf = new Float32Array(totalVoxels);
    _visitedBuf = new Uint8Array(totalVoxels);
    _bfsBuf = new Int32Array(totalVoxels);
  }
  if (_colMacroBuf.length < colCount) {
    _colMacroBuf = new Float32Array(colCount);
  }
  const grid = _gridBuf;
  const colFloorY = _colMacroBuf;
  const strideZ = sx * sy;
  const strideY = sx;
  const includeFineDetails = voxelSize < 15;

  for (let iz = 0; iz < sz; iz++) {
    const wz = originZ + (iz - 1) * voxelSize;
    const zOff = iz * strideZ;
    const row = iz * sx;
    for (let ix = 0; ix < sx; ix++) {
      const wx = originX + (ix - 1) * voxelSize;
      const col = cols[row + ix];
      colFloorY[row + ix] = collisionOnly ? col.karstFloor : col.macroY + col.karstFloor;
      const yOffset = collisionOnly ? col.macroY : 0;
      for (let iy = 0; iy < sy; iy++) {
        const wy = yOffset + baseMacroY + (iy - 1) * voxelSize;
        grid[zOff + iy * strideY + ix] = sampleWorldDensityWithColumn(wx, wy, wz, col, includeFineDetails);
      }
    }
  }

  // 2-Pass 3D Thin-Sheet / Knife-Edge Pruner (eliminates axial AND diagonal 1-voxel paper ribbons & spikes!)
  {
    const toCarve = [];
    const isSolidAt = (ix, iy, iz) => {
      if (ix >= 0 && ix < sx && iy >= 0 && iy < sy && iz >= 0 && iz < sz) {
        return grid[iz * strideZ + iy * strideY + ix] > 0;
      }
      const wx = originX + (ix - 1) * voxelSize;
      const wz = originZ + (iz - 1) * voxelSize;
      const nCol = sampleColumnContext(wx, wz);
      const wy = (collisionOnly ? nCol.macroY : 0) + baseMacroY + (iy - 1) * voxelSize;
      return sampleWorldDensityWithColumn(wx, wy, wz, nCol, includeFineDetails) > 0;
    };

    const bedrockKeep = Math.max(12, voxelSize * 1.1);
    for (let pass = 0; pass < 2; pass++) {
      toCarve.length = 0;
      for (let iz = 0; iz < sz; iz++) {
        const zOff = iz * strideZ;
        const row = iz * sx;
        for (let iy = 1; iy < sy; iy++) {
          const wy = baseMacroY + (iy - 1) * voxelSize;
          const yzOff = zOff + iy * strideY;
          for (let ix = 0; ix < sx; ix++) {
            if (wy <= colFloorY[row + ix] + bedrockKeep) continue;
            const idx = yzOff + ix;
            if (grid[idx] <= 0) continue;

            const xm = isSolidAt(ix - 1, iy, iz) ? 1 : 0;
            const xp = isSolidAt(ix + 1, iy, iz) ? 1 : 0;
            const ym = isSolidAt(ix, iy - 1, iz) ? 1 : 0;
            const yp = isSolidAt(ix, iy + 1, iz) ? 1 : 0;
            const zm = isSolidAt(ix, iy, iz - 1) ? 1 : 0;
            const zp = isSolidAt(ix, iy, iz + 1) ? 1 : 0;

            const thinAxis = (xm === 0 && xp === 0) || (ym === 0 && yp === 0) || (zm === 0 && zp === 0);
            const neighborCount = xm + xp + ym + yp + zm + zp;
            if (thinAxis || neighborCount <= 2) {
              toCarve.push(idx);
            }
          }
        }
      }
      for (let i = 0; i < toCarve.length; i++) {
        grid[toCarve[i]] = -0.45;
      }
    }
  }

  // 3D Connected-Component Grounding Pass (removes floating rocks)
  {
    const visited = _visitedBuf;
    visited.fill(0, 0, totalVoxels);
    const bfsQueue = _bfsBuf;
    let qHead = 0;
    let qTail = 0;

    const bedrockMargin = Math.max(14, voxelSize * 1.15);
    for (let iz = 0; iz < sz; iz++) {
      const zOff = iz * strideZ;
      for (let ix = 0; ix < sx; ix++) {
        const maxBedrockY = colFloorY[iz * sx + ix] + bedrockMargin;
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

    const hasSupportBelow = (wx, wy, wz) => {
      const c = sampleColumnContext(wx, wz);
      const floorY = c.macroY + c.karstFloor + 8;
      for (let y = wy; y >= floorY; y -= 12) {
        if (sampleWorldDensityWithColumn(wx, y, wz, c, false) <= 0) return false;
      }
      return true;
    };

    const minSideAnchorVoxels = 110;
    for (let idx = 0; idx < totalVoxels; idx++) {
      if (grid[idx] <= 0 || visited[idx]) continue;

      if (!includeFineDetails) {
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
          const ax = sumX * invC;
          const ay = sumY * invC;
          const az = sumZ * invC;
          let wy = baseMacroY + (iy - 1 + ay) * voxelSize;
          if (collisionOnly) {
            const m00 = cols[iz * sx + ix].macroY;
            const m10 = cols[iz * sx + (ix + 1)].macroY;
            const m01 = cols[(iz + 1) * sx + ix].macroY;
            const m11 = cols[(iz + 1) * sx + (ix + 1)].macroY;
            const m0 = m00 + (m10 - m00) * ax;
            const m1 = m01 + (m11 - m01) * ax;
            wy += m0 + (m1 - m0) * az;
          }
          vertIndex[cyzOff + ix] = verts.length / 3;
          verts.push(
            originX + (ix - 1 + ax) * voxelSize,
            wy,
            originZ + (iz - 1 + az) * voxelSize
          );
        }
      }
    }
  }

  if (verts.length === 0) return null;

  const positions = [];
  const colors = collisionOnly ? null : [];

  const emitTri = (i0, i1, i2) => {
    const ax = verts[i0 * 3], ay = verts[i0 * 3 + 1], az = verts[i0 * 3 + 2];
    const bx = verts[i1 * 3], by = verts[i1 * 3 + 1], bz = verts[i1 * 3 + 2];
    const cxP = verts[i2 * 3], cyP = verts[i2 * 3 + 1], czP = verts[i2 * 3 + 2];

    positions.push(ax, ay, az, bx, by, bz, cxP, cyP, czP);
    if (collisionOnly) return;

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

    let r, g, b;
    if (nY > 0.55) {
      const f = Math.min(1, yNorm * 1.1 + 0.3);
      r = C_DEEP[0] + (C_FLOOR[0] - C_DEEP[0]) * f;
      g = C_DEEP[1] + (C_FLOOR[1] - C_DEEP[1]) * f;
      b = C_DEEP[2] + (C_FLOOR[2] - C_DEEP[2]) * f;
      if (avgZ > 1500 && avgZ < 6800) {
        r += (C_WARM[0] - r) * 0.52; g += (C_WARM[1] - g) * 0.52; b += (C_WARM[2] - b) * 0.52;
      } else if (avgZ < -4000) {
        r += (C_ASH[0] - r) * 0.55; g += (C_ASH[1] - g) * 0.55; b += (C_ASH[2] - b) * 0.55;
      }
    } else if (nY < -0.35) {
      r = C_UNDER[0]; g = C_UNDER[1]; b = C_UNDER[2];
    } else {
      r = (C_DEEP[0] + (C_WALL[0] - C_DEEP[0]) * yNorm) * strata;
      g = (C_DEEP[1] + (C_WALL[1] - C_DEEP[1]) * yNorm) * strata;
      b = (C_DEEP[2] + (C_WALL[2] - C_DEEP[2]) * yNorm) * strata;
      if (avgZ > 1500 && avgZ < 6800) {
        r += (C_WARM[0] - r) * 0.35; g += (C_WARM[1] - g) * 0.35; b += (C_WARM[2] - b) * 0.35;
      }
    }

    colors.push(r, g, b, r, g, b, r, g, b);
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
  return {
    positions: new Float32Array(positions),
    colors: collisionOnly ? null : new Float32Array(colors),
  };
}
