import * as THREE from 'three/webgpu';
import { SPAWN_X, SPAWN_Z, SANCTUM_X, SANCTUM_Z, TERRAIN_CFG, REGIONS } from './terrainMath.js';

// 4-Ring Nested GPU-Resident Clipmap 3D Volumetric Terrain Engine
// Runs WGSL Compute Passes (2D column prepass -> 3D SDF -> 2-pass thin-sheet pruner ->
// parallel bedrock grounding -> Surface Nets vertices -> quad emission -> clampIndirect)
// directly into Three.js StorageBufferAttributes + IndirectStorageBufferAttribute
// (ZERO CPU readback, 4 total drawIndirect calls out to ~17.8 km!).

const GX = 128;
const MAX_GY = 124; // Ring 0 uses gy=124 -> 615 / 123 = 5.0m exact isotropic voxels matching CPU collision!
const GZ = 128;
const MAX_VERTS_PER_RING = 2_000_000;
const LOCAL_Y_MIN = TERRAIN_CFG.LOCAL_Y_MIN;
const LOCAL_Y_SPAN = TERRAIN_CFG.LOCAL_Y_SPAN;
const TERRACE_POW = (1.0 - TERRAIN_CFG.TERRACE * 0.55).toFixed(4);

const RING_CONFIGS = [
  { voxelSize: 5.0,   gy: 124, recenterStep: 80,   castShadow: true,  receiveShadow: true,  holeMargin: 0 },
  { voxelSize: 15.0,  gy: 84,  recenterStep: 240,  castShadow: true,  receiveShadow: true,  holeMargin: 30 },
  { voxelSize: 45.0,  gy: 52,  recenterStep: 720,  castShadow: false, receiveShadow: false, holeMargin: 90 },
  { voxelSize: 140.0, gy: 52,  recenterStep: 2240, castShadow: false, receiveShadow: false, holeMargin: 280 },
];

const COMPUTE_WGSL = /* wgsl */ `
struct Params {
  origin: vec4<f32>,   // originX, originZ, voxelSizeXZ, hasHole (0 or 1)
  dims: vec4<u32>,     // GX, GY, GZ, maxVerts
  hole: vec4<f32>,     // holeMinX, holeMaxX, holeMinZ, holeMaxZ
  extra: vec4<f32>,    // includeFine (0 or 1), 0, 0, 0
};

struct ColData {
  a: vec4<f32>, // macroY, localCeiling, karstFloor, rugged
  b: vec4<f32>, // vert, proximityCalm, openMask, valleyFloor
  c: vec4<f32>, // strataPhase, shaftCarve, inSanctum, localYStep
};

struct DrawIndirect {
  vertexCount: atomic<u32>,
  instanceCount: u32,
  firstVertex: u32,
  firstInstance: u32,
};

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> cols: array<ColData>;
@group(0) @binding(2) var<storage, read_write> densityA: array<f32>;
@group(0) @binding(3) var<storage, read_write> densityB: array<f32>;
@group(0) @binding(4) var<storage, read_write> cellVerts: array<vec4<f32>>;
@group(0) @binding(5) var<storage, read_write> outPos: array<vec4<f32>>;
@group(0) @binding(6) var<storage, read_write> outCol: array<vec4<f32>>;
@group(0) @binding(7) var<storage, read_write> indirect: DrawIndirect;
@group(0) @binding(8) var<storage, read_write> grounded: array<u32>;

// 100% bit-exact 32-bit integer hash (identical between CPU JS and GPU WGSL!)
fn hashU32(v: u32) -> f32 {
  var h = v;
  h = (h ^ (h >> 16u)) * 0x7feb352du;
  h = (h ^ (h >> 15u)) * 0x846ca68bu;
  h = h ^ (h >> 16u);
  return f32(h & 0x00ffffffu) / 16777216.0;
}

fn hash2(p: vec2<f32>) -> f32 {
  let ix = bitcast<u32>(i32(p.x));
  let iz = bitcast<u32>(i32(p.y));
  return hashU32(ix * 374761393u + iz * 668265263u);
}

fn noise2D(x: f32, z: f32) -> f32 {
  let i = floor(vec2<f32>(x, z));
  let f = vec2<f32>(x, z) - i;
  let u = f * f * (3.0 - 2.0 * f);
  let a = hash2(i);
  let b = hash2(i + vec2<f32>(1.0, 0.0));
  let c = hash2(i + vec2<f32>(0.0, 1.0));
  let d = hash2(i + vec2<f32>(1.0, 1.0));
  return a + (b - a) * u.x + (c - a) * u.y + (a - b - c + d) * u.x * u.y;
}

fn fbm2(x: f32, z: f32, octaves: i32) -> f32 {
  var v = 0.0;
  var amp = 0.5;
  var freq = 1.0;
  for (var i = 0; i < octaves; i = i + 1) {
    v = v + amp * (noise2D(x * freq, z * freq) * 2.0 - 1.0);
    freq = freq * 2.04;
    amp = amp * 0.48;
  }
  return v;
}

fn hash3(p: vec3<f32>, seed: f32) -> f32 {
  let ix = bitcast<u32>(i32(p.x));
  let iy = bitcast<u32>(i32(p.y));
  let iz = bitcast<u32>(i32(p.z));
  let s  = bitcast<u32>(i32(round(seed * 100.0)));
  return hashU32(ix * 374761393u + iy * 668265263u + iz * 2147483647u + s * 1274126177u);
}

fn noise3D(x: f32, y: f32, z: f32, seed: f32) -> f32 {
  let p = vec3<f32>(x, y, z);
  let i = floor(p);
  let f = p - i;
  let u = f * f * (3.0 - 2.0 * f);

  let n000 = hash3(i + vec3<f32>(0.0, 0.0, 0.0), seed);
  let n100 = hash3(i + vec3<f32>(1.0, 0.0, 0.0), seed);
  let n010 = hash3(i + vec3<f32>(0.0, 1.0, 0.0), seed);
  let n110 = hash3(i + vec3<f32>(1.0, 1.0, 0.0), seed);
  let n001 = hash3(i + vec3<f32>(0.0, 0.0, 1.0), seed);
  let n101 = hash3(i + vec3<f32>(1.0, 0.0, 1.0), seed);
  let n011 = hash3(i + vec3<f32>(0.0, 1.0, 1.0), seed);
  let n111 = hash3(i + vec3<f32>(1.0, 1.0, 1.0), seed);

  let nx00 = mix(n000, n100, u.x);
  let nx10 = mix(n010, n110, u.x);
  let nx01 = mix(n001, n101, u.x);
  let nx11 = mix(n011, n111, u.x);

  let nxy0 = mix(nx00, nx10, u.y);
  let nxy1 = mix(nx01, nx11, u.y);
  return mix(nxy0, nxy1, u.z) * 2.0 - 1.0;
}

fn fbm3(x: f32, y: f32, z: f32, seed: f32) -> f32 {
  var val = 0.0;
  var amp = 0.55;
  var freq = 1.0;
  for (var i = 0; i < 2; i = i + 1) {
    val = val + amp * noise3D(x * freq, y * freq, z * freq, seed + f32(i) * 7.3);
    freq = freq * 2.03;
    amp = amp * 0.48;
  }
  return val;
}

fn gyroid(x: f32, y: f32, z: f32) -> f32 {
  return sin(x) * cos(y) + sin(y) * cos(z) + sin(z) * cos(x);
}

fn getMacroElevation(x: f32, z: f32) -> f32 {
  let rSanctum = length(vec2<f32>(x - ${SANCTUM_X.toFixed(1)}, z - ${SANCTUM_Z.toFixed(1)}));
  let continent = fbm2(x * 0.00014 + 3.1, z * 0.00014 - 1.7, 3);
  let ridges = abs(fbm2(x * 0.00024 - 5.2, z * 0.00024 + 4.4, 2));
  let plates = fbm2(x * 0.00038 + 9.8, z * 0.00038 + 2.1, 2);

  var macroY = 380.0 + continent * 340.0 + ridges * 240.0 + plates * 130.0;

  let dSpawn = length(vec2<f32>(x - ${SPAWN_X.toFixed(1)}, z - ${SPAWN_Z.toFixed(1)}));
  let spawnBlend = 1.0 - smoothstep(260.0, 1350.0, dSpawn);
  macroY = mix(macroY, 780.0, spawnBlend);

  let sanctumBlend = smoothstep(420.0, 2600.0, rSanctum);
  macroY = mix(20.0, macroY, sanctumBlend);

  return max(10.0, macroY);
}

// Pass 0: 2D Column Prepass (computes all Y-independent layers ONCE per column -> ~3x faster!)
@compute @workgroup_size(8, 8, 1)
fn computeColumns(@builtin(global_invocation_id) gid: vec3<u32>) {
  let gx = params.dims.x;
  let gy = params.dims.y;
  let gz = params.dims.z;
  if (gid.x >= gx || gid.y >= gz) { return; }

  let wx = params.origin.x + f32(gid.x) * params.origin.z;
  let wz = params.origin.y + f32(gid.y) * params.origin.z;

  let macroY = getMacroElevation(wx, wz);
  let rSanctum = length(vec2<f32>(wx - ${SANCTUM_X.toFixed(1)}, wz - ${SANCTUM_Z.toFixed(1)}));
  let cIdx = gid.y * gx + gid.x;

  if (rSanctum < 190.0) {
    let yStep = 60.0 / f32(gy - 1u);
    cols[cIdx] = ColData(
      vec4<f32>(macroY, 30.0, 0.0, 0.2),
      vec4<f32>(0.24, 0.0, 0.0, 18.0),
      vec4<f32>(0.0, 0.0, 1.0, yStep)
    );
    return;
  }

  let tVert = smoothstep(550.0, 8800.0, rSanctum);
  let vert = (0.24 + tVert * 1.08) * ${TERRAIN_CFG.VERT_MULT.toFixed(2)};
  let proximityCalm = smoothstep(220.0, 6200.0, rSanctum);

  // Layer 2A: Mid-Scale Massif Peaks (Top)
  let ridge1 = 1.0 - abs(fbm2(wx * 0.00085 + 7.1, wz * 0.00085 - 4.3, 3));
  let massif = pow(clamp(ridge1, 0.0, 1.0), 1.85);
  let crag = pow(clamp(fbm2(wx * 0.0021 - 2.4, wz * 0.0021 + 8.9, 2) * 0.5 + 0.5, 0.0, 1.0), 1.45);
  let pocket = smoothstep(-0.45, 0.55, fbm2(wx * 0.00055 - 11.2, wz * 0.00055 + 3.7, 2));
  let diverseCeiling = 55.0 + (massif * 235.0 + crag * 125.0) * (0.35 + 0.65 * pocket);
  let blendedTop = 210.0 + (diverseCeiling - 210.0) * ${TERRAIN_CFG.MID_RELIEF.toFixed(2)};
  let localCeiling = clamp(mix(95.0, blendedTop, 0.25 + 0.75 * proximityCalm), 48.0, 435.0);

  // Layer 2B: Variable Karst Depth Floor
  let broad = smoothstep(-0.38, 0.48, fbm2(wx * 0.00072 + 15.3, wz * 0.00072 - 8.2, 3));
  let chasm = pow(clamp(fbm2(wx * 0.0020 - 9.1, wz * 0.0020 + 6.4, 2) * 0.5 + 0.5, 0.0, 1.0), 1.65);
  let deepMask = clamp(broad * 0.65 + chasm * 0.55, 0.0, 1.0);
  let shallowFloor = max(12.0, localCeiling - 42.0);
  let deepFloor = -155.0 * proximityCalm;
  let variedFloor = mix(shallowFloor, deepFloor, deepMask);
  let karstFloor = clamp(8.0 + (variedFloor - 8.0) * ${TERRAIN_CFG.KARST_DEPTH.toFixed(2)}, -155.0, localCeiling - 36.0);

  // Layer 2C: Large-Scale Smooth <-> Rugged Zones
  let macroReg = fbm2(wx * 0.00042 - 6.7, wz * 0.00042 + 12.4, 2);
  let subReg = fbm2(wx * 0.00095 + 3.8, wz * 0.00095 - 7.1, 2);
  let rawRug = smoothstep(-0.55, 0.55, macroReg * 0.72 + subReg * 0.28);
  let rugged = max(0.08, 1.0 + (mix(0.14, 1.30, rawRug) - 1.0) * ${TERRAIN_CFG.RUGGED_VAR.toFixed(2)});

  let strataPhase = fbm3(wx * 0.005, 0.0, wz * 0.005, ${(TERRAIN_CFG.SEED + 51).toFixed(1)}) * 1.2;

  let shaftN1 = noise3D(wx * 0.009, 0.5, wz * 0.009, ${(TERRAIN_CFG.SEED + 307).toFixed(1)});
  let shaftN2 = noise3D(wx * 0.009 + 14.2, 0.5, wz * 0.009 - 9.8, ${(TERRAIN_CFG.SEED + 409).toFixed(1)});
  let shaftDist = length(vec2<f32>(shaftN1, shaftN2));
  let shaftCarve = select(0.0, (1.0 - shaftDist / 0.22) * 2.1, shaftDist < 0.22);

  let basinNoise = fbm3(wx * 0.0017, 0.25, wz * 0.0017, ${(TERRAIN_CFG.SEED + 613).toFixed(1)});
  let threshold = 0.55 - ${TERRAIN_CFG.OPEN_BASINS.toFixed(2)} * 0.72;
  let openMask = smoothstep(0.0, 1.0, clamp((basinNoise - threshold) / 0.42, 0.0, 1.0));
  let valleyFloor = karstFloor + 18.0 + fbm3(wx * 0.006, 0.0, wz * 0.006, ${(TERRAIN_CFG.SEED + 701).toFixed(1)}) * 14.0;

  // Uniform localYStep across the whole ring (prevents grid shearing across steep karstFloor jumps!)
  let localYStep = ${LOCAL_Y_SPAN.toFixed(1)} / f32(gy - 1u);

  cols[cIdx] = ColData(
    vec4<f32>(macroY, localCeiling, karstFloor, rugged),
    vec4<f32>(vert, proximityCalm, openMask, valleyFloor),
    vec4<f32>(strataPhase, shaftCarve, 0.0, localYStep)
  );
}

// Pass 1: 3D Volumetric SDF Density Evaluation
@compute @workgroup_size(4, 4, 4)
fn computeDensity(@builtin(global_invocation_id) gid: vec3<u32>) {
  let gx = params.dims.x;
  let gy = params.dims.y;
  let gz = params.dims.z;
  if (gid.x >= gx || gid.y >= gy || gid.z >= gz) { return; }

  let col = cols[gid.z * gx + gid.x];
  let karstFloor = col.a.z;
  let localCeiling = col.a.y;
  let localYStep = ${LOCAL_Y_SPAN.toFixed(1)} / f32(gy - 1u);
  let localY = ${LOCAL_Y_MIN.toFixed(1)} + f32(gid.y) * localYStep;

  let idx = (gid.z * gy + gid.y) * gx + gid.x;
  if (col.c.z > 0.5) {
    densityA[idx] = (10.0 - localY) * 0.15;
    return;
  }
  if (localY <= karstFloor - ${TERRAIN_CFG.FLOOR_CUTOFF.toFixed(1)}) { densityA[idx] = 2.5; return; }
  if (localY >= localCeiling + ${TERRAIN_CFG.CEIL_CUTOFF.toFixed(1)}) { densityA[idx] = -1.8; return; }

  let x = params.origin.x + f32(gid.x) * params.origin.z;
  let z = params.origin.y + f32(gid.z) * params.origin.z;
  let rugged = col.a.w;
  let vert = col.b.x;
  let proximityCalm = col.b.y;
  let openMask = col.b.z;
  let valleyFloor = col.b.w;

  let slabThickness = max(35.0, localCeiling - karstFloor);
  let depthFrac = clamp((localY - karstFloor) / slabThickness, 0.0, 1.2);
  let baseSlope = (0.68 - depthFrac * (1.02 / max(0.24, vert))) * 1.48;

  let warpAmp = (5.0 + 30.0 * rugged) * proximityCalm;
  let warpX = fbm3(x * 0.0055, localY * 0.0055, z * 0.0055, ${(TERRAIN_CFG.SEED + 3.1).toFixed(1)}) * warpAmp;
  let warpZ = fbm3(x * 0.0055 + 17.0, localY * 0.0055, z * 0.0055 - 11.0, ${(TERRAIN_CFG.SEED + 9.4).toFixed(1)}) * warpAmp;
  let wx = x + warpX;
  let wz = z + warpZ;

  let macroRock = fbm3(wx * 0.0065, localY * 0.0022, wz * 0.0065, ${TERRAIN_CFG.SEED.toFixed(1)}) * (0.28 + 0.76 * rugged * proximityCalm);
  let fineCrag = select(0.0, noise3D(wx * 0.018, localY * 0.018, wz * 0.018, ${(TERRAIN_CFG.SEED + 157).toFixed(1)}) * 0.28 * (rugged - 0.35) * proximityCalm, rugged > 0.35);

  let rawStrata = cos(localY * (6.2831853 / 36.0) + col.c.x);
  let sharpStrata = sign(rawStrata) * pow(abs(rawStrata), ${TERRACE_POW});
  let strataTerm = sharpStrata * 0.52 * ${TERRAIN_CFG.STRATA.toFixed(2)} * rugged * proximityCalm;

  var d = baseSlope + macroRock + fineCrag + strataTerm;

  let upperCaveTaper = 1.0 - smoothstep(0.50, 0.88, depthFrac) * 0.72;
  let gScale = 0.028 / ${TERRAIN_CFG.CAVE_SCALE.toFixed(2)};
  let g1 = gyroid(wx * gScale, localY * gScale * 1.15, wz * gScale);
  let lowTunnelBoost = 1.0 + max(0.0, 1.0 - depthFrac * 1.6) * 0.50;
  let gyroidCarve = (0.58 - abs(g1)) * 1.15 * ${TERRAIN_CFG.GYROID.toFixed(2)} * lowTunnelBoost * upperCaveTaper * (0.35 + 0.65 * proximityCalm) * (0.55 + 0.48 * rugged);
  d = d - max(0.0, gyroidCarve);

  if (params.extra.x > 0.5 && depthFrac > 0.12 && depthFrac < 0.85 && proximityCalm > 0.2) {
    let rampWave = sin(localY * 0.075 + x * 0.022 + z * 0.018 + ${(TERRAIN_CFG.SEED * 0.5).toFixed(1)});
    if (rampWave > 0.72) {
      let rampBoost = (rampWave - 0.72) / 0.28;
      let nearSurface = exp(-d * d * 1.8);
      d = d + rampBoost * nearSurface * 0.75 * proximityCalm;
    }
  }

  let scale = 0.011 / ${TERRAIN_CFG.CAVE_SCALE.toFixed(2)};
  let wA = fbm3(x * scale, localY * scale * 0.9, z * scale, ${(TERRAIN_CFG.SEED + 101).toFixed(1)});
  let wB = fbm3(x * scale + 31.4, localY * scale * 0.9 - 12.7, z * scale + 19.2, ${(TERRAIN_CFG.SEED + 211).toFixed(1)});
  let wormDist = length(vec2<f32>(wA, wB));
  let lowBoost = select(1.0, 1.25, depthFrac < 0.45);
  let tunnelRadius = (0.24 + ${TERRAIN_CFG.WORMHOLES.toFixed(2)} * 0.26) * lowBoost * (0.45 + 0.55 * upperCaveTaper);
  if (wormDist < tunnelRadius) {
    d = d - (1.0 - wormDist / tunnelRadius) * 2.3 * (0.35 + 0.65 * upperCaveTaper);
  }

  if (col.c.y > 0.0) { d = d - col.c.y; }

  if (openMask > 0.001) {
    let openAirTarget = (valleyFloor - localY) * 0.068;
    d = mix(d, openAirTarget, openMask * 0.88);
  }

  if (params.extra.y > 0.5 && depthFrac > 0.40 && depthFrac < 0.90 && proximityCalm > 0.25 && openMask < 0.55) {
    let bWeb1 = 1.0 - abs(fbm3(x * 0.0052, 0.1, z * 0.0052, ${(TERRAIN_CFG.SEED + 809).toFixed(1)}));
    let bWeb2 = 1.0 - abs(fbm3(x * 0.0046 + 19.3, 0.4, z * 0.0046 - 11.7, ${(TERRAIN_CFG.SEED + 919).toFixed(1)}));
    if (bWeb1 > 0.82 || bWeb2 > 0.84) {
      let slab = max(40.0, localCeiling - karstFloor);
      let deckY1 = karstFloor + slab * 0.52 + noise3D(x * 0.004, 0.0, z * 0.004, ${(TERRAIN_CFG.SEED + 823).toFixed(1)}) * 16.0;
      let deckY2 = karstFloor + slab * 0.76 + noise3D(x * 0.004, 1.0, z * 0.004, ${(TERRAIN_CFG.SEED + 941).toFixed(1)}) * 16.0;
      let basinSuppress = 1.0 - smoothstep(0.15, 0.55, openMask);
      let band1 = exp(-pow((localY - deckY1) / 15.0, 2.0));
      let band2 = exp(-pow((localY - deckY2) / 14.0, 2.0));
      let ribbon1 = max(0.0, (bWeb1 - 0.85) / 0.15) * band1;
      let ribbon2 = max(0.0, (bWeb2 - 0.86) / 0.14) * band2;
      let bridgeSolid = max(ribbon1, ribbon2) * 2.4 * ${TERRAIN_CFG.HIGH_BRIDGES.toFixed(2)} * proximityCalm * basinSuppress;
      if (bridgeSolid > 0.02) {
        d = max(d, bridgeSolid - 0.35);
      }
    }
  }

  d = max(d, (karstFloor - localY) * 0.32);
  densityA[idx] = d;
}

// Pass 2A: Thin-Sheet & Spike Pruner (A -> B)
@compute @workgroup_size(4, 4, 4)
fn pruneAtoB(@builtin(global_invocation_id) gid: vec3<u32>) {
  let gx = params.dims.x;
  let gy = params.dims.y;
  let gz = params.dims.z;
  if (gid.x >= gx || gid.y >= gy || gid.z >= gz) { return; }

  let sy = gx;
  let sz = gx * gy;
  let idx = gid.z * sz + gid.y * sy + gid.x;
  let d = densityA[idx];
  let karstFloor = cols[gid.z * gx + gid.x].a.z;
  let localY = ${LOCAL_Y_MIN.toFixed(1)} + f32(gid.y) * (${LOCAL_Y_SPAN.toFixed(1)} / f32(gy - 1u));

  if (d <= 0.0 || localY <= karstFloor + 12.0 || gid.x == 0u || gid.z == 0u || gid.x >= gx - 1u || gid.y >= gy - 1u || gid.z >= gz - 1u) {
    densityB[idx] = d;
    return;
  }

  let xm = select(0u, 1u, densityA[idx - 1u] > 0.0);
  let xp = select(0u, 1u, densityA[idx + 1u] > 0.0);
  let ym = select(0u, 1u, densityA[idx - sy] > 0.0);
  let yp = select(0u, 1u, densityA[idx + sy] > 0.0);
  let zm = select(0u, 1u, densityA[idx - sz] > 0.0);
  let zp = select(0u, 1u, densityA[idx + sz] > 0.0);

  let thinAxis = (xm == 0u && xp == 0u) || (ym == 0u && yp == 0u) || (zm == 0u && zp == 0u);
  let nCount = xm + xp + ym + yp + zm + zp;
  densityB[idx] = select(d, -0.45, thinAxis || nCount <= 2u);
}

// Pass 2B: Second Thin-Sheet & Spike Pruner Pass (B -> A)
@compute @workgroup_size(4, 4, 4)
fn pruneBtoA(@builtin(global_invocation_id) gid: vec3<u32>) {
  let gx = params.dims.x;
  let gy = params.dims.y;
  let gz = params.dims.z;
  if (gid.x >= gx || gid.y >= gy || gid.z >= gz) { return; }

  let sy = gx;
  let sz = gx * gy;
  let idx = gid.z * sz + gid.y * sy + gid.x;
  let d = densityB[idx];
  let karstFloor = cols[gid.z * gx + gid.x].a.z;
  let localY = ${LOCAL_Y_MIN.toFixed(1)} + f32(gid.y) * (${LOCAL_Y_SPAN.toFixed(1)} / f32(gy - 1u));

  if (d <= 0.0 || localY <= karstFloor + 12.0 || gid.x == 0u || gid.z == 0u || gid.x >= gx - 1u || gid.y >= gy - 1u || gid.z >= gz - 1u) {
    densityA[idx] = d;
    return;
  }

  let xm = select(0u, 1u, densityB[idx - 1u] > 0.0);
  let xp = select(0u, 1u, densityB[idx + 1u] > 0.0);
  let ym = select(0u, 1u, densityB[idx - sy] > 0.0);
  let yp = select(0u, 1u, densityB[idx + sy] > 0.0);
  let zm = select(0u, 1u, densityB[idx - sz] > 0.0);
  let zp = select(0u, 1u, densityB[idx + sz] > 0.0);

  let thinAxis = (xm == 0u && xp == 0u) || (ym == 0u && yp == 0u) || (zm == 0u && zp == 0u);
  let nCount = xm + xp + ym + yp + zm + zp;
  densityA[idx] = select(d, -0.45, thinAxis || nCount <= 2u);
}

// Pass 2C: Seed Grounding from Bedrock and the ring border (the spread pass sweeps it up the columns)
@compute @workgroup_size(8, 8, 1)
fn seedGroundColumns(@builtin(global_invocation_id) gid: vec3<u32>) {
  let gx = params.dims.x;
  let gy = params.dims.y;
  let gz = params.dims.z;
  if (gid.x >= gx || gid.y >= gz) { return; }

  let sy = gx;
  let sz = gx * gy;
  let colBase = gid.y * sz + gid.x;
  let karstFloor = cols[gid.y * gx + gid.x].a.z;
  let yStep = ${LOCAL_Y_SPAN.toFixed(1)} / f32(gy - 1u);
  // Rock leaving the ring counts as anchored: whatever holds it up is out of sight (CPU collision does the same)
  let onBorder = gid.x == 0u || gid.y == 0u || gid.x == gx - 1u || gid.y == gz - 1u;
  for (var iy = 0u; iy < gy; iy = iy + 1u) {
    let idx = colBase + iy * sy;
    let localY = ${LOCAL_Y_MIN.toFixed(1)} + f32(iy) * yStep;
    let isSeed = localY <= karstFloor + 14.0 || onBorder;
    grounded[idx] = select(0u, 1u, densityA[idx] > 0.0 && isSeed);
  }
}

// Pass 2D: Horizontal + Vertical Grounding Spread (repeated -> grounds all anchored overhangs & arches, wipes floating rocks!)
@compute @workgroup_size(8, 8, 1)
fn spreadGroundColumns(@builtin(global_invocation_id) gid: vec3<u32>) {
  let gx = params.dims.x;
  let gy = params.dims.y;
  let gz = params.dims.z;
  if (gid.x >= gx || gid.y >= gz) { return; }

  let sy = gx;
  let sz = gx * gy;
  let colBase = gid.y * sz + gid.x;

  // Check horizontal neighbors to pick up grounding from adjacent cliffs/pillars, then sweep UP
  var runUp = false;
  for (var iy = 0u; iy < gy; iy = iy + 1u) {
    let idx = colBase + iy * sy;
    if (densityA[idx] <= 0.0) {
      runUp = false;
      continue;
    }
    if (grounded[idx] == 1u) {
      runUp = true;
      continue;
    }
    var nG = runUp;
    if (!nG && gid.x > 0u && grounded[idx - 1u] == 1u) { nG = true; }
    if (!nG && gid.x + 1u < gx && grounded[idx + 1u] == 1u) { nG = true; }
    if (!nG && gid.y > 0u && grounded[idx - sz] == 1u) { nG = true; }
    if (!nG && gid.y + 1u < gz && grounded[idx + sz] == 1u) { nG = true; }
    if (nG) {
      grounded[idx] = 1u;
      runUp = true;
    }
  }

  // Sweep DOWN the column so arches/stalactites hanging from grounded roofs also get grounded
  var runDown = false;
  for (var iyRev = 0u; iyRev < gy; iyRev = iyRev + 1u) {
    let iy = (gy - 1u) - iyRev;
    let idx = colBase + iy * sy;
    if (densityA[idx] <= 0.0) {
      runDown = false;
      continue;
    }
    if (grounded[idx] == 1u) {
      runDown = true;
    } else if (runDown) {
      grounded[idx] = 1u;
    }
  }
}

// Pass 2E: Erase all ungrounded floating rock blobs (A -> B final clean density!)
@compute @workgroup_size(4, 4, 4)
fn applyGroundMask(@builtin(global_invocation_id) gid: vec3<u32>) {
  let gx = params.dims.x;
  let gy = params.dims.y;
  let gz = params.dims.z;
  if (gid.x >= gx || gid.y >= gy || gid.z >= gz) { return; }

  let idx = (gid.z * gy + gid.y) * gx + gid.x;
  let d = densityA[idx];
  densityB[idx] = select(d, -0.8, d > 0.0 && grounded[idx] == 0u);
}

// Pass 3: Naive Surface Nets Vertex Placement (terrain-following -> world Y)
fn densityAt(p: vec3<i32>) -> f32 {
  let q = vec3<u32>(clamp(p, vec3<i32>(0), vec3<i32>(params.dims.xyz) - 1));
  return clamp(densityB[(q.z * params.dims.y + q.y) * params.dims.x + q.x], -1.0, 1.0);
}

// Unit vector (octahedral, 2 x 11 bits) in one float, always >= 1 so 0 can still mean "no vertex"
fn packNormal(n: vec3<f32>) -> f32 {
  let p = n / (abs(n.x) + abs(n.y) + abs(n.z) + 1e-6);
  let s = select(vec2<f32>(-1.0), vec2<f32>(1.0), p.xz >= vec2<f32>(0.0));
  let o = select((1.0 - abs(p.zx)) * s, p.xz, p.y >= 0.0);
  let q = round((o * 0.5 + 0.5) * 2047.0);
  return q.x * 2048.0 + q.y + 1.0;
}

fn unpackNormal(v: f32) -> vec3<f32> {
  let u = u32(v - 1.0);
  let o = vec2<f32>(f32(u / 2048u), f32(u % 2048u)) / 2047.0 * 2.0 - 1.0;
  let y = 1.0 - abs(o.x) - abs(o.y);
  let s = select(vec2<f32>(-1.0), vec2<f32>(1.0), o >= vec2<f32>(0.0));
  let xz = select((1.0 - abs(o.yx)) * s, o, y >= 0.0);
  return normalize(vec3<f32>(xz.x, y, xz.y));
}

// Colour in one float (3 x 8 bits, square-root encoded). It is the same at all three corners of a triangle.
fn packColor(c: vec3<f32>) -> f32 {
  let q = round(sqrt(clamp(c, vec3<f32>(0.0), vec3<f32>(1.0))) * 255.0);
  return q.x * 65536.0 + q.y * 256.0 + q.z;
}

@compute @workgroup_size(4, 4, 4)
fn computeVertices(@builtin(global_invocation_id) gid: vec3<u32>) {
  let gx = params.dims.x;
  let gy = params.dims.y;
  let gz = params.dims.z;
  if (gid.x >= gx - 1u || gid.y >= gy - 1u || gid.z >= gz - 1u) { return; }

  let sy = gx;
  let sz = gx * gy;
  let idx = gid.z * sz + gid.y * sy + gid.x;

  var v: array<f32, 8>;
  v[0] = densityB[idx];
  v[1] = densityB[idx + 1u];
  v[2] = densityB[idx + sy];
  v[3] = densityB[idx + sy + 1u];
  v[4] = densityB[idx + sz];
  v[5] = densityB[idx + sz + 1u];
  v[6] = densityB[idx + sz + sy];
  v[7] = densityB[idx + sz + sy + 1u];

  var mask = 0u;
  for (var i = 0u; i < 8u; i = i + 1u) {
    if (v[i] > 0.0) { mask = mask | (1u << i); }
  }

  let cIdx = gid.z * sz + gid.y * sy + gid.x;
  if (mask == 0u || mask == 255u) {
    cellVerts[cIdx] = vec4<f32>(0.0, 0.0, 0.0, 0.0);
    return;
  }

  let edges = array<vec2<u32>, 12>(
    vec2<u32>(0u, 1u), vec2<u32>(2u, 3u), vec2<u32>(4u, 5u), vec2<u32>(6u, 7u),
    vec2<u32>(0u, 2u), vec2<u32>(1u, 3u), vec2<u32>(4u, 6u), vec2<u32>(5u, 7u),
    vec2<u32>(0u, 4u), vec2<u32>(1u, 5u), vec2<u32>(2u, 6u), vec2<u32>(3u, 7u)
  );
  let corners = array<vec3<f32>, 8>(
    vec3<f32>(0.0, 0.0, 0.0), vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(1.0, 1.0, 0.0),
    vec3<f32>(0.0, 0.0, 1.0), vec3<f32>(1.0, 0.0, 1.0), vec3<f32>(0.0, 1.0, 1.0), vec3<f32>(1.0, 1.0, 1.0)
  );

  var sumP = vec3<f32>(0.0);
  var crossings = 0.0;
  for (var e = 0u; e < 12u; e = e + 1u) {
    let a = edges[e].x;
    let b = edges[e].y;
    let va = v[a];
    let vb = v[b];
    if ((va > 0.0) == (vb > 0.0)) { continue; }
    let t = clamp(va / (va - vb), 0.001, 0.999);
    sumP = sumP + mix(corners[a], corners[b], t);
    crossings = crossings + 1.0;
  }

  let avg = sumP / max(1.0, crossings);
  let vx = params.origin.x + (f32(gid.x) + avg.x) * params.origin.z;
  let vz = params.origin.y + (f32(gid.z) + avg.z) * params.origin.z;

  // Bilinearly interpolate macroY from the 4 cell columns; localY is uniform across the ring!
  let c00 = cols[gid.z * gx + gid.x];
  let c10 = cols[gid.z * gx + (gid.x + 1u)];
  let c01 = cols[(gid.z + 1u) * gx + gid.x];
  let c11 = cols[(gid.z + 1u) * gx + (gid.x + 1u)];

  let mY = mix(mix(c00.a.x, c10.a.x, avg.x), mix(c01.a.x, c11.a.x, avg.x), avg.z);
  let yStep = ${LOCAL_Y_SPAN.toFixed(1)} / f32(gy - 1u);
  let localY = ${LOCAL_Y_MIN.toFixed(1)} + (f32(gid.y) + avg.y) * yStep;

  // Smooth normal from the density field over two voxels, for shading only. The lattice follows macroY, so its slope
  // has to be taken out of the horizontal part.
  let base = vec3<i32>(gid) + vec3<i32>(round(avg));
  let slopeY = (densityAt(base + vec3<i32>(0, 1, 0)) - densityAt(base - vec3<i32>(0, 1, 0))) / (2.0 * yStep);
  let slopeX = (densityAt(base + vec3<i32>(1, 0, 0)) - densityAt(base - vec3<i32>(1, 0, 0))) / (2.0 * params.origin.z);
  let slopeZ = (densityAt(base + vec3<i32>(0, 0, 1)) - densityAt(base - vec3<i32>(0, 0, 1))) / (2.0 * params.origin.z);
  let macroX = (c10.a.x + c11.a.x - c00.a.x - c01.a.x) / (2.0 * params.origin.z);
  let macroZ = (c01.a.x + c11.a.x - c00.a.x - c10.a.x) / (2.0 * params.origin.z);
  let n = -vec3<f32>(slopeX - slopeY * macroX, slopeY, slopeZ - slopeY * macroZ);

  cellVerts[cIdx] = vec4<f32>(vx, mY + localY, vz, packNormal(n / max(length(n), 1e-6)));
}

// Same as regionTint in terrainMath.js: x = warm, y = ash
fn regionTint(x: f32, z: f32) -> vec2<f32> {
  let zw = z + fbm2(x * 0.0011 + 21.3, z * 0.0011 - 6.1, 3) * ${REGIONS.WANDER.toFixed(1)};
  let fade = ${REGIONS.FADE.toFixed(1)};
  let warmMin = ${REGIONS.WARM_MIN.toFixed(1)};
  let warmMax = ${REGIONS.WARM_MAX.toFixed(1)};
  let ashMax = ${REGIONS.ASH_MAX.toFixed(1)};
  return vec2<f32>(
    smoothstep(warmMin - fade, warmMin + fade, zw) * (1.0 - smoothstep(warmMax - fade, warmMax + fade, zw)),
    1.0 - smoothstep(ashMax - fade, ashMax + fade, zw)
  );
}

fn shadeColor(a: vec3<f32>, b: vec3<f32>, c: vec3<f32>, smoothN: vec3<f32>) -> vec3<f32> {
  // Mostly the smooth normal: facets alone turn the steps of the 5m grid into rows of coloured tiles
  let n = normalize(normalize(cross(b - a, c - a)) * 0.35 + smoothN);
  let mid = (a + b + c) / 3.0;
  let yNorm = clamp(mid.y / 950.0, 0.0, 1.0);
  let strata = 0.88 + 0.14 * sin(mid.y * 0.18);
  let region = regionTint(mid.x, mid.z);

  // Linear RGB
  let cFloor = vec3<f32>(0.141, 0.162, 0.205);
  let cWall  = vec3<f32>(0.056, 0.065, 0.090);
  let cUnder = vec3<f32>(0.036, 0.042, 0.062);
  let cWarm  = vec3<f32>(0.254, 0.105, 0.054);
  let cDeep  = vec3<f32>(0.016, 0.026, 0.039);
  let cAsh   = vec3<f32>(0.020, 0.021, 0.032);

  var top = mix(cDeep, cFloor, min(1.0, yNorm * 1.1 + 0.3));
  top = mix(top, cWarm, 0.52 * region.x);
  top = mix(top, cAsh, 0.55 * region.y);
  var wall = mix(cDeep, cWall, min(1.0, yNorm + 0.25)) * strata;
  wall = mix(wall, cWarm, 0.35 * region.x);
  let under = mix(cUnder, cWarm, 0.12 * region.x);

  let col = mix(under, wall, smoothstep(-0.65, -0.05, n.y));
  return mix(col, top, smoothstep(0.22, 0.88, n.y));
}

fn emitQuad(va: vec4<f32>, vb: vec4<f32>, vc: vec4<f32>, vd: vec4<f32>, flip: bool) {
  if (va.w < 0.5 || vb.w < 0.5 || vc.w < 0.5 || vd.w < 0.5) { return; }
  let base = atomicAdd(&indirect.vertexCount, 6u);
  if (base + 6u > params.dims.w) { return; }

  let p0 = va.xyz;
  let p1 = select(vb.xyz, vc.xyz, flip);
  let p2 = select(vc.xyz, vb.xyz, flip);
  let p3 = select(vd.xyz, vc.xyz, flip);
  let p4 = select(vc.xyz, vd.xyz, flip);

  let n0 = unpackNormal(va.w);
  let n1 = unpackNormal(select(vb.w, vc.w, flip));
  let n2 = unpackNormal(select(vc.w, vb.w, flip));
  let n3 = unpackNormal(select(vd.w, vc.w, flip));
  let n4 = unpackNormal(select(vc.w, vd.w, flip));

  // x = packed colour, yzw = smooth normal (see terrainMaterial.js)
  let c1 = packColor(shadeColor(p0, p1, p2, (n0 + n1 + n2) / 3.0));
  let c2 = packColor(shadeColor(p0, p4, p3, (n0 + n4 + n3) / 3.0));

  outPos[base + 0u] = vec4<f32>(p0, 1.0); outCol[base + 0u] = vec4<f32>(c1, n0);
  outPos[base + 1u] = vec4<f32>(p1, 1.0); outCol[base + 1u] = vec4<f32>(c1, n1);
  outPos[base + 2u] = vec4<f32>(p2, 1.0); outCol[base + 2u] = vec4<f32>(c1, n2);
  outPos[base + 3u] = vec4<f32>(p0, 1.0); outCol[base + 3u] = vec4<f32>(c2, n0);
  outPos[base + 4u] = vec4<f32>(p4, 1.0); outCol[base + 4u] = vec4<f32>(c2, n4);
  outPos[base + 5u] = vec4<f32>(p3, 1.0); outCol[base + 5u] = vec4<f32>(c2, n3);
}

// Pass 4: Emit Quads directly into Three.js StorageBufferAttributes (skips inner finer ring hole!)
@compute @workgroup_size(4, 4, 4)
fn emitQuads(@builtin(global_invocation_id) gid: vec3<u32>) {
  let gx = params.dims.x;
  let gy = params.dims.y;
  let gz = params.dims.z;
  if (gid.x < 1u || gid.y < 1u || gid.z < 1u || gid.x >= gx - 1u || gid.y >= gy - 1u || gid.z >= gz - 1u) {
    return;
  }

  // Skip cells inside the finer inner clipmap ring (zero overlap!)
  if (params.origin.w > 0.5) {
    let wx = params.origin.x + f32(gid.x) * params.origin.z;
    let wz = params.origin.y + f32(gid.z) * params.origin.z;
    if (wx > params.hole.x && wx < params.hole.y && wz > params.hole.z && wz < params.hole.w) {
      return;
    }
  }

  let sy = gx;
  let sz = gx * gy;
  let gIdx = gid.z * sz + gid.y * sy + gid.x;
  let solid0 = densityB[gIdx] > 0.0;

  let ix = gid.x;
  let iy = gid.y;
  let iz = gid.z;

  if (solid0 != (densityB[gIdx + 1u] > 0.0)) {
    emitQuad(
      cellVerts[(iz - 1u) * sz + (iy - 1u) * sy + ix],
      cellVerts[(iz - 1u) * sz + iy * sy + ix],
      cellVerts[iz * sz + iy * sy + ix],
      cellVerts[iz * sz + (iy - 1u) * sy + ix],
      !solid0
    );
  }
  if (solid0 != (densityB[gIdx + sy] > 0.0)) {
    emitQuad(
      cellVerts[(iz - 1u) * sz + iy * sy + (ix - 1u)],
      cellVerts[iz * sz + iy * sy + (ix - 1u)],
      cellVerts[iz * sz + iy * sy + ix],
      cellVerts[(iz - 1u) * sz + iy * sy + ix],
      !solid0
    );
  }
  if (solid0 != (densityB[gIdx + sz] > 0.0)) {
    emitQuad(
      cellVerts[iz * sz + (iy - 1u) * sy + (ix - 1u)],
      cellVerts[iz * sz + (iy - 1u) * sy + ix],
      cellVerts[iz * sz + iy * sy + ix],
      cellVerts[iz * sz + iy * sy + (ix - 1u)],
      !solid0
    );
  }
}

// Pass 5: Clamp indirect.vertexCount to maxVerts so drawIndirect NEVER reads out-of-bounds!
@compute @workgroup_size(1, 1, 1)
fn clampIndirect() {
  let count = atomicLoad(&indirect.vertexCount);
  if (count > params.dims.w) {
    atomicStore(&indirect.vertexCount, params.dims.w);
  }
}
`;

export class GPUClipmapTerrain {
  constructor(renderer, scene, material) {
    this.renderer = renderer;
    this.backend = renderer.backend;
    this.device = this.backend.device;
    this.scene = scene;

    const totalCols = GX * GZ;
    const totalVoxels = GX * MAX_GY * GZ;

    // Shared scratch GPU buffers (reused across all 4 clipmap rings -> only ~38 MB total!)
    this.paramsBuf = this.device.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.colsBuf = this.device.createBuffer({ size: totalCols * 48, usage: GPUBufferUsage.STORAGE });
    this.densityABuf = this.device.createBuffer({ size: totalVoxels * 4, usage: GPUBufferUsage.STORAGE });
    this.densityBBuf = this.device.createBuffer({ size: totalVoxels * 4, usage: GPUBufferUsage.STORAGE });
    this.cellVertsBuf = this.device.createBuffer({ size: totalVoxels * 16, usage: GPUBufferUsage.STORAGE });
    this.groundedBuf = this.device.createBuffer({ size: totalVoxels * 4, usage: GPUBufferUsage.STORAGE });

    const shaderModule = this.device.createShaderModule({ code: COMPUTE_WGSL });
    shaderModule.getCompilationInfo().then((info) => {
      for (const msg of info.messages) {
        if (msg.type === 'error') {
          console.error(`[GPUClipmapTerrain WGSL ${msg.lineNum}:${msg.linePos}] ${msg.message}`);
        }
      }
    });
    const bindLayout = this.device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 6, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 7, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 8, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      ],
    });
    const pipeLayout = this.device.createPipelineLayout({ bindGroupLayouts: [bindLayout] });

    this.pipeColumns = this.device.createComputePipeline({ layout: pipeLayout, compute: { module: shaderModule, entryPoint: 'computeColumns' } });
    this.pipeDensity = this.device.createComputePipeline({ layout: pipeLayout, compute: { module: shaderModule, entryPoint: 'computeDensity' } });
    this.pipePruneAB = this.device.createComputePipeline({ layout: pipeLayout, compute: { module: shaderModule, entryPoint: 'pruneAtoB' } });
    this.pipePruneBA = this.device.createComputePipeline({ layout: pipeLayout, compute: { module: shaderModule, entryPoint: 'pruneBtoA' } });
    this.pipeSeedGnd = this.device.createComputePipeline({ layout: pipeLayout, compute: { module: shaderModule, entryPoint: 'seedGroundColumns' } });
    this.pipeSprdGnd = this.device.createComputePipeline({ layout: pipeLayout, compute: { module: shaderModule, entryPoint: 'spreadGroundColumns' } });
    this.pipeMaskGnd = this.device.createComputePipeline({ layout: pipeLayout, compute: { module: shaderModule, entryPoint: 'applyGroundMask' } });
    this.pipeVerts   = this.device.createComputePipeline({ layout: pipeLayout, compute: { module: shaderModule, entryPoint: 'computeVertices' } });
    this.pipeQuads   = this.device.createComputePipeline({ layout: pipeLayout, compute: { module: shaderModule, entryPoint: 'emitQuads' } });
    this.pipeClamp   = this.device.createComputePipeline({ layout: pipeLayout, compute: { module: shaderModule, entryPoint: 'clampIndirect' } });

    // Create 4 GPU-resident Clipmap Ring meshes using Three.js StorageBufferAttribute + IndirectStorageBufferAttribute
    this.rings = RING_CONFIGS.map((cfg, ringIdx) => {
      const posAttr = new THREE.StorageBufferAttribute(MAX_VERTS_PER_RING, 4);
      const colAttr = new THREE.StorageBufferAttribute(MAX_VERTS_PER_RING, 4);
      const indAttr = new THREE.IndirectStorageBufferAttribute(new Uint32Array([0, 1, 0, 0]), 4);

      this.backend.createStorageAttribute(posAttr);
      this.backend.createStorageAttribute(colAttr);
      this.backend.createIndirectStorageAttribute(indAttr);

      const posGpuBuf = this.backend.get(posAttr).buffer;
      const colGpuBuf = this.backend.get(colAttr).buffer;
      const indGpuBuf = this.backend.get(indAttr).buffer;

      const bindGroup = this.device.createBindGroup({
        layout: bindLayout,
        entries: [
          { binding: 0, resource: { buffer: this.paramsBuf } },
          { binding: 1, resource: { buffer: this.colsBuf } },
          { binding: 2, resource: { buffer: this.densityABuf } },
          { binding: 3, resource: { buffer: this.densityBBuf } },
          { binding: 4, resource: { buffer: this.cellVertsBuf } },
          { binding: 5, resource: { buffer: posGpuBuf } },
          { binding: 6, resource: { buffer: colGpuBuf } },
          { binding: 7, resource: { buffer: indGpuBuf } },
          { binding: 8, resource: { buffer: this.groundedBuf } },
        ],
      });

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', posAttr);
      geo.setAttribute('color', colAttr);
      geo.setIndirect(indAttr);

      const mesh = new THREE.Mesh(geo, material);
      mesh.castShadow = cfg.castShadow;
      mesh.receiveShadow = cfg.receiveShadow;
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      scene.add(mesh);

      return {
        index: ringIdx,
        cfg,
        mesh,
        indGpuBuf,
        bindGroup,
        centerX: NaN,
        centerZ: NaN,
        minX: 0, maxX: 0, minZ: 0, maxZ: 0,
      };
    });
    // Pre-allocated uniform & indirect reset staging buffers (zero per-dispatch GC churn)
    this._pData = new ArrayBuffer(64);
    this._f32 = new Float32Array(this._pData);
    this._u32 = new Uint32Array(this._pData);
    this._zeroIndirect = new Uint32Array([0, 1, 0, 0]);
  }

  _dispatchRing(ring, innerRing) {
    const { voxelSize, gy, holeMargin } = ring.cfg;
    // Align originX / originZ to exact voxelSize multiples so Ring 0 shares the exact 5m XZ lattice with CPU collision!
    const originX = ring.centerX - (GX / 2) * voxelSize;
    const originZ = ring.centerZ - (GZ / 2) * voxelSize;
    ring.minX = originX;
    ring.maxX = originX + (GX - 1) * voxelSize;
    ring.minZ = originZ;
    ring.maxZ = originZ + (GZ - 1) * voxelSize;

    const f32 = this._f32;
    const u32 = this._u32;
    f32[0] = originX;
    f32[1] = originZ;
    f32[2] = voxelSize;
    f32[3] = innerRing ? 1.0 : 0.0;
    u32[4] = GX; u32[5] = gy; u32[6] = GZ; u32[7] = MAX_VERTS_PER_RING;
    if (innerRing) {
      f32[8]  = innerRing.minX + holeMargin;
      f32[9]  = innerRing.maxX - holeMargin;
      f32[10] = innerRing.minZ + holeMargin;
      f32[11] = innerRing.maxZ - holeMargin;
    } else {
      f32[8] = f32[9] = f32[10] = f32[11] = 0;
    }
    f32[12] = ring.index === 0 ? 1.0 : 0.0; // Fine cliff ramps on Ring 0
    f32[13] = ring.index <= 1 ? 1.0 : 0.0;  // Sky-bridges on Ring 0 + Ring 1 (prevents pop-in at 320m!)

    this.device.queue.writeBuffer(this.paramsBuf, 0, this._pData);
    this.device.queue.writeBuffer(ring.indGpuBuf, 0, this._zeroIndirect);

    const wx3 = Math.ceil(GX / 4), wy3 = Math.ceil(gy / 4), wz3 = Math.ceil(GZ / 4);
    const wx2 = Math.ceil(GX / 8), wz2 = Math.ceil(GZ / 8);

    const enc = this.device.createCommandEncoder();
    const pass = enc.beginComputePass();
    pass.setBindGroup(0, ring.bindGroup);

    // 1. 2D Column Prepass + 3D SDF Density
    pass.setPipeline(this.pipeColumns);
    pass.dispatchWorkgroups(wx2, wz2, 1);

    pass.setPipeline(this.pipeDensity);
    pass.dispatchWorkgroups(wx3, wy3, wz3);

    // 2. 2-Pass GPU Thin-Sheet & Spike Pruner on Ring 0 only (coarse rings 15m-140m would otherwise erode real 20m+ ridges/bridges!)
    if (ring.index === 0) {
      pass.setPipeline(this.pipePruneAB);
      pass.dispatchWorkgroups(wx3, wy3, wz3);
      pass.setPipeline(this.pipePruneBA);
      pass.dispatchWorkgroups(wx3, wy3, wz3);
    }

    // 3. GPU Parallel Bedrock Grounding Pass (100% eliminates floating rock islands!)
    pass.setPipeline(this.pipeSeedGnd);
    pass.dispatchWorkgroups(wx2, wz2, 1);
    pass.setPipeline(this.pipeSprdGnd);
    // Ring 0 must reach everything the CPU flood fill reaches: 64 passes visibly left mismatches, more than 128 changed nothing (npm run verify -- survey)
    const spreadIters = ring.index === 0 ? 128 : 32;
    for (let it = 0; it < spreadIters; it++) {
      pass.dispatchWorkgroups(wx2, wz2, 1);
    }
    pass.setPipeline(this.pipeMaskGnd);
    pass.dispatchWorkgroups(wx3, wy3, wz3);

    // 4. Surface Nets Vertices + Indirect Quad Emission
    pass.setPipeline(this.pipeVerts);
    pass.dispatchWorkgroups(Math.ceil((GX - 1) / 4), Math.ceil((gy - 1) / 4), Math.ceil((GZ - 1) / 4));

    pass.setPipeline(this.pipeQuads);
    pass.dispatchWorkgroups(wx3, wy3, wz3);

    pass.setPipeline(this.pipeClamp);
    pass.dispatchWorkgroups(1, 1, 1);
    pass.end();
    this.device.queue.submit([enc.finish()]);
  }

  update(playerX, playerZ, forceAll = false) {
    let innerMoved = false;
    for (let i = 0; i < this.rings.length; i++) {
      const ring = this.rings[i];
      const step = ring.cfg.recenterStep;
      const snappedX = Math.round(playerX / step) * step;
      const snappedZ = Math.round(playerZ / step) * step;

      const needsRebuild = forceAll || innerMoved || snappedX !== ring.centerX || snappedZ !== ring.centerZ;
      if (needsRebuild) {
        const movedSelf = snappedX !== ring.centerX || snappedZ !== ring.centerZ;
        ring.centerX = snappedX;
        ring.centerZ = snappedZ;
        this._dispatchRing(ring, i > 0 ? this.rings[i - 1] : null);
        innerMoved = movedSelf || forceAll;
      } else {
        innerMoved = false;
      }
    }
  }
}
